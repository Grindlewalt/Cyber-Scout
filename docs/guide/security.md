# Security

What Cyber-Scout protects, from whom, and how. The api side in detail: [server.md](server.md). The updater:
[deploy/updater/README.md](../../deploy/updater/README.md).

## What matters

| | where | why |
|---|---|---|
| the team's data being right | picklists and notes in `app.db`, robot fixes and cameras in `data/events/` | someone who wrecks the picklist during alliance selection has won |
| the team's data staying ours | `data/site/api/`, notes, picklists | strategy is worth something during an event |
| accounts | password and session hashes in `app.db` | a stolen login is a stolen team member |
| the TBA key | `app.db`, `data/config/worker.json` | read-only, but tied to a person's TBA account |
| the server itself | the machine Docker runs on | it may do more than Cyber-Scout |

## Who can do what

```
 anyone who reaches the port:  the empty app, sign-in, first set-up, server name and version, the Client downloads
 signed in as viewer:          + results, videos, picklists, notes (read)
 scout:                        + write notes, suggest robot fixes
 strategist:                   + picklists, decide fixes, edit or hide anybody's note
 admin:                        + everything in the app: accounts, key, competitions, video, machines, undo, updates
 a computer that joined with a machine key:   only match videos to work on, their results, and its own check-in
```

An admin of the app is not an admin of the server: no page or request runs a command on it.

## The layers

**Network.** One port is published, by nginx (`web`). The api is only reachable through it. `WEB_BIND` limits the port to one
address. The connection is plain http unless you put https in front, so on a network you don't trust use a VPN such as Tailscale,
or https. If the server is on the internet, let the tunnel or proxy ask for its own sign-in as well: nobody then even sees the
login page.

**nginx** (`web/nginx.conf`). The app's own files hold no data and are open. Results (`/api/`) and videos (`/media/`) are only
given out after asking the api about the session; a yes is remembered for 5 seconds, and if the api doesn't answer, the answer is
no. Dotfiles, databases, keys and backups are never served, wherever they lie. Only the site folder, the videos and the Client
downloads are mounted, read-only. `/downloads/` needs no sign-in and gives out only files with the names of Client builds, their
checksums and their install scripts.

**The browser.** The content security policy allows scripts from the server only and no inline scripts, so text that slips into
a page can't run. Pages can't be framed by other sites.

**Sessions.** The cookie holds 256 random bits, is out of reach of scripts, and is marked secure on https. The database keeps only
its hash. A session ends after 7 days unused or 30 in total. Every change needs a token that other websites can't read (CSRF).

**Passwords** are stored as argon2id. Admins need 10 characters or more; others may have a shorter one or none. Signing in
**without** a password is off by default. An account that isn't an admin's can have no password and still be used: by an invite
link. Changing a password needs the current one. The exception is somebody who came by link and never chose one: their first needs
only the session, is logged as the first, and ends their other sessions. Wrong names take as long as wrong passwords and get the
same answer.

**Keys.** All three kinds are 80 random bits, work once, are shown once and stored as a hash. Every refusal looks the same to the
person trying; the reason is in Activity.

| key | made by | good for | what it gives |
|---|---|---|---|
| invite (connection key) | an admin, for one account | 24 hours for an admin account, else a week, in the app | a full session as that account |
| another device | anybody, for themselves | 15 minutes; dies when the session that made it is signed out | a full session as you |
| machine key | an admin | a week | a token for the video work and nothing else: no pages, no notes |

Whoever holds an unused key can use it: send it to one person, not to a group chat. Removing a machine ends its token at once.
Read-only mode doesn't stop machines.

**Limits.** 10 wrong passwords per person and address, 30 per address, in 15 minutes; nginx adds its own limit. Each account that
isn't an admin's has a budget of changes per minute and hour (`server/security.py`).

**Undo.** Every change is in the audit log with who, when, from where, before and after. The database refuses to change or delete
entries. An admin can undo changes to picklists, notes, robot fixes, settings and events, one by one or everything an account did
since a time. Picklists keep every version, and deleted notes can be brought back. Robot fixes by scouts wait for a strategist
(Admin, Teammates, **Sign-in rules**).

**The detector** an admin uploads is only taken when it is a whole ONNX file of 1 to 300 MB; the one before it is kept.

**Text.** Notes and names are plain text: no tags, no invisible or direction-changing characters. A name people
pick for themselves can't imitate a teammate's or contain a word like "admin".

**Addresses of videos.** The server only fetches http(s) addresses that lead to the public internet, so nobody can make it look
around on your own network. `CS_URL_ALLOW` makes exceptions. Every address is handed to tools as an argument that can't be read as
an option, never through a shell. Webcasts from TBA count only if they are YouTube or Twitch.

**The server's own addresses** go into invite links and install lines, so the server learns them only from an admin using this app at
that address, never from a teammate or another program. A learned https address goes first only while it is in use. Admin,
Settings, **Addresses** can fix the list.

**Containers.** Every service drops the rights it doesn't need, can't gain new ones, and has memory and process limits. The
pipeline and the api run as the ordinary user `PUID`. `api` and `web` can't write to their own system. None gets the Docker socket
or the host's network. The YouTube downloader is pinned with checksums, because it is the part that changes most; the other
packages are pinned by version.

**Updates.** The web app can only ask. A small program on the server, outside every container, accepts four fixed requests (check,
update, go back, change one of a short list of settings) and decides itself where the code comes from.

**The Client** listens on the laptop only. Its pages need a cookie from the Client itself, and it checks which page is
asking, so other websites can't use it. The session with the server never reaches the page. Files with secrets are
readable by you only. No link or key moves it to another server: it asks first, and names both.

**Waiting changes** on a shared laptop or phone belong to the person who made them. They are never sent as somebody else, and only
to the server they were made for.

## Known limits

* **Video files are read by big libraries** (ffmpeg, OpenCV). A crafted video that breaks one runs as `PUID` in the worker,
  without rights on the machine but with `data/` in reach. `PUID` shouldn't be an account that can do more on the server than
  needed.
* **Worker and api share `data/` and the user id.** So the worker could also ask for an update or a rollback. It can't choose what
  is installed.
* **The worker can reach your network.** The check on addresses covers what people enter, not a program that has been taken over.
  A name is looked up once for the check and again by the tool that downloads.
* **Whoever can push to the branch your server updates from decides what runs on it.** Protect that account with two-factor
  sign-in.
* **The audit log protects against people in the app**, not against somebody with access to the server's files.
* **The docker group is as good as root.** The updater needs its user in it, so the installer asks.
* **The Client programs and the Android app aren't signed** by a known publisher; the install scripts compare checksums instead.
* **Saved copies stay on the device.** A phone or laptop keeps the event after its session runs out, for the person who was signed
  in. Disabling the account deletes the copy, as soon as the device is online.
* **A look-alike server** can show the same sign-in page. The Client asks before it changes servers, but it can't tell a copy from
  the real one: check the address.

## When something happens

| | do this |
|---|---|
| a lost phone or laptop | Admin, Teammates: disable that account or give it a new password; both end its sessions. Or Activity, **Sign everyone out** |
| somebody is messing with the data | Activity: **make the site read-only**, find the account, undo what it did, disable it |
| an invite went to the wrong place | Admin, Teammates, that person: **Cancel it** next to the unused link (a new link doesn't end the old one). If Activity shows a sign-in with it, disable the account |
| a helping computer is gone | Machines: remove it |
| the TBA key leaked | make a new one on thebluealliance.com, enter it in Admin, Settings, delete the old one there |
| no admin can sign in | on the server: `cyber-scout password` lists the accounts, `cyber-scout password NAME` gives one a new password |

## Reporting a problem

Please don't put the details of a security hole in a public issue. Open one that only asks for a private contact.

## Where the code is

`web/nginx.conf`, `server/main.py` (headers, CSRF), `server/deps.py` (sessions, roles, network), `server/security.py` (hashes,
limits), `server/textrules.py` (text), `server/audit.py`, `server/detector.py`, `server/routers/`, `live/sources.py` (`safe_public_url`),
`deploy/docker-compose.yml`, `deploy/updater/cs-updater.py`, `client/csclient/web.py`. Tests: `server/tests/test_hardening.py`,
`test_connect_keys.py`, `test_machines.py`, `test_roles.py`, `tests/test_source_urls.py`.
