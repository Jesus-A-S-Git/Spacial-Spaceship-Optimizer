"""
Browser driver for ship_layout_finder.py (runs inside Pyodide, but also works in plain CPython).

The original optimizer is NOT modified. It is configured through module-level constants, so this driver:
  1. reads the original source,
  2. injects the settings chosen on the web page just before its "END CONFIG" marker,
  3. executes the patched source as a fresh module,
  4. runs a single-process version of the optimizer's main() loop (population, crossover, learned
     move odds), and
  5. reports progress and results to the page as JSON strings through an `emit` callback.
"""
import json
import os
import tempfile
import random
import sys
import time
import types

MARKER = "# --------------------------------------------------------------- END CONFIG -"

INT_KEYS = {"ARMOR_COUNT", "MAX_EMPTY_RUN", "LIFT_COST", "VENT_COUNT", "VENT_LINK_COST",
            "MIN_LIFTS", "MAX_LIFTS", "START_LIFTS", "PRIORITY_FULL_ARMOR", "ARMOR_BESIDE_NONCOMBAT"}
FLOAT_KEYS = {"PRIORITY_WEIGHT", "W_ARMOR", "W_UNARMORED", "W_PRIORITY_UNARMORED", "W_FLOAT",
              "W_TRAVEL", "W_CORNER", "W_DISC", "CORNER_UNREACHABLE", "W_LIFT", "W_LTOUCH",
              "W_LIFT_BALANCE", "W_LIFT_COUNT", "W_GAP", "W_EMPTY", "W_RUN", "W_ISO", "W_SPREAD",
              "SPREAD_CAP", "W_VENT", "W_ARMOR_UNDER", "PRIORITY_UNDER_MULT", "W_ARMOR_OVER", "W_SIDE", "W_CENTER", "W_PATTERN", "W_SHELL", "W_NC_CLUSTER", "W_LIFT_DENSITY", "W_BOOST", "W_GATE", "W_RES_OFF",
              "W_BONUS_3X2", "W_BONUS_2X2", "W_POCKET", "W_REACH", "W_REACH_MAX", "W_DETOUR", "W_DETOUR_MAX"}
# on/off switches that may also come in "settings" (e.g. benchmark_top.py --set PLACE_BONUS_ROOMS=1); they win
# over the page's place_bonus_rooms / place_bonus_2x2 flags
BOOL_KEYS = {"PLACE_BONUS_ROOMS": "place_bonus_rooms", "PLACE_BONUS_2X2": "place_bonus_2x2"}
# What each booster boosts (measured on the top-100 ships); unknown boosters boost any combat room.
COMBAT_TAGS = ["reactor", "shield", "priority", "laser", "antiair", "missile", "hangar", "antimissile", "antitele",
               "boarding", "crewsupport", "cloak", "shieldsupport", "utility", "combat"]   # command rooms are non-combat
BOOST_TARGETS = {
    "gunnery core": ["laser", "combat"],           # lasers and cannons
    "missile matrix": ["missile"],
    "flight controller": ["hangar"],
    "auxiliary booster": COMBAT_TAGS,
}
# room types the optimizer pulls toward the middle of the combat block (CENTER_GROUPS)
CENTER_CATS = {"antiair"}


# Layouts the clean-up already proved to be local optima for every small hand edit (final_touch finished its
# tweak pass with nothing left to improve), per setup. The page runs rounds in the same worker, so the next round
# skips re-checking them and spends the clean-up time on kick-and-repolish of the best layout instead.
_POLISHED = {}


def _setup_key(cfg):
    return hash(json.dumps({k: v for k, v in cfg.items() if k not in ("search", "seed_states", "templates")}, sort_keys=True))


def _state_key(st):
    return (tuple(map(tuple, st["pos"])), tuple(map(tuple, st["lifts"])), tuple(map(tuple, st["vents"])))


class _Stop(Exception):
    """Raised from the progress hook when the time limit is reached."""


def _num(v, name):
    if isinstance(v, bool) or not isinstance(v, (int, float)):
        raise ValueError(f"Setting {name} must be a number.")
    return v


def _rooms(lst, name, with_symbol=False):
    out = []
    for row in lst:
        if with_symbol:
            n, s, w, h, c = row
            out.append((str(n), str(s), int(w), int(h), int(c)))
        else:
            w, h, c = row[:3]
            out.append((int(w), int(h), int(c)))
    return out


def build_injection(cfg):
    hull = [str(r).strip() for r in cfg["hull"] if str(r).strip()]
    if not hull or len({len(r) for r in hull}) != 1 or any(set(r) - {"x", ".", "r"} for r in hull):
        raise ValueError("Invalid hull: use equal-length rows containing only 'x' (inside), 'r' (resource space) and '.' (outside).")
    if not any("x" in r or "r" in r for r in hull):
        raise ValueError("Invalid hull: at least one 'x' tile is required.")
    lines = [f"HULL = {hull!r}"]
    for key, val in cfg.get("settings", {}).items():
        if key in INT_KEYS:
            lines.append(f"{key} = {int(_num(val, key))}")
        elif key in FLOAT_KEYS:
            lines.append(f"{key} = {float(_num(val, key))}")
    pr = cfg.get("priority_range")
    if pr:
        lines.append(f"PRIORITY_ARMOR_RANGE = ({int(pr[0])}, {int(pr[1])})")
    cr = cfg.get("combat_range")
    if cr:
        lines.append(f"COMBAT_ARMOR_RANGE = ({int(cr[0])}, {int(cr[1])})")
    sets = cfg.get("settings", {})
    for key, flag in BOOL_KEYS.items():
        lines.append(f"{key} = {bool(sets.get(key, cfg.get(flag, True)))}")
    lines.append(f"FILL_GAPS_ARMOR = {bool(sets.get('FILL_GAPS_ARMOR', cfg.get('fill_gaps_armor', False)))}")
    lines.append(f"WALK_NONCOMBAT = {bool(cfg.get('walk_noncombat', False))}")
    lines.append(f"VENT_GAME_LINKS = {bool(cfg.get('vent_game_links', False))}")
    lines.append(f"CONNECT_ALL = {bool(cfg.get('connect_all', False))}")
    if "rooms" in cfg:
        groups, meta = categorized_rooms(cfg["rooms"])
    else:                                       # older page: separate tables per kind
        groups = dict(priority=_rooms(cfg.get('priority_rooms', []), 'priority'),
                      combat=_rooms(cfg.get('combat_rooms', []), 'combat'),
                      noncombat=_rooms(cfg.get('noncombat_rooms', []), 'noncombat', True),
                      resource=_rooms(cfg.get('resource_rooms', []), 'resource', True))
        meta = None
    lines.append(f"PRIORITY_ROOMS = {groups['priority']!r}")
    lines.append(f"COMBAT_ROOMS = {groups['combat']!r}")
    lines.append(f"CENTER_GROUPS = {groups.get('center', [])!r}")
    lines.append(f"NONCOMBAT_ROOMS = {groups['noncombat']!r}")
    lines.append(f"RESOURCE_ROOMS = {groups['resource']!r}")
    lines.append(f"RESOURCE_ANYWHERE = {bool(cfg.get('resource_anywhere', True))}")
    if meta is not None:
        lines.append(f"ROOM_TAGS = {[md['cat'] for md in meta]!r}")
        boosts = []
        for md in meta:
            if md["cat"] != "booster":
                boosts.append([])
                continue
            key = md["name"].lower()
            boosts.append(next((t for n, t in BOOST_TARGETS.items() if n in key), COMBAT_TAGS))
        if any(boosts):
            lines.append(f"ROOM_BOOSTS = {boosts!r}")
        gates = [gate_kind(md["name"]) if md["cat"] == "antitele" else "" for md in meta]
        if any(gates):
            lines.append(f"ROOM_GATES = {gates!r}")
    priors = cfg.get("top50_priors")
    if priors and isinstance(priors, dict) and "edge_pref" in priors:
        # the optimizer reads its top-50 numbers from a file at import time: hand them over as one
        fd, path = tempfile.mkstemp(prefix="top100_priors_", suffix=".json")
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(priors, f)
        lines.append(f"TOP50_FILE = {path!r}")
    pat = cfg.get("patterns") or {}
    adj = {str(k): float(v) for k, v in (pat.get("adj") or {}).items()}
    edge = {str(k): float(v) for k, v in (pat.get("edge") or {}).items()}
    lines.append(f"TAG_ADJ = {adj!r}")
    lines.append(f"TAG_EDGE = {edge!r}")
    gp = {str(k): float(v) for k, v in (pat.get("gates") or {}).items()}
    lines.append(f"GATE_PATTERNS = {gp!r}")
    return "\n".join(lines), meta


def gate_kind(name):
    """Anti-teleport room -> 'interdictor' / 'security' (gate patterns, optimizer section 16), else ''.
    Same rule as tools/analyze_top.py gate_kind."""
    n = str(name or "").lower()
    if "interdictor" in n:
        return "interdictor"
    if "security gate" in n:
        return "security"
    return ""


KINDS = ("priority", "combat", "noncombat", "resource")
# symbols for non-combat / resource rows: upper case, never one the optimizer reserves (A L V P x . # ~)
NC_SYMBOLS = "XBCDEFGHIJKMNOQRSTUWYZ!$%&*+=?@^<>:;'\"(){}[]|/\\,_`"


def _armor_range(v, label):
    """'' / None = use the default sweet spot; '4-6' or [4, 6] = this room's own range."""
    if v in (None, "", "auto"):
        return None
    if isinstance(v, str):
        parts = v.replace(" ", "").replace("to", "-").split("-")
        if len(parts) != 2:
            raise ValueError(f"{label}: armor sweet spot must look like 4-6 (or be left empty).")
        v = parts
    try:
        lo, hi = int(v[0]), int(v[1])
    except (TypeError, ValueError, IndexError):
        raise ValueError(f"{label}: armor sweet spot must look like 4-6 (or be left empty).")
    if not 0 <= lo <= hi:
        raise ValueError(f"{label}: armor sweet spot needs low <= high.")
    return (lo, hi)


def categorized_rooms(rows):
    """Turn the page's room list (name, category, kind, size, count, armor) into the optimizer's room
    groups, one group per row, and return per-room labels in the order the optimizer builds ROOMS."""
    groups = {k: [] for k in KINDS}
    groups["center"] = []
    order = {k: [] for k in KINDS}
    syms = iter(NC_SYMBOLS)
    for i, row in enumerate(rows):
        kind = row.get("kind")
        if kind not in KINDS:
            raise ValueError(f"Room row {i + 1}: unknown room kind {kind!r}.")
        name = str(row.get("name") or row.get("catLabel") or "Room").strip()[:40]
        w, h, c = int(row.get("w", 0)), int(row.get("h", 0)), int(row.get("count", 0))
        if c <= 0:
            continue
        if w <= 0 or h <= 0:
            raise ValueError(f"{name}: width and height must be at least 1.")
        if kind == "combat" and str(row.get("cat")) in CENTER_CATS:
            groups["center"].append(len(groups["combat"]))      # index of the group about to be added
        if kind in ("priority", "combat"):
            rg = _armor_range(row.get("armor"), name)
            groups[kind].append((w, h, c) + ((rg,) if rg else ()))
        else:
            try:
                sym = next(syms)
            except StopIteration:
                raise ValueError(f"Too many non-combat / resource room rows (at most {len(NC_SYMBOLS)}).")
            groups[kind].append((name, sym, w, h, c))
        info = dict(name=name, short=str(row.get("short") or "")[:4], cat=str(row.get("cat", kind)), catLabel=str(row.get("catLabel", kind)), kind=kind)
        order[kind].extend(dict(info, n=j + 1, of=c) for j in range(c))
    meta = order["priority"] + order["combat"] + order["noncombat"] + order["resource"]
    return groups, meta


def build_module(cfg, source_path):
    with open(source_path, "r", encoding="utf-8") as f:
        src = f.read()
    if MARKER not in src:
        raise RuntimeError("Optimizer source has no END CONFIG marker; cannot inject settings.")
    # multiprocessing is not available in the browser and the single-process driver never uses it
    src = src.replace("from multiprocessing import Pool, Value", "Pool = Value = None")
    injection, meta = build_injection(cfg)
    # all settings on the marker's own line, so line numbers in tracebacks and profiles match the file
    src = src.replace(MARKER, "; ".join(injection.split("\n")) + "  " + MARKER, 1)
    sys.argv = ["ship_layout_finder.py"]     # the optimizer reads --hull/--top50 from argv at import time
    mod = types.ModuleType("ship_layout_finder")
    mod.__dict__["__file__"] = "ship_layout_finder.py"
    try:
        exec(compile(src, "ship_layout_finder.py", "exec"), mod.__dict__)
    except SystemExit as e:           # the optimizer reports bad config with SystemExit(message)
        raise ValueError(str(e.args[0]) if e.args else "Invalid configuration")
    need = sum(rm[2] * rm[3] for rm in mod.ROOMS) + mod.ARMOR_COUNT
    if need > len(mod.ALL_TILES):
        raise ValueError(f"Hull has {len(mod.ALL_TILES)} tiles but the rooms ({need - mod.ARMOR_COUNT}) plus "
                         f"armor ({mod.ARMOR_COUNT}) need at least {need}. Use a bigger hull or fewer rooms/armor.")
    if meta is not None and len(meta) != mod.NR:
        raise RuntimeError(f"Room bookkeeping mismatch ({len(meta)} labels for {mod.NR} rooms).")
    mod.ROOM_META = meta
    if mod.MIN_LIFTS > mod.MAX_LIFTS:
        raise ValueError("Min lifts cannot exceed max lifts.")
    return mod


def layout_json(m, res):
    score, g, info = res
    final_score = score
    # The search scored this layout without the output-only extras (2x2 bonus rooms, per-room bonus reward).
    # Redo it with them for what is shown; `score` stays the search's score (ranking, benchmarks), and
    # `final_score` is the shown layout's score. Older engines have no `final` argument.
    if "final" in m.finalize.__code__.co_varnames:
        fin = m.finalize(info["state"], final=True)
        if fin:
            final_score, g, info = fin
    st = info["state"]
    touch = info["touch"]
    rooms = []
    for r, (x, y) in enumerate(st["pos"]):
        n, sym, w, h, _, comb = m.ROOMS[r]
        rg = m.ARMOR_RANGES[r]
        meta = getattr(m, "ROOM_META", None)
        extra = {}
        if meta:
            md = meta[r]
            n = md["name"] + (f" #{md['n']}" if md["of"] > 1 else "")
            extra = dict(center=r in getattr(m, "CENTER_IDX", ()), label=md["name"], short=md.get("short", ""), cat=md["cat"], catLabel=md["catLabel"], kind=md["kind"])
        rooms.append(dict(extra, name=n, sym=sym, w=w, h=h, x=x, y=y, combat=bool(comb),
                          priority=r in m.PRIORITY_SET,
                          armor=touch.get(r, 0) if comb else None,
                          range=list(rg) if rg else None))
    for rm in rooms[m.NC:]:
        rm["resource"] = False
    for r in getattr(m, "RES_IDX", ()):
        rooms[r]["resource"] = True
    # filler bonus rooms (3x2 and, where a 3x2 no longer fits, 2x2), named by size
    bonus = [dict(name=f"Bonus Room {w}x{h}", sym=s, w=w, h=h, x=x, y=y) for n, s, w, h, x, y, c in info["out"][m.NR:]]
    legend = dict(m.SYMBOLS)
    legend.update(m.NONCOMBAT_SYMBOLS)
    stats = dict(
        armor_tiles=len(info["armor"]) - info.get("extra_armor", 0), armor_wanted=int(m.ARMOR_COUNT),
        extra_armor=info.get("extra_armor", 0), empty_pockets=info.get("pockets", 0),
        reach_avg=info.get("reach_avg", 0.0), reach_max=info.get("reach_max", 0.0),
        detour_avg=info.get("detour_avg", 0.0), detour_max=info.get("detour_max", 0.0),
        reach_worst_room=(rooms[info["reach_worst"]]["name"] if info.get("reach_worst") is not None else None), weighted_touchpoints=info["arm_sum"],
        avg_travel=info["avg"], corner_travel_max=info["cmax"], corner_travel_avg=info["cavg"],
        unreachable_pairs=info["unreach"], corridor_tiles=info["corridor"],
        weak_lift_columns=info["lift_pen"], lift_tiles_touching_nothing=info["lift_touch_bad"],
        lifts=len(st["lifts"]), lift_usage={str(k): v for k, v in info["lift_usage"].items()},
        lift_imbalance=info["lift_balance_pen"], unused_open_tiles=info["empty_unused"],
        long_run_excess=info["long_extra"], isolation_violations=info["iso"],
        priority_spread=info["spread"], vents=len(st["vents"]), vents_unlinked=info["vent_pen"],
        armor_touching_no_room=info["floating"], combat_rooms_without_armor=info["unarmored_rooms"],
        priority_rooms_without_armor=info["unarmored_priority"],
        pattern=info.get("pattern", 0.0), boosted_rooms=info.get("boosted", 0), gate_score=info.get("gate", 0.0),
        sweet_spot_shortfall=info["range_under"], sweet_spot_excess=info["range_over"],
        center_rooms=len(getattr(m, "CENTER_IDX", ())), center_distance=info.get("center_dist", 0.0),
        resource_rooms_off_resource=info.get("res_off", 0),     # in rooms, by share of tiles off 'r' (2 of 6 = 0.33)
        resource_tiles_on_ordinary=sum(m.ROOMS[r][2] * m.ROOMS[r][3] - _res_tiles(m, st["pos"][r][0], st["pos"][r][1], m.ROOMS[r][2], m.ROOMS[r][3])
                                       for r in getattr(m, "RES_IDX", ())) if getattr(m, "RES_TILES", None) else 0,
        bonus_3x2=sum(1 for b in bonus if (b["w"], b["h"]) == (3, 2)), bonus_2x2=sum(1 for b in bonus if (b["w"], b["h"]) == (2, 2)),
    )
    res_tiles = sorted([list(t) for t in getattr(m, "RES_TILES", ())], key=lambda t: (t[1], t[0]))
    cp = info.get("center_point") if getattr(m, "CENTER_IDX", None) else None
    state = dict(pos=[list(p) for p in st["pos"]], lifts=[list(l) for l in st["lifts"]], vents=[list(v) for v in st["vents"]])
    return dict(score=score, final_score=final_score, width=m.W, height=m.H, state=state, combat_center=list(cp) if cp else None, resource_tiles=res_tiles, grid=["".join(row) for row in g],
                rooms=rooms, bonus=bonus, lifts=[list(l) for l in st["lifts"]],
                vents=[list(v) for v in st["vents"]], armor=sorted([list(t) for t in info["armor"]], key=lambda t: (t[1], t[0])),
                legend=legend, stats=stats)


def deck_state(m, rng, period, offset, nlifts):
    """A starting layout built like top ships: 2-high decks with a free row between them (where armor goes,
    touching rooms above and below), priority/combat rooms on the middle decks, non-combat rooms on the
    outer ones, lift columns reserved first. Rooms that do not fit a deck go anywhere, then get shoved legal."""
    H, W = m.H, m.W
    rows = [y for y in range(H) if any(m.free_tile(x, y) for x in range(W))]
    if not rows:
        return None
    top, bot = rows[0], rows[-1]
    mid = (top + bot) / 2
    decks = [y for y in range(top + 1, bot + 1) if (y - top - offset) % period == 0]
    occ, lifts = set(), []
    xs = [x for x in range(W) if any(m.free_tile(x, y) for y in range(H))]
    for k in range(nlifts):
        x = xs[min(len(xs) - 1, int((k + 1) * len(xs) / (nlifts + 1)))] + rng.randint(-2, 2)
        run = []
        for y in range(top, bot + 1):
            if m.free_tile(x, y):
                run.append(y)
            elif run:
                break
        if len(run) >= 2:
            lifts.append((x, run[0], run[-1]))
            occ.update((x, y) for y in run)
    pos = [None] * m.NR
    pri = {r: 0 if r in m.PRIORITY_SET else (1 if r < m.NC else 2) for r in range(m.NR)}
    order = sorted(range(m.NR), key=lambda r: (m.ROOMS[r][3] != 2, pri[r], -m.ROOMS[r][2], rng.random()))

    def fits(r, x, y):
        w, h = m.ROOMS[r][2], m.ROOMS[r][3]
        return m.rect_ok(x, y, w, h, r) and not any((xx, yy) in occ for yy in range(y, y + h) for xx in range(x, x + w))

    def put(r, x, y):
        pos[r] = (x, y)
        occ.update((xx, yy) for yy in range(y, y + m.ROOMS[r][3]) for xx in range(x, x + m.ROOMS[r][2]))
    res_first = bool(getattr(m, "RES_TILES", None)) and hasattr(m, "on_resource")
    for r in order:
        w, h = m.ROOMS[r][2], m.ROOMS[r][3]
        if res_first and r in m.RES_IDX:              # resource rooms: resource space ('r' tiles) first
            spots = [(_res_tiles(m, x, y, w, h), -y, -x) for y in range(H - h + 1) for x in range(W - w + 1) if fits(r, x, y)]
            spots = [c for c in spots if c[0] > 0]    # wholly on 'r' tiles, else the spot covering the most of them
            if spots:
                c = max(spots)
                put(r, -c[2], -c[1])
                continue
        if h == 2:
            placed = False
            for d in sorted(decks, key=lambda d: abs(d - mid) * (1 if pri[r] < 2 else -1) + rng.random() * 0.5):
                for x in range(W - w + 1):
                    if fits(r, x, d - 1):
                        put(r, x, d - 1)
                        placed = True
                        break
                if placed:
                    break
            if placed:
                continue
        spots = [(x, y) for y in range(H - h + 1) for x in range(W - w + 1) if fits(r, x, y)]
        if spots:
            spots.sort(key=lambda t: abs(t[1] + h / 2 - mid) * (1 if pri[r] < 2 else -1))
            put(r, *spots[0])
        # else: left for the free-space fill below
    placed = {r for r in range(m.NR) if pos[r] is not None}
    base = m.init_state(rng)                           # any legal positions for rooms not yet placed
    st = dict(pos=[pos[r] if pos[r] is not None else base["pos"][r] for r in range(m.NR)],
              lifts=lifts[: m.MAX_LIFTS], vents=[])
    if len(st["lifts"]) < m.MIN_LIFTS:
        st["lifts"] = list(base["lifts"])
    # rooms that found no deck spot go into free space; if one does not fit, give up a placed room
    # (non-combat first) and try again - the same fill used for top-player layouts
    release = sorted(placed, key=lambda r: (-pri[r], -m.ROOMS[r][2] * m.ROOMS[r][3]))
    for _ in range(len(release) + 1):
        if _fill_free(m, st, placed):
            st = m.trim_lifts(st)
            return st if st and m.occupancy(st) is not None else None
        if not release:
            break
        placed.discard(release.pop(0))
    return None


def belt_deck_state(m, rng, nbelts, nlifts):
    """A starting layout built like top ships, with every deck reachable: the hull's rows are cut into 2-high decks
    with `nbelts` single armor rows ("belts") between the middle decks (top ships leave one row between two decks
    about half the time and none the other half, and almost all of that row is armor), lift columns are chosen
    where they reach the most decks, and the rooms of each deck are packed side by side starting at a lift, so
    crew walk along the deck floor from the lift to every room (a gap in a floor row would cut the rooms beyond
    it off). Combat rooms go on the middle decks (armor in a belt then touches a combat room above and below),
    non-combat rooms on the outer ones. None when the rooms do not all fit."""
    H, W = m.H, m.W
    rows = [y for y in range(H) if any(m.free_tile(x, y) for x in range(W))]
    if not rows:
        return None
    top, bot = rows[0], rows[-1]
    n = bot - top + 1
    ndeck = (n - nbelts) // 2
    if ndeck < 2 or nbelts > ndeck - 1 or nbelts < 0:
        return None
    spare = n - nbelts - 2 * ndeck
    gaps = set(sorted(range(ndeck - 1), key=lambda i: abs(i - (ndeck - 2) / 2) + rng.random() * 0.6)[:nbelts])
    y = top + (spare if rng.random() < 0.5 else 0)
    floors, belts = [], set()
    for i in range(ndeck):
        floors.append(y + 1)
        if i in gaps:
            belts.add(y + 2)
        y += 2 + (1 if i in gaps else 0)
    mid = (top + bot) / 2
    pos = [None] * m.NR
    occ = set()

    def put(r, x, yy):
        pos[r] = (x, yy)
        occ.update((xx, y2) for y2 in range(yy, yy + m.ROOMS[r][3]) for xx in range(x, x + m.ROOMS[r][2]))
    if getattr(m, "RES_TILES", None) and hasattr(m, "on_resource"):
        for r in sorted(m.RES_IDX, key=lambda r: -m.ROOMS[r][2] * m.ROOMS[r][3]):
            w, h = m.ROOMS[r][2], m.ROOMS[r][3]
            spots = [(_res_tiles(m, x, y, w, h), -y, -x) for y in range(H - h + 1) for x in range(W - w + 1)
                     if m.rect_ok(x, y, w, h, r) and not any((xx, yy) in occ for yy in range(y, y + h) for xx in range(x, x + w))]
            spots = [c for c in spots if c[0] > 0]
            if spots:
                c = max(spots)
                put(r, -c[2], -c[1])
    # lift columns: near evenly spaced targets, where one straight run of free tiles reaches the most decks
    free = lambda x, yy: m.free_tile(x, yy) and (x, yy) not in occ
    xs = [x for x in range(W) if any(m.free_tile(x, yy) for yy in range(H))]
    lifts = []
    for k in range(nlifts):
        target = xs[0] + (k + 1) * (xs[-1] - xs[0]) / (nlifts + 1) + rng.uniform(-3, 3)
        top_c = None
        for x in xs:
            if any(abs(x - lx) <= 2 for lx, _, _ in lifts):
                continue
            y0 = None
            for yy in range(top, bot + 2):
                if yy <= bot and free(x, yy):
                    y0 = yy if y0 is None else y0
                    continue
                if y0 is not None:
                    served = [f for f in floors if y0 <= f < yy and (free(x - 1, f) or free(x + 1, f))]
                    if len(served) >= 2:
                        key = (len(served), -abs(x - target))
                        if top_c is None or key > top_c[0]:
                            top_c = (key, (x, served[0] - 1 if served[0] - 1 >= y0 else served[0], served[-1]))
                y0 = None
        if top_c is None:
            continue
        x, a, b = top_c[1]
        lifts.append((x, a, b))
        occ.update((x, yy) for yy in range(a, b + 1))
    if len(lifts) < max(1, m.MIN_LIFTS):
        return None
    lcols = {(x, yy) for x, a, b in lifts for yy in range(a, b + 1)}
    # rooms one by one, each beside the walkway (a lift, or the floor of a room already on that deck) on a deck
    # floor, so every deck floor is one walkway from a lift; tall rooms first (a 3-high room on a deck takes the
    # belt row above it), then combat rooms nearest the middle decks, non-combat rooms on the outer ones
    pri = {r: 0 if r in m.PRIORITY_SET else (1 if r < m.NC else 2) for r in range(m.NR)}
    walkway = set(lcols)
    fset = set(floors)
    todo = [r for r in range(m.NR) if pos[r] is None]
    todo.sort(key=lambda r: (m.ROOMS[r][3] == 2, pri[r], -m.ROOMS[r][2] * m.ROOMS[r][3] + rng.random() * 1.5))
    for r in todo:
        w, h = m.ROOMS[r][2], m.ROOMS[r][3]
        best = None
        for f in range(top + h - 1, bot + 1):
            yy = f - h + 1
            on_deck = f in fset
            for x in range(W - w + 1):
                beside = (x - 1, f) in walkway or (x + w, f) in walkway
                if best is not None and best[0] < (0 if beside else 1, 0 if on_deck else 1):
                    continue
                if not m.rect_ok(x, yy, w, h, r) or any((xx, y2) in occ for y2 in range(yy, yy + h) for xx in range(x, x + w)):
                    continue
                # beside the walkway first (stays connected), then on a deck floor (keeps the belts free)
                # combat rooms where a belt runs above and below them (priority rooms first), non-combat rooms
                # where none does
                nb_ = (yy - 1 in belts) + (f + 1 in belts)
                key = (0 if beside else 1, 0 if on_deck else 1,
                       (-nb_ if pri[r] < 2 else nb_) * 4 + abs(f - mid) * (1 if pri[r] < 2 else -1) + rng.random() * 0.8)
                if best is None or key < best[0]:
                    best = (key, x, yy)
        if best is not None:
            put(r, best[1], best[2])
            walkway.update((xx, best[2] + h - 1) for xx in range(best[1], best[1] + w))
    if any(p is None for p in pos):
        return None                  # the rooms do not all fit this deck structure (fewer belts may)
    st = m.trim_lifts(dict(pos=pos, lifts=lifts[: m.MAX_LIFTS], vents=[]))
    return st if st and m.occupancy(st) is not None else None


def belt_deck_states(m, rng, want=4, tries=16):
    """Deck-structured starts (belt_deck_state) with a number of belts that suits the armor count: about as many
    belt rows as the armor fills, one more or one less."""
    rows = [y for y in range(m.H) if any(m.free_tile(x, y) for x in range(m.W))]
    if not rows:
        return []
    n = rows[-1] - rows[0] + 1
    width = len(m.ALL_TILES) / max(1, n)
    nb0 = max(1, int(round(m.ARMOR_COUNT / max(1.0, 0.8 * width))))
    out = []
    nbs = [v for v in (nb0, nb0 - 1, nb0 + 1, nb0 - 2, nb0 + 2, nb0 - 3) if v >= 1]   # (no belt at all: armor only on the edges)
    for i in range(tries):
        if len(out) >= want:
            break
        nb = nbs[(i // 2) % len(nbs)] if not out else nbs[i % 3]
        nl = max(m.MIN_LIFTS, min(m.MAX_LIFTS, 2 if i % 3 != 2 else 1))
        try:
            st = belt_deck_state(m, rng, nb, nl)
        except Exception:
            st = None
        if st:
            out.append(st)
    return out


def deck_states(m, rng, want=4, tries=18):
    out = belt_deck_states(m, rng, want)
    for i in range(tries):
        if len(out) >= want:
            break
        try:
            st = deck_state(m, rng, 3, i % 3, max(m.MIN_LIFTS, 1) + (i // 3) % 2)
        except Exception:
            st = None
        if st:
            out.append(st)
    return out


def template_state(m, tpl, rng):
    """A legal layout of the current rooms that copies a top player's room placement as far as it fits."""
    meta = getattr(m, "ROOM_META", None)
    if not meta:
        return None
    st = m.clone(m.init_state(rng))
    avail = [dict(x=int(r[0]), y=int(r[1]), w=int(r[2]), h=int(r[3]), cat=str(r[4])) for r in tpl.get("rooms", [])]
    used = [False] * len(avail)
    kind_of = {"reactor": "priority", "shield": "priority", "priority": "priority", "crew": "noncombat",
               "noncombat": "noncombat", "resource": "resource", "command": "noncombat"}
    assigned = set()
    tests = (lambda md, t: md["cat"] == t["cat"],
             lambda md, t: md["kind"] == kind_of.get(t["cat"], "combat"),
             lambda md, t: True)
    for test in tests:
        for r in range(m.NR):
            if r in assigned:
                continue
            w, h = m.ROOMS[r][2], m.ROOMS[r][3]
            for i, t in enumerate(avail):
                if (not used[i] and t["w"] == w and t["h"] == h and test(meta[r], t)
                        and m.rect_ok(t["x"], t["y"], w, h, r)):        # (a borrowed layout may not fit this hull)
                    used[i] = True
                    assigned.add(r)
                    st["pos"][r] = (t["x"], t["y"])
                    break
    lifts = sorted((tuple(int(v) for v in l) for l in tpl.get("lifts", [])), key=lambda l: l[1] - l[2])
    lifts = [l for l in lifts if l[2] - l[1] >= 1 and all(m.free_tile(l[0], y) for y in range(l[1], l[2] + 1))][: m.MAX_LIFTS]
    if len(lifts) >= m.MIN_LIFTS:
        st["lifts"] = lifts
    st["vents"] = []
    tpl_vents = [tuple(int(v) for v in vt) for vt in tpl.get("vents", [])]
    # Rooms the top player did not have go into free space (largest first). If one does not fit, give up
    # a copied spot (non-combat first) and try again.
    release = sorted(assigned, key=lambda r: ({"resource": 0, "noncombat": 1, "combat": 2, "priority": 3}[meta[r]["kind"]],
                                             -m.ROOMS[r][2] * m.ROOMS[r][3]))
    for _ in range(len(release) + 1):
        if _fill_free(m, st, assigned):
            if m.occupancy(st) is None:
                return None
            for vt in tpl_vents:                      # the top player's vents, where they still fit
                if len(st["vents"]) >= m.VENT_COUNT:
                    break
                if m.occupancy(dict(st, vents=st["vents"] + [vt])) is not None:
                    st["vents"].append(vt)
            return st
        if not release:
            break
        assigned.discard(release.pop(0))
    return None


def _res_tiles(m, x, y, w, h):
    """Resource ('r') tiles under a rectangle (engines without res_count: whole rectangle or nothing)."""
    if hasattr(m, "res_count"):
        return m.res_count(x, y, w, h)
    return w * h if m.on_resource(x, y, w, h) else 0


def _fill_free(m, st, anchored):
    occ = set()
    for r in anchored:
        x, y = st["pos"][r]
        occ.update((xx, yy) for yy in range(y, y + m.ROOMS[r][3]) for xx in range(x, x + m.ROOMS[r][2]))
    for x, y0, y1 in st["lifts"]:
        occ.update((x, y) for y in range(y0, y1 + 1))
    if len(occ) != sum(m.ROOMS[r][2] * m.ROOMS[r][3] for r in anchored) + sum(y1 - y0 + 1 for _, y0, y1 in st["lifts"]):
        return False                                  # copied rooms / lifts overlap each other
    res_first = bool(getattr(m, "RES_TILES", None)) and hasattr(m, "on_resource")
    for r in sorted((r for r in range(m.NR) if r not in anchored), key=lambda r: -m.ROOMS[r][2] * m.ROOMS[r][3]):
        w, h = m.ROOMS[r][2], m.ROOMS[r][3]
        spot = None
        # resource rooms try resource space ('r' tiles) first (wholly, else the spot covering the most 'r'
        # tiles: a room may straddle resource and ordinary tiles), then anywhere they are allowed
        if res_first and r in m.RES_IDX:
            cands = [(_res_tiles(m, x, y, w, h), -y, -x) for y in range(m.H - h + 1) for x in range(m.W - w + 1)
                     if m.rect_ok(x, y, w, h, r) and not any((xx, yy) in occ for yy in range(y, y + h) for xx in range(x, x + w))]
            cands = [c for c in cands if c[0] > 0]
            if cands:
                c = max(cands)
                spot = (-c[2], -c[1])
        if spot is None:
            for y in range(m.H - h + 1):
                for x in range(m.W - w + 1):
                    if (m.rect_ok(x, y, w, h, r)
                            and not any((xx, yy) in occ for yy in range(y, y + h) for xx in range(x, x + w))):
                        spot = (x, y)
                        break
                if spot:
                    break
        if spot is None:
            return False
        st["pos"][r] = spot
        occ.update((xx, yy) for yy in range(spot[1], spot[1] + h) for xx in range(spot[0], spot[0] + w))
    return True


CLEANUP_EXTRA = 0.15    # share of a timed run's search time that goes to the final clean-up instead


def _cleanup_extra(sc):
    """(a core that only cleans up keeps its own timing: final_cleanup passes 0 for it)"""
    return min(0.8, max(0.0, float(sc.get("cleanup_extra", CLEANUP_EXTRA))))


def final_cleanup(m, cfg, sc, best, best_score, population, pop_size, polish_only, time_limit, t0, emit,
                  best_box=None, on_best=None):
    """Final clean-up of the best layouts (the end of run()): slide whole decks/columns (moves armor belts
    between decks), reconnect combat rooms, drop vents that are not needed, every small hand edit, kick and
    repolish. Returns (best, best_score, population). on_best(best, population) is called each time the best
    layout improves: the page then shows the cleaned-up layout at once (Best tab), and keeps it when the search
    is stopped before the clean-up ends."""
    best_box = best_box if best_box is not None else [best_score]
    cleanup_s = sc.get("cleanup_seconds")
    base_seed = int(sc.get("seed", 1))
    pop_size = max(1, pop_size)
    emit(dict(type="log", msg="Final clean-up of the best layouts..."))
    t_clean, cut = time.time(), [False]      # (for _LAST_CLEAN: did the clean-up passes end before the deadline?)
    rngf = random.Random(base_seed ^ 0xF1)
    deadline = time.time() + (float(cleanup_s) if cleanup_s else max(4.0, min(30.0, 0.2 * (time_limit or 60)))
                              + (time_limit * _cleanup_extra(sc) if time_limit and not polish_only else 0.0))
    if polish_only and time_limit:
        deadline = max(deadline, t0 + time_limit)
    cands = [best] + [r for _, r in sorted(population, key=lambda p: -p[0]) if r[2]["state"] != best[2]["state"]][:2]
    # The best layout has cut-off combat rooms: the reconnect (first step of each clean-up) often fixes it,
    # but some cannot be reconnected by small edits (a room on a spire with no space for a lift). Then the
    # best connected layout of the population is cleaned up second, and the best layout's first clean-up
    # gets only half of the time, so the connected one always gets its turn (it often wins once cleaned).
    split = False
    if getattr(m, "CONNECT_ALL", False) and best[2].get("unreach", 0) > 0 and not polish_only:
        conn = next((r for _, r in sorted(population, key=lambda p: -p[0]) if r[2].get("unreach", 0) == 0), None)
        if conn is not None:
            cands = [best, conn] + [r for r in cands[1:] if r is not conn][:1]
            split = True
    if polish_only:
        cands = cands[:1]
    m.tick = lambda n: None                  # no time-limit stop inside the clean-up (it has its own deadline)
    # (page only: with a fixed clean-up budget, the benchmark, results must not depend on earlier runs)
    skey = _setup_key(cfg)
    known = set()
    if not cleanup_s:
        known = _POLISHED[skey] = _POLISHED.pop(skey, set())     # latest setup last
        for k in list(_POLISHED)[:-8]:                            # only the latest 8 setups
            del _POLISHED[k]
    cleaned = []                             # each candidate after its first clean-up pass
    for i, res0 in enumerate(cands):
        if time.time() > deadline:
            cut[0] = True
            break
        if _state_key(res0[2]["state"]) in known:
            continue                          # already a local optimum for every small edit
        dl = time.time() + 0.5 * (deadline - time.time()) if split and i == 0 else deadline
        try:
            st2, r2 = m.final_touch(m.clone(res0[2]["state"]), res0, rngf, dl)
        except Exception as e:                # never lose the search result over the clean-up
            emit(dict(type="log", msg=f"Clean-up skipped: {e}"))
            continue
        if r2 and not cleanup_s and getattr(m, "TOUCH_FINISHED", False) and r2[0] <= res0[0] + 1e-6:
            known.add(_state_key(r2[2]["state"]))     # a whole pass found nothing: a proven local optimum
        if r2:
            cleaned.append(r2)
            population = m.add_population(population, (r2[0], r2), pop_size)
            if r2[0] > best_score:
                best, best_score = r2, r2[0]
                best_box[0] = best_score
                if on_best:
                    on_best(best, population)
    # A second (third...) clean-up pass still gains a lot: each pass's edits open up new swaps, slides and
    # shoves for the next. Repeat on each cleaned candidate (best first; a runner-up can overtake the best)
    # until a pass gains (almost) nothing, at most `touch_passes` more passes (default 3; fixed, so benchmark
    # results stay repeatable).
    todo, seen = [], set()
    for r in sorted(cleaned + [best], key=lambda r: -r[0]):     # best always included; same layout once
        k = _state_key(r[2]["state"])
        if k not in seen:
            seen.add(k)
            todo.append(r)
    for cur in todo:
        for _ in range(int(sc.get("touch_passes", 10 if polish_only else 3))):
            if time.time() > deadline:
                cut[0] = True
                break
            if _state_key(cur[2]["state"]) in known:
                break
            try:
                st2, r2 = m.final_touch(m.clone(cur[2]["state"]), cur, rngf, deadline)
            except Exception as e:
                emit(dict(type="log", msg=f"Clean-up pass skipped: {e}"))
                break
            gain = (r2[0] - cur[0]) if r2 else 0.0
            if r2 and gain > 1e-6 and r2[2]["unreach"] <= cur[2]["unreach"]:
                population = m.add_population(population, (r2[0], r2), pop_size)
                cur = r2
                if r2[0] > best_score and r2[2]["unreach"] <= best[2]["unreach"]:
                    emit(dict(type="log", msg=f"Another clean-up pass improved the best layout: {best_score:.1f} -> {r2[0]:.1f}"))
                    best, best_score = r2, r2[0]
                    best_box[0] = best_score
                    if on_best:
                        on_best(best, population)
            if gain <= max(1.0, 0.002 * abs(cur[0])):
                if not cleanup_s and getattr(m, "TOUCH_FINISHED", False) and gain <= 1e-6:
                    known.add(_state_key(cur[2]["state"]))
                break
    # Time left (the best layouts were already polished): kick the best layout out of its local optimum and
    # polish it again (Iterated Local Search), keeping what beats it. With a fixed clean-up budget
    # (benchmark), `deep_seconds` sets this part's time explicitly (0 = off), so results stay repeatable.
    if time.time() > deadline or not getattr(m, "TOUCH_FINISHED", True):
        cut[0] = True                         # the last clean-up pass was cut off by the deadline
    passes_s = time.time() - t_clean
    deep_s = sc.get("deep_seconds")
    deep_end = (time.time() + float(deep_s)) if (cleanup_s and deep_s) else (None if cleanup_s else deadline)
    if deep_end and time.time() < deep_end and hasattr(m, "deep_polish"):
        try:
            st2, r2 = m.deep_polish(m.clone(best[2]["state"]), best, rngf, deep_end)
        except Exception as e:
            emit(dict(type="log", msg=f"Deep clean-up skipped: {e}"))
            r2 = None
        if r2 and r2[0] > best_score:
            emit(dict(type="log", msg=f"Kick-and-repolish improved the best layout: {best_score:.1f} -> {r2[0]:.1f}"))
            population = m.add_population(population, (r2[0], r2), pop_size)
            best, best_score = r2, r2[0]
            best_box[0] = best_score
            if on_best:
                on_best(best, population)
    # Layouts that were not cleaned up but still have cut-off combat rooms: reconnect them too, so the
    # alternatives shown are not cut off either (each repair is bounded by its own, hull-sized budget).
    if getattr(m, "CONNECT_ALL", False) and hasattr(m, "repair_connections"):
        deadline2 = time.time() + (float(cleanup_s) if cleanup_s else max(3.0, min(15.0, len(m.ALL_TILES) / 40.0)))
        fixed = []
        for sc0, res0 in population:
            if time.time() > deadline2:
                break
            if res0[2].get("unreach", 0) <= 0:
                continue
            try:
                st2, r2 = m.repair_connections(m.clone(res0[2]["state"]), res0, rngf, moves=True,
                                               **({} if cleanup_s else dict(deadline=deadline2)))
            except Exception:
                continue
            if r2 is not res0 and r2 and r2[0] != res0[0]:
                fixed.append((sc0, res0, r2))
        for sc0, res0, r2 in fixed:
            population = [p for p in population if p[1] is not res0]
            population = m.add_population(population, (r2[0], r2), pop_size)
            if r2[0] > best_score:
                best, best_score = r2, r2[0]
                best_box[0] = best_score
                if on_best:
                    on_best(best, population)
    # what the page's run summary reports (js/runkit.js): clean-up time, and whether the clean-up finished (its
    # passes ended because a pass gained (almost) nothing, not because time ran out; proven = a whole pass of every
    # small edit found nothing on the layout this run ends with)
    _LAST_CLEAN[0] = dict(seconds=round(time.time() - t_clean, 2), passes_seconds=round(passes_s, 2), finished=not cut[0],
                          proven=bool(_state_key(best[2]["state"]) in known), score=best_score)
    return best, best_score, population


_LAST_CLEAN = [None]     # the latest final_cleanup's report (sent with run()'s "done" message as `cleanup`)


def run(cfg_json, source_path, emit_fn):
    """Entry point called by the web worker. emit_fn takes one JSON string."""
    def emit(obj):
        emit_fn(json.dumps(obj))

    try:
        cfg = json.loads(cfg_json)
        m = build_module(cfg, source_path)
    except (ValueError, KeyError, TypeError) as e:
        emit(dict(type="error", message=f"Configuration problem: {e}"))
        return

    sc = cfg.get("search", {})
    iters = max(1, int(sc.get("iters", 1200)))
    polish = max(0, int(sc.get("polish", 300)))
    restarts = max(0, int(sc.get("restarts", 0)))
    time_limit = max(0.0, float(sc.get("time_limit", 0)))
    # time mode: the search stops this much earlier and the final clean-up gets that time (same total time)
    search_limit = time_limit * (1.0 - _cleanup_extra(sc))
    base_seed = int(sc.get("seed", 1))
    stagnation = max(0, int(sc.get("stagnation", 0)))
    pop_size = max(1, int(sc.get("population", 12)))
    # clean-up budget in seconds (default: scaled to the time limit); the benchmark sets it high so that a
    # restart-limited run gives the same result on a busy or an idle machine
    cleanup_s = sc.get("cleanup_seconds")
    eps = 0.1
    BATCH = 4                                   # adapt move odds every few restarts
    upr = iters + polish

    t0 = time.time()
    _LAST_CLEAN[0] = None
    units = [0]
    last_emit = [0.0]
    stale = [0]
    done = [0]
    best_box = [float("-inf")]

    def fraction():
        fr = []
        if restarts:
            fr.append(units[0] / (restarts * upr))
        if time_limit:
            fr.append((time.time() - t0) / time_limit)
        if stagnation:
            fr.append(stale[0] / stagnation)
        return min(1.0, max(fr)) if fr else None

    def progress(force=False):
        now = time.time()
        if force or now - last_emit[0] > 0.4:
            last_emit[0] = now
            emit(dict(type="progress", frac=fraction(), done=done[0], restarts=restarts,
                      best=best_box[0] if best_box[0] > float("-inf") else None, elapsed=now - t0))

    def tick(n):
        units[0] += n
        if time_limit and time.time() - t0 >= search_limit:
            raise _Stop()
        progress()

    m.tick = tick                                # the optimizer calls tick() as it works

    emit(dict(type="log", msg=f"Hull {m.W}x{m.H}, {len(m.ALL_TILES)} tiles, {m.NR} rooms. Building a starting layout..."))
    try:
        m.init_state(random.Random(base_seed))
    except RuntimeError as e:
        emit(dict(type="error", message=f"Cannot start: {e}"))
        return
    except (ValueError, IndexError):
        emit(dict(type="error", message="Cannot start: there is no free tile left for armor, lifts or vents. "
                                        "Remove a room, lower the armor, or pick a bigger hull."))
        return
    except _Stop:
        emit(dict(type="done", reason="time limit", layouts=[], restarts=0))
        return

    population = []
    best = None
    best_score = float("-inf")

    def top_layouts():
        if best is None:
            return []
        others = sorted((p for p in population if p[1][2]["state"] != best[2]["state"]), key=lambda p: -p[0])
        return [layout_json(m, best)] + [layout_json(m, r) for _, r in others[:4]]

    # Top-100 layouts on this hull: place the user's rooms where the top player put rooms of the same
    # type and size (then same kind and size, then same size), shove the rest out of the way, and use
    # them as starting layouts.
    tpl_states = []
    for k, tpl in enumerate(cfg.get("templates") or []):
        try:
            st = template_state(m, tpl, random.Random(base_seed * 7 + k))
        except _Stop:
            break
        except Exception:
            st = None
        if st:
            tpl_states.append(st)
    n_top = len(tpl_states)
    if cfg.get("deck_starts") and (cfg.get("deck_starts") == "always" or not n_top):
        try:
            tpl_states = tpl_states + deck_states(m, random.Random(base_seed * 13 + 5))
        except _Stop:
            pass
    n_deck = len(tpl_states) - n_top
    if tpl_states:
        parts = ([f"{n_top} top-100 layout{'s' if n_top > 1 else ''}"] if n_top else []) + \
                ([f"{n_deck} deck-structured layout{'s' if n_deck > 1 else ''} (decks with armor rows between them)"] if n_deck else [])
        emit(dict(type="log", msg="Starting from " + " and ".join(parts) + "."))
    page_seeds = list(cfg.get("seed_states") or [])

    # Starting layouts handed in by the page (previous run's best, or another core's best). Ones that do
    # not fit the current hull / room list are skipped.
    used = 0
    for si, sd in enumerate(page_seeds + [dict(pos=t["pos"], lifts=t["lifts"], vents=t["vents"]) for t in tpl_states]):
        try:
            st = dict(pos=[tuple(int(v) for v in p) for p in sd["pos"]],
                      lifts=[tuple(int(v) for v in l) for l in sd["lifts"]],
                      vents=[tuple(int(v) for v in vt) for vt in sd["vents"]])
            if len(st["pos"]) != m.NR:
                continue
            score, res = m.score_state(st)
        except _Stop:
            break
        except Exception:
            continue
        if not res:
            continue
        used += si < len(page_seeds)
        population = m.add_population(population, (score, res), pop_size)
        if score > best_score:
            best, best_score = res, score
            best_box[0] = score
    if used:
        emit(dict(type="log", msg=f"Continuing from {used} saved layout{'s' if used > 1 else ''}."))
    if best is not None:
        emit(dict(type="best", score=best_score, layouts=top_layouts(), restart=0))
    weights = list(m.OP_WEIGHTS)
    att_tot, succ_tot = [0.0] * m.NOPS, [0.0] * m.NOPS
    reason = "finished"
    # Clean-up core (page, rounds after the first, with 2+ cores): no search, the whole round goes to cleaning
    # up the best layout found so far by all cores (every clean-up pass until none gains, then kick and
    # repolish). On a big hull the other cores' short clean-up never finishes a pass; this one does.
    # When this worker already finished cleaning up that layout (no pass gains any more), it searches instead.
    polish_only = (bool(sc.get("polish_only")) and best is not None and not cleanup_s
                   and _state_key(best[2]["state"]) not in _POLISHED.get(_setup_key(cfg), ()))
    if polish_only:
        reason = "clean-up only"
        emit(dict(type="log", msg="This core cleans up the best layout so far for the whole round."))

    t_search, done0 = time.time(), done[0]
    while not polish_only:
        if restarts and done[0] >= restarts:
            reason = "restart limit reached"
            break
        if time_limit and time.time() - t0 >= search_limit:
            reason = "time limit reached"
            break
        if stagnation and stale[0] >= stagnation:
            reason = "no meaningful improvement"
            break
        seed = base_seed * 1_000_000 + done[0]
        jr = random.Random(seed ^ 0x5EED)
        fresh_p = 0.25 + (0.5 * min(1.0, stale[0] / stagnation) if stagnation else 0.0)
        start_state, start_t = None, 24.0
        if population and jr.random() > fresh_p:
            roll = jr.random()
            if len(population) >= 2 and roll < 0.35:                  # breed two elites
                pa = m.select_parent(population, jr)
                pb = m.select_parent(population, jr)
                for _ in range(3):
                    if pb is not pa:
                        break
                    pb = m.select_parent(population, jr)
                start_state = m.crossover(pa, pb, jr) or m.evolve_seed(pa, jr, pop_size)
                start_t = 9.0
            elif roll < 0.55 and best is not None:                    # refine the champion, very cool
                start_state, start_t = m.clone(best[2]["state"]), 4.0
            else:                                                     # mutate a ranked elite
                start_state = m.evolve_seed(m.select_parent(population, jr), jr, pop_size)
                start_t = 9.0
        it, po = iters, polish
        if time_limit and done[0] > done0 and best is not None:
            # Time mode: a restart that would not finish before the time limit is shortened to the time left,
            # so it still cools down and gets polished and reconnected (it used to be cut off by the time
            # limit and lost: up to a quarter of a short run's search). A very short one refines the best layout.
            per = (time.time() - t_search) / (done[0] - done0)
            frac = (t0 + search_limit - time.time()) / per if per > 0 else 1.0
            if frac < 1.0:
                frac = max(0.05, 0.9 * frac)
                it, po = max(25, int(iters * frac)), max(25, int(polish * frac))
                if frac < 0.5:
                    start_state, start_t = m.clone(best[2]["state"]), 4.0
        if hasattr(m, "_PARTIAL"):
            m._PARTIAL[0] = None
        try:
            _, score, res, att, succ, _ = m.run_restart((seed, it, po, start_state, start_t, weights))
        except _Stop:
            reason = "time limit reached"
            # keep the best layout the interrupted restart got to (it is cleaned up below like any other)
            part = getattr(m, "_PARTIAL", [None])[0]
            if part is not None:
                try:
                    score, res = m.score_state(m.clone(part))
                except Exception:
                    res = None
                if res:
                    population = m.add_population(population, (score, res), pop_size)
                    if score > best_score:
                        best, best_score = res, score
                        best_box[0] = score
            break
        except Exception as e:                                        # one bad restart should not kill the run
            emit(dict(type="log", msg=f"Restart {done[0] + 1} failed: {e}"))
            done[0] += 1
            stale[0] += 1
            continue
        done[0] += 1
        att_tot = [x + y for x, y in zip(att_tot, att)]
        succ_tot = [x + y for x, y in zip(succ_tot, succ)]
        if res:
            population = m.add_population(population, (score, res), pop_size)
        if res and score > best_score:
            improved = score > best_score + eps
            best, best_score = res, score
            best_box[0] = score
            stale[0] = 0 if improved else stale[0] + 1
            emit(dict(type="best", score=score, layouts=top_layouts(), restart=done[0]))
        else:
            stale[0] += 1
        if done[0] % BATCH == 0:
            weights = m.adapt_weights(att_tot, succ_tot)
            att_tot = [x * 0.9 for x in att_tot]
            succ_tot = [x * 0.9 for x in succ_tot]
        progress(force=True)

    # Final clean-up of the best layouts: slide whole decks/columns (moves armor belts between decks),
    # reconnect combat rooms, drop vents that are not needed.
    if best is not None and hasattr(m, "final_touch"):
        def on_best(b, pop):
            others = sorted((p for p in pop if p[1][2]["state"] != b[2]["state"]), key=lambda p: -p[0])
            emit(dict(type="best", score=b[0], layouts=[layout_json(m, b)] + [layout_json(m, r) for _, r in others[:4]],
                      restart=done[0]))
        best, best_score, population = final_cleanup(m, cfg, sc, best, best_score, population, pop_size,
                                                     polish_only, time_limit, t0, emit, best_box, on_best)
        emit(dict(type="best", score=best_score, layouts=top_layouts(), restart=done[0]))

    odds = {n: w for n, w in zip(m.OP_NAMES, weights)}
    progress(force=True)
    emit(dict(type="done", reason=reason, restarts=done[0], elapsed=time.time() - t0,
              layouts=top_layouts(), odds=odds, cleanup=_LAST_CLEAN[0]))


# ---------------------------------------------------------------------------------------------------------------
# Tools for one given layout (the page's "Import a layout" and "Find better edits"). They never search: they score
# the layout the page hands in, or try every single hand edit of it, with the same engine functions the clean-up
# uses (room_tweaks, lift_tweaks, vent_tweaks). The search above is not affected.

_TOOL_MOD = [None, None]     # (setup key, module): the tools build the engine once per hull + room list + settings


def _tool_module(cfg, source_path):
    key = _setup_key({k: v for k, v in cfg.items() if k not in ("layout", "id", "edit_seconds", "top", "search", "seed", "room", "spots")})
    if _TOOL_MOD[0] != key:
        _TOOL_MOD[0], _TOOL_MOD[1] = None, None
        m = build_module(cfg, source_path)
        m.tick = lambda n: None
        _TOOL_MOD[0], _TOOL_MOD[1] = key, m
    return _TOOL_MOD[1]


def _room_name(m, r):
    meta = getattr(m, "ROOM_META", None)
    if meta:
        md = meta[r]
        return md["name"] + (f" #{md['n']}" if md["of"] > 1 else "")
    return m.ROOMS[r][0]


def _state_from(m, lay):
    """The page's layout ({pos, lifts, vents}) as an engine state; ValueError with a plain message when malformed."""
    try:
        pos = [(int(p[0]), int(p[1])) for p in lay["pos"]]
        lifts = [(int(l[0]), int(l[1]), int(l[2])) for l in lay.get("lifts", [])]
        vents = [(int(v[0]), int(v[1])) for v in lay.get("vents", [])]
    except (KeyError, TypeError, ValueError, IndexError):
        raise ValueError("The layout is not readable (rooms, lifts and vents need whole-number coordinates).")
    if len(pos) != m.NR:
        raise ValueError(f"The layout has {len(pos)} rooms but the room list has {m.NR}.")
    lifts = [(x, min(a, b), max(a, b)) for x, a, b in lifts]
    return dict(pos=pos, lifts=lifts, vents=vents)


def _span(a, b):
    """'3-50', or '-3 to 50' when a number is negative ('y -3-50' reads badly)."""
    return f"{a}-{b}" if a >= 0 and b >= 0 else f"{a} to {b}"


def layout_problems(m, st):
    """Why a layout is not legal on this hull, one plain sentence per problem ([] = legal): rooms off the hull or on
    the wrong kind of tile, rooms on top of each other, lifts and vents on rooms, off the hull or touching. A lift of
    one tile is legal (in the game it links the rooms on its left and right, like a vent; 8 top-100 ships have one),
    and game-like vents may touch in any direction."""
    out = []
    tiles = {}
    res_hull = bool(getattr(m, "RES_TILES", None))
    for r, (x, y) in enumerate(st["pos"]):
        w, h = m.ROOMS[r][2], m.ROOMS[r][3]
        name = f"{_room_name(m, r)} ({w}x{h}) at {x}, {y}"
        if x < 0 or y < 0 or x + w > m.W or y + h > m.H:
            out.append(f"{name} is outside the hull grid ({m.W} wide, {m.H} high).")
            continue
        if not m.rect_ok(x, y, w, h, r):
            rt = m.rect_tiles(x, y, w, h)
            if any(not m.ok_tile(*t) for t in rt):
                out.append(f"{name} sticks out of the hull.")
            elif r in getattr(m, "RES_IDX", ()):
                out.append(f"{name} is not wholly on resource space (r tiles), and resource rooms may not use normal tiles (Advanced settings).")
            elif res_hull:
                out.append(f"{name} is on resource space (r tiles): only resource rooms may go there.")
            else:
                out.append(f"{name} does not fit there.")
            continue
        hit = {tiles[t] for t in m.rect_tiles(x, y, w, h) if t in tiles}
        for q in sorted(hit):
            out.append(f"{name} overlaps {_room_name(m, q)}.")
        for t in m.rect_tiles(x, y, w, h):
            tiles.setdefault(t, r)
    lift_t = {}
    for i, (x, y0, y1) in enumerate(st["lifts"]):
        for yy in range(y0, y1 + 1):
            t = (x, yy)
            if not m.free_tile(x, yy):
                out.append(f"The lift at x={x} (y {_span(y0, y1)}) leaves the hull or crosses resource space at y={yy}.")
                break
            if t in tiles:
                out.append(f"The lift at x={x} (y {_span(y0, y1)}) runs through {_room_name(m, tiles[t])} at y={yy}.")
                break
            if t in lift_t:
                out.append(f"Two lifts overlap at {x}, {yy}.")
                break
            lift_t[t] = i
    vset = set()
    for x, y in st["vents"]:
        t = (x, y)
        if not m.free_tile(x, y):
            out.append(f"The vent at {x}, {y} is off the hull or on resource space.")
        elif t in tiles:
            out.append(f"The vent at {x}, {y} is on {_room_name(m, tiles[t])}.")
        elif t in lift_t:
            out.append(f"The vent at {x}, {y} is on a lift.")
        elif t in vset:
            out.append(f"Two vents at {x}, {y}.")
        else:
            near = [] if m.VENT_GAME_LINKS else [v for v in vset if max(abs(v[0] - x), abs(v[1] - y)) == 1]
            if near:
                out.append(f"The vent at {x}, {y} touches the vent at {near[0][0]}, {near[0][1]} (vents may only sit side by side).")
        vset.add(t)
    if not out and len(st["vents"]) > m.VENT_COUNT:
        out.append(f"The layout has {len(st['vents'])} vents, more than the {m.VENT_COUNT} allowed (Advanced, Max vents); the search will keep at most {m.VENT_COUNT}.")
    if not out and m.occupancy(st) is None:
        out.append("The layout is not legal for the engine (rooms, lifts or vents overlap).")
    return out


def _tool_emit(emit_fn):
    return lambda obj: emit_fn(json.dumps(obj))


def score_layout(cfg_json, source_path, emit_fn):
    """Score one layout handed in by the page (cfg["layout"] = {pos, lifts, vents}, rooms in the engine's room
    order). Emits {type: "scored", id, layout, problems}: layout is the same structure the search returns (None
    when the layout is not legal here); problems lists what does not fit."""
    emit = _tool_emit(emit_fn)
    cfg = json.loads(cfg_json)
    rid = cfg.get("id")
    try:
        m = _tool_module(cfg, source_path)
        st = _state_from(m, cfg.get("layout") or {})
    except (ValueError, KeyError, TypeError) as e:
        emit(dict(type="tool_error", id=rid, message=str(e)))
        return
    probs = layout_problems(m, st)
    if probs and not (len(probs) == 1 and "more than the" in probs[0]):
        emit(dict(type="scored", id=rid, layout=None, problems=probs))
        return
    res = m.finalize(st)
    if not res:
        emit(dict(type="scored", id=rid, layout=None, problems=probs or ["The engine could not score this layout."]))
        return
    emit(dict(type="scored", id=rid, layout=layout_json(m, res), problems=probs))


def _step_text(dx, dy):
    parts = []
    if dx:
        parts.append(f"{abs(dx)} {'left' if dx < 0 else 'right'}")
    if dy:
        parts.append(f"{abs(dy)} {'up' if dy < 0 else 'down'}")
    return " and ".join(parts)


def describe_edit(m, a, b):
    """What changed from layout a to layout b, in a player's words, and the tiles involved (for highlighting):
    (text, rooms moved, marks, main rooms). marks: [{x, y, w, h, what: "from"|"to"}]; main rooms: the room moved or
    the two swapped (not the ones shoved aside)."""
    moved = [r for r in range(m.NR) if tuple(a["pos"][r]) != tuple(b["pos"][r])]
    marks = []
    for r in moved:
        w, h = m.ROOMS[r][2], m.ROOMS[r][3]
        marks.append(dict(x=a["pos"][r][0], y=a["pos"][r][1], w=w, h=h, what="from"))
        marks.append(dict(x=b["pos"][r][0], y=b["pos"][r][1], w=w, h=h, what="to"))
    bits = []
    swap = None
    for i, r in enumerate(moved):
        for q in moved[i + 1:]:
            if m.ROOMS[r][2:4] == m.ROOMS[q][2:4] and tuple(b["pos"][r]) == tuple(a["pos"][q]) and tuple(b["pos"][q]) == tuple(a["pos"][r]):
                swap = (r, q)
                break
            # rooms of different sizes swapped: each took the other's spot (floor rows lined up)
            ra, qa, rb, qb = a["pos"][r], a["pos"][q], b["pos"][r], b["pos"][q]
            if abs(rb[0] - qa[0]) + abs(rb[1] - qa[1]) <= 3 and abs(qb[0] - ra[0]) + abs(qb[1] - ra[1]) <= 3 and \
                    abs(ra[0] - qa[0]) + abs(ra[1] - qa[1]) > 3:
                swap = (r, q)
                break
        if swap:
            break
    main = list(swap) if swap else moved[:1]
    if swap:
        bits.append(f"Swap {_room_name(m, swap[0])} with {_room_name(m, swap[1])}")
    elif moved:
        r = moved[0]
        dx, dy = b["pos"][r][0] - a["pos"][r][0], b["pos"][r][1] - a["pos"][r][1]
        if abs(dx) + abs(dy) <= 4:
            bits.append(f"Move {_room_name(m, r)} {_step_text(dx, dy)}")
        else:
            bits.append(f"Move {_room_name(m, r)} to {b['pos'][r][0]}, {b['pos'][r][1]}")
    others = [r for r in moved if r not in main]
    if others:
        names = ", ".join(f"{_room_name(m, r)} {_step_text(b['pos'][r][0] - a['pos'][r][0], b['pos'][r][1] - a['pos'][r][1])}" for r in others[:3])
        bits.append(f"(shoves {names}" + (f" and {len(others) - 3} more" if len(others) > 3 else "") + ")")
    la, lb = [tuple(l) for l in a["lifts"]], [tuple(l) for l in b["lifts"]]
    if la != lb:
        gone = [l for l in la if l not in lb]
        new = [l for l in lb if l not in la]
        for l in gone:
            marks.append(dict(x=l[0], y=l[1], w=1, h=l[2] - l[1] + 1, what="from"))
        for l in new:
            marks.append(dict(x=l[0], y=l[1], w=1, h=l[2] - l[1] + 1, what="to"))
        lt = []
        pairs = []
        for g in gone:                               # the same lift changed: nearest new lift
            if new:
                n = min(new, key=lambda l: abs(l[0] - g[0]) + abs(l[1] - g[1]) + abs(l[2] - g[2]))
                if abs(n[0] - g[0]) <= 2:
                    pairs.append((g, n))
                    new = [l for l in new if l != n]
                    continue
            lt.append(f"remove the lift at x={g[0]}")
        for g, n in pairs:
            if n[0] != g[0] and (n[1], n[2]) == (g[1], g[2]):
                lt.append(f"move the lift at x={g[0]} {_step_text(n[0] - g[0], 0)}")
            elif n[0] == g[0]:
                lt.append(f"make the lift at x={g[0]} run y {n[1]}-{n[2]} (was {g[1]}-{g[2]})")
            else:
                lt.append(f"move the lift at x={g[0]} (y {g[1]}-{g[2]}) to x={n[0]}, y {n[1]}-{n[2]}")
        for n in new:
            lt.append(f"add a lift at x={n[0]}, y {n[1]}-{n[2]}")
        txt = "; ".join(lt)
        bits.append(("and " + txt) if bits else txt[0].upper() + txt[1:])
    va, vb = {tuple(v) for v in a["vents"]}, {tuple(v) for v in b["vents"]}
    if va != vb:
        gone, new = sorted(va - vb), sorted(vb - va)
        for v in gone:
            marks.append(dict(x=v[0], y=v[1], w=1, h=1, what="from"))
        for v in new:
            marks.append(dict(x=v[0], y=v[1], w=1, h=1, what="to"))
        if len(gone) == 1 and len(new) == 1:
            txt = f"move the vent at {gone[0][0]}, {gone[0][1]} to {new[0][0]}, {new[0][1]}"
        else:
            txt = "; ".join([f"remove the vent at {v[0]}, {v[1]}" for v in gone] + [f"add a vent at {v[0]}, {v[1]}" for v in new])
        bits.append(("and " + txt) if bits else txt[0].upper() + txt[1:])
    return " ".join(bits) or "No change", moved, marks, main


EDIT_SECONDS = 4.0      # default time for "Find better edits"
_EDITS = {}             # (setup, layout) -> how far suggest_edits got (the next call for that layout goes on from there)


def suggest_edits(cfg_json, source_path, emit_fn):
    """The best single hand edits of one layout (cfg["layout"]): every edit the clean-up's small-edit pass tries
    (move a room 1-3 tiles and shove what is in the way, move it to a free spot, swap it with another room, move /
    stretch / add / remove a lift, move / add / remove a vent), each scored in full; never one that cuts off more
    combat rooms. Stops at cfg["edit_seconds"] (default 4 s); asked again for the same layout, it goes on with the edits
    it has not tried yet (the page's Look longer). Emits {type: "edits", id, base_score, edits: [{text,
    gain, score_gain, rooms, marks, layout}], checked, total, complete, elapsed}: at most cfg["top"] (5) edits, best
    first, one per room / lift / vent, each with its new layout (same structure the search returns)."""
    emit = _tool_emit(emit_fn)
    cfg = json.loads(cfg_json)
    rid = cfg.get("id")
    t0 = time.time()
    try:
        m = _tool_module(cfg, source_path)
        st = _state_from(m, cfg.get("layout") or {})
    except (ValueError, KeyError, TypeError) as e:
        emit(dict(type="tool_error", id=rid, message=str(e)))
        return
    deadline = t0 + max(0.5, min(60.0, float(cfg.get("edit_seconds") or EDIT_SECONDS)))
    want = max(1, min(20, int(cfg.get("top") or 5)))
    base = m.finalize(st)
    if not base:
        emit(dict(type="tool_error", id=rid, message="This layout is not legal on the current hull: " + " ".join(layout_problems(m, st)[:3])))
        return
    base_final = m.finalize(st, final=True) if "final" in m.finalize.__code__.co_varnames else base
    base_final_score = base_final[0] if base_final else base[0]
    # Asked again for the same layout (Look longer): go on where the last call stopped.
    ckey = (_TOOL_MOD[0], _state_key(st))
    prog = _EDITS.get(ckey)
    resumed = prog is not None
    if prog is None:
        rng = random.Random(int(cfg.get("seed") or 7))
        # cheap edits first, so a short deadline still tries every room: moves to free spots, nudges, lifts and
        # vents (about a sixth of the time of all edits together), then the swaps (each room with every other one;
        # legalizing the shoves makes them the slow part), priority rooms first, then combat, then non-combat rooms
        cheap = [("free", r) for r in range(m.NR)] + [("nudge", r) for r in range(m.NR)]
        rng.shuffle(cheap)
        sw = [("swap", r) for r in range(m.NR)]
        rng.shuffle(sw)
        sw.sort(key=lambda j: 0 if j[1] in m.PRIORITY_SET else 1 if j[1] < m.NC else 2)
        prog = dict(rng=rng, jobs=cheap + [("lifts", None), ("vents", None)] + sw, next=0, best_by={},
                    seen={_state_key(st)}, checked=0, total=0, elapsed=0.0)
        _EDITS[ckey] = prog
        while len(_EDITS) > 6:
            del _EDITS[next(iter(_EDITS))]
    rng, jobs, best_by, seen = prog["rng"], prog["jobs"], prog["best_by"], prog["seen"]
    checked, total = prog["checked"], prog["total"]
    # a job cut off by the deadline runs again in full next time, so its candidates count once: in the counts kept for
    # the next call only when it finished (the counts reported now include the part done)
    part_checked = part_total = 0
    while prog["next"] < len(jobs):
        if time.time() > deadline:
            break
        kind, r = jobs[prog["next"]]
        if kind == "lifts":
            cands = m.lift_tweaks(st, rng)
        elif kind == "vents":
            cands = m.vent_tweaks(st)
        else:
            cands = m.room_tweaks(st, r, rng, (kind,))
        part_total, part_checked = len(cands), 0
        for cand in cands:
            if time.time() > deadline:
                break
            k = _state_key(cand)
            part_checked += 1
            if k in seen:
                continue
            seen.add(k)
            sc = m.score_only(cand, base[0] + 1e-6)
            if sc <= base[0] + 1e-6:
                continue
            rr = m.finalize_again(cand)
            if not rr or rr[2]["unreach"] > base[2]["unreach"]:
                continue
            subj = ("room", r) if r is not None else (kind, None)
            if subj not in best_by or rr[0] > best_by[subj][0]:
                best_by[subj] = (rr[0], m.clone(cand), rr)
        else:
            prog["next"] += 1              # (a job cut off by the deadline runs again in full next time)
            checked += part_checked
            total += part_total
            part_checked = part_total = 0
    prog["checked"], prog["total"] = checked, total
    checked, total = checked + part_checked, total + part_total
    done_jobs = prog["next"]
    # several subjects can find the same edit (a swap of A and B from A and from B): keep it once
    ranked, keys = [], set()
    for sc, cand, rr in sorted(best_by.values(), key=lambda t: -t[0]):
        k = _state_key(cand)
        if k in keys:
            continue
        keys.add(k)
        ranked.append((sc, cand, rr))
    # one edit per room: the best edit of each room (a room swapped with five others would fill the whole list);
    # once it is applied, the next search shows that room's other edits again
    edits, used = [], set()
    for sc, cand, rr in ranked:
        if len(edits) >= want * 2 or time.time() > deadline + 2.0:
            break
        text, moved, marks, main = describe_edit(m, st, cand)
        if main and used.intersection(main):
            continue
        lay = layout_json(m, rr)
        gain = lay["final_score"] - base_final_score
        if gain <= 0.05:                    # (better for the search, but not for the score shown: skip)
            continue
        used.update(main)
        edits.append(dict(text=text, gain=gain, score_gain=sc - base[0], rooms=moved, main=main, marks=marks, layout=lay))
    edits.sort(key=lambda e: (-round(e["gain"], 6), -e["score_gain"]))
    edits = edits[:want]
    prog["elapsed"] = prog.get("elapsed", 0.0) + (time.time() - t0)
    # elapsed: this call; elapsed_total: every call for this layout (a call that only reads the kept results takes ~0 s)
    emit(dict(type="edits", id=rid, base_score=base[0], base_final_score=base_final_score, edits=edits,
              checked=checked, total=total, jobs=len(jobs), jobs_done=done_jobs, complete=done_jobs == len(jobs),
              elapsed=time.time() - t0, elapsed_total=prog["elapsed"], resumed=resumed))


# ---- Layout editor (editor.html): one layout scored with its score split into terms (read only; js/worker.js "terms")
def _score_terms(m, res, final):
    """[[key, label, points]] of one finalize() result: each part of the engine's score (ship_layout_finder.finalize)
    with its weight, so the editor can show what an edit changed. Anything not listed (side preference, a term a
    newer engine adds) is the "other" entry, so the points always add up to the score."""
    score, _g, info = res
    G = lambda k: float(getattr(m, k, 0) or 0)
    I = lambda k: float(info.get(k, 0) or 0)
    reach = info.get("unreach", 0) == 0
    terms = [
        ["armor", "Armor touching combat rooms", G("W_ARMOR") * I("arm_sum")],
        ["unarmored", "Combat rooms with no armor", -G("W_UNARMORED") * I("unarmored_rooms") - G("W_PRIORITY_UNARMORED") * I("unarmored_priority")],
        ["sweet", "Armor sweet spots (short / over)", -G("W_ARMOR_UNDER") * I("range_under") - G("W_ARMOR_OVER") * I("range_over")],
        ["floating", "Armor touching no room", -G("W_FLOAT") * I("floating")],
        ["travel", "Crew travel (average, corners, detours)", -G("W_TRAVEL") * I("avg") - G("W_CORNER") * 0.5 * (I("cmax") + I("cavg"))
         - G("W_REACH") * I("reach_avg") - G("W_REACH_MAX") * I("reach_max") - G("W_DETOUR") * I("detour_avg") - G("W_DETOUR_MAX") * I("detour_max")],
        ["unreach", "Room pairs that cannot reach each other", -G("W_DISC") * I("unreach")],
        ["corridor", "Corridor tiles", -G("W_GAP") * I("corridor")],
        ["lifts", "Lifts (weak, touching nothing, traffic, count)", -G("W_LIFT") * I("lift_pen") - G("W_LTOUCH") * I("lift_touch_bad")
         - G("W_LIFT_BALANCE") * I("lift_balance_pen") - G("W_LIFT_COUNT") * len(info["state"]["lifts"])],
        ["space", "Unused space (empty tiles, long runs)", -G("W_EMPTY") * I("empty_unused") - G("W_POCKET") * I("pockets") - G("W_RUN") * I("long_extra")],
        ["iso", "Non-combat rooms by a lift", -G("W_ISO") * I("iso")],
        ["vents", "Unlinked vents", -G("W_VENT") * I("vent_pen")],
        ["spread", "Priority rooms spread out", G("W_SPREAD") * I("spread")],
        ["center", "Anti-air away from the combat middle", -G("W_CENTER") * I("center_dist")],
        ["boost", "Boosters touching their rooms", G("W_BOOST") * I("boosted")],
        ["pattern", "Neighbours and gates like top ships", G("W_PATTERN") * I("pattern") + G("W_GATE") * I("gate")],
        ["resource", "Resource rooms off resource space", -G("W_RES_OFF") * I("res_off")],
        ["bonus", "Bonus rooms", G("W_BONUS_3X2") * I("bonus_3x2") + G("W_BONUS_2X2") * I("bonus_2x2") if final and reach else 0.0],
        ["style", "Top-100 habits (hull edge, grouping, lift count)",
         G("W_SHELL") * I("shell") - G("W_NC_CLUSTER") * I("nc_alone") - G("W_LIFT_DENSITY") * I("lift_density_pen") if reach else 0.0],
    ]
    other = score - sum(t[2] for t in terms)
    if abs(other) > 1e-6:
        terms.append(["other", "Other", other])
    return terms


def score_breakdown(cfg_json, source_path, emit_fn):
    """score_layout plus the score split into terms (layout editor). Emits {type: "scored", id, layout, problems,
    terms: [[key, label, points]]} (terms of the shown score, final_score); layout None when not legal."""
    emit = _tool_emit(emit_fn)
    cfg = json.loads(cfg_json)
    rid = cfg.get("id")
    try:
        m = _tool_module(cfg, source_path)
        st = _state_from(m, cfg.get("layout") or {})
    except (ValueError, KeyError, TypeError) as e:
        emit(dict(type="tool_error", id=rid, message=str(e)))
        return
    probs = layout_problems(m, st)
    if probs and not (len(probs) == 1 and "more than the" in probs[0]):
        emit(dict(type="scored", id=rid, layout=None, problems=probs, terms=None))
        return
    res = m.finalize(st)
    if not res:
        emit(dict(type="scored", id=rid, layout=None, problems=probs or ["The engine could not score this layout."], terms=None))
        return
    final = "final" in m.finalize.__code__.co_varnames
    fin = (m.finalize(st, final=True) if final else None) or res
    emit(dict(type="scored", id=rid, layout=layout_json(m, res), problems=probs, terms=_score_terms(m, fin, final)))


# ---------------------------------------------------------------- layout details (read-only, for the page's overlays)
# The page's layout overlays (walking time per room, cut-off and detour rooms) and the per-term score split of
# "Compare two layouts". Nothing here changes how the engine searches or scores: it only re-reads a finished layout
# with the engine's own helpers (finalize, the walking graph and Dijkstra of finalize's reach metrics).

# The score of finalize() (final=False, as the search sees it) split into its terms; same split as
# tools/analyze_top.py SCORE_TERMS (weight constant, info key or function of (info, state), sign).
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


def score_split(m, st, info, score):
    """[(term, points)] of a finalize() result (final=False); 'other' holds what the split does not cover (~0)."""
    out = []
    for label, parts in SCORE_TERMS:
        v = 0.0
        for w, key, sign in parts:
            try:
                f = key(info, st) if callable(key) else info.get(key, 0.0) or 0.0
            except (KeyError, TypeError):
                f = 0.0
            v += sign * float(getattr(m, w, 0.0) or 0.0) * float(f)
        out.append((label, v))
    out.append(("other", score - sum(v for _, v in out)))
    return out


def room_trips(m, st, g):
    """Walking time from each room to the combat rooms on the finished grid `g`, exactly as finalize's reach
    metrics walk (armor, filler rooms and non-combat rooms block; with game-like walking crew walk through every
    room). One dict per room in the engine's room order:
      trip_avg  average trip to the other combat rooms (only routes that exist)
      trip_max  worst trip (to a combat room, or for a combat room also to a non-combat room with game-like walking)
      worst_to  the room that worst trip goes to
      detour    worst trip beyond the most direct route (straight across plus the lift steps the height needs);
                a cut-off combat pair counts CORNER_UNREACHABLE, as in the score
      cut       combat rooms with no route to / from this room
    Non-combat rooms get None without game-like walking (crew do not walk to them then)."""
    occ = m.occupancy(st)
    if occ is None:
        return None
    tiles, lifts, vents = occ
    pos = st["pos"]
    NC, NR = m.NC, m.NR
    walk = set(lifts) | m.floor_tiles(pos)
    walk.update((x, y) for y, row in enumerate(g) for x, c in enumerate(row) if c == ".")
    walk_nc = bool(getattr(m, "WALK_NONCOMBAT", False))
    nc_reps = [(pos[r][0] + (m.ROOMS[r][2] - 1) // 2, pos[r][1] + m.ROOMS[r][3] - 1) for r in range(NC, NR)] if walk_nc else []
    if nc_reps:
        reps = m.reps_of(pos)
        vl = m.vent_links(pos, vents, tiles)
        extra = set(reps) | set(nc_reps)
        for _, links in vl:
            for ft, _, _ in links:
                extra.add(ft)
        adj = m.build_graph(walk, lifts, extra, vl)
    else:
        adj, reps, vl = m.make_graph(pos, lifts, vents, tiles, walk)
    nodes, idx, nbr = m.index_graph(adj)
    anc = list(reps) + list(nc_reps)                 # anchors: combat rooms, then non-combat rooms (if walked)
    ids = [idx.get(t) for t in anc]
    vstep = 1 + m.LIFT_COST
    unreach_cost = float(getattr(m, "CORNER_UNREACHABLE", 60.0))
    inf = float("inf")
    # dist[i][k]: combat room i -> anchor k (inf: no route)
    targets = {k for k in ids if k is not None}
    dist = []
    for i in range(NC):
        if ids[i] is None:
            dist.append([inf] * len(anc))
            continue
        d, _ = m.dijkstra_idx(ids[i], nbr, targets)
        dist.append([d[k] if k is not None else inf for k in ids])

    def direct(a, b):
        return abs(anc[a][0] - anc[b][0]) + vstep * abs(anc[a][1] - anc[b][1])

    out = [None] * NR
    for a in range(len(anc)):
        r = a if a < NC else NC + (a - NC)         # (anchor order = room order)
        trips, worst, worst_to, det, cut = [], 0.0, None, 0.0, 0
        for i in range(NC):
            if i == a:
                continue
            dd = dist[i][a] if a >= NC else dist[a][i]
            if dd == inf:
                cut += 1
                if a < NC:
                    det = max(det, unreach_cost)
                continue
            trips.append(dd)
            if dd > worst:
                worst, worst_to = dd, i
            det = max(det, dd - direct(a, i))
        if a < NC and nc_reps:                     # a combat room's worst trip also counts the non-combat rooms
            for k in range(NC, len(anc)):
                dd = dist[a][k]
                if dd == inf:
                    continue
                if dd > worst:
                    worst, worst_to = dd, k
                det = max(det, dd - direct(a, k))
        out[r] = dict(trip_avg=sum(trips) / len(trips) if trips else None, trip_max=worst,
                      worst_to=_room_name(m, worst_to) if worst_to is not None else None, detour=det, cut=cut)
    return out


def layout_details(cfg_json, source_path, emit_fn):
    """Read-only details of one or more layouts (cfg["layouts"] = [{pos, lifts, vents}], rooms in the engine's
    order) under the current settings, for the page's overlays and Compare two layouts. Emits {type: "details", id,
    items: [{score, final_score, terms: [[term, points]], rooms: [room_trips entry or None], problems}]}; an item
    is {problems: [...]} only when the layout is not legal here."""
    emit = _tool_emit(emit_fn)
    cfg = json.loads(cfg_json)
    rid = cfg.get("id")
    items = []
    lays = cfg.pop("layouts", None)              # (not part of the engine setup: the tools' engine is reused)
    if lays is None:
        lays = [cfg.get("layout") or {}]
    try:
        m = _tool_module(cfg, source_path)
        for lay in lays[:6]:
            st = _state_from(m, lay)
            probs = layout_problems(m, st)
            if probs and not (len(probs) == 1 and "more than the" in probs[0]):
                items.append(dict(problems=probs))
                continue
            res = m.finalize(st)
            if not res:
                items.append(dict(problems=probs or ["The engine could not score this layout."]))
                continue
            score, g, info = res
            terms = score_split(m, st, info, score)
            final_score = score
            if "final" in m.finalize.__code__.co_varnames:
                fin = m.finalize(st, final=True)
                if fin:
                    final_score, g, _ = fin
            if abs(final_score - score) > 1e-9:
                terms.append(("bonus rooms (shown score only)", final_score - score))
            items.append(dict(score=score, final_score=final_score, terms=[[k, v] for k, v in terms],
                              rooms=room_trips(m, st, g), problems=probs))
    except (ValueError, KeyError, TypeError) as e:
        emit(dict(type="tool_error", id=rid, message=str(e)))
        return
    emit(dict(type="details", id=rid, items=items))


# ---- Layout editor "What if": the score of one room at each of many spots (js/worker.js "many")
def score_many(cfg_json, source_path, emit_fn):
    """cfg["layout"] = the layout, cfg["room"] = a room index, cfg["spots"] = [[x, y]]: the shown score (final_score)
    with that room moved to each spot and nothing else changed (None where it is not legal). Emits
    {type: "many_part", id, results: [[k, score]], done, total} every few spots (so the page can draw them as they
    come), then {type: "many", id, base, results, done, total, elapsed}."""
    emit = _tool_emit(emit_fn)
    cfg = json.loads(cfg_json)
    rid = cfg.get("id")
    t0 = time.time()
    try:
        m = _tool_module(cfg, source_path)
        st = _state_from(m, cfg.get("layout") or {})
        r = int(cfg.get("room"))
        spots = [(int(p[0]), int(p[1])) for p in (cfg.get("spots") or [])][:2000]
        if not 0 <= r < m.NR:
            raise ValueError("No such room.")
    except (ValueError, KeyError, TypeError) as e:
        emit(dict(type="tool_error", id=rid, message=str(e)))
        return
    final = "final" in m.finalize.__code__.co_varnames

    def shown(s):
        res = m.finalize(s, final=True) if final else m.finalize(s)
        return float(res[0]) if res else None
    base = shown(st)
    if base is None:
        emit(dict(type="tool_error", id=rid, message="This layout is not legal on the current hull: " + " ".join(layout_problems(m, st)[:3])))
        return
    out, part, last = [], [], time.time()
    w, h = m.ROOMS[r][2], m.ROOMS[r][3]
    for k, (x, y) in enumerate(spots):
        cand = dict(pos=list(st["pos"]), lifts=st["lifts"], vents=st["vents"])
        cand["pos"][r] = (x, y)
        sc = shown(cand) if 0 <= x and 0 <= y and x + w <= m.W and y + h <= m.H and m.rect_ok(x, y, w, h, r) else None
        out.append([k, sc])
        part.append([k, sc])
        if time.time() - last > 0.25:
            emit(dict(type="many_part", id=rid, results=part, done=k + 1, total=len(spots)))
            part, last = [], time.time()
    emit(dict(type="many", id=rid, base=base, results=out, done=len(spots), total=len(spots), elapsed=time.time() - t0))


# ---- Room list tuner and Compare matrix (js/roomtuner.js, js/comparematrix.js; js/worker.js "variants")
_VAR_MODS = {}      # setup key -> engine module, the latest few (a tuner run builds one per room-list variant)
VARIANT_KEYS = ("layout", "template", "id", "variants", "seconds", "seed", "key")


def _variant_module(cfg, source_path):
    key = _setup_key({k: v for k, v in cfg.items() if k not in VARIANT_KEYS})
    m = _VAR_MODS.pop(key, None)
    if m is None:
        m = build_module(cfg, source_path)
        m.tick = lambda n: None
    _VAR_MODS[key] = m
    while len(_VAR_MODS) > 4:
        del _VAR_MODS[next(iter(_VAR_MODS))]
    return m


def _variant_state(m, v, rng):
    """The variant's starting layout: its own `layout` (rooms in this room list's order), or a `template` (a layout
    of another room list: rooms go where a room of the same type and size was, the rest into free space)."""
    if v.get("layout"):
        return _state_from(m, v["layout"])
    tpl = v.get("template")
    if not tpl:
        raise ValueError("The variant has no layout.")
    st = template_state(m, tpl, rng)
    if st is None:
        raise ValueError("The rooms do not fit on the hull this way.")
    return st


def _clean_variant(m, res, rng, seconds):
    """Short clean-up of one layout (final_touch passes until one gains nothing or the time is up)."""
    deadline = time.time() + seconds
    while time.time() < deadline:
        try:
            _, r2 = m.final_touch(m.clone(res[2]["state"]), res, rng, deadline)
        except Exception:
            break
        if not r2 or r2[0] <= res[0] + 1e-6 or r2[2]["unreach"] > res[2]["unreach"]:
            break
        res = r2
    return res


def score_variants(cfg_json, source_path, emit_fn):
    """Variants of the page's setup, each scored (Compare matrix) or placed and cleaned up for a short time (Room list
    tuner). cfg["variants"] = [{key, rooms?, hull?, settings?, layout? | template?}]: rooms / hull / settings replace
    the page's (settings are merged); `layout` = {pos, lifts, vents} in that room list's order, or `template` =
    {rooms: [[x, y, w, h, cat]], lifts, vents}, a layout of another room list (see _variant_state).
    cfg["seconds"] = clean-up time per variant (0 = score only, at most 30). Emits {type: "variants_part", id, done,
    total} after each variant, then {type: "variants", id, items: [{key, layout, terms, start_score, problems, error,
    elapsed}]}: layout as the search returns it, terms as score_breakdown's (of final_score)."""
    emit = _tool_emit(emit_fn)
    cfg = json.loads(cfg_json)
    rid = cfg.get("id")
    variants = cfg.get("variants") or []
    if not isinstance(variants, list) or not variants:
        emit(dict(type="tool_error", id=rid, message="No layouts to score."))
        return
    seconds = max(0.0, min(30.0, float(cfg.get("seconds") or 0)))
    base = {k: v for k, v in cfg.items() if k not in VARIANT_KEYS}
    items = []
    for n, v in enumerate(variants[:40]):
        t0 = time.time()
        out = dict(key=v.get("key", n), layout=None, terms=None, problems=[], error=None)
        try:
            vc = dict(base)
            for k in ("rooms", "hull"):
                if v.get(k) is not None:
                    vc[k] = v[k]
            if v.get("settings"):
                vc["settings"] = dict(base.get("settings") or {}, **v["settings"])
            m = _variant_module(vc, source_path)
            rng = random.Random(int(cfg.get("seed") or 11) + n)
            st = _variant_state(m, v, rng)
            probs = layout_problems(m, st)
            out["problems"] = probs
            if probs and not (len(probs) == 1 and "more than the" in probs[0]):
                raise ValueError(probs[0])
            score, res = m.score_state(st)
            if not res:
                raise ValueError("The engine could not score this layout.")
            out["start_score"] = score
            if seconds > 0:
                res = _clean_variant(m, res, rng, seconds)
            final = "final" in m.finalize.__code__.co_varnames
            fin = (m.finalize(res[2]["state"], final=True) if final else None) or res
            out["layout"] = layout_json(m, res)
            out["terms"] = _score_terms(m, fin, final)
        except (ValueError, KeyError, TypeError, IndexError, RuntimeError) as e:
            out["error"] = str(e) or "This layout could not be scored."
        out["elapsed"] = time.time() - t0
        items.append(out)
        emit(dict(type="variants_part", id=rid, done=n + 1, total=len(variants)))
    emit(dict(type="variants", id=rid, items=items))
