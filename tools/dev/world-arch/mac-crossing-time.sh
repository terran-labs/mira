#!/bin/sh
# World arch (#993): three timed crossings on desktop, on the built game in the real Workers
# runtime: Alpine to Fire, Desert to Tropic, Mire to Moon.
#
#   /Users/vtn/dev/Syn3h/tools/heavy.sh sh tools/dev/world-arch/mac-crossing-time.sh [out dir]
#
# Run from this checkout after `npm ci`. One job: it builds, starts the server, drives the three
# crossings one after another and stops the server it started, by its recorded process id.
# Prints each crossing's HOLD lines with the machine load at that moment. A hold measured at a
# load above the core count is marked and is not a number to report.
cd "$(dirname "$0")/../../.." || exit 2
. tools/dev/world-arch/mac-lib.sh
out=${1:-/tmp/world-arch-crossing-time-$$}
mkdir -p "$out" || exit 2
trap arch_stop EXIT
trap 'exit 130' INT TERM
status=0
cores=$(sysctl -n hw.ncpu 2>/dev/null || echo 12)
echo "== machine: $(uptime), $cores cores"

arch_serve "$out" || exit 1

# The worlds by the names players see and the ids the game uses.
for pair in "alpine:volcanic:Alpine-to-Fire" "desert:archipelago:Desert-to-Tropic" "swamp:moon:Mire-to-Moon"; do
  from=${pair%%:*}; rest=${pair#*:}; to=${rest%%:*}; name=${rest#*:}
  echo "== $name"
  load=$(sysctl -n vm.loadavg 2>/dev/null | awk '{ print $2 }')
  echo "LOAD before $name: ${load:-unknown}"
  NEXUS_URL="$ARCH_URL" ARCH_FROM="$from" ARCH_TO="$to" ARCH_ENTER_LIMIT_S=420 limit 900 node tools/dev/world-arch/first-drive.mjs "$out/$name" >"$out/$name.log" 2>&1
  run=$?
  grep -E "^(FAILED|ROOM|WORLD|SEATED|FROM|HOLD|AFTER-PART|SPEED|LANDING|KEY|SUN|QUALITY|PICTURE|DROVE|STUCK|NO ARCH)" "$out/$name.log"
  if [ "$run" -eq 0 ]; then echo "PASS $name"; else tail -8 "$out/$name.log"; echo "FAIL $name (exit $run)"; status=1; fi
  if [ -n "$load" ] && [ "$(echo "$load > $cores" | bc 2>/dev/null)" = 1 ]; then echo "NOT A MEASUREMENT $name: load $load is above $cores cores"; fi
done

echo "== crossing time exit $status, frames and drive.json per crossing in $out"
exit $status
