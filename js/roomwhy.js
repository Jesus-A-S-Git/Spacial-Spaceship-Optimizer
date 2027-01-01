"use strict";
// "Why is this room here?" (optimizer page, results): click a room on the layout picture (or pick it in the list
// under the picture) for a short plain explanation from the engine's own numbers:
//   what it touches (rooms, lifts), its walking times to the combat rooms, the armor around it, and what the score
//   would lose if it moved to its best other free spot (with the score terms that change most).
// The numbers come from the tool worker: "details" (python/web_driver.py layout_details: score split, per-room
// walking times) and "many" (score_many: the room at every free spot). The text is built by the pure functions
// below (tools/test_roomwhy.js checks them in node); the page part at the bottom only runs on the optimizer page.
const RoomWhy = (() => {
  const key = (x, y) => x + "," + y;
  const inside = (r, x, y) => x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h;
  const fmt = (v, d) => (v == null || !isFinite(v) ? "-" : (+v).toFixed(d == null ? 0 : d));
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many || one + "s"}`;
  const list = (a) => (a.length <= 1 ? a.join("") : a.slice(0, -1).join(", ") + " and " + a[a.length - 1]);

  // index of the room covering tile x, y (-1: none)
  function roomAt(l, x, y) { return l.rooms.findIndex((r) => inside(r, x, y)); }
  // tiles orthogonally next to the room (corners left out), as the engine counts what touches a room
  function ring(r) {
    const t = [];
    for (let x = r.x; x < r.x + r.w; x++) t.push([x, r.y - 1], [x, r.y + r.h]);
    for (let y = r.y; y < r.y + r.h; y++) t.push([r.x - 1, y], [r.x + r.w, y]);
    return t;
  }
  // what touches room i: other rooms (indexes), lift columns, armor tiles
  function touching(l, i) {
    const r = l.rooms[i], around = ring(r), set = new Set(around.map(([x, y]) => key(x, y)));
    const rooms = [];
    l.rooms.forEach((o, j) => { if (j !== i && around.some(([x, y]) => inside(o, x, y))) rooms.push(j); });
    const lifts = (l.lifts || []).filter(([x, y0, y1]) => { for (let y = y0; y <= y1; y++) if (set.has(key(x, y))) return true; return false; }).length;
    const armor = (l.armor || []).filter(([x, y]) => set.has(key(x, y))).length;
    return { rooms, lifts, armor };
  }
  // every spot where room i could go instead: on hull tiles, clear of the other rooms, lifts and vents (the engine
  // checks the rest, e.g. resource space, and answers "not legal" where it is not)
  function candidateSpots(l, i) {
    const r = l.rooms[i], W = l.width, H = l.height;
    const used = new Set();
    l.rooms.forEach((o, j) => { if (j !== i) for (let y = o.y; y < o.y + o.h; y++) for (let x = o.x; x < o.x + o.w; x++) used.add(key(x, y)); });
    (l.lifts || []).forEach(([x, y0, y1]) => { for (let y = y0; y <= y1; y++) used.add(key(x, y)); });
    (l.vents || []).forEach(([x, y]) => used.add(key(x, y)));
    const hull = (x, y) => y >= 0 && y < H && x >= 0 && x < W && l.grid[y][x] !== "#";
    const out = [];
    for (let y = 0; y + r.h <= H; y++) for (let x = 0; x + r.w <= W; x++) {
      if (x === r.x && y === r.y) continue;
      let ok = true;
      for (let yy = y; ok && yy < y + r.h; yy++) for (let xx = x; xx < x + r.w; xx++) if (!hull(xx, yy) || used.has(key(xx, yy))) { ok = false; break; }
      if (ok) out.push([x, y]);
    }
    return out;
  }
  // the best of the scored spots: {x, y, score} (null: no legal spot)
  function bestSpot(spots, results) {
    let best = null;
    (results || []).forEach(([k, sc]) => { if (sc != null && spots[k] && (!best || sc > best.score)) best = { x: spots[k][0], y: spots[k][1], score: sc }; });
    return best;
  }
  // the layout's engine state with room i moved to x, y
  function movedState(state, i, x, y) {
    const pos = state.pos.map((p) => p.slice());
    pos[i] = [x, y];
    return { pos, lifts: state.lifts, vents: state.vents };
  }
  // rooms of the same size but another kind that room i could swap places with (identical rooms would change nothing)
  function swapCandidates(l, i) {
    const r = l.rooms[i], kind = (o) => String(o.label || o.name).replace(/\s*#\d+$/, "").toLowerCase();
    return l.rooms.map((o, j) => j).filter((j) => j !== i && l.rooms[j].w === r.w && l.rooms[j].h === r.h && kind(l.rooms[j]) !== kind(r));
  }
  function swappedState(state, i, j) {
    const pos = state.pos.map((p) => p.slice());
    [pos[i], pos[j]] = [pos[j], pos[i]];
    return { pos, lifts: state.lifts, vents: state.vents };
  }
  // score terms that change between two details items, biggest first: [{term, delta}] (delta = b - a)
  function termDiff(a, b, min) {
    const A = new Map((a && a.terms) || []), out = [];
    ((b && b.terms) || []).forEach(([t, v]) => { if (t === "other") return; const d = v - (A.get(t) || 0); if (Math.abs(d) >= (min == null ? 0.05 : min)) out.push({ term: t, delta: d }); });
    return out.sort((p, q) => Math.abs(q.delta) - Math.abs(p.delta));
  }
  const signed = (v) => (v >= 0 ? "+" : "\u2212") + Math.abs(v).toFixed(1);

  // the explanation: {title, lines: [text]}
  //   l: shown layout, i: room index, det: layout_details item of l (null: not known yet),
  //   move: {base, best: bestSpot(), tried, terms: termDiff(det, moved layout's item)} (null: not known yet)
  function explain(l, i, det, move) {
    const r = l.rooms[i];
    const kind = r.catLabel || (r.priority ? "priority room" : r.combat ? "combat room" : "non-combat room");
    const title = `${r.name} (${r.w}x${r.h}, ${kind}) at ${r.x}, ${r.y}`;
    const lines = [];
    const t = touching(l, i);
    const names = t.rooms.map((j) => l.rooms[j].name);
    const bits = names.length > 6 ? names.slice(0, 6).concat([`${names.length - 6} more rooms`]) : names.slice();
    if (t.lifts) bits.push(plural(t.lifts, "lift"));
    lines.push(bits.length ? `Touches ${list(bits)}.` : "Touches no other room and no lift.");
    // walking
    const w = det && Array.isArray(det.rooms) ? det.rooms[i] : null;
    if (!det) lines.push("Walking times: working them out...");
    else if (!w) lines.push("Crew do not walk to it (non-combat rooms count only with game-like walking).");
    else if (w.trip_avg == null) lines.push(r.combat ? "Crew cannot reach any other combat room from here (no route)." : "Crew cannot reach it from the combat rooms (common on top ships, not penalised).");
    else {
      let s = `Walking: ${fmt(w.trip_avg, 1)} on average to the other combat rooms, worst ${fmt(w.trip_max)}` + (w.worst_to ? ` (to ${w.worst_to})` : "");
      s += w.detour >= 1 ? `, ${fmt(w.detour)} beyond the most direct route.` : ", no detour.";
      if (w.cut) s += ` No route to ${plural(w.cut, "combat room")}.`;
      lines.push(s);
    }
    // armor
    if (r.combat) {
      const n = typeof r.armor === "number" ? r.armor : t.armor;
      const rg = Array.isArray(r.range) && r.range.length === 2 ? r.range : null;
      let s = `Armor: ${plural(n, "tile")} touching it`;
      if (rg) s += `, sweet spot ${rg[0]}-${rg[1]} (` + (n < rg[0] ? "below it" : n > rg[1] ? "above it" : "in it") + ")";
      lines.push(s + ".");
    } else lines.push(t.armor ? `Armor: ${plural(t.armor, "tile")} beside it (only combat rooms count armor).` : "Armor: none beside it (only combat rooms count armor).");
    // moving it
    if (!move) lines.push("Other spots: scoring them...");
    else if (!move.best) lines.push(move.tried ? `It cannot go anywhere else: none of the ${plural(move.tried, "free spot")} that fit it is legal.` : "It cannot go anywhere else: no other free spot fits it.");
    else {
      const loss = move.base - move.best.score;
      const terms = (move.terms || []).slice(0, 3).map((d) => `${d.term} ${signed(d.delta)}`);
      if (loss > 0.05) lines.push(`Best other free spot: ${move.best.x}, ${move.best.y} (of ${plural(move.tried, "free spot")}). Moving it there would lose ${loss.toFixed(1)} points` + (terms.length ? ` (${terms.join(", ")}).` : "."));
      else if (loss < -0.05) lines.push(`Moving it to ${move.best.x}, ${move.best.y} would gain ${(-loss).toFixed(1)} points` + (terms.length ? ` (${terms.join(", ")})` : "") + ": the search did not finish polishing this layout. Try Find better edits.");
      else lines.push(`It could also go to ${move.best.x}, ${move.best.y} for the same score: this spot is one of the best.`);
    }
    // swapping it with a room of the same size
    if (move && move.swap) {
      const o = l.rooms[move.swap.j], loss = move.base - move.swap.score;
      const terms = (move.swap.terms || []).slice(0, 3).map((d) => `${d.term} ${signed(d.delta)}`);
      const what = `Swapping it with ${o.name} (${o.x}, ${o.y})`;
      if (loss > 0.05) lines.push(`${what}, the best of ${plural(move.swap.tried, "same-size room")}, would lose ${loss.toFixed(1)} points` + (terms.length ? ` (${terms.join(", ")}).` : "."));
      else if (loss < -0.05) lines.push(`${what} would gain ${(-loss).toFixed(1)} points` + (terms.length ? ` (${terms.join(", ")})` : "") + ". Try Find better edits.");
      else lines.push(`${what} would score the same.`);
    }
    return { title, lines };
  }
  return { roomAt, ring, touching, candidateSpots, bestSpot, movedState, swapCandidates, swappedState, termDiff, explain };
})();
if (typeof module !== "undefined") module.exports = RoomWhy;

// ---------------------------------------------------------------- the page part (optimizer page only)
if (typeof document !== "undefined" && document.getElementById("layoutSvg") && typeof toolCall === "function") {
  (() => {
    const pic = document.getElementById("layoutSvg");
    const T = typeof TILE === "number" ? TILE : 26;
    const box = document.createElement("div");
    box.className = "whybox";
    box.innerHTML = '<div class="toolbar tight"><label for="whyRoom">Why is this room here?</label> <select id="whyRoom"></select>' +
      ' <span class="muted whyhint"></span></div><div id="whyOut" role="status" aria-live="polite"></div>';
    const anchor = document.getElementById("ovLegend") || pic;
    anchor.after(box);
    const sel = box.querySelector("select"), out = box.querySelector("#whyOut"), hint = box.querySelector(".whyhint");
    hint.textContent = matchMedia("(pointer: coarse)").matches ? "Or tap a room on the picture." : "Or click a room on the picture.";
    const cache = new Map();          // layout state + settings + room -> {det, move}
    let shown = null, pick = -1, seq = 0;
    const cur = () => (typeof layouts !== "undefined" ? layouts[activeIdx] : null);

    function fillSelect(l) {
      sel.replaceChildren(new Option("Pick a room...", "-1"));
      l.rooms.map((r, i) => [r, i]).sort((a, b) => a[0].name.localeCompare(b[0].name, undefined, { numeric: true }))
        .forEach(([r, i]) => sel.append(new Option(`${r.name} (${r.x}, ${r.y})`, String(i))));
      sel.value = String(pick);
    }
    function mark() {
      const svg = pic.querySelector("svg");
      if (!svg) return;
      const old = svg.querySelector("#whyMark");
      if (old) old.remove();
      const l = cur();
      if (!l || pick < 0 || !l.rooms[pick]) return;
      const r = l.rooms[pick];
      const m = document.createElementNS("http://www.w3.org/2000/svg", "rect");
      Object.entries({ id: "whyMark", x: r.x * T - 1, y: r.y * T - 1, width: r.w * T + 2, height: r.h * T + 2, fill: "none", stroke: "#ffc857", "stroke-width": 4, "pointer-events": "none" })
        .forEach(([k, v]) => m.setAttribute(k, v));
      svg.append(m);
    }
    function render(l, i, det, move) {
      const e = RoomWhy.explain(l, i, det, move);
      const h = document.createElement("b");
      h.textContent = e.title;
      const ul = document.createElement("ul");
      e.lines.forEach((t) => { const li = document.createElement("li"); li.textContent = t; ul.append(li); });
      out.replaceChildren(h, ul);
    }
    async function explainRoom(i) {
      const l = cur();
      pick = i;
      sel.value = String(i);
      mark();
      if (!l || i < 0) { out.replaceChildren(); return; }
      const bad = usableHere(l);
      if (bad) { render(l, i, null, null); out.append(Object.assign(document.createElement("p"), { className: "muted", textContent: "Walking times and other spots need the layout's own setup: " + bad })); return; }
      const my = ++seq;
      const k = JSON.stringify(l.state) + "|" + scoreSig() + "|" + i;
      let c = cache.get(k);
      if (!c) { c = {}; cache.set(k, c); }
      render(l, i, c.det || null, c.move || null);
      if (!c.det || !c.move) out.append(Object.assign(document.createElement("p"), { className: "muted", textContent: "Asking the engine" + toolBusyText() + "..." }));
      try {
        if (!c.det) {
          const r = await toolCall("details", { layouts: [l.state] });
          c.det = r.items && r.items[0];
          if (my !== seq) return;
          render(l, i, c.det, c.move || null);
        }
        if (!c.move) {
          const spots = RoomWhy.candidateSpots(l, i).slice(0, 1500);
          let base = c.det ? c.det.final_score : l.final_score, best = null;
          if (spots.length) {
            const r = await toolCall("many", { layout: l.state, room: i, spots });
            base = r.base;
            best = RoomWhy.bestSpot(spots, r.results);
          }
          let terms = [];
          if (best) {
            const r2 = await toolCall("details", { layouts: [RoomWhy.movedState(l.state, i, best.x, best.y)] });
            terms = RoomWhy.termDiff(c.det, r2.items && r2.items[0]);
          }
          // swaps with same-size rooms of another kind (six layouts per engine call)
          let swap = null;
          const js = RoomWhy.swapCandidates(l, i).slice(0, 18);
          for (let q = 0; q < js.length; q += 6) {
            const part = js.slice(q, q + 6);
            const r3 = await toolCall("details", { layouts: part.map((j) => RoomWhy.swappedState(l.state, i, j)) });
            (r3.items || []).forEach((it, k) => { if (it && it.final_score != null && (!swap || it.final_score > swap.score)) swap = { j: part[k], score: it.final_score, item: it }; });
          }
          if (swap) { swap.tried = js.length; swap.terms = RoomWhy.termDiff(c.det, swap.item); delete swap.item; }
          c.move = { base, best, tried: spots.length, terms, swap };
        }
        if (my === seq) render(l, i, c.det, c.move);
      } catch (err) {
        cache.delete(k);
        if (my === seq) out.append(Object.assign(document.createElement("p"), { className: "muted", textContent: (err instanceof ToolCancelled ? "Cancelled." : "The engine could not answer: " + (err.message || err)) }));
      }
    }
    sel.addEventListener("change", () => explainRoom(+sel.value));
    pic.addEventListener("click", (e) => {
      const svg = pic.querySelector("svg"), l = cur();
      if (!svg || !l || !svg.getScreenCTM()) return;
      const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(svg.getScreenCTM().inverse());
      const i = RoomWhy.roomAt(l, Math.floor(p.x / T), Math.floor(p.y / T));
      if (i >= 0) explainRoom(i);
    });
    // a new picture: another layout (start over) or the same one redrawn (keep the room and its mark)
    new MutationObserver(() => {
      const l = cur();
      box.hidden = !l;
      if (!l) return;
      if (l !== shown) { shown = l; pick = -1; seq++; out.replaceChildren(); fillSelect(l); }
      if (!pic.querySelector("#whyMark")) mark();
    }).observe(pic, { childList: true });
  })();
}
