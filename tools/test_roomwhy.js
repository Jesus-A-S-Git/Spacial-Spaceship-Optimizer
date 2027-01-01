#!/usr/bin/env node
// Checks js/roomwhy.js ("Why is this room here?" on the optimizer page) on a small made-up layout:
// what touches a room, the free spots it could move to, the best scored spot, the score-term changes and the text.
//     node tools/test_roomwhy.js
"use strict";
const path = require("path");
const W = require(path.join(__dirname, "..", "js", "roomwhy.js"));
let bad = 0;
const check = (c, msg) => { if (!c) { bad++; console.log("FAIL " + msg); } };
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// 8 x 4 hull, the top-right corner is not hull ("#")
//   0 1 2 3 4 5 6 7
// 0 A A B B . . # #
// 1 A A B B L . # #
// 2 C C C . L . . .
// 3 . . . . L . . .
const l = {
  width: 8, height: 4,
  grid: ["AABB..##", "AABBL.##", "CCC.L...", "....L..."],
  rooms: [
    { name: "Shield", x: 0, y: 0, w: 2, h: 2, combat: true, armor: 3, range: [4, 6], catLabel: "Shield" },
    { name: "Laser #1", x: 2, y: 0, w: 2, h: 2, combat: true, armor: 5, range: [4, 6], catLabel: "Weapon" },
    { name: "Bedroom", x: 0, y: 2, w: 3, h: 1, combat: false },
  ],
  lifts: [[4, 1, 3]], vents: [[7, 3]], armor: [[5, 0], [3, 2]],
};
check(W.roomAt(l, 1, 1) === 0 && W.roomAt(l, 3, 0) === 1 && W.roomAt(l, 2, 2) === 2 && W.roomAt(l, 5, 3) === -1, "roomAt");
let t = W.touching(l, 1);
check(eq(t.rooms, [0, 2]) && t.lifts === 1 && t.armor === 1, "touching Laser: " + JSON.stringify(t));
t = W.touching(l, 0);
check(eq(t.rooms, [1, 2]) && t.lifts === 0 && t.armor === 0, "touching Shield: " + JSON.stringify(t));
t = W.touching(l, 2);
check(eq(t.rooms, [0, 1]) && t.armor === 1, "touching Bedroom (armor at 3,2): " + JSON.stringify(t));

// free spots for the 2x2 Shield: clear of rooms, the lift (x=4, y 1-3), the vent (7,3) and off-hull tiles
const spots = W.candidateSpots(l, 0);
check(eq(spots, [[5, 2]]), "Shield spots " + JSON.stringify(spots));
const bspots = W.candidateSpots(l, 2);       // 3x1 Bedroom: rows 2-3 right of the lift, row 3 left of it
check(eq(spots.length, 1) && bspots.some(([x, y]) => x === 0 && y === 3) && bspots.some(([x, y]) => x === 5 && y === 2) && !bspots.some(([x, y]) => x === 0 && y === 2), "Bedroom spots " + JSON.stringify(bspots));
check(bspots.every(([x, y]) => x + 3 <= 8), "spots stay inside the hull");

const best = W.bestSpot([[1, 1], [2, 2], [3, 3]], [[0, 10], [1, null], [2, 12.5]]);
check(best && best.x === 3 && best.y === 3 && best.score === 12.5, "bestSpot " + JSON.stringify(best));
check(W.bestSpot([[1, 1]], [[0, null]]) === null, "bestSpot with no legal spot");
const st = { pos: [[0, 0], [2, 0], [0, 2]], lifts: [[4, 1, 3]], vents: [[7, 3]] };
const mv = W.movedState(st, 0, 5, 2);
check(eq(mv.pos, [[5, 2], [2, 0], [0, 2]]) && eq(st.pos[0], [0, 0]), "movedState moves one room and leaves the layout alone");

const a = { terms: [["armor value", 100], ["combat-room travel", -40], ["detours", -5], ["other", 0.01]] };
const b = { terms: [["armor value", 90], ["combat-room travel", -55], ["detours", -5.02], ["other", 0.3]] };
const d = W.termDiff(a, b);
check(eq(d.map((x) => x.term), ["combat-room travel", "armor value"]) && Math.abs(d[0].delta + 15) < 1e-9, "termDiff " + JSON.stringify(d));

// the text
const det = { final_score: 500, terms: a.terms, rooms: [
  { trip_avg: 12.34, trip_max: 20, worst_to: "Laser #1", detour: 4, cut: 0 },
  { trip_avg: null, trip_max: 0, worst_to: null, detour: 60, cut: 1 },
  null] };
let e = W.explain(l, 0, det, { base: 500, best: { x: 5, y: 2, score: 475 }, tried: 1, terms: d });
check(e.title === "Shield (2x2, Shield) at 0, 0", "title " + e.title);
const txt = e.lines.join("\n");
check(/^Touches Laser #1 and Bedroom\./.test(e.lines[0]), "touch line: " + e.lines[0]);
check(/Walking: 12\.3 on average .* worst 20 \(to Laser #1\), 4 beyond the most direct route\./.test(txt), "walk line: " + txt);
check(/Armor: 3 tiles touching it, sweet spot 4-6 \(below it\)\./.test(txt), "armor line: " + txt);
check(/Best other free spot: 5, 2 \(of 1 free spot\)\. Moving it there would lose 25\.0 points \(combat-room travel \u221215\.0, armor value \u221210\.0\)\./.test(txt), "move line: " + txt);
e = W.explain(l, 1, det, { base: 500, best: { x: 5, y: 2, score: 510 }, tried: 4, terms: [] });
check(/Touches Shield, Bedroom and 1 lift\./.test(e.lines[0]), "lift in touch line: " + e.lines[0]);
check(/cannot reach any other combat room/.test(e.lines.join(" ")), "cut-off combat room text");
check(/would gain 10\.0 points: the search did not finish/.test(e.lines.join(" ")), "gain text");
e = W.explain(l, 2, det, { base: 500, best: null, tried: 0, terms: [] });
check(/Crew do not walk to it/.test(e.lines.join(" ")) && /Armor: 1 tile beside it/.test(e.lines.join(" ")) && /no other free spot fits it/.test(e.lines.join(" ")), "non-combat text: " + e.lines.join(" | "));
e = W.explain(l, 2, null, null);
check(/working them out/.test(e.lines.join(" ")) && /scoring them/.test(e.lines.join(" ")), "text while waiting");
e = W.explain(l, 0, det, { base: 500, best: { x: 5, y: 2, score: 500.01 }, tried: 1, terms: [] });
check(/for the same score/.test(e.lines.join(" ")), "same-score text");

// swaps: only same-size rooms of another kind
const l2 = JSON.parse(JSON.stringify(l));
l2.rooms.push({ name: "Laser #2", label: "Laser", x: 5, y: 2, w: 2, h: 2, combat: true, armor: 0, range: [4, 6] });
l2.rooms[1].label = "Laser";
check(eq(W.swapCandidates(l2, 0), [1, 3]) && eq(W.swapCandidates(l2, 1), [0]) && eq(W.swapCandidates(l2, 2), []), "swapCandidates " + JSON.stringify([W.swapCandidates(l2, 0), W.swapCandidates(l2, 1)]));
check(eq(W.swappedState(st, 0, 1).pos, [[2, 0], [0, 0], [0, 2]]), "swappedState");
e = W.explain(l2, 0, det, { base: 500, best: null, tried: 0, terms: [], swap: { j: 1, score: 480, tried: 2, terms: d } });
check(/Swapping it with Laser #1 \(2, 0\), the best of 2 same-size rooms, would lose 20\.0 points \(combat-room travel/.test(e.lines.join(" ")), "swap text: " + e.lines.join(" | "));

console.log(bad ? `${bad} FAILED` : "room explanations: all checks passed");
process.exit(bad ? 1 : 0);
