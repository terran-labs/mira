#!/bin/bash
# night.sh <nexus-queue.py>: long measurements wait for the night. By day a cost run, a film that asks for more than 20
# minutes, a sweep that does and a job added with --night stay in the line, whatever their mark, while the rest and the
# release operator's own cost run start; another Mac does not get them either. At night they go right behind a release,
# as long as their limit ends before the night does. In a throwaway home folder with stand-in scripts, with the hours
# given by hand: 0-0 is never night, 0-24 always.
NEW="$1"; H="$(mktemp -d)"; REAL_HOME="$HOME"
export NEXUS_FAST_SLOTS=0 NEXUS_LOAD_FOR_TEST=5 NEXUS_BUSY_LIMIT=1000 HOME="$H" PATH="$H/bin:$PATH"; unset NEXUS_NIGHT NEXUS_LOAD_LIMIT
mkdir -p "$H/bin" "$H/mira-runner" "$H/mira-queue/waiting"; ln -s "$REAL_HOME/mira" "$H/mira"
printf '#!/bin/bash\nprintf "a\\nb\\n6 3 92 1 1 1\\n10 5 85 1 1 1\\n"\n' > "$H/bin/iostat"; chmod +x "$H/bin/iostat"
for s in suite capture run cost; do printf '#!/bin/bash\nsleep 1; echo "NEXUS CAPTURE DONE x rc=0 wall=1s"\n' > "$H/mira-runner/nexus-$s.sh"; done
N=$(date +%s); D="$H/mira-queue/done"; W="$H/mira-queue/waiting"
# J <id> <type> <minutes ago> <limit> <command> [<more of the record>]
J() { echo "{\"id\":\"$1\",\"kind\":\"v2\",\"type\":\"$2\",\"branch\":\"b\",\"issues\":[],\"name\":\"$1\",\"args\":[\"x\",\"$1\",\"--limit\",\"$4\",\"--\",\"$5\"],\"added\":$((N - $3 * 60))${6:+,$6}}" > "$W/.$1"; mv "$W/.$1" "$W/$1.json"; }
Q() { python3 -I "$NEW" "$@" 2>&1 | grep -v -i 'safe-chain\|npm install'; }
gone() { local n=0; until [ -e "$D/$1.json" ] || [ $n -gt 80 ]; do sleep 0.5; n=$((n + 1)); done; }
echo operator-thread > "$H/mira-queue/operator"
fill() { J a-cost cost 60 900 x; J a-film film 58 1800 'node cinema.mjs'; J a-sweep capture 56 2400 'node tools/wave-sweep.mjs'; J a-flag run 54 60 'node a.mjs' '"night":true'; J a-marked cost 52 900 x '"next":true'; }
fill; J b-film film 9 1200 'node cinema.mjs'; J b-long capture 8 2400 'node tools/stone-bench-shots.mjs'; J b-sweep run 7 600 'node tools/wave-sweep.mjs'; J b-op cost 6 900 x '"by":"operator-thread"'
export NEXUS_NIGHT=0-0
Q list > "$H/day.txt"
( gone b-film; gone b-long; gone b-sweep; gone b-op; sleep 3; Q drain ) > /dev/null &
Q work --hours 0.03 --memory 40 > "$H/day.log"; wait
ls "$D" > "$H/day-done.txt"; ls "$W" > "$H/day-waits.txt"
Q lend m5 capture > "$H/lent.txt"
# A night with ten minutes left: the job that asks for a minute starts, those that ask for more wait for the next one.
export NEXUS_NIGHT="0-$(python3 -I -c 'from datetime import datetime; from zoneinfo import ZoneInfo; n = datetime.now(ZoneInfo("America/Los_Angeles")); print(n.hour + n.minute / 60 + n.second / 3600 + 1 / 6)')"
rm "$W/a-cost.json" "$W/a-marked.json"
( gone a-flag; sleep 3; Q drain ) > /dev/null &
Q work --hours 0.03 --memory 40 > "$H/late.log"; wait
ls "$W" > "$H/late-waits.txt"; Q list > "$H/late.txt"
# At night: the long ones first, though an older job of the day waits as well, and a release before them.
export NEXUS_NIGHT=0-24
rm -f "$D"/a-*.json; fill; J z-old capture 80 600 'node tools/look.mjs'; J z-release capture 1 600 'node tools/look.mjs' '"first":true'
( for i in a-cost a-film a-sweep a-flag a-marked z-old z-release; do gone $i; done; Q drain ) > /dev/null &
Q work --hours 0.05 --memory 6 > "$H/night.log"; wait
# What `add` says. The commit is one Nexus has.
C=$(git -C "$H/mira" rev-parse HEAD); export NEXUS_NIGHT=0-0
Q add --by t --night run $C sums -- 'node sums.mjs' > "$H/add1.txt"; Q add --by t capture $C tide-sweep --limit 2000 -- 'node tide.mjs' > "$H/add2.txt"; Q add --by t capture $C look --limit 2000 -- 'node look.mjs' > "$H/add3.txt"
Q add --by t --night suite $C > "$H/add4.txt"
cut -c1-170 "$H/day.log" "$H/late.log" "$H/night.log"; echo "== list by day"; cut -c1-150 "$H/day.txt"
python3 -I - "$H" <<'PY'
import json, re, sys
from pathlib import Path
h = Path(sys.argv[1])
t = lambda f: (h / f).read_text()
started = lambda f: re.findall(r'\] (\S+) \S* ?started', t(f))
night = started('night.log')
add = [t(f'add{n}.txt') for n in (1, 2, 3, 4)]
checks = {
    'by day the five long ones wait, one of them marked `next` as well': t('day-waits.txt').split() == [f'a-{n}.json' for n in ('cost', 'film', 'flag', 'marked', 'sweep')],
    'and the rest runs: a film of 20 minutes, a long capture that measures nothing, a short sweep, the operator\'s cost run': t('day-done.txt').split() == [f'b-{n}.json' for n in ('film', 'long', 'op', 'sweep')],
    'the list says which wait for midnight, and how many': len(re.findall(r'waits for midnight', t('day.txt'))) == 5 and '. 5 of them wait for midnight' in t('day.txt'),
    'another Mac does not get them by day': '{' not in t('lent.txt'),
    'with ten minutes left only what asks for less starts': started('late.log') == ['a-flag'] and t('late-waits.txt').split() == ['a-film.json', 'a-sweep.json'] and 'waits for the next midnight' in t('late.txt'),
    'at night a release goes first, then the long ones in their order, then a job of the day that is older': night[:1] == ['z-release'] and night[-1:] == ['z-old'] and sorted(night[1:-1]) == ['a-cost', 'a-film', 'a-flag', 'a-marked', 'a-sweep'],
    'add says that it is held, and how to run by day when only the limit is too long': 'held until midnight' in add[0] and 'or less runs by day' not in add[0] and 'held until midnight' in add[1] and '1200 or less runs by day' in add[1],
    'and says nothing of it for a long capture that measures nothing': 'midnight' not in add[2] and 'capture' in add[2],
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
