#!/bin/bash
# space.sh <nexus-queue.py>: no job starts while the disk is short, whoever filled it, and somebody is told (nexus_space.py, #1066). The
# worker runs in a throwaway home folder with stand-in scripts, and reads what is free from a file.
NEW="$1"; HERE="$(cd "$(dirname "$NEW")" && pwd)"; H="$(mktemp -d)" || exit 1; H="$(cd "$H" && pwd -P)"; REAL_HOME="$HOME"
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
def free(a, b=298): (h / 'free').write_text(f'{a} {b}')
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
s.OPEN.write_text('[[1, '); s.stays_open(); torn = s.OPEN.read_text(); s.ROOT.chmod(0o500); s.OPEN.write_text('[]'); s.stays_open(); s.ROOT.chmod(0o700); s.OPEN.unlink()
ok('and neither a damaged record nor one that cannot be written ends the worker', torn == '[[1, ')
s.SETTINGS.write_text('{"free_gib": 40}'); free(35); ok('each machine has limits of its own', '40 have to be' in s.stops())
for text in ('{"free_gib": ', '[]', '{"free_gib": "many"}'):
    s.SETTINGS.write_text(text); ok(f'nothing starts while they cannot be read: {text}', 'cannot be read' in s.stops())
    s.news(s.stops(), 0, 0, lambda row: None)
s.SETTINGS.unlink(); s.TOLD.unlink(); (h / 'free').unlink(); ok('nor while nobody can say what is free', 'cannot be read' in s.stops())
s.SIZES.unlink(); free(200); q = s.ROOT; s.ROOT = h / 'elsewhere'; ok('a machine without a queue is asked only for its free space', s.stops(up=9999) == ''); s.ROOT = q
PY
cat "$H/rule.txt" | grep '^ok\|^FAIL\|Error'; T=$((T + $(grep -c '^ok\|^FAIL' "$H/rule.txt"))); F=$((F + $(grep -c '^FAIL\|Error' "$H/rule.txt")))

# The commands.
echo '200 298' > "$H/free"; queue space tell thread-of-coordinator > "$H/tell.txt"; queue space set home_gib=100 builds_most=9 -- the coordinator, a test > "$H/set.txt"
ok 'a limit is changed with a word, and that is shown' 'grep -q "home_gib=100 builds_gib=8 builds_most=9" "$H/set.txt" && grep -q "^last changed .*: home_gib=100 builds_most=9, the coordinator, a test" "$H/set.txt" && grep -q "^told: thread-of-coordinator" "$H/set.txt"'
for a in 'set home_gib=100' 'set home_gb=100 -- x' 'set home_gib=lots -- x' 'set free_gib=-1 -- x' 'set -- x'; do queue space $a > "$H/no.txt"; ok "and not without one, or with something that is no limit: space $a" 'grep -q "^Nothing was changed" "$H/no.txt" && queue space | grep -q "home_gib=100 "'; done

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
ok 'a job can still be added, and is told that it waits' 'grep -q "^it waits like all the others until the disk has room again" "$H/add.txt" && tail -1 "$H/add.txt" | grep -q -- "-run-"'
ok 'a little over the limit is not enough to begin again' 'grep -q beta.json "$H/almost.txt" && grep -q short.json "$H/almost.txt"'
ok 'and with room all of them run' '[ "$(rc short) $(rc picture) $(rc beta) $(rc last)" = "0 0 0 0" ]'
queue ended --since 0 | grep '"type": "space"' > "$H/told.txt"
ok 'the thread that is named hears it when they stop, and when they go on' '[ "$(grep -o "\"rc\": \"[a-z]*\"" "$H/told.txt" | tr "\n" " ")" = "\"rc\": \"stop\" \"rc\": \"clear\" " ] && [ "$(grep -c "\"by\": \"thread-of-coordinator\"" "$H/told.txt")" = 2 ]'
ok 'with what is free, what runs and waits, and the largest things in our home folder' 'head -1 "$H/told.txt" | grep -q "NEXUS SPACE STOP: 20.0 of 298 GiB are free, and 30 have to be. No new job starts, 2 running finish, 0 wait. .*space pass.* Ours in GiB: [a-z.-]* [0-9]" && [ "$(python3 -I -c "import json, sys; print(max(len(json.loads(l)[\"line\"]) for l in open(sys.argv[1])))" "$H/told.txt" | tail -1)" -le 300 ]'
ok 'the cleaning ran meanwhile and measured our home folder' 'grep -q "^our home folder holds 0.0 GiB: " "$H/work.log" && [ -e "$Q/space.json" ]'

# Side by side: 32 GiB are free, each run counts for one until it ends, so two or three go together and never four.
rm -f "$Q"/done/*; echo '32.5 298' > "$H/free"; for n in 1 2 3 4 5 6; do J many$n 3; done; export NEXUS_FAST_SLOTS=4
( for _ in $(seq 60); do ls "$Q/running" | grep -c many; sleep 0.25; done > "$H/many.txt"; seen '[ "$(ls "$Q/done" | grep -c many)" = 6 ]'; queue drain ) & queue work --hours 0.02 --memory 40 > "$H/many.log"; wait
ok 'so many start together as there is room for what all of them may write' '[ "$(sort -n "$H/many.txt" | tail -1)" = 3 ] && [ "$(ls "$Q/done" | grep -c many)" = 6 ]'

# A cleaning that fails or hangs does not harm a job, and the worker ends the one that hangs. It is a hang after 2 seconds here.
sed -i '' 's/^TIDY_LIMIT_S = 1800/TIDY_LIMIT_S = 2/' "$H/mira-runner/nexus-queue.py"; echo '200 298' > "$H/free"
printf 'import time\nprint("I hang", flush=True)\ntime.sleep(600)\n' > "$H/mira-runner/nexus-tidy.py"; J beside 14; AT=$(date +%s)
( seen '[ -e "$Q/done/beside.json" ]'; queue drain ) & queue work --hours 0.02 --memory 40 > "$H/hang.log"; wait
ok 'a cleaning that hangs is ended, and the job beside it is not touched' '[ "$(rc beside)" = 0 ] && grep -q "the cleaning, pid [0-9]*, was still at it after" "$H/hang.log" && [ $(($(date +%s) - AT)) -lt 60 ]'
echo 'raise SystemExit("no")' > "$H/mira-runner/nexus-tidy.py"; J after 1; ( seen '[ -e "$Q/done/after.json" ]'; queue drain ) & queue work --hours 0.01 --memory 40 > "$H/fails.log"; wait
ok 'nor by one that fails' '[ "$(rc after)" = 0 ]'
export HOME="$REAL_HOME"
chflags -R nouchg "$H"; if [ "$F" = 0 ]; then rm -rf "$H"; echo "SPACE TEST PASS $T/$T"; else echo "scratch $H"; echo "SPACE TEST FAIL $((T - F))/$T"; exit 1; fi
