"""Is a competition ready to be tracked, or what is the one missing thing?  And is the server itself healthy?

    readiness(db, ev) -> GET /events/{ev}/readiness, `ready` + `ready_line` on GET /events, GET .../video-mode checks
    health(db)        -> GET /admin/health

Both give {ready | ok, headline, next, checks, at}.  A check is {key, label, state, detail, href}:
    ok       works
    waiting  happens by itself; the detail says when.  Nobody has to do anything
    warn     works, but somebody should look
    bad      tracking doesn't work until somebody does something
A check may carry `cmd` (a command to type on the server) and upload: "detector" (the page offers PUT /admin/detector).
next {text, detail, href, action, cmd, upload}: the first thing a person has to do (bad), else the first worth a look (warn
with a page to open or a command), else null.  Ready = nothing in the chain is bad or still waiting, i.e. a match played now
is tracked.  The headline names what is bad before anything else: nobody reads "nothing to do" over a dead recorder.

The rules aren't second versions: whether a stream can be tracked is live/liveingest.py trackable() (the worker asks the
same function), which stream is today's is its live_sources() (the recorder's order), when recording starts is its
record_window(), the automatic set-up's state is live/sources.py auto_state().  No numpy / cv2 here."""
import datetime, json, logging, os, re, shutil, sys, time

from . import db as DB, detector, mediadisk, workerstatus
from .config import cfg

_HERE = os.path.dirname(os.path.abspath(__file__))
for _p in (os.path.join(_HERE, "..", "live"), "/srv/live", "/app/live"):
    _p = os.path.normpath(_p)
    if os.path.isdir(_p) and _p not in sys.path:
        sys.path.append(_p)
try:
    import sources as SRC          # live/sources.py
    import layout as LY            # live/layout.py
    import liveingest as LI        # live/liveingest.py
except Exception:                  # pragma: no cover - only when the image lacks live/
    SRC = LY = LI = None

UNCHECKED = "Set up automatically, not checked by a person yet"
SOON_DAYS = 14          # GET /admin/health looks at competitions on now or starting this soon
BACKUP_DAYS = 7         # an older backup is worth a new one before a competition
GB = 1e9
DATA_LOW, DATA_FULL = 5 * GB, 1 * GB            # app data: accounts, results, the site
MEDIA_LOW, MEDIA_FULL = 30 * GB, 5 * GB         # videos: under LIVE_MIN_FREE_GB (30) the recorder deletes old recordings


def _json(p):
    try:
        with open(p) as f:
            return json.load(f)
    except (OSError, ValueError):
        return None


# what tools and Python say (yt-dlp, ffmpeg, a traceback's last line) -> one plain sentence.  First match wins: "could not
# resolve ...: The channel is not currently live" is "not live", not "unreachable".  The Video setup page has the same list
# (web/sources.js PLAIN) for the raw texts it shows itself.
PLAIN = [
    (r"not (currently )?live|is offline|is_upcoming|will begin in|premieres in|live event will begin|this live event has ended|stream (is )?over",
     "The stream isn't live right now."),
    (r"no space left|disk (is )?full|errno 28", "The server's disk is full."),
    (r"\b(404|410)\b|not found|HTTP Error 4\d\d|Server returned 4\d\d|does not exist",
     "Its address answers “not found”. Check the link."),
    (r"not a bot", "YouTube is refusing the server's downloads for now (its bot check)."),
    (r"private video|sign in to confirm|members-only|age-restricted|requires (a )?log ?in|HTTP Error 403|Server returned 403",
     "The video can't be read without a sign-in (private, members-only or age-restricted)."),
    (r"unsupported url|no video formats|unable to extract|is not a valid url|invalid data found|could not find codec",
     "Cyber-Scout can't read this link as a video."),
    (r"cannot resolve|name or service not known|name resolution|getaddrinfo|timed? ?out|connection (refused|reset)|unreachable|network is",
     "The server couldn't reach the video. Check the link and the server's internet connection."),
    (r"frame grabs? failed|could not read enough frames|could not grab|no frames?\b", "No picture could be read from the video."),
]
TECH = re.compile(r"ERROR:|\[[\w#:@ .-]+\]|Traceback|Errno|0x[0-9a-f]{6,}|\bffmpeg\b|yt-dlp|HTTP Error|\w(Error|Exception)\b|NoneType|'\w+' object|[/\\]\w+[/\\]", re.I)


def plain_error(t, other=""):
    """A raw error as a sentence for the pages: the known ones in plain words, `other` for more tool output, and a text that
    is already plain as it is."""
    t = str(t or "").strip()
    hit = next((s for r, s in PLAIN if re.search(r, t, re.I)), None)
    return hit or (other if not t or TECH.search(t) else _sentence(t))


def _evd(ev): return os.path.join(cfg.DATA, "events", ev)
def live_root(): return os.environ.get("LIVE_DIR") or os.path.join(cfg.MEDIA, "live")


# ------------------------------------------------------------------ what the worker published
_SITE = {}      # path -> (mtime, summary): the worker rewrites event.json after every match


def site_summary(ev):
    """Header of the worker's DATA/site/api/<ev>/event.json (name, dates, place, progress), {} if never built."""
    p = os.path.join(cfg.DATA, "site", "api", ev, "event.json")
    try:
        mt = os.path.getmtime(p)
    except OSError:
        return {}
    c = _SITE.get(p)
    if c and c[0] == mt:
        return c[1]
    d = _json(p)
    d = d if isinstance(d, dict) else {}
    out = {k: d[k] for k, t in dict(name=str, short_name=str, start=str, end=str, city=str, state_prov=str, n_done=int, n_total=int,
                                    updated=(int, float), calibrated=(bool, int)).items() if isinstance(d.get(k), t)}
    _SITE[p] = (mt, out)
    return out


def event_info(ev, row=None):
    """TBA's /event as the worker (DATA/tba) or the recorder (DATA/cache/tba_live) last fetched it (timezone, webcasts,
    dates), its dates filled in from the followed row / the site build.  Never asks TBA."""
    out = {}
    for d in ("tba", os.path.join("cache", "tba_live")):
        e = _json(os.path.join(cfg.DATA, d, f"event__{ev}.json"))
        if isinstance(e, dict) and isinstance(e.get("data"), dict):
            out = dict(e["data"]); break
    s = site_summary(ev)
    row = dict(row) if row is not None else {}
    out["start_date"] = row.get("start_date") or out.get("start_date") or s.get("start")
    out["end_date"] = row.get("end_date") or out.get("end_date") or s.get("end") or out["start_date"]
    return out


# ------------------------------------------------------------------ livestream recorder
LIVE_STALE_S = 60      # the recorder service rewrites the status every ~10 s
LIVE_BUSY_MAX_S = 300  # ... or says it's busy (a stream-link check, expect_next_s) for up to this long
LIVE_FIRST_S = 90      # no heartbeat this long after the api started (a fresh stack still starting) = not running
API_STARTED = time.time()
HOW = " On the server, in a terminal, this starts it:"
NOT_RUNNING = f"The recorder isn't running.{HOW} cyber-scout restart recorder"


def _live_limit(st):
    """Seconds without a write before a recorder file is stale: LIVE_STALE_S, plus the busy time it announced."""
    try:
        busy = min(LIVE_BUSY_MAX_S, max(0.0, float(st.get("expect_next_s") or 0)))
    except (TypeError, ValueError):
        busy = 0.0
    return LIVE_STALE_S + busy


def recorder_beat(now):
    """The recorder service's heartbeat (DATA/recorder-status.json, written every loop by live/liveingest.py) ->
    (beat dict | None, fresh: bool).  A clean stop writes stopped: true."""
    hb = _json(os.path.join(cfg.DATA, "recorder-status.json"))
    try:
        at = float(hb.get("at") or 0)
    except (ValueError, TypeError, AttributeError):
        return None, False
    return hb, at > 0 and not hb.get("stopped") and now - at <= _live_limit(hb)


def _ago(s):
    s = max(0, int(s))
    return f"{s} s" if s < 90 else f"{round(s / 60)} min" if s < 5400 else f"{s / 3600:.1f} h"


def recorder_status(ev):
    """GET /events/{ev}/livestream (see there): the recorder's status file for this event, made honest about a service
    that stopped, hasn't started or doesn't follow the event."""
    now = time.time()
    st = _json(os.path.join(_evd(ev), "livestream.json"))
    configured = None
    if SRC is not None:
        try:
            configured = SRC.livestream_url(SRC.load(_evd(ev)))
        except Exception:
            configured = None
    hb, hb_ok = recorder_beat(now)
    seen = float(hb.get("at") or 0) or None if hb else None
    if not isinstance(st, dict) or not st:
        if not configured:
            return dict(event=ev, state="no_source", configured_url=None, stale=True,
                        message="No livestream is added yet: add one in Video setup.")
        out = dict(event=ev, configured_url=configured, stale=False, recorder_seen=seen)
        evs = hb.get("events") if hb_ok else None
        try:
            conf_at = os.path.getmtime(cfg.WORKER_CONF)
        except OSError:
            conf_at = 0.0
        try:                                           # the service read the current config, which doesn't follow ev
            unfollowed = hb_ok and isinstance(evs, list) and ev not in evs and float(hb.get("events_at") or 0) > conf_at
        except (TypeError, ValueError):
            unfollowed = False
        if unfollowed:
            return dict(out, state="idle", message="The recorder records followed competitions only, and this one "
                                                   "isn't followed.")
        if hb_ok and hb.get("error"):
            return dict(out, state="error", updated=seen, age_s=round(now - seen, 1),
                        message=" ".join(filter(None, ["The recorder is running, but something in it keeps failing.",
                                                       plain_error(hb["error"]), "Its log says more: cyber-scout logs recorder"])))
        if hb_ok:
            return dict(out, state="starting", updated=seen, age_s=round(now - seen, 1),
                        message="The recorder picks up this stream within a few seconds.")
        if hb is None and now - API_STARTED < LIVE_FIRST_S:
            return dict(out, state="starting", message="The recorder is starting.")
        return dict(out, state="not_running", stale=True, message=NOT_RUNNING)
    age = now - float(st.get("updated") or 0)
    st.update(event=ev, configured_url=configured, age_s=round(age, 1), stale=age > _live_limit(st), recorder_seen=seen)
    if st.get("state") == "stopped" and not hb_ok:
        # the service stopped cleanly (its last word for this stream): it isn't recording anything now
        st.update(state="not_running", service_state="stopped", stale=True, message=NOT_RUNNING)
    elif st["stale"] and st.get("state") in ("recording", "waiting", "starting"):
        err = plain_error(hb.get("error")) if hb_ok else ""
        st["message"] = (f"The recorder is running but hasn't reported this stream for {_ago(age)}. {err + ' ' if err else ''}Its log says "
                         "more: cyber-scout logs recorder" if hb_ok else
                         f"The recorder hasn't reported for {_ago(age)}.{HOW} cyber-scout restart recorder")
    return st


# ------------------------------------------------------------------ checks
class _Checks(list):
    """[check]; block: tracking a match needs it; todo: what to do, for the headline ("One thing left: <todo>."); wait:
    the headline while it is the thing we wait for."""

    def add(self, key, label, state, detail, href=None, action=None, todo=None, wait=None, block=True, cmd=None, upload=None):
        self.append(dict(key=key, label=label, state=state, detail=detail, href=href, cmd=cmd, upload=upload, _action=action,
                         _todo=todo, _wait=wait, _block=block))

    def by(self, *states, block=None):
        return [c for c in self if c["state"] in states and (block is None or c["_block"] == block)]

    def next(self):
        bad = self.by("bad")
        c = next(iter(bad), None) or next((c for c in self.by("warn") if c["_action"] or c["cmd"]), None)
        if c is None: return None
        t = c["_todo"] or c["label"]
        return dict(text=t[:1].upper() + t[1:], detail=c["detail"], href=c["href"], action=c["_action"], cmd=c["cmd"], upload=c["upload"])

    def headline(self, good):
        bad = self.by("bad")
        if bad:
            t = bad[0]["_todo"] or bad[0]["label"]
            return f"One thing left: {t}." if len(bad) == 1 else f"{len(bad)} things left. First: {t}."
        w = next(iter(self.by("waiting", block=True)), None)
        return (w["_wait"] or w["detail"]) if w else good

    def out(self):
        return [{k: v for k, v in c.items() if not k.startswith("_")} for c in self]


def _day(d):
    """'2026-10-24' -> 'Sat, Oct 24'."""
    d = datetime.date.fromisoformat(str(d)[:10])
    return f"{d:%a, %b} {d.day}"


def _name(s):
    return LI.stream_name(s) if s else "the stream"


def _sentence(t):
    t = re.sub(r"\s+", " ", str(t or "")).strip()
    return (t[:1].upper() + t[1:]).rstrip(".") + "." if t else ""


def _worker_check(C, db, ws, uploads_only=False):
    """The server's tracker, and whether anything that is on takes matches at all."""
    w = ws["worker"]
    if w["state"] == "running" and not ws["reason"]:
        from .routers import machines as M
        if "trackers" not in ws: ws["trackers"] = M.trackers(db)
        here, away, settling = ws["trackers"]
        if not here and (uploads_only or not away):
            page = dict(href="#/machines", action="Open Machines")
            if settling:
                C.add("worker", "Tracking on the server", "waiting", "A machine was just switched on or off: this server's tracker takes it up within "
                      "two minutes.", wait="Nothing to do now: this server's tracker takes up the change on the Machines page within two minutes.")
            elif "server" in M.paused_here() and not away:
                C.add("worker", "Tracking on the server", "bad", "This server is paused on the Machines page and no other machine is on that can "
                      "track, so no match is tracked.", todo="turn tracking on this server back on", **page)
            else:
                C.add("worker", "Tracking on the server", "bad", ("Only other computers are on, and they can't track uploaded match videos: only this "
                      "server can." if away else "No machine is on that can track, so no match is tracked."), todo="turn on a machine that can track", **page)
            return
    dk = ((ws.get("worker_down") or {}).get("docker") or {}).get("problem") or {}     # admins, updater installed
    m = re.match(r"On the server, in a terminal: (cyber-scout \w+ worker)", dk.get("fix") or "")      # (routers/update.py explain())
    more = " ".join(_sentence(dk[k]) for k in ("why", "fix") if dk.get(k) and not (m and k == "fix"))
    st = {"running": "ok", "starting": "waiting"}.get(w["state"], "bad")
    paused = w["state"] == "paused"
    C.add("worker", "Tracking on the server", st, f"{w['line']} {more}".strip(),
          "#/machines" if paused else "#/machines/log/worker" if st == "bad" else None,
          "Resume processing" if paused else "See why" if st == "bad" else None,
          "turn tracking back on" if paused else "start the server's tracker", wait=w["line"],
          cmd=None if st != "bad" or paused else m[1] if m else None if dk.get("fix") else "cyber-scout restart worker")


def _key_check(C, db, ws, n=None, need_list=False):
    if not DB.get_setting(db, "tba_key") and (ws["reason"] == "no_key" or not cfg.SEED_TBA_KEY):     # (.env has one: the worker uses it)
        C.add("tba", "The Blue Alliance", "bad", "No key yet, so there is no match list, no results and no rankings.",
              "#/admin/settings", "Add the key", "add the key for The Blue Alliance")
    elif not need_list:
        C.add("tba", "The Blue Alliance", "ok", "The key is saved.")
    elif n:
        C.add("tba", "Match list", "ok", f"{n} match{'es' if n != 1 else ''} listed on The Blue Alliance.")
    else:
        C.add("tba", "Match list", "waiting", "No matches listed yet. They show up by themselves once The Blue Alliance has the "
              "schedule.", block=False)


def _detector_check(C):
    why = detector.problem()
    if why is None:
        C.add("detector", "Robot detector", "ok", "The file is on the server.")
    else:
        say = {"missing": " isn't on the server", "other": " is another kind of model that doesn't find robots"}
        C.add("detector", "Robot detector", "bad", "The file that finds the robots in the video (robot.onnx)" + say.get(why, " is damaged or incomplete") + ", so no match can be tracked. Upload the one "
              "from another Cyber-Scout server (there it is data/models/robot.onnx). No restart needed.",
              todo="put the robot detector file on the server", upload="detector")


def _helper_records(db, ev):
    """The name of a helping machine that records this event's stream ("Recording only"), or None."""
    from .routers import machines as M, processing as PR
    try:
        a = next((a for a in PR._assignments(ev) if PR._live(a)), None)
        r = M.by_owner(db).get(a.get("by")) if a else None
        return M.name_of(r) if r else (a.get("processor") or "another computer") if a else None
    except Exception:
        return None


def uploads_camera(ev, doc=None):
    """The match uploads (one video per match) have a camera: camera.json that wasn't made on a livestream.  The repo's
    shipped calibrations (events/<ev>/) aren't in the api image: the worker reports those in the site build."""
    live = {s.get("id") for s in (doc or SRC.load(_evd(ev))).get("sources", []) if s.get("kind") == "livestream"}
    for d in LI.event_dirs(ev, cfg.DATA):
        c = _json(os.path.join(d, "camera.json"))
        if isinstance(c, dict): return c.get("source") not in live
    try:
        names = os.listdir(_evd(ev))
    except OSError:
        names = []
    s = site_summary(ev)
    if not s.get("calibrated") or any(n.startswith("camera_") and n.endswith(".json") for n in names): return False
    # (an automatic set-up taken back since that build: the flag is from before)
    base = os.path.join(_evd(ev), "auto_setup")
    undone = [(_json(os.path.join(base, x, "state.json")) or {}).get("undone_at") or 0 for x in (os.listdir(base) if os.path.isdir(base) else [])]
    return not any(u > (s.get("updated") or 0) for u in undone)


def setup_ready(ev, s):
    """live/sources.py setup_ready(): is enough recorded for the automatic set-up? (Looks at the video disk.)"""
    root = live_root()
    return mediadisk.look(("setup", root, ev, s.get("id"), s.get("url")), lambda s=dict(s): SRC.setup_ready(ev, s, root),
                          (None, "the video disk doesn't answer"))


def _stream_camera(ev, s, on_now, rec, after, href):
    """The camera of one stream -> dict(state, detail, href, action, todo, wait): in use, being set up, or what is
    missing.  liveingest.trackable() decides; the rest explains."""
    sid = s["id"]
    tr = LI.trackable(ev, sid, cfg.DATA)
    if tr["ok"]:
        a = SRC.auto_camera(_evd(ev), sid) or {}
        if a.get("auto") and not a.get("checked_at"):
            t = ((SRC.auto_state(_evd(ev), sid) or {}).get("clip_try") or {})
            return dict(state="warn", in_use=True, detail=f"{UNCHECKED}." + (" A later look at a match didn't confirm it." if t else ""), href=href,
                        action="Check the picture", todo="check the camera picture")
        return dict(state="ok", in_use=True, detail="The camera and the field box are set.")
    if tr.get("missing") == "box" and tr.get("camera"):
        return dict(state="bad", detail="The camera is set, but the field box isn't drawn, so this stream isn't tracked.",
                    href=f"{href}/layout/{sid}", action="Draw the field box", todo="draw the field box on the stream")
    a = SRC.auto_state(_evd(ev), sid, cfg.DATA) or {}
    v = (a.get("fixed") or {}).get("verdict")
    by_hand = dict(state="bad", href=href, action="Set up by hand", todo="set up the camera by hand")
    if a.get("running"):
        return dict(state="waiting", detail="Being set up from the recording right now. This takes a few minutes.",
                    wait="Nothing to do now: the camera is being set up from the recording (a few minutes).")
    if a.get("status") == "ok":
        if SRC.auto_accept_due(_evd(ev), sid, a) and SRC.auto_accept_on(cfg.DATA) and not after:
            return dict(state="waiting", detail="The camera was found. It is put to use within a minute or two.",
                        wait="Nothing to do now: the camera was found and is put to use within a minute or two.")
        if v == "bad":
            return dict(by_hand, detail="The camera was found, but the result can't be trusted: the field lines don't match the picture.")
        return dict(state="bad", href=href, action="Check and accept",
                    detail="The automatic set-up was taken back. Check its picture again, or set the camera up by hand." if a.get("undone_at") else
                    "The camera was found. Check that the field lines match the picture, then accept it.",
                    todo="check the camera picture and accept it")
    if a.get("status") == "no_camera" and (a.get("media_kind") != "sample" or after):
        why = plain_error(a.get("message")).rstrip(".") or "the view keeps changing"
        return dict(by_hand, detail=f"No camera that shows the whole field was found: {why[:1].lower() + why[1:]}.")
    if a.get("status") == "error" or a.get("last_error"):
        e = a.get("last_error") or a
        left = max(0, SRC.AUTO_RETRY_S - (time.time() - (e.get("at") or 0)))
        return dict(by_hand, detail=" ".join(filter(None, [
            "The automatic set-up didn't work.", plain_error(e.get("message"), "Something went wrong reading the video."),
            "" if after else f"It tries again by itself in about {max(1, round(left / 60))} min."])))
    if after:
        return dict(by_hand, detail="The camera of this stream was never set up, so its matches aren't tracked.")
    if a.get("status") == "no_camera":
        return dict(state="waiting", detail="The first minutes didn't show the whole field. It tries again with the first match.",
                    wait="Nothing to do now: the camera sets itself up from the first match.")
    kind, why = setup_ready(ev, s)
    if kind:
        return dict(state="waiting", detail="Enough is recorded: the automatic set-up starts within a minute or two.",
                    wait="Nothing to do now: the camera sets itself up from the recording (a few minutes).")
    if rec == "recording" and on_now:
        return dict(state="waiting", detail=f"Sets itself up from the first minutes of the recording ({why}).",
                    wait="Nothing to do now: the camera sets itself up from the first minutes of the recording.")
    return dict(state="waiting", detail="Sets itself up when the stream goes live, from the first minutes of the recording.")


def can_track(ev, doc=None, row=None):
    """Would a played match be tracked with the set-up there is?  The match uploads have a camera, or the stream of the
    day (after the event: any of its streams) has both its camera and its field box."""
    if SRC is None or LI is None: return bool(site_summary(ev).get("calibrated"))
    doc = SRC.load(_evd(ev)) if doc is None else doc
    if SRC.video_mode(doc) != "livestream" and uploads_camera(ev, doc): return True
    info = event_info(ev, row)
    today, phase, _ = _phase(info)
    ls = [s for s in doc.get("sources", []) if s.get("kind") == "livestream"] if phase == "after" else _today_streams(ev, doc, today, info)[:1]
    return any(LI.trackable(ev, s.get("id"), cfg.DATA)["ok"] for s in ls)


def _phase(info):
    """-> (today's dates, before | on | after, the first day of recording): `on` = the recorder's window; unknown dates
    count as on (it records then)."""
    today = LI.today_dates(info)
    w = LI.record_window(info)
    if not w: return today, "on", None
    d = datetime.datetime.now(datetime.timezone.utc).date()
    return today, "before" if d < w[0] else "after" if d > w[1] else "on", w[0]


def _event_day(info, today):
    """The event day the streams of `today` are for: today, else its first (not started) / last (over) day."""
    a, b = info.get("start_date"), info.get("end_date")
    return {a} if a and max(today) < a else {b} if b and min(today) > b else today


def _today_streams(ev, doc, today, info):
    """The streams the recorder tries now, best first; the one it is recording comes first."""
    ls = LI.live_sources(doc, _event_day(info, today), info)
    st = _json(os.path.join(_evd(ev), "livestream.json")) or {}
    if st.get("state") == "recording" and time.time() - float(st.get("updated") or 0) <= _live_limit(st):
        cur = (st.get("source") or {}).get("id")
        ls.sort(key=lambda s: s.get("id") != cur)
    return ls


def stream_now(ev, doc, row=None):
    """The livestream source the recorder is on or tries first today, or None (Video setup page `stream_source`)."""
    info = event_info(ev, row)
    ls = _today_streams(ev, doc, LI.today_dates(info), info)
    return ls[0] if ls else None


def source_setup(ev, doc, s, row=None):
    """One stream's camera set-up for its card on the Video setup page: {state, detail, href, action, needed}.  needed: False
    when its matches are tracked from another video anyway (the uploads, or another set-up stream of the same day)."""
    info = event_info(ev, row)
    _, phase, _ = _phase(info)
    rec = _json(os.path.join(_evd(ev), "livestream.json")) or {}
    c = _stream_camera(ev, s, phase == "on", rec.get("state") if (rec.get("source") or {}).get("id") == s["id"] else None,
                       phase == "after", f"#/{ev}/sources")
    day = LI.webcast_day(s)
    other = (SRC.video_mode(doc) != "livestream" and uploads_camera(ev, doc)) or any(
        x.get("kind") == "livestream" and x.get("enabled", True) and x["id"] != s["id"] and LI.webcast_day(x) in (None, day)
        and LI.trackable(ev, x["id"], cfg.DATA)["ok"] for x in doc.get("sources", []))
    return {k: c.get(k) for k in ("state", "detail", "href", "action")} | {"needed": not other}


def _recorder_error(m):
    """The recorder's own words for a recording that stopped (live/liveingest.py run()) as a sentence."""
    m = str(m or "")
    if m.startswith("recorder exited"): return "The recording stopped with an error."
    if m.startswith("could not start"): return " ".join(filter(None, ["The recording couldn't start.", plain_error(m[16:])]))
    return plain_error(m, "The recording stopped with an error.")


RECORDER_FIX = dict(href="#/machines/log/recorder", action="See why", todo="start the recorder", cmd="cyber-scout restart recorder")


def recorder_dead(now=None) -> bool:
    now = now or time.time()
    hb, ok = recorder_beat(now)
    return not ok and not (hb is None and now - API_STARTED < LIVE_FIRST_S)


def _recorder_check(C, db, ev, s, phase, first, needed):
    st = recorder_status(ev)
    state = st.get("state")
    label = "Recorder"
    see = RECORDER_FIX
    if st.get("stale") and state not in ("recording", "waiting", "starting", "disabled") and recorder_dead():
        state, st = "not_running", {}                  # its last word was "the stream has ended", "idle", ...
    helper = _helper_records(db, ev)
    if helper and state != "recording":
        C.add("recorder", label, "ok", f"{helper} records this stream.")
        return "recording"
    if state in ("not_running",) or (st.get("stale") and state in ("recording", "waiting", "starting")):
        C.add("recorder", label, "bad" if needed else "warn", _sentence((st.get("message") or NOT_RUNNING).split(HOW)[0]) + " No livestream is recorded.", **see)
    elif state == "recording":
        b, dk = st.get("behind_live_s"), st.get("disk") or {}
        low = isinstance(dk.get("free_gb"), (int, float)) and dk["free_gb"] < (dk.get("min_free_gb") or 0)
        C.add("recorder", label, "warn" if low else "ok", f"Recording {_name(st.get('source') or s)}"
              + (f", {b:.0f} s behind live" if isinstance(b, (int, float)) and b < 3600 else "") + "."
              + (f" The video disk is almost full ({dk['free_gb']:.0f} GB free): old recordings are deleted." if low else ""))
    elif state == "disabled":
        C.add("recorder", label, "bad" if needed else "warn", "Recording livestreams is switched off in this server's own settings.", "#/admin/server", "Server settings",
              "turn recording back on")
    elif state == "error":
        n = st.get("restarts") or 0
        C.add("recorder", label, "bad" if needed and n >= 3 else "warn",
              _recorder_error(st.get("message")) + (f" It failed {n} times in a row." if n >= 3 else " It starts again by itself."),
              see["href"], see["action"], "find out why the recording keeps stopping")
    elif phase == "before" and first:
        C.add("recorder", label, "waiting", f"Starts recording by itself on {_day(first)}, the day before the event.", block=False)
    elif state == "stream_over":
        C.add("recorder", label, "waiting", "The stream has ended. The next one is recorded by itself when it goes live.", block=False)
    elif state == "waiting":
        m = str(st.get("message") or "")
        quiet = re.search(r"not (currently )?live|will begin|offline|premiere|not live yet", re.sub(r"^not live: ", "", m), re.I) or "not live:" not in m
        C.add("recorder", label, "waiting", "Watching for the stream: it isn't live yet. Recording starts by itself." if quiet else
              " ".join(filter(None, ["The stream link doesn't answer yet.", plain_error(m.replace("not live: ", "")),
                                     "It is checked again every 2 minutes."])), block=False)
    else:                                              # starting, idle, no_source (picked up on its next loop)
        C.add("recorder", label, "waiting", _sentence(st.get("message") if state in ("starting", "idle") else "")
              or "The recorder picks up this stream within a minute.", block=False)
    return state


def readiness(db, ev, row=None, ws=None):
    """One competition: can the tracker run on its matches, and if not, what is missing (see the module docstring).  Its files
    are read by many programs and may have been edited by hand: an odd one is this competition's problem, not every page's."""
    try:
        return _readiness(db, ev, row, ws)
    except Exception:
        logging.getLogger("cyberscout.api").exception("readiness of %s", ev)
        c = dict(key="files", label="This competition's files", state="bad", detail="One of the files about this competition can't be read, "
                 "so it can't be checked. The server's log says more.", href=None, cmd="cyber-scout logs api", upload=None)
        return dict(event=ev, ready=False, headline="Couldn't check this competition.", checks=[c], phase="on", at=time.time(),
                    next=dict(text="Couldn't check this competition", action=None, **{k: c[k] for k in ("detail", "href", "cmd", "upload")}))


def _readiness(db, ev, row, ws):
    if SRC is None or LI is None:                      # pragma: no cover
        return dict(event=ev, ready=False, headline="Video set-up isn't installed in this server image.", next=None, checks=[], phase="on", at=time.time())
    row = db.execute("SELECT * FROM events WHERE key=?", (ev,)).fetchone() if row is None else row
    ws = workerstatus.processing_state() if ws is None else ws
    doc, info, site = SRC.load(_evd(ev)), event_info(ev, row), site_summary(ev)
    today, phase, first = _phase(info)
    n, done = site.get("n_total") or 0, site.get("n_done") or 0
    video = f"#/{ev}/sources"
    only_live = SRC.video_mode(doc) == "livestream"
    uploads = not only_live and uploads_camera(ev, doc)
    C = _Checks()
    if row is None:
        C.add("followed", "Followed", "bad", "This competition isn't followed, so its matches aren't tracked.", "#/admin/events", "Follow it",
              "follow this competition")
    # ---- the stream of the day, its recorder and its camera
    ls = _today_streams(ev, doc, today, info)
    s = ls[0] if ls else None
    _worker_check(C, db, ws, uploads_only=uploads and s is None)
    _key_check(C, db, ws, n, need_list=True)
    _detector_check(C)
    if phase != "after": _video_disk(C)
    fams = [x for x in doc.get("sources", []) if x.get("kind") == "per_match" and x.get("enabled", True)]
    rec = c = None
    if s is None:
        if uploads:
            C.add("source", "Video", "ok", "No livestream: matches are tracked from their uploaded videos.")
        elif phase == "after":
            C.add("source", "Video", "bad", "No video was found for this competition.", video, "Add a video", "add a video")
        elif fams:
            C.add("source", "Video", "ok", f"Uploaded match videos ({fams[0].get('channel') or 'YouTube'}).")
        elif phase == "on" and doc.get("discovered_at"):
            C.add("source", "Livestream", "bad", "The Blue Alliance lists no livestream for this competition yet. It is added by itself "
                  "when it does. If you have the link, add it now.", video, "Add the stream link", "add the livestream link")
        else:
            C.add("source", "Livestream", "waiting", "The Blue Alliance lists no livestream yet. It is added by itself when it does. "
                  "If you have the link, you can add it now.", video, "Add the stream link",
                  wait="Nothing to do now: the livestream is added by itself once The Blue Alliance lists it.")
        if phase != "after" and not uploads and not fams and recorder_dead():     # (before the stream is known: it won't be recorded)
            C.add("recorder", "Recorder", "bad", "The recorder isn't running, so no livestream will be recorded.", **RECORDER_FIX)
    else:
        d = LI.webcast_day(s)
        other = phase == "on" and d and d not in _event_day(info, today)
        feed = SRC.dynamic_on(s)
        C.add("source", "Livestream", "warn" if other else "ok", (f"The Blue Alliance lists no stream for today. The one for {_day(d)} is tried."
              if other else f"{_name(s)}{f' ({_day(d)})' if d else ''}" + (", robots tracked from every camera." if feed else ".")),
              video if other else None, "Add today's stream" if other else None, "add today's stream link", block=False)
        if phase != "after":
            rec = _recorder_check(C, db, ev, s, phase, first, needed=not uploads)
    if s is not None:
        c = _stream_camera(ev, s, phase == "on", rec, phase == "after", video)
        if phase == "after" and c["state"] == "bad" and can_track(ev, doc, row):
            c = dict(state="ok", detail="The camera and the field box are set.")
        if uploads and not c.get("in_use"):   # the uploads are tracked anyway, only later
            c = dict(c, state="warn" if c["state"] == "bad" else c["state"], detail=f"{c['detail']} Until then matches are tracked from their uploaded videos.")
        if phase == "before" and c["state"] == "waiting" and first:
            c["wait"] = f"Nothing to do now: recording starts on {_day(first)}, and the camera sets itself up from it."
        elif c["state"] == "waiting" and not c.get("wait"):
            c["wait"] = "Nothing to do now: recording and the camera set-up start by themselves when the stream goes live."
        C.add("camera", "Camera set-up", c["state"], c["detail"], c.get("href"), c.get("action"), c.get("todo"), c.get("wait"), block=not uploads)
    elif uploads:
        C.add("camera", "Camera set-up", "ok", "The camera of the uploaded videos is set.")
    elif fams:
        C.add("camera", "Camera set-up", "bad", "The camera of the uploaded videos isn't set, so no match can be tracked.",
              f"{video}/calib/overhead", "Set up the camera", "set up the camera of the uploaded videos")

    # ---- the streams of the days still to come (TBA often lists one link per day)
    if phase != "after": _day_checks(C, ev, doc, info, today, phase, s)

    ready = not C.by("bad", "waiting", block=True)
    if phase == "after":
        good = f"This competition is over: {'all ' if n and done >= n else ''}{f'{done} of ' if done < n else ''}{n} matches tracked." if n else \
               "This competition is over."
        head, nxt = good, C.next() if done < n and C.by("bad") else None
        ready = ready or bool(n and done >= n)
    else:
        good = "Ready: matches are tracked when their videos are uploaded." if uploads and not (c or {}).get("in_use") else \
               f"Ready: recording starts by itself on {_day(first)}." if phase == "before" and first else \
               "Ready: matches are tracked as they are played." if rec == "recording" else \
               "Ready: matches are tracked from the moment the stream goes live."
        head, nxt = C.headline(good), C.next()
    return dict(event=ev, ready=ready, headline=head, next=nxt, checks=C.out(), phase=phase, at=time.time())


def _day_checks(C, ev, doc, info, today, phase, cur):
    """One check per event day still to come whose stream has its own link: it needs its own camera set-up."""
    a, b = info.get("start_date"), info.get("end_date")
    if not a or not b or b <= a: return
    ls = [s for s in doc.get("sources", []) if s.get("kind") == "livestream" and s.get("url") and s.get("enabled", True)]
    if not any(LI.webcast_day(s) for s in ls) or any(not LI.webcast_day(s) for s in ls): return      # one link for every day
    d, last = datetime.date.fromisoformat(a[:10]), datetime.date.fromisoformat(b[:10])
    now = a[:10] if phase == "before" or max(today) < a else max(today)
    while d <= last and (d - datetime.date.fromisoformat(a[:10])).days < 10:
        k = d.isoformat(); d += datetime.timedelta(days=1)
        if k <= now: continue
        s = next((s for s in ls if LI.webcast_day(s) == k), None)
        label = f"Stream for {_day(k)}"
        if s is None:
            C.add(f"day:{k}", label, "waiting", "Not listed on The Blue Alliance yet. It is added by itself when it is.", block=False)
        elif s is not cur:
            ok = LI.trackable(ev, s["id"], cfg.DATA)["ok"]
            C.add(f"day:{k}", label, "ok" if ok else "waiting", f"{_name(s)}: " + ("its camera is already set." if ok else
                  "sets itself up when it goes live."), block=False)


# ------------------------------------------------------------------ the server itself
def _disk(p):
    try:
        u = shutil.disk_usage(p)
        return u.free, u.total, os.stat(p).st_dev
    except OSError:
        return None


def _media_disk():
    m = _disk(cfg.MEDIA)
    inside = not m and os.path.realpath(cfg.MEDIA).startswith(os.path.realpath(cfg.DATA) + os.sep)        # made with the first video
    return _disk(cfg.DATA) if inside else m


def _video_disk(C):
    """-> its (free, total, device), or None with a check that says so."""
    m = None if mediadisk.hangs() else mediadisk.look(("disk",), _media_disk)
    if not m:
        C.add("disk_media", "Disk space for videos", "bad", "The server's video disk doesn't answer, so no video can be read or saved. "
              "It is tried again by itself." if mediadisk.hangs() else "The server's video folder can't be read, so no video can be read or saved.",
              todo="connect the server's video disk")
    return m


def _disk_checks(C):
    d, m = _disk(cfg.DATA), _video_disk(C)
    size = lambda u: f"{u[0] / GB:.0f} GB free of {u[1] / GB:.0f} GB" if u[0] >= 10 * GB else f"{u[0] / GB:.1f} GB free of {u[1] / GB:.0f} GB"
    same = d and m and d[2] == m[2]

    def add(key, label, u, low, full, why):
        st = "bad" if u[0] < full else "warn" if u[0] < low else "ok"
        C.add(key, label, st, f"{size(u)}." + (f" {why}" if st != "ok" else ""), todo="free up disk space on the server")
    if d and not same: add("disk", "Disk space for the app's data", d, DATA_LOW, DATA_FULL, "When it is full, nothing can be saved.")
    if m: add("disk" if same else "disk_media", "Disk space" if same else "Disk space for videos", m, MEDIA_LOW, MEDIA_FULL,
              "Old recordings are deleted to make room, and recording stops when it is full.")


def _backup_check(C, db, soon):
    """When `cyber-scout backup` last ran (it writes DATA/config/last-backup.json {at}); it matters before a competition."""
    try:
        at = float(_json(os.path.join(cfg.DATA, "config", "last-backup.json"))["at"])
    except (KeyError, TypeError, ValueError):
        at = None
    days = None if at is None else max(0, int((time.time() - at) // 86400))
    old = days is None or days > BACKUP_DAYS
    C.add("backup", "Backup", "warn" if old and soon else "ok", ("No backup was made yet." if days is None else
          f"The last one was made {'today' if not days else 'yesterday' if days == 1 else f'{days} days ago'}.")
          + (" A competition is on or starts soon: make one now." if old and soon else "") +
          " A backup holds the accounts, notes, picklists, settings and results, not the videos.",
          todo="make a backup", cmd="cyber-scout backup", block=False)


def _machines_check(C, db):
    """The machines that help this server (its graphics cards, Clients), as the Machines page tells it (GET /machines)."""
    from .routers import machines as M
    try:
        ms = [m for m in M.snapshot(db, True)["machines"] if m.get("kind") in ("gpu", "client")]
    except Exception:                                  # the page itself says what is wrong; this list still answers
        ms = []
    help_ = [m for m in ms if m["state"] in ("working", "idle")]
    bad = next((m for m in ms if m["state"] == "attention"), None)
    C.add("machines", "Helping machines", "warn" if bad else "ok", f"{bad['name']}: {_sentence(bad.get('line'))}" if bad else
          (f"{len(help_)} machine{'s help' if len(help_) != 1 else ' helps'} this server: {', '.join(m['name'] for m in help_[:4])}." if help_ else
           "No other machine helps right now. You can add one on the Machines page."),
          "#/machines", "Open Machines" if bad else None, f"look at {bad['name']}" if bad else None, block=False)


def _updater_check(C):
    from .routers import update
    u = update.current_status()
    if u["native"]:
        C.add("updater", "Updates", "ok", "This server is updated with one command on the server itself.", "#/admin/updates")
    elif not u["installed"]:
        C.add("updater", "Updates", "ok", "Updating from the app isn't set up (optional). How to add it is below, under Updates.", "#/admin/updates")
    elif u["state"] in ("failed", "rolled_back"):
        C.add("updater", "Updates", "warn", "The last update didn't work, and the version before it is running.", "#/admin/updates", "See what happened",
              "look at the last update")
    else:
        C.add("updater", "Updates", "ok", "The updater is running.", "#/admin/updates")
    return u


def health(db):
    """The server: tracker, key, detector, disks, recorder, machines, updater, and every competition that is on or
    starts within SOON_DAYS (its video set-up, and the streams of its later days)."""
    now = time.time()
    ws = workerstatus.processing_state(now, admin=True)
    C = _Checks()
    _worker_check(C, db, ws)
    _key_check(C, db, ws)
    _detector_check(C)
    _disk_checks(C)
    rows = db.execute("SELECT * FROM events ORDER BY start_date, key").fetchall()
    evs = []
    for r in rows:
        if LI is None: break
        try:
            _, phase, first = _phase(event_info(r["key"], r))
        except Exception:
            phase = "on"                               # (readiness() says what is wrong)
        if phase == "on" or (phase == "before" and first and (first - datetime.date.today()).days <= SOON_DAYS): evs.append(r)
    _backup_check(C, db, bool(evs))
    hb, hb_ok = recorder_beat(now)
    if hb_ok:
        C.add("recorder", "Recorder", "warn" if hb.get("error") else "ok", " ".join(filter(None, ["Running, but something in it keeps failing.",
              plain_error(hb["error"]), "Its log says more."])) if hb.get("error") else
              "Running. It records the streams of followed competitions by itself.", *(("#/machines/log/recorder", "See why", "look at the recorder's error")
              if hb.get("error") else ()))
    elif not recorder_dead(now):
        C.add("recorder", "Recorder", "waiting", "Starting: it hasn't reported yet.", wait="The recorder is starting.")
    else:
        C.add("recorder", "Recorder", "bad" if evs else "warn", "The recorder isn't running, so no livestream is recorded.", **RECORDER_FIX)
    _machines_check(C, db)
    typed = _updater_check(C).get("command") or "cyber-scout"           # (it may not be linked on this server)
    if not rows:
        C.add("events", "Competitions", "bad", "No competition is followed, so there is nothing to track.", "#/admin/events", "Follow one",
              "follow a competition")
    elif not evs:
        C.add("events", "Competitions", "ok", "No followed competition is on or starts soon.", "#/admin/events")
    for r in evs:
        ev = r["key"]
        x = readiness(db, ev, r, ws)
        # what is this event's own (the server's own checks are above): the worst of its video checks
        own = [c for c in x["checks"] if c["key"] in ("source", "camera", "files") or (c["key"] == "recorder" and hb_ok)]
        worst = next((c for st in ("bad", "waiting", "warn") for c in own if c["state"] == st), None)
        C.add(f"event:{ev}", r["name"] or ev, worst["state"] if worst else "ok",
              f"{worst['label']} · {worst['detail']}" if worst else "Its video and its camera are set up.",
              (worst or {}).get("href") or f"#/{ev}/sources", "Open video set-up" if worst and worst["state"] in ("bad", "warn") else None,
              f"finish the video set-up of {r['name'] or ev}", block=False, cmd=(worst or {}).get("cmd"))
        for c in x["checks"]:
            if c["key"].startswith("day:"):
                C.add(f"{ev}:{c['key']}", c["label"], c["state"], c["detail"], f"#/{ev}/sources", block=False)
    for c in C:
        if c["cmd"]: c["cmd"] = re.sub(r"^cyber-scout(?= )", lambda _: typed, c["cmd"])
    ok = not C.by("bad")
    good = "Everything is working."
    return dict(ok=ok, headline=C.headline(good) if not ok or C.by("waiting", block=True) else good, next=C.next(), checks=C.out(), at=now)
