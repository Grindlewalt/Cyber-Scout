# The video pipeline

How a match becomes tracked robots, shots and the files the app reads. The code is in `live/`; `src/` holds a few modules of the
tracker it started from ([autoscout](https://github.com/samdev-7/autoscout)). What is done with the numbers afterwards is in
[strategy.md](strategy.md).

1. [Which video](#1-which-video)
2. [The camera](#2-the-camera)
3. [Finding robots](#3-finding-robots)
4. [Tracking, and which robot is which team](#4-tracking-and-which-robot-is-which-team)
5. [Driver-station cameras (optional)](#5-driver-station-cameras-optional)
6. [FUEL](#6-fuel)
7. [Shots](#7-shots)
8. [Pickups](#8-pickups)
9. [Robot numbers](#9-robot-numbers)
10. [Writing the site](#10-writing-the-site)
11. [The livestream](#11-the-livestream)
12. [Program feeds: every camera](#12-program-feeds-every-camera)
13. [Tools](#13-tools)

One match goes through `process_match` in [`worker.py`](../../live/worker.py):

```
video (stream clip or upload)
   |  process.process()    camera check, start of the match, robots, bumper numbers, paths, teams
   |                       -> events/<ev>/matches/<match>.json
   |  enrich.enrich()      FUEL, shots, pickups, robot numbers
   |                       -> events/<ev>/fuel/, shots/, analytics/<match>.json
   |  build_site()         -> site/api/<ev>/...
```

**Units.** Field positions are metres: X from 0 (blue wall) to 16.541 (red wall), Y from 0 to 8.069. Track points in files are
centimetres. *Canonical* means blue turned by 180 degrees, so both alliances look alike. Video time is seconds in the file, and
`t_start` is where auto starts in it. Replay time counts from there; frame 0 is half a second earlier. The *match clock* is the
game's own: it stands still at 20 during the three-second pause after auto.

---

## 1. Which video

### The plan

[`videoplan.py`](../../live/videoplan.py) decides per match, because one event's uploads come from several people and none of them
covers everything. On each pass the worker:

1. **Collects candidates:** videos TBA links to the match, videos of the sources an admin added, and uploads on the event's
   channels that TBA doesn't link (the title must name the match, and the video must sit among this event's other uploads).
2. **Looks at new ones once**, without downloading them: six short bursts of a small version. The answer is kept in
   `cache/vclass.json`. At most `VPLAN_MAX` (12) videos or `VPLAN_SECONDS` (60) per pass.

   | type | on screen | what it shows | for tracking |
   |---|---|---|---|
   | `wide` | Main / wide | one fixed camera, the whole field | best |
   | `stations` | Station cams | the same with two driver-station pictures in the corners | limited: they hide the near corners |
   | `broadcast` | Broadcast | cuts between cameras | limited: only while the wide camera is on |

3. **Drops** what can't be right: excluded by an admin, its source switched off, the title names another match, longer than ten
   minutes or shorter than 100 seconds, a video it already has, or one whose bumper numbers turned out to be another match's.
4. **Picks** the best of the rest, in the order of the table and then by resolution. A video pinned by an admin wins.

The result is `events/<ev>/video_plan.json`; the match list in Video setup shows it. A match without a plan falls back to the title
rules in [`videos.py`](../../live/videos.py) (`prefer`, `reject`, `allow_channels`, `search_title` in the event's `event.json`).

### Sources

`events/<ev>/sources.json` lists where video comes from; TBA's webcasts are added by themselves. A source is a stream, an event's
match uploads, one video or a file, and can be switched off. [`sources.py`](../../live/sources.py) cleans up pasted links first. Addresses inside
a private network are refused unless `CS_URL_ALLOW` names them, and files must lie in the media or data folder or in `CS_SOURCE_ROOTS`.

**Only use the livestream** (`video_mode: "livestream"`, under More options) is for events nobody uploads. TBA then gives only the match
list and the results; every match is cut from the recorded stream and no upload is looked for. The default, `auto`, uses both.

### Download and tries

* yt-dlp fetches the picture only, at most 1080p, in up to four tries; all but the last force IPv4.
* A clip from the stream is tried first, then up to three uploads. The one that shows the field camera for longer is kept, and the
  search stops at 90 %.
* If the bumper numbers say it is another match's video (section 4), the next one is tried.

A failed look-up of a video's title is remembered as "nothing" in `cache/ytmeta.json`. Delete that file if the title rules ignore a
video that exists.

---

## 2. The camera

[`camera.py`](../../live/camera.py) is an OpenCV camera with lens distortion, stored as `camera.json` (`W, H, K, dist, rvec, tvec`). It turns
field positions into pixels and back. A robot's position comes from the lower edge of its box, moved from the bumper to the middle of
the robot, and carries an uncertainty that grows with distance.

`camera.json` is looked for in `data/events/<ev>/`, then in the repo's `events/<ev>/`. A stream's own camera is
`camera_<source>.json`, or `camera.json` if its `source` key names that stream.

### Setting one up

**Video setup** queues the jobs, [`sources.py`](../../live/sources.py) runs them, [`calibrate.py`](../../live/calibrate.py) does the maths.

* **By itself.** Every minute the worker looks for a stream or file with enough recording and no camera yet, and works out the camera,
  the boxes and whether it is a program feed (section 12). A *good* result is used at once and marked as not checked by a person, who can
  press **Looks right**, **Adjust** or **Undo**. An admin can switch the "at once" off. A match clip may later replace an unchecked
  result, but only with a good one, and never what a person checked or undid. Boxes somebody drew or saved stay as they are.
* **By hand**, in three steps: *Read the video* (AprilTags in several frames, a first fit), *Check the picture* (the field drawn over
  the frame; click field points and lines where tags are missing), *Save*.

The fit frees only as much of the lens as the data can pin down. With four or more tags it leaves out one that has clearly moved.
Its verdict:

| verdict | when |
|---|---|
| good | the tags fit within 1.5 px and nothing below applies |
| check | tags 1.5 to 3 px off, clicked points over 4 px, a line over 3 px, or fewer than four tags and nothing clicked |
| bad | tags over 3 px (over 2 px with fewer than four), points over 8 px, all tags on one flat face, or a lens or camera height that can't be real |

### Boxes

`events/<ev>/layout.json` says where things are in each source's picture: the field, driver-station pictures, clock, scoreboard, and
anything to mask. Without it, [`layout.py`](../../live/layout.py) assumes FIRST's 2026 graphics. Graphics are hidden from the
detector and from the FUEL tracker.

### The check before every match

Cameras get bumped. [`camcheck.py`](../../live/camcheck.py) looks for AprilTags in a frame every six seconds, where the last known position says they are:

1. At least three tags within `POSE_OK_PX` (2 px): nothing moved. This is the normal case.
2. Otherwise it re-aims the camera on the tags and the white centre line, ignores a tag that disagrees with the others, and allows a zoom.
3. If too few tags turn up that way, it searches whole frames.

A re-aim is used only when it clearly improves the tags. It carries over to the next match (`pose_latest*.json`). The match file says
`ok`, `re_aimed`, `unverified` or `drift_unfixed`, with a sentence for people. Use a match's own `camera_pose`, not the event's camera.

---

## 3. Finding robots

[`detector.py`](../../live/detector.py) runs a YOLO model (`data/models/robot.onnx`, one class: robot) with onnxruntime: on an NVIDIA card, on a Mac's own chip
with `ORT_COREML=1`, else on the processor. Bumper colour (red, blue, unsure) comes from the lower part of each box.

[`process.py`](../../live/process.py) reads the video once:

* 30 frames a second. Boxes from `CONF_KEEP` (0.10) up are kept, those from `CONF_TRACK` (0.30) up are tracked.
* Only the field is searched, up to robot height, without the graphics.
* A dark picture is a **feed gap**, and so is a picture from another camera. Nothing is guessed there. `feed_ok` is the share of the match without gaps.
* Some broadcasts swap red and blue for a few frames. The painted bumps on the field give that away, and the colours are swapped back.
* Reading stops at `SCAN_T1` (190 s), so a match must start within the first 25 seconds or so of its video.

**Start of the match**, first answer wins: the broadcast clock starts ticking; the start measured on a stream clip; three robots start
moving at once; the usual start of that channel's videos (from three earlier matches) or `START_FALLBACK` (6.5 s). Only the last is a guess (`start_detected: false`).

---

## 4. Tracking, and which robot is which team

### Bumper numbers

[`ocr.py`](../../live/ocr.py) never reads text freely. It asks how well a crop fits each of the *six* numbers in this match (PP-OCRv3, also upside down and
tilted). At most three robots a frame are read, each about every 0.3 seconds. Each read has a score and its lead over the second-best
number; weak or close reads count less. A team with a letter (9990B) is also recognised by its number alone, unless 9990 plays in the
same match.

The same crops are compared with every team at the event. That is used only to notice a wrong video or a substitute robot.

### Paths

1. **Pieces.** [`src/track.py`](../../src/track.py), a Kalman filter in field metres, joins boxes into short pieces that are certainly one robot. No robot moves faster than 5 m/s.
2. **Cut** a piece where its numbers change from one team to another: the tracker jumped robots.
3. **Merge** two pieces that are the same robot seen twice, never against clear numbers or colours.
4. **Solve** all six teams at once ([`fuse.py`](../../live/fuse.py)): an integer program gives each team a path through the pieces. Covered time is
   rewarded; jumps, wrong colours and wrong numbers cost. Two robots can't be in one place. A team may be unseen for a while, at a price.
   The solver gets at most `MILP_S` (90 s).
5. **Smooth** each path ([`src/fit6.py`](../../src/fit6.py)). Moments when a robot wasn't seen stay marked.

**How sure.** Every moment gets a confidence (`conf`): the piece's own reads and colour, passed along joins as far as those are certain,
and lower inside gaps. `team_conf` is the average over the match. Places where numbers overruled movement are listed in
`identity.corrections`, and the replay shows them.

**The right video?** [`integrity.py`](../../live/integrity.py): with at least 20 confident reads, a lineup of another match that explains them clearly better
flags the video. A number that isn't in this match but keeps showing on one robot is noted as a possible substitute.

If numbers can't be read at all, an older method guesses from looks. It is no better than chance, and its confidence is capped at 0.2,
so the rules below keep it out of every number.

### After tracking

* **Robot fixes** (`overrides.json`, made on the replay and in Check robots) are applied when the site is built
  ([`identity.py`](../../live/identity.py)): two robots swap teams. Nothing is tracked again.
* **Under 50 % sure counts for nobody** (`ID_CONF_MIN`, 0.5). Those moments are treated as not filmed, and a shot fired in one gets no
  team; it still counts for the alliance.
* **Verified** ([`coverage.py`](../../live/coverage.py)): only a match tracked by numbers and with `team_conf` of at least 0.6 feeds a team's statistics.

---

## 5. Driver-station cameras (optional)

Some uploads carry two small pictures from cameras behind the driver stations. With "Also read the driver-station cameras" on (Admin; `HUBCAM`) and
both set up (`station_red.json`, `station_blue.json`), the worker fetches that upload too:

* **More numbers** ([`station_ocr.py`](../../live/station_ocr.py)): numbers near a wall are much bigger there. The reads join the solve of section 4. A read that could belong to two robots is dropped.
* **Did it go in?** ([`hubcam.py`](../../live/hubcam.py)): sees the hub from the side. It mostly confirms, and changes a result only when the ball is clearly on that shot's arc.

[`stationcam.py`](../../live/stationcam.py) lines the videos up in time. It adds one to two minutes per match and is off by default. Stream clips don't use it.

---

## 6. FUEL

[`fuel.py`](../../live/fuel.py) finds moving yellow balls by colour and motion, without a neural network, at half resolution, over the field and the air
above it up to 5 m.

* **Unusable frames** are skipped: dark, repeated (many broadcasts send every picture twice), glitches, a moving camera. A cut starts it afresh, and no ball is joined across one.
* **A ball** is a yellow spot that wasn't there a moment ago. The background takes in resting balls within about a second and forgets them at once, so a stream of balls on one path stays separate. A long blob is split into balls.
* **A track** needs five sightings. Pieces are joined over short gaps, or when one flight explains both.
* **In the air?** Each track is compared with a flight and with rolling on the carpet; `airborne_score` says how clear it is.

`fuel/<match>.json` keeps the tracks in the air, for the replay. Touching balls in a dense volley and balls behind the score bar are what it misses most.

---

## 7. Shots

[`shots.py`](../../live/shots.py) works out who shot, from where, and whether it went in.

**The arc.** A flight with gravity, light drag and a little freedom is fitted to the pixels. One camera can't see depth, so the launch
point decides: the fit is tried from each of the six robots, both human players and the carpet, for launches up to 0.9 s before the ball
was first seen. The cheapest explanation wins, and `conf` says how far ahead of the next one it is. A bad fit has no shooter.

| outcome | when |
|---|---|
| made | the track ends in the opening of a hub, and a flight into it fits about as well as the best one |
| missed | launched from the hub's own zone, and the arc passes close to its opening |
| pass | flies at least 3 m and 1.5 m high to somewhere else. A robot's throw that passes the other alliance's hub, or a hub from outside its zone, is a pass too |
| nothing | hops, balls inside a robot, bad fits, faster than 16 m/s |

A ball that pops back out of the hub is a miss.

**Which period, and did it count.** [`rebuilt_rules.json`](../../live/field/rebuilt_rules.json) holds the periods and the rule for active hubs: the alliance that scored more
FUEL in auto has its hub off in shift 1, then they alternate. After a tie it is worked out from the official counts. FUEL that lands within
three seconds after a hub switches off still counts. Without TBA's result the shifts stay unknown.

**Checked against TBA** (`reconcile`): per alliance and period, the FUEL seen going in next to the official count, and how much of the
period was filmed. [strategy.md](strategy.md) says what happens when they disagree.

`events/<ev>/shots/<match>.json` holds `shots`, `intakes`, `reconcile`, `hub_active` and `stats`.

---

## 8. Pickups

[`intakes.py`](../../live/intakes.py) counts balls lying on the carpet that vanish as a robot passes, five times a second. Balls pushed aside don't count, and
blurred frames are dropped. It misses robots parked on top of the balls, so read every count as "at least".

---

## 9. Robot numbers

[`analytics.py`](../../live/analytics.py) computes these per robot and match:

| group | examples |
|---|---|
| movement | distance, top speed, zones, crossings and which lane (bump, trench) |
| auto | path, start, first time in the neutral zone. `cluster_autos` groups a team's autos into routines |
| fuel | shots, made, volleys, seconds between volleys, distance, share shot while moving, passes, pickups |
| defense | time defending and defended, contacts, pins |
| endgame | climb level from TBA, time at the tower |
| reliability | standing still, how much was seen |
| strategy | role (scorer, feeder, defender, hybrid), crowding with partners |

Positions count only when the robot was seen or was gone for at most 1.5 s. Anything faster than 6 m/s is a tracking error. Each group
has a `coverage`, and a team's average skips a match below 0.4. Contacts and pins are the least certain.

**One FUEL count per robot.** `analytics.fuel` counts every shot of a path, also those from moments when the robot wasn't certain.
`coverage.credited` counts only shots whose shooter was certain, and that is the number the app shows (`analytics[].scoring.credited`
in the match file). Accuracy is `null` with fewer than three shots.

---

## 10. Writing the site

`build_site` in `worker.py`, with [`sitev2.py`](../../live/sitev2.py). [architecture.md](architecture.md#3-where-state-lives) lists the files, and
[DATA.md](../DATA.md) explains their fields.

* `m/<match>.json`: the six paths at ten points a second with confidence, shots, pickups, the camera, the comparison with TBA,
  per-robot numbers. `m/<match>.fuel.json`: balls in the air.
* `t/<team>.json`: averages from **verified** matches only. Its `matches` still lists every tracked one and says which are verified.
* `event.json`: every match and its state. An untracked match says why in one word (`wait`) and one sentence (`state_note`):

  | `wait` | meaning |
  |---|---|
  | `not_played` | not played yet |
  | `setup` | the camera isn't set up |
  | `video` | no video yet |
  | `stream` | waiting for a usable clip from the stream |
  | `queued` | waiting its turn |
  | `model` | no detector file on the server |
  | `retry`, `failed` | a try failed and comes again; all tries failed |

* Then the strategy builds run, see [strategy.md](strategy.md).

---

## 11. The livestream

Uploads can take hours. During an event the recorder ([`liveingest.py`](../../live/liveingest.py), one
[`livestream.py`](../../live/livestream.py) per event) records the stream and cuts each match out.

**Recording.** The stream comes as numbered five-second pieces, so there are no gaps or doubles: after a dropped connection, a restart
or a late start it continues with the first piece it doesn't have. When a channel moves to a new video, it follows. A stream that isn't
live yet is checked every two minutes.

**Finding matches.** It looks for the scoreboard ten times a second, reads clock and scores twice a second, and names and teams every four
seconds. Every clock reading votes for the moment auto started, and a match needs at least six agreeing votes from four different clock values.
Seconds after the final buzzer the match is cut out, from 8 s before auto to 5 s after the end, without re-encoding. The results screen then gives the official score.

**One record per match** (`matches/<id>.json` in the recording's folder): teams, scores, times, clip, confidence, and flags for runs that weren't a whole match.

**What the worker does with it:**

* **Results at once.** A match TBA hasn't posted yet shows the stream's score, marked as such.
* **Tracking from the clip**, when that camera and its field box are set up. At least four of the six teams must agree with TBA's lineup.
* **When TBA posts**, shots are worked out again with the official counts, and a wrong lineup means tracking again.
* A clip that failed twice waits for an upload. In livestream-only mode a match is given up after `LIVE_ONLY_FAILS` (3) tries.
* **Cut by time** (livestream-only mode): a match the scoreboard reader missed is cut using TBA's start time.

**On disk:** `<media>/live/<ev>/<video>/`. Pieces without a match go after `LIVE_KEEP_HOURS` (2), those with one after
`LIVE_KEEP_MATCH_HOURS` (12), and sooner when the disk budget is used up. Clips stay.

**Is it well?** `events/<ev>/livestream.json` and `recorder-status.json` are rewritten all the time, and the app reads them. A helping computer
can do the recording instead ([architecture.md](architecture.md#6-computers-that-help)).

---

## 12. Program feeds: every camera

A produced stream cuts between the wide camera and close-ups. [`dynpose.py`](../../live/dynpose.py) works out from the AprilTags where the camera is in
**every frame**, so robots can be followed in close-ups too.

* The set-up wide camera is recognised and used as it is.
* Any other shot is a camera on a fixed mount that turns and zooms: one place per shot, a direction and zoom per frame.
* Between frames with tags, the movement of the picture carries the camera along for at most a second. Where that doesn't fit the next tags, there is no camera, and the frame is a feed gap.
* **FUEL and shots use only the wide camera.** Paths come from all of them.

It is on when the automatic set-up saw several cameras (`program_feed`) or when an admin chose so (`dynamic`). `DYNAMIC=1` or `0` forces it.

The automatic set-up (`auto_setup`) uses the same code on a stream nobody set up. It finds the graphics, places every frame, takes the
fixed view of the whole field that is on longest (from at least 3 m up), fits it like the wizard, and finds the clock and the field box.
Without such a view there is no camera, and it says why.

---

## 13. Tools

Run from the repo with the pipeline's Python packages. None is needed for normal use.

| command | what it does |
|---|---|
| `python live/reprocess.py DATA MEDIA EVENT --only KEY,KEY [--jobs 2] [--gpus 0,1] [--hubcam]` | track matches again from kept videos |
| `python live/enrich_all.py DATA EVENT --scratch DIR [--only KEY,KEY] [--force] [--media DIR]` | FUEL, shots and numbers again for tracked matches |
| `python live/proxies.py DATA MEDIA EVENT [--only KEY ...] [--force]` | make the small video copies |
| `python live/dynpose.py VIDEO --ref camera.json --out pose.npz` | camera per frame of a program feed |
| `python live/sources.py jobs DATA [--watch]` | run waiting Video setup jobs |
| `python live/overlay.py VIDEO.mp4 SITE.json SHOTS.json CAMERA.json MATCH.json OUT.mp4` | a video with everything drawn on it (SITE: the match file of the site; MATCH: the one in `matches/`) |

Keys are full match keys, such as `2026wasam_qm12`. Training the detector is in [`live/train/README.md`](../../live/train/README.md); a new
`robot.onnx` (Admin, Status, **Upload robot.onnx**) is used from the next match on, without a restart. A damaged file, or
a model whose output can't be robot boxes, is refused, and tracking waits for a right one (`live/modelfile.py`).

**Tuning.** The constants are at the top of each module, most with the reason for their value; many can be set from the environment. Try a change
on a few matches with `reprocess.py` and compare with TBA's counts before an event depends on it.
