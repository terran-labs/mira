#!/bin/sh
# World arch (#993): two players, one in the far world for some minutes and one driving in, on the built game in the
# real Workers runtime. room-hour.mjs says what is compared. ROOM_HOUR_TO names the far worlds, by spaces.
#
#   nexus-queue.py add capture <commit> 993-room-hour --server none --limit 3000 -- 'sh tools/dev/world-arch/room-hour-job.sh'
cd "$(dirname "$0")/../../.." || exit 2
. tools/dev/world-arch/room-lib.sh
out=${NEXUS_OUT:-/tmp/world-arch-room-hour-$$}
mkdir -p "$out" || exit 2
trap arch_stop EXIT
trap 'exit 130' INT TERM
echo "== machine: $(uptime)"
arch_serve "$out" || exit 1
NEXUS_URL="$ARCH_URL" limit "${ROOM_HOUR_SECONDS:-2000}" node tools/dev/world-arch/room-hour.mjs "$out"
status=$?
echo "== room hour exit $status, output in $out"
exit $status
