#!/bin/bash
# aside.sh <nexus-queue.py>: a cost run whose turn comes on a box too busy to measure on stands aside,
# the queue runs on, and it takes its turn again when the box has room. In a throwaway home folder.
NEW="$1"; H="$(mktemp -d)"; REAL_HOME="$HOME"
export HOME="$H" PATH="$H/bin:$PATH"; mkdir -p "$H/bin" "$H/mira-runner" "$H/mira-queue/waiting"
# The stand-in iostat reports the idle share written in $H/idle: 2 percent is a full box, 92 an empty one.
echo 2 > "$H/idle"
printf '#!/bin/bash\nI=$(cat "%s/idle"); printf "a\\nb\\n6 3 $I 1 1 1\\n10 5 $I 1 1 1\\n"\n' "$H" > "$H/bin/iostat"; chmod +x "$H/bin/iostat"
for s in suite capture run rest; do printf '#!/bin/bash\nsleep 4; echo "NEXUS CAPTURE DONE x rc=0 wall=4s"\n' > "$H/mira-runner/nexus-$s.sh"; done
printf '#!/bin/bash\necho "[alone 00:00:00] nothing else of ours is running, load 5.0"; sleep 4; echo "NEXUS COST rc=0 out=/none"\n' > "$H/mira-runner/nexus-cost.sh"
N=$(date +%s)
J() { echo "{\"id\":\"$1\",\"kind\":\"v2\",\"type\":\"$2\",\"branch\":\"b\",\"issues\":[],\"name\":\"$1\",\"args\":[\"x\",\"y\"],\"added\":$((N - $3 * 60))}" > "$H/mira-queue/waiting/$1.json"; }
Q() { python3 -I "$NEW" "$@" 2>&1 | grep -v -i 'safe-chain\|npm install'; }
J cost-1 cost 40; J run-a run 30; J run-b run 20
# The load reads 99 for the whole test; after 22 seconds the box has idle cores again.
( sleep 22; echo 92 > "$H/idle" ) &
( sleep 8; NEXUS_LOAD_FOR_TEST=99 Q list | grep cost-1 > "$H/list.txt" ) &
NEXUS_LOAD_FOR_TEST=99 NEXUS_ASIDE_S=15 Q work --hours 0.025 --memory 40 | tee "$H/work.log" | cut -c1-150
wait
echo "== list while it stood aside"; cat "$H/list.txt"
echo "== the cost result"; tail -2 "$H/mira-queue/results/cost-1.txt"
echo "== checks"
python3 -I - "$H/work.log" "$H/list.txt" <<'PY'
import re, sys
from pathlib import Path
log = Path(sys.argv[1]).read_text()
events = re.findall(r'\] (\S+) (?:\S+ )?(started|ended|stands aside)', log)
at = {}
for i, e in enumerate(events):
    at.setdefault(e, i)
checks = {
    'the cost run stood aside before anything started': at.get(('cost-1', 'stands aside')) == 0,
    'the queue ran on while it stood aside': at['run-a', 'started'] < at['cost-1', 'started'] and at['run-b', 'ended'] < at['cost-1', 'started'],
    'it stood aside again while the box stayed full': sum(e == ('cost-1', 'stands aside') for e in events) >= 2,
    'it ran once the box had room, and ended': ('cost-1', 'ended') in at,
    'list says it stands aside': 'aside until' in Path(sys.argv[2]).read_text(),
}
for name, ok in checks.items():
    print('ok  ' if ok else 'FAIL', name)
print('ASIDE TEST', 'PASS' if all(checks.values()) else 'FAIL', f'{sum(checks.values())}/{len(checks)}')
PY
export HOME="$REAL_HOME"
