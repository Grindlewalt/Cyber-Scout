# The api (`server/`)

FastAPI with SQLite, one process, reachable only through nginx at `/app/v1/`. It owns what people change: accounts, notes,
picklists, robot fixes, video set-up, settings, machines, and the log of all of it. It does **not** serve results or videos: nginx
does, and asks the api whether the browser is signed in.

* **Every endpoint with its fields** is in [`server/openapi.json`](../../server/openapi.json), and live at `/app/v1/openapi.json`
  for admins. This page has the rules they share, and what can't be read off a schema.
* Running it alone, tests and regenerating the schema: [server/README.md](../../server/README.md).

## The path of a request

1. **nginx** (`web/nginx.conf`) limits sign-ins and body sizes, and sets the visitor's real address.
2. **The guard** (`server/main.py`): every change must carry the header `X-CSRF-Token` with the value of the cookie `cs_csrf`.
   Two exceptions: a computer joining with a machine key, and one that sends its machine token. It also adds the security headers,
   and writes a plain audit entry for a change whose route didn't write its own.
3. **`Idempotency-Key`** (`server/idempotency.py`): a change sent twice with the same key is done once.
4. **`require_role("scout")`** (`server/deps.py`) on the route, in this order: signed in (401), CSRF token of *this* session
   (403), role (403), read-only mode (423), budget of changes (429). Admins skip the last two.
5. **The route**, which changes the database and writes its audit entry in one transaction.

Errors are `{"detail": "a sentence for people"}`; for a badly formed body (422) `detail` is a list. Unknown fields are refused by
nearly every body. Answers are never cached by the browser.

In the web app, `CS.app(method, path, body)` does all of this.

## Endpoints by group

| group | file in `server/routers/` | what it is for | who |
|---|---|---|---|
| `/session`, `/setup`, `/auth/*` | `auth.py` | who am I, first account, sign in and out, password, own name, key for another device | anyone / yourself |
| `/users` | `users.py` | accounts and invite keys | admin |
| `/settings`, `/tba/*` | `settings.py` | team, tracking switches, TBA key, looking things up on TBA | read: viewer |
| `/addresses` | `settings.py` | the server's addresses for links, and where the Client downloads are | read: viewer |
| `/events`, `/events/search` | `events.py` | the competitions the team follows | read: viewer |
| `/events/{ev}/picklists/*` | `scouting.py` | picklists with every version | write: strategist |
| `/events/{ev}/notes`, `/notes/{id}` | `scouting.py` | notes | write: scout |
| `/events/{ev}/overrides`, `override-requests` | `scouting.py` | which robot is which team (Check robots) | suggest: scout, decide: strategist |
| `/events/{ev}/sources`, `layout`, `calibration`, `video-plan`, `video-mode`, `livestream`, `jobs` | `sources.py` | Video setup | admin; states and plans: viewer |
| `/events/{ev}/readiness` | `sources.py` | is this competition ready, and what is the first thing to do | viewer |
| `/machines*` | `machines.py` | the Machines page, machine keys, check-ins | read: viewer |
| `/processing/*` | `processing.py` | the work itself, for Clients that track or record | a machine, or an admin's session |
| `/info`, `/sync/*` | `sync.py` | copies for laptops and phones: [SYNC.md](../SYNC.md) | `/info`: anyone, rest: viewer |
| `/admin/health`, `/admin/security`, `/admin/sessions/revoke`, `/audit*` | `admin.py` | server checks, read-only mode, sign everyone out, the log and undo | admin |
| `/admin/detector` | `admin.py` | `PUT`: upload the robot detector (see [Machines](#machines-and-their-work)) | admin |
| `/admin/update*`, `/admin/server-env` | `update.py` | asking the updater on the host | admin |
| `/admin/logs` | `logs.py` | live log of worker, recorder and processors | admin |
| `/health` | `main.py` | alive? | anyone |

Where nothing else is said, changing something needs an admin.

**Readiness and health** (`server/readiness.py`) are lists of checks with a `state` (`ok`, `waiting`, `warn`, `bad`), a sentence, and
what a person can do about it: a page (`href`), a command to type on the server (`cmd`), or a file to send from the browser
(`upload`). `next` is the first thing to do. The headline never says all is well while a check is `bad`.

## Accounts and sessions

* **Roles:** `viewer` < `scout` < `strategist` < `admin`. A new account is a viewer unless the admin picks another role. The last
  active admin can't be demoted, disabled or deleted, and nobody can delete themselves.
* **First account:** with no users, `POST /setup` needs the code in `data/setup-code.txt` and makes an admin.
* **Session:** cookie `cs_session`. Only its hash is stored. Ends after `SESSION_IDLE_DAYS` (7) unused or `SESSION_MAX_DAYS` (30).
  `GET /session` always answers 200 and also says whether processing is paused or the worker is gone.
* **Ended for a reason:** when an account is disabled or deleted, the device that still has its cookie is told once more
  (`"ended": "disabled"`), so it deletes its copy of the data. A session that just ran out leaves the copy.
* **Passwords:** admins 10 characters or more, others 4 or none at all (`PASSWORD_MIN`, `MEMBER_PASSWORD_MIN`). Making somebody an
  admin needs a password of that strength first.
* **Without a password:** the setting `passwordless_login` is `never` (default) or `everywhere`. The old value `lan` still works:
  only from a private or Tailscale address and never through a tunnel. A session made this way stops when the setting is turned
  off.
* **Came by link:** `user.password_set` in the session is false for somebody who never chose a password (none, or only the one the
  admin typed when making the account). `POST /auth/password` then works without `current_password`; everybody else must give it. A
  new password ends that person's other sessions.
* **Connection keys** (invites, "Add another device"): `XXXX-XXXX-XXXX-XXXX`, 80 random bits, one use.
  `POST /users/{id}/connect-key` takes 1 to 720 hours (168 by default); `POST /auth/device-key` gives 15 minutes and dies with the
  session that made it. At most 5 unused ones per account. `POST /auth/key-login` answers every failure with the same 401.

`python -m server.manage users | reset-password <username> | make-admin <username>` works without signing in, on the server
itself. `cyber-scout password [NAME]` is the short way to the first two. `make-admin` also switches the account on, and refuses one
without a real password. Both changes are in Activity, by "Someone at the server".

## Shared scouting data

**Picklists.** `{stars, dnp, order, weights, taken, tiers}`; the app uses the list called `main`. Every save is a new version, and
restoring one makes another. A save names the version it started from (`base_version`):

* *Taken* marks and first/second-pick *tiers* belong to one team each and are always merged, so several people can tap teams off
  during alliance selection. `base_marks` says which marks the device started from.
* *Stars, do-not-pick, order and weights* are one decision. If both sides changed them since that version, the answer is 409 with
  the current list, and a strategist chooses.

**Notes** are plain text up to 4000 characters, about a team, a match, both or neither. Deleting hides; a strategist or the author
can bring one back.

**Robot fixes.** A strategist's fix is written to `data/events/<ev>/overrides.json`, and the worker applies it on its next pass
without tracking again. A scout's waits as a request (202; at most 30 per person), unless the setting `scout_overrides` is
`direct`.

**Undo.** `/audit` lists every change with its state before and after. Picklists, notes, robot fixes, settings and followed events
can be reverted, one entry or everything an account did since a time (`dry_run` shows it first). A revert is itself an entry. The
TBA key, accounts and sign-ins can't be reverted.

## Sent once, sent twice

Any change may carry `Idempotency-Key` (1 to 128 of `A-Z a-z 0-9 . _ : -`). The answer is kept 48 hours per account and given
again with `Idempotent-Replayed: true`.

* The same key with another request: 422. The first one still running: the api waits up to 10 seconds, then 429 with
  `Retry-After`.
* Not kept, so a retry really runs again: server errors, 401, 403, 408, 423, 425, 429, and answers over 1 MB.
* Never replayed: signing in or out, passwords, setup, bundles, and everything that answers with a key or token.

## Machines and their work

`GET /machines` is the whole Machines page: every machine, what waits and why, what was given up on, what was tracked last. It is
put together in `server/jobs.py` from the files the worker, recorder and processors write. People who aren't admins get it without
addresses, errors and buttons.

A computer joins in two steps: an admin's `POST /machines` makes a key `M-XXXX-XXXX-XXXX-XXXX` (7 days, one use), and
`POST /machines/join` trades it for a token that only works on `/processing/*` and `/machines/checkin`. It checks in every 30
seconds in whatever state it is, and the answer says whether an admin paused it.

**The detector** (`data/models/robot.onnx`) comes in with `PUT /admin/detector`: the file itself as the body
(`application/octet-stream`), at most 300 MB. It is written next to the old one, checked to be a whole ONNX file, then swapped in; the
old one stays as `robot.onnx.prev`. Upload it at the server's own address: a Client passes on 25 MB at most. A damaged file, or a
model that doesn't find robots, counts as missing and is never handed to a helping computer.

Work goes like this:

1. `POST /processing/claim`: the next match in the common order whose clip from the livestream is ready; an event with a match put
   first comes first. Uploads from YouTube stay with the server. The claim is the same file the worker uses, so nobody else takes
   it. The answer to an outdated pipeline is 409: fetch the new code first.
2. `GET .../clip`, then a heartbeat every minute. Without one for 10 minutes the match is free for others again. The machine itself gets
   it back after an hour of silence, in case it forgot that it had it.
3. `PUT .../results/{kind}`, then `POST .../complete`. Results are checked for shape and size, never run. The results count at once;
   keeping the video comes after, so a slow video disk doesn't hold them up.
4. After two failures on Clients the match is left to the server.

A machine that only records asks `/processing/streams/claim` instead, is told which matches the server lacks, and uploads clips in
pieces that can be resumed. At most 4 unfinished uploads are kept per stream, and each piece is refused (507) when the disk is nearly
full.

`PATCH /machines/{id}` pauses, renames, or lets a machine go `first`, `normal` or `last` for the next match. `PUT /machines/next`
puts a match at the head of the queue.

## Video work

Frames, suggestions and fits need numpy and OpenCV, which the api doesn't have. `sources.py` writes a job file to
`data/jobs/sources/`, the worker does it, and the page asks `/events/{ev}/jobs/{id}` until it is done. So Video setup needs a
running worker; a paused one is fine. A stream's automatic set-up is accepted by the worker itself when it measured well
(`auto_accept`); `confirm` says a person looked, `undo` takes it back.

## Files it shares with the others

Everything under `data/`. The api believes nothing it reads there: no symlinks, limited size, checked types.

| file | written by | what |
|---|---|---|
| `app.db` | api | the database |
| `config/worker.json` | api | key, events, team, options; the worker reads it on every pass. `null` means "use `.env`" |
| `config/machines.json` | api | which machines are paused, and who goes first |
| `config/last-backup.json` | `cyber-scout backup` | when the last backup was made, for the line on Admin, Status |
| `models/robot.onnx`, `.prev` | api, the installer | the detector, and the one before it |
| `events/<ev>/sources.json`, `layout.json`, `camera*.json` | api, worker | video set-up |
| `events/<ev>/overrides.json`, `priority.json` | api | robot fixes; matches to track first |
| `events/<ev>/claims/` | all | who works on which match |
| `processing/` | api | work of helping computers in progress, and failures |
| `config/update-request.json`, `update-status.json` | api, updater | [deploy/updater/README.md](../../deploy/updater/README.md) |
| `worker-status.json`, `recorder-status.json`, `processors/`, `logs/` | worker, recorder, processors | signs of life; silent for 5 minutes means the worker isn't running |
| `cache/sync/` | api | file index and bundles; safe to delete |
| `site/api/` | worker | what the app shows; the api reads it for `/machines` and `/sync` |

## The database

SQLite in WAL mode, a connection per request, changes in `with tx(db):`. The tables are in `server/db.py`: `users`, `sessions`,
`ended_sessions`, `connect_keys`, `machines`, `settings`, `events`, `picklists`, `picklist_versions`, `notes`, `override_log`,
`override_requests`, `audit_log` (triggers refuse to change or delete entries), `idempotency`. New columns go into `MIGRATIONS`;
nothing is ever dropped, and no JSON value gets a new key, so an older version still works on the file after a rollback. That is why
a picklist's *taken* marks and tiers are in a column of their own (`marks`). The id of a deleted account is never used again.

Only **one** process may run: the limits on sign-ins and changes are kept in memory.

## Adding an endpoint

1. Put it in the router of its subject, or make a new one and list it in `create_app()`.
2. `user: User = Depends(require_role("strategist"))`, `ev: str = Depends(valid_event)`, `db=Depends(DB.get_db)`.
3. A pydantic model with `extra="forbid"` and a maximum for every string and list. Text people read: `textrules.plain_text()` or
   `label()`.
4. In one `with DB.tx(db):` change the data and call `audit.record(...)` with the state before and after. If it can be undone, add
   it to `REVERTIBLE` in `server/audit.py` and to the revert code in `admin.py`.
5. Show other people as `deps.public_name(db, uid)`, never by username: for an account without a password it is the key.
6. Files under `data/`: `security.atomic_write_json()`.
7. Anything on the **video disk** (`cfg.MEDIA`) only through `server/mediadisk.py`: `look()` to know something, `@route` to work with
   it. That disk is often on the network, and when it hangs nothing else may wait for it.
8. A new setting from `.env`: `server/config.py` **and** the api's `environment:` in `deploy/docker-compose.yml`.
9. Tests, then regenerate `server/openapi.json`.
