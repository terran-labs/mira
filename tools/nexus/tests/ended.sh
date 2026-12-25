#!/bin/bash
# ended.sh <nexus-queue.py>: what the queue tells about jobs that ended, for the program that wakes their threads (#1063).
# One line a job, once, oldest first; a cursor that goes on where the last call stopped; and `doubt` for a job that ended
# 0 though its log, or a file it kept, says that something failed. In a throwaway home folder with stand-in scripts.
. "$(dirname "$0")/own-folder.sh"
NEW="$1"; H="$(mktemp -d)"; REAL_HOME="$HOME"
export NEXUS_NIGHT=off NEXUS_LOAD_FOR_TEST=5 NEXUS_BUSY_LIMIT=1000 HOME="$H" PATH="$H/bin:$PATH"; unset NEXUS_LOAD_LIMIT
mkdir -p "$H/bin" "$H/mira-runner" "$H/mira-queue/waiting" "$H/mira-out"
cp "$NEW" "$(dirname "$NEW")"/nexus_*.py "$H/"
printf '#!/bin/bash\nprintf "a\\nb\\n6 3 92 1 1 1\\n10 5 85 1 1 1\\n"\n' > "$H/bin/iostat"; chmod +x "$H/bin/iostat"
# The stand-in prints what the job's command says, keeps what it writes in its folder, and ends as the real one does.
cat > "$H/mira-runner/nexus-run.sh" <<'R'
#!/bin/bash
export NEXUS_OUT="$HOME/mira-out/$2"; mkdir -p "$NEXUS_OUT"
eval "${@: -1}"; rc=$?
echo "NEXUS CAPTURE DONE $1 rc=$rc wall=1s out=$NEXUS_OUT"; exit $rc
R
N=$(date +%s)
J() { python3 -I -c 'import json, sys; i, ago, by, command, now = sys.argv[1:]; print(json.dumps({"id": i, "kind": "v2", "type": "run", "branch": "b", "issues": [], "name": i, "by": by, "args": ["abc", i, "--", command], "added": int(now) - int(ago) * 60}))' "$1" "$2" "$3" "$4" "$N" > "$H/mira-queue/waiting/$1.json"; }
Q() { python3 -I "$NEW" "$@" 2>&1 | grep -v -i 'safe-chain\|npm install'; }
Q ended > "$H/none.txt"
J a-pass 9 thread-a 'printf "\033[32m Tests  7 passed (7)\033[0m\n"'
J b-masked 8 thread-b 'printf "\033[2m      Tests \033[22m \033[31m1 failed\033[39m | 7 passed (8)\n"; for i in $(seq 60); do echo "line $i"; done'
J c-kept 7 thread-c 'echo " Tests  2 failed (2)" > "$NEXUS_OUT/run.log"; echo "wrote it"'
J d-wanted 6 thread-d 'echo " Tests  1 failed (1)"; echo "RED WANT_FAIL=1"; echo " Tests  3 passed (3)"'
J e-broke 5 thread-e 'echo " Tests  1 failed (1)"; (exit 3)'
J f-away 4 thread-f 'true'; J g-later 3 '' 'echo fine'
Q drop f-away 'not needed' > /dev/null
( until [ -e "$H/mira-queue/done/g-later.json" ]; do sleep 0.5; done; Q drain ) > /dev/null &
Q work --hours 0.03 --memory 40 > "$H/work.log"; wait
Q ended --since 0 > "$H/all.txt"
CURSOR="$(tail -1 "$H/all.txt" | python3 -I -c 'import json, sys; print(json.load(sys.stdin)["cursor"])')"
Q ended --since "$CURSOR" > "$H/again.txt"; Q ended > "$H/now.txt"; Q ended --since 99999999 > "$H/beyond.txt"; Q ended --since 7 > "$H/middle.txt"
J h-drop 2 thread-h 'true'; Q drop --by thread-x h-drop 'by somebody else' > /dev/null
Q ended --since "$CURSOR" > "$H/next.txt"
cut -c1-170 "$H/work.log"; echo "== ended"; cut -c1-300 "$H/all.txt"
python3 -I - "$H" "$NEW" <<'PY'
import contextlib, importlib.util, io, json, sys
from pathlib import Path
h = Path(sys.argv[1])
rows = lambda f: [json.loads(l) for l in (h / f).read_text().splitlines()]
every = rows('all.txt')
by = {r.get('id'): r for r in every}
size = (h / 'mira-queue/ended.jsonl').stat().st_size
sys.argv = ['nexus-queue.py', 'away']
spec = importlib.util.spec_from_file_location('q', h / 'nexus-queue.py'); q = importlib.util.module_from_spec(spec)
with contextlib.redirect_stdout(io.StringIO()):
    spec.loader.exec_module(q)
says = lambda text, *command: q.doubt({'args': ['c', *command]}, [text])
# The examples of the collector that judges the same logs (#1063).
FAILS = [' Tests  1 failed | 7 passed (8)', ' Test Files  2 failed (2)', ' Errors  1 error', '\u2139 fail 1', ' FAIL  tests/core/x.test.ts > a', 'src/a.ts(3,1): error TS2322: no', 'TSC=2',
         'tsc exit code 2', 'TYPECHECK_RC=1', 'FAIL phone: black frame', 'FAILED (failures=1)', 'SMOKE desktop FAIL no frame', '=== 2 failed, 3 passed in 1.0s ===']
FINE = [' Tests  0 failed | 7 passed (7)', '\u2139 fail 0', 'TSC=0', 'typecheck rc=0', 'REQUEST FAILED http://127.0.0.1/x', 'PASS 12, 0 FAILED', 'the word FAIL inside a sentence', 'tsc took 2 s',
        '\u2714 a job that ends 0 with failed tests is failed']
wrong = [l for l in FAILS if not says(l)] + [l for l in FINE if says(l)]
if wrong:
    print('judged wrongly:', wrong)
out = io.StringIO()
with contextlib.redirect_stdout(out):
    for i in range(205):
        q.note_end({'id': f'n{i}', 'args': ['c'], 'rc': 0, 'type': 'run'}, 'NEXUS x', None, None)
    q.tell_ended(size)
many = [json.loads(l) for l in out.getvalue().splitlines()]
checks = {
    'before the first job there is only a cursor': rows('none.txt') == [{'cursor': 0}],
    'each job that ended is told once, in the order they ended, and then the cursor': sorted(i for i in by if i) == ['a-pass', 'b-masked', 'c-kept', 'd-wanted', 'e-broke', 'f-away', 'g-later'] and len(every) == 8
        and [r['finished'] for r in every[:-1]] == sorted(r['finished'] for r in every[:-1]) and every[-1] == {'cursor': size - len((h / 'next.txt').read_text().splitlines()[0]) - 1},
    'the thread, the commit, the exit code and the last word are in the line': all(by['e-broke'][k] == v for k, v in (('by', 'thread-e'), ('commit', 'abc'), ('rc', 3), ('type', 'run'), ('host', None))) and by['e-broke']['line'].startswith('NEXUS CAPTURE DONE abc rc=3'),
    'log and result are files that are there': all(Path(by['a-pass'][k]).is_file() for k in ('log', 'result')),
    'a job that ended 0 with a failed test 60 lines further up is doubted': by['b-masked']['rc'] == 0 and by['b-masked']['doubt'] == 'Tests  1 failed | 7 passed (8)',
    'and one whose failure stands only in a file it kept': by['c-kept']['doubt'] == 'Tests  2 failed (2)',
    'a failure that was wanted, a clean pass and a job that says itself that it failed are not': [by[i]['doubt'] for i in ('d-wanted', 'a-pass', 'e-broke')] == [None] * 3,
    'a withdrawn job is told with its reason, and who withdrew it when that was said': by['f-away']['rc'] == 'dropped' and by['f-away']['ended_by'] is None and 'not needed' in by['f-away']['line'] and rows('next.txt')[0]['ended_by'] == 'thread-x',
    'from the cursor on nothing is told twice': rows('again.txt') == [every[-1]] and rows('now.txt') == [every[-1]] and [r.get('id') for r in rows('next.txt')] == ['h-drop', None],
    'a cursor beyond the end goes on from now, and one inside a line with the next whole one': rows('beyond.txt') == [every[-1]] and [r.get('id') for r in rows('middle.txt')] == [r.get('id') for r in every[1:]],
    'it judges the examples of the collector as the collector does': not wrong,
    'a rehearsal aimed at a port where nobody listens is no failure': says('FAIL no answer from 127.0.0.1:9', 'node x --at 127.0.0.1:9') is None and says('FAIL no answer from 127.0.0.1:9', 'node x') is not None,
    'at most 200 in one call, and the cursor stands after the last of them': len(many) == 201 and many[199]['id'] == 'n199' and many[-1]['cursor'] < (h / 'mira-queue/ended.jsonl').stat().st_size,
}
bad = [k for k, v in checks.items() if not v]
for k, v in checks.items():
    print('ok  ' if v else 'FAIL', k)
print(f"ENDED TEST {'PASS' if not bad else 'FAIL'} {len(checks) - len(bad)}/{len(checks)}")
sys.exit(bool(bad))
PY
RC=$?
export HOME="$REAL_HOME"
[ $RC = 0 ] && rm -rf "$H"
exit $RC
