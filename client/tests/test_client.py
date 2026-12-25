"""Cyber-Scout Client tests against the fake part-1 server.  Run:  python3 -m unittest discover -s client/tests -v"""
import hashlib
import io
import json
import os
import shutil
import sqlite3
import sys
import tarfile
import tempfile
import time
import unittest
import urllib.error
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
sys.path.insert(0, HERE)

from csclient.app import App                      # noqa: E402
from csclient.mirror import extract_bundle        # noqa: E402
from csclient.util import safe_relpath            # noqa: E402
from fakeserver import FakeServer                 # noqa: E402

import logging                                    # noqa: E402
logging.getLogger("cyberscout").setLevel(logging.CRITICAL if not os.environ.get("CS_TEST_LOG") else logging.DEBUG)
if os.environ.get("CS_TEST_LOG"):
    logging.getLogger("cyberscout").addHandler(logging.StreamHandler())

EV = "2026test"


def j(b):
    return hashlib.sha256(b).hexdigest()


class Local:
    """A browser-ish caller of the client: carries the token + CSRF cookies and a same-origin Origin header."""

    def __init__(self, app, token=True, origin=True):
        self.app = app
        self.base = f"http://127.0.0.1:{app.port}"
        self.token, self.origin = token, origin
        self.host = None

    def req(self, method, path, body=None, headers=None, raw=False):
        h = {}
        ck = []
        if self.token is True:
            ck.append(f"cs_client={self.app.config['token']}")
        elif self.token:
            ck.append(f"cs_client={self.token}")
        ck.append(f"cs_csrf={self.app.config['local_csrf']}")
        h["Cookie"] = "; ".join(ck)
        if self.origin is True:
            h["Origin"] = self.base
        elif self.origin:
            h["Origin"] = self.origin
        if self.host:
            h["Host"] = self.host
        if method not in ("GET", "HEAD"):
            h["X-CSRF-Token"] = self.app.config["local_csrf"]
        data = None
        if body is not None:
            data = json.dumps(body).encode()
            h["Content-Type"] = "application/json"
        h.update(headers or {})
        r = urllib.request.Request(self.base + path, data=data, method=method, headers=h)
        try:
            resp = urllib.request.urlopen(r, timeout=30)
            code, hdrs, b = resp.status, resp.headers, resp.read()
        except urllib.error.HTTPError as e:
            code, hdrs, b = e.code, e.headers, e.read()
        if raw:
            return code, hdrs, b
        try:
            return code, json.loads(b.decode()) if b else None
        except ValueError:
            return code, b


class Base(unittest.TestCase):
    def setUp(self):
        self.fs = FakeServer().start()
        st = self.fs.state
        self.files = {
            f"api/{EV}/event.json": b'{"key":"2026test","matches":[]}',
            f"api/{EV}/m/qm1.json": b'{"m":1}' * 100,
            f"api/{EV}/m/qm2.json": b'{"m":2}' * 100,
            f"api/{EV}/t/frc4911.json": os.urandom(300_000),       # incompressible: bundles are big enough to cut
            "api/events.json": b'[{"key":"2026test"}]',
        }
        for p, b in self.files.items():
            st.put(p, b)
        self.tmp = tempfile.mkdtemp(prefix="csc-test-")
        self.app = App(os.path.join(self.tmp, "data"), port=0, server_url=self.fs.url,
                       bundled_web=os.path.join(HERE, "nonexistent"))
        self.app.config.update(interval=3600, probe_interval=3600)
        self.app.start()
        self.c = Local(self.app)
        self.wait(lambda: self.app.engine.online, "online")

    def tearDown(self):
        self.app.shutdown()
        self.fs.stop()
        shutil.rmtree(self.tmp, ignore_errors=True)

    def wait(self, cond, what, timeout=20):
        t0 = time.time()
        while time.time() - t0 < timeout:
            if cond():
                return
            time.sleep(0.05)
        self.fail("timed out waiting for " + what)

    def login(self, user="scout", pw="pw-scout-1"):
        code, d = self.c.req("POST", "/client/v1/login", {"username": user, "password": pw})
        self.assertEqual(code, 200, d)
        return d

    def sync(self, **kw):
        """Sync now and wait for a cycle that started after this call (one already running may predate the test's
        last change on the server) and for every started cycle to finish."""
        e = self.app.engine
        n = e.cycles_started
        code, d = self.c.req("POST", "/client/v1/sync", kw)
        self.assertEqual(code, 202, d)
        self.wait(lambda: e.cycles_started > n and e.cycles == e.cycles_started and not e.syncing, "sync cycle",
                  timeout=40)
        return self.status()

    def settle(self):
        """No sync cycle running or asked for (e.g. the one a reconnect kicks off)."""
        e = self.app.engine
        self.wait(lambda: not e.requests and not e.syncing and e.cycles == e.cycles_started, "sync idle", timeout=40)

    def status(self):
        code, d = self.c.req("GET", "/client/v1/status")
        self.assertEqual(code, 200)
        return d

    def local(self, rel):
        p = os.path.join(self.app.engine.site_root, *rel.split("/"))
        with open(p, "rb") as f:
            return f.read()

    def bundle_requests(self):
        return [r for r in self.fs.state.requests if r[1].startswith("/app/v1/sync/bundle")]


class TestSync(Base):
    def test_first_sync_delta_and_deletes(self):
        self.login()
        # login answers the page's way: user + role, no server secrets
        s = self.sync()
        self.assertTrue(s["signed_in"])
        self.assertEqual(s["user"], {"display_name": "Scout One", "role": "scout"})
        self.assertEqual(s["errors"], [], s["errors"])
        for p, b in self.files.items():
            self.assertEqual(self.local(p), b, p)
        ev = [e for e in s["events"] if e["key"] == EV][0]
        self.assertEqual(ev["files"], len(self.files))
        self.assertEqual(ev["own"], sum(p.startswith(f"api/{EV}/") for p in self.files))
        self.assertIsNotNone(s["last_sync"])
        # served to the page from the mirror
        code, d = self.c.req("GET", f"/api/{EV}/event.json")
        self.assertEqual((code, d), (200, {"key": "2026test", "matches": []}))

        # delta: one changed, one added, one deleted
        st = self.fs.state
        st.put(f"api/{EV}/m/qm1.json", b'{"m":"changed"}')
        st.put(f"api/{EV}/m/qm3.json", b'{"m":3}')
        st.delete(f"api/{EV}/m/qm2.json")
        st.requests.clear()
        s = self.sync()
        self.assertEqual(s["errors"], [])
        man = [r for r in st.requests if r[1].startswith("/app/v1/sync/manifest")]
        self.assertIn("since=", man[0][1])
        bundles = self.bundle_requests()
        self.assertEqual(len(bundles), 1)
        self.assertEqual(self.local(f"api/{EV}/m/qm1.json"), b'{"m":"changed"}')
        self.assertEqual(self.local(f"api/{EV}/m/qm3.json"), b'{"m":3}')
        self.assertFalse(os.path.exists(os.path.join(self.app.engine.site_root, "api", EV, "m", "qm2.json")))
        code, _ = self.c.req("GET", f"/api/{EV}/m/qm2.json")
        self.assertEqual(code, 404)
        # nothing changed -> no bundle at all
        st.requests.clear()
        self.sync()
        self.assertEqual(self.bundle_requests(), [])

    def test_unknown_cursor_gets_full_and_prunes(self):
        self.login()
        self.sync()
        st = self.fs.state
        # the server forgot its history (cursor from the future) -> full manifest; files missing from it are removed
        with st.lock:
            st.files.pop(f"api/{EV}/m/qm2.json")
            st.mtimes.pop(f"api/{EV}/m/qm2.json")
            st.counter = 0
        self.sync()
        self.assertFalse(os.path.exists(os.path.join(self.app.engine.site_root, "api", EV, "m", "qm2.json")))
        self.assertEqual(self.local(f"api/{EV}/m/qm1.json"), self.files[f"api/{EV}/m/qm1.json"])

    def test_resume_after_cut_connection(self):
        self.login()
        self.fs.state.cut_bundle_after = 100_000
        s = self.sync()
        self.assertEqual(s["errors"], [], s["errors"])
        bundles = self.bundle_requests()
        self.assertGreaterEqual(len(bundles), 2)
        self.assertNotIn("Range", bundles[0][2])
        self.assertEqual(bundles[1][2].get("Range"), "bytes=100000-")
        for p, b in self.files.items():
            self.assertEqual(self.local(p), b)
        self.assertEqual(os.listdir(self.app.engine.parts_dir), [])

    def test_resume_across_restart(self):
        """A partial bundle left on disk (client quit mid-download) is resumed, not restarted."""
        eng = self.app.engine
        paths = sorted(self.files)
        data = self.fs.state.bundle(paths)
        part, meta = eng._part_paths("bundle", [EV, paths])
        with open(part, "wb") as f:
            f.write(data[:150_000])
        with open(meta, "w") as f:
            json.dump({"path": "/app/v1/sync/bundle"}, f)
        self.login()
        self.sync()
        b = self.bundle_requests()
        self.assertEqual(b[0][2].get("Range"), "bytes=150000-")
        for p, v in self.files.items():
            self.assertEqual(self.local(p), v)

    def test_chunking(self):
        import csclient.sync as S
        old = S.CHUNK_BYTES
        S.CHUNK_BYTES = 1000
        try:
            self.login()
            s = self.sync()
            self.assertEqual(s["errors"], [])
            self.assertGreaterEqual(len(self.bundle_requests()), 3)
            for p, v in self.files.items():
                self.assertEqual(self.local(p), v)
        finally:
            S.CHUNK_BYTES = old

    def test_big_file_fetched_alone(self):
        import csclient.sync as S
        old = S.BIG_FILE
        S.BIG_FILE = 100_000
        try:
            self.login()
            s = self.sync()
            self.assertEqual(s["errors"], [], s["errors"])
            gets = [r for r in self.fs.state.requests if r[1] == f"/api/{EV}/t/frc4911.json"]
            self.assertEqual(len(gets), 1)
            for p, v in self.files.items():
                self.assertEqual(self.local(p), v)
        finally:
            S.BIG_FILE = old

    def test_media_proxy_mode(self):
        st = self.fs.state
        vid = os.urandom(200_000)
        st.media[f"media/{EV}/proxy/{EV}_qm1.mp4"] = (vid, "proxy", "qm1")
        st.media[f"media/{EV}/{EV}_qm1.mp4"] = (os.urandom(1000), "wide", "qm1")
        self.login()
        self.c.req("PUT", "/client/v1/config", {"media": "proxy"})
        s = self.sync()
        self.assertEqual(s["errors"], [], s["errors"])
        self.assertEqual(self.local(f"media/{EV}/proxy/{EV}_qm1.mp4"), vid)
        self.assertFalse(os.path.exists(os.path.join(self.app.engine.site_root, "media", EV, f"{EV}_qm1.mp4")))
        # the page asks for the full video: offline it gets the local proxy copy, with Range for seeking
        self.fs.state.down = True
        self.app.engine.set_online(False, "test")
        code, hdrs, b = self.c.req("GET", f"/media/{EV}/{EV}_qm1.mp4", headers={"Range": "bytes=10-19"}, raw=True)
        self.assertEqual(code, 206)
        self.assertEqual(b, vid[10:20])
        self.assertEqual(hdrs["Content-Range"], f"bytes 10-19/{len(vid)}")

    def test_media_never_fills_the_disk(self):
        from csclient import sync as SY
        st = self.fs.state
        st.media[f"media/{EV}/proxy/{EV}_qm1.mp4"] = (os.urandom(3000), "proxy", "qm1")
        st.media[f"media/{EV}/proxy/{EV}_qm2.mp4"] = (os.urandom(1000), "proxy", "qm2")
        self.login()
        self.c.req("PUT", "/client/v1/config", {"media": "proxy"})
        self.app.engine._free = lambda: SY.MEDIA_SPARE + 2000          # room for the small one only
        s = self.sync()
        errs = [e for e in s["errors"] if e["kind"] == "media"]
        self.assertTrue(errs and "not enough disk space" in errs[0]["message"], s["errors"])
        root = self.app.engine.site_root
        self.assertTrue(os.path.exists(os.path.join(root, "media", EV, "proxy", f"{EV}_qm2.mp4")))
        self.assertFalse(os.path.exists(os.path.join(root, "media", EV, "proxy", f"{EV}_qm1.mp4")))

    def test_remove_an_unsynced_competition(self):
        self.login()
        self.sync()
        code, d = self.c.req("DELETE", f"/client/v1/events/{EV}")
        self.assertEqual(code, 409, d)                                  # still synced
        self.c.req("PUT", "/client/v1/config", {"events": []})
        self.settle()
        code, d = self.c.req("DELETE", f"/client/v1/events/{EV}")
        self.assertEqual(code, 200, d)
        self.assertGreater(d["freed"], 300_000)
        self.assertFalse(os.path.exists(os.path.join(self.app.engine.site_root, "api", EV)))
        self.assertEqual([e for e in self.status()["events"] if e["key"] == EV], [])

    def test_web_mirror_and_refresh(self):
        self.wait(lambda: self.app.mirror.version == "v1", "web mirror")
        code, hdrs, b = self.c.req("GET", "/", raw=True)
        self.assertEqual(code, 200)
        self.assertIn(b"app.js", b)
        self.assertIn("cs_client=", hdrs.get("Set-Cookie", "") + " ".join(hdrs.get_all("Set-Cookie") or []))
        for rel in ("app.js", "style.css", "theme.js", "fonts/a.woff2", "field.jpg", "sw.js"):
            code, _, body = self.c.req("GET", "/" + rel + "?v=abc", raw=True)
            self.assertEqual((code, body), (200, self.fs.state.web[rel]), rel)
        root = self.app.mirror.root()
        self.assertFalse(os.path.exists(os.path.join(root, "event.json")))   # html fallback was not mirrored
        code, _, _ = self.c.req("GET", "/missing.js", raw=True)
        self.assertEqual(code, 404)
        code, _, body = self.c.req("GET", "/some/spa/route", raw=True)
        self.assertEqual(body, self.fs.state.web["index.html"])
        # new server version -> new copy
        self.fs.state.web["app.js"] = b"const v2=1;"
        self.fs.state.version = "v2"
        self.c.req("POST", "/client/v1/sync", {})
        self.wait(lambda: self.app.mirror.version == "v2", "web mirror v2")
        code, _, body = self.c.req("GET", "/app.js", raw=True)
        self.assertEqual(body, b"const v2=1;")
        # the old copy is removed right after the switch (the switch itself is what `version` shows)
        self.wait(lambda: len([d for d in os.listdir(self.app.mirror.web_dir) if d.startswith("v-")]) == 1,
                  "old web copy removed", timeout=10)


class TestOutbox(Base):
    def post_note(self, text, key=None):
        h = {"Idempotency-Key": key} if key else None
        return self.c.req("POST", f"/app/v1/events/{EV}/notes", {"text": text}, headers=h)

    def test_online_write_passes_through(self):
        self.login()
        code, d = self.post_note("hello")
        self.assertEqual(code, 201, d)
        self.assertEqual(d["text"], "hello")
        self.assertEqual(self.fs.state.applied, 1)
        self.assertEqual(self.status()["outbox"], 0)
        # the server saw an Idempotency-Key and its own CSRF token, not the page's
        req = [r for r in self.fs.state.requests if r[1].endswith("/notes")][0]
        self.assertTrue(req[2].get("Idempotency-Key"))
        self.assertNotEqual(req[2].get("X-CSRF-Token"), self.app.config["local_csrf"])

    def test_offline_queue_then_flush_exactly_once(self):
        self.login()
        self.fs.state.down = True
        self.app.engine.set_online(False, "test")
        code, d = self.post_note("one")
        self.assertEqual(code, 202, d)
        self.assertTrue(d["queued"])
        code2, d2 = self.post_note("two")
        self.assertEqual(code2, 202)
        # retried by the page with the same key: not queued twice
        code3, d3 = self.post_note("two", key=d2["key"])
        self.assertEqual(d3["id"], d2["id"])
        s = self.status()
        self.assertEqual(s["outbox"], 2)
        self.assertFalse(s["online"])
        code, items = self.c.req("GET", "/client/v1/outbox")
        self.assertEqual([i["body"]["text"] for i in items], ["one", "two"])
        # the first send is applied but its answer is lost -> resent with the same key -> replayed, not re-applied
        self.fs.state.drop_response_once.add(f"/app/v1/events/{EV}/notes")
        self.fs.state.down = False
        self.c.req("POST", "/client/v1/sync", {})
        self.wait(lambda: self.app.db.pending() == 0 and self.app.engine.online, "flush", timeout=60)
        self.assertEqual([n["text"] for n in self.fs.state.notes], ["one", "two"])
        self.assertEqual(self.fs.state.applied, 2)
        sent = [r for r in self.fs.state.requests if r[1].endswith("/notes")]
        keys = [r[2]["Idempotency-Key"] for r in sent]
        self.assertGreaterEqual(len(sent), 3)                  # one resend
        self.assertEqual(keys[0], keys[1])
        self.assertEqual(self.status()["outbox"], 0)

    def test_a_waiting_note_can_be_changed_or_deleted(self):
        self.login()
        self.settle()
        self.fs.state.down = True
        self.app.engine.set_online(False, "test")
        ids = [self.post_note(t)[1]["id"] for t in ("team 4911 is fast", "wrong", "stays")]
        amend = lambda i, t: self.c.req("PATCH", f"/client/v1/outbox/{i}", {"text": t})[0]
        self.assertEqual([amend(ids[0], "team 4912 is fast"), amend(ids[1], None), amend(ids[0], "  "), amend(999, "x")], [200, 200, 422, 404])
        self.assertEqual([i["body"]["text"] for i in self.c.req("GET", "/client/v1/outbox")[1]], ["team 4912 is fast", "stays"])
        self.fs.state.down = False
        self.c.req("POST", "/client/v1/sync", {})
        self.wait(lambda: self.app.db.pending() == 0 and self.app.engine.online, "flush")
        self.assertEqual([n["text"] for n in self.fs.state.notes], ["team 4912 is fast", "stays"])
        self.assertEqual(amend(ids[2], "too late"), 404)                          # sent: the page changes the server's note then

    def test_a_note_the_server_may_have_is_changed_behind_it(self):
        """It went out and the answer got lost: changed or deleted here, it is neither doubled nor left as it was."""
        self.login()
        self.settle()
        db, e = self.app.db, self.app.engine
        for text, then, want in (("one", "one, really", ["one, really"]), ("two", None, ["one, really"])):
            self.fs.state.down = True
            e.set_online(False, "test")
            oid = self.post_note(text)[1]["id"]
            self.fs.state.down = False
            self.assertEqual(e._send(db.claim(oid), self.app.session.credentials()).status, 201)       # applied; its answer never came
            self.fs.state.down = True
            self.assertEqual(self.c.req("PATCH", f"/client/v1/outbox/{oid}", {"text": "while it is sent"})[0], 200)
            db.set_state(oid, "queued", error="no answer")
            self.assertEqual(self.c.req("PATCH", f"/client/v1/outbox/{oid}", {"text": then})[0], 200)
            self.assertEqual(self.c.req("GET", "/client/v1/outbox")[1][0]["then"], {"text": then})
            self.fs.state.down = False
            self.c.req("POST", "/client/v1/sync", {})
            self.wait(lambda: db.pending() == 0 and e.online, "flush", timeout=60)
            self.assertEqual([n["text"] for n in self.fs.state.notes], want)
        self.assertEqual(self.fs.state.applied, 2)

    def test_a_refused_note_keeps_what_was_written_last(self):
        self.login()
        self.settle()
        self.fs.state.down = True
        self.app.engine.set_online(False, "test")
        db, who = self.app.db, self.app.session.who
        a, b = (db.enqueue("POST", f"/app/v1/events/{EV}/notes", "application/json", b'{"text": "<b>", "team": "frc1"}', self.fs.url, who)["id"] for _ in range(2))
        for i in (a, b):
            db.claim(i)
        self.assertTrue(db.amend(a, who["id"], "<i>") and db.amend(b, who["id"], None))
        self.assertFalse(db.amend(a, 77, "not theirs"))
        for i in (a, b):
            db.refused(i, 422, b"{}", "must be plain text")
        self.assertEqual([(i["id"], i["state"], i["body"], i["then"]) for i in db.items()], [(a, "failed", {"text": "<i>", "team": "frc1"}, None)])

    def test_write_while_offline_survives_restart(self):
        self.login()
        self.fs.state.down = True
        self.app.engine.set_online(False, "test")
        self.post_note("durable")
        self.app.shutdown()
        self.app = App(self.app.data_dir, port=0, server_url=self.fs.url, bundled_web=os.path.join(HERE, "x"))
        self.app.config.update(interval=3600, probe_interval=3600)
        self.c = Local(self.app)
        self.fs.state.down = False
        self.app.start()
        self.wait(lambda: self.app.db.pending() == 0 and self.fs.state.applied == 1, "flush after restart")
        self.assertEqual(self.fs.state.notes[0]["text"], "durable")

    def test_conflict_surfaced(self):
        self.login()
        self.fs.state.down = True
        self.app.engine.set_online(False, "test")
        code, d = self.c.req("PUT", f"/app/v1/events/{EV}/picklists/main", {"base_version": 1, "data": {"stars": ["frc2"]}})
        self.assertEqual(code, 202)
        self.fs.state.picklist = {"version": 5, "data": {"stars": ["frc9"]}}   # someone else changed it meanwhile
        self.fs.state.down = False
        self.c.req("POST", "/client/v1/sync", {})
        self.wait(lambda: self.app.db.count("conflict") == 1, "conflict")
        s = self.status()
        conf = [e for e in s["errors"] if e["kind"] == "conflict"]
        self.assertEqual(len(conf), 1)
        self.assertEqual(conf[0]["response"]["detail"]["current"]["version"], 5)
        self.assertEqual(s["outbox"], 0)
        code, items = self.c.req("GET", "/client/v1/outbox")
        self.assertEqual(items[0]["state"], "conflict")
        code, _ = self.c.req("DELETE", f"/client/v1/outbox/{items[0]['id']}")
        self.assertEqual(code, 204)
        self.assertEqual([e for e in self.status()["errors"] if e["kind"] == "conflict"], [])

    def pl_put(self, stars, base=1, marks=None, **data):
        return self.c.req("PUT", f"/app/v1/events/{EV}/picklists/main", {"base_version": base, "data": {"stars": stars, **data},
                                                                         **({} if marks is None else {"base_marks": {"taken": marks}})})

    def test_offline_picklist_saves_are_merged(self):
        """Two picklist clicks offline (both based on version 1): one change to send, no conflict with ourselves."""
        self.login()
        self.settle()                                            # (the sign-in's sync would try the first save)
        self.fs.state.down = True
        self.app.engine.set_online(False, "test")
        c1, d1 = self.pl_put(["frc1", "frc2"])
        c2, d2 = self.pl_put(["frc1", "frc2", "frc3"])
        self.assertEqual((c1, c2), (202, 202))
        self.assertEqual(d2["id"], d1["id"])                     # merged into the first, still-unsent save
        _, items = self.c.req("GET", "/client/v1/outbox")
        self.assertEqual(len(items), 1)
        self.assertEqual(items[0]["body"]["data"]["stars"], ["frc1", "frc2", "frc3"])
        self.assertEqual(items[0]["key"], d2["key"])
        self.assertEqual(self.status()["outbox"], 1)
        self.fs.state.down = False
        self.c.req("POST", "/client/v1/sync", {})
        self.wait(lambda: self.app.db.pending() == 0 and self.app.engine.online, "flush")
        self.assertEqual(self.fs.state.picklist, {"version": 2, "data": {"stars": ["frc1", "frc2", "frc3"]}})
        self.assertEqual(self.app.db.count("conflict"), 0)
        self.assertEqual([e for e in self.status()["errors"] if e["kind"] == "conflict"], [])

    def test_picklist_save_after_a_tried_one_is_rebased(self):
        """The first save was already tried (the connection dropped): the second can't merge into it, so it is rebased
        onto the version the first one creates instead of conflicting with it."""
        self.login()
        self.settle()
        self.fs.state.down = True                                # online as far as the client knows: tries at once
        c1, d1 = self.pl_put(["frc1", "frc2"])
        self.assertEqual(c1, 202, d1)
        self.wait(lambda: not self.app.engine.online, "offline after the failed send")
        self.assertEqual(self.app.db.get(d1["id"])["attempts"], 1)
        c2, d2 = self.pl_put(["frc1", "frc2", "frc3"])
        self.assertNotEqual(d2["id"], d1["id"])
        c3, d3 = self.pl_put(["frc1", "frc2", "frc3", "frc4"])  # (this one merges into the second)
        self.assertEqual(d3["id"], d2["id"])
        self.fs.state.down = False
        self.c.req("POST", "/client/v1/sync", {})
        self.wait(lambda: self.app.db.pending() == 0 and self.app.engine.online, "flush")
        self.assertEqual(self.app.db.count("conflict"), 0, self.app.db.items())
        self.assertEqual(self.fs.state.picklist, {"version": 3, "data": {"stars": ["frc1", "frc2", "frc3", "frc4"]}})

    def tried_then(self, first, theirs, second):
        """`first` was tried when the connection dropped, a teammate saved `theirs` meanwhile, `second` waits behind `first`;
        then the connection is back"""
        self.login()
        self.settle()
        self.fs.state.down = True
        _, d1 = self.pl_put(**first)
        self.wait(lambda: not self.app.engine.online, "offline after the failed send")
        self.assertEqual(self.app.db.get(d1["id"])["attempts"], 1)
        self.fs.state.pl_hist[1] = self.fs.state.picklist["data"]
        self.fs.state.picklist = {"version": 2, "data": theirs}
        self.pl_put(**second)
        self.assertEqual(len(self.app.db.items()), 2)
        self.fs.state.down = False
        self.c.req("POST", "/client/v1/sync", {})
        self.wait(lambda: self.app.db.pending() == 0 and self.app.engine.online, "flush")

    def test_a_teammates_list_survives_two_late_saves(self):
        """The server put the first save (only a taken mark) together with a teammate's new list. The second one, made
        without knowing that list, must not go out as if it were built on it: that would put the old stars back."""
        self.tried_then(dict(stars=["frc1"], taken=["frc7"]), {"stars": ["frc1", "frc9"]}, dict(stars=["frc1"], taken=["frc7", "frc8"]))
        self.assertEqual(self.fs.state.picklist["data"]["stars"], ["frc1", "frc9"])
        self.assertEqual(self.app.db.count("conflict"), 0, self.app.db.items())

    def test_two_different_lists_are_a_question_not_an_overwrite(self):
        self.tried_then(dict(stars=["frc1"], taken=["frc7"]), {"stars": ["frc1", "frc9"]}, dict(stars=["frc1", "frc5"], taken=["frc7"]))
        self.assertEqual(self.fs.state.picklist["data"]["stars"], ["frc1", "frc9"])
        self.assertEqual(self.app.db.count("conflict"), 1, self.app.db.items())

    def test_a_mark_taken_back_while_its_save_was_on_the_way_is_taken_back(self):
        """Marked taken (the save was tried when the connection dropped), then undone, with a teammate's mark in between
        (CL-3): the undo compares with the marks the first save left, not with the ones before it."""
        self.tried_then(dict(stars=["frc1"], taken=["frc7"], marks=[]), {"stars": ["frc1"], "taken": ["frc3"]},
                        dict(stars=["frc1"], taken=[], marks=[]))
        self.assertEqual(self.fs.state.picklist["data"]["taken"], ["frc3"])
        self.assertEqual(self.app.db.count("conflict"), 0, self.app.db.items())

    def test_later_save_on_a_newer_base_is_not_rebased(self):
        """A queued save made after the page saw a newer version (another base) is left alone: a real conflict stays
        a conflict for the user to resolve."""
        self.login()
        self.settle()
        self.fs.state.down = True
        self.app.engine.set_online(False, "test")
        self.pl_put(["frc2"], base=1)
        self.pl_put(["frc9"], base=7)
        self.assertEqual(len(self.app.db.items()), 2)
        self.fs.state.down = False
        self.c.req("POST", "/client/v1/sync", {})
        self.wait(lambda: self.app.db.pending() == 0, "flush")
        self.assertEqual(self.app.db.count("conflict"), 1)
        self.assertEqual(self.fs.state.picklist["data"]["stars"], ["frc2"])

    def test_queued_changes_stay_with_their_server(self):
        """Pointing the client at another server never sends the old server's queued changes there (CLIENT-24)."""
        self.login()
        self.settle()
        self.fs.state.down = True
        self.app.engine.set_online(False, "test")
        code, d = self.post_note("for the first server")
        self.assertEqual(code, 202)
        other = FakeServer().start()
        self.addCleanup(other.stop)
        code, _ = self.c.req("PUT", "/client/v1/config", {"server": other.url, "confirm": True})
        self.assertEqual(code, 200)
        s = self.status()
        self.assertEqual(s["outbox"], 0)
        self.assertEqual(s["outbox_held"], [{"server": self.fs.url, "n": 1}])
        self.wait(lambda: self.app.engine.online and not self.status()["connecting"], "connected to the other server")
        code, _ = self.c.req("POST", "/client/v1/login", {"username": "scout", "password": "pw-scout-1"})
        self.assertEqual(code, 200)
        self.sync()
        self.assertEqual(other.state.notes, [])
        self.assertEqual(self.app.db.pending(), 1)
        # back to the first server: sent there
        self.fs.state.down = False
        self.c.req("PUT", "/client/v1/config", {"server": self.fs.url, "confirm": True})
        self.wait(lambda: self.app.engine.online, "back")
        self.login()
        self.wait(lambda: [n["text"] for n in self.fs.state.notes] == ["for the first server"], "sent to its server")
        self.assertEqual(other.state.notes, [])

    def test_queued_changes_stay_with_their_person(self):
        """A shared pit laptop (CL-1): what a scout wrote offline is never sent as the coach who signs in next."""
        self.login()
        self.settle()
        self.fs.state.down = True
        self.app.engine.set_online(False, "test")
        self.assertEqual(self.post_note("by the scout")[0], 202)
        self.fs.state.down = False
        self.login("coach", "pw-admin-1")
        s = self.sync()
        self.assertEqual((self.fs.state.notes, s["outbox"]), ([], 0))
        self.assertEqual(s["outbox_others"], [{"name": "Scout One", "n": 1}])
        self.assertEqual(self.c.req("GET", "/client/v1/outbox")[1], [])      # (not the coach's to read or discard)
        self.assertEqual(self.post_note("by the coach")[0], 201)
        self.login()
        self.wait(lambda: len(self.fs.state.notes) == 2, "the scout's note")
        self.assertEqual([(n["text"], n["by"]) for n in self.fs.state.notes],
                         [("by the coach", "Coach"), ("by the scout", "Scout One")])
        self.assertEqual(self.status()["outbox_others"], [])
        self.wait(lambda: self.app.db.pending() == 0, "the server's answer to it")
        # nobody here to write it for: refused, not kept for whoever signs in next
        self.c.req("POST", "/client/v1/logout", {})
        self.assertEqual(self.post_note("by nobody")[0], 401)
        self.assertEqual(self.app.db.pending(), 0)

    def test_a_file_of_an_older_client_is_taken_over(self):
        """Its queued changes have no owner: they are the person's who is signed in when it is updated."""
        self.login()
        self.app.shutdown()
        path = os.path.join(self.app.data_dir, "client.sqlite3")
        db = sqlite3.connect(path)
        db.executescript("""DROP TABLE outbox;
            CREATE TABLE outbox(id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT UNIQUE NOT NULL, method TEXT NOT NULL,
            path TEXT NOT NULL, ctype TEXT, body BLOB, created REAL NOT NULL, updated REAL NOT NULL,
            state TEXT NOT NULL DEFAULT 'queued', attempts INTEGER NOT NULL DEFAULT 0, status INTEGER, response BLOB,
            error TEXT, server TEXT);""")
        db.execute("INSERT INTO outbox(key,method,path,ctype,body,created,updated,server) VALUES(?,?,?,?,?,1,1,?)",
                   ("k-old", "POST", f"/app/v1/events/{EV}/notes", "application/json", b'{"text": "from before"}', self.fs.url))
        db.commit()
        db.close()
        self.app = App(self.app.data_dir, port=0, server_url=self.fs.url, bundled_web=os.path.join(HERE, "x"))
        self.app.config.update(interval=3600, probe_interval=3600)
        self.c = Local(self.app)
        self.app.start()
        self.wait(lambda: self.fs.state.notes, "sent after the update")
        self.assertEqual(self.fs.state.notes, [{"id": 1, "text": "from before", "by": "Scout One"}])

    def test_a_full_disk_sends_directly_or_says_so(self):
        """Nothing can be queued on a full disk (CL-8): online the change goes straight out, offline the page hears why."""
        self.login()
        self.settle()

        def full(*a, **kw):
            raise sqlite3.OperationalError("database or disk is full")
        self.app.db.enqueue = full
        self.assertEqual(self.post_note("online")[0], 201)
        self.assertEqual([n["text"] for n in self.fs.state.notes], ["online"])
        self.fs.state.down = True
        self.app.engine.set_online(False, "test")
        code, d = self.post_note("offline")
        self.assertEqual((code, d["detail"]), (507, "This computer's disk is full. Free some space, then try again."))

    def test_online_conflict_answered_directly(self):
        self.login()
        code, d = self.c.req("PUT", f"/app/v1/events/{EV}/picklists/main", {"base_version": 0, "data": {"stars": ["frc2"]}})
        self.assertEqual(code, 409)
        self.assertEqual(d["detail"]["current"]["version"], 1)
        self.assertEqual(self.app.db.items(), [])

    def test_offline_reads(self):
        self.login()
        code, d = self.c.req("GET", "/app/v1/session")
        self.assertEqual(code, 200)
        self.assertEqual(d["csrf"], self.app.config["local_csrf"])          # never the server's token
        self.fs.state.down = True
        self.app.engine.set_online(False, "test")
        code, d = self.c.req("GET", "/app/v1/session")
        self.assertEqual(code, 200)
        self.assertEqual(d["user"]["display_name"], "Scout One")
        self.assertTrue(d.get("offline"))
        code, d = self.c.req("GET", f"/app/v1/events/{EV}/whatever")
        self.assertEqual(code, 503)
        self.assertTrue(d["offline"])


class TestFailover(Base):
    """The same server through a second address (tunnel + Tailscale): used when the main one fails, and left again
    once the main one answers; the session, outbox and sync state carry over."""

    def alt(self):
        a = FakeServer()
        a.state = a.httpd.state = self.fs.state            # same server, another address
        self.addCleanup(a.stop)
        return a.start()

    def test_switch_to_alternate_and_back(self):
        self.login()
        alt = self.alt()
        code, d = self.c.req("PUT", "/client/v1/config", {"alt_servers": [alt.url, alt.url]})
        self.assertEqual(code, 200, d)
        self.assertEqual(d["config"]["alt_servers"], [alt.url])
        self.sync()
        self.fs.httpd.down = True                          # the main address stops answering
        e = self.app.engine
        e.set_online(False, "test")
        self.c.req("POST", "/client/v1/sync", {})
        self.wait(lambda: e.online and self.app.server.base == alt.url, "failover")
        s = self.status()
        self.assertEqual(s["active_server"], alt.url)
        self.assertEqual(s["server"], self.fs.url)
        self.assertTrue(s["signed_in"])
        # writes and syncs go through the alternate with the same session
        code, d = self.c.req("POST", f"/app/v1/events/{EV}/notes", {"text": "via alt"})
        self.assertEqual(code, 201, d)
        self.settle()                                      # the sync the reconnect kicked off: before the change below
        self.fs.state.put(f"api/{EV}/m/qm3.json", b'{"m":3}')
        n = len(self.bundle_requests())
        self.sync()
        self.assertEqual(self.local(f"api/{EV}/m/qm3.json"), b'{"m":3}')
        self.assertEqual(len(self.bundle_requests()), n + 1)   # a delta: the cursor survived the switch
        # the main address answers again -> back to it at the next check
        self.fs.httpd.down = False
        e.primary_check_at = 0
        self.c.req("POST", "/client/v1/sync", {})
        self.wait(lambda: self.app.server.base == self.fs.url, "back to the main address")

    def test_no_alternates_stays_offline(self):
        self.fs.httpd.down = True
        e = self.app.engine
        e.set_online(False, "test")
        self.assertFalse(e.probe())
        self.assertEqual(self.app.server.base, self.fs.url)

    def test_alternate_of_another_server_not_used(self):
        other = FakeServer().start()
        self.addCleanup(other.stop)
        other.state.version = self.fs.state.version
        self.app.engine.server_info = {"name": "Team server"}     # what the main address said it is
        self.app.config.update(alt_servers=[other.url])           # answers as "Fake": a different server
        self.fs.httpd.down = True
        self.assertFalse(self.app.engine.probe())
        self.assertEqual(self.app.server.base, self.fs.url)

    def test_bad_alt_servers_rejected(self):
        for bad in ("nope", ["ftp://x"], ["http://a"] * 6, [5]):
            code, d = self.c.req("PUT", "/client/v1/config", {"alt_servers": bad})
            self.assertEqual(code, 422, (bad, d))


class TestSecurity(Base):
    def test_session_never_reaches_the_page(self):
        code, hdrs, b = self.c.req("POST", "/app/v1/auth/login", {"username": "scout", "password": "pw-scout-1"},
                                   raw=True)
        self.assertEqual(code, 200, b)
        cookies = " ".join(hdrs.get_all("Set-Cookie") or [])
        self.assertNotIn("cs_session", cookies)
        server_tok = self.app.session.d["cookies"]["cs_session"]
        self.assertNotIn(server_tok.encode(), b)
        self.assertNotIn(self.app.session.csrf.encode(), b)
        self.assertEqual(json.loads(b)["csrf"], self.app.config["local_csrf"])
        sess_file = os.path.join(self.app.data_dir, "session.json")
        if os.name != "nt":
            self.assertEqual(os.stat(sess_file).st_mode & 0o777, 0o600)
            self.assertEqual(os.stat(os.path.join(self.app.data_dir, "config.json")).st_mode & 0o777, 0o600)

    def test_control_api_protection(self):
        ok = self.c.req("GET", "/client/v1/status")[0]
        self.assertEqual(ok, 200)
        no_tok = Local(self.app, token=False)
        self.assertEqual(no_tok.req("GET", "/client/v1/status")[0], 403)
        bad_tok = Local(self.app, token="x" * 43)
        self.assertEqual(bad_tok.req("POST", "/client/v1/sync", {})[0], 403)
        evil = Local(self.app, origin="https://evil.example")
        self.assertEqual(evil.req("PUT", "/client/v1/config", {"server": "https://evil.example"})[0], 403)
        other_port = Local(self.app, origin="http://127.0.0.1:8080")       # cookies are not port-isolated
        self.assertEqual(other_port.req("POST", "/client/v1/login", {"username": "a", "password": "b"})[0], 403)
        null = Local(self.app, origin="null")
        self.assertEqual(null.req("GET", "/client/v1/status")[0], 403)
        xsite = Local(self.app, origin=False)
        self.assertEqual(xsite.req("GET", "/client/v1/status", headers={"Sec-Fetch-Site": "cross-site"})[0], 403)
        self.assertEqual(xsite.req("GET", "/client/v1/status", headers={"Sec-Fetch-Site": "same-site"})[0], 403)
        rebind = Local(self.app)
        rebind.host = "attacker.example:%d" % self.app.port                 # DNS rebinding
        self.assertEqual(rebind.req("GET", "/client/v1/status")[0], 403)
        self.assertEqual(rebind.req("GET", "/")[0], 403)
        # the same gate covers the data and the proxy
        self.assertEqual(no_tok.req("GET", f"/api/{EV}/event.json")[0], 403)
        self.assertEqual(evil.req("GET", "/app/v1/session")[0], 403)
        # page writes need the local CSRF token
        code, _ = self.c.req("POST", f"/app/v1/events/{EV}/notes", {"text": "x"}, headers={"X-CSRF-Token": "nope"})
        self.assertEqual(code, 403)
        # config is validated
        self.assertEqual(self.c.req("PUT", "/client/v1/config", {"media": "everything"})[0], 422)
        self.assertEqual(self.c.req("PUT", "/client/v1/config", {"server": "ftp://x"})[0], 422)
        self.assertEqual(self.c.req("PUT", "/client/v1/config", {"events": ["../etc"]})[0], 422)

    def test_test_endpoint(self):
        code, d = self.c.req("POST", "/client/v1/test", {"server": self.fs.url})
        self.assertEqual(code, 200)
        self.assertTrue(d["ok"], d)
        self.assertEqual(d["version"], "v1")
        self.assertIsInstance(d["latency_ms"], int)
        code, d = self.c.req("POST", "/client/v1/test", {"server": "http://127.0.0.1:9"})
        self.assertFalse(d["ok"])
        self.assertIn("refused", d["error"])
        self.assertTrue(d["error"][0].isupper(), d)
        # an https:// address on a plain-http server -> "doesn't use HTTPS" + the http:// address to try
        code, d = self.c.req("POST", "/client/v1/test", {"server": self.fs.url.replace("http://", "https://")})
        self.assertFalse(d["ok"])
        self.assertIn("doesn't use HTTPS", d["error"], d)
        self.assertEqual(d["suggest"], self.fs.url)
        # this client's own address
        code, d = self.c.req("POST", "/client/v1/test", {"server": f"http://localhost:{self.app.port}"})
        self.assertIn("own address", d["error"], d)
        # something that isn't Cyber-Scout, and an old Cyber-Scout without /app/v1/info
        import functools
        import http.server
        import threading
        site = os.path.join(self.tmp, "www")
        os.makedirs(site)
        class Quiet(http.server.SimpleHTTPRequestHandler):
            def log_message(self, *a):
                pass
        h = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=site))
        threading.Thread(target=h.serve_forever, daemon=True).start()
        self.addCleanup(h.server_close)
        self.addCleanup(h.shutdown)
        url = f"http://127.0.0.1:{h.server_address[1]}"
        code, d = self.c.req("POST", "/client/v1/test", {"server": url})
        self.assertIn("isn't Cyber-Scout", d["error"], d)
        with open(os.path.join(site, "index.html"), "w") as f:
            f.write("<title>Cyber-Scout</title>")
        code, d = self.c.req("POST", "/client/v1/test", {"server": url})
        self.assertIn("without offline sync", d["error"], d)

    def test_login_errors_and_logout(self):
        code, d = self.c.req("POST", "/client/v1/login", {"username": "scout", "password": "wrong"})
        self.assertEqual(code, 401)
        self.assertEqual(d["detail"], "Invalid username or password")      # (sentence case, CLIENT-28)
        self.login()
        self.assertTrue(self.status()["signed_in"])
        code, _ = self.c.req("POST", "/client/v1/logout", {})
        self.assertEqual(code, 200)
        s = self.status()
        self.assertFalse(s["signed_in"])
        self.assertEqual(self.fs.state.sessions, {})


def make_tar(members):
    """members: list of (TarInfo kwargs, data|None)."""
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz") as tf:
        for kw, data in members:
            ti = tarfile.TarInfo(kw.pop("name"))
            for k, v in kw.items():
                setattr(ti, k, v)
            if data is not None:
                ti.size = len(data)
                tf.addfile(ti, io.BytesIO(data))
            else:
                tf.addfile(ti)
    return buf.getvalue()


class TestLocalServer(Base):
    def test_unread_bodies_dont_break_keep_alive(self):
        """Control POSTs that answer without reading their body (logout {}, gpu {}, a 405) must drain it, or the next
        request on the same keep-alive connection is parsed as "{}GET ..." (501, CLIENT-9)."""
        import http.client
        h = http.client.HTTPConnection("127.0.0.1", self.app.port, timeout=10)
        ck = {"Cookie": f"cs_client={self.app.config['token']}; cs_csrf={self.app.config['local_csrf']}",
              "Origin": self.c.base, "Content-Type": "application/json"}
        for method, path in (("POST", "/client/v1/logout"), ("POST", "/client/v1/processing/gpu"),
                             ("POST", "/index.html"), ("POST", "/client/v1/nope")):
            h.request(method, path, body=b'{"x": 1}', headers=ck)
            r = h.getresponse()
            r.read()
            self.assertNotEqual(r.status, 501, (method, path))
            h.request("GET", "/client/v1/status", headers=ck)
            r = h.getresponse()
            body = r.read()
            self.assertEqual(r.status, 200, (method, path, body[:200]))
        h.close()

    def test_one_client_per_data_folder(self):
        from csclient.app import DataDirInUse
        with self.assertRaises(DataDirInUse) as cm:
            App(self.app.data_dir, port=0, bundled_web=os.path.join(HERE, "nonexistent"))
        self.assertEqual(cm.exception.info.get("url"), self.app.url)
        # another folder is fine
        other = App(os.path.join(self.tmp, "data2"), port=0, bundled_web=os.path.join(HERE, "nonexistent"))
        other.shutdown()

    def test_server_change_says_connecting(self):
        other = FakeServer().start()
        self.addCleanup(other.stop)
        other.state.latency = 0.5
        code, _ = self.c.req("PUT", "/client/v1/config", {"server": other.url, "confirm": True})
        self.assertEqual(code, 200)
        s = self.status()
        self.assertTrue(s["connecting"] or s["online"], s)
        self.wait(lambda: self.status()["online"] and not self.status()["connecting"], "connected")


class TestPathSafety(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="csc-tar-")
        self.root = os.path.join(self.tmp, "site")
        os.makedirs(self.root)
        self.tmpd = os.path.join(self.tmp, "tmp")

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def test_safe_relpath(self):
        good = {"api/2026x/a.json": "api/2026x/a.json", "api//x/./y.json": "api/x/y.json",
                "media/ev/proxy/q.mp4": "media/ev/proxy/q.mp4"}
        for a, b in good.items():
            self.assertEqual(safe_relpath(a), b)
        for bad in ("/etc/passwd", "../x", "api/../../x", "api/x/../../../y", "C:/x", "c:\\x", "api\\..\\x",
                    "web/index.html", "", "api/x\x00y", "api/CON", "api/x/nul.json", "api/x. ", "\\\\srv\\share"):
            self.assertIsNone(safe_relpath(bad), bad)

    def test_hostile_members_rejected(self):
        ok = b'{"ok":1}'
        evil = b"pwned"
        tar = make_tar([
            ({"name": "/tmp/abs.json"}, evil),
            ({"name": "../escape.json"}, evil),
            ({"name": "api/2026x/../../../escape2.json"}, evil),
            ({"name": "api/2026x/link.json", "type": tarfile.SYMTYPE, "linkname": "/etc/passwd"}, None),
            ({"name": "api/2026x/hard.json", "type": tarfile.LNKTYPE, "linkname": "api/2026x/ok.json"}, None),
            ({"name": "api/2026x/dev", "type": tarfile.CHRTYPE, "devmajor": 1, "devminor": 3}, None),
            ({"name": "api/2026x/fifo", "type": tarfile.FIFOTYPE}, None),
            ({"name": "api/2026x/unrequested.json"}, evil),
            ({"name": "api/2026x/badhash.json"}, evil),
            ({"name": "api/2026x/ok.json"}, ok),
        ])
        p = os.path.join(self.tmp, "b.tar.gz")
        with open(p, "wb") as f:
            f.write(tar)
        expected = {"api/2026x/ok.json": (j(ok), len(ok)), "api/2026x/badhash.json": (j(b"other"), len(evil)),
                    "api/2026x/link.json": (j(ok), 0), "api/2026x/hard.json": (j(ok), 0),
                    "api/2026x/dev": (j(b""), 0), "api/2026x/fifo": (j(b""), 0)}
        written, problems, corrupt = extract_bundle(p, self.root, expected, self.tmpd)
        self.assertFalse(corrupt)
        self.assertEqual(set(written), {"api/2026x/ok.json"})
        self.assertEqual(len(problems), 9, problems)
        found = []
        for d, dirs, fs in os.walk(self.tmp):
            for f in fs:
                found.append(os.path.relpath(os.path.join(d, f), self.tmp))
        self.assertEqual(sorted(found), ["b.tar.gz", os.path.join("site", "api", "2026x", "ok.json")])
        for d, dirs, fs in os.walk(self.root):
            for x in dirs + fs:
                self.assertFalse(os.path.islink(os.path.join(d, x)))

    def test_symlinked_dir_in_mirror_not_followed(self):
        outside = os.path.join(self.tmp, "outside")
        os.makedirs(outside)
        os.makedirs(os.path.join(self.root, "api"))
        os.symlink(outside, os.path.join(self.root, "api", "2026x"))
        data = b"x"
        p = os.path.join(self.tmp, "b.tar.gz")
        with open(p, "wb") as f:
            f.write(make_tar([({"name": "api/2026x/a.json"}, data)]))
        written, problems, _ = extract_bundle(p, self.root, {"api/2026x/a.json": (j(data), 1)}, self.tmpd)
        self.assertEqual(written, {})
        self.assertEqual(os.listdir(outside), [])

    def test_truncated_bundle(self):
        a, b = os.urandom(5000), os.urandom(5000)
        tar = make_tar([({"name": "api/e/a.bin"}, a), ({"name": "api/e/b.bin"}, b)])
        p = os.path.join(self.tmp, "b.tar.gz")
        with open(p, "wb") as f:
            f.write(tar[: len(tar) - 3000])
        written, problems, corrupt = extract_bundle(p, self.root, {"api/e/a.bin": (j(a), 5000),
                                                                   "api/e/b.bin": (j(b), 5000)}, self.tmpd)
        self.assertTrue(corrupt)
        self.assertNotIn("api/e/b.bin", written)
        self.assertFalse(os.path.exists(os.path.join(self.root, "api", "e", "b.bin")))


class TestPlainHttp(unittest.TestCase):
    def test_plain_http_answer_to_https(self):
        """Test connection's "doesn't use HTTPS" (+ suggest http://): OpenSSL words it differently per version; newer
        builds give no reason code, only the text (CI's "[SSL] record layer failure")."""
        import ssl
        from csclient.net import _plain_http
        for msg in ("[SSL: WRONG_VERSION_NUMBER] wrong version number (_ssl.c:1032)",
                    "[SSL] record layer failure (_ssl.c:1010)", "[SSL: HTTP_REQUEST] http request (_ssl.c:1000)",
                    "[SSL] packet length too long (_ssl.c:1000)", "[SSL: UNKNOWN_PROTOCOL] unknown protocol"):
            self.assertTrue(_plain_http(ssl.SSLError(1, msg)), msg)
        self.assertFalse(_plain_http(ssl.SSLError(1, "[SSL: CERTIFICATE_VERIFY_FAILED] certificate verify failed")))
        self.assertFalse(_plain_http(OSError("wrong version number")))


class TestSignedOutByTheServer(Base):
    """The sign-in ran out on the server: this computer's copy stays open, changes wait (CS-1)."""

    NOTES = f"/app/v1/events/{EV}/notes"

    def expire(self):
        self.login()
        self.fs.state.notes.append({"id": 1, "text": "fast"})
        self.assertEqual(self.c.req("GET", self.NOTES)[0], 200)       # a read this computer now has a copy of
        self.fs.state.sessions.clear()

    def test_the_copy_stays_readable_and_changes_wait(self):
        self.expire()
        code, h, b = self.c.req("GET", self.NOTES, raw=True)
        self.assertEqual((code, h["X-CS-Offline"]), (200, "1"))
        self.assertEqual(json.loads(b)[0]["text"], "fast")
        s = self.status()
        self.assertEqual((s["signed_in"], s["user"]), (False, None))
        self.assertEqual(s["local_user"], {"display_name": "Scout One", "role": "scout"})
        d = self.c.req("GET", "/app/v1/session")[1]                    # (what the pages ask first)
        self.assertIsNone(d["user"])
        self.assertEqual(d["local_user"]["display_name"], "Scout One")
        t0 = time.time()
        code, d = self.c.req("POST", f"/app/v1/events/{EV}/notes", {"text": "climbs"})
        self.assertEqual((code, d["queued"]), (202, True))
        self.assertLess(time.time() - t0, 3)
        self.assertEqual(self.c.req("GET", "/app/v1/never-read")[0], 401)            # nothing to show: says sign in
        # after a restart too
        with open(os.path.join(self.app.data_dir, "session.json")) as f:
            self.assertEqual(json.load(f)["local_user"]["username"], "scout")
        self.login()
        self.wait(lambda: len(self.fs.state.notes) == 2, "the queued note")
        self.assertIsNone(self.status()["local_user"])

    def test_signing_out_ends_it(self):
        self.expire()
        self.sync()
        self.assertTrue(self.status()["local_user"])
        self.assertEqual(self.c.req("POST", "/client/v1/logout", {})[0], 200)
        self.assertIsNone(self.status()["local_user"])
        self.assertEqual(self.c.req("GET", self.NOTES)[0], 401)           # the copy went with the sign-out

    def test_a_disabled_account_ends_it(self):
        self.login()
        self.assertEqual(self.c.req("GET", self.NOTES)[0], 200)
        self.assertIsNotNone(self.app.db.cache_get(self.NOTES))
        ss = self.app.session
        ss.absorb_session_json({"user": None, "csrf": "x", "ended": "disabled"})
        self.assertIsNone(ss.local_user)
        self.assertIsNone(self.app.db.cache_get(self.NOTES))              # like a sign-out: also with no network


class TestDeadWifi(Base):
    def test_a_read_with_a_copy_answers_fast(self):
        """Connected, but nothing comes back (OFF-1): a page isn't kept waiting for what this computer already has."""
        self.login()
        notes = f"/app/v1/events/{EV}/notes"
        self.assertEqual(self.c.req("GET", notes)[0], 200)
        self.settle()
        for path in ("/app/v1/session", notes):
            self.app.engine.set_online(True)
            self.fs.state.latency = 12
            t0 = time.time()
            code, d = self.c.req("GET", path)
            self.assertEqual(code, 200)
            self.assertLess(time.time() - t0, 8, path)
        self.wait(lambda: not self.app.engine.online, "offline")
        self.fs.state.latency = 0

    def test_one_slow_read_is_not_offline(self):
        self.login()
        notes = f"/app/v1/events/{EV}/notes"
        self.c.req("GET", notes)
        self.settle()
        self.fs.state.slow_path = (notes, 6)
        code, h, b = self.c.req("GET", notes, raw=True)
        self.assertEqual((code, h["X-CS-Offline"]), (200, "1"))
        self.wait(lambda: not self.app.engine.doubting, "the check")
        self.assertTrue(self.app.engine.online)


class TestServerAddresses(Base):
    def test_another_server_needs_a_yes(self):
        """A page or a link can't quietly point this computer at somebody else's server (SEC-1)."""
        other = FakeServer().start()
        self.addCleanup(other.stop)
        for body in ({"server": other.url}, {"server": other.url, "confirm": "yes"}, {"server": None}):
            code, d = self.c.req("PUT", "/client/v1/config", body)
            self.assertEqual(code, 409, body)
            self.assertIn("Nothing was changed", d["detail"])
        self.assertEqual(self.app.config["server"], self.fs.url)
        self.assertEqual(other.state.requests, [])
        self.assertEqual(self.c.req("PUT", "/client/v1/config", {"server": self.fs.url})[0], 200)     # (the same one)
        self.assertEqual(self.c.req("PUT", "/client/v1/config", {"server": other.url, "confirm": True})[0], 200)
        self.assertEqual(self.app.config["server"], other.url)

    def test_learned_after_signing_in(self):
        lan = "http://192.168.1.20:7560"
        self.fs.state.addresses = [self.fs.url, lan, "https://scout.example.org"]
        self.login()
        self.sync()
        self.wait(lambda: self.app.config["alt_servers"], "addresses")
        self.assertEqual(self.app.config["alt_servers"], [lan, "https://scout.example.org"])

    def test_merge(self):
        from csclient.sync import merge_addresses as mg
        S, T, L = "https://scout.example.org", "https://two.example.org", "http://192.168.1.20:7560"
        self.assertEqual(mg(S, [], [], [{"url": S}, {"url": T}]), {"alt_servers": [T], "learned_servers": [T]})
        self.assertIsNone(mg(S, [T], [T], [{"url": T}]))
        self.assertIsNone(mg(S, [], [], [{"url": L}]))                            # not from https to plain http
        self.assertEqual(mg(L, [], [], [S])["alt_servers"], [S])
        self.assertIsNone(mg(S, [], [T], [T]))                                    # the user removed it: it stays away
        self.assertEqual(mg(S, [L, T], [T], []), {"alt_servers": [L], "learned_servers": []})    # typed stays, stale goes
        self.assertIsNone(mg(S, [], [], ["not a url", 5, None]))
        # from a Tailscale address (encrypted by itself) not to a plain one some other network may have too (SEC-4)
        for ts in ("http://100.101.102.103:7560", "http://pit.tail1234.ts.net:7560"):
            self.assertIsNone(mg(ts, [], [], [L]))
            self.assertEqual(mg(ts, [L], [L], [L, S]), {"alt_servers": [S], "learned_servers": [S]})   # (learned before: goes)
            self.assertEqual(mg(ts, [], [], ["http://100.64.0.9:7560"])["alt_servers"], ["http://100.64.0.9:7560"])
        self.assertEqual(mg("http://100.128.0.1:7560", [], [], [L])["alt_servers"], [L])              # (not Tailscale's)

    def test_a_short_name_may_be_tailscales(self):
        import socket
        from unittest import mock
        from csclient.sync import merge_addresses as mg
        S, L, N = "https://scout.example.org", "http://192.168.1.20:7560", "http://box:7560"
        at = lambda *ips: mock.patch("socket.getaddrinfo", lambda h, p, *a, **k: [(2, 1, 6, "", (ip, 0)) for ip in ips])
        for ips in (["100.101.102.103"], ["fd7a:115c:a1e0::1"], ["192.168.1.20", "100.101.102.103"]):
            with at(*ips):
                self.assertIsNone(mg(N, [], [], [L]), ips)
                self.assertEqual(mg(N, [L], [L], [L, S]), {"alt_servers": [S], "learned_servers": [S]})
        with at("192.168.1.20"):
            self.assertEqual(mg(N, [], [], [L])["alt_servers"], [L])
        with mock.patch("socket.getaddrinfo", side_effect=socket.gaierror("unknown name")):           # away from that network
            self.assertEqual(mg(N, [], [], [L, S])["alt_servers"], [S])
            self.assertIsNone(mg(N, [L, S], [L, S], [L, S]))                                          # what it knows stays


class TestStoredSettings(unittest.TestCase):
    def cfg(self, **d):
        from csclient.store import Config
        tmp = tempfile.mkdtemp(prefix="csc-cfg-")
        self.addCleanup(shutil.rmtree, tmp, True)
        with open(os.path.join(tmp, "config.json"), "w") as f:
            json.dump(d, f)
        return Config(tmp)

    def test_the_old_100_mb_question_is_gone(self):
        self.assertEqual(self.cfg(process_warn_mb=100, process=True)["process_warn_mb"], 0)
        self.assertEqual(self.cfg(process_warn_mb=50, process=True)["process_warn_mb"], 50)     # someone chose that
        self.assertEqual(self.cfg(v=2, process_warn_mb=100)["process_warn_mb"], 100)             # chosen since
        self.assertEqual(self.cfg(process_mode="track", process=True)["process_mode"], "track")
        self.assertEqual(self.cfg(process_mode="track", process=False)["process_mode"], "auto")


if __name__ == "__main__":
    unittest.main()
