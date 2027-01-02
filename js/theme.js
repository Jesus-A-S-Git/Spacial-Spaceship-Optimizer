"use strict";
// Colour theme of every page: dark (the default), light, or the system's choice. Loaded in each page's <head> (before
// the page paints, so a light page never flashes dark), remembered in this browser (localStorage).
//   Theme.mode                      "dark" | "light" | "system" (what the user picked)
//   Theme.current                   "dark" | "light" (what is shown now)
//   Theme.set(mode)                 pick a mode (saved, applied at once, "themechange" event on window)
//   Theme.color("--muted", "#999")  a colour of the shown theme, for drawing on a canvas
// The colours themselves are css/theme.css variables: :root is dark, :root[data-theme="light"] is light.
const Theme = (() => {
  const KEY = "shipOptimizerTheme.v1";
  const MODES = ["dark", "light", "system"];
  const LABEL = { dark: "Dark", light: "Light", system: "System" };
  const hasDoc = typeof document !== "undefined";
  const store = (() => { try { localStorage.getItem("x"); return localStorage; } catch (e) { return null; } })();
  const media = typeof matchMedia === "function" ? matchMedia("(prefers-color-scheme: light)") : null;

  const clean = (m) => (MODES.includes(m) ? m : "dark");
  // what is shown for a mode: "system" follows the system's light / dark setting
  const resolve = (mode, systemLight) => (clean(mode) === "system" ? (systemLight ? "light" : "dark") : clean(mode));
  const next = (mode) => MODES[(MODES.indexOf(clean(mode)) + 1) % MODES.length];

  let mode = clean(store ? store.getItem(KEY) : null);
  function apply() {
    if (!hasDoc) return;
    const cur = resolve(mode, media && media.matches);
    const root = document.documentElement;
    root.dataset.theme = cur;
    root.dataset.themeMode = mode;
    const cs = document.querySelector('meta[name="color-scheme"]');
    if (cs) cs.content = cur;
    const tc = document.querySelector('meta[name="theme-color"]');
    if (tc) tc.content = cur === "light" ? "#eef1f7" : "#0a0d18";
    document.querySelectorAll(".themebtn").forEach(label);
    if (typeof window !== "undefined" && typeof CustomEvent === "function") window.dispatchEvent(new CustomEvent("themechange", { detail: { mode, theme: cur } }));
  }
  function set(m) {
    mode = clean(m);
    try { if (store) store.setItem(KEY, mode); } catch (e) { /* storage full or blocked: this page only */ }
    apply();
  }
  function label(b) {
    const cur = resolve(mode, media && media.matches);
    b.textContent = "Theme: " + LABEL[mode] + (mode === "system" ? ` (${cur})` : "");
    b.title = `Colour theme: ${LABEL[mode].toLowerCase()}${mode === "system" ? ", following your system" : ""}. Press for ${LABEL[next(mode)].toLowerCase()}.`;
  }
  function color(name, fallback) {
    if (!hasDoc) return fallback;
    const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return v || fallback;
  }
  // the toggle: a small button at the end of the site menu
  function addButton() {
    const nav = document.querySelector(".topnav");
    if (!nav || nav.querySelector(".themebtn")) return;
    const b = document.createElement("button");
    b.type = "button";
    b.className = "small themebtn";
    b.onclick = () => set(next(mode));
    label(b);
    nav.append(b);
  }
  if (hasDoc) {
    apply();
    if (media && media.addEventListener) media.addEventListener("change", () => { if (mode === "system") apply(); });
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", addButton); else addButton();
    // another tab changed the theme
    if (typeof window !== "undefined") window.addEventListener("storage", (e) => { if (e.key === KEY) { mode = clean(e.newValue); apply(); } });
  }
  return { set, color, resolve, next, KEY, MODES, get mode() { return mode; }, get current() { return resolve(mode, media && media.matches); } };
})();
if (typeof module !== "undefined" && module.exports) module.exports = Theme;
