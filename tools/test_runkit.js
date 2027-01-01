#!/usr/bin/env node
// Checks js/runkit.js (the optimizer page's run experience, pure parts):
//   * RunAdvisor gives back the measured numbers (20 s: 7 of 8 hulls still gain, 60 s: 4 of 8, 180 s: 1 of 8 on a
//     top-size hull with 2+ cores), is monotone in run length, scales with hull size and core count, suggests a
//     length from its list that meets its target, and words its advice and verdicts plainly;
//   * RunQueue: add / reorder / remove / retry rules, storage round trip, damaged storage read strictly, a reload
//     puts the run in flight back to waiting and pauses the queue, a full storage drops the stored layouts first,
//     expand() makes every preset x seed run with the right settings, parseSeeds() reads "1, 2, 5-7";
//   * RunSummary: term changes (biggest first, "other" left out), time split over rounds and cores, clean-up
//     state, comparison with the top-100 measures (and data/top_ships.json has the measures it shows);
//   * RunTitle texts.
//     node tools/test_runkit.js
"use strict";
const fs = require("fs"), path = require("path");
const ROOT = path.join(__dirname, "..");
const { RunAdvisor, RunQueue, RunSummary, RunTitle } = require(path.join(ROOT, "js", "runkit.js"));
const ShipMeasures = require(path.join(ROOT, "js", "shipmeasures.js"));

let fails = 0, checks = 0;
const ok = (c, msg) => { checks++; if (!c) { fails++; console.log("FAIL", msg); } };
const near = (a, b, eps) => Math.abs(a - b) <= (eps || 1e-9);
const clone = (o) => JSON.parse(JSON.stringify(o));

// ---------------------------------------------------------------- RunAdvisor
const A = RunAdvisor;
const T = 415;
ok(near(A.leftoverShare(20, T, 4), 7 / 8), `20 s: ${A.leftoverShare(20, T, 4)}`);
ok(near(A.leftoverShare(60, T, 4), 4 / 8), `60 s: ${A.leftoverShare(60, T, 4)}`);
ok(near(A.leftoverShare(180, T, 4), 1 / 8), `180 s: ${A.leftoverShare(180, T, 4)}`);
ok(A.leftoverShare(0, T, 4) === null, "until Stop: no share");
let prev = 2;
for (let s = 5; s <= 3600; s += 5) { const v = A.leftoverShare(s, T, 2); ok(v <= prev + 1e-12 && v >= 0.02 && v <= 1, `share not monotone / in range at ${s}s: ${v}`); prev = v; }
ok(A.leftoverShare(3600, T, 2) === 0.02 && A.leftoverShare(5, T, 2) === 1, "share clamps at 2% and 100%");
ok(A.leftoverShare(60, 150, 2) < A.leftoverShare(60, T, 2), "a small hull needs less time");
ok(A.leftoverShare(60, T, 1) > A.leftoverShare(60, T, 2), "one core needs more time");
ok(A.leftoverShare(60, T, 8) === A.leftoverShare(60, T, 2), "more cores than 2 do not speed the clean-up");
const sg = A.suggest(T, 4);
ok(A.CHOICES.includes(sg.seconds) && A.CHOICES.includes(sg.thorough), "suggested lengths come from the list");
ok(sg.seconds === 120 && sg.thorough === 300, `top-size hull: ${sg.seconds} / ${sg.thorough}`);
ok(A.leftoverShare(sg.seconds, T, 4) <= 0.3 && A.leftoverShare(A.CHOICES[A.CHOICES.indexOf(sg.seconds) - 1], T, 4) > 0.3, "suggestion is the shortest that meets the target");
ok(sg.cleanup[0] === 20 || Math.abs(sg.cleanup[0] - 20) <= 1, `clean-up range ${sg.cleanup}`);
ok(A.suggest(120, 4).seconds < sg.seconds, "small hull: shorter suggestion");
ok(A.suggest(T, 1).seconds > sg.seconds, "one core: longer suggestion");
ok(A.suggest(5000, 1).seconds >= A.suggest(T, 1).seconds && A.suggest(5000, 1).thorough >= A.suggest(T, 1).thorough, "huge hull: at least as long");
ok(A.tilesOf(["x.r", "..x"]) === 3 && A.tilesOf([]) === 0, "tilesOf");
let adv = A.advice(T, 4, 20);
ok(adv.short && /short/.test(adv.text) && /130 points/.test(adv.text) && /2 min/.test(adv.text), "short run advice: " + adv.text);
adv = A.advice(T, 4, 300);
ok(!adv.short && /enough/.test(adv.text), "long run advice: " + adv.text);
adv = A.advice(T, 1, 0);
ok(/Stop/.test(adv.text) && /1 core/.test(adv.text), "until-stop advice: " + adv.text);
ok(A.fmtSec(90) === "1 min 30 s" && A.fmtSec(45) === "45 s" && A.fmtSec(120) === "2 min", "fmtSec");
let v = A.verdict({ finished: true, proven: true });
ok(v.ok && /finished/.test(v.text) && /no single/.test(v.text), "proven verdict");
v = A.verdict({ finished: false, stopped: false, secs: 20, tiles: T, cores: 4 });
ok(!v.ok && /did not finish/.test(v.text) && /130/.test(v.text) && /Polish now/.test(v.text) && /2 min/.test(v.text), "unfinished verdict: " + v.text);
v = A.verdict({ finished: false, stopped: true, secs: 400, tiles: T, cores: 4 });
ok(!v.ok && /stopped/.test(v.text) && !/Next time/.test(v.text), "stopped long run verdict: " + v.text);
ok(A.shouldAutoPolish({ finished: false, secs: 30, tiles: T, cores: 4 }), "auto polish after a short unfinished run");
ok(!A.shouldAutoPolish({ finished: true, secs: 30, tiles: T, cores: 4 }), "no auto polish when finished");
ok(!A.shouldAutoPolish({ finished: false, secs: 600, tiles: T, cores: 4 }), "no auto polish after a long run");
ok(!A.shouldAutoPolish({ finished: false, stopped: true, secs: 30, tiles: T, cores: 4 }), "no auto polish after Stop");
ok(!A.shouldAutoPolish({ finished: false, cleanupOnly: true, secs: 30, tiles: T, cores: 4 }), "no auto polish after a clean-up");

// ---------------------------------------------------------------- RunQueue
const Q = RunQueue;
class Store { constructor() { this.m = new Map(); this.limit = Infinity; } getItem(k) { return this.m.has(k) ? this.m.get(k) : null; } setItem(k, v) { if (v.length > this.limit) throw new Error("QuotaExceededError"); this.m.set(k, String(v)); } }
const cfg = (hull, seed) => ({ hull, rooms: [{ name: "Reactor", cat: "reactor", w: 3, h: 2, count: 1 }], settings: { W_ARMOR: 5 }, search: { seed: seed || 1, time_limit: 300 } });
let q = Q.empty();
const a = Q.add(q, { label: "A", cfg: cfg("xxx"), seconds: 60 });
const b = Q.add(q, { label: "B", cfg: cfg("xxx\nxxx"), seconds: 2 });
const c = Q.add(q, { label: "C", cfg: cfg("xx"), seconds: 1e9 });
ok(a.id !== b.id && b.id !== c.id, "ids differ");
ok(b.seconds === Q.MIN_SECONDS && c.seconds === 4 * 3600, `seconds clamped: ${b.seconds} ${c.seconds}`);
ok(Q.next(q) === a && Q.waiting(q) === 3, "next is the first waiting");
ok(Q.move(q, c.id, -1) && q.items.map((x) => x.label).join("") === "ACB", "move up");
ok(!Q.move(q, a.id, -1), "the first cannot move up");
ok(!Q.move(q, b.id, 1), "the last cannot move down");
Q.setStatus(q, a.id, "running");
ok(!Q.move(q, c.id, -1), "nothing moves above the running run");
ok(!Q.move(q, a.id, 1), "the running run does not move");
ok(!Q.remove(q, a.id), "the running run cannot be removed");
ok(Q.next(q) === c, "next skips the running run");
Q.setStatus(q, a.id, "done", { result: { score: 10, layout: { big: "x".repeat(5000) } } });
ok(Q.retry(q, a.id) && a.status === "waiting", "retry a done run");
Q.setStatus(q, a.id, "failed", { error: "bad" });
ok(Q.totalSeconds(q) === c.seconds + b.seconds, "total seconds of the runs left");
// storage round trip
const st = new Store();
ok(Q.save(st, q) === "", "saved");
let q2 = Q.load(st);
ok(JSON.stringify(q2.items.map((x) => [x.id, x.label, x.status, x.seconds])) === JSON.stringify(q.items.map((x) => [x.id, x.label, x.status, x.seconds])), "round trip");
ok(q2.seq === q.seq, "sequence kept");
const d = Q.add(q2, { label: "D", cfg: cfg("x"), seconds: 30 });
ok(!q2.items.slice(0, -1).some((x) => x.id === d.id), "a new id after a reload");
// a reload while running: the in-flight run waits again, the queue pauses
q.running = true; q.userCfg = cfg("user");
Q.setStatus(q, c.id, "running");
Q.save(st, q);
const rec = Q.recover(Q.load(st));
ok(rec.resumed === 1 && rec.paused && !rec.q.running, "recover: run put back, queue paused");
ok(Q.find(rec.q, c.id).status === "waiting" && rec.q.userCfg.hull === "user", "recover: status and user settings");
ok(!Q.recover(Q.empty()).paused, "an empty queue is not paused");
// damaged storage
st.setItem(Q.KEY, "{not json");
ok(Q.load(st).items.length === 0, "broken JSON -> empty queue");
st.setItem(Q.KEY, JSON.stringify({ v: 1, items: [null, { cfg: { hull: 5 } }, { id: 3, label: "ok", cfg: cfg("x"), status: "weird", seconds: "x" }, { id: 3, label: "dup", cfg: cfg("x") }], running: 1 }));
q2 = Q.load(st);
ok(q2.items.length === 2 && q2.items[0].status === "waiting" && q2.items[0].seconds === 60, "bad items dropped, bad fields back to defaults");
ok(q2.items[0].id !== q2.items[1].id, "duplicate ids renumbered");
ok(Q.load(null).items.length === 0 && /blocks storage/.test(Q.save(null, q2)), "no storage");
st.setItem(Q.KEY, JSON.stringify({ v: 2, items: [] }));
ok(Q.load(st).items.length === 0, "other version -> empty");
// a full storage: the layouts go first
const big = Q.empty();
Q.setStatus(big, Q.add(big, { label: "X", cfg: cfg("x"), seconds: 60 }).id, "done", { result: { score: 1, layout: { grid: "x".repeat(20000) } } });
const small = new Store(); small.limit = 5000;
ok(/layouts/.test(Q.save(small, big)) && Q.load(small).items[0].result.layout === null && Q.load(small).items[0].result.score === 1, "full storage drops layouts");
small.limit = 10;
ok(/not kept/.test(Q.save(small, big)), "storage too full for anything");
// at most MAX runs
const many = Q.empty();
for (let i = 0; i < Q.MAX + 3; i++) Q.add(many, { label: "r" + i, cfg: cfg("x"), seconds: 10 });
ok(many.items.length === Q.MAX && Q.add(many, { cfg: cfg("x") }) === null, "queue capped");
ok(Q.clearFinished(q) >= 1 && q.items.every((x) => x.status === "waiting" || x.status === "running"), "clear finished");
// expand: presets x seeds
const base = cfg("xxx", 7);
const P = [null, { name: "Max armor", apply: (c2) => { c2.settings.W_ARMOR = 8; } }];
const ex = Q.expand(base, { seconds: 90, seeds: [1, 2], presets: P, hullName: "Hydra" });
ok(ex.length === 4, "2 presets x 2 seeds");
ok(ex.every((e) => e.cfg.search.time_limit === 90 && e.seconds === 90), "time limit set");
ok(ex[0].cfg.search.seed === 1 && ex[1].cfg.search.seed === 2 && ex[2].cfg.settings.W_ARMOR === 8 && ex[0].cfg.settings.W_ARMOR === 5, "seeds and presets applied");
ok(base.settings.W_ARMOR === 5 && base.search.seed === 7 && base.search.time_limit === 300, "base untouched");
ok(ex[3].label === "Hydra · Max armor · seed 2 · 1 min 30 s", "label: " + ex[3].label);
const one = Q.expand(base, { seconds: 60, seeds: [], presets: [] , hullName: "H" });
ok(one.length === 1 && one[0].cfg.search.seed === 7 && one[0].label === "H · 1 min", "no seeds, no presets: one run as set");
ok(JSON.stringify(Q.parseSeeds("1, 2 5-7").seeds) === "[1,2,5,6,7]", "parse seeds");
ok(Q.parseSeeds("").seeds.length === 0, "empty seeds");
ok(/not a seed/.test(Q.parseSeeds("1, x").error) && /range/.test(Q.parseSeeds("7-3").error) && /12/.test(Q.parseSeeds("1-20").error) && Q.parseSeeds("0").error, "bad seeds");
ok(JSON.stringify(Q.parseSeeds("3,3,3").seeds) === "[3]", "duplicate seeds once");

// ---------------------------------------------------------------- RunSummary
const S = RunSummary;
const tc = S.termChanges([["armor", 100], ["walking", -50], ["gaps", -10], ["other", 0.2], ["lifts", -5]], [["armor", 160], ["walking", -70], ["gaps", -10], ["other", 9], ["vents", 3], ["lifts", -4.99]]);
ok(tc.length === 3 && tc[0].term === "armor" && near(tc[0].delta, 60) && tc[1].term === "walking" && tc[2].term === "vents", "term changes: " + JSON.stringify(tc));
ok(!tc.some((x) => x.term === "other" || x.term === "gaps"), "other and unchanged terms left out");
ok(S.termChanges(null, null).length === 0, "no terms");
const reps = [
  { round: 1, reason: "time limit reached", cleanup: { seconds: 10, finished: false, proven: false, score: 90 } },
  { round: 1, reason: "time limit reached", cleanup: { seconds: 12, finished: false, proven: false, score: 95 } },
  { round: 2, reason: "clean-up only", cleanup: { seconds: 40, finished: true, proven: true, score: 100 } },
  { round: 2, reason: "time limit reached", cleanup: { seconds: 8, finished: true, proven: false, score: 99 } },
];
const ts = S.timeSplit(reps, 100, false);
ok(ts.cleanup === 20 && ts.search === 80 && ts.polishCore === 1, "time split: " + JSON.stringify(ts));
ok(S.timeSplit(reps, 15, false).cleanup === 15, "clean-up never more than the run");
ok(JSON.stringify(S.timeSplit([], 30, true)) === JSON.stringify({ total: 30, search: 0, cleanup: 30, polishCore: 0 }), "clean-up only run");
ok(S.cleanupState(reps, 100).finished && S.cleanupState(reps, 100).proven, "best cleaned by the polish core");
ok(!S.cleanupState(reps, 95).finished && S.cleanupState(reps, 95).reported, "best from an unfinished clean-up");
ok(S.cleanupState(reps, 99).finished && !S.cleanupState(reps, 99).proven, "finished, not proven");
ok(!S.cleanupState([], 1).reported && !S.cleanupState([{ round: 1 }], 1).reported, "no report");
// top-100 comparison, with the real data file's measures
const tops = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "top_ships.json"), "utf8"));
S.COMPARE.forEach((k) => ok(tops.measures.some((m) => m[0] === k), `data/top_ships.json has measure ${k}`));
const lays = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "top_layouts.json"), "utf8")).layouts;
const ships = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "ships.json"), "utf8")).ships;
const l0 = lays.find((l) => ships.some((s) => s.id === l.ship_id));
const rows = ships.find((s) => s.id === l0.ship_id).hull;
const same = lays.filter((l) => l.ship_id === l0.ship_id).map((l) => tops.ships[String(l.rank)]).filter(Boolean);
ok(same.length >= 1, "top ships on the first hull");
// the rank-1 layout itself, as the page's layout JSON would give it: its measures equal its own row
const Top = (() => {
  const vm = require("vm"), ctx = { console };
  vm.createContext(ctx);
  for (const f of ["js/categories.js", "js/gamerooms.js", "js/top.js"]) vm.runInContext(fs.readFileSync(path.join(ROOT, f), "utf8"), ctx, { filename: f });
  return vm.runInContext("Top100", ctx);
})();
const p = Top.parse(l0);
const pageLayout = { rooms: p.rooms.map((r) => ({ x: r[0], y: r[1], w: r[2], h: r[3], cat: r[4], name: r[6] || r[5] })), armor: p.armor, lifts: p.lifts, vents: p.vents, bonus: [] };
const mine = ShipMeasures.measure(S.measureLayout(pageLayout), rows);
const cmp = S.compareTop(mine, tops.measures, same);
ok(cmp.length === S.COMPARE.length, "every measure compared: " + cmp.map((x) => x.key));
cmp.forEach((x) => ok(x.lo <= x.median && x.median <= x.hi && x.n === same.length, `range of ${x.key}`));
const own = tops.ships[String(l0.rank)];
cmp.forEach((x) => { const i = tops.measures.findIndex((m) => m[0] === x.key); ok(own[i] == null || near(x.v, own[i], 0.02), `${x.key}: measured ${x.v}, data ${own[i]}`); });
ok(S.compareTop({}, tops.measures, same).length === 0, "nothing measured, nothing compared");
ok(S.fmtMeasure("%", 0.456) === "46%" && S.fmtMeasure("n", 3) === "3" && S.fmtMeasure("n", 3.5) === "3.5", "fmtMeasure");

// ---------------------------------------------------------------- RunTitle
ok(RunTitle.progress(0.424, "Ship Layout Optimizer") === "42% · Ship Layout Optimizer", "progress title");
ok(RunTitle.progress(2, "X") === "100% · X", "progress title capped");
ok(RunTitle.done(12345.6, "X") === "Done · 12,346 · X" && RunTitle.done(null, "X") === "Done · X", "done title");
ok(RunTitle.done(10, "X", 2) === "Run done (2 queued) · 10 · X", "queue title");

console.log(fails ? `${fails} of ${checks} checks FAILED` : `OK (${checks} checks)`);
process.exit(fails ? 1 : 0);
