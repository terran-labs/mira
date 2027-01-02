#!/bin/sh
# World arch (#993): what an arrival on Mire builds and waits for, by name, with Tropic to compare. Desktop, held.
#
#   nexus-queue.py add capture <commit> 993-arrival-asks --server none --limit 2700 -- 'sh tools/dev/world-arch/arrival-asks.sh'
#
# Each crossing is driven twice, in a Chrome of its own: once as it is, and then once with the page's own work
# recorded, which slows it. The plain ones go first: their times are safe if the job runs out of its own.
# Names, counts and order hold on a busy machine. Times do not, and the load is printed beside them.
cd "$(dirname "$0")/../../.." || exit 2
. tools/dev/world-arch/room-lib.sh
out=${1:-${NEXUS_OUT:-/tmp/world-arch-arrival-asks-$$}}
mkdir -p "$out" || exit 2
trap arch_stop EXIT
trap 'exit 130' INT TERM
status=0
arch_serve "$out" || exit 1
for profile in 0 1; do
  for pair in "ares:swamp:102488:Mars-to-Mire" "swamp:archipelago:562949:Mire-to-Tropic"; do
    from=${pair%%:*}; rest=${pair#*:}; to=${rest%%:*}; rest=${rest#*:}; seed=${rest%%:*}; name=${rest#*:}
    run=$name$([ "$profile" = 1 ] && echo -profile)
    echo "== $run"
    echo "LOAD before $run: $(sysctl -n vm.loadavg 2>/dev/null | awk '{ print $2 }') on $(sysctl -n hw.ncpu 2>/dev/null) cores"
    NEXUS_URL="$ARCH_URL" ARCH_FROM="$from" ARCH_TO="$to" ARCH_SEED="$seed" ARCH_ASKS=1 ARCH_PROFILE=$profile ARCH_ENTER_LIMIT_S=420 limit 720 node tools/dev/world-arch/first-drive.mjs "$out/$run" >"$out/$run.log" 2>&1
    code=$?
    grep -E "^(FAIL|FAILED|ROOM|WORLD|SEATED|FROM|HOLD|AFTER-PART|QUALITY|PICTURE|APPROACH|DROVE|STUCK|NO ARCH|MOMENTS|WAY IN|ASKED|  ASK|STAGE|  workers|  files|PROFILE)" "$out/$run.log"
    if [ "$code" -eq 0 ]; then echo "PASS $run"; else tail -8 "$out/$run.log"; echo "FAIL $run (exit $code)"; status=1; fi
  done
done
echo "== arrival asks exit $status"
exit $status
