#!/bin/sh
# World arch (#993): a driver let go behind the picture, on the built game in the real Workers runtime:
# a still run (its times count), the same crossing as a clip, once more with two witnesses, and once out of the
# night with the lamps on. Last a `?arch=1` link, on the same build and server (arch-link.mjs; ARCH_SKIP_LINK=1 leaves it out).
#
#   nexus-queue.py add capture <commit> 993-drive-on --server none --limit 5400 -- 'sh tools/dev/world-arch/drive-on-job.sh'
#
# Runs from a checkout with its packages installed, in the queue's folder and port when it gives them. One job: it builds, starts the server, makes the
# drives one after another and stops the server it started, by its recorded process id. $ARCH_FROM and
# $ARCH_TO name the two worlds (default Alpine to Fire). Prints each drive's lines with the machine load
# at that moment, and exits non-zero if one of them failed.
cd "$(dirname "$0")/../../.." || exit 2
. tools/dev/world-arch/room-lib.sh
out=${1:-${NEXUS_OUT:-/tmp/world-arch-drive-on-$$}}
mkdir -p "$out" || exit 2
trap arch_stop EXIT
trap 'exit 130' INT TERM
status=0
cores=$(sysctl -n hw.ncpu 2>/dev/null || echo 12)
from=${ARCH_FROM:-alpine}
to=${ARCH_TO:-volcanic}
echo "== machine: $(uptime), $cores cores"

arch_serve "$out" || exit 1

# drive <name> <seconds> <witnessed: 0 or 1> [more arguments for first-drive.mjs]
drive() {
  name=$1; seconds=$2; witnessed=$3
  shift 3
  echo "== $name, $from to $to"
  load=$(sysctl -n vm.loadavg 2>/dev/null | awk '{ print $2 }')
  echo "LOAD before $name: ${load:-unknown}"
  NEXUS_URL="$ARCH_URL" ARCH_FROM="$from" ARCH_TO="$to" ARCH_WITNESS="$witnessed" ARCH_ENTER_LIMIT_S=420 limit "$seconds" node tools/dev/world-arch/first-drive.mjs "$out/$name" --drive-on "$@" >"$out/$name.log" 2>&1
  run=$?
  grep -E "^(PASS|FAIL|FAILED|ROOM|WORLD|DRIVE ON|SEATED|FROM|WITNESS|ON|FRAME|APPROACH|HOLD|ON-PART|AFTER-PART|SPEED|KEY|SUN|QUALITY|PICTURE|DROVE|CLIP|STUCK|NO ARCH|NOT IN PLAY)" "$out/$name.log"
  if [ "$run" -eq 0 ]; then echo "PASS $name"; else tail -8 "$out/$name.log"; echo "FAIL $name (exit $run)"; status=1; fi
  if [ -n "$load" ] && [ "$(echo "$load > $cores" | bc 2>/dev/null)" = 1 ]; then echo "NOT A MEASUREMENT $name: load $load is above $cores cores"; fi
}
drive still 900 0
drive clip 900 0 --clip
# The view turned aside before the plane, which only a camera truly carried brings through.
drive two-players 1500 1 --look

# From a dark world into a light one: whether the lamps, which are on, change in one step.
drive night 900 0 --night

if [ "${ARCH_SKIP_LINK:-0}" != 1 ]; then
  echo "== link"
  NEXUS_URL="$ARCH_URL" ARCH_ENTER_LIMIT_S=420 limit 1500 node tools/dev/world-arch/arch-link.mjs "$out/link"
  run=$?
  if [ "$run" -eq 0 ]; then echo "PASS link"; else echo "FAIL link (exit $run)"; status=1; fi
fi

echo "== drive-on job exit $status, frames and drive.json per drive in $out"
exit $status
