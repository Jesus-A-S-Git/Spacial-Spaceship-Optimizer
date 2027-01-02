"use strict";
// Site search: the box in the header of every page. Finds top players, alliances, hulls, room types and designs,
// the Top 100 page's tabs and the other pages, and jumps there (analyze.html#players/<name>, #hullguide/<ship id>,
// #rooms/<room> ..., see js/analyzeroute.js). The names come from data/top_players.json (tools/players_top.py),
// loaded the first time the box is used. Press "/" to jump to the box (not on the optimizer page, where "/" is its
// own ship search).
//   SiteSearch.norm(text)               lower case, accents and symbols dropped ("★BlackBird★" -> "blackbird")
//   SiteSearch.rank(query, items, n)    the n best items for a query, best first (tools/test_search.js)
//   SiteSearch.itemsFrom(doc)           search items from a top_players.json document
const SiteSearch = (() => {
  // the Top 100 page's tabs: [id, label, other words]
  const TABS = [
    ["overview", "Overview", "summary top 10 tiers big picture"], ["mine", "Compare your ship", "paste my layout mine"],
    ["builds", "Builds", "weapons power setup"], ["loadouts", "Loadouts", "room mix rank bracket hull size"],
    ["ships", "Ships & layouts", "gallery hulls layouts"], ["placement", "Room placement", "gates armor lifts decks neighbours crew path"],
    ["rooms", "Room guide", "room types designs"], ["hullguide", "Hull guide", "hull typical layout agree"],
    ["planner", "Room list planner", "room list plan"], ["trends", "Trends", "over time history snapshots"],
    ["digest", "What changed", "digest latest refresh markdown"], ["types", "Layout types", "kinds clusters groups"],
    ["pairs", "Room pairs", "neighbours touching"], ["changes", "Player changes", "moved rooms refresh"],
    ["closest", "Closest ship", "similar nearest"], ["optimizer", "Optimizer check", "engine vs top benchmark"],
    ["scorerank", "Score vs rank", "engine score trophies"], ["players", "Players", "player pages timeline"],
    ["alliances", "Alliances", "alliance members clans fleets"],
  ];
  const PAGES = [
    ["index.html", "Optimizer", "find layout search rooms hull"], ["analyze.html", "Top 100 analysis", "ladder top players"],
    ["battle.html", "Ship vs ship", "battle win rate fight"], ["editor.html", "Layout editor", "edit drag rooms"],
  ];
  const KIND_BOOST = { page: 6, tab: 6, player: 3, alliance: 4, hull: 2, room: 1, design: 0 };
  const KIND_LABEL = { page: "Page", tab: "Top 100 tab", player: "Player", alliance: "Alliance", hull: "Hull", room: "Room type", design: "Room" };

  function norm(t) {
    return String(t == null ? "" : t).normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  }
  // how well one query word fits one text (normalised): 0 = not at all
  function fit(q, text) {
    if (!text) return 0;
    if (text === q) return 100;
    if (text.startsWith(q)) return 80;
    if ((" " + text).includes(" " + q)) return 60;
    if (text.includes(q)) return 40;
    if (q.length >= 3 && text.replace(/ /g, "").includes(q)) return 35;
    return 0;
  }
  // the query's letters in order, close together, from the start of a word ("flbrk" finds "Fleetbreaker"): for
  // typos and left-out letters, label only
  function loose(q, text) {
    if (q.length < 3) return 0;
    for (let s = 0; s < text.length; s++) {
      if (text[s] !== q[0] || (s && text[s - 1] !== " ")) continue;
      let i = 1, j = s + 1;
      for (; j < text.length && i < q.length && j - s < 2 * q.length; j++) if (text[j] === q[i]) i++;
      if (i === q.length) return 10;
    }
    return 0;
  }
  // score of an item: every word must fit its label or its other words; the whole query fitting the label adds more
  function score(query, it) {
    const q = norm(query);
    if (!q) return 0;
    const label = it._l || (it._l = norm(it.label)), words = it._w || (it._w = norm(it.words || ""));
    if (it.rank != null && /^#?\d+$/.test(String(query).trim()) && +String(query).trim().replace("#", "") === it.rank) return 95 + (KIND_BOOST[it.kind] || 0);
    const tokens = q.split(" ");
    let sum = 0;
    for (const t of tokens) {
      const s = Math.max(fit(t, label), 0.6 * fit(t, words), loose(t, label));
      if (!s) return 0;
      sum += s;
    }
    const total = sum / tokens.length + (tokens.length > 1 ? 0.5 * fit(q, label) : 0);
    return total + (KIND_BOOST[it.kind] || 0);
  }
  function rank(query, items, n) {
    const scored = [];
    items.forEach((it) => { const s = score(query, it); if (s > 0) scored.push([s, it]); });
    scored.sort((a, b) => b[0] - a[0] || (a[1].rank ?? 999) - (b[1].rank ?? 999) || a[1].label.length - b[1].label.length || (a[1].label < b[1].label ? -1 : 1));
    return scored.slice(0, n || 8).map(([, it]) => it);
  }
  const route = (tab, path) => "analyze.html#" + tab + (path ? "/" + encodeURIComponent(path) : "");
  function staticItems() {
    return [...PAGES.map(([href, label, words]) => ({ kind: "page", label, words, href })),
      ...TABS.map(([id, label, words]) => ({ kind: "tab", label, words, href: route(id) }))];
  }
  function itemsFrom(doc) {
    if (!doc || !doc.players) return [];
    const hullName = (id) => (doc.hulls[String(id)] || {}).name || "Hull " + id;
    const out = doc.players.map((p) => ({ kind: "player", label: p.n, rank: p.r, sub: `#${p.r}` + (p.a ? " · " + p.a : "") + " · " + hullName(p.h),
      words: [p.a, hullName(p.h), p.b].filter(Boolean).join(" "), href: route("players", p.n) }));
    ((doc.alliances || {}).list || []).forEach((a) => out.push({ kind: "alliance", label: a.name, sub: `${a.n} top players, best #${a.best}`, words: "alliance", href: route("alliances", a.name) }));
    Object.entries(doc.hulls || {}).forEach(([id, h]) => out.push({ kind: "hull", label: h.name, sub: `${h.players} top players`, words: "hull ship", href: route("hullguide", id) }));
    const cats = typeof ROOM_CATEGORIES !== "undefined" ? ROOM_CATEGORIES : [];
    (doc.cats || []).forEach((c) => { const k = cats.find((x) => x.id === c); if (k) out.push({ kind: "room", label: k.label, sub: "all rooms of this type", words: "room type " + c, href: route("rooms", "cat:" + c) }); });
    (doc.rooms || []).forEach(([name, cat, ships]) => {
      const k = cats.find((x) => x.id === cat);
      out.push({ kind: "design", label: name, sub: `${k ? k.label : cat} · ${ships} top ships`, words: k ? k.label : cat, href: route("rooms", name) });
    });
    return out;
  }

  if (typeof document === "undefined") return { norm, rank, itemsFrom, staticItems };

  // ---------------------------------------------------------------- the box
  let items = staticItems(), loading = null, active = -1, shown = [];
  const load = () => loading || (loading = fetch("data/top_players.json").then((r) => (r.ok ? r.json() : null)).catch(() => null)
    .then((d) => { items = staticItems().concat(itemsFrom(d)); }));
  function setup() {
    const nav = document.querySelector("header .topnav");
    if (!nav || document.getElementById("siteSearch")) return;
    const { el } = Util;
    const input = el("input", { type: "search", id: "siteSearch", placeholder: "Find a player, hull, room or tab", autocomplete: "off", spellcheck: "false",
      role: "combobox", "aria-expanded": "false", "aria-controls": "siteSearchList", "aria-autocomplete": "list", "aria-label": "Search the site" });
    const list = el("ul", { id: "siteSearchList", role: "listbox", class: "sitesearch-list", "aria-label": "Search results", hidden: "" });
    const box = el("div", { class: "sitesearch", role: "search" }, input, list);
    nav.after(box);
    const close = () => { list.hidden = true; input.setAttribute("aria-expanded", "false"); input.removeAttribute("aria-activedescendant"); active = -1; };
    const go = (it) => {
      close();
      input.value = "";
      input.blur();
      const here = location.pathname.split("/").pop() || "index.html";
      if (it.href.split("#")[0] === here && it.href.includes("#")) location.hash = it.href.slice(it.href.indexOf("#"));
      else location.href = it.href;
    };
    const mark = () => [...list.children].forEach((li, i) => {
      li.setAttribute("aria-selected", String(i === active));
      if (i === active) { input.setAttribute("aria-activedescendant", li.id); li.scrollIntoView({ block: "nearest" }); }
    });
    const render = () => {
      const q = input.value.trim();
      if (!q) { close(); return; }
      shown = rank(q, items, 8);
      list.replaceChildren(...(shown.length ? shown.map((it, i) => {
        const li = el("li", { role: "option", id: "siteSearchOpt" + i, "aria-selected": "false" },
          el("span", { class: "ssk", text: KIND_LABEL[it.kind] }), el("b", { text: it.label }), ...(it.sub ? [el("small", { text: it.sub })] : []));
        li.addEventListener("pointerdown", (e) => { e.preventDefault(); go(it); });
        return li;
      }) : [el("li", { class: "muted", role: "option", "aria-disabled": "true", text: loading ? "Nothing found." : "Loading..." })]));
      active = shown.length ? 0 : -1;
      list.hidden = false;
      input.setAttribute("aria-expanded", "true");
      mark();
    };
    input.addEventListener("focus", () => { load().then(() => { if (document.activeElement === input && input.value.trim()) render(); }); });
    input.addEventListener("input", () => { render(); load().then(render); });
    input.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        if (list.hidden) render();
        if (!shown.length) return;
        e.preventDefault();
        active = (active + (e.key === "ArrowDown" ? 1 : shown.length - 1)) % shown.length;
        mark();
      } else if (e.key === "Enter") {
        if (active >= 0 && shown[active]) { e.preventDefault(); go(shown[active]); }
      } else if (e.key === "Escape") {
        if (!list.hidden) { e.preventDefault(); close(); } else input.blur();
      }
    });
    input.addEventListener("blur", () => setTimeout(close, 100));
    document.addEventListener("keydown", (e) => {
      // (the optimizer page keeps "/" for its own ship search)
      if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented || document.getElementById("shipSearch")) return;
      const t = e.target;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      e.preventDefault();
      input.focus();
    });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", setup); else setup();
  return { norm, rank, itemsFrom, staticItems };
})();
if (typeof module !== "undefined" && module.exports) module.exports = SiteSearch;
