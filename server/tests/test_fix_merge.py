"""Robot corrections of one match merge robot by robot: two people, one person twice, a page that was open for a while, a request
that waited, an older page or Client that sends the whole entry: nobody's correction takes another one away."""
import json, random

import pytest

from server import db as DB
from server.routers.scouting import merge_fixes

from .conftest import new_client

EV, M = "2026wasam", "2026wasam_qm15"
P, REQ = f"/events/{EV}/overrides/{M}", f"/events/{EV}/override-requests/"
R, L = {"red": {"0": "frc1", "1": "frc2"}}, {"blue": {"3": "frc3", "4": "frc4"}}
BOTH = {**R, **L}


def applied(c):
    return c.get(f"/events/{EV}/overrides").json()["overrides"].get(M)


def waiting(c):
    return [p for p in c.get(f"/events/{EV}/overrides").json()["pending"] if p["match"] == M]


def full(*entries):
    """what an older page sends: every robot it knows of, and no base"""
    return {al: {i: t for e in entries for i, t in e.get(al, {}).items()} for al in ("red", "blue")}


@pytest.fixture
def two(team, app):
    """a second scout next to the first"""
    team["admin"].post("/users", {"username": "scout2", "password": "scout2-4911", "role": "scout"})
    c = new_client(app)
    assert c.login("scout2", "scout2-4911").status_code == 200
    return {**team, "scout2": c}


def test_the_merge_robot_by_robot():
    m = merge_fixes
    assert m({}, L, R) == {"red": R["red"], "blue": L["blue"]}
    assert m(R, BOTH, {}) == L, "what was there before isn't put back"
    assert m(R, {}, BOTH) == L, "clearing takes only what was seen"
    assert m({"red": {"0": "frc1"}}, {}, {"red": {"0": "frc9"}}) == {"red": {"0": "frc9"}}, "and not what somebody changed since"
    assert m({}, {"red": {"0": "frc9"}}, R) == {"red": {"0": "frc9", "1": "frc2"}}, "the last word per robot"
    # a team is on one robot of its alliance: the last word again
    assert m({}, {"red": {"1": "frc3", "2": "frc1"}}, {"red": {"0": "frc1", "1": "frc2"}}) == {"red": {"1": "frc3", "2": "frc1"}}
    assert m(R, R, {}) == {}


def test_one_scout_corrects_twice(team):
    sc, s = team["scout"], team["strategist"]
    assert sc.put(P, {**full(R), "base": {}}).status_code == 202
    assert sc.put(P, {**full(R, L), "base": R}).status_code == 202              # a new page: made on top of the one that waits
    w = waiting(sc)
    assert len(w) == 1 and w[0]["data"] == BOTH and w[0]["base"] == {}
    assert s.post(f"{REQ}{w[0]['id']}/approve").json()["entry"] == BOTH


@pytest.mark.parametrize("who", ["scout", "strategist"])
def test_an_older_page_corrects_twice(team, who):
    """it builds the entry from the applied corrections only, and says nothing of what it started from"""
    c, s = team[who], team["strategist"]
    c.put(P, full(R)), c.put(P, full(L))
    for w in waiting(s):
        assert s.post(f"{REQ}{w['id']}/approve").status_code == 200
    assert applied(s) == BOTH


def test_two_scouts_and_a_strategist_meanwhile(two):
    s, a = two["strategist"], two["admin"]
    s.put(P, {"red": {"2": "frc9"}, "blue": {}, "base": {}})
    was = applied(s)
    two["scout"].put(P, {**full(was, R), "base": was}), two["scout2"].put(P, {**full(was, L), "base": was})
    a.put(P, {**full(was, {"blue": {"5": "frc8"}}), "base": was})                 # between asking and saying yes
    w = waiting(s)
    assert len(w) == 2 and all(p["stale"] for p in w)
    for p in w:
        assert s.post(f"{REQ}{p['id']}/approve").status_code == 200
    assert applied(s) == {"red": {"2": "frc9", **R["red"]}, "blue": {"5": "frc8", **L["blue"]}}


def test_two_strategists_with_the_same_page_open(team):
    s, a = team["strategist"], team["admin"]
    assert s.put(P, {**full(R), "base": {}}).json()["entry"] == R
    assert a.put(P, {**full(L), "base": {}}).json()["entry"] == BOTH
    # clearing what the page showed leaves what came in since; an older page clears everything, as it always did
    assert s.put(P, {"red": {}, "blue": {}, "base": R}).json()["entry"] == L and applied(s) == L
    assert a.delete(P).status_code == 204 and applied(s) is None


def test_asking_to_clear_and_correcting_another_robot(team):
    sc, s = team["scout"], team["strategist"]
    s.put(P, R)
    assert sc.delete(P).status_code == 202 and waiting(s)[0]["data"] == {}
    s.put(P, L)                                                                   # nobody asked to clear this one
    assert s.post(f"{REQ}{waiting(s)[0]['id']}/approve").json()["entry"] == L


def test_undoing_one_correction_leaves_the_later_one(team):
    s, a = team["strategist"], team["admin"]
    s.put(P, R), s.put(P, {**full(R, L), "base": R})
    log = a.get("/audit?action=override.set").json()["entries"]
    assert a.post(f"/audit/{log[1]['id']}/revert").status_code == 200 and applied(s) == L
    back = a.get("/audit?action=override.revert").json()["entries"][0]
    assert a.post(f"/audit/{back['id']}/revert").status_code == 200 and applied(s) == BOTH


def test_a_request_from_before_the_update_is_approved_as_what_it_changed(team, data):
    s = team["strategist"]
    s.put(P, L)
    db = DB.connect()
    db.execute("INSERT INTO override_requests(event,match,data,base,status,user_id,created_at) VALUES(?,?,?,?,'pending',1,1)",
               (EV, M, json.dumps({"red": R["red"]}), json.dumps({})))
    db.close()
    assert s.post(f"{REQ}{waiting(s)[0]['id']}/approve").json()["entry"] == BOTH
    assert json.loads((data / "events" / EV / "overrides.json").read_text()) == {M: BOTH}


def test_base_is_checked_like_the_entry(team):
    for bad in ({"red": {"0": "<b>"}}, {"base": {}}, [1], {"red": {str(i): "frc1" for i in range(13)}}):
        assert team["scout"].put(P, {**R, "base": bad}).status_code == 422, bad


def test_no_order_of_corrections_loses_one():
    """random: people with older and newer pages, each correcting robots nobody else touches"""
    rnd = random.Random(4)
    for _ in range(300):
        cur, seen, want = {}, [{}], {"red": {}, "blue": {}}
        for n in range(6):
            base, al = rnd.choice(seen), rnd.choice(["red", "blue"])
            mine = {k: dict(v) for k, v in base.items()}
            mine.setdefault(al, {})[str(n)] = want[al][str(n)] = f"frc{n + 1}"
            cur = merge_fixes(base if rnd.random() < .7 else {}, mine, cur)
            seen.append(cur)
        assert cur == {al: v for al, v in want.items() if v}
