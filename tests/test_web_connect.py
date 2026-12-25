"""What people paste on the Connect page (web/sync.js parseConn, in node): every form an invite is handed out in means the same
server and key; machine keys, addresses and cut-off keys get told apart. A link never connects or signs in by itself."""
import html
import json
import os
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


def test_a_link_changes_nothing_on_a_client_until_the_button_is_pressed(tmp_path):
    """any web page can send the browser to http://127.0.0.1:7600/#/connect?k=…: that may fill the field, never move the computer to
    another server or sign it in as somebody else"""
    status = {"client": True, "server": HERE, "signed_in": True, "online": True, "user": {"id": 3, "display_name": "Ana", "role": "strategist"}, "outbox": 2}
    run = """(async () => {
      const calls = [], nodes = {}, real = fetch, node = () => ({ value: "", innerHTML: "", className: "", isConnected: true, setAttribute() { }, removeAttribute() { }, focus() { }, on: {}, addEventListener() { }, querySelector: s => get(s), querySelectorAll: () => [] });
      const get = s => nodes[s] = nodes[s] || node();
      fetch = async (u, o = {}) => { if ((o.method || "GET") !== "GET") { calls.push([o.method, String(u).replace("client/v1/", ""), JSON.parse(o.body || "null")]); return new Response(JSON.stringify({ ok: true, info: {} }), { headers: { "content-type": "application/json" } }); } return real(u, o); };
      $app.querySelector = get; await CS.sync.ready; await CS.globalRoutes.connect(); await new Promise(r => setTimeout(r, 300));
      const before = calls.length, says = nodes[".cx-kp"].innerHTML, page = $app.innerHTML, field = nodes.input.value;
      nodes[".cx-key"].onsubmit({ preventDefault() { } }); await new Promise(r => setTimeout(r, 300));
      return { mode: CS.sync.mode, before, says, page, field, calls }; })()"""
    (tmp_path / "names.js").write_text("globalThis.URLSearchParams = new URL('http://x/').searchParams.constructor; globalThis.AbortController = class { signal = {}; abort() { } };")
    r = subprocess.run(["node", str(ROOT / "tests/fixtures/web_shell.cjs"), str(ROOT / "web"), run], capture_output=True, text=True, timeout=30,
                       input=json.dumps({"files": ["app.js", os.path.relpath(tmp_path / "names.js", ROOT / "web"), "sync.js"], "hash": f"#/connect?k=cyberscout:{SRV}#{KEY}", "api": {"client/v1/status": status}}))
    assert r.returncode == 0, r.stderr
    d = json.loads(r.stdout)
    assert d["mode"] == "client" and KEY in d["field"] and d["before"] == 0
    assert "192.168.1.20:7560" in d["says"] and "instead of scout.example.org" in d["says"] and "Stay signed in as Ana" in d["page"]
    assert [c[:2] for c in d["calls"]][:2] == [["POST", "test"], ["PUT", "config"]] and d["calls"][1][2] == {"server": SRV, "confirm": True}


def shell(tmp_path, run, api, link=""):
    (tmp_path / "names.js").write_text("globalThis.URLSearchParams = new URL('http://x/').searchParams.constructor; globalThis.AbortController = class { signal = {}; abort() { } };"
        "globalThis.said = []; globalThis.nodes = {}; const mk = document.createElement; document.createElement = t => { const o = mk(t); return t === 'div' ? new Proxy({}, { get: (_, k) => o[k], set: (_, k, v) => { if (k === 'innerHTML') { const m = /toast-t\">([^<]*)/.exec(v); if (m) said.push(m[1]); } o[k] = v; return true; } }) : o; };"
        "globalThis.node = name => ({ name, value: '', innerHTML: '', className: '', isConnected: true, setAttribute() { }, removeAttribute() { }, remove() { }, focus() { said.push('focus ' + name); }, addEventListener() { }, querySelector: s => get(s), querySelectorAll: () => [] }); globalThis.get = s => nodes[s] = nodes[s] || node(s);")
    r = subprocess.run(["node", str(ROOT / "tests/fixtures/web_shell.cjs"), str(ROOT / "web"), f"(async () => {{ {run} }})()"], capture_output=True, text=True, timeout=30,
                       input=json.dumps({"files": ["app.js", os.path.relpath(tmp_path / "names.js", ROOT / "web"), "sync.js"], "hash": f"#/connect{'?k=' + link if link else ''}", "api": api}))
    assert r.returncode == 0, r.stderr
    return json.loads(r.stdout)


def test_one_enter_moves_no_client_that_has_a_server(tmp_path):
    """also when its sign-in has ended: a page that asks people to press Enter and then opens the link gets nowhere"""
    run = "$app.querySelector = get; await CS.sync.ready; await CS.globalRoutes.connect(); return said.filter(x => /^focus/.test(x));"
    st = {"client": True, "server": HERE, "alt_servers": ["https://two.example.org"], "signed_in": False, "online": True, "user": None}
    at = lambda status, link: shell(tmp_path, run, {"client/v1/status": status}, link)
    assert at(st, f"cyberscout:{SRV}%23{KEY}") == []
    assert at({**st, "signed_in": True, "user": {"display_name": "Ana"}}, f"cyberscout:{HERE}%23{KEY}") == []
    for link in (KEY, f"cyberscout:{HERE}%23{KEY}", f"cyberscout:https://two.example.org%23{KEY}"):
        assert at(st, link) == ["focus button[type=submit]"], link                                       # its own server
    assert at({**st, "server": None, "alt_servers": []}, f"cyberscout:{SRV}%23{KEY}") == ["focus button[type=submit]"]      # a new computer


def test_ones_own_invite_again_opens_the_app(tmp_path):
    run = """$app.querySelector = get; await CS.sync.ready; CS.user = { id: 3, username: "mia", display_name: "Mia", role: "scout" }; let ask = 0, st = 401;
      CS.app = async (m, p) => { ask++; const e = new Error("that connection key isn't valid (it works once and expires; ask your admin for a new one)"); e.status = st; throw e; };
      await CS.globalRoutes.connect(); const page = $app.innerHTML, at0 = location.hash; st = %d; nodes["[data-use]"].onclick(); await new Promise(r => setTimeout(r, 50));
      return [/signed in as Mia/.test(page), at0, ask, location.hash, said.filter(x => !/^focus/.test(x)), (nodes[".cx-res"] || {}).innerHTML];"""
    page, before, asked, after, said, err = shell(tmp_path, run % 401, {}, KEY)
    assert page and before.startswith("#/connect") and asked == 1 and after == "#/" and "isn't valid" not in err
    assert [html.unescape(x) for x in said] == ["You're already signed in as Mia. A link works once: this one was used before or has expired."]
    page, before, asked, after, said, err = shell(tmp_path, run % 503, {}, KEY)                           # no answer: the link may still work
    assert after.startswith("#/connect") and "can't be reached" in html.unescape(err) and not said


def test_you_can_lose_wifi_only_when_something_is_here(tmp_path):
    st = {"client": True, "server": HERE, "signed_in": True, "online": True, "user": {"id": 3, "display_name": "Ana", "role": "scout"}, "outbox": 0, "last_sync": None, "events": []}
    run = "document.querySelector = () => null; await CS.sync.ready; await CS.sync.refresh(); await CS.sync.refresh(); await CS.sync.refresh(); return said;"
    def says(*events):
        end = {**st, "last_sync": 1.8e9, "events": [{"key": k, "name": n, "files": f + 1, "own": f, "bytes": f * 9} for k, n, f in events]}
        return shell(tmp_path, run, {"client/v1/status": ["seq", [st, st, end, end, end, end]]})
    assert says(("2026wamil", "PNW Block Party", 0)) == ["Connected. PNW Block Party is copied here once the server has built it."]
    assert says(("2026wamil", "PNW Block Party", 40)) == ["PNW Block Party is on this computer now. You can lose Wi-Fi."]
    assert says(("2026wasam", "Sammamish", 40), ("2026wamil", "PNW Block Party", 0)) == ["Sammamish is on this computer now. You can lose Wi-Fi. PNW Block Party is copied here once the server has built it."]
    assert says() == ["Connected. The competition is copied here once the server has built it."]


def test_uninstalling_counts_what_other_people_still_have_to_send():
    """changes of somebody who isn't signed in now are on this computer too: they are never lost without a word"""
    st = {"client": True, "server": HERE, "signed_in": True, "online": True, "user": {"id": 3, "display_name": "Ana", "role": "strategist"}, "outbox": 0,
          "outbox_others": [{"name": "Ben <b>", "n": 2}], "install": {"autostart": None}, "storage": {}, "events": []}
    run = """(async () => { let asked = "", press; CS.ask = async o => { asked = JSON.stringify(o) + (o.setup ? o.setup : ""); return null; }; await CS.sync.ready;
      const nodes = {}, node = () => ({ innerHTML: "", value: "", dataset: {}, style: {}, isConnected: true, contains: () => false, setAttribute() { }, removeAttribute() { }, toggleAttribute() { }, addEventListener() { }, append() { }, querySelector: s => get(s), querySelectorAll: () => [] });
      const get = s => nodes[s] = nodes[s] || node(), el = { ...node(), addEventListener: (t, f) => { if (t === "click") press = f; } }; CS.sync.mountSettings(el);
      await press({ target: { closest: () => ({ dataset: { act: "uninstall" } }) } }); return [CS.sync.mode, asked]; })()"""
    def says(**kw):
        r = subprocess.run(["node", str(ROOT / "tests/fixtures/web_shell.cjs"), str(ROOT / "web"), run], capture_output=True, text=True, timeout=30,
                           input=json.dumps({"files": ["app.js", "sync.js"], "api": {"client/v1/status": {**st, **kw}}}))
        assert r.returncode == 0, r.stderr
        mode, asked = json.loads(r.stdout)
        assert mode == "client"
        return asked
    t = says()
    assert "2 changes not sent yet stay" in t and "2 by Ben &lt;b&gt; only go out when that person signs in here again" in t and "Sync now" not in t
    t = says(outbox=1)
    assert "3 changes not sent yet" in t and "Sync now first" in t and "Ben" in t
    assert "not sent yet" not in says(outbox_others=[])
