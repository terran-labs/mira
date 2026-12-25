#!/bin/bash
# thin.sh <nexus-queue.py>: a large archive loses its pictures and clips 48 hours after its job ended and nothing else, and one that a
# thread keeps or a job may unpack loses nothing (nexus-tidy.py, nexus_keep.py, #1066). What goes here is gone for good, so each
# reason to stay whole has a case. In a throwaway home folder; "large" is 200 kB here and "old" is three seconds.
NEW="$1"; HERE="$(cd "$(dirname "$NEW")" && pwd)"; H="$(mktemp -d)" || exit 1; H="$(cd "$H" && pwd -P)"; REAL_HOME="$HOME"
export HOME="$H" COPYFILE_DISABLE=1 NEXUS_NIGHT=off NEXUS_TIDY_BIG=200000 NEXUS_TIDY_THIN_S=3; unset NEXUS_TIDY_S NEXUS_QUEUE_JOB
Q="$H/mira-queue"; R="$Q/results"; OUT="$(mktemp -d)"; mkdir -p "$Q/waiting" "$Q/running" "$Q/done" "$R" "$H/mira-out" "$H/lists"
tidy() { python3 -I "$HERE/nexus-tidy.py" "$@" 2>&1 | grep -v -i 'safe-chain\|npm install'; }
keep() { python3 -I "$NEW" keep "$@" > "$H/keep.txt" 2>&1; local rc=$?; grep -v -i 'safe-chain\|npm install' "$H/keep.txt"; return $rc; }
F=0; T=0; ok() { T=$((T + 1)); if eval "$2"; then echo "ok   $1"; else echo "FAIL $1"; F=$((F + 1)); fi; }
sha() { shasum -a 256 "$R/$1.tgz" | cut -c1-64; }
same() { local w="sha_$1"; [ "$(sha "${!1}")" = "${!w}" ]; }
noted() { eval "sha_$1=$(sha "${!1}")"; }
# made <id> <folder> [bytes of the picture]: the archive of a capture, as the queue makes it, with a file of every kind that must stay.
made() { rm -rf "$H/w"; mkdir -p "$H/w/out/shots"; head -c "${3:-300000}" /dev/urandom > "$H/w/out/shots/a.png"; echo clip > "$H/w/out/b.MP4"; echo "log of $2" > "$H/w/log.txt"
  for f in cost.json fix.patch probe.mjs look.wgsl run.cpuprofile raw.f32 voice.wav dist.tgz notes; do echo "$f of $2" > "$H/w/out/$f"; done; ln -s cost.json "$H/w/out/latest"
  tar -C "$H/w" -czf "$R/$1.tgz" log.txt out; echo "NEXUS CAPTURE DONE abc rc=0 wall=1s checkout=fresh out=$H/mira-out/$2" > "$R/$1.txt"; echo "{\"id\": \"$1\", \"args\": [\"abc\", \"$2\", \"--\", \"node shots.mjs\"]}" > "$Q/done/$1.json"; }
job() { python3 -I -c 'import json, sys; print(json.dumps({"id": sys.argv[1], "args": ["abc", sys.argv[2], "--", sys.argv[3]]}))' "$@" 2>/dev/null | grep '^{' > "$Q/waiting/$1.json"; }
got() { tar -xzOf "$R/$1.tgz" "$2" 2>/dev/null; }
P=1224-1000; plain=${P}00-capture-aaaaaaaa1; small=${P}01-capture-aaaaaaaa2; mine=${P}02-capture-aaaaaaaa3; both=${P}03-capture-aaaaaaaa4~2; named=${P}04-capture-aaaaaaaa5; again=${P}05-capture-aaaaaaaa6
cut=${P}06-capture-aaaaaaaa7; young=${P}07-capture-aaaaaaaa8; late=${P}08-capture-aaaaaaaa9; bare=${P}09-run-aaaaaaaa1; hard=${P}10-capture-aaaaaaaa1; byhand=pictures-of-mine; nojob=${P}11-capture-aaaaaaaa1
made $plain plain; made $small small 1000; for i in mine both named again nojob hard; do made "${!i}" "f-$i"; done; rm "$Q/done/$nojob.json"; cp "$R/$nojob.tgz" "$R/$byhand.tgz"
made $cut f-cut; head -c 250000 "$R/$cut.tgz" > "$H/half"; mv "$H/half" "$R/$cut.tgz"
made $bare f-bare; rm "$H"/w/out/b.MP4 "$H"/w/out/shots/a.png; head -c 300000 /dev/urandom > "$H/w/out/dist.tgz"; tar -C "$H/w" -czf "$R/$bare.tgz" log.txt out
made $hard f-hard; ln "$H/w/out/shots/a.png" "$H/w/out/same.dat"; tar -C "$H/w" -czf "$R/$hard.tgz" log.txt out
for i in plain small mine both named again cut bare hard byhand nojob; do noted $i; done; tar -tzf "$R/$plain.tgz" | grep -v 'a.png\|b.MP4' | sort > "$H/should.txt"
sleep 4
tidy > "$H/none.txt"; ok 'without a keep list nothing goes' 'grep -q "the keep list cannot be read, so all 8 old" "$H/none.txt" && same plain'
: > "$Q/keep.jsonl"; tidy > "$H/none.txt"; ok 'nor with an empty one' 'grep -q "the keep list cannot be read.*it is empty" "$H/none.txt" && same plain'
keep --by thread-one "$mine" -- x > "$H/k0.txt"; ok 'and the command does not begin such a list anew' '[ ! -s "$Q/keep.jsonl" ] && grep -q "Nothing was changed" "$H/k0.txt"'; rm "$Q/keep.jsonl"
# The keep command: all or none, and it says why not.
W="$(printf '%064d' 0)"
keep --by thread-one "$mine=$W" "$both" -- pictures of mine > "$H/k1.txt"; RC=$?; ok 'another sha256 is refused, and then none is kept' '[ "$RC" = 1 ] && grep -q "^$mine.tgz is another file: $sha_mine" "$H/k1.txt" && grep -q "nothing was changed" "$H/k1.txt" && [ ! -e "$Q/keep.jsonl" ]'
keep --by thread-one ${P}99-capture-aaaaaaaa1 -- x > "$H/k2.txt"; ok 'and so is one that is not there' 'grep -q "is not there" "$H/k2.txt" && [ ! -e "$Q/keep.jsonl" ]'
for a in "$mine -- x" "--by thread-one $mine" "--by thread-one -- x" "--by thread-one $mine --"; do keep $a > "$H/k3.txt"; ok "or a call without a thread, a file or a reason: keep $a" 'grep -q "nexus-queue.py keep: results that stay whole" "$H/k3.txt" && [ ! -e "$Q/keep.jsonl" ]'; done
keep --by thread-one "$mine.tgz=$sha_mine" "$both" "$mine.txt" -- 'the only copy, #1063' > "$H/k4.txt"; RC=$?; ok 'one with its sha256 is kept, and the answer is what the queue reads' '[ "$RC" = 0 ] && [ "$(grep -c "by thread-one .* the only copy, #1063$" "$H/k4.txt")" = 3 ] && grep -q "^$mine.tgz  $sha_mine  " "$H/k4.txt"'
keep --by thread-two "$both" -- mine too > /dev/null; keep > "$H/k5.txt"; ok 'two threads can keep one' '[ "$(grep -c "^$both.tgz" "$H/k5.txt")" = 2 ] && grep -q "^3 files are kept" "$H/k5.txt"'
job 9-named x "tar -xzf ~/mira-queue/results/$named.tgz"; job 9-again f-again 'node shots.mjs'
tidy --look > "$H/look.txt"; ok '--look changes nothing' 'grep -q "^would take the pictures out of 1 archives" "$H/look.txt" && same plain'
# A job that may unpack any of them keeps them all, however it says so.
all() { job 9-any y "$1"; tidy > "$H/any.txt"; ok "one job keeps all of them whole: $1" 'same plain && grep -q "^took the pictures out of 0 archives" "$H/any.txt" && grep -q "^9-any may unpack any archive" "$H/any.txt"'; rm "$Q/waiting/9-any.json"; }
all 'for i in a b; do tar -xzf ~/mira-queue/results/$i.tgz; done'; all 'cd ~/mira-queue && tar -xzf results/a.tgz'; all 'R=$HOME/mira-queue/results; ls $R'; all "node -e 'join(home, \"mira-queue\", \"results\", id)'"; all 'ls ~/mira-queue/res*/*.tgz'
all 'tail -1 ~/mira-queue/ended.jsonl'; all 'ls ~/mira-queue/done'; all 'cat ~/mira-queue/keep.jsonl'; all 'python3 ~/mira-runner/nexus-queue.py ended'
echo 'tar -xzf ~/mira-queue/results/$1.tgz' > "$H/go.sh"; cp "$H/go.sh" "$H/compare"; mkdir "$H/x"; cp "$H/go.sh" "$H/x/step.sh"; cp "$H/go.sh" "$OUT/there.sh"
all 'cd ~ && bash go.sh a'; all 'D=~/x; cd $D && bash step.sh a'; all 'bash ~/compare a'; all 'cd ~/x && . ../compare'; all "bash $OUT/there.sh a"; all '~/compare a'; all "sh $OUT/not-yet a"
# The script or list has no ending and no x bit, and the command says its name in a roundabout way, or not at all.
cp "$H/go.sh" "$H/x/pick"; mkdir "$H/x/y" "$H/shots-1"; cp "$H/go.sh" "$H/x/y/deep"; cp "$H/go.sh" "$H/shots-1/go"; seq 9 > "$H/ids.log"; echo '~/mira-queue/results/$n.tgz' > "$H/names"
all '/bin/bash ~/compare a'; all 'bash -o pipefail ~/compare'; all 'node --import tsx ~/compare'; all 'cat ~/compare | bash'; all 'bash < ~/compare'; all 'perl ~/compare'; all 'tar -T ~/names'; all 'cd ~/x && ./pick'; all 'cd ~/x; for f in ./pi*; do $f; done'
all 'cd ~/shots-$n && bash go'; all 'cd && bash compare'; all 'cd ~/x && cd y && bash deep'; all 'S=$(ls ~/x/pi*); bash $S'; all 'cd ~/x && bash not-there-yet'
mkdir "$H/z"; echo 'import "./steps.mjs"' > "$H/z/run.mjs"; echo 'join(home, "mira-queue/results", id)' > "$H/z/steps.mjs"; all 'node ~/z/run.mjs'
echo '{"id": "9"' > "$Q/waiting/9-half.json"; tidy > "$H/any.txt"; ok 'and so does one whose record cannot be read' 'same plain && grep -q "^9-half may unpack any" "$H/any.txt"'; rm "$Q/waiting/9-half.json"
# What has nothing to do with them does not hold them: a script that somebody put into the queue folder, a program, a script of the commit.
echo 'console.log(1)' > "$Q/look.mjs"; mkdir "$H/tools"; head -c 9000 /bin/ls > "$H/tools/prog"; chmod +x "$H/tools/prog"
made $young f-young; noted young; job 9-other z 'cp ~/mira-queue/look.mjs . && node look.mjs; ~/tools/prog -x; bash tools/shots.sh; python3 -c "print(1)" > /dev/null; cp ~/ids.log . ; node tools/a.mjs --result $HOME/mira-queue/suites/sweeps-abc.json'; tidy > "$H/said.txt"
ok 'the pictures and clips of an old large one go' '! same plain && ! tar -tzf "$R/$plain.tgz" | grep -q "a.png\|b.MP4" && [ "$(stat -f %z "$R/$plain.tgz")" -lt 3000 ]'
ok 'and nothing else, whatever its name ends in' 'tar -tzf "$R/$plain.tgz" | tail -n +2 | sort | cmp -s - "$H/should.txt" && for f in cost.json fix.patch probe.mjs look.wgsl run.cpuprofile raw.f32 voice.wav dist.tgz notes; do [ "$(got $plain out/$f)" = "$f of plain" ] || exit 1; done && [ "$(got $plain log.txt)" = "log of plain" ] && tar -tvzf "$R/$plain.tgz" | grep -q "latest -> cost.json"'
ok 'its first file says what went and how to make it again' '[ "$(tar -tzf "$R/$plain.tgz" | head -1)" = PICTURES-REMOVED.txt ] && got $plain PICTURES-REMOVED.txt | grep -q "^300000	out/shots/a.png$" && got $plain PICTURES-REMOVED.txt | grep -q "node shots.mjs"'
ok 'and the log has its size and its old sha256' 'grep -q "	$plain.tgz	[0-9]*	[0-9]*	2	$sha_plain$" "$Q/pictures-removed.tsv" && [ "$(grep -c . "$Q/pictures-removed.tsv")" = 1 ]'
for i in "small: it is small" "mine: a thread keeps it" "both: two threads keep it" "named: a waiting job names it" "again: a waiting job names its folder" "cut: it cannot be read to its end" "young: it is young" "bare: there is no picture in it" \
  "hard: a file in it is a link to a picture" "byhand: somebody put it there by hand" "nojob: no job is known that made it"; do ok "stays whole, ${i#*: }" "same ${i%%:*}"; done
ok 'and for these very reasons, with nothing left lying about' 'grep -q "kept by a thread.: 2" "$H/said.txt" && grep -q "named by a job.: 2" "$H/said.txt" && grep -q "an error.: 2" "$H/said.txt" && grep -q "no picture in it.: 1" "$H/said.txt" && [ -z "$(ls -A "$R" | grep thin)" ]'
sleep 4; NEXUS_TIDY_BIG=100 tidy > "$H/twice.txt"; ok 'one that has lost its pictures is not taken apart again' 'grep -q "no picture in it.: 2" "$H/twice.txt" && [ "$(grep -c "$plain" "$Q/pictures-removed.tsv")" = 1 ]'
keep --by thread-one "$plain" -- too late > "$H/k6.txt"; ok 'nor is it kept, and that is said' 'grep -q "^$plain.tgz has lost its pictures already" "$H/k6.txt"'
keep --by thread-two --release "$mine" -- done > "$H/k7.txt"; ok 'nobody releases what another thread keeps' 'grep -q "is not kept by thread-two, but by thread-one" "$H/k7.txt"'
keep --by thread-one --release "$mine" "$both" -- done > "$H/k8.txt"; tidy > /dev/null; ok 'one goes after the last thread has released it, and not before' 'grep -q "still kept by others: $both.tgz" "$H/k8.txt" && ! same mine && same both'
made $late f-late; noted late; sleep 4; cp "$Q/keep.jsonl" "$H/list"; printf '{"file": "12' >> "$Q/keep.jsonl"; tidy > "$H/torn.txt"
ok 'nothing goes while a line of the keep list cannot be read' 'grep -q "^the keep list cannot be read" "$H/torn.txt" && same late'; cp "$H/list" "$Q/keep.jsonl"
# What happens after an archive was looked at and before the new one is put in its place: the last word holds.
between() { python3 -I - "$HERE" "$late" "$1" 2>&1 <<'PY'
import importlib.util, json, os, pathlib, sys
here, late, what = sys.argv[1:]
spec = importlib.util.spec_from_file_location('tidy', f'{here}/nexus-tidy.py'); t = importlib.util.module_from_spec(spec); spec.loader.exec_module(t)
was, f = t.thinned, t.RESULTS / f'{late}.tgz'
def thinned(archive, new, gone):
    was(archive, new, gone)
    if archive == f:
        if what == 'kept':
            t.nexus_keep.main(['--by', 'thread-one', late, '--', 'at the last moment'])
        elif what == 'listed':  # the job waited before, and its list says something new
            (t.HOME / 'lists/ids.txt').write_text(late)
        elif what == 'changed':
            os.utime(f)
t.thinned = thinned
t.tidy_archives(False, {}, {})
PY
}
between kept > "$H/b1.txt"; ok 'one that is kept meanwhile stays whole' 'grep -q "by thread-one .* at the last moment" "$H/b1.txt" && grep -q "took the pictures out of 0 .*kept by a thread.: 2" "$H/b1.txt" && same late'
keep --by thread-one --release "$late" -- x > /dev/null; echo none > "$H/lists/ids.txt"; job 9-list q 'for i in $(cat ~/lists/ids.txt); do node a.mjs $i; done'
between listed > "$H/b2.txt"; ok 'and one that a list names only now' 'grep -q "took the pictures out of 0 .*named by a job.: 3" "$H/b2.txt" && same late'; rm "$Q/waiting/9-list.json"
between changed > "$H/b3.txt"; ok 'and one that is another file now' 'grep -q "changed meanwhile.: 1" "$H/b3.txt" && same late'
made $young f-one; sleep 4; noted young; noted late; NEXUS_TIDY_THIN_MOST=1 tidy > "$H/most.txt"
ok 'one run takes only so many, the oldest first, and the rest wait for the next' 'grep -q "^took the pictures out of 1 .*their turn comes with the next run" "$H/most.txt" && ! same young && same late'
mv "$Q/keep.jsonl" "$H/list"; keep --by thread-one "$small" -- x > "$H/k9.txt"; ok 'a list that is lost is not begun anew' 'grep -q "is gone, though archives have lost" "$H/k9.txt" && [ ! -e "$Q/keep.jsonl" ]'
export HOME="$REAL_HOME"; rm -rf "$OUT"
if [ "$F" = 0 ]; then rm -rf "$H"; echo "THIN TEST PASS $T/$T"; else echo "scratch $H"; echo "THIN TEST FAIL $((T - F))/$T"; exit 1; fi
