#!/bin/bash
# thin.sh <nexus-queue.py>: a large archive loses its pictures 48 hours after its job ended and keeps what is written in it, and one
# that a thread keeps or a job may unpack loses nothing (nexus-tidy.py, nexus_keep.py, #1066). What goes here is gone for good, so
# each reason to stay whole has a case. In a throwaway home folder; "large" is 200 kB here.
NEW="$1"; HERE="$(cd "$(dirname "$NEW")" && pwd)"; H="$(mktemp -d)" || exit 1; H="$(cd "$H" && pwd -P)"; REAL_HOME="$HOME"
export HOME="$H" COPYFILE_DISABLE=1 NEXUS_NIGHT=off NEXUS_TIDY_BIG=200000 NEXUS_TIDY_THIN_S=3; unset NEXUS_TIDY_S NEXUS_QUEUE_JOB
Q="$H/mira-queue"; R="$Q/results"; mkdir -p "$Q/waiting" "$Q/running" "$Q/done" "$R" "$H/mira-out"
tidy() { python3 -I "$HERE/nexus-tidy.py" "$@" 2>&1 | grep -v -i 'safe-chain\|npm install'; }
keep() { python3 -I "$NEW" keep "$@" > "$H/keep.txt" 2>&1; local rc=$?; grep -v -i 'safe-chain\|npm install' "$H/keep.txt"; return $rc; }
F=0; T=0; ok() { T=$((T + 1)); if eval "$2"; then echo "ok   $1"; else echo "FAIL $1"; F=$((F + 1)); fi; }
sha() { shasum -a 256 "$R/$1.tgz" | cut -c1-64; }
# made <id> <folder> [bytes of the picture]: the archive of a capture, as the queue makes it.
made() { rm -rf "$H/w"; mkdir -p "$H/w/out/shots"; head -c "${3:-300000}" /dev/urandom > "$H/w/out/shots/a.png"; echo '{"ms": 7}' > "$H/w/out/cost.json"; echo "log of $2" > "$H/w/log.txt"; echo x > "$H/w/out/dist.tgz"
  tar -C "$H/w" -czf "$R/$1.tgz" log.txt out; echo "NEXUS CAPTURE DONE abc rc=0 wall=1s checkout=fresh out=$H/mira-out/$2" > "$R/$1.txt"; echo "{\"id\": \"$1\", \"args\": [\"abc\", \"$2\", \"--\", \"node shots.mjs\"]}" > "$Q/done/$1.json"; }
job() { python3 -I -c 'import json, sys; print(json.dumps({"id": sys.argv[1], "args": ["abc", sys.argv[2], "--", sys.argv[3]]}))' "$@" 2>/dev/null | grep '^{' > "$Q/waiting/$1.json"; }
P=1224-1000; plain=${P}00-capture-aaaaaaaa1; small=${P}01-capture-aaaaaaaa2; mine=${P}02-capture-aaaaaaaa3; both=${P}03-capture-aaaaaaaa4~2; named=${P}04-capture-aaaaaaaa5
again=${P}05-capture-aaaaaaaa6; cut=${P}06-capture-aaaaaaaa7; young=${P}07-capture-aaaaaaaa8; late=${P}08-capture-aaaaaaaa9
made $plain plain; made $small small 1000; for i in mine both named again; do made "${!i}" "f-$i"; done; made $cut f-cut; head -c 250000 "$R/$cut.tgz" > "$H/half"; mv "$H/half" "$R/$cut.tgz"
for i in plain small mine both named again cut; do eval "sha_$i=$(sha "${!i}")"; done
sleep 4; made $young f-young; sha_young=$(sha $young)
tidy > "$H/none.txt"; ok 'without a keep list nothing goes' 'grep -q "the keep list cannot be read, so all 6 old" "$H/none.txt" && [ "$(sha $plain)" = "$sha_plain" ]'
# The keep command: all or none, and it says why not.
W="$(printf '%064d' 0)"
keep --by thread-one "$mine=$W" "$both" -- pictures of mine > "$H/k1.txt"; RC=$?; ok 'another sha256 is refused, and then none is kept' '[ "$RC" = 1 ] && grep -q "^$mine.tgz is another file: $sha_mine" "$H/k1.txt" && grep -q "nothing was changed" "$H/k1.txt" && [ ! -e "$Q/keep.jsonl" ]'
keep --by thread-one ${P}09-capture-aaaaaaaa1 -- x > "$H/k2.txt"; ok 'and so is one that is not there' 'grep -q "is not there" "$H/k2.txt" && [ ! -e "$Q/keep.jsonl" ]'
for a in "$mine -- x" "--by thread-one $mine" "--by thread-one -- x" "--by thread-one $mine --"; do keep $a > "$H/k3.txt"; ok "or a call without a thread, a file or a reason: keep $a" 'grep -q "nexus-queue.py keep: results that stay whole" "$H/k3.txt" && [ ! -e "$Q/keep.jsonl" ]'; done
keep --by thread-one "$mine.tgz=$sha_mine" "$both" "$mine.txt" -- 'the only copy, #1063' > "$H/k4.txt"; RC=$?; ok 'one with its sha256 is kept, and the answer is what the queue reads' '[ "$RC" = 0 ] && [ "$(grep -c "by thread-one .* the only copy, #1063$" "$H/k4.txt")" = 3 ] && grep -q "^$mine.tgz  $sha_mine  " "$H/k4.txt"'
keep --by thread-two "$both" -- mine too > /dev/null; keep > "$H/k5.txt"; ok 'two threads can keep one' '[ "$(grep -c "^$both.tgz" "$H/k5.txt")" = 2 ] && grep -q "^3 files are kept" "$H/k5.txt"'
job 9-named x "tar -xzf ~/mira-queue/results/$named.tgz"; job 9-again f-again 'node shots.mjs'
tidy --look > "$H/look.txt"; ok '--look changes nothing' 'grep -q "^would thin 2 archives" "$H/look.txt" && [ "$(sha $plain)" = "$sha_plain" ]'
# A job that may unpack any of them keeps them all, however it says so.
all() { job 9-any y "$1"; tidy > "$H/any.txt"; ok "one job keeps all of them whole: $1" '[ "$(sha $plain)" = "$sha_plain" ] && grep -q "^thinned 0 archives" "$H/any.txt" && grep -q "^9-any may unpack any archive" "$H/any.txt"'; rm "$Q/waiting/9-any.json"; }
all 'for i in a b; do tar -xzf ~/mira-queue/results/$i.tgz; done'; all 'cd ~/mira-queue && tar -xzf results/a.tgz'; all 'R=$HOME/mira-queue/results; ls $R'; all "node -e 'join(home, \"mira-queue\", \"results\", id)'"; all 'ls ~/mira-queue/res*/*.tgz'
echo '{"id": "9"' > "$Q/waiting/9-half.json"; tidy > "$H/any.txt"; ok 'and so does one whose record cannot be read' '[ "$(sha $plain)" = "$sha_plain" ] && grep -q "^9-half may unpack any" "$H/any.txt"'; rm "$Q/waiting/9-half.json"
job 9-other z 'cat ~/mira-queue/pics/list.txt'; tidy > "$H/said.txt"; got() { tar -xzOf "$R/$1.tgz" "$2" 2>/dev/null; }
ok 'the pictures of an old large one go, whatever else stands in the queue folder' '[ "$(sha $plain)" != "$sha_plain" ] && ! tar -tzf "$R/$plain.tgz" | grep -q "a.png\|dist.tgz" && [ "$(stat -f %z "$R/$plain.tgz")" -lt 2000 ]'
ok 'what is written in it stays as it was' '[ "$(got $plain out/cost.json)" = "{\"ms\": 7}" ] && [ "$(got $plain log.txt)" = "log of plain" ]'
ok 'a list in it says what went and how to make it again' 'got $plain out/PICTURES-REMOVED.txt | grep -q "^300000	out/shots/a.png$" && got $plain out/PICTURES-REMOVED.txt | grep -q "node shots.mjs"'
ok 'and the log has its size and its old sha256' 'grep -q "	$plain.tgz	[0-9]*	[0-9]*	2	$sha_plain$" "$Q/pictures-removed.tsv" && [ "$(grep -c . "$Q/pictures-removed.tsv")" = 1 ]'
for i in "small: it is small" "mine: a thread keeps it" "both: two threads keep it" "named: a waiting job names it" "again: a waiting job names its folder" "cut: it cannot be read to its end" "young: it is young"; do n=${i%%:*}; w=sha_$n; ok "stays whole, ${i#*: }" '[ "$(sha "${!n}")" = "${!w}" ]'; done
ok 'and for these very reasons, with nothing left lying about' 'grep -q "kept by a thread.: 2" "$H/said.txt" && grep -q "named by a job.: 2" "$H/said.txt" && grep -q "an error.: 1" "$H/said.txt" && [ -z "$(ls -A "$R" | grep thin)" ]'
keep --by thread-one "$plain" -- too late > "$H/k6.txt"; ok 'one that has lost its pictures is not kept, and that is said' 'grep -q "^$plain.tgz has lost its pictures already" "$H/k6.txt"'
keep --by thread-two --release "$mine" -- done > "$H/k7.txt"; ok 'nobody releases what another thread keeps' 'grep -q "is not kept by thread-two, but by thread-one" "$H/k7.txt"'
keep --by thread-one --release "$mine" "$both" -- done > "$H/k8.txt"; tidy > /dev/null; ok 'one goes after the last thread has released it, and not before' 'grep -q "still kept by others: $both.tgz" "$H/k8.txt" && [ "$(sha $mine)" != "$sha_mine" ] && [ "$(sha "$both")" = "$sha_both" ]'
made $late f-late; sha_late=$(sha $late); sleep 4; cp "$Q/keep.jsonl" "$H/list"; printf '{"file": "12' >> "$Q/keep.jsonl"; tidy > "$H/torn.txt"
ok 'nothing goes while a line of the keep list cannot be read' 'grep -q "^the keep list cannot be read" "$H/torn.txt" && [ "$(sha $late)" = "$sha_late" ]'; cp "$H/list" "$Q/keep.jsonl"
# Somebody keeps it at the very moment it is being thinned: the word given holds.
python3 -I - "$HERE" "$late" > "$H/race.txt" 2>&1 <<'PY'
import importlib.util, sys
here, late = sys.argv[1:]
spec = importlib.util.spec_from_file_location('tidy', f'{here}/nexus-tidy.py'); t = importlib.util.module_from_spec(spec); spec.loader.exec_module(t)
was = t.thinned
def thinned(archive, new):
    n = was(archive, new)
    if archive.stem == late:
        t.nexus_keep.main(['--by', 'thread-one', late, '--', 'at the last moment'])
    return n
t.thinned = thinned
t.tidy_archives(False)
PY
ok 'one that is kept while it is being thinned stays whole' 'grep -q "by thread-one .* at the last moment" "$H/race.txt" && [ "$(sha $late)" = "$sha_late" ]'
export HOME="$REAL_HOME"
if [ "$F" = 0 ]; then rm -rf "$H"; echo "THIN TEST PASS $T/$T"; else echo "scratch $H"; echo "THIN TEST FAIL $((T - F))/$T"; exit 1; fi
