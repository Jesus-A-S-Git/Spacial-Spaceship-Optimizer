"use strict";
// Per-layout measures of one ship, the same as tools/analyze_top.py layout_measures (decks, armor belts, lifts, vents,
// hull edge, armor per room kind, neighbours, gates, hull use) without the crew-path group (that needs the optimizer's
// walking model). The Top 100 page's "Your ship" tab measures a pasted layout with it and compares it with
// data/top_ships.json (the same measures of every top ship); tools/test_shipmeasures.js checks that this gives the
// Python numbers on every top layout.
//   measure(layout, hullRows) -> {key: value or null}
//   layout = {rooms: [{x, y, w, h, cat, name}], armor: [[x, y]], lifts: [[x, yTop, yBottom]], vents: [[x, y]]}
//   hullRows = hull rows as in data/ships.json ("." = outside the hull)
const ShipMeasures = (() => {
  const KIND = {
    reactor: "priority", shield: "priority", priority: "priority", crew: "noncombat", noncombat: "noncombat", resource: "resource",
    command: "noncombat",                               // (as tools/analyze_top.py CAT_KIND: no power, no crew work)
  };
  const kindOf = (cat) => KIND[cat] || "combat";
  const K = (x, y) => x + "," + y;
  const ring = (x, y, w, h) => {
    const t = [];
    for (let xx = x; xx < x + w; xx++) t.push([xx, y - 1]);
    for (let xx = x; xx < x + w; xx++) t.push([xx, y + h]);
    for (let yy = y; yy < y + h; yy++) t.push([x - 1, yy]);
    for (let yy = y; yy < y + h; yy++) t.push([x + w, yy]);
    return t;
  };
  // Python's round(): halves to even (q3 below picks its element with it)
  const roundHalfEven = (v) => { const f = Math.floor(v), d = v - f; return d > 0.5 ? f + 1 : d < 0.5 ? f : (f % 2 === 0 ? f : f + 1); };
  // analyze_top.q3: [lower quartile, median, upper quartile] picked from the sorted values ([0, 0, 0] when empty)
  function q3(v) {
    if (!v.length) return [0, 0, 0];
    const s = v.slice().sort((a, b) => a - b);
    const pick = (q) => s[Math.min(s.length - 1, Math.max(0, roundHalfEven(q * (s.length - 1))))];
    return [pick(0.25), pick(0.5), pick(0.75)];
  }
  const median = (v) => { const s = v.slice().sort((a, b) => a - b), n = s.length; return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2; };
  const mean = (v) => v.reduce((a, b) => a + b, 0) / v.length;
  // Python round(v, 3): rounds the exact value of the double (toFixed does too), exact halves to even
  const r3 = (v) => {
    const t = Math.abs(v).toFixed(30);
    if (/^\d+\.\d{3}50*$/.test(t)) return roundHalfEven(v * 1000) / 1000;
    return +v.toFixed(3);
  };
  const gateKind = (name) => {
    const n = String(name || "").toLowerCase();
    return n.includes("interdictor") ? "interdictor" : n.includes("security gate") ? "security" : n.includes("repulsor") ? "repulsor" : null;
  };

  function measure(L, hullRows) {
    const R = L.rooms.map((r) => ({ ...r, kind: kindOf(r.cat) }));
    const inside = new Set();
    const cols = new Map();
    hullRows.forEach((row, y) => [...row].forEach((c, x) => {
      if (c === ".") return;
      inside.add(K(x, y));
      if (!cols.has(x)) cols.set(x, []);
      cols.get(x).push(y);
    }));
    const occ = new Map();
    R.forEach((r, i) => { for (let yy = r.y; yy < r.y + r.h; yy++) for (let xx = r.x; xx < r.x + r.w; xx++) occ.set(K(xx, yy), i); });
    const arm = new Set(L.armor.map(([x, y]) => K(x, y)));
    const liftCells = [];
    L.lifts.forEach(([x, a, b]) => { for (let y = a; y <= b; y++) liftCells.push([x, y]); });
    const lift = new Set(liftCells.map(([x, y]) => K(x, y)));
    const vent = new Set(L.vents.map(([x, y]) => K(x, y)));
    const out = { n_rooms: R.length, n_armor: L.armor.length, n_hull: inside.size };
    if (R.length && inside.size) Object.assign(out, structure());
    Object.assign(out, kinds());
    return out;

    // ---- analyze_top.layout_structure on this ship alone
    function structure() {
      const o = {};
      const xs = [...cols.keys()], x0 = Math.min(...xs), x1 = Math.max(...xs), width = x1 - x0 + 1;
      const floor = R.map((r) => r.y + r.h - 1);
      const gap = { "0": 0, "1": 0, "2+": 0 }, fill = {};
      const stacked = [], rowsPer = [];
      for (const [x, ys] of cols) {
        const ids = new Set(ys.map((y) => occ.get(K(x, y))).filter((v) => v != null));
        const fl = [...new Set([...ids].map((i) => floor[i]))].sort((a, b) => a - b);
        if (!fl.length) continue;
        stacked.push(fl.length);
        rowsPer.push(ys.length / fl.length);
        for (let i = 0; i + 1 < fl.length; i++) {
          const a = fl[i], b = fl[i + 1];
          const e = b - a - R[occ.get(K(x, b))].h;
          gap[e <= 0 ? "0" : e === 1 ? "1" : "2+"]++;
          if (e === 1) {
            const t = K(x, a + 1);
            const f = arm.has(t) ? "armor" : lift.has(t) ? "lift" : vent.has(t) ? "vent" : occ.has(t) ? "room" : "empty";
            fill[f] = (fill[f] || 0) + 1;
          }
        }
      }
      o.decks = stacked.length ? median(stacked) : null;
      o.decks_max = stacked.length ? Math.max(...stacked) : null;
      o.rows_per_deck = rowsPer.length ? r3(median(rowsPer)) : null;
      o.floor_rows = new Set(floor).size;
      o.h2 = r3(R.filter((r) => r.h === 2).length / R.length);
      const pairs = new Set();
      R.forEach((r, i) => { for (let yy = r.y; yy < r.y + r.h; yy++) { const j = occ.get(K(r.x + r.w, yy)); if (j != null) pairs.add(i + "|" + j); } });
      const pl = [...pairs].map((p) => p.split("|").map(Number));
      o.same_floor = pl.length ? r3(pl.filter(([i, j]) => floor[i] === floor[j]).length / pl.length) : 0;
      const ng = gap["0"] + gap["1"] + gap["2+"];
      for (const k of ["0", "1", "2+"]) o["gap_" + k] = ng ? r3(gap[k] / ng) : null;
      const nf = Object.values(fill).reduce((a, b) => a + b, 0);
      o.gap_fill_armor = nf ? r3((fill.armor || 0) / nf) : null;
      // armor: belt / column / hull edge / other, rooms touched
      const cls = { belt: 0, column: 0, edge: 0, other: 0 };
      let two = 0;
      L.armor.forEach(([x, y]) => {
        const [up, dn, lf, rt] = [[x, y - 1], [x, y + 1], [x - 1, y], [x + 1, y]].map(([a, b]) => occ.get(K(a, b)));
        const n = new Set([up, dn, lf, rt].filter((v) => v != null)).size;
        if (n >= 2) two++;
        const edge = [[x, y - 1], [x, y + 1], [x - 1, y], [x + 1, y]].some(([a, b]) => !inside.has(K(a, b)));
        cls[up != null && dn != null ? "belt" : lf != null && rt != null ? "column" : edge ? "edge" : "other"]++;
      });
      const na = L.armor.length;
      for (const k of Object.keys(cls)) o["armor_" + k] = na ? r3(cls[k] / na) : 0;
      o.armor_2plus = na ? r3(two / na) : 0;
      // lifts
      const lx = [...new Set(L.lifts.map((s) => s[0]))].sort((a, b) => a - b);
      o.lift_cols = lx.length;
      o.lift_segs = L.lifts.length;
      if (L.lifts.length) {
        const len = [], floors = [];
        L.lifts.forEach(([x, a, b]) => {
          len.push((b - a + 1) / Math.max(1, (cols.get(x) || []).length || 1));
          const served = new Set();
          for (let y = a; y <= b; y++) for (const xx of [x - 1, x + 1]) {
            const i = occ.get(K(xx, y));
            if (i != null && floor[i] === y) served.add(y);
          }
          floors.push(served.size);
        });
        o.lift_len = r3(q3(len)[1]);
        o.lift_floors = q3(floors)[1];
        const mid = lx.filter((x) => { const p = (x - x0) / Math.max(1, width - 1); return p >= 1 / 3 && p <= 2 / 3; }).length;
        o.lift_middle = r3(mid / lx.length);
        o.lift_gap = lx.length >= 2 ? r3(q3(lx.slice(1).map((b, i) => (b - lx[i]) / width))[1]) : null;
      } else {
        o.lift_len = o.lift_floors = o.lift_middle = o.lift_gap = null;
      }
      // vents
      o.vents = L.vents.length;
      const at = { "between rooms": 0, "next to a lift": 0, "in a belt": 0, "hull edge": 0, other: 0 };
      L.vents.forEach(([x, y]) => {
        const lf = occ.get(K(x - 1, y)), rt = occ.get(K(x + 1, y));
        const near = [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]];
        at[lf != null && rt != null && floor[lf] === y && floor[rt] === y ? "between rooms"
          : lift.has(K(x - 1, y)) || lift.has(K(x + 1, y)) ? "next to a lift"
          : occ.has(K(x, y - 1)) && occ.has(K(x, y + 1)) ? "in a belt"
          : near.some(([a, b]) => !inside.has(K(a, b))) ? "hull edge" : "other"]++;
      });
      for (const k of ["between rooms", "hull edge", "in a belt", "next to a lift"]) o["vent_" + k] = L.vents.length ? r3(at[k] / L.vents.length) : null;
      // hull use
      const n = inside.size;
      let rt = 0, at2 = 0, lt = 0, vt = 0;
      inside.forEach((t) => { if (occ.has(t)) rt++; if (arm.has(t)) at2++; if (lift.has(t)) lt++; if (vent.has(t)) vt++; });
      o.use_rooms = r3(rt / n); o.use_armor = r3(at2 / n); o.use_lifts = r3(lt / n); o.use_vents = r3(vt / n);
      o.use_empty = r3(Math.max(0, 1 - (rt + at2 + lt + vt) / n));
      return o;
    }

    // ---- analyse (armor per room kind, hull edge per kind), neighbours, gates
    function kinds() {
      const o = {};
      const touch = {}, edge = {}, gates = { interdictor: [], security: [] };
      let same = 0;
      const what = (t) => (!inside.has(t) ? "edge" : arm.has(t) ? "armor" : lift.has(t) ? "lift" : vent.has(t) ? "vent" : occ.has(t) ? "room" : "empty");
      R.forEach((r, i) => {
        const rg = ring(r.x, r.y, r.w, r.h);
        const e = edge[r.kind] || (edge[r.kind] = [0, 0]);
        e[0] += rg.filter(([x, y]) => !inside.has(K(x, y))).length;
        e[1] += rg.length;
        if (r.kind === "priority" || r.kind === "combat") (touch[r.cat] || (touch[r.cat] = [])).push(rg.filter(([x, y]) => arm.has(K(x, y))).length);
        const nb = new Set(rg.map(([x, y]) => occ.get(K(x, y))).filter((v) => v != null && v !== i));
        if ([...nb].some((j) => R[j].kind === r.kind)) same++;
        const g = (r.kind === "priority" || r.kind === "combat") && gateKind(r.name);
        if (g && gates[g]) {
          const side = (xx) => { for (let yy = r.y; yy < r.y + r.h; yy++) if (what(K(xx, yy)) === "lift") return true; return false; };
          gates[g].push([rg.filter(([x, y]) => what(K(x, y)) === "armor").length / rg.length, side(r.x - 1) || side(r.x + r.w)]);
        }
      });
      const byKind = { priority: [], combat: [] };
      Object.entries(touch).forEach(([c, v]) => byKind[kindOf(c)].push(q3(v)[1]));
      for (const k of ["priority", "combat"]) o["armor_touch_" + k] = byKind[k].length ? mean(byKind[k]) : null;
      for (const k of ["priority", "combat", "noncombat", "resource"]) o["edge_" + k] = edge[k] && edge[k][1] ? edge[k][0] / edge[k][1] : null;
      o.nb_same_kind = R.length ? same / R.length : null;
      for (const k of ["interdictor", "security"]) {
        const v = gates[k];
        o[`gate_${k}_armor`] = v.length ? r3(mean(v.map((x) => x[0]))) : null;
        o[`gate_${k}_lift`] = v.length ? r3(v.filter((x) => x[1]).length / v.length) : null;
      }
      return o;
    }
  }
  return { measure, q3, kindOf };
})();
if (typeof module !== "undefined") module.exports = ShipMeasures;
