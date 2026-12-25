"""What every machine is doing and what is queued, read from the files the containers write.

  collect(db)        everything in one dict (used by the Machines page, routers/machines.py): logs, procs, claims, status, tracked,
                     fails, rows (untracked matches in tracking order, with what they wait for), streams, recording, videos (running
                     video set-up jobs), names / followed (competitions), clients (machines rows by claim owner)

Sources, all files the containers write (untrusted: opened without following symlinks, size-capped, type-checked, text clipped):
  DATA/logs/<role>.json            worker / recorder / processor-<id>: doing, doing_since, gpus (live/runlog.py)
  DATA/processors/<id>.json        GPU processor heartbeat {id, at, gpu, tag, host_gpu, state, current{ev,key,since}}
                                   (live/worker.py proc_beat)
  DATA/worker-status.json          the server's own worker: tracks_here (it leaves tracking to the processors or not)
  DATA/events/<ev>/claims/*.json   who holds which match since when (live/claims.py); app-... = a Cyber-Scout Client (its
                                   name: machines table), helper-* = the ssh helper, a processor id = that GPU processor,
                                   anything else = the server's own worker
  DATA/processing/<ev>/<key>/job.json   a Client's progress / stage
  DATA/processing/<ev>/failures.json    matches Clients failed (routers/processing.py)
  DATA/processing/streams/<ev>/*.json   clip-only stream assignments (a Client recording a stream for the server)
  DATA/events/<ev>/status.json (+ proc_status/)  per-match state, who did it and how long it took; DATA/events/<ev>/
                                   livestream.json + DATA/recorder-status.json
  DATA/jobs/sources/*.json         video set-up jobs (live/sources.py)
  DATA/site/api/<ev>/event.json    rows with `wait` / `state_note` / `live_ready` (live/worker.py row_wait): why a match
                                   isn't tracked yet
Stale things (a claim past its limit, a heartbeat over PROC_ALIVE_S old, a job "running" for over 2 h) are never shown as running;
a Client that stopped beating is "quiet" after QUIET_S and stopped after GONE_S, whatever its claim says."""
import json, os, re, stat, time

from .config import cfg
from .deps import EVENT_RE, MATCH_RE
from .routers import machines as M

try:
    from live import claims as CL
except Exception:                        # the api image without live/: the order falls back to the site's own
    CL = None

PROC_ALIVE_S = 180             # processors/<id>.json (worker.PROC_ALIVE_S)
QUIET_S = 150                  # a Client beats every 60 s: two beats missed = something is wrong
GONE_S = 300                   # ... and this long = offline
CLAIM_S = getattr(CL, "CLAIM_S", 1800)
VIDEO_STALE_S = 2 * 3600       # a video job "running" this long ago is a dead runner's leftover
MAX_FAILS = 2                  # processing.MAX_FAILS: Client failures of a match before it is left to the server
FILE_MAX = 2_000_000
SITE_MAX = 30_000_000
RECENT = 20
MATCHES_MAX = 60               # matches listed per group of the queue (the counts cover all)
ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$")
SETTLED = ("not_played",)                  # not a queue item: nothing to track yet
TRACKABLE = ("queued", "retry")            # waits only for a free machine
VIDEO_KIND = {"frames": "Getting pictures for Video setup", "suggest": "Looking at the video's layout",
              "auto_setup": "Setting up the video", "detect": "Finding the camera", "calibrate": "Finding the camera",
              "scan": "Looking for match videos"}


def _num(v, lo=0.0):
    return float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) and v == v and abs(v) < 1e13 and v >= lo else None


def _text(v, n=200):
    return v[:n] if isinstance(v, str) else None


def _load(path, cap=FILE_MAX):
    """-> (parsed JSON of a regular file (not a symlink, <= cap bytes) | None, its (mtime_ns, size))."""
    try:
        fd = os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0))
    except OSError:
        return None, None
    try:
        st = os.fstat(fd)
        sig = (st.st_mtime_ns, st.st_size)
        if not stat.S_ISREG(st.st_mode) or st.st_size > cap: return None, sig
        with os.fdopen(fd, "rb") as f:
            fd = None
            return json.loads(f.read(cap + 1)), sig
    except (OSError, ValueError):
        return None, None
    finally:
        if fd is not None: os.close(fd)


def _read(path, cap=FILE_MAX): return _load(path, cap)[0]


def _names(d, suffix=".json", limit=400):
    try:
        return sorted(n for n in os.listdir(d) if n.endswith(suffix))[:limit]
    except OSError:
        return []


def _dict(v): return v if isinstance(v, dict) else {}


def claim_limit(by):
    return CL.limit(by) if CL is not None else CLAIM_S


def cards(d):
    """The graphics cards a log heartbeat reports: [{index, name}]."""
    return [{"index": int(g["index"]), "name": _text(g.get("name"), 60) or "GPU"}
            for g in map(_dict, (d.get("gpus") if isinstance(d.get("gpus"), list) else [])[:8]) if _num(g.get("index")) is not None]


def _current(c):
    c = _dict(c)
    ev, key = _text(c.get("ev"), 24), _text(c.get("key"), 40)
    if not (ev and key and EVENT_RE.match(ev) and MATCH_RE.match(key)): return None
    return {"ev": ev, "key": key, "label": _label(key), "since": _num(c.get("since"))}


def _label(key):
    """2026wasam_qm12 -> Q12 (same short names as the site); anything odd stays as the key's tail."""
    m = re.match(r"^[^_]+_(qm|ef|qf|sf|f)(\d+)(?:m(\d+))?$", key or "")
    if not m: return (key or "").split("_")[-1]
    lv, n, k = m.groups()
    return "Q" + n if lv == "qm" else f"F{k or n}" if lv == "f" else f"{lv.upper()}{n}-{k or 1}"


# ---------------------------------------------------------------- the server's own cards
def proc_tag(pid, d):
    """All jobs on one card are one machine: the container's tag ("gpu1"; heartbeats of an older worker: from the id)."""
    t = _text(d.get("tag"), 64)
    if t and ID_RE.match(t): return t
    m = re.match(r"^(gpu\d+)(?:-|$)", pid)
    return m.group(1) if m else pid


def card(tag, d, log):
    """-> (number on the server | None, "RTX 3060" | None) of a processor's card.  Inside a container the card is always
    number 0, so the number comes from HOST_GPU or the tag."""
    if d.get("gpu") is None: return None, None
    m = re.match(r"^gpu(\d+)$", tag)
    n = _text(d.get("host_gpu"), 4) or (m.group(1) if m else None) or _text(d.get("gpu"), 4)
    cs = cards(log or {})
    c = next((c for c in cs if str(c["index"]) == _text(d.get("gpu"), 10)), cs[0] if len(cs) == 1 else None)
    return n, gpu_name(c["name"]) if c else None


def gpu_name(s): return re.sub(r"^(NVIDIA\s+)?(GeForce\s+)?", "", s or "").strip() or "GPU"


def proc_name(tag, d, log):
    """"This server, GPU 1 (RTX 3060)"."""
    n, name = card(tag, d, log)
    return f"This server, GPU {n}" + (f" ({name})" if name else "") if n is not None else "This server, extra job (CPU)"


def owner(by, procs, clients):
    """claim owner -> (runner id, kind, label, machine id).  clients: {owner id: machines row} (machines.by_owner)."""
    by = by if isinstance(by, str) else ""
    if by.startswith("app-"):
        r = clients.get(by)
        return "client:" + by, "client", M.name_of(r) if r else by.split("-", 2)[-1], f"m{r['id']}" if r else "client:" + by
    if by.startswith("helper-"): return "helper:" + by, "helper", "Helper " + by[7:], "helper:" + by
    if by in procs: return "processor:" + by, "processor", procs[by]["_name"], "gpu-" + procs[by]["_tag"]
    return "worker", "worker", "This server", "server"


# ---------------------------------------------------------------- one look at everything
_rows_cache: dict = {}


def _site_rows(ev):
    """The untracked matches of the event's site file, in tracking order (parsed again only when the file changes)."""
    p = os.path.join(cfg.DATA, "site", "api", ev, "event.json")
    try:
        st = os.stat(p); sig = (p, st.st_mtime_ns, st.st_size)
    except OSError:
        return []
    c = _rows_cache.get(ev)
    if not c or c[0] != sig:
        site = _dict(_read(p, SITE_MAX))
        rows = [{k: r.get(k) for k in ("key", "short", "time", "wait", "state", "state_note", "live_ready")}
                for r in (site.get("matches") if isinstance(site.get("matches"), list) else [])
                if isinstance(r, dict) and isinstance(r.get("key"), str) and MATCH_RE.match(r["key"])]
        for r in rows: r["time"] = _num(r["time"])
        if len(_rows_cache) > 40: _rows_cache.clear()
        c = _rows_cache[ev] = (sig, rows)
    rows = c[1]
    if CL is not None:
        try: rows = CL.prioritized(cfg.DATA, ev, rows)     # (the site's order is time order already)
        except Exception: pass
    return rows


def _status(ev):
    """status.json with the processors' and Clients' own per-match entries merged in, the newer one wins (worker.load_status)."""
    d = os.path.join(cfg.DATA, "events", ev)
    out = {k: v for k, v in _dict(_read(os.path.join(d, "status.json"), SITE_MAX)).items()
           if MATCH_RE.match(str(k)) and isinstance(v, dict)}
    for n in _names(os.path.join(d, "proc_status"), limit=400):
        e = _dict(_read(os.path.join(d, "proc_status", n), 20000))
        k = n[:-5]
        if MATCH_RE.match(k) and (_num(e.get("at")) or 0) > (_num(_dict(out.get(k)).get("at")) or 0): out[k] = e
    return out


def collect(db, now=None):
    now = now or time.time()
    data = cfg.DATA
    names = {r["key"]: r["name"] or r["key"] for r in db.execute("SELECT key, name FROM events ORDER BY start_date DESC, key").fetchall()
             if EVENT_RE.match(r["key"] or "")}
    followed = list(names)
    clients = M.by_owner(db)
    out = dict(now=now, followed=followed, names=names, clients=clients, logs={}, procs={}, claims=[], status={}, tracked={}, fails={}, rows=[],
               streams=[], recording=[], videos=[])

    # ---- logs: worker, recorder, processors (doing + GPU cards)
    for n in _names(os.path.join(data, "logs"))[:40]:
        role = n[:-5]
        d = _dict(_read(os.path.join(data, "logs", n)))
        at = _num(d.get("at"))
        if ID_RE.match(role) and at is not None: out["logs"][role] = dict(d, _at=at)

    # ---- processors
    for n in _names(os.path.join(data, "processors")):
        d = _dict(_read(os.path.join(data, "processors", n)))
        pid, at = _text(d.get("id"), 80) or n[:-5], _num(d.get("at"))
        if not ID_RE.match(pid) or at is None or now - at > 86400: continue
        log = out["logs"].get("processor-" + pid)
        tag = proc_tag(pid, d)
        out["procs"][pid] = dict(d, _at=at, _tag=tag, _alive=now - at < PROC_ALIVE_S, _log=log, _name=proc_name(tag, d, log))

    # ---- claims, per-match states
    for ev in followed:
        evd = os.path.join(data, "events", ev)
        st = out["status"][ev] = _status(ev)
        out["tracked"][ev] = {n[:-5] for n in _names(os.path.join(evd, "matches"), limit=2000)}
        f = _dict(_read(os.path.join(data, "processing", ev, "failures.json")))
        out["fails"][ev] = {k: [x for x in v if isinstance(x, dict)] for k, v in f.items()
                            if MATCH_RE.match(str(k)) and isinstance(v, list) and v}
        for n in _names(os.path.join(evd, "claims")):
            key = n[:-5]
            c = _dict(_read(os.path.join(evd, "claims", n), 20000))
            at, by = _num(c.get("at")), c.get("by")
            if not MATCH_RE.match(key) or at is None or not isinstance(by, str) or now - at >= claim_limit(by): continue
            job = _dict(_read(os.path.join(data, "processing", ev, key, "job.json"), 20000)) if by.startswith("app-") else {}
            job = job if job.get("by") == by else {}
            s = _dict(st.get(key))
            cur = _dict(_dict(out["procs"].get(by)).get("current"))
            prog = _num(job.get("progress"))
            # when the match was taken: never the claim's "at", which every heartbeat refreshes
            since = (_num(c.get("since")) or _num(job.get("claimed_at")) or (_num(cur.get("since")) if cur.get("key") == key else None)
                     or (_num(s.get("at")) if s.get("state") == "processing" else None) or at)
            out["claims"].append(dict(ev=ev, key=key, label=_label(key), by=by, at=at, since=since, stage=_text(job.get("stage"), 32),
                                      progress=min(1.0, prog) if prog is not None else None))
    held = {(c["ev"], c["key"]) for c in out["claims"]}
    # a processor's heartbeat names its match even before the claim file is read
    for pid, d in sorted(out["procs"].items()):
        cur = _current(d.get("current"))
        if d["_alive"] and d.get("state") == "tracking" and cur and (cur["ev"], cur["key"]) not in held:
            out["claims"].append(dict(ev=cur["ev"], key=cur["key"], label=cur["label"], by=pid, at=d["_at"],
                                      since=cur["since"] or d["_at"], progress=None, stage=None))
            held.add((cur["ev"], cur["key"]))
    # the server's own worker: matches it is processing without a claim
    for ev in followed:
        for key, s in out["status"][ev].items():
            at = _num(s.get("at"))
            if s.get("state") != "processing" or (ev, key) in held or at is None or now - at >= CLAIM_S: continue
            if key in out["tracked"][ev] or s.get("machine") not in (None, "server"): continue
            out["claims"].append(dict(ev=ev, key=key, label=_label(key), by="", at=at, since=at, progress=None, stage=None))
            held.add((ev, key))

    # ---- video-page jobs
    jd = os.path.join(data, "jobs", "sources")
    for n in _names(jd, limit=1000)[-400:]:
        j = _dict(_read(os.path.join(jd, n), 200000))
        jid, kind = _text(j.get("id"), 60), _text(j.get("kind"), 40)
        started = _num(j.get("started"))
        if jid and kind and j.get("state") == "running" and started is not None and now - started <= VIDEO_STALE_S:
            out["videos"].append(dict(ev=_text(j.get("ev"), 24), kind=kind, since=started))

    # ---- livestream recorder + clip-only stream assignments
    rb = _dict(_read(os.path.join(data, "recorder-status.json")))
    out["recorder_at"] = _num(rb.get("at"))
    for ev in followed:
        ls = _dict(_read(os.path.join(data, "events", ev, "livestream.json"), 400000))
        upd = _num(ls.get("updated"))
        if ls.get("state") == "recording" and upd is not None and now - upd < max(120, (_num(ls.get("expect_next_s")) or 0) + 90):
            src = ls.get("source")
            out["recording"].append(dict(ev=ev, video=_text(ls.get("video_id"), 40) or "", since=_num(ls.get("started")) or upd,
                                         source=_text(_dict(src).get("label"), 60) or _text(_dict(src).get("id"), 60) or _text(src, 40)))
        sd = os.path.join(data, "processing", "streams", ev)
        for n in _names(sd, limit=50):
            a = _dict(_read(os.path.join(sd, n), 20000))
            at, by = _num(a.get("at")), a.get("by")
            if a.get("released") or at is None or not isinstance(by, str) or now - at >= claim_limit(by): continue
            out["streams"].append(dict(ev=ev, aid=_text(a.get("aid"), 20) or "", by=by, at=at, since=_num(a.get("started")) or at,
                                       source=_text(a.get("label"), 60) or _text(a.get("source"), 40)))

    # ---- queued matches (the site rows' wait reasons)
    for ev in followed:
        for r in _site_rows(ev):
            wait = _text(r.get("wait"), 20)
            if not wait or wait in SETTLED or r.get("state") in ("done", "processing"): continue
            if r["key"] in out["tracked"][ev]: continue            # tracked since the site was built
            out["rows"].append(dict(ev=ev, key=r["key"], label=_text(r.get("short"), 20) or _label(r["key"]), wait=wait,
                                    note=_text(r.get("state_note"), 200), live_ready=r.get("live_ready"),
                                    claimed=(ev, r["key"]) in held,
                                    client_fails=len(out["fails"][ev].get(r["key"], []))))
    return out


def finished(c, days=7):
    """Matches that finished lately (done or failed), newest first: {ev, key, label, ok, at, took_s, error, by, machine}."""
    out = []
    for ev, status in c["status"].items():
        for key, st in status.items():
            at = _num(st.get("at"))
            if at is None or st.get("state") not in ("done", "failed", "error") or c["now"] - at > days * 86400: continue
            ok = st["state"] == "done"
            out.append(dict(ev=ev, key=key, label=_label(key), ok=ok, at=at, took_s=_num(st.get("took_s")), by=_text(st.get("by"), 80),
                            machine=_text(st.get("machine"), 80), error=None if ok else
                            (_text(st.get("note") or st.get("error"), 300) or "tracking failed: its log says why (Machines, This server)")))
    out.sort(key=lambda x: -x["at"])
    return out
