#!/usr/bin/env node
// Tests of the site search (js/search.js), the Top 100 page's addresses (js/analyzeroute.js) and the player
// timeline's layout rebuild (js/analyzeplayers.js PlayersCore):
//   * norm drops case, accents and symbols; ranking puts exact names before prefixes, prefixes before words,
//     words before substrings, and a loose match (letters in order) last; every query word must match; "#12" finds
//     rank 12; ties go to the better rank;
//   * itemsFrom builds players, alliances, hulls, room types and designs from a top_players.json document;
//   * the search box's tab list and the router's main pickers name real tabs and elements of analyze.html, and
//     every page loads js/search.js;
//   * parse / format round-trip addresses with odd characters;
//   * PlayersCore.undo / layoutsBack rebuild earlier layouts from a diff, and stop where the chain breaks.
//     node tools/test_search.js
"use strict";
const fs = require("fs"), path = require("path");
const ROOT = path.join(__dirname, "..");
global.ROOM_CATEGORIES = [{ id: "laser", label: "Laser" }, { id: "crew", label: "Bedroom" }];
const S = require(path.join(ROOT, "js/search.js"));
const R = require(path.join(ROOT, "js/analyzeroute.js"));
const PC = require(path.join(ROOT, "js/analyzeplayers.js"));
let checks = 0, fails = 0;
const ok = (c, msg) => { checks++; if (!c) { fails++; console.log("FAIL", msg); } };
const labels = (q, items, n) => S.rank(q, items, n).map((x) => x.label);

// ---- norm
ok(S.norm("  ★BlackBird★ ") === "blackbird", "norm symbols");
ok(S.norm("Élan Vital") === "elan vital", "norm accents");
ok(S.norm("幻想乡Eternal") === "幻想乡eternal", "norm keeps other scripts");

// ---- ranking
const it = (label, kind, extra) => ({ label, kind: kind || "player", href: "#", ...extra });
const items = [it("Laserface", "player", { rank: 40 }), it("Laser", "room"), it("Big Laser Boat", "player", { rank: 3 }),
  it("Blaser", "player", { rank: 1 }), it("Lxxaxxsxxexxr", "player", { rank: 2 }), it("Nothing", "player", { rank: 4 })];
const L = labels("laser", items, 10);
ok(L[0] === "Laser", "exact match first: " + L);
ok(L.indexOf("Laserface") < L.indexOf("Big Laser Boat"), "prefix before word: " + L);
ok(L.indexOf("Big Laser Boat") < L.indexOf("Blaser"), "word before substring: " + L);
ok(!L.includes("Nothing") && !L.includes("Lxxaxxsxxexxr"), "no match, and loose letters too far apart, left out: " + L);
ok(labels("flbrk", [it("Fleetbreaker's Wrath", "hull"), it("Folk Barracks", "room")]).join() === "Fleetbreaker's Wrath", "loose match from a word start");
ok(labels("vinh", [it("Trends", "tab", { words: "over time history snapshots" }), it("Revivification Chamber", "design")]).length === 0,
  "loose matches only close together, not across a long name or in other words");
ok(labels("blackbird", [it("ミ★BlackBird★彡")]).length === 1, "decorated names match");
ok(labels("red bar", [it("Red Barons", "alliance"), it("Red Dwarf", "hull"), it("Barons Red", "alliance")])[0] === "Red Barons", "several words, in order first");
ok(labels("red zzz", [it("Red Barons", "alliance")]).length === 0, "every word must match");
ok(labels("#12", [it("Someone", "player", { rank: 12 }), it("Other", "player", { rank: 1 })])[0] === "Someone", "rank number");
ok(labels("ab", [it("Ab", "player", { rank: 9 }), it("Ab", "player", { rank: 2 })]).length === 2 &&
  S.rank("ab", [it("Ab", "player", { rank: 9 }), it("Ab", "player", { rank: 2 })])[0].rank === 2, "ties: better rank first");
ok(labels("trek", [it("Trek Federation", "alliance"), it("Trekker", "player", { rank: 50, words: "Trek Federation" })])[0] === "Trek Federation", "an alliance's own name before a member");
ok(S.rank("a", items, 2).length === 2, "limit");
ok(S.rank("", items).length === 0, "empty query");

// ---- items from a document
const doc = { players: [{ n: "Zed", r: 7, a: "Summit", h: 386, b: "Laser build" }], hulls: { 386: { name: "Fleetbreaker's Wrath Extended", players: 3 } },
  alliances: { list: [{ name: "Summit", n: 1, best: 7 }] }, cats: ["laser", "crew"], rooms: [["Ion Cannon", "laser", 20]] };
const its = S.itemsFrom(doc);
const kinds = its.map((x) => x.kind).join();
ok(kinds === "player,alliance,hull,room,room,design", "itemsFrom kinds: " + kinds);
ok(its[0].href === "analyze.html#players/Zed" && its[2].href === "analyze.html#hullguide/386" && its[3].href === "analyze.html#rooms/cat%3Alaser", "itemsFrom links");
ok(labels("summit", its.concat(S.staticItems()))[0] === "Summit", "alliance found by name");
ok(labels("fleetbreaker", its)[0] === "Fleetbreaker's Wrath Extended", "hull before the player who flies it");

// ---- the tab list and the pages
const html = fs.readFileSync(path.join(ROOT, "analyze.html"), "utf8");
const tabs = [...html.matchAll(/class="tabpane" data-tab="([a-z]+)"/g)].map((m) => m[1]);
const listed = S.staticItems().filter((x) => x.kind === "tab").map((x) => x.href.split("#")[1]);
ok(tabs.length > 10 && JSON.stringify(tabs.slice().sort()) === JSON.stringify(listed.slice().sort()), "search tab list = analyze.html tabs: " + tabs.filter((t) => !listed.includes(t)) + " / " + listed.filter((t) => !tabs.includes(t)));
Object.entries(R.PRIMARY).forEach(([tab, id]) => ok(tabs.includes(tab) && html.includes(`id="${id}"`), `router main picker ${tab}: ${id}`));
["index.html", "analyze.html", "battle.html", "editor.html"].forEach((p) => {
  const t = fs.readFileSync(path.join(ROOT, p), "utf8");
  ok(t.includes('src="js/search.js"') && t.includes('href="css/search.css"') && t.indexOf('src="js/util.js"') < t.indexOf('src="js/search.js"'), p + " loads the search box after js/util.js");
});

// ---- addresses
const rt = (tab, p, ps) => { const h = R.format(tab, p, ps); const r = R.parse(h); return r.tab === tab && r.path === (p || "") && JSON.stringify(r.params) === JSON.stringify(ps || []); };
ok(rt("players", "幻想乡 #1 ?/&=★"), "odd player name round-trip");
ok(rt("trends", "", [["trMeasure", "a b"], ["trTo", "3"]]), "params round-trip");
ok(rt("overview"), "bare tab");
ok(R.format("hullguide", "386") === "#hullguide/386", "format");
const p1 = R.parse("#secGates");
ok(p1.tab === "secGates" && p1.path === "" && !p1.params.length, "a section id");
ok(R.parse("#players/%E0%A4%A").tab === "players", "damaged escape does not throw");

// ---- timeline rebuild
const designs = [["Laser", "LS", "Laser"], ["Bedroom", "BED", "Bedroom"]];
const now = [[3, 0, 2, 2, "Laser", "LS", "Laser"], [0, 2, 3, 2, "Bedroom", "BED", "Bedroom"], [5, 5, 1, 1, "Armor", "", "Armor"], [6, 0, 1, 1, "Lift", "", "Lift"]];
const key = (rows) => rows.map((r) => r.join(",")).sort().join(" | ");
// the latest change: laser moved 0,0 -> 3,0 and armor 4,5 -> 5,5
const det2 = { rm: [[0, 0, 2, 2, 0]], add: [[3, 0, 2, 2, 0]], "a+": [5, 5], "a-": [4, 5] };
const before2 = PC.undo(now, det2, designs);
ok(key(before2) === key([[0, 0, 2, 2, "Laser", "LS", "Laser"], [0, 2, 3, 2, "Bedroom", "BED", "Bedroom"], [4, 5, 1, 1, "Armor", "", "Armor"], [6, 0, 1, 1, "Lift", "", "Lift"]]), "undo: " + key(before2));
// the change before: a bedroom added and a vent removed
const det1 = { rm: [], add: [[0, 2, 3, 2, 1]], "v-": [7, 7] };
const back = PC.layoutsBack(now, [{ chain: false }, { chain: true }, { chain: true }], [null, det1, det2], designs);
ok(back[0] === null && key(back[2].before) === key(before2) && key(back[1].after) === key(before2), "layoutsBack chains entries");
ok(back[1].before.length === 4 && back[1].before.some((r) => r[4] === "Corridor" && r[0] === 7) && !back[1].before.some((r) => r[4] === "Bedroom"), "layoutsBack: bedroom gone, vent back");
const same = PC.layoutsBack(now, [{ chain: true }], [{ ch: [] }], designs);
ok(key(same[0].before) === key(now), "an entry without a diff keeps the layout");
ok(PC.undo(now, { add: [[9, 9, 2, 2, 0]] }, designs).length === now.length, "undoing a room that is not there changes nothing");

console.log(fails ? `${fails} of ${checks} checks FAILED` : `All ${checks} search, address and timeline checks passed.`);
process.exit(fails ? 1 : 0);
