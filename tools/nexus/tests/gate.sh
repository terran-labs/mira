#!/bin/bash
# gate.sh <nexus-queue.py>: no new job starts while more than three quarters of the cores are busy, or while
# the one-minute load is above twice the cores. What is running finishes, a release's suite waits like the
# rest and goes first when the line moves, and `list` says which limit holds it. In a throwaway home folder
# with stand-in scripts; the busy cores come from a stand-in iostat that reads the idle percentage from a file.
. "$(dirname "$0")/own-folder.sh"
NEW="$1"; H="$(mktemp -d)"; REAL_HOME="$HOME"
export NEXUS_FAST_SLOTS=0 NEXUS_RELEASE_QUIET_S=0  # the fast lane and the quiet for a release's suite have their own tests
export HOME="$H" PATH="$H/bin:$PATH"; mkdir -p "$H/bin" "$H/mira-runner" "$H/mira-queue/waiting"
unset NEXUS_BUSY_LIMIT NEXUS_LOAD_LIMIT
printf '#!/bin/bash\nprintf "a\\nb\\n6 3 92 1 1 1\\n10 5 %%s 1 1 1\\n" "$(cat "%s/idle")"\n' "$H" > "$H/bin/iostat"; chmod +x "$H/bin/iostat"
for s in suite capture run rest; do printf '#!/bin/bash\nsleep "$2"; echo "past: $NEXUS_PAST_GATE"; echo "NEXUS CAPTURE DONE x rc=0 wall=$2s"\n' > "$H/mira-runner/nexus-$s.sh"; done
N=$(date +%s)
J() { echo "{\"id\":\"$1\",\"kind\":\"v2\",\"type\":\"$2\",\"branch\":\"$4\",\"issues\":[],\"name\":\"$1\",\"args\":[\"x\",\"$5\"],\"added\":$((N - $3 * 60))}" > "$H/mira-queue/waiting/$1.json"; }
Q() { python3 -I "$NEW" "$@" 2>&1 | grep -v -i 'safe-chain\|npm install'; }
# 90% of the cores are busy and the load is low: nothing starts. Once `list` has said so the cores clear and
# both runs start. Two seconds into their eight the load goes far above the limit and a release's suite and a
# later run arrive: the two finish, nothing starts. The load falls after they have ended and the suite goes
# first. Each step waits for the one before it and not for a clock, since the box this runs on may be slow.
echo 10 > "$H/idle"; echo 5 > "$H/load"; export NEXUS_LOAD_FOR_TEST="$H/load"
J run-a run 30 b 8; J run-b run 20 b 8
seen() { local n=0; until [ -e "$1" ] || [ $n -gt 120 ]; do sleep 0.5; n=$((n + 1)); done; }
( seen "$H/mira-queue/gate"; Q list > "$H/list1.txt"; echo 85 > "$H/idle"
  seen "$H/mira-queue/running/run-a.json"; sleep 2; echo 9999 > "$H/load"; J run-c run 5 b 3; J rel-suite suite 0 release/beta-1 3
  seen "$H/mira-queue/gate"; Q list > "$H/list2.txt"
  # Whoever waits for the release's suite is told after the limit and does not wait without end; the job stays in line.
  NEXUS_RELEASE_WAITS_S=1 python3 -I "$NEW" wait rel-suite > "$H/waits.txt" 2>&1; echo $? > "$H/waits.rc"
  [ -e "$H/mira-queue/waiting/rel-suite.json" ] && echo kept > "$H/waits.kept"
  NEXUS_RELEASE_WAITS_S=1 python3 -I "$NEW" wait run-c > "$H/waits-run.txt" 2>&1 &
  seen "$H/mira-queue/done/run-a.json"; seen "$H/mira-queue/done/run-b.json"; sleep 3; echo 5 > "$H/load"; wait ) &
Q work --hours 0.02 --memory 40 | tee "$H/work.log" | cut -c1-170
wait
# The one exception: a release's suite that its operator named starts past the gate after the wait (3 s here). A suite
# of a release that nobody named does not, and neither a builder's suite nor a run can be named.
mkdir -p "$H/kept"; mv "$H/mira-queue/done" "$H/kept/done"; mkdir "$H/mira-queue/done"; echo 9999 > "$H/load"; N=$(date +%s)
J rel-named suite 0 release/beta-2 1; J rel-unnamed suite 1 release/beta-2 1; J own-suite suite 2 b 1; J run-d run 2 b 1
for j in rel-named own-suite run-d; do python3 -I "$NEW" release $j >> "$H/named.txt" 2>&1; echo "$j $?" >> "$H/named.rc"; done
# One that has started or ended is not a mistake: the command says so and ends 0. One that never was is.
mkdir -p "$H/mira-queue/running"; for s in running done; do echo "{\"id\":\"rel-$s\",\"type\":\"suite\",\"branch\":\"release/beta-2\"}" > "$H/mira-queue/$s/rel-$s.json"; done
for j in rel-running rel-done rel-never; do python3 -I "$NEW" release $j > "$H/late-$j.txt" 2>&1; echo "$j $?" >> "$H/late.rc"; done; rm "$H/mira-queue/running/rel-running.json" "$H/mira-queue/done/rel-done.json"
NEXUS_RELEASE_WAITS_S=3 Q work --hours 0.006 --memory 40 > "$H/work2.log"
mv "$H/mira-queue/done" "$H/kept/done2"; mv "$H/kept/done" "$H/mira-queue/done"
echo "== past the gate"; grep started "$H/work2.log" | cut -c1-150; cat "$H/named.txt"
echo "== list while the cores were busy"; tail -1 "$H/list1.txt"
echo "== list while the load was high"; tail -1 "$H/list2.txt"
echo "== checks"
python3 -I - "$H/work.log" "$H/list1.txt" "$H/list2.txt" "$H/mira-queue" <<'PY'
import json, re, sys
from pathlib import Path
log = Path(sys.argv[1]).read_text()
events = re.findall(r'\] (?:(\S+) (?:\S+ )?(started|ended)|(held): (.*?), so no new job|(clear) after)', log)
events = [(a, b) if b else ('gate', c + ' ' + d if c else e) for a, b, c, d, e in events]
at = {}
for i, e in enumerate(events):
    at.setdefault(e if e[0] != 'gate' else ('gate', e[1].split(':')[0][:40]), i)
names = [e for e in events]
held = [i for i, e in enumerate(events) if e[0] == 'gate' and e[1].startswith('held')]
clear = [i for i, e in enumerate(events) if e == ('gate', 'clear')]
first = lambda j, w: next((i for i, e in enumerate(events) if e == (j, w)), None)
q = Path(sys.argv[4])
h = q.parent
done = {p.stem: json.loads(p.read_text()) for p in (q / 'done').glob('*.json')}
l1, l2 = Path(sys.argv[2]).read_text(), Path(sys.argv[3]).read_text()
ok_order = len(held) == 2 and len(clear) == 2
checks = {
    'the line was held twice and cleared twice': ok_order,
    'nothing started while the cores were busy': ok_order and held[0] == 0 and clear[0] < first('run-a', 'started'),
    'the first hold named the cores': ok_order and 'cores are busy' in events[held[0]][1] and 'load' not in events[held[0]][1],
    'list said the cores held the line, and since when': 'cores are busy' in l1 and re.search(r'held since \d\d:\d\d', l1) is not None,
    'both runs started once the cores cleared': first('run-a', 'started') is not None and first('run-b', 'started') is not None,
    'the second hold named the load': ok_order and 'one-minute load' in events[held[1]][1],
    'what was running finished during the hold': ok_order and held[1] < first('run-a', 'ended') < clear[1] and done.get('run-a', {}).get('rc') == 0 and done.get('run-b', {}).get('rc') == 0,
    'nothing started while the load was high': ok_order and not any(e[1] == 'started' for e in events[held[1]:clear[1]]),
    'list said the load held the line': 'one-minute load' in l2 and 'No new job starts' in l2,
    "the release's suite waited too": ok_order and first('rel-suite', 'started') is not None and first('rel-suite', 'started') > clear[1],
    'and went first when the line moved': first('rel-suite', 'started') is not None and first('run-c', 'started') is not None and first('rel-suite', 'started') < first('run-c', 'started'),
    'after its limit the wait for it ends with the reason and exit 3, and it keeps its place': (q.parent / 'waits.rc').read_text().strip() == '3' and 'NEXUS RELEASE WAITS rel-suite' in (q.parent / 'waits.txt').read_text() and 'one-minute load' in (q.parent / 'waits.txt').read_text() and (q.parent / 'waits.kept').exists(),
    'the wait for any other job goes on until it is done': 'RELEASE WAITS' not in (q.parent / 'waits-run.txt').read_text() and 'rc=0' in (q.parent / 'waits-run.txt').read_text(),
    'a release suite that was named starts past the gate after its wait, and is told why': [p.stem for p in (h / 'kept/done2').glob('*.json')] == ['rel-named'] and 'rel-named rel-named started past the gate' in (h / 'work2.log').read_text() and 'past: the one-minute load' in (q / 'results/rel-named.txt').read_text(),
    'not before': (lambda j: j['started'] - j['added'] > 3)(json.loads((h / 'kept/done2/rel-named.json').read_text())),
    'nothing else passes it, and no other job can be named': (h / 'named.rc').read_text().split() == ['rel-named', '0', 'own-suite', '1', 'run-d', '1'] and all((q / f'waiting/{j}.json').exists() for j in ('rel-unnamed', 'own-suite', 'run-d')),
    'naming one that has started or ended says so plainly and is no error, and one that never was is': (h / 'late.rc').read_text().split() == ['rel-running', '0', 'rel-done', '0', 'rel-never', '1'] and 'is running already' in (h / 'late-rel-running.txt').read_text() and 'has ended already' in (h / 'late-rel-done.txt').read_text() and not any('Traceback' in p.read_text() for p in h.glob('late-*.txt')),
    'the gate file is gone at the end': not (q / 'gate').exists(),
}
for name, ok in checks.items():
    print('ok  ' if ok else 'FAIL', name)
print('GATE TEST', 'PASS' if all(checks.values()) else 'FAIL', f'{sum(checks.values())}/{len(checks)}')
sys.exit(not all(checks.values()))
PY
RC=$?; export HOME="$REAL_HOME"
exit $RC
