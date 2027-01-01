#!/usr/bin/env python3
"""Checks that real top-100 layouts are read the way the game builds them (README: Crew paths and power in the top 100).

    PYTHONHASHSEED=0 python3 tools/test_top_paths.py

* one-tile lifts and game-like vents that touch above or diagonally are legal (the page scores every top layout);
  the optimizer's original vents still may not touch
* no real vent is dropped when a top layout is read, and no top layout has a layout problem
* command rooms are non-combat (no power, no crew work), here and on the page (js/categories.js, js/shipmeasures.js)
* the #1 ship has no cut-off combat room
* every top ship's power is inside the band the page marks (recommend.power_range)
"""
import json, os, re, sys
HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(ROOT, "python"))
import analyze_top as A  # noqa: E402
import web_driver  # noqa: E402

SRC = os.path.join(ROOT, "python", "ship_layout_finder.py")
fails = 0


def ok(cond, what):
    global fails
    if not cond:
        fails += 1
    print(("ok   " if cond else "FAIL ") + what)


# ---- small hull: two decks of two rooms, a lift between them
hull = ["xxxxxxxx"] * 6
rooms = [dict(name="Laser", cat="laser", kind="combat", w=2, h=2, count=2, armor=""),
         dict(name="Bedroom", cat="crew", kind="noncombat", w=2, h=2, count=2, armor="")]
pos = [(0, 0), (3, 0), (0, 3), (3, 3)]
for game in (True, False):
    m = web_driver.build_module(dict(hull=hull, rooms=rooms, walk_noncombat=game, vent_game_links=game,
                                     settings=dict(ARMOR_COUNT=0)), SRC)
    one = dict(pos=pos, lifts=[(2, 1, 1)], vents=[])
    ok(not web_driver.layout_problems(m, one), f"one-tile lift is legal (game-like walking {game})")
    stacked = dict(pos=pos, lifts=[], vents=[(6, 1), (6, 2)])
    probs = web_driver.layout_problems(m, stacked)
    if game:
        ok(not probs and m.occupancy(stacked) is not None, "game-like vents may sit above each other")
    else:
        ok(any("touches the vent" in p for p in probs) and m.occupancy(stacked) is None, "original vents may not touch")
m = web_driver.build_module(dict(hull=hull, rooms=rooms, walk_noncombat=True, vent_game_links=True,
                                 settings=dict(ARMOR_COUNT=0)), SRC)
res = m.finalize(dict(pos=pos, lifts=[(2, 1, 1)], vents=[]))
ok(res and res[2]["unreach"] == 0, "a one-tile lift links the rooms on its left and right")

# ---- command rooms are non-combat everywhere
ok(A.CAT_KIND["command"] == "noncombat", "analyze_top: command rooms are non-combat")
with open(os.path.join(ROOT, "js", "categories.js"), encoding="utf-8") as f:
    ok(re.search(r'id: "command"[^}]*kind: "noncombat"', f.read()) is not None, "categories.js: command rooms are non-combat")
with open(os.path.join(ROOT, "js", "shipmeasures.js"), encoding="utf-8") as f:
    ok('command: "noncombat"' in f.read(), "shipmeasures.js: command rooms are non-combat")

# ---- the real top 100
with open(os.path.join(ROOT, "data", "top_layouts.json"), encoding="utf-8") as f:
    data = json.load(f)
with open(os.path.join(ROOT, "data", "ships.json"), encoding="utf-8") as f:
    sb = {s["id"]: s for s in json.load(f)["ships"]}
with open(os.path.join(ROOT, "data", "top_analysis.json"), encoding="utf-8") as f:
    an = json.load(f)
ships = [A.Ship(l, sb[l["ship_id"]]["hull"]) for l in A.compact(data, sb) if l["ship_id"] in sb]
dropped = problems = 0
first_cut = None
for s in ships:
    cfg, rs = A.ship_cfg(s, an["patterns"])
    mm = web_driver.build_module(cfg, SRC)
    st = dict(pos=[(r["x"], r["y"]) for r in rs], lifts=list(s.lifts), vents=[])
    st["vents"] = A.legal_vents(mm, st, s.vents)
    dropped += len(s.vents) - len(st["vents"])
    probs = [p for p in web_driver.layout_problems(mm, st) if "more than the" not in p]
    problems += bool(probs)
    if s.lay["rank"] == min(x.lay["rank"] for x in ships):
        r = mm.finalize(st)
        first_cut = r[2]["unreach"] if r else None
ok(dropped == 0, f"no real vent dropped ({dropped})")
ok(problems == 0, f"no top layout has a layout problem ({problems})")
ok(first_cut == 0, f"the best-ranked ship has no cut-off combat room pair ({first_cut})")
pr = an["recommend"].get("power_range")
ok(pr and 0 < pr[0] <= pr[1] < 1, f"power_range stored ({pr})")
fam = A.room_designs()
ratios = [A.power_ratio(s, fam) for s in ships]
ok(all(r is None or pr[0] - 1e-3 <= r <= pr[1] + 1e-3 for r in ratios), "every top ship's power is inside the marked band")
ok(all(r is None or r < 1 for r in ratios), "every top ship draws more at full power than its reactors make")

# one-tile lifts: the search can still move a layout that has one (trim_lifts keeps them)
import random  # noqa: E402
for s in ships:
    if not any(y0 == y1 for _, y0, y1 in s.lifts):
        continue
    cfg, rs = A.ship_cfg(s, an["patterns"])
    mm = web_driver.build_module(cfg, SRC)
    st = dict(pos=[(r["x"], r["y"]) for r in rs], lifts=list(s.lifts), vents=[])
    st["vents"] = A.legal_vents(mm, st, s.vents)
    rng = random.Random(1)
    moved = 0
    for _ in range(200):
        r = mm.apply_op(mm.clone(st), rng, rng.randrange(12))
        moved += r is not None and (r["pos"] != st["pos"] or r["lifts"] != st["lifts"])
    ok(mm.trim_lifts(st) is not None and moved > 40, f"#{s.lay['rank']}: a layout with a one-tile lift can still be moved ({moved} of 200 moves)")
    break

print("all passed" if not fails else f"{fails} failed")
sys.exit(1 if fails else 0)
