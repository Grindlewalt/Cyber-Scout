#!/bin/sh
# Worker entrypoint. yt-dlp is pinned (with hashes) in the image: no `pip install -U` at start (security audit
# finding 3); to update it, bump live/requirements-ytdlp.txt and rebuild.
set -e
# run as the host user (PUID/PGID) so everything in ./data stays editable on the host
PUID="${PUID:-1000}"; PGID="${PGID:-1000}"
mkdir -p "$DATA"
# -h / -P: change symlinks themselves and never follow them out of DATA (a planted link must not hand root's files
# to PUID; security audit finding 5)
chown -R -h -P "$PUID:$PGID" "$DATA"
# The media folder is somebody's big disk: never walk it. Docker makes a missing one as root, and then no recording or
# clip could be saved: hand over just that folder. Anything else that can't be written is said, not changed.
MEDIA="${MEDIA:-/media}"
can_write() { setpriv --reuid="$PUID" --regid="$PGID" --clear-groups test -w "$MEDIA"; }
if [ -d "$MEDIA" ] && ! can_write; then
  if [ "$(stat -c %u "$MEDIA")" = 0 ] && [ -z "$(ls -A "$MEDIA")" ]; then chown -h "$PUID:$PGID" "$MEDIA" || true; fi
  can_write || echo "WARNING: the media folder (MEDIA_DIR in .env) can't be written by user $PUID:$PGID, so no video is kept or" \
    "recorded. On the server: sudo chown $PUID:$PGID <that folder>, then restart" >&2
fi
export HOME=/tmp
exec setpriv --reuid="$PUID" --regid="$PGID" --clear-groups --no-new-privs python -u /app/live/worker.py "$@"
