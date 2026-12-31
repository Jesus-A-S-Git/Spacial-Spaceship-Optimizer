"use strict";
// Settings presets (optimizer page, Advanced tab): one-click weight sets with a plain explanation each, a reset to the
// defaults and a list of the settings that differ from the defaults.
// The pure part (Presets) is checked by tools/test_projects.js; the page part at the bottom runs only on index.html
// (after js/app.js, whose DEFAULTS, WEIGHT_GROUPS, STRUCTURE_FIELDS, SEARCH_FIELDS and STYLES it uses).
//   Presets.LIST                 [{id, name, text, set: {weight: value}, flags: {use_top: ...}}]
//   Presets.apply(cfg, p, defaults, keys)   the managed keys back to their defaults, then the preset's own values
//   Presets.match(cfg, defaults, keys)      id of the preset the settings are on now, or null
//   Presets.diff(cfg, defaults, labels)     [{group, key, label, def, cur}] for every setting that differs
const Presets = (() => {
  // Every preset starts from the page's defaults (the top-player style) and changes only the weights it names.
  const LIST = [
    { id: "top", name: "Like the top 100", flags: { use_top: true, deck_starts: true, learn_top: true }, set: {},
      text: "The default. Armor first, as the top-100 ladder ships do. Starts from their layouts on your hull and scores with their room habits." },
    { id: "armor", name: "Max armor", set: { W_ARMOR: 8, W_ARMOR_UNDER: 40, PRIORITY_UNDER_MULT: 3, W_UNARMORED: 400, W_PRIORITY_UNARMORED: 800, W_TRAVEL: 0.4, W_CORNER: 0.2, W_DETOUR: 10, W_DISC: 10 },
      text: "Every combat room as close to its armor sweet spot as it gets. Crew walk further, and a room may end up cut off from the others." },
    { id: "walk", name: "Short walks", set: { W_TRAVEL: 2, W_CORNER: 1.5, W_REACH: 0.5, W_DETOUR: 40, W_DETOUR_MAX: 12, W_DISC: 100, W_ARMOR: 3, MAX_LIFTS: 5, W_LIFT_COUNT: 10 },
      text: "Crew get to every combat room fast: shorter trips, fewer detours, one more lift allowed. Costs some armor." },
    { id: "connected", name: "Every room connected", set: { W_ARMOR: 1, W_DISC: 500, W_TRAVEL: 5, W_CORNER: 4, W_GAP: 12, MIN_LIFTS: 2, MAX_LIFTS: 6, W_LIFT_COUNT: 8, ARMOR_BESIDE_NONCOMBAT: 0 },
      text: "The page's original style: crew can walk between all combat rooms, with short trips. Much less armor than the top ships." },
    { id: "tight", name: "No wasted space", set: { W_EMPTY: 12, W_GAP: 5, W_RUN: 12, W_POCKET: 4, W_BONUS_3X2: 15 },
      text: "Packs the rooms close together: fewer empty tiles and corridors, more bonus rooms in what is left." },
    { id: "own", name: "Own rules only", flags: { use_top: false, deck_starts: false, learn_top: false }, set: {},
      text: "Ignores the top 100: starts from scratch and scores only by the page's own rules. Good to see what else is possible." },
  ];
  const FLAG_LABELS = {
    use_top: "Start from top-100 layouts on this hull", deck_starts: "Also start from deck layouts like top ships",
    learn_top: "Score with patterns learned from the top 100", walk_noncombat: "Game-like walking",
    connect_all: "Connect every combat room", resource_anywhere: "Resource rooms may also use x tiles",
    fill_gaps_armor: "Extra armor in leftover gaps", place_bonus_rooms: "Fill leftover space with bonus rooms",
    place_bonus_2x2: "Also place 2x2 bonus rooms",
  };
  function apply(cfg, p, defaults, keys) {
    keys.forEach((k) => { if (k in defaults.settings) cfg.settings[k] = defaults.settings[k]; });
    Object.assign(cfg.settings, p.set);
    Object.assign(cfg, p.flags || {});
    return cfg;
  }
  function match(cfg, defaults, keys) {
    const hit = LIST.find((p) => keys.every((k) => +cfg.settings[k] === +(k in p.set ? p.set[k] : defaults.settings[k])) &&
      Object.entries(p.flags || {}).every(([k, v]) => cfg[k] === v));
    return hit ? hit.id : null;
  }
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  // labels: {settings: {KEY: label}, search: {key: label}}
  function diff(cfg, defaults, labels) {
    const out = [];
    for (const g of ["settings", "search"]) {
      for (const [k, d] of Object.entries(defaults[g])) {
        if (+cfg[g][k] !== +d) out.push({ group: g, key: k, label: (labels[g] && labels[g][k]) || k, def: d, cur: cfg[g][k] });
      }
    }
    for (const [k, label] of Object.entries(FLAG_LABELS)) {
      if (k in defaults && cfg[k] !== defaults[k]) out.push({ group: "flag", key: k, label, def: defaults[k], cur: cfg[k] });
    }
    for (const [k, label] of [["priority_range", "Priority armor sweet spot"], ["combat_range", "Combat armor sweet spot"]]) {
      if (!same(cfg[k], defaults[k])) out.push({ group: "range", key: k, label, def: defaults[k], cur: cfg[k] });
    }
    return out;
  }
  return { LIST, FLAG_LABELS, apply, match, diff };
})();
if (typeof module !== "undefined") module.exports = Presets;

// ---------------------------------------------------------------- page part (index.html)
if (typeof document !== "undefined" && document.getElementById("secAdvanced") && typeof cfgState !== "undefined") {
  (() => {
    // the keys a preset sets: every scoring weight, plus the lift limits the styles change
    const KEYS = WEIGHT_GROUPS.flatMap(([, f]) => f.map(([k]) => k)).concat(["MIN_LIFTS", "MAX_LIFTS"]);
    const LABELS = { settings: {}, search: {} };
    STRUCTURE_FIELDS.concat(...WEIGHT_GROUPS.map(([, f]) => f)).forEach(([k, l]) => { LABELS.settings[k] = l; });
    SEARCH_FIELDS.forEach(([k, l]) => { LABELS.search[k] = l; });
    const fmtV = (v) => (typeof v === "boolean" ? (v ? "on" : "off") : Array.isArray(v) ? v.join("-") : String(v));

    const box = el("details", { class: "sub presets", id: "presetBox", open: "" });
    const cards = el("div", { class: "presetgrid", role: "group", "aria-label": "Weight presets" });
    const msg = el("span", { class: "muted", role: "status", id: "presetMsg" });
    const now = el("p", { class: "muted", id: "presetNow" });
    const diffBox = el("details", { class: "sub", id: "presetDiff" });
    const diffSum = el("summary", { text: "What differs from the defaults" });
    const diffOut = el("div", { id: "presetDiffOut" });
    diffBox.append(diffSum, diffOut);
    const reset = el("button", { type: "button", class: "small", id: "presetReset", title: "Weights, armor rules, search details and the checkboxes back to the defaults. Your hull, room list and armor tile count stay." },
      document.createTextNode("Reset settings to defaults"));
    box.append(el("summary", { text: "Presets" }),
      el("p", { class: "muted", text: "One click sets the scoring weights for a goal. Each starts from the defaults; your hull, rooms and armor tile count stay. Start a search afterwards." }),
      cards, now, el("div", { class: "toolbar tight" }, reset, msg), diffBox);
    const advToolbar = document.querySelector("#secAdvanced > .toolbar");
    (advToolbar || document.querySelector("#secAdvanced h2")).after(box);

    Presets.LIST.forEach((p) => {
      const b = el("button", { type: "button", class: "small", "data-preset": p.id, "aria-pressed": "false" }, document.createTextNode(p.name));
      b.onclick = () => use(p);
      cards.append(el("div", { class: "presetcard" }, b, el("span", { class: "muted", text: p.text })));
    });

    // the settings changed outside this box: rebuild the inputs that show them
    function rebuild() {
      saveSettings();
      buildStructure(); buildWeights(); buildSearch(); buildRooms();
      [["useTop", "use_top"], ["deckStarts", "deck_starts"], ["learnTop", "learn_top"], ["walkNc", "walk_noncombat"], ["connectAll", "connect_all"]]
        .forEach(([id, k]) => { $(id).checked = !!cfgState[k]; });
      updateStyleNote(); updateTopNote(); updateSavedNote();
      refresh();
    }
    function use(p) {
      if (running) { msg.textContent = "Stop the search first: presets change how layouts are scored."; return; }
      Presets.apply(cfgState, p, DEFAULTS, KEYS);
      rebuild();
      msg.textContent = `${p.name} is on. Start a search to use it.`;
    }
    reset.onclick = () => {
      if (running) { msg.textContent = "Stop the search first."; return; }
      const keep = { hull: cfgState.hull, rooms: cfgState.rooms, armor: cfgState.settings.ARMOR_COUNT, plan: cfgState.plan };
      const d = clone(DEFAULTS);
      Object.assign(cfgState, d, { hull: keep.hull, rooms: keep.rooms, plan: keep.plan });
      cfgState.settings.ARMOR_COUNT = keep.armor;
      rebuild();
      msg.textContent = "Settings are back to the defaults (hull, rooms and armor tile count kept).";
    };
    function refresh() {
      const id = Presets.match(cfgState, DEFAULTS, KEYS);
      cards.querySelectorAll("button[data-preset]").forEach((b) => {
        b.classList.toggle("active", b.dataset.preset === id);
        b.setAttribute("aria-pressed", String(b.dataset.preset === id));
      });
      const list = Presets.diff(cfgState, DEFAULTS, LABELS);
      const p = Presets.LIST.find((x) => x.id === id);
      now.textContent = p ? `Now: ${p.name}.` : "Now: your own mix of settings (no preset matches).";
      diffSum.textContent = `What differs from the defaults (${list.length})`;
      if (!list.length) { diffOut.replaceChildren(el("p", { class: "muted", text: "Every setting is at its default." })); return; }
      const t = el("table", { class: "presetdiff" });
      t.append(el("tr", {}, el("th", { text: "Setting" }), el("th", { class: "num", text: "Default" }), el("th", { class: "num", text: "Yours" }), el("th")));
      list.forEach((d) => {
        const b = el("button", { type: "button", class: "small", text: "Use default", "aria-label": `Use the default for ${d.label}` });
        b.onclick = () => {
          if (running) { msg.textContent = "Stop the search first."; return; }
          if (d.group === "settings" || d.group === "search") cfgState[d.group][d.key] = d.def;
          else cfgState[d.key] = clone(d.def);
          rebuild();
          const nb = diffOut.querySelector("button"); (nb || diffSum).focus();
        };
        const note = d.key === "ARMOR_COUNT" ? " (set by Use these rooms)" : "";
        t.append(el("tr", {}, el("td", { text: d.label + note }), el("td", { class: "num", text: fmtV(d.def) }), el("td", { class: "num changed", text: fmtV(d.cur) }), el("td", {}, b)));
      });
      diffOut.replaceChildren(el("div", { class: "tablewrap" }, t));
    }
    // any settings input on the page may change what differs: refresh after each change
    document.querySelector("aside.settings").addEventListener("change", () => setTimeout(refresh, 0));
    document.querySelector("aside.settings").addEventListener("click", (e) => { if (e.target.closest("#style_top, #style_original, #resetBtn")) setTimeout(refresh, 0); });
    refresh();
    window.PresetsUI = { refresh, rebuild, KEYS };
  })();
}
