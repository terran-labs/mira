#!/bin/zsh
# World arch (#993): run the lane check and print everything a reader needs at the end of the
# log, for a queue that keeps a job's last lines.
#
#   zsh tools/dev/world-arch/lane-report.sh [out-dir]
cd "$(dirname "$0")/../../.." || exit 2
OUT=${1:-lane-out}
zsh tools/dev/world-arch/lane-job.sh "$OUT" > /dev/null 2>&1
OUT=$(cd "$OUT" && pwd)
for f in typecheck tests living-docs-sync; do
  if grep -q "FAIL $f" "$OUT/summary.txt"; then
    echo "== $f.log (last 200 lines)"
    tail -200 "$OUT/$f.log"
  fi
done
echo "== vitest result lines"
grep -E "^ *(✓|×|❯|FAIL|Test Files|Tests )" "$OUT/tests.log" | tail -80
echo "== living docs patch: $(wc -l < "$OUT/living-docs.patch") lines"
echo "== summary"
cat "$OUT/summary.txt"
grep -q FAIL "$OUT/summary.txt" && exit 1
exit 0
