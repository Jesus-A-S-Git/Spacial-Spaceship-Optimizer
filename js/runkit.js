"use strict";
// Optimizer page, run experience: the pure parts (no page, no storage of its own; tools/test_runkit.js checks them).
// js/runkitui.js is the page part (run advisor, run summary, done notice, batch queue).
//
//   RunAdvisor   how long a run should be for a hull, and what a finished run left undone
//   RunQueue     a queue of runs kept in localStorage (add, reorder, remove, resume after a reload)
//   RunSummary   score-term changes, time split, clean-up verdict, comparison with the top-100 layouts
//   RunTitle     tab-title texts ("42% · Ship Layout Optimizer")
//
// The numbers behind RunAdvisor (measured on the page's timed runs, 8 top-100 hulls of 404-438 tiles, 2+ cores):
//   after a 20 s run an extra clean-up still gained on 7 of 8 hulls (on average 130 points), after 60 s on 4 of 8,
//   after 180 s on 1 of 8; a full clean-up of a search result takes 20-85 CPU seconds.
const RunAdvisor = (() => {
  // [run seconds, share of hulls whose best layout still gains from more clean-up]
  const CURVE = [[20, 7 / 8], [60, 4 / 8], [180, 1 / 8]];
  const AVG_GAIN_20 = 130;            // average gain of that extra clean-up after a 20 s run (points)
  const CLEANUP_CPU = [20, 85];       // CPU seconds of a full clean-up on those hulls
  const REF_TILES = 415;              // their typical size (usable tiles)
  const CHOICES = [30, 60, 120, 180, 300, 600, 900];
  const TARGET = 0.3;                 // suggest the shortest run after which at most this share still gains
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const tilesOf = (rows) => (rows || []).join("").replace(/[^xr]/g, "").length;
  // a smaller hull has fewer rooms and spots to try: its clean-up takes less than linearly less time
  const hullFactor = (tiles) => clamp(Math.pow(Math.max(1, tiles) / REF_TILES, 1.5), 0.15, 1.4);
  // with one core there is no core that cleans up the best layout from round 2 on, and the search is slower
  const coreFactor = (cores) => (cores <= 1 ? 1.5 : 1);
  // share of hulls still gaining after a run of `sec` seconds, log-linear between the measured points and
  // continued with the same slope beyond them (at least 2%, at most 100%)
  function leftoverShare(sec, tiles, cores) {
    if (!(sec > 0)) return null;
    const t = sec / (hullFactor(tiles == null ? REF_TILES : tiles) * coreFactor(cores || 2));
    const lg = Math.log;
    let i = 0;
    if (t > CURVE[1][0]) i = 1;
    const [[x0, y0], [x1, y1]] = [CURVE[i], CURVE[i + 1]];
    const y = y0 + ((y1 - y0) * (lg(t) - lg(x0))) / (lg(x1) - lg(x0));
    return clamp(y, 0.02, 1);
  }
  function suggest(tiles, cores) {
    const pick = (target) => CHOICES.find((s) => leftoverShare(s, tiles, cores) <= target) || CHOICES[CHOICES.length - 1];
    const f = hullFactor(tiles) * coreFactor(cores);
    return {
      seconds: pick(TARGET), thorough: pick(0.1), share: leftoverShare(pick(TARGET), tiles, cores),
      cleanup: CLEANUP_CPU.map((v) => Math.max(3, Math.round(v * hullFactor(tiles)))), factor: f,
    };
  }
  const fmtSec = (s) => (s < 60 ? `${s} s` : s % 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${s / 60} min`);
  const inN = (share) => { const n = Math.round(share * 8); return n <= 0 ? "almost no runs" : n >= 8 ? "nearly all runs" : `about ${n} in 8 runs`; };
  // the advice shown before a run: {text, seconds, thorough, share}
  function advice(tiles, cores, chosen) {
    const s = suggest(tiles, cores);
    const coreText = cores <= 1 ? "1 core" : `${cores} cores`;
    const lines = [`For this hull (${tiles} tiles) on ${coreText}: about ${fmtSec(s.seconds)} lets the final clean-up finish on most hulls` +
      ` (${fmtSec(s.thorough)} on nearly all). A full clean-up takes about ${s.cleanup[0]}-${s.cleanup[1]} CPU seconds here.`];
    if (chosen > 0) {
      const sh = leftoverShare(chosen, tiles, cores);
      lines.push(chosen < s.seconds ? `Your ${fmtSec(chosen)} is short: ${inN(sh)} this long end with the clean-up unfinished.` +
        (chosen <= 40 ? ` After 20 s runs more clean-up gained ${AVG_GAIN_20} points on average.` : "") + " Press Polish now after the run to pick up most of that."
        : `Your ${fmtSec(chosen)} is enough for most hulls (${inN(sh)} this long still leave some clean-up).`);
    } else lines.push("Your search runs until you press Stop: give it at least " + fmtSec(s.seconds) + ".");
    return Object.assign(s, { text: lines.join(" "), short: chosen > 0 && chosen < s.seconds });
  }
  // after a run. info: {finished (clean-up passes ended by themselves), proven, stopped, cleanupOnly, secs, tiles, cores}
  function verdict(info) {
    if (info.finished) {
      return { ok: true, text: info.proven ? "The clean-up finished: no single small edit improves the best layout any more." :
        "The clean-up finished: its last pass gained (almost) nothing." };
    }
    const why = info.stopped ? "The run was stopped before the clean-up finished." :
      info.noReport ? "This run did not report its clean-up." : "The clean-up did not finish: the time ran out first.";
    const s = suggest(info.tiles, info.cores);
    const more = info.secs && info.secs < 40 ? ` After runs this short, more clean-up gained ${AVG_GAIN_20} points on average.` : "";
    return { ok: false, text: `${why}${more} Polish now tries every single edit of the Best layout; Clean up more runs the whole clean-up for a minute.` +
      (info.cleanupOnly || !info.secs || info.secs >= s.seconds ? "" : ` Next time, about ${fmtSec(s.seconds)} lets it finish.`) };
  }
  // the setting "Polish the best layout after short runs": polish when the clean-up did not finish and the run was short
  const shouldAutoPolish = (info) => !info.finished && !info.stopped && !info.cleanupOnly && info.secs > 0 && info.secs < suggest(info.tiles, info.cores).seconds;
  return { CURVE, AVG_GAIN_20, CLEANUP_CPU, CHOICES, tilesOf, hullFactor, coreFactor, leftoverShare, suggest, advice, verdict, shouldAutoPolish, fmtSec };
})();

// ---------------------------------------------------------------- batch queue (stored as one JSON value)
// {v: 1, items: [{id, label, cfg, seconds, status, result, error}], running, userCfg}
//   status: "waiting" | "running" | "done" | "stopped" | "failed"
//   cfg: the page's whole settings (hull, rooms, weights, search) for the run; seconds: its time limit
//   result: {score, secs, t, finished, hullName, sig, scoreSig, layout}   (layout: the run's best, for Open)
//   running: the queue was running when stored; userCfg: the user's own settings, put back when the queue ends
const RunQueue = (() => {
  const KEY = "shipOptimizerQueue.v1";
  const MAX = 24, MIN_SECONDS = 5, MAX_SECONDS = 4 * 3600;
  const STATUSES = ["waiting", "running", "done", "stopped", "failed"];
  const empty = () => ({ v: 1, items: [], running: false, userCfg: null, seq: 0 });
  const isObj = (o) => o && typeof o === "object" && !Array.isArray(o);
  function clean(q) {
    if (!isObj(q) || q.v !== 1 || !Array.isArray(q.items)) return empty();
    const out = empty();
    out.running = !!q.running;
    out.userResume = !!q.userResume;
    out.userCfg = isObj(q.userCfg) ? q.userCfg : null;
    out.seq = Number.isFinite(q.seq) ? q.seq : 0;
    const ids = new Set();
    q.items.forEach((it) => {
      if (!isObj(it) || !isObj(it.cfg) || typeof it.cfg.hull !== "string" || !Array.isArray(it.cfg.rooms)) return;
      const id = Number.isFinite(it.id) && !ids.has(it.id) ? it.id : ++out.seq;
      ids.add(id);
      out.seq = Math.max(out.seq, id);
      out.items.push({
        id, label: String(it.label || "Run").slice(0, 120), cfg: it.cfg,
        seconds: Math.round(Math.min(MAX_SECONDS, Math.max(MIN_SECONDS, +it.seconds || 60))),
        status: STATUSES.includes(it.status) ? it.status : "waiting",
        result: isObj(it.result) && Number.isFinite(it.result.score) ? it.result : null, error: it.error ? String(it.error).slice(0, 300) : "",
      });
    });
    out.items = out.items.slice(0, MAX);
    return out;
  }
  function load(store) {
    if (!store) return empty();
    try { return clean(JSON.parse(store.getItem(KEY) || "null")); } catch (e) { return empty(); }
  }
  // returns "" or a plain message (storage full or blocked); a full storage drops the stored layouts first
  function save(store, q) {
    if (!store) return "This browser blocks storage: the queue is not kept after a reload.";
    try { store.setItem(KEY, JSON.stringify(q)); return ""; } catch (e) {
      try {
        const slim = Object.assign({}, q, { items: q.items.map((it) => (it.result ? Object.assign({}, it, { result: Object.assign({}, it.result, { layout: null }) }) : it)) });
        store.setItem(KEY, JSON.stringify(slim));
        return "The browser storage is full: the queue is kept, but not the finished runs' layouts (they are still in Search history).";
      } catch (e2) { return "The browser storage is full: the queue is not kept after a reload."; }
    }
  }
  // after a reload: the run that was in flight is lost (it ran in the old page), so it waits again; a queue that was
  // running is paused (the user resumes it). Returns {q, resumed: number of runs put back, paused}
  function recover(q) {
    let resumed = 0;
    q.items.forEach((it) => { if (it.status === "running") { it.status = "waiting"; resumed++; } });
    const paused = q.running && q.items.some((it) => it.status === "waiting");
    q.running = false;
    return { q, resumed, paused };
  }
  function add(q, item) {
    if (q.items.length >= MAX) return null;
    const it = { id: ++q.seq, label: String(item.label || "Run").slice(0, 120), cfg: JSON.parse(JSON.stringify(item.cfg)),
      seconds: Math.round(Math.min(MAX_SECONDS, Math.max(MIN_SECONDS, +item.seconds || 60))), status: "waiting", result: null, error: "" };
    q.items.push(it);
    return it;
  }
  const find = (q, id) => q.items.find((it) => it.id === id) || null;
  function remove(q, id) {
    const k = q.items.findIndex((it) => it.id === id);
    if (k < 0 || q.items[k].status === "running") return false;
    q.items.splice(k, 1);
    return true;
  }
  // move a run up (-1) or down (+1); only waiting runs move, and never above the one that is running
  function move(q, id, dir) {
    const k = q.items.findIndex((it) => it.id === id), j = k + dir;
    if (k < 0 || j < 0 || j >= q.items.length || q.items[k].status !== "waiting" || q.items[j].status === "running") return false;
    [q.items[k], q.items[j]] = [q.items[j], q.items[k]];
    return true;
  }
  const next = (q) => q.items.find((it) => it.status === "waiting") || null;
  const waiting = (q) => q.items.filter((it) => it.status === "waiting").length;
  function setStatus(q, id, status, extra) {
    const it = find(q, id);
    if (!it) return null;
    it.status = status;
    if (extra) Object.assign(it, extra);
    return it;
  }
  const retry = (q, id) => { const it = find(q, id); if (!it || !["stopped", "failed", "done"].includes(it.status)) return false; it.status = "waiting"; it.error = ""; return true; };
  const clearFinished = (q) => { const n = q.items.length; q.items = q.items.filter((it) => it.status === "waiting" || it.status === "running"); return n - q.items.length; };
  // several runs from one setup: every preset x every seed. presets: [{id, name, apply(cfg)}] (null = as set now)
  function expand(base, opts) {
    const seeds = (opts.seeds && opts.seeds.length ? opts.seeds : [null]);
    const presets = opts.presets && opts.presets.length ? opts.presets : [null];
    const out = [];
    presets.forEach((p) => seeds.forEach((s) => {
      const cfg = JSON.parse(JSON.stringify(base));
      if (p && p.apply) p.apply(cfg);
      if (s != null) cfg.search = Object.assign({}, cfg.search, { seed: s });
      cfg.search = Object.assign({}, cfg.search, { time_limit: opts.seconds });
      out.push({ cfg, seconds: opts.seconds, label: [opts.hullName || "Hull", p ? p.name : null, s != null ? `seed ${s}` : null, RunAdvisor.fmtSec(opts.seconds)].filter(Boolean).join(" · ") });
    }));
    return out;
  }
  // "1, 2, 5-7" -> [1, 2, 5, 6, 7] (whole numbers 1-99999, at most 12; "" -> [])
  function parseSeeds(text) {
    const out = [];
    for (const part of String(text || "").split(/[\s,;]+/).filter(Boolean)) {
      const m = /^(\d{1,5})(?:-(\d{1,5}))?$/.exec(part);
      if (!m) return { error: `"${part}" is not a seed (use whole numbers, e.g. 1, 2, 5-7).` };
      const a = +m[1], b = m[2] ? +m[2] : a;
      if (!a || b < a) return { error: `"${part}" is not a seed range.` };
      for (let s = a; s <= b; s++) { if (!out.includes(s)) out.push(s); if (out.length > 12) return { error: "At most 12 seeds at a time." }; }
    }
    return { seeds: out };
  }
  const totalSeconds = (q) => q.items.filter((it) => it.status === "waiting" || it.status === "running").reduce((a, it) => a + it.seconds, 0);
  return { KEY, MAX, MIN_SECONDS, empty, clean, load, save, recover, add, find, remove, move, next, waiting, setStatus, retry, clearFinished, expand, parseSeeds, totalSeconds };
})();

// ---------------------------------------------------------------- run summary
const RunSummary = (() => {
  // the biggest score-term changes from a to b ([[term, points]] each, from the tool worker's layout details)
  function termChanges(a, b, n) {
    const ma = new Map(a || []), mb = new Map(b || []);
    const keys = [...new Set([...ma.keys(), ...mb.keys()])].filter((k) => k !== "other");
    return keys.map((k) => ({ term: k, from: ma.get(k) || 0, to: mb.get(k) || 0, delta: (mb.get(k) || 0) - (ma.get(k) || 0) }))
      .filter((c) => Math.abs(c.delta) >= 0.05).sort((x, y) => Math.abs(y.delta) - Math.abs(x.delta) || (x.term < y.term ? -1 : 1)).slice(0, n || 3);
  }
  // reports: [{round, reason, cleanup: {seconds, finished, proven, score}}] from the cores' "done" messages.
  // Returns {total, search, cleanup, polishCore}: wall seconds; the cores run side by side, so a round's clean-up
  // time is its longest search core's; polishCore = rounds in which one core only cleaned up the best layout
  function timeSplit(reports, total, cleanupOnly) {
    if (cleanupOnly) return { total, search: 0, cleanup: total, polishCore: 0 };
    const rounds = new Map();
    let polishCore = 0;
    (reports || []).forEach((r) => {
      if (r.reason === "clean-up only") { polishCore++; return; }
      const c = r.cleanup ? +r.cleanup.seconds || 0 : 0;
      rounds.set(r.round, Math.max(rounds.get(r.round) || 0, c));
    });
    const cleanup = Math.min(total, [...rounds.values()].reduce((a, b) => a + b, 0));
    return { total, search: Math.max(0, total - cleanup), cleanup, polishCore };
  }
  // did the clean-up of the run's best layout finish? Some core's clean-up ended by itself on a layout that
  // scores as the best does (engine score)
  function cleanupState(reports, bestScore) {
    const rs = (reports || []).filter((r) => r.cleanup);
    if (!rs.length) return { finished: false, proven: false, reported: false };
    const same = rs.filter((r) => Math.abs(r.cleanup.score - bestScore) < 0.01);
    return { finished: same.some((r) => r.cleanup.finished || r.cleanup.proven), proven: same.some((r) => r.cleanup.proven), reported: true };
  }
  // measures shown against the top-100 layouts on the same hull (keys of js/shipmeasures.js / data/top_ships.json)
  const COMPARE = ["armor_touch_priority", "armor_touch_combat", "armor_belt", "use_rooms", "lift_cols"];
  // mine: {key: value}; measures: data/top_ships.json measures ([key, label, kind, group]); tops: [values in that
  // order] of the top layouts on this hull. Returns [{key, label, kind, v, median, lo, hi, n}]
  function compareTop(mine, measures, tops) {
    const out = [];
    COMPARE.forEach((key) => {
      const i = measures.findIndex((m) => m[0] === key);
      if (i < 0 || mine[key] == null) return;
      const vals = tops.map((t) => t[i]).filter((x) => x != null && Number.isFinite(+x)).map(Number).sort((a, b) => a - b);
      if (!vals.length) return;
      const q = (f) => vals[Math.min(vals.length - 1, Math.max(0, Math.round(f * (vals.length - 1))))];
      out.push({ key, label: measures[i][1], kind: measures[i][2], v: +mine[key], median: q(0.5), lo: vals[0], hi: vals[vals.length - 1], n: vals.length });
    });
    return out;
  }
  const fmtMeasure = (kind, v) => (kind === "%" ? `${Math.round(v * 100)}%` : Number.isInteger(v) ? String(v) : v.toFixed(1));
  // the page's layout JSON -> the layout js/shipmeasures.js measures (bonus rooms count as non-combat rooms)
  function measureLayout(l) {
    return {
      rooms: l.rooms.map((r) => ({ x: r.x, y: r.y, w: r.w, h: r.h, cat: r.cat || (r.priority ? "priority" : r.combat ? "combat" : "noncombat"), name: r.label || r.name }))
        .concat((l.bonus || []).map((b) => ({ x: b.x, y: b.y, w: b.w, h: b.h, cat: "noncombat", name: "Bonus room" }))),
      armor: l.armor || [], lifts: l.lifts || [], vents: l.vents || [],
    };
  }
  return { termChanges, timeSplit, cleanupState, COMPARE, compareTop, fmtMeasure, measureLayout };
})();

const RunTitle = (() => {
  const progress = (frac, base) => `${Math.round(Math.max(0, Math.min(1, frac)) * 100)}% · ${base}`;
  const searching = (base) => `Searching · ${base}`;
  const done = (score, base, queueLeft) => (queueLeft ? `Run done (${queueLeft} queued) · ` : "Done · ") + (score != null ? `${Math.round(score).toLocaleString("en-US")} · ` : "") + base;
  return { progress, searching, done };
})();

if (typeof module !== "undefined") module.exports = { RunAdvisor, RunQueue, RunSummary, RunTitle };
