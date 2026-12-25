"""Machines, Admin and Activity without a browser: how long the queue takes, words for every action the server logs, the old
Admin addresses, usernames made from names, and nothing in the texts that belongs to one team's network. Runs the real files
in node (tests/fixtures/web_shell.cjs)."""
import json
import re

from server.routers import users
from tests.test_web_shell import ROOT, WEB, node, run

MINE = ("machines.js", "admin.js", "audit.js", "settings.js")
FAMILIES = "auth|events|note|override|picklist|settings|server|sessions|sources|users|machines|processing"


def _logged():
    """Every action name in the server's code (update.* is put together from the action)."""
    got = {f"update.{a}" for a in ("check", "apply", "rollback")}
    for p in (ROOT / "server").rglob("*.py"):
        if "tests" not in p.parts:
            got |= set(re.findall(rf'"((?:{FAMILIES})\.(?!json")[a-z_]+)"', p.read_text()))
    return sorted(got)


@node
def test_every_logged_action_is_a_sentence():
    acts = _logged()
    assert {"machines.join", "processing.release", "sources.auto_setup_undo", "auth.key_created", "server.env"} <= set(acts)
    said = run(f"{json.dumps(acts)}.map(a => CS.auditText({{action: a}}))", ("app.js", "audit.js"))
    missing = [a for a, t in zip(acts, said) if t == re.sub(r"[._]", " ", a)]
    assert not missing, f"web/audit.js has no words for {missing}"


@node
def test_activity_says_what_changed_and_never_a_key():
    def say(action, before=None, after=None, target=""):
        e = json.dumps({"action": action, "before": before, "after": after, "target": target})
        return run(f"[CS.auditText({e}), CS.auditChange({e})]", ("app.js", "audit.js"))
    assert say("machines.update", {"machine": "Shop PC", "paused": False}, {"paused": True}) == ["paused a machine", ""]
    assert say("machines.update", {"machine": "Shop PC", "name": "Shop PC"}, {"name": "Pit PC"}) == ["renamed a machine", "name: Shop PC → Pit PC"]
    assert say("machines.join_failed", None, {"reason": "removed"})[1] == "that machine was removed"
    assert "another device of their own" in say("auth.key_created", None, {"expires_at": 1798187759, "own_device": True})[0]
    assert "teammate" in say("auth.key_created", None, {"expires_at": 1798187759})[0]
    # options are one field on the server: only the switch that moved is said
    opts = lambda on: {"options": {"auto_accept": on, "paused": False, "poll_seconds": 120}}  # noqa: E731
    assert say("settings.update", opts(None), opts(False), "options")[1] == "use good camera set-ups right away: — → off"
    assert say("settings.update", {"addresses": []}, {"addresses": ["https://scout.example.org"]}, "addresses") == [
        "changed the server's addresses", "addresses: — → https://scout.example.org"]
    assert say("settings.security", {"lockdown": None}, {"lockdown": {"on": True, "by": 1, "at": 1798188684.4}})[1] == "read-only: off → on"
    assert say("server.detector", {"bytes": None}, {"bytes": 29360128, "sha256": "ab"}) == ["uploaded the robot detector", "28 MB"]
    assert say("auth.password", None, {"has_password": True, "first": True})[0] == "set a password"
    assert say("override.request", {"entry": {}}, {"entry": {"red": {"0": "frc4911"}}, "request": 1})[1] == "red 4911"


@node
def test_old_admin_addresses_still_lead_somewhere():
    go = lambda tab: run(f"(async () => {{ await CS.globalRoutes.admin('{tab}'); return location.hash; }})()", ("app.js", "admin.js"))  # noqa: E731
    assert go("jobs") == "#/machines" and go("worker") == "#/machines/log/worker"


@node
def test_names_become_usernames_the_server_takes():
    names = ["Sam O’Brien", "Zoë Müller-Lüdenscheidt von und zu Hohenstein", "X", "李伟", " Robin  Diaz Jr. "]
    got = run(f"{json.dumps(names)}.map(CS.usernameFor)", ("app.js", "admin.js"))
    assert got[0] == "sam.obrien" and got[4] == "robin.diaz.jr" and got[3] == ""      # nothing to make one from: the page asks / uses "teammate"
    for u in got[:3] + got[4:]:
        users.check_username(u)


@node
def test_pages_register_under_their_address():
    nav = dict(run("CS.navItems.map(i => [i.key, i.href && i.href('2026wamil')])", ("app.js", *MINE)))
    assert nav["machines"] == "#/machines" and nav["admin"] == "#/admin" and nav["settings"] == "#/settings"
    assert nav["activity"] == "#/activity" and nav["fixes"] == "#/2026wamil/fixes"


def test_no_team_addresses_or_wrong_promises_in_the_texts():
    for f in MINE:
        s = (WEB / f).read_text()
        assert not re.search(r"\b(10\.0\.0\.\d|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d)", s), f
        assert not re.search(r"cancels the active|replaced the unused one", s, re.I), f      # up to five keys work side by side


@node
def test_queue_time_counts_only_machines_that_can_take_the_matches():
    def eta(n, machines):
        d = {"queue": {"groups": [{"n": n, "takers": [m["name"] for m in machines if m["can"]]}, {"n": 9, "takers": []}]},
             "machines": [{"name": m["name"], "per_match_min": m["min"], "now": m.get("now", [])} for m in machines]}
        return run(f"CS.machinesEta({json.dumps(d)})", ("app.js", "machines.js"))
    fast, slow = {"name": "A", "min": 4, "can": True}, {"name": "B", "min": 1, "can": False}
    assert eta(12, [fast, slow]) == "50 min"                                       # 12 x 4 min; B can't take them
    assert eta(12, [fast | {"now": [{"match": "x"}, {"match": "y"}]}]) == "25 min"      # two at once
    assert eta(12, [slow]) is None and eta(12, [fast | {"min": None}]) is None          # nobody knows: say nothing


def machines_page(d, hash_what="", downloads=None):
    """[each card's line, the sheets that opened, what was asked for] of the Machines page for this answer."""
    return run(f"""(async () => {{ const cards = [], sheets = [], stub = () => {{ const q = {{}}; const e = {{dataset: {{}}, style: {{setProperty() {{ }}}}, children: [], innerHTML: '', querySelector: s => q[s] = q[s] || stub(), querySelectorAll: () => [], insertBefore() {{ }}, remove() {{ }}, setAttribute() {{ }}, focus() {{ }}, isConnected: true}}; return e; }};
        const P = Object.fromEntries(['head','sub','ban','grid','offbox','offn','offl','offs','fail','queue','recent','off'].map(k => [k, Object.assign(stub(), {{dataset: {{p: k}}}})]));
        document.querySelector = () => null; document.createElement = () => {{ const e = stub(); cards.push(e); return e; }};
        CS.platform = true; CS.user = {{id: 1, role: 'admin'}}; CS.sheet = o => {{ sheets.push(o.html); return {{dlg: stub(), body: stub(), close() {{ }}}}; }};
        CS.form = () => {{ }}; CS.addresses = () => CS.app('GET', 'addresses'); $app.querySelectorAll = () => Object.values(P); $app.querySelector = () => stub();
        await CS.globalRoutes.machines('{hash_what}'); await new Promise(r => setTimeout(r, 30)); return [cards.map(c => c.querySelector('p').innerHTML), sheets, fetched]; }})()""",
               ("app.js", "setup.js", "machines.js"),
               api={"app/v1/machines": d, "app/v1/addresses": {"addresses": [], "share": "https://scout.example.org", "downloads": {"url": downloads, "files": []}},
                    "app/v1/events": [{"key": "2026aaaa", "name": "Alpha Regional"}, {"key": "2026bbbb", "name": "Beta District"}]})


def _machine(i, name, ev=None, **kw):
    now = [{"event": ev, "match": f"{ev}_qm4", "label": "Q4", "stage": "tracking", "progress": .5, "since": 1000}] if ev else []
    return {"id": i, "kind": "client", "name": name, "state": "working" if ev else "idle", "line": "Tracking Q4" if ev else "Waits for a match", "now": now, "can": {}, "done_today": 0, **kw}


ALL = {"now": 1000, "paused": {"on": False}, "queue": {"line": "Nothing waits", "groups": []}, "recent": [], "failures": []}


@node
def test_a_machine_says_which_competition_it_works_on_when_there_are_two():
    two = machines_page({**ALL, "machines": [_machine("m1", "Shop PC", "2026aaaa"), _machine("m2", "Sam's laptop", "2026bbbb")]})[0]
    assert len(two) == 2 and "Alpha Regional" in two[0] and "Beta District" in two[1]
    assert "Alpha" not in machines_page({**ALL, "machines": [_machine("m1", "Shop PC", "2026aaaa")]})[0][0]


@node
def test_adding_a_machine_without_the_program_shows_only_that_and_makes_no_line():
    d = {**ALL, "machines": [_machine("m1", "Shop PC")]}
    _, sheets, asked = machines_page(d, "add")
    assert len(sheets) == 1 and "cyber-scout clients" in sheets[0] and "data-again" in sheets[0]
    assert "<form" not in sheets[0] and "works once" not in sheets[0] and "Waiting" not in sheets[0]
    _, sheets, _ = machines_page(d, "add", "https://scout.example.org/downloads")
    assert len(sheets) == 1 and "<form" in sheets[0]
