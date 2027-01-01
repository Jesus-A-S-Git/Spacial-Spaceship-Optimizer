"use strict";
// Layout overlays and the two-layout diff (optimizer page, results area). No page code here: the page (js/results.js)
// draws what these return; tools/test_share.js checks them in node.
//   armorCoverage(l)          per room: armor tiles touching it vs its sweet spot (under / ok / over / none)
//   overlay(l, kind, details) SVG fragment drawn over the layout picture for one overlay:
//                             "walk" (walking time per room), "armor" (armor coverage), "cut" (cut-off / detour rooms);
//                             details = web_driver.layout_details item (rooms: per-room trips) for "walk" and "cut"
//   matchRooms(a, b)          rooms of layout a paired with the same rooms of layout b (identical rooms paired by
//                             position, so two swapped Bedrooms are no move)
//   diff(a, b)                rooms that moved, lifts and vents added / removed
//   diffSvg(b, d)             SVG fragment over layout b: where each moved room was (dashed) and an arrow to it
const Overlays = (() => {
  const TILE = 26;
  const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  // single-hue sequential ramp (blue), dark = short trip, light = long trip (on the dark drawing background)
  const RAMP = ["#0e3d7e", "#1757ac", "#2370cd", "#338ced", "#6aabf1", "#9dc8f7", "#cce3fd"];
  // status colours (always with a mark and a legend label, never colour alone)
  const STATUS = { good: "#0aac23", warning: "#fbb315", serious: "#f18a59", critical: "#dc3c3d", over: "#338ced", none: "#5a6278" };
  const DETOUR_LONG = 20;        // tiles beyond the most direct route that count as a long detour

  // tiles orthogonally touching a room (corners excluded), as the engine counts armor touching a room (ring_of)
  function ring(r) {
    const t = [];
    for (let x = r.x; x < r.x + r.w; x++) t.push([x, r.y - 1], [x, r.y + r.h]);
    for (let y = r.y; y < r.y + r.h; y++) t.push([r.x - 1, y], [r.x + r.w, y]);
    return t;
  }
  function armorCoverage(l) {
    const armor = new Set(l.armor.map(([x, y]) => x + "," + y));
    return l.rooms.map((r) => {
      const n = r.combat && typeof r.armor === "number" ? r.armor : ring(r).filter(([x, y]) => armor.has(x + "," + y)).length;
      const rg = Array.isArray(r.range) && r.range.length === 2 ? r.range : null;
      let state = "none";
      if (r.combat && rg) state = n < rg[0] ? "under" : n > rg[1] ? "over" : "ok";
      else if (r.combat) state = n ? "ok" : "under";
      return { n, range: rg, state };
    });
  }
  const shade = (v, lo, hi) => {
    if (!(hi > lo)) return RAMP[2];
    const f = Math.max(0, Math.min(1, (v - lo) / (hi - lo)));
    return RAMP[Math.min(RAMP.length - 1, Math.round(f * (RAMP.length - 1)))];
  };
  const inkOn = (hex) => (["#9dc8f7", "#cce3fd", "#6aabf1", "#fbb315", "#f18a59", "#0aac23"].includes(hex) ? "#0c111b" : "#fff");

  // one overlay cell per room: a filled block with a value label and its own hover text
  function cell(r, fill, label, tip, opts) {
    const T = TILE, x = r.x * T + 1, y = r.y * T + 1, w = r.w * T - 2, h = r.h * T - 2;
    const o = opts || {};
    return `<g class="ovcell"><title>${esc(tip)}</title><rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fill}" fill-opacity="${o.op ?? 1}"` +
      (o.dash ? ` stroke="#e9edf9" stroke-width="2" stroke-dasharray="4 3"` : "") + "/>" +
      (label !== "" ? `<text x="${(r.x + r.w / 2) * T}" y="${(r.y + r.h / 2) * T + 5}" text-anchor="middle" fill="${o.ink || inkOn(fill)}" font-size="13" font-weight="600">${esc(label)}</text>` : "") + "</g>";
  }
  const fmt = (v) => (v == null ? "-" : Math.round(v).toString());

  // {svg, legend: [{color, text, mark}], note, range} for one overlay
  function overlay(l, kind, details) {
    const T = TILE, W = l.width * T, H = l.height * T;
    const p = [`<g id="ov" data-kind="${kind}"><rect width="${W}" height="${H}" fill="#060912" fill-opacity=".55" pointer-events="none"/>`];
    // keep the pieces the overlay is about readable above the dimmed picture: lifts and vents always, armor for "armor"
    if (kind === "armor") l.armor.forEach(([x, y]) => p.push(`<rect x="${x * T + 2}" y="${y * T + 2}" width="${T - 4}" height="${T - 4}" fill="#e6b93c" stroke="#8a6a14" stroke-width="2" pointer-events="none"/>`));
    l.lifts.forEach(([x, y0, y1]) => p.push(`<rect x="${x * T + 3}" y="${y0 * T}" width="${T - 6}" height="${(y1 - y0 + 1) * T}" fill="#38c6d9" pointer-events="none"/>`));
    l.vents.forEach(([x, y]) => p.push(`<rect x="${x * T + 4}" y="${y * T + 4}" width="${T - 8}" height="${T - 8}" fill="#f5f5f5" pointer-events="none"/>`));
    const legend = [];
    let note = "";
    if (kind === "armor") {
      const cov = armorCoverage(l);
      const count = { under: 0, ok: 0, over: 0, none: 0 };
      l.rooms.forEach((r, i) => {
        const c = cov[i];
        count[c.state]++;
        const rg = c.range ? `${c.range[0]}-${c.range[1]}` : "";
        const word = { under: "below its sweet spot", ok: "in its sweet spot", over: "above its sweet spot", none: r.combat ? "no sweet spot" : "non-combat room (wants no armor)" }[c.state];
        const fill = { under: STATUS.serious, ok: STATUS.good, over: STATUS.over, none: STATUS.none }[c.state];
        const mark = { under: "-", ok: "", over: "+", none: "" }[c.state];
        p.push(cell(r, fill, `${c.n}${mark}`, `${r.name}: ${c.n} armor tile${c.n === 1 ? "" : "s"} touching` + (rg ? `, sweet spot ${rg}` : "") + ` (${word})`));
      });
      legend.push({ color: STATUS.serious, text: `Below the sweet spot (${count.under})`, mark: "4-" },
        { color: STATUS.good, text: `In the sweet spot (${count.ok})`, mark: "4" },
        { color: STATUS.over, text: `Above the sweet spot (${count.over})`, mark: "7+" });
      if (count.none) legend.push({ color: STATUS.none, text: `Non-combat (no sweet spot) (${count.none})`, mark: "0" });
      note = "Number = armor tiles touching the room (sides, not corners).";
    } else if (kind === "walk" || kind === "cut") {
      const rooms = details && Array.isArray(details.rooms) ? details.rooms : null;
      if (!rooms || rooms.length !== l.rooms.length) return { svg: "", legend: [], note: "No walking data for this layout." };
      if (kind === "walk") {
        const vals = rooms.map((d) => (d && d.trip_avg != null ? d.trip_avg : null)).filter((v) => v != null);
        const lo = vals.length ? Math.min(...vals) : 0, hi = vals.length ? Math.max(...vals) : 0;
        l.rooms.forEach((r, i) => {
          const d = rooms[i];
          if (!d) { p.push(cell(r, STATUS.none, "", `${r.name}: crew do not walk to non-combat rooms (game-like walking is off)`, {})); return; }
          const tip = `${r.name}: average trip to the other combat rooms ${d.trip_avg == null ? "-" : d.trip_avg.toFixed(1)}, worst trip ${fmt(d.trip_max)}` +
            (d.worst_to ? ` (to ${d.worst_to})` : "") + `, detour ${fmt(d.detour)}` + (d.cut ? `; no route to ${d.cut} combat room${d.cut > 1 ? "s" : ""}` : "");
          if (d.trip_avg == null && !r.combat) { p.push(cell(r, STATUS.none, "x", `${r.name}: crew cannot reach this non-combat room (common on top ships, not penalised)`, { dash: true })); return; }
          if (d.trip_avg == null) { p.push(cell(r, STATUS.critical, "x", tip)); return; }
          p.push(cell(r, shade(d.trip_avg, lo, hi), fmt(d.trip_avg), tip));
        });
        const steps = [0, 3, 6].map((k) => ({ color: RAMP[k], text: fmt(lo + ((hi - lo) * k) / 6), mark: "" }));
        legend.push(...steps.map((s, k) => Object.assign(s, { text: (k === 0 ? "Short " : k === 2 ? "Long " : "") + s.text })));
        if (rooms.some((d, i) => d && d.trip_avg == null && l.rooms[i].combat)) legend.push({ color: STATUS.critical, text: "Combat room with no route to any other", mark: "x" });
        if (rooms.some((d, i) => d && d.trip_avg == null && !l.rooms[i].combat)) legend.push({ color: STATUS.none, text: "Non-combat room crew cannot reach", mark: "x" });
        note = "Number = average walking time (tiles, plus the lift cost per lift step) to the other combat rooms.";
        return { svg: p.join("") + "</g>", legend, note, range: [lo, hi] };
      }
      // cut-off and detour rooms
      let cut = 0, long = 0, unreached = 0;
      const nc = rooms.filter((d, i) => !l.rooms[i].combat).length;
      const combatN = l.rooms.filter((r) => r.combat).length;
      l.rooms.forEach((r, i) => {
        const d = rooms[i];
        if (!d) { p.push(cell(r, STATUS.none, "", `${r.name}: not walked (game-like walking is off)`, { op: 0.35 })); return; }
        if (r.combat && d.cut) {
          cut++;
          p.push(cell(r, STATUS.critical, "x" + d.cut, `${r.name}: cut off from ${d.cut} combat room${d.cut > 1 ? "s" : ""} (no route at all)`));
        } else if (!r.combat && d.cut >= combatN) {
          unreached++;
          p.push(cell(r, STATUS.none, "x", `${r.name}: crew cannot reach this non-combat room (common on top ships, not penalised)`, { dash: true }));
        } else if (d.detour >= DETOUR_LONG) {
          long++;
          p.push(cell(r, STATUS.warning, fmt(d.detour), `${r.name}: worst detour ${fmt(d.detour)} tiles beyond the most direct route` + (d.worst_to ? ` (worst trip to ${d.worst_to}: ${fmt(d.trip_max)})` : "")));
        } else {
          p.push(cell(r, "#1b2340", fmt(d.detour), `${r.name}: worst detour ${fmt(d.detour)} tiles (fine)`, { ink: "#9da8c8" }));
        }
      });
      legend.push({ color: STATUS.critical, text: `Cut off from combat rooms (${cut})`, mark: "x3" },
        { color: STATUS.warning, text: `Detour of ${DETOUR_LONG}+ tiles (${long})`, mark: "24" },
        { color: "#1b2340", text: "Short detour", mark: "6" });
      if (nc && unreached) legend.push({ color: STATUS.none, text: `Non-combat room crew cannot reach (${unreached})`, mark: "x" });
      note = "Number = worst detour: the room's longest trip minus the most direct route (straight across plus the lift steps the height needs); x3 = no route to 3 combat rooms.";
      return { svg: p.join("") + "</g>", legend, note, counts: { cut, long, unreached } };
    }
    p.push("</g>");
    return { svg: p.join(""), legend, note };
  }

  // rooms of a and b paired by name and size; identical rooms (same label and size) by position, so swapping two
  // Bedrooms is not a move: those that stayed first, then the closest pairs
  function matchRooms(a, b) {
    const key = (r) => [(r.label || String(r.name).replace(/\s*#\d+$/, "")).toLowerCase(), r.w, r.h].join("|");
    const groups = new Map();
    a.rooms.forEach((r, i) => { const k = key(r); if (!groups.has(k)) groups.set(k, { a: [], b: [] }); groups.get(k).a.push(i); });
    b.rooms.forEach((r, i) => { const k = key(r); if (!groups.has(k)) groups.set(k, { a: [], b: [] }); groups.get(k).b.push(i); });
    const pairs = [], onlyA = [], onlyB = [];
    groups.forEach((g) => {
      const A = g.a.slice(), B = g.b.slice();
      for (let i = A.length - 1; i >= 0; i--) {
        const ra = a.rooms[A[i]];
        const j = B.findIndex((k) => b.rooms[k].x === ra.x && b.rooms[k].y === ra.y);
        if (j >= 0) { pairs.push([A[i], B[j]]); A.splice(i, 1); B.splice(j, 1); }
      }
      const cand = [];
      A.forEach((i) => B.forEach((j) => cand.push([Math.abs(a.rooms[i].x - b.rooms[j].x) + Math.abs(a.rooms[i].y - b.rooms[j].y), i, j])));
      cand.sort((p, q) => p[0] - q[0] || p[1] - q[1] || p[2] - q[2]);
      const usedA = new Set(), usedB = new Set();
      cand.forEach(([, i, j]) => { if (!usedA.has(i) && !usedB.has(j)) { usedA.add(i); usedB.add(j); pairs.push([i, j]); } });
      A.filter((i) => !usedA.has(i)).forEach((i) => onlyA.push(i));
      B.filter((j) => !usedB.has(j)).forEach((j) => onlyB.push(j));
    });
    pairs.sort((p, q) => p[1] - q[1]);
    return { pairs, onlyA, onlyB };
  }
  function diff(a, b) {
    const m = matchRooms(a, b);
    const moved = m.pairs.filter(([i, j]) => a.rooms[i].x !== b.rooms[j].x || a.rooms[i].y !== b.rooms[j].y)
      .map(([i, j]) => ({ name: b.rooms[j].name, w: b.rooms[j].w, h: b.rooms[j].h, from: [a.rooms[i].x, a.rooms[i].y], to: [b.rooms[j].x, b.rooms[j].y] }));
    const k3 = (l) => l.join(",");
    const la = new Set(a.lifts.map(k3)), lb = new Set(b.lifts.map(k3));
    const va = new Set(a.vents.map(k3)), vb = new Set(b.vents.map(k3));
    return {
      moved, same: m.pairs.length - moved.length,
      onlyA: m.onlyA.map((i) => a.rooms[i].name), onlyB: m.onlyB.map((j) => b.rooms[j].name),
      liftsRemoved: a.lifts.filter((x) => !lb.has(k3(x))), liftsAdded: b.lifts.filter((x) => !la.has(k3(x))),
      ventsRemoved: a.vents.filter((x) => !vb.has(k3(x))), ventsAdded: b.vents.filter((x) => !va.has(k3(x))),
      sameSize: a.width === b.width && a.height === b.height,
    };
  }
  function diffSvg(b, d) {
    const T = TILE, W = b.width * T, H = b.height * T;
    const p = [`<g id="diffov" pointer-events="none"><defs><marker id="dfArrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="4" markerHeight="4" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="#5cc8ff"/></marker></defs>`];
    p.push(`<rect width="${W}" height="${H}" fill="#000" fill-opacity=".35"/>`);
    d.moved.forEach((m) => {
      const [fx, fy] = m.from, [tx, ty] = m.to;
      p.push(`<rect x="${fx * T + 2}" y="${fy * T + 2}" width="${m.w * T - 4}" height="${m.h * T - 4}" fill="#ffd65c" fill-opacity=".12" stroke="#ffd65c" stroke-width="3" stroke-dasharray="7 5"/>`);
      p.push(`<rect x="${tx * T + 2}" y="${ty * T + 2}" width="${m.w * T - 4}" height="${m.h * T - 4}" fill="#5cc8ff" fill-opacity=".25" stroke="#5cc8ff" stroke-width="3"/>`);
      p.push(`<line x1="${(fx + m.w / 2) * T}" y1="${(fy + m.h / 2) * T}" x2="${(tx + m.w / 2) * T}" y2="${(ty + m.h / 2) * T}" stroke="#5cc8ff" stroke-width="3" marker-end="url(#dfArrow)" shape-rendering="geometricPrecision"/>`);
    });
    d.liftsRemoved.forEach(([x, y0, y1]) => p.push(`<rect x="${x * T + 3}" y="${y0 * T}" width="${T - 6}" height="${(y1 - y0 + 1) * T}" fill="none" stroke="#ffd65c" stroke-width="3" stroke-dasharray="5 4"/>`));
    d.liftsAdded.forEach(([x, y0, y1]) => p.push(`<rect x="${x * T + 3}" y="${y0 * T}" width="${T - 6}" height="${(y1 - y0 + 1) * T}" fill="none" stroke="#5cc8ff" stroke-width="3"/>`));
    d.ventsRemoved.forEach(([x, y]) => p.push(`<rect x="${x * T + 3}" y="${y * T + 3}" width="${T - 6}" height="${T - 6}" fill="none" stroke="#ffd65c" stroke-width="3" stroke-dasharray="4 3"/>`));
    d.ventsAdded.forEach(([x, y]) => p.push(`<rect x="${x * T + 3}" y="${y * T + 3}" width="${T - 6}" height="${T - 6}" fill="none" stroke="#5cc8ff" stroke-width="3"/>`));
    p.push("</g>");
    return p.join("");
  }
  return { armorCoverage, overlay, matchRooms, diff, diffSvg, ring, RAMP, STATUS, DETOUR_LONG };
})();
if (typeof module !== "undefined") module.exports = Overlays;
