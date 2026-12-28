#!/usr/bin/env node
// Checks js/layoutio.js (the optimizer page's Copy coordinates text and Import a layout):
//   * parse(coordsText(layout)) is its exact inverse: matched against the room list it gives the layout's own state
//     (rooms in the engine's order, lifts, vents), for layouts the engine made on real top-100 hulls;
//   * the layout JSON (Download layout) reads back the same way;
//   * small variations are read too (no [type], no (WxH), "at" / ":" / "=" instead of "->", bullets, "x 4 y 7");
//   * a room list that does not match is reported (unknown room, wrong count), and roomListFrom gives a room
//     list that does match.
//     node tools/test_layoutio.js          (runs python3 tools/test_layout_tools.py --dump first, about a minute)
//     node tools/test_layoutio.js dump.json
"use strict";
const fs = require("fs"), vm = require("vm"), path = require("path"), os = require("os"), cp = require("child_process");
const ROOT = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");
const ctx = { console };
vm.createContext(ctx);
for (const f of ["js/categories.js", "js/layoutio.js"]) vm.runInContext(read(f), ctx, { filename: f });
const { LayoutIO, catOf, ROOM_CATEGORIES, CAT } = vm.runInContext("({ LayoutIO, catOf, ROOM_CATEGORIES, CAT })", ctx);
const kindOf = (c) => catOf(c).kind, labelOf = (c) => catOf(c).label;
const catFromLabel = (t, isId) => {
  const n = String(t || "").trim().toLowerCase();
  if (isId) return CAT[n] ? n : null;
  const c = ROOM_CATEGORIES.find((c) => c.label.toLowerCase() === n || c.id === n);
  return c ? c.id : null;
};

let dumpFile = process.argv[2];
if (!dumpFile) {
  dumpFile = path.join(os.tmpdir(), `layoutio-${process.pid}.json`);
  cp.execFileSync("python3", [path.join(ROOT, "tools", "test_layout_tools.py"), "--dump", dumpFile], { stdio: ["ignore", "ignore", "inherit"] });
}
const dump = JSON.parse(fs.readFileSync(dumpFile, "utf8"));
let fails = 0, checks = 0;
const ok = (c, msg) => { checks++; if (!c) { fails++; console.log("FAIL", msg); } };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const stateOf = (l) => ({ pos: l.state.pos, lifts: l.state.lifts, vents: l.state.vents });

for (const d of dump) {
  const rows = d.rows.map((r) => ({ name: r.name, cat: r.cat, w: r.w, h: r.h, count: r.count, armor: r.armor || "" }));
  const l = d.layout;
  const want = stateOf(l);
  // 1) the exact inverse of Copy coordinates
  const text = LayoutIO.coordsText(l);
  const p = LayoutIO.parse(text);
  ok(p.rooms.length === l.rooms.length && p.bonus.length === l.bonus.length && p.skipped.length === 0, `${d.ship}: parse lost lines (${p.skipped.map((s) => s.text).join(" | ")})`);
  ok(same(p.armor, l.armor), `${d.ship}: armor not read back`);
  const m = LayoutIO.match(p, rows, kindOf, labelOf);
  ok(m.ok, `${d.ship}: match failed: ${m.problems.join(" ")}`);
  ok(m.ok && same(m.state, want), `${d.ship}: parse(coordsText) is not the layout's state`);
  ok(LayoutIO.coordsText(Object.assign({}, l, { rooms: l.rooms.map((r) => r) })) === text, "coordsText not stable");
  // 2) layout JSON
  const pj = LayoutIO.parse(JSON.stringify(l, null, 2));
  const mj = LayoutIO.match(pj, rows, kindOf, labelOf);
  ok(pj.format === "json" && mj.ok && same(mj.state, want), `${d.ship}: JSON import differs`);
  // 3) variations: lines shuffled, no [type], no (WxH), other separators, bullets, CRLF
  const lines = text.split("\n");
  const varied = lines.map((t, i) => {
    if (/^Armor/.test(t) || /^Bonus/.test(t)) return t;
    if (/^Lift/.test(t)) return i % 2 ? t.replace(/^Lift column x=(\d+): y (\d+)-(\d+)$/, "Lift x=$1 y $2 to $3") : t;
    if (/^Vent/.test(t)) return t.replace(/^Vent \(1x1\) -> (\d+), (\d+)$/, "Vent at ($1, $2)");
    switch (i % 5) {
      case 0: return t.replace(/ \[[^\]]*\]/, "");                                  // no type
      case 1: return t.replace(/ \(\d+x\d+\)/, "");                                  // no size
      case 2: return "- " + t.replace(" -> ", " at ");
      case 3: return t.replace(/ -> (\d+), (\d+)$/, ": x $1 y $2");
      default: return t.replace(" -> ", " = ").replace(", ", ",");
    }
  });
  for (let i = varied.length - 1; i > 0; i--) { const j = (i * 7919) % (i + 1); [varied[i], varied[j]] = [varied[j], varied[i]]; }
  const pv = LayoutIO.parse(varied.join("\r\n") + "\n\n# a comment\n");
  const mv = LayoutIO.match(pv, rows, kindOf, labelOf);
  ok(pv.skipped.length === 0, `${d.ship}: variations not understood: ${pv.skipped.map((s) => s.text).slice(0, 3).join(" | ")}`);
  const sorted = (st) => st && { pos: st.pos, lifts: st.lifts.slice().sort(), vents: st.vents.slice().sort() };   // (lines shuffled)
  ok(mv.ok && same(sorted(mv.state), sorted(want)), `${d.ship}: variations give another state: ${mv.problems.slice(0, 3).join(" ")}`);
  // 4) room list mismatch: a room missing from the list, a count off by one; roomListFrom fixes both
  const r0 = rows.findIndex((r) => r.count === 1);
  const rows2 = rows.map((r) => Object.assign({}, r));
  rows2.splice(r0, 1);
  const rMany = rows2.findIndex((r) => r.count > 1);
  if (rMany >= 0) rows2[rMany].count += 1;
  const mm = LayoutIO.match(p, rows2, kindOf, labelOf);
  ok(!mm.ok && mm.unknown.length >= 1 && mm.problems.some((t) => /not in the room list/.test(t)), `${d.ship}: unknown room not reported`);
  ok(rMany < 0 || mm.problems.some((t) => /The room list has \d+ x .*, the layout \d+/.test(t)), `${d.ship}: wrong count not reported`);
  const fix = LayoutIO.roomListFrom(p, rows2, catFromLabel, () => null);
  ok(fix.missingSize.length === 0 && fix.guessed.length === 0, `${d.ship}: roomListFrom guessed ${fix.guessed.join(", ")}`);
  const mf = LayoutIO.match(p, fix.rows, kindOf, labelOf);
  ok(mf.ok, `${d.ship}: the room list from the layout does not match it: ${mf.problems.slice(0, 3).join(" ")}`);
  ok(fix.rows.reduce((a, r) => a + r.count, 0) === l.rooms.length, `${d.ship}: roomListFrom count`);
  // same rooms in another list order: still the engine's room order, so the same state
  const mr = LayoutIO.match(p, rows.slice().reverse(), kindOf, labelOf);
  ok(mr.ok && mr.state.pos.length === want.pos.length, `${d.ship}: reversed room list does not match`);
  // a renamed room (same type and size) is matched by type
  const rows3 = rows.map((r) => Object.assign({}, r));
  const ri = rows3.findIndex((r) => r.count === 1);
  rows3[ri].name = "My " + rows3[ri].name;
  const mn = LayoutIO.match(p, rows3, kindOf, labelOf);
  ok(mn.ok && mn.renamed.length === 1 && same(mn.state, want), `${d.ship}: renamed room not matched by type: ${mn.problems.join(" ")}`);
  // a stored tab or result the page can draw; broken ones are told apart
  ok(LayoutIO.layoutProblem(l) === null, `${d.ship}: layoutProblem on a real layout: ${LayoutIO.layoutProblem(l)}`);
  const broken = [Object.assign({}, l, { rooms: undefined }), Object.assign({}, l, { stats: {} }), Object.assign({}, l, { bonus: [{ x: 1 }] }),
    Object.assign({}, l, { lifts: [[1, 2]] }), Object.assign({}, l, { grid: "xx" }), Object.assign({}, l, { score: "1" }), null, 5,
    Object.assign({}, l, { armor: [[1, null]] }), Object.assign({}, l, { stats: Object.assign({}, l.stats, { lift_usage: null }) })];
  broken.forEach((b, k) => ok(typeof LayoutIO.layoutProblem(b) === "string", `${d.ship}: broken layout ${k} not caught`));
  console.log(`${d.ship}: ${l.rooms.length} rooms, ${l.lifts.length} lifts, ${l.vents.length} vents read back`);
}
// odd input
ok(LayoutIO.parse("").rooms.length === 0 && LayoutIO.parse("hello\nworld").skipped.length === 2, "garbage input");
const one = LayoutIO.parse("Bedroom #2 (3x2) -> 4, 7\nBedroom #1 (3x2) -> 1, 7\nLift column x=9: y 7-2");
ok(one.rooms.length === 2 && one.rooms[0].label === "Bedroom" && one.rooms[0].n === 2 && same(one.lifts, [[9, 2, 7]]), "names with #n / reversed lift ends");
const mo = LayoutIO.match(one, [{ name: "Bedroom", cat: "crew", w: 3, h: 2, count: 2 }], kindOf, labelOf);
ok(mo.ok && same(mo.state.pos, [[1, 7], [4, 7]]), "rooms of one row sorted by their #n");
// lines that look like something else, and lines that are almost right: never read as something they are not
const odd = LayoutIO.parse(["Lift Room (2x2) -> 3, 4", "Vent -> 3, 4, 5", "3x2 -> 1,1", "(3x2) -> 1,1", "Foo (3x2) -> 3, 4, 5",
  "Lift column x=5: y -3-5", "Lift junk", "Vent: 9, 3", "Service Vent at (3, 4)", "Vents 7,8"].join("\n"));
ok(odd.rooms.length === 1 && odd.rooms[0].name === "Lift Room" && odd.rooms[0].w === 2 && odd.rooms[0].x === 3, "a room named Lift ...: " + JSON.stringify(odd.rooms));
ok(same(odd.vents, [[9, 3], [3, 4], [7, 8]]), "vents: " + JSON.stringify(odd.vents));
ok(same(odd.lifts, [[5, -3, 5]]), "lift with a negative y: " + JSON.stringify(odd.lifts));
ok(same(odd.skipped.map((x) => x.line), [2, 3, 4, 5, 7]) && odd.skipped.every((x) => x.why), "skipped lines and why: " + JSON.stringify(odd.skipped));
ok(/more than two/.test(odd.skipped.find((x) => x.line === 5).why) && /no room name/.test(odd.skipped.find((x) => x.line === 3).why), "why a line was skipped");
// the same #n twice: both kept, and said
const dup = LayoutIO.parse("Bedroom #1 (3x2) -> 4, 7\nBedroom #1 (3x2) -> 1, 7");
const md = LayoutIO.match(dup, [{ name: "Bedroom", cat: "crew", w: 3, h: 2, count: 2 }], kindOf, labelOf);
ok(md.ok && md.duplicates.length === 1 && /lines 1 and 2/.test(md.duplicates[0]), "duplicate #n: " + JSON.stringify(md.duplicates));
// long lines stay fast (the patterns are linear once whitespace runs are one space)
{
  const t0 = Date.now();
  const big = LayoutIO.parse("Foo" + " ".repeat(20000) + "-> 1, 2\n" + "a ".repeat(20000) + "-> 1\nArmor (5000): " + "(1,2) ".repeat(5000));
  const ms = Date.now() - t0;
  ok(ms < 500 && big.rooms.length === 1 && big.armor.length === 5000, `long lines took ${ms} ms`);
}
if (!process.argv[2]) fs.unlinkSync(dumpFile);
console.log(fails ? `FAILED ${fails} of ${checks} checks` : `OK (${checks} checks)`);
process.exit(fails ? 1 : 0);
