"use strict";
// Layout measures and comparisons behind the Top 100 page's Layout types, Room pairs, Player changes and Closest
// ship tabs (js/analyzetypes.js draws them). No page code here: tools/test_layout_types.js runs it in Node and checks
// it gives the numbers tools/layout_types_top.py stored in data/top_types.json for every top ship.
//   features(layout, hullRows, doc) -> {f: [value per doc.features], map: "0-9 digits", mix: [rooms per doc.cats]}
//   layout = {rooms: [{x, y, w, h, cat, name}], armor: [[x, y]], lifts: [[x, yTop, yBottom]], vents: [[x, y]]}
//   similarity(a, b, doc) -> {score, shape, mix, place} (0-1, 1 = the same)
//   closest(mine, doc, opts) -> the top ships most like mine, best first
//   differences(mine, theirs, doc) -> [plain-words difference], biggest first
//   nearestType(f, doc) -> the layout type whose centre is closest
//   undoDiff(rooms, d) -> the compact room rows before a Player changes diff
const LayoutTypes = (() => {
  const KIND = { reactor: "priority", shield: "priority", priority: "priority", crew: "noncombat", noncombat: "noncombat", resource: "resource",
    command: "noncombat" };   // (as tools/analyze_top.py CAT_KIND)
  const kindOf = (cat) => KIND[cat] || "combat";

  // tools/layout_types_top.py placement(): tile-weighted centres on the hull box, combat spread, position map
  function placement(L, hullRows, GX, GY, mapKinds) {
    const inside = new Set();
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    hullRows.forEach((row, y) => [...row].forEach((c, x) => {
      if (c === ".") return;
      inside.add(x + "," + y);
      x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
    }));
    const W = x1 - x0 + 1, H = y1 - y0 + 1;
    const cell = (x, y) => Math.min(GY - 1, Math.floor(((y - y0) * GY) / H)) * GX + Math.min(GX - 1, Math.floor(((x - x0) * GX) / W));
    const hullN = new Array(GX * GY).fill(0);
    inside.forEach((k) => { const [x, y] = k.split(",").map(Number); hullN[cell(x, y)]++; });
    const cover = Object.fromEntries(mapKinds.map((k) => [k, new Array(GX * GY).fill(0)]));
    const sums = {};
    const centres = [];
    L.rooms.forEach((r) => {
      const k = kindOf(r.cat);
      const t = sums[k] || (sums[k] = [0, 0, 0]);
      for (let yy = r.y; yy < r.y + r.h; yy++) for (let xx = r.x; xx < r.x + r.w; xx++) {
        if (inside.has(xx + "," + yy) && cover[k]) cover[k][cell(xx, yy)]++;
        t[0] += (xx + 0.5 - x0) / W; t[1] += (yy + 0.5 - y0) / H; t[2]++;
      }
      if (k === "combat") centres.push([(r.x + r.w / 2 - x0) / W, (r.y + r.h / 2 - y0) / H]);
    });
    L.armor.forEach(([x, y]) => { if (inside.has(x + "," + y) && cover.armor) cover.armor[cell(x, y)]++; });
    const c = (k, i) => (sums[k] && sums[k][2] ? sums[k][i] / sums[k][2] : 0.5);
    const out = { combat_x: c("combat", 0), combat_y: c("combat", 1), priority_x: c("priority", 0), priority_y: c("priority", 1), noncombat_y: c("noncombat", 1) };
    if (centres.length) {
      const mx = centres.reduce((s, p) => s + p[0], 0) / centres.length, my = centres.reduce((s, p) => s + p[1], 0) / centres.length;
      out.combat_spread = centres.reduce((s, p) => s + Math.abs(p[0] - mx) + Math.abs(p[1] - my), 0) / centres.length;
    } else out.combat_spread = 0;
    out.map = mapKinds.map((k) => cover[k].map((n, i) => (hullN[i] ? String(Math.min(9, Math.floor((n * 9) / hullN[i] + 0.5))) : "0")).join("")).join("");
    out.nHull = inside.size;
    return out;
  }

  // tools/layout_types_top.py ship_features(): FEATURES values, position map and room mix
  function features(L, hullRows, doc) {
    const m = ShipMeasures.measure(L, hullRows);
    const [GX, GY] = doc.grid;
    const p = placement(L, hullRows, GX, GY, doc.map_kinds);
    const v = {
      lift_cols: m.lift_cols || 0, armor_100: p.nHull ? (100 * L.armor.length) / p.nHull : 0, armor_belt: m.armor_belt || 0,
      armor_edge: m.armor_edge || 0, vents: m.vents || 0, same_floor: m.same_floor || 0, edge_combat: m.edge_combat || 0, ...p,
    };
    const cnt = {};
    L.rooms.forEach((r) => { cnt[r.cat] = (cnt[r.cat] || 0) + 1; });
    return { f: doc.features.map(([k]) => +v[k]), map: p.map, mix: doc.cats.map((c) => cnt[c] || 0), extra: Object.keys(cnt).filter((c) => !doc.cats.includes(c)) };
  }

  // 0-1 likeness in three parts: layout shape (the standardised FEATURES), room mix (share per room type) and
  // placement (the position maps); score = their average
  function similarity(a, b, doc) {
    const n = doc.features.length;
    let d2 = 0;
    for (let i = 0; i < n; i++) { const z = (a.f[i] - b.f[i]) / (doc.sd[i] || 1); d2 += z * z; }
    const shape = Math.exp(-Math.sqrt(d2 / n) / 1.5);
    const ta = a.mix.reduce((s, x) => s + x, 0) || 1, tb = b.mix.reduce((s, x) => s + x, 0) || 1;
    let l1 = 0;
    for (let i = 0; i < a.mix.length; i++) l1 += Math.abs(a.mix[i] / ta - b.mix[i] / tb);
    const mix = Math.max(0, 1 - l1);
    const [GX, GY] = doc.grid, cells = GX * GY, K = doc.map_kinds.length;
    let md = 0;
    for (let c = 0; c < cells; c++) {
      let s = 0;
      for (let k = 0; k < K; k++) s += Math.abs(+a.map[k * cells + c] - +b.map[k * cells + c]) / 9;
      md += Math.min(1, s / 2);
    }
    const place = 1 - md / cells;
    return { score: (shape + mix + place) / 3, shape, mix, place };
  }

  function closest(mine, doc, opts) {
    const o = opts || {};
    return Object.entries(doc.ships)
      .filter(([rank]) => !(o.exclude != null && +rank === o.exclude) && (!o.only || o.only.has(+rank)))
      .map(([rank, s]) => ({ rank: +rank, s, sim: similarity(mine, s, doc) }))
      .sort((x, y) => y.sim.score - x.sim.score || x.rank - y.rank)
      .slice(0, o.n || 5);
  }

  function nearestType(f, doc) {
    const T = doc.types && doc.types.groups;
    if (!T || !T.length) return null;
    const z = f.map((v, i) => (v - doc.mean[i]) / (doc.sd[i] || 1));
    let best = null;
    T.forEach((t) => {
      const d = t.z.reduce((s, c, i) => s + (z[i] - c) ** 2, 0);
      if (!best || d < best.d) best = { t, d };
    });
    return best.t;
  }

  // per feature: how the other layout differs, in words (theirs is more / less)
  const COMPARE = {
    lift_cols: ["more lift columns", "fewer lift columns"], armor_100: ["more armor", "less armor"],
    armor_belt: ["more armor in belts between decks", "less armor in belts between decks"],
    armor_edge: ["more armor on the hull edge", "less armor on the hull edge"], vents: ["more service vents", "fewer service vents"],
    same_floor: ["more rooms lined up on shared floor rows", "more staggered floors"],
    edge_combat: ["combat rooms more on the hull edge", "combat rooms further inside"],
    combat_x: ["combat rooms further right", "combat rooms further left"], combat_y: ["combat rooms lower down", "combat rooms higher up"],
    combat_spread: ["combat rooms more spread out", "combat rooms packed closer together"],
    priority_x: ["reactors and shields further right", "reactors and shields further left"],
    priority_y: ["reactors and shields lower down", "reactors and shields higher up"],
    noncombat_y: ["non-combat rooms lower down", "non-combat rooms higher up"],
  };
  const KIND_WORDS = { priority: "reactors and shields", combat: "combat rooms", noncombat: "non-combat rooms", resource: "resource rooms", armor: "armor" };
  const REGION = [["top left", "top middle", "top right"], ["middle left", "centre", "middle right"], ["bottom left", "bottom middle", "bottom right"]];
  const pc = (v) => Math.round(v * 100) + "%";
  // one measure, theirs against yours, in words
  function sayValues(k, label, kind, t, m) {
    if (/_x$/.test(k)) return `centre ${pc(t)} of the way across, yours ${pc(m)}`;
    if (/_y$/.test(k)) return `centre ${pc(t)} of the way down, yours ${pc(m)}`;
    const f = (v) => (kind === "%" || kind === "p" ? pc(v) : String(Math.round(v * 10) / 10));
    return `${label.toLowerCase()}: ${f(t)} against your ${f(m)}`;
  }

  // [{text, size}] biggest first: room counts, layout measures (1+ standard deviation apart) and the 3 x 3 hull
  // region where a kind of room (or armor) covers the most different share
  function differences(mine, theirs, doc, labelOf) {
    const out = [];
    const lab = labelOf || ((c) => c);
    doc.cats.forEach((c, i) => {
      const d = theirs.mix[i] - mine.mix[i];
      if (Math.abs(d) >= 1) out.push({ size: Math.abs(d) / 1.5, text: `${Math.abs(d)} ${d > 0 ? "more" : "fewer"} ${lab(c)} room${Math.abs(d) === 1 ? "" : "s"} (${theirs.mix[i]} against your ${mine.mix[i]})` });
    });
    doc.features.forEach(([k, label, kind], i) => {
      const z = (theirs.f[i] - mine.f[i]) / (doc.sd[i] || 1);
      if (Math.abs(z) >= 1 && COMPARE[k]) out.push({ size: Math.abs(z), text: `${COMPARE[k][z > 0 ? 0 : 1]} (${sayValues(k, label, kind, theirs.f[i], mine.f[i])})` });
    });
    const [GX, GY] = doc.grid, cells = GX * GY;
    doc.map_kinds.forEach((k, ki) => {
      const reg = Array.from({ length: 9 }, () => [0, 0, 0]);
      for (let c = 0; c < cells; c++) {
        const r = Math.min(2, Math.floor(((Math.floor(c / GX) + 0.5) * 3) / GY)) * 3 + Math.min(2, Math.floor((((c % GX) + 0.5) * 3) / GX));
        reg[r][0] += +theirs.map[ki * cells + c] / 9; reg[r][1] += +mine.map[ki * cells + c] / 9; reg[r][2]++;
      }
      let best = null;
      reg.forEach(([t, m, n], r) => { if (n && (!best || Math.abs(t - m) / n > Math.abs(best.t - best.m))) best = { t: t / n, m: m / n, r }; });
      if (best && Math.abs(best.t - best.m) >= 0.2) {
        out.push({ size: Math.abs(best.t - best.m) * 4, text: `${best.t > best.m ? "more" : "less"} ${KIND_WORDS[k]} in the ${REGION[Math.floor(best.r / 3)][best.r % 3]} of the hull ` +
          `(${pc(best.t)} of that part against your ${pc(best.m)})` });
      }
    });
    return out.sort((a, b) => b.size - a.size);
  }

  // Player changes: rows before = rows after - added + removed (rooms by their full row; armor, lift, vent tiles)
  const STRUCT = { Armor: "a+", Wall: "a+", Lift: "l+", Corridor: "v+" };
  function undoDiff(rows, d) {
    const key = (r) => JSON.stringify(r);
    const take = new Map();
    d.add.forEach((r) => take.set(key(r), (take.get(key(r)) || 0) + 1));
    const tiles = (k) => new Set(d[k].map(([x, y]) => x + "," + y));
    const drop = { "a+": tiles("a+"), "l+": tiles("l+"), "v+": tiles("v+") };
    const out = [];
    rows.forEach((r) => {
      const s = STRUCT[r[4]];
      if (s) { if (!drop[s].has(r[0] + "," + r[1])) out.push(r); return; }
      const n = take.get(key(r)) || 0;
      if (n) take.set(key(r), n - 1); else out.push(r);
    });
    d.rm.forEach((r) => out.push(r));
    d["a-"].forEach(([x, y]) => out.push([x, y, 1, 1, "Armor", "", "Armor"]));
    d["l-"].forEach(([x, y]) => out.push([x, y, 1, 1, "Lift", "", "Lift"]));
    d["v-"].forEach(([x, y]) => out.push([x, y, 1, 1, "Corridor", "", "Service Vent"]));
    return out;
  }

  return { kindOf, placement, features, similarity, closest, nearestType, differences, undoDiff };
})();
if (typeof module !== "undefined") module.exports = LayoutTypes;
