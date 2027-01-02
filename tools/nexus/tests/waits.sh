#!/bin/bash
# waits.sh <nexus-queue.py>: `wait` for several jobs returns with the first and names the rest, refuses a thread's second ssh
# connection and any beyond our share, and ends when its connection is gone. In a throwaway home folder; the "ssh
# sessions" are shells that carry that name.
. "$(dirname "$0")/own-folder.sh"
NEW="$1"; H="$(mktemp -d)"; REAL_HOME="$HOME"
export HOME="$H" NEXUS_SESSIONS=1000 NEXUS_SESSION_LOOK_S=1 NEW; mkdir -p "$H/mira-queue"
git init -q "$H/mira"; C=$(git -C "$H/mira" -c user.name=t -c user.email=t@t commit -q --allow-empty -m a; git -C "$H/mira" rev-parse HEAD)
A() { python3 -I "$NEW" add --by "$1" run "$C" "$2" -- "node $2" 2>/dev/null | tail -1; }
# S <name> <id>...: a wait over a connection of its own. Its output goes to <name>.txt, its exit to <name>.rc.
S() { local n="$1"; shift; (exec -a "sshd-session: t@notty" bash -c 'python3 -I "$NEW" wait "$@" > "$HOME/'"$n"'.txt" 2>&1; echo $? > "$HOME/'"$n"'.rc"' s "$@") & echo $! > "$H/$n.pid"; }
E() { mv "$H/mira-queue/waiting/$1.json" "$H/mira-queue/done/$1.json"; }  # the job ends, as far as a wait can see
one=$(A t1 900-one); two=$(A t1 900-two); three=$(A t1 900-three); other=$(A t2 900-other); last=$(A t3 900-last)
for i in "$one" "$two" "$three" "$other" "$last"; do echo "result of $i" > "$H/mira-queue/results/$i.txt"; done
# Each step waits for the one before it and not for a clock. A wait has looked at the other connections once its process
# sleeps and has used no more time for a second; before that the next one could come first and the wrong one is refused.
# A step that never comes is written down and fails the test.
until_() { local n=0; until eval "$1"; do sleep 0.2; n=$((n + 1)); [ $n -lt 300 ] || { echo "$1" >> "$H/never.txt"; return; }; done; }
settled() { local n=0 was='' now; while [ $n -lt 60 ]; do now=$(ps -axww -o state=,time=,command= | grep "[n]exus-queue.py wait $*$" | grep '^S' | grep -v bash | awk '{print $2}' | head -1)
  [ -n "$now" ] && [ "$now" = "$was" ] && return; was="$now"; sleep 1; n=$((n + 1)); done; echo "wait $* at rest" >> "$H/never.txt"; }
S first "$one" "$two"; settled "$one" "$two"
S second "$three"; S guest "$other"; until_ '[ -s "$H/second.rc" ]'; settled "$other"
NEXUS_SESSIONS=0 S full "$last"; until_ '[ -s "$H/full.rc" ]'
python3 -I "$NEW" wait "$three" > "$H/plain.txt" 2>&1 & plain=$!
E "$two"; until_ '[ -s "$H/first.rc" ]'
# The guest's wait is alive below its connection, and it is this very process that has to end with it.
guest=$(cat "$H/guest.pid"); child=$(ps -axww -o pid=,ppid=,command= | awk -v p="$guest" -v w="nexus-queue.py wait $other" '$2 == p && index($0, w) { print $1 }')
gone() { [ -n "$child" ] && ! kill -0 "$child" 2>/dev/null; }
cp "$H/guest.txt" "$H/guest-before.txt"; kill "$guest"; until_ gone; ps -axww -o command= | grep -c "[n]exus-queue.py wait $other" > "$H/orphans"
E "$three"; wait $plain; echo $? > "$H/plain.rc"
python3 -I "$NEW" wait "$one" '../x' > "$H/odd.txt" 2>&1; echo $? > "$H/odd.rc"
F=0; ok() { if eval "$2"; then echo "ok   $1"; else echo "FAIL $1"; F=$((F + 1)); fi; N=$((N + 1)); }; N=0
for f in first second guest full plain odd; do echo "== $f rc=$(cat "$H/$f.rc" 2>/dev/null)"; cat "$H/$f.txt"; done
ok 'a wait for two jobs returns when the first of them ends, with its result' '[ "$(cat "$H/first.rc")" = 0 ] && grep -qx "result of $two" "$H/first.txt" && ! grep -qx "result of $one" "$H/first.txt"'
ok 'and names the one still to come' 'grep -q "STILL TO COME.* wait $one$" "$H/first.txt"'
ok "a thread's second connection is refused, with one command for all its jobs" '[ "$(cat "$H/second.rc")" = 4 ] && grep -q "wait $one $two $three$" "$H/second.txt"'
ok "another thread's is not" '[ ! -s "$H/guest-before.txt" ]'
ok 'a wait ends when its connection is gone' 'gone && [ "$(cat "$H/orphans")" = 0 ]'
ok 'one beyond our share of sessions is refused, and says how to wait without one' '[ "$(cat "$H/full.rc")" = 4 ] && grep -q "node_exec" "$H/full.txt"'
ok 'a wait without a connection is never refused' '[ "$(cat "$H/plain.rc")" = 0 ] && grep -q "^result of $three" "$H/plain.txt"'
ok 'something that is not an id is refused' '[ "$(cat "$H/odd.rc")" = 1 ] && grep -q "not the id of a job" "$H/odd.txt"'
ok 'and nothing the test waited for failed to come' '[ ! -e "$H/never.txt" ] || ! cat "$H/never.txt"'
[ "$F" -eq 0 ] && echo "WAITS TEST PASS $N/$N" || echo "WAITS TEST FAIL $((N - F))/$N"
export HOME="$REAL_HOME"
[ "$F" -eq 0 ]
