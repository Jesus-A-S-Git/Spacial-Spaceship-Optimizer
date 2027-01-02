"use strict";
// Layout editor check ("lint"): plain-language notes on a legal layout, each with the pieces it is about and, where
// it can, a fix. check(doc, opts) returns [{id, kind, text, pieces: [{type, i}], tiles: [[x, y]], fix}] where fix is
//   {kind: "state", state, label}   a local edit (cut a lift end, remove a vent, add a lift or vents)
//   {kind: "armor", armor, label}   another armor count (the engine places the armor)
//   {kind: "move", room, spots, label}   move one room to the best of these spots (the page asks the engine)
// or null. The page scores the fix before it is applied. Crew walking is the engine's (ship_layout_finder.walk_set,
// build_graph, vent_links): the floor rows of the rooms crew walk through and the lift tiles; tiles side by side
// join, lift tiles join up and down, a vent joins the floors on its left and right on its row.
// Needs js/categories.js and js/editorcore.js loaded first (tools/test_editor.js checks it in node).
const EditorLint = (() => {
  const E = EditorCore;
  const FAR = 14, MOVE_NEAR = 6, LIFT_REACH = 12, GAP_MAX = 3, WASTE_MIN = 3, MAX_ITEMS = 6;
  const fighting = (r) => r.kind === "priority" || r.kind === "combat";
  const ring = (x, y, w, h) => { const t = []; for (let k = 0; k < w; k++) t.push([x + k, y - 1], [x + k, y + h]); for (let k = 0; k < h; k++) t.push([x - 1, y + k], [x + w, y + k]); return t; };
  const K = (x, y) => x + "," + y;

  // the crew's walking graph as connected parts: {part(x, y) (null = not walkable), anchor(i), main, rs, occ}
  function walkModel(doc, state, opts) {
    opts = opts || {};
    const d = Object.assign({}, doc, { state }), rs = E.rooms(d), occ = E.occupancy(d, rs);
    const walkNC = opts.walkNoncombat !== false, game = opts.ventGameLinks !== false;
    const walk = new Set(), floorOf = new Map(), up = new Map();
    const find = (k) => { let r = k; while (up.get(r) !== r) r = up.get(r); while (up.get(k) !== r) { const n = up.get(k); up.set(k, r); k = n; } return r; };
    const add = (k) => { if (!up.has(k)) up.set(k, k); };
    const join = (a, b) => { add(a); add(b); const ra = find(a), rb = find(b); if (ra !== rb) up.set(ra, rb); };
    state.pos.forEach(([x, y], i) => {
      const r = rs[i];
      if (!r || !(fighting(r) || walkNC)) return;
      for (let k = 0; k < r.w; k++) { walk.add(K(x + k, y + r.h - 1)); floorOf.set(K(x + k, y + r.h - 1), i); }
    });
    occ.lifts.forEach((_, k) => walk.add(k));
    walk.forEach((k) => { add(k); const [x, y] = k.split(",").map(Number); if (walk.has(K(x + 1, y))) join(k, K(x + 1, y)); });
    occ.lifts.forEach((_, k) => { const [x, y] = k.split(",").map(Number); if (occ.lifts.has(K(x, y + 1))) join(k, K(x, y + 1)); });
    state.vents.forEach(([vx, vy]) => {
      const v = "v" + K(vx, vy);
      add(v);
      [-1, 1].forEach((dx) => {
        const t = K(vx + dx, vy), i = floorOf.get(t);
        if (i != null && (game || fighting(rs[i]))) join(v, t);
        if (game && (occ.vents.has(t))) join(v, "v" + t);
        if (game && occ.lifts.has(t)) join(v, t);
      });
    });
    const part = (x, y) => (walk.has(K(x, y)) ? find(K(x, y)) : null);
    const anchor = (i) => { const [x, y] = state.pos[i], r = rs[i]; return part(x + ((r.w - 1) >> 1), y + r.h - 1); };
    // the main part: the one with the most fighting rooms
    const count = new Map();
    rs.forEach((r, i) => { if (fighting(r)) { const p = anchor(i); if (p) count.set(p, (count.get(p) || 0) + 1); } });
    const main = [...count.entries()].sort((a, b) => b[1] - a[1])[0];
    return { part, anchor, main: main ? main[0] : null, rs, occ, walk, floorOf };
  }

  const freeAt = (doc, m, c, y) => E.freeTile(doc.hull, c, y) && !m.occ.tiles.has(K(c, y)) && !m.occ.lifts.has(K(c, y)) && !m.occ.vents.has(K(c, y));
  // free tiles just left or right of these walkable tiles, where a lift could start: [[x, y, cost]]
  function liftStarts(doc, m, tiles, cost) {
    const out = [], seen = new Set();
    tiles.forEach(([x, y]) => [x - 1, x + 1].forEach((c) => { if (!seen.has(K(c, y)) && freeAt(doc, m, c, y)) { seen.add(K(c, y)); out.push([c, y, cost ? cost(c, y) : 0]); } }));
    return out;
  }
  // the shortest new lift from one of the starts whose other end is beside a tile `target(x, y)` accepts, or joins a
  // lift in the same column there: [x, y0, y1] or null
  function liftFor(doc, m, starts, target) {
    let best = null;
    starts.forEach(([c, f, extra]) => {
      [-1, 1].forEach((dir) => {
        for (let n = 1; n <= LIFT_REACH; n++) {
          const yy = f + dir * n, cost = n + (extra || 0);
          if (best && cost >= best.cost) return;
          if (m.occ.lifts.has(K(c, yy)) && target(c, yy)) { if (n >= 2) best = { cost, l: [c, Math.min(f, yy - dir), Math.max(f, yy - dir)] }; return; }
          if (!freeAt(doc, m, c, yy)) return;
          if (target(c - 1, yy) || target(c + 1, yy)) { best = { cost, l: [c, Math.min(f, yy), Math.max(f, yy)] }; return; }
        }
      });
    });
    return best ? best.l : null;
  }
  // the walkable tiles of one part, and of the run of floor a room stands on
  const partTiles = (m, p) => [...m.walk].filter((k) => { const [x, y] = k.split(",").map(Number); return m.part(x, y) === p; }).map((k) => k.split(",").map(Number));
  function runOf(m, st, i) {
    const [x, y] = st.pos[i], r = m.rs[i], f = y + r.h - 1, out = [];
    for (let c = x; m.walk.has(K(c, f)); c--) out.push([c, f]);
    for (let c = x + 1; m.walk.has(K(c, f)); c++) out.push([c, f]);
    return out;
  }
  // free tiles on the room's floor row between it and a tile target accepts (at most GAP_MAX): [[x, y]] or null
  function ventGap(doc, state, m, i, target, game) {
    const [x, y] = state.pos[i], r = m.rs[i], f = y + r.h - 1;
    const free = (c) => E.freeTile(doc.hull, c, f) && !m.occ.tiles.has(K(c, f)) && !m.occ.lifts.has(K(c, f)) && !m.occ.vents.has(K(c, f));
    let best = null;
    [[-1, x - 1], [1, x + r.w]].forEach(([dir, c0]) => {
      const gap = [];
      for (let c = c0; gap.length <= (game ? GAP_MAX : 1); c += dir) {
        if (target(c, f) && gap.length) { if (!best || gap.length < best.length) best = gap.slice(); return; }
        if (!free(c)) return;
        gap.push([c, f]);
      }
    });
    return best;
  }
  // game-like vents that link nothing (ship_layout_finder.useless_vents): every vent of a side-by-side run that does
  // not join two rooms or lifts, or joins only rooms crew do not fight from
  function uselessVents(state, m, game) {
    const vs = new Map(state.vents.map(([x, y], i) => [K(x, y), i])), out = [];
    const linked = (x, y) => { const s = new Set(); [-1, 1].forEach((dx) => { const i = m.floorOf.get(K(x + dx, y)); if (i != null && (game || fighting(m.rs[i]))) s.add(i); }); return s; };
    if (!game) { state.vents.forEach(([x, y], i) => { if (linked(x, y).size < 2) out.push(i); }); return out; }
    const seen = new Set();
    [...vs.keys()].map((k) => k.split(",").map(Number)).sort((a, b) => a[1] - b[1] || a[0] - b[0]).forEach(([x, y]) => {
      if (seen.has(K(x, y))) return;
      const run = [];
      for (let c = x; vs.has(K(c, y)); c++) { run.push([c, y]); seen.add(K(c, y)); }
      const ends = new Set();
      run.forEach(([c]) => linked(c, y).forEach((i) => ends.add("r" + i)));
      [run[0][0] - 1, run[run.length - 1][0] + 1].forEach((c) => { if (m.occ.lifts.has(K(c, y))) ends.add("l" + c); });
      const combat = [...ends].some((e) => e[0] === "l" || fighting(m.rs[+e.slice(1)]));
      if (ends.size < 2 || !combat) run.forEach(([c]) => out.push(vs.get(K(c, y))));
    });
    return out;
  }
  // multi-source walk from every lift tile: tiles of walking to the nearest lift, per walkable tile
  function liftDistance(state, m) {
    const dist = new Map(), q = [];
    m.occ.lifts.forEach((_, k) => { dist.set(k, 0); q.push(k); });
    for (let h = 0; h < q.length; h++) {
      const k = q[h], [x, y] = k.replace("v", "").split(",").map(Number), d = dist.get(k);
      // along the floor, and through vents (a vent tile is "v" + its tile)
      const [vx, vy] = k[0] === "v" ? k.slice(1).split(",").map(Number) : [x, y];
      [K(vx - 1, vy), K(vx + 1, vy)].forEach((n) => {
        [n, "v" + n].forEach((t) => { if ((t[0] === "v" ? m.occ.vents.has(n) : m.walk.has(t)) && !dist.has(t)) { dist.set(t, d + 1); q.push(t); } });
      });
    }
    return dist;
  }
  const cutOffCount = (doc, state, opts) => { const m = walkModel(doc, state, opts); return m.rs.filter((r, i) => fighting(r) && m.anchor(i) !== m.main).length; };

  function check(doc, opts) {
    opts = opts || {};
    const st = doc.state, pOpts = opts.problemOpts || {}, base = opts.base || {};
    if (E.blocking(E.problems(doc, pOpts)).length) return [];
    const walkOpts = { walkNoncombat: base.walk_noncombat !== false, ventGameLinks: pOpts.ventGameLinks !== false };
    const m = walkModel(doc, st, walkOpts), rs = m.rs, hull = doc.hull, out = [];
    const armor = new Set((opts.armor || []).map(([x, y]) => K(x, y)));
    const name = (i) => rs[i].name, at = (i) => st.pos[i].join(", ");
    const sel = (i) => [{ type: "room", i }];
    const cutBefore = rs.filter((r, i) => fighting(r) && m.anchor(i) !== m.main).length;
    // a local fix is offered only when it keeps the layout legal and cuts no room off
    const safe = (state) => !E.newProblem(doc, state, pOpts) && cutOffCount(doc, state, walkOpts) <= cutBefore;
    const moveSpots = (i, keep) => E.legalMoves(doc, i, { resourceAnywhere: pOpts.resourceAnywhere }).filter(([x, y]) => Math.abs(x - st.pos[i][0]) + Math.abs(y - st.pos[i][1]) <= MOVE_NEAR && keep(x, y));

    // 1. cut-off fighting rooms (one note per group of rooms cut off together), with the missing link
    if (m.main) {
      const parts = new Map();
      rs.forEach((r, i) => { if (fighting(r) && m.anchor(i) !== m.main) { const p = m.anchor(i) || "none" + i; if (!parts.has(p)) parts.set(p, []); parts.get(p).push(i); } });
      const target = (x, y) => m.part(x, y) === m.main;
      [...parts.entries()].sort((a, b) => b[1].length - a[1].length || a[1][0] - b[1][0]).forEach(([p, ids]) => {
        let gap = null;
        ids.forEach((i) => { const g = ventGap(doc, st, m, i, target, walkOpts.ventGameLinks); if (g && (!gap || g.length < gap.length)) gap = g; });
        const tiles = p.startsWith("none") ? [] : partTiles(m, p);
        const lift = liftFor(doc, m, liftStarts(doc, m, tiles), target);
        let fix = null, how;
        if (gap && (gap.length <= 2 || !lift)) {
          const s = E.cloneState(st);
          gap.forEach((v) => s.vents.push(v));
          how = `${gap.length === 1 ? "the empty tile" : `the ${gap.length} empty tiles`} at ${gap.map((v) => v.join(", ")).join("; ")} on the floor row ${gap.length === 1 ? "is" : "are"} the missing link: ${gap.length === 1 ? "a vent" : "vents"} there would join ${ids.length > 1 ? "them" : "it"} to the rest`;
          if (safe(s)) fix = { kind: "state", state: s, label: `Add ${gap.length === 1 ? "a vent" : gap.length + " vents"}` };
        } else if (lift) {
          const s = E.addLift(st, lift[0], lift[1], lift[2]);
          how = `no lift joins ${ids.length > 1 ? "their decks" : "its deck"} to the rest: a lift at x=${lift[0]}, y ${lift[1]}-${lift[2]} would`;
          if (safe(s)) fix = { kind: "state", state: s, label: `Add a lift at x=${lift[0]}` };
        } else how = ids.length > 1 ? "no free column beside them reaches another deck, and no short gap joins them on their row (move them, or add a lift by hand)" :
          "no free column beside it reaches another deck, and no short gap joins it on its row (move it, or add a lift by hand)";
        const names = ids.map(name), list = names.length > 3 ? `${names.slice(0, 3).join(", ")} and ${names.length - 3} more` : names.join(" and ");
        out.push({ id: "cut:" + ids[0], kind: "cut", text: `${list} ${ids.length > 1 ? "are" : `(at ${at(ids[0])}) is`} cut off: crew cannot walk there from the other combat rooms. ${how[0].toUpperCase() + how.slice(1)}.`,
          pieces: ids.map((i) => ({ type: "room", i })), tiles: gap || (lift ? E.rectTiles(lift[0], lift[1], 1, lift[2] - lift[1] + 1) : []), fix });
      });
    }
    // 2. combat and priority rooms without armor
    rs.forEach((r, i) => {
      if (!fighting(r) || !armor.size && !opts.armorKnown) return;
      const [x, y] = st.pos[i];
      if (ring(x, y, r.w, r.h).some(([a, b]) => armor.has(K(a, b)))) return;
      let fix = null;
      for (let n = doc.armor + 1; n <= doc.armor + 20 && !fix; n++) if (E.armorPreview(doc, base, st, n).per[i] > 0) fix = { kind: "armor", armor: n, label: `Armor count ${n} (+${n - doc.armor})` };
      if (!fix) {
        const spots = moveSpots(i, (sx, sy) => ring(sx, sy, r.w, r.h).some(([a, b]) => E.freeTile(hull, a, b) && !m.occ.tiles.has(K(a, b)) && !m.occ.lifts.has(K(a, b)) && !m.occ.vents.has(K(a, b))));
        if (spots.length) fix = { kind: "move", room: i, spots, label: "Move it where armor fits" };
      }
      out.push({ id: "bare:" + i, kind: "bare", text: `${name(i)} (at ${at(i)}) has no armor beside it${fix && fix.kind === "armor" ? ": the armor count runs out before it" : ": no free tile next to it takes armor"}.`, pieces: sel(i), tiles: [], fix });
    });
    // 3. priority rooms on the hull edge
    rs.forEach((r, i) => {
      if (r.kind !== "priority") return;
      const [x, y] = st.pos[i], edge = ring(x, y, r.w, r.h).filter(([a, b]) => !E.onHull(hull, a, b));
      if (!edge.length) return;
      const spots = moveSpots(i, (sx, sy) => ring(sx, sy, r.w, r.h).every(([a, b]) => E.onHull(hull, a, b)));
      out.push({ id: "edge:" + i, kind: "edge", text: `${name(i)} (at ${at(i)}) touches the hull edge on ${edge.length} side tile${edge.length > 1 ? "s" : ""}: no armor can go there, so it is easy to hit.`, pieces: sel(i), tiles: [],
        fix: spots.length ? { kind: "move", room: i, spots, label: "Move it off the edge" } : null });
    });
    // 4. lift ends beside no room floor
    st.lifts.forEach(([x, a, b], j) => {
      const info = E.liftInfo(doc, st, x, a, b);
      // (with game-like vents, a vent beside an end also lets crew on and off there)
      const vent = (y) => walkOpts.ventGameLinks && (m.occ.vents.has(K(x - 1, y)) || m.occ.vents.has(K(x + 1, y)));
      info.topOk = info.topOk || vent(a); info.bottomOk = info.bottomOk || vent(b);
      if (info.topOk && info.bottomOk) return;
      const ends = !info.topOk && !info.bottomOk ? `both ends (y ${a} and ${b}) have` : !info.topOk ? `its top end (y ${a}) has` : `its bottom end (y ${b}) has`;
      let s, label;
      if (info.decks.length >= 2) { s = E.setLift(st, j, x, info.decks[0], info.decks[info.decks.length - 1]); label = `Cut it to y ${info.decks[0]}-${info.decks[info.decks.length - 1]}`; }
      else { s = E.removeLift(st, j); label = "Remove the lift"; }
      out.push({ id: "lift:" + j, kind: "lift", text: `The lift at x=${x} (y ${a}-${b}): ${ends} no room floor beside ${!info.topOk && !info.bottomOk ? "them" : "it"}, so crew cannot get on or off there${info.decks.length < 2 ? ` (it reaches ${info.decks.length ? "one deck" : "no deck"})` : ""}.`,
        pieces: [{ type: "lift", i: j }], tiles: [], fix: safe(s) ? { kind: "state", state: s, label } : null });
    });
    // 5. vents that link nothing
    const useless = uselessVents(st, m, walkOpts.ventGameLinks);
    if (useless.length) {
      let s = st;
      useless.slice().sort((p, q) => q - p).forEach((j) => { s = E.removeVent(s, j); });
      out.push({ id: "vent", kind: "vent", text: `${useless.length === 1 ? "The vent at " + st.vents[useless[0]].join(", ") + " links" : useless.length + " vents link"} nothing: crew only use a vent that joins two rooms or a room and a lift side by side on its row.`,
        pieces: useless.map((j) => ({ type: "vent", i: j })), tiles: [], fix: safe(s) ? { kind: "state", state: s, label: `Remove ${useless.length === 1 ? "it" : "them"}` } : null });
    }
    // 6. fighting rooms far from every lift
    if (st.lifts.length) {
      const dist = liftDistance(st, m);
      rs.forEach((r, i) => {
        if (!fighting(r) || m.anchor(i) !== m.main) return;
        const [x, y] = st.pos[i], k = K(x + ((r.w - 1) >> 1), y + r.h - 1), d = dist.get(k);
        if (d != null && d <= FAR) return;
        const f = y + r.h - 1, cx = x + r.w / 2;
        const lift = liftFor(doc, m, liftStarts(doc, m, runOf(m, st, i), (c) => Math.abs(c - cx) / 2), (a, b) => b !== f && m.part(a, b) === m.main);
        const s = lift ? E.addLift(st, lift[0], lift[1], lift[2]) : null;
        out.push({ id: "far:" + i, kind: "far", text: `${name(i)} (at ${at(i)}) is ${d == null ? "reached by no lift on its deck" : d + " tiles' walk from the nearest lift"}: crew take long to get there${lift ? `. A lift at x=${lift[0]}, y ${lift[1]}-${lift[2]} would put one beside it` : ""}.`,
          pieces: sel(i), tiles: lift ? E.rectTiles(lift[0], lift[1], 1, lift[2] - lift[1] + 1) : [], fix: s && safe(s) ? { kind: "state", state: s, label: `Add a lift at x=${lift[0]}` } : null });
      });
    }
    // 7. wasted tiles: empty hull tiles (no room, lift, vent, armor or bonus room), in groups of WASTE_MIN or more
    {
      const taken = new Set(armor);
      (opts.bonus || []).forEach((b) => E.rectTiles(b.x, b.y, b.w, b.h).forEach(([x, y]) => taken.add(K(x, y))));
      const empty = (x, y) => E.freeTile(hull, x, y) && !taken.has(K(x, y)) && !m.occ.tiles.has(K(x, y)) && !m.occ.lifts.has(K(x, y)) && !m.occ.vents.has(K(x, y));
      const seen = new Set(), groups = [];
      for (let y = 0; y < hull.length; y++) for (let x = 0; x < hull[0].length; x++) {
        if (seen.has(K(x, y)) || !empty(x, y)) continue;
        const g = [[x, y]];
        seen.add(K(x, y));
        for (let h = 0; h < g.length; h++) { const [a, b] = g[h]; [[a + 1, b], [a - 1, b], [a, b + 1], [a, b - 1]].forEach(([c, d]) => { if (!seen.has(K(c, d)) && empty(c, d)) { seen.add(K(c, d)); g.push([c, d]); } }); }
        if (g.length >= WASTE_MIN) groups.push(g);
      }
      const armorable = new Set();
      st.pos.forEach(([x, y], i) => { if (fighting(rs[i])) ring(x, y, rs[i].w, rs[i].h).forEach(([a, b]) => armorable.add(K(a, b))); });
      groups.sort((a, b) => b.length - a.length).slice(0, MAX_ITEMS).forEach((g, k) => {
        const xs = g.map((t) => t[0]), ys = g.map((t) => t[1]), n = g.filter(([x, y]) => armorable.has(K(x, y))).length;
        const span = (v) => (Math.min(...v) === Math.max(...v) ? String(v[0]) : `${Math.min(...v)}-${Math.max(...v)}`);
        out.push({ id: "waste:" + k, kind: "waste", text: `${g.length} empty tiles at x ${span(xs)}, y ${span(ys)}: no room, armor, lift or vent uses them${n ? ` (${n} of them beside a combat room could take armor)` : ""}.`,
          pieces: [], tiles: g, fix: n ? { kind: "armor", armor: doc.armor + n, label: `Armor count ${doc.armor + n} (+${n})` } : null });
      });
    }
    return out;
  }
  const KIND_LABEL = { cut: "Cut off", bare: "No armor", edge: "On the hull edge", lift: "Lift end", vent: "Vent", far: "Far from lifts", waste: "Wasted tiles" };

  return { check, walkModel, liftFor, uselessVents, KIND_LABEL, FAR };
})();
if (typeof module !== "undefined") module.exports = EditorLint;
