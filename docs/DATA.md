# Your data: take it, use it, script it

Everything Cyber-Scout shows comes from plain JSON files plus the notes and the picklist. This page is for a team member who
wants the numbers in a spreadsheet, a slide or a script of their own.

## Without programming

| You want | Do this |
|---|---|
| All teams in a table | Teams, **Spreadsheet** (a .csv file for Sheets, Excel, Numbers) or **Copy for Sheets**. |
| The picklist in a chat | Picklist, **Copy**. It says whose order it is and when it was set, leaves your own team out, and lists do-not-pick teams with their reasons. |
| All notes | Notes, **Copy all** (text) or **Spreadsheet**. Search first to get only one team or match. |
| A page on paper | The print button on a brief: one page, black on white, whatever theme you use. |
| A link for someone else | Share, or copy the address bar. In the Client use Share: the address bar there (`127.0.0.1`) only works on your own computer. |

The Android app can't save files or print, so it copies the table instead: paste it into Sheets.

## With a script

The easy way is the **Client**: it keeps a copy of every file on your computer, also without internet. Read the files; there
is no key to set up. (The Client's web address answers only its own pages, not scripts.)

| Computer | Folder |
|---|---|
| Mac | `~/Library/Application Support/CyberScout/site/api/<event>/` |
| Windows | `%APPDATA%\CyberScout\site\api\<event>\` |
| Linux | `~/.local/share/cyberscout/site/api/<event>/` |
| The server itself | `<install folder>/data/site/api/<event>/` |

`<event>` is the key The Blue Alliance uses, for example `2026wasam`. If the Client was started with `--data`, look there.

```python
import csv, json, sys
from pathlib import Path

event = sys.argv[1]                                                       # python3 teams.py 2026wasam
base = Path.home() / "Library/Application Support/CyberScout/site/api"      # Mac; see the table for others
teams = json.loads((base / event / "scout.json").read_text(encoding="utf-8"))["teams"]
val = lambda m: m["v"] if m and m["n"] >= 3 else ""                        # fewer than 3 matches on video: leave it blank

with open(f"{event}.csv", "w", newline="", encoding="utf-8") as f:
    out = csv.writer(f)
    out.writerow(["team", "name", "rank", "our rating", "+/-", "EPA", "made per match", "at least", "accuracy", "video", "played"])
    for t in sorted(teams, key=lambda t: t["rank"] or 999):
        r, v, made = t["rating"], t["video"], t["video"]["made_pm"]
        out.writerow([t["number"], t["nickname"], t["rank"], r["blend"], r["sd"], r["epa"], val(made),
                      "yes" if made and made.get("lower_bound") else "", val(v["acc"]), t["coverage"]["n"], t["coverage"]["of"]])
```

Only read: the Client replaces these files whenever the server has newer ones. Copy them if you want to keep a moment.

## The files

One folder per event. Team keys look like `frc2910` (a second robot at an offseason event: `frc9990B`), match keys like
`2026wasam_qm12`, times are seconds since 1970 (UTC). Every value can be `null`: there may be no video, no results yet, or too
little of either.

| File | What is in it |
|---|---|
| `scout.json` | **Start here.** One row per team: rating, results, and what the video showed, each with its sample size |
| `scout/<time>.json` | The same as it was known at that moment. `<time>` is one of the names in the folder |
| `schedule.json` | Every match: teams, time, result, and the prediction while it isn't played |
| `rankings.json` | Ranks, ranking points, and where each team will probably finish |
| `dashboard.json`, `dash/<time>.json` | Your next match and the plans for the ones after it |
| `spec/<team>.json`, `defense.json` | A team's autos, lanes and shooting spots; how to defend it |
| `t/<team>.json`, `m/<match>.json`, `mp/<match>.json` | Raw tracking of a team, of a match, and the match plan. Big, and not for ranking teams (see below) |
| `event.json` | The event: names, dates, team list, how much is tracked |

### A team (`scout.json`, `teams[]`)

| Field | Meaning |
|---|---|
| `team`, `number`, `nickname`, `rank` | `number` is a number, or the text `"9990B"` for a team with a letter; `rank` is the official one |
| `rating.blend`, `rating.sd` | "Our rating" in the app: points a match we expect from the robot, and how unsure that is (one standard deviation) |
| `rating.auto`, `.teleop`, `.endgame` | The same, split up |
| `rating.epa`, `.opr`, `.record`, `.p_top8` | EPA and OPR worked out from this event's results, the record, the chance to finish in the top 8 |
| `coverage.n`, `.of`, `.tier` | Matches of this team we have good video of, matches it played; `grey` means too few to trust |
| `video.made_pm` | FUEL scored per match on video |
| `video.acc`, `.auto_made`, `.cycle_s`, `.speed_p95` | Share of shots that went in, FUEL in auto, seconds between volleys (**lower is better**), top speed in m/s |
| `video.dead`, `video.stops_text` | Share of matches with a stop of 30 seconds or more without a shot or a pickup; every stop of 15 seconds or more, in words |
| `video.def_matches`, `.def_secs` | Matches in which it played defense, and for how long in total |
| `climb.rate`, `climb.n` | Climbs from the official results |
| `flags[].text` | Warnings in plain words. Keep them next to the number they are about |

A video number is an object, not a plain number:

```json
{"v": 23.5, "raw": 17.6, "n": 5, "tier": "fact"}
```

`v` is the value to use (pulled a little toward the event's average when there are few matches), `raw` is what was measured,
`n` is how many matches it rests on, and `tier` is `fact` or `grey`.

### A match (`schedule.json`, `matches[]`)

| Field | Meaning |
|---|---|
| `key`, `short`, `time`, `played` | `short` is the name on screen: `Q12`, `SF3`, `F1` |
| `red`, `blue`, `us` | Three team keys each; which side your team is on, or `null` |
| `result.red`, `.blue`, `.winner`, `.rp`, `.bonus` | Once it is played |
| `pred.p_red`, `pred.score` | Until then: the chance that red wins, and the expected scores |

For your own matches use `plans[]` in `dashboard.json`: `prediction.win_prob` is **your** chance, and
`prediction.score.red` and `.blue` have `mean`, `lo` and `hi` (8 of 10 simulations fall between the last two).

How much FUEL a bonus ranking point takes differs between events: `bonus_need` in `rankings.json` has `need`, and `need_basis`, which is
`assumed` until the event's own results settle it.

## Before you trust a number

1. **`"lower_bound": true` means "at least".** The video missed some of the FUEL. Show it as `≥ 93`, and don't rank it below a
   team with a complete count.
2. **Look at `n`.** Under 3 matches the app shows a number in grey italics. A blank is more honest than an average of one match.
3. **Never use `event.json` `teams[].q` or the `analytics` in `t/<team>.json` to compare teams.** Those are raw counts that were
   not checked against the official score. `scout.json` has the checked ones.
4. **No video is not zero.** `null` means we didn't see it.
5. **Climbs only count when `event_stats.climb_matters` is true.** At some events nobody climbs for real points.
6. **After an event there is no next match.** `next_match` is `null` and `plans` is empty; `dash/<time>.json` still has the plans.

## Notes and the picklist

They live on the server, not in the files above. In the browser, signed in:

| Address | Answer |
|---|---|
| `/app/v1/events/<event>/notes` | Every note, newest first: `team`, `match`, `text`, `author`, `created_at`. Add `?team=frc2910` or `?match=2026wasam_qm12` for one |
| `/app/v1/events/<event>/picklists/main` | `data.stars`, `.dnp` (do not pick), `.order` (best first), `.taken`, `.tiers` (1 = first pick, 2 = second pick), with `version`, `updated_by`, `updated_at`. "Not found" means nobody started a list |

A quick tag is just the start of the note: `Broke, Tippy: chain came off`. A do-not-pick reason is a note on the team that
starts with `Do not pick:`.

The full list of addresses is `server/openapi.json`. There are no keys for scripts on purpose: a key in a shared script gets
passed around. If your script needs notes, export them from the Notes page.
