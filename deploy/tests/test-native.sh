#!/usr/bin/env bash
# shellcheck disable=SC2015
# The install without Docker (install.sh --native), for real: a Linux machine with systemd, this user's services, nginx.
# It installs packages and makes services, so it only runs on a throwaway machine (GitHub's), or when told to:
#   CS_NATIVE_TEST=yes bash deploy/tests/test-native.sh fresh     a new server and everything the cyber-scout command does
#   CS_NATIVE_TEST=yes bash deploy/tests/test-native.sh switch    from Docker to --native and back, with the same data
set -euo pipefail
[ "${CS_NATIVE_TEST:-}" = yes ] || [ "${GITHUB_ACTIONS:-}" = true ] || { echo "this changes the machine: CS_NATIVE_TEST=yes if you mean it"; exit 2; }
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"; D="${CS_NATIVE_DIR:-/opt/cs-native-test}"; P="${CS_NATIVE_PORT:-7561}"; NAME=cs-native-test
W="$(mktemp -d)"; URL="http://127.0.0.1:$P"; fails=0
XDG_RUNTIME_DIR="/run/user/$(id -u)"; export XDG_RUNTIME_DIR
[ ! -e "$D" ] || { echo "$D exists already, and this test deletes its folder at the end: not touching it"; exit 2; }
pass() { printf 'ok    %s\n' "$*"; }
fail() { printf 'FAIL  %s\n' "$*"; fails=$((fails + 1)); }
is() { if [ "$2" = "$3" ]; then pass "$1"; else fail "$1: got '$2', wanted '$3'"; fi; }
has() { local n="$1" o p; o="$2"$'\n'"$(tr -s ' \n' '  ' <<<"$2")"; shift 2;         # (also as one line: the plan wraps its text)
  for p in "$@"; do grep -qE -- "$p" <<<"$o" || { fail "$n: lacks /$p/"; tail -n 30 <<<"$o"; return; }; done; pass "$n"; }
end() { rc=$?; if [ "$rc" != 0 ] || [ "$fails" != 0 ]; then echo "--- install.log"; tail -n 60 "$D/install.log" 2>/dev/null || true
  echo "--- services"; systemctl --user --no-pager -n 25 status "$NAME-*" 2>/dev/null || true; fi; rm -rf "$W"; }
trap end EXIT
code() { curl -s -o /dev/null -w '%{http_code}' "$@"; }
pid() { systemctl --user show -p MainPID --value "$NAME-$1.service"; }
inst() { bash "$ROOT/deploy/install.sh" --yes --dir "$D" --prefix "$NAME" "$@" 2>&1; }
cs() { bash "$D/app/deploy/cyber-scout" "$@" 2>&1; }
post() {  # post PATH JSON, as web/setup.js does it: with the token from the cookie
  curl -s -b "$W/jar" -c "$W/jar" -o /dev/null "$URL/app/v1/session"
  curl -s -b "$W/jar" -c "$W/jar" -H "X-CSRF-Token: $(awk '$6 == "cs_csrf" {print $7}' "$W/jar")" -H 'Content-Type: application/json' -d "$2" "$URL/app/v1$1"
}
sign_in() { rm -f "$W/jar"; touch "$W/jar"; post /auth/login "{\"username\": \"coach\", \"password\": \"$1\"}" >/dev/null; }
sign_up() {  # the first admin, as web/setup.js makes it; the cookies stay in $W/jar
  touch "$W/jar"; post /setup "{\"setup_code\": \"$(cat "$D/data/setup-code.txt")\", \"username\": \"coach\", \"password\": \"correct horse 1\"}"
}

if [ "${1:-fresh}" = switch ]; then
  out="$(inst --port "$P" --source "$ROOT" --no-worker --cpu)" || { echo "$out"; fail "the Docker install"; exit 1; }
  has "a server in Docker" "$out" "Cyber-Scout is running"; has "an account there" "$(sign_up)" '"username": *"coach"'
  out="$(inst --native --no-worker)" || { echo "$out"; fail "the switch to --native"; exit 1; }
  has "the same server without Docker" "$out" "Its Docker containers are removed" "removing its Docker containers done" "Cyber-Scout is running"
  is "no container is left" "$(docker ps -aq --filter "label=com.docker.compose.project=$NAME" | wc -l)" 0
  [ ! -e "$D/docker-compose.yml" ] && pass "nobody can start the containers by mistake" || fail "docker-compose.yml is still there"
  is "still signed in" "$(code -b "$W/jar" "$URL/app/v1/auth/check")" 204
  has "a second run stays without Docker" "$(inst --no-worker)" "without Docker, as services" "Cyber-Scout is running"
  out="$(inst --docker --no-worker)" || { echo "$out"; fail "the switch back"; exit 1; }
  has "and back in Docker" "$out" "in Docker from now on" "Cyber-Scout is running"
  is "still signed in there" "$(code -b "$W/jar" "$URL/app/v1/auth/check")" 204
  is "no service is left" "$(find "$HOME/.config/systemd/user" -name "$NAME-*" 2>/dev/null | wc -l)" 0
  inst --uninstall --purge >/dev/null && [ ! -e "$D" ] && pass "removed" || fail "the uninstall left $(ls -A "$D" 2>/dev/null | tr '\n' ' ')"
  [ "$fails" = 0 ] && echo "all checks of the switch passed" || { echo "$fails check(s) failed"; exit 1; }
  exit 0
fi

out="$(inst --native --dry-run --port "$P" --source "$ROOT" --cpu)" || { echo "$out"; fail "the dry run"; }
has "dry run" "$out" "without Docker, as services of $(id -un)" "\[dry-run\] .env: FORCE_CPU=1" "cs-native.sh --dir $D build"
[ ! -e "$D" ] && pass "it changed nothing" || fail "the dry run made $D"
t=$SECONDS; out="$(inst --native --port "$P" --source "$ROOT" --cpu)" || { echo "$out"; fail "the install"; exit 1; }
echo "      (installed in $((SECONDS - t)) s)"; echo "$out" | tail -n 25
has "the install" "$out" "Cyber-Scout is running" "/#/setup\?code="
is "it starts with the machine" "$(loginctl show-user "$(id -un)" -p Linger --value)" yes
is "the system's own nginx isn't started" "$(systemctl is-active nginx.service || true)" inactive
for s in api web worker recorder; do is "$s runs" "$(systemctl --user is-active "$NAME-$s.service" || true)" active; done
if systemd-run --user --quiet --wait --collect -p ProtectSystem=strict -p PrivateTmp=yes -p ProtectHome=tmpfs true 2>/dev/null; then
  is "the services may write in their own folders only" "$(systemctl --user show -p ProtectSystem --value "$NAME-worker.service")" strict
else echo "      (this system gives a user's services no walls of their own: NoNewPrivileges and the memory limits only)"; fi

# ---------------------------------------------------------------- the pages, and who may read what
is "the page" "$(code "$URL/")" 200; has "its scripts have a version" "$(curl -s "$URL/")" 'sync\.js\?v=[0-9a-f]{10}'
has "headers" "$(curl -sI "$URL/")" "Content-Security-Policy: default-src 'self'; script-src 'self'" "X-Content-Type-Options: nosniff"
has "compressed" "$(curl -sI -H 'Accept-Encoding: gzip' "$URL/app.js")" "Content-Encoding: gzip"
echo '{"a": 1}' > "$D/data/site/api/t.json"; mkdir -p "$D/data/media/2026demo"; head -c 5000 /dev/urandom > "$D/data/media/2026demo/v.mp4"
ln -s "$D/data/app.db" "$D/data/site/api/l.json"; ln -s "$D/.env" "$D/data/media/2026demo/l.mp4"
is "results need a sign-in" "$(code "$URL/api/t.json")" 401; is "videos too" "$(code "$URL/media/2026demo/v.mp4")" 401
has "the first account" "$(sign_up)" '"username": *"coach"'
is "then results open" "$(code -b "$W/jar" "$URL/api/t.json")" 200; is "and parts of a video" "$(code -b "$W/jar" -r 0-99 "$URL/media/2026demo/v.mp4")" 206
case "$(code -b "$W/jar" "$URL/api/l.json") $(code -b "$W/jar" "$URL/media/2026demo/l.mp4")" in *200*) fail "a link leads to the database or .env";; *) pass "a link in those folders leads nowhere";; esac
rm "$D/data/site/api/l.json" "$D/data/media/2026demo/l.mp4"
is ".env isn't there" "$(code "$URL/.env")" 404; is "nor the api's own port" "$(code http://127.0.0.1:8000/app/v1/health || true)" 000
v="$(curl -s -b "$W/jar" "$URL/app/v1/info")"; has "its version" "$v" '"version": *"[A-Za-z0-9-]{7,}"'
[ "$(curl -s -H 'X-Real-IP: 8.8.8.8' -H 'X-Forwarded-For: 8.8.8.8' "$URL/app/v1/health")" != "" ] && pass "health" || fail "health"

has "the app knows that it can't update itself" "$(curl -s -b "$W/jar" "$URL/app/v1/admin/update")" '"native": *true' '"installed": *false'

# ---------------------------------------------------------------- the tracker and the command
for _ in $(seq 1 45); do [ -s "$D/data/worker-status.json" ] && break; sleep 1; done
has "the tracker reports" "$(cat "$D/data/worker-status.json" 2>/dev/null || true)" '"at"'
nat() { bash "$D/app/deploy/native/cs-native.sh" --dir "$D" "$@" 2>&1; }
has "its packages work" "$(nat exec worker python -c "import sys; sys.path.insert(0, 'live')
import worker, livestream, detector, fuel, subprocess, os
print('imports ok', os.environ['MEDIA'])
print(subprocess.run([os.environ['YTDLP'], '--version'], capture_output=True, text=True).stdout.strip(), subprocess.run(['deno', '--version'], capture_output=True, text=True).stdout.split('\n')[0])
print(subprocess.run(['ffprobe', '-version'], capture_output=True, text=True).stdout[:7])")" "imports ok $D/data/media" "^20[0-9.]+ deno 2" "^ffprobe"
out="$(cs doctor || true)"; echo "$out" | sed 's/^/      /'
has "doctor" "$out" "ok +web is running" "ok +worker is running" "ok +the app answers" "no graphics card is used" "robot detector .* is missing" "1 to fix"
has "accounts from the command line" "$(cs password)" "coach +admin"; out="$(cs password coach)"; has "a new password" "$out" "new password for coach: [^ ]{8,}"
is "it signs that person out everywhere" "$(code -b "$W/jar" "$URL/app/v1/auth/check")" 401
sign_in "$(sed -n 's/^new password for coach: \([^ ]*\).*/\1/p' <<<"$out")"; is "and works" "$(code -b "$W/jar" "$URL/app/v1/auth/check")" 204
has "the log" "$(timeout 4 bash "$D/app/deploy/cyber-scout" logs api 2>&1 || true)" "Uvicorn running|Application startup complete"
has "a backup" "$(cs backup)" "Backup .*tar.gz"; b="$(ls "$D"/backups/cyber-scout-*.tar.gz)"
w1="$(pid worker)"; a1="$(pid api)"; kill -9 "$a1"; sleep 9
[ "$(pid api)" != "$a1" ] && [ "$(pid api)" != 0 ] && pass "a part that crashes starts again" || fail "the api didn't come back"
is "and the page works" "$(code "$URL/app/v1/health")" 200

# ---------------------------------------------------------------- an update: only what changed starts again
a1="$(pid api)"; t=$SECONDS; out="$(inst)" || { echo "$out"; fail "the second run"; }
echo "      (again in $((SECONDS - t)) s)"; has "a second run stays without Docker" "$out" "without Docker, as services" "Cyber-Scout is running"
is "nothing changed: the tracker wasn't stopped" "$(pid worker) $(pid api)" "$w1 $a1"
cp -R "$ROOT" "$W/new"; echo "# changed" >> "$W/new/live/worker.py"
inst --source "$W/new" >/dev/null || fail "the update"; [ "$(pid worker)" != "$w1" ] && pass "new code: it starts again" || fail "still runs the old code"
echo "PROCESSORS_GPU0=2" >> "$D/.env"; cs --yes restart > "$W/r" || { cat "$W/r"; fail "restart"; }
has "two extra jobs from .env" "$(nat ps)" "^processor-gpu0 running" "^worker running"; is "both of them" "$(nat ps | grep -c '^processor-gpu0 running')" 2
sed -i 's/^PROCESSORS_GPU0=2/PROCESSORS_GPU0=0/' "$D/.env"; cs --yes restart >/dev/null || fail "restart"; is "and gone again" "$(nat ps | grep -c processor || true)" 0
has "the video folder on another disk" "$(cs --yes move-media "$W/video")" "Moved"; is "the video is still there" "$(code -b "$W/jar" "$URL/media/2026demo/v.mp4")" 200
has "a restore" "$(cs --yes restore "$b")" "Restored"; is "and it runs" "$(code "$URL/app/v1/health")" 200

out="$(inst --uninstall)" || fail "uninstall"; has "uninstall keeps the data" "$out" "Removed the services" "Kept $D"
is "no service is left" "$(find "$HOME/.config/systemd/user" -name "$NAME-*" | wc -l) $(systemctl --user list-units --all --no-legend "$NAME-*" | wc -l)" "0 0"
[ -f "$D/data/app.db" ] && pass "the database is there" || fail "the database is gone"
inst --uninstall --purge >/dev/null || fail "purge"; is "after --purge only the backups are left" "$(ls -A "$D" | tr '\n' ' ')" "backups "
rm -rf "${D:?}/backups"
[ "$fails" = 0 ] && echo "all checks of the install without Docker passed" || { echo "$fails check(s) failed"; exit 1; }
