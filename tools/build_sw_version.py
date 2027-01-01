#!/usr/bin/env python3
"""Sets VERSION in sw.js (the service worker) from the contents of the site's own files (pages, scripts, styles,
Python engine, icons, manifest; not data/, which the worker refreshes by itself). A new VERSION makes browsers
install the worker again: it drops the old caches and open pages show "A new version of this site is available".

The site stays fresh without it (pages and scripts are fetched network first), so this is optional before a
deploy; it only makes the update notice appear sooner and clears old saved files.

    python3 tools/build_sw_version.py          # write the new VERSION
    python3 tools/build_sw_version.py --check  # exit 1 if VERSION is out of date
"""
import argparse, hashlib, os, re, sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DIRS = ("js", "css", "python", "icons")
TOP = (".html", ".webmanifest")


def site_files():
    out = [f for f in os.listdir(ROOT) if f.endswith(TOP)]
    for d in DIRS:
        p = os.path.join(ROOT, d)
        if os.path.isdir(p):
            out += [os.path.join(d, f) for f in os.listdir(p) if not f.startswith(".") and os.path.isfile(os.path.join(p, f))]
    return sorted(out)


def version():
    h = hashlib.sha256()
    for f in site_files():
        h.update(f.encode() + b"\0")
        with open(os.path.join(ROOT, f), "rb") as fh:
            h.update(fh.read())
    return "v-" + h.hexdigest()[:12]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--check", action="store_true")
    a = ap.parse_args()
    path = os.path.join(ROOT, "sw.js")
    src = open(path, encoding="utf-8").read()
    m = re.search(r'const VERSION = "([^"]*)";', src)
    if not m:
        sys.exit("sw.js has no VERSION line")
    want = version()
    if a.check:
        print(f"sw.js VERSION {m.group(1)}, files {want}: " + ("up to date" if m.group(1) == want else "out of date"))
        sys.exit(0 if m.group(1) == want else 1)
    if m.group(1) != want:
        open(path, "w", encoding="utf-8").write(src.replace(m.group(0), f'const VERSION = "{want}";'))
    print(f"sw.js VERSION = {want}")


if __name__ == "__main__":
    main()
