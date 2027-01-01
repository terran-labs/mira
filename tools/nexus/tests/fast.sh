#!/bin/bash
# fast.sh <nexus-queue.py>: the fast lane. A short `run` starts while the gate holds the line for busy cores, one
# at a time and in its order in the line; a capture and a run that asks for a long limit do not. It stops when the
# load is above its limit. A run that needs longer than the lane allows goes back to its place in the ordinary line.
# Nothing starts in the lane from the moment a frame cost run has its turn until that run ends. With two places the
# second is taken only while the load is at or below the number of cores. In a throwaway home
# folder with stand-in scripts, and each step waits for the one before it and not for a clock. run-a lasts six
# seconds because `list` has to look while it runs, and that took more than two on a busy box.
. "$(dirname "$0")/own-folder.sh"
NEW="$1"; H="$(mktemp -d)"; REAL_HOME="$HOME"
export HOME="$H" PATH="$H/bin:$PATH" NEXUS_FAST_SLOTS=1 NEXUS_FAST_LIMIT_S=8; mkdir -p "$H/bin" "$H/mira-runner" "$H/mira-queue/waiting"
unset NEXUS_BUSY_LIMIT NEXUS_LOAD_LIMIT
export NEXUS_NIGHT=off  # the night has its own test (night.sh)
printf '#!/bin/bash\nprintf "a\\nb\\n6 3 92 1 1 1\\n10 5 %%s 1 1 1\\n" "$(cat "%s/idle")"\n' "$H" > "$H/bin/iostat"; chmod +x "$H/bin/iostat"
for s in capture run; do printf '#!/bin/bash\necho "workers fast=${NEXUS_FAST:-no}"; sleep "${@: -1}"; echo "NEXUS CAPTURE DONE x rc=0 wall=1s"\n' > "$H/mira-runner/nexus-$s.sh"; done
printf '#!/bin/bash\necho "[alone 00:00:00] nothing else of ours is running, load 5.0"; sleep 5; echo "NEXUS COST rc=0 out=/none"\n' > "$H/mira-runner/nexus-cost.sh"
N=$(date +%s)
# J <id> <type> <minutes ago> <seconds it takes> [<limit it asks for>]
J() { echo "{\"id\":\"$1\",\"kind\":\"v2\",\"type\":\"$2\",\"branch\":\"b\",\"issues\":[],\"name\":\"$1\",\"args\":[\"x\",\"$1\",${5:+\"--limit\",\"$5\",}\"--\",\"$4\"],\"added\":$((N - $3 * 60))}" > "$H/mira-queue/waiting/.$1"; mv "$H/mira-queue/waiting/.$1" "$H/mira-queue/waiting/$1.json"; }
Q() { python3 -I "$NEW" "$@" 2>&1 | grep --line-buffered -v -i 'safe-chain\|npm install'; }  # line by line: `said` reads it
seen() { local n=0; until [ -e "$1" ] || [ $n -gt 180 ]; do sleep 0.5; n=$((n + 1)); done; }
said() { local n=0; until grep -q "$1" "$H/work.log" 2>/dev/null || [ $n -gt 180 ]; do sleep 0.5; n=$((n + 1)); done; }
D="$H/mira-queue/done"
echo 10 > "$H/idle"; echo 5 > "$H/load"; export NEXUS_LOAD_FOR_TEST="$H/load"
J cap-1 capture 60 2; J long-run run 50 2 1500; J run-a run 40 6; J run-b run 30 2 300; J run-over run 20 14
( seen "$H/mira-queue/running/run-a.json"; Q list > "$H/list1.txt"
  said 'run-over was still going'; cp "$H/mira-queue/waiting/run-over.json" "$H/over.json"
  echo 9999 > "$H/load"; sleep 3; J run-c run 10 2; said 'held: .*one-minute load'; sleep 6; echo 'MARK load falls' >> "$H/work.log"; echo 5 > "$H/load"
  seen "$D/run-c.json"; echo 'MARK cores clear' >> "$H/work.log"; echo 85 > "$H/idle"
  seen "$H/mira-queue/running/run-over.json"; J cost-1 cost 9 5; sleep 3; J run-d run 1 2
  seen "$D/run-d.json"; Q drain ) > /dev/null &
Q work --hours 0.08 --memory 40 >> "$H/work.log"
wait
# Two places: under a load that is fine for one, the second run waits for the first, and below it two run together.
export NEXUS_FAST_SLOTS=2 NEXUS_FAST_LIMIT_S=60; echo 10 > "$H/idle"; python3 -I -c 'import os; print(os.cpu_count() + 1)' > "$H/load"
J two-a run 9 4; J two-b run 8 4; J two-c run 7 6; J two-d run 6 6
( seen "$D/two-b.json"; echo 5 > "$H/load"; seen "$D/two-d.json"; Q drain ) > /dev/null &
Q work --hours 0.08 --memory 40 >> "$H/work.log"
wait
cut -c1-170 "$H/work.log"
echo "== list while the cores were busy"; grep -E '^(running|fast lane|held)' "$H/list1.txt"
echo "== checks"
python3 -I - "$H" <<'PY'
import json, re, sys
from pathlib import Path
h = Path(sys.argv[1])
log = (h / 'work.log').read_text().splitlines()
def at(pattern, start=0):
    return next((i for i, l in enumerate(log) if i >= start and re.search(pattern, l)), None)
def before(*places):
    return None not in places and list(places) == sorted(places)
start = lambda j, fast: at(rf'\] {j} .*started{" in the fast lane" if fast else ", pid"}')
end = lambda j: at(rf'\] {j} (\S+ )?ended')
load, clear, back = at('MARK load falls'), at('MARK cores clear'), at('run-over was still going')
done = {p.stem: json.loads(p.read_text()) for p in (h / 'mira-queue/done').glob('*.json')}
out = lambda j: (h / f'mira-queue/results/{j}.log').read_text() if (h / f'mira-queue/results/{j}.log').exists() else ''
l1 = (h / 'list1.txt').read_text()
over = json.loads((h / 'over.json').read_text()) if (h / 'over.json').exists() else {}
checks = {
    'short runs start while the cores are busy, one at a time, in their order': before(at('held: .*cores are busy'), start('run-a', True), end('run-a'), start('run-b', True), end('run-b'), start('run-over', True)),
    'the capture and the run that asks for 1500 s wait for the cores': before(clear, start('cap-1', False)) and before(clear, start('long-run', False)) and start('long-run', True) is None,
    'list shows the lane, what runs in it and what still waits for it': bool(re.search(r'running  run-a .*fast lane', l1)) and bool(re.search(r'fast lane: 1 of 1 running, 2 waiting', l1)) and 'except in the fast lane' in l1,
    'a run in the lane is told to keep to four test workers, and one outside is not': 'fast=1' in out('run-a') and 'fast=no' in out('long-run'),
    'a run over the limit of the lane goes back with its place in the line': before(start('run-over', True), back) and over.get('slow') is True and over.get('added') == json.loads((h / 'mira-queue/done/run-over.json').read_text()).get('added') and 'fast' not in over and 'pid' not in over,
    'and runs to its end in the ordinary line, not in the lane again': before(back, clear, start('run-over', False), end('run-over')) and done['run-over']['rc'] == 0 and sum(' run-over ' in l and 'started in the fast lane' in l for l in log) == 1,
    'nothing starts in the lane while the load is above its limit': before(back, load, start('run-c', True)),
    'nothing starts in the lane from the turn of a cost run to its end': before(start('cost-1', False), end('cost-1'), start('run-d', False) if start('run-d', False) is not None else start('run-d', True)),
    'the cost run had the box to itself': before(end('run-over'), start('cost-1', False)) and before(end('cap-1'), start('cost-1', False)) and before(end('long-run'), start('cost-1', False)),
    'with two places, only one is taken while the load is above the number of cores': before(start('two-a', True), end('two-a'), start('two-b', True), end('two-b')),
    'and both below it': start('two-d', True) is not None and end('two-c') is not None and start('two-d', True) < end('two-c'),
    'every job ended with rc=0': len(done) == 12 and all(j['rc'] == 0 for j in done.values()),
}
for name, ok in checks.items():
    print('ok  ' if ok else 'FAIL', name)
print('FAST TEST', 'PASS' if all(checks.values()) else 'FAIL', f'{sum(checks.values())}/{len(checks)}')
sys.exit(not all(checks.values()))
PY
RC=$?; export HOME="$REAL_HOME"
exit $RC
