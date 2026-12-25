# Cyber-Scout: the guide

Cyber-Scout is scouting and strategy software for FRC teams. It watches an event's match video, follows all six robots and
the FUEL they shoot, works out which robot is which team from the bumper numbers, and turns that into what a drive team and
an alliance captain need: a plan for the next match, a page per team, a picklist, and selection odds. It runs on the
team's own server. Phones and laptops keep a copy, so the app still works when the venue Wi-Fi doesn't.

This page is the whole system in ten minutes. The other pages go into detail.

| page | read it for |
|---|---|
| [architecture.md](architecture.md) | the containers, how they pass work to each other, where every file lives, the request path, the environment variables |
| [pipeline.md](pipeline.md) | from a video to numbers: choosing it, the camera, tracking, team numbers, FUEL, shots, the livestream |
| [strategy.md](strategy.md) | Our rating, the match simulator, the match plan, rankings and district points, alliance selection, the defense library |
| [web.md](web.md) | the web app: pages and addresses, the page registry, shared helpers, offline copies, themes |
| [server.md](server.md) | the API: accounts, roles, the endpoints by group, machines, the database |
| [deploy.md](deploy.md) | installing, updating, backing up, running it, fixing it |
| [security.md](security.md) | what is protected from whom, and how |
| [files.md](files.md) | every source file with one line on what it does |
| [../SYNC.md](../SYNC.md) | the contract between the server and its offline copies |
| [../DATA.md](../DATA.md) | the JSON files for a team member who wants the numbers in a spreadsheet or a script |

Reading order for someone new: this page, architecture, then the one you are about to change. `files.md` is for looking
things up.

## The system on one page

```
                     The Blue Alliance (TBA)        YouTube / Twitch
                              |                       |         |
   server      +--------------v-----------------------v--+   +--v-----------------------------+
               | worker (+ processors, one per GPU job)  |<--| recorder                       |
               | schedule, video choice, tracking, site  |   | records the stream, cuts clips |
               +------------------+----------------------+   +--------------------------------+
                                  | files in ./data and the media folder
               +------------------v---------+       +---------------------------------+
               | web (nginx, port 7560)     |<----->| api (FastAPI + SQLite)          |
               | app, JSON files, videos    | sign- | accounts, picklists, notes,     |
               +---------^------------------+ in?   | settings, machines, sync        |
                         |                          +---------------------------------+
     browser / phone / Android app / Cyber-Scout Client (a laptop with its own full copy,
     which can also track matches or record the stream for the server)
```

* **worker**: asks TBA for the schedule and results, picks a video for every match, tracks it, and writes the site: plain
  JSON files the app reads. **Processors** are extra copies of it that only track, for more than one job or card.
* **recorder**: records the event's livestream during the event and cuts one clip per match out of it, so a match can be
  tracked before anyone uploads a video.
* **api**: everything people change: accounts, picklists, notes, robot fixes, video set-up, settings, the list of machines.
* **web**: nginx. It serves the app, the JSON files and the videos, and asks the api whether you are signed in.
* **Machines**: any computer that helps. A laptop with the Client can track matches, or only record the stream and send
  clips (**Recording only**). Add one on the Machines page.

The containers don't call each other to pass work on. They share one folder, `data/`: the api writes settings and
requests there, the worker reads them and writes results. That is why the app can show everything the worker wrote even
while the worker is busy or stopped.

## From a match to the match plan

1. **A match is played.** The recorder reads the broadcast's clock and score, and cuts a clip after the buzzer. TBA posts
   the official result a little later; the worker asks every two minutes.
2. **The worker picks a video.** Every upload linked to the match is looked at once and sorted into *wide* (a fixed view of
   the whole field: what the tracker needs), *broadcast* (cuts between cameras) or *stations* (driver-station insets). The
   best one wins; an admin can pin another. A clip from the stream is used when that camera is set up.
3. **It is tracked.** Check where the camera is, find the start of the match, find robots in every frame, join them into
   paths, read bumper numbers, and solve which path is which of the six teams. Moments where it isn't sure who a robot is
   count for nobody.
4. **FUEL and shots.** Yellow balls in the air become arcs with a shooter, a spot and a result (made, missed, pass), checked
   against TBA's official count.
5. **The site is built**: match, team and event files, then ratings, a plan for each remaining match, robot sheets, the
   defense library, rankings, and selection odds.
6. **Somebody opens the Dashboard** and sees the plan for the next match: the chance to win, who to defend and when, what
   winning auto changes, and what each robot does.

What a person has to do per event: add the competition and check the video once in **Video setup** (often it sets itself
up), and correct a robot's team in **Check robots** when the app got one wrong.

## Rules the numbers follow

These are deliberate. Don't remove them to make a page look tidier.

* **Every number from video says how many matches it rests on.** Three or more is shown as a fact, one or two in grey,
  none not at all. Only *verified* matches count: tracked with bumper reading, and at least 60 % sure of that team.
* **Unsure means nobody.** A shot fired while the tracker was under 50 % sure who the robot was is credited to no team.
* **Video that saw less than the official count means "at least".** It can raise a rating, never lower it.
* **"Measured" needs significance.** A defense effect is only called measured when it survives a correction for testing many
  teams at once; otherwise the app says it is an assumption.
* **The app grades itself.** The Dashboard shows how its predictions did, each made only from matches before it.
* **Replay is honest.** "As of Saturday 11:00" uses only what was known then.

## Words

The app has its own list for scouts (**What the words mean**, in the menu). These are the ones you meet in the code and the guide.

**The game (2026 REBUILT)**

* **FUEL**: the 15 cm yellow balls. **HUB**: the goal, one per alliance; one point per FUEL while that hub is active.
* **Periods**: auto 0-20 s, transition 20-30, shifts 1 to 4 of 25 s each from 30 to 130, endgame 130-160.
* **Hub active**: both hubs count in auto, transition and endgame. In the shifts they alternate: the alliance that *won*
  auto is inactive in shifts 1 and 3, the other in 2 and 4. So the time to defend is while your own hub is off.
* **TOWER**: the climb; its levels come from TBA, never from video.
* **Bonus ranking points**: ENERGIZED and SUPERCHARGED for FUEL, TRAVERSAL for 50 TOWER points. How much FUEL depends on the
  kind of event (ENERGIZED 100 to 360, SUPERCHARGED 360 or 500); the app checks the rule against the event's own results. A win
  is 3 RP.

**Video**

* **Wide view**: a fixed camera that sees the whole field. **Program feed**: a broadcast that switches cameras; only the
  parts from the wide camera, or views the tracker can place itself, are used (**dynamic** tracking).
* **Station cams, insets**: small pictures of the two driver stations inside some uploads. Optional second look at bumpers.
* **Calibration, camera file**: where a camera is and how it sees the field, worked out from AprilTags and field lines:
  `camera.json` for the event, `camera_<source>.json` for one stream. The **camera check** at the start of every match notices
  a bumped camera and works out its new place.
* **Automatic set-up**: the server works out a stream's camera and boxes itself. A good result is used straight away and
  says that nobody has checked it yet.
* **Boxes, layout**: where the scoreboard, the clock and the station cams are in the picture.
* **Only use the livestream**: a choice per event. The server then never waits for uploads.
* **Video plan**: which video each match is tracked from, and why.

**Tracking**

* **Tracklet**: a short piece of one robot's path. **Identity**: which team each path is. `team_conf` is how sure, for the
  match; `conf` the same per moment.
* **Credited**: shots that belong to a team because we knew who it was when it fired. All FUEL counts in the app are credited.
* **Seen share**: the part of the official FUEL count the video caught. Under 10 % the match says nothing about shooting.
* **Reconcile**: comparing the credited count with TBA's. The result (`ok`, `under`, `over`) decides whether a match counts.
* **Stop**: a robot standing still for 15 s or more. **Dead**: 30 s or more with no shot and no pickup.
* **Robot fix, override**: a person said "that is team X". Scouts suggest, strategists decide, in Check robots.

**Strategy**

* **Team with a letter**: a second robot at an offseason event, like 9990B. It is a team of its own everywhere; 9990 never means it.
* **EPA**: a common FRC rating, built from results only. Here it is the starting point and the yardstick.
* **Our rating** (`blend` in the code): points a robot is worth per match: EPA from earlier events, updated with this
  event's results and with verified video.
* **Match plan**: the page for one match. `dashboard.json` holds the plans for your matches, `mp/<match>.json` what every
  robot in any match is expected to do. The predicted play-through (a guess at the paths over the whole match) is switched
  off in the app because it isn't accurate enough yet.
* **Snapshots**: the same files as they were every half hour of the event, for the replay slider.
* **Defense library**: every time a robot was defended, and what it scored compared with its own undefended time.

**Running it**

* **Claim**: a note that one machine is working on a match, so no other takes it. A machine that goes silent loses it.
* **Machine key** (`M-...`): lets a computer help by itself, with nobody signed in. **Connection key**: connects one person's
  Client or browser to the server and signs them in, once.
* **Outbox**: changes that still have to reach the server. Each belongs to the person who made it and is only ever sent as them.
* **Paused**: an admin's switch. The worker then fetches no results, tracks nothing and rebuilds nothing; the stream is still
  recorded.
* **Roles**: viewer reads; scout also writes notes and suggests robot fixes; strategist also edits the picklist and decides
  fixes; admin also runs the server.
