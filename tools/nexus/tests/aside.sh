#!/bin/bash
# aside.sh <nexus-queue.py>: a cost run takes its turn only while the load is at or below the core count.
# Above it, it stands aside and the line moves on; it is tried again when a later job ends; after its
# limit of standing aside it ends as UNMEASURED. In a throwaway home folder with stand-in scripts.
NEW="$1"; H="$(mktemp -d)"; REAL_HOME="$HOME"
export NEXUS_FAST_SLOTS=0  # the fast lane has its own test
export HOME="$H" PATH="$H/bin:$PATH"; mkdir -p "$H/bin" "$H/mira-runner" "$H/mira-queue/waiting"
printf '#!/bin/bash\nprintf "a\\nb\\n6 3 92 1 1 1\\n10 5 85 1 1 1\\n"\n' > "$H/bin/iostat"; chmod +x "$H/bin/iostat"
for s in suite capture run rest; do printf '#!/bin/bash\nsleep 4; echo "NEXUS CAPTURE DONE x rc=0 wall=4s"\n' > "$H/mira-runner/nexus-$s.sh"; done
printf '#!/bin/bash\necho "[alone 00:00:00] nothing else of ours is running, load 5.0"; sleep 4; echo "NEXUS COST rc=0 out=/none"\n' > "$H/mira-runner/nexus-cost.sh"
N=$(date +%s)
J() { echo "{\"id\":\"$1\",\"kind\":\"v2\",\"type\":\"$2\",\"branch\":\"b\",\"issues\":[],\"name\":\"$1\",\"args\":[\"x\",\"y\"],\"added\":$((N - $3 * 60))}" > "$H/mira-queue/waiting/$1.json"; }
Q() { python3 -I "$NEW" "$@" 2>&1 | grep -v -i 'safe-chain\|npm install'; }
# cost-1 is first in line on a box at load 99. The load falls to 5 while run-b runs. cost-never is added
# once the load is back at 99 and gives up after its limit.
# The gate's load limit is set out of the way here (tests/gate.sh holds the gate): this test is about the cost run
# alone, which stands aside between the core count and the gate's limit of twice that.
echo 99 > "$H/load"; export NEXUS_LOAD_FOR_TEST="$H/load" NEXUS_LOAD_LIMIT=1000
J cost-1 cost 40; J run-a run 30; J run-b run 20
( sleep 3; Q list | grep cost-1 > "$H/list.txt" ) &
( sleep 7; echo 5 > "$H/load" ) &
( sleep 20; echo 99 > "$H/load"; J cost-never cost 0 ) &
NEXUS_ASIDE_RETRY_S=3 NEXUS_ASIDE_LIMIT_S=8 Q work --hours 0.012 --memory 40 | tee "$H/work.log" | cut -c1-150
wait
echo "== list while it stood aside"; cat "$H/list.txt"
echo "== the results"; tail -2 "$H/mira-queue/results/cost-1.txt" "$H/mira-queue/results/cost-never.txt"
echo "== checks"
python3 -I - "$H/work.log" "$H/list.txt" "$H/mira-queue" <<'PY'
import json, re, sys
from pathlib import Path
log = Path(sys.argv[1]).read_text()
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
}
for name, ok in checks.items():
    print('ok  ' if ok else 'FAIL', name)
print('ASIDE TEST', 'PASS' if all(checks.values()) else 'FAIL', f'{sum(checks.values())}/{len(checks)}')
PY
export HOME="$REAL_HOME"
