#!/usr/bin/env python3
"""Analyse the top-100 ladder ships and teach the optimizer what they do.

    python3 tools/analyze_top.py --raw top_layouts/layouts.json      # after pixyship_fetch_layouts.py
    python3 tools/analyze_top.py                                     # re-analyse data/top_layouts.json
    python3 tools/analyze_top.py --guides                            # only the room and hull guides

Writes:
  data/top_layouts.json   compact copy of every top layout (room positions, sizes, types), used by the
                          website's Top 100 page and to seed searches on the same hull
  data/top_engine.json    Engine vs top 100 (engine_vs_top: tools/benchmark_top.py --into, or --engine-vs-top),
                          loaded by the Top 100 page only when its Optimizer check tab is opened
  data/top_ships.json     every top ship's per-layout measures, for the page's "Your ship" comparison
  data/top_rooms.json     room guide: per room category and design, how many ships run it, where it sits on the
                          hull (heatmap), neighbours, armor, hull edge, builds, examples (Room guide tab)
  data/top_hulls.json     hull guide: per hull flown, players, median measures, room mix, typical layout per tile
                          (Hull guide tab; both: --guides rewrites only these two from the saved data)
  data/top_analysis.json  statistics for the Top 100 page, plus what the optimizer learns:
    * patterns     which room types top ships put side by side / on the hull edge (TAG_ADJ, TAG_EDGE)
    * priors       the optimizer's --top50 numbers (edge use per kind, armor per room, lift spacing)
    * calibration  score weights fitted so that real top layouts score higher than scrambled copies of
                   themselves (checked on ships held out of the fit)
"""
import argparse, json, math, os, random, re, statistics, sys, time
from collections import Counter, defaultdict

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, os.path.join(ROOT, "python"))
import web_driver  # noqa: E402

# game room type -> page room category (same table as js/gamerooms.js)
TYPE_CAT = {
    "Reactor": "reactor", "Shield": "shield",
    "Laser": "laser", "Cannon": "combat", "Missile": "missile", "StationMissile": "missile",
    "Carrier": "hangar", "AntiCraft": "antiair",
    "Engine": "antimissile", "AntiTeleport": "antitele", "Trap": "antitele", "Teleport": "boarding",
    "Android": "crewsupport", "Medical": "crewsupport", "Reviver": "crewsupport", "Stealth": "cloak", "Radar": "cloak",
    "Command": "command", "Bridge": "command", "Booster": "booster",
    "Bedroom": "crew", "Training": "noncombat", "Council": "noncombat", "Research": "noncombat",
    "Gas": "resource", "Mineral": "resource", "Storage": "resource", "Supply": "resource", "Printer": "resource",
    "Recycling": "resource",
}
STRUCT = {"Armor": "armor", "Lift": "lift", "Corridor": "corridor", "Wall": "armor"}
CAT_KIND = {"reactor": "priority", "shield": "priority", "priority": "priority",
            "laser": "combat", "antiair": "combat", "missile": "combat", "hangar": "combat",
            "antimissile": "combat", "antitele": "combat", "boarding": "combat", "crewsupport": "combat",
            "cloak": "combat", "shieldsupport": "combat", "command": "noncombat", "booster": "combat",
            "utility": "combat", "combat": "combat", "crew": "noncombat", "noncombat": "noncombat",
            "resource": "resource"}
# command rooms (Command Center, Computer Room, Mainframe) are non-combat for the optimizer: in the game they draw no
# power and crew in them add nothing (no crew enhancement), like bedrooms; top ships give them no armor (median 0
# tiles) and leave about 80% of them where crew cannot walk, often on the bedroom deck
KIND_ORDER = ["priority", "combat", "noncombat", "resource"]
CATS = list(CAT_KIND)


def cat_for(rtype, name):
    if rtype in STRUCT:
        return STRUCT[rtype]
    if rtype == "Shield" and "generator" not in name.lower():
        return "shieldsupport"
    return TYPE_CAT.get(rtype, "combat")


def base_name(n):
    return re.sub(r"\s+Lv\s*\d+$", "", str(n or "")).strip()


def ring_of(x, y, w, h):
    return ([(xx, y - 1) for xx in range(x, x + w)] + [(xx, y + h) for xx in range(x, x + w)]
            + [(x - 1, yy) for yy in range(y, y + h)] + [(x + w, yy) for yy in range(y, y + h)])


def q3(v):
    if not v:
        return [0, 0, 0]
    v = sorted(v)
    pick = lambda q: v[min(len(v) - 1, max(0, int(round(q * (len(v) - 1)))))]
    return [pick(0.25), pick(0.5), pick(0.75)]


# ------------------------------------------------------------------ loading
def compact(data, ships_by_id):
    """Raw PixyShip layouts (or an existing compact file) -> compact layouts with hull rows attached."""
    out = []
    for l in data["layouts"]:
        rooms = []
        for r in l["rooms"]:
            if isinstance(r, list):
                rooms.append(r)
                continue
            rooms.append([int(r["column"]), int(r["row"]), int(r["width"]), int(r["height"]), str(r["type"]),
                          str(r.get("short_name") or "").split(":")[0], base_name(r.get("name"))])
        rec = {k: l.get(k) for k in ("rank", "name", "trophies", "alliance", "ship_id", "ship_name", "ship_level")}
        rec["rooms"] = rooms
        out.append(rec)
    return out


def segments(cells):
    """Lift tiles -> vertical lift segments (x, y_top, y_bottom)."""
    by_x = defaultdict(list)
    for x, y in cells:
        by_x[x].append(y)
    segs = []
    for x, ys in sorted(by_x.items()):
        ys.sort()
        start = prev = ys[0]
        for y in ys[1:] + [None]:
            if y is not None and y == prev + 1:
                prev = y
                continue
            segs.append((x, start, prev))
            if y is not None:
                start = prev = y
    return segs


class Ship:
    """One top layout in the optimizer's terms."""

    def __init__(self, lay, hull):
        self.lay, self.hull = lay, hull
        self.rooms, self.armor, self.lift_cells, self.vents = [], [], [], []
        for x, y, w, h, typ, short, name in lay["rooms"]:
            c = cat_for(typ, name)
            if c == "armor":
                self.armor.append((x, y))
            elif c == "lift":
                self.lift_cells.append((x, y))
            elif c == "corridor":                        # PixyShip type "Corridor" = Service Vent
                self.vents.append((x, y))
            else:
                self.rooms.append(dict(x=x, y=y, w=w, h=h, cat=c, kind=CAT_KIND[c], type=typ, short=short, name=name))
        self.lifts = segments(self.lift_cells)
        self.inside = {(x, y) for y, row in enumerate(hull) for x, c in enumerate(row) if c != "."}

    def occupancy(self):
        occ = {}
        for i, r in enumerate(self.rooms):
            for yy in range(r["y"], r["y"] + r["h"]):
                for xx in range(r["x"], r["x"] + r["w"]):
                    occ[(xx, yy)] = i
        return occ


# ------------------------------------------------------------------ similar hulls
def hull_tiles(rows):
    return {(x, y) for y, r in enumerate(rows) for x, c in enumerate(r) if c != "."}


def best_alignment(target_rows, other_rows):
    """(overlap, dx, dy): how well `other` lines up with `target` (intersection over union of the hull
    tiles, 0..1) at its best shift. Tries lining up corners and centres, each nudged by up to 2 tiles."""
    A, B = hull_tiles(target_rows), hull_tiles(other_rows)
    if not A or not B:
        return 0.0, 0, 0
    ax0, ax1 = min(x for x, _ in A), max(x for x, _ in A)
    ay0, ay1 = min(y for _, y in A), max(y for _, y in A)
    bx0, bx1 = min(x for x, _ in B), max(x for x, _ in B)
    by0, by1 = min(y for _, y in B), max(y for _, y in B)
    bases = {(ax0 - bx0, ay0 - by0), (ax1 - bx1, ay1 - by1), (ax0 - bx0, ay1 - by1), (ax1 - bx1, ay0 - by0),
             (round((ax0 + ax1 - bx0 - bx1) / 2), round((ay0 + ay1 - by0 - by1) / 2))}
    best = (0.0, 0, 0)
    tried = set()
    for bdx, bdy in bases:
        for jx in range(-2, 3):
            for jy in range(-2, 3):
                dx, dy = bdx + jx, bdy + jy
                if (dx, dy) in tried:
                    continue
                tried.add((dx, dy))
                inter = sum(1 for x, y in B if (x + dx, y + dy) in A)
                iou = inter / (len(A) + len(B) - inter)
                if iou > best[0]:
                    best = (iou, dx, dy)
    return best


def similar_templates(target_rows, lays, ships_by_id, exclude_ship_ids=(), max_n=6, min_overlap=0.7):
    """Top layouts from OTHER hulls whose shape is close to the target hull, shifted onto it. Used when no
    top-100 player flies the target hull. Returns [(overlap, ship_name, template)]."""
    by_hull = defaultdict(list)
    for l in lays:
        if l["ship_id"] in ships_by_id and l["ship_id"] not in exclude_ship_ids:
            by_hull[l["ship_id"]].append(l)
    scored = []
    for sid, ls in by_hull.items():
        ov, dx, dy = best_alignment(target_rows, ships_by_id[sid]["hull"])
        if ov >= min_overlap:
            scored.append((ov, sid, dx, dy))
    out = []
    for ov, sid, dx, dy in sorted(scored, reverse=True):
        for l in sorted(by_hull[sid], key=lambda l: l["rank"]):
            sh = Ship(l, ships_by_id[sid]["hull"])
            out.append((ov, l["ship_name"], {
                "rooms": [[r["x"] + dx, r["y"] + dy, r["w"], r["h"], r["cat"]] for r in sh.rooms],
                "lifts": [[x + dx, y0 + dy, y1 + dy] for x, y0, y1 in sh.lifts],
                "vents": [[x + dx, y + dy] for x, y in sh.vents]}))
            if len(out) >= max_n:
                return out
    return out


# ------------------------------------------------------------------ statistics
def analyse(ships):
    hulls = defaultdict(lambda: {"count": 0, "best_rank": 999, "ranks": []})
    per = defaultdict(list)
    names = defaultdict(Counter)
    ships_with = defaultdict(Counter)
    edge = defaultdict(lambda: [0, 0])                 # cat -> [edge tiles, outline tiles]
    adj = Counter()                                    # (cat_a, cat_b) sorted -> touching pairs
    armor_touch = defaultdict(list)
    aa_center = []
    for s in ships:
        L = s.lay
        h = hulls[(L["ship_id"], L["ship_name"])]
        h["count"] += 1
        h["best_rank"] = min(h["best_rank"], L["rank"])
        h["ranks"].append(L["rank"])
        per["armor"].append(len(s.armor))
        per["lift_columns"].append(len({x for x, _, _ in s.lifts}))
        per["vents"].append(len(s.vents))
        per["rooms"].append(len(s.rooms))
        cnt = Counter(r["cat"] for r in s.rooms)
        for c in CATS:
            per["cat:" + c].append(cnt.get(c, 0))
        for r in s.rooms:
            names[r["cat"]][r["name"]] += 1
        for c, n in Counter((r["cat"], r["name"]) for r in s.rooms).items():
            ships_with[c[0]][c[1]] += 1
        occ = s.occupancy()
        armor = set(s.armor)
        for i, r in enumerate(s.rooms):
            ring = ring_of(r["x"], r["y"], r["w"], r["h"])
            edge[r["cat"]][0] += sum(1 for t in ring if t not in s.inside)
            edge[r["cat"]][1] += len(ring)
            if r["kind"] in ("priority", "combat"):
                armor_touch[r["cat"]].append(sum(1 for t in ring if t in armor))
            for o in {occ[t] for t in ring if t in occ and occ[t] > i}:
                a, b = sorted((r["cat"], s.rooms[o]["cat"]))
                adj[(a, b)] += 1
        aa = [r for r in s.rooms if r["cat"] == "antiair"]
        others = [r for r in s.rooms if r["kind"] in ("priority", "combat") and r["cat"] != "antiair"]
        if aa and others:
            cx = sum(r["x"] + r["w"] / 2 for r in others) / len(others)
            cy = sum(r["y"] + r["h"] / 2 for r in others) / len(others)
            aa_center.append(sum(abs(r["x"] + r["w"] / 2 - cx) + abs(r["y"] + r["h"] / 2 - cy) for r in aa) / len(aa))

    # learned patterns ------------------------------------------------------
    overall = sum(e for e, _ in edge.values()) / max(1, sum(p for _, p in edge.values()))
    tag_edge, edge_share = {}, {}
    for c, (e, p) in edge.items():
        edge_share[c] = e / p if p else 0
        if p >= 60:                                    # enough outline to trust
            tag_edge[c] = round(max(-2.0, min(2.0, math.log2(max(edge_share[c], 0.01) / overall))), 3)
    total = sum(adj.values())
    ends = Counter()
    for (a, b), n in adj.items():
        ends[a] += n
        ends[b] += n
    tag_adj, adj_table = {}, []
    for a in CATS:
        for b in CATS:
            if b < a:
                continue
            o = adj.get((a, b), 0)
            pa, pb = ends[a] / (2 * total) if total else 0, ends[b] / (2 * total) if total else 0
            e = total * pa * pb * (1 if a == b else 2)
            if e < 0.5 and o == 0:
                continue
            lo = math.log2((o + 1) / (e + 1))
            adj_table.append({"a": a, "b": b, "observed": o, "expected": round(e, 1), "log2": round(lo, 3)})
            if o + e >= 8:                              # ignore pairs too rare to say anything about
                tag_adj[a + "|" + b] = round(max(-1.5, min(1.5, lo)), 3)

    popular = {}
    for c, cnt in names.items():
        popular[c] = [[n, round(k / len(ships), 2), round(ships_with[c][n] / len(ships), 2)] for n, k in cnt.most_common(8)]
    return {
        "ships": len(ships),
        "hulls": sorted(({"ship_id": k[0], "ship_name": k[1], "count": v["count"], "best_rank": v["best_rank"],
                          "median_rank": statistics.median(v["ranks"])} for k, v in hulls.items()),
                        key=lambda h: (-h["count"], h["best_rank"])),
        "per_ship": {k: q3(v) for k, v in per.items()},
        "popular_rooms": popular,
        "edge_share": {c: round(v, 3) for c, v in edge_share.items()},
        "edge_overall": round(overall, 3),
        "armor_touch": {c: q3(v) for c, v in armor_touch.items()},
        "aa_center": q3(aa_center) if aa_center else None,
        "adjacency": adj_table,
        "patterns": {"adj": tag_adj, "edge": tag_edge},
    }


# ------------------------------------------------------------------ builds (offense / defense)
OFFENSE = [("laser", "Laser"), ("missile", "Missile"), ("hangar", "Hangar"), ("combat", "Cannon"), ("boarding", "Boarding")]
DEFENSE = [("antiair", "anti-air"), ("antimissile", "engines"), ("antitele", "anti-teleport"), ("cloak", "cloak/radar"),
           ("shieldsupport", "shield support"), ("crewsupport", "crew support"), ("armor", "armor")]


def ship_profile(s):
    """Room counts per offense / defense type for one top ship (cannons = the 'Other combat' category:
    EMP, Ion, Gamma beam ...; armor = armor tiles)."""
    cnt = Counter(r["cat"] for r in s.rooms)
    off = {k: cnt.get(k, 0) for k, _ in OFFENSE}
    dfn = {k: cnt.get(k, 0) for k, _ in DEFENSE if k != "armor"}
    dfn["armor"] = len(s.armor)
    return off, dfn


def build_label(off, dfn, spread):
    """'Laser build · light missiles · heavy anti-air · no cloak/radar' from room counts. spread = per defense
    type (q1, q3) over the top 100: >= q3 (and above the median) is heavy, <= q1 light, 0 = none."""
    total = sum(off.values())
    names = dict(OFFENSE)
    if not total:
        main, parts = "No-weapon", []
    else:
        order = sorted(off, key=lambda k: -off[k])
        top, second = order[0], order[1]
        if off[second] / total >= 0.25:
            main = f"{names[top]}/{names[second]} hybrid"
            rest = order[2:]
        else:
            main = f"{names[top]} build"
            rest = order[1:]
        parts = []
        for k in rest:
            if off[k]:
                share = off[k] / total
                parts.append(("some " if share >= 0.15 else "light ") + names[k].lower() + ("s" if names[k] not in ("Boarding",) else ""))
    dparts = []
    for k, label in DEFENSE:
        q1, med, q3 = spread[k]
        v = dfn[k]
        if v == 0 and q3 > 0:
            if k in ("antiair", "antimissile", "antitele"):
                dparts.append("no " + label)
        elif v >= q3 and v > med:
            dparts.append("heavy " + label)
        elif v <= q1 and v < med:
            dparts.append("light " + label)
    return main, parts, dparts


def builds(ships):
    """Offense / defense build of every top ship, plus what the builds have in common."""
    fam = room_designs()
    profiles = [(s, *ship_profile(s)) for s in ships]
    spread = {}
    for k, _ in DEFENSE:
        q = q3([d[k] for _, _, d in profiles])
        spread[k] = (q[0], q[1], q[2])
    per_ship, groups, members = [], defaultdict(list), defaultdict(list)
    for s, off, dfn in profiles:
        main, parts, dparts = build_label(off, dfn, spread)
        L = s.lay
        per_ship.append(dict(rank=L["rank"], name=L["name"], ship=L["ship_name"], trophies=L.get("trophies"),
                             build=main, label=" · ".join([main] + parts + dparts), offense=off, defense=dfn,
                             power={k: v for k, v in ship_power(s, fam).items() if k != "by_cat"} if fam else None))
        groups[main].append((L, off, dfn))
        members[main].append(s)
    summary = []
    for main, items in groups.items():
        ranks = [L["rank"] for L, _, _ in items]
        summary.append(dict(
            build=main, ships=len(items), best_rank=min(ranks), median_rank=statistics.median(ranks),
            trophies=round(statistics.mean(L.get("trophies") or 0 for L, _, _ in items)),
            offense={k: round(statistics.mean(o[k] for _, o, _ in items), 1) for k, _ in OFFENSE},
            defense={k: round(statistics.mean(d[k] for _, _, d in items), 1) for k, _ in DEFENSE},
            power=power_summary(members[main], fam) if fam else None))
    summary.sort(key=lambda b: (-b["ships"], b["best_rank"]))
    return dict(ships=per_ship, summary=summary,
                spread={k: list(v) for k, v in spread.items()},
                offense_types=[list(t) for t in OFFENSE], defense_types=[list(t) for t in DEFENSE])


# ------------------------------------------------------------------ room recommendations and deeper stats
def weapon_pair(off):
    """(primary, secondary) weapon keys of a ship, same rule as build_label: secondary = at least 25% of weapons."""
    total = sum(off.values())
    if not total:
        return None, None
    order = sorted(off, key=lambda k: -off[k])
    return order[0], (order[1] if off[order[1]] / total >= 0.25 else None)


def room_profile(group, fam=None):
    """What a group of top ships builds, per 100 usable hull tiles, so it scales to any hull size.
    cats: category -> [rooms per 100 tiles, room tiles per 100 tiles, ships with it (share)]
    families: category -> [[room name, w, h, rooms per ship, share of ships with it]] (most used first)"""
    designs = fam
    n = len(group)
    tiles = [len(s.inside) or 1 for s in group]
    cats, fam, has = defaultdict(lambda: [0.0, 0.0]), defaultdict(Counter), defaultdict(Counter)
    sizes = {}
    for s, t in zip(group, tiles):
        seen = set()
        for r in s.rooms:
            cats[r["cat"]][0] += 100 / t
            cats[r["cat"]][1] += 100 * r["w"] * r["h"] / t
            fam[r["cat"]][r["name"]] += 1
            sizes.setdefault(r["name"], (r["w"], r["h"]))
            seen.add((r["cat"], r["name"]))
        for c, nm in seen:
            has[c][nm] += 1
    with_cat = Counter(c for s in group for c in {r["cat"] for r in s.rooms})
    return dict(
        ships=n,
        ranks=sorted(s.lay["rank"] for s in group),
        hull_tiles=round(statistics.mean(tiles), 1),
        armor=round(100 * statistics.mean(len(s.armor) / t for s, t in zip(group, tiles)), 2),
        lifts=round(statistics.mean(len({x for x, _, _ in s.lifts}) for s in group), 2),
        vents=round(statistics.mean(len(s.vents) for s in group), 2),
        cats={c: [round(v[0] / n, 3), round(v[1] / n, 2), round(with_cat[c] / n, 2)] for c, v in cats.items()},
        families={c: [[nm, *sizes[nm], round(k / n, 2), round(has[c][nm] / n, 2)] for nm, k in cnt.most_common(10)]
                  for c, cnt in fam.items()},
        power=power_summary(group, designs) if designs else None,
    )


def room_designs(path=os.path.join(ROOT, "data", "rooms.json")):
    """room family name (no 'Lv N') -> [(level, minShip, power, powerGen)] from data/rooms.json."""
    try:
        with open(path, encoding="utf-8") as f:
            rooms = json.load(f)["rooms"]
    except (OSError, ValueError, KeyError):
        return {}
    fam = defaultdict(list)
    for r in rooms:
        fam[base_name(r["name"])].append((r["levels"][1], r.get("minShip"), r.get("power", 0), r.get("powerGen", 0)))
    return fam


def ship_power(s, fam):
    """Power of one top ship, every room at the best level the ship's level allows (room levels are not in
    the ladder data): make = what its reactors generate, use = what all its systems draw at full power,
    by_cat = the draw per room category. Cached on the ship."""
    if getattr(s, "power", None) is not None:
        return s.power
    lvl = s.lay.get("ship_level")
    use = make = 0
    by_cat = Counter()
    for r in s.rooms:
        ds = [d for d in fam.get(r["name"], []) if lvl is None or d[1] is None or d[1] <= lvl]
        if not ds:
            continue
        d = max(ds, key=lambda d: (d[0], d[2] or 0, d[3] or 0))   # best level (minShip may be None)
        use += d[2] or 0
        make += d[3] or 0
        if d[2]:
            by_cat[r["cat"]] += d[2]
    s.power = dict(make=make, use=use, ratio=round(make / use, 3) if use and make else None, by_cat=dict(by_cat))
    return s.power


def power_ratio(s, fam):
    """Power the reactors make / power all systems can draw (top players do not power every room at once)."""
    return ship_power(s, fam)["ratio"]


def power_summary(group, fam):
    """Average power made and needed by a group of top ships, the ratio (quartiles) and where the power goes."""
    ps = [ship_power(s, fam) for s in group]
    ps = [p for p in ps if p["use"] and p["make"]]
    if not ps:
        return None
    use = sum(p["use"] for p in ps)
    by_cat = Counter()
    for p in ps:
        by_cat.update(p["by_cat"])
    return dict(ships=len(ps), make=round(statistics.mean(p["make"] for p in ps), 1),
                use=round(statistics.mean(p["use"] for p in ps), 1),
                ratio=[round(v, 3) for v in q3([p["ratio"] for p in ps])],
                draw={c: round(v / use, 3) for c, v in by_cat.most_common()})


def recommendations(ships):
    """Room profiles for the website's room recommender: every top ship, each build (primary weapon +
    optional secondary weapon), and each primary weapon on its own."""
    by_pair, by_primary = defaultdict(list), defaultdict(list)
    for s in ships:
        p, q = weapon_pair(ship_profile(s)[0])
        if p is None:
            continue
        by_pair[p + ("+" + q if q else "")].append(s)
        by_primary[p].append(s)
    fam = room_designs()
    ratios = [v for v in (power_ratio(s, fam) for s in ships) if v]
    return dict(
        weapons=[list(t) for t in OFFENSE],
        all=room_profile(ships, fam),
        builds={k: room_profile(v, fam) for k, v in sorted(by_pair.items(), key=lambda kv: -len(kv[1]))},
        primary={k: room_profile(v, fam) for k, v in by_primary.items()},
        power_ratio=[round(v, 3) for v in q3(ratios)] if ratios else None,
        # lowest / highest share of their rooms' full power that a top ship's reactors make: every top ship draws
        # more than its reactors make (the game shares reactor power between the systems), so the optimizer page
        # only warns about power below the lowest top ship
        power_range=[round(min(ratios), 3), round(max(ratios), 3)] if ratios else None,
    )


def insights(ships):
    """Deeper top-100 statistics for the analysis page."""
    ships = sorted(ships, key=lambda s: s.lay["rank"])
    out = {}
    # what separates the top 10 from ranks 11-100 (rooms per ship, armor, lifts, vents, fill rate)
    def summary(group):
        if not group:
            return None
        cnt = [Counter(r["cat"] for r in s.rooms) for s in group]
        fill = [(sum(r["w"] * r["h"] for r in s.rooms) + len(s.armor) + len(s.lift_cells) + len(s.vents)) / max(1, len(s.inside))
                for s in group]
        return dict(ships=len(group),
                    cats={c: round(statistics.mean(k.get(c, 0) for k in cnt), 2) for c in CATS},
                    armor=round(statistics.mean(len(s.armor) for s in group), 1),
                    rooms=round(statistics.mean(len(s.rooms) for s in group), 1),
                    lifts=round(statistics.mean(len({x for x, _, _ in s.lifts}) for s in group), 2),
                    vents=round(statistics.mean(len(s.vents) for s in group), 1),
                    hull_tiles=round(statistics.mean(len(s.inside) for s in group), 1),
                    fill=round(statistics.mean(fill), 3),
                    trophies=round(statistics.mean(s.lay.get("trophies") or 0 for s in group)))
    # rank bands by ladder rank (not list position: a ship whose hull is unknown is missing from `ships`)
    band = lambda a, b: [s for s in ships if a < s.lay["rank"] <= b]
    out["tiers"] = [dict(label=lab, **summary(band(a, b))) for lab, a, b in
                    (("Top 10", 0, 10), ("Ranks 11-25", 10, 25), ("Ranks 26-50", 25, 50), ("Ranks 51-100", 50, 100))
                    if band(a, b)]
    # trophies against a few build measures (rank correlation, -1..1)
    def spearman(xs, ys):
        def rk(v):
            order = sorted(range(len(v)), key=lambda i: v[i])
            r = [0.0] * len(v)
            i = 0
            while i < len(order):
                j = i
                while j + 1 < len(order) and v[order[j + 1]] == v[order[i]]:
                    j += 1
                for k in range(i, j + 1):
                    r[order[k]] = (i + j) / 2
                i = j + 1
            return r
        a, b = rk(xs), rk(ys)
        ma, mb = statistics.mean(a), statistics.mean(b)
        num = sum((x - ma) * (y - mb) for x, y in zip(a, b))
        den = math.sqrt(sum((x - ma) ** 2 for x in a) * sum((y - mb) ** 2 for y in b))
        return round(num / den, 3) if den else 0.0
    troph = [s.lay.get("trophies") or 0 for s in ships]
    measures = {
        "armor": [len(s.armor) for s in ships],
        "rooms": [len(s.rooms) for s in ships],
        "weapons": [sum(ship_profile(s)[0].values()) for s in ships],
        "lifts": [len({x for x, _, _ in s.lifts}) for s in ships],
        "vents": [len(s.vents) for s in ships],
        "hull_tiles": [len(s.inside) for s in ships],
    }
    for c in CATS:
        v = [sum(1 for r in s.rooms if r["cat"] == c) for s in ships]
        if sum(v) >= 10:
            measures["cat:" + c] = v
    out["trophy_corr"] = {k: spearman(v, troph) for k, v in measures.items()}
    # how builds do: share of each primary weapon in each rank band
    bands = (("Top 10", 0, 10), ("11-25", 10, 25), ("26-50", 25, 50), ("51-100", 50, 100))
    mix = []
    for lab, a, b in bands:
        grp = band(a, b)
        if not grp:
            continue
        prim = Counter(weapon_pair(ship_profile(s)[0])[0] or "none" for s in grp)
        mix.append(dict(label=lab, ships=len(grp), primary=dict(prim)))
    out["weapon_mix"] = mix
    # rooms the top 10 run clearly more often than the rest (share of ships with the room)
    top, rest = band(0, 10), [s for s in ships if s.lay["rank"] > 10]
    def share(group):
        c = Counter()
        for s in group:
            for nm in {(r["cat"], r["name"]) for r in s.rooms}:
                c[nm] += 1
        return {k: v / max(1, len(group)) for k, v in c.items()}
    st, sr = share(top), share(rest)
    diff = sorted(((k, st.get(k, 0), sr.get(k, 0)) for k in set(st) | set(sr)), key=lambda t: -(t[1] - t[2]))
    out["top10_rooms"] = [[c, n, round(a, 2), round(b, 2)] for (c, n), a, b in diff[:12] if a - b >= 0.15]
    out["top10_rare"] = [[c, n, round(a, 2), round(b, 2)] for (c, n), a, b in diff[::-1][:8] if b - a >= 0.15]
    return out


# ------------------------------------------------------------------ anti-teleport gates
def gate_kind(name):
    """'interdictor' / 'security' / 'repulsor' for the anti-teleport rooms the patterns are about, else None.
    The same rule is in python/web_driver.py (gate_kind)."""
    n = str(name or "").lower()
    if "interdictor" in n:
        return "interdictor"
    if "security gate" in n:
        return "security"
    if "repulsor" in n:
        return "repulsor"
    return None


GATE_LABELS = {"interdictor": "Teleport Interdictor Gate", "security": "Security Gate", "repulsor": "Teleport Repulsor"}


def gate_analysis(ships):
    """Where top ships put their anti-teleport gates: what touches them (armor, hull edge, lifts, reactors,
    other gates), what sits left and right (crew walk through rooms sideways), how the two Interdictor
    Gates are placed, compared with every other combat room. Also the gate patterns the optimizer learns
    (patterns.gates: log2 of how much more often top ships do it than other combat rooms)."""
    recs, by_ship = [], defaultdict(list)
    for s in ships:
        occ = s.occupancy()
        armor, lifts, vents = set(s.armor), set(s.lift_cells), set(s.vents)

        def what(t):
            if t not in s.inside:
                return "edge"
            if t in armor:
                return "armor"
            if t in lifts:
                return "lift"
            if t in vents:
                return "vent"
            if t in occ:
                o = s.rooms[occ[t]]
                return gate_kind(o["name"]) or o["cat"]
            return "empty"
        H = [y for _, y in s.inside]
        y0, y1 = min(H), max(H)
        for i, r in enumerate(s.rooms):
            if r["kind"] not in ("priority", "combat"):
                continue
            x, y, w, h = r["x"], r["y"], r["w"], r["h"]
            L = [(x - 1, yy) for yy in range(y, y + h)]
            R = [(x + w, yy) for yy in range(y, y + h)]
            ring = ring_of(x, y, w, h)
            kinds = Counter(what(t) for t in ring)
            nb = {occ[t] for t in ring if t in occ and occ[t] != i}
            side = lambda ts: Counter(what(t) for t in ts)
            sl, sr = side(L), side(R)
            lift_side = sl if sl["lift"] else sr if sr["lift"] else None
            other = (sr if lift_side is sl else sl) if lift_side is not None else None
            rec = dict(rank=s.lay["rank"], kind=gate_kind(r["name"]), name=r["name"], cat=r["cat"], x=x, y=y, w=w, h=h,
                       armor=kinds["armor"] / len(ring),
                       sealed=all(what(t) in ("armor", "edge") for t in ring),
                       isolated=not nb,
                       edge=kinds["edge"] > 0, lift=bool(lift_side), any_lift=kinds["lift"] > 0,
                       reactor=any(s.rooms[o]["cat"] == "reactor" for o in nb),
                       lift_reactor=bool(other and other["reactor"]),
                       other_of_lift=(max(other, key=other.get) if other else None),
                       touches={k for k in (gate_kind(s.rooms[o]["name"]) for o in nb) if k},
                       same=any(s.rooms[o]["name"] == r["name"] for o in nb),
                       lr=" | ".join(sorted("/".join(sorted(c)) for c in (sl, sr))),
                       nb=Counter(s.rooms[o]["cat"] for o in nb),
                       ypos=(y - y0) / max(1, y1 - y0 + 1 - h))
            recs.append(rec)
            if rec["kind"]:
                by_ship[s.lay["rank"]].append(rec)
    base = [r for r in recs if not r["kind"]]
    share = lambda rs, f: (sum(1 for r in rs if f(r)) / len(rs)) if rs else 0.0

    def stats(rs):
        n = len(rs)
        nb = Counter()
        for r in rs:
            nb.update(set(r["nb"]))
        return dict(rooms=n, ships=len({r["rank"] for r in rs}),
                    armor=round(statistics.mean(r["armor"] for r in rs), 3) if rs else 0,
                    sealed=round(share(rs, lambda r: r["sealed"]), 3), isolated=round(share(rs, lambda r: r["isolated"]), 3),
                    edge=round(share(rs, lambda r: r["edge"]), 3), lift=round(share(rs, lambda r: r["lift"]), 3),
                    reactor=round(share(rs, lambda r: r["reactor"]), 3),
                    lift_reactor=round(share(rs, lambda r: r["lift_reactor"]), 3),
                    interdictor=round(share(rs, lambda r: "interdictor" in r["touches"]), 3),
                    security=round(share(rs, lambda r: "security" in r["touches"]), 3),
                    same=round(share(rs, lambda r: r["same"]), 3),
                    neighbours=[[c, round(k / n, 3)] for c, k in nb.most_common(8)] if n else [])
    out = dict(types={}, baseline=stats(base))
    for k in GATE_LABELS:
        rs = [r for r in recs if r["kind"] == k]
        if not rs:
            continue
        st = stats(rs)
        st["label"] = GATE_LABELS[k]
        st["per_ship"] = Counter(len([r for r in v if r["kind"] == k]) for v in by_ship.values() if any(r["kind"] == k for r in v)).most_common(4)
        st["left_right"] = [[m, round(c / len(rs), 3)] for m, c in Counter(r["lr"] for r in rs).most_common(6)]
        lifted = [r for r in rs if r["lift"]]
        st["lift_other_side"] = [[m, round(c / len(lifted), 3)] for m, c in Counter(r["other_of_lift"] for r in lifted).most_common(5)] if lifted else []
        out["types"][k] = st
    # how ships with two Interdictor Gates place them
    pair = Counter()
    for v in by_ship.values():
        t = sorted((r for r in v if r["kind"] == "interdictor"), key=lambda r: (r["y"], r["x"]))
        if len(t) != 2:
            continue
        a, b = t
        if a["y"] == b["y"] and abs(a["x"] - b["x"]) == a["w"]:
            pair["side by side (one 2x2 block)"] += 1
        elif a["x"] == b["x"] and abs(a["y"] - b["y"]) == a["h"]:
            pair["stacked"] += 1
        elif a["y"] == b["y"]:
            pair["same deck, apart"] += 1
        else:
            pair["different decks"] += 1
    out["interdictor_pairs"] = pair.most_common()
    # builds with boarding carry more gates
    boarding = {s.lay["rank"] for s in ships if ship_profile(s)[0].get("boarding", 0) >= 2}
    def per(group, k):
        return round(sum(1 for v in by_ship.items() if v[0] in group for r in v[1] if r["kind"] == k) / max(1, len(group)), 2)
    allr = {s.lay["rank"] for s in ships}
    out["boarding"] = {"ships": len(boarding), **{k: per(boarding, k) for k in GATE_LABELS}}
    out["other"] = {"ships": len(allr - boarding), **{k: per(allr - boarding, k) for k in GATE_LABELS}}
    top10 = {s.lay["rank"] for s in ships if s.lay["rank"] <= 10}
    out["top10"] = {"ships": len(top10), **{k: per(top10, k) for k in GATE_LABELS}}

    # learned patterns for the optimizer (section 16: GATE_PATTERNS): how much more often than other combat rooms
    def lift_ratio(a, b, floor=0.03):
        return round(max(0.0, min(2.0, math.log2((a + 0.01) / max(b, floor)))), 3)
    T, B = out["types"], out["baseline"]
    pats = {}
    if "security" in T:
        sg = T["security"]
        pats["security_lift"] = lift_ratio(sg["lift"], B["lift"])
        pats["security_lift_reactor"] = lift_ratio(sg["lift_reactor"], B["lift_reactor"])
        pats["security_reactor"] = lift_ratio(sg["reactor"], B["reactor"])
    if "interdictor" in T:
        ti = T["interdictor"]
        pats["interdictor_pair"] = lift_ratio(ti["same"], B["same"])
        pats["interdictor_security"] = lift_ratio(ti["security"], B["security"])
    out["patterns"] = {k: v for k, v in pats.items() if v > 0.25}
    return out


# ------------------------------------------------------------------ calibration
FEATURES = [  # (weight, feature from finalize info; score = sum(weight * feature) + extras)
    ("W_ARMOR", lambda i, s: i["arm_sum"]),
    ("W_UNARMORED", lambda i, s: -i["unarmored_rooms"]),
    ("W_PRIORITY_UNARMORED", lambda i, s: -i["unarmored_priority"]),
    ("W_ARMOR_UNDER", lambda i, s: -i["range_under"]),
    ("W_ARMOR_OVER", lambda i, s: -i["range_over"]),
    ("W_TRAVEL", lambda i, s: -i["avg"]),
    ("W_GAP", lambda i, s: -i["corridor"]),
    ("W_DISC", lambda i, s: -i["unreach"]),
    ("W_LIFT", lambda i, s: -i["lift_pen"]),
    ("W_RUN", lambda i, s: -i["long_extra"]),
    ("W_ISO", lambda i, s: -i["iso"]),
    ("W_LTOUCH", lambda i, s: -i["lift_touch_bad"]),
    ("W_FLOAT", lambda i, s: -i["floating"]),
    ("W_CORNER", lambda i, s: -0.5 * (i["cmax"] + i["cavg"])),
    ("W_SPREAD", lambda i, s: i["spread"]),
    ("W_EMPTY", lambda i, s: -i["empty_unused"]),
    ("W_LIFT_BALANCE", lambda i, s: -i["lift_balance_pen"]),
    ("W_LIFT_COUNT", lambda i, s: -len(s["lifts"])),
    ("W_CENTER", lambda i, s: -i.get("center_dist", 0.0)),
    ("W_PATTERN", lambda i, s: i.get("pattern", 0.0)),
]
BASE_PATTERN = 3.0          # starting W_PATTERN (the optimizer's own default is 0 = off)


def ship_cfg(ship, patterns, weights=None, settings=None):
    """Optimizer config for this ship's hull and room list, and the rooms in the optimizer's room order."""
    groups = {}                                   # identical rooms share one row (as on the page)
    for r in sorted(ship.rooms, key=lambda r: KIND_ORDER.index(r["kind"])):
        groups.setdefault((r["kind"], r["cat"], r["name"], r["w"], r["h"]), []).append(r)
    rooms = [r for g in groups.values() for r in g]
    rows = [dict(name=k[2], cat=k[1], catLabel=k[1], kind=k[0], w=k[3], h=k[4], count=len(g), armor="")
            for k, g in groups.items()]
    nl = len(ship.lifts)
    cfg = dict(hull=ship.hull, rooms=rows, resource_anywhere=True, place_bonus_rooms=False, patterns=patterns,
               walk_noncombat=True, vent_game_links=True, connect_all=True,
               settings=settings or dict(ARMOR_COUNT=len(ship.armor), MIN_LIFTS=min(nl, 1), MAX_LIFTS=max(nl, 1),
                                         START_LIFTS=max(1, min(nl, 2)), VENT_COUNT=len(ship.vents), W_PATTERN=1.0))
    if weights:
        cfg["settings"].update(weights)
    return cfg, rooms


def ship_module(ship, patterns, weights=None):
    """Build the optimizer for this ship's hull and room list; return (module, state)."""
    cfg, rooms = ship_cfg(ship, patterns, weights)
    m = web_driver.build_module(cfg, os.path.join(ROOT, "python", "ship_layout_finder.py"))
    state = dict(pos=[(r["x"], r["y"]) for r in rooms], lifts=list(ship.lifts), vents=[])
    state["vents"] = legal_vents(m, state, ship.vents)
    return m, state


def crew_access(ships, patterns, min_rooms=8):
    """Which combat rooms top ships leave off the crew path, judged by the optimizer's walking model (crew walk
    through rooms sideways, lifts go up and down, game-like vents): per room type, per category, per ship (the
    rooms' positions, for the gallery), plus crew travel and the worst trip of the real layouts."""
    by_name, by_cat, cat_of = defaultdict(lambda: [0, 0, 0.0, 0.0]), defaultdict(lambda: [0, 0]), {}
    per_ship, counts, travel, worst, detour, skipped = {}, [], [], [], [], 0
    for s in ships:
        try:
            cfg, rooms = ship_cfg(s, patterns)
            cfg["settings"]["W_DETOUR"] = 1e-6                 # (only so the walk keeps the reach numbers)
            cfg["settings"]["ARMOR_BESIDE_NONCOMBAT"] = 1      # armor where players put it, also beside non-combat rooms
            m = web_driver.build_module(cfg, os.path.join(ROOT, "python", "ship_layout_finder.py"))
            st = dict(pos=[(r["x"], r["y"]) for r in rooms], lifts=list(s.lifts), vents=[])
            st["vents"] = legal_vents(m, st, s.vents)
            cut = m.cut_off(st, True)
            res = m.finalize(st)
        except Exception:
            skipped += 1
            continue
        if cut is None or not res:
            skipped += 1
            continue
        info, cut = res[2], set(cut)
        arm = set(s.armor)
        for r in range(m.NC):
            q = rooms[r]
            ring = [t for t in ring_of(q["x"], q["y"], q["w"], q["h"]) if t in s.inside]
            a = sum(1 for t in ring if t in arm) / len(ring) if ring else 0.0
            e = by_name[q["name"]]
            cat_of[q["name"]] = q["cat"]
            e[0] += 1
            c = by_cat[q["cat"]]
            c[0] += 1
            if r in cut:
                e[1] += 1
                e[2] += a
                c[1] += 1
            else:
                e[3] += a
        counts.append(len(cut))
        per_ship[str(s.lay.get("rank"))] = [[rooms[r]["x"], rooms[r]["y"]] for r in sorted(cut)]
        travel.append(info.get("avg", 0.0))
        if info.get("reach_max") is not None:
            worst.append(info["reach_max"])
            detour.append(info.get("detour_avg", 0.0))
    if not counts:
        return None
    rows = []
    for n, (tot, ncut, a_cut, a_on) in by_name.items():
        if tot >= min_rooms:
            rows.append(dict(name=n, cat=cat_of[n], rooms=tot, cut=ncut, share=round(ncut / tot, 3),
                             armor_cut=round(a_cut / ncut, 3) if ncut else None,
                             armor_on=round(a_on / (tot - ncut), 3) if tot > ncut else None))
    rows.sort(key=lambda r: (-r["share"], -r["rooms"]))
    if skipped:
        print(f"crew access: {skipped} ship(s) skipped (layout not legal in the model)")
    return dict(ships=len(counts), ships_with_cut=sum(1 for c in counts if c),
                median_cut=statistics.median(counts), mean_cut=round(statistics.mean(counts), 2),
                travel=round(statistics.mean(travel), 2), worst_trip=round(statistics.mean(worst), 1) if worst else None,
                detour=round(statistics.mean(detour), 1) if detour else None,
                by_room=rows, by_cat={k: dict(rooms=v[0], cut=v[1], share=round(v[1] / v[0], 3)) for k, v in by_cat.items() if v[0]},
                per_ship=per_ship)


# ------------------------------------------------------------------ layout structure (decks, armor belts, lifts, vents)
def layout_structure(ships):
    """How top ships are built up: decks (rooms stacked per hull column, rows between floors), where armor goes
    (belts between decks, columns between rooms, hull edge), lifts (length, floors served, spacing, position),
    vents (where they sit) and how the hull is used. Per-ship numbers -> quartiles over the ships, plus top 10
    against the rest for a few headline measures."""
    ships = sorted(ships, key=lambda s: s.lay["rank"])
    per = defaultdict(list)                  # measure -> one value per ship
    pooled = defaultdict(Counter)            # tallies over all ships
    lift_len, lift_floors, lift_pos, lift_gap = [], [], [], []
    for s in ships:
        R, occ = s.rooms, s.occupancy()
        if not R or not s.inside:
            continue
        cols = defaultdict(list)
        for x, y in s.inside:
            cols[x].append(y)
        x0, x1 = min(cols), max(cols)
        width = x1 - x0 + 1
        floor = [r["y"] + r["h"] - 1 for r in R]
        arm, lift, vent = set(s.armor), set(s.lift_cells), set(s.vents)
        # decks: per hull column, the rooms stacked on it and the rows from one floor to the next
        stacked, rows_per = [], []
        for x, ys in cols.items():
            fl = sorted({floor[i] for i in {occ[(x, y)] for y in ys if (x, y) in occ}})
            if not fl:
                continue
            stacked.append(len(fl))
            rows_per.append(len(ys) / len(fl))
            for a, b in zip(fl, fl[1:]):
                # rows left between the upper room's floor and the top of the room whose floor is b
                e = b - a - R[occ[(x, b)]]["h"]
                pooled["gap"]["0" if e <= 0 else "1" if e == 1 else "2+"] += 1
                if e == 1:                                   # what fills the single row between the two rooms
                    t = (x, a + 1)
                    pooled["gap_fill"]["armor" if t in arm else "lift" if t in lift else "vent" if t in vent
                                       else "room" if t in occ else "empty"] += 1
        per["decks"].append(statistics.median(stacked))
        per["decks_max"].append(max(stacked))
        per["rows_per_deck"].append(statistics.median(rows_per))
        per["floor_rows"].append(len(set(floor)))
        per["h2"].append(sum(1 for r in R if r["h"] == 2) / len(R))
        for r in R:
            pooled["height"][str(min(r["h"], 4))] += 1
        # rooms side by side: on the same floor row (crew walk straight across) or offset
        pairs = set()
        for i, r in enumerate(R):
            for yy in range(r["y"], r["y"] + r["h"]):
                j = occ.get((r["x"] + r["w"], yy))
                if j is not None:
                    pairs.add((i, j))
        per["same_floor"].append(sum(1 for i, j in pairs if floor[i] == floor[j]) / len(pairs) if pairs else None)
        # armor: belt (room above and below), column (room left and right), hull edge, other; rooms touched
        cls, touch = Counter(), Counter()
        for x, y in s.armor:
            up, dn, lf, rt = (occ.get(t) for t in ((x, y - 1), (x, y + 1), (x - 1, y), (x + 1, y)))
            n = len({v for v in (up, dn, lf, rt) if v is not None})
            touch["2+" if n >= 2 else str(n)] += 1
            edge = any(t not in s.inside for t in ((x, y - 1), (x, y + 1), (x - 1, y), (x + 1, y)))
            cls["belt" if up is not None and dn is not None else "column" if lf is not None and rt is not None
                else "edge" if edge else "other"] += 1
        pooled["armor"] += cls
        pooled["armor_touch"] += touch
        na = len(s.armor)
        for k in ("belt", "column", "edge", "other"):         # None keeps every list in step with _rank
            per["armor_" + k].append(cls[k] / na if na else None)
        per["armor_2plus"].append(touch["2+"] / na if na else None)
        # lifts: columns, length against the hull height where the lift stands, floors served, position, spacing
        lx = sorted({x for x, _, _ in s.lifts})
        per["lift_cols"].append(len(lx))
        per["lift_segs"].append(len(s.lifts))
        for x, a, b in s.lifts:
            lift_len.append((b - a + 1) / max(1, len(cols.get(x, ())) or 1))
            served = {floor[occ[(xx, y)]] for y in range(a, b + 1) for xx in (x - 1, x + 1)
                      if (xx, y) in occ and floor[occ[(xx, y)]] == y}
            lift_floors.append(len(served))
        for x in lx:
            p = (x - x0) / max(1, width - 1)
            lift_pos.append(p)
            pooled["lift_pos"]["middle" if 1 / 3 <= p <= 2 / 3 else "edge"] += 1
        lift_gap.extend((b - a) / width for a, b in zip(lx, lx[1:]))
        # vents: count and where they sit
        per["vents"].append(len(s.vents))
        for x, y in s.vents:
            lf, rt = occ.get((x - 1, y)), occ.get((x + 1, y))
            near = ((x - 1, y), (x + 1, y), (x, y - 1), (x, y + 1))
            pooled["vent_at"][
                "between rooms" if lf is not None and rt is not None and floor[lf] == y and floor[rt] == y
                else "next to a lift" if (x - 1, y) in lift or (x + 1, y) in lift
                else "in a belt" if (x, y - 1) in occ and (x, y + 1) in occ
                else "hull edge" if any(t not in s.inside for t in near)
                else "other"] += 1
            pooled["vent_run"]["run" if any(t in vent for t in near) else "single"] += 1
        # hull use
        n = len(s.inside)
        room_t = sum(1 for t in s.inside if t in occ)
        use = dict(rooms=room_t / n, armor=len(arm & s.inside) / n, lifts=len(lift & s.inside) / n,
                   vents=len(vent & s.inside) / n)
        use["empty"] = max(0.0, 1 - sum(use.values()))
        for k, v in use.items():
            per["use_" + k].append(v)
        per["_rank"].append(s.lay["rank"])
    if not per["decks"]:
        return None
    r3 = lambda v, d=3: [round(x, d) for x in q3([x for x in v if x is not None])]
    share = lambda c: {k: round(v / max(1, sum(c.values())), 3) for k, v in c.most_common()}
    ranks = per.pop("_rank")
    top = [i for i, rk in enumerate(ranks) if rk <= 10]
    rest = [i for i, rk in enumerate(ranks) if rk > 10]
    head = ("decks", "rows_per_deck", "h2", "same_floor", "armor_belt", "armor_2plus", "lift_cols", "vents", "use_empty")
    def mean_of(k, idx):
        v = [per[k][i] for i in idx if per[k][i] is not None]
        return round(statistics.mean(v), 3) if v else None
    return dict(
        ships=len(per["decks"]),
        per_ship={k: r3(v) for k, v in per.items()},
        gap=share(pooled["gap"]), gap_fill=share(pooled["gap_fill"]), heights=share(pooled["height"]),
        armor=share(pooled["armor"]), armor_touch=share(pooled["armor_touch"]),
        armor_tiles=sum(pooled["armor"].values()),
        lift_len=r3(lift_len), lift_floors=r3(lift_floors), lift_pos=r3(lift_pos), lift_gap=r3(lift_gap),
        lift_floor_counts={str(k): v for k, v in sorted(Counter(min(f, 6) for f in lift_floors).items())},
        lift_middle=share(pooled["lift_pos"]).get("middle", 0.0), lifts=len(lift_len),
        vent_at=share(pooled["vent_at"]), vent_run=share(pooled["vent_run"]).get("run", 0.0), vent_total=sum(pooled["vent_at"].values()),
        ships_with_vents=sum(1 for v in per["vents"] if v),
        top10={k: dict(top=mean_of(k, top), rest=mean_of(k, rest)) for k in head} if top and rest else None,
        top10_ships=len(top))


def legal_vents(m, state, vents):
    """The real vents the optimizer's vent rules accept (game-like vents may only touch side by side)."""
    keep = []
    for v in vents:
        if m.occupancy(dict(state, vents=keep + [v])) is not None:
            keep.append(v)
    return keep


# ------------------------------------------------------------------ engine vs top 100 (where the optimizer's layouts differ)
# score terms of the optimizer's finalize(): (label, [(weight, info key or callable, sign)]); "other" = whatever is left
SCORE_TERMS = [
    ("armor value", [("W_ARMOR", "arm_sum", 1)]),
    ("rooms without armor", [("W_UNARMORED", "unarmored_rooms", -1), ("W_PRIORITY_UNARMORED", "unarmored_priority", -1)]),
    ("armor outside the room's range", [("W_ARMOR_UNDER", "range_under", -1), ("W_ARMOR_OVER", "range_over", -1)]),
    ("armor touching no combat room", [("W_FLOAT", "floating", -1)]),
    ("cut-off combat room pairs", [("W_DISC", "unreach", -1)]),
    ("combat-room travel", [("W_TRAVEL", "avg", -1)]),
    ("worst trip (reach)", [("W_REACH", "reach_avg", -1), ("W_REACH_MAX", "reach_max", -1)]),
    ("detours", [("W_DETOUR", "detour_avg", -1), ("W_DETOUR_MAX", "detour_max", -1)]),
    ("corridor tiles", [("W_GAP", "corridor", -1)]),
    ("lift count", [("W_LIFT_COUNT", lambda i, s: len(s["lifts"]), -1)]),
    ("lift placement", [("W_LIFT", "lift_pen", -1), ("W_LTOUCH", "lift_touch_bad", -1), ("W_LIFT_BALANCE", "lift_balance_pen", -1)]),
    ("useless vents", [("W_VENT", "vent_pen", -1)]),
    ("empty tiles and runs", [("W_EMPTY", "empty_unused", -1), ("W_POCKET", "pockets", -1), ("W_RUN", "long_extra", -1), ("W_ISO", "iso", -1)]),
    ("corners", [("W_CORNER", lambda i, s: 0.5 * (i["cmax"] + i["cavg"]), -1)]),
    ("priority spread", [("W_SPREAD", "spread", 1)]),
    ("centre", [("W_CENTER", "center_dist", -1)]),
    ("resource rooms off r tiles", [("W_RES_OFF", "res_off", -1)]),
    ("learned room patterns", [("W_PATTERN", "pattern", 1), ("W_BOOST", "boosted", 1), ("W_GATE", "gate", 1)]),
    ("top-50 habits (shell, grouped rooms, lift density)", [
        ("W_SHELL", lambda i, s: i["shell"] if i["unreach"] == 0 else 0.0, 1),
        ("W_NC_CLUSTER", lambda i, s: i["nc_alone"] if i["unreach"] == 0 else 0.0, -1),
        ("W_LIFT_DENSITY", lambda i, s: i["lift_density_pen"] if i["unreach"] == 0 else 0.0, -1)]),
]


def score_terms(m, state):
    """The optimizer's score of a layout, split into the terms of finalize() (final=False, as the search sees it).
    Returns (score, {term: points}, info); 'other' holds whatever the split does not cover (should stay ~0)."""
    res = m.finalize(state)
    if not res:
        return None
    score, _, info = res
    terms = {}
    for label, parts in SCORE_TERMS:
        v = 0.0
        for w, key, sign in parts:
            f = key(info, state) if callable(key) else info.get(key, 0.0) or 0.0
            v += sign * float(getattr(m, w, 0.0)) * f
        terms[label] = v
    terms["other"] = score - sum(terms.values())
    return score, terms, info


def layout_from_state(ship, rooms, state, armor):
    """An optimizer layout as a compact top layout (same fields as data/top_layouts.json), so every analysis that
    takes a Ship (and the page's drawShip) works on it unchanged. `rooms` = the rooms in the optimizer's order."""
    L = ship.lay
    out = [[int(x), int(y), q["w"], q["h"], q["type"], q["short"], q["name"]] for q, (x, y) in zip(rooms, state["pos"])]
    out += [[int(x), int(y), 1, 1, "Armor", "", "Armor"] for x, y in sorted(armor)]
    out += [[int(x), int(y), 1, 1, "Lift", "", "Lift"] for x, a, b in state["lifts"] for y in range(a, b + 1)]
    out += [[int(x), int(y), 1, 1, "Corridor", "", "Service Vent"] for x, y in state["vents"]]
    return {k: L.get(k) for k in ("rank", "name", "trophies", "alliance", "ship_id", "ship_name", "ship_level")} | {"rooms": out}


def layout_measures(s, patterns, crew=True):
    """Per-layout measures of one ship, taken from the page's own analyses run on this ship alone:
    layout_structure (decks, armor belts, lifts, vents, hull use), crew_access (rooms off the crew path, travel),
    analyse (hull edge, armor per room kind), gate_analysis (gates). {measure: value}, None where not defined.
    crew=False skips the crew-path group (it runs the optimizer's walking model; tools/history_top.py does not)."""
    out = {}
    st = layout_structure([s])
    if st:
        for k, v in st["per_ship"].items():
            out[k] = v[1] if v else None
        for k in ("0", "1", "2+"):
            out["gap_" + k] = st["gap"].get(k, 0.0) if st["gap"] else None
        out["gap_fill_armor"] = st["gap_fill"].get("armor", 0.0) if st["gap_fill"] else None
        for k in ("lift_len", "lift_floors", "lift_gap"):
            out[k] = st[k][1] if st.get(k) and st["lifts"] and (k != "lift_gap" or out.get("lift_cols", 0) >= 2) else None
        out["lift_middle"] = st["lift_middle"] if st["lifts"] else None
        nv = st["vent_total"]
        for k in ("between rooms", "hull edge", "in a belt", "next to a lift"):
            out["vent_" + k] = st["vent_at"].get(k, 0.0) if nv else None
    ca = crew_access([s], patterns, min_rooms=1) if crew else None
    if ca:
        out["cut"] = ca["median_cut"]
        tot = sum(v["rooms"] for v in ca["by_cat"].values())
        out["cut_share"] = ca["median_cut"] / tot if tot else None
        out["travel"], out["worst_trip"], out["detour"] = ca["travel"], ca["worst_trip"], ca["detour"]
        out["_cut"] = next(iter(ca["per_ship"].values()), [])    # rooms off the path (x, y), for the page
    an = analyse([s])
    by_kind = defaultdict(list)
    for c, q in an["armor_touch"].items():
        by_kind[CAT_KIND.get(c, "combat")].append(q[1])
    for k in ("priority", "combat"):
        out["armor_touch_" + k] = statistics.mean(by_kind[k]) if by_kind[k] else None
    edge = defaultdict(lambda: [0, 0])                    # edge share per kind (outline tiles on the hull edge)
    for r in s.rooms:
        ring = ring_of(r["x"], r["y"], r["w"], r["h"])
        e = edge[r["kind"]]
        e[0] += sum(1 for t in ring if t not in s.inside)
        e[1] += len(ring)
    for k in KIND_ORDER:
        out["edge_" + k] = edge[k][0] / edge[k][1] if edge[k][1] else None
    # neighbours: rooms touching a room of the same kind / a reactor next to a combat room
    occ = s.occupancy()
    same = tot = 0
    for i, r in enumerate(s.rooms):
        nb = {occ[t] for t in ring_of(r["x"], r["y"], r["w"], r["h"]) if t in occ and occ[t] != i}
        tot += 1
        same += any(s.rooms[o]["kind"] == r["kind"] for o in nb)
    out["nb_same_kind"] = same / tot if tot else None
    g = gate_analysis([s])
    for k in ("interdictor", "security"):
        t = g["types"].get(k)
        out[f"gate_{k}_armor"] = t["armor"] if t else None
        out[f"gate_{k}_lift"] = t["lift"] if t else None
    return out


# (key, label, kind "n"/"%", group) of the measures the Engine vs top 100 section compares
EVT_MEASURES = [
    ("decks", "Decks stacked on a hull column", "n", "decks"), ("decks_max", "Most decks on one column", "n", "decks"),
    ("rows_per_deck", "Hull rows per deck", "n", "decks"), ("floor_rows", "Different floor rows", "n", "decks"),
    ("same_floor", "Side-by-side rooms on the same floor row", "%", "decks"),
    ("gap_0", "Deck on deck, no row between", "%", "decks"), ("gap_1", "One row between decks", "%", "decks"),
    ("gap_2+", "Two or more rows between decks", "%", "decks"), ("gap_fill_armor", "Single row between decks that is armor", "%", "decks"),
    ("armor_belt", "Armor in belts between decks", "%", "armor"), ("armor_edge", "Armor on the hull edge", "%", "armor"),
    ("armor_column", "Armor between rooms side by side", "%", "armor"), ("armor_other", "Armor elsewhere", "%", "armor"),
    ("armor_2plus", "Armor touching 2+ rooms", "%", "armor"),
    ("armor_touch_priority", "Armor tiles on a reactor or shield room (median per type)", "n", "armor"),
    ("armor_touch_combat", "Armor tiles on another combat room (median per type)", "n", "armor"),
    ("lift_cols", "Lift columns", "n", "lifts"), ("lift_segs", "Lift pieces", "n", "lifts"),
    ("lift_len", "Lift length, share of the hull height", "%", "lifts"), ("lift_floors", "Floors one lift serves", "n", "lifts"),
    ("lift_gap", "Gap between lift columns, share of hull width", "%", "lifts"), ("lift_middle", "Lift columns in the middle third", "%", "lifts"),
    ("vents", "Service vents", "n", "vents"), ("vent_between rooms", "Vents linking two rooms", "%", "vents"),
    ("vent_hull edge", "Vents on the hull edge", "%", "vents"), ("vent_in a belt", "Vents in a belt between decks", "%", "vents"),
    ("vent_next to a lift", "Vents next to a lift", "%", "vents"),
    ("edge_priority", "Reactor / shield outline on the hull edge", "%", "edge"), ("edge_combat", "Combat room outline on the hull edge", "%", "edge"),
    ("edge_noncombat", "Non-combat room outline on the hull edge", "%", "edge"), ("edge_resource", "Resource room outline on the hull edge", "%", "edge"),
    ("nb_same_kind", "Rooms touching a room of the same kind", "%", "neighbours"),
    ("cut", "Combat rooms off the crew path", "n", "crew"), ("cut_share", "Share of combat rooms off the crew path", "%", "crew"),
    ("travel", "Average combat-room trip", "n", "crew"), ("worst_trip", "Worst trip from a room (average)", "n", "crew"),
    ("detour", "Average detour", "n", "crew"),
    ("gate_interdictor_armor", "Interdictor Gate outline that is armor", "%", "gates"), ("gate_interdictor_lift", "Interdictor Gate beside a lift", "%", "gates"),
    ("gate_security_armor", "Security Gate outline that is armor", "%", "gates"), ("gate_security_lift", "Security Gate beside a lift", "%", "gates"),
    ("use_armor", "Hull tiles: armor", "%", "hull"), ("use_lifts", "Hull tiles: lifts", "%", "hull"),
    ("use_vents", "Hull tiles: vents", "%", "hull"), ("use_empty", "Hull tiles left empty", "%", "hull"),
]


def engine_vs_top(rows, layouts, ships_by_id, an, site, style, log=print):
    """Engine vs top 100: for benchmark runs (tools/benchmark_top.py rows: rank, seed, state of the engine's best
    layout, same hull, rooms, armor and vent count as the player), compare the engine's layouts with the players'
    on every per-layout measure of this analysis (layout_measures), per room type (hull edge, armor, off the
    crew path) and room pairs, and score the players' own layouts with the engine's score (`site` settings plus
    `style` weights, the settings the search ran with): which layouts the engine beats on its own score and by
    which terms. Returns the 'engine_vs_top' data key, or None."""
    by_rank = {l["rank"]: l for l in layouts}
    patterns = an["patterns"]
    src = os.path.join(ROOT, "python", "ship_layout_finder.py")
    recs, players, engines = [], [], []
    for row in sorted(rows, key=lambda r: (r["rank"], r.get("seed", 1))):
        l = by_rank.get(row["rank"])
        if not l or l["ship_id"] not in ships_by_id or not row.get("state"):
            continue
        hull = ships_by_id[l["ship_id"]]["hull"]
        ship = Ship(l, hull)
        settings = dict(site, ARMOR_COUNT=len(ship.armor), VENT_COUNT=len(ship.vents))
        cfg, rooms = ship_cfg(ship, patterns, settings=dict(settings, **style))
        cfg["top50_priors"] = an.get("priors")
        m = web_driver.build_module(cfg, src)
        real = dict(pos=[(r["x"], r["y"]) for r in rooms], lifts=list(ship.lifts), vents=[])
        real["vents"] = legal_vents(m, real, ship.vents)
        st = row["state"]
        eng = dict(pos=[tuple(p) for p in st["pos"]], lifts=[tuple(x) for x in st["lifts"]], vents=[tuple(v) for v in st["vents"]])
        rp, ep = score_terms(m, real), score_terms(m, eng)
        if not rp or not ep:
            log(f"  engine vs top: #{row['rank']} skipped (layout not legal in the model)")
            continue
        elay = layout_from_state(ship, rooms, eng, ep[2]["armor"])
        es = Ship(elay, hull)
        players.append(ship)
        engines.append(es)
        mp, me = layout_measures(ship, patterns), layout_measures(es, patterns)
        cut = [mp.pop("_cut", None), me.pop("_cut", None)]
        recs.append(dict(rank=row["rank"], seed=row.get("seed", 1), ship=l["ship_name"], player=l.get("name"), ship_id=l["ship_id"],
                         player_score=round(rp[0], 1), engine_score=round(ep[0], 1),
                         terms={k: round(ep[1][k] - rp[1][k], 1) for k in rp[1]},
                         player_terms={k: round(v, 1) for k, v in rp[1].items()},
                         engine_terms={k: round(v, 1) for k, v in ep[1].items()},
                         cut=cut, player_armor=len(ship.armor), engine_armor_placed=len(es.armor),
                         player_armor_value=rp[2]["arm_sum"], engine_armor_value=ep[2]["arm_sum"],
                         armor_on_own=armor_on_own(rp[2]["armor"], ship),
                         measures=dict(player=mp, engine=me), layout=elay))
        log(f"  engine vs top: #{row['rank']:>3} {l['ship_name'][:26]:26} player {rp[0]:>9.1f} engine {ep[0]:>9.1f}")
    if not recs:
        return None
    r3 = lambda v: [round(x, 3) for x in q3(v)]
    measures = []
    for key, label, kind, group in EVT_MEASURES:
        pairs = [(r["measures"]["player"].get(key), r["measures"]["engine"].get(key)) for r in recs]
        pairs = [(p, e) for p, e in pairs if p is not None and e is not None]
        if len(pairs) < 3:
            continue
        P, E = [p for p, _ in pairs], [e for _, e in pairs]
        sd = statistics.pstdev(P + E)
        floor = 0.03 if kind == "%" else 0.3            # differences below this are noise, whatever the spread
        d = statistics.mean(E) - statistics.mean(P)
        size = d / max(sd, floor)
        measures.append(dict(key=key, label=label, kind=kind, group=group, ships=len(pairs), player=r3(P), engine=r3(E),
                             player_mean=round(statistics.mean(P), 3), engine_mean=round(statistics.mean(E), 3),
                             higher=sum(1 for p, e in pairs if e > p + 1e-9), lower=sum(1 for p, e in pairs if e < p - 1e-9),
                             size=round(size, 2)))
    measures.sort(key=lambda x: -abs(x["size"]))
    # per room type, all layouts pooled: hull edge, armor on the outline, off the crew path; room pairs
    ap, ae = analyse(players), analyse(engines)
    cp, ce = crew_access(players, patterns, min_rooms=4), crew_access(engines, patterns, min_rooms=4)
    cats = []
    for c in sorted(set(ap["edge_share"]) | set(ae["edge_share"])):
        rooms_n = sum(1 for s in {s.lay["rank"]: s for s in players}.values() for r in s.rooms if r["cat"] == c)   # each ship once
        if rooms_n < 4:
            continue
        cats.append(dict(cat=c, kind=CAT_KIND.get(c), rooms=rooms_n,
                         edge=[ap["edge_share"].get(c), ae["edge_share"].get(c)],
                         armor=[ap["armor_touch"].get(c, [None] * 3)[1], ae["armor_touch"].get(c, [None] * 3)[1]],
                         cut=[(cp["by_cat"].get(c) or {}).get("share") if cp else None, (ce["by_cat"].get(c) or {}).get("share") if ce else None]))
    def pair_share(a):
        tot = sum(p["observed"] for p in a["adjacency"]) or 1
        return {p["a"] + "|" + p["b"]: p["observed"] / tot for p in a["adjacency"]}
    pp, pe = pair_share(ap), pair_share(ae)
    pairs = sorted(({"pair": k, "player": round(pp.get(k, 0.0), 4), "engine": round(pe.get(k, 0.0), 4)}
                    for k in set(pp) | set(pe)), key=lambda x: -abs(x["engine"] - x["player"]))[:14]
    # score: the players' layouts under the engine's own score
    diffs = [r["engine_score"] - r["player_score"] for r in recs]
    term_names = [t for t, _ in SCORE_TERMS] + ["other"]
    terms = []
    for t in term_names:
        v = [r["terms"][t] for r in recs]
        if max(abs(x) for x in v) < 0.5:
            continue
        terms.append(dict(term=t, mean=round(statistics.mean(v), 1), median=round(statistics.median(v), 1),
                          engine_ahead=sum(1 for x in v if x > 0.5), player_ahead=sum(1 for x in v if x < -0.5),
                          # runs the engine would still win on its own score without this term
                          beats_without=sum(1 for r in recs if r["engine_score"] - r["player_score"] - r["terms"][t] > 0),
                          player=round(statistics.mean(r["player_terms"][t] for r in recs), 1),
                          engine=round(statistics.mean(r["engine_terms"][t] for r in recs), 1)))
    terms.sort(key=lambda x: -abs(x["mean"]))
    beats = sum(1 for d in diffs if d > 0)
    crew_terms = ("cut-off combat room pairs", "detours", "worst trip (reach)", "combat-room travel")
    beats_no_crew = sum(1 for r in recs if r["engine_score"] - r["player_score"] - sum(r["terms"][t] for t in crew_terms) > 0)
    head = [x["key"] for x in measures[:10]]          # the biggest differences, per ship for the page
    ships = [{k: v for k, v in r.items() if k != "measures"} | {"m": {k: [r["measures"]["player"].get(k), r["measures"]["engine"].get(k)] for k in head}}
             for r in recs if r["seed"] == min(x["seed"] for x in recs if x["rank"] == r["rank"])]   # one run per ship (size)
    return dict(updated=time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), runs=len(recs), ships_n=len({r["rank"] for r in recs}),
                style=style, measures=measures, cats=cats, pairs=pairs, ranks=sorted({r["rank"] for r in recs}),
                armor_on_own=[round(x, 3) for x in q3([r["armor_on_own"] for r in recs if r["armor_on_own"] is not None])],
                score=dict(engine_beats=beats, runs=len(recs), beats_without_crew=beats_no_crew, crew_terms=crew_terms, mean_diff=round(statistics.mean(diffs), 1),
                           median_diff=round(statistics.median(diffs), 1), diff=r3(diffs),
                           wins_by=r3([d for d in diffs if d > 0]), losses_by=r3([-d for d in diffs if d <= 0]),
                           player_score=r3([r["player_score"] for r in recs]), engine_score=r3([r["engine_score"] for r in recs]),
                           terms=terms),
                ships=ships)


def features(m, state):
    res = m.finalize(state)
    if not res:
        return None
    info = res[2]
    return [f(info, state) for _, f in FEATURES]


def fit(pairs, w0, names, lam=0.02, iters=600):
    """Ranking fit: find w_i = w0_i * exp(th_i) so that sum(w * d) > 0 for each (weight, d) pair, staying
    close to the starting weights (L2 on th). W_ARMOR is fixed and sets the scale."""
    th = [0.0] * len(names)
    fixed = names.index("W_ARMOR")
    if not pairs:
        return list(w0)
    scale = max(1e-6, statistics.median([abs(sum(w * x for w, x in zip(w0, d))) for _, d in pairs]))
    tot = sum(pw for pw, _ in pairs)
    for _ in range(iters):
        ws = [w * math.exp(t) for w, t in zip(w0, th)]
        grad = [2 * lam * t for t in th]
        for pw, d in pairs:
            sc = sum(w * x for w, x in zip(ws, d)) / scale
            g = -pw / (1.0 + math.exp(min(50.0, sc))) / tot
            for i in range(len(th)):
                grad[i] += g * ws[i] * d[i] / scale
        for i in range(len(th)):
            if i != fixed and w0[i] > 0:
                th[i] = max(-3.0, min(3.0, th[i] - 0.5 * grad[i]))
    return [w * math.exp(t) for w, t in zip(w0, th)]


def optimize(ship, patterns, weights, seed, iters, polish):
    """The optimizer's own layout for this ship's hull and rooms, under the given weights."""
    m, _ = ship_module(ship, patterns, weights)
    m.init_state(random.Random(seed))
    _, sc, res, *_ = m.run_restart((seed, iters, polish, None, 24.0, list(m.OP_WEIGHTS)))
    return res[2]["state"] if res else None


def calibrate(ships, patterns, max_ships, perturb, rounds=2, iters=400, polish=100, seed=1, log=print):
    """Inverse optimisation: real top layouts should beat what the optimizer builds on the same hull with
    the same rooms. Each round: optimise every ship with the current weights, then refit the weights so
    the real layouts win (plus: real layouts should beat scrambled copies of themselves). Ships with an
    odd rank are used for fitting; even ranks only check the result."""
    rng = random.Random(seed)
    t0 = time.time()
    names = [n for n, _ in FEATURES]
    base = []                                   # (ship, feature module, state, real features)
    skipped = 0
    for s in ships[:max_ships]:
        try:
            fm, st = ship_module(s, patterns)
            fr = features(fm, st)
        except Exception as e:
            fr, fm, st = None, None, None
        if fr is None:
            skipped += 1
            continue
        base.append((s, fm, st, fr))
    if not base:
        return None
    defaults = {n: float(getattr(base[0][1], n)) for n in names}
    defaults["W_PATTERN"] = BASE_PATTERN
    w0 = [defaults[n] for n in names]

    pairs = {"train": [], "test": []}
    for s, fm, st, fr in base:                  # scrambled copies (weaker evidence: weight 0.3)
        part = "train" if s.lay["rank"] % 2 else "test"
        for steps in perturb:
            cur = fm.clone(st)
            try:
                for _ in range(steps):
                    cur = fm.neighbour(cur, rng)
                fp = features(fm, cur)
            except Exception:
                continue
            if fp is not None and fp != fr:
                pairs[part].append((0.3, [a - b for a, b in zip(fr, fp)]))

    def wins(ws, opt_pairs):
        return sum(1 for d in opt_pairs if sum(w * x for w, x in zip(ws, d)) > 0) / len(opt_pairs) if opt_pairs else None

    ws = list(w0)
    history = []
    for rnd in range(rounds):
        cur = dict(zip(names, ws))
        cur.pop("W_ARMOR", None)
        opt_pairs = {"train": [], "test": []}
        for k, (s, fm, st, fr) in enumerate(base):
            part = "train" if s.lay["rank"] % 2 else "test"
            try:
                ost = optimize(s, patterns, cur, seed + 1000 * rnd + k, iters, polish)
                fo = features(fm, ost) if ost else None
            except Exception as e:
                fo = None
            if fo is None:
                continue
            d = [a - b for a, b in zip(fr, fo)]
            opt_pairs[part].append(d)
            pairs[part].append((1.0, d))
        before = {p: wins(ws, opt_pairs[p]) for p in opt_pairs}
        ws = fit(pairs["train"], w0, names)
        after = {p: wins(ws, opt_pairs[p]) for p in opt_pairs}
        history.append({"round": rnd + 1, "ships": {p: len(v) for p, v in opt_pairs.items()},
                        "real_beats_optimizer_before_fit": before, "real_beats_optimizer_after_fit": after})
        log(f"  round {rnd + 1}: real layout beats the optimizer's on held-out ships "
            f"{before['test']} -> {after['test']} ({time.time() - t0:.0f}s)")
    return {
        "ships_used": len(base), "skipped": skipped, "rounds": history,
        "pairs": {p: len(v) for p, v in pairs.items()},
        "defaults": dict(zip(names, [round(w, 4) for w in w0])),
        "weights": dict(zip(names, [round(w, 4) for w in ws])),
        "search": {"iters": iters, "polish": polish},
    }


def patch_engine_vs_top(bench_path, out_dir, ships_path):
    """Add 'engine_vs_top' to out_dir/top_analysis.json from a saved benchmark (rows with the engine's layouts)."""
    import benchmark_top as B                     # (imports this module; only needed here)
    with open(bench_path, encoding="utf-8") as f:
        bench = json.load(f)
    conf = next((c for c in bench["configs"] if c["name"] == "top"), None) or bench["configs"][0]
    out = os.path.join(out_dir, "top_analysis.json")
    with open(out, encoding="utf-8") as f:
        doc = json.load(f)
    with open(os.path.join(out_dir, "top_layouts.json"), encoding="utf-8") as f:
        layouts = json.load(f)["layouts"]
    with open(ships_path, encoding="utf-8") as f:
        ships_by_id = {s.get("id"): s for s in json.load(f)["ships"]}
    m0 = web_driver.build_module(dict(hull=["x" * 12] * 12, rooms=[], settings={"ARMOR_COUNT": 4}), os.path.join(ROOT, "python", "ship_layout_finder.py"))
    style = dict(m0.TOP_STYLE) if conf.get("style", "top") == "top" else {}
    res = engine_vs_top(conf["rows"], layouts, ships_by_id, doc, B.SITE, style)
    if res:
        res.update(config=conf["name"], seconds=bench.get("seconds"), restarts=bench.get("restarts"), seed=bench.get("seed"))
        save_engine_vs_top(out, res, doc)
        print(f"engine_vs_top: {res['runs']} runs written to {engine_path(out)}")
    return res


# ------------------------------------------------------------------ Top 100 page files (loaded per tab)
def engine_path(analysis_path):
    """data/top_engine.json beside data/top_analysis.json."""
    return os.path.join(os.path.dirname(os.path.abspath(analysis_path)), "top_engine.json")


def save_engine_vs_top(analysis_path, evt, doc=None):
    """Write the Engine vs top 100 comparison to top_engine.json (the page loads it only on its Optimizer check tab;
    the optimizer and Ship vs ship pages never need it) and take it out of top_analysis.json. evt=None removes it.
    `doc`: top_analysis.json already loaded (it is written back without the key); else read from analysis_path."""
    if doc is None:
        with open(analysis_path, encoding="utf-8") as f:
            doc = json.load(f)
    had = doc.pop("engine_vs_top", None) is not None
    path = engine_path(analysis_path)
    if evt:
        with open(path, "w", encoding="utf-8") as f:
            json.dump({"data_updated": doc.get("updated"), "engine_vs_top": evt}, f, ensure_ascii=False, separators=(",", ":"))
    elif os.path.exists(path):
        os.remove(path)
    with open(analysis_path, "w", encoding="utf-8") as f:
        json.dump(doc, f, ensure_ascii=False, separators=(",", ":"))
    return had


def drop_stale_engine(analysis_path, updated):
    """Remove top_engine.json when it was made from other top-100 data than `updated`."""
    path = engine_path(analysis_path)
    try:
        with open(path, encoding="utf-8") as f:
            if json.load(f).get("data_updated") == updated:
                return False
    except (OSError, ValueError):
        return False
    os.remove(path)
    return True


def armor_on_own(placed, ship):
    """Share of the armor the engine places on a player's layout that lands on the player's own armor tiles."""
    own = set(ship.armor)
    placed = {tuple(t) for t in placed or ()}
    return round(len(placed & own) / len(placed), 3) if placed else None


# extra per-ship measures of the "Your ship" comparison (key, label, kind, group); the rest are EVT_MEASURES
SHIP_EXTRA = [
    ("n_rooms", "Rooms", "n", "counts"), ("n_armor", "Armor tiles", "n", "counts"), ("n_hull", "Hull tiles", "n", "counts"),
    ("use_rooms", "Hull tiles: rooms", "%", "hull"),
]


def ship_measures(ships, patterns, log=print):
    """Every top ship's per-layout measures (layout_measures: the Engine vs top 100 measures, crew path included)
    plus room / armor / hull counts, for the page's "Your ship" comparison. Returns the data/top_ships.json doc:
    {"measures": [[key, label, kind, group]...], "ships": {rank: [value per measure]}}; js/analyze.js measures a
    pasted layout the same way (all but the crew-path group) and is checked against these numbers."""
    rows = SHIP_EXTRA + EVT_MEASURES
    out = {}
    for s in sorted(ships, key=lambda s: s.lay["rank"]):
        try:
            m = layout_measures(s, patterns)
        except Exception as e:                     # (a layout the model does not take: the geometry still counts)
            log(f"  ship measures: #{s.lay['rank']} crew path skipped ({e})")
            m = {}
        m.pop("_cut", None)
        m.update(n_rooms=len(s.rooms), n_armor=len(s.armor), n_hull=len(s.inside))
        out[str(s.lay["rank"])] = [None if m.get(k) is None else round(float(m[k]), 4) for k, *_ in rows]
    return {"measures": [list(r) for r in rows], "ships": out}


def write_ship_measures(out_dir, ships, patterns, updated):
    doc = dict(updated=time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), data_updated=updated, **ship_measures(ships, patterns))
    with open(os.path.join(out_dir, "top_ships.json"), "w", encoding="utf-8") as f:
        json.dump(doc, f, ensure_ascii=False, separators=(",", ":"))
    return doc
# ------------------------------------------------------------------ room guide and hull guide
GUIDE_GX, GUIDE_GY = 12, 6           # position heatmap: hull bounding box cut into 12 x 6 cells


def _bbox(s):
    xs = [x for x, _ in s.inside]
    ys = [y for _, y in s.inside]
    return min(xs), min(ys), max(xs) - min(xs) + 1, max(ys) - min(ys) + 1


def room_guide(ships, build_of, cut_of):
    """Per room category and per room design: how many top ships run it, how many per ship, where on the hull
    (heatmap over the hull's bounding box, thirds), what touches it, armor and hull edge on its outline, share off
    the crew path, which builds run it most, and the best-ranked ships that have it (data/top_rooms.json).
    build_of = {rank: build}, cut_of = {rank: {(x, y) of rooms off the crew path}}."""
    ships = sorted(ships, key=lambda s: s.lay["rank"])
    n_ships = len(ships)
    build_n = Counter(build_of.get(s.lay["rank"]) for s in ships)
    acc = {}

    def entry(key, name, cat):
        if key not in acc:
            acc[key] = dict(name=name, cat=cat, per_ship=Counter(), heat=[0.0] * (GUIDE_GX * GUIDE_GY),
                            tx=[0, 0, 0], ty=[0, 0, 0], nb=Counter(), armor=[], armor_share=[], edge=[0, 0],
                            lift=0, cut=0, rooms=0, sizes=Counter(), levels=[])
        return acc[key]

    for s in ships:
        L = s.lay
        rank = L["rank"]
        occ = s.occupancy()
        x0, y0, W, H = _bbox(s)
        arm, lift = set(s.armor), set(s.lift_cells)
        cut = cut_of.get(rank, set())
        for i, r in enumerate(s.rooms):
            ring = ring_of(r["x"], r["y"], r["w"], r["h"])
            nb = {s.rooms[occ[t]]["cat"] for t in ring if t in occ and occ[t] != i}
            na = sum(1 for t in ring if t in arm)
            ne = sum(1 for t in ring if t not in s.inside)
            beside = any((xx, yy) in lift for yy in range(r["y"], r["y"] + r["h"]) for xx in (r["x"] - 1, r["x"] + r["w"]))
            cx = (r["x"] + r["w"] / 2 - x0) / W
            cy = (r["y"] + r["h"] / 2 - y0) / H
            for key, name in (("cat:" + r["cat"], None), (r["name"], r["name"])):
                e = entry(key, name, r["cat"])
                e["per_ship"][rank] += 1
                e["rooms"] += 1
                for yy in range(r["y"], r["y"] + r["h"]):
                    for xx in range(r["x"], r["x"] + r["w"]):
                        gx = min(GUIDE_GX - 1, max(0, int((xx - x0 + 0.5) / W * GUIDE_GX)))
                        gy = min(GUIDE_GY - 1, max(0, int((yy - y0 + 0.5) / H * GUIDE_GY)))
                        e["heat"][gy * GUIDE_GX + gx] += 1 / (r["w"] * r["h"])
                e["tx"][min(2, int(cx * 3))] += 1
                e["ty"][min(2, int(cy * 3))] += 1
                e["nb"].update(nb)
                e["armor"].append(na)
                e["armor_share"].append(na / len(ring))
                e["edge"][0] += ne
                e["edge"][1] += len(ring)
                e["lift"] += beside
                e["cut"] += (r["x"], r["y"]) in cut
                e["sizes"][f"{r['w']}x{r['h']}"] += 1
                if L.get("ship_level") is not None:
                    e["levels"].append(L["ship_level"])
    edge_all = [0, 0]
    for k, e in acc.items():
        if k.startswith("cat:"):
            edge_all[0] += e["edge"][0]
            edge_all[1] += e["edge"][1]
    out = []
    for key, e in acc.items():
        users = sorted(e["per_ship"])
        nr = e["rooms"]
        tot = sum(e["heat"]) or 1
        by_build = Counter(build_of.get(r) for r in users)
        builds_ = sorted(([b, round(c / build_n[b], 3), c] for b, c in by_build.items() if b and build_n[b]),
                         key=lambda t: (-t[1], -t[2]))
        out.append(dict(
            key=key, name=e["name"], cat=e["cat"], kind=CAT_KIND.get(e["cat"], "combat"),
            ships=len(users), share=round(len(users) / n_ships, 3), rooms=nr,
            per_ship=q3(list(e["per_ship"].values())), size=e["sizes"].most_common(1)[0][0],
            heat=[round(v / tot * 1000) for v in e["heat"]],
            thirds_x=[round(v / nr, 3) for v in e["tx"]], thirds_y=[round(v / nr, 3) for v in e["ty"]],
            nb=[[c, round(v / nr, 3)] for c, v in e["nb"].most_common(6)],
            armor=q3(e["armor"]), armor_share=round(statistics.mean(e["armor_share"]), 3),
            edge=round(e["edge"][0] / e["edge"][1], 3) if e["edge"][1] else 0,
            lift=round(e["lift"] / nr, 3), cut=round(e["cut"] / nr, 3),
            builds=[b for b in builds_ if build_n[b[0]] >= 3][:5],
            examples=users[:4], median_rank=statistics.median(users),
            min_level=min(e["levels"]) if e["levels"] else None,
            designs=None))
    # per category: its designs, most used first
    for o in out:
        if o["name"] is None:
            o["designs"] = [[d["name"], d["ships"]] for d in sorted(out, key=lambda d: -d["ships"])
                            if d["name"] is not None and d["cat"] == o["cat"]]
    order = {c: i for i, c in enumerate(CATS)}
    out.sort(key=lambda o: (order.get(o["cat"], 99), o["name"] is not None, -o["ships"]))
    return dict(ships=n_ships, grid=[GUIDE_GX, GUIDE_GY],
                edge_overall=round(edge_all[0] / edge_all[1], 3) if edge_all[1] else 0, rooms=out)


GUIDE_MEASURES = ["n_rooms", "n_armor", "n_hull", "lift_cols", "vents", "decks", "armor_belt", "armor_edge",
                  "edge_combat", "edge_noncombat", "cut", "travel", "use_rooms", "use_armor", "use_empty"]


def hull_guide(ships, build_of, ship_doc):
    """Per hull flown in the top 100: players, ranks, median layout measures (data/top_ships.json) next to the
    top-100 median, rooms per ship by category, builds, and the 'typical layout': per hull tile, how many of the
    hull's players have a room of each category (or armor / lift / vent) there (data/top_hulls.json; grid =
    {category: flat [x, y, players, x, y, players, ...]})."""
    keys = [m[0] for m in ship_doc["measures"]] if ship_doc else []
    idx = {k: i for i, k in enumerate(keys)}
    vals = (ship_doc or {}).get("ships", {})

    def med(ranks, k):
        v = [vals[str(r)][idx[k]] for r in ranks if str(r) in vals and vals[str(r)][idx[k]] is not None]
        return round(statistics.median(v), 4) if v else None
    by_hull = defaultdict(list)
    for s in ships:
        by_hull[s.lay["ship_id"]].append(s)
    all_ranks = [s.lay["rank"] for s in ships]
    all_cats = Counter(r["cat"] for s in ships for r in s.rooms)
    hulls = []
    for sid, group in by_hull.items():
        group.sort(key=lambda s: s.lay["rank"])
        ranks = [s.lay["rank"] for s in group]
        grid = defaultdict(Counter)                 # what -> (x, y) -> players
        cats = Counter()
        for s in group:
            for r in s.rooms:
                cats[r["cat"]] += 1
                for yy in range(r["y"], r["y"] + r["h"]):
                    for xx in range(r["x"], r["x"] + r["w"]):
                        grid[r["cat"]][(xx, yy)] += 1
            for what, tiles in (("armor", s.armor), ("lift", s.lift_cells), ("vent", s.vents)):
                for t in tiles:
                    grid[what][t] += 1
        tro = [s.lay.get("trophies") for s in group if s.lay.get("trophies") is not None]
        hulls.append(dict(
            ship_id=sid, name=group[0].lay["ship_name"], players=len(group), ranks=ranks,
            median_rank=statistics.median(ranks), trophies=statistics.median(tro) if tro else None,
            levels=sorted({s.lay.get("ship_level") for s in group if s.lay.get("ship_level") is not None}),
            measures={k: med(ranks, k) for k in GUIDE_MEASURES if k in idx},
            cats={c: round(v / len(group), 2) for c, v in cats.most_common()},
            builds=Counter(build_of.get(r) for r in ranks if build_of.get(r)).most_common(),
            grid={w: [v for (x, y), n in sorted(t.items()) for v in (x, y, n)] for w, t in grid.items()}))
    hulls.sort(key=lambda h: (-h["players"], h["median_rank"]))
    return dict(ships=len(ships), measures=[m for m in (ship_doc or {}).get("measures", []) if m[0] in GUIDE_MEASURES],
                all={"measures": {k: med(all_ranks, k) for k in GUIDE_MEASURES if k in idx},
                     "cats": {c: round(v / len(ships), 2) for c, v in all_cats.most_common()}},
                hulls=hulls)


def write_guides(out_dir, ships, an, ship_doc, updated):
    """Write data/top_rooms.json (room guide) and data/top_hulls.json (hull guide), loaded by the Top 100 page's
    Room guide and Hull guide tabs when opened. an = the top_analysis.json document (builds, crew_access)."""
    build_of = {b["rank"]: b["build"] for b in (an.get("builds") or {}).get("ships", [])}
    cut_of = {int(k): {tuple(t) for t in v} for k, v in ((an.get("crew_access") or {}).get("per_ship") or {}).items()}
    stamp = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    for name, doc in (("top_rooms.json", room_guide(ships, build_of, cut_of)),
                      ("top_hulls.json", hull_guide(ships, build_of, ship_doc))):
        with open(os.path.join(out_dir, name), "w", encoding="utf-8") as f:
            json.dump(dict(updated=stamp, data_updated=updated, **doc), f, ensure_ascii=False, separators=(",", ":"))


# ------------------------------------------------------------------ the optimizer page's part
PAGE_KEYS = ("updated", "patterns", "priors", "recommend")


def write_page_data(out_dir):
    """Write out_dir/top_page.json: the part of top_analysis.json the optimizer and Ship vs ship pages use (learned
    patterns and priors for scoring, the room recommender's table, the benchmark's armor totals per config), so they
    do not download the whole file (js/top.js load({page: true}); the Top 100 page still reads all of it)."""
    with open(os.path.join(out_dir, "top_analysis.json"), encoding="utf-8") as f:
        doc = json.load(f)
    page = {k: doc[k] for k in PAGE_KEYS if k in doc}
    b = doc.get("benchmark")
    if b and b.get("configs"):
        page["benchmark"] = dict(updated=b.get("updated"), configs=[
            dict(name=c.get("name"), optimizer=dict(armor_sum=(c.get("optimizer") or {}).get("armor_sum")),
                 real=dict(armor_sum=(c.get("real") or {}).get("armor_sum"))) for c in b["configs"]])
    out = os.path.join(out_dir, "top_page.json")
    with open(out, "w", encoding="utf-8") as f:
        json.dump(page, f, ensure_ascii=False, separators=(",", ":"))
    return out


# ------------------------------------------------------------------ main
def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--raw", help="layouts.json from pixyship_fetch_layouts.py (default: re-use data/top_layouts.json)")
    ap.add_argument("--ships", default=os.path.join(ROOT, "data", "ships.json"))
    ap.add_argument("--out-dir", default=os.path.join(ROOT, "data"))
    ap.add_argument("--calibrate", type=int, default=0, help="how many ships to run the (old) weight calibration on; "
                    "0 = skip. tools/benchmark_top.py replaced it: it compares against the full-strength search")
    ap.add_argument("--rounds", type=int, default=2, help="optimise-then-refit rounds")
    ap.add_argument("--iters", type=int, default=400, help="search steps per ship and round")
    ap.add_argument("--perturb", default="1,2,4,8,16,32,1,3,6,12", help="scramble strengths (random moves) for the comparisons")
    ap.add_argument("--page-data", action="store_true", help="only write top_page.json (the optimizer page's part of "
                    "top_analysis.json) and stop")
    ap.add_argument("--guides", action="store_true", help="only write the room and hull guides (top_rooms.json, "
                    "top_hulls.json) from the saved top_layouts.json, top_analysis.json and top_ships.json, and stop")
    ap.add_argument("--engine-vs-top", metavar="BENCH_JSON", help="only write the Engine vs top 100 comparison to "
                    "data/top_engine.json, from a tools/benchmark_top.py --save file (its 'top' config), and stop")
    a = ap.parse_args()
    if a.page_data:
        return print("Wrote", write_page_data(a.out_dir))
    if a.engine_vs_top:
        return patch_engine_vs_top(a.engine_vs_top, a.out_dir, a.ships)
    src = a.raw or os.path.join(a.out_dir, "top_layouts.json")
    if a.guides and a.raw:
        ap.error("--guides re-uses the saved data: leave out --raw")
    with open(src, encoding="utf-8") as f:
        data = json.load(f)
    with open(a.ships, encoding="utf-8") as f:
        ships_by_id = {s.get("id"): s for s in json.load(f)["ships"]}
    lays = compact(data, ships_by_id)
    ships, nohull = [], 0
    for l in lays:
        s = ships_by_id.get(l["ship_id"])
        if not s:
            nohull += 1
            continue
        ships.append(Ship(l, s["hull"]))
    print(f"{len(ships)} top layouts with a known hull ({nohull} without)")
    updated = data.get("updated") or time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    if a.guides:
        docs = {}
        for k in ("top_analysis", "top_ships"):
            with open(os.path.join(a.out_dir, k + ".json"), encoding="utf-8") as f:
                docs[k] = json.load(f)
        write_guides(a.out_dir, ships, docs["top_analysis"], docs["top_ships"], updated)
        return print(f"Wrote top_rooms.json, top_hulls.json in {a.out_dir}")
    with open(os.path.join(a.out_dir, "top_layouts.json"), "w", encoding="utf-8") as f:
        json.dump({"updated": updated, "fields": ["x", "y", "w", "h", "type", "short", "name"], "layouts": lays},
                  f, ensure_ascii=False, separators=(",", ":"))
    result = analyse(ships)
    result["builds"] = builds(ships)
    result["recommend"] = recommendations(ships)
    result["insights"] = insights(ships)
    result["gates"] = gate_analysis(ships)
    result["patterns"]["gates"] = result["gates"]["patterns"]
    result["crew_access"] = crew_access(ships, result["patterns"])
    result["structure"] = layout_structure(ships)
    result["levels"] = dict(Counter(l.get("ship_level") for l in lays if l.get("ship_level") is not None))
    result["updated"] = updated
    m0 = web_driver.build_module(dict(hull=["x" * 12] * 12, rooms=[], settings={"ARMOR_COUNT": 4}), os.path.join(ROOT, "python", "ship_layout_finder.py"))
    try:
        result["priors"] = m0.top50_priors([{"rooms": [dict(column=x, row=y, width=w, height=h, type=t)
                                                        for x, y, w, h, t, _, _ in l["rooms"]]} for l in lays])
    except SystemExit as e:
        result["priors"] = None
        print("priors skipped:", e)
    if a.calibrate:
        print("Calibrating score weights against the top layouts...")
        perturb = [int(v) for v in a.perturb.split(",") if v.strip()]
        result["calibration"] = calibrate(ships, result["patterns"], a.calibrate, perturb, rounds=a.rounds,
                                          iters=a.iters, polish=max(20, a.iters // 4))
    out = os.path.join(a.out_dir, "top_analysis.json")
    # keep the benchmark and engine vs top 100 (tools/benchmark_top.py --into) of the same top-100 data when only re-analysing
    try:
        with open(out, encoding="utf-8") as f:
            prev = json.load(f)
        for k in ("benchmark", "engine_vs_top"):
            if k in prev and prev.get("updated") == updated:
                result[k] = prev[k]
    except (OSError, ValueError):
        pass
    evt = result.pop("engine_vs_top", None)                 # (an older file still had it inside)
    with open(out, "w", encoding="utf-8") as f:
        json.dump(result, f, ensure_ascii=False, separators=(",", ":"))
    if evt:
        save_engine_vs_top(out, evt)
    drop_stale_engine(out, updated)
    ship_doc = write_ship_measures(a.out_dir, ships, result["patterns"], updated)
    write_guides(a.out_dir, ships, result, ship_doc, updated)
    write_page_data(a.out_dir)
    print(f"Wrote top_layouts.json, top_analysis.json, top_page.json, top_ships.json, top_rooms.json, top_hulls.json in {a.out_dir}")


if __name__ == "__main__":
    main()
