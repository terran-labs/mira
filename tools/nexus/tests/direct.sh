#!/bin/bash
# direct.sh <nexus-queue.py>: a runner script called by hand is refused and prints the `add` line to use; the
# same script started by the queue runs; and a cost run treats a live job that took a lane slot beside the
# queue as a job ahead of it. In a throwaway home folder.
. "$(dirname "$0")/own-folder.sh"
NEW="$1"; SRC="$(cd "$(dirname "$1")" && pwd)"; H="$(mktemp -d)"; REAL_HOME="$HOME"
export NEXUS_FAST_SLOTS=0  # the fast lane has its own test
export NEXUS_NIGHT=off  # the night has its own test (night.sh)
export HOME="$H" PATH="$H/bin:$PATH" NEXUS_LOAD_FOR_TEST=5; unset NEXUS_QUEUE_JOB NEXUS_INNER NEXUS_NESTED
mkdir -p "$H/bin" "$H/mira-runner" "$H/mira-queue/waiting" "$H/mira-locks/suite" "$H/mira-locks/run" "$H/elsewhere"
printf '#!/bin/bash\nprintf "a\\nb\\n6 3 92 1 1 1\\n10 5 85 1 1 1\\n"\n' > "$H/bin/iostat"; chmod +x "$H/bin/iostat"
git init -q "$H/mira"; git -C "$H/mira" -c user.name=t -c user.email=t@t commit -q --allow-empty -m a; A=$(git -C "$H/mira" rev-parse HEAD)

# Part one: the real scripts, called by hand.
cp "$NEW" "$SRC"/nexus_*.py "$H/"  # to ask it a question, further down
cp "$SRC"/nexus-*.sh "$SRC"/heavy.py "$SRC"/legacy_env.py "$H/mira-runner/"
R="$H/mira-runner"
try() { local name="$1"; shift; "$@" > "$H/$name.out" 2>&1; echo "$?" > "$H/$name.rc"; }
try suite bash "$R/nexus-suite.sh" "$A"
try run bash "$R/nexus-run.sh" "$A" check -- 'npm run test:tools'
try capture bash "$R/nexus-capture.sh" "$A" shots -- 'node tools/x.mjs'
try cost bash "$R/nexus-cost.sh" "$A" "$A" noise
try build bash "$R/nexus-build.sh" "$A"
try heavy env MIRA_HEAVY_ROOT="$H/mira-locks/suite" python3 -I "$R/heavy.py" true
try status env MIRA_HEAVY_ROOT="$H/mira-locks/suite" python3 -I "$R/heavy.py" status
try marked env NEXUS_QUEUE_JOB=test MIRA_HEAVY_ROOT="$H/mira-locks/suite" python3 -I "$R/heavy.py" true
try elsewhere env MIRA_HEAVY_ROOT="$H/elsewhere" python3 -I "$R/heavy.py" true
# How long the whole job may take, as the scripts tell heavy.py, which a stand-in python3 prints instead of running it.
printf '#!/bin/bash\necho "whole=$MIRA_HEAVY_TIMEOUT_S"\n' > "$H/elsewhere/python3"; chmod +x "$H/elsewhere/python3"
whole() { env NEXUS_QUEUE_JOB=test PATH="$H/elsewhere:$PATH" "$@" 2>&1 | grep -o 'whole=.*'; }
{ whole bash "$R/nexus-capture.sh" "$A" shots -- 'node tools/x.mjs --limit 9000'; whole bash "$R/nexus-capture.sh" "$A" shots --limit 1800 -- 'node tools/x.mjs'
  whole bash "$R/nexus-capture.sh" "$A" shots --server none --limit 7200 -- 'node tools/x.mjs'; whole bash "$R/nexus-run.sh" "$A" check --limit 3600 -- 'npm run test:tools'
  whole env NEXUS_TIMEOUT_S=60 bash "$R/nexus-capture.sh" "$A" shots --limit 7200 -- 'node tools/x.mjs'; } > "$H/whole.txt"
# When a job will be stopped, as nexus-lib.sh tells it: with nothing inherited, with a later limit around it and with an earlier one.
( eval "$(grep '^deadline()' "$R/nexus-lib.sh")"; now=$(date +%s)
  for had in '' $((now + 9000)) $((now + 60)).5; do ( [ -z "$had" ] && unset MIRA_HEAVY_DEADLINE || export MIRA_HEAVY_DEADLINE="$had"; deadline 900.0; bash -c 'echo $((${MIRA_HEAVY_DEADLINE%.*} - '"$now"'))' ); done ) > "$H/deadline.txt" 2>&1
for n in suite run capture cost build heavy; do echo "== $n rc=$(cat "$H/$n.rc")"; grep -E 'refused|add' "$H/$n.out" | cut -c1-200; done

# Part two: the queue, with stand-in scripts. A live job waits for a suite slot beside the queue; cost-1 is
# first in line and must not start until that job is gone.
for s in suite capture run rest; do printf '#!/bin/bash\necho "mark=${NEXUS_QUEUE_JOB:-none}"; sleep 2; echo "NEXUS CAPTURE DONE x rc=0 wall=2s"\n' > "$R/nexus-$s.sh"; done
printf '#!/bin/bash\necho "[alone 00:00:00] nothing else of ours is running, load 5.0"; sleep 2; echo "NEXUS COST rc=0 out=/none"\n' > "$R/nexus-cost.sh"
# What --limit may ask for: seconds, up to three hours. And a commit that has the two settings of #1103 is not edited.
for l in 900000 0 -5 90m nan 10801 10800; do Q0=$(python3 -I "$NEW" add run "$A" limit-$l --limit $l -- true 2>&1); echo "$l $? $(grep -c 'three hours' <<<"$Q0")"; done > "$H/limits.txt"; rm -f "$H"/mira-queue/waiting/*
# Who may take the fast lane: nobody who starts several programs side by side, also not through a script that calls another.
mkdir -p "$H/mira/tools"; printf '#!/bin/bash\n# one & another\nbash tools/inner.sh "$@" && echo ok 2>&1\n' > "$H/mira/tools/outer.sh"; printf 'npx a & npx b &\nwait\n' > "$H/mira/tools/inner.sh"
printf '#!/bin/bash\n# one & another\nbash tools/missing.sh; npx tsc > x.log 2>&1 && npx vitest run a || exit 1\n' > "$H/mira/tools/plain.sh"; printf 'seq 4 | xargs -n 1 -P 4 npx vitest run\n' > "$H/given.sh"
printf '# caf\351\nnpx tsc\n' > "$H/mira/tools/latin.sh"; cp "$H/given.sh" "$H/shut.sh"; chmod 000 "$H/shut.sh"; mkdir "$H/theirs"; cp "$H/given.sh" "$H/theirs/nexus-lib.sh"  # one in another encoding, one nobody may read
git -C "$H/mira" add tools; git -C "$H/mira" -c user.name=t -c user.email=t@t commit -q -m tools; T=$(git -C "$H/mira" rev-parse HEAD)
S() { local n="$1"; shift; Q0=$(python3 -I "$NEW" add run "$T" "side-$n" "$@" 2>&1); echo "$n $(grep -o '[^ ]* starts several' <<<"$Q0" | cut -d' ' -f1)"; }
{ S and -- 'npx tsc && npx vitest run a 2>&1 | tail -3'; S lone -- 'npx tsc & npx vitest run a; wait'; S outer -- 'bash tools/outer.sh x'; S plain -- 'bash ./tools/plain.sh'; S given --with "$H/given.sh" -- 'bash tools/given.sh'
  S home -- 'bash ~/given.sh'; S build -- '~/mira-runner/nexus-build.sh x'; S both -- '~/mira-runner/nexus-build.sh x & npx tsc; wait'; S theirs --with "$H/theirs/nexus-lib.sh" -- '. ./nexus-lib.sh'; S latin -- 'bash tools/latin.sh'; S shut -- 'bash ~/shut.sh'; S named -- 'npx vitest run tests/parallel-universe.test.ts'; S tool -- 'parallel npx vitest run ::: a b'; python3 -I "$NEW" list | grep -o 'running, [0-9]* waiting'; } > "$H/side.txt" 2>&1; rm -f "$H"/mira-queue/waiting/*
N=$(date +%s)
J() { echo "{\"id\":\"$1\",\"kind\":\"v2\",\"type\":\"$2\",\"branch\":\"b\",\"issues\":[],\"name\":\"$1\",\"args\":[\"x\",\"y\"],\"added\":$((N - $3 * 60))}" > "$H/mira-queue/waiting/$1.json"; }
Q() { python3 -I "$NEW" "$@" 2>&1 | grep -v -i 'safe-chain\|npm install'; }
sleep 9 & OUT=$!
echo "$OUT $N.000 bash by-hand.sh" > "$H/mira-locks/suite/waiting-$OUT"
echo "999999 $N.000 bash long-gone.sh" > "$H/mira-locks/suite/waiting-999999"
J cost-1 cost 40; J run-a run 30
Q work --hours 0.008 --memory 40 | tee "$H/work.log" | cut -c1-170
wait
echo "== checks"
python3 -I - "$H" <<'PY'
import json, re, sys
from pathlib import Path
h = Path(sys.argv[1])
rc = lambda n: (h / f'{n}.rc').read_text().strip()
out = lambda n: (h / f'{n}.out').read_text()
log = (h / 'work.log').read_text()
events = re.findall(r'\] (\S+) (?:\S+ )?(started|ended|waits for a job)', log)
at = {}
for i, e in enumerate(events):
    at.setdefault(e, i)
done = {p.stem: json.loads(p.read_text()) for p in (h / 'mira-queue/done').glob('*.json')}
ran = (h / 'mira-queue/results/run-a.log').read_text() if (h / 'mira-queue/results/run-a.log').exists() else ''
import importlib.util, io, contextlib
sys.argv = ['nexus-queue.py', 'away']
spec = importlib.util.spec_from_file_location('q', h / 'nexus-queue.py'); q = importlib.util.module_from_spec(spec)
with contextlib.redirect_stdout(io.StringIO()):
    spec.loader.exec_module(q)
ends = [q.most({'type': 'capture', 'args': ['c', 'n', *limit, '--', 'x --limit 99999']}) for limit in ((), ('--limit', '1800'), ('--limit', '7200'), ('--limit', '10800'))]
checks = {
    '--limit is refused above three hours, and when it is no number of seconds': (h / 'limits.txt').read_text().split('\n')[:-1] == ['900000 1 1', '0 1 1', '-5 1 1', '90m 1 1', 'nan 1 1', '10801 1 1', '10800 0 0'],
    'more than an hour goes to another Mac only when it was added for one': [q.may_be_lent({'type': 'capture', 'args': ['c', 'n', '--limit', l, '--', 'node tools/x.mjs'], **more}) for l, more in (('3600', {}), ('3601', {}), ('5400', {'away': True}))] == [True, False, True],
    'what starts several programs side by side stays out of the fast lane, also behind two scripts, and is told why': (h / 'side.txt').read_text().split('\n')[:-1]
        == ['and ', 'lone command', 'outer tools/inner.sh', 'plain ', 'given tools/given.sh', 'home ~/given.sh', 'build ', 'both command', 'theirs ./nexus-lib.sh', 'latin ', 'shut read', 'named ', 'tool command', 'running, 5 waiting'],
    'and the queue ends it later than that, never before': ends == [7200, 7200, 8400, 12000] and q.most({'type': 'suite', 'args': ['c']}) == 7200,
    'and is told when it will be stopped, by its own limit or by an earlier one around it': [abs(int(got) - want) <= 2 for got, want in zip((h / 'deadline.txt').read_text().split(), (900, 900, 60))] == [True] * 3,
    'a job may take as long as its --limit asks and 15 minutes more, and never less than 45 minutes': (h / 'whole.txt').read_text().split() == ['whole=2700', 'whole=2700', 'whole=8100', 'whole=4500', 'whole=60'],
    'a suite by hand is refused with its add line': rc('suite') == '2' and 'nexus-queue.py add suite ' in out('suite'),
    'a run by hand is refused with its add line': rc('run') == '2' and re.search(r"add run \w+ check -- npm\\ run\\ test:tools", out('run')) is not None,
    'a capture by hand is refused with its add line': rc('capture') == '2' and 'nexus-queue.py add capture ' in out('capture'),
    'a cost run by hand is refused with its add line': rc('cost') == '2' and 'nexus-queue.py add cost ' in out('cost'),
    'a build by hand is refused and told to go in a run': rc('build') == '2' and 'nexus-queue.py add run ' in out('build'),
    'heavy.py by hand is refused for a lane slot': rc('heavy') not in ('0', '') and 'nexus-queue.py add' in out('heavy'),
    'heavy.py status still answers': rc('status') == '0',
    'heavy.py runs for a job the queue marked': rc('marked') == '0',
    'heavy.py outside the lane folders is untouched': rc('elsewhere') == '0',
    'the queue marks what it starts': 'mark=run-a' in ran,
    'the cost run waited for the job beside the queue': at.get(('cost-1', 'waits for a job')) is not None and 'by-hand.sh' in log,
    'a dead waiter is not counted': 'long-gone.sh' not in log,
    'the line moved on while it waited': at.get(('run-a', 'started'), 99) < at.get(('cost-1', 'started'), -1),
    'the cost run started once that job was gone and measured': done.get('cost-1', {}).get('rc') == 0,
}
for name, ok in checks.items():
    print('ok  ' if ok else 'FAIL', name)
print('DIRECT TEST', 'PASS' if all(checks.values()) else 'FAIL', f'{sum(checks.values())}/{len(checks)}')
sys.exit(not all(checks.values()))
PY
RC=$?; export HOME="$REAL_HOME"
exit $RC
