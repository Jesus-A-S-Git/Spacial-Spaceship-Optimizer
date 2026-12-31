#!/usr/bin/env python3
"""Layout types, room neighbours, player changes and closest-ship data for the Top 100 page.

Writes data/top_types.json (types, neighbours, ships) and data/top_changes.json (changes); js/analyzetypes.js loads
them when one of the four tabs is first opened:

  types       Layout types: the top layouts grouped (k-means on standardised layout measures) into a few kinds of
              layout, each named in plain words from what sets it apart, with its members, its most typical ship
              (the member closest to the group's centre), where its rooms sit and how rank and trophies differ.
  neighbours  Room neighbours: touching room pairs by room type, against chance. Chance = the same ships with
              their rooms shuffled among rooms of the same size (so the geometry stays real), PERMS times.
  changes     Player changes: per player in two snapshots in a row (the git history of data/top_layouts.json, as
              tools/history_top.py reads it), what changed in the layout (rooms moved, added, removed, replaced,
              armor, lifts, vents) and how the rank moved; the changes most players made.
  ships       Per top ship the same measures the page takes on a pasted layout (js/analyzetypes.js measures it the
              same way; tools/test_layout_types.js checks they match), for "Closest top ship".

    python3 tools/layout_types_top.py              # git history + data/top_layouts.json -> the two files
    python3 tools/layout_types_top.py --no-git     # only the current layouts (no Player changes)

Run after tools/analyze_top.py (the GitHub Action does). Deterministic: fixed seeds, sorted inputs.
"""
import argparse, json, math, os, random, statistics, sys, time
from collections import Counter, defaultdict

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)
import analyze_top as A  # noqa: E402

GX, GY = 8, 5                                    # position maps: the hull's bounding box cut into GX x GY cells
MAP_KINDS = ["priority", "combat", "noncombat", "resource", "armor"]
PERMS = 200                                      # shuffles for the room-neighbour chance model
KS = range(3, 7)                                 # layout types tried; the best silhouette with every group >= MIN_SIZE
MIN_SIZE = 6
# (key, label, kind, phrase when high, phrase when low). kind "p": a position on the hull box, 0 = left / top edge,
# 1 = right / bottom edge (the page shows it as a share of the way across or down).
FEATURES = [
    ("lift_cols", "Lift columns", "n", "many lift columns", "few lift columns"),
    ("armor_100", "Armor tiles per 100 hull tiles", "n", "heavy armor", "light armor"),
    ("armor_belt", "Armor in belts between decks", "%", "armor belts between decks", "few armor belts"),
    ("armor_edge", "Armor on the hull edge", "%", "armor along the hull edge", "little armor on the edge"),
    ("vents", "Service vents", "n", "many service vents", "few service vents"),
    ("same_floor", "Side-by-side rooms on the same floor row", "%", "rooms lined up on shared floors", "staggered floors"),
    ("edge_combat", "Combat room outline on the hull edge", "%", "combat rooms on the hull edge", "combat rooms kept inside"),
    ("combat_x", "Combat rooms: centre, left to right", "p", "combat rooms to the right", "combat rooms to the left"),
    ("combat_y", "Combat rooms: centre, top to bottom", "p", "combat rooms low down", "combat rooms high up"),
    ("combat_spread", "Combat rooms: distance from their centre (share of the hull size)", "%", "combat rooms spread out", "combat rooms packed together"),
    ("priority_x", "Reactors and shields: centre, left to right", "p", "reactors and shields to the right", "reactors and shields to the left"),
    ("priority_y", "Reactors and shields: centre, top to bottom", "p", "reactors and shields low down", "reactors and shields high up"),
    ("noncombat_y", "Non-combat rooms: centre, top to bottom", "p", "non-combat rooms at the bottom", "non-combat rooms on top"),
]
FKEYS = [f[0] for f in FEATURES]
STRUCT_TYPES = {"Armor": "a", "Lift": "l", "Corridor": "v"}


def r4(v):
    return None if v is None else round(float(v), 4)


# ------------------------------------------------------------------ per-ship measures (js/analyzetypes.js: same)
def bbox(inside):
    xs = [x for x, _ in inside]
    ys = [y for _, y in inside]
    return min(xs), min(ys), max(xs) - min(xs) + 1, max(ys) - min(ys) + 1


def placement(s):
    """Centres (tile-weighted) of the combat / priority / non-combat rooms on the hull box, the combat rooms' spread,
    and the position map: per GX x GY cell and per MAP_KINDS kind, tenths of the cell's hull tiles it covers (0-9)."""
    x0, y0, W, H = bbox(s.inside)
    cell = lambda x, y: min(GY - 1, (y - y0) * GY // H) * GX + min(GX - 1, (x - x0) * GX // W)
    hull_n = [0] * (GX * GY)
    for x, y in s.inside:
        hull_n[cell(x, y)] += 1
    cover = {k: [0] * (GX * GY) for k in MAP_KINDS}
    sums = defaultdict(lambda: [0.0, 0.0, 0])
    centres = []
    for r in s.rooms:
        k = r["kind"]
        for yy in range(r["y"], r["y"] + r["h"]):
            for xx in range(r["x"], r["x"] + r["w"]):
                if (xx, yy) in s.inside:
                    cover[k][cell(xx, yy)] += 1
                t = sums[k]
                t[0] += (xx + 0.5 - x0) / W
                t[1] += (yy + 0.5 - y0) / H
                t[2] += 1
        if k == "combat":
            centres.append(((r["x"] + r["w"] / 2 - x0) / W, (r["y"] + r["h"] / 2 - y0) / H))
    for x, y in s.armor:
        if (x, y) in s.inside:
            cover["armor"][cell(x, y)] += 1
    c = lambda k, i: sums[k][i] / sums[k][2] if sums[k][2] else 0.5
    out = {"combat_x": c("combat", 0), "combat_y": c("combat", 1), "priority_x": c("priority", 0),
           "priority_y": c("priority", 1), "noncombat_y": c("noncombat", 1)}
    if centres:
        mx = sum(p[0] for p in centres) / len(centres)
        my = sum(p[1] for p in centres) / len(centres)
        out["combat_spread"] = sum(abs(p[0] - mx) + abs(p[1] - my) for p in centres) / len(centres)
    else:
        out["combat_spread"] = 0.0
    out["map"] = "".join(str(min(9, int(cover[k][i] * 9 / hull_n[i] + 0.5))) if hull_n[i] else "0"
                         for k in MAP_KINDS for i in range(GX * GY))
    return out


def ship_features(s, m=None):
    """{feature: value} (FEATURES), the position map string and the room count per category."""
    m = m if m is not None else A.layout_measures(s, None, crew=False)
    p = placement(s)
    f = {
        "lift_cols": m.get("lift_cols") or 0, "armor_100": 100 * len(s.armor) / len(s.inside) if s.inside else 0,
        "armor_belt": m.get("armor_belt") or 0, "armor_edge": m.get("armor_edge") or 0, "vents": m.get("vents") or 0,
        "same_floor": m.get("same_floor") or 0, "edge_combat": m.get("edge_combat") or 0,
    }
    f.update({k: p[k] for k in FKEYS if k in p})
    return {"f": [float(f[k]) for k in FKEYS], "map": p["map"], "mix": Counter(r["cat"] for r in s.rooms)}


def standardise(rows):
    """Column means and standard deviations (never 0) and the z-scored rows."""
    n, d = len(rows), len(rows[0])
    mean = [sum(r[j] for r in rows) / n for j in range(d)]
    sd = [math.sqrt(sum((r[j] - mean[j]) ** 2 for r in rows) / n) or 1.0 for j in range(d)]
    return mean, sd, [[(r[j] - mean[j]) / sd[j] for j in range(d)] for r in rows]


# ------------------------------------------------------------------ layout types (k-means)
def dist2(a, b):
    return sum((x - y) ** 2 for x, y in zip(a, b))


def kmeans(X, k, seed=1, restarts=30, iters=100):
    """Plain k-means with k-means++ starts; the best of `restarts` runs. -> (labels, centres, inertia)."""
    rnd = random.Random(seed)
    best = None
    for _ in range(restarts):
        C = [X[rnd.randrange(len(X))]]
        while len(C) < k:
            d = [min(dist2(x, c) for c in C) for x in X]
            t, acc = rnd.random() * sum(d), 0.0
            for i, v in enumerate(d):
                acc += v
                if acc >= t:
                    C.append(X[i])
                    break
            else:
                C.append(X[-1])
        lab = None
        for _ in range(iters):
            new = [min(range(k), key=lambda j: dist2(x, C[j])) for x in X]
            if new == lab:
                break
            lab = new
            for j in range(k):
                pts = [x for x, l in zip(X, lab) if l == j]
                if pts:
                    C[j] = [sum(p[i] for p in pts) / len(pts) for i in range(len(X[0]))]
        inertia = sum(dist2(x, C[l]) for x, l in zip(X, lab))
        if best is None or inertia < best[2] - 1e-9:
            best = (lab, [list(c) for c in C], inertia)
    return best


def silhouette(X, lab):
    k = max(lab) + 1
    s = []
    for i, x in enumerate(X):
        by = defaultdict(list)
        for j, y in enumerate(X):
            if i != j:
                by[lab[j]].append(math.sqrt(dist2(x, y)))
        if not by[lab[i]]:
            s.append(0.0)
            continue
        a = sum(by[lab[i]]) / len(by[lab[i]])
        b = min(sum(v) / len(v) for c, v in by.items() if c != lab[i]) if k > 1 else 0
        s.append((b - a) / max(a, b) if max(a, b) else 0.0)
    return sum(s) / len(s)


def name_type(z, taken):
    """Plain-words name from the features furthest from the top-100 average (z = the group's mean z-score)."""
    order = sorted(range(len(z)), key=lambda j: -abs(z[j]))
    traits = [(FEATURES[j][0], z[j], FEATURES[j][3] if z[j] > 0 else FEATURES[j][4]) for j in order if abs(z[j]) >= 0.4]
    if not traits:
        return "Middle-of-the-road layouts", []
    for n in (2, 3, 4):
        name = " and ".join(t[2] for t in traits[:n])
        name = name[0].upper() + name[1:]
        if name not in taken or n >= len(traits):
            break
    return name, traits[:4]


def rank_spread_test(groups, ranks, shuffles=2000, seed=1):
    """Share of random splits (same group sizes) whose median ranks spread at least as far as the real groups'."""
    med = lambda v: statistics.median(v)
    real = max(med(g) for g in groups) - min(med(g) for g in groups)
    rnd = random.Random(seed)
    pool = list(ranks)
    hits = 0
    for _ in range(shuffles):
        rnd.shuffle(pool)
        i, meds = 0, []
        for g in groups:
            meds.append(med(pool[i:i + len(g)]))
            i += len(g)
        hits += max(meds) - min(meds) >= real - 1e-9
    return real, hits / shuffles


def layout_types(ships, feats):
    """The types section: groups, their names, members, typical ship, position maps and rank / trophy numbers."""
    rows = [feats[s.lay["rank"]]["f"] for s in ships]
    mean, sd, Z = standardise(rows)
    tried, best = [], None
    for k in KS:
        lab, C, inertia = kmeans(Z, k, seed=k)
        sizes = Counter(lab)
        sil = silhouette(Z, lab)
        ok = min(sizes.values()) >= MIN_SIZE and len(sizes) == k
        tried.append({"k": k, "silhouette": round(sil, 3), "smallest": min(sizes.values()), "used": False})
        if ok and (best is None or sil > best[3] + 1e-9):
            best = (k, lab, C, sil)
    if best is None:                              # (tiny inputs: everything in one group)
        best = (1, [0] * len(Z), [[0.0] * len(FKEYS)], 0.0)
    k, lab, C, sil = best
    for t in tried:
        t["used"] = t["k"] == k
    groups = []
    for j in range(k):
        mem = [s for s, l in zip(ships, lab) if l == j]
        if not mem:
            continue
        idx = [i for i, l in enumerate(lab) if l == j]
        zc = [sum(Z[i][d] for i in idx) / len(idx) for d in range(len(FKEYS))]
        near = sorted(idx, key=lambda i: (dist2(Z[i], zc), ships[i].lay["rank"]))
        groups.append({"idx": idx, "z": zc, "near": near, "mem": mem})
    groups.sort(key=lambda g: (-len(g["mem"]), min(s.lay["rank"] for s in g["mem"])))
    out, taken = [], set()
    ranks_all = [s.lay["rank"] for s in ships]
    for gi, g in enumerate(groups):
        name, traits = name_type(g["z"], taken)
        taken.add(name)
        rk = sorted(s.lay["rank"] for s in g["mem"])
        tro = [s.lay["trophies"] for s in g["mem"] if s.lay.get("trophies") is not None]
        maps = {}
        for kind_i, kind in enumerate(MAP_KINDS):
            if kind == "resource":
                continue
            cells = [0.0] * (GX * GY)
            for s in g["mem"]:
                mp = feats[s.lay["rank"]]["map"]
                for c in range(GX * GY):
                    cells[c] += int(mp[kind_i * GX * GY + c]) / 9
            maps[kind] = [round(1000 * v / len(g["mem"])) for v in cells]
        mix = Counter()
        for s in g["mem"]:
            mix.update(feats[s.lay["rank"]]["mix"])
        hulls = Counter(s.lay["ship_name"] for s in g["mem"])
        out.append({
            "id": gi, "name": name,
            "traits": [[key, round(z, 2), phrase] for key, z, phrase in traits],
            "z": [round(v, 3) for v in g["z"]],
            "centre": [round(mean[d] + g["z"][d] * sd[d], 4) for d in range(len(FKEYS))],
            "members": rk, "typical": ships[g["near"][0]].lay["rank"],
            "examples": [ships[i].lay["rank"] for i in g["near"][:4]],
            "ships": len(rk), "best_rank": rk[0], "median_rank": statistics.median(rk),
            "top10": sum(r <= 10 for r in rk), "top25": sum(r <= 25 for r in rk),
            "trophies": [min(tro), statistics.median(tro), max(tro)] if tro else None,
            "rooms": {c: round(n / len(rk), 2) for c, n in mix.most_common()},
            "hulls": hulls.most_common(3),
            "maps": maps,
        })
    for t in out:
        for r in t["members"]:
            feats[r]["type"] = t["id"]
    real, p = rank_spread_test([t["members"] for t in out], ranks_all) if len(out) > 1 else (0, 1)
    return {
        "k": k, "silhouette": round(sil, 3), "tried": tried,
        "rank_spread": real, "rank_spread_p": round(p, 3),
        "overall": {"median_rank": statistics.median(ranks_all),
                    "median_trophies": statistics.median([s.lay["trophies"] for s in ships if s.lay.get("trophies") is not None] or [0])},
        "groups": out,
    }


# ------------------------------------------------------------------ room neighbours against chance
def touching_pairs(s):
    """Index pairs (i < j) of rooms of the ship that share an edge."""
    occ = s.occupancy()
    pairs = set()
    for i, r in enumerate(s.rooms):
        for t in A.ring_of(r["x"], r["y"], r["w"], r["h"]):
            j = occ.get(t)
            if j is not None and j != i:
                pairs.add((min(i, j), max(i, j)))
    return sorted(pairs)


def neighbours(ships, perms=PERMS, seed=1):
    """Touching pairs per room-type pair: observed, chance (rooms shuffled among same-size rooms of the ship), how
    often chance reached the observed count, ships with the pair and an example (the ship with the most)."""
    rnd = random.Random(seed)
    obs = Counter()
    per_ship = defaultdict(Counter)
    first = {}
    sims = defaultdict(list)
    plan = []
    for s in sorted(ships, key=lambda s: s.lay["rank"]):
        P = touching_pairs(s)
        cats = [r["cat"] for r in s.rooms]
        groups = defaultdict(list)
        for i, r in enumerate(s.rooms):
            groups[(r["w"], r["h"])].append(i)
        plan.append((P, cats, [g for g in groups.values() if len(g) > 1]))
        rank = s.lay["rank"]
        for i, j in P:
            key = tuple(sorted((cats[i], cats[j])))
            obs[key] += 1
            per_ship[key][rank] += 1
            if (key, rank) not in first:
                ri, rj = s.rooms[i], s.rooms[j]
                first[(key, rank)] = [[ri["x"], ri["y"], ri["w"], ri["h"]], [rj["x"], rj["y"], rj["w"], rj["h"]]]
    for _ in range(perms):
        cnt = Counter()
        for P, cats, groups in plan:
            c = list(cats)
            for g in groups:
                v = [cats[i] for i in g]
                rnd.shuffle(v)
                for i, x in zip(g, v):
                    c[i] = x
            for i, j in P:
                a, b = c[i], c[j]
                cnt[(a, b) if a <= b else (b, a)] += 1
        for key in set(cnt) | set(obs):
            sims[key].append(cnt.get(key, 0))
    for key, v in sims.items():                     # (pairs missing from some shuffles count 0 there)
        v.extend([0] * (perms - len(v)))
    cats_seen = Counter(r["cat"] for s in ships for r in s.rooms)
    order = [c for c in A.CATS if c in cats_seen]
    pairs = []
    for key in sorted(set(obs) | set(sims)):
        o, v = obs.get(key, 0), sims.get(key, [0] * perms)
        e = sum(v) / perms
        if o == 0 and e < 0.5:
            continue
        sd = math.sqrt(sum((x - e) ** 2 for x in v) / perms)
        ex = None
        if per_ship[key]:
            rank = min(per_ship[key], key=lambda r: (-per_ship[key][r], r))
            ex = [rank, per_ship[key][rank]] + first[(key, rank)]
        pairs.append({"a": key[0], "b": key[1], "o": o, "e": round(e, 1), "sd": round(sd, 2),
                      "log2": round(math.log2((o + 1) / (e + 1)), 3),
                      "hi": round(sum(x >= o for x in v) / perms, 3), "lo": round(sum(x <= o for x in v) / perms, 3),
                      "ships": len(per_ship[key]), "ex": ex})
    return {"perms": perms, "cats": order, "rooms": {c: cats_seen[c] for c in order},
            "pairs_total": sum(obs.values()), "pairs": pairs}


# ------------------------------------------------------------------ player changes between snapshots
def split_layout(rooms):
    """Compact room rows -> (Counter of room tuples, armor set, lift-cell set, vent set)."""
    R, S = Counter(), {"a": set(), "l": set(), "v": set()}
    for row in rooms:
        x, y, w, h, typ, short, name = row
        k = STRUCT_TYPES.get(typ) or ("a" if typ == "Wall" else None)
        if k:
            S[k].add((x, y))
        else:
            R[(x, y, w, h, typ, short, name)] += 1
    return R, S["a"], S["l"], S["v"]


def diff_layouts(before, after):
    """What changed from one layout (compact room rows) to the next: rooms gone (rm) and new (add) as full rows,
    armor / lift / vent tiles added and removed. Applying it backwards to `after` gives `before` (undo_diff)."""
    Rb, ab, lb, vb = split_layout(before)
    Ra, aa, la, va = split_layout(after)
    rm, add = Rb - Ra, Ra - Rb
    srt = lambda c: sorted([list(t) for t, n in c.items() for _ in range(n)], key=lambda r: (r[1], r[0], r[6]))
    tiles = lambda s: sorted([list(t) for t in s], key=lambda t: (t[1], t[0]))
    return {"rm": srt(rm), "add": srt(add), "a+": tiles(aa - ab), "a-": tiles(ab - aa),
            "l+": tiles(la - lb), "l-": tiles(lb - la), "v+": tiles(va - vb), "v-": tiles(vb - va)}


def undo_diff(after, d):
    """The layout before the change, from the layout after it and its diff (same room rows, any order)."""
    R, a, l, v = split_layout(after)
    R = R - Counter(tuple(r) for r in d["add"]) + Counter(tuple(r) for r in d["rm"])
    a = (a - {tuple(t) for t in d["a+"]}) | {tuple(t) for t in d["a-"]}
    l = (l - {tuple(t) for t in d["l+"]}) | {tuple(t) for t in d["l-"]}
    v = (v - {tuple(t) for t in d["v+"]}) | {tuple(t) for t in d["v-"]}
    rows = [list(t) for t, n in R.items() for _ in range(n)]
    rows += [[x, y, 1, 1, "Armor", "", "Armor"] for x, y in a] + [[x, y, 1, 1, "Lift", "", "Lift"] for x, y in l]
    rows += [[x, y, 1, 1, "Corridor", "", "Service Vent"] for x, y in v]
    return rows


def describe_diff(d, lift_cols):
    """The diff in plain words: [(label, detail)] - moved (same design elsewhere), replaced (another design on the
    same footprint), added, removed; armor, lift and vent changes. lift_cols = (columns before, after)."""
    rm, add = [list(r) for r in d["rm"]], [list(r) for r in d["add"]]
    out = []
    moved = []
    for r in list(rm):                              # same design elsewhere: moved (nearest new spot first)
        cand = [a for a in add if a[6] == r[6] and a[2:4] == r[2:4]]
        if cand:
            a = min(cand, key=lambda a: (abs(a[0] - r[0]) + abs(a[1] - r[1]), a[1], a[0]))
            moved.append((r, a))
            rm.remove(r)
            add.remove(a)
    for r, a in moved:
        out.append(("Moved " + r[6], f"{r[0]},{r[1]} to {a[0]},{a[1]}"))
    for r in list(rm):                              # another design on the same footprint: replaced
        a = next((a for a in add if a[:4] == r[:4]), None)
        if a:
            out.append((f"Replaced {r[6]} with {a[6]}", f"at {r[0]},{r[1]}"))
            rm.remove(r)
            add.remove(a)
    out += [("Added " + a[6], f"at {a[0]},{a[1]}") for a in add]
    out += [("Removed " + r[6], f"at {r[0]},{r[1]}") for r in rm]
    na, nr = len(d["a+"]), len(d["a-"])
    if na - nr >= 3:
        out.append(("More armor", f"+{na - nr} tiles"))
    elif nr - na >= 3:
        out.append(("Less armor", f"{na - nr} tiles"))
    if min(na, nr) >= 4:
        out.append(("Moved armor", f"{min(na, nr)} tiles moved"))
    elif (na or nr) and abs(na - nr) < 3:
        out.append(("Changed a few armor tiles", f"+{na}, -{nr}"))
    if lift_cols[1] > lift_cols[0]:
        out.append(("Added a lift column", f"{lift_cols[0]} to {lift_cols[1]} columns"))
    elif lift_cols[1] < lift_cols[0]:
        out.append(("Removed a lift column", f"{lift_cols[0]} to {lift_cols[1]} columns"))
    elif d["l+"] or d["l-"]:
        out.append(("Rebuilt lifts", f"{len(d['l+'])} lift tiles added, {len(d['l-'])} removed"))
    nv = len(d["v+"]) - len(d["v-"])
    if nv > 0:
        out.append(("More service vents", f"+{nv}"))
    elif nv < 0:
        out.append(("Fewer service vents", str(nv)))
    elif d["v+"]:
        out.append(("Moved service vents", f"{len(d['v+'])} moved"))
    return out


def change_kind(ch, n_rooms):
    """"small" (1-3 changes), "rebuild" (a third or more of the rooms moved, swapped, added or removed) or "rework"."""
    room_ch = sum(1 for c in ch if c[0].split(" ")[0] in ("Moved", "Replaced", "Added", "Removed")
                  and c[0] not in ("Moved armor", "Moved service vents"))
    if room_ch * 3 >= max(1, n_rooms):
        return "rebuild"
    return "small" if len(ch) <= 3 else "rework"


def lift_columns(rooms):
    return len({r[0] for r in rooms if r[4] == "Lift"})


def snapshot_docs(no_git, layouts_path, log=print):
    """[(date, doc)] one per day (the day's last), oldest first: git history of data/top_layouts.json + the file."""
    docs = []
    if not no_git:
        import history_top as Hs
        docs = [(rev, doc) for rev, _, doc in Hs.git_snapshots(log)]
    try:
        with open(layouts_path, encoding="utf-8") as f:
            docs.append(("current", json.load(f)))
    except (OSError, ValueError) as e:
        log(f"  no current layouts ({e})")
    by_day = {}
    for rev, doc in sorted((d for d in docs if d[1].get("updated") and d[1].get("layouts")), key=lambda d: d[1]["updated"]):
        by_day[doc["updated"][:10]] = doc
    return [(day, by_day[day]) for day in sorted(by_day)]


def player_changes(snaps, ships_by_id, hull_names=None):
    """Per pair of snapshots in a row: every player in both, what changed and the rank move (+ = up)."""
    hull_names = dict(hull_names or {})
    pairs = []
    copied = defaultdict(list)                      # change label -> [(pair index, player, rank move)]
    for pi in range(1, len(snaps)):
        (d0, doc0), (d1, doc1) = snaps[pi - 1], snaps[pi]
        L0 = {l["name"]: l for l in A.compact(doc0, ships_by_id)}
        L1 = {l["name"]: l for l in A.compact(doc1, ships_by_id)}
        for l in list(L0.values()) + list(L1.values()):
            hull_names.setdefault(l["ship_id"], l.get("ship_name"))
        players, same = [], []
        for name in sorted(set(L0) & set(L1), key=lambda n: L1[n]["rank"]):
            a, b = L0[name], L1[name]
            move = a["rank"] - b["rank"]
            rec = {"n": name, "kind": "hull", "r": [a["rank"], b["rank"]], "t": [a.get("trophies"), b.get("trophies")]}
            if a["ship_id"] != b["ship_id"]:
                rec.update(h=[a["ship_id"], b["ship_id"]], ch=[["Changed hull", f"{a.get('ship_name')} to {b.get('ship_name')}"]])
            else:
                d = diff_layouts(a["rooms"], b["rooms"])
                if not any(d.values()):
                    same.append([name, a["rank"], b["rank"]])
                    continue
                ch = describe_diff(d, (lift_columns(a["rooms"]), lift_columns(b["rooms"])))
                n_rooms = sum(1 for r in b["rooms"] if r[4] not in STRUCT_TYPES and r[4] != "Wall")
                rec.update(h=[b["ship_id"]], ch=[list(c) for c in ch], kind=change_kind(ch, n_rooms))
                if pi == len(snaps) - 1:            # the latest pair: the page draws before / after from the current layout
                    rec["d"] = d
            players.append(rec)
            for label in sorted({c[0] for c in rec["ch"]}):
                copied[label].append((pi - 1, name, move))
        moves_c = [p["r"][0] - p["r"][1] for p in players]
        moves_s = [r0 - r1 for _, r0, r1 in same]
        pairs.append({"from": d0, "to": d1, "players": players, "same": same,
                      "entered": len(set(L1) - set(L0)), "left": len(set(L0) - set(L1)),
                      "changed_move": statistics.median(moves_c) if moves_c else None,
                      "same_move": statistics.median(moves_s) if moves_s else None,
                      "changed_up": sum(m > 0 for m in moves_c), "same_up": sum(m > 0 for m in moves_s)})
    top = []
    for label, rows in copied.items():
        players = {n for _, n, _ in rows}
        if len(players) < 2:
            continue
        mv = [m for _, _, m in rows]
        top.append({"label": label, "players": len(players), "times": len(rows), "median_move": statistics.median(mv),
                    "up": sum(m > 0 for m in mv), "down": sum(m < 0 for m in mv),
                    "who": [[pi, n, m] for pi, n, m in sorted(rows, key=lambda r: (-r[2], r[1]))[:8]]})
    top.sort(key=lambda t: (-t["players"], -t["times"], t["label"]))
    return {"snapshots": [d for d, _ in snaps], "pairs": pairs, "copied": top,
            "hull_names": {str(k): v for k, v in sorted(hull_names.items(), key=lambda kv: str(kv[0])) if v}}


# ------------------------------------------------------------------ main
def build(lays_doc, ships_by_id, snaps, log=print):
    lays = A.compact(lays_doc, ships_by_id)
    ships = [A.Ship(l, ships_by_id[l["ship_id"]]["hull"]) for l in lays if l.get("ship_id") in ships_by_id]
    ships.sort(key=lambda s: s.lay["rank"])
    feats = {s.lay["rank"]: ship_features(s) for s in ships}
    mean, sd, _ = standardise([feats[s.lay["rank"]]["f"] for s in ships])
    types = layout_types(ships, feats)
    log(f"  layout types: {types['k']} groups (silhouette {types['silhouette']}): " + "; ".join(f"{g['name']} ({g['ships']})" for g in types["groups"]))
    nb = neighbours(ships)
    log(f"  room neighbours: {nb['pairs_total']} touching pairs, {len(nb['pairs'])} type pairs, {nb['perms']} shuffles")
    ch = player_changes(snaps, ships_by_id) if len(snaps) > 1 else None
    if ch:
        log(f"  player changes: {len(ch['pairs'])} snapshot pairs, {sum(len(p['players']) for p in ch['pairs'])} changed layouts, "
            f"{len(ch['copied'])} changes made by 2+ players")
    cats = nb["cats"]
    return {
        "data_updated": lays_doc.get("updated"),
        "features": [[k, label, kind, hi, lo] for k, label, kind, hi, lo in FEATURES],
        "mean": [r4(v) for v in mean], "sd": [r4(v) for v in sd],
        "grid": [GX, GY], "map_kinds": MAP_KINDS, "cats": cats,
        "ships": {str(r): {"f": [r4(v) for v in x["f"]], "map": x["map"], "mix": [x["mix"].get(c, 0) for c in cats],
                           "type": x.get("type")} for r, x in feats.items()},
        "types": types, "neighbours": nb, "changes": ch,
    }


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


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--out-dir", default=os.path.join(ROOT, "data"))
    ap.add_argument("--ships", default=os.path.join(ROOT, "data", "ships.json"))
    ap.add_argument("--layouts", default=os.path.join(ROOT, "data", "top_layouts.json"))
    ap.add_argument("--no-git", action="store_true", help="only the current layouts: no Player changes")
    a = ap.parse_args()
    t0 = time.time()
    with open(a.ships, encoding="utf-8") as f:
        ships_by_id = {s.get("id"): s for s in json.load(f)["ships"]}
    with open(a.layouts, encoding="utf-8") as f:
        lays_doc = json.load(f)
    snaps = snapshot_docs(a.no_git, a.layouts)
    doc = build(lays_doc, ships_by_id, snaps)
    changes = doc.pop("changes")
    kb = write_json(os.path.join(a.out_dir, "top_types.json"), doc)
    msg = f"Wrote top_types.json ({kb} KB)"
    if changes:
        changes["data_updated"] = doc["data_updated"]
        msg += f", top_changes.json ({write_json(os.path.join(a.out_dir, 'top_changes.json'), changes)} KB)"
    print(f"{msg} in {a.out_dir}, {time.time() - t0:.1f}s")


if __name__ == "__main__":
    main()
