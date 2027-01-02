"use strict";
// Setup history (optimizer page, settings panel): restore points of the optimizer's own setup (hull, room list and every
// setting; not the search time or the recommender's picks), so the user can go back after experimenting.
// A point is kept a moment after the setup stops changing (typing a hull or a number makes one point, not one per
// key). Restoring a point keeps a new point too, so a restore can be undone the same way. Pinned points ("Keep
// this setup") are dropped last. Kept in this browser (localStorage).
//   SetupUndo.changed()   app.js saveSettings() calls this after every change of the setup
const SetupUndo = (() => {
  const KEY = "shipOptimizerSetupHistory.v1";
  const MAX = 25;              // points kept (pinned ones go last)
  const SETTLE_MS = 1200;      // quiet time before a change becomes a point
  const SKIP = ["search", "plan"];

  // JSON with sorted keys: two setups are the same whatever order their keys were written in
  const stable = (v) => JSON.stringify(v, (k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((y) => [y, x[y]])) : x));
  function snap(cfg) {
    const c = JSON.parse(JSON.stringify(cfg || {}));
    SKIP.forEach((k) => delete c[k]);
    return c;
  }
  const same = (a, b) => stable(snap(a)) === stable(snap(b));

  const hullSize = (h) => { const rows = String(h || "").split("\n").map((r) => r.trim()).filter(Boolean); return rows.length ? `${rows[0].length} x ${rows.length}` : "empty"; };
  const FLAGS = { place_bonus_rooms: "Bonus rooms", place_bonus_2x2: "2x2 bonus rooms", fill_gaps_armor: "Armor in gaps", walk_noncombat: "Game-like walking",
    connect_all: "Connect every room", resource_anywhere: "Resource rooms anywhere", use_top: "Top-100 starts", deck_starts: "Deck starts", learn_top: "Learn from the top 100" };
  const NAMES = { ARMOR_COUNT: "Armor tiles", MIN_LIFTS: "Min lifts", MAX_LIFTS: "Max lifts", START_LIFTS: "Lifts at start", VENT_COUNT: "Max vents" };
  const rowKey = (r) => [r.name, r.cat, r.w, r.h].join("|");
  // what changed from one setup to the next, in a few words ("+1 Shield Generator; Armor tiles 45 -> 50")
  function describe(prev, cur, hullName) {
    if (!prev) return "Setup when the page opened";
    const out = [];
    if (prev.hull !== cur.hull) out.push("Hull: " + ((hullName && hullName(cur.hull)) || hullSize(cur.hull)));
    const count = (list) => { const m = new Map(); (list || []).forEach((r) => m.set(rowKey(r), { r, n: (m.has(rowKey(r)) ? m.get(rowKey(r)).n : 0) + (r.count || 0) })); return m; };
    const a = count(prev.rooms), b = count(cur.rooms), rooms = [];
    new Set([...a.keys(), ...b.keys()]).forEach((k) => {
      const x = a.has(k) ? a.get(k).n : 0, y = b.has(k) ? b.get(k).n : 0;
      if (x !== y) rooms.push(`${y > x ? "+" : "-"}${Math.abs(y - x)} ${(b.get(k) || a.get(k)).r.name || "room"}`);
    });
    if (!rooms.length && stable(prev.rooms) !== stable(cur.rooms)) rooms.push("room list edited");
    if (rooms.length) out.push(rooms.length > 3 ? `${rooms.slice(0, 3).join(", ")} and ${rooms.length - 3} more room changes` : rooms.join(", "));
    const ps = prev.settings || {}, cs = cur.settings || {};
    const keys = [...new Set([...Object.keys(ps), ...Object.keys(cs)])].filter((k) => stable(ps[k]) !== stable(cs[k]));
    if (keys.length <= 2) keys.forEach((k) => out.push(`${NAMES[k] || k} ${ps[k] ?? "-"} -> ${cs[k] ?? "-"}`));
    else if (keys.length) out.push(`${keys.length} scoring settings`);
    Object.keys(FLAGS).forEach((k) => { if (!!prev[k] !== !!cur[k] && (k in prev || k in cur)) out.push(`${FLAGS[k]} ${cur[k] ? "on" : "off"}`); });
    if (!out.length && !same(prev, cur)) out.push("Other settings");
    return out.join("; ") || "No change";
  }
  // a new point at the end (nothing when the setup equals the latest point); at most MAX, the oldest unpinned first
  function push(list, cfg, label, now, pin) {
    const c = snap(cfg);
    const last = list[list.length - 1];
    if (last && same(last.cfg, c)) {
      if (pin && !last.pin) return list.slice(0, -1).concat(Object.assign({}, last, { pin: true, label: label || last.label }));
      return list;
    }
    let out = list.concat({ t: now, label: label || describe(last ? last.cfg : null, c), cfg: c, pin: !!pin });
    while (out.length > MAX) {
      const i = out.findIndex((p, k) => !p.pin && k < out.length - 1);
      out.splice(i < 0 ? 0 : i, 1);
    }
    return out;
  }
  const ok = (p) => p && typeof p.t === "number" && typeof p.label === "string" && p.cfg && typeof p.cfg.hull === "string" && Array.isArray(p.cfg.rooms);
  function load(store) {
    try { const v = JSON.parse(store.getItem(KEY) || "[]"); return Array.isArray(v) ? v.filter(ok) : []; } catch (e) { return []; }
  }
  function save(store, list) {
    for (let l = list; l.length; l = l.slice(Math.ceil(l.length / 3))) {      // storage full: keep the newer points
      try { store.setItem(KEY, JSON.stringify(l)); return l; } catch (e) { /* try with fewer */ }
    }
    try { store.removeItem(KEY); } catch (e) { /* blocked */ }
    return [];
  }

  // ---------------------------------------------------------------- page (index.html #setupUndo)
  const onPage = typeof document !== "undefined" && document.getElementById("setupUndo");
  if (!onPage) return { describe, push, same, snap, KEY, MAX };
  const store = (() => { try { localStorage.getItem("x"); return localStorage; } catch (e) { return null; } })();
  const { el } = Util;
  let list = store ? load(store) : [];
  let timer = null, restoring = null;
  const hullName = (h) => { const rows = h.split("\n").map((r) => r.trim()).filter(Boolean); const s = Hulls.count ? Hulls.byRows(rows)[0] : null; return s ? s.name : rows.join("\n") === DEFAULTS.hull ? "sample hull" : ""; };
  function record(label, pin) {
    clearTimeout(timer); timer = null;
    const prev = list[list.length - 1];
    const text = label || (prev ? describe(prev.cfg, snap(cfgState), hullName) : "Setup when the page opened");
    const next = push(list, cfgState, text, Date.now(), pin);
    if (next !== list) { list = store ? save(store, next) : next; render(); }
  }
  function changed() {
    if (restoring) return;
    clearTimeout(timer);
    timer = setTimeout(() => record(), SETTLE_MS);
  }
  function restore(p) {
    if (timer) record();                       // a change still settling: keep it first, so it can be restored too
    if (running) stop("Search stopped to restore an earlier setup.");
    restoring = p;
    try {
      const cfg = Object.assign(clone(p.cfg), { search: clone(cfgState.search), plan: clone(cfgState.plan) });
      try { localStorage.setItem(STORE_KEY, JSON.stringify(cfg)); } catch (e) { /* blocked: handled below */ }
      cfgState = loadSettings();
      if (cfgState.hull !== cfg.hull) cfgState = Object.assign(clone(DEFAULTS), cfg);
      saveSettings();
      buildAll();
      [["useTop", "use_top"], ["deckStarts", "deck_starts"], ["learnTop", "learn_top"], ["walkNc", "walk_noncombat"], ["connectAll", "connect_all"]]
        .forEach(([id, k]) => { if ($(id)) $(id).checked = !!cfgState[k]; });
      buildTopUi(); buildPlanner(); updateTopNote(); updateStyleNote(); updateHullBadge(); markBuildChip(); updateSavedNote(); updateSteps();
      if (layouts.length) { renderTabs(); updateResultNotes(); }
    } finally { restoring = null; }
    record(`Back to: ${p.label}`);
    $("setupUndoMsg").textContent = `Restored the setup of ${when(p.t)}.`;
  }
  const when = (t) => new Date(t).toLocaleString([], { dateStyle: "short", timeStyle: "short" });
  function render() {
    const box = $("setupUndoList");
    $("setupUndoCount").textContent = list.length ? `(${list.length})` : "";
    const prev = list.length > 1 ? list[list.length - 2] : null;
    $("setupUndoBtn").disabled = !prev;
    $("setupUndoBtn").title = prev ? `Restore: ${prev.label}` : "No earlier setup yet";
    const items = list.slice().reverse().map((p, k) => {
      const now = k === 0;
      const b = el("button", { type: "button", class: "small", text: now ? "Now" : "Restore", "aria-label": now ? "This is the setup now" : `Restore the setup of ${when(p.t)}: ${p.label}` });
      b.disabled = now;
      b.onclick = () => restore(p);
      return el("li", { class: now ? "now" : "" }, el("span", { class: "suwhen", text: when(p.t) }), el("span", { class: "sulabel", text: (p.pin ? "Kept: " : "") + p.label }), b);
    });
    box.replaceChildren(...items);
  }
  $("setupUndoBtn").onclick = () => { const p = list[list.length - 2]; if (p) restore(p); };
  $("setupKeepBtn").onclick = () => { record(null, true); $("setupUndoMsg").textContent = "This setup is kept as a restore point."; };
  $("setupClearBtn").onclick = () => {
    if (!confirm("Forget every earlier setup (the setup now stays)?")) return;
    list = [];
    record("Setup when the history was cleared");
    $("setupUndoMsg").textContent = "Earlier setups forgotten.";
  };
  // the setup the page opened with is the first point (or the latest, if it is the same)
  Promise.resolve(Hulls.load(false)).catch(() => null).finally(() => { if (!timer) record(list.length ? undefined : "Setup when the page opened"); render(); });
  render();
  return { changed, describe, push, same, snap, KEY, MAX, _test: { record, restore, list: () => list } };
})();
if (typeof module !== "undefined" && module.exports) module.exports = SetupUndo;
