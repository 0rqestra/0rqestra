#!/usr/bin/env bash
# Checks a cloud worker machine before it takes other people's runs, and again after every change to it.
# Run as root on the droplet:  bash verify-server.sh [--previews]
# It reads the machine's settings and runs short probes in throwaway gVisor containers; it changes nothing it does
# not remove again, prints no secret, and exits non-zero when anything is wrong.
set -u
PREVIEWS=0
[ "${1:-}" = "--previews" ] && PREVIEWS=1
IMAGE=${ORQ_VERIFY_IMAGE:-node:22-bookworm}
ENV_FILE=${ORQ_WORKER_ENV:-/etc/orqestra/worker.env}
APP=${ORQ_WORKER_APP:-/opt/orqestra-worker/current/worker.cjs}
fails=0
pass() { printf 'PASS  %s\n' "$1"; }
fail() { printf 'FAIL  %s\n' "$1"; fails=$((fails + 1)); }
note() { printf 'NOTE  %s\n' "$1"; }
check() { if eval "$2" >/dev/null 2>&1; then pass "$1"; else fail "$1"; fi; }
tag="orqverify$$"
cleanup() {
  docker rm -f "$tag-a" "$tag-b" "$tag-c" >/dev/null 2>&1
  docker network rm "$tag-1" "$tag-2" >/dev/null 2>&1
  if mountpoint -q "/tmp/$tag-disk" 2>/dev/null; then umount "/tmp/$tag-disk"; fi
  rm -rf "/tmp/$tag-disk" "/tmp/$tag.img"
}
trap cleanup EXIT

[ "$(id -u)" = 0 ] || { echo "Run as root."; exit 2; }

echo "== The machine"
cpus=$(nproc); mem=$(awk '/MemTotal/ {printf "%d", $2/1024/1024 + 0.5}' /proc/meminfo); disk=$(df -BG --output=avail /var/lib 2>/dev/null | tail -1 | tr -dc 0-9)
note "$cpus vCPU, ${mem} GB memory, ${disk:-?} GB free under /var/lib"
[ "$cpus" -ge 2 ] && [ "$mem" -ge 4 ] && pass "at least 2 vCPU and 4 GB" || fail "at least 2 vCPU and 4 GB"
check "Node 22 or newer" '[ "$(node -p "process.versions.node.split(\".\")[0]")" -ge 22 ]'

echo "== gVisor"
check "Docker knows the runsc runtime" 'docker info --format "{{json .Runtimes}}" | grep -q runsc'
# gVisor answers with its own kernel (reported as Linux 4.4.0), never the host's.
inner=$(docker run --rm --runtime=runsc --network none "$IMAGE" uname -r 2>/dev/null)
if [ -n "$inner" ] && [ "$inner" != "$(uname -r)" ]; then pass "a container runs on gVisor's kernel ($inner), not the host's ($(uname -r))"; else fail "a container runs on gVisor's kernel, not the host's"; fi

echo "== IPv6 off (the run firewall covers IPv4 only)"
check "IPv6 disabled by sysctl" '[ "$(sysctl -n net.ipv6.conf.all.disable_ipv6)" = 1 ] && [ "$(sysctl -n net.ipv6.conf.default.disable_ipv6)" = 1 ]'
check "no global IPv6 address" '! ip -6 addr show scope global | grep -q inet6'
check "Docker has IPv6 off" 'grep -q "\"ipv6\": *false" /etc/docker/daemon.json'

echo "== The host firewall"
command -v ufw >/dev/null || { fail "ufw is installed (cloud-init.yaml installs it)"; ufw() { :; }; }
check "ufw is active" 'ufw status | grep -q "Status: active"'
check "incoming is denied by default" 'ufw status verbose | grep -q "deny (incoming)"'
open_ports=$(ufw status | awk '/ALLOW/ {print $1}' | sed 's/(v6)//' | sort -u | tr '\n' ' ')
note "open to the internet: ${open_ports:-nothing}"
for p in $open_ports; do
  case "$p" in
    22|22/tcp|OpenSSH) ;;
    443|443/tcp) [ "$PREVIEWS" = 1 ] || fail "443 is open but this machine does not serve previews" ;;
    *) fail "unexpected open port: $p" ;;
  esac
done
for p in 3128 3129 8080; do
  if ufw status | grep -qE "^$p(/tcp)? .*ALLOW"; then fail "port $p (proxy, mirror or preview backend) is open to the internet"; fi
done
pass "the proxy, the package mirror and the preview backend are not open to the internet"
if [ "$PREVIEWS" = 1 ]; then
  # Behind Cloudflare (preview-cloudflare.sh): 443 only from Cloudflare's ranges, and the preview server only local.
  check "443 is open only to Cloudflare, not to anyone" '! ufw status | grep -qE "^443(/tcp)? +ALLOW( IN)? +Anywhere"'
  check "the preview server listens only on 127.0.0.1" '! ss -ltnH "sport = :8080" | awk "{print \$4}" | grep -vq "^127\.0\.0\.1:"'
fi
for net in 169.254.0.0/16 10.0.0.0/8 100.64.0.0/10; do
  check "containers cannot reach $net (DOCKER-USER)" "iptables -C DOCKER-USER -d $net -j DROP"
done

echo "== Network isolation, probed from gVisor containers"
docker network create --internal "$tag-1" >/dev/null 2>&1 && docker network create --internal "$tag-2" >/dev/null 2>&1
docker run -d --rm --runtime=runsc --network "$tag-1" --name "$tag-a" "$IMAGE" node -e 'require("http").createServer((q,s)=>s.end("ok")).listen(8000)' >/dev/null 2>&1
sleep 2
probe() { docker run --rm --runtime=runsc --network "$1" "$IMAGE" node -e "
  const r = require('http').get('$2', { timeout: 3000 }, () => process.exit(0));
  r.on('timeout', () => { r.destroy(); process.exit(1); }); r.on('error', () => process.exit(1));" >/dev/null 2>&1; }
a_ip=$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$tag-a" 2>/dev/null)
# A probe that cannot connect proves nothing unless the same probe connects where it should.
if [ -n "$a_ip" ] && probe "$tag-1" "http://$a_ip:8000/"; then
  pass "the probe works inside one run's network"
  if probe "$tag-2" "http://$a_ip:8000/"; then fail "one run reaches another run's container"; else pass "one run cannot reach another run's container"; fi
  if probe "$tag-2" "http://1.1.1.1/"; then fail "a run's internal network reaches the internet directly"; else pass "a run's network has no direct way out"; fi
  if probe bridge "http://169.254.169.254/metadata/v1/"; then fail "a container reaches the metadata service"; else pass "a container cannot reach the metadata service"; fi
else
  fail "the probe works inside one run's network (so isolation between runs, to the internet and to the metadata service was not checked)"
fi

echo "== Disk quota (a disk of its own per run)"
truncate -s 64M "/tmp/$tag.img" && mkfs.ext4 -q -F "/tmp/$tag.img" && mkdir -p "/tmp/$tag-disk" && mount -o loop,nodev,nosuid "/tmp/$tag.img" "/tmp/$tag-disk"
if mountpoint -q "/tmp/$tag-disk"; then
  pass "a loop disk can be made and mounted"
  if dd if=/dev/zero of="/tmp/$tag-disk/fill" bs=1M count=128 status=none 2>/dev/null; then fail "a run can write past its disk"; else pass "a run cannot write past its disk (128 MB into 64 MB stops)"; fi
else
  fail "a loop disk can be made and mounted"
fi

echo "== The worker"
if [ -f "$ENV_FILE" ]; then
  check "$ENV_FILE is root's and mode 600" '[ "$(stat -c %U:%a "$ENV_FILE")" = root:600 ]'
  check "the worker signs in with its own account, not a token or key" 'grep -qE "^ORQ_WORKER_EMAIL=.+@" "$ENV_FILE" && grep -qE "^ORQ_WORKER_PASSWORD=.{24,}" "$ENV_FILE" && ! grep -qE "^ORQ_WORKER_JWT=" "$ENV_FILE"'
  # Against the real Supabase: the token is cloud_worker for this worker, its own function answers, a person's
  # function and the admin functions are refused (apps/cloud/src/main.ts checkAuth). Prints no token.
  if [ -f "$APP" ]; then
    # shellcheck source=/dev/null
    if out=$(set -a; . "$ENV_FILE"; set +a; node "$APP" --check-auth 2>&1); then pass "the worker's access in Supabase is only a worker's"; else fail "the worker's access in Supabase is only a worker's"; fi
    printf '%s\n' "$out" | sed 's/^/    /'
  else
    note "$APP is not installed yet: the worker's access in Supabase was not checked"
  fi
  check "no service role key in the worker's settings" '! grep -qiE "service_role|SERVICE_ROLE_KEY|sb_secret_" "$ENV_FILE"'
  check "gVisor and isolation are on" 'grep -qx "ORQ_RUNTIME=runsc" "$ENV_FILE" && ! grep -qx "ORQ_ISOLATION=off" "$ENV_FILE"'
  check "no AI provider key on this machine" '! grep -qiE "^(OPENAI|ANTHROPIC|GOOGLE|GEMINI|XAI|GROQ|DEEPSEEK|OPENROUTER|MOONSHOT|COHERE)[A-Z_]*KEY=" "$ENV_FILE"'
else
  note "$ENV_FILE does not exist yet: the worker's settings were not checked"
fi
if systemctl list-unit-files orqestra-worker.service >/dev/null 2>&1; then
  check "the worker service has NoNewPrivileges" 'systemctl show orqestra-worker -p NoNewPrivileges | grep -q yes'
  systemctl is-active -q orqestra-worker && pass "the worker is running" || note "the worker is not running"
fi

echo
if [ "$fails" -eq 0 ]; then echo "All checks passed."; else echo "$fails check(s) failed. Do not take other people's runs on this machine."; fi
exit $((fails > 0))
