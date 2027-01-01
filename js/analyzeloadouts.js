"use strict";
// Top 100 page: the Loadouts tab, the Hull guide's gallery and placement consensus (data/top_loadouts.json from
// tools/loadouts_top.py), "Copy to optimizer" links on top layouts, and "Download CSV" on every table.
// Uses the helpers of js/analyze.js and js/analyzeguides.js; js/share.js makes the optimizer links.

// ---------------------------------------------------------------- Copy to optimizer
// A top layout as an optimizer share link (#layout=...): its hull (Extended tiles as resource space), the room list
// (one row per room design and size) and the room, lift and vent positions; the optimizer places the armor.
function topSharePayload(l) {
  const ship = Hulls.byId(l.ship_id);
  if (!ship) return null;
  let hull = ship.rows;
  if (Hulls.isExtended(ship.name)) {
    const ext = Hulls.extendedResources(ship);
    if (ext.rows) hull = ext.rows;
  }
  const p = Top100.parse(l);
  // players do put other rooms, lifts and vents on some Extended tiles: those tiles stay plain hull, so the real
  // layout fits
  if (hull !== ship.rows) {
    const g = hull.map((r) => [...r]);
    const plain = (x, y) => { if (g[y] && g[y][x] === "r") g[y][x] = "x"; };
    p.rooms.forEach(([x, y, w, h, cat]) => {
      if (catOf(cat).kind === "resource") return;
      for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) plain(xx, yy);
    });
    p.lifts.forEach(([x, a, b]) => { for (let y = a; y <= b; y++) plain(x, y); });
    p.vents.forEach(([x, y]) => plain(x, y));
    hull = g.map((r) => r.join(""));
  }
  const rows = new Map();
  p.rooms.forEach(([x, y, w, h, cat, short, name]) => {
    const key = [name, cat, w, h].join("|");
    if (!rows.has(key)) rows.set(key, { name: String(name || catOf(cat).label).slice(0, 80), cat, w, h, count: 0, armor: "", short: String(short || "").slice(0, 8), pos: [] });
    const r = rows.get(key);
    r.count++;
    r.pos.push(x, y);
  });
  const list = [...rows.values()];
  if (!list.length || list.length > 120 || list.some((r) => r.count > 99 || r.w > 20 || r.h > 20)) return null;
  return { v: 1, name: `#${l.rank} ${l.name} (${l.ship_name})`, hull, rooms: list.map(({ pos, short, ...r }) => (short ? { ...r, short } : r)),
    pos: list.flatMap((r) => r.pos), lifts: p.lifts.map((s) => s.slice(0, 3)), vents: p.vents.map((v) => v.slice(0, 2)), armor: p.armor.length, score: null };
}
const shareCodes = new Map();
function topShareLink(l) {
  if (!shareCodes.has(l.rank)) {
    const p = topSharePayload(l);
    shareCodes.set(l.rank, p && typeof Share !== "undefined" ? Share.encode(p).then((c) => (c.length <= Share.MAX_CODE ? "index.html#layout=" + c : null)).catch(() => null) : Promise.resolve(null));
  }
  return shareCodes.get(l.rank);
}
// <a> that opens the optimizer with this layout's hull, room list and layout (until the link is made, and when it
// cannot be: the hull only, ?ship=)
function copyToOptimizer(l, text) {
  const a = el("a", { class: "btnlink small copyopt", href: optimizerLink(l.ship_id), text: text || "Copy to optimizer",
    title: `Open the optimizer with the ${l.ship_name} hull, #${l.rank} ${l.name}'s room list and this layout (your own hull and room list can be brought back there)` });
  topShareLink(l).then((href) => { if (href) a.href = href; else a.title = "This layout is too big for a link: opens its hull in the optimizer"; });
  return a;
}

// ---------------------------------------------------------------- Download CSV (every table on the page)
function tableCsv(t) {
  const grid = [];
  [...t.rows].forEach((tr) => {
    const row = [];
    [...tr.cells].forEach((c) => {
      const copy = c.cloneNode(true);
      copy.querySelectorAll(".btnlink, .csvbar").forEach((x) => x.remove());
      const text = copy.textContent.replace(/\u200b/g, "").replace(/\s+/g, " ").trim();
      row.push(text);
      for (let i = 1; i < (+c.getAttribute("colspan") || 1); i++) row.push("");
    });
    grid.push(row);
  });
  const w = Math.max(0, ...grid.map((r) => r.length));
  const keep = [...Array(w).keys()].filter((i) => grid.some((r) => r[i]));        // drop all-empty columns (buttons)
  // quoted when needed; text a spreadsheet would run as a formula gets a leading apostrophe (numbers like -3 stay numbers)
  const q = (v) => {
    if (/^[=@\t\r]/.test(v) || (/^[+-]/.test(v) && !/^[+-]?\d+(\.\d+)?%?$/.test(v))) v = "'" + v;   // formulas, but not plain signed numbers
    return /[",\r\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
  };
  return grid.filter((r) => r.some(Boolean)).map((r) => keep.map((i) => q(r[i] || "")).join(",")).join("\r\n") + "\r\n";
}
function csvName(t) {
  const pane = t.closest(".tabpane");
  let h = null;
  for (let n = t.closest(".tablewrap") || t; n && !h; n = n.previousElementSibling || (n.parentElement !== pane ? n.parentElement : null)) {
    if (/^H[2-4]$/.test(n.tagName)) h = n;
    else if (n.querySelector) { const hs = n.querySelectorAll("h2, h3, h4"); if (hs.length) h = hs[hs.length - 1]; }
  }
  const slug = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 50);
  return ["top100", pane && pane.dataset.tab, slug(h && h.textContent) || t.id].filter(Boolean).join("-") + ".csv";
}
function downloadCsv(t) {
  const blob = new Blob(["\ufeff" + tableCsv(t)], { type: "text/csv;charset=utf-8" });
  const a = el("a", { href: URL.createObjectURL(blob), download: csvName(t) });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
function addCsvButtons(root) {
  (root || document).querySelectorAll(".tablewrap").forEach((w) => {
    if (w.dataset.csv) return;
    const t = w.querySelector("table");
    if (!t) return;
    w.dataset.csv = "1";
    const b = el("button", { type: "button", class: "linkbtn small", text: "Download CSV", title: "Download this table as a CSV file (opens in a spreadsheet)" });
    b.onclick = () => downloadCsv(t);
    const bar = el("div", { class: "csvbar" }, b);
    w.before(bar);
    // shown only while the table has rows (an empty or hidden table gets no button)
    const sync = () => { bar.hidden = !t.rows.length; };
    sync();
    new MutationObserver(sync).observe(t, { childList: true });
  });
}
let csvQueued = false;
new MutationObserver(() => {
  if (csvQueued) return;
  csvQueued = true;
  requestAnimationFrame(() => { csvQueued = false; addCsvButtons(document.querySelector("main")); });
}).observe(document.querySelector("main"), { childList: true, subtree: true });

// ---------------------------------------------------------------- Loadouts tab
const LO_MODES = [["rooms", "Rooms per ship", 0], ["share", "Ships with it", 1], ["tiles", "Room tiles per ship", 2], ["level", "Average room level", 3]];
const VERDICT_TEXT = { clear: "Clear", maybe: "Maybe", none: "No clear link" };
let loadoutsDoc = null;
const loState = { mode: "rooms", trendKind: "cat", group: "weapons", shipFilter: "" };
const loCatLabel = (c) => catOf(c).label;
const trendLabel = (t) => (t.kind === "cat" ? loCatLabel(t.cat) : t.kind === "level" ? "Level of " + loCatLabel(t.cat).toLowerCase() + " rooms"
  : t.kind === "design" ? t.label : t.label);
const rhoWords = (t) => `${VERDICT_TEXT[t.verdict]}: ${t.words}`;
function loadoutsSection(d) {
  if (!d || !d.brackets || !d.per_ship) return false;
  loadoutsDoc = d;
  const B = d.brackets, S = d.sizes;
  $("loMsg").textContent = `${plural(d.ships, "top ship")} (data from ${(d.data_updated || "").slice(0, 10)}), in ${B.length} rank brackets and ${S.length} hull size classes.`;
  // tiles
  const w = (b) => b.groups ? b.groups.weapons : null;
  $("loTiles").replaceChildren(
    tileEl(fmt(w(B[0]), 1), `weapon rooms per ship, ranks ${B[0].label}`),
    tileEl(fmt(w(B[B.length - 1]), 1), `weapon rooms per ship, ranks ${B[B.length - 1].label}`),
    tileEl(fmt(B[0].armor, 0), `armor tiles per ship, ranks ${B[0].label}`),
    tileEl(fmt(B[B.length - 1].armor, 0), `armor tiles per ship, ranks ${B[B.length - 1].label}`),
    tileEl(`${S[0].lo}-${S[S.length - 1].hi}`, "usable hull tiles, smallest to largest top hull"));
  // mode picker
  const ms = $("loMode");
  ms.replaceChildren(...LO_MODES.map(([k, t]) => el("option", { value: k, text: t + (k === "level" && !d.levels_known ? " (not in this data)" : "") })));
  [...ms.options].forEach((o) => { if (o.value === "level" && !d.levels_known) o.disabled = true; });
  ms.value = loState.mode;
  ms.onchange = () => { loState.mode = ms.value; drawLoadTables(); };
  $("loLevelNote").textContent = d.levels_known ? "Room levels come from the ladder data of this refresh."
    : "Room levels: the saved top-100 data has the room designs but not their upgrade levels, so level columns are left out. The next refresh reads them from PixyShip if it gives them (tools/loadouts_top.py --raw).";
  drawLoadTables();
  drawLoadMix();
  // trend
  const ks = $("loTrendKind");
  const kinds = [["cat", "Room types"], ["group", "Room groups"], ["design", "Room designs"], ["struct", "Armor, lifts, vents"], ["level", "Room levels"]].filter(([k]) => d.trend.some((t) => t.kind === k));
  ks.replaceChildren(...kinds.map(([k, t]) => el("option", { value: k, text: t })), el("option", { value: "", text: "All tests" }));
  ks.value = loState.trendKind;
  ks.onchange = () => { loState.trendKind = ks.value; drawLoadTrend(); };
  if (d.perms) $("loPerms").textContent = String(d.perms);
  drawLoadTrendText();
  drawLoadTrend();
  // size x bracket
  const gs = $("loGroup");
  gs.replaceChildren(...d.groups.map(([g, label]) => el("option", { value: g, text: label })));
  gs.value = loState.group;
  gs.onchange = () => { loState.group = gs.value; drawLoadGrid(); };
  drawLoadGrid();
  // every ship
  const fs = $("loShipFilter");
  fs.replaceChildren(el("option", { value: "", text: `All ships (${d.per_ship.length})` }),
    ...B.map((b, i) => el("option", { value: "b" + i, text: `Ranks ${b.label} (${b.ships})` })),
    ...S.map((s, i) => el("option", { value: "s" + i, text: `${s.label} hulls, ${s.lo}-${s.hi} tiles (${s.ships})` })));
  fs.value = loState.shipFilter;
  fs.onchange = () => { loState.shipFilter = fs.value; drawLoadShips(); };
  drawLoadShips();
  return true;
}
// value of a group summary (bracket / size) for one category in the current mode
function loValue(g, c) {
  const i = LO_MODES.find((m) => m[0] === loState.mode)[2];
  const v = g.cats && g.cats[c];
  if (!v) return loState.mode === "level" ? null : 0;
  return v[i];
}
const loFmt = (v) => (v == null ? "-" : loState.mode === "share" ? pct(v) : fmt(v, loState.mode === "level" ? 1 : loState.mode === "tiles" ? 0 : 1));
function loRows(d, cols) {
  // rows: group header (group total in rooms mode), its categories; then armor / lifts / vents. The rank test of a
  // row: of its rooms per ship (of its level in level mode)
  const out = [];
  const trend = Object.fromEntries(d.trend.map((t) => [t.kind + ":" + (t.kind === "cat" || t.kind === "level" ? t.cat : t.key), t]));
  const lv = loState.mode === "level";
  d.groups.forEach(([g, label, cats]) => {
    const used = cats.filter((c) => cols.some((x) => x.cats && x.cats[c]));
    if (!used.length) return;
    // a group of one room type: its header row would only repeat that row
    if (cats.length > 1) out.push({ head: true, label, vals: loState.mode === "rooms" ? cols.map((x) => (x.groups ? x.groups[g] : null)) : null, t: lv ? null : trend["group:" + g] });
    used.forEach((c) => out.push({ cat: c, label: loCatLabel(c), vals: cols.map((x) => loValue(x, c)), t: trend[(lv ? "level:" : "cat:") + c] }));
  });
  if (loState.mode === "rooms") d.struct.forEach(([k, label]) => out.push({ struct: true, label, vals: cols.map((x) => x[k]), t: trend["struct:" + k] }));
  return out;
}
function trendCell(t) {
  if (!t) return el("td", { class: "muted hidem", text: "" });
  const arrow = t.verdict === "none" ? "" : t.rho > 0 ? "\u25b2 " : "\u25bc ";
  return el("td", { class: "trendcell hidem " + t.verdict, title: `${rhoWords(t)}. Rank correlation ${signed(t.rho, 2)} (+ = more among better ranks), chance p = ${fmt(t.p, 3)}, after the many-tests check q = ${fmt(t.q, 2)}` },
    document.createTextNode(arrow + (t.verdict === "none" ? "no clear link" : (t.rho > 0 ? "more at the top" : "fewer at the top") + (t.verdict === "maybe" ? "?" : ""))));
}
function loTable(t, d, cols, heads, noTrend) {
  const rows = loRows(d, cols);
  t.replaceChildren(el("tr", {}, el("th", { text: LO_MODES.find((m) => m[0] === loState.mode)[1] }), ...heads.map((h) => el("th", { class: "num", text: h })),
    ...(noTrend ? [] : [el("th", { class: "hidem", text: loState.mode === "level" ? "Level with rank" : "Rooms with rank", title: "Does the number of rooms (the level in level mode) go up or down with rank? Permutation test, checked for many tests: see Which rooms go up or down with rank" })])));
  rows.forEach((r) => {
    const vals = r.vals || [];
    const nums = vals.filter((v) => v != null), max = Math.max(...nums), min = Math.min(...nums);
    const clear = nums.length > 1 && max > 0 && (max - min) / max >= 0.1;
    t.append(el("tr", { class: r.head ? "grouprow" : "" },
      el("td", { class: "typecell" }, ...(r.cat ? [swatch(catOf(r.cat).color)] : []), document.createTextNode(r.label)),
      ...(r.vals ? vals.map((v) => el("td", { class: "num" + (clear && v === max && !r.head ? " hi" : ""), text: loFmt(v) })) : heads.map(() => el("td"))),
      ...(noTrend ? [] : [trendCell(r.t)])));
  });
}
function drawLoadTables() {
  const d = loadoutsDoc;
  loTable($("loRankTable"), d, d.brackets, d.brackets.map((b) => `Ranks ${b.label} (${b.ships})`));
  loTable($("loSizeTable"), d, d.sizes, d.sizes.map((s) => `${s.label} ${s.lo}-${s.hi} (${s.ships})`), true);
}
// stacked bars: each bracket's rooms split by group
const GROUP_COLORS = { weapons: "#3d6fd1", defense: "#8466d8", power: "#d94b4b", crew: "#9b4f7f", support: "#7f9fb8", noncombat: "#b5934a", storage: "#3b6fa0" };
function drawLoadMix() {
  const d = loadoutsDoc, box = $("loMix");
  box.replaceChildren();
  const rows = [...d.brackets.map((b) => [`Ranks ${b.label}`, b]), ...d.sizes.map((s) => [`${s.label} hulls`, s])];
  rows.forEach(([label, b]) => {
    const tot = d.groups.reduce((x, [g]) => x + (b.groups[g] || 0), 0) || 1;
    const bar = el("div", { class: "bar" });
    d.groups.forEach(([g, gl]) => {
      const v = b.groups[g] || 0;
      if (v) bar.append(el("span", { style: `width:${(100 * v) / tot}%;background:${GROUP_COLORS[g]}`, title: `${label}: ${fmt(v, 1)} ${gl.toLowerCase()} per ship (${pct(v / tot)} of the rooms)` }));
    });
    box.append(el("div", { text: label }), bar);
  });
  $("loMixLegend").replaceChildren(...d.groups.map(([g, gl]) => el("span", {}, swatch(GROUP_COLORS[g]), document.createTextNode(gl))));
}
function drawLoadTrendText() {
  const d = loadoutsDoc, T = d.trend;
  const clear = T.filter((t) => t.verdict === "clear"), maybe = T.filter((t) => t.verdict === "maybe");
  const n = T.length, chance = Math.round(n * 0.05);
  const say = (t) => `${trendLabel(t)} (${t.rho > 0 ? "more" : "fewer"} at the top${t.top10 != null ? `: ${fmt(t.top10, 1)} per ship in the top 10, ${fmt(t.low, 1)} in ranks 51-100` : ""})`;
  $("loTrendTake").replaceChildren(el("ul", {},
    el("li", { text: `${n} things were tested (room types, room groups, room designs run by at least 10 ships, armor, lifts and vents). By chance alone about ${chance} of them would look linked to rank at the usual 5% level, so one strong-looking result proves little.` }),
    el("li", { text: clear.length ? `Links strong enough to pass the check for many tests: ${clear.map(say).join("; ")}.` : "No link with rank is strong enough to pass the check for many tests: among the top 100, loadouts hardly change with rank." }),
    ...(maybe.length ? [el("li", { text: `Weaker hints (likely at the 5% level on their own, but could be chance among ${n} tests): ${maybe.slice(0, 8).map(say).join("; ")}${maybe.length > 8 ? "; ..." : ""}.` })] : []),
    el("li", { text: "A link is not a cause: better players may also have more time, better crew and better room levels. Read these as what the best players do, not as what makes them win." })));
}
function drawLoadTrend() {
  const d = loadoutsDoc;
  const list = d.trend.filter((t) => !loState.trendKind || t.kind === loState.trendKind).slice().sort((x, y) => y.rho - x.rho);
  const bars = $("loTrendBars");
  bars.replaceChildren();
  const shown = list.length > 24 ? list.filter((t) => t.verdict !== "none").concat(list.filter((t) => t.verdict === "none").sort((x, y) => Math.abs(y.rho) - Math.abs(x.rho)).slice(0, 12)).sort((x, y) => y.rho - x.rho) : list;
  shown.forEach((t) => {
    const color = t.cat ? catOf(t.cat).color : t.kind === "group" ? GROUP_COLORS[t.key] : null;
    const track = el("div", { class: "track", title: `${trendLabel(t)}: ${rhoWords(t)} (rank correlation ${signed(t.rho, 2)}, p = ${fmt(t.p, 3)}, q = ${fmt(t.q, 2)})` },
      el("div", { class: "zero" }), el("div", { class: "fill " + (t.rho >= 0 ? "pos" : "neg") + (t.verdict === "none" ? " faint" : ""), style: `width:${Math.min(50, Math.abs(t.rho) * 100)}%` }));
    bars.append(el("div", { class: "lab" }, ...(color ? [swatch(color)] : []), document.createTextNode(trendLabel(t))), track,
      el("div", { class: "val", text: signed(t.rho, 2) + (t.verdict === "clear" ? " *" : t.verdict === "maybe" ? " ?" : "") }));
  });
  if (!shown.length) bars.append(el("p", { class: "muted", text: "Nothing to test here." }));
  const tb = $("loTrendTable");
  tb.replaceChildren(el("tr", {}, el("th", { text: "What" }), el("th", { class: "num", text: "Top 10" }), el("th", { class: "num", text: "Ranks 51-100" }),
    el("th", { class: "num", text: "Ships with it" }), el("th", { class: "num", text: "Rank correlation" }), el("th", { class: "num hidem", text: "p" }),
    el("th", { class: "num hidem", text: "q" }), el("th", { text: "In plain words" })));
  list.slice().sort((x, y) => x.p - y.p || Math.abs(y.rho) - Math.abs(x.rho)).forEach((t) => {
    tb.append(el("tr", {}, el("td", { class: "typecell" }, ...(t.cat ? [swatch(catOf(t.cat).color)] : []), document.createTextNode(trendLabel(t))),
      el("td", { class: "num", text: fmt(t.top10, 1) }), el("td", { class: "num", text: fmt(t.low, 1) }), el("td", { class: "num", text: String(t.ships_with) }),
      el("td", { class: "num " + (t.verdict === "none" ? "" : t.rho > 0 ? "pos" : "neg"), text: signed(t.rho, 2) }),
      el("td", { class: "num hidem", text: fmt(t.p, 3) }), el("td", { class: "num hidem", text: fmt(t.q, 2) }),
      el("td", { class: "buildcell", text: rhoWords(t) })));
  });
}
function drawLoadGrid() {
  const d = loadoutsDoc, g = loState.group, t = $("loGrid");
  const gl = (d.groups.find((x) => x[0] === g) || [g, g])[1];
  t.replaceChildren(el("tr", {}, el("th", { text: `${gl}: rooms per ship` }), ...d.brackets.map((b) => el("th", { class: "num", text: `Ranks ${b.label}` }))));
  const all = d.grid.flat().filter((c) => c.ships).map((c) => c.groups[g]);
  const max = Math.max(...all), min = Math.min(...all);
  d.sizes.forEach((s, i) => t.append(el("tr", {}, el("td", { text: `${s.label} hulls (${s.lo}-${s.hi} tiles)` }),
    ...d.grid[i].map((c) => el("td", { class: "num" + (c.ships && max > min && c.groups[g] === max ? " hi" : ""), title: `${c.ships} ships`,
      text: c.ships ? `${fmt(c.groups[g], 1)} (${c.ships})` : "-" })))));
}
function drawLoadShips() {
  const d = loadoutsDoc, f = loState.shipFilter, t = $("loShips");
  const F = Object.fromEntries(d.per_ship_fields.map((k, i) => [k, i]));
  const gi = d.groups.map(([, , cats]) => cats.map((c) => d.cats.indexOf(c)));
  t.replaceChildren(el("tr", {}, el("th", { class: "num", text: "Rank" }), el("th", { text: "Player" }), el("th", { class: "hidem", text: "Hull" }),
    el("th", { class: "num hidem", text: "Tiles" }), ...d.groups.map(([, label]) => el("th", { class: "num", text: label.replace(/ \(.*\)$/, "") })),
    el("th", { class: "num", text: "Armor" }), el("th", { class: "num", text: "Lifts" }), el("th", { class: "num", text: "Vents" })));
  d.per_ship.filter((r) => !f || (f[0] === "b" ? r[F.bracket] === +f.slice(1) : r[F.size] === +f.slice(1))).forEach((r) => {
    const l = Top100.layouts.find((x) => x.rank === r[F.rank]);
    const rooms = r[F.rooms];
    t.append(el("tr", {}, el("td", { class: "num", text: "#" + r[F.rank] }), el("td", {}, l ? galleryLink(l.rank, r[F.player] || "?") : document.createTextNode(r[F.player] || "?")),
      el("td", { class: "hidem", text: l ? l.ship_name : "" }), el("td", { class: "num hidem", text: String(r[F.hull_tiles]) }),
      ...gi.map((ix) => el("td", { class: "num", text: String(ix.reduce((x, i) => x + (rooms[i] || 0), 0)) })),
      el("td", { class: "num", text: String(r[F.armor]) }), el("td", { class: "num", text: String(r[F.lifts]) }), el("td", { class: "num", text: String(r[F.vents]) })));
  });
}

// ---------------------------------------------------------------- Hull guide: every layout, placement consensus
// called by js/analyzeguides.js hullGuideSection for the shown hull h (data/top_hulls.json entry)
function hullGallery(h) {
  const out = [];
  const c = loadoutsDoc && loadoutsDoc.hulls ? loadoutsDoc.hulls[String(h.ship_id)] : null;
  if (c && c.majority != null) out.push(...consensusFigure(h, c));
  const lays = h.ranks.map((r) => Top100.layouts.find((l) => l.rank === r)).filter(Boolean).sort((a, b) => a.rank - b.rank);
  out.push(el("h3", { text: lays.length > 1 ? `Every layout on this hull (${lays.length})` : "The layout on this hull" }),
    el("p", { class: "muted", text: lays.length > 1 ? "Best-ranked first" + (c ? "; agreement = share of the consensus tiles where the layout has that same room type." : ".") +
      " Swipe sideways on a phone. Copy to optimizer opens the optimizer with that hull, room list and layout." : "Copy to optimizer opens the optimizer with this hull, room list and layout." }));
  const box = el("div", { class: "minis hgallery" });
  lays.forEach((l) => {
    const fig = el("figure", {});
    const wrap = el("div", { class: "layoutbox" });
    wrap.innerHTML = drawShip(l, null).svg;
    const agree = c && c.match ? c.match[String(l.rank)] : null;
    fig.append(wrap, el("figcaption", { class: "muted" }, galleryLink(l.rank, `#${l.rank} ${l.name}`),
      document.createTextNode((l.trophies != null ? ` · ${l.trophies} trophies` : "") + (agree != null ? ` · ${pct(agree)} agreement` : "")),
      el("div", { class: "figlinks" }, copyToOptimizer(l))));
    box.append(fig);
  });
  out.push(box);
  return out;
}
function consensusFigure(h, c) {
  const W = loadoutsDoc.whats;
  const ship = Hulls.byId(h.ship_id);
  const rows = ship ? ship.rows : null;
  const tiles = new Map();
  for (let i = 0; i < c.tiles.length; i += 4) tiles.set(c.tiles[i] + "," + c.tiles[i + 1], [W[c.tiles[i + 2]], c.tiles[i + 3]]);
  let x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1;
  const all = new Set();
  if (rows) rows.forEach((r, y) => [...r].forEach((ch, x) => { if (ch !== ".") all.add(x + "," + y); }));
  tiles.forEach((_, k) => all.add(k));
  all.forEach((k) => { const [x, y] = k.split(",").map(Number); x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); });
  const T = 14, Wd = (x1 - x0 + 1) * T, Hd = (y1 - y0 + 1) * T;
  const svg = [`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${Wd} ${Hd}" width="${Wd}" height="${Hd}" role="img" aria-label="${esc(`Placement consensus of ${h.name} over ${plural(h.players, "top player")}: ${c.majority} of ${c.hull} hull tiles where most players put the same thing`)}" shape-rendering="crispEdges">`,
    `<rect width="${Wd}" height="${Hd}" fill="#060912"/>`];
  all.forEach((k) => {
    const [x, y] = k.split(",").map(Number);
    const t = tiles.get(k);
    const fill = t ? mix(HULL_TILE, whatColor(t[0]), 0.35 + 0.65 * (t[1] / h.players)) : "#151b30";
    const tip = t ? `${x}, ${y}: ${whatLabel(t[0])} on ${t[1]} of ${h.players} layouts` : `${x}, ${y}: no room type on more than half of the layouts`;
    svg.push(`<rect x="${(x - x0) * T}" y="${(y - y0) * T}" width="${T}" height="${T}" fill="${fill}" stroke="#060912"><title>${esc(tip)}</title></rect>`);
  });
  svg.push("</svg>");
  const fig = el("div", { class: "layoutbox" });
  fig.innerHTML = svg.join("");
  const kinds = Object.entries(c.kinds || {});
  const legend = el("div", { class: "legend" }, ...kinds.map(([w, n]) => el("span", {}, swatch(whatColor(w)), document.createTextNode(`${whatLabel(w)} (${n})`))),
    el("span", {}, swatch("#151b30"), document.createTextNode("No majority")));
  const share = c.hull ? c.majority / c.hull : 0;
  const words = share >= 0.6 ? "The players lay this hull out much the same way." : share >= 0.3 ? "The players agree on part of the hull and differ on the rest." : "The players lay this hull out in quite different ways.";
  return [el("h3", { text: "Placement consensus" }),
    el("p", { class: "muted", text: `Tiles where more than half of the ${h.players} players put the same room type (or armor, a lift, a vent): ${c.majority} of the hull's ${c.hull} tiles (${pct(share)}). ${words} The stronger the colour, the more players agree; hover a tile for the count.` }),
    fig, legend];
}

// ---------------------------------------------------------------- tab loaders
Object.assign(tabLoaders, {
  async loadouts() {
    $("loMsg").textContent = "Loading the loadouts...";
    const d = await loadJson("data/top_loadouts.json");
    if (!loadoutsSection(d)) {
      $("loMsg").replaceChildren(el("div", { class: "note warn", text: "data/top_loadouts.json is not in this copy of the site yet: run tools/loadouts_top.py." }));
      ["secLoadTrend", "secLoadSize", "secLoadShips"].forEach((id) => { $(id).hidden = true; });
    }
    return true;
  },
});
