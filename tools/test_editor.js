#!/usr/bin/env node
// Checks js/editorcore.js (the Layout editor's pure logic) in node:
//   * its default settings are the optimizer's (DEFAULTS in js/app.js) and its setupSig is app.js's;
//   * documents from top-100 layouts read their rooms back in the engine's order, legal on their hulls;
//   * moves snap to whole tiles, swaps line up floor rows, lifts and vents can be added, moved, resized and removed;
//   * undo / redo go back and forth through every step (and redo is dropped by a new edit);
//   * the instant legality check finds rooms off the hull, overlaps, rooms on resource space, lifts through rooms,
//     vents on rooms or touching, and agrees with the engine (python/web_driver.py layout_problems) on random edits;
//   * the engine's score_breakdown (js/worker.js "terms") splits the score into terms that add up to it;
//   * share links pack and unpack a document;
//   * room list edits (add / remove / change a room), shoves along a deck, every legal spot of a room (What if),
//     deck copy / paste, and the engine's score_many (js/worker.js "many") against single scores.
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
  // a one-tile lift is legal (in the game it links the rooms on its left and right); over a room it is still refused
  ok(!E.problems(with_(E.addLift(d.state, rx, ry, ry))).some((p) => /one tile high/.test(p.text)), "one-tile lift is legal");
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

// ---- room list edits: add, remove, change a room (the room list rides in the state, so undo takes it back)
{
  // a full top-100 ship has no free 2x2 spot: take one 2x2 room out first
  const full = legal[4], fi = E.rooms(full).findIndex((r) => r.w === 2 && r.h === 2);
  const r0 = E.removeRoom(full, fi);
  ok(r0.state && r0.state.pos.length === full.state.pos.length - 1, "removeRoom on a top-100 ship");
  const half = Object.assign({}, full, { rows: r0.state.rows, state: r0.state });
  const r1 = E.removeRoom(half, E.rooms(half).findIndex((r) => r.w === 2 && r.h === 2));
  const d = Object.assign({}, full, { rows: r1.state.rows, state: r1.state });
  const rs = E.rooms(d), n = rs.length;
  const where = (doc) => new Map(E.rooms(doc).map((r, i) => [r.name, doc.state.pos[i].join(",")]));
  const before = where(d);
  const a = E.addRoom(d, { name: "Test Laser", cat: "laser", w: 2, h: 2 });
  ok(a.state && a.state.rows && a.state.pos.length === n + 1, "addRoom adds one room");
  const da = Object.assign({}, d, { rows: a.state.rows, state: a.state });
  ok(E.rooms(da)[a.i].name === "Test Laser" && same(da.state.pos[a.i], a.at), "the new room is where addRoom says");
  ok(!E.blocking(E.problems(da)).length, "a room added on a free spot keeps the layout legal");
  const after = where(da);
  ok([...before].every(([k, v]) => after.get(k) === v), "adding a room moves no other room");
  ok(E.roomCount(da.rows) === n + 1 && da.rows.some((r) => r.name === "Test Laser" && r.count === 1), "the room list has the new room");
  // a room like an existing row's joins that row (numbered); remove it again: the rest stay
  const jr = da.rows.map((r, q) => [r, q]).find(([r]) => r.count > 0 && r.name !== "Test Laser" && E.addRoom(da, r).state);
  ok(!!jr, "some room of the list fits once more");
  const a2 = E.addRoom(da, jr[0]);
  const da2 = Object.assign({}, da, { rows: a2.state.rows, state: a2.state });
  ok(da2.rows.length === da.rows.length && da2.rows[jr[1]].count === jr[0].count + 1, "a room like a listed one joins its row");
  ok(E.rooms(da2)[a2.i].name === `${jr[0].name} #${jr[0].count + 1}`, `the added room is numbered (${E.rooms(da2)[a2.i].name})`);
  ok(!E.blocking(E.problems(da2)).length, "still legal with two added rooms");
  const rm = E.removeRoom(da2, a2.i);
  const dr = Object.assign({}, da2, { rows: rm.state.rows, state: rm.state });
  ok(same(dr.rows, da.rows) && same(E.plainState(dr.state), E.plainState(da.state)), "removeRoom takes it away again");
  const rm2 = E.removeRoom(dr, E.rooms(dr).findIndex((r) => r.label === "Test Laser"));
  const dr2 = Object.assign({}, dr, { rows: rm2.state.rows, state: rm2.state });
  ok(same(dr2.rows, d.rows) && same(E.plainState(dr2.state), E.plainState(d.state)), "add twice, remove twice: back to the start");
  const left = where(dr2);
  ok([...before].every(([k, v]) => left.get(k) === v), "removing rooms moves no other room");
  // change a room to another one: same floor row and left edge when it fits
  const bi = rs.findIndex((r) => r.w === 2 && r.h === 2);
  if (bi >= 0) {
    const ch = E.changeRoom(d, bi, { name: "Swap Test", cat: "shield", w: 2, h: 2 });
    const dc = Object.assign({}, d, { rows: ch.state.rows, state: ch.state });
    ok(ch.state && same(dc.state.pos[ch.i], d.state.pos[bi]) && !ch.moved, "changeRoom keeps the spot of a same-size room");
    ok(E.rooms(dc)[ch.i].name === "Swap Test" && E.rooms(dc).length === n, "changeRoom: same room count, new room");
  }
  ok(!!E.addRoom(d, { name: "Huge", cat: "combat", w: 20, h: 20 }).error, "no spot for a room bigger than the hull");
  // history: a room-list step undoes together with its rows
  const h = new E.History(d.state, "Opened");
  h.push(a.state, "Add");
  ok(same(h.undo().rows, d.rows) && same(h.redo().rows, a.state.rows), "undo / redo take the room list back and forth");
  ok(E.stateKey(a.state) !== E.stateKey(Object.assign(E.cloneState(a.state), { rows: d.rows })), "the state key sees the room list");
  // resource rooms prefer resource tiles
  const rd = { hull: ["xxxxrr", "xxxxrr"], rows: [{ name: "Bedroom", cat: "crew", w: 2, h: 2, count: 1 }], state: { pos: [[0, 0]], lifts: [], vents: [] }, armor: 0 };
  const ar = E.addRoom(rd, { name: "Silo", cat: "resource", w: 2, h: 2 }, { near: [0, 0] });
  ok(ar.state && same(ar.at, [4, 0]), `a resource room goes on resource space (${ar.at})`);
  ok(!!E.addRoom(Object.assign({}, rd, { state: ar.state, rows: ar.state.rows }), { name: "Lab", cat: "noncombat", w: 2, h: 2 }).state, "a normal room still finds the normal tiles");
}

// ---- shove: a dragged room pushes the rooms it lands on along the deck
{
  // one deck: A B . . with spare tiles at the right; drop a 2x2 X onto A
  const hull = ["xxxxxxxxxx", "xxxxxxxxxx", "xxxxxxxxxx"];
  const rows = [{ name: "A", cat: "laser", w: 2, h: 2, count: 1 }, { name: "B", cat: "laser", w: 2, h: 2, count: 1 }, { name: "X", cat: "laser", w: 2, h: 2, count: 1 }];
  const mk = (pos, lifts, vents) => ({ hull, rows, state: { pos, lifts: lifts || [], vents: vents || [] }, armor: 0 });
  const d = mk([[2, 1], [4, 1], [2, 1]]);       // X dropped right on A
  const r = E.shove(d, [2]);
  ok(r && !E.problems(Object.assign({}, d, { state: r.state })).length, "shove makes the layout legal");
  ok(r && same(r.state.pos[2], [2, 1]), "shove leaves the dragged room where it was dropped");
  ok(r && r.state.pos.every((p, i) => p[1] === d.state.pos[i][1]), "shoved rooms stay on their deck (same rows)");
  ok(r && r.tiles === 2 && same(r.state.pos[0], [0, 1]), `shove moves the fewest tiles (${r && r.tiles}: A two tiles left, not A and B two right)`);
  // a lift in the way of the right-hand shove: everything goes left instead
  const d2 = mk([[3, 1], [5, 1], [4, 1]], [[7, 0, 2]]);
  const r2 = E.shove(d2, [4 - 2]);
  ok(r2 && !E.problems(Object.assign({}, d2, { state: r2.state })).length, "shove around a lift stays legal");
  ok(r2 && !r2.state.pos.some(([x, y], i) => i !== 2 && x + 2 > 7 && x <= 7), "no room shoved onto the lift");
  // no room to shove into: null
  const full = mk([[0, 1], [2, 1], [1, 1]], [[4, 0, 2]]);
  const r3 = E.shove(Object.assign({}, full, { hull: ["xxxxx", "xxxxx", "xxxxx"] }), [2]);
  ok(r3 === null, "no shove when the deck has no spare tiles");
  ok(E.shove(mk([[0, 1], [4, 1], [7, 1]]), [2]) === null, "nothing to shove when nothing overlaps");
  // on real layouts: drag a room by one tile onto its neighbour and shove; always legal or null
  let tried = 0, shoved = 0, vertical = 0;
  legal.slice(0, 12).forEach((dd) => {
    const rs = E.rooms(dd);
    rs.forEach((rr, i) => {
      if (tried > 400) return;
      for (const dx of [-1, 1]) {
        const s = E.moveRooms(dd.state, [i], dx, 0), test = Object.assign({}, dd, { state: s });
        if (!E.problems(test).some((p) => /overlaps/.test(p.text))) continue;
        tried++;
        const res = E.shove(test, [i]);
        if (!res) continue;
        shoved++;
        ok(!E.blocking(E.problems(Object.assign({}, dd, { state: res.state }))).length, `shove result legal (rank ${dd.rank}, ${rr.name})`);
        if (res.vertical) { vertical++; ok(res.moved.some((m) => m[2] !== 0) && same(res.state.pos[i], s.pos[i]), "a deck shove moves rooms up or down, the dragged one stays"); }
        else ok(res.state.pos.every((p, k) => p[1] === s.pos[k][1]), "shove only moves rooms sideways");
        ok(!E.shove(test, [i], { vertical: false }) === !!res.vertical, "a deck shove only when no sideways shove works");
      }
    });
  });
  ok(tried > 20 && shoved > 5, `shove on real layouts: ${shoved} of ${tried} one-tile drags onto a neighbour shoved`);
  ok(vertical > 3, `some shoves go to another deck (${vertical})`);
  console.log(`info shove: ${shoved} of ${tried} one-tile drags onto a neighbour could shove (${vertical} of them to another deck)`);
  // a full deck: the room in the way goes to the deck below, next to where it was
  const hull2 = ["xxxxxx", "xxxxxx", "xxxxxx", "xxxxxx"];
  const rows2 = [{ name: "A", cat: "laser", w: 2, h: 2, count: 1 }, { name: "B", cat: "laser", w: 2, h: 2, count: 1 }, { name: "C", cat: "laser", w: 2, h: 2, count: 1 }, { name: "D", cat: "laser", w: 2, h: 2, count: 1 }];
  const dv = { hull: hull2, rows: rows2, state: { pos: [[0, 0], [2, 0], [4, 0], [2, 0]], lifts: [], vents: [] }, armor: 0 };   // D dropped on B; decks y 0-1 and 2-3
  dv.rows.push({ name: "E", cat: "laser", w: 2, h: 2, count: 1 }); dv.state.pos.push([0, 2]);   // E on the lower deck gives it a floor
  const rv = E.shove(dv, [3]);
  ok(rv && rv.vertical && same(rv.state.pos[1], [2, 2]) && same(rv.state.pos[3], [2, 0]) && !E.problems(Object.assign({}, dv, { state: rv.state })).length,
    `full deck: B goes down a deck to ${rv && rv.state.pos[1]} (moved ${rv && JSON.stringify(rv.moved)})`);
  ok(E.shove(dv, [3], { vertical: false }) === null, "no sideways shove on the full deck");
}

// ---- lifts: useful ends and snapping
{
  const hull = ["xxxxxx", "xxxxxx", "xxxxxx", "xxxxxx", "xxxxxx"];
  const rows = [{ name: "A", cat: "laser", w: 2, h: 2, count: 1 }, { name: "B", cat: "laser", w: 2, h: 2, count: 1 }];
  const d = { hull, rows, state: { pos: [[0, 0], [0, 3]], lifts: [[2, 0, 4]], vents: [] }, armor: 0 };   // floors at y 1 and 4
  const li = E.liftInfo(d, d.state, 2, 0, 4);
  ok(same(li.decks, [1, 4]) && !li.topOk && li.bottomOk, `liftInfo: reaches the floors ${li.decks}, top end dangles`);
  ok(li.snapTo(0) === 1 && li.snapTo(2) === 1 && li.snapTo(3) === 4 && li.snapTo(2, 0) === 2, "snapTo: the nearest floor row within reach");
  const d2 = Object.assign({}, d, { state: Object.assign({}, d.state, { pos: [[0, 0], [1, 3]] }) });   // B now covers x 2 on rows 3-4
  ok(E.liftInfo(d2, d2.state, 2, 0, 4).snapTo(3) === 3, "snapTo: no snapping onto a row where the lift would run through a room");
}

// ---- armor preview (JS port of the engine's armor_pick)
{
  const hull = ["xxxxxxx", "xxxxxxx", "xxxxxxx", "xxxxxxx"];
  const rows = [{ name: "R", cat: "reactor", w: 2, h: 2, count: 1 }, { name: "L", cat: "laser", w: 2, h: 2, count: 1 }, { name: "Bed", cat: "crew", w: 2, h: 2, count: 1 }];
  const d = { hull, rows, state: { pos: [[0, 1], [3, 1], [5, 1]], lifts: [], vents: [] }, armor: 4 };
  const base = E.baseSettings(null);
  const a = E.armorPreview(d, base);
  ok(a.tiles.length === 4 && a.tiles.every(([x, y]) => E.onHull(hull, x, y) && !E.occupancy(d).tiles.has(x + "," + y)), `armor preview: 4 tiles on free hull tiles (${JSON.stringify(a.tiles)})`);
  ok(a.tiles.some(([x]) => x === 2), "the tile between the reactor and the laser touches both and is picked");
  ok(a.per[0] >= a.per[1], `the priority room gets at least as much (${a.per})`);
  const noNc = E.armorPreview(d, Object.assign({}, base, { settings: Object.assign({}, base.settings, { ARMOR_BESIDE_NONCOMBAT: 0 }) }), null, 30);
  ok(!noNc.tiles.some(([x, y]) => (x >= 5 && (y === 0 || y === 3)) || (x === 4 && y >= 1 && y <= 2 && false)), "ARMOR_BESIDE_NONCOMBAT 0: no armor above or below the bedroom");
  ok(E.armorPreview(d, base, null, 100).tiles.length === E.armorPreview(d, base, null, 100).candidates, "more armor than candidates: every candidate");
}

// ---- layout diff
{
  const hull = ["xxxxxxxx", "xxxxxxxx", "xxxxxxxx"];
  const rows = [{ name: "L", cat: "laser", w: 2, h: 2, count: 2 }, { name: "R", cat: "reactor", w: 2, h: 2, count: 1 }];
  // (engine order: the reactor first)
  const a = { hull, rows, state: { pos: [[4, 0], [0, 0], [2, 0]], lifts: [[7, 0, 2]], vents: [[6, 1]] }, armor: 0 };
  // the two lasers trade places (no move), the reactor moves down a row, a vent moves
  const b = { hull, rows, state: { pos: [[4, 1], [2, 0], [0, 0]], lifts: [[7, 0, 2]], vents: [[6, 0]] }, armor: 0 };
  const df = E.layoutDiff(a, b);
  ok(df.moved.length === 1 && df.moved[0].name === "R" && same(df.moved[0].from, [4, 0]) && same(df.moved[0].to, [4, 1]) && df.same === 2, `diff: identical rooms that trade places are not moves (${JSON.stringify(df.moved)})`);
  ok(df.tiles === 1 && !df.lifts.added.length && same(df.vents.added, [[6, 0]]) && same(df.vents.removed, [[6, 1]]), "diff: tiles moved, vents added and removed");
  const c = E.addRoom(a, { name: "X", cat: "laser", w: 1, h: 1 });
  const dc = E.layoutDiff(a, Object.assign({}, a, { rows: c.state.rows, state: c.state }));
  ok(dc.added.length === 1 && !dc.removed.length && !dc.moved.length, "diff: an added room");
  const rm = E.removeRoom(a, 0), dr = E.layoutDiff(a, Object.assign({}, a, { rows: rm.state.rows, state: rm.state }));
  ok(dr.removed.length === 1 && dr.removed[0].name === "R" && !dr.moved.length, "diff: a removed room");
  const td = E.termDiff([["armor", "Armor", 100], ["travel", "Travel", -20], ["x", "X", 1]], [["armor", "Armor", 90], ["travel", "Travel", -18], ["new", "New", 3], ["x", "X", 1.01]]);
  ok(same(td.map((t) => t.key), ["armor", "new", "travel"]) && td[0].d === -10, `termDiff: biggest change first, tiny ones left out (${td.map((t) => t.key + " " + t.d)})`);
}

// ---- what if: every legal spot of one room
{
  const d = legal[5], rs = E.rooms(d);
  const mv = E.legalMoves(d, 0);
  ok(mv.length > 0, "a top-100 room has somewhere else to go");
  ok(mv.every(([x, y]) => !E.blocking(E.problems(Object.assign({}, d, { state: E.placeRoom(d.state, 0, x, y) }))).length), "every listed spot is legal");
  const W = d.hull[0].length, H = d.hull.length;
  let missed = 0;
  for (let y = 0; y + rs[0].h <= H; y++) for (let x = 0; x + rs[0].w <= W; x++) {
    if (same([x, y], d.state.pos[0])) continue;
    const okHere = !E.blocking(E.problems(Object.assign({}, d, { state: E.placeRoom(d.state, 0, x, y) }))).length;
    if (okHere && !mv.some((p) => p[0] === x && p[1] === y)) missed++;
  }
  ok(missed === 0, `legalMoves lists every legal spot (${missed} missed)`);
  const d0 = (p) => Math.abs(p[0] - d.state.pos[0][0]) + Math.abs(p[1] - d.state.pos[0][1]);
  ok(mv.every((p, k) => !k || d0(mv[k - 1]) <= d0(p)), "nearest spots first");
  ok(E.legalMoves(d, 0, { max: 3 }).length <= 3, "max caps the list");
  ok(E.heatColor(5, 10) !== E.heatColor(-5, 10) && /^#[0-9a-f]{6}$/.test(E.heatColor(3, 10)), "heat colours");
}

// ---- copy a deck and paste it on another deck of the same width
{
  const hull = ["..xxxx..", "xxxxxxxx", "xxxxxxxx", "xxxxxxxx", "xxxxxxxx", "xxxxxxxx"];
  const rows = [{ name: "Laser", cat: "laser", w: 2, h: 2, count: 2 }, { name: "Bed", cat: "crew", w: 3, h: 2, count: 1 }];
  const d = { hull, rows, state: { pos: [[1, 1], [3, 1], [1, 4]], lifts: [[7, 1, 5]], vents: [[5, 2]] }, armor: 0 };
  const band = E.roomsBand(d, [0, 1]);
  ok(same(band, [1, 2]), "the deck of two rooms on rows 1-2");
  const clip = E.copyDeck(d, band[0], band[1]);
  ok(clip.rooms.length === 2 && clip.vents.length === 1 && clip.width === 8, "copy: both rooms and the vent, width 8");
  const tg = E.deckTargets(d, clip);
  ok(same(tg, [3, 4]), `paste targets: rows of the same width, not over the copy (${tg})`);
  ok(!E.deckTargets(d, Object.assign({}, clip, { from: [3, 4] })).includes(0), "the narrow top rows are no target (a copied room would stick out)");
  const p = E.pasteDeck(d, clip, 4);
  const dp = Object.assign({}, d, { rows: p.state.rows, state: p.state });
  ok(p.removed === 1 && p.added === 2, "paste on rows 4-5 replaces the bed by two lasers");
  ok(E.rooms(dp).filter((r) => r.label === "Laser").length === 4 && !E.rooms(dp).some((r) => r.label === "Bed"), "the room list follows the paste");
  ok(dp.state.pos.some((q, i) => same(q, [1, 4]) && E.rooms(dp)[i].label === "Laser") && dp.state.vents.some((v) => same(v, [5, 5])), "the pasted rooms and vent sit like the copied ones");
  ok(!E.problems(dp).length, "the pasted layout is legal");
  ok(same(dp.state.lifts, d.state.lifts), "lifts stay");
  ok(!!E.pasteDeck(d, Object.assign({}, clip, { from: [3, 4] }), 0).error, "paste where a copied room would stick out is refused");
  ok(!!E.pasteDeck(d, Object.assign({}, clip, { width: 6 }), 4).error, "paste on a deck of another width is refused");
  // paste plan: a clean paste has nothing to warn about
  const plan0 = E.pastePlan(d, clip, 4);
  ok(!plan0.bad.length && !plan0.shove && !plan0.skip, "paste plan: nothing to warn about on a clean paste");
  // a tall room reaching into the target rows (rows 3-5) stays and would overlap: warn, shove or skip
  const rowsT = rows.concat([{ name: "Tall", cat: "laser", w: 1, h: 2, count: 1 }]);
  const dT = { hull, rows: rowsT, state: { pos: [[1, 1], [3, 1], [1, 3], [4, 4]], lifts: [[7, 1, 5]], vents: [[5, 2]] }, armor: 0 };
  ok(!E.problems(dT).length, "the test layout with a room across two decks is legal");
  const plan = E.pastePlan(dT, clip, 4);
  ok(same(plan.bad, [0]), `paste plan: the copied laser at x 1 would overlap the tall room (${plan.bad})`);
  ok(plan.skip && same(plan.skip.skipped, [0]) && plan.skip.added === 1, "skip: paste without that laser");
  const dS = Object.assign({}, dT, { rows: plan.skip.state.rows, state: plan.skip.state });
  ok(!E.blocking(E.problems(dS)).length, "skip leaves a legal layout");
  ok(plan.shove && !E.blocking(E.problems(Object.assign({}, dT, { rows: plan.state.rows, state: plan.shove.state }))).length, `shove: the tall room moves aside (${plan.shove && JSON.stringify(plan.shove.moved)})`);
}

// ---- the engine: score_breakdown, and the instant check against layout_problems on random edits
if (!quick) {
  const base = E.baseSettings(null);
  const cases = [], caseDocs = [];
  let seed = 1;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  for (const d of legal.slice(0, 6)) {
    const rs = E.rooms(d);
    cases.push({ cfg: E.engineConfig(d, base, null), state: d.state, js: E.problems(d, E.problemOpts(base)).map((p) => p.text) });
    caseDocs[cases.length - 1] = d;
    for (let k = 0; k < 8; k++) {
      let s = d.state;
      const what = rnd(4);
      if (what === 0) s = E.moveRooms(s, [rnd(rs.length)], rnd(5) - 2, rnd(5) - 2);
      else if (what === 1) { const a = rnd(rs.length); s = E.swapRooms(s, rs, a, (a + 1 + rnd(rs.length - 1)) % rs.length) || s; }
      else if (what === 2) s = E.addLift(s, rnd(d.hull[0].length), rnd(d.hull.length), rnd(d.hull.length));
      else s = E.addVent(s, rnd(d.hull[0].length), rnd(d.hull.length));
      const dd = Object.assign({}, d, { state: s });
      cases.push({ cfg: E.engineConfig(dd, base, null), state: s, js: E.problems(dd, E.problemOpts(base)).map((p) => p.text) });
      caseDocs[cases.length - 1] = dd;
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
  // the armor preview against the engine's armor on the top-100 layouts and their edits that score
  let agree = 0, tot = 0;
  res.forEach((r, i) => {
    const dd = caseDocs[i];
    if (!dd || !r.msg.layout) return;
    const eng = new Set(r.msg.layout.armor.map(([x, y]) => x + "," + y)), pv = E.armorPreview(dd, base, null, dd.armor);
    agree += pv.tiles.filter(([x, y]) => eng.has(x + "," + y)).length; tot += Math.min(eng.size, pv.tiles.length);
  });
  console.log(`info armor preview: ${agree} of ${tot} tiles where the engine put armor (${(100 * agree / Math.max(1, tot)).toFixed(0)}%)`);
  ok(tot > 0 && agree / tot > 0.5, "the armor preview agrees with the engine on most tiles");

  // score_many (What if): one room at several spots, each the same as scoring that layout on its own
  {
    let d = legal[0];
    const fr = E.removeRoom(d, E.rooms(d).findIndex((r) => r.w >= 2 && r.h >= 2));
    d = Object.assign({}, d, { rows: fr.state.rows, state: E.plainState(fr.state) });
    const ri = E.rooms(d).findIndex((r, i) => E.legalMoves(d, i).length >= 3);
    const spots = E.legalMoves(d, ri, { max: 4 }).concat([[-5, -5]]);
    const cfg = Object.assign(E.engineConfig(d, base, null), { layout: d.state, room: ri, spots, id: 3 });
    const singles = spots.slice(0, 4).map(([x, y]) => Object.assign(E.engineConfig(d, base, null), { layout: E.placeRoom(d.state, ri, x, y), id: 4 }));
    const py2 = `
import json, sys
sys.path.insert(0, ${JSON.stringify(path.join(ROOT, "python"))})
import web_driver
src = ${JSON.stringify(path.join(ROOT, "python", "ship_layout_finder.py"))}
c = json.load(sys.stdin)
many = []
web_driver.score_many(json.dumps(c["many"]), src, many.append)
one = []
for s in c["singles"]:
    got = []
    web_driver.score_layout(json.dumps(s), src, got.append)
    one.append(json.loads(got[0]))
print(json.dumps(dict(many=[json.loads(m) for m in many], one=one)))
`;
    const out = JSON.parse(cp.execFileSync("python3", ["-c", py2], { input: JSON.stringify({ many: cfg, singles }), maxBuffer: 1 << 28 }).toString());
    const fin = out.many[out.many.length - 1];
    ok(fin.type === "many" && fin.results.length === spots.length && fin.done === spots.length, `score_many answers every spot (${fin.type} ${fin.message || ""})`);
    ok(out.many.slice(0, -1).every((m) => m.type === "many_part"), "score_many: only progress messages before the answer");
    fin.results.slice(0, 4).forEach(([k, sc], i) => ok(out.one[i].layout && Math.abs(sc - out.one[i].layout.final_score) < 1e-6, `score_many spot ${k}: ${sc} = the layout scored alone (${out.one[i].layout && out.one[i].layout.final_score})`));
    ok(fin.results[4][1] === null, "score_many: a spot off the grid has no score");
  }
  console.log(`engine: ${cases.length} layouts, ${scored} scored, ${((Date.now() - t0) / 1000).toFixed(1)} s`);
}

console.log(`${checks - fails} of ${checks} checks passed`);
process.exit(fails ? 1 : 0);
