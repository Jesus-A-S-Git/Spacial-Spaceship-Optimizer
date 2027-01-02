"use strict";
// Top 100 page: the Room list planner, What changed and Score vs rank tabs (data/top_planner.json,
// data/top_digest.json and data/top_score_rank.json from tools/insights_top.py).
// Uses the helpers of js/analyze.js, js/analyzeguides.js and js/analyzeloadouts.js; js/share.js makes the
// optimizer's room-list links (index.html#rooms=...).

const INS = { plan: null, digest: null, score: null };
const catOrder = (c) => { const i = Object.keys(CAT).indexOf(c); return i < 0 ? 99 : i; };
const catCell = (c) => el("td", { class: "inscat" }, swatch(catOf(c).color), document.createTextNode(" " + catOf(c).label));
const numTd = (v, cls) => el("td", { class: "num" + (cls ? " " + cls : ""), text: String(v) });
function headRow(t, heads) {
  t.replaceChildren(el("tr", {}, ...heads.map((h) => el("th", { scope: "col", class: /^\s/.test(h) ? "num" : "", text: h.trim() }))));
}

// ---------------------------------------------------------------- Room list planner
// the hull of a top ship as the optimizer takes it (Extended hulls: their resource tiles marked, as Copy to optimizer)
function plannerHull(shipId) {
  const ship = Hulls.byId(shipId);
  if (!ship) return null;
  if (Hulls.isExtended(ship.name)) {
    const ext = Hulls.extendedResources(ship);
    if (ext.rows) return ext.rows;
  }
  return ship.rows;
}
// [[design, count]] -> the optimizer's room-list rows, in the room types' order
function plannerRows(list) {
  const D = INS.plan.designs;
  return list.filter(([, n]) => n > 0).map(([i, n]) => ({ name: D[i][0], cat: D[i][1], w: D[i][2], h: D[i][3], count: n, armor: "" }))
    .sort((a, b) => catOrder(a.cat) - catOrder(b.cat) || a.name.localeCompare(b.name) || a.w * a.h - b.w * b.h);
}
// "Use in optimizer": index.html#rooms=<code> (hull and room list); until the link is made, or when it cannot be,
// the hull only (?ship=)
function useInOptimizer(a, h, list, armor, name) {
  a.href = optimizerLink(h.ship_id);
  a.title = `Open the optimizer with the ${h.name} hull and this room list (${armor} armor); your own hull and room list can be brought back there`;
  const hull = plannerHull(h.ship_id);
  const rooms = plannerRows(list);
  if (!hull || !rooms.length || typeof Share === "undefined" || !Share.encodeRooms) return a;
  const stamp = (a._stamp = (a._stamp || 0) + 1);
  Share.encodeRooms({ name, hull, rooms, armor }).then((c) => {
    if (a._stamp !== stamp) return;                        // another list was picked meanwhile
    if (c.length <= Share.MAX_CODE) a.href = "index.html#rooms=" + c;
    else a.title = "This room list is too big for a link: opens its hull in the optimizer";
  }).catch(() => {});
  return a;
}
function plannerSection(d) {
  if (!d || !Array.isArray(d.hulls) || !d.hulls.length) return false;
  INS.plan = d;
  $("plHull").replaceChildren(...d.hulls.map((h, i) => el("option", { value: String(i), "data-key": String(h.ship_id), text: `${h.name} (${plural(h.players, "player")})` })));
  $("plHull").onchange = () => { plannerBrackets(); drawPlan(); };
  $("plBracket").onchange = drawPlan;
  $("plAll").onchange = drawPlanTable;
  plannerBrackets();
  drawPlan();
  return true;
}
function plannerBrackets() {
  const h = INS.plan.hulls[+$("plHull").value || 0];
  const keep = $("plBracket").value;
  const opts = ["all"].concat(INS.plan.brackets.filter((b) => h.groups[b]));
  $("plBracket").replaceChildren(...opts.map((b) => el("option", { value: b, text: b === "all" ? `All ranks (${h.groups.all.n})` : `Ranks ${b} (${h.groups[b].n})` })));
  $("plBracket").value = opts.includes(keep) ? keep : "all";
}
const planNow = () => {
  const h = INS.plan.hulls[+$("plHull").value || 0];
  return { h, g: h.groups[$("plBracket").value] || h.groups.all, b: $("plBracket").value };
};
function drawPlan() {
  const { h, g, b } = planNow();
  const rooms = g.typical.reduce((s, [, n]) => s + n, 0);
  $("plTiles").replaceChildren(tileEl(g.n, g.n === 1 ? "player on this hull" + (b === "all" ? "" : " in these ranks") : "players on this hull" + (b === "all" ? "" : " in these ranks")),
    tileEl(rooms, "rooms in the typical list"), tileEl(`${g.tiles}`, `room tiles (the players use ${fmt(g.median_tiles, 0)} at the median, at most ${g.budget}; the hull has ${h.hull_tiles})`),
    tileEl(g.armor, "armor tiles (median)"), tileEl(`${g.lifts} / ${g.vents}`, "lift tiles / service vents (median)"));
  $("plText").textContent = g.n === 1
    ? `Only one top player flies this hull${b === "all" ? "" : " in these ranks"}: the typical list is that player's own room list.`
    : `The typical list takes, for each room type, the median number of rooms over these ${g.n} players and gives them to the designs most of them run, then fits it to the room tiles they use (copies few players run are taken off when it is too big; copies a quarter or more run are added when it is small). Ranks: ${describeRanks(g.ranks)}.`;
  useInOptimizer($("plUse"), h, g.typical, g.armor, `Top 100 typical: ${h.name}` + (b === "all" ? "" : ` (ranks ${b})`));
  drawPlanTable();
  drawPlanVariants();
  drawPlanPlayers();
}
function drawPlanTable() {
  const { g } = planNow();
  const D = INS.plan.designs;
  const all = $("plAll").checked;
  const rows = g.rows.filter((r) => all || r[3] > 0).sort((a, b) => catOrder(D[a[0]][1]) - catOrder(D[b[0]][1]) || b[3] - a[3] || b[1] - a[1] || D[a[0]][0].localeCompare(D[b[0]][0]));
  const t = $("plTable");
  headRow(t, ["Room", "Type", " Size", " Typical", " Players running it", "Copies per player"]);
  rows.forEach(([i, players, , typ, dist]) => {
    const [name, cat, w, hh] = D[i];
    const none = (dist.find(([c]) => c === 0) || [0, 0])[1];
    const spread = dist.filter(([c]) => c > 0).map(([c, n]) => `${c}: ${n}`).join(" \u00b7 ") + (none ? ` \u00b7 none: ${none}` : "");
    t.append(el("tr", { class: typ ? "" : "muted" }, el("td", { text: name }), catCell(cat), numTd(`${w}x${hh}`), numTd(typ || "-", typ ? "hi" : ""),
      el("td", { class: "num", title: `${players} of ${g.n} players run at least one` }, el("span", { class: "plbar", style: `--w:${Math.round((100 * players) / g.n)}%` }), document.createTextNode(`${players} of ${g.n}`)),
      el("td", { class: "muted", text: spread, title: "copies: players" })));
  });
  if (!rows.length) t.append(el("tr", {}, el("td", { colspan: "6", class: "muted", text: "No rooms." })));
}
function diffChips(diff) {
  const D = INS.plan.designs;
  if (!diff.length) return el("span", { class: "muted", text: "Same as the typical list." });
  return el("span", { class: "plchips" }, ...diff.map(([i, n]) => el("span", { class: "plchip " + (n > 0 ? "pos" : "neg"), text: `${n > 0 ? "+" : "\u2212"}${Math.abs(n)} ${D[i][0]}` })));
}
function drawPlanVariants() {
  const { h, g, b } = planNow();
  const box = $("plVariants");
  box.replaceChildren();
  if (!g.variants.length) { box.append(el("p", { class: "muted", text: g.n < 3 ? "Too few players on this hull for variants." : "All these players fly the same build: no other build to show." })); return; }
  g.variants.forEach((v) => {
    const head = v.kind === "build" ? `${v.label}: ${plural(v.players, "player")}` : `Closest real list: ${v.label}`;
    const sub = v.kind === "build" ? `${describeRanks(v.ranks)}; ${v.tiles} room tiles` : `The room list nearest to all the others on this hull; ${v.tiles} room tiles`;
    const a = useInOptimizer(el("a", { class: "btnlink small", text: "Use in optimizer" }), h, v.rooms, v.armor ?? g.armor, `Top 100 ${v.kind === "build" ? v.label.toLowerCase() : v.label}: ${h.name}` + (b === "all" ? "" : ` (ranks ${b})`));
    const tools = el("div", { class: "toolbar" }, a);
    if (v.kind === "player") {
      const l = Top100.layouts.find((x) => x.rank === v.ranks[0]);
      if (l && typeof copyToOptimizer === "function") tools.append(copyToOptimizer(l, "Open this layout"));
    }
    box.append(el("div", { class: "plvariant" }, el("h3", { text: head }), el("p", { class: "muted", text: sub }), diffChips(v.diff.slice(0, 14)),
      v.diff.length > 14 ? el("span", { class: "muted", text: ` and ${v.diff.length - 14} more changes` }) : "", tools));
  });
}
function drawPlanPlayers() {
  const { g } = planNow();
  const t = $("plPlayers");
  headRow(t, [" Rank", "Player", "Build", " Rooms off the typical list", ""]);
  g.players.slice().sort((a, b) => a[0] - b[0]).forEach(([rank, name, off, build]) => {
    const l = Top100.layouts.find((x) => x.rank === rank);
    t.append(el("tr", {}, numTd(rank), el("td", { text: name }), el("td", { text: build || "-" }), numTd(off),
      el("td", {}, l && typeof copyToOptimizer === "function" ? copyToOptimizer(l, "Copy to optimizer") : "")));
  });
}

// ---------------------------------------------------------------- What changed
function digestSection(doc) {
  if (!doc || !doc.markdown) return false;
  INS.digest = doc;
  const d = doc.digest;
  $("dgCopy").onclick = async () => {
    try { await navigator.clipboard.writeText(doc.markdown); $("dgCopyMsg").textContent = "Copied the summary as markdown."; }
    catch (e) { prompt("Your browser blocked copying. Select all and copy:", doc.markdown); $("dgCopyMsg").textContent = "Copy it by hand."; }
  };
  if (!d) {
    $("dgText").textContent = "Only one top-100 snapshot so far: nothing to compare yet. The next refresh fills this tab.";
    ["secDigestPlayers", "secDigestMeta", "secDigestReworks"].forEach((id) => { $(id).hidden = true; });
    return true;
  }
  const [ta, tb] = d.trophies;
  $("dgTiles").replaceChildren(tileEl(d.entered.length, "new players in the top 100"), tileEl(d.left.length, "players left the top 100"),
    tileEl(d.up.length ? `+${d.up[0][1] - d.up[0][2]}` : "-", d.up.length ? `biggest climb (${d.up[0][0]})` : "biggest climb"),
    tileEl(d.reworks_n, "players reworked, rebuilt or changed hull"), tileEl(tb[0] != null ? fmt(tb[0], 0) : "-", `trophies to be in the top 100 (${ta[0] != null ? fmt(ta[0], 0) : "-"} before)`));
  const season = ta[1] != null && tb[1] != null && Math.abs(tb[1] - ta[1]) > 300;
  $("dgText").textContent = `The refresh of ${dateLabel(d.dates[1])} against ${dateLabel(d.dates[0])}: ${d.stayed} players stayed in the top 100.` +
    (season ? ` The median trophies went from ${fmt(ta[1], 0)} to ${fmt(tb[1], 0)}: a jump that big usually means a new season started, not that everyone got better.` : "");
  const players = (t, list, head) => {
    headRow(t, [" Rank", "Player", "Hull", " Trophies"]);
    list.forEach((p) => t.append(el("tr", {}, numTd(p[0]), el("td", { text: p[1] }), el("td", { text: p[4] }), numTd(p[3]))));
    if (!list.length) t.append(el("tr", {}, el("td", { colspan: "4", class: "muted", text: "Nobody." })));
    if (head) $(head).textContent += ` (${list.length})`;
  };
  players($("dgIn"), d.entered, "dgInHead");
  players($("dgOut"), d.left, "dgOutHead");
  const moves = (t, list) => {
    headRow(t, ["Player", " Rank before", " Rank now", " Move"]);
    list.forEach(([n, a, b2]) => t.append(el("tr", {}, el("td", { text: n }), numTd(a), numTd(b2), numTd(rankMove(a - b2), a > b2 ? "pos" : "neg"))));
    if (!list.length) t.append(el("tr", {}, el("td", { colspan: "4", class: "muted", text: "Nobody." })));
  };
  moves($("dgUp"), d.up);
  moves($("dgDown"), d.down);
  const th = $("dgHulls");
  headRow(th, ["Hull", " Players before", " Now", " Change"]);
  d.gained.concat(d.lost).forEach(([, name, a, b2]) => th.append(el("tr", {}, el("td", { text: name }), numTd(a), numTd(b2), numTd(signed(b2 - a, 0), b2 > a ? "pos" : "neg"))));
  if (!d.gained.length && !d.lost.length) th.append(el("tr", {}, el("td", { colspan: "4", class: "muted", text: "No hull gained or lost players." })));
  const tb2 = $("dgBuilds");
  headRow(tb2, ["Build", " Ships before", " Now", " Change"]);
  d.builds.forEach(([name, a, b2]) => tb2.append(el("tr", {}, el("td", { text: name }), numTd(a), numTd(b2), numTd(signed(b2 - a, 0), b2 > a ? "pos" : "neg"))));
  const tr = $("dgRooms");
  headRow(tr, ["Room", "Type", " Ships running it", " Copies per ship"]);
  d.rooms.forEach(([name, cat, sa, sb, ca, cb]) => tr.append(el("tr", {}, el("td", { text: name }), catCell(cat),
    numTd(`${pct(sa)} \u2192 ${pct(sb)}`, sb > sa ? "pos" : sb < sa ? "neg" : ""), numTd(`${fmt(ca, 2)} \u2192 ${fmt(cb, 2)}`))));
  const p = d.pair;
  $("dgReworkText").textContent = p ? `${p.changed} players changed their layout and ${p.same} kept it. Those who changed it moved a median ${rankMove(p.changed_move)} places, those who kept it ${rankMove(p.same_move)}. A rank move also depends on everyone else: read it as a hint, not as the effect of the change.` : "";
  const tw = $("dgReworks");
  headRow(tw, ["Player", " Rank", "What", " Changes", "First changes"]);
  const words = { hull: "New hull", rebuild: "Rebuilt", rework: "Reworked" };
  d.reworks.forEach((r) => tw.append(el("tr", {}, el("td", { text: r.name }), numTd(r.ranks[0] ? `#${r.ranks[0]} \u2192 #${r.ranks[1]}` : `#${r.ranks[1]}`),
    el("td", { text: words[r.kind] || r.kind }), numTd(r.changes), el("td", { class: "muted", text: r.top.join("; ") }))));
  if (!d.reworks.length) tw.append(el("tr", {}, el("td", { colspan: "5", class: "muted", text: "No big layout changes." })));
  return true;
}

// ---------------------------------------------------------------- Score vs rank
const symlog = (v) => Math.sign(v) * Math.log10(1 + Math.abs(v));
const pWords = (p) => (p < 0.001 ? "p < 0.001" : `p = ${fmt(p, 3)}`);
function scoreSection(d) {
  if (!d || !Array.isArray(d.points) || !d.points.length) return false;
  INS.score = d;
  const verdictOf = (x) => (x && x.verdict === "clear" ? "good" : "");
  $("srNote").replaceChildren(el("div", { class: "note" + (d.rank.verdict === "clear" ? "" : " warn") }, el("b", { text: d.rank.verdict === "clear" ? "There is a link. " : "No link. " }),
    document.createTextNode(d.note + ` The best-scoring tenth of the ships (${d.tenth}) has a median rank of ${fmt(d.best_tenth_rank, 0)}, the worst-scoring tenth ${fmt(d.worst_tenth_rank, 0)}.`)));
  const tile = (x, what) => tileEl(x ? signed(x.rho, 2) : "-", x ? `${what}: rho, ${pWords(x.p)} (${x.words || (x.verdict === "clear" ? "a link" : "no clear link")})` : what);
  $("srTiles").replaceChildren(tile(d.rank, `score vs rank, ${d.ships} ships`), tile(d.trophies, "score vs trophies"),
    tile(d.within_hull, d.within_hull ? `within hulls (${d.within_hull.hulls} hulls with ${d.min_hull_players}+ players, ${d.within_hull.ships} ships)` : "within hulls"),
    tile(d.per_room, "score per room vs rank"));
  [...$("srTiles").children].forEach((t, i) => { const x = [d.rank, d.trophies, d.within_hull, d.per_room][i]; if (verdictOf(x)) t.classList.add("good"); });
  const hulls = new Map();
  d.points.forEach((p) => hulls.set(p[4], (hulls.get(p[4]) || 0) + 1));
  const hname = (id) => { const s = Hulls.byId(id); return s ? s.name : `Hull ${id}`; };
  $("srHull").replaceChildren(el("option", { value: "", text: "None" }), ...[...hulls].sort((a, b) => b[1] - a[1]).map(([id, n]) => el("option", { value: String(id), text: `${hname(id)} (${n})` })));
  $("srX").onchange = $("srY").onchange = $("srHull").onchange = drawScore;
  const t = $("srTable");
  headRow(t, [" Rank", "Player", "Hull", " Trophies", " Rooms", " Score", " Per room"]);
  d.points.forEach(([rank, tr, sc, pr, id, name, rooms]) => t.append(el("tr", {}, numTd(rank), el("td", { text: name }), el("td", { text: hname(id) }), numTd(tr), numTd(rooms), numTd(fmt(sc, 0)), numTd(fmt(pr, 1)))));
  const tt = $("srTerms");
  headRow(tt, ["Part of the score", " rho with rank", " p", " q", " Median points", "Reading"]);
  d.terms.forEach((x) => tt.append(el("tr", {}, el("td", { text: x.term }), numTd(signed(x.rho, 2), x.q < 0.1 ? "hi" : ""), numTd(fmt(x.p, 3)), numTd(fmt(x.q, 3)), numTd(fmt(x.median, 0)),
    el("td", { class: "muted", text: x.q < 0.1 ? `better-ranked ships get ${x.rho > 0 ? "more" : "fewer"} points on it` : x.p < 0.05 ? "maybe (could be chance among this many parts)" : "no clear link" }))));
  drawScore();
  $("srChart")._redraw = drawScore;
  return true;
}
function drawScore() {
  const d = INS.score, box = $("srChart");
  box.replaceChildren();
  const xKey = $("srX").value, yKey = $("srY").value, mark = +$("srHull").value || null;
  const F = d.point_fields;
  const xi = F.indexOf(xKey), yi = F.indexOf(yKey);
  const pts = d.points.map((p) => ({ p, x: p[xi], y: p[yi], on: mark != null && p[4] === mark }));
  const W = Math.max(300, Math.min(900, box.clientWidth || 640)), phone = W < 520;
  const H = phone ? 260 : 320, ml = phone ? 48 : 60, mr = 14, mt = 24, mb = 36;
  const pw = W - ml - mr, ph = H - mt - mb;
  const xs = pts.map((q) => q.x), ys = pts.map((q) => symlog(q.y));
  let x0 = Math.min(...xs), x1 = Math.max(...xs);
  if (xKey === "rank") { x0 = 1; x1 = Math.max(100, x1); }
  const xp = (x1 - x0) * 0.03 || 1;
  x0 -= xp; x1 += xp;
  let y0 = Math.min(...ys), y1 = Math.max(...ys);
  const yp = (y1 - y0) * 0.06 || 1;
  y0 -= yp; y1 += yp;
  // rank 1 on the left; a higher score (fewer penalty points) up
  const X = (x) => ml + ((x - x0) / (x1 - x0)) * pw;
  const Y = (y) => mt + ph - ((symlog(y) - y0) / (y1 - y0)) * ph;
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`); svg.setAttribute("width", W); svg.setAttribute("height", H);
  svg.setAttribute("role", "img"); svg.setAttribute("tabindex", "0");
  svg.setAttribute("aria-label", `Engine ${yKey === "score" ? "score" : "score per room"} of ${pts.length} top ships against ${xKey}. Spearman rho ${fmt(d.rank.rho, 2)} with rank (${pWords(d.rank.p)}). Arrow keys read each ship.`);
  const add = (tag, attrs, text) => { const n = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v); if (text != null) n.textContent = text; svg.append(n); return n; };
  // y ticks: powers of ten (and their negatives) inside the range
  const ticks = [];
  [-100000, -10000, -1000, -100, -10, 0, 10, 100, 1000, 10000].forEach((v) => { const s = symlog(v); if (s >= y0 && s <= y1) ticks.push(v); });
  ticks.forEach((v) => {
    add("line", { x1: ml, x2: ml + pw, y1: Y(v), y2: Y(v), stroke: "#252e4d", "stroke-width": 1 });
    add("text", { x: ml - 6, y: Y(v) + 4, "text-anchor": "end", fill: "#9da8c8", "font-size": 11 }, Math.abs(v) >= 1000 ? `${v / 1000}k` : String(v));
  });
  const xt = xKey === "rank" ? [1, 25, 50, 75, 100] : (() => { const s = Math.ceil(Math.min(...xs) / 250) * 250, out = []; for (let v = s; v <= Math.max(...xs); v += phone ? 500 : 250) out.push(v); return out; })();
  xt.forEach((v) => add("text", { x: X(v), y: mt + ph + 16, "text-anchor": "middle", fill: "#9da8c8", "font-size": 11 }, String(v)));
  add("line", { x1: ml, x2: ml + pw, y1: mt + ph, y2: mt + ph, stroke: "#5a6aa0", "stroke-width": 1 });
  add("text", { x: ml + pw, y: H - 4, "text-anchor": "end", fill: "#9da8c8", "font-size": 11 }, xKey === "rank" ? "rank (1 = best) \u2192" : "trophies \u2192");
  add("text", { x: 4, y: 12, fill: "#9da8c8", "font-size": 11 }, "\u2191 better score");
  const order = pts.map((q, i) => i).sort((a, b) => pts[a].x - pts[b].x || pts[a].p[0] - pts[b].p[0]);
  const dots = pts.map((q) => add("circle", { cx: X(q.x), cy: Y(q.y), r: q.on ? 6 : 4.5, fill: q.on ? "#ffc857" : "#5cc8ff", "fill-opacity": mark != null && !q.on ? 0.45 : 0.9, stroke: "#131a2d", "stroke-width": 2 }));
  pts.forEach((q, i) => { if (q.on) svg.append(dots[i]); });          // marked hull on top
  const ring = add("circle", { cx: -20, cy: -20, r: 8, fill: "none", stroke: "#e9edf9", "stroke-width": 2, opacity: 0 });
  const hit = add("rect", { x: ml - 8, y: mt - 8, width: pw + 16, height: ph + 16, fill: "transparent" });
  box.append(svg);
  const tip = el("div", { class: "tip", hidden: "" });
  box.append(tip);
  let cur = -1;
  const hname = (id) => { const s = Hulls.byId(id); return s ? s.name : `Hull ${id}`; };
  const showAt = (i) => {
    cur = i;
    const q = pts[i], [rank, tr, sc, pr, id, name, rooms] = q.p;
    ring.setAttribute("cx", X(q.x)); ring.setAttribute("cy", Y(q.y)); ring.setAttribute("opacity", 1);
    tip.replaceChildren(el("div", { class: "tiph", text: `#${rank} ${name}` }), el("div", { class: "tipr" }, el("span", { text: hname(id) })),
      el("div", { class: "tipr" }, el("b", { text: fmt(sc, 0) }), el("span", { text: "engine score" })),
      el("div", { class: "tipr" }, el("b", { text: fmt(pr, 1) }), el("span", { text: `per room (${rooms} rooms)` })),
      el("div", { class: "tipr" }, el("b", { text: String(tr) }), el("span", { text: "trophies" })));
    tip.hidden = false;
    const scale = svg.getBoundingClientRect().width / W || 1, bw = box.clientWidth, tw = tip.offsetWidth;
    let left = X(q.x) * scale + 14;
    if (left + tw > bw) left = Math.max(0, X(q.x) * scale - tw - 14);
    tip.style.left = left + "px";
    tip.style.top = Math.max(0, Math.min(Y(q.y) * scale - 20, H * scale - tip.offsetHeight)) + "px";
  };
  const hide = () => { tip.hidden = true; ring.setAttribute("opacity", 0); };
  const nearest = (ev) => {
    const r = svg.getBoundingClientRect(), s = r.width / W;
    const x = (ev.clientX - r.left) / s, y = (ev.clientY - r.top) / s;
    let best = -1, bd = 1e9;
    pts.forEach((q, i) => { const dd = (X(q.x) - x) ** 2 + (Y(q.y) - y) ** 2; if (dd < bd) { bd = dd; best = i; } });
    return bd <= 24 * 24 ? best : -1;
  };
  hit.addEventListener("pointermove", (ev) => { const i = nearest(ev); if (i >= 0) showAt(i); else if (ev.pointerType === "mouse") hide(); });
  // on the svg (a tap can land on the svg, not the rect); a tap also gives the svg focus, so focus must not show #1 first
  let tapped = false;
  svg.addEventListener("pointerdown", (ev) => { tapped = true; const i = nearest(ev); if (i >= 0) showAt(i); else hide(); });
  hit.addEventListener("pointerleave", (ev) => { if (ev.pointerType === "mouse") hide(); });
  svg.style.touchAction = "pan-y";
  svg.addEventListener("focus", () => { if (tapped) { tapped = false; return; } showAt(cur < 0 ? order[0] : cur); });
  svg.addEventListener("blur", hide);
  svg.addEventListener("keydown", (ev) => {
    const k = order.indexOf(cur);
    const j = ev.key === "ArrowRight" ? Math.min(order.length - 1, k + 1) : ev.key === "ArrowLeft" ? Math.max(0, k - 1) : ev.key === "Home" ? 0 : ev.key === "End" ? order.length - 1 : null;
    if (j == null) return;
    ev.preventDefault();
    showAt(order[j]);
  });
  if (mark != null) box.append(el("div", { class: "legend" }, el("span", {}, swatch("#ffc857"), document.createTextNode(hname(mark))), el("span", {}, swatch("#5cc8ff"), document.createTextNode("Other hulls"))));
}

// ---------------------------------------------------------------- tab loaders
const insightsFail = (msgId, file) => { $(msgId).replaceChildren(el("div", { class: "note warn", text: `${file} is not in this copy of the site yet: run tools/insights_top.py.` })); };
Object.assign(tabLoaders, {
  async planner() {
    $("plMsg").textContent = "Loading the room lists...";
    const d = await loadJson("data/top_planner.json");
    $("plMsg").textContent = "";
    if (!plannerSection(d)) {
      insightsFail("plMsg", "data/top_planner.json");
      ["secPlanVariants", "secPlanPlayers"].forEach((id) => { $(id).hidden = true; });
    }
    return true;
  },
  async digest() {
    $("dgMsg").textContent = "Loading the summary...";
    const d = await loadJson("data/top_digest.json");
    $("dgMsg").textContent = "";
    if (!digestSection(d)) {
      insightsFail("dgMsg", "data/top_digest.json");
      ["secDigestPlayers", "secDigestMeta", "secDigestReworks"].forEach((id) => { $(id).hidden = true; });
    }
    return true;
  },
  async scorerank() {
    $("srMsg").textContent = "Loading the scores...";
    const d = await loadJson("data/top_score_rank.json");
    $("srMsg").textContent = "";
    if (!scoreSection(d)) {
      insightsFail("srMsg", "data/top_score_rank.json");
      $("secScoreTerms").hidden = true;
    }
    return true;
  },
});
