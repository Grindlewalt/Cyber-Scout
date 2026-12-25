#!/usr/bin/env bash
# Cyber-Scout server installer for Linux and macOS (Windows: deploy/install.ps1). It looks at this machine first (an
# older Cyber-Scout, the disks, the graphics cards, Docker), asks what it can't know, shows one plan and asks once.
# Run it again any time to update or repair: it gets the newest code, rebuilds, restarts, and keeps data/ and .env.
#
#   curl -fsSL https://raw.githubusercontent.com/Grindlewalt/Cyber-Scout/main/deploy/install.sh | bash
#   curl -fsSL .../install.sh | bash -s -- --cpu --port 8080        (options go after "bash -s --")
#   bash deploy/push.sh user@server [options]                        (from a laptop with the code: needs only ssh)
#   bash deploy/install.sh [options]                                 (from a checkout / downloaded copy)
#   bash install.sh --uninstall [--purge]                            (remove)
#
# Options (most can also be set as the environment variable in brackets):
#   --dir DIR             install folder [CS_DIR]  (default: the Cyber-Scout found on this machine if you say yes to it,
#                         else Linux: /opt/cyber-scout, macOS: ~/CyberScout)
#   --media DIR           where match video goes, best on a big disk [CS_MEDIA]  (default: another disk with at least 5
#                         times the room, if there is one; else data/media in the install folder)
#   --port N              web port [CS_PORT]  (7560; if it's taken, the next free one is offered)
#   --bind ADDR           publish the port on this address only (LAN / Tailscale IP, 127.0.0.1) [CS_BIND] (0.0.0.0)
#   --repo URL            git repo [CS_REPO] (https://github.com/Grindlewalt/Cyber-Scout.git: no login needed; your own
#                         private GitHub repo is cloned over SSH when https fails and you have an SSH key)
#   --branch NAME         git branch [CS_BRANCH] (main)
#   --tarball PATH|URL    install from a source tarball (.tar.gz) instead of git, e.g. offline [CS_TARBALL]
#   --source DIR          copy the code from a local checkout instead of git [CS_SOURCE]
#   --model PATH|URL      robot detector to put at data/models/robot.onnx when it's missing [CS_MODEL_URL]  (default: one
#                         found on this machine; the code doesn't come with one)
#   --model-sha256 HEX    refuse the detector unless its SHA-256 matches [CS_MODEL_SHA256]
#   --restore FILE        put a backup made by `cyber-scout backup` into this server [CS_RESTORE]
#   --cpu | --gpu         force CPU-only / GPU mode (default: GPU when an NVIDIA GPU works in containers) [CS_CPU=1]
#   --gpu-ids IDS         GPU(s) for the worker, nvidia-smi numbering, e.g. 1 or 0,1 [CS_GPU_IDS] (0)
#   --track-gpus 0,1|none track a match on each of these cards at the same time [CS_TRACK_GPUS] (asked when two cards
#                         work; each match keeps about 8-10 CPU cores busy)
#   --prefix NAME         compose project / container / image prefix (a 2nd copy side by side) [CS_PREFIX]
#   --services LIST       start only these services now, e.g. api,web (skips the ~3.5 GB worker build) [CS_SERVICES]
#   --no-worker           same as --services api,web
#   --worker-image IMG    reuse an existing worker image (tagged <prefix>-worker:latest) instead of building it
#   --use-images          build nothing: start the existing <prefix>-worker/api/web images
#   --updater | --no-updater   install the host updater (Linux + systemd only) [CS_UPDATER=y|n]
#   --docker-group        add your user to the docker group without asking [CS_DOCKER_GROUP=1]. That lets it run docker
#                         without sudo, which is as good as root on this machine. Never done without this or your yes.
#   --install-docker      (Linux) allowed to install Docker Engine with Docker's get.docker.com script
#   --native              (Linux) without Docker: normal services of your user, everything in the install folder. Needs
#                         nginx and ffmpeg from your distribution (installed with sudo if missing) [CS_NATIVE=1]
#   --docker              a server made with --native goes back to Docker; accounts, results and settings stay
#   --yes, -y             no questions; use the defaults [CS_YES=1]. Stops where a default could be the wrong server.
#   --dry-run             print what would be done; change nothing [CS_DRY_RUN=1]
#   --uninstall           stop and remove the containers, network and images; keep app/, data/ and .env
#   --purge               with --uninstall: also delete app/, data/ (all accounts, notes, matches!) and .env, after
#                         confirming. backups/ and files that aren't Cyber-Scout's stay.
#   --keep-images         with --uninstall: leave the images
#   --replace-app         with --yes: replace an app/ folder that was copied there by hand (kept as app.bak-<time>)
#   --allow-root          allow running as root without sudo (files and containers would then run as root)
#   -h, --help            this help
set -euo pipefail

# Everything is inside main() so a half-downloaded `curl | bash` can't run a partial script.
main() {

DEFAULT_REPO="https://github.com/Grindlewalt/Cyber-Scout.git"
OS="$(uname -s)"
case "$OS" in
  Linux) DEFAULT_DIR="/opt/cyber-scout";;
  Darwin) DEFAULT_DIR="$HOME/CyberScout";;
  *) printf 'Unsupported OS: %s. On Windows use deploy/install.ps1 (PowerShell).\n' "$OS" >&2; exit 1;;
esac

CS_DIR="${CS_DIR:-}"; CS_PORT="${CS_PORT:-}"; CS_BIND="${CS_BIND:-}"; CS_MEDIA="${CS_MEDIA:-}"
CS_REPO="${CS_REPO:-}"; CS_BRANCH="${CS_BRANCH:-}"; CS_RESTORE="${CS_RESTORE:-}"
CS_TARBALL="${CS_TARBALL:-}"; CS_SOURCE="${CS_SOURCE:-}"; CS_MODEL_URL="${CS_MODEL_URL:-${CS_MODEL:-}}"
CS_PREFIX="${CS_PREFIX:-}"; CS_GPU_IDS="${CS_GPU_IDS:-}"; CS_TRACK_GPUS="${CS_TRACK_GPUS:-}"; CS_SERVICES="${CS_SERVICES:-}"
CS_YES="${CS_YES:-0}"; CS_UPDATER="${CS_UPDATER:-}"; CS_DOCKER_GROUP="${CS_DOCKER_GROUP:-0}"; DRY="${CS_DRY_RUN:-0}"
CS_SITE="${CS_SITE:-}"; CS_SITE="${CS_SITE%/}"      # set by get.sh: the downloads site this was started from
CS_PUSH="${CS_PUSH:-}"                              # set by push.sh: the folder it uploaded (Client builds next to the code)
MODE_CPU=""; [ "${CS_CPU:-0}" = "1" ] && MODE_CPU=cpu
WORKER_IMAGE="${CS_WORKER_IMAGE:-}"; USE_IMAGES=0; INSTALL_DOCKER=0
NATIVE="${CS_NATIVE:-0}"; [ "$NATIVE" = 1 ] || NATIVE=0; WANT_DOCKER=0
UNINSTALL=0; PURGE=0; KEEP_IMAGES=0; REPLACE_APP=0; ALLOW_ROOT=0; CS_MODEL_SHA256="${CS_MODEL_SHA256:-}"
need_arg() { if [ $# -lt 2 ] || [ -z "$2" ]; then printf 'option %s needs a value\n' "$1" >&2; exit 2; fi; }
while [ $# -gt 0 ]; do
  case "$1" in
    --dir) need_arg "$@"; CS_DIR="$2"; shift 2;;
    --media) need_arg "$@"; CS_MEDIA="$2"; shift 2;;
    --port) need_arg "$@"; CS_PORT="$2"; shift 2;;
    --bind) need_arg "$@"; CS_BIND="$2"; shift 2;;
    --repo) need_arg "$@"; CS_REPO="$2"; shift 2;;
    --branch) need_arg "$@"; CS_BRANCH="$2"; shift 2;;
    --tarball) need_arg "$@"; CS_TARBALL="$2"; shift 2;;
    --source) need_arg "$@"; CS_SOURCE="$2"; shift 2;;
    --model) need_arg "$@"; CS_MODEL_URL="$2"; shift 2;;
    --restore) need_arg "$@"; CS_RESTORE="$2"; shift 2;;
    --cpu) MODE_CPU=cpu; shift;;
    --gpu) MODE_CPU=gpu; shift;;
    --gpu-ids) need_arg "$@"; CS_GPU_IDS="$2"; shift 2;;
    --track-gpus) need_arg "$@"; CS_TRACK_GPUS="$2"; shift 2;;
    --prefix) need_arg "$@"; CS_PREFIX="$2"; shift 2;;
    --services) need_arg "$@"; CS_SERVICES="$2"; shift 2;;
    --no-worker) CS_SERVICES="api,web"; shift;;
    --worker-image) need_arg "$@"; WORKER_IMAGE="$2"; shift 2;;
    --use-images) USE_IMAGES=1; shift;;
    --updater) CS_UPDATER=y; shift;;
    --no-updater) CS_UPDATER=n; shift;;
    --docker-group) CS_DOCKER_GROUP=1; shift;;
    --install-docker) INSTALL_DOCKER=1; shift;;
    --native|--no-docker) NATIVE=1; shift;;
    --docker) WANT_DOCKER=1; NATIVE=0; shift;;
    --yes|-y) CS_YES=1; shift;;
    --dry-run) DRY=1; shift;;
    --uninstall) UNINSTALL=1; shift;;
    --purge) PURGE=1; shift;;
    --keep-images) KEEP_IMAGES=1; shift;;
    --model-sha256) need_arg "$@"; CS_MODEL_SHA256="$2"; shift 2;;
    --replace-app) REPLACE_APP=1; shift;;
    --allow-root) ALLOW_ROOT=1; shift;;
    -h|--help) usage; exit 0;;
    *) printf 'unknown option: %s (see --help)\n' "$1" >&2; exit 2;;
  esac
done
[ "$NATIVE" = 1 ] && [ "$OS" != Linux ] && { printf -- '--native is for Linux. A Mac without Docker: deploy/macos/README.md\n' >&2; exit 2; }
[ "$NATIVE" = 1 ] && [ "$WANT_DOCKER$INSTALL_DOCKER$USE_IMAGES$CS_DOCKER_GROUP" != 0000 ] && { printf -- '--native goes without the Docker options\n' >&2; exit 2; }
[ "$PURGE" = 1 ] && [ "$UNINSTALL" = 0 ] && { printf -- '--purge only goes with --uninstall\n' >&2; exit 2; }
case "$CS_TRACK_GPUS" in ""|none|0|1|0,1|1,0) ;; *) printf -- '--track-gpus: 0,1 or none (%s)\n' "$CS_TRACK_GPUS" >&2; exit 2;; esac

# ---------------------------------------------------------------- helpers
if [ -t 1 ]; then B=$'\033[1m'; Y=$'\033[33m'; R=$'\033[31m'; G=$'\033[32m'; C=$'\033[36m'; D=$'\033[2m'; N=$'\033[0m'
else B=""; Y=""; R=""; G=""; C=""; D=""; N=""; fi
# (|| :  a write that a signal interrupts, seen with macOS' bash 3.2 on a busy machine, mustn't end the install)
bold() { printf '%s%s%s\n' "$B" "$*" "$N" || :; }
info() { printf '  %s\n' "$*" || :; }
warn() { printf '%s! %s%s\n' "$Y" "$*" "$N" || :; }
die()  { printf '%sx %s%s\n' "$R" "$*" "$N" >&2; exit 1; }
# a missing prerequisite: stop (or, in --dry-run, note it and carry on so the rest can be shown)
need() { if [ "$DRY" = 1 ]; then warn "[dry-run] would stop here: $*"; else die "$*"; fi; }
have() { command -v "$1" >/dev/null 2>&1; }
tty_ok() { { true </dev/tty; } 2>/dev/null; }
asks() { [ "$CS_YES" != 1 ] && tty_ok; }     # somebody is there to answer
ask() {  # ask "question" default -> answer on stdout (reads the terminal even when piped from curl)
  local q="$1" d="$2" a=""
  if ! asks; then echo "$d"; return; fi
  printf '%s [%s]: ' "$q" "$d" >/dev/tty
  read -r a </dev/tty || true
  echo "${a:-$d}"
}
yes_no() { case "$(ask "$1 (y/n)" "$2")" in y|Y|yes|YES|Yes) return 0;; *) return 1;; esac; }
quote() { local out="" a; for a in "$@"; do out="$out $(printf '%q' "$a")"; done; printf '%s' "${out# }"; }
run() {  # run a command that changes something (printed instead under --dry-run)
  if [ "$DRY" = 1 ]; then printf '  %s[dry-run] %s%s\n' "$D" "$(quote "$@")" "$N"; else "$@"; fi
}
TTY=0; [ -t 1 ] && TTY=1
COLS="$( (tput cols 2>/dev/null || true) | tr -cd '0-9')"; COLS="${COLS:-100}"
mmss() { printf '%d:%02d' "$(($1 / 60))" "$(($1 % 60))"; }
step() {  # step LABEL CMD...: CMD's output goes to $LOG; meanwhile a status line (time, latest build step); its rc
  local label="$1" t0=$SECONDS rc w
  shift
  if [ "$DRY" = 1 ]; then "$@"; return; fi
  printf '\n=== %s  %s\n' "$(date '+%H:%M:%S')" "$label" >>"$LOG"
  w=$((COLS - ${#label} - 16)); [ "$w" -ge 10 ] || w=10
  set +e
  "$@" 2>&1 | {
    last=""; shown=-1
    while IFS= read -r line; do
      printf '%s\n' "$line" >>"$LOG"
      case "$line" in "Step "[0-9]*|"#"[0-9]*" ["*|*" Building"*|*" Pulling"*|*" Starting"*|*" Started"*) last="${line//$'\r'/}";; esac
      if [ "$TTY" = 1 ] && [ "$SECONDS" != "$shown" ]; then
        shown=$SECONDS; printf '\r\033[K  %s %s  %s%s%s' "$label" "$(mmss $((SECONDS - t0)))" "$D" "${last:0:$w}" "$N"
      fi
    done
  }
  rc=${PIPESTATUS[0]}
  set -e
  [ "$TTY" = 1 ] && printf '\r\033[K'
  if [ "$rc" = 0 ]; then printf '  %s %sdone%s %s(%s)%s\n' "$label" "$G" "$N" "$D" "$(mmss $((SECONDS - t0)))" "$N"
  else printf '%s! %s failed%s (after %s; full output: %s)\n' "$Y" "$label" "$N" "$(mmss $((SECONDS - t0)))" "$LOG"; fi
  return "$rc"
}
log_step() { awk '/^=== /{b=""} {b=b $0 "\n"} END{printf "%s", b}' "$LOG" 2>/dev/null || true; }   # the last step's output
log_tail() {  # log_tail N: the last N non-empty lines of the last step's output, indented
  log_step | grep -v -e '^[[:space:]]*$' -e '^ ---> ' -e '^=== ' | tail -n "$1" | cut -c1-$((COLS - 6)) | sed "s/^/    $D|$N /" || true
}
ver_ge() {  # ver_ge A B: version A >= B (no sort -V; works with macOS' bash 3.2)
  local IFS=. i a b; local -a x y
  read -r -a x <<<"${1%%[!0-9.]*}"; read -r -a y <<<"${2%%[!0-9.]*}"
  for i in 0 1 2 3; do
    a="${x[$i]:-0}"; b="${y[$i]:-0}"
    [ "$((10#$a))" -gt "$((10#$b))" ] && return 0
    [ "$((10#$a))" -lt "$((10#$b))" ] && return 1
  done
  return 0
}
free_gb() { { df -Pk "$1" 2>/dev/null || true; } | awk 'NR==2 {printf "%d", $4/1048576}'; }
sum256() { (sha256sum "$1" 2>/dev/null || shasum -a 256 "$1") | cut -d' ' -f1; }
stamp() { date +%Y%m%d-%H%M%S; }
expand() { case "$1" in "~") echo "$HOME";; "~"/*) echo "$HOME/${1#\~/}";; /*) echo "$1";; *) echo "$(pwd)/$1";; esac; }   # -> an absolute path
near() { local p="$1"; while [ ! -d "$p" ] && [ "$p" != / ]; do p="$(dirname "$p")"; done; echo "$p"; }                    # the folder itself, or its closest parent that exists
mount_of() { { df -Pk "$(near "$1")" 2>/dev/null || true; } | awk 'NR==2 {m=$6; for (i=7; i<=NF; i++) m=m " " $i; print m}'; }
is_dir() { [ -d "$1" ] || { [ -n "$SUDO" ] && sudo -n test -d "$1" 2>/dev/null; }; }

# .env and install.conf are read as text, never run.
ENV_TEXT=""; ENV_TAKE=0
load_env() {  # .env -> ENV_TEXT (through sudo when it belongs to somebody else: an install made by another user)
  ENV_TEXT=""; [ -f "$CS_DIR/.env" ] || return 0
  if [ -r "$CS_DIR/.env" ]; then ENV_TEXT="$(cat "$CS_DIR/.env")"; return 0; fi
  info "$CS_DIR/.env belongs to another user: reading it with sudo"
  if [ -n "$SUDO" ] && { sudo -n true 2>/dev/null || { asks && sudo -v </dev/tty; }; } && ENV_TEXT="$(sudo cat "$CS_DIR/.env")"; then ENV_TAKE=1
  else need "can't read $CS_DIR/.env. Run this as the user who owns $CS_DIR, or as one who may use sudo."; fi
}
val_in() {  # val_in KEY TEXT: the last KEY=value line as Docker Compose reads it: quotes and a comment behind it off
  local v; v="$(printf '%s\n' "$2" | sed -n "s/^\(export \)\{0,1\}$1=//p" | tail -n 1)"
  case "$v" in
    \"*\"*) v="${v#\"}"; v="${v%%\"*}";;
    \'*\'*) v="${v#\'}"; v="${v%%\'*}";;
    *) v="$(printf '%s' "$v" | sed -e 's/[[:space:]]#.*//' -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//')";;
  esac
  printf '%s' "$v"
}
put() {  # put FILE < TEXT: written next to FILE, then moved into its place: a full disk or a power cut can't leave half a file
  local f="$1"; [ ! -L "$f" ] || f="$(readlink -f "$f")"
  PART="$f.new"
  if { [ ! -e "$f" ] || cp -p "$f" "$f.new"; } && cat > "$f.new" && [ -s "$f.new" ] && mv -f "$f.new" "$f"; then PART=""; return 0; fi
  rm -f "$f.new"; die "couldn't write $f (is the disk full?). It is as it was."
}
real() { if [ -n "$1" ]; then (cd "$1" 2>/dev/null && pwd -P) || true; fi; }              # the folder without symlinks; nothing when it isn't there
stack_dir() {  # the folder the containers named CS_PREFIX were started from ("": there are none)
  [ "$DOCKER_OK" = 1 ] || return 0
  dk ps -a --filter "label=com.docker.compose.project=$CS_PREFIX" --format '{{.Label "com.docker.compose.project.working_dir"}}' 2>/dev/null | sort -u | head -1 || true
}
updater_unit() { local f; for f in "${CS_UNIT_DIR:-/etc/systemd/system}/$CS_PREFIX-updater.service" "$HOME/.config/systemd/user/$CS_PREFIX-updater.service"; do if [ -f "$f" ]; then echo "$f"; return 0; fi; done; }
unit_dir() { if [ -n "$1" ]; then sed -n 's/^WorkingDirectory=//p' "$1" | head -n 1; fi; }        # the folder that update helper is for
env_get() { val_in "$1" "$ENV_TEXT"; }
CONF_TEXT=""
conf_get() { val_in "$1" "$CONF_TEXT"; }

GT=""; SUDO_PID=""; SRC_TMP=""; PART=""; HALTED=0; OWNER=""
cleanup() {  # however this ends (Ctrl+C and a lost connection too)
  trap '' INT HUP TERM
  if [ "$HALTED" = 1 ]; then info "starting the server again"; dc up -d --no-build >>"$LOG" 2>&1 || warn "the server is stopped and didn't start: $CMD restart"; fi
  give_back
  if [ -n "$GT" ]; then rm -f "$GT"; fi
  if [ -n "$PART" ]; then rm -f "$PART"; fi
  if [ -n "$SRC_TMP" ]; then rm -rf "${SRC_TMP:?}"; fi
  if [ -n "$SUDO_PID" ]; then kill "$SUDO_PID" 2>/dev/null || true; fi
}
give_back() {  # a server that belongs to somebody else on this machine still does afterwards (its update helper runs as them)
  [ -n "$OWNER" ] && [ "$DRY" = 0 ] || return 0
  $SUDO find "$CS_DIR" -path "$CS_DIR/data" -prune -o -user "$HOST_UID" -exec chown -h "$OWNER" {} + 2>/dev/null || warn "some files in $CS_DIR belong to $HOST_USER now. Give them back: sudo chown -R $OWNER $CS_DIR/app $CS_DIR/.env"
}
trap cleanup EXIT; trap 'exit 130' INT; trap 'exit 129' HUP; trap 'exit 143' TERM
SUDO=""; [ "$(id -u)" -ne 0 ] && have sudo && SUDO="sudo"
keep_sudo() {  # the password is typed once: renew it until this script ends (a build takes longer than sudo remembers)
  if [ -z "$SUDO" ] || [ -n "$SUDO_PID" ] || [ "$DRY" = 1 ]; then return 0; fi
  if ! sudo -n true 2>/dev/null; then
    asks || return 0                                     # nobody to type it: the step that needs root says so
    info "sudo asks for your password once, now:"
    sudo -v </dev/tty || die "Without root nothing was changed. This needs it for: $ROOT_FOR"
  fi
  ( while kill -0 $$ 2>/dev/null && sudo -n -v 2>/dev/null; do sleep 50; done ) >/dev/null 2>&1 </dev/null &
  SUDO_PID=$!
}
cmd_link() {  # where the `cyber-scout` command goes (a second copy, --prefix cs-test: cyber-scout-cs-test)
  case "$CS_PREFIX" in cyber-scout*) ;; *) printf '%s/cyber-scout-%s' "${CS_BIN_DIR:-/usr/local/bin}" "$CS_PREFIX"; return;; esac
  printf '%s/%s' "${CS_BIN_DIR:-/usr/local/bin}" "$CS_PREFIX"
}
W=$((COLS - 23)); [ "$W" -ge 40 ] || W=40
row() { printf '    %s%-13s%s %s\n' "$D" "$1" "$N" "$2" || :; }   # row LABEL TEXT (commands stay on one line: copyable)
prose() {  # prose LABEL TEXT: like row, but long text wraps under itself
  local l first=1
  while IFS= read -r l; do
    if [ "$first" = 1 ]; then row "$1" "$l"; first=0; else row "" "$l"; fi
  done < <(printf '%s\n' "$2" | fold -s -w "$W")
}

HOST_UID="${SUDO_UID:-$(id -u)}"; HOST_GID="${SUDO_GID:-$(id -g)}"
HOST_USER="${SUDO_USER:-$(id -un)}"
if [ "$HOST_UID" = 0 ] && [ "$UNINSTALL" = 0 ] && [ "$ALLOW_ROOT" = 0 ]; then
  printf '! You are root (not via sudo): data/ would belong to root and the containers would run as root.\n'
  printf '  Better: run this as a normal user in the docker group (sudo is used only where needed).\n'
  if [ "$CS_YES" = 1 ] || ! { true </dev/tty; } 2>/dev/null; then
    [ "$DRY" = 1 ] || { printf 'x add --allow-root to install as root anyway\n' >&2; exit 1; }
  else
    printf 'Continue as root? (y/n) [n]: ' >/dev/tty; read -r a </dev/tty || a=""
    case "$a" in y|Y|yes) ;; *) exit 1;; esac
  fi
fi
as_user() {  # run as the invoking user (matters only when this script itself runs under sudo)
  if [ "$(id -u)" -eq 0 ] && [ -n "${SUDO_USER:-}" ] && [ "$SUDO_USER" != root ]; then sudo -u "$SUDO_USER" -H "$@"; else "$@"; fi
}
ARCH="$(uname -m)"; case "$ARCH" in x86_64|amd64) ARCH=amd64;; arm64|aarch64) ARCH=arm64;; esac
IS_WSL=0; [ "$OS" = Linux ] && grep -qi microsoft /proc/version 2>/dev/null && IS_WSL=1

# started from an installed copy (<folder>/app/deploy/install.sh): that install is the one meant
SELF=""; case "${BASH_SOURCE[0]:-}" in *install.sh) [ -f "${BASH_SOURCE[0]}" ] && SELF="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)";; esac
if [ -z "$CS_DIR" ] && [ "${SELF%/app/deploy}" != "$SELF" ] && [ -f "${SELF%/app/deploy}/.env" ]; then CS_DIR="${SELF%/app/deploy}"; fi
DIR_GIVEN=1; [ -n "$CS_DIR" ] || { DIR_GIVEN=0; CS_DIR="$DEFAULT_DIR"; }
CS_DIR="$(expand "$CS_DIR")"

is_native() { [ "$(val_in MODE "$(cat "$1/install.conf" 2>/dev/null || true)")" = native ]; }      # a server that runs without Docker
is_ours() { is_native "$1" || grep -qs 'cyber-scout' "$1/docker-compose.yml"; }
WAS_NATIVE=0; ! is_native "$CS_DIR" || WAS_NATIVE=1
[ "$WAS_NATIVE" = 0 ] || [ "$WANT_DOCKER" = 1 ] || NATIVE=1

bold "Cyber-Scout installer$([ "$DRY" = 1 ] && echo " (dry run: nothing is changed)")"
info "$( [ "$OS" = Darwin ] && echo "macOS $(sw_vers -productVersion 2>/dev/null || true)" || echo "Linux$([ "$IS_WSL" = 1 ] && echo " (WSL)")" ), $ARCH, user $HOST_USER ($HOST_UID:$HOST_GID)"

# ---------------------------------------------------------------- Docker + compose
DOCKER_OK=0; DOCKER=(docker); DOCKER_SUDO=0; CV=""
dk() { "${DOCKER[@]}" "$@"; }
docker_check() {
  have docker || return 1
  if docker info >/dev/null 2>&1; then DOCKER=(docker); DOCKER_SUDO=0; DOCKER_OK=1; return 0; fi
  if [ "$OS" = Linux ] && [ -n "$SUDO" ] && $SUDO -n docker info >/dev/null 2>&1; then
    DOCKER=(sudo docker); DOCKER_SUDO=1; DOCKER_OK=1; return 0
  fi
  if [ "$OS" = Linux ] && [ -n "$SUDO" ] && tty_ok && [ "$CS_YES" != 1 ]; then
    info "$HOST_USER can't use Docker directly (not in the 'docker' group), so this uses sudo for it."
    # shellcheck disable=SC2024  # stdin from the terminal is for sudo's password prompt
    if sudo docker info >/dev/null 2>&1 </dev/tty; then DOCKER=(sudo docker); DOCKER_SUDO=1; DOCKER_OK=1; return 0; fi
  fi
  return 2
}
can_native() { [ "$OS" = Linux ] && [ "$ARCH" = amd64 ] && have systemctl && [ -d "${CS_SYSTEMD_DIR:-/run/systemd/system}" ] && [ "$HOST_UID" != 0 ] && [ "$(id -u)" != 0 ]; }
drc=0
if [ "$NATIVE" = 0 ]; then set +e; docker_check; drc=$?; set -e; fi
if [ "$drc" = 1 ] && [ "$UNINSTALL" = 0 ] && [ "$INSTALL_DOCKER" = 0 ] && can_native && asks; then
  info "Docker isn't installed. Cyber-Scout also runs without it, as normal services of $HOST_USER."
  if yes_no "Install it without Docker?" y; then NATIVE=1; drc=0; fi
fi
if [ "$drc" = 1 ]; then
  if [ "$OS" = Darwin ]; then
    warn "Docker isn't installed. On a Mac, Cyber-Scout runs in Docker Desktop:"
    info "1. Install Docker Desktop: https://docs.docker.com/desktop/setup/install/mac-install/  (or: brew install --cask docker)"
    info "2. Start it once (Applications -> Docker) and accept the terms."
    info "3. Settings -> Resources: give it at least 8 GB memory and 40 GB disk."
    [ "$ARCH" = arm64 ] && info "4. Settings -> General: turn on 'Use Rosetta for x86_64/amd64 emulation on Apple Silicon'."
    info "Then run this installer again. (OrbStack or Colima work too if 'docker compose' does.)"
    need "Docker Desktop is required"
  elif [ "$UNINSTALL" = 1 ]; then
    need "Docker isn't installed, so there are no containers to remove"
  else
    warn "Docker isn't installed."
    info "Cyber-Scout needs Docker Engine + the Compose plugin: https://docs.docker.com/engine/install/"
    if [ "$INSTALL_DOCKER" = 1 ] || { [ "$CS_YES" != 1 ] && tty_ok && \
         yes_no "Install Docker Engine now with Docker's official script (https://get.docker.com)? It runs as root via sudo" n; }; then
      [ "$(id -u)" -eq 0 ] || [ -n "$SUDO" ] || die "installing Docker needs root (sudo isn't available)"
      info "Installing Docker with sudo: installing system packages and the docker service needs root."
      tmp="$(mktemp)"; run curl -fsSL https://get.docker.com -o "$tmp"
      run $SUDO sh "$tmp"; rm -f "$tmp"
      run $SUDO systemctl enable --now docker || true
      if [ "$DRY" = 0 ]; then set +e; docker_check; drc=$?; set -e; fi
    else
      info "Install it (e.g. curl -fsSL https://get.docker.com | sudo sh), or re-run with --install-docker."
      ! can_native || info "Or go without it: re-run with --native."
      need "Docker is required"
    fi
  fi
fi
if [ "$NATIVE" = 1 ]; then :
elif [ "$DOCKER_OK" != 1 ] && have docker; then
  if [ "$OS" = Darwin ]; then
    warn "Docker Desktop isn't running."
    if [ "$DRY" = 0 ] && have open && yes_no "Start Docker Desktop now?" y; then
      open -a Docker || true
      info "waiting for Docker Desktop to start (up to 2 minutes)"
      for _ in $(seq 1 60); do docker info >/dev/null 2>&1 && { DOCKER_OK=1; break; }; sleep 2; done
    fi
    [ "$DOCKER_OK" = 1 ] || need "start Docker Desktop (Applications -> Docker), wait until it says 'running', and re-run"
  else
    need "Docker is installed but not reachable. Is the daemon running (sudo systemctl start docker)? This user may need sudo for it: run this in a terminal, so sudo can ask for the password."
  fi
fi
if [ "$DOCKER_OK" = 1 ]; then
  dk compose version >/dev/null 2>&1 || need "Docker Compose v2 (the 'docker compose' plugin) is missing: https://docs.docker.com/compose/install/linux/ (Debian/Ubuntu: sudo apt install docker-compose-plugin)"
  CV="$(dk compose version --short 2>/dev/null | sed 's/^v//' || true)"
  info "Docker $(dk version --format '{{.Server.Version}}' 2>/dev/null || echo '?'), Compose ${CV:-?}$([ "$DOCKER_SUDO" = 1 ] && echo ' (via sudo)')"
  [ "$(dk info --format '{{.OSType}}' 2>/dev/null || echo linux)" = linux ] || need "Docker is in Windows-containers mode; switch it to Linux containers"
fi

dc() {  # docker compose in the stack folder (GIT_SHA labels the build with the code version), or what does its work without Docker
  local e=(env); [ -n "${GIT_SHA:-}" ] && e+=("GIT_SHA=$GIT_SHA")
  if [ "$NATIVE" = 1 ]; then run "${e[@]}" bash "$CS_DIR/app/deploy/native/cs-native.sh" --dir "$CS_DIR" "$@"; return; fi
  (
    cd "$CS_DIR" 2>/dev/null || [ "$DRY" = 1 ] || die "no folder $CS_DIR"
    if [ "$DOCKER_SUDO" = 1 ]; then run sudo "${e[@]}" docker compose "$@"; else run "${e[@]}" docker compose "$@"; fi
  )
}

# ================================================================ uninstall
if [ "$UNINSTALL" = 1 ]; then
  load_env
  [ -n "$CS_PREFIX" ] || CS_PREFIX="$(env_get CS_PREFIX)"; CS_PREFIX="${CS_PREFIX:-cyber-scout}"
  is_ours "$CS_DIR" || need "$CS_DIR isn't a Cyber-Scout server (its docker-compose.yml is missing or belongs to something else). Nothing was touched. Say which one with --dir DIR."
  # the containers and the helper of another folder's server with the same name aren't this one's to remove
  HERE="$(real "$CS_DIR")"; OTHER="$(stack_dir)"; [ -n "$(real "$OTHER")" ] && [ "$(real "$OTHER")" != "$HERE" ] || OTHER=""
  UNIT="$(updater_unit)"
  bold "Removing Cyber-Scout ($CS_PREFIX) from $CS_DIR"
  # host updater (systemd units) first, so it can't restart anything
  UPD="$CS_DIR/app/deploy/updater/install-updater.sh"
  if [ -n "$UNIT" ] && [ "$(unit_dir "$UNIT")" != "$HERE" ] && [ -d "$(unit_dir "$UNIT")" ]; then info "the update helper belongs to the server in $(unit_dir "$UNIT"): left alone"
  elif [ -n "$UNIT" ] && [ "${UNIT#"$HOME"/}" = "$UNIT" ]; then
    info "removing the updater's systemd units (system units: needs sudo)"
    run $SUDO bash "$UPD" --stack "$CS_DIR" --uninstall --yes || warn "couldn't remove the updater; later: sudo $UPD --uninstall"
  elif [ -n "$UNIT" ]; then
    run bash "$UPD" --stack "$CS_DIR" --user --uninstall --yes || warn "couldn't remove the updater; later: $UPD --user --uninstall"
  fi
  if [ "$NATIVE" = 1 ]; then
    [ "$WAS_NATIVE" = 1 ] || need "$CS_DIR runs in Docker: leave out --native"
    dc down || die "couldn't stop its services"
  elif [ -n "$OTHER" ]; then info "the containers and images named $CS_PREFIX belong to the server in $OTHER: left alone"
  elif [ "$DOCKER_OK" = 1 ] && [ -f "$CS_DIR/docker-compose.yml" ]; then
    if [ "$KEEP_IMAGES" = 1 ]; then dc down --remove-orphans; else dc down --remove-orphans --rmi all || dc down --remove-orphans; fi
    if [ "$KEEP_IMAGES" = 0 ]; then  # also the updater's rollback tags; other tags (e.g. a backup someone made) stay
      for img in $(dk image ls --format '{{.Repository}}:{{.Tag}}' 2>/dev/null | grep -E "^${CS_PREFIX}-(worker|api|web):(latest|cs-rollback)\$" || true); do
        run "${DOCKER[@]}" rmi "$img" >/dev/null 2>&1 || true
      done
    fi
  fi
  LINK="$(cmd_link)"                                  # the `cyber-scout` command, when it is this install's
  if [ -L "$LINK" ] && [ "$(readlink "$LINK")" = "$CS_DIR/app/deploy/cyber-scout" ]; then
    if [ -w "${LINK%/*}" ]; then run rm -f "$LINK"; else run $SUDO rm -f "$LINK" || warn "couldn't remove $LINK"; fi
  fi
  if [ "$PURGE" = 1 ]; then
    md="$(env_get MEDIA_DIR)"
    OURS=()                                             # (only names that Cyber-Scout itself makes)
    for p in "$CS_DIR"/{app,app.prev,app.bak-*,.app.new,.src.*,data,native,updater,.env,.env.{new,tmp,from-backup},.env.bak*,install.{conf,conf.new,log,log.1},docker-compose{,.cpu}.yml{,.new,.bak-*},.restore.*,before-restore-*}; do
      if [ -e "$p" ] || [ -L "$p" ]; then OURS+=("${p##*/}"); fi
    done
    warn "--purge deletes the server in $CS_DIR: accounts, settings, scouting notes, processed matches and kept videos."
    info "(${OURS[*]:-nothing left})"
    [ -z "$(ls -A "$CS_DIR/backups" 2>/dev/null)" ] || info "The backups stay: $CS_DIR/backups"
    if [ "$CS_YES" = 1 ]; then info "(--yes given: not asking)"
    else
      tty_ok || die "--purge needs a terminal to confirm (or add --yes)"
      [ "$(ask "Type DELETE to confirm" "")" = DELETE ] || die "not confirmed; nothing deleted (containers are already removed)"
    fi
    if [ "$DRY" = 1 ]; then run rm -rf "${OURS[@]/#/$CS_DIR/}"
    elif [ "${#OURS[@]}" -gt 0 ] && ! ( cd "$CS_DIR" && rm -rf -- "${OURS[@]}" ) 2>/dev/null; then
      # files written inside containers can belong to another uid: delete those through Docker (no sudo needed)
      if [ "$DOCKER_OK" = 1 ] && dk image inspect python:3.12-slim >/dev/null 2>&1; then
        dk run --rm -v "$CS_DIR:/stack" python:3.12-slim sh -c 'cd /stack && rm -rf -- "$@" 2>/dev/null; true' sh "${OURS[@]}"
      fi
      ( cd "$CS_DIR" && rm -rf -- "${OURS[@]}" ) 2>/dev/null || { info "some files need root to delete (sudo)"; ( cd "$CS_DIR" && $SUDO rm -rf -- "${OURS[@]}" ); }
    fi
    if [ "$DRY" = 0 ] && ! rmdir "$CS_DIR" 2>/dev/null && [ -d "$CS_DIR" ]; then info "Still in $CS_DIR: $(ls -A "$CS_DIR" 2>/dev/null | tr '\n' ' ')"; fi
    case "$md" in ""|./*|"$CS_DIR"/*) ;; *) info "MEDIA_DIR was $md (outside the folder): left alone, delete it yourself if you want.";; esac
    bold "Removed."
  else
    bold "$([ -n "$OTHER" ] && echo "Nothing was removed." || { [ "$NATIVE" = 1 ] && echo "Removed the services."; } || echo "Removed the containers$([ "$KEEP_IMAGES" = 0 ] && echo " and images").") Kept $CS_DIR (app/, data/, .env)."
    info "Reinstall: run this installer again.   Delete everything: --uninstall --purge"
  fi
  return 0
fi

# ================================================================ install / update: look around and ask (changes nothing)
# ---------------------------------------------------------------- an older Cyber-Scout on this machine?
used_on() { local f; f="$(ls -t "$1"/data/app.db "$1"/data/app.db-wal "$1"/data/worker-status.json 2>/dev/null | head -n 1 || true)"; if [ -n "$f" ]; then date -r "$f" +%Y-%m-%d 2>/dev/null || true; fi; }
n_matches() { { find "$1/data/events" -path '*/matches/*.json' 2>/dev/null || true; } | wc -l | tr -d ' '; }
env_of() { val_in "$2" "$(cat "$1/.env" 2>/dev/null || true)"; }
watch_find() {  # watch_find ARGS...: find, given up after 10 seconds (a slow or sleeping disk must not hang this)
  local out pid i=0
  out="$(mktemp)"
  find "$@" >"$out" 2>/dev/null </dev/null &
  pid=$!
  while kill -0 "$pid" 2>/dev/null && [ "$i" -lt 50 ]; do sleep 0.2; i=$((i + 1)); done
  kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true
  cat "$out"; rm -f "$out"
}
disks() {  # "free GB<TAB>mount" of every real disk of this machine, the one with the most room first
  local t=(); have timeout && t=(timeout 10)
  { "${t[@]+"${t[@]}"}" df -PkT 2>/dev/null || true; } | awk '
    NR > 1 && $2 ~ /^(ext[234]|xfs|btrfs|zfs|f2fs|jfs|reiserfs|bcachefs|ntfs3?|fuseblk|fuse\.mergerfs|nfs4?|cifs|smb3)$/ && !seen[$1]++ {
      m = $7; for (i = 8; i <= NF; i++) m = m " " $i
      if (m ~ /^\/(boot|efi|snap|run|media|proc|sys|dev|var\/lib\/docker|var\/snap)(\/|$)/) next   # (removable disks are never a default)
      printf "%d\t%s\n", $5 / 1048576, m }' | sort -rn
}
read_only() { awk -v m="$1" '$2 == m && $4 ~ /(^|,)ro(,|$)/ {f = 1} END {exit !f}' /proc/mounts 2>/dev/null; }
big_disk() {  # a disk with at least 5 times the room of the install folder's, "GB<TAB>mount"
  local free here g m
  free="$(free_gb "$(near "$CS_DIR")")"; here="$(mount_of "$CS_DIR")"; [ "${free:-0}" -gt 0 ] || free=1
  while IFS=$'\t' read -r g m; do
    if [ "$m" != "$here" ] && [ "$g" -ge $((free * 5)) ] && ! read_only "$m"; then printf '%s\t%s\n' "$g" "$m"; return 0; fi
  done < <(disks)
  return 1
}
n_videos() { { find "$1" -maxdepth 3 -name '20[0-9][0-9][a-z]*_*.mp4' 2>/dev/null || true; } | wc -l | tr -d ' '; }
like_media() {  # looks like our video folder: <competition>/<match>.mp4, or live/ recordings
  [ -d "$1" ] && { [ -d "$1/live" ] || [ -n "$(find "$1" -maxdepth 2 -name '20[0-9][0-9][a-z]*_*.mp4' -print 2>/dev/null | head -n 1)" ]; }
}
find_media() {  # find_media OLDPATH: the video folder of an old install whose disk is mounted somewhere else now
  local g m t f
  while IFS=$'\t' read -r g m; do                              # the end of the old path on another disk (/mnt/old/x/media -> /srv/new/x/media)
    t="${1#/}"
    while [ -n "$t" ]; do
      if [ "$m/$t" != "$1" ] && like_media "$m/$t"; then echo "$m/$t"; return 0; fi
      case "$t" in */*) t="${t#*/}";; *) t="";; esac
    done
  done < <(disks)
  while IFS=$'\t' read -r g m; do                              # else by what is in it
    f="$(watch_find "$m" -mindepth 1 -maxdepth 6 -type f -name '20[0-9][0-9][a-z]*_*.mp4' | head -n 1 || true)"
    if [ -n "$f" ] && like_media "$(dirname "$(dirname "$f")")"; then dirname "$(dirname "$f")"; return 0; fi
  done < <(disks)
  return 1
}
FOUND=()
find_installs() {  # FOUND = the folders with a Cyber-Scout compose file next to a used data/ (CS_FIND_ROOTS: where to look)
  local r f d p roots=()
  for r in ${CS_FIND_ROOTS:-$([ "$OS" = Darwin ] && echo "/opt $HOME" || echo "/opt /srv /mnt /data /home /var/lib /media")}; do
    [ -d "$r" ] && roots+=("$r")
  done
  [ "${#roots[@]}" -gt 0 ] || return 0
  while IFS= read -r f; do
    d="$(cd "$(dirname "$f")" 2>/dev/null && pwd -P)" || continue
    is_ours "$d" && [ -e "$d/data/app.db" ] || continue
    if [ -n "$CS_PREFIX" ]; then p="$(env_of "$d" CS_PREFIX)"; [ "${p:-cyber-scout}" = "$CS_PREFIX" ] || continue; fi
    for p in "${FOUND[@]:-}"; do [ "$p" = "$d" ] && continue 2; done
    FOUND+=("$d")
  done < <(watch_find "${roots[@]}" -mindepth 1 -maxdepth 5 \
    \( -name node_modules -o -name .git -o -name lost+found \
       -o -name Library -o -name Documents -o -name Desktop -o -name Downloads -o -name Pictures -o -name Movies -o -name Music \) \
    -prune -o -type f \( -name docker-compose.yml -o -name install.conf \) -print)
}
describe() {  # describe DIR: what is in it, in one or two lines
  local d="$1" n day md; n="$(n_matches "$d")"; day="$(used_on "$d")"; md="$(env_of "$d" MEDIA_DIR)"
  info "    last used ${day:-?}, $n matches tracked, robot detector: $([ -s "$d/data/models/robot.onnx" ] && echo yes || echo missing)$([ -f "$d/.env" ] || echo ", its .env is missing")"
  case "$md" in /*) info "    match video in $md$(is_dir "$md" || echo "  (that folder is gone)")";; esac
}
if [ "$DIR_GIVEN" = 0 ] && [ ! -f "$CS_DIR/.env" ]; then
  find_installs
  if [ "${#FOUND[@]}" -gt 0 ]; then
    echo
    bold "There is a Cyber-Scout server on this machine already"
    i=0; for d in "${FOUND[@]}"; do i=$((i + 1)); info "$([ "${#FOUND[@]}" -gt 1 ] && echo "$i) ")$B$d$N"; describe "$d"; done
    if ! asks; then
      for d in "${FOUND[@]}"; do
        m="$(env_of "$d" MEDIA_DIR)"; case "$m" in /*) if is_dir "$m"; then m=""; else m="$(find_media "$m" || echo "DIR")"; fi;; *) m="";; esac
        info "to use it:                $B--dir $d${m:+ --media $m}$([ -n "$CS_TARBALL$CS_SOURCE" ] || [ -d "$d/app/.git" ] || [ -f "$d/install.conf" ] || echo " --replace-app")$N"
      done
      info "for a new, empty server:  $B--dir $DEFAULT_DIR$N"
      need "Not picking one by itself. Run this again with one of those lines."
    else
      info "Using it keeps its accounts, notes, results and settings. Only the code and the containers are new."
      if [ "${#FOUND[@]}" = 1 ]; then
        if yes_no "Use it? (n = make a new, empty server)" y; then CS_DIR="${FOUND[0]}"; DIR_GIVEN=1; fi
      else
        for _ in 1 2 3; do
          pick="$(ask "Which one? (1-${#FOUND[@]}, or n = make a new, empty server)" 1)"
          case "$pick" in
            n|N|no) break;;
            [1-9]) if [ "$pick" -le "${#FOUND[@]}" ]; then CS_DIR="${FOUND[$((pick - 1))]}"; DIR_GIVEN=1; break; fi;;
          esac
          warn "Type a number from 1 to ${#FOUND[@]}, or n."
        done
      fi
    fi
    echo
  fi
fi

# ---------------------------------------------------------------- folder
can_look() {  # a folder this user may not look into could be a server: it would look like an empty one, and be written over
  local p; p="$(near "$CS_DIR")"
  if [ -x "$p" ] && { [ "$p" != "$CS_DIR" ] || [ -r "$p" ]; }; then return 0; fi
  # shellcheck disable=SC2012  # one folder of ours
  need "$HOST_USER may not look into $p (it belongs to $(ls -ld "$p" | awk '{print $3}')), so this can't tell whether a server is there. Run this as that user, or give another folder with --dir DIR."
}
can_look; EXISTING=0; [ -f "$CS_DIR/.env" ] && EXISTING=1
if [ "$EXISTING" = 0 ] && [ "$DIR_GIVEN" = 0 ]; then
  CS_DIR="$(expand "$(ask "Install folder" "$CS_DIR")")"
  can_look; [ -f "$CS_DIR/.env" ] && EXISTING=1
fi
# A new install into a folder that already holds something else: ask first (the containers would take over a data/
# folder there, ownership included). Leftovers of an earlier Cyber-Scout attempt are fine.
if [ "$EXISTING" = 0 ] && [ -d "$CS_DIR" ] && [ -n "$(find "$CS_DIR" -mindepth 1 -maxdepth 1 ! -name backups 2>/dev/null || true)" ] \
   && [ ! -f "$CS_DIR/data/app.db" ] && ! is_ours "$CS_DIR"; then
  warn "$CS_DIR isn't empty and isn't a Cyber-Scout install. It holds:"
  find "$CS_DIR" -mindepth 1 -maxdepth 1 2>/dev/null | sed -n '1,8s#^.*/#    #p'
  info "Nothing there would be deleted, but app/, data/, docker-compose.yml and .env would be added or taken over."
  if ! asks; then need "pick an empty or new folder with --dir DIR"
  else yes_no "Install into it anyway?" n || die "Nothing was changed. Pick another folder (--dir DIR)."; fi
fi
load_env
CONF_TEXT="$(cat "$CS_DIR/install.conf" 2>/dev/null || true)"
LEAVE=""                                                       # docker | native: what this server ran with until now, when that changes
if is_native "$CS_DIR"; then
  WAS_NATIVE=1; if [ "$WANT_DOCKER" = 1 ]; then LEAVE=native; else NATIVE=1; fi
elif [ "$NATIVE" = 1 ] && [ "$EXISTING" = 1 ] && [ -f "$CS_DIR/docker-compose.yml" ]; then LEAVE=docker; fi
HAS_DATA=0; [ -e "$CS_DIR/data/app.db" ] && HAS_DATA=1
# files of a user who isn't on this machine any more (the system was reinstalled): they go to the user running this
NEW_OWNER=0
if [ "$EXISTING" = 1 ] && [ "$OS" = Linux ] && have getent; then
  p="$(env_get PUID)"; p="${p:-1000}"
  [ "$p" != "$HOST_UID" ] && ! getent passwd "$p" >/dev/null 2>&1 && NEW_OWNER=1
fi
# the server of another person on this machine (a second admin runs the update): it stays theirs, see give_back
THEIRS=""
if [ "$EXISTING" = 1 ] && [ "$NEW_OWNER" = 0 ] && [ "$(id -u)" -ne 0 ]; then
  # shellcheck disable=SC2012  # one folder of ours
  THEIRS="$(ls -ldn "$CS_DIR" | awk '{print $3 ":" $4}')"; case "$THEIRS" in "$HOST_UID":*|0:*) THEIRS="";; esac
fi
RUN_UID="$HOST_UID"; RUN_GID="$HOST_GID"                        # who the containers run as
if [ "$EXISTING" = 1 ] && [ "$NEW_OWNER" = 0 ]; then
  p="$(env_get PUID)"; RUN_UID="${p:-1000}"; p="$(env_get PGID)"; RUN_GID="${p:-1000}"
fi

if [ "$NATIVE" = 1 ]; then
  { [ "$HOST_UID" != 0 ] && [ "$(id -u)" != 0 ]; } || need "Without Docker it runs as a normal user: start this as that user, without sudo. It asks for the password itself where it must."
  { have systemctl && [ -d "${CS_SYSTEMD_DIR:-/run/systemd/system}" ]; } || need "Without Docker this needs systemd, which isn't running here."
  { [ -z "$THEIRS" ] && [ "$RUN_UID" = "$HOST_UID" ]; } || [ "$NEW_OWNER" = 1 ] || need "$CS_DIR belongs to another user of this machine. Without Docker it runs as that user, so that user has to run this."
fi

# what this run sets explicitly (everything else comes from an existing .env or the defaults)
SET_PORT="$CS_PORT"; SET_BIND="$CS_BIND"; SET_PREFIX="$CS_PREFIX"; SET_GPU_IDS="$CS_GPU_IDS"
[ -n "$CS_PREFIX" ] || CS_PREFIX="$(env_get CS_PREFIX)"; CS_PREFIX="${CS_PREFIX:-cyber-scout}"
[[ "$CS_PREFIX" =~ ^[a-z0-9][a-z0-9-]*$ ]] || die "--prefix: lowercase letters, digits and - only ($CS_PREFIX)"
[ -n "$CS_BIND" ] || CS_BIND="$(env_get WEB_BIND)"; CS_BIND="${CS_BIND:-0.0.0.0}"
[ -n "$CS_PORT" ] || CS_PORT="$(env_get WEB_PORT)"; CS_PORT="${CS_PORT:-7560}"
case "$CS_PORT" in ''|*[!0-9]*) die "bad port: $CS_PORT";; esac
# Never take over another stack: compose project names are global, so the same prefix from another folder would
# recreate *those* containers.
SAME_STACK=0; DOWN_FIRST=0
if [ "$LEAVE" = docker ]; then                                 # its containers have to go before the services start: both would work on the same data
  set +e; docker_check; drc=$?; set -e
  if [ "$drc" = 2 ]; then need "This server ran in Docker until now, and Docker can't be reached to see whether it still does. Start Docker (or stop the containers), then run this again."; fi
fi
OTHER="$(stack_dir)"
if [ "$NATIVE" = 1 ]; then
  if [ -n "$OTHER" ] && [ "$(real "$OTHER")" = "$(real "$CS_DIR")" ]; then DOWN_FIRST=1; fi
  f="$HOME/.config/systemd/user/$CS_PREFIX-api.service"; d="$(sed -n 's/^# server: //p' "$f" 2>/dev/null || true)"
  if [ -n "$d" ] && [ "$d" = "$(real "$CS_DIR")" ]; then SAME_STACK=1
  elif [ -n "$d" ] && [ -d "$d" ]; then need "A Cyber-Scout named '$CS_PREFIX' already runs from $d. Update that one (--dir $d), or install a second one next to it with --prefix NAME (and another --port)."; fi
elif [ -n "$OTHER" ]; then
  if ! is_dir "$OTHER"; then
    need "The containers named '$CS_PREFIX' on this machine were started from $OTHER, and that folder isn't there any more. Was it moved or renamed? Then nothing is lost: remove the old containers (docker compose -p $CS_PREFIX down; that deletes no data) and run this again with --dir and the place where the folder is now. For a second, empty server next to it: --prefix NAME and another --port."
  elif [ -n "$(real "$OTHER")" ] && [ "$(real "$OTHER")" = "$(real "$CS_DIR")" ]; then SAME_STACK=1
  else need "A Cyber-Scout stack named '$CS_PREFIX' already runs from $OTHER. Update that one (--dir $OTHER), or install a second copy next to it with --prefix NAME (and another --port)."; fi
fi

SERVICES=""
if [ -n "$CS_SERVICES" ]; then
  for s in $(echo "$CS_SERVICES" | tr ',' ' '); do
    case "$s" in worker|recorder|api|web) SERVICES="$SERVICES $s";; *) die "--services: unknown service '$s' (worker, recorder, api, web)";; esac
  done
  SERVICES="${SERVICES# }"
  case " $SERVICES " in *" web "*) case " $SERVICES " in *" api "*) ;; *) SERVICES="$SERVICES api";; esac;; esac
fi
WITH_WORKER=1
if [ -n "$SERVICES" ]; then case " $SERVICES " in *" worker "*|*" recorder "*) ;; *) WITH_WORKER=0;; esac; fi
if [ -n "$CS_RESTORE" ]; then
  CS_RESTORE="$(expand "$CS_RESTORE")"
  if [ ! -f "$CS_RESTORE" ]; then need "--restore: no such file: $CS_RESTORE"
  elif ! { gzip -t "$CS_RESTORE" 2>/dev/null || [ $? = 2 ]; } || ! NAMES="$(tar -tzf "$CS_RESTORE" 2>/dev/null)" || [ "$(grep -cxE 'MANIFEST|data/app\.db' <<<"$NAMES" || true)" != 2 ]; then
    need "--restore: $CS_RESTORE isn't a backup made by 'cyber-scout backup', or it is damaged, or only part of it was copied. Nothing was changed."
  fi
fi

# ---------------------------------------------------------------- where match video goes
abs_media() { case "$1" in /*) echo "$1";; ./*) echo "$CS_DIR/${1#./}";; *) echo "$CS_DIR/$1";; esac; }
MEDIA_NOTE=""; SET_MEDIA=""; OWN_MEDIA="$(env_get MEDIA_DIR)"; OWN_MEDIA="${OWN_MEDIA:-./data/media}"
ask_media() {  # which disk: only asked when there is a choice worth making
  local b g m
  if b="$(big_disk)"; then
    IFS=$'\t' read -r g m <<<"$b"
    echo
    info "Match video is the big part: about 2 GB for every hour of a recorded stream, 100 MB for every match."
    info "$(printf '%-24s %5s GB free   (%s)' "$(mount_of "$CS_DIR")" "$(free_gb "$(near "$CS_DIR")")" "where $CS_DIR is")"
    info "$(printf '%-24s %5s GB free' "$m" "$g")"
    SET_MEDIA="$(ask "Where should match video go?" "${m%/}/$CS_PREFIX/media")"
    [ "$SET_MEDIA" = ./data/media ] || SET_MEDIA="$(expand "$SET_MEDIA")"
  else SET_MEDIA=./data/media; fi
}
if [ -n "$CS_MEDIA" ]; then
  SET_MEDIA="$(expand "$CS_MEDIA")"
  [ "$EXISTING" = 1 ] && [ "$SET_MEDIA" != "$(abs_media "$OWN_MEDIA")" ] && [ -n "$(ls -A "$(abs_media "$OWN_MEDIA")" 2>/dev/null)" ] \
    && MEDIA_NOTE="The videos in $(abs_media "$OWN_MEDIA") stay there: move them with 'cyber-scout move-media' instead if you want them along."
elif [ "$EXISTING" = 1 ]; then
  case "$OWN_MEDIA" in
    /*) if ! is_dir "$OWN_MEDIA"; then
          echo
          warn "Its video folder is gone: $OWN_MEDIA"
          if new="$(find_media "$OWN_MEDIA")"; then
            info "This looks like it, on another disk: $B$new$N ($(n_videos "$new") match videos)"
            if ! asks; then need "Run this again with --media $new (or another folder for match video)."; SET_MEDIA="$new"
            elif yes_no "Use that?" y; then SET_MEDIA="$new"; fi
          elif ! asks; then need "Run this again with --media DIR: where match video should go now."
          else info "No other folder with match videos was found on this machine."; fi
          [ -n "$SET_MEDIA" ] || ask_media
          [ "$SET_MEDIA" = "$OWN_MEDIA" ] && SET_MEDIA=""
        fi;;
  esac
else
  # an old folder without its .env, videos inside: they stay where they are
  if like_media "$CS_DIR/data/media"; then SET_MEDIA=./data/media; else ask_media; fi
fi
case "$SET_MEDIA" in *[:\#\$\"\'\\]*) die "the video folder can't have : # \$ quotes or backslashes in its name: $SET_MEDIA";; esac
MEDIA="$(abs_media "${SET_MEDIA:-$OWN_MEDIA}")"
MEDIA_FREE="$(free_gb "$(near "$MEDIA")")"

# ---------------------------------------------------------------- GPU
# Every card is tried in a small test container, passed the way compose will pass it: first the NVIDIA hook
# (--gpus device=N; compose driver "nvidia"), then CDI (--device nvidia.com/gpu=N; driver "cdi", GPU_DRIVER=cdi in
# .env). On some hosts the hook can't add one card's device rules while CDI works (seen on a hardened kernel:
# GPU 1, "failed to add device rules: unable to generate new device filter program"). CDI hands the worker one card;
# a list like 0,1 needs the hook for every card.
GPU=0; GPU_COUNT=0; GPU_DRV=""; GPU_ERR=""; GPU_NOTES=""; GPU_TESTED=0
GPU_NAME=(); GPU_HOW=(); GPU_WHY=(); GPU_CDI_WHY=()
ENV_DRV="$(env_get GPU_DRIVER)"
gpu_why() {  # gpu_why FILE: a short reason from a failed test container's output
  local t; t="$(cat "$1" 2>/dev/null || true)"
  case "$t" in
    *"failed to add device rules"*|*"device filter program"*) echo "the NVIDIA hook can't add its device rules on this kernel";;
    *"failed to stat CDI host device"*)
      echo "the CDI device list is out of date (it names $(printf '%s' "$t" | sed -n 's/.*failed to stat CDI host device "\([^"]*\)".*/\1/p' | head -1), which isn't there now)";;
    *"unresolvable CDI devices"*|*"unknown CDI device"*|*"CDI device injection failed"*) echo "there's no CDI device list for it";;
    *"could not select device driver"*) echo "Docker has no NVIDIA runtime (restart Docker after installing the toolkit)";;
    *) printf '%s\n' "$t" | grep -v -e '^[[:space:]]*$' -e "docker run --help" | tail -1 | cut -c1-120;;
  esac
}
gpu_try() {  # gpu_try hook|cdi IDS: 0 = a test container sees the card(s); else GPU_ERR says why
  local a=() i
  if [ "$1" = cdi ]; then for i in $(echo "$2" | tr ',' ' '); do a+=(--device "nvidia.com/gpu=$i"); done
  else a=(--gpus "\"device=$2\""); fi
  if dk run --rm "${a[@]}" python:3.12-slim nvidia-smi -L >"$GT" 2>&1; then GPU_ERR=""; return 0; fi
  GPU_ERR="$(gpu_why "$GT")"
  GPU_NOTES="$GPU_NOTES"$'\n'"GPU test ($1, $2) failed:"$'\n'"$(tail -n 4 "$GT")"
  return 1
}
gpu_probe() {  # gpu_probe [cdi]: GPU_HOW[i] = hook | cdi | "" for every card (cdi: retry only the cards that failed)
  local i first=hook second=cdi
  [ "$ENV_DRV" = cdi ] && { first=cdi; second=hook; }   # keep CDI when .env already uses it and it still works
  for ((i = 0; i < GPU_COUNT; i++)); do
    if [ "${1:-}" = cdi ]; then
      if [ -n "${GPU_HOW[i]:-}" ]; then continue; fi
      if gpu_try cdi "$i"; then GPU_HOW[i]=cdi; else GPU_CDI_WHY[i]="$GPU_ERR"; fi
      continue
    fi
    GPU_HOW[i]=""; GPU_WHY[i]=""; GPU_CDI_WHY[i]=""
    if gpu_try "$first" "$i"; then GPU_HOW[i]="$first"; continue; fi
    if [ "$first" = hook ]; then GPU_WHY[i]="$GPU_ERR"; else GPU_CDI_WHY[i]="$GPU_ERR"; fi
    if gpu_try "$second" "$i"; then GPU_HOW[i]="$second"
    elif [ "$second" = hook ]; then GPU_WHY[i]="$GPU_ERR"; else GPU_CDI_WHY[i]="$GPU_ERR"; fi
  done
}
cdi_spec() {  # the NVIDIA CDI spec file Docker reads (the existing one, else /etc/cdi/nvidia.yaml)
  local f
  for f in /etc/cdi/*.yaml /etc/cdi/*.json /var/run/cdi/*.yaml /var/run/cdi/*.json; do
    [ -f "$f" ] && grep -qs 'nvidia.com/gpu' "$f" && { echo "$f"; return 0; }
  done
  echo /etc/cdi/nvidia.yaml
}
cdi_refresh() {  # regenerate that spec with sudo; the old file stays next to it as <name>.bak-<time> (not read by CDI)
  local f="$1" tmp
  tmp="$(mktemp -d)"
  if ! $SUDO nvidia-ctk cdi generate --output="$tmp/nvidia.${f##*.}" >"$tmp/log" 2>&1; then
    warn "nvidia-ctk cdi generate failed: $(tail -n 1 "$tmp/log")"; $SUDO rm -rf "$tmp"; return 1
  fi
  if [ -f "$f" ]; then $SUDO cp -p "$f" "$f.bak-$(date +%Y%m%d-%H%M%S)" || { $SUDO rm -rf "$tmp"; return 1; }; fi
  $SUDO mkdir -p "$(dirname "$f")" && $SUDO install -m 0644 "$tmp/nvidia.${f##*.}" "$f"
  local rc=$?; $SUDO rm -rf "$tmp"; return $rc
}
gpu_short() { printf '%s' "${GPU_NAME[$1]:-}" | sed -E 's/^(NVIDIA +)?(GeForce +)?//'; }   # RTX 3060
gpu_table() {
  local i w=0 s
  for ((i = 0; i < GPU_COUNT; i++)); do [ "${#GPU_NAME[i]}" -gt "$w" ] && w="${#GPU_NAME[i]}"; done
  for ((i = 0; i < GPU_COUNT; i++)); do
    case "${GPU_HOW[i]:-}" in
      hook) s="${G}works in containers${N}";;
      cdi)  s="${G}works in containers${N} (through CDI)";;
      *)    s="${R}doesn't work in containers${N}: ${GPU_WHY[i]:-${GPU_CDI_WHY[i]:-?}}";;
    esac
    printf '    GPU %s  %-*s  %s\n' "$i" "$w" "${GPU_NAME[i]}" "$s"
  done
}
gpu_ok_list() { local i o=""; for ((i = 0; i < GPU_COUNT; i++)); do [ -n "${GPU_HOW[i]:-}" ] && o="$o${o:+, }$i"; done; echo "$o"; }
gpu_pick_ok() {  # gpu_pick_ok IDS: 0 = usable as GPU_IDS (sets GPU_DRV); else GPU_ERR says why
  local i n=0 cdi_card=""
  [[ "$1" =~ ^[0-9]+(,[0-9]+)*$ ]] || { GPU_ERR="type card numbers, like 0 or 0,1"; return 1; }
  for i in $(echo "$1" | tr ',' ' '); do
    n=$((n + 1)); i=$((10#$i))
    [ "$i" -lt "$GPU_COUNT" ] || { GPU_ERR="there's no GPU $i (this machine has 0-$((GPU_COUNT - 1)))"; return 1; }
    [ -n "${GPU_HOW[i]:-}" ] || { GPU_ERR="GPU $i doesn't work in containers here (${GPU_WHY[i]:-${GPU_CDI_WHY[i]:-?}})"; return 1; }
    [ "${GPU_HOW[i]}" = cdi ] && cdi_card="$i"
  done
  if [ "$NATIVE" = 1 ]; then GPU_DRV=""; return 0; fi
  if [ "$n" = 1 ]; then GPU_DRV=""; [ -n "$cdi_card" ] && GPU_DRV=cdi; return 0; fi
  if gpu_try hook "$1"; then GPU_DRV=""; return 0; fi
  if [ -n "$cdi_card" ]; then
    GPU_ERR="GPU $cdi_card works here only through CDI, which hands the worker one card: pick one"
  else GPU_ERR="GPUs $1 together didn't work in a test container ($GPU_ERR)"; fi
  return 1
}


# A second card: the main worker hands all tracking to the "processor" services while one is alive (WORKER_TRACK=auto,
# live/worker.py), so a match on each of two cards is one job on both (PROCESSORS_GPU0=1 and PROCESSORS_GPU1=1).
TRACK=""; TRACK_ASKED=0                        # TRACK: "" = as it is, "0,1" | "0" | "1" | none
CORES="$( (nproc || getconf _NPROCESSORS_ONLN) 2>/dev/null | head -n 1 | tr -cd '0-9' || true)"; CORES="${CORES:-1}"
track_ask() {
  local i okc="" def=n
  [ "$TRACK_ASKED" = 0 ] || return 0
  TRACK_ASKED=1
  for i in 0 1; do [ -n "${GPU_HOW[i]:-}" ] && okc="$okc${okc:+,}$i"; done
  if [ -n "$CS_TRACK_GPUS" ]; then
    TRACK="$CS_TRACK_GPUS"; [ "$TRACK" = 1,0 ] && TRACK=0,1
    if [ "$TRACK" != none ]; then
      for i in ${TRACK//,/ }; do [ -n "${GPU_HOW[i]:-}" ] || need "--track-gpus $TRACK: GPU $i doesn't work in containers here (${GPU_WHY[i]:-${GPU_CDI_WHY[i]:-there is no such card}})"; done
    fi
    return 0
  fi
  [ "$okc" = 0,1 ] && [ "$WITH_WORKER" = 1 ] || return 0
  # on a server that has been running: only when asked, and never over a choice made before
  if [ -n "$(env_get PROCESSORS_GPU0)$(env_get PROCESSORS_GPU1)" ] || { [ "$EXISTING" = 1 ] && ! asks; }; then return 0; fi
  echo
  info "Both cards work. With both, two matches are tracked at the same time, so a full queue empties about twice as fast."
  info "Each match keeps about 8-10 CPU cores busy; this machine has $CORES.$([ "$CORES" -lt 16 ] && echo " That is few for two at once.")"
  [ "$CORES" -ge 16 ] && def=y
  if yes_no "Track a match on each card at the same time?" "$def"; then TRACK=0,1; fi
}
card_way() {  # card_way N: DRIVER + ID to write for card N, when compose would pass it in another way than its test did
  local i="$1" how="${GPU_HOW[$1]:-}" drv id now_drv now_id
  [ -n "$how" ] || return 0
  now_id="$(env_get "PROCESSOR_GPU${i}_ID")"
  case "$now_id" in ""|"$i"|"nvidia.com/gpu=$i") ;; *) return 0;; esac      # set by hand to another card: leave it
  if [ "$how" = cdi ]; then drv=cdi; id="nvidia.com/gpu=$i"; else drv=nvidia; id="$i"; fi
  now_drv="$(env_get "PROCESSOR_GPU${i}_DRIVER")"; [ -n "$now_drv" ] || now_drv="$(env_get PROCESSOR_GPU_DRIVER)"
  [ -n "$now_drv" ] || now_drv="${GPU_DRV:-nvidia}"
  [ -n "$now_id" ] || { now_id="$i"; [ -n "$GPU_DRV" ] && now_id="nvidia.com/gpu=$i"; }
  if [ "$now_drv" != "$drv" ] || [ "$now_id" != "$id" ]; then echo "$drv $id"; fi
}

cpu_env() { [ "$(env_get FORCE_CPU)" = 1 ] || [[ "$(env_get COMPOSE_FILE)" == *docker-compose.cpu.yml* ]]; }      # .env says: no card
if [ "$OS" = Darwin ]; then
  info "macOS: CPU mode (Docker Desktop on a Mac has no CUDA). Each match takes ~4x longer than on an NVIDIA GPU."
elif [ "$MODE_CPU" = cpu ]; then
  info "CPU mode (asked for)"
elif [ "$MODE_CPU" = "" ] && cpu_env; then
  info "CPU mode (from .env; re-run with --gpu to switch to the GPU)"
elif [ "$NATIVE" = 1 ] && have nvidia-smi && nvidia-smi -L >/dev/null 2>&1; then
  while IFS= read -r l; do GPU_NAME+=("$l"); done < <(nvidia-smi --query-gpu=name --format=csv,noheader 2>/dev/null)
  GPU_COUNT="${#GPU_NAME[@]}"; drv="$(nvidia-smi --query-gpu=driver_version --format=csv,noheader 2>/dev/null | head -n 1 || true)"
  if ver_ge "${drv:-0}" 580; then
    GPU=1; GPU_TESTED=1
    for ((i = 0; i < GPU_COUNT; i++)); do GPU_HOW[i]=native; info "GPU $i: ${GPU_NAME[i]}"; done
  else
    warn "The NVIDIA driver is version ${drv:-?}, and tracking on the card needs 580 or newer."
    [ "$MODE_CPU" != gpu ] || need "--gpu was given, but the driver is too old"
    yes_no "Continue without the card for now?" y || die "Nothing was changed. Update the driver, then run this again."
  fi
elif have nvidia-smi && nvidia-smi -L >/dev/null 2>&1; then
  while IFS= read -r l; do GPU_NAME+=("$l"); done < <(nvidia-smi --query-gpu=name --format=csv,noheader 2>/dev/null)
  GPU_COUNT="${#GPU_NAME[@]}"
  toolkit=0
  # shellcheck disable=SC2016  # a Go template, not shell
  if [ "$DOCKER_OK" = 1 ] && grep -q nvidia < <(dk info --format '{{range $k, $v := .Runtimes}}{{$k}} {{end}}' 2>/dev/null); then toolkit=1; fi
  { have nvidia-ctk || have nvidia-container-cli; } && toolkit=1
  echo
  bold "GPUs"
  if [ "$toolkit" = 1 ]; then
    if [ "$DRY" = 1 ] || [ "$DOCKER_OK" != 1 ]; then
      GPU=1; for ((i = 0; i < GPU_COUNT; i++)); do info "  GPU $i  ${GPU_NAME[i]}  (not tested)"; done
    else
      info "testing which cards containers can use (a small test container per card)"
      GT="$(mktemp)"
      dk image inspect python:3.12-slim >/dev/null 2>&1 || dk pull -q python:3.12-slim >/dev/null 2>&1 || true
      gpu_probe; GPU_TESTED=1
      # a card the hook can't pass and whose CDI list is stale or missing: offer to (re)generate that list
      stale=""; cdi_why=""
      for ((i = 0; i < GPU_COUNT; i++)); do
        case "${GPU_HOW[i]:-}:${GPU_CDI_WHY[i]:-}" in
          :*"CDI device list"*) stale="$stale${stale:+, }$i"; cdi_why="${GPU_CDI_WHY[i]}";;
        esac
      done
      gpu_table
      if [ -n "$stale" ] && have nvidia-ctk && { [ "$(id -u)" -eq 0 ] || [ -n "$SUDO" ]; }; then
        spec="$(cdi_spec)"
        echo
        warn "GPU $stale can't be passed into containers the usual way, and Docker's other way (CDI) can't either:"
        warn "$cdi_why."
        info "Refreshing that list usually fixes it. With sudo, this runs:  nvidia-ctk cdi generate --output=$spec"
        info "The current file is kept as $(basename "$spec").bak-<time>. No container restarts and nothing else changes."
        if asks && yes_no "Refresh the CDI device list now?" y; then
          if cdi_refresh "$spec"; then
            info "refreshed $spec; testing again"
            gpu_probe cdi; gpu_table
          fi
        else
          info "Skipped. Later: sudo nvidia-ctk cdi generate --output=$spec   (then re-run this installer)"
        fi
      fi
      if [ -n "$(gpu_ok_list)" ]; then GPU=1
      else
        warn "The NVIDIA Container Toolkit is installed, but no card worked in a test container."
        info "Try: sudo nvidia-ctk runtime configure --runtime=docker && sudo systemctl restart docker  (restarts all containers)"
      fi
    fi
  else
    warn "An NVIDIA GPU is present but the NVIDIA Container Toolkit isn't installed, so containers can't use it."
    info "Install it for ~4x faster processing (needs root; then re-run this installer):"
    info "  https://docs.nvidia.com/datacenter/cloud-native/container-toolkit/latest/install-guide.html"
  fi
  if [ "$GPU" = 0 ]; then
    if [ "$MODE_CPU" = gpu ]; then need "--gpu was given but containers can't use the GPU"; fi
    yes_no "Continue in CPU-only mode for now?" y || die "Install the NVIDIA Container Toolkit, then re-run."
  fi
else
  [ "$MODE_CPU" = gpu ] && need "--gpu was given but nvidia-smi found no NVIDIA GPU / driver"
  info "No NVIDIA GPU found: CPU mode. Each match takes ~4x longer (~20 min instead of ~3-6). Everything else works."
fi
if [ "$GPU" = 1 ]; then
  ENV_IDS=""; [ "$EXISTING" = 1 ] && ENV_IDS="$(env_get GPU_IDS)"
  want="${CS_GPU_IDS:-$ENV_IDS}"; from="--gpu-ids"; [ -n "$CS_GPU_IDS" ] || from="GPU_IDS in .env"
  if [ "$GPU_TESTED" = 0 ]; then  # dry run / Docker not reachable: nothing tested, keep what's asked for or set
    CS_GPU_IDS="${want:-0}"; GPU_DRV="$ENV_DRV"
    [[ "$CS_GPU_IDS" =~ ^[0-9]+(,[0-9]+)*$ ]] || die "--gpu-ids: like 0 or 0,1 ($CS_GPU_IDS)"
  elif [ -n "$want" ] && gpu_pick_ok "$want"; then CS_GPU_IDS="$want"
  else
    okl="$(gpu_ok_list)"; first="${okl%%,*}"
    [ -n "$want" ] && warn "$from is $want, which won't work: $GPU_ERR"
    [ -n "$want" ] || track_ask                     # with both cards in use there is nothing left to pick
    if asks && [ "$TRACK" != 0,1 ] && { [ -n "$want" ] || [ "$okl" != "$first" ]; }; then
      hint="$okl"; [ "$okl" = "$first" ] && hint="only $first works"
      for try in 1 2 3 4 5; do
        pick="$(ask "Which GPU should the worker use ($hint)" "$first")"
        if gpu_pick_ok "$pick"; then CS_GPU_IDS="$pick"; break; fi
        warn "$GPU_ERR"
        [ "$try" = 5 ] && die "no usable GPU chosen"
      done
    elif [ -n "$want" ]; then
      need "Pick a card that works ($okl): --gpu-ids N, or re-run in a terminal to choose. Nothing was changed."
    else
      CS_GPU_IDS="$first"; gpu_pick_ok "$first" || true
      [ "$GPU_COUNT" -gt 1 ] && [ "$TRACK" != 0,1 ] && info "using GPU $first (the first card that works in containers; --gpu-ids N picks another)"
    fi
  fi
  [ "$CS_GPU_IDS" != "$ENV_IDS" ] && SET_GPU_IDS="$CS_GPU_IDS"
  info "main worker + recorder: GPU $CS_GPU_IDS$([ "$GPU_DRV" = cdi ] && echo " (through CDI: GPU_DRIVER=cdi)")"
  [ "$GPU_TESTED" = 0 ] || track_ask
elif [ "$DOCKER_OK" = 1 ] && [ -n "$CV" ] && ! ver_ge "$CV" 2.24.4; then
  need "CPU-only mode needs Docker Compose >= 2.24.4 (you have $CV). Update Docker."
fi
PLATFORM=""
if [ "$ARCH" = arm64 ] && [ "$WITH_WORKER" = 1 ] && [ "$NATIVE" = 0 ]; then
  PLATFORM="linux/amd64"
  info "ARM CPU: the worker's libraries (pupil-apriltags) only ship for x86-64, so the images are built for"
  info "linux/amd64 and run emulated (DOCKER_DEFAULT_PLATFORM in .env)."
  [ "$OS" = Darwin ] && info "Docker Desktop -> Settings -> General -> 'Use Rosetta for x86_64/amd64 emulation' makes this much faster."
  [ "$OS" = Linux ] && info "ARM Linux needs amd64 emulation: docker run --privileged --rm tonistiigi/binfmt --install amd64"
fi

# ---------------------------------------------------------------- disk + memory
NEED_GB=20; [ "$WITH_WORKER" = 0 ] || [ -n "$WORKER_IMAGE" ] || [ "$USE_IMAGES" = 1 ] && NEED_GB=2
if [ "$NATIVE" = 1 ]; then
  NEED_GB=1; [ "$WITH_WORKER" = 0 ] || { NEED_GB=3; [ "$GPU" = 0 ] || NEED_GB=7; }; [ ! -d "$CS_DIR/native/venv" ] || NEED_GB=$(((NEED_GB + 1) / 2))
  FREE="$(free_gb "$(near "$CS_DIR")")"
  if [ "${FREE:-0}" -lt "$NEED_GB" ]; then
    warn "Only ${FREE:-0} GB free where $CS_DIR is. This needs about $NEED_GB GB there."
    yes_no "Continue anyway?" n || die "Nothing was changed. Free some space, or give a folder on another disk (--dir DIR)."
  fi
  [ "$WITH_WORKER" = 0 ] || [ "$ARCH" = amd64 ] || need "Tracking without Docker needs an x86-64 processor. Without tracking: --no-worker."
elif [ "$DOCKER_OK" = 1 ]; then
  FREE=""
  if [ "$OS" = Linux ]; then
    DROOT="$(dk info --format '{{.DockerRootDir}}' 2>/dev/null || echo /var/lib/docker)"
    FREE="$(free_gb "$DROOT" || true)"; [ -n "$FREE" ] || FREE="$(free_gb "$(dirname "$DROOT")" || true)"
    WHERE="$DROOT"
  elif [ "$DRY" = 0 ]; then  # Docker Desktop keeps images inside its VM disk: ask a container
    FREE="$(dk run --rm python:3.12-slim df -Pk / 2>/dev/null | awk 'NR==2 {printf "%d", $4/1048576}' || true)"
    WHERE="Docker Desktop's disk (Settings -> Resources)"
  fi
  if [ -n "$FREE" ]; then
    info "free space for Docker images: ${FREE} GB ($WHERE)"
    if [ "$FREE" -lt "$NEED_GB" ]; then
      warn "Less than $NEED_GB GB free for Docker images ($WHERE). The worker image alone is ~3.5 GB and the"
      warn "build needs room on top; a full disk breaks the build and other containers."
      yes_no "Continue anyway?" y || die "Nothing was changed. Free some space (docker image ls / docker image rm <unused>), then re-run."
    fi
  fi
  MEM="$(dk info --format '{{.MemTotal}}' 2>/dev/null || echo 0)"
  if [ "${MEM:-0}" -gt 0 ] && [ "$MEM" -lt 7500000000 ] && [ "$WITH_WORKER" = 1 ]; then
    warn "Docker has only $((MEM / 1073741824)) GB of memory; the worker wants ~8 GB.$([ "$OS" = Darwin ] && echo " Raise it in Docker Desktop -> Settings -> Resources.")"
  fi
fi

# ---------------------------------------------------------------- port
DOCKER_PORTS=""; [ "$DOCKER_OK" = 1 ] && DOCKER_PORTS="$(dk ps --format '{{.Ports}}' 2>/dev/null || true)"
port_busy() {  # 0 = something listens on port $1 (or a container publishes it)
  local p="$1"
  case "$DOCKER_PORTS" in *":$p->"*) return 0;; esac
  if have ss; then grep -q . < <(ss -Hltn "sport = :$p" 2>/dev/null) && return 0
  elif have lsof; then lsof -nP -iTCP:"$p" -sTCP:LISTEN >/dev/null 2>&1 && return 0; fi
  (exec 3<>"/dev/tcp/127.0.0.1/$p") 2>/dev/null && return 0
  return 1
}
our_port() {  # our own web container already publishes it (a re-run)
  if [ "$NATIVE" = 1 ] && [ "$SAME_STACK" = 1 ]; then [ "$(env_get WEB_PORT)" = "$1" ] && systemctl --user is-active --quiet "$CS_PREFIX-web.service"; return; fi
  if [ "$DOWN_FIRST" = 1 ] || [ "$LEAVE" = native ]; then [ "$(env_get WEB_PORT)" = "$1" ]; return; fi
  [ "$SAME_STACK" = 1 ] && grep -q ":$1\$" < <(dk port "$CS_PREFIX-web" 80 2>/dev/null)
}
if port_busy "$CS_PORT" && ! our_port "$CS_PORT"; then
  alt="$CS_PORT"; while [ "$alt" -lt $((CS_PORT + 100)) ]; do alt=$((alt + 1)); port_busy "$alt" || break; done
  warn "Port $CS_PORT is already in use on this machine."
  CS_PORT="$(ask "Use port" "$alt")"; SET_PORT="$CS_PORT"
  case "$CS_PORT" in ''|*[!0-9]*) die "bad port: $CS_PORT";; esac
  port_busy "$CS_PORT" && ! our_port "$CS_PORT" && need "port $CS_PORT is in use too (--port N)"
fi

# ---------------------------------------------------------------- docker group (never without a yes: it is as good as root)
JOIN_GROUP=0; IN_GROUP=1
AGAIN=0; [ -z "$(conf_get SOURCE)" ] || AGAIN=1                # an update: what was answered at the install isn't asked again
if [ "$DOCKER_SUDO" = 1 ]; then
  IN_GROUP=0; grep -qx docker < <(id -nG "$HOST_USER" 2>/dev/null | tr ' ' '\n') && IN_GROUP=1     # (added, not signed in again yet)
  if [ "$IN_GROUP" = 0 ] && have usermod; then
    if [ "$CS_DOCKER_GROUP" = 1 ]; then JOIN_GROUP=1
    elif asks && [ "$AGAIN" = 0 ]; then
      echo
      info "Docker needs sudo here, because $HOST_USER isn't in the 'docker' group."
      info "  yes: changing settings and updating from the web app work, and docker needs no password any more."
      info "       It also means that everything $HOST_USER runs can control this whole machine, like root."
      info "  no:  all of Cyber-Scout still works. Docker commands and updates are done here, with sudo."
      yes_no "Add $HOST_USER to the docker group?" n && JOIN_GROUP=1
    fi
  fi
fi

# ---------------------------------------------------------------- one-click updates (optional host updater, Linux)
WANT_UPDATER=0; UPDATER_HAVE=0; UPDATER_NO=""; UNIT="$(updater_unit)"; UNIT_OF="$(unit_dir "$UNIT")"
if [ "$NATIVE" = 1 ]; then UPDATER_NO="cyber-scout update, on this machine (from the web app only with Docker)"
elif [ "$OS" = Darwin ]; then UPDATER_NO="run this installer again (updating from the web app needs Linux with systemd)"
elif [ "$IS_WSL" = 1 ] || ! have systemctl || [ ! -d "${CS_SYSTEMD_DIR:-/run/systemd/system}" ]; then UPDATER_NO="run this installer again (no systemd here, so not from the web app)"
elif [ -n "$UNIT" ] && [ "$UNIT_OF" = "$(real "$CS_DIR")" ]; then UPDATER_HAVE=1
elif [ "$CS_UPDATER" = n ]; then UPDATER_NO="cyber-scout update, on this machine"
elif [ -n "$THEIRS" ]; then UPDATER_NO="cyber-scout update, on this machine (from the web app too: the owner of $CS_DIR runs this with --updater)"
elif [ "$IN_GROUP" = 0 ] && [ "$JOIN_GROUP" = 0 ]; then UPDATER_NO="cyber-scout update, on this machine (from the web app it needs the docker group: --docker-group --updater)"
elif [ "$CS_UPDATER" = y ]; then WANT_UPDATER=1
elif asks && { [ "$AGAIN" = 0 ] || [ -n "$UNIT" ]; }; then
  echo
  [ -z "$UNIT" ] || info "There is an update helper on this machine, but it belongs to $UNIT_OF. It would be moved to this server."
  info "Updating and changing server settings from the web app needs a small helper on this machine (a systemd service"
  info "that runs as $HOST_USER and does only that)."
  if yes_no "Install it?" y; then WANT_UPDATER=1; else UPDATER_NO="cyber-scout update, on this machine"; fi
elif [ -n "$UNIT" ]; then UPDATER_NO="cyber-scout update, on this machine (the update helper here belongs to $UNIT_OF; --updater moves it to this server)"
else UPDATER_NO="cyber-scout update, on this machine (--updater adds updating from the web app)"; fi

# ---------------------------------------------------------------- the robot detector (the code doesn't come with one)
MODEL="$CS_DIR/data/models/robot.onnx"
MODEL_FROM="$CS_MODEL_URL"
if [ ! -s "$MODEL" ] && [ -z "$MODEL_FROM" ]; then      # look for one on this machine
  for d in "$CS_DIR/data/models" "${CS_PUSH:-}" "${SELF:-}" "$(pwd)" "$HOME" "$HOME/Downloads" "${FOUND[@]:-}"; do
    [ -n "$d" ] || continue
    [ -d "$d/data/models" ] && d="$d/data/models"
    for f in "$d"/robot*.onnx; do if [ -s "$f" ]; then MODEL_FROM="$f"; break 2; fi; done
  done
fi

# ---------------------------------------------------------------- where the code comes from
gh_slug() {  # owner/repo of a GitHub URL (https or ssh), else empty
  echo "$1" | sed -nE 's#^(https://github\.com/|git@github\.com:|ssh://git@github\.com/)([^/]+/[^/]+)$#\2#p' | sed 's/\.git$//'
}
SITE_RE='^https?://[][A-Za-z0-9.:_-]+$'                       # ] first: literal in a bracket expression
FROM="$(conf_get SOURCE)"; CODE=""; HAD_APP=0; [ -e "$CS_DIR/app" ] && HAD_APP=1
if [ -n "$CS_SOURCE" ]; then
  CODE=source; [ -d "$CS_SOURCE" ] || need "--source: no such folder: $CS_SOURCE"
elif [ -n "$CS_TARBALL" ]; then CODE=tarball
elif [ -z "$CS_REPO" ]; then                                   # nothing said: the same place as last time
  case "$FROM" in
    site) CS_SITE="${CS_SITE:-$(conf_get SITE)}"; [[ "$CS_SITE" =~ $SITE_RE ]] && CODE=site;;
    tarball) CS_TARBALL="$(conf_get TARBALL)"; case "$CS_TARBALL" in http://*|https://*) CODE=tarball;; *) CS_TARBALL=""; [ "$HAD_APP" = 1 ] && CODE=keep;; esac;;
    push|source) [ "$HAD_APP" = 1 ] && CODE=keep;;
    git) CS_REPO="$(conf_get REPO)"; [ -n "$CS_BRANCH" ] || CS_BRANCH="$(conf_get BRANCH)";;
  esac
fi
CS_REPO="${CS_REPO:-$DEFAULT_REPO}"; CS_BRANCH="${CS_BRANCH:-main}"
SWAP=0                                                         # an app/ that is no git checkout: kept as app.bak-<time>
if [ -z "$CODE" ]; then
  if [ -d "$CS_DIR/app/.git" ] && have git; then CODE=fetch
  else
    CODE=clone
    if [ "$HAD_APP" = 1 ]; then
      if [ -z "$FROM" ] || [ -d "$CS_DIR/app/.git" ]; then       # (else this installer put it there, e.g. without git)
        SWAP=1
        asks || [ "$REPLACE_APP" = 1 ] || need "$CS_DIR/app isn't a git checkout this installer can update (copied by hand?). Run this again with --replace-app: it is kept as app.bak-<time>, the new code comes from $CS_REPO."
      fi
    fi
    have git || [ -n "$(gh_slug "$CS_REPO")" ] || need "git is required for $CS_REPO (Debian/Ubuntu: sudo apt install git; macOS: xcode-select --install)"
  fi
fi
# (the code folder of an older install that nobody recorded: it may have been changed by hand)
case "$CODE" in tarball|site) if [ "$HAD_APP" = 1 ] && [ -z "$FROM" ] && [ ! -d "$CS_DIR/app/.git" ]; then SWAP=1; fi;; esac
OLD_APP=""; [ "$SWAP" = 0 ] || OLD_APP="; the old app/ folder is kept as app.bak-<time>"
case "$CODE" in
  source) CODE_TEXT="copied from $CS_SOURCE";;
  tarball) CODE_TEXT="$([ -n "$CS_PUSH" ] && echo "from your laptop (push.sh)" || { [ -n "$CS_SITE" ] && echo "from $CS_SITE"; } || echo "from $CS_TARBALL")$OLD_APP";;
  site) CODE_TEXT="the newest from $CS_SITE$OLD_APP";;
  keep) CODE_TEXT="stays as it is$(v="$(conf_get VERSION)"; [ -n "$v" ] && echo " ($v)"). It came from $([ "$FROM" = push ] && echo "a laptop: for new code run deploy/push.sh there" || echo "a file: for new code add --tarball or --source")";;
  *) CODE_TEXT="the newest from ${CS_REPO%.git}$([ "$CS_BRANCH" = main ] || echo " ($CS_BRANCH)")$OLD_APP";;
esac

# ---------------------------------------------------------------- the plan, and one yes
PAUSED=0; case "$(env_get PAUSE_PROCESSING)" in ""|0) ;; *) PAUSED=1;; esac
need_root() { ROOT_FOR="$ROOT_FOR${ROOT_FOR:+, }$1"; }
ROOT_FOR=""
TAKE_DIR=0; TAKE_APP=0; TAKE_MEDIA=0
if [ -d "$CS_DIR" ]; then
  [ -w "$CS_DIR" ] || TAKE_DIR=1
  { [ "$HAD_APP" = 1 ] && [ ! -w "$CS_DIR/app" ]; } && TAKE_APP=1
elif [ ! -w "$(near "$CS_DIR")" ]; then TAKE_DIR=1; fi
if [ "$OS" = Linux ]; then
  if is_dir "$MEDIA"; then
    if [ "$NEW_OWNER" = 1 ] || { [ "$RUN_UID" = "$HOST_UID" ] && [ ! -w "$MEDIA" ]; }; then TAKE_MEDIA=1; fi
  else case "$MEDIA" in "$CS_DIR"/*) ;; *) [ -w "$(near "$MEDIA")" ] || TAKE_MEDIA=1;; esac; fi
fi
if [ "$DOCKER_SUDO" = 1 ]; then need_root "Docker"; fi
PKG=(); PKG_TEXT=""; LINGER=0
if [ "$NATIVE" = 1 ]; then
  { have nginx || [ -x /usr/sbin/nginx ]; } || PKG+=(nginx)
  if [ "$WITH_WORKER" = 1 ] && ! { have ffmpeg && have ffprobe; }; then if have dnf; then PKG+=(ffmpeg-free); else PKG+=(ffmpeg); fi; fi
  if [ "${#PKG[@]}" -gt 0 ]; then
    PKG_TEXT="${PKG[*]}"; PKG_TEXT="${PKG_TEXT/ / and }"
    have apt-get || have pacman || have dnf || have zypper || need "This needs $PKG_TEXT. Install that with this system's package manager, then run this again."
    need_root "installing $PKG_TEXT"
  fi
  if [ "$(loginctl show-user "$HOST_USER" -p Linger --value 2>/dev/null || true)" != yes ] && [ ! -e "/var/lib/systemd/linger/$HOST_USER" ]; then
    LINGER=1; need_root "letting it run while nobody is signed in"
  fi
fi
if [ -n "$THEIRS" ]; then
  # shellcheck disable=SC2012
  need_root "changing the files of $(ls -ld "$CS_DIR" | awk '{print $3}'), whose server this is (they stay theirs)"
elif [ "$TAKE_DIR" = 1 ]; then need_root "making $CS_DIR and handing it to $HOST_USER"; fi
if [ -n "$THEIRS" ]; then :; elif [ "$TAKE_APP" = 1 ] || [ "$ENV_TAKE" = 1 ] || [ "$NEW_OWNER" = 1 ]; then need_root "handing the old files to $HOST_USER"; fi
if [ "$TAKE_MEDIA" = 1 ]; then need_root "the video folder"; fi
if [ "$JOIN_GROUP" = 1 ]; then need_root "the docker group"; fi
if [ "$WANT_UPDATER" = 1 ]; then need_root "the update helper"; fi
LINK="$(cmd_link)"; LINK_TO="$CS_DIR/app/deploy/cyber-scout"; LINK_DO=0; CMD="bash $LINK_TO"
if [ -L "$LINK" ] && [ "$(readlink "$LINK")" = "$LINK_TO" ]; then CMD="${LINK##*/}"
elif { [ ! -e "$LINK" ] && [ ! -L "$LINK" ]; } || { [ -L "$LINK" ] && [ ! -e "$LINK" ]; }; then      # free, or a dead link of a folder that is gone
  if [ -w "${LINK%/*}" ]; then LINK_DO=1
  elif [ "$OS" = Linux ] && [ -d "${LINK%/*}" ] && { [ "$(id -u)" -eq 0 ] || [ -n "$SUDO" ]; }; then
    LINK_DO=1; need_root "the ${LINK##*/} command"
  fi
  [ "$LINK_DO" = 0 ] || CMD="${LINK##*/}"
fi

lan_ip() {  # this machine's address on its own network
  local i=""
  case "$CS_BIND" in 0.0.0.0|""|"::"|"[::]") ;; *) echo "$CS_BIND"; return;; esac
  if [ "$OS" = Darwin ]; then
    i="$(route -n get default 2>/dev/null | awk '/interface:/ {print $2}' || true)"
    ipconfig getifaddr "${i:-en0}" 2>/dev/null || ipconfig getifaddr en0 2>/dev/null || ipconfig getifaddr en1 2>/dev/null || true
  else
    i="$( (ip -4 route get 1.1.1.1 2>/dev/null | awk '{for(i=1;i<NF;i++) if($i=="src"){print $(i+1); exit}}') || true)"
    [ -n "$i" ] || i="$( (hostname -I 2>/dev/null | awk '{print $1}') || true)"
    echo "$i"
  fi
}
IP="$(lan_ip)"; SRV="http://${IP:-localhost}:$CS_PORT"
recording() {  # the competition whose stream is being recorded right now (the recorder writes its status every ~10 s)
  local f
  for f in "$CS_DIR"/data/events/*/livestream.json; do
    if [ -f "$f" ] && [ -n "$(find "$f" -mmin -2 2>/dev/null)" ] && grep -q '"state": *"recording"' "$f"; then basename "$(dirname "$f")"; return 0; fi
  done
  return 1
}
gpu_text() {
  local i t=""
  if [ "$GPU" = 0 ]; then echo "none used: the CPU tracks (about 20 minutes a match instead of 3-6)"; return; fi
  case "$TRACK" in
    0,1) t="a match on each at the same time: GPU 0 ($(gpu_short 0)) and GPU 1 ($(gpu_short 1))";;
    0|1) t="matches on GPU $TRACK ($(gpu_short "$TRACK"))";;
    *) for i in ${CS_GPU_IDS//,/ }; do t="$t${t:+ and }GPU $i$([ -n "$(gpu_short "$i")" ] && echo " ($(gpu_short "$i"))")"; done
       [ -z "$(env_get PROCESSORS_GPU0)$(env_get PROCESSORS_GPU1)" ] || [ "$TRACK" = none ] || t="$t, plus the extra jobs already set in .env";;
  esac
  echo "$t"
}
echo
bold "The plan"
if [ "$EXISTING" = 1 ]; then
  prose "Folder" "$CS_DIR: the server that is there ($(n_matches "$CS_DIR") matches tracked$(d="$(used_on "$CS_DIR")"; [ -n "$d" ] && echo ", last used $d")). Accounts, notes, results and settings stay."
elif [ "$HAS_DATA" = 1 ]; then prose "Folder" "$CS_DIR: its data/ (accounts, notes, $(n_matches "$CS_DIR") matches) stays, the missing .env is written new"
else prose "Folder" "$CS_DIR (new), $(free_gb "$(near "$CS_DIR")") GB free"; fi
prose "Match video" "$MEDIA$([ -n "$MEDIA_FREE" ] && echo ", $MEDIA_FREE GB free")$({ [ "$EXISTING" = 1 ] && [ -z "$SET_MEDIA" ]; } || is_dir "$MEDIA" || echo " (new folder)")"
[ -z "$MEDIA_NOTE" ] || prose "" "$MEDIA_NOTE"
row "Address" "$SRV"
if [ "$NATIVE" = 1 ]; then prose "Runs" "without Docker, as services of $HOST_USER that start with the machine$([ "$DOWN_FIRST" = 0 ] || echo ". Its Docker containers are removed; what is in data/ stays")"
elif [ "$LEAVE" = native ]; then prose "Runs" "in Docker from now on; its services are removed, what is in data/ stays"; fi
[ -z "$PKG_TEXT" ] || row "Installs" "$PKG_TEXT, from this system's packages"
prose "Tracking" "$(gpu_text)"
if [ -s "$MODEL" ]; then row "Detector" "there already"
elif [ -n "$MODEL_FROM" ]; then prose "Detector" "from $MODEL_FROM"
elif [ -n "$CS_RESTORE" ] || [ "$CODE" = site ]; then row "Detector" "from the $([ "$CODE" = site ] && echo site || echo backup), if it has one"
else prose "Detector" "MISSING: robot.onnx, the file that finds the robots in the video. Nothing on this machine looks like it, and it isn't published anywhere. Everything but tracking works without it."; fi
prose "Code" "$CODE_TEXT"
[ -z "$CS_RESTORE" ] || prose "Restore" "$CS_RESTORE goes into $CS_DIR/data$([ "$HAS_DATA" = 1 ] && echo "; what is there now is kept next to it, not deleted")"
if [ "$UPDATER_HAVE" = 1 ]; then row "Updates" "from the web app, as now"
elif [ "$WANT_UPDATER" = 1 ]; then row "Updates" "from the web app (Admin -> Status)"
else prose "Updates" "$UPDATER_NO"; fi
[ "$JOIN_GROUP" = 0 ] || prose "Docker group" "$HOST_USER joins it (as good as root on this machine)"
[ -z "$ROOT_FOR" ] || prose "Uses sudo for" "$ROOT_FOR"
if [ "$PAUSED" = 1 ]; then
  echo
  warn "Tracking is paused in its .env (PAUSE_PROCESSING=1), and stays paused:"
  warn "no match is tracked until you press Resume processing in the web app, Machines."
fi
GO=y
if REC="$(recording)"; then
  GO=n; echo
  warn "$REC is being recorded right now. When the new version starts, the recording has a gap of about a minute."
fi
echo
if asks; then
  yes_no "Go? This is the last question$([ "$WITH_WORKER" = 1 ] && [ -z "$WORKER_IMAGE" ] && [ "$USE_IMAGES" = 0 ] && { [ "$NATIVE" = 1 ] && echo "; the first download takes a few minutes" || echo "; the first build takes 5-20 minutes"; })" "$GO" \
    || { info "Nothing was changed."; exit 1; }
fi

# ================================================================ do it
[ -z "$ROOT_FOR" ] || keep_sudo
if [ "$JOIN_GROUP" = 1 ]; then
  if run $SUDO usermod -aG docker "$HOST_USER"; then
    info "$HOST_USER is in the docker group now. Your own terminals notice after you sign out and in again; this run keeps using sudo."
  else warn "couldn't add $HOST_USER to the docker group: going on with sudo"; WANT_UPDATER=0; UPDATER_NO="cyber-scout update, on this machine"; fi
fi
native_packages() {
  local own=0
  if have apt-get; then
    # Debian and Ubuntu start nginx right after installing it, on port 80. This server starts its own, so theirs stays off.
    case " ${PKG[*]} " in *" nginx "*) own=1; run $SUDO systemctl mask nginx.service || own=0;; esac
    run $SUDO apt-get update -q || true
    run $SUDO env DEBIAN_FRONTEND=noninteractive apt-get install -y -q --no-install-recommends "${PKG[@]}" || { [ "$own" = 0 ] || run $SUDO systemctl unmask nginx.service; return 1; }
    if [ "$own" = 1 ]; then run $SUDO systemctl unmask nginx.service; run $SUDO systemctl disable nginx.service || true; fi
  elif have pacman; then run $SUDO pacman -S --needed --noconfirm "${PKG[@]}"
  elif have dnf; then run $SUDO dnf install -y "${PKG[@]}"
  else run $SUDO zypper --non-interactive install "${PKG[@]}"; fi
}
if [ "$LINGER" = 1 ]; then
  run $SUDO loginctl enable-linger "$HOST_USER" || die "couldn't let the services of $HOST_USER run without a sign-in: sudo loginctl enable-linger $HOST_USER"
  if [ "$DRY" = 0 ]; then for _ in $(seq 1 20); do [ -S "/run/user/$HOST_UID/systemd/private" ] && break; sleep 0.5; done; fi
fi
if [ "$TAKE_DIR$TAKE_APP$ENV_TAKE" != 000 ] && [ -z "$SUDO" ] && [ "$(id -u)" -ne 0 ]; then
  die "$HOST_USER may not write to $CS_DIR, and there is no sudo here. Use --dir with a folder you can write."
fi
OWNER="$THEIRS"
if [ "$TAKE_DIR" = 1 ]; then run $SUDO mkdir -p "$CS_DIR"; run $SUDO chown "$HOST_UID:$HOST_GID" "$CS_DIR"
elif [ ! -d "$CS_DIR" ]; then run mkdir -p "$CS_DIR"; fi
if [ "$OS" = Darwin ]; then
  case "$CS_DIR" in /Users/*|/Volumes/*|/private/*|/tmp/*) ;;
    *) warn "Docker Desktop only shares /Users, /Volumes, /private and /tmp by default; add $CS_DIR in Settings -> Resources -> File sharing.";; esac
fi
if [ "$ENV_TAKE" = 1 ]; then run $SUDO chown "$HOST_UID:$HOST_GID" "$CS_DIR/.env"; fi
if [ "$TAKE_APP" = 1 ]; then run $SUDO chown -R "$HOST_UID:$HOST_GID" "$CS_DIR/app"; fi
if [ "$NEW_OWNER" = 1 ]; then run $SUDO chown -R "$HOST_UID:$HOST_GID" "$CS_DIR"; fi
if [ "$EXISTING" = 0 ] && [ -e "$CS_DIR/.env" ]; then die "$CS_DIR already holds a server's .env that couldn't be seen before. Run this again: it is used now, and nothing was changed."; fi
echo
bold "Installing into $CS_DIR"
# the build's and start's output goes to install.log (on screen: one status line, and the end of it if a step fails)
LOG=/dev/null
if [ "$DRY" = 0 ]; then
  LOG="$CS_DIR/install.log"
  [ -f "$LOG" ] && [ "$(wc -c <"$LOG" | tr -d ' ')" -gt 5000000 ] && mv -f "$LOG" "$LOG.1"
  { printf '\n######## %s  install.sh\n' "$(date '+%Y-%m-%d %H:%M:%S')"; [ -z "$GPU_NOTES" ] || printf '%s\n' "$GPU_NOTES"; } >>"$LOG"
fi

if [ "${#PKG[@]}" -gt 0 ]; then
  step "installing $PKG_TEXT" native_packages || { log_tail 12; die "couldn't install $PKG_TEXT (full output: $LOG). Install that yourself, then run this again."; }
fi

# ---------------------------------------------------------------- code
GIT_SHA=""
have_ssh_key() { ls "$HOME"/.ssh/id_* >/dev/null 2>&1 || { have ssh-add && ssh-add -l >/dev/null 2>&1; }; }
replace_app() {  # replace_app NEWDIR: swap in a fresh code tree (old one kept as app.prev until the stack is up; a copy made by hand for good)
  trap '' INT HUP TERM                                          # (two renames: both or none)
  if [ "$SWAP" = 1 ]; then run mv "$CS_DIR/app" "$CS_DIR/app.bak-$(stamp)"
  elif [ -e "$CS_DIR/app" ]; then run rm -rf "$CS_DIR/app.prev"; run mv "$CS_DIR/app" "$CS_DIR/app.prev"; fi
  run mv "$1" "$CS_DIR/app"
  trap 'exit 130' INT; trap 'exit 129' HUP; trap 'exit 143' TERM
}
from_tarball() {  # from_tarball PATH|URL
  local src="$1" tmp f top
  tmp="$(mktemp -d "$CS_DIR/.src.XXXXXX" 2>/dev/null || mktemp -d)"; SRC_TMP="$tmp"
  if [[ "$src" =~ ^https?:// ]]; then
    info "downloading $src"
    f="$tmp/src.tar.gz"
    if [ "$DRY" = 1 ]; then run curl -fsSL --retry 3 -o "$f" "$src"; rm -rf "$tmp"; return 0; fi
    curl -fsSL --retry 3 -o "$f" "$src" || { rm -rf "$tmp"; die "couldn't download $src"; }
  else
    f="$src"; [ -f "$f" ] || { rm -rf "$tmp"; need "no such tarball: $f"; return 0; }
  fi
  info "unpacking $(basename "$f")"
  if [ "$DRY" = 1 ]; then run tar -xzf "$f" -C "$tmp/x"; rm -rf "$tmp"; return 0; fi
  mkdir -p "$tmp/x"; tar -xzf "$f" -C "$tmp/x" || { rm -rf "$tmp"; die "couldn't unpack $f"; }
  # GitHub tarballs (and most others) have one top-level folder
  top="$tmp/x"; [ "$(find "$tmp/x" -mindepth 1 -maxdepth 1 | wc -l | tr -d ' ')" = 1 ] && [ -d "$(find "$tmp/x" -mindepth 1 -maxdepth 1)" ] && top="$(find "$tmp/x" -mindepth 1 -maxdepth 1)"
  [ -f "$top/deploy/docker-compose.yml" ] || { rm -rf "$tmp"; die "$f doesn't contain Cyber-Scout (no deploy/docker-compose.yml)"; }
  mv "$top" "$tmp/app"; replace_app "$tmp/app"; rm -rf "$tmp"
}
from_site() {  # the site's newest code, checked against its SHA256SUMS (that catches a broken download; who may publish there is the site's business)
  local d want
  if [ "$DRY" = 1 ]; then run curl -fsSL --retry 3 -O "$CS_SITE/downloads/cyberscout-src.tar.gz"; return 0; fi
  d="$(mktemp -d)"
  curl -fsSL --retry 3 -o "$d/SHA256SUMS" "$CS_SITE/downloads/SHA256SUMS" && curl -fsSL --retry 3 -o "$d/cyberscout-src.tar.gz" "$CS_SITE/downloads/cyberscout-src.tar.gz" \
    || { rm -rf "$d"; die "couldn't reach $CS_SITE, where this server got its code last time. The installed version keeps running. From GitHub instead: --repo $DEFAULT_REPO"; }
  want="$(awk '$2 == "cyberscout-src.tar.gz" {print $1}' "$d/SHA256SUMS")"
  [ -n "$want" ] && [ "$(sum256 "$d/cyberscout-src.tar.gz")" = "$want" ] || { rm -rf "$d"; die "the code from $CS_SITE doesn't match its checksum: not using it"; }
  [ -n "$MODEL_FROM" ] || { CS_MODEL_SHA256="$(awk '$2 == "robot.onnx" {print $1}' "$d/SHA256SUMS")"; [ -z "$CS_MODEL_SHA256" ] || MODEL_FROM="$CS_SITE/downloads/robot.onnx"; }
  GIT_SHA="$(curl -fsSL "$CS_SITE/downloads/VERSION" 2>/dev/null | cut -d' ' -f1 | tr -cd 'A-Za-z0-9' || true)"
  from_tarball "$d/cyberscout-src.tar.gz"; rm -rf "$d"
}
git_clone() {  # git_clone URL DEST   (never asks for a login: the public repo needs none)
  GIT_TERMINAL_PROMPT=0 GIT_ASKPASS=true GIT_SSH_COMMAND="ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new" \
    as_user git -c core.autocrlf=false clone --quiet --depth 1 --branch "$CS_BRANCH" "$1" "$2"
}
if [ "$CODE" = source ]; then
  info "copying the code from $CS_SOURCE"
  run mkdir -p "$CS_DIR/app"
  if [ "$DRY" = 1 ]; then run tar -C "$CS_SOURCE" -cf - . "| tar -C $CS_DIR/app -xf -"
  else
    tar -C "$CS_SOURCE" --exclude=.git --exclude=.venv --exclude=.work --exclude=./data --exclude=node_modules \
        --exclude='__pycache__' --exclude=.env --exclude='*.key' --exclude=.roboflow_key -cf - . | tar -C "$CS_DIR/app" -xf -
  fi
  [ -d "$CS_SOURCE/.git" ] && GIT_SHA="$(git -C "$CS_SOURCE" rev-parse --short HEAD 2>/dev/null || true)"
elif [ "$CODE" = tarball ]; then
  from_tarball "$CS_TARBALL"
elif [ "$CODE" = site ]; then
  info "downloading the newest code from $CS_SITE"
  from_site
elif [ "$CODE" = keep ]; then
  info "the code stays as it is"
elif [ "$CODE" = fetch ]; then
  info "updating the code (git fetch, branch $CS_BRANCH)"
  [ -z "$(as_user git -C "$CS_DIR/app" status --porcelain --untracked-files=no 2>/dev/null)" ] \
    || need "$CS_DIR/app has local changes that an update would overwrite (git -C $CS_DIR/app status); commit/stash them or move them away"
  export GIT_TERMINAL_PROMPT=0 GIT_SSH_COMMAND="ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new"
  run as_user git -C "$CS_DIR/app" fetch --quiet origin "$CS_BRANCH" \
    || need "git fetch failed (network? access to the repo?). The installed version keeps running."
  run as_user git -C "$CS_DIR/app" checkout --quiet -B "$CS_BRANCH" FETCH_HEAD
else
  slug="$(gh_slug "$CS_REPO")"
  if have git; then
    info "downloading the code: git clone $CS_REPO ($CS_BRANCH)"
    tmp="$CS_DIR/.app.new"
    if [ "$DRY" = 1 ]; then
      [ "$SWAP" = 0 ] || run mv "$CS_DIR/app" "$CS_DIR/app.bak-$(stamp)"
      run git clone --depth 1 --branch "$CS_BRANCH" "$CS_REPO" "$CS_DIR/app"
    else
      rm -rf "$tmp"
      if ! git_clone "$CS_REPO" "$tmp" 2>/dev/null; then
        rm -rf "$tmp"
        if [ -n "$slug" ] && [[ "$CS_REPO" =~ ^https:// ]] && have_ssh_key; then
          info "https clone failed (private repo?); trying SSH with your key: git@github.com:$slug.git"
          git_clone "git@github.com:$slug.git" "$tmp" || { rm -rf "$tmp"; die "couldn't clone $CS_REPO over https or SSH. Check the URL/branch and your GitHub access (ssh -T git@github.com)."; }
        else
          die "couldn't clone $CS_REPO ($CS_BRANCH). Is this machine online? From a laptop that has the code, 'bash deploy/push.sh user@this-machine' needs only ssh.$([ "$CS_REPO" = "$DEFAULT_REPO" ] || echo " A private repo needs an SSH key: --repo git@github.com:OWNER/REPO.git")"
        fi
      fi
      as_user git -C "$tmp" config core.autocrlf false
      replace_app "$tmp"
    fi
  elif [ -n "$slug" ]; then
    info "git isn't installed: downloading a tarball of $slug ($CS_BRANCH) instead (updates work the same way)"
    from_tarball "https://codeload.github.com/$slug/tar.gz/refs/heads/$CS_BRANCH"
  else
    need "git is required for $CS_REPO (Debian/Ubuntu: sudo apt install git; macOS: xcode-select --install)"
  fi
fi
if [ -z "$GIT_SHA" ] && [ -d "$CS_DIR/app/.git" ] && [ "$DRY" = 0 ]; then
  GIT_SHA="$(git -C "$CS_DIR/app" rev-parse --short HEAD 2>/dev/null || true)"
fi
[ -n "$GIT_SHA" ] || GIT_SHA="${CS_VERSION:-}"                  # (push.sh and get.sh know it)
[ -n "$GIT_SHA" ] || [ "$CODE" != keep ] || GIT_SHA="$(conf_get VERSION)"
[ -n "$GIT_SHA" ] && info "code version $GIT_SHA"
if [ "$DRY" = 0 ] && [ ! -f "$CS_DIR/app/deploy/docker-compose.yml" ]; then die "$CS_DIR/app has no deploy/docker-compose.yml"; fi
for f in docker-compose.yml docker-compose.cpu.yml; do
  [ "$NATIVE" = 0 ] || continue
  if [ "$DRY" = 1 ]; then run cp "$CS_DIR/app/deploy/$f" "$CS_DIR/$f"; continue; fi
  if [ -f "$CS_DIR/$f" ] && ! cmp -s "$CS_DIR/app/deploy/$f" "$CS_DIR/$f"; then
    bak="$f.bak-$(stamp)"; cp -p "$CS_DIR/$f" "$CS_DIR/$bak"; info "previous $f saved as $bak"
  fi
  put "$CS_DIR/$f" < "$CS_DIR/app/deploy/$f"
done

# where it came from: `cyber-scout update`, a re-run and the updater use it (read as text, never run)
case "$CODE" in fetch|clone) src=git;; tarball) src=tarball; [ -z "$CS_SITE" ] || src=site; [ -z "$CS_PUSH" ] || src=push;; keep) src="$FROM";; *) src="$CODE";; esac
conf="# How this Cyber-Scout was installed (written by install.sh). 'cyber-scout update' gets new code from the same place.
SOURCE=$src
MODE=$([ "$NATIVE" = 1 ] && echo native || echo docker)
SITE=$([ "$src" = site ] && echo "$CS_SITE")
REPO=$([ "$src" = git ] && echo "$CS_REPO")
BRANCH=$([ "$src" = git ] && echo "$CS_BRANCH")
TARBALL=$([ "$src" = tarball ] && echo "$CS_TARBALL")
VERSION=${GIT_SHA:-$(conf_get VERSION)}
INSTALLED_AT=$(date '+%Y-%m-%d %H:%M:%S')
# the disk match video is on: 'cyber-scout doctor' says when it isn't there
MEDIA_MOUNT=$(mount_of "$MEDIA")"
if [ "$DRY" = 1 ]; then printf '  %s[dry-run] write %s/install.conf (SOURCE=%s)%s\n' "$D" "$CS_DIR" "$src" "$N"
else put "$CS_DIR/install.conf" <<<"$conf"; fi

# ---------------------------------------------------------------- .env (infrastructure only; app settings live in the app)
# No secrets are needed here: the api creates the one-time setup code itself and stores everything else in data/.
CPU_FILES="docker-compose.yml:docker-compose.cpu.yml"
detect_tz() {
  local t=""
  t="$(cat /etc/timezone 2>/dev/null || true)"
  [ -n "$t" ] || t="$( (timedatectl show -p Timezone --value 2>/dev/null) || true)"
  [ -n "$t" ] || t="$(readlink /etc/localtime 2>/dev/null | sed -n 's#.*zoneinfo/##p' || true)"
  echo "${t:-UTC}"
}
set_env() {  # set_env KEY VALUE: replace or append one line, keep everything else
  if [ "$DRY" = 1 ]; then printf '  %s[dry-run] .env: %s=%s%s\n' "$D" "$1" "$2" "$N"; return; fi
  ENV_TEXT="$(awk -v k="$1" -v v="$2" 'BEGIN{FS="="} $1==k {if (!d) print k "=" v; d=1; next} {print} END {if (!d) print k "=" v}' <<<"$ENV_TEXT")"
  put "$CS_DIR/.env" <<<"$ENV_TEXT"
}
del_env() {
  if [ "$DRY" = 1 ]; then printf '  %s[dry-run] .env: remove %s%s\n' "$D" "$1" "$N"; return; fi
  ENV_TEXT="$(grep -vE "^$1=" <<<"$ENV_TEXT" || true)"; put "$CS_DIR/.env" <<<"$ENV_TEXT"
}
if [ "$EXISTING" = 0 ]; then
  info "writing .env"
  envtext="$(
    echo "# Cyber-Scout infrastructure settings (written by install.sh; re-running it keeps your edits)."
    echo "# App settings (TBA key, team, events, GPU options, accounts) live in the web app. See env.example."
    echo "CS_PREFIX=$CS_PREFIX"
    echo "WEB_PORT=$CS_PORT"
    echo "# publish the web port on this address only (e.g. a LAN or Tailscale IP); 0.0.0.0 = all"
    echo "WEB_BIND=$CS_BIND"
    echo "# files in ./data are owned by this host user"
    echo "PUID=$HOST_UID"
    echo "PGID=$HOST_GID"
    echo "TZ=$(detect_tz)"
    echo "# match videos and recordings; move them later with: cyber-scout move-media DIR"
    echo "MEDIA_DIR=$SET_MEDIA"
    echo "YT_FORCE_IPV4=1"
    if [ "$GPU" = 1 ]; then
      echo "GPU_IDS=$CS_GPU_IDS"
      if [ "$GPU_DRV" = cdi ]; then
        echo "# this card works in containers only through CDI here (the NVIDIA hook fails): pass GPUs by CDI name"
        echo "GPU_DRIVER=cdi"
      fi
    elif [ "$NATIVE" = 1 ]; then echo "# no usable NVIDIA GPU: track on the CPU"; echo "FORCE_CPU=1"
    else echo "# no usable NVIDIA GPU: CPU-only override"; echo "COMPOSE_FILE=$CPU_FILES"; fi
    [ -n "$PLATFORM" ] && echo "DOCKER_DEFAULT_PLATFORM=$PLATFORM"
    true
  )"
  ENV_TEXT="$envtext"
  if [ "$DRY" = 1 ]; then printf '%s\n' "$envtext" | sed "s/^/  ${D}[dry-run] .env: /;s/\$/${N}/"
  else (umask 077; put "$CS_DIR/.env" <<<"$envtext"); fi
else
  info "keeping .env (updating only what this run changes)"
  [ -n "$SET_PORT" ] && [ "$(env_get WEB_PORT)" != "$CS_PORT" ] && set_env WEB_PORT "$CS_PORT"
  [ -n "$SET_BIND" ] && [ "$(env_get WEB_BIND)" != "$CS_BIND" ] && set_env WEB_BIND "$CS_BIND"
  [ -n "$SET_PREFIX" ] && [ "$(env_get CS_PREFIX)" != "$CS_PREFIX" ] && set_env CS_PREFIX "$CS_PREFIX"
  if [ "$GPU" = 1 ]; then
    { [ -n "$SET_GPU_IDS" ] || [ -z "$(env_get GPU_IDS)" ]; } && [ "$(env_get GPU_IDS)" != "$CS_GPU_IDS" ] && set_env GPU_IDS "$CS_GPU_IDS"
    if [ "$GPU_TESTED" = 1 ] && [ "$GPU_DRV" != "$ENV_DRV" ]; then  # the way the chosen card was passed in its test
      if [ "$GPU_DRV" = cdi ]; then set_env GPU_DRIVER cdi; info "GPU_DRIVER=cdi in .env (the card works only through CDI here)"
      else del_env GPU_DRIVER; info "removed GPU_DRIVER from .env (the card works without CDI)"; fi
    fi
    if cpu_env; then
      if [ "$MODE_CPU" = gpu ]; then del_env COMPOSE_FILE; del_env FORCE_CPU; info "switched .env to GPU mode"
      else info "GPU available, but .env is CPU-only; re-run with --gpu to switch"; fi
    fi
  elif [ "$NATIVE" = 1 ]; then
    cpu_env || { set_env FORCE_CPU 1; info "no card is used: FORCE_CPU=1 in .env"; }
  elif ! grep -q docker-compose.cpu.yml < <(env_get COMPOSE_FILE); then
    set_env COMPOSE_FILE "$CPU_FILES"; info "added the CPU-only override to .env"
  fi
  [ -n "$PLATFORM" ] && [ -z "$(env_get DOCKER_DEFAULT_PLATFORM)" ] && set_env DOCKER_DEFAULT_PLATFORM "$PLATFORM"
  [ -n "$SET_MEDIA" ] && [ "$SET_MEDIA" != "$OWN_MEDIA" ] && set_env MEDIA_DIR "$SET_MEDIA"
  if [ "$NEW_OWNER" = 1 ]; then set_env PUID "$HOST_UID"; set_env PGID "$HOST_GID"; fi
fi
# the cards: how each one has to be passed (so the extra jobs also work when they are switched on in the app later)
if [ "$GPU_TESTED" = 1 ] && [ "$GPU" = 1 ] && [ "$NATIVE" = 0 ]; then
  for i in 0 1; do
    way="$(card_way "$i")"
    if [ -n "$way" ]; then set_env "PROCESSOR_GPU${i}_DRIVER" "${way% *}"; set_env "PROCESSOR_GPU${i}_ID" "${way#* }"; fi
  done
fi
if [ -n "$TRACK" ]; then
  for i in 0 1; do
    n=0; [[ ",$TRACK," == *",$i,"* ]] && n=1
    set_env "PROCESSORS_GPU$i" "$n"
  done
fi
# a small disk for video: the recorder's defaults (60 GB a stream, 30 GB kept free) would fill it or never record
if [ -n "$SET_MEDIA" ] && [ -n "$MEDIA_FREE" ] && [ "$MEDIA_FREE" -lt 90 ] && [ -z "$(env_get LIVE_BUDGET_GB)$(env_get LIVE_MIN_FREE_GB)" ]; then
  room="$MEDIA_FREE"; [ "$(mount_of "$MEDIA")" != "$(mount_of "${DROOT:-$CS_DIR}")" ] || room=$((room - NEED_GB))
  budget=$((room / 2)); [ "$budget" -ge 5 ] || budget=5
  keepfree=$((room / 6)); [ "$keepfree" -ge 5 ] || keepfree=5
  set_env LIVE_BUDGET_GB "$budget"; set_env LIVE_MIN_FREE_GB "$keepfree"
  info "only $MEDIA_FREE GB free for video: the recorder keeps the last $budget GB of a stream (about $((budget / 2)) hours) and leaves $keepfree GB free"
  info "(LIVE_BUDGET_GB / LIVE_MIN_FREE_GB in .env). For whole competitions use a bigger disk: $CMD move-media DIR"
fi
[ "$DRY" = 1 ] || chmod 600 "$CS_DIR/.env"

# ---------------------------------------------------------------- data folder + robot detector
dirs=("$CS_DIR/data/models" "$CS_DIR/data/downloads" "$CS_DIR/data/site/api" "$CS_DIR/data/config")
DSU=()      # data/ can belong to another account (PUID): as that one, never as root, because the containers can put links in there
if [ "$DRY" = 1 ]; then run mkdir -p "${dirs[@]}"
elif ! mkdir -p "${dirs[@]}" 2>/dev/null || [ ! -w "$CS_DIR/data/downloads" ] || [ ! -w "$CS_DIR/data/models" ]; then
  [ -n "$SUDO" ] || die "$HOST_USER may not write to $CS_DIR/data, and there is no sudo here. Run this as the user it belongs to."
  DSU=(sudo -u "#$RUN_UID")
  "${DSU[@]}" mkdir -p "${dirs[@]}" || die "couldn't make the folders in $CS_DIR/data. It should belong to user $RUN_UID (PUID in .env): sudo chown $RUN_UID:$RUN_GID $CS_DIR/data"
fi
make_media() {  # the video folder, writable by the user the containers run as (Docker would make a missing one as root)
  local new="$MEDIA" s="" p
  if ! is_dir "$MEDIA"; then
    while [ ! -d "$(dirname "$new")" ]; do new="$(dirname "$new")"; done      # the first folder that has to be made
    if [ "$TAKE_MEDIA" = 1 ]; then s="$SUDO"; fi
    run $s mkdir -p "$MEDIA" || die "couldn't make the video folder $MEDIA"
    if [ -n "$s" ] || [ "$(id -u)" -eq 0 ]; then run $s chown -R "$RUN_UID:$RUN_GID" "$new"; fi
  elif [ "$TAKE_MEDIA" = 1 ]; then                                            # ours inside a folder that may hold more than ours
    run $SUDO chown "$RUN_UID:$RUN_GID" "$MEDIA"
    if [ "$NEW_OWNER" = 1 ]; then
      for p in "$MEDIA"/live "$MEDIA"/20[0-9][0-9][a-z]*; do [ ! -d "$p" ] || run $SUDO chown -R "$RUN_UID:$RUN_GID" "$p"; done
    fi
  fi
}
make_media
if [ "$(id -u)" -eq 0 ] && [ "$HOST_UID" != 0 ]; then  # running under sudo: hand the folder to the invoking user
  run chown "$HOST_UID:$HOST_GID" "$CS_DIR" "$CS_DIR/.env" "$CS_DIR/install.conf" "$CS_DIR"/docker-compose*.yml "$CS_DIR/install.log" "$CS_DIR/data" \
      "$CS_DIR/data/models" "$CS_DIR/data/downloads" "$CS_DIR/data/site" "$CS_DIR/data/site/api" "$CS_DIR/data/config"
  run chown -R "$HOST_UID:$HOST_GID" "$CS_DIR/app"
fi
if [ ! -s "$MODEL" ]; then
  if [ -n "$MODEL_FROM" ]; then
    got=0
    if [[ "$MODEL_FROM" =~ ^https?:// ]]; then
      info "downloading the robot detector"
      if run "${DSU[@]+"${DSU[@]}"}" curl -fsSL --retry 3 -o "$MODEL.part" "$MODEL_FROM"; then got=1
      else warn "couldn't download the detector from $MODEL_FROM"; fi
    elif [ -f "$MODEL_FROM" ] || [ "$DRY" = 1 ]; then
      info "copying the robot detector from $MODEL_FROM"
      if [ "${#DSU[@]}" = 0 ]; then run cp "$MODEL_FROM" "$MODEL.part" && got=1; else "${DSU[@]}" tee "$MODEL.part" < "$MODEL_FROM" >/dev/null && got=1; fi
    else warn "--model: no such file: $MODEL_FROM"; fi
    if [ "$got" = 1 ] && [ -n "$CS_MODEL_SHA256" ] && [ "$DRY" = 0 ]; then
      sum="$(sum256 "$MODEL.part")"
      if [ "$(echo "$sum" | tr 'A-F' 'a-f')" != "$(echo "$CS_MODEL_SHA256" | tr 'A-F' 'a-f')" ]; then
        got=0; warn "the detector's SHA-256 ($sum) doesn't match --model-sha256: not using it"
      else info "SHA-256 checked"; fi
    fi
    if [ "$got" = 1 ]; then run "${DSU[@]+"${DSU[@]}"}" mv "$MODEL.part" "$MODEL"; else "${DSU[@]+"${DSU[@]}"}" rm -f "$MODEL.part"; fi
  fi
  if [ ! -s "$MODEL" ] && [ -z "$CS_RESTORE" ] && { [ "$DRY" = 0 ] || [ -z "$MODEL_FROM" ]; }; then
    warn "No robot detector yet. Everything but tracking works without it."
  fi
else
  info "robot detector: $MODEL"
fi

# ---------------------------------------------------------------- the Client for laptops, handed out by this server at /downloads/
DLS="$CS_DIR/app/deploy/client-downloads.sh"; CLIENTS=0; NO_CLIENT="none came with this install"
if [ "$DRY" = 1 ]; then run bash "$DLS" --out "$CS_DIR/data/downloads"
elif [ -f "$DLS" ]; then
  from=()
  if [ -n "$CS_PUSH" ]; then from=(--from "$CS_PUSH"); NO_CLIENT="there is none in client/dist on the laptop that sent this"
  elif [[ "$CS_SITE" =~ $SITE_RE ]]; then from=(--from "$CS_SITE/downloads")
  elif [ -n "$(gh_slug "$CS_REPO")" ] && [ "$CODE" != keep ]; then from=(--from "https://github.com/$(gh_slug "$CS_REPO")/releases/latest/download"); fi
  case "${from[1]:-}" in http*) NO_CLIENT="none is published at ${from[1]}";; esac
  dl=(as_user); [ "${#DSU[@]}" = 0 ] || dl=("${DSU[@]}")
  if "${dl[@]}" bash "$DLS" --out "$CS_DIR/data/downloads" --version "$GIT_SHA" "${from[@]+"${from[@]}"}" >>"$LOG" 2>&1; then
    CLIENTS=1; info "the Client for laptops is ready to hand out (/downloads/)"
  else info "no Client program for laptops: $NO_CLIENT"; fi
fi

# ---------------------------------------------------------------- build + start
BUILD=""
ALL="worker recorder api web"
for s in ${SERVICES:-$ALL}; do
  [ "$USE_IMAGES" = 1 ] && continue
  case "$s" in worker|recorder) [ -n "$WORKER_IMAGE" ] && continue;; esac
  BUILD="$BUILD $s"
done
if [ -n "$WORKER_IMAGE" ] && [ "$WITH_WORKER" = 1 ]; then
  [ "$DOCKER_OK" != 1 ] || dk image inspect "$WORKER_IMAGE" >/dev/null 2>&1 || [ "$DRY" = 1 ] || die "--worker-image: no image $WORKER_IMAGE"
  if [ "$WORKER_IMAGE" != "$CS_PREFIX-worker:latest" ]; then
    info "using the existing worker image $WORKER_IMAGE (no worker build)"
    run "${DOCKER[@]}" tag "$WORKER_IMAGE" "$CS_PREFIX-worker:latest"
  fi
fi
if [ "$USE_IMAGES" = 1 ] && [ "$DOCKER_OK" = 1 ] && [ "$DRY" = 0 ]; then
  for s in ${SERVICES:-$ALL}; do
    img="$CS_PREFIX-$s:latest"; [ "$s" = recorder ] && img="$CS_PREFIX-worker:latest"
    dk image inspect "$img" >/dev/null 2>&1 || die "--use-images: image $img doesn't exist (build it: drop --use-images)"
  done
fi
if [ "$WITH_WORKER" = 0 ]; then
  info "starting only: $SERVICES (no worker: matches aren't processed; $([ "$NATIVE" = 1 ] && echo "run this again without --no-worker to add it" || echo "a plain 'docker compose up -d' starts everything"))"
fi
# shellcheck disable=SC2086  # word splitting of the service lists is intended
if [ -n "$BUILD" ]; then
  # recorder and the processor services run the worker's image: build it once (compose would build it per service)
  B_LIST=""
  for s in $BUILD; do [ "$s" = recorder ] && s=worker; case " $B_LIST " in *" $s "*) ;; *) B_LIST="$B_LIST $s";; esac; done
  echo
  bold "Building"
  if [ "$NATIVE" = 1 ]; then info "Python and its packages go into $CS_DIR/native$([ "$GPU" = 0 ] || [ "$WITH_WORKER" = 0 ] || echo " (about 1.8 GB to download the first time)"). The output goes to $LOG."
  else info "The first build takes a few minutes$([ "$WITH_WORKER" = 1 ] && [ -z "$WORKER_IMAGE" ] && echo " (the worker image is ~3.5 GB)"). Its output goes to $LOG."; fi
  if [ "$DRY" = 0 ] && [ "$NATIVE" = 0 ] && ! dk buildx version >/dev/null 2>&1; then
    info "${D}(Docker's buildx plugin isn't installed, so Docker uses its classic builder: it works, just slower."
    info " For faster builds install docker-buildx / docker-buildx-plugin from your distribution.)$N"
  fi
  if ! step "building$B_LIST" dc build $B_LIST; then
    log_tail 20
    die "The build failed (full output: $LOG). Nothing was started$([ "$EXISTING" = 1 ] && echo "; the installed version keeps running")."
  fi
fi
# ---------------------------------------------------------------- a backup to put in (the server stands still from here to the start)
if [ -n "$CS_RESTORE" ]; then
  if [ "$DRY" = 1 ]; then run bash "$CS_DIR/app/deploy/cyber-scout" --dir "$CS_DIR" restore "$CS_RESTORE" --yes --no-start
  else
    if [ "$DOCKER_OK$NATIVE" != 00 ] && [ "$SAME_STACK" = 1 ]; then HALTED=1; step "stopping the server for the restore" dc stop || die "couldn't stop the server, so the backup wasn't put in"; fi
    bash "$CS_DIR/app/deploy/cyber-scout" --dir "$CS_DIR" restore "$CS_RESTORE" --yes --no-start \
      || die "the backup wasn't put in (see above)$([ "$HALTED" = 1 ] && echo ": the server goes on with what it had" || echo "; nothing was started")"
  fi
fi

echo
bold "Starting"
DSUDO=""; [ "$DOCKER_SUDO" = 1 ] && DSUDO="sudo "
UP_FAIL=0; DOWN=""; WHY=""; FIX=""
up_why() {  # WHY + FIX for a failed `compose up`, from the last step's output in the log
  local t
  t="$(log_step)"
  case "$t" in
    *"failed to add device rules"*|*"device filter program"*)
      WHY="Docker couldn't pass GPU $CS_GPU_IDS into the container: the NVIDIA hook can't add its device rules on this kernel."
      FIX="Re-run the installer: it tests each card and offers the ones that work (or CDI). Or re-run with --cpu.";;
    *"CDI device injection failed"*|*"unresolvable CDI devices"*)
      WHY="Docker couldn't pass GPU $CS_GPU_IDS through CDI: its device list is missing or out of date."
      FIX="Re-run the installer (it offers to refresh the list), or: sudo nvidia-ctk cdi generate --output=$(cdi_spec)";;
    *"could not select device driver"*)
      WHY="Docker has no NVIDIA runtime, so it can't pass the GPU."
      FIX="sudo nvidia-ctk runtime configure --runtime=docker && sudo systemctl restart docker, then re-run (or --cpu)";;
    *"port is already allocated"*|*"ddress already in use"*)
      WHY="Port $CS_PORT is taken by something else."; FIX="Re-run with --port N.";;
    *"is already in use by container"*)
      WHY="A container with one of these names already exists (another install?). It was left alone."
      FIX="${DSUDO}docker ps -a shows it; a second copy needs --prefix NAME and another --port.";;
    *"no space left on device"*)
      WHY="The disk is full."; FIX="Free some space (docker image ls, docker image rm <unused>), then re-run.";;
    *) WHY="$(printf '%s\n' "$t" | grep -i -E 'error|failed' | tail -n 1 | cut -c1-200 || true)"
       FIX="$CMD doctor, and the end of $LOG";;
  esac
}
not_running() {  # the asked-for services that aren't running, "a, b"
  local up s out=""
  up=" $(dc ps --status running --format '{{.Service}}' 2>/dev/null | tr '\n' ' ' || true) "
  for s in ${SERVICES:-$ALL}; do case "$up" in *" $s "*) ;; *) out="$out${out:+, }$s";; esac; done
  echo "$out"
}
if [ "$DOWN_FIRST" = 1 ]; then                                  # Docker until now: its containers (and its update helper) go, data/ stays
  if [ "$UNIT_OF" = "$(real "$CS_DIR")" ]; then
    up=(bash "$CS_DIR/app/deploy/updater/install-updater.sh" --stack "$CS_DIR" --uninstall --yes)
    if [ "${UNIT#"$HOME"/}" = "$UNIT" ]; then run $SUDO "${up[@]}" >>"$LOG" 2>&1 || warn "couldn't remove the update helper"; else run "${up[@]}" --user >>"$LOG" 2>&1 || warn "couldn't remove the update helper"; fi
  fi
  ( NATIVE=0; step "removing its Docker containers" dc down --remove-orphans ) || die "couldn't remove the Docker containers, so nothing else was started: both would work on the same data"
elif [ "$LEAVE" = native ]; then
  ( NATIVE=1; step "removing its services" dc down ) || die "couldn't stop the services that run without Docker, so nothing else was started: both would work on the same data"
fi
if [ "$NATIVE" = 1 ] && [ "$DRY" = 0 ]; then
  for f in docker-compose.yml docker-compose.cpu.yml; do [ ! -f "$CS_DIR/$f" ] || mv "$CS_DIR/$f" "$CS_DIR/$f.bak-$(stamp)"; done      # (nobody starts them by mistake)
fi
# shellcheck disable=SC2086
step "starting the $([ "$NATIVE" = 1 ] && echo services || echo containers)" dc up -d --no-build $SERVICES || UP_FAIL=1
HALTED=0
if [ "$UP_FAIL" = 1 ]; then
  up_why
  log_tail 6
  # compose stops at the first error: start the others one by one (the site, setup and scouting work without the worker)
  printf '\n=== %s  starting the others one by one\n' "$(date '+%H:%M:%S')" >>"$LOG"
  for s in $(not_running | tr -d ','); do dc up -d --no-build "$s" >>"$LOG" 2>&1 || true; done
  DOWN="$(not_running)"
fi

HOST="$CS_BIND"; case "$HOST" in ""|0.0.0.0|"::"|"[::]") HOST=127.0.0.1;; esac
BASE="http://$HOST:$CS_PORT"
OK=0
if [ "$DRY" = 1 ]; then OK=1; run curl -fsS "$BASE/app/v1/health"
else
  case ", $DOWN, " in
    *", api, "*|*", web, "*) ;;                                   # the site itself didn't start: nothing to wait for
    *) t0=$SECONDS
       for _ in $(seq 1 90); do
         [ "$TTY" = 1 ] && printf '\r\033[K  waiting for the app to answer on %s  %s' "$BASE" "$(mmss $((SECONDS - t0)))"
         if grep -q '"ok": *true' < <(curl -fsS --max-time 5 "$BASE/app/v1/health" 2>/dev/null) \
            && curl -fsS --max-time 5 -o /dev/null "$BASE/" 2>/dev/null; then OK=1; break; fi
         sleep 2
       done
       [ "$TTY" = 1 ] && printf '\r\033[K'
       if [ "$OK" = 1 ]; then printf '  the app answers on %s %sdone%s\n' "$BASE" "$G" "$N"
       else warn "the app didn't answer on $BASE within 3 minutes"; fi;;
  esac
fi
if [ "$NATIVE" = 1 ] && [ "$GPU" = 1 ] && [ "$WITH_WORKER" = 1 ] && [ "$OK" = 1 ] && [ "$DRY" = 0 ]; then
  for s in $([ "$TRACK" = 0,1 ] && echo processor-gpu0 processor-gpu1 || echo worker); do
    if w="$(dc card "$s" 2>&1)"; then info "tried the graphics card: $w"
    else warn "The graphics card doesn't work for tracking, so matches would be tracked on the CPU: $(tail -n 1 <<<"$w" | cut -c1-200)"; fi
  done
fi
# the previous code (app.prev) goes only once everything runs
[ "$OK" = 1 ] && [ "$UP_FAIL" = 0 ] && run rm -rf "$CS_DIR/app.prev"

# ---------------------------------------------------------------- the cyber-scout command
if [ "$LINK_DO" = 1 ]; then
  s=""; [ -w "${LINK%/*}" ] || s="$SUDO"
  if run $s ln -sfn "$LINK_TO" "$LINK"; then :; else CMD="bash $LINK_TO"; warn "couldn't make the ${LINK##*/} command; it works as: $CMD"; fi
fi

# ---------------------------------------------------------------- the setup code (made by the api on its first start)
CODEF="$CS_DIR/data/setup-code.txt"
CODE=""
if [ "$DRY" = 0 ]; then
  for _ in $(seq 1 10); do
    CODE="$(cat "$CODEF" 2>/dev/null || true)"; [ -n "$CODE" ] && break
    [ -e "$CODEF" ] || { [ "$OK" = 1 ] && break; }; sleep 1
  done
fi
TS=""; [ "$CS_BIND" = 0.0.0.0 ] && have tailscale && TS="$(tailscale ip -4 2>/dev/null | head -1 || true)"

# ---------------------------------------------------------------- one-click updates
UPD="$CS_DIR/app/deploy/updater/install-updater.sh"
if [ "$UPDATER_HAVE" = 1 ] && [ -f "$CS_DIR/updater/cs-updater.py" ] && ! cmp -s "$CS_DIR/app/deploy/updater/cs-updater.py" "$CS_DIR/updater/cs-updater.py"; then
  run as_user cp "$CS_DIR/app/deploy/updater/cs-updater.py" "$CS_DIR/updater/cs-updater.py" && info "the update helper is up to date too"
fi
if [ "$WANT_UPDATER" = 1 ]; then
  u=(bash "$UPD" --stack "$CS_DIR" --yes); pre=(env "CS_UPD_SITE=$([ "$src" = site ] && echo "$CS_SITE" || true)" "CS_UPD_REMOTE=$CS_REPO" "CS_UPD_BRANCH=$CS_BRANCH")
  ok=0
  if [ "$DRY" = 1 ]; then run $SUDO "${pre[@]}" "${u[@]}"; ok=1
  elif [ "$(id -u)" -eq 0 ] || [ -n "$SUDO" ]; then
    $SUDO "${pre[@]}" "${u[@]}" >>"$LOG" 2>&1 && ok=1
  else "${pre[@]}" "${u[@]}" --user >>"$LOG" 2>&1 && ok=1; fi
  if [ "$ok" = 1 ]; then UPDATER_HAVE=1; info "updating from the web app is ready (Admin -> Status)"
  else
    warn "the update helper wasn't installed: $(sed $'s/\033\\[[0-9;]*m//g' "$LOG" | sed -n 's/^x //p' | tail -n 1)"
    info "later: sudo $UPD --stack $CS_DIR   (until then: $CMD update)"
  fi
fi

# ---------------------------------------------------------------- the end block (printed last, so it stays on screen)
UTF=0; case "${LC_ALL:-${LC_CTYPE:-${LANG:-}}} $(locale charmap 2>/dev/null || true)" in *[Uu][Tt][Ff]-8*|*[Uu][Tt][Ff]8*) UTF=1;; esac
HRW=$((COLS - 4)); [ "$HRW" -le 76 ] || HRW=76
hr() { local c="=" i; [ "$UTF" = 1 ] && c="━"; printf '  %s' "$C"; for ((i = 0; i < HRW; i++)); do printf '%s' "$c" || :; done; printf '%s\n' "$N" || :; }
LINK_URL="$SRV"; [ -z "$CODE" ] || LINK_URL="$SRV/#/setup?code=$CODE"      # (what follows # never leaves the browser)
if [ "$CS_BIND" = 127.0.0.1 ]; then HERE_ONLY="   (on this machine only: --bind 127.0.0.1)"; else HERE_ONLY=""; fi
echo
bold "Good to know"
row "Is it well?" "$CMD status     (what is wrong and how to fix it: $CMD doctor)"
row "Backup" "$CMD backup     (accounts, notes, results in one file; before every competition)"
if [ "$UPDATER_HAVE" = 1 ]; then row "Update" "Admin -> Status in the web app, or $CMD update"
elif [ "$src" = push ]; then row "Update" "on the laptop: bash deploy/push.sh $HOST_USER@${IP:-this-server}"
else row "Update" "$CMD update"; fi
row "Logs" "$CMD logs worker"
[ "$DRY" = 1 ] || row "This install" "$LOG"
[ "$CS_BIND" = 127.0.0.1 ] || prose "Phones" "open the address in the browser and add it to the home screen. Working without a network needs the Client on a laptop, or an https address (deploy/README.md)."

echo; echo
hr
echo
ok_mark="+"; [ "$UTF" = 1 ] && ok_mark="✓"
if [ "$DRY" = 1 ]; then printf '  %s(dry run) Cyber-Scout would now be running%s\n' "$B" "$N"
elif [ "$OK" = 1 ] && [ "$UP_FAIL" = 0 ]; then printf '  %s%s%s Cyber-Scout is running%s\n' "$G" "$B" "$ok_mark" "$N"
elif [ "$OK" = 1 ]; then printf '  %s%s! Cyber-Scout is running, but %s didn'"'"'t start%s\n' "$Y" "$B" "${DOWN:-a service}" "$N"
else printf '  %s%sx Cyber-Scout didn'"'"'t come up%s\n' "$R" "$B" "$N"; fi
if [ "$UP_FAIL" = 1 ]; then
  echo
  prose "Problem" "${WHY:-not everything started}"
  prose "Fix" "$FIX"
fi
if [ "$OK" = 0 ] && [ "$DRY" = 0 ]; then
  echo
  row "Look at" "$CMD doctor"
fi
echo
row "Open this" "$G$B$LINK_URL$N$HERE_ONLY"
if [ -n "$CODE" ] && [ -z "$HERE_ONLY" ] && [ "$TTY" = 1 ] && [ "$UTF" = 1 ] && have qrencode; then
  echo
  qrencode -t ANSIUTF8 -m 2 "$LINK_URL" 2>/dev/null | sed 's/^/                  /' || true
  row "" "or point a phone's camera at it"
  echo
fi
[ -z "$TS" ] || row "" "http://$TS:$CS_PORT   (over Tailscale)"
if [ -n "$CODE" ]; then
  row "" "It makes your admin account and walks you through the rest. Setup code, if it asks: $B$CODE$N"
  echo
  row "Then" "Admin -> Teammates: invite people. Everybody gets a link or a QR code that signs them in."
  row "" "Machines -> Add a machine: laptops and PCs that help with tracking."
elif [ "$OK" = 1 ] && [ "$DRY" = 0 ]; then
  if [ "$HAS_DATA" = 1 ] || [ -n "$CS_RESTORE" ]; then row "" "Sign in as before: your accounts, notes and results are there."
  else row "" "Sign in with your admin account (setup is already done)."; fi
else row "" "Setup code, once the app is up:  cat $CODEF"; fi
if [ "$PAUSED" = 1 ]; then echo; row "Paused" "${Y}Tracking is switched off in .env. To turn it on: Machines -> Resume processing.$N"; fi
if [ "$WITH_WORKER" = 1 ] && [ ! -s "$MODEL" ] && [ "$DRY" = 0 ]; then
  echo
  prose "Still missing" "the robot detector (robot.onnx). Without it no match is tracked; everything else works. It isn't published anywhere, so running this again won't bring it. It comes from another Cyber-Scout server (data/models/robot.onnx there) or from training your own (live/train in the code)."
  row "" "When you have the file: Admin -> Status in the web app, or save it here (no restart needed):"
  row "" "$MODEL"
fi
if [ "$CLIENTS" = 0 ] && [ "$DRY" = 0 ]; then
  echo
  prose "No Client" "for laptops yet: $NO_CLIENT. Laptops and phones use the address above in a browser; only working without a network needs the Client. When you have the programs (client/README.md: how to build them):"
  row "" "$CMD clients FOLDER"
fi
echo
hr
echo
[ "$OK" = 1 ] && [ "$UP_FAIL" = 0 ] || exit 1
}

usage() { sed -n '2,/^set -euo/p' "${BASH_SOURCE[0]:-install.sh}" 2>/dev/null | sed '$d; s/^# \{0,1\}//' || echo "see the top of install.sh"; }

main "$@"; exit $?
