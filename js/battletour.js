"use strict";
// Ship vs ship: round-robin tournament between many ships (the page part is js/battlelab.js; the fights run in
// js/battleworker.js). No page code here, so tools/test_battle.js checks it in node:
//   pairs(n)                        every pair [i, j] with i < j (each pair fights once; j vs i is 1 - the share)
//   playPair(ships, i, j, n, seed)  one pair: {i, j, n, pA} (pA = ship i's win share over n fights)
//   table(count, results)           {P, N}: P[i][j] = ship i's win share against j, N[i][j] = fights (diagonal null)
//   ratings(P, N)                   Elo-style ratings from a Bradley-Terry fit: {elo, se} (mean 1500, 1 sd in Elo)
//   standings(P, N)                 one row per ship, best first: matchups won / lost / even, fight win share +- its
//                                   binomial error, rating +- its error
//   lopsided(P, N, k) / surprises(P, N, elo, k)   the most one-sided pairs, and pairs the ratings get most wrong
//   csv(names, rows, P)             standings and the head-to-head matrix as CSV text
//   ownLayouts(storage)             the user's own layouts kept by the optimizer page in this browser (own tabs,
//                                   project tabs, search history), as [{key, group, label, layout}]
const BattleTour = (() => {
  const BM = typeof BattleModel !== "undefined" ? BattleModel : require("./battle.js");
  const ELO = 400 / Math.LN10;      // Elo points per unit of log strength

  function pairs(n) {
    const out = [];
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) out.push([i, j]);
    return out;
  }
  // a fixed seed per pair (by the ships' ids), so a re-run gives the same table
  function pairSeed(a, b, seed) {
    let h = 2166136261 ^ (seed >>> 0);
    for (const c of a.id + "|" + b.id) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
    return h >>> 0;
  }
  function playPair(ships, i, j, n, seed) {
    const r = BM.duel(ships[i], ships[j], n, pairSeed(ships[i], ships[j], seed || 0));
    return { i, j, n, pA: r.pA };
  }
  function table(count, results) {
    const P = [], N = [];
    for (let i = 0; i < count; i++) { P.push(new Array(count).fill(null)); N.push(new Array(count).fill(0)); }
    for (const r of results) {
      P[r.i][r.j] = r.pA; P[r.j][r.i] = 1 - r.pA;
      N[r.i][r.j] = N[r.j][r.i] = r.n;
    }
    return { P, N };
  }
  // Bradley-Terry (Elo's model: P(i beats j) = s_i / (s_i + s_j)), fitted by the MM algorithm on fight wins
  // (draws count half). Each ship also plays PRIOR fights against a 1500-rated ghost and wins half, so a ship that won
  // every fight gets a high finite rating. se: from the fit's information sum_j n p (1 - p) (fight-count noise only).
  const PRIOR = 2;
  function ratings(P, N) {
    const n = P.length, s = new Array(n).fill(1);
    const W = P.map((row, i) => row.reduce((t, p, j) => t + (p == null ? 0 : p * N[i][j]), 0) + PRIOR / 2);
    for (let it = 0; it < 300; it++) {
      let change = 0;
      for (let i = 0; i < n; i++) {
        let d = PRIOR / (s[i] + 1);
        for (let j = 0; j < n; j++) if (P[i][j] != null && N[i][j]) d += N[i][j] / (s[i] + s[j]);
        const v = W[i] / d;
        change = Math.max(change, Math.abs(Math.log(v / s[i])));
        s[i] = v;
      }
      if (change < 1e-7) break;
    }
    const elo = s.map((v) => 1500 + ELO * Math.log(v));
    const mean = elo.reduce((t, v) => t + v, 0) / (n || 1);
    const se = s.map((v, i) => {
      let info = PRIOR * v / ((v + 1) * (v + 1));
      for (let j = 0; j < n; j++) if (P[i][j] != null && N[i][j]) { const q = v / (v + s[j]); info += N[i][j] * q * (1 - q); }
      return ELO / Math.sqrt(info);
    });
    return { elo: elo.map((v) => v - mean + 1500), se };
  }
  // expected share of ship i against j from the ratings
  const expect = (ei, ej) => 1 / (1 + Math.pow(10, (ej - ei) / 400));
  const EVEN = 0.02;                // a pair within 2 points of 50% counts as even
  function standings(P, N) {
    const { elo, se } = ratings(P, N);
    const rows = P.map((row, i) => {
      let won = 0, lost = 0, even = 0, fights = 0, wins = 0, varSum = 0;
      row.forEach((p, j) => {
        if (p == null || !N[i][j]) return;
        if (Math.abs(p - 0.5) <= EVEN) even++; else if (p > 0.5) won++; else lost++;
        fights += N[i][j]; wins += p * N[i][j]; varSum += N[i][j] * p * (1 - p);
      });
      const share = fights ? wins / fights : null;
      return { i, won, lost, even, fights, share, shareErr: fights ? 1.96 * Math.sqrt(varSum + 0.25) / fights : null,
        elo: elo[i], eloErr: 1.96 * se[i] };
    });
    rows.sort((a, b) => b.elo - a.elo || a.i - b.i);
    rows.forEach((r, k) => { r.place = k + 1; });
    return rows;
  }
  function lopsided(P, N, k) {
    const out = [];
    for (let i = 0; i < P.length; i++) for (let j = i + 1; j < P.length; j++) {
      if (P[i][j] == null) continue;
      const [w, l] = P[i][j] >= 0.5 ? [i, j] : [j, i];
      out.push({ w, l, p: P[w][l], n: N[i][j], err: binomErr(P[w][l], N[i][j]) });
    }
    return out.sort((a, b) => b.p - a.p || a.w - b.w).slice(0, k || 10);
  }
  // pairs whose result is furthest from what the two ratings predict (rock-paper-scissors match-ups)
  function surprises(P, N, elo, k) {
    const out = [];
    for (let i = 0; i < P.length; i++) for (let j = i + 1; j < P.length; j++) {
      if (P[i][j] == null) continue;
      const e = expect(elo[i], elo[j]);
      const [a, b] = P[i][j] - e >= 0 ? [i, j] : [j, i];      // a did better than expected
      out.push({ a, b, p: P[a][b], expected: a === i ? e : 1 - e, gap: Math.abs(P[i][j] - e), err: binomErr(P[i][j], N[i][j]) });
    }
    return out.filter((x) => x.gap > x.err).sort((x, y) => y.gap - x.gap).slice(0, k || 8);
  }
  // 95% range of a win share p measured over n fights (normal approximation of the binomial error)
  const binomErr = (p, n) => (n > 0 ? 1.96 * Math.sqrt(Math.max(p * (1 - p), 0.25 / n) / n) : 1);

  // CSV: spreadsheet-safe (quotes doubled; a cell that starts with = + - @ gets a leading ' so it is not a formula)
  function cell(v) {
    let t = v == null ? "" : typeof v === "number" ? (Number.isInteger(v) ? String(v) : v.toFixed(4)) : String(v);
    if (typeof v === "string" && /^[=+\-@\t\r]/.test(t)) t = "'" + t;
    return /[",\n\r]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t;
  }
  const line = (a) => a.map(cell).join(",");
  function csv(names, rows, P) {
    const out = [line(["place", "ship", "matchups_won", "matchups_lost", "matchups_even", "fights", "win_share", "win_share_95", "rating", "rating_95"])];
    rows.forEach((r) => out.push(line([r.place, names[r.i], r.won, r.lost, r.even, r.fights, r.share, r.shareErr, Math.round(r.elo), Math.round(r.eloErr)])));
    out.push("", line(["row ship's win share against the column ship"].concat(rows.map((r) => names[r.i]))));
    rows.forEach((r) => out.push(line([names[r.i]].concat(rows.map((c) => P[r.i][c.i])))));
    return out.join("\n") + "\n";
  }

  // ------------------------------------------------------------ the user's own layouts (optimizer page storage)
  const KEYS = { tabs: "shipOptimizerMine.v1", projects: "shipOptimizerProjects.v1", history: "shipOptimizerHistory.v1" };
  const MAX_OWN = 60;
  const num = (v) => typeof v === "number" && isFinite(v);
  // enough of a layout to fight with: rooms with a name and a box, armor tiles as pairs
  const usable = (l) => !!l && typeof l === "object" && Array.isArray(l.rooms) && l.rooms.length > 0 && l.rooms.length <= 400 &&
    l.rooms.every((r) => r && typeof r.name === "string" && num(r.x) && num(r.y) && num(r.w) && num(r.h) && r.w > 0 && r.h > 0 && r.w <= 20 && r.h <= 20) &&
    (l.armor == null || (Array.isArray(l.armor) && l.armor.length <= 2000 && l.armor.every((a) => Array.isArray(a) && num(a[0]) && num(a[1]))));
  const slim = (l) => ({ rooms: l.rooms.map((r) => ({ name: r.name, label: r.label, cat: r.cat, x: r.x, y: r.y, w: r.w, h: r.h })), armor: (l.armor || []).map((a) => [a[0], a[1]]) });
  function ownLayouts(storage) {
    const get = (k) => { try { return JSON.parse(storage.getItem(k) || "null"); } catch (e) { return null; } };
    const out = [];
    const add = (key, group, label, l) => { if (usable(l) && out.length < MAX_OWN) out.push({ key, group, label: String(label).slice(0, 80), layout: slim(l) }); };
    const tabs = get(KEYS.tabs);
    if (Array.isArray(tabs)) tabs.forEach((l, k) => add("tab" + k, "Own tabs", `Own tab ${k + 1}${l && typeof l.origin === "string" ? " (" + l.origin + ")" : ""}`, l));
    const projects = get(KEYS.projects);
    const plist = Array.isArray(projects) ? projects : projects && Array.isArray(projects.projects) ? projects.projects : [];
    plist.forEach((p, pk) => { if (p && Array.isArray(p.tabs)) p.tabs.forEach((l, k) => add(`p${pk}t${k}`, "Projects", `${String(p.name || "Project").slice(0, 50)}, tab ${k + 1}`, l)); });
    const hist = get(KEYS.history);
    if (Array.isArray(hist)) hist.slice().sort((a, b) => (b && b.t) - (a && a.t)).forEach((e) => {
      if (!e || !num(e.t)) return;
      const when = new Date(e.t).toISOString().slice(0, 16).replace("T", " ");
      add("h" + e.t, "Search history", `${String(e.hullName || "Search").slice(0, 40)}, ${when}${num(e.score) ? ", score " + Math.round(e.score) : ""}`, e.layout);
    });
    return out;
  }

  return { pairs, playPair, table, ratings, standings, lopsided, surprises, expect, binomErr, csv, ownLayouts, usable, slim, KEYS };
})();
if (typeof module !== "undefined" && module.exports) module.exports = BattleTour;
