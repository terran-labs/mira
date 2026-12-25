#!/bin/bash
# stale.sh <nexus-queue.py>: a job whose commit has been overtaken is skipped when it reaches the front, and whoever
# waits for it is told why; the "before" of a comparison still runs. And `add` takes at most 8 waiting jobs for one
# issue, or 4 for each of its threads and 24 in all. In a throwaway home folder with its own small repository and stand-in scripts.
. "$(dirname "$0")/own-folder.sh"
NEW="$1"; H="$(mktemp -d)"; REAL_HOME="$HOME"
export HOME="$H" PATH="$H/bin:$PATH" NEXUS_LOAD_FOR_TEST=5 NEXUS_FAST_SLOTS=1; mkdir -p "$H/bin" "$H/mira-runner" "$H/mira-queue"
unset NEXUS_BUSY_LIMIT NEXUS_LOAD_LIMIT
printf '#!/bin/bash\nprintf "a\\nb\\n6 3 92 1 1 1\\n10 5 85 1 1 1\\n"\n' > "$H/bin/iostat"; chmod +x "$H/bin/iostat"
for s in suite capture run; do printf '#!/bin/bash\nsleep 1; echo "NEXUS CAPTURE DONE x rc=0 wall=1s"\n' > "$H/mira-runner/nexus-$s.sh"; done
G() { git -C "$H/mira" -c user.name=t -c user.email=t@t "$@"; }
C() { G commit -q --allow-empty -m "$1"; G rev-parse HEAD; }
R() { G update-ref "refs/remotes/origin/$1" "$2"; }
Q() { python3 -I "$NEW" "$@" 2>&1 | grep -v -i 'safe-chain\|npm install\|nobody can be told'; }
A() { python3 -I "$NEW" add "$@" 2>/dev/null | tail -1; }
git init -q "$H/mira"; A1=$(C a); B1=$(C b); C1=$(C c)
# Every job is added while its commit is the tip of feat/900; then the branch moves on.
R feat/900 "$A1"
{
  echo "moved $(A capture "$A1" 900-look -- 'node a')"
  echo "shortrun $(A run "$A1" 900-types -- 'node t')"
  echo "named $(A capture "$A1" 900-before -- 'node b')"
  echo "declared $(A --by t1 --base capture "$A1" 900-floor -- 'node c')"
  echo "asked $(A capture "$A1" 900-asked -- 'node d')"
  echo "guest $(A capture "$A1" 906-now -- 'node e')"
} > "$H/ids"
R feat/900 "$C1"; R release/beta-1 "$B1"
Q next --by t "$(awk '/^asked/ {print $2}' "$H/ids")" word > /dev/null
# Jobs that never had a branch: a newer version of the same capture on a later commit, and two different ones.
python3 -I - "$H" "$A1" "$C1" <<'PY'
import json, sys, time
h, a, c = sys.argv[1:]
def job(jid, name, commit, ago, branch=None, kind='capture', **more):
    json.dump({'id': jid, 'kind': 'v2', 'type': kind, 'args': [commit, name, '--', 'node x'], 'added': time.time() - ago, 'branch': branch, 'issues': ['903'], 'name': name, **more}, open(f'{h}/mira-queue/waiting/{jid}.json', 'w'))
job('old-ice', '903-ice', a, 900); job('new-ice', '903-ice-v2', c, 300)
job('part-1', '903-part1', a, 800); job('part-2', '903-part2', c, 200)
job('on-release', '903-ship', a, 700, 'release/beta-1')
# Suites on a branch that came only in a bundle. t2 has merged t1's work and pushed it; t3 has a newer commit of its own.
job('theirs-old', '', a, 900, 'fix/909-work', 'suite', issues=['909'], by='t1', bundled=True); job('theirs-new', '', c, 300, 'feat/900', 'suite', issues=['909'], by='t2')
job('own-old', '', a, 890, 'fix/910-work', 'suite', issues=['910'], by='t3', bundled=True); job('own-new', '', c, 290, 'fix/910-work', 'suite', issues=['910'], by='t3', bundled=True)
PY
Q stale > "$H/list.txt"
( n=0; until [ "$(ls "$H/mira-queue/done" 2>/dev/null | wc -l)" -ge 15 ] || [ $n -gt 120 ]; do sleep 0.5; n=$((n + 1)); done; Q drain ) & Q work --hours 0.05 --memory 60 > "$H/work.log"; wait
Q wait "$(awk '/^moved/ {print $2}' "$H/ids")" > "$H/told.txt"
# 450 jobs that were added after it and ended before it, as on a day when the line is four hours long (#1038).
python3 -I - "$H" <<'PY'
import json, sys, time
for i in range(450):
    json.dump({'id': f'busy-{i}', 'kind': 'v2', 'type': 'run', 'args': ['x'], 'added': time.time(), 'finished': time.time(), 'rc': 0, 'issues': ['907'], 'name': f'907-busy{i}'}, open(f'{sys.argv[1]}/mira-queue/done/busy-{i}.json', 'w'))
PY
A capture "$C1" 900-look -- 'node a' > "$H/readded"; A capture "$C1" 900-look2 -- 'node a' > /dev/null
# The cap.
for i in 1 2 3 4 5 6 7 8; do A capture "$C1" "901-shot$i" -- "node $i" > /dev/null; done
python3 -I "$NEW" add capture "$C1" 901-shot9 -- 'node 9' > "$H/ninth.txt" 2>&1; echo $? > "$H/ninth.rc"
python3 -I "$NEW" add capture "$C1" 901-shot3 -- 'node 3' > "$H/again.txt" 2>&1; echo $? > "$H/again.rc"
python3 -I "$NEW" add run "$C1" 901-types -- 'node t' > /dev/null 2>&1; echo $? > "$H/short.rc"
python3 -I "$NEW" add capture "$C1" 904-other -- 'node o' > /dev/null 2>&1; echo $? > "$H/other.rc"
# The cap when several threads share an issue. T <thread> <name>: adds one capture and prints add's exit.
T() { python3 -I "$NEW" add --by "$1" capture "$C1" "$2" -- "node $2" > "$H/last.txt" 2>&1; echo $?; }
{
  for i in 1 2 3 4 5; do echo "first$i $(T a "908-a$i")"; done   # alone, a thread may pass four
  echo "second1 $(T b 908-b1)"                                   # and does not shut another one out
  echo "first6 $(T a 908-a6)"; cp "$H/last.txt" "$H/first6.txt"
  for i in 2 3 4 5; do echo "second$i $(T b "908-b$i")"; done
  cp "$H/last.txt" "$H/second5.txt"
  for t in c d e; do for i in 1 2 3 4; do echo "$t$i $(T $t "908-$t$i")"; done; done
  for i in 1 2 3 4; do echo "f$i $(T f "908-f$i")"; done         # 5 + 4 + 12 = 21, so f's fourth is the 25th
  cp "$H/last.txt" "$H/f4.txt"
  python3 -I "$NEW" add --by f run "$C1" 908-types -- 'node t' > /dev/null 2>&1; echo "types $?"
} > "$H/shared.txt"
echo "== listing"; cat "$H/list.txt"; echo "== the worker"; grep -v '^$' "$H/work.log" | cut -c1-150; echo "== told"; cat "$H/told.txt"; echo "== the ninth"; cat "$H/ninth.txt"; echo "== a shared issue"; tr '\n' ' ' < "$H/shared.txt"; echo; head -1 "$H/first6.txt"; head -1 "$H/f4.txt"; echo "== checks"
python3 -I - "$H" <<'PY'
import json, sys
from pathlib import Path
h = Path(sys.argv[1]); read = lambda f: (h / f).read_text()
done = {p.stem: json.loads(p.read_text()) for p in (h / 'mira-queue/done').glob('*.json')}
ids = dict(l.split() for l in read('ids').splitlines())
rc = lambda name: done.get(ids.get(name, name), {}).get('rc')
waiting = [json.loads(p.read_text())['name'] for p in (h / 'mira-queue/waiting').glob('*.json')]
line = [json.loads(p.read_text()) for p in (h / 'mira-queue/waiting').glob('*.json')]
shared = dict(l.split() for l in read('shared.txt').splitlines())
again, other = [j for j in line if j['name'] == '900-look'], [j for j in line if j['name'] == '900-look2']
checks = {
    'a capture on a commit its branch has left behind is skipped': rc('moved') == 'stale',
    'and a short run in the fast lane too': rc('shortrun') == 'stale',
    'whoever waits for it is told why and what to do': 'NEXUS SKIPPED stale' in read('told.txt') and 'feat/900 has moved on by 2 commits' in read('told.txt') and '--base' in read('told.txt'),
    'the same capture on the newer commit takes its place in the line however many jobs ended meanwhile, another one does not': [round(j['added'] - done[ids['moved']]['added']) for j in again] == [0] and all(j['added'] - done[ids['moved']]['added'] > 3 for j in other),
    'a "before" by its name still runs': rc('named') == 0,
    'one declared with --base still runs, and keeps its thread': rc('declared') == 0 and done[ids['declared']].get('by') == 't1',
    'one marked next still runs': rc('asked') == 0,
    "another issue's capture on this branch still runs": rc('guest') == 0,
    'an older version of the same capture is skipped for the newer one': rc('old-ice') == 'stale' and rc('new-ice') == 0,
    'part 1 is not an older part 2': rc('part-1') == 0 and rc('part-2') == 0,
    "a suite on a bundle's branch runs, though another thread's newer one contains its commit": rc('theirs-old') == 0 and rc('theirs-new') == 0,
    'and is skipped for a newer one of its own thread': rc('own-old') == 'stale' and rc('own-new') == 0,
    'an older commit of a release branch still runs': rc('on-release') == 0,
    'the listing calls the same jobs stale that the worker skips': {l.split()[1] for l in read('list.txt').splitlines() if l.startswith('stale     ')} == {i for i, j in done.items() if j['rc'] == 'stale'} | {ids['asked']},
    'the ninth waiting job of an issue is refused with the eight and the way out': read('ninth.rc').strip() == '1' and '901-shot8' in read('ninth.txt') and 'into one job' in read('ninth.txt') and '901-shot9' not in waiting,
    'the same job again is not a ninth': read('again.rc').strip() == '0',
    'a short run and another issue are still taken': read('short.rc').strip() == '0' and read('other.rc').strip() == '0' and '901-types' in waiting and '904-other' in waiting,
    'a thread alone on an issue may pass four, and does not shut a second one out': all(shared[f'first{i}'] == '0' for i in range(1, 6)) and shared['second1'] == '0',
    'with a second thread there, each has four': shared['first6'] == '1' and 'this thread has 5 jobs of #908' in read('first6.txt') and '908-b1' not in read('first6.txt') and [shared[f'second{i}'] for i in range(2, 6)] == ['0', '0', '0', '1'] and 'this thread has 4 jobs of #908' in read('second5.txt'),
    'and the issue has 24 in all, short runs not counted': all(shared[f'{t}{i}'] == '0' for t in 'cde' for i in range(1, 5)) and [shared[f'f{i}'] for i in range(1, 5)] == ['0', '0', '0', '1'] and '24 jobs waiting from all its threads' in read('f4.txt') and shared['types'] == '0',
}
for name, ok in checks.items():
    print('ok  ' if ok else 'FAIL', name)
print('STALE TEST', 'PASS' if all(checks.values()) else 'FAIL', f'{sum(checks.values())}/{len(checks)}')
sys.exit(not all(checks.values()))
PY
RC=$?; export HOME="$REAL_HOME"
exit $RC
