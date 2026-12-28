#!/bin/bash
# keep.sh <nexus-queue.py>: a job's checkout is kept, cleaned and given to a later job (nexus-lib.sh), which finds in it
# what a fresh one holds and nothing else. One that an earlier job left odd is thrown away, with the reason. The release
# operator's jobs and one marked `first` always get a fresh one. In a throwaway home folder with its own small repository.
. "$(dirname "$0")/own-folder.sh"
NEW="$1"; HERE="$(cd "$(dirname "$NEW")" && pwd)"; H="$(mktemp -d)" || exit 1; H="$(cd "$H" && pwd -P)"; REAL_HOME="$HOME"
export HOME="$H" NEXUS_NIGHT=off; unset NEXUS_KEEP NEXUS_FAST NEXUS_BUSY_LIMIT NEXUS_LOAD_LIMIT NEXUS_QUEUE_JOB
mkdir -p "$H/toolchains/ffmpeg/bin" "$H/mira-runner" "$H/mira-queue/waiting"; cp "$HERE"/*.sh "$HERE"/*.py "$H/mira-runner/"
printf '#!/bin/bash\nprintf "a\\nb\\n6 3 92 1 1 1\\n10 5 85 1 1 1\\n"\n' > "$H/toolchains/ffmpeg/bin/iostat"; chmod +x "$H/toolchains/ffmpeg/bin/iostat"
G() { git -C "$H/mira" -c user.name=t -c user.email=t@t "$@"; }
git init -q "$H/mira"; mkdir "$H/mira/src"; echo one > "$H/mira/src/a"; echo same > "$H/mira/src/b"; echo '{}' > "$H/mira/package-lock.json"; printf 'node_modules\nout\n' > "$H/mira/.gitignore"
G add -A; G commit -qm a; A=$(G rev-parse HEAD); echo two > "$H/mira/src/a"; echo new > "$H/mira/src/c"; G add -A; G commit -qm b; B=$(G rev-parse HEAD)
echo '{"other":1}' > "$H/mira/package-lock.json"; G add -A; G commit -qm c; C=$(G rev-parse HEAD)
echo '{"third":1}' > "$H/mira/package-lock.json"; G add -A; G commit -qm d; NEWEST=$(G rev-parse HEAD)
for c in "$A" "$C" "$NEWEST"; do s="$H/mira-nm/$(G show "$c:package-lock.json" | shasum -a 256 | cut -c1-16)/node_modules"; mkdir -p "$s/pkg/lib" "$s/two"; echo code > "$s/pkg/lib/x.js"; echo t > "$s/two/y.js"; mkdir "$s/.vitest-cache" "$s/.bin"; echo old > "$s/.vitest-cache/r"; ln -s ../pkg/lib/x.js "$s/.bin/x"; done
# job <name> <commit> <what it does in its checkout> [stopped]: as a runner script does it. Prints fresh or reused, and the folder.
# Each is a process of its own, as in the queue. await <file>: waits for it, at most half a minute.
await() { local i; for i in $(seq 300); do [ -e "$1" ] && return; sleep 0.1; done; echo "FAIL waited for $1"; }; export -f await
cat > "$H/job.sh" <<'S'
. "$HOME/mira-runner/nexus-lib.sh"; trap 'drop_tree >> "$HOME/$1.said"' EXIT; trap 'exit 143' TERM
make_tree "$2" > "$HOME/$1.said"; eval "$3" > "$HOME/$1.out" 2>&1; echo "$NEXUS_CHECKOUT $WT" > "$HOME/$1.got"; [ -n "${4:-}" ] || ENDED=1
S
job() { bash "$H/job.sh" "$@"; }
got() { cut -d' ' -f1 "$H/$1.got"; }; dir() { cut -d' ' -f2 "$H/$1.got"; }
same() { [ "$(dir "$1")" = "$(dir "$2")" ]; }
export NEXUS_KEEP=1; LOOK='cat src/a; ls src; cat node_modules/.bin/x; ls -A node_modules; git status --porcelain --ignored; git rev-parse HEAD'
job one "$A" 'echo mine > src/a; echo left > src/left; mkdir -p out node_modules/.vite node_modules/.vitest-cache; echo o > out/o; echo v > node_modules/.vite/v; echo mine > node_modules/.vitest-cache/r'
job two "$B" "$LOOK"
( unset NEXUS_KEEP; job plain "$B" "$LOOK" )
job back "$A" "$LOOK"
job other "$C" "$LOOK"
# Each of these leaves something behind; the job after it must not get that checkout.
odd() { job "$1" "$A" "$2" "${3:-}"; [ -z "${4:-}" ] || eval "$4"; job "after-$1" "$A" "$LOOK"; }
odd package 'echo changed > node_modules/pkg/lib/x.js'
odd nested 'rm node_modules/pkg/lib/x.js'
odd gone 'rm -r node_modules/two'
odd hidden 'git update-index --skip-worktree src/b; echo secret > src/b'
odd merge 'git bisect start'
odd stopped 'true' stopped
odd late 'true' '' 'echo later > "$(dir late)/src/a"'
odd busy '(cd src && exec sleep 60) & echo $! > "$HOME/busy.pid"'
kill "$(cat "$H/busy.pid")" 2>/dev/null
odd runner 'true' '' 'echo x > "$H/mira-runner/INSTALLED"'
odd store 'true' '' 'touch "$H"/mira-nm/*/node_modules'
LSOF="$H/toolchains/ffmpeg/bin/lsof"; stub() { printf '#!/bin/bash\n%s\n' "$1" > "$LSOF"; chmod +x "$LSOF"; }
odd silent 'true' '' 'stub "exit 1"'; rm "$LSOF"
# An lsof that names every shell above it, the one that asks among them, then hangs under an alarm of its own, and leaves a
# program behind with its output open.
cat > "$H/hung" <<'S'
#!/bin/bash
p=$PPID; while [ "$p" -gt 1 ]; do printf 'p%s\nn/\n' "$p"; p=$(ps -o ppid= -p "$p" | tr -d ' '); done
sleep 25 & exec perl -e 'alarm 100; sleep 25'
S
export NEXUS_LSOF_S=1; HUNG=$SECONDS; odd hung 'true' '' 'cp "$H/hung" "$LSOF"; chmod +x "$LSOF"'; HUNG=$((SECONDS - HUNG)); unset NEXUS_LSOF_S; rm "$LSOF"
# One that is stopped while it looks at a kept checkout removes it, and leaves nothing half taken.
job before "$A" 'true'; stub 'touch "$HOME/looking"; sleep 2; exec /usr/sbin/lsof "$@"'
bash "$H/job.sh" killed "$A" true & await "$H/looking"; kill $!; wait; rm "$LSOF"
# A job that went to a branch of its own gives it free again, and its checkout is as good as any.
job branch "$A" 'git checkout -q -b mine; echo m > src/m; git add -A; git -c user.name=t -c user.email=t@t commit -qm m'; HELD=$(G worktree list | grep -c mine); job after-branch "$A" "$LOOK"
# The real capture script: stopped at its limit, killed by a signal, and ended with a fault of its own.
C() { NEXUS_INNER=1 bash "$H/mira-runner/nexus-capture.sh" "$A" "$1" --server none --limit "$2" -- "pwd > \"\$NEXUS_OUT/where\"; $3" > "$H/$1.said" 2>&1; }
C limit 2 'sleep 40'; C signal 60 'kill -9 $$'; C fault 60 'exit 3'
where() { [ -e "$(cat "$H/mira-out/$1/where")" ] && echo kept || echo gone; }; WHERE="$(where limit) $(where signal) $(where fault)"
# Two at the same time get two, and no more than seven are kept.
job first "$A" 'touch "$HOME/in1"; await "$HOME/in2"' & await "$H/in1"
job second "$A" 'touch "$HOME/in2"'; wait
for i in 1 2 3 4 5 6 7 8 9 10; do ( job "many$i" "$A" "touch \$HOME/m$i; await \$HOME/go$i"; touch "$H/end$i" ) & done
for i in 1 2 3 4 5 6 7 8 9 10; do await "$H/m$i"; done
for i in 1 2 3 4 5 6 7 8 9 10; do touch "$H/go$i"; await "$H/end$i"; done; wait
KEPT=$(ls "$H/mira-wt.noindex/kept" | grep -c 'ready$'); TREES=$(ls -d "$H"/mira-wt.noindex/tree-* | wc -l); KNOWN=$(G worktree list | grep -c 'tree-')
# Seven are kept for other packages: the oldest makes room, so the next job on the new ones finds one.
job third "$NEWEST" 'true'; job after-third "$NEWEST" "$LOOK"; SEVEN=$(ls "$H/mira-wt.noindex/kept" | grep -c 'ready$')
# The queue says who may.
unset NEXUS_KEEP; N=$(date +%s); echo op > "$H/mira-queue/operator"
printf '#!/bin/bash\necho "keep=${NEXUS_KEEP:-no}"; echo "NEXUS CAPTURE DONE x rc=0 wall=1s"\n' > "$H/mira-runner/nexus-run.sh"; cp "$H/mira-runner/nexus-run.sh" "$H/mira-runner/nexus-suite.sh"
J() { echo "{\"id\":\"$1\",\"kind\":\"v2\",\"type\":\"run\",\"branch\":\"b\",\"issues\":[],\"name\":\"$1\",\"args\":[\"x\",\"$1\",\"--\",\"y\"],\"added\":$N$2}" > "$H/mira-queue/waiting/$1.json"; }
J anybody ''; J operator ',"by":"op"'; J marked ',"first":true'
add() { python3 -I "$NEW" add --by "$1" suite "$2" 2>/dev/null | tail -1; }; OWN=$(add builder "$A"); THEIRS=$(add builder "$B"); HANDED=$(add op "$B")
# The operator asks for the builder's other suite at the very moment it starts: the mark comes too late.
awk '{ print } /^def change\(/ { print "    return False" }' "$NEW" > "$H/mira-runner/late.py"
LATE=$(python3 -I "$H/mira-runner/late.py" add --by op suite "$A" 2>/dev/null | tail -1)
( for i in $(seq 80); do [ "$(ls "$H/mira-queue/done" 2>/dev/null | wc -l)" -ge 6 ] && break; sleep 0.5; done; python3 -I "$NEW" drain ) > /dev/null 2>&1 &
NEXUS_KEEP=1 NEXUS_LOAD_FOR_TEST=5 NEXUS_BUSY_LIMIT=1000 python3 -I "$NEW" work --hours 0.03 --memory 40 > "$H/work.log" 2>&1; wait
HALF=$(ls -A "$H/mira-wt.noindex/kept" | grep -c '^[.]'); keeps() { head -1 "$H/mira-queue/results/$1.log"; }
F=0; T=0; ok() { if eval "$2"; then echo "ok   $1"; else echo "FAIL $1"; F=$((F + 1)); fi; T=$((T + 1)); }
CLEAN_A=$(printf 'one\na\nb\ncode\n.bin\npkg\ntwo\n!! node_modules/\n%s' "$A"); CLEAN_B=$(printf 'two\na\nb\nc\ncode\n.bin\npkg\ntwo\n!! node_modules/\n%s' "$B")
ok 'the second job gets the checkout of the first, at its own commit, with nothing left in it' '[ "$(got one) $(got two)" = "fresh reused" ] && same one two && [ "$(cat "$H/two.out")" = "$CLEAN_B" ]'
ok 'it says so, and how many files that changed' 'grep -q "checkout reused, 2 files changed" "$H/two.said"'
ok 'a job without the word of the queue gets a fresh one, and leaves none' '[ "$(got plain)" = fresh ] && ! same plain two && [ ! -e "$(dir plain)" ] && [ "$(cat "$H/plain.out")" = "$CLEAN_B" ]'
ok 'the kept one goes back to an older commit' '[ "$(got back)" = reused ] && same back one && [ "$(cat "$H/back.out")" = "$CLEAN_A" ]'
ok 'other packages, another checkout' '[ "$(got other)" = fresh ] && ! same other back'
while read -r name why; do
  ok "thrown away after a job that left this: $name ($why)" "[ \"\$(got after-$name)\" = fresh ] && [ ! -e \"\$(dir $name)\" ] && [ \"\$(cat \"$H/after-$name.out\")\" = \"\$CLEAN_A\" ] && grep -q \"$why\" \"$H/after-$name.said\""
done <<'L'
package its packages have changed: node_modules/pkg/lib/x.js
nested its packages have changed: node_modules/pkg/lib
gone a package is gone
hidden a file is hidden from git: S src/b
merge git has something open: BISECT
late git finds  M src/a
runner it is older than .*/INSTALLED
store it is older than .*/node_modules
silent lsof did not answer
hung lsof did not answer
busy still works in it
L
ok 'and the job does not wait for an lsof that hangs' '[ "$HUNG" -lt 15 ]'
ok 'a job that was stopped leaves none' '[ ! -e "$(dir stopped)" ] && [ "$(got after-stopped)" = fresh ]'
ok 'one that is stopped while it looks at a kept checkout removes it' '[ -s "$H/before.got" ] && [ ! -e "$H/killed.got" ] && [ ! -e "$(dir before)" ] && [ "$HALF" -eq 0 ]'
ok 'a branch that a job went to is free again, and the next job sees nothing of it' '[ "$HELD" -eq 0 ] && [ "$(got after-branch)" = reused ] && [ "$(cat "$H/after-branch.out")" = "$CLEAN_A" ]'
ok 'the capture script keeps none that was stopped at its limit or by a signal, and one that ended with a fault' '[ "$WHERE" = "gone gone kept" ] && grep -q "rc=124 .*checkout=" "$H/limit.said" && grep -q "rc=137 " "$H/signal.said" && grep -q "rc=3 " "$H/fault.said"'
ok 'at its limit it is really stopped, and does not run on to its own end' '[ "$(sed -n "s/.*rc=124 wall=\([0-9]*\)s.*/\1/p" "$H/limit.said" | tail -1)" -lt 30 ]'
ok 'two jobs at the same time get two checkouts' '! same first second'
ok 'at most seven are kept, and what is not kept is gone' '[ "$KEPT" -eq 7 ] && [ "$KEPT" -eq "$TREES" ] && [ "$KEPT" -eq "$KNOWN" ]'
ok 'when all seven are for other packages, one makes room' '[ "$KEPT $SEVEN" = "7 7" ] && [ "$(got third) $(got after-third)" = "fresh reused" ]'
ok 'the queue lets anybody reuse one, but not the operator nor a job marked first' '[ "$(keeps anybody) $(keeps operator) $(keeps marked)" = "keep=1 keep=no keep=no" ]'
ok 'nor for a suite that somebody else had added when the operator asked for the same one' '[ -n "$OWN" ] && [ "$HANDED" = "$THEIRS" ] && [ "$(keeps "$OWN") $(keeps "$HANDED")" = "keep=1 keep=no" ]'
ok 'and when that one starts at the same moment, the operator gets a suite of its own' '[ -n "$LATE" ] && [ "$LATE" != "$OWN" ] && [ "$(keeps "$LATE")" = keep=no ]'
[ "$F" -eq 0 ] && echo "KEEP TEST PASS $T/$T" || { echo "kept $KEPT, folders $TREES, known to git $KNOWN"; echo "KEEP TEST FAIL $((T - F))/$T"; }
export HOME="$REAL_HOME"; [ "$F" -eq 0 ] && rm -rf "$H"
exit "$F"
