"use strict";
// Layout editor (editor.html): the pure part, no page code (tools/test_editor.js checks it in node).
//   A document is {hull: [rows of x / r / .], rows: room list (as the optimizer's Rooms tab), state: {pos, lifts,
//   vents} (rooms in the engine's order), armor: armor tile count, name}.
//   rooms(doc)                 the rooms in the engine's order, with their names ("Bedroom #2"), kind and size
//   problems(doc, opts)        why the layout is not legal (JS port of web_driver.layout_problems), instantly
//   moveRooms / swapRooms / addLift / moveLift / resizeLift / removeLift / addVent / moveVent / removeVent
//                              new states (the old one is never changed)
//   History                    deep undo / redo of states
//   engineConfig(doc, base)    the configuration js/worker.js hands to the engine (like buildConfig in js/app.js)
//   setupSig(hull, rows)       the optimizer's setupSig (an own tab sent there belongs to this hull and room list)
// Needs js/categories.js (catOf, CAT) and js/layoutio.js (LayoutIO) loaded first.
const EditorCore = (() => {
  const KINDS = ["priority", "combat", "noncombat", "resource"];
  // The optimizer's default settings (DEFAULTS in js/app.js, without hull, rooms, search and plan), used when
  // this browser has no optimizer settings yet. tools/test_editor.js checks that they stay the same as app.js's.
  const DEFAULTS = {
    resource_anywhere: true, place_bonus_rooms: true, fill_gaps_armor: true, place_bonus_2x2: true,
    walk_noncombat: true, connect_all: true, deck_starts: true, learn_top: true,
    priority_range: [3, 6], combat_range: [2, 6],
    settings: {
      ARMOR_COUNT: 45, MIN_LIFTS: 1, MAX_LIFTS: 4, START_LIFTS: 2, VENT_COUNT: 8,
      VENT_LINK_COST: 1, LIFT_COST: 2, MAX_EMPTY_RUN: 3,
      PRIORITY_WEIGHT: 3, W_ARMOR: 5, W_UNARMORED: 250, W_PRIORITY_UNARMORED: 500, W_FLOAT: 45,
      W_ARMOR_UNDER: 25, PRIORITY_UNDER_MULT: 2, W_ARMOR_OVER: 2,
      W_TRAVEL: 0.75, W_CORNER: 0.4, W_REACH: 0, W_REACH_MAX: 0, W_DETOUR: 20, W_DETOUR_MAX: 6, W_DISC: 20, CORNER_UNREACHABLE: 60,
      W_LIFT: 35, W_LTOUCH: 25, W_LIFT_BALANCE: 50, W_LIFT_COUNT: 18,
      W_GAP: 2.5, W_EMPTY: 6, W_POCKET: 0, W_RUN: 6, W_ISO: 25, W_BONUS_3X2: 10, W_BONUS_2X2: 5,
      W_SPREAD: 1.5, SPREAD_CAP: 24, W_VENT: 15, W_CENTER: 3, W_BOOST: 20, W_PATTERN: 3, W_SHELL: 3, W_NC_CLUSTER: 15, W_LIFT_DENSITY: 20, W_GATE: 10,
      ARMOR_BESIDE_NONCOMBAT: 1,
    },
  };
  const clone = (o) => JSON.parse(JSON.stringify(o));
  // A state may carry its room list (rows): the editor keeps it there, so undo / redo also undo room list edits.
  const cloneRows = (rows) => rows.map((r) => Object.assign({}, r));
  const cloneState = (s) => Object.assign({ pos: s.pos.map((p) => [p[0], p[1]]), lifts: s.lifts.map((l) => [l[0], l[1], l[2]]), vents: s.vents.map((v) => [v[0], v[1]]) },
    s.rows ? { rows: cloneRows(s.rows) } : {});
  // the layout alone (what the engine and the files get)
  const plainState = (s) => ({ pos: s.pos.map((p) => [p[0], p[1]]), lifts: s.lifts.map((l) => [l[0], l[1], l[2]]), vents: s.vents.map((v) => [v[0], v[1]]) });
  const rowsKey = (rows) => rows.map((r) => [r.name, r.cat, r.w, r.h, r.count, r.armor || "", r.short || ""].join("~")).join("|");
  const stateKey = (s) => JSON.stringify(s.rows ? [s.pos, s.lifts, s.vents, rowsKey(s.rows)] : [s.pos, s.lifts, s.vents]);

  // the optimizer's stored settings (localStorage "shipOptimizerSettings.v1", read only) over the defaults
  function baseSettings(stored) {
    const d = clone(DEFAULTS);
    if (!stored || typeof stored !== "object") return d;
    const out = Object.assign(d, stored);
    out.settings = Object.assign(clone(DEFAULTS.settings), stored.settings || {});
    return out;
  }

  // ---- rooms in the engine's order (web_driver.categorized_rooms): priority, combat, non-combat, resource rooms,
  // each kind in list order, each row `count` times; a row with several rooms numbers them ("Bedroom #2")
  function rooms(doc) {
    const out = [];
    KINDS.forEach((k) => doc.rows.forEach((r, ri) => {
      const c = catOf(r.cat);
      if (c.kind !== k || !((r.count || 0) > 0)) return;
      const name = String(r.name || c.label).trim().slice(0, 40) || "Room";
      for (let j = 0; j < r.count; j++) {
        out.push({ row: ri, j, name: r.count > 1 ? `${name} #${j + 1}` : name, label: name, cat: c.id, catLabel: c.label, kind: c.kind,
          w: r.w, h: r.h, short: r.short || "", color: c.color });
      }
    }));
    return out;
  }
  const roomCount = (rows) => rows.reduce((a, r) => a + (catOf(r.cat) && (r.count || 0) > 0 ? r.count : 0), 0);

  // ---- the hull
  const width = (hull) => (hull[0] || "").length;
  const onHull = (hull, x, y) => y >= 0 && y < hull.length && x >= 0 && x < hull[y].length && hull[y][x] !== ".";
  const isRes = (hull, x, y) => onHull(hull, x, y) && hull[y][x] === "r";
  const freeTile = (hull, x, y) => onHull(hull, x, y) && hull[y][x] !== "r";      // lifts, vents, armor go here

  // occupancy: tile "x,y" -> room index (first room on a tile), plus lift / vent tiles
  function occupancy(doc, rs) {
    rs = rs || rooms(doc);
    const tiles = new Map(), lifts = new Map(), vents = new Map();
    doc.state.pos.forEach(([x, y], i) => {
      const r = rs[i];
      if (!r) return;
      for (let yy = y; yy < y + r.h; yy++) for (let xx = x; xx < x + r.w; xx++) { const k = xx + "," + yy; if (!tiles.has(k)) tiles.set(k, i); }
    });
    doc.state.lifts.forEach(([x, y0, y1], i) => { for (let y = y0; y <= y1; y++) lifts.set(x + "," + y, i); });
    doc.state.vents.forEach(([x, y], i) => vents.set(x + "," + y, i));
    return { tiles, lifts, vents };
  }

  const span = (a, b) => (a >= 0 && b >= 0 ? `${a}-${b}` : `${a} to ${b}`);
  // Why the layout is not legal, one problem per entry {text, rooms: [i], lifts: [i], vents: [i]} ([] = legal).
  // The same checks and wording as web_driver.layout_problems (the engine confirms when it scores).
  // opts: {resourceAnywhere (resource rooms may use normal tiles), ventGameLinks (vents may sit side by side), ventCount}
  function problems(doc, opts) {
    opts = Object.assign({ resourceAnywhere: true, ventGameLinks: true, ventCount: Infinity }, opts || {});
    const hull = doc.hull, W = width(hull), H = hull.length, rs = rooms(doc), st = doc.state;
    const out = [];
    const add = (text, what) => out.push(Object.assign({ text, rooms: [], lifts: [], vents: [] }, what));
    if (st.pos.length !== rs.length) { add(`The layout has ${st.pos.length} rooms but the room list has ${rs.length}.`, {}); return out; }
    const resHull = hull.some((r) => r.includes("r"));
    const tiles = new Map();
    st.pos.forEach(([x, y], i) => {
      const r = rs[i], name = `${r.name} (${r.w}x${r.h}) at ${x}, ${y}`;
      if (x < 0 || y < 0 || x + r.w > W || y + r.h > H) { add(`${name} is outside the hull grid (${W} wide, ${H} high).`, { rooms: [i] }); return; }
      let off = 0, res = 0;
      for (let yy = y; yy < y + r.h; yy++) for (let xx = x; xx < x + r.w; xx++) { if (!onHull(hull, xx, yy)) off++; else if (isRes(hull, xx, yy)) res++; }
      if (off) { add(`${name} sticks out of the hull.`, { rooms: [i] }); return; }
      if (resHull) {
        if (r.kind === "resource" && res !== r.w * r.h && !opts.resourceAnywhere) {
          add(`${name} is not wholly on resource space (r tiles), and resource rooms may not use normal tiles (Advanced settings).`, { rooms: [i] }); return;
        }
        if (r.kind !== "resource" && res) { add(`${name} is on resource space (r tiles): only resource rooms may go there.`, { rooms: [i] }); return; }
      }
      const hit = new Set();
      for (let yy = y; yy < y + r.h; yy++) for (let xx = x; xx < x + r.w; xx++) { const k = xx + "," + yy; if (tiles.has(k)) hit.add(tiles.get(k)); }
      [...hit].sort((a, b) => a - b).forEach((q) => add(`${name} overlaps ${rs[q].name}.`, { rooms: [i, q] }));
      for (let yy = y; yy < y + r.h; yy++) for (let xx = x; xx < x + r.w; xx++) { const k = xx + "," + yy; if (!tiles.has(k)) tiles.set(k, i); }
    });
    const liftT = new Map();
    st.lifts.forEach(([x, y0, y1], i) => {
      // (a one-tile lift is legal: in the game it links the rooms on its left and right, like a vent)
      for (let yy = y0; yy <= y1; yy++) {
        const k = x + "," + yy;
        if (!freeTile(hull, x, yy)) { add(`The lift at x=${x} (y ${span(y0, y1)}) leaves the hull or crosses resource space at y=${yy}.`, { lifts: [i] }); break; }
        if (tiles.has(k)) { add(`The lift at x=${x} (y ${span(y0, y1)}) runs through ${rs[tiles.get(k)].name} at y=${yy}.`, { lifts: [i], rooms: [tiles.get(k)] }); break; }
        if (liftT.has(k)) { add(`Two lifts overlap at ${x}, ${yy}.`, { lifts: [liftT.get(k), i] }); break; }
        liftT.set(k, i);
      }
    });
    const vset = new Map();
    st.vents.forEach(([x, y], i) => {
      const k = x + "," + y;
      if (!freeTile(hull, x, y)) add(`The vent at ${x}, ${y} is off the hull or on resource space.`, { vents: [i] });
      else if (tiles.has(k)) add(`The vent at ${x}, ${y} is on ${rs[tiles.get(k)].name}.`, { vents: [i], rooms: [tiles.get(k)] });
      else if (liftT.has(k)) add(`The vent at ${x}, ${y} is on a lift.`, { vents: [i], lifts: [liftT.get(k)] });
      else if (vset.has(k)) add(`Two vents at ${x}, ${y}.`, { vents: [vset.get(k), i] });
      else {
        // (the engine looks at the vents before this one, in the order of the list)
        const near = [...vset.entries()].find(([kk]) => { const [vx, vy] = kk.split(",").map(Number); return !opts.ventGameLinks && Math.max(Math.abs(vx - x), Math.abs(vy - y)) === 1; });
        if (near) { const [vx, vy] = near[0].split(","); add(`The vent at ${x}, ${y} touches the vent at ${vx}, ${vy} (vents may only sit side by side).`, { vents: [near[1], i] }); }
      }
      if (!vset.has(k)) vset.set(k, i);
    });
    if (!out.length && st.vents.length > opts.ventCount) {
      add(`The layout has ${st.vents.length} vents, more than the ${opts.ventCount} allowed (Advanced, Max vents); the search will keep at most ${opts.ventCount}.`, { soft: true });
    }
    return out;
  }
  // problems that stop the engine from scoring (more vents than allowed only gets a note)
  const blocking = (list) => list.filter((p) => !p.soft);
  const problemOpts = (base) => ({ resourceAnywhere: base.resource_anywhere !== false, ventGameLinks: !!base.walk_noncombat,
    ventCount: base.settings && base.settings.VENT_COUNT != null ? +base.settings.VENT_COUNT : Infinity });

  // ---- edits: each returns a new state (null when the index is wrong)
  function moveRooms(state, ids, dx, dy) {
    const s = cloneState(state);
    ids.forEach((i) => { if (s.pos[i]) { s.pos[i][0] += dx; s.pos[i][1] += dy; } });
    return s;
  }
  function placeRoom(state, i, x, y) {
    if (!state.pos[i]) return null;
    const s = cloneState(state);
    s.pos[i] = [x, y];
    return s;
  }
  // swap two rooms: each takes the other's floor row, left edges lined up (the engine's swap, js: no shoving)
  function swapRooms(state, rs, a, b) {
    if (a === b || !state.pos[a] || !state.pos[b]) return null;
    const s = cloneState(state);
    const [ax, ay] = state.pos[a], [bx, by] = state.pos[b], A = rs[a], B = rs[b];
    s.pos[a] = [bx, by + B.h - A.h];
    s.pos[b] = [ax, ay + A.h - B.h];
    return s;
  }
  function addLift(state, x, y0, y1) {
    const s = cloneState(state);
    s.lifts.push([x, Math.min(y0, y1), Math.max(y0, y1)]);
    return s;
  }
  function moveLift(state, i, dx, dy) {
    if (!state.lifts[i]) return null;
    const s = cloneState(state);
    const l = s.lifts[i];
    l[0] += dx; l[1] += dy; l[2] += dy;
    return s;
  }
  // dTop moves the top end (negative = up, longer), dBottom the bottom end (positive = down, longer); never shorter than 1 tile
  function resizeLift(state, i, dTop, dBottom) {
    if (!state.lifts[i]) return null;
    const s = cloneState(state);
    const l = s.lifts[i];
    const y0 = l[1] + dTop, y1 = l[2] + dBottom;
    if (y1 < y0) return null;
    l[1] = y0; l[2] = y1;
    return s;
  }
  function setLift(state, i, x, y0, y1) {
    if (!state.lifts[i]) return null;
    const s = cloneState(state);
    s.lifts[i] = [x, Math.min(y0, y1), Math.max(y0, y1)];
    return s;
  }
  function removeLift(state, i) {
    if (!state.lifts[i]) return null;
    const s = cloneState(state);
    s.lifts.splice(i, 1);
    return s;
  }
  function addVent(state, x, y) { const s = cloneState(state); s.vents.push([x, y]); return s; }
  function moveVent(state, i, dx, dy) {
    if (!state.vents[i]) return null;
    const s = cloneState(state);
    s.vents[i][0] += dx; s.vents[i][1] += dy;
    return s;
  }
  function removeVent(state, i) {
    if (!state.vents[i]) return null;
    const s = cloneState(state);
    s.vents.splice(i, 1);
    return s;
  }
  // a free spot for a new lift (len tiles high) or vent, nearest to (nx, ny): on a free hull tile, on no room,
  // lift or vent, and (for a vent) touching no other vent. null when there is none.
  function freeSpot(doc, what, nx, ny, len) {
    const occ = occupancy(doc), hull = doc.hull, W = width(hull), H = hull.length;
    const busy = (x, y) => !freeTile(hull, x, y) || occ.tiles.has(x + "," + y) || occ.lifts.has(x + "," + y) || occ.vents.has(x + "," + y);
    len = Math.max(2, len || 2);
    let best = null;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      if (what === "lift") {
        let ok = true;
        for (let k = 0; k < len && ok; k++) if (busy(x, y + k)) ok = false;
        if (!ok) continue;
      } else {
        if (busy(x, y)) continue;
        let near = false;
        for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) if ((dx || dy) && occ.vents.has((x + dx) + "," + (y + dy))) near = true;
        if (near) continue;
      }
      const d = Math.abs(x - nx) + Math.abs(y + (what === "lift" ? (len - 1) / 2 : 0) - ny);
      if (!best || d < best.d) best = { x, y, d };
    }
    return best ? (what === "lift" ? [best.x, best.y, best.y + len - 1] : [best.x, best.y]) : null;
  }
  // what is at a tile: {type: "room" | "lift" | "vent", i} or null (lifts and vents sit on top of rooms when illegal)
  function pieceAt(doc, x, y) {
    const k = x + "," + y, occ = occupancy(doc);
    if (occ.vents.has(k)) return { type: "vent", i: occ.vents.get(k) };
    if (occ.lifts.has(k)) return { type: "lift", i: occ.lifts.get(k) };
    // the last room drawn on top wins (overlapping rooms: the one drawn last)
    const rs = rooms(doc);
    for (let i = doc.state.pos.length - 1; i >= 0; i--) {
      const [rx, ry] = doc.state.pos[i], r = rs[i];
      if (r && x >= rx && x < rx + r.w && y >= ry && y < ry + r.h) return { type: "room", i };
    }
    return null;
  }

  // ---- undo / redo: a list of states with a label for each step; `at` is the current one
  class History {
    constructor(state, label, max) { this.max = max || 300; this.items = [{ state: cloneState(state), label: label || "Opened" }]; this.at = 0; }
    get state() { return this.items[this.at].state; }
    get canUndo() { return this.at > 0; }
    get canRedo() { return this.at < this.items.length - 1; }
    // a new step (the redo steps after the current one are dropped); the same state again is not a step
    push(state, label) {
      if (stateKey(state) === stateKey(this.state)) return false;
      this.items.splice(this.at + 1);
      this.items.push({ state: cloneState(state), label: label || "Edit" });
      while (this.items.length > this.max) this.items.shift();
      this.at = this.items.length - 1;
      return true;
    }
    undo() { if (this.canUndo) this.at--; return this.state; }
    redo() { if (this.canRedo) this.at++; return this.state; }
    go(k) { if (k >= 0 && k < this.items.length) this.at = k; return this.state; }
    toJSON() { return { items: this.items, at: this.at }; }
    static from(o, max) {
      if (!o || !Array.isArray(o.items) || !o.items.length) return null;
      const h = new History(o.items[0].state, o.items[0].label, max);
      h.items = o.items.filter((it) => it && it.state && Array.isArray(it.state.pos)).map((it) => ({ state: cloneState(it.state), label: String(it.label || "Edit") }));
      if (!h.items.length) return null;
      h.at = Math.max(0, Math.min(h.items.length - 1, +o.at || 0));
      return h;
    }
  }

  // ---- the engine's configuration (js/app.js buildConfig, for this document's hull, rooms and armor count)
  function engineConfig(doc, base, analysis) {
    return {
      hull: doc.hull.slice(), settings: Object.assign({}, base.settings, { ARMOR_COUNT: doc.armor }),
      priority_range: base.priority_range, combat_range: base.combat_range,
      place_bonus_rooms: base.place_bonus_rooms, place_bonus_2x2: base.place_bonus_2x2, fill_gaps_armor: base.fill_gaps_armor !== false,
      rooms: doc.rows.map((r) => { const c = catOf(r.cat); return { name: r.name || c.label, short: r.short || "", cat: c.id, catLabel: c.label, kind: c.kind, w: r.w, h: r.h, count: r.count, armor: c.kind === "priority" || c.kind === "combat" ? (r.armor || "") : "" }; }),
      resource_anywhere: base.resource_anywhere, walk_noncombat: base.walk_noncombat, vent_game_links: base.walk_noncombat, connect_all: base.connect_all,
      ...(base.learn_top && analysis ? { patterns: analysis.patterns, top50_priors: analysis.priors } : {}),
    };
  }
  // js/app.js setupSig for a hull and room list
  function setupSig(hull, rows) {
    const t = hull.join("/") + "|" + rows.filter((r) => (r.count || 0) > 0).map((r) => [r.cat === "command" ? "command:n" : r.cat, r.w, r.h, r.count].join(",")).join(";");
    let h = 5381;
    for (let i = 0; i < t.length; i++) h = ((h * 33) ^ t.charCodeAt(i)) >>> 0;
    return h.toString(36) + "." + t.length;
  }
  // js/app.js scoreSig (everything else that decides a score: weights, sweet spots, bonus rooms, walking rules, learning
  // from the top 100) for the optimizer's stored settings: an own tab sent with it is not scored again there
  function optimizerScoreSig(stored) {
    const b = baseSettings(stored);
    const c = {
      hull: hullRows(b.hull), settings: b.settings, priority_range: b.priority_range, combat_range: b.combat_range,
      place_bonus_rooms: b.place_bonus_rooms, place_bonus_2x2: b.place_bonus_2x2, fill_gaps_armor: b.fill_gaps_armor !== false,
      rooms: (b.rooms || []).map((r) => { const k = catOf(r.cat); return { cat: k.id, w: r.w, h: r.h, count: r.count, armor: k.kind === "priority" || k.kind === "combat" ? (r.armor || "") : "" }; })
        .filter((r) => r.count > 0).map((r) => [r.cat, r.w, r.h, r.count, r.armor]),
      resource_anywhere: b.resource_anywhere, walk_noncombat: b.walk_noncombat, vent_game_links: b.walk_noncombat, connect_all: b.connect_all,
      deck_starts: b.deck_starts ? "always" : false, learn: !!b.learn_top,
    };
    const t = JSON.stringify(c);
    let h = 5381;
    for (let i = 0; i < t.length; i++) h = ((h * 33) ^ t.charCodeAt(i)) >>> 0;
    return h.toString(36) + "." + t.length;
  }
  const hullRows = (text) => String(text || "").split("\n").map((r) => r.trim()).filter(Boolean);

  // ---- documents from the places a layout comes from
  // a found or own layout of the optimizer (layout JSON with state): with the optimizer's hull and room list when it
  // belongs to them (same setupSig), else hull and rooms as the layout itself has them
  function fromOptimizerLayout(l, sig, opt) {
    if (!l || !l.state || !Array.isArray(l.state.pos)) return null;
    if (opt && sig && sig === setupSig(hullRows(opt.hull), opt.rooms || [])) {
      return { hull: hullRows(opt.hull), rows: clone(opt.rooms), state: cloneState(l.state), armor: +((opt.settings || {}).ARMOR_COUNT ?? DEFAULTS.settings.ARMOR_COUNT) };
    }
    // the hull from the drawn grid ("#" = outside) and the resource tiles; the room list from the rooms (engine order)
    const res = new Set((l.resource_tiles || []).map(([x, y]) => x + "," + y));
    const hull = l.grid.map((row, y) => [...row].map((c, x) => (c === "#" ? "." : res.has(x + "," + y) ? "r" : "x")).join(""));
    const rows = [];
    l.rooms.forEach((r) => {
      const label = r.label || String(r.name).replace(/\s*#\d+$/, "");
      const cat = r.cat && CAT[r.cat] ? r.cat : r.priority ? "reactor" : r.combat ? "combat" : r.resource ? "resource" : "noncombat";
      const last = rows[rows.length - 1];
      if (last && last.name === label && last.cat === cat && last.w === r.w && last.h === r.h) last.count++;
      else rows.push({ name: label, cat, w: r.w, h: r.h, count: 1, armor: "", short: r.short || "" });
    });
    const armor = l.stats && l.stats.armor_wanted != null ? l.stats.armor_wanted : l.armor.length;
    return { hull, rows, state: cloneState(l.state), armor };
  }
  // a top-100 layout (Top100.parse) on its hull rows: the room list is the layout's own rooms (one row per name and size)
  function fromTop(p, hull) {
    const rows = [], byKey = new Map();
    const parsed = { rooms: [], bonus: [], lifts: p.lifts.map((l) => l.slice()), vents: p.vents.map((v) => v.slice()), armor: p.armor.map((a) => a.slice()), skipped: [] };
    p.rooms.forEach(([x, y, w, h, cat, short, name], i) => {
      const nm = String(name || catOf(cat).label).trim().slice(0, 40);
      // one row per room design and size, as the Top 100 page's Copy to optimizer link groups them (same room order)
      const c = CAT[cat] ? cat : "combat", k = [nm, c, w, h].join("|");
      if (byKey.has(k)) byKey.get(k).count++;
      else { const row = { name: nm, cat: c, w, h, count: 1, armor: "", short: short || "" }; byKey.set(k, row); rows.push(row); }
      parsed.rooms.push({ name: nm, label: nm, n: null, catLabel: catOf(cat).label, cat: "", w, h, x, y, line: i + 1 });
    });
    const mt = LayoutIO.match(parsed, rows, (c) => catOf(c).kind, (c) => catOf(c).label);
    if (!mt.ok) return null;
    return { hull: hull.slice(), rows, state: mt.state, armor: p.armor.length };
  }
  // pasted text / JSON (LayoutIO.parse result) with a room list: the optimizer's list when it matches, else one made
  // from the layout (LayoutIO.roomListFrom). Returns {doc} or {error}.
  function fromParsed(parsed, hull, optRows, armorDefault, catFromLabel, catForName) {
    const kindOf = (c) => catOf(c).kind, labelOf = (c) => catOf(c).label;
    let rows = optRows ? clone(optRows) : null, note = "";
    let mt = rows ? LayoutIO.match(parsed, rows, kindOf, labelOf) : { ok: false };
    if (!mt.ok) {
      const fix = LayoutIO.roomListFrom(parsed, optRows || [], catFromLabel, catForName);
      if (fix.missingSize.length) return { error: `No size given for ${fix.missingSize.slice(0, 4).join(", ")}: add "(WxH)" to those lines, e.g. "Bedroom (3x2) -> 4, 7".` };
      rows = fix.rows;
      mt = LayoutIO.match(parsed, rows, kindOf, labelOf);
      if (!mt.ok) return { error: mt.problems[0] || "The rooms could not be read." };
      note = optRows ? "Room list made from the pasted layout (it does not match the optimizer's room list)." : "Room list made from the pasted layout.";
      if (fix.guessed.length) note += ` Type not known for ${fix.guessed.slice(0, 4).join(", ")} (set as Other combat).`;
    }
    return { doc: { hull: hull.slice(), rows, state: mt.state, armor: parsed.armor.length || armorDefault }, note };
  }
  // hulls a layout's tiles all lie on (ships: [{rows, ...}]), the fullest first
  function hullsThatFit(state, rs, ships) {
    const tiles = [];
    state.pos.forEach(([x, y], i) => { const r = rs[i]; for (let yy = y; yy < y + r.h; yy++) for (let xx = x; xx < x + r.w; xx++) tiles.push([xx, yy]); });
    state.lifts.forEach(([x, a, b]) => { for (let y = a; y <= b; y++) tiles.push([x, y]); });
    state.vents.forEach((t) => tiles.push(t));
    const out = [];
    ships.forEach((s) => {
      if (!s.rows || !s.rows.length) return;
      if (tiles.every(([x, y]) => onHull(s.rows, x, y))) out.push({ s, fill: tiles.length / Math.max(1, s.tiles || s.rows.join("").replace(/\./g, "").length) });
    });
    return out.sort((a, b) => b.fill - a.fill);
  }
  // the layout as the text Copy coordinates gives (rooms, lifts, vents; armor and bonus rooms from the engine's last
  // score when it is for this very layout)
  function coordsText(doc, scored) {
    const rs = rooms(doc);
    const l = {
      rooms: rs.map((r, i) => ({ name: r.name, catLabel: r.catLabel, w: r.w, h: r.h, x: doc.state.pos[i][0], y: doc.state.pos[i][1] })),
      bonus: scored ? scored.bonus : [], lifts: doc.state.lifts, vents: doc.state.vents, armor: scored ? scored.armor : [],
    };
    return LayoutIO.coordsText(l);
  }
  // short label drawn on a room (js/app.js roomShort)
  function roomShort(r) {
    if (r.short) return r.w === 1 ? r.short[0] : r.short.slice(0, r.w >= 3 ? 4 : 3);
    const words = String(r.label || r.name).split(/[\s/_-]+/).filter(Boolean);
    if (!words.length) return "?";
    const t = words.length > 1 ? words.slice(0, 3).map((w) => w[0].toUpperCase()).join("") : words[0].slice(0, 2);
    return r.w === 1 ? t[0] : t;
  }
  // a document as a compact object for a share link (the hull by ship id when it is a known ship)
  function packDoc(doc, shipId) {
    return { v: 1, ...(shipId != null ? { s: shipId } : { h: doc.hull }), r: doc.rows.map((r) => [r.name, r.cat, r.w, r.h, r.count, r.armor || "", r.short || ""]),
      p: doc.state.pos, l: doc.state.lifts, e: doc.state.vents, a: doc.armor, n: doc.name || "" };
  }
  function unpackDoc(o, hullById) {
    if (!o || o.v !== 1 || !Array.isArray(o.r) || !Array.isArray(o.p)) return null;
    const hull = o.h || (o.s != null && hullById ? hullById(o.s) : null);
    if (!Array.isArray(hull) || !hull.length || hull.length > 400) return null;
    const W = typeof hull[0] === "string" ? hull[0].length : 0;
    if (!W || W > 400 || !hull.every((r) => typeof r === "string" && r.length === W)) return null;
    const int = (v, lo, hi) => Number.isInteger(+v) && +v >= lo && +v <= hi;
    if (!o.r.length || o.r.length > 120 || !o.r.every((r) => Array.isArray(r) && String(r[0]).length <= 80 && int(r[2], 1, 20) && int(r[3], 1, 20) && int(r[4], 1, 99))) return null;
    if (o.p.length > 2000 || (o.l || []).length > 60 || (o.e || []).length > 200) return null;
    const rows = o.r.map(([name, cat, w, h, count, armor, short]) => ({ name: String(name), cat: CAT[cat] ? cat : "combat", w: +w, h: +h, count: +count, armor: armor || "", short: short || "" }));
    const num = (a, n) => Array.isArray(a) && a.length >= n && a.slice(0, n).every((v) => Number.isInteger(+v));
    const inHull = (p) => int(p[0], 0, W - 1) && int(p[1], 0, hull.length - 1);
    if (!o.p.every((p) => num(p, 2) && inHull(p)) || !(o.l || []).every((l) => num(l, 3)) || !(o.e || []).every((v) => num(v, 2))) return null;
    const doc = { hull: hull.slice(), rows, state: cloneState({ pos: o.p, lifts: o.l || [], vents: o.e || [] }), armor: +o.a || 0, name: String(o.n || "") };
    if (rooms(doc).length !== doc.state.pos.length) return null;
    return doc;
  }

  // ================================================================ room list edits (add, remove, change a room)
  // Each returns a new state that carries the new room list (state.rows), so one undo step takes back both, or
  // {error}. The rooms keep their places; a new room goes on the nearest free spot (or the one asked for).
  const specOf = (r) => ({ name: String(r.name || catOf(r.cat).label), cat: r.cat, w: r.w, h: r.h, armor: r.armor || "", short: r.short || "" });
  const specKey = (r) => [String(r.name || "").trim().toLowerCase(), r.cat, r.w, r.h].join("|");
  // every room as {row, spec, pos}: rows in list order, each row's rooms in order (row null = a new room)
  function records(doc) {
    const rs = rooms(doc), out = doc.rows.map(() => []);
    rs.forEach((r, i) => { out[r.row][r.j] = { row: r.row, spec: specOf(doc.rows[r.row]), pos: doc.state.pos[i].slice(), i }; });
    return [].concat(...out);
  }
  // a room list and positions (engine order) from records; rec.ni = its new room index
  function rebuild(doc, recs) {
    const rows = doc.rows.map((r) => Object.assign({}, r, { count: 0 }));
    const per = rows.map(() => []);
    recs.forEach((rec) => {
      let ri = rec.row;
      if (ri == null) {
        const k = specKey(rec.spec);
        ri = rows.findIndex((r, q) => specKey(r) === k && (per[q].length || !(doc.rows[q].count > 0)));
        if (ri < 0) { rows.push(Object.assign({}, rec.spec, { count: 0 })); per.push([]); ri = rows.length - 1; }
      }
      per[ri].push(rec);
      rows[ri].count++;
    });
    // rows emptied by this edit go; rows that had no rooms before stay as they were (count 0)
    const keep = rows.map((r, q) => r.count > 0 || (q < doc.rows.length && !(doc.rows[q].count > 0)));
    const newRows = [], newPer = [];
    rows.forEach((r, q) => { if (keep[q]) { newRows.push(r); newPer.push(per[q]); } });
    const rs = rooms({ rows: newRows });
    const pos = rs.map((r, i) => { const rec = newPer[r.row][r.j]; rec.ni = i; return rec.pos.slice(); });
    return { rows: newRows, pos };
  }
  const withRooms = (state, built) => Object.assign(plainState(state), { pos: built.pos, rows: cloneRows(built.rows) });
  const rectTiles = (x, y, w, h) => { const t = []; for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) t.push([xx, yy]); return t; };
  // can a w x h room of this kind stand at x, y, given occupancy occ (of the other pieces)?
  function fits(doc, occ, x, y, w, h, kind, opts) {
    opts = opts || {};
    const hull = doc.hull, resHull = hull.some((r) => r.includes("r"));
    let res = 0;
    for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) {
      if (!onHull(hull, xx, yy)) return false;
      const k = xx + "," + yy;
      if (occ.tiles.has(k) || occ.lifts.has(k) || occ.vents.has(k)) return false;
      if (isRes(hull, xx, yy)) res++;
    }
    if (!resHull) return true;
    if (kind === "resource") return res === w * h || opts.resourceAnywhere !== false;
    return res === 0;
  }
  function occupancyWithout(doc, skip, rs) {
    rs = rs || rooms(doc);
    const occ = occupancy(doc, rs);
    if (skip && skip.size) {
      occ.tiles.forEach((i, k) => { if (skip.has(i)) occ.tiles.delete(k); });
      // a tile two rooms share (an illegal layout) still belongs to the one that stays
      doc.state.pos.forEach(([x, y], i) => { if (skip.has(i) || !rs[i]) return; rectTiles(x, y, rs[i].w, rs[i].h).forEach(([a, b]) => { if (!occ.tiles.has(a + "," + b)) occ.tiles.set(a + "," + b, i); }); });
    }
    return occ;
  }
  // the floor rows of the rooms (a room's bottom row): a new room is best put on a deck beside another room
  function floorRows(doc, rs) { const s = new Set(); doc.state.pos.forEach(([, y], i) => { if (rs[i]) s.add(y + rs[i].h - 1); }); return s; }
  // nearest free spot for a w x h room of this kind to (nx, ny): [x, y] or null
  function freeRoomSpot(doc, w, h, kind, nx, ny, opts) {
    const rs = rooms(doc), occ = occupancyWithout(doc, (opts && opts.skip) || null, rs), floors = floorRows(doc, rs);
    const W = width(doc.hull), H = doc.hull.length, resHull = doc.hull.some((r) => r.includes("r"));
    if (nx == null) { nx = W / 2; ny = H / 2; }
    let best = null;
    for (let y = 0; y + h <= H; y++) for (let x = 0; x + w <= W; x++) {
      if (!fits(doc, occ, x, y, w, h, kind, opts)) continue;
      let d = Math.abs(x + w / 2 - nx) + Math.abs(y + h / 2 - ny);
      if (floors.has(y + h - 1)) d -= 2;                     // on a deck floor
      if (occ.tiles.has((x - 1) + "," + (y + h - 1)) || occ.tiles.has((x + w) + "," + (y + h - 1))) d -= 1;   // beside a room
      if (resHull && kind === "resource") { let r = 0; rectTiles(x, y, w, h).forEach(([a, b]) => { r += isRes(doc.hull, a, b); }); if (r < w * h) d += 30; }
      if (!best || d < best.d) best = { x, y, d };
    }
    return best ? [best.x, best.y] : null;
  }
  // spec: {name, cat, w, h, short?}; opts.at = [x, y] wanted (used when free), opts.near = [x, y]
  function addRoom(doc, spec, opts) {
    opts = opts || {};
    const sp = specOf(spec), kind = catOf(sp.cat).kind;
    if (!(sp.w >= 1 && sp.h >= 1 && sp.w <= 20 && sp.h <= 20)) return { error: "A room needs a size from 1x1 to 20x20." };
    let at = null;
    if (opts.at) { const occ = occupancy(doc); if (fits(doc, occ, opts.at[0], opts.at[1], sp.w, sp.h, kind, opts)) at = opts.at.slice(); }
    if (!at) { const n = opts.near || [null, null]; at = freeRoomSpot(doc, sp.w, sp.h, kind, n[0], n[1], opts); }
    if (!at) return { error: `No free spot for a ${sp.w}x${sp.h} room on this hull.` };
    const recs = records(doc), rec = { row: null, spec: sp, pos: at };
    recs.push(rec);
    const b = rebuild(doc, recs);
    return { state: withRooms(doc.state, b), i: rec.ni, at };
  }
  function removeRoom(doc, i) {
    if (!doc.state.pos[i]) return { error: "No such room." };
    const b = rebuild(doc, records(doc).filter((r) => r.i !== i));
    return { state: withRooms(doc.state, b) };
  }
  // room i becomes another room: same floor row and left edge when it fits there, else the nearest free spot
  function changeRoom(doc, i, spec, opts) {
    if (!doc.state.pos[i]) return { error: "No such room." };
    const rs = rooms(doc), old = rs[i], [x, y] = doc.state.pos[i], sp = specOf(spec), kind = catOf(sp.cat).kind;
    const occ = occupancyWithout(doc, new Set([i]), rs);
    let at = null;
    for (const c of [[x, y + old.h - sp.h], [x + old.w - sp.w, y + old.h - sp.h], [x, y]]) if (!at && fits(doc, occ, c[0], c[1], sp.w, sp.h, kind, opts)) at = c;
    if (!at) at = freeRoomSpot(doc, sp.w, sp.h, kind, x + old.w / 2, y + old.h / 2, Object.assign({}, opts, { skip: new Set([i]) }));
    if (!at) return { error: `No free spot for a ${sp.w}x${sp.h} room on this hull.` };
    const recs = records(doc).map((r) => (r.i === i ? { row: null, spec: sp, pos: at } : r));
    const rec = recs.find((r) => r.row === null);
    const b = rebuild(doc, recs);
    return { state: withRooms(doc.state, b), i: rec.ni, at, moved: at[0] !== x || at[1] !== y + old.h - sp.h };
  }

  // ================================================================ shove: rooms in the way move along their deck
  // doc.state has the rooms `fixed` (just dragged or swapped) at their new places. Every other room they overlap is
  // pushed sideways along its deck out of the way, and the rooms it then runs into move on by as much as they are in
  // the way, as a player shoves a row of rooms into the spare tiles of the deck (the engine's _push_chain). Lifts,
  // vents, the fixed rooms and the hull edge stop it. Tries each room to the side it is mostly on, then all left,
  // then all right; the result must be legal (or no worse than `opts.baseline` problems, none on the moved rooms).
  // Returns {state, moved: [[i, dx]], tiles} (the fewest tiles moved) or null.
  function shove(doc, fixed, opts) {
    opts = opts || {};
    const rs = rooms(doc), st = doc.state, fixedSet = new Set(fixed);
    const blocked = new Set(), fixedT = new Set();
    st.lifts.forEach(([x, a, b]) => { for (let y = a; y <= b; y++) blocked.add(x + "," + y); });
    st.vents.forEach(([x, y]) => blocked.add(x + "," + y));
    fixed.forEach((f) => { const [x, y] = st.pos[f]; rectTiles(x, y, rs[f].w, rs[f].h).forEach(([a, b]) => fixedT.add(a + "," + b)); });
    const hit = [];      // [q, side it is mostly on (-1 left / +1 right), tiles to clear it to the left, to the right]
    st.pos.forEach(([qx, qy], q) => {
      if (fixedSet.has(q)) return;
      const r = rs[q];
      let h = null;
      fixed.forEach((f) => {
        const [fx, fy] = st.pos[f], F = rs[f];
        if (!(qx < fx + F.w && qx + r.w > fx && qy < fy + F.h && qy + r.h > fy)) return;
        if (!h) { h = [q, qx + r.w / 2 < fx + F.w / 2 ? -1 : 1, 0, 0]; hit.push(h); }
        h[2] = Math.max(h[2], qx + r.w - fx); h[3] = Math.max(h[3], fx + F.w - qx);
      });
    });
    if (!hit.length) return null;
    const pOpts = opts.problemOpts || {};
    const resHull = doc.hull.some((r) => r.includes("r"));
    const okRect = (q, x, y) => {
      const r = rs[q];
      for (let yy = y; yy < y + r.h; yy++) for (let xx = x; xx < x + r.w; xx++) {
        if (!onHull(doc.hull, xx, yy)) return false;
        const k = xx + "," + yy;
        if (blocked.has(k) || fixedT.has(k)) return false;
        if (resHull && r.kind !== "resource" && isRes(doc.hull, xx, yy)) return false;
      }
      return true;
    };
    const owner = new Map();
    st.pos.forEach(([x, y], q) => { if (!fixedSet.has(q)) rectTiles(x, y, rs[q].w, rs[q].h).forEach(([a, b]) => { if (!owner.has(a + "," + b)) owner.set(a + "," + b, q); }); });
    function push(pos, movers, d) {
      const out = pos.map((p) => p.slice()), need = new Map(movers), done = new Map();
      let guard = 0;
      while (need.size) {
        if (++guard > 8 * rs.length + 50) return null;
        let r = null;
        need.forEach((k, q) => { if (r === null || (d > 0 ? st.pos[q][0] < st.pos[r][0] : st.pos[q][0] > st.pos[r][0])) r = q; });
        const k = Math.max(need.get(r), done.get(r) || 0);
        need.delete(r);
        if ((done.get(r) || 0) >= k && done.has(r)) continue;
        done.set(r, k);
        const [x, y] = st.pos[r], w = rs[r].w, h = rs[r].h, nx = x + d * k;
        if (!okRect(r, nx, y)) return null;
        out[r] = [nx, y];
        for (let yy = y; yy < y + h; yy++) for (let xx = nx; xx < nx + w; xx++) {
          const q = owner.get(xx + "," + yy);
          if (q == null || q === r) continue;
          const qx = st.pos[q][0], qw = rs[q].w;
          const more = d > 0 ? nx + w - qx : qx + qw - nx;
          if (more > (done.get(q) || 0) && more > (need.get(q) || 0)) need.set(q, more);
        }
      }
      return out;
    }
    const tries = [];
    const split = [new Map(), new Map()];
    hit.forEach(([q, side, l, r]) => { if (side < 0) split[0].set(q, l); else split[1].set(q, r); });
    tries.push(split);
    tries.push([new Map(hit.map((h) => [h[0], h[2]])), new Map()]);
    tries.push([new Map(), new Map(hit.map((h) => [h[0], h[3]]))]);
    let best = null;
    const touched = new Set(fixed);
    tries.forEach(([L, R]) => {
      let pos = st.pos.map((p) => p.slice());
      if (L.size) pos = push(pos, L, -1);
      if (pos && R.size) {
        // the right-hand shove starts from the rooms as the left-hand one left them
        const st2 = pos;
        const out = push(st.pos, R, 1);
        if (!out) pos = null;
        else pos = st2.map((p, q) => (out[q][0] !== st.pos[q][0] ? out[q] : p));
      }
      if (!pos) return;
      const moved = [];
      pos.forEach((p, q) => { if (p[0] !== st.pos[q][0]) moved.push([q, p[0] - st.pos[q][0], 0]); });
      const state = Object.assign(cloneState(st), { pos });
      const probs = blocking(problems(Object.assign({}, doc, { state }), pOpts));
      const mine = new Set([...touched, ...moved.map((m) => m[0])]);
      if (probs.length > (opts.baseline || 0) || probs.some((p) => p.rooms.some((i) => mine.has(i)))) return;
      const tiles = moved.reduce((a, m) => a + Math.abs(m[1]), 0);
      if (!best || tiles < best.tiles) best = { state, moved, tiles };
    });
    if (!best && opts.vertical !== false) return shoveDecks(doc, fixed, hit.map((h) => h[0]), opts);
    return best;
  }
  // When no sideways shove works: each room in the way (the biggest first) goes to the nearest free spot on another
  // deck (a row some other room stands on), the deck just above or below first, then the nearest column. The rooms
  // already moved and the fixed ones stay where they are. The result must pass the same legality test as a shove.
  // Returns {state, moved: [[i, dx, dy]], tiles, vertical: true} or null.
  function shoveDecks(doc, fixed, hitIds, opts) {
    const rs = rooms(doc), st = doc.state, pOpts = opts.problemOpts || {};
    const skip = new Set(hitIds), occ = occupancyWithout(doc, skip, rs);
    const floors = new Set();
    st.pos.forEach(([, y], i) => { if (!skip.has(i)) floors.add(y + rs[i].h - 1); });
    const pos = st.pos.map((p) => p.slice()), moved = [];
    const order = hitIds.slice().sort((a, b) => rs[b].w * rs[b].h - rs[a].w * rs[a].h || a - b);
    for (const q of order) {
      const r = rs[q], [qx, qy] = st.pos[q], qf = qy + r.h - 1;
      let best = null;
      floors.forEach((f) => {
        const y = f - r.h + 1;
        if (f === qf || y < 0) return;
        const deck = [...floors].filter((g) => (g - qf) * (f - qf) > 0 && Math.abs(g - qf) <= Math.abs(f - qf)).length;   // 1 = the next deck
        for (let x = 0; x + r.w <= width(doc.hull); x++) {
          if (!fits(doc, occ, x, y, r.w, r.h, r.kind, pOpts)) continue;
          const d = deck * 1000 + Math.abs(x - qx);
          if (!best || d < best.d) best = { x, y, d };
        }
      });
      if (!best) return null;
      pos[q] = [best.x, best.y];
      rectTiles(best.x, best.y, r.w, r.h).forEach(([a, b]) => occ.tiles.set(a + "," + b, q));
      moved.push([q, best.x - qx, best.y - qy]);
    }
    const state = Object.assign(cloneState(st), { pos });
    const probs = blocking(problems(Object.assign({}, doc, { state }), pOpts));
    const mine = new Set([...fixed, ...hitIds]);
    if (probs.length > (opts.baseline || 0) || probs.some((p) => p.rooms.some((i) => mine.has(i)))) return null;
    return { state, moved, tiles: moved.reduce((a, m) => a + Math.abs(m[1]) + Math.abs(m[2]), 0), vertical: true };
  }

  // ================================================================ what if: every legal spot for one room
  // [[x, y]] where room i alone could stand (legal: on the hull, on no other room, lift or vent), nearest first,
  // at most max; the room's own spot is left out
  function legalMoves(doc, i, opts) {
    opts = opts || {};
    const rs = rooms(doc), r = rs[i];
    if (!r) return [];
    const occ = occupancyWithout(doc, new Set([i]), rs), [x0, y0] = doc.state.pos[i];
    const W = width(doc.hull), H = doc.hull.length, out = [];
    for (let y = 0; y + r.h <= H; y++) for (let x = 0; x + r.w <= W; x++) {
      if (x === x0 && y === y0) continue;
      if (fits(doc, occ, x, y, r.w, r.h, r.kind, opts)) out.push([x, y]);
    }
    out.sort((a, b) => Math.abs(a[0] - x0) + Math.abs(a[1] - y0) - Math.abs(b[0] - x0) - Math.abs(b[1] - y0) || a[1] - b[1] || a[0] - b[0]);
    return opts.max ? out.slice(0, opts.max) : out;
  }
  // heat colour of a score change: green up, red down, grey about the same (scale = the biggest change shown)
  function heatColor(delta, scale) {
    if (delta == null) return "#55607a";
    const t = Math.max(-1, Math.min(1, delta / Math.max(1e-9, scale)));
    if (Math.abs(delta) < 0.05) return "#8a93a8";
    const a = Math.pow(Math.abs(t), 0.6);
    const mix = (c0, c1) => "#" + c0.map((v, k) => Math.round(v + (c1[k] - v) * a).toString(16).padStart(2, "0")).join("");
    return t > 0 ? mix([120, 140, 120], [60, 220, 110]) : mix([150, 120, 120], [245, 80, 80]);
  }

  // ================================================================ copy a deck, paste it on another of the same width
  // A deck = the hull rows y0..y1. Its rooms are the ones wholly inside those rows; lifts stay (they run through
  // several decks), vents in the rows come along. The width is the hull's: from its first to its last tile on those rows.
  function bandSpan(hull, y0, y1) {
    let a = Infinity, b = -1;
    for (let y = y0; y <= y1; y++) { const row = hull[y] || ""; for (let x = 0; x < row.length; x++) if (row[x] !== ".") { a = Math.min(a, x); b = Math.max(b, x); } }
    return b < 0 ? null : { left: a, right: b, width: b - a + 1 };
  }
  // the rows a set of rooms spans
  function roomsBand(doc, ids) {
    const rs = rooms(doc);
    let a = Infinity, b = -Infinity;
    ids.forEach((i) => { const [, y] = doc.state.pos[i]; a = Math.min(a, y); b = Math.max(b, y + rs[i].h - 1); });
    return a <= b ? [Math.max(0, a), Math.min(doc.hull.length - 1, b)] : null;
  }
  function copyDeck(doc, y0, y1) {
    const sp = bandSpan(doc.hull, y0, y1);
    if (!sp) return null;
    const rs = rooms(doc), out = { from: [y0, y1], h: y1 - y0 + 1, width: sp.width, left: sp.left, rooms: [], vents: [] };
    doc.state.pos.forEach(([x, y], i) => { if (y >= y0 && y + rs[i].h - 1 <= y1) out.rooms.push({ spec: specOf(doc.rows[rs[i].row]), dx: x - sp.left, dy: y - y0, name: rs[i].name }); });
    doc.state.vents.forEach(([x, y]) => { if (y >= y0 && y <= y1) out.vents.push([x - sp.left, y - y0]); });
    return out;
  }
  // top rows where the clip can go: the same height and hull width (first to last hull tile on those rows), not
  // overlapping its own rows, and every copied room on hull tiles there
  const clipFits = (doc, clip, sp, y) => clip.rooms.every((c) => rectTiles(sp.left + c.dx, y + c.dy, c.spec.w, c.spec.h).every(([a, b]) => onHull(doc.hull, a, b))) &&
    clip.vents.every(([dx, dy]) => onHull(doc.hull, sp.left + dx, y + dy));
  function deckTargets(doc, clip) {
    const out = [];
    for (let y = 0; y + clip.h <= doc.hull.length; y++) {
      if (y <= clip.from[1] && y + clip.h - 1 >= clip.from[0]) continue;
      const sp = bandSpan(doc.hull, y, y + clip.h - 1);
      if (sp && sp.width === clip.width && clipFits(doc, clip, sp, y)) out.push(y);
    }
    return out;
  }
  // the rooms and vents wholly in the target rows give way to copies of the clip's (added to the room list)
  function pasteDeck(doc, clip, ty) {
    const sp = bandSpan(doc.hull, ty, ty + clip.h - 1);
    if (!sp || sp.width !== clip.width) return { error: "That deck is not as wide as the copied one." };
    if (!clipFits(doc, clip, sp, ty)) return { error: "The copied rooms would stick out of the hull on that deck." };
    const rs = rooms(doc), y1 = ty + clip.h - 1;
    const inBand = (i) => doc.state.pos[i][1] >= ty && doc.state.pos[i][1] + rs[i].h - 1 <= y1;
    const recs = records(doc), kept = recs.filter((r) => !inBand(r.i));
    const removed = recs.length - kept.length;
    const mine = clip.rooms.map((c) => ({ row: null, spec: c.spec, pos: [sp.left + c.dx, ty + c.dy] }));
    kept.push(...mine);
    const b = rebuild(doc, kept);
    const st = withRooms(doc.state, b);
    st.vents = doc.state.vents.filter(([, y]) => y < ty || y > y1).map((v) => v.slice()).concat(clip.vents.map(([dx, dy]) => [sp.left + dx, ty + dy]));
    return { state: st, removed, added: clip.rooms.length, pasted: mine.map((m) => m.ni) };
  }
  // What a paste would leave, before it is done: {state, bad: [clip room indices that end up in a problem (on a room
  // reaching into the deck, a lift, a vent or resource space)], probs, shove: a shove of the rooms in the way (or
  // null), skip: {state, skipped: [clip room indices]} (the paste without the rooms that do not fit)} or {error}.
  function pastePlan(doc, clip, ty, opts) {
    opts = opts || {};
    const pOpts = opts.problemOpts || {};
    const r = pasteDeck(doc, clip, ty);
    if (r.error) return r;
    const d2 = Object.assign({}, doc, { rows: r.state.rows, state: r.state });
    const probs = blocking(problems(d2, pOpts));
    const of = new Map(r.pasted.map((ni, k) => [ni, k]));
    const bad = new Set();
    probs.forEach((p) => p.rooms.forEach((i) => { if (of.has(i)) bad.add(of.get(i)); }));
    const out = { state: r.state, removed: r.removed, added: r.added, pasted: r.pasted, bad: [...bad].sort((a, b) => a - b), probs, shove: null, skip: null };
    if (!bad.size) return out;
    // the problems that are not about the pasted rooms were there before (a shove may not add any)
    const others = probs.filter((p) => !p.rooms.some((i) => of.has(i))).length;
    out.shove = shove(d2, r.pasted, { problemOpts: pOpts, baseline: others });
    // skip: leave out every pasted room in a problem; dropping one can clear another's overlap, so retry those
    let left = clip.rooms.map((c, k) => k).filter((k) => !bad.has(k)), res = null;
    for (const k of out.bad) {
      const tryIt = left.concat([k]).sort((a, b) => a - b);
      const t = pasteDeck(doc, Object.assign({}, clip, { rooms: tryIt.map((j) => clip.rooms[j]) }), ty);
      const dd = Object.assign({}, doc, { rows: t.state.rows, state: t.state });
      if (!blocking(problems(dd, pOpts)).some((p) => p.rooms.some((i) => t.pasted.includes(i)))) left = tryIt;
    }
    res = pasteDeck(doc, Object.assign({}, clip, { rooms: left.map((j) => clip.rooms[j]) }), ty);
    out.skip = { state: res.state, skipped: clip.rooms.map((c, k) => k).filter((k) => !left.includes(k)), added: left.length, removed: res.removed };
    return out;
  }

  // ================================================================ lifts: where an end is useful
  // The engine's search cuts a lift end that is not beside a room's floor tile (ship_layout_finder.trim_lifts, with
  // crew walking through every room). For a lift x, y0..y1 on `state`: {decks: the floor rows it reaches (a room's
  // bottom row beside the lift), topOk / bottomOk (that end is beside a floor tile), snapTo(y): the nearest row within
  // `reach` tiles where an end would be beside a floor tile, on a free hull tile (else y itself)}
  function liftInfo(doc, state, x, y0, y1) {
    const rs = rooms(doc), floor = new Set(), inRoom = new Set();
    state.pos.forEach(([px, py], i) => { if (rs[i]) for (let k = 0; k < rs[i].w; k++) { floor.add((px + k) + "," + (py + rs[i].h - 1)); for (let j = 0; j < rs[i].h; j++) inRoom.add((px + k) + "," + (py + j)); } });
    const beside = (y) => floor.has((x - 1) + "," + y) || floor.has((x + 1) + "," + y);
    const target = (y) => beside(y) && freeTile(doc.hull, x, y) && !inRoom.has(x + "," + y);     // a row an end may snap to
    const decks = [];
    for (let y = y0; y <= y1; y++) if (beside(y)) decks.push(y);
    const snapTo = (y, reach) => {
      if (target(y)) return y;
      for (let d = 1; d <= (reach == null ? 1 : reach); d++) { if (target(y - d)) return y - d; if (target(y + d)) return y + d; }
      return y;
    };
    return { decks, topOk: beside(y0), bottomOk: beside(y1), beside, snapTo };
  }

  // ================================================================ armor preview: where the engine would put armor
  // A JS port of the engine's armor_pick (lazy greedy by marginal gain, ties to the top-left tile): candidate tiles are
  // free hull tiles (not resource space, no room, lift or vent) touching a combat or priority room by a side, not
  // beside a non-combat room unless ARMOR_BESIDE_NONCOMBAT; a tile's gain is the sum over the rooms it touches of that
  // room's next-tile gain (big below its sweet spot, normal inside it, a small loss above it; a room's first tile is
  // worth W_UNARMORED more). It does not know the walking corridors the engine keeps free, nor the learned top-100
  // sweet spots, so it is a preview: the engine's own armor replaces it when the score arrives.
  // Returns {tiles: [[x, y]], per: armor tiles per room, short: rooms below their sweet spot, candidates}.
  const parseRange = (v, dflt) => {
    if (Array.isArray(v) && v.length === 2) return [+v[0], +v[1]];
    const m = /^\s*(\d+)\s*(?:-|to)\s*(\d+)\s*$/.exec(String(v || ""));
    return m ? [+m[1], +m[2]] : dflt;
  };
  function armorPreview(doc, base, state, count) {
    state = state || doc.state;
    const d = Object.assign({}, doc, { state }), rs = rooms(d), S = (base && base.settings) || DEFAULTS.settings;
    const occ = occupancy(d, rs), n = count == null ? doc.armor : count;
    const nc = new Set(), touch = new Map();
    const ring = (x, y, w, h) => { const t = []; for (let k = 0; k < w; k++) t.push([x + k, y - 1], [x + k, y + h]); for (let k = 0; k < h; k++) t.push([x - 1, y + k], [x + w, y + k]); return t; };
    const free = (x, y) => freeTile(doc.hull, x, y) && !occ.tiles.has(x + "," + y) && !occ.lifts.has(x + "," + y) && !occ.vents.has(x + "," + y);
    if (!+S.ARMOR_BESIDE_NONCOMBAT) state.pos.forEach(([x, y], i) => { if (rs[i] && (rs[i].kind === "noncombat" || rs[i].kind === "resource")) ring(x, y, rs[i].w, rs[i].h).forEach(([a, b]) => nc.add(a + "," + b)); });
    const gains = rs.map((r) => {
      if (r.kind !== "priority" && r.kind !== "combat") return null;
      const pri = r.kind === "priority", row = doc.rows[r.row] || {};
      const rg = parseRange(row.armor, pri ? (base && base.priority_range) || [3, 6] : (base && base.combat_range) || [2, 6]);
      const wgt = (pri ? +S.PRIORITY_WEIGHT : 1) * +S.W_ARMOR, under = +S.W_ARMOR_UNDER * (pri ? +S.PRIORITY_UNDER_MULT : 1);
      const first = +S.W_UNARMORED + (pri ? +S.W_PRIORITY_UNARMORED : 0);
      return { rg, col: Array.from({ length: 32 }, (_, k) => (k < rg[1] ? wgt + (k < rg[0] ? under : 0) : -S.W_ARMOR_OVER) + (k === 0 ? first : 0)) };
    });
    state.pos.forEach(([x, y], i) => {
      if (!gains[i]) return;
      ring(x, y, rs[i].w, rs[i].h).forEach(([a, b]) => {
        const k = a + "," + b;
        if (!free(a, b) || nc.has(k)) return;
        if (!touch.has(k)) touch.set(k, { x: a, y: b, rooms: [] });
        touch.get(k).rooms.push(i);
      });
    });
    const per = rs.map(() => 0), tiles = [], left = [...touch.values()];
    const gain = (t) => t.rooms.reduce((g, i) => g + gains[i].col[Math.min(31, per[i])], 0);
    while (tiles.length < n && left.length) {
      let bi = 0, bg = -Infinity;
      left.forEach((t, k) => { const g = gain(t); if (g > bg + 1e-9 || (Math.abs(g - bg) <= 1e-9 && (t.y < left[bi].y || (t.y === left[bi].y && t.x < left[bi].x)))) { bg = g; bi = k; } });
      const t = left.splice(bi, 1)[0];
      tiles.push([t.x, t.y]);
      t.rooms.forEach((i) => { per[i]++; });
    }
    const short = rs.map((r, i) => i).filter((i) => gains[i] && per[i] < gains[i].rg[0]);
    return { tiles, per, short, candidates: touch.size };
  }

  // ================================================================ diff: two layouts of the same hull
  // Rooms are matched by their room list entry (name, kind, size): the same spot first, then the nearest pairs, so
  // two identical rooms that trade places are not two long moves. Returns {moved: [{i, from, to, name, w, h, dist}]
  // (i = index in b), added: [i in b], removed: [{name, at, w, h}], same, tiles (sum of the moves' lengths),
  // lifts / vents: {added, removed}}.
  function layoutDiff(a, b) {
    const ra = rooms(a), rb = rooms(b), groups = new Map();
    const g = (k) => groups.get(k) || groups.set(k, { A: [], B: [] }).get(k);
    ra.forEach((r, i) => g(specKey(a.rows[r.row])).A.push(i));
    rb.forEach((r, i) => g(specKey(b.rows[r.row])).B.push(i));
    const out = { moved: [], added: [], removed: [], same: 0, tiles: 0, lifts: { added: [], removed: [] }, vents: { added: [], removed: [] } };
    const pa = (i) => a.state.pos[i], pb = (j) => b.state.pos[j];
    groups.forEach(({ A, B }) => {
      const usedA = new Set(), usedB = new Set();
      A.forEach((i) => { const j = B.find((q) => !usedB.has(q) && pb(q)[0] === pa(i)[0] && pb(q)[1] === pa(i)[1]); if (j != null) { usedA.add(i); usedB.add(j); out.same++; } });
      const pairs = [];
      A.forEach((i) => { if (!usedA.has(i)) B.forEach((j) => { if (!usedB.has(j)) pairs.push([Math.abs(pa(i)[0] - pb(j)[0]) + Math.abs(pa(i)[1] - pb(j)[1]), i, j]); }); });
      pairs.sort((x, y) => x[0] - y[0] || x[1] - y[1] || x[2] - y[2]);
      pairs.forEach(([dist, i, j]) => {
        if (usedA.has(i) || usedB.has(j)) return;
        usedA.add(i); usedB.add(j);
        out.moved.push({ i: j, from: pa(i).slice(), to: pb(j).slice(), name: rb[j].name, w: rb[j].w, h: rb[j].h, dist });
        out.tiles += dist;
      });
      A.forEach((i) => { if (!usedA.has(i)) out.removed.push({ name: ra[i].name, at: pa(i).slice(), w: ra[i].w, h: ra[i].h }); });
      B.forEach((j) => { if (!usedB.has(j)) out.added.push(j); });
    });
    out.moved.sort((x, y) => x.i - y.i);
    out.added.sort((x, y) => x - y);
    const diffList = (xa, xb) => { const ka = new Set(xa.map(String)), kb = new Set(xb.map(String)); return { added: xb.filter((v) => !ka.has(String(v))), removed: xa.filter((v) => !kb.has(String(v))) }; };
    out.lifts = diffList(a.state.lifts, b.state.lifts);
    out.vents = diffList(a.state.vents, b.state.vents);
    return out;
  }
  // score terms ([[key, label, points]]) of two layouts: [{key, label, from, to, d}], the biggest change first
  function termDiff(ta, tb, min) {
    const m = new Map();
    (ta || []).forEach(([k, label, v]) => m.set(k, { key: k, label, from: v, to: 0 }));
    (tb || []).forEach(([k, label, v]) => { const e = m.get(k) || { key: k, label, from: 0 }; e.to = v; e.label = label; m.set(k, e); });
    return [...m.values()].map((e) => Object.assign(e, { d: e.to - e.from })).filter((e) => Math.abs(e.d) >= (min == null ? 0.05 : min))
      .sort((x, y) => Math.abs(y.d) - Math.abs(x.d) || String(x.key).localeCompare(String(y.key)));
  }

  // ================================================================ arrange: mirror, align floors, distribute
  // Each takes the selected pieces ([{type, i}]; align and distribute only use rooms) and returns {state, moved} or
  // {error} in plain words. The result must add no problem the layout did not have (else the first new one is the
  // reason it is refused), so a legal layout stays legal.
  // before: the texts of the layout's problems, when already known (a Set)
  const problemTexts = (doc, opts) => new Set(blocking(problems(doc, opts)).map((p) => p.text));
  function newProblem(doc, state, opts, before) {
    before = before || problemTexts(doc, opts);
    const after = blocking(problems(Object.assign({}, doc, state.rows ? { rows: state.rows } : {}, { state }), opts));
    const fresh = after.find((p) => !before.has(p.text));
    return fresh ? fresh.text : null;
  }
  const pieceBox = (doc, rs, p) => {
    if (p.type === "room") { const [x, y] = doc.state.pos[p.i]; return [x, y, rs[p.i].w, rs[p.i].h]; }
    if (p.type === "lift") { const [x, a, b] = doc.state.lifts[p.i]; return [x, a, 1, b - a + 1]; }
    const [x, y] = doc.state.vents[p.i]; return [x, y, 1, 1];
  };
  function arranged(doc, state, movedN, opts, what) {
    if (!movedN) return { error: `Nothing to ${what}: the selection already is that way.` };
    const bad = newProblem(doc, state, opts);
    return bad ? { error: `Not done (it would not be legal): ${bad}` } : { state, moved: movedN };
  }
  // left-right mirror image of the selection, each piece on its own rows. around "selection": within the box of the
  // selection (the rooms swap sides in place); "deck": across the hull's width on those rows (to the other side of the ship)
  function mirror(doc, pieces, opts) {
    opts = opts || {};
    const rs = rooms(doc), ok = pieces.filter((p) => (p.type === "room" ? doc.state.pos[p.i] : p.type === "lift" ? doc.state.lifts[p.i] : doc.state.vents[p.i]));
    if (!ok.length) return { error: "Select the rooms (and lifts or vents) to mirror." };
    const boxes = ok.map((p) => pieceBox(doc, rs, p));
    let L = Math.min(...boxes.map((b) => b[0])), R = Math.max(...boxes.map((b) => b[0] + b[2] - 1));
    if (opts.around === "deck") {
      const sp = bandSpan(doc.hull, Math.min(...boxes.map((b) => b[1])), Math.max(...boxes.map((b) => b[1] + b[3] - 1)));
      if (!sp) return { error: "Those rows have no hull tiles." };
      L = sp.left; R = sp.right;
    }
    const s = cloneState(doc.state);
    let n = 0;
    ok.forEach((p, k) => {
      const [x, , w] = boxes[k], nx = L + R - (x + w - 1);
      if (nx !== x) n++;
      if (p.type === "room") s.pos[p.i][0] = nx; else if (p.type === "lift") s.lifts[p.i][0] = nx; else s.vents[p.i][0] = nx;
    });
    return arranged(doc, s, n, opts.problemOpts, "mirror");
  }
  // the selected rooms stand on one floor row: the one most of them already use (ties: the lowest)
  function alignFloors(doc, ids, opts) {
    opts = opts || {};
    const rs = rooms(doc);
    ids = ids.filter((i) => doc.state.pos[i]);
    if (ids.length < 2) return { error: "Select two or more rooms to line up their floors." };
    const floorOf = (i) => doc.state.pos[i][1] + rs[i].h - 1, c = new Map();
    ids.forEach((i) => c.set(floorOf(i), (c.get(floorOf(i)) || 0) + 1));
    const f = opts.floor != null ? opts.floor : [...c.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0][0];
    const s = cloneState(doc.state);
    let n = 0;
    ids.forEach((i) => { const y = f - rs[i].h + 1; if (y !== s.pos[i][1]) { s.pos[i][1] = y; n++; } });
    const r = arranged(doc, s, n, opts.problemOpts, "line up");
    return r.error ? r : Object.assign(r, { floor: f });
  }
  // the selected rooms, left to right: the first and last stay, the ones between get equal gaps (the spare tiles
  // that do not divide evenly go to the left-most gaps)
  function distribute(doc, ids, opts) {
    opts = opts || {};
    const rs = rooms(doc);
    ids = ids.filter((i) => doc.state.pos[i]).sort((a, b) => doc.state.pos[a][0] - doc.state.pos[b][0] || a - b);
    if (ids.length < 3) return { error: "Select three or more rooms to spread them evenly." };
    const first = ids[0], last = ids[ids.length - 1];
    const x0 = doc.state.pos[first][0] + rs[first].w, x1 = doc.state.pos[last][0];
    const inner = ids.slice(1, -1), used = inner.reduce((a, i) => a + rs[i].w, 0), spare = x1 - x0 - used;
    if (spare < 0) return { error: "The rooms between the first and the last are wider than the room between them." };
    const gaps = inner.length + 1, g = Math.floor(spare / gaps), extra = spare - g * gaps;
    const s = cloneState(doc.state);
    let x = x0, n = 0;
    inner.forEach((i, k) => { x += g + (k < extra ? 1 : 0); if (s.pos[i][0] !== x) { s.pos[i][0] = x; n++; } x += rs[i].w; });
    return arranged(doc, s, n, opts.problemOpts, "spread");
  }

  return { KINDS, DEFAULTS, baseSettings, rooms, roomCount, occupancy, problems, blocking, problemOpts, onHull, freeTile, isRes,
    mirror, alignFloors, distribute, newProblem, problemTexts, rectTiles,
    moveRooms, placeRoom, swapRooms, addLift, moveLift, resizeLift, setLift, removeLift, addVent, moveVent, removeVent, freeSpot, pieceAt,
    History, engineConfig, setupSig, optimizerScoreSig, hullRows, fromOptimizerLayout, fromTop, fromParsed, hullsThatFit, coordsText, roomShort,
    packDoc, unpackDoc, cloneState, plainState, stateKey, rowsKey,
    specOf, specKey, records, rebuild, fits, freeRoomSpot, addRoom, removeRoom, changeRoom, shove, legalMoves, heatColor,
    bandSpan, roomsBand, copyDeck, deckTargets, pasteDeck, pastePlan, shoveDecks, liftInfo, armorPreview, layoutDiff, termDiff };
})();
if (typeof module !== "undefined") module.exports = EditorCore;
