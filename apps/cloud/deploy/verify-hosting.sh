#!/usr/bin/env bash
# Checks hosting on a cloud worker machine: that the gateway can be reached only through the reverse proxy, that no project is reachable
# or reachable-from except as designed, and that every hosted project's container is locked down the way the code says it is.
# Run as root on the droplet, with a project hosted (without one, only the machine's settings and proxy are checked). It checks the DEV hosting worker
# (/etc/orqestra/worker-dev.env), and that it and the Commercial worker on the same machine stay apart; it only reads the Commercial worker's settings, for ids and port numbers:
#   bash verify-hosting.sh --before-start   BEFORE the Dev worker is started: its settings, release, firewall and Caddy file are right, and nothing runs yet
#   bash verify-hosting.sh --after-start    AFTER it was started: the gateway and the Dev proxy listen where they should, and every hosted project is locked down
#   bash verify-hosting.sh                  both at once (what was checked before the stages were separated; the two "not running yet / running" checks become notes)
# It reads the worker's settings and asks docker about the running containers; the only thing it starts is one throwaway probe, which it
# removes. It prints no secret (a setting is only measured, never shown) and exits non-zero when anything is wrong.
set -u
case "${1:-}" in
  --before-start) STAGE=before ;;
  --after-start) STAGE=after ;;
  "" | --all) STAGE=all ;;
  *) echo "usage: verify-hosting.sh [--before-start | --after-start]" >&2; exit 2 ;;
esac
ETC=${ORQ_ETC:-/etc/orqestra}
ENV_FILE=${ORQ_WORKER_ENV:-$ETC/worker-dev.env}
COMM_ENV=${ORQ_COMMERCIAL_ENV:-$ETC/worker.env}
OWNER=${ORQ_EXPECT_OWNER:-root}
DEV_BASE=${ORQ_DEV_WORKER_BASE:-/opt/orqestra-worker-dev}
COMM_BASE=${ORQ_COMMERCIAL_BASE:-/opt/orqestra-worker}
# The Dev worker has a Caddy of its own, on the loopback (docs/hosting-dev-worker-registrering.md); the Commercial worker's Caddyfile is only read, to see that nothing of Dev is in it.
CADDYFILE=${ORQ_HOSTING_CADDYFILE:-/etc/caddy-dev/Caddyfile}
COMM_CADDYFILE=${ORQ_COMMERCIAL_CADDYFILE:-/etc/caddy/Caddyfile}
PROXY_PORT=${ORQ_HOSTING_PROXY_PORT:-8832}
IMAGE=${ORQ_VERIFY_IMAGE:-node:22-bookworm}
fails=0
pass() { printf 'PASS  %s\n' "$1"; }
fail() { printf 'FAIL  %s\n' "$1"; fails=$((fails + 1)); }
note() { printf 'NOTE  %s\n' "$1"; }
check() { if eval "$2" >/dev/null 2>&1; then pass "$1"; else fail "$1"; fi; }
# The value of a setting, for measuring; never printed.
setting() { grep -E "^$1=" "$ENV_FILE" 2>/dev/null | tail -1 | cut -d= -f2-; }
csetting() { grep -E "^$1=" "$COMM_ENV" 2>/dev/null | tail -1 | cut -d= -f2-; }
inspect() { docker inspect --format "$2" "$1" 2>/dev/null; }
mode_of() { stat -c %a "$1" 2>/dev/null || stat -f %Lp "$1" 2>/dev/null; }
owner_of() { stat -c %U "$1" 2>/dev/null || stat -f %Su "$1" 2>/dev/null; }
sha_of() { (sha256sum "$1" 2>/dev/null || shasum -a 256 "$1") | awk '{ print $1 }'; }

[ "${ORQ_SETUP_TEST:-}" = 1 ] || [ "$(id -u)" = 0 ] || { echo "Run as root."; exit 2; }

echo "== The settings"
check "hosting is switched on (ORQ_HOSTING=1)" '[ "$(setting ORQ_HOSTING)" = 1 ]'
check "the hosting secret is at least 32 characters" '[ "$(setting ORQ_HOSTING_SECRET | wc -c)" -ge 33 ]'
domain=$(setting ORQ_HOSTING_DOMAIN)
sslip=$(setting ORQ_HOSTING_SSLIP_IP)
case "$domain" in
  orqestra.se | *.orqestra.se) fail "hosted projects are never on the app's own domain" ;;
  "") if [ -n "$sslip" ]; then note "sslip.io names (Dev and tests only)"; else fail "a domain or an address is set"; fi ;;
  *) pass "hosted projects are on their own domain" ;;
esac
relay=$(setting ORQ_HOSTING_RELAY)
if [ -n "$relay" ]; then
  check "members reach their projects through a Live server, over TLS (ORQ_HOSTING_RELAY)" 'echo "$relay" | grep -Eq "^wss://[a-z0-9.-]+(:[0-9]+)?/v1/hosting$"'
else
  note "no ORQ_HOSTING_RELAY: projects are reached by their address, not inside the app"
fi
port=$(setting ORQ_HOSTING_GATEWAY_PORT); port=${port:-8830}
runtime=$(setting ORQ_RUNTIME)

echo "== The two workers stay apart"
check "/etc/orqestra is root-only (no access for group or others)" 'm=$(mode_of "$ETC"); [ -n "$m" ] && [ $(( 8#$m & 077 )) -eq 0 ]'
check "the Dev settings file is root's and mode 600" '[ "$(owner_of "$ENV_FILE") $(mode_of "$ENV_FILE")" = "$OWNER 600" ]'
dev_egress=$(setting ORQ_EGRESS_PORT); dev_mirror=$(setting ORQ_MIRROR_PORT)
if [ -r "$COMM_ENV" ]; then
  check "the Dev worker has an id of its own" '[ -n "$(setting ORQ_WORKER_ID)" ] && [ "$(setting ORQ_WORKER_ID)" != "$(csetting ORQ_WORKER_ID)" ]'
  check "the Dev worker uses its own Supabase project and account, not the Commercial worker's" '[ -n "$(setting ORQ_SUPABASE_URL)" ] && [ "$(setting ORQ_SUPABASE_URL)" != "$(csetting ORQ_SUPABASE_URL)" ] && [ "$(setting ORQ_WORKER_EMAIL)" != "$(csetting ORQ_WORKER_EMAIL)" ]'
  check "the Dev worker has a work folder of its own" '[ -n "$(setting ORQ_WORK_ROOT)" ] && [ "$(setting ORQ_WORK_ROOT)" != "$(csetting ORQ_WORK_ROOT)" ]'
  comm_ports="$(csetting ORQ_EGRESS_PORT) $(csetting ORQ_MIRROR_PORT) $(csetting ORQ_PREVIEW_PORT) $(csetting ORQ_HOSTING_GATEWAY_PORT) 3128 3129 8080 8830"
  clash=""
  for p in "$dev_egress" "$dev_mirror" "$port" "$PROXY_PORT"; do for c in $comm_ports; do [ "$p" = "$c" ] && clash="$clash $p"; done; done
  [ -z "$clash" ] && pass "no Dev port (egress $dev_egress, mirror $dev_mirror, gateway $port, proxy $PROXY_PORT) is one the Commercial worker uses" || fail "Dev and Commercial share a port:$clash"
else
  note "the Commercial worker's settings are not readable here: ids, project, folder and ports were not compared"
fi
dev_unit=$(systemctl cat orqestra-worker-dev 2>/dev/null | grep -E '^ExecStart=' | head -n 1)
check "the Dev service runs a release of its own, not the Commercial worker's" 'case "$dev_unit" in *"$DEV_BASE/current/worker.cjs"*) true ;; *) false ;; esac'
check "the Dev service reads the Dev settings file only" 'systemctl cat orqestra-worker-dev 2>/dev/null | grep -E "^EnvironmentFile=" | grep -qx "EnvironmentFile=$ENV_FILE"'
dev_rel=$(readlink "$DEV_BASE/current" 2>/dev/null)
check "a Dev release is installed, under the Dev folder" 'case "$dev_rel" in "$DEV_BASE"/releases/*) [ -f "$dev_rel/worker.cjs" ] ;; *) false ;; esac'
check "the Dev release's file matches the checksum it was installed with" '[ "$(sha_of "$dev_rel/worker.cjs")" = "$(cat "$dev_rel/SHA256")" ]'
check "the Dev release has hosting support" 'out=$(env -i PATH="$PATH" ORQ_MODE=hosting node "$dev_rel/worker.cjs" 2>&1); echo "$out" | grep -q "the hosting mode needs hosting switched on"'
note "the Commercial worker's release is $(basename "$(readlink "$COMM_BASE/current" 2>/dev/null)" 2>/dev/null) (this script does not touch it)"
case "$STAGE" in
  before)
    echo "== Nothing runs yet"
    check "the Dev service has not been started" '! systemctl is-active --quiet orqestra-worker-dev'
    check "nothing listens on the gateway's port $port or the Dev proxy's port $PROXY_PORT" '! ss -ltnH 2>/dev/null | awk -v a=":$port" -v b=":$PROXY_PORT" '"'"'$4 ~ a "$" || $4 ~ b "$" { found = 1 } END { exit !found }'"'"
    ;;
  after)
    echo "== The service runs"
    check "the Dev service is running" 'systemctl is-active --quiet orqestra-worker-dev'
    # The worker says when it is connected and when it no longer is, once each; the last word is how it is now.
    if [ -n "$relay" ]; then
      check "the worker is connected to the Live server, so members reach their projects" 'journalctl -u orqestra-worker-dev -n 5000 -o cat --no-pager 2>/dev/null | grep "hosting relay: " | tail -n 1 | grep -q "hosting relay: connected"'
    fi
    ;;
  *) note "the Dev service is $(systemctl is-active orqestra-worker-dev 2>/dev/null || true); it must not have been started before the --before-start checks passed" ;;
esac

if [ "$STAGE" != before ]; then
echo "== The gateway"
listen=$(ss -ltnH 2>/dev/null | awk -v p=":$port" '$4 ~ p "$" { print $4 }')
if [ -z "$listen" ]; then
  fail "the gateway listens on port $port"
else
  pass "the gateway listens on port $port"
  if echo "$listen" | grep -qv '^127\.0\.0\.1:'; then fail "the gateway listens on 127.0.0.1 only"; else pass "the gateway listens on 127.0.0.1 only"; fi
fi
public=$(hostname -I 2>/dev/null | awk '{ print $1 }')
if [ -n "$public" ]; then
  if curl -s -o /dev/null --max-time 3 "http://$public:$port/" >/dev/null 2>&1; then fail "the gateway is not reachable on the machine's own address"; else pass "the gateway is not reachable on the machine's own address"; fi
else
  note "no address to try the gateway on"
fi
fi

echo "== The reverse proxy (the Dev worker's own Caddy, on the loopback; the Commercial Caddy is not touched)"
note "Caddy: $(caddy version 2>/dev/null | head -n 1 | cut -c1-60)"
check "Caddy accepts the Dev configuration" 'caddy validate --config "$CADDYFILE" --adapter caddyfile'
check "hosted names go to the gateway on 127.0.0.1:$port" 'grep -Eq "reverse_proxy +127\.0\.0\.1:$port" "$CADDYFILE"'
# Nothing may go straight to a project: they live on the docker bridges and in private ranges, never on the loopback.
check "no name goes straight to a project or to a private address" '! grep -Eq "reverse_proxy +(172\.(1[6-9]|2[0-9]|3[01])\.|10\.|192\.168\.)" "$CADDYFILE"'
# The Dev Caddy is a second Caddy: no admin port (the Commercial one has 2019), no certificates, no port 80 or 443, and only the loopback.
check "the Dev Caddy has no admin port, asks for no certificates and binds the loopback only" 'grep -Eq "^[[:space:]]*admin +off" "$CADDYFILE" && grep -Eq "^[[:space:]]*auto_https +off" "$CADDYFILE" && grep -Eq "^[[:space:]]*bind +127\.0\.0\.1" "$CADDYFILE"'
check "the Dev Caddy file has no public site: no tls line, and only the port $PROXY_PORT" '! grep -Eq "^[[:space:]]*tls " "$CADDYFILE" && ! grep -Eq "^[[:space:]]*(https://)?[A-Za-z0-9*-]+(\.[A-Za-z0-9*-]+)+( *,.*)? *\{" "$CADDYFILE" && grep -Eq "^[[:space:]]*(http://)?:$PROXY_PORT +\{" "$CADDYFILE"'
if [ -r "$COMM_CADDYFILE" ]; then
  check "the Commercial Caddyfile names nothing of Dev (not the gateway, not the Dev proxy)" '! grep -Eq "127\.0\.0\.1:($port|$PROXY_PORT)" "$COMM_CADDYFILE"'
else
  note "the Commercial Caddyfile is not readable here: not checked that it names nothing of Dev"
fi
if [ "$STAGE" != before ]; then
  proxy_listen=$(ss -ltnH 2>/dev/null | awk -v p=":$PROXY_PORT" '$4 ~ p "$" { print $4 }')
  if [ -z "$proxy_listen" ]; then fail "the Dev proxy listens on port $PROXY_PORT"; else
    pass "the Dev proxy listens on port $PROXY_PORT"
    if echo "$proxy_listen" | grep -qv '^127\.0\.0\.1:'; then fail "the Dev proxy listens on 127.0.0.1 only"; else pass "the Dev proxy listens on 127.0.0.1 only"; fi
  fi
  # Any HTTP answer shows the chain proxy -> gateway works; the gateway refuses a name nobody was let into, which is the right answer here.
  code=$(curl -s -o /dev/null --max-time 3 -w '%{http_code}' -H 'Host: check.invalid' "http://127.0.0.1:$PROXY_PORT/" 2>/dev/null)
  check "a request through the Dev proxy reaches the gateway (any HTTP answer)" '[ -n "$code" ] && [ "$code" != 000 ]'
fi

if [ "$STAGE" != before ]; then
echo "== Hosted projects"
ids=$(docker ps -q --filter label=dev.orqestra.host=1 2>/dev/null)
if [ -z "$ids" ]; then
  note "no hosted project is running: deploy one, then run this again to check its container"
else
  firstnet=""
  for id in $ids; do
    name=$(inspect "$id" '{{.Name}}'); name=${name#/}
    check "$name: not privileged" '[ "$(inspect "$id" "{{.HostConfig.Privileged}}")" = false ]'
    check "$name: read-only system" '[ "$(inspect "$id" "{{.HostConfig.ReadonlyRootfs}}")" = true ]'
    check "$name: every Linux capability dropped" 'inspect "$id" "{{.HostConfig.CapDrop}}" | grep -q ALL'
    check "$name: no new privileges" 'inspect "$id" "{{.HostConfig.SecurityOpt}}" | grep -q no-new-privileges'
    check "$name: a memory limit" '[ "$(inspect "$id" "{{.HostConfig.Memory}}")" -gt 0 ]'
    check "$name: a limit on processes" '[ "$(inspect "$id" "{{.HostConfig.PidsLimit}}")" -gt 0 ]'
    check "$name: a limit on CPU" '[ "$(inspect "$id" "{{.HostConfig.NanoCpus}}")" -gt 0 ]'
    check "$name: no published port" '[ "$(inspect "$id" "{{json .HostConfig.PortBindings}}")" = "{}" ] || [ "$(inspect "$id" "{{json .HostConfig.PortBindings}}")" = null ]'
    check "$name: not run as root" 'u=$(inspect "$id" "{{.Config.User}}"); [ -n "$u" ] && [ "$u" != 0 ] && [ "$u" != root ] && [ "${u%%:*}" != 0 ]'
    check "$name: the docker socket is not mounted" '! inspect "$id" "{{range .Mounts}}{{.Source}} {{end}}" | grep -q docker.sock'
    check "$name: the project folder is read-only" '! inspect "$id" "{{range .Mounts}}{{if eq .Destination \"/app\"}}{{.RW}}{{end}}{{end}}" | grep -q true'
    if [ "$runtime" = runsc ]; then check "$name: runs on gVisor" '[ "$(inspect "$id" "{{.HostConfig.Runtime}}")" = runsc ]'; fi
    net=$(inspect "$id" '{{.HostConfig.NetworkMode}}')
    check "$name: on a network of its own" 'case "$net" in orq-hnet-*) true ;; *) false ;; esac'
    check "$name: that network has no way out" '[ "$(docker network inspect --format "{{.Internal}}" "$net" 2>/dev/null)" = true ]'
    [ -n "$firstnet" ] || firstnet=$net
  done
  # From a project's own network, the cloud provider's metadata address must not answer. 0: it did not, 1: it did, anything else: the
  # probe itself could not run.
  docker run --rm --network "$firstnet" "$IMAGE" node -e "fetch('http://169.254.169.254/',{signal:AbortSignal.timeout(3000)}).then(()=>process.exit(1),()=>process.exit(0))" >/dev/null 2>&1
  case $? in
    0) pass "the provider's metadata address cannot be reached from a project's network" ;;
    1) fail "the provider's metadata address cannot be reached from a project's network" ;;
    *) note "the metadata probe could not run (is $IMAGE on this machine?)" ;;
  esac
fi
fi

echo "== The firewall (the two workers must not collide)"
if command -v ufw >/dev/null 2>&1; then
  check "no Dev port is open to the internet in ufw" '! ufw status | grep -E "^($dev_egress|$dev_mirror|$port|$PROXY_PORT)(/tcp)? " | grep -q ALLOW'
  check "443 is not open to everyone (the Commercial worker's previews are reachable through Cloudflare only)" '! ufw status | grep -qE "^443(/tcp)? +ALLOW( IN)? +Anywhere"'
else
  note "ufw is not installed: check the host firewall by hand"
fi
# A rule that opens a Dev port on the machine's own INPUT chain must say which bridge it is for (-i); one without opens it to anyone who can reach the machine.
leaks=$(iptables -S INPUT 2>/dev/null | grep -E -- "--dport ($dev_egress|$dev_mirror|$port|$PROXY_PORT)( |\$)" | grep -v -- ' -i ' || true)
[ -z "$leaks" ] && pass "no INPUT rule opens a Dev port to the machine at large" || fail "an INPUT rule opens a Dev port without naming a bridge"
# Each worker's run networks may reach that worker's own proxy and mirror, and nothing of the other's. Networks are found by the label the worker puts on them.
ports_on() { iptables -S INPUT 2>/dev/null | awk -v b="$1" '$0 ~ (" -i " b " ") && /-j ACCEPT/ { for (i = 1; i <= NF; i++) if ($i == "--dport") print $(i + 1) }'; }
check_owner() { # owner id, the ports that owner may open, the other worker's ports
  local owner=$1 mine=$2 theirs=$3 net br p seen=0
  for net in $(docker network ls -q --filter "label=dev.orqestra.owner=$owner" 2>/dev/null); do
    br=$(docker network inspect --format '{{index .Options "com.docker.network.bridge.name"}}' "$net" 2>/dev/null)
    [ -n "$br" ] || continue
    seen=1
    for p in $(ports_on "$br"); do
      case " $theirs " in *" $p "*) fail "the network of $owner ($br) is allowed to reach the other worker's port $p"; return ;; esac
      case " $mine " in *" $p "*) ;; *) fail "the network of $owner ($br) is allowed to reach port $p, which is not its own worker's"; return ;; esac
    done
  done
  [ "$seen" = 1 ] && pass "the run networks of $owner reach only their own worker's ports" || note "no run network of $owner exists now: run this again during a build"
}
check_owner "$(setting ORQ_WORKER_ID)" "$dev_egress $dev_mirror" "$(csetting ORQ_EGRESS_PORT) $(csetting ORQ_MIRROR_PORT)"
[ -z "$(csetting ORQ_WORKER_ID)" ] || check_owner "$(csetting ORQ_WORKER_ID)" "$(csetting ORQ_EGRESS_PORT) $(csetting ORQ_MIRROR_PORT)" "$dev_egress $dev_mirror"
note "TLS for an sslip.io name needs Let's Encrypt to reach port 443 (or 80) from anywhere. The line above (443 Cloudflare-only) is what keeps the Commercial worker's previews closed to everyone else, and verify-server.sh enforces it, so this script does NOT open 443: an address certificate for hosted projects is a decision for the machine's owner, not a setting."

echo
if [ "$fails" -eq 0 ]; then echo "All checks passed."; else echo "$fails check(s) failed."; exit 1; fi
