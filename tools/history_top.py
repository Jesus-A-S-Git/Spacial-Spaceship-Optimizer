#!/usr/bin/env python3
"""Top 100 over time: measure every saved snapshot of the top-100 layouts and write data/top_history.json.

The GitHub Action refreshes data/top_layouts.json every two weeks and commits it, so the git history of that file
holds the earlier top 100s. This script reads each committed version (`git show <rev>:data/top_layouts.json`) plus
the working-tree file (the Action runs it after tools/analyze_top.py has written the new layouts, before the
commit), measures each snapshot the same way as the Top 100 page and writes one record per snapshot. The page's
Trends tab draws it (js/analyze.js, loaded when the tab is opened).

    python3 tools/history_top.py                # all snapshots in git + the working tree -> data/top_history.json
    python3 tools/history_top.py --no-git       # only append the working-tree snapshot to the existing file

Snapshots: one per `updated` timestamp; several fetches on the same day (re-runs while the analysis was being
built) keep only the day's last one. Snapshots already in data/top_history.json that git no longer has (a shallow
clone) are kept as they are, so the history only grows. Hull shapes come from the current data/ships.json (hulls do
not change); layouts on a hull it does not know are counted in `ships` but not measured.

Per snapshot (per-ship measures are [mean, median, standard deviation] over the measured ships):
  m        layout measures (tools/analyze_top.py layout_measures without the crew-path group: decks, armor, lifts,
           vents, hull edge, neighbours, gates, hull use) plus room / armor / lift / vent counts and trophies
  cats     [rooms per ship, share of ships with at least one] by room category
  builds   ships per build (tools/analyze_top.py builds: 'Laser build', 'Missile/Hangar hybrid' ...)
  weapons  ships per main weapon (laser, missile, hangar, combat = cannons, boarding)
  hulls    players per hull (ship id)
  designs  room design name -> [ships with it, rooms in all ships]
  players  [rank, name, ship id, trophies, build] of every top player (who entered and left the top 100)
"""
import argparse, json, os, statistics, subprocess, sys, time
from collections import Counter

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)
import analyze_top as A  # noqa: E402

LAYOUTS = "data/top_layouts.json"
# (key, label, kind "n" / "%", group) of the per-ship measures, in the page's order
COUNTS = [
    ("rooms", "Rooms", "n", "counts"), ("armor", "Armor tiles", "n", "counts"),
    ("armor_per_100", "Armor tiles per 100 hull tiles", "n", "counts"), ("lift_columns", "Lift columns", "n", "counts"),
    ("n_vents", "Service vents", "n", "counts"), ("n_hull", "Hull tiles", "n", "counts"),
    ("ship_level", "Ship level", "n", "ladder"), ("trophies", "Trophies", "n", "ladder"),
]
SKIP = {"vents", "lift_cols"}          # (same as the counts above)
MEASURES = COUNTS + [tuple(r) for r in A.EVT_MEASURES if r[3] != "crew" and r[0] not in SKIP]


def git(*args):
    return subprocess.run(["git", *args], cwd=ROOT, capture_output=True, text=True, check=True).stdout


def git_snapshots(log=print):
    """[(rev, commit date, doc)] for every commit that changed data/top_layouts.json, oldest first."""
    try:
        if git("rev-parse", "--is-shallow-repository").strip() == "true":
            log("  (shallow clone: only the commits it has; run `git fetch --unshallow` for the full history)")
        revs = git("log", "--format=%H %cI", "--follow", "--", LAYOUTS).split("\n")
    except (OSError, subprocess.CalledProcessError) as e:
        log(f"  no git history ({e})")
        return []
    out = []
    for line in reversed([r for r in revs if r.strip()]):
        rev, when = line.split()
        try:
            out.append((rev[:7], when, json.loads(git("show", f"{rev}:{LAYOUTS}"))))
        except (subprocess.CalledProcessError, ValueError) as e:
            log(f"  {rev[:7]}: skipped ({e})")
    return out


def snapshot(doc, rev, ships_by_id):
    """One snapshot record (see the module doc) from a top_layouts.json document."""
    lays = A.compact(doc, ships_by_id)
    ships = [A.Ship(l, ships_by_id[l["ship_id"]]["hull"]) for l in lays if l.get("ship_id") in ships_by_id]
    per = {k: [] for k, *_ in MEASURES}
    cats, has = Counter(), Counter()
    designs = {}
    for s in ships:
        L = s.lay
        m = A.layout_measures(s, None, crew=False)
        m.update(rooms=len(s.rooms), armor=len(s.armor), lift_columns=len({x for x, _, _ in s.lifts}),
                 n_vents=len(s.vents), n_hull=len(s.inside),
                 armor_per_100=100 * len(s.armor) / len(s.inside) if s.inside else None,
                 ship_level=L.get("ship_level"), trophies=L.get("trophies"))
        for k in per:
            if m.get(k) is not None:
                per[k].append(float(m[k]))
        c = Counter(r["cat"] for r in s.rooms)
        cats.update(c)
        has.update(c.keys())
        for name, n in Counter(r["name"] for r in s.rooms).items():
            d = designs.setdefault(name, [0, 0, A.cat_for(next(r["type"] for r in s.rooms if r["name"] == name), name)])
            d[0] += 1
            d[1] += n
    n = len(ships)
    b = A.builds(ships) if ships else {"ships": []}
    build_of = {x["rank"]: x["build"] for x in b["ships"]}
    weapons = Counter()
    for x in b["ships"]:
        w = A.weapon_pair(x["offense"])[0]
        weapons[w or "none"] += 1
    r4 = lambda v: round(v, 4)
    tro = [l.get("trophies") for l in lays if l.get("trophies") is not None]
    return {
        "updated": doc.get("updated"), "date": str(doc.get("updated") or "")[:10], "rev": rev,
        "ships": len(lays), "measured": n,
        "trophies": [min(tro), statistics.median(tro), max(tro)] if tro else None,
        "m": {k: [r4(statistics.mean(v)), r4(statistics.median(v)), r4(statistics.pstdev(v))] for k, v in per.items() if v},
        "cats": {c: [r4(cats[c] / n), r4(has[c] / n)] for c in sorted(cats)} if n else {},
        "builds": dict(Counter(build_of.values()).most_common()),
        "weapons": dict(weapons.most_common()),
        "hulls": {str(k): v for k, v in Counter(l.get("ship_id") for l in lays).most_common()},
        "designs": {k: v for k, v in sorted(designs.items(), key=lambda kv: -kv[1][0])},
        "players": [[l.get("rank"), l.get("name"), l.get("ship_id"), l.get("trophies"), build_of.get(l.get("rank"))]
                    for l in sorted(lays, key=lambda l: l.get("rank") or 0)],
    }


def one_per_day(snaps):
    """Keep one snapshot per `updated` and, of several on one day, the day's last."""
    by_day = {}
    for s in sorted(snaps, key=lambda s: s["updated"] or ""):
        by_day[s["date"]] = s
    return [by_day[d] for d in sorted(by_day)]


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--out", default=os.path.join(ROOT, "data", "top_history.json"))
    ap.add_argument("--ships", default=os.path.join(ROOT, "data", "ships.json"))
    ap.add_argument("--layouts", default=os.path.join(ROOT, LAYOUTS), help="the current snapshot (working tree)")
    ap.add_argument("--no-git", action="store_true", help="do not read the git history, only add the current snapshot")
    a = ap.parse_args()
    t0 = time.time()
    with open(a.ships, encoding="utf-8") as f:
        ships_by_id = {s.get("id"): s for s in json.load(f)["ships"]}
    try:
        with open(a.out, encoding="utf-8") as f:
            prev = json.load(f)
    except (OSError, ValueError):
        prev = {}
    snaps = {}
    for s in prev.get("snapshots", []):
        snaps[s["updated"]] = s                       # kept unless git or the working tree has it again
    docs = [] if a.no_git else git_snapshots()
    try:
        with open(a.layouts, encoding="utf-8") as f:
            docs.append(("current", None, json.load(f)))
    except (OSError, ValueError) as e:
        print(f"  no current layouts ({e})")
    for rev, _, doc in docs:
        if not doc.get("updated") or not doc.get("layouts"):
            continue
        if rev == "current" and doc["updated"] in snaps and snaps[doc["updated"]].get("rev") != "current":
            continue                                  # (already committed: keep its revision)
        snaps[doc["updated"]] = snapshot(doc, rev, ships_by_id)
    out = one_per_day(snaps.values())
    names = {}
    for sid in {k for s in out for k in s["hulls"]}:
        sh = ships_by_id.get(int(sid)) if sid.isdigit() else None
        names[sid] = sh.get("name") if sh else None
    # hull names the ships list does not have: from the layouts
    for _, _, doc in docs:
        for l in doc.get("layouts", []):
            if not names.get(str(l.get("ship_id"))):
                names[str(l.get("ship_id"))] = l.get("ship_name")
    doc = {
        "updated": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "measures": [list(m) for m in MEASURES],
        "cat_order": A.CATS,
        "hull_names": {k: v for k, v in sorted(names.items()) if v},
        "snapshots": out,
    }
    try:                                              # same snapshots: keep the old time, so the file does not change
        with open(a.out, encoding="utf-8") as f:
            old = json.load(f)
        if {k: v for k, v in old.items() if k != "updated"} == {k: v for k, v in json.loads(json.dumps(doc)).items() if k != "updated"}:
            doc["updated"] = old.get("updated", doc["updated"])
    except (OSError, ValueError):
        pass
    with open(a.out, "w", encoding="utf-8") as f:
        json.dump(doc, f, ensure_ascii=False, separators=(",", ":"))
    print(f"Wrote {a.out}: {len(out)} snapshots ({', '.join(s['date'] for s in out)}) in {time.time() - t0:.1f}s, "
          f"{os.path.getsize(a.out) // 1024} KB")


if __name__ == "__main__":
    main()
