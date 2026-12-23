#!/usr/bin/env bash
# Shows what is left of the Dev hosting worker's projects on this machine, so that a test can show that its clean-up left nothing. READ-ONLY: it lists, it removes nothing.
#   bash hosting-leftovers.sh                  everything of the Dev worker's: hosted containers, build boxes, project networks, project folders, firewall rules of its bridges
#   bash hosting-leftovers.sh --project <key>  only what belongs to one project (the worker's own name for it, padel_<hash>, as in the docker names and the folders)
# Exit 0: nothing is left. Exit 1: something is, and the commands that would remove exactly that are printed for a person to read and run. Only what carries the Dev worker's
# own label (dev.orqestra.worker / dev.orqestra.owner = its id) is looked at; the Commercial worker's containers, networks, folders and rules are never listed or named.
set -u
ENV_FILE=${ORQ_WORKER_ENV:-/etc/orqestra/worker-dev.env}
setting() { grep -E "^$1=" "$ENV_FILE" 2>/dev/null | tail -1 | cut -d= -f2-; }
WORKER=${ORQ_WORKER_ID:-$(setting ORQ_WORKER_ID)}
WORK_ROOT=${ORQ_WORK_ROOT:-$(setting ORQ_WORK_ROOT)}
PROJECT=""
if [ "${1:-}" = "--project" ]; then PROJECT=${2:-}; [[ "$PROJECT" =~ ^[A-Za-z0-9_-]{1,80}$ ]] || { echo "usage: hosting-leftovers.sh [--project <key>]" >&2; exit 2; }
elif [ -n "${1:-}" ]; then echo "usage: hosting-leftovers.sh [--project <key>]" >&2; exit 2; fi
[[ "$WORKER" =~ ^[A-Za-z0-9_.-]{1,64}$ ]] || { echo "the Dev worker's id is not known (set ORQ_WORKER_ID, or have ORQ_WORKER_ID in $ENV_FILE)" >&2; exit 2; }
[ "$WORKER" != "$(grep -E '^ORQ_WORKER_ID=' "${ORQ_COMMERCIAL_ENV:-/etc/orqestra/worker.env}" 2>/dev/null | cut -d= -f2-)" ] || { echo "refused: that is the Commercial worker's id" >&2; exit 2; }

found=0
cmds=()
say() { printf '%s\n' "$*"; }
want() { [ -z "$PROJECT" ] || [[ "$1" == *"$PROJECT"* ]]; }

say "== Containers (hosted projects and build boxes) of $WORKER"
for filter in "label=dev.orqestra.worker=$WORKER" "label=dev.orqestra.owner=$WORKER"; do
  while IFS= read -r line; do
    [ -n "$line" ] || continue
    name=${line%% *}
    want "$name" || continue
    say "  $line"; found=1; cmds+=("docker rm -f $name")
  done < <(docker ps -a --filter "$filter" --format '{{.Names}} {{.Status}}' 2>/dev/null)
done

say "== Networks"
bridges=()
while IFS= read -r id; do
  [ -n "$id" ] || continue
  name=$(docker network inspect --format '{{.Name}}' "$id" 2>/dev/null)
  want "$name" || continue
  say "  $name"; found=1; cmds+=("docker network rm $name")
  br=$(docker network inspect --format '{{index .Options "com.docker.network.bridge.name"}}' "$id" 2>/dev/null)
  [ -z "$br" ] || bridges+=("$br")
done < <( { docker network ls -q --filter "label=dev.orqestra.worker=$WORKER"; docker network ls -q --filter "label=dev.orqestra.owner=$WORKER"; } 2>/dev/null | sort -u)

say "== Firewall rules of those networks' bridges (INPUT)"
for br in "${bridges[@]:-}"; do
  [ -n "$br" ] || continue
  while IFS= read -r rule; do
    [ -n "$rule" ] || continue
    say "  $rule"; found=1; cmds+=("iptables -w -D ${rule#-A }")
  done < <(iptables -S INPUT 2>/dev/null | grep -E -- " -i $br( |\$)" || true)
done

say "== Project folders under the Dev work folder"
if [ -n "$WORK_ROOT" ] && [ -d "$WORK_ROOT/hosting" ]; then
  for d in "$WORK_ROOT"/hosting/*/; do
    [ -d "$d" ] || continue
    name=$(basename "$d")
    want "$name" || continue
    say "  $d ($(du -sk "$d" 2>/dev/null | cut -f1) KB)"; found=1; cmds+=("rm -r -- '${d%/}'")
  done
else
  say "  (no $WORK_ROOT/hosting folder)"
fi
if [ -n "$WORK_ROOT" ] && [ -d "$WORK_ROOT/hosting-tmp" ] && [ -n "$(ls -A "$WORK_ROOT/hosting-tmp" 2>/dev/null)" ]; then say "  $WORK_ROOT/hosting-tmp holds something (copies of a deploy that did not finish)"; found=1; fi

echo
if [ "$found" -eq 0 ]; then say "Nothing is left${PROJECT:+ of $PROJECT}."; exit 0; fi
say "Something is left. To remove exactly what is listed above (read each line first; nothing here has been run):"
for c in "${cmds[@]}"; do say "  $c"; done
exit 1
