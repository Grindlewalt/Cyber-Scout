"""Picklist marks (taken, first / second pick tiers) from two devices merge team by team; the list itself (stars, do-not-pick,
order, weights) still asks a strategist when both sides changed it."""
import json

from server import db as DB
from server.routers.scouting import merge_marks, merge_picklist

from .conftest import LAN, C  # noqa: F401

P = "/events/2026wasam/picklists/main"
A, B, X, Y = "frc1", "frc2", "frc3", "frc4911"


def _get(c):
    return c.get(P).json()["data"]


def test_taken_marks_from_two_devices_merge(team):
    s, a = team["strategist"], team["admin"]
    v1 = s.put(P, {"data": {"stars": [X], "order": [X, A, B], "taken": []}}).json()["version"]
    assert s.put(P, {"data": {"stars": [X], "order": [X, A, B], "taken": [A]}, "base_version": v1}).status_code == 200
    # the other device still has v1: its tap is added, nobody is asked anything
    r = a.put(P, {"data": {"stars": [X], "order": [X, A, B], "taken": [B]}, "base_version": v1})
    assert r.status_code == 200 and r.json()["data"]["taken"] == [A, B]
    # an undo from an old copy takes only that team's mark away
    r = s.put(P, {"data": {"stars": [X], "order": [X, A, B], "taken": []}, "base_version": v1 + 1})
    assert r.status_code == 200 and r.json()["data"]["taken"] == [B]


def test_mark_and_list_change_merge_both_ways(team):
    s, a = team["strategist"], team["admin"]
    v1 = s.put(P, {"data": {"stars": [], "dnp": [], "tiers": {A: 1}}}).json()["version"]
    a.put(P, {"data": {"stars": [X], "dnp": [], "tiers": {A: 1}}, "base_version": v1})               # a star meanwhile
    r = s.put(P, {"data": {"stars": [], "dnp": [], "tiers": {A: 2, B: 1}}, "base_version": v1})        # only marks changed here
    assert r.status_code == 200
    assert _get(s) == {"stars": [X], "dnp": [], "tiers": {A: 2, B: 1}}
    v3 = r.json()["version"]
    s.put(P, {"data": {"stars": [X], "dnp": [], "tiers": {B: 1}}, "base_version": v3})                 # marks meanwhile
    r = a.put(P, {"data": {"stars": [X, Y], "dnp": [], "tiers": {A: 2, B: 1}}, "base_version": v3})    # the list changed here
    assert r.status_code == 200 and r.json()["data"] == {"stars": [X, Y], "dnp": [], "tiers": {B: 1}}


def test_both_changed_the_list_is_still_a_conflict(team):
    s, a = team["strategist"], team["admin"]
    v1 = s.put(P, {"data": {"stars": [A], "taken": []}}).json()["version"]
    s.put(P, {"data": {"stars": [A, B], "taken": []}, "base_version": v1})
    r = a.put(P, {"data": {"stars": [A, X], "taken": [Y]}, "base_version": v1})
    assert r.status_code == 409 and r.json()["detail"]["current"]["data"]["stars"] == [A, B]
    # the same change on both sides isn't a question
    r = a.put(P, {"data": {"stars": [B, A], "taken": [Y]}, "base_version": v1})
    assert r.status_code == 200 and r.json()["data"]["taken"] == [Y]


def test_queued_save_rebased_onto_a_newer_version_keeps_the_others_marks(team):
    """The offline outboxes (sync.js, the Client) move a waiting save's base_version up when an earlier one of theirs was
    accepted; base_marks still says what that save itself changed."""
    s, a = team["strategist"], team["admin"]
    v1 = s.put(P, {"data": {"stars": [], "taken": []}}).json()["version"]
    a.put(P, {"data": {"stars": [], "taken": [X]}, "base_version": v1})
    v3 = s.put(P, {"data": {"stars": [], "taken": [A]}, "base_version": v1, "base_marks": {"taken": []}}).json()["version"]
    r = s.put(P, {"data": {"stars": [], "taken": [A, B]}, "base_version": v3, "base_marks": {"taken": []}})
    assert r.status_code == 200 and r.json()["data"]["taken"] == [X, A, B]


def test_a_page_that_does_not_know_the_marks_keeps_them(team):
    s = team["strategist"]
    v = s.put(P, {"data": {"stars": [A], "taken": [B], "tiers": {A: 1}}}).json()["version"]
    r = s.put(P, {"data": {"stars": [A, X]}, "base_version": v})
    assert r.json()["data"] == {"stars": [A, X], "taken": [B], "tiers": {A: 1}}
    r = s.put(P, {"data": {"stars": [A, X], "taken": [], "tiers": {}}, "base_version": v + 1})             # cleared on purpose
    assert r.json()["data"] == {"stars": [A, X], "taken": [], "tiers": {}}


def test_marks_are_checked_like_everything_else(team):
    s = team["strategist"]
    for bad in ({"taken": ["<b>x</b>"]}, {"taken": "frc1"}, {"tiers": {"frc1": 3}}, {"tiers": {"x": 1}}, {"tiers": {"frc1": "1<"}}, {"gone": []}):
        assert s.put(P, {"data": bad}).status_code == 422, bad
    assert s.put(P, {"data": {}, "base_marks": {"stars": []}}).status_code == 422
    assert team["scout"].put(P, {"data": {"taken": [A]}}).status_code == 403


def test_old_version_restores_with_its_marks(team):
    s = team["strategist"]
    v = s.put(P, {"data": {"stars": [A], "taken": [B]}}).json()["version"]
    s.put(P, {"data": {"stars": [], "taken": []}, "base_version": v})
    assert s.post(f"{P}/versions/{v}/restore").json()["data"] == {"stars": [A], "taken": [B]}


def test_merge_rules():
    # last write per team wins; keys nobody uses don't appear
    assert merge_marks({}, {"stars": []}, {"stars": []}) == {}
    assert merge_marks({"tiers": {A: 1}}, {"tiers": {}}, {"tiers": {A: 2, B: 1}}) == {"tiers": {B: 1}}
    assert merge_marks({"tiers": {A: 1}}, {"tiers": {A: 1}}, {"tiers": {A: 2}}) == {"tiers": {A: 2}}
    assert merge_marks({"taken": [A]}, {"taken": [A, B]}, {"taken": []}) == {"taken": [B]}
    # no list when this device started: its marks go in, but its stars don't silently replace the team's
    assert merge_picklist(None, {"taken": [A]}, {"stars": [X]}) == {"stars": [X], "taken": [A]}
    assert merge_picklist(None, {"stars": [A]}, {"stars": [X]}) is None


def test_marks_are_kept_beside_the_data_an_older_version_reads(team):
    """After a rollback the older code refuses a list with keys it doesn't know (every save answered 422)."""
    s = team["strategist"]
    v = s.put(P, {"data": {"stars": [X], "taken": [A], "tiers": {B: 1}}}).json()["version"]
    db = DB.connect()
    for t in ("picklists", "picklist_versions"):
        r = db.execute(f"SELECT data, marks FROM {t} ORDER BY version DESC").fetchone()
        assert json.loads(r["data"]) == {"stars": [X]} and json.loads(r["marks"]) == {"taken": [A], "tiers": {B: 1}}, t
    # that version saves the list (it writes the columns it knows), then this one runs again: the marks are still there
    data = json.dumps({"stars": [X, B]})
    with DB.tx(db):
        db.execute("UPDATE picklists SET data=?, version=? WHERE event='2026wasam' AND name='main'", (data, v + 1))
        db.execute("INSERT INTO picklist_versions(event,name,version,data,updated_at) VALUES('2026wasam','main',?,?,1)", (v + 1, data))
    assert _get(s) == {"stars": [X, B], "taken": [A], "tiers": {B: 1}}
    r = s.put(P, {"data": {"stars": [X, B], "taken": [A, Y], "tiers": {B: 1}}, "base_version": v + 1})
    assert r.status_code == 200 and r.json()["data"]["taken"] == [A, Y]
    assert s.post(f"{P}/versions/{v + 1}/restore").json()["data"]["taken"] == [A]
