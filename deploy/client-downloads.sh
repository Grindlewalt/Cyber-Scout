#!/usr/bin/env bash
# Fill a folder with what a laptop needs to install the Cyber-Scout Client: the builds, get-client.sh / get-client.ps1
# (from site/tools/get-client.*.in), SHA256SUMS, VERSION and README.txt.  Used by install.sh and `cyber-scout clients`
# (data/downloads, which the server's own web container hands out at /downloads/ without a sign-in) and by
# site/tools/publish_downloads.sh (a separate downloads site).  Never the code or the detector: those aren't for everyone.
#
#   bash deploy/client-downloads.sh --out DIR [--from DIR|URL]... [--version "SHA [DAY]"] [--site URL] [--server URL]
#
# --from   where the builds are: a folder (client/dist, a USB stick) or a URL with the files and their SHA256SUMS (a
#          downloads site, a GitHub release). A build that is already in DIR stays unless --from has another one.
# --site   the address the files are served at. Default: @SITE@, which the server's web container replaces with the
#          address each laptop asked at (web/nginx.conf), so the lines work on the LAN, over a VPN and in public.
# --server the server a fresh Client connects to. Default: the same address as --site.
# Exit 1 = no Client build in DIR afterwards (nothing to hand out: VERSION isn't written, and the app says so).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT="" SITE="" SERVER="" SERVER_SET=0 VER="" FROM=()
die() { echo "client-downloads: $*" >&2; exit 2; }
while [ $# -gt 0 ]; do
  case "$1" in
    --out) OUT="${2:?}"; shift 2;;
    --from) FROM+=("${2:?}"); shift 2;;
    --site) SITE="${2:?}"; shift 2;;
    --server) SERVER="${2-}"; SERVER_SET=1; shift 2;;
    --version) VER="${2-}"; shift 2;;
    -h|--help) sed -n '2,/^set -euo/p' "${BASH_SOURCE[0]}" | sed -e '$d' -e 's/^# \{0,1\}//'; exit 0;;
    *) die "unknown option: $1";;
  esac
done
[ -n "$OUT" ] || die "--out DIR is needed"
SITE="${SITE:-@SITE@}"; SITE="${SITE%/}"; [ "$SERVER_SET" = 1 ] || SERVER="$SITE"
VER="$(printf '%s' "$VER" | tr -cd 'A-Za-z0-9 ._-')"; SHA="${VER%% *}"; DAY="${VER#* }"; [ "$DAY" != "$VER" ] || DAY="$(date +%Y-%m-%d)"
SHA="${SHA:-unknown}"
BUILDS="cyberscout-client-windows-x64.exe cyberscout-client-macos-arm64 cyberscout-client-macos-x64 cyberscout-client-linux-x64 cyberscout-android.apk"
sum() { (sha256sum "$1" 2>/dev/null || shasum -a 256 "$1") | cut -d' ' -f1; }
csum() { if [ -f "$OUT/$1" ]; then sum "$OUT/$1"; fi; }
mkdir -p "$OUT"
work="$(mktemp -d)"; trap 'rm -rf "$work"' EXIT

take() {  # take FILE NAME: into OUT in one step, so nobody downloads half a build
  local t; t="$(mktemp "$OUT/.part.XXXXXX")"       # (a new file each time: never through a link that somebody put there)
  cp "$1" "$t" && chmod 644 "$t" && mv -f "$t" "$OUT/$2" || { rm -f "$t"; return 1; }; echo "  $2"
}
for src in "${FROM[@]+"${FROM[@]}"}"; do
  case "$src" in
    http://*|https://*)
      src="${src%/}"
      if ! curl -fsSL --retry 2 --connect-timeout 10 -o "$work/sums" "$src/SHA256SUMS"; then echo "  nothing to get at $src"; continue; fi
      for f in $BUILDS; do
        want="$(awk -v f="$f" '$2 == f || $2 == "*" f {print $1}' "$work/sums" | head -n 1)"
        [ -n "$want" ] || continue
        [ "$(csum "$f")" != "$want" ] || { echo "  $f (already here)"; continue; }
        curl -fsSL --retry 3 --connect-timeout 10 -o "$work/$f" "$src/$f" || { echo "  $f: the download failed" >&2; continue; }
        if [ "$(sum "$work/$f")" = "$want" ]; then take "$work/$f" "$f"; else echo "  $f doesn't match its checksum: left out" >&2; fi
        rm -f "$work/$f"
      done;;
    *)
      [ -d "$src" ] || die "--from: no such folder: $src"
      for f in $BUILDS; do
        [ -f "$src/$f" ] || continue
        if [ -f "$src/$f.sha256" ] && [ "$(cut -d' ' -f1 "$src/$f.sha256")" != "$(sum "$src/$f")" ]; then
          echo "  $f doesn't match its .sha256: left out" >&2; continue
        fi
        take "$src/$f" "$f"
      done;;
  esac
done

have=""
for f in $BUILDS; do [ ! -f "$OUT/$f" ] || have="$have $f"; done
if [ -z "$have" ]; then
  rm -f "$OUT/VERSION" "$OUT/SHA256SUMS" "$OUT/get-client.sh" "$OUT/get-client.ps1"
  echo "no Client builds in $OUT" >&2; exit 1
fi

shown="${SERVER:-none, the Client asks}"
for f in get-client.sh get-client.ps1; do
  t="$ROOT/site/tools/$f.in"
  [ -f "$t" ] || die "no $t"
  sed -e "s|@SITE@|$SITE|g" -e "s|@SHA@|$SHA|g" -e "s|@DAY@|$DAY|g" -e "s|@SERVER@|$SERVER|g" -e "s|@SERVER_SHOWN@|$shown|g" \
      -e "s|@SHA_macos_arm64@|$(csum cyberscout-client-macos-arm64)|g" -e "s|@SHA_macos_x64@|$(csum cyberscout-client-macos-x64)|g" \
      -e "s|@SHA_linux_x64@|$(csum cyberscout-client-linux-x64)|g" \
      -e "s|@SHA_windows_x64@|$(csum cyberscout-client-windows-x64.exe)|g" "$t" > "$work/$f"
  if grep -qv '^@SITE@$' < <(grep -o '@[A-Za-z_0-9]*@' "$work/$f"); then die "unfilled placeholder in $t: $(grep -o '@[A-Za-z_0-9]*@' "$work/$f" | grep -v '^@SITE@$' | head -n 1)"; fi
  if [ "$SITE" != @SITE@ ] && grep -q '@SITE@' "$work/$f"; then die "unfilled @SITE@ in $t"; fi
  take "$work/$f" "$f" >/dev/null
done
# (get-client.* aren't in it when the web container still fills in the address: their checksum differs per address)
( cd "$OUT"; [ "$SITE" = @SITE@ ] || have="$have get-client.sh get-client.ps1"
  for f in $have; do echo "$(sum "$f")  $f"; done ) > "$work/SHA256SUMS"
take "$work/SHA256SUMS" SHA256SUMS >/dev/null
{
  echo "Cyber-Scout Client ($SHA, $DAY)"
  echo
  echo "Install it with one line (it starts by itself afterwards). The app gives you the same line with your sign-in in"
  echo "it: Admin -> Teammates, or Machines -> Add a machine."
  echo "  macOS / Linux:        curl -fsSL $SITE/downloads/get-client.sh | bash"
  echo "  Windows (PowerShell): irm $SITE/downloads/get-client.ps1 | iex"
  echo
  echo "Files:"
  for f in $have; do echo "  $f"; done
} > "$work/README.txt"
take "$work/README.txt" README.txt >/dev/null
echo "$SHA $DAY $SITE" > "$work/VERSION"; take "$work/VERSION" VERSION >/dev/null       # last: it says the folder is complete
echo "ready in $OUT:$have"
