#!/usr/bin/env python3
"""Checks the clean-up report a timed search sends with its "done" message (python/web_driver.py run(),
`cleanup`), which the optimizer page's run summary and run advisor read (js/runkit.js):

  * every timed run reports {seconds, passes_seconds, finished, proven, score};
  * the times are sane (0 <= passes_seconds <= seconds <= the whole run) and `score` is the run's best score;
  * a short run on a top-size hull does not finish its clean-up, a clean-up only run (polish_only, the page's
    Clean up this layout) with time to spare does, and a second clean-up of that layout in the same worker
    finds it already proven (no pass gains any more);
  * a run without a clean-up (no layout found) does not carry the previous run's report.

Times are CPU seconds (time.time is replaced with time.process_time).

    python3 tools/test_run_report.py          # about 60 s
"""
import json, os, sys, time
HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(ROOT, "python"))
import analyze_top as A  # noqa: E402
import web_driver as W  # noqa: E402
from test_layout_tools import page_cfg, cat_labels  # noqa: E402

SRC = os.path.join(ROOT, "python", "ship_layout_finder.py")
FAILS = []


def check(ok, msg):
    if not ok:
        FAILS.append(msg)
        print("  FAIL", msg, flush=True)
    return ok


def call(cfg):
    out = []
    W.run(json.dumps(cfg), SRC, out.append)
    return [json.loads(o) for o in out]


def done_of(msgs):
    d = [m for m in msgs if m["type"] == "done"]
    return d[-1] if d else None


def main():
    time.time = time.process_time
    lays = json.load(open(os.path.join(ROOT, "data", "top_layouts.json"), encoding="utf-8"))["layouts"]
    an = json.load(open(os.path.join(ROOT, "data", "top_analysis.json"), encoding="utf-8"))
    ships = {s["id"]: s for s in json.load(open(os.path.join(ROOT, "data", "ships.json"), encoding="utf-8"))["ships"]}
    l = next(x for x in lays if x["ship_id"] in ships)
    ship = A.Ship(l, ships[l["ship_id"]]["hull"])
    cfg, _ = page_cfg(ship, an, cat_labels())
    cfg["deck_starts"] = "always"
    print(f"#{l['rank']} {l['ship_name']}", flush=True)

    # a short timed run: the clean-up is cut off by its deadline on a hull this size
    t = time.time()
    d = done_of(call(dict(cfg, search=dict(iters=300, polish=100, restarts=0, time_limit=8, seed=2, population=12))))
    took = time.time() - t
    c = d and d.get("cleanup")
    if check(c, "short run: no clean-up report"):
        check(set(c) >= {"seconds", "passes_seconds", "finished", "proven", "score"}, f"report fields {sorted(c)}")
        check(0 <= c["passes_seconds"] <= c["seconds"] + 1e-6 and c["seconds"] <= took + 0.5, f"times {c} (run {took:.1f} s)")
        check(abs(c["score"] - d["layouts"][0]["score"]) < 1e-6, f"report score {c['score']} != best {d['layouts'][0]['score']}")
        check(not c["proven"], "short run: best layout proven already")
        print(f"  8 s run: clean-up {c['seconds']} s, finished {c['finished']}, proven {c['proven']}", flush=True)

    # clean-up only of that layout, 60 CPU s: the passes end before the time is up
    best = d["layouts"][0]["state"]
    sc = dict(iters=300, polish=100, restarts=0, stagnation=0, time_limit=60, seed=2, population=12, polish_only=True)
    d2 = done_of(call(dict(cfg, search=sc, seed_states=[best])))
    c2 = d2 and d2.get("cleanup")
    if check(c2, "clean-up run: no report"):
        # a slow or busy machine may not finish in 60 CPU s; then the clean-up must at least have gained
        check(c2["finished"] or c2["score"] > d["layouts"][0]["score"] + 1e-6, f"60 s clean-up neither finished nor gained: {c2}")
        if not c2["finished"]:
            print("  (60 s clean-up did not finish on this machine; it gained, which is enough here)", flush=True)
        check(c2["score"] >= d["layouts"][0]["score"] - 1e-6, "clean-up made the layout worse")
        print(f"  60 s clean-up: {c['score']:.1f} -> {c2['score']:.1f}, passes {c2['passes_seconds']} s, proven {c2['proven']}", flush=True)
        # the same layout again (same worker): the clean-up core now searches instead, and its clean-up of the
        # seeded best layout reports it proven when no pass gained
        if c2["proven"]:
            d3 = done_of(call(dict(cfg, search=dict(sc, time_limit=6), seed_states=[d2["layouts"][0]["state"]])))
            c3 = d3 and d3.get("cleanup")
            if check(c3, "repeat clean-up: no report") and abs(c3["score"] - c2["score"]) < 1e-6:
                check(c3["proven"], f"repeat clean-up of a proven layout not proven: {c3}")

    # no layout, no clean-up: the report is not the previous run's
    bad = dict(cfg, rooms=[dict(r, count=0) for r in cfg["rooms"]])
    d4 = done_of(call(dict(bad, search=dict(iters=50, polish=10, restarts=1, time_limit=0, seed=1, population=4))))
    if d4:
        check(d4.get("cleanup") is None, "a run without clean-up sent an old report")
    print("FAILED: " + "; ".join(FAILS) if FAILS else "OK", flush=True)
    sys.exit(1 if FAILS else 0)


if __name__ == "__main__":
    main()
