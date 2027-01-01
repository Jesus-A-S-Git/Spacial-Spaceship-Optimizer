#!/usr/bin/env python3
"""Lists functions that nothing seems to call: a quick dead-code check.

A function counts as unused when its name appears only where it is defined: nowhere else in the site's scripts and
pages (for js/ and sw.js) or in the Python files (for python/ and tools/). Tests count as users, but a name that
only tests use is listed separately ("used only by tests"). It reads names, not code paths, so it can miss dead code
(a name reused elsewhere) and it can list a function a page calls by a built string (check before removing one).

    python3 tools/find_unused.py            # print the list
    python3 tools/find_unused.py --check    # exit 1 when something is unused (tools/run_tests.py runs this)

A definition can be kept on purpose with a comment containing "keep: unused" on its line.
"""
import argparse, os, re, sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
JS_DEF = re.compile(r"^[ \t]*(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(|^[ \t]*(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\((?!\()[^)]*\)|[A-Za-z_$][\w$]*)\s*=>", re.M)
PY_DEF = re.compile(r"^[ \t]*(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(", re.M)
# names the runtime calls by itself
PY_SPECIAL = re.compile(r"^(__\w+__|main|test_\w*|setUp|tearDown)$").match
JS_SPECIAL = {"main"}.__contains__


def files(dirs, exts, top=()):
    out = [os.path.join(ROOT, f) for f in top if os.path.exists(os.path.join(ROOT, f))]
    for d in dirs:
        p = os.path.join(ROOT, d)
        if os.path.isdir(p):
            out += [os.path.join(p, f) for f in sorted(os.listdir(p)) if f.endswith(exts)]
    return out


def read(p):
    with open(p, encoding="utf-8") as fh:
        return fh.read()


def strip_js_comments(t):
    # line comments only (block comments are rare here); keeps strings that contain "//" (URLs) intact enough
    return re.sub(r"(^|[^:\"'`\\])//[^\n]*", r"\1", t)


def is_test(p):
    return os.path.basename(p).startswith("test_") or os.path.basename(p) in ("check_a11y.js", "smoke_pages.js")


def unused(defs_in, users, pattern, special):
    """defs_in: files whose definitions are checked; users: every file whose text counts as a use."""
    texts = {p: read(p) for p in set(defs_in) | set(users)}
    code = {p: strip_js_comments(t) if p.endswith(".js") else re.sub(r"#[^\n]*", "", t) for p, t in texts.items()}
    words = {}
    for p in users:
        for w in re.findall(r"[A-Za-z_$][\w$]*", code[p]):
            words.setdefault(w, {}).setdefault(p, 0)
            words[w][p] += 1
    dead, test_only = [], []
    for p in defs_in:
        lines = texts[p].splitlines()
        for m in pattern.finditer(texts[p]):
            name = next(g for g in m.groups() if g)
            line_no = texts[p].count("\n", 0, m.start()) + 1
            line = lines[line_no - 1] if line_no - 1 < len(lines) else ""
            if special(name) or "keep: unused" in line:
                continue
            seen = words.get(name, {})
            total = sum(seen.values())
            in_tests = sum(n for q, n in seen.items() if is_test(q))
            rel = os.path.relpath(p, ROOT)
            if total <= 1:
                dead.append((rel, line_no, name))
            elif total - in_tests <= 1 and not is_test(p):
                test_only.append((rel, line_no, name))
    return dead, test_only


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--check", action="store_true", help="exit 1 when an unused function is found")
    a = ap.parse_args()
    js_defs = files(["js"], (".js",), ("sw.js",))
    js_users = js_defs + files(["."], (".html",)) + files(["tools"], (".js",))
    py_defs = files(["python", "tools"], (".py",))
    d1, t1 = unused(js_defs, js_users, JS_DEF, JS_SPECIAL)
    # the engine's entry points are called from js/worker.js by name
    d2, t2 = unused(py_defs, py_defs + files(["js"], (".js",)), PY_DEF, PY_SPECIAL)
    dead, test_only = d1 + d2, t1 + t2
    for rel, n, name in dead:
        print(f"unused            {rel}:{n}  {name}")
    for rel, n, name in test_only:
        print(f"used only by tests {rel}:{n}  {name}")
    print(f"{len(dead)} unused, {len(test_only)} used only by tests")
    return 1 if a.check and dead else 0


if __name__ == "__main__":
    sys.exit(main())
