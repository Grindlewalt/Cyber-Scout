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


@node
def test_set_up_is_ticked_only_when_the_computer_said_so():
    ready = lambda **kw: run(f"CS.machineReady({json.dumps(_machine('m1', 'Pit laptop', **kw))})", ("app.js", "machines.js"))  # noqa: E731
    assert not ready(line="Ready: nothing to do right now")                                       # just joined: it hasn't said a word yet
    assert not ready(state="working", mode="clip", line="Setting itself up (one time)")            # only records, still downloading its tools
    assert not ready(state="working", mode="track", line="Measuring how fast it is") and not ready(state="paused", line="Waits")
    assert ready(mode="clip") and ready(gpu="RTX 4060", per_match_min=4) and ready(ev="2026aaaa")
    assert ready(state="working", mode="clip", line="Recording") and ready(state="working", mode="clip", line="Recording a livestream")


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


def _before_restart(machines, press):
    """What the question before a restart says: {updates page or server settings, the button pressed} with these machines."""
    st = {"installed": True, "state": "idle", "pending": None, "progress": [], "changelog": [{"short": "abc1234", "sha": "abc1234f", "subject": "x", "date": 1000}], "current": {"short": "1111111", "sha": "1", "date": 900},
          "latest": {"short": "abc1234", "sha": "abc1234f", "date": 1000}, "previous": {"short": "0000000", "sha": "0", "subject": "older"}, "checked_at": 1000}
    return run(f"""(async () => {{ const all = [], asked = [], stub = () => {{ const q = {{}}, e = {{dataset: {{}}, style: {{}}, innerHTML: '', isConnected: true, querySelector: s => q[s] = q[s] || stub(), querySelectorAll: () => [], setAttribute() {{ }}, addEventListener() {{ }}, append() {{ }}, insertAdjacentHTML() {{ }}, scrollIntoView() {{ }}, parentElement: {{ }}, classList: {{add() {{ }}, toggle() {{ }}}}}}; all.push(e); return e; }};
        CS.platform = true; CS.user = {{id: 1, role: 'admin'}}; CS.healthList = () => {{ }}; globalThis.confirm = m => {{ asked.push(m); return false; }}; $app.querySelector = () => stub(); $app.querySelectorAll = () => [];
        document.getElementById = () => stub(); await CS.globalRoutes.admin('status'); await new Promise(r => setTimeout(r, 50));
        const b = {{dataset: {{u: '{press}'}}, disabled: false}}; for (const e of all) if (e.onclick) await e.onclick({{target: {{closest: () => b}}}}); return [asked, b.disabled, fetched.filter(u => /update\\//.test(u))]; }})()""",
               ("app.js", "setup.js", "admin.js"), api={"app/v1/admin/update": st, **({"app/v1/machines": {"machines": machines}} if machines is not None else {})})


@node
def test_a_restart_says_first_that_a_stream_is_being_recorded():
    rec = {"id": "recorder", "kind": "recorder", "state": "working", "line": "Recording Alpha Regional"}
    for press in ("apply", "rollback"):
        asked, off, sent = _before_restart([rec], press)
        assert len(asked) == 1 and asked[0].startswith("Alpha Regional is being recorded right now:") and "gap of about a minute" in asked[0] and not off and not sent
        for quiet in ([{**rec, "state": "idle", "line": "Ready"}], [], None):       # (None: the machines can't be asked; the update still can)
            asked, _, _ = _before_restart(quiet, press)
            assert len(asked) == 1 and "being recorded" not in asked[0]
