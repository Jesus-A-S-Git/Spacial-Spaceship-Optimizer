#!/usr/bin/env node
// Checks the room-list links of js/share.js (Room list planner -> optimizer, index.html#rooms=...):
//   * encodeRooms -> decodeRooms gives the same hull, room list and armor, compressed and not, for the typical list
//     of every hull in data/top_planner.json (the link stays under Share.MAX_CODE);
//   * roomsCodeFrom finds the code in a URL and does not take a layout link; a layout link is not read as a room
//     list and a room-list link is not read as a layout; broken rows are refused with a plain message.
//     node tools/test_insights.js
"use strict";
const fs = require("fs"), vm = require("vm"), path = require("path");
const ROOT = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");
const ctx = { console, TextEncoder, TextDecoder, CompressionStream, DecompressionStream, Blob, Response, btoa, atob, Uint8Array };
vm.createContext(ctx);
for (const f of ["js/util.js", "js/categories.js", "js/share.js"]) vm.runInContext(read(f), ctx, { filename: f });
const { Share, CAT } = vm.runInContext("({ Share, CAT })", ctx);

let fails = 0, checks = 0;
const ok = (c, msg) => { checks++; if (!c) { fails++; console.log("FAIL", msg); } };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
async function rejects(p, re, msg) {
  try { await p; ok(false, msg + ": accepted"); } catch (e) { ok(re.test(e.message), `${msg}: message "${e.message}"`); }
}

async function main() {
  const plan = JSON.parse(read("data/top_planner.json"));
  const ships = new Map(JSON.parse(read("data/ships.json")).ships.map((s) => [s.id, s]));
  let longest = 0;
  for (const h of plan.hulls) {
    const ship = ships.get(h.ship_id);
    ok(ship && Array.isArray(ship.hull), `${h.name}: hull in data/ships.json`);
    if (!ship) continue;
    const g = h.groups.all;
    const rooms = g.typical.map(([i, n]) => { const [name, cat, w, hh] = plan.designs[i]; return { name, cat, w, h: hh, count: n, armor: "" }; });
    ok(rooms.every((r) => CAT[r.cat]), `${h.name}: every room type is one of the page's`);
    const p = { name: `Top 100 typical: ${h.name}`, hull: ship.hull, rooms, armor: g.armor };
    for (const noZip of [false, true]) {
      const code = await Share.encodeRooms(p, noZip);
      if (!noZip) longest = Math.max(longest, code.length);
      ok(code.length <= Share.MAX_CODE, `${h.name}: link fits (${code.length})`);
      const back = await Share.decodeRooms(code);
      ok(same(back.hull, ship.hull) && same(back.rooms, rooms) && back.armor === g.armor && back.name === p.name, `${h.name}${noZip ? " (plain)" : ""}: round trip`);
      ok(Share.roomsCodeFrom("https://x.test/index.html#rooms=" + code) === code, "roomsCodeFrom reads the hash");
      await rejects(Share.decode(code), /not readable|do not match|not a layout/, "a room-list link is not a layout");
    }
  }
  ok(Share.roomsCodeFrom("index.html#layout=zabc") === null, "a layout link is not a room-list link");
  const lay = await Share.encode({ v: 1, name: "", hull: ["xx", "xx"], rooms: [{ name: "A", cat: "laser", w: 1, h: 1, count: 1, armor: "" }], pos: [0, 0], lifts: [], vents: [], armor: 0, score: null });
  await rejects(Share.decodeRooms(lay), /not a room-list link/, "a layout link is not a room list");
  const bad = await Share.encodeRooms({ name: "", hull: ["xx"], rooms: [{ name: "A", cat: "laser", w: 0, h: 1, count: 1 }], armor: 1 }, true);
  await rejects(Share.decodeRooms(bad), /room list in the link is not readable/, "a room of width 0");
  await rejects(Share.decodeRooms("jAAAA"), /damaged|not a room-list/, "garbage");
  console.log(`room-list links for ${plan.hulls.length} hulls, longest ${longest} characters`);
  console.log(fails ? `FAILED: ${fails} of ${checks}` : `OK (${checks} checks)`);
  process.exit(fails ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
