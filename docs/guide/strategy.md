# Strategy: ratings, predictions, selection, defense

Everything that happens after a match is tracked: how strong each team is, who wins, what to do in our next match, whom to pick. It is
plain numpy and scipy, runs on the server at the end of every site build, and ends up as JSON files the app reads.

1. [What runs, and in what order](#1-what-runs-and-in-what-order)
2. [What goes in](#2-what-goes-in)
3. [Our rating: the robot model](#3-our-rating-the-robot-model)
4. [EPA](#4-epa)
5. [Simulating a match](#5-simulating-a-match)
6. [Ranking points](#6-ranking-points)
7. [Is it any good? Backtests](#7-is-it-any-good-backtests)
8. [The dashboard and the plan of a match](#8-the-dashboard-and-the-plan-of-a-match)
9. [Match plans: what each robot will do](#9-match-plans-what-each-robot-will-do)
10. [District points, season goal, selection](#10-district-points-season-goal-selection)
11. [Which video numbers are shown](#11-which-video-numbers-are-shown)
12. [The defense library](#12-the-defense-library)
13. [Running it by hand](#13-running-it-by-hand)
14. [Things to know](#14-things-to-know)

| file | job |
|---|---|
| [`data.py`](../../live/strategy/data.py) | reads TBA results and tracked matches into records |
| [`model.py`](../../live/strategy/model.py) | the robot model |
| [`epa.py`](../../live/strategy/epa.py) | EPA from earlier events; TBA and Statbotics requests and their cache |
| [`sim.py`](../../live/strategy/sim.py) | the match simulator |
| [`rank.py`](../../live/strategy/rank.py) | ranking points, tiebreakers, rank projection |
| [`baselines.py`](../../live/strategy/baselines.py), [`backtest.py`](../../live/strategy/backtest.py) | OPR and EPA as yardsticks, and the comparison |
| [`dashboard.py`](../../live/strategy/dashboard.py), [`matchday.py`](../../live/strategy/matchday.py) | `dashboard.json`: ratings, plans of our matches, the queue card |
| [`preview.py`](../../live/strategy/preview.py) | the key factors of a match in plain words |
| [`matchplan.py`](../../live/strategy/matchplan.py), [`behavior.py`](../../live/strategy/behavior.py), [`timeline.py`](../../live/strategy/timeline.py) | what each of the six robots will probably do |
| [`district.py`](../../live/strategy/district.py), [`goals.py`](../../live/strategy/goals.py) | district points, the season simulation, `rankings.json`, `schedule.json` |
| [`selection.py`](../../live/strategy/selection.py) | alliance selection |
| [`coverage.py`](../../live/coverage.py), [`scouting.py`](../../live/scouting.py) | which video numbers count; team sheets, defense library, `scout.json` |

The JSON fields are listed in [`live/strategy/README.md`](../../live/strategy/README.md) (match model, scout, season, match plans) and
[`live/strategy/DASHBOARD.md`](../../live/strategy/DASHBOARD.md) (dashboard).

---

## 1. What runs, and in what order

`build_site` in `worker.py`, after the event, match and team files are written:

| step | writes |
|---|---|
| 1. dashboard (own process) | `dashboard.json`, and `dash/<time>.json` for every 30 minutes of the event, for looking back |
| 2. `scouting.site_build_extra` | the team files again from verified matches only, `spec/`, `defense.json`, `defense_clips.json`, `scout.json` |
| 3. scout snapshots (own process) | `scout/<time>.json`, only those whose inputs changed |
| 4. `goals.site_build` | `rankings.json`, `schedule.json`, `selection.json` |
| 5. `matchplan.build` | `mp/<match>.json`, `mp/index.json` |
| 6. selection snapshots (own process) | `selection/<time>.json`, only missing ones |

Each step reads what earlier ones wrote. The dashboard is first, so its defense numbers come from the build before.

**Whose point of view.** The team number and season goal come from Admin → Settings. `DASH_TEAM` and `DASH_GOAL` are used only when they
aren't set there.

---

## 2. What goes in

**TBA**, one record per match: scores, FUEL per period, who won auto, every robot's climb level, fouls, ranking points.

**Video**, one record per tracked match:

* *Per alliance:* every made shot that counted. A shot belongs to a robot when we are at least 80 % sure who shot it (`CRED_CONF`); the rest goes into a pool
  "someone on this alliance". Human-player shots are separate.
* *Per robot:* shots, role, defense, auto path and so on, weighted by how sure we are of the robot (nothing up to 30 %, full from 80 %).

**The game's schedule.** FUEL is modelled in four parts: auto, transition, the alliance's two *active* shifts, endgame. The alliance that
wins auto has its hub off in shifts 1 and 3, the other one in 2 and 4.

---

## 3. Our rating: the robot model

"Our rating" is a robot's expected points per match. It comes from one statistical model per FUEL part ([`model.py`](../../live/strategy/model.py)):

```
robot in a match   x = average + (effect of winning auto) + how much better this team is + noise
TBA                alliance FUEL = human-player FUEL + x1 + x2 + x3
video              the robot's credited FUEL = x + error
```

Everything is solved together. A team we know little about is pulled toward the event's average, or toward what it did at earlier events
(section 4), so one lucky match doesn't make a star.

* **Noise and spread** between teams are estimated from the event itself. With fewer than six alliance results they come from earlier events or from fixed guesses (`DEFAULT_ALLIANCE`).
* **Climbs** come from TBA, with four matches' worth of the event's average mixed in (`CLIMB_K`).

### Video as careful evidence

The camera misses shots, so a low count proves nothing. Per alliance and part, video's credited FUEL is held against TBA's count:

| case | what the model learns |
|---|---|
| less than 80 % filmed, or no TBA count | nothing from video |
| within 20 % of TBA (`recon_tol`) | how the alliance's FUEL splits over its three robots |
| more than 20 % **under** TBA | only "at least this much", and only for a robot above its prediction |
| more than 20 % **over** TBA | nothing |

TBA's total is always respected; video only shares it out. `ratings[].weights` says how much of a rating comes from earlier events, TBA and video.

### The number on screen

`blend.total` = auto FUEL + climb in auto + teleop FUEL + endgame climb, in an average match (auto won half the time), with a third of the human
player's FUEL. `sd` is its uncertainty. Three ratings add up to about an alliance's score without fouls.

The model also keeps averages from video for each robot (seconds between volleys, accuracy, volley size, role, zones), pulled toward the
event's average with three matches' worth of weight (`SHRINK_K`).

---

## 4. EPA

[`epa.py`](../../live/strategy/epa.py) serves two purposes that must not be mixed up:

* **Before the event** (`pre_event_prior`): what we believed about each team. The model of section 3 is fitted, from TBA only, to each team's earlier events of
  the season, with extra uncertainty for the time in between. Teams without earlier events use Statbotics when it answers, else the event's average.
  Nothing from this event goes in.
* **For display**: the EPA beside our rating. It is Statbotics' own number when their API answers, otherwise a running EPA computed here in the same
  way. `epa.source` says which.

Answers are cached under `data/cache/`, and a failed request falls back to the cache.

---

## 5. Simulating a match

[`sim.py`](../../live/strategy/sim.py) plays a match thousands of times. Each time it draws every robot's strength from its uncertainty, then auto, who wins
auto, the shifts with the right hub active, climbs, and fouls as they happened at this event. Out come win chance, score range, FUEL per period and the
chance of each bonus.

Not in the model: defense, robots getting in each other's way, breakdowns beyond the ordinary spread, and which team causes fouls. What their
defense could change is worked out separately, on the queue card.

**One simulation per match.** Each of our matches is simulated by one function with one seed (`dashboard.simulate_plan`), for the dashboard and for the schedule,
so both show the same win chance.

---

## 6. Ranking points

[`rank.py`](../../live/strategy/rank.py), 2026 REBUILT, per alliance and qualification match:

| ranking points | for |
|---|---|
| 3 / 1 | win / tie |
| 1 ENERGIZED | FUEL counted: 100 at a regional, 240 at a district event, 360 at a district championship or the Championship |
| 1 SUPERCHARGED | FUEL counted: 360, at the championships 500 |
| 1 TRAVERSAL | at least 50 tower points |

**How much a bonus takes here** (`bonus_need`). It starts with the rule for the kind of event (an offseason event as a regional). Then the qualification
matches already posted decide: the value of the table they contradict least, or the lowest count that earned it when the organiser set another one.
`need_basis` is `results` once only one value fits, `assumed` before, and pages say *assumed*. No page has these numbers in its own code.

Teams are ranked by ranking points per match, then match points without fouls, auto FUEL, tower points. `project` simulates the rest of the schedule and
gives each team's likely rank and chance of top 8. A team's strength is drawn once per simulated event, so a strong draw carries through all its matches.

---

## 7. Is it any good? Backtests

The only fair test is predicting each match from the matches before it.

* **All the time:** `matchday.backtest_asof` does that for every played qualification match, with our rating, without video, and with EPA. `model.backtest_asof` in
  `dashboard.json` has the Brier scores (0 is perfect, 0.25 a coin flip), the accuracy, and how much video added with a 90 % interval. If that interval
  includes zero, video hasn't proven itself at this event. `rp` compares the bonus RP odds given before each match with how often the bonus came.
* **By hand:** `backtest.py` compares more methods (section 13).

`auto_bias_recent` is how far off the latest auto predictions were; the queue card warns from 5 FUEL on.

---

## 8. The dashboard and the plan of a match

`dashboard.json` answers "what do we do next":

* `ratings`: every team by rank, with our rating, EPA, how much video we have, and the rank projection.
* `next_match` and `plans`: a plan for each of our remaining matches.
* `our_team`: rating, projection, trend, and *levers*: where we are furthest from the best at the event, in points per match.
* `schedule`, `last_match`, `phase`, `next_playoff`, and `model` (section 7).

**A plan** has:

* `prediction`: win chance, scores with a range, win chance with auto won and lost, chances of the bonuses, points per period.
* `plan.defend`: per opponent, how much FUEL a defender would deny, when and where. *Denied* = its expected FUEL in its active shifts × (1 − what it keeps while
  defended) × 0.7 (`ENGAGE`, an assumption: a defender isn't on it all the time).
* `plan.suggested_defender`: the robot of ours that gives up the least, judged by its passing while our hub is off.
* `plan.auto`, `plan.endgame`, `plan.key_factors`; `watch` (their three robots, most dangerous first); `robots` (facts about all six).
* `queue`: the queue card, in short sentences.

| queue card | rule |
|---|---|
| play for a bonus instead of the win | win chance under 10 % or over 90 %, and a bonus RP that is at least 20 % likely (`BONUS_MIN`) |
| models disagree | our win chance and EPA's differ by 15 points or more |
| defender: *order* | the effect on this robot is measured; or at least 8 FUEL and 3 % of their score, at an event where defense was seen |
| defender: *option* | anything else from 5 FUEL |
| no full-time defender | under 5 FUEL, or when playing for a bonus |
| win chance on screen | in steps of 5 %, never beyond "<5%" and ">95%" |

**Measured or assumption.** What a robot keeps while defended is *measured* only when the defense library found a significant effect for that
robot (section 12). Otherwise the event's average is used, and the page says it is an assumption.

**Looking back.** `dash/<time>.json` is the same page as it stood at that time: a result counts from when TBA posted it, its video from ten minutes later.
Tracks and robot fixes are today's, though. `scout.json` is read as it stood then, and a defense library that knows later matches is left out.

---

## 9. Match plans: what each robot will do

`mp/<match>.json`, behind the field drawing of the match page. For each of the six robots: where it will probably start, its auto path, a typical
cycle, its job while its hub is off, and a second-by-second play-through. **Only matches played before this one are used**, so for a played match
prediction and reality can be compared honestly.

* [`behavior.py`](../../live/strategy/behavior.py) uses the robot's matches from the same driver station; failing that, from the same side, when that station
  clearly has one; else all of them. `basis` says which. Matches with today's partners count double once they have played two together. Paths are never mirrored.
* With fewer than two tracked matches (`MIN_MATCHES`) a robot has no plan, and `why` says so. Its job while the hub is off needs three (`MIN_OFF`).
* [`timeline.py`](../../live/strategy/timeline.py) gives *one plausible path*, not an average: a robot that goes left half the time and right half the time is never in the middle.
* `mp/index.json` says how well all this did at this event: start side, job, score range, position.

---

## 10. District points, season goal, selection

[`district.py`](../../live/strategy/district.py) knows the points: qualification rank; alliance selection (17 minus the seed for captain and first pick, the seed for
the second pick); playoffs 30 / 20 / 13 / 7; awards 10 / 8 / 8 / 5; everything ×3 at the district championship. How many teams a championship takes
isn't on TBA: known values are in `CAPACITY` and `WORLDS_SLOTS`, and `DCMP_CAPACITY` overrides the first.

[`goals.py`](../../live/strategy/goals.py) simulates the rest of the season: remaining matches, rankings, a draft where captains take the best robot left,
playoffs, awards. The goal is the district championship (`DCMP`), `Worlds`, or a district rank (`rank:N`). The headline chance is *without* winning
an award, because awards are drawn at random. `rankings.json` also says how much each remaining match moves the chance. Events outside a district get
rankings and schedule only.

[`selection.py`](../../live/strategy/selection.py) reads the same simulated seasons: who will be captain, who picks us, what each seed and role is worth, and what we
bring to each likely captain. For the likeliest captains the event is replayed with the same random numbers, once with us as their first pick and
once without; the difference is the argument to bring to their pit. Once the alliances are on TBA, they replace the draft.

These chances rest on an assumed draft and 800 simulated seasons. Small differences mean nothing.

---

## 11. Which video numbers are shown

One rule for every page ([`coverage.py`](../../live/coverage.py)):

1. A robot's match is **verified** when it was tracked by bumper numbers and we are at least 60 % sure it is that team (`VERIFIED_CONF`).
2. From three verified matches (`SHOW_N`) a number is shown as a fact. With one or two it is grey and names them. With none it isn't shown.
3. **FUEL per match** also needs video and TBA to agree. Per alliance, credited FUEL against the official count:

   | `gate` | when | then |
   |---|---|---|
   | `ok` | within 20 % (`RECON_GATE`) | counts, scaled to TBA |
   | `under` | more than 20 % not credited | left out |
   | `over` | more than 20 % too much | left out |
   | `no_tba` | no official count | left out |

   If *every* match of a team is `under`, its number is shown as "at least" (`lower_bound`).
4. A match in which the camera saw under 10 % of the official FUEL says nothing about anyone's cycles (`SHOTS_SEEN_MIN`).
5. **Stops:** standing still on the field for 15 s or more in teleop is listed. 30 s without a shot or a pickup counts as *dead*. Whether the
   alliance scored less as well is noted, not required.

`scout.json` is the one place the Teams list, team pages, compare, picklist and selection take these from. It has:

* `made_pm`, `acc`, `cycle_s` and more as `{v, raw, n, tier}`; `v` of FUEL and accuracy is pulled toward the event's average.
* `climb`, from TBA for every match.
* `trend`: the last four matches against the ones before, with a 90 % interval; "up" or "down" only when the interval says so.
* `flags`, such as `video_higher` (video saw clearly more than EPA expects). When video saw less, the text says to look at the replays, because low counts are usually missed shots.

**Team sheets** (`spec/<team>.json`): driving, scoring, auto routines, lanes, shot map, paths into each volley, defense played and received. Moments when a
robot wasn't seen or wasn't certain are left out.

---

## 12. The defense library

[`scouting.py`](../../live/scouting.py) looks for defense in every verified match and asks whether it did anything.

**An episode**: an opponent stays within 1.5 m of a robot that is in its scoring area, for at least 2 seconds. Breaks under a second are bridged, and the
same pair meeting again within 3 seconds is one episode. The kind is *pin*, *contact*, *shadow* or *zone-denial*.

**Did it work?** It is compared with the same robot, undefended, in stretches of the same length, in similar places and hub state. That gives what it would
have scored, with a range.

| verdict | when |
|---|---|
| success | at most half of what was expected, and unlikely by chance (p ≤ 0.10) |
| weak | less than expected, but it could be chance |
| no effect | at least what was expected |
| untestable | too little expected to say anything |
| tracking | the two robots overlap in the data: a tracking error |

**The check on ourselves.** Random undefended stretches are scored the same way. How often those "succeed" is the false-alarm rate, and every share of
scoring kept, in every table, is divided by their average.

**Per team**, as target and as defender, from three testable episodes on: how much scoring is kept, with a 90 % interval. It is `significant` only after
correcting for having tested every team. Often none is, and the app then says so instead of naming someone.

`defense.json` lists every episode; `defense_clips.json` holds the drawings of 30 of them (`EMBED_CLIPS`), successful ones first.

---

## 13. Running it by hand

From the repo, with the worker's Python packages. `DATA` is a copy of the data folder with `tba/`, `site/` and `cache/` in it. All but the first
and the last three write their results into it.

```bash
python -m live.strategy.dashboard DATA EVENT --offline --out d.json             # one dashboard
python -m live.strategy.dashboard DATA EVENT --site --snapshots --only-missing  # what the worker runs
python -m live.scouting DATA EVENT [--snapshots]                                # team sheets, defense library, scout.json
python -m live.strategy.goals DATA EVENT                                        # rankings, schedule, selection
python -m live.strategy.matchplan DATA EVENT                                    # match plans
python -m live.strategy.goals DATA EVENT --goal-only                            # just the season goal
python -m live.strategy.preview DATA qm15 --event EVENT                         # one match, as JSON
python -m live.strategy.backtest DATA --event EVENT                             # compare methods
```

`--offline` (dashboard, goals) uses only cached answers. Without it, TBA and Statbotics are asked.

| variable | default | effect |
|---|---|---|
| `DASHBOARD` | `1` | anything else: no dashboard step |
| `DASH_TEAM`, `DASH_GOAL` | `frc4911`, `DCMP` | used when Admin → Settings has no team or goal; `--team` wins over both |
| `DASH_AWARD_CONTENDER` | `0` | `1`: the headline chance includes random awards |
| `DCMP_CAPACITY` | per district, else 64 | teams at the district championship |
| `RECON_GATE` | `0.2` | how far video may be from TBA |
| `ID_CONF_MIN` | `0.5` | below it, a moment or a shot belongs to nobody |

---

## 14. Things to know

* **Another team's view.** `--site --teams all` writes a dashboard for every team (`dashboard.<team>.json`). The worker doesn't: it is a full simulation for each.
* **Changing the model.** Run `backtest.py` before and after, and look at the interval of the difference, not just the number. One event's matches can't tell small improvements apart.
* **A new season** means new values in [`rebuilt_rules.json`](../../live/field/rebuilt_rules.json) (bonuses too), `data.py` (periods, tower points), `rank.py` (what each bonus counts) and `district.py`.
* **Labels stay.** "n=2", "at least", "assumption" and the intervals are part of the numbers.
