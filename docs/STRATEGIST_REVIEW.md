# Strategist reviews of the first event (history)

> **Old notes, not a description.** Three reviewers (match preparation, alliance selection, statistics) used the app on 2026wasam, replayed as of
> Sunday 9:00, wrote down their calls, then compared them with what happened. The rules that came out of it are in the code today; how
> things work now is in [guide/strategy.md](guide/strategy.md#11-which-video-numbers-are-shown). Numbers here are from that version.

## Round 1: what held up

- Our win chances beat EPA: Brier .119 against .147 over 58 qualification matches, difference -.028 [-.048, -.009]. From 9:00 on, for the 12
  matches left: .140 against .208.
- Rank projection: 27 of 29 teams inside the range, 7 of the top 8 right.
- When to defend (the opponents' active shifts) was right 3 out of 3 times. District points were exact.
- Video helped only a little, and only when it said a team is *better* than thought. Every "video says worse" was wrong: shots nobody was
  credited for.

## What was broken, and the rule it led to

| problem | rule |
|---|---|
| Matches tracked without reading bumper numbers still fed team pages | only matches where bumper numbers were read, and only robots identified with at least 60 % confidence, count |
| No page said that the video numbers came from 1 to 4 matches | 3 matches or more: shown as fact. 1 or 2: grey, with the matches named. None: hidden |
| One robot was credited with more FUEL than its whole alliance scored | counts are compared with TBA's; too far off, and the match gives no FUEL numbers |
| The same number differed from page to page | one source for every page: `scout.json` |
| Three win chances for one match | one simulation per match, shown in 5 % steps |
| The picklist ranked by video numbers alone | it ranks by our rating |
| Only the next match had a plan | every match of ours still to come has one |
| The backtest shown used later matches | only matches from before |
| A bonus point nobody had earned was discussed for every match | hidden until somebody earns it |
| "Defending it pays", from half a match of evidence | "measured" only when statistically significant, otherwise "assumption" |
| No help for alliance selection | the Alliance selection page |

## Round 2: more video, worse predictions

With 43 matches tracked instead of 11, predictions got slightly **worse** (.140 to .157 from 9:00 on; .119 to .125 over all). Robots were
identified well by then (97.6 % on labels made by hand). The cause: alliances with missing or doubled FUEL were used as true counts. Big
downward moves were all wrong, upward ones mostly right.

## Round 3: what changed

- **Video is censored evidence.** An alliance that doesn't add up gives only its official total; what a robot was credited with there can
  raise its rating, never lower it.
- **One defense number**, from the defense library, compared with stretches without defense.
- Season odds are shown without counting on awards.
- For each likely captain: what our chances are if they take us, or their next best.
