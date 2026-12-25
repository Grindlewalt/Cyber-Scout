# The offline copies: contract between server, Client and browser

Venue Wi-Fi is slow, drops, or is connected and answers nothing. So laptops and phones keep a copy of the results, show it when
the server doesn't answer, and hold changes until it does. Three parts keep this contract; change it here first.

```
 phone, tablet:  the web app's own copy (service worker + IndexedDB) ----+
                                                                         +--> server: nginx -> api, site JSON, videos
 laptop:  Cyber-Scout Client, a local server on 127.0.0.1:7600 ----------+
          (the same web app, a full copy, optional tracking)
```

Rules for all of them: **reading never waits for the network** when a copy is there, a copy says from when it is, a change is
**sent once, and only as the person who made it**, and two people's changes are never mixed without asking.

## 1. Server

All under `/app/v1/`. Fields: [`server/openapi.json`](../server/openapi.json). Code: `server/routers/sync.py`,
`server/syncindex.py`, `server/idempotency.py`.

| | who | |
|---|---|---|
| `GET /info` | anyone | `{"app":"cyber-scout","api":1,"version","name","time"}`: is this a Cyber-Scout server? |
| `GET /sync/events` | viewer | the followed events: dates, `status` (`needs_setup`, `upcoming`, `in_progress`, `finished`), `progress`, `updated` |
| `GET /sync/manifest?ev=&since=` | viewer | the event's files: `{"ev","cursor","full","files":[{"path","size","sha256","mtime"}],"deleted":[]}` |
| `POST /sync/bundle` | viewer | `{"ev","paths":[]}` → many files in one gzip tar, at most 64 MB unpacked |
| `GET /sync/media?ev=` | viewer | the videos: `path`, `size`, `kind`, `match`, `sha256` or null |
| any change | as usual | takes an `Idempotency-Key`: the same change sent twice is done once |

**Paths** are the ones the web app asks for (`api/<ev>/...`); files that belong to no event, like `api/events.json`, are in every
list.

**Cursor.** Without `since`, the list is complete. With it, only what changed. It is an opaque string and survives restarts; one
the server doesn't know gets a complete list (`full: true`). Hashes are of the content, so a file written again unchanged is no
change.

**Bundle.** A POST with the CSRF header, but it counts as reading: allowed in read-only mode, not logged. The bytes are the same
every time, so a broken download goes on with `Range` and `If-Range` (the `ETag`). 403: a path outside the event. 404: no longer
in the list, ask for it again. 413: too much. If a file changed since the list, the bundle has the new one and its hash doesn't
match: ask for the list again.

**Media proxies** (`live/proxies.py`) are small preview copies, `media/<ev>/proxy/<match>.mp4`: H.264, at most 480p and 30 frames
per second, about 1 Mb/s, no sound. The other kinds are `wide` (`media/<ev>/<match>.mp4`), `inset` (`media/<ev>/insets/`) and
`clip` (`media/live/<ev>/<video id>/clips/`). Only previews have a `sha256`. Videos are fetched with a normal GET.

**Idempotency-Key:** 1 to 128 of `A-Z a-z 0-9 . _ : -`, remembered 48 hours per account. An answer given again carries
`Idempotent-Replayed: true`. The same key for something else: 422. The first one still running: 429 with `Retry-After`. Answers
that a retry could change (5xx, 401, 403, 408, 423, 425, 429) aren't remembered.

## 2. Client

A laptop program ([client/README.md](../client/README.md)): a local server that serves the web app and keeps a full copy. Code in
`client/csclient/`.

* **Reading.** `/api/` and `/media/` come from its folder, `/app/v1/` goes to the server. With a copy of the answer at hand it
  waits 4 seconds for the server, then uses the copy. Without one it answers 503 `{"offline": true}`.
* **Writing.** Every change first goes into an outbox on disk, with a key. The page gets the server's real answer if it comes
  within 20 seconds, otherwise `202 {"queued": true, "id", "key"}`. Changes are sent in order, only to the server they were
  made for, and only while the person who made them is signed in. A picklist saved offline is moved onto what the save before it
  left behind.
* **Can't be kept:** with nobody signed in a change is refused (401); after a session ran out it still waits for that person.
  With a full disk it is sent directly if the server answers, else 507.
* **Never queued:** signing in and out, passwords, set-up, making keys.
* **Keeping up.** A look at the server every 15 seconds, a full round every minute: events, lists, bundles of at most 32 MB,
  videos if wanted, the web app's own files. At most two downloads at a time, so clicks never wait behind them.
* **Several addresses.** The server tells its Clients all its addresses. If the usual one doesn't answer, the Client tries the
  others, and goes back every 2 minutes to see whether the first works again. An http address is only used when the usual one is
  http, and next to a Tailscale one only if it is a Tailscale address too.
* **Another server** is only taken from a person: `PUT config` with an address that isn't one of this server's answers 409 and
  changes nothing, unless it says `confirm: true`. The page sends that after somebody pressed the button. A link only fills in the
  field.
* **The session** stays in the Client; the page never sees it. When the server ends it, the copy stays and the page asks to sign
  in again. When the account was disabled, the copy is deleted.
* **Helping** with tracking or recording is separate and uses its own token: [client/README.md](../client/README.md).

The page finds out that it is served by a Client with `GET /client/v1/status` (`"client": true`), and steers it with these. They
exist only there and need the Client's own cookie:

| `/client/v1/` | |
|---|---|
| `status`, `config`, `test`, `sync` | state and settings, try an address, sync now. In `status`: `outbox` waiting changes of the person signed in, `outbox_others` of other people (`[{name, n}]`), `outbox_held` for another server (`[{server, n}]`), and per event `own`, the files of that competition only |
| `login`, `login-key`, `logout` | sign the Client in or out |
| `outbox`, `outbox/<id>` | waiting changes; DELETE drops one, PATCH `{text}` changes a note that still waits (`null` deletes it) |
| `events/<ev>` | DELETE removes the copy of an event that is no longer synced |
| `processing`, and `/start`, `/leave`, `/setup`, `/bench`, `/netcheck`, `/gpu` | helping |
| `quit`, `uninstall` | stop or remove the Client |

## 3. Browser

`web/sw.js` answers requests, `web/sync.js` keeps the copies and the outbox; the outbox code at its top runs in both. Copies and
`sw.js` work only on https (or localhost), a rule of browsers. On a plain http address there are no copies, changes are still kept and
sent by the open page, and a phone gets a button that takes it to the https address signed in, if the server has one
([guide/deploy.md](guide/deploy.md)).

### What is kept

| | what | when |
|---|---|---|
| the app | its files, each under its own version; pages only some people use once they were opened | always |
| the main pages | dashboard, schedule, teams, rankings, defense, with picklist and notes: about 1 MB | by itself, for the event on screen; at most three events |
| the whole event | also match replays, plans, earlier moments | **Save this event on this phone** |
| what was opened | the last 500 files, 40 pictures | always |

Never videos, and not the ball-by-ball files (`*.fuel.json`). With the phone's data saver on, or after somebody removed the copy
by hand, nothing is kept by itself. Copies are brought up to date in the background with `since`, in bundles of at most 8 MB.

### Reading

| | |
|---|---|
| a file with a copy | the network has 1.5 seconds, then the copy is shown; if the new one arrives later, the page updates |
| a file without a copy | up to 15 seconds; about 6 if the server doesn't answer a small question either. Then "not saved on this device" |
| a file missing from a **whole** saved event | 404: the server doesn't have it either |
| the page itself | the network has 1.2 seconds |
| api answers | the page takes its last copy after 2.5 seconds, 1 when the network is known to be slow |

After a request without any answer, the next minute doesn't wait again for files that are here. An answer out of the copy has the
headers `x-cs-src` (`offline` or `stale`) and `x-cs-at` (when it was fetched), which become "Saved copy" with its time.

Worker and page talk by message. To the worker: `warm`, `clear-data`, `online`, `lost`, `flush`. From it: `cs-data` (something
newer is here), `cs-net`, `cs-outbox`, `cs-release` (the server has a new version of the app; the next page opens with it).

### Writing

Notes, picklists, robot fixes and decisions on them go into the outbox first and then out; after 2 seconds the page goes on and
the change waits. Everything else needs the server.

* **Written down first, then sent**, under one key through every try, so nothing happens twice. Once it went out it is never
  edited. Two tabs and the worker never take the same change. Where the browser allows it, the outbox is also sent with the app
  closed (Background Sync).
* **Robot corrections merge per robot.** An entry says in `base` which corrections the page had on screen, and only the robots that
  differ from it change. An entry without `base` (an older page or Client) never takes one back by leaving it out.
* **It belongs to the person who made it.** It goes out only while they are signed in, with the token of their own session.
  Somebody else on the same device sees "1 change by X waits on this computer" and is not held up by it. With nobody signed in
  nothing can be changed.
* **Order:** changes to the same thing go one after the other; other things don't wait for them. After a failed try the pause grows
  from 2 seconds to 5 minutes, or is as long as the server asks (429).
* **Picklists** are sent as steps (star 2910 on, move 4911 up). What goes out is always the newest list the server told us, with
  these steps on it, so nobody's marks get lost. A new save joins an earlier one only if that one was never sent.
* **Conflicts.** On a 409 the steps are done again on their list. Only if both people replaced the order or the weights does a
  strategist choose: **Save mine over theirs** (theirs stays in the versions) or **Use theirs**. A save that waited in a
  Client has no steps: there the choice also comes when both changed stars or do-not-pick.
* **A device that can't store it** (full, or a private window): the open page keeps the change, says so, and warns before it is closed.

### Signed out

* **By the person:** what this device kept for them goes: notes, picklist, compared teams, odds, the automatic copy. An event saved by
  hand stays, and so do their waiting changes, under their name. The same goes when another person signs in. Signed out offline, the
  device tells the server later (`cs:bye`), before it asks who is signed in.
* **By time or a new password:** the copy stays, with a bar "Sign in to sync". Waiting changes stay too.
* **Account disabled or deleted:** the server says so (`"ended": "disabled"`), and the copies are deleted.

The last user's name and role, nothing secret, are in `localStorage` (`cs:sync:user`), so the app can open without the server.
