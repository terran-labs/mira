#!/bin/bash
# film.sh <nexus-queue.py>: a film that somebody marked starts as soon as two captures or fewer are left, and no capture that
# stands behind it takes the place of one that ends. On 25 December 2026 a marked film watched captures go by that way.
# In a throwaway home folder with stand-in scripts.
. "$(dirname "$0")/own-folder.sh"
NEW="$1"; H="$(mktemp -d)"; REAL_HOME="$HOME"
export NEXUS_FAST_SLOTS=0 NEXUS_NIGHT=off NEXUS_LOAD_FOR_TEST=5 NEXUS_BUSY_LIMIT=1000 HOME="$H" PATH="$H/bin:$PATH"; W="$H/mira-queue/waiting"; mkdir -p "$H/bin" "$H/mira-runner" "$W"
# All cores idle and nobody else on the graphics chip, so only the rule for a film decides.
printf '#!/bin/bash\nprintf "a\\nb\\n6 3 92 1 1 1\\n0 0 100 1 1 1\\n"\n' > "$H/bin/iostat"; printf '#!/bin/bash\n' > "$H/bin/ioreg"; chmod +x "$H"/bin/*
printf '#!/bin/bash\nsleep "${2##*-}"; echo "NEXUS CAPTURE DONE x rc=0 wall=1s"\n' > "$H/mira-runner/nexus-capture.sh"  # as long as its name ends
N=$(date +%s)
J() { echo "{\"id\":\"$1\",\"kind\":\"v2\",\"type\":\"$2\",\"branch\":\"b\",\"issues\":[],\"name\":\"$1\",${4:-}\"args\":[\"x\",\"$1\"],\"added\":$((N - $3 * 60))}" > "$W/.$1"; mv "$W/.$1" "$W/$1.json"; }
J a-6 capture 9; J b-8 capture 8; J c-20 capture 7; J d-22 capture 6; for n in 1 2 3; do J "late$n-4" capture 2; done
# Each step waits for the one before it and not for a clock: a busy machine needs longer than four seconds to start a worker.
seen() { local n=0; until [ -e "$H/mira-queue/$1.json" ] || [ $n -gt 400 ]; do sleep 0.2; n=$((n + 1)); done; }
( for j in a-6 b-8 c-20 d-22; do seen "running/$j"; done; J film-8 film 1 '"next":true,'
  for j in film-8 c-20 d-22 late1-4 late2-4 late3-4; do seen "done/$j"; done; python3 -I "$NEW" drain ) > /dev/null 2>&1 &
python3 -I "$NEW" work --hours 0.05 --memory 40 > "$H/work.log" 2>&1; wait
python3 -I - "$H/work.log" "$H/mira-queue/done" <<'PY'
import re, sys
from pathlib import Path
events = re.findall(r'\] (\S+) (?:\S+ )?(started|ended)', Path(sys.argv[1]).read_text())
at = {e: i for i, e in reversed(list(enumerate(events)))}
late = [at.get((f'late{n}-4', 'started'), -1) for n in (1, 2, 3)]
film = at.get(('film-8', 'started'), 999)
checks = {
    'four captures run when the film comes': all(at.get((j, 'started'), 999) < film for j in ('a-6', 'b-8', 'c-20', 'd-22')),
    'it starts once two of them have ended': film > at.get(('b-8', 'ended'), 999) and film < at.get(('c-20', 'ended'), -1),
    'before the captures behind it': film < min(late),
    'which run afterwards': len(list(Path(sys.argv[2]).glob('*.json'))) == 8,
}
for name, good in checks.items():
    print('ok  ' if good else 'FAIL', name)
if not all(checks.values()):
    print(Path(sys.argv[1]).read_text())
print('FILM TEST', 'PASS' if all(checks.values()) else 'FAIL', f'{sum(checks.values())}/{len(checks)}')
sys.exit(not all(checks.values()))
PY
RC=$?; export HOME="$REAL_HOME"; exit $RC
