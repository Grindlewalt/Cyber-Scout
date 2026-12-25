#!/usr/bin/env bash
# Install or update a Cyber-Scout server from this laptop. The server needs Docker and ssh, nothing else: no GitHub, no
# downloads site. Sends the last commit of this checkout and runs its installer there (it asks, shows one plan, then builds).
#
#   bash deploy/push.sh [user@]server [--model robot.onnx] [--clients FOLDER] [installer options]
#
#   bash deploy/push.sh pat@192.168.1.20                                   first install, and every update later
#   bash deploy/push.sh pat@192.168.1.20 --model ~/Downloads/robot.onnx    the first time: the robot detector too
#   bash deploy/push.sh pat@192.168.1.20 --dir /srv/cyber-scout            any option of install.sh (--help shows them)
#
#   --model FILE      the robot detector, used when the server has none
#   --clients FOLDER  Client programs for the server to hand to laptops (default: the ones built in client/dist)
#
# Made for bad Wi-Fi: an upload that breaks off goes on where it stopped, and everything is checked by SHA-256. Run the same
# line again when the connection drops: the build goes on from what is done.
set -euo pipefail

main() {
info() { printf '  %s\n' "$*"; }
die() { printf 'x %s\n' "$*" >&2; exit 1; }
case "${1:-}" in ""|-h|--help) sed -n '2,/^set -euo/p' "${BASH_SOURCE[0]}" | sed -e '$d' -e 's/^# \{0,1\}//'; exit 0;; -*) die "first the server: bash deploy/push.sh user@server $*";; esac
HOST="$1"; shift
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MODEL=""; CLIENTS=""; OPTS=()
while [ $# -gt 0 ]; do
  case "$1" in
    --model) MODEL="${2:?--model needs a file}"; shift 2;;
    --clients) CLIENTS="${2:?--clients needs a folder}"; shift 2;;
    --tarball|--source|--repo|--branch) die "$1 doesn't go with push.sh: it sends the code of this checkout";;
    *) OPTS+=("$1"); shift;;
  esac
done
case "$MODEL" in http://*|https://*) OPTS+=(--model "$MODEL"); MODEL="";; esac
[ -z "$MODEL" ] || [ -s "$MODEL" ] || die "no such file: $MODEL"
[ -z "$CLIENTS" ] || [ -d "$CLIENTS" ] || die "no such folder: $CLIENTS"
git -C "$ROOT" rev-parse HEAD >/dev/null 2>&1 || die "$ROOT isn't a git checkout, so there is no version to send"
SHA="$(git -C "$ROOT" rev-parse --short HEAD)"

T="$(mktemp -d /tmp/cs-push.XXXXXX)"             # (short: the path of an ssh control socket may not be long)
SSH=(ssh -o ConnectTimeout=20 -o ServerAliveInterval=5 -o ServerAliveCountMax=6 -o ControlMaster=auto -o "ControlPath=$T/%C" -o ControlPersist=60)
trap '"${SSH[@]}" -O exit "$HOST" >/dev/null 2>&1 || true; rm -rf "${T:?}"' EXIT
sq() { printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"; }       # quoted for any shell
on() { "${SSH[@]}" "$HOST" "sh -c $(sq "$1")"; }              # on HOST CMD, read by sh there: the login shell may be zsh or fish
sum() { (sha256sum "$1" 2>/dev/null || shasum -a 256 "$1") | cut -d' ' -f1; }
DEST=".cache/cyber-scout-push"                   # in the home folder on the server
up() {  # up FILE NAME: send it, going on where an earlier try stopped
  local f="$1" name="$2" size want have
  size="$(wc -c < "$f" | tr -d ' ')"; want="$(sum "$f")"
  have="$(on "cd $DEST && if [ -f $name ]; then wc -c < $name; else echo 0; fi" | tr -dc '0-9')" || return 1
  [ -n "$have" ] || return 1
  if [ "$have" -gt "$size" ]; then on "rm -f $DEST/$name" || return 1; have=0; fi
  if [ "$have" -lt "$size" ]; then
    info "sending $name ($((size / 1000000 + 1)) MB$([ "$have" = 0 ] || echo ", from $((have * 100 / size))%"))"
    tail -c +$((have + 1)) "$f" | on "cat >> $DEST/$name" || return 1
  fi
  [ "$(on "cd $DEST && { sha256sum $name 2>/dev/null || shasum -a 256 $name; } | cut -d' ' -f1")" = "$want" ] && return 0
  on "rm -f $DEST/$name" || true     # same length, other content (an older file of that name): from the start
  return 1
}
retry() {  # retry CMD...
  local i
  for i in 1 2 3 4 5 6 7 8 9 10; do "$@" && return 0; [ "$i" = 10 ] || { info "trying again ($i)"; sleep "${CS_PUSH_WAIT:-3}"; }; done
  return 1
}

printf 'Cyber-Scout %s to %s\n' "$SHA" "$HOST"
n="$(git -C "$ROOT" status --porcelain | wc -l | tr -d ' ')"
[ "$n" = 0 ] || info "($n files here have changes that aren't committed: those changes are not sent)"
on "mkdir -p $DEST && chmod 700 $DEST" || die "can't sign in to $HOST with ssh"
code="cyber-scout-$SHA.tar.gz"
git -C "$ROOT" archive --format=tar --prefix=cyber-scout/ HEAD | gzip -n > "$T/code.tar.gz"
git -C "$ROOT" show HEAD:deploy/install.sh > "$T/install.sh"
on "cd $DEST && rm -f install.sh && find . -maxdepth 1 -name 'cyber-scout-*.tar.gz' ! -name $code -exec rm -f {} +"
retry up "$T/code.tar.gz" "$code" || die "the upload failed. Run the same line again: it goes on where it stopped."
retry up "$T/install.sh" install.sh || die "the upload failed. Run the same line again."
[ -z "$MODEL" ] || retry up "$MODEL" robot.onnx || die "the upload of the detector failed. Run the same line again."
for f in ${CLIENTS:+"$CLIENTS"/cyberscout-client-* "$CLIENTS"/cyberscout-android.apk} \
         "$ROOT"/client/dist/cyberscout-client-* "$ROOT"/client/dist/ci/cyberscout-client-* "$ROOT"/android/build/cyberscout-android.apk; do
  [ -f "$f" ] || continue
  case "$f" in *.sha256) continue;; esac
  [ ! -e "$T/sent-$(basename "$f")" ] || continue        # (--clients goes before client/dist)
  retry up "$f" "$(basename "$f")" || die "the upload failed. Run the same line again."
  : > "$T/sent-$(basename "$f")"
done

# the installer runs in a terminal there, so it can ask, and sudo can ask for the password
opts=""; for f in "${OPTS[@]+"${OPTS[@]}"}"; do opts="$opts $(sq "$f")"; done
rc=0
"${SSH[@]}" -t "$HOST" "sh -c $(sq "cd $DEST && CS_PUSH=\"\$PWD\" CS_VERSION=$SHA bash ./install.sh --tarball \"\$PWD/$code\"$opts")" || rc=$?
[ "$rc" != 255 ] || die "the connection broke off. Run the same line again: it goes on from what is done."
exit "$rc"
}

main "$@"
