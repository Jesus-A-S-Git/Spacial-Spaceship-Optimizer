#!/usr/bin/env node
// Checks sw.js (the service worker) in node with a small fake browser: the site's real files are "the network".
//   * install saves every page, every script and style the pages load, the engine files and every data/*.json a
//     script names (so the site works offline after one visit); activate drops caches of other versions;
//   * pages and scripts are network first: a changed file is served at once (never a stale page after a deploy),
//     the saved copy only when offline, and the pages open before the change are told (not the one asking);
//   * data files are stale-while-revalidate: the saved copy now, the new one next time, pages told it changed;
//   * the Pyodide runtime is cache first; "cache-runtime" saves its files;
//   * manifest.webmanifest is valid and its icons exist; every page links the manifest and js/pwa.js.
//     node tools/test_pwa.js
"use strict";
const fs = require("fs"), vm = require("vm"), path = require("path");
const ROOT = path.join(__dirname, "..");
const SCOPE = "https://example.test/site/";
let bad = 0;
const check = (c, msg) => { if (!c) { bad++; console.log("FAIL " + msg); } };

// ---- fake network: files under ROOT, with a Last-Modified validator we can bump
const versions = new Map();          // path -> override text
let online = true, netLog = [];
function serve(url) {
  netLog.push(url);
  if (!online) return Promise.reject(new TypeError("Failed to fetch"));
  if (url.startsWith("https://cdn.jsdelivr.net/pyodide/")) return Promise.resolve(new Response("pyodide:" + url.split("/").pop(), { status: 200 }));
  if (!url.startsWith(SCOPE)) return Promise.resolve(new Response("", { status: 404 }));
  let p = new URL(url).pathname.slice(new URL(SCOPE).pathname.length) || "index.html";
  const file = path.join(ROOT, p);
  let body = versions.get(p);
  if (body == null) { if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) return Promise.resolve(new Response("", { status: 404 })); body = fs.readFileSync(file); }
  const stamp = versions.has(p) ? "v2" : "v1";
  const r = new Response(body, { status: 200, headers: { "last-modified": stamp, "content-length": String(body.length) } });
  Object.defineProperty(r, "type", { value: "basic" });
  return Promise.resolve(r);
}
// ---- fake Cache Storage
function makeCaches() {
  const store = new Map();
  const norm = (req, opts) => { const u = new URL(typeof req === "string" ? req : req.url); if (opts && opts.ignoreSearch) u.search = ""; return u.href; };
  const open = async (name) => {
    if (!store.has(name)) store.set(name, new Map());
    const m = store.get(name);
    return {
      match: async (req, opts) => { const k = norm(req, opts); for (const [u, r] of m) if (norm(u, opts) === k) return r.clone(); return undefined; },
      put: async (req, res) => { m.set(norm(req), res.clone()); },
      keys: async () => [...m.keys()].map((url) => ({ url })),
    };
  };
  return { store, api: { open, keys: async () => [...store.keys()], delete: async (k) => store.delete(k), match: async () => undefined } };
}

function boot() {
  const listeners = {}, posted = [];
  const caches = makeCaches();
  const clients = [{ id: "old" }, { id: "new" }].map((c) => Object.assign(c, { postMessage: (m) => posted.push([c.id, m]) }));
  const self = {
    registration: { scope: SCOPE }, location: new URL(SCOPE + "sw.js"),
    addEventListener: (t, f) => { listeners[t] = f; },
    skipWaiting: async () => {}, clients: { matchAll: async () => clients, claim: async () => {} },
  };
  const ctx = { self, caches: caches.api, fetch: (req) => serve(typeof req === "string" ? req : req.url), URL, Response, Request, Headers, console, setTimeout, Promise };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "sw.js"), "utf8"), ctx, { filename: "sw.js" });
  const VERSION = vm.runInContext("VERSION", ctx);
  // run one lifecycle event; resolves when every waitUntil promise is done
  async function fire(type, init) {
    const waits = [];
    let responded = null;
    const ev = Object.assign({ waitUntil: (p) => waits.push(p), respondWith: (p) => { responded = p; } }, init);
    listeners[type](ev);
    const res = responded ? await responded : undefined;
    await Promise.all(waits);
    return res;
  }
  const get = (p, extra) => fire("fetch", Object.assign({ request: { url: new URL(p, SCOPE).href, method: "GET", mode: extra && extra.nav ? "navigate" : "cors" }, clientId: "new", resultingClientId: "" }, extra));
  return { fire, get, caches, posted, VERSION, listeners };
}

(async () => {
  const B = boot();
  const shell = "shell-" + B.VERSION, data = "data-" + B.VERSION;
  B.caches.store.set("shell-old-version", new Map());
  await B.fire("install");
  await B.fire("activate");
  check(!B.caches.store.has("shell-old-version"), "activate keeps a cache of an older version");
  const saved = (name) => new Set([...(B.caches.store.get(name) || new Map()).keys()].map((u) => u.slice(SCOPE.length)));
  const sh = saved(shell), dt = saved(data);
  // every page, and everything the pages load
  const pages = ["index.html", "analyze.html", "battle.html", "editor.html"];
  pages.forEach((p) => {
    check(sh.has(p), `install did not save ${p}`);
    const html = fs.readFileSync(path.join(ROOT, p), "utf8");
    for (const m of html.matchAll(/(?:src|href)="((?:js|css|icons)\/[^"]+)"/g)) check(sh.has(m[1]), `install did not save ${m[1]} (${p})`);
    check(/<link rel="manifest" href="manifest.webmanifest">/.test(html), `${p} does not link the manifest`);
    check(/<script src="js\/pwa.js"><\/script>/.test(html), `${p} does not load js/pwa.js`);
  });
  ["js/worker.js", "python/ship_layout_finder.py", "python/web_driver.py", "manifest.webmanifest", ""].forEach((f) => check(sh.has(f), `install did not save ${f || "./"}`));
  // every data file a script names, and every one in data/ is named by some script
  const named = new Set();
  fs.readdirSync(path.join(ROOT, "js")).forEach((f) => { for (const m of fs.readFileSync(path.join(ROOT, "js", f), "utf8").matchAll(/["'`](data\/[\w.-]+\.json)["'`]/g)) named.add(m[1]); });
  named.forEach((f) => check(dt.has(f), `install did not save ${f}`));
  fs.readdirSync(path.join(ROOT, "data")).filter((f) => f.endsWith(".json")).forEach((f) => check(named.has("data/" + f), `data/${f} is not named by any script (not saved for offline use)`));
  console.log(`install: ${sh.size} site files, ${dt.size} data files saved`);

  // network first: a deploy changes index.html and js/top.js; the next load gets them at once
  versions.set("index.html", "<title>B</title>");
  versions.set("js/top.js", "// B");
  B.posted.length = 0;
  let r = await B.get("index.html?ship=3", { nav: true, clientId: "", resultingClientId: "new" });
  check(r && (await r.text()) === "<title>B</title>", "after a deploy the page is not the new one");
  r = await B.get("js/top.js");
  check(r && (await r.text()) === "// B", "after a deploy a script is not the new one");
  const told = B.posted.filter(([, m]) => m.type === "sw-updated" && m.what === "site").map(([id]) => id);
  check(told.includes("old") && !told.includes("new"), `the open old page should be told of the new version, the new page not: ${JSON.stringify(told)}`);
  // offline: the saved copies (the newest ones)
  online = false;
  r = await B.get("index.html", { nav: true });
  check(r && (await r.text()) === "<title>B</title>", "offline: the saved page is not served");
  r = await B.get("analyze.html?x=1", { nav: true });
  check(r && /Top 100/.test(await r.text()), "offline: a page with a query string is not served");
  r = await B.get("nothing.html", { nav: true });
  check(r && (await r.text()) === "<title>B</title>", "offline: an unknown page does not fall back to index.html");
  r = await B.get("data/ships.json");
  check(r && JSON.parse(await r.text()).ships.length > 100, "offline: data file not served");
  online = true;

  // data: stale-while-revalidate
  const f = "data/top_history.json";
  await B.get(f);                    // (refreshed once since the deploy above, so the next change is stale-while-revalidate)
  versions.set(f, JSON.stringify({ changed: 1 }));
  B.posted.length = 0;
  r = await B.get(f);
  check(!JSON.parse(await r.text()).changed, "data: the saved copy should come first");
  check(B.posted.some(([, m]) => m.type === "sw-updated" && m.what === "data"), "data: pages are not told the data changed");
  r = await B.get(f);
  check(JSON.parse(await r.text()).changed === 1, "data: the refreshed copy is not served next time");
  B.posted.length = 0;
  await B.get(f);
  check(!B.posted.length, "data: told of a change although the file is the same");

  // a deploy that changes a script also changes data: the new data is served at once (no stale data for new scripts)
  const B2 = boot();
  versions.clear();
  await B2.fire("install"); await B2.fire("activate");
  versions.set("js/top.js", "// C");
  versions.set("data/top_types.json", JSON.stringify({ changed: 2 }));
  B2.posted.length = 0;
  await B2.get("js/top.js");
  r = await B2.get("data/top_types.json");
  check(JSON.parse(await r.text()).changed === 2, "after a script changed, data should be fetched first, not served stale");
  check(!B2.posted.some(([, m]) => m.what === "data"), "data fetched first should not ask for a reload");
  online = false;
  r = await B2.get("data/top_rooms.json");
  check(r && JSON.parse(await r.text()), "after a script changed, offline data still comes from the cache");
  online = true;

  // Pyodide: cache first, and cache-runtime saves the files
  netLog = [];
  const py = "https://cdn.jsdelivr.net/pyodide/v0.26.4/full/pyodide.asm.wasm";
  await B.get(py); await B.get(py);
  check(netLog.filter((u) => u === py).length === 1, "Pyodide file fetched twice (not cache first)");
  const src = { postMessage: (m) => B.posted.push(["src", m]) };
  await B.fire("message", { data: { type: "cache-runtime" }, source: src });
  const rt = B.posted.find(([id, m]) => id === "src" && m.type === "sw-runtime");
  check(rt && rt[1].saved === rt[1].of && rt[1].of === 5, "cache-runtime did not save the 5 Pyodide files");
  await B.fire("message", { data: { type: "status" }, source: src });
  const stt = B.posted.find(([id, m]) => id === "src" && m.type === "sw-status");
  check(stt && stt[1].version === B.VERSION && stt[1].runtime === 5, "status message wrong");
  // not handled: other sites, POST, sw.js itself
  check((await B.fire("fetch", { request: { url: "https://api.pixelstarships.com/x", method: "GET" } })) === undefined, "other sites should go to the network untouched");
  check((await B.fire("fetch", { request: { url: SCOPE + "index.html", method: "POST" } })) === undefined, "POST should not be handled");
  check((await B.get("sw.js")) === undefined, "sw.js itself should not be cached");

  // manifest
  const man = JSON.parse(fs.readFileSync(path.join(ROOT, "manifest.webmanifest"), "utf8"));
  check(man.name && man.short_name && man.start_url && man.display === "standalone", "manifest misses name / start_url / display");
  check(man.icons.some((i) => i.sizes === "192x192") && man.icons.some((i) => i.sizes === "512x512"), "manifest needs 192 and 512 icons");
  man.icons.forEach((i) => check(fs.existsSync(path.join(ROOT, i.src)), `icon ${i.src} missing`));

  console.log(bad ? `${bad} FAILED` : "service worker: all checks passed");
  process.exit(bad ? 1 : 0);
})();
