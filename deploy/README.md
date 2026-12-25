# Cyber-Scout server

For whoever looks after the server: install it, update it, back it up. Every setting and how the parts work:
[docs/guide/deploy.md](../docs/guide/deploy.md). Laptops: [client/README.md](../client/README.md).

## Install

One computer that stays on. **Linux with an NVIDIA card** is best, with Docker (and the NVIDIA Container Toolkit) or
[without it](#linux-without-docker); macOS and Windows work with Docker Desktop. The installer looks at the machine first, asks what it can't know, shows **one plan** and
starts after one yes. The first build takes 5 to 20 minutes and wants 20 GB free for Docker. It ends with **one link**: open it
and make your admin account.

Linux, macOS:

```bash
curl -fsSL https://raw.githubusercontent.com/Grindlewalt/Cyber-Scout/main/deploy/install.sh | bash
```

From a laptop that has this repository, over ssh (the server then needs no access to GitHub):

```bash
bash deploy/push.sh pat@192.168.1.20 --model ~/Downloads/robot.onnx
```

Windows 10/11, in PowerShell:

```powershell
irm https://raw.githubusercontent.com/Grindlewalt/Cyber-Scout/main/deploy/install.ps1 -OutFile install.ps1
powershell -ExecutionPolicy Bypass -File install.ps1
```

* **The robot detector isn't in the code, and isn't published anywhere.** `robot.onnx` finds the robots in the video; without it
  everything works except tracking. It comes from another Cyber-Scout server (`data/models/robot.onnx` there) or from training
  your own (`live/train`). Give it with `--model FILE`, or later with **Upload robot.onnx** in Admin, Status, or save it as
  `<folder>/data/models/robot.onnx` (no restart).
* **The Client for laptops** comes along when it is published where the code came from. If not, the installer says so: laptops and
  phones then use the address in a browser, and `cyber-scout clients FOLDER` adds the programs once you have built them
  ([client/README.md](../client/README.md)).
* **A Cyber-Scout is on the machine already:** the installer finds it and offers to use it, with its accounts, notes and
  results. With `--yes` it never picks one by itself.
* **Video goes to the big disk** if there is one: about 2 GB per hour of recorded stream, 100 MB per match.
* **Two graphics cards:** it tests each one in a container and offers to track a match on both at once.
* **The docker group:** Linux users outside it need `sudo` for Docker. The installer asks whether to add you, because it makes
  your user as good as root on that machine. Without it everything works except updating and changing server settings from the
  web app; do those here with `cyber-scout`.

`--dry-run` changes nothing, `--help` lists every option. Running it again updates or repairs: `data/` and `.env` stay.

| | Linux | macOS | Windows |
|---|---|---|---|
| default folder | `/opt/cyber-scout` | `~/CyberScout` | `%USERPROFILE%\CyberScout` |
| graphics card | NVIDIA | no (Docker can't use it) | NVIDIA through WSL2 |
| update | in the web app, or `cyber-scout update` | `cyber-scout update` | run the installer again |
| remove | `--uninstall` | `--uninstall` | `-Uninstall` |

Uninstalling keeps the folder. With `--purge` (`-Purge`) it deletes the server's data too, after you type `DELETE`; `backups/` and
files that aren't Cyber-Scout's stay. A Mac without Docker, using its own graphics chip: [macos/README.md](macos/README.md). ARM
machines run the worker emulated, which is slow.

### Linux without Docker

```bash
curl -fsSL https://raw.githubusercontent.com/Grindlewalt/Cyber-Scout/main/deploy/install.sh | bash -s -- --native
```

The same server as normal services of your user (systemd), with the same `cyber-scout` command. Python and every package go into
`<folder>/native`; from the system it needs `nginx` and `ffmpeg`, which it installs with `sudo` after asking. Without Docker on
the machine the installer offers this by itself.

* **It needs** an x86-64 Linux with systemd and, for the card, NVIDIA driver 580 or newer. No CUDA and no container toolkit to
  install. About 1.8 GB to download with a card, and 7 GB of disk instead of 20. Run it as your own user, not with `sudo`.
* **Not there yet:** updating from the web app and changing This server's own settings there. Use `cyber-scout update`, and
  `.env` with `cyber-scout restart`.
* **Switching** keeps accounts, results and settings: run the installer with `--native` on a server that uses Docker, or with
  `--docker` on one that doesn't. Back up first (`cyber-scout backup`).
* Containers keep the parts further away from the rest of the machine. Without them the services still can't write outside their
  own folders where the system allows that, but for a server with a public address Docker is the safer choice.

## First run

Open the link. Four short steps: your admin account, a free Read API key from thebluealliance.com/account, your team number
with its event, and a page that shows live what works and what is left. Then:

* **Admin, Teammates:** everybody gets a link or a QR code that signs them in.
* **Machines, Add a machine:** laptops and PCs that help with tracking.
* **Admin, Status:** what is still missing before a competition.

Lost the setup code? `cat <folder>/data/setup-code.txt`. Locked out later? `cyber-scout password` lists the accounts, and
`cyber-scout password NAME` gives that one a new password.

## Looking after it: `cyber-scout`

The installer adds this command on Linux and macOS (`bash <folder>/app/deploy/cyber-scout` is the same).

| | |
|---|---|
| `cyber-scout status` | is it well: address, tracking, disks, last backup, what is wrong |
| `cyber-scout doctor` | more checks, each with how to fix it |
| `cyber-scout logs worker` | what the tracker is doing (also `recorder`, `api`, `web`) |
| `cyber-scout backup` | accounts, notes, picklists, settings and results in one file (not the video) |
| `cyber-scout restore FILE` | put such a file back |
| `cyber-scout move-media DIR` | move the match videos to another disk |
| `cyber-scout update` | the newest version, from where this one came from |
| `cyber-scout password NAME` | a new password for somebody who is locked out |
| `cyber-scout restart` | after changing `.env`, or when something hangs |
| `cyber-scout clients FOLDER` | the Client programs this server hands to laptops |

It asks before anything that changes data, and keeps what was there: a restore moves the current data to
`before-restore-<time>/`, and `move-media` leaves the old copy until you delete it. Stopping either with Ctrl+C changes nothing or
finishes the step, and starts the server again. `update` and `restart` interrupt a stream recording for as long as the restart
takes: do them between matches.

**Back up before every competition**, and copy the file to another computer (`--to DIR`, or a USB stick). It holds password
hashes and your TBA key: keep it private. A new server from a backup: `install.sh --restore FILE`.

## Updates

* **In the web app** (Linux): Admin, Status, **Check for updates**, **Update now**. It backs up the database, rebuilds, checks
  that everything is healthy, and goes back by itself if not. A small service on the server does it, which the installer offers
  to set up; it needs your user in the docker group. How it works: [updater/README.md](updater/README.md).
* **On the server:** `cyber-scout update`. It gets the code from where the server was installed from (`install.conf`).
* **Installed with `push.sh`:** run the same line again on the laptop.

## Machines that process video

| | what you need | the one thing to do | a match takes about |
|---|---|---|---|
| the server | an NVIDIA card | nothing | 3.5 min (fixed wide camera), up to 9.5 (moving program feed) |
| its second card | a card that works in containers | say yes in the installer, or Admin, Settings, This server's own settings, **Matches at once on graphics card 1** | the same, two at once |
| a laptop or PC, tracking | NVIDIA (GTX 16xx or newer) or Apple silicon | Machines, **Add a machine** | by card; 5 to 6 min on an Apple M2 |
| a laptop or PC, Recording only | any computer with a good connection | Machines, **Add a machine** | it cuts clips; another machine tracks them |
| a server without a card | | nothing | about 20 min |

Measured on RTX 3060-class cards, not promised. The Machines page shows who works on what. **Pause and resume** everything: Admin,
Settings, **Process matches**. It counts from the next match on (the one being tracked is finished) and wins over
`PAUSE_PROCESSING` in `.env`.

## What is in the folder

```
<folder>/
  docker-compose.yml       the services
  docker-compose.cpu.yml   for machines without an NVIDIA card (switched on by COMPOSE_FILE in .env)
  .env                     port, disk, cards, limits: see app/deploy/env.example
  install.conf             where the code came from
  app/                     the code
  native/                  only without Docker: Python, the packages, the web files (made again by the installer)
  updater/                 the update service, its settings and database backups (if installed)
  backups/                 what cyber-scout backup made
  data/                    everything that matters
    app.db                 accounts, settings with the TBA key, picklists, notes   (secret)
    config/worker.json     the worker's copy of the settings                       (secret)
    models/robot.onnx      the robot detector
    events/<key>/          cameras, tracked matches, robot fixes
    site/api/              what the app shows (rebuilt by itself)
    downloads/             the Client for laptops
    media/                 match video, unless MEDIA_DIR points elsewhere
```

The TBA key, team, competitions and tracking switches live in **Admin**, not in files.

## Reaching it

* **Same network:** the address the installer printed. **From elsewhere:** Tailscale on the server and the devices, nothing to
  open.
* **Public:** put a TLS proxy or tunnel in front that passes `X-Forwarded-Proto: https`, with its own sign-in if it offers one.
  The address then looks like `https://scout.example.org`. Read [docs/guide/security.md](../docs/guide/security.md) first.
* **Phones without a network** only work when the app was opened over **https** before: browsers keep pages only there. On plain
  `http://` use the Client on a laptop, or `tailscale serve`. If the server has both kinds of address, a phone on http is
  offered the https one.
* Links and QR codes use the address the server knows as its own: Admin, Settings, **Addresses**.

## Common questions

* **A robot has the wrong team:** report it in the app. It waits in Check robots for a strategist, then changes that match.
* **A match failed:** Machines, **Given up on**, try again. **Track a finished match again:** delete
  `data/events/<event>/matches/<match>.json`; it goes back into the queue.
* **A new venue:** Video setup. The stream's camera sets itself up; if it can't, the page takes you through it by hand.
* **The tracker isn't running:** `cyber-scout doctor`. More: [docs/guide/deploy.md](../docs/guide/deploy.md), Troubleshooting.
