#!/usr/bin/env python3
"""Runs every check of the repository and prints a summary table.

    python3 tools/run_tests.py                 # everything, 4 at a time
    python3 tools/run_tests.py --fast          # skip the slow tests (they show as "skipped (slow)")
    python3 tools/run_tests.py --only share    # only the checks whose name contains "share" (can be repeated)
    python3 tools/run_tests.py --jobs 1 -v     # one at a time, print every check's output
    python3 tools/run_tests.py --list          # the checks, without running them

The checks:
    syntax           node --check on every js/*.js file and sw.js (one check for all of them)
    sw-version       tools/build_sw_version.py --check (sw.js VERSION matches the site's files)
    unused           tools/find_unused.py --check (no function is left that nothing calls)
    tools/test_*.py  each Python test, with PYTHONHASHSEED=0 (the engine's results depend on it)
    tools/test_*.js  each Node test

The exit code is 0 when every check that ran passed, else 1. A failing check's last output lines are printed
under the table. Needs python3 and node (18 or newer); no packages to install. The browser checks
(tools/smoke_pages.js, tools/check_a11y.js) need Playwright and are run separately (see README, Running the tests).
"""
import argparse, concurrent.futures as cf, glob, os, subprocess, sys, time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
# tests that take more than ~10 s on a laptop; --fast skips them
SLOW = {"tools/test_engine_speed.py", "tools/test_layout_tools.py", "tools/test_layoutio.js", "tools/test_share.js",
        "tools/test_battle.js", "tools/test_cleanup_report.py", "tools/test_recommend.js", "tools/test_run_report.py",
        "tools/test_top_scores.js"}
TIMEOUT = 900   # seconds per check


def checks():
    """[(name, argv or callable, slow)] in a stable order."""
    out = [("syntax", syntax_check, False),
           ("sw-version", [sys.executable, "tools/build_sw_version.py", "--check"], False),
           ("unused", [sys.executable, "tools/find_unused.py", "--check"], False)]
    for p in sorted(glob.glob(os.path.join(ROOT, "tools", "test_*.py")) + glob.glob(os.path.join(ROOT, "tools", "test_*.js"))):
        rel = os.path.relpath(p, ROOT).replace(os.sep, "/")
        argv = [sys.executable, rel] if rel.endswith(".py") else ["node", rel]
        out.append((rel, argv, rel in SLOW))
    return out


def syntax_check():
    """node --check on every script; returns (code, output)."""
    files = sorted(glob.glob(os.path.join(ROOT, "js", "*.js"))) + [os.path.join(ROOT, "sw.js")]
    bad, lines = 0, []
    for f in files:
        r = subprocess.run(["node", "--check", f], cwd=ROOT, capture_output=True, text=True)
        if r.returncode:
            bad += 1
            lines.append(r.stderr.strip())
    lines.append(f"{len(files) - bad} of {len(files)} scripts parse")
    return (1 if bad else 0), "\n".join(lines)


def run(name, what):
    t0 = time.time()
    try:
        if callable(what):
            code, text = what()
        else:
            env = dict(os.environ, PYTHONHASHSEED="0", PYTHONDONTWRITEBYTECODE="1")
            r = subprocess.run(what, cwd=ROOT, env=env, capture_output=True, text=True, timeout=TIMEOUT)
            code, text = r.returncode, (r.stdout or "") + (r.stderr or "")
    except subprocess.TimeoutExpired as e:
        got = e.stdout.decode(errors="replace") if isinstance(e.stdout, bytes) else (e.stdout or "")
        code, text = 124, got + f"\ntimed out after {TIMEOUT} s"
    except OSError as e:   # node or python missing
        code, text = 127, str(e)
    return name, code, text, time.time() - t0


def main():
    ap = argparse.ArgumentParser(description="Run the repository's checks.")
    ap.add_argument("--fast", action="store_true", help="skip the slow tests")
    ap.add_argument("--only", action="append", default=[], metavar="TEXT", help="run only checks whose name contains TEXT")
    ap.add_argument("--jobs", "-j", type=int, default=4, help="checks run at the same time (default 4)")
    ap.add_argument("--verbose", "-v", action="store_true", help="print every check's output")
    ap.add_argument("--list", action="store_true", help="list the checks and stop")
    a = ap.parse_args()

    todo, skipped = [], []
    for name, what, slow in checks():
        if a.only and not any(o in name for o in a.only):
            continue
        if a.fast and slow:
            skipped.append(name)
        else:
            todo.append((name, what, slow))
    if a.list:
        for name, _, slow in todo:
            print(name + ("   (slow)" if slow else ""))
        for name in skipped:
            print(name + "   (slow, skipped with --fast)")
        return 0
    if not todo:
        print("No check matches." if a.only else "Nothing to run.")
        return 1

    t0 = time.time()
    results = {}
    # the slow ones first, so they overlap the quick ones
    order = sorted(todo, key=lambda t: not t[2])
    with cf.ThreadPoolExecutor(max_workers=max(1, a.jobs)) as pool:
        futs = [pool.submit(run, name, what) for name, what, _ in order]
        for f in cf.as_completed(futs):
            name, code, text, secs = f.result()
            results[name] = (code, text, secs)
            print(f"{'ok  ' if code == 0 else 'FAIL'} {name} ({secs:.1f} s)", flush=True)

    width = max(len(n) for n, _, _ in checks())
    print("\n" + "check".ljust(width) + "  result   time")
    print("-" * (width + 17))
    failed = []
    for name, _, slow in todo:
        code, text, secs = results[name]
        if code:
            failed.append(name)
        print(f"{name.ljust(width)}  {'pass' if code == 0 else 'FAIL':7}{secs:6.1f} s" + ("  slow" if slow else ""))
    for name in skipped:
        print(f"{name.ljust(width)}  skipped (slow)")
    print("-" * (width + 17))
    print(f"{len(todo) - len(failed)} passed, {len(failed)} failed, {len(skipped)} skipped in {time.time() - t0:.1f} s")

    for name in todo:
        name = name[0]
        code, text, _ = results[name]
        if code or a.verbose:
            tail = text.strip().splitlines()
            print(f"\n==== {name} (exit {code}){'' if a.verbose else ', last lines'}")
            print("\n".join(tail if a.verbose else tail[-25:]))
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
