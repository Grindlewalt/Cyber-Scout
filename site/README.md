# Website and live demo

A static site for people who don't have Cyber-Scout yet: what it is, install guides, downloads, and a demo of the real app with
one past event. No build step for the pages, nothing loaded from elsewhere, no cookies, no analytics. **A team with one server
doesn't need it:** the server hands out the laptop program itself.

```
index.html, download.html, docs.html      the pages
assets/ fonts/ img/                       styles, scripts, font, pictures
demo/                                     made by tools/build_demo.py (not in git)
downloads/                                made by tools/publish_downloads.sh (only README.txt in git)
tools/                                    those two, the Client's install scripts, nginx.conf, the demo's own files
```

Light or dark follows the system; the switch in the footer changes it for the site and the demo. `?mode=light` or `dark` forces
one, for screenshots.

## The demo

`demo/` is `web/` as it is, with frozen results of **2026wasam**, opened on Sunday 09:00. Three files are added:

* `demo-boot.js` answers the api in the browser: a signed-in "Demo visitor" who can change the picklist, in this browser only.
  Everything else says that it is a demo. Nothing is sent anywhere.
* `demo-tail.js` shows a friendly page where data isn't included.
* `demo.css`.

Included: the dashboard with every replay time, schedule and match pages, rankings, teams and team pages, compare, defense,
picklist and odds, "What the words mean", This device, and three match replays without video. Not included: notes, Machines, Video
setup, Check robots, Admin, videos, offline copies.

Build it again after any change to `web/`:

```bash
rsync -a pat@192.168.1.20:/opt/cyber-scout/data/site/api/ /tmp/cs-api/
python3 site/tools/build_demo.py --data /tmp/cs-api
```

`--event`, `--ts` (one of the event's replay times), `--matches qm12,qm17,qm40` and `--snapshots one` (smaller) choose what goes
in.

## Look at it

```bash
python3 -m http.server 8080 --directory site
```

All links are relative, so it can also live in a subfolder.

## Publish

```bash
CS_SERVER_URL=http://192.168.1.20:7560 bash site/tools/publish_downloads.sh http://192.168.1.20:7580 pat@192.168.1.20 /srv/cyber-scout-site 7580
```

In order: the address people will use, the machine to put it on (ssh, Docker), a folder there **only for this** (everything else
in it is deleted), the port. `CS_SERVER_URL` is optional: the server the Client offers first. It

1. packs the last commit, the installers, the Client builds from `client/dist/` and the Android app into `downloads/`, with
   `SHA256SUMS`;
2. copies the site over, and the detector from the server's own install;
3. starts it as the container `cyber-scout-demo` with `tools/nginx.conf`.

The install lines have the address and the checksums built in, so they work only where that address can be reached. The site has
no sign-in: everybody who reaches it sees everything on it.

A server installed from such a site can update from it: [deploy/updater/README.md](../deploy/updater/README.md).

## Pictures

`img/` holds webp screenshots of the demo, light and dark. After a visible change, take them again from a local copy with
`?shot=1`, which hides the demo's own notes:

```bash
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --hide-scrollbars --force-device-scale-factor=2 \
  --window-size=1440,960 --virtual-time-budget=12000 --screenshot=dash.png "http://127.0.0.1:8080/demo/?shot=1&mode=light"
cwebp -q 80 -resize 2000 0 dash.png -o site/img/dashboard-light.webp
```
