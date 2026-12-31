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
  const cloneState = (s) => ({ pos: s.pos.map((p) => [p[0], p[1]]), lifts: s.lifts.map((l) => [l[0], l[1], l[2]]), vents: s.vents.map((v) => [v[0], v[1]]) });
  const stateKey = (s) => JSON.stringify([s.pos, s.lifts, s.vents]);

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
        out.push({ row: ri, name: r.count > 1 ? `${name} #${j + 1}` : name, label: name, cat: c.id, catLabel: c.label, kind: c.kind,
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
      if (y1 - y0 < 1) add(`The lift at x=${x} is only one tile high (a lift needs at least 2).`, { lifts: [i] });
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
        const near = [...vset.entries()].find(([kk]) => { const [vx, vy] = kk.split(",").map(Number); return Math.max(Math.abs(vx - x), Math.abs(vy - y)) === 1 && !(opts.ventGameLinks && vy === y); });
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
    const t = hull.join("/") + "|" + rows.filter((r) => (r.count || 0) > 0).map((r) => [r.cat, r.w, r.h, r.count].join(",")).join(";");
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
      const k = [nm.toLowerCase(), w, h].join("|");
      if (byKey.has(k)) byKey.get(k).count++;
      else { const row = { name: nm, cat: CAT[cat] ? cat : "combat", w, h, count: 1, armor: "", short: short || "" }; byKey.set(k, row); rows.push(row); }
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

  return { KINDS, DEFAULTS, baseSettings, rooms, roomCount, occupancy, problems, blocking, problemOpts, onHull, freeTile, isRes,
    moveRooms, placeRoom, swapRooms, addLift, moveLift, resizeLift, setLift, removeLift, addVent, moveVent, removeVent, freeSpot, pieceAt,
    History, engineConfig, setupSig, optimizerScoreSig, hullRows, fromOptimizerLayout, fromTop, fromParsed, hullsThatFit, coordsText, roomShort,
    packDoc, unpackDoc, cloneState, stateKey };
})();
if (typeof module !== "undefined") module.exports = EditorCore;
