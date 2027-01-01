#!/usr/bin/env python3
"""Checks how a timed search (python/web_driver.py run(), the page's time mode) reports its cleaned-up best layout:

  * each time the final clean-up improves the best layout, the page gets a "best" message with it at once (the
    Best tab shows the cleaned-up layout during the clean-up, and a search stopped then keeps it);
  * every "best" message is at least as good as the one before, and the last one is the layout the run ends with;
  * the reported layout scores the same when the page re-scores it (score_layout, as the editor does), and the
    same as the engine's own score of it (finalize);
  * the run ends near its time limit (search, then the final clean-up: at most 20% more, at least 4 s).

Times are CPU seconds (time.time is replaced with time.process_time), so the test does not depend on how busy
the machine is.

    python3 tools/test_cleanup_report.py          # 1 ship (about 30 s)
    python3 tools/test_cleanup_report.py --ships 2
"""
import argparse, json, os, sys, time
HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(ROOT, "python"))
import analyze_top as A  # noqa: E402
import web_driver as W  # noqa: E402
from test_layout_tools import page_cfg, cat_labels  # noqa: E402

SRC = os.path.join(ROOT, "python", "ship_layout_finder.py")
FAILS = []
CLEAN_LOG = "Final clean-up"


def check(ok, msg):
    if not ok:
        FAILS.append(msg)
        print("  FAIL", msg, flush=True)
    return ok


def call(fn, cfg):
    out = []
    fn(json.dumps(cfg), SRC, out.append)
    return [json.loads(o) for o in out]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--ships", type=int, default=1)
    ap.add_argument("--seconds", type=float, default=12)
    a = ap.parse_args()
    time.time = time.process_time              # CPU seconds (the engine reads time.time for its deadlines)
    lays = json.load(open(os.path.join(ROOT, "data", "top_layouts.json"), encoding="utf-8"))["layouts"]
    an = json.load(open(os.path.join(ROOT, "data", "top_analysis.json"), encoding="utf-8"))
    ships = {s["id"]: s for s in json.load(open(os.path.join(ROOT, "data", "ships.json"), encoding="utf-8"))["ships"]}
    labels = cat_labels()
    picked, hulls = [], set()
    for l in lays:
        if l["ship_id"] in ships and l["ship_id"] not in hulls:
            hulls.add(l["ship_id"])
            picked.append(l)
        if len(picked) >= a.ships:
            break
    for l in picked:
        ship = A.Ship(l, ships[l["ship_id"]]["hull"])
        cfg, _ = page_cfg(ship, an, labels)
        cfg["deck_starts"] = "always"
        T = a.seconds
        print(f"#{l['rank']} {l['ship_name']}: timed run of {T:.0f} CPU seconds", flush=True)
        t = time.time()
        msgs = call(W.run, dict(cfg, search=dict(iters=300, polish=100, restarts=0, time_limit=T, seed=3, population=12)))
        took = time.time() - t
        bests = [m for m in msgs if m["type"] == "best"]
        done = [m for m in msgs if m["type"] == "done"]
        if not check(done and done[-1]["layouts"], "run ended without layouts") or not check(bests, "no best message"):
            continue
        done = done[-1]
        final = done["layouts"][0]
        scores = [b["score"] for b in bests]
        check(all(y >= x - 1e-6 for x, y in zip(scores, scores[1:])), f"best messages got worse: {scores}")
        check(bests[-1]["layouts"][0]["state"] == final["state"], "last best message is not the final layout")
        check(abs(bests[-1]["score"] - final["score"]) < 1e-6, "last best score differs from the final one")
        # the best messages sent during the clean-up (after its log line, before the run's last one)
        k = next((i for i, m in enumerate(msgs) if m["type"] == "log" and CLEAN_LOG in m["msg"]), None)
        if check(k is not None, "no final clean-up"):
            before = max((m["score"] for m in msgs[:k] if m["type"] == "best"), default=float("-inf"))
            during = [m for m in msgs[k:] if m["type"] == "best"][:-1]
            if final["score"] > before + 1e-6:
                check(during and abs(during[-1]["score"] - final["score"]) < 1e-6,
                      f"the clean-up raised the best {before:.1f} -> {final['score']:.1f} but the page only heard at the end")
            print(f"  before the clean-up {before:.1f}, after {final['score']:.1f}, "
                  f"{len(during)} best message(s) during it", flush=True)
        # the page / editor re-score the shown layout: same score; so does the engine itself
        sc = [m for m in call(W.score_layout, dict(cfg, layout=final["state"], id=1)) if m["type"] == "scored"]
        if check(sc and sc[0]["layout"], "score_layout gave no result"):
            check(abs(sc[0]["layout"]["score"] - final["score"]) < 1e-6,
                  f"re-scored {sc[0]['layout']['score']:.2f} != reported {final['score']:.2f}")
        m = W.build_module(cfg, SRC)
        st = {k2: [tuple(v) for v in final["state"][k2]] for k2 in ("pos", "lifts", "vents")}
        check(abs(m.finalize(st)[0] - final["score"]) < 1e-6, "engine score differs from the reported one")
        # the run ends near its time limit: search + final clean-up (at least 4 s, at most 30 s) + one step
        limit = T + max(4.0, min(30.0, 0.2 * T)) + 0.5 * T
        check(took <= limit, f"run took {took:.1f} s, more than {limit:.1f} s")
        print(f"  {len(bests)} best messages, {scores[0]:.1f} -> {scores[-1]:.1f}, {took:.1f} s", flush=True)
    print("FAILED: " + "; ".join(FAILS) if FAILS else "OK", flush=True)
    sys.exit(1 if FAILS else 0)


if __name__ == "__main__":
    main()
