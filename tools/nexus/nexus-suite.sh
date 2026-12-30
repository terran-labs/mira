#!/bin/bash
# nexus-suite.sh <commit>: typecheck, the full Vitest suite and the tool tests, in a worktree that is
# cleaned for the next job or removed afterwards (nexus-lib.sh). It waits for a suite slot (nexus-lanes.sh). At most eight Vitest workers, fewer when other people are using the box.
set -u
[ $# -eq 1 ] || { echo "usage: nexus-suite.sh <commit>"; exit 2; }
if [ -z "${NEXUS_INNER:-}" ]; then
  . "$HOME/mira-runner/nexus-lanes.sh"
  queue_only suite "$@"
  [ -z "${NEXUS_PAST_GATE:-}" ] || echo "STARTED PAST THE GATE for a release that had waited its 15 minutes, on 8 workers at most: $NEXUS_PAST_GATE"
  exec env NEXUS_INNER=1 MIRA_HEAVY_ROOT="$HOME/mira-locks/suite" MIRA_HEAVY_SLOTS="$SUITE_SLOTS" MIRA_HEAVY_LANE=heavy \
    MIRA_HEAVY_TIMEOUT_S="${NEXUS_TIMEOUT_S:-2700}" python3 "$HOME/mira-runner/heavy.py" bash "$0" "$@"
fi
. "$HOME/mira-runner/nexus-lib.sh"
trap drop_tree EXIT; trap 'exit 143' TERM INT
START=$SECONDS
make_tree "$1"
LOG="$NEXUS_LOGS/suite-${SHA:0:9}-$(date +%m%d-%H%M%S)"
say "suite ${SHA:0:9} ($(git log -1 --format=%s | cut -c1-80)), ready after $((SECONDS - START)) s, $FREE cores idle so $WORKERS workers, load $(sysctl -n vm.loadavg)"
step() { # <name> <seconds> <command...>
  local name="$1" max="$2" rc at=$SECONDS; shift 2
  limit "$max" "$@" >"$LOG-$name.log" 2>&1; rc=$?
  say "$name rc=$rc in $((SECONDS - at)) s"; return $rc
}
step typecheck 600 npm run typecheck; T=$?
# A clean tsc prints nothing and TypeScript 7 takes about 5 s here, which reads like a step that did not run
# (asked on 24 December 2026, with two trains already out on it; it was real). So say how much it read.
echo "typecheck: $(limit 120 npx tsc --noEmit --listFilesOnly 2>/dev/null | grep -vc node_modules) files of ours in the program, typescript $(node -p 'require("./node_modules/typescript/package.json").version' 2>/dev/null)" | tee -a "$LOG-typecheck.log"
[ $T = 0 ] || tail -30 "$LOG-typecheck.log"
step vitest 2400 npx vitest run; V=$?
grep -E '^ *(Test Files|Tests|Duration) ' "$LOG-vitest.log"
[ $V = 0 ] || grep -E '^ *(FAIL|Error:|AssertionError|⎯+ Unhandled)' "$LOG-vitest.log" | sort | uniq -c | head -60
step tools 900 npm run test:tools; O=$?
grep -E '^(ℹ (tests|pass|fail|skipped)|# (tests|pass|fail)|Ran |OK|FAILED)' "$LOG-tools.log"
[ $O = 0 ] || grep -E '^(✖|not ok|FAIL:|ERROR:)' "$LOG-tools.log" | sort -u | head -40
# Name every Vitest test/hook with a timeout below 60 s (#1627). Report only: never fails a suite.
if [ -f tools/short-test-timeouts.mjs ]; then
  node tools/short-test-timeouts.mjs --json-out "$LOG-timeouts.json" 2>/dev/null | tee "$LOG-timeouts.log" || true
fi
# tools/heavy.test.py left an endless loop behind on every run until ad3543780; branches cut before it still do.
# Only loops of our user whose working folder is this job's own worktree are stopped (nexus-strays.py).
echo "strays from this suite: $(python3 -I "$RUNNER/nexus-strays.py" "$WT" | tail -1 | cut -d" " -f2)"
[ "$T" -ge 124 ] || [ "$V" -ge 124 ] || [ "$O" -ge 124 ] || ENDED=1  # one that was stopped, at a limit or by a signal, may have left anything
VERDICT=PASS; [ "$T$V$O" = 000 ] || VERDICT=FAIL
# What a release on the Mac reads back instead of running this suite there (#1050, nexus-result.py).
python3 -I "$RUNNER/nexus-result.py" "$SHA" "$VERDICT" "$T" "$V" "$O" "$LOG" "$((SECONDS - START))" || say "could not write the suite result"
echo "NEXUS SUITE $VERDICT $SHA typecheck=$T vitest=$V tools=$O wall=$((SECONDS - START))s checkout=$NEXUS_CHECKOUT load=$(sysctl -n vm.loadavg) logs=$LOG-*.log"
[ $VERDICT = PASS ]
