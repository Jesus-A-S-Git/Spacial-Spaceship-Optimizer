#!/usr/bin/env node
// Checks the logic of the optimizer page's Room list tuner (js/roomtuner.js), Compare matrix (js/comparematrix.js),
// Setup history (js/setupundo.js), colour theme (js/theme.js) and Util.csv (js/util.js), without a browser:
//   * the tuner tries one more / one fewer room of each row and new room types (only what fits the free tiles), picks
//     the right room to remove, lists changed score terms and ranks the changes best first;
//   * the matrix marks the best value of each row (none when all are equal), keeps every term, and its CSV is
//     well quoted (commas, quotes, formula-looking text);
//   * restore points: one per settled change, none for an unchanged setup or the search time, at most MAX with pinned
//     points kept, and a short description of what changed;
//   * the theme: dark by default, system follows the system, the toggle goes dark -> light -> system.
//     node tools/test_optimizer_extras.js
"use strict";
const fs = require("fs"), vm = require("vm"), path = require("path");
const ROOT = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");
let fails = 0, checks = 0;
const ok = (c, msg) => { checks++; if (!c) { fails++; console.log("FAIL", msg); } };

const ctx = { console, fetch: async (u) => ({ ok: true, json: async () => JSON.parse(read(u)) }) };
vm.createContext(ctx);
for (const f of ["js/util.js", "js/categories.js", "js/gamerooms.js", "js/theme.js", "js/roomtuner.js", "js/comparematrix.js", "js/setupundo.js"]) vm.runInContext(read(f), ctx, { filename: f });
const { Util, GameRooms, Theme, RoomTuner: T, CompareMatrix: M, SetupUndo: U } = vm.runInContext("({ Util, GameRooms, Theme, RoomTuner, CompareMatrix, SetupUndo })", ctx);

(async () => {
  // ---------------------------------------------------------------- tuner
  const rows = [
    { name: "Shield Generator", cat: "shield", w: 3, h: 2, count: 1, armor: "" },
    { name: "Bedroom", cat: "crew", w: 3, h: 2, count: 2, armor: "" },
    { name: "Ion Cannon", cat: "combat", w: 3, h: 3, count: 0, armor: "" },
    { name: "Hangar", cat: "hangar", w: 5, h: 2, count: 1, armor: "4-6" },
  ];
  const er = T.engineRows(rows);
  ok(er[0].kind === "priority" && er[1].kind === "noncombat" && er[1].armor === "" && er[3].armor === "4-6" && er[3].catLabel === "Hangar", "engine rows: kinds, labels and armor");
  let c = T.candidates(rows, { free: 100 });
  ok(c.length === 6, `3 rooms in use: 3 adds and 3 removes (${c.length})`);
  const add = c.find((x) => x.key === "add:0");
  ok(add && add.label === "Adding a 2nd Shield Generator" && add.rows[0].count === 2 && rows[0].count === 1, "add: a 2nd Shield, the list itself unchanged");
  const rem1 = c.find((x) => x.key === "remove:3");
  ok(rem1 && rem1.rows.length === 3 && !rem1.rows.some((r) => r.name === "Hangar"), "removing the only Hangar drops its row");
  const rem2 = c.find((x) => x.key === "remove:1");
  ok(rem2 && rem2.rows[1].count === 1 && /2 -> 1/.test(rem2.label), "removing one of two Bedrooms");
  c = T.candidates(rows, { free: 7 });
  ok(c.filter((x) => x.kind === "add").length === 2 && !c.some((x) => x.key === "add:3"), "a 5x2 Hangar does not fit 7 free tiles");
  c = T.candidates(rows, { free: 50, extra: [{ name: "Missile Launcher", cat: "missile", w: 3, h: 2, level: 7 }, { name: "Huge", cat: "laser", w: 10, h: 6 }] });
  const nw = c.filter((x) => x.kind === "new");
  ok(nw.length === 1 && nw[0].rows.length === 5 && nw[0].rows[4].level === 7 && /Lv 7/.test(nw[0].label), "a new room type, only when it fits");
  ok(["2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "22nd", "101st"].join() === [2, 3, 4, 11, 12, 13, 21, 22, 101].map((n) => T.candidates([{ name: "R", cat: "laser", w: 1, h: 1, count: n - 1 }], {})[0].label.split(" ")[2]).join(),
    "ordinals in 'Adding a 2nd ...'");
  ok([2, 8, 11, 18, 21].map((n) => T.candidates([{ name: "R", cat: "laser", w: 1, h: 1, count: n - 1 }], {})[0].label.split(" ")[1]).join() === "a,an,an,an,a" &&
    T.candidates([], { extra: [{ name: "Android Studio", cat: "crewsupport", w: 2, h: 2 }] })[0].label === "Adding an Android Studio", "a / an");
  ok(T.freeTiles("xxxx\nxxrx\n....", rows, 2, { lifts: [[0, 0, 1]], vents: [[3, 0]] }) === 8 - 28 - 2 - 2 - 1, "free tiles: hull minus rooms, armor, lifts and vents");
  const lay = { rooms: [
    { name: "Bedroom #1", label: "Bedroom", cat: "crew", x: 0, y: 0, w: 3, h: 2 },
    { name: "Shield Generator", label: "Shield Generator", cat: "shield", x: 3, y: 0, w: 3, h: 2 },
    { name: "Bedroom #2", label: "Bedroom", cat: "crew", x: 6, y: 0, w: 3, h: 2 }], lifts: [[9, 0, 3]], vents: [[10, 1]] };
  ok(T.roomToDrop(lay, rows[1]) === 2 && T.roomToDrop(lay, rows[0]) === 1 && T.roomToDrop(lay, rows[3]) === -1, "the room a remove takes away: the row's last one");
  const tp = T.templateOf(lay, 2);
  ok(tp.rooms.length === 2 && tp.rooms[1].join() === "3,0,3,2,shield" && tp.lifts[0] !== lay.lifts[0] && tp.vents.length === 1, "template without the dropped room (copies)");
  const d = T.termDiff([["armor", "Armor", 100], ["travel", "Travel", -50], ["lifts", "Lifts", -20]], [["armor", "Armor", 160], ["travel", "Travel", -50.2], ["vents", "Vents", -30]]);
  ok(d.map((x) => x.key).join() === "armor,vents,lifts" && d[0].d === 60 && d[2].d === 20, `changed terms, biggest first (${d.map((x) => x.key + x.d).join()})`);
  ok(T.rank([{ delta: -3 }, { delta: null }, { delta: 180 }, { delta: 5 }]).map((x) => x.delta).join() === "180,5,-3,", "ranked best first, not placed last");
  ok(T.sentence(add, 180) === "Adding a 2nd Shield Generator is worth +180" && T.signed(-4.25) === "\u22124.3", "sentence and signs");
  // new room types from the game data: one per missing category, buyable, at the ship level
  await GameRooms.load();
  const ex = T.extraRooms(rows, GameRooms, 5, 8);
  ok(ex.length > 0 && ex.length <= 8 && !ex.some((g) => ["shield", "crew", "hangar"].includes(g.cat)), `new types skip categories in the list (${ex.map((g) => g.cat).join()})`);
  ok(new Set(ex.map((g) => g.cat)).size === ex.length && ex.every((g) => g.w > 0 && g.h > 0 && g.level != null), "one family per category, with a size and level");
  ex.forEach((g) => { const f = GameRooms.find(g.name); ok(f && GameRooms.buyable(f) && (f.minShip == null || f.minShip <= 5), `${g.name}: buyable and buildable at ship level 5`); });

  // ---------------------------------------------------------------- matrix
  ok(M.bestOf([1, 3, null, 3], 1).join() === "false,true,false,true" && M.bestOf([2, 2], 1).join() === "false,false" && M.bestOf([1, 5], -1).join() === "true,false" && M.bestOf([1, 5], 0).join() === "false,false", "best of a row");
  const L = (score, armor, travel) => ({ score, final_score: score + 1, rooms: [1, 2, 3], stats: { armor_tiles: armor, weighted_touchpoints: 10, combat_rooms_without_armor: 0, lifts: 2, vents: 1, avg_travel: travel, reach_avg: 3, unreachable_pairs: 0, unused_open_tiles: 4 } });
  const m = M.matrix([
    { name: "Best", layout: L(100, 40, 5), terms: [["armor", "Armor", 200], ["travel", "Travel", -30], ["zero", "Zero", 0]] },
    { name: 'Top "1", x', layout: L(90, 45, 4), terms: [["armor", "Armor", 190], ["bonus", "Bonus", 5]] },
    { name: "Broken", layout: null, terms: null, error: "does not fit" }]);
  const row = (label) => m.rows.find((r) => r.label === label);
  ok(row("Score").vals.join() === "101,91," && row("Score").best.join() === "true,false,false", "score row: the shown score, best marked");
  ok(row("Armor") && row("Bonus") && row("Bonus").vals.join() === "0,5," && !row("Zero"), "every term (missing = 0), all-zero terms left out");
  ok(row("Average travel").best.join() === "false,true,false" && row("Armor tiles").best.every((b) => !b), "lower travel is best; armor count is not judged");
  ok(m.cols[2].error === "does not fit", "an error column");
  const csv = Util.csv(M.csvRows(m));
  const lines = csv.trim().split("\r\n");
  ok(lines[0] === ',Best,"Top ""1"", x",Broken' && lines.length === m.rows.length + 1 && /^Score term: Armor,200,190,$/m.test(csv.replace(/\r/g, "")), `CSV header and rows (${lines[0]})`);
  ok(Util.csv([["=1+1", "-5", "-x", "@a", 3.5, Infinity, null]]) === "\"'=1+1\",-5,\"'-x\",\"'@a\",3.5,,\r\n", "CSV: formula-looking text is defused, numbers kept");
  const tr = M.topRows([[0, 0, 2, 2, "crew", "BED", "Bedroom"], [2, 0, 3, 2, "reactor", "REA", "Small Reactor"], [5, 0, 2, 2, "laser", "", ""]]);
  ok(tr.map((r) => r.cat).join() === "reactor,laser,crew" && tr[2].name === "Bedroom" && tr[1].name === "Laser" && tr.every((r) => r.count === 1), "top-100 rooms as rows, in the engine's kind order");

  // ---------------------------------------------------------------- setup history
  const cfg = { hull: "xxxx\nxxxx", rooms: rows.slice(0, 2).map((r) => Object.assign({}, r)), settings: { ARMOR_COUNT: 10, W_ARMOR: 5 }, place_bonus_rooms: true, search: { time_limit: 60 }, plan: { primary: "missile" } };
  let h = U.push([], cfg, null, 1);
  ok(h.length === 1 && h[0].label === "Setup when the page opened" && !("search" in h[0].cfg) && !("plan" in h[0].cfg), "first point, without search time and planner picks");
  ok(U.push(h, Object.assign({}, cfg, { search: { time_limit: 300 } }), null, 2) === h, "only the search time changed: no new point");
  const c2 = JSON.parse(JSON.stringify(cfg)); c2.rooms[0].count = 2; c2.settings.ARMOR_COUNT = 12;
  h = U.push(h, c2, null, 3);
  ok(h.length === 2 && h[1].label === "+1 Shield Generator; Armor tiles 10 -> 12", `described change (${h[1].label})`);
  const c3 = JSON.parse(JSON.stringify(c2)); c3.hull = "xxxxx\nxxxxx"; c3.place_bonus_rooms = false; c3.rooms.push({ name: "Laser", cat: "laser", w: 2, h: 2, count: 3 });
  ok(U.describe(U.snap(c2), U.snap(c3)) === "Hull: 5 x 2; +3 Laser; Bonus rooms off", `hull, new row and a switch (${U.describe(U.snap(c2), U.snap(c3))})`);
  const c4 = JSON.parse(JSON.stringify(c2)); Object.assign(c4.settings, { W_ARMOR: 6, W_TRAVEL: 1, W_GAP: 2 });
  ok(U.describe(U.snap(c2), U.snap(c4)) === "3 scoring settings", "several weights in one point");
  ok(U.same(cfg, JSON.parse(JSON.stringify({ plan: 1, settings: { W_ARMOR: 5, ARMOR_COUNT: 10 }, rooms: cfg.rooms, hull: cfg.hull, place_bonus_rooms: true }))), "same setup whatever the key order");
  h = U.push(h, c3, "Kept", 4, true);
  for (let i = 0; i < U.MAX + 5; i++) { const x = JSON.parse(JSON.stringify(c3)); x.settings.ARMOR_COUNT = 20 + i; h = U.push(h, x, null, 10 + i); }
  ok(h.length === U.MAX && h.some((p) => p.pin && p.label === "Kept") && h[h.length - 1].cfg.settings.ARMOR_COUNT === 20 + U.MAX + 4, `at most ${U.MAX} points, the pinned one kept, the newest last`);
  const pinned = U.push(h, h[h.length - 1].cfg, "Mine", 99, true);
  ok(pinned.length === h.length && pinned[pinned.length - 1].pin && pinned[pinned.length - 1].label === "Mine", "keeping the setup now pins the latest point");

  // ---------------------------------------------------------------- theme
  ok(Theme.mode === "dark" && Theme.current === "dark", "dark by default");
  ok(Theme.resolve("system", true) === "light" && Theme.resolve("system", false) === "dark" && Theme.resolve("bogus", true) === "dark", "system follows the system; unknown = dark");
  ok(Theme.next("dark") === "light" && Theme.next("light") === "system" && Theme.next("system") === "dark", "toggle order");
  ok(Theme.color("--bg", "#123456") === "#123456", "colour fallback without a page");
  // every page loads the theme in <head>, before the body paints
  for (const p of ["index.html", "analyze.html", "battle.html", "editor.html"]) {
    const t = read(p);
    ok(t.indexOf('src="js/theme.js"') > 0 && t.indexOf('src="js/theme.js"') < t.indexOf("<body"), `${p} loads js/theme.js in <head>`);
  }
  const css = read("css/theme.css");
  const dark = new Set([...css.split(':root[data-theme="light"]')[0].matchAll(/(--[\w-]+):/g)].map((x) => x[1]));
  const light = css.slice(css.indexOf(':root[data-theme="light"] {'), css.indexOf("}", css.indexOf(':root[data-theme="light"] {')));
  ["--bg", "--panel", "--text", "--muted", "--accent", "--accent-ink", "--gold", "--good", "--warn", "--bad"].forEach((v) => ok(dark.has(v) && light.includes(v + ":"), `light theme sets ${v}`));

  console.log(fails ? `${fails} of ${checks} checks FAILED` : `OK (${checks} checks)`);
  process.exit(fails ? 1 : 0);
})();
