#!/bin/bash
# age.sh <nexus-queue.py>: a job that has waited 90 minutes counts as one of an accepted issue, and after three hours it
# goes right behind those marked next, so nobody has to ask for it by hand. `first` stands before all of them and is only
# for a job of a thread on the list `operator`. In a throwaway home folder; nothing is started.
. "$(dirname "$0")/own-folder.sh"
NEW="$1"; H="$(mktemp -d)"; REAL_HOME="$HOME"; export HOME="$H"; mkdir -p "$H/mira-queue/waiting"; echo 5 > "$H/mira-queue/accept"
N=$(date +%s)
# J <id> <issue> <minutes ago> [<a mark>]
J() { echo "{\"id\":\"$1\",\"kind\":\"v2\",\"type\":\"capture\",\"branch\":\"b\",\"issues\":[\"$2\"],\"name\":\"$1\",${4:+\"$4\":true,}\"args\":[\"x\",\"$1\",\"--\",\"y\"],\"added\":$((N - $3 * 60))}" > "$H/mira-queue/waiting/$1.json"; }
J old-unlisted 9 185; J new-next 5 1 next; J new-first 9 1 first; J listed-95 5 95; J unlisted-100 9 100; J listed-60 5 60; J unlisted-80 9 80
python3 -I "$NEW" list 2>/dev/null | sed -n 's/^waiting  \([^ ]*\)  [0-9]*\. \(.*\)  .*/\1: \2/p' | tee "$H/order.txt"
# One job of the operator's thread, one of a builder's and one of nobody's: only the first may be marked first.
Q() { python3 -I "$NEW" "$@" 2>&1 | grep -v -i 'safe-chain\|npm install'; }
Q operator add thread-op > /dev/null
for who in op builder; do J by-$who 9 1; sed -i.bak "s/\"id\"/\"by\":\"thread-$who\",\"id\"/" "$H/mira-queue/waiting/by-$who.json"; done; J by-none 9 1; rm "$H"/mira-queue/waiting/*.bak
for j in by-op by-builder by-none gone; do Q first $j; done > "$H/first.txt"; grep -l '"first": *true' "$H"/mira-queue/waiting/by-*.json > "$H/marked.txt"
Q next --by thread-builder by-builder word >> "$H/first.txt"; Q drop by-none its commit is on no branch > "$H/dropped.txt"; [ -e "$H/mira-queue/waiting/by-none.json" ] || cat "$H/mira-queue/results/by-none.txt" >> "$H/dropped.txt"; for what in drop 'next --by thread-builder' release; do Q $what gone; done > "$H/gone.txt"; cat "$H/first.txt" "$H/gone.txt"
python3 -I - "$H/order.txt" "$H/first.txt" "$H/marked.txt" "$H/gone.txt" "$H/dropped.txt" <<'PY'
import sys
first, marked, gone, dropped = (open(f).read() for f in sys.argv[2:6])
rows = [l.strip().split(': ') for l in open(sys.argv[1])]
order, word = [r[0] for r in rows], dict(rows)
checks = {
    'an unlisted job of 100 minutes passes a listed one of 95': order.index('unlisted-100') < order.index('listed-95') and word['unlisted-100'] == 'to accept by age',
    'one of 80 minutes does not pass a listed one of 60 yet': order.index('listed-60') < order.index('unlisted-80') and word['unlisted-80'] == 'in turn',
    'one of three hours goes right behind the job marked next, however young that is': order[1:3] == ['new-next', 'old-unlisted'] and word['old-unlisted'] == 'next by age',
    'a job marked first still goes before it': order[0] == 'new-first',
    "`first` is taken for the operator's own job": 'by-op goes first' in first and marked.split() and marked.strip().endswith('by-op.json') and len(marked.split()) == 1,
    'and refused for any other, with what to do instead': 'by-builder was added by thread-builder' in first and 'by-none was added without --by' in first and first.count('nexus-queue.py next --by <your thread id> by-') == 2 and 'by-builder goes next' in first,
    'a withdrawn job leaves a result that says why': 'by-none withdrawn' in dropped and 'NEXUS DROPPED by-none: withdrawn before it started, because its commit is on no branch' in dropped and 'rc=dropped' in dropped,
    'a job that is not there is said in one line': gone.splitlines() == ['no job gone'] * 3 and 'Traceback' not in first,
    'and every job is in the line once': sorted(order) == sorted(['old-unlisted', 'new-next', 'new-first', 'listed-95', 'unlisted-100', 'listed-60', 'unlisted-80']),
}
for k, ok in checks.items():
    print('ok  ' if ok else 'FAIL', k)
print('AGE TEST', 'PASS' if all(checks.values()) else 'FAIL', f'{sum(checks.values())}/{len(checks)}')
sys.exit(not all(checks.values()))
PY
RC=$?; export HOME="$REAL_HOME"
exit $RC
