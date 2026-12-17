#!/bin/bash
# One-time (and repeatable) setup of the worker's restricted CI deploy path (docs/automatisering.md). Run as root on
# the worker machine, from a REVIEWED copy of main, never from a CI upload. From a computer with the repository:
#
#   tar -czf - apps/cloud/deploy | ssh root@161.35.194.152 'rm -rf /root/orqestra-ci && mkdir /root/orqestra-ci && tar -xzf - -C /root/orqestra-ci'
#   ssh root@161.35.194.152 'WORKER_DEPLOY_PUBKEY="ssh-ed25519 AAAA... worker-deploy" bash /root/orqestra-ci/apps/cloud/deploy/setup-ci.sh'
#
# What it does (each step is idempotent):
# - installs the release installer, the health check, the machine checks and the systemd units (what deploy.sh
#   installs), so later releases need no root login;
# - installs the trusted CI tool, the SSH forced command and the sudoers rule;
# - creates the deploy user orqworker-deploy (no password; sshd forces the command) and writes its authorized_keys
#   when the public key is given;
# - adds the sshd rules and reloads sshd only after sshd -t passes.
# It does not write worker.env, start the worker or change the firewall. No secrets are needed: only a public key.
set -euo pipefail
umask 022
[ "$(id -u)" = 0 ] || { echo "run as root" >&2; exit 2; }
HERE="$(cd "$(dirname "$0")" && pwd)"
for f in install-release.sh orqestra-health.sh verify-server.sh orqestra-worker.service orqestra-health.service \
  orqestra-health.timer orqestra-worker-ci orqestra-worker-ssh orqestra-worker-ci.sudoers orqestra-worker-ci-sshd.conf; do
  [ -f "$HERE/$f" ] || { echo "missing $HERE/$f" >&2; exit 2; }
done
step() { echo "== $*"; }

step "worker tools and services"
install -o root -g root -m 755 "$HERE/install-release.sh" /usr/local/sbin/orqestra-install-release
install -o root -g root -m 755 "$HERE/orqestra-health.sh" /usr/local/sbin/orqestra-health
install -o root -g root -m 755 "$HERE/verify-server.sh" /usr/local/sbin/orqestra-verify
install -o root -g root -m 644 "$HERE/orqestra-worker.service" "$HERE/orqestra-health.service" "$HERE/orqestra-health.timer" /etc/systemd/system/
systemctl daemon-reload
systemctl enable -q orqestra-worker
systemctl enable -q --now orqestra-health.timer

step "trusted CI tools"
install -o root -g root -m 755 "$HERE/orqestra-worker-ci" /usr/local/sbin/orqestra-worker-ci
install -o root -g root -m 755 "$HERE/orqestra-worker-ssh" /usr/local/bin/orqestra-worker-ssh
install -d -o root -g root -m 700 /var/lib/orqestra-worker-ci

step "sudoers"
tmp="$(mktemp)"
cp "$HERE/orqestra-worker-ci.sudoers" "$tmp"
visudo -c -q -f "$tmp" || { rm -f "$tmp"; echo "sudoers rule did not validate; nothing installed" >&2; exit 1; }
install -o root -g root -m 440 "$tmp" /etc/sudoers.d/orqestra-worker-ci
rm -f "$tmp"
visudo -c -q

step "deploy user"
user=orqworker-deploy
home=/var/lib/$user
id "$user" >/dev/null 2>&1 || useradd --system --user-group --create-home --home-dir "$home" --shell /bin/bash "$user"
passwd -l "$user" >/dev/null
install -d -o root -g root -m 755 "$home/.ssh"
key="${WORKER_DEPLOY_PUBKEY:-}"
if [ -n "$key" ]; then
  [[ "$key" =~ ^ssh-ed25519\ [A-Za-z0-9+/=]+(\ [A-Za-z0-9@._-]+)?$ ]] || { echo "WORKER_DEPLOY_PUBKEY must be one ssh-ed25519 public key line" >&2; exit 2; }
  printf 'restrict,command="/usr/local/bin/orqestra-worker-ssh" %s\n' "$key" > "$home/.ssh/authorized_keys.new"
  ssh-keygen -l -f "$home/.ssh/authorized_keys.new" >/dev/null
  chown root:root "$home/.ssh/authorized_keys.new"
  chmod 644 "$home/.ssh/authorized_keys.new"
  mv -f "$home/.ssh/authorized_keys.new" "$home/.ssh/authorized_keys"
  echo "$user: key installed ($(ssh-keygen -l -f "$home/.ssh/authorized_keys" | awk '{print $2}'))"
elif [ ! -f "$home/.ssh/authorized_keys" ]; then
  echo "$user: no key yet (set WORKER_DEPLOY_PUBKEY and run again)"
fi

step "sshd"
conf=/etc/ssh/sshd_config.d/51-orqestra-worker-ci.conf
backup=""
[ -f "$conf" ] && { backup="$(mktemp)"; cp -p "$conf" "$backup"; }
install -o root -g root -m 644 "$HERE/orqestra-worker-ci-sshd.conf" "$conf"
if ! sshd -t; then
  if [ -n "$backup" ]; then cp -p "$backup" "$conf"; else rm -f "$conf"; fi
  echo "sshd configuration did not validate; restored" >&2; exit 1
fi
[ -n "$backup" ] && rm -f "$backup"
systemctl reload ssh 2>/dev/null || systemctl reload sshd

step "check"
/usr/local/sbin/orqestra-worker-ci status || true
echo "Host key line for the GitHub secret WORKER_KNOWN_HOSTS:"
[ -f /etc/ssh/ssh_host_ed25519_key.pub ] && echo "$(hostname -I | awk '{print $1}') $(cut -d' ' -f1-2 /etc/ssh/ssh_host_ed25519_key.pub)"
