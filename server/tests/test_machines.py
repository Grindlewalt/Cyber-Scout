"""Machines (server/routers/machines.py): the page, machine keys and tokens (what a stolen or old one can NOT do), pause,
priority, removal, check-ins; and how the claim routes obey them."""
import json, os, re, sqlite3, threading, time

import pytest

from server import db as DB, workerstatus
from server.config import cfg
from server.routers import machines as M, processing as PR
from server.security import token_hash

from .conftest import C, new_client
from .test_processing import CL, EV, P, _match, claim, put, result, setup, streams, w_ready  # noqa: F401  (fixtures)

KEY_RE = re.compile(r"^M(-[0-9A-HJKMNP-TV-Z]{4}){4}$")
BAD_KEY = {"detail": M.KEY_INVALID}


class Bot:
    """A computer with a machine token: no cookies, no CSRF."""
    def __init__(self, app, token):
        self.c, self.h = new_client(app), {"Authorization": f"Bearer {token}"}

    def req(self, m, p, headers=None, **kw):
        return self.c.tc.request(m, "/app/v1" + p, headers=dict(self.h, **(headers or {})), **kw)

    def get(self, p): return self.req("GET", p)
    def post(self, p, json=None, **kw): return self.req("POST", p, json=json, **kw)


def add(admin, name="Sam's laptop"):
    r = admin.post("/machines", {"name": name})
    assert r.status_code == 201, r.text
    return r.json()


def join(app, key, ip="192.168.1.60", **kw):
    return new_client(app, client=(ip, 5000)).tc.post("/app/v1/machines/join", json=dict({"key": key, "name": "sams-mbp",
                                                      "platform": "macOS 15", "client_version": "1.4"}, **kw))


@pytest.fixture
def bot(admin, app):
    k = add(admin)
    r = join(app, k["key"])
    assert r.status_code == 200, r.text
    b = Bot(app, r.json()["token"])
    b.id, b.token, b.key = r.json()["machine_id"], r.json()["token"], k["key"]
    return b


def checkin(b, **kw):
    r = b.post("/machines/checkin", dict({"processor": "lap1", "name": "sams-mbp", "mode": "track", "state": "idle", "line": "Waiting",
                                          "gpu": {"name": "Apple M3", "kind": "coreml", "mem_mb": 16000}, "client_version": "1.4"}, **kw))
    assert r.status_code == 200, r.text
    return r.json()


def machine(c, mid):
    return next(m for m in c.get("/machines").json()["machines"] if m["id"] == mid)


def bclaim(b, pid="lap1"):
    r = b.post(P + "/claim", {"processor": pid})
    assert r.status_code == 200, r.text
    return r.json()


# ------------------------------------------------------------------ keys + joining
def test_key_and_token_are_secrets_shown_once(admin, app, data):
    k = add(admin)
    assert KEY_RE.match(k["key"]) and k["id"] == "m1" and k["expires_at"] > time.time() + 6 * 86400
    r = join(app, k["key"])
    d = r.json()
    assert d["machine_id"] == "m1" and d["name"] == "Sam's laptop" and M.TOKEN_RE.match(d["token"])
    raw = b"".join(p.read_bytes() for p in data.glob("app.db*"))
    canon = k["key"][2:].replace("-", "").encode()
    for secret in (k["key"].encode(), canon, d["token"].encode(), d["token"][4:].encode()):
        assert secret not in raw                                         # hashes only, not in the activity log either
    page = json.dumps(admin.get("/machines").json()) + json.dumps(admin.get("/audit").json())
    assert k["key"] not in page and d["token"] not in page and token_hash(d["token"]) not in page
    acts = [e["action"] for e in admin.get("/audit?action=machines").json()["entries"]]
    assert acts == ["machines.join", "machines.add"]


def test_every_bad_key_gets_the_same_401(admin, app):
    used = add(admin)["key"]
    assert join(app, used).status_code == 200
    expired, removed, replaced = add(admin, "a"), add(admin, "b"), add(admin, "c")
    c = DB.connect(); c.execute("UPDATE machines SET key_expires=? WHERE id=2", (time.time() - 1,)); c.close()
    assert admin.delete(f"/machines/{removed['id']}").status_code == 204
    new = admin.post(f"/machines/{replaced['id']}/key").json()["key"]
    connect = admin.post("/users/1/connect-key").json()["key"]           # a sign-in key is not a machine key
    for i, key in enumerate((used, expired["key"], removed["key"], replaced["key"], connect, "M-" + connect, "", "x" * 200, "M-0000-0000-0000-0000")):
        r = join(app, key, ip=f"10.0.1.{i}")
        assert (r.status_code, r.json()) == (401, BAD_KEY), key
        assert not r.cookies
    why = [e["after"]["reason"] for e in admin.get("/audit?action=machines.join_failed").json()["entries"]]
    assert why == ["unknown", "malformed", "malformed", "unknown", "malformed", "unknown", "unknown", "expired", "used"]
    assert join(app, new).status_code == 200                             # the new one still works
    typed = " " + add(admin, "d")["key"].lower().replace("-", " - ") + "\n"
    assert join(app, typed).status_code == 200                           # typed by hand: case and spaces don't matter


def test_a_machine_key_is_no_sign_in(admin, app):
    k = add(admin)["key"]
    c = new_client(app); c.get("/session")
    assert c.post("/auth/key-login", {"key": k}).status_code == 401
    assert c.post("/auth/key-login", {"key": k[2:]}).status_code == 401
    assert join(app, k).status_code == 200                               # (and trying didn't spend it)


def test_two_joins_with_one_key(admin, app):
    k, out = add(admin)["key"], []
    ts = [threading.Thread(target=lambda i=i: out.append(join(app, k, ip=f"10.0.2.{i}").status_code)) for i in range(6)]
    for t in ts: t.start()
    for t in ts: t.join()
    assert sorted(out) == [200] + [401] * 5


def test_wrong_keys_are_rate_limited(admin, app):
    for _ in range(10):
        assert join(app, "M-0000-0000-0000-0000").status_code == 401
    good = add(admin)["key"]
    r = join(app, good)
    assert r.status_code == 429 and int(r.headers["retry-after"]) > 0
    assert join(app, good, ip="192.168.1.61").status_code == 200            # someone else's address isn't punished


def test_oversized_bodies_and_fields(admin, app, bot):
    c = new_client(app).tc
    big = json.dumps({"key": "x" * 40000}).encode()
    H = {"Content-Type": "application/json"}
    assert c.post("/app/v1/machines/join", content=big, headers=H).status_code == 413
    assert c.post("/app/v1/machines/join", content=iter([b"{}"]), headers=H).status_code == 411     # no length announced
    assert bot.req("POST", "/machines/checkin", content=big, headers=H).status_code == 413
    assert join(app, "x" * 500).status_code == 422
    assert bot.post("/machines/checkin", {"processor": "../../etc"}).status_code == 422
    assert bot.post("/machines/checkin", {"processor": "x" * 49}).status_code == 422
    checkin(bot, line="<b>hi</b>\x00\u202e" + "y" * 5000, last_error="e" * 9000, state="NOT A STATE!", mode="zzz", client_version="v" * 500,
            platform="p" * 500, name="A" * 900, gpu={"name": "g" * 900, "mem_mb": "lots", "extra": ["x"] * 50}, per_match_min=4, per_match_from="magic",
            current={"match": "../x", "stage": "<i>", "progress": 9}, whatever=1)
    c = DB.connect(); r = dict(c.execute("SELECT * FROM machines WHERE id=1").fetchone()); c.close()
    rep = json.loads(r["report"])
    assert len(r["report"]) < 1200 and len(r["host"]) <= 40 and len(r["version"]) == 40 and len(r["platform"]) == 80
    assert len(rep["line"]) == 200 and "\x00" not in rep["line"] and "\u202e" not in rep["line"] and len(rep["last_error"]) == 300
    assert rep["state"] is None and rep["mode"] == "track" and rep["gpu"]["mem_mb"] is None and rep["current"] is None
    assert rep["per_match_from"] == "estimate"
    assert machine(admin, bot.id)["name"] == "Sam's laptop"              # the admin's name wins over the computer's own
    for bad in ({"name": ""}, {"name": "<b>x</b>"}, {"name": "n" * 41}, {"name": "ok", "role": "admin"}, {}):
        assert admin.post("/machines", bad).status_code == 422, bad


# ------------------------------------------------------------------ what a token can't do
def test_token_opens_nothing_but_processing(bot, app, admin):
    """Every route of the API, with the token and no cookies: only /processing/* and the check-in may know it."""
    ok = {"/health", "/session", "/info", "/setup", "/auth/logout"}       # public: they answer everyone the same
    seen = 0
    for path, methods in [*app.openapi()["paths"].items(), ("/app/v1/openapi.json", ["get"])]:
        p = path[len("/app/v1"):]
        if p.startswith("/processing/") or p in ("/machines/checkin", "/machines/join"): continue
        p2 = re.sub(r"\{ev\}", "2026wasam", p); p2 = re.sub(r"\{[^}]+\}", "1", p2)
        for m in (x.upper() for x in methods):
            a, b = bot.req(m, p2, json={}), new_client(app).tc.request(m, "/app/v1" + p2, json={})
            assert a.status_code == b.status_code, (m, p)                # the token changes nothing
            if p not in ok: assert a.status_code in (401, 403), (m, p, a.status_code)
            seen += 1
    assert seen > 60
    assert bot.get("/session").json().get("user") is None


def test_token_with_a_cookie_is_judged_as_a_token(admin, app, setup, bot):
    """No way around CSRF or removal: a request with a token never falls back to the session next to it."""
    jar = admin.tc.cookies
    H = {"Authorization": "Bearer csm_" + "A" * 43}
    assert admin.tc.post(f"/app/v1{P}/claim", json={"processor": "x"}, headers=H).status_code == 401       # admin cookie + bad token
    assert admin.tc.get(f"/app/v1{P}/status", headers=H).status_code == 401
    assert admin.tc.post("/app/v1/machines", json={"name": "x"}, headers=bot.h).status_code == 403         # not a token route: CSRF still needed
    assert admin.tc.post(f"/app/v1{P}/claim", json={"processor": "x"}).status_code == 403
    assert admin.tc.post(f"/app/v1{P}/claim", json={"processor": "x"}, headers={"Authorization": "Bearer other"}).status_code == 403
    assert jar.get("cs_csrf")
    for h in ("Bearer csm_", "bearer csm_x", "Bearer csm_" + "A" * 5000, "Bearer csm_' OR 1=1"):
        assert new_client(app).tc.get(f"/app/v1{P}/pipeline", headers={"Authorization": h}).status_code == 401
    assert bot.get("/processing/../machines").status_code in (401, 404)


def test_token_sees_and_touches_only_its_own(admin, app, setup, bot):
    k1, k2 = f"{EV}_qm1", f"{EV}_qm2"
    other = Bot(app, join(app, add(admin, "Other")["key"]).json()["token"])
    PR._note_failure(EV, f"{EV}_qm3", "app-m9", "/Users/someone/secret/path")
    j = bclaim(other)["job"]
    assert j["key"] == k1 and j["by"] == "app-m2"
    j2 = bclaim(bot, "lap1")["job"]                                      # the same processor id doesn't make it the same machine
    assert j2["key"] == k2 and j2["by"] == "app-m1"
    u = f"{P}/{EV}/{k1}"
    assert bot.get(f"{u}/clip?processor=lap1").status_code == 409
    assert bot.get(f"{u}/view.png?processor=lap1").status_code == 409
    assert bot.post(f"{u}/heartbeat", {"processor": "lap1"}).status_code == 409
    assert bot.req("PUT", f"{u}/results/matches?processor=lap1", json=result(1)).status_code == 409
    assert bot.post(f"{u}/complete", {"processor": "lap1"}).status_code == 409
    assert bot.post(f"{u}/release", {"processor": "lap1", "failed": True}).json() == {"released": False}
    assert CL.read(str(setup["data"]), EV, k1)["by"] == "app-m2"
    st = bot.get(P + "/status").json()
    assert [c["key"] for c in st["claims"]] == [k2] and st["fails"] == {} and "secret" not in json.dumps(st)
    assert admin.get(P + "/status").json()["fails"][EV]                  # admins still see why
    assert bot.get(j2["clip"]["url"].replace("/app/v1", "")).status_code == 200


def test_token_cannot_hoard_matches(setup, bot):
    assert bclaim(bot)["job"] and bclaim(bot)["job"]
    r = bclaim(bot)
    assert r["job"] is None and "already holds" in r["why"]


def test_removed_machine_is_cut_off_at_once(admin, app, setup, bot):
    j = bclaim(bot)["job"]
    assert admin.delete(f"/machines/{bot.id}").status_code == 204
    for r in (bot.get(P + "/pipeline"), bot.post(P + "/claim", {"processor": "lap1"}), bot.post("/machines/checkin", {"processor": "lap1"}),
              bot.get(j["clip"]["url"].replace("/app/v1", "")), bot.post(f"{P}/{EV}/{j['key']}/heartbeat", {"processor": "lap1"}),
              bot.req("PUT", f"{P}/{EV}/{j['key']}/results/matches?processor=lap1", json=result(1))):
        assert (r.status_code, r.json()["detail"]) == (401, M.TOKEN_INVALID)
    assert CL.read(str(setup["data"]), EV, j["key"]) is None             # its match is free, not stuck for ten minutes
    assert join(app, bot.key, ip="192.168.1.9").status_code == 401          # and its key brings nothing back
    assert bot.id not in [m["id"] for m in admin.get("/machines").json()["machines"]]
    for r in (admin.delete(f"/machines/{bot.id}"), admin.patch(f"/machines/{bot.id}", {"paused": True}), admin.post(f"/machines/{bot.id}/key")):
        assert r.status_code == 404
    assert add(admin)["id"] == "m2"                                      # ids are never reused


def test_a_new_key_ends_the_old_token_once_spent(admin, app, bot):
    k = admin.post(f"/machines/{bot.id}/key").json()["key"]
    assert bot.get(P + "/status").status_code == 200                     # until it is used, nothing changes
    r = join(app, k)
    assert r.json()["machine_id"] == bot.id and r.json()["token"] != bot.token
    assert bot.get(P + "/status").status_code == 401


def test_answers_with_secrets_are_not_kept_for_replay(admin, app, data):
    h = {"X-CSRF-Token": admin.tc.cookies.get("cs_csrf"), "Idempotency-Key": "abc-1"}
    k = admin.tc.post("/app/v1/machines", json={"name": "One"}, headers=h).json()
    admin.tc.post(f"/app/v1/machines/{k['id']}/key", headers=dict(h, **{"Idempotency-Key": "abc-2"}))
    admin.tc.post("/app/v1/machines/join", json={"key": k["key"]}, headers=dict(h, **{"Idempotency-Key": "abc-3"}))
    c = DB.connect(); n = c.execute("SELECT COUNT(*) FROM idempotency").fetchone()[0]; c.close()
    assert n == 0
    assert admin.tc.patch(f"/app/v1/machines/{k['id']}", json={"paused": True}, headers=dict(h, **{"Idempotency-Key": "abc-4"})).status_code == 200
    c = DB.connect(); n = c.execute("SELECT COUNT(*) FROM idempotency").fetchone()[0]; c.close()
    assert n == 1                                                        # ordinary changes still replay


def test_only_admins_change_machines(team, app):
    for role in ("strategist", "scout", "viewer"):
        c = team[role]
        for r in (c.post("/machines", {"name": "x"}), c.post("/machines/m1/key"), c.patch("/machines/server", {"paused": True}),
                  c.delete("/machines/m1"), c.put("/machines/next", {"event": EV, "match": f"{EV}_qm1"}),
                  c.delete(f"/machines/failures/{EV}/{EV}_qm1"), c.post("/machines/checkin", {"processor": "p"}), c.post(P + "/claim", {"processor": "p"})):
            assert r.status_code == 403, role
    anon = new_client(app)
    assert anon.get("/machines").status_code == 401 and anon.tc.post("/app/v1/machines/checkin", json={"processor": "p"}).status_code == 403


# ------------------------------------------------------------------ pause, priority, order
def test_pause_of_everything_reaches_the_laptops(admin, setup, bot):
    assert admin.patch("/settings", {"options": {"paused": True}}).status_code == 200
    r = bclaim(bot)
    assert r["job"] is None and r["paused"] is True and r["why"] == M.SERVER_PAUSED
    d = checkin(bot)
    assert d["server_paused"] and not d["paused"] and d["why"]
    p = admin.get("/machines").json()
    assert p["paused"]["on"] and p["paused"]["by"] == "app" and machine(admin, bot.id)["state"] == "paused"
    assert admin.patch("/settings", {"options": {"paused": False}}).status_code == 200
    (setup["data"] / "worker-status.json").write_text(json.dumps({"at": time.time(), "paused": True, "paused_by": "env", "reason": "paused"}))
    assert bclaim(bot)["job"]                                            # the app's own switch wins over .env
    c = DB.connect(); DB.set_setting(c, "options", {}); c.close()
    assert bclaim(bot)["why"] == M.SERVER_PAUSED                         # not set in the app: what the worker says (.env)


def test_pause_one_machine(admin, setup, bot):
    k = bclaim(bot)["job"]["key"]
    r = admin.patch(f"/machines/{bot.id}", {"paused": True})
    assert r.status_code == 200 and r.json()["paused"] and r.json()["state"] == "working"      # finishes what it has
    assert bot.post(f"{P}/{EV}/{k}/heartbeat", {"processor": "lap1", "progress": 0.5, "stage": "processing"}).status_code == 200
    assert bot.req("PUT", f"{P}/{EV}/{k}/results/matches?processor=lap1", json=result(1)).status_code == 200
    assert bot.post(f"{P}/{EV}/{k}/complete", {"processor": "lap1", "seconds": 60}).json()["ok"]
    assert bclaim(bot)["why"] == M.PAUSED and checkin(bot)["paused"] is True
    m = machine(admin, bot.id)
    assert m["state"] == "paused" and m["done_today"] == 1
    assert claim(admin, "mine")["job"]                                   # the others go on
    assert admin.patch(f"/machines/{bot.id}", {"paused": False}).json()["state"] == "idle" and bclaim(bot)["job"]


def test_paused_machine_stops_recording_but_a_server_pause_does_not(admin, streams, bot):
    a = bot.post(P + "/streams/claim", {"processor": "lap1"}).json()["assignment"]
    hb = lambda: bot.post(f"{P}/streams/{EV}/{a['aid']}/heartbeat", {"processor": "lap1"}).json()
    admin.patch("/settings", {"options": {"paused": True}})
    assert hb()["ok"] is True                                            # a missed match can't be recorded later
    admin.patch("/settings", {"options": {"paused": False}})
    admin.patch(f"/machines/{bot.id}", {"paused": True})
    d = hb()
    assert d["stop"] is True and d["why"] == M.PAUSED
    r = bot.post(P + "/streams/claim", {"processor": "lap1"}).json()
    assert r["assignment"] is None and r["why"] == M.PAUSED


def test_server_machines_can_only_be_paused(admin, data):
    f = data / "config" / "machines.json"
    r = admin.patch("/machines/server", {"paused": True})
    assert r.status_code == 200 and json.loads(f.read_text()) == {"paused": ["server"]}
    assert admin.patch("/machines/gpu-gpu7", {"paused": True}).status_code == 404
    (data / "processors").mkdir()
    (data / "processors" / "gpu1-abc-7.json").write_text(json.dumps({"id": "gpu1-abc-7", "at": time.time(), "gpu": "0", "tag": "gpu1", "state": "idle"}))
    assert admin.patch("/machines/gpu-gpu1", {"paused": True}).json()["state"] == "paused"
    assert json.loads(f.read_text()) == {"paused": ["gpu1", "server"]}
    assert admin.patch("/machines/server", {"paused": False}).status_code == 200 and json.loads(f.read_text()) == {"paused": ["gpu1"]}
    assert admin.patch("/machines/server", {"name": "Big one"}).status_code == 422
    assert admin.delete("/machines/server").status_code == 422 and admin.patch("/machines/recorder", {"paused": True}).status_code == 404
    assert admin.patch("/machines/server", {}).status_code == 422


def test_priority_keeps_the_next_match_for_the_first_machine(admin, app, setup, bot):
    slow = Bot(app, join(app, add(admin, "Slow")["key"]).json()["token"])
    assert admin.patch("/machines/m2", {"priority": "last"}).json()["priority"] == "last"
    assert admin.patch("/machines/m2", {"priority": "whenever"}).status_code == 422
    M._idle.clear(); M._held.clear()
    M._idle[1] = time.time()                                             # the first machine asked in vain a moment ago
    got = bclaim(slow)
    assert got["job"]["key"] == f"{EV}_qm2"                              # qm1 is left for it
    assert bclaim(bot)["job"]["key"] == f"{EV}_qm1"
    M._idle[1] = time.time()
    M._held[(EV, f"{EV}_qm3")] = time.time() - M.HOLD_S - 1
    assert bclaim(slow)["job"]["key"] == f"{EV}_qm3"                     # but never for long
    M._idle.clear(); M._held.clear()


def test_track_next_and_try_again(admin, setup):
    k3 = f"{EV}_qm3"
    w_ready(setup)
    r = admin.put("/machines/next", {"event": EV, "match": k3})
    assert r.status_code == 200 and r.json()["order"] == [k3] and r.json()["note"] is None
    assert claim(admin)["job"]["key"] == k3
    for bad, code in (({"event": EV, "match": "x"}, 422), ({"event": EV, "match": f"{EV}_qm77"}, 404), ({"event": "2026nope", "match": "2026nope_qm1"}, 404),
                      ({"event": "../..", "match": k3}, 422)):
        assert admin.put("/machines/next", bad).status_code == code, bad
    k = f"{EV}_qm1"
    for pid in ("a", "b"):
        assert claim(admin, pid)["job"]["key"] == k
        admin.post(f"{P}/{EV}/{k}/release", {"processor": pid, "failed": True, "reason": "no tags"})
    f = admin.get("/machines").json()["failures"]
    assert f == [{"event": EV, "match": k, "label": "Q1", "reason": "no tags", "n": 2}]
    assert claim(admin, "c")["job"]["key"] == f"{EV}_qm2"
    assert admin.delete(f"/machines/failures/{EV}/{k}").status_code == 204
    assert admin.get("/machines").json()["failures"] == [] and claim(admin, "d")["job"]["key"] == k
    assert admin.delete(f"/machines/failures/{EV}/{k}").status_code == 404
    # the worker gave up on one: a newer entry makes it (and the page) start over
    (setup["evd"] / "status.json").write_text(json.dumps({f"{EV}_qm2": {"state": "failed", "attempts": 3, "at": time.time() - 9, "note": "bad clip"}}))
    assert admin.get("/machines").json()["failures"][0]["reason"] == "bad clip"
    assert admin.delete(f"/machines/failures/{EV}/{EV}_qm2").status_code == 204
    st = json.loads((setup["evd"] / "proc_status" / f"{EV}_qm2.json").read_text())
    assert st["state"] == "pending" and st["attempts"] == 0 and admin.get("/machines").json()["failures"] == []


# ------------------------------------------------------------------ the page
def test_page_shows_every_machine_in_any_state(team, admin, app, setup, bot):
    now = time.time()
    add(admin, "Pit PC")                                                 # never connected
    assert machine(admin, "m2")["state"] == "offline" and "key" in machine(admin, "m2")["line"]
    d = checkin(bot, state="needs_setup", line="Press Set up on this computer", last_error="/Users/sam/x: no disk", per_match_min=5.2, per_match_from="benchmark")
    assert d == {"id": "m1", "name": "Sam's laptop", "paused": False, "server_paused": False, "why": None, "priority": "normal", "interval_s": M.CHECKIN_S,
                 "addresses": []}
    m = machine(admin, "m1")
    assert m["state"] == "attention" and m["line"] == "Press Set up on this computer" and m["gpu"] == "Apple M3"
    assert (m["per_match_min"], m["per_match_from"]) == (5.2, "estimate") and m["last_error"] and m["version"] == "1.4"
    v = team["viewer"].get("/machines").json()
    vm = next(x for x in v["machines"] if x["id"] == "m1")
    assert not {"last_error", "version", "log_role", "platform"} & set(vm) and vm["line"] == M.ATTENTION["needs_setup"]
    assert not any(any(x["can"].values()) for x in v["machines"]) and "/Users/" not in json.dumps(v)
    # tracking, then silent: amber after two missed beats, offline after five minutes, its match taken over after ten
    k = bclaim(bot)["job"]["key"]
    m = machine(admin, "m1")
    assert m["state"] == "working" and m["now"][0]["match"] == k and m["now"][0]["stage"] == "downloading" and m["now"][0]["progress"] == 0
    t0 = m["now"][0]["since"]
    checkin(bot, state="processing", current={"event": EV, "match": k, "stage": "processing", "progress": 0.25})
    assert machine(admin, "m1")["now"][0]["progress"] == 0.25
    time.sleep(0.05)
    bot.post(f"{P}/{EV}/{k}/heartbeat", {"processor": "lap1", "progress": 0.3, "stage": "processing"})
    assert machine(admin, "m1")["now"][0]["since"] == t0                 # "for N min" doesn't restart with every heartbeat
    cp = setup["evd"] / "claims" / f"{k}.json"

    def silent(s):
        c = DB.connect(); c.execute("UPDATE machines SET last_seen=? WHERE id=1", (now - s,)); c.close()
        cp.write_text(json.dumps(dict(json.loads(cp.read_text()), at=now - s)))
        return machine(admin, "m1")
    m = silent(200)
    assert m["state"] == "attention" and "asleep" in m["line"]
    m = silent(400)
    assert m["state"] == "offline" and m["now"] == [] and "another machine" in m["line"]
    assert claim(admin, "x")["job"]["key"] == f"{EV}_qm2"
    silent(620)
    assert claim(admin, "y")["job"]["key"] == k
    assert bot.post(f"{P}/{EV}/{k}/heartbeat", {"processor": "lap1"}).status_code == 409


def test_a_computer_switched_off_on_purpose_is_not_missing(admin, setup, bot):
    """its last check-in says so; an hour later that is still why it is silent"""
    checkin(bot, state="off", line="Off")
    c = DB.connect(); c.execute("UPDATE machines SET last_seen=? WHERE id=1", (time.time() - 3600,)); c.close()
    m = machine(admin, "m1")
    assert (m["state"], m["line"]) == ("paused", "Helping is switched off on that computer") and time.time() - m["last_seen"] > 3500
    k = bclaim(bot)["job"]["key"]                                        # switched on again, its first check-in still to come
    m = machine(admin, "m1")
    assert m["state"] == "working" and m["now"][0]["match"] == k


def test_admins_read_what_a_computer_says_it_is_doing(team, admin, bot):
    checkin(bot, state="updating", line="Updating: downloading the detector model (12 MB)")
    assert machine(admin, "m1")["line"] == "Updating: downloading the detector model (12 MB)"
    seen = next(x for x in team["viewer"].get("/machines").json()["machines"] if x["id"] == "m1")
    assert seen["line"] == "Updating itself" and "report_line" not in seen
    checkin(bot, state="processing", line="Processing Q3, 10%")          # these words are the page's own
    assert machine(admin, "m1")["line"] == M.STATE_LINE["processing"]


def test_a_laptop_that_wakes_up_keeps_its_match(setup, bot):
    k = bclaim(bot)["job"]["key"]
    cp = setup["evd"] / "claims" / f"{k}.json"
    c = json.loads(cp.read_text())
    cp.write_text(json.dumps(dict(c, at=time.time() - 900)))             # asleep for 15 min, nobody else took it
    assert bot.post(f"{P}/{EV}/{k}/heartbeat", {"processor": "lap1"}).status_code == 200
    n = json.loads(cp.read_text())
    assert time.time() - n["at"] < 5 and n["since"] == c["since"]
    cp.write_text(json.dumps(dict(c, at=time.time() - 900)))
    assert bot.req("PUT", f"{P}/{EV}/{k}/results/matches?processor=lap1", json=result(1)).status_code == 200


def test_finished_matches_name_the_machine_and_its_speed(admin, setup, bot):
    k = bclaim(bot)["job"]["key"]
    jp = setup["data"] / "processing" / EV / k / "job.json"
    jp.write_text(json.dumps(dict(json.loads(jp.read_text()), claimed_at=time.time() - 330)))
    bot.req("PUT", f"{P}/{EV}/{k}/results/matches?processor=lap1", json=result(1))
    r = bot.post(f"{P}/{EV}/{k}/complete", {"processor": "lap1", "seconds": 300}).json()
    assert r["media"]["ok"]
    d = admin.get("/machines").json()
    assert d["recent"][0] | {"at": 0, "took_s": 0} == {"event": EV, "match": k, "label": "Q1", "by": "Sam's laptop", "took_s": 0, "at": 0, "media": True}
    m = machine(admin, bot.id)
    assert m["done_today"] == 1 and (m["per_match_min"], m["per_match_from"]) == (5.0, "measured")
    assert d["recent"][0]["took_s"] == 300                               # its own count: half a minute more was waiting for the connection
    e = admin.get("/audit?action=processing.upload").json()["entries"][0]
    assert e["user"]["display_name"] == "Sam's laptop" and e["user"]["role"] == "machine" if "user" in e else e["display_name"] == "Sam's laptop"
    admin.delete(f"/machines/{bot.id}")
    assert admin.get("/machines").json()["recent"][0]["by"] == "Sam's laptop"


def test_queue_says_who_can_take_what(admin, setup, bot, monkeypatch):
    w_ready(setup, [("qm1", "queued", True, "queued: tracked in match order"), ("qm2", "queued", False, None), ("qm3", "setup", False, "waiting for video setup (x)")])
    (setup["data"] / "worker-status.json").write_text(json.dumps({"at": time.time(), "paused": False, "tracks_here": True, "reason": "ok"}))
    checkin(bot)
    def off(started):                                  # no tracker reports: the list is still the last one it left
        (setup["data"] / "worker-status.json").rename(setup["data"] / "away.json"); monkeypatch.setattr(workerstatus, "STARTED", started)
        line = admin.get("/machines").json()["queue"]["line"]
        (setup["data"] / "away.json").rename(setup["data"] / "worker-status.json"); return line
    assert off(time.time()) == "2 ready to track once this server's tracker has started"
    assert off(time.time() - 2 * workerstatus.FIRST_S) == "2 ready to track"          # (the laptop takes them)
    q = admin.get("/machines").json()["queue"]
    g = {x["matches"][0]["label"]: x for x in q["groups"]}
    assert q["total"] == 3 and g["Q1"]["takers"] == ["This server", "Sam's laptop"] and g["Q1"]["reason"] == "Ready to track"
    assert g["Q2"]["takers"] == ["This server"] and "by this server only" in g["Q2"]["reason"]
    assert g["Q3"]["takers"] == [] and g["Q3"]["fix"] == {"text": "Set up the video", "href": f"#/{EV}/sources"}
    admin.patch("/machines/server", {"paused": True}); admin.patch(f"/machines/{bot.id}", {"paused": True})
    q = admin.get("/machines").json()["queue"]
    assert "no machine is on" in q["line"] and all(x["takers"] == [] for x in q["groups"])
    admin.patch(f"/machines/{bot.id}", {"paused": False})
    checkin(bot, mode="clip", state="clip")
    assert "no machine is on" in admin.get("/machines").json()["queue"]["line"]       # one that only records can't track
    bclaim(bot)
    assert [x["matches"][0]["label"] for x in admin.get("/machines").json()["queue"]["groups"]] == ["Q2", "Q3"]


def test_an_admins_own_client_is_a_machine_too(admin, setup):
    """Clients from before machine keys: listed once they ask for work, removable, and then told so."""
    assert claim(admin, "old-laptop")["job"]
    m = machine(admin, "m1")
    assert m["name"] == "old-laptop" and m["state"] == "working"
    assert admin.post("/machines/checkin", {"processor": "old-laptop", "name": "Kim\u2019s PC", "state": "idle"}).json()["name"] == "Kim's PC"
    admin.patch("/machines/m1", {"name": "Pit laptop"})
    assert machine(admin, "m1")["name"] == "Pit laptop"
    assert admin.delete("/machines/m1").status_code == 204
    r = claim(admin, "old-laptop")
    assert r["job"] is None and r["why"] == M.REMOVED and admin.get("/machines").json()["machines"][1:] == []
    assert claim(admin, "another")["job"]["key"] == f"{EV}_qm1"


def test_a_joined_computer_learns_the_addresses_and_shows_its_set_up(team, bot):
    """It has no account, so GET /addresses is closed to it: the check-in answer carries them."""
    assert bot.get("/addresses").status_code == 401
    assert team["admin"].put("/addresses", {"addresses": ["https://scout.example.org", "192.168.1.20:7560"]}).status_code == 200
    d = checkin(bot, state="installing", line="Setting itself up (one time): 40%")
    assert d["addresses"] == ["https://scout.example.org", "http://192.168.1.20:7560"]
    m = next(x for x in team["viewer"].get("/machines").json()["machines"] if x["id"] == "m1")
    assert m["state"] == "working" and m["line"] == M.STATE_LINE["installing"]


def test_the_trackers_state_is_the_same_sentence_everywhere(team, data, monkeypatch):
    now = time.time()
    monkeypatch.setattr(workerstatus, "STARTED", now)
    v = team["viewer"]
    line = lambda: v.get("/session").json()["processing"]["worker"]["line"]
    s = machine(v, "server")
    assert s["state"] == "offline" and s["line"] == line() and "starting" in s["line"]
    assert "starting" in v.get("/machines").json()["queue"]["line"]
    monkeypatch.setattr(workerstatus, "STARTED", now - 2 * workerstatus.FIRST_S)
    assert machine(v, "server")["line"] == line() == "This server's tracker has never started, so nothing is tracked."
    (data / "worker-status.json").write_text(json.dumps({"at": now - 900, "paused": False}))
    assert machine(v, "server")["line"] == line() and "isn't running" in line()
    (data / "worker-status.json").write_text(json.dumps({"at": now, "paused": False}))
    assert machine(v, "server")["state"] == "idle"


def test_garbage_state_files(team, data):
    (data / "config").mkdir(exist_ok=True)
    (data / "config" / "machines.json").write_text('{"paused": "server"}')
    (data / "worker-status.json").write_text("[1]")
    (data / "processors").mkdir(); (data / "processors" / "x.json").write_text(json.dumps({"id": "x", "at": time.time(), "tag": "../../x", "gpu": 5}))
    r = team["viewer"].get("/machines")
    assert r.status_code == 200 and [m["id"] for m in r.json()["machines"]] == ["server", "gpu-x"]


# ------------------------------------------------------------------ read-only media (the Docker mount, R2)
def test_read_only_media_says_so(admin, streams, bot, monkeypatch):
    a = bot.post(P + "/streams/claim", {"processor": "lap1"}).json()["assignment"]
    assert bot.get(P + "/pipeline").json()["media_writable"] is True
    live = streams["media"] / "live" / EV
    begin = lambda: bot.post(f"{P}/streams/{EV}/{a['aid']}/clips/tba-qm4", {"processor": "lap1", "size": 5000, "sha256": "0" * 64})
    k = bclaim(bot)["job"]["key"]
    bot.req("PUT", f"{P}/{EV}/{k}/results/matches?processor=lap1", json=result(1))
    os.chmod(live, 0o555); os.chmod(streams["media"], 0o555); os.chmod(streams["media"] / "live", 0o555)
    try:
        p = bot.get(P + "/pipeline").json()
        assert p["media_writable"] is False and "read" in p["media_why"]
        r = begin()
        assert r.status_code == 503 and r.json()["detail"] == PR.MEDIA_RO
        r = bot.post(P + "/streams/claim", {"processor": "lap1"}).json()
        assert r["assignment"] is None and r["why"] == PR.MEDIA_RO
        d = bot.post(f"{P}/{EV}/{k}/complete", {"processor": "lap1"}).json()     # the tracking still counts
        assert d["ok"] and d["media"] == {"ok": False, "error": PR.MEDIA_RO}
        assert admin.get("/machines").json()["recent"][0]["media"] is False
    finally:
        for p in (streams["media"], streams["media"] / "live", live): os.chmod(p, 0o755)

    def full(*a, **k): raise OSError(28, "No space left on device")
    monkeypatch.setattr(PR.os, "makedirs", full)
    r = begin()
    assert r.status_code == 507 and "full" in r.json()["detail"]


def test_why_there_is_nothing_to_do(admin, setup, bot):
    """An idle laptop is told what the matches wait for, not "40 waiting"."""
    ms = setup["ms"] + [_match(n, time.time() + 9000) for n in (8, 9)]
    for m in ms[-2:]:
        for a in m["alliances"].values(): a["score"] = -1
    up = _match(7, 1_790_009_000); up["videos"] = [{"type": "youtube", "key": "abcdefghijk"}]
    (setup["data"] / "tba" / f"event__{EV}__matches.json").write_text(json.dumps({"fetched": time.time(), "data": ms + [up]}))
    for n in ("a", "b", "c"): claim(admin, n)
    r = bclaim(bot)
    assert r["job"] is None and r["why"].startswith("nothing to track right now (3 being tracked by other machines, 1 waiting for uploaded video: "
                                                    "only the server can track those, 2 not played yet")


def test_a_number_json_has_no_word_for_is_refused_with_a_reason(setup, bot):
    """NaN and Infinity get through Python's JSON reader: the refusal repeated them, and that made it a 500."""
    from fastapi.testclient import TestClient
    c = TestClient(bot.c.tc.app, base_url="http://testserver", raise_server_exceptions=False)
    raw = lambda path, body: c.post("/app/v1" + path, content=body, headers=dict(bot.h, **{"Content-Type": "application/json"}))
    k = bclaim(bot)["job"]["key"]
    for v in ("NaN", "Infinity", "-Infinity", "1e999"):
        for path, field in (("/machines/checkin", "per_match_min"), ("/machines/checkin", "free_gb"), (f"{P}/{EV}/{k}/heartbeat", "progress")):
            r = raw(path, '{"processor": "lap1", "%s": %s}' % (field, v))
            assert r.status_code == 422 and r.json()["detail"][0]["loc"] == ["body", field], (path, v, r.text)
    r = raw("/machines/checkin", '{"processor": "lap1", "gpu": {"name": "x", "mem_mb": NaN}, "current": {"match": "%s", "progress": NaN}}' % k)
    assert r.status_code == 200 and json.loads(setup["data"].joinpath("processing", EV, k, "job.json").read_text())     # (loose parts are left out)
