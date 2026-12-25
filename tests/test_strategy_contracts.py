"""What the numbers behind the pages promise: one stop rule, floors for undercounts, honest replay, playoff phase, and the
extra facts on a match plan.  Synthetic data only."""
import copy
import json
import os
import re
import sys
from types import SimpleNamespace

import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)

from live import coverage as COV  # noqa: E402
from live import scouting as SC  # noqa: E402
from live import sitev2  # noqa: E402
from live.strategy import dashboard as D  # noqa: E402
from live.strategy import goals as G  # noqa: E402
from live.strategy import matchday as MD  # noqa: E402
from live.strategy import timeline as TL  # noqa: E402
from live.strategy import rank as RANK  # noqa: E402
from live.strategy.data import PERIODS, load_event, our_team  # noqa: E402


# ------------------------------------------------------------------------------------------------- stops
def site_match(stops, shots=(), intakes=(), seen=50, official=100, dead_s=0.0):
    return {"tracks": [{"idx": 0, "team": "frc1", "team_conf": 0.9}], "t_teleop_start": 23.5,
            "analytics": [{"reliability": {"dead_s": dead_s, "stops": stops}}],
            "shots": [{"match_t": t, "shooter": {"track_idx": 0, "kind": "robot"}} for t in shots],
            "intakes": [{"match_t": t, "track_idx": 0} for t in intakes],
            "reconcile": {a: {"total": {"traced_made": seen / 2, "tba": official / 2}} for a in ("red", "blue")}}


def test_match_names():
    assert [COV.short(k) for k in ("e_qm12", "e_sf3m1", "e_f1m2", None)] == ["Q12", "SF3", "F2", ""]


def test_dead_needs_thirty_seconds_without_shots_or_intakes():
    stop = lambda s: [{"t0": 60.0, "s": s}]
    dead = lambda *a, **k: COV.is_dead(COV.robot_stops(site_match(*a, **k), 0))
    assert dead(stop(40.0)) is True
    assert dead(stop(29.0)) is False
    assert dead(stop(40.0), shots=[90.0]) is False          # replay 90 s = match clock 87 s, inside the stop
    assert dead(stop(40.0), intakes=[70.0]) is False
    assert dead(stop(40.0), shots=[150.0]) is True          # a shot long after it does not excuse the stop
    assert dead(stop(10.0)) is False and COV.robot_stops(site_match(stop(10.0)), 0) == []


def test_dead_is_unknown_when_the_shots_were_not_tracked():
    assert COV.is_dead(COV.robot_stops(site_match([{"t0": 60.0, "s": 40.0}], seen=2), 0)) is None
    assert COV.is_dead(None) is None                         # a file from before the stop list
    m = site_match([], dead_s=None)                          # robot hardly seen: no stop found proves nothing
    COV.apply_stops(m)
    assert m["analytics"][0]["reliability"]["dead"] is None


def test_apply_stops_writes_once():
    m = site_match([{"t0": 60.0, "s": 40.0}])
    assert COV.apply_stops(m) is True
    assert m["analytics"][0]["reliability"]["stops"] == [{"t0": 60.0, "s": 40.0, "shots": 0, "intakes": 0}]
    assert m["analytics"][0]["reliability"]["dead"] is True
    assert COV.apply_stops(m) is False


def test_team_stops_are_facts_per_match():
    s = lambda t0, n, shots=0: {"t0": t0, "s": n, "shots": shots, "intakes": 0}
    rows = [{"m": "Q2", "stops": [s(30, 16), s(80, 19)], "corroborated": True}, {"m": "Q4", "stops": []},
            {"m": "Q5", "stops": None}, {"m": "Q17", "stops": [s(20, 140, 90)], "corroborated": False}]
    stops, of = COV.team_stops(rows)
    assert of == 3 and [(x["m"], x["s"], x["corroborated"]) for x in stops] == [("Q2", 19, True), ("Q17", 140, False)]
    assert COV.stops_text(stops, of) == "Stopped in 2 of 3 tracked matches: Q2 19 s, Q17 140 s while shooting"
    assert COV.stops_text([], 3) is None
    assert COV.score_dropped(80, 100) is True and COV.score_dropped(90, 100) is False and COV.score_dropped(80, None) is None


def test_event_rows_say_how_much_was_seen():
    ev = {"matches": [{"key": "a"}, {"key": "b", "id_low": 0.5, "id_doubt": [{}]}]}
    m = site_match([], seen=8)
    m["tracks"].append({"idx": 1, "team": "frc2", "team_conf": 0.41})
    sitev2.patch_event_matches(ev, {"a": m})
    assert ev["matches"] == [{"key": "a", "id_low": 0.41, "id_doubt": [{"alliance": None, "team": "frc2", "conf": 0.41}], "fuel_seen_share": 0.08},
                             {"key": "b"}]
    assert not COV.shots_tracked(m) and COV.shots_tracked(site_match([], seen=12))
    assert COV.fuel_seen_share({"reconcile": {}}) is None


# ------------------------------------------------------------------------------------------------- undercounts are floors
def test_undercounts_give_a_floor_not_a_blank():
    row = lambda gate, made: {"gate": gate, "made": made}
    f = SC.fuel_floor([row("under", 30), row("under", 40), row("no_tba", 5)])
    assert (f["v"], f["n"], f["tier"], f["lower_bound"]) == (35.0, 2, "grey", True)
    assert SC.fuel_floor([row("under", 30), row("over", 40)]) is None       # an overcount is no lower bound
    assert SC.fuel_floor([row("no_tba", 5)]) is None and SC.fuel_floor([]) is None


# ------------------------------------------------------------------------------------------------- replay and the playoffs
T0 = 1_700_000_000


def bracket_event(played_sets=(), quals=2, asof_sets=13):
    """2 quals, then sets 1-13 and three finals.  Alliance n = frc n0, n1, n2; the better seed always wins."""
    seeds, sets = {i: [f"frc{i}{j}" for j in range(3)] for i in range(1, 9)}, {}
    tba = [{"key": f"e_qm{i}", "comp_level": "qm", "order": (0, i, 1), "time": T0 + i * 600 + 200, "sched_time": T0 + i * 600,
            "post_time": T0 + i * 600 + 400, "played": True, "teams": {"red": seeds[1], "blue": seeds[2]},
            "red": {"score": 1}, "blue": {"score": 0}, "red_win": 1.0, "winner": "red"} for i in range(1, quals + 1)]
    pick = lambda x: seeds[int(x[1:])] if x[0] == "A" else sets[int(x[1:])][0 if x[0] == "W" else 1]
    for s, a, b in G.BRACKET + [(14, "W11", "W13")]:
        r, bl = pick(a), pick(b)
        red = int(r[0][3:]) < int(bl[0][3:])
        sets[s] = (r, bl) if red else (bl, r)
        for g in (1, 2, 3) if s == 14 else (1,):
            t = T0 + 20000 + s * 1000 + g * 100
            done = s in played_sets and g < 3                # the better seed wins 2-0: TBA still lists a third final
            m = {"key": f"e_f1m{g}" if s == 14 else f"e_sf{s}m1", "comp_level": "f" if s == 14 else "sf",
                 "order": (2, 1, g) if s == 14 else (1, s, 1), "time": t + 300, "sched_time": t, "predicted_time": t + 50,
                 "post_time": t + 500 if done else None, "played": done, "teams": {"red": r, "blue": bl}}
            if done:
                m.update(red={"score": 9}, blue={"score": 1}, red_win=float(red), winner="red" if red else "blue")
            tba.append(m)
    return {"tba": tba, "by_key": {}, "info": {"end_date": "2023-11-16"}, "video": {"alliance": [], "robot": []}}


def test_replay_knows_nothing_from_later(monkeypatch):
    monkeypatch.setattr(D, "posted", lambda m: m["post_time"] or 1e12)
    E = bracket_event(range(1, 15))
    before = copy.deepcopy(E)
    V = D.asof_view(E, T0 + 700)                             # between qual 1's schedule and its result
    assert [m["key"] for m in V["tba"]] == ["e_qm1", "e_qm2"]
    for m in V["tba"]:
        assert not m["played"] and m["time"] == m["sched_time"]
    late = D.asof_view(E, T0 + 1100)["by_key"]["e_qm2"]      # qual 1 is in and started 200 s late
    assert (late["time"], late["predicted_time"]) == (T0 + 1200, T0 + 1400)
    assert D.asof_view(E, T0 + 1500)["by_key"]["e_qm2"]["predicted_time"] == T0 + 1500       # overdue: not before now
    for m in V["tba"]:
        assert not {"red", "blue", "winner", "red_win", "post_time"} & set(m)
    keys = lambda t: [m["key"][2:] for m in D.asof_view(E, t)["tba"] if m["comp_level"] != "qm"]
    assert keys(T0 + 3000) == []                             # quals over, nobody has picked yet
    assert keys(T0 + 20000 + 1000) == ["sf1m1", "sf2m1", "sf3m1", "sf4m1"]
    assert "sf5m1" not in keys(T0 + 20000 + 2100 + 400) and "sf5m1" in keys(T0 + 20000 + 2100 + 500)
    assert "f1m3" not in keys(T0 + 10 ** 6)                  # two wins: there was no third final
    assert "e_f1m3" not in D.asof_view(E, None)["by_key"] and "e_f1m3" in {m["key"] for m in E["tba"]}
    assert E == before


def test_a_scouting_snapshot_counts_what_the_dashboard_of_that_moment_does(tmp_path, monkeypatch):
    """a match used to count from its start: the Teams page of a replay knew the climbs of the match still being played"""
    def match(n, start, post):
        side = lambda c: {"team_keys": [f"frc{i}" for i in c], "score": 10}
        bd = {f"endGameTowerRobot{i}": "Level1" for i in (1, 2, 3)}
        return {"key": f"2026x_qm{n}", "comp_level": "qm", "match_number": n, "time": start, "actual_time": start, "post_result_time": post,
                "alliances": {"red": side((1, 2, 3)), "blue": side((4, 5, 6))}, "score_breakdown": {"red": bd, "blue": bd}}
    api = tmp_path / "site" / "api" / "2026x"
    api.mkdir(parents=True)
    (tmp_path / "tba").mkdir()
    (tmp_path / "tba" / "event__2026x__matches.json").write_text(json.dumps([match(1, T0, T0 + 240), match(2, T0 + 900, None)]))
    (api / "event.json").write_text(json.dumps({"teams": [{"key": "frc1", "number": 1}]}))
    seen = []
    videos = [SimpleNamespace(key=f"2026x_qm{n}") for n in (1, 2)]
    monkeypatch.setattr(SC, "load_matches", lambda *a: videos)
    monkeypatch.setattr(SC, "spec_sheets", lambda ms, *a: seen.append([m.key[6:] for m in ms]) or {})
    monkeypatch.setattr(SC, "defense_tables", lambda *a: ([], {}, {}, [], [], []))
    truth = SC.build_truth
    monkeypatch.setattr(SC, "build_truth", lambda api, ev, ms, *a, **k: truth(api, ev, [], *a, **k))     # the TBA half is real
    def at(t):
        SC.build_asof(str(api), "2026x", t, log=print)
        S = json.loads((api / "scout" / f"{t}.json").read_text())
        return seen.pop(), {r["team"]: r for r in S["teams"]}["frc1"]["climb"]
    assert at(T0 + 100) == ([], None)                        # Q1 is being played
    assert at(T0 + 240)[1]["n"] == 1 and at(T0 + 240)[0] == []      # its result is up, its video isn't there yet
    assert at(T0 + 240 + D.VIDEO_LAG)[0] == ["qm1"]
    assert at(T0 + 900 + D.POST_LAG - 1)[1]["n"] == 1 and at(T0 + 900 + D.POST_LAG)[1]["n"] == 2      # no time of posting: 5 min


def test_playoff_phases(monkeypatch):
    monkeypatch.setattr(D, "posted", lambda m: m["post_time"] or 1e12)
    E = bracket_event(range(1, 15))
    at = lambda t, team: D.playoff_state(E, D.asof_view(E, t), team, t)
    after = lambda s: T0 + 20000 + s * 1000 + 100 + 500      # set s just posted
    assert at(T0 + 700, "frc10") == ("quals", None)
    assert at(T0 + 3000, "frc10") == ("selection", None)
    assert at(T0 + 21000, "frc10") == ("playoffs", None)     # its first match has its own plan
    assert at(T0 + 21000, "frc99")[0] == "out"               # not picked
    phase, nxt = at(after(1), "frc10")                       # alliance 1 won set 1: set 7 waits for set 2
    assert phase == "playoffs" and nxt["set"] == 7 and nxt["feeders"] == ["winner of playoff 2"]
    assert [c["alliance"] for c in nxt["candidates"]] == [4, 5] and nxt["time"] == T0 + 27100
    phase, nxt = at(after(1), "frc80")                       # the loser drops to set 5
    assert (phase, nxt["set"], nxt["feeders"]) == ("playoffs", 5, ["loser of playoff 2"])
    assert at(after(5), "frc80") == ("out", None)            # second loss
    assert at(T0 + 40000, "frc10")[0] == "done"


# ------------------------------------------------------------------------------------------------- the match plan
def test_strength_of_the_defense_call():
    f = MD.defend_strength
    assert f(12, "assumption", 200, False) == "order"
    assert f(12, "assumption", 200, False, seen=False) == "option"          # a rule of thumb is no order
    assert f(6, "assumption", 200, False) == "option" and f(6, "measured", 200, False) == "order"
    assert f(4, "measured", 200, False) == "skip" and f(30, "measured", 200, True) == "skip"


def raw(ours, theirs):
    n = len(ours)
    z, half = np.zeros(n), np.arange(n) % 2 == 0
    side = lambda x, w: {"score": np.asarray(x, float), "fuel": np.asarray(x, float), "ta": z, "te": z, "fl": z, "aw": w,
                         "fuel_by_p": {p: np.asarray(x, float) / len(PERIODS) for p in PERIODS}}
    return {"alliances": {"red": side(ours, half), "blue": side(theirs, ~half)}, "red_wins_auto": half}


def test_defended_odds_never_beat_the_headline():
    r = raw(np.linspace(100, 300, 400), np.full(400, 200.0))["alliances"]
    d = MD.if_defended(r, "red", 0.5, "frc7", "frc1", 40, "assumption")
    assert d["win_prob"] < 0.5 and abs(d["win_prob"] + d["drop"] - 0.5) < 0.002
    assert "drops to about 30%" in MD.defended_text(d, 0.5, "frc1") and "slows us" in MD.defended_text(d, 0.5, "frc1")
    d = MD.if_defended(r, "red", 0.02, "frc7", "frc2", 1, "assumption")     # U12: "3% -> 4% if defended"
    assert d["win_prob"] <= 0.02 and "barely changes" in MD.defended_text(d, 0.02, "frc1")


def test_periods_and_fouls_add_up_to_the_score():
    x = np.linspace(100, 300, 400)
    R = raw(x, np.full(400, 150.0))
    b = G.period_breakdown({"raw": R, "p_red_win": 0.7}, "red")
    assert len(b["periods"]) == len(PERIODS)
    assert abs(sum(p["ours"] for p in b["periods"]) - x.mean()) < 1
    assert abs(sum(p["theirs"] for p in b["periods"]) - 150) < 1


def test_start_side_is_from_our_seat():
    recs = [{"start": (13.0, 1.5), "station": 1} for _ in range(3)] + [{"start": (13.0, 7.0), "station": 2}]
    ours, theirs = MD.start_side(recs, 1, True), MD.start_side(recs, 1, False)
    assert ours == {"text": "our left", "n": 3, "of": 4, "left": 3, "centre": 0, "right": 1,
                    "station": {"no": 1, "of": 3, "left": 3, "centre": 0, "right": 0}}
    assert (theirs["text"], theirs["left"], theirs["right"], theirs["station"]["right"]) == ("our right", 1, 3, 3)      # they face us
    assert MD.start_side([], 1, True) == {"text": "no starts seen yet", "n": 0, "of": 0, "left": 0, "centre": 0, "right": 0, "station": None}


def test_a_start_in_the_middle_is_neither_left_nor_right():
    at = lambda *ys: [{"start": (13.0, y), "station": i % 3 + 1} for i, y in enumerate(ys)]
    assert MD.start_side(at(4.05, 4.04, 4.15, 4.02), 1, True)["text"] == "centre"                     # 1 cm beyond the centre line made it "right"
    m = MD.start_side(at(1, 7, 4, 1, 7, 4), 3, True)                                               # one of each from every station: no side
    assert (m["text"], m["n"], m["of"], m["left"], m["centre"], m["right"]) == ("no usual spot", 2, 6, 2, 2, 2)
    assert MD.start_side(at(1, 1, 7) + [{"start": (9.0, 7.5), "station": 1}, {"start": None, "station": 2}], 1, True)["of"] == 3     # already driving / not seen


def test_starts_count_like_the_team_page():
    """the limits are the team page's own (web/quant.js); a robot the video found only later is no start, wherever the file puts it"""
    js = re.search(r"startSpot = .*", open(os.path.join(ROOT, "web", "quant.js")).read())
    if js:
        assert [float(x) / 100 for x in re.findall(r"[<>] (\d+)", js[0])[:3]] == [COV.START_X, *COV.START_Y]
    t = lambda al, x, y, seen: {"alliance": al, "xy": [[x, y]] * 100, "obs": [0] * seen + [1] * (100 - seen), "conf": [.9] * 100}
    m = {"hz": 10, "t_start": 14.2, "tracks": [t("red", 1300, 100, 0), t("blue", 354, 100, 20), t("red", 1300, 405, 0), t("red", 1300, 100, 40), t("red", 1100, 100, 0)]}
    assert [COV.start_spot(COV.start_xy(m, k)) for k in range(5)] == ["left", "right", "centre", None, None]


def test_hub_off_job_needs_matches_the_video_saw():
    r = {"shots_tracked": True, "hub_state": {"inactive": {"secs": 50.0, "pass": 10}},
         "zones_by_hub_state": {"inactive": {"own": .2, "neutral": .7, "opp": .1}}}
    blind = dict(r, shots_tracked=False)
    assert MD.hub_off_job([r, r, blind], (0, 3), True) == {"text": "unclear, seen in 2 matches", "n": 2, "unclear": True}
    j = MD.hub_off_job([r, r, r, blind], (0, 4), True)
    assert j["n"] == 3 and not j["unclear"] and j["text"].startswith("passes FUEL")
    assert MD.hub_off_job([], (0, 0), True) == {"text": "not seen yet", "n": 0, "unclear": True}


def test_untracked_matches_do_not_count_as_no_cycles():
    b = lambda n: {p: n for p in PERIODS}
    act = {p: True for p in PERIODS}
    hist = [{"bursts": b(2), "active": act, "shots_ok": True}, {"bursts": b(0), "active": act, "shots_ok": False}]
    assert TL.cycles_per_shift(hist) == TL.cycles_per_shift(hist[:1])
    assert TL.cycles_per_shift(hist[1:]) == {}


def test_last_match_in_plain_words():
    side = lambda score, auto, won, fouls: {"score": score, "won_auto": won, "fouls": fouls, "auto_tower": [], "end_tower": [],
                                            "fuel": dict({p: 20 for p in PERIODS}, auto=auto)}
    m = {"key": "e_qm9", "time": 5, "teams": {"red": ["frc1", "frc2", "frc3"], "blue": ["frc4", "frc5", "frc6"]},
         "red": side(90, 32, False, 30), "blue": side(260, 101, True, 0)}
    S = {"raw": raw(np.linspace(150, 250, 200), np.linspace(200, 300, 200))}
    rob = lambda t, a, s, shots: {"team": t, "alliance": a, "match": "e_qm9", "verified": True,
                                  "an": {"reliability": {"stops": [{"t0": 50, "s": s, "shots": shots, "intakes": 0}]}}}
    out = MD.last_match(m, S, "frc1", {"video": {"robot": []}}, "Q9")
    assert out["won"] is False and (out["ours"], out["theirs"]) == (90, 260)
    assert out["lines"][0] == "We scored 90, a lot less than expected (200). They scored 260 (expected 250)."
    assert out["lines"][1] == "We lost auto 32 to 101, so our hub was on in shifts 1 and 3."
    assert out["lines"][-1] == "Their fouls gave us 30 points."
    # their short stop is noise, a parked shooter is no stop, ours counts
    V = {"video": {"robot": [rob("frc4", "blue", 16, 0), rob("frc3", "red", 60, 20), rob("frc2", "red", 24, 0)]}}
    assert MD.last_match(m, S, "frc1", V, "Q9")["lines"][-1] == "Our partner 2 stood still for 24 s."


# ------------------------------------------------------------------------------------------ credited shots
def shot(outcome, period="shift1", idx=0, team="frc1", target="red_hub", **kw):
    return {"shooter": {"kind": "robot", "track_idx": idx}, "team": team, "outcome": outcome, "period": period, "target": target, **kw}


def credit_match():
    """robot 1's track has seven shots; two of them were taken while it could have been another robot"""
    shots = [shot("made", "auto"), shot("made", hub_active=False), shot("missed"), shot("missed", target="blue_hub"), shot("pass"),
             shot("made", unattributed=True), shot("made", team=None), shot("made", idx=1, team="frc2"), shot(None)]
    return {"tracks": [{"idx": 0, "team": "frc1", "alliance": "red"}, {"idx": 1, "team": "frc2", "alliance": "red"}], "shots": shots,
            "analytics": [{"scoring": {"made": 4, "attempts": 6}, "reliability": {}}, None]}


def test_credited_shots_stand_next_to_all_shots():
    m = credit_match()
    assert COV.apply_credited(m) is True and COV.apply_credited(m) is False
    sc = m["analytics"][0]["scoring"]
    assert (sc["made"], sc["attempts"]) == (4, 6)                                   # every shot of the track: as it was
    assert sc["credited"] == {"made": 2, "missed": 1, "attempts": 3, "passes": 2, "accuracy": .667, "points": 1,
                              "by_period": {"auto": {"a": 1, "m": 1}, "shift1": {"a": 2, "m": 1}}}
    assert m["analytics"][1] is None
    m = dict(credit_match(), shots=None)                                            # shots not tracked: no claim, not a zero
    assert COV.credited(m, 0) is None and COV.apply_credited(m) is False and "credited" not in m["analytics"][0]["scoring"]


def test_credited_shots_reach_team_files_and_the_event_table():
    m = credit_match(); COV.apply_credited(m)
    row = {"match": "e_qm1", "verified": True, "analytics": {"scoring": {"made": 4, "attempts": 6}, "reliability": {}}}
    tf = {"key": "frc1", "matches": [row]}
    sitev2.patch_matches(tf, {"e_qm1": m})
    assert row["analytics"]["scoring"] == {"made": 4, "attempts": 6, "credited": m["analytics"][0]["scoring"]["credited"]}
    two = [row["analytics"], {"scoring": {"credited": {"made": 1, "attempts": 1, "by_period": {"auto": {"a": 1, "m": 1}}}}}, None]
    tot = sitev2.credited_totals(two)
    assert tot == {"n": 2, "made": 1.5, "attempts": 2.0, "made_total": 3, "attempts_total": 4, "accuracy_pooled": .75,
                   "by_period": {"auto": {"a": 1.0, "m": 1.0}, "shift1": {"a": 1.0, "m": .5}}}
    q = sitev2.event_q({"analytics": {"n": 2, "scoring": {"credited": tot}}})
    assert q["credited"] == {"made": 1.5, "att": 2.0, "acc": .75, "automade": 1.0}
    assert sitev2.credited_totals([{"scoring": {"made": 4}}]) is None and sitev2.event_q({"analytics": {}})["credited"] is None


# ------------------------------------------------------------------------------------------ how to defend it
def test_advice_says_it_in_plain_words_with_its_evidence():
    p = lambda n=0, succ=0, sig=0, ratio=None: {"n": n, "tested": n, "succ": succ, "sig": sig, "ratio": ratio}
    B = SimpleNamespace(pts_rate=.5, act_s=408.0)
    sp = {"lanes": {"own": {"n": 47, "counts": {"trench_L": 17, "bump_R": 12}}}, "first_shot": {"moving": .24, "n": 26}}
    on = {"active": p(4), "inactive": p()}
    by = lambda **kw: dict({m: p() for m in SC.METHODS}, **{k.replace("_", "-"): v for k, v in kw.items()})
    a = SC._advice("frc4911", [1] * 4, by(contact=p(4, 1, 1, .43), shadow=p(3, 0, 0, .96)), {"hub left": p(1, 0, 0, .44)}, on, B, sp)
    assert a == ["Undefended, 4911 scores 30 points a minute while its hub is on (408 s on video).",
                 "Returns to its zone most often through the trench on the driver's left (17 of 47 times): a place to meet it.",
                 "Starts most volleys from a stop (24% of 26 were on the move).",
                 "Contact (pushing) cut its scoring to 43% of usual (4 times, 1 of them clearly; more than chance).",
                 "Shadow (following it closely) did not slow it (96% of its usual scoring, 3 times).",
                 "Most effective spot: hub, on the driver's left (44% of its usual scoring, once)."]
    say = lambda **kw: SC._advice("frc1", [1], by(**kw), {}, on, B, {})[1]
    assert say(pin=p(1, 1, 0, .2)) == "Pin (holding it in place) cut its scoring to 20% of usual (once; a hint, no proof)."
    assert say(zone_denial=p(2, 0, 0, .6)).endswith("to 60% of usual (2 times; could be chance).")
    assert SC._advice("frc1", [], by(), {}, on, B, {})[-1].startswith("Never defended in the tracked matches")


def test_the_model_counts_only_credited_shots():
    from live.strategy import model as MO
    r = {"an": {"scoring": {"accuracy": .9, "credited": {"accuracy": .5}}, "auto": {"made": 30}}, "by_period": {"auto": {"att": 12, "made": 8, "pass": 0}}}
    assert (MO.DESC["accuracy"](r), MO.DESC["auto_made"](r)) == (.5, 8)
    assert MO.DESC["accuracy"]({"an": {"scoring": {"accuracy": .9}}}) == .9            # a site file from before the field
    assert MO.DESC["accuracy"]({"an": {"scoring": {"accuracy": .9, "credited": {"accuracy": None}}}}) is None      # fewer than 3 credited
    assert MO.DESC["auto_made"]({"by_period": {"auto": {"att": 0, "made": 0, "pass": 0}}}) is None and MO.DESC["auto_made"]({}) is None


def test_one_number_for_how_much_a_defended_robot_keeps():
    """the team page reads targets[].received, the defense page teams[].retention: the same share, the same interval"""
    ep = lambda t, d, obs, exp: {"target": t, "defender": d, "method": "shadow", "zone": "hub", "side": "left", "active": True, "m": "Q1",
                                 "dur": 5.0, "verdict": "", "effect": {"metric": "points", "pts_obs": obs, "pts_exp": exp, "pts_ci": [0, 2 * exp]}}
    eps = [ep("frc1", d, 5, 8.0) for d in ("frc7", "frc9", "frc8", "frc7")]
    wins = [(8, 10.0)] * 30                                                          # undefended, the same measure reads 80%
    assert round(SC._control(wins), 6) == 0.8 and SC._control(wins[:5]) is None and SC._control(None) is None
    B = SimpleNamespace(pts_rate=1.0, att_rate=1.0, free_s=100, act_s=100)
    T, D = SC.summaries(eps, {"frc1": B}, {}, SC._control(wins))
    rows, _ = SC.team_retention(eps, wins)
    keeps = next(r for r in rows if r["team"] == "frc1")["retention"]["est"]
    assert T["frc1"]["received"]["ratio"] == T["frc1"]["by_method"]["shadow"]["ratio"] == keeps == 0.78
    assert [x["team"] for x in T["frc1"]["defenders"]] == ["frc7", "frc8", "frc9"]    # equal ones in a fixed order


# ------------------------------------------------------------------------------------------------- team keys
def test_a_second_robot_with_a_letter_is_a_team_like_any_other(tmp_path):
    """off-season events have teams like 9990B: one of them used to stop the whole dashboard and rankings build"""
    assert [COV.team_number(t) for t in ("frc4911", "frc9990B", "4911")] == [4911, "9990B", 4911]
    assert sorted(["frc9991", "frc9990B", "frc254", "frc9990"], key=COV.team_order) == ["frc254", "frc9990", "frc9990B", "frc9991"]
    al = lambda *t: {"team_keys": list(t), "score": -1}
    (tmp_path / "tba").mkdir()
    (tmp_path / "tba" / "event__2026x__matches.json").write_text(json.dumps([
        {"key": "2026x_qm1", "comp_level": "qm", "time": 1, "alliances": {"red": al("frc9990B", "frc254", "frc1"), "blue": al("frc9990", "frc2", "frc3")}}]))
    E = load_event(str(tmp_path), "2026x")
    assert E["teams"] == ["frc1", "frc2", "frc3", "frc254", "frc9990", "frc9990B"]
    row = {"n": 1, "rp": 3, "pts": 10, "auto": 1, "tower": 0}
    assert RANK.current_ranks({t: row for t in E["teams"]}, E["teams"])["frc9990B"] == 6     # all level: by number
    rk, _ = G.build_event_json(str(tmp_path), "2026x", team="frc254", offline=True, with_matches=False)
    assert [(r["number"], r["rank"]) for r in rk["teams"]] == [(1, None), (2, None), (3, None), (254, None), (9990, None), ("9990B", None)]


def test_the_numbers_are_for_the_team_set_in_the_app(tmp_path, monkeypatch):
    monkeypatch.delenv("DASH_TEAM", raising=False)
    assert our_team(str(tmp_path)) == "frc4911"
    monkeypatch.setenv("DASH_TEAM", "frc254")
    assert our_team(str(tmp_path)) == "frc254"
    (tmp_path / "config").mkdir()
    (tmp_path / "config" / "worker.json").write_text('{"team_number": 1678}')
    assert our_team(str(tmp_path)) == "frc1678"
