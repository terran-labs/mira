#!/bin/bash
# away.sh <nexus-queue.py>: another Mac makes captures from this line and sends them back. Two throwaway home folders
# play the two machines; a stand-in `ssh` runs its command in the first one, a stand-in `top` reads how idle the second
# is from a file. Checked: nothing starts there while it is busy, one capture at a time from 35 percent idle, none for a
# while after a slow one, and only one worker; its log says how far the idle share fell; what may not go stays; the commit and the files arrive; the result is where any other would be and says where it was made;
# the queue's own worker leaves that issue alone and counts the lent job as none of its own; a job whose Mac went
# silent comes back, and what that Mac sends afterwards changes nothing.
# And no name can make the worker there delete anything but folders it made and named itself: a capture named `..` would
# once have taken the whole home folder, on a Mac that is not ours. Short runs there have a test of their own, short.sh.
. "$(dirname "$0")/own-folder.sh"
NEW="$1"; HERE="$(cd "$(dirname "$NEW")" && pwd)"; REAL_HOME="$HOME"; N="$(mktemp -d)"; M="$(mktemp -d)"; B="$(mktemp -d)"
unset NEXUS_BUSY_LIMIT NEXUS_LOAD_LIMIT NEXUS_QUEUE_JOB
export NEXUS_NIGHT=off  # the night has its own test (night.sh)
export NEXUS_FAST_SLOTS=0 NEXUS_LOAD_FOR_TEST=5 NEXUS_AWAY_LOAD_FOR_TEST="$B/load" NEXUS_SILENT_S=12 NEXUS_AWAY_UPLOAD_S=8 NEXUS_AWAY_LOOK_S=1 NEXUS_AWAY_EMPTY_S=1 NEXUS_AWAY_USUAL_S=3.8 NEXUS_AWAY_REST_S=6 PATH="$B:$PATH"
printf '#!/bin/bash\nwhile [ "$1" = -o ]; do shift 2; done; shift\n[ ! -e "%s/cut" ] || exit 255\ncase "$*" in *"/pictures -xf -") if rm "%s/drop" 2>/dev/null; then head -c 1048576 > /dev/null; exit 255; elif [ -e "%s/slow" ]; then head -c 1048576 > /dev/null; exec sleep 60; fi ;; *" returned "*" again "*) ;; *" returned "*) [ ! -e "%s/full" ] || { echo "No space left"; exit 1; } ;; esac\ncd "%s" && HOME="%s" exec bash -c "$*"\n' "$B" "$B" "$B" "$B" "$N" "$N" > "$B/ssh"
printf '#!/bin/bash\nfor i in 1 2 3; do echo "CPU usage: 1.0%% user, 1.0%% sys, $(cat "%s/idle")%% idle"; done; sleep 0.3\n' "$B" > "$B/top"
printf '#!/bin/bash\nprintf "a\\nb\\n6 3 92 1 1 1\\n10 5 %%s 1 1 1\\n" "$(cat "%s/cores")"\n' "$B" > "$B/iostat"
printf '#!/bin/bash\necho "Now drawing from \x27$(cat "%s/power")\x27"\n' "$B" > "$B/pmset"; echo 'AC Power' > "$B/power"; echo 39 > "$B/load"; chmod +x "$B"/*
mkdir -p "$N/mira-runner" "$N/mira-queue/waiting" "$N/scripts" "$M/mira-runner"; cp "$NEW" "$HERE"/nexus_*.py "$N/mira-runner/"
# The stand-in capture proves it had the commit and the file, and writes a picture.
cat > "$M/mira-runner/nexus-capture.sh" <<'SH'
#!/bin/bash
C="$1" NAME="$2"; O="$HOME/mira-out/$NAME"; mkdir -p "$O"
git -C "$HOME/mira" cat-file -e "$C^{commit}" && echo "has the commit"
for a in "$@"; do case "$a" in *.mjs) cat "$a" > "$O/copy.txt" ;; esac; done
echo $$ >> "$HOME/started"; env | cut -d= -f1 | sort | tr '\n' ' ' > "$HOME/saw.txt"; [ "${@: -1}" != 1.5 ] || { rm -rf "$O"; ln -s "$HOME/keep" "$O"; }; sleep "${@: -1}"; echo "a picture" > "$O/look.png"; [ "${@: -1}" != 1.3 ] || dd if=/dev/zero of="$O/big.bin" bs=1048576 count=250 2>/dev/null; [ "${@: -1}" != 1.2 ] || chmod 000 "$O/look.png"; echo "NEXUS CAPTURE DONE $C rc=0 wall=1s out=$O"
SH
for s in capture run suite; do printf '#!/bin/bash\nO="$HOME/mira-out/$2"; mkdir -p "$O"; echo "a picture from here" > "$O/look.png"; echo "made here"; sleep "$(cat "%s/takes")"; while [ -e "%s/on" ]; do sleep 0.3; done; echo "NEXUS CAPTURE DONE $1 rc=0 wall=1s out=$O"\n' "$B" "$B" > "$N/mira-runner/nexus-$s.sh"; done; echo 1 > "$B/takes"
git init -q "$N/mira"; G() { git -C "$N/mira" -c user.name=t -c user.email=t@t "$@"; }
echo '{}' > "$N/mira/package-lock.json"; G add package-lock.json; G commit -q -m a; git clone -q "$N/mira" "$M/mira"; G commit -q --allow-empty -m b; C=$(G rev-parse HEAD); G update-ref refs/remotes/origin/feat/900 "$C"
mkdir -p "$M/mira-nm/$(shasum -a 256 "$N/mira/package-lock.json" | cut -c1-16)"
echo 'console.log("look 900")' > "$N/scripts/look.mjs"; echo 'open("/Volumes/x/y")' > "$N/scripts/far.mjs"
Q() { HOME="$N" python3 -I "$NEW" "$@" 2>/dev/null | grep -v -i 'safe-chain\|npm install'; }
Q add --here capture "$C" 901-stays -- 1 > /dev/null; Q add capture "$C" 902-cost -- 1 > /dev/null; Q add capture "$C" 903-far --with "$N/scripts/far.mjs" -- 1 > /dev/null; Q add run "$C" 904-run -- 1 > /dev/null
O=$(Q add capture "$C" 905-other -- 5 | tail -1); sleep 0.1
A=$(Q add capture "$C" 900-one --with "$N/scripts/look.mjs" -- 4 | tail -1); sleep 0.1; A2=$(Q add capture "$C" 900-two -- 5 | tail -1)
# Names that are not one plain folder: refused by add, and never deleted by the worker when they reach it another way.
mkdir -p "$N/keep" "$N/mira-out" "$M/keep/deep" "$M/mira-out/911-mine"; echo safe | tee "$M/keep/deep/file" > "$M/mira-out/911-mine/file"; ln -s "$N/keep" "$N/mira-out/910-link"; ln -s "$M/keep" "$M/mira-out/910-link"; mkdir -p "$M/mira-lent" "$M/mira-out/1224-130000-1"; ln -s "$M/keep" "$M/mira-lent/1224-130000-9"
for name in .. . / '' "$N/keep" ../keep 909/../.. 910-link '909 b' .909 "909
b"; do HOME="$N" python3 -I "$NEW" add capture "$C" "$name" -- 1 > /dev/null 2> "$N/said.txt" && echo "added [$name]"; grep -q 'cannot be a name' "$N/said.txt" && echo refused; done > "$N/names.txt"
HOME="$N" python3 -I "$NEW" drop ../done/x > /dev/null 2>&1 && echo dropped >> "$N/names.txt"
HOME="$M" python3 -I - "$HERE/nexus-away.py" "$M/keep" > "$M/names.txt" 2>&1 <<'PY'
import importlib.util, sys
spec = importlib.util.spec_from_file_location('away', sys.argv[1]); away = importlib.util.module_from_spec(spec); spec.loader.exec_module(away)
away.PLACE.mkdir(exist_ok=True)
# It only writes down what it would delete: with the guard broken this test must not become the accident.
away.shutil.rmtree = lambda path, **_: print('WOULD DELETE', path)
away.Path.unlink = lambda path, **_: print('WOULD DELETE', path)
away.time.strftime = lambda *_: '1224-130000'
for mark in ('..', '.', '/', '', None, sys.argv[2], '../keep', '909/../..', '911-mine', '910-link', '1224-130000-1/../..', '1224-130000-9', '1224-130000-1\n'):
    away.clean(mark)  # the last but one has the right shape and is a link to somewhere else
for name in ('..', '.', '/', '', sys.argv[2], '../keep', '909/../..', '909 b'):
    for job in ({'id': '1', 'args': ['c', name, '--', '1']}, {'id': name, 'args': ['c', '909-ok', '--', '1']}):
        try:
            away.prepare({**job, 'type': 'capture', 'commits': []}, '1224-130000-7')
            print('PREPARED', job)
        except ValueError:
            print('refused')
print('lanes', *(away.fits(['captures', 'runs'], live, seen) for live, seen in ((0, 34), (0, 35), (0, 39), (0, 40), (1, 59), (1, 60), (2, 100))))
# Whose is a process? Rows are (parent, group, when it began, KiB, percent, state). The job was started as 100.
def own(collected, seen, **rows):
    job = away.Job.__new__(away.Job); job.seen = dict(seen); job.child = type('Child', (), {'pid': 100, 'returncode': 0 if collected else None})
    away.processes = lambda: {int(p[1:]): (*row, 0, 0, 'S') for p, row in rows.items()}
    return sorted(job.own())
print('own', own(False, {}, p100=(9, 100, 'a'), p101=(100, 100, 'a'), p102=(101, 102, 'a'), p103=(1, 102, 'b'), p200=(1, 200, 'a')),  # below it, and left in a group of one of its own
      own(False, {}, p100=(9, 100, 'a'), p104=(1, 100, 'b')),  # left in its group and never seen, and it is not collected yet
      own(True, {100: 'a', 102: 'a'}, p102=(1, 102, 'z'), p105=(1, 100, 'z'), p106=(1, 102, 'z')),  # the numbers it had are the owner's now
      own(True, {100: 'a', 101: 'a'}, p101=(1, 100, 'a'), p107=(1, 100, 'b')))  # one that was seen still holds the group's number
print('made', away.new_mark())  # the first one is there already, and is not this job's
PY
has() { ls "$N/mira-queue/$1" 2>/dev/null | grep -c "$2"; }
until_() { local n=0; until eval "$1" || [ $n -gt 200 ]; do sleep 0.3; n=$((n + 1)); done; }
# What the other Mac does shows in `list` a moment later, on a busy machine a good moment. The look at what runs comes after that.
says() { until_ "Q list | grep -q '$1'"; }
# The cores here fill up. The next step waits until the worker has seen it: before that it would take the job itself.
full() { local n; n=$(grep -c "cores are busy" "$N/work.log"); echo 5 > "$B/cores"; until_ "[ \"\$(grep -c 'cores are busy' '$N/work.log')\" -gt $n ]"; }
echo 5 > "$B/cores"; echo 20 > "$B/idle"
HOME="$N" python3 -I "$NEW" work --hours 0.5 --memory 40 > "$N/work.log" 2>&1 & W=$!
HOME="$M" GITHUB_TOKEN=secret NEXUS_TOKEN=secret python3 -I "$HERE/nexus-away.py" m5 --take captures --hours 1 > "$M/away.log" 2>&1 & AWAY=$!
( while kill -0 "$AWAY"; do ps -o rss= -p "$AWAY"; sleep 0.2; done ) > "$M/rss.txt" 2>/dev/null &
sleep 4; HOME="$M" python3 -I "$HERE/nexus-away.py" m5 --take captures > "$M/second.txt" 2>&1; echo "rc=$?" >> "$M/second.txt"; says 'percent idle'; Q list > "$N/list-busy.txt"; touch "$M/mira-lent/timing"; echo 95 > "$B/idle"; sleep 3; ls "$N/mira-queue/running" > "$N/running-busy.txt"
echo 'Battery Power' > "$B/power"; rm "$M/mira-lent/timing"; sleep 4; says 'on battery power'; ls "$N/mira-queue/running" > "$N/running-battery.txt"; Q list > "$N/list-battery.txt"
echo 41 > "$B/load"; echo 'AC Power' > "$B/power"; sleep 4; says 'it is 41'; ls "$N/mira-queue/running" > "$N/running-load.txt"; Q list > "$N/list-load.txt"
echo 20 > "$B/idle"; sleep 2; echo 39 > "$B/load"; Q away add 900 > /dev/null; sleep 1.5
echo 36 > "$B/idle"; until_ '[ "$(has running "$A")" = 1 ]'; sleep 1.5; Q list > "$N/list-one.txt"; wc -l < "$M/started" > "$N/started-one.txt"
# The other Mac gets busy and the cores here clear: the worker starts the rest and leaves 900-two for the other Mac.
echo 20 > "$B/idle"; echo 90 > "$B/cores"; until_ '[ "$(has done "$O")" = 1 ]'; sleep 3; has waiting "$A2" > "$N/left.txt"
echo 45 > "$B/idle"; until_ '[ "$(has done "$A2")" = 1 ]'; echo 85 > "$B/idle"
full; T1=$(Q add capture "$C" 906-a -- 8 | tail -1); until_ 'grep -q "906-a started" "$M/away.log"'; echo 15 > "$B/idle"; sleep 4; echo 85 > "$B/idle"; T2=$(Q add capture "$C" 906-b -- 4 | tail -1)
until_ '[ "$(has done "$T2")" = 1 ]'
# A folder of that name is there already: the job has one of its own there, and that folder stays as it was.
D=$(Q add capture "$C" 911-mine -- 1 | tail -1); until_ '[ "$(has done "$D")" = 1 ]'
# A commit with a new lockfile: nothing is installed there, the job comes back. And a job that puts a link where its folder was.
echo '{"new": 1}' > "$N/mira/package-lock.json"; G commit -q -a -m c; C2=$(G rev-parse HEAD); P=$(Q add --base capture "$C2" 913-packages -- 1 | tail -1); until_ 'grep -q "are not installed here" "$M/away.log"'
Y=$(Q add capture "$C" 914-link -- 1.5 | tail -1); until_ 'grep -q "goes back, nothing sent" "$M/away.log"'
# One whose pictures cannot be read: half a folder must not pass for a whole one.
U=$(Q add capture "$C" 915-unread -- 1.2 | tail -1); until_ 'grep -q "could not be packed" "$M/away.log"'
echo 90 > "$B/cores"; until_ '[ "$(has done "$P")$(has done "$Y")$(has done "$U")" = 111 ]'
# Captures for the other Mac alone. It is busy and the cores here are free, and still this machine does not start one. They
# are free only once both adds are through: on a busy machine the worker here took the first one before the second came.
echo 20 > "$B/idle"; sleep 2; full; X0=$(Q add capture "$C" 917-only -- 1 | tail -1); X=$(Q add --away capture "$C" 917-only -- 1 | tail -1); [ "$X0" = "$X" ] && echo same > "$N/only-same.txt"; echo 90 > "$B/cores"; H=$(Q add --here capture "$C" 917-here -- 1 | tail -1); until_ '[ "$(has done "$H")" = 1 ]'; sleep 2.5; has waiting "$X" > "$N/only.txt"; Q list > "$N/list-only.txt"
HOME="$N" python3 -I "$NEW" add --away capture "$C" 917-fps -- 1 > /dev/null 2> "$N/only-said.txt"; echo "rc=$?" >> "$N/only-said.txt"; echo 85 > "$B/idle"; until_ '[ "$(has done "$X")" = 1 ]'
# One it cannot make goes there three times and ends. And one with 250 MB of pictures, which never pass through a script's memory.
Z=$(Q add --away --base capture "$C2" 918-never -- 1 | tail -1); until_ '[ "$(has done "$Z")" = 1 ]'; Q wait "$Z" > "$N/never.txt"
V=$(Q add --away capture "$C" 916-big -- 1.3 | tail -1); until_ '[ "$(has done "$V")" = 1 ]'
# The same once more, and the connection breaks after the first megabyte: nothing is wrong with the pictures, so they are sent again.
touch "$B/drop"; V2=$(Q add --away capture "$C" 919-broken -- 1.3 | tail -1); until_ '[ "$(has done "$V2")" = 1 ]'; [ -e "$B/drop" ] || echo used > "$N/drop.txt"
# A line too slow for the pictures: every upload is cut off at its time limit. After three the job goes back and is made
# again. The three together take twice as long as Nexus waits for a word, and it does not take the job for lost.
touch "$B/slow"; V3=$(Q add --away capture "$C" 920-slow -- 1.3 | tail -1); until_ "grep -q '$V3 goes back' '$M/away.log'"; rm "$B/slow"; until_ '[ "$(has done "$V3")" = 1 ]'
# And Nexus is there and cannot take the result, with a full disk say: that ends after three tries too.
touch "$B/full"; V4=$(Q add --away capture "$C" 921-full -- 1 | tail -1); until_ "grep -q '$V4 goes back' '$M/away.log'"; rm "$B/full"; until_ '[ "$(has done "$V4")" = 1 ]'; full
# Nexus cannot be reached when a job ends there: the result waits and arrives afterwards.
K=$(Q add capture "$C" 908-cut -- 2 | tail -1); until_ 'grep -q "908-cut started" "$M/away.log"'; touch "$B/cut"; sleep 4; has done "$K" > "$N/cut.txt"; rm "$B/cut"; until_ '[ "$(has done "$K")" = 1 ]'
# The other Mac sleeps through the end of a job, as a laptop with its lid closed does. Nexus takes the job back and is in
# the middle of it when the other Mac wakes up and sends what it made. It goes on until that word has come, however long a busy machine takes for it.
S=$(Q add capture "$C" 912-late -- 2 | tail -1); until_ 'grep -q "912-late started" "$M/away.log"'; kill -STOP "$AWAY"; until_ '[ "$(has waiting "$S")" = 1 ]'
touch "$B/on"; echo 90 > "$B/cores"; until_ '[ "$(has running "$S")" = 1 ]'; sleep 1; kill -CONT "$AWAY"; until_ 'grep -q "$S is not lent to this Mac any more" "$M/away.log"'
has running "$S" > "$N/late.txt"; grep -c "$S is not lent to this Mac any more" "$M/away.log" > "$N/late-said.txt"; rm "$B/on"  # let go even when that word never came: the check below says so
 until_ '[ "$(has done "$S")" = 1 ]'
full; ls "$N/mira-queue/back" > "$N/back.txt"
# The other Mac dies in the middle of a job.
L=$(Q add capture "$C" 907-lost -- 6 | tail -1); until_ 'grep -q "907-lost started" "$M/away.log"'; kill -9 "$AWAY"; wait "$AWAY" 2>/dev/null
until_ '[ "$(has waiting "$L")" = 1 ]'; Q list > "$N/list-lost.txt"; echo 90 > "$B/cores"; until_ '[ "$(has done "$L")" = 1 ]'
Q drain; wait $W; Q wait "$A" > "$N/told.txt"; tar -tzf "$N/mira-queue/results/$A.tgz" > "$N/tgz.txt"
echo "== the other Mac"; cat "$M/away.log"; echo "== the worker here"; cut -c1-150 "$N/work.log"; echo "== lists"; grep -hE '^(running|M5)' "$N"/list-*.txt; echo "== told"; cat "$N/told.txt"; echo "== checks"
python3 -I - "$N" "$M" "$A" "$A2" "$O" "$T1" "$T2" "$L" "$K" "$S" "$P" "$Y" "$U" <<'PY'
import json, os, re, sys
from pathlib import Path
n, m = Path(sys.argv[1]), Path(sys.argv[2]); a, a2, other, t1, t2, lost, cut, late, packages, link, unread = sys.argv[3:]
read = lambda p: Path(p).read_text()
done = {p.stem: json.loads(p.read_text()) for p in (n / 'mira-queue/done').glob('*.json')}
name = {j['name']: j for j in done.values()}
away, work = read(m / 'away.log'), read(n / 'work.log')
names, there = read(n / 'names.txt').split('\n'), read(m / 'names.txt').split('\n')
rested = re.search(r'906-a ended [^\n]*\n(?:[^\n]*\n)*?[^\n]*no capture before ([\d:]+)[^\n]*\n(?:[^\n]*\n)*?\[away ([\d:]+)\] \S+ 906-b started', away)
checks = {
    'a name that is not one plain folder is refused by add, a link too, and so is an id that is a path': names.count('refused') == 11 and len([x for x in names if x]) == 11,
    'the worker there refuses it as well and deletes nothing': there.count('refused') == 16 and sum('nothing deleted: ' in x for x in there) == 13 and 'made 1224-130000-2' in there and not any(w in x for x in there for w in ('PREPARED', 'Traceback', 'WOULD DELETE')),
    'nor does a job fill or delete a folder that was there before it': [p.name for p in (m / 'mira-out/911-mine').iterdir()] == ['file'] and read(m / 'mira-out/911-mine/file').strip() == 'safe' and name['911-mine'].get('host') == 'm5' and (n / 'mira-out/911-mine/look.png').exists(),
    'nothing goes while the other Mac is busy or measures time, and list says why': read(n / 'running-busy.txt').strip() == '' and 'M5: 0 running, 20 percent idle, the next one starts at 35' in read(n / 'list-busy.txt'),
    'nothing goes while the other Mac runs on its battery': read(n / 'running-battery.txt').strip() == '' and 'nothing starts on battery power' in read(n / 'list-battery.txt'),
    'nor above its load limit, however idle it is': read(n / 'running-load.txt').strip() == '' and 'nothing starts while the load is above 40, it is 41' in read(n / 'list-load.txt'),
    'a short run still needs 40 percent where a capture needs 35': "lanes [] ['captures'] ['captures'] ['captures', 'runs'] [] ['runs'] []" in there,
    'its log says how far the idle share fell while it ran, and what it used itself': re.search(r'906-a ended .*; idle fell to 15 percent while it ran, and its own processes used at most \d+ percent', away) is not None,
    'after a slow capture there is a rest before the next': rested is not None and rested[2] >= rested[1],
    'an issue on the away list goes first, though another waits longer': name['905-other']['added'] < done[a]['added'] and '900-one started' in away and '905-other' not in away,
    'one capture at a time from 35 percent idle': read(n / 'started-one.txt').strip() == '1' and re.search(rf'running  {re.escape(a)} .*on the M5', read(n / 'list-one.txt')) is not None,
    'and never two, however idle it is': re.findall(r'906-[ab] (?:started|ended)', away) == ['906-a started', '906-a ended', '906-b started', '906-b ended'],
    'a second worker ends at once and names the first': 'one runs already, pid ' in read(m / 'second.txt') and 'rc=1' in read(m / 'second.txt'),
    'a job for here, one that measures, one that reads this folder and a run stay here': all('host' not in name[k] and name[k]['rc'] == 0 for k in ('901-stays', '902-cost', '903-far', '904-run')),
    'it stays with one issue: its captures wait for it while the rest start here': done[a].get('host') == done[a2].get('host') == 'm5' and read(n / 'left.txt').strip() == '1' and 'host' not in done[other] and '905-other started' in work,
    'the lent job had its commit and its file': 'has the commit' in read(n / f'mira-queue/results/{a}.log') and read(n / 'mira-out/900-one/copy.txt').strip() == 'console.log("look 900")',
    'its result is where any other would be, pictures included': done[a]['rc'] == 0 and 'NEXUS CAPTURE DONE' in read(n / 'told.txt') and 'out/look.png' in read(n / 'tgz.txt'),
    'and says where it was made': 'made on the M5 and not on Nexus' in read(n / 'told.txt') and f'out={n}/mira-out/900-one' in read(n / 'told.txt'),
    'nothing is left on the other Mac but the job it died in, the one with the link, the one that could not be packed and the two that did not get through': all(len([p for p in (m / f).iterdir() if re.fullmatch(r'\d{4}-\d{6}-\d+', p.name) and not p.name.startswith('1224-130000-')]) == 5 for f in ('mira-lent', 'mira-out')),
    'a result waits there while Nexus cannot be reached': read(n / 'cut.txt').strip() == '0' and done.get(cut, {}).get('host') == 'm5' and done[cut]['rc'] == 0,
    'a capture for another Mac alone waits for it, though this machine is free and makes others': read(n / 'only.txt').strip() == '1' and 'host' not in name['917-here'] and name['917-only'].get('host') == 'm5' and name['917-only']['rc'] == 0 and 'only on another Mac  917-only' in read(n / 'list-only.txt'),
    'also when it was waiting already, without --away': read(n / 'only-same.txt').strip() == 'same',
    'and one that measures time cannot be added so': 'nothing was added' in read(n / 'only-said.txt') and 'rc=1' in read(n / 'only-said.txt') and '917-fps' not in name,
    'nor does one that cannot be made there go round for ever': name['918-never']['rc'] == 'undone' and 'came back from the M5 3 times' in read(n / 'never.txt') and away.count('918-never') == 0 and away.count(name['918-never']['id'] + ' goes back') == 3,
    '250 MB of pictures arrive whole and never pass through the memory of the worker': (n / 'mira-out/916-big/big.bin').stat().st_size == 250 << 20 and name['916-big'].get('host') == 'm5' and 0 < max(map(int, read(m / 'rss.txt').split())) < 100 << 10,
    'a connection that breaks halfway costs nothing: the pictures are sent again, and nobody makes them twice': read(n / 'drop.txt').strip() == 'used' and name['919-broken']['rc'] == 0 and name['919-broken'].get('host') == 'm5'
        and 'tries' not in name['919-broken'] and name['919-broken']['id'] + ' goes back' not in away and away.count('919-broken started') == 1 and (n / 'mira-out/919-broken/big.bin').stat().st_size == 250 << 20,
    'its log says so once, not at every try': away.count(name['919-broken']['id'] + ': no connection to Nexus') == 1 and away.count(done[cut]['id'] + ': no connection to Nexus') == 1,
    'an upload that is cut off three times ends the sending: the job goes back, and the pictures stay there': [away.count(f"{name['920-slow']['id']}: its result did not arrive (cut off at its time limit), try {i} of 3") for i in (1, 2, 3, 4)] == [1, 1, 1, 0]
        and away.count(name['920-slow']['id'] + ' goes back and its pictures stay in ') == 1 and away.count('920-slow started') == 2 and name['920-slow']['rc'] == 0 and name['920-slow']['tries'] == 1 and name['920-slow']['id'] + ' was lost' not in work
        and len(list((m / 'mira-out').glob('*/big.bin'))) == 1 and (n / 'mira-out/920-slow/big.bin').stat().st_size == 250 << 20,
    'and so does a result that Nexus cannot take': [away.count(f"{name['921-full']['id']}: its result did not arrive (exit 1, No space left), try {i} of 3") for i in (1, 2, 3, 4)] == [1, 1, 1, 0]
        and away.count('921-full started') == 2 and name['921-full']['rc'] == 0 and name['921-full']['tries'] == 1,
    'nothing is installed there: a commit with a new lockfile comes back': '913-packages' not in ''.join(re.findall(r'.* started, pid', away)) and 'host' not in done[packages] and done[packages]['rc'] == 0 and len(list((m / 'mira-nm').iterdir())) == 1,
    'one whose pictures cannot be packed comes back, and what it made there stays': 'host' not in done[unread] and done[unread]['rc'] == 0 and read(n / 'mira-out/915-unread/look.png') == 'a picture from here\n'
        and len([p for p in (m / 'mira-out').glob('*/look.png') if not os.access(p, os.R_OK)]) == 1,
    'a process is a job\'s only when that can be proved, never by a number it once had': 'own [100, 101, 102, 103] [100, 104] [] [101, 107]' in there,
    'a job there knows that it was lent': 'NEXUS_LENT' in read(m / 'saw.txt'),
    'a job there sees no token of the account': 'PATH' in read(m / 'saw.txt') and 'NEXUS_QUEUE_JOB' in read(m / 'saw.txt') and 'TOKEN' not in read(m / 'saw.txt'),
    'one that puts a link where its folder was comes back, and the place it points to is untouched': 'host' not in done[link] and done[link]['rc'] == 0 and read(m / 'keep/deep/file').strip() == 'safe',
    'a result that comes too late is dropped, and the log and the pictures made here stay as they are': read(n / 'late.txt').strip() == '1' and read(n / 'late-said.txt').strip() == '1' and done.get(late, {}).get('rc') == 0 and 'host' not in done[late]
        and 'made here' in read(n / f'mira-queue/results/{late}.log') and 'has the commit' not in read(n / f'mira-queue/results/{late}.log') and read(n / 'mira-out/912-late/look.png') == 'a picture from here\n',
    'and leaves nothing behind': read(n / 'back.txt').strip() == '' and not list((n / 'mira-queue/back').glob('*')),
    'a job whose Mac went silent comes back and is made here': 'was lost from the M5 and waits here again' in work and done.get(lost, {}).get('rc') == 0 and 'host' not in done[lost] and done[lost].get('here') is True,
}
for k, ok in checks.items():
    print('ok  ' if ok else 'FAIL', k)
print('AWAY TEST', 'PASS' if all(checks.values()) else 'FAIL', f'{sum(checks.values())}/{len(checks)}')
sys.exit(not all(checks.values()))
PY
RC=$?; export HOME="$REAL_HOME"
exit $RC
