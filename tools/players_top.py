#!/usr/bin/env python3
"""Player pages, alliances and the site search index for the Top 100 page: writes data/top_players.json.

js/analyzeplayers.js draws the Players and Alliances tabs from it, and js/search.js (the search box in the header of
every page) reads its names. Per part:

  players    every current top-100 player: rank, trophies, alliance, hull, build, layout type; rank and trophies in
             every snapshot (the git history of data/top_layouts.json, as tools/history_top.py reads it, plus the
             players lists already in data/top_history.json); the layout timeline (what changed between two
             snapshots in a row, with the room diff, so the page can draw before / after); the room mix next to the
             typical mix of the same hull; the three closest layouts in the top 100 (layout-type measures).
  hulls      per hull flown in the top 100: players, most common build, median rooms per category.
  alliances  alliances with top-100 players: members, rank spread, hulls, builds, layout types; and whether members
             lay out their ships more alike than players of different alliances (shuffle test, also one that only
             shuffles players on the same hull, since alliance mates often fly the same hull).
  rooms      room designs in the top 100 (for the search box).

data/top_timeline.json holds the details of the timeline (loaded when a player card opens): per player, one entry per
timeline entry with the changes in words (ch) and, when the page can draw it, the room diff: rooms as
[x, y, w, h, design index], tiles flat [x, y, x, y ...].

    python3 tools/players_top.py              # git history + data/top_layouts.json -> data/top_players.json, top_timeline.json
    python3 tools/players_top.py --no-git     # only the current layouts (no timeline, history from top_history)

Run after tools/layout_types_top.py (the GitHub Action does; it reads the layout type names from data/top_types.json
when there is one). Deterministic: fixed seeds, sorted inputs.
"""
import argparse, json, math, os, random, statistics, sys, time
from collections import Counter, defaultdict

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)
import analyze_top as A  # noqa: E402
import layout_types_top as LT  # noqa: E402
from jsonout import write_json  # noqa: E402

SHUFFLES = 2000          # alliance label shuffles for the "alike within alliances" test
GROUP_DRAWS = 1000       # random same-size groups per alliance
MIN_ALLIANCE = 3         # alliances with fewer top players get no similarity line of their own
NEAREST = 3
TILE_KEYS = ("a+", "a-", "l+", "l-", "v+", "v-")   # diff tile lists, stored flat: [x0, y0, x1, y1, ...]


def r3(v):
    return None if v is None else round(float(v), 3)


def dist(a, b):
    return math.sqrt(sum((x - y) ** 2 for x, y in zip(a, b)))


# ------------------------------------------------------------------ history and timeline
def rank_history(snaps, hist_doc):
    """name -> [[snapshot index, rank, trophies, ship id]] and the list of snapshot dates (oldest first).
    snaps = [(date, top_layouts doc)]; hist_doc = data/top_history.json (its players lists fill dates git lacks)."""
    by_date = {}
    for s in (hist_doc or {}).get("snapshots", []):
        if s.get("date") and s.get("players"):
            by_date[s["date"]] = [(p[1], p[0], p[3], p[2]) for p in s["players"]]
    for day, doc in snaps:
        by_date[day] = [(l.get("name"), l.get("rank"), l.get("trophies"), l.get("ship_id")) for l in doc.get("layouts", [])]
    dates = sorted(by_date)
    out = defaultdict(list)
    for i, d in enumerate(dates):
        for name, rank, tro, sid in by_date[d]:
            if name is not None:
                out[name].append([i, rank, tro, sid])
    return dict(out), dates


def timelines(snaps, ships_by_id):
    """name -> [entry] per pair of snapshots in a row that the player is in, oldest first. Entry: i (index of the
    pair's first snapshot in `snaps`), kind (same / small / rework / rebuild / hull), r and t (rank and trophies
    before, after), h (hulls), ch (the changes in words), d (room diff, same hull only; both moved to
    top_timeline.json, the entry keeps nc = the number of changes) and chain: true when the
    page can draw the layouts of this pair by undoing the diffs from the current layout back (the player is in
    every later snapshot on the same hull)."""
    comp = [(day, {l["name"]: l for l in A.compact(doc, ships_by_id)}) for day, doc in snaps]
    out = defaultdict(list)
    for i in range(1, len(comp)):
        L0, L1 = comp[i - 1][1], comp[i][1]
        for name in sorted(set(L0) & set(L1)):
            a, b = L0[name], L1[name]
            e = {"i": i - 1, "r": [a["rank"], b["rank"]], "t": [a.get("trophies"), b.get("trophies")]}
            if a["ship_id"] != b["ship_id"]:
                e.update(kind="hull", h=[a["ship_id"], b["ship_id"]], ch=[["Changed hull", f"{a.get('ship_name')} to {b.get('ship_name')}"]])
            else:
                d = LT.diff_layouts(a["rooms"], b["rooms"])
                e["h"] = [b["ship_id"]]
                if not any(d.values()):
                    e.update(kind="same", ch=[])
                else:
                    ch = LT.describe_diff(d, (LT.lift_columns(a["rooms"]), LT.lift_columns(b["rooms"])))
                    n_rooms = sum(1 for r in b["rooms"] if r[4] not in LT.STRUCT_TYPES and r[4] != "Wall")
                    e.update(kind=LT.change_kind(ch, n_rooms), ch=[list(c) for c in ch], d=d)
            out[name].append(e)
    last = len(comp) - 1
    for name, es in out.items():
        # chain: walking back from the latest snapshot, every pair joins the next one and keeps the hull
        want, ok = last - 1, True
        for e in reversed(es):
            ok = ok and e["i"] == want and e["kind"] != "hull"
            e["chain"] = ok
            want = e["i"] - 1
    return dict(out)


# ------------------------------------------------------------------ build vs hull
def mix_of(ship, cats):
    c = Counter(r["cat"] for r in ship.rooms)
    return [c.get(k, 0) for k in cats]


def med(v):
    return r3(statistics.median(v)) if v else None


def hull_table(ships, builds, cats):
    """ship id -> {name, players, ranks, build, builds, med (median rooms per category), armor, lifts, vents}."""
    by = defaultdict(list)
    for s in ships:
        by[s.lay["ship_id"]].append(s)
    out = {}
    for sid, ss in sorted(by.items(), key=lambda kv: (-len(kv[1]), str(kv[0]))):
        bc = Counter(builds.get(s.lay["rank"]) for s in ss if builds.get(s.lay["rank"]))
        mixes = [mix_of(s, cats) for s in ss]
        out[str(sid)] = {
            "name": ss[0].lay.get("ship_name"), "players": len(ss), "ranks": sorted(s.lay["rank"] for s in ss),
            "build": bc.most_common(1)[0][0] if bc else None, "builds": [[b, n] for b, n in bc.most_common()],
            "med": [med([m[j] for m in mixes]) for j in range(len(cats))],
            "armor": med([len(s.armor) for s in ss]), "lifts": med([len({x for x, _, _ in s.lifts}) for s in ss]),
            "vents": med([len(s.vents) for s in ss]),
        }
    return out


# ------------------------------------------------------------------ alliances
def pair_means(Z, groups):
    """(mean distance of pairs in the same group, of pairs in different groups); groups: index -> label or None."""
    w = b = 0.0
    nw = nb = 0
    idx = [i for i in range(len(Z)) if groups[i] is not None]
    for x in range(len(idx)):
        for y in range(x + 1, len(idx)):
            i, j = idx[x], idx[y]
            d = dist(Z[i], Z[j])
            if groups[i] == groups[j]:
                w += d
                nw += 1
            else:
                b += d
                nb += 1
    return (w / nw if nw else None), (b / nb if nb else None)


def shuffle_test(Z, labels, strata=None, shuffles=SHUFFLES, seed=1):
    """Share of label shuffles whose within-group mean distance is as small as the real one (one-sided p, with +1).
    strata: shuffle only among players with the same stratum (same hull). Labels with one member still count as a
    group (they just never make a pair)."""
    D = [[dist(a, b) for b in Z] for a in Z]
    idx = [i for i in range(len(Z)) if labels[i] is not None]

    def within(lab):
        s = n = 0
        by = defaultdict(list)
        for i in idx:
            by[lab[i]].append(i)
        for m in by.values():
            for x in range(len(m)):
                for y in range(x + 1, len(m)):
                    s += D[m[x]][m[y]]
                    n += 1
        return s / n if n else None

    obs = within(labels)
    if obs is None:
        return None, None
    rng = random.Random(seed)
    groups = defaultdict(list)
    for i in idx:
        groups[strata[i] if strata else 0].append(i)
    hits = done = 0
    for _ in range(shuffles):
        lab = list(labels)
        for m in groups.values():
            vals = [labels[i] for i in m]
            rng.shuffle(vals)
            for i, v in zip(m, vals):
                lab[i] = v
        w = within(lab)
        if w is None:
            continue
        done += 1
        hits += w <= obs + 1e-12
    return obs, (hits + 1) / (done + 1)


def group_percentile(Z, members, pool, draws=GROUP_DRAWS, seed=1):
    """Share of random groups of the same size (from pool) whose mean pairwise distance is as small as this group's."""
    if len(members) < 2:
        return None, None
    md = lambda m: statistics.mean(dist(Z[m[x]], Z[m[y]]) for x in range(len(m)) for y in range(x + 1, len(m)))
    obs = md(members)
    rng = random.Random(seed)
    hits = sum(md(rng.sample(pool, len(members))) <= obs + 1e-12 for _ in range(draws))
    return obs, (hits + 1) / (draws + 1)


def alliances(ships, Z, builds, types, rng_seed=1):
    labels = [s.lay.get("alliance") or None for s in ships]
    hulls = [s.lay["ship_id"] for s in ships]
    pool = [i for i, l in enumerate(labels) if l]
    by = defaultdict(list)
    for i, l in enumerate(labels):
        if l:
            by[l].append(i)
    w, b = pair_means(Z, labels)
    obs, p = shuffle_test(Z, labels, seed=rng_seed)
    _, p_hull = shuffle_test(Z, labels, strata=hulls, seed=rng_seed)
    # same hull / same build among pairs inside an alliance and across alliances
    same = {"hull": [0, 0, 0, 0], "build": [0, 0, 0, 0]}        # within same, within pairs, between same, between pairs
    for x in range(len(pool)):
        for y in range(x + 1, len(pool)):
            i, j = pool[x], pool[y]
            k = 0 if labels[i] == labels[j] else 2
            same["hull"][k] += hulls[i] == hulls[j]
            same["hull"][k + 1] += 1
            bi, bj = builds.get(ships[i].lay["rank"]), builds.get(ships[j].lay["rank"])
            same["build"][k] += bi is not None and bi == bj
            same["build"][k + 1] += 1
    share = lambda a, n: r3(a / n) if n else None
    rows = []
    for name, m in sorted(by.items(), key=lambda kv: (-len(kv[1]), min(ships[i].lay["rank"] for i in kv[1]), kv[0])):
        ranks = sorted(ships[i].lay["rank"] for i in m)
        tro = [ships[i].lay.get("trophies") for i in m if ships[i].lay.get("trophies") is not None]
        row = {"name": name, "n": len(m), "ranks": ranks, "best": ranks[0], "median": med(ranks), "worst": ranks[-1],
               "iqr": [r3(A.q3(ranks)[0]), r3(A.q3(ranks)[2])], "trophies": med(tro),
               "hulls": [[h, n] for h, n in Counter(hulls[i] for i in m).most_common()],
               "builds": [[bb, n] for bb, n in Counter(builds.get(ships[i].lay["rank"]) for i in m if builds.get(ships[i].lay["rank"])).most_common()],
               "types": [[t, n] for t, n in Counter(types.get(ships[i].lay["rank"]) for i in m if types.get(ships[i].lay["rank"]) is not None).most_common()]}
        if len(m) >= MIN_ALLIANCE:
            d, pc = group_percentile(Z, m, pool, seed=rng_seed + len(rows))
            row.update(within=r3(d), p=r3(pc),
                       same_hull=r3(sum(hulls[m[x]] == hulls[m[y]] for x in range(len(m)) for y in range(x + 1, len(m))) / (len(m) * (len(m) - 1) / 2)))
        rows.append(row)
    return {
        "players": len(pool), "alliances": len(by), "with2": sum(1 for m in by.values() if len(m) >= 2),
        "within": r3(w), "between": r3(b), "p": r3(p), "p_hull": r3(p_hull), "shuffles": SHUFFLES, "draws": GROUP_DRAWS,
        "same_hull": [share(*same["hull"][:2]), share(*same["hull"][2:])],
        "same_build": [share(*same["build"][:2]), share(*same["build"][2:])],
        "min_size": MIN_ALLIANCE, "list": rows,
    }


# ------------------------------------------------------------------ main
def build(lays_doc, ships_by_id, snaps, hist_doc=None, types_doc=None, builds_doc=None, log=print):
    lays = A.compact(lays_doc, ships_by_id)
    ships = [A.Ship(l, ships_by_id[l["ship_id"]]["hull"]) for l in lays if l.get("ship_id") in ships_by_id]
    ships.sort(key=lambda s: s.lay["rank"])
    if builds_doc is None:
        builds_doc = A.builds(ships) if ships else {"ships": []}
    builds = {x["rank"]: x["build"] for x in builds_doc.get("ships", [])}
    labels = {x["rank"]: x.get("label") for x in builds_doc.get("ships", [])}
    types, type_names = {}, {}
    for g in ((types_doc or {}).get("types") or {}).get("groups", []):
        type_names[str(g["id"])] = g["name"]
        for r in g.get("members", []):
            types[r] = g["id"]
    feats = [LT.ship_features(s)["f"] for s in ships] if ships else []
    _, _, Z = LT.standardise(feats) if feats else (None, None, [])
    cats = [c for c in A.CATS if any(r["cat"] == c for s in ships for r in s.rooms)]
    hist, dates = rank_history(snaps, hist_doc)
    tl = timelines(snaps, ships_by_id) if len(snaps) > 1 else {}
    snap_i = {d: dates.index(d) for d, _ in snaps if d in dates}
    players, diffs, designs_t = [], {}, {}

    def dkey(r):
        t = (r[4], r[5], r[6])
        if t not in designs_t:
            designs_t[t] = len(designs_t)
        return list(r[:4]) + [designs_t[t]]

    def timeline_of(name):
        es, ds = [], []
        for e in tl.get(name, []):
            e = dict(e)
            e["i"] = snap_i.get(snaps[e["i"]][0], e["i"])       # index into `snapshots` (the dates list)
            d, ch = e.pop("d", None), e.pop("ch")
            e["nc"] = len(ch)
            x = {"ch": ch}
            if d and e["chain"]:
                x.update(rm=[dkey(r) for r in d["rm"]], add=[dkey(r) for r in d["add"]],
                         **{k: [c for t in d[k] for c in t] for k in TILE_KEYS})
            ds.append(x)
            es.append(e)
        if ds:
            diffs[name] = ds
        return es
    idx = {s.lay["rank"]: i for i, s in enumerate(ships)}
    for L in sorted(lays, key=lambda l: l.get("rank") or 0):
        rec = {"n": L["name"], "r": L["rank"], "t": L.get("trophies"), "a": L.get("alliance") or "", "h": L["ship_id"],
               "lv": L.get("ship_level"), "b": builds.get(L["rank"]), "bl": labels.get(L["rank"]), "ty": types.get(L["rank"]),
               "hist": hist.get(L["name"], []), "tl": timeline_of(L["name"])}
        i = idx.get(L["rank"])
        if i is not None:                           # (a hull data/ships.json does not know: no measures)
            s = ships[i]
            near = sorted((dist(Z[i], Z[j]), ships[j].lay["rank"]) for j in range(len(ships)) if j != i)[:NEAREST]
            rec.update(mix=mix_of(s, cats), armor=len(s.armor), lifts=len({x for x, _, _ in s.lifts}), vents=len(s.vents),
                       near=[[r, r3(d)] for d, r in near])
        players.append(rec)
    measured = [p for p in players if "mix" in p]
    hulls = hull_table(ships, builds, cats)
    all_mix = [p["mix"] for p in measured]
    top_med = {"med": [med([m[j] for m in all_mix]) for j in range(len(cats))],
               "armor": med([p["armor"] for p in measured]), "lifts": med([p["lifts"] for p in measured]),
               "vents": med([p["vents"] for p in measured])}
    al = alliances(ships, Z, builds, types) if ships else None
    if al:
        log(f"  alliances: {al['alliances']} ({al['with2']} with 2+ top players); layout distance within {al['within']} vs "
            f"between {al['between']}, shuffle p {al['p']}, same-hull shuffle p {al['p_hull']}")
    designs = Counter()
    dcat = {}
    for s in ships:
        for name in {r["name"] for r in s.rooms}:
            designs[name] += 1
        for r in s.rooms:
            dcat.setdefault(r["name"], r["cat"])
    log(f"  players: {len(players)}, {len(dates)} snapshots, {sum(len(p['tl']) for p in players)} timeline entries")
    return {
        "data_updated": lays_doc.get("updated"), "snapshots": dates, "cats": cats,
        "type_names": type_names, "top": top_med, "hulls": hulls, "alliances": al,
        "rooms": [[n, dcat[n], c] for n, c in sorted(designs.items(), key=lambda kv: (-kv[1], kv[0]))],
        "players": players,
    }, {"data_updated": lays_doc.get("updated"), "designs": [list(t) for t in designs_t], "diffs": diffs}


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--out", default=os.path.join(ROOT, "data", "top_players.json"))
    ap.add_argument("--ships", default=os.path.join(ROOT, "data", "ships.json"))
    ap.add_argument("--layouts", default=os.path.join(ROOT, "data", "top_layouts.json"))
    ap.add_argument("--no-git", action="store_true", help="only the current layouts: no layout timeline")
    a = ap.parse_args()
    t0 = time.time()
    with open(a.ships, encoding="utf-8") as f:
        ships_by_id = {s.get("id"): s for s in json.load(f)["ships"]}
    with open(a.layouts, encoding="utf-8") as f:
        lays_doc = json.load(f)

    def opt(name):
        try:
            with open(os.path.join(ROOT, "data", name), encoding="utf-8") as f:
                return json.load(f)
        except (OSError, ValueError):
            return None
    an = opt("top_analysis.json")
    snaps = LT.snapshot_docs(a.no_git, a.layouts)
    doc, tl = build(lays_doc, ships_by_id, snaps, opt("top_history.json"), opt("top_types.json"), (an or {}).get("builds"))
    tl_out = os.path.join(os.path.dirname(a.out), "top_timeline.json")
    print(f"Wrote {os.path.basename(a.out)} ({write_json(a.out, doc)} KB) and top_timeline.json "
          f"({write_json(tl_out, tl)} KB) in {time.time() - t0:.1f}s")


if __name__ == "__main__":
    main()
