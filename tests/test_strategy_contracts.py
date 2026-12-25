"""What the numbers behind the pages promise: one stop rule, floors for undercounts, honest replay, playoff phase, and the
extra facts on a match plan.  Synthetic data only."""
import copy
import os
import sys

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from live import coverage as COV  # noqa: E402
from live import scouting as SC  # noqa: E402
from live import sitev2  # noqa: E402
from live.strategy import dashboard as D  # noqa: E402
from live.strategy import goals as G  # noqa: E402
from live.strategy import matchday as MD  # noqa: E402
from live.strategy import timeline as TL  # noqa: E402
from live.strategy.data import PERIODS  # noqa: E402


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
    ev = {"matches": [{"key": "a"}, {"key": "b", "id_low": 0.5}]}
    m = site_match([], seen=8)
    m["tracks"].append({"idx": 1, "team": "frc2", "team_conf": 0.41})
    sitev2.patch_event_matches(ev, {"a": m})
    assert ev["matches"] == [{"key": "a", "id_low": 0.41, "fuel_seen_share": 0.08}, {"key": "b"}]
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
    assert (ours["text"], ours["n"], ours["of"]) == ("left side", 3, 3)
    assert theirs["text"] == "our right side"                # they face us
    assert MD.start_side([], 1, True) == {"text": "no starts seen yet", "n": 0, "of": 0}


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
