#!/usr/bin/env bash
# Installs the read-only STATUS key on the worker machine (docs/hosting-dev-worker-och-arbetsrum.md). Run once, as root, by Philip, on the machine:
#   bash setup-status.sh '<the public half of a NEW key made for this alone>'
# It makes a user with no shell login, the forced command, its collector, one sudo rule and an sshd rule. It does not touch the deploy key
# (orqworker-deploy), the worker, its settings or Docker. Run it again to change the key. The private half goes only to the GitHub
# environment "worker-status" (WORKER_STATUS_KEY), never into a file here.
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "Run as root." >&2; exit 2; }
PUB=${1:-}
[[ "$PUB" =~ ^ssh-ed25519\ [A-Za-z0-9+/=]+(\ [A-Za-z0-9._@-]+)?$ ]] || { echo "Give one ssh-ed25519 public key." >&2; exit 2; }
HERE=$(cd "$(dirname "$0")" && pwd)
id orqworker-status >/dev/null 2>&1 || useradd --system --create-home --home-dir /var/lib/orqworker-status --shell /usr/sbin/nologin orqworker-status
install -o root -g root -m 755 "$HERE/orqestra-worker-status-ssh" /usr/local/bin/orqestra-worker-status-ssh
install -o root -g root -m 755 "$HERE/orqestra-worker-status-run" /usr/local/sbin/orqestra-worker-status-run
install -o root -g root -m 440 "$HERE/orqestra-worker-status.sudoers" /etc/sudoers.d/orqestra-worker-status
visudo -cf /etc/sudoers.d/orqestra-worker-status >/dev/null
install -o root -g root -m 644 "$HERE/orqestra-worker-status-sshd.conf" /etc/ssh/sshd_config.d/orqestra-worker-status.conf
install -d -o root -g orqworker-status -m 750 /var/lib/orqworker-status/.ssh
printf 'restrict,command="/usr/local/bin/orqestra-worker-status-ssh" %s\n' "$PUB" > /var/lib/orqworker-status/.ssh/authorized_keys
chown root:orqworker-status /var/lib/orqworker-status/.ssh/authorized_keys
chmod 640 /var/lib/orqworker-status/.ssh/authorized_keys
sshd -t
systemctl reload ssh 2>/dev/null || systemctl reload sshd
echo "The status key is installed. Its host key line for WORKER_KNOWN_HOSTS: $(ssh-keyscan -t ed25519 localhost 2>/dev/null | sed 's/^localhost/<host>/')"
