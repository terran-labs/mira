#!/bin/bash
# alone-release.sh <nexus-queue.py>: while the suite of a release branch runs, only jobs of the release's rank start beside
# it, in no lane anything else; what was running finishes, `list` says why the line stands, and the rest goes on when
# the suite has ended. A builder's suite holds nobody. After NEXUS_RELEASE_QUIET_S the line moves although the suite
# still runs, and 0 turns the hold off. The same when the suite and the others stood in the line together. A
# measurement marked `first` waits as well, and keeps no check of the release from starting. Six queues side by side,
# each in a throwaway home folder with stand-in scripts.
. "$(dirname "$0")/own-folder.sh"
NEW="$1"; TOP="$(mktemp -d)"
export NEXUS_FAST_SLOTS=2 NEXUS_NIGHT=off NEXUS_LOAD_FOR_TEST=5; unset NEXUS_BUSY_LIMIT NEXUS_LOAD_LIMIT NEXUS_RELEASE_QUIET_S
# [MORE=<more of the record>] J <id> <type> <minutes ago> <branch> <seconds it takes> [<limit it asks for>]
J() { echo "{\"id\":\"$1\",\"kind\":\"v2\",\"type\":\"$2\",\"branch\":\"$4\",\"issues\":[],${MORE:-}\"name\":\"$1\",\"args\":[\"x\",\"$1\",${6:+\"--limit\",\"$6\",}\"--\",\"$5\"],\"added\":$(($(date +%s) - $3 * 60))}" > "$HOME/mira-queue/waiting/.$1"; mv "$HOME/mira-queue/waiting/.$1" "$HOME/mira-queue/waiting/$1.json"; }
Q() { python3 -I "$NEW" "$@" 2>&1; }
seen() { local n=0; until [ -e "$HOME/mira-queue/$1.json" ] || [ $n -gt 180 ]; do sleep 0.5; n=$((n + 1)); done; }
home() { export HOME="$TOP/$1" PATH="$TOP/$1/bin:$PATH"; mkdir -p "$HOME/bin" "$HOME/mira-runner" "$HOME/mira-queue/waiting"
  printf '#!/bin/bash\nprintf "a\\nb\\n6 3 92 1 1 1\\n10 5 85 1 1 1\\n"\n' > "$HOME/bin/iostat"; chmod +x "$HOME/bin/iostat"
  for s in suite capture run rest cost; do printf '#!/bin/bash\nsleep "${@: -1}"; echo "NEXUS CAPTURE DONE x rc=0 wall=1s"\n' > "$HOME/mira-runner/nexus-$s.sh"; done; }
work() { Q work --hours 0.05 --memory 40 > "$HOME/work.log"; }
# others <release's branch or not>: a capture runs already; the suite comes, and behind it a capture, a long run and a short one
others() { J old capture 30 b 8; ( seen running/old; J suite suite 1 "$1" "$2"; seen running/suite; J cap capture 60 b 1; J long run 50 b 1 1500; J short run 40 b 1 200; J rest rest 0 "$1" 1
  n=0; until [ -e "$HOME/mira-queue/gate" ] || [ -e "$HOME/mira-queue/done/suite.json" ] || [ $n -gt 60 ]; do sleep 0.5; n=$((n + 1)); done; Q list > "$HOME/list.txt"; for j in old suite cap long short rest; do seen "done/$j"; done; Q drain ) & work; wait; }
# together: the suite and the rest wait side by side from the start, so one pass of the worker sees them all
together() { J suite suite 60 release/beta-1 12; J cap capture 50 b 1; J long run 40 b 1 1500; J short run 30 b 1 200; J rest rest 0 release/beta-1 1
  ( for j in suite cap long short rest; do seen "done/$j"; done; Q drain ) & work; wait; }
# measure: beside the running suite a measurement marked first stands in front of the release's own check
measure() { J suite suite 1 release/beta-1 14; ( seen running/suite; MORE='"first":true,' J cost cost 5 release/beta-1 2; J rest rest 0 release/beta-1 2; for j in suite rest cost; do seen "done/$j"; done; Q drain ) & work; wait; }
( home held; others release/beta-1 16 ) &
( home cost; measure ) &
( home once; together ) &
( home own; others b 16 ) &
( home limit; export NEXUS_RELEASE_QUIET_S=6; others release/beta-1 24 ) &
( home off; export NEXUS_RELEASE_QUIET_S=0; others release/beta-1 16 ) &
# what `list` says for each thing that can hold the line, from a gate file as the worker writes it
( home words; for by in cores load space release release+cores release+load space+release; do
    echo "{\"since\":1.5,\"seen\":$(date +%s),\"by\":\"$by\",\"why\":\"$by\"}" > "$HOME/mira-queue/gate"; Q list | grep '^held' >> "$HOME/list.txt"; done; rm "$HOME/mira-queue/gate" ) &
wait
for h in held once cost own limit off; do echo "== $h"; grep -E 'started|ended|held|clear' "$TOP/$h/work.log" | cut -c1-190; done; echo '== list'; tail -1 "$TOP/held/list.txt"
python3 -I - "$TOP" <<'PY'
import json, sys
from pathlib import Path
top = Path(sys.argv[1])
def times(home):
    return {p.stem: (d['started'], d['finished'], d.get('rc')) for p in (top / home / 'mira-queue/done').glob('*.json') for d in [json.loads(p.read_text())]}
def said(home, name='list.txt'):
    return (top / home / name).read_text()
t = {h: times(h) for h in ('held', 'once', 'cost', 'own', 'limit', 'off')}
five = {'suite', 'cap', 'long', 'short', 'rest'}
rest = ('cap', 'long', 'short')
checks = {'every job of the six queues ran and passed': all(set(x) == ({'suite', 'rest', 'cost'} if h == 'cost' else five if h == 'once' else five | {'old'}) and all(v[2] == 0 for v in x.values()) for h, x in t.items())}
if checks['every job of the six queues ran and passed']:
    held, once, cost, own, limit, off = (t[h] for h in ('held', 'once', 'cost', 'own', 'limit', 'off'))
    checks.update({
        'the suite started beside a capture that ran, and that one finished': held['suite'][0] < held['old'][1] < held['suite'][1],
        'nothing else started while the suite ran, in no lane': all(held[j][0] >= held['suite'][1] for j in rest),
        "the release's own check started beside it": held['rest'][0] < held['suite'][1],
        'the same when all of them stood in the line together': all(once[j][0] >= once['suite'][1] for j in rest) and once['rest'][0] < once['suite'][1],
        'a check of the release starts beside the suite although a measurement marked first stands before it': cost['suite'][0] < cost['rest'][0] < cost['suite'][1],
        'and that measurement runs when both have ended': cost['cost'][0] >= max(cost['suite'][1], cost['rest'][1]),
        'list says why the line stands, and does not promise the fast lane': 'the suite of release/beta-1 has the machine to itself' in said('held') and 'except jobs with release priority' in said('held') and 'except in the fast lane' not in said('held'),
        'and promises only what starts, whatever else holds the line': [l.split('until that clears')[1].split(';')[0] for l in said('words').splitlines()]
            == [', except in the fast lane', '', '', ', except jobs with release priority', ', except in the fast lane, and there only jobs with release priority', '', ''],
        'and names what can be let through by hand, for the limit that holds the line': [('named with `release`' in l, '`space pass`' in l) for l in said('words').splitlines()]
            == [(True, False), (True, False), (False, True), (False, False), (True, False), (True, False), (False, True)],
        'the log says when the line moves again': 'clear after' in said('held', 'work.log'),
        "a builder's suite holds nobody": all(own[j][0] < own['suite'][1] for j in rest) and 'to itself' not in said('own', 'work.log'),
        'after its limit the line moves although the suite still runs': all(limit['suite'][0] + 6 <= limit[j][0] < limit['suite'][1] for j in rest),
        '0 turns it off': all(off[j][0] < off['suite'][1] for j in rest) and 'to itself' not in said('off', 'work.log'),
        'no gate file is left': not any((top / h / 'mira-queue/gate').exists() for h in t),
    })
for name, ok in checks.items():
    print('ok  ' if ok else 'FAIL', name)
print('ALONE RELEASE TEST', 'PASS' if len(checks) > 1 and all(checks.values()) else 'FAIL', f'{sum(checks.values())}/{len(checks)}')
sys.exit(not (len(checks) > 1 and all(checks.values())))
PY
