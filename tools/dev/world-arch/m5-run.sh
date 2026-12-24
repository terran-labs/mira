#!/bin/zsh
# World arch (#993): run the lane's batched check on the M5 at a given commit.
#
#   zsh m5-run.sh <commit> [max-load] [max-wait-minutes]
#
# Waits, checking once a minute, until the one-minute load is under max-load (default 18), for
# at most max-wait-minutes (default 45), then checks the commit out in its own worktree beside
# the M5's main checkout and runs lane-job.sh there. It starts nothing if the load never falls.
SHA=$1
MAXLOAD=${2:-18}
MAXWAIT=${3:-45}
MAIN=$HOME/dev/mira
RUN=$HOME/dev/mira-993-run
OUT=$HOME/dev/mira-993-out
[[ -n $SHA ]] || { echo "usage: m5-run.sh <commit>"; exit 2 }

waited=0
while true; do
  load=$(sysctl -n vm.loadavg | awk '{print $2}')
  if (( load < MAXLOAD )); then break; fi
  if (( waited >= MAXWAIT )); then
    echo "GAVE UP: load $load still at or above $MAXLOAD after $waited minutes; nothing was run"
    exit 3
  fi
  sleep 60
  waited=$((waited + 1))
done
echo "load $load after waiting $waited minutes; starting"

git -C "$MAIN" fetch -q origin "$SHA" || git -C "$MAIN" fetch -q origin || exit 4
if [[ -d $RUN ]]; then
  git -C "$RUN" checkout -q --detach "$SHA" || exit 5
else
  git -C "$MAIN" worktree add -q --detach "$RUN" "$SHA" || exit 5
fi
cd "$RUN" || exit 6
# Dependencies: share the main checkout's when the lockfile is the same, else install.
if [[ ! -e node_modules ]]; then
  if cmp -s package-lock.json "$MAIN/package-lock.json" && [[ -d $MAIN/node_modules ]]; then
    ln -s "$MAIN/node_modules" node_modules
  else
    timeout 900 npm ci > "$OUT.npm-ci.log" 2>&1 || { echo "npm ci failed, see $OUT.npm-ci.log"; exit 7 }
  fi
fi
zsh tools/dev/world-arch/lane-job.sh "$OUT"
echo "== summary"
cat "$OUT/summary.txt"
for f in typecheck tests; do
  if grep -q "FAIL $f" "$OUT/summary.txt"; then
    echo "== $f.log (last 150 lines)"
    tail -150 "$OUT/$f.log"
  fi
done
echo "== vitest result lines"
grep -E "^ *(✓|×|❯|Test Files|Tests )" "$OUT/tests.log" | tail -60
