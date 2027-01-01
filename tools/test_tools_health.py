#!/usr/bin/env python3
"""Checks the test tooling itself:

  * tools/find_unused.py finds a function nothing calls (JS and Python), not one that is called, exported or
    only named in a page, skips "keep: unused" lines, module objects (const X = (() => ...)()) and test_* names,
    and reports a name only tests use separately;
  * tools/run_tests.py lists every tools/test_* file once, its slow list names real files, --only and --fast
    pick the right checks, and a failing check makes it exit 1;
  * tools/jsonout.py write_json keeps the old "updated" time when nothing else changed;
  * the workflows are valid YAML with the expected jobs (when PyYAML is installed).

    python3 tools/test_tools_health.py
"""
import glob, json, os, subprocess, sys, tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)
import find_unused as F  # noqa: E402
import run_tests as R  # noqa: E402
from jsonout import write_json  # noqa: E402

FAILS = []
N = [0]


def check(ok, msg):
    N[0] += 1
    if not ok:
        FAILS.append(msg)
        print("FAIL", msg)


def write(d, name, text):
    p = os.path.join(d, name)
    with open(p, "w", encoding="utf-8") as f:
        f.write(text)
    return p


# ---- find_unused on small made-up files
with tempfile.TemporaryDirectory() as d:
    a = write(d, "a.js", """
const Mod = (() => { function inner() { return 1; } return { inner }; })();
function used() { return 2; }
function dead() { return 3; }
const deadArrow = (x) => x + 1;
const keptArrow = (x) => x;   // keep: unused
async function fromPage() {}
function onlyTested() {}
used();
// dead() in a comment does not count
""")
    page = write(d, "p.html", '<button onclick="fromPage()">x</button>')
    test = write(d, "test_a.js", "onlyTested();")
    dead, tests_only = F.unused([a], [a, page, test], F.JS_DEF, F.JS_SPECIAL)
    names = {n for _, _, n in dead}
    check(names == {"dead", "deadArrow"}, f"JS unused: {sorted(names)}")
    check({n for _, _, n in tests_only} == {"onlyTested"}, f"JS used only by tests: {tests_only}")
    check(all(line > 1 for _, line, _ in dead), "JS line numbers point at the definition")

    py = write(d, "m.py", '''
def used():
    return 1


def dead():  # dead() in a comment does not count
    return used()


def __repr__():
    pass


def test_something():
    pass


def main():
    used()
''')
    dead, _ = F.unused([py], [py], F.PY_DEF, F.PY_SPECIAL)
    check([n for _, _, n in dead] == ["dead"], f"Python unused: {dead}")
    check(dead and dead[0][1] == 6, f"Python line number: {dead}")
    # a name the scripts call (js/worker.js calls the engine by name) counts as used
    js = write(d, "worker.js", 'const entry = { start: "dead" };')
    dead, _ = F.unused([py], [py, js], F.PY_DEF, F.PY_SPECIAL)
    check(not dead, f"a Python name named in a script is used: {dead}")

# the repository itself has no unused function (run_tests.py runs the same with --check)
r = subprocess.run([sys.executable, os.path.join(HERE, "find_unused.py"), "--check"], capture_output=True, text=True)
check(r.returncode == 0, "find_unused --check on the repository:\n" + r.stdout[-1500:])

# ---- run_tests
names = [n for n, _, _ in R.checks()]
tests = sorted(os.path.relpath(p, ROOT).replace(os.sep, "/") for p in glob.glob(os.path.join(HERE, "test_*.py")) + glob.glob(os.path.join(HERE, "test_*.js")))
check(len(names) == len(set(names)), "run_tests: no check twice")
check(sorted(n for n in names if n.startswith("tools/")) == tests, "run_tests: every tools/test_* file is a check")
check(names[:3] == ["syntax", "sw-version", "unused"], f"run_tests: the repository checks come first: {names[:3]}")
for s in R.SLOW:
    check(os.path.exists(os.path.join(ROOT, s)), f"run_tests: slow test {s} exists")
check("tools/test_tools_health.py" not in R.SLOW, "this test is not slow")


def runner(*args):
    return subprocess.run([sys.executable, os.path.join(HERE, "run_tests.py"), *args], cwd=ROOT, capture_output=True, text=True)


r = runner("--list", "--fast")
fast = [l for l in r.stdout.splitlines() if l.strip()]
check(r.returncode == 0 and len(fast) == len(names), f"--list --fast lists every check: {len(fast)} of {len(names)}")
check(all(("skipped with --fast" in l) == (l.split()[0] in R.SLOW) for l in fast), "--list --fast marks exactly the slow ones")
r = runner("--only", "util", "--only", "syntax")
check(r.returncode == 0 and "tools/test_util.js" in r.stdout and "syntax" in r.stdout and "test_share" not in r.stdout,
      "--only picks the matching checks:\n" + r.stdout[-800:])
check("2 passed, 0 failed" in r.stdout, "--only: summary line")
r = runner("--only", "no-such-check")
check(r.returncode == 1 and "No check matches" in r.stdout, "--only with no match exits 1")
# a failing check: a test file that fails, run through run()
with tempfile.TemporaryDirectory() as d:
    bad = write(d, "test_bad.py", "import sys\nprint('broken on purpose')\nsys.exit(3)\n")
    name, code, text, secs = R.run("bad", [sys.executable, bad])
    check(code == 3 and "broken on purpose" in text and secs >= 0, f"run() reports a failing check: {code} {text!r}")
    name, code, text, secs = R.run("missing", ["no-such-program-xyz"])
    check(code == 127, f"run() reports a missing program: {code}")

# ---- jsonout.write_json
with tempfile.TemporaryDirectory() as d:
    p = os.path.join(d, "x.json")
    write_json(p, {"a": 1})
    first = json.load(open(p, encoding="utf-8"))
    check(first.get("updated") and first["a"] == 1, "write_json adds an updated time")
    write(d, "x.json", json.dumps(dict(first, updated="2000-01-01T00:00:00Z")))
    write_json(p, {"a": 1})
    check(json.load(open(p, encoding="utf-8"))["updated"] == "2000-01-01T00:00:00Z", "write_json keeps the time when nothing changed")
    write_json(p, {"a": 2})
    check(json.load(open(p, encoding="utf-8"))["updated"] != "2000-01-01T00:00:00Z", "write_json sets a new time on a change")

# ---- workflows
try:
    import yaml
except ImportError:
    yaml = None
    print("(PyYAML not installed: workflow YAML not parsed)")
if yaml:
    for f in glob.glob(os.path.join(ROOT, ".github", "workflows", "*.yml")):
        with open(f, encoding="utf-8") as fh:
            doc = yaml.safe_load(fh)
        check(isinstance(doc, dict) and doc.get("jobs"), f"{f}: parses, has jobs")
        for job, spec in (doc.get("jobs") or {}).items():
            for st in spec.get("steps", []):
                check(("uses" in st) != ("run" in st), f"{f} {job}: a step has exactly one of uses / run: {st}")
    with open(os.path.join(ROOT, ".github", "workflows", "tests.yml"), encoding="utf-8") as fh:
        t = yaml.safe_load(fh)
    on = t.get("on", t.get(True))
    check("pull_request" in on and on["push"]["branches"] == ["main"], "tests.yml runs on pull requests and pushes to main")
    check(set(t["jobs"]) == {"unit", "browser"}, f"tests.yml jobs: {list(t['jobs'])}")
    runs = " ".join(st.get("run", "") for j in t["jobs"].values() for st in j["steps"])
    for cmd in ("tools/run_tests.py", "tools/smoke_pages.js", "tools/check_a11y.js"):
        check(cmd in runs, f"tests.yml runs {cmd}")

print(f"RESULT: {'all checks passed' if not FAILS else f'{len(FAILS)} of {N[0]} checks FAILED'} ({N[0]} checks)")
sys.exit(1 if FAILS else 0)
