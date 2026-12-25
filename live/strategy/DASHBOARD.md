# `dashboard.json`: fields

Written by `live/strategy/dashboard.py`, read by the Dashboard, match pages and team pages. What the numbers mean and how they are made is in
[docs/guide/strategy.md](../../docs/guide/strategy.md#8-the-dashboard-and-the-plan-of-a-match).

| file in `api/<event>/` | what |
|---|---|
| `dashboard.json` | our team's view |
| `dashboard.<team>.json` | the same for that team; others only with `--teams 4911,2046` or `--teams all` |
| `dash/<time>.json` | the view at every half hour of the event, for looking back |
| `dash/index.json` | `[{"ts", "label", "quals_played"}]`, oldest first |

Our team is the one in Admin → Settings, else `DASH_TEAM`.

## Rules

- Times are unix seconds. Odds and shares are 0 to 1. `lo` and `hi` are the 10th and 90th percentile.
- **Whose view.** `win_prob`, `p_win_auto` and `margin_mean` are for the alliance of `team`. `prediction.score` is by colour; use
  `alliance` to find ours.
- **As of.** With `asof` set, only results posted before that time count, and video counts from 10 minutes after the match was posted. `null` means
  everything counts.
- One simulation per match: win chance, score, periods and ranking-point odds of a match come from the same run, also in `schedule.json`.
- `basis` is `"measured"` or `"assumption"`. Keep it on screen. Defense counts as measured only when the defense library's test says so.
- `null` means unknown. Hide it, don't show 0.

## Fields

```jsonc
{ "schema": "cyber-scout/dashboard@1", "generated",
  "event": {"key", "name", "short_name", "start", "end", "start_date", "end_date", "timezone", "now", "asof",
            "quals_played", "quals_total", "playoffs"},
  "team": "frc4911",
  "phase": "quals" | "selection" | "playoffs" | "out" | "done",
  "plans": [PLAN],                               // one for each match of ours still to come, in order
  "next_match": PLAN | null,                     // the first of them
  "next_playoff": null | {"set", "label", "time", "feeders": ["winner of playoff 8"],      // while our opponent is not known
                          "candidates": [{"alliance", "teams"}]},
  "last_match": null | {"key", "short", "time", "won", "tie", "ours", "theirs", "expected": {"ours", "theirs"}, "lines": [sentences]},

  "ratings": [{                                  // every team, by rank
    "team", "number", "nickname", "rank", "record", "rp", "matches_played",
    "blend": {"total", "auto", "teleop", "endgame", "sd"},                                 // "Our rating"; sd is one standard deviation
    "epa": {"total", "auto", "teleop", "endgame", "source": "statbotics" | "local"},
    "disagree": {"diff", "flag"},                                                          // our rating minus EPA; flag: worth a look
    "weights": {"prior", "tba", "video"}, "video_weight",                                  // where our rating comes from; adds up to 1
    "prior_source": "epa-local" | "epa-statbotics" | "event-mean", "prior_events",
    "coverage": {"n", "of", "keys", "last", "tier": "fact|grey|none", "label"}, "video_matches",
    "id_conf",                                                                             // not shown
    "projection": {"rank_mean", "rank_p10", "rank_p90", "p_top8", "p_top4", "p_first", "rp_mean", "rs_mean", "rp_now",
                   "matches_played", "matches_total"} }],                                  // rp_mean: total at the end; rs_mean: per match

  "our_team": {"team", "blend", "projection",
    "levers": [{"name", "desc", "unit": "s|frac|balls/s|balls|fuel", "lower_better",       // where we could gain most
                "ours", "event_best", "event_best_team", "event_median", "gap", "gap_z", "gap_pts", "gap_pts_median",
                "percentile", "n_teams", "n_eff", "basis", "gap_rank"}],                   // 1 = biggest gap; null without video of us
    "trend": [{"match", "short", "time", "blend_total", "blend_sd", "fuel_made", "alliance_fuel", "won"}]},   // fuel_made: trusted video only

  "schedule": [{"key", "label", "short", "comp_level", "time", "played", "alliance", "partners", "opponents", "analyze_url",
                "win_prob",                                                                // of played matches: what we said before
                "result": null | {"red", "blue", "won", "tie", "rp", "rp_them", "bonus", "bonus_them"},
                "bonus_probs", "bonus_probs_them"}],

  "model": {"backtest_asof": {"n", "through", "asof", "min_n", "what", "n_with_video",     // how good we were at this event
                              "brier": {"blend", "no_video", "epa", "coin"}, "accuracy": {"blend", "epa"},
                              "blend_minus_epa": {"mean", "ci90"}, "video_increment": {"mean", "ci90"},
                              "auto_bias_recent": null | {"mean", "n_alliances", "from", "to"},   // null before 5 quals: no trend yet
                              "rp": null | {bonus: {"n", "said", "got", "off"}, "text"}},  // alliances, sum of our odds, how many earned it
            "bonus_need": NEED,                                                            // also in rankings.json
            "backtest",                                                                    // an old fixed reference, not shown
            "epa_source", "n_matches_used", "video_matches_used", "sims", "notes", "build_s"} }
```

`NEED` = `{bonus: {"need", "need_basis"}}`: what a bonus RP takes at this event (`rank.bonus_need`). `need_basis` is `"assumed"` (the rules table for the event's
level, or what the results so far allow) until posted quals settle it (`"results"`). Pages show this number and never write one themselves.

### `PLAN`

```jsonc
{ "key", "label", "short", "time", "start_est",                  // start_est: TBA's estimate of the real start
  "alliance": "red" | "blue", "partners", "opponents", "teams": {"red", "blue"},
  "as_of": {"ts", "asof", "quals_played", "quals_total", "last_result"},

  "prediction": {"win_prob", "win_prob_epa", "models_disagree",  // models_disagree: 15 points apart or more, as shown
    "score": {"red": {"mean", "lo", "hi"}, "blue"}, "margin_mean",
    "p_win_auto", "win_prob_if_auto_won", "win_prob_if_auto_lost", "schedule_value_fuel": {"mean", "sd"},
    "periods": [{"k": "auto|transition|s1..s4|endgame", "ours", "theirs", "our_active_p"}], "periods_unit": "points",
    "fouls": {"ours", "theirs"},                                 // periods and fouls add up to the score
    "rp": {"us" | "them": {"win", "energized", "supercharged", "traversal", "rp_mean", "fuel": {"mean", "lo", "hi"}}},
    "summary", "n_sims"},

  "queue": {                                                     // what the drive team needs, in short sentences ("text")
    "mode": "win" | "goal",                                      // goal: the match is all but decided and a bonus point is in reach (20 % or more)
    "lever": null | {"bonus", "need", "need_basis", "needed", "unit", "expected", "lo", "hi", "p", "text"},      // needed = need
    "win_prob", "win_prob_epa", "models_disagree",
    "auto": {"p_win_auto", "our_expected", "their_expected", "if_won" | "if_lost": {"our_active", "defend_in", "win_prob"},
             "history": {team: [{"match", "alliance_auto"}]}, "history_alliance_avg": {"us", "them"},
             "recent_bias": null | AUTO_BIAS, "caution"?, "text"},                             // = model.backtest_asof.auto_bias_recent
    "defend": null | {"target", "defender", "when", "when_alt", "where": {"zone_ours", "share", "field": [u, v]} | null,
                      "denied_fuel", "basis", "coverage", "strength": "order" | "option" | "skip", "skip_note"?, "goal_note"?, "alt"?, "text"},
    "defenders": {"teams": [{"team", "n_video", "n_defended", "matches", "avg_defense_s", "tier", "label"}], "likely",
                  // measured: defense was seen on video at this event (significant: and it is more than chance); false: our rule of thumb, no lo / hi / n
                  "effect": {"retained", "measured", "lo", "hi", "significant", "placebo", "n", "source": "library" | "video" | "rule of thumb", "text"},
                  "if_defended"?: {"defender", "target", "fuel_lost", "win_prob", "drop", "basis"}, "ignores"?, "text"},
    "rp": {"us", "them", "shown", "hidden", "hidden_why", "need": NEED},
    "fouls": {"teams": [{"team", "side", "avg_given", "n"}], "event_avg", "flag", "text", "note"}},

  "plan": {                                                      // the details behind it
    "defend": [{"target", "top_scorer", "when", "when_alt", "p_when", "where": {"zone", "zone_ours", "share", "xy"} | null,
                "expected_gain_fuel", "active_fuel", "rate_retained", "basis", "why"}],                 // best first
    "suggested_defender": {"team", "why", "basis",
                           "candidates": [{"team", "passes_per_min", "feed_cost_fuel", "expected_fuel", "defense_s"}]},
    "auto": {"our_expected", "their_expected", "p_win_auto", "note",
             "matchups": [{"team", "alliance", "station", "likely_routine", "routine_id", "p", "expected_fuel", "note"}]},
    "endgame": [{"team", "alliance", "p_climb": {"L1", "L2", "L3"}, "p_any", "auto_l1", "n_obs", "expected_pts"}],
    "key_factors": [{"kind", "weight", "text", "team"?, "alliance"?}]},

  "watch": [{"team", "fuel", "share", "periods", "where", "basis", "text"}],                            // opponents, most dangerous first
  "robots": {team: {"fuel", "fuel_sd", "zone", "start": START, "hub_off": {"text", "n", "unclear"}, "stops"}} }
// START = {"text": "our left|centre|our right|no usual spot|no starts seen yet", "n": matches at that spot, "of": starts the video saw,
//          "left", "centre", "right", "station": null | {"no": 1..3, "left", "centre", "right", "of"}}
// Every side as seen from OUR driver station, the opponents' too. station: only the starts from this match's driver station. A start counts
// when the video saw the robot in its own end within 3 s of the start (live/coverage.py start_xy, start_spot); t/<team>.json "starts" lists
// the same ones per match, from the team's own seat: [{"match", "short", "spot": "left|centre|right"}].
```

- `when` holds the opponent's most likely active shifts (`shift1` to `shift4`), which are ours to defend in.
- Places in words are seen from our driver station. `field` is `[u, v]`: u 0 is our left and 1 our right, v 0 our wall and 1 theirs. `xy` is
  metres in TBA's frame.
- The simulator has no defense in it. `if_defended` says what a robot that only defends our top scorer would do to the win chance.
