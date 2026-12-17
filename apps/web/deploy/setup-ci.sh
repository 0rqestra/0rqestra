#!/bin/bash
# One-time (and repeatable) setup of the web app's restricted CI deploy path on the droplet (docs/webb-uppdateringar.md).
# Run as root, from the repository root of a REVIEWED copy of main, never from a CI upload:
#
#   STAGING_DEPLOY_PUBKEY="ssh-ed25519 AAAA... web-deploy-staging" \
#   PRODUCTION_DEPLOY_PUBKEY="ssh-ed25519 AAAA... web-deploy-production" \
#     bash apps/web/deploy/setup-ci.sh
#
# What it does (each step is idempotent):
# - installs the trusted deploy tool, the SSH forced command and the sudoers rule;
# - creates the deploy users orqweb-staging and orqweb-production (no password; sshd forces the command) and writes
#   their authorized_keys when the public keys are given;
# - adds the sshd rules and reloads sshd only after sshd -t passes.
# It does not install the web app, change Caddy or touch the Live Sync servers: the first install is still
# deploy/install.sh (and deploy/domain.sh), by hand. No secrets are needed: only public keys.
set -euo pipefail
umask 022
[ "$(id -u)" = 0 ] || { echo "run as root" >&2; exit 2; }
HERE="$(cd "$(dirname "$0")" && pwd)"
for f in orqestra-web-deploy orqestra-web-ssh orqestra-web.sudoers orqestra-web-deploy-sshd.conf; do
  [ -f "$HERE/$f" ] || { echo "missing $HERE/$f" >&2; exit 2; }
done
step() { echo "== $*"; }

step "trusted tools"
install -o root -g root -m 755 "$HERE/orqestra-web-deploy" /usr/local/sbin/orqestra-web-deploy
install -o root -g root -m 755 "$HERE/orqestra-web-ssh" /usr/local/bin/orqestra-web-ssh
install -d -o root -g root -m 700 /var/lib/orqestra-web

step "sudoers"
tmp="$(mktemp)"
cp "$HERE/orqestra-web.sudoers" "$tmp"
visudo -c -q -f "$tmp" || { rm -f "$tmp"; echo "sudoers rule did not validate; nothing installed" >&2; exit 1; }
install -o root -g root -m 440 "$tmp" /etc/sudoers.d/orqestra-web
rm -f "$tmp"
visudo -c -q

step "deploy users"
for env in staging production; do
  user="orqweb-$env"
  home="/var/lib/$user"
  if ! id "$user" >/dev/null 2>&1; then
    useradd --system --user-group --create-home --home-dir "$home" --shell /bin/bash "$user"
  fi
  passwd -l "$user" >/dev/null
  install -d -o root -g root -m 755 "$home/.ssh"
  var="${env^^}_DEPLOY_PUBKEY"
  key="${!var:-}"
  if [ -n "$key" ]; then
    [[ "$key" =~ ^ssh-ed25519\ [A-Za-z0-9+/=]+(\ [A-Za-z0-9@._-]+)?$ ]] || { echo "$var must be one ssh-ed25519 public key line" >&2; exit 2; }
    printf 'restrict,command="/usr/local/bin/orqestra-web-ssh %s" %s\n' "$env" "$key" > "$home/.ssh/authorized_keys.new"
    ssh-keygen -l -f "$home/.ssh/authorized_keys.new" >/dev/null
    chown root:root "$home/.ssh/authorized_keys.new"
    chmod 644 "$home/.ssh/authorized_keys.new"
    mv -f "$home/.ssh/authorized_keys.new" "$home/.ssh/authorized_keys"
    echo "$user: key installed ($(ssh-keygen -l -f "$home/.ssh/authorized_keys" | awk '{print $2}'))"
  elif [ ! -f "$home/.ssh/authorized_keys" ]; then
    echo "$user: no key yet (set $var and run again)"
  fi
done

step "sshd"
conf=/etc/ssh/sshd_config.d/51-orqestra-web-deploy.conf
backup=""
[ -f "$conf" ] && { backup="$(mktemp)"; cp -p "$conf" "$backup"; }
install -o root -g root -m 644 "$HERE/orqestra-web-deploy-sshd.conf" "$conf"
if ! sshd -t; then
  if [ -n "$backup" ]; then cp -p "$backup" "$conf"; else rm -f "$conf"; fi
  echo "sshd configuration did not validate; restored" >&2; exit 1
fi
[ -n "$backup" ] && rm -f "$backup"
systemctl reload ssh 2>/dev/null || systemctl reload sshd

step "check"
for env in staging production; do
  /usr/local/sbin/orqestra-web-deploy status "$env" || echo "($env is not installed yet or fails its checks: install it once with deploy/install.sh)"
done
echo "Host key line for the GitHub secret WEB_KNOWN_HOSTS:"
for t in ed25519; do [ -f "/etc/ssh/ssh_host_${t}_key.pub" ] && echo "$(hostname -I | awk '{print $1}') $(cut -d' ' -f1-2 "/etc/ssh/ssh_host_${t}_key.pub")"; done
