#!/usr/bin/env bash
# Installs a worker release on the worker machine, switches to it, and goes back to the previous release by itself
# when the new one does not start. Run as root on the droplet (deploy.sh does it over SSH):
#   install-release.sh install <worker.cjs> <sha256> <version>
#   install-release.sh rollback        back to the release before the current one
#   install-release.sh status          which releases there are, and which one runs
# Releases live in /opt/orqestra-worker/releases/<version>/worker.cjs; /opt/orqestra-worker/current points at one.
# The worker finishes the run in progress before it stops (at most TimeoutStopSec, 15 minutes); a run cut off then is
# resumed from its journal.
set -euo pipefail
BASE=${ORQ_WORKER_BASE:-/opt/orqestra-worker}
SERVICE=${ORQ_WORKER_SERVICE:-orqestra-worker}
KEEP=5
HISTORY=$BASE/history
[ "$(id -u)" = 0 ] || { echo "Run as root."; exit 2; }
mkdir -p "$BASE/releases"
touch "$HISTORY"

current() { readlink "$BASE/current" 2>/dev/null | xargs -r basename; }
switch_to() {
  ln -sfn "$BASE/releases/$1" "$BASE/current.new"
  mv -T "$BASE/current.new" "$BASE/current"
}
# Started: the service is active, the worker said it is ready, and it reported no error in its first 30 seconds.
healthy() {
  local since=$1 id
  id=$(grep -E '^ORQ_WORKER_ID=' /etc/orqestra/worker.env | cut -d= -f2-)
  for _ in $(seq 1 45); do
    if journalctl -u "$SERVICE" --since "$since" -o cat | grep -qx "worker $id ready"; then
      sleep 30
      systemctl is-active -q "$SERVICE" || return 1
      if journalctl -u "$SERVICE" --since "$since" -o cat | grep -q '^worker error:'; then return 1; fi
      return 0
    fi
    systemctl is-failed -q "$SERVICE" && return 1
    sleep 2
  done
  return 1
}
restart() {
  local since
  since=$(date '+%Y-%m-%d %H:%M:%S')
  systemctl restart "$SERVICE"
  healthy "$since"
}

case "${1:-}" in
  install)
    file=${2:?worker.cjs}; sum=${3:?sha256}; version=${4:?version}
    [[ "$version" =~ ^[A-Za-z0-9._-]{1,64}$ ]] || { echo "Bad version name."; exit 2; }
    [[ "$sum" =~ ^[0-9a-f]{64}$ ]] || { echo "Bad checksum."; exit 2; }
    echo "$sum  $file" | sha256sum -c --quiet - || { echo "The file does not match its checksum: nothing installed."; exit 1; }
    [ -e "$BASE/releases/$version" ] && { echo "Release $version exists already."; exit 1; }
    mkdir -p "$BASE/releases/$version"
    install -o root -g root -m 0644 "$file" "$BASE/releases/$version/worker.cjs"
    echo "$sum" > "$BASE/releases/$version/SHA256"
    previous=$(current || true)
    switch_to "$version"
    echo "Switched to $version${previous:+ (was $previous)}; restarting the worker (it finishes the run in progress first, at most 15 minutes)."
    if restart; then
      echo "$version" >> "$HISTORY"
      echo "Release $version runs."
    else
      echo "Release $version did not start cleanly."
      journalctl -u "$SERVICE" -n 30 -o cat | grep -vE 'JWT|KEY|SECRET' || true
      if [ -n "$previous" ]; then
        switch_to "$previous"
        restart && echo "Back on $previous." || echo "The previous release $previous does not start either: look at journalctl -u $SERVICE."
      fi
      # A release that never ran is not kept: nothing can go back to it.
      rm -rf -- "${BASE:?}/releases/${version:?}"
      exit 1
    fi
    # Keep the last releases that ran (and always the one that runs).
    keep=$(tail -n "$KEEP" "$HISTORY")
    for dir in "$BASE"/releases/*; do
      name=$(basename "$dir")
      grep -qx -- "$name" <<<"$keep" || rm -rf -- "${BASE:?}/releases/${name:?}"
    done
    ;;
  rollback)
    # The history holds the releases that ran, in order: going back drops the last one.
    now=$(current) || { echo "No release runs."; exit 1; }
    before=$(grep -vx -- "$now" "$HISTORY" | tail -n 1 || true)
    [ -n "$before" ] && [ -d "$BASE/releases/$before" ] || { echo "There is no earlier release that ran."; exit 1; }
    switch_to "$before"
    if restart; then
      awk -v n="$now" '$0 != n' "$HISTORY" > "$HISTORY.new" && mv "$HISTORY.new" "$HISTORY"
      echo "Back on $before (was $now)."
    else
      switch_to "$now"; restart || true
      echo "$before did not start cleanly; staying on $now. Look at journalctl -u $SERVICE."; exit 1
    fi
    ;;
  status)
    echo "Running: $(current || echo none)"
    echo "Releases that ran, oldest first:"
    cat "$HISTORY"
    systemctl is-active "$SERVICE" || true
    ;;
  *)
    sed -n '2,9p' "$0"; exit 2 ;;
esac
