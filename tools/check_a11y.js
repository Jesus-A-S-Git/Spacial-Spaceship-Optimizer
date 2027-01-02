#!/usr/bin/env node
// Accessibility check of the four pages in a real browser (needs Playwright: npm install playwright).
//   * colour contrast of every visible piece of text against the background behind it (WCAG 2: 4.5:1, or 3:1
//     for large text, 24 px or 18.7 px bold), with every tab / panel of the page opened in turn;
//   * controls without a name (buttons, links, inputs and selects with no text, label, aria-label or title);
//   * controls that cannot be reached with Tab (click handlers on plain elements, tabindex -1 on buttons);
//   * keyboard focus is visible (an outline or a box shadow) on every control Tab reaches.
// Serve the site first, then:
//     python3 -m http.server 8000 --bind 127.0.0.1 &
//     node tools/check_a11y.js http://127.0.0.1:8000/            # desktop and phone, dark and light theme, exit 1 on a problem
//     node tools/check_a11y.js http://127.0.0.1:8000/ --theme light   # one theme only (dark or light)
"use strict";
const { chromium, devices } = require("playwright");
const ARGS = process.argv.slice(2);
const BASE = (ARGS.find((a) => !a.startsWith("--") && ARGS[ARGS.indexOf(a) - 1] !== "--theme") || "http://127.0.0.1:8000/").replace(/\/?$/, "/");
const THEME_ARG = ARGS.includes("--theme") ? ARGS[ARGS.indexOf("--theme") + 1] : "both";
const THEMES = THEME_ARG === "both" ? ["dark", "light"] : [THEME_ARG];     // js/theme.js: the page's colour theme
const PAGES = ["index.html", "analyze.html", "battle.html", "editor.html"];

// runs in the page: every problem found on what is visible now
function audit() {
  const parse = (c) => { const m = c.match(/rgba?\(([^)]+)\)/); if (!m) return null; const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number); return [p[0], p[1], p[2], p.length > 3 ? p[3] : 1]; };
  const lum = ([r, g, b]) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
  const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  const over = (top, under) => { const a = top[3]; return [0, 1, 2].map((i) => top[i] * a + under[i] * (1 - a)).concat(1); };
  const page = parse(getComputedStyle(document.body).backgroundColor) || [10, 13, 24, 1];
  // the colour behind an element: its own and its ancestors' backgrounds, blended down to the page
  function behind(el) {
    const stack = [];
    for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
      const s = getComputedStyle(n);
      if (s.backgroundImage && s.backgroundImage !== "none" && n !== document.body && !/gradient\(.*transparent/.test(s.backgroundImage)) return null;   // an image: not measurable
      // a big inset box shadow paints over the background (used to dim a colour and keep the text): it counts too
      const sh = /inset/.test(s.boxShadow) && /(rgba?\([^)]+\))[^,]*?(\d{2,})px\s+inset|inset[^,]*?(\d{2,})px[^,]*?(rgba?\([^)]+\))/.exec(s.boxShadow);
      const c = parse(s.backgroundColor);
      if (sh && c && c[3] >= 1) { stack.push(parse(sh[1] || sh[4])); stack.push(c); break; }
      if (c && c[3] > 0) { stack.push(c); if (c[3] >= 1) break; }
    }
    let col = page;
    for (let i = stack.length - 1; i >= 0; i--) col = over(stack[i], col);
    return col;
  }
  const visible = (el) => { const r = el.getBoundingClientRect(); if (!r.width || !r.height) return false; const s = getComputedStyle(el); return s.visibility !== "hidden" && s.display !== "none" && +s.opacity > 0.05 && !el.closest("[hidden],[aria-hidden=true]"); };
  const desc = (el) => el.tagName.toLowerCase() + (el.id ? "#" + el.id : "") + (el.className && typeof el.className === "string" ? "." + el.className.trim().split(/\s+/).slice(0, 2).join(".") : "");
  const out = [];
  // contrast: elements with their own text
  const seen = new Set();
  for (const el of document.body.querySelectorAll("*")) {
    if (el.closest("svg") || ["SCRIPT", "STYLE", "NOSCRIPT", "OPTION"].includes(el.tagName)) continue;
    const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
    const field = ["INPUT", "SELECT", "TEXTAREA"].includes(el.tagName) && el.type !== "checkbox" && el.type !== "radio" && el.type !== "range" && el.type !== "color";
    if ((!own && !field) || !visible(el)) continue;
    if (el.disabled || el.closest("button:disabled, fieldset:disabled")) continue;          // disabled controls are exempt
    const s = getComputedStyle(el);
    let fg = parse(s.color), bg = behind(el);
    if (!fg || !bg) continue;
    fg = over([fg[0], fg[1], fg[2], fg[3] * +s.opacity], bg);
    const size = parseFloat(s.fontSize), bold = +s.fontWeight >= 600;
    const need = size >= 24 || (bold && size >= 18.66) ? 3 : 4.5;
    const r = ratio(fg, bg);
    const k = desc(el) + "|" + s.color + "|" + r.toFixed(2);
    if (r < need && !seen.has(k)) { seen.add(k); out.push({ kind: "contrast", el: desc(el), text: (el.textContent || el.value || el.placeholder || "").trim().slice(0, 40), ratio: +r.toFixed(2), need, color: s.color }); }
  }
  // placeholders
  for (const el of document.querySelectorAll("input[placeholder], textarea[placeholder]")) {
    if (!visible(el)) continue;
    const s = getComputedStyle(el, "::placeholder"), fg = parse(s.color), bg = behind(el);
    if (fg && bg) { const r = ratio(over(fg, bg), bg); if (r < 4.5) out.push({ kind: "contrast", el: desc(el) + "::placeholder", text: el.placeholder.slice(0, 40), ratio: +r.toFixed(2), need: 4.5, color: s.color }); }
  }
  // names
  const named = (el) => {
    if ((el.getAttribute("aria-label") || "").trim() || el.getAttribute("aria-labelledby") || (el.getAttribute("title") || "").trim()) return true;
    if (["INPUT", "SELECT", "TEXTAREA"].includes(el.tagName)) {
      if (el.type === "hidden" || el.type === "submit" || el.type === "button") return el.type === "hidden" || !!el.value;
      return !!(el.labels && el.labels.length);
    }
    return !!(el.textContent || "").trim() || !!el.querySelector("img[alt]:not([alt='']), svg title");
  };
  for (const el of document.querySelectorAll("button, a[href], input, select, textarea, [role=button], [role=tab]")) {
    if (!visible(el) || el.type === "hidden") continue;
    if (!named(el)) out.push({ kind: "name", el: desc(el) + (el.closest("[id]") ? " in #" + el.closest("[id]").id : ""), text: el.outerHTML.slice(0, 80) });
    if ((el.tagName === "BUTTON" || el.tagName === "A") && el.getAttribute("tabindex") === "-1" && !el.closest("[role=tablist],[role=listbox],[role=menu],[role=radiogroup]")) out.push({ kind: "keyboard", el: desc(el), text: "tabindex=-1 on a control" });
  }
  // click handlers on elements Tab cannot reach
  for (const el of document.querySelectorAll("[onclick], div[role=button], span[role=button]")) {
    if (!visible(el)) continue;
    const focusable = el.matches("button, a[href], input, select, textarea, summary, [tabindex]:not([tabindex='-1'])");
    if (!focusable) out.push({ kind: "keyboard", el: desc(el), text: "clickable but not focusable" });
  }
  return out;
}

async function focusCheck(page) {
  // press Tab through the page; every control reached must show a focus ring
  const bad = [];
  const seen = new Set();
  await page.evaluate(() => { document.activeElement && document.activeElement.blur(); window.scrollTo(0, 0); document.querySelectorAll("[data-a11y-f]").forEach((n) => delete n.dataset.a11yF); });
  for (let i = 0; i < 400; i++) {
    await page.keyboard.press("Tab");
    const r = await page.evaluate(() => {
      const el = document.activeElement;
      if (!el || el === document.body) return null;
      const s = getComputedStyle(el);
      const ring = (s.outlineStyle !== "none" && parseFloat(s.outlineWidth) >= 1) || (s.boxShadow && s.boxShadow !== "none");
      const d = el.tagName.toLowerCase() + (el.id ? "#" + el.id : "") + "[" + (el.textContent || el.getAttribute("aria-label") || "").trim().slice(0, 24) + "]";
      const again = el.dataset.a11yF === "1";
      el.dataset.a11yF = "1";
      return { d, ring, again };
    });
    if (!r) continue;
    if (r.again) break;
    seen.add(r.d + i);
    if (!r.ring) bad.push({ kind: "focus", el: r.d, text: "no visible focus ring" });
  }
  return { bad, reached: seen.size };
}

// open every tab / sub-tab of a page in turn so hidden panels are checked too
async function panels(page) {
  return page.evaluate(() => [...document.querySelectorAll("[role=tab], .tabs button, nav.tabs a, .ptab, .tab")].filter((b) => b.offsetParent).map((b, i) => { b.dataset.a11yTab = String(i); return String(i); }));
}

(async () => {
  const browser = await chromium.launch();
  let total = 0;
  const combos = [];
  for (const theme of THEMES) for (const d of [["desktop", { viewport: { width: 1400, height: 900 } }], ["phone", Object.assign({}, devices["iPhone 13"], { deviceScaleFactor: 1 })]]) combos.push([d[0] + (THEMES.length > 1 || theme !== "dark" ? " " + theme : ""), d[1], theme]);
  for (const [label, opts, theme] of combos) {
    const ctx = await browser.newContext(Object.assign({ reducedMotion: "reduce" }, opts));
    await ctx.addInitScript((t) => { try { localStorage.setItem("shipOptimizerTour.v1", "done"); localStorage.setItem("shipOptimizerTheme.v1", t); } catch (e) { /* */ } }, theme);
    for (const pg of PAGES) {
      const page = await ctx.newPage();
      await page.goto(BASE + pg);
      await page.waitForTimeout(2500);
      const found = new Map();
      const add = (list) => list.forEach((p) => found.set(p.kind + p.el + p.text, p));
      add(await page.evaluate(audit));
      for (const t of await panels(page)) {
        await page.evaluate((k) => { const b = document.querySelector(`[data-a11y-tab="${k}"]`); if (b) b.click(); }, t).catch(() => null);
        await page.waitForTimeout(300);
        add(await page.evaluate(audit));
      }
      let reached = 0;
      if (label.startsWith("desktop")) { const f = await focusCheck(page); add(f.bad); reached = f.reached; }
      const list = [...found.values()];
      total += list.length;
      console.log(`${label} ${pg}: ${list.length} problem${list.length === 1 ? "" : "s"}` + (reached ? ` (${reached} controls reached with Tab)` : ""));
      list.slice(0, 40).forEach((p) => console.log(`   ${p.kind.padEnd(8)} ${p.el} ${p.ratio ? p.ratio + ":1 (needs " + p.need + ") " + p.color : ""} "${p.text}"`));
      await page.close();
    }
    await ctx.close();
  }
  await browser.close();
  console.log(total ? `${total} problems` : "no problems found");
  process.exit(total ? 1 : 0);
})();
