# The updater

A small program on the server that does what the **Update** button in Admin asks for. It runs as the owner of the install folder,
outside the containers. The web app itself can't run anything: it only leaves a request in a file.

You may not need it: `cyber-scout update` does the same from a terminal, and `deploy/push.sh` sends a new version from a laptop.

## Install, remove

`deploy/install.sh` offers it on Linux with systemd. Later, or by hand:

```bash
cd /opt/cyber-scout                                             # your install folder
sudo ./app/deploy/updater/install-updater.sh                    # --user instead of sudo: for this user only
sudo ./app/deploy/updater/install-updater.sh --uninstall
```

The folder's owner must be in the `docker` group, which is as good as root on that machine. Needs systemd, Python 3.8 or newer,
git and Docker Compose. It puts the program, its settings (`updater.conf`), log and backups into `updater/` in the install folder,
and three systemd units named after `CS_PREFIX`: `cyber-scout-updater.service`, `.path` (reacts to a request at once) and `.timer`
(every minute: a sign of life, the containers' state, and a daily look for a new version).

## Where the code comes from

Set in `updater/updater.conf`, on the server only. The web app can't see or change it.

| | |
|---|---|
| `SITE` | a Cyber-Scout downloads site, e.g. `http://192.168.1.20:7580`: its code archive, checked against its `SHA256SUMS` |
| `REMOTE`, `BRANCH` | used when `SITE` is empty: a git repository, the public one by default, and `main` |
| `SSH_KEY` | for a [private repo](#private-repo) |
| `AUTO_CHECK_HOURS` | `24` |
| `MIN_FREE_GB`, `HEAVY_BUILD_GB`, `LIGHT_BUILD_GB` | `1.0`, `3.5`, `0.3`: free disk to keep, and what a big or small rebuild is taken to need |
| `HEALTH_TIMEOUT`, `BUILD_TIMEOUT` | `300`, `5400` seconds |
| `DB_BACKUPS_KEEP` | `5` |
| `YTDLP` | `1`; `0` removes the "also update yt-dlp" choice |

Whoever can publish there decides what runs on your server.

## What it does

**Check** fetches the newest version and reports what is new, what would be rebuilt and how much disk that takes.

**Update**

1. stops if the disk is too full;
2. copies the database to `updater/backups/`;
3. puts the new code in `app/` (on the local branch `cs-deployed`) and new compose files next to it, keeping the old ones as
   `.bak-<time>`;
4. marks the running images `:cs-rollback`, builds, and restarts what changed;
5. waits until every container is healthy and the page answers;
6. removes this project's old images, one by one. It never touches other projects' images;
7. notes the new version in `install.conf` (and makes that file if there is none), and fetches the Client programs of that version for
   laptops. If only this fails, the update still counts.

If a step fails, it puts the old version back by itself and says why, with the last lines of the container's log. It never changes
`data/`, and never restores the database by itself. The match being tracked during the restart is done again.

**Go back** returns to the version before, usually without building.

**Settings** (Admin, Settings, **This server's own settings**) changes a fixed list of names in `.env`, `ENV_KEYS` in
`cs-updater.py`: graphics cards, tracking jobs, memory limits, previews, the recorder, time zone, session lengths. Never keys,
ports, folders or user ids. Every value is checked, the old `.env` goes to `updater/env-backups/`, and it comes back if the
containers don't start.

**The state of the containers** goes to the app every minute, with Docker's own reason when one can't start, and how the
`cyber-scout` command is called on this server, so pages can show a line that works.

**Also update yt-dlp:** pins the newest version of the YouTube downloader, with checksums. The list is made in a throwaway
container and accepted only if it contains nothing but versions and checksums.

**Your own changes** in `app/` are saved as a local commit first, so nothing is lost.

## From a terminal

```bash
cd /opt/cyber-scout
python3 updater/cs-updater.py --stack "$PWD" status                              # also: check, services
python3 updater/cs-updater.py --stack "$PWD" apply                               # with --ytdlp, or: rollback
python3 updater/cs-updater.py --stack "$PWD" env PROCESSORS_GPU1=2 TZ=           # an empty value removes the line
tail -f updater/update.log
```

A database from before an update: stop the containers, copy the file from `updater/backups/` over `data/app.db`, delete
`data/app.db-wal` and `data/app.db-shm`, start again.

## The request

The api writes `data/config/update-request.json` and reads `update-status.json`. An admin has to ask, and each request is logged.

```json
{"v": 1, "action": "check", "nonce": "<32 hex digits>", "at": 1791866000.0, "by": {"id": 1, "name": "Sam"}, "ytdlp": false}
```

`action` is `check`, `apply`, `rollback` or `env`; `env` adds `"env": {"NAME": "value"}`, with `null` to remove a line. There is
no field for an address, a branch, a path or a command. The file must be a plain file of at most 4 KB with exactly these fields,
less than 15 minutes old, with a nonce not seen before. Everything else is deleted and logged.

The containers can write to `data/`, so neither side trusts the other's file: no symlinks are followed, and only known fields of
the right type are used. The worst a broken-into container can do here is ask for an update or a rollback, or change one of the
listed settings.

## Private repo

The public repository needs no key. For your own private copy, make a key that can only read:

```bash
cd /opt/cyber-scout
ssh-keygen -t ed25519 -N '' -C "cyber-scout updater" -f updater/deploy_key
cat updater/deploy_key.pub
```

Add the public half on GitHub: the repository's Settings, Deploy keys, Add deploy key, **Allow write access off**. Then in
`updater/updater.conf`:

```
REMOTE=git@github.com:<owner>/<repo>.git
SSH_KEY=/opt/cyber-scout/updater/deploy_key
```

Test it with the `check` command above. GitHub's host key is already in `updater/known_hosts`.
