"use strict";
// Touch help for SVG pictures (optimizer page and Top 100 page). Phones show no hover text, so:
//   TapTip.attach(root)      a tap (touch or pen) on any SVG shape with a <title> shows that text in a small box
//                            next to the finger; a tap elsewhere, Escape or scrolling hides it. Mouse users keep
//                            the browser's own hover text.
//   TapTip.fitLabels(svg)    when a picture is drawn much smaller than its own size (a wide hull on a phone), the
//                            centred labels inside rooms and overlay cells are enlarged to about 11 px on screen,
//                            as far as their room's box allows; at full size they go back to their own size.
//   TapTip.watchLabels(box)  fitLabels on every picture drawn into box (and again on resize).
const TapTip = (() => {
  const MIN_PX = 11;          // smallest label size on screen
  let tip = null, marked = null;
  function hide() {
    if (tip) tip.hidden = true;
    if (marked) { marked.classList.remove("tapmark"); marked = null; }
  }
  function show(text, x, y, target) {
    if (!tip) {
      tip = document.createElement("div");
      tip.className = "taptip";
      tip.setAttribute("role", "status");
      document.body.append(tip);
    }
    hide();
    tip.textContent = text;
    tip.hidden = false;
    const vw = document.documentElement.clientWidth, vh = window.innerHeight;
    const w = tip.offsetWidth, h = tip.offsetHeight;
    let left = Math.min(Math.max(8, x - w / 2), vw - w - 8);
    let top = y - h - 18;
    if (top < 8) top = Math.min(vh - h - 8, y + 22);
    tip.style.left = left + "px";
    tip.style.top = top + "px";
    if (target) { marked = target; target.classList.add("tapmark"); }
  }
  // the shape (or group) the tap is on that carries a <title>
  function titled(node, root) {
    for (let n = node; n && n !== root && n.nodeType === 1; n = n.parentNode) {
      if (!(n instanceof SVGElement)) return null;
      const t = [...n.children].find((c) => c.tagName.toLowerCase() === "title");
      if (t && t.textContent.trim()) return { el: n, text: t.textContent.trim() };
    }
    return null;
  }
  function attach(root) {
    let down = null;
    root.addEventListener("pointerdown", (e) => { down = e.pointerType === "mouse" ? null : { x: e.clientX, y: e.clientY, t: Date.now() }; }, { passive: true });
    root.addEventListener("pointerup", (e) => {
      if (!down || e.pointerType === "mouse") return;
      const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y) > 12 || Date.now() - down.t > 800;
      down = null;
      if (moved) return;
      const hit = titled(e.target, root);
      if (!hit) { hide(); return; }
      show(hit.text, e.clientX, e.clientY, hit.el.tagName.toLowerCase() === "g" ? hit.el.querySelector("rect") || hit.el : hit.el);
    });
    document.addEventListener("pointerdown", (e) => { if (!root.contains(e.target)) hide(); }, { passive: true });
    document.addEventListener("keydown", (e) => { if (e.key === "Escape") hide(); });
    window.addEventListener("scroll", hide, { passive: true });
    window.addEventListener("resize", hide);
  }

  function fitLabels(svg) {
    if (!svg || !svg.viewBox || !svg.viewBox.baseVal || !svg.viewBox.baseVal.width) return;
    const shown = svg.getBoundingClientRect().width;
    if (!shown) return;
    const scale = shown / svg.viewBox.baseVal.width;
    svg.querySelectorAll('text[text-anchor="middle"]').forEach((t) => {
      const box = t.parentNode && t.parentNode.querySelector && t.parentNode.querySelector(":scope > rect");
      if (!box) return;
      if (!t.dataset.fs0) { t.dataset.fs0 = t.getAttribute("font-size") || "13"; t.dataset.y0 = t.getAttribute("y") || "0"; }
      const fs0 = +t.dataset.fs0;
      if (fs0 * scale >= MIN_PX) { t.setAttribute("font-size", fs0); t.setAttribute("y", t.dataset.y0); return; }
      const bw = +box.getAttribute("width") || 0, bh = +box.getAttribute("height") || 0, by = +box.getAttribute("y") || 0;
      const chars = Math.max(1, t.textContent.length);
      const fs = Math.max(fs0, Math.min(MIN_PX / scale, bh * 0.8, bw / (0.62 * chars)));
      t.setAttribute("font-size", fs.toFixed(1));
      t.setAttribute("y", (by + bh / 2 + fs * 0.36).toFixed(1));
    });
  }
  function watchLabels(box) {
    let queued = false;
    const run = () => { queued = false; box.querySelectorAll("svg").forEach(fitLabels); };
    const later = () => { if (!queued) { queued = true; requestAnimationFrame(run); } };
    new MutationObserver(later).observe(box, { childList: true, subtree: true, attributeFilter: ["class"] });
    window.addEventListener("resize", later);
    later();
  }
  return { attach, fitLabels, watchLabels, hide, MIN_PX };
})();

// optimizer page: the layout picture; Top 100 page: every picture
if (document.getElementById("layoutSvg")) {
  TapTip.attach(document.getElementById("layoutSvg"));
  TapTip.watchLabels(document.getElementById("layoutSvg"));
} else if (document.querySelector("main")) {
  TapTip.attach(document.querySelector("main"));
}
