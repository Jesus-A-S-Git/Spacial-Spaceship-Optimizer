"""Writing the data/*.json files the tools make (shared by tools/layout_types_top.py and tools/loadouts_top.py)."""
import json, os, time


def write_json(path, doc):
    """Write doc; when only `updated` would change, keep the old file's time so the file stays the same.
    Returns the file size in KB."""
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
