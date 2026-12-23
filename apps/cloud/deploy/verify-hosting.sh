#!/usr/bin/env bash
# Checks hosting on a cloud worker machine: that the gateway can be reached only through the reverse proxy, that no project is reachable
# or reachable-from except as designed, and that every hosted project's container is locked down the way the code says it is.
# Run as root on the droplet, with a project hosted (without one, only the machine's settings and proxy are checked):
#   bash verify-hosting.sh
# It reads the worker's settings and asks docker about the running containers; the only thing it starts is one throwaway probe, which it
# removes. It prints no secret (a setting is only measured, never shown) and exits non-zero when anything is wrong.
set -u
ENV_FILE=${ORQ_WORKER_ENV:-/etc/orqestra/worker.env}
CADDYFILE=${ORQ_HOSTING_CADDYFILE:-/etc/caddy/Caddyfile}
IMAGE=${ORQ_VERIFY_IMAGE:-node:22-bookworm}
fails=0
pass() { printf 'PASS  %s\n' "$1"; }
fail() { printf 'FAIL  %s\n' "$1"; fails=$((fails + 1)); }
note() { printf 'NOTE  %s\n' "$1"; }
check() { if eval "$2" >/dev/null 2>&1; then pass "$1"; else fail "$1"; fi; }
# The value of a setting, for measuring; never printed.
setting() { grep -E "^$1=" "$ENV_FILE" 2>/dev/null | tail -1 | cut -d= -f2-; }
inspect() { docker inspect --format "$2" "$1" 2>/dev/null; }

[ "$(id -u)" = 0 ] || { echo "Run as root."; exit 2; }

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
port=$(setting ORQ_HOSTING_GATEWAY_PORT); port=${port:-8830}
runtime=$(setting ORQ_RUNTIME)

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

echo "== The reverse proxy"
note "Caddy: $(caddy version 2>/dev/null | head -n 1 | cut -c1-60) (an address certificate needs a Caddy that asks for Let's Encrypt's short-lived profile; see docs/hosting-dev-worker-och-arbetsrum.md, TLS)"
check "Caddy accepts its configuration" 'caddy validate --config "$CADDYFILE" --adapter caddyfile'
check "hosted names go to the gateway on 127.0.0.1:$port" 'grep -Eq "reverse_proxy +127\.0\.0\.1:$port" "$CADDYFILE"'
# Nothing may go straight to a project: they live on the docker bridges and in private ranges, never on the loopback.
check "no name goes straight to a project or to a private address" '! grep -Eq "reverse_proxy +(172\.(1[6-9]|2[0-9]|3[01])\.|10\.|192\.168\.)" "$CADDYFILE"'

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

echo "== The firewall"
if command -v ufw >/dev/null 2>&1; then
  check "port 443 is open" 'ufw status | grep -Eq "(^|[^0-9])443([^0-9]|$)"'
  check "the gateway's port is not open from outside" '! ufw status | grep -Eq "(^|[^0-9])$port([^0-9]|$)"'
else
  note "ufw is not installed: check the host firewall by hand (443 open, $port closed)"
fi

echo
if [ "$fails" -eq 0 ]; then echo "All checks passed."; else echo "$fails check(s) failed."; exit 1; fi
