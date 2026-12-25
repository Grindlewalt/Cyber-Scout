"""A fake Cyber-Scout server implementing the part-1 endpoints of docs/SYNC.md (info, session/login/logout with the
real cookie + double-submit CSRF rules, key-login with a connection key, sync/events, sync/manifest with
since/deleted, sync/bundle with Range, sync/media, /api + /media files with Range, notes POST with Idempotency-Key
replay, picklist PUT with base_version (late saves merged, or 409), machines/join + checkin with Bearer tokens,
addresses), plus knobs to simulate failures: `down`, `cut_bundle_after`, `drop_response_once`, `latency`, `key_limited`."""
import gzip
import hashlib
import http.server
import io
import json
import re
import secrets
import socket
import socketserver
import tarfile
import threading
import time
from urllib.parse import parse_qs, unquote, urlsplit

WEB = {
    "index.html": b'<!doctype html><html><head><script src="theme.js?v=abc"></script>'
                  b'<link rel="stylesheet" href="style.css?v=abc"></head><body><script src="app.js?v=abc"></script>'
                  b'</body></html>',
    "theme.js": b"window.T=1;",
    "style.css": b'@font-face{src:url("fonts/a.woff2")} body{background:url(field.jpg)}',
    "app.js": b'const FIELD="field.jpg"; navigator.serviceWorker && navigator.serviceWorker.register("sw.js");'
              b' api("event.json");',
    "sw.js": b"self.addEventListener('fetch',()=>{});",
    "fonts/a.woff2": b"wOF2fakefont",
    "field.jpg": b"\xff\xd8\xff\xe0fakejpeg",
}


def pl_merge(base, mine, cur, marks=None):
    """server/routers/scouting.py merge_picklist in short: a late save keeps the list of whoever changed it, None when both
    did (409); taken marks are put together (compared with `marks`, base_marks of the save, when it says so)"""
    own = lambda d: (set((d or {}).get("stars") or []), d and d.get("order") or [], d and d.get("weights") or {})
    if own(mine) in (own(base), own(cur)):
        out = dict(cur)
    elif base is not None and own(cur) == own(base):
        out = dict(mine)
    else:
        return None
    b, m, c = ((d or {}).get("taken") or [] for d in (base if marks is None else marks, mine, cur))
    return {**out, "taken": [t for t in c if t in m or t not in b] + [t for t in m if t not in b and t not in c]}


class State:
    def __init__(self):
        self.lock = threading.RLock()
        self.counter = 0
        self.files, self.mtimes, self.deleted = {}, {}, {}
        self.media = {}          # path -> (bytes, kind, match)
        self.web = dict(WEB)
        self.version = "v1"
        self.users = {"scout": ("pw-scout-1", "scout", "Scout One"), "coach": ("pw-admin-1", "admin", "Coach")}
        self.keys = {"7KQ2-M9XA-P4HD-W8NE": "scout"}     # connection keys (POST /app/v1/auth/key-login) -> user
        self.key_limited = False                          # key-login answers 429 (rate limit)
        self.proc = None         # fakeprocessing.FakeProcessing: the /app/v1/processing/* API (processor mode)
        self.sessions = {}       # token -> {"user":..., "csrf":...}
        self.machine_keys = {"M-7KQ2-M9XA-P4HD-W8NE": 3}  # machine keys (POST /app/v1/machines/join), each works once
        self.machine_limited = False
        self.machines = None     # token -> {"id", "name"}; None: an older server without machines (404)
        self.checkins = []       # (token or user, body)
        self.checkin_answer = {}  # extra fields of the check-in answer (paused, why, name ...)
        self.addresses = None    # GET /app/v1/addresses; None: an older server (404)
        self.idem = {}           # key -> (status, body)
        self.notes = []
        self.applied = 0
        self.picklist = {"version": 1, "data": {"stars": ["frc1"]}}
        self.pl_hist = {}        # version -> data, what the server merges a late save against
        self.down = False
        self.cut_bundle_after = None
        self.drop_response_once = set()
        self.latency = 0.0
        self.slow_path = None    # (path, seconds): only this one is slow
        self.requests = []       # (method, path, headers)
        self.events = [{"key": "2026test", "name": "Test Event", "start_date": "2026-03-01", "end_date": "2026-03-03",
                        "status": "done", "progress": {"tracked": 2, "total": 2}}]

    def put(self, path, data):
        with self.lock:
            self.counter += 1
            self.files[path] = data
            self.mtimes[path] = self.counter
            self.deleted.pop(path, None)

    def delete(self, path):
        with self.lock:
            self.counter += 1
            self.files.pop(path, None)
            self.mtimes.pop(path, None)
            self.deleted[path] = self.counter

    @staticmethod
    def in_scope(path, ev):
        return path.startswith(f"api/{ev}/") or re.match(r"^api/[^/]+$", path) is not None

    def manifest(self, ev, since):
        with self.lock:
            cur = self.counter
            full = since is None or not since.isdigit() or int(since) > cur
            s = 0 if full else int(since)
            files = [{"path": p, "size": len(b), "sha256": hashlib.sha256(b).hexdigest(), "mtime": self.mtimes[p]}
                     for p, b in sorted(self.files.items()) if self.in_scope(p, ev) and self.mtimes[p] > s]
            deleted = [] if full else [p for p, c in sorted(self.deleted.items()) if c > s and self.in_scope(p, ev)]
            return {"ev": ev, "cursor": str(cur), "full": full, "files": files, "deleted": deleted}

    def bundle(self, paths):
        """Deterministic tar.gz (same paths -> same bytes) so Range resume works."""
        buf = io.BytesIO()
        with gzip.GzipFile(fileobj=buf, mode="wb", mtime=0) as gz:
            with tarfile.open(fileobj=gz, mode="w", format=tarfile.PAX_FORMAT) as tf:
                for p in paths:
                    data = self.files[p]
                    ti = tarfile.TarInfo(p)
                    ti.size, ti.mtime, ti.mode = len(data), 0, 0o644
                    tf.addfile(ti, io.BytesIO(data))
        return buf.getvalue()


class Handler(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *a):
        pass

    @property
    def st(self) -> State:
        return self.server.state

    def do_GET(self): self.route()
    def do_HEAD(self): self.route()
    def do_POST(self): self.route()
    def do_PUT(self): self.route()
    def do_DELETE(self): self.route()
    def do_PATCH(self): self.route()

    # ---- helpers
    def cookies(self):
        out = {}
        for part in (self.headers.get("Cookie") or "").split(";"):
            k, _, v = part.strip().partition("=")
            if k:
                out[k] = v
        return out

    def user(self):
        s = self.st.sessions.get(self.cookies().get("cs_session", ""))
        return s

    def send(self, status, body=b"", ctype="application/json", headers=None, cookies=()):
        if isinstance(body, (dict, list)):
            body = json.dumps(body).encode()
        self.send_response(status)
        if body or status not in (204, 304):
            self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        for c in cookies:
            self.send_header("Set-Cookie", c)
        self.end_headers()
        if self.command != "HEAD" and body:
            self.wfile.write(body)

    def body(self):
        # read once and keep it: every request's body is consumed (see route), so an early 401/403 answer can't
        # leave body bytes on a keep-alive connection to be parsed as the next request line
        if getattr(self, "_body", None) is None:
            n = int(self.headers.get("Content-Length") or 0)
            self._body = self.rfile.read(n) if n else b""
        return self._body

    def session_out(self, s, csrf):
        return {"setup_required": False, "setup_code_required": False,
                "user": s["user"] if s else None, "csrf": csrf, "configured": True, "lockdown": False,
                "network": "lan", "passwordless_ok": False}

    def csrf_ok(self, s):
        hdr = self.headers.get("X-CSRF-Token")
        ck = self.cookies().get("cs_csrf")
        if not hdr or hdr != ck:
            return False
        return s is None or hdr == s["csrf"]

    def ranged(self, data, ctype):
        size = len(data)
        rng = self.headers.get("Range")
        m = re.match(r"^bytes=(\d+)-(\d*)$", rng or "")
        if m:
            a = int(m.group(1))
            b = min(int(m.group(2)), size - 1) if m.group(2) else size - 1
            if a >= size:
                return self.send(416, b"", headers={"Content-Range": f"bytes */{size}"})
            return self.send(206, data[a:b + 1], ctype, {"Content-Range": f"bytes {a}-{b}/{size}",
                                                         "Accept-Ranges": "bytes"})
        return self.send(200, data, ctype, {"Accept-Ranges": "bytes"})

    # ---- routing
    def route(self):
        self._body = None
        self.body()
        st = self.st
        u = urlsplit(self.path)
        path, q = unquote(u.path), parse_qs(u.query)
        with st.lock:
            st.requests.append((self.command, self.path, dict(self.headers.items())))
        if st.down or getattr(self.server, "down", False):     # whole fake / just this listener (address)
            self.close_connection = True
            try:
                self.connection.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
            return
        if st.latency:
            time.sleep(st.latency)
        if st.slow_path and path == st.slow_path[0]:
            time.sleep(st.slow_path[1])
        s = self.user()
        m = self.command
        if path == "/app/v1/info":
            return self.send(200, {"app": "cyber-scout", "api": 1, "version": st.version, "name": "Fake",
                                   "time": int(time.time())})
        if path == "/app/v1/session":
            csrf = s["csrf"] if s else (self.cookies().get("cs_csrf") or secrets.token_urlsafe(18))
            return self.send(200, self.session_out(s, csrf), cookies=[f"cs_csrf={csrf}; Path=/; SameSite=lax"])
        if path == "/app/v1/auth/login" and m == "POST":
            if not self.csrf_ok(None):
                return self.send(403, {"detail": "missing or bad CSRF token"})
            d = json.loads(self.body() or b"{}")
            rec = st.users.get(d.get("username"))
            if not rec or rec[0] != d.get("password"):
                return self.send(401, {"detail": "invalid username or password"})
            tok, csrf = secrets.token_urlsafe(24), secrets.token_urlsafe(18)
            sess = {"user": {"id": list(st.users).index(d["username"]) + 1, "username": d["username"], "display_name": rec[2], "role": rec[1]}, "csrf": csrf}
            st.sessions[tok] = sess
            return self.send(200, self.session_out(sess, csrf),
                             cookies=[f"cs_session={tok}; HttpOnly; Path=/; SameSite=lax",
                                      f"cs_csrf={csrf}; Path=/; SameSite=lax"])
        if path == "/app/v1/auth/key-login" and m == "POST":
            if not self.csrf_ok(None):
                return self.send(403, {"detail": "missing or bad CSRF token"})
            if st.key_limited:
                return self.send(429, {"detail": "too many failed sign-ins, try again later"},
                                 headers={"Retry-After": "60"})
            d = json.loads(self.body() or b"{}")
            name = st.keys.get(d.get("key"))
            if not name:
                return self.send(401, {"detail": "that connection key isn't valid (it works once and expires; ask "
                                                 "your admin for a new one)"})
            pw, role, disp = st.users[name]
            tok, csrf = secrets.token_urlsafe(24), secrets.token_urlsafe(18)
            sess = {"user": {"id": list(st.users).index(name) + 1, "username": name, "display_name": disp, "role": role}, "csrf": csrf}
            st.sessions[tok] = sess
            return self.send(200, self.session_out(sess, csrf),
                             cookies=[f"cs_session={tok}; HttpOnly; Path=/; SameSite=lax",
                                      f"cs_csrf={csrf}; Path=/; SameSite=lax"])
        if path == "/app/v1/auth/logout" and m == "POST":
            st.sessions.pop(self.cookies().get("cs_session", ""), None)
            return self.send(204, b"", cookies=['cs_session=""; Max-Age=0; Path=/'])
        if path.startswith("/app/v1/machines/") and st.machines is None:
            return self.send(404, {"detail": "Not Found"})
        if path == "/app/v1/machines/join" and m == "POST":
            if st.machine_limited:
                return self.send(429, {"detail": "too many tries, try again later"}, headers={"Retry-After": "120"})
            d = json.loads(self.body() or b"{}")
            with st.lock:
                mid = st.machine_keys.pop(d.get("key"), None)
            if mid is None:
                return self.send(401, {"detail": "this machine key is wrong, already used or expired: ask an admin for a "
                                                 "new one"})
            tok = "csm_" + secrets.token_urlsafe(32)
            st.machines[tok] = {"id": mid, "name": d.get("name") or "a computer"}
            return self.send(200, {"machine_id": mid, "token": tok, "name": st.machines[tok]["name"]})
        bearer = (self.headers.get("Authorization") or "")[7:] or None
        if bearer:                                  # a machine's token: the processing API and the check-in, nothing else
            if not path.startswith("/app/v1/processing/") and path != "/app/v1/machines/checkin":
                return self.send(403, {"detail": "a machine can only process matches"})
            mc = (st.machines or {}).get(bearer)
            if mc is None:
                return self.send(401, {"detail": "this computer is no longer connected to the server: add it again on the "
                                                 "Machines page"})
            s = {"user": {"display_name": mc["name"], "role": "admin"}, "machine": mc}
            if path.startswith("/app/v1/processing/") and st.proc is not None:
                return st.proc.handle(self, m, path, q)
        if path == "/app/v1/machines/checkin" and m == "POST" and s:
            if not bearer and not self.csrf_ok(s):
                return self.send(403, {"detail": "missing or bad CSRF token"})
            d = json.loads(self.body() or b"{}")
            with st.lock:
                st.checkins.append((bearer, d))
            return self.send(200, dict({"id": (s.get("machine") or {}).get("id", 9), "name": (s.get("machine") or d).get("name"), "paused": False,
                                        "server_paused": False, "why": None, "priority": 0, "interval_s": 30},
                                       **st.checkin_answer))
        if path.startswith(("/app/v1/", "/api/", "/media/")) and not s:
            return self.send(401, {"detail": "sign in required"})
        if m in ("POST", "PUT", "PATCH", "DELETE") and path.startswith("/app/v1/") and path != "/app/v1/sync/bundle":
            if not self.csrf_ok(s):
                return self.send(403, {"detail": "missing or bad CSRF token"})
        if path.startswith("/app/v1/processing/") and st.proc is not None:
            if s["user"]["role"] != "admin":
                return self.send(403, {"detail": "needs role admin or higher"})
            return st.proc.handle(self, m, path, q)
        if path == "/app/v1/addresses" and st.addresses is not None:
            return self.send(200, {"addresses": [{"url": u, "kind": "internet" if u.startswith("https") else "lan",
                                                  "secure": u.startswith("https")} for u in st.addresses],
                                   "share": st.addresses[0] if st.addresses else None, "downloads": None})
        if path == "/app/v1/sync/events":
            return self.send(200, st.events)
        if path == "/app/v1/sync/manifest":
            ev = (q.get("ev") or [""])[0]
            if ev not in [e["key"] for e in st.events]:
                return self.send(404, {"detail": "unknown event"})
            return self.send(200, st.manifest(ev, (q.get("since") or [None])[0]))
        if path == "/app/v1/sync/bundle" and m == "POST":
            d = json.loads(self.body() or b"{}")
            paths = d.get("paths") or []
            with st.lock:
                if any(p not in st.files or not st.in_scope(p, d.get("ev")) for p in paths):
                    return self.send(400, {"detail": "path not in manifest"})
                data = st.bundle(paths)
                cut = st.cut_bundle_after
                st.cut_bundle_after = None
            if cut is not None and not self.headers.get("Range"):
                self.send_response(200)
                self.send_header("Content-Type", "application/gzip")
                self.send_header("Content-Length", str(len(data)))
                self.send_header("Accept-Ranges", "bytes")
                self.end_headers()
                self.wfile.write(data[:cut])
                self.wfile.flush()
                self.close_connection = True
                self.connection.shutdown(socket.SHUT_RDWR)
                return
            return self.ranged(data, "application/gzip")
        if path == "/app/v1/sync/media":
            ev = (q.get("ev") or [""])[0]
            return self.send(200, [{"path": p, "size": len(b), "sha256": hashlib.sha256(b).hexdigest(), "kind": k,
                                    "match": mt} for p, (b, k, mt) in sorted(st.media.items())
                                   if p.startswith(f"media/{ev}/")])
        mm = re.match(r"^/app/v1/users/(\w+)/connect-key$", path)
        if mm and m in ("POST", "DELETE"):         # an admin makes / withdraws a teammate's connection key
            with st.lock:
                st.keys = {k: u for k, u in st.keys.items() if u != mm.group(1)}
                if m == "DELETE":
                    return self.send(204, b"")
                k = "-".join(secrets.token_hex(2).upper() for _ in range(4))
                st.keys[k] = mm.group(1)
            return self.send(201, {"key": k, "expires_at": int(time.time()) + 900})
        mm = re.match(r"^/app/v1/notes/(\d+)$", path)
        if mm and m in ("PATCH", "DELETE"):
            with st.lock:
                note = next((n for n in st.notes if n["id"] == int(mm.group(1))), None)
                if note is None:
                    return self.send(404, {"detail": "no such note"})
                if m == "DELETE":
                    st.notes.remove(note)
                    return self.send(204, b"")
                note["text"] = json.loads(self.body() or b"{}")["text"]
                return self.send(200, note)
        mm = re.match(r"^/app/v1/events/(\w+)/notes$", path)
        if mm and m == "GET":
            return self.send(200, st.notes)
        if mm and m == "POST":
            key = self.headers.get("Idempotency-Key")
            body = self.body()
            with st.lock:
                if key and key in st.idem:
                    code, out = st.idem[key]
                    return self.send(code, out, headers={"Idempotent-Replay": "true"})
                d = json.loads(body or b"{}")
                if "<" in str(d.get("text")):
                    return self.send(422, {"detail": "must be plain text"})
                note = {"id": len(st.notes) + 1, "text": d.get("text"), "by": s["user"]["display_name"]}
                st.notes.append(note)
                st.applied += 1
                if key:
                    st.idem[key] = (201, note)
                drop = path in st.drop_response_once
                st.drop_response_once.discard(path)
            if drop:                    # applied, but the answer is lost on the way back
                self.close_connection = True
                self.connection.shutdown(socket.SHUT_RDWR)
                return
            return self.send(201, note)
        mm = re.match(r"^/app/v1/events/(\w+)/picklists/(\w+)$", path)
        if mm and m == "PUT":
            key = self.headers.get("Idempotency-Key")
            d = json.loads(self.body() or b"{}")
            with st.lock:
                if key and key in st.idem:
                    code, out = st.idem[key]
                    return self.send(code, out)
                st.pl_hist[st.picklist["version"]] = st.picklist["data"]
                data = d["data"]
                if d.get("base_version") is not None and (d["base_version"] != st.picklist["version"] or d.get("base_marks")):
                    data = pl_merge(st.pl_hist.get(d["base_version"]), data, st.picklist["data"], d.get("base_marks"))
                if data is None:
                    out = {"detail": {"message": "changed by someone else", "current": st.picklist}}
                    if key:
                        st.idem[key] = (409, out)
                    return self.send(409, out)
                st.picklist = {"version": st.picklist["version"] + 1, "data": data}
                st.applied += 1
                if key:
                    st.idem[key] = (200, st.picklist)
                return self.send(200, st.picklist)
        if path.startswith("/api/"):
            data = st.files.get(path[1:])
            return self.ranged(data, "application/json") if data is not None else self.send(404, {"detail": "nf"})
        if path.startswith("/media/"):
            rec = st.media.get(path[1:])
            return self.ranged(rec[0], "video/mp4") if rec else self.send(404, {"detail": "nf"})
        if path.startswith("/app/v1/"):
            return self.send(404, {"detail": "Not Found"})
        rel = path.lstrip("/") or "index.html"
        if rel in st.web:
            ct = "text/html" if rel.endswith(".html") else "application/octet-stream"
            return self.send(200, st.web[rel], ct)
        return self.send(200, st.web["index.html"], "text/html")   # nginx try_files ... /index.html


class QuietServer(http.server.ThreadingHTTPServer):
    def server_bind(self):                    # no look-up of this computer's name: slow on some Macs
        socketserver.TCPServer.server_bind(self)
        self.server_name, self.server_port = self.server_address[:2]

    def handle_error(self, request, client_address):     # cut connections are part of the tests
        pass


class FakeServer:
    def __init__(self, port=0):
        self.state = State()
        self.httpd = QuietServer(("127.0.0.1", port), Handler)
        self.httpd.daemon_threads = True
        self.httpd.state = self.state
        self.port = self.httpd.server_address[1]
        self.url = f"http://127.0.0.1:{self.port}"

    def start(self):
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()
        return self

    def stop(self):
        self.httpd.shutdown()
        self.httpd.server_close()
