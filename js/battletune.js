"use strict";
// Ship vs ship: loadout tuner, model rules and sensitivity (the page part is js/battlelab.js; heavy loops run in
// js/battleworker.js). No page code here, so tools/test_battle.js checks it in node:
//   candidates(A, topShips, opts)   changes to try on ship A: swap one room for another room of the same size that
//                                   top-100 ships use (a laser for a missile launcher, a shield for a reactor ...),
//                                   and armor tiles added or removed
//   build(A, cand, edgesPerArmor)   ship A with that change
//   score(ship, opps, nPer, seed)   {wins, n}: fights won against each opponent (the same seeds for every candidate,
//                                   so the base ship and each change meet the same luck)
//   rank(base, results)             candidates with gain = share - base share, its 95% range and a plain verdict
//   RULES                           every model rule with its source (data / named source / assumed) and its constants
//   ASSUMPTIONS                     the assumptions a user can change (aim share, room HP rule, system-to-hull share)
//   withConsts(over, fn)            run fn with some constants changed, then put them back
//   sensitivityPlan(current)        settings to try: each assumption over its range (others as now), then every corner
//   spread(rows)                    min / max of A's win share over those settings, and whether the favourite changes
const BattleTune = (() => {
  const BM = typeof BattleModel !== "undefined" ? BattleModel : require("./battle.js");
  const Tour = typeof BattleTour !== "undefined" ? BattleTour : require("./battletour.js");
  const SKIP = new Set(["other", "crew"]);      // rooms the model gives no combat job: not swapped, not swapped in

  // room families the top-100 ships use: name -> {name, w, h, role, count}
  function families(ships) {
    const m = new Map();
    for (const s of ships) for (const r of s.rooms) {
      if (!r.known || SKIP.has(r.role)) continue;
      const k = r.name.toLowerCase();
      const f = m.get(k) || m.set(k, { name: r.name, w: r.w, h: r.h, role: r.role, count: 0 }).get(k);
      f.count++;
    }
    return m;
  }
  function candidates(A, topShips, opts) {
    opts = opts || {};
    const perRoom = opts.perRoom || 6, max = opts.max || 60;
    const fam = [...families(topShips).values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
    const out = [], seen = new Set();
    A.rooms.forEach((r, k) => {
      if (SKIP.has(r.role) || seen.has(r.name.toLowerCase())) return;
      seen.add(r.name.toLowerCase());
      const same = (f) => (f.w === r.w && f.h === r.h) || (f.w === r.h && f.h === r.w);
      fam.filter((f) => same(f) && f.name.toLowerCase() !== r.name.toLowerCase()).slice(0, perRoom).forEach((f) => {
        out.push({ kind: "swap", k, from: r.name, to: f.name, toRole: f.role, at: [r.x, r.y], label: `${r.name} -> ${f.name}` });
      });
    });
    // most promising first when capped: a swap into a different job before a same-job swap
    out.sort((x, y) => (x.toRole === A.rooms[x.k].role) - (y.toRole === A.rooms[y.k].role));
    const swaps = out.slice(0, max);
    const armor = (opts.armor || [-20, -10, -5, 5, 10, 20]).filter((d) => d > 0 || A.armorTiles + d >= 0)
      .map((d) => ({ kind: "armor", delta: d, label: `${d > 0 ? "+" : ""}${d} armor tiles` }));
    return armor.concat(swaps);
  }
  function build(A, cand, edgesPerArmor) {
    if (!cand || cand.kind === "base") return A;
    if (cand.kind === "armor") return BM.withArmor(A, cand.delta, edgesPerArmor);
    return BM.swapRoom(A, cand.k, cand.to);
  }
  const oppSeed = (seed, j) => ((seed >>> 0) + Math.imul(j + 1, 0x9e3779b1)) >>> 0;
  function score(ship, opps, nPer, seed) {
    let wins = 0, n = 0;
    opps.forEach((o, j) => { wins += BM.duel(ship, o, nPer, oppSeed(seed || 1, j)).pA * nPer; n += nPer; });
    return { wins, n };
  }
  // gain and its 95% range: both shares carry their binomial error; the base and the change meet the same luck
  // (same seeds), so the real error of the gain is smaller: this range is on the safe side
  function rank(base, results) {
    const pb = base.wins / base.n;
    return results.map((r) => {
      const p = r.wins / r.n;
      const err = 1.96 * Math.sqrt(p * (1 - p) / r.n + pb * (1 - pb) / base.n);
      const gain = p - pb;
      const verdict = gain > err ? "better" : gain < -err ? "worse" : "within noise";
      return Object.assign({}, r, { share: p, gain, err, verdict });
    }).sort((a, b) => b.gain - a.gain || a.err - b.err);
  }
  // how many fights a gain of `gain` needs before it stands out from the noise (for the plain note)
  const fightsFor = (gain, p) => (gain > 0 ? Math.ceil(2 * 1.96 * 1.96 * p * (1 - p) / (gain * gain)) : Infinity);

  // ------------------------------------------------------------ rules and assumptions
  // src: "data" = read from the game's own data (data/rooms.json); "source" = a game mechanic from a named source
  // (README "Ship vs ship"); "assumed" = a stand-in with no source. keys: the BATTLE_CONSTANTS it uses.
  const RULES = [
    { area: "Rooms", src: "assumed", keys: ["SHIP_LEVEL"], text: "Every room is at the best level a level-14 ship can build (layouts do not store room levels)." },
    { area: "Rooms", src: "data", keys: [], text: "Each room's size, power use, power made, capacity and defence bonus come from the game's room designs." },
    { area: "Weapons", src: "data", keys: ["TICKS"], text: "Reload, cooldown, volley, shield / hull / system / AP damage, EMP and fire of each weapon come from the game data (40 ticks a second)." },
    { area: "Weapons", src: "assumed", keys: ["AMMO"], text: "Launchers and hangars fire a default item (the player's ammo is not in the layout)." },
    { area: "Weapons", src: "assumed", keys: ["POWER_REF"], text: "Rooms charge slower when the ship makes less power than its rooms need; full speed at the top-100 median power ratio." },
    { area: "Weapons", src: "assumed", keys: ["BOOST_PER_ROOM", "BOOST_MAX"], text: "Each booster room adds 5% weapon damage, at most 20%." },
    { area: "Shields", src: "data", keys: [], text: "The shield pool is the shield rooms' capacity; each room restores its points every reload." },
    { area: "Shields", src: "source", keys: [], text: "Lasers, cannon beams and craft shots hit the shield while it is up; missiles skip it." },
    { area: "Engines", src: "source", keys: ["EVASION_REGEN"], text: "Engines give an evasion pool (their dodge modifiers) that refills 4% a second (Ship Thrusters 3%)." },
    { area: "Engines", src: "assumed", keys: ["DODGE_COST", "DODGE_HIT"], text: "A dodged missile uses 10 evasion points; a ready pool dodges 90% of missiles." },
    { area: "Craft", src: "source", keys: [], text: "Anti-craft rooms shoot enemy craft with their own reload and damage, decoys first." },
    { area: "Craft", src: "assumed", keys: ["CRAFT_PER_HANGAR"], text: "A hangar keeps one craft out; a lost craft is replaced after the hangar's reload." },
    { area: "Boarding", src: "assumed", keys: ["BOARD_DMG"], text: "A boarding party does 2 system damage where it lands (crew fights are not modelled)." },
    { area: "Boarding", src: "assumed", keys: ["GATE_RELOAD", "GATE_HIT"], text: "A ready Interdictor Gate stops 90% of landings, then needs 8 s (the Repulsor's timing)." },
    { area: "Boarding", src: "assumed", keys: ["TRAP_PER_DMG"], text: "Traps cut boarders' damage by their crew damage." },
    { area: "Cloak", src: "data", keys: [], text: "A cloak hides the ship for its capacity in ticks every cycle; the enemy holds fire; a radar ends the cloak each time it fires." },
    { area: "Targeting", src: "assumed", keys: ["TARGET_ORDER"], text: "Each ship aims at one enemy room at a time: weapons first (strongest first), then shields, power and the rest." },
    { area: "Targeting", src: "assumed", keys: ["AIM"], text: "This share of shots hits the aimed room; the rest hit a random room (big rooms more often)." },
    { area: "Armor", src: "source", keys: [], text: "A room's defence D cuts system damage by D / (100 + D); AP ignores armor." },
    { area: "Armor", src: "assumed", keys: ["ARMOR_STACK", "ARMOR_SCALE"], text: "Every armor tile touching a room adds its full armor value to the room's defence." },
    { area: "Damage", src: "assumed", keys: ["ROOM_HP_RULE", "ROOM_HP_PER_TILE"], text: "A room that uses power has as many HP as power bars; other rooms 1 HP per tile. No crew repairs." },
    { area: "Damage", src: "assumed", keys: ["DAMAGE_SLOWS"], text: "A damaged room works at its share of HP left (at least a quarter); a destroyed one stops." },
    { area: "Damage", src: "assumed", keys: ["SYSTEM_TO_HULL"], text: "This share of the system damage a live room takes also comes off the hull; a destroyed room passes all of it." },
    { area: "Damage", src: "source", keys: [], text: "Hull damage goes to the hull only; fire burns a room and the hull a little every second." },
    { area: "Fight", src: "assumed", keys: ["HULL_HP"], text: "Both ships have 35 hull HP (level-14 hull HP is not in the data)." },
    { area: "Fight", src: "assumed", keys: ["MAX_TIME"], text: "A fight ends when a hull is gone, or after 3 minutes (more hull left wins)." },
    { area: "Fight", src: "assumed", keys: ["FIGHT_LUCK"], text: "Each side's damage is scaled by a random +-25% per fight, for crew, AI, research and equipment." },
    { area: "Fight", src: "assumed", keys: ["DT", "SIMS"], text: "The fight runs in quarter-second steps; 2000 fights give a match-up's percentage." },
  ];
  const ASSUMPTIONS = [
    { key: "AIM", label: "Aim share", short: "aim", min: 0.4, max: 1, step: 0.05, range: [0.5, 0.625, 0.75, 0.875, 1],
      show: (v) => Math.round(v * 100) + "%", note: "Share of shots that hit the room the ship aims at." },
    { key: "ROOM_HP_RULE", label: "Room HP rule", short: "room HP", options: [["power", "power bars"], ["tiles", "1 per tile"]],
      show: (v) => (v === "tiles" ? "1 per tile" : "power bars"), note: "How many HP a room has." },
    { key: "SYSTEM_TO_HULL", label: "System damage to hull", short: "to hull", min: 0, max: 1.5, step: 0.05, range: [0.5, 0.75, 1, 1.25, 1.5],
      show: (v) => (+v).toFixed(2).replace(/0$/, ""), note: "Share of the damage a live room takes that also hits the hull." },
  ];
  const DEFAULTS = Object.fromEntries(ASSUMPTIONS.map((a) => [a.key, BM.constants[a.key]]));
  // a user value for an assumption, checked (null when not valid)
  function clean(key, v) {
    const a = ASSUMPTIONS.find((x) => x.key === key);
    if (!a) return null;
    if (a.options) return a.options.some(([o]) => o === v) ? v : null;
    const n = +v;
    return isFinite(n) && n >= a.min && n <= a.max ? Math.round(n * 1000) / 1000 : null;
  }
  function withConsts(over, fn) {
    const C = BM.constants, keep = {};
    for (const [k, v] of Object.entries(over || {})) { if (clean(k, v) == null) continue; keep[k] = C[k]; C[k] = v; }
    try { return fn(); } finally { Object.assign(C, keep); }
  }
  function sensitivityPlan(current) {
    const cur = Object.assign({}, DEFAULTS, current);
    const plan = [{ label: "As set now", key: null, consts: cur }];
    for (const a of ASSUMPTIONS) {
      const vals = a.options ? a.options.map(([o]) => o) : a.range;
      vals.forEach((v) => { if (v !== cur[a.key]) plan.push({ label: `${a.label} ${a.show(v)}`, key: a.key, value: v, consts: Object.assign({}, cur, { [a.key]: v }) }); });
    }
    // corners: every mix of the ends of each range
    const ends = ASSUMPTIONS.map((a) => (a.options ? a.options.map(([o]) => o) : [a.range[0], a.range[a.range.length - 1]]));
    const mix = (i, acc) => (i === ends.length ? [acc] : ends[i].flatMap((v) => mix(i + 1, Object.assign({}, acc, { [ASSUMPTIONS[i].key]: v }))));
    mix(0, {}).forEach((c) => plan.push({ label: "Mix: " + ASSUMPTIONS.map((a) => `${a.short} ${a.show(c[a.key])}`).join(", "), key: "corner", consts: c }));
    return plan;
  }
  function spread(rows) {
    if (!rows.length) return null;
    const ps = rows.map((r) => r.pA);
    const min = Math.min(...ps), max = Math.max(...ps);
    const side = (p) => (p > 0.52 ? "a" : p < 0.48 ? "b" : "even");
    const sides = new Set(ps.map(side));
    return { min, max, width: max - min, flips: sides.has("a") && sides.has("b"), sides: [...sides] };
  }

  // one task of a long run, in the worker (or on the page when workers are not available). ships: the job's ships
  //   {kind: "pairs", list: [[i, j], ...], n, seed}   tournament pairs -> [{i, j, n, pA}]
  //   {kind: "tune", a, cand, opps: [k ...], nPer, seed}   one candidate change of ship a -> {wins, n}
  //   {kind: "duel", a, b, n, seed}              -> {pA, n}
  function runTask(ships, epa, t) {
    if (t.kind === "pairs") return t.list.map(([i, j]) => Tour.playPair(ships, i, j, t.n, t.seed));
    if (t.kind === "tune") {
      const s = build(ships[t.a], t.cand, epa);
      return s ? score(s, t.opps.map((k) => ships[k]), t.nPer, t.seed) : null;
    }
    if (t.kind === "duel") return { pA: BM.duel(ships[t.a], ships[t.b], t.n, t.seed).pA, n: t.n };
    throw new Error("unknown task " + t.kind);
  }

  return { runTask, candidates, build, score, rank, fightsFor, RULES, ASSUMPTIONS, DEFAULTS, clean, withConsts, sensitivityPlan, spread, oppSeed };
})();
if (typeof module !== "undefined" && module.exports) module.exports = BattleTune;
