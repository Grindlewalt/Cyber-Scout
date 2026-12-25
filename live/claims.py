"""Per-match processing claims and the processing order: one processor per match, shared by live/worker.py (the
server's own worker), tools/helper.py (ssh helper) and the api (server/routers/processing.py: Cyber-Scout Client
"Help with this computer").  Stdlib only: the api image has no numpy.

  events/<ev>/claims/<key>.json   {"by": <processor id>, "at": <unix s>, "since": <unix s>}, created with O_EXCL,
                                  changed under claims/.lock.  "at" is refreshed by a processor working on a long job
                                  (heartbeat), "since" is when it took the match (never refreshed).  A claim whose "at"
                                  is older than limit(by) is stale (its processor is gone) and is taken over: CLAIM_S, or
                                  APP_CLAIM_S for a Cyber-Scout Client ("app-..."), which beats every minute and may be a
                                  laptop that went to sleep.
  events/<ev>/priority.json       {"order": [match keys]}: those first, in that order (tools/priority.py); the rest
                                  keep their order.

Same rules as the functions of the same names that live/worker.py had inline (prioritized, claimed_elsewhere, claim,
release), with the data dir passed in; plus heartbeat() and one fix: a claim file that can't be parsed yet (another
processor is between O_EXCL and its write) counts as held for a few seconds instead of being deleted."""
import contextlib, json, os, threading, time

try:
    import fcntl
except ImportError:                                       # Windows (only the Client's pipeline copy; it claims by http)
    fcntl = None

CLAIM_S = float(os.environ.get("CLAIM_S", "1800"))      # a claim older than this is stale (processor gone)
APP_CLAIM_S = min(CLAIM_S, float(os.environ.get("APP_CLAIM_S", "600")))    # ... held by a Client: ten missed beats
LOCK_S = 5.0
UNREADABLE_S = 10.0                                      # a just-created, not yet written claim file is held this long
AHEAD_S = 120.0                                          # a claim dated further ahead: the server's clock was set back


def ev_dir(data, ev): return os.path.join(data, "events", ev)


def limit(by):
    """Seconds without a heartbeat after which a claim of `by` is stale."""
    return APP_CLAIM_S if isinstance(by, str) and by.startswith("app-") else CLAIM_S


def claim_path(data, ev, key): return os.path.join(ev_dir(data, ev), "claims", f"{key}.json")


def read(data, ev, key):
    """The claim of a match: {"by", "at"} | None (no claim).  An unparseable file -> {"by": None, "at": its mtime}."""
    p = claim_path(data, ev, key)
    try:
        with open(p) as f:
            c = json.load(f)
        if isinstance(c, dict):
            return c
    except FileNotFoundError:
        return None
    except (OSError, ValueError):
        pass
    try:
        return {"by": None, "at": os.path.getmtime(p), "unreadable": True}
    except OSError:
        return None


def _age(c, now=None):
    try:
        return (now or time.time()) - float(c.get("at") or 0)
    except (TypeError, ValueError):
        return float("inf")


def is_stale(c, now=None, claim_s=None):
    """(A claim from the future is stale too: its holder's next heartbeat dates it again, one that is gone won't.)"""
    lim = UNREADABLE_S if c.get("unreadable") else (limit(c.get("by")) if claim_s is None else claim_s)
    return not -AHEAD_S < _age(c, now) < lim


def claimed_elsewhere(data, ev, key, by, now=None, claim_s=None):
    """Someone other than `by` holds a live (not stale) claim on the match."""
    c = read(data, ev, key)
    return bool(c) and (c.get("by") != by or c.get("unreadable")) and not is_stale(c, now, claim_s)


def holds(data, ev, key, by, now=None, claim_s=None):
    """`by` holds a live claim on the match."""
    c = read(data, ev, key)
    return bool(c) and not c.get("unreadable") and c.get("by") == by and not is_stale(c, now, claim_s)


@contextlib.contextmanager
def _locked(data, ev):
    """One writer of the event's claims at a time (flock on claims/.lock: across threads, processes and containers of
    this host).  Judging a claim stale and taking it over is two steps: without this, two processors that do it at once
    can both win.  Where locks don't work (Windows, some network disks) or stay taken for LOCK_S: without."""
    d = os.path.join(ev_dir(data, ev), "claims")
    os.makedirs(d, exist_ok=True)
    fd = None
    try:
        if fcntl:
            fd = os.open(os.path.join(d, ".lock"), os.O_RDONLY | os.O_CREAT, 0o644)
            end = time.monotonic() + LOCK_S
            while True:
                try:
                    fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB); break
                except BlockingIOError:
                    if time.monotonic() > end: break
                    time.sleep(0.005)
    except OSError:
        pass
    try:
        yield
    finally:
        if fd is not None: os.close(fd)                    # (lets go of the lock)


def _write(p, by, since):
    tmp = f"{p}.tmp{os.getpid()}-{threading.get_ident()}"
    try:
        with open(tmp, "w") as f:
            json.dump(dict(by=by, at=time.time(), since=since), f)
        os.replace(tmp, p)
    except OSError:
        try:
            os.remove(tmp)
        except OSError:
            pass
        raise


def _since(c):
    v = c.get("since", c.get("at"))
    return float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) else time.time()


def _mine(c, by): return bool(c) and not c.get("unreadable") and c.get("by") == by


def claim(data, ev, key, by, claim_s=None):
    """-> True if `by` holds the claim now (new, its own from before, or taken over from a stale one)."""
    p = claim_path(data, ev, key)
    with _locked(data, ev):
        c = read(data, ev, key)
        if c is None:
            try:
                fd = os.open(p, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o644)
            except FileExistsError:
                return False                               # (someone who couldn't lock was faster)
            with os.fdopen(fd, "w") as f:
                json.dump(dict(by=by, at=time.time(), since=time.time()), f)
            return True
        if not _mine(c, by) and not is_stale(c, claim_s=claim_s):
            return False
        _write(p, by, _since(c) if _mine(c, by) else time.time())     # ours from before: the same job goes on
        return True


def heartbeat(data, ev, key, by):
    """Refresh "at" of the claim `by` holds -> True; False = the claim is gone or someone else's (stop working on the
    match).  A claim of ours that went stale while nobody took it (a laptop that woke up) is good again, so its work
    isn't thrown away."""
    if not _mine(read(data, ev, key), by): return False    # (without making a claims folder)
    with _locked(data, ev):
        c = read(data, ev, key)
        if not _mine(c, by): return False
        try:
            _write(claim_path(data, ev, key), by, _since(c))
            return True
        except OSError:
            return False


def release(data, ev, key, by):
    """Remove the claim if `by` holds it (or it names nobody).  -> True if a claim file was removed."""
    if read(data, ev, key) is None: return False
    with _locked(data, ev):
        c = read(data, ev, key)
        if c is not None and not c.get("unreadable") and c.get("by") in (None, by):
            try:
                os.remove(claim_path(data, ev, key))
                return True
            except OSError:
                pass
    return False


# ------------------------------------------------------------------ order
def priority_order(data, ev):
    try:
        with open(os.path.join(ev_dir(data, ev), "priority.json")) as f:
            o = (json.load(f) or {}).get("order") or []
        return [k for k in o if isinstance(k, str)]
    except (OSError, ValueError, AttributeError):
        return []


def put_first(data, ev, key, drop=()):
    """Put a match at the head of priority.json (the rest of the file and its order stay; `drop`: keys that no longer
    need a place, e.g. tracked ones).  -> the new order."""
    p = os.path.join(ev_dir(data, ev), "priority.json")
    try:
        with open(p) as f:
            doc = json.load(f)
        doc = doc if isinstance(doc, dict) else {}
    except (OSError, ValueError):
        doc = {}
    drop = set(drop)
    doc["order"] = ([key] + [k for k in priority_order(data, ev) if k != key and k not in drop])[:500]
    os.makedirs(os.path.dirname(p), exist_ok=True)
    tmp = f"{p}.tmp{os.getpid()}"
    with open(tmp, "w") as f:
        json.dump(doc, f, indent=1)
    os.replace(tmp, p)
    return doc["order"]


def prioritized(data, ev, ms):
    """priority.json's matches first, in that order; the rest keep their order (stable).  No file = unchanged."""
    rank = {k: i for i, k in enumerate(priority_order(data, ev))}
    return sorted(ms, key=lambda m: rank.get(m["key"], len(rank)))


_LEVEL = {"qm": 0, "ef": 1, "qf": 2, "sf": 3, "f": 4}


def time_order(ms):
    """The worker's base order (live/worker.py sync): by actual/scheduled time, then level / set / number."""
    return sorted(ms, key=lambda m: (m.get("actual_time") or m.get("time") or 0, _LEVEL.get(m.get("comp_level"), 9),
                                     m.get("set_number") or 0, m.get("match_number") or 0))


def order(data, ev, ms):
    """The order processors work down an event: time order, then priority.json first."""
    return prioritized(data, ev, time_order(ms))


def asked_first(data, events):
    """The competitions in the order processors go through them: one with a match somebody put first (put_first) that can
    be tracked now, by its row in the site's event.json, goes before the others, the latest request first."""
    def asked_at(ev):
        try:
            keys = set(priority_order(data, ev))
            if not keys: return 0.0
            with open(os.path.join(data, "site", "api", ev, "event.json")) as f:
                ready = {r["key"] for r in json.load(f)["matches"] if r.get("wait") in ("queued", "retry")} & keys
            if any(not os.path.exists(os.path.join(ev_dir(data, ev), "matches", f"{k}.json")) and
                   not claimed_elsewhere(data, ev, k, None) for k in ready):
                return os.path.getmtime(os.path.join(ev_dir(data, ev), "priority.json"))
        except (OSError, ValueError, KeyError, TypeError, AttributeError):
            pass
        return 0.0
    return sorted(events, key=asked_at, reverse=True)      # (stable: the rest keep their order)
