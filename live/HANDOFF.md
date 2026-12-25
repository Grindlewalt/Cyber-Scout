# What was measured while the pipeline was built (history)

> **Old notes, not a description.** They were taken on one event's video (2026wasam), module by module, and some modules changed since. How the
> pipeline works now is in [docs/guide/pipeline.md](../docs/guide/pipeline.md). Kept because this is where its accuracy figures and its known
> weak spots come from.

## `fuel.py`: finding and tracking FUEL

- YouTube's 60 fps files often hold 30 fps content, every other frame twice. The tracker works in seconds for that reason.
- Streams of balls on one path still register, because the running background falls fast (about 0.05 s) and rises slowly (0.8 s).
- About 1500 flying tracks per match, 2.5 to 3 times the real shots: pieces and things that aren't shots. In dense streams about 70 % of the
  balls are found; 80 to 85 % of the tracks called flying are.
- Weak spots: balls touching in dense volleys, the top of an arc behind the score bar, yellow shirts, balls pushed by robots, a moved camera.

## `shots.py`: who shot, and did it go in

- Every possible shooter and launch time is solved together with the flight; the cheapest wins, and its lead over the next one is the
  confidence.
- On 11 matches it was not tuned on: made shots against TBA .91 in total, r = .96. Who shot: about 96 % right where it could be checked.
  Made or not: about 90 %. Missed: about 60 %.
- Later the blue hub's undercount was fixed (.85 to about .94) and telling a miss from a pass went from .69 to .83.
- Weak spots: very dense streams, passes, a slight overcount of the red human player.

## `ocr.py` and `fuse.py`: which robot is which

- About 99.5 % of the accepted readings are right.
- Against 19 matches labelled by hand: 87.6 % of all moments right, 95.3 % of those it gives an answer for; 98.9 % when it is at least 80 %
  sure. The version before had 32.5 %, no better than chance.
- How a robot looks (colour, shape) is weak evidence: AUC .49 to .65.
- Weak spot: robots whose number is never read. They are only known by joining the pieces, with a confidence of .3 to .7.

## `integrity.py`: the wrong video

- Finds a video of another match in 570 of 570 tries with swapped teams, no false alarm in 10. Reading against all teams of the event does
  not make the identification better, so those readings are not thrown out.

## `analytics.py`

- Solid: distance, speed, zones, auto paths, lanes. Shaky: contact and pins (robots get swapped when they touch), time of the climb.

## `intakes.py`: pickups

- About .88 of the pickups it reports are real, and it finds about .45 of all. Counts are "at least".

## Driver-station cameras: `stationcam.py`, `station_ocr.py`, `hubcam.py`

Used only when "Also read the driver-station cameras" is on and the event has uploads with these cameras.

- Time offset to the main video: right within one frame at 30 fps. Camera fit: AprilTags within .2 to .6 pixels.
- Bumper numbers from these cameras: 88.1 to 91.7 % of all moments right on ten matches, wrong ones from 23 to 8, for one to two minutes per
  match.
- Checking shots with them confirms 36 % of the made shots (16 of 16 right) but changes few results: it makes the confidence higher, not the
  count better. About 45 % of the shots at a hub aren't seen by them.
