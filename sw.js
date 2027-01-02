"use strict";
// Service worker: makes the site installable and usable offline after one visit (js/pwa.js registers it).
//   Pages, scripts, styles, the Python engine files:  network first (always revalidated, so a deploy is seen on the
//                      next load), the saved copy only when the network fails (offline).
//   data/*.json:       stale-while-revalidate: the saved copy at once, refreshed in the background; when the refreshed
//                      copy differs, open pages are told ("Newer data is available").
//   Pyodide runtime:   cache first (its URL names its version, so a copy never goes stale).
//   Google Fonts:      stale-while-revalidate, so text keeps its fonts offline.
// VERSION names the caches. Changing it (tools/build_sw_version.py does it from the files' contents) makes browsers
// install this worker again; the new worker drops the old caches and open pages show "A new version ... Reload".
// Without a change the site is still fresh: network-first pages notice changed files themselves (see fresh()).
const VERSION = "v-195b8d6d5d67";
const SHELL = "shell-" + VERSION, DATA = "data-" + VERSION;
const PYODIDE = "https://cdn.jsdelivr.net/pyodide/v0.26.4/full/";
const RUNTIME = "pyodide-v0.26.4", FONTS = "fonts-v1";
const RUNTIME_FILES = ["pyodide.js", "pyodide.asm.js", "pyodide.asm.wasm", "python_stdlib.zip", "pyodide-lock.json"];
const PAGES = ["index.html", "analyze.html", "battle.html", "editor.html"];
const EXTRA = ["./", "manifest.webmanifest", "icons/icon.svg", "icons/icon-192.png", "icons/icon-512.png",
  "js/worker.js", "js/battleworker.js", "python/ship_layout_finder.py", "python/web_driver.py"];
const KEEP = new Set([SHELL, DATA, RUNTIME, FONTS]);

const scope = () => self.registration.scope;
const abs = (p) => new URL(p, scope()).href;
// same-origin files a page or script names: src="..." / href="..." and "data/x.json" strings
function refs(text) {
  const out = new Set();
  for (const m of text.matchAll(/(?:src|href)="([^"#?:]+\.(?:js|css|png|svg|webmanifest))"/g)) out.add(m[1]);
  for (const m of text.matchAll(/["'`](data\/[\w.-]+\.json)["'`]/g)) out.add(m[1]);
  return [...out];
}
const sig = (r) => (r ? [r.headers.get("etag"), r.headers.get("last-modified"), r.headers.get("content-length")].join("|") : "");

// install: every page, what the pages load (scripts, styles) and the data files the scripts name
self.addEventListener("install", (e) => {
  e.waitUntil((async () => {
    const shell = await caches.open(SHELL), data = await caches.open(DATA);
    const seen = new Set();
    const get = async (p) => {
      const url = abs(p);
      if (seen.has(url)) return null;
      seen.add(url);
      try {
        const res = await fetch(url, { cache: p.startsWith("data/") ? "default" : "no-cache" });
        if (!res.ok) return null;
        await (p.startsWith("data/") ? data : shell).put(url, res.clone());
        return res;
      } catch (err) { return null; }
    };
    const texts = [];
    for (const p of PAGES.concat(EXTRA)) { const r = await get(p); if (r && /\.(html|js)$/.test(p)) texts.push(await r.text()); }
    const found = new Set();
    texts.forEach((t) => refs(t).forEach((p) => found.add(p)));
    const scripts = [];
    for (const p of found) { const r = await get(p); if (r && p.endsWith(".js")) scripts.push(await r.text()); }
    for (const t of scripts) for (const p of refs(t)) await get(p);      // data files named by the scripts
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (!KEEP.has(k)) await caches.delete(k);
    await self.clients.claim();
  })());
});

// set when a page or script changed (a deploy without a new VERSION): data saved before it is not served stale once
// more (the new scripts may expect the new data), it is fetched first until each file has been refreshed
let siteChanged = false;
const refreshed = new Set();

async function tell(msg, except) {
  const all = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  all.forEach((c) => { if (!except || !except.includes(c.id)) c.postMessage(msg); });
}

// network first; the saved copy when offline. A changed file (validator differs from the saved copy) means a deploy:
// the pages open before it are told (the page asking for it already gets the new file).
async function fresh(e) {
  const req = e.request, nav = req.mode === "navigate";
  const url = new URL(req.url);
  url.search = ""; url.hash = "";
  const key = url.href;
  const cache = await caches.open(SHELL);
  try {
    const res = await fetch(nav ? key : req, nav ? { cache: "no-cache", credentials: "same-origin" } : { cache: "no-cache" });
    if (res.ok && res.type === "basic") {
      const old = await cache.match(key);
      if (old && sig(old) !== sig(res)) {
        siteChanged = true;
        refreshed.clear();
        tell({ type: "sw-updated", what: "site", file: url.pathname }, [e.clientId, e.resultingClientId]);
      }
      await cache.put(key, res.clone());
    }
    return res;
  } catch (err) {
    const hit = (await cache.match(key)) || (nav && (await cache.match(abs("index.html"))));
    if (hit) return hit;
    throw err;
  }
}

// the saved copy now, a refreshed copy for next time (pages are told when it changed)
async function staleWhileRevalidate(e, name, announce) {
  const req = e.request;
  const cache = await caches.open(name);
  const old = await cache.match(req, { ignoreSearch: announce });
  const first = announce && siteChanged && !refreshed.has(req.url);      // (see siteChanged)
  const update = fetch(req, announce ? { cache: "no-cache" } : undefined).then(async (res) => {
    if (res.ok || res.type === "opaque") {
      if (announce && old && !first && sig(old) !== sig(res)) tell({ type: "sw-updated", what: "data", file: new URL(req.url).pathname });
      if (announce) refreshed.add(req.url);
      await cache.put(req, res.clone());
    }
    return res;
  });
  if (old && first) return update.catch(() => old);
  if (old) { e.waitUntil(update.catch(() => null)); return old; }
  return update;
}

async function cacheFirst(req) {
  const cache = await caches.open(RUNTIME);
  const hit = await cache.match(req, { ignoreSearch: true });
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok || res.type === "opaque") await cache.put(req, res.clone());
  return res;
}

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.href.startsWith(PYODIDE)) { e.respondWith(cacheFirst(req)); return; }
  if (url.origin === "https://fonts.googleapis.com" || url.origin === "https://fonts.gstatic.com") { e.respondWith(staleWhileRevalidate(e, FONTS, false)); return; }
  if (url.origin !== self.location.origin || !url.href.startsWith(scope())) return;
  if (url.pathname.endsWith("/sw.js")) return;
  if (/\/data\/[\w.-]+\.json$/.test(url.pathname)) { e.respondWith(staleWhileRevalidate(e, DATA, true)); return; }
  e.respondWith(fresh(e));
});

// messages from js/pwa.js: "cache-runtime" (the engine has loaded once: keep its Pyodide files for offline use; the
// first visit's engine ran before this worker controlled the page, so it saw none of them), "status" (what is saved)
self.addEventListener("message", (e) => {
  const m = e.data || {};
  if (m.type === "cache-runtime") {
    e.waitUntil((async () => {
      const cache = await caches.open(RUNTIME);
      let n = 0;
      for (const f of RUNTIME_FILES) {
        const url = PYODIDE + f;
        if (await cache.match(url)) { n++; continue; }
        try { const res = await fetch(url, { mode: "cors" }); if (res.ok) { await cache.put(url, res); n++; } } catch (err) { /* offline: next time */ }
      }
      if (e.source) e.source.postMessage({ type: "sw-runtime", saved: n, of: RUNTIME_FILES.length });
    })());
  } else if (m.type === "status") {
    e.waitUntil((async () => {
      const count = async (n) => (await (await caches.open(n)).keys()).length;
      if (e.source) e.source.postMessage({ type: "sw-status", version: VERSION, shell: await count(SHELL), data: await count(DATA), runtime: await count(RUNTIME) });
    })());
  }
});
