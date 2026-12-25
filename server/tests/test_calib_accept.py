"""Saving a calibration: a fit whose check says "bad" (tags that don't line up, an impossible lens) is refused unless
the admin confirmed "Save anyway" (force), which is audited; the verdict is kept in camera.json."""
import json

from server import db as DB

EV = "2026wamil"
CAM = {"K": [[1095, 0, 934], [0, 1095, 540], [0, 0, 1]], "dist": [-0.29, 0, 0, 0, 0], "rvec": [0, 0, 0],
       "tvec": [0, 0, 10], "W": 1920, "H": 1080, "calib": {"tag_rms_px": 6.5}}


def _wizard(data, verdict):
    d = data / "events" / EV / "calib_wizard"
    d.mkdir(parents=True, exist_ok=True)
    (d / "overhead.json").write_text(json.dumps({"camera": CAM, "report": {"verdict": verdict, "verdict_reasons": [
        {"level": "bad", "code": "tag_rms", "text": "The AprilTags don't line up with one camera."}]}}))
    return data / "events" / EV / "camera.json"


def _forced():
    return DB.connect().execute("SELECT COUNT(*) FROM audit_log WHERE action='sources.calibration_forced'").fetchone()[0]


def test_bad_fit_needs_force(admin, data):
    cam = _wizard(data, "bad")
    r = admin.post(f"/events/{EV}/calibration/overhead/accept")
    assert r.status_code == 409 and "can't be trusted" in r.text and not cam.exists()
    assert admin.post(f"/events/{EV}/calibration/overhead/accept", {"force": "yes"}).status_code == 422   # strict bool
    r = admin.post(f"/events/{EV}/calibration/overhead/accept", {"force": True})
    assert r.status_code == 200, r.text
    assert json.loads(cam.read_text())["calib"]["verdict"] == "bad" and _forced() == 1


def test_good_fit_saves_without_force(admin, data):
    cam = _wizard(data, "good")
    assert admin.post(f"/events/{EV}/calibration/overhead/accept").status_code == 200
    assert json.loads(cam.read_text())["calib"]["verdict"] == "good" and _forced() == 0


def _fit(data, source, name="x", **cam):
    d = data / "events" / EV
    (d / "calib_wizard").mkdir(parents=True, exist_ok=True)
    (d / "calib_wizard" / "overhead.json").write_text(json.dumps({"source": source, "camera": dict(CAM, source=source, mark=name, **cam),
                                                                  "report": {"verdict": "good"}}))
    return d


def _sources(data):
    d = data / "events" / EV
    d.mkdir(parents=True, exist_ok=True)
    live = lambda i: dict(id=f"tba-webcast-{i}", origin="tba", kind="livestream", role="dynamic", enabled=True,
                          url=f"https://www.youtube.com/watch?v=aaaaaaaaaa{i}")
    (d / "sources.json").write_text(json.dumps({"sources": [live(0), live(1), dict(
        id="tba-uploads-wide", origin="tba", kind="per_match", role="wide", enabled=True)]}))


def test_every_video_keeps_its_own_camera(admin, data):
    """Calibrating a second video by hand used to overwrite the first one's camera.json."""
    _sources(data)
    acc = lambda: admin.post(f"/events/{EV}/calibration/overhead/accept").json()
    mark = lambda f: json.loads((data / "events" / EV / f).read_text())["mark"]
    _fit(data, "tba-uploads-wide", "uploads"); assert acc()["file"] == "camera.json"
    _fit(data, "tba-webcast-0", "day1"); assert acc()["file"] == "camera_tba-webcast-0.json"
    _fit(data, "tba-webcast-1", "day2"); assert acc()["file"] == "camera_tba-webcast-1.json"
    assert (mark("camera.json"), mark("camera_tba-webcast-0.json"), mark("camera_tba-webcast-1.json")) == ("uploads", "day1", "day2")
    # the other way round: a stream took camera.json first, then the uploads need it (the worker reads only that one)
    for f in (data / "events" / EV).glob("camera*.json"): f.unlink()
    _fit(data, "tba-webcast-0", "day1"); assert acc()["file"] == "camera.json"
    _fit(data, "tba-uploads-wide", "uploads"); assert acc()["file"] == "camera.json"
    assert (mark("camera.json"), mark("camera_tba-webcast-0.json")) == ("uploads", "day1")


def test_a_stream_calibrated_by_hand_gets_its_field_box(admin, data):
    from server import readiness as RD
    _sources(data)
    d = _fit(data, "tba-webcast-0", field_roi=[-5.2, 140.4, 1925, 820])
    (d / "pose_latest_tba-webcast-0.json").write_text("{}"); (d / "pose_latest.json").write_text("{}")
    r = admin.post(f"/events/{EV}/calibration/overhead/accept").json()
    assert r["field_box_added"] is True and r["source"] == "tba-webcast-0" and r["saved"]
    regs = json.loads((d / "layout.json").read_text())["sources"]["tba-webcast-0"]["regions"]
    assert [(x["kind"], x["box"]) for x in regs] == [("field", [0, 140, 1920, 820])]
    assert RD.LI.trackable(EV, "tba-webcast-0", str(data))["ok"] is True
    assert not list(d.glob("pose_latest*.json"))                       # the next match starts from the new camera
    regs[0]["box"] = [1, 2, 300, 400]                                  # a box somebody drew stays
    (d / "layout.json").write_text(json.dumps({"sources": {"tba-webcast-0": {"W": 1920, "H": 1080, "regions": regs}}}))
    r = admin.post(f"/events/{EV}/calibration/overhead/accept").json()
    assert r["field_box_added"] is False
    assert json.loads((d / "layout.json").read_text())["sources"]["tba-webcast-0"]["regions"][0]["box"] == [1, 2, 300, 400]
