# A server on a Mac, without Docker

For when no Linux server is at hand and you want the Mac's own graphics chip for tracking. It runs the api, web server, worker and
recorder as LaunchAgents of one user, without `sudo`, all in `~/CyberScout/server/`. For anything else use the normal installer
([deploy/README.md](../README.md)); on a Mac it runs in Docker Desktop and tracks on the CPU.

## Once, by hand

The scripts expect these in `~/CyberScout/server/`:

| | |
|---|---|
| `bin/` | `uv`, `deno`, static `ffmpeg` and `ffprobe` |
| `venv/` | Python 3.12 with `server/requirements.txt`, the worker's packages from the root `Dockerfile`, and `onnxruntime` instead of the CUDA one |
| `nginx/` | nginx built with `--with-http_realip_module --with-http_auth_request_module --with-http_gzip_static_module` |
| `data/models/robot.onnx` | the detector ([live/train/README.md](../../live/train/README.md)) |

## Install and update

```bash
deploy/macos/deploy.sh SSH-HOST          # from another computer: sends the last commit and installs it
```

It resumes after a broken connection. On the Mac itself, with the code in `~/CyberScout/server/app`:
`bash app/deploy/macos/install-server.sh`. The page is then at `http://<address>:7560`.

## Settings

For one run of `install-server.sh`:

| | |
|---|---|
| `CS_LISTEN="192.168.1.20 127.0.0.1"` | addresses to listen on. Default: the Mac's Tailscale address and itself |
| `CS_PORT=7560` | port |
| `CS_PROCESSORS=N` | N more matches at once; each wants several CPU cores and about 2 GB of memory |
| `CS_CLIENTS=<folder or URL>` | programs for laptops. Or put them in `data/downloads/` |

To keep: `server.env` in the same folder, e.g. `PAUSE_PROCESSING=1` or `CS_PROCESSORS=1`.

## Looking after it

Logs are in `~/CyberScout/server/logs/`. Restart one part:

```bash
launchctl kickstart -k gui/$(id -u)/com.cyberscout.worker          # or .api, .web, .recorder
```

There is no `cyber-scout` command and no updater here. Copy `data/` for a backup, with the services stopped.
