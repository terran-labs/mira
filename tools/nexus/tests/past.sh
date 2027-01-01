: "${TOP:?run it with all.sh}" "${NEW:?run it with all.sh}"  # as in held.sh
# A suite that has waited over ten minutes for idle cores holds the line: only a `run` goes past it, and never more than two at once. Ten cores are idle,
# whatever the machine has: too few for the suite beside a job that has just started, enough for a capture or for a third run if the rule were gone.
H=$(mktemp -d "$TOP/past.XXXX") || exit 1; export HOME=$H PATH=$H/bin:$PATH; mkdir -p $H/bin $H/mira-runner $H/mira-queue/waiting
echo '{"file": "x.tgz", "by": "thread-one", "sha256": "0", "size": 1, "at": 1, "why": "a list has to be there"}' > $H/mira-queue/keep.jsonl
IDLE=$(python3 -I -c 'import os; print(1000 // os.cpu_count() + 1)')
printf '#!/bin/bash\nprintf "a\\nb\\n6 3 92 1 1 1\\n1 1 %s 1 1 1\\n"\n' $IDLE > $H/bin/iostat; chmod +x $H/bin/iostat
for s in suite capture run; do printf '#!/bin/bash\nsleep %s; echo "NEXUS CAPTURE DONE x rc=0 wall=1s"\n' "$([ $s = capture ] && echo 11 || echo 4)" > $H/mira-runner/nexus-$s.sh; done
N=$(date +%s); J() { echo "{\"id\":\"$1\",\"kind\":\"v2\",\"type\":\"$2\",\"branch\":\"b\",\"issues\":[],\"name\":\"$1\",\"args\":[\"x\"],\"added\":$((N - $3 * 60))}" > $H/mira-queue/waiting/$1.json; }
J past-capture capture 60; J past-suite suite 50; J past-young capture 5; J past-1 run 4; J past-2 run 3; J past-3 run 2
python3 -I $NEW work --hours 0.016 --memory 40
python3 -I - "$H/mira-queue/done" <<'PY'
import json, sys
from pathlib import Path
j = {f.stem: json.loads(f.read_text()) for f in Path(sys.argv[1]).glob('*.json')}
runs = [(j[n]['started'], j[n]['finished']) for n in ('past-1', 'past-2', 'past-3')]
print('at most', max(sum(s <= at < e for s, e in runs) for at, _ in runs), 'runs together')
print('runs before the suite:', sum(s < j['past-suite']['started'] for s, _ in runs))
print('the young capture', 'waited for the suite' if j['past-young']['started'] >= j['past-suite']['started'] else 'went past the suite')
PY
