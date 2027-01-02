"use strict";
// Top 100 page, three tabs that load their own data when first opened (js/analyze.js tabLoaders, loadJson):
//   Room guide  data/top_rooms.json   (tools/analyze_top.py room_guide): a card per room category and room design
//   Hull guide  data/top_hulls.json   (tools/analyze_top.py hull_guide): a card per hull flown in the top 100
//   Trends      data/top_history.json (tools/history_top.py): every saved snapshot of the top 100, over time
// Uses the helpers of js/analyze.js ($, el, fmt, pct, swatch, hbars, mix, drawShip ...), loaded before this file.

// Categorical series colours (fixed order, never cycled; validated for the dark panel #131a2d: adjacent CVD dE >= 10,
// contrast >= 3:1). Room categories keep their own colours (js/categories.js) so a room type looks the same everywhere.
const SERIES = ["#338ced", "#e76624", "#00a888", "#d28e05", "#e24d8b", "#0aac23", "#9887ef", "#eb6263"];
const OTHER_COLOR = "#8a90a6";
const STRUCT_COLORS = { armor: "#e6b93c", lift: "#38c6d9", vent: "#f5f5f5" };
const STRUCT_LABELS = { armor: "Armor", lift: "Lift", vent: "Service vent" };
const HULL_TILE = "#2a3560";
const whatColor = (w) => STRUCT_COLORS[w] || catOf(w).color;
const whatLabel = (w) => STRUCT_LABELS[w] || catOf(w).label;
const fmtKind = (v, kind, d) => (v == null ? "-" : kind === "%" ? pct(v) : fmt(v, d == null ? (Math.abs(v) >= 20 ? 0 : 2) : d));
const dateLabel = (d) => {
  const t = new Date(d + "T00:00:00Z");
  return isNaN(t) ? d : t.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
};
const shortDate = (d) => {
  const t = new Date(d + "T00:00:00Z");
  return isNaN(t) ? d : t.toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
};

// ---------------------------------------------------------------- line chart (SVG, crosshair tooltip, table view)
// spec: {dates: ["2026-11-09", ...], series: [{label, color, values: [number|null], dash}], kind: "n"|"%",
//        zero: start the axis at 0, title: what is plotted (for the screen-reader summary and the table)}
function lineChart(box, spec) {
  box.replaceChildren();
  box.classList.add("chart");
  const { dates, series } = spec;
  const draw = () => {
    [...box.querySelectorAll("svg, .tip")].forEach((n) => n.remove());
    if (box._outside) document.removeEventListener("pointerdown", box._outside);
    const W = Math.max(300, Math.min(900, box.clientWidth || 640));
    const phone = W < 520;
    const labels = !phone && series.length <= 8;
    const H = phone ? 220 : 260, ml = phone ? 38 : 46, mr = labels ? 150 : 14, mt = 14, mb = 28;
    const pw = W - ml - mr, ph = H - mt - mb;
    const ts = dates.map((d) => Date.parse(d + "T00:00:00Z"));
    const t0 = Math.min(...ts), t1 = Math.max(...ts);
    const X = (i) => (t1 > t0 ? ml + ((ts[i] - t0) / (t1 - t0)) * pw : ml + pw / 2);
    const all = series.flatMap((s) => s.values).filter((v) => v != null && isFinite(v));
    let lo = all.length ? Math.min(...all) : 0, hi = all.length ? Math.max(...all) : 1;
    const zero = !!spec.zero;
    if (zero) lo = Math.min(0, lo);
    if (hi - lo < 1e-9) { const e = spec.kind === "%" ? 0.02 : Math.max(0.5, Math.abs(hi) * 0.05); hi += e; if (!zero) lo -= e; }
    const pad = (hi - lo) * 0.08;
    hi += pad;
    if (!zero) lo -= pad;
    if (spec.kind === "%") { lo = Math.max(0, lo); hi = Math.min(1, hi); }
    // nice ticks
    const raw = (hi - lo) / 4, mag = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) || raw;
    const ticks = [];
    for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) ticks.push(+v.toFixed(10));
    const Y = (v) => mt + ph - ((v - lo) / (hi - lo)) * ph;
    const tickText = (v) => (spec.kind === "%" ? Math.round(v * 100) + "%" : fmt(v, step < 1 ? (step < 0.1 ? 2 : 1) : 0));
    const NS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    svg.setAttribute("width", W);
    svg.setAttribute("height", H);
    svg.setAttribute("role", "img");
    svg.setAttribute("tabindex", "0");
    const summary = series.map((s) => {
      const v = s.values.filter((x) => x != null);
      return v.length ? `${s.label} ${fmtKind(v[0], spec.kind)} to ${fmtKind(v[v.length - 1], spec.kind)}` : s.label;
    }).join("; ");
    svg.setAttribute("aria-label", `${spec.title}, ${dateLabel(dates[0])} to ${dateLabel(dates[dates.length - 1])}: ${summary}. Arrow keys read each snapshot.`);
    const add = (tag, attrs, text) => {
      const n = document.createElementNS(NS, tag);
      for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
      if (text != null) n.textContent = text;
      svg.append(n);
      return n;
    };
    ticks.forEach((v) => {
      add("line", { x1: ml, x2: ml + pw, y1: Y(v), y2: Y(v), stroke: "#252e4d", "stroke-width": 1 });
      add("text", { x: ml - 6, y: Y(v) + 4, "text-anchor": "end", fill: "#9da8c8", "font-size": 11 }, tickText(v));
    });
    // date labels: all when they fit, else first, last and evenly spaced ones
    const every = Math.max(1, Math.ceil(dates.length / Math.max(2, Math.floor(pw / 70))));
    let lastX = -1e9;
    dates.forEach((d, i) => {
      const x = X(i);
      if ((i % every && i !== dates.length - 1) || x - lastX < 56) return;
      lastX = x;
      add("text", { x, y: H - 8, "text-anchor": dates.length === 1 ? "middle" : i === 0 ? "start" : i === dates.length - 1 ? "end" : "middle", fill: "#9da8c8", "font-size": 11 }, shortDate(d));
    });
    add("line", { x1: ml, x2: ml + pw, y1: mt + ph, y2: mt + ph, stroke: "#5a6aa0", "stroke-width": 1 });
    series.forEach((s) => {
      const pts = s.values.map((v, i) => (v == null ? null : [X(i), Y(v)]));
      let d = "";
      pts.forEach((p, i) => { if (p) d += (d && pts[i - 1] ? "L" : "M") + p[0].toFixed(1) + " " + p[1].toFixed(1); });
      if (d) add("path", { d, fill: "none", stroke: s.color, "stroke-width": 2, "stroke-linejoin": "round", "stroke-linecap": "round", ...(s.dash ? { "stroke-dasharray": "6 4" } : {}) });
      pts.forEach((p) => { if (p) add("circle", { cx: p[0], cy: p[1], r: 4, fill: s.color, stroke: "#131a2d", "stroke-width": 2 }); });
    });
    // direct labels at the line ends, pushed apart so they do not overlap
    if (labels) {
      const ends = series.map((s) => {
        let i = s.values.length - 1;
        while (i >= 0 && s.values[i] == null) i--;
        return i < 0 ? null : { s, y: Y(s.values[i]), v: s.values[i] };
      }).filter(Boolean).sort((a, b) => a.y - b.y);
      for (let i = 1; i < ends.length; i++) ends[i].y = Math.max(ends[i].y, ends[i - 1].y + 13);
      const over = ends.length ? ends[ends.length - 1].y - (mt + ph + 4) : 0;
      if (over > 0) ends.forEach((e) => { e.y -= over; });
      ends.forEach((e) => {
        const t = `${fmtKind(e.v, spec.kind)} ${e.s.label}`;
        add("text", { x: ml + pw + 8, y: e.y + 4, fill: "#e9edf9", "font-size": 11 }, t.length > 24 ? t.slice(0, 23) + "\u2026" : t);
      });
    }
    // crosshair + tooltip: snaps to the nearest snapshot
    const cross = add("line", { x1: 0, x2: 0, y1: mt, y2: mt + ph, stroke: "#e9edf9", "stroke-width": 1, opacity: 0 });
    const hit = add("rect", { x: ml - 10, y: 0, width: pw + 20, height: H, fill: "transparent" });
    box.append(svg);
    const tip = el("div", { class: "tip", hidden: "" });
    box.append(tip);
    let cur = -1;
    const showAt = (i) => {
      cur = i;
      const x = X(i);
      cross.setAttribute("x1", x); cross.setAttribute("x2", x); cross.setAttribute("opacity", 0.5);
      const rows = series.map((s) => ({ s, v: s.values[i] })).sort((a, b) => (b.v ?? -1e9) - (a.v ?? -1e9));
      tip.replaceChildren(el("div", { class: "tiph", text: dateLabel(dates[i]) }),
        ...rows.map(({ s, v }) => el("div", { class: "tipr" }, el("i", { style: `background:${s.color}` + (s.dash ? ";height:0;border-top:2px dashed " + s.color + ";background:none" : "") }),
          el("b", { text: fmtKind(v, spec.kind) }), el("span", { text: s.label }))));
      tip.hidden = false;
      const bw = box.clientWidth, tw = tip.offsetWidth;
      const scale = svg.getBoundingClientRect().width / W || 1;
      let left = x * scale + 14;
      if (left + tw > bw) left = Math.max(0, x * scale - tw - 14);
      tip.style.left = left + "px";
      tip.style.top = "8px";
    };
    const hide = () => { tip.hidden = true; cross.setAttribute("opacity", 0); };
    const nearest = (ev) => {
      const r = svg.getBoundingClientRect();
      const x = ((ev.clientX - r.left) / r.width) * W;
      let best = 0;
      dates.forEach((_, i) => { if (Math.abs(X(i) - x) < Math.abs(X(best) - x)) best = i; });
      return best;
    };
    hit.addEventListener("pointermove", (ev) => showAt(nearest(ev)));
    // touch: a tap shows the nearest snapshot and the tooltip stays until a tap elsewhere (a finger "leaves" right
    // after it lifts); a sideways drag moves along the line, an up-down drag still scrolls the page
    hit.addEventListener("pointerdown", (ev) => showAt(nearest(ev)));
    hit.addEventListener("pointerleave", (ev) => { if (ev.pointerType === "mouse") hide(); });
    svg.style.touchAction = "pan-y";
    const outside = (ev) => { if (!box.isConnected) { document.removeEventListener("pointerdown", outside); return; } if (!svg.contains(ev.target) && !tip.contains(ev.target)) hide(); };
    document.addEventListener("pointerdown", outside);
    box._outside = outside;
    svg.addEventListener("focus", () => showAt(cur < 0 ? dates.length - 1 : cur));
    svg.addEventListener("blur", hide);
    svg.addEventListener("keydown", (ev) => {
      const j = ev.key === "ArrowRight" ? Math.min(dates.length - 1, cur + 1) : ev.key === "ArrowLeft" ? Math.max(0, cur - 1)
        : ev.key === "Home" ? 0 : ev.key === "End" ? dates.length - 1 : null;
      if (j == null) return;
      ev.preventDefault();
      showAt(j);
    });
    box.prepend(svg);
  };
  // legend (two or more series): line keys, as the marks
  const legend = series.length >= 2 ? el("div", { class: "legend linekeys" }, ...series.map((s) =>
    el("span", {}, el("i", { class: "lk" + (s.dash ? " dash" : ""), style: `--c:${s.color}` }), document.createTextNode(s.label)))) : null;
  // table view: every value without hovering
  const table = el("table", {});
  table.append(el("tr", {}, el("th", { text: spec.title }), ...dates.map((d) => el("th", { class: "num", text: shortDate(d) }))));
  series.forEach((s) => table.append(el("tr", {}, el("td", { text: s.label }), ...s.values.map((v) => el("td", { class: "num", text: fmtKind(v, spec.kind) })))));
  const details = el("details", { class: "tableview" }, el("summary", { text: "Show as a table" }), el("div", { class: "tablewrap free" }, table));
  if (legend) box.append(legend);
  box.append(details);
  draw();
  box._redraw = draw;
}
let chartResize = 0;
window.addEventListener("resize", () => {
  clearTimeout(chartResize);
  chartResize = setTimeout(() => document.querySelectorAll(".chart").forEach((b) => { if (b._redraw && b.offsetParent) b._redraw(); }), 150);
});

// diverging bars: rows [{label, color, v (bar), text (value), title}], bar to the end at |v| = max
function dbarRows(box, rows, max, empty) {
  box.replaceChildren();
  if (!rows.length) { box.append(el("p", { class: "muted", text: empty || "No change." })); return; }
  rows.forEach(({ label, color, v, text, title }) => {
    const w = Math.min(50, (Math.abs(v) / (max || 1)) * 50);
    box.append(el("div", { class: "lab", title: label }, ...(color ? [swatch(color)] : []), document.createTextNode(label)),
      el("div", { class: "track", title: title || label }, el("div", { class: "zero" }), el("div", { class: "fill " + (v >= 0 ? "pos" : "neg"), style: `width:${w}%` })),
      el("div", { class: "val", text }));
  });
}
// the n biggest rises and n biggest falls of {key: change}
function movers(changes, n) {
  const e = Object.entries(changes).filter(([, v]) => Math.abs(v) > 1e-9);
  const up = e.filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).slice(0, n);
  const dn = e.filter(([, v]) => v < 0).sort((a, b) => a[1] - b[1]).slice(0, n).reverse();
  return [...up, ...dn];
}

// ---------------------------------------------------------------- Trends
const TREND_VIEWS = [
  ["weapons", "Weapon rooms per ship", ["laser", "missile", "hangar", "boarding", "combat"]],
  ["defense", "Defense rooms per ship", ["antiair", "antimissile", "antitele", "cloak", "shieldsupport", "crewsupport"]],
  ["support", "Reactors, shields, command and boosters per ship", ["reactor", "shield", "command", "booster"]],
  ["noncombat", "Crew and resource rooms per ship", ["crew", "noncombat", "resource"]],
  ["builds", "Ships per build"],
  ["weapon", "Ships per main weapon"],
  ["hulls", "Players per hull"],
  ["counts", "Armor and rooms per ship"],
  ["lifts", "Lifts and vents per ship"],
];
const WEAPON_CAT = { laser: "laser", missile: "missile", hangar: "hangar", combat: "combat", boarding: "boarding" };
let trendState = null;

function trendsSection(h) {
  const S = (h && h.snapshots) || [];
  if (!S.length) {
    $("trMsg").textContent = "No snapshots yet: run tools/history_top.py (the GitHub Action does after every refresh).";
    ["secTrendMeta", "secTrendMovers", "secTrendPlayers"].forEach((id) => { $(id).hidden = true; });
    return true;
  }
  const dates = S.map((s) => s.date);
  const mdef = Object.fromEntries(h.measures.map(([k, label, kind, group]) => [k, { k, label, kind, group }]));
  trendState = { h, S, dates, mdef };
  const first = S[0], last = S[S.length - 1];
  const names = (s) => new Set(s.players.map((p) => p[1]));
  const churn = S.slice(1).map((s, i) => { const a = names(S[i]), b = names(s); return [...b].filter((n) => !a.has(n)).length; });
  const always = S.reduce((acc, s) => { const n = names(s); return new Set([...acc].filter((x) => n.has(x))); }, names(first));
  const mv = (s, k) => (s.m[k] ? s.m[k][0] : null);
  const tile = (v, t) => el("div", { class: "tile" }, el("b", { text: String(v) }), el("span", { text: t }));
  const ch = (k, d) => { const a = mv(first, k), b = mv(last, k); return a == null || b == null ? "" : ` (${signed(b - a, d)} since ${shortDate(first.date)})`; };
  $("trTiles").replaceChildren(
    tile(S.length, `snapshots, ${shortDate(first.date)} to ${dateLabel(last.date)}`),
    ...(churn.length ? [tile(fmt(churn.reduce((a, b) => a + b, 0) / churn.length, 0), "new players in the top 100 per refresh (average)"),
      tile(always.size, `players in the top 100 in all ${S.length} snapshots`)] : []),
    tile(fmt(mv(last, "rooms"), 1), "rooms per ship now (average)" + ch("rooms", 1)),
    tile(fmt(mv(last, "armor"), 1), "armor tiles per ship now (average)" + ch("armor", 1)),
    tile(fmt(mv(last, "n_vents"), 1), "service vents per ship now (average)" + ch("n_vents", 1)),
    ...(last.trophies ? [tile(fmt(last.trophies[0], 0), "trophies to get into the top 100 now (lowest)")] : []));
  const msg = [`Every refresh of the top-100 data (the GitHub Action, every two weeks) is a snapshot: tools/history_top.py measures each version of data/top_layouts.json saved in the repository's history the same way as the other tabs. Several fetches on one day count once (the day's last).`];
  if (S.length === 1) msg.push("There is only one snapshot so far, so there is nothing to compare yet: the charts fill in from the next refresh.");
  else if (S.length < 6) msg.push(`Only ${S.length} snapshots so far, over ${Math.round((Date.parse(last.date) - Date.parse(first.date)) / 864e5)} days: small changes can be noise from a few players. The trends get more telling with every refresh.`);
  $("trMsg").replaceChildren(...msg.map((t) => el("p", { text: t })));
  if (S.length === 1) { ["secTrendMovers", "secTrendPlayers"].forEach((id) => { $(id).hidden = true; }); }

  // ---- the meta over time
  $("trView").replaceChildren(...TREND_VIEWS.map(([k, label]) => el("option", { value: k, text: label })));
  $("trView").onchange = drawTrendView;
  const groups = {};
  h.measures.forEach(([k, label, kind, group]) => { (groups[group] || (groups[group] = [])).push([k, label]); });
  const GL = { counts: "Rooms and armor", ladder: "Ladder", ...EVT_GROUPS };
  $("trMeasure").replaceChildren(...Object.entries(groups).map(([g, items]) =>
    el("optgroup", { label: GL[g] || g }, ...items.map(([k, label]) => el("option", { value: k, text: label })))));
  $("trMeasure").value = "armor_belt";
  $("trMeasure").onchange = drawTrendMeasure;
  drawTrendView();
  drawTrendMeasure();

  // ---- risers / fallers and players: between two snapshots (default first and last)
  const opts = () => S.map((s, i) => el("option", { value: String(i), text: dateLabel(s.date) }));
  $("trFrom").replaceChildren(...opts());
  $("trTo").replaceChildren(...opts());
  $("trFrom").value = "0";
  $("trTo").value = String(S.length - 1);
  $("trFrom").onchange = $("trTo").onchange = drawTrendPair;
  $("trChurn").replaceChildren();
  if (churn.length) {
    hbars($("trChurn"), S.slice(1).map((s, i) => ({ label: `${shortDate(S[i].date)} \u2192 ${shortDate(s.date)}`, v: churn[i] })),
      Math.max(1, ...churn), "", (v) => v + " new");
  }
  drawTrendPair();
  return true;
}

// top `n` keys by total over the snapshots; the rest folded into "Other"
function topSeries(get, n, label, colorOf) {
  const { S } = trendState;
  const tot = {};
  S.forEach((s) => Object.entries(get(s)).forEach(([k, v]) => { tot[k] = (tot[k] || 0) + v; }));
  const keys = Object.keys(tot).sort((a, b) => tot[b] - tot[a]);
  const top = keys.slice(0, n), rest = keys.slice(n);
  const out = top.map((k, i) => ({ label: label(k), color: colorOf ? colorOf(k, i) : SERIES[i], values: S.map((s) => get(s)[k] || 0) }));
  if (rest.length) out.push({ label: `Other (${rest.length})`, color: OTHER_COLOR, dash: true, values: S.map((s) => rest.reduce((a, k) => a + (get(s)[k] || 0), 0)) });
  return out;
}
function drawTrendView() {
  const { S, dates, h } = trendState;
  const key = $("trView").value;
  const view = TREND_VIEWS.find((v) => v[0] === key);
  let series, kind = "n", zero = false;
  if (view[2]) {
    series = view[2].filter((c) => S.some((s) => s.cats[c])).map((c) => ({ label: CAT[c].label, color: CAT[c].color, dash: c === "combat", values: S.map((s) => (s.cats[c] ? s.cats[c][0] : 0)) }));
  } else if (key === "builds") {
    series = topSeries((s) => s.builds, 7, (k) => k); zero = true;
  } else if (key === "weapon") {
    series = topSeries((s) => s.weapons, 6, (k) => WEAPON_NAMES[k] || k, (k, i) => (WEAPON_CAT[k] ? CAT[WEAPON_CAT[k]].color : SERIES[i])); zero = true;
    series.forEach((x) => { if (x.label === WEAPON_NAMES.combat) x.dash = true; });   // (close to the laser blue)
  } else if (key === "hulls") {
    series = topSeries((s) => s.hulls, 7, (k) => h.hull_names[k] || "Hull " + k); zero = true;
  } else {
    const ks = key === "counts" ? ["rooms", "armor"] : ["lift_columns", "n_vents"];
    series = ks.map((k, i) => ({ label: trendState.mdef[k].label, color: SERIES[i], values: S.map((s) => (s.m[k] ? s.m[k][0] : null)) }));
    zero = true;
  }
  lineChart($("trChart"), { dates, series, kind, zero, title: view[1] });
}
function drawTrendMeasure() {
  const { S, dates, mdef } = trendState;
  const k = $("trMeasure").value, d = mdef[k];
  let series;
  if (k === "trophies") {
    series = [["Highest", 2], ["Median", 1], ["Lowest (the top-100 cut-off)", 0]].map(([label, i], j) =>
      ({ label, color: SERIES[j], values: S.map((s) => (s.trophies ? s.trophies[i] : null)) }));
  } else {
    series = [{ label: "Average", color: SERIES[0], values: S.map((s) => (s.m[k] ? s.m[k][0] : null)) },
      { label: "Median", color: SERIES[1], dash: true, values: S.map((s) => (s.m[k] ? s.m[k][1] : null)) }];
  }
  const box = $("trMeasureChart");
  lineChart(box, { dates, series, kind: d.kind, title: d.label });
  if (k === "trophies") box.append(el("p", { class: "muted", text: "Trophies drop across the whole top 100 when a new season starts: a drop in every line is a reset, not weaker players." }));
}
function drawTrendPair() {
  const { S, h, mdef } = trendState;
  let i = +$("trFrom").value, j = +$("trTo").value;
  if (i === j) { $("trMoveText").textContent = "Pick two different snapshots."; }
  else $("trMoveText").textContent = `From ${dateLabel(S[i].date)} to ${dateLabel(S[j].date)}` + (i > j ? " (going back in time)." : ".");
  const A = S[i], B = S[j];
  // room types: rooms per ship
  const cats = {};
  new Set([...Object.keys(A.cats), ...Object.keys(B.cats)]).forEach((c) => { cats[c] = (B.cats[c] ? B.cats[c][0] : 0) - (A.cats[c] ? A.cats[c][0] : 0); });
  const mc = movers(cats, 5).filter(([, v]) => Math.abs(v) >= 0.005);
  dbarRows($("trMoveCats"), mc.map(([c, v]) => ({ label: CAT[c] ? CAT[c].label : c, color: CAT[c] && CAT[c].color, v, text: signed(v, 2),
    title: `${CAT[c] ? CAT[c].label : c}: ${fmt(A.cats[c] ? A.cats[c][0] : 0, 2)} to ${fmt(B.cats[c] ? B.cats[c][0] : 0, 2)} rooms per ship` })),
  Math.max(0.05, ...mc.map(([, v]) => Math.abs(v))));
  // room designs: ships that run it
  const des = {};
  new Set([...Object.keys(A.designs), ...Object.keys(B.designs)]).forEach((n) => { des[n] = (B.designs[n] ? B.designs[n][0] : 0) - (A.designs[n] ? A.designs[n][0] : 0); });
  const md = movers(des, 6);
  const dcat = (n) => (B.designs[n] || A.designs[n])[2];
  dbarRows($("trMoveDesigns"), md.map(([n, v]) => ({ label: n, color: CAT[dcat(n)] && CAT[dcat(n)].color, v, text: signed(v, 0),
    title: `${n}: ${A.designs[n] ? A.designs[n][0] : 0} to ${B.designs[n] ? B.designs[n][0] : 0} ships` })), Math.max(1, ...md.map(([, v]) => Math.abs(v))));
  const countMove = (box, a, b, label, n) => {
    const c = {};
    new Set([...Object.keys(a), ...Object.keys(b)]).forEach((k) => { c[k] = (b[k] || 0) - (a[k] || 0); });
    const m = movers(c, n);
    dbarRows(box, m.map(([k, v]) => ({ label: label(k), v, text: signed(v, 0), title: `${label(k)}: ${a[k] || 0} to ${b[k] || 0}` })), Math.max(1, ...m.map(([, v]) => Math.abs(v))));
  };
  countMove($("trMoveBuilds"), A.builds, B.builds, (k) => k, 5);
  countMove($("trMoveHulls"), A.hulls, B.hulls, (k) => h.hull_names[k] || "Hull " + k, 5);
  // layout measures: change in units of the spread between ships
  const ms = [];
  Object.values(mdef).forEach((d) => {
    const a = A.m[d.k], b = B.m[d.k];
    if (!a || !b || d.group === "ladder") return;
    const sd = Math.max(a[2] || 0, b[2] || 0);
    if (!(sd > 0)) return;
    ms.push({ d, z: (b[0] - a[0]) / sd, a: a[0], b: b[0] });
  });
  ms.sort((x, y) => Math.abs(y.z) - Math.abs(x.z));
  dbarRows($("trMoveMeasures"), ms.slice(0, 10).filter((m) => Math.abs(m.z) >= 0.01).sort((x, y) => y.z - x.z).map((m) => ({
    label: m.d.label, v: m.z, text: m.d.kind === "%" ? signed(Math.round((m.b - m.a) * 1000) / 10, 1) + " pts" : signed(m.b - m.a, 2),
    title: `${m.d.label}: average ${fmtKind(m.a, m.d.kind)} to ${fmtKind(m.b, m.d.kind)} (${signed(m.z, 2)} spreads)` })), 0.5);
  // players
  const byName = (s) => new Map(s.players.map((p) => [p[1], p]));
  const pa = byName(A), pb = byName(B);
  const entered = B.players.filter((p) => !pa.has(p[1])), left = A.players.filter((p) => !pb.has(p[1]));
  const hullName = (id) => h.hull_names[String(id)] || "Hull " + id;
  $("trPlayersText").replaceChildren(el("p", { text: i === j ? "" : `Between ${dateLabel(A.date)} and ${dateLabel(B.date)} (pick the dates above): ${plural(entered.length, "player")} entered the top 100 and ${left.length} left; ${A.players.length - left.length} were in both. ` +
    "Players are matched by name, so a renamed player counts as one leaving and one entering." }));
  $("trInHead").textContent = `Entered (${entered.length})`;
  $("trOutHead").textContent = `Left (${left.length})`;
  const ptable = (t, rows, rankHead) => {
    t.replaceChildren(el("tr", {}, el("th", { class: "num", text: rankHead }), el("th", { text: "Player" }), el("th", { text: "Hull" }), el("th", { class: "hidem", text: "Build" })));
    if (!rows.length) t.append(el("tr", {}, el("td", { colspan: "4", class: "muted", text: "Nobody." })));
    rows.forEach(([rank, name, sid, , build]) => t.append(el("tr", {}, el("td", { class: "num", text: "#" + rank }), el("td", { text: name }),
      el("td", { text: hullName(sid) }), el("td", { class: "hidem buildcell", text: build || "-" }))));
  };
  ptable($("trIn"), i === j ? [] : entered, "Rank");
  ptable($("trOut"), i === j ? [] : left, "Was");
  const both = B.players.filter((p) => pa.has(p[1])).map((p) => ({ p, from: pa.get(p[1]), d: pa.get(p[1])[0] - p[0] }))
    .filter((x) => x.d).sort((x, y) => Math.abs(y.d) - Math.abs(x.d)).slice(0, 12).sort((x, y) => y.d - x.d);
  const t = $("trClimb");
  t.replaceChildren(el("tr", {}, el("th", { text: "Player" }), el("th", { class: "num", text: "Was" }), el("th", { class: "num", text: "Now" }),
    el("th", { class: "num", text: "Move" }), el("th", { class: "hidem", text: "Hull now" })));
  if (!both.length || i === j) t.append(el("tr", {}, el("td", { colspan: "5", class: "muted", text: "No rank changes." })));
  else both.forEach(({ p, from, d }) => t.append(el("tr", {}, el("td", { text: p[1] }), el("td", { class: "num", text: "#" + from[0] }),
    el("td", { class: "num", text: "#" + p[0] }), el("td", { class: "num " + (d > 0 ? "pos" : "neg"), text: (d > 0 ? "\u25b2 " : "\u25bc ") + Math.abs(d) }),
    el("td", { class: "hidem", text: hullName(p[2]) + (from[2] !== p[2] ? " (changed hull)" : "") }))));
}

// ---------------------------------------------------------------- shared: mini layouts, heatmaps
// up to n mini drawings of top layouts (ranks), rooms picked out by hi(room)
function miniLayouts(ranks, hi, n) {
  const box = el("div", { class: "minis" });
  ranks.slice(0, n || 3).forEach((rank) => {
    const l = Top100.layouts.find((x) => x.rank === rank);
    if (!l) return;
    const { svg } = drawShip(l, null, { hi });
    const fig = el("figure", {});
    const wrap = el("div", { class: "layoutbox" });
    wrap.innerHTML = svg;
    const link = el("a", { href: "#secGallery", text: `#${l.rank} ${l.name}` });
    link.addEventListener("click", () => { $("galPick").value = String(l.rank); $("galPick").dispatchEvent(new Event("change")); });
    fig.append(wrap, el("figcaption", { class: "muted" }, link, document.createTextNode(` - ${l.ship_name}`), el("div", { class: "figlinks" }, copyToOptimizer(l))));
    box.append(fig);
  });
  return box;
}
// gx x gy heat cells (values in 1/1000 of the rooms), one hue from the empty well to the room colour
function heatGrid(values, gx, gy, color, label) {
  const C = 26, w = gx * C, hh = gy * C, max = Math.max(1, ...values);
  const cells = values.map((v, i) => {
    const x = (i % gx) * C, y = Math.floor(i / gx) * C, t = v / max;
    const bg = v ? mix("#0d1222", color, 0.18 + 0.82 * t) : "#0d1222";
    return `<rect x="${x + 1}" y="${y + 1}" width="${C - 2}" height="${C - 2}" fill="${bg}"><title>${(v / 10).toFixed(1)}% of these rooms</title></rect>`;
  }).join("");
  const box = el("div", { class: "heatbox" });
  box.innerHTML = `<svg viewBox="-34 -16 ${w + 68} ${hh + 32}" role="img" aria-label="${esc(label)}" font-family="'IBM Plex Sans',system-ui,sans-serif">` +
    `<rect x="0" y="0" width="${w}" height="${hh}" fill="none" stroke="#5a6aa0"/>${cells}` +
    `<text x="${w / 2}" y="-5" text-anchor="middle" fill="#9da8c8" font-size="10">top</text><text x="${w / 2}" y="${hh + 12}" text-anchor="middle" fill="#9da8c8" font-size="10">bottom</text>` +
    `<text x="-5" y="${hh / 2 + 3}" text-anchor="end" fill="#9da8c8" font-size="10">left</text><text x="${w + 5}" y="${hh / 2 + 3}" fill="#9da8c8" font-size="10">right</text></svg>`;
  return box;
}
const tileEl = (v, t) => el("div", { class: "tile" }, el("b", { text: String(v) }), el("span", { text: t }));

// ---------------------------------------------------------------- Room guide
let roomGuide = null;
function roomGuideSection(g) {
  if (!g || !g.rooms || !g.rooms.length) return false;
  roomGuide = g;
  const byKey = new Map(g.rooms.map((r) => [r.key, r]));
  const list = $("rgList");
  let current = byKey.has("cat:laser") ? "cat:laser" : g.rooms[0].key;
  const nameOf = (r) => (r.name == null ? `All ${CAT[r.cat] ? CAT[r.cat].label : r.cat} rooms` : r.name);
  const render = () => {
    const q = $("rgSearch").value.trim().toLowerCase();
    const match = (r) => !q || nameOf(r).toLowerCase().includes(q) || (CAT[r.cat] && CAT[r.cat].label.toLowerCase().includes(q));
    const items = [];
    let shown = 0;
    g.rooms.filter((r) => r.name == null).forEach((c) => {
      const designs = g.rooms.filter((r) => r.name != null && r.cat === c.cat);
      const catHit = match(c);
      const ds = designs.filter((d) => catHit || match(d));
      if (!catHit && !ds.length) return;
      [c, ...ds].forEach((r) => {
        shown++;
        const b = el("button", { type: "button", class: "pickitem" + (r.name == null ? " cat" : ""), "aria-pressed": String(r.key === current), "data-key": r.key },
          ...(r.name == null ? [swatch(CAT[r.cat] ? CAT[r.cat].color : OTHER_COLOR)] : []), el("span", { text: nameOf(r) }), el("small", { text: String(r.ships) }));
        b.title = `${nameOf(r)}: ${r.ships} of the top ${g.ships} ships`;
        b.onclick = () => { current = r.key; render(); card(r); if (matchMedia("(max-width: 860px)").matches) $("rgCard").scrollIntoView({ block: "start" }); };
        items.push(el("li", {}, b));
      });
    });
    list.replaceChildren(...items);
    if (!shown) list.append(el("li", { class: "muted", text: "No room matches." }));
  };
  const card = (r) => {
    const c = CAT[r.cat] || catOf(r.cat);
    const box = $("rgCard");
    const isCat = r.name == null;
    const combat = r.kind === "combat" || r.kind === "priority";
    box.replaceChildren(
      el("h3", {}, swatch(c.color), document.createTextNode(" " + nameOf(r))),
      el("p", { class: "muted", text: [isCat ? `Room type: ${r.designs.length} designs` : `${c.label} room`, `most often ${r.size} tiles`,
        r.min_level != null ? `seen from ship level ${r.min_level}` : null, `${r.rooms} rooms in the top ${g.ships}`].filter(Boolean).join(" · ") }),
      el("div", { class: "tiles" },
        tileEl(r.ships, `of the top ${g.ships} ships run it (${pct(r.share)})`),
        tileEl(fmt(r.per_ship[1], 0) + (r.per_ship[0] !== r.per_ship[2] ? ` (${fmt(r.per_ship[0], 0)}-${fmt(r.per_ship[2], 0)})` : ""), "per ship that has it: median (middle half)"),
        tileEl(fmt(r.armor[1], 0), `armor tiles on its outline (median room; ${pct(r.armor_share)} of the outline)`),
        tileEl(pct(r.edge), `of its outline on the hull edge (average room ${pct(g.edge_overall)})`),
        tileEl(pct(r.lift), "of these rooms sit beside a lift"),
        ...(combat ? [tileEl(pct(r.cut), "off the crew path (walking model)")] : []),
        tileEl("#" + fmt(r.median_rank, 0), "median rank of the ships with it")));
    // position
    const pos = el("div", {});
    pos.append(el("h4", { text: "Where it sits" }),
      heatGrid(r.heat, g.grid[0], g.grid[1], c.color, `Heat map of where ${nameOf(r)} sit on the hull, every hull stretched to the same box`),
      el("p", { class: "muted", text: `Every hull stretched to the same box (${g.grid[0]} x ${g.grid[1]} cells); brighter = more of these rooms. ` +
        `Left / middle / right third of the hull: ${r.thirds_x.map(pct).join(" / ")}. Top / middle / bottom: ${r.thirds_y.map(pct).join(" / ")}.` }));
    // neighbours
    const nb = el("div", {});
    const nbBars = el("div", { class: "hbars" });
    hbars(nbBars, r.nb.map(([k, v]) => ({ label: CAT[k] ? CAT[k].label : k, color: CAT[k] && CAT[k].color, v })), 1, "", pct);
    nb.append(el("h4", { text: "What it touches" }), el("p", { class: "muted", text: "Share of these rooms that touch a room of the type (side or top / bottom)." }), nbBars);
    box.append(el("div", { class: "grid2col" }, pos, nb));
    // builds
    if (r.builds && r.builds.length) {
      const t = el("table", {});
      t.append(el("tr", {}, el("th", { text: "Build" }), el("th", { class: "num", text: "Ships with it" }), el("th", { class: "num", text: "Share of the build" })));
      r.builds.forEach(([b, share, n]) => t.append(el("tr", {}, el("td", { text: b }), el("td", { class: "num", text: String(n) }),
        el("td", {}, el("span", { class: "minibar", style: `width:${Math.max(2, share * 80)}px` }), document.createTextNode(pct(share))))));
      box.append(el("h4", { text: "Builds that run it" }), el("p", { class: "muted", text: "Builds with at least 3 top ships, by the share of their ships that have the room." }),
        el("div", { class: "tablewrap free" }, t));
    }
    // designs of a category
    if (isCat && r.designs.length) {
      const t = el("table", {});
      t.append(el("tr", {}, el("th", { text: "Design" }), el("th", { class: "num", text: "Ships" })));
      r.designs.forEach(([n, ships]) => {
        const a = el("button", { type: "button", class: "linkbtn", text: n });
        a.onclick = () => { current = n; render(); card(byKey.get(n)); $("rgCard").scrollIntoView({ block: "start" }); };
        t.append(el("tr", {}, el("td", {}, a), el("td", {}, el("span", { class: "minibar", style: `width:${Math.max(2, (ships / g.ships) * 100)}px` }), document.createTextNode(String(ships)))));
      });
      box.append(el("h4", { text: "Designs" }), el("div", { class: "tablewrap free" }, t));
    }
    // examples
    const hi = isCat ? (room) => room[4] === r.cat : (room) => room[6] === r.name;
    box.append(el("h4", { text: "Top players with it" }), el("p", { class: "muted", text: "The best-ranked ships that run it; its rooms are outlined, the rest dimmed. Hover a room for its name." }),
      miniLayouts(r.examples, hi, 3));
  };
  $("rgSearch").oninput = render;
  render();
  card(byKey.get(current));
  $("rgMsg").textContent = `${g.rooms.filter((r) => r.name == null).length} room types and ${g.rooms.filter((r) => r.name != null).length} room designs in the top ${g.ships} (data from ${(g.data_updated || "").slice(0, 10)}). The number beside each is how many top ships run it.`;
  return true;
}

// ---------------------------------------------------------------- Hull guide
function hullGuideSection(g) {
  if (!g || !g.hulls || !g.hulls.length) return false;
  const sel = $("hgPick");
  sel.replaceChildren(...g.hulls.map((h, i) => el("option", { value: String(i), "data-key": String(h.ship_id), text: `${h.name} (${plural(h.players, "player")})` })));
  const mdef = Object.fromEntries(g.measures.map(([k, label, kind]) => [k, { label, kind }]));
  let mode = "top";
  const render = () => {
    const h = g.hulls[+sel.value];
    $("hgOpen").href = optimizerLink(h.ship_id);
    const box = $("hgCard");
    box.replaceChildren(el("div", { class: "tiles" },
      tileEl(h.players, `of the top ${g.ships} fly it`),
      tileEl("#" + Math.min(...h.ranks), "best rank"),
      tileEl("#" + fmt(h.median_rank, 0), "median rank"),
      ...(h.trophies != null ? [tileEl(fmt(h.trophies, 0), "trophies (median)")] : []),
      ...(h.levels.length ? [tileEl(h.levels.join(", "), "ship level" + (h.levels.length > 1 ? "s" : ""))] : [])));
    if (h.builds.length) box.append(el("p", { class: "buildlabel", text: "Builds: " + h.builds.map(([b, n]) => `${b} ${n}`).join(" · ") }));
    // typical layout
    const typ = el("div", {});
    const modes = el("select", { "aria-label": "What the typical layout shows" },
      el("option", { value: "top", text: "Most common per tile" }),
      ...Object.keys(h.grid).sort((a, b) => whatLabel(a).localeCompare(whatLabel(b))).map((w) => el("option", { value: w, text: whatLabel(w) })));
    if (mode !== "top" && !h.grid[mode]) mode = "top";
    modes.value = mode;
    const svgBox = el("div", { class: "layoutbox" });
    const legend = el("div", { class: "legend" });
    const drawTyp = () => {
      mode = modes.value;
      const out = typicalLayout(h, mode);
      svgBox.innerHTML = out.svg;
      legend.replaceChildren(...out.legend.map(([c, t]) => el("span", {}, swatch(c), document.createTextNode(t))));
    };
    modes.onchange = drawTyp;
    typ.append(el("h3", { text: "Typical layout" }),
      el("p", { class: "muted", text: h.players > 1 ? `All ${h.players} players' layouts on top of each other: per tile, what most of them put there, the stronger the colour the more players agree. Hover a tile for the counts, or show one room type.`
        : "Only one top player flies this hull, so this is their layout." }),
      el("div", { class: "toolbar" }, modes), svgBox, legend);
    box.append(typ);
    drawTyp();
    // measures
    const t = el("table", {});
    t.append(el("tr", {}, el("th", { text: "Measure (median)" }), el("th", { class: "num", text: "This hull" }), el("th", { class: "num", text: `Top ${g.ships}` })));
    g.measures.forEach(([k]) => {
      const a = h.measures[k], b = g.all.measures[k], d = mdef[k];
      if (a == null && b == null) return;
      const big = a != null && b != null && Math.abs(a - b) > (d.kind === "%" ? 0.05 : Math.max(1, Math.abs(b) * 0.15));
      t.append(el("tr", {}, el("td", { text: d.label }), el("td", { class: "num" + (big ? " hi" : ""), text: fmtKind(a, d.kind, d.kind === "n" ? 1 : null) }),
        el("td", { class: "num", text: fmtKind(b, d.kind, d.kind === "n" ? 1 : null) })));
    });
    // room mix
    const mixT = el("table", {});
    mixT.append(el("tr", {}, el("th", { text: "Rooms per ship" }), el("th", { class: "num", text: "This hull" }), el("th", { class: "num", text: `Top ${g.ships}` }), el("th", { class: "num", text: "Diff." })));
    const cats = ROOM_CATEGORIES.filter((c) => h.cats[c.id] || g.all.cats[c.id]);
    const mx = Math.max(1, ...cats.map((c) => h.cats[c.id] || 0));
    cats.forEach((c) => {
      const a = h.cats[c.id] || 0, b = g.all.cats[c.id] || 0, d = a - b;
      mixT.append(el("tr", {}, el("td", { class: "typecell" }, swatch(c.color), document.createTextNode(c.label)),
        el("td", {}, el("span", { class: "minibar", style: `width:${Math.max(1, (a / mx) * 70)}px;background:${c.color}` }), document.createTextNode(fmt(a, 1))),
        el("td", { class: "num", text: fmt(b, 1) }),
        el("td", { class: "num" + (Math.abs(d) >= 0.5 ? (d > 0 ? " pos" : " neg") : ""), text: signed(d, 1) })));
    });
    box.append(el("div", { class: "grid2col" },
      el("div", {}, el("h3", { text: "Layout measures" }), el("p", { class: "muted", text: "Highlighted: clearly different from the whole top 100." }), el("div", { class: "tablewrap free" }, t)),
      el("div", {}, el("h3", { text: "Room mix" }), el("p", { class: "muted", text: "Average rooms per ship of each type on this hull, against the whole top 100." }), el("div", { class: "tablewrap free" }, mixT))));
    box.append(...hullGallery(h));          // js/analyzeloadouts.js: placement consensus, every layout on the hull
  };
  sel.onchange = render;
  render();
  $("hgMsg").textContent = `${plural(g.hulls.length, "hull")} flown in the top ${g.ships}, most players first (data from ${(g.data_updated || "").slice(0, 10)}).`;
  return true;
}
// SVG of the hull with, per tile, the most common room category (mode "top") or one category's share of players
function typicalLayout(h, mode) {
  const ship = Hulls.byId(h.ship_id);
  const rows = ship ? ship.rows : null;
  const per = new Map();                       // "x,y" -> {what: players}
  for (const [w, flat] of Object.entries(h.grid)) {
    for (let i = 0; i < flat.length; i += 3) {
      const k = flat[i] + "," + flat[i + 1];
      if (!per.has(k)) per.set(k, {});
      per.get(k)[w] = flat[i + 2];
    }
  }
  let x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1;
  const tiles = new Set();
  if (rows) rows.forEach((r, y) => [...r].forEach((c, x) => { if (c !== ".") tiles.add(x + "," + y); }));
  per.forEach((_, k) => tiles.add(k));
  tiles.forEach((k) => { const [x, y] = k.split(",").map(Number); x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); });
  const T = 14, W = (x1 - x0 + 1) * T, H = (y1 - y0 + 1) * T;
  const out = [`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${esc(`Typical layout of ${h.name} over ${plural(h.players, "top player")}` + (mode === "top" ? ": the most common room type per tile" : `: where ${whatLabel(mode)} sits`))}" shape-rendering="crispEdges">`,
    `<rect width="${W}" height="${H}" fill="#060912"/>`];
  const seen = new Map();
  tiles.forEach((k) => {
    const [x, y] = k.split(",").map(Number);
    const c = per.get(k) || {};
    const ranked = Object.entries(c).sort((a, b) => b[1] - a[1]);
    let fill = HULL_TILE;
    if (mode === "top" && ranked.length) {
      const [w, n] = ranked[0];
      fill = mix(HULL_TILE, whatColor(w), 0.3 + 0.7 * (n / h.players));
      seen.set(w, (seen.get(w) || 0) + 1);
    } else if (mode !== "top" && c[mode]) fill = mix(HULL_TILE, whatColor(mode), 0.2 + 0.8 * (c[mode] / h.players));
    const tip = `${x}, ${y}: ` + (ranked.length ? ranked.slice(0, 4).map(([w, n]) => `${whatLabel(w)} ${n} of ${h.players}`).join(", ") : "empty on every layout");
    out.push(`<rect x="${(x - x0) * T}" y="${(y - y0) * T}" width="${T}" height="${T}" fill="${fill}" stroke="#060912" stroke-width="1"><title>${esc(tip)}</title></rect>`);
  });
  out.push("</svg>");
  const legend = mode === "top"
    ? [...seen.entries()].sort((a, b) => b[1] - a[1]).map(([w]) => [whatColor(w), whatLabel(w)])
    : [[mix(HULL_TILE, whatColor(mode), 0.2), `${whatLabel(mode)}: few players`], [whatColor(mode), "all players"]];
  return { svg: out.join(""), legend };
}

// ---------------------------------------------------------------- tab loaders
const guideFail = (msgId, file) => { $(msgId).replaceChildren(el("div", { class: "note warn", text: `${file} is not in this copy of the site yet: run ${file === "data/top_history.json" ? "tools/history_top.py" : "tools/analyze_top.py --guides"}.` })); };
Object.assign(tabLoaders, {
  async rooms() {
    $("rgMsg").textContent = "Loading the room guide...";
    const d = await loadJson("data/top_rooms.json");
    if (!roomGuideSection(d)) guideFail("rgMsg", "data/top_rooms.json");
    return true;
  },
  async hullguide() {
    $("hgMsg").textContent = "Loading the hull guide...";
    const [d, lo] = await Promise.all([loadJson("data/top_hulls.json"), loadJson("data/top_loadouts.json")]);
    if (lo && !loadoutsDoc) loadoutsDoc = lo;      // placement consensus (js/analyzeloadouts.js hullGallery)
    if (!hullGuideSection(d)) guideFail("hgMsg", "data/top_hulls.json");
    return true;
  },
  async trends() {
    $("trMsg").textContent = "Loading the snapshots...";
    const d = await loadJson("data/top_history.json");
    if (!d) { guideFail("trMsg", "data/top_history.json"); ["secTrendMeta", "secTrendMovers", "secTrendPlayers"].forEach((id) => { $(id).hidden = true; }); return true; }
    trendsSection(d);
    return true;
  },
});
