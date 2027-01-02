"use strict";
// Small helpers the pages share. Loaded before the other scripts on every page (and by the Node tests that need it).
//   Util.esc(text)                    text safe to put inside HTML (& < > " escaped)
//   Util.el(tag, attrs, ...kids)      a new element: attrs "class", "text" and "style" are special, the rest are
//                                     attributes; kids are nodes or strings
//   Util.pct(v)                       0.42 -> "42%", "-" for a missing number
//   Util.inkFor(hex, dark)            readable text colour on a #rrggbb background: `dark` (default "#000") or white
//   Util.b64u(bytes) / unb64u(text)   base64url (no padding) of a Uint8Array and back; unb64u throws a readable error
//   Util.download(name, data, type)   save a Blob, or text of the given MIME type, as a file
//   Util.csv(rows)                    rows of cells -> CSV text (RFC 4180: quotes where needed, CRLF line ends)
const Util = (() => {
  const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };
  const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ESC[c]);

  function el(tag, attrs, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (k === "class") e.className = v; else if (k === "text") e.textContent = v; else if (k === "style") e.style.cssText = v; else e.setAttribute(k, v);
    }
    kids.forEach((k) => e.append(k));
    return e;
  }

  const pct = (v) => (v == null || !isFinite(+v) ? "-" : Math.round(v * 100) + "%");

  // WCAG relative luminance; pure black or white on any colour always gives 4.5:1 or more
  function inkFor(hex, dark) {
    const m = /^#([0-9a-f]{6})$/i.exec(String(hex).trim());
    if (!m) return "#fff";
    const lin = [0, 2, 4].map((i) => { const c = parseInt(m[1].slice(i, i + 2), 16) / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
    const L = 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
    return (L + 0.05) / 0.05 > 1.05 / (L + 0.05) ? dark || "#000" : "#fff";
  }

  function b64u(bytes) {
    let s = "";
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }
  function unb64u(s) {
    if (!/^[A-Za-z0-9_-]*$/.test(s)) throw new Error("the link has characters that do not belong in it (was it cut off or changed?)");
    let t = s.replace(/-/g, "+").replace(/_/g, "/");
    while (t.length % 4) t += "=";
    let bin;
    try { bin = atob(t); } catch (e) { throw new Error("the link is damaged (was it cut off?)"); }
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function download(name, data, type) {
    const url = URL.createObjectURL(data instanceof Blob ? data : new Blob([data], { type }));
    const a = el("a", { href: url, download: name });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  // a cell that starts with = + - @ would run as a formula in a spreadsheet: quoted with a leading ' (numbers stay numbers)
  function csvCell(v) {
    if (v == null) return "";
    if (typeof v === "number") return isFinite(v) ? String(v) : "";
    let t = String(v);
    if (/^[=+\-@\t\r]/.test(t) && !/^-?\d+(\.\d+)?$/.test(t)) t = "'" + t;
    return /[",\r\n']/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t;
  }
  const csv = (rows) => rows.map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";

  return { esc, el, pct, inkFor, b64u, unb64u, download, csv };
})();
if (typeof module !== "undefined" && module.exports) module.exports = Util;
