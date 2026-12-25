"""Qualification ranking: 2026 REBUILT ranking points + TBA tiebreakers, actual and projected.

Ranking points per alliance per qual match (2026 Game Manual 6.x; checked against all 116 Sammamish alliance-matches:
TBA `rp` == 3*win + 1*tie + energized + supercharged + traversal, no exceptions):
    win 3, tie 1, loss 0
    ENERGIZED, SUPERCHARGED   enough FUEL counted in the hub (TBA energizedAchieved, superchargedAchieved)
    TRAVERSAL                 enough TOWER points (TBA traversalAchieved)
How much is enough depends on the event (bonus_need): Sammamish needed 100 for ENERGIZED (min achieved 101, max not 99), two
offseason events in October 240 (245 / 237).
A disqualified team gets 0 RP (and 0 for the tiebreak averages) for that match; surrogate appearances do not count.
Ranking score = RP / matches.  Tiebreakers (TBA rankings sort_order_info, verified on the final Sammamish table):
    1 Avg Match points (score - foul points)   2 Avg Auto FUEL (autoCount)   3 Avg Tower points   then random.

Projection: remaining quals are simulated with sim.simulate_schedule (team strength drawn once per simulated event),
RP and tiebreak stats come from the simulated alliance FUEL / tower / scores; played matches use TBA's actual values.
"""
import json
import os

import numpy as np

from .data import COV
from .sim import simulate_schedule

RP_WIN, RP_TIE = 3, 1
BONUS = {"energized": "fuel", "supercharged": "fuel", "traversal": "tower"}        # what each one counts
with open(os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "field", "rebuilt_rules.json")) as _f:
    RULES = json.load(_f)["points"]["ranking"]
# TBA event_type -> the column of the rules table: regionals and district events, district championships, FIRST Championship
LEVEL = {0: "regional", 1: "regional", 2: "district", 5: "district", 3: "fira", 4: "fira"}


def bonus_need(V):
    """{bonus: {need, need_basis}}: how much FUEL / how many TOWER points a bonus RP takes at this event.  It starts from
    the event's level (offseason: as a regional), then the quals posted in this view decide: the value of the rules table
    they contradict least, or, when an organiser set another one, the lowest count that earned it.  need_basis: "results"
    once they leave one value of the table, "assumed" before."""
    rows = [m[a] for m in V["tba"] if m["played"] and m["comp_level"] == "qm" for a in ("red", "blue") if m[a].get("rp") is not None]
    out = {}
    for b, stat in BONUS.items():
        t = RULES[f"{b}_rp_threshold"]
        t = t if isinstance(t, dict) else {"regional": t}
        start = t.get(LEVEL.get((V.get("info") or {}).get("event_type")), t["regional"])
        seen = [(r["fuel_count" if stat == "fuel" else "tower_total"], r["bonus"][b]) for r in rows]
        got = [x for x, hit in seen if hit]
        known = [start] + sorted(set(t.values()) - {start})
        wrong = {v: sum((x >= v) != hit for x, hit in seen) for v in known + sorted(got)[:1]}
        need = min(wrong, key=wrong.get)                   # (a tie: the first)
        settled = got and need in known and all(wrong[v] > wrong[need] for v in known if v != need)
        out[b] = {"need": need, "need_basis": "results" if settled else "assumed"}
    return out


def bonus_hits(fuel, tower, need):
    """{bonus: reached it} for counted FUEL and TOWER points (numbers or arrays over simulations); need = bonus_need()."""
    have = {"fuel": fuel, "tower": tower}
    return {b: have[k] >= need[b]["need"] for b, k in BONUS.items()}


def _counts(m, a, t):
    return t not in m.get("surrogates", {}).get(a, [])


def actual_table(quals_played, teams):
    """per team: n, rp, sums for tiebreakers, W-L-T, from played quals."""
    S = {t: {"n": 0, "rp": 0.0, "pts": 0.0, "auto": 0.0, "tower": 0.0, "w": 0, "l": 0, "t": 0} for t in teams}
    for m in quals_played:
        for a in ("red", "blue"):
            o = "blue" if a == "red" else "red"
            for t in m["teams"][a]:
                if t not in S or not _counts(m, a, t):
                    continue
                s = S[t]
                s["n"] += 1
                dq = t in m.get("dqs", {}).get(a, [])
                sa, so = m[a]["score"], m[o]["score"]
                if sa > so:
                    s["w"] += 1
                elif sa < so:
                    s["l"] += 1
                else:
                    s["t"] += 1
                if dq:
                    continue
                rp = m[a].get("rp")
                if rp is None:
                    rp = (RP_WIN if sa > so else RP_TIE if sa == so else 0) + sum(m[a].get("bonus", {}).values())
                s["rp"] += rp
                s["pts"] += sa - m[a]["fouls"]
                s["auto"] += m[a]["fuel"]["auto"]
                s["tower"] += m[a].get("tower_total", m[a]["tower_pts"])
    return S


def rank_order(rs, pts, auto, tower, tiebreak):
    """indices sorted best first (arrays over teams)."""
    return np.lexsort((tiebreak, -tower, -auto, -pts, -rs))


def current_ranks(table, teams):
    """deterministic ranks (random tiebreak replaced by team number) of teams with >= 1 match."""
    ts = [t for t in teams if table[t]["n"] > 0]
    if not ts:
        return {}
    f = lambda k: np.array([table[t][k] / table[t]["n"] for t in ts])
    order = rank_order(f("rp"), f("pts"), f("auto"), f("tower"), np.argsort(sorted(range(len(ts)), key=lambda i: COV.team_order(ts[i]))))
    return {ts[i]: r + 1 for r, i in enumerate(order)}


def bonus_probs(sim_rec, need):
    """per alliance P(win), P(each bonus RP), E[RP] from one simulated match record (simulate_schedule output)."""
    out = {}
    for a in ("red", "blue"):
        o = "blue" if a == "red" else "red"
        A, O = sim_rec[a], sim_rec[o]
        win = (A["score"] > O["score"]).astype(float)
        tie = (A["score"] == O["score"]).astype(float)
        d = {"win": float(win.mean())}
        rp = RP_WIN * win + RP_TIE * tie
        for name, hit in bonus_hits(A["fuel"], A["tower"], need).items():
            d[name] = float(hit.mean())
            rp = rp + hit
        d["rp_mean"] = float(rp.mean())
        out[a] = d
    return out


def project(M, E, quals_played, quals_left, n=2000, seed=0):
    """-> ({team: projection dict}, [per remaining match bonus probs])."""
    teams = E["teams"]
    table = actual_table(quals_played, teams)
    need = bonus_need(E)
    T = {t: i for i, t in enumerate(teams)}
    nT = len(teams)
    RP = np.tile([table[t]["rp"] for t in teams], (n, 1)).astype(float)
    NM = np.array([table[t]["n"] for t in teams], float)
    PTS = np.tile([table[t]["pts"] for t in teams], (n, 1)).astype(float)
    AU = np.tile([table[t]["auto"] for t in teams], (n, 1)).astype(float)
    TW = np.tile([table[t]["tower"] for t in teams], (n, 1)).astype(float)
    per_match = []
    if quals_left:
        sims = simulate_schedule(M, [(m["teams"]["red"], m["teams"]["blue"]) for m in quals_left], n=n, seed=seed)
        for m, s in zip(quals_left, sims):
            for a in ("red", "blue"):
                o = "blue" if a == "red" else "red"
                A, O = s[a], s[o]
                rp = RP_WIN * (A["score"] > O["score"]) + RP_TIE * (A["score"] == O["score"])
                rp = rp + sum(bonus_hits(A["fuel"], A["tower"], need).values())
                for t in m["teams"][a]:
                    if t not in T or not _counts(m, a, t):
                        continue
                    j = T[t]
                    RP[:, j] += rp
                    NM[j] += 1
                    PTS[:, j] += A["score"] - A["fouls"]
                    AU[:, j] += A["auto_fuel"]
                    TW[:, j] += A["tower"]
            per_match.append({"key": m["key"], **bonus_probs(s, need)})
    NMs = np.maximum(NM, 1)
    rng = np.random.default_rng(seed + 7)
    ranks = np.zeros((n, nT), int)
    for k in range(n):
        order = rank_order(RP[k] / NMs, PTS[k] / NMs, AU[k] / NMs, TW[k] / NMs, rng.random(nT))
        ranks[k, order] = np.arange(1, nT + 1)
    out = {}
    for t, j in T.items():
        r = ranks[:, j]
        out[t] = {"rank_mean": round(float(r.mean()), 2), "rank_p10": int(np.percentile(r, 10)),
                  "rank_p90": int(np.percentile(r, 90)), "p_top8": round(float((r <= 8).mean()), 3),
                  "p_top4": round(float((r <= 4).mean()), 3), "p_first": round(float((r == 1).mean()), 3),
                  "rp_mean": round(float(RP[:, j].mean()), 2), "rs_mean": round(float((RP[:, j] / NMs[j]).mean()), 3),
                  "rp_now": table[t]["rp"], "matches_total": int(NM[j]), "matches_played": table[t]["n"]}
    return out, per_match, table
