#!/bin/sh
# The one small job on the release Mac that keeps the lost work ledger current (#1063; the owner,
# 24 December 2026: "One small job on the Mac, outside Vorteo"). launchd starts it, so it goes on when
# every agent is out of allowance or Vorteo restarts.
#
#   tools/ledger-job.sh run [--label] [--nudge]                 one turn: what launchd runs every ten minutes
#   tools/ledger-job.sh plist [--label] [--nudge]               print the launchd file, install nothing
#   tools/ledger-job.sh install <commit> [--label] [--nudge]    copy the tools at <commit>, write the file, load it
#   tools/ledger-job.sh uninstall                               unload it and remove its file and its copy
#
# This Mac's interface must never go unresponsive (the owner), so a turn does nothing at all when the
# page is under 55 minutes old, when the one minute load is above 12, or when another turn is running
# (a lock file holds its process id). A busy hour therefore gets six chances, and a page nobody could
# rebuild says how old it is. The work itself runs at nice 19 with background disk priority, and each
# tool is ended after fifteen minutes: on 24 December 2026 the load went from 26 to 59 during a turn,
# and at that priority it had hardly moved after ten.
#
# launchd runs a copy of the tools as they were at <commit>, kept beside the page: a branch changing
# here never changes what this Mac runs by itself. Install again to move to a newer commit.
#
# For tests: MIRA_LEDGER_DIR, MIRA_LEDGER_MAX_LOAD (12), MIRA_LEDGER_EVERY_S (3300), MIRA_LEDGER_LIMIT_S (900).
set -u
LABEL=cc.mira.lost-work-ledger
HERE="$(cd "$(dirname "$0")" && pwd)"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
FILES="tools/ledger-job.sh tools/lost-work-ledger.mjs tools/accepted.mjs tools/unshipped-report.mjs tools/ship-dry.mjs tools/lib/ledger-judge.mjs tools/lib/ledger-page.mjs tools/lib/ledger-asks.mjs"
# The two sibling tools (#1063), copied when <commit> has them. Run plainly, each only reads and writes
# its own record beside the page: nothing is pushed or copied off this Mac by this job.
SIBLINGS="tools/nexus-collector.mjs tools/local-rescue.mjs tools/lib/lost-work.mjs tools/lib/nexus-read-queue.py"
say() { echo "$(date '+%Y-%m-%d %H:%M:%S') $*"; }
fail() { echo "ledger-job: $*" >&2; exit 1; }

# The main checkout: beside the shared git folder, or two folders above an installed copy.
case "$HERE" in
  */.runtime/ledger/job/tools) ROOT="${HERE%/.runtime/ledger/job/tools}" ;;
  *) ROOT="$(dirname "$(git -C "$HERE" rev-parse --path-format=absolute --git-common-dir)")" || exit 1 ;;
esac
DIR="${MIRA_LEDGER_DIR:-$ROOT/.runtime/ledger}"
JOB="$DIR/job"

COMMAND="${1:-}"
[ $# -eq 0 ] || shift
if [ "$COMMAND" = install ]; then COMMIT="${1:-}"; [ $# -eq 0 ] || shift; fi
for flag in "$@"; do case "$flag" in --label|--nudge) ;; *) fail "unknown option $flag" ;; esac; done

plist() {
  extra=""
  for flag in "$@"; do extra="$extra
    <string>$flag</string>"; done
  cat <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/sh</string>
    <string>$JOB/tools/ledger-job.sh</string>
    <string>run</string>$extra
  </array>
  <key>WorkingDirectory</key><string>$ROOT</string>
  <key>EnvironmentVariables</key>
  <dict><key>PATH</key><string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string></dict>
  <key>StartInterval</key><integer>600</integer>
  <key>RunAtLoad</key><true/>
  <key>ProcessType</key><string>Background</string>
  <key>Nice</key><integer>19</integer>
  <key>LowPriorityIO</key><true/>
  <key>StandardOutPath</key><string>$DIR/job.log</string>
  <key>StandardErrorPath</key><string>$DIR/job.log</string>
</dict>
</plist>
PLIST
}

# One tool, at the lowest priority and never for longer than the limit.
# shellcheck disable=SC2016 # perl's own variables
low() { nice -n 19 /usr/bin/perl -e 'alarm shift; exec @ARGV or die "cannot run $ARGV[0]\n"' "${MIRA_LEDGER_LIMIT_S:-900}" "$@"; }

run() {
  mkdir -p "$DIR" && chmod 700 "$DIR" || exit 1
  page="$DIR/ledger.json"
  if [ -f "$page" ] && [ $(( $(date +%s) - $(stat -f %m "$page") )) -lt "${MIRA_LEDGER_EVERY_S:-3300}" ]; then exit 0; fi
  load="$(sysctl -n vm.loadavg | awk '{print $2}')"
  if awk "BEGIN{exit !($load > ${MIRA_LEDGER_MAX_LOAD:-12})}"; then say "SKIPPED: load $load"; exit 0; fi
  lock="$DIR/job.pid"
  holder="$(cat "$lock" 2>/dev/null || true)"
  # Only a living ledger job holds the lock: a process id left by a crash may since be anybody's.
  case "$(ps -o command= -p "${holder:-0}" 2>/dev/null)" in
    *ledger-job.sh*) say "SKIPPED: turn $holder is still running"; exit 0 ;;
    *) rm -f "$lock" ;;
  esac
  (set -C; echo "$$" > "$lock") 2>/dev/null || { say "SKIPPED: another turn just started"; exit 0; }
  trap 'rm -f "$lock"' EXIT
  trap 'exit 143' INT TERM
  # Keep the log short; launchd appends to it.
  if [ -f "$DIR/job.log" ] && [ "$(wc -l < "$DIR/job.log")" -gt 400 ]; then tail -200 "$DIR/job.log" > "$DIR/job.log.draft" && cat "$DIR/job.log.draft" > "$DIR/job.log"; rm -f "$DIR/job.log.draft"; fi
  say "START load $load"
  cd "$ROOT" || exit 1
  low git fetch --quiet origin || say "could not fetch; the page says what is missing"
  [ ! -f "$HERE/nexus-collector.mjs" ] || low node "$HERE/nexus-collector.mjs" --out "$DIR/nexus-collector.json" >/dev/null || say "the Nexus collector failed; the page says how old its record is"
  [ ! -f "$HERE/local-rescue.mjs" ] || low node "$HERE/local-rescue.mjs" --quick --counts --out "$DIR/local-rescue.json" >/dev/null || say "the local rescue failed; the page says how old its record is"
  low node "$HERE/lost-work-ledger.mjs" --out "$DIR" "$@"; rc=$?
  say "END rc=$rc"
  exit "$rc"
}

case "$COMMAND" in
  run) run "$@" ;;
  plist) plist "$@" ;;
  install)
    COMMIT="$(git -C "$ROOT" rev-parse --verify --quiet "${COMMIT:-}^{commit}")" || fail "install needs the commit to run, for example origin/release/beta-3538"
    mkdir -p "$DIR" "$(dirname "$PLIST")" && chmod 700 "$DIR" || exit 1
    for f in $SIBLINGS; do git -C "$ROOT" cat-file -e "$COMMIT:$f" 2>/dev/null && FILES="$FILES $f"; done
    rm -rf "$JOB" && mkdir -p "$JOB" || exit 1
    # shellcheck disable=SC2086 # FILES is a list
    git -C "$ROOT" archive "$COMMIT" $FILES | tar -x -C "$JOB" || fail "that commit does not have the ledger's tools"
    echo "$COMMIT" > "$JOB/COMMIT"
    plist "$@" > "$PLIST"
    launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
    launchctl bootstrap "gui/$(id -u)" "$PLIST" || fail "launchctl would not load $PLIST"
    echo "Installed $LABEL from $COMMIT. Log: $DIR/job.log. Remove it with: tools/ledger-job.sh uninstall" ;;
  uninstall)
    launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || echo "It was not loaded."
    rm -f "$PLIST"
    rm -rf "$JOB"
    echo "Removed $LABEL. The last page stays in $DIR." ;;
  *) echo 'usage: tools/ledger-job.sh run | plist | install <commit> | uninstall   [--label] [--nudge]' >&2; exit 2 ;;
esac
