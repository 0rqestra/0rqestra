#!/usr/bin/env bash
# The SSH-free way to bootstrap CI deploys (docs/demo-installation.md, "Konsolvägen"): run as root in DigitalOcean's
# web console (Droplet → Access → Launch Droplet Console), on each machine once. It replaces bootstrap-ci.sh steps
# 3–7 for when no computer has working SSH; existing SSH keys and users are left as they are.
#
#   curl -fsSLo /root/orq-bootstrap.sh https://raw.githubusercontent.com/SEASTICK/0rqestra/<commit>/tools/deploy/console-bootstrap.sh
#   echo '<sha256>  /root/orq-bootstrap.sh' | sha256sum -c && bash /root/orq-bootstrap.sh <commit> worker|web
#
# What it does, stopping at the first problem:
#   1. refuses to run unless this is the expected machine (its public IP from DigitalOcean's metadata);
#   2. downloads the repository at exactly <commit> (a reviewed commit on main) and runs the read-only server checks;
#   3. makes the deploy key(s) here, in memory (/dev/shm), and runs the reviewed setup-ci.sh with the public key(s):
#      restricted users, forced commands, sudoers rules (nothing else changes);
#   4. shows each private key and the host key line ONCE, for the GitHub environment secret it belongs in, then clears
#      the screen; at the end the private keys are deleted. They never reach a file on disk, a log or the chat;
#   5. web only, after a yes: builds the web bundle from the same commit in a throwaway Node 24 container and unpacks it
#      to /root/orqestra-web, ready for deploy/install.sh (which asks for the publishable key and the beta passwords).
# Running it again makes new keys; the old ones stop working.
set -euo pipefail
umask 077
REPO="SEASTICK/0rqestra"
declare -A EXPECTED_IP=([web]=201.79.3.175 [worker]=161.35.194.152)
METADATA="${ORQ_METADATA_URL:-http://169.254.169.254/metadata/v1/interfaces/public/0/ipv4/address}"
# Overridable only for the tests (tools/deploy/console-bootstrap.test.mjs).
WORK_BASE="${ORQ_WORK_BASE:-/root}"
HOST_KEY="${ORQ_HOST_KEY:-/etc/ssh/ssh_host_ed25519_key.pub}"
commit="${1:-}"
role="${2:-}"
stop() { printf '\nSTOPPED: %s\n' "$*" >&2; exit 1; }
say() { printf '\n== %s\n' "$*"; }
[[ "$commit" =~ ^[0-9a-f]{40}$ ]] || { echo "usage: console-bootstrap.sh <40-character commit on main> worker|web" >&2; exit 2; }
[[ "$role" == worker || "$role" == web ]] || { echo "usage: console-bootstrap.sh <40-character commit on main> worker|web" >&2; exit 2; }
[ "$(id -u)" = 0 ] || stop "run as root (the DigitalOcean console logs in as root)."

say "Is this the $role machine?"
ip="$(curl -fsS --max-time 5 "$METADATA" || true)"
[ "$ip" = "${EXPECTED_IP[$role]}" ] || stop "this machine's public IP is '${ip:-unknown}', not ${EXPECTED_IP[$role]} ($role). Nothing was changed."
echo "yes: $ip"

work="$(mktemp -d "$WORK_BASE/orqestra-bootstrap.XXXXXX")"
keys="$(mktemp -d /dev/shm/orqestra-keys.XXXXXX)"
cleanup() {
  find "$keys" -type f -exec shred -u {} + 2>/dev/null || rm -f "$keys"/*
  rm -rf "$keys" "$work"
}
trap cleanup EXIT

say "Repository at $commit"
curl -fsSL --max-time 120 "https://codeload.github.com/$REPO/tar.gz/$commit" | tar -xz -C "$work" --strip-components=1
[ -f "$work/tools/deploy/console-bootstrap.sh" ] || stop "that commit does not have this script; use a commit on main from after it was merged."
cmp -s "$0" "$work/tools/deploy/console-bootstrap.sh" || stop "this script differs from the one in $commit; download it again for that commit."

host_line="$ip $(cut -d' ' -f1-2 "$HOST_KEY")"

# Shows one secret for one GitHub environment, waits for Enter, then clears the screen.
show() { # show <environment> <secret name> <file or ->  (- reads the value from the 4th argument)
  local env="$1" name="$2" src="$3"
  clear || true
  printf '\nGitHub → SEASTICK/0rqestra → Settings → Environments → %s → Add environment secret\n' "$env"
  printf 'Name:  %s\nValue: everything between the lines below (the lines themselves excluded)\n' "$name"
  printf -- '---------------------------------------------------------------- 8< ----\n'
  if [ "$src" = - ]; then printf '%s\n' "$4"; else cat "$src"; fi
  printf -- '---------------------------------------------------------------- 8< ----\n'
  read -r -p "Press Enter when the secret is saved (the screen is then cleared) " _
  clear || true
}

newkey() { ssh-keygen -q -t ed25519 -N '' -C "orqestra-$1-deploy" -f "$keys/$1"; }

if [ "$role" = worker ]; then
  say "Server checks (read-only; worker.env and worker.cjs are expected to be missing before the first deploy)"
  bash "$work/apps/cloud/deploy/verify-server.sh" || echo "(see the lines above: only worker.env / worker.cjs may fail now)"
  read -r -p "Continue with the deploy user? [y/N] " yes; [ "$yes" = y ] || stop "stopped before any change."
  say "Deploy user orqworker-deploy"
  newkey worker
  WORKER_DEPLOY_PUBKEY="$(cat "$keys/worker.pub")" bash "$work/apps/cloud/deploy/setup-ci.sh"
  show worker-production WORKER_DEPLOY_KEY "$keys/worker"
  show worker-production WORKER_KNOWN_HOSTS - "$host_line"
  say "Done. Next: worker.env (docs/demo-installation.md, section 4, step 7) after the six migrations."
  exit 0
fi

say "Server checks (read-only)"
free -m; df -h /; uptime
ss -ltnp | grep -E ':(8790|8797|881[0-4])\b' || echo "none of the ports 8790/8797/8810-8814 is in use"
command -v docker >/dev/null || stop "docker is not installed here (deploy/install.sh needs it)."
command -v caddy >/dev/null || stop "caddy is not installed here (deploy/install.sh needs it)."
read -r -p "Continue with the deploy users? [y/N] " yes; [ "$yes" = y ] || stop "stopped before any change."

say "Deploy users orqweb-staging and orqweb-production"
newkey web-staging
newkey web-production
STAGING_DEPLOY_PUBKEY="$(cat "$keys/web-staging.pub")" PRODUCTION_DEPLOY_PUBKEY="$(cat "$keys/web-production.pub")" \
  bash "$work/apps/web/deploy/setup-ci.sh"
show web-staging WEB_DEPLOY_KEY "$keys/web-staging"
show web-staging WEB_KNOWN_HOSTS - "$host_line"
show web-production WEB_DEPLOY_KEY "$keys/web-production"
show web-production WEB_KNOWN_HOSTS - "$host_line"
find "$keys" -type f -exec shred -u {} +

read -r -p "Build the web bundle from $commit for the first install? [y/N] " yes
[ "$yes" = y ] || { say "Done. The first install needs the bundle; run this again when ready."; exit 0; }
say "Web bundle (throwaway Node 24 container, at most 2 GB memory; nothing secret goes in)"
docker run --rm --memory=2g -e ELECTRON_SKIP_BINARY_DOWNLOAD=1 -e PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 \
  -v "$work:/src" -w /src node:24-bookworm bash -c 'npm ci --no-audit --no-fund && bash apps/web/deploy/bundle.sh'
rm -rf /root/orqestra-web && mkdir -p /root/orqestra-web
tar -xzf "$work/orqestra-web.tar.gz" -C /root/orqestra-web
say "Ready in /root/orqestra-web. Next, in this console (docs/demo-installation.md, section 2):"
echo "  bash /root/orqestra-web/deploy/install.sh --check && bash /root/orqestra-web/deploy/install.sh && bash /root/orqestra-web/deploy/install.sh --staging"
