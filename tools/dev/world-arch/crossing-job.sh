#!/bin/sh
# World arch crossing (#993): the one batched check for this branch.
# Run from a clean checkout after `npm ci`. Prints result lines; exits non-zero if a step fails.
cd "$(dirname "$0")/../../.." || exit 2
status=0
# A time limit where the machine has one (coreutils); vitest and tsc end on their own otherwise.
limit=""
command -v timeout >/dev/null 2>&1 && limit="timeout 900"
echo "== typecheck"
$limit npx tsc --noEmit || status=1
echo "== tests"
$limit npx vitest run \
  tests/world/arch-crossing.test.ts \
  tests/vehicles2/no-reset.test.ts \
  tests/net/arrivals.test.ts \
  tests/net/remote-arrival.test.ts \
  tests/net/portal-room-37.test.ts \
  tests/net/bot-leave.test.ts \
  tests/core/world-switch-param-leak.test.ts \
  tests/core/room-address.test.ts \
  tests/core/channel-parity-680.test.ts || status=1
echo "== crossing job exit $status"
exit $status
