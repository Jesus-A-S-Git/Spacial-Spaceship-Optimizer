"use strict";
// Top 100 page, four tabs that load their own data when first opened (js/analyze.js tabLoaders, loadJson):
//   Layout types    data/top_types.json types       the top layouts in a few groups, named, with members and pictures
//   Room pairs      data/top_types.json neighbours  room types side by side against chance, with an example per cell
//   Player changes  data/top_changes.json           what each player changed between two refreshes, and the rank move
//   Closest ship    data/top_types.json ships       the five top layouts most like a pasted one (js/layouttypes.js)
// Both files come from tools/layout_types_top.py. Uses the helpers of js/analyze.js and js/analyzeguides.js.

const TYPE_MAPS = [["priority", "Reactors and shields", "#d94b4b"], ["combat", "Combat rooms", "#3d6fd1"], ["noncombat", "Non-combat rooms", "#9b4f7f"], ["armor", "Armor", "#e6b93c"]];
const catLabel = (c) => catOf(c).label;
const layoutOf = (rank) => Top100.layouts.find((l) => l.rank === rank);
const fmtFeat = (v, kind) => (v == null ? "-" : kind === "%" || kind === "p" ? pct(v) : fmt(v, 1));
// a type's value against the top-100 average, in words
const traitText = (k, label, kind, v, avg) => (/_x$/.test(k) ? `centre ${pct(v)} of the way across, against ${pct(avg)} for the top 100`
  : /_y$/.test(k) ? `centre ${pct(v)} of the way down, against ${pct(avg)} for the top 100` : `${label.toLowerCase()}: ${fmtFeat(v, kind)} against ${fmtFeat(avg, kind)} for the top 100`);
const rankMove = (m) => (m > 0 ? "\u25b2 " + m : m < 0 ? "\u25bc " + -m : "=");
const moveClass = (m) => (m > 0 ? "num pos" : m < 0 ? "num neg" : "num");
const STRUCT_LEGEND = () => [el("span", {}, swatch("#e6b93c"), document.createTextNode("Armor")), el("span", {}, swatch("#38c6d9"), document.createTextNode("Lift")),
  el("span", {}, swatch("#f5f5f5"), document.createTextNode("Vent"))];
function roomLegend(box, ...plists) {
  const cnt = {};
  plists.forEach((p) => p.rooms.forEach((r) => { cnt[r[4]] = (cnt[r[4]] || 0) + 1; }));
  box.replaceChildren(...ROOM_CATEGORIES.filter((c) => cnt[c.id]).map((c) => el("span", {}, swatch(c.color), document.createTextNode(c.label))), ...STRUCT_LEGEND());
}
// a top layout's picture in a figure; opt goes to drawShip (hi: rooms to outline)
function shipFigure(l, opt, caption) {
  const fig = el("figure", { class: "tyfig" });
  const box = el("div", { class: "layoutbox" });
  box.innerHTML = drawShip(l, null, opt).svg;
  fig.append(box, el("figcaption", { class: "muted", text: caption || `#${l.rank} ${l.name} - ${l.ship_name}` }));
  return fig;
}
const galleryLink = (rank, text) => {
  const a = el("a", { href: "#secGallery", text });
  a.addEventListener("click", () => { $("galPick").value = String(rank); $("galPick").dispatchEvent(new Event("change")); });
  return a;
};

// ---------------------------------------------------------------- Layout types
// one GX x GY share map (values in 1/1000 of the cell's hull tiles) in one colour
function shareMap(values, gx, gy, color, label) {
  const C = 16, w = gx * C, h = gy * C;
  const cells = values.map((v, i) => {
    const x = (i % gx) * C, y = Math.floor(i / gx) * C;
    return `<rect x="${x + 1}" y="${y + 1}" width="${C - 2}" height="${C - 2}" fill="${v ? mix("#0d1222", color, 0.12 + 0.88 * Math.min(1, v / 700)) : "#0d1222"}"><title>${esc(label)}: ${Math.round(v / 10)}% of this part of the hull</title></rect>`;
  }).join("");
  return `<svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="${esc(label)}, where it sits on the hull (left to right, top to bottom)">` +
    `<rect width="${w}" height="${h}" fill="none" stroke="#5a6aa0"/>${cells}</svg>`;
}
function typesSection(doc) {
  const T = doc.types, F = doc.features;
  if (!T || !T.groups || !T.groups.length) return false;
  const n = Object.keys(doc.ships).length;
  $("tyMsg").textContent = `${plural(n, "top layout")} (data from ${(doc.data_updated || "").slice(0, 10)}) in ${plural(T.groups.length, "group")}, largest first.`;
  $("tyTake").replaceChildren(el("ul", {},
    el("li", { text: `The groups come from ${F.length} layout measures (below), each scaled by how much it varies over the top 100. ${T.groups.length} groups split them best (silhouette ${fmt(T.silhouette, 2)} on a scale where 0 = no groups at all and 1 = clean groups).` }),
    el("li", { text: T.silhouette < 0.25 ? "The groups overlap a lot: top layouts are variations on one theme more than separate styles. Read each name as a tendency, not a rule." : "The groups are fairly distinct." }),
    el("li", {}, document.createTextNode("Which group is your layout in? Paste it on the "), el("a", { href: "#closest", text: "Closest ship" }), document.createTextNode(" tab."))));
  const [gx, gy] = doc.grid;
  const cards = T.groups.map((g) => {
    const traits = el("ul", { class: "tytraits" }, ...g.traits.map(([k, z, phrase]) => {
      const i = F.findIndex((f) => f[0] === k);
      const [, label, kind] = F[i];
      return el("li", {}, el("b", { text: phrase[0].toUpperCase() + phrase.slice(1) }),
        el("span", { class: "muted", text: " - " + traitText(k, label, kind, g.centre[i], doc.mean[i]) }));
    }));
    const pick = el("select", { "aria-label": `Member of ${g.name} to show` }, ...g.members.map((r) => {
      const l = layoutOf(r);
      return el("option", { value: String(r), text: l ? `#${r} ${l.name}${r === g.typical ? " (most typical)" : ""}` : "#" + r });
    }));
    pick.value = String(g.typical);
    const pic = el("div", { class: "typic" });
    const showPick = () => {
      const l = layoutOf(+pick.value);
      pic.replaceChildren(...(l ? [shipFigure(l, null, `#${l.rank} ${l.name} - ${l.ship_name}${l.rank === g.typical ? ": the member closest to the group's centre" : ""}`)] : []));
    };
    pick.onchange = showPick;
    showPick();
    const maps = el("div", { class: "tymaps" }, ...TYPE_MAPS.filter(([k]) => g.maps[k]).map(([k, label, color]) => {
      const f = el("figure", {});
      f.innerHTML = shareMap(g.maps[k], gx, gy, color, `${label} in ${g.name}`);
      f.append(el("figcaption", { class: "muted", text: label }));
      return f;
    }));
    const members = el("details", { class: "tymembers" }, el("summary", { text: `All ${plural(g.ships, "member")}` }),
      el("p", { class: "inpage" }, ...g.members.map((r) => {
        const l = layoutOf(r);
        const a = el("a", { href: "#", text: l ? `#${r} ${l.name}` : "#" + r });
        a.addEventListener("click", (e) => { e.preventDefault(); pick.value = String(r); showPick(); pic.scrollIntoView({ block: "nearest" }); });
        return a;
      })));
    const top = Object.entries(g.rooms).slice(0, 6).map(([c, v]) => `${fmt(v, 1)} ${catLabel(c)}`).join(", ");
    return el("article", { class: "tycard", id: "type" + g.id },
      el("h3", { text: g.name }),
      el("p", { class: "muted", text: `${plural(g.ships, "ship")} (${pct(g.ships / n)}) - best rank #${g.best_rank}, median rank ${fmt(g.median_rank, 1)}, ${g.top10} in the top 10. Hulls: ${g.hulls.map(([h, k]) => `${h} (${k})`).join(", ")}.` }),
      traits, el("div", { class: "toolbar" }, el("label", { class: "muted", text: "Show" }), pick), pic,
      el("p", { class: "muted tysmall", text: `Where rooms sit (all members, darker = less of that part of the hull). Rooms per ship: ${top}.` }), maps, members);
  });
  $("tyCards").replaceChildren(...cards);
  // rank strips and table
  const strips = $("tyStrips");
  strips.replaceChildren(...T.groups.map((g) => {
    const X = (r) => ((r - 1) / 99) * 100;
    const track = el("div", { class: "tytrack", role: "img", "aria-label": `${g.name}: ranks ${g.members.join(", ")}; median ${g.median_rank}` },
      ...g.members.map((r) => el("i", { class: "tydot", style: `left:${X(r)}%`, title: `#${r}` })),
      el("b", { class: "tymed", style: `left:${X(g.median_rank)}%`, title: `median rank ${g.median_rank}` }));
    return el("div", { class: "tystrip" }, el("a", { href: "#type" + g.id, class: "tyname", text: g.name }), track);
  }), el("div", { class: "tystrip axis muted" }, el("span"), el("div", { class: "tyaxis" }, el("span", { text: "rank 1" }), el("span", { text: "50" }), el("span", { text: "100" }))));
  const t = $("tyRankTable");
  t.replaceChildren(el("tr", {}, ...["Layout type", "Ships", "Best rank", "Median rank", "Top 10", "Top 25", "Trophies (median, range)"].map((h, i) => el("th", { class: i ? "num" : "", text: h }))));
  T.groups.forEach((g) => t.append(el("tr", {}, el("td", { text: g.name }), el("td", { class: "num", text: g.ships }), el("td", { class: "num", text: "#" + g.best_rank }),
    el("td", { class: "num", text: fmt(g.median_rank, 1) }), el("td", { class: "num", text: g.top10 }), el("td", { class: "num", text: g.top25 }),
    el("td", { class: "num", text: g.trophies ? `${fmt(g.trophies[1], 0)} (${g.trophies[0]}-${g.trophies[2]})` : "-" }))));
  t.append(el("tr", { class: "muted" }, el("td", { text: "All top ships" }), el("td", { class: "num", text: n }), el("td", { class: "num", text: "#1" }),
    el("td", { class: "num", text: fmt(T.overall.median_rank, 1) }), el("td", { class: "num", text: "10" }), el("td", { class: "num", text: "25" }),
    el("td", { class: "num", text: fmt(T.overall.median_trophies, 0) })));
  const p = T.rank_spread_p;
  $("tyRankNote").textContent = `The groups' median ranks lie up to ${fmt(T.rank_spread, 1)} ranks apart. Splitting the top 100 at random into groups of the same sizes spreads them that far or more ${pct(p)} of the time, ` +
    (p < 0.05 ? "so the layout type does go with rank here." : "so this is within chance: the layout type says little about rank. Top players do well with each of these layouts.");
  // measures table
  const mt = $("tyMeasures");
  const cs = getComputedStyle(document.documentElement);
  const POS = cs.getPropertyValue("--pos").trim(), NEG = cs.getPropertyValue("--neg").trim(), MID = cs.getPropertyValue("--mid").trim();
  mt.replaceChildren(el("tr", {}, el("th", { text: "Measure" }), el("th", { class: "num", text: "Top 100" }), ...T.groups.map((g) => el("th", { class: "num tyhead", text: g.name }))));
  F.forEach(([k, label, kind], i) => mt.append(el("tr", {}, el("td", { text: label }), el("td", { class: "num", text: fmtFeat(doc.mean[i], kind) }),
    ...T.groups.map((g) => {
      const z = g.z[i], strong = Math.abs(z) >= 0.5;
      const bg = strong ? mix(MID, z > 0 ? POS : NEG, Math.min(1, Math.abs(z) / 1.5)) : "";
      return el("td", { class: "num", style: bg ? `background:${bg};color:${inkFor(bg)}` : "", title: `${g.name}: ${signed(z, 2)} spreads from the top-100 average`, text: fmtFeat(g.centre[i], kind) });
    }))));
  return true;
}

// ---------------------------------------------------------------- Room pairs
let pairState = null;
function pairsSection(doc) {
  const N = doc.neighbours;
  if (!N || !N.pairs || !N.pairs.length) return false;
  const cs = getComputedStyle(document.documentElement);
  const POS = cs.getPropertyValue("--pos").trim(), NEG = cs.getPropertyValue("--neg").trim(), MID = cs.getPropertyValue("--mid").trim();
  const cell = {};
  N.pairs.forEach((p) => { cell[p.a + "|" + p.b] = p; cell[p.b + "|" + p.a] = p; });
  const cats = N.cats.filter((c) => N.rooms[c] >= 3);
  const nShips = Object.keys(doc.ships).length;
  pairState = { N, cell, nShips };
  $("paMsg").textContent = `${N.pairs_total} touching room pairs in ${plural(nShips, "top ship")}, against ${N.perms} shuffles of the same ships (room types with 3 or more rooms).`;
  const t = $("paTable");
  t.replaceChildren(el("tr", {}, el("th"), ...cats.map((c) => el("th", { class: "colh", text: catLabel(c) }))));
  cats.forEach((a) => {
    const tr = el("tr", {}, el("th", { class: "rowh", text: catLabel(a) }));
    cats.forEach((b) => {
      const p = cell[a + "|" + b];
      if (!p) { tr.append(el("td", { class: "na" })); return; }
      const clear = p.hi < 0.05 || p.lo < 0.05;
      const bg = mix(MID, p.log2 >= 0 ? POS : NEG, Math.min(1, Math.abs(p.log2) / 1.5));
      const td = el("td", { tabindex: "0", class: "pacell" + (clear ? "" : " faint"), style: `background:${bg};color:${inkFor(bg)}`,
        "aria-label": pairText(p, a, b), text: p.e > 0 ? fmt(p.o / p.e, 1) : p.o ? "new" : "0" });
      td.addEventListener("mouseenter", () => showPairTip(td, p, a, b));
      td.addEventListener("focus", () => showPairTip(td, p, a, b));
      td.addEventListener("mouseleave", hidePairTip);
      td.addEventListener("blur", hidePairTip);
      td.addEventListener("click", () => showPairExample(p, a, b));
      td.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); showPairExample(p, a, b); } });
      tr.append(td);
    });
    t.append(tr);
  });
  window.addEventListener("scroll", hidePairTip, { passive: true });
  const big = N.pairs.filter((p) => p.o + p.e >= 10 && cats.includes(p.a) && cats.includes(p.b));
  const row = (p) => ({ label: `${catLabel(p.a)} + ${catLabel(p.b)}`, v: p.log2, text: `${fmt(p.o / Math.max(p.e, 0.1), 1)}x (${p.o} vs ${fmt(p.e, 0)})`, title: pairText(p, p.a, p.b) });
  dbarRows($("paTogether"), big.filter((p) => p.hi < 0.05 && p.log2 > 0).sort((x, y) => y.log2 - x.log2).slice(0, 8).map(row), 1.5, "No clear pairs.");
  dbarRows($("paApart"), big.filter((p) => p.lo < 0.05 && p.log2 < 0).sort((x, y) => x.log2 - y.log2).slice(0, 8).map(row), 1.5, "No clear pairs.");
  const first = big.filter((p) => p.hi < 0.05).sort((x, y) => y.log2 - x.log2)[0];
  if (first) showPairExample(first, first.a, first.b);
  return true;
}
// "x,y" of the rooms (Top100.parse rows) of type a touching one of type b, and the other way round
function pairRooms(rooms, a, b) {
  const occ = new Map();
  rooms.forEach((r, i) => { for (let y = r[1]; y < r[1] + r[3]; y++) for (let x = r[0]; x < r[0] + r[2]; x++) occ.set(x + "," + y, i); });
  const out = new Set();
  rooms.forEach((r, i) => {
    if (r[4] !== a && r[4] !== b) return;
    const want = r[4] === a ? b : a;
    const ring = [];
    for (let x = r[0]; x < r[0] + r[2]; x++) ring.push([x, r[1] - 1], [x, r[1] + r[3]]);
    for (let y = r[1]; y < r[1] + r[3]; y++) ring.push([r[0] - 1, y], [r[0] + r[2], y]);
    ring.forEach(([x, y]) => {
      const j = occ.get(x + "," + y);
      if (j != null && j !== i && rooms[j][4] === want) { out.add(r[0] + "," + r[1]); out.add(rooms[j][0] + "," + rooms[j][1]); }
    });
  });
  return out;
}
function pairText(p, a, b) {
  const ratio = p.e > 0 ? `${fmt(p.o / p.e, 2)} times chance` : "chance gives none";
  const sure = p.hi < 0.05 ? `the shuffles reached this count only ${pct(p.hi)} of the time: a clear pattern` : p.lo < 0.05 ? `the shuffles went this low only ${pct(p.lo)} of the time: kept apart on purpose` : "within what shuffling often gives";
  return `${catLabel(a)} next to ${catLabel(b)}: ${p.o} touching pairs in ${plural(p.ships, "ship")}; chance ${fmt(p.e, 1)} (give or take ${fmt(p.sd, 1)}), ${ratio}; ${sure}.` +
    (p.ex ? ` Example: #${p.ex[0]} (${plural(p.ex[1], "pair")}).` : "");
}
function showPairTip(td, p, a, b) {
  const tip = $("paTip");
  const l = p.ex ? layoutOf(p.ex[0]) : null;
  tip.replaceChildren(el("div", { class: "tiph", text: `${catLabel(a)} + ${catLabel(b)}` }),
    el("div", { text: `${p.o} pairs in ${plural(p.ships, "ship")} of ${pairState.nShips}` }),
    el("div", { text: `Chance: ${fmt(p.e, 1)} \u00b1 ${fmt(p.sd, 1)}` + (p.e > 0 ? ` - ${fmt(p.o / p.e, 2)}x` : "") }),
    el("div", { class: "muted", text: p.hi < 0.05 ? `Clearly together (shuffles: ${pct(p.hi)})` : p.lo < 0.05 ? `Clearly apart (shuffles: ${pct(p.lo)})` : "Not a clear pattern" }),
    ...(l ? [el("div", { class: "muted", text: `Example: #${l.rank} ${l.name} (${plural(p.ex[1], "pair")}) - click` })] : []));
  tip.hidden = false;
  const r = td.getBoundingClientRect();
  const w = 240;
  tip.style.left = Math.max(4, Math.min(window.innerWidth - w - 4, r.left + r.width / 2 - w / 2)) + "px";
  const below = r.bottom + 8, h = tip.offsetHeight || 110;
  tip.style.top = (below + h > window.innerHeight ? r.top - h - 8 : below) + "px";
}
function hidePairTip() { const t = $("paTip"); if (t) t.hidden = true; }
function showPairExample(p, a, b) {
  const box = $("paDetail");
  box.replaceChildren(el("h3", { text: `${catLabel(a)} + ${catLabel(b)}` }), el("p", { class: "muted", text: pairText(p, a, b) }));
  const l = p.ex ? layoutOf(p.ex[0]) : null;
  if (!l) { box.append(el("p", { class: "muted", text: "No top ship has this pair." })); return; }
  const inPair = pairRooms(Top100.parse(l).rooms, a, b);
  const hit = (r) => inPair.has(r.slice(0, 2).join(","));
  const fig = shipFigure(l, { hi: hit }, `#${l.rank} ${l.name} - ${l.ship_name}: ${plural(p.ex[1], `${catLabel(a)} + ${catLabel(b)} pair`)}; the rooms in them are outlined in white`);
  fig.classList.add("pafig");
  box.append(fig, el("p", {}, galleryLink(l.rank, "Open this layout in Ships & layouts")));
}

// ---------------------------------------------------------------- Player changes
const COPY_KINDS = [["rooms", "Rooms added, removed or replaced"], ["moved", "Rooms moved"], ["struct", "Armor, lifts and vents"], ["hull", "Hull changes"], ["", "All changes"]];
const CHANGE_KINDS = { small: "Small change (1-3 things)", rework: "Rework", rebuild: "Rebuild (a third of the rooms or more)", hull: "New hull" };
const labelKind = (label) => (/^(Added|Removed|Replaced) /.test(label) ? "rooms" : label === "Changed hull" ? "hull"
  : /armor|lift|vent/i.test(label) ? "struct" : /^Moved /.test(label) ? "moved" : "rooms");
let changeState = null;
function changesSection(doc) {
  if (!doc || !doc.pairs || !doc.pairs.length) return false;
  changeState = { doc, open: null };
  const sel = $("chPair");
  sel.replaceChildren(...doc.pairs.map((p, i) => el("option", { value: String(i), text: `${dateLabel(p.from)} to ${dateLabel(p.to)}` })));
  sel.value = String(doc.pairs.length - 1);
  const ks = $("chKind");
  ks.replaceChildren(el("option", { value: "", text: "Every player who changed something" }), ...Object.entries(CHANGE_KINDS).map(([k, v]) => el("option", { value: k, text: v })),
    el("option", { value: "same", text: "Players who kept their layout" }));
  sel.onchange = () => { changeState.open = null; renderChanges(); };
  ks.onchange = renderChanges;
  const cs = $("chCopyKind");
  cs.replaceChildren(...COPY_KINDS.map(([k, v]) => el("option", { value: k, text: v })));
  cs.onchange = renderCopied;
  $("chMsg").textContent = `${plural(doc.snapshots.length, "data refresh", "data refreshes")} (${doc.snapshots.map(shortDate).join(", ")}): players are matched by name.`;
  renderChanges();
  renderCopied();
  return true;
}
function renderChanges() {
  const { doc } = changeState;
  const pi = +$("chPair").value, P = doc.pairs[pi], kind = $("chKind").value;
  const nBoth = P.players.length + P.same.length;
  $("chTiles").replaceChildren(tileEl(nBoth, "players in the top 100 both times"), tileEl(P.players.length, "changed their layout"),
    tileEl(P.same.length, "kept it the same"), tileEl(P.entered, "new to the top 100"));
  const share = (a, b) => (b ? ` (${a} of ${b} went up)` : "");
  $("chText").textContent = `Median rank move: ${P.changed_move == null ? "-" : signed(P.changed_move, 1)} for players who changed their layout${share(P.changed_up, P.players.length)}, ` +
    `${P.same_move == null ? "-" : signed(P.same_move, 1)} for players who kept it${share(P.same_up, P.same.length)}. Up = a better rank.`;
  const t = $("chTable");
  t.replaceChildren(el("tr", {}, el("th", { text: "Player" }), el("th", { class: "num", text: "Rank" }), el("th", { class: "num", text: "Move" }),
    el("th", { class: "hidem", text: "Change" }), el("th", { text: "What changed" })));
  if (kind === "same") {
    P.same.forEach(([n, r0, r1]) => t.append(el("tr", {}, el("td", { text: n }), el("td", { class: "num", text: `#${r0} \u2192 #${r1}` }),
      el("td", { class: moveClass(r0 - r1), text: rankMove(r0 - r1) }), el("td", { class: "hidem muted", text: "-" }), el("td", { class: "muted", text: "Same layout" }))));
    if (!P.same.length) t.append(el("tr", {}, el("td", { colspan: "5", class: "muted", text: "Every player changed something." })));
    $("chDetail").replaceChildren();
    return;
  }
  const rows = P.players.filter((p) => !kind || p.kind === kind);
  rows.forEach((p) => {
    const m = p.r[0] - p.r[1];
    const order = { rooms: 0, hull: 0, struct: 1, moved: 2 };
    const labels = p.ch.map((c) => c[0]).sort((x, y) => order[labelKind(x)] - order[labelKind(y)]);
    const what = labels.slice(0, 3).join("; ") + (labels.length > 3 ? `; +${labels.length - 3} more` : "");
    const btn = el("button", { type: "button", class: "linkbtn", text: p.n, "aria-expanded": changeState.open === p.n ? "true" : "false" });
    btn.onclick = () => {
      changeState.open = p.n;
      renderChangeDetail(P, p, pi === doc.pairs.length - 1);
      t.querySelectorAll("tr").forEach((tr) => tr.classList.toggle("sel", tr.contains(btn)));
      t.querySelectorAll("button.linkbtn").forEach((b) => b.setAttribute("aria-expanded", b === btn ? "true" : "false"));
      $("chDetail").scrollIntoView({ block: "start" });
    };
    t.append(el("tr", { class: changeState.open === p.n ? "sel" : "" }, el("td", {}, btn), el("td", { class: "num", text: `#${p.r[0]} \u2192 #${p.r[1]}` }),
      el("td", { class: moveClass(m), text: rankMove(m) }), el("td", { class: "hidem", text: CHANGE_KINDS[p.kind] ? CHANGE_KINDS[p.kind].split(" (")[0] : p.kind }),
      el("td", { class: "tysmall", text: what })));
  });
  if (!rows.length) t.append(el("tr", {}, el("td", { colspan: "5", class: "muted", text: "No player with this kind of change." })));
  const open = rows.find((p) => p.n === changeState.open) || rows.find((p) => p.d && p.kind !== "rebuild" && p.ch.length >= 2) || rows[0];
  if (open) renderChangeDetail(P, open, pi === doc.pairs.length - 1);
  else $("chDetail").replaceChildren();
}
function renderChangeDetail(P, p, latest) {
  const box = $("chDetail");
  const m = p.r[0] - p.r[1];
  box.replaceChildren(el("h3", { text: `${p.n}: ${dateLabel(P.from)} to ${dateLabel(P.to)}` }),
    el("p", { class: "muted", text: `Rank #${p.r[0]} to #${p.r[1]} (${m > 0 ? "up " + m : m < 0 ? "down " + -m : "no move"})` +
      (p.t[0] != null && p.t[1] != null ? `, trophies ${p.t[0]} to ${p.t[1]}` : "") + `. ${CHANGE_KINDS[p.kind] || ""}.` }),
    el("ul", { class: "chlist" }, ...p.ch.map(([label, detail]) => el("li", {}, el("b", { text: label }), el("span", { class: "muted", text: " - " + detail })))));
  const now = Top100.layouts.find((l) => l.name === p.n);
  if (latest && p.d && now) {
    const before = { ...now, rooms: LayoutTypes.undoDiff(now.rooms, p.d) };
    const key = (r) => r.slice(0, 4).join(",");
    const added = new Set(p.d.add.map(key)), removed = new Set(p.d.rm.map(key));
    box.append(el("p", { class: "muted", text: "White outline: rooms that are new or moved (after) and rooms that were taken out or moved away (before)." }),
      el("div", { class: "grid2col" },
        shipFigure(before, { hi: (r) => removed.has(r.slice(0, 4).join(",")), title: `${p.n} before` }, `Before (${dateLabel(P.from)}): #${p.r[0]}`),
        shipFigure(now, { hi: (r) => added.has(r.slice(0, 4).join(",")), title: `${p.n} after` }, `After (${dateLabel(P.to)}): #${p.r[1]}`)));
  } else if (now) {
    box.append(el("p", { class: "muted" }, document.createTextNode("Pictures are kept for the latest refresh only. "), galleryLink(now.rank, "See the current layout")));
  }
}
function renderCopied() {
  const { doc } = changeState;
  const k = $("chCopyKind").value;
  const rows = doc.copied.filter((c) => !k || labelKind(c.label) === k).slice(0, 40);
  const t = $("chCopied");
  t.replaceChildren(el("tr", {}, el("th", { text: "Change" }), el("th", { class: "num", text: "Players" }), el("th", { class: "num", text: "Went up" }),
    el("th", { class: "num", text: "Went down" }), el("th", { class: "num", text: "Median move" }), el("th", { class: "hidem", text: "Who (biggest rise first)" })));
  rows.forEach((c) => t.append(el("tr", {}, el("td", { text: c.label }), el("td", { class: "num", text: c.players }), el("td", { class: "num", text: c.up }),
    el("td", { class: "num", text: c.down }), el("td", { class: moveClass(c.median_move), text: rankMove(c.median_move) }),
    el("td", { class: "hidem tysmall", text: c.who.slice(0, 5).map(([pi, n, m]) => `${n} ${rankMove(m)} (${shortDate(doc.pairs[pi].to)})`).join(", ") }))));
  if (!rows.length) t.append(el("tr", {}, el("td", { colspan: "6", class: "muted", text: "No change of this kind was made by two or more players." })));
}

// ---------------------------------------------------------------- Closest ship
let closestState = null;
function closestSection(doc) {
  if (!doc || !doc.ships) return false;
  const lays = Top100.layouts;
  closestState = { doc, exclude: null, mine: null, matches: null, pick: 0, typical: typicalLikeness(doc) };
  const ex = $("clExample");
  ex.replaceChildren(el("option", { value: "", text: "Choose a top-100 ship..." }), ...lays.slice().sort((x, y) => x.rank - y.rank)
    .map((l) => el("option", { value: String(l.rank), text: `#${l.rank} ${l.name} - ${l.ship_name}` })));
  $("clHullList").replaceChildren(...(Hulls.search ? Hulls.search("") : []).map((s) => el("option", { value: s.name })));
  ex.onchange = () => {
    const l = layoutOf(+ex.value);
    if (!l) return;
    $("clText").value = LayoutIO.coordsText(topAsLayout(l));
    const h = Hulls.byId(l.ship_id);
    $("clHull").value = h ? h.name : "";
    closestState.exclude = l.rank;
    closestState.hullId = l.ship_id;
    findClosest();
  };
  $("clText").addEventListener("input", () => { closestState.exclude = null; ex.value = ""; });
  $("clHull").addEventListener("input", () => { closestState.hullId = null; });
  $("clGo").onclick = findClosest;
  $("clSame").onchange = () => { if ($("clText").value.trim()) findClosest(); };
  return true;
}
// median likeness of two top ships picked at random (what "alike" means here)
function typicalLikeness(doc) {
  const s = Object.values(doc.ships), v = [];
  for (let i = 0; i < s.length; i++) for (let j = i + 1; j < s.length; j++) v.push(LayoutTypes.similarity(s[i], s[j], doc).score);
  v.sort((a, b) => a - b);
  return v.length ? v[Math.floor(v.length / 2)] : null;
}
// pasted text -> {L (ShipMeasures layout), p (drawShip layout), hull, warn} or {error}; the same reading as Compare your ship
async function readPasted(text, hullName, hullId) {
  const P = LayoutIO.parse(text);
  const warn = [];
  if (P.rooms.some((r) => !catFromLabel(r.cat || r.catLabel) || r.w == null) && typeof GameRooms !== "undefined") await GameRooms.load();
  const rooms = [], guessed = [];
  P.rooms.forEach((r) => {
    const g = typeof GameRooms !== "undefined" ? GameRooms.find(r.label) : null;
    let cat = catFromLabel(r.cat) || catFromLabel(r.catLabel) || (g && g.cat);
    if (!cat) { cat = "combat"; guessed.push(r.name); }
    const w = r.w != null ? r.w : g && g.w, h = r.h != null ? r.h : g && g.h;
    if (!w || !h) { warn.push(`"${r.name}" has no size and is not a game room: left out.`); return; }
    rooms.push({ x: r.x, y: r.y, w, h, cat, name: r.label || r.name, short: (g && g.short) || "" });
  });
  P.bonus.forEach((b) => rooms.push({ x: b.x, y: b.y, w: b.w, h: b.h, cat: "noncombat", name: "Bonus room", short: "BON" }));
  if (guessed.length) warn.push(`Room type not known, counted as Other combat: ${guessed.slice(0, 6).join(", ")}${guessed.length > 6 ? ", ..." : ""}.`);
  if (P.skipped.length) warn.push(`${plural(P.skipped.length, "line")} not read.`);
  if (!rooms.length) return { error: "No rooms found in the text. It should look like the optimizer's Copy coordinates: one room per line, \"Name [Type] (3x2) -> x, y\"." };
  const L = { rooms, armor: P.armor, lifts: P.lifts, vents: P.vents };
  const ships = Hulls.search ? Hulls.search("") : [];
  // (several hulls can share a name: the example's own hull first)
  let hull = (hullId != null && ships.find((s) => s.id === hullId && normName(s.name) === normName(hullName))) || ships.find((s) => normName(s.name) === normName(hullName));
  let guessNote = "";
  if (!hull && hullName.trim()) warn.push(`No hull named "${hullName.trim()}": guessed one from the layout instead.`);
  if (!hull) {
    const fits = guessHulls(L);
    if (!fits.length) return { error: "No hull in the ship list fits every tile of this layout: type its hull's name.", warn };
    hull = fits[0].s;
    guessNote = ` Hull guessed from the layout (it fills ${pct(fits[0].fill)} of it).`;
  }
  const p = { rooms: rooms.map((r) => [r.x, r.y, r.w, r.h, r.cat, r.short || r.name.split(/\s+/).map((w) => w[0]).join("").slice(0, 3).toUpperCase(), r.name]),
    armor: P.armor, lifts: P.lifts, vents: P.vents };
  return { L, p, hull, warn, guessNote };
}
async function findClosest() {
  const st = closestState, msg = $("clMsg");
  const note = (cls, lines) => msg.replaceChildren(...(lines.length ? [el("div", { class: "note " + cls }, ...lines.map((t) => el("div", { text: t })))] : []));
  const text = $("clText").value;
  if (!text.trim()) { note("warn", ["Paste a layout first (the optimizer's Copy coordinates text), or choose a top-100 ship above."]); $("clOut").hidden = true; return; }
  const R = await readPasted(text, $("clHull").value, st.hullId);
  if (R.error) { note("bad", (R.warn || []).concat([R.error])); $("clOut").hidden = true; return; }
  $("clHull").value = R.hull.name;
  const mine = LayoutTypes.features(R.L, R.hull.rows, st.doc);
  if (mine.extra.length) R.warn.push(`Room types no top ship runs are left out of the room mix: ${mine.extra.map(catLabel).join(", ")}.`);
  note("warn", st.exclude != null ? [] : R.warn);
  const only = $("clSame").checked ? new Set(Top100.layouts.filter((l) => l.ship_id === R.hull.id).map((l) => l.rank)) : null;
  if (only && only.size - (only.has(st.exclude) ? 1 : 0) <= 0) {
    note("warn", (st.exclude != null ? [] : R.warn).concat([`No other top-100 player flies the ${R.hull.name}: showing every hull.`]));
  }
  const useOnly = only && only.size - (only.has(st.exclude) ? 1 : 0) > 0 ? only : null;
  st.mine = { f: mine, R };
  st.matches = LayoutTypes.closest(mine, st.doc, { exclude: st.exclude, only: useOnly, n: 5 });
  st.pick = 0;
  const type = LayoutTypes.nearestType(mine.f, st.doc);
  const self = st.exclude != null ? layoutOf(st.exclude) : null;
  $("clInfo").replaceChildren(document.createTextNode(`${self ? `#${self.rank} ${self.name}'s` : "Your"} ${R.hull.name} layout: ${plural(R.L.rooms.length, "room")}, ${plural(R.L.armor.length, "armor tile")}.${R.guessNote || ""}` +
    (self ? " (Itself is left out of the list.)" : "") + " "),
  ...(type ? [document.createTextNode("Its layout type: "), el("a", { href: "#type" + type.id, text: type.name }), document.createTextNode(".")] : []));
  $("clScale").textContent = st.typical != null ? ` Two top ships picked at random are ${pct(st.typical)} alike (median).` : "";
  renderClosest();
  $("clOut").hidden = false;
}
function renderClosest() {
  const st = closestState;
  const t = $("clTable");
  t.replaceChildren(el("tr", {}, el("th", { class: "num", text: "" }), el("th", { text: "Top ship" }), el("th", { class: "hidem", text: "Hull" }),
    el("th", { class: "num", text: "Likeness" }), el("th", { class: "num hidem", text: "Shape" }), el("th", { class: "num hidem", text: "Room mix" }), el("th", { class: "num hidem", text: "Placement" })));
  st.matches.forEach((m, i) => {
    const l = layoutOf(m.rank);
    const btn = el("button", { type: "button", class: "linkbtn", text: l ? `#${l.rank} ${l.name}` : "#" + m.rank, "aria-pressed": i === st.pick ? "true" : "false" });
    btn.onclick = () => { st.pick = i; renderClosest(); };
    const same = l && l.ship_id === st.mine.R.hull.id;
    t.append(el("tr", { class: i === st.pick ? "sel" : "" }, el("td", { class: "num", text: String(i + 1) }), el("td", {}, btn),
      el("td", { class: "hidem", text: l ? l.ship_name + (same ? " (yours)" : "") : "" }), el("td", { class: "num", text: pct(m.sim.score) }),
      el("td", { class: "num hidem", text: pct(m.sim.shape) }), el("td", { class: "num hidem", text: pct(m.sim.mix) }), el("td", { class: "num hidem", text: pct(m.sim.place) })));
  });
  const m = st.matches[st.pick];
  if (!m) return;
  const l = layoutOf(m.rank), R = st.mine.R;
  const self = st.exclude != null ? layoutOf(st.exclude) : null;
  const myTitle = self ? `#${self.rank} ${self.name} (${R.hull.name})` : `Yours (${R.hull.name})`;
  $("clMineHead").textContent = myTitle;
  $("clTopHead").textContent = `#${l.rank} ${l.name} (${l.ship_name}) - ${pct(m.sim.score)} alike`;
  $("clMineSvg").innerHTML = drawShip(null, null, { p: R.p, rows: R.hull.rows, title: myTitle }).svg;
  const d = drawShip(l, null);
  $("clTopSvg").innerHTML = d.svg;
  roomLegend($("clLegend"), R.p, d.p);
  const diffs = LayoutTypes.differences(st.mine.f, m.s, st.doc, catLabel).slice(0, 7);
  const box = $("clDiff");
  box.replaceChildren(el("p", { text: diffs.length ? `Where #${l.rank} ${l.name}'s layout differs most from ${self ? "this one" : "yours"}: it has` : "No big differences: the two layouts are built much the same way." }),
    el("ul", {}, ...diffs.map((x) => el("li", { text: x.text }))));
  if (l.ship_id !== R.hull.id) box.append(el("p", { class: "muted", text: `A different hull (${l.ship_name}): positions are compared on each hull's own outline, left to right and top to bottom.` }));
  box.append(el("p", {}, galleryLink(l.rank, "Open this layout in Ships & layouts"), document.createTextNode(" "),
    el("a", { class: "btnlink small", href: optimizerLink(l.ship_id), text: "Open its hull in the optimizer" })));
}

// ---------------------------------------------------------------- tab loaders
const typesFail = (msgId, file) => { $(msgId).replaceChildren(el("div", { class: "note warn", text: `${file} is not in this copy of the site yet: run tools/layout_types_top.py.` })); };
Object.assign(tabLoaders, {
  async types() {
    $("tyMsg").textContent = "Loading the layout types...";
    const d = await loadJson("data/top_types.json");
    if (!d || !typesSection(d)) { typesFail("tyMsg", "data/top_types.json"); ["secTypeRank", "secTypeMeasures"].forEach((id) => { $(id).hidden = true; }); }
    return true;
  },
  async pairs() {
    $("paMsg").textContent = "Loading the room pairs...";
    const d = await loadJson("data/top_types.json");
    if (!d || !pairsSection(d)) typesFail("paMsg", "data/top_types.json");
    return true;
  },
  async changes() {
    $("chMsg").textContent = "Loading the player changes...";
    const d = await loadJson("data/top_changes.json");
    if (!changesSection(d)) {
      $("chMsg").replaceChildren(el("div", { class: "note warn", text: "data/top_changes.json is not in this copy of the site yet, or there is only one refresh of the data: run tools/layout_types_top.py (it reads the git history of data/top_layouts.json)." }));
      $("secCopied").hidden = true;
    }
    return true;
  },
  async closest() {
    $("clMsg").replaceChildren(el("div", { class: "muted", text: "Loading the top ships' measures..." }));
    const d = await loadJson("data/top_types.json");
    $("clMsg").replaceChildren();
    if (!closestSection(d)) { typesFail("clMsg", "data/top_types.json"); $("clGo").disabled = true; }
    return true;
  },
});
