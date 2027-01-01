#!/usr/bin/env python3
"""Checks tools/insights_top.py (Room list planner, What changed, Score vs rank):

  * median_count() rounds half up; typical_list() on made-up ships: per room type medians given to the designs most
    players run, trimmed to the tile budget (and to the hull once armor, lifts and vents are on it), filled up with
    copies most players run; variants() gives one list per build and the medoid;
  * digest() on two made-up snapshots: who entered and left, rank moves, hulls, rooms, reworks; digest_md() has the
    sections and keeps "|" out of table cells; with one snapshot there is no digest;
  * score_rank() calls a perfect link clear and a shuffled one none; within-hull test;
  * the data files: every hull's typical list fits its hull with the median armor, lifts and vents, the room rows add
    up, data/top_digest.md is the markdown in data/top_digest.json, the score file has one point per ship and the
    engine's score of a real layout matches Engine vs top 100 (data/top_engine.json) where that ship was compared.

    PYTHONHASHSEED=0 python3 tools/test_insights.py
"""
import json, os, random, sys
HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)
import analyze_top as A  # noqa: E402
import insights_top as I  # noqa: E402

FAILS = []


def check(ok, msg):
    if not ok:
        FAILS.append(msg)
        print("  FAIL", msg)


def ship(rank, rooms, w=12, h=6, name=None):
    lay = {"rank": rank, "name": name or f"p{rank}", "trophies": 6000 - rank, "ship_id": 7, "ship_name": "Test",
           "rooms": [[x, y, rw, rh, t, "", n] for x, y, rw, rh, t, n in rooms]}
    return A.Ship(lay, ["x" * w] * h)


def lasers(n, name="Photon Phaser"):
    return [(2 * i, 0, 2, 2, "Laser", name) for i in range(n)]


def main():
    print("planner")
    check(I.median_count([1, 2]) == 2 and I.median_count([0, 1, 1]) == 1 and I.median_count([]) == 0, "median rounds half up")
    ships = [ship(1, lasers(2) + [(0, 3, 3, 2, "Reactor", "Small Reactor")]),
             ship(2, lasers(2) + [(0, 3, 3, 2, "Reactor", "Small Reactor")]),
             ship(3, lasers(1) + [(4, 0, 3, 2, "Laser", "Plasma Discharger"), (0, 3, 3, 2, "Reactor", "Small Reactor")])]
    group = [I.ship_counts(s) for s in ships]
    typ, tiles, budget = I.typical_list(group)
    pp, pd, sr = ("Photon Phaser", "laser", 2, 2), ("Plasma Discharger", "laser", 3, 2), ("Small Reactor", "reactor", 3, 2)
    check(typ == {pp: 2, sr: 1}, f"typical list: median 2 lasers given to the design most run ({typ})")
    check(tiles == 14 and budget == 16, f"tiles {tiles}, budget {budget}")
    # the hull leaves no room for a second laser once armor, lifts and vents are on it
    typ2, tiles2, _ = I.typical_list(group, hull_tiles=10)
    check(tiles2 <= 10 and typ2.get(sr) == 1, f"trimmed to the hull, the reactor everyone runs stays ({typ2})")
    # fill: a median under what the players use, copies half of them run are added
    g3 = [I.ship_counts(ship(i, lasers(c))) for i, c in enumerate([1, 1, 3, 3], 1)]
    check(I.typical_list(g3)[0] == {pp: 2}, "median of 1,1,3,3 rounds to 2")
    builds = {1: "Laser build", 2: "Laser build", 3: "Missile build", 4: "Missile build"}
    ms = [ship(1, lasers(3)), ship(2, lasers(3)), ship(3, [(0, 0, 3, 2, "Missile", "Missile Launcher")] * 1 + lasers(1)),
          ship(4, [(0, 0, 3, 2, "Missile", "Missile Launcher")] + lasers(1))]
    mg = [I.ship_counts(s) for s in ms]
    mt = I.typical_list(mg)[0]
    idx = {k: i for i, k in enumerate(sorted({k for c, _ in mg for k in c}))}
    v = I.variants(ms, mg, mt, idx, builds)
    # 4 lasers + 1 missile does not fit the 12 tiles the players use: the typical list is the laser build's, so the
    # laser build is no variant; the missile build is, and the medoid
    check(mt == {pp: 3}, f"mixed builds: trimmed to what fits ({mt})")
    check([x.get("label") for x in v] == ["Missile build", "#1 p1"], f"variants: the other build and the medoid ({[x.get('label') for x in v]})")
    mb = v[0]
    check(sorted(map(tuple, mb["rooms"])) == sorted([(idx[pp], 1), (idx[("Missile Launcher", "missile", 3, 2)], 1)]), "the missile build's own list")
    check(sorted(map(tuple, mb["diff"])) == sorted([(idx[pp], -2), (idx[("Missile Launcher", "missile", 3, 2)], 1)]), "its changes against the typical list")
    doc = I.planner([s.lay for s in ms], {7: {"hull": ["x" * 12] * 6}}, builds)
    g = doc["hulls"][0]["groups"]
    check(set(g) == {"all", "1-10"} and g["all"]["n"] == 4, "groups: all ranks and the one bracket with players")
    check(all(sum(n for _, n in r[4]) == 4 for r in g["all"]["rows"]), "copy counts add up to every player")

    print("digest")
    h = {"hull_names": {"1": "Alpha", "2": "Beta"}, "snapshots": [
        {"date": "2026-01-01", "ships": 3, "trophies": [5000, 5100, 5200], "players": [[1, "a", 1, 5200, "L"], [2, "b", 1, 5100, "L"], [3, "c", 2, 5000, "M"]],
         "hulls": {"1": 2, "2": 1}, "designs": {"Laser|x": [2, 4, "laser"], "Gym": [3, 3, "noncombat"]}, "builds": {"L": 2, "M": 1}},
        {"date": "2026-01-15", "updated": "2026-01-15T00:00:00Z", "ships": 3, "trophies": [5900, 6000, 6100], "players": [[1, "c", 2, 6100, "M"], [2, "a", 1, 6000, "L"], [3, "d", 2, 5900, "M"]],
         "hulls": {"1": 1, "2": 2}, "designs": {"Laser|x": [1, 2, "laser"], "Gym": [3, 3, "noncombat"]}, "builds": {"L": 1, "M": 2}}]}
    ch = {"pairs": [{"from": "2026-01-01", "to": "2026-01-15", "entered": 1, "left": 1, "changed_move": 2, "same_move": -1, "same": [["a", 1, 2]],
                     "players": [{"n": "c", "kind": "rebuild", "r": [3, 1], "h": [2], "ch": [["Moved Laser", "1,1 to 2,2"]]}, {"n": "x", "kind": "small", "r": [4, 5], "ch": []}]}]}
    d = I.digest(h, ch)
    check([p[1] for p in d["entered"]] == ["d"] and [p[1] for p in d["left"]] == ["b"], "entered d, left b")
    check(d["up"] == [["c", 3, 1, 2]] and d["down"] == [["a", 1, 2, 1]], f"rank moves {d['up']} {d['down']}")
    check([x[1] for x in d["gained"]] == ["Beta"] and [x[1] for x in d["lost"]] == ["Alpha"], "hulls gained and lost")
    check([r[0] for r in d["rooms"]] == ["Laser|x"], "only the room that changed is trending")
    check([r["name"] for r in d["reworks"]] == ["c"] and d["reworks_n"] == 1, "small changes are not reworks")
    md = I.digest_md(d)
    for part in ("## New in the top 100", "## Biggest rank moves", "## Hulls", "## Rooms trending", "## Notable layout reworks", "new season"):
        check(part in md, f"markdown has {part!r}")
    check("| 3 | d | Beta | 5900 |" in md and "Laser/x" in md, "table rows, '|' kept out of cells")
    check("1 change:" in md, "singular change")
    check(I.digest({"snapshots": h["snapshots"][:1]}, ch) is None and "nothing to compare" in I.digest_md(None), "one snapshot: no digest")

    print("score vs rank")
    lays = [dict(rank=r, name=f"p{r}", ship_id=r % 3, ship_name="H", trophies=7000 - 10 * r) for r in range(1, 41)]
    perfect = [(l, -10.0 * l["rank"], {"armor": -10.0 * l["rank"], "flat": 0.0}, 10) for l in lays]
    s = I.score_rank(perfect, perms=300)
    check(s["rank"]["verdict"] == "clear" and s["rank"]["rho"] > 0.99 and s["trophies"]["rho"] > 0.99, "a perfect link is clear")
    check(s["within_hull"]["verdict"] == "clear" and s["within_hull"]["hulls"] == 3, "within hulls too")
    check([t["term"] for t in s["terms"]] == ["armor"], "a term that never moves is left out")
    rnd = random.Random(5)
    noise = [(l, rnd.uniform(-5000, -100), {"armor": 0.0}, 10) for l in lays]
    s2 = I.score_rank(noise, perms=300)
    check(s2["rank"]["verdict"] == "none" and "says little" in s2["note"], f"noise: no link (rho {s2['rank']['rho']}, p {s2['rank']['p']})")
    check(I.score_rank(perfect[:3]) is None, "too few ships")

    print("data files")
    plan = json.load(open(os.path.join(ROOT, "data", "top_planner.json"), encoding="utf-8"))
    lays_doc = json.load(open(os.path.join(ROOT, "data", "top_layouts.json"), encoding="utf-8"))
    check(plan.get("data_updated") == lays_doc.get("updated"), "planner made from the current top-100 data")
    check(sum(h["players"] for h in plan["hulls"]) == plan["ships"] == len(lays_doc["layouts"]), "every top ship on one hull")
    for hh in plan["hulls"]:
        for k, g in hh["groups"].items():
            check(g["tiles"] + g["armor"] + g["lifts"] + g["vents"] <= hh["hull_tiles"], f"{hh['name']} {k}: typical list fits the hull")
            check(g["tiles"] == sum(plan["designs"][i][2] * plan["designs"][i][3] * n for i, n in g["typical"]), f"{hh['name']} {k}: tiles add up")
            check(all(sum(n for _, n in r[4]) == g["n"] and r[1] <= g["n"] for r in g["rows"]), f"{hh['name']} {k}: rows add up")
            check(sorted(g["typical"]) == sorted([r[0], r[3]] for r in g["rows"] if r[3]), f"{hh['name']} {k}: typical column = typical list")
    dj = json.load(open(os.path.join(ROOT, "data", "top_digest.json"), encoding="utf-8"))
    check(open(os.path.join(ROOT, "data", "top_digest.md"), encoding="utf-8").read() == dj["markdown"], "top_digest.md = the json's markdown")
    hist = json.load(open(os.path.join(ROOT, "data", "top_history.json"), encoding="utf-8"))
    chg = json.load(open(os.path.join(ROOT, "data", "top_changes.json"), encoding="utf-8"))
    check(json.loads(json.dumps(I.digest(hist, chg))) == dj["digest"], "digest is up to date with the history")
    sr = json.load(open(os.path.join(ROOT, "data", "top_score_rank.json"), encoding="utf-8"))
    check(len(sr["points"]) == sr["ships"] and all(-1 <= sr[k]["rho"] <= 1 and 0 < sr[k]["p"] <= 1 for k in ("rank", "trophies", "per_room")), "score file: points and stats in range")
    check(sr["rank"]["verdict"] != "none" or "says little" in sr["note"], "no link: the note says so")
    evt = json.load(open(os.path.join(ROOT, "data", "top_engine.json"), encoding="utf-8")).get("engine_vs_top") or {}
    if evt.get("ships") and evt.get("data_updated", lays_doc.get("updated")) == lays_doc.get("updated"):
        by = {p[0]: p[2] for p in sr["points"]}
        for e in evt["ships"][:4]:
            if e["rank"] in by:
                check(abs(by[e["rank"]] - e["player_score"]) <= 0.2, f"#{e['rank']}: engine score {by[e['rank']]} = Engine vs top 100's {e['player_score']}")
    print("FAILED: %d" % len(FAILS) if FAILS else "OK")
    sys.exit(1 if FAILS else 0)


if __name__ == "__main__":
    main()
