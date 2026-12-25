# Cyber-Scout server

Records and downloads an event's match video, tracks all six robots and the fuel, works out which robot is which team,
and serves the scouting app that your team signs in to. This page is for whoever looks after the server. Laptops:
[`client/README.md`](../client/README.md). How it all works: [`docs/guide/`](../docs/guide/README.md).

## Install

You need one computer that stays on: **Linux** with an NVIDIA card is best (Docker and the NVIDIA Container Toolkit). macOS
and Windows work with Docker Desktop. The installer looks at the machine first, asks what it can't know, shows **one plan**
and starts after one yes. It ends with **one link**: open it and make your admin account.

On the server (Linux, macOS):

```bash
curl -fsSL https://raw.githubusercontent.com/Grindlewalt/Cyber-Scout/main/deploy/install.sh | bash
```

From a laptop that has this repository, over ssh (the server then needs no internet access to GitHub):

```bash
bash deploy/push.sh pat@192.168.1.20 --model ~/Downloads/robot.onnx
```

Windows 10/11, in PowerShell:

```powershell
irm https://raw.githubusercontent.com/Grindlewalt/Cyber-Scout/main/deploy/install.ps1 -OutFile install.ps1
powershell -ExecutionPolicy Bypass -File install.ps1
```

* **The robot detector isn't in the code.** `robot.onnx` finds the robots in the video; without it everything works except
  tracking. Copy it from another Cyber-Scout server (`data/models/robot.onnx`) or ask your team, then give it with
  `--model FILE`, or put it at `<folder>/data/models/robot.onnx` later (no restart).
* **A Cyber-Scout is on the machine already** (an older install, a reinstalled system): the installer finds it and offers to
  use it, with its accounts, notes and results. It never picks one by itself with `--yes`.
* **Video goes to the big disk** if there is one: about 2 GB per hour of recorded stream, 100 MB per match.
* **Two graphics cards**: it tests each one in a container and offers to track a match on both at once.
* **The docker group**: Linux users outside it need `sudo` for Docker. The installer asks whether to add you, because it makes
  your user as good as root on that machine. Without it everything works except updating and changing server settings from
  the web app; do those here with `cyber-scout`.

`--dry-run` shows what it would do and changes nothing; `--help` lists every option. Running it again updates or repairs:
`data/` and `.env` stay.

| | Linux | macOS | Windows |
|---|---|---|---|
| default folder | `/opt/cyber-scout` | `~/CyberScout` | `%USERPROFILE%\CyberScout` |
| graphics card | NVIDIA | no (Docker can't use it) | NVIDIA through WSL2 |
| update from the web app | yes | no: `cyber-scout update` | no: run the installer again |
| remove it | `--uninstall [--purge]` | `--uninstall [--purge]` | `-Uninstall [-Purge]` |

Uninstalling keeps the folder; `--purge` also deletes it (all data) after you type `DELETE`. A Mac without Docker, using its
own graphics chip: [`macos/README.md`](macos/README.md). ARM machines run the worker emulated, which is slow.

## First run

Open the link. The setup asks for the admin account, a TBA Read API key (thebluealliance.com/account), your team number, the
season goal and the competitions to follow. Then:

* **Admin -> Teammates**: invite people. Everybody gets a link or a QR code that signs them in.
* **Machines -> Add a machine**: laptops and PCs that help with tracking.
* **Admin -> Status**: what is still missing before a competition.

Lost the setup code? `cat <folder>/data/setup-code.txt`. Locked out later? In the folder:
`docker compose exec api python -m server.manage users` (with `sudo` if Docker needs it), then `... server.manage reset-password <username>`.

## Looking after it: `cyber-scout`

The installer adds this command on Linux and macOS (`bash <folder>/app/deploy/cyber-scout` is the same).

| | |
|---|---|
| `cyber-scout status` | is it well: address, tracking, disks, last backup, what is wrong |
| `cyber-scout doctor` | more checks, each with how to fix it |
| `cyber-scout logs worker` | what the tracker is doing (`recorder`, `api`, `web`) |
| `cyber-scout backup` | accounts, notes, picklists, settings and results in one file (not the video) |
| `cyber-scout restore FILE` | put such a file back |
| `cyber-scout move-media DIR` | move the match videos to another disk |
| `cyber-scout update` | the newest version, from where this one came from |
| `cyber-scout restart` | after changing `.env`, or when something hangs |
| `cyber-scout clients FOLDER` | the Client programs this server hands to laptops |

It asks before anything that changes data, and keeps what was there: a restore moves the current data to
`before-restore-<time>/`, and `move-media` leaves the old copy until you delete it.

**Back up before every competition**, and copy the file to another computer (`--to DIR`, or a USB stick). It holds password
hashes and your TBA key: keep it private. A new server from a backup: `install.sh --restore FILE`.

## Updates

* **From the web app** (Linux): Admin -> Status -> Check for updates -> Update now. A small service on the server does it: it
  backs up the database, rebuilds, checks that everything is healthy and goes back by itself if not. The installer offers to
  set it up; it needs your user in the docker group. Details and security: [`updater/README.md`](updater/README.md).
* **On the server**: `cyber-scout update`. It gets the code from where the server was installed from (`install.conf`): GitHub,
  or a downloads site.
* **Installed with `push.sh`**: run the same line again on the laptop.

## Machines that process video

| | what you need | the one thing to do | a match takes about |
|---|---|---|---|
| the server | an NVIDIA card | nothing | 3.5 min (fixed wide camera), 7.5-9.5 min (moving program feed) |
| its second card | a card that works in containers | say yes in the installer, or Admin -> Settings -> This server's own settings -> Matches at once on graphics card 1 | the same, two at once; 8-10 CPU cores each |
| a laptop or PC, tracking | NVIDIA (GTX 16xx or newer) or Apple silicon | Machines -> Add a machine | like the server, by card; 5-6 min on an M2 |
| a laptop, clips only | any computer with a good connection | Machines -> Add a machine | it cuts clips; another machine tracks them |
| a Mac as the server | Apple silicon | [`macos/README.md`](macos/README.md) | 5-6 min on an M2 |

Times are measurements on RTX 3060-class cards and one M2, not promises. The Machines page shows who works on what. **Pause
and resume** tracking in Admin -> Settings; it works without a restart and overrides `PAUSE_PROCESSING` in `.env`.

## What is in the folder

```
<folder>/
  docker-compose.yml       worker + recorder + processors (extra tracking) + api + web (nginx, port 7560)
  docker-compose.cpu.yml   for machines without an NVIDIA card (switched on by COMPOSE_FILE in .env)
  .env                     port, disk, cards, limits: see env.example
  install.conf             where the code came from
  app/                     the code
  updater/                 the update service, its settings and database backups (if installed)
  backups/                 what cyber-scout backup made
  data/                    everything that matters
    app.db                 accounts, settings (with the TBA key), picklists, notes   (secret)
    config/worker.json     the worker's copy of the settings                         (secret)
    models/robot.onnx      the robot detector
    events/<key>/          calibration, tracked matches, fixes
    site/api/              what the app shows (rebuilt by itself; signed-in users only)
    downloads/             the Client for laptops
    media/                 match video, unless MEDIA_DIR points elsewhere
```

App settings (key, team, competitions, recorder, tracking) live in **Admin**, not in files.

## Reaching it

* On the same network: the address the installer printed. From elsewhere: Tailscale on the server and the devices works
  without opening anything.
* Public: put a TLS proxy or tunnel in front (it must pass `X-Forwarded-Proto: https`), with its own sign-in if it offers one.
  Then the address looks like `https://scout.example.org`.
* **Phones without a network** only work when the app was opened over **https** before: browsers allow a saved copy only
  there. On plain `http://` use the Client on a laptop, or `tailscale serve`.
* Only the sign-in page and `/downloads/` (the Client) are open to everyone; results and videos need a signed-in user.
  Sign-ins, invite links and machine codes are rate-limited per address.

## Common questions

* **A robot has the wrong team:** a scout reports it in the app; it waits in Check robots for a strategist and then
  changes that match.
* **Track a match again:** delete `data/events/<event>/matches/<match>.json`; it goes back into the queue.
* **A new venue:** Video setup: the stream's camera sets itself up, or press Set it up by hand. Training the detector:
  [`live/train/README.md`](../live/train/README.md).

## Live streams: results without waiting for YouTube

The `recorder` service records each followed event's live stream while the event is on (its dates on TBA) and
cuts every match out of it about 20 s after the final buzzer, with teams, score, and start and end times read
off the broadcast overlay. The final score comes from the results screen, so it includes penalties. The worker
uses these clips right away. It does not wait for the per-match YouTube uploads or for TBA to post the result.

* **Which stream:** the event's livestream source on the **Video setup page**. TBA webcasts are discovered as
  livestream sources. If there are several, the recorder uses the one marked primary or *wide*, then the
  webcast dated today, then one you added. One stream is recorded per event.
* **Fast results (always):** each match row on the site gets `live` data: stream teams, score, start/end time,
  and a link to the clip (`/media/live/...`). Until TBA posts, the row shows the stream's score
  (`score_source: "livestream"`, state `live`). Playoff matches TBA hasn't created yet are listed from the
  stream too.
* **Robot tracking from the stream** works only when the stream shows a **fixed field view the tracker is
  calibrated for**. That needs both of these:
  1. a **field** (or **overhead**, if it is an inset) box on the livestream source in the layout editor, and
  2. a calibration of that camera: it sets itself up from the first minutes recorded, or by hand in Video setup, on the livestream source.

  Most event streams are a switching program feed with no fixed overhead camera. Those get **fast results
  only**, and each match is tracked from its per-match upload once that appears, as before. When the stream *is* trackable, a match is tracked as soon as its clip
  exists. Teams come from TBA's schedule, or from the stream if TBA has no lineup yet. When TBA posts, the
  worker checks the lineup (if it differs, the match is re-tracked) and re-runs the shot analysis with TBA's
  score breakdown. If the stream clip turns out to be the wrong match, or fails twice, the upload path takes
  over.
* **Status:** `GET /app/v1/events/<ev>/livestream` (any signed-in user), from
  `data/events/<ev>/livestream.json`. It reports the state (recording, waiting, stream_over, idle, error,
  no_source, disabled), how far it is behind live, analyser progress, the last match detected with recent
  matches, disk use, errors, and whether the stream is trackable. `cyber-scout logs recorder` shows
  the same.
* **Surviving problems:** the recorder fetches the stream's 5 s chunks by sequence number. After a network
  drop, an expired URL or a container restart it resumes where it stopped and fills the gap (YouTube keeps
  the chunks). A crashed recorder is restarted with back-off. A channel `/live` URL that moves to a new
  video starts a new recording directory.
* **Disk** (`MEDIA_DIR/live`): about 2 GB per hour of stream. Each stream is held under
  `LIVE_BUDGET_GB` (default 60). Non-match footage goes after 2 h, match footage after 12 h, and clips are
  kept. Segments of finished streams are deleted after 2 days, or sooner when the disk has less than
  `LIVE_MIN_FREE_GB` (default 30) free.
* Settings (`.env`): `LIVESTREAM=0` turns the recorder off. Also `LIVE_BUDGET_GB`, `LIVE_MIN_FREE_GB`,
  `LIVE_BACKFILL_MIN` (on first start, also record this many minutes the stream already played; default 60),
  and `LIVE_DIR` (default `MEDIA_DIR/live`).

## Sync & clients

Laptops (Cyber-Scout Client) and phones (offline mode of the web app) keep a full local copy of each event's
data and queue changes while offline; the contract is `docs/SYNC.md`. The server side is part of the `api`
service, nothing extra to run:

* `GET /app/v1/info` (no sign-in): name + version, used by "Test connection". The version is the git short sha
  the installer or the updater built the image from (`GIT_SHA`), else the
  contents of an `app/VERSION` file, else `src-<hash of the code>` (still changes on every code change).
  `SERVER_NAME=...` in `.env` sets the display name (default "Cyber-Scout · Team <n>").
* `/app/v1/sync/*` (any signed-in role): event list, per-event file manifest with delta cursors, bundles (one
  gzip tar for many files, resumable), media list. Bundles are cached in `data/cache/sync/bundles` (6 h, at
  most `SYNC_CACHE_MB`, default 256 MB, oldest first) and the manifest index in `data/cache/sync/index`; both are
  disposable. A full event (~340 files, 95 MB of JSON) is ~20 MB gzipped in two bundles.
* The api container mounts `MEDIA_DIR` **writable** at `/media`: clips and recordings from helping computers, and videos
  that people upload, are saved by the api. nginx serves the files (read-only).
* **The Client for laptops**: `data/downloads/`, served without a sign-in at `/downloads/` (Client builds and
  `get-client.sh` / `get-client.ps1` only; nginx refuses every other name). The installer fills it; `cyber-scout clients
  FOLDER` replaces the builds.
* **Media proxies**: after a match's video is kept, the worker writes a small copy for clients,
  `MEDIA_DIR/<ev>/proxy/<match>.mp4` (≤480p, ~1 Mb/s, no audio, ~27 MB per match). Settings (`.env`):
  `MEDIA_PROXIES=0` turns it off; `PROXY_GPU` (default `1`, GPU index *as the worker container sees it*) and
  `PROXY_ENCODER=auto|cpu|nvenc`. Without a working NVENC it uses 2 CPU threads, niced (~25 s per match, in the
  background). For matches processed before this existed (does not touch anything else):

      docker compose exec worker python -m live.proxies /data /media <event>            # whole event
      docker compose exec worker python -m live.proxies /data /media <event> --only qm12 f1m1

  Disk: ~2 GB per 75-match event on `MEDIA_DIR`.
* Writes from clients carry `Idempotency-Key`; the API remembers answers for 48 h per account (table
  `idempotency` in `data/app.db`), so a change resent after a dropped connection is applied once.

## API settings (.env)
The api container has no `env_file`: compose passes it an explicit allowlist of `.env` values, each with the default
from `server/config.py`, so nothing else in `.env` (a legacy `TBA_KEY`, worker options) reaches it:

| variable | default | meaning |
|---|---|---|
| `SESSION_IDLE_DAYS` | `7` | signed out after this many days unused |
| `SESSION_MAX_DAYS` | `30` | signed out after this many days regardless |
| `PASSWORD_MIN` | `10` | admin password minimum length |
| `MEMBER_PASSWORD_MIN` | `4` | minimum for other accounts when they set a password |
| `SETUP_CODE_REQUIRED` | `1` | `0` = first-run setup without the code in `data/setup-code.txt` |
| `COOKIE_SECURE` | `auto` | `1` / `0` / `auto` (Secure when the proxy sends `X-Forwarded-Proto: https`) |
| `TZ`, `PUID`, `PGID` | `UTC`, `1000`, `1000` | as for the other services |

Change one in `.env` (several are in Admin -> Settings too), then `cyber-scout restart api`. A new api setting must be added to
the api service's `environment:` in `docker-compose.yml`.

## Hardening options (.env)
- `GPU_IDS` (default `0`; e.g. `1` or `0,1` — numbering from `nvidia-smi -L`; inside the container the cards count from 0, so leave `GPU_DEVICE=0`).
- `WEB_BIND` (default `0.0.0.0`): set a LAN or Tailscale IP to publish the site only there (an explicit address means no IPv6 listener).
- `WORKER_MEM_LIMIT`, `RECORDER_MEM_LIMIT`, `API_MEM_LIMIT`, `WEB_MEM_LIMIT`: per-container memory caps.
- `CS_URL_ALLOW`: comma-separated hosts/CIDRs the worker may fetch even though they're private (e.g. a LAN OBS HLS server). Otherwise video sources must be public http(s) URLs or absolute paths under the media/data directories.
