"use strict";
// Optimizer page, Projects tab (loaded after js/app.js and js/projects.js; uses app.js's state and helpers).
// Save the hull, room list, settings, own layout tabs and notes under a name; open, rename, duplicate, delete;
// export every project to one JSON file and import it back (checked strictly by Projects.parseImport).
const ProjectsUI = (() => {
  const OPEN_KEY = "shipOptimizerProjectOpen.v1";   // id of the project opened (or saved) last
  const pane = $("secProjects");
  if (!pane) return null;
  const opts = () => ({ defaults: DEFAULTS, catIds: ROOM_CATEGORIES.map((c) => c.id), tabOk: isOwnLayout });
  let list = [];
  try { list = Projects.load(localStorage, opts()); } catch (e) { list = []; }
  let openId = null;
  try { openId = localStorage.getItem(OPEN_KEY); } catch (e) { /* storage blocked */ }
  if (!list.some((p) => p.id === openId)) openId = null;
  let undoDelete = null;      // {project, index} of the project deleted last

  // ------------------------------------------------------------ the pane
  const nameIn = el("input", { type: "text", id: "projName", maxlength: String(Projects.LIMITS.name), placeholder: "Project name, e.g. Main ship, missiles", autocomplete: "off", "aria-label": "Project name" });
  const notesIn = el("textarea", { id: "projNotes", rows: "3", maxlength: String(Projects.LIMITS.notes), placeholder: "Notes (optional): what you tried, what to change next ...", "aria-label": "Project notes" });
  const keepBest = el("input", { type: "checkbox", id: "projKeepBest" });
  const keepLabel = el("label", { class: "inline", id: "projKeepLabel" }, keepBest, document.createTextNode(" Also keep the best search layout (as a tab)"));
  const saveNew = el("button", { type: "button", class: "primary small", id: "projSaveNew", text: "Save as new project" });
  const saveOver = el("button", { type: "button", class: "small", id: "projSave", hidden: "" });
  const msg = el("div", { class: "muted", id: "projMsg", role: "status" });
  const openNote = el("p", { class: "muted", id: "projOpenNote" });
  const listBox = el("div", { id: "projList" });
  const exportBtn = el("button", { type: "button", class: "small", id: "projExport", text: "Export all to a file" });
  const importBtn = el("button", { type: "button", class: "small", id: "projImportBtn", text: "Import from a file" });
  const importIn = el("input", { type: "file", id: "projImport", accept: ".json,application/json", hidden: "" });
  const usageBox = el("div", { class: "projusage", id: "projUsage" });
  pane.append(
    el("h2", { text: "Projects" }),
    el("p", { class: "muted", text: "Keep several setups: the hull, the room list, every setting, your own layout tabs and notes, under one name. They stay in this browser; export them to move to another one." }),
    openNote,
    el("div", { class: "projform" }, nameIn, notesIn, keepLabel, el("div", { class: "toolbar tight" }, saveNew, saveOver)),
    msg,
    el("h4", { text: "Saved projects" }),
    listBox,
    el("div", { class: "toolbar tight" }, exportBtn, importBtn, importIn),
    usageBox,
  );

  const say = (t, kind) => { msg.textContent = t || ""; msg.className = kind === "bad" ? "bad" : "muted"; };
  const kb = (n) => (n < 1000 ? "under 1 KB" : `${Math.round(n / 1000).toLocaleString()} KB`);
  const when = (t) => new Date(t).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
  function store() {
    Projects.save(localStorage, list);
    try { if (openId) localStorage.setItem(OPEN_KEY, openId); else localStorage.removeItem(OPEN_KEY); } catch (e) { /* ignore */ }
  }
  // the settings as a project keeps them (only known keys, checked values; throws on a broken hull)
  const cleanCfg = (c) => Projects.sanitizeConfig(clone(c), DEFAULTS, ROOM_CATEGORIES.map((x) => x.id)).cfg;
  // the search's best layout is already one of the own tabs (e.g. a project saved with it was opened)
  const bestIsTab = () => !!found[0] && mine.some((l) => JSON.stringify(l.state) === JSON.stringify(found[0].state));
  // the setup now, as a project's contents
  function snapshot() {
    const tabs = mine.map((l) => clone(l));
    const best = found[0];
    if (keepBest.checked && !keepBest.disabled && best && best.state && foundSig === setupSig() && !bestIsTab())
      tabs.unshift(Object.assign(clone(best), { origin: "Saved", edits: 0, sig: foundSig, scoreSig: foundScoreSig || scoreSig(), undo: [] }));
    return { config: cleanCfg(cfgState), tabs: tabs.slice(-Projects.LIMITS.tabs) };
  }
  const hullName = (cfg) => {
    const rows = cfg.hull.split("\n").map((r) => r.trim()).filter(Boolean);
    const s = Hulls.count ? Hulls.byRows(rows)[0] : null;
    return s ? s.name : `${rows[0].length} x ${rows.length} hull`;
  };
  // changed since saved: other settings, or other own tabs (a project saved with the search's best has it as an extra first tab)
  const fp = (tabs) => tabs.map((l) => [l.origin, l.edits, l.score].join(":")).join("|");
  const isChanged = (p) => { let c = null; try { c = cleanCfg(cfgState); } catch (e) { return true; } return Projects.stable(p.config) !== Projects.stable(c) ||
    (fp(p.tabs) !== fp(mine) && !(p.tabs[0] && p.tabs[0].origin === "Saved" && fp(p.tabs.slice(1)) === fp(mine))); };

  // ------------------------------------------------------------ actions
  function saveAsNew() {
    try {
      const s = snapshot();
      const name = Projects.uniqueName(list, nameIn.value || (currentShip() ? currentShip().name : "My ship"));
      if (list.length >= Projects.LIMITS.projects) { say(`You have ${list.length} projects, the most this page keeps. Delete one first.`, "bad"); return; }
      const p = Projects.make({ name, notes: notesIn.value, config: s.config, tabs: s.tabs });
      list.unshift(p);
      openId = p.id;
      try { store(); } catch (e) { list.shift(); openId = null; throw e; }
      nameIn.value = p.name;
      say(`Saved "${p.name}" (${kb(Projects.sizeOf(p))}${p.tabs.length ? `, ${p.tabs.length} layout tab${p.tabs.length > 1 ? "s" : ""}` : ""}).`);
    } catch (e) { say("Could not save: " + e.message, "bad"); }
    render();
  }
  function saveOverOpen() {
    const k = list.findIndex((p) => p.id === openId);
    if (k < 0) return saveAsNew();
    const old = list[k];
    try {
      const s = snapshot();
      const p = Projects.make({ name: Projects.uniqueName(list, nameIn.value || old.name, old), notes: notesIn.value, config: s.config, tabs: s.tabs, created: old.created });
      p.id = old.id;
      list[k] = p;
      try { store(); } catch (e) { list[k] = old; throw e; }
      nameIn.value = p.name;
      say(`Saved the changes to "${p.name}".`);
    } catch (e) { say("Could not save: " + e.message, "bad"); }
    render();
  }
  // the project's setup becomes the page's: settings (through loadSettings, as a settings file), then its own tabs
  function open(p) {
    if (running) stop(`Search stopped to open the project "${p.name}".`);
    toolReset("Stopped: a project was opened.", true);
    const cfg = clone(p.config);
    try { localStorage.setItem(STORE_KEY, JSON.stringify(cfg)); } catch (e) { /* blocked: handled below */ }
    cfgState = loadSettings();
    if (cfgState.hull !== cfg.hull) cfgState = Object.assign(clone(DEFAULTS), cfg);   // storage blocked: use the project as is
    saveSettings();
    buildAll();
    [["useTop", "use_top"], ["deckStarts", "deck_starts"], ["learnTop", "learn_top"], ["walkNc", "walk_noncombat"], ["connectAll", "connect_all"]]
      .forEach(([id, k]) => { $(id).checked = !!cfgState[k]; });
    buildPlanner(); updateTopNote(); updateStyleNote(); updateHullBadge(); markBuildChip(); updateSavedNote();
    mine = p.tabs.map((l) => Object.assign(clone(l), { undo: Array.isArray(l.undo) ? clone(l.undo) : [] }));
    saveMine();
    activeIdx = 0;
    if (mine.length) showLayout(mine[0]);
    else if (found.length) setLayouts(found, false);
    else { layouts = []; $("altTabs").hidden = true; $("scoreNote").hidden = true; $("layoutWrap").hidden = true; $("emptyMsg").hidden = false; $("compareBox").hidden = true; }
    updateResultNotes(); updateSteps();
    if (typeof PresetsUI !== "undefined") PresetsUI.refresh();
    openId = p.id;
    try { store(); } catch (e) { /* the list itself did not change */ }
    nameIn.value = p.name; notesIn.value = p.notes;
    say(`Opened "${p.name}"${p.tabs.length ? ` with ${p.tabs.length} layout tab${p.tabs.length > 1 ? "s" : ""}` : ""}.`);
    render();
  }
  function rename(p, row) {
    const inp = el("input", { type: "text", value: p.name, maxlength: String(Projects.LIMITS.name), "aria-label": `New name for ${p.name}` });
    const ok = el("button", { type: "button", class: "small primary", text: "Rename" });
    const cancel = el("button", { type: "button", class: "small", text: "Cancel" });
    const done = (save) => {
      if (save) {
        const old = p.name;
        p.name = Projects.uniqueName(list, inp.value || old, p);
        p.updated = Date.now();
        try { store(); say(`Renamed "${old}" to "${p.name}".`); } catch (e) { p.name = old; say("Could not rename: " + e.message, "bad"); }
        if (p.id === openId) nameIn.value = p.name;
      }
      render();
      const b = listBox.querySelector(`[data-id="${p.id}"] button`); if (b) b.focus();
    };
    ok.onclick = () => done(true);
    cancel.onclick = () => done(false);
    inp.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); done(true); } else if (e.key === "Escape") { e.preventDefault(); done(false); } });
    row.querySelector(".projname").replaceChildren(inp, ok, cancel);
    inp.focus(); inp.select();
  }
  function dup(p) {
    if (list.length >= Projects.LIMITS.projects) { say(`At most ${Projects.LIMITS.projects} projects. Delete one first.`, "bad"); return; }
    const c = Projects.duplicate(list, p);
    list.splice(list.indexOf(p) + 1, 0, c);
    try { store(); say(`Made a copy: "${c.name}".`); } catch (e) { list.splice(list.indexOf(c), 1); say("Could not copy: " + e.message, "bad"); }
    render();
  }
  function del(p) {
    const k = list.indexOf(p);
    list.splice(k, 1);
    if (openId === p.id) openId = null;
    try { store(); } catch (e) { /* removing makes room */ }
    undoDelete = { project: p, index: k };
    render();
    const u = el("button", { type: "button", class: "linkbtn", id: "projUndo", text: "Undo" });
    u.onclick = () => {
      if (!undoDelete) return;
      list.splice(Math.min(undoDelete.index, list.length), 0, undoDelete.project);
      try { store(); say(`"${undoDelete.project.name}" is back.`); } catch (e) { say("Could not undo: " + e.message, "bad"); }
      undoDelete = null;
      render();
    };
    msg.className = "muted";
    msg.replaceChildren(document.createTextNode(`Deleted "${p.name}". `), u);
    u.focus();
  }
  function exportAll() {
    if (!list.length) { say("No projects to export yet."); return; }
    const d = new Date(), pad = (n) => String(n).padStart(2, "0");
    download(`ship-optimizer-projects-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}.json`, Projects.exportText(list), "application/json");
    say(`Exported ${list.length} project${list.length > 1 ? "s" : ""}.`);
  }
  async function importFile(f) {
    if (!f) return;
    if (f.size > Projects.LIMITS.fileBytes) { say(`Could not import ${f.name}: the file is too big (over ${Projects.LIMITS.fileBytes / 1024 / 1024} MB).`, "bad"); return; }
    try {
      const r = Projects.parseImport(await f.text(), Object.assign(opts(), { existing: list, fileName: f.name }));
      const before = list.length;
      list = list.concat(r.projects);
      try { store(); } catch (e) { list = list.slice(0, before); throw e; }
      const bits = [`Imported ${r.projects.length} project${r.projects.length > 1 ? "s" : ""} from ${f.name}.`];
      if (r.droppedTabs) bits.push(`${r.droppedTabs} damaged layout tab${r.droppedTabs > 1 ? "s were" : " was"} left out.`);
      if (r.skipped.length) bits.push(`Skipped: ${r.skipped.slice(0, 3).join("; ")}${r.skipped.length > 3 ? ` and ${r.skipped.length - 3} more` : ""}.`);
      say(bits.join(" "));
    } catch (e) { say(`Could not import ${f.name}: ${e.message.replace(/\.$/, "")}.`, "bad"); }
    render();
  }

  // ------------------------------------------------------------ drawing
  function render() {
    const cur = list.find((p) => p.id === openId);
    saveOver.hidden = !cur;
    if (cur) saveOver.textContent = `Save changes to "${cur.name}"`;
    openNote.textContent = cur ? `Open project: ${cur.name}` + (isChanged(cur) ? " (changed since it was saved)." : " (no changes since it was saved).") : "No project open. Save this setup to start one.";
    const canKeep = found.length > 0 && found[0].state && foundSig === setupSig() && mine.length < Projects.LIMITS.tabs && !bestIsTab();
    keepBest.disabled = !canKeep;
    keepLabel.classList.toggle("off", !canKeep);
    keepLabel.title = canKeep ? "The search's best layout is saved as a tab named Saved" :
      mine.length >= Projects.LIMITS.tabs ? "There are already four own tabs (the most a project keeps)" :
      found.length && bestIsTab() ? "The best search layout is already one of the tabs" : "No search result for this hull and room list yet";
    if (canKeep && !keepBest.dataset.touched) keepBest.checked = true;
    if (!list.length) listBox.replaceChildren(el("p", { class: "muted", text: "No saved projects yet." }));
    else {
      const ol = el("ol", { class: "projlist" });
      list.forEach((p) => {
        const rooms = p.config.rooms.reduce((n, r) => n + (r.count || 0), 0);
        const row = el("li", { "data-id": p.id, class: p.id === openId ? "open" : "" });
        const name = el("div", { class: "projname" }, el("b", { text: p.name }), p.id === openId ? el("span", { class: "badge", text: "open" }) : "");
        const meta = el("div", { class: "muted projmeta", text: `${hullName(p.config)}, ${rooms} room${rooms === 1 ? "" : "s"}` +
          (p.tabs.length ? `, ${p.tabs.length} layout tab${p.tabs.length > 1 ? "s" : ""}` : "") + ` · saved ${when(p.updated)} · ${kb(Projects.sizeOf(p))}` });
        const notes = p.notes ? el("div", { class: "projnotes", text: p.notes.length > 160 ? p.notes.slice(0, 157) + "..." : p.notes, title: p.notes }) : "";
        const b = (t, f, label) => { const x = el("button", { type: "button", class: "small", text: t, "aria-label": `${label} ${p.name}` }); x.onclick = f; return x; };
        row.append(name, meta, notes, el("div", { class: "toolbar tight" },
          b("Open", () => open(p), "Open"), b("Rename", () => rename(p, row), "Rename"), b("Duplicate", () => dup(p), "Duplicate"), b("Delete", () => del(p), "Delete")));
        ol.append(row);
      });
      listBox.replaceChildren(ol);
    }
    exportBtn.disabled = !list.length;
    // storage readout
    const u = Projects.usage(localStorage);
    const pc = Math.min(100, (100 * u.total) / u.quota);
    usageBox.replaceChildren(
      el("div", { class: "usagebar", role: "img", "aria-label": `Storage used: ${pc.toFixed(0)}%` }, el("i", { style: `width:${pc.toFixed(1)}%`, class: pc > 85 ? "full" : "" })),
      el("div", { class: "muted", text: `This page keeps ${kb(u.total)} in this browser (projects ${kb(u.projects)}), of about 5,000 KB most browsers allow a site.` +
        (pc > 85 ? " Nearly full: export your projects and delete some, or clear the search history." : "") }));
  }
  saveNew.onclick = saveAsNew;
  saveOver.onclick = saveOverOpen;
  exportBtn.onclick = exportAll;
  importBtn.onclick = () => importIn.click();
  importIn.onchange = (e) => { const f = e.target.files[0]; e.target.value = ""; importFile(f); };
  keepBest.onchange = () => { keepBest.dataset.touched = "1"; };
  nameIn.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); (openId ? saveOverOpen : saveAsNew)(); } });
  const cur = list.find((p) => p.id === openId);
  if (cur) { nameIn.value = cur.name; notesIn.value = cur.notes; }
  // keep the "changed since" note and the storage readout fresh while the tab is open
  new MutationObserver(() => { if (!pane.hidden) render(); }).observe(pane, { attributes: true, attributeFilter: ["hidden"] });
  document.querySelector("aside.settings").addEventListener("change", (e) => { if (!pane.hidden && !pane.contains(e.target)) render(); });
  Promise.all([Hulls.load(false).catch(() => null)]).then(render);
  render();
  // Ctrl+S (js/tour.js): save over the open project, else as a new one
  return { render, quickSave: () => { render(); (openId ? saveOverOpen : saveAsNew)(); return list.find((p) => p.id === openId); }, _list: () => list };
})();
