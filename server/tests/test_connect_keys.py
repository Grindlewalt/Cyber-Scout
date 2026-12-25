"""One-time connection keys: an admin makes one for a teammate (POST /users/{uid}/connect-key), or a signed-in person makes
a short one for their own next device (POST /auth/device-key); it signs that account in once (POST /auth/key-login), then
it's spent. Up to 5 unused ones per account, they expire, are revocable, and are never stored or logged."""
import json, re, sqlite3, threading, time

from server import db as DB, idempotency
from server.security import normalize_connect_key, token_hash

from .conftest import new_client
from .test_hardening import audit, public_client, uid_of

KEY_RE = re.compile(r"^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){3}$")
BAD = "that connection key isn't valid (it works once and expires; ask your admin for a new one)"


def make_key(admin, uid, **body):
    r = admin.post(f"/users/{uid}/connect-key", body or None)
    assert r.status_code == 201, r.text
    return r.json()


def key_login(app, key, client=None):
    c = client or new_client(app)
    c.get("/session")
    return c, c.post("/auth/key-login", {"key": key})


def log(admin, action):
    """Audit entries with exactly this action, newest first (the API's filter is a prefix match)."""
    return [e for e in audit(admin, action=action, limit=500) if e["action"] == action]


def user_row(admin, uid):
    return [u for u in admin.get("/users").json() if u["id"] == uid][0]


def test_key_signs_in_once(team, app):
    admin = team["admin"]
    uid = uid_of(admin, "scout1")
    assert user_row(admin, uid)["connect_key_expires"] is None
    t0 = time.time()
    k = make_key(admin, uid)
    assert KEY_RE.match(k["key"]) and k["user_id"] == uid and k["username"] == "scout1"
    assert set(k) == {"key", "user_id", "username", "display_name", "expires_at"}
    assert abs(k["expires_at"] - (t0 + 168 * 3600)) < 60                       # default: 7 days
    assert user_row(admin, uid)["connect_key_expires"] == k["expires_at"]
    c, r = key_login(app, k["key"])
    assert r.status_code == 200, r.text
    s = r.json()
    assert s["user"]["username"] == "scout1" and s["user"]["role"] == "scout" and s["csrf"]
    assert c.tc.cookies.get("cs_session") and c.get("/auth/check").status_code == 204
    assert c.post("/events/2026wasam/notes", {"team": "frc4911", "text": "signed in by key"}).status_code == 201
    row = DB.connect().execute("SELECT net_locked FROM sessions WHERE token_hash=?",
                               (token_hash(c.tc.cookies.get("cs_session")),)).fetchone()
    assert row["net_locked"] == 0                                               # a full session
    # spent: a second use (another device, or the same one) gets the one generic answer
    _, r2 = key_login(app, k["key"])
    assert r2.status_code == 401 and r2.json()["detail"] == BAD
    assert user_row(admin, uid)["connect_key_expires"] is None


def test_expired_key_is_refused_and_purged(team, app):
    admin = team["admin"]
    uid = uid_of(admin, "viewer1")
    k = make_key(admin, uid, hours=1)
    c = DB.connect()
    c.execute("UPDATE connect_keys SET expires_at=? WHERE user_id=?", (time.time() - 1, uid))
    assert user_row(admin, uid)["connect_key_expires"] is None
    _, r = key_login(app, k["key"])
    assert r.status_code == 401 and r.json()["detail"] == BAD
    assert log(admin, "auth.key_login_failed")[0]["after"] == {"reason": "expired"}
    assert c.execute("SELECT COUNT(*) FROM connect_keys").fetchone()[0] == 0     # purged on the way


def test_keys_work_next_to_each_other_up_to_five(team, app):
    """One for the phone, one for the laptop: a new key doesn't cancel the one that was sent a minute ago."""
    admin = team["admin"]
    uid = uid_of(admin, "scout1")
    k1, k2 = make_key(admin, uid), make_key(admin, uid, hours=2)
    assert k1["key"] != k2["key"]
    assert user_row(admin, uid)["connect_key_expires"] == k1["expires_at"]       # the one that lasts longest
    assert log(admin, "auth.key_created")[0]["before"] is None
    assert key_login(app, k1["key"])[1].status_code == 200
    assert user_row(admin, uid)["connect_key_expires"] == k2["expires_at"]
    # past five unused ones the one that would run out first goes (k2: 2 hours)
    ks = [make_key(admin, uid, hours=10 + i) for i in range(5)]
    e = log(admin, "auth.key_created")[0]
    assert e["before"] == {"expires_at": k2["expires_at"]} and e["after"] == {"expires_at": ks[-1]["expires_at"]}
    assert DB.connect().execute("SELECT COUNT(*) FROM connect_keys WHERE user_id=? AND used_at IS NULL", (uid,)).fetchone()[0] == 5
    assert key_login(app, k2["key"])[1].status_code == 401
    assert [key_login(app, k["key"])[1].status_code for k in ks] == [200] * 5
    # another account's keys are never touched, and revoking takes all of one account's
    other = make_key(admin, uid_of(admin, "viewer1"))
    a, b = make_key(admin, uid), make_key(admin, uid)
    assert admin.delete(f"/users/{uid}/connect-key").status_code == 204
    assert [key_login(app, k["key"])[1].status_code for k in (a, b, other)] == [401, 401, 200]


def test_old_database_drops_the_one_key_limit(data):
    """A database from before several keys per account: rebuilt once, its keys keep working."""
    c = sqlite3.connect(data / "app.db")
    c.executescript("""
      CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE, display_name TEXT NOT NULL
        DEFAULT '', pw_hash TEXT NOT NULL, role TEXT NOT NULL, disabled INTEGER NOT NULL DEFAULT 0, created_at REAL NOT NULL,
        updated_at REAL NOT NULL, last_login REAL, pw_strength INTEGER NOT NULL DEFAULT 2);
      CREATE TABLE connect_keys (key_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE
        CASCADE, created_at REAL NOT NULL, expires_at REAL NOT NULL, created_by INTEGER, used_at REAL);
      INSERT INTO users(id,username,pw_hash,role,created_at,updated_at) VALUES (1,'coach','x','admin',0,0),(2,'kid','x','scout',0,0);
      INSERT INTO connect_keys VALUES ('h1',1,10,4e9,1,NULL),('h2',2,20,4e9,1,30);
    """)
    c.commit(); c.close()
    DB.init(); DB.init()                                                        # idempotent
    c = DB.connect()
    assert [tuple(r) for r in c.execute("SELECT key_hash,user_id,created_at,created_by,used_at,by_session FROM connect_keys "
                                        "ORDER BY key_hash")] == [("h1", 1, 10, 1, None, None), ("h2", 2, 20, 1, 30, None)]
    c.execute("INSERT INTO connect_keys(key_hash,user_id,created_at,expires_at) VALUES('h3',1,0,4e9)")      # a second one
    c.execute("DELETE FROM users WHERE id=1")                                    # deleting the account still takes its keys
    assert [r[0] for r in c.execute("SELECT key_hash FROM connect_keys")] == ["h2"]


def test_revoke(team, app):
    admin = team["admin"]
    uid = uid_of(admin, "scout1")
    k = make_key(admin, uid)
    assert admin.delete(f"/users/{uid}/connect-key").status_code == 204
    assert user_row(admin, uid)["connect_key_expires"] is None
    assert key_login(app, k["key"])[1].status_code == 401
    assert admin.delete(f"/users/{uid}/connect-key").status_code == 204          # none left: still 204 ...
    revoked = log(admin, "auth.key_revoked")
    assert len(revoked) == 1 and revoked[0]["target"] == f"user:{uid}"          # ... and only one entry
    assert not audit(admin, action="http.delete")                              # (no fallback entry for the no-op)
    assert admin.delete("/users/9999/connect-key").status_code == 404
    assert admin.post("/users/9999/connect-key").status_code == 404


def test_disabled_accounts(team, app):
    admin = team["admin"]
    uid = uid_of(admin, "scout1")
    k = make_key(admin, uid)
    assert admin.patch(f"/users/{uid}", {"disabled": True}).status_code == 200    # disabling drops the key
    assert log(admin, "users.update")[0]["after"]["connect_key_revoked"] is True
    assert key_login(app, k["key"])[1].status_code == 401
    r = admin.post(f"/users/{uid}/connect-key")
    assert r.status_code == 409 and "enable the account first" in r.json()["detail"]
    # re-enabled the old key stays dead; a key left on an account disabled behind the API's back doesn't work either
    assert admin.patch(f"/users/{uid}", {"disabled": False}).status_code == 200
    assert key_login(app, k["key"])[1].status_code == 401
    k2 = make_key(admin, uid)
    DB.connect().execute("UPDATE users SET disabled=1 WHERE id=?", (uid,))
    _, r = key_login(app, k2["key"])
    assert r.status_code == 401 and r.json()["detail"] == BAD
    assert log(admin, "auth.key_login_failed")[0]["after"] == {"reason": "disabled"}


def test_deleting_the_account_deletes_its_key(team, app):
    admin = team["admin"]
    uid = uid_of(admin, "viewer1")
    k = make_key(admin, uid)
    assert admin.delete(f"/users/{uid}").status_code == 204
    assert DB.connect().execute("SELECT COUNT(*) FROM connect_keys").fetchone()[0] == 0
    assert key_login(app, k["key"])[1].status_code == 401


def test_only_admins_make_or_revoke_keys(team, app):
    uid = uid_of(team["admin"], "viewer1")
    for role in ("viewer", "scout", "strategist"):
        assert team[role].post(f"/users/{uid}/connect-key").status_code == 403, role
        assert team[role].delete(f"/users/{uid}/connect-key").status_code == 403, role
    anon = new_client(app)
    anon.get("/session")
    assert anon.post(f"/users/{uid}/connect-key").status_code == 401
    assert DB.connect().execute("SELECT COUNT(*) FROM connect_keys").fetchone()[0] == 0


def test_hours_validation(team):
    admin = team["admin"]
    uid = uid_of(admin, "viewer1")
    for body in ({"hours": 0}, {"hours": 721}, {"hours": "soon"}, {"hours": 1.5}, {"hours": 5, "user": 1}):
        assert admin.post(f"/users/{uid}/connect-key", body).status_code == 422, body
    t0 = time.time()
    assert abs(make_key(admin, uid, hours=720)["expires_at"] - (t0 + 720 * 3600)) < 60
    assert abs(make_key(admin, uid, hours=1)["expires_at"] - (t0 + 3600)) < 60
    assert abs(admin.post(f"/users/{uid}/connect-key", {}).json()["expires_at"] - (t0 + 168 * 3600)) < 60


def test_normalization(team, app, monkeypatch):
    from server.routers import auth
    assert normalize_connect_key("7oql m9xa-p4hd w8ie") == "70Q1M9XAP4HDW81E"
    assert normalize_connect_key(" 70Q1-M9XA-P4HD-W81E\n") == "70Q1M9XAP4HDW81E"
    for bad in ("", "70Q1-M9XA-P4HD-W81", "70Q1-M9XA-P4HD-W81EE", "U0Q1-M9XA-P4HD-W81E", "70Q1_M9XA_P4HD_W81E",
                "70Q1-M9XA-P4HD-W8!E", "７0Q1-M9XA-P4HD-W81E"):
        assert normalize_connect_key(bad) is None, bad
    keys = iter(["70Q1-M9XA-P4HD-W81E", "70Q1-M9XA-P4HD-W81F"])
    monkeypatch.setattr(auth, "new_connect_key", lambda: next(keys))
    admin = team["admin"]
    uid = uid_of(admin, "scout1")
    assert make_key(admin, uid)["key"] == "70Q1-M9XA-P4HD-W81E"
    assert key_login(app, "7oql m9xa-p4hd w8ie")[1].status_code == 200          # lowercase, O/0, L/1, I/1, spaces
    make_key(admin, uid)
    assert key_login(app, "70q1m9xap4hdw81f")[1].status_code == 200             # no dashes
    # not 16 characters of the alphabet: the same 401 (and it counts as a failed sign-in)
    for bad in ("70Q1-M9XA-P4HD-W81", "U0Q1-M9XA-P4HD-W81E"):
        _, r = key_login(app, bad)
        assert r.status_code == 401 and r.json()["detail"] == BAD
    assert log(admin, "auth.key_login_failed")[0]["after"] == {"reason": "malformed"}
    _, r = key_login(app, "x" * 65)
    assert r.status_code == 422


def test_rate_limit(team, app):
    admin = team["admin"]
    k = make_key(admin, uid_of(admin, "scout1"))
    c = new_client(app)
    c.get("/session")
    codes = [c.post("/auth/key-login", {"key": "0000-0000-0000-%04d" % i}).status_code for i in range(10)]
    assert codes == [401] * 10
    r = c.post("/auth/key-login", {"key": k["key"]})                            # checked before the lookup
    assert r.status_code == 429 and int(r.headers["Retry-After"]) > 0
    assert key_login(app, k["key"], new_client(app, client=("10.0.0.99", 50000)))[1].status_code == 200
    # key failures also count against the per-IP bucket (30 / 15 min) that password sign-ins share
    other = new_client(app, client=("10.0.0.77", 50000))
    other.get("/session")
    assert [other.post("/auth/key-login", {"key": "1111-1111-1111-%04d" % i}).status_code
            for i in range(10)] == [401] * 10
    assert [other.post("/auth/login", {"username": f"u{i}", "password": "wrong pw"}).status_code
            for i in range(20)] == [401] * 20
    assert other.post("/auth/login", {"username": "scout1", "password": "password-scout"}).status_code == 429


def test_key_session_is_a_full_session(team, app):
    """No password, sign-in with no password switched off, from the internet, during a lockdown: the key is the
    credential, so the session works like a password sign-in (like /auth/login, lockdown doesn't stop sign-ins)."""
    admin = team["admin"]
    r = admin.post("/users", {"username": "rookie", "display_name": "Rookie Ray", "role": "scout"})
    assert r.status_code == 201
    assert admin.patch("/admin/security", {"passwordless_login": "never", "lockdown": True}).status_code == 200
    k = make_key(admin, uid_of(admin, "rookie"))
    pc = public_client(app)
    c, r = key_login(app, k["key"], pc)
    assert r.status_code == 200 and r.json()["user"]["username"] == "rookie" and r.json()["network"] == "public"
    assert c.get("/auth/check").status_code == 204                             # through the tunnel too
    e = log(admin, "auth.key_login")[0]
    assert e["user"]["username"] == "rookie" and e["via"] == "public"


def test_parallel_uses_only_one_wins(team, app):
    admin = team["admin"]
    k = make_key(admin, uid_of(admin, "scout1"))
    clients = [new_client(app, client=(f"10.0.1.{i}", 50000)) for i in range(6)]
    for c in clients:
        c.get("/session")
    go, codes = threading.Barrier(len(clients)), []

    def use(c):
        go.wait()
        codes.append(c.post("/auth/key-login", {"key": k["key"]}).status_code)
    ts = [threading.Thread(target=use, args=(c,)) for c in clients]
    for t in ts: t.start()
    for t in ts: t.join()
    assert sorted(codes) == [200] + [401] * 5
    assert len(log(admin, "auth.key_login")) == 1
    assert {e["after"]["reason"] for e in log(admin, "auth.key_login_failed")} == {"used"}


def test_key_login_needs_csrf(team, app):
    k = make_key(team["admin"], uid_of(team["admin"], "scout1"))
    c = new_client(app)
    c.get("/session")
    assert c.post("/auth/key-login", {"key": k["key"]}, csrf=False).status_code == 403
    assert c.post("/auth/key-login", {"key": k["key"], "username": "coach"}).status_code == 422
    assert key_login(app, k["key"], c)[1].status_code == 200                       # not spent by the refusals


def test_audit_and_storage_never_hold_the_key(team, app):
    admin = team["admin"]
    uid = uid_of(admin, "scout1")
    # the web app / Client send an Idempotency-Key on writes: a new key is never stored for replay
    h = {"X-CSRF-Token": admin.tc.cookies.get("cs_csrf"), "Idempotency-Key": "same-key-1"}
    r1 = admin.tc.post(f"/app/v1/users/{uid}/connect-key", json={"hours": 5}, headers=h)
    r2 = admin.tc.post(f"/app/v1/users/{uid}/connect-key", json={"hours": 5}, headers=h)
    assert r1.status_code == r2.status_code == 201 and "Idempotent-Replayed" not in r2.headers
    k1, k = r1.json()["key"], r2.json()["key"]
    assert k1 != k
    c, r = key_login(app, k)
    assert r.status_code == 200
    key_login(app, k)                                                            # reuse: logged as such
    key_login(app, "ZZZZ-ZZZZ-ZZZZ-ZZZZ")                                         # unknown
    make_key(admin, uid)
    assert admin.delete(f"/users/{uid}/connect-key").status_code == 204
    db = DB.connect()
    secrets_ = [k1, k, normalize_connect_key(k1), normalize_connect_key(k)]
    for table in ("audit_log", "connect_keys", "idempotency", "sessions", "settings"):
        blob = json.dumps([list(r) for r in db.execute(f"SELECT * FROM {table}")], default=str)
        assert not any(s in blob for s in secrets_), table
    entries = audit(admin, action="auth.key", limit=50)
    acts = [e["action"] for e in entries]
    assert acts.count("auth.key_created") == 3 and acts.count("auth.key_revoked") == 1
    assert acts.count("auth.key_login") == 1 and acts.count("auth.key_login_failed") == 2
    by = {e["action"]: e for e in reversed(entries)}                             # newest of each
    assert by["auth.key_created"]["target"] == f"user:{uid}" and set(by["auth.key_created"]["after"]) == {"expires_at"}
    assert by["auth.key_login"]["target"] == f"user:{uid}" and by["auth.key_login"]["user"]["username"] == "scout1"
    fails = [e for e in entries if e["action"] == "auth.key_login_failed"]
    assert {e["after"]["reason"] for e in fails} == {"used", "unknown"}
    assert {e["target"] for e in fails} == {f"user:{uid}", None}
    # Activity "changes only": making / revoking a key is a change, signing in with one isn't
    ch = {e["action"] for e in admin.get("/audit?changes=true&limit=500").json()["entries"]}
    assert {"auth.key_created", "auth.key_revoked"} <= ch and not ch & {"auth.key_login", "auth.key_login_failed"}


# ---- device keys: a signed-in person adds their own next device (POST /auth/device-key)
def device_key(c):
    r = c.post("/auth/device-key", {})
    assert r.status_code == 201, r.text
    return r.json()


def test_device_key_signs_in_the_same_account_once(team, app):
    scout = team["scout"]
    t0 = time.time()
    k = device_key(scout)
    assert set(k) == {"key", "expires_at"} and KEY_RE.match(k["key"])
    assert abs(k["expires_at"] - (t0 + 15 * 60)) < 30                            # short: it's for the phone in your hand
    c, r = key_login(app, k["key"])
    assert r.status_code == 200 and r.json()["user"]["username"] == "scout1" and r.json()["user"]["role"] == "scout"
    assert scout.get("/auth/check").status_code == 204 and c.get("/auth/check").status_code == 204      # both stay in
    assert key_login(app, k["key"])[1].status_code == 401
    assert device_key(c)["key"] != k["key"]                                      # the new device can add the next one
    e = log(team["admin"], "auth.key_created")[-1]
    assert e["user"]["username"] == "scout1" and e["target"] == f"user:{uid_of(team['admin'], 'scout1')}"
    assert e["after"] == {"expires_at": k["expires_at"], "own_device": True}


def test_device_key_is_only_ever_for_yourself(team, app):
    """Nobody can ask for someone else's, longer, or stronger: the body takes nothing, and the role is the account's own at
    the moment the key is used."""
    admin, scout = team["admin"], team["scout"]
    uid = uid_of(admin, "scout1")
    for body in ({"user_id": 1}, {"username": "coach"}, {"hours": 720}, {"role": "admin"}, {"expires_at": 4e9}, [1]):
        assert scout.post("/auth/device-key", body).status_code == 422, body
    anon = new_client(app)
    anon.get("/session")
    assert anon.post("/auth/device-key", {}).status_code == 401
    assert scout.post("/auth/device-key", {}, csrf=False).status_code == 403
    assert DB.connect().execute("SELECT COUNT(*) FROM connect_keys").fetchone()[0] == 0
    k = device_key(scout)
    assert admin.patch(f"/users/{uid}", {"role": "viewer"}).status_code == 200
    assert key_login(app, k["key"])[1].json()["user"]["role"] == "viewer"


def test_no_password_sign_in_cant_be_turned_into_a_full_one(team, app):
    """Signed in without a password, a session only works on the team network. A key gives a full session, so such a
    session must not be able to make one."""
    admin = team["admin"]
    assert admin.post("/users", {"username": "rookie", "display_name": "Rookie Ray", "role": "scout"}).status_code == 201
    c = new_client(app)
    assert c.login("rookie", "").status_code == 200
    r = c.post("/auth/device-key", {})
    assert r.status_code == 403 and "password" in r.json()["detail"]
    assert DB.connect().execute("SELECT COUNT(*) FROM connect_keys").fetchone()[0] == 0
    # with a password set, this same session is a full one
    assert c.post("/auth/password", {"current_password": "", "new_password": "mine"}).status_code == 204
    assert device_key(c)["key"]


def test_device_key_dies_with_the_session_that_made_it(team, app):
    """Whoever used an open laptop for a minute keeps nothing: signing it out, changing the password or "sign everyone out"
    also ends the keys it made."""
    admin, scout = team["admin"], team["scout"]

    def refused(key):
        r = key_login(app, key)[1]
        return r.status_code == 401 and r.json()["detail"] == BAD and \
            log(admin, "auth.key_login_failed")[0]["after"] == {"reason": "device signed out"}

    def second():
        c = new_client(app)
        assert c.login("scout1", "password-scout").status_code == 200
        return c
    stolen = second()
    k = device_key(stolen)
    assert stolen.post("/auth/logout").status_code == 204 and refused(k["key"])
    stolen = second()
    k, mine = device_key(stolen), device_key(scout)
    assert scout.post("/auth/password", {"current_password": "password-scout", "new_password": "another good one"}).status_code == 204
    assert refused(k["key"])
    assert key_login(app, mine["key"])[1].status_code == 200                       # the device that changed it stays in
    k = device_key(scout)
    assert admin.post("/admin/sessions/revoke", {}).status_code == 200 and refused(k["key"])
    # ... while an admin's invite has no session behind it
    k = make_key(admin, uid_of(admin, "scout1"))
    assert admin.post("/admin/sessions/revoke", {}).status_code == 200
    assert key_login(app, k["key"])[1].status_code == 200


def test_device_keys_cant_push_out_an_invite_or_pile_up(team, app):
    admin, scout = team["admin"], team["scout"]
    uid = uid_of(admin, "scout1")
    invite = make_key(admin, uid, hours=24)
    codes = [scout.post("/auth/device-key", {}).status_code for _ in range(9)]
    assert codes[:6] == [201] * 6 and set(codes[6:]) == {429}                     # 6 a minute
    n = DB.connect().execute("SELECT COUNT(*) FROM connect_keys WHERE user_id=? AND used_at IS NULL", (uid,)).fetchone()[0]
    assert n == 5
    assert key_login(app, invite["key"])[1].status_code == 200


def test_device_key_and_disabled_accounts_and_lockdown(team, app):
    admin, scout = team["admin"], team["scout"]
    uid = uid_of(admin, "scout1")
    k = device_key(scout)
    assert admin.patch(f"/users/{uid}", {"disabled": True}).status_code == 200
    assert key_login(app, k["key"])[1].status_code == 401
    assert scout.post("/auth/device-key", {}).status_code == 401
    assert admin.patch(f"/users/{uid}", {"disabled": False}).status_code == 200
    assert key_login(app, k["key"])[1].status_code == 401                          # still dead
    assert admin.patch("/admin/security", {"lockdown": True}).status_code == 200    # an admin is looking into something:
    assert team["viewer"].post("/auth/device-key", {}).status_code == 423           # no new ways in for the others
    assert device_key(admin)["key"]


def test_device_key_is_never_stored(team, app):
    scout = team["scout"]
    h = {"X-CSRF-Token": scout.tc.cookies.get("cs_csrf"), "Idempotency-Key": "same-key-2"}
    r1, r2 = (scout.tc.post("/app/v1/auth/device-key", json={}, headers=h) for _ in range(2))
    assert r1.status_code == r2.status_code == 201 and "Idempotent-Replayed" not in r2.headers
    assert r1.headers["cache-control"] == "no-store"
    ks = [r.json()["key"] for r in (r1, r2)]
    assert ks[0] != ks[1]
    secrets_ = ks + [normalize_connect_key(k) for k in ks]
    db = DB.connect()
    for table in ("audit_log", "connect_keys", "idempotency", "sessions", "settings"):
        blob = json.dumps([list(r) for r in db.execute(f"SELECT * FROM {table}")], default=str)
        assert not any(s in blob for s in secrets_), table


def test_every_route_that_answers_with_a_secret_is_never_replayed_from_storage(app):
    """An Idempotency-Key answer is stored for 48 h: no route that hands out a key or token may be among them."""
    spec = app.openapi()

    def props(schema):
        ref = (schema or {}).get("$ref")
        return (spec["components"]["schemas"][ref.rsplit("/", 1)[1]] if ref else schema or {}).get("properties", {})
    found = set()
    for path, ops in spec["paths"].items():
        for m, op in ops.items():
            if m not in ("post", "put", "patch", "delete"):
                continue
            for code, r in op.get("responses", {}).items():
                ps = props(((r.get("content") or {}).get("application/json") or {}).get("schema")) if code[0] == "2" else {}
                if any(n in ("token", "secret", "password") or "shown once" in str(p.get("description")) for n, p in ps.items()):
                    found.add(path)
    assert {"/app/v1/users/{uid}/connect-key", "/app/v1/auth/device-key"} <= found
    real = [re.sub(r"\{[^}]+\}", "7", p) for p in found] + [
        "/app/v1/machines", "/app/v1/machines/7/key", "/app/v1/machines/join"]
    for p in real:
        assert p in idempotency.EXCLUDE or idempotency.EXCLUDE_RE.fullmatch(p), p


def test_who_came_by_link_can_choose_a_password(team, app):
    """They never saw the one the admin's page made up, so nobody asks them for it; everything else about it holds."""
    admin = team["admin"]
    uid = admin.post("/users", {"username": "maya", "display_name": "Maya", "role": "scout", "password": "7d7n-72an-s378-rf"}).json()["id"]
    key = lambda: admin.post(f"/users/{uid}/connect-key", {}).json()["key"]
    seen = lambda: next(u for u in admin.get("/users").json() if u["id"] == uid)["first_password_at"]
    phone, tablet = new_client(app), new_client(app)
    for c in (phone, tablet):
        c.get("/session")
        assert c.post("/auth/key-login", {"key": key()}).json()["user"]["password_set"] is False
    spare = tablet.post("/auth/device-key", {}).json()["key"]
    assert seen() is None
    assert phone.get("/session").json()["user"]["password_set"] is False
    assert phone.post("/auth/password", {"new_password": "abc"}).status_code == 422            # the rules stay
    assert phone.post("/auth/password", {"new_password": "robots like fuel"}, csrf=False).status_code == 403
    assert phone.post("/auth/password", {"new_password": "robots like fuel"}).status_code == 204
    assert phone.get("/session").json()["user"]["password_set"] is True
    assert tablet.get("/session").json()["user"] is None                                       # the other devices are out
    e = admin.get("/audit?limit=5&action=auth.password").json()["entries"][0]
    assert e["user"]["username"] == "maya" and e["after"] == {"has_password": True, "first": True}
    assert e["id"] in [x["id"] for x in admin.get("/audit?changes=true").json()["entries"]]
    assert seen() == e["at"], "admins see it: a device somebody else holds could have done it"
    tablet.get("/session")
    assert tablet.post("/auth/key-login", {"key": spare}).status_code == 401                    # nor back in with what they made
    # from now on it takes the current one
    assert phone.post("/auth/password", {"new_password": "something else"}).status_code == 403
    assert phone.post("/auth/password", {"current_password": "robots like fuel", "new_password": "something else"}).status_code == 204
    assert tablet.login("maya", "something else").json()["user"]["password_set"] is True
    assert seen() == e["at"], "changing it again doesn't hide it"
    # the admin sets a new one: whoever signs in by link again doesn't know it, whoever types it does
    assert admin.patch(f"/users/{uid}", {"password": "from the admin"}).status_code == 200
    phone.get("/session")
    assert phone.post("/auth/key-login", {"key": key()}).json()["user"]["password_set"] is False
    assert tablet.login("maya", "from the admin").json()["user"]["password_set"] is True
    assert seen() is None
    assert phone.post("/auth/password", {"new_password": "something new"}).status_code == 403


def test_accounts_that_only_ever_came_by_link_before_this_was_kept(data):
    from server import db as DB
    DB.init(); c = DB.connect()
    c.execute("ALTER TABLE users DROP COLUMN pw_known")
    for i, (name, acts) in enumerate({"coach": ["auth.setup"], "maya": ["auth.key_login"], "sam": ["auth.key_login", "auth.login"], "new": []}.items(), 1):
        c.execute("INSERT INTO users(id,username,pw_hash,role,created_at,updated_at) VALUES(?,?,'x','scout',0,0)", (i, name))
        for a in acts: c.execute("INSERT INTO audit_log(at,user_id,action) VALUES(1,?,?)", (i, a))
    DB.init(); DB.init()
    assert {r["username"]: r["pw_known"] for r in c.execute("SELECT * FROM users")} == {"coach": 1, "maya": 0, "sam": 1, "new": 1}
