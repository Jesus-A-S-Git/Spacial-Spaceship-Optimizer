#!/usr/bin/env python3
"""How close does the optimizer get to real top-100 ships?

For top ships the calibration did not fit on (even ranks), give the optimizer the SAME hull and the SAME
rooms as the real player, with the website's default settings, and compare its best layout with the real
one: score, and how "top-like" it is (lifts, edge use, armor on priority rooms, grouped non-combat rooms,
learned room-pair patterns, reachability).

    python3 tools/benchmark_top.py                                   # original vs top style, 8 ships x 40 s
    python3 tools/benchmark_top.py --into data/top_analysis.json     # also store the results for the Top 100 page

Checking an engine change (is it better or worse?). Use a fixed amount of search work (restarts, not seconds)
so the numbers do not depend on how busy the machine is, save a baseline with the unchanged engine, then
compare the changed engine against it. --compare prints per-ship differences and exits with status 1 when
the changed engine is worse (lower mean score, less armor or more cut-off rooms beyond the tolerance):

    python3 tools/benchmark_top.py --ships 8 --restarts 6 --seed 1,2,3 --configs top,top+templates --jobs 4 --save /tmp/base.json
    # ... change python/ship_layout_finder.py or python/web_driver.py ...
    python3 tools/benchmark_top.py --ships 8 --restarts 6 --seed 1,2,3 --configs top,top+templates --jobs 4 --compare /tmp/base.json

--armor adds the armor report (--armor-from FILE: the same for a --save file, without a new run): per run the armor and crew-path terms of the player's and the engine's layout, the
armor spots each room arrangement leaves (free tiles beside a combat room, of them beside two), lift tiles and
armor placed.

(--seed 1,2,3: every ship once per seed, less noise; --jobs 4: four ships at once, same results.)

Also: BENCH_SRC=/path/to/other/ship_layout_finder.py runs another engine version with the same driver.
Spare space (top ships fill their whole hull, so unused open tiles are rare): BENCH_DROP=6 leaves out every 6th
non-priority room, BENCH_BONUS=1 places filler bonus rooms in the spare space (as the page does).
"""
import argparse, json, os, statistics, sys, time
HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(ROOT, "python"))
import analyze_top as A  # noqa: E402
import web_driver  # noqa: E402

ROUNDS = 1                       # --rounds (time mode only)
SRC = os.environ.get("BENCH_SRC") or os.path.join(ROOT, "python", "ship_layout_finder.py")
# the website's defaults (js/app.js DEFAULTS.settings), armor count taken from the real ship
SITE = dict(MIN_LIFTS=2, MAX_LIFTS=6, START_LIFTS=2, VENT_COUNT=8, VENT_LINK_COST=1, LIFT_COST=2, MAX_EMPTY_RUN=3,
            W_PATTERN=3, W_SHELL=3, W_NC_CLUSTER=15, W_LIFT_DENSITY=20, W_BOOST=20, W_GATE=10)


def shape(m, state):
    """Top-likeness measures of one layout (same definitions for real and optimized layouts)."""
    res = m.finalize(state)
    if not res:
        return None
    score, g, info = res
    tiles = info["tiles"]
    pos = state["pos"]
    edge = {"priority": [0, 0], "combat": [0, 0], "noncombat": [0, 0]}
    nc_alone = nc = 0
    for r in range(m.NR):
        x, y = pos[r]
        ring = m.ring_of(x, y, m.ROOMS[r][2], m.ROOMS[r][3])
        k = m.ROOM_KIND[r]
        e = edge["noncombat" if k not in edge else k]
        e[0] += sum(1 for t in ring if not m.ok_tile(*t))
        e[1] += len(ring)
        if r >= m.NC:
            nc += 1
            if not any(tiles.get(t, -1) >= m.NC and tiles[t] != r for t in ring):
                nc_alone += 1
    pri = [info["touch"].get(r, 0) for r in m.PRIORITY_IDX]
    longest = max((mm.end() - mm.start() for row in g for mm in m._DOTS.finditer("".join(row))), default=0)
    return dict(score=score, vents=len(state["vents"]), vents_useless=info["vent_pen"], armor_sum=info["arm_sum"], empty=info["empty_unused"], corridor=info["corridor"],
                longest_run=longest, long_extra=info["long_extra"], lifts=len({x for x, _, _ in state["lifts"]}), unreach=info["unreach"],
                travel=info["avg"], pattern=info.get("pattern", 0.0),
                edge_pri=edge["priority"][0] / max(1, edge["priority"][1]),
                edge_com=edge["combat"][0] / max(1, edge["combat"][1]),
                edge_nc=edge["noncombat"][0] / max(1, edge["noncombat"][1]),
                nc_grouped=1 - nc_alone / nc if nc else 1.0,
                armor_pri=statistics.mean(pri) if pri else 0.0, armor_float=info["floating"])


def run_bench(lays, data, an, ships_by_id, seconds, overrides, templates, log=print, similar=False, restarts=0, seed=1, jobs=1):
    """Run every ship (once per seed when `seed` is a list); with jobs > 1 several runs at once (one process
    each; same results as one at a time)."""
    seeds = seed if isinstance(seed, (list, tuple)) else [seed]
    args = [(l, data, an, ships_by_id, seconds, overrides, templates, similar, restarts, sd) for sd in seeds for l in lays]
    rows = []
    if jobs > 1 and len(args) > 1:
        import multiprocessing as mp
        with mp.get_context("fork").Pool(min(jobs, len(args))) as pool:
            results = pool.imap(_bench_one, args)
            for row, lines in results:
                for line in lines:
                    log(line, flush=True)
                if row:
                    rows.append(row)
    else:
        for a in args:
            row, lines = _bench_one(a, log)
            if row:
                rows.append(row)
    return rows


def _bench_one(args, log=None):
    """One ship: (row or None, log lines). Lines are printed at once when `log` is given."""
    l, data, an, ships_by_id, seconds, overrides, templates, similar, restarts, seed = args
    lines = []

    def say(msg, **_):
        if log:
            log(msg, flush=True)
        else:
            lines.append(msg)
    ship = A.Ship(l, ships_by_id[l["ship_id"]]["hull"])
    settings = dict(SITE, ARMOR_COUNT=len(ship.armor), VENT_COUNT=len(ship.vents))   # same armor and vents as the real ship
    if os.environ.get("BENCH_VENTS"):
        settings["VENT_COUNT"] = int(os.environ["BENCH_VENTS"])
    drop = int(os.environ.get("BENCH_DROP", "0") or 0)
    if drop > 1:                    # spare hull space (top ships fill their hull): leave out every drop-th non-priority room
        ship.rooms = [r for i, r in enumerate(ship.rooms) if r["kind"] == "priority" or i % drop != drop - 1]
    cfg, rooms = A.ship_cfg(ship, an["patterns"], settings=settings)
    if os.environ.get("BENCH_BONUS") == "1":                   # the page default: filler bonus rooms in spare space
        cfg["place_bonus_rooms"] = True
    cfg["top50_priors"] = an.get("priors")
    m = web_driver.build_module(cfg, SRC)                       # judge: website defaults, original weights
    real_state = dict(pos=[(r["x"], r["y"]) for r in rooms], lifts=list(ship.lifts), vents=[])
    real_state["vents"] = A.legal_vents(m, real_state, ship.vents)
    real = shape(m, real_state)
    if real is None:
        say(f"#{l['rank']}: real layout not legal in the model, skipped")
        return None, lines
    search = dict(iters=1200, polish=300, restarts=0, time_limit=seconds, seed=seed, population=24)
    if restarts:                    # fixed amount of work: same result on a busy or an idle machine
        search.update(restarts=restarts, time_limit=0, cleanup_seconds=3600)
    run_cfg = dict(cfg, settings=dict(cfg["settings"], **overrides), search=search)
    if templates:
        others = [o for o in data["layouts"] if o["ship_id"] == l["ship_id"] and o["rank"] != l["rank"]][:6]
        run_cfg["templates"] = [{"rooms": [[r["x"], r["y"], r["w"], r["h"], r["cat"]] for r in A.Ship(o, ship.hull).rooms],
                                 "lifts": [list(s) for s in A.Ship(o, ship.hull).lifts],
                                 "vents": [list(v) for v in A.Ship(o, ship.hull).vents]} for o in others]
    decks = os.environ.get("BENCH_DECKS", "always")          # the website default: always
    if decks != "0":
        run_cfg["deck_starts"] = "always" if decks == "always" else True
    if similar:                     # borrowed from OTHER hulls with a similar shape (never this hull)
        sim = A.similar_templates(ship.hull, data["layouts"], ships_by_id, exclude_ship_ids={l["ship_id"]},
                                  max_n=6, min_overlap=float(os.environ.get("BENCH_MIN_OVERLAP", "0.6")))
        run_cfg["templates"] = [t for _, _, t in sim]
        say(f"  #{l['rank']}: {len(sim)} borrowed layouts" + (f", best overlap {sim[0][0]:.2f} ({sim[0][1]})" if sim else ""))
    out = []
    t_run = time.time()
    if ROUNDS > 1 and not restarts:
        # like the page: several rounds of `seconds`; each round starts from the best layouts found so far
        found = {}
        for rnd in range(1, ROUNDS + 1):
            rc = dict(run_cfg, search=dict(search, seed=seed * 1000 + rnd * 37),
                      seed_states=[v[1] for v in sorted(found.values(), key=lambda v: -v[0])[:6]])
            if rnd > 1:
                rc["templates"] = []
            web_driver.run(json.dumps(rc), SRC, lambda s: out.append(json.loads(s)))
            for lay in (next((o for o in reversed(out) if o.get("layouts")), {}) or {}).get("layouts", []):
                found[json.dumps(lay["state"])] = (lay["score"], lay["state"], lay)
        if found:
            out.append(dict(layouts=[v[2] for v in sorted(found.values(), key=lambda v: -v[0])]))
    else:
        web_driver.run(json.dumps(run_cfg), SRC, lambda s: out.append(json.loads(s)))
    t_run = time.time() - t_run
    best = next((o for o in reversed(out) if o.get("layouts")), None)
    if not best:
        say(f"#{l['rank']}: optimizer found nothing")
        return None, lines
    st = best["layouts"][0]["state"]
    opt = shape(m, dict(pos=[tuple(p) for p in st["pos"]], lifts=[tuple(x) for x in st["lifts"]], vents=[tuple(v) for v in st["vents"]]))
    if opt is None:
        return None, lines
    # run_score: the best layout's score under the settings the search ran with (what the engine maximises)
    row = dict(rank=l["rank"], seed=seed, ship=l["ship_name"], rooms=m.NR, real=real, opt=opt,
               run_score=best["layouts"][0]["score"], seconds=round(t_run, 1), state=st)
    say(f"  #{l['rank']:>3}{'' if seed == 1 else f'/s{seed}'} {l['ship_name'][:26]:26} armor real {real['armor_sum']:>4.0f} opt {opt['armor_sum']:>4.0f}"
        f" | unreachable {real['unreach']}/{opt['unreach']} | lifts {real['lifts']}/{opt['lifts']}"
        f" | unused {real['empty']}/{opt['empty']} (run {real['longest_run']}/{opt['longest_run']})"
        f" | score {row['run_score']:.1f} ({t_run:.0f}s)")
    return row, lines


ARMOR_TERMS = ["armor value", "rooms without armor", "armor outside the room's range", "armor touching no combat room"]
CREW_TERMS = ["cut-off combat room pairs", "detours", "worst trip (reach)", "combat-room travel"]


def armor_spots(m, state):
    """Where armor can go in a layout: (free tiles touching a combat room, of them touching 2+ combat rooms,
    lift tiles, free tiles in all). The engine places armor on its own with the same greedy pick for both
    layouts (a swap search finds nothing better on the top-100 ships), so what differs is the room arrangement."""
    tiles, lifts, vents = m.occupancy(state)
    fs = m._free_set()
    spots = {}
    for r in range(m.NC):
        x, y = state["pos"][r]
        for t in m.ring_of(x, y, m.ROOMS[r][2], m.ROOMS[r][3]):
            if t in fs and t not in tiles and t not in lifts and t not in vents:
                spots.setdefault(t, set()).add(r)
    free = sum(1 for t in fs if t not in tiles and t not in lifts and t not in vents)
    return len(spots), sum(1 for v in spots.values() if len(v) > 1), len(lifts), free


def armor_report(rows, data, an, ships_by_id, style, log=print):
    """Armor of the engine's layouts against the players' (same hull, rooms, armor and vent count), judged with the
    settings the search ran with: the armor terms and the crew-path terms of the score, the armor spots the room
    arrangement leaves, and how often the engine beats the player without the crew-path terms. Returns a dict."""
    by_rank = {l["rank"]: l for l in data["layouts"]}
    recs, mods = [], {}
    for row in sorted(rows, key=lambda r: (r["rank"], r.get("seed", 1))):
        l = by_rank.get(row["rank"])
        if not l or not row.get("state"):
            continue
        if row["rank"] not in mods:
            ship = A.Ship(l, ships_by_id[l["ship_id"]]["hull"])
            settings = dict(SITE, ARMOR_COUNT=len(ship.armor), VENT_COUNT=len(ship.vents))
            cfg, rooms = A.ship_cfg(ship, an["patterns"], settings=dict(settings, **style))
            cfg["top50_priors"] = an.get("priors")
            m = web_driver.build_module(cfg, SRC)
            real = dict(pos=[(r["x"], r["y"]) for r in rooms], lifts=list(ship.lifts), vents=[])
            real["vents"] = A.legal_vents(m, real, ship.vents)
            mods[row["rank"]] = (m, real, A.score_terms(m, real))
        m, real, rp = mods[row["rank"]]
        st = row["state"]
        eng = dict(pos=[tuple(p) for p in st["pos"]], lifts=[tuple(x) for x in st["lifts"]], vents=[tuple(v) for v in st["vents"]])
        ep = A.score_terms(m, eng)
        if not rp or not ep:
            continue
        recs.append(dict(rank=row["rank"], seed=row.get("seed", 1), need=m.ARMOR_COUNT, player=rp, engine=ep,
                         spots=(armor_spots(m, real), armor_spots(m, eng)), placed=(len(rp[2]["armor"]), len(ep[2]["armor"]))))
    if not recs:
        return None
    mean = lambda f: statistics.mean(f(r) for r in recs)
    log("\n=== armor: engine vs player (the search's own score) ===")
    log(f"  {'run':8} {'armor':>5} | {'spots P/E':>9} | {'2-room P/E':>10} | {'lift tiles P/E':>14} | {'placed P/E':>10} | armor terms P/E | crew terms P/E")
    for r in recs:
        (sp, se), (pp, pe) = r["spots"], r["placed"]
        at = lambda p: sum(p[1][t] for t in ARMOR_TERMS)
        ct = lambda p: sum(p[1][t] for t in CREW_TERMS)
        log(f"  #{r['rank']:>3}/s{r['seed']:<2} {r['need']:>5} | {sp[0]:>4}/{se[0]:<4} | {sp[1]:>5}/{se[1]:<4} | {sp[2]:>7}/{se[2]:<6} | {pp:>5}/{pe:<4} |"
            f" {at(r['player']):>7.0f}/{at(r['engine']):<7.0f} | {ct(r['player']):>7.0f}/{ct(r['engine']):<7.0f}")
    out = dict(runs=len(recs), terms={})
    for t in ARMOR_TERMS + CREW_TERMS:
        p, e = mean(lambda r: r["player"][1][t]), mean(lambda r: r["engine"][1][t])
        out["terms"][t] = dict(player=round(p, 1), engine=round(e, 1))
        log(f"  {t:34} player {p:>8.1f}  engine {e:>8.1f}  ({e - p:+.1f})")
    short = [r for r in recs if r["placed"][1] < r["need"]]
    nocrew = lambda p: p[0] - sum(p[1][t] for t in CREW_TERMS)
    out.update(engine_beats=sum(1 for r in recs if r["engine"][0] > r["player"][0]),
               beats_without_crew=sum(1 for r in recs if nocrew(r["engine"]) > nocrew(r["player"])),
               armor_short=len(short),
               short_tiles=round(statistics.mean(r["need"] - r["placed"][1] for r in short), 1) if short else 0,
               short_extra_lift_tiles=round(statistics.mean(r["spots"][1][2] - r["spots"][0][2] for r in short), 1) if short else 0,
               two_room_spots=[round(mean(lambda r: r["spots"][0][1]), 1), round(mean(lambda r: r["spots"][1][1]), 1)],
               mean_score=[round(mean(lambda r: r["player"][0]), 1), round(mean(lambda r: r["engine"][0]), 1)])
    log(f"  engine beats the player on {out['engine_beats']} of {len(recs)} runs, without the crew-path terms on {out['beats_without_crew']}")
    log(f"  armor spots touching two combat rooms: player {out['two_room_spots'][0]}, engine {out['two_room_spots'][1]} (mean)")
    if short:
        log(f"  {len(short)} runs place fewer armor tiles than asked ({out['short_tiles']} short on average); their lifts take "
            f"{out['short_extra_lift_tiles']} more tiles than the player's")
    return out


KEYS = ["vents", "vents_useless", "armor_sum", "armor_pri", "armor_float", "lifts", "unreach", "travel", "nc_grouped", "edge_nc", "edge_com", "edge_pri", "empty", "longest_run"]


def summary(rows):
    med = lambda k, w: round(statistics.median(r[w][k] for r in rows), 3)
    return dict(ships=len(rows), real={k: med(k, "real") for k in KEYS}, optimizer={k: med(k, "opt") for k in KEYS},
                armor_at_least_real=sum(1 for r in rows if r["opt"]["armor_sum"] >= r["real"]["armor_sum"]),
                mean_score=round(statistics.mean(r["run_score"] for r in rows), 2),
                mean_armor=round(statistics.mean(r["opt"]["armor_sum"] for r in rows), 2),
                mean_unused=round(statistics.mean(r["opt"]["empty"] for r in rows), 2),
                mean_longest_run=round(statistics.mean(r["opt"]["longest_run"] for r in rows), 2),
                total_unreach=sum(r["opt"]["unreach"] for r in rows),
                seconds=round(sum(r.get("seconds", 0) for r in rows), 1))


def compare(results, base, tol):
    """Print how `results` differ from a saved baseline; return a list of regressions (empty = not worse)."""
    bad = []
    old = {c["name"]: c for c in base.get("configs", [])}
    print("\n=== compared with baseline ===")
    for c in results:
        b = old.get(c["name"])
        if not b:
            print(f"{c['name']}: not in the baseline, skipped")
            continue
        key = lambda r: (r["rank"], r.get("seed", 1))
        brows = {key(r): r for r in b.get("rows", [])}
        print(f"{c['name']}:")
        print(f"  {'ship':32} {'score base':>11} {'score now':>10} {'diff':>8} | armor base/now | cut-off base/now | unused base/now | run base/now")
        for r in c.get("rows", []):
            o = brows.get(key(r))
            if not o:
                continue
            d = r["run_score"] - o["run_score"]
            print(f"  #{r['rank']:>3}{'' if r.get('seed', 1) == 1 else '/s' + str(r['seed']):4} {r['ship'][:23]:23} {o['run_score']:>11.1f} {r['run_score']:>10.1f} {d:>+8.1f} |"
                  f" {o['opt']['armor_sum']:>5.0f}/{r['opt']['armor_sum']:<5.0f}    | {o['opt']['unreach']:>7}/{r['opt']['unreach']:<8} |"
                  f" {o['opt'].get('empty', 0):>7}/{r['opt'].get('empty', 0):<7} | {o['opt'].get('longest_run', '-')}/{r['opt'].get('longest_run', '-')}")
        ranks = set(brows) & {key(r) for r in c.get("rows", [])}
        if not ranks:
            continue
        pick = lambda rows, f: [f(r) for r in sorted(rows, key=key) if key(r) in ranks]
        ms_b = statistics.mean(pick(b["rows"], lambda r: r["run_score"]))
        ms_n = statistics.mean(pick(c["rows"], lambda r: r["run_score"]))
        ar_b = statistics.mean(pick(b["rows"], lambda r: r["opt"]["armor_sum"]))
        ar_n = statistics.mean(pick(c["rows"], lambda r: r["opt"]["armor_sum"]))
        un_b = sum(pick(b["rows"], lambda r: r["opt"]["unreach"]))
        un_n = sum(pick(c["rows"], lambda r: r["opt"]["unreach"]))
        wins = sum(1 for n, o in zip(pick(c["rows"], lambda r: r["run_score"]), pick(b["rows"], lambda r: r["run_score"])) if n > o + 1e-6)
        loss = sum(1 for n, o in zip(pick(c["rows"], lambda r: r["run_score"]), pick(b["rows"], lambda r: r["run_score"])) if n < o - 1e-6)
        print(f"  mean score {ms_b:.1f} -> {ms_n:.1f} ({ms_n - ms_b:+.1f}); better on {wins}, worse on {loss} of {len(ranks)} runs")
        print(f"  mean armor {ar_b:.1f} -> {ar_n:.1f}; cut-off pairs {un_b} -> {un_n}; time {b.get('seconds', 0):.0f}s -> {c.get('seconds', 0):.0f}s")
        em_b = statistics.mean(pick(b["rows"], lambda r: r["opt"].get("empty", 0)))
        em_n = statistics.mean(pick(c["rows"], lambda r: r["opt"].get("empty", 0)))
        print(f"  mean unused open tiles {em_b:.2f} -> {em_n:.2f} ({em_n - em_b:+.2f})", end="")
        if all("longest_run" in r["opt"] for r in b["rows"] + c["rows"]):
            lr_b = statistics.mean(pick(b["rows"], lambda r: r["opt"]["longest_run"]))
            lr_n = statistics.mean(pick(c["rows"], lambda r: r["opt"]["longest_run"]))
            print(f"; mean longest empty run {lr_b:.2f} -> {lr_n:.2f}", end="")
        print()
        slack = tol * max(1.0, abs(ms_b))
        if ms_n < ms_b - slack:
            bad.append(f"{c['name']}: mean score dropped {ms_b:.1f} -> {ms_n:.1f}")
        if ar_n < ar_b * (1 - tol) - 1e-9:
            bad.append(f"{c['name']}: mean armor dropped {ar_b:.1f} -> {ar_n:.1f}")
        if un_n > un_b:
            bad.append(f"{c['name']}: more cut-off room pairs {un_b} -> {un_n}")
    print("\nRESULT: " + ("REGRESSION\n  " + "\n  ".join(bad) if bad else "not worse than the baseline"))
    return bad


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--ships", type=int, default=16)
    ap.add_argument("--seconds", type=float, default=40, help="search time per ship (one core)")
    ap.add_argument("--configs", default="original,top,top+similar,top+templates",
                    help="comma list of: original, top, top+similar (borrowed from similar hulls), top+templates")
    ap.add_argument("--set", action="append", default=[], help="extra setting override for every config, e.g. --set W_DISC=50")
    ap.add_argument("--into", default=None, help="add the results to this top_analysis.json as 'benchmark'")
    ap.add_argument("--restarts", type=int, default=0,
                    help="fixed search work per ship (restarts) instead of --seconds: repeatable, use for --save/--compare")
    ap.add_argument("--seed", default="1", help="search seed (default 1), or a comma list: every ship once per seed "
                                               "(less noise for --compare: one seed alone often moves a ship a lot)")
    ap.add_argument("--save", default=None, help="write the results (per ship) to this JSON file, e.g. as a baseline")
    ap.add_argument("--compare", default=None, help="baseline JSON from --save: report differences, exit 1 if worse")
    ap.add_argument("--rounds", type=int, default=1,
                    help="time mode: run like the page, in this many rounds of --seconds, each continuing from the best so far")
    ap.add_argument("--jobs", type=int, default=1, help="ships run at once (processes); results do not change")
    ap.add_argument("--only", default=None, help="comma list of ranks: run only these ships (of the --ships picked)")
    ap.add_argument("--armor", action="store_true", help="also print the armor report (engine vs player, 'top' config)")
    ap.add_argument("--armor-from", default=None, metavar="FILE", help="print the armor report of a --save file and stop")
    ap.add_argument("--tolerance", type=float, default=0.01, help="allowed drop for --compare (share, default 0.01 = 1%%)")
    a = ap.parse_args()
    global ROUNDS
    ROUNDS = max(1, a.rounds)
    seeds = [int(v) for v in str(a.seed).split(",") if v.strip()]
    a.seed = seeds[0] if len(seeds) == 1 else seeds
    data = json.load(open(os.path.join(ROOT, "data", "top_layouts.json"), encoding="utf-8"))
    an = json.load(open(os.path.join(ROOT, "data", "top_analysis.json"), encoding="utf-8"))
    ships_by_id = {s["id"]: s for s in json.load(open(os.path.join(ROOT, "data", "ships.json"), encoding="utf-8"))["ships"]}
    lays = [l for l in data["layouts"] if l["rank"] % 2 == 0 and l["ship_id"] in ships_by_id][: a.ships]
    if a.only:
        keep = {int(v) for v in a.only.split(",") if v.strip()}
        lays = [l for l in lays if l["rank"] in keep]
    probe = web_driver.build_module(dict(hull=["x" * 12] * 12, rooms=[], settings={"ARMOR_COUNT": 4}), SRC)
    styles = {"original": {}, "top": dict(probe.TOP_STYLE)}
    if a.armor_from:
        with open(a.armor_from, encoding="utf-8") as f:
            saved = json.load(f)
        for c in saved.get("configs", []):
            if c.get("style") == "top" and c.get("rows"):
                print(f"({c['name']}, {os.path.basename(a.armor_from)})")
                armor_report(c["rows"], data, an, ships_by_id, styles["top"])
        return
    extra = {k: float(v) for k, v in (x.split("=", 1) for x in a.set)}
    results = []
    for name in [c.strip() for c in a.configs.split(",") if c.strip()]:
        style, _, tpl = name.partition("+")
        print(f"{name}: {len(lays)} ships x " + (f"{a.restarts} restarts" if a.restarts else f"{a.seconds:.0f}s"), flush=True)
        rows = run_bench(lays, data, an, ships_by_id, a.seconds, dict(styles[style], **extra), tpl == "templates",
                         similar=tpl == "similar", restarts=a.restarts, seed=a.seed, jobs=a.jobs)
        if rows:
            sm = summary(rows)
            sm.update(name=name, style=style, templates=tpl in ("templates", "similar"))
            sm["rows"] = rows           # per run, with the engine's layout (--save keeps them; --into uses the top config's)
            results.append(sm)
            print(f"  -> armor {sm['optimizer']['armor_sum']:.0f} vs real {sm['real']['armor_sum']:.0f}, "
                  f"at least real on {sm['armor_at_least_real']}/{sm['ships']} | unreachable {sm['optimizer']['unreach']:.0f} "
                  f"vs real {sm['real']['unreach']:.0f} | priority armor {sm['optimizer']['armor_pri']:.2f} vs {sm['real']['armor_pri']:.2f}"
                  f" | wasted armor {sm['optimizer']['armor_float']:.0f} | lifts {sm['optimizer']['lifts']:.1f} | vents {sm['optimizer']['vents']:.0f} (useless {sm['optimizer']['vents_useless']:.0f})", flush=True)
    if a.armor:
        for c in results:
            if c["style"] == "top":
                print(f"({c['name']})")
                c["armor"] = armor_report(c["rows"], data, an, ships_by_id, styles["top"])
    if a.save and results:
        with open(a.save, "w", encoding="utf-8") as f:
            json.dump(dict(updated=time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), ships=a.ships, seconds=a.seconds,
                           restarts=a.restarts, rounds=a.rounds, seed=a.seed, src=SRC, configs=results), f, indent=1)
        print(f"saved {a.save}")
    if a.into and results:
        with open(a.into, encoding="utf-8") as f:
            doc = json.load(f)
        top = next((c for c in results if c["name"] == "top"), None)
        # Engine vs top 100: the top-style layouts against the players' (tools/analyze_top.py). It rebuilds the
        # model from the plain top style, so it is only made for a run with those settings; otherwise the old
        # comparison would sit beside a benchmark it no longer matches, so it is dropped.
        tweaked = a.set or any(os.environ.get(k) for k in ("BENCH_VENTS", "BENCH_DROP", "BENCH_BONUS"))
        evt = None
        if top and not tweaked:
            evt = A.engine_vs_top(top["rows"], data["layouts"], ships_by_id, an, SITE, styles["top"])
        if evt:
            evt.update(config="top", seconds=a.seconds, restarts=a.restarts, seed=a.seed)
        results = [{k: v for k, v in c.items() if k != "rows"} | {"ranks": sorted({r["rank"] for r in c["rows"]})} for c in results]
        doc["benchmark"] = dict(updated=time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), seconds=a.seconds, configs=results)
        # writes both files: Engine vs top 100 goes to top_engine.json beside it (the Top 100 page loads it per tab)
        had = os.path.exists(A.engine_path(a.into))
        had = A.save_engine_vs_top(a.into, evt, doc) or had
        if not evt and had:
            print("Engine vs top 100 left out (no plain top config in this run); the old comparison was removed")
        A.write_page_data(os.path.dirname(os.path.abspath(a.into)))     # the optimizer page's part (top_page.json)
    if a.compare:
        with open(a.compare, encoding="utf-8") as f:
            base = json.load(f)
        if base.get("restarts") != a.restarts or base.get("ships") != a.ships or base.get("seed", 1) != a.seed:
            print(f"warning: baseline used ships={base.get('ships')} restarts={base.get('restarts')}, "
                  f"this run ships={a.ships} restarts={a.restarts}: compare like with like")
        if compare(results, base, a.tolerance):
            sys.exit(1)


if __name__ == "__main__":
    main()
