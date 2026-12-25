"""GET/PUT /events/{ev}/video-mode: match video mode (uploads + livestream | livestream only) + its readiness checks."""
import json

EV = "2026wasam"


def test_video_mode_set_get_and_audit(admin, data):
    j = admin.get(f"/events/{EV}/video-mode").json()
    assert j["video_mode"] == "auto" and j["modes"] == ["auto", "livestream"]
    assert {"worker", "tba", "detector", "source"} <= {c["key"] for c in j["checks"]}
    assert admin.put(f"/events/{EV}/video-mode", {"video_mode": "uploads"}).status_code == 422
    assert admin.put(f"/events/{EV}/video-mode", {"video_mode": "livestream"}, csrf=False).status_code == 403
    r = admin.put(f"/events/{EV}/video-mode", {"video_mode": "livestream"})
    assert r.status_code == 200 and r.json()["video_mode"] == "livestream" and r.json()["by"] == "Coach"
    doc = json.loads((data / "events" / EV / "sources.json").read_text())
    assert doc["video_mode"] == "livestream"
    assert admin.get(f"/events/{EV}/sources").json()["video_mode"] == "livestream"
    e = [x for x in admin.get(f"/audit?event={EV}").json()["entries"] if x["action"] == "sources.video_mode"]
    assert e and e[0]["target"] == EV


def test_checks_are_the_readiness_checks(admin, data):
    """One checklist (server/readiness.py; states: test_readiness.py), whatever page asks."""
    admin.put(f"/events/{EV}/video-mode", {"video_mode": "livestream"})
    s = admin.post(f"/events/{EV}/sources", {"url": "https://www.youtube.com/@gg/live", "role": "dynamic"}).json()
    j = admin.get(f"/events/{EV}/video-mode").json()
    assert j["checks"] == admin.get(f"/events/{EV}/readiness").json()["checks"] and j["stream_source"] == s["id"]


def test_video_mode_roles(team):
    assert team["viewer"].get(f"/events/{EV}/video-mode").status_code == 200
    assert team["strategist"].put(f"/events/{EV}/video-mode", {"video_mode": "livestream"}).status_code == 403
