#!/bin/bash
# age.sh <nexus-queue.py>: a job that has waited 90 minutes counts as one of an accepted issue, and after three hours as
# one marked next, so nobody has to ask for it by hand. In a throwaway home folder; nothing is started.
NEW="$1"; H="$(mktemp -d)"; REAL_HOME="$HOME"; export HOME="$H"; mkdir -p "$H/mira-queue/waiting"; echo 5 > "$H/mira-queue/accept"
N=$(date +%s)
# J <id> <issue> <minutes ago> [<a mark>]
J() { echo "{\"id\":\"$1\",\"kind\":\"v2\",\"type\":\"capture\",\"branch\":\"b\",\"issues\":[\"$2\"],\"name\":\"$1\",${4:+\"$4\":true,}\"args\":[\"x\",\"$1\",\"--\",\"y\"],\"added\":$((N - $3 * 60))}" > "$H/mira-queue/waiting/$1.json"; }
J old-unlisted 9 185; J new-next 5 1 next; J new-first 9 1 first; J listed-95 5 95; J unlisted-100 9 100; J listed-60 5 60; J unlisted-80 9 80
python3 -I "$NEW" list 2>/dev/null | sed -n 's/^waiting  \([^ ]*\)  [0-9]*\. \(.*\)  .*/\1: \2/p' | tee "$H/order.txt"
python3 -I - "$H/order.txt" <<'PY'
import sys
rows = [l.strip().split(': ') for l in open(sys.argv[1])]
order, word = [r[0] for r in rows], dict(rows)
checks = {
    'an unlisted job of 100 minutes passes a listed one of 95': order.index('unlisted-100') < order.index('listed-95') and word['unlisted-100'] == 'to accept by age',
    'one of 80 minutes does not pass a listed one of 60 yet': order.index('listed-60') < order.index('unlisted-80') and word['unlisted-80'] == 'in turn',
    'one of three hours stands with the jobs marked next, the oldest first': order.index('old-unlisted') < order.index('new-next') and word['old-unlisted'] == 'next by age',
    'a job marked first still goes before it': order[0] == 'new-first',
    'and every job is in the line once': sorted(order) == sorted(['old-unlisted', 'new-next', 'new-first', 'listed-95', 'unlisted-100', 'listed-60', 'unlisted-80']),
}
for k, ok in checks.items():
    print('ok  ' if ok else 'FAIL', k)
print('AGE TEST', 'PASS' if all(checks.values()) else 'FAIL', f'{sum(checks.values())}/{len(checks)}')
PY
export HOME="$REAL_HOME"
