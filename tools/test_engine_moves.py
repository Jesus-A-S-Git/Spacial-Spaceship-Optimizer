#!/usr/bin/env python3
"""Checks the search moves that reshape a full hull (python/ship_layout_finder.py): open a lift column through
full decks (open_column, search move "lift_open"), split a tall lift in two / merge two (split_lift_cand,
merge_lift_cand, move "lift_split") and set two rooms one tile apart with a vent between them (open_vent_gap,
move "vent_gap") and line a combat room up with another so they share armor tiles (armor_spot, move
"armor_spot"), on real top-100 player layouts (their own hulls and rooms):

  * every layout they return is legal (no room off the hull or on another room, lifts and vents on free tiles),
    keeps every room and stays within MIN_LIFTS..MAX_LIFTS and VENT_COUNT;
  * open_column puts its lift where it was asked (lift ends may be trimmed to the floors beside them) and only
    moves rooms sideways; open_vent_gap's vent sits on the room's floor row right beside it;
  * the clean-up's list of these edits (lift_open_cands) holds only legal layouts;
  * apply_op with the new moves (and every other move) never returns an illegal layout.

    python3 tools/test_engine_moves.py              # 3 ships (a few seconds)
    python3 tools/test_engine_moves.py --ships 8
"""
import argparse, json, os, random, sys
HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(ROOT, "python"))
import analyze_top as A  # noqa: E402
import web_driver as W  # noqa: E402

SRC = os.path.join(ROOT, "python", "ship_layout_finder.py")
FAILS = []


def check(ok, msg):
    if not ok:
        FAILS.append(msg)
        print("  FAIL", msg, flush=True)
    return ok


def legal(m, st, what):
    ok = check(m.occupancy(st) is not None, f"{what}: layout not legal")
    ok = check(len(st["pos"]) == m.NR, f"{what}: rooms lost") and ok
    ok = check(m.MIN_LIFTS <= len(st["lifts"]) <= m.MAX_LIFTS, f"{what}: {len(st['lifts'])} lifts") and ok
    return check(len(st["vents"]) <= max(m.VENT_COUNT, 0), f"{what}: {len(st['vents'])} vents > {m.VENT_COUNT}") and ok


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--ships", type=int, default=3)
    a = ap.parse_args()
    data = json.load(open(os.path.join(ROOT, "data", "top_layouts.json"), encoding="utf-8"))
    an = json.load(open(os.path.join(ROOT, "data", "top_analysis.json"), encoding="utf-8"))
    ships = {s["id"]: s for s in json.load(open(os.path.join(ROOT, "data", "ships.json"), encoding="utf-8"))["ships"]}
    picked, hulls = [], set()
    for l in data["layouts"]:
        if l["ship_id"] in ships and l["ship_id"] not in hulls and A.Ship(l, ships[l["ship_id"]]["hull"]).lifts:   # (the search keeps 1+ lifts)
            hulls.add(l["ship_id"])
            picked.append(l)
        if len(picked) >= a.ships:
            break
    opened = 0
    for l in picked:
        ship = A.Ship(l, ships[l["ship_id"]]["hull"])
        settings = dict(MIN_LIFTS=min(2, len(ship.lifts)) or 1, MAX_LIFTS=max(4, len(ship.lifts) + 1), VENT_COUNT=max(4, len(ship.vents)),
                        ARMOR_COUNT=len(ship.armor))
        cfg, rooms = A.ship_cfg(ship, an["patterns"], settings=settings)
        m = W.build_module(cfg, SRC)
        st = dict(pos=[(r["x"], r["y"]) for r in rooms], lifts=list(ship.lifts), vents=[])
        st["vents"] = A.legal_vents(m, st, ship.vents)
        if m.occupancy(st) is None:
            print(f"#{l['rank']}: player layout not legal in the model, skipped")
            continue
        rng = random.Random(l["rank"])
        n = dict(open=0, split=0, merge=0, vent=0)
        # open_column at every column over neighbouring floor rows
        rows = m._floor_rows(st["pos"])
        for x in sorted({t[0] for t in m.ALL_TILES}):
            for i in range(len(rows) - 1):
                c = m.open_column(st, x, rows[i], rows[i + 1], rng)
                if c is None:
                    continue
                n["open"] += 1
                what = f"#{l['rank']} open_column x={x} rows {rows[i]}-{rows[i + 1]}"
                if not legal(m, c, what):
                    continue
                check(any(lx == x and y0 >= rows[i] and y1 <= rows[i + 1] for lx, y0, y1 in c["lifts"]), f"{what}: no lift at x={x}")
                check(all(p[1] == q[1] for p, q in zip(st["pos"], c["pos"])), f"{what}: a room moved up or down")
        for _ in range(60):
            for kind, fn in (("split", m.split_lift_cand), ("merge", m.merge_lift_cand)):
                c = fn(st, rng)
                if c is not None:
                    n[kind] += 1
                    legal(m, c, f"#{l['rank']} {kind}")
        for c in m.lift_open_cands(st, rng):           # the clean-up's list of every opened column / split / merge
            n["cands"] = n.get("cands", 0) + 1
            legal(m, c, f"#{l['rank']} lift_open_cands")
        for r in range(m.NR):
            for d in (-1, 1):
                if len(st["vents"]) >= m.VENT_COUNT:
                    st = dict(st, vents=st["vents"][:m.VENT_COUNT - 1])
                c = m.open_vent_gap(st, r, d, rng)
                if c is None:
                    continue
                n["vent"] += 1
                what = f"#{l['rank']} open_vent_gap room {r} side {d}"
                if legal(m, c, what):
                    x, y = c["pos"][r]
                    fy = y + m.ROOMS[r][3] - 1
                    gx = x + m.ROOMS[r][2] if d > 0 else x - 1
                    check((gx, fy) in [tuple(v) for v in c["vents"]], f"{what}: no vent beside the room's floor")
        # armor_spot (move "armor_spot"): a spot on the hull lined up with another combat room, one free row above
        # or below it (an armor belt both rooms share) or right beside it on its floor row
        spots = 0
        for r in range(m.NC):
            p = m.armor_spot(st, r, rng)
            if p is None:
                continue
            spots += 1
            x, y = p
            w, h = m.ROOMS[r][2], m.ROOMS[r][3]
            check(m.rect_ok(x, y, w, h, r), f"#{l['rank']} armor_spot room {r}: {p} off the hull")
            lined = False
            for q in range(m.NC):
                if q == r:
                    continue
                qx, qy = st["pos"][q]
                qw, qh = m.ROOMS[q][2], m.ROOMS[q][3]
                xo = x < qx + qw and qx < x + w
                if xo and (y + h + 1 == qy or qy + qh + 1 == y):
                    lined = True
                if y + h == qy + qh and (x + w == qx or qx + qw == x):
                    lined = True
            check(lined, f"#{l['rank']} armor_spot room {r}: {p} not lined up with a combat room")
        check(spots > 0, f"#{l['rank']}: armor_spot found no spot for any combat room")
        n["armor_spot"] = spots
        bad = 0
        for op in range(m.NOPS):
            cur = st
            for _ in range(40):
                nxt = m.apply_op(cur, rng, op)
                if m.occupancy(nxt) is None:
                    bad += 1
                    break
                cur = nxt
        check(bad == 0, f"#{l['rank']}: apply_op returned {bad} illegal layouts")
        # a fixed lift count (MIN_LIFTS == MAX_LIFTS): split / merge / open must never change it
        k = max(1, len(st["lifts"]))
        cfg2, _ = A.ship_cfg(ship, an["patterns"], settings=dict(settings, MIN_LIFTS=k, MAX_LIFTS=k))
        m2 = W.build_module(cfg2, SRC)
        if len(st["lifts"]) == k:
            over = 0
            for op in (12, 13):
                cur = st
                for _ in range(150):
                    nxt = m2.apply_op(cur, rng, op)
                    if len(nxt["lifts"]) != k:
                        over += 1
                        break
                    cur = nxt if m2.occupancy(nxt) is not None else cur
            check(over == 0, f"#{l['rank']}: with {k} lifts fixed, a lift move changed the lift count")
        print(f"#{l['rank']} {l['ship_name']}: opened {n['open']} lift columns, {n['split']} splits, {n['merge']} merges, "
              f"{n['vent']} vent gaps, {n.get('cands', 0)} clean-up lift edits, armor spots for {n['armor_spot']} combat rooms; every move legal" + ("" if not FAILS else " (with failures above)"), flush=True)
        opened += n["open"] + n["vent"]        # (a full hull may have no room for either: counted over all ships)
    check(opened > 0, "no lift column or vent gap could be opened on any ship")
    print("\nRESULT: " + (f"{len(FAILS)} failures" if FAILS else "all checks passed"))
    sys.exit(1 if FAILS else 0)


if __name__ == "__main__":
    main()
