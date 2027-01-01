#!/usr/bin/env node
// Smoke test of the four pages in a real browser (needs Playwright: npm install playwright; npx playwright install chromium).
// Each page is loaded on a desktop screen (1400 x 900) and a phone (iPhone 13) and must show no console error, no
// uncaught page error and no failed request to the site itself. Each page must also get ready:
//   index.html    the Python engine loads (Start search is enabled); on the desktop a 5-second search runs and
//                 must find a layout
//   analyze.html  the top-100 data is drawn (the section tabs show); then every section tab is opened
//   battle.html   the ship lists show
//   editor.html   the page is drawn (the Undo button is there)
// A page wider than the phone screen is reported as a warning (not a failure).
//
//   node tools/smoke_pages.js                       # serves the site itself (python3 -m http.server on a free port)
//   node tools/smoke_pages.js http://127.0.0.1:8000/  # a site that is already served
//   options:
//     --pyodide-local DIR   answer the Pyodide CDN (cdn.jsdelivr.net/pyodide/...) from DIR, a folder with pyodide.js,
//                           pyodide.asm.wasm, python_stdlib.zip, pyodide-lock.json (e.g. node_modules/pyodide/), for
//                           machines that cannot reach the CDN
//     --pages a,b           only these pages (e.g. --pages index.html,editor.html)
//     --no-search           do not run the short search on index.html
//     --shots DIR           save a screenshot of every page and screen in DIR
//     --timeout S           seconds a page may take to get ready (default 120)
// Exit code 0 when every page passed, else 1.
"use strict";
const fs = require("fs"), path = require("path"), net = require("net"), cp = require("child_process");
const { chromium, devices } = require("playwright");

const ROOT = path.join(__dirname, "..");
const ALL_PAGES = ["index.html", "analyze.html", "battle.html", "editor.html"];
const READY = {
  "index.html": () => !document.getElementById("startBtn").disabled,
  "analyze.html": () => !document.getElementById("pageTabs").hidden,
  "battle.html": () => !document.getElementById("app").hidden,
  "editor.html": () => !!document.getElementById("undoBtn") && document.readyState === "complete",
};
const SCREENS = [
  { name: "desktop", opts: { viewport: { width: 1400, height: 900 }, deviceScaleFactor: 1 } },
  { name: "phone", opts: Object.assign({}, devices["iPhone 13"], { deviceScaleFactor: 1 }) },
];

function parseArgs(argv) {
  const a = { base: null, pyodide: null, pages: ALL_PAGES, search: true, shots: null, timeout: 120 };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i], next = () => { if (i + 1 >= argv.length) throw new Error(k + " needs a value"); return argv[++i]; };
    if (k === "--pyodide-local") a.pyodide = path.resolve(next());
    else if (k === "--pages") a.pages = next().split(",").map((s) => s.trim()).filter(Boolean);
    else if (k === "--no-search") a.search = false;
    else if (k === "--shots") a.shots = path.resolve(next());
    else if (k === "--timeout") a.timeout = +next();
    else if (k === "-h" || k === "--help") { console.log(fs.readFileSync(__filename, "utf8").split("\n").filter((l) => l.startsWith("//")).map((l) => l.slice(3)).join("\n")); process.exit(0); }
    else if (/^https?:\/\//.test(k)) a.base = k.replace(/\/?$/, "/");
    else throw new Error("unknown option " + k);
  }
  const bad = a.pages.filter((p) => !ALL_PAGES.includes(p));
  if (bad.length) throw new Error("unknown page " + bad.join(", "));
  if (a.pyodide && !fs.existsSync(path.join(a.pyodide, "pyodide.js"))) throw new Error("no pyodide.js in " + a.pyodide);
  return a;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer();
  s.once("error", reject);
  s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => resolve(p)); });
});

async function serve() {
  const port = await freePort();
  const proc = cp.spawn("python3", ["-m", "http.server", String(port), "--bind", "127.0.0.1"], { cwd: ROOT, stdio: "ignore" });
  const base = `http://127.0.0.1:${port}/`;
  for (let i = 0; i < 100; i++) {
    const up = await new Promise((r) => { const c = net.connect(port, "127.0.0.1", () => { c.end(); r(true); }); c.on("error", () => r(false)); });
    if (up) return { base, stop: () => proc.kill() };
    await sleep(100);
  }
  proc.kill();
  throw new Error("the local server did not start");
}

const TYPES = { ".js": "application/javascript", ".mjs": "application/javascript", ".wasm": "application/wasm", ".json": "application/json", ".zip": "application/zip" };
async function routePyodide(ctx, dir) {
  await ctx.route("https://cdn.jsdelivr.net/pyodide/**", (route) => {
    const f = decodeURIComponent(new URL(route.request().url()).pathname.split("/full/")[1] || "");
    const p = path.join(dir, path.normalize(f));
    if (!f || !p.startsWith(dir) || !fs.existsSync(p)) return route.fulfill({ status: 404, body: "" });
    route.fulfill({ status: 200, body: fs.readFileSync(p), headers: { "content-type": TYPES[path.extname(p)] || "application/octet-stream", "access-control-allow-origin": "*" } });
  });
}

async function waitFor(page, fn, ms) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await page.evaluate(fn).catch(() => false)) return true;
    await sleep(250);
  }
  return false;
}

async function checkPage(browser, a, base, screen, file) {
  const problems = [], warnings = [], notes = [];
  const t0 = Date.now();
  // service workers off: requests go straight to the routes above, and every run starts from an empty cache
  const ctx = await browser.newContext(Object.assign({ serviceWorkers: "block" }, screen.opts));
  if (a.pyodide) await routePyodide(ctx, a.pyodide);
  await ctx.addInitScript(() => { try { localStorage.setItem("shipOptimizerTour.v1", "done"); } catch (e) { /* storage off */ } });
  const page = await ctx.newPage();
  const origin = new URL(base).origin;
  page.on("console", (m) => { if (m.type() === "error") problems.push("console: " + m.text().slice(0, 300)); });
  page.on("pageerror", (e) => problems.push("page error: " + String(e.message || e).slice(0, 300)));
  page.on("requestfailed", (r) => { if (r.url().startsWith(origin)) problems.push("request failed: " + r.url().slice(origin.length) + " " + ((r.failure() || {}).errorText || "")); });
  page.on("response", (r) => { if (r.url().startsWith(origin) && r.status() >= 400) problems.push(`HTTP ${r.status()}: ${r.url().slice(origin.length)}`); });
  try {
    await page.goto(base + file, { waitUntil: "load", timeout: a.timeout * 1000 });
    if (!(await waitFor(page, READY[file], a.timeout * 1000))) problems.push(`not ready after ${a.timeout} s`);
    else if (file === "index.html" && screen.name === "desktop" && a.search) {
      await page.evaluate(() => { const q = document.getElementById("quickTime"); q.value = 5; q.dispatchEvent(new Event("input")); q.dispatchEvent(new Event("change")); });
      await page.click("#startBtn");
      const started = await waitFor(page, () => running, 10000);   // eslint-disable-line no-undef
      const done = started && (await waitFor(page, () => !running, 90000));   // eslint-disable-line no-undef
      const tabs = await page.$$eval("#altTabs button", (b) => b.length).catch(() => 0);
      if (!done) problems.push("the 5-second search did not finish");
      else if (!tabs) problems.push("the 5-second search found no layout");
      else notes.push(`search: ${tabs} layout tab(s), "${((await page.textContent("#status")) || "").trim().slice(0, 80)}"`);
    }
    // every tab of a page with tabs (the analysis sections), so their drawing code runs too
    const tabs = await page.$$('[role=tablist] > [role=tab]:not([hidden])');
    for (const t of tabs) { if (await t.isVisible()) { await t.click(); await sleep(150); } }
    if (tabs.length) notes.push(`${tabs.length} tabs opened`);
    await sleep(800);   // late errors (timers, lazy loads)
    const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    if (wide > 1) warnings.push(`page is ${wide} px wider than the screen`);
    if (a.shots) {
      fs.mkdirSync(a.shots, { recursive: true });
      await page.screenshot({ path: path.join(a.shots, `${file.replace(".html", "")}_${screen.name}.png`) });
    }
  } catch (e) {
    problems.push("error: " + String(e.message || e).split("\n")[0]);
  }
  await ctx.close();
  return { file, screen: screen.name, problems, warnings, notes, secs: (Date.now() - t0) / 1000 };
}

async function main() {
  let a;
  try { a = parseArgs(process.argv.slice(2)); } catch (e) { console.error(e.message); process.exit(2); }
  const server = a.base ? null : await serve();
  const base = a.base || server.base;
  console.log(`Smoke test of ${base}` + (a.pyodide ? ` (Pyodide from ${a.pyodide})` : ""));
  const browser = await chromium.launch();
  const results = [];
  try {
    for (const file of a.pages) for (const screen of SCREENS) {
      const r = await checkPage(browser, a, base, screen, file);
      results.push(r);
      console.log(`${r.problems.length ? "FAIL" : "ok  "} ${file} ${screen.name} (${r.secs.toFixed(1)} s)`);
    }
  } finally {
    await browser.close();
    if (server) server.stop();
  }
  console.log("\npage           screen   result  time     problems / warnings");
  for (const r of results) console.log(`${r.file.padEnd(14)} ${r.screen.padEnd(8)} ${r.problems.length ? "FAIL" : "pass"}  ${(r.secs.toFixed(1) + " s").padStart(7)}  ${r.problems.length} / ${r.warnings.length}`);
  for (const r of results) {
    for (const n of r.notes) console.log(`  ${r.file} ${r.screen}: ${n}`);
    for (const w of r.warnings) console.log(`  warning ${r.file} ${r.screen}: ${w}`);
    for (const p of r.problems) console.log(`  FAIL ${r.file} ${r.screen}: ${p}`);
  }
  const failed = results.filter((r) => r.problems.length).length;
  console.log(`\n${results.length - failed} of ${results.length} page loads passed`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
