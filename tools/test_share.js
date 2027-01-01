#!/usr/bin/env node
// Checks js/share.js (share links, search history) and js/overlays.js (layout overlays, Compare two layouts):
//   * share link round trip: payloadFrom -> encode -> decode -> importText -> LayoutIO.parse/match gives the layout's
//     own state (rooms in the engine's order, lifts, vents) and the same hull and room list, compressed and not,
//     for layouts the engine made on real top-100 hulls;
//   * broken links are refused with a plain message (cut off, changed characters, wrong version, a room off the
//     hull, a decompression bomb, too long);
//   * the history keeps the newest searches per hull, replaces a layout found again, and stays under its size cap
//     (also when the storage is full);
//   * armor coverage matches the engine's per-room armor counts and sweet spots; the overlays draw one cell per room;
//     the room matching of the diff pairs identical rooms by position (a swap of two Bedrooms is no move).
//     node tools/test_share.js          (runs python3 tools/test_layout_tools.py --dump first, about a minute)
//     node tools/test_share.js dump.json
"use strict";
const fs = require("fs"), vm = require("vm"), path = require("path"), os = require("os"), cp = require("child_process");
const ROOT = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");
const ctx = { console, TextEncoder, TextDecoder, CompressionStream, DecompressionStream, Blob, Response, btoa, atob, Uint8Array };
vm.createContext(ctx);
for (const f of ["js/util.js", "js/categories.js", "js/layoutio.js", "js/share.js", "js/overlays.js"]) vm.runInContext(read(f), ctx, { filename: f });
const { LayoutIO, catOf, Share, SearchHistory, Overlays } = vm.runInContext("({ LayoutIO, catOf, Share, SearchHistory, Overlays })", ctx);
const kindOf = (c) => catOf(c).kind, labelOf = (c) => catOf(c).label;

let fails = 0, checks = 0;
const ok = (c, msg) => { checks++; if (!c) { fails++; console.log("FAIL", msg); } };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

async function rejects(p, re, msg) {
  try { await p; ok(false, msg + ": accepted"); } catch (e) { ok(re.test(e.message), `${msg}: message "${e.message}"`); }
}

async function main() {
  let dumpFile = process.argv[2];
  if (!dumpFile) {
    dumpFile = path.join(os.tmpdir(), `share-${process.pid}.json`);
    cp.execFileSync("python3", [path.join(ROOT, "tools", "test_layout_tools.py"), "--dump", dumpFile], { stdio: ["ignore", "ignore", "inherit"] });
  }
  const dump = JSON.parse(fs.readFileSync(dumpFile, "utf8"));
  for (const d of dump) {
    const rows = d.rows.map((r, i) => Object.assign({ name: r.name, cat: r.cat, w: r.w, h: r.h, count: r.count, armor: r.armor || "" }, i % 3 === 0 ? { level: 7, short: "AB" } : {}));
    const l = d.layout;
    const want = { pos: l.state.pos, lifts: l.state.lifts, vents: l.state.vents };
    const p = Share.payloadFrom(l, rows, d.hull, d.ship, 45, labelOf);
    ok(p, `${d.ship}: payloadFrom failed`);
    if (!p) continue;
    for (const noZip of [false, true]) {
      const code = await Share.encode(p, noZip);
      ok(/^[zj][A-Za-z0-9_-]+$/.test(code), `${d.ship}: code not URL-safe`);
      const q = await Share.decode(code);
      ok(same(q.hull, d.hull) && q.name === d.ship && q.armor === 45, `${d.ship}: hull / name / armor not read back`);
      ok(same(q.rooms.map((r) => [r.name, r.cat, r.w, r.h, r.count, r.armor, r.level, r.short]), rows.filter((r) => r.count > 0).map((r) => [r.name, r.cat, r.w, r.h, r.count, r.armor, r.level, r.short])), `${d.ship}: room list not read back`);
      const parsed = LayoutIO.parse(Share.importText(q, labelOf));
      ok(!parsed.skipped.length, `${d.ship}: import text has lines Import does not read`);
      const m = LayoutIO.match(parsed, q.rooms, kindOf, labelOf);
      ok(m.ok && same(m.state, want), `${d.ship}: shared layout imports to another state (${m.problems.join(" ")})`);
      ok(Share.codeFrom("https://x.io/index.html#layout=" + code) === code && Share.codeFrom("#layout=" + code) === code, "codeFrom");
      if (!noZip) console.log(`${d.ship}: ${l.rooms.length} rooms, ${d.hull[0].length}x${d.hull.length} hull: link code ${code.length} characters (uncompressed ${(await Share.encode(p, true)).length})`);
    }
    // a layout whose rooms do not fit the given rows
    ok(Share.payloadFrom(l, rows.map((r, i) => (i ? r : Object.assign({}, r, { count: r.count + 1 }))), d.hull, d.ship, 45, labelOf) === null, "payloadFrom accepts a room list that does not match");
    // broken links
    const code = await Share.encode(p);
    await rejects(Share.decode(code.slice(0, Math.floor(code.length / 2))), /damaged|cut off/, `${d.ship}: cut-off link`);
    await rejects(Share.decode(code.slice(0, 20) + "!" + code.slice(21)), /characters/, "changed character");
    await rejects(Share.decode("q" + code.slice(1)), /not a layout link/, "unknown kind");
    await rejects(Share.decode(""), /no layout/, "empty");
    await rejects(Share.decode("z" + "A".repeat(Share.MAX_CODE)), /too long/, "too long");
    const bad = JSON.parse(JSON.stringify(p));
    bad.pos[0] = d.hull[0].length + 3;
    await rejects(Share.decode(await Share.encode(bad)), /outside its hull/, "room off the hull");
    const fewer = JSON.parse(JSON.stringify(p));
    fewer.pos.pop(); fewer.pos.pop();
    await rejects(Share.decode(await Share.encode(fewer)), /do not match/, "positions vs room list");
  }
  // version and bombs
  const enc = async (obj) => "j" + Buffer.from(JSON.stringify(obj)).toString("base64url");
  await rejects(Share.decode(await enc([9, "x"])), /newer version/, "newer version");
  await rejects(Share.decode(await enc({ a: 1 })), /not a layout link/, "not an array");
  const bomb = await (async () => {
    const big = new TextEncoder().encode("[" + "0,".repeat(400000) + "0]");
    const rd = new Blob([big]).stream().pipeThrough(new CompressionStream("deflate-raw"));
    return "z" + Buffer.from(await new Response(rd).arrayBuffer()).toString("base64url");
  })();
  await rejects(Share.decode(bomb), /far more/, "decompression bomb");
  ok(same(Share.unrleHull(Share.rleHull(["..xxx", "xxxxx", "rrx.."])), ["..xxx", "xxxxx", "rrx.."]), "hull RLE");
  try { Share.unrleHull("3x/2x"); ok(false, "uneven hull accepted"); } catch (e) { ok(/rectangle/.test(e.message), "uneven hull message"); }

  // search history
  const mem = (limit) => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { if (limit && v.length > limit) throw new Error("QuotaExceeded"); m.set(k, v); }, removeItem: (k) => m.delete(k) }; };
  const st = mem();
  const lay = dump[0].layout;
  const entry = (t, hull, k) => ({ t, hullKey: hull, hullName: hull, sig: hull + "s", scoreSig: "x", secs: 60, score: k, kind: "search", layout: Object.assign({}, lay, { state: { pos: [[k, 0]], lifts: [], vents: [] } }) });
  for (let i = 0; i < 12; i++) SearchHistory.add(st, entry(1000 + i, "A", i));
  for (let i = 0; i < 3; i++) SearchHistory.add(st, entry(2000 + i, "B", i));
  let h = SearchHistory.list(st);
  ok(h.filter((e) => e.hullKey === "A").length === SearchHistory.PER_HULL && h.filter((e) => e.hullKey === "B").length === 3, "history per-hull cap");
  ok(h[0].t === 2002 && h.filter((e) => e.hullKey === "A").every((e) => e.t >= 1004), "history keeps the newest");
  SearchHistory.add(st, entry(3000, "B", 1));                     // the same layout again: replaces the older entry
  h = SearchHistory.list(st);
  ok(h.filter((e) => e.hullKey === "B").length === 3 && h[0].t === 3000, "history: a layout found again replaces the old entry");
  SearchHistory.remove(st, 3000);
  ok(!SearchHistory.list(st).some((e) => e.t === 3000), "history remove");
  ok(JSON.stringify(SearchHistory.list(st)).length <= SearchHistory.MAX_BYTES, "history size cap");
  const small = mem(JSON.stringify(entry(0, "A", 0)).length * 3.5);   // storage that holds about 3 entries
  for (let i = 0; i < 6; i++) SearchHistory.add(small, entry(i, "H" + i, i));
  h = SearchHistory.list(small);
  ok(h.length >= 1 && h.length <= 3 && h[0].t === 5, `history with full storage keeps the newest (${h.length})`);
  const broken = mem();
  broken.setItem(SearchHistory.KEY, "{not json");
  ok(SearchHistory.list(broken).length === 0, "damaged history reads as empty");

  // overlays and diff
  for (const d of dump) {
    const l = d.layout;
    const cov = Overlays.armorCoverage(l);
    ok(cov.length === l.rooms.length, "coverage per room");
    l.rooms.forEach((r, i) => {
      if (!r.combat) return;
      ok(cov[i].n === r.armor, `${d.ship}: ${r.name} armor ${cov[i].n} != ${r.armor}`);
      // the ring count agrees with the engine's count where no extra-armor rule differs
      const ringN = Overlays.ring(r).filter(([x, y]) => l.armor.some((a) => a[0] === x && a[1] === y)).length;
      ok(ringN === r.armor, `${d.ship}: ${r.name}: ring count ${ringN} != engine ${r.armor}`);
      if (r.range) ok(cov[i].state === (r.armor < r.range[0] ? "under" : r.armor > r.range[1] ? "over" : "ok"), "coverage state");
    });
    const ov = Overlays.overlay(l, "armor");
    ok((ov.svg.match(/class="ovcell"/g) || []).length === l.rooms.length && ov.legend.length >= 3, "armor overlay: one cell per room");
    const fake = { rooms: l.rooms.map((r, i) => (r.combat || i % 2 ? { trip_avg: i ? 10 + i : null, trip_max: 20 + i, worst_to: l.rooms[0].name, detour: i * 3, cut: i === 0 ? 2 : 0 } : null)) };
    for (const k of ["walk", "cut"]) {
      const o = Overlays.overlay(l, k, fake);
      ok((o.svg.match(/class="ovcell"/g) || []).length === l.rooms.length && o.legend.length >= 2, `${k} overlay: one cell per room`);
      ok(!/undefined|NaN/.test(o.svg), `${k} overlay has undefined / NaN`);
    }
    ok(Overlays.overlay(l, "walk", null).svg === "", "walk overlay without details draws nothing");
    // diff: the same layout -> nothing moved; two identical rooms swapped -> no move; one room moved -> one arrow
    const d0 = Overlays.diff(l, l);
    ok(d0.moved.length === 0 && d0.same === l.rooms.length && !d0.liftsAdded.length, "diff of a layout with itself");
    const label = (r) => r.label || r.name.replace(/\s*#\d+$/, "");
    const twin = l.rooms.findIndex((r, i) => l.rooms.some((q, j) => j > i && label(q) === label(r) && q.w === r.w && q.h === r.h));
    if (twin >= 0) {
      const j = l.rooms.findIndex((q, k) => k > twin && label(q) === label(l.rooms[twin]) && q.w === l.rooms[twin].w && q.h === l.rooms[twin].h);
      const b = JSON.parse(JSON.stringify(l));
      [b.rooms[twin].x, b.rooms[j].x] = [l.rooms[j].x, l.rooms[twin].x];
      [b.rooms[twin].y, b.rooms[j].y] = [l.rooms[j].y, l.rooms[twin].y];
      ok(Overlays.diff(l, b).moved.length === 0, `${d.ship}: swapped identical rooms count as a move`);
    }
    const b = JSON.parse(JSON.stringify(l));
    b.rooms[0].x += 1;
    b.lifts = b.lifts.slice(1);
    const d1 = Overlays.diff(l, b);
    ok(d1.moved.length === 1 && d1.moved[0].name === l.rooms[0].name && same(d1.moved[0].from, [l.rooms[0].x, l.rooms[0].y]), "diff: one moved room");
    ok(d1.liftsRemoved.length === (l.lifts.length ? 1 : 0), "diff: removed lift");
    ok(/marker-end/.test(Overlays.diffSvg(b, d1)), "diff picture has the arrow");
  }
  console.log(fails ? `FAILED: ${fails} of ${checks}` : `OK (${checks} checks)`);
  process.exit(fails ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
