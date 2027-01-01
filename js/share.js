"use strict";
// Share links and search history (optimizer page). No page code here: tools/test_share.js checks it in node.
//
// Share link: the hull (grid rows, run-length coded, and its name), the room list and the layout (room positions,
// lifts, vents; armor and bonus rooms are placed by the engine) in the URL hash: #layout=<code>, where
// code = "z" + base64url(deflate-raw(JSON)) when the browser can compress (CompressionStream), else "j" + base64url(JSON).
//   payloadFrom(l, rows, hull, name, armor, labelOf)  the payload of a shown layout; rows = the room list it belongs to
//   encode(payload) -> Promise<code>     decode(code) -> Promise<payload> (Error with a plain message when broken)
//   importText(payload, labelOf)          the layout as Copy coordinates text, read back by Import a layout
//
// Search history: the best layout of each finished search, per hull, in localStorage (size-capped).
//   History.add(store, entry), History.list(store), History.remove(store, t)
const Share = (() => {
  const VERSION = 1;
  const MAX_CODE = 30000;          // longer codes are refused before decoding (no browser link is that long)
  const MAX_JSON = 200000;         // decompressed size limit (a broken or hostile code cannot blow up)
  const LINK_WARN = 8000;          // links longer than this may be cut off by chat apps and mail
  const norm = (s) => String(s || "").trim().replace(/\s+/g, " ").toLowerCase();

  // hull rows <-> "2.5x28./35x/..." (runs of the same tile: count then tile; a single tile has no count)
  function rleHull(rows) {
    return rows.map((r) => r.replace(/(.)\1*/g, (m, c) => (m.length > 1 ? m.length : "") + c)).join("/");
  }
  function unrleHull(s) {
    if (typeof s !== "string" || !/^[0-9xr./]+$/.test(s)) throw new Error("the hull in the link is not readable");
    const rows = s.split("/").map((r) => {
      let out = "";
      for (const m of r.matchAll(/(\d*)([xr.])/g)) {
        const n = m[1] ? +m[1] : 1;
        if (n > 400 || out.length + n > 400) throw new Error("the hull in the link is too big");
        out += m[2].repeat(n);
      }
      return out;
    });
    if (!rows.length || rows.length > 400 || !rows[0].length || !rows.every((r) => r.length === rows[0].length)) throw new Error("the hull in the link is not a rectangle");
    return rows;
  }

  // the shown layout as a payload: rows = the active room-list rows it belongs to ({name, cat, w, h, count, armor,
  // level, short}); each row's rooms in their #1, #2 ... order. null when the layout's rooms do not fit those rows.
  function payloadFrom(l, rows, hull, name, armor, labelOf) {
    const active = rows.filter((r) => (r.count || 0) > 0);
    const label = (r) => (r.label || String(r.name).replace(/\s*#\d+$/, ""));
    const num = (r) => { const m = /#(\d+)$/.exec(String(r.name)); return m ? +m[1] : 1; };
    const left = l.rooms.map((r, i) => ({ r, i }));
    const pos = [];
    for (const row of active) {
      const nm = norm(row.name || (labelOf ? labelOf(row.cat) : row.cat));
      const mine = left.filter(({ r }) => norm(label(r)) === nm && r.w === row.w && r.h === row.h).sort((a, b) => num(a.r) - num(b.r) || a.i - b.i).slice(0, row.count);
      if (mine.length !== row.count) return null;
      mine.forEach((m) => { pos.push(m.r.x, m.r.y); left.splice(left.indexOf(m), 1); });
    }
    if (left.length) return null;
    const roomRows = active.map((r) => {
      const a = [String(r.name || ""), String(r.cat || ""), r.w, r.h, r.count, String(r.armor || ""), r.level == null ? "" : r.level, String(r.short || "")];
      while (a.length > 5 && (a[a.length - 1] === "" || a[a.length - 1] == null)) a.pop();
      return a;
    });
    return {
      v: VERSION, name: String(name || ""), hull: hull.slice(), rooms: roomRows.map(rowObj), pos,
      lifts: l.lifts.map((x) => [x[0], x[1], x[2]]), vents: l.vents.map((v) => [v[0], v[1]]), armor: armor == null ? null : Math.round(armor),
      score: typeof (l.final_score ?? l.score) === "number" ? Math.round((l.final_score ?? l.score) * 10) / 10 : null,
    };
  }
  const rowObj = (a) => {
    const o = { name: a[0], cat: a[1], w: a[2], h: a[3], count: a[4], armor: a[5] || "" };
    if (a[6] !== undefined && a[6] !== "") o.level = a[6];
    if (a[7]) o.short = a[7];
    return o;
  };
  function compact(p) {
    const rows = p.rooms.map((r) => {
      const a = [r.name, r.cat, r.w, r.h, r.count, r.armor || "", r.level == null ? "" : r.level, r.short || ""];
      while (a.length > 5 && a[a.length - 1] === "") a.pop();
      return a;
    });
    return [VERSION, p.name || "", rleHull(p.hull), rows, p.pos, p.lifts.flat(), p.vents.flat(), p.armor == null ? -1 : p.armor, p.score == null ? null : p.score];
  }
  const int = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
  // the room-list rows of a link, checked (each row [name, cat, w, h, count, armor, level, short])
  function readRows(rows) {
    if (!Array.isArray(rows) || !rows.length || rows.length > 120) throw new Error("the room list in the link is not readable");
    return rows.map((r) => {
      if (!Array.isArray(r) || typeof r[0] !== "string" || typeof r[1] !== "string" || !int(r[2], 1, 20) || !int(r[3], 1, 20) || !int(r[4], 1, 99) || r[0].length > 80 || r[1].length > 30 || /[\u0000-\u001f\u007f]/.test(r[0] + r[1])) throw new Error("the room list in the link is not readable");
      if (r[5] != null && (typeof r[5] !== "string" || !/^(\s*\d+\s*-\s*\d+\s*)?$/.test(r[5]))) throw new Error("a room's armor sweet spot in the link is not readable");
      if (r[6] != null && r[6] !== "" && !int(r[6], 0, 99)) throw new Error("a room level in the link is not readable");
      if (r[7] != null && (typeof r[7] !== "string" || r[7].length > 8)) throw new Error("a room label in the link is not readable");
      return rowObj(r);
    });
  }
  function expand(a) {
    if (!Array.isArray(a) || a[0] !== VERSION) throw new Error(Array.isArray(a) && typeof a[0] === "number" && a[0] > VERSION ? "the link was made by a newer version of this page" : "the link is not a layout link from this page");
    const [, name, hullS, rows, pos, lifts, vents, armor, score] = a;
    const hull = unrleHull(hullS);
    const W = hull[0].length, H = hull.length;
    const rooms = readRows(rows);
    const n = rooms.reduce((s, r) => s + r.count, 0);
    const coords = (v, k) => Array.isArray(v) && v.length % k === 0 && v.every((x) => int(x, 0, 400));
    if (!coords(pos, 2) || pos.length !== 2 * n) throw new Error("the room positions in the link do not match its room list");
    if (!coords(lifts, 3) || lifts.length > 3 * 60) throw new Error("the lifts in the link are not readable");
    if (!coords(vents, 2) || vents.length > 2 * 200) throw new Error("the vents in the link are not readable");
    for (let i = 0; i < pos.length; i += 2) if (pos[i] >= W || pos[i + 1] >= H) throw new Error("a room in the link lies outside its hull");
    const L = [];
    for (let i = 0; i < lifts.length; i += 3) L.push([lifts[i], Math.min(lifts[i + 1], lifts[i + 2]), Math.max(lifts[i + 1], lifts[i + 2])]);
    const V = [];
    for (let i = 0; i < vents.length; i += 2) V.push([vents[i], vents[i + 1]]);
    return { v: VERSION, name: typeof name === "string" ? name.replace(/[\u0000-\u001f\u007f]+/g, " ").slice(0, 120) : "", hull, rooms, pos, lifts: L, vents: V,
      armor: int(armor, 0, 2000) ? armor : null, score: typeof score === "number" && isFinite(score) ? score : null };
  }

  // base64url of bytes and back
  function b64(bytes) {
    let s = "";
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }
  function unb64(s) {
    if (!/^[A-Za-z0-9_-]*$/.test(s)) throw new Error("the link has characters that do not belong in it (was it cut off or changed?)");
    let t = s.replace(/-/g, "+").replace(/_/g, "/");
    while (t.length % 4) t += "=";
    let bin;
    try { bin = atob(t); } catch (e) { throw new Error("the link is damaged (was it cut off?)"); }
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  const canZip = () => typeof CompressionStream === "function" && typeof DecompressionStream === "function";
  async function pipe(bytes, stream, limit) {
    const reader = new Blob([bytes]).stream().pipeThrough(stream).getReader();
    const parts = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (limit && size > limit) { reader.cancel().catch(() => {}); throw new Error("the link holds far more than a layout"); }
      parts.push(value);
    }
    const out = new Uint8Array(size);
    let k = 0;
    parts.forEach((p) => { out.set(p, k); k += p.length; });
    return out;
  }
  async function encode(payload, noZip) {
    const json = new TextEncoder().encode(JSON.stringify(compact(payload)));
    if (!noZip && canZip()) return "z" + b64(await pipe(json, new CompressionStream("deflate-raw")));
    return "j" + b64(json);
  }
  async function decodeArray(code) {
    code = String(code || "").trim();
    if (!code) throw new Error("the link has no layout in it");
    if (code.length > MAX_CODE) throw new Error(`the link is too long (${code.length} characters)`);
    const kind = code[0], bytes = unb64(code.slice(1));
    let json;
    if (kind === "z") {
      if (!canZip()) throw new Error("this browser cannot read compressed links; open it in a newer browser");
      try { json = await pipe(bytes, new DecompressionStream("deflate-raw"), MAX_JSON); }
      catch (e) { throw new Error(/far more/.test(e.message) ? e.message : "the link is damaged (was it cut off?)"); }
    } else if (kind === "j") {
      if (bytes.length > MAX_JSON) throw new Error("the link holds far more than a layout");
      json = bytes;
    } else throw new Error("the link is not a layout link from this page");
    try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(json)); } catch (e) { throw new Error("the link is damaged (was it cut off?)"); }
  }
  async function decode(code) { return expand(await decodeArray(code)); }
  // Room-list link (Top 100 page, Room list planner): a hull and a room list without a layout, #rooms=<code>; the
  // optimizer takes them as its hull and room list. Same code format as a layout link, array [VERSION, name, hull,
  // rows, armor, "rooms"].
  async function encodeRooms(p, noZip) {
    const rows = p.rooms.map((r) => {
      const a = [r.name, r.cat, r.w, r.h, r.count, r.armor || "", r.level == null ? "" : r.level, r.short || ""];
      while (a.length > 5 && a[a.length - 1] === "") a.pop();
      return a;
    });
    const json = new TextEncoder().encode(JSON.stringify([VERSION, p.name || "", rleHull(p.hull), rows, p.armor == null ? -1 : p.armor, "rooms"]));
    if (!noZip && canZip()) return "z" + b64(await pipe(json, new CompressionStream("deflate-raw")));
    return "j" + b64(json);
  }
  async function decodeRooms(code) {
    const a = await decodeArray(code);
    if (!Array.isArray(a) || a[0] !== VERSION || a[5] !== "rooms") throw new Error("the link is not a room-list link from this page");
    const [, name, hullS, rows, armor] = a;
    return { v: VERSION, name: typeof name === "string" ? name.replace(/[\u0000-\u001f\u007f]+/g, " ").slice(0, 120) : "", hull: unrleHull(hullS),
      rooms: readRows(rows), armor: int(armor, 0, 2000) ? armor : null };
  }
  function roomsCodeFrom(s) {
    const m = /(?:^|[#&?])rooms=([^&#\s]*)/.exec(String(s || ""));
    return m ? decodeURIComponent(m[1]) : null;
  }

  // the code from a page URL or hash ("...#layout=z...", "#layout=z...", or the bare code)
  function codeFrom(s) {
    const m = /(?:^|[#&?])layout=([^&#\s]*)/.exec(String(s || ""));
    return m ? decodeURIComponent(m[1]) : null;
  }

  // the payload as the text Copy coordinates gives (Import a layout reads it back): rooms numbered per row
  function importText(p, labelOf) {
    const lines = [];
    let k = 0;
    p.rooms.forEach((r) => {
      const nm = r.name || (labelOf ? labelOf(r.cat) : r.cat) || "Room";
      const cl = labelOf ? labelOf(r.cat) : "";
      for (let j = 1; j <= r.count; j++, k += 2) lines.push(`${nm}${r.count > 1 ? " #" + j : ""}${cl ? " [" + cl + "]" : ""} (${r.w}x${r.h}) -> ${p.pos[k]}, ${p.pos[k + 1]}`);
    });
    p.lifts.forEach(([x, a, b]) => lines.push(`Lift column x=${x}: y ${a}-${b}`));
    p.vents.forEach(([x, y]) => lines.push(`Vent (1x1) -> ${x}, ${y}`));
    return lines.join("\n");
  }
  return { encode, decode, codeFrom, encodeRooms, decodeRooms, roomsCodeFrom, payloadFrom, importText, rleHull, unrleHull, canZip, LINK_WARN, MAX_CODE };
})();

// ---------------------------------------------------------------- search history
const SearchHistory = (() => {
  const KEY = "shipOptimizerHistory.v1";
  const PER_HULL = 8;               // searches kept per hull
  const MAX_BYTES = 1500000;        // whole history (characters of JSON); oldest entries go first
  const MAX_HULLS = 12;
  function read(store) {
    try { const v = JSON.parse(store.getItem(KEY) || "[]"); return Array.isArray(v) ? v.filter(ok) : []; } catch (e) { return []; }
  }
  const ok = (e) => e && typeof e === "object" && typeof e.t === "number" && typeof e.hullKey === "string" && e.layout && typeof e.layout === "object" && typeof e.score === "number";
  // keep the newest PER_HULL per hull, the newest MAX_HULLS hulls, then cut the oldest until it fits
  function trim(list) {
    list = list.slice().sort((a, b) => b.t - a.t);
    const per = new Map();
    list = list.filter((e) => { const n = (per.get(e.hullKey) || 0) + 1; per.set(e.hullKey, n); return n <= PER_HULL; });
    const hulls = [...new Set(list.map((e) => e.hullKey))].slice(0, MAX_HULLS);
    list = list.filter((e) => hulls.includes(e.hullKey));
    let text = JSON.stringify(list);
    while (list.length > 1 && text.length > MAX_BYTES) { list.pop(); text = JSON.stringify(list); }
    return { list, text };
  }
  function write(store, list) {
    let { list: kept, text } = trim(list);
    for (;;) {
      try { store.setItem(KEY, text); return kept; } catch (e) {
        if (kept.length <= 1) { try { store.removeItem(KEY); } catch (x) { /* blocked */ } return []; }
        kept = kept.slice(0, Math.ceil(kept.length / 2));       // storage full: keep the newer half
        text = JSON.stringify(kept);
      }
    }
  }
  // entry: {t, hullKey, hullName, sig, scoreSig, secs, score, kind, cores, hull: rows, rooms: rows, layout}
  // the same layout found again for the same setup replaces the older entry
  function add(store, entry) {
    const same = (e) => e.sig === entry.sig && e.layout && entry.layout && JSON.stringify(e.layout.state) === JSON.stringify(entry.layout.state);
    return write(store, [entry].concat(read(store).filter((e) => !same(e))));
  }
  const list = (store) => read(store).sort((a, b) => b.t - a.t);
  function remove(store, t) { return write(store, read(store).filter((e) => e.t !== t)); }
  function clear(store) { try { store.removeItem(KEY); } catch (e) { /* blocked */ } }
  return { add, list, remove, clear, KEY, PER_HULL, MAX_BYTES };
})();
if (typeof module !== "undefined") module.exports = { Share, SearchHistory };
