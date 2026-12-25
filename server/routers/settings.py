"""Team settings (team number, season goal, worker options), the TBA key, TBA lookups for the wizard, and the server's own
addresses (what a link, QR code or install line should point at).

The TBA key is validated against TBA, stored server-side, and never returned (only `tba_key_set` + last 4 chars)."""
import datetime, ipaddress, os, re, time
from urllib.parse import urlsplit

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, ConfigDict, Field, field_validator

from .. import audit, db as DB, tba, textrules, workerconf
from ..config import cfg
from ..deps import User, _trusted_addr, is_https, require_role

router = APIRouter(tags=["settings"])


class Options(BaseModel):
    """Worker options; null = use the worker's default / its .env value."""
    model_config = ConfigDict(extra="forbid")
    poll_seconds: int | None = Field(None, ge=30, le=3600, description="seconds between TBA polls")
    gpu_device: int | None = Field(None, ge=0, le=15, description="CUDA device index inside the worker container")
    cpu_only: bool | None = Field(None, description="force CPU inference (no GPU)")
    hubcam: bool | None = Field(None, description="optional driver-station camera pass (~1-2 min/match extra)")
    paused: bool | None = Field(None, description="pause match processing and site builds (null = PAUSE_PROCESSING "
                                                   "in .env); the worker and processors follow it on their next check")
    auto_accept: bool | None = Field(None, description="use a camera setup that measured well without waiting for an "
                                                       "admin to accept it (null = on)")


class SettingsOut(BaseModel):
    team_number: int | None
    team_name: str | None
    season_goal: str | None
    tba_key_set: bool
    tba_key_hint: str | None = Field(None, description="admin only: '••••abcd'")
    setup_complete: bool = Field(False, description="an admin finished the setup wizard (imported .env values don't count)")
    options: Options | None = Field(None, description="admin only")


class SettingsPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    team_number: int | None = Field(None, ge=1, le=99999)
    season_goal: str | None = Field(None, max_length=40, description='e.g. "DCMP", "Worlds", "Win event" (plain text)')
    options: Options | None = None
    setup_complete: bool | None = None

    @field_validator("season_goal")
    @classmethod
    def check_goal(cls, v):
        return None if v is None else (textrules.label(v, 40, "season goal") or None)


class KeyIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    key: str = Field(min_length=20, max_length=128, pattern=r"^\s*[A-Za-z0-9]+\s*$")


# settings an admin can revert from the audit log (settings.* entries); never the TBA key
REVERTIBLE_KEYS = ("team_number", "team_name", "season_goal", "setup_complete", "options", *workerconf.OWN_KEYS,
                   "lockdown", "passwordless_login", "scout_overrides", "addresses")


def settings_snap(db, keys):
    return {k: DB.get_setting(db, k) for k in keys}


def apply_settings_state(db, request, user, state: dict, action, ref=None):
    """Set settings back to an audit snapshot and record it. Call inside a transaction."""
    keys = [k for k in state if k in REVERTIBLE_KEYS]
    before = settings_snap(db, keys)
    for k in keys:
        DB.set_setting(db, k, state[k])
    workerconf.write(db)
    return audit.record(db, request, user, action, ",".join(keys), None, before, settings_snap(db, keys), ref)


def settings_out(db, user: User) -> SettingsOut:
    key = DB.get_setting(db, "tba_key")
    admin = user.can("admin")
    return SettingsOut(team_number=DB.get_setting(db, "team_number"), team_name=DB.get_setting(db, "team_name"),
                       season_goal=DB.get_setting(db, "season_goal"), tba_key_set=bool(key),
                       tba_key_hint=("••••" + key[-4:]) if key and admin else None,
                       setup_complete=bool(DB.get_setting(db, "setup_complete", False)),
                       options=Options(**workerconf.options(db)) if admin else None)


def tba_key_or_409(db) -> str:
    k = DB.get_setting(db, "tba_key")
    if not k:
        raise HTTPException(409, "set the TBA key first")
    return k


def tba_call(key, path, ttl=600, not_found: str | None = None):
    """TBA GET with the app's errors; not_found = the sentence for a 404 (what isn't there and how to fix it)."""
    try:
        return tba.get(key, path, ttl)
    except tba.TBAError as e:
        if e.status == 401:
            raise HTTPException(409, "the stored TBA key was rejected by TBA; set a new one")
        if e.status == 404:
            raise HTTPException(404, not_found or "The Blue Alliance has no such team or event")
        raise HTTPException(502, str(e))


@router.get("/settings", response_model=SettingsOut, summary="Team settings (viewer+; secrets omitted)")
def get_settings(user: User = Depends(require_role("viewer")), db=Depends(DB.get_db)):
    return settings_out(db, user)


@router.patch("/settings", response_model=SettingsOut, summary="Update team number / season goal / options (admin)")
def patch_settings(body: SettingsPatch, request: Request, user: User = Depends(require_role("admin")),
                   db=Depends(DB.get_db)):
    fs = body.model_fields_set
    team_name = None
    if "team_number" in fs and body.team_number:
        key = DB.get_setting(db, "tba_key")
        if key:     # look the team up so the UI can show its name (and catch typos)
            t = tba_call(key, f"/team/frc{body.team_number}/simple", ttl=86400,
                         not_found=f"Team {body.team_number} isn't on The Blue Alliance: check the number")
            team_name = t.get("nickname")
    keys = [k for k in ("team_number", "team_name", "season_goal", "setup_complete", "options")
            if k in fs or (k == "team_name" and "team_number" in fs)]
    opts = body.options.model_dump(exclude_unset=True) if body.options else {}
    keys += [k for k in workerconf.OWN_KEYS if k in opts]
    with DB.tx(db):
        before = settings_snap(db, keys)
        if "team_number" in fs:
            DB.set_setting(db, "team_number", body.team_number)
            DB.set_setting(db, "team_name", team_name)
        if "season_goal" in fs:
            DB.set_setting(db, "season_goal", (body.season_goal or "").strip() or None)
        if "setup_complete" in fs:
            DB.set_setting(db, "setup_complete", bool(body.setup_complete))
        if "options" in fs:
            workerconf.set_options(db, opts)
        workerconf.write(db)
        if keys:
            audit.record(db, request, user, "settings.update", ",".join(keys), None, before, settings_snap(db, keys))
    return settings_out(db, user)


@router.put("/settings/tba-key", response_model=SettingsOut, summary="Validate against TBA and store the key (admin)")
def put_tba_key(body: KeyIn, request: Request, user: User = Depends(require_role("admin")), db=Depends(DB.get_db)):
    key = body.key.strip()
    try:
        tba.validate_key(key)
    except tba.TBAError as e:
        if e.status in (401, 403):
            raise HTTPException(422, "The Blue Alliance rejected this key (thebluealliance.com/account -> Read API Keys)")
        raise HTTPException(502, "couldn't reach The Blue Alliance to check the key; not saved")
    with DB.tx(db):
        old = DB.get_setting(db, "tba_key")
        DB.set_setting(db, "tba_key", key)
        workerconf.write(db)
        audit.record(db, request, user, "settings.tba_key", "tba_key", None,
                     {"set": bool(old), "hint": ("••••" + old[-4:]) if old else None}, {"set": True, "hint": "••••" + key[-4:]})
    return settings_out(db, user)


@router.delete("/settings/tba-key", response_model=SettingsOut, summary="Remove the stored TBA key (admin)")
def delete_tba_key(request: Request, user: User = Depends(require_role("admin")), db=Depends(DB.get_db)):
    with DB.tx(db):
        old = DB.get_setting(db, "tba_key")
        DB.set_setting(db, "tba_key", None)
        workerconf.write(db)
        audit.record(db, request, user, "settings.tba_key", "tba_key", None,
                     {"set": bool(old), "hint": ("••••" + old[-4:]) if old else None}, {"set": False, "hint": None})
    return settings_out(db, user)


# ------------------------------------------------------------------ TBA lookups (key stays on the server)
def _ev(e):
    d = e.get("district") or {}
    return {"key": e["key"], "name": e.get("name"), "event_type": e.get("event_type"),
            "start_date": e.get("start_date"), "end_date": e.get("end_date"), "city": e.get("city"),
            "state_prov": e.get("state_prov"), "country": e.get("country"), "district": d.get("abbreviation"),
            "year": e.get("year")}


@router.get("/tba/team/{number}", summary="Look up a team on TBA (admin)")
def tba_team(number: int, user: User = Depends(require_role("admin")), db=Depends(DB.get_db)):
    if not 1 <= number <= 99999:
        raise HTTPException(422, "bad team number")
    t = tba_call(tba_key_or_409(db), f"/team/frc{number}/simple", ttl=86400,
                 not_found=f"Team {number} isn't on The Blue Alliance: check the number")
    return {k: t.get(k) for k in ("key", "team_number", "nickname", "name", "city", "state_prov", "country")}


@router.get("/tba/events", summary="Events for a season: your team's first, then all (admin)")
def tba_events(year: int | None = Query(None, ge=1992, le=2100), user: User = Depends(require_role("admin")),
               db=Depends(DB.get_db)):
    key = tba_key_or_409(db)
    year = year or datetime.date.today().year
    allev = sorted((_ev(e) for e in tba_call(key, f"/events/{year}/simple")), key=lambda e: (e["start_date"] or "", e["key"]))
    team = DB.get_setting(db, "team_number")
    mine = []
    if team:
        try:
            mine = sorted((_ev(e) for e in tba.get(key, f"/team/frc{team}/events/{year}/simple")),
                          key=lambda e: (e["start_date"] or "", e["key"]))
        except tba.TBAError:
            mine = []
    return {"year": year, "team_number": team, "team_events": mine, "events": allev}


# ------------------------------------------------------------------ this server's addresses
# What a link, a QR code or an install line should point at. The api sits behind nginx in a container and can't see the
# machine's own addresses, so it learns them: the admin's list (setting "addresses") when there is one, else every address
# a signed-in admin has used the app on (setting "addresses_seen"). Only an admin's browser teaches it one, and only a page
# of this app in it: neither a teammate nor another program on the same machine (another port, same cookies) must be able to
# put a look-alike site into everybody's invite links.
MAX_ADDR = 8
SEEN_DAYS = 60
FRESH_DAYS = 7          # a learned https address nobody has used for this long while another one was: a tunnel that is gone
_LABEL = r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?"
_HOST_RE = re.compile(rf"^(?=.{{1,253}}$)(?:{_LABEL}\.)*(?!\d+$){_LABEL}$")
_LAN_NAMES = (".local", ".lan", ".home", ".internal", ".localdomain", ".home.arpa", ".ts.net")
_FILE_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._+-]{0,99}$")


def origin(url) -> str | None:
    """http(s)://host[:port] of an address, written one way; None if it isn't one (or carries a user name)."""
    try:
        u = urlsplit(str(url).strip())
        host, port = (u.hostname or "").lower().rstrip("."), u.port
    except ValueError:
        return None
    if u.scheme not in ("http", "https") or "@" in u.netloc or "%" in host:
        return None
    try:
        ip = ipaddress.ip_address(host)
        host = f"[{ip}]" if ip.version == 6 else str(ip)
    except ValueError:
        if not _HOST_RE.match(host):
            return None
    return f"{u.scheme}://{host}" + ("" if port in (None, {"http": 80, "https": 443}[u.scheme]) else f":{port}")


def _host(o):
    try:
        return (urlsplit(o).hostname or "").lower()
    except ValueError:
        return ""


def _loopback(o) -> bool:
    """Opens on the machine itself only."""
    h = _host(o)
    if h == "localhost" or h.endswith(".localhost"):
        return True
    try:
        ip = ipaddress.ip_address(h)
        return ip.is_loopback or ip.is_unspecified
    except ValueError:
        return False


def _kind(o) -> str:
    h = _host(o)
    return "lan" if _trusted_addr(h) or ("." not in h and ":" not in h) or h.endswith(_LAN_NAMES) else "internet"


def _here(request: Request) -> str | None:
    """The address this request came in on, as the browser knows it, or None when that isn't certain. nginx passes the
    host without its port; the page's own Referer has it, and only counts when it names the same host and scheme."""
    raw = request.headers.get("host") or ""
    o = origin(f"{'https' if is_https(request) else 'http'}://{raw}")
    ref = origin(request.headers.get("referer") or "")
    if o and ref and _host(o) == _host(ref) and o.split(":")[0] == ref.split(":")[0]:
        return ref
    return o if o and re.search(r":\d+$", raw) else None


def _downloads(base) -> dict:
    """The Client's files on this server (DATA/downloads, nginx serves them at /downloads/); its VERSION file says they
    are complete."""
    d = os.path.join(cfg.DATA, "downloads")
    try:
        with open(os.path.join(d, "VERSION")) as f:
            v = re.sub(r"[^A-Za-z0-9._+-]", "", f.read(80).strip().split("\n")[0])[:40]
        files = sorted(n for n in os.listdir(d) if n != "VERSION" and _FILE_RE.match(n)
                       and os.path.isfile(os.path.join(d, n)) and not os.path.islink(os.path.join(d, n)))
    except OSError:
        return {"url": None, "version": None, "files": []}
    return {"url": f"{base}/downloads" if base else None, "version": v or None, "files": files}


class AddressOut(BaseModel):
    url: str
    kind: str = Field(description="'internet' (opens anywhere) | 'lan' (only on the team network or Tailscale)")
    secure: bool = Field(description="https: phones can keep pages offline and copy with one tap")


class DownloadsOut(BaseModel):
    url: str | None
    version: str | None
    files: list[str]


class AddressesOut(BaseModel):
    addresses: list[AddressOut] = Field(description="best first")
    share: str | None = Field(description="the one to put in a link; null when none is known yet")
    downloads: DownloadsOut


class AddressesIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    addresses: list[str] = Field(max_length=MAX_ADDR, description="[] = go back to the addresses admins use the app on")


def learn_address(db, request: Request):
    """Every change an admin makes comes through here (deps.require_role), after its CSRF header was checked: a page on
    another port can't send one, so the Referer is this app's own."""
    here, now = _here(request), time.time()
    if here and not _loopback(here):
        seen = DB.get_setting(db, "addresses_seen", {}) or {}
        if now - seen.get(here, 0) > 86400:                # once a day is enough to keep it
            seen[here] = now
            keep = sorted(seen, key=lambda u: -seen[u])[:MAX_ADDR]
            DB.set_setting(db, "addresses_seen", {u: seen[u] for u in keep if now - seen[u] < SEEN_DAYS * 86400})


def _seen(db) -> dict:
    now = time.time()
    return {u: at for u, at in (DB.get_setting(db, "addresses_seen", {}) or {}).items() if now - at < SEEN_DAYS * 86400}


def known_addresses(db) -> list[str]:
    """The admin's list, else what admins used the app on, newest first (a Client's check-in answer carries them too)."""
    seen = _seen(db)
    return list(DB.get_setting(db, "addresses") or []) or sorted(seen, key=lambda u: -seen[u])


def _addresses_out(db, here) -> AddressesOut:
    urls, seen = known_addresses(db), {} if DB.get_setting(db, "addresses") else _seen(db)
    if here and here not in urls and not _loopback(here):
        urls.append(here)
    old = max(seen.values(), default=0) - FRESH_DAYS * 86400
    # https first, but not one that has gone quiet; stable: the admin's order, or the newest first, stays
    urls.sort(key=lambda u: (True, True) if u != here and u in seen and seen[u] < old else (not u.startswith("https:"), _kind(u) != "internet"))
    share = urls[0] if urls else here
    return AddressesOut(addresses=[AddressOut(url=u, kind=_kind(u), secure=u.startswith("https:")) for u in urls],
                        share=share, downloads=_downloads(share))


@router.get("/addresses", response_model=AddressesOut, summary="The server's addresses for links, and the Client's downloads (viewer+)")
def get_addresses(request: Request, user: User = Depends(require_role("viewer")), db=Depends(DB.get_db)):
    if user.can("admin") and request.headers.get("sec-fetch-site") == "same-origin":     # (browsers say so on https)
        learn_address(db, request)
    return _addresses_out(db, _here(request))


@router.put("/addresses", response_model=AddressesOut, summary="Set the addresses links use (admin)")
def put_addresses(body: AddressesIn, request: Request, user: User = Depends(require_role("admin")),
                  db=Depends(DB.get_db)):
    urls = []
    for raw in body.addresses:
        s = raw.strip()[:300]
        if s and "://" not in s:                           # "192.168.1.20:7560", "scout.example.org"
            s = ("http://" if _kind("http://" + s) == "lan" else "https://") + s
        o = origin(s)
        if not o:
            raise HTTPException(422, f"that isn't an address: {raw.strip()[:80]!r} (like https://scout.example.org or "
                                     "http://192.168.1.20:7560)")
        if _loopback(o):
            raise HTTPException(422, f"{o} only opens on the server itself: use the address other devices open")
        if o not in urls:
            urls.append(o)
    with DB.tx(db):
        before = settings_snap(db, ["addresses"])
        DB.set_setting(db, "addresses", urls or None)
        audit.record(db, request, user, "settings.update", "addresses", None, before, settings_snap(db, ["addresses"]))
    return _addresses_out(db, _here(request))
