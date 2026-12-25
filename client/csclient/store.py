"""Durable local state: config, server session (0600), outbox + GET cache (sqlite), per-event sync state."""
import ipaddress
import json
import logging
import os
import re
import secrets
import sqlite3
import threading
import time
import uuid
from urllib.parse import urlsplit

from .util import disk_full, ensure_dir, read_json, write_json

log = logging.getLogger("cyberscout.store")
MEDIA_MODES = ("none", "proxy", "full")
PICKLIST_RE = re.compile(r"^/app/v1/events/[^/?#]+/picklists/[^/?#]+$")
NOTES_RE = re.compile(r"^/app/v1/events/[^/?#]+/notes$")


def _json_obj(b):
    try:
        d = json.loads(bytes(b or b"").decode("utf-8"))
    except (ValueError, UnicodeDecodeError):
        return None
    return d if isinstance(d, dict) else None


def picklist_own(d):
    """What a picklist decides as a whole (stars, do-not-pick, order, weights; taken marks and tiers merge team by team):
    the same list as server/routers/scouting.py _pl_list."""
    d = d if isinstance(d, dict) else {}
    return set(d.get("stars") or []), set(d.get("dnp") or []), d.get("order") or [], d.get("weights") or {}


def merge_marks(base, mine, cur) -> dict:
    """server/routers/scouting.py merge_marks: what `mine` changed since `base`, applied to `cur`."""
    out = {}
    if "taken" in mine or "taken" in cur:
        b, c = base.get("taken") or [], cur.get("taken") or []
        m = mine["taken"] if mine.get("taken") is not None else b
        out["taken"] = [t for t in c if t in m or t not in b] + [t for t in m if t not in b and t not in c]
    if "tiers" in mine or "tiers" in cur:
        b, c = base.get("tiers") or {}, cur.get("tiers") or {}
        m = mine["tiers"] if mine.get("tiers") is not None else b
        new = {t: m[t] if t in m and m[t] != b.get(t) else c.get(t) for t in {**c, **m} if t in m or t not in b}
        out["tiers"] = {t: v for t, v in new.items() if v}
    return out


def after_save(later, sent, got) -> dict:
    """The body of a picklist save made on top of the save `sent`, whose answer `got` it didn't know (CLIENT-2, CL-3), so
    that the server compares it with what it was made from:
    - its marks with the marks `sent` left (else taking back a mark made in `sent` would look like no change at all);
    - its list with the version `sent` created, if that is the list as it was sent.  If the server put it together with
      someone else's list, the later save doesn't know theirs and would undo it without a word: it keeps its base.
    (The web app's own outbox, web/sync.js, needs none of this: it keeps the steps of a save and redoes them on the newest list.)"""
    d, was = dict(later), later.get("base_marks")
    if not isinstance(got.get("version"), int) or (d.get("base_version") or 0) >= got["version"]:
        return d                                   # (made after the answer)
    if isinstance(was, dict) and isinstance(sent.get("data"), dict):
        d["base_marks"] = merge_marks(sent.get("base_marks") or was, sent["data"], was)
    if d.get("base_version") == sent.get("base_version") and picklist_own(got.get("data")) == picklist_own(sent.get("data")):
        d["base_version"] = got["version"]
    return d


def normalize_server(url) -> str:
    """'scout.example.org' -> 'https://scout.example.org'; strips the path; rejects credentials / odd schemes."""
    if not isinstance(url, str):
        raise ValueError("server address must be text")
    url = url.strip()
    if not url:
        raise ValueError("server address is empty")
    if "://" not in url:
        url = "https://" + url
    u = urlsplit(url)
    if u.scheme not in ("http", "https"):
        raise ValueError("server address must start with http:// or https://")
    if not u.hostname or re.search(r"\s", u.netloc):
        raise ValueError("server address has no host name")
    if u.username or u.password:
        raise ValueError("server address must not contain a user name or password")
    if u.path not in ("", "/") or u.query or u.fragment:
        raise ValueError("use just the server address (e.g. https://scout.example.org), without a path")
    try:
        port = u.port
    except ValueError:
        raise ValueError("bad port in server address")
    host = u.hostname if ":" not in u.hostname else "[" + u.hostname + "]"
    return f"{u.scheme}://{host}" + (f":{port}" if port else "")


def guess_server(addr) -> str:
    """normalize_server for an address out of a key: without a scheme a bare IP address (or localhost) means http
    (a server on the team's network), a name https.  The web app's Connect page reads keys the same way."""
    a = addr.strip() if isinstance(addr, str) else addr
    if isinstance(a, str) and a and "://" not in a:
        host = urlsplit("//" + a).hostname or ""
        try:
            ipaddress.ip_address(host)
            local = True
        except ValueError:
            local = host == "localhost"
        a = ("http://" if local else "https://") + a
    return normalize_server(a)


class Config:
    """config.json (0600): server, media mode, followed events, intervals, per-install secrets."""
    DEFAULTS = {"server": None, "media": "none", "events": None, "interval": 60, "probe_interval": 15,
                "ca_file": None, "alt_servers": [],
                "learned_servers": [],             # alt_servers the server told us about (sync.py learn_addresses)
                # processor mode (csclient/processor.py): on/off, the processing Python, events, claim owner id
                "process": False, "process_python": None, "process_events": None, "process_id": None,
                "process_warn_mb": 0, "process_mode": "auto", "process_allow_slow": False,
                "process_autosetup": False}        # Start helping / --join: install what is missing by itself
    VERSION = 2

    def __init__(self, data_dir: str):
        self.path = os.path.join(data_dir, "config.json")
        self.lock = threading.RLock()
        d = read_json(self.path, {}) or {}
        self.data = dict(self.DEFAULTS)
        self.data.update({k: v for k, v in d.items()})
        changed = self._migrate(d)
        for k in ("token", "local_csrf"):          # per-install random secrets (control-API cookie, page CSRF)
            if not isinstance(self.data.get(k), str) or len(self.data[k]) < 32:
                self.data[k] = secrets.token_urlsafe(32)
                changed = True
        if changed or not os.path.exists(self.path):
            self.save()

    def _migrate(self, d):
        """save() writes every default, so an old default sits in config.json like a choice.  Version 2: "ask before a
        clip over 100 MB" was one (every match clip is bigger, so a helper parked itself on its first match), and
        "track" (now: automatic) where helping was never switched on."""
        if self.data.get("v") == self.VERSION:
            return False
        if d.get("process_warn_mb") == 100:
            self.data["process_warn_mb"] = 0
        if d.get("process_mode") == "track" and not d.get("process"):
            self.data["process_mode"] = "auto"
        self.data["v"] = self.VERSION
        return True

    def __getitem__(self, k):
        with self.lock:
            return self.data.get(k)

    def get(self, k, default=None):
        with self.lock:
            return self.data.get(k, default)

    def save(self):
        with self.lock:
            write_json(self.path, self.data, mode=0o600)

    def update(self, **kv):
        with self.lock:
            was = dict(self.data)
            self.data.update(kv)
            try:
                self.save()
            except OSError:                        # (a full disk: a setting that isn't kept isn't used either)
                self.data = was
                raise

    def public(self) -> dict:
        with self.lock:
            return {k: self.data.get(k) for k in ("server", "alt_servers", "media", "events", "interval")}


class SessionStore:
    """session.json (0600): the server's cookies + CSRF token + the last /session answer. Never sent to the page.
    local_user: who was signed in when the server ended the session (it ran out).  This computer's copy stays theirs
    to read, and what they change stays queued, until someone signs in or they sign out themselves."""

    def __init__(self, data_dir: str):
        self.path = os.path.join(data_dir, "session.json")
        self.lock = threading.RLock()
        self.d = read_json(self.path, {}) or {}
        self.d.setdefault("cookies", {})
        self.gen = 0            # bumped by every sign-in / sign-out / server change (see absorb_session_json)
        self.on_closed = None   # called when the server says the account was closed (the app drops its saved answers)

    def save(self):
        """A full disk doesn't stop a sign-in (it lasts until the Client restarts) or a sign-out (the old file goes)."""
        with self.lock:
            try:
                write_json(self.path, self.d, mode=0o600)
            except OSError as e:
                if not disk_full(e):
                    raise
                log.warning("the sign-in couldn't be saved: this computer's disk is full")
                old = (read_json(self.path, {}) or {}).get("cookies") or {}
                if old and old.get("cs_session") != self.d["cookies"].get("cs_session"):
                    os.remove(self.path)

    @property
    def server(self):
        return self.d.get("server")

    @property
    def user(self):
        s = self.d.get("session") or {}
        return s.get("user")

    @property
    def local_user(self):
        return None if self.user else self.d.get("local_user")

    @property
    def who(self):
        """Whose copy this is: the person signed in, or the one whose sign-in ran out.  What is changed here is theirs."""
        with self.lock:
            return self.user or self.local_user

    def credentials(self) -> dict:
        """{uid, cookie, csrf} of the person signed in now, from one moment: a queued change goes out with the cookies
        of the person who made it, whoever signs in meanwhile."""
        with self.lock:
            return {"uid": (self.user or {}).get("id"), "cookie": self.cookie_header(), "csrf": self.csrf}

    @property
    def csrf(self) -> str:
        # the server requires X-CSRF-Token == the cs_csrf cookie (== the session's token once signed in)
        return self.d["cookies"].get("cs_csrf") or self.d.get("csrf") or ""

    def cookie_header(self) -> str:
        with self.lock:
            return "; ".join(f"{k}={v}" for k, v in sorted(self.d["cookies"].items()) if v)

    def absorb_set_cookies(self, values, gen=None):
        """Apply Set-Cookie header values from the server to the jar (only the Cyber-Scout cookies). `gen`: as in
        absorb_session_json (an answer to a request sent before a sign-in/out must not change the new session's
        cookies, e.g. an anonymous GET /session handing out a fresh cs_csrf)."""
        changed = False
        with self.lock:
            if gen is not None and gen != self.gen:
                return False
            for sc in values or ():
                first, _, attrs = sc.partition(";")
                name, _, val = first.strip().partition("=")
                name = name.strip()
                if name not in ("cs_session", "cs_csrf"):
                    continue
                val = val.strip().strip('"')
                a = attrs.lower().replace(" ", "")
                expired = "max-age=0" in a or "max-age=-" in a or not val or "expires=thu,01jan1970" in a
                if expired:
                    if name in self.d["cookies"]:
                        self.d["cookies"].pop(name, None)
                        changed = True
                elif self.d["cookies"].get(name) != val:
                    self.d["cookies"][name] = val
                    changed = True
            if changed:
                self.save()
        return changed

    def absorb_session_json(self, body: dict, gen=None):
        """A SessionOut answer (session/login/setup/profile): remember user + csrf. `gen` = self.gen when the request
        was sent: a GET /session that started before a sign-in (e.g. a background sync's 401 check) and answers after
        it must not replace the new session with its older, signed-out view."""
        if not isinstance(body, dict) or "csrf" not in body:
            return
        with self.lock:
            if gen is not None and gen != self.gen:
                return
            self.gen += 1
            was = self.user
            self.d["session"] = body
            if body.get("user") or body.get("ended") == "disabled":      # (an account that is closed keeps nothing)
                self.d.pop("local_user", None)
            elif was:
                self.d["local_user"] = {k: was.get(k) for k in ("id", "username", "display_name", "role")}
            if body.get("csrf"):
                self.d["csrf"] = body["csrf"]
            self.save()
        if body.get("ended") == "disabled" and was and self.on_closed:
            self.on_closed()

    def signed_in(self, set_cookies, body):
        """The answer to a sign-in: cookies and person change together (credentials())."""
        with self.lock:
            self.absorb_set_cookies(set_cookies)
            self.absorb_session_json(body)

    def bump(self):
        """A sign-in is about to start: answers to requests sent before it (e.g. an anonymous GET /session handing out
        a fresh cs_csrf) must not touch the cookies it sets."""
        with self.lock:
            self.gen += 1

    def set_server(self, server):
        with self.lock:
            if self.d.get("server") != server:
                self.gen += 1
                self.d = {"server": server, "cookies": {}}
                self.save()

    def clear(self):
        with self.lock:
            self.gen += 1
            self.d = {"server": self.d.get("server"), "cookies": {}}
            self.save()


class LocalDB:
    """outbox + GET cache in one sqlite file (WAL, synchronous=FULL: a queued change survives a crash)."""

    def __init__(self, data_dir: str):
        self.path = os.path.join(data_dir, "client.sqlite3")
        self.lock = threading.RLock()
        self.db = sqlite3.connect(self.path, check_same_thread=False, isolation_level=None)
        try:
            os.chmod(self.path, 0o600)
        except OSError:
            pass
        self.db.row_factory = sqlite3.Row
        self.db.execute("PRAGMA journal_mode=WAL")
        self.db.execute("PRAGMA synchronous=FULL")
        self.db.executescript("""
        CREATE TABLE IF NOT EXISTS outbox(
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            key TEXT NOT NULL UNIQUE,
            method TEXT NOT NULL, path TEXT NOT NULL, ctype TEXT, body BLOB,
            created REAL NOT NULL, updated REAL,
            state TEXT NOT NULL DEFAULT 'queued',      -- queued | sending | sent | conflict | failed
            attempts INTEGER NOT NULL DEFAULT 0, status INTEGER, response BLOB, error TEXT, server TEXT,
            uid INTEGER, uname TEXT);                  -- who made it (their id and name on that server)
        CREATE TABLE IF NOT EXISTS getcache(
            path TEXT PRIMARY KEY, status INTEGER, ctype TEXT, body BLOB, stored REAL);
        """)
        if "uid" not in [r[1] for r in self.db.execute("PRAGMA table_info(outbox)")]:      # an older Client's file
            self.db.execute("ALTER TABLE outbox ADD COLUMN uid INTEGER")
            self.db.execute("ALTER TABLE outbox ADD COLUMN uname TEXT")
        if "follow" not in [r[1] for r in self.db.execute("PRAGMA table_info(outbox)")]:
            # {text} or {text: null}: a note was changed or deleted here while the server may have had it already: see amend()
            self.db.execute("ALTER TABLE outbox ADD COLUMN follow TEXT")
        self.cache_from = 0.0
        # a crash while sending: the request may or may not have reached the server -> resend with the same key
        self.db.execute("UPDATE outbox SET state='queued' WHERE state='sending'")

    # ---- outbox
    # Every row remembers the server it was written for and the person who made it: it is only ever sent there (CLIENT-24)
    # and only as that person (CL-1).  The others wait until the client points at that server, or that person signs in.
    @staticmethod
    def _mine(servers, uid):
        """SQL condition + args: rows `uid` made for one of `servers` (servers None: any server, anyone)."""
        if servers is None:
            return "1", ()
        servers = [s for s in servers if s]
        return (f"((server IS NULL OR server IN ({','.join('?' * len(servers)) or 'NULL'})) AND uid IS ?)",
                tuple(servers) + (uid,))

    def adopt(self, servers, who):
        """Rows an older Client left didn't say whose they are: the person signed in at the update, or the first to sign
        in after it, as that Client would have sent them."""
        cond, args = self._mine(servers, None)
        with self.lock:
            self.db.execute(f"UPDATE outbox SET uid=?, uname=? WHERE {cond}",
                            (who.get("id"), who.get("display_name")) + args)

    def enqueue(self, method, path, ctype, body: bytes, server, who, key=None) -> dict:
        """Queue a write `who` made -> {"id", "key", "merged"}. A picklist save replaces their still-unsent save of the
        same list that was based on the same version (only the newest list matters; one change to send, no conflict with
        ourselves, CLIENT-2). It keeps that row's place in the queue and takes the new request's key."""
        key, uid = key or str(uuid.uuid4()), who.get("id")
        with self.lock:
            new = _json_obj(body) if method == "PUT" and PICKLIST_RE.match(path) else None
            if new is not None:
                same = "method='PUT' AND path=? AND server IS ? AND uid IS ?"
                prev = self.db.execute(f"SELECT * FROM outbox WHERE state='queued' AND {same} ORDER BY id DESC LIMIT 1",
                                       (path, server, uid)).fetchone()
                old = _json_obj(prev["body"]) if prev is not None else None
                if old is not None and not prev["attempts"] and old.get("base_version") == new.get("base_version"):
                    n = self.db.execute("UPDATE outbox SET body=?, ctype=?, key=?, updated=?, error=NULL "
                                        "WHERE id=? AND state='queued' AND attempts=0",
                                        (body, ctype, key, time.time(), prev["id"])).rowcount
                    if n:
                        return {"id": prev["id"], "key": key, "merged": True}
                # saves that went out meanwhile, whose answers the page hadn't heard of
                for r in self.db.execute(f"SELECT * FROM outbox WHERE state='sent' AND {same} ORDER BY id",
                                         (path, server, uid)).fetchall():
                    new = after_save(new, _json_obj(r["body"]) or {}, _json_obj(r["response"]) or {})
                body = json.dumps(new).encode()
            cur = self.db.execute("INSERT INTO outbox(key,method,path,ctype,body,created,updated,server,uid,uname) "
                                  "VALUES(?,?,?,?,?,?,?,?,?,?)", (key, method, path, ctype, body, time.time(),
                                                                  time.time(), server, uid, who.get("display_name")))
            return {"id": cur.lastrowid, "key": key, "merged": False}

    def next_queued(self, servers=None, uid=None):
        cond, args = self._mine(servers, uid)
        with self.lock:
            return self.db.execute(f"SELECT * FROM outbox WHERE state='queued' AND {cond} ORDER BY id LIMIT 1",
                                   args).fetchone()

    def claim(self, oid):
        """queued -> sending, atomically (a picklist save merging into this row can't slip in between reading it and
        sending it) -> the row as it is now, or None if it isn't queued any more."""
        with self.lock:
            n = self.db.execute("UPDATE outbox SET state='sending', attempts=attempts+1, updated=? "
                                "WHERE id=? AND state='queued'", (time.time(), oid)).rowcount
            return self.db.execute("SELECT * FROM outbox WHERE id=?", (oid,)).fetchone() if n else None

    def accepted(self, row, status, response):
        """The server took `row`.  Their later queued saves of the same picklist were made on top of it: after_save().  One
        already tried gets a new Idempotency-Key when its body changes. -> saves changed"""
        n = 0
        with self.lock:
            self.set_state(row["id"], "sent", status=status, response=response)
            sent, got = _json_obj(row["body"]), _json_obj(response)
            then = _json_obj((self.get(row["id"]) or {"follow": None})["follow"])
            if then and got and isinstance(got.get("id"), int):
                gone = then.get("text") is None
                self.enqueue("DELETE" if gone else "PATCH", f"/app/v1/notes/{got['id']}", None if gone else "application/json",
                             b"" if gone else json.dumps(then).encode(), row["server"], {"id": row["uid"], "display_name": row["uname"]})
            if row["method"] != "PUT" or not PICKLIST_RE.match(row["path"]) or sent is None or got is None:
                return 0
            for r in self.db.execute("SELECT * FROM outbox WHERE state='queued' AND method='PUT' AND path=? AND id>? "
                                     "AND server IS ? AND uid IS ? ORDER BY id",
                                     (row["path"], row["id"], row["server"], row["uid"])).fetchall():
                d = _json_obj(r["body"])
                new = after_save(d, sent, got) if d is not None else None
                if new == d:
                    continue
                self.db.execute("UPDATE outbox SET body=?, key=?, updated=? WHERE id=?",
                                (json.dumps(new).encode(), str(uuid.uuid4()) if r["attempts"] else r["key"],
                                 time.time(), r["id"]))
                n += 1
        return n

    def set_state(self, oid, state, status=None, response=None, error=None, bump=False):
        with self.lock:
            self.db.execute("UPDATE outbox SET state=?, status=COALESCE(?,status), response=COALESCE(?,response), "
                            "error=?, updated=?, attempts=attempts+? WHERE id=?",
                            (state, status, response, error, time.time(), 1 if bump else 0, oid))

    def amend(self, oid, uid, text) -> bool:
        """A note `uid` wrote that still waits gets another text, or (None) goes.  If the server may have it already, the change to it
        is sent behind it, once its number is known.  False: it isn't here any more, it was sent."""
        with self.lock:
            r = self.get(oid)
            if r is None or r["state"] not in ("queued", "sending") or r["uid"] != uid or r["method"] != "POST" or not NOTES_RE.match(r["path"]):
                return False
            b = _json_obj(r["body"]) or {}
            if r["attempts"]:
                then = None if text == b.get("text") else json.dumps({"text": text}).encode()
                self.db.execute("UPDATE outbox SET follow=?, updated=? WHERE id=?", (then, time.time(), oid))
            elif text is None:
                self.db.execute("DELETE FROM outbox WHERE id=?", (oid,))
            else:
                self.db.execute("UPDATE outbox SET body=?, updated=? WHERE id=?", (json.dumps({**b, "text": text}).encode(), time.time(), oid))
            return True

    def refused(self, oid, status, response, error):
        """The server said no: it is kept as it was last written, or gone if it was deleted meanwhile."""
        with self.lock:
            r = self.get(oid)
            then = _json_obj(r["follow"]) if r is not None else None
            if then and then.get("text") is None:
                self.db.execute("DELETE FROM outbox WHERE id=?", (oid,))
                return
            if then:
                self.db.execute("UPDATE outbox SET body=?, follow=NULL WHERE id=?", (json.dumps({**(_json_obj(r["body"]) or {}), **then}).encode(), oid))
            self.set_state(oid, "failed", status=status, response=response, error=error)

    def get(self, oid):
        with self.lock:
            return self.db.execute("SELECT * FROM outbox WHERE id=?", (oid,)).fetchone()

    def delete(self, oid) -> bool:
        with self.lock:
            return self.db.execute("DELETE FROM outbox WHERE id=? AND state<>'sending'", (oid,)).rowcount > 0

    def count(self, *states, servers=None, uid=None) -> int:
        """Changes in one of `states`; `servers`: only those `uid` made for one of these addresses."""
        cond, args = self._mine(servers, uid)
        with self.lock:
            return self.db.execute(f"SELECT COUNT(*) FROM outbox WHERE state IN ({','.join('?' * len(states))}) "
                                   f"AND {cond}", states + args).fetchone()[0]

    def pending(self, servers=None, uid=None) -> int:
        """Changes not yet accepted by the server (queued or being sent right now)."""
        return self.count("queued", "sending", servers=servers, uid=uid)

    def waiting(self, servers, uid):
        """Changes that can't go out now -> (written for another server: {server: n}, made here by somebody else:
        [{name, n}]); they wait until the client points there again, or that person signs in."""
        held, others = {}, {}
        with self.lock:
            rows = self.db.execute("SELECT server, uid, uname, COUNT(*) n FROM outbox WHERE state IN ('queued','sending') "
                                   "GROUP BY server, uid").fetchall()
        for r in rows:
            if r["server"] and r["server"] not in servers:
                held[r["server"]] = held.get(r["server"], 0) + r["n"]
            elif r["uid"] != uid:
                others.setdefault(r["uid"], {"name": r["uname"], "n": 0})["n"] += r["n"]
        return held, list(others.values())

    def items(self, servers=None, uid=None):
        """What isn't accepted yet: `uid`'s changes for `servers`, and what is held for another server."""
        cond, args = self._mine(servers, uid)
        if servers is not None:
            cond += f" OR (server IS NOT NULL AND server NOT IN ({','.join('?' * len(servers))}))"
            args += tuple(servers)
        with self.lock:
            rows = self.db.execute(f"SELECT * FROM outbox WHERE state<>'sent' AND ({cond}) ORDER BY id", args).fetchall()
        out = []
        for r in rows:
            resp = None
            if r["response"]:
                try:
                    resp = json.loads(bytes(r["response"]).decode("utf-8"))
                except (ValueError, UnicodeDecodeError):
                    resp = None
            body = None
            if r["body"]:
                try:
                    body = json.loads(bytes(r["body"]).decode("utf-8"))
                except (ValueError, UnicodeDecodeError):
                    body = None
            out.append({"id": r["id"], "key": r["key"], "then": _json_obj(r["follow"]), "method": r["method"], "path": r["path"],
                        "created": r["created"], "updated": r["updated"], "state": r["state"],
                        "attempts": r["attempts"], "status": r["status"], "error": r["error"],
                        "body": body, "response": resp, "server": r["server"]})
        return out

    def prune_sent(self, older_than_s=7 * 86400):
        with self.lock:
            self.db.execute("DELETE FROM outbox WHERE state='sent' AND updated<?", (time.time() - older_than_s,))

    # ---- GET cache for /app/v1 reads (served when offline)
    # (a full disk: nothing new is kept, and what couldn't be deleted is never served again)
    def cache_put(self, path, status, ctype, body: bytes):
        with self.lock:
            try:
                self.db.execute("INSERT OR REPLACE INTO getcache(path,status,ctype,body,stored) VALUES(?,?,?,?,?)",
                                (path, status, ctype, body, time.time()))
            except sqlite3.Error as e:
                log.debug("no copy of %s: %s", path, e)

    def cache_get(self, path):
        with self.lock:
            return self.db.execute("SELECT * FROM getcache WHERE path=? AND stored>?", (path, self.cache_from)).fetchone()

    def cache_clear(self):
        with self.lock:
            self.cache_from = time.time()
            try:
                self.db.execute("DELETE FROM getcache")
            except sqlite3.Error as e:
                log.warning("saved answers not deleted: %s", e)


class EventState:
    """state/<ev>.json: manifest cursor, last sync time and the index of verified local files {path: [sha256,size]}."""

    def __init__(self, state_dir: str, ev: str):
        self.path = os.path.join(state_dir, ev + ".json")
        d = read_json(self.path, {}) or {}
        self.ev = ev
        self.cursor = d.get("cursor")
        self.synced_at = d.get("synced_at")
        self.files = d.get("files") or {}
        self.media = d.get("media") or {}
        self.server = d.get("server")
        self.name = d.get("name")

    def save(self):
        write_json(self.path, {"cursor": self.cursor, "synced_at": self.synced_at, "files": self.files,
                               "media": self.media, "server": self.server, "name": self.name})

    def summary(self) -> dict:
        # own: without the lists every competition shares, so 0 = the server hasn't built this one yet
        return {"key": self.ev, "name": self.name, "synced_at": self.synced_at, "files": len(self.files),
                "own": sum(p.startswith(f"api/{self.ev}/") for p in self.files),
                "bytes": sum(v[1] for v in self.files.values()),
                "media_bytes": sum(v[1] for v in self.media.values())}


def list_event_states(state_dir: str):
    ensure_dir(state_dir)
    out = []
    for f in sorted(os.listdir(state_dir)):
        if f.endswith(".json") and not f.startswith((".", "_")):
            out.append(EventState(state_dir, f[:-5]))
    return out
