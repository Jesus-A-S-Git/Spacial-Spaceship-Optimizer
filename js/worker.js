// Runs the Python optimizer in a Web Worker so the page stays responsive.
// Python comes from Pyodide (CPython compiled to WebAssembly), loaded from a CDN.
importScripts("https://cdn.jsdelivr.net/pyodide/v0.26.4/full/pyodide.js");

const PY_FILES = ["ship_layout_finder.py", "web_driver.py"];
let pyPromise = null;

function getPython() {
  if (!pyPromise) {
    pyPromise = (async () => {
      postMessage({ type: "status", msg: "Loading Python runtime (first visit downloads ~10 MB, then it is cached)..." });
      const py = await loadPyodide();
      for (const name of PY_FILES) {
        const url = new URL("../python/" + name, self.location.href);
        const res = await fetch(url);
        if (!res.ok) throw new Error("Could not load " + url + " (" + res.status + ")");
        py.FS.writeFile("/home/pyodide/" + name, await res.text());
      }
      postMessage({ type: "ready" });
      return py;
    })();
    pyPromise.catch(() => { pyPromise = null; });
  }
  return pyPromise;
}

// One call at a time: the request goes through Python globals, so a second message that arrives while the first
// is still waiting for Python to load must not overwrite them before the first call has read them.
let queue = Promise.resolve();
self.onmessage = (e) => { queue = queue.then(() => handle(e.data)); };

async function handle(msg) {
  try {
    const py = await getPython();
    // start = a search (web_driver.run); score / edits = the layout tools (score one given layout, or find its
    // best single hand edits; web_driver.score_layout / suggest_edits), answered with "scored" / "edits"
    // terms = the layout editor's score split (web_driver.score_breakdown); details = read-only per-room walking times
    // and the score split (web_driver.layout_details: overlays, Compare two layouts); many = one room at many spots
    // (web_driver.score_many: the editor's What if heatmap, answered with "many_part" messages, then "many")
    // variants = layouts of other room lists / hulls scored or briefly cleaned up (web_driver.score_variants: the Room
    // list tuner and the Compare matrix, answered with "variants_part" messages, then "variants")
    const entry = { start: "run", score: "score_layout", edits: "suggest_edits", terms: "score_breakdown", details: "layout_details", many: "score_many", variants: "score_variants" }[msg.type];
    if (!entry) return;
    py.globals.set("CFG_JSON", JSON.stringify(msg.type === "start" ? msg.cfg : Object.assign({}, msg.cfg, { id: msg.id })));
    py.globals.set("EMIT", (s) => postMessage(JSON.parse(s)));
    await py.runPythonAsync(`
import sys
sys.path.insert(0, "/home/pyodide")
import web_driver
web_driver.${entry}(CFG_JSON, "/home/pyodide/ship_layout_finder.py", EMIT)
`);
  } catch (err) {
    postMessage({ type: msg.type === "start" ? "error" : "tool_error", id: msg.id, message: String((err && err.message) || err) });
  }
}

// Start loading Python immediately so it is ready when the user presses Start.
getPython().catch((err) => postMessage({ type: "error", message: String((err && err.message) || err) }));
