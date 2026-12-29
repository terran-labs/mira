#!/bin/sh
# Ship a production release the way the Orchestrator does: for a beta, see that Nexus passed this
# exact commit, wait out the gap after the last release, wait at the load gate, prove it with a dry
# run, wait at the gate again, then run tools/release.sh. Holds the machine for heavy jobs throughout
# (tools/heavy.py), by phase:
#   gate     from each gate wait until release.sh starts: no other heavy job starts at all,
#            because extra load is what keeps a release waiting at its gate;
#   running  written by release.sh itself: one other heavy job may share a slot beside it;
#   quiet    also release.sh, from each deploy to the end of its
#            checks: no other heavy job.
# A job already running is never stopped. The hold names this script's PID, then release.sh's,
# so it lifts when either ends, even if killed.
#
#   tools/ship.sh <release number> "<note>"
#
# Start it in its own session so a tool runner cannot end it with a background task, and
# watch the outcome files, not the process:
#   nohup python3 -c 'import os,sys; os.setsid(); os.execvp(sys.argv[1], sys.argv[1:])' \
#     tools/ship.sh N "note" > "${TMPDIR:-/tmp}/mira-ship-N.out" 2>&1 &
# Outcome files: $TMPDIR/mira-ship-N-dry.log and .rc (dry run), $TMPDIR/mira-ship-N-release.log
# and .rc (the release); $TMPDIR/mira-ship-N.done is written last with the final status.
#
# Settings (environment; defaults are the Foreman's rules of 21 November 2026):
#   MIRA_SHIP_GAP_S      900   seconds after the last recorded release before starting
#   MIRA_GATE_LOAD       12    the one-minute load average must stay below this...
#   MIRA_GATE_HOLD_S     120   ...for this long without a break
#   MIRA_GATE_TIMEOUT_S  3600  give up (no release) if the gate has not passed by then
#   MIRA_GATE_POLL_S     10    how often to read the load
#   MIRA_SHIP_DRY        1     0 skips the dry run; a beta decides by what changed (tools/ship-dry.mjs);
#                              a promotion has no dry run and is refused when this asks for one
#   MIRA_SHIP_RELEASE    tools/release.sh, MIRA_SHIP_OUT $TMPDIR, MIRA_SHIP_STABLE ../Syn3h-stable: for tests
. "$(dirname "$0")/lib/legacy-env.sh" # legacy environment names, see docs/NAMES.md
set -u
cd "$(dirname "$0")/.."
N="${1:-}"; NOTE="${2:-}"
case "$N" in ''|*[!0-9]*) echo "usage: tools/ship.sh <n> \"note\" [--beta | --promote <frozen-id> --approved <version> --approval \"<words>\"]" >&2; exit 2 ;; esac
[ -n "$NOTE" ] || { echo "ship.sh: give a note" >&2; exit 2; }
# The rest is passed to release.sh unchanged: --beta, or --promote with the owner's approval.
shift 2
MODE="${1:-}"
GAP="${MIRA_SHIP_GAP_S:-900}"; LIMIT="${MIRA_GATE_LOAD:-12}"; HOLD_S="${MIRA_GATE_HOLD_S:-120}"
TIMEOUT="${MIRA_GATE_TIMEOUT_S:-3600}"; POLL="${MIRA_GATE_POLL_S:-10}"
RELEASE="${MIRA_SHIP_RELEASE:-tools/release.sh}"; OUT="${MIRA_SHIP_OUT:-${TMPDIR:-/tmp}}/mira-ship-$N"
STABLE="${MIRA_SHIP_STABLE:-../Syn3h-stable}"
HOLD_ROOT="${MIRA_HEAVY_ROOT:-${TMPDIR:-/tmp}/syn3h-heavy-v2}"; HOLD="$HOLD_ROOT/hold"
rm -f "$OUT-dry.rc" "$OUT-release.rc" "$OUT.done"
# The result carries how busy the machine was around each smoke test (tools/smoke-busy.py).
READINGS=""
readings() {
  _lines="$(grep '^SMOKE MACHINE' "$1" 2>/dev/null)" || return 0
  READINGS="$READINGS
$_lines"
}
finish() { echo "$1$READINGS" > "$OUT.done"; echo "DONE: $1$READINGS"; exit 0; }
# Our own hold only: never remove one naming another process (release.sh's, or another ship).
unhold() { [ "$(head -1 "$HOLD" 2>/dev/null)" = "$$" ] && rm -f "$HOLD"; return 0; }
trap unhold EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# The version this ships as, and whether the notes are for it, before any waiting: a train
# prepared before midnight Pacific ships with the next day's number (release.sh checks again
# when it starts, in case midnight passes during the gap or the gate).
if [ "$MODE" = "--promote" ]; then
  # A promotion ships the beta's frozen copy: its version is fixed, and it was proven when it
  # shipped as a beta, so there is no dry run (no build either). Asked for one, it stops here: this
  # script used to set the request to 0 and ship to production (#1103).
  case "${MIRA_SHIP_DRY:-0}" in 0) ;; *) finish "MIRA_SHIP_DRY=$MIRA_SHIP_DRY is refused on a promotion: there is no dry promotion, and this would ship to production; nothing released. To check a promotion without making one, run the read-only check: node tools/release-tiers.mjs production --frozen <copy> --fingerprint <fingerprint> --receipt <receipt> --require-receipt (ops/RELEASE.md)" ;; esac
  VERSION="$(node -e 'try{process.stdout.write(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).version||"")}catch{}' "$STABLE/${2:-none}/dist/build.json")"
  [ -n "$VERSION" ] || finish "no frozen copy $STABLE/${2:-} to promote"
  MIRA_SHIP_DRY=0
else
  VERSION="$(node tools/release-notes.mjs next)" || finish "could not compute the version"
  # A beta runs its dry run only when the room could break: something under server/, src/net/,
  # shared/ or the Workers config changed since the previous beta (tools/ship-dry.mjs, #706).
  # MIRA_SHIP_DRY=1 forces it on, MIRA_SHIP_DRY=0 off. The decision and its reason are logged.
  if [ "$MODE" = "--beta" ]; then
    DECISION="$(node tools/ship-dry.mjs)" || DECISION="DRY RUN DECISION: run (tools/ship-dry.mjs failed)"
    echo "$DECISION"
    case "$DECISION" in "DRY RUN DECISION: skip"*) MIRA_SHIP_DRY=0 ;; *) MIRA_SHIP_DRY=1 ;; esac
  fi
fi
echo "Version: $VERSION${MODE:+ ($MODE)}"
node tools/release-notes.mjs check "$VERSION" || finish "the release notes are not for $VERSION; nothing released (see the fix above)"
# A beta's unit suite ran on Nexus (#1050). Check this local receipt before the network accepted-list
# query, the gap, the dry run and the gate; release.sh asks again before it freezes.
if [ "$MODE" = "--beta" ] && [ -z "${MIRA_BETA_SUITE_ON_MAC:-}${MIRA_SKIP_TIER:-}" ]; then
  node tools/release-tiers.mjs suite-result || finish "no passing Nexus suite result for this commit; nothing released (see above)"
fi

# A beta carries every accepted tip, or names the ones it leaves behind (tools/accepted.mjs, #1063).
if [ "$MODE" = "--beta" ]; then
  node tools/accepted.mjs check; rc=$?
  [ "$rc" -ne 1 ] || finish "the train leaves accepted work behind; nothing released (see TRAIN CHECK above)"
  [ "$rc" -eq 0 ] || finish "the accepted list could not be read; nothing released (see TRAIN CHECK above)"
fi

# The gap after the last release, so queued builder jobs can run between releases.
LAST="$STABLE/releases.tsv"
if [ "$GAP" -gt 0 ] && [ -f "$LAST" ]; then
  until=$(( $(stat -f %m "$LAST") + GAP ))
  while [ "$(date +%s)" -lt "$until" ]; do sleep 20; done
  echo "GAP OK: $GAP s after the last recorded release"
fi

# The gate: hold the machine fully ('gate') and wait for the load to stay low.
gate() {
  python3 tools/heavy.py hold gate "$$" || finish "another release holds the machine; nothing released"
  start=$(date +%s); since=0
  while :; do
    load=$(sysctl -n vm.loadavg | awk '{print $2}'); now=$(date +%s)
    if awk "BEGIN{exit !($load < $LIMIT)}"; then
      [ "$since" -eq 0 ] && since=$now
      if [ $((now - since)) -ge "$HOLD_S" ]; then echo "GATE PASSED load=$load at $(date '+%H:%M:%S')"; break; fi
    else
      since=0; echo "GATE WAIT load=$load at $(date '+%H:%M:%S')"
    fi
    [ $((now - start)) -lt "$TIMEOUT" ] || finish "gate timeout after $TIMEOUT s; nothing released"
    sleep "$POLL"
  done
}

# The dry run (a release.sh run of its own: it holds the machine 'running' while it lasts). Behind the gate
# too: its two-player smoke once met a machine busy with other work and failed a good build (#920).
if [ "${MIRA_SHIP_DRY:-1}" != 0 ]; then
  gate
  PREV="$(readlink "$STABLE/current" 2>/dev/null || true)"
  "$RELEASE" "$N" "$NOTE" --dry-run > "$OUT-dry.log" 2>&1; rc=$?; echo "$rc" > "$OUT-dry.rc"; readings "$OUT-dry.log"
  # A dry run repoints the stable channel at its own copy; put it back.
  [ -z "$PREV" ] || ln -sfn "$PREV" "$STABLE/current"
  echo "DRY rc=$rc $(grep -E '^DRY RUN' "$OUT-dry.log" | tail -1)"
  [ "$rc" -eq 0 ] || finish "dry run failed rc=$rc"
fi

# Again after the dry run, which loads the machine itself.
gate

# The release takes the hold over ('running') as it starts; ours stays until then.
echo "START $(date '+%H:%M:%S') load $(sysctl -n vm.loadavg)"
"$RELEASE" "$N" "$NOTE" "$@" > "$OUT-release.log" 2>&1; rc=$?; echo "$rc" > "$OUT-release.rc"; readings "$OUT-release.log"
echo "END $(date '+%H:%M:%S') release rc=$rc"
finish "release rc=$rc"
