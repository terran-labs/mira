#!/bin/bash
# turn.sh <nexus-queue.py>: a cost run takes its turn and has the box to itself only while it runs.
# Everything happens in a throwaway home folder with stand-in scripts, so the real queue is not touched.
. "$(dirname "$0")/own-folder.sh"
NEW="$1"; H="$(mktemp -d)"; REAL_HOME="$HOME"
export NEXUS_FAST_SLOTS=0  # the fast lane has its own test
export NEXUS_NIGHT=off  # the night has its own test (night.sh)
export HOME="$H" PATH="$H/bin:$PATH"; mkdir -p "$H/bin" "$H/mira-runner" "$H/mira-queue/waiting"
# Plenty of idle cores, so only the cost run's turn decides what starts.
printf '#!/bin/bash\nprintf "a\\nb\\n6 3 92 1 1 1\\n10 5 85 1 1 1\\n"\n' > "$H/bin/iostat"; chmod +x "$H/bin/iostat"
for s in suite capture run rest; do printf '#!/bin/bash\nsleep 6; echo "NEXUS CAPTURE DONE x rc=0 wall=6s"\n' > "$H/mira-runner/nexus-$s.sh"; done
# The stand-in cost run says the load it was given, the way nexus-alone.py does.
printf '#!/bin/bash\necho "[alone 00:00:00] nothing else of ours is running, load $2"; sleep 6; echo "NEXUS COST rc=0 out=/none"\n' > "$H/mira-runner/nexus-cost.sh"
N=$(date +%s)
J() { echo "{\"id\":\"$1\",\"kind\":\"v2\",\"type\":\"$2\",\"branch\":\"b\",\"issues\":[],\"name\":\"$1\",\"args\":[\"x\",\"$4\"],\"added\":$((N - $3 * 60))}" > "$H/mira-queue/waiting/$1.json"; }
Q() { python3 -I "$NEW" "$@" 2>&1 | grep -v -i 'safe-chain\|npm install'; }
echo "== the quiet command"
Q quiet 02:00 06:00; Q quiet off; Q quiet
echo "== the order"
J run-old run 50 y; J cost-calm cost 40 1.0; J run-a run 30 y; J run-b run 20 y; J suite-c suite 10 y; J cost-busy cost 5 99.0
Q list | grep -v '^done'
echo "== the worker"
NEXUS_LOAD_FOR_TEST=5 Q work --hours 0.03 --memory 40 | tee "$H/work.log" | cut -c1-90
echo "== the cost results"
tail -3 "$H/mira-queue/results/cost-calm.txt" "$H/mira-queue/results/cost-busy.txt"
echo "== checks"
python3 -I - "$H/work.log" "$H/mira-queue" <<'PY'
import json, os, re, sys
from pathlib import Path
events = re.findall(r'\] (\S+) (?:\S+ )?(started|ended)', Path(sys.argv[1]).read_text())
at = {(j, w): i for i, (j, w) in enumerate(events)}
done = {p.stem: json.loads(p.read_text()) for p in (Path(sys.argv[2]) / 'done').glob('*.json')}
checks = {
    'every job ran': len(done) == 6 and all(j['rc'] == 0 for j in done.values()),
    'the older run went before the cost run': at['run-old', 'ended'] < at['cost-calm', 'started'],
    'nothing started between the older run and the cost run': at['cost-calm', 'started'] == at['run-old', 'ended'] + 1 == 2,
    'the cost run ran alone': at['cost-calm', 'ended'] == at['cost-calm', 'started'] + 1,
    'the newer jobs waited for it and then ran': all(at[j, 'started'] > at['cost-calm', 'ended'] for j in ('run-a', 'run-b', 'suite-c')),
    'the second cost run waited for the jobs before it': all(at[j, 'ended'] < at['cost-busy', 'started'] for j in ('run-a', 'run-b', 'suite-c')),
    'the second cost run ran alone': at['cost-busy', 'ended'] == at['cost-busy', 'started'] + 1,
    'a calm cost run is a measurement': done['cost-calm']['load_before'] == 1.0 and done['cost-calm']['load_after'] == 5.0 and done['cost-calm'].get('unmeasured') is False,
    'a cost run at load 99 is unmeasured': done['cost-busy'].get('unmeasured') is True,
}
for name, ok in checks.items():
    print('ok  ' if ok else 'FAIL', name)
print('TURN TEST', 'PASS' if all(checks.values()) else 'FAIL', f'{sum(checks.values())}/{len(checks)}')
sys.exit(not all(checks.values()))
PY
RC=$?; export HOME="$REAL_HOME"
exit $RC
