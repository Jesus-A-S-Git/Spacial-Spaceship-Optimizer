"use strict";
// Room list tuner (optimizer page, under the found layouts): "what if I add or remove a room?". For the shown layout
// (or the search's best), each change of the room list is tried in the tool worker: one more room of a row, one fewer,
// and (ticked) one room of each type the list does not have yet, at the best level the ship can build (js/gamerooms.js),
// as far as it fits in the hull's free tiles. Each variant starts from the layout (rooms stay where they are, a new
// room goes into free space, a removed room leaves its spot) and gets the same short clean-up as the layout itself
// (web_driver.score_variants, js/worker.js "variants"); the score change and the score terms that change are listed,
// best first, and a change can be applied to the room list (its layout opens as a "Tuned" tab).
// One variant per worker call: Cancel stops after the one being tried (a few seconds at most).
const RoomTuner = (() => {
  // ---------------------------------------------------------------- logic (Node tests: tools/test_optimizer_extras.js)
  const an = (w) => (/^([aeiou]|8|1[18]th)/i.test(w) ? "an " : "a ") + w;     // "an 8th", "an 11th", "an Android Studio"
  const ORD = (n) => n + (n % 100 >= 11 && n % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][n % 10] || "th");
  // room list rows (the settings' format) -> the rows the engine gets (js/app.js buildConfig)
  function engineRows(rows) {
    return rows.map((r) => {
      const c = catOf(r.cat);
      return { name: r.name || c.label, short: r.short || "", cat: c.id, catLabel: c.label, kind: c.kind, w: r.w, h: r.h, count: r.count,
        armor: c.kind === "priority" || c.kind === "combat" ? (r.armor || "") : "" };
    });
  }
  // hull tiles not taken by rooms, the wanted armor, lifts and vents of the layout
  function freeTiles(hull, rows, armor, layout) {
    const tiles = (String(hull).match(/[xr]/g) || []).length;
    const rooms = rows.reduce((a, r) => a + (r.count || 0) * r.w * r.h, 0);
    const lifts = layout ? (layout.lifts || []).reduce((a, [, y0, y1]) => a + y1 - y0 + 1, 0) + (layout.vents || []).length : 0;
    return tiles - rooms - (armor || 0) - lifts;
  }
  // every change to try: [{key, kind: "add" | "remove" | "new", label, short, rows, row}] (rows = the whole new list)
  function candidates(rows, opts) {
    opts = opts || {};
    const free = opts.free == null ? Infinity : opts.free;
    const out = [];
    rows.forEach((r, i) => {
      const n = r.count || 0;
      if (n <= 0) return;
      const name = r.name || catOf(r.cat).label;
      if (r.w * r.h <= free) {
        const next = rows.map((x, k) => (k === i ? Object.assign({}, x, { count: n + 1 }) : x));
        out.push({ key: "add:" + i, kind: "add", row: i, rows: next, name, label: `Adding ${an(ORD(n + 1))} ${name}`, short: `+1 ${name}` });
      }
      const less = n > 1 ? rows.map((x, k) => (k === i ? Object.assign({}, x, { count: n - 1 }) : x)) : rows.filter((x, k) => k !== i);
      out.push({ key: "remove:" + i, kind: "remove", row: i, rows: less, name, label: n > 1 ? `Removing one ${name} (${n} -> ${n - 1})` : `Removing the ${name}`, short: `-1 ${name}` });
    });
    (opts.extra || []).forEach((g) => {
      if (g.w * g.h > free) return;
      const row = { name: g.name, cat: g.cat, w: g.w, h: g.h, count: 1, armor: "" };
      if (g.short) row.short = g.short;
      if (g.level != null) row.level = g.level;
      out.push({ key: "new:" + g.name, kind: "new", row: rows.length, rows: rows.concat(row), name: g.name,
        label: `Adding ${an(g.name)}` + (g.level != null ? ` (Lv ${g.level})` : ""), short: `+1 ${g.name}` });
    });
    return out;
  }
  // one room type per category the list does not have: the family whose best design the ship can build has the
  // highest level (game data: GameRooms); generic categories and starbux / event rooms are left out
  function extraRooms(rows, gameRooms, shipLevel, max) {
    const have = new Set(rows.filter((r) => (r.count || 0) > 0).map((r) => r.cat));
    const out = [];
    ROOM_CATEGORIES.forEach((c) => {
      if (have.has(c.id) || ["priority", "utility", "combat", "noncombat", "resource"].includes(c.id)) return;
      let best = null;
      gameRooms.ofCategory(c.id).filter(gameRooms.buyable).forEach((g) => {
        const d = gameRooms.bestFor(g, shipLevel, true);
        if (d && (!best || d.level > best.d.level || (d.level === best.d.level && g.w * g.h < best.g.w * best.g.h))) best = { g, d };
      });
      if (best) out.push({ name: best.g.name, cat: c.id, w: best.g.w, h: best.g.h, short: best.g.short, level: best.d.level });
    });
    return out.slice(0, max == null ? 8 : max);
  }
  // a layout's rooms as a template for another room list (web_driver._variant_state), without room `drop`
  function templateOf(layout, drop) {
    return { rooms: layout.rooms.filter((r, i) => i !== drop).map((r) => [r.x, r.y, r.w, r.h, r.cat || "combat"]),
      lifts: layout.lifts.map((l) => l.slice()), vents: layout.vents.map((v) => v.slice()) };
  }
  // the layout's room that a "remove one" of this row takes away: the row's last room
  function roomToDrop(layout, row) {
    const name = row.name || catOf(row.cat).label;
    let k = -1;
    layout.rooms.forEach((r, i) => { if ((r.label || r.name.replace(/\s*#\d+$/, "")) === name && r.w === row.w && r.h === row.h && (!r.cat || r.cat === row.cat)) k = i; });
    return k;
  }
  // score terms that changed, biggest change first: [{key, label, d}]
  function termDiff(base, terms, min) {
    const b = new Map((base || []).map(([k, l, v]) => [k, { l, v }]));
    const keys = new Set([...(base || []).map((t) => t[0]), ...(terms || []).map((t) => t[0])]);
    const t = new Map((terms || []).map(([k, l, v]) => [k, { l, v }]));
    const out = [];
    keys.forEach((k) => {
      const d = (t.has(k) ? t.get(k).v : 0) - (b.has(k) ? b.get(k).v : 0);
      if (Math.abs(d) >= (min == null ? 0.5 : min)) out.push({ key: k, label: (t.get(k) || b.get(k)).l, d });
    });
    return out.sort((x, y) => Math.abs(y.d) - Math.abs(x.d));
  }
  const signed = (v) => (v >= 0 ? "+" : "\u2212") + Math.abs(v).toFixed(Math.abs(v) >= 10 ? 0 : 1);
  // best change first; ones that could not be placed last
  const rank = (list) => list.slice().sort((a, b) => (b.delta == null ? -Infinity : b.delta) - (a.delta == null ? -Infinity : a.delta));
  const sentence = (c, delta) => `${c.label} is worth ${signed(delta)}`;

  const logic = { engineRows, freeTiles, candidates, extraRooms, templateOf, roomToDrop, termDiff, rank, sentence, signed };
  if (typeof document === "undefined" || !document.getElementById("tunerBox")) return logic;

  // ---------------------------------------------------------------- page
  const { el } = Util;
  let job = null;          // the run in progress: {cancel, sig}
  let last = null;         // the latest results: {baseName, base, results, sig}
  const sigNow = () => setupSig() + "|" + scoreSig();
  // the layout to tune: the shown one when it belongs to the settings, else the search's best
  function baseLayout() {
    const l = layouts[activeIdx];
    if (l && !usableHere(l)) return { l, name: tabName(activeIdx) };
    const b = found[0];
    if (b && b.state && foundSig === setupSig()) return { l: b, name: "Best" };
    return null;
  }
  function afterTabs() {
    const b = baseLayout();
    $("tunerBox").hidden = !b && !job && !last;
    if (!job) $("tunerGo").disabled = !b;
    $("tunerFor").textContent = b ? `For ${b.name} (${(b.l.final_score ?? b.l.score).toFixed(0)}).` : "Run a search first (or show a layout of this hull and room list).";
    if (last && last.sig !== sigNow() && !job) $("tunerMsg").textContent = "These results are for an earlier setup: try again.";
  }
  const say = (t) => { $("tunerMsg").textContent = t; };
  function setBusy(on) {
    $("tunerGo").disabled = on; $("tunerStop").hidden = !on; $("tunerTime").disabled = on; $("tunerNew").disabled = on;
    $("tunerBar").parentElement.hidden = !on;
  }
  async function run() {
    const b = baseLayout();
    if (!b || job) return;
    const secs = +$("tunerTime").value || 4;
    const rows = clone(cfgState.rooms);          // (rows with count 0 stay in the list, untouched)
    const ship = currentShip();
    const extra = $("tunerNew").checked && GameRooms.count ? extraRooms(rows, GameRooms, ship ? ship.level : null, 8) : [];
    const free = freeTiles(cfgState.hull, rows, cfgState.settings.ARMOR_COUNT, b.l);
    const cands = candidates(rows, { free, extra });
    const me = job = { cancel: false, sig: sigNow() };
    last = { baseName: b.name, base: null, results: [], sig: me.sig, total: cands.length, secs };
    setBusy(true);
    $("tunerBar").style.width = "0";
    render();
    const step = (k) => { $("tunerBar").style.width = `${Math.round(100 * k / (cands.length + 1))}%`; };
    const stale = () => me.cancel || sigNow() !== me.sig;
    try {
      say(`Cleaning up ${b.name} for ${secs} s (the yardstick for every change)${toolBusyText()}...`);
      const r0 = await toolCall("variants", { seconds: secs, variants: [{ key: "base", layout: b.l.state }] });
      const it0 = r0.items[0];
      if (!it0 || !it0.layout) throw new Error(it0 && it0.error || "The layout could not be scored.");
      last.base = it0;
      step(1);
      const tplAll = templateOf(it0.layout);
      for (let k = 0; k < cands.length; k++) {
        if (stale()) break;
        const c = cands[k];
        say(`Trying ${k + 1} of ${cands.length}: ${c.short} (${secs} s each)...`);
        const drop = c.kind === "remove" ? roomToDrop(it0.layout, rows[c.row]) : -1;
        const v = { key: c.key, rooms: engineRows(c.rows), template: drop >= 0 ? templateOf(it0.layout, drop) : tplAll };
        let it;
        try { it = (await toolCall("variants", { seconds: secs, variants: [v] })).items[0]; } catch (e) {
          if (e instanceof ToolCancelled) throw e;
          it = { error: e.message };
        }
        if (me !== job) return;
        const delta = it && it.layout ? (it.layout.final_score ?? it.layout.score) - (it0.layout.final_score ?? it0.layout.score) : null;
        last.results.push({ c, it, delta, terms: it && it.terms ? termDiff(it0.terms, it.terms) : [] });
        step(k + 2);
        render();
      }
      const n = last.results.length;
      say(me.cancel ? `Cancelled: ${n} of ${cands.length} changes tried.` : sigNow() !== me.sig ? `Stopped: the setup changed (${n} of ${cands.length} tried).` :
        `Tried ${n} change${n === 1 ? "" : "s"} of the room list, ${secs} s each.`);
    } catch (e) {
      say((e instanceof ToolCancelled ? "Stopped: " : "Could not tune the room list: ") + e.message);
    } finally {
      if (me === job) { job = null; setBusy(false); render(); afterTabs(); }
    }
  }
  function cancel() {
    if (!job) return;
    job.cancel = true;
    $("tunerStop").hidden = true;
    say("Cancelling after the change being tried now...");
  }
  const pwrOver = (rows) => { try { const p = powerOf(rows); return !!p && powerOver(p); } catch (e) { return false; } };
  function apply(res) {
    if (running) stop("Search stopped to change the room list.");
    cfgState.rooms = clone(res.c.rows);
    saveSettings(); buildRooms(); updateTopNote(); updateSteps(); updateSavedNote();
    if (res.it && res.it.layout) {
      addMine(Object.assign(clone(res.it.layout), { origin: "Tuned", edits: 0, sig: setupSig(), scoreSig: scoreSig(), undo: [] }));
    } else if (layouts.length) renderTabs();
    render();   // the other results were for the old room list: their Apply buttons must go off (else one would undo this)
    say(`Room list changed: ${res.c.short}. Its layout is the Tuned tab; search from it for a fully optimised layout. The setup history (settings panel) can undo this.`);
  }
  function render() {
    const out = $("tunerOut");
    if (!last) { out.replaceChildren(); return; }
    const basePw = pwrOver(cfgState.rooms);
    const fresh = last.sig === sigNow();
    const items = rank(last.results).map((res) => {
      const { c, it, delta } = res;
      const li = el("li", { class: delta == null ? "na" : delta > 0.5 ? "up" : delta < -0.5 ? "down" : "" });
      li.append(el("span", { class: "tdelta", text: delta == null ? "-" : signed(delta) }));
      const body = el("span", { class: "tbody" }, el("b", { text: delta == null ? c.label : sentence(c, delta) }));
      if (delta == null) body.append(el("span", { class: "muted", text: " - " + ((it && it.error) || "could not be placed") }));
      else if (res.terms.length) body.append(el("span", { class: "muted tterms", text: res.terms.slice(0, 3).map((t) => `${t.label} ${signed(t.d)}`).join(" · ") }));
      if (delta != null && !basePw && pwrOver(c.rows)) body.append(el("span", { class: "bad", text: " · needs more power than the reactors make" }));
      li.append(body);
      if (delta != null) {
        const b = el("button", { type: "button", class: "small", text: "Apply", title: fresh ? `Change the room list (${c.short}) and open this layout as a tab` : "The setup changed since: try again first" });
        b.disabled = !fresh || !!job;
        b.onclick = () => apply(res);
        li.append(b);
      }
      return li;
    });
    const head = last.base && last.base.layout ? [el("li", { class: "base" }, el("span", { class: "tdelta", text: "0" }),
      el("span", { class: "tbody" }, el("b", { text: `${last.baseName} after the same ${last.secs} s clean-up: ${(last.base.layout.final_score ?? last.base.layout.score).toFixed(0)}` }),
        el("span", { class: "muted", text: " (the yardstick: every change below is compared with it)" })))] : [];
    out.replaceChildren(...head, ...items);
  }
  $("tunerGo").onclick = run;
  $("tunerStop").onclick = cancel;
  $("tunerBox").addEventListener("toggle", afterTabs);
  afterTabs();
  return Object.assign({ afterTabs }, logic);
})();
if (typeof module !== "undefined" && module.exports) module.exports = RoomTuner;
