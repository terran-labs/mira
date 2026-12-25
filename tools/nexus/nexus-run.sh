#!/bin/bash
# nexus-run.sh <commit> <name> [--with <file>]... [--limit <seconds>] -- '<command>'
# Any job that opens no browser, such as a report, a simulation or named tests, in a worktree of its own.
# Same as nexus-capture.sh, but it has slots of its own, so it waits for neither suites nor captures.
[ $# -ge 4 ] || { sed -n 2,4p "$0"; exit 2; }
C="$1" N="$2"; shift 2
. "$HOME/mira-runner/nexus-lanes.sh"
queue_only run "$C" "$N" "$@"
exec env NEXUS_LANE=run NEXUS_SLOTS="$RUN_SLOTS" "$HOME/mira-runner/nexus-capture.sh" "$C" "$N" --server none "$@"
