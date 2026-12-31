#!/usr/bin/env python3
"""Checks the Trends, Room guide and Hull guide data against the rest of the top-100 analysis:

  * tools/history_top.py snapshot() of the current data/top_layouts.json gives the same builds, hull counts and
    room counts as data/top_analysis.json, and one_per_day keeps each day's last snapshot;
  * tools/analyze_top.py room_guide: a room type's ship count equals the ships with at least one room of it, each
    heat map sums to about 1000, every design belongs to its type's list;
  * hull_guide: players add up to the ships, a hull's per-tile counts never exceed its players.

    python3 tools/test_history_guides.py
"""
import json, os, sys
from collections import Counter
HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)
import analyze_top as A  # noqa: E402
import history_top as Hs  # noqa: E402

FAILS = []


def check(ok, msg):
    if not ok:
        FAILS.append(msg)
        print("  FAIL", msg)


def load(name):
    with open(os.path.join(ROOT, "data", name), encoding="utf-8") as f:
        return json.load(f)


def main():
    lays_doc, an, ship_doc = load("top_layouts.json"), load("top_analysis.json"), load("top_ships.json")
    ships_by_id = {s["id"]: s for s in load("ships.json")["ships"]}
    lays = A.compact(lays_doc, ships_by_id)
    ships = [A.Ship(l, ships_by_id[l["ship_id"]]["hull"]) for l in lays if l["ship_id"] in ships_by_id]

    print("history snapshot of the current layouts")
    s = Hs.snapshot(lays_doc, "test", ships_by_id)
    check(s["ships"] == len(lays) and s["measured"] == len(ships), "ship counts")
    check(s["builds"] == {b["build"]: b["ships"] for b in an["builds"]["summary"]}, "builds match top_analysis.json")
    check({int(k): v for k, v in s["hulls"].items()} == {h["ship_id"]: h["count"] for h in an["hulls"]}, "hulls match")
    check(abs(s["m"]["rooms"][1] - an["per_ship"]["rooms"][1]) < 1e-9, "median rooms per ship")
    check(abs(s["m"]["armor"][1] - an["per_ship"]["armor"][1]) < 1e-9, "median armor per ship")
    for c, (mean, share) in s["cats"].items():
        v = [Counter(r["cat"] for r in sh.rooms).get(c, 0) for sh in ships]
        check(abs(mean - sum(v) / len(v)) < 1e-3 and abs(share - sum(1 for x in v if x) / len(v)) < 1e-3, f"cat {c}")
    check(sum(s["weapons"].values()) == len(ships), "one main weapon per ship")
    a = dict(s, updated="2026-01-01T01:00:00Z", date="2026-01-01")
    b = dict(s, updated="2026-01-01T05:00:00Z", date="2026-01-01")
    c = dict(s, updated="2026-01-15T05:00:00Z", date="2026-01-15")
    check([x["updated"] for x in Hs.one_per_day([c, b, a])] == [b["updated"], c["updated"]], "one_per_day keeps the day's last")

    print("room guide")
    build_of = {x["rank"]: x["build"] for x in an["builds"]["ships"]}
    cut_of = {int(k): {tuple(t) for t in v} for k, v in an["crew_access"]["per_ship"].items()}
    g = A.room_guide(ships, build_of, cut_of)
    by = {r["key"]: r for r in g["rooms"]}
    for r in g["rooms"]:
        check(abs(sum(r["heat"]) - 1000) <= len(r["heat"]), f"{r['key']} heat sums to 1000")
        check(abs(sum(r["thirds_x"]) - 1) < 0.01 and abs(sum(r["thirds_y"]) - 1) < 0.01, f"{r['key']} thirds")
        if r["name"] is None:
            n = sum(1 for sh in ships if any(x["cat"] == r["cat"] for x in sh.rooms))
            check(r["ships"] == n, f"{r['key']} ships {r['ships']} != {n}")
            check(all(by[d]["cat"] == r["cat"] for d, _ in r["designs"]), f"{r['key']} designs")
            check(r["rooms"] == sum(by[d]["rooms"] for d, _ in r["designs"]), f"{r['key']} rooms add up")
        check(r["examples"] == sorted(r["examples"]) and len(r["examples"]) <= 4, f"{r['key']} examples")

    print("hull guide")
    h = A.hull_guide(ships, build_of, ship_doc)
    check(sum(x["players"] for x in h["hulls"]) == len(ships), "players add up")
    for x in h["hulls"]:
        for w, flat in x["grid"].items():
            check(len(flat) % 3 == 0 and max(flat[2::3]) <= x["players"], f"{x['name']} {w} grid")
    print("FAILED: %d" % len(FAILS) if FAILS else "all checks passed")
    sys.exit(1 if FAILS else 0)


if __name__ == "__main__":
    main()
