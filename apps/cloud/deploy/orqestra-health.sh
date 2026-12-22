#!/usr/bin/env bash
# The worker machine's own health check, every five minutes (orqestra-health.timer). It writes one line to the
# journal (journalctl -t orqestra-health) and, when ORQ_ALERT_WEBHOOK is set in /etc/orqestra/health.env (a chat
# webhook URL, chmod 600), posts problems there. It holds no Supabase key, so it cannot use the central kill switch;
# when the disk is nearly full it stops the worker on this machine instead (runs resume elsewhere or after a fix).
set -u
SERVICE=orqestra-worker
WORK=/var/lib/orqestra
[ -f /etc/orqestra/health.env ] && . /etc/orqestra/health.env
problems=()

systemctl is-active -q "$SERVICE" || problems+=("the worker is not running")
errors=$(journalctl -u "$SERVICE" --since "-10 min" -o cat 2>/dev/null | grep -c '^worker error:' || true)
[ "${errors:-0}" -ge 5 ] && problems+=("$errors worker errors in 10 minutes (a revoked worker or a refused sign-in shows up here)")
if journalctl -u "$SERVICE" --since "-1 day" -o cat 2>/dev/null | grep -q "^the worker's registration ends in"; then
  problems+=("the worker's registration ends within 7 days (admin_cloud_worker_register)")
fi
used=$(df --output=pcent "$WORK" | tail -1 | tr -dc 0-9)
[ "${used:-0}" -ge 85 ] && problems+=("disk ${used}% full")
if [ "${used:-0}" -ge 95 ]; then
  systemctl stop "$SERVICE" && problems+=("disk ${used}% full: the worker was stopped on this machine")
fi
mem=$(awk '/MemAvailable/ {a=$2} /MemTotal/ {t=$2} END {printf "%d", 100 - a * 100 / t}' /proc/meminfo)
[ "${mem:-0}" -ge 90 ] && problems+=("memory ${mem}% used")
# A run's container never outlives the run's time limit (two hours) by much.
old=$(docker ps --filter "name=orq-" --format '{{.RunningFor}}' 2>/dev/null | grep -cE '([3-9]|[1-9][0-9]+) hours|days|weeks' || true)
[ "${old:-0}" -gt 0 ] && problems+=("$old run container(s) older than three hours")
runsc --version >/dev/null 2>&1 || problems+=("gVisor (runsc) is missing")
iptables -C DOCKER-USER -d 169.254.0.0/16 -j DROP 2>/dev/null || problems+=("the rule that keeps containers from the metadata service is missing")

if [ "${#problems[@]}" -eq 0 ]; then
  logger -t orqestra-health "ok: disk ${used}%, memory ${mem}%"
  exit 0
fi
text="Orqestra worker $(hostname): $(IFS='; '; echo "${problems[*]}")"
logger -t orqestra-health -p user.warning "$text"
if [ -n "${ORQ_ALERT_WEBHOOK:-}" ]; then
  curl -fsS -m 10 -H 'content-type: application/json' --data "$(printf '{"text":"%s","content":"%s"}' "${text//\"/\'}" "${text//\"/\'}")" "$ORQ_ALERT_WEBHOOK" >/dev/null || logger -t orqestra-health "the alert could not be sent"
fi
exit 1
