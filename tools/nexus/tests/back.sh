#!/bin/bash
# back.sh <nexus-queue.py>: a result from another Mac arrives twice at once. The connection broke while this machine was
# still putting the first one in place, so the other Mac heard nothing and sent it all again. Checked: the pictures and
# the log in place are whole and those of the first, the second changes nothing, and nothing is left over.
NEW="$1"; N="$(mktemp -d)"; B="$(mktemp -d)"; J=1224-120000-capture-abc; TAR="$(command -v tar)"
mkdir -p "$N"/mira-queue/{waiting,running,done,results,back} "$N/mira-out"; git init -q "$N/mira"
# A slow disk: packing the pictures starts two seconds late.
printf '#!/bin/bash\n[ "$1 $3 $4" != "-C -cf -" ] || sleep 2\nexec "%s" "$@"\n' "$TAR" > "$B/tar"; chmod +x "$B/tar"
Q() { HOME="$N" PATH="$B:$PATH" python3 -I "$NEW" "$@" 2>&1; }
echo "{\"id\":\"$J\",\"kind\":\"v2\",\"type\":\"capture\",\"args\":[\"abc\",\"900-two\",\"--\",\"1\"],\"name\":\"900-two\",\"issues\":[\"900\"],\"added\":1.5,\"host\":\"m5\",\"started\":123.5}" > "$N/mira-queue/running/$J.json"
D="$N/mira-queue/back/$J-123.5"
sent() { mkdir -p "$D/pictures"; head -c "$1" /dev/zero > "$D/pictures/look.png"; echo "$2" > "$D/log.txt"; echo 'NEXUS CAPTURE DONE abc rc=0 wall=1s out=/there/900-two' >> "$D/log.txt"; }
sent 3000000 'the first'; ( Q returned "$J" 0 m5 123.5 > "$N/first.txt"; echo "rc=$?" >> "$N/first.txt" ) & FIRST=$!
sleep 1; sent 1000 'the second, half of it'
Q returned "$J" 0 m5 123.5 > "$N/second.txt"; echo "rc=$?" >> "$N/second.txt"; wait $FIRST
echo "== first"; cat "$N/first.txt"; echo "== second"; cat "$N/second.txt"; echo "== checks"
python3 -I - "$N" "$J" <<'PY'
import json, sys
from pathlib import Path
n, j = Path(sys.argv[1]), sys.argv[2]
q = n / 'mira-queue'
log = (q / f'results/{j}.log').read_text()
done = json.loads((q / f'done/{j}.json').read_text()) if (q / f'done/{j}.json').exists() else {}
checks = {
    'the first result is in place and its picture is whole': (n / 'mira-out/900-two/look.png').stat().st_size == 3000000 and (n / 'first.txt').read_text().endswith('rc=0\n') and done.get('rc') == 0,
    'with its own log': 'the first' in log and 'the second' not in log,
    'the second waited for it and changed nothing': (n / 'second.txt').read_text().endswith('rc=3\n') and 'is not lent to m5 any more' in (n / 'second.txt').read_text(),
    'nothing is left over': not list((q / 'back').iterdir()) and not list((q / 'running').glob('*.json')),
}
for k, ok in checks.items():
    print('ok  ' if ok else 'FAIL', k)
print('BACK TEST', 'PASS' if all(checks.values()) else 'FAIL', f'{sum(checks.values())}/{len(checks)}')
PY
