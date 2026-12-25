"""A video disk (cfg.MEDIA, often a network one) that stops answering: pages, /auth/check and everything that isn't about the
videos go on, routes that need them say so, and it all comes back by itself (server/mediadisk.py)."""
import os, threading, time

import pytest

from server import mediadisk as MD

from .test_processing import EV, P, claim, setup, streams  # noqa: F401
from .test_readiness import Stage


class Disk:
    """os.stat, listdir ... under one folder don't come back while it hangs."""
    def __init__(self, root, monkeypatch):
        self.root, self.back = str(root), threading.Event()
        self.back.set()
        for mod, name in ((os, "stat"), (os, "lstat"), (os, "scandir"), (os, "listdir"), (os, "statvfs"), (os, "open"), (os, "access"),
                          (os, "makedirs"), (os, "replace"), (os.path, "isfile"), (os.path, "isdir"), (os.path, "exists"), (os.path, "getsize"),
                          (os.path, "getmtime")):
            monkeypatch.setattr(mod, name, self.slow(getattr(mod, name)))

    def slow(self, fn):
        def call(p=".", *a, **kw):
            if not self.back.is_set() and isinstance(p, (str, os.PathLike)) and os.fspath(p).startswith(self.root):
                self.back.wait(60)
            return fn(p, *a, **kw)
        return call


@pytest.fixture
def disk(setup, admin, monkeypatch):
    monkeypatch.setattr(MD, "_looks", {})
    for k, v in (("WAIT_S", 0.2), ("HANG_S", 0.4), ("PROBE_S", 0.1)): monkeypatch.setattr(MD, k, v)
    st = Stage(admin, setup["data"]); st.worker(); st.evd = setup["evd"]
    st.live(sid="yt1")
    d = Disk(setup["media"], monkeypatch)
    yield d
    d.back.set()


def test_pages_go_on_while_the_video_disk_hangs(admin, streams, disk):
    pages = ["/session", "/auth/check", "/events", f"/events/{EV}/readiness", f"/events/{EV}/sources", "/machines", "/admin/health", "/sync/events"]
    before = {p: admin.get(p).status_code for p in pages}
    disk.back.clear()
    MD.hangs(); time.sleep(0.6)
    t = time.monotonic()
    assert {p: admin.get(p).status_code for p in pages} == before
    assert time.monotonic() - t < 6
    row = next(c for c in admin.get("/admin/health").json()["checks"] if c["key"] == "disk_media")
    assert row["state"] == "bad" and "doesn't answer" in row["detail"]
    # what needs the videos says so, at once, and the machine asks again
    r = admin.post(P + "/claim", {"processor": "lap1"})
    assert r.status_code == 503 and "video disk doesn't answer" in r.json()["detail"]
    assert admin.get(f"/sync/media?ev={EV}").status_code == 503
    assert admin.post(f"/events/{EV}/sources", {"url": "/media/x/qm1.mp4", "role": "wide"}).status_code == 503
    disk.back.set(); time.sleep(0.4); MD.hangs(); time.sleep(0.2)
    assert claim(admin)["job"]["key"] == f"{EV}_qm1"
    assert "disk_media" not in {c["key"] for c in admin.get("/admin/health").json()["checks"] if c["state"] == "bad"}


def test_a_look_gives_the_last_answer_and_raises_what_fn_raised(tmp_path, monkeypatch):
    monkeypatch.setattr(MD, "_looks", {}); monkeypatch.setattr(MD.cfg, "MEDIA", str(tmp_path)); monkeypatch.setattr(MD, "WAIT_S", 0.1)
    gate = threading.Event(); gate.set()
    n = []
    def fn(): gate.wait(10); n.append(1); return len(n)
    assert MD.look(("x",), fn) == 1 and MD.look(("x",), fn) == 2
    gate.clear()
    assert MD.look(("x",), fn) == 2 and MD.look(("y",), fn, default="?") == "?"        # still looking: the last answer, or none
    gate.set()
    with pytest.raises(ZeroDivisionError): MD.look(("z",), lambda: 1 / 0)
