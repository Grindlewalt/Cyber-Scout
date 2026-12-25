"""A computer that helps by itself: joining with a machine key (csclient/machine.py), "Start helping", the check-in, what
happens to a match when the program is closed or switched, staying awake.
Run:  python3 -m unittest discover -s client/tests -v"""
import contextlib
import io
import json
import os
import shutil
import signal
import stat
import subprocess
import sys
import tempfile
import time
import unittest
import warnings

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
sys.path.insert(0, HERE)

import csclient.app as A                         # noqa: E402
import csclient.awake as W                       # noqa: E402
import csclient.machine as M                     # noqa: E402
import csclient.processor as PR                  # noqa: E402
import csclient.procsetup as PS                  # noqa: E402
from fakeprocessing import FakeProcessing, wait_for   # noqa: E402
from fakeserver import FakeServer                # noqa: E402
from test_client import Local                    # noqa: E402
from test_processor import EV, Base              # noqa: E402

KEY = "M-7KQ2-M9XA-P4HD-W8NE"
CLIENT = os.path.join(os.path.dirname(HERE), "cyberscout_client.py")


def run_main(*argv):
    """The program's own main() -> (exit code, what it printed, what it printed as errors)."""
    out, err = io.StringIO(), io.StringIO()
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err), warnings.catch_warnings():
        warnings.simplefilter("ignore")           # (of other tests' leftovers: not what the program says)
        code = A.main(list(argv))
    return code, out.getvalue(), err.getvalue()


class TestKeys(unittest.TestCase):
    def test_accepted_forms(self):
        for text, server, want in (
                ("cyberscout:https://scout.example.org#" + KEY, None, "https://scout.example.org"),
                ("cyberscout:http://192.168.1.20:7560#" + KEY, None, "http://192.168.1.20:7560"),
                ("scout.example.org#" + KEY.lower(), None, "https://scout.example.org"),
                ("192.168.1.20:7560#" + KEY, None, "http://192.168.1.20:7560"),
                (f"  {KEY}\n", "http://192.168.1.20:7560", "http://192.168.1.20:7560"),
                ("https://other.example.org#" + KEY, "http://192.168.1.20:7560", "https://other.example.org")):
            self.assertEqual(M.parse_key(text, server), (want, KEY), text)

    def test_refused_with_a_reason(self):
        for text, server, why in ((KEY, None, "which server"), ("", "http://x", "no machine key"),
                                  ("7KQ2-M9XA-P4HD-W8NE", "http://x", "signs in a person"),
                                  ("M-7KQ2", "http://x", "isn't a machine key")):
            with self.assertRaises(M.JoinError) as c:
                M.parse_key(text, server)
            self.assertIn(why, str(c.exception))
            self.assertEqual(c.exception.code, 2)


class TestJoinCommand(unittest.TestCase):
    def setUp(self):
        self.fs = FakeServer().start()
        self.fs.state.machines = {}
        self.tmp = tempfile.mkdtemp(prefix="csc-join-")
        self.data = os.path.join(self.tmp, "data")

    def tearDown(self):
        self.fs.stop()
        shutil.rmtree(self.tmp, ignore_errors=True)

    def cfg(self):
        with open(os.path.join(self.data, "config.json")) as f:
            return json.load(f)

    def test_join_as_the_installer_runs_it(self):
        p = subprocess.run([sys.executable, CLIENT, "--data", self.data, "--join", f"cyberscout:{self.fs.url}#{KEY}",
                            "--join-process", "clip"], capture_output=True, text=True, timeout=60)
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertEqual(p.stderr, "")
        self.assertRegex(p.stdout, r'^Joined http://127\.0\.0\.1:\d+ as ".+"\. It sets itself up .+\n$')
        tok, = self.fs.state.machines
        self.assertNotIn(tok, p.stdout)
        path = os.path.join(self.data, "machine.json")
        with open(path) as f:
            self.assertEqual(json.load(f)["token"], tok)
        if os.name != "nt":
            self.assertEqual(stat.S_IMODE(os.stat(path).st_mode), 0o600)
        c = self.cfg()
        self.assertEqual((c["server"], c["process"], c["process_mode"], c["process_autosetup"]), (self.fs.url, True, "clip", True))
        self.assertEqual([(t, b["processor"]) for t, b in self.fs.state.checkins], [(tok, c["process_id"])])    # it works
        with open(os.path.join(self.data, "logs", "client.log")) as f:
            text = f.read()
        self.assertNotIn(tok, text)
        self.assertNotIn(KEY, text)

    def test_failures_are_one_line_and_a_code(self):
        used = KEY[:-1] + "Z"
        code, out, err = run_main("--data", self.data, "--join", used, "--server", self.fs.url)
        self.assertEqual((code, out), (5, ""))
        self.assertRegex(err, r"^This machine key is wrong, already used or expired: ask an admin for a new one\.\n$")
        self.fs.state.machine_limited = True
        code, out, err = run_main("--data", self.data, "--join", KEY, "--server", self.fs.url)
        self.assertEqual(code, 5)
        self.assertIn("too many tries", err.lower())
        self.fs.state.machine_limited = False
        self.fs.state.machines = None                            # a server from before machine keys
        code, out, err = run_main("--data", self.data, "--join", KEY, "--server", self.fs.url)
        self.assertEqual(code, 5)
        self.assertIn("too old for machine keys", err)
        self.assertEqual(run_main("--data", self.data, "--join", "nonsense")[0], 2)
        code, out, err = run_main("--data", self.data, "--join", KEY, "--server", "http://127.0.0.1:9")
        self.assertEqual((code, err.count("\n")), (4, 1), err)
        self.assertFalse(os.path.exists(os.path.join(self.data, "machine.json")))
        self.assertFalse(os.path.exists(os.path.join(self.data, "config.json")) and self.cfg().get("server"))

    def test_the_same_line_again_is_an_update(self):
        """Its key is used up (CL-6): this computer joined with it and still counts, unless an admin removed it."""
        line = ("--data", self.data, "--join", f"cyberscout:{self.fs.url}#{KEY}")
        self.assertEqual(run_main(*line)[0], 0)
        tok, = self.fs.state.machines
        code, out, err = run_main(*line)
        self.assertEqual((code, err), (0, ""))
        self.assertRegex(out, r'^This computer joined before as ".+", so it goes on helping\.\n$')
        self.assertEqual(list(self.fs.state.machines), [tok])
        self.assertEqual(self.cfg()["process_mode"], "auto")
        self.assertEqual(run_main(*line, "--join-process", "clip")[0], 0)
        self.assertEqual(self.cfg()["process_mode"], "clip")
        self.fs.state.down = True                                # no server: an update goes on without it
        self.assertEqual(run_main(*line)[0], 0)
        self.fs.state.down = False
        # another key that is refused: says why, and this computer goes on as before
        code, out, err = run_main("--data", self.data, "--join", KEY[:-1] + "Z", "--server", self.fs.url)
        self.assertEqual((code, out), (5, ""))
        self.assertRegex(err, r'^This machine key is wrong.+ This computer goes on helping as ".+"\.\n$')
        with open(os.path.join(self.data, "machine.json")) as f:
            self.assertEqual(json.load(f)["token"], tok)
        # switched off by hand here: an update doesn't switch it on
        c = self.cfg()
        with open(os.path.join(self.data, "config.json"), "w") as f:
            json.dump(dict(c, process=False), f)
        self.assertIn("Helping is switched off here", run_main(*line)[1])
        self.assertFalse(self.cfg()["process"])
        # removed on the Machines page: the line must not claim that it helps
        self.fs.state.machines.clear()
        code, out, err = run_main(*line)
        self.assertEqual((code, out), (5, ""))
        self.assertRegex(err, r"^An admin removed this computer on the Machines page.+ask for a new one\.\n$")
        self.fs.state.machine_keys["M-AAAA-BBBB-CCCC-DDDD"] = 4       # the new key brings it back
        self.assertEqual(run_main("--data", self.data, "--join", f"cyberscout:{self.fs.url}#M-AAAA-BBBB-CCCC-DDDD")[0], 0)
        self.assertEqual(len(self.fs.state.machines), 1)

    def test_a_key_for_another_server_moves_only_with_server(self):
        other = FakeServer().start()
        self.addCleanup(other.stop)
        other.state.machines = {}
        self.assertEqual(run_main("--data", self.data, "--join", f"cyberscout:{self.fs.url}#{KEY}")[0], 0)
        key = "M-AAAA-BBBB-CCCC-DDDD"
        other.state.machine_keys = {key: 1}
        line = ("--data", self.data, "--join", f"cyberscout:{other.url}#{key}")
        code, out, err = run_main(*line)
        self.assertEqual(code, 2)
        self.assertIn(f"add --server {other.url}", err)
        self.assertEqual((self.cfg()["server"], len(other.state.machine_keys)), (self.fs.url, 1))
        self.assertEqual(run_main(*line, "--server", other.url)[0], 0)
        self.assertEqual((self.cfg()["server"], len(other.state.machines)), (other.url, 1))

    def test_a_running_client_keeps_the_key(self):
        os.makedirs(self.data)
        lock = A.DirLock(self.data).acquire()
        try:
            code, out, err = run_main("--data", self.data, "--join", KEY, "--server", self.fs.url)
        finally:
            lock.release()
        self.assertEqual(code, 3)
        self.assertIn("the key wasn't used", err)
        self.assertIn(KEY, self.fs.state.machine_keys)


@unittest.skipIf(os.name == "nt", "signals")
class TestStopSignals(unittest.TestCase):
    setUp, tearDown = TestJoinCommand.setUp, TestJoinCommand.tearDown

    def test_told_twice_it_still_gives_the_match_back(self):
        """An update stops the Client through launchd / systemd and then by itself (CL-9): the second signal cut the first
        one's clean stop short, and the match stayed taken."""
        P = self.fs.state.proc = FakeProcessing(("slow",))
        self.assertEqual(run_main("--data", self.data, "--join", f"{self.fs.url}#{KEY}")[0], 0)
        run = "import sys; import csclient.processor as PR, csclient.app as A; PR.IMPORTS = (); sys.exit(A.main(sys.argv[1:]))"
        p = subprocess.Popen([sys.executable, "-c", run, "--data", self.data, "--port", "0", "--no-browser", "--process-python",
                              sys.executable], env=dict(os.environ, PYTHONPATH=os.path.dirname(CLIENT), CS_FAKE_GPU="coreml"),
                             stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        self.addCleanup(p.wait)
        self.addCleanup(p.kill)
        self.assertTrue(wait_for(lambda: any(b.get("stage") == "processing" for b in P.beats), 90), P.beats)
        self.fs.state.latency = 0.4                               # venue Wi-Fi
        t0 = time.time()
        while p.poll() is None and time.time() - t0 < 15:
            p.send_signal(signal.SIGTERM)
            time.sleep(0.05)
        self.assertIsNotNone(p.poll())
        self.assertEqual(P.released, [(f"{EV}_qm1", False, "the Client was closed")])


class Joined(Base):
    """A Client whose computer joined with a machine key; nobody ever signs in on it."""

    def setUp(self):
        super().setUp()
        self.st = self.fs.state
        self.st.machines = {}

    def join(self, mode="auto"):
        return M.join(self.app.config, self.app.machine, self.app.server, f"{self.fs.url}#{KEY}", mode, "Pit laptop")

    def go(self, **cfg):
        self.app.config.update(process=True, **dict({"process_python": sys.executable}, **cfg))
        self.app.processor.wake.set()


class TestMachineWorks(Joined):
    modes = ("ok", "slow")

    def test_it_works_without_anyone_signed_in(self):
        self.join()
        self.go()
        P = self.proc
        self.assertTrue(wait_for(lambda: P.completed), self.pstatus())
        tok, = self.st.machines
        for method, path, h in self.st.requests:
            auth = h.get("Authorization")
            if path.startswith(("/app/v1/processing/", "/app/v1/machines/checkin")):
                self.assertEqual((auth, h.get("Cookie")), ("Bearer " + tok, None), path)
            else:
                self.assertIsNone(auth, path)                     # the token goes nowhere else
        # nobody is signed in: the web app of this computer isn't opened by the token
        self.assertEqual(self.c.req("GET", "/app/v1/sync/events")[0], 401)
        self.c.req("POST", "/client/v1/sync", {})                 # (nothing to sync, and no nagging to sign in)
        self.assertTrue(wait_for(lambda: self.c.req("GET", "/client/v1/status")[1]["errors"] == [], 10))
        s = self.c.req("GET", "/client/v1/status")[1]
        self.assertEqual((s["signed_in"], s["user"], s["errors"]), (False, None, []))
        # the check-in says what it does, with the match
        self.app.processor.checkin.every = 0.2
        M.GAP_S, gap = 0.1, M.GAP_S
        self.addCleanup(setattr, M, "GAP_S", gap)
        self.assertTrue(wait_for(lambda: self.pstatus()["state"] == "processing"), self.pstatus())
        self.app.processor.checkin.kick()
        self.assertTrue(wait_for(lambda: any((b.get("current") or {}).get("stage") == "processing" for _, b in self.st.checkins)))
        b = [b for _, b in self.st.checkins if (b.get("current") or {}).get("stage") == "processing"][-1]
        self.assertEqual((b["current"]["match"], b["mode"], b["state"], b["done"]), (f"{EV}_qm2", "track", "processing", 1))
        self.assertRegex(b["line"], r"^Tracking Q2")
        self.assertRegex(b["client_version"], r"^\d+\.\d+\.\d+\+")
        self.assertEqual(b["gpu"]["kind"], "coreml")
        m = self.pstatus()["machine"]
        self.assertEqual((m["joined"], m["name"], m["paused"]), (True, "Pit laptop", False))

    def test_a_removed_machine_says_so_and_stops_asking_fast(self):
        self.join()
        self.st.machines.clear()                                  # an admin removed it
        self.go()
        self.assertTrue(wait_for(lambda: self.pstatus()["state"] == "error"), self.pstatus())
        s = self.pstatus()
        self.assertIn("no longer connected to the server", s["line"])
        self.assertFalse(s["start"]["ok"])
        code, d = self.c.req("POST", "/client/v1/processing/start", {})
        self.assertEqual(code, 409)
        self.assertIn("no longer connected to the server", d["detail"])
        # an admin who is signed in here can still use the computer
        self.login()
        self.app.processor.wake.set()
        self.assertTrue(wait_for(lambda: self.proc.completed), self.pstatus())


class TestCheckInStates(Joined):
    env = {"CS_FAKE_GPU": "none"}

    def test_a_stuck_computer_still_reports(self):
        self.join("track")                                        # told to track, but it has no GPU
        self.go()
        self.assertTrue(wait_for(lambda: any(b["state"] == "no_gpu" for _, b in self.st.checkins), 20), self.st.checkins)
        b = [b for _, b in self.st.checkins if b["state"] == "no_gpu"][-1]
        self.assertEqual((b["gpu"], b["mode"]), (None, "track"))
        self.assertIn("can't track", b["line"])

    def test_paused_by_the_server_is_shown(self):
        why = "paused on the server by an admin"
        self.proc.paused = why
        self.st.checkin_answer = {"paused": True, "why": why, "name": "Blue laptop"}
        os.environ["CS_FAKE_GPU"] = "coreml"
        self.join()
        self.app.processor.gpu(again=True)
        self.go()
        self.assertTrue(wait_for(lambda: self.pstatus()["line"] == "Paused on the server by an admin"), self.pstatus())
        self.assertTrue(wait_for(lambda: (self.pstatus()["machine"] or {}).get("paused")), self.pstatus()["machine"])
        self.assertEqual(self.pstatus()["machine"]["name"], "Blue laptop")       # renamed on the Machines page

    def test_the_one_time_set_up_and_the_other_addresses(self):
        """A computer that joined with a key only: the Machines page sees it set itself up, and it hears the server's
        other addresses with the check-in (GET /addresses needs a sign-in)."""
        self.st.checkin_answer = {"addresses": ["https://scout.example.org"]}
        os.environ["CS_FAKE_GPU"] = "coreml"

        def install(inst):
            inst.log("downloading Python")
            while not inst.stop():
                time.sleep(0.02)
            raise RuntimeError("stopped")
        orig, PS.Installer.install = PS.Installer.install, install
        self.addCleanup(setattr, PS.Installer, "install", orig)
        self.join()
        self.app.processor.checkin.every = 0.2
        self.app.processor.gpu(again=True)
        self.assertEqual(self.c.req("POST", "/client/v1/processing/start", {})[0], 202)
        self.assertTrue(wait_for(lambda: any(b["state"] == "installing" for _, b in self.st.checkins), 20), self.st.checkins)
        b = [b for _, b in self.st.checkins if b["state"] == "installing"][-1]
        self.assertIn("Setting itself up", b["line"])
        self.assertTrue(wait_for(lambda: "https://scout.example.org" in (self.app.config["learned_servers"] or [])))
        self.c.req("PUT", "/client/v1/processing", {"enabled": False})
        self.assertTrue(wait_for(lambda: self.pstatus()["state"] == "off"), self.pstatus())


class TestOldServer(Joined):
    def test_without_machines_a_signed_in_admin_still_helps(self):
        self.st.machines = None                                   # 404 on /machines/*
        self.login()
        self.turn_on()
        self.assertTrue(wait_for(lambda: self.proc.completed), self.pstatus())
        def asked():
            return sum("/machines/checkin" in p for _, p, _ in self.st.requests)
        self.assertTrue(wait_for(asked, 10))
        for _ in range(3):
            self.app.processor.checkin.kick()
            time.sleep(0.1)
        self.assertEqual(asked(), 1)                              # asked once, then left alone


class TestStartHelping(Joined):
    def fake_setup(self, fail=0):
        """The installer without downloads: `fail` tries fail first."""
        pr, left = self.app.processor, [fail]
        orig = PS.Installer.install

        def install(inst):
            if left[0]:
                left[0] -= 1
                raise RuntimeError("no network")
            inst.log("installing")
            py = PR.venv_python(os.path.join(pr.root, "venv"))
            os.makedirs(os.path.dirname(py), exist_ok=True)
            os.symlink(sys.executable, py)
            return py, {}
        PS.Installer.install = install
        self.addCleanup(setattr, PS.Installer, "install", orig)

    @unittest.skipIf(os.name == "nt", "needs symlinks")
    def test_one_button_from_nothing_to_a_tracked_match(self):
        self.fake_setup()
        self.login()
        self.assertTrue(wait_for(lambda: self.pstatus()["gpu"]))
        o = self.pstatus()["start"]
        self.assertEqual((o["ok"], o["mode"], o["download"]), (True, "track", PS.SIZES["coreml"]["download"]))
        code, d = self.c.req("POST", "/client/v1/processing/start", {})
        self.assertEqual((code, d["started"], d["enabled"], d["mode_setting"]), (202, True, True, "auto"))
        self.assertTrue(wait_for(lambda: self.proc.completed), self.pstatus())

    @unittest.skipIf(os.name == "nt", "needs symlinks")
    def test_a_joined_machine_sets_itself_up_and_tries_again(self):
        self.fake_setup(fail=1)
        retry, PR.SETUP_RETRY_S = PR.SETUP_RETRY_S, 0.5
        self.addCleanup(setattr, PR, "SETUP_RETRY_S", retry)
        self.join()
        self.app.processor.wake.set()
        self.assertTrue(wait_for(lambda: self.pstatus()["state"] == "needs_setup"), self.pstatus())
        self.assertIn("no network. It tries again by itself", self.pstatus()["line"])
        self.app.processor.wake.set()                             # (the 2 min wait is over)
        self.assertTrue(wait_for(lambda: time.time() > self.app.processor.setup_retry_at, 5))
        self.app.processor.wake.set()
        self.assertTrue(wait_for(lambda: self.proc.completed), self.pstatus())

    def test_start_goes_on_the_way_it_was_set(self):
        """"Start helping" without a mode, as the button sends it, keeps "Recording only" (CL-4)."""
        self.login()
        self.c.req("PUT", "/client/v1/processing", {"python": sys.executable, "mode": "clip"})
        code, d = self.c.req("POST", "/client/v1/processing/start", {})
        self.assertEqual((code, d["mode_setting"]), (202, "clip"))

    def test_why_it_cant_start(self):
        P = "/client/v1/processing/start"
        code, d = self.c.req("POST", P, {})
        self.assertEqual(code, 409)
        self.assertIn("Nobody is signed in", d["detail"])
        self.login("scout", "pw-scout-1")
        code, d = self.c.req("POST", P, {})
        self.assertEqual(code, 409)
        self.assertIn("Signed in as Scout One (scout), but only an admin can lend a computer", d["detail"])
        self.login()
        self.assertEqual(self.c.req("POST", P, {"mode": "fast"})[0], 422)
        orig = PS.shutil.disk_usage
        PS.shutil.disk_usage = lambda p: type("U", (), {"free": 1 << 30, "total": 1, "used": 1})()
        self.addCleanup(setattr, PS.shutil, "disk_usage", orig)
        code, d = self.c.req("POST", P, {"mode": "clip"})
        self.assertEqual(code, 409)
        self.assertIn("free", d["detail"])
        self.assertFalse(self.app.processor.enabled)              # nothing was switched on
        self.assertEqual(self.pstatus()["mode_setting"], "auto")

    def test_stop_ends_the_set_up_too(self):
        seen = []

        def install(inst):
            while not inst.stop():
                time.sleep(0.02)
            seen.append("stopped")
            raise RuntimeError("stopped")
        orig, PS.Installer.install = PS.Installer.install, install
        self.addCleanup(setattr, PS.Installer, "install", orig)
        self.login()
        self.c.req("POST", "/client/v1/processing/start", {})
        self.assertTrue(wait_for(lambda: self.pstatus()["state"] == "installing"), self.pstatus())
        self.assertIn("Setting itself up", self.pstatus()["line"])
        self.c.req("PUT", "/client/v1/processing", {"enabled": False})
        self.assertTrue(wait_for(lambda: self.pstatus()["state"] == "off"), self.pstatus())
        self.assertEqual(seen, ["stopped"])


class TestClosingIsNoFailure(Base):
    modes = ("slow",)

    def tracking(self):
        self.login()
        self.turn_on()
        self.assertTrue(wait_for(lambda: self.pstatus()["state"] == "processing" and (self.pstatus()["pct"] or 0) > 5))

    def test_closing_the_client(self):
        self.tracking()
        self.app.shutdown()
        self.assertEqual(self.proc.released, [(f"{EV}_qm1", False, "the Client was closed")])     # sent before it ended

    def test_switching_to_recording(self):
        self.tracking()
        self.c.req("PUT", "/client/v1/processing", {"mode": "clip"})
        self.assertTrue(wait_for(lambda: self.proc.released), self.pstatus())
        self.assertEqual(self.proc.released[0], (f"{EV}_qm1", False, "switched to recording"))
        self.assertEqual(self.pstatus()["failed"], 0)


class TestStopDuringDownload(Base):
    def test_stop_ends_the_download(self):
        P = self.proc
        P.clip = os.urandom(3_000_000)
        started = []

        def slow(h, data, ctype):                                 # 64 KB every 50 ms
            started.append(1)
            h.send_response(200)
            h.send_header("Content-Type", ctype)
            h.send_header("Content-Length", str(len(data)))
            h.end_headers()
            for i in range(0, len(data), 65536):
                h.wfile.write(data[i:i + 65536])
                time.sleep(0.05)
        orig = P.handle

        def handle(h, m, path, q):
            if path.endswith("/clip"):
                h.ranged = lambda data, ctype: slow(h, data, ctype)
            return orig(h, m, path, q)
        P.handle = handle
        self.login()
        self.turn_on()
        self.assertTrue(wait_for(lambda: started), self.pstatus())
        self.c.req("PUT", "/client/v1/processing", {"enabled": False})
        self.assertTrue(wait_for(lambda: P.released, 3), self.pstatus())           # not after the whole clip and the tracking
        self.assertEqual(P.released[0], (f"{EV}_qm1", False, "stopped"))
        self.assertEqual(P.completed, [])


class TestVideoNotKept(Base):
    def test_the_last_result_says_the_server_kept_no_video(self):
        self.proc.media = {"ok": False, "error": "the media folder is read-only"}
        self.login()
        self.turn_on()
        self.assertTrue(wait_for(lambda: self.pstatus()["done"] == 1), self.pstatus())
        last = self.pstatus()["last"]
        self.assertEqual((last["ok"], last["video_kept"], last["video_why"]), (True, False, "the media folder is read-only"))


class FakeHelper:
    def __init__(self, cmd, **kw):
        self.cmd, self.ended = cmd, False
        self.stdin = io.BytesIO()

    def terminate(self):
        self.ended = True

    def wait(self, timeout=None):
        return 0


class TestAwake(unittest.TestCase):
    def test_commands(self):
        w = {"caffeinate": "/usr/bin/caffeinate", "systemd-inhibit": "/usr/bin/systemd-inhibit"}.get
        self.assertEqual(W.command("darwin", 42, w), ["/usr/bin/caffeinate", "-i", "-w", "42"])
        c = W.command("linux", 42, w)
        self.assertEqual((c[0], c[1], c[-1]), ("/usr/bin/systemd-inhibit", "--what=idle:sleep", "cat"))
        self.assertIsNone(W.command("linux", 42, lambda n: None))

    def test_on_and_off_once(self):
        made = []
        k = W.KeepAwake("darwin", popen=lambda cmd, **kw: made.append(FakeHelper(cmd)) or made[-1], which=lambda n: "/x/" + n)
        k.set(True)
        k.set(True)
        self.assertEqual((len(made), k.on), (1, True))
        k.set(False)
        self.assertEqual((made[0].ended, k.on), (True, False))
        k = W.KeepAwake("linux", which=lambda n: None)            # nothing here can do it: no error, no retry
        k.set(True)
        self.assertEqual((k.on, k.failed), (False, True))

    def test_windows(self):
        calls = []
        k = W.KeepAwake("win32", winapi=lambda f: calls.append(f) or 1)
        k.set(True)
        self.assertTrue(wait_for(lambda: calls == [0x80000001], 5), calls)
        self.assertTrue(k.on)
        k.set(False)
        self.assertTrue(wait_for(lambda: calls == [0x80000001, 0x80000000], 5), calls)

    def test_when(self):
        P = PR.Processor.__new__(PR.Processor)
        import threading
        P.stop_ev, P.cfg, P.busy_at = threading.Event(), {"process": True}, 0.0
        P.awake = type("K", (), {"set": lambda s, v: setattr(s, "v", v)})()
        now = time.time()
        for st, busy, enabled, want in (("processing", 0, True, True), ("clip", 0, True, True), ("installing", 0, True, True),
                                        ("idle", now - 600, True, True), ("idle", now - PR.AWAKE_S - 5, True, False),
                                        ("no_gpu", now, True, False), ("off", now, False, False)):
            P.st, P.busy_at, P.cfg["process"] = {"state": st}, busy, enabled
            P._stay_awake()
            self.assertEqual(P.awake.v, want, st)


if __name__ == "__main__":
    unittest.main()
