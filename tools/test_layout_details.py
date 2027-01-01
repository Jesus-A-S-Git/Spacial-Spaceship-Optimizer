#!/usr/bin/env python3
"""Checks python/web_driver.py layout_details (the page's layout overlays and Compare two layouts) on real top-100
player layouts on their own hulls, with the page's settings (game-like walking on and off):

  * the score split adds up: the terms sum to the engine's score (final_score with the bonus-room term) and the
    'other' remainder stays ~0, so no part of finalize() is missing from the split;
  * the per-room walking times are the engine's own: their worst trips and detours average to the layout's
    reach_avg / detour_avg, the worst of them is reach_max / detour_max, and the cut-off counts give the
    unreachable pairs;
  * several layouts in one call, an illegal layout gives its problems, a malformed one a tool_error.

    python3 tools/test_layout_details.py            # 3 ships (about 20 s)
    python3 tools/test_layout_details.py --ships 6
"""
import argparse, json, os, sys
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import test_layout_tools as T  # noqa: E402  (page settings, helpers)

A, W, SRC = T.A, T.W, T.SRC
check = T.check


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--ships", type=int, default=3)
    a = ap.parse_args()
    root = T.ROOT
    lays = json.load(open(os.path.join(root, "data", "top_layouts.json"), encoding="utf-8"))["layouts"]
    an = json.load(open(os.path.join(root, "data", "top_analysis.json"), encoding="utf-8"))
    ships = {s["id"]: s for s in json.load(open(os.path.join(root, "data", "ships.json"), encoding="utf-8"))["ships"]}
    labels = T.cat_labels()
    picked, hulls = [], set()
    for l in lays:
        if l["ship_id"] in ships and l["ship_id"] not in hulls:
            hulls.add(l["ship_id"])
            picked.append(l)
        if len(picked) >= a.ships:
            break
    for k, l in enumerate(picked):
        ship = A.Ship(l, ships[l["ship_id"]]["hull"])
        cfg, rooms = T.page_cfg(ship, an, labels)
        for walk_nc in ((True, False) if k == 0 else (bool(k % 2 == 0),)):
            cfg = dict(cfg, walk_noncombat=walk_nc, vent_game_links=walk_nc)
            m = W.build_module(cfg, SRC)
            st = dict(pos=[(r["x"], r["y"]) for r in rooms], lifts=list(ship.lifts), vents=[])
            st["vents"] = A.legal_vents(m, st, ship.vents)
            lay = T.call(W.score_layout, cfg, layout=st, id=1)[-1]["layout"]
            if not check(lay, f"{l['ship_name']}: could not score"):
                continue
            moved = m.clone(st)                       # a second layout: the same with one lift removed
            moved["lifts"] = moved["lifts"][1:] if len(moved["lifts"]) > 1 else moved["lifts"]
            r = T.call(W.layout_details, cfg, layouts=[st, moved], id=4)[-1]
            check(r["type"] == "details" and r["id"] == 4 and len(r["items"]) == 2, f"details failed: {str(r)[:300]}")
            it = r["items"][0]
            s = lay["stats"]
            tot = sum(v for _, v in it["terms"])
            other = dict(it["terms"])["other"]
            check(abs(it["score"] - lay["score"]) < 1e-6 and abs(it["final_score"] - lay["final_score"]) < 1e-6, "details score differs from score_layout")
            check(abs(tot - it["final_score"]) < 1e-6, f"terms add up to {tot:.3f}, not {it['final_score']:.3f}")
            check(abs(other) < 0.05, f"'other' remainder {other:.3f}: a score term is missing from the split")
            rr = it["rooms"]
            check(len(rr) == m.NR, "one entry per room")
            walked = [x for x in rr if x is not None]
            check(walk_nc or all(x is None for x in rr[m.NC:]), "non-combat rooms walked without game-like walking")
            ecc = [x["trip_max"] for x in walked]
            det = [x["detour"] for x in walked]
            if s.get("reach_max"):
                check(abs(sum(ecc) / len(ecc) - s["reach_avg"]) < 1e-6, f"worst trips average {sum(ecc) / len(ecc):.3f}, engine {s['reach_avg']:.3f}")
                check(abs(max(ecc) - s["reach_max"]) < 1e-6, "worst trip differs from reach_max")
                check(abs(sum(det) / len(det) - s["detour_avg"]) < 1e-6, f"detours average {sum(det) / len(det):.3f}, engine {s['detour_avg']:.3f}")
                check(abs(max(det) - s["detour_max"]) < 1e-6, "worst detour differs from detour_max")
            cut = sum(x["cut"] for x in rr[:m.NC])
            check(cut == 2 * s["unreachable_pairs"], f"cut-off counts {cut} != 2 x {s['unreachable_pairs']} unreachable pairs")
            print(f"{l['ship_name']} (walk_nc={walk_nc}): score {it['final_score']:.1f}, other {other:+.3f}, "
                  f"reach {s['reach_avg']:.1f}/{s['reach_max']:.0f}, detour {s['detour_avg']:.1f}, cut pairs {s['unreachable_pairs']}, "
                  f"terms: " + ", ".join(f"{k} {v:+.0f}" for k, v in it["terms"] if abs(v) >= 1), flush=True)
            it2 = r["items"][1]
            if "score" in it2:
                want = m.finalize(m.clone(moved))[0]
                check(abs(it2["score"] - want) < 1e-6, "second layout's score differs from the engine's")
    # illegal and malformed layouts
    bad = m.clone(st)
    bad["pos"][0] = (-3, 0)
    r = T.call(W.layout_details, cfg, layouts=[bad], id=5)[-1]
    check(r["type"] == "details" and "score" not in r["items"][0] and any("outside" in p for p in r["items"][0]["problems"]), f"illegal layout: {str(r)[:200]}")
    r = T.call(W.layout_details, cfg, layouts=[dict(st, pos=st["pos"][:-1])], id=6)[-1]
    check(r["type"] == "tool_error" and r["id"] == 6, f"malformed layout: {str(r)[:200]}")
    print("FAILED: %d" % len(T.FAILS) if T.FAILS else "OK", flush=True)
    sys.exit(1 if T.FAILS else 0)


if __name__ == "__main__":
    main()
