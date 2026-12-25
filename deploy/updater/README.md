# One-click updates (Admin → Status)

The **Update** button in Admin is backed by a small program on the server, `cs-updater.py`, run by systemd
as the owner of the stack folder (a normal user in the `docker` group, never root). The web app has no docker
socket and cannot run commands. All it can do is **ask**: it writes `data/config/update-request.json` with a
fixed schema and reads back `data/config/update-status.json`.

```json
{"v": 1, "action": "check" | "apply" | "rollback", "nonce": "<32 hex>", "at": 1791866000.0,
 "by": {"id": 1, "name": "Coach"}, "ytdlp": false}
```

A request carries no commands, URLs, branches, paths or arguments. The updater checks the file strictly: it must
be a regular file (symlinks are never followed), at most 4 KB, have exactly these fields and types, be less than
15 minutes old, and use an unseen nonce. Anything else is deleted and logged ("ignored a request"). Where the code
comes from (a git remote and branch, or a downloads site) and the limits are set in `updater/updater.conf` on the host. That folder
is not mounted into any container.

## Install / remove

```bash
cd /opt/cyber-scout                                   # your stack folder (app/, data/, .env, docker-compose.yml)
sudo ./app/deploy/updater/install-updater.sh          # system units, run as the folder's owner
#   or, without sudo:  ./app/deploy/updater/install-updater.sh --user   (then: sudo loginctl enable-linger $USER)
sudo ./app/deploy/updater/install-updater.sh --uninstall      # add --user if you installed it that way
```

`install.sh` offers to do this (`--updater` / `--no-updater`). It needs the folder's owner in the `docker` group, which makes that
user as good as root on the machine. Without it, `cyber-scout update` on the server does the same job with `sudo`. The
installer:

* copies `cs-updater.py` to `<stack>/updater/`;
* writes `<stack>/updater/updater.conf` (only the first time: the downloads site the server was installed from, else `app/`'s
  git origin, else the public GitHub repository);
* installs `<prefix>-updater.service` (oneshot), `.path` (starts it as soon as a request appears) and `.timer`
  (every minute: heartbeat, a request the path unit missed, and a daily check). `<prefix>` is `CS_PREFIX`,
  `cyber-scout` by default.

Requirements: systemd, python3 ≥ 3.8, git, Docker Compose v2. Works with the CPU-only compose too.
Removing the units keeps `<stack>/updater/` (state, log, DB backups, key); delete it yourself if you want.

## What it does

* **Where the code comes from**: `BRANCH` of `REMOTE` (the public repository needs no key), or, with
  `SITE=http://192.168.1.20:7580`, that Cyber-Scout downloads site: its `cyberscout-src.tar.gz`, checked against its
  `SHA256SUMS`, becomes one local commit per version, so everything below works the same. Only plain files are taken from it. The
  checksum catches a broken download; whoever can publish on that site decides what runs here, as with a git remote.
  A server without internet can also be updated from a laptop: `bash deploy/push.sh user@server`.
* **check**: gets the newest code and reports the current and latest commit, the commit subjects in
  between, which images are rebuilt, and the free disk needed.
* **apply**:
  1. Refuses if the docker disk is short on space. Rebuilding the worker's ~3 GB layer needs
     `HEAVY_BUILD_GB` + `MIN_FREE_GB`; code-only changes need ~0.3 GB more than `MIN_FREE_GB`. A worker image
     change counts as "heavy" only if the Dockerfile changed *before* its first `COPY` of repo files.
  2. Backs up `data/app.db` to `updater/backups/`, using sqlite's online backup and keeping 5 copies.
  3. Checks out the new commit into `app/` on local branch `cs-deployed`.
  4. Copies `deploy/docker-compose*.yml` into the stack folder if they changed. The old file is kept as
     `.bak-<time>`.
  5. Tags the running images `:cs-rollback`, runs `docker compose build`, then `up -d`.
  6. Waits for health: api `healthy`, worker and recorder running without restarts, and web returning 200 on
     `/` and `/app/v1/health`.
  7. Removes only this project's images that nothing uses any more. It removes them by id; it never runs
     `docker image prune`.

  If any step fails, it **rolls back by itself**: previous commit, compose files and image tags, then
  `up -d` and a health check. It reports `rolled_back`, plus the last log lines of the container that failed.
* **rollback**: goes back to the previous successful version. If its images are still tagged `:cs-rollback`,
  nothing is rebuilt.
* An update never edits `.env` (only **env** below does). It writes nothing in `data/` except the status file; the
  database backup goes to `updater/backups/`. Only one run happens at a time (`flock`).
* **env** (Admin → Settings): changes a few `.env` keys. Only the keys in `ENV_KEYS` (`cs-updater.py`) can be named:
  GPU cards and extra tracking jobs, memory caps, preview videos, YouTube over IPv4, link checks / allowed private
  hosts, the livestream recorder and its disk budget, time zone, session lengths. Never secrets, ports, paths, user
  ids or compose files. Each value is checked against its kind (on/off, a number in range, a choice, or a fixed
  format such as `0,1` or `12g`). The request carries `"env": {KEY: value | null}` (null = remove the line: the
  compose default applies). Changing only the extra tracking jobs (`PROCESSORS_GPU0/1`) starts or stops just those; the
  recorder keeps recording. The updater saves the current `.env` to `updater/env-backups/` (10 kept), rewrites only
  those lines (comments and everything else stay; new keys go at the end under a marker comment), runs
  `docker compose up -d`, and waits for health. If anything fails it puts the old `.env` back and recreates again.
  The status file reports the allowlisted keys' values (`env`), and the run's own `env_progress` / `env_result`;
  the update's result is left alone. From a shell: `cs-updater.py --stack DIR env PROCESSORS_GPU1=2 TZ=`.
  Pausing processing is not here: it's a live switch in Admin → Settings (no restart).
* **Containers** (read-only): every run (once a minute) copies each container's state from `docker compose ps -a` +
  `docker inspect` into the status file (`services`: service, state, exit code, Docker's error, OOM, restarts, start /
  stop times, the last log lines of one that stopped with an error; `services_at`). A container that can't start (a
  GPU passthrough error, say) never writes anything itself, so this is how the app can say why: Admin → Settings →
  This server's own settings → Containers, and the notice that the tracker isn't running, both with the reason and fix in plain words. From a shell:
  `cs-updater.py --stack DIR services` (exit 1 when one isn't running).
* The health check waits for every container of every service that should run (a processor service scaled to 0 has
  none; one scaled to 2 has two) and ignores leftover `docker compose run` containers.
* **First run on a copied `app/`** (rsync or `git archive`): `app/` becomes a git checkout without changing any
  file. If its contents match a published commit exactly, that commit is used. Otherwise the files are saved as
  a local commit on top of the closest published commit. Later hand edits to tracked files are saved the same
  way before an update, so a rollback brings them back.
* After a successful update it also refreshes its own installed copy from `app/deploy/updater/`. If the unit
  files changed, re-run the installer.

**Also update yt-dlp** (checkbox): re-pins `live/requirements-ytdlp.txt` to the newest yt-dlp, with hashes.
`pip-compile --generate-hashes` runs in a throwaway container of the worker's own base image
(`--pull never`, `--cap-drop ALL`, a non-root user, a tmpfs). Nothing is installed on the host. The output is
accepted only if every line is `name==version`, a sha256 hash or a comment. The result is committed locally
(`Local: yt-dlp …`) and only the small yt-dlp layer of the worker image is rebuilt. Later updates keep the
newer pin until the published file catches up. Set `YTDLP=0` in `updater.conf` to turn the option off.

## Only for a private fork: read-only deploy key

The public repository works over `https://` without a key or a login. If you keep your own copy private:

```bash
cd /opt/cyber-scout          # your stack folder
ssh-keygen -t ed25519 -N '' -C "cyber-scout updater $(hostname)" -f updater/deploy_key
chmod 600 updater/deploy_key
cat updater/deploy_key.pub
```

Add the public key on GitHub under **repo → Settings → Deploy keys → Add deploy key**, and leave
"Allow write access" **off**. With the GitHub CLI:
`gh repo deploy-key add updater/deploy_key.pub -R <owner>/<repo> -t "updater $(hostname)"` (read-only by default).
Then set these in `updater/updater.conf`:

```
REMOTE=git@github.com:<owner>/<repo>.git
SSH_KEY=/opt/cyber-scout/updater/deploy_key
```

Test it with `python3 updater/cs-updater.py --stack /opt/cyber-scout check`. ssh only uses
`updater/known_hosts`, which the installer seeds with GitHub's published ed25519 host key
(`SHA256:+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOqU`); host key checking is strict.

## Shell

```bash
python3 updater/cs-updater.py --stack /opt/cyber-scout status            # what the Admin page sees
python3 updater/cs-updater.py --stack /opt/cyber-scout check | apply [--ytdlp] | rollback
python3 updater/cs-updater.py --stack /opt/cyber-scout services          # each container + Docker's error
tail -f updater/update.log                                               # full log incl. docker build output
```

## Security notes

* The containers can write to `data/`, so the request and status files are untrusted on both sides:
  * The updater opens `data/config` and the request with `O_NOFOLLOW`, always writes the status file by
    rename, and keeps its real state in `updater/state.json`.
  * The api reads the status without following symlinks and passes on only known fields, with checked types and
    lengths.
* Worst case, a compromised container can ask for a check, an update to the configured branch, or a rollback to
  the previous version. It cannot choose the code, the commands or the arguments.
* Members of the `docker` group effectively have root on the host. The updater runs as the account that already
  owns the stack and is in that group. The system unit also sets `NoNewPrivileges`, `ProtectSystem=full`,
  `PrivateTmp` and related options.
* The API endpoints are admin-only and CSRF-checked. They allow 6 requests a minute, are audited
  (`update.check` / `update.apply` / `update.rollback`), and keep working for admins during a lockdown.

## Limits

* The database is backed up but **not** restored on a failed update. Data is left alone on purpose. If an older
  version can't read a migrated database, restore it by hand from `updater/backups/` with the stack stopped.
* A match the worker is processing during the restart is redone afterwards.
* The disk estimate is conservative. Free space is measured on the filesystem holding Docker's data root.
* The "heavy" rebuild needs about 3.5 GB of free disk. On a nearly full disk, free space first
  (`docker image ls`, then remove old images you don't need).
