#!/bin/zsh
# World arch (#993): the lane's one batched check, on the merged lead branch.
# One typecheck and one vitest run for placement, crossing and the far view together.
#
#   zsh tools/dev/world-arch/lane-job.sh [out-dir]
#
# Run from a checkout with dependencies installed. Every step has a time limit and the job
# carries on past a failed step; the typecheck and the tests run side by side. Results go to out-dir (default ./lane-out).
cd "$(dirname "$0")/../../.." || exit 2
OUT=${1:-lane-out}
mkdir -p "$OUT"
OUT=$(cd "$OUT" && pwd)
: > "$OUT/summary.txt"
step() {
  local name=$1 limit=$2
  shift 2
  local start=$SECONDS
  if timeout "$limit" "$@" > "$OUT/$name.log" 2>&1; then
    echo "PASS $name ($((SECONDS - start)) s)" | tee -a "$OUT/summary.txt"
  else
    echo "FAIL $name (exit $?, $((SECONDS - start)) s), see $name.log" | tee -a "$OUT/summary.txt"
  fi
}
uptime | tee -a "$OUT/summary.txt"
git rev-parse HEAD | tee -a "$OUT/summary.txt"
step typecheck 900 npx tsc --noEmit &
typecheck=$!
step tests 1200 npx vitest run \
  tests/world/arch-layout.test.ts \
  tests/world/arch-ground-order.test.ts \
  tests/world/arch-landmark.test.ts \
  tests/world/arch-crossing.test.ts \
  tests/world/arch-far-view.test.ts \
  tests/world/arch-mesh.test.ts \
  tests/world/arch-clearing.test.ts \
  tests/world/mire-vegetation-802.test.ts \
  tests/ui/minimap-symbolism-557.test.ts \
  tests/ui/minimap-persistence-729.test.ts \
  tests/ui/wording.test.ts \
  tests/net/map-world-params-557.test.ts \
  tests/net/arrivals.test.ts \
  tests/net/remote-arrival.test.ts \
  tests/net/portal-room-37.test.ts \
  tests/net/bot-leave.test.ts \
  tests/core/world-switch-param-leak.test.ts \
  tests/core/room-address.test.ts \
  tests/core/quality-levels.test.ts \
  tests/core/channel-parity-680.test.ts \
  tests/vehicles2/no-reset.test.ts
wait $typecheck
step living-docs-sync 120 node tools/living-docs.mjs sync
git diff -- docs > "$OUT/living-docs.patch"
grep -h "ARCH-SITE\|ARCH-ICE\|ARCH-AROUND\|ARCH-CLEAR\|FAR-SITE\|far world generation" "$OUT/tests.log" | tee -a "$OUT/summary.txt"
uptime | tee -a "$OUT/summary.txt"
echo "wrote $OUT"
