#!/bin/sh
# World arch (#993): a `?arch=1` link on the built game, in the real Workers runtime (arch-link.mjs).
#
#   nexus-queue.py add capture <commit> 993-arch-link --server none --limit 2400 -- 'sh tools/dev/world-arch/arch-link-job.sh'
#
# One job: it builds, starts the server, opens the pages and stops the server it started, by its
# recorded process id. $ARCH_LINK is the link's own part after the question mark, to try another.
cd "$(dirname "$0")/../../.." || exit 2
. tools/dev/world-arch/room-lib.sh
out=${1:-${NEXUS_OUT:-/tmp/world-arch-link-$$}}
mkdir -p "$out" || exit 2
trap arch_stop EXIT
trap 'exit 130' INT TERM
echo "== machine: $(uptime)"
arch_serve "$out" || exit 1
NEXUS_URL="$ARCH_URL" ARCH_ENTER_LIMIT_S=${ARCH_ENTER_LIMIT_S:-420} limit 1500 node tools/dev/world-arch/arch-link.mjs "$out"
status=$?
echo "== arch link job exit $status, frames and arch-link.json in $out"
exit $status
