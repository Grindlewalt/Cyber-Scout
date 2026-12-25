"""site/tools/get-client.sh.in, run for real against a fake downloads site and a fake Client program, in a throw-away home:
connection keys, machine keys (--join, no browser), --process, the icon, lingering on Linux, updates and --uninstall.
launchctl / systemctl / loginctl / open are stand-ins on PATH: nothing of this computer's own is touched."""
import http.server
import json
import os
import plistlib
import shutil
import socket
import socketserver
import subprocess
import sys
import threading
import time
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
BASH = "/bin/bash" if os.path.exists("/bin/bash") else shutil.which("bash")
pytestmark = pytest.mark.skipif(os.name == "nt" or not BASH or not shutil.which("curl"), reason="needs bash and curl")

# the "program": --join answers like the Client does; otherwise it serves the page + PUT client/v1/* on --port
PROGRAM = r'''#!%(py)s
import http.server, json, os, socket, sys
socket.getfqdn = lambda n="": n        # (the look-up http.server does at its start takes very long on some Macs)
a, home = sys.argv[1:], os.environ["HOME"]
open(os.path.join(home, "calls"), "a").write(json.dumps(a) + "\n")
data = os.path.join(home, %(data)r)
if "--join" in a:
    os.makedirs(data, exist_ok=True)
    if os.path.exists(os.path.join(home, "refuse")): sys.exit("That machine key isn't valid (it works once and expires).")
    if os.path.exists(os.path.join(data, "machine.json")): print('This computer joined before as "laptop", so it goes on helping.'); sys.exit(0)
    open(os.path.join(data, "machine.json"), "w").write("{}"); print('Joined http://x as "laptop".'); sys.exit(0)
class H(http.server.BaseHTTPRequestHandler):
    def do_GET(self): self.send_response(200); self.send_header("Set-Cookie", "cs_client=t"); self.end_headers(); self.wfile.write(b"ok")
    def do_PUT(self):
        b = self.rfile.read(int(self.headers["Content-Length"])).decode()
        open(os.path.join(home, "puts"), "a").write(json.dumps([self.path, self.headers.get("Cookie"), json.loads(b)]) + "\n")
        self.send_response(200); self.end_headers()
    def log_message(self, *x): pass
open(os.path.join(home, "pid"), "w").write(str(os.getpid()))
http.server.ThreadingHTTPServer(("127.0.0.1", int(a[a.index("--port") + 1])), H).serve_forever()
'''
# launchctl / systemctl / loginctl / open / uname: write down what was asked; start and stop the program like the real ones
SHIM = r'''#!%(py)s
import os, plistlib, shlex, signal, subprocess, sys, time
n, a, home = os.path.basename(sys.argv[0]), sys.argv[1:], os.environ["HOME"]
if n == "uname": print({"-s": %(sys)r, "-m": %(arch)r}[a[0]]); sys.exit(0)
if n == "sysctl": print("1" if %(arch)r == "arm64" else "0"); sys.exit(0)
open(os.path.join(home, "sys"), "a").write(n + " " + " ".join(a) + "\n")
def start(cmd): subprocess.Popen(cmd, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
def stop():
    try: os.kill(int(open(os.path.join(home, "pid")).read()), signal.SIGTERM); time.sleep(.2); os.remove(os.path.join(home, "pid"))
    except (OSError, ValueError): pass
if n == "launchctl" and a[0] == "bootstrap": start(plistlib.load(open(a[2], "rb"))["ProgramArguments"])
if n == "launchctl" and a[0] == "bootout": stop()
if n == "systemctl" and "enable" in a: start(shlex.split([l for l in open(os.path.join(home, ".config/systemd/user/cyberscout-client.service")) if l.startswith("ExecStart=")][0][10:]))
if n == "systemctl" and "stop" in a: stop()
f = os.path.join(home, "linger")
if n == "loginctl" and "show-user" in a: print("yes" if os.path.exists(f) else "no")
if n == "loginctl" and "enable-linger" in a: sys.exit(1) if os.path.exists(os.path.join(home, "nolinger")) else open(f, "w").close()
if n == "loginctl" and "disable-linger" in a: os.remove(f)
'''


class Server(http.server.ThreadingHTTPServer):
    def server_bind(self):                       # no look-up of this computer's name, as above
        socketserver.TCPServer.server_bind(self)
        self.server_name, self.server_port = self.server_address[:2]


class Box:
    def __init__(self, tmp, system):
        self.mac = system == "Darwin"
        self.home, self.bin, self.www = tmp / "home", tmp / "bin", tmp / "www"
        for d in (self.home, self.bin, self.www):
            d.mkdir()
        self.data = "Library/Application Support/CyberScout" if self.mac else ".local/share/cyberscout"
        arch = "arm64" if self.mac else "x86_64"
        for n in ("launchctl", "open", "uname", "sysctl", "xattr", "sips") if self.mac else ("systemctl", "loginctl", "xdg-open", "uname"):
            (self.bin / n).write_text(SHIM % {"py": sys.executable, "sys": system, "arch": arch})
            (self.bin / n).chmod(0o755)
        name = "cyberscout-client-macos-arm64" if self.mac else "cyberscout-client-linux-x64"
        builds = tmp / "builds"
        builds.mkdir()
        (builds / name).write_text(PROGRAM % {"py": sys.executable, "data": self.data})
        h = type("H", (http.server.SimpleHTTPRequestHandler,), {"log_message": lambda *a: None})
        self.srv = Server(("127.0.0.1", 0), lambda *a, **k: h(*a, directory=str(self.www), **k))
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()
        self.site = f"http://127.0.0.1:{self.srv.server_address[1]}"
        subprocess.run([BASH, str(ROOT / "deploy/client-downloads.sh"), "--out", str(self.www / "downloads"), "--from", str(builds),
                        "--version", "abc1234 2026-01-02", "--site", self.site, "--server", "http://192.168.1.20:7560"],
                       check=True, capture_output=True)
        self.script = (self.www / "downloads/get-client.sh").read_text()
        with socket.socket() as s:
            s.bind(("127.0.0.1", 0))
            self.port = s.getsockname()[1]
        self.env = {"HOME": str(self.home), "PATH": f"{self.bin}:/usr/bin:/bin:/usr/sbin:/sbin", "DISPLAY": ":9"}

    def run(self, *args, **env):
        r = subprocess.run([BASH, "-s", "--", "--port", str(self.port), *args], input=self.script, text=True, capture_output=True,
                           env={**self.env, **env}, cwd=str(self.home), timeout=60)
        r.all = r.stdout + r.stderr
        return r

    def lines(self, f):
        p = self.home / f
        return [json.loads(x) for x in p.read_text().splitlines()] if p.exists() else []

    def asked(self):
        p = self.home / "sys"
        return p.read_text() if p.exists() else ""

    @property
    def icon(self):
        return self.home / ("Applications/Cyber-Scout.app/Contents/MacOS/cyber-scout" if self.mac else ".local/share/applications/cyber-scout.desktop")

    def close(self):
        self.srv.shutdown()
        try:
            os.kill(int((self.home / "pid").read_text()), 15)
        except (OSError, ValueError):
            pass


@pytest.fixture(params=["Darwin", "Linux"])
def box(request, tmp_path):
    b = Box(tmp_path, request.param)
    yield b
    b.close()


KEY, MKEY = "7KQ2-M9XA-P4HD-W8NE", "M-7KQ2-M9XA-P4HD-W8NE"


def test_connection_key_signs_in_through_the_browser_and_leaves_an_icon(box):
    r = box.run("--key", f"cyberscout:http://192.168.1.20:7560#{KEY}")
    assert r.returncode == 0, r.all
    assert json.loads((box.home / box.data / "config.json").read_text()) == {"server": "http://192.168.1.20:7560"}
    assert [c for c in box.lines("calls") if "--join" in c] == []
    for _ in range(50):                                         # (xdg-open runs in the background)
        if "connect?k=" in box.asked():
            break
        time.sleep(0.1)
    assert f"#/connect?k=cyberscout%3Ahttp%3A%2F%2F192.168.1.20%3A7560%23{KEY}" in box.asked()
    assert box.lines("puts") == []                              # nobody asked it to help
    assert "Cyber-Scout, " in r.stdout and str(box.home / "CyberScout/cyberscout-client") in box.icon.read_text()
    if box.mac:
        p = plistlib.loads((box.home / "Applications/Cyber-Scout.app/Contents/Info.plist").read_bytes())
        assert p["CFBundleIdentifier"] == "com.cyberscout.client.launcher" and os.access(box.icon, os.X_OK)
        assert subprocess.run([BASH, "-n", str(box.icon)]).returncode == 0
    else:
        assert "linger" not in box.asked().replace("show-user", "")      # a person's laptop doesn't run on without them


def test_an_invite_link_works_as_the_key(box):
    r = box.run("--key", f"https://scout.example.org/#/connect?k={KEY}")
    assert r.returncode == 0, r.all
    assert json.loads((box.home / box.data / "config.json").read_text()) == {"server": "https://scout.example.org"}


def test_machine_key_joins_without_a_browser(box):
    r = box.run("--key", f"cyberscout:http://192.168.1.20:7560#{MKEY}")
    assert r.returncode == 0, r.all
    calls = box.lines("calls")
    assert calls[0] == ["--join", f"cyberscout:http://192.168.1.20:7560#{MKEY}", "--join-process", "auto"]      # before it starts
    assert len(calls) == 2 and "--join" not in calls[1]
    assert "connect?k=" not in box.asked() and "\nopen " not in box.asked() and "xdg-open" not in box.asked()
    assert MKEY not in r.stdout and 'Joined http://x as "laptop".' in r.stdout and "http://192.168.1.20:7560/#/machines" in r.stdout
    if not box.mac:
        assert (box.home / "linger").exists() and "also when nobody is logged in" in r.stdout


@pytest.mark.parametrize("args,mode", [(["--process"], "auto"), (["--process", "clip"], "clip"), (["--process=track"], "track")])
def test_process_modes_for_a_machine(box, args, mode):
    r = box.run(*args, "--key", f"http://192.168.1.20:7560#{MKEY}", "--no-open")
    assert r.returncode == 0, r.all
    assert box.lines("calls")[0][-1] == mode


def test_process_with_a_connection_key_switches_helping_on(box):
    r = box.run("--key", f"cyberscout:http://192.168.1.20:7560#{KEY}", "--process")
    assert r.returncode == 0, r.all
    assert box.lines("puts") == [["/client/v1/processing", "cs_client=t", {"enabled": True, "mode": "auto"}]]


def test_a_refused_machine_key_is_said_last_and_fails(box):
    (box.home / "refuse").touch()
    r = box.run("--key", f"cyberscout:http://192.168.1.20:7560#{MKEY}")
    assert r.returncode == 1
    assert "the machine key didn't work: That machine key isn't valid" in r.stderr.splitlines()[-1]


def test_running_the_same_line_again_updates_and_goes_on(box):
    line = ["--key", f"cyberscout:http://192.168.1.20:7560#{MKEY}"]
    assert box.run(*line).returncode == 0
    r = box.run(*line)
    assert r.returncode == 0, r.all
    assert 'This computer joined before as "laptop", so it goes on helping.' in r.stdout
    # an admin removed it meanwhile: what the Client says counts, not that it had joined once
    (box.home / "refuse").touch()
    r = box.run(*line)
    assert r.returncode == 1 and "goes on helping" not in r.stdout
    assert "the machine key didn't work: That machine key isn't valid" in r.stderr.splitlines()[-1]


NEW = "https://scout.example.org"


def test_the_server_asked_for_beats_the_one_in_the_key(box):
    """The key names the address the admin's browser used; --server is the one that works from here."""
    r = box.run("--key", f"cyberscout:http://192.168.1.20:7560#{MKEY}", "--server", NEW)
    assert r.returncode == 0, r.all
    assert box.lines("calls")[0] == ["--join", f"cyberscout:{NEW}#{MKEY}", "--join-process", "auto", "--server", NEW]
    assert json.loads((box.home / box.data / "config.json").read_text()) == {"server": NEW}
    assert box.lines("puts") == []


def test_server_moves_a_client_that_is_set_up_for_another(box):
    assert box.run("--no-open").returncode == 0
    assert box.run("--no-open").returncode == 0                 # a plain update changes nothing
    assert box.lines("puts") == []
    r = box.run("--no-open", "--server", NEW)
    assert r.returncode == 0, r.all
    assert box.lines("puts") == [["/client/v1/config", "cs_client=t", {"server": NEW, "confirm": True}]]


def test_uninstall_removes_what_install_made(box):
    assert box.run("--key", f"cyberscout:http://192.168.1.20:7560#{MKEY}").returncode == 0
    r = box.run("--uninstall")
    assert r.returncode == 0, r.all
    left = {str(p.relative_to(box.home)) for p in box.home.rglob("*") if p.is_file()} - {"calls", "sys", "pid", "puts"}
    assert left == {box.data + "/config.json", box.data + "/machine.json"}      # the data stays, and it says so
    assert not (box.home / "CyberScout").exists() and "Its data folder stays" in r.stdout and "Machines page" in r.stdout


def test_lingering_that_was_on_before_stays_on(box):
    if box.mac:
        pytest.skip("Linux")
    (box.home / "linger").touch()
    assert box.run("--key", f"cyberscout:http://192.168.1.20:7560#{MKEY}").returncode == 0
    assert box.run("--uninstall").returncode == 0
    assert (box.home / "linger").exists() and "enable-linger" not in box.asked()


def test_someone_elses_app_by_that_name_is_left_alone(box):
    if not box.mac:
        pytest.skip("macOS")
    p = box.home / "Applications/Cyber-Scout.app/Contents/Info.plist"
    p.parent.mkdir(parents=True)
    p.write_text("<string>org.other</string>")
    assert box.run("--no-open").returncode == 0
    assert box.run("--uninstall").returncode == 0
    assert p.read_text() == "<string>org.other</string>"


@pytest.mark.parametrize("args", [["--process", "fast"], ["--process=fast"], ["--key", "cyberscout:ftp://x#" + KEY], ["--key", "x"]])
def test_bad_options_stop_before_anything_is_installed(box, args):
    r = box.run(*args)
    assert r.returncode == 1 and not (box.home / "CyberScout").exists()


def test_the_unfilled_file_says_where_to_get_it(box):
    raw = (ROOT / "site/tools/get-client.sh.in").read_text()
    r = subprocess.run([BASH, "-s"], input=raw, text=True, capture_output=True, env=box.env, cwd=str(box.home), timeout=20)
    assert r.returncode == 1 and "get it from your server" in r.stderr
