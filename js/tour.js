"use strict";
// Optimizer page help (loaded last; uses app.js's $, el and showTab):
//   * a short guided tour on the first visit: a card per step next to the part of the page it is about. It does not
//     block the page. Closing it (or finishing it) is remembered, so it never opens by itself again;
//     "Take the tour" under the page title opens it again;
//   * a keyboard shortcut sheet ("?") and the shortcuts themselves, for the main actions.
const Tour = (() => {
  const KEY = "shipOptimizerTour.v1";      // "done" once the tour was closed or finished
  const seen = () => { try { return localStorage.getItem(KEY) === "done"; } catch (e) { return true; } };
  const markSeen = () => { try { localStorage.setItem(KEY, "done"); } catch (e) { /* storage blocked */ } };
  const visible = (n) => !!n && n.getClientRects().length > 0 && !n.closest("[hidden]");
  const currentTab = () => { const b = document.querySelector("#paneTabs .active"); return b ? b.dataset.tab : "hull"; };

  // ------------------------------------------------------------ the tour
  const STEPS = [
    { target: "#steps", title: "Three steps", text: "Pick your hull, choose your rooms, then start the search. Each step gets a tick when it is done." },
    { tab: "hull", target: "#shipSearch", title: "1. Pick your hull", text: "Type your ship's name, click it in the list, then press Use this hull. Its ship level decides which rooms you can build." },
    { tab: "rooms", target: "#planner", title: "2. Choose your rooms", text: "Pick a weapon setup and press Recommend rooms, then Use these rooms. You can edit the list below it." },
    { tab: "search", target: "#timeChips", title: "3. Start the search", text: "Pick how long and press Start search. The best layout shows up on the left (above on a phone) and gets better while it runs." },
    { target: () => (visible($("layoutWrap")) ? "#ovBar" : "section.results"), title: "Read the result",
      text: "Copy coordinates gives the room positions to build in the game. Show: colours each room by walking time, armor or cut-off routes. On a phone, tap a room for its numbers." },
    { tab: "advanced", target: "#presetBox", title: "Presets", text: "One click sets the weights for a goal, such as Max armor or Short walks. What differs from the defaults lists every setting you changed." },
    { tab: "projects", target: "#secProjects .projform", title: "Projects", text: "Save the hull, rooms, settings, your own layout tabs and notes under a name. Keep several ships, and export them to a file." },
    { target: "#helpRow", title: "Help any time", text: "Open this tour again here. Press ? for the keyboard shortcuts." },
  ];
  let step = -1, tabBefore = null, card = null, ring = null;
  function build() {
    ring = el("div", { class: "tourring", "aria-hidden": "true" });
    card = el("div", { class: "tourcard", role: "dialog", "aria-modal": "false", "aria-labelledby": "tourTitle", "aria-describedby": "tourText", tabindex: "-1" });
    card.addEventListener("keydown", (e) => {
      if (e.key === "Escape") { e.preventDefault(); close(); }
      else if (e.key === "ArrowRight" && !e.target.matches("input, textarea")) { e.preventDefault(); go(step + 1); }
      else if (e.key === "ArrowLeft" && !e.target.matches("input, textarea")) { e.preventDefault(); go(step - 1); }
    });
    document.body.append(ring, card);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, { passive: true });
  }
  function targetOf(s) {
    const sel = typeof s.target === "function" ? s.target() : s.target;
    return document.querySelector(sel);
  }
  function place() {
    if (step < 0 || !card) return;
    const t = targetOf(STEPS[step]);
    const phone = window.innerWidth <= 600;
    if (!visible(t)) { ring.hidden = true; } else {
      const r = t.getBoundingClientRect();
      ring.hidden = false;
      Object.assign(ring.style, { left: r.left - 6 + "px", top: r.top - 6 + "px", width: r.width + 12 + "px", height: r.height + 12 + "px" });
      if (!phone) {
        const cw = card.offsetWidth, ch = card.offsetHeight, vw = document.documentElement.clientWidth, vh = window.innerHeight;
        let top = r.bottom + 14;
        if (top + ch > vh - 8) top = r.top - ch - 14;
        if (top < 8) top = Math.max(8, vh - ch - 8);
        const left = Math.min(Math.max(8, r.left), vw - cw - 8);
        Object.assign(card.style, { left: left + "px", top: top + "px" });
      }
    }
    card.classList.toggle("phone", phone);
    if (phone) { card.style.left = ""; card.style.top = ""; }
  }
  function go(i) {
    if (i >= STEPS.length) { close(); return; }
    if (i < 0) i = 0;
    step = i;
    const s = STEPS[i];
    if (s.tab) showTab(s.tab);
    const t = targetOf(s);
    const back = el("button", { type: "button", class: "small", text: "Back" });
    back.disabled = i === 0;
    back.onclick = () => go(step - 1);
    const next = el("button", { type: "button", class: "small primary", text: i === STEPS.length - 1 ? "Done" : "Next" });
    next.onclick = () => go(step + 1);
    const x = el("button", { type: "button", class: "small icon tourx", text: "×", title: "Close the tour (it will not open by itself again)", "aria-label": "Close the tour" });
    x.onclick = close;
    card.replaceChildren(
      el("div", { class: "tourhead" }, el("b", { id: "tourTitle", text: s.title }), el("span", { class: "muted", text: `${i + 1} of ${STEPS.length}` }), x),
      el("p", { id: "tourText", text: s.text }),
      el("div", { class: "toolbar tight" }, back, next, el("button", { type: "button", class: "linkbtn", text: "Skip the tour" })));
    card.querySelector(".linkbtn").onclick = close;
    card.hidden = false;
    if (visible(t)) {
      const r = t.getBoundingClientRect();
      // keep the step's part of the page in view (on a phone, above the card at the bottom)
      if (r.top < 60 || r.bottom > window.innerHeight * (window.innerWidth <= 600 ? 0.55 : 0.85)) t.scrollIntoView({ block: window.innerWidth <= 600 ? "start" : "center" });
    }
    place();
    requestAnimationFrame(place);
    next.focus({ preventScroll: true });
  }
  function start() {
    if (step >= 0) return;          // already open: keep the tab it came from
    if (!card) build();
    hideKeys();
    tabBefore = currentTab();
    go(0);
  }
  function close() {
    if (step < 0) return;
    step = -1;
    markSeen();
    card.hidden = true; ring.hidden = true;
    if (tabBefore) showTab(tabBefore);
    const b = $("tourBtn"); if (b) b.focus({ preventScroll: true });
  }

  // ------------------------------------------------------------ keyboard shortcuts
  const KEYS = [
    ["?", "Show this list"],
    ["1 2 3 4 5", "Settings tabs: Hull, Rooms, Search, Advanced, Projects"],
    ["/", "Find your ship (Hull tab)"],
    ["s", "Start the search"], ["x", "Stop the search"],
    ["[  ]", "Previous / next layout tab"],
    ["o", "Next overlay on the picture (Rooms, Walking time, Armor, Cut-off)"],
    ["z", "Zoom the picture in or out"],
    ["c", "Copy coordinates"], ["e", "Find better edits"], ["i", "Import a layout"],
    ["Ctrl+S", "Save the project (the open one, else a new one)"],
    ["h", "Take the tour"], ["Esc", "Close this list or the tour"],
  ];
  let sheet = null;
  function buildKeys() {
    sheet = el("dialog", { class: "keysheet", "aria-labelledby": "keysTitle" });
    const t = el("table", {});
    KEYS.forEach(([k, what]) => t.append(el("tr", {}, el("td", {}, ...k.split(/\s+/).filter(Boolean).map((x) => el("kbd", { text: x }))), el("td", { text: what }))));
    const x = el("button", { type: "button", class: "small", text: "Close" });
    x.onclick = hideKeys;
    sheet.append(el("h3", { id: "keysTitle", text: "Keyboard shortcuts" }), t,
      el("p", { class: "muted", text: "Shortcuts work when you are not typing in a box. A shortcut for a button that is not shown does nothing." }),
      el("div", { class: "toolbar tight" }, x));
    sheet.addEventListener("click", (e) => { if (e.target === sheet) hideKeys(); });   // a click outside the box
    document.body.append(sheet);
  }
  function showKeys() {
    if (!sheet) buildKeys();
    if (sheet.open) return;
    if (typeof sheet.showModal === "function") sheet.showModal(); else sheet.setAttribute("open", "");
    sheet.querySelector("button").focus();
  }
  function hideKeys() {
    if (!sheet || !sheet.open) return;
    if (typeof sheet.close === "function") sheet.close(); else sheet.removeAttribute("open");
  }
  let toastTimer = null;
  function toast(text) {
    let t = $("keyToast");
    if (!t) { t = el("div", { id: "keyToast", class: "keytoast", role: "status" }); document.body.append(t); }
    t.textContent = text; t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, 2200);
  }
  // press a page button if it is there and usable
  function press(id, what) {
    const b = typeof id === "string" ? $(id) : id;
    if (b && !b.disabled && visible(b)) { b.click(); return true; }
    toast(`${what}: not available right now.`);
    return false;
  }
  function stepButtons(boxId, attr) {
    return [...$(boxId).querySelectorAll("button")].filter((b) => visible(b) && (!attr || b.hasAttribute(attr)));
  }
  function cycle(list, dir, what) {
    if (list.length < 2) { toast(`${what}: only one to show.`); return; }
    const k = list.findIndex((b) => b.getAttribute("aria-pressed") === "true" || b.classList.contains("active"));
    list[(k + dir + list.length) % list.length].click();
  }
  const TABS = ["hull", "rooms", "search", "advanced", "projects"];
  function onKey(e) {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === "s" || e.key === "S")) {
      if (typeof ProjectsUI === "undefined" || !ProjectsUI) return;
      e.preventDefault();
      const p = ProjectsUI.quickSave();
      toast(p ? `Saved the project "${p.name}".` : "Could not save the project (see the Projects tab).");
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
    const t = e.target;
    if (t && t.closest && t.closest("input, textarea, select, [contenteditable=''], [contenteditable='true']")) return;
    if (sheet && sheet.open) { if (e.key === "?") { e.preventDefault(); hideKeys(); } return; }
    if (step >= 0 && card.contains(t)) return;        // the tour card has its own keys
    const k = e.key;
    let done = true;
    if (k === "?") showKeys();
    else if (/^[1-5]$/.test(k)) showTab(TABS[+k - 1], window.innerWidth <= 960);
    else if (k === "/") { showTab("hull"); $("shipSearch").focus(); }
    else if (k === "s") press("startBtn", "Start search");
    else if (k === "x") press("stopBtn", "Stop");
    else if (k === "[" || k === "]") { if (visible($("altTabs"))) cycle(stepButtons("altTabs"), k === "]" ? 1 : -1, "Layout tabs"); else toast("No layouts yet."); }
    else if (k === "o") { if (visible($("ovBar"))) cycle(stepButtons("ovBar", "data-ov"), 1, "Overlays"); else toast("No layout picture yet."); }
    else if (k === "z") press("zoomBtn", "Zoom");
    else if (k === "c") press("copyCoords", "Copy coordinates");
    else if (k === "e") press("editsBtn", "Find better edits");
    else if (k === "i") press(visible($("importBtn")) ? "importBtn" : "importBtn2", "Import a layout");
    else if (k === "h") start();
    else done = false;
    if (done) e.preventDefault();
  }
  document.addEventListener("keydown", onKey);

  // ------------------------------------------------------------ help links, first visit
  const row = el("div", { class: "helprow", id: "helpRow" },
    el("button", { type: "button", class: "linkbtn", id: "tourBtn", text: "Help: take the tour" }),
    el("button", { type: "button", class: "linkbtn", id: "keysBtn", text: "Keyboard shortcuts (?)" }));
  const intro = document.querySelector("header > p");
  (intro || document.querySelector("header")).after(row);
  $("tourBtn").onclick = start;
  $("keysBtn").onclick = showKeys;
  // first visit: open by itself once the page settled, unless the visit opens a shared layout or a ship from the Top 100 page
  const linked = /[#&]layout=/.test(location.hash) || /[?&](ship|build)=/.test(location.search);
  if (!seen() && !linked) setTimeout(() => { if (!seen() && step < 0) start(); }, 900);
  return { start, close, showKeys, hideKeys, STEPS, KEYS, get step() { return step; } };
})();
