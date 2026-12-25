"""Cyber-Scout worker: poll TBA, process each newly published match, publish JSON.

Configuration comes from the web app (DATA/config/worker.json, written by the api service; see load_config);
the environment is the fallback for anything not set there:
  TBA_KEY        TBA read key
  EVENTS         comma-separated event keys, e.g. 2026wasam
  DATA           state directory (default /data)
  MODEL          ONNX detector (default $DATA/models/robot.onnx)
  POLL_SECONDS   seconds between TBA polls (default 120)
  ONCE=1         exit when nothing is left to track (with MAX_NEW=n: after one pass, at most n matches)

Everything stateful lives under $DATA:
  events/<key>/camera.json        calibration (falls back to the repo's events/<key>/)
  events/<key>/event.json         optional per-event video config
  events/<key>/overrides.json     manual robot->team fixes
  events/<key>/matches/<m>.json   processed matches (the expensive part; back this up)
  events/<key>/status.json        per-match state
  site/api/...                    generated JSON the web container serves
  tba/ cache/                     disposable caches

Livestream (live/liveingest.py; recorded by the `recorder` service = this file with --recorder): match records
in $MEDIA/live/<ev>/*/matches/ give fast results (site rows "live": teams, score, clip) before TBA posts, and --
when the stream's layout has a field box and its camera is calibrated (camera_<source>.json) -- the match is
tracked from the stream clip at once (process_match live=...), reconciled with TBA when it posts.

Video mode "livestream" (sources.json video_mode; Video setup page "Livestream only"): offseason events without
per-match uploads.  TBA gives the match list (+ lineups, results); no upload is ever looked up (no video plan,
channel scan, TBA match videos or YouTube search).  Each match is tracked from its livestream clip; a match the
stream analyser missed is cut from the recording by TBA's actual_time (liveingest.tba_cut).  Matches without a
clip yet are "waiting_live" with a note saying why; a clip that fails LIVE_ONLY_FAILS times -> "failed".

Process-only processors (`worker.py --process-only` or PROCESS_ONLY=1; compose services processor-gpu0/-gpu1,
deploy/macos CS_PROCESSORS): extra instances that only claim and track matches, in the same order as this worker
(live/claims.py), each with its own WORKER_ID and GPU_DEVICE.  No TBA sync, site build, discovery, video plan,
TBA-time cuts, reconcile or preview proxies: the main worker keeps doing those, wakes up when a new
matches/<key>.json appears (rebuilds the site), and leaves tracking to the processors while one is alive
(WORKER_TRACK=auto, default; 1 = always track here too, 0 = never).  See process_only() below.

One machine can be paused on the Machines page (server/routers/machines.py -> DATA/config/machines.json {"paused":
["server" | <PROCESSOR_TAG>, ...]}): it finishes its match and takes no new one; the rest carries on.
"""
import json, os, re, signal, socket, sys, threading, time, traceback, shutil
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
sys.path.insert(0, HERE)
from tba import TBA, match_label, short_label, sort_key
import videos, identity, sitev2, integrity
import coverage as COV
import modelfile
import runlog
import analytics as AN

DATA = os.environ.get("DATA", "/data")
MODEL = os.environ.get("MODEL", os.path.join(DATA, "models", "robot.onnx"))
POLL = int(os.environ.get("POLL_SECONDS", "120"))
TAG_CSV = os.path.join(HERE, "field", "2026-rebuilt-welded.csv")
API = os.path.join(DATA, "site", "api")
RETRY_NO_VIDEO = 300
V2 = os.environ.get("V2", "1") == "1"            # fuel/shot/analytics enrichment
MEDIA = os.environ.get("MEDIA", "/media")         # kept match videos, served at /media/ (the big disk)
KEEP_VIDEO = os.environ.get("KEEP_VIDEO", "1") == "1"
ID_CONF_MIN = float(os.environ.get("ID_CONF_MIN", "0.5"))   # below: shots/frames are not credited to a team
HUBCAM = os.environ.get("HUBCAM", "0") == "1"   # optional station-camera pass (~1-2 min/match extra)
PAUSED = [os.environ.get("PAUSE_PROCESSING") == "1", "env"]   # [paused, "app" | "env"]: Admin switch, else .env
MAX_ATTEMPTS = 3
VPLAN_S = float(os.environ.get("VPLAN_SECONDS", "60"))   # per poll: time for checking new candidate uploads (video plan)
VPLAN_N = int(os.environ.get("VPLAN_MAX", "12"))         # ... and at most this many uploads
LIVE_FAILS = 2                                           # uploads mode: livestream clip failures before the uploads
LIVE_ONLY_FAILS = int(os.environ.get("LIVE_ONLY_FAILS", "3"))   # livestream-only mode: ... before "failed"
# GPU out of memory (another job / app holds the card): the machine's fault, not the clip's -- never a failed try
GPU_OOM = ("Failed to allocate memory", "out of memory", "CUBLAS failure 3", "CUDNN_STATUS_ALLOC_FAILED",
           "cudaErrorMemoryAllocation", "CUDA failure 2:")
_OOM_AT = [0.0]                                          # last GPU out-of-memory (sync stops its pass after one)


def gpu_oom(errors):
    return bool(errors) and all(any(x in str(e) for x in GPU_OOM) for e in errors)


def log(*a):
    print(time.strftime("%H:%M:%S"), *a, flush=True)       # (live/runlog.py tees stdout: the Machines log shows it too)


def _run_logged(cmd, timeout):
    """subprocess.run(cmd, cwd=REPO, timeout=timeout, check=False), its output line by line through stdout (so docker logs
    and the Machines log both have it).  A timeout kills it, as subprocess.run does."""
    import subprocess
    p = subprocess.Popen(cmd, cwd=REPO, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, errors="replace", bufsize=1)
    t = threading.Timer(timeout, p.kill); t.start()
    try:
        for line in p.stdout:
            print(line.rstrip("\n"), flush=True)
    finally:
        t.cancel(); p.stdout.close(); p.wait()
    return p.returncode


def jload(p, default=None):
    try:
        return json.load(open(p))
    except (FileNotFoundError, json.JSONDecodeError):
        return default


def jsave(p, obj):
    os.makedirs(os.path.dirname(p), exist_ok=True)
    tmp = p + ".tmp"
    json.dump(obj, open(tmp, "w"), separators=(",", ":"))
    os.replace(tmp, p)


def ev_dir(ev): return os.path.join(DATA, "events", ev)


# ------------------------------------------------------------------ order + claims (several processors per event)
# live/claims.py: the same rules for this worker, tools/helper.py and the api (Client "Help with this computer")
import claims as CL
PROCESS_ONLY = os.environ.get("PROCESS_ONLY") == "1"      # (or --process-only, see main)
WORKER_ID = os.environ.get("WORKER_ID") or (
    f"{os.environ.get('PROCESSOR_TAG') or 'proc'}-{socket.gethostname()}" if PROCESS_ONLY else socket.gethostname())
MACHINES_CONF = os.path.join(DATA, "config", "machines.json")   # written by the api: machines paused on the Machines page
CLAIM_S = CL.CLAIM_S
BEAT_S = float(os.environ.get("PROC_BEAT_S", "30"))      # claim + processor heartbeat while a match is tracked
PROC_ALIVE_S = 180.0                                     # a processor heartbeat this fresh = processor alive
PROC_DEAD_S = float(os.environ.get("PROC_DEAD_S", "300"))  # ... older: the processor is gone, its claims are void


def prioritized(ev, ms): return CL.prioritized(DATA, ev, ms)


def claimed_elsewhere(ev, key, by=None):
    by = by or WORKER_ID
    if not CL.claimed_elsewhere(DATA, ev, key, by):
        return False
    return not _void_dead_claim(ev, key)


def claim(ev, key, by=None):
    by = by or WORKER_ID
    if CL.claim(DATA, ev, key, by):
        return True
    return _void_dead_claim(ev, key) and CL.claim(DATA, ev, key, by)


def release(ev, key, by=None): return CL.release(DATA, ev, key, by or WORKER_ID)


def being_tracked(ev, key):
    """Someone (this worker, a processor, tools/helper.py, a Client) holds a live claim on the match."""
    c = CL.read(DATA, ev, key)
    return bool(c) and not c.get("unreadable") and not CL.is_stale(c) and not dead_processor(c.get("by"))


def _safe_id(x=None):
    return re.sub(r"[^A-Za-z0-9._-]", "_", str(x or WORKER_ID))[:64] or "worker"


def _proc_file(pid=None): return os.path.join(DATA, "processors", f"{_safe_id(pid)}.json")


def machine_tag():
    """The name this process has on the Machines page, stable across restarts: "server" for the main worker, else the
    container's PROCESSOR_TAG ("gpu1": all jobs on one card are one machine), else the processor's own id."""
    return "server" if not PROCESS_ONLY else os.environ.get("PROCESSOR_TAG") or WORKER_ID


def machine_paused():
    """An admin paused this machine on the Machines page."""
    d = jload(MACHINES_CONF)
    v = d.get("paused") if isinstance(d, dict) else None
    return isinstance(v, list) and machine_tag() in v


def proc_beat(**state):
    """Processor heartbeat DATA/processors/<WORKER_ID>.json {id, at, pid, gpu, tag, host_gpu, state, current, ...}: the
    main worker counts live processors from these (WORKER_TRACK=auto), and a claim of a processor whose file went stale
    (killed, container recreated) is void (_void_dead_claim).  gpu = the card as this container numbers it, host_gpu =
    its number on the server when compose says so (HOST_GPU)."""
    try:
        jsave(_proc_file(), dict(id=WORKER_ID, at=time.time(), pid=os.getpid(), host=socket.gethostname(),
                                 gpu=None if os.environ.get("FORCE_CPU") == "1" else os.environ.get("GPU_DEVICE", "0"),
                                 tag=machine_tag(), host_gpu=os.environ.get("HOST_GPU") or None,
                                 started=_STARTED, **state))
    except OSError:
        pass


def processors_alive(now=None):
    """Healthy process-only processors (fresh heartbeat, not paused) -> ids."""
    d, now, out = os.path.join(DATA, "processors"), now or time.time(), []
    try:
        names = os.listdir(d)
    except OSError:
        return out
    for n in sorted(names):
        if not n.endswith(".json"): continue
        p = jload(os.path.join(d, n))
        if isinstance(p, dict) and abs(now - float(p.get("at") or 0)) < PROC_ALIVE_S and p.get("state") != "unhealthy" \
                and not p.get("paused"):
            out.append(p.get("id") or n[:-5])
    return out


def dead_processor(by, now=None):
    """`by` is a local process-only processor (it has a heartbeat file) that stopped beating PROC_DEAD_S ago."""
    if not by: return False
    p = jload(_proc_file(by))
    return isinstance(p, dict) and p.get("id", by) == by and \
        abs((now or time.time()) - float(p.get("at") or 0)) >= PROC_DEAD_S      # (abs: the clock was set back)


def _void_dead_claim(ev, key):
    """A claim held by a dead local processor -> removed (True).  Only while it is still that one's (claims.release)."""
    c = CL.read(DATA, ev, key)
    if not c or c.get("unreadable") or not dead_processor(c.get("by")) or not CL.release(DATA, ev, key, c["by"]):
        return False
    log(f"{key}: claim of stopped processor {c['by']} voided")
    return True


def _what(m, live):
    return f"tracking {short_label(m)} ({'livestream clip' if live is not None else 'uploaded video'})"


class _Beat:
    """While a match is tracked: refresh its claim (live/claims.py heartbeat) and, for a processor, its heartbeat
    file every BEAT_S, so a slow match never outlives its claim and the main worker sees the processor alive."""

    def __init__(self, ev, key, what=None):
        self.ev, self.key, self.what, self.stop = ev, key, what, threading.Event()

    def _run(self):
        while not self.stop.wait(BEAT_S):
            try:
                if not CL.heartbeat(DATA, self.ev, self.key, WORKER_ID):
                    log(f"{self.key}: claim lost while tracking (another processor may take it over)")
                if PROCESS_ONLY:
                    proc_beat(state="tracking", current=dict(ev=self.ev, key=self.key, since=self.t0))
            except Exception:
                traceback.print_exc()

    def __enter__(self):
        self.t0 = time.time()
        runlog.doing(self.what or f"tracking {self.key}")
        if PROCESS_ONLY:
            proc_beat(state="tracking", current=dict(ev=self.ev, key=self.key, since=self.t0))
        self.thr = threading.Thread(target=self._run, name="claim-beat", daemon=True)
        self.thr.start()
        return self

    def __exit__(self, *a):
        self.stop.set()
        self.thr.join(timeout=5)
        runlog.doing("")


_STARTED = time.time()


# ------------------------------------------------------------------ match state (status.json + processors' entries)
def load_status(ev):
    """status.json (written by the main worker only) + the per-match entries processors write instead
    (events/<ev>/proc_status/<key>.json): per match the entry with the newer "at" wins."""
    status = jload(os.path.join(ev_dir(ev), "status.json"), {}) or {}
    d = os.path.join(ev_dir(ev), "proc_status")
    try:
        names = os.listdir(d)
    except OSError:
        return status
    for n in names:
        if not n.endswith(".json"): continue
        e = jload(os.path.join(d, n))
        k = n[:-5]
        try:
            newer = isinstance(e, dict) and float(e.get("at") or 0) > float((status.get(k) or {}).get("at") or 0)
        except (TypeError, ValueError):
            newer = False
        if newer:
            status[k] = e
    return status


def save_status(ev, status, key=None):
    """Main worker: the whole status.json.  Processor: only this match's entry, in its own file (two processes
    rewriting status.json would undo each other's states)."""
    if PROCESS_ONLY and key:
        jsave(os.path.join(ev_dir(ev), "proc_status", f"{key}.json"), status.get(key) or {})
    else:
        jsave(os.path.join(ev_dir(ev), "status.json"), status)


def ev_file(ev, name):
    """Data dir first, then the repo's events/<key>/ (shipped calibrations)."""
    p = os.path.join(ev_dir(ev), name)
    return p if os.path.exists(p) else os.path.join(REPO, "events", ev, name)


# ------------------------------------------------------------------ processing
def process_match(ev, m, cfg, status, meta_cache, live=None):
    """live: livestream input (liveingest.LiveView.for_processing) -> its clip is tried first (copied: the
    finally below deletes the working copies), then the per-match uploads as before."""
    st = status.setdefault(m["key"], {})
    only_live = cfg.get("video_mode") == "livestream"
    if only_live and live is None:                     # livestream-only mode never looks for uploads
        st.update(state="waiting_live", note=st.get("note") or "waiting for the livestream clip", at=time.time())
        return False
    if live is None and st.get("state") == "no_video" and time.time() - st.get("at", 0) < RETRY_NO_VIDEO:
        return False
    if only_live or (live is not None and (not live["tba_posted"] or not os.path.exists(ev_file(ev, "camera.json")))):
        cands = []                                     # livestream only / nothing uploaded yet / no upload calibration
    else:
        cands = videos.candidates(m, cfg, meta_cache)
    tries = ([("live", live["video"])] if live is not None else []) + [("upload", v) for v in cands[:3]]
    if not tries:
        st.update(state="no_video", at=time.time()); return False
    cache = os.environ.get("VIDEO_CACHE") or os.path.join(DATA, "cache"); os.makedirs(cache, exist_ok=True)
    t_start = time.time()
    st.update(state="processing", at=t_start, video=tries[0][1]["id"], attempts=st.get("attempts", 0) + 1,
              by=WORKER_ID, machine=machine_tag())      # who: the Machines page
    st.pop("took_s", None); st.pop("live_why", None)
    save_status(ev, status, m["key"])
    import process
    best, best_path, best_cam, errors, paths = None, None, None, [], []
    try:
        # a broadcast upload can be missing camera footage (feed dropped out);
        # try the next acceptable upload of the same match and keep the better one
        for kind, v in tries:
            vpath = os.path.join(cache, f"{m['key']}_{v['id']}.mp4"); paths.append(vpath)
            try:
                if kind == "live":                     # livestream clip: measured auto start, stream camera
                    log(f"{m['key']}: livestream clip {live['clip']} (auto start {live['start']:.2f}s, "
                        f"teams from {live['teams_from']})")
                    shutil.copyfile(live["clip"], vpath)
                    cam_p = live["camera"]
                    pose_p = os.path.join(ev_dir(ev), f"pose_latest_{live['source']}.json")
                    kw = dict(start_hint=live["start"], start_trusted=live.get("start_trusted", True),
                              teams=live["teams"], layout=live["layout"], view_ref=live.get("view_ref"),
                              dynamic=dynamic_for(live),    # program feed: robots from every camera
                              event=None if m.get("livestream") else event_ctx(ev, m))
                else:
                    log(f"{m['key']}: downloading {v['id']} ({v['title']}"
                        f"{', ' + v['type'] + (' -- limited tracking' if v.get('limited') else '') if v.get('type') else ''})")
                    videos.download(v["id"], vpath)
                    cam_p, pose_p = ev_file(ev, "camera.json"), os.path.join(ev_dir(ev), "pose_latest.json")
                    kw = dict(start_hint=start_hint(ev, v), teams=match_teams(m), event=event_ctx(ev, m))
                    lay = upload_layout(ev, v)
                    if lay: kw["layout"] = lay
                log(f"{m['key']}: processing")
                t0 = time.time()
                extra = station_reads(ev, m, vpath, meta_cache, (cfg.get("video_plan") or {}).get(m["key"])) \
                    if HUBCAM and kind != "live" else None
                res = process.process(vpath, cam_p, MODEL, TAG_CSV, log=lambda *a: log(m["key"], *a),
                                      pose_guess=jload(pose_p), extra_reads=extra, **kw)
                pc = res.get("pose", {})
                if pc.get("tags", 0) >= 3 and (pc.get("applied") or (pc.get("moved_px") or 99) < 2.0):
                    jsave(pose_p, res["camera_pose"])          # verified pose: next match starts here
                res.update(key=m["key"], video=dict(id=v["id"], title=v["title"], channel=v["channel"],
                                                    **{k_: v[k_] for k_ in ("type", "limited") if v.get(k_)}),
                           processed_at=time.time(), seconds=round(time.time() - t0))
                if kind == "live":
                    res.update(source="livestream", camera_file=os.path.basename(cam_p), live=dict(live["info"]))
                log(f"{m['key']}: {v['id']} camera coverage {res['feed_ok']:.0%} in {time.time() - t0:.0f}s")
                ig = (res.get("identity") or {}).get("integrity")
                wrong = bool(ig) and integrity.should_retry(ig)
                if wrong:                                   # bumper reads say this is another match's video
                    fl = (ig.get("flags") or [{}])[0]
                    log(f"{m['key']}: {v['id']} looks like the wrong video (likely {fl.get('likely_match')}) -> trying next upload")
                    res["wrong_video"] = fl
                if best is None or (best.get("wrong_video") and not wrong) or \
                        (bool(best.get("wrong_video")) == wrong and res["feed_ok"] > best["feed_ok"] + 0.02):
                    best, best_path, best_cam = res, vpath, cam_p
                if res["feed_ok"] >= 0.9 and not wrong:
                    break
            except Exception as e:
                traceback.print_exc(); errors.append(str(e)[-300:])
        if best is None and gpu_oom(errors):
            _OOM_AT[0] = time.time()
            log(f"{m['key']}: GPU out of memory (not counted as a failed try; retried later)")
            st.update(state="waiting_live" if only_live else "no_video" if live is None else "pending", at=time.time(),
                      attempts=max(0, st.get("attempts", 1) - 1), error="GPU out of memory", gpu_oom=time.time(),
                      note="GPU out of memory on this machine; retrying")
            return False
        if best is not None and best.get("source") == "livestream" and best.get("wrong_video"):
            # the stream clip's bumpers say it is another match: never use this record again; uploads later
            st["live_rejected"] = live["info"]["record_path"]
            if only_live: st["live_skip"] = sorted(set(st.get("live_skip") or []) | {live["info"]["record_path"]})
            log(f"{m['key']}: livestream clip rejected (bumper reads: {best['wrong_video'].get('likely_match')})")
            st.update(state="waiting_live" if only_live else "no_video", at=time.time(),
                      attempts=max(0, st.get("attempts", 1) - 1))
            if only_live:
                st["note"] = (f"livestream clip rejected: bumper reads say it is "
                              f"{best['wrong_video'].get('likely_match') or 'another match'}; waiting for another clip")
            return False
        if best is None and live is not None and not cands:
            st["live_failed"] = st.get("live_failed", 0) + 1     # uploads mode: 2 failures -> wait for the uploads
            err = "; ".join(errors)[-500:] or "livestream clip failed"
            st.update(state="no_video", at=time.time(), error=err, attempts=max(0, st.get("attempts", 1) - 1))
            if only_live:
                n_f, rp = st["live_failed"], live["info"]["record_path"]
                fp = st.setdefault("live_fail_paths", {}); fp[rp] = fp.get(rp, 0) + 1
                if fp[rp] >= 2:                        # this clip twice: next the TBA-time cut / another record
                    st["live_skip"] = sorted(set(st.get("live_skip") or []) | {rp})
                if n_f >= LIVE_ONLY_FAILS:
                    st.update(state="failed", note=f"livestream clip could not be tracked ({n_f} tries): its log says why (Machines, This server)")
                    log(f"{m['key']}: livestream clip failed {n_f} times -> failed ({err[-200:]})")
                else:
                    st.update(state="waiting_live", note=f"livestream clip failed (try {n_f} of {LIVE_ONLY_FAILS}); retrying")
            return False
        if best is None:
            raise RuntimeError("; ".join(errors) or "no usable video")
        if best.get("source") == "livestream" and not live["tba_posted"]:
            st["live_reconcile"] = True                   # re-check teams / refresh shots once TBA posts
        if V2:
            try:                                          # v2: fuel -> shots -> analytics
                import enrich
                # (before TBA posts, its match has score_breakdown: null, which shots.reconcile can't take)
                em = m if best.get("source") != "livestream" else \
                    {k_: v_ for k_, v_ in m.items() if not (k_ == "score_breakdown" and v_ is None)}
                enrich.enrich(ev_dir(ev), m["key"], best_path, best_cam, best, em,
                              log=lambda *a: log(m["key"], *a))
            except Exception:
                traceback.print_exc()                     # v1 data still published
        if KEEP_VIDEO and os.path.isdir(MEDIA):
            try:
                dst = os.path.join(MEDIA, ev, f"{m['key']}.mp4"); os.makedirs(os.path.dirname(dst), exist_ok=True)
                shutil.move(best_path, dst)
                if not PROCESS_ONLY:                      # (processors: the main worker backfills, backfill_proxies)
                    import proxies                        # MEDIA_PROXIES=1: small preview copy for client sync
                    proxies.submit(MEDIA, ev, m["key"], log=lambda *a: log(m["key"], *a))
            except Exception as e:
                log(f"{m['key']}: could not keep video: {e}")
        if HUBCAM and KEEP_VIDEO and V2 and best.get("source") != "livestream":
            try:                                          # optional: driver-station cams (hardware/time permitting)
                import enrich
                enrich.station_pass(DATA, MEDIA, ev, m["key"], best, m, meta_cache, log=lambda *a: log(m["key"], *a))
            except Exception:
                traceback.print_exc()
        # the match file last (like the api's processor uploads): whoever sees it (the main worker rebuilds the
        # site when one appears) finds the shots, analytics and the kept video already there
        jsave(os.path.join(ev_dir(ev), "matches", f"{m['key']}.json"), best)
        st.update(state="done", at=time.time(), error=None, video=best["video"]["id"], source=best.get("source", "upload"),
                  took_s=round(time.time() - t_start, 1))
        st.pop("note", None)
        log(f"{m['key']}: done ({best['video']['id']}, coverage {best['feed_ok']:.0%})")
        return True
    except Exception as e:
        st.update(state="failed" if st["attempts"] >= MAX_ATTEMPTS else "error", at=time.time(),
                  error=str(e)[-500:])
        return False
    finally:
        for vp in paths:
            if os.path.exists(vp): os.remove(vp)
        save_status(ev, status, m["key"])


def station_reads(ev, m, wide_path, meta_cache, plan=None):
    """HUBCAM: fetch the "Match N" inset upload (kept in MEDIA/<ev>/insets) and return the station-camera
    bumper-OCR callable for the tracker -- ~3x more reads, 95.6% -> 98.5% answered identity on the dev set.
    Never fails the match: no inset -> no extra reads."""
    try:
        import stationcam, station_ocr
        inset = os.path.join(MEDIA, ev, "insets", f"{m['key']}.mp4")
        if not os.path.exists(inset):
            v = stationcam.find_inset_video(m, meta_cache, plan=plan)
            if not v:
                return None
            os.makedirs(os.path.dirname(inset), exist_ok=True)
            videos.download(v["id"], inset)
        cal = os.path.dirname(ev_file(ev, "station_red.json"))
        return station_ocr.extra_reads_fn(cal, inset, wide_video=wide_path)
    except Exception:
        traceback.print_exc(); return None


def event_ctx(ev, m):
    """Event context for open-set OCR + match integrity (wrong video / substitution checks)."""
    try:
        t = SharedTBA(os.environ.get("TBA_KEY")) if PROCESS_ONLY else TBA(os.environ["TBA_KEY"], os.path.join(DATA, "tba"))
        return {"teams": [x["key"] for x in t.teams(ev)], "matches": t.matches(ev), "key": m["key"]}
    except Exception:
        return None


def dynamic_for(live):
    """process(dynamic=...) for a livestream clip (live/dynpose.py: robots from every camera of a program feed).
    Env DYNAMIC=1 / 0 forces it on / off; unset: live["dynamic"], resolved by liveingest (trackable /
    for_processing: the source's sources.json "dynamic" true / false, null = the detected "program_feed")."""
    env = os.environ.get("DYNAMIC")
    if env in ("1", "0"):
        return env == "1"
    return bool((live or {}).get("dynamic"))


TBA_STALE_S = float(os.environ.get("PROC_TBA_STALE_S", "600"))


class SharedTBA:
    """Processors' TBA: the main worker's cache (DATA/tba, refreshed every poll), read only -- live/tba.py rewrites
    cache files in place, so a second writer could hand the main worker half a file.  Missing or stale (main worker
    down) -> fetched into this processor's own cache (DATA/cache/tba-<WORKER_ID>), else the stale copy."""

    def __init__(self, key):
        self.key, self._own = key, None

    def get(self, ep, fresh_s):
        d = jload(os.path.join(DATA, "tba", ep.strip("/").replace("/", "__") + ".json"))
        ok = isinstance(d, dict) and "data" in d
        try:
            age = time.time() - float(d.get("fetched") or 0) if ok else float("inf")
        except (TypeError, ValueError):
            age = float("inf")
        if ok and age < fresh_s:
            return d["data"]
        if self.key:
            try:
                if self._own is None:
                    self._own = TBA(self.key, os.path.join(DATA, "cache", f"tba-{_safe_id()}"))
                return self._own.get(ep, max_age=60)
            except Exception as e:
                log(f"TBA {ep}: {e!r:.120} (using the main worker's cache)")
        if ok:
            return d["data"]
        raise RuntimeError(f"no TBA data for {ep}: main worker not running and no TBA key")

    def event(self, key): return self.get(f"/event/{key}", 6 * 3600)
    def matches(self, key): return self.get(f"/event/{key}/matches", TBA_STALE_S)
    def teams(self, key): return self.get(f"/event/{key}/teams/simple", 6 * 3600)


_RECON = {}                                            # (ev, key) -> (match file mtime_ns, needs a reconcile)


def needs_reconcile(ev, key):
    """The match file says it was tracked from the livestream before TBA posted (source "livestream", not
    live.tba_posted) -- by this worker or by any processor (which never writes status.json).  Cached by mtime."""
    p = os.path.join(ev_dir(ev), "matches", f"{key}.json")
    try:
        mt = os.stat(p).st_mtime_ns
    except OSError:
        return False
    c = _RECON.get((ev, key))
    if c and c[0] == mt:
        return c[1]
    r = jload(p) or {}
    need = isinstance(r, dict) and r.get("source") == "livestream" and not (r.get("live") or {}).get("tba_posted")
    _RECON[(ev, key)] = (mt, bool(need))
    return bool(need)


_PROXY_SEEN = {}                                       # (ev, key) -> kept video mtime_ns already checked / queued


def backfill_proxies(ev):
    """Preview proxies (live/proxies.py) for kept videos of tracked matches that have none: processors (process-only,
    tools/helper.py, the Client's "Help with this computer") keep the clip without making one.  Main worker only; one
    check per video version, encodes on proxies' background thread.  -> number queued."""
    if PROCESS_ONLY or not (KEEP_VIDEO and os.path.isdir(MEDIA)):
        return 0
    try:
        import proxies
        if not proxies.enabled():
            return 0
        done = [f[:-5] for f in os.listdir(os.path.join(ev_dir(ev), "matches")) if f.endswith(".json")]
    except (ImportError, OSError):
        return 0
    n = 0
    for k in sorted(done):
        if not proxies.KEY_RE.match(k): continue
        try:
            mt = os.stat(os.path.join(MEDIA, ev, f"{k}.mp4")).st_mtime_ns
        except OSError:
            continue
        if _PROXY_SEEN.get((ev, k)) == mt: continue
        _PROXY_SEEN[(ev, k)] = mt
        if proxies.up_to_date(MEDIA, ev, k): continue
        proxies.submit(MEDIA, ev, k, log=log)
        n += 1
    if n:
        log(f"{ev}: {n} preview prox{'y' if n == 1 else 'ies'} queued (videos kept by processors)")
    return n


def match_teams(m):
    """TBA station order: red 1-3, blue 1-3 (the tracker labels its paths with these)."""
    return {a: m["alliances"][a]["team_keys"] for a in ("red", "blue")}


def start_hint(ev, v):
    """Median detected match start of earlier uploads from the same channel with the
    same kind of title ("Wide Match" vs "Qualification"): cuts are consistent per source."""
    ts = []
    d = os.path.join(ev_dir(ev), "matches")
    for f in os.listdir(d) if os.path.isdir(d) else []:
        r = jload(os.path.join(d, f), {})
        vv = r.get("video", {})
        if r.get("start_source") in ("clock", "motion") and vv.get("channel") == v["channel"] \
                and vv.get("title", "").split()[:1] == v["title"].split()[:1]:
            ts.append(r["t_start"])
    return float(np.median(ts)) if len(ts) >= 3 else None


def is_calibrated(ev):
    """The competition can be tracked: an upload camera (camera.json, data dir or the repo's shipped one), or a stream
    the tracker takes (liveingest.trackable: its own camera and a field box -- the API's readiness asks the same rule).
    Without one, matches wait ("needs Video setup") -- never an error."""
    if os.path.exists(ev_file(ev, "camera.json")):
        return True
    try:
        import liveingest, sources
        return any(liveingest.trackable(ev, s.get("id"))["ok"] for s in sources.load(ev_dir(ev)).get("sources", [])
                   if s.get("kind") == "livestream")
    except Exception:
        traceback.print_exc(); return False


def _any_camera(ev):
    """Some video of this competition has a camera (enough to cut the matches out of the recording)."""
    try:
        own = os.listdir(ev_dir(ev))
    except OSError:
        own = []
    return os.path.exists(ev_file(ev, "camera.json")) or any(f.startswith("camera_") and f.endswith(".json") for f in own)


# ------------------------------------------------------------------ site JSON
GRID = 0.5   # heatmap cell, metres
SETUP_NOTE = "waiting for video setup (the camera isn't set yet)"


NOT_TRACKABLE = "stream not trackable: "            # liveingest wait_reason: the stream's own setup is missing
STILL_TRUE = ("GPU out of memory", "livestream clip failed", "clip ready")   # notes that hold with a clip waiting


def no_model():
    """Why this machine can't track (None: it can): a match started on a missing or half-copied detector only uses up its tries."""
    why = modelfile.problem(MODEL)
    say = {"damaged": " is damaged or incomplete", "other": " is another kind of model: this file doesn't find robots"}
    return why and f"no detector model ({MODEL}{say.get(why, '')})"


def row_wait(state, st, m, played, setup, live_ready, only_live, have_model, upload_cam=True):
    """Why an untracked match isn't tracked yet, for the site row (Matches tab) -> (wait, note).
    wait: not_played | setup | video | queued | model | retry | stream | failed, None while tracked / being tracked;
    note: the reason in plain words (row state_note) or None.  state: the row's state (done / processing / ...);
    st: the match's status.json entry; played: TBA posted it, the stream saw it, or it started (actual_time);
    setup: no camera at all is calibrated; upload_cam: the uploads' own (camera.json) is; live_ready: a trackable
    livestream clip is waiting (it needs no camera.json).  st["live_why"] (uploads mode, sync): why the livestream
    can't stand in for the missing upload."""
    if state in ("done", "processing"): return None, None
    sst = st.get("state") or "pending"
    note = str(st["note"]) if st.get("note") and sst in ("waiting_live", "failed") else None
    if sst == "waiting_live" and live_ready and note and not note.startswith(STILL_TRUE):
        note = None                                    # written before the clip was there
    if sst == "failed":
        return "failed", note or f"tracking failed after {st.get('attempts') or MAX_ATTEMPTS} tries: its log says why (Machines, This server)"
    if not played: return "not_played", None
    if only_live and not live_ready:                   # the reason the livestream-only loop wrote (note_wait)
        if note and note.startswith(NOT_TRACKABLE):
            return "setup", f"waiting for video setup ({note[len(NOT_TRACKABLE):]})"
        if setup: return "setup", SETUP_NOTE
        return "stream", note or "waiting for the livestream clip"
    if not live_ready:
        why = str(st.get("live_why") or "") if sst in ("pending", "no_video", "waiting_live") else ""
        if why.startswith(NOT_TRACKABLE):              # some camera is set, but tracking still can't use the stream
            return "setup", f"no uploaded video yet, and the livestream needs video setup ({why[len(NOT_TRACKABLE):]})"
        if setup: return "setup", SETUP_NOTE           # sync() skips it until a camera is calibrated
        if not upload_cam:                             # only the stream is set up: it is the one video there can be
            return "stream", why or "waiting for the livestream clip"
        if not is_played(m):                           # the stream saw it; uploads are looked up once TBA posts
            return "video", "TBA hasn't posted this match yet: its video is looked up once it does"
    if not have_model: return "model", "robot tracking waits for the detector model"
    if sst == "error":
        return "retry", f"tracking failed (try {st.get('attempts') or 1} of {MAX_ATTEMPTS}); tried again after the matches that wait"
    if sst == "no_video" and not live_ready:
        why = st.get("live_why")
        return "video", f"no match video yet: checked again every {max(1, round(RETRY_NO_VIDEO / 60))} min" + \
            (f" (livestream: {why})" if why else "")
    return "queued", note or "queued: tracked in match order"


def queue_summary(rows, setup, now=None):
    """event.json "queue": the Matches / Schedule queue header in one place.  {tracking: [keys being tracked now],
    waiting: {wait reason: count} (row_wait codes), next: {key, short, time} the earliest unplayed match by TBA's
    predicted (else scheduled) time, not older than 3 h | None, setup: the video setup tracking needs is missing}."""
    now = time.time() if now is None else now
    waiting = {}
    for r in rows:
        if r.get("wait"): waiting[r["wait"]] = waiting.get(r["wait"], 0) + 1
    t = lambda r: r.get("pred") or r.get("time") or 0
    nx = sorted((r for r in rows if r.get("wait") == "not_played" and t(r) > now - 3 * 3600), key=t)
    return dict(tracking=[r["key"] for r in rows if r.get("state") == "processing"], waiting=waiting,
                next=dict(key=nx[0]["key"], short=nx[0]["short"], time=t(nx[0])) if nx else None, setup=bool(setup))




def build_site(ev, tba):
    runlog.doing(f"building the site for {ev}")
    info = tba.event(ev); ms = sorted(tba.matches(ev), key=sort_key)
    lv = live_view(ev)                                 # livestream records: fast results + not-yet-listed matches
    if lv:
        ms = sorted(ms + lv.extra_matches({m["key"] for m in ms}), key=sort_key)
    teams = {t["key"]: t for t in tba.teams(ev)}
    status = load_status(ev)                           # incl. the processors' per-match states
    mdir = os.path.join(ev_dir(ev), "matches")
    results = {}
    for m in ms:
        r = jload(os.path.join(mdir, f"{m['key']}.json"))
        if r: results[m["key"]] = r
    ids = identity.assign_event(results, ms, jload(os.path.join(ev_dir(ev), "overrides.json"), {}))
    try:
        oprs = tba.oprs(ev) or {}
    except Exception:
        oprs = {}
    try:
        rk = {r["team_key"]: r["rank"] for r in (tba.rankings(ev) or {}).get("rankings", [])}
    except Exception:
        rk = {}

    out_dir = os.path.join(API, ev)
    per_team = {k: dict(matches=[], autos=[], heat=None, an=[], an_web=[], shots=[], intakes=[], auto_paths=[])
                for k in teams}
    rules = jload(os.path.join(HERE, "field", "rebuilt_rules.json"), {}) or {}
    L, W = 16.541, 8.069
    nx, ny = int(np.ceil(L / GRID)), int(np.ceil(W / GRID))
    match_rows = []
    only_live = ev_video_mode(ev) == "livestream"
    setup, upload_cam = not is_calibrated(ev), os.path.exists(ev_file(ev, "camera.json"))
    have_model, now = no_model() is None, time.time()
    for m in ms:
        k = m["key"]; r = results.get(k); st = status.get(k, {})
        row = dict(key=k, label=match_label(m), short=short_label(m), level=m["comp_level"],
                   time=m.get("actual_time") or m.get("time"), pred=m.get("predicted_time"),
                   red=dict(teams=m["alliances"]["red"]["team_keys"], score=m["alliances"]["red"]["score"]),
                   blue=dict(teams=m["alliances"]["blue"]["team_keys"], score=m["alliances"]["blue"]["score"]),
                   winner=m.get("winning_alliance"),
                   state="done" if r else "processing" if being_tracked(ev, k) else st.get("state", "pending"))
        if lv:
            lv.decorate_row(row, m)                    # row["live"]; stream teams/score until TBA posts
        if not r:                                      # why it isn't tracked yet: Matches tab pill + header
            played = is_played(m) or bool(row.get("live")) or bool(m.get("actual_time") and now > m["actual_time"])
            ready = played and (_live_only(lv, m, is_played(m), set(st.get("live_skip") or [])) if only_live else
                                live_input(lv, m, is_played(m), status)) is not None
            w, note = row_wait(row["state"], st, m, played, setup, ready, only_live, have_model, upload_cam)
            if w: row["wait"] = w
            if w in ("queued", "retry"): row["live_ready"] = bool(ready)    # true: a clip is cut, Clients can take it
            if note: row["state_note"] = str(note)[:200]
        if r:
            lab = ids.get(k, {})
            row["id_conf"] = round(min([lab.get(a, {}).get("confidence", 0) for a in ("red", "blue")]), 2)
            row["feed_ok"] = r.get("feed_ok", 1.0)
            tracks = []
            for t in r["tracks"]:
                a = lab.get(t["alliance"], {})
                team = a.get("labels", {}).get(t["idx"])
                tracks.append(dict(alliance=t["alliance"], idx=t["idx"], team=team,
                                   id_conf=t.get("team_conf", a.get("confidence")), manual=a.get("manual", False),
                                   team_conf=t.get("team_conf"), conf=t.get("conf"),
                                   reads=((r.get("identity") or {}).get("per_team_reads") or {}).get(team),
                                   xy=t["xy"], obs=t["obs"], stats=t["stats"],
                                   height=t["feat"].get("height")))
                if team in per_team:
                    # team pages: everything from the team's own end (red end = left);
                    # the field is point-symmetric, so blue is a 180 degree rotation
                    xy = np.array(t["xy"], float) / 100.0
                    if t["alliance"] == "blue":
                        xy = np.c_[L - xy[:, 0], W - xy[:, 1]]
                    hz = r["hz"]; fa = int(r["t_auto_end"] * hz); ft = int(r["t_teleop_start"] * hz)
                    if r.get("auto_feed_ok", 1.0) >= 0.7:        # skip autos the camera didn't film
                        per_team[team]["autos"].append(dict(
                            match=k, short=row["short"], alliance=t["alliance"],
                            xy=np.round(xy[:fa + 1:2] * 100).astype(int).tolist(),
                            obs=t["obs"][:fa + 1:2], conf=a.get("confidence")))
                    live = np.ones(len(xy), bool)
                    for g0, g1 in r.get("feed_gaps", []):
                        live[int(g0 * hz):int(g1 * hz) + 1] = False
                    H = np.histogram2d(xy[ft:][live[ft:], 0], xy[ft:][live[ft:], 1], bins=[nx, ny], range=[[0, L], [0, W]])[0]
                    per_team[team]["heat"] = H if per_team[team]["heat"] is None else per_team[team]["heat"] + H
                    per_team[team]["matches"].append(dict(match=k, short=row["short"], alliance=t["alliance"],
                                                          conf=a.get("confidence"), **t["stats"]))
            # ---- v2: shots + per-robot analytics (when the match has been enriched)
            evs = jload(os.path.join(ev_dir(ev), "shots", f"{k}.json"))
            an = jload(os.path.join(ev_dir(ev), "analytics", f"{k}.json"))
            team_of = {t["idx"]: t["team"] for t in tracks}
            conf_of = {t["idx"]: t.get("conf") for t in tracks}
            alli_of = {t["idx"]: t["alliance"] for t in tracks}
            v2 = {}
            if evs:
                shots_out = []
                for sh in evs.get("shots", []):
                    who = sh.get("shooter") or {}
                    ti = who.get("track_idx")
                    team = team_of.get(ti) if who.get("kind") == "robot" else None
                    unattr = None
                    if team is not None:
                        cf = conf_of.get(ti)
                        if cf:                                   # per-frame identity conf at launch
                            fi = int(round((sh["t"] - (r["t_start"] - 0.5)) * r["hz"]))
                            if cf[max(0, min(len(cf) - 1, fi))] < ID_CONF_MIN:
                                team, unattr = None, "low_identity_conf"
                    shots_out.append({kk: sh.get(kk) for kk in ("t", "match_t", "period", "shooter", "origin", "v0", "acc", "drag",
                                                               "landing", "target", "outcome", "hub_active", "conf",
                                                               "apex_z", "t_entry", "t_obs", "outcome_conf")}
                                     | {"team": team, "unattributed": unattr})
                    if team in per_team and sh.get("origin"):
                        al = alli_of.get(ti, "red")
                        # a "miss" at the other alliance's hub is a clear out of that end (analytics._is_clear)
                        oc = sh.get("outcome")
                        pk = sh.get("pass_kind") if oc == "pass" else None   # hubcam can flip a pass to made
                        if oc == "missed" and sh.get("target") not in (None, f"{al}_hub"):
                            oc, pk = "pass", "clear"
                        o = sitev2.team_frame(sh["origin"], al); ld = sitev2.team_frame(sh.get("landing") or sh["origin"], al)
                        per_team[team]["shots"].append({"xy": [round(o[0] * 100), round(o[1] * 100)],
                                                        "land": [round(ld[0] * 100), round(ld[1] * 100)],
                                                        "o": oc, "k": pk, "p": sh.get("period"), "m": row["short"]})
                for it in evs.get("intakes", []) or []:
                    team = team_of.get(it.get("track_idx"))
                    if team in per_team and it.get("xy"):
                        x, y = sitev2.team_frame(it["xy"], alli_of.get(it.get("track_idx"), "red"))
                        per_team[team]["intakes"].append([round(x * 100), round(y * 100)])
                v2["shots"] = shots_out
                v2["intakes"] = evs.get("intakes", []) or []
                v2["reconcile"] = evs.get("reconcile")
                act = evs.get("hub_active") or {}
                per = rules.get("periods") or []
                v2["periods"] = [{"name": pp["name"], "t0": pp["t0"], "t1": pp["t1"],
                                  "active": {a_: (act.get(a_) or {}).get(pp["name"]) for a_ in ("red", "blue")}}
                                 for pp in per]
            if an:
                at = an.get("tracks") or {}
                web = []
                for t in tracks:
                    a_ = at.get(str(t["idx"])) or at.get(t["idx"]) or {}
                    if a_:
                        a_.setdefault("meta", {})["team"] = t["team"]
                    w = sitev2.web_track_analytics(a_) if a_ else None
                    web.append(w)
                    if a_ and t["team"] in per_team:
                        per_team[t["team"]]["an"].append(a_); per_team[t["team"]]["an_web"].append(w)
                        au = a_.get("auto") or {}
                        if au.get("path"):
                            per_team[t["team"]]["auto_paths"].append({"match": k, "alliance": t["alliance"],
                                                                      "path": au["path"], "coverage": au.get("coverage") or 0})
                    for mm_ in per_team.get(t["team"], {}).get("matches", [])[-1:]:
                        if mm_["match"] == k and w: mm_["analytics"] = w
                v2["analytics"] = web
            cal = jload(ev_file(ev, r.get("camera_file") or "camera.json"), {}) or {}   # stream camera if tracked live
            if cal:
                pose = r.get("camera_pose") or {}
                v2["camera"] = {"W": cal["W"], "H": cal["H"], "K": cal["K"], "dist": cal["dist"],
                                "rvec": pose.get("rvec", cal["rvec"]), "tvec": pose.get("tvec", cal["tvec"])}
            fu = jload(os.path.join(ev_dir(ev), "fuel", f"{k}.json"))
            if fu is not None:
                jsave(os.path.join(out_dir, "m", f"{k}.fuel.json"), fu)
                v2["fuel_url"] = f"{k}.fuel.json"
            if os.path.exists(os.path.join(MEDIA, ev, f"{k}.mp4")):
                v2["video_local"] = f"media/{ev}/{k}.mp4"
            stn = jload(os.path.join(ev_dir(ev), "stations", f"{k}.json"))
            if stn and os.path.exists(os.path.join(MEDIA, ev, "insets", f"{k}.mp4")):
                v2["stations"] = stn                      # station cams for the Analyze camera switcher
            sb = m.get("score_breakdown") or {}
            if row.get("live"):
                v2["live"] = row["live"]
                v2["score_source"] = row.get("score_source")
            site_m = dict(**v2,
                key=k, label=row["label"], short=row["short"], event=ev, hz=r["hz"], frames=r["frames"],
                t_start=r["t_start"], start_detected=r.get("start_detected"),
                t_auto_end=r["t_auto_end"], t_teleop_start=r["t_teleop_start"], video=r["video"],
                feed_ok=r.get("feed_ok", 1.0), feed_gaps=r.get("feed_gaps", []),
                field=r["field"], red=row["red"], blue=row["blue"], winner=row["winner"],
                breakdown={a: {kk: vv for kk, vv in (sb.get(a) or {}).items() if not isinstance(vv, dict)}
                           for a in ("red", "blue")},
                tracks=tracks, identity=r.get("identity"))
            COV.apply_stops(site_m); COV.apply_credited(site_m)     # before the first write: sitev2.verified_team_files needn't write it again
            jsave(os.path.join(out_dir, "m", f"{k}.json"), site_m)
        match_rows.append(row)

    try:
        routines = AN.cluster_autos({tk: pt["auto_paths"] for tk, pt in per_team.items() if pt["auto_paths"]})
    except Exception:
        traceback.print_exc(); routines = {}
    team_rows = []
    for tk, t in teams.items():
        pt = per_team[tk]; mm = pt["matches"]
        def avg(f):
            v = [x[f] for x in mm if x.get(f) is not None]
            return round(float(np.mean(v)), 2) if v else None
        row = dict(key=tk, number=COV.team_number(tk), nickname=t.get("nickname"), rank=rk.get(tk),
                   opr=round(oprs.get("oprs", {}).get(tk, 0), 1) if oprs.get("oprs") else None,
                   tracked=len(mm), distance_m=avg("distance_m"), auto_distance_m=avg("auto_distance_m"),
                   max_speed=avg("max_speed"), time_own_zone=avg("time_own_zone"),
                   time_neutral=avg("time_neutral"), time_opp_zone=avg("time_opp_zone"),
                   id_conf=round(float(np.mean([x["conf"] or 0 for x in mm])), 2) if mm else None)
        heat = pt["heat"]
        tv2 = {}
        if pt["an"]:
            try:
                agg = AN.team_aggregate(pt["an"])
                tv2["analytics"] = sitev2.web_team_analytics(agg, pt["an_web"], row["id_conf"] or 0.0)
            except Exception:
                traceback.print_exc()
        if pt["shots"]: tv2["shots_map"] = pt["shots"]
        if pt["intakes"]: tv2["intakes_map"] = pt["intakes"]
        rt = routines.get(tk)
        if rt:
            short = {x["match"]: x["short"] for x in pt["autos"]}
            for au in pt["autos"]:
                au["routine"] = rt["labels"].get(au["match"])
            tv2["routines"] = [{"id": r_["id"], "name": f"Auto {r_['id']}", "n": r_["n"], "of": rt.get("n_autos"),
                                "freq": r_.get("freq"), "matches": [short.get(x, x) for x in r_.get("matches", [])],
                                "xy": [[round(a_ * 100), round(b_ * 100)] for a_, b_ in r_.get("rep_path_red_frame", [])],
                                "start_xy": r_.get("start"), "end_xy": r_.get("end"),
                                "kind": r_.get("kind"), "consistency": r_.get("mean_intra_dist")}
                               for r_ in rt.get("routines", [])]
        row_q = dict(row, **tv2)
        row["q"] = sitev2.event_q(row_q)
        team_rows.append(row)
        jsave(os.path.join(out_dir, "t", f"{tk}.json"), dict(
            **row, **tv2, event=ev, matches=mm, autos=pt["autos"], grid=GRID,
            heat=None if heat is None else (heat / max(heat.sum(), 1)).round(5).tolist()))
    team_rows.sort(key=lambda r: (r["rank"] or 999, COV.team_order(r["key"])))
    n_done = sum(1 for r in match_rows if r["state"] == "done")
    calibrated = is_calibrated(ev)
    now = time.time()
    jsave(os.path.join(out_dir, "event.json"), dict(
        key=ev, name=info.get("name"), short_name=info.get("short_name"), year=info.get("year"),
        start=info.get("start_date"), end=info.get("end_date"), city=info.get("city"),
        state_prov=info.get("state_prov"), updated=now, n_done=n_done, n_total=len(match_rows),
        calibrated=calibrated, needs_setup=not calibrated, queue=queue_summary(match_rows, setup, now),
        matches=match_rows, teams=team_rows,
        livestream=live_summary(ev), video_mode=ev_video_mode(ev)))
    evs = jload(os.path.join(API, "events.json"), [])
    evs = [e for e in evs if e["key"] != ev] + [dict(key=ev, name=info.get("name"), short_name=info.get("short_name"),
                                                      year=info.get("year"),
                                                      start=info.get("start_date"), end=info.get("end_date"),
                                                      city=info.get("city"), state_prov=info.get("state_prov"),
                                                      n_done=n_done, n_total=len(match_rows), updated=now,
                                                      calibrated=calibrated)]
    jsave(os.path.join(API, "events.json"), sorted(evs, key=lambda e: e.get("start") or "", reverse=True))
    if os.environ.get("DASHBOARD", "1") == "1":       # strategy dashboard (EPA prior + video), replay snapshots
        try:
            runlog.doing(f"building the site for {ev}: strategy dashboard")
            _run_logged([sys.executable, "-m", "live.strategy.dashboard", DATA, ev, "--site",
                         "--snapshots", "--only-missing"], timeout=900)
        except Exception:
            traceback.print_exc()
    try:                                               # team spec sheets, defense library, scout.json (before goals:
        import scouting                                # the Selection pitch cards read scout.json)
        runlog.doing(f"building the site for {ev}: spec sheets and defense")
        scouting.site_build_extra(DATA, ev, log=log)
        scout_snapshots(ev)
    except Exception:
        traceback.print_exc()
    try:                                               # rankings, district points, season goal, schedule, selection
        sys.path.insert(0, REPO)
        from live.strategy import goals
        runlog.doing(f"building the site for {ev}: rankings, schedule, selection")
        goals.site_build(DATA, ev, team=os.environ.get("DASH_TEAM", "frc4911"))
        try:                                           # per-match plans (mp/), predictions as of each match's start
            from live.strategy import matchplan
            matchplan.build(DATA, ev, team=os.environ.get("DASH_TEAM", "frc4911"), log=log)
        except Exception:
            traceback.print_exc()
        runlog.doing(f"building the site for {ev}: selection snapshots")
        _run_logged([sys.executable, "-m", "live.strategy.goals", DATA, ev, "--selection-snapshots"],   # only the missing ones, ~4 s each
                    timeout=900)
    except Exception:
        traceback.print_exc()
    log(f"{ev}: site rebuilt ({n_done}/{len(match_rows)} matches tracked)")


_SNAP_SIG = {}            # (event, snapshot time) -> what that snapshot was last made from (a restart makes them all again)


def _snapshot_inputs(ev):
    """-> {t: digest of everything scout/<t>.json is made from}, for every dash/<t>.json (live/scouting.py build_asof: the
    teams, the results posted by t, the tracked matches whose video counts by then, the dashboard snapshots up to t)."""
    import hashlib, scouting
    d = os.path.join(API, ev)
    h = lambda x: hashlib.sha256(x if isinstance(x, bytes) else json.dumps(x, sort_keys=True, default=str).encode()).hexdigest()

    def of_file(*p):
        try:
            with open(os.path.join(d, *p), "rb") as f:
                return h(f.read())
        except OSError:
            return None
    teams = h([{k: v for k, v in t.items() if k not in ("rank", "opr")} for t in (jload(os.path.join(d, "event.json")) or {}).get("teams") or []])
    ms = []
    for m in scouting._tba_matches(DATA, ev):
        t = COV.posted(m)
        ms += [(t, h([m["key"], t, m.get("comp_level"), m.get("alliances"), m.get("score_breakdown")])),
               (t + COV.VIDEO_LAG, h([m["key"], of_file("m", f"{m['key']}.json")]))]
    ms.sort()
    dash = sorted(int(n[:-5]) for n in (os.listdir(os.path.join(d, "dash")) if os.path.isdir(os.path.join(d, "dash")) else [])
                  if n[:-5].isdigit() and n.endswith(".json"))
    snaps = [(t, of_file("dash", f"{t}.json")) for t in dash]
    return {t: h([teams, [x for x in ms if x[0] <= t], [x for x in snaps if x[0] <= t]]) for t in dash}


def scout_snapshots(ev):
    """Replay snapshots scout/<t>.json (~2 s each), only those whose inputs changed: a match tracked late changes every
    snapshot after it, a new one just the last few, a build with no news none (they all were made again every time)."""
    now, out = _snapshot_inputs(ev), os.path.join(API, ev, "scout")
    todo = [t for t, sig in now.items() if _SNAP_SIG.get((ev, t)) != sig or not os.path.exists(os.path.join(out, f"{t}.json"))]
    if not todo and os.path.exists(os.path.join(out, "index.json")): return
    runs = [["--asof", str(t)] for t in todo] if 0 < len(todo) <= len(now) // 2 else [["--snapshots"]]
    for a in runs:
        if _run_logged([sys.executable, "-m", "live.scouting", DATA, ev, *a], timeout=900) != 0: return    # next build again
        _SNAP_SIG.update({(ev, t): now[t] for t in (todo if a[0] == "--snapshots" else [int(a[1])])})


# ------------------------------------------------------------------ livestream (live/liveingest.py)
def live_view(ev):
    """The event's livestream records (None when there are none / the module is unavailable)."""
    try:
        import liveingest
        v = liveingest.LiveView(ev)
        return v if v else None
    except Exception:
        traceback.print_exc(); return None


def ev_video_mode(ev):
    """sources.json video_mode: "auto" (uploads + livestream) | "livestream" (livestream only)."""
    try:
        import sources
        return sources.video_mode(sources.load(ev_dir(ev)))
    except Exception:
        return "auto"


def live_summary(ev):
    try:
        import liveingest
        return liveingest.status_summary(ev, DATA)
    except Exception:
        return None


def live_input(lv, m, played, status, max_fail=LIVE_FAILS):
    """Livestream clip input for process_match, unless this record was rejected / failed before."""
    if lv is None: return None
    try:
        live = lv.for_processing(m, played)
    except Exception:
        traceback.print_exc(); return None
    if live is None: return None
    st = status.get(m["key"], {})
    if st.get("live_rejected") == live["info"]["record_path"] or st.get("live_failed", 0) >= max_fail:
        return None
    return live


_TBA_OCR = {}


def _cut_ocr(ev):
    """Overlay OCR for measuring a TBA-time clip's auto start (loaded once; the event's clock box applied)."""
    try:
        import livestream as LS, layout as LY
        if "o" not in _TBA_OCR:
            _TBA_OCR["o"] = LS.OverlayOCR()
        if _TBA_OCR.get("ev") != ev:
            LS.apply_layout(LY.find(ev=ev), None, log=log); _TBA_OCR["ev"] = ev
        return _TBA_OCR["o"]
    except Exception as e:
        log(f"{ev}: overlay OCR unavailable for TBA-time clips ({e!r:.120}): starts from TBA time")
        _TBA_OCR["o"] = None
        return None


def _live_only(lv, m, played, skip):
    if lv is None: return None
    try:
        return lv.for_processing(m, played, skip=skip)
    except Exception:
        traceback.print_exc(); return None


def _recorded(ev):
    """The recorder has a recording of this event's stream (LIVE_DIR/<ev>/): a missed match can be cut from it."""
    try:
        import liveingest
        return os.path.isdir(os.path.join(liveingest.live_dir(), ev))
    except Exception:
        return False


CUT_AHEAD = int(os.environ.get("CUT_AHEAD", "8"))


def cut_ahead(ev, ms, lv, status, limit=CUT_AHEAD):
    """Cut the played matches the stream analyser missed (no clip, no upload) from the recording by TBA time BEFORE
    tracking any, a few seconds each, so processors on other cards have clips to take while this worker tracks one
    (it used to cut one, track it for minutes, then cut the next: the GPU 1 processor sat idle).  -> the LiveView."""
    n = 0
    for m in ms:
        k = m["key"]
        if n >= limit: break
        if not is_played(m) or (m.get("videos") or []) or status.get(k, {}).get("state") == "failed": continue
        if os.path.exists(os.path.join(ev_dir(ev), "matches", f"{k}.json")) or claimed_elsewhere(ev, k): continue
        if live_input(lv, m, True, status) is not None: continue            # it has a clip already
        live, lv, _ = live_only_input(ev, lv, m, True, status)
        n += live is not None
    return lv


def live_only_input(ev, lv, m, played, status):
    """Livestream-only mode: the match's clip (a record not rejected / failed twice), else a cut by TBA time
    (liveingest.tba_cut) when the stream analyser missed it.  -> (live input | None, LiveView, why-not note)."""
    st = status.get(m["key"], {})
    skip = set(st.get("live_skip") or [])
    live = _live_only(lv, m, played, skip)
    if live is not None: return live, lv, None
    why = lv.wait_reason(m, skip) if lv else "nothing recorded from the livestream yet"
    if why and (why.startswith("stream not trackable") or why.startswith("the stream's teams") or why.startswith("teams unknown")):
        return None, lv, why                       # a cut by time would not help
    try:
        import liveingest
        p, why2 = liveingest.tba_cut(ev, m, log=log, ocr=lambda: _cut_ocr(ev))
    except Exception as e:
        traceback.print_exc(); p, why2 = None, f"TBA-time cut failed: {e!r:.120}"
    if p is None:
        return None, lv, why if why2 in ("TBA has no start time for this match", "match not over yet") else \
            (f"{why}; {why2}" if why else why2)
    lv = live_view(ev)
    live = _live_only(lv, m, played, skip)
    return live, lv, None if live else (lv.wait_reason(m, skip) if lv else why2)


def note_live_why(status, key, why):
    """Uploads mode: remember why the livestream can't stand in for a missing upload (row_wait shows it; the match's
    state stays, so the uploads are still looked up).  True if it changed."""
    st = status.setdefault(key, {})
    if (st.get("live_why") or None) == (why or None): return False
    if why: st["live_why"] = why
    else: st.pop("live_why", None)
    return True


def note_wait(status, key, why):
    """livestream-only mode: mark a match as waiting for its clip (with the reason); True if status changed."""
    st = status.setdefault(key, {})
    if st.get("state") in ("done", "processing", "failed"): return False
    why = why or "waiting for the livestream clip"
    if st.get("state") == "waiting_live" and st.get("note") == why: return False
    st.update(state="waiting_live", note=why, at=time.time())
    return True


def live_reconcile(ev, m, status):
    """TBA posted a match that was tracked from the livestream before it did: if TBA's lineup differs from
    the teams used (stream OCR / substitution), re-track (the result moves to <key>.live-teams.json); else
    re-run the v2 enrichment with TBA's score breakdown (hub-active shifts, scoring reconciliation)."""
    st = status.setdefault(m["key"], {})
    p = os.path.join(ev_dir(ev), "matches", f"{m['key']}.json")
    r = jload(p)
    st.pop("live_reconcile", None)
    if not r or r.get("source") != "livestream":
        return
    li = r.setdefault("live", {})
    tba_teams = match_teams(m)
    li["tba_score"] = {a: m["alliances"][a]["score"] for a in ("red", "blue")}
    if li.get("teams") and li["teams"] != tba_teams:
        log(f"{m['key']}: TBA lineup {tba_teams} != stream teams {li['teams']}: re-tracking")
        os.replace(p, p[:-5] + ".live-teams.json")
        st.update(state="pending", at=time.time())
        return
    if V2:
        vid = os.path.join(MEDIA, ev, f"{m['key']}.mp4")
        vid = vid if os.path.exists(vid) else li.get("clip")
        if vid and os.path.exists(vid):
            try:
                import enrich
                enrich.enrich(ev_dir(ev), m["key"], vid, ev_file(ev, r.get("camera_file") or "camera.json"), r, m,
                              log=lambda *a: log(m["key"], *a))
            except Exception:
                traceback.print_exc()
    li.update(tba_posted=True, reconciled_at=time.time())
    jsave(p, r)
    save_status(ev, status)
    log(f"{m['key']}: reconciled with TBA (stream {li.get('stream_score')} / TBA {li['tba_score']})")


# ------------------------------------------------------------------ loop
def video_plan(ev, tba, tba_ms, cfg, uploads=True):
    """TBA discovery on its own (webcasts -> livestream sources, upload families; throttled) + the per-match
    video plan (live/videoplan.py: a few new candidate uploads checked per poll, time-boxed) -> cfg["video_plan"]
    for videos.candidates.  Never fails the sync: without a plan the title rules apply.  uploads=False
    (livestream-only mode): the webcast discovery only, no plan."""
    try:
        import sources, videoplan
        try:
            sources.auto_discover(DATA, ev, tba.event(ev), tba_ms, log=log)
        except Exception:
            traceback.print_exc()
        if not uploads:
            return cfg
        md = os.path.join(ev_dir(ev), "matches")
        done = {f[:-5] for f in os.listdir(md) if f.endswith(".json")} if os.path.isdir(md) else set()
        plan = videoplan.refresh(DATA, ev, tba_ms, budget_s=VPLAN_S, max_n=VPLAN_N, log=log, done_keys=done)
        cfg["video_plan"] = plan.get("matches") or {}
    except Exception:
        traceback.print_exc()
    return cfg


def upload_layout(ev, v):
    """process(layout=...) for a plan-chosen upload (videoplan.layout_for: its type's drawn layout, or detected
    station insets masked); None = the event's default layout lookup."""
    if not (isinstance(v, dict) and v.get("plan")): return None
    try:
        import videoplan
        return videoplan.layout_for(ev_dir(ev), v)
    except Exception:
        traceback.print_exc(); return None


def event_cfg(ev):
    """The event's video config: event.json + the admin-configured video sources (Video setup page) -> which uploads to
    use, video_mode."""
    cfg = jload(ev_file(ev, "event.json"), {}) or {}
    try:
        import sources
        doc = sources.load(ev_dir(ev))
        cfg = sources.video_config(doc, cfg, jload(os.path.join(ev_dir(ev), "layout.json"), None))
        cfg["video_mode"] = sources.video_mode(doc)
    except Exception:
        traceback.print_exc()
    return cfg


def match_order(ev, tba_ms, lv):
    """Processing order (the same in this worker and every processor): by time, the livestream's synthesized
    matches merged in, then priority.json first."""
    ms = sorted(tba_ms, key=lambda m: (m.get("actual_time") or m.get("time") or 0, sort_key(m)))
    if lv:
        ms = sorted(ms + lv.extra_matches({m["key"] for m in ms}),
                    key=lambda m: (m.get("actual_time") or m.get("time") or 0, sort_key(m)))
    return prioritized(ev, ms)


def is_played(m):
    return m["alliances"]["red"]["score"] is not None and m["alliances"]["red"]["score"] >= 0 and not m.get("livestream")


_DELEGATING = [None]


def delegating():
    """The main worker leaves match tracking to the process-only processors: WORKER_TRACK=0 always, 1 never,
    auto (default) while at least one healthy processor is alive (DATA/processors/*.json).  Always while an admin
    paused this machine on the Machines page."""
    w = os.environ.get("WORKER_TRACK", "auto").strip().lower()
    ids = ["paused on the Machines page"] if machine_paused() else [] if w in ("1", "on", "yes") else \
        ["WORKER_TRACK=0"] if w in ("0", "off", "no") else processors_alive()
    on = bool(ids)
    if on != _DELEGATING[0]:
        if on or _DELEGATING[0] is not None:
            log(f"match tracking left to the other machines ({', '.join(ids)})" if on else "tracking matches here")
        _DELEGATING[0] = on
        _status_write()                                # "tracks_here" (Machines page)
    return on


_FAILED = {}          # (event, match) -> _asked_mtime when its try failed: not again before the others had theirs (sync_all)


def _asked_mtime(ev):
    """When somebody last chose a match to track next (priority.json); None: never."""
    try: return os.path.getmtime(os.path.join(ev_dir(ev), "priority.json"))
    except OSError: return None


def sync(ev, tba, max_new=None, track=True):
    """max_new: track at most this many matches (0: publish only; None: all that are ready).  track=False (no detector
    model yet): TBA results, livestream fast results and the site only.  While process-only processors are alive
    (delegating()), this worker does everything but the tracking itself."""
    runlog.doing(f"polling TBA for {ev}")
    conf = _conf_mtime()
    tba_ms = tba.matches(ev)
    lv = live_view(ev)                                 # livestream records (live/liveingest.py)
    ms = match_order(ev, tba_ms, lv)
    status = load_status(ev)                           # (+ processors' per-match states)
    cfg = event_cfg(ev)
    delegate = track and (delegating() or max_new == 0)
    only_live = cfg.get("video_mode") == "livestream"
    if only_live and ev not in _LIVE_ONLY_LOGGED:
        _LIVE_ONLY_LOGGED.add(ev)
        log(f"{ev}: video mode livestream only (TBA match list; no uploads looked up)")
    elif not only_live:
        _LIVE_ONLY_LOGGED.discard(ev)
    cfg = video_plan(ev, tba, tba_ms, cfg, uploads=not only_live)
    meta_cache = jload(os.path.join(DATA, "cache", "ytmeta.json"), {}) or {}
    has_cam = os.path.exists(ev_file(ev, "camera.json"))
    can_cut = _any_camera(ev) and _recorded(ev)        # a stream's own camera is enough (camera_<source>.json)
    ready = is_calibrated(ev)                          # has_cam is only about the uploads: a set-up stream counts here
    if not ready and ev not in _NEEDS_SETUP_LOGGED:              # once per event: not an error, just not set up yet
        _NEEDS_SETUP_LOGGED.add(ev)
        log(f"{ev}: needs Video setup (no camera calibration): match tracking waits; results/rankings still published")
    elif ready:
        _NEEDS_SETUP_LOGGED.discard(ev)
    done_any = False; n = 0; more = False; dirty = False
    if track and (only_live or can_cut):
        lv = cut_ahead(ev, ms, lv, status)
    for m in ms:
        played = is_played(m)
        if played and (status.get(m["key"], {}).get("live_reconcile") or needs_reconcile(ev, m["key"])):
            live_reconcile(ev, m, status)              # TBA posted a match tracked from the stream (here or elsewhere)
        if only_live:                                  # livestream only: the clip (or a TBA-time cut), never uploads
            k = m["key"]
            if os.path.exists(os.path.join(ev_dir(ev), "matches", f"{k}.json")): continue
            if status.get(k, {}).get("state") == "failed": continue
            started = bool(m.get("actual_time")) and time.time() > m["actual_time"] + MATCH_S_WAIT
            if not (played or started or (lv and k in lv.fast)):
                continue                               # not played yet: nothing to wait for
            if claimed_elsewhere(ev, k): continue          # a helper is processing it
            live, lv, why = live_only_input(ev, lv, m, played, status)
            if live is None:
                dirty = note_wait(status, k, why) or dirty
                continue
            if not track:                              # no detector model: the clip waits for it
                dirty = note_wait(status, k, "clip ready; robot tracking waits for the detector model") or dirty
                continue
        else:
            live = live_input(lv, m, played, status)       # trackable livestream clip: process now, TBA or not
            why = None
            if live is None and played and can_cut and not (m.get("videos") or []) \
                    and not os.path.exists(os.path.join(ev_dir(ev), "matches", f"{m['key']}.json")) \
                    and status.get(m["key"], {}).get("state") != "failed":
                # no match upload and the stream analyser missed it: cut it from the recording by TBA's start time, as
                # livestream-only mode does (2026wamil: the stream shows no running clock during a match, so only Q1 was
                # found and 15 played matches sat "queued" in auto mode)
                live, lv, why = live_only_input(ev, lv, m, played, status)
            if played and (why or status.get(m["key"], {}).get("live_why")):
                dirty = note_live_why(status, m["key"], why) or dirty        # the row says what is missing
            if not has_cam and live is None: continue
            if not played and live is None: continue
            if os.path.exists(os.path.join(ev_dir(ev), "matches", f"{m['key']}.json")): continue
            if status.get(m["key"], {}).get("state") == "failed": continue
        if not track or delegate: continue             # no detector model: the rest publishes / a processor tracks it
        if _FAILED.get((ev, m["key"]), 0) == _asked_mtime(ev): continue               # the others first (0: no failed try)
        if claimed_elsewhere(ev, m["key"]) or not claim(ev, m["key"]): continue     # another machine has it
        t_try = time.time()
        try:
            with _Beat(ev, m["key"], _what(m, live)):
                ok = process_match(ev, m, cfg, status, meta_cache, live=live)
        finally:
            release(ev, m["key"])
        if ok:
            done_any = True; n += 1
            jsave(os.path.join(DATA, "cache", "ytmeta.json"), meta_cache)
            build_site(ev, tba)
            if max_new and n >= max_new:
                more = True; break
        elif _OOM_AT[0] >= t_try:
            break                                      # GPU full: the next match would fail the same way
        elif max_new == 1 and (live is not None or status.get(m["key"], {}).get("state") in ("error", "failed")):
            _FAILED[(ev, m["key"])] = _asked_mtime(ev)
            more = True; break                         # a failed try takes as long as a good one: start over after it too
        elif _conf_mtime() != conf:
            more = True; break                         # a pause or a setting changed meanwhile: start over with it
    if dirty:
        save_status(ev, status)
    jsave(os.path.join(DATA, "cache", "ytmeta.json"), meta_cache)
    if not done_any:
        build_site(ev, tba)
    try:
        backfill_proxies(ev)                           # clips kept by processors get their preview copy here
    except Exception:
        traceback.print_exc()
    return more                                        # True: stopped at max_new (there may be more to do)


_NEEDS_SETUP_LOGGED = set()
_LIVE_ONLY_LOGGED = set()
MATCH_S_WAIT = 163 + 180          # livestream only: a match TBA says started this long ago should have a clip


# ------------------------------------------------------------------ several competitions
def comp_dates(ev, tba):
    """(start, end) ISO dates of an event from TBA (cached an hour), (None, None) when unknown."""
    try:
        e = tba.event(ev) or {}
        return e.get("start_date"), e.get("end_date") or e.get("start_date")
    except Exception:
        return None, None


def comp_order(events, tba, today=None):
    """The events in processing order: competitions on now first (earliest start first), then upcoming ones (soonest first),
    then finished ones (most recent first), unknown dates last. Each competition keeps its own data, calibration and site;
    the order only decides who gets the GPU first."""
    import datetime as _dt
    today = today or _dt.date.today().isoformat()
    live, upcoming, done, unknown = [], [], [], []
    for ev in events:
        s, e = comp_dates(ev, tba)
        if not s: unknown.append(ev)
        elif s <= today <= (e or s): live.append((s, ev))
        elif today < s: upcoming.append((s, ev))
        else: done.append((e or s, ev))
    return [ev for _, ev in sorted(live)] + [ev for _, ev in sorted(upcoming)] + [ev for _, ev in sorted(done, reverse=True)] + unknown


OTHERS_S = 900.0      # while matches are tracked one after the other, the other competitions' pages are renewed this often
_SYNCED = {}          # event -> when its last sync ended


def sync_all(events, tba, max_new=None, track=True):
    """One pass over every followed competition, in the order of comp_order + claims.asked_first: results, clips and pages,
    and ONE match tracked, the first that is ready.  The next pass follows at once, so a pause, "track next", a processor
    that starts and new results count from the next match on, also when the match failed: that one waits until nothing else
    is ready (or somebody chooses again what comes next).  max_new (MAX_NEW, by hand): that many per competition.
    -> True when there may be more to track (don't sleep long)."""
    more = False
    for ev in CL.asked_first(DATA, comp_order(events, tba)):
        if more and not max_new and time.time() - _SYNCED.get(ev, 0) < OTHERS_S: continue
        cap = max_new or (0 if more else 1)
        try:
            more = bool(sync(ev, tba, cap) if track else sync(ev, tba, cap, track=False)) or more
        except Exception:
            traceback.print_exc()
        _SYNCED[ev] = time.time()
    if not more:
        _FAILED.clear()
    return more


# ------------------------------------------------------------------ process-only processors
PROC_POLL = float(os.environ.get("PROC_POLL_SECONDS", "20"))     # idle: look for a match this often (+ wake-ups)
PROC_TRIP = int(os.environ.get("PROC_FAIL_TRIP", "2"))           # this many failed matches in a row ->
PROC_TRIP_S = float(os.environ.get("PROC_FAIL_PAUSE", "600"))    # ... the processor pauses (GPU out of memory etc.)


def next_job(ev, tba):
    """The first match of the event (match_order) this processor may track now, claimed -> (m, cfg, live) | None.
    The main worker's rules: not done, not failed, not claimed elsewhere; livestream-only mode: a usable clip that
    exists (TBA-time cuts are the main worker's job); auto mode: a trackable livestream clip, else the uploads once
    TBA posted (the main worker's video plan, read from video_plan.json)."""
    lv = live_view(ev)
    ms = match_order(ev, tba.matches(ev) or [], lv)
    status = load_status(ev)
    cfg = event_cfg(ev)
    only_live = cfg.get("video_mode") == "livestream"
    if not only_live:
        try:
            import videoplan
            cfg["video_plan"] = (videoplan.load_plan(ev_dir(ev)) or {}).get("matches") or {}
        except Exception:
            traceback.print_exc()
    has_cam = os.path.exists(ev_file(ev, "camera.json"))
    done = lambda k: os.path.exists(os.path.join(ev_dir(ev), "matches", f"{k}.json"))
    for m in ms:
        k = m["key"]; st = status.get(k, {}); played = is_played(m)
        if done(k) or st.get("state") == "failed": continue
        if only_live:
            started = bool(m.get("actual_time")) and time.time() > m["actual_time"] + MATCH_S_WAIT
            if not (played or started or (lv and k in lv.fast)): continue
            if claimed_elsewhere(ev, k): continue
            live = _live_only(lv, m, played, set(st.get("live_skip") or []))
            if live is None: continue
        else:
            live = live_input(lv, m, played, status)
            if live is None and not (has_cam and played): continue
            if live is None and st.get("state") == "no_video" and time.time() - st.get("at", 0) < RETRY_NO_VIDEO:
                continue
            if claimed_elsewhere(ev, k): continue
        if not claim(ev, k): continue
        if done(k):                                    # finished by someone between the check and the claim
            release(ev, k); continue
        return m, cfg, live
    return None


def _tidy_claims(events):
    """At start: give back claims this WORKER_ID still holds (a restart mid-match) and drop processor heartbeat
    files older than an hour (their claims are stale by then)."""
    for ev in events or []:
        d = os.path.join(ev_dir(ev), "claims")
        for n in (os.listdir(d) if os.path.isdir(d) else []):
            if n.endswith(".json") and (CL.read(DATA, ev, n[:-5]) or {}).get("by") == WORKER_ID:
                release(ev, n[:-5]); log(f"{n[:-5]}: released this processor's claim from before the restart")
    d = os.path.join(DATA, "processors")
    for n in (os.listdir(d) if os.path.isdir(d) else []):
        p = jload(os.path.join(d, n))
        if n.endswith(".json") and isinstance(p, dict) and time.time() - float(p.get("at") or 0) > 3600:
            try: os.remove(os.path.join(d, n))
            except OSError: pass


def process_only():
    """Process-only mode (--process-only / PROCESS_ONLY=1): claim the next match (competitions on now first, each
    in match_order) and track it, until stopped.  Its own WORKER_ID (default <PROCESSOR_TAG>-<host>-<pid>) and GPU
    (GPU_DEVICE wins over the app's gpu_device); writes only matches/ fuel/ shots/ analytics/, the kept video,
    events/<ev>/proc_status/<key>.json (its match states; the main worker merges them) and its heartbeat
    DATA/processors/<id>.json.  PROC_FAIL_TRIP failed matches in a row -> pauses PROC_FAIL_PAUSE s (heartbeat
    "unhealthy": the main worker tracks meanwhile).  SIGTERM: the match in hand is given back."""
    global PROCESS_ONLY, WORKER_ID
    PROCESS_ONLY = True
    WORKER_ID = os.environ.get("WORKER_ID") or \
        f"{os.environ.get('PROCESSOR_TAG') or 'proc'}-{socket.gethostname()}-{os.getpid()}"

    def _term(*a):
        raise SystemExit(0)
    signal.signal(signal.SIGTERM, _term)
    gpu = _ENV0["GPU_DEVICE"]
    runlog.start(DATA, "processor-" + WORKER_ID)
    log(f"processor {WORKER_ID}: tracking only ({'CPU' if os.environ.get('FORCE_CPU') == '1' else f'GPU_DEVICE={gpu or 0}'}"
        f"); TBA sync, site, discovery, cuts, reconcile and proxies stay with the main worker")
    fails, pause_until, waiting, tidy = 0, 0.0, None, True
    try:
        while True:
            key, events = load_config()
            if gpu is not None:
                os.environ["GPU_DEVICE"] = gpu         # this instance's card, whatever Admin's gpu_device says
            if tidy:
                _tidy_claims(events); tidy = False
            off = machine_paused()
            why = (paused_why() if PAUSED[0] else
                   "paused on the Machines page" if off else
                   "no events followed" if not events else
                   no_model() or (
                   f"{fails} failed matches in a row: paused until {time.strftime('%H:%M', time.localtime(pause_until))}"
                   if time.time() < pause_until else None))
            if why:
                if why != waiting: log("waiting:", why)
                waiting = why
                proc_beat(state="unhealthy" if time.time() < pause_until else "waiting", note=why,
                          paused=bool(PAUSED[0] or off))    # (paused: the main worker doesn't count on this card)
                if os.environ.get("ONCE") == "1": return
                _sleep(30, events, why=f"waiting: {why}"); continue
            if waiting:
                log("processing matches of", ", ".join(events)); waiting = None
            proc_beat(state="idle")
            tba, job, ev = SharedTBA(key), None, None
            for ev in CL.asked_first(DATA, comp_order(events, tba)):
                try:
                    job = next_job(ev, tba)
                except Exception:
                    traceback.print_exc(); job = None
                if job: break
            if job is None:
                if os.environ.get("ONCE") == "1": return
                _sleep(PROC_POLL, events, matches=False, why=f"waiting for a match to track (next look in {int(PROC_POLL)} s)"); continue
            m, cfg, live = job
            k, t0, status = m["key"], time.time(), {}
            try:
                status = load_status(ev)
                lf0 = (status.get(k) or {}).get("live_failed", 0)
                meta_cache = jload(os.path.join(DATA, "cache", "ytmeta.json"), {}) or {}   # read only
                with _Beat(ev, k, _what(m, live)):
                    ok = process_match(ev, m, cfg, status, meta_cache, live=live)
            except (SystemExit, KeyboardInterrupt):
                st = status.get(k) or {}                # stopped mid-match: not this match's fault
                st.update(state="pending", at=time.time(), attempts=max(0, st.get("attempts", 1) - 1))
                st.pop("note", None)
                if status: save_status(ev, status, k)
                log(f"{k}: stopped mid-match, given back")
                raise
            finally:
                release(ev, k)
            st = status.get(k) or {}
            if ok:
                fails = 0
                log(f"{k}: tracked by {WORKER_ID} in {time.time() - t0:.0f}s")
            elif st.get("state") in ("error", "failed") or st.get("live_failed", 0) > lf0 or \
                    float(st.get("gpu_oom") or 0) >= t0:     # (a clip that failed / the GPU is full)
                fails += 1
                if fails >= PROC_TRIP:
                    pause_until = time.time() + PROC_TRIP_S
                    log(f"{fails} failed matches in a row ({str(st.get('error'))[-160:]}): pausing {PROC_TRIP_S:.0f}s")
            if os.environ.get("ONCE") == "1": return
    finally:
        try:
            os.remove(_proc_file())
        except OSError:
            pass


# ------------------------------------------------------------------ config (platform agent)
WORKER_CONF = os.path.join(DATA, "config", "worker.json")   # written by the api service on every settings change
_ENV0 = {k: os.environ.get(k) for k in ("TBA_KEY", "GPU_DEVICE", "FORCE_CPU", "DASH_TEAM", "DASH_GOAL")}


def engine_goal(season_goal):
    """App season goal (setup wizard / Admin: "DCMP", "Worlds", "Einstein", "Win an event", "Scouting", free text) ->
    the goals engine's goal (DCMP | Worlds | rank:N), or None when it has no equivalent (env / DCMP default then)."""
    g = str(season_goal or "").strip().lower()
    if g in ("dcmp", "district championship") or "dcmp" in g or "district champ" in g: return "DCMP"
    if g.startswith(("worlds", "einstein", "champ")) or "worlds" in g or "einstein" in g: return "Worlds"
    if g.startswith("rank:") and g[5:].isdigit() and int(g[5:]) > 0: return f"rank:{int(g[5:])}"
    return None


def _setenv(k, v):
    if v is None: os.environ.pop(k, None)
    else: os.environ[k] = v


def load_config():
    """-> (tba_key, events). App settings (DATA/config/worker.json, see server/workerconf.py) win; anything unset
    there falls back to the .env (TBA_KEY, EVENTS, POLL_SECONDS, HUBCAM, GPU_DEVICE, PAUSE_PROCESSING). Called every
    poll, so a settings change applies on the next poll without a restart. Also updates POLL / HUBCAM and the env that
    downstream code reads (TBA_KEY for event_ctx + strategy, GPU_DEVICE / FORCE_CPU for the detector)."""
    global POLL, HUBCAM
    c = jload(WORKER_CONF, {}) or {}
    o = c.get("options") or {}
    PAUSED[:] = [bool(o["paused"]), "app"] if o.get("paused") is not None else \
        [os.environ.get("PAUSE_PROCESSING") == "1", "env"]
    key = c.get("tba_key") or _ENV0["TBA_KEY"] or ""
    runlog.add_secret(key)                   # never in the Machines log
    events = c.get("events")
    if events is None:
        events = [e.strip() for e in os.environ.get("EVENTS", "").split(",") if e.strip()]
    POLL = int(o["poll_seconds"]) if o.get("poll_seconds") else int(os.environ.get("POLL_SECONDS", "120"))
    HUBCAM = bool(o["hubcam"]) if o.get("hubcam") is not None else os.environ.get("HUBCAM", "0") == "1"
    _setenv("TBA_KEY", key or None)
    _setenv("GPU_DEVICE", str(int(o["gpu_device"])) if o.get("gpu_device") is not None else _ENV0["GPU_DEVICE"])
    _setenv("FORCE_CPU", ("1" if o["cpu_only"] else None) if o.get("cpu_only") is not None else _ENV0["FORCE_CPU"])
    try:                                     # team number + season goal (app settings) -> dashboard / goals perspective
        tn = int(c["team_number"]) if c.get("team_number") else None
    except (TypeError, ValueError):
        tn = None
    _setenv("DASH_TEAM", f"frc{tn}" if tn else _ENV0["DASH_TEAM"])
    _setenv("DASH_GOAL", engine_goal(c.get("season_goal")) or _ENV0["DASH_GOAL"])   # app setting wins, env = fallback
    return key, list(events)


def _conf_mtime():
    out = []
    for p in (WORKER_CONF, MACHINES_CONF):
        try: out.append(os.path.getmtime(p))
        except OSError: out.append(None)
    return tuple(out)


def _live_sig(events):
    try:
        import liveingest
        return tuple(liveingest.records_signature(ev) for ev in events or [])
    except Exception:
        return None


def _matches_sig(events):
    """Changes when a match file appears or is rewritten (a processor finished a match)."""
    out = []
    for ev in events or []:
        try:
            with os.scandir(os.path.join(ev_dir(ev), "matches")) as it:
                out.append(tuple(sorted((e.name, e.stat().st_mtime_ns) for e in it if e.name.endswith(".json"))))
        except OSError:
            out.append(None)
    return tuple(out)


def _sleep(seconds, events=None, matches=True, why=None):
    """Sleep, but wake early when the app settings change (e.g. an event was just added), the livestream
    recorder wrote a new match record (process it now, not at the next poll) or -- matches=True, the main worker --
    a processor wrote a match file (rebuild the site now)."""
    runlog.doing(why or f"waiting: next pass in {int(seconds)} s")
    m0, l0, t_end = _conf_mtime(), _live_sig(events), time.time() + seconds
    s0 = _matches_sig(events) if matches and events else None
    while time.time() < t_end:
        time.sleep(min(5, max(0.1, t_end - time.time())))
        if _conf_mtime() != m0: return
        if events and _live_sig(events) != l0: return
        if s0 is not None and _matches_sig(events) != s0: return


_TRACK_LOGGED = [""]


_BEAT = {"reason": None, "thr": None}
_STATUS_LOCK = threading.Lock()
STATUS_BEAT_S = 30                                     # (not BEAT_S: that is the claim + processor heartbeat, above)


def status_beat(reason):
    """DATA/worker-status.json {at, paused, reason, paused_by, tracks_here}: written every pass, so the web app can say
    "processing is paused" / when the worker last checked in (GET app/v1/session -> processing).  A daemon thread re-writes
    it every STATUS_BEAT_S with the last reason, so an hour-long pass (a tracking backlog) never reads as stale.
    tracks_here false: tracking is left to the processors (delegating); null: not known yet."""
    _BEAT["reason"] = reason
    _status_write()
    if _BEAT["thr"] is None:
        def run():
            while True:
                time.sleep(STATUS_BEAT_S)
                _status_write()
        _BEAT["thr"] = threading.Thread(target=run, name="status-beat", daemon=True)
        _BEAT["thr"].start()


def paused_why():
    return "match processing paused (" + ("Admin → Settings" if PAUSED[1] == "app" else "PAUSE_PROCESSING=1") + ")"


def _status_write():
    r, d = _BEAT["reason"], _DELEGATING[0]
    try:
        with _STATUS_LOCK:                             # (main loop + beat thread)
            jsave(os.path.join(DATA, "worker-status.json"), dict(at=time.time(), paused=r == "paused", reason=r,
                                                                 paused_by=PAUSED[1] if r == "paused" else None,
                                                                 tracks_here=None if d is None else not d))
    except OSError:
        pass


def main():
    if "--recorder" in sys.argv[1:]:                  # compose service `recorder` (same image): live streams
        import liveingest
        runlog.start(DATA, "recorder")
        runlog.doing("recorder starting")
        return liveingest.Service(DATA, log=lambda *a: log("recorder:", *a)).run()
    if PROCESS_ONLY or "--process-only" in sys.argv[1:]:   # compose processor-gpu*, deploy/macos CS_PROCESSORS
        return process_only()
    runlog.start(DATA, "worker")                       # DATA/logs/worker.json: the Machines log
    try:                                               # Video setup page jobs: frame grabs, layout suggestions, calibration fits
        import threading, sources
        _run_job = sources.run_job

        def run_job(data, j, log=print):               # (run_pending looks run_job up here) -> "also doing" in the Machines log
            kind = j.get("kind")
            runlog.doing(f"auto set-up of {(j.get('params') or {}).get('source') or 'a source'} ({j.get('ev')})" if kind == "auto_setup"
                         else f"Video set-up job {kind} ({j.get('ev')})", key="job")
            try:
                return _run_job(data, j, log)
            finally:
                runlog.doing("", key="job")
        sources.run_job = run_job
        threading.Thread(target=sources.job_loop, args=(DATA,), kwargs={"log": log}, daemon=True).start()
    except Exception:
        traceback.print_exc()
    tba, waiting = None, None
    while True:
        key, events = load_config()
        reason = ("paused" if PAUSED[0] else "no_key" if not key else
                  "no_events" if not events else None)
        why = {"paused": paused_why(),
               "no_key": "no TBA key (finish setup in the web app, or set TBA_KEY)",
               "no_events": "no events followed (add one in the web app, or set EVENTS)"}.get(reason)
        status_beat(reason)
        if why:
            if os.environ.get("ONCE") == "1": sys.exit(why)
            if why != waiting: log("waiting:", why)
            waiting = why; _sleep(30, why=f"waiting: {why}"); continue
        if waiting: log("configured: following", ", ".join(events)); waiting = None
        lacks = no_model(); track = lacks is None      # without the detector: results, schedule, livestream still publish
        if lacks != _TRACK_LOGGED[0]:
            _TRACK_LOGGED[0] = lacks
            log("robot tracking on" if track else f"{lacks}: publishing TBA + livestream results; robot tracking starts when the "
                "right file is there")
        if tba is None or tba.key != key:
            tba = TBA(key, os.path.join(DATA, "tba"))
        cap = int(os.environ.get("MAX_NEW") or 0)
        more = sync_all(events, tba, cap or None, track=track) and not cap
        if more: continue                              # a match was tracked: the next one, with fresh settings
        if os.environ.get("ONCE") == "1": break
        _sleep(POLL, events)


if __name__ == "__main__":
    main()
