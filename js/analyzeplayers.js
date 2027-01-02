"use strict";
// Top 100 page, Players and Alliances tabs (data/top_players.json from tools/players_top.py; the timeline details,
// data/top_timeline.json, load when a player card opens). Addresses: #players/<name>, #alliances/<name>
// (js/analyzeroute.js).

// ---- pure part (tools/test_search.js): a top layout's rows before a timeline entry, from the rows after it
const PlayersCore = (() => {
  const STRUCT = { Armor: "a", Wall: "a", Lift: "l", Corridor: "v" };
  const key = (r) => r.slice(0, 7).join("\u0001");
  // rows: compact rows [x, y, w, h, type, short, name]; det: a top_timeline.json entry (rm / add as
  // [x, y, w, h, design index], tiles flat); designs: [[type, short, name]]
  function undo(rows, det, designs) {
    const full = (r) => [r[0], r[1], r[2], r[3], ...designs[r[4]]];
    const rooms = new Map(), tiles = { a: new Set(), l: new Set(), v: new Set() };
    rows.forEach((r) => {
      const k = STRUCT[r[4]];
      if (k) tiles[k].add(r[0] + "," + r[1]);
      else { const kk = key(r); rooms.set(kk, (rooms.get(kk) || []).concat([r])); }
    });
    (det.add || []).forEach((r) => { const kk = key(full(r)), l = rooms.get(kk); if (l && l.length) l.pop(); });
    (det.rm || []).forEach((r) => { const f = full(r), kk = key(f); rooms.set(kk, (rooms.get(kk) || []).concat([f])); });
    const pairs = (flat) => { const o = []; for (let i = 0; i + 1 < (flat || []).length; i += 2) o.push(flat[i] + "," + flat[i + 1]); return o; };
    [["a", "a+", "a-"], ["l", "l+", "l-"], ["v", "v+", "v-"]].forEach(([k, plus, minus]) => {
      pairs(det[plus]).forEach((t) => tiles[k].delete(t));
      pairs(det[minus]).forEach((t) => tiles[k].add(t));
    });
    const out = [];
    rooms.forEach((l) => l.forEach((r) => out.push(r.slice())));
    const cell = (t) => t.split(",").map(Number);
    tiles.a.forEach((t) => out.push([...cell(t), 1, 1, "Armor", "", "Armor"]));
    tiles.l.forEach((t) => out.push([...cell(t), 1, 1, "Lift", "", "Lift"]));
    tiles.v.forEach((t) => out.push([...cell(t), 1, 1, "Corridor", "", "Service Vent"]));
    return out;
  }
  // per timeline entry (same order): {before, after} rows, or null when it cannot be drawn (entry.chain false)
  function layoutsBack(rows, entries, details, designs) {
    const out = entries.map(() => null);
    let after = rows;
    for (let i = entries.length - 1; i >= 0; i--) {
      if (!entries[i].chain) break;
      const det = details && details[i];
      const before = det && (det.rm || det.add) ? undo(after, det, designs) : after;
      out[i] = { before, after };
      after = before;
    }
    return out;
  }
  return { undo, layoutsBack };
})();
if (typeof module !== "undefined" && module.exports) module.exports = PlayersCore;

if (typeof document !== "undefined" && typeof tabLoaders !== "undefined") (() => {
  let P = null;                                  // data/top_players.json
  let current = null, currentAlliance = null;
  const byName = new Map();
  const layoutByRank = (r) => Top100.layouts.find((l) => l.rank === r);
  const hullName = (id) => (P.hulls[String(id)] && P.hulls[String(id)].name) || (Hulls.byId(id) || {}).name || `Hull ${id}`;
  const typeName = (t) => (t == null ? null : P.type_names[String(t)] || null);
  const norm = (t) => String(t || "").toLowerCase();
  const KIND = { same: "No change", small: "Small change", rework: "Rework", rebuild: "Rebuild", hull: "New hull" };
  const playerLink = (name, text) => el("a", { href: AnalyzeRoute.format("players", name), text: text || name, "data-route": "1" });
  const allianceLink = (name) => el("a", { href: AnalyzeRoute.format("alliances", name), text: name, "data-route": "1" });
  const btn = (href, text, title) => el("a", { class: "btnlink small", href, text, ...(title ? { title } : {}) });

  // ------------------------------------------------------------ Players
  function playersSection(d) {
    if (!d || !d.players || !d.players.length) return false;
    P = d;
    d.players.forEach((p) => byName.set(p.n, p));
    $("plyMsg").textContent = `${plural(d.players.length, "player")} in the top 100 (data from ${(d.data_updated || "").slice(0, 10)}), ` +
      `${plural(d.snapshots.length, "snapshot")} of the ladder from ${shortDate(d.snapshots[0])} to ${shortDate(d.snapshots[d.snapshots.length - 1])}.`;
    $("plySearch").oninput = renderList;
    renderList();
    return true;
  }
  function matches(p, q) {
    if (!q) return true;
    return norm(p.n).includes(q) || norm(p.a).includes(q) || norm(hullName(p.h)).includes(q) || norm(p.b).includes(q) || ("#" + p.r) === q || String(p.r) === q;
  }
  function renderList() {
    const q = norm($("plySearch").value.trim());
    const hits = P.players.filter((p) => matches(p, q));
    $("plyList").replaceChildren(...hits.map((p) => {
      const b = el("button", { type: "button", class: "pickitem", "aria-pressed": String(current === p.n), "data-key": p.n },
        el("small", { text: "#" + p.r }), el("span", { text: p.n }), el("small", { text: p.a || "" }));
      b.title = `#${p.r} ${p.n}${p.a ? " (" + p.a + ")" : ""}: ${hullName(p.h)}`;
      b.onclick = () => { pick(p.n); if (matchMedia("(max-width: 860px)").matches) $("plyCard").scrollIntoView({ block: "start" }); };
      return el("li", {}, b);
    }));
    if (!hits.length) $("plyList").append(el("li", { class: "muted", text: "No player, alliance or hull matches." }));
    $("plyCount").textContent = q ? `${hits.length} of ${P.players.length}` : "";
  }
  function pick(name) {
    const p = byName.get(name) || P.players[0];
    current = p.n;
    $("plyList").querySelectorAll(".pickitem").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.key === current)));
    return card(p);
  }

  function card(p) {
    const box = $("plyCard");
    const l = layoutByRank(p.r);
    const hs = p.hist || [];
    const best = hs.length ? Math.min(...hs.map((h) => h[1])) : p.r;
    const first = hs.length ? P.snapshots[hs[0][0]] : null;
    box.replaceChildren(
      el("h3", {}, document.createTextNode(`#${p.r} ${p.n}`)),
      el("p", { class: "muted" }, ...(p.a ? [document.createTextNode("Alliance: "), allianceLink(p.a), document.createTextNode(" · ")] : []),
        document.createTextNode([hullName(p.h) + (p.lv != null ? `, level ${p.lv}` : ""), p.b, typeName(p.ty) ? "layout type: " + typeName(p.ty) : null].filter(Boolean).join(" · "))),
      el("div", { class: "tiles" },
        tileEl("#" + p.r, "rank now"), tileEl(p.t != null ? fmt(p.t, 0) : "-", "trophies"),
        tileEl("#" + best, "best rank in these snapshots"),
        tileEl(`${hs.length} of ${P.snapshots.length}`, "snapshots in the top 100" + (first ? ` (first seen ${shortDate(first)})` : ""))),
      el("p", { class: "plylinks" },
        ...(l ? [copyToOptimizer(l, "Open this layout in the optimizer")] : []),
        btn(optimizerLink(p.h), "Open the hull in the optimizer"),
        btn(`editor.html?rank=${p.r}`, "Open in the layout editor"),
        btn(`battle.html?a=r${p.r}`, "Ship vs ship", "Pit this ship against another top ship")));
    if (p.bl) box.append(el("p", { class: "buildlabel", text: "Build: " + p.bl }));
    historyBlock(box, p);
    if (l) {
      box.append(el("h4", { text: "Layout now" }));
      const fig = el("div", { class: "layoutbox" });
      fig.innerHTML = drawShip(l).svg;
      const leg = el("div", { class: "legend" });
      roomLegend(leg, Top100.parse(l));
      box.append(fig, leg);
    }
    const tl = el("div", { class: "plytimeline" });
    box.append(el("h4", { text: "Layout timeline" }), tl);
    const done = timelineBlock(tl, p, l);
    buildBlock(box, p);
    if (p.near && p.near.length) {
      box.append(el("h4", { text: "Closest layouts in the top 100" }),
        el("p", { class: "muted", text: "By the layout-type measures (lifts, armor, vents, floors, where combat rooms, reactors and shields sit), not by room list." }),
        el("ul", {}, ...p.near.map(([r, dd]) => {
          const q = P.players.find((x) => x.r === r);
          return el("li", {}, q ? playerLink(q.n, `#${r} ${q.n}`) : document.createTextNode("#" + r), document.createTextNode(` - ${q ? hullName(q.h) : ""} (distance ${fmt(dd, 2)})`));
        })));
    }
    return done;
  }

  function historyBlock(box, p) {
    const hs = p.hist || [];
    box.append(el("h4", { text: "Rank and trophies over time" }));
    if (hs.length < 2) {
      box.append(el("p", { class: "muted", text: hs.length ? `In the top 100 in one snapshot only (${shortDate(P.snapshots[hs[0][0]])}).` : "No earlier snapshots." }));
      return;
    }
    const at = new Map(hs.map((h) => [h[0], h]));
    if (hs.some((h) => h[2] != null)) {
      const chart = el("div", { class: "plychart" });
      box.append(chart);
      lineChart(chart, { dates: P.snapshots, title: `Trophies of ${p.n}`, kind: "n",
        series: [{ label: "Trophies", color: SERIES[0], values: P.snapshots.map((_, i) => (at.has(i) ? at.get(i)[2] : null)) }] });
    }
    const t = el("table", {});
    t.append(el("tr", {}, el("th", { text: "Snapshot" }), el("th", { class: "num", text: "Rank" }), el("th", { class: "num", text: "Move" }), el("th", { class: "num", text: "Trophies" }), el("th", { text: "Hull" })));
    let prev = null;
    P.snapshots.forEach((d, i) => {
      const h = at.get(i);
      if (!h) { t.append(el("tr", { class: "muted" }, el("td", { text: shortDate(d) }), el("td", { colspan: "4", text: "not in the top 100" }))); prev = null; return; }
      const mv = prev ? prev[1] - h[1] : null;
      t.append(el("tr", {}, el("td", { text: shortDate(d) }), el("td", { class: "num", text: "#" + h[1] }),
        el("td", { class: mv == null ? "num" : moveClass(mv), text: mv == null ? "" : rankMove(mv) }),
        el("td", { class: "num", text: h[2] != null ? fmt(h[2], 0) : "-" }), el("td", { text: hullName(h[3]) })));
      prev = h;
    });
    box.append(el("div", { class: "tablewrap free" }, t));
  }

  async function timelineBlock(box, p, l) {
    const es = p.tl || [];
    if (!es.length) {
      box.append(el("p", { class: "muted", text: (p.hist || []).length > 1 ? "Not in two snapshots in a row, so there is nothing to compare." : "Only one snapshot: no changes to show yet." }));
      return;
    }
    box.append(el("p", { class: "muted", text: "What changed between two snapshots in a row, newest first. Changed rooms are outlined; before / after pictures are rebuilt from the layout now, so they are there while the player stayed on this hull." }));
    const doc = await loadJson("data/top_timeline.json");
    if (current !== p.n) return;                 // (another player was picked meanwhile)
    const det = doc && doc.diffs ? doc.diffs[p.n] || [] : [];
    const backs = l && doc ? PlayersCore.layoutsBack(l.rooms, es, det, doc.designs) : es.map(() => null);
    for (let i = es.length - 1; i >= 0; i--) {
      const e = es[i], d = det[i] || {};
      const mv = e.r[0] - e.r[1];
      const item = el("details", { class: "plyentry" + (e.kind === "same" ? " same" : "") });
      item.append(el("summary", {}, el("b", { text: `${shortDate(P.snapshots[e.i])} to ${shortDate(P.snapshots[e.i + 1])}` }),
        document.createTextNode(` · ${KIND[e.kind] || e.kind}` + (e.nc ? ` (${plural(e.nc, "change")})` : "") + " · rank "),
        el("span", { class: moveClass(mv), text: `#${e.r[0]} to #${e.r[1]} ${rankMove(mv)}` })));
      if (d.ch && d.ch.length) {
        const li = ([a, b]) => el("li", {}, el("b", { text: a }), document.createTextNode(b ? " - " + b : ""));
        item.append(el("ul", { class: "plych" }, ...d.ch.slice(0, 8).map(li)));
        if (d.ch.length > 10) item.append(el("details", { class: "plymore" }, el("summary", { text: `${d.ch.length - 8} more changes` }), el("ul", { class: "plych" }, ...d.ch.slice(8).map(li))));
        else item.lastChild.append(...d.ch.slice(8).map(li));
      }
      const bk = backs[i];
      if (bk && e.kind !== "same") {
        const mk = (list) => new Set((list || []).map((r) => `${r[0]},${r[1]},${r[2]},${r[3]},${doc.designs[r[4]][2]}`));
        const gone = mk(d.rm), added = mk(d.add);
        const fig = (rows, set, caption) => {
          const f = el("figure", { class: "tyfig" });
          const b = el("div", { class: "layoutbox" });
          b.innerHTML = drawShip({ ...l, rooms: rows }, null, { title: `${p.n} ${caption}`, hi: set.size ? (r) => set.has(`${r[0]},${r[1]},${r[2]},${r[3]},${r[6]}`) : null }).svg;
          f.append(b, el("figcaption", { class: "muted", text: caption }));
          return f;
        };
        // drawn when opened (pictures for every entry at once would be slow on a phone)
        item.addEventListener("toggle", () => {
          if (!item.open || item.querySelector(".grid2col")) return;
          item.append(el("div", { class: "grid2col" }, fig(bk.before, gone, `Before (${shortDate(P.snapshots[e.i])})`), fig(bk.after, added, `After (${shortDate(P.snapshots[e.i + 1])})`)));
        });
      } else if (e.kind === "hull") item.append(el("p", { class: "muted", text: "A new hull: the layouts cannot be compared room by room." }));
      else if (e.kind !== "same") item.append(el("p", { class: "muted", text: "No pictures: the player changed hull or left the top 100 after this." }));
      box.append(item);
    }
    const open = box.querySelector("details.plyentry:not(.same)");
    if (open) open.open = true;
  }

  function buildBlock(box, p) {
    if (!p.mix) return;
    const h = P.hulls[String(p.h)];
    const alone = !h || h.players < 2;
    const ref = alone ? P.top : h;
    box.append(el("h4", { text: "Build against the typical build on this hull" }),
      el("p", { class: "muted", text: alone
        ? `The only top player on ${hullName(p.h)}: compared with the median of the whole top 100.`
        : `${plural(h.players, "top player")} fly ${hullName(p.h)}` + (h.build ? `; the most common build there is ${h.build}` + (p.b === h.build ? " (this player's too)." : ` (this player: ${p.b || "-"}).`) : ".") }));
    const t = el("table", {});
    t.append(el("tr", {}, el("th", { text: "Rooms" }), el("th", { class: "num", text: "This player" }), el("th", { class: "num", text: alone ? "Top 100 median" : "Hull median" }), el("th", { class: "num", text: "Difference" })));
    const row = (label, mine, med, sw) => {
      if (!mine && !med) return;
      const diff = med == null ? null : mine - med;
      t.append(el("tr", {}, el("td", { class: "inscat" }, ...(sw ? [swatch(sw)] : []), document.createTextNode(" " + label)), el("td", { class: "num", text: String(mine) }),
        el("td", { class: "num", text: med == null ? "-" : fmt(med, 1) }),
        el("td", { class: "num" + (diff && Math.abs(diff) >= 1 ? (diff > 0 ? " pos" : " neg") : ""), text: diff == null ? "" : signed(diff, 1) })));
    };
    P.cats.forEach((c, j) => row(catOf(c).label, p.mix[j], ref.med[j], catOf(c).color));
    row("Armor tiles", p.armor, ref.armor);
    row("Lift columns", p.lifts, ref.lifts);
    row("Service vents", p.vents, ref.vents);
    box.append(el("div", { class: "tablewrap free" }, t));
  }

  // ------------------------------------------------------------ Alliances
  function alliancesSection(d) {
    const A = d && d.alliances;
    if (!A || !A.list.length) return false;
    P = P || d;
    if (!byName.size) d.players.forEach((p) => byName.set(p.n, p));
    const big = A.list[0];
    $("alTiles").replaceChildren(
      tileEl(A.alliances, "alliances with a top-100 player"), tileEl(A.with2, "with two or more"),
      tileEl(big.n, `players in the biggest, ${big.name}`),
      tileEl(pct(A.players / d.players.length), "of top players are in an alliance"));
    const t = $("alTable");
    t.replaceChildren(el("tr", {}, el("th", { text: "Alliance" }), el("th", { class: "num", text: "Players" }), el("th", { text: "Ranks (dots: 1 left, 100 right)" }),
      el("th", { class: "num", text: "Best" }), el("th", { class: "num", text: "Median" }), el("th", { text: "Main hulls" }), el("th", { text: "Main builds" })));
    A.list.forEach((a) => {
      const name = el("button", { type: "button", class: "linkbtn", "data-key": a.name, text: a.name });
      name.onclick = () => { pickAlliance(a.name); $("alCard").scrollIntoView({ block: "nearest" }); };
      t.append(el("tr", {}, el("td", {}, name), el("td", { class: "num", text: String(a.n) }), el("td", {}, rankStrip(a.ranks)),
        el("td", { class: "num", text: "#" + a.best }), el("td", { class: "num", text: "#" + fmt(a.median, 0) }),
        el("td", { text: a.hulls.slice(0, 2).map(([h, n]) => `${hullName(h)} ${n}`).join(", ") }),
        el("td", { text: a.builds.slice(0, 2).map(([b, n]) => `${b} ${n}`).join(", ") })));
    });
    alikeBlock(A, d);
    return true;
  }
  // one dot per member at its rank: a strip 1..100
  function rankStrip(ranks) {
    const W = 200, H = 16, X = (r) => 4 + ((Math.min(100, r) - 1) / 99) * (W - 8);
    const s = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="Ranks ${esc(ranks.join(", "))}">` +
      `<line x1="4" x2="${W - 4}" y1="${H / 2}" y2="${H / 2}" stroke="#3a4670" stroke-width="1"/>` +
      ranks.map((r) => `<circle cx="${X(r).toFixed(1)}" cy="${H / 2}" r="4" fill="${SERIES[0]}" stroke="#131a2d" stroke-width="2"><title>#${r}</title></circle>`).join("") + "</svg>";
    const box = el("span", { class: "alstrip" });
    box.innerHTML = s;
    return box;
  }
  function alikeBlock(A, d) {
    const words = A.p < 0.05 ? "more alike than chance" : "no more alike than players of different alliances";
    $("alAlike").replaceChildren(
      el("p", {}, document.createTextNode(`Layout distance (the 13 layout-type measures, standardised; lower = more alike) between two players of the same alliance: `),
        el("b", { text: fmt(A.within, 2) }), document.createTextNode(`; between players of different alliances: `), el("b", { text: fmt(A.between, 2) }),
        document.createTextNode(`. Shuffling the alliance names among the players ${A.shuffles} times gives a distance this low ${pct(A.p)} of the time (p = ${fmt(A.p, 2)}); shuffling only among players on the same hull: p = ${fmt(A.p_hull, 2)}. So alliance mates lay out their ships ${words}.`)),
      el("p", {}, document.createTextNode(`Same hull: ${pct(A.same_hull[0])} of pairs inside an alliance against ${pct(A.same_hull[1])} across alliances. Same build: ${pct(A.same_build[0])} against ${pct(A.same_build[1])}.`)),
      el("p", { class: "note", text: "An honest note: this compares layout habits (lifts, armor, vents, floors, where rooms sit), not who copied whom. Most alliances have only a few top players, so small differences are noise; the same-hull shuffle checks that a shared hull is not the whole story. It says nothing about alliance strategy, chat or tournaments." }));
    const t = el("table", {});
    t.append(el("tr", {}, el("th", { text: "Alliance" }), el("th", { class: "num", text: "Players" }), el("th", { class: "num", text: "Distance inside" }),
      el("th", { class: "num", text: "Random groups as alike" }), el("th", { class: "num", text: "Pairs on the same hull" })));
    A.list.filter((a) => a.within != null).forEach((a) => t.append(el("tr", {}, el("td", {}, allianceLink(a.name)), el("td", { class: "num", text: String(a.n) }),
      el("td", { class: "num", text: fmt(a.within, 2) }), el("td", { class: "num", text: pct(a.p) }), el("td", { class: "num", text: pct(a.same_hull) }))));
    $("alAlike").append(el("p", { class: "muted", text: `Per alliance with ${A.min_size} or more top players: how often a random group of the same size from the top 100 is as alike (${A.draws} draws; a low share = unusually alike).` }),
      el("div", { class: "tablewrap free" }, t));
  }
  function pickAlliance(name) {
    const a = P.alliances.list.find((x) => x.name === name) || P.alliances.list[0];
    currentAlliance = a.name;
    $("alTable").querySelectorAll("button[data-key]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.key === currentAlliance)));
    const members = P.players.filter((p) => p.a === a.name).sort((x, y) => x.r - y.r);
    const mt = el("table", {});
    mt.append(el("tr", {}, el("th", { class: "num", text: "Rank" }), el("th", { text: "Player" }), el("th", { class: "num", text: "Trophies" }), el("th", { text: "Hull" }), el("th", { text: "Build" }), el("th", { text: "Layout type" })));
    members.forEach((p) => mt.append(el("tr", {}, el("td", { class: "num", text: "#" + p.r }), el("td", {}, playerLink(p.n)), el("td", { class: "num", text: p.t != null ? fmt(p.t, 0) : "-" }),
      el("td", { text: hullName(p.h) }), el("td", { text: p.b || "-" }), el("td", { text: typeName(p.ty) || "-" }))));
    const list = (rows, f) => rows.map(([k, n]) => `${f(k)} ${n}`).join(" · ");
    $("alCard").replaceChildren(el("h3", { text: a.name }),
      el("div", { class: "tiles" }, tileEl(a.n, "top-100 players"), tileEl("#" + a.best, "best rank"), tileEl("#" + fmt(a.median, 0), "median rank"),
        tileEl(`#${fmt(a.iqr[0], 0)}-#${fmt(a.iqr[1], 0)}`, "middle half of the ranks"), ...(a.trophies != null ? [tileEl(fmt(a.trophies, 0), "trophies (median)")] : [])),
      el("p", {}, el("b", { text: "Hulls: " }), document.createTextNode(list(a.hulls, hullName))),
      el("p", {}, el("b", { text: "Builds: " }), document.createTextNode(list(a.builds, (b) => b) || "-")),
      el("p", {}, el("b", { text: "Layout types: " }), document.createTextNode(list(a.types, (t) => typeName(t) || "type " + t) || "-")),
      ...(a.within != null ? [el("p", { class: "muted", text: `Layout distance inside the alliance ${fmt(a.within, 2)} (top 100 across alliances ${fmt(P.alliances.between, 2)}); ${pct(a.p)} of random groups of ${a.n} are as alike.` })] : []),
      el("div", { class: "tablewrap free" }, mt));
  }

  // ------------------------------------------------------------ loaders and addresses
  const fail = (id) => { $(id).replaceChildren(el("div", { class: "note warn", text: "data/top_players.json is not in this copy of the site yet: run tools/players_top.py." })); };
  Object.assign(tabLoaders, {
    async players() {
      $("plyMsg").textContent = "Loading the players...";
      const d = await loadJson("data/top_players.json");
      if (!playersSection(d)) fail("plyMsg");
      return true;
    },
    async alliances() {
      $("alMsg").textContent = "Loading the alliances...";
      const d = await loadJson("data/top_players.json");
      if (!alliancesSection(d)) { fail("alMsg"); ["secAlike"].forEach((id) => { $(id).hidden = true; }); return true; }
      $("alMsg").textContent = `${plural(d.alliances.alliances, "alliance")} among the top ${d.players.length} (data from ${(d.data_updated || "").slice(0, 10)}). Pick one for its members.`;
      return true;
    },
  });
  AnalyzeRoute.custom.players = {
    get: () => (P && current && current !== P.players[0].n ? current : ""),
    set(v) {
      if (!P) return null;
      const name = byName.has(v) ? v : (P.players.find((p) => norm(p.n) === norm(v)) || P.players[0]).n;
      if (name === current) return null;
      if ($("plySearch").value && !matches(byName.get(name), norm($("plySearch").value.trim()))) { $("plySearch").value = ""; renderList(); }
      const done = pick(name);
      if (v && matchMedia("(max-width: 860px)").matches) $("plyCard").scrollIntoView({ block: "start" });   // (a shared link on a phone: the card, not the list)
      return done;
    },
  };
  AnalyzeRoute.custom.alliances = {
    get: () => (P && P.alliances && currentAlliance && currentAlliance !== P.alliances.list[0].name ? currentAlliance : ""),
    set(v) {
      if (!P || !P.alliances) return;
      const a = P.alliances.list.find((x) => x.name === v) || P.alliances.list.find((x) => norm(x.name) === norm(v));
      if ((a ? a.name : P.alliances.list[0].name) === currentAlliance) return;
      pickAlliance(a ? a.name : P.alliances.list[0].name);
    },
  };
})();
