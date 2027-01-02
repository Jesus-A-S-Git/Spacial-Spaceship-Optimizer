"use strict";
// Layout editor stamps: small groups of rooms (with their lifts and vents) to put on the layout in one go. The top-100
// stamps come from data/top_stamps.json (tools/stamps_top.py); "my stamps" are selections saved in this browser.
//   A stamp is {id, name, w, h, rooms: [[dx, dy, w, h, class, cat, name]], lifts: [[dx, dy0, dy1]], vents: [[dx, dy]],
//   armor: [[dx, dy]] (drawn only: the engine places armor), ships (top ships that build it), mine (saved here)}.
//   plan(doc, stamp, x, y)   what putting it with its top-left corner at x, y does: rooms of the room list move into
//                            its slots (a room of the same class and size; the ones in the way first, then the nearest),
//                            a room in the way takes the spot one of those leaves (same size), slots with no such room
//                            are added to the room list (or left out), its lifts and vents are added. Refused, with the reason, when the result would not be legal.
//   spots(doc, stamp)        every legal top-left corner
//   fromSelection(doc, sel)  a stamp from the selected pieces
//   svg(stamp)               a small picture
// Needs js/categories.js and js/editorcore.js loaded first (tools/test_editor.js checks it in node).
const EditorStamps = (() => {
  const E = EditorCore;
  const WEAPONS = new Set(["laser", "missile", "combat", "hangar"]);
  const clsOf = (cat) => (WEAPONS.has(cat) ? "weapon" : cat);
  const CLASS_LABEL = { weapon: "Weapon" };
  const slotLabel = (s) => CLASS_LABEL[s[4]] || catOf(s[5] || s[4]).label;
  const int = (v, lo, hi) => Number.isInteger(+v) && +v >= lo && +v <= hi;

  // a stamp read from a file or storage, checked (null when it is not one)
  function normalize(o) {
    if (!o || typeof o !== "object" || !Array.isArray(o.rooms) || !o.rooms.length || o.rooms.length > 40) return null;
    const w = +o.w, h = +o.h;
    if (!int(w, 1, 60) || !int(h, 1, 40)) return null;
    const rooms = o.rooms.filter((r) => Array.isArray(r) && int(r[0], 0, w - 1) && int(r[1], 0, h - 1) && int(r[2], 1, 20) && int(r[3], 1, 20) && +r[0] + +r[2] <= w && +r[1] + +r[3] <= h)
      .map((r) => { const cat = CAT[r[5]] ? r[5] : CAT[r[4]] ? r[4] : "combat"; return [+r[0], +r[1], +r[2], +r[3], r[4] === "weapon" ? "weapon" : clsOf(cat), cat, String(r[6] || catOf(cat).label).slice(0, 40)]; });
    if (rooms.length !== o.rooms.length) return null;
    const lifts = (o.lifts || []).filter((l) => Array.isArray(l) && int(l[0], 0, w - 1) && int(l[1], 0, h - 1) && int(l[2], +l[1], h - 1)).map((l) => [+l[0], +l[1], +l[2]]);
    const pts = (a) => (a || []).filter((v) => Array.isArray(v) && int(v[0], 0, w - 1) && int(v[1], 0, h - 1)).map((v) => [+v[0], +v[1]]);
    return { id: String(o.id || "stamp").slice(0, 40), name: String(o.name || "Stamp").slice(0, 60), family: String(o.family || "mine"), w, h, rooms, lifts,
      vents: pts(o.vents), armor: pts(o.armor), ships: +o.ships || 0, ranks: Array.isArray(o.ranks) ? o.ranks.slice(0, 6) : [], mine: !!o.mine };
  }

  // rooms of the document that can fill a slot: the same size and class
  const fitsSlot = (r, s) => r.w === s[2] && r.h === s[3] && clsOf(r.cat) === s[4];

  function plan(doc, stamp, ax, ay, opts) {
    opts = opts || {};
    const rs = E.rooms(doc), st = doc.state, pOpts = opts.problemOpts || {};
    const rect = (s) => E.rectTiles(ax + s[0], ay + s[1], s[2], s[3]);
    const slotTiles = new Set();
    stamp.rooms.forEach((s) => rect(s).forEach(([x, y]) => slotTiles.add(x + "," + y)));
    const liftT = [];
    stamp.lifts.forEach(([dx, a, b]) => { for (let y = a; y <= b; y++) liftT.push([ax + dx, ay + y]); });
    const ventT = stamp.vents.map(([dx, dy]) => [ax + dx, ay + dy]);
    const all = new Set(slotTiles);
    liftT.concat(ventT).forEach(([x, y]) => all.add(x + "," + y));
    // the rooms now on the stamp's tiles
    const inWay = new Set();
    st.pos.forEach(([x, y], i) => { if (rs[i] && E.rectTiles(x, y, rs[i].w, rs[i].h).some(([a, b]) => all.has(a + "," + b))) inWay.add(i); });
    // fill the slots, the biggest first: a room already there, then one in the way, then the nearest
    const order = stamp.rooms.map((s, k) => k).sort((a, b) => stamp.rooms[b][2] * stamp.rooms[b][3] - stamp.rooms[a][2] * stamp.rooms[a][3] || a - b);
    const used = new Map(), missing = [];
    order.forEach((k) => {
      const s = stamp.rooms[k], tx = ax + s[0], ty = ay + s[1];
      let best = null;
      rs.forEach((r, i) => {
        if ([...used.values()].includes(i) || !fitsSlot(r, s)) return;
        const [x, y] = st.pos[i], d = Math.abs(x - tx) + Math.abs(y - ty);
        const cost = d === 0 ? 0 : inWay.has(i) ? 1 + d : 1000 + d + (r.cat === s[5] ? 0 : 50);
        if (!best || cost < best.cost) best = { i, cost };
      });
      if (best) used.set(k, best.i); else missing.push(k);
    });
    const reused = new Set(used.values());
    const blockers = [...inWay].filter((i) => !reused.has(i));
    // a room in the way trades places with a room that moves into the stamp: it takes the spot that room leaves
    // (the same size, outside the stamp), the nearest first
    const freed = [...used.entries()].map(([k, i]) => ({ i, at: st.pos[i] })).filter((f) => !E.rectTiles(f.at[0], f.at[1], rs[f.i].w, rs[f.i].h).some(([x, y]) => all.has(x + "," + y)));
    const swapped = [];
    for (const b of blockers.sort((p, q) => rs[q].w * rs[q].h - rs[p].w * rs[p].h || p - q)) {
      let best = null;
      freed.forEach((f, n) => { if (!f.taken && rs[f.i].w === rs[b].w && rs[f.i].h === rs[b].h) { const d = Math.abs(f.at[0] - st.pos[b][0]) + Math.abs(f.at[1] - st.pos[b][1]); if (!best || d < best.d) best = { n, d }; } });
      if (!best) return { ok: false, reason: `${rs[b].name} is in the way${blockers.length > 1 ? ` (and ${blockers.length - 1} more)` : ""}.`, blockers };
      freed[best.n].taken = true;
      swapped.push({ i: b, to: freed[best.n].at.slice(), from: st.pos[b].slice() });
    }
    // the new state: rooms into their slots, lifts (joined to a lift already in that column) and vents added
    const s = E.cloneState(st);
    used.forEach((i, k) => { s.pos[i] = [ax + stamp.rooms[k][0], ay + stamp.rooms[k][1]]; });
    swapped.forEach((w) => { s.pos[w.i] = w.to.slice(); });
    stamp.lifts.forEach(([dx, a, b]) => {
      const x = ax + dx, y0 = ay + a, y1 = ay + b;
      const j = s.lifts.findIndex(([lx, la, lb]) => lx === x && la <= y1 + 1 && lb >= y0 - 1);
      if (j >= 0) s.lifts[j] = [x, Math.min(s.lifts[j][1], y0), Math.max(s.lifts[j][2], y1)];
      else s.lifts.push([x, y0, y1]);
    });
    ventT.forEach(([x, y]) => { if (!s.vents.some((v) => v[0] === x && v[1] === y)) s.vents.push([x, y]); });
    let d = Object.assign({}, doc, { state: s });
    const added = [];
    if (opts.addMissing !== false) {
      for (const k of missing) {
        const sl = stamp.rooms[k];
        const r = E.addRoom(d, { name: sl[6], cat: sl[5], w: sl[2], h: sl[3] }, Object.assign({}, pOpts, { at: [ax + sl[0], ay + sl[1]] }));
        if (r.error || r.at[0] !== ax + sl[0] || r.at[1] !== ay + sl[1]) return { ok: false, reason: `No room for the new ${sl[6]} there.` };
        d = Object.assign({}, d, { rows: r.state.rows, state: r.state });
        added.push(k);
      }
    }
    const bad = E.newProblem(doc, d.state, pOpts, opts.before);
    if (bad) return { ok: false, reason: bad };
    const moved = [...used.entries()].filter(([k, i]) => st.pos[i][0] !== ax + stamp.rooms[k][0] || st.pos[i][1] !== ay + stamp.rooms[k][1]).map(([k, i]) => ({ slot: k, i, from: st.pos[i].slice() }));
    return { ok: true, state: d.state, rows: d.rows, moved, swapped, missing, added, at: [ax, ay],
      missingNames: missing.map((k) => `${stamp.rooms[k][6]} (${stamp.rooms[k][2]}x${stamp.rooms[k][3]})`) };
  }

  // every legal top-left corner, nearest to `near` first (a quick test on the tiles first, then the full plan)
  function spots(doc, stamp, opts) {
    opts = opts || {};
    const rs = E.rooms(doc), occ = E.occupancy(doc, rs), hull = doc.hull, W = hull[0].length, H = hull.length;
    const resHull = hull.some((r) => r.includes("r"));
    // rooms that may stand on the stamp's tiles: ones that fill a slot, or trade places with one (the same size)
    const fill = rs.map((r) => stamp.rooms.some((s) => fitsSlot(r, s)));
    const canFill = rs.map((r, i) => fill[i] || rs.some((q, j) => fill[j] && q.w === r.w && q.h === r.h));
    const okAt = (ax, ay) => {
      for (const s of stamp.rooms) {
        for (const [x, y] of E.rectTiles(ax + s[0], ay + s[1], s[2], s[3])) {
          if (!E.onHull(hull, x, y)) return false;
          const k = x + "," + y;
          if (occ.lifts.has(k) || occ.vents.has(k)) return false;
          if (resHull && catOf(s[5]).kind !== "resource" && E.isRes(hull, x, y)) return false;
          if (occ.tiles.has(k) && !canFill[occ.tiles.get(k)]) return false;
        }
      }
      for (const [dx, a, b] of stamp.lifts) for (let y = a; y <= b; y++) { const x = ax + dx, k = x + "," + (ay + y); if (!E.freeTile(hull, x, ay + y) || occ.vents.has(k) || (occ.tiles.has(k) && !canFill[occ.tiles.get(k)])) return false; }
      return true;
    };
    const out = [], before = E.problemTexts(doc, opts.problemOpts || {});
    for (let y = 0; y + stamp.h <= H; y++) for (let x = 0; x + stamp.w <= W; x++) {
      if (!okAt(x, y)) continue;
      const p = plan(doc, stamp, x, y, Object.assign({}, opts, { before }));
      if (p.ok) out.push([x, y]);
    }
    if (opts.near) out.sort((a, b) => Math.abs(a[0] - opts.near[0]) + Math.abs(a[1] - opts.near[1]) - Math.abs(b[0] - opts.near[0]) - Math.abs(b[1] - opts.near[1]));
    return out;
  }

  // the selected rooms (and the selected lifts and vents, and those inside the box of the rooms) as a stamp
  function fromSelection(doc, pieces, name) {
    const rs = E.rooms(doc), ids = pieces.filter((p) => p.type === "room" && doc.state.pos[p.i]).map((p) => p.i);
    if (!ids.length) return null;
    let x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1;
    ids.forEach((i) => { const [x, y] = doc.state.pos[i]; x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x + rs[i].w - 1); y1 = Math.max(y1, y + rs[i].h - 1); });
    const selL = new Set(pieces.filter((p) => p.type === "lift").map((p) => p.i)), selV = new Set(pieces.filter((p) => p.type === "vent").map((p) => p.i));
    doc.state.lifts.forEach(([x, a, b], i) => { if (selL.has(i)) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, a); y1 = Math.max(y1, b); } });
    doc.state.vents.forEach(([x, y], i) => { if (selV.has(i)) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); } });
    const lifts = [];
    doc.state.lifts.forEach(([x, a, b], i) => {
      if (x < x0 || x > x1 || b < y0 || a > y1 || (!selL.has(i) && !(a >= y0 && b <= y1) && !ids.some((r) => { const [rx, ry] = doc.state.pos[r]; const f = ry + rs[r].h - 1; return (rx === x + 1 || rx + rs[r].w === x) && f >= a && f <= b; }))) return;
      const ca = Math.max(a, y0), cb = Math.min(b, y1);
      if (cb > ca) lifts.push([x - x0, ca - y0, cb - y0]);
    });
    const vents = doc.state.vents.filter(([x, y], i) => selV.has(i) || (x >= x0 && x <= x1 && y >= y0 && y <= y1)).map(([x, y]) => [x - x0, y - y0]);
    const rooms = ids.sort((a, b) => doc.state.pos[a][1] - doc.state.pos[b][1] || doc.state.pos[a][0] - doc.state.pos[b][0])
      .map((i) => { const [x, y] = doc.state.pos[i], r = rs[i]; return [x - x0, y - y0, r.w, r.h, clsOf(r.cat), r.cat, r.label]; });
    const auto = [...new Set(rooms.map((r) => CLASS_LABEL[r[4]] || catOf(r[5]).label))].slice(0, 3).join(" + ");
    return normalize({ id: "mine" + Date.now().toString(36), name: name || auto, family: "mine", w: x1 - x0 + 1, h: y1 - y0 + 1, rooms, lifts, vents, armor: [], mine: true });
  }

  // a small picture of the stamp (px per tile), as SVG text
  function svg(stamp, px) {
    px = px || 8;
    const p = [`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${stamp.w * px} ${stamp.h * px}" width="${stamp.w * px}" height="${stamp.h * px}" aria-hidden="true">`];
    stamp.armor.forEach(([x, y]) => p.push(`<rect x="${x * px + 1}" y="${y * px + 1}" width="${px - 2}" height="${px - 2}" fill="#e6b93c" fill-opacity=".8"/>`));
    stamp.rooms.forEach(([x, y, w, h, , cat]) => p.push(`<rect x="${x * px + 0.5}" y="${y * px + 0.5}" width="${w * px - 1}" height="${h * px - 1}" fill="${catOf(cat).color}" stroke="#0c111b"/>`));
    stamp.lifts.forEach(([x, a, b]) => p.push(`<rect x="${x * px + px / 4}" y="${a * px}" width="${px / 2}" height="${(b - a + 1) * px}" fill="#38c6d9"/>`));
    stamp.vents.forEach(([x, y]) => p.push(`<rect x="${x * px + 2}" y="${y * px + 2}" width="${px - 4}" height="${px - 4}" fill="#f5f5f5"/>`));
    p.push("</svg>");
    return p.join("");
  }
  // the rooms a stamp needs, in words ("Reactor 3x2, Weapon 2x2 x2")
  function needs(stamp) {
    const c = new Map();
    stamp.rooms.forEach((s) => { const k = `${slotLabel(s)} ${s[2]}x${s[3]}`; c.set(k, (c.get(k) || 0) + 1); });
    return [...c.entries()].map(([k, n]) => (n > 1 ? `${k} x${n}` : k)).join(", ");
  }

  return { normalize, plan, spots, fromSelection, svg, needs, clsOf };
})();
if (typeof module !== "undefined") module.exports = EditorStamps;
