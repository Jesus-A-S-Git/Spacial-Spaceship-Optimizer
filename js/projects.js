"use strict";
// Projects: named setups kept in this browser (optimizer page, Projects tab; the page part is js/projectsui.js).
// A project is a hull, a room list, every setting, the user's own layout tabs and free-text notes.
// No page code here, so tools/test_projects.js can check it in node:
//   cleanJson(v)                    untrusted JSON -> plain data only (no prototype keys, depth / size capped), or throws
//   sanitizeConfig(raw, defaults, catIds)  -> {cfg, problems}: a full settings object built only from known keys and
//                                   checked values (hull characters, room sizes, number ranges), or throws
//   cleanText(t, max, multiline)    text with control characters removed, trimmed and cut to max characters
//   make({name, notes, config, tabs}), uniqueName(list, name), duplicate(list, p)
//   load(storage) / save(storage, list)   the stored list (damaged entries left out; a full storage throws a plain message)
//   exportText(list) / parseImport(text, opts)   the export file and its strict reader
//   usage(storage)                  characters stored by this page's keys and by the projects
// Every limit is in LIMITS; a project bigger than LIMITS.projectChars is refused.
const Projects = (() => {
  const KEY = "shipOptimizerProjects.v1";
  const APP = "ship-layout-optimizer-projects";
  const SETTINGS_APP = "ship-layout-optimizer";   // a single settings file (Advanced > Save all settings to a file)
  const VERSION = 1;
  const LIMITS = {
    projects: 50,              // stored, and read from one file
    name: 60, notes: 4000,
    tabs: 4,                   // own layout tabs per project (the page keeps at most four)
    projectChars: 1500000,     // one project as JSON
    fileBytes: 8 * 1024 * 1024,
    depth: 12, nodes: 600000, stringChars: 4000,
    rooms: 200, roomName: 60, hullSide: 200,
  };
  const BAD_KEYS = new Set(["__proto__", "constructor", "prototype"]);
  const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
  const num = (v) => typeof v === "number" && isFinite(v);

  // ------------------------------------------------------------ untrusted data
  // A deep copy holding only strings, finite numbers, booleans, null, arrays and plain objects. Throws (with a plain
  // message) when the data is too deep, too big or has a string longer than LIMITS.stringChars.
  function cleanJson(v) {
    let nodes = 0;
    const walk = (x, depth) => {
      if (++nodes > LIMITS.nodes) throw new Error("the file holds too much data");
      if (depth > LIMITS.depth) throw new Error("the data is nested too deeply");
      if (x === null || typeof x === "boolean") return x;
      if (typeof x === "number") return isFinite(x) ? x : null;
      if (typeof x === "string") {
        if (x.length > LIMITS.stringChars) throw new Error("a text in the file is too long");
        return x;
      }
      if (Array.isArray(x)) return x.map((y) => walk(y, depth + 1));
      if (typeof x === "object") {
        const out = {};
        for (const k of Object.keys(x)) {
          if (BAD_KEYS.has(k) || k.length > 64) continue;
          const y = walk(x[k], depth + 1);
          if (y !== undefined) out[k] = y;
        }
        return out;
      }
      return undefined;   // functions, symbols: not JSON
    };
    return walk(v, 0);
  }
  // text for names and notes: no control characters (newlines and tabs only in notes), trimmed, cut to max
  function cleanText(t, max, multiline) {
    let s = typeof t === "string" ? t : "";
    s = multiline ? s.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f\u2028\u2029]/g, "")
      : s.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ").replace(/\s+/g, " ");
    s = s.trim();
    return s.length > max ? s.slice(0, max).trim() : s;
  }

  // ------------------------------------------------------------ settings
  const intIn = (v, lo, hi) => (num(v) && Math.round(v) === v && v >= lo && v <= hi);
  function cleanHull(h) {
    if (typeof h !== "string") throw new Error("no hull");
    const rows = h.split("\n").map((r) => r.trim()).filter(Boolean);
    if (!rows.length) throw new Error("the hull is empty");
    if (rows.length > LIMITS.hullSide || rows[0].length > LIMITS.hullSide) throw new Error("the hull is too big");
    if (!rows.every((r) => r.length === rows[0].length && /^[xr.]+$/.test(r))) throw new Error("the hull rows differ in length, or use characters other than x, r and a dot");
    if (!/[xr]/.test(rows.join(""))) throw new Error("the hull has no usable tile");
    return rows.join("\n");
  }
  function cleanRoom(r, catIds, i) {
    if (!isObj(r)) throw new Error(`room ${i + 1} is not a room`);
    if (!catIds.includes(r.cat)) throw new Error(`room ${i + 1} has an unknown type`);
    if (!intIn(r.w, 1, 30) || !intIn(r.h, 1, 30)) throw new Error(`room ${i + 1} has a bad size`);
    const count = r.count == null ? 1 : r.count;
    if (!intIn(count, 0, 500)) throw new Error(`room ${i + 1} has a bad count`);
    const out = { name: cleanText(r.name, LIMITS.roomName), cat: r.cat, w: r.w, h: r.h, count, armor: "" };
    if (typeof r.armor === "string" && r.armor.trim()) {
      const m = /^\s*(\d{1,2})\s*-\s*(\d{1,2})\s*$/.exec(r.armor);
      if (!m || +m[1] > +m[2]) throw new Error(`room ${i + 1} has a bad armor sweet spot`);
      out.armor = `${+m[1]}-${+m[2]}`;
    }
    if (typeof r.short === "string" && /^[A-Za-z0-9 .+&'-]{1,8}$/.test(r.short)) out.short = r.short;
    if (intIn(r.level, 1, 40)) out.level = r.level;
    return out;
  }
  // A full settings object (defaults for anything missing). Unknown keys are dropped; a bad hull or room throws;
  // a bad number falls back to its default and is listed in problems.
  function sanitizeConfig(raw, defaults, catIds) {
    if (!isObj(raw)) throw new Error("no settings");
    const problems = [];
    const cfg = JSON.parse(JSON.stringify(defaults));
    cfg.hull = cleanHull(raw.hull);
    if (!Array.isArray(raw.rooms)) throw new Error("no room list");
    if (raw.rooms.length > LIMITS.rooms) throw new Error(`more than ${LIMITS.rooms} rooms`);
    cfg.rooms = raw.rooms.map((r, i) => cleanRoom(r, catIds, i));
    for (const [k, v] of Object.entries(defaults)) {
      if (typeof v === "boolean" && k in raw) {
        if (typeof raw[k] === "boolean") cfg[k] = raw[k]; else problems.push(k);
      }
    }
    for (const k of ["priority_range", "combat_range"]) {
      if (!(k in raw)) continue;
      const r = raw[k];
      if (Array.isArray(r) && r.length === 2 && intIn(r[0], 0, 60) && intIn(r[1], 0, 60) && r[0] <= r[1]) cfg[k] = [r[0], r[1]];
      else problems.push(k);
    }
    const nums = (group, lo) => {
      const src = isObj(raw[group]) ? raw[group] : {};
      for (const k of Object.keys(defaults[group])) {
        if (!(k in src)) continue;
        const v = src[k];
        if (num(v) && Math.abs(v) <= 1e7 && v >= lo) cfg[group][k] = v; else problems.push(k);
      }
    };
    nums("settings", -1e7);
    nums("search", 0);
    if (isObj(raw.plan) && defaults.plan) {
      const p = raw.plan;
      if (typeof p.primary === "string" && /^[a-z_]{0,30}$/.test(p.primary)) cfg.plan.primary = p.primary;
      if (typeof p.secondary === "string" && /^[a-z_]{0,30}$/.test(p.secondary)) cfg.plan.secondary = p.secondary;
      if (p.level === "auto" || intIn(p.level, 1, 40) || (typeof p.level === "string" && /^\d{1,2}$/.test(p.level))) cfg.plan.level = p.level;
      if (typeof p.special === "boolean") cfg.plan.special = p.special;
    }
    return { cfg, problems };
  }

  // ------------------------------------------------------------ projects
  const newId = () => "p" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const sizeOf = (p) => JSON.stringify(p).length;
  // JSON with sorted keys, to compare two settings objects whatever order their keys were written in
  const stable = (v) => JSON.stringify(v, (k, x) => (isObj(x) ? Object.fromEntries(Object.keys(x).sort().map((y) => [y, x[y]])) : x));
  function make({ name, notes, config, tabs, created, updated }) {
    const now = Date.now();
    const p = {
      id: newId(), name: cleanText(name, LIMITS.name) || "Untitled project", notes: cleanText(notes, LIMITS.notes, true),
      created: num(created) && created > 0 && created <= now + 864e5 ? Math.round(created) : now,
      updated: num(updated) && updated > 0 && updated <= now + 864e5 ? Math.round(updated) : now,
      config, tabs: (tabs || []).slice(-LIMITS.tabs),
    };
    if (sizeOf(p) > LIMITS.projectChars) {
      // too big with every tab's undo steps: keep the tabs without them
      p.tabs = p.tabs.map((l) => Object.assign({}, l, { undo: [] }));
      if (sizeOf(p) > LIMITS.projectChars) throw new Error(`the project is too big (over ${Math.round(LIMITS.projectChars / 1000)} KB)`);
    }
    return p;
  }
  // "Name", "Name (2)", "Name (3)" ...: a name no other project has (case ignored)
  function uniqueName(list, name, except) {
    const base = cleanText(name, LIMITS.name - 5) || "Untitled project";
    const taken = new Set(list.filter((p) => p !== except).map((p) => p.name.toLowerCase()));
    if (!taken.has(base.toLowerCase())) return base;
    const stem = base.replace(/\s*\(\d+\)$/, "");
    for (let i = 2; ; i++) { const n = `${stem} (${i})`; if (!taken.has(n.toLowerCase())) return n; }
  }
  function duplicate(list, p) {
    const c = JSON.parse(JSON.stringify(p));
    return Object.assign(c, { id: newId(), name: uniqueName(list, p.name + " copy"), created: Date.now(), updated: Date.now() });
  }

  // a stored or imported project, checked: {project} or throws
  function readProject(raw, opts) {
    if (!isObj(raw)) throw new Error("not a project");
    const { cfg } = sanitizeConfig(raw.config, opts.defaults, opts.catIds);
    const tabsIn = Array.isArray(raw.tabs) ? raw.tabs : [];
    const tabs = tabsIn.filter((l) => isObj(l) && opts.tabOk(l)).slice(-LIMITS.tabs).map((l) => {
      const t = Object.assign({}, l, {
        origin: cleanText(l.origin, 30) || "Project", edits: intIn(l.edits, 0, 1e6) ? l.edits : 0,
        undo: Array.isArray(l.undo) ? l.undo.filter((u) => isObj(u) && opts.tabOk(Object.assign({}, u, { origin: "x", sig: l.sig }))).slice(-5) : [],
      });
      return t;
    });
    const p = make({ name: raw.name, notes: raw.notes, config: cfg, tabs, created: raw.created, updated: raw.updated });
    if (typeof raw.id === "string" && /^p[a-z0-9]{4,24}$/.test(raw.id)) p.id = raw.id;
    return { project: p, droppedTabs: tabsIn.length - tabs.length };
  }

  // ------------------------------------------------------------ storage
  function load(storage, opts) {
    let v = null;
    try { v = JSON.parse(storage.getItem(KEY) || "null"); } catch (e) { v = null; }
    if (!isObj(v) || !Array.isArray(v.projects)) return [];
    const out = [];
    for (const raw of v.projects.slice(0, LIMITS.projects)) {
      try {
        const { project } = readProject(cleanJson(raw), opts);
        if (out.some((p) => p.id === project.id)) project.id = newId();
        out.push(project);
      } catch (e) { /* damaged entry: left out */ }
    }
    return out;
  }
  function save(storage, list) {
    const text = JSON.stringify({ v: VERSION, projects: list });
    try { storage.setItem(KEY, text); }
    catch (e) {
      throw new Error("The browser's storage for this page is full. Delete a project (export them to a file first), or clear the search history.");
    }
  }

  // ------------------------------------------------------------ export / import
  function exportText(list) {
    return JSON.stringify({ app: APP, version: VERSION, exported: new Date().toISOString(),
      projects: list.map(({ name, notes, created, updated, config, tabs }) => ({ name, notes, created, updated, config, tabs })) }, null, 1);
  }
  // Reads an export file (or one settings file from Advanced > Save all settings to a file).
  // opts: {defaults, catIds, tabOk(layout) -> bool, existing: [projects] (for unique names), fileName}
  // Returns {projects, skipped: [plain reasons], droppedTabs}; throws when nothing in it can be read.
  function parseImport(text, opts) {
    if (typeof text !== "string") throw new Error("the file could not be read");
    if (text.length > LIMITS.fileBytes) throw new Error(`the file is too big (over ${LIMITS.fileBytes / 1024 / 1024} MB)`);
    let raw;
    try { raw = JSON.parse(text); } catch (e) { throw new Error("it is not a JSON file"); }
    raw = cleanJson(raw);
    let items;
    if (isObj(raw) && raw.app === APP) {
      if (!num(raw.version) || raw.version > VERSION) throw new Error("it was saved by a newer version of this page");
      if (!Array.isArray(raw.projects)) throw new Error("it has no projects");
      items = raw.projects;
    } else if (isObj(raw) && typeof raw.hull === "string" && Array.isArray(raw.rooms)) {
      // a settings file: one project, named after the file
      const { app, ...config } = raw;
      if (app != null && app !== SETTINGS_APP) throw new Error("it is not a file saved from this page");
      items = [{ name: cleanText(String(opts.fileName || "Settings file").replace(/\.json$/i, ""), LIMITS.name), notes: "", config, tabs: [] }];
    } else throw new Error("it is not a projects file saved from this page");
    const skipped = [], projects = [];
    let droppedTabs = 0;
    const room = Math.max(0, LIMITS.projects - (opts.existing || []).length);
    items.forEach((it, i) => {
      const label = isObj(it) && typeof it.name === "string" && cleanText(it.name, LIMITS.name) ? `"${cleanText(it.name, LIMITS.name)}"` : `project ${i + 1}`;
      if (projects.length >= room) { skipped.push(`${label}: no room (at most ${LIMITS.projects} projects)`); return; }
      try {
        const r = readProject(it, opts);
        r.project.id = newId();
        r.project.name = uniqueName((opts.existing || []).concat(projects), r.project.name);
        projects.push(r.project);
        droppedTabs += r.droppedTabs;
      } catch (e) { skipped.push(`${label}: ${e.message}`); }
    });
    if (!projects.length) throw new Error(skipped.length ? skipped.join("; ") : "it has no projects");
    return { projects, skipped, droppedTabs };
  }

  // characters stored by this page (keys starting with "shipOptimizer") and by the projects alone
  function usage(storage) {
    let total = 0, projects = 0;
    try {
      for (let i = 0; i < storage.length; i++) {
        const k = storage.key(i);
        if (!k || !k.startsWith("shipOptimizer")) continue;
        const n = k.length + (storage.getItem(k) || "").length;
        total += n;
        if (k === KEY) projects = n;
      }
    } catch (e) { /* storage blocked */ }
    return { total, projects, quota: 5000000 };
  }

  return { KEY, APP, VERSION, LIMITS, cleanJson, cleanText, sanitizeConfig, make, uniqueName, duplicate, readProject, load, save, exportText, parseImport, usage, sizeOf, stable };
})();
if (typeof module !== "undefined") module.exports = Projects;
