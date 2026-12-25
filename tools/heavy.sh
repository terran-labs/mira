#!/bin/sh
# Run one job on the release Mac without letting lanes starve each other, or the owner.
#
# This machine is also the Host the owner talks to. A full unit suite, a build and a browser capture
# do not run here (#1050, 24 December 2026, the owner: "This box needs to be responsive at all times."):
# they are refused with the exact `nexus-queue.py add` line that queues them on Nexus. Work that needs
# this machine says which it is, MIRA_HEAVY_NEEDS_MAC=pixel|shader-probe|owner-preview, each good only
# for its own kind of job, and a release's own deploy checks are let through; heavy.log names both. What is left runs one at a time.
#
#   tools/heavy.sh npx vitest run tests/net/wire.test.ts
#   MIRA_HEAVY_NEEDS_MAC=shader-probe tools/heavy.sh node tools/gl-error-probe.mjs ...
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
# A fast lane (MIRA_HEAVY_FAST_SLOTS, default 1) handles browser-free typecheck and unit
# runs (tsc, npm run typecheck, vitest with its test files named, npm run test:tools,
# node --test, python3 *.test.py) without queuing behind the main browser/build slots
# (MIRA_HEAVY_SLOTS, default 1). A vitest run that names no files, and npm test, are the full
# suite: refused here, whatever the job names as its reason. Set
# MIRA_HEAVY_LANE=fast or MIRA_HEAVY_LANE=heavy (or MIRA_HEAVY_FAST=1) to override. Fast
# jobs still pause for a release waiting at its gate hold, and keep running through its quiet
# phase (deploy, smoke test, public check), when no other heavy job starts (tools/heavy.py).
#
# Every job takes a slot, even when the machine is idle. Letting all lanes skip the
# semaphore below a load threshold caused a simultaneous restart to launch an entire
# machine's backlog before the load average caught up. One heavy and one fast job keep the
# processor for the Vorteo server, the preview broker and the owner (three and two until #1050).
# The trunk's short landing gate may bypass.
# Rollout requires draining every old wrapper and queued waiter first: a wrapper that started under
# the old file still counts its old slots until it ends, and the new `status` shows neither slot 3
# nor fast 2. So change the files when the old `status` lists no job and no waiter. All callers use
# the absolute trunk helper, so old worktrees cannot silently revive the old semaphore.
# Kernel locks cannot expire beneath a live job. Children inherit the lock descriptor,
# so killing a wrapper does not release a still-running command's slot.
. "$(dirname "$0")/lib/legacy-env.sh" # legacy environment names, see docs/NAMES.md
# Named unit tests here cap Vitest at 2 workers. A release's own suite runs on Nexus (#1050); the 6
# workers below apply only when one is forced onto this machine with MIRA_BETA_SUITE_ON_MAC (#706).
if [ -n "${MIRA_HEAVY_RELEASE:-}" ]; then
  _vitest_default="${MIRA_RELEASE_VITEST_WORKERS:-6}"
else
  _vitest_default=2
fi
: "${VITEST_MAX_WORKERS:=$_vitest_default}"; : "${VITEST_MAX_THREADS:=$_vitest_default}"; : "${VITEST_MAX_FORKS:=$_vitest_default}"
export VITEST_MAX_WORKERS VITEST_MAX_THREADS VITEST_MAX_FORKS
[ "$*" = status ] && exec python3 "$(dirname "$0")/heavy.py" status
exec python3 "$(dirname "$0")/heavy.py" "$@"
