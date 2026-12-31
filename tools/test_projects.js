#!/usr/bin/env node
// Checks js/projects.js (Projects tab: storage, export / import) and js/presets.js (settings presets):
//   * round trip: projects -> export file -> import gives the same settings, names, notes and layout tabs;
//     stored -> loaded gives the same list;
//   * untrusted files are read strictly: prototype keys dropped, unknown keys dropped, bad numbers back to their
//     defaults, broken hulls / rooms / versions / JSON refused with a plain message, sizes and counts capped,
//     names and notes cleaned of control characters, damaged layout tabs left out;
//   * a full storage gives a plain message; the usage readout counts this page's keys only;
//   * every preset names real weights, is found again by match() after apply(), and diff() lists what differs.
//     node tools/test_projects.js
"use strict";
const fs = require("fs"), vm = require("vm"), path = require("path");
const ROOT = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");
const ctx = { console };
vm.createContext(ctx);
for (const f of ["js/categories.js", "js/layoutio.js", "js/projects.js", "js/presets.js"]) vm.runInContext(read(f), ctx, { filename: f });
// the page's defaults and weight lists: the constants at the top of js/app.js (up to its storage keys)
const app = read("js/app.js");
vm.runInContext(app.slice(0, app.indexOf("const STORE_KEY")) + "\nthis.__c = { DEFAULTS, STYLES, WEIGHT_GROUPS, STRUCTURE_FIELDS, SEARCH_FIELDS };", ctx, { filename: "js/app.js (constants)" });
const { DEFAULTS, STYLES, WEIGHT_GROUPS } = ctx.__c;
const { Projects, Presets, LayoutIO, ROOM_CATEGORIES } = vm.runInContext("({ Projects, Presets, LayoutIO, ROOM_CATEGORIES })", ctx);

let fails = 0, checks = 0;
const ok = (c, msg) => { checks++; if (!c) { fails++; console.log("FAIL", msg); } };
const throwsLike = (f, re, msg) => { try { f(); ok(false, msg + ": accepted"); } catch (e) { ok(re.test(e.message), `${msg}: message "${e.message}"`); } };
const clone = (o) => JSON.parse(JSON.stringify(o));
const catIds = ROOM_CATEGORIES.map((c) => c.id);
// the page's own-tab check (js/app.js isOwnLayout)
const tabOk = (l) => !LayoutIO.layoutProblem(l) && l.state && Array.isArray(l.state.pos) && typeof l.origin === "string" && typeof l.sig === "string";
const opts = (extra) => Object.assign({ defaults: DEFAULTS, catIds, tabOk }, extra || {});
class MemStorage {
  constructor(limit) { this.m = new Map(); this.limit = limit || Infinity; }
  get length() { return this.m.size; }
  key(i) { return [...this.m.keys()][i] ?? null; }
  getItem(k) { return this.m.has(k) ? this.m.get(k) : null; }
  setItem(k, v) {
    const used = [...this.m].reduce((n, [a, b]) => n + (a === k ? 0 : a.length + b.length), 0);
    if (used + k.length + String(v).length > this.limit) { const e = new Error("QuotaExceededError"); e.name = "QuotaExceededError"; throw e; }
    this.m.set(k, String(v));
  }
  removeItem(k) { this.m.delete(k); }
}
// a small layout as the engine returns it (enough for layoutProblem and the own-tab check)
function layout(score, origin) {
  const stats = {};
  ["avg_travel", "corner_travel_max", "corner_travel_avg", "unreachable_pairs", "lifts", "vents", "vents_unlinked", "armor_tiles",
    "armor_touching_no_room", "combat_rooms_without_armor", "priority_rooms_without_armor", "sweet_spot_shortfall", "sweet_spot_excess",
    "unused_open_tiles", "priority_spread"].forEach((k, i) => { stats[k] = i; });
  stats.lift_usage = { 4: 12 };
  return {
    score, final_score: score + 1, width: 8, height: 3, grid: ["........", "........", "........"],
    rooms: [{ name: "Small Reactor #1", label: "Small Reactor", x: 0, y: 0, w: 3, h: 2, cat: "reactor", combat: true, priority: true, armor: 4, range: [3, 6] },
      { name: "Bedroom #1", x: 4, y: 0, w: 3, h: 2, cat: "crew", combat: false }],
    bonus: [], lifts: [[3, 0, 2]], vents: [[7, 1]], armor: [[0, 2], [1, 2]], resource_tiles: [], stats,
    state: { pos: [[0, 0], [4, 0]], lifts: [[3, 0, 2]], vents: [[7, 1]] },
    origin, edits: 2, sig: "abc.12", scoreSig: "def.34", undo: [],
  };
}

// ---------------------------------------------------------------- round trip
const cfgA = clone(DEFAULTS);
cfgA.hull = "xxxxxxxx\nxxxrrxxx\nxxxxxxxx";
cfgA.rooms[0].count = 2; cfgA.rooms[1].armor = "4-7"; cfgA.rooms[2].level = 9;
cfgA.settings.W_ARMOR = 8; cfgA.search.time_limit = 60; cfgA.learn_top = false; cfgA.combat_range = [1, 5];
cfgA.plan = { primary: "laser", secondary: "", level: "12", special: true };
const cfgB = clone(DEFAULTS);
const tabs = [layout(120, "Imported"), Object.assign(layout(140, "Edited"), { undo: [layout(110, "Edited")] })];
const list = [
  Projects.make({ name: "Main ship", notes: "Line one\nLine two\ttab", config: Projects.sanitizeConfig(cfgA, DEFAULTS, catIds).cfg, tabs }),
  Projects.make({ name: "Alt ship", notes: "", config: Projects.sanitizeConfig(cfgB, DEFAULTS, catIds).cfg, tabs: [] }),
];
ok(Projects.stable(list[0].config) === Projects.stable(Projects.sanitizeConfig(clone(list[0].config), DEFAULTS, catIds).cfg), "sanitizeConfig is stable on its own output");
const text = Projects.exportText(list);
const back = Projects.parseImport(text, opts({ existing: [] }));
ok(back.projects.length === 2 && !back.skipped.length && !back.droppedTabs, "export -> import keeps both projects");
back.projects.forEach((p, i) => {
  const q = list[i];
  ok(p.name === q.name && p.notes === q.notes, `project ${i}: name and notes`);
  ok(Projects.stable(p.config) === Projects.stable(q.config), `project ${i}: settings round trip`);
  ok(JSON.stringify(p.tabs) === JSON.stringify(q.tabs), `project ${i}: layout tabs round trip`);
  ok(p.id !== q.id, `project ${i}: imported project gets a new id`);
  ok(p.created === q.created && p.updated === q.updated, `project ${i}: dates kept`);
});
ok(back.projects[0].config.plan.level === "12" && back.projects[0].config.rooms[2].level === 9 && back.projects[0].config.rooms[1].armor === "4-7", "plan level, room level and sweet spot kept");
// importing again next to the originals: unique names
const again = Projects.parseImport(text, opts({ existing: list }));
ok(again.projects.map((p) => p.name).join("|") === "Main ship (2)|Alt ship (2)", "names made unique: " + again.projects.map((p) => p.name).join("|"));
ok(Projects.uniqueName([{ name: "A" }, { name: "a (2)" }], "A") === "A (3)", "uniqueName skips taken numbers, case ignored");
const d = Projects.duplicate(list, list[0]);
ok(d.name === "Main ship copy" && d.id !== list[0].id && JSON.stringify(d.tabs) === JSON.stringify(list[0].tabs), "duplicate");

// ---------------------------------------------------------------- storage
const st = new MemStorage();
Projects.save(st, list);
const loaded = Projects.load(st, opts());
ok(loaded.length === 2 && loaded.every((p, i) => p.id === list[i].id && Projects.stable(p) === Projects.stable(list[i])), "save -> load gives the same list");
st.setItem("shipOptimizerOther", "x".repeat(100)); st.setItem("otherApp", "y".repeat(1000));
const u = Projects.usage(st);
ok(u.projects === Projects.KEY.length + st.getItem(Projects.KEY).length && u.total === u.projects + "shipOptimizerOther".length + 100, "usage counts this page's keys only");
// a damaged entry is left out, the others load
const raw = JSON.parse(st.getItem(Projects.KEY));
raw.projects.splice(1, 0, { name: "broken", config: { hull: "x?x", rooms: [] } }, "junk", null);
st.setItem(Projects.KEY, JSON.stringify(raw));
ok(Projects.load(st, opts()).length === 2, "damaged stored entries left out");
st.setItem(Projects.KEY, "{not json");
ok(Projects.load(st, opts()).length === 0, "unreadable storage gives an empty list");
const small = new MemStorage(2000);
throwsLike(() => Projects.save(small, list), /storage .* is full/, "full storage");

// ---------------------------------------------------------------- untrusted input
const file = (projects, extra) => JSON.stringify(Object.assign({ app: Projects.APP, version: 1, projects }, extra || {}));
const good = { name: "P", notes: "", config: { hull: "xxx\nxrx", rooms: [{ name: "R", cat: "reactor", w: 2, h: 1, count: 1 }] }, tabs: [] };
// prototype keys
const proto = Projects.parseImport('{"app":"' + Projects.APP + '","version":1,"projects":[{"name":"P","__proto__":{"polluted":1},"config":{"hull":"xx","rooms":[],"settings":{"__proto__":{"W_ARMOR":99},"constructor":{"x":1},"W_ARMOR":7}}}]}', opts());
ok(({}).polluted === undefined && vm.runInContext("({}).polluted === undefined && ({}).W_ARMOR === undefined", ctx), "no prototype pollution");
ok(proto.projects[0].config.settings.W_ARMOR === 7 && !Object.prototype.hasOwnProperty.call(proto.projects[0].config.settings, "constructor"), "own keys kept, prototype keys dropped");
const cj = Projects.cleanJson(JSON.parse('{"a":{"__proto__":{"x":1},"constructor":{"y":2},"prototype":3,"b":[1,{"__proto__":null}]}}'));
ok(vm.runInContext("(o) => Object.getPrototypeOf(o.a) === Object.prototype && Object.getPrototypeOf(o.a.b[1]) === Object.prototype", ctx)(cj) &&
  JSON.stringify(cj) === '{"a":{"b":[1,{}]}}', "cleanJson drops __proto__, constructor and prototype keys: " + JSON.stringify(cj));
ok(JSON.stringify(Projects.cleanJson({ n: Infinity, f: () => 1, s: "t", z: null })) === '{"n":null,"s":"t","z":null}', "cleanJson keeps plain data only");
// unknown keys dropped, bad numbers back to the default
const sc = Projects.sanitizeConfig({ hull: "xx", rooms: [], evil: "<script>", settings: { W_ARMOR: "9", W_DISC: 1e9, W_TRAVEL: -3, NEW_KEY: 1 }, search: { cores: -1, seed: 4 }, use_top: "yes", priority_range: [5, 2] }, DEFAULTS, catIds);
ok(!("evil" in sc.cfg) && !("NEW_KEY" in sc.cfg.settings), "unknown keys dropped");
ok(sc.cfg.settings.W_ARMOR === DEFAULTS.settings.W_ARMOR && sc.cfg.settings.W_DISC === DEFAULTS.settings.W_DISC && sc.cfg.settings.W_TRAVEL === -3, "bad numbers fall back, negative weights allowed");
ok(sc.cfg.search.cores === DEFAULTS.search.cores && sc.cfg.search.seed === 4, "search numbers must be >= 0");
ok(sc.cfg.use_top === DEFAULTS.use_top && JSON.stringify(sc.cfg.priority_range) === JSON.stringify(DEFAULTS.priority_range), "bad flag and range fall back");
ok(["W_ARMOR", "W_DISC", "cores", "use_top", "priority_range"].every((k) => sc.problems.includes(k)), "problems listed: " + sc.problems.join(","));
// broken hulls and rooms
for (const [hull, why] of [["xx\nx", "rows of other lengths"], ["xx<b>", "other characters"], ["....", "no usable tile"], ["", "empty"], [42, "not text"], ["x".repeat(201), "too wide"]]) {
  throwsLike(() => Projects.sanitizeConfig({ hull, rooms: [] }, DEFAULTS, catIds), /hull/, "hull " + why);
}
for (const [room, why] of [[{ cat: "evil", w: 1, h: 1 }, "unknown type"], [{ cat: "laser", w: 0, h: 1 }, "zero width"], [{ cat: "laser", w: 1.5, h: 1 }, "fraction"],
  [{ cat: "laser", w: 1, h: 1, count: -1 }, "negative count"], [{ cat: "laser", w: 1, h: 1, armor: "6-2" }, "sweet spot low > high"], [{ cat: "laser", w: 1, h: 1, armor: "<i>" }, "sweet spot text"], ["room", "not an object"]]) {
  throwsLike(() => Projects.sanitizeConfig({ hull: "xx", rooms: [room] }, DEFAULTS, catIds), /room 1/, "room " + why);
}
throwsLike(() => Projects.sanitizeConfig({ hull: "xx", rooms: Array(201).fill({ cat: "laser", w: 1, h: 1 }) }, DEFAULTS, catIds), /more than 200 rooms/, "too many rooms");
const rc = Projects.sanitizeConfig({ hull: "xx", rooms: [{ name: "  Big\u0000 <b>gun</b>\n" + "x".repeat(100), cat: "laser", w: 2, h: 2, short: "<script>", onclick: "x" }] }, DEFAULTS, catIds).cfg.rooms[0];
ok(rc.name.length <= 60 && !/[\u0000\n]/.test(rc.name) && rc.name.startsWith("Big <b>gun</b>"), "room name cleaned and cut (shown as text by the page): " + JSON.stringify(rc.name.slice(0, 20)));
ok(!("short" in rc) && !("onclick" in rc) && rc.count === 1, "bad short label and unknown room keys dropped");
// file-level problems
throwsLike(() => Projects.parseImport("{not json", opts()), /not a JSON file/, "not JSON");
throwsLike(() => Projects.parseImport(JSON.stringify({ foo: 1 }), opts()), /not a projects file/, "other JSON");
throwsLike(() => Projects.parseImport(file([], { version: 2 }), opts()), /newer version/, "newer version");
throwsLike(() => Projects.parseImport(file([]), opts()), /no projects/, "empty file");
throwsLike(() => Projects.parseImport("[".repeat(100) + "]".repeat(100), opts()), /nested too deeply/, "deep nesting");
throwsLike(() => Projects.parseImport(file([Object.assign({}, good, { notes: "n".repeat(5000) })]), opts()), /too long/, "a very long text");
throwsLike(() => Projects.parseImport(" ".repeat(Projects.LIMITS.fileBytes + 1), opts()), /too big/, "file over the size cap");
throwsLike(() => Projects.parseImport(JSON.stringify(Array(700000).fill(0)), opts()), /too much data/, "too many values");
throwsLike(() => Projects.parseImport(file([{ name: "Bad", config: { hull: "x?" } }]), opts()), /"Bad": .*hull/, "only bad projects: the reason with the name");
// some good, some bad
const mixed = Projects.parseImport(file([good, { name: "Bad", config: {} }, Object.assign({}, good, { name: "\u0007Bell\u2028 name  " })]), opts());
ok(mixed.projects.length === 2 && mixed.skipped.length === 1 && /^"Bad": /.test(mixed.skipped[0]), "bad project skipped with its name: " + mixed.skipped[0]);
ok(mixed.projects[1].name === "Bell name", "control characters removed from names: " + JSON.stringify(mixed.projects[1].name));
ok(Projects.parseImport(file([Object.assign({}, good, { notes: "a\r\nb\u0000c\td" })]), opts()).projects[0].notes === "a\nbc\td", "notes keep newlines and tabs only");
ok(Projects.parseImport(file([Object.assign({}, good, { name: "" })]), opts()).projects[0].name === "Untitled project", "empty name gets a default");
// counts capped
const many = Projects.parseImport(file(Array(60).fill(good)), opts());
ok(many.projects.length === Projects.LIMITS.projects && many.skipped.length === 10 && /no room/.test(many.skipped[0]), "at most 50 projects read");
const some = Projects.parseImport(file(Array(5).fill(good)), opts({ existing: Array(48).fill({ name: "x" }) }));
ok(some.projects.length === 2 && some.skipped.length === 3, "imports only up to 50 with the stored ones");
// layout tabs: damaged ones left out, at most four, undo steps checked
const badTabs = [layout(1, "A"), { score: 1 }, Object.assign(layout(2, "B"), { grid: "x" }), Object.assign(layout(3, "C"), { state: null }), layout(4, "D"), layout(5, "E"), layout(6, "F"), layout(7, "G"),
  Object.assign(layout(8, "H"), { origin: "<b>" + "o".repeat(50), edits: -5, undo: [layout(1, "H"), { bad: 1 }] })];
const tt = Projects.parseImport(file([Object.assign({}, good, { tabs: badTabs })]), opts()).projects[0];
ok(tt.tabs.length === 4 && tt.tabs.map((l) => l.score).join(",") === "5,6,7,8", "damaged tabs left out, last four kept: " + tt.tabs.map((l) => l.score));
const h = tt.tabs[3];
ok(h.origin.length <= 30 && h.edits === 0 && h.undo.length === 1, "tab origin cut, bad edit count reset, damaged undo step left out");
ok(Projects.parseImport(file([Object.assign({}, good, { tabs: badTabs })]), opts()).droppedTabs === badTabs.length - 4, "dropped tabs counted");
// project size cap
const fat = layout(9, "Fat");
fat.undo = Array(5).fill(0).map(() => Object.assign(layout(1, "Fat"), { grid: Array(3).fill("x".repeat(8)), pad: Array(40).fill("z".repeat(3900)) }));
const slim = Projects.make({ name: "Fat", config: list[1].config, tabs: [fat, fat, fat, fat] });
ok(slim.tabs.every((l) => !l.undo.length) && Projects.sizeOf(slim) <= Projects.LIMITS.projectChars, "too big with undo steps: kept without them");
const huge = Object.assign(layout(9, "Huge"), { pad: Array(120).fill("z".repeat(3900)) });
throwsLike(() => Projects.make({ name: "Huge", config: list[1].config, tabs: [huge, huge, huge, huge] }), /too big/, "project over the size cap");
// a settings file (Advanced > Save all settings to a file) imports as one project named after the file
const sf = Projects.parseImport(JSON.stringify(Object.assign({ app: "ship-layout-optimizer" }, cfgA)), opts({ fileName: "federation-optimizer-settings.json" }));
ok(sf.projects.length === 1 && sf.projects[0].name === "federation-optimizer-settings" && sf.projects[0].config.settings.W_ARMOR === 8, "settings file imports as a project");
throwsLike(() => Projects.parseImport(JSON.stringify(Object.assign({ app: "other" }, cfgA)), opts()), /not a file saved from this page/, "settings file of another app");

// ---------------------------------------------------------------- presets
const keys = WEIGHT_GROUPS.flatMap(([, f]) => f.map(([k]) => k)).concat(["MIN_LIFTS", "MAX_LIFTS"]);
ok(new Set(Presets.LIST.map((p) => p.id)).size === Presets.LIST.length, "preset ids unique");
for (const p of Presets.LIST) {
  ok(Object.keys(p.set).every((k) => keys.includes(k) && k in DEFAULTS.settings), `${p.id}: sets only known weights`);
  ok(Object.keys(p.flags || {}).every((k) => typeof DEFAULTS[k] === "boolean"), `${p.id}: flags are page flags`);
  ok(p.text && p.text.length < 200 && p.name.length <= 24, `${p.id}: short name and explanation`);
  const c = clone(DEFAULTS);
  c.settings.W_GAP = 99; c.settings.ARMOR_COUNT = 61;               // another preset's or the user's change, and the room list's armor
  Presets.apply(c, p, DEFAULTS, keys);
  ok(Presets.match(c, DEFAULTS, keys) === p.id, `${p.id}: match after apply`);
  ok(c.settings.ARMOR_COUNT === 61, `${p.id}: armor tile count kept`);
  const df = Presets.diff(c, DEFAULTS, { settings: {}, search: {} }).map((x) => x.key).sort();
  const want = Object.keys(p.set).filter((k) => p.set[k] !== DEFAULTS.settings[k]).concat(["ARMOR_COUNT"], Object.keys(p.flags || {}).filter((k) => p.flags[k] !== DEFAULTS[k])).sort();
  ok(JSON.stringify(df) === JSON.stringify(want), `${p.id}: diff lists ${df.join(",")} (want ${want.join(",")})`);
}
ok(Presets.match(clone(DEFAULTS), DEFAULTS, keys) === "top", "defaults = Like the top 100");
const conn = Presets.LIST.find((p) => p.id === "connected");
ok(Object.entries(STYLES.original).every(([k, v]) => conn.set[k] === v), "Every room connected = the original style");
const c2 = clone(DEFAULTS); c2.settings.W_ARMOR = 6.5;
ok(Presets.match(c2, DEFAULTS, keys) === null, "own weights match no preset");
const c3 = clone(DEFAULTS); c3.search.time_limit = 60; c3.priority_range = [4, 7]; c3.walk_noncombat = false;
const d3 = Presets.diff(c3, DEFAULTS, { settings: {}, search: { time_limit: "Time" } });
ok(d3.length === 3 && d3.find((x) => x.key === "time_limit").label === "Time" && d3.find((x) => x.key === "priority_range").group === "range" && d3.find((x) => x.key === "walk_noncombat").group === "flag", "diff covers search, ranges and flags");

console.log(`${checks - fails}/${checks} checks passed`);
process.exit(fails ? 1 : 0);
