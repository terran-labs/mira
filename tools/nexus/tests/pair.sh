#!/bin/bash
# pair.sh <nexus-queue.py>: a before and after pair of one name, on two commits, never runs side by side, in the ordinary line, in the fast lane or with
# one half on another Mac, while other jobs do. What the first left in their folder stands apart in the second's archive, and the cleaning knows it there.
. "$(dirname "$0")/own-folder.sh"
NEW="$1"; HERE="$(cd "$(dirname "$NEW")" && pwd)"; H="$(mktemp -d)" || exit 1; H="$(cd "$H" && pwd -P)"
unset NEXUS_BUSY_LIMIT NEXUS_LOAD_LIMIT NEXUS_QUEUE_JOB; export HOME="$H" PATH="$H/bin:$PATH" NEXUS_NIGHT=off NEXUS_LOAD_FOR_TEST=5 NEXUS_FAST_SLOTS=2
mkdir -p "$H/bin" "$H/mira-runner" "$H/mira-queue/waiting" "$H/mira-queue/running" "$H/mira-out/pair" "$H/mira-out/fast"
echo '{"file": "x.tgz", "by": "thread-one", "sha256": "0", "size": 1, "at": 1, "why": "a list has to be there"}' > "$H/mira-queue/keep.jsonl"
printf '#!/bin/bash\nprintf "a\\nb\\n6 3 92 1 1 1\\n1 1 98 1 1 1\\n"\n' > "$H/bin/iostat"; chmod +x "$H/bin/iostat"
# The stand-in writes what its commit shows, and the pictures of `old` are more than those of `new`, as when a later one fails halfway.
for s in capture run; do cat > "$H/mira-runner/nexus-$s.sh" <<'S'
#!/bin/bash
O="$HOME/mira-out/$2"; mkdir -p "$O/deep"; echo "$1" > "$O/look.png"; [ "$1" = new ] || { echo "$1" > "$O/deep/more.png"; ln "$O/deep/more.png" "$O/deep/same.png"; ln -s look.png "$O/link.png"; }
sleep 3; echo "NEXUS CAPTURE DONE $1 rc=0 wall=3s checkout=fresh out=$O"
S
done
N=$(date +%s); J() { echo "{\"id\":\"$1\",\"kind\":\"v2\",\"type\":\"$2\",\"branch\":\"$1\",\"issues\":[],\"name\":\"$3\",\"args\":[\"$4\",\"$3\",\"--\",\"true\"],\"added\":$((N - $5))}" > "$H/mira-queue/waiting/$1.json"; }
echo mine > "$H/mira-out/pair/note.txt"; sleep 0.1
J pair-old capture pair old 9; J pair-new capture pair new 8; J other capture other old 7; J fast-old run fast old 6; J fast-new run fast new 5
# The other Mac has the first half of a third pair, so the second waits here until that has come back.
echo "{\"id\":\"lent-old\",\"kind\":\"v2\",\"type\":\"capture\",\"host\":\"m5\",\"branch\":\"x\",\"issues\":[],\"name\":\"lent\",\"args\":[\"old\",\"lent\",\"--\",\"true\"],\"added\":$N,\"started\":$N}" > "$H/mira-queue/running/lent-old.json"
J lent-new capture Lent new 4; J pair-3 capture pair new 1  # `Lent`: one folder with `lent` on a disk that takes no notice of case
( for _ in $(seq 150); do [ -e "$H/mira-queue/running/pair-old.json" ] && break; sleep 0.2; done; python3 -I "$NEW" list > "$H/list.txt" 2>/dev/null ) &
HOME="$H" python3 -I "$NEW" lend m5 captures > "$H/lent.txt" 2>/dev/null; HOME="$H" python3 -I "$NEW" lend m5 captures >> "$H/lent.txt" 2>/dev/null
python3 -I "$NEW" work --hours 0.007 --memory 60 > "$H/work.log" 2>&1; wait
python3 -I - "$H" "$HERE" <<'PY'
import importlib.util, json, sys, tarfile
from pathlib import Path
h, here = Path(sys.argv[1]), Path(sys.argv[2])
q = h / 'mira-queue'
j = {f.stem: json.loads(f.read_text()) for f in (q / 'done').glob('*.json')}
def together(a, b): return a in j and b in j and j[a]['started'] < j[b]['finished'] and j[b]['started'] < j[a]['finished']
def held(name):
    with tarfile.open(q / f'results/{name}.tgz') as tar:
        return {m.name: (m.linkname if m.issym() else (tar.extractfile(m).read() or b'').decode().strip()) for m in tar if not m.isdir()}
old, new, log = held('pair-old'), held('pair-new'), (q / 'results/pair-new.log').read_text()
lent = [json.loads(l)['id'] for l in (h / 'lent.txt').read_text().splitlines() if l.startswith('{')]
sys.path.insert(0, str(here)); sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location('tidy', here / 'nexus-tidy.py'); tidy = importlib.util.module_from_spec(spec); spec.loader.exec_module(tidy)
checks = {
    'the pair ran, one after the other': {'pair-old', 'pair-new'} <= set(j) and not together('pair-old', 'pair-new'),
    'another capture ran beside the first': together('pair-old', 'other'),
    'two of one name in the fast lane ran one after the other': {'fast-old', 'fast-new'} <= set(j) and not together('fast-old', 'fast-new'),
    'nothing starts here while the other Mac writes that folder': 'lent-new' not in j and (q / 'waiting/lent-new.json').exists(),
    'nor is the second half lent': 'lent-new' not in lent,
    'the list says what it waits for': 'after lent-old, same folder' in next((l for l in (h / 'list.txt').read_text().splitlines() if l.startswith('waiting  lent-new')), ''),
    'the first one has its own pictures under out': old.get('out/look.png') == 'old' and old.get('out/deep/more.png') == 'old',
    'and what somebody had put there apart': old.get('earlier/note.txt') == 'mine' and 'out/note.txt' not in old,
    'the second one has only its own under out': [n for n in new if n.startswith('out/')] == ['out/look.png'] and new['out/look.png'] == 'new',
    'and those of the first apart, links too': all(new.get(f'earlier/{n}') == v for n, v in (('deep/more.png', 'old'), ('deep/same.png', 'old'), ('link.png', 'look.png'), ('note.txt', 'mine'))),
    'its log says so before its last line': '4 files lay in this folder before the job began, such as deep/more.png' in log and log.splitlines()[-1].startswith('NEXUS CAPTURE DONE'),
    'a first job of its name says nothing of the kind': 'before the job began' not in (q / 'results/other.log').read_text(),
    # Without the second name of one file: a folder with such a pair has always stayed (missing() in nexus-tidy.py).
    'the cleaning finds every file in the last archive': tidy.missing({n: p for n, p in tidy.newest(h / 'mira-out/fast')[1].items() if n != 'deep/same.png'}, q / 'results/fast-new.tgz') == '',
}
for name, ok in checks.items():
    if not ok: print('FAIL', name)
n = sum(checks.values())
if n < len(checks): print((h / 'work.log').read_text()[-3000:], lent, old, new)
print(f"PAIR TEST {'PASS' if n == len(checks) else 'FAIL'} {n}/{len(checks)}"); sys.exit(n < len(checks))
PY
