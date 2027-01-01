#!/usr/bin/env python3
"""Room list planner, "What changed" digest and Score vs rank for the Top 100 page (three of its tabs).

Writes, from the files the other top-100 tools made:

  data/top_planner.json  Room list planner: per hull (all its players, and per rank bracket) every room design its
                         players run, how many players run it and how many copies each runs; the "typical" room list
                         (the median number of rooms of each room type, given to the designs most players run, then
                         fitted to the room tiles the hull's players really use) and variants (the typical list of
                         each build flown on the hull, and the real list closest to all the others).
  data/top_digest.json   What changed: the latest refresh against the one before it (data/top_history.json and
  data/top_digest.md     data/top_changes.json): new players in the top 100, biggest rank moves, hulls gaining and
                         losing players, rooms and builds trending, notable layout reworks. The .md is the same
                         summary as plain markdown, ready to post.
  data/top_score_rank.json  Score vs rank: the engine's score of every real top layout (the same score the optimizer
                         maximises, with the Engine vs top 100 settings), against rank and trophies: Spearman's rank
                         correlation with a permutation test, over all ships and within hulls flown by 4+ players.

    python3 tools/insights_top.py                  # all three
    python3 tools/insights_top.py --only digest    # planner, digest, score (comma separated)

Run after tools/history_top.py, tools/layout_types_top.py and tools/loadouts_top.py (the GitHub Action does).
Deterministic: sorted inputs, fixed permutation seed (PYTHONHASHSEED=0 as for the other tools).
"""
import argparse, json, math, os, statistics, sys, time
from collections import Counter, defaultdict

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(ROOT, "python"))
import analyze_top as A  # noqa: E402
import loadouts_top as L  # noqa: E402

BRACKETS = L.BRACKETS
PERMS = 5000
MIN_HULL_PLAYERS = 4            # Score vs rank: hulls with fewer players are left out of the within-hull test
FILL_SHARE = 0.25               # the typical list is filled up only with copies at least this share of players run


def r3(v):
    return None if v is None else round(float(v), 3)


def median_count(v):
    """Median of whole counts, rounded half up (two players with 1 and 2 copies: 2)."""
    return int(math.floor(statistics.median(v) + 0.5)) if v else 0


# ------------------------------------------------------------------ room list planner
def design_key(r):
    return (A.base_name(r["name"]) or r["cat"], r["cat"], r["w"], r["h"])


def ship_counts(s):
    """{design key: copies} of one top ship, and its structure: (armor tiles, lift tiles, vents, room tiles)."""
    c = Counter(design_key(r) for r in s.rooms)
    lift_tiles = sum(b - a + 1 for _, a, b in s.lifts)
    return c, (len(s.armor), lift_tiles, len(s.vents), sum(r["w"] * r["h"] for r in s.rooms))


def typical_list(group, hull_tiles=None):
    """The typical room list of a group of ships [(counts, struct)], fitted to the room tiles they really use.

    1. Per room type (laser, reactor, crew ...), the median number of rooms over the group.
    2. Those rooms go to the type's designs one copy at a time, each copy to the design the most players run at least
       that many of (so a type's median of 3 on a hull where most run 2 Photon Phasers and some a Plasma Discharger
       becomes 2 + 1).
    3. Fitted to the tiles: more room tiles than any of these players uses (or than the hull has once the median
       armor, lift tiles and vents are on it): copies are taken off the designs the
       fewest players run at that count; fewer than the group's median: copies at least FILL_SHARE of the players
       run are added while they fit.
    Returns ({key: count}, room tiles of the list, the tile budget)."""
    n = len(group)
    keys = sorted({k for c, _ in group for k in c})
    used = [st[3] for _, st in group]
    budget = max(used)                                          # the most any of these players fits on the hull
    if hull_tiles:                                              # ... and room for the median armor, lifts and vents
        budget = min(budget, hull_tiles - sum(median_count([st[i] for _, st in group]) for i in range(3)))
    target = min(budget, statistics.median(used))
    share = lambda k, cnt: sum(1 for c, _ in group if c.get(k, 0) >= cnt) / n   # players with at least cnt copies
    typ = {k: 0 for k in keys}
    for cat in sorted({k[1] for k in keys}):
        mine = [k for k in keys if k[1] == cat]
        for _ in range(median_count([sum(c.get(k, 0) for k in mine) for c, _ in group])):
            k = max(mine, key=lambda k: (share(k, typ[k] + 1), sum(c.get(k, 0) for c, _ in group), k))
            typ[k] += 1
    area = lambda k: k[2] * k[3]
    tiles = lambda: sum(area(k) * v for k, v in typ.items())
    while tiles() > budget:
        k = min((k for k in typ if typ[k] > 0), key=lambda k: (share(k, typ[k]), -area(k), k))
        typ[k] -= 1
    while tiles() < target:
        cands = [k for k in keys if share(k, typ[k] + 1) >= FILL_SHARE and tiles() + area(k) <= budget]
        if not cands:
            break
        k = max(cands, key=lambda k: (share(k, typ[k] + 1), area(k), k))
        typ[k] += 1
    return {k: v for k, v in typ.items() if v > 0}, tiles(), budget


def list_diff(a, b, idx):
    """[[design, change]] from room list a to b (+ = b has more), biggest changes first."""
    d = [[idx[k], b.get(k, 0) - a.get(k, 0)] for k in sorted(set(a) | set(b)) if b.get(k, 0) != a.get(k, 0)]
    return sorted(d, key=lambda x: (-abs(x[1]), x[0]))


def dist(a, b):
    return sum(abs(a.get(k, 0) - b.get(k, 0)) for k in set(a) | set(b))


def variants(members, group, typ, idx, build_of, hull_tiles=None, max_n=4):
    """The most common alternatives to the typical list: the typical list of each build flown by 2+ of the group's
    players (when they fly more than one build), and the real list closest to all the others (the medoid)."""
    out = []
    by_build = defaultdict(list)
    for s, g in zip(members, group):
        by_build[build_of.get(s.lay["rank"], "Other")].append((s, g))
    if len(by_build) > 1:
        for b, items in sorted(by_build.items(), key=lambda kv: (-len(kv[1]), kv[1][0][0].lay["rank"])):
            if len(items) < 2:
                continue
            t, tiles, _ = typical_list([g for _, g in items], hull_tiles)
            if t == typ:
                continue
            out.append(dict(kind="build", label=b, players=len(items), ranks=[s.lay["rank"] for s, _ in items], tiles=tiles,
                            rooms=sorted(([idx[k], v] for k, v in t.items()), key=lambda r: r[0]), diff=list_diff(typ, t, idx)))
            if len(out) >= max_n - 1:
                break
    if len(group) >= 3:
        i = min(range(len(group)), key=lambda i: (sum(dist(group[i][0], g[0]) for g in group), members[i].lay["rank"]))
        c, st = group[i]
        s = members[i]
        out.append(dict(kind="player", label=f"#{s.lay['rank']} {s.lay.get('name', '')}", players=1, ranks=[s.lay["rank"]], tiles=st[3], armor=st[0],
                        rooms=sorted(([idx[k], v] for k, v in c.items()), key=lambda r: r[0]), diff=list_diff(typ, c, idx)))
    return out


def plan_group(members, idx, build_of, hull_tiles=None):
    """One hull x rank bracket: the rows (every design), the typical list, variants and the players."""
    group = [ship_counts(s) for s in members]
    keys = sorted({k for c, _ in group for k in c})
    typ, tiles, budget = typical_list(group, hull_tiles)
    n = len(group)
    rows = []
    for k in keys:
        counts = [c.get(k, 0) for c, _ in group]
        rows.append([idx[k], sum(1 for x in counts if x), r3(statistics.median(counts)), typ.get(k, 0), [list(d) for d in sorted(Counter(counts).items())]])
    rows.sort(key=lambda r: (-r[1], -r[3], r[0]))
    players = [[s.lay["rank"], s.lay.get("name", ""), dist(c, typ), build_of.get(s.lay["rank"], "")] for s, (c, _) in zip(members, group)]
    return dict(n=n, ranks=sorted(s.lay["rank"] for s in members), rows=rows,
                typical=sorted(([idx[k], v] for k, v in typ.items()), key=lambda r: r[0]), tiles=tiles, budget=budget,
                median_tiles=r3(statistics.median(st[3] for _, st in group)), armor=median_count([st[0] for _, st in group]),
                lifts=median_count([st[1] for _, st in group]), vents=median_count([st[2] for _, st in group]),
                variants=variants(members, group, typ, idx, build_of, hull_tiles), players=players)


def planner(lays, ships_by_id, build_of=None):
    build_of = build_of or {}
    by_hull = defaultdict(list)
    for l in sorted(lays, key=lambda l: l["rank"]):
        sh = ships_by_id.get(l["ship_id"])
        if sh and sh.get("hull"):
            by_hull[l["ship_id"]].append(A.Ship(l, sh["hull"]))
    designs = sorted({design_key(r) for ss in by_hull.values() for s in ss for r in s.rooms})
    idx = {k: i for i, k in enumerate(designs)}
    hulls = []
    for sid, ss in sorted(by_hull.items(), key=lambda kv: (-len(kv[1]), kv[1][0].lay["rank"])):
        hull_tiles = sum(1 for row in ss[0].hull for c in row if c != ".")
        groups = {"all": plan_group(ss, idx, build_of, hull_tiles)}
        for lo, hi in BRACKETS:
            mem = [s for s in ss if lo <= s.lay["rank"] <= hi]
            if mem:
                groups[f"{lo}-{hi}"] = plan_group(mem, idx, build_of, hull_tiles)
        hulls.append(dict(ship_id=sid, name=ss[0].lay["ship_name"], players=len(ss), hull_tiles=hull_tiles, groups=groups))
    return dict(ships=sum(len(v) for v in by_hull.values()), brackets=[f"{lo}-{hi}" for lo, hi in BRACKETS],
                designs=[list(k) for k in designs], design_fields=["name", "cat", "w", "h"],
                row_fields=["design", "players", "median", "typical", "dist"],
                player_fields=["rank", "name", "rooms_off_typical", "build"], hulls=hulls)


# ------------------------------------------------------------------ digest
def digest(history, changes, max_n=10):
    """The latest snapshot against the previous one. None when there are fewer than two snapshots."""
    snaps = history.get("snapshots") or []
    if len(snaps) < 2:
        return None
    a, b = snaps[-2], snaps[-1]
    names = dict(history.get("hull_names") or {})
    names.update((changes or {}).get("hull_names") or {})
    hname = lambda h: names.get(str(h), f"hull {h}")
    pa = {p[1]: p for p in a.get("players") or []}
    pb = {p[1]: p for p in b.get("players") or []}
    entered = sorted((p for n, p in pb.items() if n not in pa), key=lambda p: p[0])
    left = sorted((p for n, p in pa.items() if n not in pb), key=lambda p: p[0])
    moves = sorted(([n, pa[n][0], pb[n][0], pb[n][2]] for n in pb if n in pa), key=lambda m: (m[2] - m[1], m[2]))
    up = [m for m in moves if m[2] < m[1]][:max_n]
    down = sorted((m for m in moves if m[2] > m[1]), key=lambda m: (m[1] - m[2], m[2]))[:max_n]
    ha, hb = a.get("hulls") or {}, b.get("hulls") or {}
    hulls = [[int(h), hname(h), ha.get(h, 0), hb.get(h, 0)] for h in sorted(set(ha) | set(hb), key=int) if ha.get(h, 0) != hb.get(h, 0)]
    hulls.sort(key=lambda r: (-(r[3] - r[2]), -r[3], r[0]))
    da, db = a.get("designs") or {}, b.get("designs") or {}
    na, nb = max(1, a.get("ships") or 1), max(1, b.get("ships") or 1)
    rooms = []
    for d in sorted(set(da) | set(db)):
        sa, sb = (da.get(d) or [0, 0])[0] / na, (db.get(d) or [0, 0])[0] / nb      # share of ships running it
        ca, cb = (da.get(d) or [0, 0])[1] / na, (db.get(d) or [0, 0])[1] / nb      # copies per ship
        if abs(sb - sa) >= 0.03 or abs(cb - ca) >= 0.1:
            rooms.append([d, (db.get(d) or da.get(d))[2], round(sa, 3), round(sb, 3), round(ca, 2), round(cb, 2)])
    rooms.sort(key=lambda r: (-abs(r[3] - r[2]), -abs(r[5] - r[4]), r[0]))
    ba, bb = a.get("builds") or {}, b.get("builds") or {}
    builds = sorted(([k, ba.get(k, 0), bb.get(k, 0)] for k in set(ba) | set(bb) if ba.get(k, 0) != bb.get(k, 0)), key=lambda r: (-abs(r[2] - r[1]), r[0]))
    reworks, pair = [], None
    for p in (changes or {}).get("pairs") or []:
        if p.get("from") == a.get("date") and p.get("to") == b.get("date"):
            pair = p
    if pair:
        for p in pair["players"]:
            if p["kind"] in ("rebuild", "rework", "hull"):
                reworks.append(dict(name=p["n"], kind=p["kind"], ranks=p["r"], hulls=[hname(h) for h in p.get("h") or []],
                                    changes=len(p.get("ch") or []), top=[" ".join(c) for c in (p.get("ch") or [])[:4]]))
        order = {"hull": 0, "rebuild": 1, "rework": 2}
        reworks.sort(key=lambda r: (order[r["kind"]], r["ranks"][1], r["name"]))
    ta, tb = a.get("trophies") or [None] * 3, b.get("trophies") or [None] * 3
    return dict(data_updated=b.get("updated"), dates=[a.get("date"), b.get("date")], ships=[a.get("ships"), b.get("ships")],
                trophies=[ta, tb], entered=[list(p[:4]) + [hname(p[2])] for p in entered],
                left=[list(p[:4]) + [hname(p[2])] for p in left], up=up, down=down, stayed=len(moves),
                gained=[h for h in hulls if h[3] > h[2]][:max_n], lost=sorted((h for h in hulls if h[3] < h[2]), key=lambda r: (r[3] - r[2], r[0]))[:max_n],
                rooms=rooms[:12], builds=builds[:8], reworks=reworks[:12], reworks_n=len(reworks),
                pair=dict(entered=pair["entered"], left=pair["left"], changed_move=pair["changed_move"], same_move=pair["same_move"],
                          changed=len(pair["players"]), same=len(pair["same"])) if pair else None)


def digest_md(d):
    """The digest as plain markdown."""
    if not d:
        return "# Top 100: what changed\n\nOnly one top-100 snapshot so far: nothing to compare yet.\n"
    out = [f"# Top 100: what changed ({d['dates'][0]} to {d['dates'][1]})", ""]
    ta, tb = d["trophies"]
    if ta[0] is not None and tb[0] is not None:
        line = f"Trophies to be in the top 100: {ta[0]:.0f} then {tb[0]:.0f}. Median {ta[1]:.0f} then {tb[1]:.0f}, top {ta[2]:.0f} then {tb[2]:.0f}."
        if tb[1] - ta[1] > 300 or ta[1] - tb[1] > 300:
            line += " (A big jump in trophies usually means a new season started, not that everyone got better.)"
        out += [line, ""]
    out += [f"**{len(d['entered'])} new players** in the top 100, {len(d['left'])} left; {d['stayed']} stayed.", ""]
    if d["entered"]:
        out += ["## New in the top 100", "", "| Rank | Player | Hull | Trophies |", "|---:|---|---|---:|"]
        out += [f"| {p[0]} | {md(p[1])} | {md(p[4])} | {p[3]} |" for p in d["entered"][:15]]
        if len(d["entered"]) > 15:
            out.append(f"| | ...and {len(d['entered']) - 15} more | | |")
        out.append("")
    if d["up"] or d["down"]:
        out += ["## Biggest rank moves", ""]
        out += [f"- {md(m[0])}: #{m[1]} to #{m[2]} (up {m[1] - m[2]})" for m in d["up"][:6]]
        out += [f"- {md(m[0])}: #{m[1]} to #{m[2]} (down {m[2] - m[1]})" for m in d["down"][:4]]
        out.append("")
    if d["gained"] or d["lost"]:
        out += ["## Hulls", ""]
        out += [f"- {md(h[1])}: {h[2]} to {h[3]} players (+{h[3] - h[2]})" for h in d["gained"][:6]]
        out += [f"- {md(h[1])}: {h[2]} to {h[3]} players ({h[3] - h[2]})" for h in d["lost"][:6]]
        out.append("")
    if d["rooms"]:
        out += ["## Rooms trending", "", "Share of top ships that run the room, and copies per ship.", ""]
        for r in d["rooms"][:8]:
            out.append(f"- {md(r[0])}: {r[2] * 100:.0f}% to {r[3] * 100:.0f}% of ships, {r[4]:.2f} to {r[5]:.2f} per ship")
        out.append("")
    if d["builds"]:
        out += ["## Builds", ""] + [f"- {md(b[0])}: {b[1]} to {b[2]} ships" for b in d["builds"][:6]] + [""]
    if d["reworks"]:
        out += ["## Notable layout reworks", ""]
        words = {"hull": "new hull", "rebuild": "rebuilt the layout", "rework": "reworked the layout"}
        for r in d["reworks"][:8]:
            move = f"#{r['ranks'][0]} to #{r['ranks'][1]}" if r["ranks"][0] else f"now #{r['ranks'][1]}"
            out.append(f"- {md(r['name'])} ({move}): {words[r['kind']]}, {r['changes']} change{'' if r['changes'] == 1 else 's'}" + (f": {md('; '.join(r['top'][:3]))}" if r["top"] else ""))
        out.append("")
        p = d["pair"]
        if p:
            out += [f"Players who changed their layout moved a median {abs(p['changed_move']):.0f} places {'up' if p['changed_move'] > 0 else 'down' if p['changed_move'] < 0 else ''}; "
                    f"those who kept it moved {abs(p['same_move']):.0f} {'up' if p['same_move'] > 0 else 'down' if p['same_move'] < 0 else ''}. "
                    "A rank move also depends on everyone else: read it as a hint, not as the effect of the change.".replace("  ", " "), ""]
    out += ["Made by tools/insights_top.py from the PixyShip top-100 data."]
    return "\n".join(out) + "\n"


def md(s):
    """Text safe inside a markdown table or list."""
    return str(s).replace("|", "/").replace("*", "").replace("_", "\\_").replace("`", "'").replace("\n", " ")


# ------------------------------------------------------------------ score vs rank
def engine_scores(lays, ships_by_id, an, style, log=print):
    """[(layout, score, {term: points})] for every top layout the engine can read (score_terms, Engine vs top 100
    settings: the website's defaults with the top style; the player's own armor and vent count)."""
    import benchmark_top as B
    import web_driver
    src = os.path.join(ROOT, "python", "ship_layout_finder.py")
    out = []
    for l in sorted(lays, key=lambda l: l["rank"]):
        sh = ships_by_id.get(l["ship_id"])
        if not sh or not sh.get("hull"):
            continue
        ship = A.Ship(l, sh["hull"])
        settings = dict(B.SITE, ARMOR_COUNT=len(ship.armor), VENT_COUNT=len(ship.vents))
        cfg, rooms = A.ship_cfg(ship, an["patterns"], settings=dict(settings, **style))
        cfg["top50_priors"] = an.get("priors")
        m = web_driver.build_module(cfg, src)
        real = dict(pos=[(r["x"], r["y"]) for r in rooms], lifts=list(ship.lifts), vents=[])
        real["vents"] = A.legal_vents(m, real, ship.vents)
        res = A.score_terms(m, real)
        if not res:
            log(f"  score vs rank: #{l['rank']} skipped (layout not legal in the model)")
            continue
        out.append((l, res[0], res[1], len(ship.rooms)))
    return out


def link_words(rho, p):
    if p >= 0.05:
        return "none", "no clear link"
    side = "higher" if rho > 0 else "lower"
    strength = "weak" if abs(rho) < 0.3 else "moderate" if abs(rho) < 0.5 else "strong"
    return "clear", f"a {strength} link: better-placed ships score {side}"


def within_hull(recs, key, perms):
    """Spearman's rho of score and `key` inside each hull with MIN_HULL_PLAYERS+ players, averaged (weighted by
    players), with a permutation test that shuffles only within hulls."""
    import random
    groups = defaultdict(list)
    for r in recs:
        groups[r["ship_id"]].append(r)
    groups = [g for _, g in sorted(groups.items()) if len(g) >= MIN_HULL_PLAYERS]
    if not groups:
        return None
    def stat(gs):
        tot = sum(len(g) for g in gs)
        return sum(len(g) * L.spearman([r["score"] for r in g], [r[key] for r in g]) for g in gs) / tot
    rho = stat(groups)
    rnd = random.Random(1)
    hits = 0
    for _ in range(perms):
        sh = []
        for g in groups:
            v = [r[key] for r in g]
            rnd.shuffle(v)
            sh.append([dict(r, **{key: x}) for r, x in zip(g, v)])
        hits += abs(stat(sh)) >= abs(rho) - 1e-12
    return dict(rho=r3(rho), p=r3((hits + 1) / (perms + 1)), hulls=len(groups), ships=sum(len(g) for g in groups))


def score_rank(scored, perms=PERMS):
    """Score vs rank and trophies. Rank 1 is the best, so rho is reported for "goodness" (minus the rank): a
    positive rho means better-ranked ships score higher."""
    recs = [dict(rank=l["rank"], name=l.get("name", ""), ship_id=l["ship_id"], hull=l["ship_name"], trophies=l.get("trophies") or 0,
                 score=round(s, 1), per_room=round(s / max(1, nr), 2), rooms=nr, terms={k: round(v, 1) for k, v in t.items()})
            for l, s, t, nr in scored]
    if len(recs) < 5:
        return None
    for r in recs:
        r["good"] = -r["rank"]
    sc = [r["score"] for r in recs]
    rho_r, p_r = L.perm_test([r["good"] for r in recs], sc, perms)
    rho_t, p_t = L.perm_test([r["trophies"] for r in recs], sc, perms)
    rho_pr, p_pr = L.perm_test([r["good"] for r in recs], [r["per_room"] for r in recs], perms)
    wh = within_hull(recs, "good", perms)
    terms = []
    for t in sorted({k for r in recs for k in r["terms"]}):
        v = [r["terms"].get(t, 0.0) for r in recs]
        if max(abs(x) for x in v) < 0.5:
            continue
        rho, p = L.perm_test([r["good"] for r in recs], v, 1000)
        terms.append(dict(term=t, rho=r3(rho), p=r3(p), median=round(statistics.median(v), 1)))
    q = L.bh([t["p"] for t in terms])
    for t, qq in zip(terms, q):
        t["q"] = r3(qq)
    terms.sort(key=lambda t: (t["p"], -abs(t["rho"]), t["term"]))
    # best and worst 10 by score: their median rank (a plain-words check of the correlation)
    by = sorted(recs, key=lambda r: -r["score"])
    k = max(1, len(by) // 10)
    top_rank, bottom_rank = statistics.median(r["rank"] for r in by[:k]), statistics.median(r["rank"] for r in by[-k:])
    words_r, words_w = link_words(rho_r, p_r), (link_words(wh["rho"], wh["p"]) if wh else None)
    any_link = words_r[0] == "clear" or (words_w and words_w[0] == "clear")
    note = ("The engine's score says little about rank: top-100 players with higher scores are not ranked better. "
            "Rank depends on crew, room levels, research and how the player fights, none of which the layout score sees."
            if not any_link else
            "The engine's score goes with rank here, but rank also depends on crew, room levels and research, so read it as a link, not a cause.")
    return dict(ships=len(recs), perms=perms, min_hull_players=MIN_HULL_PLAYERS,
                rank=dict(rho=r3(rho_r), p=r3(p_r), verdict=words_r[0], words=words_r[1]),
                trophies=dict(rho=r3(rho_t), p=r3(p_t), verdict=link_words(rho_t, p_t)[0], words=link_words(rho_t, p_t)[1].replace("better-placed ships", "ships with more trophies")),
                per_room=dict(rho=r3(rho_pr), p=r3(p_pr), verdict=link_words(rho_pr, p_pr)[0]),
                within_hull=dict(wh, verdict=words_w[0], words=words_w[1]) if wh else None,
                best_tenth_rank=top_rank, worst_tenth_rank=bottom_rank, tenth=k, note=note, terms=terms,
                score_q=[r3(x) for x in A.q3(sc)],
                points=[[r["rank"], r["trophies"], r["score"], r["per_room"], r["ship_id"], r["name"], r["rooms"]] for r in recs],
                point_fields=["rank", "trophies", "score", "per_room", "ship_id", "name", "rooms"])


# ------------------------------------------------------------------ main
def load(path, default=None):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return default


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--out-dir", default=os.path.join(ROOT, "data"))
    ap.add_argument("--data-dir", default=os.path.join(ROOT, "data"))
    ap.add_argument("--only", default="planner,digest,score", help="comma separated: planner, digest, score")
    ap.add_argument("--perms", type=int, default=PERMS)
    a = ap.parse_args()
    only = {x.strip() for x in a.only.split(",") if x.strip()}
    t0 = time.time()
    dd = lambda n: os.path.join(a.data_dir, n)
    lays_doc = load(dd("top_layouts.json"), {}) or {}
    lays = lays_doc.get("layouts") or []
    ships_by_id = {s.get("id"): s for s in (load(dd("ships.json"), {}) or {}).get("ships", [])}
    upd = lays_doc.get("updated")
    if "planner" in only and lays:
        an = load(dd("top_analysis.json"), {}) or {}
        build_of = {b["rank"]: b["build"] for b in (an.get("builds") or {}).get("ships", [])}
        doc = planner(lays, ships_by_id, build_of)
        doc["data_updated"] = upd
        kb = L.write_json(os.path.join(a.out_dir, "top_planner.json"), doc)
        print(f"Wrote top_planner.json ({kb} KB): {len(doc['hulls'])} hulls, {len(doc['designs'])} room designs")
    if "digest" in only:
        d = digest(load(dd("top_history.json"), {}) or {}, load(dd("top_changes.json"), {}) or {})
        text = digest_md(d)
        kb = L.write_json(os.path.join(a.out_dir, "top_digest.json"), dict(digest=d, markdown=text))
        with open(os.path.join(a.out_dir, "top_digest.md"), "w", encoding="utf-8") as f:
            f.write(text)
        print(f"Wrote top_digest.json ({kb} KB) and top_digest.md" + (f": {d['dates'][0]} to {d['dates'][1]}" if d else " (one snapshot only)"))
    if "score" in only and lays:
        an = load(dd("top_analysis.json"), {}) or {}
        evt = (load(dd("top_engine.json"), {}) or {}).get("engine_vs_top") or an.get("engine_vs_top") or {}
        style = evt.get("style")
        if not style:
            import web_driver
            probe = web_driver.build_module(dict(hull=["x" * 12] * 12, rooms=[], settings={"ARMOR_COUNT": 4}),
                                            os.path.join(ROOT, "python", "ship_layout_finder.py"))
            style = dict(probe.TOP_STYLE)
        doc = score_rank(engine_scores(lays, ships_by_id, an, style), a.perms)
        if doc:
            doc["data_updated"] = upd
            kb = L.write_json(os.path.join(a.out_dir, "top_score_rank.json"), doc)
            print(f"Wrote top_score_rank.json ({kb} KB): {doc['ships']} ships, rank rho {doc['rank']['rho']} (p {doc['rank']['p']})")
    print(f"Done in {time.time() - t0:.1f}s")


if __name__ == "__main__":
    main()
