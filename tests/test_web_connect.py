"""What people paste on the Connect page (web/sync.js parseConn, in node): every form an invite is handed out in means the same
server and key; machine keys, addresses and cut-off keys get told apart."""
import json
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
pytestmark = pytest.mark.skipif(not shutil.which("node"), reason="node isn't installed")
KEY, SRV, HERE = "7KQ2-M9XA-P4HD-W8NE", "http://192.168.1.20:7560", "https://scout.example.org"


def parse(texts, current=None):
    r = subprocess.run(["node", str(ROOT / "tests/fixtures/web_shell.cjs"), str(ROOT / "web"),
                        f"{json.dumps(texts)}.map(t => CS.sync.parseConn(t, {json.dumps(current)}))"],
                       capture_output=True, text=True, timeout=30, input=json.dumps({"files": ["app.js", "sync.js"]}))
    assert r.returncode == 0, r.stderr
    return json.loads(r.stdout)


def test_every_form_of_an_invite_means_the_same():
    got = parse([f"cyberscout:{SRV}#{KEY}", f"{SRV}#{KEY}", f"{SRV}/#/connect?k={KEY}", f"{SRV}/#/connect?k=cyberscout%3Ahttp%3A%2F%2F192.168.1.20%3A7560%23{KEY}",
                 f"server={SRV} key={KEY}", f"curl -fsSL {SRV}/downloads/get-client.sh | bash -s -- --key 'cyberscout:{SRV}#{KEY}'",
                 f"  \"cyberscout:{SRV}#{KEY.lower()}\"  "], HERE)
    assert [(g.get("server"), g.get("key")) for g in got] == [(SRV, got[0]["key"])] * len(got)
    assert got[0]["key"].replace("-", "") == KEY.replace("-", "")


def test_a_bare_key_is_for_the_server_one_is_at():
    assert parse([KEY], HERE)[0]["server"] == HERE
    assert "error" in parse([KEY])[0]


def test_what_is_not_an_invite_says_what_it_is():
    addr, cut, nothing = parse([SRV, f"cyberscout:{SRV}#7KQ2-M9XA", ""], HERE)
    assert "server address" in addr["error"] and "isn't complete" in cut["error"] and "error" in nothing


def test_a_machine_key_is_never_a_sign_in_and_keeps_its_own_server():
    got = parse([f"M-{KEY}", f"m-{KEY.lower()}", f"cyberscout:{SRV}#M-{KEY}", f"{SRV}/#/connect?k=M-{KEY}",
                 f"curl -fsSL {SRV}/downloads/get-client.sh | bash -s -- --server {SRV} --key M-{KEY}"], HERE)
    assert all("error" in g and "key" not in g for g in got)          # (an error is what stops the sign-in; .machine shows the install line)
    assert {g["machine"].replace("-", "") for g in got} == {"M" + KEY.replace("-", "")}
    assert [g["server"] for g in got[:3]] == [HERE, HERE, SRV]        # a bare key belongs to the server one is at, not to an address made of the key
    assert "machine" not in parse([f"cyberscout:{SRV}#{KEY}"], HERE)[0]


def test_only_web_addresses_can_be_the_server():
    for t in (f"cyberscout:javascript:alert(1)#{KEY}", f"cyberscout:file:///etc/passwd#{KEY}", f"cyberscout:https://a.example@evil.example#{KEY}"):
        g = parse([t], HERE)[0]
        assert "error" in g or g["server"].startswith(("http://", "https://")) and "@" not in g["server"], (t, g)
