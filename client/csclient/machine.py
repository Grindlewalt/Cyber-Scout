"""This computer as a machine of the server (server/routers/machines.py):

  join()      an admin adds a machine and hands over a one-time key (M-XXXX-XXXX-XXXX-XXXX).  Spending it here
              (cyberscout-client --join KEY) gives this computer its own token, kept in <data>/machine.json (0600).
              The token can only process matches: the server takes it on /processing/* and the check-in and nowhere
              else, and this program never uses it for anything a person does (no page, no sign-in).
  WorkServer  the server as the processor talks to it: with that token, else with the session of a signed-in admin.
  CheckIn     every ~30 s, whatever state the computer is in: how it is.  So the server's Machines page lists a
              computer that is stuck, and what it answers (paused, by whom) is shown here."""
import hashlib
import logging
import os
import platform
import re
import shutil
import socket
import subprocess
import sys
import threading
import time
import uuid

from . import VERSION
from .net import HTTPError, NetError, detail_text
from .store import guess_server, normalize_server
from .util import read_json, write_json

log = logging.getLogger("cyberscout.machine")

JOIN = "/app/v1/machines/join"
CHECKIN = "/app/v1/machines/checkin"
WORK = "/app/v1/processing/"
KEY_RE = re.compile(r"^M-(?:[A-Z0-9]{4}-){3}[A-Z0-9]{4}$")
PERSON_KEY_RE = re.compile(r"^(?:[A-Z0-9]{4}-){3}[A-Z0-9]{4}$")
TOKEN_RE = re.compile(r"^csm_[A-Za-z0-9_-]{20,200}$")
EVERY_S = 30
GAP_S = 5                              # ... and sooner when something changed, but not more often than this
OLD_SERVER_S = 3600                    # a server without the check-in (404): ask again after this long
MODES = ("auto", "track", "clip")


def default_processor_id():
    host = re.sub(r"[^A-Za-z0-9-]", "-", socket.gethostname().split(".")[0])[:24].strip("-") or "client"
    return f"{host}-{uuid.uuid4().hex[:6]}"


def computer_name():
    """What people call this computer ("Sam's MacBook Pro"), else its host name."""
    if sys.platform == "darwin":
        try:
            p = subprocess.run(["scutil", "--get", "ComputerName"], capture_output=True, text=True, timeout=5)
            if p.returncode == 0 and p.stdout.strip():
                return p.stdout.strip()[:60]
        except (OSError, subprocess.SubprocessError):
            pass
    return socket.gethostname().split(".")[0][:60]


def platform_name():
    if sys.platform == "darwin":
        return f"macOS {platform.mac_ver()[0]} {platform.machine()}"
    return f"{platform.system()} {platform.release()} {platform.machine()}"[:80]


class JoinError(Exception):
    """Why joining didn't work, one plain sentence.  code: the program's exit code (README "Exit codes")."""

    def __init__(self, msg, code=1):
        super().__init__(msg)
        self.code = code


def parse_key(text, server=None):
    """What an admin hands over -> (server address, "M-..." key).  Accepted: cyberscout:<server>#KEY, <server>#KEY,
    and KEY alone (then `server`, from --server or the settings)."""
    t = "".join((text or "").split()) if isinstance(text, str) else ""
    if t.lower().startswith("cyberscout:"):
        t = t[len("cyberscout:"):]
    addr, sep, key = t.rpartition("#")
    key = key.upper()
    if not key:
        raise JoinError("no machine key given. It looks like M-7KQ2-M9XA-P4HD-W8NE: an admin makes one on the Machines "
                        "page.", 2)
    if PERSON_KEY_RE.match(key):
        raise JoinError("that key signs in a person. A computer that helps with matches needs a machine key, which "
                        "starts with M-: an admin makes one on the Machines page.", 2)
    if not KEY_RE.match(key):
        raise JoinError(f"that isn't a machine key: it looks like M-7KQ2-M9XA-P4HD-W8NE ({len(key)} characters given).", 2)
    try:
        base = guess_server(addr) if sep and addr else normalize_server(server) if server else None
    except ValueError as e:
        raise JoinError(f"the server address in that key doesn't work: {e}.", 2)
    if not base:
        raise JoinError("the key doesn't say which server it is for: add --server with your team's Cyber-Scout address.", 2)
    return base, key


def _mark(key):
    """What machine.json remembers of the key it was made with, to know the same install line when it runs again."""
    return hashlib.sha256(key.encode()).hexdigest()[:16]


class Machine:
    """machine.json: {server, id, name, token, key}.  The token goes to the server it was made for and nobody else."""
    FILE = "machine.json"

    def __init__(self, data_dir):
        self.path = os.path.join(data_dir, self.FILE)
        d = read_json(self.path, None)
        self.d = d if isinstance(d, dict) and TOKEN_RE.match(str(d.get("token") or "")) and d.get("server") else {}
        self.refused = None                    # the server's words when it no longer takes the token

    def token(self, server):
        return self.d.get("token") if self.d and server and self.d.get("server") == server else None

    def info(self, server):
        return {"id": self.d.get("id"), "name": self.d.get("name")} if self.token(server) else None

    def save(self, server, mid, name, token, key):
        self.d = {"server": server, "id": mid, "name": name, "token": token, "key": _mark(key), "joined_at": time.time()}
        self.refused = None
        write_json(self.path, self.d, mode=0o600)

    def rename(self, name):
        if name and self.d and name != self.d.get("name"):
            self.d["name"] = name
            write_json(self.path, self.d, mode=0o600)

    def move(self, old, new):
        """The settings now name the same server by another of its addresses."""
        if self.token(old):
            self.d["server"] = new
            write_json(self.path, self.d, mode=0o600)

    def forget(self):
        self.d, self.refused = {}, None
        try:
            os.remove(self.path)
        except FileNotFoundError:
            pass


def join(cfg, machine, server, text, mode="auto", name=None):
    """Spend a machine key: this computer gets its token, checks that it works, and the next normal start sets itself
    up and helps.  server: a net.Server on `cfg`.  -> {machine_id, name, again: it had joined before and still counts}
    (the same install line run again is an update: its key is used up)."""
    base, key = parse_key(text, cfg["server"])
    have, name, pid = cfg["server"], name or computer_name(), cfg["process_id"] or default_processor_id()

    def taken(token):
        """Does the server take this token?  (a lost connection says nothing: yes)"""
        try:
            r = server.call("POST", CHECKIN, {"processor": pid, "name": name, "mode": mode, "state": "checking",
                                              "line": "Starting", "client_version": VERSION, "platform": platform_name()},
                            headers={"Authorization": "Bearer " + token}, auth=False, timeout=20)
        except NetError as e:
            log.warning("the check didn't get through: %s", e)
            return True
        return r.status not in (401, 403)

    old = machine.token(have)
    before = {"machine_id": machine.d.get("id"), "name": machine.d.get("name"), "again": True}
    if old and machine.d.get("key") == _mark(key):
        if not taken(old):
            raise JoinError("an admin removed this computer on the Machines page, and its key works only once: ask for a new "
                            "one.", 5)
        if mode != "auto":
            cfg.update(process_mode=mode)
        return before
    if have and base != have and base not in (cfg.get("alt_servers") or []):
        raise JoinError(f"this computer's Cyber-Scout Client is set up for {have}, and the key is for {base}. To move it "
                        f"there, add --server {base}", 2)
    server.configure(base)
    try:
        server.info(timeout=10)
    except NetError as e:
        hint = ""
        if getattr(e, "kind", None) == "no_tls":
            hint = f" Try the address http://{base[8:]}"
        raise JoinError(f"can't reach {base}: {e}. The key wasn't used, so it still works.{hint}", 4)
    except HTTPError as e:
        raise JoinError(f"{e}. The key wasn't used.", 4)
    try:
        r = server.call("POST", JOIN, {"key": key, "name": name, "platform": platform_name(), "client_version": VERSION},
                        auth=False, timeout=30)
    except NetError as e:
        raise JoinError(f"lost the connection to {base} while joining: {e}. Try again; if the key is refused then, ask an "
                        "admin for a new one.", 4)
    d = r.json()
    if r.status in (404, 405):
        raise JoinError(f"the server at {base} is too old for machine keys: ask an admin to update it. The key wasn't "
                        "used.", 5)
    if not r.ok or not isinstance(d, dict) or not TOKEN_RE.match(str(d.get("token") or "")):
        why = (detail_text(d) or f"the server answered HTTP {r.status}").rstrip(".") + "."
        if old and taken(old):
            if not machine.d.get("key"):       # (joined with an older Client: most likely that same line again)
                return before
            why += f" This computer goes on helping as \"{before['name']}\"."
        raise JoinError(why, 5)
    have = have or base
    machine.save(have, d.get("machine_id"), d.get("name"), d["token"], key)
    cfg.update(server=have, process=True, process_mode=mode, process_autosetup=True, process_id=pid)
    if not taken(d["token"]):
        machine.forget()
        cfg.update(process=False)
        raise JoinError("the server gave this computer a token and then refused it. Ask an admin for a new key.", 5)
    return d


class WorkServer:
    """net.Server for the processor: every call goes to the processing API (or the check-in)."""

    def __init__(self, server, machine, cfg, session):
        self._s, self.machine, self.cfg, self.session = server, machine, cfg, session

    def __getattr__(self, k):
        return getattr(self._s, k)

    def token(self):
        t = self.machine.token(self.cfg["server"])
        if t and self.machine.refused and (self.session.user or {}).get("role") == "admin":
            return None                        # (removed on the server, but an admin is signed in here: work as them)
        return t

    def call(self, method, path, body=None, headers=None, auth=True, **kw):
        t = self.token() if path.startswith(WORK) or path == CHECKIN else None
        if t:
            headers, auth = dict(headers or {}, Authorization="Bearer " + t), False
        r = self._s.call(method, path, body, headers=headers, auth=auth, **kw)
        if t:
            self.machine.refused = (detail_text(r.body) or "the server no longer knows this computer") \
                if r.status == 401 else None
        return r

    def refresh_session(self, *a, **kw):
        return None if self.token() else self._s.refresh_session(*a, **kw)


class CheckIn:
    """POST /machines/checkin in its own thread: the processor's loop may sit in a download, a benchmark or a wait."""

    def __init__(self, proc):
        self.proc = proc
        self.answer = None                     # {id, name, paused, server_paused, why, priority} of the last check-in
        self.at = None
        self.every = EVERY_S
        self.wake = threading.Event()
        self.thread = None
        self.skip = (None, 0.0)                # (server, until): it has no check-in
        self.said_off = True                   # helping is off and the server knows it
        self._name = self._plat = None

    def start(self):
        self.thread = threading.Thread(target=self.run, name="checkin", daemon=True)
        self.thread.start()

    def kick(self):
        self.wake.set()

    def due(self):
        P = self.proc
        if not P.app.engine.online or not P.identity():
            return False
        if self.skip[0] == P.server.base and time.time() < self.skip[1]:
            return False
        return P.enabled or P.joined or not self.said_off

    def body(self):
        P = self.proc
        s = P.status(brief=True)
        if self._name is None:
            self._name, self._plat = computer_name(), platform_name()
        g, cur, sp = s.get("gpu") or {}, None, s["speed"]
        if s.get("key"):
            cur = {"event": s.get("ev"), "match": s["key"], "stage": s.get("state"), "since": s.get("since"),
                   "progress": s["pct"] / 100 if s.get("pct") is not None else None}
        mem = g.get("memory_mb") or (g["memory_gb"] * 1024 if g.get("memory_gb") else None)
        last = s.get("last") or {}
        err = s.get("message") if s.get("state") == "error" else last.get("error") if last and not last.get("ok") else None
        try:
            free = round(shutil.disk_usage(P.root).free / 1e9, 1)
        except OSError:
            free = None
        return {"processor": P.pid, "name": self._name, "mode": s["mode"], "line": s["line"],
                "state": s["state"],
                "gpu": {"name": g.get("name"), "kind": g.get("kind"), "mem_mb": mem} if g.get("ok") else None,
                "per_match_min": sp["per_match_min"], "per_match_from": sp["from"], "done": s["done"],
                "failed": s["failed"], "current": cur, "client_version": VERSION, "platform": self._plat,
                "last_error": err, "free_gb": free}

    def once(self):
        P = self.proc
        on = P.enabled
        r = P.server.call("POST", CHECKIN, self.body(), timeout=20)
        if r.status in (404, 405):             # a server from before the Machines page: help without it
            self.skip = (P.server.base, time.time() + OLD_SERVER_S)
            self.answer = None
            return None
        if r.status == 401:
            self.answer = None
            if not P.server.token():
                P.server.refresh_session()     # (the admin's sign-in ran out: the processor says so)
            P.wake.set()
            return None
        if r.status == 403 and "csrf" in detail_text(r.body).lower():
            P.server.refresh_session()
            return None
        d = r.json()
        if not r.ok or not isinstance(d, dict):
            log.debug("check-in: HTTP %s %s", r.status, detail_text(r.body))
            return None
        was = self.answer or {}
        self.answer, self.at, self.said_off = d, time.time(), not on
        self.every = min(600, max(5, d["interval_s"])) if isinstance(d.get("interval_s"), (int, float)) else EVERY_S
        if P.joined:
            P.machine.rename(d.get("name"))
        if d.get("addresses"):
            P.app.learn_addresses(d["addresses"])
        if d.get("why") != was.get("why"):
            log.info("the server says: %s", d.get("why") or "go on")
            P.wake.set()                       # paused / allowed again: the loop asks for work (or shows why not) now
        return d

    def run(self):
        while not self.proc.stop_ev.is_set():
            t0 = time.time()
            try:
                if self.due():
                    self.once()
            except (NetError, HTTPError) as e:
                log.debug("check-in: %s", e)
            except Exception:
                log.exception("check-in")
            self.wake.wait(self.every if self.proc.enabled or self.proc.joined else 3600)
            self.proc.stop_ev.wait(max(0, t0 + GAP_S - time.time()))
            self.wake.clear()
