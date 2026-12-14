#!/usr/bin/env bash
# Builds the worker from this checkout, tests it, and installs it on the worker machine as a new release, which
# goes back to the previous release by itself if it does not start (install-release.sh). Run from the repository:
#   apps/cloud/deploy/deploy.sh root@<droplet>             deploy the checked-out commit
#   apps/cloud/deploy/deploy.sh root@<droplet> rollback    back to the release before
#   apps/cloud/deploy/deploy.sh root@<droplet> status
# It needs only your SSH access to the machine; no key or token passes through it.
set -euo pipefail
host=${1:?root@<droplet>}
action=${2:-deploy}
cd "$(git rev-parse --show-toplevel)"
remote() { ssh -o BatchMode=yes "$host" "$@"; }

# The installer, the health check and the services, kept in step with this checkout.
scp -q apps/cloud/deploy/install-release.sh "$host:/usr/local/sbin/orqestra-install-release"
scp -q apps/cloud/deploy/orqestra-health.sh "$host:/usr/local/sbin/orqestra-health"
scp -q apps/cloud/deploy/verify-server.sh "$host:/usr/local/sbin/orqestra-verify"
scp -q apps/cloud/deploy/orqestra-worker.service apps/cloud/deploy/orqestra-health.service apps/cloud/deploy/orqestra-health.timer "$host:/etc/systemd/system/"
remote 'chmod 0755 /usr/local/sbin/orqestra-install-release /usr/local/sbin/orqestra-health /usr/local/sbin/orqestra-verify && systemctl daemon-reload && systemctl enable -q orqestra-worker && systemctl enable -q --now orqestra-health.timer'

case "$action" in
  rollback|status) remote /usr/local/sbin/orqestra-install-release "$action"; exit ;;
  deploy) ;;
  *) echo "Unknown action: $action"; exit 2 ;;
esac

if [ -n "$(git status --porcelain)" ]; then echo "The checkout has uncommitted changes: commit them first, so the release is a commit."; exit 1; fi
version="$(date -u +%Y%m%d-%H%M%S)-$(git rev-parse --short=10 HEAD)"
npx vitest run apps/cloud/src
npm --prefix apps/cloud run build
sum=$(sha256sum apps/cloud/dist/worker.cjs | cut -d' ' -f1)
echo "Release $version ($sum)"
scp -q apps/cloud/dist/worker.cjs "$host:/tmp/worker-$version.cjs"
remote /usr/local/sbin/orqestra-install-release install "/tmp/worker-$version.cjs" "$sum" "$version"
remote rm -f "/tmp/worker-$version.cjs"
