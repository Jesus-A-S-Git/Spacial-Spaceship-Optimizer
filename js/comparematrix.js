"use strict";
// Compare matrix (optimizer page, under the found layouts): up to six layouts side by side, picked from the layout
// tabs, the search history, the saved projects and the top-100 layouts on the same hull. Every layout is scored again
// with the settings' weights (web_driver.score_variants, js/worker.js "variants"; each with its own hull, room list
// and armor count), so the numbers compare: a small picture, the score, every score term and key measures, with the
// best value of each row marked. The table downloads as CSV (Util.csv).
const CompareMatrix = (() => {
  const MAX = 6;
  // ---------------------------------------------------------------- logic (Node tests: tools/test_optimizer_extras.js)
  // measures under the score terms: [label, value of a layout, better: 1 higher, -1 lower, 0 neither, decimals]
  const MEASURES = [
    ["Rooms", (l) => l.rooms.length, 0, 0],
    ["Armor tiles", (l) => l.stats.armor_tiles, 0, 0],
    ["Armor touch points (weighted)", (l) => l.stats.weighted_touchpoints, 1, 1],
    ["Combat rooms with no armor", (l) => l.stats.combat_rooms_without_armor, -1, 0],
    ["Lifts", (l) => l.stats.lifts, 0, 0],
    ["Vents", (l) => l.stats.vents, 0, 0],
    ["Average travel", (l) => l.stats.avg_travel, -1, 1],
    ["Worst trip (average)", (l) => l.stats.reach_avg, -1, 1],
    ["Unreachable room pairs", (l) => l.stats.unreachable_pairs, -1, 0],
    ["Unused open tiles", (l) => l.stats.unused_open_tiles, -1, 0],
  ];
  const num = (v) => (typeof v === "number" && isFinite(v) ? v : null);
  // which cells of a row are the best (none when every value is the same or there is no better direction)
  function bestOf(vals, dir) {
    const nums = vals.filter((v) => v != null);
    if (!dir || nums.length < 2) return vals.map(() => false);
    const target = dir > 0 ? Math.max(...nums) : Math.min(...nums);
    if (nums.every((v) => Math.abs(v - nums[0]) < 1e-9)) return vals.map(() => false);
    return vals.map((v) => v != null && Math.abs(v - target) < 1e-9);
  }
  // items: [{name, layout, terms}] (layout / terms null when it could not be scored) -> {cols, rows: [{label, vals, dir, dec, best, kind}]}
  function matrix(items) {
    const rows = [];
    const add = (label, vals, dir, dec, kind) => rows.push({ label, vals, dir, dec, kind, best: bestOf(vals, dir) });
    add("Score", items.map((it) => (it.layout ? num(it.layout.final_score ?? it.layout.score) : null)), 1, 1, "score");
    const keys = [];
    items.forEach((it) => (it.terms || []).forEach(([k, label]) => { if (!keys.some((x) => x[0] === k)) keys.push([k, label]); }));
    keys.forEach(([k, label]) => {
      const vals = items.map((it) => { if (!it.terms) return null; const t = it.terms.find((x) => x[0] === k); return t ? num(t[2]) : 0; });
      if (vals.some((v) => v != null && Math.abs(v) > 1e-9)) add(label, vals, 1, 1, "term");
    });
    MEASURES.forEach(([label, get, dir, dec]) => add(label, items.map((it) => { try { return it.layout ? num(get(it.layout)) : null; } catch (e) { return null; } }), dir, dec, "measure"));
    return { cols: items.map((it) => ({ name: it.name, error: it.error || null })), rows };
  }
  const fmt = (v, dec) => (v == null ? "-" : v.toFixed(dec));
  function csvRows(m) {
    const out = [["", ...m.cols.map((c) => c.name)]];
    m.rows.forEach((r) => out.push([r.kind === "term" ? "Score term: " + r.label : r.label, ...r.vals.map((v) => (v == null ? "" : +v.toFixed(Math.max(r.dec, 2))))]));
    return out;
  }
  // one room per row, sorted by kind (the engine's room order is priority, combat, non-combat, resource rows), for a
  // top-100 layout (Top100.parse rooms [x, y, w, h, cat, short, name])
  function topRows(rooms) {
    const order = ["priority", "combat", "noncombat", "resource"];
    return rooms.map((r) => ({ r, k: order.indexOf(catOf(r[4]).kind) })).sort((a, b) => a.k - b.k)
      .map(({ r }) => ({ name: r[6] || catOf(r[4]).label, cat: catOf(r[4]).id, w: r[2], h: r[3], count: 1, armor: "", short: r[5] || "" }));
  }
  const logic = { matrix, csvRows, topRows, bestOf, MAX };
  if (typeof document === "undefined" || !document.getElementById("matrixBox")) return logic;

  // ---------------------------------------------------------------- page
  const { el } = Util;
  const store = (() => { try { localStorage.getItem("x"); return localStorage; } catch (e) { return null; } })();
  let picked = [];         // [{id, name, variant, tab}]
  let last = null;         // {items, m}
  const when = (t) => new Date(t).toLocaleString([], { dateStyle: "short", timeStyle: "short" });
  const structure = (s) => { const o = {}; ["ARMOR_COUNT", "MIN_LIFTS", "MAX_LIFTS", "START_LIFTS", "VENT_COUNT"].forEach((k) => { if (s && s[k] != null) o[k] = s[k]; }); return o; };
  // every layout that can be picked, by source
  function sources() {
    const groups = [];
    const tabs = [];
    layouts.forEach((l, i) => {
      if (!l || !l.state || usableHere(l)) return;
      tabs.push({ id: "tab:" + i + ":" + (l.final_score ?? l.score), name: tabName(i), tab: l, variant: { layout: l.state } });
    });
    groups.push(["Layout tabs", tabs]);
    const hist = (store && typeof SearchHistory !== "undefined" ? SearchHistory.list(store) : []).filter((e) => e.layout && e.layout.state && Array.isArray(e.hull)).map((e) => ({
      id: "hist:" + e.t, name: `${e.hullName} ${when(e.t)}`,
      variant: { hull: e.hull, rooms: RoomTuner.engineRows(e.rooms), settings: e.armor != null ? { ARMOR_COUNT: e.armor } : {}, layout: e.layout.state } }));
    groups.push(["Search history", hist]);
    const proj = [];
    (store && typeof Projects !== "undefined" ? Projects.load(store) : []).forEach((p) => {
      const c = p.config || {};
      if (typeof c.hull !== "string" || !Array.isArray(c.rooms)) return;
      (p.tabs || []).forEach((l, k) => {
        if (!l || !l.state) return;
        proj.push({ id: `proj:${p.id}:${k}`, name: `${p.name}: ${l.origin || "tab " + (k + 1)}`,
          variant: { hull: c.hull.split("\n").map((r) => r.trim()).filter(Boolean), rooms: RoomTuner.engineRows(c.rooms), settings: structure(c.settings), layout: l.state } });
      });
    });
    groups.push(["Projects", proj]);
    const ship = currentShip(), top = [];
    if (ship && typeof Top100 !== "undefined") {
      Top100.forShip(ship.id).slice(0, 30).forEach((raw) => {
        const p = Top100.parse(raw);
        const s = cfgState.settings;
        // (on the ship's own hull: an Extended hull's resource tiles can sit where the player has a lift)
        top.push({ id: "top:" + p.rank + ":" + p.player, name: `#${p.rank} ${p.player}`,
          variant: { hull: ship.rows, rooms: RoomTuner.engineRows(topRows(p.rooms)), template: { rooms: p.rooms.map((r) => r.slice(0, 5)), lifts: p.lifts, vents: p.vents },
            settings: { ARMOR_COUNT: p.armor.length, MIN_LIFTS: Math.min(s.MIN_LIFTS, p.lifts.length), MAX_LIFTS: Math.max(s.MAX_LIFTS, p.lifts.length), VENT_COUNT: Math.max(s.VENT_COUNT, p.vents.length) } } });
      });
    }
    groups.push([ship ? `Top 100 on ${ship.name}` : "Top 100 (pick a game hull first)", top]);
    return groups;
  }
  let srcMap = new Map();
  function fillPicker() {
    const sel = $("matrixSrc");
    const groups = sources();
    srcMap = new Map();
    sel.replaceChildren(el("option", { value: "", text: "Pick a layout to add..." }), ...groups.filter(([, list]) => list.length).map(([label, list]) => {
      const g = el("optgroup", { label });
      list.forEach((s) => { srcMap.set(s.id, s); const o = el("option", { value: s.id, text: s.name }); if (picked.some((p) => p.id === s.id)) o.disabled = true; g.append(o); });
      return g;
    }));
    $("matrixAdd").disabled = picked.length >= MAX;
  }
  function renderPicked() {
    const box = $("matrixPicked");
    box.replaceChildren(...picked.map((p, i) => {
      const x = el("button", { type: "button", class: "small icon", text: "\u00d7", "aria-label": `Remove ${p.name} from the comparison` });
      x.onclick = () => { picked.splice(i, 1); renderPicked(); fillPicker(); };
      return el("span", { class: "chip mxchip" }, document.createTextNode(p.name + " "), x);
    }));
    $("matrixGo").disabled = !picked.length;
    $("matrixMsg").textContent = picked.length ? `${picked.length} of ${MAX} picked.` : "Pick up to six layouts.";
  }
  function addPick(id) {
    const s = srcMap.get(id);
    if (!s || picked.length >= MAX || picked.some((p) => p.id === id)) return;
    picked.push(s);
    renderPicked(); fillPicker();
  }
  async function compare() {
    if (!picked.length) return;
    const list = picked.slice();
    $("matrixGo").disabled = true;
    $("matrixMsg").textContent = `Scoring ${list.length} layout${list.length > 1 ? "s" : ""} with your weights${toolBusyText()}...`;
    try {
      const r = await toolCall("variants", { seconds: 0, variants: list.map((p, k) => Object.assign({ key: k }, p.variant)) });
      const items = list.map((p, k) => { const it = r.items.find((x) => x.key === k) || {}; return { name: p.name, tab: p.tab, layout: it.layout || null, terms: it.terms || null, error: it.error }; });
      last = { items, m: matrix(items) };
      render();
      const bad = items.filter((it) => !it.layout).length;
      $("matrixMsg").textContent = `Scored with the weights in the settings${bad ? `; ${bad} could not be scored` : ""}.`;
    } catch (e) {
      $("matrixMsg").textContent = "Could not compare: " + e.message;
    } finally { $("matrixGo").disabled = !picked.length; }
  }
  function render() {
    const t = $("matrixTable");
    $("matrixCsv").hidden = !last;
    if (!last) { t.replaceChildren(); return; }
    const { items, m } = last;
    const head = el("tr", {}, el("th", { text: "" }), ...items.map((it) => {
      const th = el("th", { class: "num mxhead", scope: "col" });
      if (it.tab && layouts.includes(it.tab)) {
        const b = el("button", { type: "button", class: "linkbtn", text: it.name, title: `Show ${it.name}` });
        b.onclick = () => showLayout(it.tab);
        th.append(b);
      } else th.append(document.createTextNode(it.name));
      return th;
    }));
    const pics = el("tr", { class: "mxpics" }, el("th", { scope: "row", text: "Picture" }), ...items.map((it) => {
      const td = el("td", { class: "mxpic" });
      if (it.layout) { td.innerHTML = layoutSvg(it.layout); const s = td.querySelector("svg"); if (s) { s.removeAttribute("width"); s.removeAttribute("height"); s.setAttribute("role", "img"); s.setAttribute("aria-label", `Picture of ${it.name}`); } }
      else td.append(el("span", { class: "bad", text: it.error || "Not scored" }));
      return td;
    }));
    let group = "";
    const rows = [];
    m.rows.forEach((r) => {
      const g = r.kind === "term" ? "Score terms (points)" : r.kind === "measure" ? "Measures" : "";
      if (g && g !== group) { group = g; rows.push(el("tr", { class: "mxgroup" }, el("th", { scope: "rowgroup", colspan: String(items.length + 1), text: g }))); }
      rows.push(el("tr", { class: r.kind === "score" ? "mxscore" : "" }, el("th", { scope: "row", text: r.label }),
        ...r.vals.map((v, k) => el("td", { class: "num" + (r.best[k] ? " best" : ""), title: r.best[k] ? "Best of these layouts" : "", text: fmt(v, r.dec) }))));
    });
    t.replaceChildren(head, pics, ...rows);
  }
  $("matrixSrc").onchange = () => { const v = $("matrixSrc").value; if (v) addPick(v); };
  $("matrixAdd").onclick = () => { const v = $("matrixSrc").value; if (v) addPick(v); else $("matrixSrc").focus(); };
  $("matrixGo").onclick = compare;
  $("matrixClear").onclick = () => { picked = []; last = null; renderPicked(); fillPicker(); render(); $("matrixMsg").textContent = "Cleared."; };
  $("matrixCsv").onclick = () => {
    if (!last) return;
    const s = currentShip();
    Util.download(`${(s ? s.name : "ship").replace(/[^\w-]+/g, "-").toLowerCase()}-layout-compare.csv`, Util.csv(csvRows(last.m)), "text/csv");
    $("matrixMsg").textContent = "Table saved as CSV.";
  };
  $("matrixBox").addEventListener("toggle", () => { if ($("matrixBox").open) fillPicker(); });
  function afterTabs() {
    $("matrixBox").hidden = false;
    if ($("matrixBox").open) fillPicker();
  }
  renderPicked();
  return Object.assign({ afterTabs }, logic);
})();
if (typeof module !== "undefined" && module.exports) module.exports = CompareMatrix;
