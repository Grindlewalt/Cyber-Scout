#!/usr/bin/env bash
# shellcheck disable=SC2015
# install.sh, push.sh, the cyber-scout command and client-downloads.sh, run for real against a pretend Linux server
# (fake-server.sh: a stand-in docker, sudo, df, nvidia-smi, ...) in a temporary folder.  Nothing on this machine changes.
#   bash deploy/tests/test-server.sh          (test-installers.sh runs it too; needs bash 3.2+, python3, git)
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"; ROOT="$(cd "$HERE/../.." && pwd)"
BASH_BIN="${BASH_BIN:-bash}"; INSTALL="$ROOT/deploy/install.sh"
TOP="$(mktemp -d)"; TOP="$(cd "$TOP" && pwd -P)"; trap 'rm -rf "${TOP:?}"' EXIT
fails=0
pass() { printf 'ok    %s\n' "$*"; }
fail() { printf 'FAIL  %s\n' "$*"; fails=$((fails + 1)); }
expect() {  # expect NAME OUTPUT PATTERN...   (!PATTERN: must not be there)
  local name="$1" out="$2" p; shift 2
  for p in "$@"; do
    case "$p" in
      !*) if grep -qE -- "${p#!}" <<<"$out"; then fail "$name: has /${p#!}/"; printf '%s\n' "$out" | tail -40; return; fi;;
      *) if ! grep -qE -- "$p" <<<"$out"; then fail "$name: lacks /$p/"; printf '%s\n' "$out" | tail -40; return; fi;;
    esac
  done
  pass "$name"
}
is() { if [ "$2" = "$3" ]; then pass "$1"; else fail "$1: got '$2', wanted '$3'"; fi; }
env_is() { is ".env $2=$3" "$(sed -n "s/^$2=//p" "$1/.env" | tail -n 1)" "$3"; }
snap() { ( cd "$TMP" && find srv home -exec ls -ld {} + 2>/dev/null; find srv home -type f -exec cksum {} + 2>/dev/null ) | cksum; }
person() { python3 "$HERE/drive.py" "$@" 2>&1 | sed $'s/\r$//; s/\033\\[[0-9;]*[mK]//g'; return "${PIPESTATUS[0]}"; }
ME="$(/usr/bin/id -u)"; MYG="$(/usr/bin/id -g)"

box() {  # box NAME: a fresh pretend server in $TMP; $srv/apps/scout = an old install, $srv/nas = the big disk
  TMP="$TOP/$1"; mkdir -p "$TMP/home"; export HOME="$TMP/home"
  # shellcheck source=deploy/tests/fake-server.sh
  . "$HERE/fake-server.sh"
  srv="$TMP/srv"; old="$srv/apps/scout"; mkdir -p "$srv/nas"
  printf '/dev/root ext4 29360128 /\n/dev/sdb1 xfs 6900000000 %s\n/dev/sdc1 ext4 9900000000 /media/stick\ntmpfs tmpfs 900000000 /run\n/dev/sda1 vfat 900000 /boot\n' "$srv/nas" > "$FAKE/disks"
  mkdir -p "$FAKE/repo/.git" "$FAKE/repo/site"; cp -R "$ROOT/deploy" "$FAKE/repo/"; cp -R "$ROOT/site/tools" "$FAKE/repo/site/"
  # (the real one needs systemd and root: here it only says that it was asked)
  printf '#!/usr/bin/env bash\necho "updater site=$CS_UPD_SITE remote=$CS_UPD_REMOTE $*" >> "$FAKE/log"\n' > "$FAKE/repo/deploy/updater/install-updater.sh"
  export PATH="$FAKE/bin:$PATH0" CS_FIND_ROOTS="$srv" LC_ALL=C
}
old_install() {  # the old server's folder: code copied by hand, tracking paused, video on a disk that is mounted elsewhere now
  mkdir -p "$old/app/deploy" "$old/data/events/2026demo/matches" "$old/data/models" "$old/data/config" "$old/data/site/api" "$srv/nas/scout-media/2026demo"
  cp "$ROOT/deploy/docker-compose.yml" "$old/"; echo mine > "$old/app/notes.txt"
  python3 -c "import sqlite3, sys; c = sqlite3.connect(sys.argv[1]); c.execute('create table users (name)'); c.execute('insert into users values (\"pat\")'); c.commit()" "$old/data/app.db"
  echo detector > "$old/data/models/robot.onnx"; echo '{"key": 1}' > "$old/data/config/worker.json"; echo '{}' > "$old/data/config/update-request.json"
  for i in 1 2 3; do echo "{\"m\": $i}" > "$old/data/events/2026demo/matches/2026demo_qm$i.json"; echo "video $i" > "$srv/nas/scout-media/2026demo/2026demo_qm$i.mp4"; done
  printf 'CS_PREFIX=cyber-scout\nWEB_PORT=47561\nPUID=%s\nPGID=%s\nMEDIA_DIR=/mnt/gone/scout-media\nGPU_IDS=0\nPAUSE_PROCESSING=1\nMY_OWN=kept' "$ME" "$MYG" > "$old/.env"; chmod 600 "$old/.env"
}
PATH0="$PATH"

# ---------------------------------------------------------------- the reinstalled server: the old folder is there
box adopt; old_install; touch "$FAKE/sudo-ok"
was="$(snap)"
out="$("$BASH_BIN" "$INSTALL" --yes 2>&1)" && fail "--yes picked a server by itself" || \
  expect "--yes with an old server there: stops and names it" "$out" "There is a Cyber-Scout server" "3 matches tracked, robot detector: yes" \
    "--dir $old --media $srv/nas/scout-media --replace-app" "Not picking one by itself"
out="$("$BASH_BIN" "$INSTALL" --yes --dir "$old" 2>&1)" && fail "a missing video folder was accepted" || \
  expect "--yes with the video folder gone: stops" "$out" "video folder is gone: /mnt/gone/scout-media" "--media $srv/nas/scout-media"
out="$("$BASH_BIN" "$INSTALL" --yes --dry-run --dir "$old" --media "$srv/nas/scout-media" --replace-app --docker-group 2>&1)" || fail "dry run: exit $?"
expect "dry run of the whole thing" "$out" "dry run" "the server that is there" "PAUSE_PROCESSING=1" "\[dry-run\] sudo usermod -aG docker" "\[dry-run\] .env: MEDIA_DIR=$srv/nas/scout-media"
is "nothing was changed so far" "$(snap)" "$was"; is "and nothing was started" "$(cat "$FAKE/log")" ""

rm -f "$FAKE/sudo-ok"
out="$(person "docker group=y" -- "$BASH_BIN" "$INSTALL")" || fail "taking over the old server: exit $?"
expect "taking over the old server" "$out" "There is a Cyber-Scout server" "match video in /mnt/gone/scout-media +\(that folder is gone\)" \
  "scout-media \(3 match videos\)" "GPU 1 +NVIDIA GeForce RTX 3060 +works in containers \(through CDI\)" "Track a match on each card" \
  "like root" "The plan" "Tracking is paused in its .env" "Go\?" "Cyber-Scout is running" "Open this +http://192.168.1.20:47561$" "Sign in as before" "Tracking is switched off" "!Setup code" "PROMPTS 7"
is "sudo asked for the password once" "$(wc -l < "$FAKE/passwords" | tr -d ' ')" 1
expect "what it did as root" "$(cat "$FAKE/log")" "^usermod -aG docker" "^docker compose build worker api web" "^docker compose up -d --no-build" "^updater site= remote=https://github.com/.* --stack $old --yes" "!chown"
env_is "$old" MEDIA_DIR "$srv/nas/scout-media"; env_is "$old" PROCESSORS_GPU0 1; env_is "$old" PROCESSORS_GPU1 1
env_is "$old" PROCESSOR_GPU1_DRIVER cdi; env_is "$old" PROCESSOR_GPU1_ID nvidia.com/gpu=1; env_is "$old" PROCESSOR_GPU0_DRIVER ""
env_is "$old" MY_OWN kept; env_is "$old" PAUSE_PROCESSING 1
[ -f "$(echo "$old"/app.bak-*/notes.txt)" ] && pass "the old code folder is kept" || fail "the old code folder is gone"
[ ! -e "$old/data/media" ] && pass "no empty data/media next to the real one" || fail "made data/media"
expect "install.conf" "$(cat "$old/install.conf")" "^SOURCE=git$" "^REPO=https://github.com/" "^BRANCH=main$" "^VERSION=c10ned1$" "^MEDIA_MOUNT=$srv/nas$"
is "the cyber-scout command" "$(readlink "$CS_BIN_DIR/cyber-scout")" "$old/app/deploy/cyber-scout"

# ---------------------------------------------------------------- the cyber-scout command on it
CS="$CS_BIN_DIR/cyber-scout"
now="$(date +%s)"; echo "{\"at\":$now.25,\"paused\":true,\"reason\":\"paused\"}" > "$old/data/worker-status.json"
out="$("$BASH_BIN" "$CS" status 2>&1)" || fail "status: exit $?"
expect "status" "$out" "3 tracked" "6580 GB free" "tracking is paused" "no backup yet" "!BAD"
out="$("$BASH_BIN" "$CS" doctor 2>&1)" || fail "doctor: exit $?"
expect "doctor" "$out" "ok +worker is running" "ok +tracking on GPU 1 is running" "ok +worker sees its card" "ok +the robot detector" "Nothing is broken"
mv "$old/data/models/robot.onnx" "$TMP/r"; sed -i.x "s#^MEDIA_MOUNT=.*#MEDIA_MOUNT=/srv/other#" "$old/install.conf"; echo '{"at":1000,"paused":false}' > "$old/data/worker-status.json"
out="$("$BASH_BIN" "$CS" doctor 2>&1)" && fail "doctor with three faults said 0" || \
  expect "doctor finds what is broken" "$out" "robot detector \(robot.onnx\) is missing" "save it as $old/data/models/robot.onnx" "disk isn't mounted at /srv/other" "last heard from" "3 to fix"
mv "$TMP/r" "$old/data/models/robot.onnx"; mv "$old/install.conf.x" "$old/install.conf"

# (a real server has thousands of files: a list too long for one pipe buffer has to work too)
python3 -c "import os, sys
d = sys.argv[1]; os.makedirs(d)
for i in range(3000): open(f'{d}/some_long_name_like_the_ones_the_site_builder_makes_{i:05d}.json', 'w').close()" "$old/data/site/api/2026demo"
echo secret > "$old/data/events/2026demo/clip.mp4"; ln -s /etc/hosts "$old/data/events/2026demo/link"
out="$("$BASH_BIN" "$CS" backup 2>&1)" || fail "backup: exit $?"
bk="$(ls "$old"/backups/cyber-scout-*.tar.gz)"
expect "backup" "$out" "packing 3 matches" "keep it private" "left out, because they are links.*2026demo/link"
is "only its owner can read it" "$(ls -l "$bk" | cut -c1-10)" "-rw-------"
expect "what is in it" "$(tar -tzf "$bk")" "^data/app.db$" "^data/events/2026demo/matches/2026demo_qm2.json$" "^data/models/robot.onnx$" "^env$" "!mp4" "!update-request" "!2026demo/link" "!\._"

python3 -c "import sqlite3, sys; c = sqlite3.connect(sys.argv[1]); c.execute('update users set name = \"later\"'); c.commit()" "$old/data/app.db"
echo new > "$old/data/events/2026demo/matches/2026demo_qm9.json"
out="$(person "Type restore=no" -- "$BASH_BIN" "$CS" restore "$bk")" && fail "restore without the word went on" || expect "restore needs the word" "$out" "Nothing was changed"
name() { python3 -c "import sqlite3, sys; print(sqlite3.connect(sys.argv[1]).execute('select name from users').fetchone()[0])" "$1"; }
is "and changed nothing" "$(name "$old/data/app.db")" later
out="$(person "Type restore=restore" -- "$BASH_BIN" "$CS" restore "$bk")" || fail "restore: exit $?"
expect "restore" "$out" "4 matches, last used" "Restored" "before-restore-"
is "the database is the one from the backup" "$(name "$old/data/app.db")" pat
is "what was there is kept" "$(name "$(echo "$old"/before-restore-*/app.db)")" later
[ -f "$(echo "$old"/before-restore-*/events/2026demo/matches/2026demo_qm9.json)" ] && [ ! -e "$old/data/events/2026demo/matches/2026demo_qm9.json" ] && pass "matches too" || fail "matches after the restore"
env_is "$old" MY_OWN kept
# files that aren't backups: nothing is unpacked
evil="$TMP/evil"; mkdir -p "$evil/data"; echo x > "$evil/MANIFEST"; echo x > "$evil/data/app.db"; echo x > "$evil/other"
tar -czf "$TMP/e1.tar.gz" -C "$evil" MANIFEST data/app.db other
ln -s /etc "$evil/data/config"; tar -czf "$TMP/e2.tar.gz" -C "$evil" MANIFEST data/app.db data/config
python3 - "$TMP" <<'P'
import io, sys, tarfile
many = [f"data/site/api/a_long_name_to_fill_more_than_one_pipe_buffer_{i:05d}" for i in range(3000)]
for out, names in (("e3", ["MANIFEST", "data/app.db", "data/events/../../../../escaped"]), ("e4", ["MANIFEST", "other"] + many),
                   ("e5", ["MANIFEST", "data/config@"] + many), ("e6", ["MANIFEST", "data/site/../../escaped"] + many)):
    with tarfile.open(f"{sys.argv[1]}/{out}.tar.gz", "w:gz") as t:
        for n in names:
            i = tarfile.TarInfo(n.rstrip("@"))
            if n.endswith("@"):
                i.type, i.linkname = tarfile.SYMTYPE, "/etc"
                t.addfile(i)
            else:
                i.size = 1; t.addfile(i, io.BytesIO(b"x"))
P
for e in e1 e2 e3 e4 e5 e6; do
  out="$("$BASH_BIN" "$CS" restore --yes "$TMP/$e.tar.gz" 2>&1)" && fail "restore took $e" || expect "restore refuses $e" "$out" "isn't a backup made by"
done

out="$(person "Go=y" -- "$BASH_BIN" "$CS" move-media "$srv/nas/video/scout")" || fail "move-media: exit $?"
expect "move-media" "$out" "Moved." "old copy is still in $srv/nas/scout-media"
env_is "$old" MEDIA_DIR "$srv/nas/video/scout"
is "all videos are there" "$(cat "$srv"/nas/video/scout/2026demo/*.mp4 | tr '\n' ' ')" "video 1 video 2 video 3 "
[ -f "$srv/nas/scout-media/2026demo/2026demo_qm1.mp4" ] && pass "and the old folder too" || fail "move-media deleted the old folder"
out="$("$BASH_BIN" "$CS" --yes move-media "$srv/nas/scout-media" 2>&1)" && fail "moved into a full folder" || expect "move-media into a folder with files" "$out" "isn't empty"
out="$("$BASH_BIN" "$CS" --yes move-media "$srv/nas/video/scout/in" 2>&1)" && fail "moved into itself" || expect "move-media into itself" "$out" "inside the folder"

mkdir -p "$old/data/events/2026demo"; echo '{"state": "recording"}' > "$old/data/events/2026demo/livestream.json"
out="$(person -- "$BASH_BIN" "$CS" restart)" && fail "restart during a recording didn't ask" || expect "restart asks while it records" "$out" "2026demo is being recorded" "Nothing was changed"
rm "$old/data/events/2026demo/livestream.json"

# a re-run gets the newest code from the same place, keeps the choices, asks only "Go?"
: > "$FAKE/log"; mkdir -p "$old/app/.git"
out="$(person -- "$BASH_BIN" "$CS" update)" || fail "update: exit $?"
expect "update" "$out" "saved the database" "The plan" "Cyber-Scout is running" "!Track a match on each" "PROMPTS [12]$"
env_is "$old" PROCESSORS_GPU1 1; env_is "$old" MEDIA_DIR "$srv/nas/video/scout"

# ---------------------------------------------------------------- a new server from a downloads site, no docker group
box fresh; site="$FAKE/www/site.example:7580/downloads"; mkdir -p "$site" "$TMP/dl"
( cd "$FAKE/repo" && rm -rf .git && mkdir "$TMP/dl/cyber-scout" && cp -R . "$TMP/dl/cyber-scout/" && cd "$TMP/dl" && tar -czf "$site/cyberscout-src.tar.gz" cyber-scout )
cp "$INSTALL" "$site/install.sh"; echo det > "$site/robot.onnx"; echo mac > "$site/cyberscout-client-macos-arm64"; echo bad > "$site/cyberscout-client-linux-x64"; echo "abc1234 2026-01-02 x" > "$site/VERSION"
sum() { (sha256sum "$1" 2>/dev/null || shasum -a 256 "$1") | cut -d' ' -f1; }
( cd "$site"; for f in install.sh cyberscout-src.tar.gz robot.onnx cyberscout-client-macos-arm64; do echo "$(sum $f)  $f"; done; echo "$(printf %064d 0)  cyberscout-client-linux-x64" ) > "$site/SHA256SUMS"
new="$srv/new"
out="$(CS_SITE=http://site.example:7580 CS_VERSION=abc1234 person "Install folder=$new" -- "$BASH_BIN" "$INSTALL" --port 47562 --tarball "$site/cyberscout-src.tar.gz" \
        --model http://site.example:7580/downloads/robot.onnx --model-sha256 "$(sum "$site/robot.onnx")")" || fail "new server: exit $?"
expect "a new server" "$out" "!There is a Cyber-Scout server" "Where should match video go\? \[$srv/nas/cyber-scout/media\]" "6580 GB free \(new folder\)" "needs the docker group" \
  "Open this +http://192.168.1.20:47562/#/setup\?code=ab12-cd34-ef56" "Admin -> Teammates" "Machines -> Add a machine" "!Still missing" "!Admin -> Users"
[ -d "$srv/nas/cyber-scout/media" ] && pass "the video folder is on the big disk" || fail "no video folder"
expect "no group, no helper without a yes" "$(cat "$FAKE/log")" "!usermod" "!updater"
is "Client builds: only the ones that match their checksum" "$(cd "$new/data/downloads" && echo *)" "README.txt SHA256SUMS VERSION cyberscout-client-macos-arm64 get-client.ps1 get-client.sh"
"$BASH_BIN" -n "$new/data/downloads/get-client.sh" && pass "get-client.sh" || fail "get-client.sh"
expect "install.conf of a site" "$(cat "$new/install.conf")" "^SOURCE=site$" "^SITE=http://site.example:7580$" "^VERSION=abc1234$"
: > "$FAKE/curl.log"
out="$(person -- "$BASH_BIN" "$CS_BIN_DIR/cyber-scout" update)" || fail "update from the site: exit $?"
expect "update goes back to that site" "$out" "the newest from http://site.example:7580" "Cyber-Scout is running"
expect "and nowhere else" "$(cat "$FAKE/curl.log")" "site.example:7580/downloads/cyberscout-src.tar.gz" "!github"
echo broken >> "$site/cyberscout-src.tar.gz"
out="$(person -- "$BASH_BIN" "$CS_BIN_DIR/cyber-scout" update)" && fail "code with a wrong checksum was installed" || expect "code with a wrong checksum" "$out" "doesn't match its checksum"
out="$("$BASH_BIN" "$INSTALL" --yes --updater --dir "$srv/new2" --port 47563 --source "$FAKE/repo" 2>&1)" || fail "--updater without the group: exit $?"
expect "--updater alone doesn't join the group" "$out" "needs the docker group" "in the web app|cyber-scout update"
expect "never silently" "$(cat "$FAKE/log")" "!usermod"

# ---------------------------------------------------------------- a small single disk, few cores, a restore, a failed start
box small; touch "$FAKE/sudo-ok"; echo 8 > "$FAKE/cores"; echo '/dev/root ext4 52428800 /' > "$FAKE/disks"
out="$("$BASH_BIN" "$INSTALL" --yes --dir "$srv/s" --port 47564 --source "$FAKE/repo" --restore "$bk" 2>&1)" || fail "small server: exit $?"
expect "one small disk" "$out" "only 50 GB free for video" "!Where should match video go" "goes into $srv/s/data" "Sign in as before"
env_is "$srv/s" LIVE_BUDGET_GB 15; env_is "$srv/s" LIVE_MIN_FREE_GB 5; env_is "$srv/s" MEDIA_DIR ./data/media; env_is "$srv/s" PROCESSORS_GPU1 ""
env_is "$srv/s" PROCESSOR_GPU1_DRIVER cdi       # (so the switch in the app works later)
is "the backup is in it" "$(name "$srv/s/data/app.db")" pat
was="$(snap)"
out="$("$BASH_BIN" "$INSTALL" --yes --dir "$srv/s" --source "$FAKE/repo" --gpu-ids 0,1 2>&1)" && fail "GPU 0,1 with a CDI-only card accepted" || \
  expect "two cards for the worker, one of them CDI-only: refused" "$out" "is 0,1, which won't work" "only through CDI" "Nothing was changed"
is "and nothing was changed" "$(snap)" "$was"
touch "$FAKE/up-fails"
out="$("$BASH_BIN" "$INSTALL" --yes --dir "$srv/s" --source "$FAKE/repo" 2>&1)" && fail "a failed start said 0" || \
  expect "a failed start" "$out" "didn't come up|didn't start" "Problem +Docker couldn't pass GPU 0" "Fix"
rm "$FAKE/up-fails"
out="$("$BASH_BIN" "$INSTALL" --yes --dir "$srv/s" --source "$FAKE/repo" --track-gpus 0,1 2>&1)" || fail "--track-gpus: exit $?"
env_is "$srv/s" PROCESSORS_GPU0 1; env_is "$srv/s" PROCESSORS_GPU1 1
sed -i.x 's/^PUID=.*/PUID=4242/' "$srv/s/.env"; : > "$FAKE/log"
out="$("$BASH_BIN" "$INSTALL" --yes --dir "$srv/s" --source "$FAKE/repo" 2>&1)" || fail "files of a gone user: exit $?"
env_is "$srv/s" PUID "$ME"; expect "files of a user who is gone are handed over" "$(cat "$FAKE/log")" "^chown -R $ME:$MYG $srv/s$"

# ---------------------------------------------------------------- what went wrong once
ctrl_c() {  # ctrl_c PATTERN COMMAND...: somebody presses Ctrl+C right after the first docker, mv or rsync call that matches
  local c; mkdir -p "$FAKE/hook"; rm -f "$FAKE/cut"
  for c in docker mv rsync; do
    { echo '#!/usr/bin/env bash'; echo "\"$(command -v $c)\" \"\$@\"; r=\$?"
      echo '[ -e "$FAKE/cut" ] || ! grep -qE -- "$CUT" <<<"${0##*/} $*" || { touch "$FAKE/cut"; kill -INT 0; sleep 1; }; exit $r'; } > "$FAKE/hook/$c"; chmod +x "$FAKE/hook/$c"
  done
  out="$(CUT="$1" PATH="$FAKE/hook:$PATH" person -- "${@:2}")" || true                 # (0: it was past the point where it can stop, and finished)
  [ -e "$FAKE/cut" ] || fail "never got to '$1'"
}
runs() { is "$1: the server runs again" "$(grep -oE 'compose (stop|up)' "$FAKE/log" | tail -n 1)" "compose up"; }
box mishaps; old_install; touch "$FAKE/sudo-ok" "$FAKE/up"; mkdir -p "$old/app/.git" "$old/app/live"; cp -R "$ROOT/deploy" "$old/app/"
m="$srv/nas/scout-media"; CS="$old/app/deploy/cyber-scout"
sed -i.x "s|^MEDIA_DIR=.*|MEDIA_DIR=\"$m\"   # the big disk|; s|^WEB_PORT=.*|WEB_PORT=47561 # ours|; s|^PAUSE.*||" "$old/.env"; rm "$old/.env.x"
out="$("$BASH_BIN" "$CS" status 2>&1)" || true
expect ".env with quotes and comments" "$out" "http://192.168.1.20:47561$" "6580 GB free" "!isn't there"
head -c 300000 /dev/urandom > "$old/data/models/robot.onnx"
out="$("$BASH_BIN" "$CS" backup 2>&1)" || fail "backup: exit $?"; bk2="$(ls "$old"/backups/*.tar.gz)"
expect "the app can tell when the last backup was" "$(cat "$old/data/config/last-backup.json")" '^\{"at": [0-9]{10}\}$'
printf '#!/usr/bin/env bash\ncase " $* " in *" -czf - "*) "%s" "$@" | head -c 100000; exit 1;; *) exec "%s" "$@";; esac\n' "$(command -v tar)" "$(command -v tar)" | stub tar
sleep 1; out="$("$BASH_BIN" "$CS" backup 2>&1)" && fail "a cut-off backup was called good" || expect "a backup on a full disk" "$out" "couldn't pack the backup"
is "leaves no half file, and the one from before" "$(ls "$old"/backups/)" "$(basename "$bk2")"; rm "$FAKE/bin/tar"

ctrl_c "docker compose stop" "$BASH_BIN" "$CS" --yes move-media "$srv/nas/new"; runs "move-media, stopped halfway"
is "and every video is where .env says" "$(cat "$(sed -n 's/^MEDIA_DIR="\{0,1\}\([^" ]*\).*/\1/p' "$old/.env")"/2026demo/*.mp4 | tr '\n' ' ')" "video 1 video 2 video 3 "
python3 -c "import sqlite3, sys; c = sqlite3.connect(sys.argv[1]); c.execute('update users set name = \"later\"'); c.commit()" "$old/data/app.db"
for at in "docker compose stop" "mv .*data/app.db" "mv .*app.db .*/data/"; do
  : > "$FAKE/log"; ctrl_c "$at" "$BASH_BIN" "$CS" --yes restore "$bk2"; runs "restore, Ctrl+C after '$at'"
  case "$(name "$old/data/app.db" 2>&1)" in
    later) pass "nothing was replaced";;
    pat) is "and what was there is kept" "$(name "$(ls -d "$old"/before-restore-*/app.db | tail -n 1)")" later
      python3 -c "import sqlite3, sys; c = sqlite3.connect(sys.argv[1]); c.execute('update users set name = \"later\"'); c.commit()" "$old/data/app.db";;
    *) fail "no database after Ctrl+C in a restore";;
  esac
done
: > "$FAKE/log"; head -c $(($(wc -c < "$bk2") / 2)) "$bk2" > "$TMP/half.tar.gz"
out="$("$BASH_BIN" "$old/app/deploy/install.sh" --yes --dir "$old" --restore "$TMP/half.tar.gz" 2>&1)" && fail "restored half a file" || expect "install.sh --restore with half a file" "$(cat "$FAKE/log")" "!compose"
out="$("$BASH_BIN" "$CS" --yes restore "$TMP/half.tar.gz" 2>&1)" && fail "cyber-scout restored half a file" || expect "cyber-scout restore with half a file" "$out" "only part of it was copied"
is "and changed nothing" "$(name "$old/data/app.db")" later
python3 -c "import sys; b = bytearray(open(sys.argv[1], 'rb').read()); b[len(b) * 35 // 100] ^= 0x55; open(sys.argv[2], 'wb').write(b)" "$bk2" "$TMP/bad.tar.gz"      # one byte (a Mac's tar unpacks it)
: > "$FAKE/log"; out="$("$BASH_BIN" "$CS" --yes restore "$TMP/bad.tar.gz" 2>&1)" && fail "restored a damaged backup" || expect "a damaged backup" "$out" "or it is damaged" "Nothing was changed"
out="$("$BASH_BIN" "$old/app/deploy/install.sh" --yes --dir "$old" --restore "$TMP/bad.tar.gz" 2>&1)" && fail "install.sh restored a damaged backup" || expect "install.sh with a damaged backup" "$out" "or it is damaged"
expect "stopped nothing" "$(cat "$FAKE/log")" "!compose (stop|up)"; is "and replaced nothing" "$(name "$old/data/app.db")" later

# video that comes and goes while it is copied (the recorder makes and deletes segments all the time)
m="$(sed -n 's/^MEDIA_DIR="\{0,1\}\([^" ]*\).*/\1/p' "$old/.env")"          # (the move that got Ctrl+C above may have finished)
mkdir -p "$m/live"; echo a > "$m/live/1.ts"
stub rsync <<'E'
#!/usr/bin/env bash
for l in "$@"; do s="${p:-}"; p="$l"; done; mkdir -p "$l"; cp -R "$s." "$l"
[ -e "$FAKE/pruned" ] || { touch "$FAKE/pruned"; rm "${s}live/1.ts"; echo b > "${s}live/2.ts"; exit 24; }                # 24: files vanished
E
out="$("$BASH_BIN" "$CS" --yes move-media "$srv/nas/while" 2>&1)" || { fail "move-media while it records: exit $?"; echo "$out"; }
is "with the newest recording" "$(cat "$srv/nas/while/live/2.ts")" b
is "the new folder is in .env" "$(sed -n 's/^MEDIA_DIR=//p' "$old/.env" | tail -n 1)" "$srv/nas/while"
rm "$FAKE/bin/rsync"

# without rsync: a file written over in the same length after the first copy (the recorder's state files) is copied again
mkdir "$TMP/norsync"; for f in /bin/* /usr/bin/* /usr/local/bin/* /opt/homebrew/bin/*; do p="$TMP/norsync/${f##*/}"; [ ! -x "$f" ] || [ "${f##*/}" = rsync ] || [ -e "$p" ] || ln -s "$f" "$p" 2>/dev/null || true; done
echo n1 > "$srv/nas/while/live/state.json"; touch -t 202001010000 "$srv/nas/while/live/state.json"; mv "$FAKE/bin/docker" "$FAKE/docker.real"; export MED="$srv/nas/while"
stub docker <<'E'
#!/usr/bin/env bash
case "$*" in "compose stop"*) echo n2 > "$MED/live/state.json";; esac
exec "$FAKE/docker.real" "$@"
E
out="$(PATH="$FAKE/bin:$TMP/norsync" "$BASH_BIN" "$CS" --yes move-media "$srv/nas/tar" 2>&1)" || { fail "move-media without rsync: exit $?"; echo "$out"; }
is "without rsync too: what changed while it was copied" "$(cat "$srv/nas/tar/live/state.json" "$srv/nas/tar/live/2.ts" | tr '\n' ' ')" "n2 b "
[ ! -e "$srv/nas/tar/.cyber-scout-moving" ] && pass "and nothing of its own stays there" || fail "move-media left its list"
mv "$FAKE/docker.real" "$FAKE/bin/docker"

mkdir -p "$TMP/site/none"; printf 'SOURCE=git\nREPO=https://github.com/example/none.git\n' > "$old/install.conf"
out="$("$BASH_BIN" "$CS" clients 2>&1)" || true
expect "no Client published: says so, and what to do" "$out" "no Client program to hand out, and there is none at https://github.com/example/none/" "clients FOLDER"

# data/ belongs to another account (PUID): written as that one, never as root
if [ "$ME" != 0 ]; then
  echo "$old/data" > "$FAKE/theirs"; rm "$old/data/models/robot.onnx"; echo from-home > "$TMP/robot.onnx"; : > "$FAKE/log"
  mkdir -p "$old/data/downloads"; chmod 555 "$old/data/models" "$old/data/downloads"
  out="$("$BASH_BIN" "$old/app/deploy/install.sh" --yes --dir "$old" --model "$TMP/robot.onnx" 2>&1)" || { fail "data/ of another account: exit $?"; echo "$out" | tail -20; }
  is "the detector gets into another account's data/" "$(cat "$old/data/models/robot.onnx")" from-home
  expect "as that account" "$(cat "$FAKE/log")" "^as #$ME: mkdir" "^as #$ME: tee" "^as #$ME: bash" "!chown"
  chmod 555 "$old/data/config"; out="$("$BASH_BIN" "$CS" backup 2>&1)" || fail "backup of another account's data: exit $?"
  expect "last-backup.json too" "$(tail -n 3 "$FAKE/log")" "^as #$ME: tee" "^as #$ME: mv"; rm "$FAKE/theirs"
fi

# a second admin: the server stays the first one's
echo 4243 > "$FAKE/uid"; echo "4243 docker" > "$FAKE/groups"; : > "$FAKE/log"
out="$(FAKE_ROOT=1 "$BASH_BIN" "$old/app/deploy/install.sh" --yes --dir "$old" 2>&1)" || { fail "update by a second admin: exit $?"; echo "$out" | tail -20; }
expect "update by a second admin" "$out" "they stay theirs" "Cyber-Scout is running"
expect "takes nothing over" "$(cat "$FAKE/log")" "!chown (-R )?4243"
rm "$FAKE/uid"

# a recording runs: "Go?" isn't yes by itself
mkdir -p "$old/data/events/2026demo"; echo '{"state": "recording"}' > "$old/data/events/2026demo/livestream.json"; : > "$FAKE/log"
out="$(person -- "$BASH_BIN" "$old/app/deploy/install.sh" --dir "$old")" && fail "updated during a recording without a yes" || expect "install.sh asks while it records" "$out" "2026demo is being recorded" "Nothing was changed"
is "and restarted nothing" "$(cat "$FAKE/log")" ""; rm "$old/data/events/2026demo/livestream.json"

# folders that aren't what they look like
echo /gone/scout > "$FAKE/project"
out="$("$BASH_BIN" "$INSTALL" --yes --dir "$srv/moved" --port 47569 --source "$FAKE/repo" 2>&1)" && fail "took over the containers of a missing folder" || \
  expect "containers of a folder that is gone" "$out" "/gone/scout, and that folder isn't there any more" "nothing is lost" "docker compose -p cyber-scout down"
rm "$FAKE/project"
if [ "$ME" != 0 ]; then
  mkdir -p "$srv/closed/data"; chmod 000 "$srv/closed"
  out="$("$BASH_BIN" "$INSTALL" --yes --dir "$srv/closed" --source "$FAKE/repo" 2>&1)" && fail "installed over a folder it can't read" || expect "a folder it can't look into" "$out" "may not look into $srv/closed"
  chmod 755 "$srv/closed"
fi
mkdir -p "$srv/other/data"; echo "services: {}" > "$srv/other/docker-compose.yml"; echo theirs > "$srv/other/data/x"; : > "$FAKE/log"
out="$("$BASH_BIN" "$INSTALL" --uninstall --purge --yes --dir "$srv/other" 2>&1)" && fail "uninstalled something else" || expect "uninstall of another program's folder" "$out" "isn't a Cyber-Scout server"
is "leaves it alone" "$(cat "$srv/other/data/x" "$FAKE/log")" theirs

# uninstall: only what is ours, and never another folder's helper or containers
mkdir "$srv/second"; printf '[Service]\nWorkingDirectory=%s\n' "$srv/second" > "$CS_UNIT_DIR/cyber-scout-updater.service"; : > "$CS_UNIT_DIR/cyber-scout-updater.path"
echo "$srv/second" > "$FAKE/project"; echo mine > "$old/my-notes.txt"; : > "$FAKE/log"
out="$("$BASH_BIN" "$old/app/deploy/install.sh" --uninstall --purge --yes --dir "$old" 2>&1)" || fail "purge: exit $?"
expect "uninstall --purge" "$out" "belong to the server in $srv/second: left alone" "backups stay" "Still in $old: .*my-notes.txt"
is "keeps the backups and what isn't ours, nothing else" "$(cd "$old" && ls -A | tr '\n' ' ')" "backups my-notes.txt "
is "and the other server runs on" "$(grep -E 'compose|updater' "$FAKE/log" || true)" ""
is "the videos on the other disk stay" "$(cat "$srv"/nas/while/2026demo/*.mp4 | tr '\n' ' ')" "video 1 video 2 video 3 "

# ---------------------------------------------------------------- push.sh: this checkout to a "server" (a stand-in ssh)
box push; mkdir -p "$TMP/remote" "$TMP/repo" "$TMP/builds"
stub ssh <<'E'
#!/usr/bin/env bash
# runs the command here, in the pretend server's home; the first upload breaks off after 1000 bytes
while [ $# -gt 0 ]; do case "$1" in -o) shift 2;; -t) shift;; -O) exit 0;; *) break;; esac; done
shift; cd "$FAKE/../remote" || exit 255
case "$1" in *"cat >> "*) if [ ! -e "$FAKE/broke" ]; then touch "$FAKE/broke"; f="${1##*cat >> }"; f="${f%\'}"; head -c 1000 >> "$f"; cat >/dev/null; exit 255; fi;; esac
HOME="$PWD" exec bash -c "$1"
E
# (a checkout with only what matters here; the real git)
rm "$FAKE/bin/git"
cp -R "$FAKE/repo/deploy" "$FAKE/repo/site" "$TMP/repo/"; cp "$INSTALL" "$ROOT/deploy/push.sh" "$TMP/repo/deploy/"
( cd "$TMP/repo" && git init -q . && git add -A && git -c user.name=t -c user.email=t@example.org commit -qm x )
sha="$(git -C "$TMP/repo" rev-parse --short HEAD)"; echo later > "$TMP/repo/uncommitted"
echo pushed-detector > "$TMP/robot.onnx"; echo lin > "$TMP/builds/cyberscout-client-linux-x64"
out="$(CS_PUSH_WAIT=0 person -- "$BASH_BIN" "$TMP/repo/deploy/push.sh" pat@server --model "$TMP/robot.onnx" --clients "$TMP/builds" --dir "$srv/p" --port 47565)" || fail "push.sh: exit $?"
expect "push.sh" "$out" "1 files here have changes" "trying again" "from [0-9]+%" "from your laptop" "Cyber-Scout is running" "bash deploy/push.sh"
is "the detector came along" "$(cat "$srv/p/data/models/robot.onnx")" pushed-detector
is "the Client too" "$(cat "$srv/p/data/downloads/cyberscout-client-linux-x64")" lin
expect "install.conf of a push" "$(cat "$srv/p/install.conf")" "^SOURCE=push$" "^VERSION=$sha$"
[ ! -e "$srv/p/app/uncommitted" ] && [ -f "$srv/p/app/deploy/docker-compose.yml" ] && pass "the committed code, nothing else" || fail "pushed code"
out="$("$BASH_BIN" "$CS_BIN_DIR/cyber-scout" update 2>&1)" && fail "update on a pushed server" || expect "update on a pushed server says where from" "$out" "bash deploy/push.sh"

# ---------------------------------------------------------------- a downloads site made from that checkout
cp "$ROOT/site/tools/publish_downloads.sh" "$TMP/repo/site/tools/"; touch "$FAKE/broke"; mkdir -p "$TMP/repo/client/dist"; echo lin > "$TMP/repo/client/dist/cyberscout-client-linux-x64"
stub ssh <<'E'
#!/usr/bin/env bash
shift; FAKE_ROOT=1 exec bash -c "$*"
E
stub rsync <<'E'
#!/usr/bin/env bash
for l in "$@"; do s="${p:-}"; p="$l"; done; mkdir -p "${l#*:}" && cp -R "$s." "${l#*:}"
E
stub hostname <<<'echo server'
www="$srv/site"; pub() { "$BASH_BIN" "$TMP/repo/site/tools/publish_downloads.sh" http://site.example:7580 "$@" 2>&1; }
out="$(pub pat@server)" && fail "publish without a folder" || expect "publish needs to know where to" "$out" "HOST and REMOTE_DIR are required"
out="$(pub pat@server "$srv/p")" && fail "publish into a folder in use" || expect "publish into a folder with other files" "$out" "has other files in it"
[ -f "$srv/p/.env" ] && pass "and left it alone" || fail "publish touched $srv/p"
out="$(pub pat@server "$www")" || fail "publish: exit $?"
expect "publish" "$out" "no robot.onnx found" "published $sha"
expect "get.sh without a detector" "$(cat "$www/downloads/get.sh")" "CS_VERSION=$sha bash" "!--model"
expect "Client lines with the address in them" "$(cat "$www/downloads/get-client.sh")" "http://site.example:7580" "!@SITE@"
out="$(CS_MODEL_SRC="$srv/p/data/models/robot.onnx" pub pat@server "$www")" || fail "publish again: exit $?"
expect "with a detector" "$(cat "$www/downloads/get.sh" "$www/downloads/SHA256SUMS")" "--model .*robot.onnx. --model-sha256 $(sum "$TMP/robot.onnx")" "$(sum "$TMP/robot.onnx")  robot.onnx"
for f in get.sh get-client.sh; do "$BASH_BIN" -n "$www/downloads/$f" || fail "$f doesn't parse"; done
( cd "$www/downloads" && while read -r h f; do [ "$(sum "$f")" = "$h" ] || exit 1; done < SHA256SUMS ) && pass "all its checksums" || fail "its checksums"
# the whole way: the one-liner of that site
mkdir -p "$FAKE/www/site.example:7580"; cp -R "$www/downloads" "$FAKE/www/site.example:7580/"; touch "$FAKE/sudo-ok"
out="$(cat "$www/downloads/get.sh" | "$BASH_BIN" -s -- --yes --dir "$srv/one" --port 47566 2>&1)" || fail "one-liner: exit $?"
expect "the one-liner of that site" "$out" "SHA-256 checked" "Cyber-Scout is running" "!Still missing"
expect "and where updates come from" "$(cat "$srv/one/install.conf")" "^SOURCE=site$" "^SITE=http://site.example:7580$" "^VERSION=$sha$"

echo
[ "$fails" = 0 ] && echo "all server checks passed" || { echo "$fails server check(s) failed"; exit 1; }
