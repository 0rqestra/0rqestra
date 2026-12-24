#!/usr/bin/env bash
# Updates the DEV hosting worker to the build of pull request 473, in one step, on the worker machine. Run as root:
#   bash update-dev-worker.sh
# It builds worker.cjs from the pinned commit of the public repository inside a throwaway container, and installs it only
# when it is byte for byte what CI built (the checksum below). Then it restarts orqestra-worker-dev, and goes back to the
# release before by itself when the new one does not come up. The Commercial worker's folder, settings and service are
# never touched, and no secret is read or printed.
set -euo pipefail
COMMIT=119f2853ce2e0a4a91a3132698cd4ee6465a8a7f
SHA=b6c15b539c2949c04a9e2503ad19301a2e4195b25ccf442a030dd4b1ca206107
VERSION=pr473-${COMMIT:0:7}
BASE=/opt/orqestra-worker-dev
die() { printf 'stopped: %s\n' "$*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || die "run as root"
command -v docker >/dev/null && command -v node >/dev/null || die "docker and node are needed (the worker machine has both)"
[ -f /etc/systemd/system/orqestra-worker-dev.service ] || die "the Dev worker is not set up on this machine"

work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
mkdir "$work/src"
curl -fsSL "https://codeload.github.com/SEASTICK/0rqestra/tar.gz/$COMMIT" | tar xz -C "$work/src" --strip-components=1

echo "Building (a few minutes)..."
# Its own limits, so the workers on the machine keep their memory and processor.
docker run --rm --memory 1500m --cpus 1 -v "$work/src:/w" -w /w node:24-bookworm \
  sh -c 'npm ci --ignore-scripts --no-audit --no-fund >/dev/null && npm --prefix apps/cloud run build >/dev/null'
built="$work/src/apps/cloud/dist/worker.cjs"
echo "$SHA  $built" | sha256sum -c - >/dev/null || die "the build is not what CI built: nothing installed"

installer="$work/src/apps/cloud/deploy/install-dev-release.sh"
previous=$(basename "$(readlink "$BASE/current" 2>/dev/null || echo none)")
if [ -f "$BASE/releases/$VERSION/worker.cjs" ]; then bash "$installer" switch "$VERSION"
else bash "$installer" install "$built" "$SHA" "$VERSION"; fi

since=$(date '+%Y-%m-%d %H:%M:%S')
systemctl restart orqestra-worker-dev
for _ in $(seq 1 30); do
  sleep 2
  if journalctl -u orqestra-worker-dev --since "$since" --no-pager | grep -q ' ready'; then
    echo "The Dev worker runs $VERSION. Before it: $previous."
    echo "Commercial worker: $(systemctl is-active orqestra-worker || true)"
    exit 0
  fi
done
journalctl -u orqestra-worker-dev --since "$since" --no-pager | tail -n 20 >&2
if [ "$previous" != none ] && [ "$previous" != "$VERSION" ]; then
  bash "$installer" switch "$previous"
  systemctl restart orqestra-worker-dev
  die "the new release did not come up: back on $previous"
fi
die "the new release did not come up, and there is no earlier one to go back to"
