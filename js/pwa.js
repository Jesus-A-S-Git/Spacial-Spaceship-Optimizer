"use strict";
// Site-wide helpers loaded last on every page. Installable, offline site: registers the service worker (sw.js) once the page has loaded, and shows
// a small "update available, reload" bar when a new version of the site or newer data was deployed while the page
// was open. PWA.engineReady() (called by the pages that run the engine once it has loaded) asks the worker to keep
// the Pyodide runtime files, so the optimizer also works offline after one visit.
const PWA = (() => {
  const ok = "serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1");
  let bar = null, reg = null, hadController = ok && !!navigator.serviceWorker.controller, wantRuntime = false;
  const TEXT = {
    site: "A new version of this site is available.",
    data: "Newer data is available.",
  };
  function show(what) {
    if (bar && !bar.hidden && bar.dataset.what === "site") return;      // the site message already covers data
    if (!bar) {
      bar = document.createElement("div");
      bar.className = "updatebar";
      bar.setAttribute("role", "status");
      bar.setAttribute("aria-live", "polite");
      const msg = document.createElement("span");
      const go = document.createElement("button");
      go.type = "button"; go.className = "primary small"; go.textContent = "Reload";
      go.onclick = () => location.reload();
      const no = document.createElement("button");
      no.type = "button"; no.className = "small"; no.textContent = "Later";
      no.title = "Hide this message (reload whenever you like)";
      no.onclick = () => { bar.hidden = true; };
      bar.append(msg, go, no);
      document.body.append(bar);
    }
    bar.dataset.what = what;
    bar.firstChild.textContent = TEXT[what] || TEXT.site;
    bar.hidden = false;
  }
  function post(msg) {
    const sw = navigator.serviceWorker.controller || (reg && reg.active);
    if (sw) sw.postMessage(msg);
    return !!sw;
  }
  function engineReady() {
    if (!ok) return;
    wantRuntime = true;
    if (post({ type: "cache-runtime" })) wantRuntime = false;
  }
  // Promise<{version, shell, data, runtime}> (numbers of saved files), null without a service worker
  function status() {
    if (!ok || !navigator.serviceWorker.controller) return Promise.resolve(null);
    return new Promise((resolve) => {
      const done = (v) => { navigator.serviceWorker.removeEventListener("message", on); resolve(v); };
      const on = (e) => { if (e.data && e.data.type === "sw-status") done(e.data); };
      navigator.serviceWorker.addEventListener("message", on);
      post({ type: "status" });
      setTimeout(() => done(null), 3000);
    });
  }
  function register() {
    navigator.serviceWorker.register("sw.js").then((r) => {
      reg = r;
      if (wantRuntime) navigator.serviceWorker.ready.then(() => engineReady());
      // check for a new version now and then (and when the tab comes back), not only on navigation
      const check = () => r.update().catch(() => null);
      setInterval(check, 30 * 60 * 1000);
      document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") check(); });
    }).catch(() => null);
  }
  if (ok) {
    navigator.serviceWorker.addEventListener("message", (e) => {
      const m = e.data || {};
      if (m.type === "sw-updated") show(m.what);
    });
    // a new worker took over while this page was open (a deploy that changed sw.js): this page is the old site
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (hadController) show("site");
      hadController = true;
      if (wantRuntime) engineReady();
    });
    // after the page's own files and data, so the first visit does not download them twice at once
    const later = () => setTimeout(register, 1500);
    if (document.readyState === "complete") later(); else window.addEventListener("load", later);
  }
  return { engineReady, status, show, get supported() { return ok; } };
})();

// Reduced motion (every page): the theme turns off CSS animation for people who ask their system for less motion,
// but scripted smooth scrolling (scrollIntoView({behavior: "smooth"})) ignores CSS: make it jump instead.
(() => {
  if (typeof window === "undefined" || !window.matchMedia) return;
  const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
  const calm = (o) => (o && typeof o === "object" && mq.matches ? Object.assign({}, o, { behavior: "auto" }) : o);
  const wrap = (obj, name) => {
    const orig = obj[name];
    if (typeof orig === "function") obj[name] = function (o, ...rest) { return orig.call(this, calm(o), ...rest); };
  };
  wrap(Element.prototype, "scrollIntoView");
  wrap(Element.prototype, "scrollTo");
  wrap(Element.prototype, "scrollBy");
  wrap(window, "scrollTo");
  wrap(window, "scrollBy");
})();
