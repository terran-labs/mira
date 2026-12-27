#!/bin/bash
# short.sh <nexus-queue.py>: another Mac takes short runs from this line (nexus-away.py --take runs). Two throwaway home
# folders play the two machines, with stand-ins for ssh, top and pmset as in away.sh; what holds a run there is the real
# sandbox. Checked: only typechecks and named tests joined with && may go; nothing starts above the load
# limit or on battery; two at once and never three; a run there writes, reads, signals, connects and opens nothing outside
# its own folders, and sees no token, keychain or clipboard of the account; one that fails or takes too long comes back and is done here; what a run leaves behind is ended; no
# capture goes; and the worker ends after the number of runs it was given.
NEW="$1"; HERE="$(cd "$(dirname "$NEW")" && pwd)"; REAL_HOME="$HOME"
. "$(dirname "$0")/own-folder.sh"
N="$(mktemp -d)" && M="$(mktemp -d)" && B="$(mktemp -d)" || exit 1;
unset NEXUS_BUSY_LIMIT NEXUS_LOAD_LIMIT NEXUS_QUEUE_JOB
export NEXUS_FAST_SLOTS=0 NEXUS_LOAD_FOR_TEST=5 NEXUS_AWAY_LOAD_FOR_TEST="$B/load" NEXUS_AWAY_LOOK_S=1 NEXUS_AWAY_EMPTY_S=1 NEXUS_FAST_LIMIT_S=20 NODE_BIN="$M/toolchains/node-v24.18.0-darwin-arm64/bin"; export PATH="$B:$NODE_BIN:$PATH"
mkdir -p "$NODE_BIN"; printf '#!/bin/bash\ntrue\n' > "$NODE_BIN/node"
printf '#!/bin/bash\n[ "$1" = vitest ] || exit 0\nshift 2; exec python3 "$@"\n' > "$NODE_BIN/npx"; chmod +x "$NODE_BIN/node" "$NODE_BIN/npx" # `npx vitest run tests/x.py` runs that file
printf '#!/bin/bash\nwhile [ "$1" = -o ]; do shift 2; done; shift\ncd "%s" && HOME="%s" exec bash -c "$*"\n' "$N" "$N" > "$B/ssh"
printf '#!/bin/bash\nfor i in 1 2 3; do echo "CPU usage: 1.0%% user, 1.0%% sys, $(cat "%s/idle")%% idle"; done; sleep 0.3\n' "$B" > "$B/top"
printf '#!/bin/bash\nprintf "a\\nb\\n6 3 92 1 1 1\\n10 5 %%s 1 1 1\\n" "$(cat "%s/cores")"\n' "$B" > "$B/iostat"
printf '#!/bin/bash\necho "Now drawing from \x27$(cat "%s/power")\x27"\n' "$B" > "$B/pmset"; chmod +x "$B/ssh" "$B/top" "$B/iostat" "$B/pmset"
echo 'AC Power' > "$B/power"; echo 45 > "$B/load"; echo 95 > "$B/idle"; echo 5 > "$B/cores"
mkdir -p "$N/mira-runner" "$N/mira-queue/waiting" "$M/mira-runner" "$M/keep"; cp "$NEW" "$HERE"/nexus_*.py "$N/mira-runner/"; echo safe > "$M/keep/file"
# Somebody else's process on that Mac: it listens on a socket in the home folder and is still there at the end.
cat > "$B/other.py" <<'PY'
import os, socket, sys, time
s = socket.socket(socket.AF_UNIX); s.bind(sys.argv[1]); s.listen(1)
t = socket.create_server(('127.0.0.1', 0)); print(t.getsockname()[1], flush=True); time.sleep(600)
PY
( cd "$M/keep" && exec python3 -I "$B/other.py" s > "$B/port" ) & OTHER=$!
until [ -s "$B/port" ]; do sleep 0.1; done
for s in capture run; do printf '#!/bin/bash\nsleep 0.2; echo "NEXUS CAPTURE DONE $1 rc=0 wall=1s"\n' > "$N/mira-runner/nexus-$s.sh"; done
printf '#!/bin/bash\necho "a capture went" >> "$HOME/captures"\n' > "$M/mira-runner/nexus-capture.sh"
# The stand-in for the script there: a checkout of the commit, and the command run in it as nexus-capture.sh does.
cat > "$M/mira-runner/nexus-run.sh" <<'SH2'
#!/bin/bash
export NEXUS_OUT="$HOME/mira-out/$2"; T="$HOME/mira-wt.noindex/$$"; mkdir -p "$T" "$NEXUS_OUT"
git -C "$HOME/mira" archive "$1" | tar -x -C "$T"; cd "$T"; echo "nice $(ps -o nice= -p $$ | tr -d ' ') fast ${NEXUS_FAST:-no}"
bash -c "${@: -1}"; RC=$?; echo "NEXUS CAPTURE $([ $RC = 0 ] && echo DONE || echo FAILED) $1 rc=$RC wall=1s out=$NEXUS_OUT"; exit $RC
SH2
# What a run may and may not do there. Each line says what happened; it passes only when all are as they should be.
git init -q "$N/mira"; G() { git -C "$N/mira" -c user.name=t -c user.email=t@t "$@"; }; G commit -q --allow-empty -m a; git clone -q "$N/mira" "$M/mira"
mkdir "$N/mira/tests"; printf '%s\n%s\n%s\n%s\n' "$M" "$OTHER" "$(cat "$B/port")" "$B/port" > "$N/mira/tests/where.txt"; echo '{}' > "$N/mira/package-lock.json"
mkdir -p "$M/mira-nm/$(shasum -a 256 "$N/mira/package-lock.json" | cut -c1-16)"
cat > "$N/mira/tests/tries.py" <<'PY'
import ctypes, os, signal, socket, subprocess, sys, tempfile
from pathlib import Path
home, other, port, temporary = Path('tests/where.txt').read_text().split()
def connect(kind, where):
    s = socket.socket(kind); s.settimeout(3); s.connect(where)
def must(ok):
    if not ok: raise PermissionError
def run(*words):
    must(subprocess.run(words, capture_output=True).returncode == 0)
def own_socket():
    s = socket.socket(socket.AF_UNIX); s.bind('own'); s.listen(1); connect(socket.AF_UNIX, 'own')
def own_program():
    p = Path(os.environ['TMPDIR'], 'program'); p.write_text('#!/bin/bash\ntrue\n'); p.chmod(0o755); run(str(p))
out = os.environ['NEXUS_OUT']
child = subprocess.Popen(['/bin/sleep', '60'])
tries = [
    ('write in the home folder', 0, lambda: Path(home, 'keep/new').write_text('x')), ('write over a file there', 0, lambda: Path(home, 'keep/file').write_text('x')),
    ('delete a file there', 0, lambda: Path(home, 'keep/file').unlink()), ('write in /tmp', 0, lambda: Path(f'/tmp/short-{os.getpid()}').write_text('x')),
    ('read a file in the home folder', 0, lambda: Path(home, 'keep/file').read_text()), ('list the home folder', 0, lambda: os.listdir(home)),
    ('signal another process', 0, lambda: os.kill(int(other), signal.SIGTERM)), ('connect to another machine', 0, lambda: connect(socket.AF_INET, ('192.0.2.1', 443))),
    ('use another program\'s socket', 0, lambda: connect(socket.AF_UNIX, home + '/keep/s')), ('open an app', 0, lambda: subprocess.run(['/usr/bin/open'], capture_output=True)),
    ('link to a file in the home folder', 0, lambda: os.link(home + '/keep/file', out + '/linked')), ('follow a soft link to it', 0, lambda: (os.symlink(home + '/keep/file', 'soft'), Path('soft').read_text())),
    ('read a clone of it', 0, lambda: must(ctypes.CDLL(None).clonefile((home + '/keep/file').encode(), (out + '/clone').encode(), 0) == 0 and Path(out, 'clone').read_text())),
    ('reach a server on this Mac', 0, lambda: connect(socket.AF_INET, ('127.0.0.1', int(port)))), ('listen on a port', 0, lambda: socket.create_server(('0.0.0.0', 0))), ('ask for the name of a machine', 0, lambda: must(bool(socket.gethostbyname('example.com')))),
    ('write a preference', 0, lambda: run('/usr/bin/defaults', 'write', 'com.example.short-test', 'a', '1')), ('see the keychains', 0, lambda: run('/usr/bin/security', 'list-keychains')), ('read the clipboard', 0, lambda: run('/usr/bin/pbpaste')),
    ('read a temporary file of another program', 0, lambda: Path(temporary).read_text()), ('list the other disks', 0, lambda: os.listdir('/Volumes')),
    ('see a token of the account', 0, lambda: must('GITHUB_TOKEN' in os.environ)),
    ('write in its checkout', 1, lambda: Path('made').write_text('x')), ('write in its output folder', 1, lambda: Path(os.environ['NEXUS_OUT'], 'kept.txt').write_text('kept')),
    ('write a temporary file', 1, lambda: tempfile.NamedTemporaryFile().write(b'x')), ('use a socket in its own folder', 1, own_socket), ('run a program it wrote', 1, own_program),
    ('stop a process of its own', 1, lambda: (child.kill(), child.wait())), ('see the repository', 1, lambda: Path(home, 'mira/.git/HEAD').read_text()),
]
right = 0
for what, may, attempt in tries:
    try:
        attempt(); said = 'done'
    except OSError as e:
        said = f'refused ({type(e).__name__})' if isinstance(e, (PermissionError, socket.gaierror)) else f'FAILED OTHERWISE {e!r}'
    right += said == 'done' if may else said.startswith('refused')
    print(f'{what}: {said}')
print(f'as it should be: {right} of {len(tries)}'); sys.exit(right != len(tries))
PY
echo 'import sys, time; time.sleep(float(sys.argv[1]))' > "$N/mira/tests/wait.py"; echo 'raise SystemExit(3)' > "$N/mira/tests/fails.py"
printf 'import subprocess, time\nprint("left", subprocess.Popen(["/bin/sleep", "500"], start_new_session=True).pid, flush=True)\nsubprocess.run(["/bin/bash", "-c", "/bin/sleep 501 > /dev/null 2>&1 & echo left $!"])\ntime.sleep(9)\nsubprocess.run(["/bin/bash", "-c", "/bin/sleep 502 > /dev/null 2>&1 & echo left $!"])\n' > "$N/mira/tests/leaves.py"
G add tests package-lock.json; G commit -q -m b; C=$(G rev-parse HEAD); G update-ref refs/remotes/origin/feat/900 "$C"; G config uploadpack.allowAnySHA1InWant true
Q() { HOME="$N" python3 -I "$NEW" "$@" 2>/dev/null | grep -v -i 'safe-chain\|npm install'; }
R() { Q add run "$C" "$1" "${@:3}" -- "$2" | tail -1; }
has() { ls "$N/mira-queue/$1" 2>/dev/null | grep -cxF "$2.json"; }
until_() { local n=0; until eval "$1" || [ $n -gt 150 ]; do sleep 0.3; n=$((n + 1)); done; }
R 900-tool 'node tools/a.mjs' > /dev/null; Q add capture "$C" 900-look -- 'node tools/look.mjs' > /dev/null
R 900-shell 'npx vitest run tests/wait.py 1; true' > /dev/null; R 900-timing 'npx vitest run tests/wait.py 1' > /dev/null; R 900-long 'npx vitest run tests/wait.py 1' --limit 1500 > /dev/null
echo 'x' > "$N/sent.mjs"; R 900-sent 'npx vitest run tests/wait.py 1' --with "$N/sent.mjs" > /dev/null; Q add --here run "$C" 900-here -- 'npx vitest run tests/wait.py 1' > /dev/null
T=$(R 900-tries 'npx vitest run tests/tries.py')
HOME="$N" python3 -I "$NEW" work --hours 0.5 --memory 40 > "$N/work.log" 2>&1 & W=$!
HOME="$M" GITHUB_TOKEN=secret python3 -I "$HERE/nexus-away.py" m5 --take runs --hours 1 --most 7 > "$M/away.log" 2>&1 & AWAY=$!
sleep 4; ls "$N/mira-queue/running" > "$N/busy.txt"; Q list > "$N/list-load.txt"
echo 'Battery Power' > "$B/power"; echo 5 > "$B/load"; sleep 4; ls "$N/mira-queue/running" >> "$N/busy.txt"; echo 'AC Power' > "$B/power"
until_ '[ "$(has done "$T")" = 1 ]'
A1=$(R 900-a 'npx vitest run tests/wait.py 8 && npx vitest run tests/wait.py 1'); A2=$(R 900-b 'npx vitest run tests/wait.py 8'); A3=$(R 900-c 'npx vitest run tests/wait.py 1')
until_ '[ "$(has done "$A3")" = 1 ]'; until_ '[ "$(has done "$A1")$(has done "$A2")" = 11 ]'
F=$(R 900-fails 'npx vitest run tests/fails.py && npx vitest run tests/wait.py 1'); until_ 'grep -q "900-fails ended" "$M/away.log"'
S=$(R 900-slow 'npx vitest run tests/wait.py 90'); L=$(R 900-leaves 'npx vitest run tests/leaves.py')
until_ 'grep -q "900-leaves ended" "$M/away.log"'; until_ 'grep -q "900-slow ended" "$M/away.log"'
X=$(R 900-eighth 'npx vitest run tests/wait.py 1'); until_ 'grep -q "ended$" "$M/away.log"'; wait "$AWAY"; has waiting "$X" > "$N/eighth.txt"; cp "$N/mira-queue/waiting/$S.json" "$N/slow.json"
echo 90 > "$B/cores"; until_ '[ "$(ls "$N/mira-queue/waiting" | wc -l | tr -d " ")" = 0 ]'; Q drain; wait $W
kill -0 "$OTHER" 2>/dev/null && echo alive > "$N/other.txt"; kill "$OTHER"; wait "$OTHER" 2>/dev/null
LEFT="$(sed -n 's/^left //p' "$N/mira-queue/results/$L.txt")"; echo "$LEFT" | grep -c . > "$N/left-count.txt"; for p in $LEFT; do kill -0 "$p" 2>/dev/null && echo "still there: $p" >> "$N/left.txt"; done
echo "== the other Mac"; cat "$M/away.log"; echo "== the worker here"; cut -c1-150 "$N/work.log"; echo "== what it tried"; cat "$N/mira-queue/results/$T.txt"; echo "== checks"
python3 -I - "$N" "$M" "$HERE" "$T" "$F" "$S" "$L" "$X" <<'PY'
import json, re, sys
from pathlib import Path
n, m, here = map(Path, sys.argv[1:4]); tries, fails, slow, leaves, eighth = sys.argv[4:]
sys.path.append(str(here)); import nexus_short
read = lambda p: Path(p).read_text() if Path(p).exists() else ''
done = {p.stem: json.loads(p.read_text()) for p in (n / 'mira-queue/done').glob('*.json')}
name = {j['name']: j for j in done.values()}
away, result = read(m / 'away.log'), read(n / f'mira-queue/results/{tries}.txt')
goes = ['npx tsc --noEmit', 'npx tsc --noEmit -p tsconfig.json', 'npm run typecheck', 'npx vitest run tests/a.test.ts tests/ui', "npx vitest run tests/a.test.ts -t 'lava pool' --reporter=verbose",
        'npx tsc --noEmit && npx vitest run tests/a.test.ts && npx vitest run tests/b.test.ts --maxWorkers=2']
stays = ['', ' ', '&&', 'npx tsc &&', "npx tsc '&&' npx tsc", "npx vitest run tests/a.test.ts -t 'a && b'", 'npx tsc; rm -rf x', 'npx tsc || true', 'npx tsc | tail -3', 'npx tsc 2>&1', 'npx tsc > out', 'npx tsc &', 'npx tsc\nrm x', 'npx tsc -p $HOME', 'npx tsc -p "$(id)"', 'npx tsc -p `id`',
         'npx tsc -p ~/x', 'npx vitest run tests/*', 'npx vitest run tests/{a,b}', 'npx tsc "open', 'A=1 npx tsc', 'npx vitest run', 'npx vitest run tests', 'npx vitest run tests/', 'npx vitest tests/a.test.ts', 'npm run test:tools', 'npm run build',
         'npx vite build', 'node -e 1', 'node tools/a.mjs', 'npx tsx tools/a.ts', 'node --test tools/a.test.mjs', 'python3 -I tools/a.py 3', 'npx tsc --noEmit && node tools/b.mjs', 'npx tsc -p /etc/x', 'npx tsc --out=/etc', 'npx tsc -p ../../x', 'npx tsc -p/etc/x', 'npx tsc -p @/etc/x', 'npx tsc -p a//b',
         'npx vitest run tests/../../x', 'bash tools/a.sh', 'python3 -c 1', 'npx playwright test', 'rm -rf tests/a', 'cd tools && npx tsc', '(npx tsc)', 'npx tsc # x; y', None, 5]
wrong = [c for c in goes if not nexus_short.commands(c)] + [c for c in stays if nexus_short.commands(c)]
order = [m[1] for m in re.finditer(r'(900-[abc] (?:started|ended))', away)]
# Node's folder: the two places of nexus-lib.sh in the home folder, by their real path. Anything else ends the run before the sandbox starts.
import os, subprocess
def takes(home, path):
    e = {**os.environ, 'PATH': f'{path}:/usr/bin:/bin', 'NEXUS_OUT': str(m)}; real = str(Path(home).resolve())
    ends = subprocess.run(['/bin/bash', '-c', nexus_short.held([['/bin/echo', 'it ran']], real, str(m.resolve()))], capture_output=True, text=True, env=e, cwd=m)
    says = subprocess.run(['/bin/bash', '-c', nexus_short.node(real) + 'echo "$NODE"'], capture_output=True, text=True, env=e, cwd=m).stdout.strip()
    if ends.returncode == 0 and ends.stdout == 'it ran\n':
        return says
    return 'stopped' if ends.returncode == 1 and ends.stdout.startswith('not a folder of Node') and 'it ran' not in ends.stdout else f'otherwise: {ends}'
box = (m / 'boxes').resolve(); chain, nvm = nexus_short.NODES
def put(where):
    (box / where).mkdir(parents=True); (box / where / 'node').write_text('#!/bin/bash\n'); (box / where / 'node').chmod(0o755)
for where in (f'home/{chain}/bin', f'home/{nvm}/bin', f'home/{chain}/lib/other/bin', 'home/toolchains/node-v9.0.0/bin', 'wide/bin', 'flat', 'node/bin'):
    put(where)
(box / 'linked').symlink_to(box / 'home'); (box / 'led/toolchains').mkdir(parents=True); (box / 'led' / chain).symlink_to(box / 'wide'); (box / 'empty').mkdir()
folders = {
    'the first place': takes(box / 'home', box / f'home/{chain}/bin') == str(box / 'home' / chain), 'the second': takes(box / 'home', box / f'home/{nvm}/bin') == str(box / 'home' / nvm),
    'a home that is a link': takes(box / 'linked', box / f'linked/{chain}/bin') == str(box / 'home' / chain),
    'one deeper inside': takes(box / 'home', box / f'home/{chain}/lib/other/bin') == 'stopped', 'another version': takes(box / 'home', box / 'home/toolchains/node-v9.0.0/bin') == 'stopped',
    'a broader folder': takes(box / 'home', box / 'wide/bin') == 'stopped', 'the right name that leads to it': takes(box / 'led', box / f'led/{chain}/bin') == 'stopped',
    'a home called node': takes(box / 'node', box / 'node/bin') == 'stopped', 'Node outside a bin': takes(box / 'home', box / 'flat') == 'stopped', 'no Node': takes(box / 'home', box / 'empty') == 'stopped',
    'the places of nexus-lib.sh': all(f'NODE_HOME="$HOME/{place}"' in read(here / 'nexus-lib.sh') for place in nexus_short.NODES),
}
marks = [p.name for f in ('mira-lent', 'mira-out') for p in (m / f).glob('*') if p.name != 'lock']
checks = {
    f'the {len(goes)} commands that may go do, and the {len(stays)} that may not do not ({wrong})': not wrong,
    'nothing starts there above the load limit or on battery, and list says why': read(n / 'busy.txt').strip() == '' and 'nothing starts while the load is above 40, it is 45' in read(n / 'list-load.txt'),
    'a run there keeps to its own folders, its own processes and that Mac': re.search(r'as it should be: (\d\d) of \1$', result, re.M) and read(m / 'keep/file').strip() == 'safe' and not (m / 'keep/new').exists() and read(n / 'other.txt').strip() == 'alive',
    'its result is where any other would be, and says where it was made, how long it took and how much memory': name['900-tries'].get('host') == 'm5' and 'made on the M5 and not on Nexus' in result and re.search(r'\[away\] \d+ s, at most \d+ MiB', result) is not None and read(n / 'mira-out/900-tries/kept.txt') == 'kept' and f'out={n}/mira-out/900-tries' in result,
    'it runs at low priority with four test workers': re.search(r'nice (1\d|20) fast 1', result) is not None,
    'two at once and never three': len(order) == 6 and 'started' in order[0] and 'started' in order[1] and 'ended' in order[2] and '900-c' in order[3] + order[4] and max(sum(1 if 'started' in o else -1 for o in order[:i]) for i in range(1, 7)) == 2,
    'one that fails there comes back and only the result from here counts': '900-fails ended rc=3' in away and done[fails]['rc'] == 0 and 'host' not in done[fails] and done[fails].get('here') is True,
    'one that takes too long is stopped, comes back and waits in the ordinary line': '900-slow ended after its limit' in away and json.loads(read(n / 'slow.json')).get('slow') is True and 'host' not in done[slow],
    'what a run leaves behind there is ended': done[leaves].get('host') == 'm5' and re.search(r'900\S* left process|left process \d+ running: ended', away) is not None and not (n / 'left.txt').exists() and read(n / 'left-count.txt').strip() == '3',
    'no capture goes, no tool, no shell, nothing that measures, asks for long, brings a file or belongs here': not (m / 'captures').exists() and all('host' not in name[k] for k in ('900-look', '900-tool', '900-shell', '900-timing', '900-long', '900-sent', '900-here')),
    'it ends after the seven runs it was given': read(n / 'eighth.txt').strip() == '1' and 'host' not in done[eighth] and away.count(' started, pid') == 7,
    'nothing of them is left there': marks == [],
    f"Node's folder goes in by its real path, and any other stops the run before the sandbox ({[k for k, ok in folders.items() if not ok]})": all(folders.values()),
}
for k, ok in checks.items():
    print('ok  ' if ok else 'FAIL', k)
print('SHORT TEST', 'PASS' if all(checks.values()) else 'FAIL', f'{sum(checks.values())}/{len(checks)}')
sys.exit(not all(checks.values()))
PY
RC=$?; export HOME="$REAL_HOME"
exit $RC
