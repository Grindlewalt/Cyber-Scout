"""The web app's shell without a browser: short addresses and what counts as a page, the navigation table, the search box's
results, the team numbers not getting stuck after one failed download, and one hash per file so a release only re-downloads
what changed; what the service worker does on a dead or slow Wi-Fi, the newer-Client rule and what a picklist conflict says.
Runs the real files in node (tests/fixtures/web_shell.cjs, web_sw.cjs)."""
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


@node
def test_a_brief_can_be_opened_at_a_past_moment():
    ts = 1792881000
    got = run(f"[['{EV}','brief','{ts}'], ['{EV}','brief','{EV}_qm43','{ts}'], ['{EV}','brief','{EV}_qm43'], ['{EV}','brief','nonsense']].map(p => [routeOk(p), activeKey(p)])",
              files=("app.js",))
    assert [bool(x[0]) for x in got][:3] == [True] * 3 and got[0][1] == "dash"


@node
def test_a_competition_says_what_is_still_missing():
    day = "new Date(Date.now() + 864e5).toISOString().slice(0, 10)"
    line = "One thing left: choose the match video."
    got = run(f"""[{{ready: false, ready_line: {json.dumps(line)}}}, {{ready: true, ready_line: 'Ready.'}}, {{ready: null, needs_setup: true}}, {{ready: null}}]
        .map(x => compLeft({{key: '{EV}', start: {day}, end: {day}, start_date: {day}, end_date: {day}, ...x}}))""")
    assert got == [line, "", "Needs video setup", ""]


@node
def test_up_to_four_teams_can_be_compared_by_address():
    f = "4911,2910,488,9990"
    assert [bool(x) for x in run(f"['{f}', '{f},1318', '4911', 'x'].map(t => routeOk(['{EV}', 'selection', 'compare', t]))")] == [True, False, True, False]


@node
def test_every_link_in_the_scripts_leads_to_a_page_that_exists():
    src = {p.name: p.read_text() for p in WEB.glob("*.js")}
    code = "\n".join(src.values())
    pages = set(re.findall(r"CS\.(?:globalRoute|route)\(\"([a-z]+)\"", code)) | {"dash", "m", "a", "t", "i"}      # (the last ones are app.js's own)
    asked = {(f, m) for f, t in src.items() for m in re.findall(r"#/(?:\$\{[^}]*\}\)?\}?/)?([a-z][a-z0-9_-]*)(?=[\"'`/?])", t)}
    assert len(asked) > 40
    assert not sorted((f, m) for f, m in asked if m not in pages)


def test_the_theme_files_are_what_the_design_lab_builds(tmp_path):
    """web/themes.css and web/theme.js are generated (lab/tools/site-themes.mjs): an edit by hand would be lost by the next build."""
    if not shutil.which("node"):
        pytest.skip("node isn't installed")
    for d in ("tools", "ext", "fonts"):
        shutil.copytree(ROOT / "lab" / d, tmp_path / "lab" / d)
    for f in ("themes.js", "lab.css"):
        shutil.copy(ROOT / "lab" / f, tmp_path / "lab" / f)
    r = subprocess.run(["node", str(tmp_path / "lab/tools/site-themes.mjs")], capture_output=True, text=True, timeout=30)
    assert r.returncode == 0, r.stderr
    css = (tmp_path / "web/themes.css").read_text()
    assert css == (WEB / "themes.css").read_text() and (tmp_path / "web/theme.js").read_text() == (WEB / "theme.js").read_text()
    assert "lab only" not in css and css.count("{") == css.count("}")


def test_no_style_is_for_something_no_page_draws():
    """Every class a stylesheet names is written somewhere in the scripts or the page: rules of removed parts go with them."""
    code = "\n".join(p.read_text() for p in WEB.glob("*.js")) + INDEX
    words = set(re.findall(r"[\w-]+", code))
    built = set(re.findall(r"([\w-]+-)\$\{", code)) | set(re.findall(r"[\"'`]([\w-]+-)[\"'`]\s*\+", code))      # "lo-" + id
    for f in ("style.css", "themes.css"):
        css = re.sub(r"/\*.*?\*/", "", (WEB / f).read_text(), flags=re.S)
        sel = re.sub(r"\{[^{}]*\}", "{}", css)                                       # selectors only, no values
        used = set(re.findall(r"\.(-?[A-Za-z_][\w-]*)", re.sub(r"url\([^)]*\)|\"[^\"]*\"", "", sel)))
        assert len(used) > 40, f
        assert not sorted(c for c in used if c not in words and not any(c.startswith(b) for b in built)), f


ASKED = {"cameras": "sources", "laptop": "machines", "gpu": "machines", "add a laptop": "#/account", "invite": "#/account", "how do i add a phone": "#/account",
         "password": "#/account", "theme": "settings", "offline": "settings", "wifi": "settings", "help": "words", "glossary": "words",
         "who changed": "activity", "print": "/brief", "disk": "admin", "update": "#/admin/updates", "server status": "#/admin", "tba key": "#/admin/settings"}


@node
def test_search_finds_pages_by_the_words_people_use():
    setup = f"""(async () => {{ CS.platform = true; CS.user = {{id: 1, role: ROLE}}; const R = ['viewer', 'scout', 'strategist', 'admin']; CS.can = r => R.indexOf(ROLE) >= R.indexOf(r);
        CS.app = async () => [{{key: '{EV}', name: 'Test event'}}]; CS.addDevice = CS.routes.brief = () => 0;
        for (const k of ['settings', 'machines', 'sources', 'activity', 'words', 'admin']) {{ CS.globalRoutes[k] = () => 0; CS.nav({{key: k, href: () => '#/' + k}}); }}
        const D = await CS.jump.load('{EV}'); return {json.dumps(list(ASKED))}.map(q => CS.jump.find(q, D).slice(0, 2).map(x => x.href)); }})()"""
    got = dict(zip(ASKED, run(setup.replace("ROLE", "'admin'"), ("app.js", "setup.js", "jump.js"))))
    for q, want in ASKED.items():
        assert any(want in h for h in got[q]), (q, got[q])
    scout = dict(zip(ASKED, run(setup.replace("ROLE", "'scout'"), ("app.js", "setup.js", "jump.js"))))
    assert not any("admin" in h or "sources" in h for l in scout.values() for h in l)       # a page this account can't open isn't offered


@node
def test_a_newer_client_is_told_from_the_same_one():
    a, b = "1f2e3d4c5b6a79880011223344556677889900aa", "9f2e3d4c5b"
    dl = lambda v, url="http://192.168.1.20:7560/downloads": {"version": v, "url": url}  # noqa: E731
    cases = [({"build": {"sha": a}}, dl(b), True), ({"build": {"sha": a}}, dl(a[:10]), False), ({"version": f"1.1.0+{a[:7]}"}, dl(b), True), ({"version": f"1.1.0+{a[:7]}"}, dl(a), False),
             ({"version": "1.1.0+source"}, dl(b), False), ({"version": "1.1.0"}, dl(b), False), ({"build": {"sha": a}}, dl(None), False), ({"build": {"sha": a}}, dl(b, None), False)]
    got = run(f"{json.dumps([c[:2] for c in cases])}.map(([st, d]) => CS.sync.newerClient(st, d))", ("app.js", "sync.js"))
    assert got == [c[2] for c in cases]


@node
def test_a_picklist_conflict_says_what_each_button_loses():
    mine = {"stars": ["frc1"], "dnp": [], "order": [], "weights": {}, "taken": ["frc5"], "tiers": {"frc1": 1}}
    theirs = {"stars": ["frc1", "frc2"], "dnp": ["frc9"], "order": [], "weights": {}, "taken": ["frc7"], "tiers": {}}
    it = {"body": {"data": mine, "base_marks": {"taken": [], "tiers": {}}}, "current": {"data": theirs, "updated_by": {"id": 2, "display_name": "Sam"}}}
    say = " ".join(run(f"CS.sync.conflictText({json.dumps(it)})", ("app.js", "sync.js")))
    assert "Sam saved the picklist" in say and "star on 2" in say and "do-not-pick on 9" in say
    assert "marked taken and first or second picks from both lists are kept" in say
    it["body"]["data"] = theirs
    assert "Both lists are the same" in " ".join(run(f"CS.sync.conflictText({json.dumps(it)})", ("app.js", "sync.js")))


def test_the_page_and_the_worker_send_a_list_with_the_same_code():
    # what may be sent again and what is a teammate's: decided once, in the page's files, which the worker loads
    assert re.search(r"importScripts\(.*sync\.js.*picks\.js", (WEB / "sw.js").read_text())


LETTER = {**API, f"{EV}/event.json": {**EVENT, "teams": TEAMS + [{"key": "frc9990B", "number": 9990, "nickname": "Practice bot", "rank": 22},
                                                                {"key": "frc9990", "number": 9990, "nickname": "First bot", "rank": 23}]}}


@node
def test_a_practice_robot_with_a_letter_has_its_own_page_and_is_never_the_other_one():
    assert run("['9990b','9990B','frc9990b','9990','99901b2','990bb'].map(CS.teamKeyOf)") == ["frc9990B", "frc9990B", "frc9990B", "frc9990", None, None]
    assert run(f"['frc9990B','frc9990','frc9990bb'].map(x => !!routeOk(['{EV}', 't', x]))") == [True, True, False]
    assert run(f"[['teams','9990b'],['team','9990b'],['t','frc9990b'],['9990B'],['selection','compare','frc4911,9990b']].map(l => oldLink(['{EV}', ...l]))") == [
        f"#/{EV}/{x}" for x in ("teams/frc9990B", "t/frc9990B", "t/frc9990B", "t/frc9990B", "selection/compare/4911,9990B")]
    typed = run(f"(async () => {{ const D = await CS.jump.load('{EV}'); return ['9990b', '9990'].map(q => CS.jump.find(q, D).map(x => x.id)); }})()", ("app.js", "jump.js"), api=LETTER)
    assert typed[0][0] == "t:frc9990B" and "t:frc9990" not in typed[0] and typed[1][0] == "t:frc9990"


# elements by id that keep what is written into them
ELS = "const E = {}, mk = document.createElement; document.getElementById = id => E[id] = E[id] || mk();"


@node
@pytest.mark.parametrize("role,tabs", [("scout", ["dash", "schedule", "teams", "notes"]), ("strategist", ["dash", "schedule", "teams", "picklist"])])
def test_a_scouts_phone_has_notes_in_the_tab_bar_and_the_rest_under_more(role, tabs):
    bar, more = run(f"""(() => {{ {ELS} CS.platform = true; CS.user = {{id: 1, role: '{role}', username: 'x'}};
        CS.redrawNav(); return [E.tabbar.innerHTML, E.msbody.innerHTML]; }})()""", ("app.js", "setup.js", "schedule.js", "quant.js", "rankings.js", "notes.js"), hash=f"#/{EV}")
    assert re.findall(r'data-navkey="(\w+)"', bar) == tabs
    assert {"notes", "picklist"} - set(tabs) <= set(re.findall(r'data-navkey="(\w+)"', more))


@node
def test_signing_out_asks_first_when_there_is_no_way_back_in_or_something_waits():
    out = lambda user, waits: run(f"""(async () => {{ let q = null; CS.platform = true; CS.user = Object.assign({{id: 1, role: 'scout', username: 'leo'}}, {json.dumps(user)});
        CS.sync = {{pending: () => {json.dumps(waits)}, signedOut() {{ }}, device: 'phone'}}; CS.ask = async o => {{ q = o.html; return false; }}; await CS.signOut(); return [q, !!CS.user]; }})()""", ("app.js", "setup.js"))  # noqa: E731
    say, still = out({"password_set": False}, [{"path": f"events/{EV}/notes"}, {"path": f"events/{EV}/notes"}])
    assert still and "new link from your admin" in say and "<b>leo</b>" in say and "2 notes haven't reached the server yet" in say and "on this phone" in say
    say, still = out({"password_set": True}, [{"path": f"events/{EV}/picklists/main"}])
    assert still and "1 change hasn't" in say and "new link" not in say
    assert out({"password_set": True}, []) == [None, False]            # nothing to lose: no question
    assert out({}, []) == [None, False]                                # an older server doesn't say: no scare


@node
def test_a_page_that_draws_itself_again_leaves_an_open_sheet_alone():
    assert run("(() => { let n = 0; const mk = document.createElement; document.createElement = () => { const d = mk(); d.open = true; d.close = () => { n++; }; return d; };"
               "CS.sheet({title: 'x'}); const a = []; CS.platform = false; route(false); a.push(n); route(); a.push(n); return a; })()", hash=f"#/{EV}/words") == [0, 1]


READY = {"ready": False, "headline": "2 things left. First: put the robot detector file on the server.", "phase": "before", "at": 9e9, "checks": [
    {"key": "worker", "label": "Tracking", "state": "ok", "detail": "It runs."},
    {"key": "detector", "label": "Robot detector", "state": "bad", "detail": "No file.", "upload": "detector"},
    {"key": "recorder", "label": "Recorder", "state": "bad", "detail": "It isn't running.", "href": "#/machines/log/recorder", "cmd": "cyber-scout restart recorder"}]}


def strip(ans, role="admin", js=""):
    """The line and the list of CS.readyStrip for this answer of the server."""
    return run(f"""(async () => {{ const kid = {{}}, box = {{querySelector: s => kid[s] = kid[s] || {{innerHTML: '', querySelectorAll: () => []}}, setAttribute() {{ }}, addEventListener() {{ }}, remove() {{ }}}};
        document.createElement = () => box; document.hidden = false; CS.platform = true; CS.user = {{id: 1, role: '{role}'}}; {js}
        await CS.readyStrip({{isConnected: true, replaceChildren() {{ }}}}, '{EV}', {{full: true}}); return [kid['.rdy-a'].innerHTML, kid['.rdy-list'].innerHTML]; }})()""",
               ("app.js", "setup.js", "ready.js", "machines.js"), api={**API, f"app/v1/events/{EV}/readiness": ans})


@node
def test_what_is_missing_comes_with_the_button_or_the_command_for_it():
    det = {**READY, "next": {"text": "Put it there", "detail": "No file.", "href": None, "action": None, "cmd": None, "upload": "detector"}}
    line, rows = strip(det)
    assert "data-up" in line and "data-up" not in rows                 # one place to upload it, not two
    assert 'data-cmd="cyber-scout restart recorder"' in rows
    line, rows = strip(det, "strategist")
    assert "data-up" not in line + rows and "data-cmd" not in line + rows and "An admin can fix this." in line
    odd = {**READY, "next": {"detail": "x", "cmd": '"><img src=x>', "upload": None}}
    assert "<img" not in strip(odd)[0]


@node
def test_resume_processing_resumes_instead_of_opening_a_page():
    off = {**READY, "headline": "One thing left: turn tracking back on.", "next": {"text": "Turn it on", "detail": "Tracking is paused.", "href": "#/machines", "action": "Resume processing"},
           "checks": [{"key": "worker", "label": "Tracking", "state": "bad", "detail": "Tracking is paused.", "href": "#/machines"}]}
    line, _ = strip(off, js="CS.setProcessing({paused: true});")
    assert "data-resume-all" in line and "href" not in line
    line, rows = strip(off, js="CS.setProcessing({paused: false});")       # pressed: the server itself says so half a minute later
    assert "coming back on" in line and "data-resume-all" not in line and "is paused" not in rows


def sw(script):
    r = subprocess.run(["node", str(ROOT / "tests/fixtures/web_sw.cjs"), str(WEB)], capture_output=True, text=True, timeout=30, input=script)
    assert r.returncode == 0, r.stderr
    return json.loads(r.stdout)


D, E_ = f"api/{EV}/dashboard.json", f"api/{EV}/event.json"
COPY = f"put('cs-data', '{D}', '{{\"n\":1}}'); put('cs-data', '{E_}', '{{\"n\":1}}'); const o = {{}};"


@node
def test_on_a_dead_wifi_pages_come_from_the_copy_without_waiting_each_time():
    o = sw(f"""{COPY} net(() => null); o.a = await ask('{D}'); o.b = await ask('{E_}'); o.c = await ask('api/{EV}/mp/x.json'); o.d = await ask('api/{EV}/mp/y.json');
        o.s = await ask('app/v1/session'); return o""")
    assert o["a"]["src"] == o["b"]["src"] == "stale" and o["a"]["ms"] <= 1500 and o["b"]["ms"] == 0
    assert o["c"]["status"] == o["d"]["status"] == 503 and o["c"]["ms"] <= 3000 and o["d"]["ms"] <= 1000     # not saved here: said soon
    assert o["s"]["status"] == 503 and o["s"]["ms"] == 1000                                   # the app starts with who it remembers


@node
def test_a_file_that_is_not_here_waits_for_a_slow_server_but_not_for_a_dead_one():
    dead = sw(f"net(() => null); return await ask('api/{EV}/mp/x.json')")
    assert dead["status"] == 503 and dead["ms"] <= 6000
    slow = sw(f"net(p => p.startsWith('api/') ? {{ms: 9000, body: '1'}} : {{ms: 1500}}); return await ask('api/{EV}/mp/x.json')")
    assert (slow["status"], slow["body"], slow["ms"]) == (200, "1", 9000)


@node
def test_the_page_hears_about_newer_numbers_only_when_they_differ():
    slow = "net(() => ({ms: 4000, body: '{\"n\":%d}'})); const a = await ask('" + D + "'); await sleep(5000); return [a.src, a.body, said.filter(m => m.type === 'cs-data').length, await ask('" + D + "')]"
    src, body, told, again = sw(COPY + slow % 2)
    assert (src, body, told) == ("stale", '{"n":1}', 1) and again["body"] == '{"n":2}'
    assert sw(COPY + slow % 1)[2] == 0
    # shown without asking while nobody answered: heard when the connection is back
    back = sw(f"""{COPY} net(() => null); for (let i = 0; i < 4; i++) await ask(i % 2 ? '{D}' : '{E_}'); const n = said.filter(m => m.type === 'cs-data').length; message({{type: 'online'}}); await sleep(1); return [n, said.filter(m => m.type === 'cs-data').length]""")
    assert back == [0, 1]


@node
def test_a_new_release_is_kept_only_with_its_files():
    html = "<script src=\"app.js?v=NEW\"></script><link rel=\"cs-lazy\" data-lazy=\"admin\" href=\"admin.js?v=NEW\">"
    body = f"""const H = v => {json.dumps(html)}.replaceAll('NEW', v); put('cs-shell-abc', '', H('old'), 'text/html'); put('cs-shell-abc', 'app.js?v=old', 'x', 'text/javascript');
        net(p => p === '' ? {{ms: 100, body: H('new'), type: 'text/html'}} : null); const a = await ask('', {{nav: true}}); await sleep(1000);
        net(() => null); const b = await ask('', {{nav: true}}); WITH return [a.body.includes('new'), b.body.includes('old'), b.ms]"""
    assert sw(body.replace("WITH", "")) == [True, True, 1200]
    got = sw(body.replace("net(p => p === ''", "put('cs-shell-abc', 'app.js?v=new', 'x', 'text/javascript'); net(p => p === ''").replace("WITH", ""))
    assert got == [True, False, 1200]                                                           # its files are here: the new one opens offline too


@node
def test_downloads_and_writes_are_left_to_the_browser():
    assert sw("net(() => ({})); return [await ask('downloads/client.zip', {nav: true}), await ask('app/v1/events', {method: 'POST'}), await ask('media/x.mp4')]") == [{"native": True}] * 3


@node
def test_when_the_page_knows_the_server_is_gone_its_files_come_at_once():
    o = sw(f"{COPY} net(() => null); message({{type: 'lost'}}); o.a = await ask('{D}'); o.s = await ask('app/v1/session'); return o")
    assert o["a"]["src"] == "stale" and o["a"]["ms"] == 0 and o["s"]["ms"] == 1000


@node
def test_newer_numbers_never_take_a_running_video_away():
    """the page redraws itself when the server is back, unless somebody is in the middle of something: watching counts, however the
    video was started (the space key, the headphones)"""
    def back(then):
        return run(f"""(async () => {{ const seen = [], h = o => ({{status: 200, headers: new Headers(o)}});
            document.querySelector = () => null; document.fullscreenElement = null; document.activeElement = null; document.hidden = false; navigator.onLine = true; CS.user = {{id: 1, role: 'scout'}}; await CS.sync.ready; let n = 0; route = () => {{ n++; }}; const mk = document.createElement; document.createElement = () => {{ const e = mk(); seen.push(e); return e; }}; await new Promise(r => setTimeout(r, 50)); n = 0;
            const inApp = {{closest: () => true}}; {then}
            CS.sync.seen('x', h({{'x-cs-src': 'offline', 'x-cs-at': String(Date.now() - 36e5)}})); CS.sync.seen('x', h({{}})); await new Promise(r => setTimeout(r, 700)); return [n, seen.filter(e => /Newer numbers/.test(e.innerHTML)).length]; }})()""", ("app.js", "sync.js"))
    assert back("") == [1, 0]
    assert back("heard.play.forEach(f => f({target: inApp}));") == [0, 1]


@node
def test_a_team_number_with_a_letter_is_no_competition():
    seen = run("['2026wamil', '9990b', '99901', '2026a1'].map(t => EVK.test(t))")
    assert seen == [True, False, False, True]
    pats = re.findall(r"EVK(?:_RE)? = (/.+?/);", (WEB / "app.js").read_text() + (WEB / "sync.js").read_text())
    assert len(pats) == 2 and len(set(pats)) == 1


@node
def test_commands_are_written_the_way_this_server_knows_them():
    """only updated from the web: there is no short `cyber-scout`, and GET admin/update says what to type"""
    said = run("""(() => { const was = [CS.cmd('cyber-scout doctor'), CS.noCmd('p', 'x')]; const b = {dataset: {cmd: 'cyber-scout doctor'}}, el = {querySelector: () => b}, gone = []; let hint = 1;
        document.querySelectorAll = q => q === '.cs-cmd' ? [el] : q === '[data-nocmd]' ? [{remove() { hint = 0; }}] : [];
        CS.setCommand(null); CS.setCommand('bash /srv/$& x/cyber-scout'); return [...was, el.innerHTML, hint, CS.cmd('cyber-scout logs worker'), CS.cmd('sudo ./app/x.sh'), CS.noCmd('p', 'x')]; })()""")
    assert ">cyber-scout doctor<" in said[0] and "No such command?" in said[1]
    assert ">bash /srv/$&#38; x/cyber-scout doctor<" in said[2].replace("&amp;", "&#38;") and said[3] == 0
    assert "x/cyber-scout logs worker" in said[4] and ">sudo ./app/x.sh<" in said[5] and said[6] == ""


@node
@pytest.mark.parametrize("ranks,asked", [({"teams": [], "district": None}, []), (None, []), ({"teams": [], "district": "2026pnw"}, ["selection/index.json", "selection.json"])])
def test_alliance_odds_are_only_looked_for_at_district_events(ranks, asked):
    api = {k: v for k, v in {**API, f"{EV}/rankings.json": ranks}.items() if v is not None}
    got = run(f"(async () => {{ const a = CS.hasOdds('{EV}'); await new Promise(r => setTimeout(r, 1700)); return [a, fetched]; }})()", ("app.js", "quant.js", "rankings.js"), api=api)
    assert got[0] is False and [u.split(f"{EV}/")[1] for u in got[1] if "selection" in u] == asked


@node
def test_the_form_to_fix_a_robot_comes_into_view_once_it_is_drawn():
    """what was fixed before is read first: on a slow connection the form is drawn a second after the tap"""
    log = run("""(async () => { CS.platform = true; CS.user = {id: 1, role: 'admin'}; const log = []; let html = '', go; const nop = () => ({});
        const el = {hidden: true, isConnected: true, contains: () => false, set innerHTML(v) { html = v; if (v) log.push('drawn'); }, get innerHTML() { return html; }, querySelectorAll: () => [], getBoundingClientRect: () => ({top: 700, bottom: 1200}),
          querySelector: q => q === 'select' ? (html ? {focus: o => log.push('focus ' + o.preventScroll)} : null) : {}, scrollIntoView: o => log.push('scroll ' + o.block)};
        CS.app = () => new Promise(r => { go = r; }); const f = CS.idFix.mount(el, '2026wamil', '2026wamil_qm3', [{idx: 0, alliance: 'red', team: 'frc1', label: '1', color: 'red'}], {red: ['frc1'], blue: []});
        f.open(); await new Promise(r => setTimeout(r, 30)); log.push('answer'); go({overrides: {}, pending: [], mode: 'direct'}); await new Promise(r => setTimeout(r, 30)); return log; })()""", ("app.js", "setup.js", "notes.js"))
    assert log == ["answer", "drawn", "scroll start", "focus true"]
