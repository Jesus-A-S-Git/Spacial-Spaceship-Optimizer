"use strict";
// Layout editor page (editor.html). The pure part (rooms, edits, legality, undo / redo) is js/editorcore.js; this
// file draws the layout, handles mouse / touch / keyboard, talks to the engine (js/worker.js "terms" = score with
// its terms, "edits" = suggested edits) and saves. The optimizer page's storage is read, and written only by
// "Send to optimizer" (an own tab, and with the box ticked its hull, room list and armor count).
const $ = (id) => document.getElementById(id);
const E = EditorCore;
const OPT_SETTINGS = "shipOptimizerSettings.v1", OPT_RESULTS = "shipOptimizerResults.v1", OPT_MINE = "shipOptimizerMine.v1";
const OPT_MINE_MAX = 4;                       // the optimizer keeps four own tabs (MINE_MAX in js/app.js)
const SESSION_KEY = "shipEditorSession.v1", SESSION_KEY2 = "shipEditorSession.v2", TABS_MAX = 8, BACKUP_KEY = "shipEditorOptimizerBackup.v1";
const TILE = 26, SCORE_DELAY = 300, SUGGEST_SECONDS = 5, SUGGEST_LONG = 20, HISTORY_KEEP = 150;
const SVGNS = "http://www.w3.org/2000/svg";

function el(tag, attrs, ...kids) {
  const n = document.createElement(tag);
  Object.entries(attrs || {}).forEach(([k, v]) => {
    if (v == null || v === false) return;
    if (k === "text") n.textContent = v; else if (k === "class") n.className = v; else n.setAttribute(k, v === true ? "" : v);
  });
  kids.forEach((k) => n.append(k));
  return n;
}
const esc = Util.esc;   // js/util.js
const fmt = (v) => (Math.abs(v) < 0.05 ? "0" : v.toFixed(1));
const signed = (v) => (Math.abs(v) < 0.05 ? "±0" : (v > 0 ? "+" : "") + v.toFixed(1));
const readJson = (k) => { try { return JSON.parse(localStorage.getItem(k) || "null"); } catch (e) { return null; } };
const writeJson = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } };
function inkOn(hex) {
  const m = /^#([0-9a-f]{6})$/i.exec(String(hex).trim());
  if (!m) return "#fff";
  const lin = [0, 2, 4].map((i) => { const c = parseInt(m[1].slice(i, i + 2), 16) / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
  const L = 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
  return (L + 0.05) / 0.05 > 1.05 / (L + 0.05) ? "#0c111b" : "#fff";
}

// ---------------------------------------------------------------- state
let doc = null;            // {hull, rows, state, armor, name, shipId}: the shown tab's
let tabs = [], active = -1, tabSeq = 0;   // open layouts [{doc, hist, sel, lastScored, id}]
let hist = null;           // EditorCore.History
let rs = [];               // rooms of doc (engine order)
let sel = [];              // selected pieces [{type: "room" | "lift" | "vent", i}]
let tool = "select", multi = false, zoom = 0;   // zoom 0 = fit to the width
let base = E.baseSettings(readJson(OPT_SETTINGS));
const cache = new Map();   // stateKey|armor -> {layout, terms, problems} from the engine (null layout = not legal)
let shownProblems = [];

// cache keys hold the hull too: open tabs may have different hulls (d: the document, else the shown one)
const hullKeys = new WeakMap();
const hullKey = (h) => { if (!hullKeys.has(h)) { const t = h.join("/"); let k = 5381; for (let i = 0; i < t.length; i++) k = ((k * 33) ^ t.charCodeAt(i)) >>> 0; hullKeys.set(h, k.toString(36)); } return hullKeys.get(h); };
const key = (state, armor, d) => hullKey((d || doc).hull) + "|" + E.stateKey(state) + "|" + armor;
const curKey = () => key(doc.state, doc.armor);
const scoredNow = () => { const c = doc && cache.get(curKey()); return c && c.layout ? c : null; };
const scoreOf = (c) => (c && c.layout ? c.layout.final_score ?? c.layout.score : null);
// the last scored layout (for the faded armor while the new score is on its way)
let lastScored = null;
// auto armor preview (on unless turned off in this browser)
const ARMOR_PREV_KEY = "shipEditorArmorPreview.v1";
let armorPrev = (() => { try { return localStorage.getItem(ARMOR_PREV_KEY) !== "0"; } catch (e) { return true; } })();

// ---------------------------------------------------------------- the engine: two workers (js/worker.js)
// The score worker only scores the shown layout, so the score keeps coming while the tools worker looks for
// suggested edits or fills the What if heatmap. Cancel stops (restarts) the tools worker only: the score is never
// left waiting on a cancelled call.
class Cancelled extends Error {}
function makeEngine(onStatus) {
  let w = null, seq = 0, ready = false, failed = null;
  const waiting = new Map();
  function start() {
    ready = false; failed = null;
    try { w = new Worker("js/worker.js"); } catch (e) { failed = "This browser cannot run the engine here (Web Workers blocked)."; onStatus(); return; }
    const me = w;
    w.onmessage = (e) => {
      if (me !== w) return;
      const m = e.data;
      if (m.type === "status") { if (!ready) onStatus(m.msg); return; }
      if (m.type === "ready") { ready = true; onStatus(); if (typeof PWA !== "undefined") PWA.engineReady(); return; }
      if (m.id == null) { if (m.type === "error") { failed = friendly(m.message); rejectAll(new Error(failed)); onStatus(); } return; }
      const p = waiting.get(m.id);
      if (!p) return;
      if (/_part$/.test(m.type)) { if (p.onPart) p.onPart(m); return; }      // progress of a long call
      waiting.delete(m.id);
      if (m.type === "tool_error" || m.type === "error") p.reject(new Error(friendly(m.message))); else p.resolve(m);
    };
    w.onerror = (e) => {
      if (e.preventDefault) e.preventDefault();
      if (me !== w) return;
      failed = "Could not load the Python engine (it is downloaded from a CDN). Check your connection and reload the page.";
      rejectAll(new Error(failed)); onStatus();
    };
  }
  function rejectAll(err) { waiting.forEach((p) => p.reject(err)); waiting.clear(); }
  function friendly(msg) {
    msg = String(msg || "");
    if (/Configuration problem|ValueError/.test(msg)) msg = msg.replace(/^.*?(ValueError|Configuration problem):?\s*/s, "");
    return msg.split("\n").filter(Boolean).slice(-1)[0] || "The engine stopped with an error.";
  }
  function call(type, cfg, onPart) {
    if (!w) start();
    const id = ++seq;
    return new Promise((resolve, reject) => { waiting.set(id, { resolve, reject, type, onPart }); w.postMessage({ type, id, cfg }); });
  }
  function reset(why) {
    if (w) w.terminate();
    w = null;
    rejectAll(new Cancelled(why || "Cancelled."));
    start();
  }
  const busy = (type) => [...waiting.values()].some((p) => !type || p.type === type);
  return { start, call, reset, busy, Cancelled, get ready() { return ready; }, get failed() { return failed; }, get started() { return !!w; } };
}
const Engine = makeEngine((msg) => engineStatus(msg));      // scores the shown layout
const Tools = makeEngine((msg) => toolsStatus(msg));         // suggested edits and What if
function toolsStatus(msg) {
  const t = Tools.failed ? Tools.failed : !Tools.started ? "" : Tools.ready ? "" : (msg || "Loading the second engine") + (msg ? "" : " (about 10 s the first time)...");
  document.querySelectorAll(".toolsmsg").forEach((n) => { n.textContent = t; n.hidden = !t; });
  updateButtons();
}
// the tools worker starts once the score worker is ready (two Python engines loading at once would slow the first score);
// on phones and low-memory devices only when Suggest or What if is first used (a second engine costs tens of MB)
const warmOk = () => !(window.matchMedia && matchMedia("(pointer: coarse)").matches) && (navigator.deviceMemory || 8) >= 4;
function warmTools() { if (!Tools.started && Engine.ready && warmOk()) setTimeout(() => { if (!Tools.started) { Tools.start(); toolsStatus(); } }, 1500); }
function engineStatus(msg) {
  const n = $("engineMsg");
  if (Engine.failed) { n.textContent = Engine.failed; n.className = "note warn"; return; }
  n.className = "muted";
  if (!Engine.ready) { n.textContent = (msg || "Loading the engine") + (msg ? "" : " (about 10 s the first time)..."); return; }
  n.textContent = !doc ? "Engine ready. Open a layout." : scoring ? "Scoring..." : "";
  warmTools();
  refreshScore();
}
const cfgFor = (d) => E.engineConfig(d, base, Top100.analysis);

// Scoring: the shown layout is scored a moment after the last edit (one call at a time; the newest layout wins)
let scoreTimer = null, scoring = false;
function scheduleScore() {
  clearTimeout(scoreTimer);
  if (!doc) return;
  if (cache.has(curKey())) { refreshScore(); return; }
  scoreTimer = setTimeout(runScore, SCORE_DELAY);
  refreshScore();
}
async function runScore() {
  if (!doc || scoring) return;
  const k = curKey();
  if (cache.has(k)) { refreshScore(); return; }
  if (E.blocking(shownProblems).length) { refreshScore(); return; }   // not legal: the engine would only say so too
  const d = doc, st = E.cloneState(doc.state);
  scoring = true;
  refreshScore();
  try {
    const r = await Engine.call("terms", Object.assign(cfgFor(d), { layout: E.plainState(st) }));
    cache.set(k, { layout: r.layout, terms: r.terms, problems: r.problems || [] });
    if (r.layout) lastScored = r.layout;
    trimCache();
  } catch (e) {
    if (!(e instanceof Cancelled)) cache.set(k, { layout: null, terms: null, problems: [], error: String(e.message || e) });
  } finally { scoring = false; }
  if (doc !== d) { scheduleScore(); return; }
  if (curKey() !== k || !cache.has(k)) { scheduleScore(); }   // edited meanwhile, or cancelled along with a suggestion run
  render(); refreshScore(); renderHistory(); renderWhat(); renderDiff(); renderLint(); renderTabs();
}
function trimCache() { while (cache.size > 300) cache.delete(cache.keys().next().value); }

// ---------------------------------------------------------------- opening a document
// Each open layout is a tab with its own document, history and selection (tabs[active] is the one shown).
function openDoc(d, label, opts) {
  opts = opts || {};
  const nd = Object.assign({ name: label || "Layout" }, d);
  // the room list rides in the state (state.rows), so undo / redo also take back room list edits
  const h = opts.history || new E.History(Object.assign(E.cloneState(nd.state), { rows: nd.rows }), "Opened " + (label || "layout"), HISTORY_KEEP);
  nd.state = E.cloneState(h.state);
  // the layout as it was opened (for Compare with opened); a restored session keeps its own
  if (!opts.history || !nd.origin) nd.origin = { state: E.cloneState(h.items[0].state) };
  // the same layout already open and not edited (e.g. a second "Open in the layout editor" click): show that tab
  stashTab();
  const unedited = (t) => t.hist.items.length === 1;
  const posKey = (st) => JSON.stringify([st.pos, st.lifts, st.vents]);
  const same = opts.history ? -1 : tabs.findIndex((t) => unedited(t) && t.doc.name === nd.name && posKey(t.doc.state) === posKey(nd.state) && t.doc.hull.join("/") === nd.hull.join("/"));
  if (same >= 0) {
    if (same !== active) showTab(same, opts.quiet);
    if (!opts.quiet) say(`${nd.name} is already open: showing its tab.`);
    return;
  }
  let dropped = null;
  if (tabs.length >= TABS_MAX) {   // at the cap: close an unedited tab first, else the oldest one not shown
    let k = tabs.findIndex((t, i) => i !== active && unedited(t));
    if (k < 0) k = tabs.findIndex((t, i) => i !== active);
    dropped = tabs.splice(k, 1)[0];
  }
  tabs.push({ doc: nd, hist: h, sel: [], lastScored: null, id: ++tabSeq });
  active = -1;
  showTab(tabs.length - 1, opts.quiet);
  if (!opts.quiet) say(`Opened ${doc.name}: ${rs.length} rooms, ${doc.state.lifts.length} lifts, ${doc.state.vents.length} vents.` + (dropped ? ` (${TABS_MAX} tabs at most: ${dropped.doc.name} was closed.)` : ""));
  if (opts.note) say(opts.note);
}
// the shown tab's document, history and selection back into its tab
function stashTab() { if (active >= 0 && tabs[active] && doc) Object.assign(tabs[active], { doc, hist, sel: sel.slice(), lastScored }); }
// show tab k (-1 or none left: nothing open)
function showTab(k, quiet) {
  if (k !== active) stashTab();
  active = tabs[k] ? k : -1;
  const t = tabs[active];
  doc = t ? t.doc : null; hist = t ? t.hist : null; lastScored = t ? t.lastScored : null;
  if (doc) syncRows();
  sel = t ? t.sel.filter((p) => valid(p)) : [];
  liveState = null; drag = null; ghost = ""; pastePending = null;
  clearSuggest(); clearHeat(); hideShove(); disarmStamp(); lintPending = null;
  if (!doc) {
    rs = []; shownProblems = [];
    $("emptyMsg").hidden = false; $("docTitle").textContent = "No layout open";
    render(); renderProblems(); updateButtons(); renderHistory(); renderRoomList(); renderPaste(); renderDiff(); refreshScore(); renderLint(); renderTabs();
    saveSession();
    return;
  }
  $("armorCount").value = doc.armor;
  $("emptyMsg").hidden = true;
  $("docTitle").textContent = doc.name;
  updateSetupNote();
  changed(false);
  saveSession();
  if (!quiet && tabs.length > 1) say(`Showing ${doc.name} (tab ${active + 1} of ${tabs.length}).`);
}
// after every change of doc.state (from an edit, undo / redo or opening)
function syncRows() { if (doc.state.rows) doc.rows = doc.state.rows; else doc.state.rows = E.cloneState({ pos: [], lifts: [], vents: [], rows: doc.rows }).rows; rs = E.rooms(doc); }
function changed(save) {
  if (!doc) return;
  syncRows();
  if (heat && heat.key !== curKey()) clearHeat();
  shownProblems = E.problems(doc, E.problemOpts(base));
  render();
  renderProblems();
  updateButtons();
  renderHistory();
  renderRoomList();
  renderPaste();
  renderDiff();
  scheduleScore();
  markSuggestStale();
  renderLint();
  renderTabs();
  if (stampArmed) armStamp(stampArmed.stamp, true);
  if (save !== false) saveSession();
}
// one edit: a new state with a label for the history
function commit(state, label) {
  if (!state || !doc) return false;
  if (!state.rows) state = Object.assign({}, state, { rows: doc.rows });
  hideShove();
  if (!hist.push(state, label)) return false;
  doc.state = E.cloneState(hist.state);
  sel = sel.filter((p) => valid(p));
  changed();
  say(label + ".");
  return true;
}
const valid = (p) => (p.type === "room" ? !!doc.state.pos[p.i] : p.type === "lift" ? !!doc.state.lifts[p.i] : !!doc.state.vents[p.i]);
// a step that changed the room list renumbers the rooms: the selection is dropped then
function goTo(state) {
  const rowsBefore = E.rowsKey(doc.rows);
  doc.state = E.cloneState(state);
  hideShove();
  if (doc.state.rows && E.rowsKey(doc.state.rows) !== rowsBefore) sel = [];
  sel = sel.filter(valid);
  changed();
}
function undo() { if (!hist || !hist.canUndo) return; const lab = hist.items[hist.at].label; goTo(hist.undo()); say("Undone: " + lab + "."); }
function redo() { if (!hist || !hist.canRedo) return; goTo(hist.redo()); say("Redone: " + hist.items[hist.at].label + "."); }

// session: the open tabs (documents and their histories) survive a reload; the shown tab keeps HISTORY_KEEP steps,
// the others fewer when the browser's storage is short
let saveTimer = null;
function saveSession() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    stashTab();
    const pack = (t, keep) => {
      const h = t.hist.toJSON();
      if (h.items.length > keep) { const cut = h.items.length - keep; h.items = h.items.slice(cut); h.at = Math.max(0, h.at - cut); }
      return { doc: Object.assign({}, t.doc), history: h };
    };
    for (const keep of [HISTORY_KEEP, 40, 1]) {
      const out = { v: 2, active, tabs: tabs.map((t, k) => pack(t, k === active ? Math.max(keep, 1) : Math.min(keep, 40))) };
      if (writeJson(SESSION_KEY2, out)) { try { localStorage.removeItem(SESSION_KEY); } catch (e) { /* ignore */ } return; }
    }
  }, 250);
}
function tabFrom(s) {
  if (!s || !s.doc || !Array.isArray(s.doc.hull) || !Array.isArray(s.doc.rows)) return null;
  const h = E.History.from(s.history, HISTORY_KEEP);
  if (!h) return null;
  const d = s.doc;
  h.items.forEach((it) => { if (!it.state.rows) it.state.rows = d.rows.map((r) => Object.assign({}, r)); });   // (saved before room list edits)
  if (E.rooms({ rows: h.state.rows }).length !== h.state.pos.length) return null;
  d.state = E.cloneState(h.state);
  if (!d.origin) d.origin = { state: E.cloneState(h.items[0].state) };
  return { doc: d, hist: h, sel: [], lastScored: null, id: ++tabSeq };
}
function restoreSession() {
  const s2 = readJson(SESSION_KEY2), s1 = readJson(SESSION_KEY);
  const list = s2 && Array.isArray(s2.tabs) ? s2.tabs : s1 ? [s1] : [];
  tabs = list.map(tabFrom).filter(Boolean).slice(0, TABS_MAX);
  if (!tabs.length) return false;
  active = -1;
  showTab(Math.max(0, Math.min(tabs.length - 1, s2 ? +s2.active || 0 : 0)), true);
  say(`Back to ${doc.name}${tabs.length > 1 ? ` and ${tabs.length - 1} more tab${tabs.length > 2 ? "s" : ""}` : ""} (your edits are kept in this browser).`);
  return true;
}

// ---------------------------------------------------------------- drawing
let liveState = null;      // the state shown while dragging (null = doc.state)
function render() {
  const svg = $("canvas");
  if (!doc) { svg.innerHTML = ""; return; }
  const st = liveState || doc.state, W = doc.hull[0].length, H = doc.hull.length, T = TILE;
  svg.setAttribute("viewBox", `0 0 ${W * T} ${H * T}`);
  applyZoom();
  const p = [];
  p.push(`<rect width="${W * T}" height="${H * T}" fill="#060912"/>`);
  if (svg.dataset.hull !== doc.hull.join("/")) hullLayer = hullSvg(doc.hull);
  svg.dataset.hull = doc.hull.join("/");
  p.push(hullLayer);
  // armor and bonus rooms: the engine's, for this very layout; else faded from the last score (on free tiles only)
  const now = scoredNow(), lay = now ? now.layout : lastScored;
  if (armorPrev && (!now || liveState)) {
    // auto armor preview: where the engine would put armor on the layout as it is now (EditorCore.armorPreview)
    const pv = E.armorPreview(doc, base, st);
    p.push(`<g class="engine preview" pointer-events="none">`);
    pv.tiles.forEach(([x, y]) => p.push(`<rect class="armorprev" x="${x * T + 3}" y="${y * T + 3}" width="${T - 6}" height="${T - 6}"/>`));
    p.push("</g>");
  } else if (lay && lay.width === W && lay.height === H) {
    const occ = E.occupancy(Object.assign({}, doc, { state: st }), rs);
    const free = (x, y) => now || (!occ.tiles.has(x + "," + y) && !occ.lifts.has(x + "," + y) && !occ.vents.has(x + "," + y));
    p.push(`<g class="engine${now ? "" : " stale"}" pointer-events="none">`);
    lay.bonus.forEach((b) => { if (now) p.push(`<rect x="${b.x * T + 1}" y="${b.y * T + 1}" width="${b.w * T - 2}" height="${b.h * T - 2}" fill="${b.w === 2 && b.h === 2 ? "#7cc576" : "#3f9b57"}" fill-opacity=".55"><title>${esc(b.name)} (placed by the engine)</title></rect>`); });
    lay.armor.forEach(([x, y]) => { if (free(x, y)) p.push(`<rect x="${x * T + 2}" y="${y * T + 2}" width="${T - 4}" height="${T - 4}" fill="#e6b93c" stroke="#8a6a14" stroke-width="2"/>`); });
    p.push("</g>");
  }
  const bad = new Set();
  const probs = liveState ? E.problems(Object.assign({}, doc, { state: st }), E.problemOpts(base)) : shownProblems;
  E.blocking(probs).forEach((q) => { q.rooms.forEach((i) => bad.add("room" + i)); q.lifts.forEach((i) => bad.add("lift" + i)); q.vents.forEach((i) => bad.add("vent" + i)); });
  const isSel = (t, i) => sel.some((s) => s.type === t && s.i === i);
  p.push('<g class="rooms">');
  st.pos.forEach(([x, y], i) => {
    const r = rs[i], fill = r.color, rx = x * T + 1, ry = y * T + 1, w = r.w * T - 2, h = r.h * T - 2;
    const cls = "pc room" + (isSel("room", i) ? " sel" : "") + (bad.has("room" + i) ? " bad" : "");
    p.push(`<g class="${cls}" data-t="room" data-i="${i}"><title>${esc(r.name)} [${esc(r.catLabel)}] (${r.w}x${r.h}) at ${x}, ${y}</title>` +
      `<rect x="${rx}" y="${ry}" width="${w}" height="${h}" fill="${fill}"/>` +
      `<rect x="${rx}" y="${ry}" width="${w}" height="3" fill="#fff" fill-opacity=".28"/><rect x="${rx}" y="${ry + h - 3}" width="${w}" height="3" fill="#000" fill-opacity=".35"/>` +
      `<text x="${(x + r.w / 2) * T}" y="${(y + r.h / 2) * T + 5}" text-anchor="middle" fill="${inkOn(fill)}" font-size="13" font-weight="600">${esc(E.roomShort(r))}</text>` +
      `<rect class="ol" x="${rx + 1}" y="${ry + 1}" width="${w - 2}" height="${h - 2}" fill="none"/></g>`);
  });
  p.push("</g><g class=\"lifts\">");
  st.lifts.forEach(([x, y0, y1], i) => {
    const cls = "pc lift" + (isSel("lift", i) ? " sel" : "") + (bad.has("lift" + i) ? " bad" : "");
    p.push(`<g class="${cls}" data-t="lift" data-i="${i}"><title>Lift x=${x}, y ${y0}-${y1}</title>` +
      `<rect x="${x * T + 3}" y="${y0 * T}" width="${T - 6}" height="${(y1 - y0 + 1) * T}" fill="#38c6d9"/>` +
      `<rect class="ol" x="${x * T + 2}" y="${y0 * T + 1}" width="${T - 4}" height="${(y1 - y0 + 1) * T - 2}" fill="none"/>` +
      (isSel("lift", i) && sel.length === 1 ? `<rect class="handle" data-end="top" x="${x * T + 4}" y="${y0 * T - 5}" width="${T - 8}" height="10"/><rect class="handle" data-end="bottom" x="${x * T + 4}" y="${(y1 + 1) * T - 5}" width="${T - 8}" height="10"/>` : "") + "</g>");
  });
  p.push("</g><g class=\"vents\">");
  st.vents.forEach(([x, y], i) => {
    const cls = "pc vent" + (isSel("vent", i) ? " sel" : "") + (bad.has("vent" + i) ? " bad" : "");
    p.push(`<g class="${cls}" data-t="vent" data-i="${i}"><title>Vent ${x}, ${y}</title><rect x="${x * T + 4}" y="${y * T + 4}" width="${T - 8}" height="${T - 8}" fill="#f5f5f5"/>` +
      `<rect class="ol" x="${x * T + 2}" y="${y * T + 2}" width="${T - 4}" height="${T - 4}" fill="none"/></g>`);
  });
  p.push("</g>");
  if (diffOn && doc.origin && !liveState) p.push(diffSvg());
  if (heat && heat.key === curKey() && !liveState) p.push(heatSvg());
  if (ghost) p.push(ghost);
  if (stampArmed && !liveState) p.push(stampSvg());
  p.push('<g id="hl" pointer-events="none"></g>');
  svg.innerHTML = p.join("");
  if (hlMarks) highlight(hlMarks);
}
let hullLayer = "", ghost = "";
function hullSvg(hull) {
  const T = TILE, p = ['<g class="hull" pointer-events="none">'];
  hull.forEach((row, y) => [...row].forEach((c, x) => {
    if (c === ".") return;
    p.push(`<rect x="${x * T}" y="${y * T}" width="${T}" height="${T}" fill="${c === "r" ? "#3a6db5" : "#2a3560"}" stroke="#10172b" stroke-width="1"/>`);
  }));
  p.push("</g>");
  return p.join("");
}
function applyZoom() {
  const svg = $("canvas"), wrap = $("canvasWrap");
  if (!doc) return;
  const W = doc.hull[0].length * TILE, H = doc.hull.length * TILE;
  wrap.classList.toggle("fit", !zoom);
  if (!zoom) { svg.removeAttribute("width"); svg.removeAttribute("height"); svg.style.width = ""; }
  else { svg.setAttribute("width", Math.round(W * zoom)); svg.setAttribute("height", Math.round(H * zoom)); svg.style.width = Math.round(W * zoom) + "px"; }
  $("zoomFit").setAttribute("aria-pressed", String(!zoom));
}
function setZoom(z) {
  if (!doc) return;
  const wrap = $("canvasWrap"), W = doc.hull[0].length * TILE;
  const fitZ = Math.max(0.2, (wrap.clientWidth - 4) / W);
  const cur = zoom || fitZ;
  if (z === "in") z = cur * 1.25; else if (z === "out") z = cur / 1.25;
  zoom = z === 0 ? 0 : Math.max(Math.min(fitZ, 0.4), Math.min(4, z));
  if (zoom && Math.abs(zoom - fitZ) < 0.02) zoom = 0;
  applyZoom();
}
// outline what a suggested edit moves (js/app.js highlight): dashed gold where it is, blue where it goes
let hlMarks = null;
function highlight(marks) {
  hlMarks = marks;
  const g = $("canvas").querySelector("#hl");
  if (!g) return;
  g.innerHTML = "";
  if (!marks || !marks.length) return;
  const T = TILE, p = [`<rect width="${doc.hull[0].length * T}" height="${doc.hull.length * T}" fill="#000" fill-opacity=".45"/>`];
  marks.forEach((m) => {
    const to = m.what === "to", bad = m.what === "bad", c = bad ? "#ff5a5a" : to ? "#5cc8ff" : "#ffd65c";
    p.push(`<rect x="${m.x * T + 2}" y="${m.y * T + 2}" width="${m.w * T - 4}" height="${m.h * T - 4}" fill="${c}" fill-opacity="${to ? ".35" : bad ? ".3" : ".12"}" stroke="${c}" stroke-width="4"${to ? "" : ' stroke-dasharray="7 5"'}/>`);
  });
  g.innerHTML = p.join("");
}

// ---------------------------------------------------------------- the panels
function pieceName(p) {
  if (p.type === "room") { const r = rs[p.i], [x, y] = doc.state.pos[p.i]; return `${r.name} (${r.w}x${r.h}) at ${x}, ${y}`; }
  if (p.type === "lift") { const [x, y0, y1] = doc.state.lifts[p.i]; return `Lift at x=${x}, y ${y0}-${y1}`; }
  const [x, y] = doc.state.vents[p.i]; return `Vent at ${x}, ${y}`;
}
function updateSelInfo() {
  const n = $("selInfo");
  if (!doc) { n.textContent = ""; return; }
  n.textContent = !sel.length ? "Nothing selected. Click or tap a room, lift or vent (or press ] on the layout)." :
    sel.length === 1 ? "Selected: " + pieceName(sel[0]) + "." : `Selected: ${sel.length} pieces (${sel.slice(0, 3).map(pieceName).join("; ")}${sel.length > 3 ? "; ..." : ""}).`;
}
function updateButtons() {
  const on = !!doc;
  $("undoBtn").disabled = !on || !hist.canUndo;
  $("redoBtn").disabled = !on || !hist.canRedo;
  $("undoBtn").textContent = on && hist.canUndo ? `Undo (${hist.at})` : "Undo";
  const rooms = sel.filter((p) => p.type === "room");
  $("swapBtn").disabled = !(rooms.length === 2 && sel.length === 2);
  $("delBtn").disabled = !sel.length;
  $("copyDeckBtn").disabled = !roomsOf(sel).length;
  $("roomAdd").disabled = !on;
  $("roomChange").disabled = !(sel.length === 1 && sel[0].type === "room");
  $("addLiftBtn").disabled = $("addVentBtn").disabled = !on;
  if (!drag) $("liftBar").hidden = !(sel.length === 1 && sel[0].type === "lift");   // not mid-drag: showing it would shift the canvas under the pointer
  ["copyBtn", "dlJsonBtn", "dlPngBtn", "shareBtn"].forEach((id) => { $(id).disabled = !on; });
  $("suggBtn").disabled = !on || Tools.busy("edits");
  $("mirrorBtn").disabled = $("mirrorDeckBtn").disabled = !on || !sel.length;
  $("alignBtn").disabled = !on || rooms.length < 2;
  $("spreadBtn").disabled = !on || rooms.length < 3;
  $("stampSave").disabled = !on || !rooms.length;
  renderWhat();
  updateSelInfo();
}
function renderProblems() {
  const box = $("problems");
  box.replaceChildren();
  if (!doc || !shownProblems.length) return;
  const block = E.blocking(shownProblems);
  const n = el("div", { class: block.length ? "note bad" : "note warn" });
  n.append(el("div", { text: block.length ? `Not legal (${block.length} problem${block.length > 1 ? "s" : ""}), so the engine cannot score it yet:` : "Note:" }));
  const ul = el("ul");
  shownProblems.slice(0, 8).forEach((q) => {
    const li = el("li", { text: q.text });
    const target = q.rooms.length ? { type: "room", i: q.rooms[0] } : q.lifts.length ? { type: "lift", i: q.lifts[0] } : q.vents.length ? { type: "vent", i: q.vents[0] } : null;
    if (target) {
      const b = el("button", { type: "button", class: "linkbtn", text: "select" });
      b.onclick = () => { sel = [target]; render(); updateButtons(); $("canvas").focus({ preventScroll: true }); };
      li.append(" ", b);
    }
    ul.append(li);
  });
  if (shownProblems.length > 8) ul.append(el("li", { text: `... and ${shownProblems.length - 8} more.` }));
  n.append(ul);
  box.append(n);
}
// score, its change since the step before, the terms and a few numbers
function prevScored() {
  // the nearest earlier history step with a known score
  for (let k = hist.at - 1; k >= 0; k--) { const c = cache.get(key(hist.items[k].state, doc.armor)); if (c && c.layout) return c; }
  return null;
}
function refreshScore() {
  const big = $("scoreBig"), dl = $("scoreDelta");
  const tbl = $("terms"), stats = $("edStats");
  if (!doc) { big.textContent = "-"; dl.textContent = ""; tbl.replaceChildren(); stats.replaceChildren(); updateSend(); return; }
  const c = cache.get(curKey());
  const block = E.blocking(shownProblems);
  const msg = $("engineMsg");
  if (!Engine.failed && Engine.ready) {
    msg.className = "muted";
    msg.textContent = c && c.error ? c.error : block.length ? "Not legal: fix the problems marked in red to score it." : c && !c.layout ? "The engine says this layout is not legal (see the problems below the layout)." :
      c ? "" : "Scoring...";
    if (c && c.error) msg.className = "note warn";
  }
  if (c && c.layout) {
    const s = scoreOf(c), pv = prevScored();
    big.textContent = s.toFixed(1);
    big.classList.remove("stale");
    const d = pv ? s - scoreOf(pv) : null;
    dl.textContent = d == null ? "" : signed(d) + " since the step before";
    dl.className = "delta" + (d == null || Math.abs(d) < 0.05 ? "" : d > 0 ? " up" : " down");
    renderTerms(c, pv);
    renderStats(c.layout);
  } else {
    big.classList.add("stale");
    dl.textContent = block.length || (c && !c.layout) ? "not legal" : "scoring...";
    dl.className = "delta";
    if (!(c && c.layout)) tbl.querySelectorAll("td").forEach((td) => td.classList.add("stale"));
  }
  // engine problems the instant check did not see (it should not happen; the engine's word counts)
  if (c && c.problems && c.problems.length) {
    const known = new Set(shownProblems.map((q) => q.text));
    const extra = c.problems.filter((t) => !known.has(t));
    if (extra.length) {
      const n = el("div", { class: c.layout ? "note warn" : "note bad" }, el("div", { text: "The engine says:" }), el("ul", {}, ...extra.map((t) => el("li", { text: t }))));
      $("problems").append(n);
    }
  }
  updateSend();
}
function renderTerms(c, pv) {
  const tbl = $("terms");
  const before = new Map(((pv && pv.terms) || []).map((t) => [t[0], t[2]]));
  const head = el("tr", {}, el("th", { text: "Term", scope: "col" }), el("th", { class: "num", text: "Points", scope: "col" }), el("th", { class: "num", text: "Change", scope: "col" }));
  const rows = [head];
  (c.terms || []).forEach(([k, label, v]) => {
    const b = before.get(k);
    if (Math.abs(v) < 0.005 && !(b && Math.abs(b) >= 0.005)) return;
    const d = b == null ? null : v - b;
    rows.push(el("tr", {}, el("td", { text: label }), el("td", { class: "num", text: fmt(v) }),
      el("td", { class: "num " + (d == null || Math.abs(d) < 0.05 ? "" : d > 0 ? "up" : "down"), text: d == null ? "" : signed(d) })));
  });
  const s = scoreOf(c);
  rows.push(el("tr", { class: "total" }, el("th", { text: "Score", scope: "row" }), el("td", { class: "num", text: s.toFixed(1) }), el("td", { class: "num", text: pv ? signed(s - scoreOf(pv)) : "" })));
  tbl.replaceChildren(...rows);
}
function renderStats(l) {
  const s = l.stats, box = $("edStats");
  const items = [
    ["Armor placed", s.armor_wanted ? `${s.armor_tiles} / ${s.armor_wanted}` : s.armor_tiles, s.armor_wanted > s.armor_tiles],
    ["Combat rooms with no armor", s.combat_rooms_without_armor, s.combat_rooms_without_armor > 0],
    ["Unreachable room pairs", s.unreachable_pairs, s.unreachable_pairs > 0],
    ["Average travel", s.avg_travel.toFixed(1)],
    ["Lifts / vents (unlinked)", `${s.lifts} / ${s.vents} (${s.vents_unlinked})`, s.vents_unlinked > 0],
    ["Bonus rooms", `${s.bonus_3x2 || 0} 3x2, ${s.bonus_2x2 || 0} 2x2`],
  ];
  if (armorPrev && l.armor && l.armor.length) {
    const eng = new Set(l.armor.map(([x, y]) => x + "," + y)), pv = E.armorPreview(doc, base).tiles;
    const same = pv.filter(([x, y]) => eng.has(x + "," + y)).length;
    items.push(["Armor preview tiles where the engine put armor", `${same} / ${l.armor.length}`, same < Math.min(pv.length, l.armor.length)]);
  }
  box.replaceChildren(...items.map(([k, v, w]) => el("div", { class: "stat" + (w ? " warn" : "") }, el("b", { text: String(v) }), document.createTextNode(k))));
}
function renderHistory() {
  const ol = $("history");
  if (!doc) { ol.replaceChildren(); return; }
  const items = hist.items.map((it, k) => {
    const c = cache.get(key(it.state, doc.armor));
    let d = "";
    if (k > 0 && c && c.layout) { const p = cache.get(key(hist.items[k - 1].state, doc.armor)); if (p && p.layout) d = signed(scoreOf(c) - scoreOf(p)); }
    const b = el("button", { type: "button", class: "linkbtn" + (k === hist.at ? " cur" : "") + (k > hist.at ? " redo" : ""), "aria-current": k === hist.at ? "step" : null },
      el("span", { class: "hl", text: it.label }), el("span", { class: "hd" + (d.startsWith("+") ? " up" : d.startsWith("-") ? " down" : ""), text: d }));
    b.onclick = () => { goTo(hist.go(k)); say(`Back to step ${k}: ${it.label}.`); };
    return el("li", {}, b);
  });
  ol.replaceChildren(...items);
  const cur = ol.querySelector(".cur");
  if (cur && ol.scrollHeight > ol.clientHeight) ol.scrollTop = Math.max(0, cur.parentElement.offsetTop - ol.clientHeight / 2);
}
let sayTimer = null;
function say(t) {
  const n = $("selInfo");
  n.textContent = t;
  clearTimeout(sayTimer);
  sayTimer = setTimeout(updateSelInfo, 5000);
}

// ---------------------------------------------------------------- editing helpers
const W_ = () => doc.hull[0].length, H_ = () => doc.hull.length;
// move the selection by whole tiles, kept inside the hull grid
function clampDelta(state, pieces, dx, dy) {
  let lo = -Infinity, hi = Infinity, lo2 = -Infinity, hi2 = Infinity;
  pieces.forEach((p) => {
    let x, y, w, h;
    if (p.type === "room") { [x, y] = state.pos[p.i]; w = rs[p.i].w; h = rs[p.i].h; }
    else if (p.type === "lift") { const l = state.lifts[p.i]; x = l[0]; y = l[1]; w = 1; h = l[2] - l[1] + 1; }
    else { [x, y] = state.vents[p.i]; w = h = 1; }
    lo = Math.max(lo, -x); hi = Math.min(hi, W_() - w - x); lo2 = Math.max(lo2, -y); hi2 = Math.min(hi2, H_() - h - y);
  });
  return [Math.max(lo, Math.min(hi, dx)), Math.max(lo2, Math.min(hi2, dy))];
}
function moveSel(state, pieces, dx, dy) {
  let s = E.cloneState(state);
  pieces.forEach((p) => {
    if (p.type === "room") s = E.moveRooms(s, [p.i], dx, dy);
    else if (p.type === "lift") s = E.moveLift(s, p.i, dx, dy);
    else s = E.moveVent(s, p.i, dx, dy);
  });
  return s;
}
const stepText = (dx, dy) => [dx ? `${Math.abs(dx)} ${dx > 0 ? "right" : "left"}` : "", dy ? `${Math.abs(dy)} ${dy > 0 ? "down" : "up"}` : ""].filter(Boolean).join(", ");
function moveLabel(pieces, dx, dy) {
  const what = pieces.length === 1 ? (pieces[0].type === "room" ? rs[pieces[0].i].name : pieces[0].type === "lift" ? `the lift at x=${doc.state.lifts[pieces[0].i][0]}` : `the vent at ${doc.state.vents[pieces[0].i].join(", ")}`) : `${pieces.length} pieces`;
  return `Move ${what} ${stepText(dx, dy)}`;
}
function nudge(dx, dy) {
  if (!sel.length) return;
  const [cx, cy] = clampDelta(doc.state, sel, dx, dy);
  if (!cx && !cy) { say("At the edge of the hull grid."); return; }
  if (commit(moveSel(doc.state, sel, cx, cy), moveLabel(sel, cx, cy))) offerShove(roomsOf(sel));
}
function resizeSelLift(dTop, dBottom) {
  const p = sel[0];
  if (!p || p.type !== "lift") return;
  const [x, y0, y1] = doc.state.lifts[p.i];
  const n0 = y0 + dTop, n1 = y1 + dBottom;
  if (n0 < 0 || n1 >= H_()) { say("At the edge of the hull grid."); return; }
  if (n1 - n0 < 1) { say("A lift needs at least 2 tiles (Remove takes it away)."); return; }
  commit(E.setLift(doc.state, p.i, x, n0, n1), `${n1 - n0 > y1 - y0 ? "Lengthen" : "Shorten"} the lift at x=${x} (y ${n0}-${n1})`);
}
function swapSel() {
  const rooms = sel.filter((p) => p.type === "room");
  if (rooms.length !== 2) { say("Select two rooms to swap (Shift+click the second one)."); return; }
  const [a, b] = rooms.map((p) => p.i);
  if (commit(E.swapRooms(doc.state, rs, a, b), `Swap ${rs[a].name} with ${rs[b].name}`)) offerShove([a, b]);
}
function removeSel() {
  const lifts = sel.filter((p) => p.type === "lift").map((p) => p.i).sort((a, b) => b - a);
  const vents = sel.filter((p) => p.type === "vent").map((p) => p.i).sort((a, b) => b - a);
  const roomsSel = sel.filter((p) => p.type === "room").map((p) => p.i).sort((a, b) => b - a);
  if (!lifts.length && !vents.length && !roomsSel.length) { say("Select a room, lift or vent to remove it."); return; }
  let s = doc.state;
  const what = [];
  lifts.forEach((i) => { what.push(`the lift at x=${s.lifts[i][0]}`); s = E.removeLift(s, i); });
  vents.forEach((i) => { what.push(`the vent at ${s.vents[i].join(", ")}`); s = E.removeVent(s, i); });
  // rooms leave the room list too (highest index first: removing a room renumbers only the rooms after it)
  let d = Object.assign({}, doc, { state: s });
  roomsSel.forEach((i) => { what.push(E.rooms(d)[i].name); const r = E.removeRoom(d, i); d = Object.assign({}, d, { rows: r.state.rows, state: r.state }); });
  sel = [];
  commit(d.state, "Remove " + (what.length > 3 ? `${what.length} pieces` : what.join(" and ")));
}
function selCenter() {
  if (!sel.length) return [Math.floor(W_() / 2), Math.floor(H_() / 2)];
  const p = sel[0];
  if (p.type === "room") { const [x, y] = doc.state.pos[p.i]; return [x + rs[p.i].w, y]; }
  if (p.type === "lift") return [doc.state.lifts[p.i][0] + 2, doc.state.lifts[p.i][1]];
  return [doc.state.vents[p.i][0] + 2, doc.state.vents[p.i][1]];
}
function addPiece(what) {
  if (!doc) return;
  const [nx, ny] = selCenter();
  const spot = E.freeSpot(doc, what, nx, ny, 3) || (what === "lift" ? E.freeSpot(doc, what, nx, ny, 2) : null);
  if (!spot) { say(`No free spot for a ${what} on this hull.`); return; }
  if (what === "lift") {
    if (commit(E.addLift(doc.state, spot[0], spot[1], spot[2]), `Add a lift at x=${spot[0]}, y ${spot[1]}-${spot[2]}`)) { sel = [{ type: "lift", i: doc.state.lifts.length - 1 }]; render(); updateButtons(); }
  } else if (commit(E.addVent(doc.state, spot[0], spot[1]), `Add a vent at ${spot[0]}, ${spot[1]}`)) { sel = [{ type: "vent", i: doc.state.vents.length - 1 }]; render(); updateButtons(); }
}
// ] / [ : the next / previous piece (rooms, then lifts, then vents)
function cycle(dir) {
  const all = [...doc.state.pos.map((_, i) => ({ type: "room", i })), ...doc.state.lifts.map((_, i) => ({ type: "lift", i })), ...doc.state.vents.map((_, i) => ({ type: "vent", i }))];
  if (!all.length) return;
  const k = sel.length ? all.findIndex((p) => p.type === sel[sel.length - 1].type && p.i === sel[sel.length - 1].i) : -1;
  const n = all[(k + dir + all.length) % all.length];
  sel = [n];
  render(); updateButtons();
  say("Selected: " + pieceName(n) + ".");
}

// ---------------------------------------------------------------- mouse / touch
let drag = null;
function svgPoint(e) {
  const svg = $("canvas"), pt = svg.createSVGPoint();
  pt.x = e.clientX; pt.y = e.clientY;
  const m = svg.getScreenCTM();
  return m ? pt.matrixTransform(m.inverse()) : { x: 0, y: 0 };
}
function onDown(e) {
  if (!doc || (e.button != null && e.button !== 0)) return;
  const svg = $("canvas");
  const pt = svgPoint(e), tx = Math.floor(pt.x / TILE), ty = Math.floor(pt.y / TILE);
  const g = e.target.closest ? e.target.closest(".pc") : null;
  const add = e.shiftKey || e.ctrlKey || e.metaKey || multi;
  if (hlMarks) highlight(null);
  // a stamp picked in the Stamps panel: a tap puts it at the nearest legal spot
  if (stampArmed) { drag = { mode: "stamp", tx, ty, x0: e.clientX, y0: e.clientY, id: e.pointerId }; return; }
  // a What if square: move the room there (on release, if the pointer did not wander off)
  if (e.target.classList && e.target.classList.contains("hc")) {
    drag = { mode: "heat", q: +e.target.dataset.q, x0: e.clientX, y0: e.clientY, id: e.pointerId };
    return;
  }
  // a lift's end bar: make the lift longer or shorter
  if (e.target.classList && e.target.classList.contains("handle")) {
    const i = sel[0].i;
    drag = { mode: "resize", end: e.target.dataset.end, i, orig: doc.state.lifts[i].slice(), id: e.pointerId };
    svg.setPointerCapture(e.pointerId); e.preventDefault(); return;
  }
  if (tool === "vent") {
    drag = { mode: "tap-vent", tx, ty, x0: e.clientX, y0: e.clientY, id: e.pointerId };
    return;
  }
  if (tool === "lift" && !g) {
    if (!E.freeTile(doc.hull, tx, ty)) { say("A lift goes on a free hull tile (not on resource space)."); return; }
    drag = { mode: "draw-lift", x: tx, y0: ty, y1: ty, id: e.pointerId };
    svg.setPointerCapture(e.pointerId); e.preventDefault(); showDrawLift(); return;
  }
  // the top or bottom end of any lift (the outer third of its end tile): resize it
  if (g && g.dataset.t === "lift" && tool === "select" && !add) {
    const i = +g.dataset.i, [lx, y0, y1] = doc.state.lifts[i], fy = pt.y / TILE;
    const end = fy - y0 < 0.34 ? "top" : y1 + 1 - fy < 0.34 ? "bottom" : null;
    if (end) {
      sel = [{ type: "lift", i }];
      drag = { mode: "resize", end, i, orig: [lx, y0, y1], id: e.pointerId };
      svg.setPointerCapture(e.pointerId); e.preventDefault(); render(); updateButtons(); return;
    }
  }
  if (g) {
    const p = { type: g.dataset.t, i: +g.dataset.i };
    const inSel = sel.some((s) => s.type === p.type && s.i === p.i);
    if (add) {
      sel = inSel ? sel.filter((s) => !(s.type === p.type && s.i === p.i)) : sel.concat([p]);
      render(); updateButtons(); return;
    }
    if (!inSel) sel = [p];
    drag = { mode: "move", pieces: sel.slice(), sx: pt.x, sy: pt.y, dx: 0, dy: 0, id: e.pointerId };
    svg.setPointerCapture(e.pointerId);
    e.preventDefault();
    render(); updateButtons();
    $("canvas").focus({ preventScroll: true });
    return;
  }
  // empty spot: a box selection with the mouse (touch scrolls the picture instead)
  if (e.pointerType === "mouse" || e.pointerType === "pen") {
    drag = { mode: "box", sx: pt.x, sy: pt.y, ex: pt.x, ey: pt.y, add, id: e.pointerId };
    svg.setPointerCapture(e.pointerId);
    e.preventDefault();
  } else drag = { mode: "tap-empty", x0: e.clientX, y0: e.clientY, id: e.pointerId };
}
function onMove(e) {
  if (stampArmed && !stampDrag && (!drag || drag.mode === "stamp") && e.pointerType === "mouse") { stampOver(e); return; }
  if (!drag || e.pointerId !== drag.id) return;
  const pt = svgPoint(e);
  if (drag.mode === "move") {
    let dx = Math.round((pt.x - drag.sx) / TILE), dy = Math.round((pt.y - drag.sy) / TILE);
    [dx, dy] = clampDelta(doc.state, drag.pieces, dx, dy);
    if (dx === drag.dx && dy === drag.dy) return;
    drag.dx = dx; drag.dy = dy;
    liveState = moveSel(doc.state, drag.pieces, dx, dy);
    // rooms in the way: where a shove would put them (offered after the drop)
    ghost = (dx || dy) ? shovePreview(liveState, drag.pieces) : "";
    const one = drag.pieces.length === 1 && drag.pieces[0].type === "lift" ? liveState.lifts[drag.pieces[0].i] : null;
    if (one) ghost += liftGhost(liveState, one[0], one[1], one[2], null, false);
    render();
    $("selInfo").textContent = one ? liftNote(liveState, one[0], one[1], one[2], false) :
      (dx || dy) ? moveLabel(drag.pieces, dx, dy) + (ghost ? " (rooms in the way: drop, then Shove moves them to the dashed spots)" : "") : "";
  } else if (drag.mode === "resize") {
    const [x, n0, n1, snapped] = resizeEnds(drag, pt);
    liveState = E.setLift(doc.state, drag.i, x, n0, n1);
    ghost = liftGhost(liveState, x, n0, n1, drag.end, snapped);
    render();
    $("selInfo").textContent = liftNote(liveState, x, n0, n1, snapped);
  } else if (drag.mode === "draw-lift") {
    drag.y1 = Math.max(0, Math.min(H_() - 1, Math.floor(pt.y / TILE)));
    showDrawLift();
  } else if (drag.mode === "box") {
    drag.ex = pt.x; drag.ey = pt.y;
    const [x, y, w, h] = [Math.min(drag.sx, drag.ex), Math.min(drag.sy, drag.ey), Math.abs(drag.ex - drag.sx), Math.abs(drag.ey - drag.sy)];
    ghost = `<rect class="marquee" x="${x}" y="${y}" width="${w}" height="${h}"/>`;
    render();
  }
}
function showDrawLift() {
  const a = Math.min(drag.y0, drag.y1), b = Math.max(drag.y0, drag.y1, a + 1);
  const st = E.addLift(doc.state, drag.x, a, b);
  ghost = `<rect class="ghostlift" x="${drag.x * TILE + 3}" y="${a * TILE}" width="${TILE - 6}" height="${(b - a + 1) * TILE}"/>` + liftGhost(st, drag.x, a, b, null, false);
  render();
  $("selInfo").textContent = "New " + liftNote(st, drag.x, a, b, false).replace(/^Lift/, "lift");
}
// a lift end being dragged: the row under the pointer, snapped to a deck floor (a room's bottom row beside the lift)
// when one is within a tile, kept 2+ tiles long and inside the grid. [x, y0, y1, snapped]
function resizeEnds(d, pt) {
  const [x, y0, y1] = d.orig;
  let y = d.end === "top" ? Math.round(pt.y / TILE) : Math.round(pt.y / TILE) - 1;
  const info = E.liftInfo(doc, doc.state, x, y0, y1), raw = y;
  y = info.snapTo(y, 1);
  const n0 = d.end === "top" ? Math.max(0, Math.min(y1 - 1, y)) : y0, n1 = d.end === "bottom" ? Math.min(H_() - 1, Math.max(y0 + 1, y)) : y1;
  return [x, n0, n1, y !== raw];
}
// snap feedback: each end green when it is beside a deck floor, orange when the engine would cut it off; the floors it
// reaches get a tick
function liftGhost(state, x, y0, y1, end, snapped) {
  const T = TILE, info = E.liftInfo(doc, state, x, y0, y1), p = [];
  const bar = (y, ok, top) => p.push(`<rect class="liftend ${ok ? "ok" : "warn"}${snapped && (end === (top ? "top" : "bottom")) ? " snap" : ""}" x="${x * T - 4}" y="${(top ? y : y + 1) * T - 3}" width="${T + 8}" height="6"/>`);
  bar(y0, info.topOk, true); bar(y1, info.bottomOk, false);
  info.decks.forEach((y) => p.push(`<rect class="liftdeck" x="${x * T + T / 2 - 4}" y="${y * T + T / 2 - 4}" width="8" height="8"/>`));
  const bad = E.blocking(E.problems(Object.assign({}, doc, { state }), E.problemOpts(base))).some((q) => q.lifts.length && q.text.includes(`x=${x}`));
  if (bad) p.push(`<rect class="liftbad" x="${x * T + 1}" y="${y0 * T}" width="${T - 2}" height="${(y1 - y0 + 1) * T}"/>`);
  return p.join("");
}
function liftNote(state, x, y0, y1, snapped) {
  const info = E.liftInfo(doc, state, x, y0, y1);
  const ends = info.topOk && info.bottomOk ? "both ends beside a deck floor" :
    `the ${!info.topOk && !info.bottomOk ? "top and bottom ends are" : !info.topOk ? "top end is" : "bottom end is"} beside no room's floor (the engine's search would cut ${!info.topOk && !info.bottomOk ? "them" : "it"} off)`;
  return `Lift at x=${x}, y ${y0}-${y1} (${y1 - y0 + 1} tiles${snapped ? ", snapped to a deck floor" : ""}): reaches ${info.decks.length} deck${info.decks.length === 1 ? "" : "s"}, ${ends}.`;
}
function onUp(e) {
  if (!drag || e.pointerId !== drag.id) return;
  const d = drag;
  drag = null; liveState = null; ghost = "";
  if (d.mode === "move") {
    if (d.dx || d.dy) { if (commit(moveSel(doc.state, d.pieces, d.dx, d.dy), moveLabel(d.pieces, d.dx, d.dy))) offerShove(roomsOf(d.pieces)); }
    else { render(); updateButtons(); }
  } else if (d.mode === "heat") {
    if (Math.hypot(e.clientX - d.x0, e.clientY - d.y0) < 10) heatApply(d.q);
  } else if (d.mode === "stamp") {
    if (Math.hypot(e.clientX - d.x0, e.clientY - d.y0) > 10 || !stampArmed) return;
    const s = stampArmed.stamp, h = stampAt(s, d.tx, d.ty);
    if (h.ok) placeStamp(s, h.x, h.y); else { stampHover = h; render(); say(`${s.name} cannot go there: ${h.reason} Tap a green corner, or press Escape.`); }
  } else if (d.mode === "resize") {
    const [x, n0, n1] = resizeEnds(d, svgPoint(e));
    const [, y0, y1] = d.orig;
    if (n0 === y0 && n1 === y1) { render(); updateButtons(); return; }
    if (!commit(E.setLift(doc.state, d.i, x, n0, n1), `${n1 - n0 > y1 - y0 ? "Lengthen" : "Shorten"} the lift at x=${x} (y ${n0}-${n1})`)) render();
  } else if (d.mode === "draw-lift") {
    const a = Math.min(d.y0, d.y1), b = Math.max(d.y0, d.y1, a + 1);
    if (commit(E.addLift(doc.state, d.x, a, b), `Add a lift at x=${d.x}, y ${a}-${b}`)) { sel = [{ type: "lift", i: doc.state.lifts.length - 1 }]; render(); updateButtons(); } else render();
  } else if (d.mode === "box") {
    const x0 = Math.min(d.sx, d.ex) / TILE, x1 = Math.max(d.sx, d.ex) / TILE, y0 = Math.min(d.sy, d.ey) / TILE, y1 = Math.max(d.sy, d.ey) / TILE;
    const hit = (x, y, w, h) => x < x1 && x + w > x0 && y < y1 && y + h > y0;
    const box = (x1 - x0) * (y1 - y0) > 0.05;
    const got = !box ? [] : [
      ...doc.state.pos.map(([x, y], i) => (hit(x, y, rs[i].w, rs[i].h) ? { type: "room", i } : null)),
      ...doc.state.lifts.map(([x, a, b], i) => (hit(x, a, 1, b - a + 1) ? { type: "lift", i } : null)),
      ...doc.state.vents.map(([x, y], i) => (hit(x, y, 1, 1) ? { type: "vent", i } : null))].filter(Boolean);
    sel = d.add ? sel.concat(got.filter((g) => !sel.some((s) => s.type === g.type && s.i === g.i))) : got;
    render(); updateButtons();
    if (got.length) say(`Selected ${got.length} piece${got.length > 1 ? "s" : ""}.`);
    $("canvas").focus({ preventScroll: true });
  } else if (d.mode === "tap-empty") {
    if (Math.hypot(e.clientX - d.x0, e.clientY - d.y0) < 8 && !multi) { sel = []; render(); updateButtons(); }
  } else if (d.mode === "tap-vent") {
    if (Math.hypot(e.clientX - d.x0, e.clientY - d.y0) > 10) return;
    const k = doc.state.vents.findIndex(([x, y]) => x === d.tx && y === d.ty);
    if (k >= 0) { sel = []; commit(E.removeVent(doc.state, k), `Remove the vent at ${d.tx}, ${d.ty}`); }
    else if (!E.freeTile(doc.hull, d.tx, d.ty)) say("A vent goes on a free hull tile (not on resource space).");
    else commit(E.addVent(doc.state, d.tx, d.ty), `Add a vent at ${d.tx}, ${d.ty}`);
  }
  updateButtons();
}
function onCancel(e) {
  if (!drag || e.pointerId !== drag.id) return;
  drag = null; liveState = null; ghost = "";
  render(); updateButtons();
}

// ---------------------------------------------------------------- keyboard
function onKey(e) {
  const t = e.target, typing = t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable);
  const mod = e.ctrlKey || e.metaKey;
  if (!doc) return;
  if (mod && !e.altKey && (e.key === "z" || e.key === "Z") && !typing) { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
  if (mod && !e.altKey && (e.key === "y" || e.key === "Y") && !typing) { e.preventDefault(); redo(); return; }
  if (t !== $("canvas")) return;
  if (drag && e.key === "Escape") { drag = null; liveState = null; ghost = ""; render(); say("Drag cancelled."); return; }
  if (e.key === "Escape" && stampArmed) { disarmStamp(); stampMsg(""); say("Stamp put away."); return; }
  const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
  if (arrows[e.key]) {
    e.preventDefault();
    const lift = sel.length === 1 && sel[0].type === "lift";
    if (lift && e.shiftKey && e.key === "ArrowUp") return resizeSelLift(-1, 0);
    if (lift && e.shiftKey && e.key === "ArrowDown") return resizeSelLift(0, 1);
    if (lift && e.altKey && e.key === "ArrowDown") return resizeSelLift(1, 0);
    if (lift && e.altKey && e.key === "ArrowUp") return resizeSelLift(0, -1);
    if (!sel.length) { cycle(1); return; }
    const [dx, dy] = arrows[e.key];
    nudge(dx, dy);
    return;
  }
  if (mod && (e.key === "c" || e.key === "C") && roomsOf(sel).length) { e.preventDefault(); copyDeck(); return; }
  if (mod && (e.key === "v" || e.key === "V") && clip) { e.preventDefault(); pasteDeck(); return; }
  if (e.key === "Enter" && shoveOffer && shoveOffer.state) { e.preventDefault(); doShove(); return; }
  if (mod && (e.key === "a" || e.key === "A")) { e.preventDefault(); sel = doc.state.pos.map((_, i) => ({ type: "room", i })); render(); updateButtons(); say(`Selected all ${sel.length} rooms.`); return; }
  if (mod || e.altKey) return;
  const k = e.key;
  if (k === "]" || k === "n") { e.preventDefault(); cycle(1); }
  else if (k === "[" || k === "p") { e.preventDefault(); cycle(-1); }
  else if (k === "Escape") { if (stampArmed) { disarmStamp(); stampMsg(""); } else if (shoveOffer) hideShove(); else if (heat) clearHeat(); sel = []; highlight(null); render(); updateButtons(); }
  else if (k === "m" || k === "M") { e.preventDefault(); arrange(e.shiftKey ? "mirrorDeck" : "mirror"); }
  else if (k === "h" || k === "H") { e.preventDefault(); runHeat(); }
  else if (k === "s" || k === "S") { e.preventDefault(); swapSel(); }
  else if (k === "Delete" || k === "Backspace") { e.preventDefault(); removeSel(); }
  else if (k === "l" || k === "L") { e.preventDefault(); addPiece("lift"); }
  else if (k === "e" || k === "E") { e.preventDefault(); addPiece("vent"); }
  else if (k === "+" || k === "=") { e.preventDefault(); setZoom("in"); }
  else if (k === "-") { e.preventDefault(); setZoom("out"); }
}

// ---------------------------------------------------------------- suggested edits (worker "edits")
let suggFor = null;
function clearSuggest() { suggFor = null; $("suggBox").hidden = true; $("suggBox").replaceChildren(); highlight(null); }
function markSuggestStale() {
  if (!suggFor || !doc) return;
  const stale = suggFor !== curKey();
  $("suggBox").classList.toggle("stale", stale);
  $("suggBox").querySelectorAll("button[data-apply]").forEach((b) => { b.disabled = stale; });
  const n = $("suggBox").querySelector(".stalenote");
  if (n) n.hidden = !stale;
}
async function suggest(seconds) {
  if (!doc) return;
  if (E.blocking(shownProblems).length) { showSugg([el("div", { class: "note warn", text: "Fix the problems marked in red first: the engine only suggests edits for a legal layout." })]); return; }
  const k = curKey(), st = E.cloneState(doc.state), d = doc;
  suggFor = k;
  $("suggBtn").disabled = true; $("suggCancel").hidden = false;
  showSugg([el("div", { class: "toolbar tight" }, el("span", { class: "spinner", "aria-hidden": "true" }),
    el("span", { class: "muted", text: `Trying every single hand edit (about ${seconds} s)...` + (Tools.ready ? "" : " (loading the second engine first)") }))]);
  $("suggBox").setAttribute("aria-busy", "true");
  let r;
  try { r = await Tools.call("edits", Object.assign(cfgFor(d), { layout: E.plainState(st), edit_seconds: seconds, top: 5 })); }
  catch (e) {
    if (doc === d) showSugg([el("div", { class: e instanceof Cancelled ? "muted" : "note warn", text: String(e.message || e) })]);
    return;
  } finally { $("suggBtn").disabled = !doc; $("suggCancel").hidden = true; $("suggBox").removeAttribute("aria-busy"); }
  if (doc !== d || suggFor !== k) return;
  const kids = [];
  const secs = (r.elapsed_total ?? r.elapsed).toFixed(1);
  const cover = r.complete ? `every single edit tried (${r.checked.toLocaleString()} in ${secs} s)` : `${r.checked.toLocaleString()} edits tried in ${secs} s, about ${Math.round((100 * r.jobs_done) / r.jobs)}% of all`;
  kids.push(el("div", { class: "muted stalenote", text: "These are for the layout before your last edit: suggest again.", hidden: true }));
  if (!r.edits.length) kids.push(el("div", { class: "muted", text: (r.complete ? "No single edit improves this layout: " : "No better edit found so far: ") + cover + "." }));
  else {
    kids.push(el("div", { class: "muted", text: `Best single edits, ${cover}. Point at one to see it on the layout.` }));
    const ol = el("ol", { class: "editlist" });
    r.edits.forEach((ed) => {
      const ap = el("button", { type: "button", class: "small", text: "Apply", "data-apply": "1", "aria-label": `Apply: ${ed.text} (+${ed.gain.toFixed(1)})` });
      ap.onclick = () => applySuggestion(ed, k);
      const li = el("li", {}, el("span", { class: "gain", text: "+" + ed.gain.toFixed(1), title: "Score gain" }), el("span", { class: "etext", text: ed.text }), ap);
      li.addEventListener("mouseenter", () => highlight(ed.marks));
      li.addEventListener("mouseleave", () => highlight(null));
      li.addEventListener("focusin", () => highlight(ed.marks));
      li.addEventListener("focusout", () => highlight(null));
      ol.append(li);
    });
    kids.push(ol);
  }
  if (!r.complete) {
    const more = el("button", { type: "button", class: "small", text: `Look longer (${SUGGEST_LONG} s)` });
    more.onclick = () => suggest(SUGGEST_LONG);
    kids.push(el("div", { class: "toolbar tight" }, more));
  }
  showSugg(kids);
  markSuggestStale();
}
function showSugg(kids) { $("suggBox").hidden = false; $("suggBox").classList.remove("stale"); $("suggBox").replaceChildren(...kids); }
function applySuggestion(ed, k) {
  if (curKey() !== k) return;
  const kb = $("suggBox").contains(document.activeElement);
  highlight(null);
  const st = ed.layout.state;     // (scored again for its terms: the edit's layout has none)
  if (commit({ pos: st.pos, lifts: st.lifts, vents: st.vents }, `Suggested: ${ed.text}`)) {
    say(`Applied: ${ed.text} (+${ed.gain.toFixed(1)}). Looking for the next edit...`);
    suggest(SUGGEST_SECONDS).then(() => { if (kb) { const b = $("suggBox").querySelector("button:not([disabled])") || $("suggBtn"); b.focus({ preventScroll: true }); } });
    if (kb) $("suggBox").focus({ preventScroll: true });
  }
}

// ---------------------------------------------------------------- open: the optimizer's layouts, top 100, pasted text
const optEntries = [];
function fillOptimizer() {
  base = E.baseSettings(readJson(OPT_SETTINGS));
  optEntries.length = 0;
  const res = readJson(OPT_RESULTS);
  if (res && Array.isArray(res.layouts)) {
    res.layouts.forEach((l, i) => { if (!LayoutIO.layoutProblem(l) && l.state) optEntries.push({ l, sig: res.sig, label: `Search result: ${i ? "Alt " + i : "Best"} (score ${(l.final_score ?? l.score).toFixed(0)})`, name: i ? `Optimizer Alt ${i}` : "Optimizer Best" }); });
  }
  const mine = readJson(OPT_MINE);
  if (Array.isArray(mine)) {
    mine.forEach((l) => {
      if (LayoutIO.layoutProblem(l) || !l.state || typeof l.origin !== "string") return;
      const tab = l.origin + (l.edits ? ` +${l.edits} edit${l.edits > 1 ? "s" : ""}` : "");
      optEntries.push({ l, sig: l.sig, label: `Your tab: ${tab} (score ${(l.final_score ?? l.score).toFixed(0)})`, name: `Optimizer tab ${tab}` });
    });
  }
  const pick = $("optPick");
  pick.replaceChildren(...optEntries.map((o, i) => el("option", { value: String(i), text: o.label })));
  if (optEntries.length) pick.selectedIndex = 0;
  $("optOpen").disabled = !optEntries.length;
  $("optMsg").textContent = optEntries.length ? "" : "No layouts from the optimizer page in this browser yet: run a search there, or open a top-100 ship.";
}
function openOptimizer() {
  const o = optEntries[+$("optPick").value];
  if (!o) return;
  const opt = readJson(OPT_SETTINGS);
  const d = E.fromOptimizerLayout(o.l, o.sig, opt ? Object.assign({ hull: "", rooms: [] }, opt) : null);
  if (!d) { $("optMsg").textContent = "That layout cannot be opened (no saved state)."; return; }
  if (E.rooms(d).length !== d.state.pos.length) { $("optMsg").textContent = "That layout does not match its room list."; return; }
  const shipList = Hulls.count ? Hulls.byRows(d.hull) : [];
  d.shipId = shipList[0] ? shipList[0].id : null;
  // its armor is shown (faded) at once, until the engine has scored it here
  openDoc(d, o.name + (shipList[0] ? ` (${shipList[0].name})` : ""));
  lastScored = o.l;
  render();
}
let topList = [];
function fillTop() {
  const q = $("topFind").value.trim().toLowerCase();
  const list = Top100.layouts.slice().sort((a, b) => a.rank - b.rank)
    .filter((l) => !q || String(l.rank) === q || (l.name || "").toLowerCase().includes(q) || (l.ship_name || "").toLowerCase().includes(q));
  topList = list.slice(0, 200);
  $("topPick").replaceChildren(...topList.map((l, i) => el("option", { value: String(i), text: `#${l.rank} ${l.name} - ${l.ship_name}` })));
  if (topList.length) $("topPick").selectedIndex = 0;
  $("topMsg").textContent = Top100.layouts.length ? (list.length > topList.length ? `${list.length} ships, first 200 shown.` : "") : "Top-100 layouts are not loaded (data/top_layouts.json).";
}
function topDoc(l) {
  const ship = Hulls.byId(l.ship_id);
  if (!ship) return { error: `The hull ${l.ship_name} is not in the ship list.` };
  const p = Top100.parse(l);
  // the hull the Top 100 page's Copy to optimizer link uses (Top100.hullFor), so the layout scores the same here and there
  const h = Top100.hullFor(ship, p);
  const d = E.fromTop(p, h.rows);
  if (!d) return { error: "The rooms of that layout could not be read." };
  const note = h.plained ? `${h.plained} Extended tile${h.plained > 1 ? "s hold" : " holds"} other rooms, lifts or vents and ${h.plained > 1 ? "are" : "is"} drawn as normal hull.` : "";
  d.shipId = ship.id;
  return { doc: d, name: `#${l.rank} ${l.name} (${ship.name})`, note };
}
function openTop(l) {
  if (!l) return;
  const r = topDoc(l);
  if (r.error) { $("topMsg").textContent = r.error; return; }
  openDoc(r.doc, r.name, { note: r.note ? `Opened ${r.name}. ${r.note}` : "" });
  $("topMsg").textContent = `Room list and ${r.doc.armor} armor tiles taken from the ship.`;
}
const catFromLabel = (t, isId) => {
  const n = String(t || "").trim().toLowerCase();
  if (isId) return CAT[n] ? n : null;
  const c = ROOM_CATEGORIES.find((c) => c.label.toLowerCase() === n || c.id === n);
  return c ? c.id : null;
};
const catForName = (name) => { const g = GameRooms.count ? GameRooms.find(name) : null; return g && CAT[g.cat] ? g.cat : null; };
async function openPasted() {
  const text = $("pasteText").value, msg = $("pasteMsg");
  if (!text.trim()) { msg.textContent = "Paste a layout first (or Load file)."; return; }
  msg.textContent = "";
  await GameRooms.load();
  await Hulls.load(false).catch(() => null);
  const opt = readJson(OPT_SETTINGS);
  let j = null;
  if (text.trim().startsWith("{")) { try { j = JSON.parse(text); } catch (e) { j = null; } }
  // this editor's own JSON (Download JSON): hull, room list and state as they were
  if (j && j.editor && Array.isArray(j.editor.hull) && Array.isArray(j.editor.rows) && j.state) {
    const d = { hull: j.editor.hull, rows: j.editor.rows, state: E.cloneState(j.state), armor: +j.editor.armor || 0, shipId: j.editor.shipId ?? null };
    if (E.rooms(d).length === d.state.pos.length) { openDoc(d, j.editor.name || "Downloaded layout"); msg.textContent = "Opened with its hull and room list."; return; }
  }
  // a layout JSON of the optimizer (Download layout): its hull from the drawn grid
  if (j && j.grid && j.state && Array.isArray(j.rooms) && !$("pasteHull").value.trim()) {
    const d = E.fromOptimizerLayout(j, null, null);
    if (d && E.rooms(d).length === d.state.pos.length) {
      const sh = Hulls.count ? Hulls.byRows(d.hull)[0] : null;
      d.shipId = sh ? sh.id : null;
      openDoc(d, "Downloaded layout" + (sh ? ` (${sh.name})` : ""));
      msg.textContent = "Opened with the hull drawn in the file.";
      return;
    }
  }
  const parsed = LayoutIO.parse(text);
  if (!parsed.rooms.length) { msg.textContent = "No rooms found. Paste the text Copy coordinates gives (one room per line, e.g. \"Small Reactor #1 [Reactor] (3x2) -> 4, 7\")."; return; }
  const optHull = opt && opt.hull ? E.hullRows(opt.hull) : null;
  const r = E.fromParsed(parsed, optHull || ["x"], opt && opt.rooms, (opt && opt.settings && opt.settings.ARMOR_COUNT) || 45, catFromLabel, catForName);
  if (r.error) { msg.textContent = r.error; return; }
  const d = r.doc, rooms = E.rooms(d);
  // the hull: typed, else the optimizer's when everything fits on it, else the best fit of the ship list
  const typed = $("pasteHull").value.trim().toLowerCase();
  let hull = null, hullName = "";
  if (typed) {
    const s = Hulls.search(typed, 1)[0];
    if (!s) { msg.textContent = `No hull named "${$("pasteHull").value.trim()}" in the ship list.`; return; }
    hull = s.rows; hullName = s.name; d.shipId = s.id;
  } else if (optHull && E.hullsThatFit(d.state, rooms, [{ rows: optHull }]).length) {
    hull = optHull; hullName = "the optimizer's hull";
    const sh = Hulls.count ? Hulls.byRows(optHull)[0] : null; d.shipId = sh && sh.rows.join("/") === optHull.join("/") ? sh.id : null;
  } else {
    const fits = E.hullsThatFit(d.state, rooms, Hulls.search("", 1e6));
    if (!fits.length) { msg.textContent = "No hull in the ship list fits every tile of this layout: type its hull's name."; return; }
    hull = fits[0].s.rows; hullName = fits[0].s.name + ` (a guess: the layout fills ${Math.round(100 * Math.min(1, fits[0].fill))}% of it)`; d.shipId = fits[0].s.id;
  }
  d.hull = hull.slice();
  const skipped = parsed.skipped.length ? ` ${parsed.skipped.length} line${parsed.skipped.length > 1 ? "s" : ""} not understood (first: line ${parsed.skipped[0].line}).` : "";
  openDoc(d, "Pasted layout" + (hullName && !/optimizer/.test(hullName) ? ` (${hullName.replace(/ \(a guess.*$/, "")})` : ""));
  msg.textContent = `Opened on ${hullName}. ${r.note || "Room list: the optimizer's."}${skipped}` + (parsed.armor.length ? ` Armor count from the text (${parsed.armor.length}); the engine places the armor.` : "");
}

// ---------------------------------------------------------------- save
function fileBase() {
  return (doc.name || "layout").replace(/[^\w-]+/g, "-").replace(/^-+|-+$/g, "").toLowerCase().slice(0, 60) || "layout";
}
function download(name, blob) { Util.download(name, blob); }
async function copyText(text, what) {
  try { await navigator.clipboard.writeText(text); saveMsg(`${what} copied.`); }
  catch (e) { prompt("Your browser blocked copying. Select all and copy:", text); saveMsg("Copy by hand."); }
}
let saveMsgTimer = null;
function saveMsg(t, keep) { $("saveMsg").textContent = t; clearTimeout(saveMsgTimer); if (!keep) saveMsgTimer = setTimeout(() => { $("saveMsg").textContent = ""; }, 6000); }
function exportJson() {
  const c = scoredNow();
  const out = Object.assign({}, c ? c.layout : { state: E.plainState(doc.state) }, { state: E.plainState(doc.state),
    editor: { hull: doc.hull, rows: doc.rows, armor: doc.armor, name: doc.name, shipId: doc.shipId ?? null } });
  download(fileBase() + (c ? `-score-${Math.round(scoreOf(c))}` : "") + ".json", new Blob([JSON.stringify(out, null, 2)], { type: "application/json" }));
  saveMsg(c ? "Downloaded: the engine's layout JSON (opens in the optimizer's Import a layout) with this editor's hull and room list." : "Downloaded (not scored yet: rooms, lifts and vents only).");
}
// a picture for sharing: the layout as drawn here (with the engine's armor when scored), as PNG
async function exportPng() {
  const svg = $("canvas").cloneNode(true);
  svg.querySelectorAll(".handle, #hl, .marquee, .ghostlift").forEach((n) => n.remove());
  svg.querySelectorAll(".pc").forEach((n) => n.classList.remove("sel"));
  const W = doc.hull[0].length * TILE, H = doc.hull.length * TILE, sc = 2;
  svg.setAttribute("width", W); svg.setAttribute("height", H); svg.removeAttribute("style");
  // the page's CSS does not come with the picture: the outlines it draws are left out, label font set here
  svg.querySelectorAll(".ol").forEach((n) => n.remove());
  svg.setAttribute("font-family", "IBM Plex Sans, system-ui, sans-serif");
  const c = scoredNow();
  const text = new XMLSerializer().serializeToString(svg);
  const img = new Image();
  const url = URL.createObjectURL(new Blob([text], { type: "image/svg+xml" }));
  try {
    await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = url; });
    const cv = document.createElement("canvas");
    const pad = 36;
    cv.width = W * sc; cv.height = (H + pad) * sc;
    const g = cv.getContext("2d");
    g.fillStyle = Theme.color("--bg", "#0a0d18"); g.fillRect(0, 0, cv.width, cv.height);   // (js/theme.js: the shown theme)
    g.drawImage(img, 0, 0, W * sc, H * sc);
    g.fillStyle = Theme.color("--text", "#e9edf9"); g.font = `${14 * sc}px IBM Plex Sans, system-ui, sans-serif`;
    g.fillText(`${doc.name}${c ? ` | score ${scoreOf(c).toFixed(1)}` : ""} | ${rs.length} rooms, ${doc.state.lifts.length} lifts, ${doc.state.vents.length} vents${c ? `, ${c.layout.armor.length} armor` : ""}`, 8 * sc, (H + 23) * sc);
    const blob = await new Promise((res) => cv.toBlob(res, "image/png"));
    download(fileBase() + ".png", blob);
    saveMsg("Picture downloaded.");
  } catch (e) { saveMsg("Could not draw the picture in this browser."); }
  finally { URL.revokeObjectURL(url); }
}
// share link: the document packed into the address (#l=...), deflated when the browser can
const { b64u, unb64u } = Util;   // js/util.js
async function packLink() {
  const sh = doc.shipId != null && Hulls.byId(doc.shipId);
  const o = E.packDoc(doc, sh && sh.rows.join("/") === doc.hull.join("/") ? doc.shipId : null);
  const raw = new TextEncoder().encode(JSON.stringify(o));
  if (typeof CompressionStream === "function") {
    const buf = await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream("deflate-raw"))).arrayBuffer();
    return "z" + b64u(new Uint8Array(buf));
  }
  return "j" + b64u(raw);
}
const LINK_MAX_CODE = 30000, LINK_MAX_JSON = 200000;   // as js/share.js: a broken or hostile link cannot blow up
async function inflateCapped(bytes) {
  const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
  const parts = []; let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > LINK_MAX_JSON) { reader.cancel().catch(() => {}); throw new Error("the link holds far more than a layout"); }
    parts.push(value);
  }
  const out = new Uint8Array(size); let k = 0;
  parts.forEach((p) => { out.set(p, k); k += p.length; });
  return out;
}
async function unpackLink(t) {
  if (t.length > LINK_MAX_CODE || !/^[zj][A-Za-z0-9_-]*$/.test(t)) throw new Error("the link is not readable");
  const bytes = unb64u(t.slice(1));
  let raw = bytes;
  if (t[0] === "z") raw = await inflateCapped(bytes);
  else if (raw.length > LINK_MAX_JSON) throw new Error("the link holds far more than a layout");
  return JSON.parse(new TextDecoder().decode(raw));
}
async function shareLink() {
  try {
    const t = await packLink();
    const url = location.href.split("#")[0].split("?")[0] + "#l=" + t;
    await copyText(url, `Share link (${url.length} characters)`);
  } catch (e) { saveMsg("Could not make a link in this browser."); }
}
// Send to optimizer: an own tab in its storage (js/app.js MINE_KEY format; LayoutIO.layoutProblem must pass), and
// with the box ticked its hull, room list and armor count, so the tab belongs to its setup there
function optimizerSetupDiffers() {
  const opt = readJson(OPT_SETTINGS);
  if (!opt || typeof opt.hull !== "string" || !Array.isArray(opt.rooms)) return true;
  return E.setupSig(E.hullRows(opt.hull), opt.rooms) !== E.setupSig(doc.hull, doc.rows) || +((opt.settings || {}).ARMOR_COUNT) !== +doc.armor;
}
function updateSend() {
  const btn = $("sendBtn"), note = $("sendNote");
  if (!doc) { btn.disabled = true; note.textContent = "Open a layout first."; $("switchRow").hidden = true; return; }
  const c = scoredNow();
  btn.disabled = !c;
  const differs = optimizerSetupDiffers();
  $("switchRow").hidden = !differs;
  note.textContent = !c ? "The layout needs a score (and to be legal) to be sent." :
    differs ? "The optimizer's hull, room list or armor count is not this layout's: with the box ticked they are replaced (the old ones can be put back here)." :
      "It shows up as the tab \"Editor\" on the optimizer page (which keeps your last four own tabs).";
  $("restoreBtn") && ($("restoreBtn").hidden = !readJson(BACKUP_KEY));
}
function sendToOptimizer() {
  const c = scoredNow();
  if (!c) return;
  const l = Object.assign(JSON.parse(JSON.stringify(c.layout)), { origin: "Editor", edits: 0, sig: E.setupSig(doc.hull, doc.rows), scoreSig: "", undo: [] });
  const bad = LayoutIO.layoutProblem(l);
  if (bad) { saveMsg("Not sent: the optimizer could not show this layout (" + bad + ")."); return; }
  const switchIt = optimizerSetupDiffers() && $("switchSetup").checked;
  if (switchIt) {
    const opt = readJson(OPT_SETTINGS);
    if (opt && typeof opt.hull === "string") writeJson(BACKUP_KEY, { t: Date.now(), hull: opt.hull, rooms: opt.rooms, armor: (opt.settings || {}).ARMOR_COUNT });
    const next = opt && typeof opt === "object" ? opt : Object.assign(JSON.parse(JSON.stringify(E.DEFAULTS)), { style_v2: true, style_v3: true, style_v4: true, style_v5: true });
    next.hull = doc.hull.join("\n");
    next.rooms = JSON.parse(JSON.stringify(doc.rows));
    next.settings = Object.assign({}, next.settings || E.DEFAULTS.settings, { ARMOR_COUNT: doc.armor });
    if (!writeJson(OPT_SETTINGS, next)) { saveMsg("Not sent: this browser's storage is full or blocked."); return; }
    base = E.baseSettings(next);
  }
  // scored here with the optimizer's settings for its own setup: marked so (js/app.js scoreSig), it is not scored again there
  if (!optimizerSetupDiffers()) l.scoreSig = E.optimizerScoreSig(readJson(OPT_SETTINGS));
  let mine = readJson(OPT_MINE);
  if (!Array.isArray(mine)) mine = [];
  mine.push(l);
  mine = mine.slice(-OPT_MINE_MAX);
  if (!writeJson(OPT_MINE, mine) && !writeJson(OPT_MINE, mine.map((x) => Object.assign({}, x, { undo: [] })))) { saveMsg("Not sent: this browser's storage is full or blocked."); return; }
  const n = $("saveMsg");
  n.replaceChildren(document.createTextNode(`Sent (score ${scoreOf(c).toFixed(1)})${switchIt ? ", with its hull, room list and armor count" : ""}. `),
    el("a", { href: "index.html", text: "Open the optimizer" }), document.createTextNode(": it is the tab \"Editor\"" + (switchIt ? "." : " (scored there with its settings when they match this layout's hull and rooms).")));
  clearTimeout(saveMsgTimer);
  fillOptimizer();
  updateSend();
}
function restoreOptimizer() {
  const b = readJson(BACKUP_KEY), opt = readJson(OPT_SETTINGS);
  if (!b || !opt) return;
  opt.hull = b.hull; opt.rooms = b.rooms;
  if (b.armor != null) opt.settings = Object.assign({}, opt.settings, { ARMOR_COUNT: b.armor });
  writeJson(OPT_SETTINGS, opt);
  try { localStorage.removeItem(BACKUP_KEY); } catch (e) { /* ignore */ }
  base = E.baseSettings(opt);
  saveMsg("The optimizer's previous hull, room list and armor count are back.");
  updateSend();
}
function updateSetupNote() {
  const opt = readJson(OPT_SETTINGS);
  $("setupNote").textContent = opt ? "Scoring settings: the optimizer page's (weights, sweet spots, bonus rooms)." : "Scoring settings: the optimizer's defaults (none saved in this browser yet).";
}

// ---------------------------------------------------------------- shove: rooms in the way move along their deck
// After a drag, nudge or swap that lands rooms on others, the bar above the layout offers to shove those others
// sideways along their deck into free tiles (EditorCore.shove: only when the result is legal).
let shoveOffer = null;     // {state, label, swap: [a, b] | null}
const roomsOf = (pieces) => pieces.filter((p) => p.type === "room").map((p) => p.i);
function baselineProblems() {
  // problems the layout had before this step (a shove may not add any)
  if (!hist || hist.at < 1) return 0;
  const prev = hist.items[hist.at - 1].state;
  return E.blocking(E.problems(Object.assign({}, doc, { rows: prev.rows || doc.rows, state: prev }), E.problemOpts(base))).length;
}
function shoveFor(state, fixed, baseline) {
  if (!fixed.length) return null;
  const d = Object.assign({}, doc, { state });
  if (!E.blocking(E.problems(d, E.problemOpts(base))).some((q) => /overlaps/.test(q.text) && q.rooms.some((i) => fixed.includes(i)))) return null;
  return E.shove(d, fixed, { problemOpts: E.problemOpts(base), baseline });
}
function offerShove(fixed, swapWith) {
  const r = shoveFor(doc.state, fixed, baselineProblems());
  const over = E.blocking(shownProblems).filter((q) => /overlaps/.test(q.text) && q.rooms.some((i) => fixed.includes(i)));
  if (!over.length) { hideShove(); return; }
  const names = r ? [...new Set(r.moved.map(([i]) => rs[i].name))] : [];
  const who = names.length > 2 ? names.length + " rooms" : names.join(" and ");
  const where = r && r.vertical ? deckWord(r.moved) : "along the deck";
  shoveOffer = r ? { state: r.state, label: `Shove ${who} ${where}`, n: names.length, tiles: r.tiles } : null;
  const bar = $("shoveBar");
  bar.hidden = false;
  $("shoveText").textContent = r ? (r.vertical ? `Rooms overlap and that deck is full. Shove moves ${who} ${where} (${r.tiles} tile${r.tiles > 1 ? "s" : ""}), onto free tiles (Enter).` :
    `Rooms overlap. Shove moves ${who} along the deck (${r.tiles} tile${r.tiles > 1 ? "s" : ""}) into free tiles (Enter).`)
    : "Rooms overlap, and no free tiles on that deck or the decks above and below can take them.";
  $("shoveBtn").hidden = !r;
  // a single room dropped on exactly one other: swapping the two is the other way out
  const others = [...new Set(over.flatMap((q) => q.rooms).filter((i) => !fixed.includes(i)))];
  $("shoveSwap").hidden = !(swapWith !== false && fixed.length === 1 && others.length === 1 && hist.at > 0);
  shoveOffer = Object.assign(shoveOffer || {}, { swap: fixed.length === 1 && others.length === 1 ? [fixed[0], others[0]] : null });
}
// "to the deck above" / "below" / "to other decks", for a deck shove's moves [[i, dx, dy]]
function deckWord(moved) {
  const up = moved.some((m) => m[2] < 0), down = moved.some((m) => m[2] > 0);
  return up && down ? "to other decks" : up ? "to the deck above" : "to the deck below";
}
function hideShove() { shoveOffer = null; const b = $("shoveBar"); if (b) b.hidden = true; }
function doShove() {
  if (!shoveOffer || !shoveOffer.state) return;
  const o = shoveOffer;
  if (commit(o.state, o.label)) say(o.label + ` (${o.tiles} tile${o.tiles > 1 ? "s" : ""}).`);
}
function swapInstead() {
  if (!shoveOffer || !shoveOffer.swap || !hist.canUndo) return;
  const [a, b] = shoveOffer.swap;
  // back to before the drag, then the swap as the step instead
  doc.state = E.cloneState(hist.undo());
  syncRows();
  const s = E.swapRooms(doc.state, rs, a, b);
  if (!commit(s, `Swap ${rs[a].name} with ${rs[b].name}`)) changed();
  offerShove([a, b], false);
}
// while dragging: where a shove would put the rooms in the way (dashed outlines)
function shovePreview(state, pieces) {
  const fixed = roomsOf(pieces);
  const r = shoveFor(state, fixed, baselineNow());
  if (!r) return "";
  const T = TILE;
  return r.moved.map(([i, dx, dy]) => { const [x, y] = state.pos[i]; return `<rect class="shoveghost${dy ? " vert" : ""}" x="${(x + dx) * T + 3}" y="${(y + (dy || 0)) * T + 3}" width="${rs[i].w * T - 6}" height="${rs[i].h * T - 6}"/>`; }).join("");
}
const baselineNow = () => E.blocking(shownProblems).length;

// ---------------------------------------------------------------- the room list: add, remove, change rooms
function specFromName(name) {
  const n = String(name || "").trim();
  if (!n) return { error: "Type a room's name (the list offers the game's rooms)." };
  const g = GameRooms.count ? GameRooms.find(n) : null;
  if (g && CAT[g.cat]) return { spec: { name: g.name, cat: g.cat, w: g.w, h: g.h, short: g.short || "" } };
  const row = doc && doc.rows.find((r) => String(r.name).toLowerCase() === n.toLowerCase());
  if (row) return { spec: E.specOf(row) };
  return { error: `"${n}" is not a game room: pick a name from the list.` };
}
function roomMsg(t) { $("roomMsg").textContent = t; }
function addRoomSpec(spec, label) {
  const [nx, ny] = selCenter();
  const r = E.addRoom(doc, spec, { near: [nx, ny], resourceAnywhere: base.resource_anywhere !== false });
  if (r.error) { roomMsg(r.error); say(r.error); return false; }
  if (commit(r.state, label || `Add ${spec.name} (${spec.w}x${spec.h}) at ${r.at.join(", ")}`)) {
    sel = [{ type: "room", i: r.i }];
    render(); updateButtons();
    roomMsg(`Added ${rs[r.i].name} at ${r.at.join(", ")}.`);
    return true;
  }
  return false;
}
function addRoomByName() {
  if (!doc) return;
  const f = specFromName($("roomName").value);
  if (f.error) { roomMsg(f.error); return; }
  addRoomSpec(f.spec);
}
function changeSelRoom() {
  const ids = roomsOf(sel);
  if (ids.length !== 1) { roomMsg("Select one room to change."); return; }
  const f = specFromName($("roomName").value);
  if (f.error) { roomMsg(f.error); return; }
  const i = ids[0], old = rs[i].name;
  const r = E.changeRoom(doc, i, f.spec, { resourceAnywhere: base.resource_anywhere !== false });
  if (r.error) { roomMsg(r.error); return; }
  if (commit(r.state, `Change ${old} to ${f.spec.name}${r.moved ? ` (at ${r.at.join(", ")})` : ""}`)) {
    sel = [{ type: "room", i: r.i }];
    render(); updateButtons();
    roomMsg(`${old} is now ${rs[r.i].name}${r.moved ? `, moved to ${r.at.join(", ")} (it did not fit in its old spot)` : ""}.`);
  }
}
function removeRowRoom(ri) {
  // the selected room of that row, else its last room
  const pick = roomsOf(sel).filter((i) => rs[i].row === ri);
  const i = pick.length ? pick[pick.length - 1] : rs.map((r, k) => [r, k]).filter(([r]) => r.row === ri).map(([, k]) => k).pop();
  if (i == null) return;
  const name = rs[i].name, r = E.removeRoom(doc, i);
  sel = [];
  if (commit(r.state, `Remove ${name}`)) roomMsg(`Removed ${name}.`);
}
function renderRoomList() {
  const tbl = $("roomList");
  if (!tbl) return;
  if (!doc) { tbl.replaceChildren(); return; }
  const head = el("tr", {}, el("th", { scope: "col", text: "Room" }), el("th", { scope: "col", class: "num", text: "Size" }), el("th", { scope: "col", class: "num", text: "Count" }), el("th", { scope: "col", text: "", "aria-label": "Add or remove" }));
  const rows = [el("thead", {}, head)], tb = el("tbody");
  doc.rows.forEach((r, ri) => {
    if (!(r.count > 0)) return;
    const c = catOf(r.cat);
    const name = el("button", { type: "button", class: "linkbtn", text: r.name || c.label, title: `Select every ${r.name} (${c.label})` });
    name.onclick = () => { sel = rs.map((x, k) => (x.row === ri ? { type: "room", i: k } : null)).filter(Boolean); render(); updateButtons(); };
    const minus = el("button", { type: "button", class: "small icon", text: "\u2212", "aria-label": `Remove one ${r.name}`, title: "Remove one (the selected one, else the last)" });
    minus.onclick = () => removeRowRoom(ri);
    const plus = el("button", { type: "button", class: "small icon", text: "+", "aria-label": `Add one ${r.name}`, title: "Add one on the nearest free spot" });
    plus.onclick = () => addRoomSpec(E.specOf(r));
    tb.append(el("tr", {}, el("td", {}, el("i", { class: "sw", style: `background:${c.color}`, "aria-hidden": "true" }), name, el("small", { text: " " + c.label })),
      el("td", { class: "num", text: `${r.w}x${r.h}` }), el("td", { class: "num", text: String(r.count) }), el("td", { class: "pm" }, minus, plus)));
  });
  rows.push(tb);
  tbl.replaceChildren(...rows);
  $("roomCountNote").textContent = `${rs.length} rooms in ${doc.rows.filter((r) => r.count > 0).length} kinds.`;
}

// ---------------------------------------------------------------- copy a deck, paste it on another of the same width
let clip = null;
function copyDeck() {
  const ids = roomsOf(sel);
  if (!ids.length) { say("Select a room of the deck to copy (or several: the deck is every row they cover)."); return; }
  const band = E.roomsBand(doc, ids);
  clip = E.copyDeck(doc, band[0], band[1]);
  if (!clip) { say("Nothing to copy there."); return; }
  clip.targets = E.deckTargets(doc, clip);
  pastePending = null;
  renderPaste();
  say(`Copied the deck on rows ${band[0]}-${band[1]}: ${clip.rooms.length} room${clip.rooms.length === 1 ? "" : "s"}, ${clip.vents.length} vent${clip.vents.length === 1 ? "" : "s"}. ` +
    (clip.targets.length ? `Pick where to paste it (${clip.targets.length} deck${clip.targets.length === 1 ? "" : "s"} of the same width).` : "No other deck has the same width."));
}
function renderPaste() {
  const bar = $("pasteBar");
  if (!bar) return;
  if (pastePending && pastePending.key !== curKey()) pastePending = null;   // the layout changed since the warning
  if (!doc || !clip) { bar.hidden = true; pastePending = null; renderPasteWarn(); return; }
  clip.targets = E.deckTargets(doc, clip);
  bar.hidden = false;
  const pick = $("pasteAt"), keep = pick.value;
  pick.replaceChildren(...clip.targets.map((y) => el("option", { value: String(y), text: `rows ${y}-${y + clip.h - 1}` })));
  if (clip.targets.map(String).includes(keep)) pick.value = keep;
  $("pasteGo").disabled = !clip.targets.length;
  $("pasteInfo").textContent = `Deck rows ${clip.from[0]}-${clip.from[1]} copied (${clip.rooms.length} rooms, ${clip.width} wide).` + (clip.targets.length ? " Paste on:" : " No other deck has the same width.");
  pick.hidden = !clip.targets.length;
}
function previewPaste(on) {
  if (!on || !clip || !doc) { highlight(null); return; }
  const y = +$("pasteAt").value, sp = E.bandSpan(doc.hull, y, y + clip.h - 1);
  if (!sp) return;
  // copied rooms that would not fit there (EditorCore.pastePlan) in red
  const plan = pastePending && pastePending.y === y ? pastePending.plan : E.pastePlan(doc, clip, y, { problemOpts: E.problemOpts(base) });
  const bad = new Set(plan && plan.bad ? plan.bad : []);
  highlight([{ x: sp.left, y, w: sp.width, h: clip.h, what: "to" }].concat(clip.rooms.map((r, k) => ({ x: sp.left + r.dx, y: y + r.dy, w: r.spec.w, h: r.spec.h, what: bad.has(k) ? "bad" : "from" }))));
  $("pasteInfo").textContent = `Deck rows ${clip.from[0]}-${clip.from[1]} copied (${clip.rooms.length} rooms, ${clip.width} wide).` +
    (bad.size ? ` On rows ${y}-${y + clip.h - 1}, ${bad.size} would not fit (red). Paste on:` : " Paste on:");
}
// Paste: first a plan (EditorCore.pastePlan). When copied rooms would end up on a room reaching into the deck, a lift,
// a vent or resource space, the bar warns before anything changes and offers: shove the rooms in the way, skip the
// copied rooms that do not fit, or paste anyway (and fix the red by hand).
let pastePending = null;   // {plan, y}
function pasteDeck() {
  if (!clip || !doc || $("pasteAt").hidden) return;
  const y = +$("pasteAt").value;
  const plan = E.pastePlan(doc, clip, y, { problemOpts: E.problemOpts(base) });
  if (plan.error) { say(plan.error); return; }
  if (!plan.bad.length) { pasteWith(plan.state, y, plan, ""); return; }
  pastePending = { plan, y, key: curKey() };
  renderPasteWarn();
  previewPaste(true);
}
function pasteWith(state, y, r, how) {
  pastePending = null;
  renderPasteWarn();
  highlight(null);
  sel = [];
  if (commit(state, `Paste the deck of rows ${clip.from[0]}-${clip.from[1]} on rows ${y}-${y + clip.h - 1}${how ? " (" + how + ")" : ""}`)) {
    const bad = E.blocking(shownProblems).length;
    say(`Pasted: ${r.added} room${r.added === 1 ? "" : "s"} in, ${r.removed} out (the room list follows).` + (how ? ` ${how[0].toUpperCase() + how.slice(1)}.` : "") + (bad ? ` ${bad} problem${bad > 1 ? "s" : ""} to fix (red).` : ""));
  }
}
function renderPasteWarn() {
  const box = $("pasteWarn");
  if (!box) return;
  const pp = pastePending;
  box.hidden = !pp;
  if (!pp) return;
  const p = pp.plan, names = p.bad.map((k) => clip.rooms[k].name);
  const list = names.length > 3 ? `${names.slice(0, 3).join(", ")} and ${names.length - 3} more` : names.join(", ");
  $("pasteWarnText").textContent = `${names.length} copied room${names.length > 1 ? "s" : ""} would not fit there (${list}): ${p.probs.filter((q) => q.rooms.some((i) => p.pasted.includes(i)))[0].text}`;
  const sh = p.shove;
  $("pasteShove").hidden = !sh;
  if (sh) $("pasteShove").textContent = sh.vertical ? `Shove ${sh.moved.length > 1 ? "them" : "it"} ${deckWord(sh.moved)}` : `Shove the room${sh.moved.length > 1 ? "s" : ""} in the way`;
  const sk = p.skip;
  $("pasteSkip").hidden = !(sk && sk.skipped.length < clip.rooms.length);
  if (sk) $("pasteSkip").textContent = `Skip ${sk.skipped.length} room${sk.skipped.length > 1 ? "s" : ""}`;
}
function pasteChoice(what) {
  const pp = pastePending;
  if (!pp) return;
  const p = pp.plan;
  if (what === "shove" && p.shove) {
    const names = [...new Set(p.shove.moved.map(([i]) => E.rooms(Object.assign({}, doc, { rows: p.state.rows, state: p.state }))[i].name))];
    pasteWith(p.shove.state, pp.y, p, `shoved ${names.length > 2 ? names.length + " rooms" : names.join(" and ")} ${p.shove.vertical ? deckWord(p.shove.moved) : "along the deck"}`);
  } else if (what === "skip" && p.skip) pasteWith(p.skip.state, pp.y, p.skip, `left out ${p.skip.skipped.map((k) => clip.rooms[k].name).join(", ")}`);
  else if (what === "anyway") pasteWith(p.state, pp.y, p, "");
  else { pastePending = null; renderPasteWarn(); highlight(null); say("Not pasted."); }
}

// ---------------------------------------------------------------- What if: the score of every legal spot of one room
let heat = null;          // {key, room, spots, results: Map k -> score, base, done, total, running}
const HEAT_NEAR = 6, HEAT_MAX_NEAR = 400, HEAT_MAX_ALL = 1200;
// stop: also stop the tools worker (Cancel); else a run still going is only no longer shown
function clearHeat(stop) {
  if (stop && heat && heat.running) { Tools.reset("Stopped."); toolsStatus(); }
  heat = null;
  const g = $("canvas") && $("canvas").querySelector("#heatHover");
  if (g) g.innerHTML = "";
  renderWhat();
}
async function runHeat() {
  const ids = roomsOf(sel);
  if (!doc || ids.length !== 1 || sel.length !== 1) { renderWhat("Select one room first."); return; }
  if (E.blocking(shownProblems).length) { renderWhat("Fix the problems marked in red first: the engine scores legal layouts only."); return; }
  const i = ids[0], [x0, y0] = doc.state.pos[i];
  const near = $("whatNear").checked;
  let spots = E.legalMoves(doc, i, { resourceAnywhere: base.resource_anywhere !== false });
  const all = spots.length;
  if (near) spots = spots.filter(([x, y]) => Math.abs(x - x0) + Math.abs(y - y0) <= HEAT_NEAR);
  const cap = near ? HEAT_MAX_NEAR : HEAT_MAX_ALL, cut = spots.length > cap;
  spots = spots.slice(0, cap);
  const k = curKey(), d = doc;
  heat = { key: k, room: i, from: [x0, y0], spots, results: new Map(), base: scoreOf(scoredNow()), done: 0, total: spots.length, running: true, all, cut };
  if (!spots.length) { heat.running = false; renderWhat(); return; }
  render(); renderWhat();
  const me = heat;
  try {
    const r = await Tools.call("many", Object.assign(cfgFor(d), { layout: E.plainState(d.state), room: i, spots }), (m) => {
      if (heat !== me) return;
      m.results.forEach(([q, sc]) => me.results.set(q, sc));
      me.done = m.done;
      render(); renderWhat();
    });
    if (heat !== me) return;
    r.results.forEach(([q, sc]) => me.results.set(q, sc));
    me.base = r.base; me.done = r.done; me.running = false; me.elapsed = r.elapsed;
  } catch (e) {
    if (heat !== me) return;
    me.running = false;
    me.error = e instanceof Cancelled ? "Stopped." : String(e.message || e);
  } finally { toolsStatus(); }
  if (heat === me) { render(); renderWhat(); }
}
function heatCells() {
  if (!heat || heat.key !== curKey() || !doc) return [];
  const out = [];
  heat.spots.forEach(([x, y], q) => { if (heat.results.has(q)) { const sc = heat.results.get(q); out.push({ x, y, q, d: sc == null ? null : sc - heat.base }); } });
  return out;
}
function heatSvg() {
  const cells = heatCells();
  if (!cells.length) return "";
  const T = TILE, scale = Math.max(1, ...cells.map((c) => (c.d == null ? 0 : Math.abs(c.d))));
  const [fx, fy] = heat.from;
  const p = ['<g class="heat">'];
  cells.forEach((c) => {
    const one = Math.abs(c.x - fx) + Math.abs(c.y - fy) === 1;
    p.push(`<rect class="hc${one ? " one" : ""}" data-q="${c.q}" x="${c.x * T + 2}" y="${c.y * T + 2}" width="${T - 4}" height="${T - 4}" fill="${E.heatColor(c.d, scale)}">` +
      `<title>${c.d == null ? "Not legal there" : `Move ${esc(rs[heat.room].name)} here (${c.x}, ${c.y}): ${signed(c.d)}`}</title></rect>`);
  });
  p.push(`<rect class="heatfrom" x="${fx * T + 1}" y="${fy * T + 1}" width="${rs[heat.room].w * T - 2}" height="${rs[heat.room].h * T - 2}"/></g><g id="heatHover" pointer-events="none"></g>`);
  return p.join("");
}
function heatHover(q) {
  const g = $("canvas").querySelector("#heatHover");
  if (!g) return;
  if (q == null || !heat) { g.innerHTML = ""; return; }
  const [x, y] = heat.spots[q], r = rs[heat.room], T = TILE;
  g.innerHTML = `<rect class="heatghost" x="${x * T + 2}" y="${y * T + 2}" width="${r.w * T - 4}" height="${r.h * T - 4}"/>`;
  const sc = heat.results.get(q);
  $("selInfo").textContent = sc == null ? `${r.name} cannot go to ${x}, ${y}.` : `Move ${r.name} to ${x}, ${y}: ${signed(sc - heat.base)} (score ${sc.toFixed(1)}). Click to move it there.`;
}
function heatApply(q) {
  if (!heat || heat.key !== curKey()) return;
  const [x, y] = heat.spots[q], i = heat.room, sc = heat.results.get(q);
  if (sc == null) return;
  const [x0, y0] = doc.state.pos[i];
  const label = `Move ${rs[i].name} ${stepText(x - x0, y - y0)} (What if: ${signed(sc - heat.base)})`;
  heat = null;
  commit(E.placeRoom(doc.state, i, x, y), label);
  renderWhat();
}
function renderWhat(note) {
  const box = $("whatBox");
  if (!box) return;
  const one = doc && sel.length === 1 && sel[0].type === "room";
  $("whatBtn").disabled = !one || !scoredNow();
  $("whatBtn").textContent = heat && heat.running ? "Scoring spots..." : "Show heatmap";
  $("whatCancel").hidden = !(heat && heat.running);
  $("whatClear").hidden = !heat || heat.running;
  if (note) { box.replaceChildren(el("p", { class: "note warn", text: note })); return; }
  if (!heat) {
    box.replaceChildren(el("p", { class: "muted", text: !doc ? "" : !one ? "Select one room to see where it scores better." : !scoredNow() ? "Waiting for the score of this layout..." : `Ready for ${rs[sel[0].i].name}.` }));
    return;
  }
  const kids = [];
  const r = rs[heat.room];
  if (heat.error) kids.push(el("p", { class: "muted", text: heat.error }));
  if (!heat.total) kids.push(el("p", { class: "muted", text: `${r.name} has no other legal spot${$("whatNear").checked ? ` within ${HEAT_NEAR} tiles` : ""}.` }));
  else {
    kids.push(el("div", { class: "toolbar tight" }, heat.running ? el("span", { class: "spinner", "aria-hidden": "true" }) : "",
      el("span", { class: "muted", text: `${r.name}: ${heat.done} of ${heat.total} spots scored` + (heat.running ? (Tools.ready ? "..." : " (loading the second engine first)...") : heat.elapsed != null ? ` in ${heat.elapsed.toFixed(1)} s.` : ".") +
        (heat.cut ? ` (the ${heat.total} nearest of ${heat.all})` : "") })));
    const cells = heatCells().filter((c) => c.d != null);
    if (cells.length) {
      const [fx, fy] = heat.from;
      const nb = { right: [1, 0], left: [-1, 0], up: [0, -1], down: [0, 1] };
      const oneT = Object.entries(nb).map(([n, [dx, dy]]) => { const c = cells.find((c) => c.x === fx + dx && c.y === fy + dy); return `${n} ${c ? signed(c.d) : "not legal"}`; });
      kids.push(el("p", { class: "muted", text: "One-tile moves: " + oneT.join(", ") + "." }));
      const best = cells.slice().sort((a, b) => b.d - a.d).slice(0, 5);
      const ol = el("ol", { class: "editlist" });
      best.forEach((c) => {
        const ap = el("button", { type: "button", class: "small", text: "Move", "aria-label": `Move ${r.name} to ${c.x}, ${c.y} (${signed(c.d)})` });
        ap.onclick = () => heatApply(c.q);
        const li = el("li", {}, el("span", { class: "gain " + (c.d > 0.05 ? "up" : c.d < -0.05 ? "down" : "zero"), text: signed(c.d) }), el("span", { class: "etext", text: `${c.x}, ${c.y} (${stepText(c.x - fx, c.y - fy)})` }), ap);
        li.addEventListener("mouseenter", () => heatHover(c.q)); li.addEventListener("mouseleave", () => heatHover(null));
        li.addEventListener("focusin", () => heatHover(c.q)); li.addEventListener("focusout", () => heatHover(null));
        ol.append(li);
      });
      kids.push(el("p", { class: "muted", text: best[0].d > 0.05 ? "Best spots:" : "No spot scores better; the least bad:" }), ol);
    }
  }
  box.replaceChildren(...kids);
}

// ---------------------------------------------------------------- Compare with opened: what changed since the layout was opened
// Rooms are matched by their room list entry (EditorCore.layoutDiff). On the layout: the old spot dashed with an arrow
// to the new one, new rooms outlined green, removed rooms and lifts / vents crossed out in red. The panel lists the moves
// and the score change by term (the opened layout is scored once when it is not in the cache).
let diffOn = false, diffScoring = false;
const originDoc = () => (doc && doc.origin ? Object.assign({}, doc, { rows: doc.origin.state.rows || doc.rows, state: doc.origin.state }) : null);
function diffNow() { const o = originDoc(); return o ? E.layoutDiff(o, doc) : null; }
function diffSvg() {
  const df = diffNow(), T = TILE, p = ['<g class="diff" pointer-events="none"><defs><marker id="dfArrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="#ffd65c"/></marker></defs>'];
  const cx = (x, w) => (x + w / 2) * T, box = (x, y, w, h, cls) => `<rect class="${cls}" x="${x * T + 3}" y="${y * T + 3}" width="${w * T - 6}" height="${h * T - 6}"/>`;
  df.removed.forEach((r) => { p.push(box(r.at[0], r.at[1], r.w, r.h, "dfrem"), `<path class="dfx" d="M${r.at[0] * T + 6} ${r.at[1] * T + 6}L${(r.at[0] + r.w) * T - 6} ${(r.at[1] + r.h) * T - 6}M${(r.at[0] + r.w) * T - 6} ${r.at[1] * T + 6}L${r.at[0] * T + 6} ${(r.at[1] + r.h) * T - 6}"/>`); });
  df.added.forEach((i) => { const [x, y] = doc.state.pos[i]; p.push(box(x, y, rs[i].w, rs[i].h, "dfadd")); });
  df.moved.forEach((m) => { p.push(box(m.from[0], m.from[1], m.w, m.h, "dffrom")); });
  df.moved.forEach((m) => p.push(`<line class="dfarrow" x1="${cx(m.from[0], m.w)}" y1="${cx(m.from[1], m.h)}" x2="${cx(m.to[0], m.w)}" y2="${cx(m.to[1], m.h)}" marker-end="url(#dfArrow)"/>`));
  df.lifts.removed.forEach(([x, a, b]) => p.push(`<rect class="dfrem" x="${x * T + 5}" y="${a * T + 2}" width="${T - 10}" height="${(b - a + 1) * T - 4}"/>`));
  df.vents.removed.forEach(([x, y]) => p.push(`<rect class="dfrem" x="${x * T + 5}" y="${y * T + 5}" width="${T - 10}" height="${T - 10}"/>`));
  p.push("</g>");
  return p.join("");
}
function toggleDiff(on) {
  diffOn = on == null ? !diffOn : on;
  $("diffBtn").setAttribute("aria-pressed", String(diffOn));
  $("diffBtn").textContent = diffOn ? "Hide changes" : "Compare with opened";
  render(); renderDiff();
}
async function scoreOrigin() {
  const o = originDoc();
  if (!o || diffScoring || !Engine.ready) return;
  const k = key(o.state, doc.armor);
  if (cache.has(k) || E.blocking(E.problems(o, E.problemOpts(base))).length) return;
  diffScoring = true;
  const d = doc;
  try {
    const r = await Engine.call("terms", Object.assign(cfgFor(o), { layout: E.plainState(o.state) }));
    cache.set(k, { layout: r.layout, terms: r.terms, problems: r.problems || [] });
  } catch (e) { if (!(e instanceof Cancelled)) cache.set(k, { layout: null, terms: null, problems: [], error: String(e.message || e) }); }
  finally { diffScoring = false; }
  if (doc === d) renderDiff();
}
function renderDiff() {
  const box = $("diffBox");
  if (!box) return;
  box.hidden = !diffOn || !doc;
  if (!diffOn || !doc) { box.replaceChildren(); return; }
  const df = diffNow(), o = originDoc();
  const kids = [];
  const n = df.moved.length + df.added.length + df.removed.length + df.lifts.added.length + df.lifts.removed.length + df.vents.added.length + df.vents.removed.length;
  if (!n) { box.replaceChildren(el("p", { class: "muted", text: "No change since the layout was opened." })); return; }
  const bits = [];
  if (df.moved.length) bits.push(`${df.moved.length} room${df.moved.length > 1 ? "s" : ""} moved (${df.tiles} tile${df.tiles === 1 ? "" : "s"} in all)`);
  if (df.added.length) bits.push(`${df.added.length} added`);
  if (df.removed.length) bits.push(`${df.removed.length} removed`);
  const lv = (x, w) => x.added.length || x.removed.length ? `${w} +${x.added.length} / -${x.removed.length}` : "";
  [lv(df.lifts, "lifts"), lv(df.vents, "vents")].filter(Boolean).forEach((t) => bits.push(t));
  kids.push(el("p", { text: bits.join(", ") + "." }));
  // the score, then by term
  const c0 = cache.get(key(o.state, doc.armor)), c1 = cache.get(curKey());
  if (c0 && c0.layout && c1 && c1.layout) {
    const d = scoreOf(c1) - scoreOf(c0);
    kids.push(el("p", {}, document.createTextNode(`Score ${scoreOf(c0).toFixed(1)} when opened, ${scoreOf(c1).toFixed(1)} now: `),
      el("b", { class: Math.abs(d) < 0.05 ? "" : d > 0 ? "up" : "down", text: signed(d) }), document.createTextNode(".")));
    const rowsT = E.termDiff(c0.terms, c1.terms).slice(0, 10);
    if (rowsT.length) {
      const head = el("tr", {}, el("th", { scope: "col", text: "Term" }), el("th", { scope: "col", class: "num", text: "Opened" }), el("th", { scope: "col", class: "num", text: "Now" }), el("th", { scope: "col", class: "num", text: "Change" }));
      kids.push(el("div", { class: "tablewrap free" }, el("table", { class: "difftable", "aria-label": "Score change by term since opened" }, head,
        ...rowsT.map((t) => el("tr", {}, el("td", { text: t.label }), el("td", { class: "num", text: fmt(t.from) }), el("td", { class: "num", text: fmt(t.to) }),
          el("td", { class: "num " + (t.d > 0 ? "up" : "down"), text: signed(t.d) }))))));
    }
  } else {
    const why = c0 && !c0.layout ? "The opened layout was not legal, so it has no score to compare." : c1 && !c1.layout ? "The layout is not legal now, so there is no score to compare." :
      E.blocking(shownProblems).length ? "Fix the problems marked in red to compare the scores." : "Scoring the opened layout to compare...";
    kids.push(el("p", { class: "muted", text: why }));
    scoreOrigin();
  }
  // the moves, each selects its room
  if (df.moved.length || df.added.length || df.removed.length) {
    const ul = el("ul", { class: "difflist" });
    df.moved.slice(0, 20).forEach((m) => {
      const b = el("button", { type: "button", class: "linkbtn", text: m.name });
      b.onclick = () => { sel = [{ type: "room", i: m.i }]; render(); updateButtons(); $("canvas").focus({ preventScroll: true }); };
      ul.append(el("li", {}, b, document.createTextNode(`: ${m.from.join(", ")} \u2192 ${m.to.join(", ")}` + (m.to[1] !== m.from[1] ? " (another row)" : ""))));
    });
    if (df.moved.length > 20) ul.append(el("li", { class: "muted", text: `... and ${df.moved.length - 20} more moved.` }));
    df.added.forEach((i) => ul.append(el("li", { class: "dfa", text: `${rs[i].name}: added at ${doc.state.pos[i].join(", ")}` })));
    df.removed.forEach((r) => ul.append(el("li", { class: "dfr", text: `${r.name}: removed from ${r.at.join(", ")}` })));
    kids.push(ul);
  }
  box.replaceChildren(...kids);
}

// ---------------------------------------------------------------- tabs: several open layouts
function renderTabs() {
  const bar = $("docTabs");
  if (!bar) return;
  bar.hidden = !tabs.length;
  const kids = tabs.map((t, k) => {
    const d = k === active ? doc : t.doc, h = k === active ? hist : t.hist;
    const c = cache.get(key(d.state, d.armor, d)), sc = c && c.layout ? ` ${scoreOf(c).toFixed(0)}` : "";
    const b = el("button", { type: "button", role: "tab", class: "doctab", "aria-selected": String(k === active), tabindex: k === active ? "0" : "-1", title: `${d.name} (${h.at} edit${h.at === 1 ? "" : "s"})` },
      el("span", { class: "dtname", text: d.name }), el("span", { class: "dtscore", text: sc }));
    b.onclick = () => { if (k !== active) showTab(k); };
    b.onkeydown = (e) => {
      const dir = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
      if (!dir) return;
      e.preventDefault();
      showTab((k + dir + tabs.length) % tabs.length);
      const n = $("docTabs").querySelector('[aria-selected="true"]');
      if (n) n.focus();
    };
    const x = el("button", { type: "button", class: "dtclose", "aria-label": `Close ${d.name}`, title: "Close this tab", text: "\u00d7" });
    x.onclick = () => closeTab(k);
    return el("span", { class: "dtwrap" + (k === active ? " on" : ""), role: "presentation" }, b, x);
  });
  const dup = el("button", { type: "button", class: "small", id: "dupTab", text: "Duplicate", title: "Open a copy of this layout (with its history) in a new tab", disabled: !doc });
  dup.onclick = duplicateTab;
  bar.replaceChildren(el("span", { class: "dtlist", role: "tablist", "aria-label": "Open layouts" }, ...kids), dup);
}
function closeTab(k) {
  if (!tabs[k]) return;
  stashTab();
  const name = tabs[k].doc.name;
  tabs.splice(k, 1);
  const next = k < active ? active - 1 : k === active ? Math.min(k, tabs.length - 1) : active;
  active = -1;
  showTab(next, true);
  say(`Closed ${name}.` + (doc ? ` Showing ${doc.name}.` : ""));
}
function duplicateTab() {
  if (!doc) return;
  stashTab();
  if (tabs.length >= TABS_MAX) { say(`${TABS_MAX} tabs are open: close one first.`); return; }
  const d = JSON.parse(JSON.stringify(doc));
  d.name = (doc.name.replace(/ \(copy( \d+)?\)$/, "") + " (copy)").slice(0, 80);
  tabs.splice(active + 1, 0, { doc: d, hist: E.History.from(JSON.parse(JSON.stringify(hist.toJSON())), HISTORY_KEEP), sel: [], lastScored, id: ++tabSeq });
  const k = active + 1;
  active = -1;
  showTab(k, true);
  say(`Duplicated as ${d.name}: edit it without changing the other tab.`);
}

// ---------------------------------------------------------------- arrange: mirror, align floors, distribute
function arrange(what) {
  if (!doc) return;
  const po = E.problemOpts(base), ids = roomsOf(sel);
  let r, label;
  if (what === "mirror" || what === "mirrorDeck") {
    r = E.mirror(doc, sel, { around: what === "mirror" ? "selection" : "deck", problemOpts: po });
    label = `Mirror ${sel.length === 1 ? pieceName(sel[0]).replace(/ at .*$/, "") : sel.length + " pieces"} ${what === "mirror" ? "left-right" : "to the other side of the ship"}`;
  } else if (what === "align") {
    r = E.alignFloors(doc, ids, { problemOpts: po });
    label = r.error ? "" : `Line up the floors of ${ids.length} rooms on row ${r.floor}`;
  } else {
    r = E.distribute(doc, ids, { problemOpts: po });
    label = `Spread ${ids.length} rooms evenly`;
  }
  if (r.error) { say(r.error); return; }
  commit(r.state, label);
}

// ---------------------------------------------------------------- layout check (js/editorlint.js)
let lintTimer = null, lintItems = [], lintPending = null;   // lintPending: {id, key, cand: {state, armor}, score, from, label, busy, error}
const LINT_SHOW = 5;
function lintInput() {
  const c = scoredNow();
  const armor = c ? c.layout.armor : E.armorPreview(doc, base).tiles;
  return { base, armor, armorKnown: true, bonus: c ? c.layout.bonus : [], problemOpts: E.problemOpts(base) };
}
function renderLint() {
  clearTimeout(lintTimer);
  lintTimer = setTimeout(drawLint, 80);
}
function drawLint() {
  const box = $("lintBox");
  if (!box) return;
  if (!doc) { box.replaceChildren(); lintItems = []; return; }
  if (lintPending && lintPending.key !== curKey()) lintPending = null;
  if (E.blocking(shownProblems).length) { lintItems = []; box.replaceChildren(el("p", { class: "muted", text: "Fix the problems marked in red first: the check looks at legal layouts." })); return; }
  lintItems = EditorLint.check(doc, lintInput());
  if (!lintItems.length) { box.replaceChildren(el("p", { class: "note good", text: "Nothing to note: every combat room is reachable and armored, lifts and vents all link something." })); return; }
  const kinds = [...new Set(lintItems.map((it) => it.kind))];
  const fixable = lintItems.filter((it) => it.fix).length;
  const kids = [el("p", { class: "muted", text: `${lintItems.length} note${lintItems.length > 1 ? "s" : ""}, ${fixable} with a fix.` })];
  kinds.forEach((kd) => {
    const items = lintItems.filter((it) => it.kind === kd);
    const det = el("details", { class: "lintgroup", open: kinds.length <= 3 || kd === (lintPending && lintPending.kind) ? true : null },
      el("summary", {}, el("b", { text: EditorLint.KIND_LABEL[kd] }), el("span", { class: "muted lcount", text: `(${items.length})` })));
    const ul = el("ul", { class: "lintlist" });
    items.slice(0, LINT_SHOW).forEach((it) => ul.append(lintRow(it)));
    if (items.length > LINT_SHOW) ul.append(el("li", { class: "muted", text: `... and ${items.length - LINT_SHOW} more of this kind (fix these first).` }));
    det.append(ul);
    kids.push(det);
  });
  box.replaceChildren(...kids);
}
function lintRow(it) {
  const li = el("li", { "data-lint": it.id }, el("span", { class: "ltext", text: it.text }));
  const bar = el("span", { class: "toolbar tight" });
  if (it.pieces.length || it.tiles.length) {
    const b = el("button", { type: "button", class: "small", text: "Select" });
    b.onclick = () => lintSelect(it);
    bar.append(b);
  }
  const p = lintPending && lintPending.id === it.id ? lintPending : null;
  if (it.fix && !p) {
    const f = el("button", { type: "button", class: "small primary", text: "Fix: " + it.fix.label });
    f.onclick = () => lintTry(it);
    bar.append(f);
  }
  li.append(bar);
  if (p) {
    const out = el("div", { class: "lintfix", role: "status" });
    if (p.busy) out.append(el("span", { class: "spinner", "aria-hidden": "true" }), el("span", { class: "muted", text: " " + p.busy }));
    else if (p.error) out.append(el("span", { class: "muted", text: p.error + " " }));
    else {
      const d = p.score - p.from;
      out.append(document.createTextNode(`${p.label}: score ${p.from.toFixed(1)} \u2192 ${p.score.toFixed(1)} `), el("b", { class: Math.abs(d) < 0.05 ? "" : d > 0 ? "up" : "down", text: `(${signed(d)})` }), document.createTextNode(" "));
      const ap = el("button", { type: "button", class: "small primary", text: "Apply" });
      ap.onclick = () => lintApply(it);
      out.append(ap);
    }
    const no = el("button", { type: "button", class: "small", text: p.error ? "OK" : "Cancel" });
    no.onclick = () => { lintPending = null; highlight(null); drawLint(); };
    out.append(" ", no);
    li.append(out);
  }
  return li;
}
function lintSelect(it) {
  sel = it.pieces.slice();
  render(); updateButtons();
  const marks = it.tiles.map(([x, y]) => ({ x, y, w: 1, h: 1, what: "to" }));
  if (marks.length) highlight(marks.concat(it.pieces.filter((p) => p.type === "room").map((p) => ({ x: doc.state.pos[p.i][0], y: doc.state.pos[p.i][1], w: rs[p.i].w, h: rs[p.i].h, what: "from" }))));
  else highlight(null);
  say(it.text);
  $("canvas").focus({ preventScroll: true });
}
// a fix: its layout (and armor count) scored by the engine first; Apply then takes it
async function lintTry(it) {
  if (!doc || !it.fix) return;
  const k = curKey(), d = doc, now = scoredNow();
  if (!now) { lintPending = { id: it.id, kind: it.kind, key: k, error: "Wait for the score of this layout first." }; drawLint(); return; }
  const f = it.fix, from = scoreOf(now);
  lintPending = { id: it.id, kind: it.kind, key: k, busy: f.kind === "move" ? `Scoring ${Math.min(f.spots.length, 80)} spots for ${rs[f.room].name}...` : "Scoring the fix..." };
  drawLint();
  let cand = null, score = null;
  try {
    if (f.kind === "move") {
      const spots = f.spots.slice(0, 80);
      const r = await Tools.call("many", Object.assign(cfgFor(d), { layout: E.plainState(d.state), room: f.room, spots }));
      let best = null;
      r.results.forEach(([q, sc]) => { if (sc != null && (!best || sc > best.sc)) best = { q, sc }; });
      if (!best) throw new Error("No spot nearby scores.");
      const [x, y] = spots[best.q];
      cand = { state: E.placeRoom(d.state, f.room, x, y), armor: d.armor, label: `Move ${rs[f.room].name} to ${x}, ${y}` };
      score = best.sc;
    } else {
      cand = { state: f.kind === "armor" ? E.cloneState(d.state) : f.state, armor: f.kind === "armor" ? f.armor : d.armor, label: f.label };
      const ck = key(cand.state, cand.armor, d), got = cache.get(ck);
      if (got && got.layout) score = scoreOf(got);
      else {
        const dd = Object.assign({}, d, { state: cand.state, armor: cand.armor });
        const r = await Engine.call("terms", Object.assign(cfgFor(dd), { layout: E.plainState(cand.state) }));
        cache.set(ck, { layout: r.layout, terms: r.terms, problems: r.problems || [] });
        if (!r.layout) throw new Error("The engine says the fixed layout is not legal.");
        score = scoreOf(cache.get(ck));
      }
    }
  } catch (e) {
    if (doc === d && lintPending && lintPending.id === it.id) { lintPending = Object.assign(lintPending, { busy: null, error: e instanceof Cancelled ? "Stopped." : String(e.message || e) }); drawLint(); }
    return;
  } finally { toolsStatus(); }
  if (doc !== d || curKey() !== k || !lintPending || lintPending.id !== it.id) return;
  lintPending = Object.assign(lintPending, { busy: null, cand, score, from, label: cand.label });
  if (cand.state !== d.state) {
    const df = E.layoutDiff(d, Object.assign({}, d, { state: cand.state }));
    highlight(df.moved.map((m) => ({ x: m.to[0], y: m.to[1], w: m.w, h: m.h, what: "to" })).concat(cand.state.lifts.filter((l) => !d.state.lifts.some((o) => String(o) === String(l))).map(([x, a, b]) => ({ x, y: a, w: 1, h: b - a + 1, what: "to" })),
      cand.state.vents.filter((v) => !d.state.vents.some((o) => String(o) === String(v))).map(([x, y]) => ({ x, y, w: 1, h: 1, what: "to" }))));
  }
  drawLint();
  const ap = $("lintBox").querySelector(`[data-lint="${CSS.escape(it.id)}"] .lintfix button.primary`);
  if (ap) ap.focus({ preventScroll: true });
}
function lintApply(it) {
  const p = lintPending;
  if (!p || !p.cand || p.key !== curKey()) return;
  lintPending = null;
  highlight(null);
  const label = `Check: ${p.label}`;
  if (p.cand.armor !== doc.armor) {
    doc.armor = p.cand.armor;
    $("armorCount").value = doc.armor;
  }
  if (!commit(p.cand.state, label)) { changed(); say(label + "."); }
  say(`${label} (${signed(p.score - p.from)}).`);
}

// ---------------------------------------------------------------- stamps (js/editorstamps.js)
const STAMPS_KEY = "shipEditorStamps.v1", STAMPS_MAX = 30;
let topStamps = [], stampArmed = null, stampHover = null;   // stampArmed: {stamp, spots, key}; stampHover: {x, y, ok, reason}
const myStamps = () => (readJson(STAMPS_KEY) || []).map(EditorStamps.normalize).filter(Boolean);
function loadStamps() {
  fetch("data/top_stamps.json").then((r) => (r.ok ? r.json() : null)).catch(() => null).then((j) => {
    topStamps = j && Array.isArray(j.stamps) ? j.stamps.map(EditorStamps.normalize).filter(Boolean) : [];
    renderStamps();
  });
}
function renderStamps() {
  const box = $("stampList");
  if (!box) return;
  // mid-drag the list stays (the dragged button holds the pointer): only the pressed state changes
  if (stampDrag) { box.querySelectorAll(".stampbtn").forEach((b, k) => b.setAttribute("aria-pressed", "false")); return; }
  const fam = $("stampFam").value;
  const list = (fam === "mine" ? myStamps() : fam === "all" ? myStamps().concat(topStamps) : topStamps.filter((s) => s.family === fam));
  $("stampSave").disabled = !doc || !roomsOf(sel).length;
  if (!list.length) { box.replaceChildren(el("p", { class: "muted", text: fam === "mine" ? "No stamps of your own yet: select some rooms and press Save selection as my stamp." : topStamps.length ? "No stamps of this kind." : "The top-100 stamps are not loaded (data/top_stamps.json)." })); return; }
  box.replaceChildren(...list.map((s) => {
    const card = el("div", { class: "stamp" + (stampArmed && stampArmed.stamp.id === s.id ? " on" : ""), role: "listitem" });
    const b = el("button", { type: "button", class: "stampbtn", "aria-pressed": String(!!(stampArmed && stampArmed.stamp.id === s.id)), "aria-label": `${s.name}: ${EditorStamps.needs(s)}. Press, then tap the layout (or drag it there).`,
      title: `${s.name}\n${EditorStamps.needs(s)}${s.ships ? `\nBuilt by ${s.ships} top-100 ships (e.g. rank ${s.ranks.slice(0, 3).join(", ")})` : ""}` });
    const pic = el("span", { class: "stamppic" });
    pic.innerHTML = EditorStamps.svg(s, Math.max(4, Math.min(9, Math.floor(72 / Math.max(s.w, s.h * 1.4)))));
    b.append(pic, el("span", { class: "stampname", text: s.name }), el("small", { class: "muted", text: s.mine ? "yours" : `${s.ships} top ships` }));
    b.addEventListener("pointerdown", (e) => stampDown(e, s));
    b.onclick = (e) => { if (e.detail === 0 || !stampDragged) toggleStamp(s); stampDragged = false; };
    card.append(b);
    if (s.mine) {
      const x = el("button", { type: "button", class: "dtclose", "aria-label": `Delete your stamp ${s.name}`, text: "\u00d7" });
      x.onclick = () => { writeJson(STAMPS_KEY, (readJson(STAMPS_KEY) || []).filter((o) => o.id !== s.id)); if (stampArmed && stampArmed.stamp.id === s.id) disarmStamp(); renderStamps(); stampMsg(`Deleted ${s.name}.`); };
      card.append(x);
    }
    return card;
  }));
}
function stampMsg(t) { $("stampMsg").textContent = t; }
const stampOpts = () => ({ problemOpts: E.problemOpts(base), addMissing: $("stampAdd").checked });
function toggleStamp(s) { if (stampArmed && stampArmed.stamp.id === s.id) { disarmStamp(); stampMsg(""); } else armStamp(s); }
// a stamp picked: its legal spots are marked on the layout; a tap there puts it
function armStamp(s, quiet) {
  if (!doc) { stampMsg("Open a layout first."); return; }
  const spots = E.blocking(shownProblems).length ? [] : EditorStamps.spots(doc, s, Object.assign(stampOpts(), { near: selCenter() }));
  stampArmed = { stamp: s, spots, key: curKey() };
  const pl = spots.length ? EditorStamps.plan(doc, s, spots[0][0], spots[0][1], stampOpts()) : null;
  const miss = pl && pl.missing.length ? pl.missingNames : [];
  $("stampBar").hidden = false;
  $("stampInfo").textContent = E.blocking(shownProblems).length ? `${s.name}: fix the problems marked in red first.` : spots.length ?
    `${s.name}: ${spots.length} legal spot${spots.length > 1 ? "s" : ""} (green corners). Tap one on the layout, or drag the stamp there.` :
    `${s.name}: no legal spot on this layout${$("stampAdd").checked ? "" : " with the rooms of your list only"}.`;
  $("stampMissing").hidden = !miss.length;
  $("stampMissing").textContent = miss.length ? `Your room list has no room for ${miss.join(", ")}: ${$("stampAdd").checked ? "they are added to it." : "those slots stay empty."}` : "";
  if (!quiet) {
    stampMsg("");
    // on a narrow screen the layout is above the panels: bring it into view to tap a spot
    if (window.innerWidth <= 960) $("stampBar").scrollIntoView({ block: "start", behavior: "smooth" });
  }
  render(); renderStamps();
}
function disarmStamp() {
  if (!stampArmed && !stampHover) return;
  stampArmed = null; stampHover = null;
  const b = $("stampBar"); if (b) b.hidden = true;
  if (doc) render();
  renderStamps();
}
// the spot nearest to a tile within 2 tiles (the stamp's middle under the pointer), or the reason it cannot go there
function stampAt(s, tx, ty) {
  const ax = tx - Math.floor(s.w / 2), ay = ty - Math.floor(s.h / 2);
  const spots = stampArmed && stampArmed.stamp === s && stampArmed.key === curKey() ? stampArmed.spots : EditorStamps.spots(doc, s, stampOpts());
  let best = null;
  spots.forEach(([x, y]) => { const d = Math.abs(x - ax) + Math.abs(y - ay); if (d <= 2 && (!best || d < best.d)) best = { x, y, d }; });
  if (best) return { x: best.x, y: best.y, ok: true };
  const p = EditorStamps.plan(doc, s, ax, ay, stampOpts());
  const off = ax < 0 || ay < 0 || ax + s.w > W_() || ay + s.h > H_();
  return { x: ax, y: ay, ok: false, reason: off ? "It does not fit inside the hull there." : p.ok ? "Not a legal spot." : p.reason };
}
function placeStamp(s, x, y) {
  const p = EditorStamps.plan(doc, s, x, y, stampOpts());
  if (!p.ok) { say(`${s.name} cannot go at ${x}, ${y}: ${p.reason}`); return false; }
  const bits = [];
  if (p.moved.length) bits.push(`moved ${p.moved.length > 3 ? p.moved.length + " rooms" : p.moved.map((m) => rs[m.i].name).join(", ")}`);
  if (p.swapped.length) bits.push(`${p.swapped.map((w) => rs[w.i].name).join(", ")} took ${p.swapped.length > 1 ? "their" : "its"} place`);
  if (p.added.length) bits.push(`added ${p.added.map((k) => s.rooms[k][6]).join(", ")} to the room list`);
  if (p.missing.length && !p.added.length) bits.push(`left out ${p.missingNames.join(", ")}`);
  sel = [];
  if (commit(Object.assign({}, p.state, { rows: p.rows }), `Stamp ${s.name} at ${x}, ${y}`)) {
    stampMsg(`Placed ${s.name} at ${x}, ${y}${bits.length ? ": " + bits.join("; ") : ""}.`);
    disarmStamp();
    return true;
  }
  return false;
}
function stampSvg() {
  if (!stampArmed || stampArmed.key !== curKey()) return "";
  const T = TILE, s = stampArmed.stamp, p = ['<g class="stampspots" pointer-events="none">'];
  stampArmed.spots.forEach(([x, y]) => p.push(`<rect class="stampspot" x="${x * T + 2}" y="${y * T + 2}" width="${T / 2}" height="${T / 2}"/>`));
  const h = stampHover;
  if (h) {
    p.push(`<g class="stampghost${h.ok ? "" : " bad"}">`);
    s.rooms.forEach(([dx, dy, w, hh, , cat]) => p.push(`<rect x="${(h.x + dx) * T + 2}" y="${(h.y + dy) * T + 2}" width="${w * T - 4}" height="${hh * T - 4}" fill="${catOf(cat).color}"/>`));
    s.lifts.forEach(([dx, a, b]) => p.push(`<rect x="${(h.x + dx) * T + 5}" y="${(h.y + a) * T}" width="${T - 10}" height="${(b - a + 1) * T}" fill="#38c6d9"/>`));
    p.push(`<rect class="sgbox" x="${h.x * T}" y="${h.y * T}" width="${s.w * T}" height="${s.h * T}"/></g>`);
  }
  p.push("</g>");
  return p.join("");
}
// dragging a stamp from the panel onto the layout (pointer events; a plain press arms it instead)
let stampDrag = null, stampDragged = false;
function stampDown(e, s) {
  if (!doc || (e.button != null && e.button !== 0)) return;
  stampDrag = { s, x0: e.clientX, y0: e.clientY, id: e.pointerId, on: false };
  const tgt = e.currentTarget;
  tgt.setPointerCapture(e.pointerId);
  const mv = (ev) => {
    if (!stampDrag || ev.pointerId !== stampDrag.id) return;
    if (!stampDrag.on && Math.hypot(ev.clientX - stampDrag.x0, ev.clientY - stampDrag.y0) < 8) return;
    if (!stampDrag.on) { stampDrag.on = true; stampDragged = true; if (!stampArmed || stampArmed.stamp.id !== s.id) armStamp(s, true); }
    ev.preventDefault();
    stampOver(ev);
  };
  const up = (ev) => {
    if (!stampDrag || ev.pointerId !== stampDrag.id) return;
    const d = stampDrag;
    stampDrag = null;
    tgt.removeEventListener("pointermove", mv); tgt.removeEventListener("pointerup", up); tgt.removeEventListener("pointercancel", up);
    if (!d.on) return;
    const h = stampHover;
    stampHover = null;
    if (!h) { say("Dropped outside the layout: nothing changed."); render(); return; }
    if (h.ok) placeStamp(d.s, h.x, h.y); else { say(`${d.s.name} cannot go there: ${h.reason}`); render(); }
  };
  tgt.addEventListener("pointermove", mv); tgt.addEventListener("pointerup", up); tgt.addEventListener("pointercancel", up);
}
// the pointer over the layout with a stamp: where it would go (snapped to a legal spot when one is near)
function stampOver(e) {
  const svg = $("canvas"), r = svg.getBoundingClientRect();
  if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) { if (stampHover) { stampHover = null; render(); } return; }
  const pt = svgPoint(e), s = stampArmed.stamp;
  const h = stampAt(s, Math.floor(pt.x / TILE), Math.floor(pt.y / TILE));
  if (stampHover && stampHover.x === h.x && stampHover.y === h.y && stampHover.ok === h.ok) return;
  stampHover = h;
  render();
  $("selInfo").textContent = h.ok ? `${s.name} at ${h.x}, ${h.y}: release to put it there.` : `${s.name} cannot go there: ${h.reason}`;
}
function saveMyStamp() {
  const st = EditorStamps.fromSelection(doc, sel, $("stampName").value.trim());
  if (!st) { stampMsg("Select the rooms to save (and the lifts and vents that go with them)."); return; }
  const all = readJson(STAMPS_KEY) || [];
  all.unshift(st);
  if (!writeJson(STAMPS_KEY, all.slice(0, STAMPS_MAX))) { stampMsg("This browser's storage is full or blocked."); return; }
  $("stampName").value = "";
  $("stampFam").value = "mine";
  renderStamps();
  stampMsg(`Saved ${st.name} (${st.rooms.length} room${st.rooms.length > 1 ? "s" : ""}, ${st.w}x${st.h}) as your stamp.`);
}

// ---------------------------------------------------------------- wiring
function setTool(t) {
  tool = t;
  document.querySelectorAll("[data-tool]").forEach((b) => b.setAttribute("aria-checked", String(b.dataset.tool === t)));
  $("canvasWrap").dataset.tool = t;
  say({ select: "Move: drag rooms, lifts and vents.", lift: "Draw lift: drag down a free column.", vent: "Vents: tap a free tile to add a vent, a vent to remove it." }[t]);
}
function setOpenTab(id) {
  ["tabOpt", "tabTop", "tabPaste"].forEach((t) => {
    const on = t === id, b = $(t);
    b.setAttribute("aria-selected", String(on)); b.tabIndex = on ? 0 : -1;
    $(b.getAttribute("aria-controls")).hidden = !on;
  });
}
function wire() {
  const svg = $("canvas");
  svg.addEventListener("pointerdown", onDown);
  svg.addEventListener("pointermove", onMove);
  svg.addEventListener("pointerup", onUp);
  svg.addEventListener("pointercancel", onCancel);
  svg.addEventListener("lostpointercapture", (e) => { if (drag && drag.id === e.pointerId && drag.mode !== "tap-empty" && drag.mode !== "tap-vent") onCancel(e); });
  $("canvasWrap").addEventListener("wheel", (e) => { if (!doc || !(e.ctrlKey || e.metaKey)) return; e.preventDefault(); setZoom(e.deltaY < 0 ? "in" : "out"); }, { passive: false });
  document.addEventListener("keydown", onKey);
  document.querySelectorAll("[data-tool]").forEach((b) => { b.onclick = () => setTool(b.dataset.tool); });
  document.querySelectorAll("[data-lift]").forEach((b) => { b.onclick = () => { const [a, c] = b.dataset.lift.split(",").map(Number); resizeSelLift(a, c); }; });
  $("undoBtn").onclick = undo; $("redoBtn").onclick = redo;
  $("swapBtn").onclick = swapSel; $("delBtn").onclick = removeSel;
  $("addLiftBtn").onclick = () => addPiece("lift"); $("addVentBtn").onclick = () => addPiece("vent");
  $("multiBtn").onclick = () => { multi = !multi; $("multiBtn").setAttribute("aria-pressed", String(multi)); say(multi ? "Multi-select on: taps add to the selection." : "Multi-select off."); };
  $("zoomIn").onclick = () => setZoom("in"); $("zoomOut").onclick = () => setZoom("out"); $("zoomFit").onclick = () => setZoom(0);
  ["tabOpt", "tabTop", "tabPaste"].forEach((t, k, all) => {
    $(t).onclick = () => setOpenTab(t);
    $(t).onkeydown = (e) => {
      const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
      if (!d) return;
      e.preventDefault();
      const n = all[(k + d + all.length) % all.length];
      setOpenTab(n); $(n).focus();
    };
  });
  $("optOpen").onclick = openOptimizer;
  $("optPick").ondblclick = openOptimizer;
  $("optPick").onkeydown = (e) => { if (e.key === "Enter") openOptimizer(); };
  $("topFind").oninput = fillTop;
  $("topFind").onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); openTop(topList[+$("topPick").value]); } else if (e.key === "ArrowDown") { e.preventDefault(); $("topPick").focus(); } };
  $("topOpen").onclick = () => openTop(topList[+$("topPick").value]);
  $("topPick").ondblclick = () => openTop(topList[+$("topPick").value]);
  $("topPick").onkeydown = (e) => { if (e.key === "Enter") openTop(topList[+$("topPick").value]); };
  $("pasteOpen").onclick = openPasted;
  $("pasteText").onkeydown = (e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); openPasted(); } };
  $("pasteFileBtn").onclick = () => $("pasteFile").click();
  $("pasteFile").onchange = async (e) => { const f = e.target.files[0]; e.target.value = ""; if (f) { $("pasteText").value = await f.text(); openPasted(); } };
  $("armorCount").onchange = () => {
    if (!doc) return;
    const v = Math.max(0, Math.min(999, Math.round(+$("armorCount").value || 0)));
    $("armorCount").value = v;
    if (v === doc.armor) return;
    doc.armor = v;
    say(`Armor tiles: ${v} (the engine places them).`);
    changed();
  };
  $("suggBtn").onclick = () => suggest(SUGGEST_SECONDS);
  // shove, room list, deck copy / paste, What if
  $("shoveBtn").onclick = doShove; $("shoveSwap").onclick = swapInstead; $("shoveNo").onclick = () => { hideShove(); say("Left as it is (fix the red overlaps by hand, or Undo)."); };
  $("roomAdd").onclick = addRoomByName; $("roomChange").onclick = changeSelRoom;
  $("roomName").onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); addRoomByName(); } };
  $("roomName").oninput = () => { const f = specFromName($("roomName").value); roomMsg(f.spec ? `${f.spec.name}: ${f.spec.w}x${f.spec.h}, ${catOf(f.spec.cat).label}.` : ""); };
  $("copyDeckBtn").onclick = copyDeck;
  $("pasteGo").onclick = pasteDeck;
  $("pasteNo").onclick = () => { clip = null; highlight(null); renderPaste(); };
  ["mouseenter", "focus"].forEach((ev) => { $("pasteAt").addEventListener(ev, () => previewPaste(true)); $("pasteGo").addEventListener(ev, () => previewPaste(true)); });
  ["mouseleave", "blur"].forEach((ev) => { $("pasteAt").addEventListener(ev, () => previewPaste(false)); $("pasteGo").addEventListener(ev, () => previewPaste(false)); });
  $("pasteAt").addEventListener("change", () => { pastePending = null; renderPasteWarn(); previewPaste(true); });
  $("diffBtn").onclick = () => toggleDiff();
  $("armorPrev").checked = armorPrev;
  $("armorPrev").onchange = () => { armorPrev = $("armorPrev").checked; try { localStorage.setItem(ARMOR_PREV_KEY, armorPrev ? "1" : "0"); } catch (e) { /* private mode */ } render(); refreshScore(); };
  $("pasteShove").onclick = () => pasteChoice("shove"); $("pasteSkip").onclick = () => pasteChoice("skip");
  $("pasteAnyway").onclick = () => pasteChoice("anyway"); $("pasteBack").onclick = () => pasteChoice("no");
  $("whatBtn").onclick = runHeat;
  $("mirrorBtn").onclick = () => arrange("mirror"); $("mirrorDeckBtn").onclick = () => arrange("mirrorDeck");
  $("alignBtn").onclick = () => arrange("align"); $("spreadBtn").onclick = () => arrange("spread");
  $("stampFam").onchange = renderStamps;
  $("stampSave").onclick = saveMyStamp;
  $("stampName").onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); saveMyStamp(); } };
  $("stampAdd").onchange = () => { if (stampArmed) armStamp(stampArmed.stamp, true); };
  $("stampCancel").onclick = () => { disarmStamp(); stampMsg(""); };
  $("whatClear").onclick = () => { clearHeat(); render(); };
  $("whatCancel").onclick = () => { clearHeat(true); render(); renderWhat("Stopped. The score of the layout is not affected."); };
  $("whatNear").onchange = () => { if (heat && !heat.running) runHeat(); };
  svg.addEventListener("pointerover", (e) => { if (e.target.classList && e.target.classList.contains("hc")) heatHover(+e.target.dataset.q); });
  svg.addEventListener("pointerout", (e) => { if (e.target.classList && e.target.classList.contains("hc")) { heatHover(null); updateSelInfo(); } });
  $("suggCancel").onclick = () => { Tools.reset("Stopped. Suggest again to start over."); toolsStatus(); };
  $("copyBtn").onclick = () => copyText(E.coordsText(doc, scoredNow() && scoredNow().layout), "Coordinates");
  $("dlJsonBtn").onclick = exportJson;
  $("dlPngBtn").onclick = exportPng;
  $("shareBtn").onclick = shareLink;
  $("sendBtn").onclick = sendToOptimizer;
  const rb = el("button", { type: "button", id: "restoreBtn", class: "linkbtn", text: "Put the optimizer's previous hull and room list back", hidden: true });
  rb.onclick = restoreOptimizer;
  document.querySelector(".sendbox").append(rb);
  window.addEventListener("resize", () => { if (doc && !zoom) applyZoom(); });
  // the optimizer page saved something meanwhile (another tab): its layouts and settings again
  window.addEventListener("storage", (e) => {
    if (e.key === OPT_RESULTS || e.key === OPT_MINE) fillOptimizer();
    if (e.key === OPT_SETTINGS) { base = E.baseSettings(readJson(OPT_SETTINGS)); updateSetupNote(); if (doc) { cache.clear(); changed(false); } }
  });
}

async function boot() {
  wire();
  loadStamps();
  renderTabs();
  fillOptimizer();
  updateButtons();
  refreshScore();
  engineStatus();
  const loads = Promise.all([Hulls.load(false).catch(() => null), Top100.load({ page: true }), GameRooms.load()]);
  // the engine (Pyodide, ~10 MB) starts once the page's data is in, so the two downloads do not share the line
  loads.finally(() => { if (!Engine.started) { Engine.start(); engineStatus(); } });
  // the tabs of the last session come back; a share link or ?rank=N (a top-100 ship) opens in a new tab on top
  const hash = /[#&]l=([\w-]+)/.exec(location.hash);
  await loads;
  const dl = $("shipNames");
  Hulls.search("", 1e6).forEach((s) => dl.append(el("option", { value: s.name })));
  fillTop();
  GameRooms.fillDatalist($("gameRoomNames"));
  const restored = restoreSession();
  let opened = false;
  if (hash) {
    try {
      const d = E.unpackDoc(await unpackLink(hash[1]), (id) => { const s = Hulls.byId(id); return s ? s.rows : null; });
      if (d) { openDoc(d, d.name || "Shared layout"); say(`Opened a shared layout: ${doc.name}.`); opened = true; }
      else say("That share link could not be read.");
    } catch (e) { say("That share link could not be read."); }
    history.replaceState(null, "", location.pathname + location.search);
  }
  const q = new URLSearchParams(location.search);
  if (!opened && q.get("rank")) {
    const l = Top100.layouts.find((x) => String(x.rank) === q.get("rank"));
    if (l) { openTop(l); opened = true; setOpenTab("tabTop"); }
    // (a reload shows the session, this layout included, instead of opening it again)
    q.delete("rank");
    history.replaceState(null, "", location.pathname + (q.toString() ? "?" + q : "") + location.hash);
  }
  if (!opened && !restored && !optEntries.length) setOpenTab("tabTop");
  $("suggBtn").disabled = !doc;
  engineStatus();
}
boot();
