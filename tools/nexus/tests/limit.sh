#!/bin/bash
# limit.sh <nexus-queue.py>: what does not stop when it is asked at its limit is ended for certain a few seconds later, with
# everything it started. On 25 December 2026 a capture that ignored the first stood still for half an hour. In a throwaway home folder.
. "$(dirname "$0")/own-folder.sh"
HERE="$(cd "$(dirname "$1")" && pwd)"; H="$(mktemp -d)" || exit 1
# Deaf ones do not only stay, each starts something new when it is asked to stop.
DEAF='late() { [ -z "$L" ] || return; sleep 300 & L=$!; echo $L >> "$HOME/pids"; }; L=""; trap late TERM; echo $$ >> "$HOME/pids"; while :; do sleep 1; done'
echo "$DEAF" > "$H/deaf.sh"; { echo 'bash "$HOME/deaf.sh" &'; echo "$DEAF"; } > "$H/deaf-with-child.sh"
echo 'trap "echo said goodbye > \"$HOME/polite\"; exit 0" TERM; echo $$ >> "$HOME/pids"; while :; do sleep 1; done' > "$H/polite.sh"
cat > "$H/go.sh" <<'G'
. "$1/nexus-lib.sh"; export END_WAITS_S=3
AT=$SECONDS; limit 2 bash "$HOME/polite.sh"; echo "polite rc=$? took=$((SECONDS - AT))"
AT=$SECONDS; limit 2 bash "$HOME/deaf-with-child.sh"; echo "deaf rc=$? took=$((SECONDS - AT))"
endtree "$2"; echo "stranger was passed by"
AT=$SECONDS; limit 60 true; echo "done rc=$? took=$((SECONDS - AT))"
G
sleep 300 & STRANGER=$!  # as if the number of a server that has died had gone to it
HOME="$H" bash "$H/go.sh" "$HERE" "$STRANGER" > "$H/said" 2>&1 & GO=$!
for _ in $(seq 60); do kill -0 $GO 2>/dev/null || break; sleep 1; done
LATE=no; ! kill -0 $GO 2>/dev/null || { LATE=yes; kill -9 $GO; }
LEFT=0; for p in $(cat "$H/pids"); do ! kill -0 "$p" 2>/dev/null || { LEFT=$((LEFT + 1)); kill -9 "$p"; }; done
N=0; F=0; ok() { N=$((N + 1)); if eval "$2"; then echo "ok   $1"; else echo "FAIL $1"; F=$((F + 1)); fi; }
took() { sed -n "s/^$1 rc=$2 took=//p" "$H/said"; }
ok 'one that stops when asked has the time to say goodbye' '[ -n "$(took polite 124)" ] && [ -f "$H/polite" ] && [ "$(grep -c "ended for certain" "$H/said")" = 1 ]'
ok 'one that does not is ended a few seconds later, and the log says so' '[ "$LATE" = no ] && [ "$(took deaf 124)" -le 12 ] && grep -q "did not stop when asked, ended for certain: [0-9]* [0-9]*" "$H/said"'
ok 'with what it had started, before and after it was asked' '[ "$(wc -l < "$H/pids" | tr -d " ")" = 5 ] && [ "$LEFT" = 0 ]'
ok 'a number that is no running child of the shell is left alone' 'grep -q "stranger was passed by" "$H/said" && kill -0 "$STRANGER"'; kill "$STRANGER"
ok 'and one that ends by itself keeps its own exit' '[ -n "$(took done 0)" ]'
# The same library gives a job the real path of a home folder that is a link, for `~`, for its checkout and for its output.
mkdir -p "$H/elsewhere"; ln -s "$H/elsewhere" "$H/way"
HOME="$H/way" bash -c '. "$1/nexus-lib.sh"; cd ~ && echo "$HOME" ~ "$TREES" "$RUNNER" "$PWD"' - "$HERE" > "$H/real" 2>&1; R="$(cd "$H/elsewhere" && pwd -P)"
ok 'a job sees no link in the path of its home folder' '[ "$(tail -1 "$H/real")" = "$R $R $R/mira-wt.noindex $R/mira-runner $R" ]'
[ "$F" = 0 ] && echo "LIMIT TEST PASS $N/$N" || { cat "$H/said"; echo "LIMIT TEST FAIL $((N - F))/$N"; exit 1; }
