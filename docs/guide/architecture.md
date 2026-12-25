# Architecture

What runs, how the parts pass work to each other, and where every file lives. How to install and run it is in
[deploy.md](deploy.md); what the worker does with a video is in [pipeline.md](pipeline.md).

1. [Services](#1-services)
2. [How the parts talk](#2-how-the-parts-talk)
3. [Where state lives](#3-where-state-lives)
4. [The request path](#4-the-request-path)
5. [The worker's loop](#5-the-workers-loop)
6. [Computers that help](#6-computers-that-help)
7. [Environment variables](#7-environment-variables)

---

## 1. Services

Everything is in [`deploy/docker-compose.yml`](../../deploy/docker-compose.yml). A server folder holds `app/` (this repo),
`data/` (all state), `.env` and `docker-compose.yml`.

| service | image | runs | reachable |
|---|---|---|---|
| `worker` | worker (`Dockerfile`) | `python live/worker.py`: TBA, video choice, tracking, site builds, video set-up jobs | nothing listens |
| `processor-gpu0`, `processor-gpu1` | worker | `worker.py --process-only`: only tracks matches. One container per job; `PROCESSORS_GPU0` / `PROCESSORS_GPU1` of them (default 0) | nothing listens |
| `recorder` | worker | `worker.py --recorder`: records livestreams, cuts match clips ([`live/liveingest.py`](../../live/liveingest.py)) | nothing listens |
| `api` | api (`server/Dockerfile`) | uvicorn with [`server/main.py`](../../server/main.py) on port 8000, one process | only from `web` |
| `web` | web (`web/Dockerfile`) | nginx: the app, `/api/`, `/media/`, `/downloads/`, and `/app/v1/` passed on to the api | `WEB_BIND:WEB_PORT` (default `0.0.0.0:7560`) |

**Images.** The worker image is Python 3.12 with the GPU build of onnxruntime, OpenCV, PyAV, ffmpeg and a yt-dlp pinned by hash
(`live/requirements-ytdlp.txt`); it carries `live/`, `src/` and `events/`. The api image has `server/`, `live/`,
`src/` and one file of the Client: it uses the parts of `live/` that need nothing but the standard library, and hands out the
tracking code to helping computers. The web image holds the app's files; its build gives every script and style sheet a `?v=<hash>` so browsers can
keep them for a year.

**No graphics card.** `docker-compose.cpu.yml` on top of the main file takes the GPU reservations away and sets `FORCE_CPU=1`. A
match then takes around 20 minutes instead of a few.

**Hardening.** Every container drops all Linux capabilities except the few its start script needs, can't gain privileges, and has
memory and process limits. `api` and `web` have a read-only file system. The worker, recorder and api run as `PUID:PGID`, so
files in `data/` belong to a normal user on the host. Only `web` publishes a port. More in [security.md](security.md).

**Other ways to run it.** [`deploy/native/`](../../deploy/native/cs-native.sh) runs the same services on Linux without Docker, as
systemd services of one user (`install.sh --native`); the api then listens on a socket file instead of port 8000.
[`deploy/macos/`](../../deploy/macos/README.md) runs the same worker on a Mac without Docker.
[`client/`](../../client/README.md) is the program for laptops, [`android/`](../../android/README.md) the phone app: a window onto the server's web app.

---

## 2. How the parts talk

The containers share `./data` and the media folder. One side writes a file (always to a temporary name, then renamed), the
other sees it at its next look. There is no queue and no HTTP between them, so any of them can be restarted at any time.

| from | to | file | what |
|---|---|---|---|
| api | worker, recorder | `config/worker.json` | TBA key, followed events, team number, season goal, options (`poll_seconds`, `gpu_device`, `cpu_only`, `hubcam`, `paused`, `auto_accept`). Rewritten on every change, mode 0600. |
| api | worker, processors | `config/machines.json` | machines an admin paused on the Machines page |
| api | worker | `events/<ev>/sources.json`, `layout.json`, `camera*.json` | video sources and per-match choices, boxes in the picture, accepted cameras |
| api | worker | `events/<ev>/overrides.json` | robot fixes: `{match: {alliance: {track: team}}}` |
| api | worker, processors | `events/<ev>/priority.json` | matches to track first (tapped under **What waits** on Machines); their competition goes first too |
| api | worker | `jobs/sources/<id>.json` | video set-up jobs: grab a frame, find boxes, find AprilTags, fit a camera, automatic set-up. The worker runs them in their own threads, also while paused. |
| recorder | worker | `<media>/live/<ev>/<video>/matches/*.json` | one record per match seen on the stream: teams, score, times, clip |
| recorder | api | `events/<ev>/livestream.json`, `recorder-status.json` | what is being recorded |
| worker | api | `worker-status.json` | paused or waiting for what, when it last ran, whether it tracks or leaves that to others |
| worker, processors | each other | `events/<ev>/claims/<match>.json`, `processors/<id>.json` | who is tracking what; one heartbeat per processor |
| all three | api | `logs/<role>.json` | the last lines of output, for the log behind a machine's card on **Machines** |
| worker | browser | `site/api/**` | the site (nginx serves it straight from disk) |
| api | host updater | `config/update-request.json`, `update-status.json` | "update to this version". Only works when the updater is installed on the host ([deploy.md](deploy.md)). |

The api never writes results and the worker never writes the database. The database (`data/app.db`, SQLite) belongs to the api alone.

---

## 3. Where state lives

### `data/`: back this up

`cyber-scout backup` saves the accounts, notes, picklists, settings and results from here, without video.

```
data/
  app.db                    accounts, sessions, settings, notes, picklists and their versions, robot fixes, machines, audit log
  setup-code.txt            one-time code for the first-run wizard (gone once set up)
  config/                   worker.json, machines.json, update-request.json, update-status.json, last-backup.json
  models/robot.onnx         the robot detector. Without it everything but tracking still works. .prev: the one before the last upload
  tba/                      last answers from TBA
  cache/                    can be deleted at any time
     *.mp4                  downloads in progress and videos fetched ahead
     vclass.json ytmeta.json    what each YouTube video shows; its title and length
     statbotics/ tba_prior/ tba_district/ strategy/    inputs of the strategy builds
     sync/ processing/      packed downloads for Clients; tracking code and match clips handed to helping computers
  jobs/sources/             video set-up jobs
  logs/  processors/  worker-status.json  recorder-status.json
  downloads/                Client programs and install scripts served at /downloads/
  events/<ev>/
     matches/<match>.json   the tracker's result: a match with this file is done
     fuel/ shots/ analytics/    FUEL tracks, shots, per-robot numbers of each match
     status.json            what happened to each match (done, no video yet, failed and why)
     proc_status/           the same, from processors
     claims/                who is working on which match
     sources.json layout.json overrides.json priority.json
     video_plan.json channel_scan.json      which video each match uses and why; uploads found on channels
     camera.json camera_<source>.json       calibrated cameras
     pose_latest*.json view_<source>.png    the camera's latest checked position; what a fixed view looks like
     auto_setup/ calib_wizard/ frames/      set-up results and pictures
     livestream.json stations/ station_*.json   what the stream recorder does; station camera results
  site/api/                 the site, see below
```

### `site/api/`: the site

Built by the worker, read by the app, the Clients and your own scripts. [DATA.md](../DATA.md) explains the fields.

| file | written by | what |
|---|---|---|
| `events.json` | `live/worker.py` | the followed competitions |
| `<ev>/event.json` | `live/worker.py`, `live/sitev2.py` | teams, all matches with their state, what is being tracked, whether a camera is set up |
| `<ev>/m/<match>.json`, `m/<match>.fuel.json` | same | everything tracked in a match, for the replay |
| `<ev>/t/<team>.json` | same | one team, from verified matches |
| `<ev>/dashboard.json`, `dash/<ts>.json` | `live/strategy/dashboard.py` | ratings, the plan for each of our matches, how good the predictions were |
| `<ev>/scout.json`, `scout/<ts>.json` | `live/scouting.py` | one row per team with every number the app compares teams by |
| `<ev>/spec/<team>.json`, `defense.json`, `defense_clips.json` | `live/scouting.py` | robot sheets, the defense library, the drawings of its clips |
| `<ev>/rankings.json`, `schedule.json` | `live/strategy/goals.py` | ranks and district points, every match with result or prediction |
| `<ev>/selection.json`, `selection/<ts>.json` | `live/strategy/selection.py` | alliance selection odds |
| `<ev>/mp/<match>.json`, `mp/index.json` | `live/strategy/matchplan.py` | what each robot in a match is expected to do |

`<ts>` files are the state every half hour of the event; `index.json` next to them lists the times. A file whose content didn't
change is not written again, so offline copies only fetch what is new.

### The media folder

`MEDIA_DIR` in `.env` (default `./data/media`), `/media` inside the containers. It is big: about 100 MB a match, 2 GB an hour of stream.

```
<ev>/<match>.mp4             the video a match was tracked from
<ev>/proxy/<match>.mp4       small copy for offline use
<ev>/insets/                 station camera videos
live/<ev>/<video>/           a recorded stream: seg/ chunks.jsonl clips/ matches/ evidence/ meta.json
```

Old stream segments are deleted to stay inside `LIVE_BUDGET_GB` per stream and to keep `LIVE_MIN_FREE_GB` free; match clips are kept.

### In the repo

`events/<ev>/` holds cameras calibrated for known events; a file in `data/events/<ev>/` wins over it. `live/field/` holds the
field's measurements and rules, `live/models/ocr/` the bumper reading models. The robot detector is not in the repo.

---

## 4. The request path

Everything goes through nginx ([`web/nginx.conf`](../../web/nginx.conf)).

| address | answered by | sign-in | kept by the browser |
|---|---|---|---|
| `/`, scripts, styles, fonts | files in the web image | no: they hold no data | versioned scripts and fonts for a year, the rest checked every time |
| `/api/**` | `data/site/api/` | yes | checked every time (304 when unchanged) |
| `/media/**` | the media folder | yes | a day |
| `/downloads/**` | `data/downloads/` | no: only the Client programs, their install scripts and checksums, by name | checked every time |
| `/app/v1/**` | the api | the api decides per address | never |

**Sign-in check.** For `/api/` and `/media/` nginx asks the api (`GET /app/v1/auth/check`) and remembers a yes for 5 seconds
per session, so opening a page costs one check, and a sign-out takes effect within those 5 seconds.

**Limits.** 10 sign-ins a minute per address (short bursts allowed), 60 for one-time keys, because a whole team may open invite
links behind one address. The api counts wrong tries on top. Request bodies are capped at 25 MB; only the upload of the detector
may have 300.

**When the api is down** nginx answers 503 with `the Cyber-Scout API is not running`; the app itself still loads, and its offline
copy still works.

**In front of it.** Use it on the local network, over a VPN such as Tailscale, or through a tunnel or proxy that ends HTTPS.
Cookies become `Secure` when that proxy says the visitor came over HTTPS (`COOKIE_SECURE=auto`). Offline copies in a browser
need HTTPS or `localhost`; the Client doesn't have that limit.

---

## 5. The worker's loop

[`live/worker.py`](../../live/worker.py), one pass every `poll_seconds` (default 120), sooner when a setting changes, a stream clip appears or a
processor finishes a match:

```
load_config()          settings from the app, .env as the fallback
status_beat()          worker-status.json; also every 30 s while a long pass runs
paused, no TBA key, or no events?  wait 30 s and look again
sync_all()             the event with a match put first, then the live one, upcoming, finished ones
  sync(event)
    schedule and results from TBA, plus matches seen on the stream
    match_order()      play order; matches put first go first
    video_plan()       look at new uploads and pick one per match
    cut_ahead()        livestream only: cut clips for the next matches while tracking runs
    the first match that is ready (one per pass, over all events):
      claim it, download or take the clip, track it, work out shots and numbers, keep the video
      build_site()
    build_site()       once per pass even when nothing was tracked
    backfill_proxies() small copies that are still missing
```

* **One match per pass.** The next pass follows at once with fresh settings. So a pause, a match put first, a processor that
  starts and new results count from the next match on, also after a match that failed. While matches are tracked one after the other, the pages of the other
  events are renewed every 15 minutes.
* `build_site()` writes match, team and event files, then runs the strategy builds in this order: dashboard, robot sheets and the
  defense library, team snapshots, rankings and selection, match plans, selection snapshots ([strategy.md](strategy.md)).
* **States of a match** (`status.json`): `processing`, `pending`, `no_video` (looked for again after 5 minutes), `waiting_live`,
  `error` (tried again), `failed` (after 3 tries; an admin can clear it), `done`. The app turns them into one reason per match: not played,
  not set up, no video yet, waiting its turn, no detector, trying again, waiting for the stream, failed.
* Running out of GPU memory never counts as a try.
* **Who tracks.** With `WORKER_TRACK=auto` the worker leaves tracking to processors while at least one is healthy, and takes over
  when none is. `1` always tracks here, `0` never.

---

## 6. Computers that help

Any computer can take work off the server. People see them all on the **Machines** page.

* **Processors on the server** claim matches through files in `data/`.
* **A Client that tracks** asks the api for work: `POST /app/v1/processing/claim`, downloads the clip and the tracking code (the
  same version the server runs), sends results back, and says every so often that it is still there. A match whose machine goes
  silent (5 minutes for a processor, 10 for a Client) is given to someone else.
* **Recording only**: a Client records the stream itself and sends finished clips (`/app/v1/processing/streams/...`). For a server with a
  weak connection, or none to YouTube.

A Client helps either for a signed-in person, or by itself after joining with a machine key from **Machines > Add a machine**. The
server decides the order; an admin can pause or remove a machine, or put a match first. Endpoints are in [server.md](server.md), the Client's
side in [client/README.md](../../client/README.md).

---

## 7. Environment variables

`.env` sits next to `docker-compose.yml`. Normal settings (team, TBA key, events, options) are not here: they are in the app.
[`deploy/env.example`](../../deploy/env.example) is the commented template. After a change: `cyber-scout restart`.

**Compose** (which card, which port, how much memory)

| variable | default | meaning |
|---|---|---|
| `WEB_PORT`, `WEB_BIND` | `7560`, `0.0.0.0` | where the app is published |
| `MEDIA_DIR` | `./data/media` | the media folder on the host |
| `PUID`, `PGID` | `1000` | who owns `data/` |
| `TZ` | `UTC` | time zone of the api |
| `CS_PREFIX` | `cyber-scout` | name of the project, containers and images; change it to run a second copy |
| `COMPOSE_FILE` | unset | `docker-compose.yml:docker-compose.cpu.yml` without a graphics card |
| `GPU_IDS`, `GPU_DRIVER` | `0`, the NVIDIA hook | card for worker and recorder; `cdi` where only that works (the installer finds out) |
| `PROCESSORS_GPU0`, `PROCESSORS_GPU1` | `0` | extra tracking jobs on card 0 and 1; `PROCESSOR_GPU0_DRIVER`, `_ID` and the same for 1 as above |
| `WORKER_MEM_LIMIT`, `RECORDER_MEM_LIMIT`, `PROCESSOR_MEM_LIMIT`, `API_MEM_LIMIT`, `WEB_MEM_LIMIT` | `12g`, `8g`, `6g`, `1g`, `256m` | memory limits |

**api.** It gets only the variables listed in the compose file, so nothing else in `.env` reaches it.

| variable | default | meaning |
|---|---|---|
| `COOKIE_SECURE` | `auto` | `1` always, `0` never |
| `SESSION_IDLE_DAYS`, `SESSION_MAX_DAYS` | `7`, `30` | signed out after so long unused, or in any case |
| `PASSWORD_MIN`, `MEMBER_PASSWORD_MIN` | `10`, `4` | shortest password for admins and for everyone else |
| `SETUP_CODE_REQUIRED` | `1` | the first-run wizard asks for the code in `setup-code.txt` |
| `SERVER_NAME` | team settings | name a Client shows for this server |
| `SYNC_CACHE_MB` | `256` | space for packed downloads |
| `CS_URL_ALLOW`, `CS_PROBE_LINKS` | unset, `1` | private hosts allowed as video links; check pasted links once |

**Worker, processors, recorder.** They read the whole `.env`. What a person may want to change:

| variable | default | meaning |
|---|---|---|
| `TBA_KEY`, `EVENTS`, `POLL_SECONDS`, `GPU_DEVICE`, `FORCE_CPU`, `HUBCAM`, `PAUSE_PROCESSING`, `DASH_TEAM`, `DASH_GOAL` | | used only while the app has no value for the same setting |
| `WORKER_TRACK` | `auto` | who tracks, see section 5 |
| `CUT_AHEAD` | `8` | livestream only: clips cut ahead (0 = off) |
| `KEEP_VIDEO` | `1` | keep the video of a tracked match |
| `MEDIA_PROXIES`, `PROXY_GPU`, `PROXY_ENCODER` | `1`, `1`, `auto` | small copies for offline use |
| `YT_FORCE_IPV4` | `1` | YouTube often blocks servers on IPv6 |
| `AUTO_SETUP` | `1` | camera set-up by itself |
| `LIVESTREAM` | `1` | `0` switches the recorder off |
| `LIVE_BUDGET_GB`, `LIVE_MIN_FREE_GB` | `60`, `30` | disk rules for recordings |
| `LIVE_KEEP_HOURS`, `LIVE_KEEP_MATCH_HOURS`, `LIVE_KEEP_SEG_DAYS` | `2`, `12`, `2` | how long raw segments stay |
| `LIVE_BACKFILL_MIN` | `60` | when recording starts late, fetch this many minutes back |
| `DCMP_CAPACITY`, `DASH_AWARD_CONTENDER` | per district, `0` | district championship size; count our award chances in the goal odds |

The rest (`OCR_*`, `LS_*`, `DYN_*`, `CONF_*`, `W_*` and more) tune the algorithms. Each is defined with its default and a comment at
the top of the module that uses it, and [pipeline.md](pipeline.md) says what it does where that matters.
