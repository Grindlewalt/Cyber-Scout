# Cyber-Scout server on a Mac (no Docker, no sudo)

A spare for when no Linux server is at hand: api + web + worker + recorder as launchd LaunchAgents of one user, all under
`~/CyberScout/server/`, reachable at `http://<address>:7560` (nginx listens on this Mac's Tailscale address and loopback;
`CS_LISTEN="192.168.1.20 127.0.0.1"` for others). For a normal server use `deploy/install.sh` or `deploy/push.sh`; on a
Mac those run it in Docker Desktop, without the Mac's graphics chip.

Set up once, by hand, in `~/CyberScout/server/`: `bin/` (uv, deno, static ffmpeg + ffprobe), `venv/` (uv Python 3.12
with `server/requirements.txt` + the worker packages of the root `Dockerfile`, CPU `onnxruntime`), `nginx/` (nginx
built from source: `--with-http_realip_module --with-http_auth_request_module --with-http_gzip_static_module`).

- Deploy / update: `deploy/macos/deploy.sh SSH-HOST` (git archive HEAD -> `app/`, then `install-server.sh`).
- Logs: `~/CyberScout/server/logs/` (`com.cyberscout.{api,web,worker,recorder}.log`, nginx access/error).
- Restart one: `launchctl kickstart -k gui/$(id -u)/com.cyberscout.worker`.
- Extra environment (e.g. `PAUSE_PROCESSING=1`, `LIVE_ANY_DATE=1`): `~/CyberScout/server/server.env`.
- More matches at once: `CS_PROCESSORS=N` (N extra trackers; each wants several CPU cores and ~2 GB of memory).
- Inference (5-6 min per match measured on an M2): `FORCE_CPU=1` (no CUDA) + `ORT_COREML=1` (detector on the Apple GPU / Neural Engine via Core ML).
- Model: `data/models/robot.onnx` (see `live/train/README.md`).
- Client for laptops (`/downloads/`): put the builds in `data/downloads/`, or run `install-server.sh` with
  `CS_CLIENTS=<folder or URL>`. The install lines carry the first address nginx listens on.
