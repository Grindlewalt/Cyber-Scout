"""Cyber-Scout Client: a local server that keeps an offline copy of a Cyber-Scout server's data (docs/SYNC.md part 2).

Pure standard library, Python >= 3.9."""
import os
import sys

BASE_VERSION = "1.1.0"


def _build():
    """What this program was built from: {sha, date} out of the bundle's BUNDLE_VERSION (build/make_bundle.py writes
    "<commit> src-<hash> <date>"), {} when run from source (there the code is what it is, whatever was built last)."""
    root = getattr(sys, "_MEIPASS", None)
    if not root:
        return {}
    try:
        with open(os.path.join(root, "web_bundle", "BUNDLE_VERSION"), encoding="utf-8") as f:
            sha, _, date = (f.read().split() + ["", "", ""])[:3]
        return {"sha": sha, "date": date or None} if sha and sha != "nogit" else {}
    except OSError:
        return {}


BUILD = _build()
VERSION = f"{BASE_VERSION}+{BUILD.get('sha') or 'source'}"      # "1.1.0+d4dc4d4": User-Agent, status, check-in
