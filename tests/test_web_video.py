"""Video setup in the browser (web/sources.js), without one: what a camera's state is called, what the recorder's messages
turn into, and which links are taken.  The page's own functions, handed out by one extra line at the end of the file."""
import json
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
WEB = ROOT / "web"
pytestmark = pytest.mark.skipif(not shutil.which("node"), reason="node isn't installed")


@pytest.fixture(scope="module")
def page(tmp_path_factory):
    d = tmp_path_factory.mktemp("web")
    shutil.copy(WEB / "app.js", d)
    src = (WEB / "sources.js").read_text().rstrip()
    assert src.endswith("})();")
    (d / "sources.js").write_text(src[:-5] + "globalThis.T = { camOf, recPlain, plainErr, linkProblem }; })();")

    def run(expr):
        r = subprocess.run(["node", str(ROOT / "tests/fixtures/web_shell.cjs"), str(d), expr], input=json.dumps({"files": ["app.js", "sources.js"]}),
                           capture_output=True, text=True, timeout=30)
        assert r.returncode == 0, r.stderr
        return json.loads(r.stdout)
    return run


GOOD = {"status": "ok", "fixed": {"verdict": "good"}}


@pytest.mark.parametrize("src, state", [
    ({"camera": {"auto": True}, "auto_setup": GOOD, "setup": {"state": "warn"}}, "auto"),                       # in use, nobody looked at it: says so
    ({"camera": {"auto": True, "checked_at": 5}, "auto_setup": GOOD, "setup": {"state": "ok"}}, "set"),
    ({"camera": {"auto": False}, "setup": {"state": "ok"}}, "set"),
    ({"camera": {"auto": True}, "auto_setup": GOOD, "setup": {"state": "bad"}}, "box"),                         # a camera without a field box tracks nothing
    ({"auto_setup": GOOD, "setup": {"state": "waiting"}}, "due"),
    ({"auto_setup": GOOD, "setup": {"state": "bad"}}, "found"),                                                 # taken back: a person has to say so
    ({"auto_setup": {"status": "ok", "fixed": {"verdict": "check"}}, "setup": {"state": "bad"}}, "found"),
    ({"auto_setup": {"status": "ok", "fixed": {"verdict": "bad"}}, "setup": {"state": "bad"}}, "bad"),
    ({"auto_setup": {"status": "no_camera"}, "setup": {"state": "bad"}}, "none"),
    ({"auto_setup": {"status": "error"}, "setup": {"state": "waiting"}}, "again"),
    ({"auto_setup": {"status": "ok", "running": True, "fixed": {"verdict": "good"}}}, "run"),
    ({}, "wait"),                                                                                               # a server that doesn't say
])
def test_a_camera_is_called_checked_only_when_a_person_looked(page, src, state):
    assert page(f"T.camOf({json.dumps(src)})") == state


def test_the_recorder_speaks_plainly(page):
    raw = "not live: ERROR: [twitch] The channel is not currently live"
    w = page(f"T.recPlain({json.dumps({'state': 'waiting', 'message': raw, 'next_check_in_s': 120})})")
    assert w["t"] == "Waiting for the stream to go live" and "ERROR" not in w["why"] and "checks again" in w["why"]
    e = page(f"T.recPlain({json.dumps({'state': 'error', 'message': 'ERROR: [youtube] abc: Sign in to confirm you’re not a bot'})})")
    assert e["c"] == "bad" and "YouTube is refusing" in e["why"] and "ERROR" not in e["why"]
    assert page("T.recPlain({state: 'recording', stale: true, age_s: 600})")["c"] == "bad"                      # no news for 10 min is not "recording"
    assert "ERROR" not in page(f"T.plainErr({json.dumps('ERROR: [generic] Traceback at 0x7ffee4')})")["text"]


@pytest.mark.parametrize("link, ok", [("https://www.twitch.tv/some_channel", True), ("https://www.youtube.com/@Some/live", True), ("https://youtu.be/abcdefghijk", True),
                                      ("hello", False), ("", False), ("https://example.org/video.mp4", None)])
def test_a_wrong_link_is_said_before_it_is_sent(page, link, ok):
    said = page(f"T.linkProblem({json.dumps(link)})")
    if ok is not None:
        assert bool(said) != ok, said
