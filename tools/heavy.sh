#!/bin/sh
# Run one heavy job (vitest, a headless or headed Chrome, a build) without letting ten lanes
# on one machine starve each other.
#
#   tools/heavy.sh npx vitest run tests/net --maxWorkers=2
#   tools/heavy.sh node tools/smoke.mjs http://localhost:5183/ /tmp/x.png
#   tools/heavy.sh status      who holds each slot, for how long, and who waits (takes no slot)
#
# The job sees MIRA_HEAVY_DEADLINE, the epoch second at which it will be stopped (#1103).
# A job is stopped after MIRA_HEAVY_TIMEOUT_S seconds (default 1800; 0 for none): its own process
# group only, with the slot freed and a line in heavy.log in the slot folder.
#
# A job that has used next to no processor time for MIRA_HEAVY_IDLE_S seconds (default 300), such as a
# server nobody is asking anything, is called idle in status and in heavy.log. It is left alone, and
# a release does not wait for it before it deploys.
#
# A fast lane (MIRA_HEAVY_FAST_SLOTS, default 2) handles browser-free typecheck and unit
# runs (tsc, npm run typecheck, vitest with its test files named, npm run test:tools,
# node --test, python3 *.test.py) without queuing behind the main browser/build slots
# (MIRA_HEAVY_SLOTS, default 3). A vitest run that names no files, and npm test, are the full
# suite and take a heavy slot. Set
# MIRA_HEAVY_LANE=fast or MIRA_HEAVY_LANE=heavy (or MIRA_HEAVY_FAST=1) to override. Fast
# jobs still pause for a release waiting at its gate hold, and keep running through its quiet
# phase (deploy, smoke test, public check), when no other heavy job starts (tools/heavy.py).
#
# Every job takes a slot, even when the machine is idle. Letting all lanes skip the
# semaphore below a load threshold caused a simultaneous restart to launch an entire
# machine's backlog before the load average caught up. Three jobs keep CPU capacity for
# the preview broker and interactive work. The trunk's short landing gate may bypass.
# Rollout requires draining every old wrapper and queued waiter first. All callers use
# the absolute trunk helper, so old worktrees cannot silently revive the old semaphore.
# Kernel locks cannot expire beneath a live job. Children inherit the lock descriptor,
# so killing a wrapper does not release a still-running command's slot.
. "$(dirname "$0")/lib/legacy-env.sh" # legacy environment names, see docs/NAMES.md
# Ordinary concurrent builder jobs cap Vitest at 2 workers so 3 parallel slots never oversubscribe
# the 12-core Mac. A release holds the machine (MIRA_HEAVY_RELEASE=1), so let its full Vitest tier
# use 6 performance-core workers instead of idling 10 cores (#706).
if [ -n "${MIRA_HEAVY_RELEASE:-}" ]; then
  _vitest_default="${MIRA_RELEASE_VITEST_WORKERS:-6}"
else
  _vitest_default=2
fi
: "${VITEST_MAX_WORKERS:=$_vitest_default}"; : "${VITEST_MAX_THREADS:=$_vitest_default}"; : "${VITEST_MAX_FORKS:=$_vitest_default}"
export VITEST_MAX_WORKERS VITEST_MAX_THREADS VITEST_MAX_FORKS
[ "$*" = status ] && exec python3 "$(dirname "$0")/heavy.py" status
[ -n "${MIRA_HEAVY_BYPASS:-}" ] && exec nice -n 5 "$@"
exec python3 "$(dirname "$0")/heavy.py" "$@"
