#!/usr/bin/env bash
# Prepares the Dev hosting worker on the machine that already runs the Commercial worker, WITHOUT starting it, and WITHOUT the worker's password ever leaving the machine.
# Run as root on the droplet, from a folder that holds this script, orqestra-worker-dev.service and worker-dev.env.example:
#
#   ORQ_SUPABASE_PUBLISHABLE_KEY=<the Dev project's publishable key> bash setup-dev-worker.sh
#
# What it does (and nothing else):
#   1. makes /etc/orqestra/worker-dev.env (root:root, 0600) from the example, with a password and a gateway secret generated here, from the kernel's random source;
#   2. installs the systemd unit as a file, and reloads systemd. It does NOT enable or start it: that is a separate step, after the checks have passed;
#   3. prints ONE line to standard output: the worker's id, its e-mail and the bcrypt HASH of its password. A hash is not the password and cannot be signed in with; it is what the
#      database needs to make the worker's Auth account (docs/hosting-dev-worker-registrering.md). Nothing else is printed to standard output.
# It never touches /etc/orqestra/worker.env or anything of the Commercial worker, and never prints, logs or passes on the command line the password or the secret.
# Run again: the file that exists is kept (so is the password), and the same line is printed again with a new salt. --rotate makes a new password and a new secret.
set -euo pipefail
umask 077
[ "${ORQ_SETUP_TEST:-}" = 1 ] || PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
ETC=${ORQ_ETC:-/etc/orqestra}
UNIT_DIR=${ORQ_UNIT_DIR:-/etc/systemd/system}
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
ENV_FILE="$ETC/worker-dev.env"
WORKER_ID=dev-hosting-1
EMAIL="$WORKER_ID@workers.invalid"
ROTATE=0
[ "${1:-}" = "--rotate" ] && ROTATE=1
say() { printf '%s\n' "$*" >&2; }
die() { say "refused: $*"; exit 2; }

[ "${ORQ_SETUP_TEST:-}" = 1 ] || [ "$(id -u)" -eq 0 ] || die "run as root"
for f in worker-dev.env.example orqestra-worker-dev.service; do [ -f "$HERE/$f" ] || die "$f is not next to this script"; done
# Another worker's file is never ours to change: this script writes only the Dev worker's own.
[ "$ENV_FILE" != "$ETC/worker.env" ] || die "wrong target"

# The bcrypt hash of a password read from standard input. The password is never an argument (an argument shows in the process list).
bcrypt_hash() {
  if python3 -c 'import bcrypt' 2>/dev/null; then
    python3 -c 'import sys, bcrypt; print(bcrypt.hashpw(sys.stdin.buffer.read().rstrip(b"\n"), bcrypt.gensalt(10)).decode())'
  elif command -v mkpasswd >/dev/null 2>&1; then
    mkpasswd --method=bcrypt --rounds=10 --stdin
  elif command -v htpasswd >/dev/null 2>&1; then
    { IFS= read -r pw; printf '%s\n' "$pw" | htpasswd -iBnC 10 "" | tr -d ':\n'; echo; }
  else
    die "no bcrypt tool here. Install ONE of: python3-bcrypt, whois (mkpasswd) or apache2-utils (htpasswd), then run this again. Installing a package is your decision, not this script's."
  fi
}

random_token() { head -c 48 /dev/urandom | base64 | tr -d '=+/\n' | head -c "$1"; }

create=1
if [ -f "$ENV_FILE" ] && [ "$ROTATE" -eq 0 ]; then create=0; fi
if [ "$create" -eq 1 ]; then
  key="${ORQ_SUPABASE_PUBLISHABLE_KEY:-}"
  [[ "$key" =~ ^(sb_publishable_[A-Za-z0-9_-]{16,}|eyJ[A-Za-z0-9_.-]{40,})$ ]] || die "set ORQ_SUPABASE_PUBLISHABLE_KEY to the Dev project's PUBLISHABLE key (the public one, never the service key)"
  # An old-style key is a JWT: it must say role anon. A service key has the same shape and must never end up here.
  if [[ "$key" == eyJ* ]]; then
    part=$(printf '%s' "$key" | cut -d. -f2 | tr '_-' '/+')
    while [ $(( ${#part} % 4 )) -ne 0 ]; do part="$part="; done
    printf '%s' "$part" | base64 -d 2>/dev/null | grep -q '"role" *: *"anon"' || die "that key is not an anon key: never put a service key on this machine"
  fi
  # /etc/orqestra is root-only (0700) on the machine. An existing folder is NEVER changed (no chmod, no chown); a missing one is made 0700.
  [ -d "$ETC" ] || install -d -m 700 "$ETC"
  tmp=$(mktemp "$ETC/.worker-dev.env.XXXXXX")
  trap 'rm -f "$tmp"' EXIT
  password=$(random_token 43)
  secret=$(random_token 48)
  # Values go in by awk reading them from the environment, not from a command line.
  ORQ_V_KEY="$key" ORQ_V_EMAIL="$EMAIL" ORQ_V_PASSWORD="$password" ORQ_V_SECRET="$secret" awk '
    /^ORQ_SUPABASE_PUBLISHABLE_KEY=/ { print "ORQ_SUPABASE_PUBLISHABLE_KEY=" ENVIRON["ORQ_V_KEY"]; next }
    /^ORQ_WORKER_EMAIL=/             { print "ORQ_WORKER_EMAIL=" ENVIRON["ORQ_V_EMAIL"]; next }
    /^ORQ_WORKER_PASSWORD=/          { print "ORQ_WORKER_PASSWORD=" ENVIRON["ORQ_V_PASSWORD"]; next }
    /^ORQ_HOSTING_SECRET=/           { print "ORQ_HOSTING_SECRET=" ENVIRON["ORQ_V_SECRET"]; next }
    { print }' "$HERE/worker-dev.env.example" > "$tmp"
  unset password secret
  chmod 600 "$tmp"
  [ "$(id -u)" -ne 0 ] || chown root:root "$tmp"
  mv -f "$tmp" "$ENV_FILE"
  trap - EXIT
  say "wrote $ENV_FILE (root:root, 0600) with a generated password and gateway secret. Nothing was printed."
else
  say "$ENV_FILE already exists and is kept (use --rotate for a new password)."
fi

# The unit, as a file only.
install -m 644 "$HERE/orqestra-worker-dev.service" "$UNIT_DIR/orqestra-worker-dev.service"
if [ "${ORQ_SETUP_TEST:-}" != 1 ]; then systemctl daemon-reload; fi
say "installed orqestra-worker-dev.service. It is NOT enabled and NOT started."

# The registration line: the hash of the password that is in the file, read from the file and handed over on standard input.
grep -q '^ORQ_WORKER_PASSWORD=.\{20,\}$' "$ENV_FILE" || die "the file has no generated password (empty or too short)"
hash=$(sed -n 's/^ORQ_WORKER_PASSWORD=//p' "$ENV_FILE" | head -n 1 | bcrypt_hash)
[[ "$hash" =~ ^\$2[aby]\$[0-9]{2}\$[./A-Za-z0-9]{53}$ ]] || die "the hash does not look like bcrypt"
printf '{"worker":"%s","email":"%s","bcrypt":"%s"}\n' "$WORKER_ID" "$EMAIL" "$hash"
say "Hand the line above to whoever registers the worker. It holds no secret. The password stays in $ENV_FILE."
