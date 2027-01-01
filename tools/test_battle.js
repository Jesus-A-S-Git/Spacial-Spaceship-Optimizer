// Checks the Ship vs ship mock model (js/battle.js) on the real top-100 data:
//  - a ship against itself is close to 50%
//  - each counter works in the right direction: adding engines stops more missiles, Interdictor Gates stop boarders,
//    anti-air stops craft, more shields soak more lasers, and the ship that gets the counter wins more often
//  - the rooms use the game's own numbers (data/rooms.json) and the mechanics behave: missiles skip shields, armor
//    cuts laser damage but not boarders', cloak makes shots miss and radar ends it, power, shields and armor matter
//  - the fight rules shot by shot: armor stacks, room HP, targeting order, shields soak, hull vs system damage,
//    destroyed rooms pass damage to the hull, destroyed weapons stop and damaged ones slow down
// Run: node tools/test_battle.js            (add --rank for the better-ranked ship's win rate over all top-100 pairs)
"use strict";
const fs = require("fs"), path = require("path");
const root = path.join(__dirname, "..");
const BM = require(path.join(root, "js/battle.js"));
const rooms = JSON.parse(fs.readFileSync(path.join(root, "data/rooms.json")));
const analysis = JSON.parse(fs.readFileSync(path.join(root, "data/top_analysis.json")));
const top = JSON.parse(fs.readFileSync(path.join(root, "data/top_layouts.json")));
const layouts = (Array.isArray(top) ? top : top.layouts).slice().sort((a, b) => a.rank - b.rank);
BM.setup(rooms, analysis);
const ships = layouts.map((l) => BM.fromTop(l));
let fails = 0;
const ok = (cond, msg) => { console.log((cond ? "ok   " : "FAIL ") + msg); if (!cond) fails++; };
const pct = (v) => (100 * v).toFixed(1) + "%";
const N = 1500;

// self matches
ships.slice(0, 6).forEach((s) => { const r = BM.duel(s, s, N); ok(Math.abs(r.pA - 0.5) < 0.05, `self ${s.label}: ${pct(r.pA)}`); });

// add rooms off the grid (no armor touches them), as a top-100 layout copy
// reactor: also add a Small Reactor (off the grid too), so a counter is checked with the power to run it
function withExtra(l, n, type, name, w, h, tag, reactor) {
  const c = JSON.parse(JSON.stringify(l));
  for (let i = 0; i < n; i++) c.rooms.push([1000 + i * 10, 1000, w, h, type, "X", name]);
  if (reactor) c.rooms.push([2000, 2000, 3, 2, "Reactor", "X", "Small Reactor"]);
  const s = BM.fromTop(c); s.id += tag; s.label += tag; return s;
}
const stopShare = (rr) => (rr.dmg ? (rr.stopped + rr.shield) / rr.dmg : 0);
function check(kind, attackerKey, type, name, w, h, n) {
  const ai = ships.map((s, i) => [s.weaponPower[attackerKey], i]).sort((x, y) => y[0] - x[0])[0][1];
  const A = ships[ai];
  // B without any counter of this type of its own (else a B that already stops nearly everything shows no change)
  const bi = ai === 50 ? 51 : 50, bare = Object.assign(JSON.parse(JSON.stringify(layouts[bi])), {});
  const counters = attackerKey === "board" ? ["AntiTeleport", "Trap"] : [type];   // both boarding counters, or the other hides this one
  bare.rooms = bare.rooms.filter((r) => !counters.includes(r[4]));
  const B = BM.fromTop(bare), Bx = withExtra(bare, n, type, name, w, h, `+${n} ${name}`);
  const r0 = BM.duel(A, B, N, 7), r1 = BM.duel(A, Bx, N, 7);
  const s0 = stopShare(r0.a.role[attackerKey]), s1 = stopShare(r1.a.role[attackerKey]);
  ok(s1 > s0 + 0.05, `${kind}: ${A.label} (${A.weaponPower[attackerKey]} ${attackerKey} power) stopped ${pct(s0)} -> ${pct(s1)} with B +${n} ${name}`);
  // win rate: the counter rooms draw power, and B may have none to spare (then every room charges slower, which can
  // cost more than the counter saves against a ship that does little of that damage). Both sides of the comparison
  // get one extra reactor, so only the counter differs.
  const Bp = withExtra(bare, 0, type, name, w, h, "+reactor", true), Bpx = withExtra(bare, n, type, name, w, h, `+${n} ${name}+reactor`, true);
  const p0 = BM.duel(A, Bp, N, 7).pB, p1 = BM.duel(A, Bpx, N, 7).pB;
  ok(p1 >= p0 - 0.01, `${kind}: B (with a reactor to power it) wins ${pct(p0)} -> ${pct(p1)}`);
}
check("missiles vs engines", "missile", "Engine", "Engine", 2, 2, 8);
check("boarding vs gates", "board", "AntiTeleport", "Teleport Interdictor Gate", 1, 2, 4);
check("boarding vs traps", "board", "Trap", "Security Gate", 1, 2, 4);
check("craft vs anti-air", "craft", "AntiCraft", "Anti Craft Laser", 2, 2, 6);
check("lasers vs shields", "laser", "Shield", "Shield Generator", 3, 2, 4);

// saturation: the same engines stop a bigger share of a small missile load than of a big one
{
  const li = ships.findIndex((x) => x.weaponPower.missile >= 6 && x.weaponPower.missile <= 14), l = layouts[li], small = ships[li];
  const heavy = withExtra(l, 10, "Missile", "Missile Launcher", 2, 2, "+10 missiles");
  const def = withExtra(layouts[li === 1 ? 2 : 1], 4, "Engine", "Engine", 2, 2, "+4 engines");
  const share = (r) => r.a.role.missile.stopped / Math.max(1e-9, r.a.role.missile.dmg);   // engines only, not shields
  const a = share(BM.duel(small, def, N, 3)), b = share(BM.duel(heavy, def, N, 3));
  ok(a > b + 0.1, `saturation: engines stop ${pct(a)} of a ${small.weaponPower.missile}-power missile load, ${pct(b)} of a ${heavy.weaponPower.missile}-power one`);
}

// ---------------------------------------------------------------- real data and mechanics
{
  const cat = BM.catalogue, pd = cat.get("plasma discharger"), sg = cat.get("shield generator"), eng = cat.get("engine");
  ok(pd && pd.reload > 0 && pd.shot && pd.shot.sy > 0 && pd.shot.sh > 0,
    `weapon stats come from the game data: Plasma Discharger reload ${pd && pd.reload} s, ${pd && JSON.stringify(pd.shot)}`);
  ok(sg && sg.capacity > 0 && sg.restore > 0 && sg.reload > 0, `shield stats: Shield Generator ${sg && sg.capacity} points, +${sg && sg.restore} every ${sg && sg.reload} s`);
  ok(eng && eng.capacity > 0, `engine dodge modifier from the game data: ${eng && eng.capacity}`);
  const known = ships.reduce((t, s) => t + s.rooms.filter((r) => (r.shot || r.craft) && r.combatFrom === "data").length, 0);
  const weap = ships.reduce((t, s) => t + s.rooms.filter((r) => ["laser", "missile", "craft", "board", "antiair"].includes(r.role)).length, 0);
  console.log(`info weapon / anti-craft rooms in the top 100 with their own level's stats: ${known} of ${weap} (others: older level, same-type room or default ammo)`);
}
function variant(i, tag, keep) {      // a copy of top-100 layout i with some rooms removed
  const c = JSON.parse(JSON.stringify(layouts[i]));
  c.rooms = c.rooms.filter((r) => keep(r));
  const s = BM.fromTop(c); s.id += tag; s.label += tag; return s;
}
{
  // missiles go around shields: none of their damage is soaked
  const mi = ships.map((s, i) => [s.weaponPower.missile, i]).sort((x, y) => y[0] - x[0])[0][1];
  const r = BM.duel(ships[mi], ships[mi === 10 ? 11 : 10], 400, 5);
  ok(r.a.role.missile.dmg > 0 && r.a.role.missile.shield === 0, `missiles bypass shields: ${ships[mi].label} missile damage soaked by shields ${r.a.role.missile.shield.toFixed(2)}`);
  // armor cuts laser damage, not boarders'
  const li = ships.map((s, i) => [s.weaponPower.laser, i]).sort((x, y) => y[0] - x[0])[0][1];
  const rl = BM.duel(ships[li], ships[li === 10 ? 11 : 10], 400, 5), bi = ships.findIndex((s) => s.weaponPower.board > 0);
  const rb = BM.duel(ships[bi], ships[bi === 10 ? 11 : 10], 400, 5);
  ok(rl.a.role.laser.armor > 0 && rb.a.role.board.armor === 0, `armor: laser damage cut ${rl.a.role.laser.armor.toFixed(2)}, boarding ${rb.a.role.board.armor.toFixed(2)}`);
}
{
  // cloak: shots miss while cloaked; an enemy radar ends the cloak
  const i = ships.findIndex((s) => s.cloak > 0 && s.radar > 0), j = ships.findIndex((s) => s.cloak === 0 && s.radar > 0 && s.weaponPower.laser > 0);
  const noRadar = variant(j, " -radar", (r) => r[4] !== "Radar");
  const missed = (r) => r.b.missed / Math.max(1, r.b.fired);
  const a = missed(BM.duel(ships[i], ships[j], 400, 9)), b = missed(BM.duel(ships[i], noRadar, 400, 9));
  ok(b > a, `cloak: ${ships[i].label}'s cloak makes ${pct(a)} of ${ships[j].label}'s shots miss, ${pct(b)} once it has no radar`);
}
{
  // power, shields and armor matter: a ship against a weakened copy of itself
  [["half the reactors", (s) => { let k = 0; return (r) => r[4] !== "Reactor" || k++ % 2 === 0; }, 0.65],
   ["no shields", () => (r) => r[4] !== "Shield", 0.55],
   ["no armor", () => (r) => r[4] !== "Armor" && r[4] !== "Wall", 0.5],
   ["no engines", () => (r) => r[4] !== "Engine", 0.5]].forEach(([what, mk, min]) => {
    let w = 0;
    const n = 8;
    for (let i = 0; i < n; i++) { const k = i * 12; w += BM.duel(ships[k], variant(k, " " + what, mk()), 300, 11).pA; }
    ok(w / n > min, `against a copy of itself with ${what} a ship wins ${pct(w / n)} on average (8 ships)`);
  });
}


// ---------------------------------------------------------------- replay, armor flip point, one ship against many
{
  const A = ships[0], B = ships[9];
  const r = BM.replay(A, B);
  const last = r.samples[r.samples.length - 1];
  ok(r.samples.length >= 2 && r.samples[0].t === 0 && Math.abs(last.t - r.time) < 1e-6, `replay: ${r.samples.length} samples from 0 s to the end (${r.time} s)`);
  ok(r.samples.every((s, i) => !i || (s.t > r.samples[i - 1].t && s.hull[0] <= r.samples[i - 1].hull[0] + 1e-9 && s.hull[1] <= r.samples[i - 1].hull[1] + 1e-9)), "replay: time goes up, hulls only go down (no repairs)");
  ok(r.win === 1 ? last.hull[1] <= 0 || (r.timeout && last.hull[0] > last.hull[1]) : r.win === 0 ? last.hull[0] <= 0 || (r.timeout && last.hull[1] > last.hull[0]) : true, `replay: the winner (${r.win}) matches the hull left (${last.hull.map((v) => v.toFixed(1))})`);
  ok(r.wonA > 0.5 ? r.win === 1 : r.wonA < 0.5 ? r.win === 0 : true, `replay: the typical fight is won by the side that wins most (${pct(r.wonA)} of ${r.pool})`);
  ok(r.samples.every((s) => s.hp[0].length === A.rooms.length && s.hp[1].length === B.rooms.length && s.hp.every((h) => h.every((v) => v >= 0 && v <= 1))), "replay: each sample has every room's HP share");
  ok(r.events.every((e) => { const smp = r.samples.find((s) => s.t >= e.t - 1e-9); return smp && smp.hp[e.side === "a" ? 0 : 1][e.k] === 0; }), `replay: ${r.events.length} destroyed rooms are at 0 HP from then on`);
  const r2 = BM.replay(A, B);
  ok(JSON.stringify(r2.samples) === JSON.stringify(r.samples), "replay: the same pair replays the same fight");
  // a fight with a trace runs exactly as one without (the trace only watches)
  const plain = BM.duel(A, B, 200, 77), again = BM.duel(A, B, 200, 77);
  ok(plain.pA === again.pA, "duel is repeatable with a seed");
  // armor: more armor is more cover, less is less, the clone leaves the ship alone
  const epa = BM.measureArmor(ships);
  const more = BM.withArmor(A, 30, epa), less = BM.withArmor(A, -Math.round(A.armorTiles / 2), epa), none = BM.withArmor(A, -A.armorTiles, epa);
  ok(more.armorTiles === A.armorTiles + 30 && more.armorCover > A.armorCover && more.armorReduction > A.armorReduction, `withArmor +30: cover ${pct(A.armorCover)} -> ${pct(more.armorCover)}`);
  ok(less.armorCover < A.armorCover && none.armorCover === 0 && none.armorTiles === 0, `withArmor -half: ${pct(less.armorCover)}, none: ${pct(none.armorCover)}`);
  ok(A.rooms.every((x, i) => x !== more.rooms[i]) && Math.abs(BM.fromTop(layouts[0]).armorCover - A.armorCover) < 1e-12, "withArmor copies the rooms (the ship itself is unchanged)");
  // armor matters: each touching tile adds its value, and it cuts the system damage that also comes off the hull
  // (averaged over 5 ships: a single ship's number moves with each data refresh)
  let wNone = 0, wMore = 0;
  ships.slice(0, 5).forEach((S) => {
    wNone += BM.duel(S, BM.withArmor(S, -S.armorTiles, epa), 600, 4).pA / 5;
    wMore += BM.duel(BM.withArmor(S, 30, epa), S, 600, 4).pA / 5;
  });
  ok(wNone > 0.54 && wMore > 0.5, `armor matters: ${pct(wNone)} against itself without armor, ${pct(wMore)} with 30 more against itself (5 ships)`);
  // the flip point search: the steps it yields and a result in the form the page shows
  const g = BM.armorFlip(A, B, { sims: 200, edgesPerArmor: epa });
  let x, steps = 0;
  while (!(x = g.next()).done) { steps++; ok(x.value.p >= 0 && x.value.p <= 1 && Number.isInteger(x.value.k), "armorFlip step"); }
  const f = x.value;
  ok(f && f.under && f.fav && f.under.side !== f.fav.side && Math.abs(f.start.a + f.start.b - 1) < 1e-9, `armorFlip: ${steps} steps; underdog ${f.under.side} flips at ${f.under.k}, favourite ${f.fav.side} at ${f.fav.k}`);
  if (f.under.k != null && f.under.k > 0) ok(f.under.curve.some(([k, p]) => k === f.under.k && p >= 0.5), "armorFlip: at the flip the underdog is favoured");
  if (f.fav.k != null) ok(f.fav.curve.some(([k, p]) => k === f.fav.k && p < 0.5) && f.fav.k < 0, "armorFlip: at the flip the favourite is not favoured");
  // a ship with far fewer weapons than its enemy: armor alone cannot save it, and the search says so (k null) or needs many tiles
  const weak = variant(0, " -weapons", (r) => !["Laser", "Missile", "Cannon", "Carrier", "Teleport"].includes(r[4]));
  const gw = BM.armorFlip(weak, B, { sims: 150, edgesPerArmor: epa, maxAdd: 60 });
  let xw; while (!(xw = gw.next()).done);
  ok(xw.value.under.side === "a" && (xw.value.under.k === null || xw.value.under.k > 20), `armorFlip: a ship with no weapons is not saved by a little armor (${xw.value.under.k})`);
  // one ship against many: one row per opponent, in order, the same as single duels with the same seed
  const list = ships.slice(0, 6);
  const rows = [...BM.vsMany(A, list, 100, 3)].map((y) => y.row);
  ok(rows.length === 6 && rows.every((row, i) => row.id === list[i].id && Math.abs(row.pA - BM.duel(A, list[i], 100, 3).pA) < 1e-12), "vsMany: a row per ship, as single duels");
  const sm = BM.summarize(rows);
  ok(sm.n === 6 && sm.wins === rows.filter((r) => r.pA > 0.5).length && sm.worst[0].pA <= sm.best[0].pA && Math.abs(sm.avg - rows.reduce((t, r) => t + r.pA, 0) / 6) < 1e-12, `summarize: average ${pct(sm.avg)}, favoured in ${sm.wins} of 6`);
  const self = rows[0];
  ok(Math.abs(self.pA - 0.5) < 0.12, `vsMany includes the ship itself near 50% (${pct(self.pA)})`);
}

// ---------------------------------------------------------------- fight rules, one shot at a time
{
  const T = BM._t, C = BM.constants;
  // a small ship: a 2x2 laser with 4 armor tiles beside it (one per side edge... two on top, two below), a reactor, a shield
  const mini = (armor) => BM.fromTop({ rank: 900 + armor, name: "mini" + armor, ship_name: "x", rooms: [
    [0, 0, 2, 2, "Laser", "", "Plasma Discharger"], [3, 0, 3, 2, "Reactor", "", "Small Reactor"], [7, 0, 3, 2, "Shield", "", "Shield Generator"],
    ...[[0, -1], [1, -1], [0, 2], [1, 2]].slice(0, armor).map(([x, y]) => [x, y, 1, 1, "Armor", "", "Armor"])] });
  const s0 = mini(0), s4 = mini(4), R = T.rng(1);
  const las = (s) => s.rooms.find((r) => r.role === "laser");
  const V = s4.armorPct, D4 = las(s4).defBonus + 4 * V * C.ARMOR_SCALE;
  ok(Math.abs(BM.reduction(las(s4)) - D4 / (100 + D4)) < 1e-9 && BM.reduction(las(s0)) < BM.reduction(las(s4)),
    `armor stacks: 4 touching tiles of ${V} give ${pct(BM.reduction(las(s4)))} less system damage (none: ${pct(BM.reduction(las(s0)))})`);
  ok(T.roomHp(las(s4)) === las(s4).power && T.roomHp({ power: 0, w: 3, h: 2 }) === 6 * C.ROOM_HP_PER_TILE, `room HP: a powered room has its power bars (${las(s4).power}), others per tile`);
  // aim: weapons first, then shields, then reactors
  const st = T.state(s4, R);
  ok(st.rooms[T.aimed(st)].r.role === "laser", "targeting: the laser is aimed at first");
  st.rooms[T.aimed(st)].hp = 0;
  ok(st.rooms[T.aimed(st)].r.role === "shield", "targeting: then the shield room");
  st.rooms[T.aimed(st)].hp = 0;
  ok(st.rooms[T.aimed(st)].r.role === "reactor", "targeting: then the reactor");
  // one shot: shields soak it, hull damage skips armor, system damage is cut by armor, destroyed rooms pass it to the hull
  const shoot = (s, shot, prep) => {
    const att = T.state(s0, T.rng(2)), def = T.state(s, T.rng(3));
    const aim = C.AIM; C.AIM = 1;
    if (prep) prep(def);
    const h0 = def.hull, rm = def.rooms.map((x) => x.hp);
    T.land(att, def, shot, "laser", 1, T.rng(4), 0, true);
    C.AIM = aim;
    return { hull: h0 - def.hull, room: def.rooms.map((x, k) => rm[k] - x.hp), shield: def.shield };
  };
  const up = shoot(s4, { sh: 1, sy: 2, t: "Laser" });
  ok(up.hull === 0 && up.room.every((v) => v === 0) && up.shield === s4.shieldPool - 1, `shields soak a laser shot while up (shield ${s4.shieldPool} -> ${up.shield})`);
  const noSh = (d) => { d.shield = 0; };
  const hu = shoot(s4, { hu: 2, t: "Laser" }, noSh), sy4 = shoot(s4, { sy: 2, t: "Laser" }, noSh), sy0 = shoot(s0, { sy: 2, t: "Laser" }, noSh);
  ok(Math.abs(hu.hull - 2) < 1e-9 && hu.room.every((v) => v === 0), `hull damage goes to the hull only, armor does not cut it (${hu.hull})`);
  const red = BM.reduction(las(s4));
  ok(Math.abs(sy4.room[0] - 2 * (1 - red)) < 1e-9 && Math.abs(sy4.hull - 2 * (1 - red) * C.SYSTEM_TO_HULL) < 1e-9 && sy0.room[0] > sy4.room[0],
    `system damage: room and hull take ${sy4.room[0].toFixed(2)} with armor, ${sy0.room[0].toFixed(2)} without`);
  const dead = shoot(s4, { sy: 2, ap: 1, t: "Laser" }, (d) => { d.shield = 0; d.rooms.forEach((x) => { x.hp = 0; x.red = red; }); });
  ok(Math.abs(dead.hull - 2 * (1 - red)) < 1e-9, `a destroyed room passes system damage (not AP) to the hull (${dead.hull.toFixed(2)})`);
  // a destroyed weapon stops firing; a damaged one fires slower
  const a1 = T.state(s4, T.rng(5)), d1 = T.state(s0, T.rng(6));
  a1.rooms.forEach((x) => { x.next = 0; });
  T.fire(a1, d1, 0, T.rng(7));
  const fired = a1.stats.fired;
  const a2 = T.state(s4, T.rng(5)); a2.rooms.forEach((x) => { x.next = 0; if (x.r.role === "laser") x.hp = 0; });
  T.fire(a2, d1, 0, T.rng(7));
  ok(fired > 0 && a2.stats.fired === 0, `a destroyed weapon stops firing (${fired} shots -> ${a2.stats.fired})`);
  const a3 = T.state(s4, T.rng(5)); a3.rooms.forEach((x) => { x.next = 0; if (x.r.role === "laser") x.hp = x.max / 2; });
  T.fire(a3, d1, 0, T.rng(7)); T.fire(a1, d1, 0.01, T.rng(7));
  const w1 = a1.weapons[0], w3 = a3.weapons[0];
  ok(w3.next > w1.next, `a half-destroyed weapon reloads slower (${w1.next.toFixed(1)} s -> ${w3.next.toFixed(1)} s)`);
}
{
  // focused fire: weapons are destroyed more often, and earlier, than with spread shots
  const aim = BM.constants.AIM;
  const lost = (a) => { BM.constants.AIM = a; let w = 0, all = 0;
    for (let i = 0; i < 10; i++) { const r = BM.replay(ships[i], ships[i + 20], { pool: 8 }); all += r.events.length; w += r.events.filter((e) => ["laser", "missile", "craft", "board"].includes(e.role)).length; }
    return [w / 10, all / 10]; };
  const [wf, af] = lost(aim), [ws, as] = lost(0);
  BM.constants.AIM = aim;
  const dw = BM.duel(ships[0], ships[20], 300, 8);
  ok(dw.a.weaponsLost > 0 && dw.a.weaponsLost <= dw.a.knocked, `duel counts enemy weapons knocked out (${dw.a.weaponsLost.toFixed(1)} of ${dw.a.knocked.toFixed(1)} rooms)`);
  ok(wf > ws + 1, `targeting: ${wf.toFixed(1)} weapons destroyed per replay (of ${af.toFixed(1)} rooms), ${ws.toFixed(1)} (of ${as.toFixed(1)}) with shots spread at random`);
}

// better-ranked ship win rate (for the README), 80 fights per pair, by rank gap
if (process.argv.includes("--rank")) {
  let w = 0, n = 0;
  const gaps = [[1, 9], [10, 29], [30, 59], [60, 99]], g = gaps.map(() => [0, 0]);
  for (let i = 0; i < ships.length; i++) for (let j = i + 1; j < ships.length; j++) {
    const p = BM.duel(ships[i], ships[j], 80).pA, d = ships[j].rank - ships[i].rank, k = gaps.findIndex(([lo, hi]) => d >= lo && d <= hi);
    w += p; n++; if (k >= 0) { g[k][0] += p; g[k][1]++; }
  }
  console.log(`better-ranked ship wins ${pct(w / n)} of ${n} pairs; by rank gap: ` + gaps.map(([lo, hi], k) => `${lo}-${hi}: ${pct(g[k][0] / g[k][1])}`).join(", "));
}
console.log(fails ? `${fails} check(s) failed` : "all checks passed");
process.exit(fails ? 1 : 0);
