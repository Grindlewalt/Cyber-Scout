"""GET /machines on a busy server: what runs, what waits and what failed, read from the files the containers write (server/jobs.py)."""
import json, os, time

import pytest

from server import db as DB
from server.config import cfg

EV = "2026zzjb"


def w(p, obj, raw=None):
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(raw if raw is not None else json.dumps(obj))


@pytest.fixture
def busy(data):
    now = time.time()
    c = DB.connect()
    w(data / "worker-status.json", dict(at=now - 2, paused=False, reason=None))
    c.execute("INSERT INTO events(key,name,year,start_date,added_at) VALUES(?,?,?,?,?)", (EV, "Jobs Event", 2026, "2026-10-17", now))
    c.close()
    ev = data / "events" / EV
    # logs: worker with a GPU card, a GPU processor, recorder
    w(data / "logs" / "worker.json", dict(role="worker", at=now - 2, doing="building the site", doing_since=now - 40, gpu_ids="0,1", lines=[],
                                          gpus=[dict(index=0, name="RTX 3090", util_pct=80, mem_used_mb=9000, mem_total_mb=24000)]))
    w(data / "logs" / "processor-gpu1.json", dict(role="processor-gpu1", at=now - 3, doing="tracking Q5", doing_since=now - 90,
                                                 gpu_device="1", gpus=[dict(index=1, name="RTX 3080", util_pct=55, mem_used_mb=5000, mem_total_mb=10000)]))
    w(data / "logs" / "recorder.json", dict(role="recorder", at=now - 1, doing="", lines=[]))
    w(data / "processors" / "gpu1.json", dict(id="gpu1", at=now - 3, gpu="1", state="tracking", current=dict(ev=EV, key=f"{EV}_qm5", since=now - 90)))
    w(data / "processors" / "gpu0.json", dict(id="gpu0", at=now - 1000, gpu="0", state="tracking", current=dict(ev=EV, key=f"{EV}_qm6", since=now - 2000)))
    # claims: processor (live), a Client (live, progress), a stale one, a dead processor's
    w(ev / "claims" / f"{EV}_qm5.json", dict(by="gpu1", at=now - 5))
    w(ev / "claims" / f"{EV}_qm7.json", dict(by="app-u1-laptop", at=now - 5))
    w(data / "processing" / EV / f"{EV}_qm7" / "job.json", dict(by="app-u1-laptop", progress=0.4, stage="processing", claimed_at=now - 70))
    w(ev / "claims" / f"{EV}_qm8.json", dict(by="app-u1-old", at=now - 5000))
    w(ev / "claims" / f"{EV}_qm6.json", dict(by="gpu0", at=now - 1000))
    w(ev / "status.json", {f"{EV}_qm1": dict(state="done", at=now - 100), f"{EV}_qm2": dict(state="failed", at=now - 50, note="could not read the clip"),
                           f"{EV}_qm9": dict(state="processing", at=now - 20)})
    w(data / "site" / "api" / EV / "event.json", dict(matches=[
        dict(key=f"{EV}_qm3", short="Q3", state="pending", wait="queued", state_note="queued: tracked in match order", live_ready=True),
        dict(key=f"{EV}_qm11", short="Q11", state="pending", wait="queued", live_ready=False),
        dict(key=f"{EV}_qm4", short="Q4", state="pending", wait="video", state_note="no match video yet"),
        dict(key=f"{EV}_qm5", short="Q5", state="processing"),
        dict(key=f"{EV}_qm10", short="Q10", state="pending", wait="not_played"),
        dict(key=f"{EV}_qm1", short="Q1", state="done")]))
    # video jobs
    jd = data / "jobs" / "sources"
    w(jd / "a2.json", dict(id="a2", kind="auto_setup", state="running", created=now - 200, started=now - 100, runner="worker:1", ev=EV))
    w(jd / "a4.json", dict(id="a4", kind="suggest", state="running", created=now - 99999, started=now - 99999, ev=EV))      # dead runner
    w(ev / "livestream.json", dict(event=EV, state="recording", updated=now - 5, source="yt1", video_id="v1"))
    return data


def look(c):
    d = c.get("/machines").json()
    return d, {m["id"]: m for m in d["machines"]}


def test_empty(team):
    d, R = look(team["admin"])
    assert d["queue"]["groups"] == [] and d["recent"] == [] and d["failures"] == [] and list(R) == ["server"]


def test_snapshot(team, busy):
    d, R = look(team["admin"])
    s = R["server"]
    assert s["state"] == "working" and s["gpu"] == "RTX 3090" and s["line"] == "Tracking Q9"
    assert [(x["match"], x["label"]) for x in s["now"]] == [(f"{EV}_qm9", "Q9"), (None, "Setting up the video")]     # not the dead runner's
    p = R["gpu-gpu1"]
    assert p["name"] == "This server, GPU 1 (RTX 3080)" and p["state"] == "working" and p["now"][0]["match"] == f"{EV}_qm5"
    assert R["gpu-gpu0"]["state"] == "offline" and R["gpu-gpu0"]["now"] == []
    c = R["client:app-u1-laptop"]
    assert c["name"] == "laptop" and (c["now"][0]["progress"], c["now"][0]["stage"]) == (0.4, "processing")
    assert 60 < d["now"] - c["now"][0]["since"] < 80                       # (not the last heartbeat)
    assert "client:app-u1-old" not in R                                   # a stale claim is nobody's
    assert R["recorder"]["state"] == "working" and R["recorder"]["line"] == "Recording Jobs Event"
    # the queue: what can start first, an upload for the server's own machines only
    g = {(m["label"], x["code"]): x for x in d["queue"]["groups"] for m in x["matches"]}
    assert set(g) == {("Q3", "queued"), ("Q11", "queued"), ("Q4", "video")} and g[("Q4", "video")]["takers"] == []
    assert "This server" in g[("Q11", "queued")]["takers"] and "laptop" not in g[("Q11", "queued")]["takers"]
    assert [x["match"] for x in d["recent"]] == [f"{EV}_qm1"]
    assert [(x["match"], x["reason"]) for x in d["failures"]] == [(f"{EV}_qm2", "could not read the clip")]


def test_garbage_and_symlinks(team, data, busy, tmp_path_factory):
    out = tmp_path_factory.mktemp("o") / "x.json"
    out.write_text(json.dumps(dict(role="worker", at=time.time(), doing="LEAK")))
    (data / "logs" / "worker.json").unlink()
    os.symlink(out, data / "logs" / "worker.json")
    (data / "processors" / "bad.json").write_text("{nope")
    (data / "processors" / "big.json").write_text("x" * 100)
    (data / "jobs" / "sources" / "z.json").write_text(json.dumps(["list"]))
    (data / "jobs" / "sources" / "y.json").write_text(json.dumps(dict(id=5, kind=[], state="running", started="x")))
    (data / "site" / "api" / EV / "event.json").write_text("[1,2]")
    (data / "events" / EV / "claims" / f"{EV}_qm3.json").write_text("not json")
    d, R = look(team["admin"])
    assert "LEAK" not in json.dumps(d) and R["server"]["gpu"] is None and d["queue"]["groups"] == []
