#!/usr/bin/env python3
"""Checks web_driver.score_variants (the optimizer page's Room list tuner and Compare matrix, js/worker.js "variants"):

  * score only (seconds 0): a layout of the page's own room list gets the same score as score_layout, and its terms
    add up to the shown score;
  * a room added (a template of the current layout with one room more) or removed is placed, legal, and keeps the
    other rooms where they were before the clean-up;
  * with a clean-up time, a variant never ends below its starting score and the call keeps to its time budget;
  * a variant that cannot be built (a room bigger than the hull) is an error item, not a failed call.

    python3 tools/test_variants.py
"""
import json, os, sys, time
HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(ROOT, "python"))
import analyze_top as A  # noqa: E402
import web_driver as W  # noqa: E402
from test_layout_tools import page_cfg, cat_labels, call, SRC  # noqa: E402

FAILS = []


def check(ok, msg):
    if not ok:
        FAILS.append(msg)
        print("  FAIL", msg, flush=True)
    return ok


def main():
    lays = json.load(open(os.path.join(ROOT, "data", "top_layouts.json"), encoding="utf-8"))["layouts"]
    an = json.load(open(os.path.join(ROOT, "data", "top_analysis.json"), encoding="utf-8"))
    ships = {s["id"]: s for s in json.load(open(os.path.join(ROOT, "data", "ships.json"), encoding="utf-8"))["ships"]}
    l = next(l for l in lays if l["ship_id"] in ships)
    ship = A.Ship(l, ships[l["ship_id"]]["hull"])
    cfg, rooms = page_cfg(ship, an, cat_labels())
    m = W.build_module(cfg, SRC)
    st = dict(pos=[(r["x"], r["y"]) for r in rooms], lifts=list(ship.lifts), vents=[])
    st["vents"] = A.legal_vents(m, st, ship.vents)
    ref = call(W.score_layout, cfg, layout=st, id=1)[-1]["layout"]
    check(ref is not None, "score_layout could not score the top layout")
    tpl = dict(rooms=[[r["x"], r["y"], r["w"], r["h"], r["cat"]] for r in ref["rooms"]], lifts=ref["lifts"], vents=ref["vents"])

    # 1) score only
    t = time.time()
    out = call(W.score_variants, cfg, id=5, seconds=0, variants=[dict(key="base", layout=st)])
    check([o["type"] for o in out] == ["variants_part", "variants"] and out[-1]["id"] == 5, f"messages: {[o['type'] for o in out]}")
    it = out[-1]["items"][0]
    check(it["error"] is None and it["layout"], f"base variant failed: {it['error']}")
    check(abs(it["layout"]["final_score"] - ref["final_score"]) < 1e-6, f"score {it['layout']['final_score']} != score_layout {ref['final_score']}")
    check(abs(sum(p for _, _, p in it["terms"]) - it["layout"]["final_score"]) < 1e-3, "terms do not add up to the shown score")
    print(f"score only: {it['layout']['final_score']:.1f} in {time.time() - t:.2f} s")

    # 2) add one room of the first row, remove one of the last row
    rows = cfg["rooms"]
    add = [dict(r) for r in rows]
    add[0]["count"] += 1
    rem = [dict(r) for r in rows]
    rem[-1]["count"] -= 1
    last = max(i for i, r in enumerate(ref["rooms"]) if r["label"] == rows[-1]["name"])
    tpl_rem = dict(tpl, rooms=[q for i, q in enumerate(tpl["rooms"]) if i != last])
    big = [dict(r) for r in rows] + [dict(name="Huge", cat="laser", catLabel="Laser", kind="combat", w=60, h=2, count=1, armor="")]
    t = time.time()
    out = call(W.score_variants, cfg, id=6, seconds=1.5, variants=[
        dict(key="base", layout=st), dict(key="add", rooms=add, template=tpl), dict(key="rem", rooms=rem, template=tpl_rem),
        dict(key="big", rooms=big, template=tpl)])
    took = time.time() - t
    items = {i["key"]: i for i in out[-1]["items"]}
    check(took < 4 * 1.5 + 10, f"4 variants at 1.5 s took {took:.1f} s")
    for k in ("base", "add", "rem"):
        i = items[k]
        if not check(i["error"] is None and i["layout"], f"{k}: {i['error']}"):
            continue
        check(i["layout"]["score"] >= i["start_score"] - 1e-6, f"{k}: clean-up ended below its start ({i['layout']['score']} < {i['start_score']})")
        print(f"{k}: {len(i['layout']['rooms'])} rooms, start {i['start_score']:.1f} -> {i['layout']['score']:.1f} ({i['elapsed']:.1f} s)")
    check(len(items["add"]["layout"]["rooms"]) == len(ref["rooms"]) + 1, "added room missing")
    check(len(items["rem"]["layout"]["rooms"]) == len(ref["rooms"]) - 1, "removed room still there")
    check(items["big"]["error"] and items["big"]["layout"] is None, f"an impossible room did not give an error item: {items['big']}")
    print(f"big: {items['big']['error']}")
    # no clean-up: an added room keeps every other room where it was
    out = call(W.score_variants, cfg, id=7, seconds=0, variants=[dict(key="add", rooms=add, template=tpl)])
    i = out[-1]["items"][0]
    if check(i["layout"], f"add without clean-up: {i['error']}"):
        old = {(r["x"], r["y"], r["w"], r["h"]) for r in ref["rooms"]}
        new = {(r["x"], r["y"], r["w"], r["h"]) for r in i["layout"]["rooms"]}
        check(len(old - new) <= 1, f"{len(old - new)} rooms moved when one was added without clean-up")
    out = call(W.score_variants, cfg, id=8, variants=[])
    check(out[-1]["type"] == "tool_error", "an empty variant list is not an error")
    print("FAILED: " + "; ".join(FAILS) if FAILS else "all variant checks passed")
    sys.exit(1 if FAILS else 0)


if __name__ == "__main__":
    main()
