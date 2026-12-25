#!/bin/bash
# nexus-capture.sh <commit> <name> [--server '<command>'] [--with <file>]... [--limit <seconds>] -- '<capture command>'
#
# One browser job: a worktree, a server, the capture, the server stopped, the worktree cleaned for the next job or
# removed (nexus-lib.sh). It waits for a browser slot (nexus-lanes.sh). Both commands run in the worktree and see:
#   $NEXUS_PORT, $NEXUS_URL   a free port and http://127.0.0.1:<port>/
#   $MIRA_ROOM_PORT           a free port for the room server, which the dev server starts itself
#   $NEXUS_OUT                ~/mira-out/<name>, where the capture writes what you want to keep
# --server  default: the dev server without file watching, nexus-serve.mjs   ('none' for no server)
# --with    copy an uncommitted script into the worktree's tools folder
# --limit   the capture's own limit in seconds, default 900. The command sees it as MIRA_HEAVY_TIMEOUT_S
set -u
[ $# -ge 4 ] || { sed -n 2,14p "$0"; exit 2; }
if [ -z "${NEXUS_INNER:-}" ]; then
  . "$HOME/mira-runner/nexus-lanes.sh"
  queue_only capture "$@"
  # The limit around the whole job: 45 minutes, or what --limit asks for and 15 minutes to set up. Until 24 December
  # 2026 it was 45 minutes whatever --limit said, and a production tier that had asked for two hours met it.
  ASKED=0; before=""
  for a in "$@"; do [ "$a" != -- ] || break; [ "$before" != --limit ] || ASKED="${a%.*}"; before="$a"; done
  case "$ASKED" in ''|*[!0-9]*) ASKED=0 ;; esac
  WHOLE=$((ASKED + 900)); [ "$WHOLE" -gt 2700 ] || WHOLE=2700
  exec env NEXUS_INNER=1 MIRA_HEAVY_ROOT="$HOME/mira-locks/${NEXUS_LANE:-browser}" MIRA_HEAVY_SLOTS="${NEXUS_SLOTS:-$BROWSER_SLOTS}" MIRA_HEAVY_LANE=heavy \
    MIRA_HEAVY_TIMEOUT_S="${NEXUS_TIMEOUT_S:-$WHOLE}" python3 "$HOME/mira-runner/heavy.py" bash "$0" "$@"
fi
. "$HOME/mira-runner/nexus-lib.sh"
COMMIT="$1"; NAME="$2"; shift 2
SERVER='exec node "$HOME/mira-runner/nexus-serve.mjs"'; LIMIT=900; WITH=(); READY=@vite/client
# READY: asking our own server for the page would make it read the source, and it would not see files the command copies in.
while [ $# -gt 0 ]; do case "$1" in
  --server) SERVER="$2"; READY=""; shift 2 ;;
  --with) WITH+=("$2"); shift 2 ;;
  --limit) LIMIT="$2"; shift 2 ;;
  --) shift; break ;;
  *) die "unknown option $1" ;;
esac; done
[ $# -eq 1 ] || die "give the capture as one quoted command after --"
case "$NAME" in ''|[!A-Za-z0-9]*|*[!A-Za-z0-9._~-]*) die "the name is one folder name" ;; esac
[ ! -L "$HOME/mira-out/$NAME" ] || die "~/mira-out/$NAME is a link"
SERVER_PID=""
finish() { [ -z "$SERVER_PID" ] || { killtree "$SERVER_PID"; wait "$SERVER_PID" 2>/dev/null; say "server $SERVER_PID stopped"; }; drop_tree; }
trap finish EXIT; trap 'exit 143' TERM INT
START=$SECONDS
make_tree "$COMMIT"
for f in ${WITH[@]+"${WITH[@]}"}; do cp "$f" "$WT/tools/" || die "could not copy $f"; done
# tools/browser-checks.mjs starts a server for each file: ours, for the same reason (it watches no files). Since #1103
# it and the checks take two settings for that and for where their pictures go, because the release's production tier
# accepts no result from a checkout with changed files. A commit from before that still gets the two edits.
export MIRA_BROWSER_CHECKS_SERVER="$RUNNER/nexus-serve.mjs" MIRA_CHECK_OUT="$HOME/mira-out/$NAME"
SETTINGS=1; grep -q MIRA_BROWSER_CHECKS_SERVER "$WT/tools/browser-checks.mjs" 2>/dev/null || SETTINGS=0
[ "$SETTINGS" = 1 ] || [ ! -f "$WT/tools/browser-checks.mjs" ] || sed -i '' "s#'node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', env.port, '--strictPort'#process.env.HOME + '/mira-runner/nexus-serve.mjs', env.port#" "$WT/tools/browser-checks.mjs"
# NEXUS_NESTED: a nexus-build.sh in the command runs here and now. Waiting for a suite slot would hold this one idle.
# The time it has is told to the command, under the name heavy.py uses: the release's production tier refuses to start
# under too short a limit (tools/release-tiers.mjs), and could not see this one on 24 December 2026. A tier that reads the
# time it will be stopped at instead (#1103) gets that from `deadline`, right before the command starts.
export MIRA_HEAVY_TIMEOUT_S="${LIMIT%.*}" NEXUS_NESTED=1 NEXUS_OUT="$HOME/mira-out/$NAME" MIRA_VITE_CACHE="$WT/.vite-cache"; mkdir -p "$NEXUS_OUT"
read -r NEXUS_PORT MIRA_ROOM_PORT < <(python3 -c 'import socket
a, b = socket.socket(), socket.socket()
for s in (a, b): s.bind(("127.0.0.1", 0))
print(a.getsockname()[1], b.getsockname()[1])')
export NEXUS_PORT MIRA_ROOM_PORT NEXUS_URL="http://127.0.0.1:$NEXUS_PORT/"
# The browser checks keep logs and pictures in /tmp by default, outside our home folder.
export MIRA_BROWSER_CHECKS_LOGS="$NEXUS_OUT/checks"
[ "$SETTINGS" = 1 ] || [ ! -d "$WT/tests/ui" ] || grep -l "'/tmp/" "$WT"/tests/ui/*.mjs | while read -r f; do sed -i '' "s#'/tmp/#'$NEXUS_OUT/#g" "$f"; done
# serve: starts the server and returns when it answers.
serve() {
  bash -c "$SERVER" >>"$NEXUS_OUT/server.log" 2>&1 & SERVER_PID=$!
  local end=$((SECONDS + 300))
  until curl -sf --max-time 5 -o /dev/null "$NEXUS_URL$READY"; do
    kill -0 "$SERVER_PID" 2>/dev/null || { tail -20 "$NEXUS_OUT/server.log"; SERVER_PID=""; die "the server ended before it answered"; }
    [ "$SECONDS" -lt "$end" ] || { tail -20 "$NEXUS_OUT/server.log"; die "no answer at $NEXUS_URL within 300 s"; }
    sleep 1
  done
  say "server $SERVER_PID answers at $NEXUS_URL"
}
# room: whether the room server answers that our dev server starts beside itself (vite.config.ts). Three times on 24 December
# 2026 it never did and printed nothing, twice in a fresh checkout and once in a reused one: the page then waits for nothing.
# It takes a second: 60 of 60 starts that evening. The first wait costs a restart and no more, so it is short; the second ends
# the job, so it is as long as tools/browser-checks.mjs waits for the same room server.
ROOM_WAIT_S="${NEXUS_ROOM_WAIT_S:-20}"; ROOM_LAST_S="${NEXUS_ROOM_LAST_S:-60}"
room() {
  local end=$((SECONDS + $1))
  until (exec 3<>"/dev/tcp/127.0.0.1/$MIRA_ROOM_PORT") 2>/dev/null; do [ "$SECONDS" -lt "$end" ] || return 1; sleep 0.5; done
}
kin() { local c; ps -ww -o pid=,etime=,time=,stat=,command= -p "$1"; for c in $(pgrep -P "$1" 2>/dev/null); do kin "$c"; done; }
if [ "$SERVER" != none ]; then
  : > "$NEXUS_OUT/server.log"; serve
  # Not waited for: a server of the job's own (--server), and a commit whose dev server starts no room server on this port. One
  # from before 22 November 2026 takes its port from another name, and is captured as it always was.
  if [ -n "$READY" ] && [ -z "${MIRA_NO_ROOM_SERVER:-}" ] && grep -q 'server/dev.ts' "$WT/vite.config.ts" 2>/dev/null && grep -q MIRA_ROOM_PORT "$WT/vite.config.ts" && ! room "$ROOM_WAIT_S"; then
    say "the room server on port $MIRA_ROOM_PORT is silent after $ROOM_WAIT_S s, so the server starts once more. What ran:"; kin "$SERVER_PID" | cut -c1-200
    OLD=$SERVER_PID; SERVER_PID=""; killtree "$OLD"  # cleared first: finish waits for it without a limit
    for _ in $(seq 20); do kill -0 "$OLD" 2>/dev/null || break; sleep 0.5; done
    # Ours, started above: left running it would lose its checkout under its feet and stay for good.
    ! kill -0 "$OLD" 2>/dev/null || { kill -9 "$OLD"; die "NO ROOM SERVER on port $MIRA_ROOM_PORT, and the server $OLD did not end when asked. The capture did not start: this says nothing about the commit"; }
    serve
    room "$ROOM_LAST_S" || {
      RAN="$(kin "$SERVER_PID")"; cut -c1-200 <<< "$RAN"; tail -20 "$NEXUS_OUT/server.log"
      # One that hangs is still there and has said nothing. One that a commit broke has ended, and its error is in the lines above.
      ! grep -q 'server/dev.ts' <<< "$RAN" || die "NO ROOM SERVER on port $MIRA_ROOM_PORT, twice, though it still runs. The capture did not start. Most likely the machine: a commit would show as processor time in the third column above"
      die "THE ROOM SERVER ENDED BY ITSELF, twice, and the capture did not start. Its last lines are above: the commit is the likely cause"
    }
    say "the room server answers at the second try"
  fi
fi
# Chrome is asked to draw on the graphics chip, also for a script that does not ask (nexus-chrome-exec). NEXUS_METAL=0 in the
# command turns it off. Not in a run, which opens no browser, and not in a job added with --alone, whose numbers are compared
# with older ones. A record that cannot be read counts as such a job. A job lent to another Mac has its record on Nexus, and one
# added with --alone is never lent (nexus-away.py).
lone() {
  [ -z "${NEXUS_LENT:-}" ] || return 1
  ! python3 -I -c 'import json, sys; sys.exit(bool(json.load(open(sys.argv[1])).get("alone")))' "$HOME/mira-queue/running/${NEXUS_QUEUE_JOB:-none}.json" 2>/dev/null
}
unset NEXUS_METAL; rm -f "$NEXUS_OUT/chrome-starts.log"
if [ "${NEXUS_LANE:-browser}" != run ]; then
  if lone; then say "Chrome is left as each script starts it, because this job runs alone or its record cannot be read"; else export NEXUS_METAL=1; fi
fi
deadline "$LIMIT"
limit "$LIMIT" bash -c "$1" 2>&1 | tee "$NEXUS_OUT/capture.log"; RC=${PIPESTATUS[0]}
[ "$RC" -ge 124 ] || ENDED=1  # one that was stopped, at its limit (124) or by a signal (128 and up), may have left anything
# A run that includes the tool tests leaves the same loop behind as a suite does (nexus-strays.py).
echo "strays from this job: $(python3 -I "$RUNNER/nexus-strays.py" "$WT" | tail -1 | cut -d" " -f2)"
if [ -s "$NEXUS_OUT/chrome-starts.log" ]; then sort "$NEXUS_OUT/chrome-starts.log" | uniq -c | sed 's/^ *\([0-9]*\) /Chrome started \1 times, /'
elif [ -n "${NEXUS_METAL:-}" ]; then echo "Chrome started 0 times through nexus-chrome-exec"; fi
ls -la "$NEXUS_OUT"
echo "NEXUS CAPTURE $([ "$RC" = 0 ] && echo DONE || echo FAILED) $SHA rc=$RC wall=$((SECONDS - START))s checkout=$NEXUS_CHECKOUT out=$NEXUS_OUT"
exit "$RC"
