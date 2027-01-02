"use strict";

// ---------------------------------------------------------------- defaults
const DEFAULTS = {
  hull: [
    "..xxxxx............................",
    "xxxxxxxxxxxx........xxxxxxxxxxxxx..",
    "xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
    "xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
    "xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
    "xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
    "xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx.",
    ".xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx.",
  ].join("\n"),
  // One list for every room. cat = a category from ROOM_CATEGORIES (its kind decides how the optimizer
  // treats the room); armor = "" for the default sweet spot or "low-high" for this room's own.
  rooms: [
    { name: "Small Reactor", cat: "reactor", w: 3, h: 2, count: 3, armor: "", short: "REA" },
    { name: "Fusion Reactor", cat: "reactor", w: 4, h: 2, count: 1, armor: "", short: "FRE" },
    { name: "Shield Generator", cat: "shield", w: 3, h: 2, count: 1, armor: "", short: "SHD" },
    { name: "Photon Phaser", cat: "laser", w: 2, h: 2, count: 2, armor: "" },
    { name: "Mineral Mining Laser", cat: "laser", w: 3, h: 2, count: 2, armor: "" },
    { name: "Plasma Discharger", cat: "laser", w: 3, h: 2, count: 2, armor: "" },
    { name: "Guardian Defense System", cat: "antiair", w: 3, h: 2, count: 1, armor: "", short: "GDS" },
    { name: "Drone Hangar", cat: "hangar", w: 5, h: 2, count: 1, armor: "", short: "DH" },
    { name: "Hangar", cat: "hangar", w: 5, h: 2, count: 1, armor: "", short: "HAN" },
    { name: "Ion Cannon", cat: "combat", w: 3, h: 3, count: 1, armor: "", short: "ION" },
    { name: "Freeze Ray", cat: "combat", w: 4, h: 2, count: 1, armor: "" },
    { name: "Android Studio", cat: "crewsupport", w: 2, h: 2, count: 1, armor: "", short: "AS" },
    { name: "Shield Battery", cat: "shieldsupport", w: 2, h: 2, count: 1, armor: "" },
    { name: "Cloak Generator", cat: "cloak", w: 3, h: 2, count: 1, armor: "", short: "CG" },
    { name: "Bedroom", cat: "crew", w: 3, h: 2, count: 9, armor: "", short: "BED" },
  ],
  resource_anywhere: true,
  place_bonus_rooms: true,
  fill_gaps_armor: true,    // extra armor in leftover gaps that touch a combat room
  place_bonus_2x2: true,    // also 2x2 bonus rooms where a 3x2 no longer fits
  walk_noncombat: true,     // crew walk through every room (as in the game), not only combat rooms
  connect_all: true,        // after each search, add vents/lifts until every combat room is reachable
  use_top: true,            // start searches from top-100 layouts on the same hull
  deck_starts: true,        // also start from deck-structured layouts (decks with armor rows between them)
  learn_top: true,          // score with patterns and habits learned from the top 100
  style_v2: true,
  style_v3: true,
  style_v4: true,
  style_v5: true,
  priority_range: [3, 6],
  combat_range: [2, 6],
  settings: {
    ARMOR_COUNT: 45, MIN_LIFTS: 1, MAX_LIFTS: 4, START_LIFTS: 2, VENT_COUNT: 8,
    VENT_LINK_COST: 1, LIFT_COST: 2, MAX_EMPTY_RUN: 3,
    PRIORITY_WEIGHT: 3, W_ARMOR: 5, W_UNARMORED: 250, W_PRIORITY_UNARMORED: 500, W_FLOAT: 45,
    W_ARMOR_UNDER: 25, PRIORITY_UNDER_MULT: 2, W_ARMOR_OVER: 2,
    W_TRAVEL: 0.75, W_CORNER: 0.4, W_REACH: 0, W_REACH_MAX: 0, W_DETOUR: 20, W_DETOUR_MAX: 6, W_DISC: 20, CORNER_UNREACHABLE: 60,
    W_LIFT: 35, W_LTOUCH: 25, W_LIFT_BALANCE: 50, W_LIFT_COUNT: 18,
    W_GAP: 2.5, W_EMPTY: 6, W_POCKET: 0, W_RUN: 6, W_ISO: 25, W_BONUS_3X2: 10, W_BONUS_2X2: 5,
    W_SPREAD: 1.5, SPREAD_CAP: 24, W_VENT: 15, W_CENTER: 3, W_BOOST: 20, W_PATTERN: 3, W_SHELL: 3, W_NC_CLUSTER: 15, W_LIFT_DENSITY: 20, W_GATE: 10,
    ARMOR_BESIDE_NONCOMBAT: 1,
  },
  search: { iters: 1200, polish: 300, restarts: 0, time_limit: 300, seed: 1, stagnation: 0, population: 24, cores: 0 },
  plan: { primary: "missile", secondary: "hangar", level: "auto", special: false },
};

// Weight styles (Scoring weights > Style). "top" is the default: armor-first weights that bring layouts close
// to the top-100 ladder ships (tools/benchmark_top.py; the optimizer's STYLE = "top" / --style top).
// "original" = the optimizer's own weights, which value crew reaching every room much more.
const STYLES = {
  top: { W_ARMOR: 5, W_DISC: 20, W_TRAVEL: 0.75, W_CORNER: 0.4, W_GAP: 2.5, MIN_LIFTS: 1, MAX_LIFTS: 4, W_LIFT_COUNT: 18, ARMOR_BESIDE_NONCOMBAT: 1 },
  original: { W_ARMOR: 1, W_DISC: 500, W_TRAVEL: 5, W_CORNER: 4, W_GAP: 12, MIN_LIFTS: 2, MAX_LIFTS: 6, W_LIFT_COUNT: 8, ARMOR_BESIDE_NONCOMBAT: 0 },
};

const STRUCTURE_FIELDS = [
  ["ARMOR_COUNT", "Armor tiles"], ["MIN_LIFTS", "Min lifts"], ["MAX_LIFTS", "Max lifts"],
  ["START_LIFTS", "Lifts at start"], ["VENT_COUNT", "Max vents"], ["VENT_LINK_COST", "Vent step cost"],
  ["LIFT_COST", "Extra cost per lift step"], ["MAX_EMPTY_RUN", "Max empty run (tiles)"],
];
const WEIGHT_GROUPS = [
  ["Armor and protection", [
    ["PRIORITY_WEIGHT", "Priority room armor multiplier"], ["W_ARMOR", "Armor touchpoint reward"],
    ["W_UNARMORED", "Room with no armor"], ["W_PRIORITY_UNARMORED", "Priority room with no armor (extra)"],
    ["W_FLOAT", "Armor tile touching no room"], ["W_ARMOR_UNDER", "Armor short of sweet spot (per tile)"],
    ["PRIORITY_UNDER_MULT", "Shortfall multiplier for priority rooms"], ["W_ARMOR_OVER", "Armor above sweet spot (per tile)"]]],
  ["Travel and connectivity", [
    ["W_TRAVEL", "Average travel time"], ["W_CORNER", "Corner-to-corner travel"], ["W_REACH", "Worst trip per room (average)"], ["W_REACH_MAX", "Worst trip of the farthest room"], ["W_DETOUR", "Detour per room (average)"], ["W_DETOUR_MAX", "Worst detour"],
    ["W_DISC", "Unreachable room pair"], ["CORNER_UNREACHABLE", "Assumed time for unreachable corners"]]],
  ["Lifts", [
    ["W_LIFT", "Weak / broken lift"], ["W_LTOUCH", "Lift tile touching nothing"],
    ["W_LIFT_BALANCE", "Unbalanced lift traffic"], ["W_LIFT_COUNT", "Cost per lift"]]],
  ["Space and zoning", [
    ["W_GAP", "Corridor tile"], ["W_EMPTY", "Unused interior tile"], ["W_POCKET", "Separate empty gap"], ["W_RUN", "Long empty run"],
    ["W_ISO", "Non-combat room touching a lift (or armor, when armor may not sit beside non-combat rooms)"],
    ["ARMOR_BESIDE_NONCOMBAT", "Armor may sit beside non-combat rooms if it also touches a combat room (1 = yes, 0 = no)"],
    ["W_BONUS_3X2", "3x2 bonus room (reward per room)"], ["W_BONUS_2X2", "2x2 bonus room (reward per room, keep below 3x2)"]]],
  ["Priority spacing and vents", [
    ["W_SPREAD", "Priority room spacing reward"], ["SPREAD_CAP", "Spacing reward cap"], ["W_VENT", "Unlinked vent"]]],
  ["Anti-air and boosters", [
    ["W_CENTER", "Anti-air away from combat middle (per tile)"],
    ["W_BOOST", "Booster touching a room it boosts (reward per room)"]]],
  ["Learned from the top 100 (when enabled under Search)", [
    ["W_PATTERN", "Room neighbours / edge use like top ships"], ["W_SHELL", "Hull-edge use per room kind"],
    ["W_NC_CLUSTER", "Non-combat room not grouped"], ["W_LIFT_DENSITY", "Lift count outside top-100 range"],
    ["W_GATE", "Anti-teleport gates placed like top ships (Security Gate at a lift by a reactor, Interdictor Gates together)"]]],
];
const SEARCH_FIELDS = [
  ["iters", "Annealing steps per restart"], ["polish", "Polish steps per restart"],
  ["restarts", "Restarts (0 = until stopped)"], ["time_limit", "Time limit, seconds (0 = none)"],
  ["seed", "Random seed"], ["stagnation", "Stop after N restarts with no gain (0 = off)"],
  ["population", "Elite layouts kept"], ["cores", "CPU cores to use (0 = automatic)"],
];
const STORE_KEY = "shipOptimizerSettings.v1";
const RESULTS_KEY = "shipOptimizerResults.v1";   // the last search's layouts (full JSON), shown again after a reload
const BASE_TITLE = document.title;

// ---------------------------------------------------------------- helpers
const $ = (id) => document.getElementById(id);
const clone = (o) => JSON.parse(JSON.stringify(o));
let cfgState = loadSettings();
let running = false;
let layouts = [], activeIdx = 0, lastBest = null;
// a new search shows its Best as it comes in, until the user picks a tab (also one of their own layouts)
let followBest = false;
let mine = [];           // the user's own layouts (imported, or with suggested edits applied), shown as extra tabs

function loadSettings() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (raw) {
      const s = JSON.parse(raw), d = clone(DEFAULTS);
      if (!Array.isArray(s.rooms) && (s.priority_rooms || s.combat_rooms || s.noncombat_rooms || s.resource_rooms)) s.rooms = migrateRooms(s);
      // the top-player style before armor could sit beside non-combat rooms (for the one-time steps below)
      const { ARMOR_BESIDE_NONCOMBAT: _abn, ...topV4 } = STYLES.top;
      // one-time: untouched old default weights -> the new top-player style default
      if (!s.style_v2) {
        const set = s.settings || {};
        if (Object.entries(STYLES.original).every(([k, v]) => k === "ARMOR_BESIDE_NONCOMBAT" || set[k] === undefined || +set[k] === v)) s.settings = Object.assign({}, set, STYLES.top);
        s.style_v2 = true;
      }
      // one-time: the first top-player style (connectivity 15) -> current one (30, measured with game-like vents)
      if (!s.style_v3) {
        const set = s.settings || {};
        if (Object.entries(topV4).every(([k, v]) => +set[k] === (k === "W_DISC" ? 15 : v))) s.settings = Object.assign({}, set, { W_DISC: STYLES.top.W_DISC });
        s.style_v3 = true;
      }
      // one-time: previous top-player style (armor 4, connectivity 30) -> current (armor 5, connectivity 20)
      if (!s.style_v4) {
        const set = s.settings || {};
        const prev = Object.assign({}, topV4, { W_ARMOR: 4, W_DISC: 30 });
        if (Object.entries(prev).every(([k, v]) => +set[k] === v)) s.settings = Object.assign({}, set, { W_ARMOR: STYLES.top.W_ARMOR, W_DISC: STYLES.top.W_DISC });
        s.style_v4 = true;
      }
      // one-time: armor beside non-combat rooms (top-player style only; other weights keep the old armor rule)
      if (!s.style_v5) {
        const set = s.settings || {};
        if (set.ARMOR_BESIDE_NONCOMBAT === undefined)
          s.settings = Object.assign({}, set, { ARMOR_BESIDE_NONCOMBAT: Object.entries(topV4).every(([k, v]) => +set[k] === v) ? 1 : 0 });
        s.style_v5 = true;
      }
      return Object.assign(d, s, { settings: Object.assign(d.settings, s.settings || {}), search: Object.assign(d.search, s.search || {}),
        plan: Object.assign(d.plan, s.plan || {}) });
    }
  } catch (e) { /* storage blocked or corrupt: fall back to defaults */ }
  return clone(DEFAULTS);
}
function migrateRooms(s) {
  // settings saved by the older page (one table per kind) -> one categorized list
  const out = [];
  (s.priority_rooms || []).forEach(([w, h, c]) => out.push({ name: `Priority ${w}x${h}`, cat: "priority", w, h, count: c, armor: "" }));
  (s.combat_rooms || []).forEach(([w, h, c]) => out.push({ name: `Combat ${w}x${h}`, cat: "combat", w, h, count: c, armor: "" }));
  (s.noncombat_rooms || []).forEach(([n, , w, h, c]) => out.push({ name: n, cat: /bed|crew/i.test(n) ? "crew" : "noncombat", w, h, count: c, armor: "" }));
  (s.resource_rooms || []).forEach(([n, , w, h, c]) => out.push({ name: n, cat: "resource", w, h, count: c, armor: "" }));
  return out;
}
function saveSettings() {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(cfgState)); } catch (e) { /* ignore */ }
  if (typeof settingsChangedForScore === "function" && typeof layouts !== "undefined" && layouts.length) settingsChangedForScore();
  if (typeof SetupUndo !== "undefined" && SetupUndo.changed) SetupUndo.changed();   // js/setupundo.js: restore points
}
function el(tag, attrs, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (k === "class") e.className = v; else if (k === "text") e.textContent = v; else e.setAttribute(k, v);
  }
  kids.forEach((k) => e.append(k));
  return e;
}
// a label tied to its input (screen readers read the label with the field; clicking the label focuses it)
let labelSeq = 0;
function labelled(text, input) {
  if (!input.id) input.id = "fld" + ++labelSeq;
  return [el("label", { text, for: input.id }), input];
}
function numField(value, onChange, step) {
  const i = el("input", { type: "number", step: step || "any" });
  i.value = value;
  i.addEventListener("change", () => { const n = parseFloat(i.value); if (!isNaN(n)) onChange(n); else i.value = value; });
  return i;
}

// ---------------------------------------------------------------- settings UI
function buildHull() {
  const t = $("hull");
  t.value = cfgState.hull;
  const upd = () => {
    cfgState.hull = t.value; saveSettings();
    const rows = t.value.split("\n").map((r) => r.trim()).filter(Boolean);
    const ok = rows.length && rows.every((r) => r.length === rows[0].length && /^[xr.]+$/.test(r));
    const all = rows.join(""), tiles = all.split("x").length - 1, res = all.split("r").length - 1;
    $("hullInfo").textContent = ok ? `${rows[0].length} x ${rows.length}, ${tiles + res} usable tiles` + (res ? ` (${res} resource space)` : "") : "Invalid: rows must be equal length and use only x, r and .";
    updateHullBadge();
  };
  t.addEventListener("input", () => { upd(); if ($("roomSummary").childElementCount) updateRoomSummary(); updateTopNote(); }); upd();
}

// ---------------------------------------------------------------- ship hull picker (js/hulls.js)
let shipPicked = null, shipActive = -1, hullBefore = null;
function hullPreviewSvg(rows) {
  const T = Math.max(4, Math.min(12, Math.floor(380 / rows[0].length)));
  const p = [`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${rows[0].length * T} ${rows.length * T}" width="${rows[0].length * T}" height="${rows.length * T}">`];
  rows.forEach((r, y) => [...r].forEach((c, x) => {
    if (c !== ".") p.push(`<rect x="${x * T}" y="${y * T}" width="${T - 1}" height="${T - 1}" fill="${c === "r" ? "#3a6db5" : "#3d4c7a"}"/>`);
  }));
  p.push("</svg>");
  return p.join("");
}
function shipShowResults() {
  const box = $("shipResults"), q = $("shipSearch").value;
  const hits = Hulls.search(q, 60);
  box.innerHTML = "";
  shipActive = -1;
  box.hidden = !hits.length;
  hits.forEach((s, i) => {
    const b = el("button", { type: "button" }, document.createTextNode(s.name), el("span", { text: `${s.rows[0].length} x ${s.rows.length}, ${s.tiles} tiles` }));
    b.onclick = () => shipSelect(s, i);
    box.append(b);
  });
  const shown = hits.length, total = Hulls.count;
  $("shipStatus").textContent = !total ? "" : q.trim()
    ? (shown ? `${shown}${shown === 60 ? "+" : ""} matching ship${shown === 1 ? "" : "s"}. Click one to preview it.` : `No ship matches "${q.trim()}". Try part of the name.`)
    : `${total} ships (${Hulls.source}). Type to filter, then click one.`;
}
function shipSelect(s, i) {
  shipPicked = s;
  [...$("shipResults").children].forEach((b, j) => b.classList.toggle("active", j === i));
  shipActive = i;
  $("shipPreview").hidden = false;
  $("shipPreviewName").textContent = `${s.name} (${s.rows[0].length} x ${s.rows.length}, ${s.tiles} tiles)`;
  shipExt = Hulls.isExtended(s.name) ? Hulls.extendedResources(s) : null;
  shipExtShow();
}
// Extended hulls: the tiles added to the base hull are resource space (Hulls.extendedResources); the box can turn it off
let shipExt = null, shipApplied = null, shipExtOn = true;
try { shipExtOn = localStorage.getItem("shipOptimizerExtRes") !== "off"; } catch (e) { /* storage blocked */ }
function shipRowsToUse() { return shipExt && shipExt.rows && shipExtOn ? shipExt.rows : shipPicked.rows; }
function shipExtShow() {
  let box = $("shipExtNote");
  if (!box) { box = el("div", { id: "shipExtNote", class: "muted" }); $("shipPreviewSvg").after(box); }
  box.innerHTML = "";
  box.hidden = !shipExt;
  $("shipPreviewSvg").innerHTML = hullPreviewSvg(shipRowsToUse());
  if (!shipExt) return;
  if (shipExt.error) { box.textContent = `Extended hull, but no resource tiles were marked: ${shipExt.error}. Mark them by hand with r in the grid editor.`; return; }
  const cb = el("input", { type: "checkbox" });
  cb.checked = shipExtOn;
  cb.onchange = () => {
    shipExtOn = cb.checked;
    try { localStorage.setItem("shipOptimizerExtRes", shipExtOn ? "on" : "off"); } catch (e) { /* storage blocked */ }
    shipExtShow();
    // already applied to the hull and not edited since: switch it there too
    const t = $("hull");
    if (shipApplied && shipApplied.ship === shipPicked && t.value === shipApplied.text) {
      shipApplied.text = t.value = shipRowsToUse().join("\n");
      t.dispatchEvent(new Event("input"));
    }
  };
  const b = shipExt.base;
  box.append(el("label", { class: "inline" }, cb, document.createTextNode(
    ` ${shipExt.count} resource tiles marked (added by the Extended version of ${b.name}${b.level != null ? `, level ${b.level}` : ""})`)));
  if (shipExt.warn) box.append(el("div", { class: "bad", text: shipExt.warn }));
}
async function shipEnsureLoaded(preferGame) {
  if (Hulls.count && !preferGame) return true;
  $("shipStatus").textContent = preferGame ? "Asking the game server for the newest ship list..." : "Loading ship list...";
  try { await Hulls.load(preferGame); shipShowResults(); return true; }
  catch (e) { $("shipStatus").textContent = e.message; return false; }
}
function buildShipFinder() {
  const inp = $("shipSearch");
  inp.addEventListener("focus", () => shipEnsureLoaded(false));
  inp.addEventListener("input", async () => { if (await shipEnsureLoaded(false)) shipShowResults(); });
  inp.addEventListener("keydown", (e) => {
    const items = [...$("shipResults").children];
    if (!items.length) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const i = Math.max(0, Math.min(items.length - 1, shipActive + (e.key === "ArrowDown" ? 1 : -1)));
      items[i].click(); items[i].scrollIntoView({ block: "nearest" });
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (shipActive < 0) items[0].click(); else $("shipUse").click();
    }
  });
  $("shipRefresh").onclick = () => shipEnsureLoaded(true);
  $("shipFile").onchange = async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    try { await Hulls.loadFile(f); inp.value = ""; shipShowResults(); }
    catch (err) { $("shipStatus").textContent = "Could not read that file: " + err.message; }
    e.target.value = "";
  };
  $("shipUse").onclick = () => {
    if (!shipPicked) return;
    hullBefore = cfgState.hull;
    const t = $("hull");
    t.value = shipRowsToUse().join("\n");
    shipApplied = { ship: shipPicked, text: t.value };
    t.dispatchEvent(new Event("input"));
    $("hullUndo").hidden = false;
    const ext = shipExt && shipExt.rows && shipExtOn ? ` with ${shipExt.count} resource tiles marked (untick the box above to undo)` : "";
    $("shipStatus").textContent = `Hull set to ${shipPicked.name}${ext}. Next: choose your rooms.`;
  };
  $("hullUndo").onclick = () => {
    if (hullBefore == null) return;
    const t = $("hull");
    t.value = hullBefore; hullBefore = null;
    t.dispatchEvent(new Event("input"));
    $("hullUndo").hidden = true;
    $("shipStatus").textContent = "Hull change undone.";
  };
}

// ---------------------------------------------------------------- rooms (one categorized list)
function intInput(value, title, onChange) {
  const i = el("input", { type: "number", min: "0", step: "1", title, "aria-label": title });
  i.value = value;
  i.addEventListener("change", () => { const n = parseInt(i.value, 10); onChange(isNaN(n) ? 0 : Math.max(0, n)); i.value = isNaN(n) ? 0 : Math.max(0, n); });
  return i;
}
function categorySelect(value, onChange) {
  const sel = el("select", { title: "Room type", "aria-label": "Room type" });
  for (const kind of Object.keys(KIND_LABELS)) {
    const g = el("optgroup", { label: KIND_LABELS[kind] });
    ROOM_CATEGORIES.filter((c) => c.kind === kind).forEach((c) => g.append(el("option", { value: c.id, text: c.label })));
    sel.append(g);
  }
  sel.value = catOf(value).id;
  sel.addEventListener("change", () => onChange(sel.value));
  return sel;
}
function validArmor(v) { return !v || /^\s*\d+\s*-\s*\d+\s*$/.test(v) && (([a, b]) => +a <= +b)(v.split("-")); }
function roomCard(room, idx) {
  const cat = catOf(room.cat);
  const card = el("div", { class: "roomcard", "data-idx": String(idx) });
  card.style.borderLeftColor = cat.color;
  const name = el("input", { type: "text", maxlength: "40", placeholder: "Room name (type to search game rooms)", title: "Room name. Pick a game room to fill in its real size and type.", "aria-label": "Room name", list: "gameRoomNames", autocomplete: "off" });
  name.value = room.name;
  name.addEventListener("change", () => {
    room.name = name.value.trim();
    const g = GameRooms.find(room.name);
    if (g) {                                   // a real game room: use its size and type
      room.name = g.name; room.w = g.w; room.h = g.h; room.cat = g.cat; room.short = g.short;
      saveSettings(); buildRooms();
      const card = $("roomList").querySelector(`.roomcard[data-idx="${idx}"]`);
      if (card) { const q = card.querySelector('.rc-nums input[aria-label="How many"]'); if (q) { q.focus(); q.select(); } }
      return;
    }
    room.short = "";
    saveSettings();
    hint.textContent = "";
  });
  const sel = categorySelect(room.cat, (v) => {
    const oldLabel = catOf(room.cat).label;
    room.cat = v;
    if (!room.name || room.name === oldLabel) room.name = catOf(v).label;
    saveSettings(); buildRooms();
  });
  const up = el("button", { class: "small icon", text: "↑", title: "Move up", "aria-label": "Move up" });
  // move up within its own group (priority / combat / ...), which is how the list is shown
  const prev = cfgState.rooms.map((r, i) => i).filter((i) => i < idx && catOf(cfgState.rooms[i].cat).kind === cat.kind).pop();
  up.disabled = prev === undefined;
  up.onclick = () => { const r = cfgState.rooms; [r[prev], r[idx]] = [r[idx], r[prev]]; saveSettings(); buildRooms(); };
  const dup = el("button", { class: "small icon", text: "⧉", title: "Duplicate", "aria-label": "Duplicate" });
  dup.onclick = () => { cfgState.rooms.splice(idx + 1, 0, clone(room)); saveSettings(); buildRooms(); };
  const del = el("button", { class: "small icon", text: "×", title: "Remove", "aria-label": "Remove" });
  del.onclick = () => { cfgState.rooms.splice(idx, 1); saveSettings(); buildRooms(); };
  card.append(el("div", { class: "rc-top" }, name, sel, up, dup, del));
  const g = GameRooms.find(room.name);
  const hint = el("div", { class: "rc-hint muted" });
  if (g) {
    hint.textContent = `Game room: ${GameRooms.describe(g)}` + (g.w !== room.w || g.h !== room.h ? ` (size changed to ${room.w}x${room.h})` : "");
    const ship = currentShip(), lv = ship ? ship.level : null;
    if (lv != null && g.minShip != null) {
      const best = GameRooms.bestFor(g, lv);
      if (!best) { hint.textContent += ` - needs ship level ${g.minShip}, your hull is level ${lv}`; hint.classList.add("bad"); }
      else hint.textContent += ` - best at your level: Lv ${best.level}`;
    }
  }
  card.append(hint);

  const nums = el("div", { class: "rc-nums" });
  const field = (label, input) => nums.append(el("label", {}, el("span", { text: label }), input));
  field("Width", intInput(room.w, "Width (tiles)", (n) => { room.w = n; saveSettings(); updateRoomSummary(); }));
  field("Height", intInput(room.h, "Height (tiles)", (n) => { room.h = n; saveSettings(); updateRoomSummary(); }));
  field("Qty", intInput(room.count, "How many", (n) => { room.count = n; saveSettings(); updateRoomSummary(); card.classList.toggle("off", !n); }));
  if (cat.kind === "priority" || cat.kind === "combat") {
    const def = cat.kind === "priority" ? cfgState.priority_range : cfgState.combat_range;
    const ar = el("input", { type: "text", placeholder: `${def[0]}-${def[1]}`, title: "Armor sweet spot for this room, e.g. 4-6. Empty = the default for its kind.", "aria-label": "Armor sweet spot" });
    ar.value = room.armor || "";
    ar.addEventListener("change", () => {
      const v = ar.value.trim();
      ar.classList.toggle("invalid", !validArmor(v));
      if (validArmor(v)) { room.armor = v; saveSettings(); }
    });
    field("Armor", ar);
  } else {
    nums.append(el("div", { class: "rc-note muted", text: cat.kind === "resource" ? "on r tiles" : "no armor" }));
  }
  card.append(nums);
  card.classList.toggle("off", !room.count);
  return card;
}
function updateRoomSummary() {
  const tot = { priority: [0, 0], combat: [0, 0], noncombat: [0, 0], resource: [0, 0] };
  const byCat = {};
  cfgState.rooms.forEach((r) => {
    const c = catOf(r.cat), n = r.count || 0;
    tot[c.kind][0] += n; tot[c.kind][1] += n * r.w * r.h;
    if (n) byCat[c.id] = (byCat[c.id] || 0) + n;
  });
  const hullTiles = (cfgState.hull.match(/[xr]/g) || []).length;
  const used = Object.values(tot).reduce((a, [, t]) => a + t, 0) + (cfgState.settings.ARMOR_COUNT || 0);
  const box = $("roomSummary");
  box.innerHTML = "";
  const chips = el("div", { class: "chips" });
  ROOM_CATEGORIES.forEach((c) => { if (byCat[c.id]) chips.append(el("span", { class: "chip" }, el("i", { style: `background:${c.color}` }), document.createTextNode(`${c.label} ${byCat[c.id]}`))); });
  box.append(chips);
  const parts = Object.entries(tot).filter(([, [n]]) => n).map(([k, [n, t]]) => `${KIND_LABELS[k].split(" (")[0]} ${n} (${t} tiles)`);
  box.append(el("div", { class: "muted" + (used > hullTiles ? " bad" : ""), text:
    `${parts.join(" · ") || "No rooms"}. Rooms + ${cfgState.settings.ARMOR_COUNT || 0} armor = ${used} of ${hullTiles} hull tiles` + (used > hullTiles ? " (too many!)" : "") }));
  const pw = powerOf(cfgState.rooms);
  if (pw) box.append(el("div", { class: "muted" + (powerOver(pw) ? " bad" : ""),
    title: "Power all systems draw at full power against what the reactors make (game room data, at each room's level or the best your ship level allows). " +
      `Top-100 ships draw up to ${Math.round(100 * powerLimit())}% of what their reactors make: the game shares reactor power between the systems.`,
    text: `Power: ${powerText(pw)}` + (powerOver(pw) ? ` - more than any top-100 ship draws (up to ${Math.round(100 * powerLimit())}% of what its reactors make): add a reactor or fewer power-hungry rooms.` : ".") }));
  updateSteps();
}
function buildRooms() {
  const box = $("roomList");
  box.innerHTML = "";
  for (const kind of Object.keys(KIND_LABELS)) {
    const idxs = cfgState.rooms.map((r, i) => [r, i]).filter(([r]) => catOf(r.cat).kind === kind);
    if (!idxs.length) continue;
    box.append(el("div", { class: "kindhead", text: KIND_LABELS[kind] }));
    idxs.forEach(([r, i]) => box.append(roomCard(r, i)));
  }
  const add = $("roomAdd");
  add.innerHTML = "";
  ROOM_CATEGORIES.forEach((c) => {
    const b = el("button", { class: "small addchip", title: `Add a ${c.label} room (${c.size[0]}x${c.size[1]})` }, el("i", { style: `background:${c.color}` }), document.createTextNode("+ " + c.label));
    b.onclick = () => {
      cfgState.rooms.push({ name: c.label, cat: c.id, w: c.size[0], h: c.size[1], count: 1, armor: "" });
      saveSettings(); buildRooms();
      const card = $("roomList").querySelector(`.roomcard[data-idx="${cfgState.rooms.length - 1}"]`);
      if (card) { card.scrollIntoView({ block: "nearest" }); const n = card.querySelector("input"); n.focus(); n.select(); }
    };
    add.append(b);
  });
  updateRoomSummary();
  $("placeBonus").checked = cfgState.place_bonus_rooms;
  $("placeBonus").onchange = (e) => { cfgState.place_bonus_rooms = e.target.checked; $("placeBonus2").disabled = !e.target.checked; saveSettings(); };
  $("placeBonus2").checked = cfgState.place_bonus_2x2;
  $("placeBonus2").disabled = !cfgState.place_bonus_rooms;
  $("placeBonus2").onchange = (e) => { cfgState.place_bonus_2x2 = e.target.checked; saveSettings(); };
  $("fillGapsArmor").checked = cfgState.fill_gaps_armor !== false;
  $("fillGapsArmor").onchange = (e) => { cfgState.fill_gaps_armor = e.target.checked; saveSettings(); };
  $("resAnywhere").checked = cfgState.resource_anywhere;
  $("resAnywhere").onchange = (e) => { cfgState.resource_anywhere = e.target.checked; saveSettings(); };
}
function buildGrid(containerId, fields, store, step) {
  const box = $(containerId);
  box.innerHTML = "";
  fields.forEach(([key, label]) => {
    box.append(...labelled(label, numField(store[key], (n) => { store[key] = n; saveSettings(); }, step)));
  });
}
function buildStructure() {
  buildGrid("structure", STRUCTURE_FIELDS, cfgState.settings);
  $("structure").onchange = () => { updateRoomSummary(); };   // onchange, not addEventListener: this runs on every rebuild
  const box = $("structure");
  [["priority_range", "Priority armor sweet spot (low)", 0], ["priority_range", "Priority armor sweet spot (high)", 1],
   ["combat_range", "Combat armor sweet spot (low)", 0], ["combat_range", "Combat armor sweet spot (high)", 1]].forEach(([k, label, i]) => {
    box.append(...labelled(label, numField(cfgState[k][i], (n) => { cfgState[k][i] = Math.round(n); saveSettings(); }, "1")));
  });
}
function buildWeights() {
  const box = $("weights");
  box.innerHTML = "";
  WEIGHT_GROUPS.forEach(([title, fields]) => {
    box.append(el("div", { class: "wgroup", text: title }));
    const g = el("div", { class: "grid2" });
    fields.forEach(([key, label]) => g.append(...labelled(label, numField(cfgState.settings[key], (n) => { cfgState.settings[key] = n; saveSettings(); }))));
    box.append(g);
  });
}
function buildSearch() {
  buildGrid("search", SEARCH_FIELDS, cfgState.search, "1");
  const q = $("quickTime");
  q.value = cfgState.search.time_limit;
  q.onchange = () => { const n = Math.max(0, parseInt(q.value, 10) || 0); cfgState.search.time_limit = n; q.value = n; saveSettings(); buildSearch(); };
  $("search").onchange = () => { q.value = cfgState.search.time_limit; markTimeChip(); };
  const box = $("timeChips");
  box.replaceChildren(...[[60, "1 min"], [300, "5 min"], [900, "15 min"], [3600, "1 hour"], [0, "Until I stop it"]].map(([v, t]) => {
    const b = el("button", { class: "small", type: "button", "data-v": String(v), text: t });
    b.onclick = () => { cfgState.search.time_limit = v; saveSettings(); buildSearch(); };
    return b;
  }));
  markTimeChip();
}
function markTimeChip() {
  [...$("timeChips").children].forEach((b) => b.classList.toggle("active", +b.dataset.v === +cfgState.search.time_limit));
}
function buildAll() { buildHull(); buildRooms(); buildStructure(); buildWeights(); buildSearch(); }

// ---------------------------------------------------------------- top 100 (js/top.js)
function hullShipIds() {
  const rows = cfgState.hull.split("\n").map((r) => r.trim()).filter(Boolean);
  return Hulls.count ? Hulls.byRows(rows).map((s) => s.id).filter((id) => id != null) : [];
}
// starting layouts for this hull: top-100 layouts on the same hull, otherwise borrowed from similar hulls
let simCache = { key: null, list: [] };
function topTemplates() {
  const exact = Top100.templates(hullShipIds(), 6);
  if (exact.length) return { list: exact, borrowed: false };
  const rows = cfgState.hull.split("\n").map((r) => r.trim()).filter(Boolean);
  const key = rows.join("/");
  if (simCache.key !== key) simCache = { key, list: Top100.layouts.length && Hulls.count ? Top100.similar(rows, 6, 0.6) : [] };
  return { list: simCache.list, borrowed: true };
}
function updateTopNote() {
  const box = $("topNote");
  if (!box) return;
  if (!Top100.layouts.length || !Hulls.count) { box.textContent = "Top-100 data not loaded."; return; }
  const ids = hullShipIds();
  const lays = ids.flatMap((id) => Top100.forShip(id));
  if (!lays.length) {
    const ship = ids.length ? Hulls.byId(ids[0]) : null;
    const sim = topTemplates().list;
    if (sim.length) {
      const names = [...new Set(sim.map((t) => t.ship))].slice(0, 2).join(", ");
      box.textContent = (ship ? `${ship.name}: ` : "") + `no top-100 player uses this hull. The search borrows ${sim.length} top layouts ` +
        `from similar hulls (${names}; ${Math.round(sim[0].overlap * 100)}% shape match), with rooms that do not fit placed in free space.`;
    } else {
      box.textContent = (ship ? `${ship.name}: ` : "") + "no top-100 player uses this hull or a similar one, so the search starts from scratch. " +
        "Pick a popular hull on the Top 100 page to start from real layouts.";
    }
    return;
  }
  const best = Math.min(...lays.map((l) => l.rank));
  box.textContent = `${lays.length} top-100 player${lays.length > 1 ? "s use" : " uses"} this hull (${lays[0].ship_name}, best rank #${best}). ` +
    `The search starts from their layouts, with your rooms put where they placed the same type and size.`;
}
function currentStyle() {
  for (const [name, w] of Object.entries(STYLES)) {
    if (Object.entries(w).every(([k, v]) => +cfgState.settings[k] === v)) return name;
  }
  return null;
}
function updateStyleNote() {
  const st = currentStyle();
  ["top", "original"].forEach((n) => $("style_" + n).classList.toggle("active", st === n));
  const b = Top100.analysis && Top100.analysis.benchmark;
  const cfg = b && b.configs.find((c) => c.name === "top");
  let txt = st === "top" ? "Top-player style: armor first, like the top-100 ships."
    : st === "original" ? "Original style: crew can reach every room, at the cost of armor."
    : "Custom weights.";
  if (cfg) txt += ` On top-100 hulls with the same rooms, top-player style reaches ${Math.round(100 * cfg.optimizer.armor_sum / cfg.real.armor_sum)}% of the real ships' armor value (details on the Top 100 page).`;
  $("styleNote").textContent = txt;
}
function buildTopUi() {
  $("useTop").checked = cfgState.use_top;
  $("useTop").onchange = (e) => { cfgState.use_top = e.target.checked; saveSettings(); };
  $("deckStarts").checked = cfgState.deck_starts;
  $("deckStarts").onchange = (e) => { cfgState.deck_starts = e.target.checked; saveSettings(); };
  $("learnTop").checked = cfgState.learn_top;
  $("learnTop").onchange = (e) => { cfgState.learn_top = e.target.checked; saveSettings(); };
  $("walkNc").checked = cfgState.walk_noncombat;
  $("walkNc").onchange = (e) => { cfgState.walk_noncombat = e.target.checked; saveSettings(); };
  $("connectAll").checked = cfgState.connect_all;
  $("connectAll").onchange = (e) => { cfgState.connect_all = e.target.checked; saveSettings(); };
  Object.keys(STYLES).forEach((name) => {
    $("style_" + name).onclick = () => {
      Object.assign(cfgState.settings, STYLES[name]);
      saveSettings(); buildWeights(); buildStructure(); updateStyleNote();
    };
  });
  $("weights").addEventListener("change", updateStyleNote);
  $("structure").addEventListener("change", updateStyleNote);
}


// ---------------------------------------------------------------- worker control (one per CPU core)
// Each worker is a separate Python runtime running the optimizer with its own random seed. The search runs
// in rounds: when a round ends, every core starts the next one from the best layouts found by ALL cores,
// so good ideas spread between them. The best layouts are also saved in this browser, so a later
// search can continue from them.
const ROUND_SECONDS = 45;
const BEST_KEY = "shipOptimizerBest.v2";   // v2 stores the hull + room list the states belong to (v1 had none)
let pool = [];           // [{w, ready, prog, layouts}]
let run = null;          // the search in progress
let engineFailed = false;
let found = [];          // best layouts across all cores and rounds (layout JSON, best first)
let foundSig = null;     // hull + room list that `found` belongs to
let foundScoreSig = null;   // scoring settings `found` was scored with (scoreSig)
let engineRestarting = false;   // after Stop: the engine reloads in the background

// Identity of the setup a layout belongs to: hull rows and room list. Saved layouts and results from another setup are never reused.
function setupSig() {
  // command rows are marked: they moved from the combat to the non-combat group, which renumbers the rooms, so layouts
  // saved before that no longer belong to the room list
  const t = hullRows().join("/") + "|" + cfgState.rooms.filter((r) => (r.count || 0) > 0).map((r) => [r.cat === "command" ? "command:n" : r.cat, r.w, r.h, r.count].join(",")).join(";");
  let h = 5381;
  for (let i = 0; i < t.length; i++) h = ((h * 33) ^ t.charCodeAt(i)) >>> 0;
  return h.toString(36) + "." + t.length;
}
// Identity of everything else that decides a layout's score (weights, armor sweet spots, bonus rooms, walking rules,
// learning from the top 100): a layout scored under other settings shows an old score. Own tabs are re-scored, found
// layouts get a note.
function scoreSig() {
  const c = buildConfig();
  delete c.search; delete c.patterns; delete c.top50_priors;
  c.learn = !!cfgState.learn_top;
  // names and labels do not change a score (and the short labels are filled in once the game room list loads)
  c.rooms = c.rooms.filter((r) => r.count > 0).map((r) => [r.cat, r.w, r.h, r.count, r.armor]);
  const t = JSON.stringify(c);
  let h = 5381;
  for (let i = 0; i < t.length; i++) h = ((h * 33) ^ t.charCodeAt(i)) >>> 0;
  return h.toString(36) + "." + t.length;
}
// Is every room of this list placeable somewhere on the hull (rectangles, no rotation, resource rooms on r tiles)? Returns an error text or null.
function preflight() {
  const rows = hullRows();
  if (!rows.length) return "Set a hull first (Hull tab).";
  if (!rows.every((r) => r.length === rows[0].length && /^[xr.]+$/.test(r))) return "The hull grid is invalid: every row must be the same length and use only x, r and . (Hull tab, Edit the hull grid by hand).";
  const active = cfgState.rooms.filter((r) => (r.count || 0) > 0);
  if (!active.length) return "Add at least one room before starting (Rooms tab, or use Recommend rooms).";
  if (active.every((r) => catOf(r.cat).kind === "resource")) return "Add at least one non-resource room (weapons, shields, engines...). The search needs a normal room to build around.";
  const H = rows.length, W = rows[0] ? rows[0].length : 0;
  const hasR = rows.some((r) => r.includes("r"));
  const roomTiles = active.reduce((a, r) => a + r.count * r.w * r.h, 0);
  const tiles = rows.join("").replace(/[^xr]/g, "").length;
  const armor = Math.max(0, Math.round(cfgState.settings.ARMOR_COUNT || 0));
  if (roomTiles > tiles) return `The rooms need ${roomTiles} tiles but the hull has only ${tiles}. Remove rooms (Rooms tab) or pick a bigger hull.`;
  if (tiles > 0 && roomTiles + armor === tiles) return `No free tile is left for armor, lifts or vents: the rooms (${roomTiles}) and ${armor} armor fill all ${tiles} tiles. Remove a room or lower the armor.`;
  const fits = (r) => {
    const kind = catOf(r.cat).kind;
    for (let y = 0; y + r.h <= H; y++) for (let x = 0; x + r.w <= W; x++) {
      let nx = 0, nr = 0, ok = true;
      for (let j = 0; j < r.h && ok; j++) for (let i = 0; i < r.w; i++) {
        const c = rows[y + j][x + i];
        if (c === "x") nx++; else if (c === "r") nr++; else { ok = false; break; }
      }
      if (!ok) continue;
      const n = r.w * r.h;
      if (!hasR) return true;
      if (kind === "resource") { if (nr === n || cfgState.resource_anywhere) return true; } else if (nx === n) return true;   // resource rooms may straddle r and x tiles
    }
    return false;
  };
  const seen = new Set();
  for (const r of active) {
    const k = [r.cat, r.w, r.h].join(",");
    if (seen.has(k)) continue;
    seen.add(k);
    if (!fits(r)) {
      const kind = catOf(r.cat).kind;
      return `"${r.name || catOf(r.cat).label}" (${r.w}x${r.h}) does not fit anywhere on this hull` +
        (kind === "resource" && hasR && !cfgState.resource_anywhere ? " (resource rooms need a free block of resource space, r tiles)" : hasR ? " (only resource rooms may use r tiles)" : "") +
        ". Rooms are never rotated. Make it smaller, remove it, or pick a bigger hull.";
    }
  }
  return null;
}
// the hull or room list changed while a search runs: its results would belong to the old setup, so end the search
function watchRun() {
  if (running && run && run.sig !== setupSig()) stop("Search stopped because the hull or room list changed. The layouts shown belong to the earlier setup; press Start to search the new one.");
}

// run experience hooks (js/runkitui.js: run advisor, run summary, done notice, batch queue); no-op without it
const runHook = (name, ...args) => { try { if (typeof RunKitUI !== "undefined" && RunKitUI[name]) RunKitUI[name](...args); } catch (e) { console.warn("run hook", name, e); } };
function autoCores() { return Math.max(1, Math.min(8, (navigator.hardwareConcurrency || 2) - 1)); }
function wantedCores() {
  const n = Math.round(cfgState.search.cores || 0);
  return n > 0 ? Math.min(16, n) : autoCores();
}
function spawn(i) {
  const slot = { w: new Worker("js/worker.js"), ready: false, prog: null, layouts: [], odds: null };
  slot.w.onmessage = (e) => handle(e.data, slot);
  slot.w.onerror = (e) => { e.preventDefault && e.preventDefault(); showError("Could not download the Python engine. It needs an internet connection (it is loaded from a CDN). Check your connection and press Retry.", true); };
  pool[i] = slot;
}
function ensurePool(n) {
  while (pool.length > n) pool.pop().w.terminate();
  for (let i = pool.length; i < n; i++) spawn(i);
}
function resetPool() { pool.forEach((p) => p.w.terminate()); pool = []; ensurePool(1); }
function anyReady() { return pool.some((p) => p.ready); }
function setIdleUi() {
  running = false;
  document.title = BASE_TITLE;
  run = null;
  $("startBtn").disabled = !anyReady();
  $("stopBtn").disabled = true;
  if ($("searchFromBtn")) $("searchFromBtn").disabled = $("cleanFromBtn").disabled = false;
  updateSteps();
}
function showError(msg, retry) {
  const b = $("errorBox"); b.textContent = msg; b.hidden = false;
  if (retry) {
    const rb = el("button", { type: "button", class: "small", text: "Retry" });
    rb.onclick = () => { b.hidden = true; $("status").textContent = "Loading Python runtime..."; engineFailed = false; resetPool(); updateSteps(); };
    b.append(" ", rb);
    engineFailed = true;
  }
  if (running) { runHook("ended", run, run ? (Date.now() - run.t0) / 1000 : 0, "error", msg); pool.forEach((p) => p.w.terminate()); pool = []; ensurePool(1); setIdleUi(); }
  $("status").textContent = "Error";
  updateSteps();
}
function loadSavedBest() {
  try {
    const v = JSON.parse(localStorage.getItem(BEST_KEY) || "null");
    return v && v.sig === setupSig() && Array.isArray(v.states) ? v.states : [];
  } catch (e) { return []; }
}
function hasSavedForOtherSetup() {
  try { const v = JSON.parse(localStorage.getItem(BEST_KEY) || "null"); return !!(v && Array.isArray(v.states) && v.states.length && v.sig !== setupSig()); } catch (e) { return false; }
}
function saveBest() {
  if (!found.length || foundSig == null) return;
  try { localStorage.setItem(BEST_KEY, JSON.stringify({ sig: foundSig, states: found.slice(0, 6).map((l) => l.state).filter(Boolean) })); } catch (e) { /* ignore */ }
}
// the layouts on screen survive a reload: they are stored with the hull + room list they belong to
let restoredAt = null;
function saveResults() {
  if (!found.length || foundSig == null) return;
  try { localStorage.setItem(RESULTS_KEY, JSON.stringify({ sig: foundSig, scoreSig: foundScoreSig, t: Date.now(), layouts: found })); } catch (e) { /* full or blocked: ignore */ }
}
function restoreResults() {
  let v = null;
  try { v = JSON.parse(localStorage.getItem(RESULTS_KEY) || "null"); } catch (e) { return; }
  if (!v || !Array.isArray(v.layouts)) return;
  const ok = v.layouts.filter((l) => !LayoutIO.layoutProblem(l));          // stored by an older page, or damaged: left out
  if (!ok.length) return;
  found = ok; foundSig = v.sig; restoredAt = v.t || null; foundScoreSig = v.scoreSig || null;
  setLayouts(found, false);
}
function updateResultNotes() {
  const cur = layouts[activeIdx];
  const sigOf = cur && isMine(cur) ? cur.sig : foundSig;
  const stale = !running && layouts.length > 0 && sigOf != null && sigOf !== setupSig();
  const sn = $("staleNote");
  sn.hidden = !stale;
  sn.textContent = !stale ? "" : cur && isMine(cur) ? "This layout belongs to a different hull or room list than the one in the settings now. Import it again for the current setup." :
    "These layouts were found for a different hull or room list than the one in the settings now. Press Start search to search the current setup.";
  // found layouts scored under other weights: their scores do not compare with the own tabs' (which are re-scored)
  if (!stale && !running && cur && !isMine(cur) && foundScoreSig != null && foundScoreSig !== scoreSig()) {
    sn.hidden = false;
    sn.textContent = "The scoring settings changed since these layouts were found, so their scores (marked *) are the old ones. Start a search to score with the new settings (Continue from earlier searches keeps the layouts).";
  }
  const rn = $("restoredNote");
  rn.hidden = !(restoredAt && layouts.length && !running && !stale);
  if (!rn.hidden) rn.textContent = `Results of your last search (${new Date(restoredAt).toLocaleString()}), kept in this browser.`;
}
function updateSavedNote() {
  const n = loadSavedBest().length;
  $("resumeNote").textContent = n ? `${n} saved layout${n > 1 ? "s" : ""} for this hull and room list, from earlier searches in this browser.`
    : hasSavedForOtherSetup() ? "0 saved layouts for this hull and room list (the saved ones belong to another hull or room list)." : "No saved layouts yet.";
  $("resume").disabled = !n;
}
function mergeLayouts(list) {
  if (!list || !list.length) return false;
  if (run) { const [rw, rh] = run.dims; list = list.filter((l) => l.width === rw && l.height === rh); if (!list.length) return false; }
  // near-identical layouts (same score and statistics, e.g. one lift or vent moved) count as one
  const key = (l) => [l.score.toFixed(1), l.stats.avg_travel.toFixed(2), l.stats.armor_tiles, l.stats.weighted_touchpoints, l.stats.lifts, l.stats.vents, l.stats.unreachable_pairs].join("|");
  const all = new Map();
  found.concat(list).forEach((l) => { const k = key(l); if (!all.has(k) || all.get(k).score < l.score) all.set(k, l); });
  const before = found.length ? found[0].score : -Infinity;
  const first = !found.length;
  if (run) foundSig = run.sig;
  found = [...all.values()].sort((x, y) => y.score - x.score).slice(0, 5);
  restoredAt = null;
  setLayouts(found, true);
  if (run) runHook("merged", run);
  if (found[0].score > before) { saveBest(); if (run) run.lastGain = Date.now(); }
  saveResults();
  if (first && window.matchMedia("(max-width: 960px)").matches) { const w = $("layoutWrap"); if (w) w.scrollIntoView({ behavior: "smooth", block: "start" }); }
  return true;
}
function showProgress() {
  if (!run) return;
  const elapsed = (Date.now() - run.t0) / 1000;
  const doneNow = run.doneBefore + pool.reduce((a, p) => a + (p.prog ? p.prog.done : 0), 0);
  const best = found.length ? found[0].score : null;
  let frac = null;
  if (run.timeLimit) frac = elapsed / run.timeLimit;
  else if (run.restarts) frac = doneNow / run.restarts;
  else if (!run.rounds) frac = Math.max(0, ...pool.map((p) => (p.prog && p.prog.frac) || 0));
  $("barFill").style.width = frac == null ? "100%" : (Math.min(1, frac) * 100).toFixed(1) + "%";
  const total = run.restarts ? `/${run.restarts}` : "";
  const cores = `${pool.length} core${pool.length > 1 ? "s" : ""}`;
  const round = run.rounds ? ` | round ${run.round} (${Math.round(run.roundLen)}s)` : "";
  // time left: exact for a time limit, estimated from the pace so far for a restart count
  let left = "";
  if (run.timeLimit) left = elapsed < run.timeLimit ? ` | about ${fmtDur(run.timeLimit - elapsed)} left` : " | finishing up";
  else if (run.restarts && doneNow > 0 && doneNow < run.restarts) left = ` | about ${fmtDur((elapsed / doneNow) * (run.restarts - doneNow))} left`;
  else if (!run.timeLimit && !run.restarts) left = " | runs until you press Stop";
  const gain = run.lastGain ? ` | last improvement ${fmtDur((Date.now() - run.lastGain) / 1000)} ago` : "";
  $("progressText").textContent = (run.cleanupOnly ? "Cleaning up your layout on 1 core" : `Restart ${doneNow}${total} on ${cores}${round}`) + (best != null ? ` | best score ${best.toFixed(1)}` : "") +
    ` | ${fmtDur(elapsed)} elapsed${left}${gain}`;
  if (frac != null) document.title = `${Math.round(Math.min(1, frac) * 100)}% · ${BASE_TITLE}`;
  else document.title = `Searching · ${BASE_TITLE}`;
}
function fmtDur(sec) {
  sec = Math.max(0, Math.round(sec));
  if (sec < 60) return sec + "s";
  const m = Math.floor(sec / 60), r = sec % 60;
  if (m < 60) return r ? `${m}m ${r}s` : `${m}m`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}
// a raw Python traceback is no use to the user: keep its last line and point at likely causes
function friendlyError(msg) {
  if (!/^Traceback/.test(msg)) return msg;
  const last = msg.trim().split("\n").pop();
  const hint = /randrange|empty range/.test(last) ? " This usually means a setting leaves nothing to choose from (for example 0 lifts, or no free tile for armor, lifts or vents)." : "";
  return `The search engine hit a problem: ${last}.${hint} Check the rooms and the Advanced settings, then press Start again.`;
}
function handle(m, slot) {
  switch (m.type) {
    case "status": if (!running && !engineRestarting) $("status").textContent = m.msg; break;
    case "ready":
      slot.ready = true;
      if (!running) {
        if (engineRestarting) { engineRestarting = false; $("progressText").textContent = $("progressText").textContent.replace(/ \(stopped\)$/, ""); }
        $("status").textContent = "Ready"; $("startBtn").disabled = false;
      }
      if (typeof PWA !== "undefined") PWA.engineReady();    // keep the Pyodide files for offline use (js/pwa.js)
      break;
    case "log": if (slot === pool[0]) $("status").textContent = m.msg; break;
    case "progress": slot.prog = m; if (running) { $("status").textContent = "Searching..."; showProgress(); } break;
    case "best": mergeLayouts(m.layouts); showProgress(); break;
    case "done":
      mergeLayouts(m.layouts);
      if (m.odds) slot.odds = m.odds;
      runHook("coreDone", run, m);
      slot.finished = true;
      if (run && pool.every((p) => p.finished)) roundFinished();
      break;
    case "error": showError(friendlyError(m.message)); break;
  }
}
function startRound() {
  const r = run;
  r.round += 1;
  const cfg = buildConfig();
  const seeds = (r.round === 1 ? r.firstSeeds : found.map((l) => l.state)).filter(Boolean).slice(0, 6);
  pool.forEach((p, i) => {
    p.prog = null; p.finished = false;
    const search = Object.assign({}, cfg.search);
    search.seed = (Math.round(cfg.search.seed) || 1) * 1000 + r.round * 37 + i * 7919;
    if (r.cleanupOnly) {
      // Clean up this layout: one core, no search, every clean-up pass then kick and repolish until the time is up
      if (i > 0) { p.finished = true; return; }
      Object.assign(search, { time_limit: r.timeLimit, restarts: 0, stagnation: 0, polish_only: true });
    } else if (r.rounds) {
      search.time_limit = r.timeLimit ? Math.max(1, Math.min(r.roundLen, r.timeLimit - (Date.now() - r.t0) / 1000)) : r.roundLen;
      search.restarts = 0;
      // from round 2 on, with 2+ cores, one core spends the whole round cleaning up the best layout so far
      // (every clean-up pass, then kick and repolish) instead of searching
      if (r.round > 1 && pool.length >= 2 && i === 0 && seeds.length) search.polish_only = true;
    } else if (r.restarts) {
      search.restarts = Math.floor(r.restarts / pool.length) + (i < r.restarts % pool.length ? 1 : 0);
      if (!search.restarts) { p.finished = true; return; }
    }
    const templates = r.round === 1 ? r.templates : [];
    p.w.postMessage({ type: "start", cfg: Object.assign({}, cfg, { search, seed_states: seeds, templates }, r.fromLayout ? { deck_starts: false } : {}) });
  });
  if (pool.every((p) => p.finished)) roundFinished();
}
function roundFinished() {
  const r = run;
  if (!r) return;
  const doneThisRound = pool.reduce((a, p) => a + (p.prog ? p.prog.done : 0), 0);
  r.doneBefore += doneThisRound;
  // On a big hull one search pass can take longer than a round; then make rounds longer so passes finish.
  if (!doneThisRound) r.roundLen = Math.min(r.roundLen * 2, 720);
  pool.forEach((p) => { p.prog = null; });
  const elapsed = (Date.now() - r.t0) / 1000;
  if (r.rounds && (!r.timeLimit || elapsed < r.timeLimit - 1)) { startRound(); return; }
  const odds = (pool.find((p) => p.odds) || {}).odds;
  setLayouts(found, false);
  if ((r.cleanupOnly || r.fromLayout) && found.length) {      // from your layout: show the result
    activeIdx = 0; renderTabs(); renderLayout();
    setEditMsg(`${r.cleanupOnly ? "Clean-up" : "Search"} from your layout finished: best score ${found[0].score.toFixed(1)} (your layout stays in its own tab).`);
  }
  $("barFill").style.width = "100%";
  $("progressText").textContent = (r.cleanupOnly ? "Clean-up of your layout on 1 core" : `${r.doneBefore} restarts on ${pool.length} core${pool.length > 1 ? "s" : ""}`) +
    (found.length ? ` | best score ${found[0].score.toFixed(1)}` : "") + ` | took ${fmtDur(elapsed)}`;
  $("status").textContent = r.timeLimit && r.rounds ? "Finished: time limit reached" : "Finished";
  if (odds) $("oddsBox").textContent = "Learned move odds: " + Object.entries(odds).map(([k, v]) => `${k} ${(v * 100).toFixed(0)}%`).join(", ");
  updateSavedNote();
  if (typeof Results !== "undefined") Results.recordSearch(r, elapsed);   // js/results.js: search history
  runHook("ended", r, elapsed, "finished");
  setIdleUi();
}
function buildConfig() {
  const rows = cfgState.hull.split("\n").map((r) => r.trim()).filter(Boolean);
  return {
    hull: rows, settings: cfgState.settings, priority_range: cfgState.priority_range,
    combat_range: cfgState.combat_range, place_bonus_rooms: cfgState.place_bonus_rooms, place_bonus_2x2: cfgState.place_bonus_2x2, fill_gaps_armor: cfgState.fill_gaps_armor !== false,
    rooms: cfgState.rooms.map((r) => { const c = catOf(r.cat); return { name: r.name || c.label, short: r.short || "", cat: c.id, catLabel: c.label, kind: c.kind, w: r.w, h: r.h, count: r.count, armor: c.kind === "priority" || c.kind === "combat" ? (r.armor || "") : "" }; }),
    resource_anywhere: cfgState.resource_anywhere, search: cfgState.search,
    walk_noncombat: cfgState.walk_noncombat, vent_game_links: cfgState.walk_noncombat, connect_all: cfgState.connect_all,
    deck_starts: cfgState.deck_starts ? "always" : false,
    ...(cfgState.learn_top && Top100.analysis ? { patterns: Top100.analysis.patterns, top50_priors: Top100.analysis.priors } : {}),
  };
}
// opts (Search from this layout / Clean up this layout): {seeds: [state], cleanupOnly}
function start(opts) {
  opts = opts && opts.seeds ? opts : {};
  runHook("starting", layouts[activeIdx]);
  engineRestarting = false;
  const problem = preflight();
  if (problem) { showError(problem); $("status").textContent = "Cannot start yet"; return; }
  $("errorBox").hidden = true;
  $("oddsBox").textContent = "";
  $("barFill").style.width = "0";
  $("progressText").textContent = "";
  const sc = cfgState.search;
  const resume = $("resume").checked && !$("resume").disabled;
  const sig = setupSig();
  found = resume && !opts.seeds && foundSig === sig ? found.filter((l) => l.state) : [];
  foundSig = sig;
  if (!found.length || foundScoreSig !== scoreSig()) found = [];   // (continued layouts keep their scores only under the same weights)
  foundScoreSig = scoreSig();
  restoredAt = null;
  followBest = true;
  if (!found.length) {
    if (mine.length) setLayouts([], true);
    else { layouts = []; activeIdx = 0; $("altTabs").hidden = true; $("scoreNote").hidden = true; $("layoutWrap").hidden = true; $("emptyMsg").hidden = false; }
  }
  ensurePool(wantedCores());
  running = true;
  run = {
    sig, dims: [hullRows()[0].length, hullRows().length], t0: Date.now(), round: 0, doneBefore: 0, roundLen: ROUND_SECONDS,
    timeLimit: Math.max(0, +sc.time_limit || 0), restarts: Math.max(0, Math.round(+sc.restarts || 0)),
    rounds: !(+sc.restarts) && !(+sc.stagnation),            // rounds share results between cores
    // from the user's layout: that layout alone, never the saved bests of earlier searches
    firstSeeds: opts.seeds ? opts.seeds.slice() : resume ? loadSavedBest() : [],
    // a search from the user's own layout starts from it alone (no top-100 or deck starts beside it)
    templates: cfgState.use_top && !opts.seeds ? topTemplates().list : [],
    fromLayout: !!opts.seeds, cleanupOnly: !!opts.cleanupOnly,
  };
  if (run.cleanupOnly) Object.assign(run, { rounds: false, restarts: 0, timeLimit: CLEANUP_SECONDS });
  $("startBtn").disabled = true;
  $("stopBtn").disabled = false;
  $("searchFromBtn").disabled = $("cleanFromBtn").disabled = true;
  $("status").textContent = (run.cleanupOnly ? "Cleaning up the layout on 1 core" : `Starting on ${pool.length} core${pool.length > 1 ? "s" : ""}` + (run.fromLayout ? " from your layout" : "")) +
    (anyReady() ? "..." : " (the engine is still loading, the search begins when it is ready)...") +
    "";
  updateSteps();
  runHook("started", run);
  startRound();
}
function stop(msg) {
  // The optimizer is a long synchronous Python loop, so the reliable way to stop it is to end the workers.
  // The best layouts found so far stay on screen and are saved for "Continue".
  pool.forEach((p) => p.w.terminate());
  pool = [];
  engineRestarting = true;
  if (run && typeof Results !== "undefined") Results.recordSearch(run, (Date.now() - run.t0) / 1000, true);
  if (run) runHook("ended", run, (Date.now() - run.t0) / 1000, "stopped", msg);
  setIdleUi();
  $("status").textContent = (typeof msg === "string" ? msg + " " : "Stopped. Your best layouts are kept. ") + "Restarting engine...";
  $("progressText").textContent += " (stopped)";
  updateSavedNote();
  $("startBtn").disabled = false;      // a search pressed now waits in the new worker until the engine is loaded
  ensurePool(1);
}

// ---------------------------------------------------------------- results
// the tabs: the found layouts (list), then the user's own (imported / edited, `mine`)
function setLayouts(list, keepTab) {
  list = list || [];
  if (!list.length && !mine.length) return;
  const cur = layouts[activeIdx];
  layouts = list.concat(mine);
  if (cur && mine.includes(cur) && !(followBest && running && list.length)) activeIdx = layouts.indexOf(cur);
  else if (!keepTab || activeIdx >= list.length) activeIdx = 0;
  renderTabs(); renderLayout();
}
function showLayout(l) {
  followBest = false;
  setLayouts(found, true);
  const k = layouts.indexOf(l);
  if (k >= 0) { activeIdx = k; renderTabs(); renderLayout(); }
}
const isMine = (l) => mine.includes(l);
function tabName(i) {
  const l = layouts[i];
  if (isMine(l)) return l.origin + (l.edits ? ` +${l.edits} edit${l.edits > 1 ? "s" : ""}` : "");
  return i === 0 ? "Best" : "Alt " + i;
}
function renderTabs() {
  const box = $("altTabs");
  box.innerHTML = "";
  // alternatives far below the best are noise (scores can be very negative on big hulls): hide them from the tabs
  const best = layouts.length ? layouts[0].score : 0;
  const gap = Math.max(150, 0.6 * Math.abs(best));
  const shown = layouts.map((l, i) => i).filter((i) => i === 0 || isMine(layouts[i]) || layouts[i].score >= best - gap);
  if (!shown.includes(activeIdx)) activeIdx = 0;
  box.hidden = shown.length < 2 && !mine.length;
  shown.forEach((i) => {
    const l = layouts[i];
    const old = isMine(l) ? l.scoreSig !== scoreSig() : foundScoreSig != null && foundScoreSig !== scoreSig();
    const b = el("button", { class: (i === activeIdx ? "active" : "") + (isMine(l) ? " minetab" : ""), text: tabName(i) + ` (${l.score.toFixed(0)}${old ? "*" : ""})`,
      title: (isMine(l) ? ({ Imported: "The layout you imported", Shared: "A layout opened from a share link", History: "A layout from your search history", Saved: "The search's best layout, kept with a project" }[l.origin] || "A layout with your applied edits") + " (kept in this browser)" : "") +
        (old ? (isMine(l) ? " *scored with earlier scoring settings, re-scored when shown" : " *scored with earlier scoring settings") : "") });
    b.setAttribute("aria-pressed", String(i === activeIdx));
    b.onclick = () => { followBest = false; activeIdx = i; renderTabs(); renderLayout(); };
    box.append(b);
  });
  const hidden = layouts.length - shown.length;
  const note = $("scoreNote");
  const bits = [];
  if (best < 0) bits.push("Scores can be negative on big hulls. Higher is better; only compare layouts for the same hull and rooms.");
  if (hidden) bits.push(`${hidden} much weaker alternative${hidden > 1 ? "s" : ""} hidden.`);
  note.textContent = bits.join(" ");
  note.hidden = !bits.length;
  renderCompare(shown);
  updateResultNotes();
  if (typeof Results !== "undefined") Results.afterTabs(shown);      // js/results.js: Compare two layouts
  if (typeof RoomTuner !== "undefined" && RoomTuner.afterTabs) RoomTuner.afterTabs();            // js/roomtuner.js
  if (typeof CompareMatrix !== "undefined" && CompareMatrix.afterTabs) CompareMatrix.afterTabs();   // js/comparematrix.js
}
// side-by-side numbers of the found layouts, best value of each row marked
const COMPARE_ROWS = [
  ["Score", (l) => l.score, 1, (v) => v.toFixed(1)],
  ["Armor tiles placed", (l) => l.stats.armor_tiles, 1],
  ["Armor touching no room", (l) => l.stats.armor_touching_no_room, -1],
  ["Combat rooms with no armor", (l) => l.stats.combat_rooms_without_armor, -1],
  ["Priority rooms with no armor", (l) => l.stats.priority_rooms_without_armor, -1],
  ["Unreachable room pairs", (l) => l.stats.unreachable_pairs, -1],
  ["Average travel", (l) => l.stats.avg_travel, -1, (v) => v.toFixed(1)],
  ["Average worst trip", (l) => l.stats.reach_avg || 0, -1, (v) => v.toFixed(1)],
  ["Average detour", (l) => l.stats.detour_avg || 0, -1, (v) => v.toFixed(1)],
  ["Lifts", (l) => l.stats.lifts, 0],
  ["Vents (unlinked)", (l) => l.stats.vents_unlinked, -1, null, (l) => `${l.stats.vents} (${l.stats.vents_unlinked})`],
  ["Unused open tiles", (l) => l.stats.unused_open_tiles, -1],
];
function renderCompare(shown) {
  const box = $("compareBox"), t = $("compareTable");
  box.hidden = shown.length < 2;
  if (box.hidden) { t.replaceChildren(); return; }
  const name = tabName;
  const head = el("tr", {}, el("th", { text: "" }), ...shown.map((i) => {
    const b = el("button", { type: "button", class: "linkbtn" + (i === activeIdx ? " active" : ""), text: name(i), title: `Show ${name(i)}` });
    b.onclick = () => { followBest = false; activeIdx = i; renderTabs(); renderLayout(); };
    return el("th", { class: "num", ...(i === activeIdx ? { "aria-current": "true" } : {}) }, b);
  }));
  const rows = COMPARE_ROWS.map(([label, get, dir, fmt, show]) => {
    const vals = shown.map((i) => { const v = get(layouts[i]); return typeof v === "number" && isFinite(v) ? v : null; });
    const nums = vals.filter((v) => v != null);
    const target = dir > 0 ? Math.max(...nums) : dir < 0 ? Math.min(...nums) : null;
    const allSame = nums.every((v) => v === nums[0]);
    return el("tr", {}, el("th", { scope: "row", text: label }), ...shown.map((i, k) => {
      const v = vals[k];
      const best = dir && v != null && v === target && !allSame;
      return el("td", { class: "num" + (best ? " best" : "") + (i === activeIdx ? " cur" : ""), title: best ? "Best of the found layouts" : "",
        text: v == null ? "-" : show ? show(layouts[i]) : fmt ? fmt(v) : String(v) });
    }));
  });
  t.replaceChildren(head, ...rows);
}
const esc = Util.esc;   // js/util.js
// colour of a room in the result picture: its category colour (older results without categories: by kind)
function roomColor(r) {
  if (r.cat && CAT[r.cat]) return CAT[r.cat].color;
  if (r.priority) return CAT.reactor.color;
  return r.combat ? CAT.combat.color : CAT.noncombat.color;
}
// short label drawn on a room: initials of its name ("Mining Laser" -> "ML", "Reactor" -> "Re")
function roomShort(r) {
  if (r.short) return r.w === 1 ? r.short[0] : r.short.slice(0, r.w >= 3 ? 4 : 3);
  const base = r.label || r.name.replace(/\s*#\d+$/, "");
  const words = base.split(/[\s/_-]+/).filter(Boolean);
  if (!words.length) return r.sym;
  const t = words.length > 1 ? words.slice(0, 3).map((w) => w[0].toUpperCase()).join("") : words[0].slice(0, 2);
  return r.w === 1 ? t[0] : t;
}
const TILE = 26;
// dark or white label text, whichever reads better on a room colour (same rule as inkFor in js/analyze.js)
function inkOn(hex) {
  const m = /^#([0-9a-f]{6})$/i.exec(String(hex).trim());
  if (!m) return "#fff";
  const lin = [0, 2, 4].map((i) => { const c = parseInt(m[1].slice(i, i + 2), 16) / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
  const L = 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
  return (L + 0.05) / 0.05 > 1.05 / (L + 0.05) ? "#0c111b" : "#fff";
}
// filler bonus rooms: 3x2 green, 2x2 a lighter green so the two can be told apart
const BONUS_3X2_COLOR = "#3f9b57", BONUS_2X2_COLOR = "#7cc576";
const isBonus2x2 = (r) => r.w === 2 && r.h === 2;
const bonusColor = (r) => (isBonus2x2(r) ? BONUS_2X2_COLOR : BONUS_3X2_COLOR);
function layoutSvg(l) {
  const W = l.width, H = l.height, T = TILE;
  // pixel look: square tiles, crisp edges, rooms drawn as raised blocks (light top/left edge, dark bottom/right edge)
  const p = [`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W * T} ${H * T}" width="${W * T}" height="${H * T}" font-family="'IBM Plex Sans',system-ui,sans-serif" shape-rendering="crispEdges">`];
  p.push(`<rect width="${W * T}" height="${H * T}" fill="#060912"/>`);
  l.grid.forEach((row, y) => [...row].forEach((c, x) => {
    if (c !== "#") p.push(`<rect x="${x * T}" y="${y * T}" width="${T}" height="${T}" fill="#2a3560" stroke="#10172b" stroke-width="1"/>`);
  }));
  (l.resource_tiles || []).forEach(([x, y]) => p.push(`<rect x="${x * T}" y="${y * T}" width="${T}" height="${T}" fill="#3a6db5" stroke="#10172b" stroke-width="1"><title>Resource space ${x}, ${y}</title></rect>`));
  const rect = (r, fill, label, tip) => {
    const x = r.x * T + 1, y = r.y * T + 1, w = r.w * T - 2, h = r.h * T - 2;
    p.push(`<g><title>${tip}</title><rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fill}"/>` +
      `<rect x="${x}" y="${y}" width="${w}" height="3" fill="#fff" fill-opacity=".28"/><rect x="${x}" y="${y}" width="3" height="${h}" fill="#fff" fill-opacity=".16"/>` +
      `<rect x="${x}" y="${y + h - 3}" width="${w}" height="3" fill="#000" fill-opacity=".35"/><rect x="${x + w - 3}" y="${y}" width="3" height="${h}" fill="#000" fill-opacity=".25"/>` +
      `<text x="${(r.x + r.w / 2) * T}" y="${(r.y + r.h / 2) * T + 5}" text-anchor="middle" fill="${inkOn(fill)}" font-size="13" font-weight="600">${label}</text></g>`);
  };
  l.rooms.forEach((r) => {
    const tip = `${r.name}` + (r.catLabel ? ` [${r.catLabel}]` : "") + ` (${r.w}x${r.h}) at ${r.x}, ${r.y}` + (r.combat ? ` | armor touching: ${r.armor}` : "");
    rect(r, roomColor(r), esc(roomShort(r)), esc(tip));
  });
  l.bonus.forEach((r) => rect(r, bonusColor(r), "x", esc(`${r.name} at ${r.x}, ${r.y}`)));
  l.armor.forEach(([x, y]) => p.push(`<rect x="${x * T + 2}" y="${y * T + 2}" width="${T - 4}" height="${T - 4}" fill="#e6b93c" stroke="#8a6a14" stroke-width="2"><title>Armor ${x}, ${y}</title></rect>`));
  l.lifts.forEach(([x, y0, y1]) => p.push(`<rect x="${x * T + 3}" y="${y0 * T}" width="${T - 6}" height="${(y1 - y0 + 1) * T}" fill="#38c6d9"><title>Lift x=${x}, y ${y0}-${y1}</title></rect>`));
  l.vents.forEach(([x, y]) => p.push(`<rect x="${x * T + 4}" y="${y * T + 4}" width="${T - 8}" height="${T - 8}" fill="#f5f5f5"><title>Vent ${x}, ${y}</title></rect>`));
  if (l.combat_center) {
    const [cx, cy] = [l.combat_center[0] * T, l.combat_center[1] * T];
    p.push(`<g stroke="#ffffff" stroke-width="2.5" shape-rendering="geometricPrecision"><title>Middle of the combat rooms (anti-air target)</title>` +
      `<circle cx="${cx}" cy="${cy}" r="8" fill="#0c111b" fill-opacity=".55"/><line x1="${cx - 11}" y1="${cy}" x2="${cx + 11}" y2="${cy}"/><line x1="${cx}" y1="${cy - 11}" x2="${cx}" y2="${cy + 11}"/></g>`);
  }
  p.push("</svg>");
  return p.join("");
}
// ---------------------------------------------------------------- power: rooms' draw vs reactors' output
// Game data (data/rooms.json): a room's design at the level the room list gives it (set by the recommender),
// else the best level the hull's ship level allows. Rooms with a custom name have no known power.
function roomDesign(name, level) {
  const g = GameRooms.count ? GameRooms.find(name) : null;
  if (!g || !g.designs || !g.designs.length) return null;
  if (level != null && level !== "") { const d = g.designs.find((x) => x.level === +level); if (d) return d; }
  const ship = currentShip();
  return GameRooms.bestFor(g, ship ? ship.level : null);
}
// list: [{name, level, count}] -> {use, make, known, unknown} (counts of rooms), null when no room is known
function powerOf(list) {
  const p = { use: 0, make: 0, known: 0, unknown: 0 };
  list.forEach((r) => {
    const n = r.count == null ? 1 : +r.count || 0;
    if (!n) return;
    const d = roomDesign(r.name, r.level);
    if (!d) { p.unknown += n; return; }
    p.known += n; p.use += (d.power || 0) * n; p.make += (d.powerGen || 0) * n;
  });
  return p.known ? p : null;
}
// Every top-100 ship's rooms draw more at full power than its reactors make (142-234% in the current data: the game
// shares reactor power between the systems), so only a draw beyond the highest top ship's counts as too much.
function powerLimit() {
  const a = Top100.analysis, r = a && a.recommend && a.recommend.power_range;
  return r && r[0] > 0 ? 1 / r[0] : 1;
}
const powerOver = (p) => p.make > 0 ? p.use > p.make * powerLimit() + 1e-9 : p.use > 0;
function powerText(p) {
  return `${p.use} used / ${p.make} made` + (p.make ? ` (${Math.round((100 * p.use) / p.make)}%)` : "") +
    (p.unknown ? `, ${p.unknown} room${p.unknown > 1 ? "s" : ""} with unknown power not counted` : "");
}
// the found layout's rooms, each at the level its room-list row asks for
function layoutPower(l) {
  const lv = new Map(cfgState.rooms.filter((r) => r.level != null).map((r) => [String(r.name).toLowerCase(), r.level]));
  return powerOf(l.rooms.map((r) => { const name = r.label || r.name; return { name, level: lv.get(String(name).toLowerCase()), count: 1 }; }));
}
function renderLayout() {
  const l = layouts[activeIdx];
  if (!l) return;
  $("emptyMsg").hidden = true; $("layoutWrap").hidden = false;
  $("layoutSvg").innerHTML = layoutSvg(l);
  // the shown layout's score includes the 2x2 bonus rooms and the bonus-room reward (added after the search);
  // layouts are still ranked by the search's own score (l.score)
  $("scoreVal").textContent = (l.final_score ?? l.score).toFixed(1);

  const legend = $("legend"); legend.innerHTML = "";
  const items = [];
  const seen = new Map();
  l.rooms.forEach((r) => { const key = r.cat || (r.priority ? "reactor" : r.combat ? "combat" : "noncombat"); seen.set(key, (seen.get(key) || 0) + 1); });
  ROOM_CATEGORIES.forEach((c) => { if (seen.has(c.id)) items.push([c.color, `${c.label} (${seen.get(c.id)})`]); });
  if (l.combat_center) items.push(["transparent", "\u2316 combat middle (anti-air target)"]);
  items.push(["#e6b93c", "Armor"], ["#38c6d9", "Lift"], ["#f5f5f5", "Vent"], [BONUS_3X2_COLOR, "Bonus room 3x2"]);
  if (l.bonus.some(isBonus2x2)) items.push([BONUS_2X2_COLOR, "Bonus room 2x2"]);
  if (l.resource_tiles && l.resource_tiles.length) items.push(["#3a6db5", "Resource space (r)"]);
  items.forEach(([c, t]) => { const s = el("span"); s.innerHTML = `<i style="background:${c}"></i>`; s.append(t); legend.append(s); });
  updateEditBar(l);
  if (isMine(l) && l.scoreSig !== scoreSig() && !usableHere(l)) { $("scoreVal").textContent += " (re-scoring...)"; rescoreMine(l); }

  const s = l.stats;
  const connectWanted = cfgState.connect_all;
  const defs = [
    ["Average travel", s.avg_travel.toFixed(1)],
    ...(s.reach_max ? [["Worst trip: average / worst room", `${(s.reach_avg || 0).toFixed(1)} / ${s.reach_max.toFixed(0)}` + (s.reach_worst_room ? ` (${s.reach_worst_room})` : "")],
      ["Detour (beyond the most direct route): average / worst", `${(s.detour_avg || 0).toFixed(1)} / ${(s.detour_max || 0).toFixed(0)}`, (s.detour_max || 0) > 40]] : []),
    ["Corner travel max / avg", `${s.corner_travel_max.toFixed(0)} / ${s.corner_travel_avg.toFixed(1)}`],
    ["Unreachable room pairs", s.unreachable_pairs, s.unreachable_pairs > 0], ["Lifts", s.lifts],
    ["Lift usage", Object.entries(s.lift_usage).map(([k, v]) => `x${k}: ${v}`).join(", ") || "-"],
    ["Vents (unlinked)", `${s.vents} (${s.vents_unlinked})`, s.vents_unlinked > 0],
    ["Armor tiles placed", (s.armor_wanted ? `${s.armor_tiles} of ${s.armor_wanted}` : s.armor_tiles) + (s.extra_armor ? ` + ${s.extra_armor} extra in leftover gaps` : ""), s.armor_wanted > s.armor_tiles], ["Armor touching no room", s.armor_touching_no_room, s.armor_touching_no_room > 0],
    ["Combat rooms with no armor", s.combat_rooms_without_armor, s.combat_rooms_without_armor > 0],
    ["Priority rooms with no armor", s.priority_rooms_without_armor, s.priority_rooms_without_armor > 0],
    ["Sweet-spot shortfall / excess", `${s.sweet_spot_shortfall.toFixed(0)} / ${s.sweet_spot_excess}`],
    ["Unused open tiles", s.unused_open_tiles], ["Priority spread", s.priority_spread.toFixed(1)],
  ];
  if (l.bonus.length) defs.push(["Bonus rooms", `${s.bonus_3x2 ?? l.bonus.filter((b) => !isBonus2x2(b)).length} 3x2, ${s.bonus_2x2 ?? l.bonus.filter(isBonus2x2).length} 2x2`]);
  const pw = layoutPower(l);
  if (pw) defs.unshift(["Power used / made" + (pw.unknown ? `; ${pw.unknown} room${pw.unknown > 1 ? "s" : ""} with unknown power not counted` : ""),
    `${pw.use} / ${pw.make}` + (pw.make ? ` (${Math.round((100 * pw.use) / pw.make)}%)` : ""), powerOver(pw)]);
  if (s.boosted_rooms != null && l.rooms.some((r) => r.cat === "booster")) defs.push(["Rooms touching their booster", s.boosted_rooms]);
  const gates = gateHabits(l);
  if (gates) defs.push(...gates);
  if (s.center_rooms) defs.push([`Anti-air distance from combat middle (${s.center_rooms} room${s.center_rooms > 1 ? "s" : ""})`, `${s.center_distance.toFixed(1)} tiles`, s.center_distance / s.center_rooms > 4]);
  const warns = [];
  if (s.armor_wanted > s.armor_tiles) warns.push(`Only ${s.armor_tiles} of the ${s.armor_wanted} armor tiles you asked for fit in this layout (the rooms, lifts and vents left no room for the rest). Remove a room or lower the armor setting.`);
  if (s.unreachable_pairs > 0 && connectWanted) warns.push(`${s.unreachable_pairs} combat room pairs cannot reach each other although "Connect every combat room" is on. Add lifts or vents (Advanced), leave a free column for a lift, or search longer.`);
  const wb = $("layoutWarn"); wb.innerHTML = ""; wb.hidden = !warns.length;
  warns.forEach((w) => wb.append(el("div", { text: w })));
  const sb = $("stats"); sb.innerHTML = "";
  defs.forEach(([k, v, warn]) => sb.append(el("div", { class: "stat" + (warn ? " warn" : "") }, el("b", { text: String(v) }), document.createTextNode(k))));

  const t = $("inventory");
  t.innerHTML = '<tr><th>Room</th><th>Type</th><th>Size</th><th class="nowrap">x, y</th><th>Armor</th></tr>';
  const sorted = l.rooms.map((r) => r).sort((a, b) => a.y - b.y || a.x - b.x);
  sorted.forEach((r) => {
    let armor = "", bad = false;
    if (r.combat) {
      armor = String(r.armor);
      if (r.range) { armor += ` (${r.range[0]}-${r.range[1]})`; bad = r.armor < r.range[0]; }
    }
    const typ = el("td", { class: "typecell" }, el("i", { style: `background:${roomColor(r)}`, title: r.catLabel || "" }), el("span", { class: "tlabel", text: r.catLabel || (r.priority ? "Priority" : r.combat ? "Combat" : "Non-combat") }));
    const tr = el("tr", {}, el("td", { text: r.name }), typ, el("td", { text: `${r.w}x${r.h}` }), el("td", { class: "nowrap", text: `${r.x}, ${r.y}` }), el("td", { class: "nowrap" + (bad ? " bad" : ""), text: armor }));
    t.append(tr);
  });
  l.bonus.forEach((r) => t.append(el("tr", {}, el("td", { text: r.name }), el("td", { class: "typecell" }, el("i", { style: `background:${bonusColor(r)}` }), el("span", { class: "tlabel", text: "Bonus" })), el("td", { text: `${r.w}x${r.h}` }), el("td", { text: `${r.x}, ${r.y}` }), el("td"))));
  if (typeof Results !== "undefined") Results.afterRender(l);        // js/results.js: overlays
}
// how the result places its anti-teleport gates, in the top ships' terms (Top 100 page, Gate placement)
function gateHabits(l) {
  const kind = (r) => (/interdictor/i.test(r.name) ? "tig" : /security gate/i.test(r.name) ? "sg" : "");
  const G = l.rooms.filter((r) => kind(r));
  if (!G.length) return null;
  const liftAt = new Set();
  l.lifts.forEach(([x, a, b]) => { for (let y = a; y <= b; y++) liftAt.add(x + "," + y); });
  const roomAt = new Map();
  l.rooms.forEach((r) => { for (let y = r.y; y < r.y + r.h; y++) for (let x = r.x; x < r.x + r.w; x++) roomAt.set(x + "," + y, r); });
  const side = (r, dx) => Array.from({ length: r.h }, (_, i) => (dx < 0 ? r.x - 1 : r.x + r.w) + "," + (r.y + i));
  const ring = (r) => [...side(r, -1), ...side(r, 1), ...Array.from({ length: r.w }, (_, i) => [(r.x + i) + "," + (r.y - 1), (r.x + i) + "," + (r.y + r.h)]).flat()];
  const reactor = (t) => { const o = roomAt.get(t); return o && (o.cat === "reactor" || o.priority && !o.cat); };
  const out = [];
  const sg = G.filter((r) => kind(r) === "sg"), tig = G.filter((r) => kind(r) === "tig");
  if (sg.length) {
    let lift = 0, lr = 0;
    sg.forEach((r) => {
      const L = side(r, -1), R = side(r, 1);
      const l1 = L.some((t) => liftAt.has(t)), r1 = R.some((t) => liftAt.has(t));
      if (l1 || r1) { lift++; if ((l1 ? R : L).some(reactor)) lr++; }
    });
    out.push([`Security Gates at a lift (with a reactor across)`, `${lift} of ${sg.length} (${lr})`, lift < sg.length]);
  }
  if (tig.length > 1) {
    const paired = tig.filter((r) => ring(r).some((t) => { const o = roomAt.get(t); return o && o !== r && kind(o) === "tig"; })).length;
    out.push(["Interdictor Gates next to another", `${paired} of ${tig.length}`, paired < tig.length]);
  }
  return out;
}
function download(name, text, type) { Util.download(name, text, type); }
// the text Copy coordinates gives (js/layoutio.js; Import a layout reads it back)
function coordsText(l) { return LayoutIO.coordsText(l); }


// ---------------------------------------------------------------- your own layouts: import, suggested edits
// The layout tools run in their own worker (js/worker.js "score" / "edits" -> python/web_driver.py score_layout /
// suggest_edits), so they work while a search runs and never freeze the page.
const MINE_KEY = "shipOptimizerMine.v1";
const CLEANUP_SECONDS = 60;          // Clean up this layout
const EDIT_SECONDS = 5;              // Find better edits (Look longer: EDIT_SECONDS_LONG)
const EDIT_SECONDS_LONG = 20;
const MINE_MAX = 4;
const UNDO_MAX = 5;                  // edits each own tab can undo (kept with the tab in this browser)
// The tool worker answers one call at a time (js/worker.js queues them). A long call (Look longer) can be cancelled:
// the worker is ended (Python cannot be interrupted) and a new one starts loading at once.
let toolW = null, toolSeq = 0, toolReady = false;
const toolWaiting = new Map();       // id -> {resolve, reject, type}
class ToolCancelled extends Error {}
function toolFail(msg, cancelled) {
  toolWaiting.forEach((p) => p.reject(cancelled ? new ToolCancelled(msg) : new Error(msg)));
  toolWaiting.clear();
}
function toolWorker() {
  if (toolW) return toolW;
  toolReady = false;
  const w = toolW = new Worker("js/worker.js");
  w.onmessage = (e) => {
    if (w !== toolW) return;
    const m = e.data;
    if (m.type === "ready") toolReady = true;
    if (m.id == null) { if (m.type === "error") { toolFail(m.message); w.terminate(); toolW = null; } return; }
    const p = toolWaiting.get(m.id);
    if (!p || /_part$/.test(m.type)) return;          // (progress of a long call, e.g. "many_part")
    toolWaiting.delete(m.id);
    if (m.type === "tool_error" || m.type === "error") p.reject(new Error(friendlyError(m.message))); else p.resolve(m);
  };
  w.onerror = (e) => {
    e.preventDefault && e.preventDefault();
    if (w !== toolW) return;
    toolFail("Could not load the Python engine (it is downloaded from a CDN). Check your connection and try again.");
    toolW = null;
  };
  return w;
}
// end the tool worker (every waiting call is rejected with ToolCancelled) and start a fresh one in the background
// (noRestart: Reset everything, Load settings file: the next tool call starts one)
function toolReset(why, noRestart) {
  if (!toolW) return;
  toolW.terminate();
  toolW = null;
  toolReady = false;
  toolFail(why || "Cancelled.", true);
  if (!noRestart) toolWorker();
}
const toolBusy = (type) => [...toolWaiting.values()].some((p) => !type || p.type === type);
async function toolCall(type, extra) {
  // the score uses the learned top-100 patterns: wait for that data first (Top100.load keeps one request), or a
  // layout re-scored right after the page opens would be scored without them
  if (cfgState.learn_top) await Top100.load({ page: true }).catch(() => null);
  const w = toolWorker();
  const id = ++toolSeq;
  const cfg = Object.assign(buildConfig(), extra);
  delete cfg.search;
  return new Promise((resolve, reject) => { toolWaiting.set(id, { resolve, reject, type }); w.postMessage({ type, id, cfg }); });
}
const toolBusyText = () => (toolReady ? "" : " (loading the engine first, about 10 s)");
// own tabs are stored with their undo steps; when the browser's storage is full, without them
function saveMine() {
  try { localStorage.setItem(MINE_KEY, JSON.stringify(mine)); return; } catch (e) { /* full: try without the undo steps */ }
  try { localStorage.setItem(MINE_KEY, JSON.stringify(mine.map((l) => Object.assign({}, l, { undo: [] })))); } catch (e) { /* blocked: ignore */ }
}
const isOwnLayout = (l) => !LayoutIO.layoutProblem(l) && l.state && Array.isArray(l.state.pos) && typeof l.origin === "string" && typeof l.sig === "string";
function restoreMine() {
  let v = null;
  try { v = JSON.parse(localStorage.getItem(MINE_KEY) || "[]"); } catch (e) { v = null; }
  if (!Array.isArray(v)) { mine = []; return; }
  // tabs stored by an older page or damaged are left out (they would not draw); so are broken undo steps
  mine = v.filter(isOwnLayout).slice(-MINE_MAX).map((l) => Object.assign(l, {
    edits: Math.max(0, Math.round(+l.edits || 0)),
    undo: Array.isArray(l.undo) ? l.undo.filter(isOwnLayout).slice(-UNDO_MAX) : [] }));
}
// a layout as one undo step: without its own undo steps (they are the tab's)
const undoStep = (l) => { const c = Object.assign({}, l); delete c.undo; return c; };
// Own tabs scored under other scoring settings (weights, sweet spots, bonus rooms ...) are scored again, one call each
// in the tool worker: after a settings change (a moment later), and when such a tab is shown. A call for a tab that is
// still current is not repeated.
const rescoring = new Map();         // layout -> promise
function rescoreMine(only) {
  const sig = scoreSig();
  const todo = mine.filter((l) => l.scoreSig !== sig && !usableHere(l) && (!only || l === only));
  return Promise.all(todo.map((l) => {
    if (rescoring.has(l)) return rescoring.get(l);
    const p = toolCall("score", { layout: l.state }).then((r) => {
      const k = mine.indexOf(l);
      if (k < 0 || sig !== scoreSig()) return;           // closed meanwhile, or the settings changed again (asked again then)
      if (!r.layout) { l.scoreSig = sig; saveMine(); setEditMsg(`${l.origin}: not legal with the current settings: ${r.problems[0] || ""}`); return; }
      const old = l.final_score ?? l.score;
      const nl = Object.assign(r.layout, { origin: l.origin, edits: l.edits, sig: l.sig, scoreSig: sig, undo: l.undo || [] });
      mine[k] = nl;
      saveMine();
      if (layouts[activeIdx] === l) {
        const keepFollow = followBest;
        showLayout(nl);
        followBest = keepFollow;
        const now = nl.final_score ?? nl.score;
        if (Math.abs(now - old) >= 0.05) setEditMsg(`Re-scored with the current scoring settings: ${old.toFixed(1)} -> ${now.toFixed(1)}.`);
      } else if (layouts.includes(l)) { layouts[layouts.indexOf(l)] = nl; renderTabs(); }
    }).catch((e) => { if (!(e instanceof ToolCancelled)) setEditMsg("Could not re-score your layout: " + (e.message || e)); })
      .finally(() => rescoring.delete(l));
    rescoring.set(l, p);
    return p;
  }));
}
function rescoreShown() { const l = layouts[activeIdx]; return isMine(l) ? rescoreMine(l) : Promise.resolve(); }
let rescoreTimer = null;
function settingsChangedForScore() {
  clearTimeout(rescoreTimer);
  rescoreTimer = setTimeout(() => {
    if (layouts.length) renderTabs();                   // (marks old scores with *, and the note above the tabs)
    if (mine.some((l) => l.scoreSig !== scoreSig())) rescoreMine();
  }, 700);
}
function addMine(l) {
  mine.push(l);
  while (mine.length > MINE_MAX) mine.splice(mine.findIndex((x) => x !== l), 1);
  saveMine();
  showLayout(l);
}
const kindOf = (cat) => catOf(cat).kind;
const labelOf = (cat) => catOf(cat).label;
// "Shield generator" (or an id such as "shield") -> category id
function catFromLabel(t, isId) {
  const n = String(t || "").trim().toLowerCase();
  if (isId) return CAT[n] ? n : null;
  const c = ROOM_CATEGORIES.find((c) => c.label.toLowerCase() === n || c.id === n);
  return c ? c.id : null;
}
const catForName = (name) => { const g = GameRooms.count ? GameRooms.find(name) : null; return g && CAT[g.cat] ? g.cat : null; };

// --- Import a layout
let importParsed = null, importRoomUndo = null;   // the room list before "Use this layout's room list"
function openImport() {
  const box = $("importBox");
  box.hidden = false;
  $("importOut").replaceChildren();
  box.scrollIntoView({ behavior: "smooth", block: "nearest" });
  $("importText").focus();
}
function importNote(cls, lines, ...extra) {
  const n = el("div", { class: "note" + (cls ? " " + cls : "") });
  lines.forEach((t) => n.append(el("div", { text: t })));
  if (extra.length) n.append(el("div", { class: "toolbar tight" }, ...extra));
  $("importOut").replaceChildren(n);
}
// origin: the tab name ("Imported"; "Shared" for a share link). (As a click handler it gets the event: "Imported".)
async function runImport(origin) {
  origin = typeof origin === "string" ? origin : "Imported";
  const parsed = importParsed = LayoutIO.parse($("importText").value);
  if (!parsed.rooms.length) {
    const why = parsed.skipped.slice(0, 3).map((k) => `Line ${k.line} ("${k.text.slice(0, 40)}"): ${k.why || "not understood"}.`);
    importNote("warn", [$("importText").value.trim() ? "No rooms found in that text. Paste the text Copy coordinates gives (one room per line, e.g. \"Small Reactor #1 [Reactor] (3x2) -> 4, 7\") or a layout JSON downloaded from this page." :
      "Paste a layout first (or Load file).", ...why]);
    return;
  }
  const rows = hullRows();
  const mt = LayoutIO.match(parsed, cfgState.rooms, kindOf, labelOf);
  if (!mt.ok) {
    const fix = LayoutIO.roomListFrom(parsed, cfgState.rooms, catFromLabel, catForName);
    const btn = el("button", { type: "button", class: "primary small", text: "Use this layout's room list" });
    btn.title = "Replace the room list (Rooms tab) with the rooms of the pasted layout, then import it. You can undo in the Rooms tab.";
    btn.onclick = () => {
      importRoomUndo = clone(cfgState.rooms);
      cfgState.rooms = fix.rows;
      saveSettings(); buildRooms();
      $("roomsMsg").textContent = `Room list set from the imported layout (${fix.rows.length} room types).`;
      runImport(origin);
    };
    const notes = mt.problems.slice(0, 8);
    if (mt.problems.length > 8) notes.push(`... and ${mt.problems.length - 8} more.`);
    notes.unshift(`The pasted layout does not match your room list (${parsed.rooms.length} rooms pasted, ${cfgState.rooms.reduce((a, r) => a + (r.count || 0), 0)} in the list):`);
    if (fix.missingSize.length) notes.push(`No size given for ${fix.missingSize.join(", ")}: add "(WxH)" to those lines to set the room list from the layout.`);
    else if (fix.guessed.length) notes.push(`Type not known for ${fix.guessed.join(", ")} (set as Other combat; change it in the Rooms tab).`);
    importNote("warn", notes, ...(fix.missingSize.length ? [] : [btn]));
    return;
  }
  // the tool worker does one thing at a time: a running edit search (Look longer takes 20 s) would hold the import up,
  // so it is stopped (Look longer goes on from scratch next time)
  if (toolBusy("edits")) toolReset("Stopped to score the imported layout. Find better edits again to go on.");
  $("importMsg").textContent = "Scoring..." + toolBusyText();
  $("importGo").disabled = true;
  $("importStop").hidden = false;
  let r;
  try { r = await toolCall("score", { layout: mt.state }); }
  catch (e) { importNote(e instanceof ToolCancelled ? "" : "warn", [String(e.message || e)]); return; }
  finally { $("importGo").disabled = false; $("importMsg").textContent = ""; $("importStop").hidden = true; }
  if (!r.layout) {
    const notes = r.problems.slice(0, 10);
    if (r.problems.length > 10) notes.push(`... and ${r.problems.length - 10} more.`);
    importNote("warn", [`The layout does not fit this hull (${rows[0] ? rows[0].length : 0}x${rows.length}) as it is:`, ...notes, "Check that the Hull tab has the ship this layout was made for."]);
    return;
  }
  const l = Object.assign(r.layout, { origin, edits: 0, sig: setupSig(), scoreSig: scoreSig(), undo: [] });
  addMine(l);
  $("importBox").hidden = true;
  const msg = [`${origin}: score ${(l.final_score ?? l.score).toFixed(1)}.`];
  if (parsed.armor.length) {
    const had = new Set(parsed.armor.map(([x, y]) => x + "," + y));
    const same = l.armor.filter(([x, y]) => had.has(x + "," + y)).length;
    msg.push(`Armor is placed by the engine: ${l.armor.length} tiles, ${same} of them where your text has armor (${parsed.armor.length}).`);
  } else msg.push("Armor and bonus rooms are placed by the engine.");
  if (mt.renamed && mt.renamed.length) msg.push(`Matched by type and size: ${mt.renamed.join(", ")}.`);
  if (parsed.skipped.length) {
    const f = parsed.skipped[0];
    msg.push(`${parsed.skipped.length} line${parsed.skipped.length > 1 ? "s" : ""} not understood and left out (first: line ${f.line}, "${f.text.slice(0, 60)}"${f.why ? ": " + f.why : ""}).`);
  }
  if (mt.duplicates && mt.duplicates.length) msg.push(`Listed twice: ${mt.duplicates.slice(0, 3).join(", ")} (both kept).`);
  (r.problems || []).forEach((p) => msg.push(p));
  setEditMsg(msg.join(" "));
  if (importRoomUndo) {
    msg.unshift("Room list set from the layout.");
    setEditMsg(msg.join(" "));
    const old = importRoomUndo;
    importRoomUndo = null;
    const ub = el("button", { type: "button", class: "linkbtn", text: "Undo the room list change" });
    ub.onclick = () => {
      cfgState.rooms = old; saveSettings(); buildRooms();
      setEditMsg("Room list put back (the imported layout belongs to the other list).");
      updateResultNotes();
    };
    $("editMsg").append(" ", ub);
  }
}

// --- Suggested edits, search / clean-up from the shown layout
let editsFor = null, editsRes = null;
function setEditMsg(t) { $("editMsg").textContent = t || ""; }
function layoutSigOf(l) { return isMine(l) ? l.sig : foundSig; }
function usableHere(l) {
  if (!l || !l.state) return "This layout has no saved state (found by an older version of the page): run a search first.";
  if (layoutSigOf(l) !== setupSig()) return "This layout belongs to a different hull or room list than the settings now.";
  return null;
}
function updateEditBar(l) {
  const own = isMine(l);
  const steps = own && l.undo ? l.undo.length : 0;
  $("undoEditBtn").hidden = !steps;
  $("undoEditBtn").textContent = steps > 1 ? `Undo last edit (${steps} left)` : "Undo last edit";
  $("closeMineBtn").hidden = !own;
  $("searchFromBtn").disabled = $("cleanFromBtn").disabled = running;
  if (editsFor !== l) { $("editsBox").hidden = true; $("editsBox").replaceChildren(); editsFor = null; highlight(null); }
}
// outline the rooms, lifts and vents an edit moves: where they are now (dashed) and where they go (solid)
function highlight(marks) {
  const svg = $("layoutSvg").querySelector("svg");
  if (!svg) return;
  const old = svg.querySelector("#hl");
  if (old) old.remove();
  if (!marks || !marks.length) return;
  const NS = "http://www.w3.org/2000/svg", T = TILE;
  const g = document.createElementNS(NS, "g");
  g.setAttribute("id", "hl");
  g.setAttribute("pointer-events", "none");
  const set = (node, attrs) => { Object.entries(attrs).forEach(([k, v]) => node.setAttribute(k, v)); return node; };
  const mk = (tag, attrs) => g.appendChild(set(document.createElementNS(NS, tag), attrs));
  // dim everything else, then outline each moved piece where it is (dashed gold) and where it goes (solid blue), with
  // an arrow between the two (marks come in from / to pairs)
  mk("rect", { width: svg.viewBox.baseVal.width, height: svg.viewBox.baseVal.height, fill: "#000", "fill-opacity": ".5" });
  const defs = mk("defs", {});
  const mkr = set(document.createElementNS(NS, "marker"), { id: "hlArrow", viewBox: "0 0 10 10", refX: "8", refY: "5", markerWidth: "4", markerHeight: "4", orient: "auto-start-reverse" });
  mkr.appendChild(set(document.createElementNS(NS, "path"), { d: "M0,0 L10,5 L0,10 z", fill: "#5cc8ff" }));
  defs.appendChild(mkr);
  marks.forEach((m, i) => {
    const to = m.what === "to";
    mk("rect", { x: m.x * T + 2, y: m.y * T + 2, width: m.w * T - 4, height: m.h * T - 4, fill: to ? "#5cc8ff" : "#ffd65c", "fill-opacity": to ? ".35" : ".12",
      stroke: to ? "#5cc8ff" : "#ffd65c", "stroke-width": 4, ...(to ? {} : { "stroke-dasharray": "7 5" }) });
    const f = marks[i - 1];
    if (to && f && f.what === "from" && f.w === m.w && f.h === m.h && (f.x !== m.x || f.y !== m.y)) {
      mk("line", { x1: (f.x + f.w / 2) * T, y1: (f.y + f.h / 2) * T, x2: (m.x + m.w / 2) * T, y2: (m.y + m.h / 2) * T,
        stroke: "#5cc8ff", "stroke-width": 4, "marker-end": "url(#hlArrow)", "shape-rendering": "geometricPrecision" });
    }
  });
  svg.append(g);
}
async function findEdits(seconds) {
  const l = layouts[activeIdx];
  const bad = usableHere(l);
  if (bad) { setEditMsg(bad); return; }
  if (l.scoreSig !== scoreSig() && isMine(l)) {          // scored under other settings: score it again first
    $("editsBtn").disabled = true;
    $("editsBox").hidden = false;
    $("editsBox").replaceChildren(el("div", { class: "toolbar tight" }, el("span", { class: "spinner", "aria-hidden": "true" }),
      el("span", { class: "muted", text: "Scoring this layout with the current scoring settings first..." + toolBusyText() })));
    try { await rescoreShown(); } finally { $("editsBtn").disabled = false; }
    const nl = layouts[activeIdx];
    if (isMine(nl) && nl.scoreSig === scoreSig()) return findEdits(seconds);
    return;
  }
  const box = $("editsBox");
  editsFor = l; editsRes = null;
  box.hidden = false;
  const cancel = el("button", { type: "button", class: "small", text: "Cancel" });
  cancel.onclick = () => toolReset("Stopped. Find better edits again to start over.");
  box.replaceChildren(el("div", { class: "toolbar tight" }, el("span", { class: "spinner", "aria-hidden": "true" }),
    el("span", { class: "muted", text: `Trying every single hand edit of this layout (about ${seconds} s)...` + toolBusyText() }), cancel));
  box.setAttribute("aria-busy", "true");
  $("editsBtn").disabled = true;
  let r;
  try { r = await toolCall("edits", { layout: l.state, edit_seconds: seconds, top: 5 }); }
  catch (e) {
    if (editsFor === l) box.replaceChildren(el("div", { class: e instanceof ToolCancelled ? "muted" : "note warn", text: String(e.message || e) }));
    setEditMsg($("editMsg").textContent.replace(/ Looking for the next edit\.\.\.$/, ""));
    return;
  }
  finally { $("editsBtn").disabled = false; box.removeAttribute("aria-busy"); }
  if (editsFor !== l) return;               // the user moved on to another tab meanwhile
  editsRes = r;
  setEditMsg($("editMsg").textContent.replace(/ Looking for the next edit\.\.\.$/, ""));
  renderEdits(l, r);
}
function renderEdits(l, r) {
  const box = $("editsBox");
  // elapsed_total: every call for this layout so far (a repeat call that only reads the kept results takes no time)
  const secs = (r.elapsed_total ?? r.elapsed).toFixed(1);
  const cover = r.complete ? `every single edit tried (${r.checked.toLocaleString()} edits in ${secs} s)` :
    `${r.checked.toLocaleString()} edits tried in ${secs} s, about ${Math.round((100 * r.jobs_done) / r.jobs)}% of all (the rest are mostly swaps)`;
  const kids = [];
  if (!r.edits.length) {
    kids.push(el("div", { class: "muted", text: (r.complete ? "No single edit improves this layout: " : "No better edit found so far: ") + cover + "." +
      (r.complete ? " Try Clean up this layout: it also tries several edits in a row." : "") }));
  } else {
    kids.push(el("div", { class: "muted", text: `Best single edits, ${cover}. Point at one to see it on the picture.` }));
    const ol = el("ol", { class: "editlist" });
    r.edits.forEach((e) => {
      const ap = el("button", { type: "button", class: "small", text: "Apply" });
      ap.onclick = () => applyEdit(l, e);
      const li = el("li", {}, el("span", { class: "gain", text: "+" + e.gain.toFixed(1), title: "Score gain" }), el("span", { class: "etext", text: e.text }), ap);
      li.addEventListener("mouseenter", () => highlight(e.marks));
      li.addEventListener("mouseleave", () => highlight(null));
      li.addEventListener("focusin", () => highlight(e.marks));
      li.addEventListener("focusout", () => highlight(null));
      ol.append(li);
    });
    kids.push(ol);
  }
  if (!r.complete) {
    const more = el("button", { type: "button", class: "small", text: `Look longer (${EDIT_SECONDS_LONG} s)` });
    more.onclick = () => findEdits(EDIT_SECONDS_LONG);
    kids.push(el("div", { class: "toolbar tight" }, more));
  }
  box.replaceChildren(...kids);
}
function applyEdit(from, e) {
  const kb = $("editsBox").contains(document.activeElement);     // applied from the keyboard
  // Undo puts back the layout before: an own layout itself, a found one as an "Edited" copy in this tab
  const before = isMine(from) ? undoStep(from) : Object.assign(undoStep(from), { origin: "Edited", edits: 0, sig: layoutSigOf(from), scoreSig: foundScoreSig });
  const nl = Object.assign(e.layout, { origin: isMine(from) ? from.origin : "Edited", edits: (isMine(from) ? from.edits || 0 : 0) + 1, sig: layoutSigOf(from),
    scoreSig: scoreSig(), undo: ((isMine(from) && from.undo) || []).concat([before]).slice(-UNDO_MAX) });
  const k = mine.indexOf(from);
  if (k >= 0) { mine[k] = nl; saveMine(); showLayout(nl); } else addMine(nl);
  setEditMsg(`Applied: ${e.text} (+${e.gain.toFixed(1)}). Looking for the next edit...`);
  // keyboard users: the Apply button is gone with the old list; keep the focus in the edits box for the next one
  findEdits(EDIT_SECONDS).then(() => { if (kb) { const b = $("editsBox").querySelector("button") || $("editsBtn"); b.focus({ preventScroll: true }); } });
  if (kb) $("editsBox").focus({ preventScroll: true });
}
function undoEdit() {
  const l = layouts[activeIdx];
  const k = mine.indexOf(l);
  if (k < 0 || !l.undo || !l.undo.length) return;
  const p = Object.assign({}, l.undo[l.undo.length - 1], { undo: l.undo.slice(0, -1) });
  mine[k] = p;
  saveMine(); showLayout(p);
  setEditMsg("Last edit undone." + (p.undo.length ? ` ${p.undo.length} more can be undone.` : ""));
}
function closeMine() {
  const l = layouts[activeIdx], k = mine.indexOf(l);
  if (k < 0) return;
  mine.splice(k, 1); saveMine();
  activeIdx = 0;
  if (!found.length && !mine.length) { layouts = []; $("altTabs").hidden = true; $("scoreNote").hidden = true; $("layoutWrap").hidden = true; $("emptyMsg").hidden = false; $("compareBox").hidden = true; updateResultNotes(); return; }
  setLayouts(found, false);
}
function startFromShown(cleanupOnly) {
  if (running) return;
  const l = layouts[activeIdx];
  const bad = usableHere(l);
  if (bad) { setEditMsg(bad); return; }
  setEditMsg(cleanupOnly ? `Cleaning up this layout for ${CLEANUP_SECONDS} s; the result replaces the Best and Alt tabs (your own tabs stay).` : "Searching from this layout; its results replace the Best and Alt tabs (your own tabs stay).");
  start({ seeds: [l.state], cleanupOnly });
}
$("importBtn").onclick = openImport;
$("importBtn2").onclick = openImport;
$("importCancel").onclick = () => { $("importBox").hidden = true; $("importBtn").focus(); };
$("importStop").onclick = () => toolReset("Import cancelled.");
// Ctrl+Enter (Cmd+Enter) checks the pasted text, Escape closes the box
$("importText").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); if (!$("importGo").disabled) runImport(); }
});
$("importBox").addEventListener("keydown", (e) => { if (e.key === "Escape") { e.preventDefault(); $("importCancel").click(); } });
$("importGo").onclick = runImport;
$("importFileBtn").onclick = () => $("importFile").click();
$("importFile").onchange = async (e) => {
  const f = e.target.files[0];
  e.target.value = "";
  if (!f) return;
  $("importText").value = await f.text();
  runImport();
};
$("editsBtn").onclick = () => findEdits(EDIT_SECONDS);
$("searchFromBtn").onclick = () => startFromShown(false);
$("cleanFromBtn").onclick = () => startFromShown(true);
$("undoEditBtn").onclick = undoEdit;
$("closeMineBtn").onclick = closeMine;


// ---------------------------------------------------------------- current hull, steps bar
function hullRows() { return cfgState.hull.split("\n").map((r) => r.trim()).filter(Boolean); }
const isSampleHull = () => hullRows().join("\n") === DEFAULTS.hull && !currentShip();
function currentShip() { return Hulls.count ? Hulls.byRows(hullRows())[0] || null : null; }
function updateHullBadge() {
  const b = $("hullBadge");
  if (!b) return;
  const s = currentShip();
  b.hidden = !s;
  if (s) b.textContent = s.name + (s.level != null ? ` · level ${s.level}` : "");
  if (typeof updatePlanLevel === "function") updatePlanLevel();
  updateSteps();
}
function planReady() { try { return !!planResult && !planBefore && !$("planOut").hidden; } catch (e) { return false; } }
function updateSteps() {
  if (!$("steps")) return;
  const rows = hullRows(), s = currentShip();
  const tiles = rows.join("").replace(/[^xr]/g, "").length;
  $("stepHull").textContent = s ? `${s.name}${s.level != null ? ", level " + s.level : ""}` : tiles ? `sample hull, ${tiles} tiles - pick yours` : "no hull yet";
  const n = cfgState.rooms.reduce((a, r) => a + (r.count || 0), 0);
  const used = cfgState.rooms.reduce((a, r) => a + (r.count || 0) * r.w * r.h, 0) + (cfgState.settings.ARMOR_COUNT || 0);
  $("stepRooms").textContent = n ? (used > tiles ? (planReady() ? "Recommended rooms ready - press Use these rooms" : `${n} rooms - too many for the hull, try Recommend rooms`) : `${n} rooms`) : "no rooms yet";
  $("stepRooms").classList.toggle("bad", used > tiles);
  $("stepSearch").textContent = running ? "searching..." : found.length ? `best score ${found[0].score.toFixed(0)}` : anyReady() ? "ready" : engineFailed ? "unavailable (offline?)" : "loading Python...";
  watchRun();
  updateSavedNote();
  if ($("staleNote")) updateResultNotes();
  // the sample hull the page starts with is not "done": the user has not picked a ship yet
  // results for the sample hull: say so (a first-time user may press Start before picking a ship)
  const sn = $("sampleNote");
  if (sn) sn.hidden = !(isSampleHull() && (running || found.length));
  const done = { hull: !!tiles && !isSampleHull(), rooms: n > 0 && used <= tiles, search: found.length > 0 };
  document.querySelectorAll("#steps li").forEach((li) => li.classList.toggle("done", !!done[li.dataset.step]));
}
// settings tabs (Hull / Rooms / Search / Advanced): the steps bar, the empty-results guide and the "Next" buttons switch them
const TAB_KEY = "shipOptimizerTab.v1";
function showTab(name, scroll) {
  const panes = document.querySelectorAll(".tabpane");
  if (![...panes].some((p) => p.dataset.tab === name)) name = "hull";
  panes.forEach((p) => { p.hidden = p.dataset.tab !== name; });
  document.querySelectorAll("#paneTabs [data-tab]").forEach((b) => {
    b.classList.toggle("active", b.dataset.tab === name);
    b.setAttribute("aria-selected", String(b.dataset.tab === name));
  });
  document.querySelectorAll("#steps li").forEach((li) => li.classList.toggle("current", li.dataset.step === name));
  try { localStorage.setItem(TAB_KEY, name); } catch (e) { /* ignore */ }
  if (name === "rooms" && !planResult && currentShip() && typeof runPlanner === "function") { try { runPlanner(); } catch (e) { /* ignore */ } }
  const aside = document.querySelector("aside.settings");
  aside.scrollTop = 0;
  if (scroll) aside.scrollIntoView({ behavior: "smooth", block: "start" });
}
document.querySelectorAll("[data-tab]:not(.tabpane)").forEach((b) => {
  b.addEventListener("click", () => showTab(b.dataset.tab, !b.closest("aside")));
});
// the Search tab's own Start button mirrors the main one
new MutationObserver(() => { $("startBtn2").disabled = $("startBtn").disabled; }).observe($("startBtn"), { attributes: true, attributeFilter: ["disabled"] });
$("startBtn2").onclick = () => { $("startBtn").click(); document.querySelector("section.results").scrollIntoView({ behavior: "smooth", block: "start" }); };

// ---------------------------------------------------------------- room recommendations (js/recommend.js)
let planResult = null, planBefore = null;
function planLevel() {
  const v = cfgState.plan.level;
  if (v !== "auto") return +v;
  const s = currentShip();
  return s && s.level != null ? s.level : null;
}
function updatePlanLevel() {
  const sel = $("planLevel");
  if (!sel) return;
  const s = currentShip();
  const levels = Hulls.count ? [...new Set(Hulls.search("", 99999).map((h) => h.level).filter((v) => v > 0))].sort((a, b) => a - b) : [];
  const max = levels.length ? levels[levels.length - 1] : 14;
  const auto = s && s.level != null ? `From hull (level ${s.level})` : `From hull (unknown: all levels)`;
  sel.replaceChildren(el("option", { value: "auto", text: auto }),
    ...Array.from({ length: max }, (_, i) => el("option", { value: String(i + 1), text: `Level ${i + 1}` })));
  sel.value = String(cfgState.plan.level);
  if (sel.value !== String(cfgState.plan.level)) sel.value = "auto";
}
function buildPlanner() {
  const p = $("planPrimary"), s = $("planSecondary");
  p.replaceChildren(...Recommender.WEAPONS.map(([k, n]) => el("option", { value: k, text: n })));
  const fillSecondary = () => {
    s.replaceChildren(el("option", { value: "", text: "None (dedicated build)" }),
      ...Recommender.WEAPONS.filter(([k]) => k !== cfgState.plan.primary).map(([k, n]) => el("option", { value: k, text: n })));
    if (cfgState.plan.secondary === cfgState.plan.primary) cfgState.plan.secondary = "";
    s.value = cfgState.plan.secondary || "";
  };
  p.value = cfgState.plan.primary;
  fillSecondary();
  p.onchange = () => { cfgState.plan.primary = p.value; fillSecondary(); saveSettings(); markBuildChip(); };
  s.onchange = () => { cfgState.plan.secondary = s.value; saveSettings(); markBuildChip(); };
  $("planLevel").onchange = (e) => { cfgState.plan.level = e.target.value; saveSettings(); };
  $("planSpecial").checked = !!cfgState.plan.special;
  $("planSpecial").onchange = (e) => { cfgState.plan.special = e.target.checked; saveSettings(); };
  $("planGo").onclick = runPlanner;
  $("planUse").onclick = usePlan;
  $("planUndo").onclick = () => {
    if (!planBefore) return;
    cfgState.rooms = planBefore.rooms; cfgState.settings.ARMOR_COUNT = planBefore.armor; planBefore = null;
    saveSettings(); buildRooms(); buildStructure();
    $("planUndo").hidden = true;
    $("planStatus").textContent = "Your previous room list is back.";
  };
  updatePlanLevel();
}
function setPlanBuild(primary, secondary) {
  cfgState.plan.primary = primary; cfgState.plan.secondary = secondary || "";
  saveSettings(); buildPlanner(); markBuildChip();
}
function markBuildChip() {
  const key = Recommender.buildKey(cfgState.plan.primary, cfgState.plan.secondary);
  [...$("planBuilds").children].forEach((b) => b.classList.toggle("active", b.dataset.key === key));
}
function buildChips() {
  const builds = Recommender.knownBuilds(Top100.analysis).filter((b) => b.ships >= 3);
  $("planBuilds").replaceChildren(...(builds.length ? [el("span", { class: "muted", text: "Top-100 builds:" })] : []),
    ...builds.map((b) => {
      const c = el("button", { class: "small", type: "button", "data-key": b.key, title: `${b.ships} of the top 100 fly this build` }, document.createTextNode(`${b.name} (${b.ships})`));
      c.onclick = () => { setPlanBuild(b.p, b.s); runPlanner(); };
      return c;
    }));
  markBuildChip();
}
function runPlanner() {
  const a = Top100.analysis;
  if (!a || !a.recommend) { $("planStatus").textContent = "Top-100 data is not loaded yet."; return; }
  if (!GameRooms.count) { $("planStatus").textContent = "The game room list is not loaded yet."; return; }
  const rows = hullRows();
  if (!rows.length) { $("planStatus").textContent = "Set a hull first."; return; }
  const level = planLevel();
  planResult = Recommender.recommend(a, { rows, level, primary: cfgState.plan.primary, secondary: cfgState.plan.secondary, special: cfgState.plan.special });
  renderPlan(planResult);
  $("planStatus").textContent = "";
  updateSteps();
}
function renderPlan(r) {
  $("planOut").hidden = false;
  const n = r.rooms.reduce((a, x) => a + x.count, 0);
  const basis = r.basis ? `Based on ${r.basis} top-100 ship${r.basis > 1 ? "s" : ""} with this build (best rank #${r.ranks[0]})` + (r.basis < 8 ? ", blended with similar builds" : "")
    : "No top-100 ship flies exactly this build: based on ships with the same main weapon and the whole top 100";
  $("planSummary").textContent = `${r.build}${r.level != null ? ` for ship level ${r.level}` : " (no ship level: every room allowed)"}: ${n} rooms ` +
    `(${r.tiles} tiles) + ${r.armor} armor on ${r.hullTiles} hull tiles, about ${r.liftTiles} tiles left for lifts and vents. ${basis}.`;
  const t = $("planTable");
  t.replaceChildren(el("tr", {}, el("th", { class: "num", text: "Qty" }), el("th", { text: "Room" }), el("th", { text: "Size" }),
    el("th", { class: "num", text: "Lv" }), el("th", { class: "num", text: "Power", title: "Power made (+) or drawn at most (-), all rooms of the row" })));
  r.rooms.forEach((x) => {
    const c = catOf(x.cat);
    const pw = x.powerGen ? `+${x.powerGen * x.count}` : x.power ? `-${x.power * x.count}` : "";
    const tip = `${x.name} Lv ${x.level} [${c.label}]` + (x.minShip != null ? `, needs ship level ${x.minShip}` : "");
    t.append(el("tr", { title: tip }, el("td", { class: "num", text: String(x.count) }),
      el("td", { class: "typecell" }, el("i", { style: `background:${c.color}` }), document.createTextNode(x.name + (x.fallback ? " *" : "")),
        ...(x.required ? [el("span", { class: "badge", text: "required", title: "Every ship keeps these: always added, never left out to make space" })] : []),
        ...(x.special ? [el("span", { class: "badge", text: "event/premium", title: "Event, premium (starbux) or reward room" })] : [])),
      el("td", { text: `${x.w}x${x.h}` }), el("td", { class: "num", text: String(x.level) }), el("td", { class: "num", text: pw })));
  });
  const notes = r.notes.slice();
  if (GameRooms.hasTiers && r.power.use) {
    const b = r.power.build, P = (v) => Math.round(100 * v) + "%";
    notes.unshift(`Power: reactors make ${r.power.make} of the ${r.power.use} all systems need at full power (${P(r.power.make / r.power.use)}). ` +
      `Top-100 ${r.build.toLowerCase()} ships make ${P(r.power.top)} (middle half ${P(r.power.range[0])}-${P(r.power.range[1])})` +
      (b ? `: ${b.make} made against ${b.use} needed on average. They power systems as needed, not all at once.` : "."));
  }
  else notes.unshift("Room tiers are not in this site's room list yet, so every room level is allowed (they arrive with the next data refresh).");
  const req = r.rooms.filter((x) => x.required);
  if (req.length) notes.push(`Required: ${req.map((x) => `${x.count} ${x.name}`).join(" and ")} (the most this ship level allows) are always included and are never left out to make space.`);
  if (!r.special) notes.push("Event and premium rooms (starbux, rewards, premium bedrooms, starter rooms) are left out; tick Include event and premium rooms to allow them.");
  if (r.rooms.some((x) => x.fallback)) notes.push("* No room top ships use for this type is available at this level; a room of the same type is suggested instead.");
  if (r.locked.length && r.level != null) {
    notes.push("Not available yet at level " + r.level + ": " + r.locked.slice(0, 8).map((l) => `${l.name} (level ${l.minShip})`).join(", ") + (r.locked.length > 8 ? ", ..." : "") + ".");
  }
  $("planNotes").replaceChildren(...notes.map((x) => el("p", { text: x })));
}
function usePlan() {
  if (!planResult) return;
  planBefore = { rooms: clone(cfgState.rooms), armor: cfgState.settings.ARMOR_COUNT };
  cfgState.rooms = planResult.rooms.map((x) => ({ name: x.name, cat: x.cat, w: x.w, h: x.h, count: x.count, armor: "", short: x.short || "", level: x.level }));
  cfgState.settings.ARMOR_COUNT = planResult.armor;
  saveSettings(); buildRooms(); buildStructure(); updateStyleNote();
  $("planUndo").hidden = false;
  updateSteps();
  $("planStatus").textContent = `Room list replaced with the ${planResult.build} (${planResult.armor} armor tiles).`;
}

// ---------------------------------------------------------------- room list tools
function roomsText() {
  return cfgState.rooms.map((r) => `${r.count} x ${r.name} [${catOf(r.cat).label}] ${r.w}x${r.h}` + (r.armor ? ` armor ${r.armor}` : "")).join("\n");
}
function parseRoomsText(text) {
  const out = [];
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*(\d+)\s*x\s+(.+?)\s*\[(.+?)\]\s*(\d+)x(\d+)(?:\s+armor\s+(\d+-\d+))?\s*$/i);
    if (!m) continue;
    const cat = ROOM_CATEGORIES.find((c) => c.label.toLowerCase() === m[3].toLowerCase());
    const g = GameRooms.find(m[2]);
    out.push({ name: m[2], cat: cat ? cat.id : g ? g.cat : "combat", w: +m[4], h: +m[5], count: +m[1], armor: m[6] || "", short: g ? g.short : "" });
  }
  return out;
}
$("roomsClear").onclick = () => {
  if (!cfgState.rooms.length || !confirm("Remove every room from the list?")) return;
  planBefore = { rooms: clone(cfgState.rooms), armor: cfgState.settings.ARMOR_COUNT };
  cfgState.rooms = []; saveSettings(); buildRooms();
  $("planUndo").hidden = false; $("roomsMsg").textContent = "List cleared (Undo in the recommender box brings it back).";
};
$("roomsCopy").onclick = async () => {
  try { await navigator.clipboard.writeText(roomsText()); $("roomsMsg").textContent = "Room list copied."; }
  catch (e) { prompt("Copy this room list:", roomsText()); }
};
$("roomsPaste").onclick = async () => {
  let text = "";
  try { text = await navigator.clipboard.readText(); } catch (e) { /* blocked: ask instead */ }
  if (!parseRoomsText(text).length) text = prompt("Paste a room list (one room per line, as copied from this page):", "") || "";
  const rooms = parseRoomsText(text);
  if (!rooms.length) { $("roomsMsg").textContent = "No rooms found in that text."; return; }
  planBefore = { rooms: clone(cfgState.rooms), armor: cfgState.settings.ARMOR_COUNT };
  cfgState.rooms = rooms; saveSettings(); buildRooms();
  $("planUndo").hidden = false; $("roomsMsg").textContent = `${rooms.length} room types pasted.`;
};

// ---------------------------------------------------------------- wire up
$("startBtn").onclick = start;
$("stopBtn").onclick = () => stop();
$("resetBtn").onclick = () => { if (confirm("Reset all settings to the defaults?")) { if (running) stop("Search stopped to reset the settings."); toolReset("Stopped: settings reset.", true); cfgState = clone(DEFAULTS); saveSettings(); buildAll(); buildTopUi(); buildPlanner(); updateTopNote(); updateStyleNote(); markBuildChip(); } };
// file names say which ship, which layout and its score, so several downloads stay apart
function layoutFileName(ext) {
  const s = currentShip(), l = layouts[activeIdx];
  const base = (s ? s.name : "ship").replace(/[^\w-]+/g, "-").replace(/^-+|-+$/g, "").toLowerCase() || "ship";
  const which = l && isMine(l) ? l.origin.toLowerCase() + (l.edits ? "-" + l.edits + "-edits" : "") : activeIdx ? "alt" + activeIdx : "best";
  return `${base}-layout-${which}` + (l ? `-score-${Math.round(l.score)}` : "") + "." + ext;
}
$("dlJson").onclick = () => download(layoutFileName("json"), JSON.stringify(layouts[activeIdx], null, 2), "application/json");
$("dlSvg").onclick = () => download(layoutFileName("svg"), layoutSvg(layouts[activeIdx]), "image/svg+xml");
$("dlTxt").onclick = () => download(layoutFileName("txt"), coordsText(layouts[activeIdx]) + "\n", "text/plain");
let copyMsgTimer = null;
function copyMsg(t) { $("copyMsg").textContent = t; clearTimeout(copyMsgTimer); copyMsgTimer = setTimeout(() => { $("copyMsg").textContent = ""; }, 4000); }
$("copyCoords").onclick = async () => {
  const text = coordsText(layouts[activeIdx]);
  try { await navigator.clipboard.writeText(text); copyMsg("Coordinates copied."); }
  catch (e) {
    // clipboard blocked (e.g. not https, or no permission): let the user copy it by hand
    prompt("Your browser blocked copying. Select all and copy:", text);
    copyMsg("Copy by hand, or use Download coordinates.");
  }
};
$("zoomBtn").onclick = () => {
  const on = $("layoutSvg").classList.toggle("zoomed");
  $("zoomBtn").setAttribute("aria-pressed", String(on));
  $("zoomBtn").textContent = on ? "Fit to width" : "Zoom in";
};
// keyboard-reachable buttons for the hidden file inputs
$("shipFileBtn").onclick = () => $("shipFile").click();
$("settingsLoadBtn").onclick = () => $("settingsLoad").click();
$("settingsSave").onclick = () => {
  const s = currentShip();
  download(`${s ? s.name.replace(/[^\w-]+/g, "-").toLowerCase() : "ship"}-optimizer-settings.json`, JSON.stringify(Object.assign({ app: "ship-layout-optimizer" }, cfgState), null, 2), "application/json");
  $("settingsMsg").textContent = "Settings saved to a file.";
};
$("settingsLoad").onchange = async (e) => {
  const f = e.target.files[0];
  e.target.value = "";
  if (!f) return;
  try {
    const s = JSON.parse(await f.text());
    if (!s || typeof s !== "object" || typeof s.hull !== "string" || !Array.isArray(s.rooms)) throw new Error("it is not a settings file saved from this page");
    if (running) stop("Search stopped to load a settings file.");
    toolReset("Stopped: a settings file was loaded.", true);
    delete s.app;
    try { localStorage.setItem(STORE_KEY, JSON.stringify(s)); } catch (x) { /* blocked: handled below */ }
    cfgState = loadSettings();
    if (cfgState.hull !== s.hull) cfgState = Object.assign(clone(DEFAULTS), s);   // storage blocked: use the file as is
    saveSettings(); buildAll(); buildTopUi(); buildPlanner(); updateTopNote(); updateStyleNote(); updateHullBadge(); markBuildChip();
    $("settingsMsg").textContent = `Loaded ${f.name}.`;
  } catch (err) { $("settingsMsg").textContent = "Could not load that file: " + err.message; }
};
// leaving the page ends a running search
window.addEventListener("beforeunload", (e) => { if (running) { e.preventDefault(); e.returnValue = ""; } });
buildAll();
buildShipFinder();
buildTopUi();
buildPlanner();
showTab((() => { try { return localStorage.getItem(TAB_KEY) || "hull"; } catch (e) { return "hull"; } })());
Promise.all([Hulls.load(false).catch(() => null), Top100.load({ page: true })]).then(() => {
  const params = new URLSearchParams(location.search);
  const id = parseInt(params.get("ship"), 10);   // link from the Top 100 page
  const ship = isNaN(id) ? null : Hulls.byId(id);
  const build = (params.get("build") || "").split(/[+ ]/);   // ...&build=missile+hangar: open the recommender for it
  if (ship) {
    shipSelect(ship, -1);   // preview + Extended resource tiles, same as picking it by hand
    $("shipUse").click();
    $("shipStatus").textContent = $("shipStatus").textContent.replace(/\. Next:.*$/, " from the Top 100 page.");
  }
  if (location.search) history.replaceState(null, "", location.pathname);
  updateTopNote(); updateStyleNote(); updateHullBadge(); buildChips();
  if (build[0] && Recommender.WEAPONS.some(([k]) => k === build[0])) {
    setPlanBuild(build[0], build[1] || "");
    cfgState.plan.level = "auto";
    showTab("rooms");
    GameRooms.load().then(() => { runPlanner(); $("planner").scrollIntoView({ block: "start" }); });
  }
});
GameRooms.load().then((n) => {
  if (!n) return;
  GameRooms.fillDatalist($("gameRoomNames"));
  cfgState.rooms.forEach((r) => {
    const g = GameRooms.find(r.name);
    if (!g) return;
    if (!r.short) r.short = g.short;
    // rooms saved before utility was split up: move game rooms still marked "utility" to their category
    if (r.cat === "utility" && g.cat !== "utility" && CAT[g.cat]) r.cat = g.cat;
  });
  saveSettings();
  $("roomLibNote").textContent = `Type a room name to use one of ${n} game rooms (real size and type filled in automatically; list from ${GameRooms.updated}).`;
  buildRooms();
  if (layouts[activeIdx]) renderLayout();          // power of the shown layout needs the game room data
});
restoreMine();
restoreResults();
if (!found.length && mine.length) setLayouts([], false);
updateSavedNote();
// the engine (Pyodide, ~10 MB) starts once the page's own data is in, so the first paint does not wait on it
Promise.all([Top100.load({ page: true }).catch(() => null), GameRooms.load()]).finally(() => { if (!pool.length) ensurePool(1); });
