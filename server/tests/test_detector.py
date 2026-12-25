"""The robot detector file (server/detector.py): half a copy or a web page under its name doesn't count, and an admin can send the
right one from the browser (PUT /admin/detector): checked first, the old one kept, written down."""
import os

import pytest

from server import detector as D

from .conftest import FAKE_MODEL
from .test_hardening import audit

URL = "/app/v1/admin/detector"


def put(c, body, **h):
    return c.tc.put(URL, content=body, headers={**c._h(), "Content-Type": "application/octet-stream", **h})


@pytest.mark.parametrize("body", [b"", b"onnx", b"<!doctype html>" + b" " * (2 << 20), FAKE_MODEL[:-5], FAKE_MODEL[: 5 << 18], bytes(2 << 20),
                                  b"PK\x03\x04" + bytes(range(256)) * 8192, FAKE_MODEL + b"\xff" * 30])
def test_only_a_whole_model_counts(tmp_path, body):
    p = tmp_path / "robot.onnx"
    assert D.problem(str(p)) == "missing"
    p.write_bytes(body); assert D.problem(str(p)) == "damaged"
    p.write_bytes(FAKE_MODEL); assert D.problem(str(p)) is None          # (the check is repeated when the file changes)


def test_a_model_of_another_kind_is_not_a_robot_detector():
    import glob
    ms = glob.glob(os.path.join(os.path.dirname(__file__), "..", "..", "live", "models", "**", "*.onnx"), recursive=True)
    assert ms and {D.problem(m) for m in ms} == {"other"}                       # the bumper readers: whole files, no robot boxes


def test_upload(admin, data):
    p = data / "models" / "robot.onnx"
    r = put(admin, FAKE_MODEL)
    assert r.status_code == 200 and r.json() == {"ok": True, "bytes": len(FAKE_MODEL)} and p.read_bytes() == FAKE_MODEL
    assert {c["key"]: c["state"] for c in admin.get("/admin/health").json()["checks"]}["detector"] == "ok"
    second = FAKE_MODEL.replace(b"test", b"next")
    assert put(admin, second).status_code == 200
    assert p.read_bytes() == second and (data / "models" / "robot.onnx.prev").read_bytes() == FAKE_MODEL
    # a wrong file changes nothing, and a broken one in its place doesn't push out the last good copy
    r = put(admin, b"<!doctype html>" * 90000)
    assert r.status_code == 422 and "nothing was changed" in r.json()["detail"] and p.read_bytes() == second
    p.write_bytes(b"half")
    assert put(admin, second).status_code == 200 and (data / "models" / "robot.onnx.prev").read_bytes() == FAKE_MODEL
    assert sorted(os.listdir(data / "models")) == ["robot.onnx", "robot.onnx.prev"]
    es = audit(admin, action="server.detector")
    assert len(es) == 3 and es[0]["after"]["bytes"] == len(second) and es[0]["before"] == {"bytes": 4}


def test_upload_limits(admin, data, monkeypatch):
    monkeypatch.setattr(D, "MAX_BYTES", 1 << 20)
    assert put(admin, FAKE_MODEL).status_code == 413
    assert put(admin, (FAKE_MODEL[i:i + 65536] for i in range(0, len(FAKE_MODEL), 65536))).status_code == 413      # no Content-Length
    monkeypatch.setattr(D, "MAX_BYTES", 300 << 20)
    from server.routers import admin as A
    monkeypatch.setattr(A.shutil, "disk_usage", lambda p: type("U", (), dict(free=1 << 29))())
    r = put(admin, FAKE_MODEL)
    assert r.status_code == 507 and "disk" in r.json()["detail"]
    assert os.listdir(data / "models") == []


def test_only_admins(team, data):
    for who in ("strategist", "scout", "viewer"):
        assert put(team[who], FAKE_MODEL).status_code == 403
    assert team["admin"].tc.put(URL, content=FAKE_MODEL).status_code == 403           # no CSRF header
    assert not (data / "models" / "robot.onnx").exists()
