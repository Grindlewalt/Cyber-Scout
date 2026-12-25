# live/strategy — match preview + simulator (phase 1)

Pure numpy/scipy. Reads data only, writes nothing outside the `--out` path you give it.

```
python -m live.strategy.backtest DATA_DIR [--event EV] [--out bt.json]          # honest backtest, ~10 s
python -m live.strategy.preview  DATA_DIR qm15 [--asof prior|all] [--out p.json] # match preview JSON
python -m live.strategy.dashboard DATA_DIR [EV] [--team frc4911] [--asof TS] [--out d.json]  # dashboard JSON (DASHBOARD.md)
python -m live.strategy.dashboard DATA_DIR [EV] --site [--snapshots --only-missing]           # site files
```
backtest and preview take `--epa-prior none|cache|fetch` (default `cache`: use the pre-event EPA prior if its cached
inputs exist under DATA_DIR/cache/tba_prior; `fetch` may call TBA with TBA_KEY). Without a cache they behave exactly
like phase 1.
`DATA_DIR` is the server's data folder (`data/` next to its `docker-compose.yml`) or a copy with the same layout:
`tba/event__<ev>__matches.json`, `site/api/<ev>/{m,t}/*.json`. The event is inferred if there is only one.

| file | what |
|---|---|
| `data.py` | loads TBA matches and site match JSON; soft-allocates each alliance's counted FUEL to its robots using per-frame identity confidence; extracts robot-match features with an identity weight |
| `model.py` | robot model: hierarchical GLS per FUEL component (auto, transition, active shifts, endgame) on TBA alliance rows plus video robot rows, with a schedule effect; climbs (TBA per robot); shrunk descriptive features |
| `sim.py` | Monte Carlo of one match from six team models: auto, then hub schedule, then teleop, towers and fouls |
| `baselines.py` | TBA-only baselines: ridge OPR and an EPA-style rating, both with a prequential normal win probability |
| `backtest.py` | predicts every qual using only matches played before it; Brier, log loss, accuracy, MAE; subsets and bootstrap CIs |
| `preview.py` | preview JSON (schema below) with plain-English key factors |
| `epa.py` | EPA: pre-event component prior from the teams' earlier events this season (TBA, cached) or Statbotics; as-of EPA for display (Statbotics team_match history or local running EPA) |
| `rank.py` | 2026 RP rules + TBA tiebreakers (reproduces the final Sammamish table exactly); Monte Carlo rank projection |
| `matchday.py` | match-day helpers for the dashboard: verified-video coverage as of a time (`live/coverage.py`), cached prequential backtest rows + as-of footer, queue card (auto swap, defend who/when/where, opposing defenders, RP us/them, fouls, goal mode) |
| `dashboard.py` | dashboard JSON (contract `DASHBOARD.md`): as-of view, blended ratings + video_weight, projection, next-match plan, levers, schedule, replay snapshots |

## EPA prior (phase 2)
`fit_event_model(..., epa_prior=P)` with `P = epa.pre_event_prior(...)` starts each team effect at the team's rating
from its earlier events this season, instead of at 0 (the event mean). That rating comes from the same model fitted
TBA-only to those events. Its variance is the prior-event posterior variance plus between-event drift
(0.5·tau)². The mu, beta and (sigma, tau) priors also come from those events until this event has data. The event's TBA rows
and trusted video then update it as before. Backtest (58 quals, prior-only), Brier: sim_full .159 → sim_epa .118;
warm 48: .155 → .123; early 10: .176 → .095. Video still adds on top of the prior (sim_epa − sim_epa_tba −.014,
90% CI [−.029, −.000]). The placebo with permuted robot identity gives +.001/+.002/−.009.

## Model in one paragraph
For each FUEL component c, a robot's counted FUEL in a match is modelled as
`mu_c + beta_c·won_auto/3 + delta_team + noise`, with `delta ~ N(0, tau_c²)` (shrinkage toward the event mean) and
`noise ~ N(0, sigma_c²)`. TBA gives the alliance sum plus a human-player term `h_c` (estimated from video).
Video gives per-robot rows: each made, counted shot is split across the alliance's three robots by identity
confidence. The shot goes to the tracked team with P = max(conf, 1/3), and the remainder is shared by the teammates.
The rows are scaled to the TBA count. Their measurement covariance comes from that split, plus 10% for call noise.
Low-confidence (v1) identity therefore turns into a uniform split that says nothing about individual robots.
`sigma` and `tau` come from the marginal likelihood of the TBA rows. `beta` (won auto, so the hub is active in shifts
2+4 instead of 1+3) is an event-level fixed effect. With all 58 quals, the schedule adds about +5 FUEL in transition,
+22 ± 7 in the active shifts and −4.5 ± 4 in endgame. The simulator draws the parameters from the posterior. Robot
noise is Gamma with the fitted variance, and a Gaussian copula correlates a robot's four components using the
residual correlation from TBA. Auto FUEL decides the schedule. Towers are drawn per robot. Fouls are resampled from
the event's empirical distribution. Defence and congestion are **not** in the simulator: with the current 11 v2
matches, their effects are not estimable (defence slope 0.14 ± 0.54 FUEL per opponent-defending-second, n=20;
congestion p=0.42, n=29).

## Preview JSON schema (`cyber-scout/strategy-preview@1`)
Numbers are expectations unless noted. `dist` = `{mean, sd, q05, q25, q50, q75, q95}`.
`shrunk` = `{v, sd, n_eff, event, prior_only}`: the team value shrunk toward the event value `event` with
`n_eff` identity-weighted matches. When `prior_only` is true there is no trusted data, so `v` is just the event value.
Show it greyed out.

```jsonc
{
  "schema": "cyber-scout/strategy-preview@1",
  "event": "2026wasam", "match": "2026wasam_qm15", "comp_level": "qm", "label": "Qualification 15",
  "time": 1774128259,            // TBA actual (or scheduled) unix time
  "played": true, "generated": 1791800000,
  "data": {
    "asof": "prior" | "all" | "all_played",   // prior = only matches before this one (genuine pre-match view)
    "before_time": 1774128259 | null, "n_matches_used": 14,
    "video_matches_used": ["2026wasam_qm1", ...],   // matches whose robot-level video was trusted
    "model": { "<auto|trans|active|endgame>": {"mu", "beta", "beta_sd", "sigma", "tau", "hp_alliance"} },
    "not_modelled": ["..."]
  },
  "prediction": {
    "p_red_win": 0.14, "p_blue_win": 0.86, "margin": dist,          // margin = red − blue
    "p_red_win_if_red_wins_auto": 0.26, "p_red_win_if_blue_wins_auto": 0.12,  // counterfactual schedule sims
    "schedule_value_fuel": {"mean": 22.0, "sd": 19.0},               // teleop FUEL the auto winner gains (event-level)
    "n_sims": 8000
  },
  "alliances": { "red"|"blue": {
    "teams": ["frc949", ...], "score": dist, "score_no_fouls": dist, "fuel": dist,
    "fuel_by_period": {"auto", "transition", "shift1", "shift2", "shift3", "shift4", "endgame"},  // incl. human player
    "p_win_auto": 0.06, "tower_pts_mean": 1.8, "foul_pts_mean": 7.2, "hp_fuel_mean": 25.0 } },
  "robots": [ {                                   // 6 entries: red 1-3, then blue 1-3 (TBA station order)
    "team": "frc3826", "number": 3826, "alliance": "red", "station": 1,
    "role": {"v": "scorer|feeder|collector|defender|hybrid|low-scorer", "scores": {...} | null,
             "basis": "video" | "model (no trusted video)", "w_sum"?: 2.0},
    "expected_fuel": {"total", "sd", "by_period": {7 periods}, "if_won_auto", "if_lost_auto"},  // from the simulation
    "rating": {"<component>": {"mean", "sd", "linear_mean"}},   // posterior robot FUEL per match, schedule-neutral;
                                                                // mean = E[max(theta,0)], linear_mean may be < 0
    "hub_state": null | { "w_sum": 2.0,
        "active"|"inactive": {"shots_per_min", "made_per_min", "passes_per_min",
                              "zone_frac": {"own", "neutral", "opp"} | null} },   // during own hub active/inactive shifts
    "top_zones": null | {"w_made": 8.0, "zones": [ {"zone": "own zone / left bump", "share": 0.64,
                                                    "periods": {"shift3": 0.5, ...}} ]},   // up to 3
        // zone = "<own zone|neutral|opp zone> / <left trench|left bump|centre|right bump|right trench>",
        // left/right as seen from the alliance's own driver station
    "auto": {"expected_fuel", "auto_l1_prob", "start_station",
             "routines": null | {"n_matches", "n_at_station", "conditioned_on_station",
                                 "routines": [{"routine": "A", "name", "n", "freq", "freq_at_station", "stations": [..],
                                               "auto_made_mean"}]}},
    "climb": {"auto_l1", "end": {"L0", "L1", "L2", "L3"}, "expected_pts", "n_obs", "obs_end_levels": [n0, n1, n2, n3]},
    "reliability": {"stops": [{"m": "Q12", "s", "t0", "corroborated", "shots", "dead"}], "stops_of": n,   // facts, coverage.team_stops
                    "stalls_per_match": shrunk, "flags": ["..."]},
    "defended": {"rate_retained": shrunk, "defended_s_per_match": shrunk},   // own shot rate kept while defended
    "defense": {"defense_s_per_match": shrunk, "contacts_per_match": shrunk, "pins_per_match": shrunk},
    "shooting": {"fire_rate", "volley_size", "volley_max", "cycle_s", "accuracy", "shot_dist_m", "on_move_rate",
                 "passes", "intakes", "congestion"},          // each shrunk | null
    "data_quality": {"n_matches_tba", "n_video_matches", "video_weight", "video_matches": [...]}
  } ],
  "key_factors": [ {"kind": "outlook|auto_battle|top_scorer|defense_target|defense_resistant|reliability|climb|
                             inactive_behaviour|data_quality|uncertainty",
                    "weight": 0..1, "text": "plain English", "team"?: "frc..", "alliance"?: "red|blue"} ],  // sorted by weight
  "actual": null | {"red_score", "blue_score", "red_win": 1|0|0.5, "red_won_auto",
                    "fuel_by_period": {"red"|"blue": {7 periods}}, "end_tower": {...}, "fouls": {...}}
}
```

## Trust and its limits
- Robot-level video is trusted only through identity confidence. v1 tracks (`id_conf ≤ 0.2`, no per-frame conf) get
  weight 0 for features and a uniform FUEL split. Their alliance totals are still used, through TBA.
- Descriptive per-team numbers (zones, hub-state behaviour, defended retention) currently rest on one to
  three tracked matches per team. Check `n_eff` and `prior_only` before showing them as facts.
- Phase 1 has no per-robot cycle-time or fire-rate model inside the simulator. Robot FUEL per period is the fitted
  per-match amount, which already includes those rates over the time available.

## District points, season goals, rankings and schedule (agent C)
`district.py` (FRC district-points rules + TBA loader), `goals.py` (season Monte Carlo, `rankings.json`, `schedule.json`).
```
python -m live.strategy.goals DATA_DIR EV [--team frc4911] [--goal DCMP|Worlds|rank:N] [--asof TS] [--sims 800] [--out-dir D] [--offline]
python -m live.strategy.goals DATA_DIR EV --replay        # goal odds at ~24 points of the season vs who really reached DCMP
python -m live.strategy.goals DATA_DIR EV --goal-only     # print just the goal block
```
Worker: `from live.strategy import goals; goals.site_build(DATA, ev, team=DASH_TEAM)` writes `site/api/<ev>/rankings.json` and
`schedule.json` (~2-5 s; pass `ctx=` a `dashboard.Context` to reuse it; reads `dashboard.<team>.json` for the blended ratings if
present). Goal from `goal=` / env `DASH_GOAL` (default `DCMP`). Needs env `TBA_KEY` (district/event/awards/alliances, cached under
`DATA/cache/tba_district/`, finished events forever). `DCMP_CAPACITY` env or `district.CAPACITY[district]` sets the DCMP size (TBA does not
expose it; 2026pnw = 51 observed, default elsewhere 64); `district.WORLDS_SLOTS` likewise (assumed 14 for pnw). Events outside a
district get rankings/schedule without the `district`/`goal` parts.

**District rules** (`district.py`, exact vs TBA on all 309 team-events of 2026pnw and 126/126 season totals):
qual `ceil(erfinv((N-2R+2)/(1.07N))*10/erfinv(1/1.07)+12)`; alliance captain/1st pick `17-n`, 2nd pick `n`, backup 0; playoffs
(8-alliance double elim) winner 30 / finalist 20 / "Round 5" 13 / "Round 4" 7 (partial participation by backups: empirical table
`PARTIAL`); awards Impact 10, EI 8, Rookie All-Star 8, other judged 5 (`NO_POINT_AWARDS` excluded); DCMP all x3; season = first two
district events + DCMP + rookie bonus + adjustments (from TBA district rankings).

**`rankings.json`** (`cyber-scout/goals@1`, kind `rankings`)
```jsonc
{ "schema", "kind": "rankings", "generated", "event", "team", "asof": null|ts, "quals_played", "quals_total", "district": "2026pnw"|null,
  "teams": [{ "team": "frc4911", "number", "nickname", "rank", "rp", "matches_played", "record": "W-L-T", "rs",
              "projection": {rank_mean, rank_p10, rank_p90, p_top8, p_top4, p_first, rp_mean, rs_mean, ...} | null,   // dashboard schema
              "district": {"current": pts so far (counted events + rookie bonus), "projected": mean final pre-DCMP pts,
                           "p10", "p90", "p_dcmp"} | null }],            // sorted by rank
  "goal": null | {                                  // for `team` (DASH_TEAM)
    "goal": "DCMP", "team", "district",
    "p_goal": 0..1, "p_goal_ci": [lo, hi],           // 90% Monte-Carlo interval
    "current_points", "projected_points": {mean, p10, p90},       // pre-DCMP season total
    "cutoff": {"now": pts of the last points-qualifier if the season ended now,
               "projected": {mean, p10, p50, p90}},                // projected points of the last points-qualifier
    "points_needed": {"p50"|"p80"|"p95": {"final_points", "still_needed"}},   // for that chance of beating the cutoff
    "points_still_needed",                           // = p50.still_needed
    "dcmp": {"capacity", "points_slots_mean", "award_prequalified_now", "is_prequalified"},
    "events": [{"event", "name", "start_date", "status": "done|live|future", "counts": bool (one of the first two),
                "points": number (done) | {mean, p10, p90, rank_mean} (projected)}],
    "value": {"baseline", "matches": [{"key", "label", "time", "p_if_win", "p_if_loss", "delta"}],   // focal-event quals, forced results
              "events": [{"event", "by_points": [{"outcome","points","p_goal"}], "by_rank": [{"outcome","p_goal","share"}]}]},
    "model": {"sims", "theta": source text, "sigma_alliance", "worlds_slots", "theta_team": {mean, sd}},
    "p_dcmp"?: (goal Worlds only) } }
```
**`schedule.json`**: `{"schema","kind":"schedule","event","team","matches":[{ "key","label","short","comp_level","time","played",
"red":[3],"blue":[3],"us":"red"|"blue"|null,"analyze_url":"#/<ev>/a/<key>"|null,
"result":{red,blue,winner,rp:{red,blue},bonus:{red,blue}} (played) | "pred":{p_red, score:{red,blue}, rp?:{red,blue}} (upcoming),
"breakdown": (upcoming matches of `team` only) {"win_prob" (ours),"p_win_auto","score":{ours,theirs,margin,margin_sd},"fouls":{ours,theirs},
  "periods":[{period: auto|transition|shift1..4|endgame, label, ours, theirs, delta, tower ({ours, theirs} climb pts inside auto/endgame, else null), p_ours_ahead, our_active_p, their_active_p,
              ours_if_won_auto, ours_if_lost_auto, theirs_if_won_auto, theirs_if_lost_auto}],
  "summary": plain-English "where you will be beaten"}}]}`. auto includes auto tower, endgame includes climb; shifts 1/3 are
active for the auto loser (`our_active_p` = P our hub is active); FUEL points include the human player.

**Model notes.** Strength: dashboard blend (+ foul share) for the event's teams, else running district EPA (Statbotics team_events when
up and `asof` is None); one draw per team per season. Match = sum(theta) + N(0, sigma) (sigma ~ 61 from district residuals); RP bonus
probabilities logistic in score (fitted on the district). Alliance selection: captains by rank, picks best remaining rating (no
declines). Awards at unplayed events: random teams (Impact, EI, RAS ~ 30%, ~12 judged); they pre-qualify for DCMP. Worlds: surrogate
DCMP (performance = theta + noise), approximate. Not modelled: team withdrawals, DCMP declines, tie-break details beyond avg RP.

## Auto under-prediction (agent M, 2026-10-11)
Prequential check (model refit before every qual, EPA prior, 2000 sims): alliance auto FUEL actual − predicted = −4.9
(Q3–46, n=88 alliances) and −10.3 (Q47–58, n=24). A naive "mean of each team's earlier alliance autos" is biased the
same way (−7.8 / −10.6): autos at 2026wasam rose over the event (alliance mean 37.5 day 1 → 47.8 day 2). It is drift,
not a shrinkage bug; recency weighting (half-life 12 matches) only cuts it to −3.3 / −6.5. The dashboard now shows the
TBA auto history beside the prediction and a caution when the last 10 posted quals were off by ≥ 5 FUEL
(`model.backtest_asof.auto_bias_recent`). The levers' "auto FUEL 13.9" is per robot (one third of an alliance without
the human player), so it is not comparable with alliance autos of 37–58.

## Scouting truth and alliance selection (agent S)
**Trust rule** (`live/coverage.py`, shared): a team's robot-level video number comes only from *verified* matches (v2 tracker,
`identity.method` `ocr*`, and that team's track `team_conf >= 0.6`). v1 tracks feed nothing but the replay (`scouting.load_matches`
skips them; `Trk.team` is None for unverified tracks, so no shots/frames/defense episodes are credited). n >= 3 fact, 1-2 grey, 0 hidden.
`coverage.reconcile(match)` compares credited robot FUEL + human player with the TBA alliance count (`reconcile.total.tba`):
> 20% unattributed -> `lower_bound` ("≥X", never read as under-rated); credited > TBA -> `over`, scaled to the TBA total.

**`scout.json`** (`cyber-scout/scout@1`, written by `live/scouting.py` `build()` -> `build_truth()`, i.e. the existing worker hook
`scouting.site_build_extra(DATA, ev)`; reads `site/api/<ev>/{m/*.json, dashboard.json, dash/*.json}` and `tba/event__<ev>__matches.json`).
The one canonical per-team source for Teams, team page, Specs, Compare, Picklist and Selection pitch evidence.
```jsonc
{ "schema", "event", "generated", "verified_matches": [keys in play order], "last_verified", "quals_played",
  "policy": {"verified_conf": 0.6, "show_n": 3, "shrink_matches": 1, "acc_prior_shots": 20, "lower_bound_unattributed": 0.2},
  "event_stats": {"made_pm_mean", "acc", "auto_made_mean", "cycle_median", "tower_pts_max", "climb_matters": tower_pts_max > 10, "any_climb"},
  "teams": [{ "team", "number", "nickname", "rank",
    "coverage": {"n", "keys", "last", "of" (quals played), "tier": "fact|grey|none", "label"},
    "rating": {"blend", "sd", "auto", "teleop", "endgame", "epa", "epa_source", "opr", "video_weight", "record", "p_top8"} | null,  // dashboard.json
    "climb": {"n", "levels": {"0": k, ...}, "rate", "pts_mean", "auto_l1_rate", "keys"} | null,      // TBA per robot, every played qual
    "video": null | {               // metric = {v (shrunk toward event), raw, n, tier, lower_bound?, over?}
       "made_pm" (+per_match [{m, made, scaled, lb, un}]), "acc" {v, raw, made, shots, n, tier}, "auto_made" (null when it contradicts TBA),
       "cycle_s", "fire", "hopper", "pts_active_min", "speed_p95", "trench", "on_move", "def_played", "def_received",
       "stops": [{"m", "s", "t0", "corroborated", "shots", "dead"}], "stops_of", "stops_text",     // standing still >= 15 s, see "Stops" below
       "dead" ({v: share of dead matches, n}), "def_denied_pm" ({v, n, tested, sig} FUEL its defense took away per match) | null},
    "flags": [{"k": "auto_not_tracked|video_higher|video_lower|lower_bound|over", "text"}],   // video vs EPA (TBA-only), positive evidence first
    "trend": {"tba": {"last_n": 4, "last", "before", "diff", "ci": [lo, hi], "verdict": "up|down|flat"} | null,   // alliance score - fouls drawn - partners' blend
              "blend": [[ts, blend, sd, epa], ...] | null } }] }                                  // from dash/<ts>.json snapshots, >= 3 points
```
Team files (`t/<team>.json`) are rewritten from verified matches only by `sitev2.verified_team_files(DATA, ev)` (called from
`scouting.site_build_extra` before the spec sheets): `analytics`, `shots_map`, `intakes_map`, `heat`, `autos`, `routines`, `q`, `id_conf`
use verified matches; `matches[]` keeps every tracked match with `verified: bool`; `verified_only: true`, `verified_n`. event.json
`teams[].q` / `id_conf` / `verified_n` are updated the same way.
Spec sheets (`spec/<team>.json`) additionally carry `coverage` and `truth` ({video, flags, rating, trend}); their `climb` is from TBA
(`source: "TBA"`), `auto.climb_rate` = TBA auto L1 rate; `spec/index.json` rows carry `cov`, `made_v` (canonical made/match) and `flags`.

**`selection.json`** (`cyber-scout/selection@1`, `live/strategy/selection.py`, written by `goals.site_build` next to rankings.json;
replay snapshots `selection/<ts>.json` + `selection/index.json {times}` from `python -m live.strategy.goals DATA EV --selection-snapshots [--all] [--asof TS]`,
one per `dash/<ts>.json`, each built with `--asof ts`; `goals --asof TS` also writes `selection/<ts>.json`). Same Season Monte Carlo as the goal block.
```jsonc
{ "schema", "event", "team", "asof", "sims", "generated", "quals_played", "quals_total",
  "status": "projected" | "fixed" (alliances known) | "done" (event finished; only `actual` / `actual_us` below) | "unavailable",
  "actual"?: [{ "seed", "name", "picks": [captain, R1, R2, backup?] (TBA order), "status": TBA playoff status ("won"|"eliminated"|...),
                "points": {team: district points earned at this event} }],                 // status "done" only, from TBA alliances
  "actual_us"?: { "team", "event_points", "seed" | null, "role": "captain|first pick|second pick|backup" | null,
                  "p_dcmp" },                                                             // P(DCMP) from the season sim with this event final
  "model": {"draft", "playoffs"},
  "teams": [{ "team", "number", "nickname", "rank_mean", "rank_p10", "rank_p90", "p_captain", "p_r1", "p_r2", "p_selected",
              "rating", "rating_sd" (pts/match incl. foul share), "p_dcmp", "likely_captain": {"team", "p"}? }],
  "seeds": [{ "seed", "captain": [{team, p}] x3, "first_pick": [{team, p}] x3, "playoffs": {"win","finalist","top 4 (13)","top 6 (7)","out early"} }],
  "us": { "team", "rank_mean", "p_captain", "p_r1", "p_r2", "p_unpicked", "p_dcmp",
          "outcomes": [{ "seed"|null, "role": "captain|first pick|second pick|not selected", "share", "n", "event_points", "p_dcmp" (null if n < 15), "playoffs" }],
          "by_role": {role: {share, p_dcmp, n}},
          "picked_by": [{ "captain", "seed", "role", "p", "slots": [{seed, role, p}] }],
          "need": { "final_points" (median cutoff + 1), "current_points", "need_here", "qual_points_median",
                    "grid": [{ "seed", "captain"|"first pick"|"second pick": {"result": least playoff result reaching the need | null, "points", "p_result"} }],
                    "text": "need ~44 event points (qual ~12): R1 pick of A1–A5 + finalist; ...", "note" } | null,
          "pitches": [{ "captain", "nickname", "seed", "role", "p", "captain_rating", "lacks", "we_bring", "pitch", "evidence": [video facts with n] }] },
  "draft": { "teams", "order": [[team idx by simulated final rank] x 300], "theta": [[rating draw per team] x 300],
             "p_dcmp_by_outcome": {"<seed>:<role>": p}, "p_dcmp_by_role": {role: p} } }   // client-side "captain picks X" re-draft
```

### Time-trend experiment (not adopted)
`model.TREND` (default empty = off) adds an event-level drift term per component: x_ic + gamma_c·s, s = (match index −
latest)/10, gamma ~ N(0, (0.06·DEFAULT_ALLIANCE[c])²), so mu is the level at the latest match (no extrapolation).
As-of backtest on 2026wasam (`.work/agentM/trend_bt.py`; live = every match at t−10 min with posting/video lag;
snapshots = 728 predictions; Δ = variant − current, 90% bootstrap CI):

| subset | variant | Brier Δ | score MAE Δ | auto bias (act−pred) | auto-winner Brier Δ |
|---|---|---|---|---|---|
| live quals (58) | auto | +.0005 [−.0024, +.0036] | +0.2 | +5.8 → +1.0 | +.0010 [−.0037, +.0056] |
| live quals (58) | all | +.0007 [−.0034, +.0045] | +1.3 | +5.8 → +1.0 | −.0004 |
| live playoffs (16) | auto | +.0025 [−.0044, +.0105] | −0.2 | +3.8 → −6.2 | −.0107 [−.0236, +.0030] |
| blind 09:00 → Q47–58 | auto | −.0044 [−.0132, +.0029] | −0.8 | +11.0 → +3.5 | – |
| snapshots (728) | auto | −.0003 [−.0017, +.0011] | −0.2 | +10.5 → +7.3 | – |

It fixes most of the auto bias but does not improve win Brier, score error or auto-winner Brier, and it overshoots in
playoffs, so it stays off. Turning it on (`TREND = frozenset({"auto"})`) changes the backtest-cache signature.

**`defense.json` `teams[]`** (live/scouting.py `team_retention`; consumed by the dashboard defense numbers)
```jsonc
"teams": [{ "team": "frc4469",
  "retention"?:   { "est", "lo", "hi",            // own active-hub points kept while defended, PLACEBO-CONTROLLED: (sum obs / sum exp over
                                                  //  the team's testable episodes) / (same ratio over random undefended placebo windows); 90% CI
                    "lo_adj", "hi_adj",           // FCR-adjusted interval (level 1 - 0.1*R/m, Benjamini-Yekutieli) across every estimate in the file
                    "n_episodes", "n_testable", "n_eff" (Kish over expected points), "p" (two-sided bootstrap vs 1.0), "q" (BH),
                    "significant" },              // q <= 0.10 AND the adjusted interval excludes 1.0
  "as_defender"?: { same fields: the retention of this team's VICTIMS (its defense effect) } }],   // only with >= 3 testable episodes
"teams_meta": { "event": {est, lo, hi, n_testable, n_eff} (event-wide placebo-controlled retention, the default when a team is not significant), "placebo_ratio", "placebo_ci", "placebo_windows", "alpha": 0.1, "tests" (m), "discoveries" (R), "adj_level", "min_testable_episodes" }
```
Use `significant` before calling a team's defense effect "measured"; otherwise use the event-wide effect, labelled an assumption.
All library intervals (`global.ratio_ci`, `targets[].received.ci`, `defenders[].ci`) now always contain their estimate (the per-episode
noise is no longer clipped at 0).

## Video as censored evidence (round 3, agent M)
`model.VIDEO` (default below, chosen on the as-of backtest): a robot row is the made FUEL **confidently credited** to
that robot (attribution probability ≥ `data.CRED_CONF` = 0.8) plus an equal share of the unattributed rest, scaled to
the TBA count. An alliance-component whose unattributed share exceeds 20% of TBA gives no split: its credited counts
are lower bounds and enter only as one-sided floor rows (added where they exceed the robot's current prediction).
More than 20% over-credited gives no robot information. v2 (OCR identity) matches only. Before, the uncertain shots
were spread evenly over the three robots, which pulled strong robots down (2046, 948, 8248) and weak partners up.

As-of backtest on the re-tracked data (43 verified day-1 quals; `.work/agentM/video_bt.py`; Brier, score MAE):

| subset | no video | old video (soft split) | **credited + floors (default)** | Δ default − old, 90% CI |
|---|---|---|---|---|
| live quals (58) | .1345 / 53.5 | .1261 / 48.8 | **.1224 / 47.6** | −.0037 [−.0127, +.0047] |
| live playoffs (16) | .1907 / 59.3 | .1793 / 58.5 | **.1772 / 58.2** | −.0021 [−.0145, +.0089] |
| blind 09:00 → Q47–58 | .1910 / 49.6 | .1523 / 44.1 | **.1418 / 42.4** | −.0105 [−.0358, +.0132] |
| snapshots (728) | .1327 / 55.5 | .1223 / 52.0 | **.1182 / 51.3** | −.0041 [−.0106, +.0023] |

The default is better than no video on every subset (score MAE significantly: live −5.9 [−8.2, −3.7]) and better than
the old split on every subset, though each gap to the old split is inside its interval. Q51 at 09:00: old 59%, now 44%
(lost 168–314; no-video 10%). Also tried, none better: the 20% gate without credited counts, the contrast-only split
(TBA total always used), credited without floors, and extra noise 0.3/0.6 (Brier slightly better, score MAE worse).

Auto (round 3): on top of the default, the auto time trend cuts the alliance-auto bias (live +5.0 → −0.2, blind +9.7 →
+1.9; auto MAE 11.3 → 11.0) but leaves win Brier unchanged (−.0001 [−.0025, +.0024]) and overshoots in playoffs
(−5.9). Halving auto shrinkage (`SHRINK_MULT = {"auto": 2}`) is slightly worse (+.0024). Neither is adopted.

### Stops, undercounts and matches the shot tracking missed (`live/coverage.py`)
- **Stops**: a robot standing still ≥ 15 s in teleop. `stops` lists the longest one of each verified match that had one
  (`m`, seconds `s`, match clock `t0`, `shots` during it), `stops_of` = verified matches looked at. `corroborated` says
  whether the alliance also scored < 85 % of its expected (null without an expectation); it is a label, not a condition.
- **Dead** = one stop ≥ 30 s with no shot and no intake. `null` when the match's shots were not tracked or the robot was
  hardly seen. The same rule fills `m/<key>.json` and `t/<team>.json` `analytics.reliability.{stops, dead}`.
- **Undercounts**: when every match that can be compared with TBA was an undercount, `made_pm` is `{v, lower_bound: true,
  tier: "grey", n}` ("at least") instead of null. `acc` is then the share of the shots that were credited, grey, with
  `undercount: true`: it is not a lower bound.
- **Shots tracked**: a match where under 10 % of the official FUEL was seen (`fuel_seen_share`, event.json `matches[]`)
  does not count towards cycles (`cycles_n = {n, of}`) or a robot's job while its hub is off. `matches[].id_low` = the
  lowest robot ID confidence of the match.

### Round 3 changes (agent S)
- **Reconciliation gate** (`coverage.reconcile`): human-player credit capped at TBA − credited robots; `gate` = `ok` | `under`
  (> 20 % of the alliance FUEL uncredited) | `over` (robots > 120 % of TBA) | `no_tba` (`RECON_GATE` env, default 0.2). Team
  FUEL stats (made/match, accuracy, auto, pts/active-min in spec sheets and `scout.json`) use only `ok` results; `made_pm.n`
  is the reconciled count and `made_pm.gates` / `video.fuel_gate` the tally. No more "≥" flags; `no_reconciled` when nothing passes.
- `video.def_matches`, `def_secs` added. "video higher" = reconciled FUEL ≥ 1.15 × EPA FUEL + 8 (n ≥ 2).
- **Replay**: `python -m live.scouting DATA EV --snapshots` (or `--asof TS`) writes `scout/<ts>.json` + `scout/index.json` (verified
  matches played ≤ ts, dashboard snapshot ≤ ts; rank/OPR as of then). `goals --asof` / `--selection-snapshots` read them for pitch facts.
- **Goal block** `awards`: `{headline, p_no_awards, p_with_awards, p_if_impact_or_ei, p_we_win_award, contender, note}`. `p_goal`
  (headline) = P(goal | we win no award at remaining events) unless env `DASH_AWARD_CONTENDER=1`. Rookie All-Star only to first-year
  rookies. `value.matches` and `value.events` use the same conditioning. rankings `teams[].district.p_dcmp` = headline for us,
  with-awards for others (better calibrated event-wide); `p_dcmp_with_awards` for all.
- **selection.json**: `us.p_dcmp` (no awards) + `us.p_dcmp_with_awards`; outcomes' `p_dcmp` condition on no award (agree with the
  need grid) and carry `needs` (grid cell); `us.captains[]` = per-captain re-simulation
  `{captain, n, p_captain, seed_mode, alt: [{team, p}] (their next best), take: {p_win, p_final, p_dcmp}, next: {...}, delta_win, delta_dcmp}`
  (draft + playoffs + points re-run with C's first pick forced to us vs forbidden, common random numbers, only sims where C captains
  and we are available); pitches get `resim`, `fit` (lanes, auto, on-the-move, defended retention, defense played). `draft` (client
  re-draft sample) removed.

## Match plans (`matchplan.py` + `behavior.py`)
`python -m live.strategy.matchplan DATA_DIR EVENT` (the worker calls `matchplan.build` after `goals.site_build`; ~2 s for
74 matches, per-file extraction cached by mtime) writes `api/<ev>/mp/<match>.json` and `mp/index.json`, and adds `video`
and `mp` to every `schedule.json` row. Contract: `.work/redesign/CONTRACT.md` (field frame in metres, blue wall x=0).
Rules: predictions use only tracked matches that started before the match; a robot's collection / cycle / transition /
auto path are conditioned on the driver STATION it plays from (else the station's side if the event shows a clear one,
else all its matches, said in `basis`); never mirrored; partner matches (>= 2 earlier together) weigh x2; < 2 tracked
matches or no auto path -> `enough: false` + `why` (alliance `missing[]`; predicted numbers then use event averages and
carry `pred.partial`). At 2026wasam the station does NOT determine the start side (55-75 % either way), so the side
fallback rarely applies. Inactive-hub job per match: defense (defense episode / >= 4 s) > robber (>= 2 opp-zone intakes
or >= 25 % opp-zone time) > ferry_neutral (>= 3 neutral-zone passes) > collect. Intake recall is about 45 %, so cycle
counts are floors. Predictions: robot per-period made FUEL x (TBA / video ratio over earlier matches) + tower from TBA
levels + mean fouls; shifts weighted by P(win auto) (the auto loser is active in shifts 1 and 3); range is a calibrated 80 % band.

**Stand-ins (a robot with `enough: false`).** Numbers: its Statbotics EPA as of the match start (`epa.sb_asof`: auto points ->
`auto.pts`, teleop points spread over transition / shifts / endgame with the event's shape, a shift counting half; endgame
points -> tower; a pre-event EPA with only a total is split 25/60/15 and says so) marked `stand_in: true`,
`stand_in_src: "statbotics"`, `basis` "Statbotics EPA (no tracked matches here)"; else the event average
(`stand_in_src: "event_average"`); else nothing. Statbotics is fetched once per build with 6 s timeouts through
`epa.cached_get` (1 h cache, the stale cache when the API errors; none -> event average, never an exception), no `statbotics`
pip package. Alliance predictions with stand-ins keep `enough: false` + `missing[]` (yellow) and say in `pred.partial` how
many robots use which source. Start spot chain: its own history -> the station's usual spot at this event (`start.stand_in`)
-> a DEFAULT spot by station from the driver's view (`start.stand_in` + `start.default`, `basis` "default spot for station 1
(left trench): no starts seen yet"): station 1 left trench, 2 middle, 3 right trench, x = 3.5 (blue) / 13.04 (red) (inside the
alliance zone, ends at 4.028 / 12.513; 2026wasam's tracked starts sit at x 3.4-3.5 / 13.2), y = 0.75 / 4.03 / 7.32 for red
(driver faces -x, left = low y) and mirrored for blue (`matchplan.default_spot`; trench lanes are y 0..1.19 and 6.88..8.07 in
`live/field/rebuilt_rules.json`). Every robot also has `station` (1-3) and `ds.xy`, its driver station on its alliance wall
(x = 0 blue / 16.541 red, y = 4.03 +/- 2.0 m, an assumed layout; station 1 on the driver's left).

### Play-through timelines (`timeline.py`, owner request 2026-10-24)
`robots[].timeline`, `tele.cycles_per_shift`, `tele.path_heat`, `actual.timeline` and `mp/index.json calib.timeline`
(contract: `.work/redesign/CONTRACT2.md`). `behavior.extract` now also keeps, per robot, a 1 Hz canonical track `tl`
(161x2, NaN = unobserved, obs/conf gated), first-of-kind events `ev` (first_pickup, first_score + spot, first_defense from
the defense episodes, cross_neutral, climb) and hub-shot `bursts` per period (a burst starts after a > 3 s gap).
`timeline.team_timeline(hist, station, partners, smap, al, prior=...)` builds a prediction from the SAME conditioned
matches as `behavior.select` (station, partners x2): (1) a Viterbi route through the weighted, time-binned density of those
tracks (0.75 m cells, steps <= 3.8 m/s) with the event's other robots of that station added as a prior of total weight
kappa=4 matches; (2) blended 50/50 with the per-second median of the team's dominant cluster (tracks that move like the
medoid, so a left/right team is never averaged into the middle); (3) the typical first-score spot pulled in at the typical
first-score time; (4) smoothed and speed-limited (forward/backward clamp), so every step is physically possible. Events
carry the weighted-median time, `p` (share of matches that had it, only >= 0.25 kept) and `sd_t`; `spread` is the
weighted-median distance of the real tracks from the path (+-2 s). `cycles_per_shift` = bursts per period from all earlier
matches (shifts only where the hub was active); `path_heat` = line density of the collect->shoot cycle segments in a
0.25 m field-frame grid, blurred and normalised to 1. Results are cached per process in `matchplan._TLC` (first build of an
event ~30-45 s, then only new matches). Accuracy is measured leave-future-out by `tools/eval_timeline.py` (tune:
2026wasam + earliest 20 2026wamil; report: later 2026wamil; log in `.work/redesign/timeline-eval.md`); the same errors
are computed in every build into `calib.timeline` (pos_err_m, by_phase, zone_hit, first_score_t_err_s,
cycles_per_shift_mae, baseline_stay_pos_err_m). Honest reading: a single believable path cannot know the phase of a
cycle loop, so per-second position error is ~4 m (stay-at-start 4.6, event-station median 3.7 but that is a smear
between lanes: it is 1.2 m from the real route, the model 0.7 m); event times (4 s) and cycles per shift (MAE 0.72 vs 0.81
event average) are the reliable parts. Versions v1..v7 are in `timeline.OPTS`; `VERSION` is the one shipped.
