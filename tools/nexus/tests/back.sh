#!/bin/bash
# back.sh <nexus-queue.py>: a result from another Mac arrives twice at once. The connection broke while this machine was
# still putting the first one in place, so the other Mac heard nothing and sent it all again. Checked: the pictures and
# the log in place are whole and those of the first, the second changes nothing, and nothing is left over. Before that Mac
# sends a result once more it asks whether the job is still its own. And a job that starts in the moment when somebody
# marks it is not put back in the line: it ran twice, over its own record and into its own pictures.
. "$(dirname "$0")/own-folder.sh"
NEW="$1"; N="$(mktemp -d)"; B="$(mktemp -d)"; J=1224-120000-capture-abc; TAR="$(command -v tar)"
mkdir -p "$N"/mira-queue/{waiting,running,done,results,back} "$N/mira-out"; git init -q "$N/mira"
# A slow disk: packing the first one's pictures begins when the second stands at the lock (a minute at most), however long
# Python takes to start on a busy machine.
printf '#!/bin/bash\nn=0; [ "$1 $3 $4" != "-C -cf -" ] || until [ -e "%s" ] || [ $n -gt 600 ]; do sleep 0.1; n=$((n + 1)); done\nexec "%s" "$@"\n' "$N/stood" "$TAR" > "$B/tar"; chmod +x "$B/tar"
Q() { HOME="$N" PATH="$B:$PATH" python3 -I "$NEW" "$@" 2>&1; }
echo "{\"id\":\"$J\",\"kind\":\"v2\",\"type\":\"capture\",\"args\":[\"abc\",\"900-two\",\"--\",\"1\"],\"name\":\"900-two\",\"issues\":[\"900\"],\"added\":1.5,\"host\":\"m5\",\"started\":123.5}" > "$N/mira-queue/running/$J.json"
D="$N/mira-queue/back/$J-123.5"
sent() { mkdir -p "$D/pictures"; head -c "$1" /dev/zero > "$D/pictures/look.png"; echo "$2" > "$D/log.txt"; echo 'NEXUS CAPTURE DONE abc rc=0 wall=1s out=/there/900-two' >> "$D/log.txt"; }
Q lent "$J" m5 123.5; echo "rc=$?" > "$N/lent.txt"; Q lent "$J" m5 99.5; echo "rc=$?" >> "$N/lent.txt"
sent 3000000 'the first'; ( Q returned "$J" 0 m5 123.5 > "$N/first.txt"; echo "rc=$?" >> "$N/first.txt" ) & FIRST=$!
# The second comes when the first has been taken. It tries the lock without waiting first, so that it leaves a mark when it stands there.
n=0; until [ -e "$D.taken" ] || [ $n -gt 600 ]; do sleep 0.1; n=$((n + 1)); done; sent 1000 'the second, half of it'
HOME="$N" PATH="$B:$PATH" python3 -I - "$NEW" "$N/stood" "$J" 0 m5 123.5 > "$N/second.txt" 2>&1 <<'PY'
import fcntl, sys
from pathlib import Path
queue, stood, real = sys.argv[1], Path(sys.argv[2]), fcntl.flock
def flock(file, how):
    try:
        real(file, how | fcntl.LOCK_NB)
    except BlockingIOError:
        if how & fcntl.LOCK_NB:
            raise
        stood.touch()
        real(file, how)
fcntl.flock, sys.argv = flock, [queue, 'returned', *sys.argv[3:]]
exec(compile(open(queue).read(), queue, 'exec'), {'__name__': '__main__', '__file__': queue})
PY
echo "rc=$?" >> "$N/second.txt"; wait $FIRST; Q lent "$J" m5 123.5; echo "rc=$?" >> "$N/lent.txt"
# `next` has just read the record when the worker takes the job: played by a json.loads that moves it.
K=1224-120001-run-abc; for n in 1 2; do echo "{\"id\":\"$K-$n\",\"kind\":\"v2\",\"type\":\"run\",\"args\":[\"abc\",\"901-a\",\"--\",\"1\"],\"name\":\"901-a\",\"issues\":[],\"added\":1.5}" > "$N/mira-queue/waiting/$K-$n.json"; done
HOME="$N" python3 -I - "$NEW" "$K-1" > "$N/race.txt" 2>&1 <<'PY'
import json, os, sys
from pathlib import Path
queue, job = sys.argv[1:]; q, real = Path.home() / 'mira-queue', json.loads
def loads(text, **more):
    record = real(text, **more)
    if isinstance(record, dict) and record.get('id') == job and (q / f'waiting/{job}.json').exists():
        os.rename(q / f'waiting/{job}.json', q / f'running/{job}.json')
    return record
json.loads, sys.argv = loads, [queue, 'next', '--by', 't', job, 'word']
exec(compile(open(queue).read(), queue, 'exec'), {'__name__': '__main__', '__file__': queue})
PY
echo "rc=$?" >> "$N/race.txt"; Q next --by t "$K-2" word > "$N/mark.txt"
echo "== first"; cat "$N/first.txt"; echo "== second"; cat "$N/second.txt"; echo "== race"; cat "$N/race.txt"; echo "== checks"
python3 -I - "$N" "$J" "$K" <<'PY'
import json, sys
from pathlib import Path
n, j, k = Path(sys.argv[1]), *sys.argv[2:]
q = n / 'mira-queue'
log = (q / f'results/{j}.log').read_text()
done = json.loads((q / f'done/{j}.json').read_text()) if (q / f'done/{j}.json').exists() else {}
at = lambda d, i: q / f'{d}/{k}-{i}.json'
checks = {
    'the first result is in place and its picture is whole': (n / 'mira-out/900-two/look.png').stat().st_size == 3000000 and (n / 'first.txt').read_text().endswith('rc=0\n') and done.get('rc') == 0,
    'with its own log': 'the first' in log and 'the second' not in log,
    'the second waited for it and changed nothing': (n / 'stood').exists() and (n / 'second.txt').read_text().endswith('rc=3\n') and 'is not lent to m5 any more' in (n / 'second.txt').read_text(),
    'nothing is left over': not list((q / 'back').iterdir()) and not list((q / 'running').glob(f'{j}*')),
    'that Mac can ask whether a job is still its own': (n / 'lent.txt').read_text().split() == ['rc=0', 'rc=3', 'rc=3'],
    'a job that starts while it is being marked runs once, and whoever marked it is told': not at('waiting', 1).exists() and at('running', 1).exists() and 'next' not in json.loads(at('running', 1).read_text())
        and 'is running already, so nothing was changed' in (n / 'race.txt').read_text() and (n / 'race.txt').read_text().endswith('rc=1\n'),
    'one that waits is marked and still waits': json.loads(at('waiting', 2).read_text()).get('next') is True and not at('running', 2).exists() and 'goes next' in (n / 'mark.txt').read_text(),
}
for k, ok in checks.items():
    print('ok  ' if ok else 'FAIL', k)
print('BACK TEST', 'PASS' if all(checks.values()) else 'FAIL', f'{sum(checks.values())}/{len(checks)}')
sys.exit(not all(checks.values()))
PY
