#!/usr/bin/env python3
"""Checks tools/stamps_top.py (the Layout editor's deck stamps, data/top_stamps.json):
  * a pattern three ships build (one of them mirrored) is found once, with its rooms, lift and armor belt;
  * a pattern only two ships build is not kept;
  * on the real top-100 data: every stamp is used by MIN_SHIPS ships or more, its rooms lie in its box and do not
    overlap, names are unique per family, the result does not change between runs, and data/top_stamps.json has
    the same shape.
    python3 tools/test_stamps.py
"""
import json, os, sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)
import analyze_top as A  # noqa: E402
import stamps_top as S  # noqa: E402

fails = checks = 0


def ok(cond, msg):
    global fails, checks
    checks += 1
    if not cond:
        fails += 1
        print("FAIL", msg)


def ship(rank, rooms, hull_w=24, hull_h=10):
    """A made-up top ship: rooms as [x, y, w, h, type, short, name] (Lift / Armor / Corridor tiles too)."""
    hull = ["x" * hull_w] * hull_h
    return A.Ship({"rank": rank, "rooms": rooms}, hull)


def reactor_laser(x, y, mirror=False):
    """Reactor 3x2 + Laser 2x2 on one floor, a lift on the right, armor belt above."""
    rs = [[x, y, 3, 2, "Reactor", "", "Small Reactor"], [x + 3, y, 2, 2, "Laser", "", "Photon Phaser"]]
    if mirror:
        rs = [[x + 2, y, 3, 2, "Reactor", "", "Small Reactor"], [x, y, 2, 2, "Laser", "", "Photon Phaser"]]
    rs += [[x + k, y - 1, 1, 1, "Armor", "", "Armor"] for k in range(5)]
    lift_x = x - 1 if mirror else x + 5
    rs += [[lift_x, y + k, 1, 1, "Lift", "", "Lift"] for k in range(-1, 2)]
    return rs


# ---- made-up ships: the same stamp three times (once mirrored), another only twice
ships = [ship(1, reactor_laser(2, 3)), ship(2, reactor_laser(10, 5)), ship(3, reactor_laser(6, 4, mirror=True)),
         ship(4, [[1, 2, 2, 2, "Bedroom", "", "Bedroom"], [3, 2, 2, 2, "Bedroom", "", "Bedroom"]]),
         ship(5, [[1, 2, 2, 2, "Bedroom", "", "Bedroom"], [3, 2, 2, 2, "Bedroom", "", "Bedroom"]])]
out = S.mine(ships, log=lambda *a: None)
RW = {"Reactor + Weapon", "Weapon + Reactor"}   # (the stamp may face either way)
rows = [s for s in out if s["family"] == "row"]
ok(any(s["name"] in RW and s["ships"] == 3 for s in rows), f"the reactor + laser row in 3 ships: {[(s['name'], s['ships']) for s in rows]}")
lift = [s for s in out if s["family"] == "lift"]
ok(len(lift) == 1 and lift[0]["ships"] == 3 and lift[0]["lifts"] and lift[0]["w"] == 6, f"with its lift (mirror images count as one): {lift}")
belt = [s for s in out if s["family"] == "belt"]
ok(len(belt) == 1 and "armor belt above" in belt[0]["name"] and len(belt[0]["armor"]) == 5 and belt[0]["h"] == 3, f"with its armor belt: {belt}")
ok(not any("Bedroom" in s["name"] for s in out), "a pattern of two ships is not kept")
r = next(s for s in rows if s["name"] in RW)
ok(sorted(x[5] for x in r["rooms"]) == ["laser", "reactor"] and {x[6] for x in r["rooms"]} == {"Small Reactor", "Photon Phaser"}, "slots keep the most used room")

# ---- the real top 100
with open(os.path.join(ROOT, "data", "ships.json"), encoding="utf-8") as f:
    by_id = {s.get("id"): s for s in json.load(f)["ships"]}
with open(os.path.join(ROOT, "data", "top_layouts.json"), encoding="utf-8") as f:
    lays = A.compact(json.load(f), by_id)
real = sorted((A.Ship(l, by_id[l["ship_id"]]["hull"]) for l in lays if l.get("ship_id") in by_id), key=lambda s: s.lay["rank"])
got = S.mine(real, log=lambda *a: None)
ok(json.dumps(got) == json.dumps(S.mine(real, log=lambda *a: None)), "the same stamps every run")
ok(len(got) >= 10, f"{len(got)} stamps from the top 100")
for s in got:
    ok(s["ships"] >= S.MIN_SHIPS, f"{s['id']}: only {s['ships']} ships")
    tiles = set()
    for x, y, w, h, *_ in s["rooms"]:
        ok(0 <= x and x + w <= s["w"] and 0 <= y and y + h <= s["h"], f"{s['id']}: a room outside the box")
        t = {(a, b) for a in range(x, x + w) for b in range(y, y + h)}
        ok(not (t & tiles), f"{s['id']}: rooms overlap")
        tiles |= t
    for fam, n in S.PER_FAMILY.items():
        names = [x["name"] for x in got if x["family"] == fam]
        ok(len(names) == len(set(names)) and len(names) <= n, f"family {fam}: names unique, at most {n}")
with open(os.path.join(ROOT, "data", "top_stamps.json"), encoding="utf-8") as f:
    disk = json.load(f)
ok(isinstance(disk.get("stamps"), list) and disk["stamps"] and set(disk["stamps"][0]) == set(got[0]), "data/top_stamps.json has the stamps' shape")

print(f"{checks - fails} of {checks} checks passed")
sys.exit(1 if fails else 0)
