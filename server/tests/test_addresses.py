"""GET / PUT /addresses: what links, QR codes and install lines point at (contract S8)."""
import time

from server import db as DB
from server.config import cfg

from .conftest import LAN, new_client
from .test_hardening import audit


def visit(c, host, https=False, referer=None, **kw):
    """Use the app on this address, the way nginx passes it on: Host without the port, the page's own Referer with it. Any
    change tells the server where an admin is; on https a browser also says that a plain GET comes from the app itself."""
    h = {"Host": host}
    if https: h |= {"X-Forwarded-Proto": "https", "Sec-Fetch-Site": "same-origin"}
    if referer: h["Referer"] = referer
    if not https: c.tc.patch("/app/v1/settings", headers=h | c._h(), json={})
    r = c.tc.get("/app/v1/addresses", headers=h, **kw)
    assert r.status_code == 200, r.text
    return r.json()


def test_an_admins_visits_teach_it_its_addresses(team):
    admin, scout = team["admin"], team["scout"]
    assert visit(scout, "testserver") == {"addresses": [], "share": None, "downloads": {"url": None, "version": None, "files": []}}
    a = visit(admin, "192.168.1.20", referer="http://192.168.1.20:7560/")
    assert a["addresses"] == [{"url": "http://192.168.1.20:7560", "kind": "lan", "secure": False}]
    assert a["share"] == "http://192.168.1.20:7560"
    visit(admin, "scout.example.org", https=True, referer="https://scout.example.org/")
    # a phone on the shop Wi-Fi now hears about the address that works everywhere and offline
    s = visit(scout, "192.168.1.20", referer="http://192.168.1.20:7560/")
    assert s["share"] == "https://scout.example.org"
    assert [(x["url"], x["kind"], x["secure"]) for x in s["addresses"]] == [
        ("https://scout.example.org", "internet", True), ("http://192.168.1.20:7560", "lan", False)]


def test_a_teammate_cant_plant_an_address(team):
    """A fake Host would put a look-alike site into everybody's invite links."""
    scout, admin = team["scout"], team["admin"]
    mine = visit(scout, "scout.evil.example", https=True, referer="https://scout.evil.example/")
    assert mine["share"] == "https://scout.evil.example"                       # only in their own answer
    assert visit(admin, "testserver")["addresses"] == []
    assert visit(team["viewer"], "testserver")["share"] is None
    assert DB.get_setting(DB.connect(), "addresses_seen") is None
    assert scout.put("/addresses", {"addresses": ["https://scout.evil.example"]}).status_code == 403
    assert team["strategist"].put("/addresses", {"addresses": ["https://scout.evil.example"]}).status_code == 403


def test_another_page_in_an_admins_browser_cant_plant_one(team):
    """Another program's page on the same machine (another port): the cookies go along, the CSRF header can't."""
    admin = team["admin"]
    for h in ({"Host": "192.168.1.20", "Referer": "http://192.168.1.20:9999/x"},
              {"Host": "scout.example.org", "X-Forwarded-Proto": "https", "Referer": "https://scout.example.org:9999/x", "Sec-Fetch-Site": "same-site"}):
        admin.tc.get("/app/v1/addresses", headers=h)
        assert admin.tc.patch("/app/v1/settings", headers=h, json={}).status_code == 403
    assert DB.get_setting(DB.connect(), "addresses_seen") is None
    assert visit(team["scout"], "testserver")["share"] is None


def test_an_https_address_that_has_gone_quiet_doesnt_lead(team):
    """A tunnel an admin used once: everybody's links must not point at it for weeks."""
    admin, scout, day = team["admin"], team["scout"], 86400
    def share(**seen):
        DB.set_setting(DB.connect(), "addresses_seen", {{"tunnel": "https://old.example.net", "lan": "http://192.168.1.20:7560"}[k]:
                                                        time.time() - d * day for k, d in seen.items()})
        return visit(scout, "testserver")["share"]
    assert share(tunnel=30, lan=0) == "http://192.168.1.20:7560"
    assert share(tunnel=3, lan=0) == "https://old.example.net"
    assert share(tunnel=30, lan=29) == "https://old.example.net"            # nobody was here for a month: nothing says it's gone
    assert visit(admin, "old.example.net", https=True)["share"] == "https://old.example.net"     # opened on it right now
    assert admin.put("/addresses", {"addresses": ["http://192.168.1.20:7560", "https://old.example.net"]}).json()["share"] == "https://old.example.net"


def test_only_certain_addresses_are_learned(team):
    admin = team["admin"]
    for host, https, ref in (("192.168.1.20", False, None),                      # nginx dropped the port: 80 would be a guess
                             ("192.168.1.20", False, "http://other.example/"),    # a page elsewhere
                             ("192.168.1.20", True, "http://192.168.1.20:7560/"), # not the scheme this came in on
                             ("127.0.0.1:7560", False, None), ("localhost:7560", False, None), ("0.0.0.0:7560", False, None),
                             ("bad host", False, None), ("user@evil.example:80", False, None), ("1.2.3:80", False, None)):
        assert visit(admin, host, https, ref)["addresses"] == [], host
    assert visit(admin, "127.0.0.1:7560")["share"] == "http://127.0.0.1:7560"    # nothing better known: this very page
    assert visit(admin, "192.168.1.20:7560")["share"] == "http://192.168.1.20:7560"


def test_the_admins_list_wins(team):
    admin = team["admin"]
    visit(admin, "old.example.org", https=True, referer="https://old.example.org/")
    r = admin.put("/addresses", {"addresses": ["192.168.1.20:7560", " https://Scout.Example.org/#/2026wasam/dash ",
                                               "http://192.168.1.20:7560/", "scoutbox.local:7560", "[fd00::20]:7560"]})
    assert r.status_code == 200, r.text
    urls = [a["url"] for a in r.json()["addresses"]]
    assert urls == ["https://scout.example.org", "http://192.168.1.20:7560", "http://scoutbox.local:7560", "http://[fd00::20]:7560"]
    assert r.json()["share"] == "https://scout.example.org"
    assert {a["kind"] for a in r.json()["addresses"][1:]} == {"lan"}
    e = audit(admin, action="settings.update")[0]
    assert e["target"] == "addresses" and e["before"] == {"addresses": None}
    # undo works from the activity log like for every other setting
    assert admin.post(f"/audit/{e['id']}/revert", {}).status_code == 200
    assert visit(admin, "testserver")["share"] == "https://old.example.org"
    assert admin.put("/addresses", {"addresses": []}).json()["share"] == "https://old.example.org"


def test_bad_addresses_are_refused(team):
    admin = team["admin"]
    for bad in ("javascript:alert(1)", "https://user:pw@scout.example.org", "https://", "https://a b", "ftp://x.example",
                "http://127.0.0.1:7560", "http://localhost:7560", "https://x.example:99999", 'https://x"><script>.example',
                "https://-x.example", "http://1.2.3", "http://[::1]:80", "x" * 400):
        r = admin.put("/addresses", {"addresses": [bad]})
        assert r.status_code == 422, bad
    assert admin.put("/addresses", {"addresses": ["https://a.example"] * 9}).status_code == 422
    assert admin.put("/addresses", {"addresses": ["https://a.example"], "share": "https://b.example"}).status_code == 422
    assert DB.get_setting(DB.connect(), "addresses") is None


def test_signed_out_gets_nothing(app, admin):
    c = new_client(app, client=LAN)
    assert c.get("/addresses").status_code == 401


def test_downloads_are_listed_when_complete(team, data):
    admin = team["admin"]
    d = data / "downloads"
    d.mkdir()
    (d / "get-client.sh").write_text("#!/bin/bash\n")
    (d / ".hidden").write_text("x")
    (d / "bad name.txt").write_text("x")
    (d / "secret").symlink_to(data / "app.db")
    host = dict(host="scout.example.org", https=True, referer="https://scout.example.org/")
    assert visit(admin, **host)["downloads"]["url"] is None                      # still being copied
    (d / "VERSION").write_text("abc1234\n<b>x</b>\n")
    assert visit(admin, **host)["downloads"] == {"url": "https://scout.example.org/downloads", "version": "abc1234",
                                                 "files": ["get-client.sh"]}


def test_auto_accept_option(team):
    admin = team["admin"]
    assert admin.get("/settings").json()["options"]["auto_accept"] is None        # null = on
    r = admin.patch("/settings", {"options": {"auto_accept": False}})
    assert r.status_code == 200 and r.json()["options"]["auto_accept"] is False
    # it reaches the worker: the sweep that accepts camera set-ups by itself asks worker.json (live/sources.py)
    from live import sources as SRC
    assert SRC.auto_accept_on(cfg.DATA) is False
    assert admin.patch("/settings", {"options": {"auto_accept": None}}).status_code == 200 and SRC.auto_accept_on(cfg.DATA) is True
    assert admin.patch("/settings", {"options": {"auto_accept": "maybe"}}).status_code == 422
