#!/bin/bash
# thin.sh <nexus-queue.py>: a large archive loses its pictures and clips 12 hours after its job ended, and nothing else. One that a thread keeps or a job
# needs loses nothing (nexus-tidy.py, nexus_keep.py, `add --needs`, #1066). What goes here is gone for good, so each reason to stay whole has a case.
# In a throwaway home folder. "Large" is 200 kB here and "old" is three seconds.
. "$(dirname "$0")/own-folder.sh"
NEW="$1"; HERE="$(cd "$(dirname "$NEW")" && pwd)"; H="$(mktemp -d)" || exit 1; REAL_HOME="$HOME"
export HOME="$H" COPYFILE_DISABLE=1 NEXUS_NIGHT=off NEXUS_TIDY_BIG=200000 NEXUS_TIDY_THIN_S=3; unset NEXUS_TIDY_S NEXUS_QUEUE_JOB
Q="$H/mira-queue"; R="$Q/results"; W="$Q/waiting"; mkdir -p "$W" "$Q/running" "$Q/done" "$R" "$H/mira-out" "$H/lists"
quiet() { grep -v -i 'safe-chain\|npm install'; }
tidy() { [ -n "${CLOSED:-}" ] || opened 90000:0; python3 -I "$HERE/nexus-tidy.py" --all "$@" 2>&1 | quiet; }
queue() { python3 -I "$NEW" "$@" > "$H/said" 2>&1; local rc=$?; quiet < "$H/said"; return $rc; }
F=0; T=0; ok() { T=$((T + 1)); if eval "$2"; then echo "ok   $1"; else echo "FAIL $1"; F=$((F + 1)); fi; }
at() { echo "${R:?}/${1:?}.tgz"; }
sha() { shasum -a 256 "$(at "$1")" 2>/dev/null | cut -c1-64; }
same() { local w="sha_$1"; [ -n "${!w}" ] && [ "$(sha "${!1}")" = "${!w}" ]; }
noted() { eval "sha_$1=$(sha "${!1}")"; }
rest() { echo "${R:?}/${1:?}.no-pictures.tar.gz"; }
thin() { [ ! -e "$(at "$1")" ] && [ -f "$(rest "$1")" ]; }
no_jobs() { find "${W:?}" -name '*.json' -delete; }
git init -q "$H/mira"; G() { git -C "$H/mira" -c user.name=t -c user.email=t@t "$@"; }
mkdir "$H/mira/tools"; echo 'untar("~/mira-queue/results/" + process.argv[2])' > "$H/mira/tools/compare.mjs"; echo 'shoot()' > "$H/mira/tools/shots.mjs"
G add -A; G commit -q -m one; G update-ref refs/heads/feat/9-x HEAD; C=$(G rev-parse HEAD)
# opened <from>:<to>...: when a worker ran, in seconds before now.
opened() { python3 -I -c 'import json, sys, time; n = time.time(); print(json.dumps([[n - float(a), n - float(b)] for a, b in (x.split(":") for x in sys.argv[1:])]))' "$@" 2>/dev/null | grep '^\[' > "$Q/open.json"; }
# made <id> <folder> [bytes of the picture] [commit]: the archive of a capture, as the queue makes it, with a file of every kind that must stay.
made() {
  rm -rf "${H:?}/w"; mkdir -p "$H/w/out/shots"; head -c "${3:-300000}" /dev/urandom > "$H/w/out/shots/a.png"; echo clip > "$H/w/out/b.MP4"; echo "log of $2" > "$H/w/log.txt"
  for f in cost.json fix.patch probe.mjs look.wgsl run.cpuprofile raw.f32 voice.wav dist.tgz notes; do echo "$f of $2" > "$H/w/out/$f"; done; ln -s cost.json "$H/w/out/latest"
  tar -C "$H/w" -czf "$(at "$1")" log.txt out; echo "NEXUS CAPTURE DONE abc rc=0 wall=1s checkout=fresh out=$H/mira-out/$2" > "$R/$1.txt"
  echo "{\"id\": \"$1\", \"type\": \"capture\", \"added\": 1, \"args\": [\"${4:-$C}\", \"$2\", \"--\", \"node shots.mjs\"]}" > "$Q/done/$1.json"
}
# job <id> <command>: one that was added before the queue asked for the needs. With a third word it has them.
job() { python3 -I -c 'import json, sys; print(json.dumps({"id": sys.argv[1], "added": 1, "args": ["abc", "x", "--", sys.argv[2]], **({"needs": sys.argv[3].split()} if sys.argv[3:] else {})}))' "$@" 2>/dev/null | grep '^{' > "$W/$1.json"; }
got() { tar -xzOf "$(rest "$1")" "$2" 2>/dev/null; }
P=1224-1000; plain=${P}00-capture-aaaaaaaa1; small=${P}01-capture-aaaaaaaa2; mine=${P}02-capture-aaaaaaaa3; both=${P}03-capture-aaaaaaaa4~2; named=${P}04-capture-aaaaaaaa5; needs=${P}05-capture-aaaaaaaa6; next=${P}50-capture-aaaaaaaa1
cut=${P}06-capture-aaaaaaaa7; young=${P}07-capture-aaaaaaaa8; late=${P}08-capture-aaaaaaaa9; bare=${P}09-run-aaaaaaaa1; hard=${P}10-capture-aaaaaaaa1; byhand=pictures-of-mine; nojob=${P}11-capture-aaaaaaaa1; lost=${P}12-capture-aaaaaaaa1; locked=${P}13-capture-aaaaaaaa1; stray=${P}14-capture-aaaaaaaa1
made $plain plain; made $small small 1000; for i in mine both named needs nojob hard; do made "${!i}" "f-$i"; done; rm "$Q/done/$nojob.json"; cp "$(at $nojob)" "$(at $byhand)"; made $lost f-lost 300000 "$(printf '%040d' 7)"
made $stray f-stray 300000 "$(G commit-tree 'HEAD^{tree}' -m 'on no branch' < /dev/null)"; made $locked f-locked; chflags uchg "$(at $locked)"
made $cut f-cut; head -c 250000 "$(at $cut)" > "$H/half"; mv "$H/half" "$(at $cut)"
made $bare f-bare; rm "$H/w/out/b.MP4" "$H/w/out/shots/a.png"; head -c 300000 /dev/urandom > "$H/w/out/dist.tgz"; tar -C "$H/w" -czf "$(at $bare)" log.txt out
made $hard f-hard; ln "$H/w/out/shots/a.png" "$H/w/out/same.dat"; tar -C "$H/w" -czf "$(at $hard)" log.txt out
for i in plain small mine both named needs cut bare hard byhand nojob lost locked stray; do noted $i; done; tar -tzf "$(at $plain)" | grep -v 'a.png\|b.MP4' | sort > "$H/should.txt"
sleep 4
tidy > "$H/none.txt"; ok 'without a keep list nothing goes' 'grep -q "^nothing is removed, because the list of what threads keep is missing" "$H/none.txt" && same plain'
queue list > "$H/list.txt"; ok 'and the list of the jobs says that nothing is cleaned' 'grep -q "^nothing is cleaned, because the list" "$H/list.txt"'

# A kept file is locked.
Z="$(printf '%064d' 0)"
queue keep --by thread-one "$mine" "$both=$Z" -- x > "$H/k1.txt"; RC=$?; ok 'when one of two is refused, neither stays locked' '[ "$RC" = 1 ] && [ ! -e "$Q/keep.jsonl" ] && touch "$(at $mine)" "$(at $both)"'
queue keep --by thread-one "$mine=$sha_mine" "$both" -- 'the only copy' > "$H/k2.txt"; RC=$?; queue keep --by thread-two "$both" -- mine too > /dev/null
ok 'nobody writes over a kept file, moves or removes it' '[ "$RC" = 0 ] && ! cp "$H/should.txt" "$(at $mine)" 2>/dev/null && ! mv -f "$H/half.txt" "$(at $mine)" 2>/dev/null && ! mv "$(at $mine)" "$H/gone" 2>/dev/null && ! rm -f "$(at $mine)" 2>/dev/null && same mine'
ok 'and it can be read and unpacked' 'tar -tzf "$(at $mine)" > /dev/null'
queue keep --by thread-one --release "$both" -- x > /dev/null; ok 'it stays locked while another thread keeps it' '! touch "$(at $both)" 2>/dev/null'
chflags nouchg "$(at $mine)"; queue keep > "$H/k3.txt"; ok 'the list says when one is not locked' 'grep -q "^$mine.tgz .*not locked: keep it once more$" "$H/k3.txt" && ! grep "^$both.tgz" "$H/k3.txt" | grep -q "not locked"'
queue keep --by thread-one "$mine" -- again > /dev/null; ok 'and keeping it once more locks it' '! touch "$(at $mine)" 2>/dev/null'; sleep 4  # the lock is a change too, and the 12 hours begin anew

# While no worker ran, nobody could look at anything, and that time does not count.
job 9-named "tar -xzf ~/mira-queue/results/$named.tgz"; job 9-needs 'node shots.mjs' "$needs"
rm "$Q/open.json"; CLOSED=1; tidy > "$H/o1.txt"; ok 'nothing goes when nobody can say how long the worker ran' 'same plain && grep -q "^archives: .*open.json" "$H/o1.txt"'
opened 90000:80000 1:0; tidy > "$H/o2.txt"; ok 'nor when it did not run while the archive grew old' 'same plain && grep -q "^took the pictures out of 0 archives, 0.00 GiB; 0 were old enough" "$H/o2.txt"'; CLOSED=
tidy --look > "$H/look.txt"; ok '--look changes nothing and names each one' 'grep -q "^would take the pictures out of 1 archives" "$H/look.txt" && grep -q "^would take 2 pictures, 0.3 MB, out of $plain.tgz, 0.3 MB$" "$H/look.txt" && same plain'

# A job of the time before `needs` that may unpack any of them keeps them all.
all() { job 9-any "$1"; tidy > "$H/any.txt"; ok "an older job without needs keeps all of them whole: $1" 'same plain && grep -q "^took the pictures out of 0 archives.*9-any may need any" "$H/any.txt"'; rm "$W/9-any.json"; }
echo 'tar -xzf ~/mira-queue/results/$1.tgz' > "$H/go.sh"
all 'for i in a b; do tar -xzf ~/mira-queue/results/$i.tgz; done'; all 'bash ~/go.sh a'; all 'python3 ~/mira-runner/nexus-queue.py ended'
all "tar -xzf ~/mira-queue/results/$named.tgz; for i in a; do tar -xzf ~/mira-queue/results/\$i.tgz; done"
echo '{"id": "9"' > "$W/9-half.json"; tidy > "$H/any.txt"; ok 'and so does one whose record cannot be read' 'same plain && grep -q "9-half may need any" "$H/any.txt"'; rm "$W/9-half.json"

# Now the pictures go.
made $young f-young; touch -t 203001010000 "$(at $young)"; noted young; job 9-other 'node look.mjs' ''; tidy > "$H/said.txt"
ok 'the pictures and clips of an old large one go, and the rest has another name' 'thin $plain && ! tar -tzf "$(rest $plain)" | grep -q "a.png\|b.MP4" && [ "$(stat -f %z "$(rest $plain)")" -lt 3000 ]'
ok 'and nothing else, whatever its name ends in' 'tar -tzf "$(rest $plain)" | tail -n +2 | sort | cmp -s - "$H/should.txt" && [ "$(for f in cost.json fix.patch probe.mjs look.wgsl run.cpuprofile raw.f32 voice.wav dist.tgz notes; do got $plain out/$f; done | grep -c " of plain$")" = 9 ] && [ "$(got $plain log.txt)" = "log of plain" ] && tar -tvzf "$(rest $plain)" | grep -q "latest -> cost.json"'
ok 'its first file says what went and how to make it again' '[ "$(tar -tzf "$(rest $plain)" | head -1)" = PICTURES-REMOVED.txt ] && got $plain PICTURES-REMOVED.txt | grep -q "^300000	out/shots/a.png$" && got $plain PICTURES-REMOVED.txt | grep -q "$C.*node shots.mjs"'
ok 'and the log has its size and its old sha256' 'grep -q "	$plain.tgz	[0-9]*	[0-9]*	2	$sha_plain$" "$Q/pictures-removed.tsv" && [ "$(grep -c . "$Q/pictures-removed.tsv")" = 1 ]'
for i in "small: it is small" "mine: a thread keeps it" "both: another thread still keeps it" "named: a waiting job names it" "needs: a waiting job needs it" "cut: it cannot be read to its end" "young: it is young" "bare: there is no picture in it" \
  "hard: a file in it is a link to a picture" "byhand: somebody put it there by hand" "nojob: no job is known that made it" "lost: its commit is no longer here" "stray: its commit is on no branch" "locked: somebody locked it, although it is on no list"; do ok "stays whole, ${i#*: }" "same ${i%%:*}"; done
ok 'and for these very reasons, with nothing left lying about' 'grep -q "kept by a thread.: 2" "$H/said.txt" && grep -q "needed by a job.: 2" "$H/said.txt" && grep -q "an error.: 2" "$H/said.txt" && grep -q "commit is on no branch here.: 3" "$H/said.txt" && grep -q "locked.: 1" "$H/said.txt" && grep -q "no picture in it.: 1" "$H/said.txt" && [ -z "$(ls -A "$R" | grep "^\..*thin")" ]'
tidy > "$H/twice.txt"; ok 'the next run finds nothing more to do' 'grep -q "^took the pictures out of 0 archives" "$H/twice.txt" && [ "$(grep -c . "$Q/pictures-removed.tsv")" = 1 ]'
queue keep --by thread-one "$plain" -- too late > "$H/k6.txt"; ok 'one that has lost its pictures cannot be kept, and that is said' 'grep -q "^$plain.tgz is not there, its pictures were removed and the rest is in $plain.no-pictures.tar.gz" "$H/k6.txt"'
printf '%s\n' "{\"id\": \"$plain\", \"finished\": 1, \"result\": \"$(at $plain)\"}" "{\"id\": \"$mine\", \"finished\": 2, \"result\": \"$(at $mine)\"}" > "$Q/ended.jsonl"; queue ended --since 0 > "$H/ended.txt"
ok 'and `ended` names the file that is there' 'grep -q "\"result\": \"$(rest $plain)\"" "$H/ended.txt" && grep -q "\"result\": \"$(at $mine)\"" "$H/ended.txt"'

# `add` asks which results a job unpacks.
no_jobs; add() { queue add --by thread-one "$@"; }; none() { [ -z "$(ls "$W")" ]; }
in_line() { python3 -I -c 'import json, pathlib, sys; print(*[" ".join(json.loads(f.read_text())["needs"]) or "nothing" for f in sorted(pathlib.Path(sys.argv[1]).glob("*.json"))])' "$W" 2>/dev/null | tail -1; }
for c in 'tar -xzf ~/mira-queue/results/$n.tgz' 'bash ~/go.sh a' 'node tools/compare.mjs a.tgz' 'python3 ~/mira-runner/nexus-queue.py ended'; do
  add run $C 9-look -- "$c" > "$H/a.txt"; ok "add refuses a job that may read any result and does not say which: $c" 'none && grep -q "Nothing was added. Say which results it unpacks, or none: add --needs" "$H/a.txt"'; no_jobs
done
add --needs none run $C 9-look -- 'cat ~/mira-queue/ended.jsonl' > "$H/a.txt"; ok 'and takes it with --needs none' '[ "$(in_line)" = nothing ]'; no_jobs
add run $C 9-look -- 'node tools/shots.mjs' > "$H/a.txt"; ok 'one that says nothing of old results is not asked' '[ "$(in_line)" = nothing ]'; no_jobs
add run $C 9-look -- "tar -xzf ~/mira-queue/results/$needs.tgz" > "$H/a.txt"; ok 'an id in the command counts by itself' '[ "$(in_line)" = $needs ]'; no_jobs
echo '{}' > "$Q/running/$next.json"; add run $C 9-look -- "tar -xzf ~/mira-queue/results/$needs.tgz; tar -xzf ~/mira-queue/results/$next.tgz" > "$H/a.txt"; ok 'and so does a second one whose job has not ended yet' '[ "$(in_line)" = "$needs $next" ]'; no_jobs; rm "$Q/running/$next.json"
add run $C 9-look -- "tar -xzf ~/mira-queue/results/$needs.tgz; for i in a; do tar -xzf ~/mira-queue/results/\$i.tgz; done" > "$H/a.txt"; ok 'but one id does not speak for what a variable may name beside it' 'none && grep -q "Nothing was added. .*It names these itself, and they count in any case: $needs$" "$H/a.txt"'; no_jobs
echo 'shoot()' > "$Q/shots.mjs"; echo 'untar("~/mira-queue/results/" + id)' > "$Q/pairs.mjs"
add run $C 9-look --with "$Q/shots.mjs" -- 'node tools/shots.mjs' > "$H/a.txt"; ok 'a script that lies in the folder of the queue is no reach for old results' '[ "$(in_line)" = nothing ]'; no_jobs
add run $C 9-look --with "$Q/pairs.mjs" -- 'node tools/pairs.mjs' > "$H/a.txt"; ok 'unless it says so itself' 'none && grep -q "Nothing was added" "$H/a.txt"'; no_jobs
echo 'node b.mjs' > "$H/lists/plain.sh"; echo 'bash ~/lists/c.sh' > "$H/lists/b.sh"; echo 'node ~/mira-queue/pairs.mjs' > "$H/lists/c.sh"; echo 'bash ~/lists/b.sh' > "$H/lists/a.sh"
for c in 'node "$HOME"/mira-queue/pairs.mjs' 'H=$HOME; node $H/mira-queue/pairs.mjs' 'cd ~ && node mira-queue/pairs.mjs' 'node ~/mira-queue//pairs.mjs' 'node ~/mira-queue/not-there-yet.mjs' 'bash ~/lists/a.sh' 'cat ~/mira-queue/suites/../results/$i.tgz'; do
  add run $C 9-look -- "$c" > "$H/a.txt"; ok "nor when nobody has read it: $c" 'none && grep -q "Nothing was added" "$H/a.txt"'; no_jobs
done
mkdir -p "$H/lists/deep"; echo 'untar("~/mira-queue/results/" + id)' > "$H/lists/deep/any.sh"
echo '. "$(dirname "$0")/deep/any.sh"' > "$H/lists/beside.sh"; echo 'cd "$(dirname "$0")" && bash deep/any.sh' > "$H/lists/inside.sh"
cp "$H/lists/deep/any.sh" "$H/lists/deep/any.mjs"; echo "import './deep/any.mjs'" > "$H/lists/near.mjs"; echo 'bash "$(cd "$(dirname "$0")" && pwd)/deep/any.sh"' > "$H/lists/pwd.sh"
printf 'ROOT="$(cd "$(dirname "$0")/.." && pwd)"\ncd "$ROOT"\nnode lists/deep/any.mjs\n' > "$H/lists/root.sh"; printf 'here="$(dirname "$0")"; node "$here/deep/any.mjs"\n' > "$H/lists/here.sh"
for c in 'bash "$HOME"/lists/deep/any.sh' "bash '$H'/lists/deep/any.sh" 'cd ~/lists/deep && bash any.sh' 'cd "$HOME/lists" && bash deep/any.sh' 'cd ~ && bash lists/deep/any.sh' 'cd "$HOME" && bash lists/deep/any.sh' \
  "cd '$H/lists' && bash deep/any.sh" 'bash ~/lists/beside.sh' 'bash ~/lists/inside.sh' 'node ~/lists/near.mjs' 'bash ~/lists/pwd.sh' 'pushd ~/lists/deep && bash any.sh' \
  'bash ~/lists/root.sh' 'D="$(cd "$HOME/lists/deep" && pwd)"; cd "$D" && node any.mjs' 'bash ~/lists/here.sh'; do
  add run $C 9-look -- "$c" > "$H/a.txt"; ok "nor when a script elsewhere at home does: $c" 'none && grep -q "Nothing was added" "$H/a.txt"'; no_jobs
done
for c in 'node ~/mira-queue/shots.mjs' 'node ~/mira-queue/not-there-yet.mjs'; do job 9-any "$c"; tidy --look > "$H/any.txt"; grep -q '9-any may need any' "$H/any.txt"; echo $? >> "$H/anys.txt"; no_jobs; done
ok 'and an older job is read the same way' '[ "$(tr -d "\n" < "$H/anys.txt")" = 10 ]'; rm "$Q/shots.mjs" "$Q/pairs.mjs"
add run $C 9-look -- 'node a.mjs --result "$HOME/mira-queue/suites/sweeps-1.json"' > "$H/a.txt"; ok 'nor is the place where a release writes' '[ "$(in_line)" = nothing ]'; no_jobs
add run $C 9-look -- 'bash tools/nexus/tests/tidy.sh "$PWD/tools/nexus/nexus-queue.py"' > "$H/a.txt"; ok 'nor a test of the queue itself' '[ "$(in_line)" = nothing ]'; no_jobs
add run $C 9-look -- "tar -xzf ~/mira-queue/results/$needs*" > "$H/a.txt"; ok 'nor for what a star behind it may reach' 'none && grep -q "Nothing was added" "$H/a.txt"'; no_jobs
add run $C 9-look -- "tar -xzf ~/mira-queue/results/${P}98-capture-aaaaaaaa1.tgz" > "$H/a.txt"; ok 'a mistyped id in a path is said and does not fail later' 'none && grep -q "^there is no result ${P}98-capture-aaaaaaaa1" "$H/a.txt"'
echo "$needs $named" > "$H/lists/ids.txt"; L='for i in $(cat ~/lists/ids.txt); do tar -xzf ~/mira-queue/results/$i.tgz; done'; add run $C 9-look -- "$L" > "$H/a.txt"; ok 'one that reads its ids from a list is asked, and told what the list says' 'none && grep -q "they count in any case: $named $needs$" "$H/a.txt"'
add --needs none run $C 9-look -- "$L" > "$H/a.txt"; ok 'and those in the list count, whatever it says' '[ "$(in_line)" = "$named $needs" ]'
J=$(ls "$W" | head -1); queue next --by thread-lead "${J%.json}" the lead > /dev/null; ok 'they stay with it when it is marked' '[ "$(in_line)" = "$named $needs" ] && grep -q "\"next\": true" "$W/$J"'
tidy > "$H/n1.txt"; ok 'and hold those results whole' 'same named && same needs && grep -q "needed by a job.: 2" "$H/n1.txt"'; no_jobs
J=$(add --needs $needs capture $C 9-lent -- 'node a.mjs' | tail -1); queue beat m5 > /dev/null; queue lend m5 capture > "$H/lent.txt"; [ -e "$Q/running/$J.json" ] && queue returned "$J" again > /dev/null
ok 'and when it comes back from another Mac to start once more' 'grep -q "$J" "$H/lent.txt" && [ "$(in_line)" = $needs ]'; no_jobs
add --needs ${P}99-capture-aaaaaaaa1 run $C 9-look -- 'node a.mjs' > "$H/a.txt"; ok 'a result that is not there is refused' 'none && grep -q "^there is no result ${P}99-capture-aaaaaaaa1" "$H/a.txt"'
add --needs $plain run $C 9-look -- 'node a.mjs' > "$H/a.txt"; ok 'one without its pictures too, and add says where the rest is' 'none && grep -q "^the pictures of $plain were removed, so nothing was added. .*$plain.no-pictures.tar.gz" "$H/a.txt"'
add run $C 9-look -- "tar -xzf ~/mira-queue/results/$plain.tgz" > "$H/a.txt"; ok 'also when only the command names it' 'none && grep -q "^the pictures of $plain were removed" "$H/a.txt"'
add --needs none run $C 9-look -- "tar -xzf ~/mira-queue/results/$plain.no-pictures.tar.gz" > "$H/a.txt"; ok 'but the rest can be read' '[ "$(in_line)" = nothing ]'; no_jobs
add --needs 'x y' run $C 9-look -- 'node a.mjs' > "$H/a.txt"; ok 'what is no id is refused' 'none && grep -q "^--needs takes the ids of jobs" "$H/a.txt"'
printf '2026-12-24 10:00:00\tshots-1\t3\t999\t%s.tgz\n' "$mine" > "$Q/tidied.tsv"
add run $C 9-look -- 'cp ~/mira-out/shots-1/a.png .' > "$H/a.txt"; ok 'add says where the archive of a folder is that was cleaned away' 'grep -q "^~/mira-out/shots-1 is gone and its archive is $mine.tgz. Unpack it" "$H/a.txt" && ! none'; no_jobs

# What happens after an archive was looked at and before the new one is put in its place: the last word holds.
made $late f-late; noted late; sleep 4
between() { opened 90000:0; python3 -I - "$HERE" "$late" "$1" 2>&1 <<'PY'
import importlib.util, json, os, sys
here, late, what = sys.argv[1:]
spec = importlib.util.spec_from_file_location('tidy', f'{here}/nexus-tidy.py')
t = importlib.util.module_from_spec(spec)
spec.loader.exec_module(t)
was, f = t.thinned, t.RESULTS / f'{late}.tgz'


def thinned(archive, new, gone, asked):
    was(archive, new, gone, asked)
    if archive == f:
        if what == 'kept':
            t.nexus_keep.main(['--by', 'thread-one', late, '--', 'at the last moment'])
        elif what == 'needed':
            (t.ROOT / 'waiting/9-now.json').write_text(json.dumps({'id': '9-now', 'args': ['abc', 'x', '--', 'node a.mjs'], 'needs': [late]}))
        elif what == 'changed':
            os.utime(f)


t.thinned = thinned
t.tidy_archives(False)
PY
}
job 9-named "tar -xzf ~/mira-queue/results/$named.tgz"; job 9-needs 'node shots.mjs' "$needs"
between kept > "$H/b1.txt"; ok 'one that is kept meanwhile stays whole' 'grep -q "by thread-one .* at the last moment" "$H/b1.txt" && grep -q "^took the pictures out of 0 .*kept by a thread.: 3" "$H/b1.txt" && same late'
queue keep --by thread-one --release "$late" -- x > /dev/null; ok 'the last release unlocks it' 'touch "$(at $late)"'; sleep 4
between needed > "$H/b2.txt"; ok 'and one that a new job needs' 'grep -q "^took the pictures out of 0 .*needed by a job.: 3" "$H/b2.txt" && same late'; rm "$W/9-now.json"
between changed > "$H/b3.txt"; ok 'and one that is another file now' 'grep -q "changed meanwhile.: 1" "$H/b3.txt" && same late'
made $young f-one; sleep 4; NEXUS_TIDY_THIN_MOST=1 tidy > "$H/most.txt"
ok 'one run takes only so many, the oldest first, and the rest wait for the next' 'grep -q "^took the pictures out of 1 .*their turn comes with the next run" "$H/most.txt" && [ "$(ls "$R" | grep -c "no-pictures")" = 2 ]'
cp "$Q/keep.jsonl" "$H/list"; printf '{"file": "12' >> "$Q/keep.jsonl"; tidy > "$H/torn.txt"
ok 'nothing goes while a line of the keep list cannot be read' 'grep -q "^nothing is removed" "$H/torn.txt" && [ "$(ls "$R" | grep -c "no-pictures")" = 2 ]'; cp "$H/list" "$Q/keep.jsonl"

# A run that is cut off keeps what it did, and our home folder was measured before: without that the queue stops after four hours (KNOWN_S).
no_jobs; for i in 1 2 3 4 5 6 7; do made ${P}2$i-capture-aaaaaaaa1 f-2$i; done; sleep 4; opened 90000:0; thin_ones() { ls "$R" | grep -c 'no-pictures'; }; WAS=$(thin_ones); rm -f "$Q/tidy-bare.json" "$Q/space.json"
python3 -I - "$HERE" > "$H/killed.txt" 2>&1 <<'PY'
import importlib.util, os, sys
spec = importlib.util.spec_from_file_location('tidy', f'{sys.argv[1]}/nexus-tidy.py')
t = importlib.util.module_from_spec(spec)
spec.loader.exec_module(t)
was, n = t.thinned, 0


def thinned(*a):
    global n
    n += 1
    if n == 7:
        os._exit(9)
    was(*a)


t.thinned, t.THIN_AT_ONCE = thinned, 5
sys.argv = ['nexus-tidy.py', '--all']
t.main()
PY
RC=$?; ok 'a run that is cut off at the seventh has put five in place, measured our home folder and remembers which have no picture' '[ "$RC" = 9 ] && [ "$(thin_ones)" = $((WAS + 5)) ] && [ -e "$Q/space.json" ] && grep -q "$bare.tgz" "$Q/tidy-bare.json"'
NEXUS_TIDY_THIN_FOR_S=0.000001 tidy > "$H/budget.txt"; ok 'one whose time is up ends with what it has begun' '[ "$(thin_ones)" = $((WAS + 6)) ] && grep -q "their turn comes with the next run" "$H/budget.txt"'
tidy > "$H/rest.txt"; ok 'and the next one does the rest, with nothing left lying about' '! ls "$R" | grep -q "^${P}2.*tgz" && ! grep -q "their turn" "$H/rest.txt" && [ -z "$(ls -A "$R" | grep "^\..*thin")" ]'
# After the longer time every other large file goes too, but never a bundle of commits, by its name or by how it begins.
X=${P}40-capture-aaaaaaaa1; made $X f-40; for f in raw.dat work.bundle; do head -c 200000 /dev/urandom > "$H/w/out/$f"; done; { echo '# v2 git bundle'; cat "$H/w/out/raw.dat"; } > "$H/w/out/any.dat"; tar -C "$H/w" -czf "$(at $X)" log.txt out; sleep 4
NEXUS_TIDY_HEAVY=100000 NEXUS_TIDY_SMALL_THIN_S=3 tidy > "$H/heavy.txt"; ok 'later what is large goes as well, but no bundle of commits' 'thin $X && [ "$(tar -tzf "$(rest $X)" | grep -c "raw.dat\|a.png")" = 0 ] && [ "$(tar -tzf "$(rest $X)" | grep -c "work.bundle\|any.dat")" = 2 ]'
export HOME="$REAL_HOME"; chflags -R nouchg "${H:?}/"
if [ "$F" = 0 ]; then rm -rf "${H:?}"; echo "THIN TEST PASS $T/$T"; else echo "THIN TEST FAIL $((T - F))/$T"; tail -n 20 "$H/killed.txt" "$H/budget.txt" "$H/rest.txt" | cut -c1-600; exit 1; fi
