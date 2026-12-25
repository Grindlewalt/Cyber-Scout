"""Followed events (what the worker tracks)."""
import datetime, os, re, time

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, ConfigDict, Field

from .. import audit, db as DB, readiness, workerconf, workerstatus
from ..config import cfg
from ..deps import EVENT_RE, User, require_role, valid_event
from .settings import tba_call, tba_key_or_409

router = APIRouter(prefix="/events", tags=["events"])


class EventOut(BaseModel):
    key: str
    name: str | None
    year: int | None
    start_date: str | None
    added_at: float
    end_date: str | None = None
    city: str | None = None
    state_prov: str | None = None
    country: str | None = None
    short_name: str | None = Field(None, description="TBA short name, e.g. Sammamish (site build)")
    # from the worker's site build (DATA/site/api/<ev>/event.json) + the calibration files on disk
    n_done: int | None = Field(None, description="matches tracked so far (site build)")
    n_total: int | None = Field(None, description="matches known (TBA + livestream)")
    updated: float | None = Field(None, description="last site build (unix s); null = never built")
    calibrated: bool = Field(False, description="an overhead/livestream camera calibration exists")
    needs_setup: bool = Field(True, description="matches can't be tracked yet: neither the match uploads nor the stream of the "
                                                "day (camera + field box) are set up")
    ready: bool = Field(False, description="GET /events/{ev}/readiness: a match played now is tracked")
    ready_line: str | None = Field(None, description="... its headline: ready, what we wait for, or the one thing left")


class EventIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    key: str = Field(min_length=5, max_length=24, description="TBA event key, e.g. 2026wasam")


COLS = ("name", "year", "start_date", "end_date", "city", "state_prov", "country")


def _snap(db, ev):
    r = db.execute("SELECT key, name, year, start_date, end_date, city, state_prov, country, added_at, added_by "
                   "FROM events WHERE key=?", (ev,)).fetchone()
    return {"row": dict(r)} if r else None


def _upsert(db, ev, row, added_at, added_by):
    db.execute("INSERT INTO events(key,name,year,start_date,end_date,city,state_prov,country,added_at,added_by) "
               "VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(key) DO UPDATE SET name=excluded.name, year=excluded.year, "
               "start_date=excluded.start_date, end_date=excluded.end_date, city=excluded.city, "
               "state_prov=excluded.state_prov, country=excluded.country",
               (ev, *[row.get(k) for k in COLS], added_at, added_by))


def apply_events_state(db, request, user, ev, state, action, ref=None):
    """Follow / unfollow `ev` to match an audit snapshot ({"row": {...}} or None) and record it. Inside a tx."""
    before = _snap(db, ev)
    if state is None:
        db.execute("DELETE FROM events WHERE key=?", (ev,))
    else:
        row = state["row"]
        _upsert(db, ev, row, row.get("added_at") or time.time(), row.get("added_by"))
    DB.set_setting(db, "events_configured", True)
    workerconf.write(db)
    return audit.record(db, request, user, action, ev, ev, before, _snap(db, ev), ref)


def calibrated(ev) -> bool:
    """Overhead camera (camera.json) or a livestream camera (camera_<source>.json) saved for this event.  The repo's
    shipped calibrations (events/<ev>/) aren't in the api image: the worker reports those in the site build."""
    d = os.path.join(cfg.DATA, "events", ev)
    try:
        names = os.listdir(d)
    except OSError:
        return False
    return any(n == "camera.json" or (n.startswith("camera_") and n.endswith(".json")) for n in names)


def event_out(r, db=None, ws=None) -> EventOut:
    """db: adds ready / ready_line (not needed by the sync list)."""
    s = readiness.site_summary(r["key"])
    x = readiness.readiness(db, r["key"], r, ws) if db is not None else {}
    cal = calibrated(r["key"]) or bool(s.get("calibrated"))
    try:
        needs = not readiness.can_track(r["key"], None, r)
    except Exception:                                  # an odd file: readiness() above logged it and says so
        needs = True
    return EventOut(key=r["key"], name=r["name"] or s.get("name"), year=r["year"],
                    start_date=r["start_date"] or s.get("start"), end_date=r["end_date"] or s.get("end"),
                    city=r["city"] or s.get("city"), state_prov=r["state_prov"] or s.get("state_prov"),
                    country=r["country"], short_name=s.get("short_name"), added_at=r["added_at"],
                    n_done=s.get("n_done"), n_total=s.get("n_total"),
                    updated=s.get("updated"), calibrated=cal, needs_setup=needs,
                    ready=x.get("ready", False), ready_line=x.get("headline"))


# ------------------------------------------------------------------ search TBA (the competition switcher's "Add")
class EventHit(BaseModel):
    key: str
    name: str | None = None
    short_name: str | None = None
    event_type: int | None = Field(None, description="TBA event_type (99 offseason, 100 preseason)")
    offseason: bool = False
    start_date: str | None = None
    end_date: str | None = None
    city: str | None = None
    state_prov: str | None = None
    country: str | None = None
    district: str | None = None
    year: int | None = None
    followed: bool = False
    your_team: bool = Field(False, description="your team (settings.team_number) is registered")
    when: str = Field("later", description="now | soon (within 14 days) | recent (ended within 14 days) | later | past")


class EventSearchOut(BaseModel):
    year: int
    q: str
    team_number: int | None = None
    results: list[EventHit]
    n_matched: int = Field(0, description="events matching before the limit")


def _when(e, today):
    s, t = e.get("start_date") or "", e.get("end_date") or e.get("start_date") or ""
    if not s: return "later"
    d = lambda x: datetime.date.fromisoformat(x[:10])
    try:
        ds, de = (d(s) - today).days, (d(t) - today).days
    except ValueError:
        return "later"
    return "now" if ds <= 0 <= de else "soon" if 0 < ds <= 14 else "recent" if -14 <= de < 0 else "later" if ds > 0 else "past"


_WHEN_RANK = {"now": 0, "soon": 1, "recent": 2, "later": 3, "past": 4}


def _score(e, words, needle):
    """0 = no match; higher = better.  Key exact > key prefix > every word starts a word of the name / place."""
    key = e["key"].lower()
    if needle and key == needle: return 100
    if needle and key.startswith(needle): return 60
    code = key[4:]
    hay = " ".join(str(e.get(k) or "") for k in ("name", "short_name", "city", "state_prov", "country", "district")).lower()
    toks = re.findall(r"[a-z0-9]+", hay)
    sc = 0
    for w in words:
        if code.startswith(w) or w == code: sc += 8
        elif any(t.startswith(w) for t in toks): sc += 5
        elif w in hay or w in key: sc += 2
        else: return 0
    return sc


@router.get("/search", response_model=EventSearchOut, summary="Find an event on TBA by name, place or key (admin)")
def search_events(q: str = Query("", max_length=80), year: int | None = Query(None, ge=1992, le=2100),
                  limit: int = Query(12, ge=1, le=50), user: User = Depends(require_role("admin")), db=Depends(DB.get_db)):
    """The season's events (TBA /events/{year}/simple, cached an hour) ranked against `q` (words match the start of
    a word of the name, city, state, district or the key).  Empty q: events on now, soon and just ended first, your
    team's events next.  A full event key from another season is looked up directly.  The TBA key never leaves
    the server."""
    key = tba_key_or_409(db)
    needle = q.strip().lower()
    m = re.match(r"^(\d{4})", needle)
    year = year or (int(m.group(1)) if m and 1992 <= int(m.group(1)) <= 2100 else datetime.date.today().year)
    try:
        evs = list(tba_call(key, f"/events/{year}/simple", ttl=3600) or [])
    except HTTPException as e:
        if e.status_code != 404: raise
        evs = []
    if EVENT_RE.match(needle) and not any(e.get("key") == needle for e in evs):
        try:
            evs.append(tba_call(key, f"/event/{needle}/simple", ttl=3600))
        except HTTPException as e:
            if e.status_code != 404: raise
    team = DB.get_setting(db, "team_number")
    mine = set()
    if team:
        try:
            mine = {e["key"] for e in tba_call(key, f"/team/frc{int(team)}/events/{year}/simple", ttl=3600) or []}
        except (HTTPException, ValueError, TypeError):
            mine = set()
    followed = {r["key"] for r in db.execute("SELECT key FROM events").fetchall()}
    words = [w for w in re.findall(r"[a-z0-9]+", needle) if not (len(w) == 4 and w.isdigit() and int(w) == year)]
    today = datetime.date.today()
    hits = []
    for e in evs:
        if not isinstance(e, dict) or not EVENT_RE.match(str(e.get("key") or "")): continue
        sc = _score(e, words, needle) if words or EVENT_RE.match(needle) else 1
        if not sc: continue
        w = _when(e, today)
        d = e.get("district") or {}
        hits.append((-sc, _WHEN_RANK[w], e["key"] not in mine, (e.get("start_date") or "9") if w != "past" else "",
                     EventHit(key=e["key"], name=e.get("name"), short_name=e.get("short_name"), event_type=e.get("event_type"),
                              offseason=e.get("event_type") in (99, 100), start_date=e.get("start_date"), end_date=e.get("end_date"),
                              city=e.get("city"), state_prov=e.get("state_prov"), country=e.get("country"),
                              district=d.get("abbreviation") if isinstance(d, dict) else None, year=e.get("year"),
                              followed=e["key"] in followed, your_team=e["key"] in mine, when=w)))
    hits.sort(key=lambda h: h[:4])
    if not words and not EVENT_RE.match(needle):          # past events last, the most recent first among them
        past = sorted([h for h in hits if h[1] == 4], key=lambda h: h[4].end_date or h[4].start_date or "", reverse=True)
        hits = [h for h in hits if h[1] != 4] + past
    return EventSearchOut(year=year, q=q, team_number=int(team) if team else None, results=[h[4] for h in hits[:limit]],
                          n_matched=len(hits))


@router.get("", response_model=list[EventOut], summary="Followed events with dates, place, progress, setup state (viewer+)")
def list_events(user: User = Depends(require_role("viewer")), db=Depends(DB.get_db)):
    ws = workerstatus.processing_state()
    return [event_out(r, db, ws) for r in db.execute("SELECT * FROM events ORDER BY start_date, key").fetchall()]


def _webcasts(db, ev):
    """The streams TBA lists become video sources at once (best effort: the worker looks again on its next pass)."""
    if readiness.SRC is None: return
    try:
        readiness.SRC.add_webcasts(os.path.join(cfg.DATA, "events", ev), ev, tba_call(tba_key_or_409(db), f"/event/{ev}", ttl=600))
    except (HTTPException, OSError, ValueError):
        pass


@router.post("", response_model=EventOut, status_code=201, summary="Follow an event (admin; checked on TBA)")
def add_event(body: EventIn, request: Request, user: User = Depends(require_role("admin")), db=Depends(DB.get_db)):
    ev = body.key.strip().lower()
    if not EVENT_RE.match(ev):
        raise HTTPException(422, "bad event key (expected e.g. 2026wasam)")
    e = tba_call(tba_key_or_409(db), f"/event/{ev}/simple", ttl=3600,
                 not_found=f"No event {ev} on The Blue Alliance: copy the key from the end of its TBA link "
                           f"(thebluealliance.com/event/2026wasam)")
    now = time.time()
    with DB.tx(db):
        before = _snap(db, ev)
        _upsert(db, ev, e, now, user.id)
        DB.set_setting(db, "events_configured", True)
        workerconf.write(db)
        audit.record(db, request, user, "events.follow", ev, ev, before, _snap(db, ev))
    _webcasts(db, ev)
    return event_out(db.execute("SELECT * FROM events WHERE key=?", (ev,)).fetchone(), db)


@router.delete("/{ev}", status_code=204, summary="Stop following an event (admin; its data is kept)")
def remove_event(request: Request, ev: str = Depends(valid_event), user: User = Depends(require_role("admin")),
                 db=Depends(DB.get_db)):
    with DB.tx(db):
        if not _snap(db, ev):
            raise HTTPException(404, "not followed")
        apply_events_state(db, request, user, ev, None, "events.unfollow")
    return None
