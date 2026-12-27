#!/bin/bash
# aside.sh <nexus-queue.py>: a cost run takes its turn only while the load is at or below the core count.
# Above it, it stands aside and the line moves on; it is tried again when a later job ends; after its
# limit of standing aside it ends as UNMEASURED. One that runs is cut off for a release's suite only when that suite
# could start. In a throwaway home folder with stand-in scripts.
. "$(dirname "$0")/own-folder.sh"
NEW="$1"; H="$(mktemp -d)"; REAL_HOME="$HOME"
export NEXUS_FAST_SLOTS=0  # the fast lane has its own test
export NEXUS_NIGHT=off  # the night has its own test (night.sh)
export HOME="$H" PATH="$H/bin:$PATH"; mkdir -p "$H/bin" "$H/mira-runner" "$H/mira-queue/waiting"
printf '#!/bin/bash\nprintf "a\\nb\\n6 3 92 1 1 1\\n10 5 85 1 1 1\\n"\n' > "$H/bin/iostat"; chmod +x "$H/bin/iostat"
for s in suite capture run rest; do printf '#!/bin/bash\nsleep 4; echo "NEXUS CAPTURE DONE x rc=0 wall=4s"\n' > "$H/mira-runner/nexus-$s.sh"; done
printf '#!/bin/bash\necho "[alone 00:00:00] nothing else of ours is running, load 5.0"; sleep 4; echo "NEXUS COST rc=0 out=/none"\n' > "$H/mira-runner/nexus-cost.sh"
N=$(date +%s)
J() { echo "{\"id\":\"$1\",\"kind\":\"v2\",\"type\":\"$2\",\"branch\":\"b\",\"issues\":[],\"name\":\"$1\",\"args\":[\"x\",\"y\"],\"added\":$((N - $3 * 60))}" > "$H/mira-queue/waiting/$1.json"; }
Q() { python3 -I "$NEW" "$@" 2>&1 | grep -v -i 'safe-chain\|npm install'; }
until_there() { local n=0; until [ -e "$1" ] || [ $n -gt 60 ]; do sleep 0.5; n=$((n + 1)); done; }
# cost-1 is first in line on a box at load 99. The load falls to 5 while run-b runs. cost-never is added once cost-1 has
# ended and the load is back at 99, and gives up after its limit.
# The gate's load limit is set out of the way here (tests/gate.sh holds the gate): this test is about the cost run
# alone, which stands aside between the core count and the gate's limit of twice that.
echo 99 > "$H/load"; export NEXUS_LOAD_FOR_TEST="$H/load" NEXUS_LOAD_LIMIT=1000
J cost-1 cost 40; J run-a run 30; J run-b run 20
( n=0; until Q list | grep cost-1 > "$H/list.txt"; grep -q 'aside since' "$H/list.txt" || [ $n -gt 40 ]; do sleep 0.2; n=$((n + 1)); done
  n=0; until [ -e "$H/mira-queue/running/run-b.json" ] || [ -e "$H/mira-queue/done/run-b.json" ] || [ $n -gt 60 ]; do sleep 0.5; n=$((n + 1)); done; echo 5 > "$H/load" ) &
( until_there "$H/mira-queue/done/cost-1.json"; echo 99 > "$H/load"; J cost-never cost 0 ) &
NEXUS_ASIDE_RETRY_S=3 NEXUS_ASIDE_LIMIT_S=8 Q work --hours 0.017 --memory 40 | tee "$H/work.log" | cut -c1-150
wait
# The load goes past the gate's limit while cost-held runs, and a release's suite arrives: the suite could not start, so
# the measurement runs to its end. With the gate open the same suite does cut off cost-cut.
echo 5 > "$H/load"; N=$(date +%s); J cost-held cost 1
R() { J "$1" suite 0; sed -i.bak 's/"branch":"b"/"branch":"release\/beta-1"/' "$H/mira-queue/waiting/$1.json"; rm "$H/mira-queue/waiting/$1.json.bak"; }
( until_there "$H/mira-queue/running/cost-held.json"; echo 9999 > "$H/load"; R rel-held
  until_there "$H/mira-queue/done/cost-held.json"; echo 5 > "$H/load"; until_there "$H/mira-queue/done/rel-held.json"
  J cost-cut cost 0; until_there "$H/mira-queue/running/cost-cut.json"; R rel-open ) &
Q work --hours 0.012 --memory 40 > "$H/work2.log"; wait; cut -c1-150 "$H/work2.log"
echo "== list while it stood aside"; cat "$H/list.txt"
echo "== the results"; tail -2 "$H/mira-queue/results/cost-1.txt" "$H/mira-queue/results/cost-never.txt"
echo "== checks"
python3 -I - "$H/work.log" "$H/list.txt" "$H/mira-queue" <<'PY'
import json, re, sys
from pathlib import Path
log = Path(sys.argv[1]).read_text()
log2 = Path(sys.argv[1]).with_name('work2.log').read_text()
events = re.findall(r'\] (\S+) (?:\S+ )?(started|ended|stands aside)', log)
at = {}
for i, e in enumerate(events):
    at.setdefault(e, i)
q = Path(sys.argv[3])
done = {p.stem: json.loads(p.read_text()) for p in (q / 'done').glob('*.json')}
never = (q / 'results/cost-never.txt').read_text() if (q / 'results/cost-never.txt').exists() else ''
checks = {
    'the cost run stood aside before anything started': at.get(('cost-1', 'stands aside')) == 0,
    'the line moved on at once': at.get(('run-a', 'started')) == 1 and at.get(('run-b', 'started')) == 2,
    'it took its turn after a later job ended, with the load down': at['run-b', 'ended'] < at['cost-1', 'started'],
    'it ran to its end and is a measurement': done.get('cost-1', {}).get('rc') == 0 and done['cost-1'].get('unmeasured') is False,
    'list says it stands aside': 'aside since' in Path(sys.argv[2]).read_text(),
    'a cost run that never gets a calm box ends as UNMEASURED': done.get('cost-never', {}).get('rc') == 'unmeasured' and 'UNMEASURED' in never,
    'it never started': ('cost-never', 'started') not in at,
    "a release's suite that the gate holds cuts off no measurement": 'held: ' in log2 and 'cost-held was cut off' not in log2 and done.get('cost-held', {}).get('rc') == 0,
    'one that can start does': 'cost-cut was cut off for rel-open' in log2 and done.get('rel-open', {}).get('rc') == 0,
}
for name, ok in checks.items():
    print('ok  ' if ok else 'FAIL', name)
print('ASIDE TEST', 'PASS' if all(checks.values()) else 'FAIL', f'{sum(checks.values())}/{len(checks)}')
sys.exit(not all(checks.values()))
PY
RC=$?; export HOME="$REAL_HOME"
exit $RC
