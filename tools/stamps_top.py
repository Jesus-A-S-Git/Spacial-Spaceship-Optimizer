#!/usr/bin/env python3
"""Deck patterns ("stamps") of the top-100 layouts, for the Layout editor's Stamps panel.

Writes data/top_stamps.json. A stamp is a small group of rooms that many top players build the same way:

  row     2 to 4 rooms side by side on one floor row (touching, or with a lift or vent between them)
  lift    the same with a lift at one end (the lift clipped to the rooms' rows)
  belt    a row with a belt of armor right above or below it (the armor is only drawn: the engine places armor)
  block   two rows stacked on each other (left and right edges within a tile), with an armor belt between or not

Rooms are matched by kind of room: reactors, shields and each support room by their category, the weapons
(lasers, missiles, cannons, hangars) as one "weapon" class, so a Laser row and an Ion Cannon row count as the same
pattern. A pattern and its mirror image are the same pattern. Each stamp keeps, per room, the room most players
put there (its category and name), so the editor can reuse a room of the same kind from the room list or add it.
Only patterns that at least MIN_SHIPS different top ships use are kept, the most used ones of each family.

    python3 tools/stamps_top.py                 # data/top_layouts.json + data/ships.json -> data/top_stamps.json
    python3 tools/stamps_top.py --out x.json

Deterministic (sorted inputs, no randomness). Run after tools/analyze_top.py (the GitHub Action does).
"""
import argparse, json, os, sys, time
from collections import Counter, defaultdict

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)
import analyze_top as A  # noqa: E402
from jsonout import write_json  # noqa: E402

WEAPONS = {"laser", "missile", "combat", "hangar"}
MIN_SHIPS = 3
PER_FAMILY = {"row": 8, "lift": 6, "belt": 6, "block": 8}
MAX_RUN = 4           # rooms in a row stamp
MAX_BLOCK_RUN = 3     # rooms per row in a block
BELT_SHARE = 0.6
CALM = {"crew", "noncombat", "resource", "command"}    # rooms crew do not fight from      # armor on at least this share of the row above / below = a belt
LABEL = {"reactor": "Reactor", "shield": "Shield", "weapon": "Weapon", "antiair": "Anti-air", "antimissile": "Engine",
         "antitele": "Anti-teleport", "boarding": "Teleport", "crewsupport": "Crew support", "cloak": "Cloak",
         "shieldsupport": "Shield support", "command": "Command", "booster": "Booster", "utility": "Utility",
         "crew": "Bedroom", "noncombat": "Non-combat", "resource": "Resource", "priority": "Priority"}


def cls_of(cat):
    return "weapon" if cat in WEAPONS else cat


def floor(r):
    return r["y"] + r["h"] - 1


def lift_at(ship, x, y):
    """The lift segment (x, y0, y1) in column x that covers row y, or None."""
    for lx, y0, y1 in ship.lifts:
        if lx == x and y0 <= y <= y1:
            return (lx, y0, y1)
    return None


def runs(ship):
    """Rows of side-by-side rooms: [[room, ...]] per floor row, each sorted left to right. Two rooms are in one run
    when they touch, or when the one column between them is a lift or a vent on their floor row."""
    by_floor = defaultdict(list)
    for r in ship.rooms:
        by_floor[floor(r)].append(r)
    vents = set(ship.vents)
    out = []
    for f in sorted(by_floor):
        row = sorted(by_floor[f], key=lambda r: r["x"])
        cur = [row[0]]
        for a, b in zip(row, row[1:]):
            gap = b["x"] - (a["x"] + a["w"])
            joined = gap == 0 or (gap == 1 and (lift_at(ship, a["x"] + a["w"], f) or (a["x"] + a["w"], f) in vents))
            if joined:
                cur.append(b)
            else:
                out.append(cur)
                cur = [b]
        out.append(cur)
    return out


def piece(ship, rooms, with_lift):
    """A stamp from rooms of one run: rooms, lifts and vents between / beside them, relative to the top-left corner.
    with_lift: also the lift just left or right of the run (else None when there is no such lift)."""
    f = floor(rooms[0])
    x0, x1 = rooms[0]["x"], rooms[-1]["x"] + rooms[-1]["w"] - 1
    y0 = min(r["y"] for r in rooms)
    lifts = []
    if with_lift:
        for side, col in ((-1, x0 - 1), (1, x1 + 1)):
            l = lift_at(ship, col, f)
            if l:
                lifts.append(col)
                if side < 0:
                    x0 -= 1
                else:
                    x1 += 1
                break
        if not lifts:
            return None
    # lifts and vents in the gaps between the rooms
    for a, b in zip(rooms, rooms[1:]):
        col = a["x"] + a["w"]
        if b["x"] - col == 1 and lift_at(ship, col, f):
            lifts.append(col)
    vents = [(vx, vy) for vx, vy in ship.vents if x0 <= vx <= x1 and y0 <= vy <= f]
    return dict(x0=x0, x1=x1, y0=y0, y1=f, rooms=rooms, lift_cols=sorted(set(lifts)), vents=vents)


def belt(ship, x0, x1, y):
    arm = set(ship.armor)
    n = sum((x, y) in arm for x in range(x0, x1 + 1))
    return n >= BELT_SHARE * (x1 - x0 + 1)


def shape(p, ship):
    """(key, detail): key is what makes two stamps the same (mirror images included), detail the concrete rooms in
    the key's order and orientation."""
    X0, Y0, X1, Y1 = p["x0"], p["y0"], p["x1"], p["y1"]
    W = X1 - X0 + 1
    rooms = [(r["x"] - X0, r["y"] - Y0, r["w"], r["h"], cls_of(r["cat"]), r["cat"], r["name"]) for r in p["rooms"]]
    lifts = [(c - X0, 0, Y1 - Y0) for c in p["lift_cols"]]
    vents = [(x - X0, y - Y0) for x, y in p["vents"]]
    armor = [(x - X0, y - Y0) for x, y in ship.armor if X0 <= x <= X1 and Y0 <= y <= Y1]
    best = None
    for mir in (False, True):
        mx = (lambda x, w: W - x - w) if mir else (lambda x, w: x)
        rr = sorted(((mx(x, w), y, w, h, c, cat, nm) for x, y, w, h, c, cat, nm in rooms), key=lambda t: (t[1], t[0]))
        ll = sorted((mx(x, 1), a, b) for x, a, b in lifts)
        vv = sorted((mx(x, 1), y) for x, y in vents)
        aa = sorted((mx(x, 1), y) for x, y in armor)
        key = json.dumps([W, Y1 - Y0 + 1, [t[:5] for t in rr], ll, vv, p.get("tag", "")])
        if best is None or key < best[0]:
            best = (key, dict(w=W, h=Y1 - Y0 + 1, rooms=rr, lifts=ll, vents=vv, armor=aa))
    return best


def candidates(ship):
    """Every stamp-shaped piece of one ship: [(family, piece)]."""
    out = []
    rs = runs(ship)
    for run in rs:
        for n in range(2, MAX_RUN + 1):
            for k in range(0, len(run) - n + 1):
                sub = run[k:k + n]
                p = piece(ship, sub, False)
                out.append(("row", p))
                pl = piece(ship, sub, True)
                if pl:
                    out.append(("lift", pl))
                # an armor belt right above or below the run: the stamp grows by that row
                for dy, tag in ((-1, "belt-above"), (1, "belt-below")):
                    yb = (p["y0"] - 1) if dy < 0 else (p["y1"] + 1)
                    if belt(ship, p["x0"], p["x1"], yb):
                        pb = dict(p, y0=min(p["y0"], yb), y1=max(p["y1"], yb), tag=tag)
                        out.append(("belt", pb))
    # blocks: a run right on top of another, touching or with one belt row between
    subs = []
    for run in rs:
        for n in range(1, MAX_BLOCK_RUN + 1):
            for k in range(0, len(run) - n + 1):
                sub = run[k:k + n]
                subs.append((sub[0]["x"], sub[-1]["x"] + sub[-1]["w"] - 1, min(r["y"] for r in sub), floor(sub[0]), sub))
    # (the two runs' left and right edges may differ by one tile: the block is the box around both)
    subs.sort(key=lambda s: (s[3], s[0], s[1]))
    by_floor = defaultdict(list)
    for s in subs:
        by_floor[s[3]].append(s)
    for lo in subs:
        for gap in (0, 1):
            for hi in by_floor.get(lo[2] - gap - 1, ()):
                if abs(hi[0] - lo[0]) > 1 or abs(hi[1] - lo[1]) > 1 or len(lo[4]) + len(hi[4]) < 3:
                    continue
                x0, x1 = min(hi[0], lo[0]), max(hi[1], lo[1])
                if gap == 1 and not belt(ship, x0, x1, hi[3] + 1):
                    continue
                out.append(("block", dict(x0=x0, x1=x1, y0=hi[2], y1=lo[3], rooms=hi[4] + lo[4], lift_cols=[],
                                          vents=[(vx, vy) for vx, vy in ship.vents if x0 <= vx <= x1 and hi[2] <= vy <= lo[3]],
                                          tag="belt" if gap else "")))
    return out


def name_of(family, st):
    def row_name(rooms):
        c = Counter(LABEL.get(r[4], r[4].title()) for r in rooms)
        order = []
        for r in sorted(rooms, key=lambda r: r[0]):
            lab = LABEL.get(r[4], r[4].title())
            if lab not in order:
                order.append(lab)
        return " + ".join(f"{lab} x{c[lab]}" if c[lab] > 1 else lab for lab in order)
    if family == "block":
        ys = sorted({r[1] + r[3] for r in st["rooms"]})
        top = [r for r in st["rooms"] if r[1] + r[3] == ys[0]]
        bot = [r for r in st["rooms"] if r[1] + r[3] != ys[0]]
        return f"{row_name(top)} over {row_name(bot)}" + (" (armor belt between)" if st["armor"] and st["tag"] == "belt" else "")
    t = row_name(st["rooms"])
    if family == "lift":
        t += " with lift"
    if family == "belt":
        t += " + armor belt " + ("above" if st["tag"] == "belt-above" else "below")
    return t


def mine(ships, log=print):
    found = defaultdict(lambda: dict(ships=set(), details=[], family=None))
    for sh in ships:
        rank = sh.lay["rank"]
        seen = set()
        for family, p in candidates(sh):
            key, det = shape(p, sh)
            key = family + "|" + key
            if key in seen:
                continue
            seen.add(key)
            e = found[key]
            e["family"] = family
            e["ships"].add(rank)
            det["tag"] = p.get("tag", "")
            e["details"].append((rank, det))
    out = []
    for fam, n_keep in PER_FAMILY.items():
        pool = [(k, e) for k, e in found.items() if e["family"] == fam and len(e["ships"]) >= MIN_SHIPS]
        pool.sort(key=lambda ke: (-len(ke[1]["ships"]) * (1 + 0.25 * len(ke[1]["details"][0][1]["rooms"])), ke[0]))
        kept, names, plain = [], set(), 0
        for k, e in pool:
            det = min(e["details"], key=lambda d: d[0])[1]
            nm = name_of(fam, det)
            # one stamp per name (the most used size), and at most one of only bedrooms / resource rooms per family
            calm = all(r[4] in CALM for r in det["rooms"])
            if nm in names or (calm and plain >= 1) or (fam == "block" and calm and len(kept) < n_keep - 1):
                continue
            names.add(nm)
            plain += calm
            kept.append((k, e))
            if len(kept) >= n_keep:
                break
        for k, e in kept:
            dets = sorted(e["details"], key=lambda d: d[0])
            first = dets[0][1]
            rooms = []
            for q, r in enumerate(first["rooms"]):
                pick = Counter((d["rooms"][q][5], d["rooms"][q][6]) for _, d in dets).most_common(1)[0][0]
                rooms.append([r[0], r[1], r[2], r[3], r[4], pick[0], pick[1]])
            # armor: the tiles most of the ships have armored
            arm = Counter(a for _, d in dets for a in d["armor"])
            armor = sorted([list(a) for a, c in arm.items() if c * 2 >= len(dets)])
            st = dict(w=first["w"], h=first["h"], rooms=rooms, lifts=[list(l) for l in first["lifts"]],
                      vents=[list(v) for v in first["vents"]], armor=armor, tag=first["tag"])
            out.append(dict(id=f"{fam}{len([s for s in out if s['family'] == fam]) + 1}", family=fam, name=name_of(fam, st),
                            ships=len(e["ships"]), ranks=sorted(e["ships"])[:6], w=st["w"], h=st["h"],
                            rooms=st["rooms"], lifts=st["lifts"], vents=st["vents"], armor=st["armor"]))
    log(f"  stamps: {len(found)} patterns seen, {len(out)} kept (" + ", ".join(f"{f} {sum(s['family'] == f for s in out)}" for f in PER_FAMILY) + ")")
    return out


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--out", default=os.path.join(ROOT, "data", "top_stamps.json"))
    ap.add_argument("--ships", default=os.path.join(ROOT, "data", "ships.json"))
    ap.add_argument("--layouts", default=os.path.join(ROOT, "data", "top_layouts.json"))
    a = ap.parse_args()
    t0 = time.time()
    with open(a.ships, encoding="utf-8") as f:
        ships_by_id = {s.get("id"): s for s in json.load(f)["ships"]}
    with open(a.layouts, encoding="utf-8") as f:
        lays_doc = json.load(f)
    lays = A.compact(lays_doc, ships_by_id)
    ships = [A.Ship(l, ships_by_id[l["ship_id"]]["hull"]) for l in lays if l.get("ship_id") in ships_by_id]
    ships.sort(key=lambda s: s.lay["rank"])
    stamps = mine(ships)
    doc = {"data_updated": lays_doc.get("updated"), "ships": len(ships), "fields": ["dx", "dy", "w", "h", "class", "cat", "name"],
           "stamps": stamps}
    kb = write_json(a.out, doc)
    print(f"Wrote {os.path.basename(a.out)} ({kb} KB, {len(stamps)} stamps) in {time.time() - t0:.1f}s")


if __name__ == "__main__":
    main()
