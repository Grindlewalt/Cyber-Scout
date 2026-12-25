# shellcheck shell=bash
# Stand-ins for a Linux server, so the installer and the cyber-scout command run for real without touching this machine:
# a box where the user may use sudo but isn't in the docker group, with a nearly full system disk, a big second disk and
# two graphics cards, the second of which containers only get through CDI.  Sourced by the tests; needs $TMP.
#
#   $FAKE/bin        the stand-ins (first in PATH)         $FAKE/log     every call that would change the machine
#   $FAKE/disks      "device type free_kb mount" lines     $FAKE/groups  the user's groups
#   $FAKE/www/HOST/  what curl finds at http://HOST/       $FAKE/repo    what `git clone` copies
#   $FAKE/project    the folder running containers belong to   $FAKE/uid  another user id than the real one
#   $FAKE/units      the systemd units (none)
FAKE="$TMP/fake"; mkdir -p "$FAKE/bin" "$FAKE/www"; : > "$FAKE/log"
export FAKE CS_BIN_DIR="$FAKE/usrbin" CS_SYSTEMD_DIR="$FAKE/bin" CS_UNIT_DIR="$FAKE/units"
mkdir -p "$CS_BIN_DIR" "$CS_UNIT_DIR"
echo "wheel people" > "$FAKE/groups"
stub() { cat > "$FAKE/bin/$1"; chmod +x "$FAKE/bin/$1"; }

stub uname <<'E'
#!/usr/bin/env bash
case "${1:-}" in -m) echo x86_64;; *) echo Linux;; esac
E
stub id <<'E'
#!/usr/bin/env bash
case "$*" in -nG*) cat "$FAKE/groups";; -u) cat "$FAKE/uid" 2>/dev/null || exec /usr/bin/id -u;; *) exec /usr/bin/id "$@";; esac
E
stub sudo <<'E'
#!/usr/bin/env bash
# asks for the password once (when it may), then runs the rest as "root" (FAKE_ROOT)
[ "${1:-}" = "-n" ] && { shift; [ -e "$FAKE/sudo-ok" ] || { echo "sudo: a password is required" >&2; exit 1; }; }
if [ ! -e "$FAKE/sudo-ok" ]; then printf '[sudo] password: ' >/dev/tty; read -r _ </dev/tty; echo x >> "$FAKE/passwords"; touch "$FAKE/sudo-ok"; fi
[ "${1:-}" = "-v" ] && exit 0
if [ "${1:-}" = "-u" ]; then                                    # another user, not root: may write where only that one may
  echo "as $2: $3" >> "$FAKE/log"; [ ! -e "$FAKE/theirs" ] || chmod -R u+w "$(cat "$FAKE/theirs")"; shift 2; exec "$@"
fi
FAKE_ROOT=1 exec "$@"
E
stub chown <<'E'
#!/usr/bin/env bash
echo "chown $*" >> "$FAKE/log"
E
stub usermod <<'E'
#!/usr/bin/env bash
[ "${FAKE_ROOT:-}" = 1 ] || exit 1
echo "usermod $*" >> "$FAKE/log"; echo "$(cat "$FAKE/groups") docker" > "$FAKE/groups"
E
stub getent <<'E'
#!/usr/bin/env bash
[ "$1" = passwd ] && [ "$2" != 4242 ]
E
stub systemctl <<'E'
#!/usr/bin/env bash
exit 0
E
for f in tailscale nvidia-ctk ss; do printf '#!/usr/bin/env bash\nexit %s\n' "$([ $f = tailscale ] && echo 1 || echo 0)" | stub $f; done
stub ip <<'E'
#!/usr/bin/env bash
echo "1.1.1.1 via 192.168.1.1 dev eth0 src 192.168.1.20 uid 1000"
E
stub tput <<'E'
#!/usr/bin/env bash
echo 400
E
stub nproc <<'E'
#!/usr/bin/env bash
cat "$FAKE/cores" 2>/dev/null || echo 32
E
stub df <<'E'
#!/usr/bin/env bash
# df -PkT (all) or df -Pk PATH (the longest mount that holds it)
if [ "$1" = -PkT ]; then
  echo "Filesystem Type 1024-blocks Used Available Capacity Mounted on"
  while read -r dev type free m; do echo "$dev $type 99999999999 1 $free 9% $m"; done < "$FAKE/disks"; exit 0
fi
best=""; p="$2/"
while read -r dev type free m; do
  case "$p" in "${m%/}/"*) [ "${#m}" -ge "${#best}" ] && { best="$m"; b="$dev 99999999999 1 $free 9% $m"; };; esac
done < "$FAKE/disks"
printf 'Filesystem 1024-blocks Used Available Capacity Mounted on\n%s\n' "$b"
E
stub nvidia-smi <<'E'
#!/usr/bin/env bash
[ -e "$FAKE/no-gpu" ] && exit 9
case "$*" in
  -L) printf 'GPU 0: NVIDIA GeForce RTX 3060 Ti (UUID: GPU-a)\nGPU 1: NVIDIA GeForce RTX 3060 (UUID: GPU-b)\n';;
  *query-gpu=name*) printf 'NVIDIA GeForce RTX 3060 Ti\nNVIDIA GeForce RTX 3060\n';;
esac
E
stub git <<'E'
#!/usr/bin/env bash
for l in "$@"; do :; done                                      # l = the last argument
case " $* " in
  *" clone "*) [ -d "$FAKE/repo" ] && cp -R "$FAKE/repo" "$l";;
  *" rev-parse "*) echo c10ned1;;
  *) exit 0;;
esac
E
stub curl <<'E'
#!/usr/bin/env bash
out="" url=""; while [ $# -gt 0 ]; do case "$1" in -o) out="$2"; shift;; --retry|--max-time|--connect-timeout) shift;; http*) url="$1";; esac; shift; done
echo "curl $url" >> "$FAKE/curl.log"
case "$url" in
  */app/v1/health) echo '{"ok": true}'; exit 0;;
  http://127.0.0.1:*/) exit 0;;
esac
f="$FAKE/www/${url#*://}"
[ -f "$f" ] || { echo "curl: (22) 404 $url" >&2; exit 22; }
if [ -n "$out" ]; then cp "$f" "$out"; else cat "$f"; fi
E
stub docker <<'E'
#!/usr/bin/env bash
[ "${FAKE_ROOT:-}" = 1 ] || { echo "permission denied while trying to connect to the Docker daemon socket" >&2; exit 1; }
hook_err() { echo "nvidia-container-cli: mount error: failed to add device rules: unable to generate new device filter program" >&2; exit 125; }
case "$*" in
  "info --format "*Runtimes*) echo "nvidia runc";;
  "info --format "*OSType*) echo linux;;
  "info --format "*DockerRootDir*) echo /var/lib/docker;;
  "info --format "*MemTotal*) echo 48000000000;;
  "compose version --short") echo 2.30.0;;
  "version --format "*) echo 27.0.0;;
  *'--gpus "device=0" '*) echo "GPU 0: Fake A";;
  *--gpus*) hook_err;;
  *"--device nvidia.com/gpu="[01]" "*) echo "GPU: Fake";;
  "compose exec -T "*nvidia-smi*) echo "GPU 0: Fake A (UUID: x)";;
  "ps -a --filter label=com.docker.compose.project="*) cat "$FAKE/project" 2>/dev/null;;       # the folder its containers came from
  "compose ps -a "*)
    [ -e "$FAKE/up" ] && printf '%s running\n' worker recorder api web
    for i in 0 1; do grep -q "^PROCESSORS_GPU$i=1" .env && echo "processor-gpu$i running"; done;;
  "compose ps "*) [ -e "$FAKE/up" ] && printf '%s\n' worker recorder api web;;
  "compose up"*)
    echo "docker $* [in $PWD]" >> "$FAKE/log"
    [ ! -e "$FAKE/up-fails" ] || { echo " Container cs-test-worker Starting"; hook_err; }
    touch "$FAKE/up"; echo " Container cyber-scout-api Started"
    [ -e data/app.db ] || echo "ab12-cd34-ef56" > data/setup-code.txt;;
  "compose build"*|"compose stop"*|"compose restart"*|"compose down"*) echo "docker $* [in $PWD]" >> "$FAKE/log";;
esac
exit 0
E
