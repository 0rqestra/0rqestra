#!/usr/bin/env bash
# web-remote.sh <staging|production> <deploy|rollback|status> [bundle.tar.gz]
# Runs one command on the droplet through the web deploy key (sshd forces /usr/local/bin/orqestra-web-ssh). Reads the
# key and host key line from KEY and KNOWN_HOSTS, the address from HOST. The key file exists only during the call.
set -euo pipefail
target="${1:?target}"; action="${2:?action}"; bundle="${3:-}"
case "$target" in staging|production) ;; *) echo "unknown target $target" >&2; exit 2 ;; esac
case "$action" in deploy|rollback|status) ;; *) echo "unknown action $action" >&2; exit 2 ;; esac
: "${KEY:?}" "${KNOWN_HOSTS:?}" "${HOST:?}"
umask 077
dir="$(mktemp -d)"
trap 'rm -rf "$dir"' EXIT
# shellcheck source=deploy-key.sh
. "$(dirname "$0")/deploy-key.sh"
write_key "$dir/key"
printf '%s\n' "$KNOWN_HOSTS" > "$dir/known_hosts"
opts=(-i "$dir/key" -o IdentitiesOnly=yes -o UserKnownHostsFile="$dir/known_hosts" -o StrictHostKeyChecking=yes -o BatchMode=yes -o ConnectTimeout=20)
if [ "$action" = deploy ]; then
  [ -f "$bundle" ] || { echo "no bundle" >&2; exit 2; }
  # shellcheck disable=SC2029
  ssh "${opts[@]}" "orqweb-$target@$HOST" "deploy gh-${GITHUB_SHA::12}" < "$bundle"
else
  # shellcheck disable=SC2029
  ssh "${opts[@]}" "orqweb-$target@$HOST" "$action" < /dev/null
fi
