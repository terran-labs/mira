#!/bin/bash
# nexus-cave.sh: the cave driving report (tools/cave-drive-report.ts) of the commit this job has checked out,
# written where a production promotion on the Mac reads it (tools/release-tiers.mjs, #1050). The report drives
# every wheeled vehicle into every cave mouth on 14 worlds, about 190 s here, which is heavy work the Mac no
# longer does (the owner, 24 December 2026: "This box needs to be responsive at all times.").
#
# It runs inside a queue job, in that job's worktree:
#   python3 ~/mira-runner/nexus-queue.py add run <commit> cave-drive-report --limit 1200 -- 'bash "$HOME/mira-runner/nexus-cave.sh"'
# It reports and never decides a release. Its own exit code is the report's (1 when a vehicle stopped short),
# so whoever queued it sees that in the job's result; the result file is written either way.
# The job's worktree carries the four browser-tool edits every `run` and `capture` job makes (nexus-capture.sh);
# none of them is a file this report loads, and the result names the commit and its tree as committed.
if [ -z "${NEXUS_QUEUE_JOB:-}" ]; then
  echo "nexus-cave.sh runs inside a queue job, in the commit's own worktree. Queue it:" >&2
  echo "  python3 ~/mira-runner/nexus-queue.py add run <commit> cave-drive-report --limit 1200 -- 'bash \"\$HOME/mira-runner/nexus-cave.sh\"'" >&2
  exit 2
fi
SHA="$(git rev-parse HEAD)" || exit 2
LOG="$(mktemp "${TMPDIR:-/tmp}/mira-cave.XXXXXX")" || exit 2; START=$SECONDS
npx tsx tools/cave-drive-report.ts > "$LOG" 2>&1; RC=$?
tail -40 "$LOG"
python3 -I "$HOME/mira-runner/nexus-result.py" report cave-drive-report "$SHA" "$RC" "$LOG" "$((SECONDS - START))" || echo "could not write the report's result"
echo "NEXUS CAVE REPORT $SHA exit=$RC wall=$((SECONDS - START))s load=$(sysctl -n vm.loadavg)"
exit $RC
