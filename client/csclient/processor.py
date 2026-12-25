"""Processor mode, "Help with this computer": this computer tracks matches for the server, in parallel with the
server's own worker (server API: server/routers/processing.py; the same per-match claims, so no match is tracked
twice).  Loop: claim the next match -> download its livestream clip (Range-resumable) -> run the server's pipeline
on it -> upload the 4 result files -> complete (the server publishes them and keeps the clip).  A heartbeat keeps
the claim fresh; a failed match is released (and skipped here for a while).  A finished result stays on disk
(processing/results/) until the server has it: an outage or a restart costs no tracked match, unless somebody else has
tracked it by then.

Two kinds of help (process_mode): "track" on a GPU (csclient/gpu.py: NVIDIA with CUDA on Windows / Linux, Apple
silicon with Core ML), or "clip" = Recording only, on any computer (csclient/clipper.py: record a livestream, cut every
match by TBA time, upload the clips the server is missing).  "auto" (the default) tracks when the GPU works and is fast
enough, else records.  After set-up a short benchmark (runner.py --bench: decode a sample of a real clip + run the
detector) estimates the minutes per match; real jobs refine it.  Told to track, a computer that would need more than
SLOW_MIN per match pauses and offers recording.  The link to the server is measured (csclient/procnet.py) and a slow
one gets a notice.  While it helps, the computer is kept from falling asleep (csclient/awake.py).

start_helping() ("Start helping", or `cyberscout-client --join KEY`) is the whole way in: it switches helping on with
process_autosetup, and the loop below does the rest by itself (set-up, benchmark, choice), also after a restart.

The pipeline (live/ + src/: onnxruntime, av, cv2, numpy, scipy, pupil_apriltags) can't be part of this stdlib
client, so it runs as a subprocess of a *processing Python* that has those packages:
  * config "process_python" (Settings / --process-python): e.g. a dev checkout's .venv/bin/python, or
  * <data>/processing/venv, made once by the set-up (csclient/procsetup.py: uv, the runtime for this GPU).
The code (live/, src/, runner.py = csclient/procrunner.py) and the detector model come from the server and are
cached by version (processing/pipelines/<version>/, processing/models/<sha256>.onnx), so they always match the
server's.

Who may help: a computer that joined with a machine key (csclient/machine.py: its own token, no sign-in), or a
signed-in admin."""
import gzip
import hashlib
import json
import logging
import os
import re
import shutil
import subprocess
import sys
import tarfile
import threading
import time
import uuid
from urllib.parse import quote

from . import procsetup as PS
from .awake import KeepAwake
from .clipper import ClipJob, StreamLost
from .gpu import detect as gpu_detect, pipeline_env as gpu_env
from .machine import MODES, CheckIn, WorkServer, default_processor_id
from .net import HTTPError, NetError, detail_text
from .procnet import CLIP_BYTES, NetMeter
from .util import ensure_dir, read_json, safe_relpath, target_path, write_json

log = logging.getLogger("cyberscout.processor")

API = "/app/v1/processing"
PROTO = "@@CS "
KINDS = ("fuel", "shots", "analytics", "matches")
IMPORTS = PS.TRACK_IMPORTS                       # the processing Python needs these to track
CLIP_IMPORTS = ("av", "cv2", "numpy", "yt_dlp")  # ... and these to record (+ an ffmpeg)
VER_RE = re.compile(r"^p-[0-9a-f]{12}$")
SHA_RE = re.compile(r"^[0-9a-f]{64}$")
EVENT_RE = re.compile(r"^[0-9]{4}[a-z0-9]{1,16}$")
MATCH_RE = re.compile(r"^([0-9]{4}[a-z0-9]{1,16})_(qm|ef|qf|sf|f)[0-9]{1,3}(m[0-9]{1,2})?$")
URL_RE = re.compile(r"^/app/v1/processing/[A-Za-z0-9_./?=&%-]{1,300}$")
MAX_CODE = 200 * 1024 * 1024
JOB_TIMEOUT_S = 45 * 60          # one match normally takes 2-5 min
STOP_S = 3                       # the program is closing: a server that doesn't answer gets this long
IDLE_S = 45                      # nothing to do: ask again after this long
SKIP_S = 30 * 60                 # a match that failed here is not taken again for this long
KEEP_S = 7 * 86400               # a finished result the server never took is deleted after this long
MIN_BEAT = 5.0                   # heartbeat interval floor (s)
LATER = (401, 403, 408, 423, 429, 500, 502, 503, 504, 507)    # an answer that says nothing about the match: ask again
AWAKE_S = 2 * 3600               # still kept awake for this long after its last match (the next one is coming)
WORKING = ("installing", "updating", "checking", "benchmarking", "downloading", "processing", "uploading", "clip")
SETUP_RETRY_S = 300              # set-up failed (no network, a full disk): again after 5, 10, 20, ... min, at most hourly
SLOW_MIN = 25.0                  # minutes per match: slower than this, recording helps the event more
SERVER_MIN = 3.5                 # what the server's own worker takes per match (RTX 3060 Ti), for the comparison
# what a GPU we have measured takes per match (client/README.md, "How fast"), shown before this computer is measured
TYPICAL = ((re.compile(r"^Apple M1(?! (Pro|Max|Ultra))\b"), 5.2, "An Apple M1 (Core ML)"),)
BENCH_V = 1                      # bump to re-run every client's benchmark
# minutes per match from the benchmark: a livestream clip is ~190 s at 60 fps; the detector runs at 30 Hz over all of
# it (process.detect_video), and the rest of the pipeline (decode, fuel tracker on every frame, OCR, shots, intakes,
# identity) is CPU work that scales with the decode time.  Fitted to a real job: Apple M1, Core ML, 2026wagg qm10:
# detector 27.3 fps + decode 622 fps -> 312.5 s estimated, 312.7 s measured (README: Benchmark).
CLIP_S, CLIP_FPS, DET_HZ = 190.0, 60.0, 30.0
POST_K, EST_C = 5.0, 12.0
DEFAULT_DECODE_FPS = 220.0       # no sample clip on the server: a typical 1080p H.264 software decode


class Stopped(Exception):
    pass


class NeedsSetup(Exception):
    pass


class NotReady(Exception):
    """The server can't give out work yet (nothing this computer can do about it)."""


class CantStart(Exception):
    """Why "Start helping" can't start, one plain sentence."""


class Lost(Exception):
    """The claim on the match is gone (stale / taken over): stop working on it."""


def _short(key):
    return (key or "").split("_", 1)[-1]


def match_label(key):
    """2026wagg_qm12 -> Q12, _sf3m1 -> SF3-1, _f1m2 -> F2: the short names the app uses."""
    m = re.match(r"^(qm|ef|qf|sf|f)(\d+)(?:m(\d+))?$", _short(key))
    if not m:
        return _short(key)
    lv, n, k = m.groups()
    return "Q" + n if lv == "qm" else f"F{k or n}" if lv == "f" else f"{lv.upper()}{n}-{k or 1}"


def _cap(t):
    return t[:1].upper() + t[1:] if t else ""


venv_python = PS.venv_python
find_uv = PS.find_uv


def child_env(extra=None):
    """Environment for the processing Python: ours minus what a frozen (PyInstaller) client changed or Python
    settings that would make another interpreter load the wrong modules."""
    env = dict(os.environ)
    for k in list(env):
        if k.startswith(("_MEI", "_PYI")) or k in ("PYTHONPATH", "PYTHONHOME", "PYTHONSTARTUP", "PYTHONNOUSERSITE"):
            env.pop(k, None)
    if getattr(sys, "frozen", False):
        for k in ("LD_LIBRARY_PATH", "DYLD_LIBRARY_PATH", "DYLD_FALLBACK_LIBRARY_PATH"):
            orig = env.pop(k + "_ORIG", None)
            if orig is not None:
                env[k] = orig
            else:
                env.pop(k, None)
    env["PYTHONUNBUFFERED"] = "1"
    env["CS_RUNNER_PARENT_PIPE"] = "1"          # runner.py: our stdin pipe closing = the client is gone, stop
    env.update(extra or {})
    return env


def pipeline_env(gpu=None):
    """Detector settings for the pipeline child (csclient/gpu.py): Core ML on Apple silicon, the CUDA device."""
    return gpu_env(gpu)


def estimate_min(b):
    """Benchmark result -> minutes per match (None without a detector measurement)."""
    det = (b or {}).get("det_fps")
    if not det:
        return None
    dec = ((b.get("decode") or {}).get("fps")) or DEFAULT_DECODE_FPS
    secs = CLIP_S * DET_HZ / det + POST_K * CLIP_S * CLIP_FPS / dec + EST_C
    return round(secs / 60, 1)


def extract_code(tar_path, dst, tmp_root):
    """Unpack the pipeline tarball safely (regular files only, no absolute / '..' / link members) into dst
    (atomically: a temp dir renamed into place)."""
    roots = ("live", "src", "runner.py", "requirements.txt", "PIPELINE.json")
    tmp = os.path.join(tmp_root, f".x-{uuid.uuid4().hex[:8]}")
    os.makedirs(tmp)
    total = 0
    try:
        with tarfile.open(tar_path, "r:gz") as t:
            for ti in t:
                if ti.isdir():
                    continue
                rel = safe_relpath(ti.name, roots=roots)
                if not ti.isfile() or rel is None:
                    raise ValueError(f"unsafe entry in the pipeline archive: {ti.name!r}")
                total += ti.size
                if total > MAX_CODE:
                    raise ValueError("pipeline archive too large")
                p = target_path(tmp, rel)
                os.makedirs(os.path.dirname(p), exist_ok=True)
                src = t.extractfile(ti)
                with open(p, "wb") as f:
                    shutil.copyfileobj(src, f, 1 << 20)
        for need in ("runner.py", "live/worker.py"):
            if not os.path.isfile(os.path.join(tmp, need)):
                raise ValueError(f"the pipeline archive has no {need}")
        if os.path.isdir(dst):
            shutil.rmtree(dst, ignore_errors=True)
        os.replace(tmp, dst)
    except BaseException:
        shutil.rmtree(tmp, ignore_errors=True)
        raise


class Processor:
    def __init__(self, app):
        self.app = app
        self.cfg, self.machine = app.config, app.machine
        self.server = WorkServer(app.server, app.machine, app.config, app.session)
        self.root = ensure_dir(os.path.join(app.data_dir, "processing"))
        self.parts = ensure_dir(os.path.join(self.root, "parts"))
        self.logs = ensure_dir(os.path.join(self.root, "logs"))
        if not self.cfg.get("process_id"):
            self.cfg.update(process_id=default_processor_id())
        self.lock = threading.RLock()
        self.wake = threading.Event()
        self.stop_ev = threading.Event()
        self.thread = None
        self.child = None
        self.skip = {}                          # match key -> time until which it isn't taken again
        self._py_ok = {}                        # (python, mtime, version, mode) -> error text | None
        self.pipe = None
        self.st = {"state": "off", "message": None, "ev": None, "key": None, "pct": None, "stage": None,
                   "done": 0, "failed": 0, "last": None, "since": None, "counts": None, "large": None, "paused": False}
        self.data = {"down": 0, "up": 0, "clips": 0}   # bytes this session (data cost on a metered link)
        self.job_mode = None                    # mode() when the job in progress was claimed
        self.awake = KeepAwake()
        self.busy_at = 0.0                      # last time it did something (kept awake for AWAKE_S after that)
        self.checkin = CheckIn(self)
        self.setup_fails, self.setup_retry_at = 0, 0.0
        self.setup_lock = threading.Lock()
        self.setup_st = None                    # one-time setup progress {state, message, log[]}
        self.gpu_info = None                    # csclient/gpu.py detect(), once per run (POST .../gpu: again)
        self.gpu_lock = threading.Lock()
        self.bench_p = os.path.join(self.root, "bench.json")
        self.bench = read_json(self.bench_p, None)
        self.bench_st = None                    # {state, message, pct} while / after a benchmark runs
        self.bench_lock = threading.Lock()
        self.perf_p = os.path.join(self.root, "perf.json")
        perf = read_json(self.perf_p, []) or []
        self.perf = [x for x in perf if isinstance(x, dict)][-20:] if isinstance(perf, list) else []
        self.net = NetMeter()
        self.clip_job = None                    # csclient/clipper.py ClipJob while it records
        self.clip_last = None
        self.installer = None                   # procsetup.Installer while Set up runs
        self.setup_cmd = None                   # tests: runs uv's commands instead
        # jobs in flight (never two of the same match); persisted, so after a crash / restart the claims this client
        # still holds on the server are released before it asks for work again (instead of going stale)
        self.inflight_p = os.path.join(self.root, "inflight.json")
        self.inflight = {}
        # results the server doesn't have yet: key -> result.json {ev, server, at, seconds, process_s, ...}
        self.results = ensure_dir(os.path.join(self.root, "results"))
        self.finished = {}
        for k in sorted(os.listdir(self.results)):
            r = read_json(os.path.join(self.results, k, "result.json"), None) if MATCH_RE.match(k) else None
            if isinstance(r, dict) and time.time() - r.get("at", 0) < KEEP_S:
                self.finished[k] = r
            else:
                shutil.rmtree(os.path.join(self.results, k), ignore_errors=True)
        lo = read_json(self.inflight_p, {}) or {}
        self.leftovers = {k: v for k, v in lo.items() if isinstance(v, dict) and MATCH_RE.match(k)
                          and EVENT_RE.match(str(v.get("ev") or ""))} if isinstance(lo, dict) else {}
        for d in ("work",):                     # leftovers of a crash: the claims go stale on the server
            shutil.rmtree(os.path.join(self.root, d), ignore_errors=True)

    # ------------------------------------------------------------------------------------------------ control
    @property
    def pid(self):
        return self.cfg["process_id"]

    @property
    def enabled(self):
        return bool(self.cfg.get("process"))

    @property
    def joined(self):
        """This computer has its own machine token for the server in Settings."""
        return self.machine.token(self.cfg["server"]) is not None

    def identity(self):
        """Who this computer works as: "machine" (its own token), "admin" (who is signed in), or None: may not help."""
        if not self.cfg["server"]:
            return None
        if self.server.token():
            return "machine"
        return "admin" if (self.app.session.user or {}).get("role") == "admin" else None

    def mode_setting(self):
        m = self.cfg.get("process_mode")
        return m if m in MODES else "auto"

    def cant_track(self):
        """Why this computer records instead of tracking when it picks by itself, or None."""
        g, b = self.gpu_info, self.bench
        if g and not g.get("ok"):
            return g.get("why") or "no usable GPU"
        if g and b and b.get("v") == BENCH_V and b.get("runtime") == g.get("runtime") and not b.get("ok") and b.get("why"):
            return b["why"]
        if self.slow() and not self.cfg.get("process_allow_slow"):
            return f"it needs about {self.per_match_min()[0]:.0f} min per match, too slow to track"
        return None

    def mode(self):
        m = self.mode_setting()
        return m if m != "auto" else "clip" if self.cant_track() else "track"

    def start(self):
        threading.Thread(target=self.gpu, name="gpu-check", daemon=True).start()
        self.thread = threading.Thread(target=self.run, name="processor", daemon=True)
        self.thread.start()
        self.checkin.start()

    def stop(self):
        self.stop_ev.set()
        self.wake.set()
        self.checkin.kick()
        self._kill_child()
        cj = self.clip_job
        if cj is not None:                      # recording: stop the recorder now (the next start resumes it)
            cj.stop_ev.set()
            cj._kill()

    def join(self, timeout=12):
        """After stop(): wait for the loop, so the match in progress is given back before the program ends (not held
        until the next start, or until the server gives up on it)."""
        if self.thread is not None and self.thread is not threading.current_thread():
            self.thread.join(timeout)
        self.awake.set(False)

    def set_enabled(self, on):
        self.cfg.update(process=bool(on))
        if not on:
            self._kill_child()                  # the job notices, releases its claim
        log.info("help with this computer: %s", "on" if on else "off")
        self.checkin.said_off = False
        self.checkin.kick()
        self.wake.set()

    def set_mode(self, m):
        was = self.mode()
        if m == self.mode_setting():
            return
        self.cfg.update(process_mode=m)
        if self.mode() != was:
            self._kill_child()                  # a tracking job in progress is given back
        log.info("help with this computer: mode %s", m)
        self.checkin.kick()
        self.wake.set()

    def start_offer(self):
        """What "Start helping" would do here, before anyone presses it: {ok, why, mode, download, disk, free,
        per_match_bytes, reason (why it records)}."""
        g = self.gpu_info
        out = {"ok": False, "why": self.cant_start(), "mode": self.mode(), "reason": None, "download": None, "disk": None,
               "free": None, "per_match_bytes": self.net.clip_bytes or CLIP_BYTES}
        if g is None:
            out["why"] = out["why"] or "still checking this computer"
            return out
        if out["mode"] == "clip" and self.mode_setting() == "auto":
            out["reason"] = self.cant_track()
        if self.cfg.get("process_python"):
            out.update(ok=not out["why"], download=0, disk=0)
            return out
        try:
            pl = self.plan()
        except OSError as e:
            out["why"] = out["why"] or f"can't use the data folder: {e}"
            return out
        out.update(download=pl["download"], disk=pl["disk"], free=pl["free"])
        out["why"] = out["why"] or (None if pl["ok"] else pl["why"])
        out["ok"] = not out["why"]
        return out

    def cant_start(self):
        """Why this computer may not help at all, or None."""
        if not self.cfg["server"]:
            return "Set your team's server first: open Cyber-Scout on this computer, then Connect."
        if self.joined and self.machine.refused and self.identity() != "admin":
            return _cap(self.machine.refused) + "."
        if self.identity():
            return None
        u = self.app.session.user
        return ((f"Signed in as {u.get('display_name') or 'a user'} ({u.get('role') or 'no role'}), but only an admin can "
                 "lend a computer. " if u else "Nobody is signed in on this computer. ")
                + "Sign in as an admin, or ask an admin for this computer's install line (Machines page, Add a machine).")

    def start_helping(self, mode="auto"):
        """The one "Start helping" action: check, then switch on; the loop installs, measures, picks Tracking or
        Recording only, and starts."""
        self.gpu()
        was = self.mode_setting()
        self.cfg.update(process_mode=mode)
        o = self.start_offer()
        if not o["ok"]:
            self.cfg.update(process_mode=was)
            raise CantStart(o["why"])
        self.cfg.update(process_autosetup=True)
        self.setup_fails, self.setup_retry_at = 0, 0.0
        self.skip = {}
        self.set_enabled(True)

    def leave(self):
        """Give up this computer's machine token (an admin removes it on the Machines page too)."""
        self.set_enabled(False)
        self.machine.forget()
        self.checkin.answer = None

    def allow_slow(self):
        self.cfg.update(process_allow_slow=True)
        self.wake.set()

    def kick(self):
        self.wake.set()

    def allow_large(self):
        """"Download it anyway": stop asking, also after a restart (the limit can be set again under Details)."""
        self.cfg.update(process_warn_mb=0)
        self._set(large=None)
        self.wake.set()

    def warn_mb(self):
        return int(self.cfg.get("process_warn_mb") or 0)

    def _count(self, k, n):
        with self.lock:
            self.data[k] += n

    def _save_inflight(self):
        try:
            write_json(self.inflight_p, {**self.leftovers, **self.inflight}, mode=0o600)
        except OSError:
            pass

    def _settle(self):
        """What this computer still owes the server, before it takes on anything new: finished results, then matches to
        give back (the last run ended in the middle of one, or the server couldn't be asked at the time)."""
        for k, r in list(self.finished.items()):
            if r.get("server") in self.app.server.addresses():
                self._deliver(k)
        for k, v in list(self.leftovers.items()):
            if not self._release(v["ev"], k, bool(v.get("failed")), v.get("reason") or "the processor restarted"):
                return

    def _set(self, **kv):
        with self.lock:
            was = self.st["state"], self.st["key"]
            self.st.update(kv)
            now = self.st["state"], self.st["key"]
        if now != was:
            self.checkin.kick()                 # the Machines page follows
        self._stay_awake()

    def _stay_awake(self):
        """Asleep it can't help: awake while it works, and for a while after (the next match is on its way)."""
        st, now = self.st["state"], time.time()
        if st in WORKING:
            self.busy_at = now
        self.awake.set(not self.stop_ev.is_set() and self.enabled and
                       (st in WORKING or st in ("idle", "waiting", "error") and now - self.busy_at < AWAKE_S))

    def _wait(self, s):
        t0 = time.time()
        self.wake.wait(s)
        self.wake.clear()
        if self.stop_ev.is_set():
            raise Stopped()
        if self.busy_at and time.time() - t0 > s + 120:       # it slept and someone woke it: on duty again
            self.busy_at = time.time()

    def _halt(self):
        """Raises when the job in progress must stop: the program ends, helping was switched off, or this computer now
        does the other kind of work.  None of these is a failed match."""
        if self.stop_ev.is_set():
            raise Stopped()
        if not self.enabled or self.mode() != self.job_mode:
            raise _Off()

    def _kill_child(self):
        c = self.child
        if c is not None and c.poll() is None:
            try:
                c.kill()
            except OSError:
                pass

    def python(self):
        p = self.cfg.get("process_python")
        if p:
            return p
        v = venv_python(os.path.join(self.root, "venv"))
        return v if os.path.isfile(v) else None

    def gpu(self, again=False):
        with self.gpu_lock:
            if self.gpu_info is None or again:
                self.gpu_info = gpu_detect()
                g = self.gpu_info
                log.info("GPU check: %s (%s)", g.get("name"), "usable: " + g["kind"] if g.get("ok") else g.get("why"))
            return self.gpu_info

    # ------------------------------------------------------------------------------------------------ speed
    def measured_min(self):
        """Median minutes of the pipeline per match over the last 3 real jobs here (None before the first)."""
        xs = sorted(x["process_s"] for x in self.perf[-3:] if x.get("process_s") is not None)
        return round(xs[len(xs) // 2] / 60, 1) if xs else None

    def per_match_min(self):
        """(minutes per match, "measured" | "benchmark") for the GPU this computer has now (none: (None, None))."""
        g = self.gpu_info
        if g is not None and not g.get("ok"):
            return None, None
        m = self.measured_min()
        if m is not None:
            return m, "measured"
        b = self.bench
        if b and b.get("est_min") is not None and b.get("v") == BENCH_V and \
                (g is None or b.get("runtime") == g.get("runtime")):
            return b["est_min"], "benchmark"
        return None, None

    def slow(self):
        m, _ = self.per_match_min()
        return m is not None and m > SLOW_MIN

    def _slow_text(self):
        m, how = self.per_match_min()
        return (f"This computer needs about {m:.0f} min per match ({'measured' if how == 'measured' else 'benchmark estimate'}"
                f"; the server needs about {SERVER_MIN:g}): tracking here would slow the event down. Recording only helps "
                "more, or track anyway.")

    def notices(self, s):
        out = []
        if self.mode() == "track":
            g = self.gpu_info
            if g and not g.get("ok"):
                out.append({"kind": "no_gpu", "level": "bad", "text": _cap(g.get("why"))})
            b = self.bench
            if g and g.get("ok") and b and b.get("v") == BENCH_V and not b.get("ok") and b.get("why") \
                    and b.get("runtime") == g.get("runtime"):
                out.append({"kind": "gpu_failed", "level": "bad", "text": b["why"]})
            if self.slow():
                out.append({"kind": "slow_gpu", "level": "warn", "text": self._slow_text()})
        n = s.get("net") or {}
        if n.get("notice"):
            out.append({"kind": "slow_net" if n.get("slow") else "metered", "level": "warn" if n.get("slow")
                        else "info", "text": n["notice"]})
        return out

    def status(self, brief=False):
        """brief: without what only this computer's own page shows (the check-in, twice a minute)."""
        with self.lock:
            s = dict(self.st)
            s["setup"] = dict(self.setup_st, log=list(self.setup_st.get("log") or [])[-12:],
                              progress=self.setup_progress()) if self.setup_st else None
            s["data"] = dict(self.data)
        mode = self.mode()
        if s["state"] == "installing":                      # the one progress line: what set-up is doing now
            su = s["setup"] or {}
            s["message"], s["pct"] = su.get("message"), (su.get("progress") or {}).get("pct")
        elif s["state"] == "benchmarking" and (self.bench_st or {}).get("state") == "running":
            s["message"], s["pct"] = self.bench_st.get("message"), self.bench_st.get("pct")
        m, how = self.per_match_min()
        b = dict(self.bench or {}) if self.bench else None
        g = self.gpu_info or {}
        typ = next(((mins, what) for rx, mins, what in TYPICAL if g.get("ok") and rx.match(g.get("name") or "")), None)
        s.update(enabled=self.enabled, processor=self.pid, mode=mode, mode_setting=self.mode_setting(), kept=len(self.finished),
                 match=_short(s.get("key")) or None, label=match_label(s["key"]) if s.get("key") else None, gpu=self.gpu_info)
        s["speed"] = {"per_match_min": m, "from": how, "measured_min": self.measured_min(), "slow": self.slow(),
                      "typical_min": typ[0] if typ else None, "typical_of": typ[1] if typ else None,
                      "slow_min": SLOW_MIN, "server_min": SERVER_MIN, "bench": b, "running": self.bench_st,
                      "jobs": [{k: x.get(k) for k in ("key", "process_s", "download_s", "total_s", "at")}
                               for x in self.perf[-5:]]}
        cj = self.clip_job
        s["line"] = self.line(s, cj)
        if brief:
            return s
        s.update(python=self.python(), warn_mb=self.warn_mb(), allow_slow=bool(self.cfg.get("process_allow_slow")),
                 python_setting=self.cfg.get("process_python"), events=self.cfg.get("process_events"),
                 pipeline=(self.pipe or {}).get("version"), awake=self.awake.on, identity=self.identity())
        u = self.app.session.user if self.cfg["server"] else None
        s["user"] = {"display_name": u.get("display_name"), "role": u.get("role")} if u else None
        ans = self.checkin.answer or {}
        mi = self.machine.info(self.cfg["server"])
        # this computer on the server's Machines page (None: the server doesn't know it (yet))
        s["machine"] = {"id": ans.get("id") or (mi or {}).get("id"), "name": ans.get("name") or (mi or {}).get("name"),
                        "joined": bool(mi), "refused": self.machine.refused, "paused": bool(ans.get("paused")),
                        "server_paused": bool(ans.get("server_paused")), "why": ans.get("why"),
                        "at": self.checkin.at} if mi or ans else None
        s["net"] = self.net.view(mode, self.warn_mb(), (cj.rec or {}).get("behind_s") if cj else None)
        s["notices"] = self.notices(s)
        s["clip"] = cj.status() if cj else self.clip_last
        try:
            s["plan"] = self.plan() if self.gpu_info else None
        except OSError:
            s["plan"] = None
        s["start"] = self.start_offer()
        return s

    @staticmethod
    def line(s, clip=None):
        """The one status line, in the app's words: "Tracking Q12, 40%. Done 3"."""
        n = s.get("kept") if s.get("state") in ("waiting", "error") else 0
        done = "".join((f". {n} finished match{'es' if n > 1 else ''} waiting to be sent" if n else "",
                        f". Done {s['done']}" if s.get("done") else "", f". Failed {s['failed']}" if s.get("failed") else ""))
        st, pct, msg = s.get("state"), s.get("pct"), (s.get("message") or "").rstrip(".")
        at = f", {pct}%" if pct is not None else ""
        if not s.get("enabled") and st in (None, "off"):
            return "Off"
        if st == "clip" and clip is not None:
            return clip.line()
        if s.get("key") and st in ("downloading", "processing", "uploading"):
            m = match_label(s["key"])
            return {"downloading": f"Getting the video of {m}", "processing": f"Tracking {m}{at}",
                    "uploading": f"Sending the result of {m}"}[st] + done
        if st == "idle":
            return (_cap(msg) if s.get("paused") else f"Ready: {msg}" if msg else "Ready") + done
        if st == "confirm" and s.get("large"):
            lg = s["large"]
            return f"Waits for you: the next clip ({match_label(lg.get('key'))}) is {lg.get('mb')} MB, over your " \
                   f"{lg.get('warn_mb')} MB limit" + done
        if st == "no_gpu":
            return "This computer can't track: no usable GPU. It can record instead"
        if st == "slow":
            return "Too slow to track here. It can record instead"
        lead = {"installing": "Setting itself up (one time)", "benchmarking": "Measuring how fast this computer is",
                "needs_setup": "Needs its one-time set-up", "checking": "Checking this computer",
                "updating": "Updating", "error": "Problem", "waiting": ""}.get(st, _cap(st or ""))
        return (f"{lead}: {msg}" if lead and msg else lead or _cap(msg) or "Waiting") \
            + (at if st in ("installing", "benchmarking") else "") + done

    # ------------------------------------------------------------------------------------------------ loop
    def run(self):
        backoff = 0
        while not self.stop_ev.is_set():
            try:
                if not self.enabled:
                    self._set(state="off", message=None, key=None, ev=None, pct=None, stage=None)
                    if self.app.engine.online and self.identity():
                        try:
                            self._settle()
                        except (NetError, HTTPError) as e:
                            log.info("not settled yet: %s", e)
                        self._set(state="off")
                    self._wait(30 if self.finished or self.leftovers else 3600)
                    continue
                if not self.identity():
                    u = self.app.session.user if self.cfg["server"] else None
                    lu = self.app.session.local_user
                    self._set(state="waiting", key=None, ev=None, pct=None, stage=None, message=(
                        "only an admin can lend a computer (signed in as " f"{u.get('role') or 'no role'})" if u else
                        "the server signed this computer out: sign in again" if lu else
                        "sign in as an admin to help with this computer"))
                    self._wait(60 if u else 20)
                    continue
                if not self.app.engine.online:
                    self._set(state="waiting", message="offline: waiting for the server")
                    self._wait(15)
                    continue
                self.busy_at = self.busy_at or time.time()
                self._settle()
                self.gpu()
                mode = self.mode()
                if mode == "track":
                    g = self.gpu()
                    if not g.get("ok"):
                        self._set(state="no_gpu", message=g.get("why"), key=None, pct=None, stage=None)
                        sig = (self.mode(), self.enabled, self.gpu_info is g)
                        while (self.mode(), self.enabled, self.gpu_info is g) == sig:
                            self._wait(3600)
                        continue
                if self.st["state"] not in ("idle", "needs_setup"):    # (the line stays while it looks again)
                    self._set(state="checking", message=None)
                pipe = self.ensure_pipeline(model=mode == "track")
                py = self.check_python(pipe, mode)
                if self.net.due(up=mode == "clip"):
                    self._probe()
                if mode == "clip":
                    self.run_clip(pipe, py)
                    backoff = 0
                    continue
                if self._bench_needed(py):
                    self._set(state="benchmarking", message="once", key=None, pct=None)
                    self.benchmark(pipe, py)
                    if self.mode() != mode:                   # picks by itself: too slow, or the GPU didn't work
                        log.info("recording instead of tracking: %s", self.cant_track())
                        continue
                b = self.bench
                if b and b.get("v") == BENCH_V and not b.get("ok"):
                    self._set(state="no_gpu", message=b.get("why"))
                    sig = (self.mode(), self.enabled, self.bench is b)
                    while (self.mode(), self.enabled, self.bench is b) == sig:
                        self._wait(3600)
                    continue
                if self.slow() and not self.cfg.get("process_allow_slow"):
                    self._set(state="slow", message=self._slow_text(), key=None, pct=None, stage=None)
                    sig = self._slow_sig()
                    while self._slow_sig() == sig:
                        self._wait(3600)
                    continue
                job, why, counts, paused = self.claim(pipe)
                if job is None:
                    self._set(state="idle", message=why, key=None, ev=None, pct=None, stage=None, counts=counts,
                              paused=paused)
                    backoff = 0
                    self._wait(IDLE_S)
                    continue
                if self._too_large(job):                      # paused until the user allows it, changes the
                    sig = self._large_sig()                   # warning or turns processing off
                    while self._large_sig() == sig:
                        self._wait(3600)
                    continue
                self.run_job(job, pipe, py)
                backoff = 0
            except Stopped:
                break
            except NeedsSetup as e:
                try:
                    if self._set_up_by_itself(e):
                        continue
                except Stopped:
                    break
                self._safe_wait(120)
            except NotReady as e:
                self._set(state="error", message=str(e), key=None, pct=None, stage=None)
                self._safe_wait(120)
            except HTTPError as e:
                msg = str(e)
                if e.status == 401:
                    if self.joined:
                        msg = self.machine.refused or msg
                    else:
                        self._session_check()                 # (the page keeps this computer's copy open)
                        msg = "the server signed this computer out: sign in again"
                elif e.status == 403:
                    msg = f"the server refused: {msg}"
                elif e.status == 503:
                    msg = f"the server can't hand out processing jobs: {msg}"
                elif e.status == 409 and "pipeline changed" in msg:
                    self.pipe = None
                    continue                                  # fetch the new pipeline right away
                self._set(state="error", message=msg, key=None, pct=None, stage=None)
                backoff = min(backoff + 1, 6)
                self._safe_wait(15 * 2 ** (backoff - 1))
            except NetError as e:
                self._set(state="waiting", message=f"can't reach the server ({e})", key=None, pct=None, stage=None)
                backoff = min(backoff + 1, 6)
                self._safe_wait(5 * 2 ** (backoff - 1))
            except Exception as e:
                log.exception("processor")
                self._set(state="error", key=None, pct=None, stage=None, message=(
                    str(e) if isinstance(e, RuntimeError) else f"{e.__class__.__name__}: {e}")[:300])
                self._safe_wait(60)

    def _session_check(self):
        try:
            self.app.server.refresh_session()
        except (NetError, HTTPError):
            pass

    def _set_up_by_itself(self, e):
        """Something is missing on this computer.  After "Start helping" / --join it installs that itself, and tries again
        later when that fails; else the page asks.  -> True: go on."""
        if not self.cfg.get("process_autosetup") or self.cfg.get("process_python"):
            self._set(state="needs_setup", message=str(e), key=None, pct=None, stage=None)
            return False
        if time.time() >= self.setup_retry_at:
            self._set(state="installing", message=None, key=None, ev=None, pct=None, stage=None)
            if self.start_setup(wait=True):
                self.setup_fails, self.setup_retry_at = 0, 0.0
                return True
            if self.stop_ev.is_set():
                raise Stopped()
            if not self.enabled:                             # "Stop helping" while it installed
                return True
            self.setup_fails += 1
            self.setup_retry_at = time.time() + min(3600, SETUP_RETRY_S * 2 ** (self.setup_fails - 1))
        why = ((self.setup_st or {}).get("message") or str(e)).rstrip(".")
        self._set(state="needs_setup", key=None, pct=None, stage=None,
                  message=f"it didn't work: {why}. It tries again by itself")
        return False

    def _slow_sig(self):
        return self.mode(), self.enabled, bool(self.cfg.get("process_allow_slow")), self.slow()

    def _probe(self):
        try:
            self.net.probe(self.server, count=self._count, up=self.mode() == "clip" or not self.net.rate("up"))
        except Exception as e:                       # a failed speed test must not stop processing
            log.warning("speed test: %s", e)

    def start_netcheck(self):
        if self.net.probing:
            return False
        threading.Thread(target=self._probe, name="speedtest", daemon=True).start()
        return True

    def _large_sig(self):
        return self.warn_mb(), self.enabled, self.mode()

    def _too_large(self, job):
        """A clip over the limit someone set under Details (a hotspot): give the match back and ask first."""
        size = int((job.get("clip") or {}).get("size") or 0)
        warn = self.warn_mb()
        if not warn or size <= warn * 1048576:
            return False
        mb = round(size / 1048576)
        self._release(job["ev"], job["key"], failed=False, reason="clip over the processor's size warning")
        msg = f"The next clip ({match_label(job['key'])}) is {mb} MB, over the {warn} MB limit set on this computer."
        log.info("processing paused: %s", msg)
        self._set(state="confirm", message=msg, large={"key": job["key"], "mb": mb, "warn_mb": warn},
                  key=None, ev=None, pct=None, stage=None)
        return True

    def _safe_wait(self, s):
        try:
            self._wait(s)
        except Stopped:
            pass

    # ------------------------------------------------------------------------------------------------ server
    def _json(self, method, path, body=None, timeout=60, headers=None):
        r = self.server.call(method, path, body, timeout=timeout, headers=headers)
        if r.status == 403 and method != "GET" and "csrf" in detail_text(r.body).lower():
            self.server.refresh_session()           # the server's CSRF token changed: fetch it, send once more
            r = self.server.call(method, path, body, timeout=timeout, headers=headers)
        d = r.json()
        if not r.ok:
            raise HTTPError(r.status, d if d is not None else r.body)
        return d

    def _download(self, url, dst, size, sha, what, progress=None, halt=None):
        """GET url -> dst, resumed with Range after a broken link (parts/ survive restarts), checked against
        size + sha256, moved into place atomically.  halt(): raises when the match it is for must stop."""
        halt = halt or (lambda: None)
        if not URL_RE.match(url or "") or ".." in url or not SHA_RE.match(sha or ""):
            raise HTTPError(502, None, f"{what}: bad download reference from the server")
        part = os.path.join(self.parts, f"{sha}.part")
        tries = 0
        while True:
            if self.stop_ev.is_set():
                raise Stopped()
            halt()
            have = os.path.getsize(part) if os.path.exists(part) else 0
            if have > size:
                os.remove(part)
                have = 0
            if have < size:
                h = {"Accept": "*/*"}
                if have:
                    h["Range"] = f"bytes={have}-"
                t_req, b_req = time.time(), have
                try:
                    r = self.server.call("GET", url, headers=h, stream=True, timeout=60)
                    try:
                        if r.status not in (200, 206):
                            data = r.read(65536)
                            r.close()
                            if r.status in (502, 503, 504):
                                raise NetError(f"server busy (HTTP {r.status})")
                            raise HTTPError(r.status, data, f"{what}: HTTP {r.status} {detail_text(data)}".strip())
                        mode = "ab"
                        if r.status == 200:
                            mode, have = "wb", 0
                        elif not (r.header("Content-Range") or "").startswith(f"bytes {have}-"):
                            r.close(broken=True)
                            _rm(part)
                            raise NetError("the server resumed at the wrong offset; restarting the download")
                        with open(part, mode) as f:
                            while True:
                                if self.stop_ev.is_set():
                                    raise Stopped()
                                halt()
                                b = r.read(256 * 1024)
                                if not b:
                                    break
                                f.write(b)
                                have += len(b)
                                self._count("down", len(b))
                                if progress:
                                    progress(have / max(1, size))
                        r.close()
                        self.net.add("down", have - b_req, time.time() - t_req, "clip")
                        if have < size:           # the link dropped mid-file: resume from here
                            raise NetError(f"connection closed after {have} of {size} bytes")
                    except BaseException:
                        r.close(broken=True)
                        raise
                except NetError as e:
                    if os.path.exists(part) and os.path.getsize(part) > b_req:
                        self.net.add("down", os.path.getsize(part) - b_req, time.time() - t_req, "clip")
                    tries += 1
                    if tries > 8:
                        raise
                    log.warning("%s: %s; resuming in %d s", what, e, min(30, 2 * tries))
                    if self.stop_ev.wait(min(30, 2 * tries)):
                        raise Stopped()
                    continue
            got = os.path.getsize(part)
            if got != size or _sha256(part) != sha:
                os.remove(part)
                tries += 1
                if tries > 3:
                    raise NetError(f"{what}: the download does not match the server's checksum")
                continue
            os.makedirs(os.path.dirname(dst), exist_ok=True)
            os.replace(part, dst)
            return dst

    def ensure_pipeline(self, model=True):
        """The server's pipeline version -> code dir + model file here (downloaded once per version; model=False:
        Recording only, which needs no detector)."""
        d = self._json("GET", API + "/pipeline")
        v = d.get("version") or ""
        if not VER_RE.match(v):
            raise HTTPError(502, None, "the server sent a bad pipeline version")
        pdir = os.path.join(self.root, "pipelines", v)
        if not os.path.isfile(os.path.join(pdir, "runner.py")):
            c = d["code"]
            self._set(state="updating", message=f"downloading the processing code ({c['size'] >> 10} KB)")
            tar = os.path.join(self.root, "pipelines", f"{v}.tar.gz")
            self._download(c["url"], tar, int(c["size"]), c["sha256"], "processing code")
            ensure_dir(os.path.dirname(pdir))
            extract_code(tar, pdir, os.path.dirname(pdir))
            os.remove(tar)
            log.info("processing code %s ready", v)
        m = d.get("model")
        if not m and model:
            raise NotReady("the server has no robot detector yet (an admin adds it: data/models/robot.onnx)")
        mp = os.path.join(self.root, "models", f"{(m or {}).get('sha256')}.onnx")
        if m and not SHA_RE.match(m.get("sha256") or ""):
            raise HTTPError(502, None, "the server sent a bad model checksum")
        if model and not os.path.isfile(mp):
            self._set(state="updating", message=f"downloading the detector model ({m['size'] >> 20} MB)")
            self._download(m["url"], mp, int(m["size"]), m["sha256"], "detector model")
            log.info("detector model %s ready", m["sha256"][:12])
        if not os.path.isfile(mp):
            mp = None
        self.pipe = {"version": v, "dir": pdir, "model": mp, "heartbeat_s": int(d.get("heartbeat_s") or 60),
                     "requirements": d.get("requirements") or [], "python": d.get("python") or "3.12",
                     "runtimes": d.get("runtimes") or {}, "clip_extras": d.get("clip_extras"),
                     "ytdlp_requirements": d.get("ytdlp_requirements")}
        if mp:
            self._prune(v, mp)
        return self.pipe

    def _prune(self, keep_v, keep_model):
        for base, keep in ((os.path.join(self.root, "pipelines"), keep_v),
                           (os.path.join(self.root, "models"), os.path.basename(keep_model))):
            try:
                names = os.listdir(base)
            except OSError:
                continue
            for n in names:
                p = os.path.join(base, n)
                if n != keep and time.time() - os.path.getmtime(p) > 3600:
                    shutil.rmtree(p, ignore_errors=True) if os.path.isdir(p) else _rm(p)

    def _setup_gpu(self):
        """The GPU verdict set-up goes by.  Told to record only: no GPU runtime needed (every runtime has the tools)."""
        g = self.gpu_info or {}
        if self.mode_setting() != "clip":
            return g
        have = PS.marker(os.path.join(self.root, "venv")) or {}
        return dict(g, runtime=have["runtime"] if have.get("runtime") in PS.SIZES else "clip")

    def plan(self):
        return PS.plan(self.root, self.pipe, self._setup_gpu())

    def _setup_hint(self):
        sz = PS.SIZES.get(self._setup_gpu().get("runtime") or "clip")
        dl = sz["download"] / PS.GB
        return (f"press Start helping, it installs the {sz['label']} (about "
                + (f"{dl:.1f} GB" if dl >= 1 else f"{sz['download'] >> 20} MB") + " to download)")

    def check_python(self, pipe, mode="track"):
        py = self.python()
        if not py:
            raise NeedsSetup(self._setup_hint())
        if not os.path.isfile(py):
            raise NeedsSetup(f"processing Python not found: {py}")
        k = (py, os.path.getmtime(py), pipe["version"], mode)
        if k not in self._py_ok:
            mods = IMPORTS if mode == "track" else CLIP_IMPORTS
            code = "import sys\n" + "".join(f"import {m}\n" for m in mods)
            if mode == "clip":                           # livestream.py runs ffmpeg by name
                code += ("try:\n import imageio_ffmpeg; imageio_ffmpeg.get_ffmpeg_exe()\nexcept Exception:\n"
                         " import shutil\n assert shutil.which('ffmpeg'), 'no ffmpeg (Set up installs imageio-ffmpeg)'\n")
            code += "print(sys.version.split()[0])"
            try:
                p = subprocess.run([py, "-c", code], capture_output=True, text=True, timeout=180, env=child_env(),
                                   cwd=self.root)
                err = None if p.returncode == 0 else (p.stderr.strip().splitlines() or ["failed"])[-1][:300]
            except (OSError, subprocess.SubprocessError) as e:
                err = f"{e.__class__.__name__}: {e}"[:300]
            self._py_ok = {kk: v for kk, v in self._py_ok.items() if kk[3] != mode}
            self._py_ok[k] = err
        if self._py_ok[k]:
            what = "track matches" if mode == "track" else "record and cut clips (Recording only)"
            raise NeedsSetup(f"{py} can't {what}: {self._py_ok[k]}; {self._setup_hint()}")
        return py

    # ------------------------------------------------------------------------------------------------ benchmark
    def _bench_needed(self, py):
        b, g = self.bench, self.gpu_info or {}
        return not b or b.get("v") != BENCH_V or b.get("python") != py or b.get("runtime") != g.get("runtime")

    def start_bench(self):
        """POST /client/v1/processing/bench: run the benchmark now (in its own thread). -> False if one runs."""
        if self.bench_lock.locked():
            return False

        def go():
            try:
                pipe = self.pipe or self.ensure_pipeline()
                self.benchmark(pipe, self.check_python(pipe, "track"))
            except Exception as e:
                log.warning("benchmark: %s", e)
                with self.lock:
                    self.bench_st = {"state": "error", "message": str(e)[:300], "at": time.time()}
        threading.Thread(target=go, name="benchmark", daemon=True).start()
        return True

    def _bench_sample(self):
        """The start of a recent clip from the server (cached by checksum), or None (synthetic frames)."""
        try:
            d = self._json("GET", API + "/sample", timeout=30)
        except (NetError, HTTPError) as e:
            log.info("benchmark sample: %s", e)
            return None
        if d.get("typical_clip_bytes"):
            self.net.clip_bytes = int(d["typical_clip_bytes"])
        c = d.get("clip")
        if not c:
            return None
        dst = os.path.join(self.root, "bench", f"sample-{c['sha256'][:16]}.mp4")
        if os.path.isfile(dst):
            return dst
        bd = ensure_dir(os.path.join(self.root, "bench"))
        for n in os.listdir(bd):
            if n.startswith("sample-"):
                _rm(os.path.join(bd, n))
        with self.lock:
            self.bench_st = dict(self.bench_st or {}, message=f"downloading a sample clip ({int(c['size']) >> 20} MB)")
        return self._download(c["url"], dst, int(c["size"]), c["sha256"], "benchmark sample")

    def benchmark(self, pipe, py):
        """runner.py --bench: decode a sample clip + time the detector -> bench.json with the minutes per match."""
        if not self.bench_lock.acquire(blocking=False):
            while self.bench_lock.locked() and not self.stop_ev.wait(1):
                pass
            return self.bench
        try:
            g = self.gpu()
            with self.lock:
                self.bench_st = {"state": "running", "message": "getting a sample clip", "pct": 0,
                                 "started": time.time()}
            sample = self._bench_sample()
            work = os.path.join(self.root, "bench", "work")
            shutil.rmtree(work, ignore_errors=True)
            ensure_dir(work)
            job = {"code": pipe["dir"], "model": pipe["model"], "sample": sample, "work": work, "env": gpu_env(g),
                   "det_frames": 40, "decode_frames": 900, "coreml_cache": os.path.join(self.root, "coreml-cache")}
            jp = os.path.join(work, "job.json")
            write_json(jp, job, mode=0o600)
            final, lines = {}, []
            with self.lock:
                self.bench_st.update(message="decoding + running the detector", pct=5)
            p = subprocess.Popen([py, "-u", os.path.join(pipe["dir"], "runner.py"), "--bench", jp], cwd=work,
                                 stdout=subprocess.PIPE, stderr=subprocess.STDOUT, stdin=subprocess.PIPE,
                                 env=child_env(), text=True, encoding="utf-8", errors="replace", bufsize=1,
                                 creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
            killer = threading.Timer(900, p.kill)
            killer.daemon = True
            killer.start()
            try:
                for line in p.stdout:
                    if line.startswith(PROTO):
                        try:
                            msg = json.loads(line[len(PROTO):])
                        except ValueError:
                            continue
                        if msg.get("done"):
                            final = msg
                        elif isinstance(msg.get("progress"), (int, float)):
                            with self.lock:
                                self.bench_st.update(pct=int(100 * msg["progress"]), message=msg.get("stage"))
                    else:
                        lines.append(line)
                code = p.wait()
            finally:
                killer.cancel()
                p.stdout.close()
                p.stdin.close()
            with open(os.path.join(self.logs, "benchmark.log"), "w", encoding="utf-8", errors="replace") as f:
                f.writelines(lines[-400:])
            r = final.get("bench")
            if code != 0 or not r:
                tail = "".join(lines[-3:]).strip()[-300:]
                raise RuntimeError(f"the benchmark failed (exit {code}): {tail or 'no result'}")
            want = {"cuda": "CUDAExecutionProvider", "coreml": "CoreMLExecutionProvider"}.get(g.get("kind"))
            ok = bool(want) and r.get("provider") == want
            why = None
            if not ok:
                cause = next((m.group(1).strip() for m in (re.search(r"CUDA failure \d+: ([^;]+)", x) for x in lines)
                              if m), None)
                if cause and "out of memory" in cause:
                    cause = "the GPU's memory is full: close other programs that use it"
                why = (f"the GPU did not work in the benchmark: onnxruntime ran on {r.get('provider') or 'the CPU'} "
                       f"instead of {want or 'a GPU'}" + (f" ({cause})" if cause else "")
                       + f"; details in {os.path.join(self.logs, 'benchmark.log')}")
            est = estimate_min(r)
            b = {"v": BENCH_V, "at": time.time(), "python": py, "runtime": g.get("runtime"), "gpu": g.get("name"),
                 "provider": r.get("provider"), "det_fps": r.get("det_fps"),
                 "decode_fps": (r.get("decode") or {}).get("fps"), "frames": r.get("frames"),
                 "warmup_s": r.get("warmup_s"), "est_min": est, "ok": ok, "why": why,
                 "seconds": final.get("seconds")}
            write_json(self.bench_p, b)
            self.bench = b
            log.info("benchmark: %s, detector %.1f fps, decode %s fps -> about %s min per match", b["provider"],
                     b["det_fps"] or 0, b["decode_fps"], est)
            with self.lock:
                self.bench_st = {"state": "done", "message": None, "pct": 100, "at": time.time()}
            self.wake.set()
            return b
        except Exception as e:
            with self.lock:
                self.bench_st = {"state": "error", "message": str(e)[:300], "at": time.time()}
            raise
        finally:
            self.bench_lock.release()

    # ------------------------------------------------------------------------------------------------ Recording only
    def run_clip(self, pipe, py):
        body = {"processor": self.pid}
        evs = self.cfg.get("process_events")
        if evs is not None:
            body["events"] = list(evs)
        d = self._json("POST", API + "/streams/claim", body)
        a = d.get("assignment")
        if not a:
            self._set(state="idle", key=None, ev=None, pct=None, stage=None, paused=bool(d.get("paused")),
                      message=d.get("why") or "no livestream to record right now")
            self._wait(IDLE_S * 2)
            return
        job = ClipJob(self, a, pipe, py)
        self.clip_job = job
        self._set(state="clip", message=None, key=None, ev=a["ev"], pct=None, stage=None)
        reason = "stopped"
        try:
            job.run()
            reason = "turned off" if not self.enabled else "switched to tracking" if self.mode() != "clip" else "stopped"
        except StreamLost as e:
            log.warning("recording: %s", e)
            reason = None
            self._set(state="idle", message=str(e))
        finally:
            self.clip_last = job.status()
            self.clip_job = None
            if reason and (not self.enabled or self.mode() != "clip"):     # a client restart keeps (resumes) it
                job.release(reason)
        if self.stop_ev.is_set():
            raise Stopped()

    def claim(self, pipe):
        now = time.time()
        self.skip = {k: t for k, t in self.skip.items() if t > now}
        body = {"processor": self.pid, "pipeline": pipe["version"], "skip": sorted(self.skip)[:500]}
        evs = self.cfg.get("process_events")
        if evs is not None:
            body["events"] = list(evs)
        d = self._json("POST", API + "/claim", body)
        return d.get("job"), d.get("why"), d.get("counts"), bool(d.get("paused"))

    # ------------------------------------------------------------------------------------------------ one job
    def run_job(self, job, pipe, py):
        ev, key = job.get("ev"), job.get("key")
        mm = MATCH_RE.match(key or "")
        if not (EVENT_RE.match(ev or "") and mm and mm.group(1) == ev):
            raise HTTPError(502, None, "the server sent a bad match key")
        if key in self.inflight:                    # never two jobs (or downloads) of the same match
            log.warning("%s: already being processed here; not starting it twice", key)
            return
        t0 = time.time()
        self.job_mode = self.mode()
        self.leftovers.pop(key, None)
        self.inflight[key] = {"ev": ev, "at": t0}
        self._save_inflight()
        self._set(state="downloading", key=key, ev=ev, pct=0, stage="downloading", message=None, since=t0,
                  large=None)
        log.info("%s: claimed; downloading the clip (%d MB)", key, (job["clip"]["size"] or 0) >> 20)
        work = os.path.join(self.root, "work", ev, key)
        shutil.rmtree(work, ignore_errors=True)
        ensure_dir(work)
        beat = _Heartbeat(self, ev, key, int(job.get("heartbeat_s") or pipe["heartbeat_s"]))
        beat.start()
        released = False
        try:
            clip = self._download(job["clip"]["url"], os.path.join(work, "clip.mp4"), int(job["clip"]["size"]),
                                  job["clip"]["sha256"], f"{key} clip",
                                  progress=lambda f: self._set(pct=int(5 * f)), halt=self._halt)
            self._count("clips", 1)
            vref = None
            if job.get("view_ref"):
                vr = job["view_ref"]
                vref = self._download(vr["url"], os.path.join(work, "view.png"), int(vr["size"]), vr["sha256"],
                                      f"{key} view reference", halt=self._halt)
            beat.check()
            t_dl = time.time() - t0
            self._set(state="processing", pct=5, stage="processing")
            t_p = time.time()
            out = self._process(job, pipe, py, work, clip, vref, beat)
            t_p = time.time() - t_p
            beat.check()
            if not out.get("ok"):
                why = out.get("error") or out.get("note") or f"exit code {out.get('code')}"
                log.warning("%s: failed here (%s); released", key, str(why)[:200])
                self.skip[key] = time.time() + SKIP_S
                self._release(ev, key, failed=True, reason=str(why)[:300])
                released = True
                self._set(failed=self.st["failed"] + 1, last={"key": key, "ok": False, "at": time.time(),
                                                               "error": str(why)[:300]})
                return
            self._keep(key, out.get("files") or {}, work, {
                "ev": ev, "server": self.cfg["server"], "at": t0, "seconds": round(time.time() - t0, 1),
                "process_s": round(t_p, 1), "download_s": round(t_dl, 1), "clip_bytes": int(job["clip"]["size"])})
            released = True                             # (from here on _deliver sees to the match)
            self._deliver(key)
        except Lost:
            log.warning("%s: the claim was lost (taken over / stale); dropped", key)
            self.skip[key] = time.time() + SKIP_S
            released = True
        except _Off:
            log.info("%s: stopped helping with it; the match is given back", key)
        except Stopped:
            raise
        except (NetError, HTTPError) as e:
            log.warning("%s: %s; %s", key, e, "the result is kept" if key in self.finished else "giving the match back")
            self.skip[key] = time.time() + 600
            raise
        finally:
            beat.stop()
            if not released:
                self._release(ev, key, failed=False, reason=(
                    "the Client was closed" if self.stop_ev.is_set() else "stopped" if not self.enabled else
                    "switched to recording" if self.mode() != self.job_mode else "error here"))
            self._keep_log(work, key)
            shutil.rmtree(work, ignore_errors=True)
            self.inflight.pop(key, None)
            self._save_inflight()
            self._set(key=None, ev=None, pct=None, stage=None, state="idle" if self.enabled else "off")

    def _keep(self, key, files, work, about):
        """The match is tracked: its files wait in results/<key>/, complete once result.json is there."""
        evd = os.path.realpath(os.path.join(work, "data", "events", about["ev"]))
        d = os.path.join(self.results, key)
        if not files.get("matches"):
            raise RuntimeError("the runner reported no result")
        shutil.rmtree(d, ignore_errors=True)
        ensure_dir(d)
        for kind in KINDS:
            if files.get(kind):
                p = os.path.realpath(files[kind])
                if not p.startswith(evd + os.sep) or not os.path.isfile(p):
                    raise RuntimeError(f"runner reported an unexpected file: {files[kind]}")
                os.replace(p, os.path.join(d, f"{kind}.json"))
        write_json(os.path.join(d, "result.json"), about)
        self.finished[key] = about

    def _deliver(self, key):
        """Send a finished result; the server publishes it.  Raises when that doesn't work now (it is kept: _settle).  It
        only goes when the server has it, or says no: by now somebody else has the match, or it can't use the result."""
        r, d = self.finished[key], os.path.join(self.results, key)
        ev, secs = r["ev"], r.get("seconds")
        self._set(state="uploading", key=key, ev=ev, pct=95, stage="uploading", message=None)
        try:
            if not r.get("sent"):
                kinds = [k for k in KINDS if os.path.isfile(os.path.join(d, f"{k}.json"))]
                for n, kind in enumerate(kinds, 1):     # matches last (the server publishes it last anyway)
                    self._upload(ev, key, kind, os.path.join(d, f"{kind}.json"))
                    self._set(pct=95 + int(4 * n / len(kinds)))
                r["sent"] = True                        # (only "complete" is missing: asking for it twice does no harm)
            a = self._retry(lambda: self._json("POST", f"{API}/{ev}/{quote(key)}/complete",
                                               {"processor": self.pid, "seconds": secs},
                                               headers={"Idempotency-Key": f"proc-{self.pid}-{key}-{int(r['at'])}"}))
        except (Lost, HTTPError) as e:
            r["tries"] = r.get("tries", 0) + 1
            taken = isinstance(e, Lost) or e.status == 409
            if not taken and e.status in LATER and (e.status != 500 or r["tries"] < 4):    # (always 500: it is the result)
                raise
            self._forget(key)
            self.skip[key] = time.time() + SKIP_S
            self._release(ev, key, failed=False, reason=f"the server didn't take the result: {e}"[:300])
            if not taken:
                raise
            log.warning("%s: somebody else has this match by now; the result is dropped", key)
            return
        finally:
            self._set(key=None, ev=None, pct=None, stage=None)
        self._forget(key)
        log.info("%s: done in %.0f s (pipeline %.0f s), uploaded (%s)", key, secs or 0, r.get("process_s") or 0,
                 ", ".join(a.get("files") or []))
        md = a.get("media") or {}
        if md and not md.get("ok"):
            log.warning("%s: the server kept no video of it: %s", key, md.get("error"))
        self._set(done=self.st["done"] + 1,
                  last={"key": key, "ok": True, "at": time.time(), "seconds": secs,
                        "video_kept": bool(md.get("ok")) if md else None, "video_why": md.get("error")})
        self.perf = (self.perf + [{"key": key, "at": time.time(), "process_s": r.get("process_s"),
                                   "download_s": r.get("download_s"), "total_s": secs,
                                   "clip_bytes": r.get("clip_bytes")}])[-20:]
        self.net.clip_bytes = r.get("clip_bytes") or self.net.clip_bytes
        try:
            write_json(self.perf_p, self.perf)
        except OSError:
            pass

    def _forget(self, key):
        self.finished.pop(key, None)
        shutil.rmtree(os.path.join(self.results, key), ignore_errors=True)

    def _process(self, job, pipe, py, work, clip, vref, beat):
        """Run runner.py with the processing Python; -> its final {"done": true, ...} message (+ "code")."""
        live = dict(job["live"], clip=clip, view_ref=vref)
        spec = {"code": pipe["dir"], "work": work, "model": pipe["model"], "worker_id": job.get("by"),
                "env": pipeline_env(self.gpu_info), "ev": job["ev"], "match": job["match"], "event": job.get("event"),
                "live": live, "camera": job["camera"], "pose_guess": job.get("pose_guess"),
                "coreml_cache": os.path.join(self.root, "coreml-cache")}
        jp = os.path.join(work, "job.json")
        write_json(jp, spec, mode=0o600)
        logf = open(os.path.join(work, "runner.log"), "w", encoding="utf-8", errors="replace")
        final = {}
        try:
            self._halt()
            self.child = subprocess.Popen([py, "-u", os.path.join(pipe["dir"], "runner.py"), jp], cwd=work,
                                          stdout=subprocess.PIPE, stderr=subprocess.STDOUT, stdin=subprocess.PIPE,
                                          env=child_env(), text=True, encoding="utf-8", errors="replace", bufsize=1,
                                          creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
            if self.stop_ev.is_set() or not self.enabled:      # switched off while it started
                self._kill_child()
            killer = threading.Timer(JOB_TIMEOUT_S, self._kill_child)
            killer.daemon = True
            killer.start()
            try:
                for line in self.child.stdout:
                    if line.startswith(PROTO):
                        try:
                            msg = json.loads(line[len(PROTO):])
                        except ValueError:
                            msg = {}
                        if msg.get("done"):
                            final = msg
                        elif isinstance(msg.get("progress"), (int, float)):
                            p = max(0.0, min(1.0, float(msg["progress"])))
                            self._set(pct=5 + int(90 * p))
                            beat.progress = 0.05 + 0.9 * p
                    else:
                        logf.write(line)
                        logf.flush()
                code = self.child.wait()
            finally:
                killer.cancel()
        finally:
            logf.close()
            if self.child is not None and self.child.stdout is not None:
                self.child.stdout.close()
                self.child.stdin.close()
            self.child = None
        if beat.lost:
            raise Lost()
        self._halt()                                 # we stopped it: not a failure of the match
        final.setdefault("ok", False)
        if code != 0:
            final["ok"] = False
            final.setdefault("error", f"the pipeline exited with code {code} (see {self.logs}/{job['key']}.log)")
        final["code"] = code
        return final

    def _upload(self, ev, key, kind, path):
        with open(path, "rb") as f:
            raw = f.read()
        body = gzip.compress(raw, 6)
        self._count("up", len(body))

        def put():
            r = self.server.call("PUT", f"{API}/{ev}/{quote(key)}/results/{kind}?processor={quote(self.pid)}", body,
                                 headers={"Content-Encoding": "gzip"}, ctype="application/json", timeout=120)
            d = r.json()
            if r.status == 409:
                raise Lost()
            if not r.ok:
                raise HTTPError(r.status, d if d is not None else r.body)
            return d
        self._retry(put)

    def _retry(self, fn, tries=6):
        for k in range(tries):
            try:
                return fn()
            except (NetError, HTTPError) as e:
                if k == tries - 1 or isinstance(e, HTTPError) and e.status < 500:
                    raise
                log.warning("upload: %s; retrying", e)
                if self.stop_ev.wait(min(30, 3 * (k + 1))):
                    raise Stopped()

    def _release(self, ev, key, failed, reason):
        """Give a match back -> True.  False: the server can't be asked now; it will be (_settle, also after a restart),
        because it never offers this computer a match it thinks this computer has."""
        self.leftovers[key] = {"ev": ev, "at": time.time(), "failed": bool(failed), "reason": reason}
        try:
            self._json("POST", f"{API}/{ev}/{quote(key)}/release",
                       {"processor": self.pid, "failed": bool(failed), "reason": reason},
                       timeout=STOP_S if self.stop_ev.is_set() else 20)
        except (NetError, HTTPError) as e:
            log.warning("%s: couldn't give the match back (%s)%s", key, e, "" if self.stop_ev.is_set() else "; trying again")
            if isinstance(e, NetError) or e.status in LATER:
                self._save_inflight()
                return False
        self.leftovers.pop(key, None)
        self._save_inflight()
        return True

    def _keep_log(self, work, key):
        src = os.path.join(work, "runner.log")
        if os.path.exists(src):
            try:
                shutil.copyfile(src, os.path.join(self.logs, f"{key}.log"))
            except OSError:
                pass
        try:
            ls = sorted(os.listdir(self.logs), key=lambda n: os.path.getmtime(os.path.join(self.logs, n)))
            for n in ls[:-30]:
                _rm(os.path.join(self.logs, n))
        except OSError:
            pass

    # ------------------------------------------------------------------------------------------------ setup
    def start_setup(self, wait=False):
        """The one-time set-up: a Python 3.12 venv with the pipeline's packages (uv), the code and model.  -> False if
        one is already running.  wait: run it in this thread (or wait for the one that runs) -> did it work?"""
        if wait:
            if not self.setup_lock.acquire(blocking=False):
                with self.setup_lock:                # one runs already: wait for it, its result counts
                    return self.setup_st.get("state") == "done"
            try:
                self._setup_begin()
                return self._setup(stop=lambda: self.stop_ev.is_set() or not self.enabled)
            finally:
                self.setup_lock.release()
        if not self.setup_lock.acquire(blocking=False):
            return False
        self._setup_begin()

        def go():
            try:
                self._setup()
            finally:
                self.setup_lock.release()
        threading.Thread(target=go, name="processing-setup", daemon=True).start()
        return True

    def _setup_begin(self):
        with self.lock:
            self.setup_st = {"state": "running", "message": "starting", "log": [], "started": time.time()}

    def _setup_log(self, msg):
        log.info("setup: %s", msg)
        with self.lock:
            self.setup_st["message"] = msg
            self.setup_st["log"].append(msg)

    def _setup(self, stop=None):
        try:
            self.gpu()
            g, track = self._setup_gpu(), self.mode() == "track" and self.gpu_info.get("ok")
            self._setup_log("getting the tracking code from the server")
            pipe = self.ensure_pipeline(model=bool(track))
            pl = self.plan()
            if not pl["ok"]:
                raise RuntimeError(pl["why"])
            if not g.get("ok"):
                self._setup_log(f"no usable GPU ({g.get('why')}): installing what recording needs")
            inst = PS.Installer(self.root, pipe, g, self._setup_log, PS.uv_env(self.root, child_env()),
                                run_cmd=self.setup_cmd, stop=stop or self.stop_ev.is_set)
            self.installer = inst
            py, info = inst.install()
            self._py_ok = {}
            if self.cfg.get("process_python") and self.cfg["process_python"] != py:
                self._setup_log(f"note: the processing Python is still set to {self.cfg['process_python']}; clear it to use the new one")
            self.check_python(dict(pipe), "track" if track else "clip")
            if track:
                with self.lock:
                    self.setup_st.update(message="installed; measuring this computer (benchmark)")
                try:
                    b = self.benchmark(pipe, py)
                    if b:
                        self._setup_log(f"benchmark: about {b.get('est_min')} min per match on {b.get('provider')}"
                                        + ("" if b.get("ok") else f" ({b.get('why')})"))
                except Exception as e:                  # the install is fine; the benchmark runs again later
                    self._setup_log(f"benchmark failed: {e}")
            with self.lock:
                self.setup_st.update(state="done", message=f"ready: {py}", finished=time.time())
            self.wake.set()
            return True
        except (Exception, Stopped) as e:
            log.warning("setup failed: %s", e)
            with self.lock:
                self.setup_st.update(state="error", message=str(e)[:500] or "it was stopped", finished=time.time())
            return False
        finally:
            self.installer = None

    def setup_progress(self):
        inst = getattr(self, "installer", None)
        p = inst.progress if inst else None
        if not p or not p.get("expect"):
            return None
        return {"bytes": p["bytes"], "expect": p["expect"], "pct": min(99, int(100 * p["bytes"] / p["expect"]))}


class _Off(Stopped):
    """Turned off mid-job (the loop continues; the claim is released)."""


class _Heartbeat:
    """POST .../heartbeat every `every` s while a job runs; marks the job lost (and stops the pipeline) on 409."""

    def __init__(self, proc, ev, key, every):
        self.proc, self.ev, self.key, self.every = proc, ev, key, max(MIN_BEAT, every)
        self.ev_stop = threading.Event()
        self.lost = False
        self.progress = 0.0
        self.t = threading.Thread(target=self.run, name="heartbeat", daemon=True)

    def start(self):
        self.t.start()

    def stop(self):
        self.ev_stop.set()

    def check(self):
        if self.lost:
            raise Lost()

    def run(self):
        while not self.ev_stop.wait(self.every):
            st = self.proc.st.get("stage") or "processing"
            try:
                r = self.proc.server.call("POST", f"{API}/{self.ev}/{quote(self.key)}/heartbeat",
                                          {"processor": self.proc.pid, "progress": round(self.progress, 3),
                                           "stage": st}, timeout=20)
                if r.status == 409 and not self.ev_stop.is_set():
                    self.lost = True
                    self.proc._kill_child()
                    return
            except NetError:
                pass                    # the claim is good for CLAIM_S (10 min); next beat


def _sha256(p):
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for b in iter(lambda: f.read(1 << 20), b""):
            h.update(b)
    return h.hexdigest()


def _rm(p):
    try:
        os.remove(p)
    except OSError:
        pass

