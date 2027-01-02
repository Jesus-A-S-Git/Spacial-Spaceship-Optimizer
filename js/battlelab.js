"use strict";
// Ship vs ship page, part two: the tournament, the loadout tuner and the model rules / sensitivity panels.
// The logic is in js/battletour.js and js/battletune.js; the fights run in a pool of js/battleworker.js workers
// (on the page, in short slices, where workers cannot start, e.g. a page opened from a file).
// Waits for js/battle.js to load the ships (the "battleready" event, window.BattlePage).
(() => {
  const $ = (id) => document.getElementById(id);
  const { el, pct } = Util;
  const P1 = (v) => (v == null || !isFinite(v) ? "-" : (100 * v).toFixed(1) + "%");
  const pts = (v) => (v == null || !isFinite(v) ? "-" : (v >= 0 ? "+" : "-") + Math.abs(100 * v).toFixed(1));
  const RATE0 = 2500;               // fights per second per worker, until a run measures it
  let rate = RATE0;
  let page = null;                   // window.BattlePage

  // ---------------------------------------------------------------- worker pool
  const size = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1));
  let pool = null, jobSeq = 0, current = null;
  function makePool() {
    if (pool) return pool;
    pool = [];
    try {
      for (let i = 0; i < size; i++) {
        const w = new Worker("js/battleworker.js");
        w.postMessage({ type: "init", rooms: page.roomsJson, powerRatio: page.analysis && page.analysis.recommend && page.analysis.recommend.power_ratio });
        pool.push(w);
      }
    } catch (e) { pool.forEach((w) => w.terminate()); pool = []; }
    return pool;
  }
  // a stopped job's promise is rejected, so whichever panel started it puts its own buttons back
  function stopPool(why) {
    if (current) { const j = current; current = null; j.cancelled = true; if (j.reject) j.reject(new Error(why || "cancelled")); }
    if (pool) pool.forEach((w) => w.terminate());
    pool = null;
  }
  // run tasks over ships; onDone(tid, out) per task; resolves when every task is done (rejects on an error)
  // (a task may carry its own assumption values in task.consts; else the page's values are used)
  function runJob(ships, tasks, onDone) {
    if (current) stopPool("another run was started");
    const job = { id: ++jobSeq, cancelled: false, t0: performance.now() };
    current = job;
    const consts = Object.fromEntries(BattleTune.ASSUMPTIONS.map((a) => [a.key, BattleModel.constants[a.key]]));
    const epa = page.edgesPerArmor;
    return new Promise((resolve, reject) => {
      job.reject = reject;
      let next = 0, left = tasks.length;
      if (!left) { resolve(job); return; }
      const finish = (tid, out) => { if (job.cancelled) return; onDone(tid, out); if (--left === 0) { current = null; resolve(job); } };
      const ws = makePool();
      if (!ws.length) {            // no workers: on the page, in slices
        const step = () => {
          if (job.cancelled) return;
          const t0 = performance.now();
          while (next < tasks.length && performance.now() - t0 < 40) {
            const tid = next++;
            try { finish(tid, BattleTune.withConsts(tasks[tid].consts || consts, () => BattleTune.runTask(ships, epa, tasks[tid]))); } catch (e) { job.cancelled = true; reject(e); return; }
          }
          if (next < tasks.length) setTimeout(step, 0);
        };
        setTimeout(step, 0);
        return;
      }
      const give = (w) => { if (next < tasks.length && !job.cancelled) { const tid = next++; w.postMessage({ type: "task", job: job.id, tid, task: tasks[tid], consts: tasks[tid].consts || consts }); } };
      ws.forEach((w) => {
        w.onmessage = (e) => {
          const m = e.data;
          if (job.cancelled || (m.job != null && m.job !== job.id)) return;
          if (m.type === "error") { stopPool(); reject(new Error(m.message)); return; }
          if (m.type === "done") { finish(m.tid, m.out); give(w); }
        };
        w.onerror = (e) => { e.preventDefault(); stopPool(); reject(new Error("the fight worker stopped")); };
        w.postMessage({ type: "ships", job: job.id, ships, epa });
        give(w);
      });
    });
  }
  const workers = () => (pool && pool.length) || size;
  const secs = (fights) => Math.max(1, Math.round(fights / (rate * workers())));
  const learnRate = (fights, job) => { const s = (performance.now() - job.t0) / 1000; if (s > 3) rate = Math.max(300, fights / s / workers()); };   // short runs are mostly start-up
  const busy = (on, btn, cancel) => { $(btn).hidden = on; $(cancel).hidden = !on; };

  // ---------------------------------------------------------------- tournament
  const entrants = [];               // {key, name, ship}
  const MAX_ENTRANTS = 120;
  let tourRes = null, pasteSeq = 0, ownList = [];
  const topIds = () => page.layouts.map((l) => "r" + l.rank);
  function addEntrant(key, name, ship) {
    if (!ship || entrants.some((e) => e.key === key)) return false;
    if (entrants.length >= MAX_ENTRANTS) { $("tourMsg").textContent = `At most ${MAX_ENTRANTS} ships.`; return false; }
    entrants.push({ key, name, ship });
    return true;
  }
  const addTop = (id) => { const s = page.ships.get(id); return s && addEntrant(id, `${s.label} (${s.ship})`, s); };
  function renderEntrants() {
    const n = entrants.length, pairs = n * (n - 1) / 2, per = +$("tourN").value, fights = pairs * per;
    $("tourList").replaceChildren(...entrants.map((e, k) => {
      const b = el("button", { type: "button", class: "chipx", "aria-label": "Remove " + e.name, text: "\u00d7" });
      b.onclick = () => { entrants.splice(k, 1); renderEntrants(); };
      return el("span", { class: "chip entrant" }, el("span", { text: e.name }), b);
    }));
    $("tourEst").textContent = n < 2 ? "Add at least two ships." :
      `${n} ships, ${pairs} pairs, ${fights.toLocaleString("en")} fights: about ${secs(fights)} s with ${workers()} worker${workers() > 1 ? "s" : ""}.`;
    $("tourBtn").disabled = n < 2;
  }
  function fillTopPick() {
    const q = $("tourFind").value.trim().toLowerCase();
    const opts = page.layouts.filter((l) => !q || `#${l.rank} ${l.name} ${l.ship_name}`.toLowerCase().includes(q) || String(l.rank) === q.replace(/^#/, ""))
      .map((l) => el("option", { value: "r" + l.rank, text: `#${l.rank} ${l.name} - ${l.ship_name}` }));
    $("tourPick").replaceChildren(...opts);
  }
  function fillOwn() {
    let store = null;
    try { store = window.localStorage; } catch (e) { store = null; }
    ownList = store ? BattleTour.ownLayouts(store) : [];
    const sel = $("tourOwn"), groups = new Map();
    if (page.mine) groups.set("Room list", [el("option", { value: "mine", text: "My build (optimizer room list, armor spread evenly)" })]);
    ownList.forEach((o, k) => (groups.get(o.group) || groups.set(o.group, []).get(o.group)).push(el("option", { value: String(k), text: o.label })));
    sel.replaceChildren(...[...groups].map(([g, opts]) => el("optgroup", { label: g }, ...opts)));
    const none = !groups.size;
    sel.disabled = $("tourOwnAdd").disabled = none;
    $("tourOwnNote").textContent = none ? "No layouts of yours in this browser yet: own tabs, projects and search history of the optimizer page show up here." :
      `${ownList.length + (page.mine ? 1 : 0)} of yours found in this browser.`;
  }
  function addOwn() {
    const v = $("tourOwn").value;
    if (v === "mine") { if (addEntrant("mine", "My build", page.mine)) renderEntrants(); return; }
    const o = ownList[+v];
    if (!o) return;
    if (addEntrant("own:" + o.key, o.label, BattleModel.fromLayout(o.layout, "own:" + o.key, o.label))) renderEntrants();
  }
  const catFromLabel = (t) => { const n = String(t || "").trim().toLowerCase(); const c = ROOM_CATEGORIES.find((c) => c.label.toLowerCase() === n || c.id === n); return c ? c.id : ""; };
  async function addPasted() {
    const text = $("tourPaste").value, msg = $("tourPasteMsg");
    const p = LayoutIO.parse(text);
    if (!p.rooms.length) { msg.textContent = "No rooms found in the text. Paste what Copy coordinates (optimizer or editor) gives."; return; }
    await GameRooms.load();
    const rooms = [], noSize = [];
    p.rooms.forEach((r) => {
      const g = GameRooms.find(String(r.label || r.name).replace(/\s*#\s*\d+$/, ""));
      const w = isFinite(r.w) && r.w > 0 ? r.w : g && g.w, h = isFinite(r.h) && r.h > 0 ? r.h : g && g.h;
      if (!w || !h) { noSize.push(r.name); return; }
      rooms.push({ name: r.name, label: r.label, cat: r.cat || catFromLabel(r.catLabel) || (g && g.cat) || "", x: r.x, y: r.y, w, h });
    });
    const l = { rooms, armor: p.armor };
    if (!BattleTour.usable(l)) { msg.textContent = "Could not read the rooms of this layout."; return; }
    const name = ($("tourPasteName").value.trim() || `Pasted layout ${pasteSeq + 1}`).slice(0, 60);
    const key = "paste:" + (++pasteSeq);
    const s = BattleModel.fromLayout(l, key, name);
    if (addEntrant(key, name, s)) {
      msg.textContent = `Added "${name}": ${rooms.length} rooms, ${p.armor.length} armor tiles` +
        (s.unknown ? `, ${s.unknown} room${s.unknown > 1 ? "s" : ""} the game data does not know (fought as a typical room of their type)` : "") +
        (noSize.length ? `; left out (no size): ${noSize.slice(0, 5).join(", ")}` : "") + ".";
      $("tourPaste").value = ""; $("tourPasteName").value = "";
      renderEntrants();
    }
  }
  async function startTour() {
    if (entrants.length < 2) return;
    const ships = entrants.map((e) => e.ship), per = +$("tourN").value;
    const all = BattleTour.pairs(ships.length), tasks = [];
    for (let k = 0; k < all.length; k += 12) tasks.push({ kind: "pairs", list: all.slice(k, k + 12), n: per, seed: 0 });
    const results = [];
    busy(true, "tourBtn", "tourCancel");
    $("tourMsg").textContent = "Starting...";
    const names = entrants.map((e) => e.name);
    try {
      const job = await runJob(ships, tasks, (tid, out) => {
        results.push(...out);
        $("tourMsg").textContent = `Fought ${results.length} of ${all.length} pairs...`;
      });
      learnRate(all.length * per, job);
      const { P, N } = BattleTour.table(ships.length, results);
      tourRes = { names, keys: entrants.map((e) => e.key), P, N, per, rows: BattleTour.standings(P, N) };
      $("tourMsg").textContent = `${all.length} pairs, ${per} fights each, ${((performance.now() - job.t0) / 1000).toFixed(1)} s.`;
      renderTour();
    } catch (e) {
      $("tourMsg").textContent = "Stopped: " + e.message;
    }
    busy(false, "tourBtn", "tourCancel");
  }
  function renderTour() {
    const R = tourRes;
    if (!R) return;
    const tb = el("tbody");
    R.rows.forEach((r) => tb.append(el("tr", {},
      el("td", { class: "num", text: String(r.place) }), el("td", { text: R.names[r.i] }),
      el("td", { class: "num", text: `${r.won}-${r.lost}${r.even ? "-" + r.even : ""}` }),
      el("td", { class: "num wr" }, el("b", { text: P1(r.share) }), el("span", { class: "pm", text: " \u00b1" + (100 * r.shareErr).toFixed(1) }),
        el("span", { class: "wbar", style: `--w:${Math.round(r.share * 100)}%`, "aria-hidden": "true" })),
      el("td", { class: "num" }, el("b", { text: String(Math.round(r.elo)) }), el("span", { class: "pm", text: " \u00b1" + Math.round(r.eloErr) })))));
    const head = el("tr", {}, ...[["Place", 1], ["Ship", 0], ["Matchups W-L-even", 1], ["Fights won", 1], ["Rating", 1]].map(([t, n]) => el("th", { scope: "col", class: n ? "num" : "", text: t })));
    $("tourStand").replaceChildren(el("table", { class: "cmp alltable tourtable" }, el("caption", { class: "vh", text: "Tournament standings" }), el("thead", {}, head), tb));
    drawHeat();
    const nm = (i) => R.names[i];
    const lop = BattleTour.lopsided(R.P, R.N, 8), sur = BattleTour.surprises(R.P, R.N, BattleTour.ratings(R.P, R.N).elo, 6);
    $("tourLop").replaceChildren(...lop.map((x) => el("li", { text: `${nm(x.w)} beats ${nm(x.l)} in ${P1(x.p)} of fights (\u00b1${(100 * x.err).toFixed(1)})` })));
    $("tourSur").replaceChildren(...(sur.length ? sur.map((x) => el("li", { text: `${nm(x.a)} wins ${P1(x.p)} against ${nm(x.b)}; the ratings expect ${P1(x.expected)}` }))
      : [el("li", { class: "muted", text: "None: every result is within its noise of what the ratings expect." })]));
    $("tourOut").hidden = false;
  }
  // heatmap: row ship's win share against the column ship (blue: row wins, orange: row loses, grey: even)
  const NEUTRAL = [52, 60, 86], WIN = [92, 180, 255], LOSE = [255, 154, 77];
  function heatColor(p) {
    if (p == null) return "#0c111b";
    const t = Math.min(1, Math.abs(p - 0.5) * 2), to = p >= 0.5 ? WIN : LOSE, k = Math.sqrt(t);
    return `rgb(${NEUTRAL.map((c, i) => Math.round(c + (to[i] - c) * k)).join(",")})`;
  }
  function drawHeat() {
    const R = tourRes, cv = $("tourHeat"), order = R.rows.map((r) => r.i), n = order.length;
    const avail = Math.max(240, Math.min(760, cv.parentElement.clientWidth - 4));
    const lab = n <= 30 ? 30 : 0, cell = Math.max(3, Math.min(26, Math.floor((avail - lab) / n)));
    const W = lab + cell * n, dpr = window.devicePixelRatio || 1;
    cv.width = W * dpr; cv.height = W * dpr; cv.style.width = W + "px"; cv.style.height = W + "px";
    const g = cv.getContext("2d");
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = "#060912"; g.fillRect(0, 0, W, W);
    const gap = cell >= 8 ? 1 : 0;
    order.forEach((i, y) => order.forEach((j, x) => {
      g.fillStyle = i === j ? "#0c111b" : heatColor(R.P[i][j]);
      g.fillRect(lab + x * cell, lab + y * cell, cell - gap, cell - gap);
    }));
    if (lab) {
      g.fillStyle = "#9da8c8"; g.font = "11px 'IBM Plex Sans', system-ui, sans-serif"; g.textAlign = "center"; g.textBaseline = "middle";
      order.forEach((i, k) => { const c = lab + k * cell + cell / 2; g.fillText(String(k + 1), c, lab / 2); g.fillText(String(k + 1), lab / 2, c); });
    }
    cv.dataset.lab = lab; cv.dataset.cell = cell;
    cv.setAttribute("aria-label", `Head-to-head win shares of ${n} ships, in standings order; the table below and the CSV have every number.`);
  }
  function heatAt(e) {
    const R = tourRes, cv = $("tourHeat");
    if (!R) return null;
    const b = cv.getBoundingClientRect(), lab = +cv.dataset.lab, cell = +cv.dataset.cell;
    const x = Math.floor((e.clientX - b.left - lab) / cell), y = Math.floor((e.clientY - b.top - lab) / cell);
    const n = R.rows.length;
    if (x < 0 || y < 0 || x >= n || y >= n) return null;
    return { i: R.rows[y].i, j: R.rows[x].i, py: y + 1, px: x + 1 };
  }
  function heatHover(e) {
    const h = heatAt(e), R = tourRes;
    if (!h) return;
    if (h.i === h.j) { $("tourHeatRead").textContent = `${h.py}. ${R.names[h.i]} (itself)`; return; }
    const p = R.P[h.i][h.j];
    const top = R.keys[h.i].startsWith("r") && R.keys[h.j].startsWith("r");
    $("tourHeatRead").textContent = `${h.py}. ${R.names[h.i]} against ${h.px}. ${R.names[h.j]}: wins ${P1(p)} (\u00b1${(100 * BattleTour.binomErr(p, R.N[h.i][h.j])).toFixed(1)}).` +
      (top ? " Click (on a phone: tap twice) to fight this pair above." : "");
  }
  let lastTouch = "", heatPointer = "mouse";                 // on a touch screen the first tap shows the numbers, a second tap fights
  function heatClick(e) {
    const h = heatAt(e), R = tourRes;
    if (!h || h.i === h.j) return;
    const cellKey = h.i + "," + h.j;
    if (heatPointer === "touch" && lastTouch !== cellKey) { lastTouch = cellKey; return; }
    lastTouch = "";
    const a = R.keys[h.i], b = R.keys[h.j];
    if (!page.ships.has(a) || !page.ships.has(b)) return;
    page.pick(a, b);
    $("result").scrollIntoView({ block: "start", behavior: "smooth" });
  }
  function matrixTable() {
    const R = tourRes, order = R.rows.map((r) => r.i);
    const head = el("tr", {}, el("th", { scope: "col", text: "Row ship wins against" }), ...order.map((j, k) => el("th", { scope: "col", class: "num", title: R.names[j], text: String(k + 1) })));
    const tb = el("tbody", {}, ...order.map((i, k) => el("tr", {}, el("th", { scope: "row", text: `${k + 1}. ${R.names[i]}` }),
      ...order.map((j) => el("td", { class: "num", text: i === j ? "" : pct(R.P[i][j]) })))));
    return el("table", { class: "cmp matrix" }, el("thead", {}, head), tb);
  }

  // ---------------------------------------------------------------- loadout tuner
  let tuneRes = null;
  function opponents(A) {
    const v = $("tuneVs").value;
    if (v === "b") { const B = page.shipOf(page.sides.b); return B ? [B] : []; }
    const list = topIds().map((id) => page.ships.get(id)).filter((s) => s && s.id !== A.id);
    return v === "top10" ? list.slice(0, 10) : list;
  }
  function tuneEstimate() {
    const A = page.shipOf(page.sides.a);
    if (!A) return;
    const opps = opponents(A), total = +$("tuneN").value;
    const nPer = Math.max(4, Math.round(total / Math.max(1, opps.length)));
    const c = BattleTune.candidates(A, topIds().map((id) => page.ships.get(id)));
    const fights = (c.length + 1) * nPer * opps.length + 6 * 4 * nPer * opps.length;
    $("tuneEst").textContent = `${c.length} changes for ${A.label}, ${nPer * opps.length} fights each (${nPer} per opponent): about ${secs(fights)} s.`;
  }
  async function startTune() {
    const A = page.shipOf(page.sides.a);
    if (!A) return;
    const opps = opponents(A);
    if (!opps.length) return;
    const total = +$("tuneN").value, nPer = Math.max(4, Math.round(total / opps.length));
    const cands = BattleTune.candidates(A, topIds().map((id) => page.ships.get(id)));
    const ships = [A].concat(opps), idx = opps.map((o, k) => k + 1);
    const seed = 101;
    const tasks = [{ kind: "tune", a: 0, cand: { kind: "base" }, opps: idx, nPer, seed }].concat(cands.map((cand) => ({ kind: "tune", a: 0, cand, opps: idx, nPer, seed })));
    const out = new Array(tasks.length);
    busy(true, "tuneBtn", "tuneCancel");
    $("tuneOut").replaceChildren();
    let done = 0;
    const t0 = performance.now();
    try {
      let job = await runJob(ships, tasks, (tid, o) => { out[tid] = o; $("tuneMsg").textContent = `Tried ${++done} of ${tasks.length}...`; });
      learnRate(tasks.length * nPer * opps.length, job);
      const base = out[0];
      let ranked = BattleTune.rank(base, cands.map((cand, k) => (out[k + 1] ? Object.assign({ cand }, out[k + 1]) : null)).filter(Boolean));
      // check the best few again with 4x the fights and fresh luck
      const top = ranked.filter((r) => r.gain > 0).slice(0, 6);
      if (top.length) {
        $("tuneMsg").textContent = `Checking the best ${top.length} with 4x the fights...`;
        const t2 = [{ kind: "tune", a: 0, cand: { kind: "base" }, opps: idx, nPer: nPer * 4, seed: 977 }].concat(top.map((r) => ({ kind: "tune", a: 0, cand: r.cand, opps: idx, nPer: nPer * 4, seed: 977 })));
        const o2 = new Array(t2.length);
        job = await runJob(ships, t2, (tid, o) => { o2[tid] = o; });
        const re = BattleTune.rank(o2[0], top.map((r, k) => Object.assign({ cand: r.cand }, o2[k + 1])));
        re.forEach((x) => { const r = ranked.find((y) => y.cand === x.cand); if (r) r.check = x; });
      }
      tuneRes = { A, opps, nPer, base, ranked };
      $("tuneMsg").textContent = `Done in ${((performance.now() - t0) / 1000).toFixed(1)} s.`;
      renderTune();
    } catch (e) {
      $("tuneMsg").textContent = "Stopped: " + e.message;
    }
    busy(false, "tuneBtn", "tuneCancel");
  }
  function renderTune() {
    const T = tuneRes, pb = T.base.wins / T.base.n;
    const vsText = T.opps.length === 1 ? T.opps[0].label : `${T.opps.length} top-100 ships`;
    const rowsShown = T.ranked.slice(0, 25);
    const tb = el("tbody", {}, ...rowsShown.map((r) => {
      const c = r.check;
      return el("tr", { class: "v-" + r.verdict.replace(/\s+/g, "") },
        el("td", {}, el("span", { text: r.cand.label }), r.cand.kind === "swap" ? el("span", { class: "muted", text: ` (at ${r.cand.at.join(", ")})` }) : ""),
        el("td", { class: "num", text: P1(r.share) }),
        el("td", { class: "num" }, el("b", { text: pts(r.gain) }), el("span", { class: "pm", text: " \u00b1" + (100 * r.err).toFixed(1) })),
        el("td", { text: r.verdict }),
        el("td", { class: "num", text: c ? `${pts(c.gain)} \u00b1${(100 * c.err).toFixed(1)} (${c.verdict})` : "" }));
    }));
    const head = el("tr", {}, ...[["Change", 0], ["A wins", 1], ["Gain (points)", 1], ["Verdict", 0], ["Check, 4x fights", 1]].map(([t, n]) => el("th", { scope: "col", class: n ? "num" : "", text: t })));
    const need = BattleTune.fightsFor(0.03, pb);
    $("tuneOut").replaceChildren(
      el("p", { text: `Now: ${T.A.label} wins ${P1(pb)} of ${T.base.n} fights against ${vsText} (${T.nPer} each).` }),
      el("div", { class: "tablewrap free" }, el("table", { class: "cmp tunetable" }, el("caption", { class: "vh", text: "Changes to ship A, best first" }), el("thead", {}, head), tb)),
      el("p", { class: "muted", text: `Gain is in percentage points of fights won. \u00b1 is a 95% range from the binomial error of both numbers (each change and the ship as it is ran ${T.base.n} fights with the same luck, so the range is on the safe side). ` +
        "A gain inside its \u00b1 may be noise. \"Check\" runs the best changes again with 4x the fights and fresh luck: trust a change that stays better there." +
        ` A 3-point gain stands out from the noise only with about ${need.toLocaleString("en")} fights per change.` +
        " Swaps use a room top-100 ships build in that size; armor is spread evenly over the ship's systems." }));
  }

  // ---------------------------------------------------------------- rules, assumptions, sensitivity
  function showValue(v) {
    if (Array.isArray(v)) return v.length > 6 ? v.slice(0, 6).join(", ") + ", ..." : v.join(", ");
    if (v && typeof v === "object") return Object.entries(v).map(([k, x]) => `${k}: ${x}`).join("; ");
    return typeof v === "number" ? String(Math.round(v * 1000) / 1000) : String(v);
  }
  const SRC = { data: ["data", "Game data"], source: ["source", "Named source"], assumed: ["assumed", "Assumed"] };
  function renderRules() {
    const C = BattleModel.constants;
    const tb = el("tbody", {}, ...BattleTune.RULES.map((r) => el("tr", {},
      el("td", { text: r.area }), el("td", { text: r.text }),
      el("td", {}, el("span", { class: "src src-" + SRC[r.src][0], text: SRC[r.src][1] })),
      el("td", { class: "vals" }, ...r.keys.map((k) => el("div", {}, el("code", { text: k }), document.createTextNode(" " + showValue(C[k]))))))));
    const head = el("tr", {}, ...["Part", "Rule", "Source", "Constants now"].map((t) => el("th", { scope: "col", text: t })));
    const n = (s) => BattleTune.RULES.filter((r) => r.src === s).length;
    $("rulesCount").textContent = `${BattleTune.RULES.length} rules: ${n("data")} from the game data, ${n("source")} from a named source, ${n("assumed")} assumed.`;
    $("rulesTable").replaceChildren(el("table", { class: "cmp rulestable" }, el("caption", { class: "vh", text: "Every rule of the model" }), el("thead", {}, head), tb));
  }
  let changeTimer = null;
  function assumptionsUI() {
    const box = $("assume");
    box.replaceChildren(...BattleTune.ASSUMPTIONS.map((a) => {
      const id = "as_" + a.key, out = el("output", { for: id, id: id + "_v", text: a.show(BattleModel.constants[a.key]) });
      let input;
      if (a.options) {
        input = el("select", { id }, ...a.options.map(([v, t]) => el("option", { value: v, text: t })));
        input.value = BattleModel.constants[a.key];
      } else {
        input = el("input", { type: "range", id, min: a.min, max: a.max, step: a.step, value: BattleModel.constants[a.key], "aria-describedby": id + "_n" });
      }
      input.addEventListener(a.options ? "change" : "input", () => {
        const v = BattleTune.clean(a.key, a.options ? input.value : +input.value);
        if (v == null) return;
        BattleModel.constants[a.key] = v;
        out.textContent = a.show(v);
        assumeNote();
        clearTimeout(changeTimer);
        changeTimer = setTimeout(() => { page.rerun(); renderRules(); }, 250);
      });
      return el("div", { class: "assume" }, el("label", { for: id, text: a.label }), input, out, el("span", { class: "muted", id: id + "_n", text: a.note }));
    }));
    assumeNote();
  }
  function assumeNote() {
    const changed = BattleTune.ASSUMPTIONS.filter((a) => BattleModel.constants[a.key] !== BattleTune.DEFAULTS[a.key]);
    $("assumeNote").textContent = changed.length ? `Changed: ${changed.map((a) => `${a.label.toLowerCase()} ${a.show(BattleModel.constants[a.key])} (default ${a.show(BattleTune.DEFAULTS[a.key])})`).join("; ")}. ` +
      "The fight above, its replay, the flip point and the top-100 table use these now; the tournament and the tuner use them when started. Not saved." : "All at their defaults.";
    $("assumeReset").disabled = !changed.length;
  }
  function resetAssume() {
    Object.assign(BattleModel.constants, BattleTune.DEFAULTS);
    assumptionsUI();
    page.rerun(); renderRules();
  }
  async function startSens() {
    const A = page.shipOf(page.sides.a), B = page.shipOf(page.sides.b);
    if (!A || !B) return;
    const now = Object.fromEntries(BattleTune.ASSUMPTIONS.map((a) => [a.key, BattleModel.constants[a.key]]));
    const plan = BattleTune.sensitivityPlan(now), n = 1000;
    const rows = plan.map((p) => Object.assign({}, p, { pA: null }));
    busy(true, "sensBtn", "sensCancel");
    $("sensMsg").textContent = `Fighting ${plan.length} settings, ${n} fights each...`;
    // each task carries its setting's assumption values; the same seed in every row (same luck)
    try {
      let done = 0;
      const job = await runJob([A, B], plan.map((p) => ({ kind: "duel", a: 0, b: 1, n, seed: 4242, consts: p.consts })), (tid, o) => {
        rows[tid].pA = o.pA;
        $("sensMsg").textContent = `Fought ${++done} of ${plan.length} settings...`;
      });
      learnRate(plan.length * n, job);
      $("sensMsg").textContent = `${plan.length} settings, ${n} fights each, ${((performance.now() - job.t0) / 1000).toFixed(1)} s.`;
      renderSens(rows, n, A, B);
    } catch (e) {
      $("sensMsg").textContent = "Stopped: " + e.message;
    }
    busy(false, "sensBtn", "sensCancel");
  }
  function renderSens(rows, n, A, B) {
    const sp = BattleTune.spread(rows);
    const tb = el("tbody", {}, ...rows.map((r) => {
      const err = BattleTour.binomErr(r.pA, n);
      return el("tr", { class: r.key == null ? "now" : "" },
        el("td", { text: r.label }),
        el("td", { class: "num", text: `${P1(r.pA)} \u00b1${(100 * err).toFixed(1)}` }),
        el("td", { class: "strip" }, el("span", { class: "track", "aria-hidden": "true" },
          el("i", { class: "half" }), el("i", { class: "err", style: `left:${Math.max(0, r.pA - err) * 100}%;width:${Math.min(1, 2 * err) * 100}%` }),
          el("i", { class: "dot", style: `left:${r.pA * 100}%` }))));
    }));
    const head = el("tr", {}, ...[["Setting", 0], ["A wins", 1], ["0% - 50% - 100%", 0]].map(([t, c]) => el("th", { scope: "col", class: c ? "num" : "", text: t })));
    $("sensOut").replaceChildren(
      el("p", {}, el("b", { text: `${A.label} against ${B.label}: A wins ${P1(sp.min)} to ${P1(sp.max)} over these settings (a spread of ${(100 * sp.width).toFixed(1)} points). ` }),
        document.createTextNode(sp.flips ? "The favourite changes with the assumptions: this result depends on them, read it as a toss-up."
          : "The favourite stays the same at every setting tried.")),
      el("div", { class: "tablewrap free" }, el("table", { class: "cmp senstable" }, el("caption", { class: "vh", text: "A's win share at each setting" }), el("thead", {}, head), tb)),
      el("p", { class: "muted", text: "Each row changes one assumption (the others as set now); the \"Mix\" rows set every assumption to an end of its range. Same luck in every row, so the rows differ only by the setting." }));
  }

  // ---------------------------------------------------------------- wiring
  function init() {
    page = window.BattlePage;
    if (!page || $("tourPanel").dataset.ready) return;
    $("tourPanel").dataset.ready = "1";
    fillTopPick(); fillOwn(); renderEntrants();
    const addMany = (k) => { topIds().slice(0, k).forEach(addTop); renderEntrants(); };
    $("tourTop10").onclick = () => addMany(10);
    $("tourTop25").onclick = () => addMany(25);
    $("tourTopAll").onclick = () => addMany(100);
    $("tourAB").onclick = () => { [page.sides.a, page.sides.b].forEach((id) => { if (id === "mine") addEntrant("mine", "My build", page.mine); else addTop(id); }); renderEntrants(); };
    $("tourClear").onclick = () => { entrants.length = 0; renderEntrants(); };
    $("tourFind").oninput = fillTopPick;
    $("tourAdd").onclick = () => { [...$("tourPick").selectedOptions].forEach((o) => addTop(o.value)); renderEntrants(); };
    $("tourPick").ondblclick = () => $("tourAdd").click();
    $("tourOwnAdd").onclick = addOwn;
    $("tourPasteAdd").onclick = () => { addPasted().catch((e) => { $("tourPasteMsg").textContent = "Could not add it: " + e.message; }); };
    $("tourN").onchange = renderEntrants;
    $("tourBtn").onclick = startTour;
    $("tourCancel").onclick = () => { stopPool(); busy(false, "tourBtn", "tourCancel"); $("tourMsg").textContent = "Stopped."; };
    $("tourCsv").onclick = () => { if (tourRes) Util.download("ship-tournament.csv", BattleTour.csv(tourRes.names, tourRes.rows, tourRes.P), "text/csv"); };
    const cv = $("tourHeat");
    cv.addEventListener("mousemove", heatHover);
    cv.addEventListener("pointerdown", (e) => { heatPointer = e.pointerType; });
    cv.addEventListener("click", (e) => { heatHover(e); heatClick(e); });
    $("tourMatrix").addEventListener("toggle", () => { if ($("tourMatrix").open && tourRes) $("tourMatrixBody").replaceChildren(matrixTable()); });
    let rz = null;
    window.addEventListener("resize", () => { clearTimeout(rz); rz = setTimeout(() => { if (tourRes) drawHeat(); }, 150); });

    $("tuneVs").onchange = tuneEstimate; $("tuneN").onchange = tuneEstimate;
    $("tuneBtn").onclick = startTune;
    $("tuneCancel").onclick = () => { stopPool(); busy(false, "tuneBtn", "tuneCancel"); $("tuneMsg").textContent = "Stopped."; };
    $("pickA").addEventListener("change", () => setTimeout(tuneEstimate, 0));
    $("findA").addEventListener("input", () => setTimeout(tuneEstimate, 0));
    $("swap").addEventListener("click", () => setTimeout(tuneEstimate, 0));
    tuneEstimate();

    assumptionsUI(); renderRules();
    $("assumeReset").onclick = resetAssume;
    $("sensBtn").onclick = startSens;
    $("sensCancel").onclick = () => { stopPool(); busy(false, "sensBtn", "sensCancel"); $("sensMsg").textContent = "Stopped."; };
    $("labPanels").hidden = false;
  }
  if (window.BattlePage) init(); else document.addEventListener("battleready", init);
})();
