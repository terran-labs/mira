#!/bin/bash
# night.sh <nexus-queue.py>: long measurements wait for the night. By day a cost run, a film that asks for more than 20
# minutes, a sweep that does and a job added with --night stay in the line, whatever their mark, while the rest and the
# release operator's own cost run start; another Mac does not get them either. At night they go right behind a release,
# as long as their limit ends before the night does. In a throwaway home folder with stand-in scripts, with the hours
# given by hand: 0-0 is never night, and 0-30 always is, with six hours left even just before midnight.
. "$(dirname "$0")/own-folder.sh"
NEW="$1"; H="$(mktemp -d)"; REAL_HOME="$HOME"
export NEXUS_FAST_SLOTS=0 NEXUS_LOAD_FOR_TEST=5 NEXUS_BUSY_LIMIT=1000 HOME="$H" PATH="$H/bin:$PATH"; unset NEXUS_NIGHT NEXUS_LOAD_LIMIT
mkdir -p "$H/bin" "$H/mira-runner" "$H/mira-queue/waiting"; ln -s "$REAL_HOME/mira" "$H/mira"
printf '#!/bin/bash\nprintf "a\\nb\\n6 3 92 1 1 1\\n10 5 85 1 1 1\\n"\n' > "$H/bin/iostat"; chmod +x "$H/bin/iostat"
for s in suite capture run cost; do printf '#!/bin/bash\nsleep 1; echo "NEXUS CAPTURE DONE x rc=0 wall=1s"\n' > "$H/mira-runner/nexus-$s.sh"; done
printf '#!/bin/bash\necho "[alone 00:00:00] nothing else of ours is running, load 5.0"; sleep 1; echo "NEXUS COST rc=0 out=/none"\n' > "$H/mira-runner/nexus-cost.sh"
N=$(date +%s); D="$H/mira-queue/done"; W="$H/mira-queue/waiting"
# J <id> <type> <minutes ago> <limit> <command> [<more of the record>]
J() { echo "{\"id\":\"$1\",\"kind\":\"v2\",\"type\":\"$2\",\"branch\":\"b\",\"issues\":[],\"name\":\"$1\",\"args\":[\"x\",\"$1\",\"--limit\",\"$4\",\"--\",\"$5\"],\"added\":$((N - $3 * 60))${6:+,$6}}" > "$W/.$1"; mv "$W/.$1" "$W/$1.json"; }
Q() { python3 -I "$NEW" "$@" 2>&1 | grep -v -i 'safe-chain\|npm install'; }
gone() { local n=0; until [ -e "$D/$1.json" ] || [ $n -gt 80 ]; do sleep 0.5; n=$((n + 1)); done; }
echo operator-thread > "$H/mira-queue/operator"
fill() { J a-cost cost 60 900 x '"aside_since":1'; J a-film film 58 1800 'node cinema.mjs'; J a-sweep capture 56 2400 'node tools/wave-sweep.mjs'; J a-flag run 54 60 'node a.mjs' '"night":true'; J a-marked cost 52 900 x '"next":true'; }
fill; J b-film film 9 1200 'node cinema.mjs'; J b-long capture 8 2400 'node tools/stone-bench-shots.mjs'; J b-sweep run 7 600 'node tools/wave-sweep.mjs'; J b-op cost 6 900 x '"by":"operator-thread"'
# While the worker looks up a branch for this one, just before it starts it, somebody sends it to the other Mac.
J c-moved capture 5 600 'node tools/look.mjs'
cat > "$H/bin/git" <<S
#!/bin/bash
if [ "\$3" = for-each-ref ] && [ -e "$W/c-moved.json" ] && ! [ -e "$H/told" ]; then
  sed 's/"id"/"away": true,"id"/' "$W/c-moved.json" > "$H/new" && mv "$H/new" "$W/c-moved.json" && touch "$H/told"
fi
exec /usr/bin/git "\$@"
S
chmod +x "$H/bin/git"
export NEXUS_NIGHT=0-0
Q list > "$H/day.txt"
( gone b-film; gone b-long; gone b-sweep; gone b-op; sleep 3; Q drain ) > /dev/null &
Q work --hours 0.03 --memory 40 > "$H/day.log"; wait
ls "$D" > "$H/day-done.txt"; ls "$W" | grep -v c-moved > "$H/day-waits.txt"
cp "$W/a-cost.json" "$H/held-cost.txt"; mv "$W/c-moved.json" "$H/moved.txt"; rm "$H/bin/git"
Q lend m5 capture > "$H/lent.txt"
# A night with ten minutes left: the job that asks for a minute starts, those that ask for more wait for the next one.
export NEXUS_NIGHT="0-$(python3 -I -c 'from datetime import datetime; from zoneinfo import ZoneInfo; n = datetime.now(ZoneInfo("America/Los_Angeles")); print(n.hour + n.minute / 60 + n.second / 3600 + 1 / 6)')"
rm "$W/a-cost.json" "$W/a-marked.json"
( gone a-flag; sleep 3; Q drain ) > /dev/null &
Q work --hours 0.03 --memory 40 > "$H/late.log"; wait
ls "$W" > "$H/late-waits.txt"; J a-tired capture 5 900 'node a.mjs' "\"alone\":true,\"aside_since\":$(date +%s)"; Q list > "$H/late.txt"; rm "$W/a-tired.json"
# A cost run on a box above its core count stands aside for as long as the night lasts, whatever the limit by day, and says
# so when it ran. When the night ends it is UNMEASURED; the one that stood aside by day has a night before it.
export NEXUS_NIGHT=0-30; echo 9999 > "$H/load"; rm -f "$W"/*.json; J n-calm cost 9 900 x; J n-hour cost 8 900 x '"by":"operator-thread"'
( gone n-hour; sleep 2; cp "$W/n-calm.json" "$H/n-aside.txt"; echo 5 > "$H/load"; gone n-calm; Q drain ) > /dev/null &
NEXUS_HOLD_S=0 NEXUS_LOAD_FOR_TEST="$H/load" NEXUS_LOAD_LIMIT=100000 NEXUS_ASIDE_RETRY_S=1 NEXUS_ASIDE_LIMIT_S=4 Q work --hours 0.03 --memory 40 > "$H/calm.log"; wait
E=$(python3 -I -c 'from datetime import datetime; from zoneinfo import ZoneInfo; import time; n = datetime.now(ZoneInfo("America/Los_Angeles")); print(int(time.time()) - 60, n.hour + n.minute / 60 + n.second / 3600 - 1 / 60)'); export NEXUS_NIGHT="0-${E#* }"
J n-dawn cost 9 900 x "\"aside_since\":$((${E% *} - 1))"; J n-noon cost 8 900 x "\"aside_since\":$((${E% *} + 30))"
( gone n-dawn; sleep 3; Q drain ) > /dev/null &
Q work --hours 0.03 --memory 40 > "$H/dawn.log"; wait; cp "$W/n-noon.json" "$H/noon.txt"; rm -f "$W/n-noon.json"
cp "$D/n-calm.json" "$H/n-calm.txt"; for i in n-calm n-hour n-dawn; do tail -2 "$H/mira-queue/results/$i.txt"; done > "$H/n-said.txt"; rm -f "$D"/n-*.json
# A capture that measures in a scene of its own has the box to itself, though two captures would start together.
export NEXUS_NIGHT=0-0; J s-alone capture 9 600 'node tools/grove.mjs' '"alone":true'; J s-one capture 8 600 'node a.mjs'; J s-two capture 7 600 'node b.mjs'; Q list > "$H/alone.txt"
export NEXUS_NIGHT=0-30; ( gone s-two; gone s-one; Q drain ) > /dev/null &
Q work --hours 0.03 --memory 40 > "$H/alone.log"; wait; tail -2 "$H/mira-queue/results/s-alone.txt" > "$H/s-said.txt"; rm -f "$D"/s-*.json
# At night: the long ones first, though an older job of the day waits as well, and a release before them.
export NEXUS_NIGHT=0-30
rm -f "$D"/a-*.json; fill; J z-old capture 80 600 'node tools/look.mjs'; J y-aged capture 300 600 'node tools/look.mjs'; J z-release capture 1 600 'node tools/look.mjs' '"first":true'
( for i in a-cost a-film a-sweep a-flag a-marked y-aged z-old z-release; do gone $i; done; Q drain ) > /dev/null &
Q work --hours 0.05 --memory 6 > "$H/night.log"; wait
# What `add` says. The commit is one Nexus has.
C=$(git -C "$H/mira" rev-parse HEAD); export NEXUS_NIGHT=0-0
Q add --by t --night run $C sums -- 'node sums.mjs' > "$H/add1.txt"; Q add --by t capture $C tide-sweep --limit 2000 -- 'node tide.mjs' > "$H/add2.txt"; Q add --by t capture $C look --limit 2000 -- 'node look.mjs' > "$H/add3.txt"
Q add --by t --night suite $C > "$H/add4.txt"; Q add --by t --alone run $C grove -- 'node grove.mjs' > "$H/add5.txt"; grep -l '"alone": true' "$W"/*.json 2>/dev/null | wc -l >> "$H/add5.txt"
# One a night: the second is refused, unless it takes the first one's place, comes from the operator, or the coordinator allows it.
{ Q add --by u --alone run $C moor -- 'node moor.mjs'; A1=$(tail -2 "$H/add5.txt" | head -1); Q add --by t --alone --replaces "$A1" run $C grove-two -- 'node grove2.mjs'; } > "$H/add6.txt"
{ Q add --by operator-thread --alone run $C mine -- 'node mine.mjs'; NEXUS_ALONE_MOST=2 Q add --by u --alone run $C moor -- 'node moor.mjs'; } > "$H/add7.txt"
cut -c1-170 "$H/day.log" "$H/late.log" "$H/night.log"; echo "== list by day"; cut -c1-150 "$H/day.txt"
python3 -I - "$H" <<'PY'
import json, re, sys
from pathlib import Path
h = Path(sys.argv[1])
t = lambda f: (h / f).read_text()
started = lambda f: re.findall(r'\] (\S+) \S* ?started', t(f))
night = started('night.log')
add = [t(f'add{n}.txt') for n in (1, 2, 3, 4, 5, 6, 7)]
checks = {
    'by day the five long ones wait, one of them marked `next` as well': t('day-waits.txt').split() == [f'a-{n}.json' for n in ('cost', 'film', 'flag', 'marked', 'sweep')],
    'and the rest runs: a film of 20 minutes, a long capture that measures nothing, a short sweep, the operator\'s cost run': t('day-done.txt').split() == [f'b-{n}.json' for n in ('film', 'long', 'op', 'sweep')],
    'the list says which wait for midnight, and how many': len(re.findall(r'waits for midnight', t('day.txt'))) == 5 and '. 5 of them wait for midnight' in t('day.txt'),
    'a cost run that is held begins its hour of standing aside anew': 'aside_since' not in t('held-cost.txt') and 'a-cost' in t('held-cost.txt'),
    'a record that changes just before its job starts is not written over: that job waits for the other Mac': (h / 'told').exists() and '"away": true' in t('moved.txt') and 'c-moved' not in t('day-done.txt') and 'c-moved' not in started('day.log'),
    'another Mac does not get them by day': '{' not in t('lent.txt'),
    'with ten minutes left only what asks for less starts': started('late.log') == ['a-flag'] and t('late-waits.txt').split() == ['a-film.json', 'a-sweep.json'] and 'waits for the next midnight' in t('late.txt'),
    'at night a release goes first, then the long ones in their order, those that run alone before the others, then the jobs of the day, the oldest too': night == ['z-release', 'a-cost', 'a-marked', 'a-film', 'a-sweep', 'a-flag', 'y-aged', 'z-old'],
    'the list says of one that stood aside tonight that it will not wait for the next night': bool(re.search(r'a-tired .*ends UNMEASURED with the night', t('late.txt'))),
    'one --alone job a night, unless it takes the place of the first, is the operator\'s, or is allowed': 'nothing was added' in add[5].splitlines()[0] and '-run-' in add[5].splitlines()[-1] and 'nothing was added' not in add[6] and add[6].count('-run-') == 2,
    'a cost run stands aside past the hour while the night lasts, and its line says how long and at what load it ran': 'aside_since' in t('n-aside.txt') and json.loads(t('n-calm.txt'))['aside_s'] >= 4 and bool(re.search(r'before=5\.0 after=5\.0 cores=\d+ aside=\d+min: measured', t('n-said.txt'))),
    'the operator\'s has its hour, by day and at night': bool(re.search(r'stood aside for 0 minutes and no moment .*UNMEASURED', t('n-said.txt'))),
    'one that no quiet stretch came for is UNMEASURED when the night ends': bool(re.search(r'until the night ended, .*UNMEASURED', t('n-said.txt'))) and 'n-dawn' not in started('dawn.log'),
    'one that stood aside by day waits for the next night': 'aside_since' not in t('noon.txt') and 'n-noon' in t('noon.txt'),
    'a capture added with --alone waits for the night as well': bool(re.search(r's-alone .*waits for midnight, alone', t('alone.txt'))) and len(re.findall('waits for midnight', t('alone.txt'))) == 1,
    'and has the box to itself while it runs': re.findall(r'\] (s-\S+) (?:\S+ )?(started|ended)', t('alone.log'))[:4] == [('s-alone', 'started'), ('s-alone', 'ended'), ('s-one', 'started'), ('s-two', 'started')],
    'and its result ends with the load before and after, like that of a cost run': bool(re.search(r'NEXUS ALONE LOAD before=5\.0 after=5\.0 cores=\d+ aside=0min: measured', t('s-said.txt'))),
    'add says that it is held, and how to run by day when only the limit is too long': 'held until midnight' in add[0] and 'or less runs by day' not in add[0] and 'held until midnight' in add[1] and '1200 or less runs by day' in add[1],
    'and says nothing of it for a long capture that measures nothing': 'midnight' not in add[2] and 'capture' in add[2],
    '--alone is kept with the job, which add says is held': 'held until midnight' in add[4] and add[4].split()[-1] == '1',
    'a suite is refused with --night': 'nothing was added' in add[3],
    'each start tells what the file event service holds and how short the memory is': sorted(re.findall(r'beside the start of (\S+): (?:.*pressure \d|fseventsd not read)', t('day.log'))) == sorted(started('day.log')) != [],
}
bad = [k for k, v in checks.items() if not v]
for k, v in checks.items():
    print('ok  ' if v else 'FAIL', k)
print(f"NIGHT TEST {'PASS' if not bad else 'FAIL'} {len(checks) - len(bad)}/{len(checks)}")
sys.exit(bool(bad))
PY
RC=$?
export HOME="$REAL_HOME"
[ $RC = 0 ] && rm -rf "$H"
exit $RC
