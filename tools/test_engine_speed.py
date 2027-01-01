#!/usr/bin/env python3
"""Checks that the engine's speed-ups (python/ship_layout_finder.py) change no result, on real top-100 hulls and
rooms with the top style settings:

  * the score bound: finalize(state, floor=...) either gives the same result as finalize(state), or a Bound
    below `floor` that is at least the layout's real score (many random layouts and small edits of them, many
    floors);
  * the search with the bound (BOUND_PRUNE, the default) and without it makes the same choices: anneal, polish
    and the small-edit pass (tweak_polish) end on the same layout, score and random-number state;
  * legalize (which shoves rooms apart) gives the same layout, answer and random-number state as the slower
    reference it replaced (kept below).

    python3 tools/test_engine_speed.py              # 3 ships (about a minute)
    python3 tools/test_engine_speed.py --ships 6
"""
import argparse, json, os, random, sys
from collections import defaultdict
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


def legalize_ref(m, s, anchors, rng, max_iter=60):
    """The previous legalize (a full check of every touched room after each shove), as the reference."""
    pos = s["pos"]
    fixed = {}
    for x, y0, y1 in s["lifts"]:
        for y in range(y0, y1 + 1):
            fixed[(x, y)] = (x, y0, 1, y1 - y0 + 1)
    for vx, vy in s["vents"]:
        fixed[(vx, vy)] = (vx, vy, 1, 1)
    R = m.ROOMS

    def free_spot(r, x, y):
        w, h = R[r][2], R[r][3]
        return m.rect_ok(x, y, w, h, r) and not any(t in fixed for t in m.rect_tiles(x, y, w, h))

    occ = defaultdict(set)

    def tiles_of(r):
        return m.rect_tiles(pos[r][0], pos[r][1], R[r][2], R[r][3])

    def first_conflict(r):
        x, y = pos[r]
        if not m.rect_ok(x, y, R[r][2], R[r][3], r):
            return (None, None)
        for t in tiles_of(r):
            if t in fixed:
                return (None, fixed[t])
            on = occ[t]
            if len(on) > 1:
                for o in on:
                    if o < r:
                        return (o, None)
        return False

    bad = set()
    for r in range(m.NR):
        ts = tiles_of(r)
        if not m.rect_ok(pos[r][0], pos[r][1], R[r][2], R[r][3], r) or any(t in fixed or occ.get(t) for t in ts):
            bad.add(r)
        for t in ts:
            occ[t].add(r)
    for _ in range(max_iter):
        if not bad:
            return True
        r = min(bad)
        o, blk = first_conflict(r)
        mover = r
        if o is not None:
            if o in anchors and r not in anchors:
                mover = r
            elif r in anchors and o not in anchors:
                mover = o
            elif rng.random() < 0.5:
                mover = o
            other = o if mover == r else r
            blk = (pos[other][0], pos[other][1], R[other][2], R[other][3])
        mx, my = pos[mover]
        w, h = R[mover][2], R[mover][3]
        cands = []
        if blk is not None:
            bx, by, bw, bh = blk
            cands = [(bx - w, my), (bx + bw, my), (mx, by - h), (mx, by + bh)]
            cands.sort(key=lambda c: abs(c[0] - mx) + abs(c[1] - my) + rng.random() * 0.6)
        target = next(((cx, cy) for cx, cy in cands if free_spot(mover, cx, cy)), None)
        if target is None:
            target = next(((mx + dx, my + dy) for dx, dy in m.OFFSETS if free_spot(mover, mx + dx, my + dy)), None)
        if target is None:
            return False
        old = tiles_of(mover)
        for t in old:
            occ[t].discard(mover)
        pos[mover] = target
        new = tiles_of(mover)
        for t in new:
            occ[t].add(mover)
        touched = {mover}
        for t in old + new:
            touched.update(occ[t])
        for q in touched:
            if first_conflict(q) is False:
                bad.discard(q)
            else:
                bad.add(q)
    return False


def same_run(m, fn):
    """fn(rng) with the bound and without it: (results equal, result)."""
    out = []
    for prune in (True, False):
        m.BOUND_PRUNE = prune
        m._CACHE.clear()
        rng = random.Random(11)
        r = fn(rng)
        out.append((r, rng.random()))
    m.BOUND_PRUNE = True
    return out[0] == out[1], out[0][0]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--ships", type=int, default=3)
    a = ap.parse_args()
    data = json.load(open(os.path.join(ROOT, "data", "top_layouts.json"), encoding="utf-8"))
    an = json.load(open(os.path.join(ROOT, "data", "top_analysis.json"), encoding="utf-8"))
    ships = {s["id"]: s for s in json.load(open(os.path.join(ROOT, "data", "ships.json"), encoding="utf-8"))["ships"]}
    picked, hulls = [], set()
    for l in data["layouts"]:
        if l["ship_id"] in ships and l["ship_id"] not in hulls:
            hulls.add(l["ship_id"])
            picked.append(l)
        if len(picked) >= a.ships:
            break
    probe = W.build_module(dict(hull=["x" * 12] * 12, rooms=[], settings={"ARMOR_COUNT": 4}), SRC)
    for l in picked:
        ship = A.Ship(l, ships[l["ship_id"]]["hull"])
        settings = dict(MIN_LIFTS=1, MAX_LIFTS=4, VENT_COUNT=max(2, len(ship.vents)), ARMOR_COUNT=len(ship.armor),
                        LIFT_COST=2, W_PATTERN=3, W_SHELL=3, W_NC_CLUSTER=15, W_LIFT_DENSITY=20)
        cfg, rooms = A.ship_cfg(ship, an["patterns"], settings=settings)
        cfg["top50_priors"] = an.get("priors")
        cfg["settings"] = dict(cfg["settings"], **probe.TOP_STYLE)
        m = W.build_module(cfg, SRC)
        m.tick = lambda n: None
        real = dict(pos=[(r["x"], r["y"]) for r in rooms], lifts=list(ship.lifts), vents=[])
        real["vents"] = A.legal_vents(m, real, ship.vents)
        print(f"#{l['rank']} {l['ship_name']}: {m.NR} rooms, {len(m.ALL_TILES)} tiles", flush=True)
        rng = random.Random(l["rank"])
        states = [real]
        for _ in range(120):                       # random walks from the player's layout, and fresh starts
            states.append(m.neighbour(states[-1] if rng.random() < 0.8 else real, rng))
        for k in range(3):
            states.append(m.init_state(random.Random(k)))
        for r in rng.sample(range(m.NR), 4):
            states += m.room_tweaks(real, r, rng)[:20]
        states += m.lift_tweaks(real, rng)[:20]
        # 1) the bound
        n_bound = n_full = 0
        for st in states:
            full = m.finalize(st)
            if full is None:
                check(m.finalize(st, floor=0.0) is None, f"#{l['rank']}: illegal layout scored")
                continue
            for fl in (full[0] - 50, full[0] - 1e-6, full[0], full[0] + 1e-6, full[0] + 30, full[0] + 500):
                r = m.finalize(st, floor=fl)
                if type(r) is m.Bound:
                    n_bound += 1
                    check(full[0] <= r < fl, f"#{l['rank']}: bound {r} not in [{full[0]}, {fl})")
                else:
                    n_full += 1
                    check(r[0] == full[0] and r[2]["unreach"] == full[2]["unreach"],
                          f"#{l['rank']}: finalize with a floor scored {r[0]}, without {full[0]}")
        print(f"  bound: {len(states)} layouts, {n_bound} cut short, {n_full} scored in full", flush=True)
        check(n_bound > 0, f"#{l['rank']}: the bound never cut a layout short")
        # 2) the search with and without the bound
        ok, res = same_run(m, lambda g: (lambda b: (b[0]["pos"], b[1]))(m.anneal(g, 300, start=m.clone(real))))
        check(ok, f"#{l['rank']}: anneal differs with the bound")
        ok, res = same_run(m, lambda g: (lambda b: (b[0]["pos"], b[1][0] if b[1] else None))(m.polish(m.clone(real), g, 200)))
        check(ok, f"#{l['rank']}: polish differs with the bound")
        start = m.polish(m.clone(real), random.Random(3), 100)
        ok, res = same_run(m, lambda g: (lambda b: (b[0]["pos"], b[0]["lifts"], b[1][0], b[2]))(
            m.tweak_polish(m.clone(start[0]), start[1], g, None, passes=1)))
        check(ok, f"#{l['rank']}: tweak_polish differs with the bound")
        print(f"  search: anneal, polish and tweak_polish the same with and without the bound", flush=True)
        # 3) legalize against the reference
        bad = 0
        for i, st in enumerate(states[:150]):
            g = random.Random(i)
            r, q = g.randrange(m.NR), g.randrange(m.NR)
            dx, dy, sw = g.randint(-3, 3), g.randint(-2, 2), g.random() < 0.5
            res = []
            for fn in (m.legalize, lambda *x: legalize_ref(m, *x)):
                s2 = m.clone(st)
                s2["pos"][r] = (s2["pos"][r][0] + dx, s2["pos"][r][1] + dy)
                if sw and q != r:
                    s2["pos"][r], s2["pos"][q] = s2["pos"][q], s2["pos"][r]
                lr = random.Random(i)
                res.append((fn(s2, {r}, lr, 40), s2["pos"], lr.random()))
            bad += res[0] != res[1]
        check(bad == 0, f"#{l['rank']}: legalize differs from the reference on {bad} layouts")
        print(f"  legalize: same as the reference on 150 shoves", flush=True)
    print("\nRESULT:", "FAIL\n  " + "\n  ".join(FAILS) if FAILS else "all checks passed")
    sys.exit(1 if FAILS else 0)


if __name__ == "__main__":
    main()
