"""Unit tests for live/strategy/matchday.py (pure helpers; no data files needed)."""
import math
import os
import sys

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from live.strategy import matchday as MD, rank as RANK  # noqa: E402
from live.strategy.data import LEN, PERIODS, WID  # noqa: E402


def test_their_view_zone_flips_sides_and_ends():
    assert MD.their_view_zone("own zone / left trench") == "their end, our right trench"
    assert MD.their_view_zone("opp zone / right bump") == "our end, our left bump"
    assert MD.their_view_zone("neutral / centre") == "midfield, our centre"


def test_field_xy_ours():
    # target's own wall (x=LEN) is the far end from us; its driver-left (low y) is our right
    assert MD.field_xy_ours(LEN, 0.0) == [1.0, 1.0]
    assert MD.field_xy_ours(0.0, WID) == [0.0, 0.0]


def _row(i, y, pb, pn, em, mg, post):
    return {"key": f"ev_qm{i}", "short": f"Q{i}", "post": post, "y": y, "p_blend": pb, "p_novideo": pn, "p_epa": 0.5,
            "epa_margin": em, "margin": mg, "auto_pred": {"red": 30, "blue": 30}, "auto_act": {"red": 40, "blue": 36}}


def test_backtest_asof_uses_only_posted_matches():
    rows = [_row(i, i % 2, 0.8 if i % 2 else 0.2, 0.6 if i % 2 else 0.4, 10, 20, 100 * i) for i in range(1, 21)]
    b = MD.backtest_asof(rows, 1000)
    assert b["n"] == 10 and b["through"] == "Q10"
    assert math.isclose(b["brier"]["blend"], 0.04, abs_tol=1e-6)
    assert b["brier"]["blend"] < b["brier"]["no_video"] < b["brier"]["epa"]
    assert b["auto_bias_recent"]["mean"] == 8.0
    assert MD.backtest_asof(rows, 50)["n"] == 0
    assert MD.backtest_asof(rows, 400)["auto_bias_recent"] is None          # one to four matches are no trend
    assert MD.backtest_asof(rows, 500)["auto_bias_recent"]["n_alliances"] == 10


def test_epa_sd_shrinks_toward_prior_with_few_rows():
    assert math.isclose(MD.epa_sd([], None), 80.0)
    rows = [_row(1, 1, .5, .5, 0, 10, 10)]
    assert MD.epa_sd(rows, None) < 80.0


def test_defense_measured_only_when_library_says_significant():
    """defense.json teams[].retention: 'measured' needs significant (BH + FCR-adjusted interval), not just the raw
    90% interval below 100% (production had 5 such teams with q ~0.43 and 0 discoveries)."""
    eff = {"retained": 0.71, "lo": 0.56, "hi": 0.88, "significant": True, "source": "library"}
    loose = {"est": 0.55, "lo": 0.31, "hi": 0.93, "q": 0.43, "lo_adj": 0.2, "hi_adj": 1.4, "significant": False}
    sig = {"est": 0.40, "lo": 0.25, "hi": 0.62, "q": 0.04, "lo_adj": 0.21, "hi_adj": 0.71, "significant": True}
    X = {"defense_effect": eff, "lib_teams": {"frc488": {"team": "frc488", "retention": loose},
                                              "frc254": {"team": "frc254", "retention": sig}}}
    ret, kind, txt = MD.retention_for("frc488", X)
    assert kind == "assumption" and ret == 0.71 and "event-wide" in txt
    ret, kind, txt = MD.retention_for("frc254", X)
    assert kind == "measured" and ret == 0.40 and "21–71%" in txt          # the adjusted interval is shown
    assert MD.retention_for("frc9999", X)[1] == "assumption"
    assert MD.lib_significant(loose) is None and MD.lib_significant(sig) is sig
    assert MD.lib_significant({"est": 0.5, "significant": "yes"}) is None    # only a real True counts


def test_a_rule_of_thumb_is_not_called_a_measurement():
    """before anything is tracked the 75% is ours, not something this event showed"""
    V = {"tba": [], "video": {"robot": []}}
    e = MD.event_extras(V, {}, {})["defense_effect"]
    assert (e["measured"], e["retained"], e["significant"]) == (False, MD.RETAINED, False)
    ret, kind, txt = MD.retention_for("frc1", {"defense_effect": e, "lib_teams": {}})
    assert (ret, kind) == (MD.RETAINED, "assumption") and txt.startswith("rule of thumb") and "event-wide" not in txt
    r = lambda i: {"team": f"frc{i}", "match": f"x_qm{i}", "an": {"defended": {"time_s": 20, "rate_retained": .8}}}
    V["video"]["robot"] = [r(i) for i in range(3)]
    e = MD.event_extras(V, {}, {f"frc{i}": {f"x_qm{i}"} for i in range(3)})["defense_effect"]
    assert (e["measured"], e["retained"], e["significant"]) == (True, .8, False)
    assert MD.event_extras(V, {}, {}, lib={"global": {"ratio": .9, "tested": 12}})["defense_effect"]["measured"] is True


def test_preview_defense_factors_follow_the_library():
    from types import SimpleNamespace
    from live.strategy import preview as PV
    comp = {c: {"beta": 1.0, "beta_sd": 1.0} for c in ("trans", "active", "endgame")}
    M = SimpleNamespace(comp=comp)
    al = {"p_win_auto": 0.5, "fuel": {"mean": 60.0}, "fuel_by_period_mean": {"auto": 10.0}}
    S = {"p_red_win": 0.5, "n_sims": 100, "margin": {"mean": 0, "q25": -5, "q75": 5},
         "alliances": {"red": al, "blue": al}}
    bp = {p: 5.0 for p in ("auto", "transition", "shift1", "shift2", "shift3", "shift4", "endgame")}

    def robot(t, a, rr):
        return {"team": t, "number": t[3:], "alliance": a, "expected_fuel": {"total": 35.0, "by_period": bp},
                "defended": {"rate_retained": rr}, "reliability": {"stops": [], "stops_of": 0},
                "climb": {"end": {"L0": 1.0}, "n_obs": 0, "auto_l1": 0, "expected_pts": 0},
                "data_quality": {"video_weight": 0.9, "n_video_matches": 4},
                "rating": {"active": {"mean": 20.0, "sd": 4.0}}}
    shrunk = {"v": 0.5, "n_eff": 3.0}                 # the old trigger: shrunk per-robot estimate < 75%
    robots = [robot("frc1", "red", shrunk), robot("frc2", "red", None), robot("frc3", "red", None),
              robot("frc4", "blue", shrunk), robot("frc5", "blue", None), robot("frc6", "blue", None)]
    loose = {"est": 0.55, "lo": 0.31, "hi": 0.93, "significant": False}
    sig = {"est": 0.40, "lo_adj": 0.21, "hi_adj": 0.71, "significant": True}
    kinds = lambda F: {(f["team"], f.get("basis")) for f in F if f["kind"].startswith("defense_")}
    lib = {"frc1": {"retention": loose}, "frc5": {"retention": sig}}
    assert kinds(PV.key_factors(M, S, robots, [], [], lib)) == {("frc5", "measured")}
    assert kinds(PV.key_factors(M, S, robots, [], [], None)) == {("frc1", "assumption"), ("frc4", "assumption")}


def test_only_a_replay_loses_the_library_to_an_unposted_match():
    """Live, a match tracked from the stream before TBA posts its breakdown must not take the defense numbers off the
    next-match page; a replay never reads a library that knows later matches (dashboard and Selection)."""
    lib = {"matches": ["2026x_qm1", "2026x_qm2"]}
    V = {"tba": [{"key": "2026x_qm1", "played": True}, {"key": "2026x_qm2", "played": False}]}
    assert MD.library_asof(lib, V, None) is lib and MD.library_asof(lib, V, 1000) is None
    V["tba"][1]["played"] = True
    assert MD.library_asof(lib, V, 1000) is lib and MD.library_asof(None, V, None) is None


def test_pitch_says_how_often_a_defense_number_was_tested():
    from live.strategy import selection as SEL
    p = {"captain": "frc2"}
    r = {"est": 3.01, "significant": False, "n_testable": 5}
    SEL._attach_fit([p], [], "frc1", {}, {"teams": [{"team": "frc1", "retention": r, "as_defender": dict(r, est=0.68)}]})
    assert p["fit"] == ["keeps 301% of its scoring when defended (could be chance, tested 5 times)",
                        "robots it defends keep 68% of their scoring (could be chance, tested 5 times)"]


# ------------------------------------------------------------------------------------------ bonus ranking points
def _bonus_view(*quals, event_type=None):
    """a view with one alliance pair per (fuel, energized) x 2; times 1, 2, ..."""
    side = lambda fuel, hit: {"rp": 0, "fuel_count": fuel, "tower_total": 0, "score": fuel, "won_auto": False,
                              "bonus": {"energized": hit, "supercharged": False, "traversal": False}}
    return {"info": {"event_type": event_type},
            "tba": [{"key": f"e_qm{i}", "comp_level": "qm", "played": True, "time": i, "red": side(*r), "blue": side(*b)}
                    for i, (r, b) in enumerate(quals, 1)]}


def test_what_a_bonus_rp_takes_comes_from_the_event():
    need = lambda V: tuple(RANK.bonus_need(V)["energized"].values())
    assert need(_bonus_view()) == (100, "assumed")                                   # nothing posted: the rules table
    assert need(_bonus_view(event_type=2)) == (240, "assumed")
    assert need(_bonus_view(event_type=3)) == (360, "assumed")
    assert need(_bonus_view(((166, False), (90, False)))) == (240, "assumed")        # 100 is ruled out, 360 is not
    assert need(_bonus_view(((166, False), (257, True)))) == (240, "results")
    assert need(_bonus_view(((101, True), (99, False)), event_type=2)) == (100, "results")
    odd = [((x, x >= 180), (x + 5, x + 5 >= 180)) for x in range(20, 400, 20)]        # an organiser's own number
    assert need(_bonus_view(*odd)) == (180, "assumed")
    V = _bonus_view(((166, False), (257, True)))                                     # one odd ruling doesn't move it
    V["tba"] += _bonus_view(((150, False), (245, True)), ((130, True), (300, True)))["tba"]
    assert need(V) == (240, "results")


def test_the_rp_to_play_for_and_its_record():
    odds = lambda e, s=0.0, t=0.0: {"energized": e, "supercharged": s, "traversal": t}
    both = ["energized", "supercharged"]
    assert MD.goal_bonus(odds(.5), .5, both) is None                                 # the win is open
    assert MD.goal_bonus(odds(.99, .4), .95, both) == "supercharged"
    assert MD.goal_bonus(odds(1.0), .95, both) == "energized"
    for wp in (.05, .95):                                                            # out of reach: nothing to play for ("play for ENERGIZED (5%)")
        assert MD.goal_bonus(odds(.05, .19), wp, both) is None and MD.goal_bonus(odds(.2, .05), wp, both) == "energized"
    need = {b: {"need": 240, "need_basis": "results"} for b in ("energized", "supercharged")}
    us = lambda e: dict(odds(e), fuel={"mean": 126, "lo": 57, "hi": 210})
    assert MD.goal_lever(us(.05), .04, need, both) is None and MD.goal_lever(us(.3), .04, need, both)["p"] == .3
    rows = [{"rp_odds": [odds(.8), odds(.2)], "rp_got": [odds(e), odds(False)]} for e in [True] * 8 + [False] * 2]
    r = MD.rp_record(rows + [{"rp_odds": [odds(.9)] * 2, "rp_got": [None, None]}, {"key": "a row of an old cache"}])
    assert r["energized"] == {"n": 20, "said": 10.0, "got": 8, "off": False}
    assert r["text"] == "Our RP odds against 10 quals: ENERGIZED about 10 times, it came 8."
    assert MD.rp_record([{"rp_odds": [odds(.9)] * 2, "rp_got": [odds(False)] * 2}] * 20)["energized"]["off"]
    assert MD.rp_record([]) is None


def test_last_match_says_if_we_got_the_rp_we_went_for():
    n = np.full(50, 260.0)
    arr = lambda fuel: {"score": n, "fuel": np.linspace(fuel - 60, fuel + 60, 50), "ta": n * 0, "te": n * 0,
                        "aw": n > 0, "fuel_by_p": {p: n / 7 for p in PERIODS}}
    V = _bonus_view(((166, False), (257, True)), ((90, False), (300, True)))
    m = V["tba"][1]
    m["teams"] = {"red": ["frc1", "frc2", "frc3"], "blue": ["frc4", "frc5", "frc6"]}
    for a in ("red", "blue"):
        m[a].update(fuel={p: 20 for p in PERIODS}, fouls=0, auto_tower=[], end_tower=[])
    V["video"] = {"robot": []}
    S = {"p_red_win": 0.04, "raw": {"alliances": {"red": arr(230), "blue": arr(400)}}}
    line = lambda: [x for x in MD.last_match(m, S, "frc1", V, "Q2")["lines"] if "RP" in x]
    assert line() == ["We went for the ENERGIZED RP and missed it: 90 FUEL, it takes 240."]
    m["red"]["bonus"]["energized"], m["red"]["rp"] = True, 1
    assert line() == ["We went for the ENERGIZED RP and got it."]
    m["comp_level"] = "sf"                                                           # no RP in playoffs
    assert line() == []
