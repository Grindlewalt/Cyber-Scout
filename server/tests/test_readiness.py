"""GET /events/{ev}/readiness (and `ready` on GET /events, GET /admin/health): one answer that follows the tracker's own
rule (live/liveingest.py trackable), names the one missing thing, and says what happens by itself.  The states are made
by writing the files the worker, the recorder and the automatic set-up write."""
import datetime, json, os, time

import pytest

from server import db as DB, readiness as RD, workerstatus

from .conftest import FAKE_MODEL, FAKE_TBA, GOOD_KEY

EV = "2026waahs"                    # (not 2026wasam: the repo ships that one's camera)
SID = "tba-webcast-0"
SHAPE = {"key", "label", "state", "detail", "href", "cmd", "upload"}


def day(n): return (datetime.datetime.now(datetime.timezone.utc).date() + datetime.timedelta(n)).isoformat()


def wj(p, d):
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(json.dumps(d))


class Stage:
    """A server where everything works and the event is on today with one Twitch stream; tests break one thing."""
    def __init__(self, admin, data):
        self.admin, self.data, self.evd = admin, data, data / "events" / EV

    def worker(self, **st): wj(self.data / "worker-status.json", dict(dict(at=time.time(), paused=False, reason=None), **st))

    def dates(self, a, b):
        c = DB.connect()
        with DB.tx(c): c.execute("UPDATE events SET start_date=?, end_date=? WHERE key=?", (day(a), day(b), EV))

    def streams(self, *days, **kw):
        """One Twitch channel for every day, or a YouTube link per day (day offsets)."""
        ss = [dict(id=f"tba-webcast-{i}", origin="tba", kind="livestream", provider="youtube", role="dynamic", enabled=True,
                   url=f"https://www.youtube.com/watch?v=aaaaaaaaaa{i}", label=f"Day {i + 1}", webcast=dict(type="youtube", date=day(d)))
              for i, d in enumerate(days)] or [dict(id=SID, origin="tba", kind="livestream", provider="twitch", role="dynamic",
                                                     enabled=True, url="https://www.twitch.tv/firstwa_red1", label="Event webcast · Twitch firstwa_red1")]
        wj(self.evd / "sources.json", dict({"sources": ss, "discovered_at": time.time()}, **kw))

    def live(self, state="recording", sid=SID, **kw):
        wj(self.evd / "livestream.json", dict(dict(state=state, updated=time.time(), source=dict(id=sid, label="Twitch firstwa_red1")), **kw))
        wj(self.data / "recorder-status.json", dict(at=time.time(), events=[EV], events_at=time.time()))

    def camera(self, sid=SID, name="camera.json", box=True, **calib):
        wj(self.evd / name, dict(W=1920, H=1080, source=sid, calib=calib))
        if box: self.box(sid)

    def box(self, sid=SID):
        p = self.evd / "layout.json"
        lay = json.loads(p.read_text()) if p.exists() else {"sources": {}}
        lay["sources"][sid] = dict(W=1920, H=1080, regions=[dict(kind="field", box=[0, 142, 1920, 824])])
        wj(p, lay)

    def auto(self, sid=SID, verdict="good", **kw):
        wj(self.evd / "auto_setup" / sid / "state.json", dict(dict(status="ok", at=time.time(), media_kind="clip", fixed=dict(verdict=verdict)), **kw))

    def get(self): return self.admin.get(f"/events/{EV}/readiness").json()

    def checks(self): return {c["key"]: c for c in self.get()["checks"]}

    def row(self): return next(e for e in self.admin.get("/events").json() if e["key"] == EV)


@pytest.fixture(autouse=True)
def on_tba(monkeypatch):
    monkeypatch.setitem(FAKE_TBA, f"/event/{EV}/simple", dict(key=EV, name="PNW District Auburn Event", year=2026, start_date="2026-03-20"))


@pytest.fixture
def st(admin, data, monkeypatch):
    if RD.SRC is None: pytest.skip("live/ modules not importable")
    monkeypatch.delenv("LIVE_DIR", raising=False)
    assert admin.put("/settings/tba-key", {"key": GOOD_KEY}).status_code == 200
    assert admin.post("/events", {"key": EV}).status_code == 201
    (data / "models").mkdir(); (data / "models" / "robot.onnx").write_bytes(FAKE_MODEL)
    s = Stage(admin, data)
    s.worker(); s.dates(0, 1); s.streams(); s.live()
    return s


def test_ready_when_the_tracker_would_track(st):
    st.camera(accepted_by="Coach")
    r = st.get()
    assert r["ready"] is True and r["next"] is None and r["headline"] == "Ready: matches are tracked as they are played."
    assert all(set(c) == SHAPE for c in r["checks"]) and r["event"] == EV and r["at"] > 0
    assert RD.LI.trackable(EV, SID, str(st.data))["ok"] is True
    e = st.row()
    assert (e["ready"], e["ready_line"], e["needs_setup"]) == (True, r["headline"], False)


@pytest.mark.parametrize("have,todo,where", [("camera", "draw the field box", f"/layout/{SID}"), ("box", None, None)])
def test_camera_without_box_or_box_without_camera_is_not_ready(st, have, todo, where):
    """The by-hand calibration used to save a camera without a box: every page said "set up", nothing was tracked."""
    st.camera(box=False) if have == "camera" else st.box()
    assert RD.LI.trackable(EV, SID, str(st.data))["ok"] is False
    r = st.get(); c = next(c for c in r["checks"] if c["key"] == "camera")
    assert r["ready"] is False and st.row()["needs_setup"] is True
    if todo:
        assert c["state"] == "bad" and r["headline"] == f"One thing left: {todo} on the stream." and r["next"]["href"].endswith(where)
    else:
        assert c["state"] == "waiting" and r["next"] is None          # it sets itself up from the recording


def test_the_one_missing_thing_is_named_first(st):
    st.camera()
    st.worker(paused=True, reason="paused", paused_by="app")
    r = st.get()
    assert r["ready"] is False and r["headline"] == "One thing left: turn tracking back on."
    assert r["next"]["action"] == "Resume processing" and r["next"]["href"] == "#/machines"
    (st.data / "models" / "robot.onnx").unlink()
    r = st.get()
    assert r["headline"] == "2 things left. First: turn tracking back on."
    st.worker()
    r = st.get()
    assert "robot detector" in r["headline"] and "robot.onnx" in r["next"]["detail"] and r["next"]["href"] is None
    assert r["next"]["upload"] == "detector"                      # the page offers PUT /admin/detector


def test_worker_states_are_one_sentence(st, monkeypatch):
    line = lambda: st.admin.get("/session").json()["processing"]["worker"]
    st.camera()
    for age, state, check in ((10, "running", "ok"), (workerstatus.DOWN_S + 60, "stopped", "bad")):
        st.worker(at=time.time() - age)
        w = line()
        assert w["state"] == state and st.checks()["worker"]["state"] == check and st.checks()["worker"]["detail"] == w["line"]
    (st.data / "worker-status.json").unlink()
    monkeypatch.setattr(workerstatus, "STARTED", time.time())
    assert line()["state"] == "starting" and st.checks()["worker"]["state"] == "waiting"      # from second 0, not silence
    r = st.get()
    assert r["ready"] is False and r["next"] is None and "starting" in r["headline"]
    monkeypatch.setattr(workerstatus, "STARTED", time.time() - workerstatus.FIRST_S - 5)
    assert line()["state"] == "never" and st.checks()["worker"]["state"] == "bad"


def test_a_check_carries_the_command_that_fixes_it(st, monkeypatch):
    st.camera()
    st.worker(at=time.time() - workerstatus.DOWN_S - 60)
    assert st.get()["next"]["cmd"] == "cyber-scout restart worker"
    # with the updater, Docker's own reason comes with it: a command where one is enough, else what to do in words
    from server.routers import update
    for c, cmd, text in ((dict(state="exited", exit_code=0), "cyber-scout restart worker", "It was stopped."),
                         (dict(state="exited", exit_code=2), "cyber-scout logs worker", "(exit code 2)."),
                         (dict(state="created", error="could not select device driver"), None, "sudo nvidia-ctk runtime configure")):
        monkeypatch.setattr(update, "container", lambda svc, now, c=c: dict(c, problem=update.explain(dict(c, service=svc))))
        n = st.admin.get("/admin/health").json()["next"]
        assert n["cmd"] == cmd and text in n["detail"] and not (cmd and cmd in n["detail"])
    st.worker(); st.live(updated=time.time() - 900); wj(st.data / "recorder-status.json", dict(at=time.time() - 900, events=[EV]))
    r = st.get()
    assert r["next"]["cmd"] == "cyber-scout restart recorder" and "cyber-scout" not in r["next"]["detail"]
    h = st.admin.get("/admin/health").json()
    assert h["ok"] is False and h["next"]["cmd"] == "cyber-scout restart recorder"


@pytest.mark.parametrize("last", [dict(state="stream_over"), dict(state="no_source"), dict(state="idle", message="outside the event dates"), None])
def test_nothing_to_do_is_never_said_over_a_dead_recorder(st, last):
    """Its last word before it died, or none (the stream isn't listed yet): it will record nothing."""
    if last: st.camera(); st.live(**last, updated=time.time() - 7000)
    else: (st.evd / "sources.json").unlink(); (st.evd / "livestream.json").unlink()
    wj(st.data / "recorder-status.json", dict(at=time.time() - 900, events=[EV]))
    r = st.get()
    assert r["ready"] is False and r["headline"].endswith("tart the recorder.") and r["next"]["cmd"] == "cyber-scout restart recorder"


def test_ready_only_when_something_that_is_on_can_track(st):
    """Everything set up, the tracker's process runs, and nobody takes the matches: the strip said "Ready"."""
    st.camera(accepted_by="Coach")
    card = lambda age=5, **kw: wj(st.data / "processors" / "gpu1-a.json", dict(dict(id="gpu1-a", tag="gpu1", at=time.time() - age, state="idle", host_gpu="1", gpu="0"), **kw))
    def says():
        r, h = st.get(), st.admin.get("/admin/health").json()
        w = next(c for c in r["checks"] if c["key"] == "worker")
        assert w == next(c for c in h["checks"] if c["key"] == "worker") and r["ready"] == (w["state"] == "ok") == st.row()["ready"]
        assert h["ok"] == (w["state"] != "bad") and (w["state"] == "ok" or not r["headline"].startswith("Ready"))
        return w["state"], w["detail"]
    assert says()[0] == "ok"
    assert st.admin.patch("/machines/server", {"paused": True}).status_code == 200
    state, line = says()                                           # before the tracker has seen it, and after
    assert state == "bad" and line == "This server is paused on the Machines page and no other machine is on that can track, so no match is tracked."
    st.worker(tracks_here=False)
    assert says()[0] == "bad" and st.get()["next"]["href"] == "#/machines"
    card(); assert says()[0] == "ok"                               # a graphics card's own program does it
    card(paused=True); assert st.admin.patch("/machines/gpu-gpu1", {"paused": True}).status_code == 200
    assert says()[0] == "bad"
    # not paused here, the tracker left the matches to a card that stopped: it takes over within a pass, not a fault yet
    st.admin.patch("/machines/server", {"paused": False}); st.admin.patch("/machines/gpu-gpu1", {"paused": False}); card(age=900)
    assert says()[0] == "waiting"
    conf = st.data / "config" / "machines.json"
    os.utime(conf, (time.time() - 3000,) * 2)
    assert says() == ("bad", "No machine is on that can track, so no match is tracked.")
    st.worker(tracks_here=True); assert says()[0] == "ok"


def test_other_computers_count_when_there_is_a_livestream(st, monkeypatch):
    from server.routers import machines as M
    st.camera(); st.admin.patch("/machines/server", {"paused": True})
    monkeypatch.setattr(M, "_takers", lambda ms: ([], ["Sam's laptop"]))
    assert st.checks()["worker"]["state"] == "ok"
    (st.evd / "sources.json").unlink(); st.camera("tba-uploads-wide", box=False)      # they only get livestream clips
    assert st.checks()["worker"]["state"] == "bad" and "only this server can" in st.checks()["worker"]["detail"]


@pytest.mark.parametrize("name,content", [("sources.json", "null"), ("sources.json", "[]"), ("layout.json", '"x"'), ("camera.json", "[1]"),
                                          ("livestream.json", '{"state":"recording","updated":"soon","source":"x"}'),
                                          ("../../site/api/2026waahs/event.json", '{"n_done":"x","n_total":[1],"name":5,"start":{},"updated":"y"}')])
def test_one_odd_file_is_one_competitions_problem(st, monkeypatch, name, content):
    """GET /events answered 500 for everybody."""
    monkeypatch.setitem(FAKE_TBA, "/event/2026wasam/simple", dict(key="2026wasam", name="Sammamish", year=2026, start_date="2026-03-06"))
    assert st.admin.post("/events", {"key": "2026wasam"}).status_code == 201
    st.camera(); wj(st.evd / name, None); (st.evd / name).write_text(content)
    for p in ("/events", "/sync/events", f"/events/{EV}/readiness", "/admin/health", "/machines"):
        assert st.admin.get(p).status_code == 200, p
    assert {e["key"] for e in st.admin.get("/events").json()} == {EV, "2026wasam"}


def test_a_competition_that_cant_be_checked_says_so(st, monkeypatch):
    monkeypatch.setattr(RD, "_today_streams", lambda *a: 1 / 0)
    r = st.get()
    assert r["ready"] is False and r["headline"] == "Couldn't check this competition." and r["next"]["cmd"] == "cyber-scout logs api"
    assert st.row()["ready"] is False
    h = st.admin.get("/admin/health").json()
    assert h["ok"] is False and next(c for c in h["checks"] if c["key"] == f"event:{EV}")["state"] == "bad"


def test_before_the_event_it_says_when_recording_starts(st):
    st.dates(5, 6); st.streams()
    st.live("idle", message="outside the event dates")
    r = st.get()
    d = RD._day(day(4))
    assert r["ready"] is False and r["next"] is None
    assert r["headline"] == f"Nothing to do now: recording starts on {d}, and the camera sets itself up from it."
    C = {c["key"]: c for c in r["checks"]}
    assert C["recorder"]["state"] == "waiting" and d in C["recorder"]["detail"]


def test_stream_not_live_yet_is_ready_once_the_camera_is_set(st):
    st.live("waiting", message="not live: ERROR: [twitch:stream] firstwa_red1: The channel is not currently live")
    r = st.get()
    assert r["ready"] is False and r["next"] is None and r["headline"].startswith("Nothing to do now:")
    st.camera()
    r = st.get()
    assert r["ready"] is True and "goes live" in r["headline"]
    rec = next(c for c in r["checks"] if c["key"] == "recorder")
    assert rec["state"] == "waiting" and "ERROR" not in rec["detail"]


@pytest.mark.parametrize("raw,said", [
    ("not live: ERROR: [generic] Unable to download webpage: HTTP Error 404: Not Found (caused by <HTTPError 404>)", "Check the link."),
    ("not live: ERROR: [youtube] abc: Sign in to confirm you're not a bot. Use --cookies-from-browser", "its bot check"),
    ("not live: ERROR: [youtube] abc: Private video. Sign in if you've been granted access", "without a sign-in"),
    ("not live: could not resolve: <urlopen error [Errno -3] Temporary failure in name resolution>", "internet connection"),
    ("not live: ERROR: [weird] KeyError('formats')", "The stream link doesn't answer yet. It is checked again")])
def test_a_link_that_does_not_answer_is_said_in_plain_words(st, raw, said):
    st.live("waiting", message=raw)
    d = st.checks()["recorder"]["detail"]
    assert d.startswith("The stream link doesn't answer yet.") and said in d and d.endswith("It is checked again every 2 minutes.")
    assert not any(x in d for x in ("ERROR", "HTTP", "Errno", "KeyError", "[", "--"))


def test_no_tool_output_in_the_checks(st):
    st.live("error", message="recorder exited with code 1; restart in 120s", restarts=3)
    c = st.checks()["recorder"]
    assert c["detail"] == "The recording stopped with an error. It failed 3 times in a row." and c["href"] == "#/machines/log/recorder"
    st.live("error", message="could not start: OSError(28, 'No space left on device')")
    assert st.checks()["recorder"]["detail"].startswith("The recording couldn't start. The server's disk is full.")
    st.live(); st.auto(status="error", fixed=None, message="'NoneType' object has no attribute 'shape'")
    d = st.checks()["camera"]["detail"]
    assert d.startswith("The automatic set-up didn't work. Something went wrong reading the video. It tries again") and "NoneType" not in d
    wj(st.data / "recorder-status.json", dict(at=time.time(), events=[EV], error="OSError(28, 'No space left on device')"))
    h = {c["key"]: c for c in st.admin.get("/admin/health").json()["checks"]}
    assert h["recorder"]["detail"] == "Running, but something in it keeps failing. The server's disk is full. Its log says more."


def test_plain_text_stays_and_unknown_tool_output_goes():
    assert RD.plain_error("the cameras pan") == "The cameras pan."
    assert RD.plain_error("Traceback (most recent call last)") == "" and RD.plain_error(None, "x") == "x"
    assert RD.plain_error("cannot open /data/events/x/clip.mp4", "It failed.") == "It failed."          # no server paths on a page


def test_recorder_that_stopped_is_the_one_thing(st):
    st.camera(); st.live(updated=time.time() - 900)
    wj(st.data / "recorder-status.json", dict(at=time.time() - 900, events=[EV]))
    r = st.get()
    assert r["ready"] is False and r["headline"] == "One thing left: start the recorder."


def test_day_two_has_its_own_link(st):
    """TBA lists one YouTube link per day: day 1's camera says nothing about day 2's stream."""
    st.dates(-1, 1); st.streams(-1, 0, 1); st.live(sid="tba-webcast-1")
    st.camera("tba-webcast-0")                                     # yesterday's
    r = st.get()
    assert r["ready"] is False and st.row()["needs_setup"] is True
    assert st.admin.get(f"/events/{EV}/video-mode").json()["stream_source"] == "tba-webcast-1"
    C = {c["key"]: c for c in r["checks"]}
    assert C["camera"]["state"] == "waiting" and "Day 2" in C["source"]["detail"]
    later = C[f"day:{day(1)}"]
    assert later["state"] == "waiting" and "sets itself up when it goes live" in later["detail"]
    st.camera("tba-webcast-1", "camera_tba-webcast-1.json")
    r = st.get()
    assert r["ready"] is True                                      # tomorrow's stream doesn't hold today up
    assert {c["key"]: c for c in r["checks"]}[f"day:{day(1)}"]["state"] == "waiting"


def test_uploads_camera_tracks_without_a_stream(st):
    st.camera("tba-uploads-wide", box=False)
    r = st.get()
    assert r["ready"] is True and r["headline"] == "Ready: matches are tracked when their videos are uploaded."
    assert "uploaded videos" in {c["key"]: c for c in r["checks"]}["camera"]["detail"]
    assert st.admin.put(f"/events/{EV}/video-mode", {"video_mode": "livestream"}).status_code == 200
    assert st.get()["ready"] is False and st.row()["needs_setup"] is True        # livestream only never looks at uploads


@pytest.mark.parametrize("state,want,text", [
    (dict(verdict="good"), "waiting", "put to use"),
    (dict(verdict="check"), "bad", "accept"),
    (dict(verdict="bad"), "bad", "can't be trusted"),
    (dict(verdict="good", undone_at=1.0), "bad", "taken back"),
    (dict(status="no_camera", fixed=None, message="the cameras pan"), "bad", "the cameras pan"),
    (dict(status="no_camera", fixed=None, media_kind="sample"), "waiting", "first match"),
    (dict(status="error", fixed=None, message="decode failed"), "bad", "tries again by itself")])
def test_automatic_set_up_states(st, state, want, text):
    st.auto(**state)
    c = st.checks()["camera"]
    assert c["state"] == want and text in c["detail"]


def test_good_result_waits_for_a_person_when_the_option_is_off(st):
    st.auto()
    assert st.admin.patch("/settings", {"options": {"auto_accept": False}}).status_code == 200
    r = st.get()
    assert r["next"]["action"] == "Check and accept" and r["ready"] is False


def test_accepted_by_itself_is_labelled_until_checked(st):
    st.camera(accepted_auto=True, undo_ts=5, accepted_by="automatic set-up", accepted_at=5.0)
    r = st.get(); c = {c["key"]: c for c in r["checks"]}["camera"]
    assert r["ready"] is True and c["state"] == "warn" and RD.UNCHECKED in c["detail"] and r["next"]["action"] == "Check the picture"
    src = st.admin.get(f"/events/{EV}/sources").json()["sources"][0]
    assert src["camera"]["auto"] is True and src["camera"]["checked_at"] is None and src["setup"]["state"] == "warn"
    assert st.admin.post(f"/events/{EV}/sources/{SID}/auto-setup/confirm").status_code == 200
    r = st.get()
    assert r["next"] is None and {c["key"]: c for c in r["checks"]}["camera"]["state"] == "ok"


def test_no_stream_yet(st):
    (st.evd / "sources.json").unlink(); (st.evd / "livestream.json").unlink()
    c = st.checks()
    assert c["source"]["state"] == "waiting" and "camera" not in c and "recorder" not in c      # TBA wasn't asked yet
    wj(st.evd / "sources.json", dict(sources=[], discovered_at=time.time()))
    r = st.get()
    assert r["headline"] == "One thing left: add the livestream link." and r["next"]["href"] == f"#/{EV}/sources"


def test_over_and_unfollowed(st):
    st.dates(-9, -8); st.camera()
    wj(st.data / "site" / "api" / EV / "event.json", dict(key=EV, n_done=40, n_total=69, calibrated=True, updated=time.time(), matches=[]))
    r = st.get()
    assert r["headline"] == "This competition is over: 40 of 69 matches tracked." and "recorder" not in {c["key"] for c in r["checks"]}
    assert st.admin.delete(f"/events/{EV}").status_code == 204
    r = st.get()
    assert r["ready"] is False and r["checks"][0]["key"] == "followed" and r["checks"][0]["state"] == "bad"


def test_following_adds_tbas_streams_at_once(admin, data, monkeypatch):
    monkeypatch.setitem(FAKE_TBA, f"/event/{EV}", dict(FAKE_TBA[f"/event/{EV}/simple"], webcasts=[dict(type="twitch", channel="firstwa_red1")]))
    admin.put("/settings/tba-key", {"key": GOOD_KEY})
    assert admin.post("/events", {"key": EV}).status_code == 201
    j = admin.get(f"/events/{EV}/sources").json()
    assert [s["url"] for s in j["sources"]] == ["https://www.twitch.tv/firstwa_red1"]
    assert not j["discovered_at"]                                  # the worker's own full look still runs
    assert {c["key"]: c for c in admin.get(f"/events/{EV}/readiness").json()["checks"]}["source"]["state"] == "ok"


def test_readiness_roles(team):
    team["admin"].put("/settings/tba-key", {"key": GOOD_KEY}); team["admin"].post("/events", {"key": EV})
    assert team["viewer"].get(f"/events/{EV}/readiness").status_code == 200
    for role in ("viewer", "scout", "strategist"):
        assert team[role].get("/admin/health").status_code == 403


# ------------------------------------------------------------------ GET /admin/health
def test_health_says_what_is_missing(st, monkeypatch):
    st.camera()
    h = st.admin.get("/admin/health").json()
    C = {c["key"]: c for c in h["checks"]}
    assert all(set(c) == SHAPE for c in h["checks"])
    assert {"worker", "tba", "detector", "disk", "recorder", "machines", "updater", f"event:{EV}"} <= set(C)
    assert C[f"event:{EV}"]["state"] == "ok" and all(C[k]["state"] == "ok" for k in ("worker", "tba", "detector", "recorder"))
    (st.data / "models" / "robot.onnx").unlink()
    h = st.admin.get("/admin/health").json()
    assert h["ok"] is False and "robot detector" in h["headline"] and h["next"]["text"].startswith("Put the robot detector")
    monkeypatch.setattr(RD, "_disk", lambda p: (0.4e9, 100e9, 1))
    C = {c["key"]: c for c in st.admin.get("/admin/health").json()["checks"]}
    assert C["disk"]["state"] == "bad" and "0.4 GB free" in C["disk"]["detail"]


def test_a_video_disk_that_is_gone_is_bad_everywhere(st, monkeypatch):
    st.camera()
    monkeypatch.setattr(RD.cfg, "MEDIA", str(st.data.parent / "not-mounted"))
    r, h = st.get(), st.admin.get("/admin/health").json()
    for x in (r, h):
        c = next(c for c in x["checks"] if c["key"] == "disk_media")
        assert c["state"] == "bad" and x["headline"] == "One thing left: connect the server's video disk."
    assert r["ready"] is False and h["ok"] is False


def test_commands_are_the_ones_that_work_on_this_server(st):
    """Only ever updated from the web app: the command was never linked, the updater says how to call it."""
    from server.routers import update
    st.camera()
    wj(st.data / "config" / update.STATUS_FILE, dict(heartbeat=time.time(), state="idle", command="bash /srv/cyber-scout/app/deploy/cyber-scout"))
    assert next(c for c in st.admin.get("/admin/health").json()["checks"] if c["key"] == "backup")["cmd"] == "bash /srv/cyber-scout/app/deploy/cyber-scout backup"


def test_the_backup_row(st):
    st.camera()
    row = lambda: next(c for c in st.admin.get("/admin/health").json()["checks"] if c["key"] == "backup")
    p = st.data / "config" / "last-backup.json"
    assert row()["state"] == "warn" and row()["detail"].startswith("No backup was made yet. A competition is on") and row()["cmd"] == "cyber-scout backup"
    assert st.admin.get("/admin/health").json()["next"]["cmd"] == "cyber-scout backup"
    for d, state, text in ((0, "ok", "today"), (1, "ok", "yesterday"), (5, "ok", "5 days ago"), (30, "warn", "30 days ago")):
        wj(p, dict(at=time.time() - d * 86400 - 60))
        assert (row()["state"], text in row()["detail"]) == (state, True)
    st.dates(60, 61); assert row()["state"] == "ok"               # nothing soon: only the date
    for odd in ("null", "{}", '{"at":"x"}', ""):
        p.write_text(odd); assert row()["detail"].startswith("No backup was made yet.")


def test_health_names_the_event_and_its_later_streams(st):
    st.streams(0, 1); st.live(); st.camera(box=False)
    h = st.admin.get("/admin/health").json()
    C = {c["key"]: c for c in h["checks"]}
    assert C[f"event:{EV}"]["state"] == "bad" and "field box" in C[f"event:{EV}"]["detail"]
    assert C[f"{EV}:day:{day(1)}"]["state"] == "waiting"
    st.dates(60, 61)                                              # months away: not today's problem
    C = {c["key"]: c for c in st.admin.get("/admin/health").json()["checks"]}
    assert f"event:{EV}" not in C and C["events"]["state"] == "ok"
