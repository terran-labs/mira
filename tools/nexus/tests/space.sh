#!/bin/bash
# space.sh <nexus-queue.py>: no job starts while the disk is short, whoever filled it, and somebody is told (nexus_space.py, #1066). The
# worker runs in a throwaway home folder with stand-in scripts, and reads what is free from a file.
. "$(dirname "$0")/own-folder.sh"
NEW="$1"; HERE="$(cd "$(dirname "$NEW")" && pwd)"; H="$(mktemp -d)" || exit 1; REAL_HOME="$HOME"
export HOME="$H" PATH="$H/bin:$PATH" NEXUS_NIGHT=off NEXUS_LOAD_FOR_TEST=5 NEXUS_BUSY_LIMIT=1000 NEXUS_FREE_FOR_TEST="$H/free" NEXUS_TIDY_EVERY_S=5; unset NEXUS_QUEUE_JOB NEXUS_TIDY_S NEXUS_MEASURE_S
Q="$H/mira-queue"; mkdir -p "$H/bin" "$H/mira-runner" "$H/mira-out" "$Q/waiting"; cp "$HERE"/*.py "$H/mira-runner/"
printf '#!/bin/bash\nprintf "a\\nb\\n6 3 92 1 1 1\\n10 5 85 1 1 1\\n"\n' > "$H/bin/iostat"; chmod +x "$H/bin/iostat"
for s in suite capture run rest; do printf '#!/bin/bash\nsleep "$2"; echo "NEXUS CAPTURE DONE x rc=0 wall=$2s"\n' > "$H/mira-runner/nexus-$s.sh"; done
queue() { python3 -I "$H/mira-runner/nexus-queue.py" "$@" 2>&1 | grep -v -i 'safe-chain\|npm install'; }
F=0; T=0; ok() { T=$((T + 1)); if eval "$2"; then echo "ok   $1"; else echo "FAIL $1"; F=$((F + 1)); fi; }
seen() { local n=0; until eval "$1"; do sleep 0.25; n=$((n + 1)); [ $n -lt 160 ] || return 1; done; }
N=$(date +%s); J() { echo "{\"id\":\"$1\",\"kind\":\"v2\",\"type\":\"${3:-run}\",\"branch\":\"${4:-}\",\"issues\":[],\"name\":\"$1\",\"args\":[\"x\",\"$2\"],\"added\":$((N - 600))$5}" > "$Q/waiting/$1.json"; }

# What the rule says, asked directly.
python3 -I - "$H/mira-runner" "$H" > "$H/rule.txt" 2>&1 <<'PY'
import json, pathlib, sys, time
sys.path.append(sys.argv[1])
import nexus_space as s
h = pathlib.Path(sys.argv[2])
def free(a, b=298, *home): (h / 'free').write_text(' '.join(map(str, (a, b, *home))))
def home(gib, ago=0): s.SIZES.write_text(json.dumps({'at': time.time() - ago, 'home': gib, 'kinds': {'mira-queue': gib}}))
def ok(what, is_so): print('ok  ' if is_so else 'FAIL', what)
home(100)
free(29.9); ok('under 30 GiB free nothing starts', '29.9 of 298 GiB are free, and 30 have to be' == s.stops())
free(30.1); ok('above it something does', s.stops() == '')
free(16, 100); ok('on a disk of 100 GiB it is 15 percent of it, because that is less', s.stops() == '')
free(14, 100); ok('and under those nothing starts', 'and 15 have to be' in s.stops())
free(32.5); ok('what runs may still write: two beside 32.5 GiB leave room for one more', s.stops(['run', 'capture']) == '')
ok('and three do not', 'the 3 that run may still write 3' in s.stops(['run', 'run', 'run']))
ok('a film may write more than a run', 'the 1 that run may still write 4' in s.stops(['film']))
free(31); ok('once stopped it has to be better than the limit', s.stops() == '' and 'and 32 have to be' in s.stops(stopped=True))
# The queue on a disk of our own of 100 GiB, our home folder on the shared one of 298.
free(50, 100, 137, 298); ok('with two disks jobs start while both have room', s.stops(['run', 'capture']) == '')
free(50, 100, 29.9, 298); ok('and none does when the one of our home folder is short', s.stops() == '29.9 of 298 GiB are free on the disk of our home folder, and 30 have to be')
free(14, 100, 137, 298); ok('or the one of the queue', s.stops() == '14.0 of 100 GiB are free on the disk of the queue, and 15 have to be')
free(50, 100, 32.5, 298); ok('what runs may write counts on both', s.stops(['run', 'run']) == '' and 'GiB are free on the disk of our home folder, the 3 that run may still write 3' in s.stops(['run'] * 3))
free(50, 100, 31, 298); ok('and so does the room that it takes to begin again', s.stops() == '' and 'on the disk of our home folder, and 32 have to be' in s.stops(stopped=True))
heard = []; s.news('', 0, 0, heard.append); free(20, 100, 137, 298); s.TOLD.unlink(); s.news('', 0, 0, heard.append); free(50, 100, 137, 298); s.news('', 0, 0, heard.append); s.TOLD.unlink()
ok('who is told hears of the one that is closest to its limit, before it is reached', [x['line'].split('. Ours')[0] for x in heard] == ['NEXUS SPACE LOW: 31.0 of 298 GiB are free on the disk of our home folder, and under 30 no new job starts', 'NEXUS SPACE LOW: 20.0 of 100 GiB are free on the disk of the queue, and under 15 no new job starts'])
for text in ('', '52', '52 100 0', '52 100 137 298 9', '52 100 137 298 9 9', 'nan 100', '52 100 nan 298', '52 100 inf inf', '52 100 137 0', '0 0', '-1 100', '101 100', 'many 100'):
    (h / 'free').write_text(text); ok(f'numbers that cannot be right are no room: "{text}"', 'cannot be read' in s.stops())
# A hold by hand, and a job that may go past that one.
def hold(name, seconds): s.HOLD.write_text(json.dumps({'id': name, 'until': time.time() + seconds, 'word': f'for {name}'}))
def past(name, running=(), **more): return s.stops(running, stopped=True, past=name, **more)
free(50, 100, 137, 298); hold('A', 60); ok('a hold stops the jobs, with its words, although the disks have room', s.stops().startswith('held by hand until ') and s.stops().endswith(', the disks have room: for A') and past('A', ['suite']) == '')
free(16.9, 100, 137, 298); ok('past it the disk of the queue still needs its 15 and the 2 to begin again', 'on the disk of the queue, and 17 have to be' in past('A'))
free(50, 100, 31.9, 298); ok('and the shared one its 30 and those 2', 'on the disk of our home folder, and 32 have to be' in past('A'))
free(50, 100, 33.5, 298); ok('and room for what runs', past('A', ['run']) == '' and 'the 2 that run may still write 2, and 32 have to stay free' in past('A', ['run', 'capture']))
s.SETTINGS.write_text('{"free_gib": 40}'); ok('and what somebody has set as its limit', '42 have to be' in past('A')); s.SETTINGS.unlink()
free(50, 100, 137, 298); home(139); ok('and our home folder its limit', '138 is the most' in past('A')); home(100, ago=5 * 3600); ok('and a measurement', 'was last measured at' in past('A', up=601)); home(100)
hold('B', 60); ok('who may go past one hold may not go past the next', past('A') == s.stops() and 'for B' in past('A') and past('B') == '')
hold('A', -1); ok('a hold ends at its time, and what may go past it is worth nothing then', s.stops() == '' and past('A') == 'the hold that this job may pass is over')
later = time.time() + 60
for text in ('{"id": ', '[]', 'null', *(json.dumps({'id': 'A', 'until': later, 'word': 'w', **x}) for x in ({'id': None}, {'id': ''}, {'id': 7}, {'word': ''}, {'until': None}, {'until': float('nan')}, {'until': float('inf')}, {'until': True}, {'until': False}, {'until': 10 ** 400}, {'until': '9999999999'})), json.dumps({'until': later, 'word': 'no id'})):
    s.HOLD.write_text(text); ok(f'a hold that is not whole stops the jobs, and nothing goes past it: {text[:40]}', 'cannot be read' in s.stops() and 'cannot be read' in past('A') and 'cannot be read' in past(None))
hold('A', 60); ok('the way past a hold is not the one past a short disk', s.way_past(s.stops(), 'j') == 'space quiet j A' and s.way_past('29.9 of 298 GiB are free', 'j') == 'space pass j <whose word>'); s.HOLD.unlink(); ok('and none is none', s.stops() == '' and past('A') == 'the hold that this job may pass is over')
heard = []; hold('A', 60); s.news(s.stops(), 1, 2, heard.append); free(50, 100, 29, 298); s.news(s.stops(), 1, 2, heard.append); s.HOLD.unlink(); free(50, 100, 137, 298); s.news(s.stops(), 0, 0, heard.append); s.TOLD.unlink()
ok('who is told hears of a hold, of a disk that gets short meanwhile, and of the end', [x['rc'] for x in heard] == ['held', 'stop', 'clear'] and heard[0]['line'].startswith('NEXUS QUEUE HELD: held by hand until ') and '29.0 of 298' in heard[1]['line'])
given = s.os.environ.pop('NEXUS_FREE_FOR_TEST'); one = s.disks(); q = s.ROOT; s.ROOT = pathlib.Path('/dev'); two = s.disks(); s.ROOT = q; s.os.environ['NEXUS_FREE_FOR_TEST'] = given
ok('what is free is asked of each disk once: here of one, and of two when the queue lies elsewhere', [x[2] for x in one] == [''] and one[0][1] > 1 and [x[2] for x in two] == [' on the disk of the queue', ' on the disk of our home folder'] and two[1][1] == one[0][1])
real, asked, ruled = s.os.statvfs, [], s.limits
def second_fails(p):
    asked.append(p)
    if len(asked) > 1: raise OSError('the second disk does not answer')
    return real(p)
del s.os.environ['NEXUS_FREE_FOR_TEST']; s.ROOT = pathlib.Path('/dev'); s.limits = lambda: {**s.LIMITS, 'free_gib': 0, 'free_percent': 0}
s.os.statvfs = second_fails; why = s.stops(); s.os.statvfs = real; ok('an error of the second disk stops the jobs although the first one answers', 'the second disk does not answer' in why and len(asked) == 2)
(h / 'gone').symlink_to(h / 'no-such-disk'); (h / 'file').write_text('x'); (h / 'loop').symlink_to(h / 'loop')
for name in ('gone', 'file', 'loop', 'nothing-at-all'):
    s.ROOT = h / name; ok(f'a queue that is no folder stops them although our home folder has room: {name}', 'cannot be read' in s.stops())
(h / 'closed' / 'q').mkdir(parents=True); (h / 'closed').chmod(0); s.ROOT = h / 'closed' / 'q'; ok('and one that nobody may look at', 'cannot be read' in s.stops()); (h / 'closed').chmod(0o700)
ok('a Mac that only takes work has no queue, and is asked for its free space alone', s.stops(up=9999, queue=False) == '' and [x[2] for x in s.disks(queue=False)] == [''])
s.ROOT = q; s.limits = ruled; s.os.environ['NEXUS_FREE_FOR_TEST'] = given
for name in ('gone', 'file', 'loop'): (h / name).unlink()
(h / 'closed' / 'q').rmdir(); (h / 'closed').rmdir()
free(200); home(141); ok('nothing starts while our home folder holds more than its limit', s.stops() == 'our home folder holds 141 GiB, and 140 is the most')
home(139); ok('and not again before it is well under it', s.stops() == '' and '138 is the most' in s.stops(stopped=True))
home(100, ago=5 * 3600); ok('a measurement of five hours ago counts as none, after the worker had ten minutes for a new one', s.stops(up=60) == '' and 'was last measured at' in s.stops(up=601))
s.SIZES.write_text('{"at": '); ok('and so does half of one', 'has never been measured' in s.stops(up=601))
(h / 'shut').mkdir(mode=0); (h / 'big').write_bytes(bytes(5 << 20)); known = s.measure()
ok('a folder that nobody may open is named and counts as nothing, and the rest is measured', known['shut'] == ['shut'] and 0.004 < known['home'] < 0.02 and 'nobody may open it: shut' in s.by_size() and s.stops(up=601) == '')
(h / 'shut').rmdir(); s.freed('big', 0.004); ok('what the cleaning removed is taken off until the next measurement', abs(known['home'] - 0.004 - s.sizes()['home']) < 1e-6 and s.sizes()['kinds']['big'] < 0.002)
(h / 'big').unlink(); home(100)
s.stays_open(); one = json.loads(s.OPEN.read_text()); s.OPEN.write_text(json.dumps([[one[0][0] - 900, one[0][0] - 400]])); s.stays_open(); two = json.loads(s.OPEN.read_text())
s.OPEN.write_text(json.dumps([[one[0][0] - 900, one[0][0] - 200]])); s.stays_open(); joined = json.loads(s.OPEN.read_text())
ok('it is written down when the worker ran, and a gap of more than five minutes stays a gap', len(two) == 2 and len(joined) == 1 and 899 < s.open_since(0) < 960)
def ran(*stretches): s.OPEN.write_text(json.dumps([[time.time() - a, time.time() - b] for a, b in stretches]))
ran((900, 20)); s.stays_open(held=True); s.stays_open(held=True); time.sleep(1); s.stays_open(); s.stays_open(); times = json.loads(s.OPEN.read_text())
ok('the time in which the line is held does not count, however short it is', len(times) == 2 and times[1][0] - times[0][1] > 0.9 and 899 < s.open_since(0) < 901)
s.said_last = ''; ran((900, 20)); s.stays_open(held=True); s.stays_open(); ok('nor does what went before it when a worker begins with a held line', 879 < s.open_since(0) < 881)
s.OPEN.write_text('[[1, '); s.stays_open(); anew = json.loads(s.OPEN.read_text()); s.ROOT.chmod(0o500); s.OPEN.write_text('[]'); s.stays_open(); s.ROOT.chmod(0o700); lost = s.said_last
ok('a damaged record is begun anew, and one that cannot be written does not end the worker', len(anew) == 1 and time.time() - anew[0][0] < 5 and lost == 'held')
ran(*((9000 - i, 9000 - i - 0.5) for i in range(6000))); s.stays_open(); ok('and it does not grow for ever', len(json.loads(s.OPEN.read_text())) == 5000); s.OPEN.unlink(); s.said_last = ''
s.SETTINGS.write_text('{"free_gib": 40}'); free(35); ok('each machine has limits of its own', '40 have to be' in s.stops())
for text in ('{"free_gib": ', '[]', '{"free_gib": "many"}'):
    s.SETTINGS.write_text(text); ok(f'nothing starts while they cannot be read: {text}', 'cannot be read' in s.stops())
    s.news(s.stops(), 0, 0, lambda row: None)
s.SETTINGS.unlink(); s.TOLD.unlink(); (h / 'free').unlink(); ok('nor while nobody can say what is free', 'cannot be read' in s.stops())
s.SIZES.unlink(); free(200)
PY
cat "$H/rule.txt" | grep '^ok\|^FAIL\|Error'; T=$((T + $(grep -c '^ok\|^FAIL' "$H/rule.txt"))); F=$((F + $(grep -c '^FAIL\|Error' "$H/rule.txt")))

# The commands.
echo '52 100 29 298' > "$H/free"; queue space > "$H/both.txt"
ok 'the command shows both disks, and which one stops the jobs' 'grep -q "^52.0 of 100 GiB are free on the disk of the queue, and 15 have to stay free" "$H/both.txt" && grep -q "^29.0 of 298 GiB are free on the disk of our home folder, and 30 have to stay free" "$H/both.txt" && grep -q "^STOPPED: 29.0 of 298 GiB are free on the disk of our home folder" "$H/both.txt"'
echo '200 298' > "$H/free"; queue space tell thread-of-coordinator > "$H/tell.txt"; queue space set home_gib=100 builds_most=9 -- the coordinator, a test > "$H/set.txt"
ok 'a limit is changed with a word, and that is shown' 'grep -q "home_gib=100 builds_gib=8 builds_most=9" "$H/set.txt" && grep -q "^last changed .*: home_gib=100 builds_most=9, the coordinator, a test" "$H/set.txt" && grep -q "^told: thread-of-coordinator" "$H/set.txt"'
for a in 'set home_gib=100' 'set home_gb=100 -- x' 'set home_gib=lots -- x' 'set free_gib=-1 -- x' 'set -- x'; do queue space $a > "$H/no.txt"; ok "and not without one, or with something that is no limit: space $a" 'grep -q "^Nothing was changed" "$H/no.txt" && queue space | grep -q "home_gib=100 "'; done
# The queue is held on purpose: the message says who did it and why, through changes of other limits, and only while that is what stops the jobs.
D='20[0-9-]* [0-9:]*'; now() { queue space | grep "^STOPPED"; }
echo '80 298' > "$H/free"; queue space set free_gib=290 free_percent=100 -- rests for the suite of a release > /dev/null
ok 'a limit that somebody raised says when and for what' 'now | grep -q "^STOPPED: 80.0 of 298 GiB are free, and 290 have to be (set by hand on $D: free_gib=290 free_percent=100, rests for the suite of a release)$"'
queue space set home_gib=100 -- another matter, leave free_gib alone > "$H/set.txt"
ok 'and still does after words about another limit' 'grep -q "^last changed .*another matter" "$H/set.txt" && now | grep -q "(set by hand on $D: free_gib=290 free_percent=100, rests for the suite of a release)$"'
queue space set free_gib=290 -- rests for the next one > /dev/null; ok 'the same number for a new reason says the new one' 'now | grep -q "(set by hand on $D: free_gib=290, rests for the next one)$"'
queue space set free_percent=15 -- half of it back > /dev/null; echo '14 100' > "$H/free"
ok 'on a small disk where that changes nothing it says nothing' '[ "$(now)" = "STOPPED: 14.0 of 100 GiB are free, and 15 have to be" ]'
queue space set free_gib=30 -- back > /dev/null; echo '29 298' > "$H/free"; ok 'nor does it once the limit is what it always was' '[ "$(now)" = "STOPPED: 29.0 of 298 GiB are free, and 30 have to be" ]'; echo '200 298' > "$H/free"

# The worker. A long run is going when somebody else fills the disk: it finishes, nothing else starts in any lane, a release neither, and one job
# is let through. Then the disk is free again.
J going 6; J slow 12 capture
( seen '[ -e "$Q/running/going.json" ] && [ -e "$Q/running/slow.json" ]'; echo '20 298' > "$H/free"; sleep 3; J short 0; J picture 0 capture; J beta 0 suite release/beta-1 ',"first":true'; J chosen 0; queue space pass chosen the coordinator, a test > "$H/pass.txt"
  seen '[ -e "$Q/done/chosen.json" ] && [ -e "$Q/done/slow.json" ]'; sleep 3; queue list > "$H/list.txt"; ls "$Q/waiting" > "$H/waits.txt"; queue space > "$H/space.txt"
  mkdir -p "$H/mira"; (cd "$H/mira" && git init -q && GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t git commit -q --allow-empty -m x); queue add --by thread-four run "$(git -C "$H/mira" rev-parse HEAD)" late -- true > "$H/add.txt"
  rm "$Q"/waiting/*-run-*.json; J last 0; echo '31 298' > "$H/free"; sleep 4; ls "$Q/waiting" > "$H/almost.txt"; echo '200 298' > "$H/free"
  seen '[ -e "$Q/done/last.json" ] && [ -e "$Q/done/beta.json" ] && [ -e "$Q/done/picture.json" ] && [ -e "$Q/done/short.json" ]'; sleep 2.5; queue drain ) &
queue work --hours 0.05 --memory 40 > "$H/work.log"; wait
rc() { python3 -I -c 'import json, sys; print(json.load(open(sys.argv[1]))["rc"])' "$Q/done/$1.json" 2>/dev/null | tail -1; }
ok 'what was running finishes' '[ "$(rc going) $(rc slow)" = "0 0" ]'
ok 'nothing else starts, in no lane and no release' '[ "$(tr "\n" " " < "$H/waits.txt")" = "beta.json picture.json short.json " ]'
ok 'but the one that was let through' '[ "$(rc chosen)" = 0 ] && grep -q "^chosen starts however short the disk is" "$H/pass.txt" && grep -q "\"space\": \"the coordinator, a test\"" "$Q/done/chosen.json"'
ok 'the log says it once' '[ "$(grep -c "held: 20.0 of 298 GiB are free, and 3[02] have to be" "$H/work.log")" = 1 ]'
ok 'and so do the list and the command' 'grep -q "^held since .*: 20.0 of 298 GiB are free, and 32 have to be. No new job starts until that clears; what" "$H/list.txt" && grep -q "^STOPPED: 20.0 of 298" "$H/space.txt"'
ok 'a job can still be added, and is told that it waits' 'grep -q "^it waits like all the others until that is over: 20.0 of 298" "$H/add.txt" && tail -1 "$H/add.txt" | grep -q -- "-run-"'
ok 'a little over the limit is not enough to begin again' 'grep -q beta.json "$H/almost.txt" && grep -q short.json "$H/almost.txt"'
ok 'and with room all of them run' '[ "$(rc short) $(rc picture) $(rc beta) $(rc last)" = "0 0 0 0" ]'
queue ended --since 0 | grep '"type": "space"' > "$H/told.txt"
ok 'the thread that is named hears it when they stop, and when they go on' '[ "$(grep -o "\"rc\": \"[a-z]*\"" "$H/told.txt" | tr "\n" " ")" = "\"rc\": \"stop\" \"rc\": \"clear\" " ] && [ "$(grep -c "\"by\": \"thread-of-coordinator\"" "$H/told.txt")" = 2 ]'
ok 'with what is free, what runs and waits, and the largest things in our home folder' 'head -1 "$H/told.txt" | grep -q "NEXUS SPACE STOP: 20.0 of 298 GiB are free, and 30 have to be. No new job starts, 2 running finish, 0 wait. .*space pass.* Ours in GiB: [a-z.-]* [0-9]" && [ "$(python3 -I -c "import json, sys; print(max(len(json.loads(l)[\"line\"]) for l in open(sys.argv[1])))" "$H/told.txt" | tail -1)" -le 300 ]'
ok 'the cleaning ran meanwhile and measured our home folder' 'grep -q "^our home folder holds 0.0 GiB: " "$H/work.log" && [ -e "$Q/space.json" ]'

# When a disk stop lasts, only the cleaning ends it: an archive that is close to its age loses its pictures while the jobs wait, and they go on.
# Our home folder may hold 12 GiB here, `du` calls each MiB a GiB, and twelve hours are fifteen seconds.
rm -f "$Q"/done/* "$Q/open.json"; ID=1224-100000-capture-aaaaaaaa1; C=$(git -C "$H/mira" rev-parse HEAD); mkdir -p "$H/w/out"; head -c 15000000 /dev/urandom > "$H/w/out/a.png"; echo log > "$H/w/log.txt"
tar -C "$H/w" -czf "$Q/results/$ID.tgz" log.txt out; rm -r "${H:?}/w"; echo "{\"id\": \"$ID\", \"type\": \"capture\", \"args\": [\"$C\", \"x\", \"--\", \"node a.mjs\"]}" > "$Q/done/$ID.json"
echo '{"file": "x.tgz", "by": "thread-one", "sha256": "0", "size": 1, "at": 1, "why": "a list has to be there"}' > "$Q/keep.jsonl"; queue space set home_gib=12 -- a test > /dev/null
printf '#!/bin/bash\n/usr/bin/du "$@" | awk -F "\\t" -v OFS="\\t" "{ \\$1 *= 1024; print }"\n' > "$H/bin/du"; chmod +x "$H/bin/du"; cp "$H/mira-runner/nexus-queue.py" "$H/whole.py"
sed -i '' 's/^OPEN_EVERY_S = 60/OPEN_EVERY_S = 1/' "$H/mira-runner/nexus_space.py"
sed -i '' 's/^TIDY_AFTER_S, TIDY_SHORT_S = 60, 300/TIDY_AFTER_S, TIDY_SHORT_S = 60, 3/' "$H/mira-runner/nexus-queue.py"; rm -f "$Q/space.json"; python3 -I "$H/mira-runner/nexus-tidy.py" --all > /dev/null 2>&1; export NEXUS_TIDY_THIN_S=15; J waits 0
( seen '[ -e "$Q/done/waits.json" ]'; sleep 2.5; queue drain ) & queue work --hours 0.03 --memory 40 > "$H/lifts.log"; wait; unset NEXUS_TIDY_THIN_S
ok 'a disk stop lifts by itself when an archive reaches its age meanwhile' '[ "$(rc waits)" = 0 ] && [ -e "$Q/results/$ID.no-pictures.tar.gz" ] && grep -q "held: our home folder holds 1[4-9] GiB, and 1[02] is the most" "$H/lifts.log" && [ "$(grep -n "^took the pictures out of 1 archives" "$H/lifts.log" | cut -d: -f1)" -lt "$(grep -n "waits .*started" "$H/lifts.log" | cut -d: -f1)" ]'
rm "$H/bin/du" "$Q/space.json"
# A measurement has the machine alone for six seconds: of those the clock may count the two until the worker looks again.
rm -f "$Q/open.json"; echo '200 298' > "$H/free"; J lonely 6 capture '' ',"alone":true'; ( seen '[ -e "$Q/done/lonely.json" ]'; queue drain ) & queue work --hours 0.02 --memory 40 > "$H/lonely.log"; wait
python3 -I -c 'import json, sys; q = sys.argv[1]; j = json.load(open(f"{q}/done/lonely.json")); print("counted", *(round(x, 1) for x in (sum(max(0, min(e, j["finished"]) - max(b, j["started"])) for b, e in json.load(open(f"{q}/open.json"))), j["finished"] - j["started"])))' "$Q" > "$H/counted.txt" 2>/dev/null
ok 'while a measurement has the machine alone, the clock of the pictures stands still' 'awk "/^counted/ && \$2 < 3 && \$3 > 5.5 {f = 1} END {exit !f}" "$H/counted.txt"'
# holds <what is free>: the line is held by busy cores for some seconds.
holds() { rm -f "$Q/open.json"; echo "$1" > "$H/free"; J held 0; ( sleep 6; queue drain ) & NEXUS_BUSY_LIMIT=0 NEXUS_FAST_SLOTS=0 queue work --hours 0.01 --memory 40 > "$H/held.log"; wait; rm -f "$Q/waiting/held.json" "$Q"/done/held.json; }
holds '200 298'; ok 'while busy cores hold the line it goes on' 'grep -q "held: .* cores are busy" "$H/held.log" && [ -e "$Q/open.json" ]'
holds '20 298'; ok 'and when the disk is short as well' 'grep -q "held: 20.0 of 298 GiB are free, .* and .* cores are busy" "$H/held.log" && [ -e "$Q/open.json" ]'
rm "$Q/keep.jsonl"; cp "$H/whole.py" "$H/mira-runner/nexus-queue.py"; queue space set home_gib=100 -- a test > /dev/null; rm -f "$Q/space.json"

# Side by side: 32 GiB are free, each run counts for one until it ends, so two or three go together and never four.
rm -f "$Q"/done/*; echo '32.5 298' > "$H/free"; for n in 1 2 3 4 5 6; do J many$n 3; done; export NEXUS_FAST_SLOTS=4
( for _ in $(seq 60); do ls "$Q/running" | grep -c many; sleep 0.25; done > "$H/many.txt"; seen '[ "$(ls "$Q/done" | grep -c many)" = 6 ]'; queue drain ) & queue work --hours 0.02 --memory 40 > "$H/many.log"; wait
ok 'so many start together as there is room for what all of them may write' '[ "$(sort -n "$H/many.txt" | tail -1)" = 3 ] && [ "$(ls "$Q/done" | grep -c many)" = 6 ]'

# A hold by hand has an id. There is one at a time, and nobody ends or passes one that is not named.
rm -f "$Q"/done/*; echo '52 100 137 298' > "$H/free"; for n in plain forced; do J $n 0; done; J shared 0 suite release/beta-2; id() { tail -1 "$H/$1.txt"; }
queue space hold 10 -- the coordinator, hold A > "$H/A.txt"; queue space > "$H/held.txt"; queue space hold 10 -- somebody else > "$H/second.txt"; queue space open hold-of-nobody > "$H/nobody.txt"
ok 'a hold says until when and on whose word, and how to end it' 'grep -q "^STOPPED: held by hand until [0-9:]*, the disks have room: the coordinator, hold A$" "$H/held.txt" && grep -q "^$(id A) holds the queue. End it with: space open $(id A)$" "$H/held.txt"'
queue list > "$H/list-held.txt"; ok 'the list names the way past this hold, and not the one past a short disk' 'grep -q "^no job starts in any lane without .space quiet <job id> $(id A).: held by hand" "$H/list-held.txt" && ! grep -q "^no job starts.*space pass" "$H/list-held.txt"'
ok 'a second one is refused, and one that is not named stays' 'grep -q "^nothing was changed, because $(id A) holds the queue until" "$H/second.txt" && grep -q "^hold-of-nobody does not hold the queue, so nothing was changed. $(id A) holds" "$H/nobody.txt" && now | grep -q "hold A$"'
for a in 'hold 10' 'hold -- x' 'hold 0 -- x' 'hold 241 -- x' 'hold nan -- x' 'hold some -- x' 'hold 10 --'; do queue space $a > "$H/no.txt"; ok "nor one without a word, or for ever: space $a" 'grep -q "Nothing was changed" "$H/no.txt"'; done
queue space open "$(id A)" > /dev/null
for a in "" " "; do python3 -I "$H/mira-runner/nexus-queue.py" space hold 5 -- "$a" > "$H/no-word.txt" 2>&1; echo "rc=$?" >> "$H/no-word.txt"; ok "nor one whose reason is empty: '$a'" '! grep -q "^rc=0" "$H/no-word.txt" && grep -q "Nothing was changed" "$H/no-word.txt" && ! [ -e "$Q/hold.json" ] && queue space | grep -q "^jobs may start"'; done
echo '{"id": "hold-x", "until": 9999999999, "word": ""}' > "$Q/hold.json"; for a in "open hold-x" "hold 5 -- a test"; do queue space $a > "$H/half.txt"; ok "with a damaged hold it says which file to look at: space $a" 'grep -q "^nothing was changed: $Q/hold.json is not what .space hold. writes. Look at $Q/hold.json" "$H/half.txt" && grep -q "hold-x" "$Q/hold.json"'; done; rm "$Q/hold.json"
queue space hold 10 -- the coordinator, hold A > "$H/A.txt"; ok 'and a hold with a reason works after that' 'now | grep -q "hold A$"'
queue space quiet shared > "$H/quiet-no.txt"; queue space quiet shared hold-of-nobody > "$H/quiet-other.txt"; queue space quiet shared "$(id A)" > "$H/quiet.txt"
ok 'a job is let past the hold that is there, and past no other' 'grep -q "space quiet <job id> <hold id>" "$H/quiet-no.txt" && grep -q "^hold-of-nobody does not hold the queue" "$H/quiet-other.txt" && grep -q "^shared starts past $(id A), but not while a disk is short, when its turn comes" "$H/quiet.txt"'
# The shared disk gets short after the job was let past hold A. That hold ends and B begins before there is room again: A counts for nothing then.
echo '52 100 29 298' > "$H/free"; left() { ls "$Q/waiting" | tr '\n' ' '; }
( sleep 5; left > "$H/q1.txt"; queue space pass forced the coordinator, a test > /dev/null; seen '[ -e "$Q/done/forced.json" ]'
  queue space open "$(id A)" > "$H/openA.txt"; queue space hold 10 -- hold B > "$H/B.txt"; echo '52 100 137 298' > "$H/free"; sleep 5; left > "$H/q2.txt"; queue space open "$(id A)" > "$H/again.txt"
  echo '52 100 137' > "$H/free"; queue space quiet shared "$(id B)" > /dev/null; sleep 5; left > "$H/q3.txt"
  echo '52 100 137 298' > "$H/free"; seen '[ -e "$Q/done/shared.json" ]'; sleep 3; left > "$H/q4.txt"; queue space open "$(id B)" > /dev/null; seen '[ -e "$Q/done/plain.json" ]'; queue drain ) & queue work --hours 0.04 --memory 40 > "$H/quiet.log"; wait
ok 'it does not start when the shared disk is short by then, a release neither' '[ "$(cat "$H/q1.txt")" = "forced.json plain.json shared.json " ]'
ok 'nor past the next hold' '[ "$(id A)" != "$(id B)" ] && grep -q "is over$" "$H/openA.txt" && [ "$(cat "$H/q2.txt")" = "plain.json shared.json " ]'
ok 'and whoever ends the first hold once more leaves the second one alone' 'grep -q "^$(id A) does not hold the queue, so nothing was changed. $(id B) holds the queue until" "$H/again.txt"'
ok 'nor while the disks cannot be measured, and only a pass goes past everything' '[ "$(cat "$H/q3.txt")" = "plain.json shared.json " ] && [ "$(rc forced)" = 0 ]'
ok 'with room on both disks it runs while the hold goes on, and the others when that is over' '[ "$(cat "$H/q4.txt")" = "plain.json " ] && [ "$(rc shared) $(rc plain)" = "0 0" ]'
queue space hold 0.05 -- three seconds > /dev/null; now > "$H/short1.txt"; sleep 4; now > "$H/short2.txt"; ok 'a hold ends by itself' 'grep -q "three seconds" "$H/short1.txt" && ! [ -s "$H/short2.txt" ]'

# The queue lies on a disk of our own. When the way to it is lost, no command makes a second one in our home folder.
W="$(cd "$H" && pwd -P)/other-disk"; mkdir "$W" "$H/elsewhere"; queue space disk "$W" > "$H/early.txt"; mv "$Q" "$W/mira-queue"; ln -s "$W/mira-queue" "$Q"; queue space disk "$W" > "$H/named.txt"; C=$(git -C "$H/mira" rev-parse HEAD)
ok 'a disk is named once the queue lies there' 'grep -q "^nothing was changed: .*Move it to $W/mira-queue first" "$H/early.txt" && grep -q "^our folders may lie in .* and $W$" "$H/named.txt" && queue list > /dev/null'
lost() { local a; for a in list space "space set free_gib=30 -- x" "space hold 5 -- x" "add --by thread-four run $C lost -- true" ended; do python3 -I "$H/mira-runner/nexus-queue.py" $a > "$H/lost.txt" 2>&1 && return 1; grep -q '^NEXUS QUEUE LOST: ' "$H/lost.txt" || return 1; done; }
HAD="$(find "$W" | sort | shasum)"; SET="$(shasum < "$H/mira-runner/limits.json")"
rm "$Q"; ok 'when the link is gone every command says so, and none makes a queue' 'lost && ! [ -L "$Q" ] && ! [ -e "$Q" ]'
# named: neither do the commands that name a disk, whole or half, for the disk that is named already or for the one where the wrong queue lies.
named() { local a; for a in "$W" "$H" "$H/elsewhere" ""; do python3 -I "$H/mira-runner/nexus-queue.py" space disk $a > "$H/no-disk.txt" 2>&1 && return 1; grep -qi '^nothing was changed' "$H/no-disk.txt" || return 1; done; [ "$(shasum < "$H/mira-runner/limits.json")" = "$SET" ]; }
ok 'nor does the one that names the disk' 'named && ! [ -L "$Q" ] && ! [ -e "$Q" ]'
ln -s "$H/no-such-disk/mira-queue" "$Q"; ok 'nor when it leads to a disk that is gone' 'lost && named && [ -L "$Q" ] && ! [ -e "$H/no-such-disk" ]'; rm "$Q"
mkdir "$Q"; ok 'an empty folder in its place takes no job, also when somebody names our home folder as the disk' 'lost && named && [ -z "$(ls -A "$Q")" ]'
mkdir "$Q/waiting" "$Q/running" "$Q/done"; ok 'nor does half a queue' 'lost && named && [ "$(ls -A "$Q" | tr "\n" " ")" = "done running waiting " ]'; rmdir "$Q/waiting" "$Q/running" "$Q/done" "$Q"
mv "$W/mira-queue" "$W/aside"; mkdir "$W/mira-queue"; ln -s "$W/mira-queue" "$Q"; ok 'nor does an empty one at the very place where the queue has to be' 'lost && named && [ -z "$(ls -A "$W/mira-queue")" ]'; rm "$Q"; rmdir "$W/mira-queue"; mv "$W/aside" "$W/mira-queue"
ln -s "$H/elsewhere" "$Q"; ok 'nor does another folder of ours' 'lost && named && [ -z "$(ls -A "$H/elsewhere")" ]'; rm "$Q"
ln -s "$W/mira-queue" "$Q"; ok 'with the link mended all is as it was' '[ "$(find "$W" | sort | shasum)" = "$HAD" ] && queue list > /dev/null && queue space | grep -q "^jobs may start"'
rm "$Q"; mv "$W/mira-queue" "$Q"; queue space disk "$H" > "$H/home.txt"; ok 'and it can come home again' 'grep -q "^jobs may start" "$H/home.txt" && queue list > /dev/null'
mkdir -p "$H/fresh/mira-runner"; HOME="$H/fresh" queue list > /dev/null; ok 'a machine that never had a queue gets one' '[ "$(ls "$H/fresh/mira-queue" | tr "\n" " ")" = "done results running waiting " ]'

# A cleaning that fails or hangs does not harm a job, and the worker ends the one that hangs. It is a hang after 2 seconds here.
sed -i '' 's/^TIDY_LIMIT_S = 1800/TIDY_LIMIT_S = 2/' "$H/mira-runner/nexus-queue.py"; echo '200 298' > "$H/free"
printf 'import time\nprint("I hang", flush=True)\ntime.sleep(600)\n' > "$H/mira-runner/nexus-tidy.py"; J beside 14; AT=$(date +%s)
( seen '[ -e "$Q/done/beside.json" ]'; queue drain ) & queue work --hours 0.02 --memory 40 > "$H/hang.log"; wait
ok 'a cleaning that hangs is ended, and the job beside it is not touched' '[ "$(rc beside)" = 0 ] && grep -q "the cleaning, pid [0-9]*, was still at it after" "$H/hang.log" && [ $(($(date +%s) - AT)) -lt 60 ]'
echo 'raise SystemExit("no")' > "$H/mira-runner/nexus-tidy.py"; J after 1; ( seen '[ -e "$Q/done/after.json" ]'; queue drain ) & queue work --hours 0.01 --memory 40 > "$H/fails.log"; wait
ok 'nor by one that fails' '[ "$(rc after)" = 0 ]'
export HOME="$REAL_HOME"
chflags -R nouchg "$H/"; if [ "$F" = 0 ]; then rm -rf "$H"; echo "SPACE TEST PASS $T/$T"; else echo "SPACE TEST FAIL $((T - F))/$T"; exit 1; fi
