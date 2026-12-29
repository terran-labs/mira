#!/bin/sh
# The one small job on the release Mac that keeps the lost work ledger current (#1063; the owner,
# 24 December 2026: "One small job on the Mac, outside Vorteo"). launchd starts it, so it goes on when
# every agent is out of allowance or Vorteo restarts.
#
#   tools/ledger-job.sh run [--label]                 one turn: what launchd runs every ten minutes
#   tools/ledger-job.sh plist [--label]               print the launchd file, install nothing
#   tools/ledger-job.sh install <commit> [--label]    copy the tools at <commit>, write the file, load it
#   tools/ledger-job.sh uninstall                     unload it and remove its file and its copy
#
# This Mac's interface must never go unresponsive (the owner). Everything runs at nice 19 with background
# disk priority. The page is rebuilt once an hour whatever the load: 36 seconds of processor time on
# 24 December 2026, spread over six minutes at a load of 40. Reading the worktrees costs more than all
# the rest together, so that waits for a one minute load of 12 or less (the coordinator, the same day). A
# turn with both, not the first one in a new folder: 137 seconds of processor time in 189, less than one core's
# worth, with 500 git processes, at most four at once. After the rescue learnt to look for copies: 165 in 243.
# While a release holds this Mac or waits at its gate, no turn and no further step of one starts: a gate counts
# two minutes of a low load, and a turn would keep it waiting. The page's first line then says what it waits for,
# and the next look is ten minutes later.
# A turn looks for a quiet moment every ten minutes, and the page says how old the last reading is, in red past six
# hours. Two turns never run at once: a lock file holds the process id. A turn that fails is not tried
# again for an hour, and a step that takes over fifteen minutes is ended with everything it started.
#
# It never sends messages to threads: the ledger's --nudge cannot tell a thread that was paused in words
# from one that was forgotten, so it is for a person to run.
#
# The first install writes down when it was made and which work was already on one disk only, in start.json
# beside the page: no row's clock starts before that, and that work has 48 hours (the coordinator, 24 December
# 2026). It is written once. Neither a second install nor uninstall moves it.
#
# launchd runs a copy of the tools as they were at <commit>, kept beside the page: a branch changing
# here never changes what this Mac runs by itself. Install again to move to a newer commit.
#
# For tests: MIRA_HEAVY_ROOT, MIRA_LEDGER_DIR, MIRA_LEDGER_MAX_LOAD (12), MIRA_LEDGER_EVERY_S (3300), MIRA_LEDGER_LIMIT_S (900).
set -u
LABEL=cc.mira.lost-work-ledger
HERE="$(cd "$(dirname "$0")" && pwd)"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
# The collector and the rescue, run as they are here, only read and write their own record beside the page:
# nothing is pushed or copied off this Mac by this job.
FILES="tools/ledger-job.sh tools/lost-work-ledger.mjs tools/nexus-collector.mjs tools/local-rescue.mjs tools/accepted.mjs tools/unshipped-report.mjs tools/ship-dry.mjs tools/lib/ledger-judge.mjs tools/lib/ledger-page.mjs tools/lib/ledger-asks.mjs tools/lib/hidden-failures.mjs tools/lib/lost-work.mjs tools/lib/nexus-read-queue.py"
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
for flag in "$@"; do case "$flag" in --label) ;; *) fail "unknown option $flag" ;; esac; done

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
  <dict><key>PATH</key><string>/opt/homebrew/opt/node@24/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string></dict>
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

# One step at the lowest priority, in a process group of its own. At the limit, or when this turn is told
# to stop, that group is ended: the step and whatever it started, and nothing else.
# shellcheck disable=SC2016 # perl's own variables
STEP='
  my $limit = shift; my $late = 0;
  my $pid = fork; die "cannot fork\n" unless defined $pid;
  if (!$pid) { setpgrp(0, 0); exec @ARGV or die "cannot run $ARGV[0]\n" }
  setpgrp($pid, $pid);
  # Asked to stop, and ended five seconds later if it does not listen.
  my $end = sub { kill $late ? "KILL" : "TERM", -$pid; $late = 1; alarm($limit < 5 ? $limit : 5) };
  $SIG{ALRM} = $SIG{TERM} = $SIG{INT} = $end;
  alarm $limit;
  while (waitpid($pid, 0) < 0 && $!{EINTR}) {}
  my $rc = $? & 127 ? 128 + ($? & 127) : $? >> 8;
  if ($late) { alarm 0; sleep 2; kill "KILL", -$pid; $rc = 142 }
  exit $rc;
'
# Waited for in the background, because sh acts on a signal only between commands it waits for this way.
step=""
low() { nice -n 19 /usr/bin/perl -e "$STEP" "${MIRA_LEDGER_LIMIT_S:-900}" "$@" & step=$!; wait "$step"; }

# Whether a file is missing or 55 minutes old.
due() { [ ! -f "$1" ] || [ $(( $(date +%s) - $(stat -f %m "$1") )) -ge "${MIRA_LEDGER_EVERY_S:-3300}" ]; }
quiet() { load="$(sysctl -n vm.loadavg | awk '{print $2}')"; awk "BEGIN{exit !($load <= ${MIRA_LEDGER_MAX_LOAD:-12})}"; }

# Whether a release holds this Mac, by the rules of hold_phase in tools/heavy.py: the file names its process, and
# neither a process that is gone nor a file over three hours old holds anything.
release_holds() {
  hold="${MIRA_HEAVY_ROOT:-${TMPDIR:-/tmp}/syn3h-heavy-v2}/hold"
  # The release may take its file away between any two of these, and an empty time in the sum would end the turn.
  made="$(stat -f %m "$hold" 2>/dev/null)" || return 1
  holder="$(awk '{print $1; exit}' "$hold" 2>/dev/null)" || return 1
  [ -n "$made" ] && [ -n "$holder" ] && [ $(( $(date +%s) - made )) -lt 10800 ] && ps -p "$holder" >/dev/null 2>&1
}
# What this turn did not finish is due again at once, so the page is not an hour late for a release of ten minutes.
yield() {
  release_holds || return 0
  say "WAITS: a release holds this Mac"
  rm -f "$paged"
  [ ! -f "$DIR/ledger.json" ] || low node "$HERE/lost-work-ledger.mjs" --out "$DIR" --waiting >/dev/null || say "could not write that on the page"
  exit 0
}

run() {
  mkdir -p "$DIR" && chmod 700 "$DIR" || exit 1
  # Touched when an attempt starts, so one that fails is not repeated every ten minutes.
  paged="$DIR/page.tried"; read_trees="$DIR/worktrees.tried"
  trees=no; page=no
  if quiet && due "$read_trees"; then trees=yes; fi
  if due "$paged"; then page=yes; fi
  if [ $trees = no ] && [ $page = no ]; then exit 0; fi
  lock="$DIR/job.pid"
  holder="$(cat "$lock" 2>/dev/null || true)"
  # Only a living ledger job holds the lock: a process id left by a crash may since be anybody's.
  case "$(ps -o command= -p "${holder:-0}" 2>/dev/null)" in
    *ledger-job.sh*) say "SKIPPED: turn $holder is still running"; exit 0 ;;
    *) rm -f "$lock" ;;
  esac
  (set -C; echo "$$" > "$lock") 2>/dev/null || { say "SKIPPED: another turn just started"; exit 0; }
  trap 'rm -f "$lock"' EXIT
  # launchd is stopping this turn: end the step it is on, by the id kept above, then go.
  trap '[ -z "$step" ] || { kill "$step" 2>/dev/null; wait "$step"; }; say "STOPPED"; exit 143' INT TERM
  cd "$ROOT" || exit 1
  yield
  # Keep the log short; launchd appends to it.
  if [ -f "$DIR/job.log" ] && [ "$(wc -l < "$DIR/job.log")" -gt 400 ]; then tail -200 "$DIR/job.log" > "$DIR/job.log.draft" && cat "$DIR/job.log.draft" > "$DIR/job.log"; rm -f "$DIR/job.log.draft"; fi
  say "START load $load"
  [ $page = no ] || touch "$paged"
  # No automatic maintenance: in a repository with over a thousand worktrees it would be the heaviest step.
  low git -c maintenance.auto=false -c gc.auto=0 fetch --quiet --prune origin || say "could not fetch; the page says what is missing"
  yield
  [ $page = no ] || low node "$HERE/nexus-collector.mjs" --out "$DIR/nexus-collector.json" >/dev/null || say "the Nexus collector failed; the page says how old its record is"
  # Asked again: those two may have taken many minutes.
  if [ $trees = yes ] && ! quiet; then
    say "worktrees not read: load $load"; trees=no
    # This turn was only for them. A load that swings around the limit must not rebuild the page every ten minutes.
    if [ $page = no ]; then say "END rc=0, the page is not due"; exit 0; fi
  fi
  yield
  if [ $trees = yes ]; then
    touch "$read_trees"
    say "reading worktrees, load $load"
    low node "$HERE/local-rescue.mjs" --quick --counts --out "$DIR/local-rescue.json" >/dev/null; rc=$?
    # 75: a backup or another listing is at work on the same record. That is no failure, so the next turn reads.
    if [ $rc = 75 ]; then
      rm -f "$read_trees"; say "worktrees not read: another run of the rescue is at work"
      # The same as above: a backup of an hour must not rebuild the page every ten minutes.
      if [ $page = no ]; then say "END rc=0, the page is not due"; exit 0; fi
    elif [ $rc != 0 ]; then say "the local rescue failed; the page says how old its record is"; fi
  fi
  yield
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
    # Beside the copy in use, looked over, and only then put in its place.
    rm -rf "$JOB.new" && mkdir -p "$JOB.new" || exit 1
    # shellcheck disable=SC2086 # FILES is a list
    git -C "$ROOT" archive -o "$JOB.new/tools.tar" "$COMMIT" $FILES || { rm -rf "$JOB.new"; fail "that commit does not have the ledger's tools"; }
    tar -x -C "$JOB.new" -f "$JOB.new/tools.tar" || fail "could not unpack the tools"
    rm "$JOB.new/tools.tar"
    for f in $FILES; do [ -s "$JOB.new/$f" ] || fail "$f is missing from the copy in $JOB.new"; done
    echo "$COMMIT" > "$JOB.new/COMMIT"
    started=no; [ -f "$DIR/start.json" ] || started=yes
    (cd "$ROOT" && node "$JOB.new/tools/lost-work-ledger.mjs" --out "$DIR" --start) || fail "nothing was changed"
    launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
    # Unloading returns before it is done, and loading again too early fails.
    tries=0; while launchctl print "gui/$(id -u)/$LABEL" >/dev/null 2>&1 && [ $tries -lt 20 ]; do sleep 1; tries=$((tries + 1)); done
    # An install that fails here leaves nothing that launchd would start at the next login, and no start.
    undo() { rm -f "$PLIST"; [ $started = no ] || rm -f "$DIR/start.json"; fail "$1, so nothing is installed"; }
    rm -rf "$JOB"
    mv "$JOB.new" "$JOB" || undo "could not put the new copy in place"
    plist "$@" > "$PLIST"
    launchctl bootstrap "gui/$(id -u)" "$PLIST" || undo "launchctl would not load $PLIST"
    echo "Installed $LABEL from $COMMIT. Log: $DIR/job.log. Remove it with: tools/ledger-job.sh uninstall" ;;
  uninstall)
    launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || echo "It was not loaded."
    rm -f "$PLIST"
    rm -rf "$JOB" "$JOB.new"
    echo "Removed $LABEL. The last page stays in $DIR." ;;
  *) echo 'usage: tools/ledger-job.sh run | plist | install <commit> | uninstall   [--label]' >&2; exit 2 ;;
esac
