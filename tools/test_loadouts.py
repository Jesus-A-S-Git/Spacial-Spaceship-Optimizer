#!/usr/bin/env python3
"""Checks tools/loadouts_top.py (Loadouts tab, Hull guide gallery and placement consensus):

  * avg_ranks() / spearman() on small made-up lists (ties, perfect links); perm_test() calls a perfect link real
    and a shuffled one chance; bh() matches hand-worked Benjamini-Hochberg q-values; verdict() words;
  * size_classes() cuts three groups and keeps ties together; room_level() reads "Lv 10", "LAS:10" and a level field;
  * consensus() on three made-up ships: only tiles where 2 of 3 agree, and each ship's agreement share;
  * data/top_loadouts.json agrees with data/top_layouts.json: brackets and size classes add up to every ship, the
    per-ship room counts add up to the bracket averages, every hull with 2+ players has a consensus, the rank tests
    have p and q in range and q >= p.

    PYTHONHASHSEED=0 python3 tools/test_loadouts.py
"""
import json, os, random, sys
HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)
import analyze_top as A  # noqa: E402
import loadouts_top as L  # noqa: E402

FAILS = []


def check(ok, msg):
    if not ok:
        FAILS.append(msg)
        print("  FAIL", msg)


def close(a, b, eps=1e-6):
    return abs(a - b) <= eps


def ship(rank, rooms, w=6, h=4):
    lay = {"rank": rank, "name": f"p{rank}", "trophies": 1, "ship_id": 7, "ship_name": "Test",
           "rooms": [[x, y, rw, rh, t, "", n] for x, y, rw, rh, t, n in rooms]}
    return A.Ship(lay, ["x" * w] * h)


def main():
    print("statistics")
    check(L.avg_ranks([10, 20, 20, 5]) == [2, 3.5, 3.5, 1], "average ranks with a tie")
    check(close(L.spearman([1, 2, 3, 4], [10, 20, 30, 40]), 1), "perfect rising link = +1")
    check(close(L.spearman([1, 2, 3, 4], [4, 3, 2, 1]), -1), "perfect falling link = -1")
    x = list(range(40))
    rho, p = L.perm_test(x, [v * 2 + 1 for v in x], perms=500)
    check(close(rho, 1) and p < 0.01, f"a perfect link is not chance (rho {rho}, p {p})")
    rnd = random.Random(3)
    noise = [rnd.random() for _ in x]
    rho, p = L.perm_test(x, noise, perms=500)
    check(p > 0.05, f"noise looks like chance (p {p})")
    rho, p = L.perm_test(x, [5] * 40, perms=50)
    check(rho == 0 and p == 1, "a constant gives no link")
    q = L.bh([0.01, 0.04, 0.03, 0.5])
    check([round(v, 4) for v in q] == [0.04, 0.0533, 0.0533, 0.5], f"Benjamini-Hochberg q-values {q}")
    check(all(a >= b for a, b in zip(L.bh([0.2, 0.001, 0.03]), [0.2, 0.001, 0.03])), "q >= p")
    check(L.verdict(0.3, 0.001, 0.05)[0] == "clear" and "more" in L.verdict(0.3, 0.001, 0.05)[1], "clear, more at the top")
    check(L.verdict(-0.2, 0.03, 0.4)[0] == "maybe" and "fewer" in L.verdict(-0.2, 0.03, 0.4)[1], "maybe, fewer at the top")
    check(L.verdict(0.05, 0.6, 0.9)[0] == "none", "no link")

    print("size classes, brackets, levels")
    sc = L.size_classes([400, 401, 402, 410, 410, 410, 420, 421, 430])
    check(len(sc) == 3 and sc[0]["lo"] == 400 and sc[-1]["hi"] == 430, f"three classes {sc}")
    check(all(sc[i]["hi"] + 1 == sc[i + 1]["lo"] for i in range(len(sc) - 1)), "classes touch")
    check(L.size_of(410, sc) == L.size_of(410, sc) and len({L.size_of(t, sc) for t in (410, 410, 410)}) == 1, "ties in one class")
    check([L.bracket_of(r) for r in (1, 10, 11, 25, 26, 50, 51, 100)] == [0, 0, 1, 1, 2, 2, 3, 3], "rank brackets")
    check(L.room_level({"name": "Laser Lv 10"}) == 10, "level from the name")
    check(L.room_level({"name": "Laser", "short_name": "LAS:7"}) == 7, "level from the short name")
    check(L.room_level({"name": "Laser", "level": "3"}) == 3, "level field")
    check(L.room_level({"name": "Laser", "short_name": "LAS"}) is None, "no level")
    raw = {"layouts": [{"rank": 2, "rooms": [{"type": "Laser", "name": "Plasma Lv 9", "short_name": "PLA:9"},
                                              {"type": "Armor", "name": "Armor Lv 5"}, {"type": "Laser", "name": "Plasma Lv 7"}]}]}
    check(L.raw_levels(raw) == {2: {"laser": [9, 7]}}, f"raw levels {L.raw_levels(raw)}")

    print("placement consensus")
    a = ship(1, [(0, 0, 2, 2, "Laser", "Laser"), (3, 0, 1, 1, "Armor", "Armor")])
    b = ship(2, [(0, 0, 2, 2, "Laser", "Laser"), (3, 0, 1, 1, "Armor", "Armor")])
    c = ship(3, [(0, 0, 2, 2, "Reactor", "Reactor"), (4, 0, 1, 1, "Armor", "Armor")])
    con = L.consensus([a, b, c])
    W = L.WHATS
    tiles = {(con["tiles"][i], con["tiles"][i + 1]): (W[con["tiles"][i + 2]], con["tiles"][i + 3]) for i in range(0, len(con["tiles"]), 4)}
    check(len(tiles) == 5 and tiles[(0, 0)] == ("laser", 2) and tiles[(3, 0)] == ("armor", 2) and (4, 0) not in tiles, f"majority tiles {tiles}")
    check(con["match"] == {"1": 1.0, "2": 1.0, "3": 0.0}, f"agreement {con['match']}")
    check(con["majority"] == 5 and con["used"] == 6 and con["hull"] == 24, "consensus counts")

    print("data/top_loadouts.json")
    path = os.path.join(ROOT, "data", "top_loadouts.json")
    with open(path, encoding="utf-8") as f:
        d = json.load(f)
    with open(os.path.join(ROOT, "data", "top_layouts.json"), encoding="utf-8") as f:
        lays = json.load(f)
    check(d["data_updated"] == lays["updated"], "made from the current top_layouts.json")
    n = d["ships"]
    check(n == len(d["per_ship"]) and sum(b["ships"] for b in d["brackets"]) == n and sum(s["ships"] for s in d["sizes"]) == n, "brackets and sizes add up")
    check(sum(c["ships"] for row in d["grid"] for c in row) == n, "size x bracket grid adds up")
    F = {k: i for i, k in enumerate(d["per_ship_fields"])}
    ranks = {r["rank"] for r in lays["layouts"]}
    check({r[F["rank"]] for r in d["per_ship"]} <= ranks, "per-ship ranks are top ranks")
    for i, b in enumerate(d["brackets"]):
        rows = [r for r in d["per_ship"] if r[F["bracket"]] == i]
        for ci, c in enumerate(d["cats"]):
            tot = sum(r[F["rooms"]][ci] for r in rows)
            got = b["cats"].get(c, [0])[0]
            check(close(got, round(tot / len(rows), 3), 1e-3), f"bracket {b['label']} {c}: {got} vs {tot / len(rows)}")
        check(all(b["lo"] <= r[F["rank"]] <= b["hi"] for r in rows), f"bracket {b['label']} ranks")
    by_hull = {}
    for l in lays["layouts"]:
        by_hull.setdefault(l["ship_id"], []).append(l["rank"])
    multi = {str(k) for k, v in by_hull.items() if len(v) >= 2}
    check(set(d["hulls"]) <= multi, "consensus only for hulls with 2+ players")
    for k, h in d["hulls"].items():
        check(h["ranks"] == sorted(h["ranks"]) and h["players"] == len(h["ranks"]), f"hull {k} ranks best first")
        check(0 <= h["majority"] <= h["used"] and len(h["tiles"]) == 4 * h["majority"], f"hull {k} tiles")
        check(all(h["tiles"][i + 3] * 2 > h["players"] for i in range(0, len(h["tiles"]), 4)), f"hull {k}: every tile is a majority")
        check(set(h["match"]) == {str(r) for r in h["ranks"]}, f"hull {k} agreement per layout")
    T = d["trend"]
    check(len(T) >= 20, "enough rank tests")
    check(all(0 < t["p"] <= 1 and t["p"] <= t["q"] + 1e-9 <= 1 + 1e-9 and -1 <= t["rho"] <= 1 for t in T), "p, q and rho in range")
    check(len({(t["kind"], t["key"]) for t in T}) == len(T), "every test once")
    check(all(t["verdict"] in ("clear", "maybe", "none") and t["words"] for t in T), "every test has words")
    print("FAILED: %d" % len(FAILS) if FAILS else "All loadout checks passed.")
    sys.exit(1 if FAILS else 0)


if __name__ == "__main__":
    main()
