#!/usr/bin/env node
// Every top-100 layout scores the same in the Layout editor and in the optimizer.
//   * editor: js/editor.js topDoc (Open a top-100 ship) -> js/editorcore.js engineConfig, with the default settings;
//   * optimizer: js/analyzeloadouts.js topSharePayload (Copy to optimizer) -> share link encode / decode ->
//     js/results.js roomRow (the link's room list) -> Share.importText -> LayoutIO.parse / match -> js/app.js buildConfig;
//   * both learn from the top 100 (data/top_page.json patterns and priors), as the pages do by default.
// The functions are cut out of the page scripts, so the test follows them when they change. The engine part runs
// python/web_driver.py score_breakdown (what the editor calls) and score_layout (what the optimizer's import calls)
// and requires the same final score, armor tiles and room positions. Both sides must read the same hull (Extended
// tiles as resource space, Top100.hullFor) and the same room list in the same order.
//     node tools/test_top_scores.js          (about 20 s)
"use strict";
const fs = require("fs"), vm = require("vm"), path = require("path"), cp = require("child_process");
const ROOT = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");
const ctx = { console, TextEncoder, TextDecoder, CompressionStream, DecompressionStream, Blob, Response, btoa, atob, Uint8Array };
vm.createContext(ctx);
for (const f of ["js/util.js", "js/categories.js", "js/gamerooms.js", "js/hulls.js", "js/top.js", "js/layoutio.js", "js/share.js", "js/editorcore.js"]) vm.runInContext(read(f), ctx, { filename: f });

let fails = 0, checks = 0;
const ok = (c, msg) => { checks++; if (!c) { fails++; console.log("FAIL", msg); } };

// a top-level function or arrow of a page script, as its source text
function cut(file, start, end) {
  const src = read(file), a = src.indexOf(start);
  if (a < 0) throw new Error(`${file}: "${start}" not found (renamed? update tools/test_top_scores.js)`);
  const b = src.indexOf(end, a);
  if (b < 0) throw new Error(`${file}: end of "${start}" not found`);
  return src.slice(a, b + end.length);
}
ctx.__analysis = JSON.parse(read("data/top_page.json"));
// the optimizer side
vm.runInContext(cut("js/analyzeloadouts.js", "function topSharePayload(", "\n}\n") + "this.topSharePayload = topSharePayload;", ctx);
const app = read("js/app.js");
vm.runInContext("this.APP_DEFAULTS = " + cut("js/app.js", "const DEFAULTS = {", "\n};\n").slice("const DEFAULTS = ".length), ctx);
vm.runInContext("{ let cfgState; const Top100 = { analysis: __analysis };" + cut("js/app.js", "function buildConfig() {", "\n}\n") +
  "this.buildConfig = (c) => { cfgState = c; return buildConfig(); }; }", ctx);
vm.runInContext("{ const catFromLabel = () => null, catForName = () => null;" + cut("js/results.js", "const roomRow = (r) => {", "\n  };\n") + "this.roomRow = roomRow; }", ctx);
// the editor side (base = the optimizer's defaults: no stored settings)
vm.runInContext("{ const E = EditorCore; const base = E.baseSettings(null);" + cut("js/editor.js", "function topDoc(", "\n}\n") +
  "this.topDoc = topDoc; this.editorConfig = (d) => E.engineConfig(d, base, { patterns: __analysis.patterns, priors: __analysis.priors }); }", ctx);
ok(app.includes("Top100.analysis.patterns") && read("js/editor.js").includes("E.engineConfig(d, base, Top100.analysis)"), "both pages learn from Top100.analysis");
const X = vm.runInContext("({ Hulls, Top100, LayoutIO, Share, catOf, topSharePayload, buildConfig, roomRow, topDoc, editorConfig, APP_DEFAULTS })", ctx);
const kindOf = (c) => X.catOf(c).kind, labelOf = (c) => X.catOf(c).label;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

async function main() {
  await X.Hulls.loadFile({ name: "ships.json", text: async () => read("data/ships.json") });
  const top = JSON.parse(read("data/top_layouts.json")).layouts;
  const cases = [];
  let extended = 0;
  for (const l of top) {
    const ed = X.topDoc(l);
    const p0 = X.topSharePayload(l);
    if (ed.error || !p0) { ok(!!ed.error === !p0, `rank ${l.rank}: editor and optimizer disagree on whether it opens`); continue; }
    if (X.Hulls.isExtended(l.ship_name)) extended++;
    const p = await X.Share.decode(await X.Share.encode(p0));
    const cfgState = JSON.parse(JSON.stringify(X.APP_DEFAULTS));            // js/results.js applySetup
    cfgState.rooms = p.rooms.map(X.roomRow);
    if (p.armor != null) cfgState.settings.ARMOR_COUNT = p.armor;
    cfgState.hull = p.hull.join("\n");
    const mt = X.LayoutIO.match(X.LayoutIO.parse(X.Share.importText(p, labelOf)), cfgState.rooms, kindOf, labelOf);   // js/app.js runImport
    ok(mt.ok, `rank ${l.rank}: the optimizer's import does not match its room list`);
    if (!mt.ok) continue;
    const ec = X.editorConfig(ed.doc), oc = X.buildConfig(cfgState);
    ok(same(ec.hull, oc.hull), `rank ${l.rank}: the editor and the optimizer read different hulls`);
    ok(same(ec.rooms.map((r) => [r.cat, r.w, r.h, r.count]), oc.rooms.map((r) => [r.cat, r.w, r.h, r.count])), `rank ${l.rank}: different room lists`);
    ok(ec.settings.ARMOR_COUNT === oc.settings.ARMOR_COUNT, `rank ${l.rank}: armor count ${ec.settings.ARMOR_COUNT} vs ${oc.settings.ARMOR_COUNT}`);
    cases.push({ rank: l.rank, ed: { cfg: ec, state: ed.doc.state }, op: { cfg: oc, state: mt.state } });
  }
  ok(cases.length >= Math.min(20, top.length * 0.8), `only ${cases.length} of ${top.length} top layouts open in both`);
  const py = `
import json, sys
sys.path.insert(0, ${JSON.stringify(path.join(ROOT, "python"))})
import web_driver
SRC = ${JSON.stringify(path.join(ROOT, "python", "ship_layout_finder.py"))}
out = []
for c in json.load(sys.stdin):
    r = {}
    for side, fn in (("ed", web_driver.score_breakdown), ("op", web_driver.score_layout)):
        got = []
        fn(json.dumps(dict(c[side]["cfg"], layout=c[side]["state"], id=1)), SRC, got.append)
        m = json.loads(got[0])
        L = m.get("layout")
        r[side] = L and dict(score=L.get("final_score", L["score"]), armor=sorted(map(list, L["armor"])), pos=L["state"]["pos"])
    out.append(dict(rank=c["rank"], **r))
print(json.dumps(out))
`;
  const res = JSON.parse(cp.execFileSync("python3", ["-c", py], { input: JSON.stringify(cases), maxBuffer: 1 << 28, env: Object.assign({}, process.env, { PYTHONHASHSEED: "0" }) }).toString());
  let scored = 0;
  for (const r of res) {
    ok(!!r.ed === !!r.op, `rank ${r.rank}: legal on one page only`);
    if (!r.ed || !r.op) continue;
    scored++;
    ok(r.ed.score === r.op.score, `rank ${r.rank}: editor ${r.ed.score.toFixed(2)}, optimizer ${r.op.score.toFixed(2)}`);
    ok(same(r.ed.armor, r.op.armor), `rank ${r.rank}: the engine placed different armor (${r.ed.armor.length} vs ${r.op.armor.length} tiles)`);
    ok(same(r.ed.pos, r.op.pos), `rank ${r.rank}: rooms in a different order`);
  }
  ok(scored >= cases.length * 0.8, `only ${scored} of ${cases.length} layouts are legal`);
  console.log(`${scored} top layouts (${extended} on Extended hulls) score the same in the editor and the optimizer`);
  console.log(`${checks - fails} of ${checks} checks passed`);
  process.exit(fails ? 1 : 0);
}
main().catch((e) => { console.log("FAIL", e.stack || e); process.exit(1); });
