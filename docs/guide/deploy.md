# Running a server: the details

The short version, for whoever looks after the server, is [deploy/README.md](../../deploy/README.md): install, first run,
`cyber-scout`, updates, the folder. This page has what is behind it: the installer, every setting, the containers, several
graphics cards, live streams, https, recipes, and what to do when something is wrong. Start with `cyber-scout doctor`: it
knows most of the last section.

Commands run in the install folder (`/opt/cyber-scout` by default), with `sudo` if your user isn't in the docker group.

## 1. What the installer does

`deploy/install.sh` (Linux, macOS) and `deploy/install.ps1` (Windows) do the same job. In order:

1. Look for a Cyber-Scout already on the machine, also a stopped one, and offer to use it.
2. Ask for the folder and the disk for video. Another disk with at least five times the room is proposed.
3. Test each NVIDIA card **in a container**: first the usual way, then through CDI (`GPU_DRIVER=cdi`). If the list of cards CDI
   uses is out of date, it offers to renew it. With two working cards it offers to use both.
4. Check the port, Docker, free space (20 GB for images; 2 GB without the worker) and memory. Show one plan, ask once.
5. Get the code into `app/`: from a push, a tarball, a local copy, or git. Write `.env` (only what is missing or what you
   asked for) and `install.conf`, and copy the compose files next to them. Files it replaces stay as `.bak-<time>`.
6. Build, start, wait until the app answers, and print the link with the one-time setup code.

A log of every run is in `install.log`. If one container can't start, the others still do, and it says why in plain words.
Without the worker image (`--no-worker`) you get the app without tracking.

**Without Docker** (`--native`, Linux only) the installer does the same steps, but `deploy/native/cs-native.sh` takes the place of
`docker compose`: `build` makes `native/` (Python from uv, the packages at the versions of `server/routers/processing.py`, the web
files, `nginx.conf` made from `web/nginx.conf`), `up` writes one systemd user unit per service (`cyber-scout-worker.service` and
so on) and restarts only what changed. `install.conf` then says `MODE=native`, there is no `docker-compose.yml` in the folder,
and `FORCE_CPU=1` in `.env` takes the place of the CPU compose file. `cyber-scout` works the same. Where this page says
`docker compose exec worker ...`, use `bash app/deploy/native/cs-native.sh exec worker ...`; `... card worker` tries the card.
`deploy/tests/test-native.sh` installs one for real on a throwaway machine; CI runs it.

**Trying it next to a running server.** Use another prefix, folder and port; nothing is shared:

```bash
bash deploy/install.sh --dir ~/cs-try --prefix cs-try --port 7599 --bind 127.0.0.1 --cpu --no-worker --no-updater --yes
curl -s http://127.0.0.1:7599/app/v1/session            # "setup_required": true
bash deploy/install.sh --uninstall --purge --yes --dir ~/cs-try
```

Tests that change nothing on your machine: `bash deploy/tests/test-installers.sh`, `pwsh deploy/tests/test-install.ps1`. CI runs
them on Linux, macOS and Windows (`.github/workflows/installers.yml`).

## 2. Settings

Two places. **In the app** (Admin): the TBA key, team, competitions, whether matches are processed, which card the tracker uses.
They live in `data/app.db`; the api copies what the worker needs to `data/config/worker.json`, which it reads on every pass, so
nothing restarts. **In `.env`**: ports, disks, cards, limits. After a change by hand: `cyber-scout restart`. With the updater
installed, the ones marked * can be changed in Admin, Settings, **This server's own settings**.

| `.env` | default | what it does |
|---|---|---|
| `WEB_PORT`, `WEB_BIND` | `7560`, `0.0.0.0` | where the app listens. A LAN or Tailscale address in `WEB_BIND` publishes it only there |
| `PUID`, `PGID` | `1000` | the user that owns `data/` |
| `TZ` * | `UTC` | the installer writes the machine's own |
| `MEDIA_DIR` | `./data/media` | match video. Move it with `cyber-scout move-media DIR` |
| `COMPOSE_FILE` | | `docker-compose.yml:docker-compose.cpu.yml` on a machine without an NVIDIA card |
| `FORCE_CPU` | | `1` = no card, on a server without Docker |
| `CS_PREFIX` | `cyber-scout` | the name in front of every container and image |
| `GPU_IDS` * | `0` | card(s) for worker and recorder, numbered as in `nvidia-smi -L` |
| `GPU_DRIVER` | | `cdi` where only CDI passes the card; the installer sets it |
| `PROCESSORS_GPU0`, `PROCESSORS_GPU1`, `WORKER_TRACK` * | `0`, `0`, `auto` | [several jobs per GPU](#several-jobs-per-gpu) |
| `WORKER_MEM_LIMIT`, `PROCESSOR_MEM_LIMIT`, `RECORDER_MEM_LIMIT` * | `12g`, `6g`, `8g` | memory caps; also `API_MEM_LIMIT` `1g`, `WEB_MEM_LIMIT` `256m` |
| `PAUSE_PROCESSING` | | `1` = track nothing. Admin's **Process matches** wins over it |
| `YT_FORCE_IPV4` * | `1` | ask YouTube over IPv4 only |
| `LIVESTREAM` * | `1` | `0` = don't record livestreams |
| `LIVE_BUDGET_GB`, `LIVE_MIN_FREE_GB` * | `60`, `30` | disk for recordings, see [live streams](#4-live-streams) |
| `MEDIA_PROXIES`, `PROXY_ENCODER`, `PROXY_GPU` * | `1`, `auto`, `1` | small preview copies of the videos for laptops |
| `CS_URL_ALLOW` * | | private hosts allowed as video sources, e.g. a stream server on your own network |
| `CS_PROBE_LINKS` * | `1` | `0` = don't check a pasted video link right away |
| `COOKIE_SECURE` | `auto` | `auto` = secure cookies when the browser came over https |
| `SESSION_IDLE_DAYS`, `SESSION_MAX_DAYS` * | `7`, `30` | signed out after so many days unused / in total |
| `PASSWORD_MIN`, `MEMBER_PASSWORD_MIN` | `10`, `4` | shortest password for admins / for others, who may have none |
| `SETUP_CODE_REQUIRED` | `1` | `0` = the first account needs no code |
| `SERVER_NAME` | "Cyber-Scout · Team N" | the name Clients and the Android app show |
| `SYNC_CACHE_MB` | `256` | cache for downloads to laptops and phones |

The worker, processors and recorder see all of `.env`. The api gets only the names listed under it in `docker-compose.yml`, so a
new api setting must be added there too. Knobs for developers (`LIVE_*`, `PROC_*`, `DYN_*`, `OCR_*`) are next to their code in
`live/`.

**Paused** means: no results are fetched, nothing is tracked, and the pages are not rebuilt. The livestream is still recorded and
video set-up still works. Every page says so to people who are signed in.

## 3. The containers

| service | what it is | network |
|---|---|---|
| `worker` | the pipeline: results, video, tracking, the site files | |
| `processor-gpu0`, `processor-gpu1` | extra tracking jobs from the same image; none by default | |
| `recorder` | records the livestream and cuts out matches; same image | |
| `api` | FastAPI with SQLite, one process | only reachable through `web` |
| `web` | nginx: app, results, videos, `/downloads/` | the one published port |

`docker compose ps`, `docker compose logs -f worker`, `docker compose up -d --build`. The same logs, without secrets, are in the
app: Machines, This server.

`GPU_IDS` chooses which card of the machine a container gets. Inside it, cards count from 0 again, so the card number in Admin
stays 0 with one card.

### Several jobs per GPU

One worker tracks one match at a time. **Processors** are more copies of it that only track. Set how many run on each card:

```bash
PROCESSORS_GPU0=1        # .env: a match on each of two cards at once
PROCESSORS_GPU1=1
```

* While at least one processor is healthy, the worker leaves tracking to them (`WORKER_TRACK=auto`) and does the rest. `1` makes
  it track too, `0` never.
* Every machine takes the next match from one queue and marks it with a claim, so no match is tracked twice. A processor that
  dies loses its claims after 5 minutes; stopping one gives its match back at once.
* Each job wants 8 to 10 CPU cores and about 300 MB of graphics memory (270 to 340 MB measured). The CPU is usually the limit: a
  second job on the same card only helps when cores are free.
* A card that is out of memory never counts against the match. After two failures in a row a processor rests for 10 minutes.
* `PROCESSOR_GPU0_DRIVER` / `_ID` (and `GPU1`) are for cards that need another way in than the worker's card; the installer
  tests and writes them. With the CPU override, a processor is a CPU job.

More computers can help without touching the server: Machines, **Add a machine**.

## 4. Live streams

The recorder records each followed event's stream on its dates (from TBA, one day around them included), and cuts every match out
about 20 seconds after the buzzer, with teams, score and times read off the broadcast's graphics. It doesn't wait for YouTube
uploads or TBA.

* **Which stream:** Video setup shows it. Webcasts listed on TBA are found by themselves. The one marked as main or wide wins,
  then the one dated today, then one an admin added.
* **Results always, tracking when the camera is known.** A match is tracked from the stream once that stream has a field box and a
  camera file. The camera sets itself up from the first minutes recorded; a good result is used right away and marked as not
  checked by a person. The by-hand tool is on the same page: read the video, check the picture, save.
* **Matches the graphics didn't give** are cut by TBA's start time instead.
* **Interruptions:** the recorder fetches short numbered pieces and picks up where it stopped, as long as the stream still has
  them.
* **Disk** (`MEDIA_DIR/live`): about 2 GB an hour, at most `LIVE_BUDGET_GB` per stream. Footage without a match goes after 2
  hours, the rest after 12, finished streams after 2 days, sooner under `LIVE_MIN_FREE_GB` free. Match clips stay.
* **An event without uploads:** Video setup, **Only use the livestream**. Uploads are then never looked for.
* Outside the event's dates (a test): `LIVE_ANY_DATE=1` in `.env`.

A laptop can record too (**Recording only** on Machines): a second stream, or a backup of the same one.

## 5. https, phones and links

The server speaks plain http. Put something that ends TLS **on the same machine** in front: a tunnel program, `tailscale serve`,
or a reverse proxy. nginx believes `X-Forwarded-Proto` and `X-Forwarded-For` only from that machine; from anywhere else they are
ignored. A proxy on another computer works, but needs `COOKIE_SECURE=1`, and all its visitors count as one address.

Why it matters: phones can keep pages for a dead network only on https. With an https address known, a phone that opened the http
one gets a button that signs it in there.

The addresses used in links, QR codes and install lines are learned from the ones admins use the app on. An https address comes
first, unless it has been quiet for a week while another one was used. Admin, Settings, **Addresses** shows them; **Change them**
fixes the list.

## 6. Updating and changing the code

* A released server: the web app's Update button, `cyber-scout update`, or `deploy/push.sh` again. See
  [deploy/README.md](../../deploy/README.md) and [deploy/updater/README.md](../../deploy/updater/README.md).
* Your own change: commit it, then `bash deploy/push.sh user@server`. Only committed files are sent, checked by SHA-256, and a
  broken upload continues where it stopped. `api` and `web` rebuild quickly; the worker's big layer only rebuilds when the
  `Dockerfile` changes above its first `COPY` of the code.
* Every web file is requested with a version, so browsers never mix old and new. An open tab keeps the old page until it is
  reloaded.
* Clean up old images by id. `docker image prune` also removes other projects' images.

**Schema changes** only ever add tables and columns, at the first start, so the version before still works after a rollback.
`cyber-scout update` and the updater copy the database before.

**While a stream is recorded** an update or restart leaves a gap in the recording. The installer,
`cyber-scout restart` and the buttons in Admin say so first.

## 7. Backups

`cyber-scout backup` writes `backups/cyber-scout-<time>.tar.gz`: a consistent copy of `app.db`, `.env`, the settings, cameras,
tracked matches, the detector and the site. Not in it: match video, and what the server can fetch again. The file is read back before
it counts. The time goes to `data/config/last-backup.json`, and Admin, Status warns before a competition when the last one is
missing or older than a week.

`cyber-scout restore FILE` reads the whole file first and changes nothing if it is damaged. What was there moves to
`before-restore-<time>/`; `.env`, videos and a detector that is there stay. `install.sh --uninstall --purge` leaves `backups/` and files
that aren't Cyber-Scout's.

**Moving the videos:** `cyber-scout move-media DIR` copies while the server runs, stops it only for the last files, compares the two
folders, then switches. If it is interrupted, the server goes on with the old folder, and the same command continues. The old folder
stays until you delete it.

By hand, never copy a live `app.db` alone: recent changes can still be in `app.db-wal`. Use sqlite's own `.backup`.

## 8. Recipes

Run worker tools as the user that owns the data (`PUID:PGID`), or files end up owned by root:

```bash
W="docker compose exec -u 1000:1000 -e HOME=/tmp -w /app worker"
```

**Track a match again.** Delete `data/events/<event>/matches/<match>.json`. One that failed for good: Machines, **Given up on**,
**Try again**. From the video the server kept, also while paused:

```bash
$W python live/reprocess.py /data /media 2026wasam --only 2026wasam_qm12,2026wasam_qm17 --jobs 1 --gpus 0
```

**Track one next:** Machines, **What waits**.

**Rebuild the pages** without tracking anything (the worker does it by itself unless it is paused):

```bash
$W python -c "
import sys; sys.path.insert(0, '/app/live'); import worker as W
key, events = W.load_config(); tba = W.TBA(key, W.os.path.join(W.DATA, 'tba'))
for ev in events: W.build_site(ev, tba)"
```

**Rebuild the replay** (earlier moments of the event), in this order. The team is the one set in the app:

```bash
$W python -m live.strategy.dashboard /data 2026wasam --site --snapshots
$W python -m live.scouting /data 2026wasam --snapshots
$W python -m live.strategy.goals /data 2026wasam --selection-snapshots --all
```

**Preview videos** for matches tracked before previews existed (about 27 MB a match, 480p, no sound):

```bash
$W python -m live.proxies /data /media 2026wasam
```

**Locked out.** `cyber-scout password` lists the accounts, `cyber-scout password NAME` prints a new password and signs that person out
everywhere. When no admin account is left, make one of an account with a real password (it is switched on again, too):

```bash
docker compose exec api python -m server.manage make-admin <username>
```

**Laptop programs:** `cyber-scout clients client/dist` fills `data/downloads/`. Without it, Machines and Teammates can't offer an
install line. A separate public site with all downloads is optional: [site/README.md](../../site/README.md).

## 9. Troubleshooting

`cyber-scout doctor`, Admin, Status and the Machines page name most problems with the fix. Behind them:

| what you see | why, and what to do |
|---|---|
| "The tracker isn't running" | no sign of the worker for 5 minutes. `docker compose ps -a`, then `docker compose up -d worker` prints Docker's reason. After a driver or kernel update it is usually the graphics card: run the installer again, it tests every card |
| "Processing is paused" | Machines, **Resume processing** |
| "waiting for video setup" | the event has no camera yet: Video setup |
| The robot detector is missing or damaged | Admin, Status, **Upload robot.onnx** (at the server's own address, not through a Client), or save it as `data/models/robot.onnx`. Noticed by itself |
| "no match video yet" | checked again by itself. Nothing on YouTube for days: use the stream |
| A match takes 20 minutes with an NVIDIA card | the tracker fell back to the CPU. `docker compose exec worker nvidia-smi` must work; other programs may fill the card's memory |
| YouTube: "confirm you're not a bot", 403, no formats | keep `YT_FORCE_IPV4=1`. If it stays, yt-dlp is too old: update with **Also update yt-dlp** ticked, or follow the head of `live/requirements-ytdlp.txt` and rebuild the worker |
| Recorder "no source" | no stream on this event: Video setup |
| The recorder isn't running | `cyber-scout restart recorder`; `cyber-scout logs recorder` says why it stopped |
| Recorder waits | the stream isn't live. Checked every 2 minutes, after a stream ended every 10 |
| "the media folder can't be written" | `sudo chown <PUID>:<PGID> <folder>`, then restart |
| "the server's video disk doesn't answer" | a network disk hangs: check it. The rest of the app goes on, and it is tried again by itself |
| Disk full | `data/` below 5 GB or video below 30 GB is flagged on Status. Move the video, or lower `LIVE_BUDGET_GB` |
| An old page after an update | reload the page |
| Signed out, or 429 | too many wrong passwords: 10 per person and address in 15 minutes. Wait, or `cyber-scout password NAME` |
| Someone without a password can't sign in | sign-in without a password is off by default: Admin, Teammates, **Sign-in rules**, or give them a link |
