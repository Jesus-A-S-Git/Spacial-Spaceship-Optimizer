#!/usr/bin/env python3
"""Checks tools/layout_types_top.py (Layout types, Room pairs, Player changes and Closest ship tabs):

  * placement(): centres, spread and position map of a small made-up ship are what they should be;
  * kmeans() finds three clear blobs and gives the same answer twice; name_type() names a group by its strongest
    measures; rank_spread_test() says a split by rank is not chance and a random split is;
  * neighbours(): observed pairs of a made-up ship; the shuffles keep every ship's number of touching pairs;
  * diff_layouts() / undo_diff() round trip, describe_diff() tells moved, replaced, added and removed rooms apart,
    and on the real git snapshots undo_diff(after, diff) gives the earlier layout back for every player;
  * data/top_types.json and data/top_changes.json are consistent (every ship in one type, members add up,
    the type's typical ship is a member, pair counts add up).

    PYTHONHASHSEED=0 python3 tools/test_layout_types.py
"""
import json, os, random, sys
from collections import Counter
HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)
import analyze_top as A  # noqa: E402
import layout_types_top as T  # noqa: E402

FAILS = []


def check(ok, msg):
    if not ok:
        FAILS.append(msg)
        print("  FAIL", msg)


def close(a, b, eps=1e-6):
    return abs(a - b) <= eps


def made_up_ship(rooms, hull_w=8, hull_h=5):
    """A ship on a full hull_w x hull_h hull from (x, y, w, h, type, name) rooms (plus 'Armor' 1x1 tiles)."""
    lay = {"rank": 1, "name": "t", "trophies": 1, "ship_id": 0, "ship_name": "Test",
           "rooms": [[x, y, w, h, t, "", n] for x, y, w, h, t, n in rooms]}
    return A.Ship(lay, ["x" * hull_w] * hull_h)


def test_placement():
    s = made_up_ship([(0, 0, 2, 1, "Laser", "Laser"), (6, 4, 2, 1, "Laser", "Laser"), (3, 2, 2, 1, "Reactor", "Reactor"),
                      (0, 4, 1, 1, "Armor", "Armor")])
    p = T.placement(s)
    check(close(p["combat_x"], 0.5) and close(p["combat_y"], 0.5), f"combat centre {p['combat_x']}, {p['combat_y']} != 0.5, 0.5")
    check(close(p["priority_x"], 0.5) and close(p["priority_y"], 0.5), "reactor centre not in the middle")
    check(close(p["noncombat_y"], 0.5), "no non-combat rooms: centre should default to the middle")
    # combat room centres (1/8, 1/10) and (7/8, 9/10): mean distance from their middle 3/8 + 4/10
    check(close(p["combat_spread"], 0.375 + 0.4), f"combat spread {p['combat_spread']}")
    G = T.GX * T.GY
    check(len(p["map"]) == G * len(T.MAP_KINDS), "map length")
    combat = p["map"][G:2 * G]
    check(combat[:2] == "99" and combat[-2:] == "99" and combat.count("0") == G - 4, f"combat map {combat}")
    armor = p["map"][4 * G:5 * G]
    check(armor[(T.GY - 1) * T.GX] == "9", "armor tile not in the bottom-left cell")
    f = T.ship_features(s)
    check(len(f["f"]) == len(T.FEATURES) and f["mix"]["laser"] == 2 and f["mix"]["reactor"] == 1, "ship_features")


def test_kmeans():
    rnd = random.Random(3)
    X, truth = [], []
    for g, (cx, cy) in enumerate([(0, 0), (8, 0), (0, 8)]):
        for _ in range(12):
            X.append([cx + rnd.gauss(0, 0.6), cy + rnd.gauss(0, 0.6)])
            truth.append(g)
    lab, C, inertia = T.kmeans(X, 3, seed=1)
    groups = {frozenset(i for i, l in enumerate(lab) if l == k) for k in range(3)}
    want = {frozenset(i for i, l in enumerate(truth) if l == k) for k in range(3)}
    check(groups == want, "k-means did not find the three blobs")
    check(T.kmeans(X, 3, seed=1)[0] == lab, "k-means not repeatable")
    check(T.silhouette(X, lab) > 0.7, "clean blobs should have a high silhouette")
    z = [0.0] * len(T.FEATURES)
    z[0], z[4] = 1.2, -0.9
    name, traits = T.name_type(z, set())
    check(name == "Many lift columns and few service vents" and len(traits) == 2, f"name_type: {name}")
    check(T.name_type([0.1] * len(T.FEATURES), set())[0] == "Middle-of-the-road layouts", "no strong measure: plain name")
    taken = {name}
    check(T.name_type(z, taken)[0] == name, "only two traits: the name stays even when taken")
    ranks = list(range(1, 61))
    _, p = T.rank_spread_test([ranks[:20], ranks[20:40], ranks[40:]], ranks, shuffles=400)
    check(p < 0.01, f"groups split by rank: chance {p}")
    shuffled = ranks[:]
    random.Random(5).shuffle(shuffled)
    _, p2 = T.rank_spread_test([shuffled[:20], shuffled[20:40], shuffled[40:]], ranks, shuffles=400)
    check(p2 > 0.05, f"random groups: chance {p2}")


def test_neighbours():
    # laser | laser | reactor in a row, a bedroom under the first laser
    s = made_up_ship([(0, 0, 2, 2, "Laser", "Laser"), (2, 0, 2, 2, "Laser", "Laser"), (4, 0, 2, 2, "Reactor", "Reactor"),
                      (0, 2, 2, 2, "Bedroom", "Bedroom")])
    P = T.touching_pairs(s)
    check(P == [(0, 1), (0, 3), (1, 2)], f"touching pairs {P}")
    nb = T.neighbours([s], perms=50)
    got = {(p["a"], p["b"]): p for p in nb["pairs"]}
    check(got[("laser", "laser")]["o"] == 1 and got[("laser", "reactor")]["o"] == 1 and got[("crew", "laser")]["o"] == 1, "observed pairs")
    check(close(sum(p["e"] for p in nb["pairs"]), 3, 0.2), "the shuffles must keep 3 touching pairs")
    check(got[("laser", "laser")]["ex"][:2] == [1, 1], "example ship of the pair")


def test_diff():
    before = [[0, 0, 2, 2, "Laser", "LAS", "Laser"], [4, 0, 2, 2, "Laser", "LAS", "Laser"], [2, 2, 3, 2, "Reactor", "REA", "Small Reactor"],
              [6, 0, 2, 2, "Bedroom", "BED", "Bedroom"], [0, 4, 1, 1, "Armor", "", "Armor"], [1, 4, 1, 1, "Armor", "", "Armor"],
              [8, 0, 1, 1, "Lift", "", "Lift"], [8, 1, 1, 1, "Lift", "", "Lift"], [3, 4, 1, 1, "Corridor", "", "Service Vent"]]
    after = [[0, 0, 2, 2, "Laser", "LAS", "Laser"], [4, 2, 2, 2, "Laser", "LAS", "Laser"], [2, 2, 3, 2, "Reactor", "REA", "Fusion Reactor"],
             [9, 0, 2, 2, "AntiCraft", "AA", "Anti Craft Laser"], [0, 4, 1, 1, "Armor", "", "Armor"], [2, 4, 1, 1, "Armor", "", "Armor"],
             [3, 4, 1, 1, "Armor", "", "Armor"], [5, 4, 1, 1, "Armor", "", "Armor"], [6, 4, 1, 1, "Armor", "", "Armor"],
             [8, 0, 1, 1, "Lift", "", "Lift"], [8, 1, 1, 1, "Lift", "", "Lift"], [11, 0, 1, 1, "Lift", "", "Lift"]]
    d = T.diff_layouts(before, after)
    check(len(d["rm"]) == 3 and len(d["add"]) == 3, f"rooms gone / new {len(d['rm'])} {len(d['add'])}")
    back = T.undo_diff(after, d)
    norm = lambda rows: Counter(tuple(r) for r in rows)
    check(norm(back) == norm(before), "undo_diff does not give the layout before")
    labels = [c[0] for c in T.describe_diff(d, (1, 2))]
    for want in ("Moved Laser", "Replaced Small Reactor with Fusion Reactor", "Added Anti Craft Laser", "Removed Bedroom",
                 "More armor", "Added a lift column", "Fewer service vents"):
        check(want in labels, f"describe_diff misses {want!r}: {labels}")
    check(T.change_kind([["Moved Laser", ""]], 6) == "small", "one change is small")
    check(T.change_kind([["Moved Laser", ""], ["Added Anti Craft Laser", ""]], 6) == "rebuild", "a third of the rooms is a rebuild")
    check(not any(T.diff_layouts(after, after).values()), "a layout against itself must have no changes")


def test_real_snapshots():
    with open(os.path.join(ROOT, "data", "ships.json"), encoding="utf-8") as f:
        ships_by_id = {s.get("id"): s for s in json.load(f)["ships"]}
    snaps = T.snapshot_docs(False, os.path.join(ROOT, "data", "top_layouts.json"), log=lambda *a: None)
    if len(snaps) < 2:
        print("  (fewer than two snapshots in git: real-snapshot round trip skipped)")
        return
    checked = 0
    for (_, d0), (_, d1) in zip(snaps, snaps[1:]):
        L0 = {l["name"]: l for l in A.compact(d0, ships_by_id)}
        L1 = {l["name"]: l for l in A.compact(d1, ships_by_id)}
        for n in set(L0) & set(L1):
            a, b = L0[n]["rooms"], L1[n]["rooms"]
            d = T.diff_layouts(a, b)
            norm = lambda rows: Counter((r[0], r[1], 1, 1, "Armor", "", "Armor") if r[4] in ("Armor", "Wall")
                                        else (r[0], r[1], 1, 1, r[4], "", "") if r[4] in ("Lift", "Corridor") else tuple(r) for r in rows)
            check(norm(T.undo_diff(b, d)) == norm(a), f"{n}: undo_diff of the real change differs")
            checked += 1
    check(checked > 100, f"only {checked} real player changes checked")
    print(f"  {checked} real player changes undone")


def test_data_files():
    try:
        with open(os.path.join(ROOT, "data", "top_types.json"), encoding="utf-8") as f:
            doc = json.load(f)
    except OSError:
        check(False, "data/top_types.json missing: run tools/layout_types_top.py")
        return
    ships = doc["ships"]
    groups = doc["types"]["groups"]
    members = [r for g in groups for r in g["members"]]
    check(sorted(members) == sorted(int(r) for r in ships), "every ship must be in exactly one layout type")
    check(all(ships[str(r)]["type"] == g["id"] for g in groups for r in g["members"]), "ship type ids")
    check(all(g["typical"] in g["members"] and g["examples"][0] == g["typical"] for g in groups), "typical ship not a member")
    check(len({g["name"] for g in groups}) == len(groups), "layout type names must differ")
    check(all(min(1, T.MIN_SIZE) <= g["ships"] == len(g["members"]) for g in groups), "group sizes")
    check(all(len(s["f"]) == len(doc["features"]) and len(s["mix"]) == len(doc["cats"]) for s in ships.values()), "ship rows")
    nb = doc["neighbours"]
    check(sum(p["o"] for p in nb["pairs"]) == nb["pairs_total"], "pair counts do not add up")
    check(close(sum(p["e"] for p in nb["pairs"]), nb["pairs_total"], len(nb["pairs"]) * 0.06), "chance pairs do not add up to the observed total")
    check(all(p["ex"] is None or str(p["ex"][0]) in ships for p in nb["pairs"]), "pair example not a top ship")
    try:
        with open(os.path.join(ROOT, "data", "top_changes.json"), encoding="utf-8") as f:
            ch = json.load(f)
    except OSError:
        return
    for p in ch["pairs"]:
        check(all(x["ch"] for x in p["players"]), "a changed player with no change listed")
        check(not set(x["n"] for x in p["players"]) & set(s[0] for s in p["same"]), "a player both changed and the same")
    check(all(c["players"] >= 2 and c["up"] + c["down"] <= c["times"] for c in ch["copied"]), "copied changes")


if __name__ == "__main__":
    for t in (test_placement, test_kmeans, test_neighbours, test_diff, test_real_snapshots, test_data_files):
        print(t.__name__)
        t()
    if FAILS:
        print(f"{len(FAILS)} failure(s)")
        sys.exit(1)
    print("OK")
