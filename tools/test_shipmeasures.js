#!/usr/bin/env node
// Checks js/shipmeasures.js (the Top 100 page's "Your ship" tab measures a pasted layout with it) against
// data/top_ships.json (tools/analyze_top.py ship_measures): every top layout must give the Python numbers.
//     node tools/test_shipmeasures.js
"use strict";
const fs = require("fs"), vm = require("vm"), path = require("path");
const ROOT = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");
const ctx = { console };
vm.createContext(ctx);
for (const f of ["js/categories.js", "js/gamerooms.js", "js/top.js", "js/shipmeasures.js"]) vm.runInContext(read(f), ctx, { filename: f });
const { Top100, ShipMeasures } = vm.runInContext("({ Top100, ShipMeasures })", ctx);

const lays = JSON.parse(read("data/top_layouts.json")).layouts;
const hulls = new Map(JSON.parse(read("data/ships.json")).ships.map((s) => [s.id, s.hull]));
const doc = JSON.parse(read("data/top_ships.json"));
const keys = doc.measures.map((m) => m[0]), groups = doc.measures.map((m) => m[3]);
let bad = 0, checked = 0;
lays.forEach((l) => {
  const want = doc.ships[String(l.rank)], hull = hulls.get(l.ship_id);
  if (!want || !hull) return;
  const p = Top100.parse(l);
  const got = ShipMeasures.measure({ rooms: p.rooms.map(([x, y, w, h, cat, , name]) => ({ x, y, w, h, cat, name })), armor: p.armor, lifts: p.lifts, vents: p.vents }, hull);
  keys.forEach((k, i) => {
    if (groups[i] === "crew") return;                       // needs the optimizer's walking model: not measured in JS
    checked++;
    const a = got[k] == null ? null : +got[k], b = want[i];
    if ((a == null) !== (b == null) || (a != null && Math.abs(a - b) > 6e-4)) {
      bad++;
      if (bad <= 20) console.log(`#${l.rank} ${k}: js ${a} python ${b}`);
    }
  });
});
console.log(`${checked} values on ${Object.keys(doc.ships).length} ships, ${bad} different`);
process.exit(bad ? 1 : 0);
