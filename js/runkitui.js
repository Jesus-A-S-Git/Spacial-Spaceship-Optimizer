"use strict";
// Optimizer page, run experience (loaded after js/app.js and js/results.js; the pure parts are in js/runkit.js):
//   * run advisor: before a run, a suggested run length for the hull and core count; after it, whether the final
//     clean-up finished, with Polish now (Find better edits on Best) and Clean up more (optionally automatic);
//   * done notice: the tab title shows the progress ("42% · ...") and "Done" when a run ends while the tab is in
//     the background, and an optional browser notification;
//   * batch queue: several runs one after another (other hulls, presets or seeds), kept in localStorage;
//   * run summary: a card at the end of each run (score, gain, time split, top score-term changes, top 100).
// js/app.js calls the hooks below through runHook(): started, merged, coreDone, ended.
const RunKitUI = (() => {
  const OPT_KEY = "shipOptimizerRunKit.v1";
  const LONG_RUN = 45;                       // seconds: a run this long gets the done notice
  const store = (() => { try { localStorage.getItem("x"); return localStorage; } catch (e) { return null; } })();
  const opts = (() => { try { return Object.assign({ autoPolish: false, notify: false }, JSON.parse((store && store.getItem(OPT_KEY)) || "{}")); } catch (e) { return { autoPolish: false, notify: false }; } })();
  const saveOpts = () => { try { if (store) store.setItem(OPT_KEY, JSON.stringify(opts)); } catch (e) { /* full: ignore */ } };
  const scoreOf = (l) => (l ? l.final_score ?? l.score : null);
  const signed = (v) => (v >= 0 ? "+" : "−") + Math.abs(v).toFixed(1);
  const tiles = () => RunAdvisor.tilesOf(hullRows());
  const hullName = (rows) => {
    const s = Hulls.count ? Hulls.byRows(rows)[0] : null;
    return s ? s.name : rows.join("\n") === DEFAULTS.hull ? "Sample hull" : `Custom hull ${rows[0] ? rows[0].length : 0} x ${rows.length}`;
  };

  // ---------------------------------------------------------------- Search tab: advice, after-run options, queue
  const searchSec = $("secSearch");
  const advice = el("div", { id: "runAdvice", class: "runadvice", role: "status" });
  const quick = $("quickTime").closest(".grid2");
  quick.after(advice);
  function refreshAdvice() {
    const t = tiles();
    if (!t) { advice.replaceChildren(); return; }
    const a = RunAdvisor.advice(t, wantedCores(), Math.max(0, +cfgState.search.time_limit || 0));
    const kids = [el("span", { text: a.text })];
    if (a.short || !(+cfgState.search.time_limit > 0)) {
      const b = el("button", { type: "button", class: "small", id: "adviceUse", text: `Use ${RunAdvisor.fmtSec(a.seconds)}` });
      b.onclick = () => { cfgState.search.time_limit = a.seconds; saveSettings(); buildSearch(); refreshAdvice(); };
      kids.push(" ", b);
    }
    advice.className = "runadvice" + (a.short ? " short" : "");
    advice.replaceChildren(...kids);
  }
  searchSec.addEventListener("click", (e) => { if (e.target.closest("#timeChips")) setTimeout(refreshAdvice, 0); });
  searchSec.addEventListener("change", () => setTimeout(refreshAdvice, 0));
  $("secAdvanced").addEventListener("change", () => setTimeout(refreshAdvice, 0));
  document.addEventListener("click", (e) => { if (e.target.closest("[data-tab='search']")) setTimeout(refreshAdvice, 0); });

  const afterBox = el("div", { class: "afterrun" });
  const mkCheck = (id, text, title) => {
    const i = el("input", { type: "checkbox", id });
    return [el("label", { class: "inline", title: title || "" }, i, document.createTextNode(" " + text)), i];
  };
  const [polishLab, polishChk] = mkCheck("autoPolish", "Polish the best layout after short runs",
    "When a run ends before its clean-up finished, run Find better edits on the Best layout at once");
  const [notifyLab, notifyChk] = mkCheck("notifyDone", "Tell me when a long run ends (browser notification)",
    "A notification when a run of 45 s or more (or the whole queue) ends while this tab is in the background. The browser asks once.");
  const notifyMsg = el("div", { class: "muted", id: "notifyMsg", role: "status" });
  polishChk.checked = !!opts.autoPolish;
  notifyChk.checked = !!opts.notify && typeof Notification !== "undefined" && Notification.permission === "granted";
  polishChk.onchange = () => { opts.autoPolish = polishChk.checked; saveOpts(); };
  notifyChk.onchange = async () => {
    notifyMsg.textContent = "";
    if (!notifyChk.checked) { opts.notify = false; saveOpts(); return; }
    if (typeof Notification === "undefined") {
      notifyChk.checked = false;
      notifyMsg.textContent = "This browser has no notifications. The tab title still says when a run is done.";
      return;
    }
    let p = Notification.permission;
    if (p === "default") { try { p = await Notification.requestPermission(); } catch (e) { p = "denied"; } }
    if (p !== "granted") {
      notifyChk.checked = false;
      notifyMsg.textContent = "Notifications are blocked for this site (allow them in the browser's site settings). The tab title still says when a run is done.";
    } else notifyMsg.textContent = "You will get a notification when a long run ends while this tab is in the background.";
    opts.notify = notifyChk.checked; saveOpts();
  };
  afterBox.append(el("h4", { text: "After the run" }), polishLab, notifyLab, notifyMsg);
  const startRow = $("startBtn2").closest(".toolbar");
  startRow.after(afterBox);

  // ---------------------------------------------------------------- done notice (tab title, notification)
  let titleMarked = false;
  function markTitle(text) {
    if (!(document.hidden || !document.hasFocus())) return;
    document.title = text;
    titleMarked = true;
  }
  const unmark = () => { if (titleMarked && !running) { document.title = BASE_TITLE; titleMarked = false; } };
  document.addEventListener("visibilitychange", () => { if (!document.hidden) unmark(); });
  window.addEventListener("focus", unmark);
  function notify(title, body) {
    if (!opts.notify || typeof Notification === "undefined" || Notification.permission !== "granted") return false;
    if (!(document.hidden || !document.hasFocus())) return false;
    try {
      const n = new Notification(title, { body, icon: "icons/icon-192.png", tag: "ship-optimizer-run" });
      n.onclick = () => { window.focus(); n.close(); };
      return true;
    } catch (e) { return false; }        // (some phones only notify through a service worker)
  }

  // ---------------------------------------------------------------- run summary card
  const card = el("div", { id: "runSummary", class: "runsum", role: "region", "aria-label": "Run summary", hidden: "" });
  $("progressText").after(card);
  let topShips = null;
  const loadTopShips = () => (topShips = topShips || fetch("data/top_ships.json").then((r) => (r.ok ? r.json() : null)).catch(() => null));
  let sumSeq = 0;
  function polishNow() {
    if (running) { setEditMsg("Wait until the search has ended, then press Polish now."); return; }
    if (!found.length) return;
    showLayout(found[0]);
    findEdits(EDIT_SECONDS_LONG);
    $("editsBox").scrollIntoView({ behavior: "smooth", block: "nearest" });
  }
  function cleanMore() {
    if (running || !found.length) return;
    showLayout(found[0]);
    startFromShown(true);
  }
  function stat(label, value, note, cls) {
    return el("div", { class: "rsstat" }, el("span", { class: "rslab", text: label }), el("b", { class: cls || "", text: value }), note ? el("span", { class: "muted rsnote", text: note }) : "");
  }
  function renderSummary(r, secs, how, best, cs, inQueue) {
    const seq = ++sumSeq;
    const k = r.kit;
    const start = k.start, s0 = scoreOf(start), s1 = scoreOf(best);
    const split = RunSummary.timeSplit(k.reports, secs, r.cleanupOnly);
    const kind = r.cleanupOnly ? "Clean-up" : r.fromLayout ? "Search from your layout" : "Search";
    const close = el("button", { type: "button", class: "small rsclose", text: "Close", "aria-label": "Close the run summary" });
    close.onclick = () => { card.hidden = true; };
    const head = el("div", { class: "rshead" }, el("b", { text: "Run summary" }),
      el("span", { class: "muted", text: ` ${kind}, ${fmtDur(secs)}` + (r.cleanupOnly ? "" : ` on ${k.cores} core${k.cores > 1 ? "s" : ""}`) + (how === "stopped" ? ", stopped" : how === "error" ? ", ended by an error" : "") + (inQueue ? ", from the queue" : "") }), close);
    const startWhat = k.startFrom === "layout" ? "the layout it started from" : k.startFrom === "resume" ? "earlier searches' best" : "the first layout found";
    const gain = s0 != null && s1 != null ? s1 - s0 : null;
    const timeNote = r.cleanupOnly ? "all of it clean-up, on 1 core" :
      `search ${fmtDur(split.search)} · clean-up ${fmtDur(split.cleanup)}` + (split.polishCore ? ` (and 1 core cleaned up the best layout in ${split.polishCore} round${split.polishCore > 1 ? "s" : ""})` : "");
    const grid = el("div", { class: "rsgrid" },
      stat("Best score", s1 != null ? s1.toFixed(1) : "-"),
      stat("Over the start", gain != null ? signed(gain) : "-", s0 != null ? `from ${s0.toFixed(1)} (${startWhat})` : "", gain > 0 ? "good" : ""),
      stat("Time", fmtDur(secs), timeNote));
    const v = RunAdvisor.verdict({ finished: cs.finished, proven: cs.proven, stopped: how !== "finished", noReport: !cs.reported && how === "finished", cleanupOnly: r.cleanupOnly, secs, tiles: tiles(), cores: k.cores });
    const verdict = el("div", { class: "rsverdict " + (v.ok ? "ok" : "warn"), id: "runVerdict" }, el("span", { text: v.text }));
    if (!v.ok && !inQueue && best) {
      const p = el("button", { type: "button", class: "small primary", id: "polishNow", text: "Polish now", title: `Find better edits on the Best layout (${EDIT_SECONDS_LONG} s)` });
      p.onclick = polishNow;
      const c = el("button", { type: "button", class: "small", id: "cleanMore", text: "Clean up more (1 min)", title: "Clean up this layout: the whole final clean-up on the Best layout for a minute" });
      c.onclick = cleanMore;
      verdict.append(el("span", { class: "toolbar tight rsbtns" }, p, c));
    }
    const terms = el("div", { class: "rsterms", id: "runTerms" });
    const top = el("div", { class: "rstop", id: "runTop" });
    card.replaceChildren(head, grid, verdict, terms, top);
    card.hidden = false;
    if (!best) return;
    // the biggest score-term changes since the start (the tool worker splits both scores)
    if (start && start !== best && !usableHere(start) && !usableHere(best)) {
      terms.replaceChildren(el("span", { class: "spinner", "aria-hidden": "true" }), el("span", { class: "muted", text: " Splitting the scores into their terms..." + toolBusyText() }));
      Results.details([start, best]).then(([a, b]) => {
        if (seq !== sumSeq) return;
        const ch = a && b ? RunSummary.termChanges(a.terms, b.terms, 3) : [];
        if (!ch.length) { terms.replaceChildren(el("p", { class: "muted", text: "The score terms did not change since the start." })); return; }
        const t = el("table", { class: "rstable" }, el("tr", {}, el("th", { text: "Biggest changes since the start" }), el("th", { class: "num", text: "Start" }), el("th", { class: "num", text: "Now" }), el("th", { class: "num", text: "Change" })));
        ch.forEach((c) => t.append(el("tr", {}, el("td", { text: c.term }), el("td", { class: "num", text: c.from.toFixed(1) }), el("td", { class: "num", text: c.to.toFixed(1) }),
          el("td", { class: "num " + (c.delta > 0 ? "good" : "bad"), text: signed(c.delta) }))));
        terms.replaceChildren(el("div", { class: "tablewrap" }, t));
      }).catch((e) => { if (seq === sumSeq) terms.replaceChildren(el("p", { class: "muted", text: "Could not split the scores: " + (e.message || e) })); });
    } else if (start === best) terms.replaceChildren(el("p", { class: "muted", text: "The best layout is still the one the run started from." }));
    // against the top-100 layouts on this hull (same measures as the Top 100 page's Your ship)
    const ids = hullShipIds();
    const ranks = new Set(Top100.layouts.filter((l) => ids.includes(l.ship_id)).map((l) => l.rank));
    if (!ranks.size || typeof ShipMeasures === "undefined" || foundSig !== setupSig()) {
      top.replaceChildren(el("p", { class: "muted", text: ranks.size ? "" : "No top-100 player uses this hull, so there is nothing to compare with." }));
      return;
    }
    const rowsAtEnd = hullRows();                 // the hull of this run (a queued run may change it before the data loads)
    loadTopShips().then((d) => {
      if (seq !== sumSeq) return;
      if (!d || !d.ships) { top.replaceChildren(); return; }
      const tops = [...ranks].map((rk) => d.ships[String(rk)]).filter(Boolean);
      let mine;
      try { mine = ShipMeasures.measure(RunSummary.measureLayout(best), rowsAtEnd); } catch (e) { top.replaceChildren(); return; }
      const rows = RunSummary.compareTop(mine, d.measures, tops);
      if (!rows.length) { top.replaceChildren(); return; }
      const f = RunSummary.fmtMeasure;
      const t = el("table", { class: "rstable" }, el("tr", {}, el("th", { text: `Against the ${tops.length} top-100 layout${tops.length > 1 ? "s" : ""} on this hull` }), el("th", { class: "num", text: "Yours" }), el("th", { class: "num", text: "Top median" }), el("th", { class: "num", text: "Top range" })));
      rows.forEach((x) => t.append(el("tr", {}, el("td", { text: x.label }), el("td", { class: "num", text: f(x.kind, x.v) }), el("td", { class: "num", text: f(x.kind, x.median) }), el("td", { class: "num", text: x.lo === x.hi ? f(x.kind, x.lo) : `${f(x.kind, x.lo)}-${f(x.kind, x.hi)}` }))));
      top.replaceChildren(el("div", { class: "tablewrap" }, t), el("p", { class: "muted", text: "Measured the way the Top 100 page's Your ship tab does (no score: the top players use other room lists)." }));
    });
  }

  // ---------------------------------------------------------------- batch queue
  let Q = RunQueue.load(store);
  let curId = null;                          // the queue item the search in progress belongs to
  let pauseAfter = false;
  const qBox = el("details", { class: "sub queuebox", id: "queueBox" });
  const qSum = el("summary", {});
  const qMsg = el("div", { class: "muted", id: "queueMsg", role: "status" });
  const qList = el("ol", { class: "queuelist", id: "queueList" });
  const lenSel = el("select", { id: "queueLen", "aria-label": "Run length" });
  const seedIn = el("input", { type: "text", id: "queueSeeds", placeholder: "e.g. 1, 2, 3", inputmode: "numeric", autocomplete: "off" });
  const presetBox = el("div", { class: "queuepresets", role: "group", "aria-label": "Presets to queue" });
  const addBtn = el("button", { type: "button", class: "small primary", id: "queueAdd", text: "Add to queue" });
  const runBtn = el("button", { type: "button", class: "small", id: "queueRun", text: "Run queue" });
  const pauseBtn = el("button", { type: "button", class: "small", id: "queuePause", text: "Pause after this run" });
  const cancelBtn = el("button", { type: "button", class: "small", id: "queueCancel", text: "Cancel queue" });
  const clearBtn = el("button", { type: "button", class: "small", id: "queueClear", text: "Clear finished" });
  const PRESET_KEYS = WEIGHT_GROUPS.flatMap(([, f]) => f.map(([k]) => k)).concat(["MIN_LIFTS", "MAX_LIFTS"]);
  const presetChoices = [{ id: "", name: "As set now", apply: null }].concat(typeof Presets !== "undefined" ? Presets.LIST.map((p) => ({ id: p.id, name: p.name, apply: (c) => Presets.apply(c, p, DEFAULTS, PRESET_KEYS) })) : []);
  presetChoices.forEach((p, i) => {
    const c = el("input", { type: "checkbox", value: p.id, id: "qp_" + (p.id || "now") });
    if (!i) c.checked = true;
    presetBox.append(el("label", { class: "inline" }, c, document.createTextNode(" " + p.name)));
  });
  function fillLen(fromSettings) {
    const cur = (!fromSettings && +lenSel.value) || Math.max(0, +cfgState.search.time_limit || 0) || RunAdvisor.suggest(tiles(), wantedCores()).seconds;
    const vals = [...new Set([10, 20].concat(RunAdvisor.CHOICES, cur > 0 ? [cur] : []))].sort((a, b) => a - b);
    lenSel.replaceChildren(...vals.map((v) => el("option", { value: String(v), text: RunAdvisor.fmtSec(v) })));
    lenSel.value = String(cur);
  }
  const lenLab = el("label", { for: "queueLen", text: "Each run" }), seedLab = el("label", { for: "queueSeeds", text: "Seeds (empty = as set now)" });
  qBox.append(qSum,
    el("p", { class: "muted", text: "Queue several runs to run one after another: pick another hull (or room list) and add it, or add this one with other presets or seeds. Each run's best layout goes to Search history and stays in the list below. The queue is kept in this browser: after a reload it waits for you to resume it." }),
    el("div", { class: "grid2 queueform" }, lenLab, lenSel, seedLab, seedIn),
    el("div", { class: "muted", text: "Presets (each one is a run):" }), presetBox,
    el("div", { class: "toolbar tight" }, addBtn, runBtn, pauseBtn, cancelBtn, clearBtn), qMsg, qList);
  afterBox.after(qBox);
  qBox.addEventListener("toggle", () => { if (qBox.open && !Q.running) fillLen(true); });

  const saveQ = () => { const m = RunQueue.save(store, Q); if (m) qMsg.textContent = m; };
  const statusText = { waiting: "waiting", running: "running", done: "done", stopped: "stopped", failed: "failed" };
  function renderQueue() {
    const w = RunQueue.waiting(Q), tot = RunQueue.totalSeconds(Q);
    qSum.textContent = "Batch queue" + (Q.items.length ? ` (${w} waiting${Q.running ? ", running" : ""}${tot ? `, about ${fmtDur(tot)}` : ""})` : "");
    runBtn.disabled = Q.running || !w;
    addBtn.disabled = Q.running;             // (the settings on screen are the running queue's, not yours)
    addBtn.title = Q.running ? "Pause or cancel the queue to add runs: while it runs, the settings are the queued run's" : "";
    runBtn.textContent = Q.items.some((it) => it.status !== "waiting") && w ? "Resume queue" : "Run queue";
    pauseBtn.hidden = !Q.running;
    pauseBtn.textContent = pauseAfter ? "Pausing after this run" : "Pause after this run";
    pauseBtn.disabled = pauseAfter;
    cancelBtn.hidden = !Q.running;
    clearBtn.hidden = !Q.items.some((it) => !["waiting", "running"].includes(it.status));
    qList.replaceChildren(...Q.items.map((it, i) => {
      const btns = [];
      const b = (text, label, fn, dis) => { const x = el("button", { type: "button", class: "small", text, "aria-label": label }); x.onclick = fn; if (dis) x.disabled = true; btns.push(x); return x; };
      if (it.status === "waiting") {
        b("↑", `Move ${it.label} up`, () => { RunQueue.move(Q, it.id, -1); saveQ(); renderQueue(); focusRow(it.id, 0); }, !i || Q.items[i - 1].status === "running");
        b("↓", `Move ${it.label} down`, () => { RunQueue.move(Q, it.id, 1); saveQ(); renderQueue(); focusRow(it.id, 1); }, i === Q.items.length - 1);
      }
      if (it.result && it.result.layout) b("Open", `Open the best layout of ${it.label} as a tab`, () => openResult(it));
      if (["stopped", "failed", "done"].includes(it.status)) b("Again", `Queue ${it.label} again`, () => { RunQueue.retry(Q, it.id); saveQ(); renderQueue(); });
      if (it.status !== "running") b("Remove", `Remove ${it.label} from the queue`, () => { RunQueue.remove(Q, it.id); saveQ(); renderQueue(); });
      const res = it.result ? ` · score ${it.result.score.toFixed(0)}` + (it.result.finished ? "" : ", clean-up unfinished") : it.error ? ` · ${it.error}` : "";
      return el("li", { class: "q-" + it.status, "data-id": String(it.id) },
        el("span", { class: "qstat", text: statusText[it.status] }), el("span", { class: "qlabel" }, el("b", { text: it.label }), el("span", { class: "muted", text: res })),
        el("span", { class: "qbtns" }, ...btns));
    }));
  }
  function focusRow(id, which) {
    const li = qList.querySelector(`li[data-id="${id}"]`);
    const bs = li ? [...li.querySelectorAll("button")] : [];
    const b = bs[which] && !bs[which].disabled ? bs[which] : bs.find((x) => !x.disabled);
    if (b) b.focus();
  }
  function openResult(it) {
    const r = it.result;
    if (!r || !r.layout || typeof Results === "undefined") return;
    Results.openEntry({ layout: r.layout, sig: r.sig, scoreSig: r.scoreSig, hull: r.hull, rooms: r.rooms, armor: r.armor, kind: "queued run", t: r.t, hullName: r.hullName });
  }
  addBtn.onclick = () => {
    const p = RunQueue.parseSeeds(seedIn.value);
    if (p.error) { qMsg.textContent = p.error; seedIn.focus(); return; }
    const chosen = presetChoices.filter((c) => presetBox.querySelector(`#qp_${c.id || "now"}`).checked);
    if (!chosen.length) { qMsg.textContent = "Tick at least one preset (As set now is the settings as they are)."; return; }
    const problem = preflight();
    if (problem) { qMsg.textContent = "Not added: " + problem; return; }
    const base = clone(cfgState);
    const items = RunQueue.expand(base, { seconds: +lenSel.value || 60, seeds: p.seeds, presets: chosen.map((c) => (c.apply ? c : null)), hullName: hullName(hullRows()) });
    let n = 0;
    for (const it of items) { if (!RunQueue.add(Q, it)) break; n++; }
    saveQ(); renderQueue();
    qMsg.textContent = n < items.length ? `Added ${n} of ${items.length} runs: the queue holds at most ${RunQueue.MAX}.` : `Added ${n} run${n > 1 ? "s" : ""} to the queue.` + (Q.running ? "" : " Press Run queue to start.");
  };
  // the page's settings for a queued run (and back to the user's own afterwards), as Load settings file does
  function applyCfg(cfg) {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(cfg)); } catch (e) { /* blocked: below */ }
    cfgState = loadSettings();
    if (cfgState.hull !== cfg.hull) cfgState = Object.assign(clone(DEFAULTS), clone(cfg));
    saveSettings(); buildAll(); buildTopUi(); buildPlanner(); updateTopNote(); updateStyleNote(); updateHullBadge(); markBuildChip(); updateSteps(); updateSavedNote();
    refreshAdvice();
  }
  function restoreUser() {
    if (!Q.userCfg) return;
    applyCfg(Q.userCfg);
    $("resume").checked = !!Q.userResume && !$("resume").disabled;
    Q.userCfg = null;
  }
  function runQueue() {
    if (running) { qMsg.textContent = "A search is running: wait until it ends (or stop it), then run the queue."; return; }
    if (!RunQueue.waiting(Q)) return;
    if (!Q.userCfg) { Q.userCfg = clone(cfgState); Q.userResume = $("resume").checked; }
    Q.running = true; pauseAfter = false;
    saveQ();
    qMsg.textContent = "";
    nextRun();
  }
  function nextRun() {
    const it = RunQueue.next(Q);
    if (!it || !Q.running) { endQueue(!it); return; }
    applyCfg(Object.assign(clone(it.cfg), { search: Object.assign({}, it.cfg.search, { time_limit: it.seconds }) }));
    $("resume").checked = false;              // each queued run starts from scratch (its own seed and preset)
    RunQueue.setStatus(Q, it.id, "running");
    curId = it.id;
    saveQ(); renderQueue();
    start();
    if (!running) {                           // the settings do not make a valid run (preflight): next one
      RunQueue.setStatus(Q, it.id, "failed", { error: ($("errorBox").textContent || "could not start").slice(0, 200) });
      curId = null;
      saveQ(); renderQueue();
      setTimeout(nextRun, 50);
    }
  }
  function endQueue(allDone) {
    const wasRunning = Q.running;
    Q.running = false; curId = null; pauseAfter = false;
    restoreUser();
    saveQ(); renderQueue();
    if (!wasRunning) return;
    const done = Q.items.filter((it) => it.status === "done").length;
    qMsg.textContent = allDone ? `Queue finished: ${done} run${done !== 1 ? "s" : ""} done. Your own settings are back; open a run's layout from the list or from Search history.`
      : "Queue paused. Your own settings are back; Resume queue goes on with the waiting runs.";
    if (allDone) {
      const best = Q.items.filter((it) => it.result).sort((a, b) => b.result.score - a.result.score)[0];
      markTitle(RunTitle.done(best ? best.result.score : null, BASE_TITLE));
      notify("Ship Optimizer: queue finished", `${done} run${done !== 1 ? "s" : ""} done` + (best ? `, best ${best.label} (score ${best.result.score.toFixed(0)})` : "") + ".");
    }
  }
  pauseBtn.onclick = () => { pauseAfter = true; renderQueue(); qMsg.textContent = "The queue pauses when this run ends."; };
  cancelBtn.onclick = () => {
    if (!Q.running) return;
    const id = curId;
    Q.running = false; curId = null;
    if (running && id != null) {
      RunQueue.setStatus(Q, id, "stopped", { error: "cancelled" });
      stop("Queue cancelled.");
    }
    endQueue(false);
    qMsg.textContent = "Queue cancelled. Your own settings are back; the runs not done yet still wait in the list.";
  };
  clearBtn.onclick = () => { RunQueue.clearFinished(Q); saveQ(); renderQueue(); qMsg.textContent = ""; };
  runBtn.onclick = runQueue;
  function queueRunEnded(r, secs, how, best, cs) {
    const id = r.kit.queueId;
    if (id == null || id !== curId) return false;
    curId = null;
    const it = RunQueue.find(Q, id);
    if (it && best) {
      const l = Object.assign({}, best); delete l.legend;
      it.result = { score: scoreOf(best), secs: Math.round(secs), t: Date.now(), finished: cs.finished, hullName: hullName(hullRows()), sig: r.sig, scoreSig: foundScoreSig,
        hull: hullRows(), rooms: cfgState.rooms.filter((x) => (x.count || 0) > 0).map((x) => clone(x)), armor: cfgState.settings.ARMOR_COUNT, layout: l };
    }
    if (it) { it.status = how === "finished" ? "done" : how === "error" ? "failed" : "stopped"; if (how === "error") it.error = "engine error"; }
    if (how === "stopped") {                 // Stop pressed (or the settings changed): the queue waits
      if (Q.running) endQueue(false);
      saveQ(); renderQueue();
      return true;
    }
    saveQ(); renderQueue();
    if (pauseAfter) { endQueue(false); return true; }
    if (Q.running) {
      const left = RunQueue.waiting(Q);
      if (left) markTitle(RunTitle.done(scoreOf(best), BASE_TITLE, left));
      setTimeout(() => {
        if (!running) { nextRun(); return; }
        // a search started by hand in the gap: pause the queue without touching the settings that search runs with
        Q.running = false; curId = null; pauseAfter = false; saveQ(); renderQueue();
        qMsg.textContent = "Queue paused: a search was started by hand. Resume queue goes on with the waiting runs.";
      }, how === "error" ? 1500 : 300);
    }
    return true;
  }

  // after a reload: the run in flight is gone; a running queue waits for Resume, with the user's settings back
  const rec = RunQueue.recover(Q);
  if (rec.paused || (Q.userCfg && !Q.running)) {
    if (Q.userCfg) { applyCfg(Q.userCfg); if (Q.userResume && !$("resume").disabled) $("resume").checked = true; Q.userCfg = null; }
    saveQ();
    if (rec.paused) {
      const n = RunQueue.waiting(Q);
      const res = el("button", { type: "button", class: "linkbtn", id: "queueResumeNote", text: "Resume the queue" });
      res.onclick = () => { $("shareNote").hidden = true; showTab("search"); qBox.open = true; runQueue(); };
      const sn = $("shareNote");
      sn.className = "note";
      sn.replaceChildren(document.createTextNode(`Your batch queue was paused by the reload: ${n} run${n !== 1 ? "s" : ""} waiting (the run that was going on starts again from the beginning). `), res);
      sn.hidden = false;
      qBox.open = true;
    }
  }

  // ---------------------------------------------------------------- hooks (called by js/app.js)
  let shownAtStart = null;                   // the layout on screen when Start was pressed (Search from / Clean up this layout)
  function starting(l) { shownAtStart = l || null; }
  function started(r) {
    const mineShown = shownAtStart;
    shownAtStart = null;
    r.kit = {
      reports: [], cores: pool.length || 1, queueId: Q.running ? curId : null,
      start: r.fromLayout ? mineShown : found.length ? found[0] : null,
      startFrom: r.fromLayout ? "layout" : found.length ? "resume" : "first",
    };
    card.hidden = true;
    titleMarked = false;
  }
  function merged(r) { if (r.kit && !r.kit.start && found.length) r.kit.start = found[0]; }
  function coreDone(r, m) { if (r && r.kit) r.kit.reports.push({ round: r.round, reason: m.reason, cleanup: m.cleanup || null }); }
  function ended(r, secs, how) {
    if (!r || !r.kit || r.kit.ended) return;
    r.kit.ended = true;
    // (app.js sets the page idle right after this hook: the rest runs once it has)
    setTimeout(() => afterRun(r, secs, how), 0);
  }
  function afterRun(r, secs, how) {
    const best = found.length && foundSig === r.sig ? found[0] : null;
    const cs = best ? RunSummary.cleanupState(r.kit.reports, best.score) : { finished: false, proven: false, reported: false };
    const inQueue = r.kit.queueId != null;
    if (best || how !== "error") renderSummary(r, secs, how, best, cs, inQueue && Q.running);
    const queued = inQueue && queueRunEnded(r, secs, how, best, cs);
    if (queued && Q.running) return;          // the next queued run starts; the done notice comes at the queue's end
    if (how === "finished" && best) {
      if (!queued) markTitle(RunTitle.done(scoreOf(best), BASE_TITLE));
      if (secs >= LONG_RUN && !queued) notify("Ship Optimizer: run finished", `Best score ${scoreOf(best).toFixed(1)} on ${hullName(hullRows())}. ` + (cs.finished ? "The clean-up finished." : "The clean-up did not finish: Polish now can still gain."));
      if (opts.autoPolish && !queued && RunAdvisor.shouldAutoPolish({ finished: cs.finished, stopped: false, cleanupOnly: r.cleanupOnly, secs, tiles: tiles(), cores: r.kit.cores })) {
        const v = $("runVerdict");
        if (v) v.append(el("div", { class: "muted", text: "Polishing the Best layout now (Polish the best layout after short runs is on)." }));
        polishNow();
      }
    }
  }

  fillLen();
  refreshAdvice();
  renderQueue();
  // the ship list loads after this file: hull names and sizes in the advice then
  Hulls.load(false).then(() => { refreshAdvice(); renderQueue(); }).catch(() => null);
  return { starting, started, merged, coreDone, ended, refreshAdvice, _test: { queue: () => Q, runQueue, polishNow, notify, markTitle } };
})();
