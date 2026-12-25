"""web/schedule.js and web/player.js: the Schedule and the match page say only what was known at the chosen moment, credit a robot
only with its own shots, give the real reason when a match isn't tracked, and a match without tracking is never a dead end.
Runs the app's files in node with a stand-in page (tests/fixtures/web_shell.cjs)."""
import json, shutil, subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
NODE = shutil.which("node")
pytestmark = pytest.mark.skipif(not NODE, reason="needs node")
EV, T0 = "2026xx", 1_792_944_000
US, RED, BLUE = "frc4911", ["frc4911", "frc2", "frc3"], ["frc4", "frc5", "frc6"]


def js(expr, **data):
    body = f"(() => {{ const I = {json.dumps(data)}; const P = CS.scheduleParts; {expr} }})()"
    r = subprocess.run([NODE, str(ROOT / "tests/fixtures/web_shell.cjs"), str(ROOT / "web"), body], input=json.dumps({"files": ["app.js", "quant.js", "brief.js", "schedule.js"]}), capture_output=True, text=True, timeout=60)
    assert r.returncode == 0, r.stderr
    return json.loads(r.stdout)


def m(n, dt, result=None, us="red", level="qm", **kw):
    key = f"{EV}_{'qm' if level == 'qm' else level}{n}{'' if level == 'qm' else 'm1'}"
    return {"key": key, "short": f"{'Q' if level == 'qm' else 'SF'}{n}", "label": f"Match {n}", "comp_level": level, "time": T0 + dt, "played": bool(result), "result": result,
            "red": RED if us else ["frc7", "frc8", "frc9"], "blue": BLUE, "us": us, **kw}


def ev_row(x, state="done", red=None, blue=None, **kw):
    return {"key": x["key"], "state": state, "red": {"teams": x["red"], "score": red}, "blue": {"teams": x["blue"], "score": blue}, "winner": None, **kw}


WON = {"red": 120, "blue": 80, "winner": "red", "rp": {"red": 3, "blue": 0}}


def test_replay_hides_what_came_later():
    a, b, sf = m(1, -7200, WON), m(2, 1200, {**WON, "winner": "blue", "red": 10, "blue": 99}, pred={"p_red": .9}), m(1, 9000, WON, level="sf")
    dash = {"schedule": [{"key": b["key"], "time": b["time"], "played": False, "win_prob": .4}], "plans": []}
    ev = {"matches": [ev_row(a, red=120, blue=80), ev_row(b, red=10, blue=99)]}
    out = js("return P.matchesAt(I.sc, I.ev, I.d, I.t).map(x => [x.short, x.res && x.res.red, x.p, x.tracked, x.pred]);", sc={"matches": [a, b, sf]}, ev=ev, d=dash, t=T0)
    assert out == [["Q1", 120, None, True, None], ["Q2", None, .4, False, None]]        # no later score, no playoff pairing, the win chance of then


def test_a_result_shows_whichever_file_has_it_first():
    a, b = m(1, -900), m(2, -300, us=None)
    ev = {"matches": [ev_row(a, red=0, blue=9), ev_row(b, "waiting_live", 5, 7, score_source="livestream")]}
    out = js("return P.matchesAt(I.sc, I.ev, null, null).map(x => [x.res.red, x.res.blue, x.res.winner, x.res.stream]);", sc={"matches": [a, b]}, ev=ev)
    assert out == [[0, 9, "blue", False], [5, 7, "blue", True]]                 # the one read off the livestream says it isn't official
    assert "not official yet" in js("const l = P.matchesAt(I.sc, I.ev, null, null); return P.rowHtml(l[1], {ev: 'x', us: 'frc4911', focus: 'frc4911', ref: 0});", sc={"matches": [a, b]}, ev=ev)
    # an old copy whose video list has no scores yet: nothing is made up
    assert js("return P.matchesAt(I.sc, I.ev, null, null).map(x => x.res);", sc={"matches": [a]}, ev={"matches": [ev_row(a, "scheduled")]}) == [None]
    assert js("return P.matchesAt(I.sc, null, null, null).map(x => [x.res, x.tracked]);", sc={"matches": [a]}) == [[None, False]]


def test_a_match_only_the_event_file_has_is_on_the_schedule():
    """a playoff match is in event.json before schedule.json is made again"""
    q, sf = m(1, 0, WON), m(1, 9000, None, us="red", level="sf")
    e = {**ev_row(sf, "pending", 200, 100), "short": "SF1", "label": "Playoff Match 1", "level": "sf", "time": sf["time"]}
    r = js("return P.matchesAt({matches: I.ms, team: 'frc4911'}, {matches: I.ev}, null, I.asof);", ms=[q], ev=[ev_row(q, "done", 120, 80), e], asof=None)
    assert [(x["short"], x["label"], x["us"]) for x in r] == [("Q1", "Match 1", "red"), ("SF1", "Playoff 1", "red")] and (r[1]["res"]["red"], r[1]["res"]["blue"]) == (200, 100)
    assert len(js("return P.matchesAt({matches: I.ms, team: 'frc4911'}, {matches: I.ev}, null, I.asof);", ms=[q], ev=[e], asof=T0 + 600)) == 1                 # a replay doesn't give the bracket away


def test_search_by_match_number_and_team():
    l = [m(1, 0), m(12, 10, us=None), m(4, 20)]
    find = lambda q: js("const l = P.matchesAt(I.sc, null, null, null), f = P.search(l, I.q, I.ev); return f && [f.list.map(x => x.short), f.team];", sc={"matches": l}, q=q, ev={"teams": [{"key": "frc7", "nickname": "Bears"}]})
    assert find("  ") is None
    assert find("q12") == [["Q12"], None] and find("Qual 4") == [["Q4"], None] and find("q1") == [["Q1"], None]
    assert find("4911") == [["Q1", "Q4"], US] and find("bears") == [["Q12"], "frc7"] and find("zebra") == [[], None]


def track(alliance, team, conf=.95, **kw):
    return {"idx": 0, "alliance": alliance, "team": team, "team_conf": conf, **kw}


def test_a_robot_gets_only_its_own_shots():
    shot = lambda i, outcome, unattributed=False: {"shooter": {"track_idx": i, "alliance": "red"}, "outcome": outcome, "period": "auto", **({"unattributed": True} if unattributed else {})}
    d = {"t_start": 10, "t_teleop_start": 23.5, "tracks": [track("red", "frc2"), track("red", "frc3")], "shots": [shot(0, "made"), shot(0, "missed"), shot(0, "pass")] + [shot(0, "made", True)] * 60,
         "analytics": [{"scoring": {"made": 61, "attempts": 62}, "reliability": {"dead": True, "stops": [{"t0": 30, "s": 25.2, "shots": 0}, {"t0": 5, "s": 4, "shots": 0}]}}, {}]}
    a, b = js("return CS.matchRobots(I.d);", d=d)
    assert (a["made"], a["shots"], a["passes"], a["auto"]) == (1, 2, 1, {"made": 1, "shots": 2})
    assert [(s["s"], s["at"], round(s["t"], 1)) for s in a["stops"]] == [(25.2, "shift 1", 43.0)]        # a fact with a moment in the video, not "dead"; short waits don't count
    assert (b["made"], b["acc"], b["stops"]) == (0, None, [])


def test_how_far_to_trust_the_counts():
    t = lambda **r: js("return CS.matchTrust(I.r);", r=r)
    assert t(fuel_seen_share=.02)["none"] and t(fuel_seen_share=.3)["few"] and t(fuel_seen_share=1.43)["over"]
    ok = t(fuel_seen_share=.9, id_low=.97)
    assert not (ok["none"] or ok["few"] or ok["over"]) and ok["id"] is None and t(id_low=.66)["id"] == .66
    assert t()["seen"] is None                                                    # older files don't have the numbers
    say = js("return CS.matchSeenText(CS.matchTrust({fuel_seen_share: .24}), I.d);", d={"feed_ok": .77, "reconcile": {"red": {"total": {"traced_made": 40, "tba": 245}}, "blue": {"total": {"traced_made": 125, "tba": 444}}}})
    assert say == "The video saw 165 of 689 FUEL (the field camera was on screen for 77% of the match), so these counts are too low."


@pytest.mark.parametrize("pr, offline, row, says", [
    ({"paused": True}, False, {"state": "waiting"}, "paused"),
    ({"paused": False, "worker_down": {"never": True}}, False, {"state": "waiting"}, "tracker isn't running"),
    ({"paused": False, "worker_down": None}, False, {"state": "waiting"}, "waits its turn"),
    ({"paused": False, "worker_down": None}, False, {"state": "waiting", "tracking_now": True}, "tracked right now"),
    ({"paused": False, "worker_down": None}, False, {"state": "waiting", "wait": "setup"}, "camera set-up"),
    ({"paused": True}, False, {"state": "failed", "wait": "failed"}, "failed"),
    ({"paused": True}, True, {"state": "waiting"}, "when this copy was saved"),
    # the queue's own word comes before anything read off the video: it has a clip, it just isn't its turn
    ({"paused": False, "worker_down": None}, False, {"state": "pending", "wait": "queued", "live": {"tracking": "uploads", "clip": "media/x.mp4"}}, "waits its turn"),
    ({"paused": False, "worker_down": None}, False, {"state": "no_video", "wait": "queued"}, "waits its turn"),
    ({"paused": False, "worker_down": None}, False, {"state": "pending", "wait": "video", "live": {"tracking": "uploads", "clip": "media/x.mp4"}}, "doesn't show the whole field"),
    ({"paused": False, "worker_down": None}, False, {"state": "pending", "wait": "retry"}, "tried again"),
])
def test_the_reason_a_match_is_not_tracked(pr, offline, row, says):
    key = f"{EV}_qm7"
    r = js("CS.processing = I.pr; CS.can = () => false; CS.sync = {isOffline: () => I.off}; return CS.whyUntracked(I.row, {queue: {tracking: I.now}});", pr=pr, off=offline, row={"key": key, **row}, now=[key] if row.get("tracking_now") else [])
    assert says in r["text"] and "Not tracked" not in r["text"]


def test_a_schedule_row_says_in_two_words_why_it_has_no_numbers():
    l = [m(1, -900, WON), m(2, -600, WON), m(3, -120)]
    row = "CS.processing = {paused: false, worker_down: null}; CS.can = () => false; const l = P.matchesAt(I.sc, I.ev, null, null); return l.map(x => P.rowHtml(x, {ev: 'x', evj: I.ev, us: 'frc4911', focus: 'frc4911', ref: I.t, asof: I.asof, next: l[2].key}).replace(/<[^>]*>/g, ' '));"
    ev = {"matches": [ev_row(l[0], red=120, blue=80), ev_row(l[1], "pending", 120, 80, wait="queued"), ev_row(l[2], "scheduled")], "queue": {"tracking": []}}
    a, b, c = js(row, sc={"matches": l}, ev=ev, t=T0, asof=None)
    assert "waits its turn" not in a and "waits its turn" in b and "on the field about now" in c and "Next" not in c
    assert "waits its turn" not in js(row, sc={"matches": l}, ev=ev, t=T0, asof=T0)[1]                     # a replay is about then, not about the queue of now
    assert js("return CS.whyUntracked(I.row, {queue: {tracking: 3}}).mark;", row={"key": l[1]["key"], "state": "pending", "wait": "queued"})      # older files: a count


@pytest.mark.parametrize("dt,says,not_", [(-600, "Next, in 10 min", "no result"), (120, "on the field about now", "running"), (900, "was due then, no result yet", "running"), (4 * 3600, "was due then, no result yet", "running")])
def test_a_start_time_that_has_passed_is_no_delay(dt, says, not_):
    x = m(3, 0); start = T0 + 900                                                         # planned at T0, estimated 15 min later
    row = "return P.matchesAt(I.sc, I.ev, null, null).map(x => P.rowHtml(x, {ev: 'x', evj: I.ev, us: 'frc4911', focus: 'frc4911', ref: I.t, asof: null, next: x.key}).replace(/<[^>]*>/g, ' '))[0];"
    said = js("CS.can = () => false; " + row, sc={"matches": [x]}, ev={"matches": [ev_row(x, "scheduled", pred=start)], "queue": {"tracking": []}}, t=start + dt)
    assert says in said and not_ not in said and ("running 15 min late" in said) == (dt < 0)


def test_tracking_now_only_when_it_is_true():
    l, line = [m(1, -900, WON), m(2, -300, WON)], "CS.processing = I.pr; CS.sync = {isOffline: () => !!I.off}; return P.statusLine(P.matchesAt(I.sc, I.ev, null, null), I.ev, I.asof);"
    ev = {"matches": [ev_row(l[0], red=120, blue=80), ev_row(l[1], "processing", 120, 80)], "queue": {"tracking": [l[1]["key"]]}}
    run = lambda **k: js(line, sc={"matches": l}, ev=ev, **k)
    assert "Tracking Q2 now" in run(pr={"paused": False, "worker_down": None})
    assert "paused" in (p := run(pr={"paused": True})) and "Tracking Q2 now" not in p
    assert "isn't running" in (w := run(pr={"paused": False, "worker_down": {"never": True}})) and "Tracking Q2 now" not in w
    assert "1 of 2" in (o := run(pr=None, off=True)) and "now" not in o and run(pr=None, asof=T0) == ""


def test_the_viewer_hands_over_a_match_without_tracking():
    src = (ROOT / "web/player.js").read_text()
    assert "Not tracked" not in src and "untrackedMatchPage" not in src and "liveMatchPage" not in src
    assert "CS.fixButton(" in src and "CS.fixButton(" in (ROOT / "web/schedule.js").read_text()             # one "Wrong team?" button on both pages
    assert "#/${ev}/match/${key}" in src and '"dead"' not in src and "CS.matchRobots(d)" in src
