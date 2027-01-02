"use strict";
// Optimizer page, results area extras (loaded after js/app.js, uses its helpers and state):
//   layout overlays (walking time, armor coverage, cut-off & detours), Compare two layouts, share links,
//   PNG download and print view, search history.
// The pure parts are in js/overlays.js and js/share.js (checked by tools/test_share.js). Walking times and the score
// split come from the tool worker (js/worker.js "details" -> python/web_driver.py layout_details, read-only).
const Results = (() => {
  const OV_KEY = "shipOptimizerOverlay.v1";
  let ovKind = "";
  try { ovKind = localStorage.getItem(OV_KEY) || ""; } catch (e) { /* storage blocked */ }
  if (!["", "walk", "armor", "cut"].includes(ovKind)) ovKind = "";

  // ---------------------------------------------------------------- details (walking times, score split) per layout
  // cached per layout object and settings; one tool call at a time, several layouts in one call
  const detailCache = new WeakMap();      // layout -> {key, item}
  const pending = new Map();              // key string -> promise
  const detKey = (l) => (isMine(l) ? l.sig : foundSig) + "|" + scoreSig();
  function cachedDetails(l) {
    const c = detailCache.get(l);
    return c && c.key === detKey(l) ? c.item : null;
  }
  // Promise<[item]> for the layouts (null for one that cannot be read under the current hull and room list)
  async function details(list) {
    const need = list.filter((l) => !cachedDetails(l) && !usableHere(l));
    if (need.length) {
      const k = need.map((l) => JSON.stringify(l.state)).join("|") + scoreSig();
      let p = pending.get(k);
      if (!p) {
        p = toolCall("details", { layouts: need.map((l) => l.state) }).finally(() => pending.delete(k));
        pending.set(k, p);
      }
      const r = await p;
      need.forEach((l, i) => { if (r.items && r.items[i]) detailCache.set(l, { key: detKey(l), item: r.items[i] }); });
    }
    return list.map((l) => cachedDetails(l));
  }

  // ---------------------------------------------------------------- overlays on the layout picture
  function setOvButtons() {
    $("ovBar").querySelectorAll("button").forEach((b) => {
      const on = b.dataset.ov === ovKind;
      b.setAttribute("aria-pressed", String(on));
      b.classList.toggle("active", on);
    });
  }
  function ovLegend(items, note, extra) {
    const box = $("ovLegend");
    box.replaceChildren();
    box.hidden = false;
    items.forEach((it) => {
      const s = el("span");
      const sw = el("i", { style: `background:${it.color}` });
      if (it.mark) { sw.textContent = it.mark; sw.className = "mk"; }
      s.append(sw, document.createTextNode(it.text));
      box.append(s);
    });
    if (note) box.append(el("div", { class: "muted ovnote", text: note }));
    if (extra) box.append(extra);
  }
  function clearOverlay() {
    const svg = $("layoutSvg").querySelector("svg");
    const old = svg && svg.querySelector("#ov");
    if (old) old.remove();
  }
  function insertOverlay(svgText) {
    const svg = $("layoutSvg").querySelector("svg");
    if (!svg || !svgText) return;
    const doc = new DOMParser().parseFromString(`<svg xmlns="http://www.w3.org/2000/svg">${svgText}</svg>`, "image/svg+xml");
    const g = doc.documentElement.firstElementChild;
    if (!g) return;
    const hl = svg.querySelector("#hl");
    svg.insertBefore(document.importNode(g, true), hl || null);   // (below the edit highlight)
  }
  let ovSeq = 0;
  async function drawOverlay(l) {
    const seq = ++ovSeq;
    clearOverlay();
    if (!ovKind || !l) { $("ovLegend").hidden = true; return; }
    if (ovKind === "armor") {
      const o = Overlays.overlay(l, "armor");
      insertOverlay(o.svg);
      ovLegend(o.legend, o.note);
      return;
    }
    let item = cachedDetails(l);
    if (!item) {
      const bad = usableHere(l);
      if (bad) { ovLegend([], "Walking times need the layout's own hull and room list: " + bad); return; }
      ovLegend([], "");
      $("ovLegend").replaceChildren(el("span", { class: "spinner", "aria-hidden": "true" }), el("span", { class: "muted", text: " Working out walking times..." + toolBusyText() }));
      try { [item] = await details([l]); }
      catch (e) { if (seq === ovSeq) ovLegend([], e instanceof ToolCancelled ? "Cancelled." : "Could not work out walking times: " + (e.message || e)); return; }
      if (seq !== ovSeq || layouts[activeIdx] !== l) return;     // another layout or overlay meanwhile
    }
    if (!item || !item.rooms) { ovLegend([], "This layout is not legal with the current settings: " + ((item && item.problems && item.problems[0]) || "")); return; }
    const o = Overlays.overlay(l, ovKind, item);
    insertOverlay(o.svg);
    const s = l.stats;
    const extra = ovKind === "walk" ? `Average travel ${s.avg_travel.toFixed(1)}; worst trip average ${(s.reach_avg || 0).toFixed(1)}.` :
      `${s.unreachable_pairs} combat room pair${s.unreachable_pairs === 1 ? "" : "s"} cannot reach each other; detour average ${(s.detour_avg || 0).toFixed(1)}.`;
    ovLegend(o.legend, o.note + " " + extra + (matchMedia("(pointer: coarse)").matches ? " Tap a room for its numbers." : " Point at a room for its numbers."));
  }
  function setOverlay(kind) {
    ovKind = kind;
    try { localStorage.setItem(OV_KEY, kind); } catch (e) { /* storage blocked */ }
    setOvButtons();
    drawOverlay(layouts[activeIdx]);
  }
  $("ovBar").querySelectorAll("button").forEach((b) => { b.onclick = () => setOverlay(b.dataset.ov); });
  setOvButtons();

  // ---------------------------------------------------------------- Compare two layouts
  let diffShown = [];
  function optionText(i) { const l = layouts[i]; return `${tabName(i)} (${(l.final_score ?? l.score).toFixed(0)})`; }
  function fillDiffSelects(shown) {
    diffShown = shown.slice();
    const A = $("diffA"), B = $("diffB");
    const keepA = A.value, keepB = B.value;
    [A, B].forEach((s) => s.replaceChildren(...shown.map((i) => el("option", { value: String(i), text: optionText(i) }))));
    const has = (v) => shown.includes(+v) && v !== "";
    A.value = has(keepA) ? keepA : String(shown[0]);
    B.value = has(keepB) && keepB !== A.value ? keepB : String(shown.find((i) => String(i) !== A.value && i === activeIdx) ?? shown.find((i) => String(i) !== A.value) ?? shown[0]);
  }
  function afterTabs(shown) {
    const box = $("diffBox");
    box.hidden = layouts.length < 2 || shown.length < 2;
    if (box.hidden) return;
    const before = diffShown.map((i) => layouts[i]);
    fillDiffSelects(shown);
    if (box.open && (before.length !== diffShown.length || before.some((l, k) => l !== layouts[diffShown[k]]))) renderDiff();
  }
  let diffSeq = 0;
  const signed = (v, d) => (v > 0 ? "+" : v < 0 ? "-" : "±") + Math.abs(v).toFixed(d ?? 1);
  async function renderDiff() {
    const seq = ++diffSeq;
    const ia = +$("diffA").value, ib = +$("diffB").value;
    const a = layouts[ia], b = layouts[ib], out = $("diffOut");
    $("diffMsg").textContent = "";
    if (!a || !b) { out.replaceChildren(); return; }
    if (a === b) { out.replaceChildren(el("p", { class: "muted", text: "Pick two different layouts." })); return; }
    const d = Overlays.diff(a, b);
    const kids = [];
    const nameA = tabName(ia), nameB = tabName(ib);
    const sa = a.final_score ?? a.score, sb = b.final_score ?? b.score;
    kids.push(el("p", { class: "diffhead" }, el("b", { text: `${nameB} vs ${nameA}: ` }),
      el("span", { class: sb > sa ? "good" : sb < sa ? "bad" : "", text: `score ${signed(sb - sa)}` }),
      document.createTextNode(` (${sa.toFixed(1)} -> ${sb.toFixed(1)}). ${d.moved.length} room${d.moved.length === 1 ? "" : "s"} moved, ${d.same} in the same place` +
        (d.liftsAdded.length || d.liftsRemoved.length ? `; lifts +${d.liftsAdded.length} / -${d.liftsRemoved.length}` : "") +
        (d.ventsAdded.length || d.ventsRemoved.length ? `; vents +${d.ventsAdded.length} / -${d.ventsRemoved.length}` : "") + ".")));
    if (d.onlyA.length || d.onlyB.length) kids.push(el("p", { class: "note warn", text: `The two layouts have different rooms (only in ${nameA}: ${d.onlyA.slice(0, 4).join(", ") || "-"}; only in ${nameB}: ${d.onlyB.slice(0, 4).join(", ") || "-"}).` }));
    // picture: layout B with where each moved room was in A (dashed) and an arrow to where it is in B
    if (d.sameSize) {
      const pic = el("div", { class: "diffsvg" });
      pic.innerHTML = layoutSvg(b).replace(/<\/svg>$/, Overlays.diffSvg(b, d) + "</svg>");
      kids.push(pic, el("div", { class: "legend" }, ...[["#ffd65c", `Where it is in ${nameA} (dashed)`], ["#5cc8ff", `Where it is in ${nameB}`]].map(([c, t]) => { const s = el("span"); s.innerHTML = `<i style="background:${c}"></i>`; s.append(t); return s; })));
    }
    if (d.moved.length) {
      const ul = el("ul", { class: "movedlist" });
      d.moved.slice(0, 40).forEach((m) => ul.append(el("li", { text: `${m.name}: ${m.from[0]}, ${m.from[1]} -> ${m.to[0]}, ${m.to[1]}` })));
      if (d.moved.length > 40) ul.append(el("li", { class: "muted", text: `... and ${d.moved.length - 40} more` }));
      kids.push(el("details", { class: "sub" }, el("summary", { text: `Rooms that moved (${d.moved.length})` }), ul));
    }
    // numbers: the compare table's rows, A, B and the difference (better marked)
    const st = el("table", { class: "compare difftable" });
    st.append(el("tr", {}, el("th", { text: "" }), el("th", { class: "num", text: nameA }), el("th", { class: "num", text: nameB }), el("th", { class: "num", text: "Change" })));
    COMPARE_ROWS.forEach(([label, get, dir, fmt]) => {
      if (label === "Score") return;                     // (the headline has the shown score)
      const va = get(a), vb = get(b);
      if (typeof va !== "number" || typeof vb !== "number") return;
      const f = fmt || ((v) => String(Math.round(v * 10) / 10));
      const dv = Math.abs(vb - va) < 0.05 ? 0 : vb - va;
      const better = dir && dv && Math.sign(dv) === Math.sign(dir);
      st.append(el("tr", {}, el("th", { scope: "row", text: label }), el("td", { class: "num", text: f(va) }), el("td", { class: "num", text: f(vb) }),
        el("td", { class: "num" + (!dv ? " muted" : better ? " good" : dir ? " bad" : ""), text: dv ? signed(dv, Number.isInteger(dv) ? 0 : 1) : "same" })));
    });
    kids.push(el("h4", { text: "Numbers" }), el("div", { class: "tablewrap" }, st));
    const terms = el("div", { id: "diffTerms" });
    kids.push(el("h4", { text: "Score by term" }), terms);
    out.replaceChildren(...kids);
    // the score split of both, from the engine (current settings)
    const bad = usableHere(a) || usableHere(b);
    if (bad) { terms.replaceChildren(el("p", { class: "muted", text: "The score split needs both layouts to belong to the hull and room list in the settings now." })); return; }
    terms.replaceChildren(el("div", { class: "toolbar tight" }, el("span", { class: "spinner", "aria-hidden": "true" }), el("span", { class: "muted", text: "Splitting both scores into their terms..." + toolBusyText() })));
    let items;
    try { items = await details([a, b]); }
    catch (e) { if (seq === diffSeq) terms.replaceChildren(el("p", { class: "muted", text: "Could not split the scores: " + (e.message || e) })); return; }
    if (seq !== diffSeq) return;
    const [ta, tb] = items;
    if (!ta || !tb || !ta.terms || !tb.terms) { terms.replaceChildren(el("p", { class: "muted", text: "One of the layouts is not legal with the current settings." })); return; }
    const ma = new Map(ta.terms), mb = new Map(tb.terms);
    const keys = [...new Set([...ma.keys(), ...mb.keys()])].filter((k) => Math.abs(ma.get(k) || 0) >= 0.05 || Math.abs(mb.get(k) || 0) >= 0.05);
    keys.sort((x, y) => Math.abs((mb.get(y) || 0) - (ma.get(y) || 0)) - Math.abs((mb.get(x) || 0) - (ma.get(x) || 0)));
    const tt = el("table", { class: "compare difftable" });
    tt.append(el("tr", {}, el("th", { text: "Term (points)" }), el("th", { class: "num", text: nameA }), el("th", { class: "num", text: nameB }), el("th", { class: "num", text: "Change" })));
    keys.forEach((k) => {
      const va = ma.get(k) || 0, vb = mb.get(k) || 0, dv = vb - va;
      tt.append(el("tr", {}, el("th", { scope: "row", text: k }), el("td", { class: "num", text: va.toFixed(1) }), el("td", { class: "num", text: vb.toFixed(1) }),
        el("td", { class: "num" + (Math.abs(dv) < 0.05 ? " muted" : dv > 0 ? " good" : " bad"), text: Math.abs(dv) < 0.05 ? "same" : signed(dv) })));
    });
    tt.append(el("tr", { class: "total" }, el("th", { scope: "row", text: "Score" }), el("td", { class: "num", text: ta.final_score.toFixed(1) }), el("td", { class: "num", text: tb.final_score.toFixed(1) }),
      el("td", { class: "num " + (tb.final_score > ta.final_score ? "good" : tb.final_score < ta.final_score ? "bad" : "muted"), text: signed(tb.final_score - ta.final_score) })));
    const old = [a, b].some((l) => Math.abs((l.final_score ?? l.score) - (l === a ? ta : tb).final_score) > 0.05);
    terms.replaceChildren(el("div", { class: "tablewrap" }, tt), el("p", { class: "muted", text: "Points each part of the score gives (negative = penalty), biggest change first, with the current scoring settings" +
      (old ? " (a layout scored with earlier settings shows another total above)." : ".") }));
  }
  $("diffBox").addEventListener("toggle", () => { if ($("diffBox").open) renderDiff(); });
  $("diffA").onchange = $("diffB").onchange = () => renderDiff();
  $("diffSwap").onclick = () => { const a = $("diffA").value; $("diffA").value = $("diffB").value; $("diffB").value = a; renderDiff(); };

  // ---------------------------------------------------------------- hull + room list from a link or the history
  function note(cls, parts) {
    const n = $("shareNote");
    n.className = "note" + (cls ? " " + cls : "");
    n.replaceChildren(...parts.map((p) => (typeof p === "string" ? document.createTextNode(p) : p)));
    n.hidden = false;
    const close = el("button", { type: "button", class: "linkbtn", text: "Dismiss", "aria-label": "Dismiss this note" });
    close.onclick = () => { n.hidden = true; };
    n.append(" ", close);
  }
  const roomRow = (r) => {
    let cat = CAT[r.cat] ? r.cat : catFromLabel(r.cat) || catForName(r.name) || "combat";
    const o = { name: String(r.name || ""), cat, w: r.w, h: r.h, count: r.count, armor: r.armor || "" };
    if (r.level != null && r.level !== "") o.level = r.level;
    if (r.short) o.short = r.short;
    return o;
  };
  const sameSetup = (hull, rooms) => hull.join("\n") === hullRows().join("\n") &&
    JSON.stringify(rooms.map((r) => [r.name, r.cat, r.w, r.h, r.count])) === JSON.stringify(cfgState.rooms.filter((r) => (r.count || 0) > 0).map((r) => [r.name, r.cat, r.w, r.h, r.count]));
  // set the hull, room list (and armor count) to `setup`; returns an undo function, or null when nothing changed
  function applySetup(setup, why) {
    const rooms = setup.rooms.map(roomRow);
    const armorChange = setup.armor != null && setup.armor !== cfgState.settings.ARMOR_COUNT;
    if (sameSetup(setup.hull, rooms) && !armorChange) return null;
    if (running) stop(`Search stopped to open ${why}.`);
    const before = { hull: cfgState.hull, rooms: clone(cfgState.rooms), armor: cfgState.settings.ARMOR_COUNT };
    const set = (s) => {
      cfgState.rooms = s.rooms;
      if (s.armor != null) cfgState.settings.ARMOR_COUNT = s.armor;
      cfgState.hull = s.hull;
      saveSettings();
      buildAll();
      updateTopNote(); updateStyleNote(); updateHullBadge(); markBuildChip(); updateSteps(); updateSavedNote();
      if (layouts.length) renderTabs();
    };
    set({ hull: setup.hull.join("\n"), rooms, armor: setup.armor });
    return () => { set(before); updateResultNotes(); };
  }
  const undoBtn = (undo, what, after) => {
    const b = el("button", { type: "button", class: "linkbtn", text: "Undo: put my hull and room list back" });
    b.onclick = () => { undo(); note("", [after || `Your hull and room list are back (the ${what} stays as a tab, for the other hull or room list).`]); };
    return b;
  };

  // ---------------------------------------------------------------- share links
  // the shown layout's hull and room list: the settings when it belongs to them, else read from the layout itself
  function shareSetup(l) {
    if ((isMine(l) ? l.sig : foundSig) === setupSig()) {
      const s = currentShip();
      return { hull: hullRows(), rows: cfgState.rooms, name: s ? s.name : isSampleHull() ? "Sample hull" : "" };
    }
    const res = new Set((l.resource_tiles || []).map(([x, y]) => x + "," + y));
    const hull = l.grid.map((row, y) => [...row].map((c, x) => (c === "#" ? "." : res.has(x + "," + y) ? "r" : "x")).join(""));
    const rows = LayoutIO.roomListFrom(LayoutIO.parse(LayoutIO.coordsText(l)), cfgState.rooms, catFromLabel, catForName).rows;
    return { hull, rows, name: "" };
  }
  async function copyShareLink() {
    const l = layouts[activeIdx];
    if (!l) return;
    const s = shareSetup(l);
    const p = Share.payloadFrom(l, s.rows, s.hull, s.name, cfgState.settings.ARMOR_COUNT, labelOf);
    if (!p) { copyMsg("This layout's rooms do not match its room list, so it cannot be shared as a link. Use Download layout (JSON)."); return; }
    let code;
    try { code = await Share.encode(p); } catch (e) { copyMsg("Could not make the link: " + (e.message || e)); return; }
    if (code.length > Share.MAX_CODE) { copyMsg(`This layout is too big for a link (${code.length} characters). Use Download layout (JSON) instead.`); return; }
    const link = location.href.split("#")[0] + "#layout=" + code;
    const long = link.length > Share.LINK_WARN ? ` It is long (${link.length} characters): some chat apps cut long links; Download layout (JSON) always works.` : "";
    try { await navigator.clipboard.writeText(link); copyMsg(`Share link copied (${link.length} characters). It opens this layout, its hull and room list.` + long); }
    catch (e) { prompt("Your browser blocked copying. Select all and copy the link:", link); copyMsg("Copy the link by hand." + long); }
  }
  async function openShared(code) {
    history.replaceState(null, "", location.pathname + location.search);
    let p;
    try { p = await Share.decode(code); }
    catch (e) { note("warn", [`This share link could not be opened: ${e.message}. Ask for the link again, or for the layout's text or JSON file (Import a layout reads both).`]); return; }
    const undo = applySetup({ hull: p.hull, rooms: p.rooms, armor: p.armor }, "a shared layout");
    const who = p.name ? ` for ${p.name}` : "";
    note("", [`Opening a shared layout${who}` + (undo ? ": the hull, room list and armor count are now the link's. " : ". ") + "Scoring it..."].concat(undo ? [undoBtn(undo, "shared layout")] : []));
    $("importText").value = Share.importText(p, labelOf);
    openImport();
    await runImport("Shared");
    const l = layouts[activeIdx];
    if (l && isMine(l) && l.origin === "Shared") {
      const here = l.final_score ?? l.score;
      $("importText").value = "";
      note("", [`Opened a shared layout${who}: score ${here.toFixed(1)} here` + (p.score != null && Math.abs(p.score - here) >= 0.5 ? ` (${p.score.toFixed(1)} when shared: the sender's scoring settings differ).` : ".") +
        (undo ? " Your hull and room list were replaced by the link's. " : " ")].concat(undo ? [undoBtn(undo, "shared layout")] : []));
      $("layoutWrap").scrollIntoView({ behavior: "smooth", block: "start" });
    } else {
      note("warn", ["The shared layout could not be imported here; the import box below says why."].concat(undo ? [" ", undoBtn(undo, "shared layout")] : []));
    }
  }
  // a room-list link (Top 100 page, Room list planner): the hull and room list only, no layout to score
  async function openRoomList(code) {
    history.replaceState(null, "", location.pathname + location.search);
    let p;
    try { p = await Share.decodeRooms(code); }
    catch (e) { note("warn", [`This room-list link could not be opened: ${e.message}.`]); return; }
    const undo = applySetup({ hull: p.hull, rooms: p.rooms, armor: p.armor }, "a room list");
    const who = p.name ? ` (${p.name})` : "";
    note("", [undo ? `The hull and room list are now the Top 100 planner's${who}: ${p.rooms.reduce((n, r) => n + r.count, 0)} rooms${p.armor != null ? `, ${p.armor} armor` : ""}. Press Start search to place them. `
      : `This hull and room list${who} are already set.`].concat(undo ? [undoBtn(undo, "room list", "Your hull and room list are back.")] : []));
    if (typeof showTab === "function") showTab("rooms");
  }
  function checkHash() {
    const code = Share.codeFrom(location.hash);
    if (code != null) { openShared(code); return; }
    const rl = Share.roomsCodeFrom && Share.roomsCodeFrom(location.hash);
    if (rl != null) openRoomList(rl);
  }

  // ---------------------------------------------------------------- PNG download, print view
  function shownSvgText() {
    const svg = $("layoutSvg").querySelector("svg");
    if (!svg) return layoutSvg(layouts[activeIdx]);
    const c = svg.cloneNode(true);
    const hl = c.querySelector("#hl");
    if (hl) hl.remove();
    return new XMLSerializer().serializeToString(c);
  }
  function titleLine(l) {
    const s = currentShip();
    return [(s ? s.name : "Ship") + " - " + tabName(activeIdx), `score ${(l.final_score ?? l.score).toFixed(1)}`,
      ovKind ? { walk: "walking time", armor: "armor coverage", cut: "cut-off & detours" }[ovKind] : ""].filter(Boolean).join("  |  ");
  }
  async function downloadPng() {
    const l = layouts[activeIdx];
    if (!l) return;
    const text = shownSvgText();
    const img = new Image();
    const url = URL.createObjectURL(new Blob([text], { type: "image/svg+xml" }));
    try {
      await new Promise((res, rej) => { img.onload = res; img.onerror = () => rej(new Error("the picture could not be drawn")); img.src = url; });
      const S = 2, pad = 16, head = 34;
      const w = l.width * TILE, h = l.height * TILE;
      const cv = document.createElement("canvas");
      cv.width = (w + 2 * pad) * S; cv.height = (h + 2 * pad + head) * S;
      const g = cv.getContext("2d");
      g.scale(S, S);
      // (page colours of the shown theme, js/theme.js; the ship picture itself stays dark)
      g.fillStyle = Theme.color("--bg", "#0a0d18"); g.fillRect(0, 0, w + 2 * pad, h + 2 * pad + head);
      g.fillStyle = Theme.color("--text", "#e9edf9"); g.font = "600 15px 'IBM Plex Sans', system-ui, sans-serif"; g.textBaseline = "middle";
      g.fillText(titleLine(l), pad, pad + head / 2 - 6);
      g.imageSmoothingEnabled = false;
      g.drawImage(img, pad, pad + head, w, h);
      const blob = await new Promise((res) => cv.toBlob(res, "image/png"));
      if (!blob) throw new Error("the browser could not make a PNG");
      Util.download(layoutFileName("png"), blob);
      copyMsg("Picture saved as PNG.");
    } catch (e) { copyMsg("Could not save a PNG: " + (e.message || e) + ". Download picture (SVG) works in every browser."); }
    finally { URL.revokeObjectURL(url); }
  }
  function fillPrintHead() {
    const l = layouts[activeIdx];
    const box = $("printHead");
    if (!l) { box.replaceChildren(); return; }
    const inv = $("inventory").closest("details");
    if (inv) inv.open = true;                                 // (the room coordinates are part of the print)
    box.replaceChildren(el("h2", { text: titleLine(l) }), el("div", { text: `Ship Layout Optimizer, ${new Date().toLocaleString()}. Hull ${l.width} x ${l.height}, ${l.rooms.length} rooms, ${l.armor.length} armor tiles, ${l.lifts.length} lifts, ${l.vents.length} vents.` }));
  }
  window.addEventListener("beforeprint", fillPrintHead);

  // ---------------------------------------------------------------- search history
  const store = (() => { try { localStorage.getItem("x"); return localStorage; } catch (e) { return null; } })();
  const hullKey = (rows) => { const t = rows.join("/"); let h = 5381; for (let i = 0; i < t.length; i++) h = ((h * 33) ^ t.charCodeAt(i)) >>> 0; return h.toString(36) + "." + t.length; };
  function hullLabel(rows) {
    const s = Hulls.count ? Hulls.byRows(rows)[0] : null;
    if (s) return s.name;
    return rows.join("\n") === DEFAULTS.hull ? "Sample hull" : `Custom hull ${rows[0] ? rows[0].length : 0} x ${rows.length}`;
  }
  function recordSearch(r, secs, stopped) {
    // (a search stopped because the hull or room list changed: the settings no longer say what it was for)
    if (!store || !r || !found.length || foundSig !== r.sig || setupSig() !== r.sig || !found[0].state) return;
    if (secs < 3 && stopped) return;                           // pressed Stop at once: nothing worth keeping
    const best = Object.assign({}, found[0]);
    delete best.legend;
    const rows = hullRows();
    SearchHistory.add(store, {
      t: Date.now(), hullKey: hullKey(rows), hullName: hullLabel(rows), sig: r.sig, scoreSig: foundScoreSig, secs: Math.round(secs),
      score: best.final_score ?? best.score, kind: r.cleanupOnly ? "clean-up" : r.fromLayout ? "from a layout" : "search", stopped: !!stopped, cores: pool.length || 1,
      hull: rows, rooms: cfgState.rooms.filter((x) => (x.count || 0) > 0).map((x) => clone(x)), armor: cfgState.settings.ARMOR_COUNT, layout: best,
    });
    renderHistory();
  }
  function openHistory(e) {
    if (LayoutIO.layoutProblem(e.layout)) { note("warn", ["That history entry is damaged and cannot be shown."]); return; }
    let undo = null;
    if (e.sig !== setupSig()) undo = applySetup({ hull: e.hull, rooms: e.rooms, armor: e.armor }, "a layout from the history");
    const l = Object.assign(clone(e.layout), { origin: "History", edits: 0, sig: e.sig, scoreSig: e.scoreSig, undo: [] });
    addMine(l);
    note("", [`Opened the best layout of your ${e.kind} of ${new Date(e.t).toLocaleString()} (${e.hullName}) as the History tab.` + (undo ? " The hull and room list are now that search's. " : " ")].concat(undo ? [undoBtn(undo, "layout")] : []));
    $("layoutWrap").scrollIntoView({ behavior: "smooth", block: "start" });
  }
  function renderHistory() {
    const box = $("historyBox"), out = $("historyOut");
    const list = store ? SearchHistory.list(store) : [];
    box.hidden = !list.length;
    $("historyCount").textContent = list.length ? `(${list.length})` : "";
    if (!list.length) { out.replaceChildren(); return; }
    const here = hullKey(hullRows());
    const groups = new Map();
    list.forEach((e) => { if (!groups.has(e.hullKey)) groups.set(e.hullKey, []); groups.get(e.hullKey).push(e); });
    const keys = [...groups.keys()].sort((a, b) => (b === here) - (a === here));
    const kids = [el("p", { class: "muted", text: `The best layout of each of your last searches, ${SearchHistory.PER_HULL} per hull, kept in this browser. Open one as its own tab (up to four own tabs).` })];
    keys.forEach((k) => {
      const g = groups.get(k);
      const top = Math.max(...g.map((e) => e.score));
      kids.push(el("h4", { text: g[0].hullName + (k === here ? " (your hull now)" : "") }));
      const ol = el("ol", { class: "histlist" });
      g.forEach((e) => {
        const open = el("button", { type: "button", class: "small", text: "Open", title: "Show this layout as a tab" + (e.sig !== setupSig() ? " (sets the hull and room list it was found for; you can undo)" : "") });
        open.onclick = () => openHistory(e);
        const del = el("button", { type: "button", class: "small", text: "Remove", "aria-label": `Remove the ${e.kind} of ${new Date(e.t).toLocaleString()} from the history` });
        del.onclick = () => { SearchHistory.remove(store, e.t); renderHistory(); const b = $("historyOut").querySelector("button"); if (b) b.focus(); else $("historyBox").querySelector("summary").focus(); };
        const what = `${e.kind}, ${fmtDur(e.secs)}` + (e.kind === "search" ? ` on ${e.cores} core${e.cores > 1 ? "s" : ""}` : "") + (e.stopped ? ", stopped" : "") +
          (e.sig !== setupSig() && k === here ? ", other room list" : "");
        ol.append(el("li", {}, el("span", { class: "hscore" + (e.score === top ? " best" : ""), text: e.score.toFixed(0), title: e.score === top ? "Best of this hull's history" : "Score" }),
          el("span", { class: "hwhen" }, el("b", { text: new Date(e.t).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) }), el("span", { class: "muted", text: " " + what })), open, del));
      });
      kids.push(ol);
    });
    const clr = el("button", { type: "button", class: "small", text: "Clear history" });
    clr.onclick = () => { if (confirm("Remove every search from the history?")) { SearchHistory.clear(store); renderHistory(); } };
    kids.push(el("div", { class: "toolbar tight" }, clr));
    out.replaceChildren(...kids);
  }

  // ---------------------------------------------------------------- wire up
  $("shareBtn").onclick = copyShareLink;
  $("dlPng").onclick = downloadPng;
  $("printBtn").onclick = () => { fillPrintHead(); window.print(); };
  window.addEventListener("hashchange", checkHash);
  // a share link opens once the ship list and top-100 data are in (the hull's name, the Top 100 notes)
  Promise.all([Hulls.load(false).catch(() => null), Top100.load({ page: true }).catch(() => null)]).then(() => { renderHistory(); checkHash(); });
  renderHistory();
  return {
    afterRender: (l) => drawOverlay(l),
    afterTabs,
    recordSearch,
    details, openEntry: openHistory,       // (js/runkitui.js: run summary, batch queue results)
    _test: { details, applySetup, shareSetup, openShared },
  };
})();
// app.js rendered the restored layouts before this file loaded: draw the overlay and fill Compare two layouts now
if (layouts[activeIdx]) { renderTabs(); renderLayout(); }
