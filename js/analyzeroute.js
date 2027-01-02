"use strict";
// Top 100 page: every view has an address, so it can be shared and the browser's back / forward buttons step through
// what the reader picked. js/analyze.js setupTabs calls AnalyzeRoute.apply on every address change.
//
//   #hullguide                      a tab
//   #hullguide/437                  a tab and its main pick (here the hull with ship id 437)
//   #trends?trMeasure=decks&trTo=3  other pickers of the tab that are not at their first value, by element id
//   #players/Some%20Name            custom picks (Players, Alliances, Room guide) come from AnalyzeRoute.custom
//
// A select option with data-key is written by that key (a ship id instead of a list position), so links keep
// working after the list changes order. Picking something pushes a new history entry; typing in a search box only
// replaces the current one.
const AnalyzeRoute = (() => {
  // the tab's main pick: written as #tab/value
  const PRIMARY = {
    builds: "exPick", loadouts: "loMode", ships: "galPick", hullguide: "hgPick", planner: "plHull", trends: "trView",
    changes: "chPair", optimizer: "evtPick", scorerank: "srHull",
  };
  // controls that are not a view to share (pasted layouts and the hull typed for them)
  const SKIP = new Set(["myText", "myHull", "myExample", "clText", "clHull", "clExample"]);
  // tab -> {get() -> value or "", set(value) -> Promise|void}
  const custom = {};
  const defaults = {};          // tab -> {control id: value when the tab was first drawn}
  let applying = 0;

  // ---- pure part (tools/test_search.js)
  function parse(hash) {
    const full = String(hash || "").replace(/^#/, "");
    const q = full.indexOf("?");
    const head = q < 0 ? full : full.slice(0, q);
    const slash = head.indexOf("/");
    const params = [];
    if (q >= 0) full.slice(q + 1).split("&").forEach((kv) => {
      if (!kv) return;
      const i = kv.indexOf("=");
      try { params.push([decodeURIComponent(i < 0 ? kv : kv.slice(0, i)), i < 0 ? "" : decodeURIComponent(kv.slice(i + 1))]); } catch (e) { /* a damaged pair is skipped */ }
    });
    let path = "";
    try { path = slash < 0 ? "" : decodeURIComponent(head.slice(slash + 1)); } catch (e) { path = head.slice(slash + 1); }
    return { tab: slash < 0 ? head : head.slice(0, slash), path, params };
  }
  function format(tab, path, params) {
    let h = "#" + tab;
    if (path) h += "/" + encodeURIComponent(path);
    const ps = (params || []).filter(([, v]) => v != null);
    if (ps.length) h += "?" + ps.map(([k, v]) => encodeURIComponent(k) + "=" + encodeURIComponent(v)).join("&");
    return h;
  }

  if (typeof document === "undefined") return { parse, format, PRIMARY };

  // ---- page part
  const pane = (tab) => document.querySelector(`.tabpane[data-tab="${tab}"]`);
  const controls = (tab) => {
    const p = pane(tab);
    return p ? [...p.querySelectorAll("select[id], input[id]")].filter((c) => !SKIP.has(c.id) && c.type !== "file" && c.type !== "button") : [];
  };
  const read = (c) => {
    if (c.type === "checkbox") return c.checked ? "1" : "0";
    if (c.tagName === "SELECT") { const o = c.selectedOptions[0]; return o ? o.dataset.key || o.value : ""; }
    return c.value;
  };
  function write(c, v) {
    if (read(c) === v) return false;
    if (c.type === "checkbox") c.checked = v === "1";
    else if (c.tagName === "SELECT") {
      const o = [...c.options].find((x) => (x.dataset.key || x.value) === v) || [...c.options].find((x) => x.value === v);
      if (!o) return false;
      c.value = o.value;
    } else c.value = v;
    c.dispatchEvent(new Event(c.tagName === "INPUT" && c.type !== "checkbox" ? "input" : "change", { bubbles: true }));
    return true;
  }
  const remember = (tab) => {
    if (defaults[tab]) return;
    defaults[tab] = {};
    controls(tab).forEach((c) => { defaults[tab][c.id] = read(c); });
  };

  // the address of what the tab shows now
  function hashFor(tab) {
    remember(tab);
    const prim = PRIMARY[tab];
    let path = "";
    if (custom[tab]) path = custom[tab].get() || "";
    else if (prim && document.getElementById(prim)) {
      const v = read(document.getElementById(prim));
      if (v !== defaults[tab][prim]) path = v;
    }
    const params = controls(tab).filter((c) => c.id !== prim && c.id in defaults[tab] && read(c) !== defaults[tab][c.id]).map((c) => [c.id, read(c)]);
    return format(tab, path, params);
  }

  let pending = null;
  // called by js/analyze.js when the address changes: draw the selection it names once the tab is ready
  function apply(tab, full, wait) {
    const r = parse("#" + full);
    const run = pending = Promise.resolve(wait).then(async () => {
      if (run !== pending) return;            // (a newer address came in)
      remember(tab);
      applying++;
      try {
        if (r.tab !== tab) return;            // (#secGates and the like: a section, nothing to pick)
        const prim = PRIMARY[tab];
        if (custom[tab]) await custom[tab].set(r.path);
        else if (prim && document.getElementById(prim)) write(document.getElementById(prim), r.path || defaults[tab][prim]);
        const given = new Map(r.params);
        controls(tab).forEach((c) => {
          if (c.id === prim || !(c.id in defaults[tab])) return;
          write(c, given.has(c.id) ? given.get(c.id) : defaults[tab][c.id]);
        });
      } finally { applying--; }
    });
    return run;
  }

  const current = () => { const p = document.querySelector(".tabpane:not([hidden])"); return p ? p.dataset.tab : null; };
  // the reader picked something: a new entry (or the same one, while typing)
  function note(replace) {
    if (applying) return;
    const tab = current();
    if (!tab || !defaults[tab]) return;
    const h = hashFor(tab);
    if (h === location.hash || (h === "#" + tab && !location.hash)) return;
    if (replace) history.replaceState(null, "", h); else history.pushState(null, "", h);
  }
  document.addEventListener("change", (e) => { if (e.target.closest && e.target.closest(".tabpane")) note(false); });
  // (typing in a text box only replaces the entry; selects fire input too, their change pushes)
  document.addEventListener("input", (e) => { if (e.target.closest && e.target.closest(".tabpane") && e.target.tagName === "INPUT" && /^(search|text|number)$/.test(e.target.type)) note(true); });
  // picks made by clicking (room list, player list, alliance rows): after the page has updated
  document.addEventListener("click", (e) => {
    const b = e.target.closest && e.target.closest(".tabpane button, .tabpane [data-route]");
    if (b && !applying) setTimeout(() => note(false), 0);      // (not the clicks apply makes itself)
  });

  // Room guide: the pressed room (data-key), written as its key ("cat:laser" or a design name)
  custom.rooms = {
    get() { const b = document.querySelector("#rgList .pickitem[aria-pressed=true]"); return b && b.dataset.key !== "cat:laser" ? b.dataset.key : ""; },
    set(v) {
      const want = v || "cat:laser";
      const find = () => [...document.querySelectorAll("#rgList .pickitem")].find((b) => b.dataset.key === want || b.dataset.key === "cat:" + want ||
        (b.querySelector("span") && b.querySelector("span").textContent.toLowerCase() === want.toLowerCase()));
      let b = find();
      if (!b && $("rgSearch").value) { $("rgSearch").value = ""; $("rgSearch").dispatchEvent(new Event("input")); b = find(); }
      if (b && b.getAttribute("aria-pressed") !== "true") b.click();
    },
  };
  return { parse, format, apply, hashFor, custom, PRIMARY };
})();
if (typeof module !== "undefined" && module.exports) module.exports = AnalyzeRoute;
