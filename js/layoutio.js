"use strict";
// Layout text in and out (optimizer page, "Copy coordinates" and "Import a layout"):
//   coordsText(layout)     the text Copy coordinates puts on the clipboard
//   parse(text)            that text (or the JSON of Download layout) back into rooms, lifts, vents and armor;
//                          also takes small variations (no [type], no (WxH), "at" / ":" / "=" instead of "->", ...)
//   match(parsed, rows)    put the pasted rooms in the engine's room order for the current room list: the state
//                          {pos, lifts, vents} the engine scores, or what does not match (unknown rooms, counts)
//   roomListFrom(parsed)   a room list that matches the pasted layout (to replace the current one)
// No page code here: tools/test_layoutio.js checks it in node (coordsText -> parse -> match gives the same state).
const LayoutIO = (() => {
  const KINDS = ["priority", "combat", "noncombat", "resource"];
  const isBonus2x2 = (r) => r.w === 2 && r.h === 2;

  function coordsText(l) {
    const lines = l.rooms.map((r) => `${r.name}${r.catLabel ? " [" + r.catLabel + "]" : ""} (${r.w}x${r.h}) -> ${r.x}, ${r.y}`);
    l.bonus.forEach((r) => lines.push(`${/\d+x\d+$/.test(r.name) ? r.name : `${r.name} (${r.w}x${r.h})`} -> ${r.x}, ${r.y}`));
    if (l.bonus.length) { const n2 = l.bonus.filter(isBonus2x2).length; lines.push(`Bonus rooms: ${l.bonus.length - n2} 3x2, ${n2} 2x2`); }
    l.lifts.forEach(([x, y0, y1]) => lines.push(`Lift column x=${x}: y ${y0}-${y1}`));
    l.vents.forEach(([x, y]) => lines.push(`Vent (1x1) -> ${x}, ${y}`));
    lines.push(`Armor (${l.armor.length}): ` + l.armor.map(([x, y]) => `(${x},${y})`).join(" "));
    return lines.join("\n");
  }

  const norm = (s) => String(s || "").trim().replace(/\s+/g, " ").toLowerCase();
  // "Bedroom #3" -> ["Bedroom", 3]
  function splitName(name) {
    const m = /^(.*?)\s*#\s*(\d+)$/.exec(String(name).trim());
    return m ? [m[1].trim(), +m[2]] : [String(name).trim(), null];
  }
  // a coordinate pair at the end of a line: "-> 4, 7", "at (4,7)", ": 4 7", "= x 4 y 7"
  const XY = /(?:->|=>|→|:|=|\bat\b|@)\s*\(?\s*(?:x\s*=?\s*)?(-?\d+)\s*[, ]\s*(?:y\s*=?\s*)?(-?\d+)\s*\)?\s*$/i;

  function parseJson(o) {
    const L = o && o.layout ? o.layout : o;
    if (!L || !Array.isArray(L.rooms)) return null;
    const out = { rooms: [], bonus: [], lifts: [], vents: [], armor: [], skipped: [], format: "json" };
    L.rooms.forEach((r, i) => {
      const [lab, n] = splitName(r.name || r.label || "Room");
      const label = r.label || lab;
      out.rooms.push({ name: String(r.name || label), label, n, catLabel: r.catLabel || "", cat: r.cat || "", w: +r.w, h: +r.h, x: +r.x, y: +r.y, line: i + 1 });
    });
    (L.bonus || []).forEach((r) => out.bonus.push({ w: +r.w, h: +r.h, x: +r.x, y: +r.y }));
    (L.lifts || []).forEach((l) => out.lifts.push([+l[0], Math.min(+l[1], +l[2]), Math.max(+l[1], +l[2])]));
    (L.vents || []).forEach((v) => out.vents.push([+v[0], +v[1]]));
    (L.armor || []).forEach((a) => out.armor.push([+a[0], +a[1]]));
    return out;
  }

  function parse(text) {
    text = String(text || "");
    const t = text.trim();
    if (t.startsWith("{")) {
      try { const j = parseJson(JSON.parse(t)); if (j) return j; } catch (e) { /* not JSON: read it as text */ }
    }
    const out = { rooms: [], bonus: [], lifts: [], vents: [], armor: [], skipped: [], format: "text" };
    text.split(/\r?\n/).forEach((raw, i) => {
      // whitespace runs become one space first: the patterns below then stay linear on any line
      const line = raw.replace(/\s+/g, " ").replace(/^ ?(?:[-*•]|\d+[.)]) /, "").trim();     // list bullets
      if (!line || /^(#|\/\/)/.test(line)) return;
      const skip = (why) => out.skipped.push({ line: i + 1, text: raw.trim().slice(0, 200), why });
      if (line.length > 4000 && !/^armou?r\b/i.test(line)) { skip("line too long"); return; }
      let m;
      if (/^bonus rooms?\s*:/i.test(line)) return;                         // "Bonus rooms: 2 3x2, 1 2x2" (a summary)
      if (/^armou?r\b/i.test(line)) {                                       // "Armor (45): (3,4) (4,4) ..."
        const body = line.replace(/^armou?r\s*(\(\s*\d+\s*\))?\s*:?/i, "");
        for (const p of body.matchAll(/\(?\s*(-?\d+)\s*,\s*(-?\d+)\s*\)?/g)) out.armor.push([+p[1], +p[2]]);
        return;
      }
      if (/^lift\b/i.test(line)) {                                          // "Lift column x=5: y 2-7"
        m = /x ?=? ?(-?\d+)[^\d-]+?y ?=? ?(-?\d+) ?(?:-|–|to|\.\.) ?(-?\d+)/i.exec(line) ||
          /(-?\d+) ?[, ] ?(-?\d+) ?(?:-|–|to|\.\.) ?(-?\d+)$/i.exec(line);  // "Lift -> 5, 2-7"
        if (m) { out.lifts.push([+m[1], Math.min(+m[2], +m[3]), Math.max(+m[2], +m[3])]); return; }
        // not a lift column: a room whose name starts with "Lift" ("Lift Room (2x2) -> 3, 4") is read below
        if (!XY.exec(line)) { skip("a lift needs a column and a y range, e.g. \"Lift column x=5: y 2-7\""); return; }
      }
      if (/^(service )?vents?\b/i.test(line)) {
        // "Vent (1x1) -> 9, 3", "Vent: 9, 3", "Vent 9, 3": exactly two numbers after the word (and the size)
        const tail = line.replace(/^(service )?vents? ?(\( ?1 ?[x×] ?1 ?\))?/i, "");
        m = XY.exec(tail) || /^ ?\(? ?(-?\d+) ?, ?(-?\d+) ?\)?$/.exec(tail);
        if (m && (tail.match(/-?\d+/g) || []).length === 2) { out.vents.push([+m[1], +m[2]]); return; }
        skip("a vent needs one x, y position, e.g. \"Vent (1x1) -> 9, 3\"");
        return;
      }
      m = XY.exec(line);
      if (!m) {
        skip(/(?:->|=>|→|:|=|\bat\b|@) ?\(? ?-?\d+ ?[, ] ?-?\d+ ?[, ] ?-?\d+/.test(line) ? "more than two numbers for the position" : "no x, y position at the end, e.g. \"-> 4, 7\"");
        return;
      }
      const x = +m[1], y = +m[2];
      let head = line.slice(0, m.index).trim();
      let w = null, h = null, catLabel = "";
      const sz = /\s*\(?\s*(\d+)\s*[x×]\s*(\d+)\s*\)?\s*$/i.exec(head);       // "(3x2)" (or a bare 3x2 at the end)
      if (sz && (sz[0].includes("(") || /^bonus/i.test(head) || sz.index > 0)) {
        w = +sz[1]; h = +sz[2]; head = head.slice(0, sz.index).trim();
      }
      const ct = /\s*\[([^\]]*)\]\s*$/.exec(head);                           // "[Reactor]"
      if (ct) { catLabel = ct[1].trim(); head = head.slice(0, ct.index).trim(); }
      if (/^bonus room\b/i.test(head)) {
        const bs = /(\d+)\s*x\s*(\d+)/i.exec(head);
        out.bonus.push({ w: w || (bs ? +bs[1] : 3), h: h || (bs ? +bs[2] : 2), x, y });
        return;
      }
      if (!head) { skip(w != null ? "no room name before the size" : "no room name"); return; }
      if (/^\(? ?\d+ ?[x×] ?\d+ ?\)?$/i.test(head)) { skip("no room name before the size"); return; }
      const [label, n] = splitName(head);
      out.rooms.push({ name: head, label, n, catLabel, cat: "", w, h, x, y, line: i + 1 });
    });
    return out;
  }

  // rows: the page's room list [{name, cat, w, h, count}], kindOf(cat) -> kind, labelOf(cat) -> category label.
  // Returns {state, problems, unknown, counts, ok}: state = {pos, lifts, vents} in the engine's room order (priority,
  // combat, non-combat, resource; each kind in list order, each row `count` times) when every room is matched.
  function match(parsed, rows, kindOf, labelOf) {
    const active = rows.map((r, i) => ({ r, i })).filter(({ r }) => (r.count || 0) > 0);
    const order = [];
    KINDS.forEach((k) => active.filter(({ r }) => kindOf(r.cat) === k).forEach((a) => order.push(a)));
    const rowName = (r) => norm(r.name || labelOf(r.cat));
    const byRow = new Map(order.map((a) => [a.i, []]));
    const problems = [], unknown = [];
    const left = [];
    const sizeOk = (p, r) => (p.w == null || p.w === r.w) && (p.h == null || p.h === r.h);
    // 1) same name and size; lines that give their size first, so lines without one only take what is left
    const sized = parsed.rooms.filter((p) => p.w != null).concat(parsed.rooms.filter((p) => p.w == null));
    sized.forEach((p) => {
      const cands = order.filter(({ r }) => rowName(r) === norm(p.label) && sizeOk(p, r));
      // no size given: fine while the rows still open for that name all have one size; else ask for it
      const open = [...new Set(cands.filter(({ r, i }) => byRow.get(i).length < r.count).map(({ r }) => r.w + "x" + r.h))];
      if (p.w == null && open.length > 1) {
        problems.push(`"${p.name}" has no size, and the room list has it in ${open.join(" and ")}: add the size, e.g. "${p.name} (${open[0]}) -> ...".`);
        return;
      }
      const free = cands.find(({ r, i }) => byRow.get(i).length < r.count) || cands[0];
      if (free) byRow.get(free.i).push(p); else left.push(p);
    });
    // 2) a room renamed in one place: same type and size, in a row that still has room
    left.forEach((p) => {
      const cl = norm(p.catLabel || p.cat);
      const a = cl && p.w != null && order.find(({ r, i }) => (norm(labelOf(r.cat)) === cl || norm(r.cat) === cl) && r.w === p.w && r.h === p.h && byRow.get(i).length < r.count);
      if (a) { byRow.get(a.i).push(p); p.byType = true; } else unknown.push(p);
    });
    unknown.forEach((p) => problems.push(`"${p.name}"` + (p.w != null ? ` (${p.w}x${p.h})` : "") + ` is not in the room list` +
      (p.w != null && order.some(({ r }) => rowName(r) === norm(p.label)) ? " in that size" : "") + "."));
    const counts = [];
    order.forEach(({ r, i }) => {
      const got = byRow.get(i).length;
      if (got !== r.count) counts.push({ name: `${r.name || labelOf(r.cat)} (${r.w}x${r.h})`, want: r.count, got });
    });
    counts.forEach((c) => problems.push(`The room list has ${c.want} x ${c.name}, the layout ${c.got}.`));
    if (problems.length) return { ok: false, state: null, problems, unknown, counts };
    const pos = [], duplicates = [];
    order.forEach(({ i }) => {
      const list = byRow.get(i).slice().sort((a, b) => (a.n ?? 1e9) - (b.n ?? 1e9) || a.line - b.line);
      list.forEach((p, k) => {
        pos.push([p.x, p.y]);
        // the same number twice ("Bedroom #1" on two lines): both are kept (the numbers only set the order), but say so
        if (k && p.n != null && p.n === list[k - 1].n) duplicates.push(`${p.name} (lines ${list[k - 1].line} and ${p.line})`);
      });
    });
    return { ok: true, state: { pos, lifts: parsed.lifts.map((l) => l.slice()), vents: parsed.vents.map((v) => v.slice()) }, problems: [], unknown: [], counts: [],
      renamed: parsed.rooms.filter((p) => p.byType).map((p) => p.name), duplicates };
  }

  // A room list for the pasted layout: one row per room name and size, its type from the [type] label (or
  // catFor(name) for game rooms, else "combat"); armor sweet spot, short label and level kept from the current
  // list's row of the same name and size. Returns {rows, guessed: names whose type was guessed}.
  function roomListFrom(parsed, current, catFromLabel, catFor) {
    const rows = [], guessed = [], missingSize = [];
    const key = (n, w, h) => [norm(n), w, h].join("|");
    const map = new Map();
    parsed.rooms.forEach((p) => {
      let w = p.w, h = p.h;
      const old = current.find((r) => norm(r.name) === norm(p.label) && (w == null || (r.w === w && r.h === h)));
      if (w == null) { if (old) { w = old.w; h = old.h; } else { missingSize.push(p.name); return; } }
      const k = key(p.label, w, h);
      if (map.has(k)) { map.get(k).count++; return; }
      let cat = (p.cat && catFromLabel(p.cat, true)) || (p.catLabel && catFromLabel(p.catLabel)) || (old && old.cat) || catFor(p.label);
      if (!cat) { cat = "combat"; guessed.push(p.label); }
      const row = { name: p.label, cat, w, h, count: 1, armor: old ? old.armor || "" : "" };
      if (old && old.short) row.short = old.short;
      if (old && old.level != null) row.level = old.level;
      map.set(k, row);
      rows.push(row);
    });
    return { rows, guessed, missingSize };
  }

  // Is this a layout the page can draw (a stored tab or search result, possibly from an older page or edited by hand)?
  // Checks every field renderLayout, layoutSvg and the compare table read. Returns null when fine, else what is wrong.
  const num = (v) => typeof v === "number" && isFinite(v);
  const pair = (a) => Array.isArray(a) && a.length >= 2 && num(a[0]) && num(a[1]);
  const box = (r) => r && typeof r === "object" && num(r.x) && num(r.y) && num(r.w) && num(r.h) && r.w > 0 && r.h > 0 && typeof r.name === "string";
  const STAT_NUMS = ["avg_travel", "corner_travel_max", "corner_travel_avg", "unreachable_pairs", "lifts", "vents", "vents_unlinked", "armor_tiles",
    "armor_touching_no_room", "combat_rooms_without_armor", "priority_rooms_without_armor", "sweet_spot_shortfall", "sweet_spot_excess",
    "unused_open_tiles", "priority_spread"];
  function layoutProblem(l) {
    if (!l || typeof l !== "object") return "not a layout";
    if (!num(l.score)) return "no score";
    if (!num(l.width) || !num(l.height) || l.width < 1 || l.height < 1 || l.width > 400 || l.height > 400) return "no size";
    if (!Array.isArray(l.grid) || l.grid.length !== l.height || !l.grid.every((r) => typeof r === "string")) return "no grid";
    if (!Array.isArray(l.rooms) || !l.rooms.length || !l.rooms.every(box)) return "bad rooms";
    if (!Array.isArray(l.bonus) || !l.bonus.every(box)) return "bad bonus rooms";
    if (!Array.isArray(l.lifts) || !l.lifts.every((x) => Array.isArray(x) && x.length >= 3 && num(x[0]) && num(x[1]) && num(x[2]))) return "bad lifts";
    if (!Array.isArray(l.vents) || !l.vents.every(pair)) return "bad vents";
    if (!Array.isArray(l.armor) || !l.armor.every(pair)) return "bad armor";
    if (l.resource_tiles != null && !(Array.isArray(l.resource_tiles) && l.resource_tiles.every(pair))) return "bad resource tiles";
    if (l.combat_center != null && !pair(l.combat_center)) return "bad combat middle";
    const s = l.stats;
    if (!s || typeof s !== "object") return "no statistics";
    const miss = STAT_NUMS.find((k) => !num(s[k]));
    if (miss) return "statistics without " + miss;
    if (!s.lift_usage || typeof s.lift_usage !== "object") return "statistics without lift_usage";
    if (l.final_score != null && !num(l.final_score)) return "bad final score";
    return null;
  }

  return { coordsText, parse, match, roomListFrom, splitName, layoutProblem };
})();
if (typeof module !== "undefined") module.exports = LayoutIO;
