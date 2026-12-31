#!/usr/bin/env node
// Checks js/editorcore.js (the Layout editor's pure logic) in node:
//   * its default settings are the optimizer's (DEFAULTS in js/app.js) and its setupSig is app.js's;
//   * documents from top-100 layouts read their rooms back in the engine's order, legal on their hulls;
//   * moves snap to whole tiles, swaps line up floor rows, lifts and vents can be added, moved, resized and removed;
//   * undo / redo go back and forth through every step (and redo is dropped by a new edit);
//   * the instant legality check finds rooms off the hull, overlaps, rooms on resource space, lifts through rooms,
//     vents on rooms or touching, and agrees with the engine (python/web_driver.py layout_problems) on random edits;
//   * the engine's score_breakdown (js/worker.js "terms") splits the score into terms that add up to it;
//   * share links pack and unpack a document.
//     node tools/test_editor.js            (about 30 s: the engine part runs python3)
//     node tools/test_editor.js --quick    (no engine part)
"use strict";
const fs = require("fs"), vm = require("vm"), path = require("path"), cp = require("child_process");
const ROOT = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");
const ctx = { console };
vm.createContext(ctx);
for (const f of ["js/categories.js", "js/gamerooms.js", "js/hulls.js", "js/top.js", "js/layoutio.js", "js/editorcore.js"]) vm.runInContext(read(f), ctx, { filename: f });
const { EditorCore: E, Top100, Hulls, LayoutIO, catOf } = vm.runInContext("({ EditorCore, Top100, Hulls, LayoutIO, catOf })", ctx);
const quick = process.argv.includes("--quick");

let fails = 0, checks = 0;
const ok = (c, msg) => { checks++; if (!c) { fails++; console.log("FAIL", msg); } };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ---- defaults and setupSig are js/app.js's
{
  const src = read("js/app.js");
  const a = src.indexOf("const DEFAULTS = {"), b = src.indexOf("\n};\n", a);
  const D = vm.runInNewContext("(" + src.slice(a + "const DEFAULTS = ".length, b + 2) + ")");
  for (const k of Object.keys(E.DEFAULTS)) ok(same(E.DEFAULTS[k], D[k]), `default ${k} differs from js/app.js DEFAULTS`);
  const s0 = src.indexOf("function setupSig() {"), s1 = src.indexOf("\n}\n", s0);
  const appSig = vm.runInNewContext(`(function (hull, rooms) { const hullRows = () => hull; const cfgState = { rooms }; ${src.slice(s0, s1 + 2)} return setupSig(); })`);
  const hull = ["xxxx", "xrrx"], rows = [{ cat: "reactor", w: 2, h: 1, count: 1 }, { cat: "crew", w: 1, h: 1, count: 0 }];
  ok(appSig(hull, rows) === E.setupSig(hull, rows), "setupSig differs from js/app.js");
}

// ---- top-100 layouts as documents
const top = JSON.parse(read("data/top_layouts.json")).layouts;
const ships = Hulls.parseText(read("data/ships.json"));
const byId = new Map(ships.map((s) => [s.id, s]));
const docs = [];
for (const l of top.slice(0, 40)) {
  const ship = byId.get(l.ship_id);
  if (!ship) continue;
  const p = Top100.parse(l);
  const doc = E.fromTop(p, ship.rows);
  ok(!!doc, `rank ${l.rank}: no document`);
  if (!doc) continue;
  const rs = E.rooms(doc);
  ok(rs.length === p.rooms.length && doc.state.pos.length === rs.length, `rank ${l.rank}: room count`);
  // every room of the layout is at its place, with its size
  const want = p.rooms.map(([x, y, w, h]) => [x, y, w, h].join(",")).sort();
  const got = doc.state.pos.map(([x, y], i) => [x, y, rs[i].w, rs[i].h].join(",")).sort();
  ok(same(want, got), `rank ${l.rank}: rooms moved`);
  // engine order: priority, combat, non-combat, resource
  const order = rs.map((r) => E.KINDS.indexOf(r.kind));
  ok(order.every((k, i) => !i || order[i - 1] <= k), `rank ${l.rank}: rooms not in the engine's order`);
  doc.armor = p.armor.length;
  doc.rank = l.rank;
  docs.push(doc);
}
ok(docs.length >= 20, "too few top layouts read");
const legal = docs.filter((d) => !E.problems(d).length);
ok(legal.length >= docs.length * 0.6, `only ${legal.length} of ${docs.length} top layouts legal in the instant check`);

// ---- edits
{
  const d = legal[0], rs = E.rooms(d), s0 = d.state;
  const s1 = E.moveRooms(s0, [0, 1], 2, -1);
  ok(s1.pos[0][0] === s0.pos[0][0] + 2 && s1.pos[0][1] === s0.pos[0][1] - 1 && s1.pos[1][0] === s0.pos[1][0] + 2, "moveRooms moves both");
  ok(same(s1.pos[2], s0.pos[2]) && s0 !== s1 && same(d.state, s0), "moveRooms leaves the rest and the old state alone");
  ok(Number.isInteger(s1.pos[0][0]), "moves are whole tiles");
  const a = rs.findIndex((r) => r.h === 2), b = rs.findIndex((r, i) => i !== a && r.h === 2 && r.w !== rs[a].w);
  if (a >= 0 && b >= 0) {
    const s2 = E.swapRooms(s0, rs, a, b);
    ok(same(s2.pos[a], [s0.pos[b][0], s0.pos[b][1] + rs[b].h - rs[a].h]) && same(s2.pos[b], [s0.pos[a][0], s0.pos[a][1] + rs[a].h - rs[b].h]), "swap lines up floor rows");
    ok(same(E.swapRooms(s2, rs, a, b).pos, s0.pos), "swap twice = no swap (same heights)");
  }
  ok(E.swapRooms(s0, rs, 0, 0) === null, "swap with itself is no edit");
  const sp = E.freeSpot(d, "lift", 0, 0, 3);
  ok(sp && sp[2] - sp[1] === 2, "free spot for a 3-high lift");
  const s3 = E.addLift(s0, sp[0], sp[2], sp[1]);
  ok(s3.lifts.length === s0.lifts.length + 1 && same(s3.lifts[s3.lifts.length - 1], sp), "addLift (ends in any order)");
  ok(!E.problems(Object.assign({}, d, { state: s3 })).length, "a lift on a free spot is legal");
  const li = s3.lifts.length - 1;
  ok(same(E.resizeLift(s3, li, -1, 1).lifts[li], [sp[0], sp[1] - 1, sp[2] + 1]), "resizeLift both ends");
  ok(E.resizeLift(s3, li, 3, -1) === null, "a lift cannot end above its top");
  ok(same(E.moveLift(s3, li, 1, 2).lifts[li], [sp[0] + 1, sp[1] + 2, sp[2] + 2]), "moveLift");
  ok(E.removeLift(s3, li).lifts.length === s0.lifts.length, "removeLift");
  const vs = E.freeSpot(d, "vent", 10, 5);
  const s4 = E.addVent(s0, vs[0], vs[1]);
  ok(!E.problems(Object.assign({}, d, { state: s4 })).length, "a vent on a free spot is legal");
  ok(same(E.moveVent(s4, s4.vents.length - 1, -1, 0).vents.slice(-1)[0], [vs[0] - 1, vs[1]]), "moveVent");
  ok(E.removeVent(s4, s4.vents.length - 1).vents.length === s0.vents.length, "removeVent");
  const pc = E.pieceAt(d, s0.pos[3][0], s0.pos[3][1]);
  ok(pc && pc.type === "room" && pc.i === 3, "pieceAt finds a room by its corner");
  if (s0.lifts.length) { const [x, y0] = s0.lifts[0]; const q = E.pieceAt(d, x, y0); ok(q && q.type === "lift" && q.i === 0, "pieceAt finds a lift"); }
}

// ---- undo / redo
{
  const d = legal[1];
  const h = new E.History(d.state, "Opened");
  ok(!h.canUndo && !h.canRedo, "fresh history");
  const steps = [d.state];
  let s = d.state;
  for (let k = 0; k < 12; k++) { s = E.moveRooms(s, [k % 3], 1, 0); ok(h.push(s, "move " + k), "push a step"); steps.push(s); }
  ok(!h.push(s, "same"), "the same state again is no step");
  for (let k = 12; k > 0; k--) ok(same(h.undo(), steps[k - 1]), "undo step " + k);
  ok(!h.canUndo && same(h.state, d.state), "undo back to the start");
  for (let k = 1; k <= 12; k++) ok(same(h.redo(), steps[k]), "redo step " + k);
  ok(!h.canRedo, "redo to the end");
  h.go(5);
  h.push(E.moveRooms(h.state, [4], 0, 1), "branch");
  ok(!h.canRedo && h.items.length === 7, "a new edit drops the redo steps");
  const h2 = E.History.from(JSON.parse(JSON.stringify(h)));
  ok(h2 && h2.at === h.at && same(h2.state, h.state) && h2.items.length === h.items.length, "history survives JSON");
  const hm = new E.History(d.state, "o", 5);
  for (let k = 0; k < 9; k++) hm.push(E.moveRooms(hm.state, [0], 1, 0), "m");
  ok(hm.items.length === 5 && hm.at === 4, "history keeps at most max steps");
}

// ---- legality: instant checks
{
  const d = legal[2], rs = E.rooms(d), W = d.hull[0].length;
  const with_ = (state) => Object.assign({}, d, { state });
  const p1 = E.problems(with_(E.placeRoom(d.state, 0, W + 2, 0)));
  ok(p1.length === 1 && /outside the hull grid/.test(p1[0].text) && same(p1[0].rooms, [0]), "room outside the grid");
  const p2 = E.problems(with_(E.placeRoom(d.state, 0, d.state.pos[1][0], d.state.pos[1][1])));
  ok(p2.some((p) => /overlaps/.test(p.text) && p.rooms.includes(0) && p.rooms.includes(1)), "two rooms on top of each other");
  // a tile outside the hull ('.'): find a spot where room 0 sticks out
  let out = null;
  for (let y = 0; y < d.hull.length && !out; y++) for (let x = 0; x + rs[0].w <= W && !out; x++) {
    let off = 0;
    for (let yy = y; yy < Math.min(d.hull.length, y + rs[0].h); yy++) for (let xx = x; xx < x + rs[0].w; xx++) if (d.hull[yy][xx] === ".") off++;
    if (off && y + rs[0].h <= d.hull.length) out = [x, y];
  }
  if (out) ok(E.problems(with_(E.placeRoom(d.state, 0, out[0], out[1]))).some((p) => /sticks out of the hull/.test(p.text)), "room sticking out of the hull");
  const [rx, ry] = d.state.pos[0];
  const p3 = E.problems(with_(E.addLift(d.state, rx, ry, ry + 1)));
  ok(p3.some((p) => /runs through/.test(p.text) && p.rooms.includes(0)), "lift through a room");
  ok(E.problems(with_(E.addLift(d.state, rx, ry, ry))).some((p) => /only one tile high/.test(p.text)), "one-tile lift");
  ok(E.problems(with_(E.addVent(d.state, rx, ry))).some((p) => /vent at .* is on /.test(p.text)), "vent on a room");
  const vs = E.freeSpot(d, "vent", 0, 0);
  const sv = E.addVent(d.state, vs[0], vs[1]);
  let touching = null;
  for (const [dx, dy] of [[0, 1], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1]]) {
    const x = vs[0] + dx, y = vs[1] + dy;
    if (E.freeTile(d.hull, x, y) && !E.pieceAt(Object.assign({}, d, { state: sv }), x, y)) { touching = [x, y]; break; }
  }
  if (touching) ok(E.problems(with_(E.addVent(sv, touching[0], touching[1]))).some((p) => /touches the vent/.test(p.text)), "touching vents");
  ok(E.problems(with_(E.addVent(sv, vs[0], vs[1]))).some((p) => /Two vents at/.test(p.text)), "two vents on one tile");
  // resource space: a hull with r tiles
  const rd = { hull: ["xxxxrr", "xxxxrr"], rows: [{ name: "Bedroom", cat: "crew", w: 2, h: 2, count: 1 }, { name: "Silo", cat: "resource", w: 2, h: 2, count: 1 }],
    state: { pos: [[0, 0], [4, 0]], lifts: [], vents: [] }, armor: 0 };
  ok(!E.problems(rd).length, "resource room on r tiles is legal");
  ok(E.problems(Object.assign({}, rd, { state: { pos: [[3, 0], [0, 0]], lifts: [], vents: [] } })).some((p) => /only resource rooms may go there/.test(p.text)), "non-resource room on r tiles");
  const half = Object.assign({}, rd, { state: { pos: [[0, 0], [3, 0]], lifts: [], vents: [] } });
  ok(E.problems(half, { resourceAnywhere: false }).some((p) => /not wholly on resource space/.test(p.text)), "resource room half off r tiles (not allowed)");
  ok(!E.problems(half, { resourceAnywhere: true }).some((p) => /resource/.test(p.text)), "resource room half off r tiles (allowed)");
  ok(E.problems(Object.assign({}, rd, { state: { pos: [[0, 0], [4, 0]], lifts: [[2, 0, 1]], vents: [] } })).length === 0, "lift beside rooms");
  ok(E.problems(Object.assign({}, rd, { state: { pos: [[0, 0], [2, 0]], lifts: [[4, 0, 1]], vents: [] } })).some((p) => /crosses resource space/.test(p.text)), "lift on resource space");
  const many = E.problems(Object.assign({}, rd, { state: { pos: [[0, 0], [4, 0]], lifts: [], vents: [[2, 0], [3, 0]] } }), { ventCount: 1 });
  ok(many.length === 1 && many[0].soft && E.blocking(many).length === 0, "more vents than allowed is only a note");
}

// ---- share links
{
  const d = Object.assign({}, legal[3], { name: "test" });
  const back = E.unpackDoc(JSON.parse(JSON.stringify(E.packDoc(d))));
  ok(back && same(back.hull, d.hull) && same(back.state, d.state) && back.armor === d.armor && same(E.rooms(back).map((r) => r.name), E.rooms(d).map((r) => r.name)), "pack / unpack with the hull");
  const byShip = E.unpackDoc(JSON.parse(JSON.stringify(E.packDoc(d, 7))), (id) => (id === 7 ? d.hull : null));
  ok(byShip && same(byShip.hull, d.hull), "pack / unpack by ship id");
  ok(E.unpackDoc({ v: 1, h: d.hull, r: [], p: [[0, 0]] }) === null, "a broken link is refused");
  const txt = E.coordsText(d, null);
  const back2 = LayoutIO.match(LayoutIO.parse(txt), d.rows, (c) => catOf(c).kind, (c) => catOf(c).label);
  ok(back2.ok && same(back2.state, d.state), "Copy coordinates text reads back to the same layout");
}

// ---- the engine: score_breakdown, and the instant check against layout_problems on random edits
if (!quick) {
  const base = E.baseSettings(null);
  const cases = [];
  let seed = 1;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  for (const d of legal.slice(0, 6)) {
    const rs = E.rooms(d);
    cases.push({ cfg: E.engineConfig(d, base, null), state: d.state, js: E.problems(d, E.problemOpts(base)).map((p) => p.text) });
    for (let k = 0; k < 8; k++) {
      let s = d.state;
      const what = rnd(4);
      if (what === 0) s = E.moveRooms(s, [rnd(rs.length)], rnd(5) - 2, rnd(5) - 2);
      else if (what === 1) { const a = rnd(rs.length); s = E.swapRooms(s, rs, a, (a + 1 + rnd(rs.length - 1)) % rs.length) || s; }
      else if (what === 2) s = E.addLift(s, rnd(d.hull[0].length), rnd(d.hull.length), rnd(d.hull.length));
      else s = E.addVent(s, rnd(d.hull[0].length), rnd(d.hull.length));
      const dd = Object.assign({}, d, { state: s });
      cases.push({ cfg: E.engineConfig(dd, base, null), state: s, js: E.problems(dd, E.problemOpts(base)).map((p) => p.text) });
    }
  }
  const py = `
import json, sys
sys.path.insert(0, ${JSON.stringify(path.join(ROOT, "python"))})
import web_driver
cases = json.load(sys.stdin)
out = []
for c in cases:
    got = []
    cfg = dict(c["cfg"], layout=c["state"], id=1)
    web_driver.score_breakdown(json.dumps(cfg), ${JSON.stringify(path.join(ROOT, "python", "ship_layout_finder.py"))}, got.append)
    m = web_driver._tool_module(cfg, ${JSON.stringify(path.join(ROOT, "python", "ship_layout_finder.py"))})
    probs = web_driver.layout_problems(m, web_driver._state_from(m, c["state"]))
    out.append(dict(msg=json.loads(got[0]), probs=probs))
print(json.dumps(out))
`;
  const t0 = Date.now();
  const res = JSON.parse(cp.execFileSync("python3", ["-c", py], { input: JSON.stringify(cases), maxBuffer: 1 << 28 }).toString());
  let scored = 0;
  res.forEach((r, i) => {
    const c = cases[i], m = r.msg;
    ok(m.type === "scored", `case ${i}: ${m.type} ${m.message || ""}`);
    ok(same(c.js, r.probs), `case ${i}: instant check ${JSON.stringify(c.js)} vs engine ${JSON.stringify(r.probs)}`);
    if (m.layout) {
      scored++;
      const sum = m.terms.reduce((a, t) => a + t[2], 0);
      ok(Math.abs(sum - m.layout.final_score) < 1e-6 * Math.max(1, Math.abs(sum)), `case ${i}: terms add up to ${sum}, score ${m.layout.final_score}`);
      ok(m.terms.every((t) => typeof t[0] === "string" && typeof t[1] === "string" && isFinite(t[2])), `case ${i}: term format`);
      ok(LayoutIO.layoutProblem(m.layout) === null, `case ${i}: the scored layout is one the optimizer can show (${LayoutIO.layoutProblem(m.layout)})`);
      ok(!m.terms.some((t) => t[0] === "other") || Math.abs(m.terms.find((t) => t[0] === "other")[2]) < 1e-6 * Math.max(1, Math.abs(sum)) + 50, `case ${i}: little left over in "other"`);
    } else ok(!c.js.filter((t) => !/more than the/.test(t)).length === false || r.probs.length > 0, `case ${i}: not scored without a reason`);
  });
  ok(scored >= 6, `only ${scored} cases scored`);
  console.log(`engine: ${cases.length} layouts, ${scored} scored, ${((Date.now() - t0) / 1000).toFixed(1)} s`);
}

console.log(`${checks - fails} of ${checks} checks passed`);
process.exit(fails ? 1 : 0);
