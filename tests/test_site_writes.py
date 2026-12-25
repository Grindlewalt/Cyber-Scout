"""live/scouting.py: a site file that says the same as before is left alone (every device keeping the event would download
it again), and the drawing data of the defense clips is a file of its own."""
import json
import os
import sys

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from live import scouting as SC  # noqa: E402


def test_same_content_is_not_written_again(tmp_path):
    p = str(tmp_path / "scout.json")
    doc = {"event": "2026x", "generated": 100, "dash_generated": 90, "teams": [{"team": "frc1", "ci": (1, 2.5), "by": {3: 1}}]}
    assert SC.save_changed(p, doc) is True
    os.utime(p, ns=(1, 1))
    assert SC.save_changed(p, dict(doc, generated=200, dash_generated=190)) is False       # only the time it was made
    assert os.stat(p).st_mtime_ns == 1 and json.load(open(p))["generated"] == 100
    assert SC.save_changed(p, dict(doc, generated=300, teams=[])) is True
    assert json.load(open(p)) == {"event": "2026x", "generated": 300, "dash_generated": 90, "teams": []}
    open(p, "w").write("{broken")
    assert SC.save_changed(p, doc) is True and json.load(open(p))["generated"] == 100


def match(key, n=700, hz=10):
    """A tiny v2 site match: frc2 (blue) sits on frc1 (red) in red's zone for a while; frc1 shoots before that."""
    t = np.arange(n) / hz
    a = [[round(12.5 + .5 * float(np.sin(x / 3)), 2), 4.0] for x in t]
    b = [[round(p[0] + (.9 if 300 < i < 420 else -9), 2), 4.0] for i, p in enumerate(a)]
    trk = lambda k, team, al, xy: dict(idx=k, team=team, alliance=al, xy=xy, conf=[.95] * n, obs=[1] * n, team_conf=.95, station=1)
    shot = lambda s: dict(t=100 - .5 + s, match_t=s, team="frc1", origin=[12.5, 4.0], landing=[11.9, 4.0], outcome="made", hub_active=True,
                          period="shift1", shooter=dict(kind="robot", track_idx=0))
    return dict(key=key, short=key.split("_")[1].upper().replace("QM", "Q"), label=key, event="2026x", hz=hz, frames=n, t_start=100, t_auto_end=120,
                t_teleop_start=23.5, field=[16.541, 8.069], red={"teams": ["frc1"]}, blue={"teams": ["frc2"]},
                tracks=[trk(0, "frc1", "red", a), trk(1, "frc2", "blue", b)], shots=[shot(s) for s in np.arange(1, 28, .5)],
                intakes=[], periods=[], analytics=[None, None], identity={"v": 2})


def test_two_builds_of_the_same_matches_write_once(tmp_path, monkeypatch):
    monkeypatch.setattr(SC.COV, "is_v2", lambda d: True)
    api = tmp_path / "site" / "api" / "2026x"
    (api / "m").mkdir(parents=True)
    for i in (1, 2):
        (api / "m" / f"2026x_qm{i}.json").write_text(json.dumps(match(f"2026x_qm{i}"), default=float))
    (api / "event.json").write_text(json.dumps({"key": "2026x", "teams": [{"key": "frc1", "number": 1}, {"key": "frc2", "number": 2}]}))
    SC.build(str(api), "2026x", log=lambda *a: None)
    d, clips = (json.loads((api / f).read_text()) for f in ("defense.json", "defense_clips.json"))
    assert d["episodes"] and set(clips) == {e["id"] for e in d["episodes"][:SC.EMBED_CLIPS]}
    assert all(set(e["clip"]) == {"v0", "v1"} for e in d["episodes"])               # the "Watch it" links need these two
    assert all(c["tracks"] and c["hz"] == 5 for c in clips.values())
    old = {p: (os.utime(p, ns=(1, 1)), p.stat().st_mtime_ns)[1] for p in api.rglob("*.json")}
    assert {"defense.json", "defense_clips.json", "scout.json", "index.json", "frc1.json"} <= {p.name for p in old}
    SC.build(str(api), "2026x", log=lambda *a: None)
    assert [p.name for p in old if p.stat().st_mtime_ns != 1] == []


def test_the_careful_line_says_the_number_the_page_shows(tmp_path, monkeypatch):
    """The warning about a team's FUEL named the plain mean, the page beside it the value drawn toward the event's mean: 68 and 66."""
    monkeypatch.setattr(SC.COV, "is_v2", lambda d: True)
    made = {"frc1": 60, "frc2": 20}
    monkeypatch.setattr(SC.COV, "reconcile", lambda d: {al: dict(teams={t: made[t] for t in d[al]["teams"]}, scale=1.0, lower_bound=False, over=False, gate="ok",
                                                                unattributed=0, tba=100, ratio=1.0, traced=100) for al in ("red", "blue")})
    api = tmp_path / "site" / "api" / "2026x"
    (api / "m").mkdir(parents=True)
    for i in (1, 2, 3):
        (api / "m" / f"2026x_qm{i}.json").write_text(json.dumps(match(f"2026x_qm{i}"), default=float))
    (api / "event.json").write_text(json.dumps({"key": "2026x", "teams": [{"key": "frc1", "number": 1}, {"key": "frc2", "number": 2}]}))

    def flags(t, auto, teleop):
        (api / "dashboard.json").write_text(json.dumps({"ratings": [{"team": t, "epa": {"total": 30, "auto": auto, "teleop": teleop}}]}))
        SC.build(str(api), "2026x", log=lambda *a: None)
        row = next(r for r in json.loads((api / "scout.json").read_text())["teams"] if r["team"] == t)
        return row["video"]["made_pm"]["v"], {f["k"]: f["text"] for f in row["flags"]}
    v, f = flags("frc1", 5, 10)                              # (60 x 3 + 40) / 4
    assert v == 55 and f["video_higher"].startswith("The video credited it 55 FUEL a match, EPA says 15 (3 matches")
    assert "EPA says 0 (" in flags("frc1", -4, 1)[1]["video_higher"]             # no team scores less than nothing
    v, f = flags("frc2", 30, 70)
    assert v == 25 and f["video_lower"].startswith("The video credited it 25 FUEL a match, EPA says 100 (3 matches)")


def test_a_teams_file_lists_where_it_was_seen_starting(tmp_path, monkeypatch):
    """by the same rule as the match plan (coverage.start_spot); a match where the video found the robot only later isn't listed"""
    from live import sitev2
    monkeypatch.setattr(SC.COV, "is_v2", lambda d: True)
    api = tmp_path / "site" / "api" / "2026x"
    (api / "m").mkdir(parents=True); (api / "t").mkdir()
    for i, (y, seen) in enumerate([(405, 0), (100, 0), (100, 60)], 1):
        m = match(f"2026x_qm{i}")
        m["tracks"][0].update(xy=[[1300, y]] * 700, obs=[0] * seen + [1] * (700 - seen))
        (api / "m" / f"2026x_qm{i}.json").write_text(json.dumps(m, default=float))
    (api / "event.json").write_text(json.dumps({"key": "2026x", "matches": [], "teams": [{"key": "frc1", "number": 1}]}))
    (api / "t" / "frc1.json").write_text(json.dumps({"key": "frc1", "matches": [], "autos": []}))
    sitev2.verified_team_files(str(tmp_path), "2026x", log=lambda *a: None)
    assert [(s["short"], s["spot"]) for s in json.loads((api / "t" / "frc1.json").read_text())["starts"]] == [("Q1", "centre"), ("Q2", "left")]
