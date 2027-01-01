#!/usr/bin/env python3
"""Loadouts and hull galleries for the Top 100 page (its Loadouts tab and the Hull guide's gallery).

Writes data/top_loadouts.json (js/analyzeloadouts.js loads it when the Loadouts or Hull guide tab is first opened):

  per_ship    every top ship's loadout: rooms and room tiles per room type, armor, lift columns, vents, its hull size
              class and rank bracket (and, when the ladder data has them, the average room level per type)
  brackets    the same, averaged over the ships of each rank bracket (1-10, 11-25, 26-50, 51-100)
  sizes       ... over each hull size class (the top hulls cut into three groups by usable tiles, same number of
              ships in each as far as ties allow), and sizes x brackets (rooms per ship only)
  trend       which rooms go up or down with rank: Spearman's rank correlation between a ship's rank and how many of a
              room type (or room design, armor, lifts ...) it runs, with a permutation test (the ranks shuffled PERMS
              times: how often chance gives a link at least as strong) and Benjamini-Hochberg q-values over all tests
              at once (with many tests some look strong by chance alone)
  hulls       per hull flown by 2+ top players: the placement consensus (tiles where more than half of the hull's
              players put the same room type, or armor / lift / vent) and how far each layout agrees with it

Room levels: the compact data/top_layouts.json keeps no room levels. Pass --raw (PixyShip's layouts.json from
tools/pixyship_fetch_layouts.py) to read them from the room names ("Laser Lv 10") or short names ("LAS:10"); without
--raw the levels of the previous file are kept when it was made from the same top-100 data.

    python3 tools/loadouts_top.py                          # from data/top_layouts.json
    python3 tools/loadouts_top.py --raw build/top/layouts.json

Run after tools/analyze_top.py (the GitHub Action does). Deterministic: fixed seed, sorted inputs.
"""
import argparse, json, math, os, random, re, statistics, sys, time, zlib
from collections import Counter, defaultdict

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)
import analyze_top as A  # noqa: E402

PERMS = 5000
BRACKETS = [(1, 10), (11, 25), (26, 50), (51, 100)]
# room-type groups, in the page's order (ids = js/categories.js ROOM_CATEGORIES)
GROUPS = [
    ("weapons", "Weapons", ["laser", "missile", "hangar", "combat", "boarding"]),
    ("defense", "Defense", ["shield", "shieldsupport", "antiair", "antimissile", "antitele", "cloak"]),
    ("power", "Power", ["reactor", "priority"]),
    ("crew", "Crew rooms", ["crew", "crewsupport"]),
    ("support", "Command and boosters", ["command", "booster", "utility"]),
    ("noncombat", "Other non-combat", ["noncombat"]),
    ("storage", "Storage (resource rooms)", ["resource"]),
]
CATS = [c for _, _, cs in GROUPS for c in cs]
STRUCT = [("armor", "Armor tiles"), ("lifts", "Lift columns"), ("vents", "Service vents"), ("rooms", "Rooms in all")]
MIN_DESIGN_SHIPS = 10             # room designs run by fewer ships are not tested (too few to say anything)
LEVEL_RE = re.compile(r"\bLv\.?\s*(\d+)\s*$", re.I)


def r3(v):
    return None if v is None else round(float(v), 3)


# ------------------------------------------------------------------ statistics
def avg_ranks(v):
    """Ranks 1..n of the values, ties get their average rank."""
    order = sorted(range(len(v)), key=lambda i: v[i])
    out = [0.0] * len(v)
    i = 0
    while i < len(order):
        j = i
        while j + 1 < len(order) and v[order[j + 1]] == v[order[i]]:
            j += 1
        for k in range(i, j + 1):
            out[order[k]] = (i + j) / 2 + 1
        i = j + 1
    return out


def pearson(a, b):
    n = len(a)
    ma, mb = sum(a) / n, sum(b) / n
    sab = sum((x - ma) * (y - mb) for x, y in zip(a, b))
    sa = math.sqrt(sum((x - ma) ** 2 for x in a))
    sb = math.sqrt(sum((y - mb) ** 2 for y in b))
    return sab / (sa * sb) if sa and sb else 0.0


def spearman(a, b):
    return pearson(avg_ranks(a), avg_ranks(b))


def perm_test(x, y, perms=PERMS, seed=1):
    """Spearman's rho of x and y and its two-sided permutation p-value ((hits + 1) / (perms + 1): never 0)."""
    rx, ry = avg_ranks(x), avg_ranks(y)
    rho = pearson(rx, ry)
    if not rho:
        return 0.0, 1.0
    rnd = random.Random(seed)
    pool = list(ry)
    hits = 0
    for _ in range(perms):
        rnd.shuffle(pool)
        hits += abs(pearson(rx, pool)) >= abs(rho) - 1e-12
    return rho, (hits + 1) / (perms + 1)


def bh(pvals):
    """Benjamini-Hochberg q-values (same order as pvals)."""
    n = len(pvals)
    order = sorted(range(n), key=lambda i: pvals[i])
    q = [1.0] * n
    best = 1.0
    for k in range(n - 1, -1, -1):
        i = order[k]
        best = min(best, pvals[i] * n / (k + 1))
        q[i] = min(1.0, best)
    return q


def verdict(rho, p, q):
    """Plain words for one test. rho > 0 = more of it among the better-ranked ships."""
    side = "more" if rho > 0 else "fewer"
    if q < 0.1:
        return "clear", f"better-ranked ships run {side}"
    if p < 0.05:
        return "maybe", f"better-ranked ships may run {side} (could be chance among this many tests)"
    return "none", "no clear link with rank"


# ------------------------------------------------------------------ loadouts
def bracket_of(rank):
    for i, (lo, hi) in enumerate(BRACKETS):
        if lo <= rank <= hi:
            return i
    return len(BRACKETS) - 1


def size_classes(tiles):
    """Three hull size classes from the ships' usable tiles: cut points at the thirds (ties kept together)."""
    v = sorted(tiles)
    if not v:
        return []
    cut1, cut2 = v[len(v) // 3], v[(2 * len(v)) // 3]
    bounds = [(v[0], cut1 - 1), (cut1, cut2 - 1), (cut2, v[-1])]
    bounds = [(lo, hi) for lo, hi in bounds if lo <= hi]
    names = ["Smaller", "Middle", "Larger"] if len(bounds) == 3 else ["Smaller", "Larger"][:len(bounds)]
    return [dict(label=n, lo=lo, hi=hi) for n, (lo, hi) in zip(names, bounds)]


def size_of(t, sizes):
    for i, s in enumerate(sizes):
        if s["lo"] <= t <= s["hi"]:
            return i
    return len(sizes) - 1


def room_level(r):
    """A raw PixyShip room's level: a level field, 'Name Lv 10', or short name 'LAS:10'; None when not there."""
    for k in ("level", "room_level"):
        v = r.get(k)
        if isinstance(v, (int, float)) or (isinstance(v, str) and v.isdigit()):
            return int(v)
    m = LEVEL_RE.search(str(r.get("name") or ""))
    if m:
        return int(m.group(1))
    m = re.search(r":(\d+)$", str(r.get("short_name") or ""))
    return int(m.group(1)) if m else None


def raw_levels(raw):
    """rank -> {category: [levels]} from a raw layouts.json (rooms without a level are left out)."""
    out = {}
    for l in raw.get("layouts", []):
        per = defaultdict(list)
        for r in l.get("rooms", []):
            if isinstance(r, list):
                continue
            c = A.cat_for(str(r.get("type")), A.base_name(r.get("name")))
            if c in ("armor", "lift", "corridor"):
                continue
            lv = room_level(r)
            if lv is not None:
                per[c].append(lv)
        if per:
            out[int(l["rank"])] = {c: v for c, v in per.items()}
    return out


def ship_loadout(s):
    cnt, tiles, names = Counter(), Counter(), Counter()
    for r in s.rooms:
        cnt[r["cat"]] += 1
        tiles[r["cat"]] += r["w"] * r["h"]
        names[(r["cat"], r["name"])] += 1
    return dict(cnt=cnt, tiles=tiles, names=names, armor=len(s.armor), lifts=len({x for x, _, _ in s.lifts}),
                vents=len(s.vents), rooms=len(s.rooms))


def summarise(rows, levels):
    """Averages over a group of ship rows: per category [rooms per ship, share of ships with one, room tiles per
    ship, average level or None], per group total rooms, and the structure counts."""
    n = len(rows)
    if not n:
        return dict(ships=0)
    cats = {}
    for c in CATS:
        k = [r["lo"]["cnt"].get(c, 0) for r in rows]
        lv = [x for r in rows for x in levels.get(r["rank"], {}).get(c, [])]
        if not any(k):
            continue
        cats[c] = [r3(sum(k) / n), r3(sum(1 for x in k if x) / n), r3(sum(r["lo"]["tiles"].get(c, 0) for r in rows) / n),
                   r3(statistics.mean(lv)) if lv else None]
    groups = {g: r3(sum(r["lo"]["cnt"].get(c, 0) for r in rows for c in cs) / n) for g, _, cs in GROUPS}
    return dict(ships=n, ranks=[min(r["rank"] for r in rows), max(r["rank"] for r in rows)], cats=cats, groups=groups,
                **{k: r3(sum(r["lo"][k] for r in rows) / n) for k, _ in STRUCT},
                hull_tiles=r3(sum(r["tiles"] for r in rows) / n))


def trend_tests(rows, levels, perms=PERMS):
    """Every test of 'does it go up or down with rank', with plain-words verdicts (BH over all of them)."""
    goodness = [-r["rank"] for r in rows]           # higher = better rank
    top = [r for r in rows if r["rank"] <= 10]
    low = [r for r in rows if r["rank"] > 50]
    tests = []

    seen = set()

    def add(kind, key, label, vals, cat=None):
        # (a value list tested already, e.g. a group of one room type, is not tested twice: it would count twice
        # in the many-tests check)
        if len(set(vals)) < 2 or tuple(vals) in seen:
            return
        seen.add(tuple(vals))
        byrank = {r["rank"]: v for r, v in zip(rows, vals)}
        mean = lambda g: r3(sum(byrank[r["rank"]] for r in g) / len(g)) if g else None
        rho, p = perm_test(goodness, vals, perms, seed=zlib.crc32((kind + ":" + key).encode()))
        tests.append(dict(kind=kind, key=key, label=label, cat=cat, rho=r3(rho), p=round(p, 4), top10=mean(top), low=mean(low),
                          all=r3(sum(vals) / len(vals)), ships_with=sum(1 for v in vals if v)))
    for c in CATS:
        add("cat", c, c, [r["lo"]["cnt"].get(c, 0) for r in rows], c)
    for g, label, cs in GROUPS:
        add("group", g, label, [sum(r["lo"]["cnt"].get(c, 0) for c in cs) for r in rows])
    for k, label in STRUCT:
        add("struct", k, label, [r["lo"][k] for r in rows])
    designs = Counter()
    for r in rows:
        for key in r["lo"]["names"]:
            designs[key] += 1
    for (c, name), k in sorted(designs.items(), key=lambda kv: (kv[0][0], kv[0][1])):
        if MIN_DESIGN_SHIPS <= k < len(rows) or (k == len(rows) and len({r["lo"]["names"][(c, name)] for r in rows}) > 1):
            add("design", c + ":" + name, name, [r["lo"]["names"].get((c, name), 0) for r in rows], c)
    if levels:
        for c in CATS:
            have = [(r, statistics.mean(levels[r["rank"]][c])) for r in rows if levels.get(r["rank"], {}).get(c)]
            if len(have) >= 20:
                sub = [-r["rank"] for r, _ in have]
                vals = [v for _, v in have]
                if len(set(vals)) >= 2:
                    rho, p = perm_test(sub, vals, perms, seed=zlib.crc32(("level:" + c).encode()))
                    tests.append(dict(kind="level", key="level:" + c, label=c, cat=c, rho=r3(rho), p=round(p, 4),
                                      top10=None, low=None, all=r3(statistics.mean(vals)), ships_with=len(have)))
    q = bh([t["p"] for t in tests])
    for t, qq in zip(tests, q):
        t["q"] = round(qq, 4)
        t["verdict"], t["words"] = verdict(t["rho"], t["p"], qq)
    tests.sort(key=lambda t: (t["p"], -abs(t["rho"])))
    return tests


# ------------------------------------------------------------------ hull galleries: placement consensus
WHATS = CATS + ["armor", "lift", "vent"]


def consensus(group):
    """Tiles where more than half of the hull's players put the same thing: flat [x, y, what index, players, ...],
    plus per layout (rank) the share of those tiles where it has that same thing."""
    per = defaultdict(Counter)
    have = []
    for s in group:
        mine = {}
        for r in s.rooms:
            for yy in range(r["y"], r["y"] + r["h"]):
                for xx in range(r["x"], r["x"] + r["w"]):
                    mine[(xx, yy)] = r["cat"]
        for what, tiles in (("armor", s.armor), ("lift", s.lift_cells), ("vent", s.vents)):
            for t in tiles:
                mine[tuple(t)] = what
        for t, w in mine.items():
            per[t][w] += 1
        have.append(mine)
    n = len(group)
    tiles = {}
    for t, c in per.items():
        w, k = min(c.items(), key=lambda kv: (-kv[1], WHATS.index(kv[0]) if kv[0] in WHATS else 99))
        if k * 2 > n and w in WHATS:
            tiles[t] = (w, k)
    flat = [v for (x, y), (w, k) in sorted(tiles.items(), key=lambda kv: (kv[0][1], kv[0][0])) for v in (x, y, WHATS.index(w), k)]
    match = {}
    for s, mine in zip(group, have):
        match[str(s.lay["rank"])] = r3(sum(1 for t, (w, _) in tiles.items() if mine.get(t) == w) / len(tiles)) if tiles else None
    used = len(per)
    kinds = Counter(w for w, _ in tiles.values())
    return dict(tiles=flat, majority=len(tiles), used=used, hull=len(group[0].inside), kinds=dict(kinds.most_common()), match=match)


def build(lays, ships_by_id, levels, perms=PERMS, log=print):
    ships = []
    for l in lays:
        h = ships_by_id.get(l["ship_id"])
        if h:
            ships.append(A.Ship(l, h["hull"]))
    ships.sort(key=lambda s: s.lay["rank"])
    rows = [dict(rank=s.lay["rank"], s=s, lo=ship_loadout(s), tiles=len(s.inside)) for s in ships]
    sizes = size_classes([r["tiles"] for r in rows])
    for r in rows:
        r["size"] = size_of(r["tiles"], sizes)
        r["bracket"] = bracket_of(r["rank"])
    brackets = [dict(label=f"{lo}-{hi}", lo=lo, hi=hi) for lo, hi in BRACKETS]
    for i, b in enumerate(brackets):
        b.update(summarise([r for r in rows if r["bracket"] == i], levels))
    for i, s in enumerate(sizes):
        s.update(summarise([r for r in rows if r["size"] == i], levels))
    grid = [[summarise([r for r in rows if r["size"] == i and r["bracket"] == j], {}) for j in range(len(BRACKETS))]
            for i in range(len(sizes))]
    grid = [[dict(ships=g["ships"], groups=g.get("groups"), cats={c: v[0] for c, v in (g.get("cats") or {}).items()}) for g in gr] for gr in grid]
    t0 = time.time()
    trend = trend_tests(rows, levels, perms)
    log(f"  {len(trend)} rank tests ({perms} shuffles each) in {time.time() - t0:.1f}s")
    per_ship = [[r["rank"], r["s"].lay.get("name"), r["s"].lay["ship_id"], r["tiles"], r["size"], r["bracket"],
                 [r["lo"]["cnt"].get(c, 0) for c in CATS], [r["lo"]["tiles"].get(c, 0) for c in CATS],
                 r["lo"]["armor"], r["lo"]["lifts"], r["lo"]["vents"],
                 [r3(statistics.mean(levels[r["rank"]][c])) if levels.get(r["rank"], {}).get(c) else None for c in CATS] if levels else None]
                for r in rows]
    by_hull = defaultdict(list)
    for s in ships:
        by_hull[s.lay["ship_id"]].append(s)
    hulls = {}
    for sid, g in sorted(by_hull.items()):
        if len(g) >= 2:
            hulls[str(sid)] = dict(players=len(g), ranks=[s.lay["rank"] for s in g], **consensus(g))
    return dict(ships=len(rows), perms=perms, cats=CATS, groups=[[g, label, cs] for g, label, cs in GROUPS],
                struct=[list(x) for x in STRUCT], whats=WHATS, levels_known=bool(levels),
                per_ship_fields=["rank", "player", "ship_id", "hull_tiles", "size", "bracket", "rooms", "room_tiles",
                                 "armor", "lifts", "vents", "levels"],
                per_ship=per_ship, brackets=brackets, sizes=sizes, grid=grid, trend=trend, hulls=hulls)


def write_json(path, doc):
    """Write doc; when only `updated` would change, keep the old file's time so the file stays the same."""
    try:
        with open(path, encoding="utf-8") as f:
            old = json.load(f)
        if {k: v for k, v in old.items() if k != "updated"} == json.loads(json.dumps(doc)):
            doc = dict(updated=old.get("updated"), **doc)
    except (OSError, ValueError):
        pass
    if not doc.get("updated"):
        doc = dict(updated=time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), **doc)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(doc, f, ensure_ascii=False, separators=(",", ":"))
    return os.path.getsize(path) // 1024


def saved_levels(path, data_updated):
    """The room levels of an earlier top_loadouts.json made from the same top-100 data, else {}."""
    try:
        with open(path, encoding="utf-8") as f:
            old = json.load(f)
    except (OSError, ValueError):
        return {}
    if old.get("data_updated") != data_updated or not old.get("raw_levels"):
        return {}
    return {int(k): v for k, v in old["raw_levels"].items()}


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--out-dir", default=os.path.join(ROOT, "data"))
    ap.add_argument("--ships", default=os.path.join(ROOT, "data", "ships.json"))
    ap.add_argument("--layouts", default=os.path.join(ROOT, "data", "top_layouts.json"))
    ap.add_argument("--raw", help="PixyShip layouts.json (tools/pixyship_fetch_layouts.py) to read room levels from")
    ap.add_argument("--perms", type=int, default=PERMS, help="shuffles per permutation test")
    a = ap.parse_args()
    t0 = time.time()
    with open(a.ships, encoding="utf-8") as f:
        ships_by_id = {s.get("id"): s for s in json.load(f)["ships"]}
    with open(a.layouts, encoding="utf-8") as f:
        lays_doc = json.load(f)
    out = os.path.join(a.out_dir, "top_loadouts.json")
    data_updated = lays_doc.get("updated")
    if a.raw:
        with open(a.raw, encoding="utf-8") as f:
            levels = raw_levels(json.load(f))
        print(f"Room levels from {a.raw}: {len(levels)} ships" + ("" if levels else " (the raw data has no room levels)"))
    else:
        levels = saved_levels(out, data_updated)
    doc = build(lays_doc["layouts"], ships_by_id, levels, a.perms)
    doc["data_updated"] = data_updated
    if levels:
        doc["raw_levels"] = {str(k): v for k, v in sorted(levels.items())}
    kb = write_json(out, doc)
    print(f"Wrote top_loadouts.json ({kb} KB) in {a.out_dir}, {time.time() - t0:.1f}s")


if __name__ == "__main__":
    main()
