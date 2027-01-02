#!/usr/bin/env python3
"""Checks tools/players_top.py (Players and Alliances tabs, site search names):

  * rank_history(): snapshots from git and from data/top_history.json merge by date, one row per snapshot a player
    is in;
  * timelines(): kinds (same / changed / hull), and the chain flag: undoing the diffs from the latest layout back gives
    every earlier layout of a chained entry; a player who left for a snapshot or changed hull breaks the chain;
  * shuffle_test() / group_percentile(): clearly separated groups come out unlikely by chance, random labels do not,
    and the same seed gives the same answer;
  * build() on made-up ships: every player is in, hull medians and alliance members add up, and the compact diffs in
    top_timeline.json decode back to the real earlier layout;
  * data/top_players.json (when there is one) matches data/top_layouts.json: the same players, ranks and hulls.

    PYTHONHASHSEED=0 python3 tools/test_players.py
"""
import copy, json, os, random, sys
HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)
import layout_types_top as LT  # noqa: E402
import players_top as PT  # noqa: E402

FAILS = []


def check(ok, msg):
    if not ok:
        FAILS.append(msg)
        print("  FAIL", msg)


HULL = ["x" * 12] * 6
SHIPS = {1: {"id": 1, "hull": HULL}, 2: {"id": 2, "hull": HULL}}


def layout(rank, name, sid=1, alliance="", shift=0, extra=()):
    rooms = [[0 + shift, 0, 3, 2, "Laser", "LS", "Laser"], [4, 0, 3, 2, "Reactor", "RE", "Small Reactor"],
             [0, 3, 2, 2, "Bedroom", "BED", "Bedroom"], [8, 3, 1, 1, "Armor", "", "Armor"], [9, 3, 1, 1, "Armor", "", "Armor"],
             [10, 0, 1, 1, "Lift", "", "Lift"], [10, 1, 1, 1, "Lift", "", "Lift"]] + [list(r) for r in extra]
    return {"rank": rank, "name": name, "trophies": 6000 - rank, "alliance": alliance, "ship_id": sid, "ship_name": f"Hull {sid}",
            "ship_level": 14, "rooms": rooms}


def doc(day, lays):
    return {"updated": day + "T00:00:00Z", "layouts": lays}


def snapshots():
    s1 = doc("2026-01-01", [layout(1, "A"), layout(2, "B"), layout(3, "C")])
    s2 = doc("2026-01-15", [layout(1, "A", shift=1), layout(2, "B", sid=2), layout(4, "D")])
    s3 = doc("2026-02-01", [layout(1, "A", shift=1, extra=[[6, 3, 2, 2, "Bedroom", "BED", "Bedroom"]]), layout(2, "B", sid=2),
                            layout(3, "C"), layout(4, "D", extra=[[11, 5, 1, 1, "Armor", "", "Armor"]])])
    return [(d["updated"][:10], d) for d in (s1, s2, s3)]


def test_history():
    snaps = snapshots()
    hist_doc = {"snapshots": [{"date": "2025-12-15", "players": [[5, "A", 1, 5000, "Laser build"]]},
                              {"date": "2026-01-01", "players": [[9, "A", 1, 1, "x"]]}]}
    h, dates = PT.rank_history(snaps, hist_doc)
    check(dates == ["2025-12-15", "2026-01-01", "2026-01-15", "2026-02-01"], f"dates {dates}")
    check([r[0] for r in h["A"]] == [0, 1, 2, 3], f"A history {h['A']}")
    check(h["A"][1][1] == 1, "git snapshot should win over the history file on the same date")
    check([r[0] for r in h["C"]] == [1, 3], f"C left and came back: {h['C']}")


def test_timelines():
    snaps = snapshots()
    tl = PT.timelines(snaps, SHIPS)
    A, B, C, D = tl.get("A"), tl.get("B"), tl.get("C"), tl.get("D")
    check(A and len(A) == 2 and all(e["kind"] not in ("same", "hull") for e in A) and all(e["chain"] for e in A), f"A {A and [(e['kind'], e['chain']) for e in A]}")
    check(B and [e["kind"] for e in B] == ["hull", "same"] and [e["chain"] for e in B] == [False, True], f"B {B and [(e['kind'], e['chain']) for e in B]}")
    check(C is None, "C was never in two snapshots in a row")
    check(D and len(D) == 1 and D[0]["chain"] and D[0]["i"] == 1, f"D {D}")
    # undoing the chain from the latest layout gives every earlier one
    comp = {day: {l["name"]: l for l in d["layouts"]} for day, d in snaps}
    days = [d for d, _ in snaps]
    after = comp[days[-1]]["A"]["rooms"]
    for e in reversed(A):
        before = LT.undo_diff(after, e["d"])
        want = comp[days[e["i"]]]["A"]["rooms"]
        check(sorted(map(tuple, before)) == sorted(map(tuple, want)), f"undo of A's entry {e['i']}")
        after = before


def clustered(seed=3):
    rng = random.Random(seed)
    Z, lab = [], []
    for g, c in enumerate([(0, 0), (6, 0), (0, 6)]):
        for _ in range(8):
            Z.append([c[0] + rng.gauss(0, 0.5), c[1] + rng.gauss(0, 0.5)])
            lab.append("g%d" % g)
    return Z, lab


def test_shuffles():
    Z, lab = clustered()
    obs, p = PT.shuffle_test(Z, lab, shuffles=300)
    check(p is not None and p < 0.01, f"clustered groups: p {p}")
    check(PT.shuffle_test(Z, lab, shuffles=300) == (obs, p), "same seed, same answer")
    rng = random.Random(5)
    mixed = lab[:]
    rng.shuffle(mixed)
    _, p2 = PT.shuffle_test(Z, mixed, shuffles=300)
    check(p2 > 0.05, f"random labels: p {p2}")
    # hull strata: labels that equal the strata cannot be shuffled away -> p = 1
    _, p3 = PT.shuffle_test(Z, lab, strata=lab, shuffles=100)
    check(p3 == 1.0, f"labels = strata: p {p3}")
    d, pg = PT.group_percentile(Z, list(range(8)), list(range(len(Z))), draws=300)
    check(pg < 0.02 and d < 2, f"one tight group: distance {d}, share {pg}")
    check(PT.group_percentile(Z, [0], list(range(len(Z)))) == (None, None), "a group of one has no distance")


def test_build():
    snaps = snapshots()
    cur = copy.deepcopy(snaps[-1][1])
    for l, al in zip(cur["layouts"], ["X", "X", "Y", ""]):
        l["alliance"] = al
    hist_doc = {"snapshots": []}
    types_doc = {"types": {"groups": [{"id": 0, "name": "Type zero", "members": [1, 2]}, {"id": 1, "name": "Type one", "members": [3, 4]}]}}
    out, tl = PT.build(cur, SHIPS, snaps, hist_doc, types_doc, log=lambda *a: None)
    names = [p["n"] for p in out["players"]]
    check(names == ["A", "B", "C", "D"], f"players {names}")
    check(out["snapshots"] == [d for d, _ in snaps], "snapshot dates")
    check(out["type_names"] == {"0": "Type zero", "1": "Type one"} and out["players"][2]["ty"] == 1, "layout types")
    check(sum(h["players"] for h in out["hulls"].values()) == 4 and out["hulls"]["1"]["players"] == 3, f"hulls {out['hulls']}")
    bed = out["cats"].index("crew")
    check(out["players"][0]["mix"][bed] == 2 and out["hulls"]["1"]["med"][bed] == 1, "room mix and hull median")
    al = out["alliances"]
    check(al["alliances"] == 2 and al["players"] == 3 and [a["name"] for a in al["list"]] == ["X", "Y"], f"alliances {al and al['list']}")
    check(al["list"][0]["ranks"] == [1, 2] and al["list"][0]["best"] == 1, "alliance ranks")
    check(all(len(p["near"]) == 3 for p in out["players"]), "three closest layouts each")
    # the compact diff of A's latest entry decodes to the real diff
    A = next(p for p in out["players"] if p["n"] == "A")
    last = tl["diffs"]["A"][-1]
    dec = [[*r[:4], *tl["designs"][r[4]]] for r in last["add"]]
    check(dec == [[6, 3, 2, 2, "Bedroom", "BED", "Bedroom"]], f"decoded diff {dec}")
    check(A["tl"][-1]["nc"] == len(last["ch"]) >= 1, "change count")
    check(any(r[0] == "Bedroom" for r in out["rooms"]), "room designs for the search box")


def test_data_file():
    path = os.path.join(ROOT, "data", "top_players.json")
    if not os.path.exists(path):
        print("  (no data/top_players.json: skipped)")
        return
    with open(path, encoding="utf-8") as f:
        d = json.load(f)
    with open(os.path.join(ROOT, "data", "top_layouts.json"), encoding="utf-8") as f:
        top = json.load(f)
    lays = top["layouts"]
    if d.get("data_updated") != top.get("updated"):
        print("  (data/top_players.json is from another refresh: skipped)")
        return
    want = sorted((l["rank"], l["name"], l["ship_id"]) for l in lays)
    got = sorted((p["r"], p["n"], p["h"]) for p in d["players"])
    check(want == got, "top_players.json players differ from top_layouts.json")
    n = len(d["snapshots"])
    check(all(0 <= h[0] < n for p in d["players"] for h in p["hist"]), "history index out of range")
    check(all(0 <= e["i"] < n - 1 for p in d["players"] for e in p["tl"]), "timeline index out of range")
    if d.get("alliances"):
        check(sum(a["n"] for a in d["alliances"]["list"]) == d["alliances"]["players"], "alliance members add up")


if __name__ == "__main__":
    for t in (test_history, test_timelines, test_shuffles, test_build, test_data_file):
        print(t.__name__)
        t()
    print("FAILED: %d" % len(FAILS) if FAILS else "All player-page checks passed.")
    sys.exit(1 if FAILS else 0)
