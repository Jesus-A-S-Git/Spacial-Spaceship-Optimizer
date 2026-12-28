#!/usr/bin/env python3
"""Checks the layout tools of python/web_driver.py (the page's "Import a layout" and "Find better edits"):

  * score_layout scores a given layout exactly as the engine does (real top-100 player layouts on their own hulls)
    and returns the same structure as the search, and names what does not fit (room off the hull, rooms on top of
    each other, a lift through a room, a vent on a room, a room count that does not match the room list);
  * suggest_edits finishes by its deadline, every edit it lists really gains what it says (the edited layout,
    scored again with score_layout, gives the listed score) and cuts off no more rooms; edits can be applied one
    after another;
  * run() with the layout in seed_states and polish_only (Clean up this layout) starts from it and never ends
    worse than it.

    python3 tools/test_layout_tools.py                  # 2 ships (about a minute)
    python3 tools/test_layout_tools.py --ships 4
    python3 tools/test_layout_tools.py --dump out.json  # also write page-style layouts for tools/test_layoutio.js
"""
import argparse, json, os, re, sys, time
HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(ROOT, "python"))
import analyze_top as A  # noqa: E402
import web_driver as W  # noqa: E402

SRC = os.path.join(ROOT, "python", "ship_layout_finder.py")
FAILS = []
# the page's default weights (js/app.js DEFAULTS.settings, top-player style)
PAGE = dict(MIN_LIFTS=1, MAX_LIFTS=4, PRIORITY_WEIGHT=3, W_ARMOR=5, W_TRAVEL=0.75, W_CORNER=0.4, W_DETOUR=20, W_DETOUR_MAX=6,
            W_DISC=20, W_LIFT_COUNT=18, W_GAP=2.5, W_BONUS_3X2=10, W_BONUS_2X2=5, W_BOOST=20, W_PATTERN=3, W_SHELL=3,
            W_NC_CLUSTER=15, W_LIFT_DENSITY=20, W_GATE=10)


def check(ok, msg):
    if not ok:
        FAILS.append(msg)
        print("  FAIL", msg, flush=True)
    return ok


def cat_labels():
    """Category id -> label, from js/categories.js (as the page sends them)."""
    txt = open(os.path.join(ROOT, "js", "categories.js"), encoding="utf-8").read()
    return dict(re.findall(r'id: "(\w+)", label: "([^"]+)"', txt))


def call(fn, cfg, **extra):
    out = []
    fn(json.dumps(dict(cfg, **extra)), SRC, out.append)
    return [json.loads(o) for o in out]


def page_cfg(ship, an, labels):
    cfg, rooms = A.ship_cfg(ship, an["patterns"])
    cfg["settings"].update(PAGE)
    cfg["settings"]["MAX_LIFTS"] = max(4, len(ship.lifts))
    for r in cfg["rooms"]:
        r["catLabel"] = labels.get(r["cat"], r["cat"])
    cfg["top50_priors"] = an.get("priors")
    cfg["place_bonus_rooms"] = True
    return cfg, rooms


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--ships", type=int, default=2)
    ap.add_argument("--dump")
    a = ap.parse_args()
    lays = json.load(open(os.path.join(ROOT, "data", "top_layouts.json"), encoding="utf-8"))["layouts"]
    an = json.load(open(os.path.join(ROOT, "data", "top_analysis.json"), encoding="utf-8"))
    ships = {s["id"]: s for s in json.load(open(os.path.join(ROOT, "data", "ships.json"), encoding="utf-8"))["ships"]}
    labels = cat_labels()
    picked, hulls = [], set()
    for l in lays:                               # different hulls
        if l["ship_id"] in ships and l["ship_id"] not in hulls:
            hulls.add(l["ship_id"])
            picked.append(l)
        if len(picked) >= a.ships:
            break
    dump = []
    for l in picked:
        ship = A.Ship(l, ships[l["ship_id"]]["hull"])
        cfg, rooms = page_cfg(ship, an, labels)
        m = W.build_module(cfg, SRC)
        st = dict(pos=[(r["x"], r["y"]) for r in rooms], lifts=list(ship.lifts), vents=[])
        st["vents"] = A.legal_vents(m, st, ship.vents)
        print(f"{l['ship_name']} (rank {l['rank']}): {m.NR} rooms, {len(st['lifts'])} lifts, {len(st['vents'])} vents", flush=True)

        # 1) score the real layout: same score as the engine, same structure as the search
        t = time.time()
        r = call(W.score_layout, cfg, layout=st, id=7)[-1]
        check(r["type"] == "scored" and r["id"] == 7 and r["layout"], f"score_layout did not score the real layout: {r}")
        if not r.get("layout"):
            continue
        lay = r["layout"]
        want = m.finalize(m.clone(st))[0]
        check(abs(lay["score"] - want) < 1e-6, f"score {lay['score']} != engine {want}")
        check(set(lay) >= {"score", "final_score", "grid", "rooms", "bonus", "lifts", "vents", "armor", "stats", "state"}, "layout structure differs from the search's")
        check([tuple(p) for p in lay["state"]["pos"]] == [tuple(p) for p in st["pos"]], "state changed by scoring")
        print(f"  scored {lay['score']:.1f} in {time.time() - t:.2f} s", flush=True)
        dump.append(dict(ship=l["ship_name"], hull=cfg["hull"], rows=cfg["rooms"], layout=lay))

        # 2) problems are named
        bad = m.clone(st)
        bad["pos"][0] = (-3, 0)
        r = call(W.score_layout, cfg, layout=bad, id=1)[-1]
        check(r["layout"] is None and any("outside the hull" in p for p in r["problems"]), f"room off the grid not reported: {r['problems']}")
        bad = m.clone(st)
        same = next((q for q in range(1, m.NR) if m.ROOMS[q][2:4] == m.ROOMS[0][2:4]), None)
        bad["pos"][1 if same is None else same] = bad["pos"][0]
        r = call(W.score_layout, cfg, layout=bad, id=1)[-1]
        check(r["layout"] is None and any("overlaps" in p or "sticks out" in p or "resource" in p for p in r["problems"]), f"overlap not reported: {r['problems']}")
        if st["lifts"]:
            bad = m.clone(st)
            x0, y0 = st["pos"][0]
            bad["lifts"] = [(x0, y0, y0 + 1)] + bad["lifts"][1:]
            r = call(W.score_layout, cfg, layout=bad, id=1)[-1]
            check(r["layout"] is None and any("lift" in p for p in r["problems"]), f"lift through a room not reported: {r['problems']}")
        bad = m.clone(st)
        bad["lifts"] = [(st["pos"][0][0], -3, 2)]
        r = call(W.score_layout, cfg, layout=bad, id=1)[-1]
        check(r["layout"] is None and any("y -3 to 2" in p for p in r["problems"]), f"lift above the hull not named clearly: {r['problems']}")
        bad = dict(st, vents=[st["pos"][0]])
        r = call(W.score_layout, cfg, layout=bad, id=1)[-1]
        check(r["layout"] is None and any("vent" in p for p in r["problems"]), f"vent on a room not reported: {r['problems']}")
        r = call(W.score_layout, cfg, layout=dict(st, pos=st["pos"][:-1]), id=3)[-1]
        check(r["type"] == "tool_error" and r["id"] == 3 and "room list" in r["message"], f"room count mismatch not reported: {r}")

        # 3) suggested edits: by the deadline, each gain real, applied one after another
        cur = lay
        for step in range(2):
            t = time.time()
            e = call(W.suggest_edits, cfg, layout=cur["state"], edit_seconds=3, top=5, id=9)[-1]
            took = time.time() - t
            check(e["type"] == "edits" and e["id"] == 9, f"suggest_edits failed: {e}")
            check(took < 3 + 4.0, f"suggest_edits took {took:.1f} s for a 3 s deadline")
            print(f"  edits (step {step + 1}): {len(e['edits'])} in {took:.1f} s, {e['checked']} checked, complete={e['complete']}", flush=True)
            for ed in e["edits"]:
                print(f"    +{ed['gain']:.1f}  {ed['text']}", flush=True)
                check(ed["gain"] > 0, f"edit without gain: {ed['text']}")
                check(ed["text"] and ed["text"] != "No change" and ed["marks"], f"edit without description / marks: {ed}")
                rr = call(W.score_layout, cfg, layout=ed["layout"]["state"], id=2)[-1]
                check(rr["layout"] and abs(rr["layout"]["final_score"] - ed["layout"]["final_score"]) < 1e-6
                      and abs(rr["layout"]["final_score"] - e["base_final_score"] - ed["gain"]) < 1e-6,
                      f"edit '{ed['text']}' does not re-score to its gain")
                check(ed["layout"]["stats"]["unreachable_pairs"] <= cur["stats"]["unreachable_pairs"] or
                      ed["layout"]["score"] > cur["score"], f"edit cuts off rooms: {ed['text']}")
            gains = [ed["gain"] for ed in e["edits"]]
            check(gains == sorted(gains, reverse=True), "edits not best first")
            if step == 0 and not e["complete"]:        # asked again for the same layout: goes on from there
                e2 = call(W.suggest_edits, cfg, layout=cur["state"], edit_seconds=2, top=5, id=10)[-1]
                check(e2["jobs_done"] > e["jobs_done"] and e2["checked"] > e["checked"] and
                      (not e["edits"] or e2["edits"][0]["gain"] >= e["edits"][0]["gain"] - 1e-6),
                      f"Look longer did not go on: {e['jobs_done']} -> {e2['jobs_done']} jobs")
                print(f"  look longer: {e['jobs_done']} -> {e2['jobs_done']} of {e2['jobs']} checks, {e2['checked']} edits", flush=True)
            if not e["edits"]:
                break
            cur = e["edits"][0]["layout"]

        # 3b) Look longer in short steps until every edit is tried: a job cut off by a deadline counts once
        parts, steps = [], 0
        while steps < 80:
            steps += 1
            e = call(W.suggest_edits, cfg, layout=lay["state"], edit_seconds=0.5, top=5, id=11, seed=5)[-1]
            parts.append(e["elapsed"])
            if e["complete"]:
                break
        check(e["complete"] and e["checked"] == e["total"], f"edit counts after {steps} short calls: {e['checked']} checked of {e['total']}")
        # (this layout was already searched in 3): elapsed_total also counts those calls
        check(e["elapsed_total"] >= sum(parts) - 0.01, f"elapsed_total {e['elapsed_total']:.2f} < {sum(parts):.2f}")
        again = call(W.suggest_edits, cfg, layout=lay["state"], edit_seconds=0.5, top=5, id=12, seed=5)[-1]
        check(again["resumed"] and again["complete"] and again["checked"] == e["checked"] and again["elapsed_total"] >= e["elapsed_total"],
              f"asked again after all edits were tried: {again['checked']} checked, resumed={again.get('resumed')}")
        print(f"  {steps} short calls: {e['checked']} edits, {e['elapsed_total']:.1f} s in all", flush=True)

        # 4) Clean up this layout: run() from the imported layout alone, polish_only
        out = []
        t = time.time()
        W.run(json.dumps(dict(cfg, seed_states=[lay["state"]], templates=[], deck_starts=False,
                              search=dict(time_limit=8, restarts=0, polish_only=True, seed=3, population=24))), SRC, out.append)
        done = [json.loads(o) for o in out if json.loads(o)["type"] == "done"]
        check(done and done[0]["reason"] == "clean-up only", f"clean-up only did not run: {[json.loads(o) for o in out][-3:]}")
        if done and done[0]["layouts"]:
            best = done[0]["layouts"][0]
            check(best["score"] >= lay["score"] - 1e-6, f"clean-up ended worse ({best['score']:.1f} < {lay['score']:.1f})")
            print(f"  clean-up only: {lay['score']:.1f} -> {best['score']:.1f} in {time.time() - t:.1f} s", flush=True)
    if a.dump:
        with open(a.dump, "w", encoding="utf-8") as f:
            json.dump(dump, f)
    print("FAILED: %d" % len(FAILS) if FAILS else "OK", flush=True)
    sys.exit(1 if FAILS else 0)


if __name__ == "__main__":
    main()
