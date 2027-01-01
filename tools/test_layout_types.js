#!/usr/bin/env node
// Checks js/layouttypes.js (Closest ship, Layout types and Player changes tabs of the Top 100 page) against the data
// tools/layout_types_top.py wrote:
//   * features() of every top layout gives the stored measures (data/top_types.json ships), position map and room mix;
//   * every top ship is its own closest ship (similarity 1) and nearestType() puts it in its own layout type
//     for most ships (k-means groups are not Voronoi-exact after the last move, so not all);
//   * undoDiff() on the latest Player changes: the rows it gives hold every removed room and none of the added ones,
//     and redoing the diff gives the current layout back.
//     node tools/test_layout_types.js
"use strict";
const fs = require("fs"), vm = require("vm"), path = require("path");
const ROOT = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");
const ctx = { console };
vm.createContext(ctx);
for (const f of ["js/categories.js", "js/gamerooms.js", "js/top.js", "js/shipmeasures.js", "js/layouttypes.js"]) vm.runInContext(read(f), ctx, { filename: f });
const { Top100, LayoutTypes } = vm.runInContext("({ Top100, LayoutTypes })", ctx);

let fails = 0;
const fail = (m) => { fails++; if (fails <= 25) console.log("  FAIL " + m); };
const lays = JSON.parse(read("data/top_layouts.json")).layouts;
const hulls = new Map(JSON.parse(read("data/ships.json")).ships.map((s) => [s.id, s.hull]));
const doc = JSON.parse(read("data/top_types.json"));
const asLayout = (l) => {
  const p = Top100.parse(l);
  return { rooms: p.rooms.map(([x, y, w, h, cat, , name]) => ({ x, y, w, h, cat, name })), armor: p.armor, lifts: p.lifts, vents: p.vents };
};

// 1. the same measures as Python
let checked = 0, mapOff = 0, sameType = 0, typed = 0;
lays.forEach((l) => {
  const want = doc.ships[String(l.rank)], hull = hulls.get(l.ship_id);
  if (!want || !hull) return;
  checked++;
  const got = LayoutTypes.features(asLayout(l), hull, doc);
  doc.features.forEach(([k], i) => { if (Math.abs(got.f[i] - want.f[i]) > 6e-4) fail(`#${l.rank} ${k}: js ${got.f[i]} python ${want.f[i]}`); });
  if (got.map.length !== want.map.length) fail(`#${l.rank} map length ${got.map.length} != ${want.map.length}`);
  for (let i = 0; i < got.map.length; i++) if (got.map[i] !== want.map[i]) mapOff++;
  if (got.mix.join() !== want.mix.join()) fail(`#${l.rank} room mix ${got.mix} != ${want.mix}`);
  // 2. closest to itself
  const c = LayoutTypes.closest(want, doc, { n: 1 })[0];
  if (c.rank !== l.rank || Math.abs(c.sim.score - 1) > 1e-9) fail(`#${l.rank}: closest is #${c.rank} (${c.sim.score})`);
  const t = LayoutTypes.nearestType(want.f, doc);
  if (want.type != null) { typed++; if (t && t.id === want.type) sameType++; }
});
if (checked < 90) fail(`only ${checked} top ships checked`);
if (mapOff) fail(`${mapOff} position-map cells differ from Python`);
if (sameType < typed * 0.8) fail(`nearestType agrees with the stored type on ${sameType} of ${typed} ships`);
// a ship against another: similarity in 0-1, symmetric
const rk = Object.keys(doc.ships);
const s01 = LayoutTypes.similarity(doc.ships[rk[0]], doc.ships[rk[1]], doc), s10 = LayoutTypes.similarity(doc.ships[rk[1]], doc.ships[rk[0]], doc);
if (!(s01.score > 0 && s01.score < 1) || Math.abs(s01.score - s10.score) > 1e-12) fail(`similarity not in (0, 1) or not symmetric: ${s01.score} ${s10.score}`);
const diffs = LayoutTypes.differences(doc.ships[rk[0]], doc.ships[rk[50]], doc);
if (!diffs.length || diffs.some((d, i) => i && d.size > diffs[i - 1].size)) fail("differences empty or not sorted");

// 3. undoDiff on the latest snapshot pair
let undone = 0;
if (fs.existsSync(path.join(ROOT, "data/top_changes.json"))) {
  const ch = JSON.parse(read("data/top_changes.json"));
  const last = ch.pairs[ch.pairs.length - 1];
  const byName = new Map(lays.map((l) => [l.name, l]));
  const key = (r) => JSON.stringify(r);
  last.players.filter((p) => p.d && byName.has(p.n)).forEach((p) => {
    const after = byName.get(p.n).rooms;
    const before = LayoutTypes.undoDiff(after, p.d);
    const bk = new Set(before.map(key));
    p.d.rm.forEach((r) => { if (!bk.has(key(r))) fail(`${p.n}: removed room ${r[6]} missing before`); });
    // redo: before - removed + added (+ tiles) has the same rows as after
    const norm = (r) => (["Armor", "Wall", "Lift", "Corridor"].includes(r[4]) ? [r[0], r[1], 1, 1, r[4] === "Wall" ? "Armor" : r[4], "", r[4] === "Lift" ? "Lift" : r[4] === "Corridor" ? "Service Vent" : "Armor"] : r);
    const rc = new Map();
    const addr = (r, n) => rc.set(key(norm(r)), (rc.get(key(norm(r))) || 0) + n);
    before.forEach((r) => addr(r, 1));
    p.d.rm.forEach((r) => addr(r, -1));
    p.d.add.forEach((r) => addr(r, 1));
    p.d["a-"].forEach(([x, y]) => addr([x, y, 1, 1, "Armor", "", "Armor"], -1));
    p.d["a+"].forEach(([x, y]) => addr([x, y, 1, 1, "Armor", "", "Armor"], 1));
    p.d["l-"].forEach(([x, y]) => addr([x, y, 1, 1, "Lift", "", "Lift"], -1));
    p.d["l+"].forEach(([x, y]) => addr([x, y, 1, 1, "Lift", "", "Lift"], 1));
    p.d["v-"].forEach(([x, y]) => addr([x, y, 1, 1, "Corridor", "", "Service Vent"], -1));
    p.d["v+"].forEach(([x, y]) => addr([x, y, 1, 1, "Corridor", "", "Service Vent"], 1));
    const ac = new Map();
    after.forEach((r) => ac.set(key(norm(r)), (ac.get(key(norm(r))) || 0) + 1));
    const ks = new Set([...rc.keys(), ...ac.keys()]);
    let bad = 0;
    ks.forEach((k) => { if ((rc.get(k) || 0) !== (ac.get(k) || 0)) bad++; });
    if (bad) fail(`${p.n}: redo of the diff differs from the current layout in ${bad} rows`);
    undone++;
  });
  if (!undone) fail("no latest-pair player with a diff in the current top 100");
}
console.log(`${checked} top layouts measured, ${typed} typed (${sameType} in their own type by nearest centre), ${undone} diffs undone and redone`);
if (fails) { console.log(`${fails} failure(s)`); process.exit(1); }
console.log("OK");
