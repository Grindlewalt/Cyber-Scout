# Cyber-Scout

Scouting and strategy for FRC teams, from the match video alone. Cyber-Scout watches an event, follows all six robots and
the FUEL they shoot, reads the bumper numbers, and turns that into a plan for your next match, a page per team, a picklist
and alliance-selection odds. It runs on your team's own computer, and phones and laptops keep working when the venue Wi-Fi
doesn't. Built for 2026 REBUILT by FRC Team 4911 CyberKnights.

Every number from video says how many matches it rests on, and "at least" when the video missed some FUEL.

## The parts

```
The Blue Alliance      match videos, livestream
        |                       |
        +-----------+-----------+
                    v
   the server: one computer that stays on, best with an NVIDIA card     <--- computers that help:
     finds the video, tracks each match, works out the plans                 laptops that track matches
     web app on port 7560: accounts, notes, picklist, results                or record the stream
                    |
        +-----------+-----------+
        v                       v
   phones and tablets        laptops with the Cyber-Scout Client
   (browser or Android app)  (a full copy, for venues without Wi-Fi)
```

## Set up a server

You need a computer that stays on. Linux with an NVIDIA card is best, with or without Docker; macOS and Windows work too, with
Docker, slower without a card.

```bash
curl -fsSL https://raw.githubusercontent.com/Grindlewalt/Cyber-Scout/main/deploy/install.sh | bash
```

It asks a few questions, shows one plan, and ends with a link to make your admin account. The setup page then wants a free key
from The Blue Alliance, your team number and your event. The robot detector (`robot.onnx`) is not in this repository: without
it you get results, notes and picklists, but no tracking. Upload it on the setup page or later. Windows, the detector and everything
else: [deploy/README.md](deploy/README.md). Linux without Docker: add `-s -- --native` after `bash`.

## Add a teammate

In the app: **Admin**, **Teammates**, **Invite someone**. They scan the code or open the link and are signed in. Your own second
device: **My account**, **Add another device**.

## Add a computer that helps

In the app: **Machines**, **Add a machine**, give it a name, and paste the line it shows on that computer. A laptop with a good
graphics card tracks matches; any other records the livestream and sends clips (**Recording only**). It then works by itself.

## On match day

1. The day before: **Dashboard** and **Admin**, **Status** say what is still missing. **Video setup** has the camera. Make a backup:
   `cyber-scout backup` on the server.
2. On phones, open the app once over https (**This device** says if it is). The main pages are kept by themselves; the connection
   menu saves the whole event.
3. **Dashboard** opens on the plan for your next match. **Teams** is a page per robot, **Picklist** has an alliance-selection
   mode, and **Check robots** is where a wrong team number gets fixed.

## Read more

| | |
|---|---|
| [docs/guide/README.md](docs/guide/README.md) | the whole system in ten minutes, then a page per part |
| [deploy/README.md](deploy/README.md) | install, update, back up and look after the server |
| [client/README.md](client/README.md) | the Client: a laptop's own copy, and helping with matches |
| [android/README.md](android/README.md) | the Android app |
| [docs/DATA.md](docs/DATA.md) | the numbers in a spreadsheet or a script |

```
live/     the pipeline: video, tracking, shots, strategy      client/   the Cyber-Scout Client for laptops
server/   the API: accounts, notes, picklists, settings       android/  the Android app
web/      the web app (plain JavaScript, no build step)       deploy/   installers, compose files, updater
site/     the public website and demo                         events/   camera files that come with the code
```

## Credits

Robot tracking builds on [autoscout](https://github.com/samdev-7/autoscout) by Sam Liu (MIT); its README is
[docs/AUTOSCOUT_README.md](docs/AUTOSCOUT_README.md). Field geometry and AprilTag layouts come from
[WPILib](https://github.com/wpilibsuite/allwpilib), match data from [The Blue Alliance](https://www.thebluealliance.com). The
bumper reading uses PP-OCRv3 models (Apache-2.0, via rapidocr_onnxruntime).

MIT license: [LICENSE](LICENSE).
