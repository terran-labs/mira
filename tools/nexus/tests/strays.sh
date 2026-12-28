#!/bin/bash
# strays.sh <nexus-queue.py>: nexus-strays.py stops the endless loop a tool test left behind only inside the
# folder it is given, and leaves the same loop in another folder, and any other command, alone.
. "$(dirname "$0")/own-folder.sh"
SRC="$(cd "$(dirname "$1")" && pwd)"; H="$(mktemp -d)"; mkdir -p "$H/mine" "$H/other"
( cd "$H/mine" && exec python3 -c 'while True: pass' ) & A=$!
( cd "$H/other" && exec python3 -c 'while True: pass' ) & B=$!
( cd "$H/mine" && exec python3 -c 'import time; time.sleep(30)' ) & C=$!
sleep 1
LOOK="$(python3 -I "$SRC/nexus-strays.py" "$H/mine" --look | tail -1)"
GONE="$(python3 -I "$SRC/nexus-strays.py" "$H/mine" --parent-gone | tail -1)"  # their parent, this script, is alive
DONE="$(python3 -I "$SRC/nexus-strays.py" "$H/mine" | tail -1)"
sleep 1
ok() { if eval "$2"; then echo "ok   $1"; else echo "FAIL $1"; BAD=1; fi; }
BAD=0
ok "looking finds the one loop and stops nothing" '[ "$LOOK" = "strays: 1" ]'
ok "a loop whose parent is alive is left when asked for orphans" '[ "$GONE" = "strays: 0" ]'
ok "it stops the loop in its own folder" '[ "$DONE" = "strays: 1" ] && ! kill -0 $A 2>/dev/null'
ok "the same loop in another folder still runs" 'kill -0 $B 2>/dev/null'
ok "another command in its own folder still runs" 'kill -0 $C 2>/dev/null'
kill $B $C 2>/dev/null; wait 2>/dev/null
echo "STRAYS TEST $([ $BAD = 0 ] && echo PASS || echo FAIL)"
[ $BAD = 0 ]
