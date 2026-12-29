#!/bin/sh
# World arch placement (#993): the one batched check for this branch.
# Run from a clean checkout after `npm ci`. Prints result lines; exits non-zero if a step fails.
cd "$(dirname "$0")/../../.." || exit 2
# Independent survey jobs. Report site misses without failing a batch of measurements.
case ${1:-} in
  --landing)
    . tools/dev/world-arch/room-lib.sh
    out=${NEXUS_OUT:-/tmp/arch-landing-$$}
    mkdir -p "$out" || exit 2
    trap arch_stop EXIT
    trap 'exit 130' INT TERM
    arch_serve "$out" || exit 1
    NEXUS_URL="$ARCH_URL" limit 2400 node tools/dev/world-arch/landing-view.mjs "$out" --only "${2:-alpine,desert,ice,archipelago}" --day --arrival
    exit $?
    ;;
  --survey) shift; exec npx tsx tools/dev/world-arch/site-sight.ts --survey "$@" ;;
  --part) exec npx tsx tools/dev/world-arch/site-sight.ts --survey "$@" ;;
esac
status=0
# A time limit where the machine has one (coreutils); vitest and tsc end on their own otherwise.
limit=""
command -v timeout >/dev/null 2>&1 && limit="timeout 900"
echo "== typecheck"
$limit npx tsc --noEmit || status=1
echo "== tests"
$limit npx vitest run \
  tests/world/arch-layout.test.ts \
  tests/world/arch-landmark.test.ts \
  tests/world/arch-clearing.test.ts \
  tests/world/mire-vegetation-802.test.ts \
  tests/ui/minimap-symbolism-557.test.ts \
  tests/ui/minimap-persistence-729.test.ts \
  tests/net/map-world-params-557.test.ts \
  tests/core/channel-parity-680.test.ts \
  tests/ui/wording.test.ts || status=1
echo "== placement job exit $status"
exit $status
