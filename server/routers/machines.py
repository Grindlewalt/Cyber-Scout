"""Machines: every computer that tracks or records matches, on one page (contracts S3-S6 of the Machines page).

  GET    /machines                       viewer+: each machine (state, what it does now, minutes per match), what waits and
                                         who can take it, what finished, what the machines gave up on
  POST   /machines                       admin: add a computer -> a one-time machine key (M-XXXX-XXXX-XXXX-XXXX)
  POST   /machines/{id}/key              admin: a new key for it (the old token works until the new key is used)
  PATCH  /machines/{id}                  admin: pause (it finishes the match in hand), rename, priority
  DELETE /machines/{id}                  admin: remove (its token stops working at once, its matches are free again)
  PUT    /machines/next                  admin: track this match next (events/<ev>/priority.json)
  DELETE /machines/failures/{ev}/{match} admin: let the machines try a match again
  POST   /machines/join                  public: a machine key -> the machine's token
  POST   /machines/checkin               what a computer says about itself, every CHECKIN_S, in any state

Machine ids: "server" (the main worker), "gpu-<tag>" (all jobs of one card), "recorder", "m<n>" (a row of the machines
table: a computer running the Cyber-Scout Client).

Two ways to be such a computer (require_processor):
  * a machine token, `Authorization: Bearer csm_...`: made by /machines/join from a one-time key.  It is accepted on
    /processing/* and /machines/checkin and nowhere else: every other route only knows the session cookie.  A request that
    carries one is judged by it alone (never by a cookie next to it), so it needs no CSRF header.
  * an admin's session on that computer (older Clients): its row is made when it first asks for work.
Keys and tokens are stored as sha256 only (80 and 256 random bits), a key works once and for KEY_DAYS days, wrong keys count
against the sign-in limiter, every refusal is the same 401 and the real reason is in the activity log.  A token outlives
the account of the admin who added it, and lockdown (which stops teammates' edits) doesn't stop it: remove the machine.
The pause of the server's own machines lives in DATA/config/machines.json, which live/worker.py reads."""
import json, os, re, statistics, threading, time
from dataclasses import dataclass
from datetime import datetime

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field

from .. import audit, db as DB, mediadisk, textrules, workerstatus
from ..config import PREFIX, cfg
from ..deps import EVENT_RE, MATCH_RE, User, client_ip, require_role
from ..security import atomic_write_json, consteq, login_limiter, new_connect_key, new_token, normalize_connect_key, token_hash
from .settings import known_addresses

router = APIRouter(tags=["machines"])

DB.add_schema("""
CREATE TABLE IF NOT EXISTS machines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,  -- never reused: claims and the activity log name it
  name TEXT NOT NULL DEFAULT '',         -- given by an admin; '' = the computer's own name (host)
  host TEXT NOT NULL DEFAULT '',         -- the name it reports itself
  owner TEXT UNIQUE,                     -- its claims' "by" (live/claims.py): app-m<id>, or app-u<user>-<processor>
  added INTEGER NOT NULL DEFAULT 0,      -- 1 = added with a machine key, 0 = an admin's own signed-in Client
  token_hash TEXT UNIQUE,                -- sha256; the token itself is never stored
  key_hash TEXT UNIQUE,                  -- sha256 of its last one-time key
  key_expires REAL,
  key_used_at REAL,                      -- the hash stays after use, so a second use is logged as one
  created_at REAL NOT NULL,
  created_by INTEGER,                    -- no FK: the machine outlives the account
  joined_at REAL,
  last_seen REAL,
  paused INTEGER NOT NULL DEFAULT 0,
  priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('first','normal','last')),
  removed_at REAL,
  platform TEXT,
  version TEXT,
  report TEXT                            -- its last check-in (JSON, cleaned)
);
""")

KEY_DAYS = 7
CHECKIN_S = 30
MAX_BODY = 32 * 1024            # join + check-in bodies (main.py's guard: checked before anything is read)
HIDE_S = 14 * 86400             # an admin's own Client that hasn't helped for this long is no longer listed
HOLD_S = 90                     # a match is kept this long for an idle machine with a higher priority
IDLE_ASK_S = 120                # "idle" = asked for work and got none within this (Clients ask every 45 s)
TOKEN_RE = re.compile(r"^csm_[A-Za-z0-9_-]{43}$")
MID_RE = re.compile(r"^m(\d{1,9})$")
GPU_RE = re.compile(r"^gpu-([A-Za-z0-9][A-Za-z0-9._-]{0,63})$")
STAGE_RE = re.compile(r"^[a-z][a-z _-]{0,31}$")
RANKS = {"first": 0, "normal": 1, "last": 2}
KEY_INVALID = "this machine key is wrong, already used or expired: ask an admin for a new one"
TOKEN_INVALID = "this computer is no longer connected to the server: add it again on the Machines page"
REMOVED = "this computer was removed from the Machines page: add it there again to let it help"
PAUSED = "paused on the Machines page"
SERVER_PAUSED = "processing is paused on the server (an admin turns it back on)"
_lock = threading.Lock()


# ------------------------------------------------------------------ who is asking
def bearer(request: Request) -> str | None:
    """The machine token a request carries (valid or not), None when it carries none.  main.py's guard and
    require_processor must agree on this: only what is judged by its token skips the CSRF check."""
    m = re.match(r"^bearer\s+(csm_.*)$", request.headers.get("authorization") or "", re.I | re.S)
    return m.group(1).strip() if m else None


def token_route(path: str) -> bool:
    return path.startswith(PREFIX + "/processing/") or path == PREFIX + "/machines/checkin"


@dataclass
class Who:
    """A processor: an admin's session (user) or a machine token (machine: its row)."""
    user: User | None = None
    machine: dict | None = None

    @property
    def user_id(self): return self.user.id if self.user else None

    def by(self, processor: str) -> str:
        """Claim owner id (never the worker's host name or a helper's helper-<host>).  A token is one machine,
        whatever processor id it sends."""
        return self.machine["owner"] if self.machine else f"app-u{self.user.id}-{processor}"

    def owns(self, by) -> bool:
        return isinstance(by, str) and (by == self.machine["owner"] if self.machine else by.startswith(f"app-u{self.user.id}-"))

    def actor(self):
        return {"id": None, "username": f"machine:m{self.machine['id']}", "display_name": name_of(self.machine),
                "role": "machine"} if self.machine else None


_admin = require_role("admin")


def require_processor(request: Request, db=Depends(DB.get_db)) -> Who:
    """Dependency: a machine token, else an admin's session (+ CSRF)."""
    tok = bearer(request)
    if tok is None:
        return Who(user=_admin(request, db))
    th = token_hash(tok) if TOKEN_RE.match(tok) else None
    r = db.execute("SELECT * FROM machines WHERE token_hash=? AND removed_at IS NULL", (th,)).fetchone() if th else None
    if not r or not consteq(r["token_hash"], th):
        raise HTTPException(401, TOKEN_INVALID, headers={"WWW-Authenticate": "Bearer"})
    now = time.time()
    if now - (r["last_seen"] or 0) > 10:                 # (a clip upload is many requests)
        db.execute("UPDATE machines SET last_seen=? WHERE id=?", (now, r["id"]))
    return Who(machine=dict(r, last_seen=now))


def seen(db, who: Who, processor: str) -> dict:
    """The row of the computer that asks for work (made for an admin's own Client on its first request)."""
    if who.machine:
        return who.machine
    by, now = who.by(processor), time.time()
    with DB.tx(db):
        db.execute("INSERT INTO machines(owner,host,created_at,created_by,joined_at,last_seen) VALUES(?,?,?,?,?,?) "
                   "ON CONFLICT(owner) DO UPDATE SET last_seen=excluded.last_seen",
                   (by, clean_name(processor), now, who.user_id, now, now))
        return dict(db.execute("SELECT * FROM machines WHERE owner=?", (by,)).fetchone())


def beat(db, who: Who, processor: str):
    if not who.machine:
        db.execute("UPDATE machines SET last_seen=? WHERE owner=?", (time.time(), who.by(processor)))


# ------------------------------------------------------------------ names
def clean_name(s) -> str:
    """A computer's own name for itself -> what textrules.display_name accepts (or '')."""
    s = re.sub(r"[^\w .'()\-]+", " ", str(s or "")[:200].replace("\u2019", "'"))
    try:
        return textrules.display_name(re.sub(r"\s+", " ", s).strip()[:textrules.DISPLAY_MAX], allow_reserved=True)
    except textrules.TextError:
        return ""


def _admin_name(s) -> str:
    try:
        n = textrules.display_name((s or "").replace("\u2019", "'"), allow_reserved=True)
    except textrules.TextError as e:
        raise HTTPException(422, str(e).replace("display name", "name"))
    if not n:
        raise HTTPException(422, "give the computer a name, like Sam's laptop")
    return n


def name_of(r) -> str:
    return r["name"] or r["host"] or f"Computer {r['id']}"


def by_owner(db) -> dict:
    """{claim owner: machines row}; removed ones too (what they tracked keeps its name)."""
    return {r["owner"]: dict(r) for r in db.execute("SELECT * FROM machines").fetchall() if r["owner"]}


# ------------------------------------------------------------------ pause + priority
def _conf_path(): return os.path.join(cfg.DATA, "config", "machines.json")


def paused_here() -> set:
    """The server's own machines an admin paused: "server" and GPU tags."""
    try:
        with open(_conf_path()) as f:
            v = json.load(f).get("paused")
    except (OSError, ValueError, AttributeError):
        return set()
    return {x for x in v if isinstance(x, str)} if isinstance(v, list) else set()


def server_paused(db) -> dict:
    """{on, by: "app" | "env" | None, line}: the pause of all processing, as every machine obeys it."""
    v = (DB.get_setting(db, "options", {}) or {}).get("paused")
    if v is None:                                       # not set in the app: PAUSE_PROCESSING in the worker's .env
        st = workerstatus.processing_state()
        on, by = bool(st["paused"]), st["paused_by"]
    else:
        on, by = bool(v), "app"
    return {"on": on, "by": by if on else None, "line": "Processing is paused: no machine takes a new match. Livestreams are "
            "still recorded." if on else None}


def stop_why(db, r) -> str | None:
    """Why this computer gets no new work, or None."""
    return REMOVED if r["removed_at"] else PAUSED if r["paused"] else SERVER_PAUSED if server_paused(db)["on"] else None


_idle: dict = {}                # machine id -> when it last asked for work in vain
_held: dict = {}                # (ev, match) -> since when it is kept for a machine with a higher priority


def asked(r, got: bool):
    if got: _idle.pop(r["id"], None)
    else: _idle[r["id"]] = time.time()


def hold_for(db, r) -> int:
    """How many ready matches to leave for idle machines that come before this one."""
    now = time.time()
    idle = [i for i, t in list(_idle.items()) if i != r["id"] and now - t < IDLE_ASK_S]
    if not idle: return 0
    rows = db.execute(f"SELECT priority FROM machines WHERE id IN ({','.join('?' * len(idle))}) AND paused=0 "
                      "AND removed_at IS NULL", idle).fetchall()
    return sum(1 for x in rows if RANKS[x["priority"]] < RANKS[r["priority"]])


def held(ev, key) -> bool:
    """Keep this ready match for the machine that comes first?  Not for long: it may have gone away."""
    now = time.time()
    if len(_held) > 500: _held.clear()
    return now - _held.setdefault((ev, key), now) < HOLD_S


def not_held(ev, key): _held.pop((ev, key), None)


# ------------------------------------------------------------------ the page
def _jobs():
    from .. import jobs                                  # (it imports this module)
    return jobs


STATE_LINE = {"downloading": "Getting the video", "processing": "Tracking", "uploading": "Sending the result", "clip": "Recording",
              "installing": "Setting itself up (one time)", "benchmarking": "Measuring how fast it is", "updating": "Updating itself",
              "checking": "Checking itself"}
SELF_WORK = ("installing", "benchmarking", "updating", "checking")       # what it is at exactly: its own line (admins)
ATTENTION = {"needs_setup": "Needs its one-time set-up", "no_gpu": "Has no graphics card that can track: switch it to Recording only",
             "slow": "Too slow to track: switch it to Recording only", "confirm": "Waits for an OK on that computer",
             "error": "Has a problem"}


def _ago(s):
    s = max(0, s)
    return f"{round(s)} s" if s < 90 else f"{round(s / 60)} min" if s < 5400 else f"{round(s / 3600)} h" if s < 129600 else \
        f"{round(s / 86400)} days"


def _pct(p): return f", {round(p * 100)}%" if p is not None else ""


def _now(x):
    return dict(event=x["ev"], match=x["key"], label=x["label"], stage=x["stage"], progress=x["progress"], since=x["since"])


def _day_start(c):
    """Midnight where the competition is (the container's own clock may be UTC)."""
    J = _jobs()
    tz = None
    for ev in c["followed"][:5]:
        d = J._dict(J._dict(J._read(os.path.join(cfg.DATA, "tba", f"event__{ev}.json"))).get("data"))
        if isinstance(d.get("timezone"), str):
            try:
                from zoneinfo import ZoneInfo
                tz = ZoneInfo(d["timezone"]); break
            except Exception:
                pass
    return datetime.fromtimestamp(c["now"], tz).replace(hour=0, minute=0, second=0, microsecond=0).timestamp()


def _entry(mid, kind, name, **kw):
    out = dict(id=mid, kind=kind, name=name, state="idle", line="Ready: nothing to do right now", now=[], gpu=None, mode="track",
               per_match_min=None, per_match_from=None, done_today=0, last_seen=None, version=None, paused=False, priority="normal",
               can=dict(pause=False, rename=False, remove=False, priority=False, log=False), log_role=None, last_error=None)
    out.update(kw)
    return out


def _client(r, c, nows, streams, all_paused):
    """One computer running the Client, from its row, its claims and its last check-in."""
    J, now = _jobs(), c["now"]
    rep = {}
    try:
        rep = json.loads(r["report"] or "{}")
    except ValueError:
        pass
    gpu, state, cur = rep.get("gpu") or {}, rep.get("state"), rep.get("current") or {}
    nows = [dict(x, stage=cur.get("stage") or x["stage"], progress=cur["progress"] if cur.get("progress") is not None else x["progress"])
            if cur.get("match") == x["key"] and (rep.get("at") or 0) > x["at"] else x for x in nows]      # newer than its claim's heartbeat
    at = max([r["last_seen"] or 0] + [x["at"] for x in nows + streams]) or None
    e = _entry(f"m{r['id']}", "client", name_of(r), now=[_now(x) for x in nows], gpu=gpu.get("name"),
               mode=rep.get("mode") or ("clip" if streams else "track"), last_seen=at, version=r["version"], paused=bool(r["paused"]),
               priority=r["priority"], last_error=rep.get("last_error"), platform=r["platform"], waiting_key=False,
               can=dict(pause=True, rename=True, remove=True, priority=True, log=False))
    e["now"] += [dict(event=x["ev"], match=None, label="Livestream" + (f" ({x['source']})" if x["source"] else ""), stage="recording",
                      progress=None, since=x["since"]) for x in streams]
    if rep.get("per_match_min") and rep.get("per_match_from"):
        e.update(per_match_min=rep["per_match_min"], per_match_from=rep["per_match_from"])
    if not r["joined_at"]:
        left = (r["key_expires"] or 0) - now
        e.update(state="offline", waiting_key=True, last_seen=None, line="Not connected yet: run the install line with its key on "
                 "that computer" if left > 0 else "Not connected, and its key has expired: make a new key")
        return e
    age = now - at if at else None
    if state == "off" and not e["now"] and at == r["last_seen"]:     # its last word: it says nothing more until it helps again
        e.update(state="paused", line="Helping is switched off on that computer")
    elif age is None or age >= J.GONE_S:
        e.update(state="offline", now=[], line=f"No word for {_ago(age)}: asleep, offline or switched off" if age is not None else
                 "Not heard from yet")
        if nows:
            e["line"] += f". {nows[0]['label']} goes to another machine in {_ago(max(60, J.claim_limit(nows[0]['by']) - age))}"
    elif age >= J.QUIET_S:
        e.update(state="attention", line=f"No word for {_ago(age)}: asleep or offline?")
    elif e["now"]:
        e.update(state="working", line=f"Tracking {nows[0]['label']}{_pct(nows[0]['progress'])}" if nows else "Recording a livestream")
        if r["paused"]: e["line"] += ". Paused: takes no new match after this"
    elif r["paused"]:
        e.update(state="paused", line="Paused here: takes no new match")
    elif state in ATTENTION:
        e.update(state="attention", line=ATTENTION[state], report_line=rep.get("line"))
    elif all_paused:
        e.update(state="paused", line="Waits: processing is paused on the server")
    elif state in STATE_LINE:
        e.update(state="working", line=STATE_LINE[state], report_line=rep.get("line") if state in SELF_WORK else None)
    return e


def _own(c, claims, videos, all_paused):
    """This server's machines: the worker, one per graphics card, the recorder."""
    J, now, off = _jobs(), c["now"], paused_here()
    ws = J._dict(J._read(os.path.join(cfg.DATA, "worker-status.json"), 20000))
    log = c["logs"].get("worker")
    at = max(J._num(ws.get("at")) or 0, (log or {}).get("_at") or 0) or None
    tracks = ws.get("tracks_here") is not False
    doing = J._text((log or {}).get("doing")) or ""
    mine = claims.get("server", [])
    s = _entry("server", "server", "This server", last_seen=at, paused="server" in off, log_role="worker" if log else None,
               now=[_now(x) for x in mine] + [dict(event=v["ev"], match=None, label=J.VIDEO_KIND.get(v["kind"], "Video set-up"),
                                                   stage=None, progress=None, since=v["since"]) for v in videos],
               can=dict(pause=True, rename=False, remove=False, priority=False, log=bool(log)))
    s["tracks"] = tracks and not s["paused"]
    cards = J.cards(log or {})
    if len(cards) == 1: s["gpu"] = J.gpu_name(cards[0]["name"])
    ws1 = workerstatus.processing_state(now)["worker"]       # the same sentence as on every other page
    if ws1["state"] in ("never", "stopped", "starting"):
        s.update(state="offline", now=[], tracks=False, line=ws1["line"], starting=ws1["state"] == "starting")
    elif s["now"]:
        s.update(state="working", line=f"Tracking {mine[0]['label']}" if mine else s["now"][0]["label"])
    elif doing and not doing.startswith(("waiting", "polling")):
        s.update(state="working", line="Updating the pages" if doing.startswith("building the site") else "Working")
    elif all_paused:
        s.update(state="paused", line="Processing is paused")
    elif s["paused"]:
        s.update(state="paused", line="Paused: leaves the tracking to the other machines, still updates the pages")
    elif not tracks:
        s["line"] = "Updates the pages; " + ("this server's graphics cards do the tracking" if c["procs"] else "tracks no matches itself")
    out = [s]

    tags = {}
    for d in c["procs"].values(): tags.setdefault(d["_tag"], []).append(d)
    for tag, ds in sorted(tags.items()):
        ds.sort(key=lambda d: -d["_at"])
        up = [d for d in ds if d["_alive"]]
        d = (up or ds)[0]
        mine = claims.get("gpu-" + tag, []) if up else []
        _, gname = J.card(tag, d, d["_log"])
        role = "processor-" + (J._text(d.get("id"), 80) or "")
        g = _entry("gpu-" + tag, "gpu", d["_name"], now=[_now(x) for x in mine], gpu=gname, last_seen=d["_at"], paused=tag in off,
                   log_role=role if d["_log"] else None, can=dict(pause=True, rename=False, remove=False, priority=False, log=bool(d["_log"])))
        note = J._text(d.get("note")) or ""
        if not up:
            g.update(state="offline", line=f"Stopped: no word for {_ago(now - d['_at'])}")
        elif mine:
            g.update(state="working", line="Tracking " + " and ".join(x["label"] for x in mine[:4]))
        elif all_paused or g["paused"]:
            g.update(state="paused", line="Paused here: takes no new match" if g["paused"] else "Processing is paused")
        elif all(x.get("state") == "unhealthy" for x in up):
            g.update(state="attention", line="Stopped for a while after failed matches", last_error=note or None)
        elif note.startswith("no detector model"):
            g.update(state="attention", line=NO_MODEL)
        elif note.startswith("no events"):
            g["line"] = "No competition is followed yet"
        out.append(g)

    log = c["logs"].get("recorder")
    at = max(c["recorder_at"] or 0, (log or {}).get("_at") or 0) or None
    if at:
        rec = c["recording"]
        r = _entry("recorder", "recorder", "This server, livestream recorder", mode="clip", last_seen=at, line="Ready: no livestream to record right now",
                   log_role="recorder" if log else None, can=dict(pause=False, rename=False, remove=False, priority=False, log=bool(log)),
                   now=[dict(event=x["ev"], match=None, label="Livestream" + (f" ({x['source']})" if x["source"] else ""), stage="recording",
                             progress=None, since=x["since"]) for x in rec])
        if now - at >= J.PROC_ALIVE_S:
            r.update(state="offline", now=[], line=f"Not running: no word for {_ago(now - at)}")
        elif rec:
            r.update(state="working", line="Recording " + " and ".join(c["names"].get(x["ev"], x["ev"]) for x in rec[:3]))
        out.append(r)
    return out


NO_MODEL = "Waits for the tracking model"
REASON = {"queued": "Ready to track", "retry": "Failed once: tried again soon", "video": "No match video yet", "stream": "Waiting for the livestream clip",
          "setup": "The video isn't set up yet", "model": "Waiting for the tracking model", "failed": "Tracking failed: machines gave up"}


def _takers(machines):
    """Who takes a match now -> (names of this server's own machines, names of other computers: those need its livestream)."""
    on = [m for m in machines if m["state"] in ("working", "idle") and not m["paused"] and m["mode"] == "track"]
    return ([m["name"] for m in on if m["kind"] == "gpu" or (m["kind"] == "server" and m["tracks"])],
            [m["name"] for m in on if m["kind"] == "client"])


SETTLE_S = 150          # the worker takes over from a graphics card that stopped or was paused within a pass; tracks_here is old until then


def trackers(db) -> tuple:
    """For server/readiness.py, while the server's tracker runs -> (*_takers(), settling: the tracker is about to take over)."""
    J, off = _jobs(), paused_here()
    if "server" not in off and J._dict(J._read(os.path.join(cfg.DATA, "worker-status.json"), 20000)).get("tracks_here") is not False:
        return ["This server"], [], False
    c, ms, _, _ = _all(db)
    here, away = _takers(ms)
    here = here or [m["name"] for m in ms if m["line"] == NO_MODEL and not m["paused"]]       # (the missing file is a check of its own)
    try:
        at = os.path.getmtime(_conf_path())
    except OSError:
        at = 0
    at = max([at] + [m["last_seen"] + J.PROC_ALIVE_S for m in ms if m["kind"] == "gpu" and m["state"] == "offline"])
    return here, away, "server" not in off and c["now"] - at < SETTLE_S


def _queue(c, machines, paused):
    """What waits, grouped by why, with the machines that can take it (names, only ones that are on)."""
    J = _jobs()
    here, away = _takers(machines)
    groups, order = {}, []
    for r in c["rows"]:
        if r["claimed"]: continue
        ready = r["wait"] in J.TRACKABLE
        anyone = ready and r["live_ready"] and r["client_fails"] < J.MAX_FAILS
        reason = REASON.get(r["wait"], "Waiting")
        if ready and not anyone:
            reason += "" if r["live_ready"] is None else ", by this server only (" + (    # None: rows from an older worker
                "it failed on the other computers)" if r["live_ready"] else "no livestream clip to hand to other computers)")
        elif not ready and r["note"]:
            reason = r["note"][0].upper() + r["note"][1:]
        k = (r["ev"], r["wait"], reason)
        if k not in groups:
            groups[k] = dict(event=r["ev"], reason=reason, code=r["wait"], n=0, matches=[],
                             takers=(here + away if anyone else here) if ready and not paused["on"] else [],
                             fix={"text": "Set up the video", "href": f"#/{r['ev']}/sources"} if r["wait"] == "setup" else None)
            order.append(k)
        g = groups[k]
        g["n"] += 1
        if len(g["matches"]) < J.MATCHES_MAX: g["matches"].append(dict(key=r["key"], label=r["label"]))
    gs = sorted((groups[k] for k in order), key=lambda g: g["code"] not in J.TRACKABLE)     # (stable: tracking order inside)
    ready = sum(g["n"] for g in gs if g["code"] in J.TRACKABLE)
    total = sum(g["n"] for g in gs)
    server = machines[0]
    line = ("Can't tell what waits yet: this server's tracker is starting" if server.get("starting") and not gs else
            "Can't tell what waits: this server's tracker isn't running" if server["state"] == "offline" and not gs else
            f"{ready} ready to track, held by the pause" if paused["on"] and ready else
            f"{ready} ready to track once this server's tracker has started" if ready and server.get("starting") else
            f"{ready} ready to track, but no machine is on that can take them" if ready and not any(g["takers"] for g in gs) else
            f"{ready} ready to track" if ready else f"Nothing is ready to track; {total} still wait for something" if total else
            "Nothing waits: every played match with video is tracked" if any(c["tracked"].values()) else "Nothing waits yet")
    return dict(total=total, line=line, groups=gs)


def _all(db):
    """-> (what is going on: jobs.collect(), every machine, the pause of all processing, the Clients' rows)."""
    J = _jobs()
    c = J.collect(db)
    now, rows = c["now"], c["clients"]
    claims, streams = {}, {}
    extra = {}                                           # holders without a row (the ssh helper): listed while they hold something
    for src, dst in ((c["claims"], claims), (c["streams"], streams)):
        for x in src:
            _, kind, label, mid = J.owner(x["by"], c["procs"], rows)
            dst.setdefault(mid, []).append(x)
            if mid.startswith(("helper:", "client:")): extra[mid] = label
    paused = server_paused(db)
    ms = _own(c, claims, c["videos"], paused["on"])
    for r in sorted(rows.values(), key=lambda r: (RANKS[r["priority"]], name_of(r).lower(), r["id"])):
        if r["removed_at"] or (not r["added"] and now - (r["last_seen"] or 0) > HIDE_S): continue
        mid = f"m{r['id']}"
        ms.append(_client(r, c, claims.get(mid, []), streams.get(mid, []), paused["on"]))
    for mid, label in extra.items():
        xs = claims.get(mid, []) + streams.get(mid, [])
        ms.append(_entry(mid, "client", label, state="working", now=[_now(x) for x in claims.get(mid, [])], last_seen=max(x["at"] for x in xs),
                         line=f"Tracking {xs[0].get('label') or 'a stream'}"))
    return c, ms, paused, rows


def snapshot(db, admin: bool) -> dict:
    J = _jobs()
    c, ms, paused, rows = _all(db)
    now = c["now"]
    # ---- who did what: minutes per match (measured, median of the last ten), matches today, recent list
    names = {m["id"]: m["name"] for m in ms}
    names.update({f"m{r['id']}": name_of(r) for r in rows.values()})
    tags = {d["_tag"] for d in c["procs"].values()}
    day, took, today, recent = _day_start(c), {}, {}, []
    for x in J.finished(c):
        t, by = x["machine"], x["by"] or ""
        mid = t if t and MID_RE.match(t) else "server" if t == "server" else f"gpu-{t}" if t else \
            f"m{rows[by]['id']}" if by in rows else None
        if not x["ok"]: continue
        if x["took_s"]: took.setdefault(mid, []).append(x["took_s"])
        if x["at"] >= day: today[mid] = today.get(mid, 0) + 1
        if len(recent) < J.RECENT:
            who = names.get(mid) or (f"This server, {t}" if t and t not in tags else None)
            recent.append(dict(event=x["ev"], match=x["key"], label=x["label"], by=who, took_s=x["took_s"], at=x["at"], media=False))
    videos = [os.path.join(cfg.MEDIA, x["event"], f"{x['match']}.mp4") for x in recent]
    kept = mediadisk.look(("recent",), lambda: {p for p in videos if os.path.isfile(p)}, set())
    for x, p in zip(recent, videos): x["media"] = p in kept
    for m in ms:
        m["done_today"] = today.get(m["id"], 0)
        if took.get(m["id"]):
            m.update(per_match_min=round(statistics.median(took[m["id"]][:10]) / 60, 1), per_match_from="measured")
    queue = _queue(c, ms, paused)
    fails = []
    for ev in c["followed"]:
        st = c["status"][ev]
        for key in sorted(set(c["fails"][ev]) | {k for k, s in st.items() if s.get("state") == "failed"}):
            f, s = c["fails"][ev].get(key, []), st.get(key) or {}
            gave_up = s.get("state") == "failed"
            if key in c["tracked"][ev] or not (gave_up or len(f) >= J.MAX_FAILS): continue
            why = J._text(s.get("error") or s.get("note"), 300) if gave_up else J._text(f[-1].get("reason"), 300)
            fails.append(dict(event=ev, match=key, label=J._label(key), reason=why or "no reason given",
                              n=len(f) + (int(J._num(s.get("attempts")) or 1) if gave_up else 0)))
    for m in ms:
        m.pop("tracks", None); m.pop("starting", None)
        own = m.pop("report_line", None)
        if admin:
            if own: m["line"] = own                      # its own words say what to do there
        else:
            for k in ("last_error", "version", "log_role", "platform"): m.pop(k, None)
            m["can"] = {k: False for k in m["can"]}
    if not admin:
        for f in fails: f.pop("reason")
    return dict(now=now, machines=ms, queue=queue, recent=recent, failures=fails, paused=paused)


@router.get("/machines", summary="Every machine that tracks or records, what waits and what finished")
def get_machines(user: User = Depends(require_role("viewer")), db=Depends(DB.get_db)):
    return snapshot(db, user.can("admin"))


# ------------------------------------------------------------------ add / change / remove (admin)
class MachineIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(max_length=200, description="what the page calls it, e.g. Sam's laptop")


class KeyOut(BaseModel):
    id: str
    name: str
    key: str = Field(description="shown once, works once: M-XXXX-XXXX-XXXX-XXXX")
    expires_at: float


def _row(db, mid) -> dict:
    m = MID_RE.match(mid)
    r = db.execute("SELECT * FROM machines WHERE id=? AND removed_at IS NULL", (int(m.group(1)),)).fetchone() if m else None
    if not r:
        raise HTTPException(404, "no such machine")
    return dict(r)


def _new_key():
    key = "M-" + new_connect_key()
    return key, _key_hash(key), time.time() + KEY_DAYS * 86400


def _key_hash(s) -> str | None:
    s = "".join(str(s or "")[:200].split()).upper()
    k = normalize_connect_key(s[2:]) if s.startswith("M-") else None
    return token_hash("M-" + k) if k else None


@router.post("/machines", status_code=201, response_model=KeyOut, summary="Add a computer: a one-time machine key (admin)")
def add_machine(body: MachineIn, request: Request, user: User = Depends(require_role("admin")), db=Depends(DB.get_db)):
    name = _admin_name(body.name)
    key, kh, exp = _new_key()
    with DB.tx(db):
        i = db.execute("INSERT INTO machines(name,added,key_hash,key_expires,created_at,created_by) VALUES(?,1,?,?,?,?)",
                       (name, kh, exp, time.time(), user.id)).lastrowid
        db.execute("UPDATE machines SET owner=? WHERE id=?", (f"app-m{i}", i))
        audit.record(db, request, user, "machines.add", f"machine:m{i}", after={"name": name, "key_expires_at": exp})
    return KeyOut(id=f"m{i}", name=name, key=key, expires_at=exp)


@router.post("/machines/{mid}/key", status_code=201, response_model=KeyOut,
             summary="A new one-time key for a computer (admin; replaces its unused one)")
def new_machine_key(mid: str, request: Request, user: User = Depends(require_role("admin")), db=Depends(DB.get_db)):
    key, kh, exp = _new_key()
    with DB.tx(db):
        r = _row(db, mid)
        db.execute("UPDATE machines SET key_hash=?, key_expires=?, key_used_at=NULL WHERE id=?", (kh, exp, r["id"]))
        audit.record(db, request, user, "machines.key", f"machine:{mid}", after={"name": name_of(r), "key_expires_at": exp})
    return KeyOut(id=mid, name=name_of(r), key=key, expires_at=exp)


class MachinePatch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    paused: bool | None = None
    name: str | None = Field(None, max_length=200)
    priority: str | None = Field(None, pattern="^(first|normal|last)$", description="who gets the next ready match")


@router.patch("/machines/{mid}", summary="Pause, rename or prioritise a machine (admin) -> its entry of GET /machines")
def patch_machine(mid: str, body: MachinePatch, request: Request, user: User = Depends(require_role("admin")),
                  db=Depends(DB.get_db)):
    ch = body.model_dump(exclude_none=True)
    if not ch:
        raise HTTPException(422, "nothing to change")
    if "name" in ch: ch["name"] = _admin_name(ch["name"])
    if MID_RE.match(mid):
        with DB.tx(db):
            r = _row(db, mid)
            before = {k: bool(r[k]) if k == "paused" else r[k] for k in ch}
            db.execute(f"UPDATE machines SET {', '.join(k + '=?' for k in ch)} WHERE id=?", (*ch.values(), r["id"]))
            audit.record(db, request, user, "machines.update", f"machine:{mid}", before=dict(before, machine=name_of(r)), after=ch)
    else:
        g = GPU_RE.match(mid)
        tag = "server" if mid == "server" else g.group(1) if g else None
        known = tag and (tag == "server" or tag in paused_here() or any(m["id"] == mid for m in snapshot(db, True)["machines"]))
        if not known:
            raise HTTPException(404, "no such machine" if mid != "recorder" else "the recorder can't be paused here: turn the livestream "
                                                                                "off in Video setup")
        if set(ch) - {"paused"}:
            raise HTTPException(422, "this server's own machines can only be paused")
        with _lock:
            off = paused_here()
            was = tag in off
            off = off | {tag} if ch["paused"] else off - {tag}
            atomic_write_json(_conf_path(), {"paused": sorted(off)})
        with DB.tx(db):
            audit.record(db, request, user, "machines.update", f"machine:{mid}", before={"paused": was}, after=ch)
    return next((m for m in snapshot(db, True)["machines"] if m["id"] == mid), {"id": mid, **ch})


@router.delete("/machines/{mid}", status_code=204, summary="Remove a computer: its token ends now, its matches are free (admin)")
def remove_machine(mid: str, request: Request, user: User = Depends(require_role("admin")), db=Depends(DB.get_db)):
    if not MID_RE.match(mid):
        raise HTTPException(422, "only computers that were added can be removed; this server's own machines can be paused")
    with DB.tx(db):
        r = _row(db, mid)
        db.execute("UPDATE machines SET removed_at=?, token_hash=NULL, key_hash=NULL, report=NULL WHERE id=?", (time.time(), r["id"]))
        audit.record(db, request, user, "machines.remove", f"machine:{mid}", before={"name": name_of(r)})
    _idle.pop(r["id"], None)
    from . import processing                             # (it imports this module)
    processing.drop_all(db, r["owner"])


# ------------------------------------------------------------------ the order + second chances (admin)
class NextIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    event: str = Field(max_length=24)
    match: str = Field(max_length=40)


def _known_match(db, ev, key):
    m = MATCH_RE.match(key)
    if not EVENT_RE.match(ev) or not m or m.group(1) != ev:
        raise HTTPException(422, "bad match (expected e.g. 2026wasam and 2026wasam_qm12)")
    if not db.execute("SELECT 1 FROM events WHERE key=?", (ev,)).fetchone():
        raise HTTPException(404, "that competition isn't followed")
    if os.path.exists(os.path.join(cfg.DATA, "events", ev, "matches", f"{key}.json")):
        raise HTTPException(409, "that match is already tracked")


@router.put("/machines/next", summary="Track this match next (admin)")
def track_next(body: NextIn, request: Request, user: User = Depends(require_role("admin")), db=Depends(DB.get_db)):
    ev, key = body.event, body.match
    _known_match(db, ev, key)
    J = _jobs()
    if J.CL is None:
        raise HTTPException(503, "match processing is not installed in this API image (needs live/claims.py)")
    rows = {r["key"]: r for r in J._site_rows(ev)}
    if key not in rows:
        raise HTTPException(404, "no such match in this competition")
    tracked = {n[:-5] for n in J._names(os.path.join(cfg.DATA, "events", ev, "matches"), limit=2000)}
    with _lock:
        order = J.CL.put_first(cfg.DATA, ev, key, drop=tracked)
    with DB.tx(db):
        audit.record(db, request, user, "machines.next", f"{ev}/{key}", ev)
    w = rows[key].get("wait")
    note = None if not w or w in J.TRACKABLE else "First in line, but it can't start yet: " + (
        "it hasn't been played" if w in J.SETTLED else REASON.get(w, "it waits for something").lower())
    return {"ok": True, "event": ev, "match": key, "order": order[:20], "note": note}


@router.delete("/machines/failures/{ev}/{match}", status_code=204, summary="Let the machines try a match again (admin)")
def forget_failures(ev: str, match: str, request: Request, user: User = Depends(require_role("admin")), db=Depends(DB.get_db)):
    _known_match(db, ev, match)
    from . import processing
    J = _jobs()
    n = len(processing._failures(ev).get(match) or [])
    processing._clear_failures(ev, match)
    st = J._dict(J._status(ev).get(match))
    if st.get("state") in ("failed", "error"):           # the worker's own verdict: a newer entry replaces it (load_status)
        atomic_write_json(os.path.join(cfg.DATA, "events", ev, "proc_status", f"{match}.json"),
                          {"state": "pending", "attempts": 0, "at": time.time()})
    elif not n:
        raise HTTPException(404, "nothing failed on that match")
    with DB.tx(db):
        audit.record(db, request, user, "machines.retry", f"{ev}/{match}", ev, before={"failures": n, "state": st.get("state")})


# ------------------------------------------------------------------ joining + checking in
class JoinIn(BaseModel):
    model_config = ConfigDict(extra="ignore")
    key: str = Field("", max_length=200)
    name: str | None = Field(None, max_length=200, description="the computer's own name")
    platform: str | None = Field(None, max_length=200)
    client_version: str | None = Field(None, max_length=200)


class JoinOut(BaseModel):
    machine_id: str
    token: str = Field(description="csm_...: send as Authorization: Bearer on /processing/* and /machines/checkin")
    name: str


def _line(s, n):
    """One line of plain text from a machine: printable, clipped."""
    s = "".join(ch if ch.isprintable() else " " for ch in s[:4 * n]) if isinstance(s, str) else ""
    return re.sub(r"\s+", " ", s).strip()[:n] or None


@router.post("/machines/join", response_model=JoinOut, summary="Spend a one-time machine key -> the machine's token (public, rate-limited)")
def join(body: JoinIn, request: Request, db=Depends(DB.get_db)):
    ip, now = client_ip(request), time.time()
    wait = login_limiter.blocked(ip, "#machine")
    if wait:
        raise HTTPException(429, "too many wrong keys, try again later", headers={"Retry-After": str(wait)})
    kh, tok = _key_hash(body.key), "csm_" + new_token()
    with DB.tx(db):                                      # BEGIN IMMEDIATE: of two joins with one key the second sees it used
        r = db.execute("SELECT * FROM machines WHERE key_hash=?", (kh,)).fetchone() if kh else None
        why = ("malformed" if not kh else "unknown" if not r or not consteq(r["key_hash"], kh) else "removed" if r["removed_at"] else
               "used" if r["key_used_at"] is not None else "expired" if (r["key_expires"] or 0) <= now else None)
        if not why:
            r = dict(r, host=clean_name(body.name) or r["host"])
            db.execute("UPDATE machines SET token_hash=?, key_used_at=?, joined_at=?, last_seen=?, host=?, platform=?, version=?, "
                       "report=NULL WHERE id=?", (token_hash(tok), now, now, now, r["host"], _line(body.platform, 80),
                                                  _line(body.client_version, 40), r["id"]))
            who = Who(machine=r)
            audit.record(db, request, None, "machines.join", f"machine:m{r['id']}", actor=who.actor(),
                         after={"name": name_of(r), "computer": r["host"], "platform": _line(body.platform, 80)})
    if why:
        login_limiter.fail(ip, "#machine")
        audit.record(db, request, None, "machines.join_failed", f"machine:m{r['id']}" if r else None, after={"reason": why},
                     actor=Who(machine=dict(r)).actor() if r else None)
        raise HTTPException(401, KEY_INVALID)
    login_limiter.success(ip, "#machine")
    return JoinOut(machine_id=f"m{r['id']}", token=tok, name=name_of(r))


class CheckinIn(BaseModel):
    """Lenient on purpose: a newer Client may say more, and long text is clipped, not refused."""
    model_config = ConfigDict(extra="ignore")
    processor: str = Field(pattern=r"^[A-Za-z0-9][A-Za-z0-9._-]{0,47}$")
    name: str | None = None
    mode: str | None = None
    state: str | None = None
    line: str | None = None
    gpu: dict | None = None
    per_match_min: float | None = Field(None, ge=0, le=100000)
    per_match_from: str | None = None
    done: int | None = Field(None, ge=0, le=10**9)
    failed: int | None = Field(None, ge=0, le=10**9)
    current: dict | None = None
    client_version: str | None = None
    platform: str | None = None
    last_error: str | None = None
    free_gb: float | None = Field(None, ge=0, le=10**9)


def _report(b: CheckinIn) -> dict:
    g, c = b.gpu or {}, b.current or {}
    key, stage, prog = c.get("match"), c.get("stage"), c.get("progress")
    good = isinstance(prog, (int, float)) and not isinstance(prog, bool) and 0 <= prog <= 1
    mem = g.get("mem_mb")
    ok_mem = isinstance(mem, (int, float)) and not isinstance(mem, bool) and 0 < mem < 1e8
    return {"mode": "clip" if b.mode in ("clip", "record", "recording") else "track", "line": _line(b.line, 200),
            "state": b.state if b.state and STAGE_RE.match(b.state) else None, "at": time.time(),
            "current": {"match": key, "stage": stage if isinstance(stage, str) and STAGE_RE.match(stage) else None,
                        "progress": float(prog) if good else None} if isinstance(key, str) and MATCH_RE.match(key) else None,
            "gpu": {"name": _line(g.get("name"), 60), "kind": _line(g.get("kind"), 20), "mem_mb": mem if ok_mem else None} if g else None,
            "per_match_min": round(b.per_match_min, 1) if b.per_match_min else None,
            "per_match_from": None if not b.per_match_min else "measured" if b.per_match_from == "measured" else "estimate",
            "done": b.done, "failed": b.failed, "last_error": _line(b.last_error, 300), "free_gb": b.free_gb}


@router.post("/machines/checkin", summary="A computer says how it is (machine token or admin session; every interval_s)")
def checkin(body: CheckinIn, request: Request, who: Who = Depends(require_processor), db=Depends(DB.get_db)):
    request.state.audited = True                         # twice a minute per machine: not worth an entry
    r = seen(db, who, body.processor)
    if not r["removed_at"]:
        host = clean_name(body.name) or r["host"]
        db.execute("UPDATE machines SET last_seen=?, host=?, platform=?, version=?, report=? WHERE id=? AND removed_at IS NULL",
                   (time.time(), host, _line(body.platform, 80), _line(body.client_version, 40),
                    json.dumps(_report(body), separators=(",", ":")), r["id"]))
        r["host"] = host
    off = server_paused(db)["on"]
    return {"id": f"m{r['id']}", "name": name_of(r), "paused": bool(r["paused"] or r["removed_at"]), "server_paused": off,
            "why": stop_why(db, r), "priority": r["priority"], "interval_s": CHECKIN_S,
            "addresses": known_addresses(db)}            # (a computer that joined with a key can't ask GET /addresses)
