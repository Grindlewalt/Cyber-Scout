# Cyber-Scout Client

A small program for laptops. It shows the same web app at `http://127.0.0.1:7600/`, from **a full copy of the server's data** on
this computer, so everything opens at once and keeps working when the venue Wi-Fi doesn't. Changes made offline are sent later. A
computer with a graphics card can also **track matches** for the server, and any computer can **record** the livestream.

```
browser --> 127.0.0.1:7600 (the Client)
              /            the web app, a copy of the server's
              /api/ /media/   results and videos from this computer; from the server when a file isn't here yet
              /app/v1/     the server's api; changes go through the outbox
              /client/v1/  the Client's own state and settings
                  |
                  +--> your server, https://scout.example.org or http://192.168.1.20:7560
```

What it agrees on with the server: [docs/SYNC.md](../docs/SYNC.md).

## Install

**Copy the line from the app.** It holds the server's address and a key that works once, so nobody types a password:

* your own laptop: My account, **Add another device**
* a teammate's: Admin, Teammates
* a computer that only helps: Machines, **Add a machine**

The lines look like this. The files come from your own server.

```bash
curl -fsSL http://192.168.1.20:7560/downloads/get-client.sh | bash -s -- --key '<key>'            # macOS, Linux
$env:CS_KEY='<key>'; irm http://192.168.1.20:7560/downloads/get-client.ps1 | iex                  # Windows, PowerShell
```

It fetches the program for this computer, compares its checksum, puts it in `~/CyberScout` (Windows: `%LOCALAPPDATA%\CyberScout`),
starts it at every sign-in, adds an icon and opens the page. Run it again to update: a machine key that this computer already
used is fine then. No admin rights needed.

| option | on Windows | |
|---|---|---|
| `--key KEY` | `$env:CS_KEY` | a connection key (signs you in) or a machine key (this computer helps) |
| `--process [auto\|track\|clip]` | `$env:CS_CLIENT_PROCESS` | also help |
| `--server URL` | `$env:CS_SERVER` | the server, if the key doesn't name it. Moves a Client that is set up for another one |
| `--no-autostart` | `$env:CS_CLIENT_AUTOSTART='0'` | don't start at sign-in |
| `--no-open` | | don't open the browser |
| `--dir`, `--data`, `--port` | | other folders, another port |
| `--uninstall` | `$env:CS_CLIENT_UNINSTALL='1'` | remove it, keep the data |

**From source**, with Python 3.9 or newer and nothing else:

```bash
python3 client/cyberscout_client.py --server http://192.168.1.20:7560
```

The programs aren't signed by a known publisher. The install line avoids the warnings; downloaded with a browser, Windows says
"Windows protected your PC" (**More info**, **Run anyway**) and macOS wants a right-click, **Open**, or System Settings, Privacy &
Security, **Open Anyway**.

## Using it

The mark in the menu (Online, Syncing, Offline, Signed out) opens the connection sheet: last sync, changes that wait, **Sync
now**. **This device** has the settings:

* **Server:** the address, and **Test connection**.
* **Videos:** **None** (the default), **Previews** (about 27 MB a match) or **Full videos** (gigabytes; it asks first). 2 GB
  always stay free.
* **Competitions:** all the team follows, or only some.
* **Help with this computer**, **Stop** and **Uninstall**.

Two people changed the same picklist? The app shows both and asks: **Save mine over theirs** or **Use theirs**. A change the
server refused stays in the list, with **Try again** and **Discard**.

**A shared computer:** what you change offline is sent as you and nobody else. If somebody else signs in first, your changes wait
on this computer until you sign in here again. The one exception is an update from a Client that didn't note who made a change
yet: what it left goes to whoever is signed in then, or signs in next.

**Changing the server** asks first and signs you out. Changes made for the old one wait until you switch back.

## Help with this computer

Open **Help with this computer** and press **Start helping**. It says what it will do and download, sets itself up and works
through matches, one at a time. The Machines page on the server shows it too, and an admin can pause it there.

It needs one of: an admin signed in on this computer, or a [machine key](#a-computer-that-helps-by-itself).

| computer | does | downloads once | on disk |
|---|---|---|---|
| NVIDIA GTX 16xx, RTX 20xx or newer, driver 580+, 2 GB memory (Windows, Linux) | tracks | 1.8 GB | 3.2 GB |
| Apple silicon, macOS 14+ | tracks | 240 MB | 620 MB |
| anything else, or slower than 25 minutes a match | records | 230 MB | 480 MB |

While it installs it needs twice the disk space and 3 GB more. **Pick by itself** chooses between **Tracking** and **Recording
only**; under **Details** you can choose, and allow a slow card anyway.

* **Every match costs** a clip of 150 to 250 MB down and a few MB up; recording takes about 1 MB a second. On a phone hotspot set
  a **Data limit** under Details. It says so when the connection is too slow to be of use.
* **Keep the lid open** and the charger in. It keeps the computer awake while it works and 2 hours after its last match.
* **Stopping** gives the match back at once. If the computer disappears, somebody else gets the match after 10 minutes.
* **The server is away** when a match is done? The result is kept here, for up to 7 days, and sent when the server is back, also
  after a restart. If somebody else tracked the match meanwhile, theirs counts.
* A match that fails twice on Clients is left to the server.
* Only matches from the livestream are handed out. YouTube uploads stay with the server.

**Recording only:** it records a stream the server isn't on, or the same one as a backup, keeps the last 2 hours, cuts out the
matches the server has no clip of, and uploads them. It needs 8 GB free and uses 3 to 12 GB.

### A computer that helps by itself

With a machine key nobody signs in: the computer gets a token of its own that only works for helping. The install line from
Machines, **Add a machine** does it all. By hand:

```bash
cyberscout-client --join 'cyberscout:http://192.168.1.20:7560#M-XXXX-XXXX-XXXX-XXXX' --join-process auto      # or track, clip
cyberscout-client --no-browser
```

The first command stores the token and exits; the second sets itself up and works. If the set-up fails it tries again after 5, 10,
20 minutes and so on.

### Exit codes

Of `--join`:

| | |
|---|---|
| 0 | joined, or it had joined with this key before and still helps |
| 2 | not a machine key, no usable server address, or a key for another server than the Client's (add `--server`) |
| 3 | a Client is running on this data folder: stop it first (the key wasn't used) |
| 4 | the server can't be reached |
| 5 | the server refused: key wrong, used or too old, too many tries, or an admin removed this computer |

### How fast

After the set-up it times the card on a piece of a real clip and works out the minutes per match; after the first matches it uses
their real times. An Apple M1 takes about 5 minutes a match, a server with an RTX 3060 about 3.5 from a fixed camera.

### What it runs

The tracker needs libraries with native code, which this program doesn't have. **Start helping** makes a separate Python for it in
the data folder, with [uv](https://docs.astral.sh/uv/) and the versions the server asks for. Nothing else on the computer changes.
The tracker's code and the detector come from the server and are checked against their checksums; when the server is updated, the
Client fetches the new code before the next match.

Developers can point it at another Python (`--process-python`), and test the install on its own with
`client/build/runtime_check.py --runtime auto`.

## Options

| option | environment | default |
|---|---|---|
| `--server URL` | | set in the app |
| `--alt-server URL` | | more addresses of the same server, up to 5; it also learns them by itself, but never one that is less safe than yours. `''` clears them |
| `--port` | `CYBERSCOUT_PORT` | 7600 |
| `--host` | `CYBERSCOUT_HOST` | 127.0.0.1: only this computer |
| `--data` | `CYBERSCOUT_DATA` | see [Storage](#storage) |
| `--no-browser` | | |
| `--join KEY`, `--join-process auto\|track\|clip` | | see above |
| `--process on\|off`, `--process-python PATH` | | switch helping, another Python for it |
| `--log-level` | `CYBERSCOUT_LOG` | INFO |
| `--version` | | |

## Storage

| | |
|---|---|
| macOS | `~/Library/Application Support/CyberScout` |
| Windows | `%APPDATA%\CyberScout` |
| Linux | `$XDG_DATA_HOME/cyberscout`, else `~/.local/share/cyberscout` |

```
config.json       settings
client.lock       one Client per folder; a second start opens the running one
session.json      your session with the server; never given to a page
machine.json      this computer's own token, after --join
client.sqlite3    the outbox, and saved answers of the server
site/ state/      the copy, and what it has of each event
web/              the web app
parts/ tmp/       downloads in progress
logs/client.log
processing/       everything for helping: Python, code, detector, recordings. Safe to delete when it isn't running and
                  processing/results/ is empty (finished matches the server doesn't have yet)
```

Deleting the folder resets the Client; changes that weren't sent are lost. **Uninstall** in the app removes the program, the icon
and the start at sign-in, and asks about the data.

## Troubleshooting

| | |
|---|---|
| Can't reach the server | **Test connection** says why. On the same network the address is `http://<address>:7560` |
| Works at home, not at the venue | the server's address at home doesn't work there. Admin, Settings, **Addresses** should list one that does |
| "Client not running" | start it with its icon. Nothing is lost |
| "Open Cyber-Scout from the client's own address" | use `http://127.0.0.1:7600/` |
| Port 7600 is taken | `--port 7601` |
| A certificate can't be verified | behind a proxy that opens TLS: `"ca_file": "/path/to/ca.pem"` in `config.json` |
| The graphics card isn't used | the page says why: driver, card too old, memory full. **Check again** after fixing it |
| Strange data | `logs/client.log`. Deleting `state/<event>.json` compares that event again from scratch |

## Development

Python's standard library only, 3.9 and up. `cyberscout_client.py` starts `csclient/app.py`.

| | |
|---|---|
| `web.py` | the local server: pages, proxy to the server, control api and who may use it |
| `sync.py`, `mirror.py`, `store.py`, `net.py` | sync and outbox; unpacking; settings, session, database; connections |
| `processor.py`, `procui.py` | helping, and its page |
| `gpu.py`, `procsetup.py`, `procnet.py`, `awake.py` | graphics card, install, speed of the connection, staying awake |
| `procrunner.py`, `clipper.py` | runs the tracker (the server sends this file with its code); recording |
| `machine.py`, `install.py` | machine keys and check-ins; stop and uninstall |

The page only gets answers with the Client's own cookie, from its own address, and changes need its token. So other websites can't
use it. The calls are listed in [docs/SYNC.md](../docs/SYNC.md); their fields are in the docstrings of `web.py` and
`processor.py`.

```bash
python3 -m unittest discover -s client/tests                                              # a few minutes, with a stand-in server
.venv/bin/python client/tests/e2e/run_e2e.py --data DIR --event 2026wasam                 # against the real api; DIR = a server's data/
```

**Building.** Every system builds its own program (PyInstaller) into `client/dist/`:

```bash
client/build/build.sh                                                  # macOS, Linux
CS_TARGET_ARCH=x86_64 client/build/build.sh                            # Intel program on an Apple silicon Mac
powershell -ExecutionPolicy Bypass -File client\build\build.ps1        # Windows
python3 client/build/smoke_test.py client/dist/<file>                  # does it start and answer?
```

On Linux build with an old glibc, so it runs on older systems: `PYTHON=$(uv python find 3.12) client/build/build.sh`. The version
is `BASE_VERSION` in `csclient/__init__.py` plus the commit. `.github/workflows/client.yml` tests and builds for Windows, both
kinds of Mac and Linux; a `v*` tag makes a draft release with all four. To put them on a server:
`cyber-scout clients client/dist`.
