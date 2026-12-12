#!/bin/sh
# One heavy job: start vite from the worktree on private ports, run the driver, stop vite.
# Usage: run.sh <driver args after the base url...>
WT=${WT:-/private/tmp/mira-535-scenes}
DIR=/tmp/mira-535-driver
PORT=5291
ROOM=8891
LIMIT=${LIMIT:-1500}
VPID=""
cleanup() {
  [ -n "$WPID" ] && kill "$WPID" 2>/dev/null
  if [ -n "$VPID" ]; then kill "$VPID" 2>/dev/null; sleep 2; kill -9 "$VPID" 2>/dev/null; fi
  # The room server is vite's child (server/dev.ts on our private port): stop that one PID if it outlived vite.
  R=$(timeout 5 lsof -nP -iTCP:$ROOM -sTCP:LISTEN -t | head -1)
  if [ -n "$R" ] && ps -o command= -p "$R" | grep -q "server/dev.ts"; then echo "stopping room server $R"; kill "$R"; fi
}
trap 'cleanup; exit 143' TERM INT
perl -e 'sleep shift; kill "TERM", shift' "$LIMIT" $$ </dev/null >/dev/null 2>&1 &
WPID=$!
cd "$WT" || exit 1
MIRA_ROOM_PORT=$ROOM MIRA_VITE_CACHE=$DIR/vite-cache node "$WT/node_modules/vite/bin/vite.js" --port $PORT --strictPort > "$DIR/vite.log" 2>&1 &
VPID=$!
echo "vite pid $VPID"
i=0
while [ $i -lt 90 ]; do
  if curl -s -m 2 -o /dev/null "http://localhost:$PORT/"; then break; fi
  sleep 1; i=$((i+1))
done
L=$(timeout 5 lsof -nP -iTCP:$PORT -sTCP:LISTEN -t | head -1)
echo "listener on $PORT: $L (mine: $VPID)"
ps -o pid,ppid,command -p "$L" | tail -1
timeout 1200 node "$DIR/driver.mjs" "http://${HOSTNAME_FOR_PAGE:-localhost}:$PORT/" "$@" &
DPID=$!
wait $DPID
RC=$?
cleanup
echo "driver exit $RC"
exit $RC
