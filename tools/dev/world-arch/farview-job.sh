#!/bin/zsh
# World arch (#993), far view: one batched job for a clean checkout after `npm ci`.
#
#   zsh tools/dev/world-arch/farview-job.sh [out-dir] [check|frames|all]
#
# check  (default): typecheck, the far view's tests and the quality level tests, and the living
#                   docs sync with its diff saved. About 3 minutes on a quiet machine.
# frames:           the bench frames at desktop and phone size (a headless Chrome with WebGPU).
#                   About 4 minutes.
# all:              both.
# Everything is written under out-dir (default ./farview-out). Each step has a time limit and
# the job carries on past a failed step, so one run reports everything.
OUT=${1:-farview-out}
WHAT=${2:-check}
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
if [[ $WHAT == check || $WHAT == all ]]; then
  step typecheck 600 npx tsc --noEmit
  step tests 600 npx vitest run tests/world/arch-far-view.test.ts tests/core/quality-levels.test.ts tests/core/channel-parity-680.test.ts
  step living-docs-sync 120 node tools/living-docs.mjs sync
  git diff -- docs > "$OUT/living-docs.patch"
  step tool-tests 600 npm run test:tools
  grep -h "far world generation\|FAR-SITE" "$OUT/tests.log" | tee -a "$OUT/summary.txt"
fi
if [[ $WHAT == frames || $WHAT == all ]]; then
  step frames 2400 node tools/dev/world-arch/farview-capture.mjs "$OUT/frames"
  grep -h "^FRAME\|^FAILED\|^COMPARE\|^HORIZON\|^PHONE" "$OUT/frames.log" | tee -a "$OUT/summary.txt"
fi
uptime | tee -a "$OUT/summary.txt"
echo "wrote $OUT"
