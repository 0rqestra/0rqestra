#!/usr/bin/env bash
# Installs a build of worker.cjs for the DEV hosting worker, next to the Commercial worker's releases and never in place of them. Run as root on the droplet:
#   install-dev-release.sh install <worker.cjs> <sha256> <version>
#   install-dev-release.sh switch <version>     go to a release that is already installed (for example the one before)
#   install-dev-release.sh status               which releases there are, which one the Dev service would run, and whether its file still matches its checksum
# Releases live in /opt/orqestra-worker-dev/releases/<version>/worker.cjs; /opt/orqestra-worker-dev/current points at one (orqestra-worker-dev.service runs that path).
# What it never does: read, write or switch anything under /opt/orqestra-worker (the Commercial worker's releases and its "current" link), touch /etc/orqestra, or
# start, stop, restart, enable or reload any service. Starting the Dev worker is a separate step that waits for the checks (docs/hosting-dev-worker-registrering.md).
# A build is accepted only when its checksum matches the one given AND it says it has hosting support: run with ORQ_MODE=hosting and no settings, a build that has
# hosting asks for "ORQ_HOSTING (the hosting mode needs hosting switched on)"; a build from before hosting does not, and is refused.
set -euo pipefail
umask 022
[ "${ORQ_SETUP_TEST:-}" = 1 ] || PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
BASE=${ORQ_DEV_WORKER_BASE:-/opt/orqestra-worker-dev}
COMMERCIAL=${ORQ_COMMERCIAL_BASE:-/opt/orqestra-worker}
NODE=${ORQ_NODE:-node}
KEEP=5
HISTORY=$BASE/history
say() { printf '%s\n' "$*"; }
die() { printf 'refused: %s\n' "$*" >&2; exit 2; }

[ "${ORQ_SETUP_TEST:-}" = 1 ] || [ "$(id -u)" -eq 0 ] || die "run as root"
# The Commercial worker's folder is not ours: not as the base, not inside it.
case "$BASE" in "$COMMERCIAL" | "$COMMERCIAL"/* | "") die "the base must not be the Commercial worker's folder" ;; esac

current() {
  local target
  target=$(readlink "$BASE/current" 2>/dev/null) || return 1
  [ -n "$target" ] && basename "$target"
}
switch_to() {
  ln -sfn "$BASE/releases/$1" "$BASE/current.new"
  mv -Tf "$BASE/current.new" "$BASE/current" 2>/dev/null || mv -fh "$BASE/current.new" "$BASE/current"
}
valid_version() { [[ "$1" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$ ]]; }
sha_of() { (sha256sum "$1" 2>/dev/null || shasum -a 256 "$1") | awk '{ print $1 }'; }

# The file is a worker with hosting. Nothing from the file is trusted before its checksum has matched; it is then started once, with NO settings and
# an empty environment, and must stop at once with the list of what is missing (exit 2), the way the build in CI is checked.
has_hosting() {
  local out code
  set +e
  out=$(env -i PATH="$PATH" ORQ_MODE=hosting "$NODE" "$1" 2>&1)
  code=$?
  set -e
  [ "$code" -eq 2 ] && grep -q 'the hosting mode needs hosting switched on' <<<"$out"
}

case "${1:-}" in
  install)
    file=${2:?worker.cjs}; sum=${3:?sha256}; version=${4:?version}
    valid_version "$version" || die "bad version name"
    [[ "$sum" =~ ^[0-9a-f]{64}$ ]] || die "bad checksum"
    [ -f "$file" ] && [ ! -L "$file" ] || die "$file is not a plain file"
    [ "$(sha_of "$file")" = "$sum" ] || { echo "The file does not match its checksum: nothing installed." >&2; exit 1; }
    has_hosting "$file" || { echo "This worker.cjs does not have hosting support (or does not start): nothing installed." >&2; exit 1; }
    mkdir -p "$BASE/releases"
    [ ! -e "$BASE/releases/$version" ] || die "release $version exists already"
    previous=$(current || true)
    mkdir "$BASE/releases/$version"
    install -o root -g root -m 0644 "$file" "$BASE/releases/$version/worker.cjs" 2>/dev/null || install -m 0644 "$file" "$BASE/releases/$version/worker.cjs"
    printf '%s\n' "$sum" > "$BASE/releases/$version/SHA256"
    # What was copied is checked again, in its place.
    [ "$(sha_of "$BASE/releases/$version/worker.cjs")" = "$sum" ] || { rm -rf -- "${BASE:?}/releases/${version:?}"; echo "The copy does not match: nothing installed." >&2; exit 1; }
    switch_to "$version"
    touch "$HISTORY"
    printf '%s\n' "$version" >> "$HISTORY"
    say "Installed $version${previous:+ (was $previous)} and pointed $BASE/current at it."
    say "Nothing was started, stopped or reloaded. The Commercial worker's folder and service were not touched."
    # Keep the last releases (and always the one that is current).
    keep=$(tail -n "$KEEP" "$HISTORY")
    for dir in "$BASE"/releases/*; do
      name=$(basename "$dir")
      [ "$name" = "$version" ] && continue
      grep -qx -- "$name" <<<"$keep" || rm -rf -- "${BASE:?}/releases/${name:?}"
    done
    ;;
  switch)
    version=${2:?version}
    valid_version "$version" || die "bad version name"
    [ -f "$BASE/releases/$version/worker.cjs" ] || die "release $version is not installed"
    [ "$(sha_of "$BASE/releases/$version/worker.cjs")" = "$(cat "$BASE/releases/$version/SHA256" 2>/dev/null)" ] || { echo "Release $version no longer matches its checksum: not switching." >&2; exit 1; }
    switch_to "$version"
    say "$BASE/current now points at $version. Nothing was restarted."
    ;;
  status)
    now=$(current || true)
    say "Dev release: ${now:-none}"
    if [ -n "$now" ] && [ -f "$BASE/releases/$now/worker.cjs" ]; then
      if [ "$(sha_of "$BASE/releases/$now/worker.cjs")" = "$(cat "$BASE/releases/$now/SHA256" 2>/dev/null)" ]; then say "its file matches the checksum it was installed with: $(cat "$BASE/releases/$now/SHA256")"; else say "ITS FILE DOES NOT MATCH ITS CHECKSUM"; fi
    fi
    say "Releases that were installed, oldest first:"
    [ -f "$HISTORY" ] && cat "$HISTORY" || say "(none)"
    ;;
  *)
    sed -n '2,6p' "$0"; exit 2 ;;
esac
