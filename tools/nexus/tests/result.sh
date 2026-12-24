#!/bin/bash
# result.sh <nexus-queue.py>: what nexus-result.py writes for a suite is what the release accepts
# (tools/release-tiers.mjs checkNexusSuite), for the exact commit and no other. In a throwaway home folder.
SRC="$(cd "$(dirname "$1")" && pwd)"; TIERS="$SRC/../release-tiers.mjs"; H="$(mktemp -d)"; REAL_HOME="$HOME"
export HOME="$H" NEXUS_QUEUE_JOB=test-job; mkdir -p "$H/mira-runner" "$H/logs"
git init -q "$H/mira"; git -C "$H/mira" -c user.name=t -c user.email=t@t commit -q --allow-empty -m a
A=$(git -C "$H/mira" rev-parse HEAD); TREE=$(git -C "$H/mira" rev-parse 'HEAD^{tree}')
L="$H/logs/suite-x"
printf '\n> mira@0.0.1 typecheck\n> tsc --noEmit\n\n' > "$L-typecheck.log"
{ for i in $(seq 1 300); do echo " ✓ tests/a/$i.test.ts (3 tests) 12ms"; done
  printf '\n \033[2mTest Files \033[22m \033[1m\033[32m300 passed\033[39m\033[22m\033[90m (300)\033[39m\n \033[2m     Tests \033[22m \033[1m\033[32m896 passed\033[39m\033[22m\033[2m | \033[22m\033[33m4 skipped\033[39m\033[90m (900)\033[39m\n   Duration  61.20s\n\n'; } > "$L-vitest.log"
{ printf 'ℹ tests 437\nℹ suites 30\nℹ pass 437\nℹ fail 0\nℹ cancelled 0\nℹ skipped 0\nℹ todo 0\nℹ duration_ms 9000\n'
  for i in $(seq 1 120); do echo "noise line $i"; done
  printf '...............................\n----------------------------------------------------------------------\nRan 31 tests in 13.895s\n\nOK\n..\nRan 2 tests in 0.000s\n\nOK (skipped=1)\n'; } > "$L-tools.log"
python3 -I "$SRC/nexus-result.py" "$A" PASS 0 0 0 "$L" 75 | tee "$H/out.txt"
R="$H/mira-queue/suites/suite-$A.json"
check() { node --input-type=module -e '
import { readFileSync } from "node:fs"
const [, , tiers, file, commit, tree] = process.argv
const { checkNexusSuite } = await import(tiers)
const r = checkNexusSuite(JSON.parse(readFileSync(file, "utf8")), { commit, tree })
console.log(r.passed ? "ACCEPTED" : "REFUSED", r.checks.map((c) => c.name + "=" + c.counted).join("; "), r.problems.join("; "))
' result-test "$TIERS" "$R" "$1" "$2" 2>&1; }  # argv[1] is a name: given the module's path there, the module runs as the tool
OK="$(check "$A" "$TREE")"; OTHER="$(check "$(printf 'c%.0s' $(seq 1 40))" "$TREE")"
# A second run of the same commit that fails keeps the first result beside it and is refused.
printf ' Test Files  1 failed | 299 passed (300)\n      Tests  2 failed | 894 passed | 4 skipped (900)\n' > "$L-vitest.log"
python3 -I "$SRC/nexus-result.py" "$A" FAIL 0 1 0 "$L" 80 > /dev/null
BAD="$(check "$A" "$TREE")"
echo "$OK"; echo "$OTHER"; echo "$BAD"
ok() { if eval "$2"; then echo "ok   $1"; else echo "FAIL $1"; FAILED=1; fi; }
FAILED=0
ok "the result is written where the release instructions say" '[ -f "$R" ] && grep -q "NEXUS SUITE RESULT $R" "$H/out.txt"'
ok "a pass for the exact commit is accepted, with its counts" '[[ "$OK" == "ACCEPTED typecheck=0 errors; unit-suite=files 300/300, tests 896/900, 4 skipped; tool-tests=node 437/437, python 2/2 " ]]'
ok "the same result is refused for another commit" '[[ "$OTHER" == REFUSED*"it is for commit"* ]]'
ok "a failed suite is refused" '[[ "$BAD" == REFUSED*"its verdict is FAIL"*"2 failed tests"* ]]'
ok "the earlier result of that commit is kept beside the new one" '[ "$(ls "$H/mira-queue/suites" | wc -l)" -eq 2 ]'
echo "RESULT TEST $([ $FAILED = 0 ] && echo PASS || echo FAIL)"
export HOME="$REAL_HOME"
