#!/usr/bin/env bash
# Cyber-Scout on Linux without Docker: the same parts as docker-compose.yml, as services of one normal user (systemd
# --user). install.sh --native and the cyber-scout command use this in the place of `docker compose`, so it takes the same
# words. For people there is the cyber-scout command.
#
#   cs-native.sh [--dir DIR] build [SERVICE...]      Python, its packages, the web files and nginx.conf, in DIR/native
#                            up [--force-recreate] [SERVICE...]     start; restarts only what changed
#                            stop | down [SERVICE...]               down: also removes the services (never any data)
#                            ps [--status running] [--format F]     "service state" lines
#                            logs [--tail N] [-f] SERVICE
#                            exec SERVICE COMMAND...                with that service's settings
#                            card SERVICE                           does the tracker really compute on its graphics card?
#                            run SERVICE                            (what the systemd units start)
#
# DIR holds app/ (the code), data/, .env, and native/: venv (Python packages), python, tools (uv), web (the pages), nginx.conf,
# run (the api's socket), tmp, home. Nothing outside DIR but the unit files in ~/.config/systemd/user.
set -euo pipefail

main() {
die() { printf 'x %s\n' "$*" >&2; exit 1; }
say() { printf '%s\n' "$*"; }
SELF="$(readlink -f "${BASH_SOURCE[0]}")"; APP="$(cd "$(dirname "$SELF")/../.." && pwd -P)"; DIR="$(dirname "$APP")"
if [ "${1:-}" = --dir ]; then DIR="$(cd "${2:?}" 2>/dev/null && pwd -P)" || die "no such folder: $2"; shift 2; fi
APP="$DIR/app"; DATA="$DIR/data"; NAT="$DIR/native"
CMD="${1:-}"; [ $# = 0 ] || shift
[ -f "$DIR/.env" ] || die "$DIR has no .env, so it isn't a Cyber-Scout server"
# these names go into unit files and nginx.conf
[[ "$DIR" =~ ^/[A-Za-z0-9/._+@-]+$ ]] || die "without Docker the folder's name can only have letters, digits and . _ + @ - in it: $DIR"

# ---------------------------------------------------------------- settings: .env is read as text, never run
ENV_TEXT="$(cat "$DIR/.env")"
val() {  # val KEY [DEFAULT]: as Docker Compose reads it (the last line counts; quotes and a comment behind it off)
  local v; v="$(printf '%s\n' "$ENV_TEXT" | sed -n "s/^\(export \)\{0,1\}$1=//p" | tail -n 1)"
  case "$v" in
    \"*\"*) v="${v#\"}"; v="${v%%\"*}";;
    \'*\'*) v="${v#\'}"; v="${v%%\'*}";;
    *) v="$(printf '%s' "$v" | sed -e 's/[[:space:]]#.*//' -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//')";;
  esac
  printf '%s' "${v:-${2:-}}"
}
PREFIX="$(val CS_PREFIX cyber-scout)"; [[ "$PREFIX" =~ ^[a-z0-9][a-z0-9-]*$ ]] || die "bad CS_PREFIX in $DIR/.env: $PREFIX"
MEDIA="$(val MEDIA_DIR ./data/media)"; case "$MEDIA" in /*) ;; ./*) MEDIA="$DIR/${MEDIA#./}";; *) MEDIA="$DIR/$MEDIA";; esac
case "$MEDIA" in *[\"\\\$\;\{\}%]*) die "the video folder's name has a character that doesn't work here: $MEDIA";; esac
CPU=0; if [ "$(val FORCE_CPU)" = 1 ] || [[ "$(val COMPOSE_FILE)" == *docker-compose.cpu.yml* ]]; then CPU=1; fi
SOCK="$NAT/run/api.sock"; [ "${#SOCK}" -le 100 ] || die "the folder's name is too long: $DIR"
RUNTIME="$(cat "$NAT/runtime" 2>/dev/null || echo none)"           # what the packages can do: none (no tracking) | cpu | cuda

UNITS="${CS_USER_UNITS:-$HOME/.config/systemd/user}"
export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
sc() { systemctl --user "$@"; }
need_systemd() {
  [ "$(id -u)" != 0 ] || die "run this as the user the server belongs to, not as root or with sudo"
  sc show-environment >/dev/null 2>&1 || die "this user's systemd isn't running. Sign in again, or: sudo loginctl enable-linger $(id -un)"
}

# ---------------------------------------------------------------- the services
count() { local n; n="$(val "PROCESSORS_GPU$1" 0)"; case "$n" in ""|*[!0-9]*) n=0;; esac; [ "$n" -le 8 ] || n=8; echo "$n"; }
every() {  # every service this server should run, one a line (api first); without tracking packages only the site
  local i n
  echo api; echo web
  [ "$RUNTIME" != none ] || return 0
  echo worker; echo recorder
  for i in 0 1; do for ((n = 1; n <= $(count "$i"); n++)); do echo "processor-gpu$i-$n"; done; done
}
pick() {  # pick [SERVICE...]: those (processor-gpu0 = all its jobs), or every one
  local s all; all="$(every)"
  [ $# -gt 0 ] || { echo "$all"; return 0; }
  for s in "$@"; do
    case "$s" in
      processor-gpu[01]) printf '%s\n' "$all" | grep "^$s-" || true;;
      api|web|worker|recorder)
        if grep -qx "$s" <<<"$all"; then echo "$s"; else say "$s: this server was installed without tracking" >&2; fi;;
      *) die "no service '$s'";;
    esac
  done
}
unit() { echo "$PREFIX-$1.service"; }
installed() {  # our units on this machine: the services, also ones that are too many now
  local f s
  for f in "$UNITS/$PREFIX"-{api,web,worker,recorder,processor-gpu[01]-[0-9]}.service; do
    [ -f "$f" ] && grep -qxF "# server: $DIR" "$f" || continue
    s="${f##*/}"; s="${s#"$PREFIX"-}"; echo "${s%.service}"
  done
}
state() {
  case "$(sc show -p ActiveState --value "$(unit "$1")" 2>/dev/null || true)" in
    active|reloading) echo running;; activating) echo restarting;; deactivating) echo stopping;; *) echo exited;;
  esac
}

# ---------------------------------------------------------------- what each service sees (the same as in docker-compose.yml)
E=()
settings() {  # settings SERVICE -> E
  local s="$1" k i home="$NAT/home" tmp="$NAT/tmp/$1"
  E=("PATH=$NAT/venv/bin:/usr/local/bin:/usr/bin:/bin" "HOME=$home" "TMPDIR=$tmp" "LANG=C.UTF-8" "TZ=$(val TZ UTC)" \
     "PYTHONUNBUFFERED=1" "PYTHONDONTWRITEBYTECODE=1" "DATA=$DATA" "MEDIA=$MEDIA")
  if [ "$s" = api ]; then           # only these: a secret or a worker setting in .env never reaches it
    E+=("CS_MODE=native" "CS_VERSION=$(cat "$NAT/version" 2>/dev/null || true)" "COOKIE_SECURE=$(val COOKIE_SECURE auto)" \
        "SESSION_IDLE_DAYS=$(val SESSION_IDLE_DAYS 7)" "SESSION_MAX_DAYS=$(val SESSION_MAX_DAYS 30)" \
        "PASSWORD_MIN=$(val PASSWORD_MIN 10)" "MEMBER_PASSWORD_MIN=$(val MEMBER_PASSWORD_MIN 4)" \
        "SETUP_CODE_REQUIRED=$(val SETUP_CODE_REQUIRED 1)" "SERVER_NAME=$(val SERVER_NAME)" "SYNC_CACHE_MB=$(val SYNC_CACHE_MB 256)" \
        "CS_URL_ALLOW=$(val CS_URL_ALLOW)" "CS_PROBE_LINKS=$(val CS_PROBE_LINKS 1)")
    return 0
  fi
  [ "$s" != web ] || return 0
  local own=("${E[@]}"); E=()
  while IFS= read -r k; do E+=("$k=$(val "$k")"); done \
    < <(printf '%s\n' "$ENV_TEXT" | sed -nE 's/^(export )?([A-Za-z_][A-Za-z0-9_]*)=.*/\2/p' | sort -u | grep -vxE 'PATH|HOME|LD_.*|PYTHON.*|BASH_ENV|ENV')
  E+=("${own[@]}" "YTDLP=$NAT/venv/bin/yt-dlp")
  # The cards, numbered like nvidia-smi does. A service sees only its own, from 0, as in a container (CS_CARDS: for its log).
  if [ "$CPU" = 1 ] || [ "$RUNTIME" != cuda ]; then E+=("FORCE_CPU=1" "CUDA_VISIBLE_DEVICES=")
  else
    case "$s" in processor-gpu*) i="${s#processor-gpu}"; i="${i%%-*}";; *) i="$(val GPU_IDS 0)";; esac
    E+=("CUDA_DEVICE_ORDER=PCI_BUS_ID" "CUDA_VISIBLE_DEVICES=$i" "CS_CARDS=$i")
  fi
  case "$s" in
    worker) E+=("MEDIA_PROXIES=$(val MEDIA_PROXIES 1)" "PROXY_GPU=$(val PROXY_GPU 1)" "PROXY_ENCODER=$(val PROXY_ENCODER auto)");;
    processor-gpu*) i="${s#processor-gpu}"; i="${i%%-*}"; E+=("PROCESSOR_TAG=gpu$i" "HOST_GPU=$i" "GPU_DEVICE=0" "OCR_GPU=0");;
  esac
}
cmd_run() {
  local s="${1:?}" tmp="$NAT/tmp/${1:?}"
  mkdir -p "$NAT/home" "$NAT/run" "$tmp"; find "${tmp:?}" -mindepth 1 -delete || true       # (only this service's own scratch folder)
  settings "$s"; cd "$APP"
  case "$s" in
    api) rm -f "$SOCK"
         exec env -i "${E[@]}" python -m uvicorn server.main:app --uds "$SOCK" --no-server-header --no-access-log --log-level info;;
    # (nginx opens its log by name, which works for a pipe but not for the socket systemd gives it)
    web) mkdir -p "$tmp/body" "$tmp/proxy" "$tmp/auth"; exec "$(nginx_bin)" -p "$tmp/" -c "$NAT/nginx.conf" > >(exec cat) 2>&1;;
    worker) exec env -i "${E[@]}" python -u live/worker.py;;
    recorder) exec env -i "${E[@]}" python -u live/worker.py --recorder;;
    processor-gpu[01]-[0-9]) exec env -i "${E[@]}" python -u live/worker.py --process-only;;
    *) die "no service '$s'";;
  esac
}
cmd_exec() {
  [ "${1:-}" != -T ] || shift
  local s="${1:?}"; shift
  mkdir -p "$NAT/home" "$NAT/tmp/exec"; settings "$s"; E+=("TMPDIR=$NAT/tmp/exec"); cd "$APP"
  exec env -i "${E[@]}" "$@"
}
cmd_card() {  # a convolution on the card, checked against its known result: driver, CUDA and cuDNN all have to work for that
  local s="${1:-worker}"; [[ "$s" != processor-gpu[01] ]] || s="$s-1"
  [ "$RUNTIME" = cuda ] && [ "$CPU" = 0 ] || { say "no graphics card is used"; return 1; }
  # The services may not gain rights, so CUDA can't make this file itself as it would for a person: it has to be there
  if [ -e /dev/nvidiactl ] && [ ! -e /dev/nvidia-uvm ]; then say "the driver's /dev/nvidia-uvm is missing: sudo nvidia-modprobe -u -c 0, then restart the server"; return 1; fi
  cmd_exec "$s" python - <<'P'
import os, subprocess, sys
import numpy as np, onnxruntime as ort
def f(n, b): return bytes([n << 3 | 2, len(b)]) + b                       # one length-delimited protobuf field
def v(n, i): return bytes([n << 3, i])
def io(n, name): return f(n, f(1, name) + f(2, f(1, v(1, 1) + f(2, b"".join(f(1, v(1, d)) for d in (1, 1, 3, 3))))))
model = v(1, 8) + f(8, v(2, 13)) + f(7, f(1, f(1, b"x") + f(1, b"w") + f(2, b"y") + f(4, b"Conv")) + f(2, b"g") + io(11, b"x") + io(11, b"w")
                                     + f(12, f(1, b"y") + f(2, f(1, v(1, 1) + f(2, b"".join(f(1, v(1, 1)) for _ in range(4)))))))
try: ort.preload_dlls()
except Exception: pass
ort.set_default_logger_severity(4)
names = subprocess.run(["nvidia-smi", "--query-gpu=name", "--format=csv,noheader", "-i", os.environ["CS_CARDS"]], capture_output=True, text=True).stdout.split("\n")
for i, n in enumerate(os.environ["CS_CARDS"].split(",")):
    s = ort.InferenceSession(model, providers=[("CUDAExecutionProvider", {"device_id": i}), "CPUExecutionProvider"])
    if s.get_providers()[0] != "CUDAExecutionProvider": sys.exit(f"GPU {n}: CUDA didn't start, so it would track on the CPU")
    a = np.ones((1, 1, 3, 3), np.float32)
    if abs(float(s.run(None, {"x": a, "w": a * 2})[0].item()) - 18) > 1e-3: sys.exit(f"GPU {n}: wrong result")
    print(f"GPU {n}: {names[i] if i < len(names) else 'works'}")
P
}

# ---------------------------------------------------------------- build: everything new is made next to the old, then takes its place
nginx_bin() { command -v nginx 2>/dev/null || { [ -x /usr/sbin/nginx ] && echo /usr/sbin/nginx; } || die "nginx isn't installed"; }
get_uv() {  # -> UV: the version and checksum that the Client uses too
  local pins="$APP/client/csclient/procsetup.py" f="uv-x86_64-unknown-linux-gnu.tar.gz" v sha t
  case "$(uname -m)" in aarch64|arm64) f="uv-aarch64-unknown-linux-gnu.tar.gz";; esac
  v="$(sed -n 's/^UV_VERSION = "\([0-9.]*\)".*/\1/p' "$pins")"
  sha="$(grep -A1 -F "\"$f\"" "$pins" | grep -oE '[0-9a-f]{64}' | head -n 1)"
  [ -n "$v" ] && [ -n "$sha" ] || die "no uv version in $pins"
  UV="$NAT/tools/uv-$v/uv"
  [ ! -x "$UV" ] || return 0
  say "downloading uv $v (it installs Python and the packages)"
  t="$(mktemp -d "$NAT/tmp/uv.XXXXXX")"
  curl -fsSL --retry 3 --connect-timeout 15 -o "$t/$f" "https://github.com/astral-sh/uv/releases/download/$v/$f" || die "couldn't download uv from GitHub"
  [ "$(sha256sum "$t/$f" | cut -d' ' -f1)" = "$sha" ] || die "the download of uv doesn't match its checksum: not used"
  tar -xzf "$t/$f" -C "$t" --strip-components 1; mkdir -p "${UV%/*}"; mv "$t/uv" "$UV"; rm -rf "${t:?}"
}
packages() {  # packages none|cpu|cuda -> native/venv
  local rt="$1" py t="$NAT/tmp/build" want new
  export UV_CACHE_DIR="$NAT/uv-cache" UV_PYTHON_INSTALL_DIR="$NAT/python" UV_NO_CONFIG=1 UV_PYTHON_PREFERENCE=only-managed \
         UV_HTTP_TIMEOUT=300 UV_NO_PROGRESS=1 NO_COLOR=1
  unset VIRTUAL_ENV PYTHONPATH PYTHONHOME
  mkdir -p "$t"; get_uv
  want="$(sed -n 's/^PYTHON = "\([0-9.]*\)".*/\1/p' "$APP/server/routers/processing.py")"; want="${want:-3.12}"
  "$UV" python install "$want" && py="$("$UV" python find "$want")" || die "couldn't install Python $want"
  cp "$APP/server/requirements.txt" "$t/pins.txt"
  # the tracker's packages are listed once, in server/routers/processing.py (the Client installs the same ones)
  [ "$rt" = none ] || "$py" -I - "$APP/server/routers/processing.py" "$rt" >> "$t/pins.txt" <<'P' || die "couldn't read the list of packages"
import ast, sys
ns = {}
for n in ast.parse(open(sys.argv[1], encoding="utf-8").read()).body:
    if isinstance(n, ast.Assign) and getattr(n.targets[0], "id", "") in ("REQUIREMENTS", "RUNTIMES", "CLIP_EXTRAS"):
        exec(compile(ast.Module([n], []), "pins", "exec"), ns)
print()
print("\n".join((ns["RUNTIMES"]["cuda"] if sys.argv[2] == "cuda" else ns["REQUIREMENTS"]) + [r for r in ns["CLIP_EXTRAS"] if r.startswith("deno==")]))
P
  new="$NAT/venv-$( { echo "$rt $py"; cat "$t/pins.txt" "$APP/live/requirements-ytdlp.txt"; } | sha256sum | cut -c1-12)"
  if [ -f "$new/complete" ]; then say "the Python packages are up to date"
  else
    rm -rf "${new:?}"
    say "installing the Python packages$([ "$rt" != cuda ] || echo " (about 1.8 GB to download)")"
    "$UV" venv --quiet --python "$py" "$new" && "$UV" pip install --python "$new/bin/python" -r "$t/pins.txt" || die "couldn't install the Python packages"
    if [ "$rt" != none ]; then
      "$UV" pip install --python "$new/bin/python" --require-hashes --no-deps -r "$APP/live/requirements-ytdlp.txt" || die "couldn't install yt-dlp"
    fi
    "$new/bin/python" -I -c "import fastapi, uvicorn, argon2, sys
if sys.argv[1] != 'none': import onnxruntime, av, cv2, numpy, scipy, networkx, pupil_apriltags, yt_dlp" "$rt" || die "the Python packages don't work on this machine (see above)"
    touch "$new/complete"
  fi
  ln -sfn "$(basename "$new")" "$NAT/venv.new" && mv -Tf "$NAT/venv.new" "$NAT/venv"
}
web_files() {  # = web/Dockerfile: every script and style gets ?v=<its hash>, text files are compressed once
  local w="$NAT/web.new" all f v
  rm -rf "${w:?}"; mkdir -p "$w"
  cp "$APP"/web/*.html "$APP"/web/*.js "$APP"/web/*.css "$APP/web/field.jpg" "$APP/web/manifest.webmanifest" "$w/"
  cp -R "$APP/web/fonts" "$APP/web/icons" "$w/"
  ( cd "$w"; all="$(cat ./*.js ./*.css | md5sum | cut -c1-10)"
    for f in *.js *.css; do
      v="$(md5sum < "$f" | cut -c1-10)"; [ "$f" != sync.js ] || v="$all"
      sed -i -e "s#src=\"$f\"#src=\"$f?v=$v\"#" -e "s#href=\"$f\"#href=\"$f?v=$v\"#" index.html
    done
    grep -q "sync.js?v=$all" index.html || die "the pages couldn't be put together"
    for f in *.html *.js *.css; do gzip -9 -n -c "$f" > "$f.gz"; touch -r "$f" "$f.gz"; done )
  mkdir -p "$DATA/site/api" "$DATA/downloads"
  ln -s "$DATA/site/api" "$w/api"; ln -s "$MEDIA" "$w/media"; ln -s "$DATA/downloads" "$w/downloads"
}
nginx_conf() {  # web/nginx.conf, with this machine's folders and port instead of the container's
  local bind port tmp="$NAT/tmp/web"
  bind="$(val WEB_BIND 0.0.0.0)"; port="$(val WEB_PORT 7560)"
  [[ "$port" =~ ^[0-9]+$ ]] && [[ "$bind" =~ ^[][0-9a-fA-F.:]+$ ]] || die "bad WEB_PORT or WEB_BIND in $DIR/.env"
  [ "$port" -ge 1024 ] || die "port $port needs root: without Docker use a port from 1024 up"
  {
    echo "# made from app/web/nginx.conf by deploy/native/cs-native.sh: changes here are lost"
    echo "daemon off; worker_processes 2; worker_rlimit_nofile 8192; pid $NAT/run/nginx.pid; error_log stderr warn;"
    echo "events { worker_connections 1024; }"
    echo "http {"
    echo "types { text/html html; text/css css; application/javascript js; application/json json; text/plain txt; text/xml xml; image/jpeg jpg jpeg;"
    echo "  image/png png; image/webp webp; image/svg+xml svg; image/gif gif; image/x-icon ico; font/woff2 woff2; font/woff woff; video/mp4 mp4; video/webm webm;"
    echo "  video/mp2t ts; application/vnd.apple.mpegurl m3u8; application/pdf pdf; }"
    echo "default_type application/octet-stream; sendfile on; keepalive_timeout 65; access_log /dev/stdout;"
    echo "client_body_temp_path $tmp/body; proxy_temp_path $tmp/proxy; fastcgi_temp_path $tmp/x; uwsgi_temp_path $tmp/x; scgi_temp_path $tmp/x;"
    # - who may say what a visitor's address is: only this machine itself (there is no Docker network here)
    # - no Docker names to look up; the api listens on a socket file, which nobody else on the network or this machine reaches
    # - /api, /media and /downloads are links to folders the tracker writes in: links inside those are not followed
    sed -e '/^[[:space:]]*set_real_ip_from 172\./d' -e '/^[[:space:]]*172\.16\.0\.0\/12[[:space:]]/d' \
        -e '/^[[:space:]]*resolver /d' -e "s#set \$api http://api:8000;#set \$api http://unix:$SOCK:;#" \
        -e "s#/var/cache/nginx/cs_auth#$tmp/auth#" -e "s#root /usr/share/nginx/html;#root $NAT/web;#" \
        -e "s#^\([[:space:]]*\)listen 80;#\1listen $bind:$port;#" \
        -e 's#^\([[:space:]]*\)location /api/ {#&\n\1    disable_symlinks on from=$document_root/api;#' \
        -e 's#^\([[:space:]]*\)location /media/ {#&\n\1    disable_symlinks on from=$document_root/media;#' \
        -e 's#^\([[:space:]]*\)location ^~ /downloads/ {#&\n\1    disable_symlinks on from=$document_root/downloads;#' "$APP/web/nginx.conf"
    echo "}"
  } > "$NAT/nginx.conf.new"
  if grep -nE '172\.16|127\.0\.0\.11|http://api:|/usr/share/nginx|/var/cache|listen 80;' < <(sed 's/#.*//' "$NAT/nginx.conf.new"); then die "web/nginx.conf changed in a way this script doesn't know (see above)"; fi
  [ "$(grep -c 'disable_symlinks on from=' "$NAT/nginx.conf.new")" = 3 ] || die "web/nginx.conf changed in a way this script doesn't know (its folders)"
}
cmd_build() {
  local rt=none s bin
  [ "$(id -u)" != 0 ] || die "run this as the user the server belongs to, not as root or with sudo"
  if [ $# = 0 ]; then rt=cpu; else for s in "$@"; do case "$s" in worker|recorder|processor-*) rt=cpu;; esac; done; fi
  [ "$rt" = none ] || [ "$CPU" = 1 ] || rt=cuda
  [ "$rt" = none ] || [ "$(uname -m)" = x86_64 ] || die "tracking without Docker needs an x86-64 processor (a package it uses has no build for $(uname -m))"
  mkdir -p "$NAT"/{tmp,run,home,tools}; chmod 700 "$NAT/run" "$NAT/home"
  bin="$(nginx_bin)"
  for s in http_realip http_auth_request http_gzip_static http_sub; do
    grep -q -- "--with-${s}_module" < <("$bin" -V 2>&1) || die "this machine's nginx was built without the ${s}_module, which the web app needs"
  done
  packages "$rt"
  say "putting the pages together"; web_files; nginx_conf
  mkdir -p "$NAT/tmp/web"; "$bin" -t -q -p "$NAT/tmp/web/" -c "$NAT/nginx.conf.new" 2>&1 || die "nginx doesn't accept its settings (see above)"
  rm -rf "${NAT:?}/web.old"; [ ! -d "$NAT/web" ] || mv "$NAT/web" "$NAT/web.old"
  mv "$NAT/web.new" "$NAT/web"; rm -rf "${NAT:?}/web.old"; mv -f "$NAT/nginx.conf.new" "$NAT/nginx.conf"
  # a version for the pages (a device gets them again when it changes), and one for `up`: what runs older code starts again
  ( cd "$APP" && find server web src live client/csclient/procrunner.py deploy/native -type f ! -name '*.pyc' ! -path 'server/tests/*' -print0 \
      | LC_ALL=C sort -z | xargs -0 sha256sum | sha256sum | cut -c1-12 ) > "$NAT/code"
  printf '%s' "${GIT_SHA:-}" | tr -cd 'A-Za-z0-9._-' | cut -c1-40 > "$NAT/version"
  [ -s "$NAT/version" ] || echo "src-$(cut -c1-10 "$NAT/code")" > "$NAT/version"
  echo "$rt" > "$NAT/runtime"
}

# ---------------------------------------------------------------- the units
BOX=()
sandbox() {  # the walls a container would give, as far as this system lets a user's services have them
  local home=read-only p
  BOX=()
  systemd-run --user --quiet --wait --collect -p ProtectSystem=strict -p PrivateTmp=yes -p ProtectHome=tmpfs true >/dev/null 2>&1 || return 0
  case "$DIR/ $MEDIA/" in *" /home/"*|/home/*|*" /root/"*|/root/*|*" /run/user/"*) home=tmpfs;; *) home=yes;; esac
  # read-only: the whole system. Writable: this service's folders. /home and /run/user (keys, and the way to start other services): gone
  BOX=("ProtectSystem=strict" "PrivateTmp=yes" "ProtectHome=$home" "ProtectKernelTunables=yes" "ProtectControlGroups=yes" "RestrictRealtime=yes")
  if [ "$home" = tmpfs ]; then BOX+=("BindReadOnlyPaths=$APP $NAT $DIR/.env"); fi
  for p in "$@"; do
    mkdir -p "$p"
    if [ "$home" = tmpfs ]; then BOX+=("BindPaths=\"$p\""); else BOX+=("ReadWritePaths=\"$p\""); fi
  done
}
limit() { printf '%s' "$1" | tr 'kmgtb' 'KMGT\0' | tr -d '\0'; }       # 12g, as Docker writes it -> 12G
unit_text() {
  local s="$1" mem tasks=4096 x
  mkdir -p "$NAT/tmp/$s"
  case "$s" in
    api) mem="$(val API_MEM_LIMIT 1g)"; tasks=256; sandbox "$DATA" "$MEDIA" "$NAT/run" "$NAT/home" "$NAT/tmp/$s";;
    web) mem="$(val WEB_MEM_LIMIT 256m)"; tasks=256; sandbox "$NAT/run" "$NAT/home" "$NAT/tmp/$s"
         if [[ " ${BOX[*]:-} " == *"ProtectHome=tmpfs"* ]]; then BOX+=("BindReadOnlyPaths=\"$DATA/site\" \"$DATA/downloads\" \"$MEDIA\""); fi;;
    worker) mem="$(val WORKER_MEM_LIMIT 12g)"; sandbox "$DATA" "$MEDIA" "$NAT/home" "$NAT/tmp/$s";;
    recorder) mem="$(val RECORDER_MEM_LIMIT 8g)"; sandbox "$DATA" "$MEDIA" "$NAT/home" "$NAT/tmp/$s";;
    *) mem="$(val PROCESSOR_MEM_LIMIT 6g)"; tasks=2048; sandbox "$DATA" "$MEDIA" "$NAT/home" "$NAT/tmp/$s";;
  esac
  cat <<EOF
# written by deploy/native/cs-native.sh: changes here are lost
# server: $DIR
[Unit]
Description=Cyber-Scout $s
StartLimitIntervalSec=0

[Service]
Type=exec
ExecStart=/usr/bin/env bash $APP/deploy/native/cs-native.sh --dir $DIR run $s
Restart=always
RestartSec=5
TimeoutStopSec=30
NoNewPrivileges=yes
LimitCORE=0
MemoryMax=$(limit "$mem")
TasksMax=$tasks
SyslogIdentifier=$PREFIX-$s
EOF
  for x in "${BOX[@]+"${BOX[@]}"}"; do echo "$x"; done
  printf '\n[Install]\nWantedBy=default.target\n'
}
stamp() { { cat "$NAT/code" "$NAT/runtime"; readlink "$NAT/venv"; cat "$UNITS/$(unit "$1")" "$NAT/nginx.conf"; printf '%s' "$ENV_TEXT"; } 2>/dev/null | sha256sum | cut -c1-16; }

cmd_up() {
  local force=0 want=() s u new=0 go=() bad="" v all want_list
  while [ $# -gt 0 ]; do case "$1" in --force-recreate) force=1;; -*) ;; *) want+=("$1");; esac; shift; done
  need_systemd; [ -f "$NAT/nginx.conf" ] && [ -d "$NAT/venv/bin" ] || die "nothing is built yet (run the installer again)"
  mkdir -p "$UNITS" "$NAT/started" "$MEDIA"; all="$(every)"
  for s in "$UNITS/$PREFIX"-{api,web}.service; do
    if [ -f "$s" ] && ! grep -qxF "# server: $DIR" "$s"; then die "the services named $PREFIX belong to the server in $(sed -n 's/^# server: //p' "$s"). A second one needs another name (--prefix)."; fi
  done
  for s in $(installed); do                                  # fewer jobs than before: the extra ones go
    if ! grep -qx "$s" <<<"$all"; then sc disable --now "$(unit "$s")" >/dev/null 2>&1 || true; rm -f "$UNITS/$(unit "$s")"; new=1; fi
  done
  want_list="$(pick "${want[@]+"${want[@]}"}")"
  nginx_conf; if cmp -s "$NAT/nginx.conf" "$NAT/nginx.conf.new"; then rm -f "$NAT/nginx.conf.new"; else mv -f "$NAT/nginx.conf.new" "$NAT/nginx.conf"; fi   # (.env may have changed)
  [ "$(readlink "$NAT/web/media")" = "$MEDIA" ] || ln -sfn "$MEDIA" "$NAT/web/media"
  for s in $want_list; do
    u="$UNITS/$(unit "$s")"; unit_text "$s" > "$u.new"
    if cmp -s "$u" "$u.new"; then rm -f "$u.new"; else mv -f "$u.new" "$u"; new=1; fi
  done
  [ "$new" = 0 ] || sc daemon-reload
  for s in $want_list; do
    sc is-enabled --quiet "$(unit "$s")" 2>/dev/null || sc enable --quiet "$(unit "$s")" || die "systemd doesn't take $(unit "$s")"
    if [ "$force" = 1 ] || [ "$(state "$s")" != running ] || [ "$(cat "$NAT/started/$s" 2>/dev/null)" != "$(stamp "$s")" ]; then go+=("$s"); fi
  done
  if [ "${#go[@]}" -gt 0 ]; then
    u=(); for s in "${go[@]}"; do u+=("$(unit "$s")"); done
    sc reset-failed "${u[@]}" 2>/dev/null || true
    sc restart "${u[@]}" || true
    sleep 3                                                  # one that can't run is down again by now
    for s in "${go[@]}"; do
      if [ "$(state "$s")" = running ]; then stamp "$s" > "$NAT/started/$s"; say " Service $PREFIX-$s Started"
      else bad="$bad $s"; say "error: $s doesn't stay up:"; journal "$s" -n 8 --no-pager -o cat 2>/dev/null || true; fi
    done
  fi
  [ -z "$bad" ] || return 1
  if [ "${#want[@]}" = 0 ]; then                             # nothing uses the packages of the version before any more
    for v in "$NAT"/venv-*; do [ "$v" = "$(readlink -f "$NAT/venv")" ] || [ ! -d "$v" ] || rm -rf "${v:?}"; done
    s="$(find "$NAT/tools" -name uv -type f | sort -V | tail -n 1)"
    [ -z "$s" ] || UV_CACHE_DIR="$NAT/uv-cache" "$s" cache prune --quiet 2>/dev/null || true
  fi
}
cmd_stop() {
  need_systemd
  local s x have u=(); have="$(installed)"
  for s in $have; do
    if [ $# = 0 ]; then u+=("$(unit "$s")"); continue; fi
    for x in "$@"; do if [ "$s" = "$x" ] || [ "${s%-[0-9]}" = "$x" ]; then u+=("$(unit "$s")"); fi; done
  done
  [ "${#u[@]}" = 0 ] || sc stop "${u[@]}"
}
cmd_down() {
  need_systemd
  local s; for s in $(installed); do sc disable --now "$(unit "$s")" >/dev/null 2>&1 || true; rm -f "$UNITS/$(unit "$s")"; say " Service $PREFIX-$s Removed"; done
  sc daemon-reload; rm -rf "${NAT:?}/started"
}
cmd_ps() {
  local s st only="" fmt="" ; while [ $# -gt 0 ]; do case "$1" in --status) only="$2"; shift;; --format) fmt="$2"; shift;; esac; shift; done
  sc show-environment >/dev/null 2>&1 || return 0
  for s in $(installed); do
    st="$(state "$s")"; [ -z "$only" ] || [ "$only" = "$st" ] || continue
    case "$s" in processor-gpu*) s="${s%-*}";; esac
    case "$fmt" in ""|*State*) echo "$s $st";; *) echo "$s";; esac
  done
}
journal() {  # journal SERVICE ARGS...: a user may not always read their own services' log (it depends on how the machine keeps it)
  local s="$1" j=() x; shift
  for x in $(installed | grep -E "^$s(-[0-9])?$" || true); do j+=("_SYSTEMD_USER_UNIT=$(unit "$x")"); done
  [ "${#j[@]}" -gt 0 ] || die "$s was never started here"
  if [ -n "$(journalctl -q -n 1 -o cat "${j[@]}" "_UID=$(id -u)" 2>/dev/null || true)" ]; then journalctl -q "$@" "${j[@]}" "_UID=$(id -u)"
  elif sudo -n true 2>/dev/null || { [ -t 0 ] && command -v sudo >/dev/null; }; then sudo journalctl -q "$@" "${j[@]}" "_UID=$(id -u)"
  else say "(this user can't read the system's log: sudo journalctl _SYSTEMD_USER_UNIT=$(unit "$s"))"; fi
}
cmd_logs() {
  local a=() n=200; while [ $# -gt 1 ]; do case "$1" in --tail) n="$2"; shift;; -f) a+=(-f);; esac; shift; done
  journal "${1:-worker}" -n "$n" -o short "${a[@]+"${a[@]}"}"
}

case "$CMD" in
  build) cmd_build "$@";; up) cmd_up "$@";; stop) cmd_stop "$@";; down) cmd_down;; ps) cmd_ps "$@";;
  logs) cmd_logs "$@";; exec) cmd_exec "$@";; card) cmd_card "$@";; run) cmd_run "$@";;
  *) sed -n '2,/^set -euo/p' "$SELF" | sed -e '$d' -e 's/^# \{0,1\}//'; exit 2;;
esac
}

main "$@"; exit $?
