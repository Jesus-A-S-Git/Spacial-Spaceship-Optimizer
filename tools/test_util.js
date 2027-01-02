#!/usr/bin/env node
// Tests of js/util.js (the helpers the pages share) and of how the pages load it:
//   * esc, pct, inkFor give what the old per-file copies gave;
//   * b64u / unb64u round-trip random bytes, match Node's base64url, and reject damaged text with a readable error;
//   * el builds elements (checked with a tiny fake document);
//   * every page loads js/util.js before any script that uses Util, and no script defines its own copy again.
//     node tools/test_util.js
"use strict";
const fs = require("fs"), path = require("path");
const ROOT = path.join(__dirname, "..");
const Util = require(path.join(ROOT, "js/util.js"));
let checks = 0, fails = 0;
const ok = (c, msg) => { checks++; if (!c) { fails++; console.log("FAIL", msg); } };

// esc
ok(Util.esc(`<a href="x">&</a>`) === "&lt;a href=&quot;x&quot;&gt;&amp;&lt;/a&gt;", "esc");
ok(Util.esc(5) === "5" && Util.esc("it's") === "it's", "esc numbers, single quotes kept");

// pct
ok(Util.pct(0.425) === "43%" && Util.pct(1) === "100%" && Util.pct(0) === "0%", "pct");
ok(Util.pct(null) === "-" && Util.pct(undefined) === "-" && Util.pct("x") === "-" && Util.pct(Infinity) === "-", "pct missing");

// inkFor: black on light colours, white on dark ones, the dark colour can be chosen
ok(Util.inkFor("#ffffff") === "#000" && Util.inkFor("#000000") === "#fff", "inkFor extremes");
ok(Util.inkFor("#fbb315") === "#000" && Util.inkFor("#1757ac") === "#fff", "inkFor mid colours");
ok(Util.inkFor("#FBB315", "#0c111b") === "#0c111b", "inkFor dark colour and upper case");
ok(Util.inkFor("red") === "#fff" && Util.inkFor("") === "#fff", "inkFor not a #rrggbb colour");
// the choice always reaches 4.5:1 (WCAG AA) for every grey
const lum = (v) => { const c = v / 255; const l = c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; return l; };
for (let g = 0; g < 256; g += 5) {
  const hex = "#" + g.toString(16).padStart(2, "0").repeat(3), L = lum(g);
  const ink = Util.inkFor(hex), r = ink === "#000" ? (L + 0.05) / 0.05 : 1.05 / (L + 0.05);
  ok(r >= 4.5, `inkFor contrast ${hex}: ${r.toFixed(2)}`);
}

// base64url
let seed = 7;
const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed; };
for (const n of [0, 1, 2, 3, 4, 5, 100, 0x8000 - 1, 0x8000, 0x8000 + 1, 70000]) {
  const b = new Uint8Array(n).map(() => rnd() & 255);
  const t = Util.b64u(b);
  ok(t === Buffer.from(b).toString("base64url"), `b64u matches Node base64url (${n} bytes)`);
  ok(/^[A-Za-z0-9_-]*$/.test(t), `b64u alphabet (${n} bytes)`);
  ok(Buffer.from(Util.unb64u(t)).equals(Buffer.from(b)), `unb64u round trip (${n} bytes)`);
}
const throws = (f, re) => { try { f(); return false; } catch (e) { return re.test(e.message); } };
ok(throws(() => Util.unb64u("ab+c"), /characters that do not belong/), "unb64u rejects + and /");
ok(throws(() => Util.unb64u("a b"), /characters that do not belong/), "unb64u rejects spaces");
ok(throws(() => Util.unb64u("abcde"), /damaged/), "unb64u rejects a cut-off code");

// el with a fake document
global.document = {
  createElement(tag) {
    const e = { tag, attrs: {}, kids: [], style: {}, className: "", textContent: "",
      setAttribute(k, v) { this.attrs[k] = String(v); }, append(k) { this.kids.push(k); } };
    return e;
  },
};
const e = Util.el("button", { class: "a b", text: "Go", style: "color:red", "aria-pressed": false, title: "t" }, "x", Util.el("i"));
ok(e.tag === "button" && e.className === "a b" && e.textContent === "Go" && e.style.cssText === "color:red", "el class, text, style");
ok(e.attrs["aria-pressed"] === "false" && e.attrs.title === "t" && !("class" in e.attrs), "el attributes (false stays \"false\")");
ok(e.kids.length === 2 && e.kids[0] === "x" && e.kids[1].tag === "i", "el kids");
ok(Util.el("p", null).tag === "p", "el without attributes");
delete global.document;

// pages: js/util.js first, before any script that uses it
const PAGES = ["index.html", "analyze.html", "battle.html", "editor.html"];
const usesUtil = (f) => { const t = fs.readFileSync(path.join(ROOT, "js", f), "utf8"); return /\bUtil\.|=\s*Util\b/.test(t); };
const users = new Set(fs.readdirSync(path.join(ROOT, "js")).filter((f) => f !== "util.js" && usesUtil(f)).map((f) => "js/" + f));
ok(users.size >= 5, `scripts using Util: ${[...users].join(", ")}`);
const loadedSomewhere = new Set();
for (const p of PAGES) {
  const srcs = [...fs.readFileSync(path.join(ROOT, p), "utf8").matchAll(/<script src="([^"]+)"/g)].map((m) => m[1]);
  srcs.forEach((s) => loadedSomewhere.add(s));
  const at = srcs.indexOf("js/util.js");
  // (js/theme.js comes first, in <head>, so a light page never paints dark; it does not use Util)
  ok(at >= 0 && srcs.slice(0, at).every((s) => !users.has(s)), `${p} loads js/util.js before every script that uses it (at ${at})`);
  srcs.forEach((s, i) => { if (users.has(s)) ok(at >= 0 && at < i, `${p}: ${s} uses Util, js/util.js must come before it`); });
}
for (const u of users) ok(loadedSomewhere.has(u) || u === "js/worker.js", `${u} uses Util and is on a page`);

// no script brings back its own copy of a shared helper (the escaping one-liner, the base64url code)
for (const f of fs.readdirSync(path.join(ROOT, "js"))) {
  if (f === "util.js") continue;
  const src = fs.readFileSync(path.join(ROOT, "js", f), "utf8");
  ok(!/\(\{ "&": "&amp;", "<": "&lt;"/.test(src), `js/${f} has its own HTML escaping (use Util.esc)`);
  ok(!/btoa\([^)]*\)\.replace\(\/\\\+\/g, "-"\)/.test(src), `js/${f} has its own base64url (use Util.b64u)`);
}

console.log(fails ? `${fails} of ${checks} checks FAILED` : `OK (${checks} checks)`);
process.exit(fails ? 1 : 0);
