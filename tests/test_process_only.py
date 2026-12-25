"""Process-only processors (live/worker.py --process-only): claim + track only, per-match state files instead of
status.json, the main worker's side (delegation, reconcile from the match file, proxy backfill, wake-up on new
match files), dynamic mode per source.  Pure file fixtures (no video, no network, no GPU)."""
import glob
import json
import os
import signal
import sys
import time
from types import SimpleNamespace

import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "live"))

import sources as SRC  # noqa: E402
import worker as W  # noqa: E402

EV = "2026test"
ONNX = b"\x08\x0a\x3a\x80\x80\x60" + bytes(3 << 19)          # the smallest file that counts as a whole detector (live/modelfile.py)


def rec(n, auto=8.5):
    return dict(id=f"qm{n}", comp_level="qm", set=1, number=n, match_name=f"Qualification {n}",
                teams={"red": [1, 2, 3], "blue": [4, 5, 6]}, score={"red": 10, "blue": 20}, score_source="results_screen",
                flags=[], t_start_stream=100.0 * n, t_start_utc=f"2026-10-17T18:{n:02d}:00.00Z",
                clip=f"/nowhere/clips/qm{n}.mp4", auto_start_in_clip=auto)


def tba(n, score=30):
    tk = lambda a: [f"frc{x}" for x in ((1, 2, 3) if a == "red" else (4, 5, 6))]
    return dict(key=f"{EV}_qm{n}", comp_level="qm", set_number=1, match_number=n, time=1000 + n, actual_time=None,
                alliances={a: dict(team_keys=tk(a), score=score) for a in ("red", "blue")}, videos=[])


class FakeTBA:
    def __init__(self, ms): self.ms = ms
    def matches(self, ev): return self.ms
    def event(self, ev): return {"start_date": None}


@pytest.fixture
def env(tmp_path, monkeypatch):
    data, media = tmp_path / "data", tmp_path / "media"
    evd = data / "events" / EV
    for d in (evd, media / "live", data / "config"):
        d.mkdir(parents=True)
    for k, v in (("DATA", data), ("MEDIA", media)):
        monkeypatch.setenv(k, str(v))
        monkeypatch.setattr(W, k, str(v))
    for k in ("LIVE_DIR", "LAYOUT", "DYNAMIC", "WORKER_TRACK", "PROCESS_ONLY", "ONCE", "PAUSE_PROCESSING"):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setattr(W, "WORKER_CONF", str(data / "config" / "worker.json"))
    monkeypatch.setattr(W, "MACHINES_CONF", str(data / "config" / "machines.json"))
    monkeypatch.setattr(W, "_DELEGATING", [None])
    (evd / "layout.json").write_text(json.dumps({"processing_source": "url-abc", "sources": {"url-abc": {
        "W": 1920, "H": 1080, "role": "wide", "regions": [{"kind": "field", "box": [0, 150, 1920, 1080]}]}}}))
    (evd / "camera.json").write_text(json.dumps({"source": "url-abc"}))
    doc = {"sources": [dict(id="url-abc", kind="livestream", url="https://www.youtube.com/@x/live", role="wide",
                            primary=True, origin="admin", enabled=True)]}
    SRC.set_video_mode(doc, "livestream", "Coach")
    (evd / "sources.json").write_text(json.dumps(doc))
    vd = media / "live" / EV / "vidA"
    for sub in ("matches", "clips"):
        (vd / sub).mkdir(parents=True)
    (vd / "meta.json").write_text(json.dumps(dict(event=EV, source="url-abc", video_id="vidA", started=1.0)))
    for n in (1, 2, 3):
        (vd / "matches" / f"qm{n}.json").write_text(json.dumps(rec(n)))
        (vd / "clips" / f"qm{n}.mp4").write_bytes(b"x")
    return dict(data=data, media=media, evd=evd)


def as_processor(monkeypatch, wid):
    monkeypatch.setattr(W, "PROCESS_ONLY", True)
    monkeypatch.setattr(W, "WORKER_ID", wid)


def fake_track(env, calls, by=None):
    """process_match stand-in: records the call, writes the match file like the real one (last)."""
    def pm(ev, m, cfg, status, meta_cache, live=None):
        calls.append((by or W.WORKER_ID, m["key"], live is not None))
        st = status.setdefault(m["key"], {})
        st.update(state="processing", at=time.time(), attempts=st.get("attempts", 0) + 1)
        W.save_status(ev, status, m["key"])
        W.jsave(os.path.join(W.ev_dir(ev), "matches", f"{m['key']}.json"),
                dict(key=m["key"], source="livestream", live=dict(tba_posted=live["tba_posted"] if live else True)))
        st.update(state="done", at=time.time())
        W.save_status(ev, status, m["key"])
        return True
    return pm


def test_processor_writes_its_own_state_files_and_the_main_worker_merges_them(env, monkeypatch):
    W.jsave(str(env["evd"] / "status.json"), {f"{EV}_qm1": {"state": "error", "at": 100.0, "attempts": 1},
                                             f"{EV}_qm2": {"state": "no_video", "at": 9e9}})
    as_processor(monkeypatch, "gpu1-a")
    st = W.load_status(EV)
    st[f"{EV}_qm1"].update(state="processing", at=200.0, attempts=2)
    st[f"{EV}_qm2"].update(state="processing", at=150.0)
    W.save_status(EV, st, f"{EV}_qm1"); W.save_status(EV, st, f"{EV}_qm2")
    assert json.loads((env["evd"] / "status.json").read_text())[f"{EV}_qm1"]["state"] == "error"   # untouched
    assert (env["evd"] / "proc_status" / f"{EV}_qm1.json").exists()
    merged = W.load_status(EV)
    assert merged[f"{EV}_qm1"] == {"state": "processing", "at": 200.0, "attempts": 2}     # newer entry wins
    assert merged[f"{EV}_qm2"]["state"] == "no_video"                                     # status.json is newer
    monkeypatch.setattr(W, "PROCESS_ONLY", False)                                         # main worker: whole file
    W.save_status(EV, merged)
    assert json.loads((env["evd"] / "status.json").read_text())[f"{EV}_qm1"]["state"] == "processing"


def test_processors_split_the_matches_in_priority_order(env, monkeypatch):
    (env["evd"] / "priority.json").write_text(json.dumps({"order": [f"{EV}_qm3"]}))
    t = FakeTBA([tba(1), tba(2), tba(3)])
    as_processor(monkeypatch, "gpu1-a")
    m_a, _, live_a = W.next_job(EV, t)
    as_processor(monkeypatch, "gpu1-b")
    m_b, _, _ = W.next_job(EV, t)                          # qm3 is claimed by gpu1-a: the next one
    assert m_a["key"] == f"{EV}_qm3" and live_a["tba_posted"] and m_b["key"] == f"{EV}_qm1"
    W.release(EV, f"{EV}_qm1", by="gpu1-b")
    (env["evd"] / "matches").mkdir()
    (env["evd"] / "matches" / f"{EV}_qm1.json").write_text("{}")             # done meanwhile
    W.jsave(str(env["evd"] / "proc_status" / f"{EV}_qm2.json"), {"state": "failed", "at": time.time()})
    assert W.next_job(EV, t) is None                                         # qm3 held, qm1 done, qm2 failed
    W.release(EV, f"{EV}_qm3", by="gpu1-a")
    assert W.next_job(EV, t)[0]["key"] == f"{EV}_qm3"


def test_claim_of_a_dead_processor_is_void_a_live_one_is_not(env, monkeypatch):
    k = f"{EV}_qm1"
    as_processor(monkeypatch, "gpu1-a")
    W.proc_beat(state="tracking")
    assert W.claim(EV, k)
    monkeypatch.setattr(W, "WORKER_ID", "gpu1-b")
    assert W.claimed_elsewhere(EV, k) and not W.claim(EV, k)                  # gpu1-a is alive
    assert W.being_tracked(EV, k) and W.processors_alive() == ["gpu1-a"]
    p = json.loads(open(W._proc_file("gpu1-a")).read()); p["at"] -= W.PROC_DEAD_S + 1
    W.jsave(W._proc_file("gpu1-a"), p)                                       # gpu1-a stopped beating
    assert not W.being_tracked(EV, k) and W.processors_alive() == []
    assert not W.claimed_elsewhere(EV, k) and W.claim(EV, k)
    assert json.loads((env["evd"] / "claims" / f"{k}.json").read_text())["by"] == "gpu1-b"
    # a helper's claim (no processor heartbeat file) is never voided early
    W.CL.claim(str(env["data"]), EV, f"{EV}_qm2", "macbook-helper")
    assert W.claimed_elsewhere(EV, f"{EV}_qm2") and not W.claim(EV, f"{EV}_qm2")


def test_main_worker_delegates_while_a_processor_is_alive(env, monkeypatch):
    calls, sites = [], []
    monkeypatch.setattr(W, "process_match", fake_track(env, calls, by="main"))
    monkeypatch.setattr(W, "build_site", lambda ev, t: sites.append(ev))
    t = FakeTBA([tba(n, score=-1) for n in (1, 2, 3)])
    monkeypatch.setenv("WORKER_TRACK", "1")
    as_processor(monkeypatch, "gpu1-a"); W.proc_beat(state="idle")
    monkeypatch.setattr(W, "PROCESS_ONLY", False); monkeypatch.setattr(W, "WORKER_ID", "main")
    W.sync(EV, t)
    assert [c[1] for c in calls] == [f"{EV}_qm{n}" for n in (1, 2, 3)]       # WORKER_TRACK=1: tracks anyway
    for f in (env["evd"] / "matches").iterdir(): f.unlink()
    calls.clear(); sites.clear()
    monkeypatch.setenv("WORKER_TRACK", "auto")
    W.sync(EV, t)
    assert calls == [] and sites == [EV]                                     # left to gpu1-a; site still built
    os.remove(W._proc_file("gpu1-a"))
    W.sync(EV, t)
    assert len(calls) == 3                                                   # no processor alive: tracks here
    for f in (env["evd"] / "matches").iterdir(): f.unlink()
    calls.clear()
    monkeypatch.setenv("WORKER_TRACK", "0")
    W.sync(EV, t)
    assert calls == []


def test_main_worker_paused_on_the_machines_page_leaves_tracking_alone(env, monkeypatch):
    """Paused by itself: it tracks nothing, even with no processor alive or WORKER_TRACK=1, but still builds the site."""
    calls, sites = [], []
    monkeypatch.setattr(W, "process_match", fake_track(env, calls, by="main"))
    monkeypatch.setattr(W, "build_site", lambda ev, t: sites.append(ev))
    monkeypatch.setattr(W, "_BEAT", {"reason": None, "thr": None})
    t, conf = FakeTBA([tba(1, score=-1)]), env["data"] / "config" / "machines.json"
    m0 = W._conf_mtime()
    conf.write_text(json.dumps({"paused": ["gpu1", "server"]}))
    assert W._conf_mtime() != m0                                             # (a sleeping worker wakes up for it)
    for w in ("auto", "1"):
        monkeypatch.setenv("WORKER_TRACK", w)
        W.sync(EV, t)
    assert calls == [] and sites == [EV, EV]
    assert json.loads((env["data"] / "worker-status.json").read_text())["tracks_here"] is False
    conf.write_text(json.dumps({"paused": ["gpu1"]}))                        # another machine's pause isn't ours
    W.sync(EV, t)
    assert calls and json.loads((env["data"] / "worker-status.json").read_text())["tracks_here"] is True
    conf.write_text("{broken"); assert not W.machine_paused()


class Stop(Exception): pass


def run_main(env, monkeypatch, act, n=4, fail=(), onnx=ONNX):
    """W.main() with n clips waiting; act() is what somebody does while the first one is tracked -> the matches it took"""
    vd, calls = env["media"] / "live" / EV / "vidA", []
    for i in range(1, n + 1):
        (vd / "matches" / f"qm{i}.json").write_text(json.dumps(rec(i))); (vd / "clips" / f"qm{i}.mp4").write_bytes(b"x")
    (env["data"] / "config" / "worker.json").write_text(json.dumps({"events": [EV], "tba_key": "k"}))
    model = env["data"] / "robot.onnx"; model.write_bytes(onnx)
    track = fake_track(env, calls, by="main")

    def pm(ev, m, cfg, status, mc, live=None):
        if not calls: act()
        if m["key"][-3:] in fail: calls.append(("main", m["key"], True)); return False
        return track(ev, m, cfg, status, mc, live=live)

    def idle(*a, **k): raise Stop
    for k, v in (("MODEL", str(model)), ("process_match", pm), ("build_site", lambda ev, t: None), ("WORKER_ID", "main"),
                 ("TBA", lambda key, d: SimpleNamespace(key=key, **{x: getattr(FakeTBA([tba(i) for i in range(1, n + 1)]), x)
                                                                    for x in ("matches", "event")})),
                 ("_sleep", idle), ("status_beat", lambda r: None), ("PAUSED", [False, "env"]), ("_SYNCED", {}), ("_FAILED", {})):
        monkeypatch.setattr(W, k, v)
    monkeypatch.setattr(W.runlog, "start", lambda *a: None); monkeypatch.setattr(SRC, "job_loop", lambda *a, **k: None)
    monkeypatch.setattr(sys, "argv", ["worker.py"])
    with pytest.raises(Stop): W.main()
    return [c[1][-3:] for c in calls]


@pytest.mark.parametrize("fail", [(), ("qm1",)])
@pytest.mark.parametrize("what", ["nothing", "this server", "everything", "track next", "processor"])
def test_what_an_admin_does_during_a_match_counts_from_the_next_one(env, monkeypatch, what, fail):
    """The main worker with a backlog: it used to work its whole list down before it looked at a pause or the order again, and
    after a failed match only at the pause.  A failed one waits for the others: no second try before they had their first."""
    conf = env["data"] / "config"

    def act():
        if what == "this server": (conf / "machines.json").write_text(json.dumps({"paused": ["server"]}))
        if what == "everything":
            (conf / "worker.json").write_text(json.dumps({"events": [EV], "tba_key": "k", "options": {"paused": True}}))
        if what == "track next": W.CL.put_first(str(env["data"]), EV, f"{EV}_qm4")
        if what == "processor": W.jsave(W._proc_file("gpu1-a"), dict(id="gpu1-a", at=time.time(), state="idle"))
    assert run_main(env, monkeypatch, act, fail=fail) == {"nothing": ["qm1", "qm2", "qm3", "qm4"],
                                               "track next": ["qm1", "qm4", "qm2", "qm3"]}.get(what, ["qm1"])


def test_a_failed_match_gets_its_next_try_after_the_break(env, monkeypatch):
    assert run_main(env, monkeypatch, lambda: None, fail=("qm1", "qm3")) == ["qm1", "qm2", "qm3", "qm4"]
    assert W._FAILED == {}                                                   # nothing left to do: after the sleep it may run again
    pm, again = W.process_match, []
    monkeypatch.setattr(W, "process_match", lambda ev, m, *a, **k: again.append(m["key"][-3:]) or pm(ev, m, *a, **k))
    with pytest.raises(Stop): W.main()
    assert again == ["qm1", "qm3"]
    # chosen by hand while another one runs: at once, also when it failed before
    W._FAILED[(EV, f"{EV}_qm1")] = W._asked_mtime(EV)
    W.CL.put_first(str(env["data"]), EV, f"{EV}_qm1")
    assert W._FAILED[(EV, f"{EV}_qm1")] != W._asked_mtime(EV)


def test_a_match_without_a_video_does_not_end_the_pass(env, monkeypatch):
    """process_match says no at once for a match nobody uploaded yet: 40 of those are not 40 passes over the competition"""
    passes, seen = [], []
    monkeypatch.setattr(W, "event_cfg", lambda ev: passes.append(ev) or {"video_mode": "auto"})
    monkeypatch.setattr(W, "live_input", lambda *a, **k: None)
    (env["evd"] / "camera.json").write_text("{}")

    def pm(ev, m, cfg, status, mc, live=None):
        seen.append(m["key"][-3:]); status.setdefault(m["key"], {}).update(state="no_video"); return False
    monkeypatch.setattr(W, "process_match", pm); monkeypatch.setattr(W, "build_site", lambda ev, t: None); monkeypatch.setattr(W, "_FAILED", {})
    more = W.sync(EV, FakeTBA([tba(i) for i in (1, 2, 3)]), 1)
    assert (seen, len(passes), more) == (["qm1", "qm2", "qm3"], 1, False)


def test_a_damaged_detector_costs_no_match_its_tries(env, monkeypatch, capsys):
    """Half a robot.onnx used to start every match and fail it three times; now both kinds of tracker wait for a whole one."""
    half = ONNX[:-9]
    assert run_main(env, monkeypatch, lambda: None, fail=("qm1", "qm2", "qm3", "qm4"), onnx=half) == []
    assert "robot.onnx is damaged or incomplete" in capsys.readouterr().out
    assert W.row_wait("pending", {}, tba(1), True, False, True, True, W.no_model() is None)[0] == "model"
    ocr = next(iter(glob.glob(os.path.join(os.path.dirname(W.__file__), "models", "ocr", "*.onnx"))))
    (env["data"] / "robot.onnx").write_bytes(open(ocr, "rb").read())           # a whole model that reads text
    assert "this file doesn't find robots" in W.no_model()
    monkeypatch.setattr(W, "PROCESS_ONLY", False); monkeypatch.setattr(W, "WORKER_ID", "x")
    monkeypatch.setenv("WORKER_ID", "gpu0-a"); monkeypatch.setenv("ONCE", "1")
    old = signal.getsignal(signal.SIGTERM)
    try:
        W.process_only()
    finally:
        signal.signal(signal.SIGTERM, old)
    assert "waiting: no detector model" in capsys.readouterr().out and not (env["evd"] / "claims" / f"{EV}_qm1.json").exists()
    (env["data"] / "robot.onnx").write_bytes(ONNX)
    assert W.no_model() is None


def test_a_match_put_first_goes_before_the_other_competitions(env, monkeypatch):
    """"Track this match next" at the second of two followed competitions (worker + processors: claims.asked_first)."""
    d, ev2 = str(env["data"]), "2026other"
    row = lambda n, w: dict(key=f"{ev2}_qm{n}", wait=w)
    page = lambda *rows: W.jsave(os.path.join(d, "site", "api", ev2, "event.json"), dict(matches=list(rows)))
    first = lambda: W.CL.asked_first(d, [EV, ev2])
    page(row(1, "queued"), row(3, "not_played"))
    assert first() == [EV, ev2]                                              # nobody asked
    W.CL.put_first(d, ev2, f"{ev2}_qm3")
    assert first() == [EV, ev2]                                              # it can't start yet: nothing changes
    page(row(1, "queued"), row(3, "queued"))
    assert first() == [ev2, EV]
    assert W.CL.claim(d, ev2, f"{ev2}_qm3", "app-1-x") and first() == [EV, ev2]      # somebody has it now
    W.CL.release(d, ev2, f"{ev2}_qm3", "app-1-x")
    W.jsave(os.path.join(d, "events", ev2, "matches", f"{ev2}_qm3.json"), {})
    assert first() == [EV, ev2]                                              # tracked, the page isn't rebuilt yet


def test_a_clock_set_back_frees_what_was_dated_ahead(env, monkeypatch):
    k, d = f"{EV}_qm1", str(env["data"])
    real = time.time
    monkeypatch.setattr(time, "time", lambda: real() + 3600)
    as_processor(monkeypatch, "gpu1-a"); W.proc_beat(state="tracking")
    assert W.CL.claim(d, EV, k, "app-1-x") and W.processors_alive() == ["gpu1-a"]
    monkeypatch.setattr(time, "time", real)
    assert W.processors_alive() == [] and W.dead_processor("gpu1-a")         # gone for all we know, not "alive for an hour"
    assert W.CL.heartbeat(d, EV, k, "app-1-x") and W.CL.holds(d, EV, k, "app-1-x")   # the laptop is there: it keeps its match
    c = W.CL.read(d, EV, k)
    W.jsave(W.CL.claim_path(d, EV, k), dict(c, at=real() + 3600))
    assert W.CL.claim(d, EV, k, "app-2-y")                                   # it isn't: the next one takes it


def test_a_paused_processor_waits_and_the_main_worker_takes_over(env, monkeypatch):
    (env["data"] / "config" / "worker.json").write_text(json.dumps({"events": [EV]}))
    (env["data"] / "config" / "machines.json").write_text(json.dumps({"paused": ["gpu1"]}))
    model = env["data"] / "robot.onnx"; model.write_bytes(ONNX)
    monkeypatch.setattr(W, "MODEL", str(model))
    monkeypatch.setattr(W, "SharedTBA", lambda key: FakeTBA([tba(1)]))
    monkeypatch.setenv("WORKER_ID", "gpu1-c0ffee-7"); monkeypatch.setenv("PROCESSOR_TAG", "gpu1"); monkeypatch.setenv("HOST_GPU", "1")
    monkeypatch.setattr(W, "PROCESS_ONLY", False); monkeypatch.setattr(W, "WORKER_ID", "x")
    calls, beats, alive = [], [], []
    monkeypatch.setattr(W, "process_match", fake_track(env, calls))
    monkeypatch.setattr(W, "PAUSED", [False, "env"])

    def look(*a, **k):
        beats.append(json.loads(open(W._proc_file("gpu1-c0ffee-7")).read())); alive.append(W.processors_alive())
        raise KeyboardInterrupt
    monkeypatch.setattr(W, "_sleep", look)
    old = signal.getsignal(signal.SIGTERM)
    try:
        with pytest.raises(KeyboardInterrupt):
            W.process_only()
    finally:
        signal.signal(signal.SIGTERM, old)
    b = beats[0]
    assert calls == [] and b["paused"] is True and b["state"] == "waiting" and "Machines page" in b["note"]
    assert (b["tag"], b["host_gpu"], b["gpu"]) == ("gpu1", "1", "0") and alive == [[]]


def test_heartbeats_follow_their_own_intervals():
    """One module constant per beat: a second BEAT_S = 120 used to replace PROC_BEAT_S for claims and processors."""
    import re, subprocess
    src = open(W.__file__).read()
    assert len(re.findall(r"^BEAT_S *=", src, re.M)) == 1 and W.STATUS_BEAT_S == 30
    out = subprocess.run([sys.executable, "-c", "import worker as W; print(W.BEAT_S, W.STATUS_BEAT_S)"], capture_output=True, text=True,
                         cwd=os.path.dirname(W.__file__), env=dict(os.environ, PROC_BEAT_S="7"))
    assert out.stdout.split()[-2:] == ["7.0", "30"], out.stderr[-500:]


def test_a_claim_keeps_when_it_was_taken(env):
    """"for N min" on the page: refreshing the claim must not restart it; a Client's goes stale sooner than a card's."""
    d, k, p = str(env["data"]), f"{EV}_qm1", env["evd"] / "claims" / f"{EV}_qm1.json"
    CL = W.CL
    assert CL.claim(d, EV, k, "app-m3")
    c = json.loads(p.read_text()); c.update(since=c["since"] - 300, at=c["at"] - 60); p.write_text(json.dumps(c))
    assert CL.heartbeat(d, EV, k, "app-m3") and CL.claim(d, EV, k, "app-m3")
    n = json.loads(p.read_text())
    assert n["since"] == c["since"] and n["at"] > c["at"] + 50
    p.write_text(json.dumps(dict(n, at=time.time() - CL.APP_CLAIM_S - 1)))
    assert not CL.claimed_elsewhere(d, EV, k, "gpu0") and CL.claim(d, EV, k, "gpu0")       # a laptop asleep for ten minutes
    n = json.loads(p.read_text())
    assert n["by"] == "gpu0" and time.time() - n["since"] < 5 and not CL.heartbeat(d, EV, k, "app-m3")
    p.write_text(json.dumps(dict(n, at=time.time() - CL.APP_CLAIM_S - 1)))
    assert not CL.claim(d, EV, k, "app-m3")                                                # others: CLAIM_S
    assert sorted(os.listdir(p.parent)) == [".lock", f"{EV}_qm1.json"]


def test_a_stale_claim_goes_to_exactly_one(env):
    import threading
    d, k = str(env["data"]), f"{EV}_qm1"
    p = env["evd"] / "claims" / f"{k}.json"; p.parent.mkdir(exist_ok=True)
    for _ in range(20):
        p.write_text(json.dumps({"by": "app-m1", "at": time.time() - 9999}))
        won, go = [], threading.Barrier(8)

        def take(i):
            go.wait()
            if W.CL.claim(d, EV, k, f"gpu{i}"): won.append(f"gpu{i}")
        ts = [threading.Thread(target=take, args=(i,)) for i in range(8)]
        for t in ts: t.start()
        for t in ts: t.join()
        assert len(won) == 1 and json.loads(p.read_text())["by"] == won[0]


def test_reconcile_is_driven_by_the_match_file(env, monkeypatch):
    """A processor tracked qm1 from the stream before TBA posted (status.json knows nothing): once TBA posts,
    the main worker reconciles it, once."""
    (env["evd"] / "matches").mkdir()
    p = env["evd"] / "matches" / f"{EV}_qm1.json"
    p.write_text(json.dumps(dict(key=f"{EV}_qm1", source="livestream", live=dict(tba_posted=False, teams=None))))
    rec_calls = []
    real = W.live_reconcile
    monkeypatch.setattr(W, "live_reconcile", lambda ev, m, st: rec_calls.append(m["key"]) or real(ev, m, st))
    monkeypatch.setattr(W, "V2", False)
    monkeypatch.setattr(W, "build_site", lambda ev, t: None)
    monkeypatch.setattr(W, "process_match", lambda *a, **k: False)
    W.sync(EV, FakeTBA([tba(1, score=-1)]))
    assert rec_calls == []                                                   # TBA has not posted yet
    W.sync(EV, FakeTBA([tba(1)]))
    assert rec_calls == [f"{EV}_qm1"]
    assert json.loads(p.read_text())["live"]["tba_posted"] is True
    W.sync(EV, FakeTBA([tba(1)]))
    assert rec_calls == [f"{EV}_qm1"]                                        # done: not again


def test_proxy_backfill_for_videos_kept_by_processors(env, monkeypatch):
    import proxies
    (env["evd"] / "matches").mkdir()
    (env["media"] / EV).mkdir()
    for n in (1, 2, 3):
        (env["evd"] / "matches" / f"{EV}_qm{n}.json").write_text("{}")
    for n in (1, 2):
        (env["media"] / EV / f"{EV}_qm{n}.mp4").write_bytes(b"x")              # qm3: no kept video
    sent = []
    monkeypatch.setattr(proxies, "submit", lambda media, ev, key, log=None: sent.append(key))
    monkeypatch.setattr(proxies, "up_to_date", lambda media, ev, key: key.endswith("qm2"))
    monkeypatch.setenv("MEDIA_PROXIES", "1")
    assert W.backfill_proxies(EV) == 1 and sent == [f"{EV}_qm1"]
    assert W.backfill_proxies(EV) == 0                                       # once per video version
    os.utime(env["media"] / EV / f"{EV}_qm1.mp4", ns=(1, 1))                 # the video was replaced
    assert W.backfill_proxies(EV) == 1
    monkeypatch.setattr(W, "PROCESS_ONLY", True)
    os.utime(env["media"] / EV / f"{EV}_qm1.mp4", ns=(2, 2))
    assert W.backfill_proxies(EV) == 0                                       # processors never encode


def test_dynamic_mode_per_source(env, monkeypatch):
    """liveingest resolves the source's choice (sources.json dynamic, null = program_feed) into live["dynamic"];
    env DYNAMIC=1 / 0 overrides it."""
    import liveingest as LI
    doc = json.loads((env["evd"] / "sources.json").read_text())
    s = doc["sources"][0]

    def live_dyn(**kw):
        s.update(kw); (env["evd"] / "sources.json").write_text(json.dumps(doc))
        return W.dynamic_for(LI.LiveView(EV).for_processing(tba(1), True))
    assert live_dyn() is False                                               # no flags: fixed view
    assert live_dyn(program_feed=True) is True                               # auto: a program feed
    assert live_dyn(dynamic=False) is False                                  # the admin says no
    assert live_dyn(dynamic=None, program_feed=False) is False
    assert live_dyn(dynamic=True) is True
    monkeypatch.setenv("DYNAMIC", "0")
    assert live_dyn() is False                                               # env forces off
    monkeypatch.setenv("DYNAMIC", "1")
    assert live_dyn(dynamic=False) is True and W.dynamic_for(None) is True   # ... and on
    monkeypatch.delenv("DYNAMIC")
    assert W.dynamic_for(None) is False and W.dynamic_for({"dynamic": True}) is True


def test_process_match_passes_dynamic_and_writes_the_match_file_last(env, monkeypatch):
    import process, enrich, liveingest as LI
    seen = {}
    mp = env["evd"] / "matches" / f"{EV}_qm1.json"

    def fake_process(vpath, cam, model, tags, **kw):
        seen["dynamic"] = kw.get("dynamic")
        return dict(feed_ok=0.97, pose={}, camera_pose=None, tracks=[], identity={})

    def fake_enrich(evd, key, *a, **k):
        seen["file_during_enrich"] = mp.exists()
    monkeypatch.setattr(process, "process", fake_process)
    monkeypatch.setattr(enrich, "enrich", fake_enrich)
    doc = json.loads((env["evd"] / "sources.json").read_text())
    doc["sources"][0]["program_feed"] = True
    (env["evd"] / "sources.json").write_text(json.dumps(doc))
    as_processor(monkeypatch, "gpu1-a")
    lv = LI.LiveView(EV)
    m, status = tba(1), {}
    live = lv.for_processing(m, True)
    assert W.process_match(EV, m, {"video_mode": "livestream"}, status, {}, live=live) is True
    assert seen == {"dynamic": True, "file_during_enrich": False} and mp.exists()
    assert not (env["evd"] / "status.json").exists()
    st = json.loads((env["evd"] / "proc_status" / f"{EV}_qm1.json").read_text())
    assert st["state"] == "done" and st["took_s"] >= 0 and st["by"] == W.WORKER_ID and st["machine"]     # who, how long
    assert (env["media"] / EV / f"{EV}_qm1.mp4").exists()                     # clip kept (no proxy here)


def test_process_only_loop_once_gpu_and_cleanup(env, monkeypatch):
    (env["data"] / "config" / "worker.json").write_text(json.dumps({"events": [EV], "options": {"gpu_device": 1}}))
    model = env["data"] / "robot.onnx"; model.write_bytes(ONNX)
    monkeypatch.setattr(W, "MODEL", str(model))
    monkeypatch.setattr(W, "_ENV0", dict(W._ENV0, GPU_DEVICE="0", TBA_KEY=None))
    monkeypatch.setattr(W, "SharedTBA", lambda key: FakeTBA([tba(1), tba(2)]))
    monkeypatch.setenv("ONCE", "1"); monkeypatch.setenv("WORKER_ID", "gpu0-a")
    monkeypatch.setattr(W, "PROCESS_ONLY", False); monkeypatch.setattr(W, "WORKER_ID", "x")
    calls = []
    monkeypatch.setattr(W, "process_match", fake_track(env, calls))
    W.CL.claim(str(env["data"]), EV, f"{EV}_qm2", "gpu0-a")                 # left over from before a restart
    old = signal.getsignal(signal.SIGTERM)
    try:
        W.process_only()
    finally:
        signal.signal(signal.SIGTERM, old)
    assert calls == [("gpu0-a", f"{EV}_qm1", True)] and os.environ["GPU_DEVICE"] == "0"   # env wins over Admin
    assert not (env["evd"] / "claims" / f"{EV}_qm1.json").exists()          # released after the match
    assert not (env["evd"] / "claims" / f"{EV}_qm2.json").exists()          # the old claim was given back
    assert not os.path.exists(W._proc_file("gpu0-a"))                       # heartbeat file gone on exit


def test_process_only_stopped_mid_match_gives_the_match_back(env, monkeypatch):
    (env["data"] / "config" / "worker.json").write_text(json.dumps({"events": [EV]}))
    model = env["data"] / "robot.onnx"; model.write_bytes(ONNX)
    monkeypatch.setattr(W, "MODEL", str(model))
    monkeypatch.setattr(W, "SharedTBA", lambda key: FakeTBA([tba(1)]))
    monkeypatch.setenv("WORKER_ID", "gpu0-a")
    monkeypatch.setattr(W, "PROCESS_ONLY", False); monkeypatch.setattr(W, "WORKER_ID", "x")

    def pm(ev, m, cfg, status, mc, live=None):
        st = status.setdefault(m["key"], {}); st.update(state="processing", at=time.time(), attempts=1)
        W.save_status(ev, status, m["key"])
        raise SystemExit(0)                                                   # SIGTERM (docker stop)
    monkeypatch.setattr(W, "process_match", pm)
    old = signal.getsignal(signal.SIGTERM)
    try:
        with pytest.raises(SystemExit):
            W.process_only()
    finally:
        signal.signal(signal.SIGTERM, old)
    st = json.loads((env["evd"] / "proc_status" / f"{EV}_qm1.json").read_text())
    assert st["state"] == "pending" and st["attempts"] == 0
    assert not (env["evd"] / "claims" / f"{EV}_qm1.json").exists()


def test_processor_trips_after_failures_and_reports_unhealthy(env, monkeypatch):
    (env["data"] / "config" / "worker.json").write_text(json.dumps({"events": [EV]}))
    model = env["data"] / "robot.onnx"; model.write_bytes(ONNX)
    monkeypatch.setattr(W, "MODEL", str(model))
    monkeypatch.setattr(W, "SharedTBA", lambda key: FakeTBA([tba(1), tba(2), tba(3)]))
    monkeypatch.setenv("WORKER_ID", "gpu0-a")
    monkeypatch.setattr(W, "PROCESS_ONLY", False); monkeypatch.setattr(W, "WORKER_ID", "x")
    calls, beats = [], []

    def pm(ev, m, cfg, status, mc, live=None):
        calls.append(m["key"])
        st = status.setdefault(m["key"], {})                                  # livestream-only: a failed clip
        st.update(state="waiting_live", at=time.time(), error="CUDA out of memory", live_failed=st.get("live_failed", 0) + 1)
        return False
    monkeypatch.setattr(W, "process_match", pm)
    real_beat = W.proc_beat
    monkeypatch.setattr(W, "proc_beat", lambda **s: beats.append(s.get("state")) or real_beat(**s))

    def stop_when_unhealthy(*a, **k):
        if "unhealthy" in beats: raise KeyboardInterrupt
    monkeypatch.setattr(W, "_sleep", stop_when_unhealthy)
    old = signal.getsignal(signal.SIGTERM)
    try:
        with pytest.raises(KeyboardInterrupt):
            W.process_only()
    finally:
        signal.signal(signal.SIGTERM, old)
    assert len(calls) == W.PROC_TRIP and beats[-1] == "unhealthy"


def test_shared_tba_reads_the_cache_and_never_writes_it(env, monkeypatch):
    d = env["data"] / "tba"; d.mkdir()
    p = d / f"event__{EV}__matches.json"
    p.write_text(json.dumps({"etag": "x", "fetched": time.time(), "data": [tba(1)]}))
    assert [m["key"] for m in W.SharedTBA(None).matches(EV)] == [f"{EV}_qm1"]
    p.write_text(json.dumps({"etag": "x", "fetched": time.time() - 3600, "data": [tba(1)]}))
    assert W.SharedTBA(None).matches(EV)[0]["key"] == f"{EV}_qm1"          # stale, no key: the stale copy
    got = []
    monkeypatch.setattr(W.TBA, "get", lambda self, ep, max_age=0: got.append((self.cache_dir, ep)) or [tba(2)])
    monkeypatch.setattr(W, "WORKER_ID", "gpu0-a")
    assert W.SharedTBA("k").matches(EV)[0]["key"] == f"{EV}_qm2"
    assert got[0][0].endswith(os.path.join("cache", "tba-gpu0-a"))          # its own cache dir
    assert json.loads(p.read_text())["etag"] == "x"                          # the main worker's file untouched
    p.unlink()
    monkeypatch.setattr(W.TBA, "get", lambda self, ep, max_age=0: (_ for _ in ()).throw(OSError("offline")))
    with pytest.raises(RuntimeError):
        W.SharedTBA("k").matches(EV)


def test_main_worker_wakes_up_when_a_match_file_appears(env, monkeypatch):
    s0 = W._matches_sig([EV])
    (env["evd"] / "matches").mkdir()
    assert W._matches_sig([EV]) != s0
    s1 = W._matches_sig([EV])
    (env["evd"] / "matches" / f"{EV}_qm1.json").write_text("{}")
    assert W._matches_sig([EV]) != s1
    clock = [0.0]
    monkeypatch.setattr(W.time, "time", lambda: clock[0])

    def tick(s):
        clock[0] += s
        if clock[0] >= 10: (env["evd"] / "matches" / f"{EV}_qm2.json").write_text("{}")
    monkeypatch.setattr(W.time, "sleep", tick)
    W._sleep(120, [EV])
    assert clock[0] < 20                                                     # woke at the new file, not after 120 s


def test_gpu_out_of_memory_is_not_a_failed_try(env, monkeypatch):
    """N=2 jobs on a card with ~350 MiB free (another program holds the rest): the detector's CUDA arena
    fails.  That must not burn the clip's tries (livestream-only: 3 -> "failed"); the pass stops."""
    import process, liveingest as LI
    oom = ("[ONNXRuntimeError] : 1 : FAIL : Non-zero status code returned while running Conv node. "
           "bfc_arena.cc:360 Failed to allocate memory for requested buffer of size 11141120")
    tried = []

    def boom(vpath, *a, **k):
        tried.append(vpath); raise RuntimeError(oom)
    monkeypatch.setattr(process, "process", boom)
    m, status = tba(1), {}
    live = LI.LiveView(EV).for_processing(m, True)
    assert W.process_match(EV, m, {"video_mode": "livestream"}, status, {}, live=live) is False
    st = status[m["key"]]
    assert st["state"] == "waiting_live" and st["attempts"] == 0 and not st.get("live_failed") \
        and not st.get("live_skip") and "out of memory" in st["note"]
    assert W.gpu_oom([oom]) and not W.gpu_oom(["decoder exploded"]) and not W.gpu_oom([])
    # the main worker's pass stops at the first one (qm2, qm3 would hit the same full card)
    monkeypatch.setattr(W, "build_site", lambda ev, t: None)
    tried.clear()
    W.sync(EV, FakeTBA([tba(1), tba(2), tba(3)]))
    assert len(tried) == 1


def test_replay_snapshots_are_only_made_again_when_their_inputs_change(env, monkeypatch):
    """OFF-9: every site build made all of them again (a minute of the worker, and every synced phone downloaded them)."""
    d = env["data"] / "site" / "api" / EV
    monkeypatch.setattr(W, "API", str(d.parent)); monkeypatch.setattr(W, "_SNAP_SIG", {})
    T0 = 1_790_000_000
    ts = [T0 + 1000 * i for i in range(1, 7)]
    tm = lambda n, t, **kw: dict({"key": f"{EV}_qm{n}", "comp_level": "qm", "actual_time": t, "alliances": {}, "score_breakdown": {}}, **kw)
    ms = [tm(1, T0 + 500), tm(2, T0 + 5000)]                      # (a result counts 5 min after its match, the video 10 min later)
    J = lambda p, o: (p.parent.mkdir(parents=True, exist_ok=True), p.write_text(json.dumps(o)))
    put = lambda: J(env["data"] / "tba" / f"event__{EV}__matches.json", {"data": ms})
    team = {"key": "frc1", "nickname": "One", "rank": 3, "opr": 10.0}
    J(d / "event.json", {"teams": [team], "updated": 1}); put()
    for t in ts: J(d / "dash" / f"{t}.json", {"t": t})
    runs, rc = [], [0]

    def run(cmd, timeout):
        a = cmd[5:]
        runs.append(a[0] if a[0] == "--snapshots" else int(a[1]))
        for t in ts if a[0] == "--snapshots" else [int(a[1])]: J(d / "scout" / f"{t}.json", {})
        J(d / "scout" / "index.json", {})
        return rc[0]
    monkeypatch.setattr(W, "_run_logged", run)

    def build():
        runs.clear(); W.scout_snapshots(EV); return list(runs)
    assert build() == ["--snapshots"] and build() == []
    J(d / "event.json", {"teams": [dict(team, rank=1, opr=12.0)], "updated": 2})            # (rank / OPR aren't used in a replay)
    ms.append(tm(3, None, time=T0 + 9000, predicted_time=T0 + 9100)); put()
    assert build() == []
    J(d / "m" / f"{EV}_qm2.json", {"tracks": []}); assert build() == [ts[-1]]                # the newest match: the last one only
    J(d / "m" / f"{EV}_qm1.json", {"tracks": []}); assert build() == ["--snapshots"]          # an early one, tracked late: all
    (d / "scout" / f"{ts[2]}.json").unlink(); assert build() == [ts[2]]
    J(d / "m" / f"{EV}_qm2.json", {"tracks": [1]}); rc[0] = 1
    assert build() == [ts[-1]]; rc[0] = 0
    assert build() == [ts[-1]] and build() == []                                             # failed: tried again
