#!/bin/sh
# World arch (#993): the room server in the real Workers runtime, the repository's two-player
# smoke test against it, then one arch pass with two players in a private room.
#
#   /Users/vtn/dev/Syn3h/tools/heavy.sh sh tools/dev/world-arch/mac-room-smoke.sh [out dir]
#
# Run from this checkout after `npm ci`. One job: it builds, starts the server, runs the checks
# and stops the server it started, by its recorded process id. Prints a PASS or FAIL line per
# step and exits non-zero if any step failed.
cd "$(dirname "$0")/../../.." || exit 2
. tools/dev/world-arch/mac-lib.sh
out=${1:-/tmp/world-arch-room-smoke-$$}
mkdir -p "$out" || exit 2
trap arch_stop EXIT
trap 'exit 130' INT TERM
status=0
echo "== machine: $(uptime)"

arch_serve "$out" || exit 1

echo "== two-player smoke (tools/net-smoke.mjs)"
limit 900 node tools/net-smoke.mjs "$ARCH_URL/" >"$out/net-smoke.log" 2>&1
grep -E "^(FAIL|RETRY|NET SMOKE)" "$out/net-smoke.log"
if grep -q "^NET SMOKE OK" "$out/net-smoke.log"; then echo "PASS two-player smoke"; else tail -15 "$out/net-smoke.log"; echo "FAIL two-player smoke"; status=1; fi

echo "== arch pass: two players in a private room, one crosses"
NEXUS_URL="$ARCH_URL" ARCH_WITNESS=1 ARCH_FROM=alpine ARCH_ENTER_LIMIT_S=420 limit 900 node tools/dev/world-arch/first-drive.mjs "$out/arch-pass" >"$out/arch-pass.log" 2>&1
pass=$?
grep -E "^(PASS|FAIL|FAILED|ROOM|WORLD|SEATED|FROM|DROVE|STUCK|NO ARCH|NOT IN PLAY|ARRIVAL HELD|SEAT UNDONE)" "$out/arch-pass.log"
if [ "$pass" -eq 0 ]; then echo "PASS arch pass"; else tail -8 "$out/arch-pass.log"; echo "FAIL arch pass (exit $pass)"; status=1; fi

echo "== room smoke exit $status, output in $out"
exit $status
