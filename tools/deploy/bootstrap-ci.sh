#!/usr/bin/env bash
# One command, once, from Philip's computer (Git Bash or WSL), so that GitHub Actions can deploy from then on
# (docs/automatisering.md). Run from the repository root on an up-to-date main, with gh signed in as an admin of the
# repository and root SSH access to both machines:
#
#   bash tools/deploy/bootstrap-ci.sh
#
# What it does, stopping at the first problem:
#   1. makes three deploy keys (web staging, web production, worker) in a temporary folder that only you can read;
#   2. copies the reviewed deploy tools from this checkout to each machine and runs its setup-ci.sh with the public keys
#      (restricted users, forced commands, sudoers rules; nothing else on the machines changes);
#   3. reads each machine's host key line from the machine itself;
#   4. creates the GitHub environments web-staging, web-production and worker-production (only main may use them) and
#      stores WEB_DEPLOY_KEY / WEB_KNOWN_HOSTS and WORKER_DEPLOY_KEY / WORKER_KNOWN_HOSTS there. The private keys go from
#      the file straight to gh's standard input: never on screen, on a command line or in the chat;
#   5. deletes the private keys.
# Running it again replaces the keys (the old ones stop working). No database, no paid resource and no Live server.
set -euo pipefail
REPO="${REPO:-SEASTICK/0rqestra}"
WEB_HOST="${WEB_HOST:-201.79.3.175}"
WORKER_HOST="${WORKER_HOST:-161.35.194.152}"
cd "$(git rev-parse --show-toplevel)"
say() { printf '\n== %s\n' "$*"; }
stop() { printf '\nSTOPPED: %s\n' "$*" >&2; exit 1; }

say "Checks"
command -v gh >/dev/null || stop "gh is not installed (https://cli.github.com), then run gh auth login."
[ "$(gh api "repos/$REPO" --jq .permissions.admin 2>/dev/null)" = true ] || stop "gh is not signed in as an admin of $REPO."
[ -z "$(git status --porcelain -- apps/web/deploy apps/cloud/deploy)" ] || stop "apps/web/deploy or apps/cloud/deploy has local changes: use a clean main."
for h in "$WEB_HOST" "$WORKER_HOST"; do
  ssh -o BatchMode=yes -o ConnectTimeout=15 "root@$h" true || stop "no root SSH access to $h with your key."
done
echo "gh and SSH to both machines work"

dir="$(mktemp -d)"
chmod 700 "$dir"
trap 'rm -rf "$dir"' EXIT
say "Deploy keys (temporary, only on this computer)"
for k in web-staging web-production worker; do
  ssh-keygen -q -t ed25519 -N '' -C "orqestra-$k-deploy" -f "$dir/$k"
done
echo "made 3 keys"

say "Web machine $WEB_HOST"
tar -czf - apps/web/deploy | ssh "root@$WEB_HOST" 'rm -rf /root/orqestra-ci-web && mkdir -p /root/orqestra-ci-web && tar -xzf - -C /root/orqestra-ci-web'
ssh "root@$WEB_HOST" "STAGING_DEPLOY_PUBKEY='$(cat "$dir/web-staging.pub")' PRODUCTION_DEPLOY_PUBKEY='$(cat "$dir/web-production.pub")' bash /root/orqestra-ci-web/apps/web/deploy/setup-ci.sh"
web_known="$WEB_HOST $(ssh "root@$WEB_HOST" 'cut -d" " -f1-2 /etc/ssh/ssh_host_ed25519_key.pub')"

say "Worker machine $WORKER_HOST"
tar -czf - apps/cloud/deploy | ssh "root@$WORKER_HOST" 'rm -rf /root/orqestra-ci && mkdir -p /root/orqestra-ci && tar -xzf - -C /root/orqestra-ci'
ssh "root@$WORKER_HOST" "WORKER_DEPLOY_PUBKEY='$(cat "$dir/worker.pub")' bash /root/orqestra-ci/apps/cloud/deploy/setup-ci.sh"
worker_known="$WORKER_HOST $(ssh "root@$WORKER_HOST" 'cut -d" " -f1-2 /etc/ssh/ssh_host_ed25519_key.pub')"

say "GitHub environments and secrets"
for env in web-staging web-production worker-production; do
  gh api -X PUT "repos/$REPO/environments/$env" --input - --silent <<< '{"deployment_branch_policy":{"protected_branches":false,"custom_branch_policies":true}}'
  if ! gh api "repos/$REPO/environments/$env/deployment-branch-policies" --jq '.branch_policies[].name' | grep -qx main; then
    gh api -X POST "repos/$REPO/environments/$env/deployment-branch-policies" -f name=main -f type=branch --silent
  fi
done
gh secret set WEB_DEPLOY_KEY --env web-staging --repo "$REPO" < "$dir/web-staging"
gh secret set WEB_DEPLOY_KEY --env web-production --repo "$REPO" < "$dir/web-production"
gh secret set WORKER_DEPLOY_KEY --env worker-production --repo "$REPO" < "$dir/worker"
for env in web-staging web-production; do gh secret set WEB_KNOWN_HOSTS --env "$env" --repo "$REPO" --body "$web_known"; done
gh secret set WORKER_KNOWN_HOSTS --env worker-production --repo "$REPO" --body "$worker_known"
echo "secrets stored in web-staging, web-production and worker-production (only main may use them)"

say "Done"
echo "The private keys are deleted from this computer. From now on:"
echo "  - the web app: Actions -> Deploy web app (staging on every push to main, production by hand)"
echo "  - the worker:  Actions -> Deploy cloud worker (deploy, rollback, status, verify)"
echo "Recommended in GitHub: Settings -> Environments -> web-production and worker-production -> Required reviewers."
