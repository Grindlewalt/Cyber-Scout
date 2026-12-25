# The strategy package: commands and file formats

How the models work and why is in [docs/guide/strategy.md](../../docs/guide/strategy.md). This page is the reference for people who read or
write the files. `dashboard.json` has its own page: [DASHBOARD.md](DASHBOARD.md).

Plain numpy and scipy. The worker runs all of it after every site build.

## Commands

From the repository root. `DATA` is the server's data folder or a copy of it: it needs `tba/event__<event>__matches.json` and
`site/api/<event>/{m,t}/*.json`. Every command has `--help`, except `matchplan`.

```sh
python -m live.strategy.dashboard DATA EVENT [--team frc4911] [--asof TIME] [--out FILE]   # print or write one dashboard
python -m live.strategy.dashboard DATA EVENT --site [--snapshots --only-missing]           # the site's files
python -m live.strategy.goals     DATA EVENT [--goal DCMP|Worlds|rank:N] [--asof TIME] [--out-dir DIR] [--offline]
python -m live.strategy.goals     DATA EVENT --goal-only                                   # print the season odds
python -m live.strategy.goals     DATA EVENT --selection-snapshots [--all]                 # selection/<time>.json
python -m live.strategy.matchplan DATA EVENT [--team frc4911]                              # mp/
python -m live.scouting           DATA EVENT [--snapshots | --asof TIME]                   # spec/, defense.json, scout.json
python -m live.strategy.preview   DATA qm15 [--event EVENT] [--asof prior|all]             # one match in depth
python -m live.strategy.backtest  DATA [--event EVENT] [--out FILE]                        # how good are the predictions?
```

`goals` needs `TBA_KEY` for district data, unless `--offline`. `--epa-prior none|cache|fetch` of `preview` and `backtest` says whether
the pre-event EPA may be read from the cache (default) or asked for.

`--team` is needed only for another team than the one set in the app.

Conventions everywhere: a team is `"frc4911"`, and its `number` is a number, or the text `"9990B"` for a team with a letter. A time is unix
seconds. Field positions are metres in TBA's frame: x = 0 is the blue wall, x = 16.54 the red one, y goes from 0 to 8.07. The periods are
`auto`, `transition`, `shift1` to `shift4` and `endgame`.

## `scout.json`: every team, one source

Written by `live/scouting.py`. Teams, team pages, Compare, Picklist and the pitch cards all read it, so they say the same number.

```jsonc
{ "schema": "cyber-scout/scout@1", "event", "generated", "asof", "dash_generated", "quals_played",
  "verified_matches": [keys in order], "last_verified",
  "policy": {"verified_conf", "show_n", "shrink_matches", "acc_prior_shots", "lower_bound_unattributed"},
  "event_stats": {"made_pm_mean", "acc", "auto_made_mean", "cycle_median", "tower_pts_max", "climb_matters", "any_climb"},
  "teams": [{ "team", "number", "nickname", "rank",
    "coverage": {"n", "keys", "last", "of", "tier": "fact|grey|none", "label"},       // tracked matches we trust, out of those played
    "rating": {"blend", "sd", "auto", "teleop", "endgame", "epa", "epa_source", "opr", "video_weight", "record", "p_top8"} | null,
    "climb": {"n", "levels": {"0": matches, "1": ...}, "rate", "pts_mean", "auto_l1_rate", "keys"} | null,        // from TBA
    "video": VIDEO | null,
    "flags": [{"k": "auto_not_tracked|video_higher|video_lower|no_reconciled", "text"}],
    "trend": {"tba": {"last_n", "last", "before", "diff", "ci", "verdict": "up|down|flat"} | null,
              "blend": [[time, rating, sd, epa], ...] | null} }] }
```

`VIDEO`. A number is `{v, raw, n, tier}`. Show `v`. For `made_pm`, `acc` and `auto_made` it is pulled toward the event's average, more so with few
matches; `raw` is not.

| field | what |
|---|---|
| `made_pm` | FUEL made per match. Only from matches whose tracked FUEL adds up (`gate: "ok"`); `n` counts those. `gates` counts all, `per_match` is `[{m, made, scaled, gate, un}]` |
| `made_pm.lower_bound` | true when every match that could be compared was an undercount: read "at least", `tier` is then `grey` |
| `fuel_gate` | the same tally as `gates` |
| `acc` | share of shots that went in, with `made` and `shots`. `undercount: true` when it rests on undercounted matches; it is then not a lower bound |
| `auto_made` | FUEL made in auto; null when it contradicts TBA |
| `cycle_s`, `fire`, `hopper`, `pts_active_min`, `speed_p95` | seconds per cycle, shots per second in a volley, FUEL in a big volley (`raw`: the biggest), points per minute of active hub, top speed in m/s |
| `trench`, `on_move` | shares, 0 to 1 |
| `stops`, `stops_of`, `stops_text` | standing still for 15 s or longer: the longest stop of each match `[{m, s, t0, corroborated, shots, dead}]`, matches looked at, one sentence |
| `dead` | `{v: share of matches, n}`, null under 3 matches; a match is dead when one stop lasted 30 s with no shot and no pickup |
| `def_played`, `def_received`, `def_matches`, `def_secs` | defense episodes played and received, matches with defense played, seconds of it |
| `def_denied_pm` | `{v, n, tested, sig}`: FUEL its defense took away per match |

The gate compares the FUEL credited to an alliance's robots, plus the human player, with TBA's count: `ok`, `under` (over 20 % not
credited), `over` (robots over 120 % of TBA) or `no_tba`. The limit is `RECON_GATE`.

`scout/<time>.json` is the same as of then, `scout/index.json` lists the times.

## `defense.json`: `teams[]` and `teams_meta`

Use `significant` before you call a team's number measured. Otherwise use `teams_meta.event`, and call it an assumption.
Every `ratio` in `targets` and `defenders` (and in the spec sheets) is on the same scale as `est`: divided by `teams_meta.placebo_ratio`, so all pages say one number.

```jsonc
"teams": [{ "team",
  "retention"?: {"est", "lo", "hi",            // share of its scoring it keeps while defended, compared with undefended stretches; 90 %
                 "lo_adj", "hi_adj",           // wider interval, corrected for looking at many teams
                 "n_episodes", "n_testable", "n_eff", "p", "q", "significant"},
  "as_defender"?: {same fields} }],            // what robots keep while this team defends them
"teams_meta": {"event": {"est", "lo", "hi", "n_testable", "n_eff"}, "placebo_ratio", "placebo_ci", "placebo_windows",
               "alpha", "tests", "discoveries", "adj_level", "min_testable_episodes"}
```

## `rankings.json`

```jsonc
{ "schema": "cyber-scout/goals@1", "kind": "rankings", "generated", "event", "team", "asof", "quals_played", "quals_total",
  "district": "2026pnw" | null, "notes",
  "bonus_need": {"energized" | "supercharged" | "traversal": {"need", "need_basis": "assumed|results"}},     // see DASHBOARD.md
  "teams": [{ "team", "number", "nickname", "rank", "rp", "rs", "matches_played", "record",
              "projection": {"rank_mean", "rank_p10", "rank_p90", "p_top8", "p_top4", "p_first", "rp_mean", "rs_mean", "rp_now",
                             "matches_played", "matches_total"} | null,
              "district": {"current", "projected", "p10", "p90", "p_dcmp", "p_dcmp_with_awards"} | null }],
  "goal": null | {
    "goal": "DCMP", "team", "district", "p_goal", "p_goal_ci",      // p_goal: if we win no award at the events still to come
    "awards": {"headline", "p_no_awards", "p_with_awards", "p_if_impact_or_ei", "p_we_win_award", "contender", "note"},
    "current_points", "projected_points": {"mean", "p10", "p90"},
    "cutoff": {"now", "projected": {"mean", "p10", "p50", "p90"}},
    "points_needed": {"p50" | "p80" | "p95": {"final_points", "still_needed"}}, "points_still_needed",
    "dcmp": {"capacity", "points_slots_mean", "award_prequalified_now", "is_prequalified"},
    "events": [{"event", "name", "start_date", "status": "done|live|future", "counts",
                "points": number | {"mean", "p10", "p90", "rank_mean"}}],
    "value": {"baseline", "matches": [{"key", "label", "time", "p_if_win", "p_if_loss", "delta"}],
              "events": [{"event", "by_points": [{"outcome", "points", "p_goal"}], "by_rank": [{"outcome", "p_goal", "share"}]}]},
    "model", "p_dcmp"? } }                                          // p_dcmp: only when the goal is Worlds
```

`p_dcmp` of our own team is without awards, of other teams with random awards; `p_dcmp_with_awards` is with awards for everyone.
`DASH_AWARD_CONTENDER=1` puts the number with awards first. Events outside a district have no `district` and no `goal`.

## `schedule.json`

```jsonc
{ "schema": "cyber-scout/goals@1", "kind": "schedule", "event", "team", "asof",
  "matches": [{ "key", "label", "short", "comp_level", "time", "played", "red": [3 teams], "blue": [3 teams], "us": "red|blue" | null,
    "analyze_url", "mp",                                                            // mp: this match has a plan file
    "video": {"youtube", "stream", "local", "clip"},
    "result": {"red", "blue", "winner", "rp": {"red", "blue"}, "bonus": {"red", "blue"}},      // played
    "pred": {"p_red", "score": {"red", "blue"}, "rp"?: {"red", "blue"}},                       // still to come
    "breakdown": {"win_prob", "p_win_auto", "score", "fouls", "summary",                       // still to come, our matches only
                  "periods": [{"period", "label", "ours", "theirs", "delta", "tower", "p_ours_ahead", "our_active_p", "their_active_p",
                               "ours_if_won_auto", "ours_if_lost_auto", "theirs_if_won_auto", "theirs_if_lost_auto"}]} }] }
```

Our matches use the same simulation as the dashboard's plan. Auto includes the auto tower, endgame the climb, FUEL points the human player.

## `selection.json`

```jsonc
{ "schema": "cyber-scout/selection@1", "event", "team", "asof", "sims", "generated", "quals_played", "quals_total",
  "status": "projected" | "fixed" | "done" | "unavailable",          // fixed: alliances are known; done: only actual and actual_us follow
  "actual": [{"seed", "name", "picks", "status", "points": {team: points}}],
  "actual_us": {"team", "event_points", "seed", "role", "p_dcmp"},
  "model": {"draft", "playoffs"},
  "teams": [{"team", "number", "nickname", "rank_mean", "rank_p10", "rank_p90", "p_captain", "p_r1", "p_r2", "p_selected",
             "rating", "rating_sd", "p_dcmp", "likely_captain"?: {"team", "p"}}],
  "seeds": [{"seed", "captain": [{"team", "p"}], "first_pick": [{"team", "p"}],
             "playoffs": {"win", "finalist", "top 4 (13)", "top 6 (7)", "out early"}}],
  "us": {"team", "rank_mean", "p_captain", "p_r1", "p_r2", "p_unpicked", "p_dcmp", "p_dcmp_with_awards",
         "outcomes": [{"seed", "role", "share", "n", "event_points", "p_dcmp", "playoffs", "needs"?}],     // p_dcmp null under 15 runs
         "by_role": {role: {"share", "p_dcmp", "n"}},
         "picked_by": [{"captain", "seed", "role", "p", "slots": [{"seed", "role", "p"}]}],
         "need": {"final_points", "current_points", "need_here", "qual_points_median", "text", "note",
                  "grid": [{"seed", "captain" | "first pick" | "second pick": {"result", "points", "p_result"?}}]} | null,
         "captains": [{"captain", "n", "p_captain", "seed_mode", "alt": [{"team", "p"}], "take": {"p_win", "p_final", "p_dcmp"},
                       "next": {same}, "delta_win", "delta_dcmp"}],  // this captain takes us, or its next best instead
         "pitches": [{"captain", "nickname", "seed", "role", "p", "captain_rating", "lacks", "we_bring", "pitch", "evidence",
                      "resim"?, "fit"?}]} }
```

`selection/<time>.json` is the same as of then, `selection/index.json` lists the times.

## `mp/`: match plans

One file per match with known teams. **Predictions use only matches that started before this one**, so a finished event shows honestly how
good they were.

```jsonc
// mp/index.json
{ "v": 1, "generated", "matches": [{"key", "short", "time", "played", "enough": {"red", "blue"}, "tracked", "video"}],
  "calib": {"n", "start_side_hit", "role_hit", "auto_fuel_mae", "alliance_score_mae", "score_range_cover", "win_hit",   // measured here
            "n_robots_start", "n_robots_role", "timeline": {"version", "pos_err_m", "zone_hit", "first_score_t_err_s", ...}} }

// mp/<match>.json
{ "v": 1, "key", "short", "label", "time", "played", "us", "as_of", "tracked", "video": {"youtube", "stream", "local", "clip"},
  "alliances": {"red" | "blue": {
    "teams", "enough", "missing": [teams with too little video],
    "pred": {"score": {"mean", "lo", "hi"}, "auto": {"mean", "lo", "hi"}, "win_p", "fouls", "partial"?,         // lo..hi: about 80 %
             "periods": [{"period", "label", "mean", "active_p"?}]},
    "actual": {"score", "auto", "periods": [{"period", "pts"}], "rp", "won"} | null }},
  "robots": [{ "team", "alliance", "station": 1..3, "ds": {"xy"}, "n_video", "enough", "why",
    "start": {"xy", "side": "L|C|R" (its own drivers' left, centre, right), "n", "basis", "stand_in"?, "default"?},
    "auto": {"path": [[x, y]], "n", "pts": {"mean", "sd"}, "fuel": {"mean", "sd"}, "routine", "basis"},
    "tele": {"transition": {"path", "scores_p", "n", "basis"},
             "cycle": {"path", "per_min", "per_min_n", "collect": {"xy", "spread_m"}, "heat": GRID, "n", "basis"},
             "inactive": {"role": "defense|ferry_neutral|robber|collect", "p": {role: share}, "n", "unclear", "basis"},
             "cycles_per_shift": {period: {"mean", "sd", "n"}}, "cycles_n": {"n", "of"}, "path_heat": GRID},
    "partners": [...],
    "timeline": {"dt": 1.0, "xy": [161 points], "spread": [metres], "phases": [{"phase", "t0", "t1"}],
                 "events": [{"t", "kind", "p", "sd_t", "xy"}], "basis"},
    "actual": {"start", "auto", "transition", "inactive", "collect", "timeline"} | null }] }
// GRID = {"cell": metres, "nx", "ny", "cells": [[column, row, 0..1]]}
```

- `basis` says in words what a prediction rests on. Show it.
- `enough: false` means fewer than two tracked matches, or no auto path. The numbers are then stand-ins (`stand_in: true`): the team's
  Statbotics EPA (`stand_in_src: "statbotics"`) or the event's average (`"event_average"`), and `pred.partial` says how many robots that concerns.
- Pickups are often missed, so cycle counts are "at least".
- `timeline` is one believable match, not a forecast of where a robot will be at second 74. Its event times and cycles per shift are the
  useful part; `calib.timeline` has the errors.

## `preview` output

`cyber-scout/strategy-preview@1`, printed by the `preview` command and used inside the dashboard for the key factors: `prediction`,
`alliances` (score, FUEL by period), `robots[6]` (role, expected FUEL, zones, auto, climb, defended, data quality) and `key_factors`.
A team number there is `{v, sd, n_eff, event, prior_only}`: with `prior_only` there is no trusted data and `v` is just the event's
value, so show it greyed out.
