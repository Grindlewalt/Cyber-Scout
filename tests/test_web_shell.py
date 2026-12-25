"""The web app's shell without a browser: short addresses and what counts as a page, the navigation table, the search box's
results, the team numbers not getting stuck after one failed download, and one hash per file so a release only re-downloads
what changed. Runs the real files in node (tests/fixtures/web_shell.cjs)."""
import json
import re
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
WEB = ROOT / "web"
INDEX = (WEB / "index.html").read_text()
node = pytest.mark.skipif(not shutil.which("node"), reason="node isn't installed")

EV = "2026wamil"
TEAMS = [{"key": f"frc{n}", "number": n, "nickname": nick, "rank": r} for n, nick, r in
         ((2910, "Jack in the Bot", 1), (4911, "CyberKnights", 18), (491, "Radio <b>", 20), (43, "Forty-three", 21))]


def _match(key, label, red, blue, score=None, t=1000):
    s = score or (None, None)
    side = lambda teams, v: {"teams": teams, "score": v}  # noqa: E731
    return {"key": f"{EV}_{key}", "label": label, "short": label, "time": t, "state": "done" if score else "queued",
            "red": side(red, s[0]), "blue": side(blue, s[1])}


EVENT = {"name": "Test event", "teams": TEAMS, "matches": [
    _match("qm4", "Qual 4", ["frc4911"], ["frc2910"], (90, 120), 1000),
    _match("qm40", "Qual 40", ["frc491"], ["frc43"], (50, 40), 2000),
    _match("qm43", "Qual 43", ["frc4911"], ["frc491"], None, 3000),
    _match("sf10m1", "SF 10", ["frc2910"], ["frc43"], None, 4000)]}
API = {f"{EV}/event.json": EVENT, f"{EV}/schedule.json": {"team": "frc4911", "matches": []},
       "events.json": [{"key": EV, "name": "Test event"}, {"key": "2026wagg", "name": "Girls Generation"}]}


def run(expr, files=("app.js",), **opt):
    r = subprocess.run(["node", str(ROOT / "tests/fixtures/web_shell.cjs"), str(WEB), expr], capture_output=True, text=True, timeout=30,
                       input=json.dumps({"files": list(files), "api": API, **opt}))
    assert r.returncode == 0, r.stderr
    return json.loads(r.stdout)


@node
def test_what_people_type_becomes_a_match_or_a_team():
    typed = {"q43": "qm43", "Q43": "qm43", "qm43": "qm43", "qual 43": "qm43", "SF10-1": "sf10m1", "sf10m1": "sf10m1", f"{EV}_qm43": "qm43"}
    got = run(f"{json.dumps(list(typed))}.map(x => CS.matchKeyOf('{EV}', x))")
    assert got == [f"{EV}_{v}" for v in typed.values()]
    assert run("['2910','frc2910','FRC2910'].map(CS.teamKeyOf)") == ["frc2910"] * 3
    assert run(f"['picklist','q','frc'].map(x => CS.teamKeyOf(x) || CS.matchKeyOf('{EV}', x) || null)") == [None] * 3


@node
def test_every_page_is_called_the_same_and_listed_once():
    # a page's own file and the shell's table both name "defense"; the table's label, group and order win
    items = run("(CS.nav({key: 'defense', label: 'Old name', order: 99, href: () => '#/x'}), CS.nav({key: 'defense', href: () => '#/y'}), CS.navItems.map(i => [i.key, i.label]))")
    keys = [k for k, _ in items]
    assert len(keys) == len(set(keys)) and dict(items)["defense"] == "Defense"


@node
def test_team_numbers_come_back_after_one_failed_download():
    got = run(f"(async () => {{ const a = await scoutData('{EV}'); await new Promise(r => setTimeout(r, 20)); const b = await scoutData('{EV}'); return [!!(a && a.teams), !!(b && b.teams)]; }})()",
              api={**API, f"{EV}/scout.json": ["seq", [None, {"teams": [{"team": "frc2910"}]}]]})
    assert got == [False, True]


@node
@pytest.mark.parametrize("typed,first", [
    ("2910", "t:frc2910"), ("frc2910", "t:frc2910"), ("jack", "t:frc2910"),
    ("43", f"m:{EV}_qm43"),            # one or two digits: a match first, then the team
    ("q4", f"m:{EV}_qm4"), ("sf", f"m:{EV}_sf10m1"), ("next", f"m:{EV}_qm43"), ("last ma", f"m:{EV}_qm4"),
    ("sched", "p:schedule"), ("epa", "w:epa"), ("girls", "c:2026wagg")])
def test_search_puts_the_likely_thing_first(typed, first):
    ids = run(f"(async () => {{ const D = await CS.jump.load('{EV}'); return CS.jump.find({json.dumps(typed)}, D).map(x => x.id); }})()", ["app.js", "schedule.js", "jump.js"])
    assert ids and ids[0] == first, ids


@node
def test_search_results_carry_the_next_steps_and_escape_names():
    d = run(f"(async () => {{ const D = await CS.jump.load('{EV}'); return [CS.jump.find('2910', D)[0], CS.jump.find('zzz', D), CS.jump.find('491', D)[0]]; }})()", ["app.js", "jump.js"])
    assert [a["href"] for a in d[0]["acts"]] == [f"#/{EV}/t/frc2910", f"#/{EV}/selection/defense/frc2910", f"#/{EV}/match/{EV}_qm4", f"#/{EV}/selection/compare/4911,2910"]
    assert d[1] == [] and d[2]["id"] == "t:frc491" and "<b>" not in d[2]["sub"]


def test_index_has_no_inline_code_and_the_right_order():
    srcs = re.findall(r'<script src="([^"]+)"></script>', INDEX)
    assert len(srcs) == INDEX.count("<script") and not re.search(r"\son[a-z]+=\"", INDEX)       # CSP: script-src 'self'
    at = {s: i for i, s in enumerate(srcs)}
    assert at["app.js"] < min(at[s] for s in ("matchfield.js", "setup.js", "pull.js", "ready.js", "picks.js", "jump.js"))
    lazy = re.findall(r'data-lazy="[^"]+" href="([^"]+)"', INDEX)
    assert {"admin.js", "audit.js", "sources.js"} == set(lazy) and not set(lazy) & set(srcs)     # only when their pages open
    assert all((WEB / f).exists() for f in lazy)


@pytest.mark.skipif(not (shutil.which("md5sum") and shutil.which("bash")), reason="needs bash and md5sum")
def test_a_release_changes_only_the_addresses_of_the_files_that_changed(tmp_path):
    run_line = (ROOT / "web/Dockerfile").read_text().split("RUN cd /usr/share/nginx/html && ", 1)[1].split("&& for f in *.html")[0]
    script = run_line.replace("\\\n", " ").strip()

    def stamps(change=None):
        d = tmp_path / (change or "a")
        d.mkdir()
        for f in [*WEB.glob("*.js"), *WEB.glob("*.css"), WEB / "index.html"]:
            shutil.copy(f, d)
        if change:
            with (d / change).open("a") as fh:
                fh.write("\n/* fixed */\n")
        subprocess.run(["bash", "-ec", script], cwd=d, check=True, capture_output=True, timeout=30)
        return dict(re.findall(r'(?:src|href)="([\w.-]+\.(?:js|css))\?v=([0-9a-f]{10})"', (d / "index.html").read_text()))

    a, b = stamps(), stamps("style.css")
    assert {"app.js", "jump.js", "style.css", "admin.js", "sync.js"} <= set(a)
    # sync.js carries the hash of everything: it registers the service worker as sw.js?v=<that>, a new one per release
    assert {f for f in a if a[f] != b[f]} == {"style.css", "sync.js"}
