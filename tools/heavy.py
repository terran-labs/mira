"""Unix job slots. Roll out only after all previous shell wrappers have drained."""
import os as _os, sys as _sys; _sys.path.insert(0, _os.path.dirname(_os.path.abspath(__file__))); import legacy_env  # noqa: E401,E702,F401  legacy environment names, see docs/NAMES.md
import fcntl
import glob
import json
import re
import os
import shlex
import shutil
from pathlib import Path
import signal
import subprocess
import sys
import time
import uuid

# Host sessions can have different TMPDIRs. All must see the same slots and release hold.
root = Path(os.environ.get('MIRA_HEAVY_ROOT') or '/tmp/syn3h-heavy-v2')
root.mkdir(parents=True, exist_ok=True)
# One heavy slot and one fast slot (#1050). This machine is also the Host the owner talks to: on
# 24 December 2026 three heavy and two fast slots, a release's own suite and thirty live threads held
# its load between 36 and 59 on 12 cores, and his answers took 10 to 30 seconds to register. His words:
# "This box needs to be responsive at all times." Suites, builds and captures go to Nexus (see
# nexus_line below); what is left here runs one at a time.
slots = int(os.environ.get('MIRA_HEAVY_SLOTS', '1'))
# One slot more than that, which only a release's own job may take. A preview server or a phone job can hold the one
# heavy slot for hours, and a release waited behind it without limit (#1050). It takes this one instead, and its
# quiet phase still waits up to ten minutes for a neighbour that is working.
RELEASE_SLOT = slots + 1
fast_slots = int(os.environ.get('MIRA_HEAVY_FAST_SLOTS', '1'))
hold = root / 'hold'
HOLD_MAX_AGE = 3 * 3600
log = root / 'heavy.log'

# One job's overall time limit, in seconds (0: none). A hung job held a slot for 84 minutes on
# 25 November. Past the limit heavy stops that job's own process group, frees the slot and logs
# who and what. The release passes its own, longer limit (tools/release.sh), as may long proofs.
TIMEOUT_S = float(os.environ.get('MIRA_HEAVY_TIMEOUT_S', '1800'))

# A job that used under a twentieth of one core over this many seconds is idle. It is named in status and in
# heavy.log and keeps its slot, but a release going quiet does not wait for it: on 23 December one waited its full
# ten minutes for a file server with a phone at the other end (#918). Never refused, never stopped.
IDLE_S = float(os.environ.get('MIRA_HEAVY_IDLE_S', '300'))
IDLE_CORES = .05


def alive(pid):
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True


def age(start):
    seconds = int(time.time() - start)
    return f'{seconds // 3600}h{seconds // 60 % 60:02d}m' if seconds >= 3600 else f'{seconds // 60}m{seconds % 60:02d}s'


def record(path):
    """pid, start time (or None for an owner file written before start times), command."""
    parts = path.read_text().split()
    pid = int(parts[0])
    if path.name.endswith('.owner'):
        parts = parts[2:]  # the owner's token
    else:
        parts = parts[1:]
    start = float(parts[0]) if parts and parts[0].replace('.', '', 1).isdigit() and float(parts[0]) > 1e9 else None
    return pid, start, ' '.join(parts[1:] if start is not None else parts)


def slot_free(i, prefix='slot'):
    """Whether a slot's kernel lock can be taken now (taken and let go at once)."""
    try:
        with open(root / f'{prefix}-{i}.lock', 'a+') as probe:
            fcntl.flock(probe, fcntl.LOCK_EX | fcntl.LOCK_NB)
            fcntl.flock(probe, fcntl.LOCK_UN)
            return True
    except BlockingIOError:
        return False


def lsof_holders(path):
    """PIDs other than our own holding `path` according to lsof, or [] on error."""
    try:
        out = subprocess.run(['lsof', '-t', str(path)], capture_output=True, text=True, timeout=5).stdout.split()
    except (OSError, subprocess.SubprocessError):
        out = []
    return [p for p in out if p != str(os.getpid())]


def slot_status_line(label, lock_path, owner_path):
    """Describe one slot accurately using its kernel lock and lsof rather than owner receipts alone."""
    if not lock_path.exists():
        if owner_path.exists():
            try:
                pid, _, _ = record(owner_path)
            except (FileNotFoundError, ValueError, IndexError):
                pid = None
            if pid is None or not alive(pid):
                owner_path.unlink(missing_ok=True)
        return f'  {label}: free'
    probe = open(lock_path, 'a+')
    try:
        fcntl.flock(probe, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        # Close our probe descriptor first so lsof never sees it, then read owner or fall back to lsof.
        probe.close()
        try:
            pid, start, command = record(owner_path)
            when = age(start or owner_path.stat().st_mtime)  # an older owner file: written at its start
            if alive(pid):
                idle = idle_since(owner_path)
                return f'  {label}: pid {pid}, {when}{f", idle for {age(idle)}" if idle else ""}: {command[:160]}'
            held = lsof_holders(lock_path)
            suffix = f': pid {", ".join(held)}' if held else ''
            return f'  {label}: held by a leftover of a finished job{suffix} (from pid {pid} gone, {when}: {command[:160]})'
        except (FileNotFoundError, ValueError, IndexError):
            held = lsof_holders(lock_path)
            suffix = f': pid {", ".join(held)}' if held else ''
            return f'  {label}: held by a leftover of a finished job{suffix}'
    # The kernel lock is free: remove any stale owner file left by a killed wrapper before releasing.
    try:
        owner_path.unlink(missing_ok=True)
        fcntl.flock(probe, fcntl.LOCK_UN)
    finally:
        probe.close()
    return f'  {label}: free'


def who(path):
    """Whose job it is, from the note beside its owner file: the agent that started it and the folder it runs in."""
    try:
        return path.with_suffix('.who').read_text().strip()
    except FileNotFoundError:
        return ''


def idle_since(owner_path):
    """When the job now holding this slot went idle, or None. The mark names the job's PID, so one left behind by
    a killed wrapper says nothing about the next job."""
    try:
        pid, since = owner_path.with_suffix('.idle').read_text().split()
        return float(since) if int(pid) == record(owner_path)[0] and alive(int(pid)) else None
    except (FileNotFoundError, ValueError, IndexError):
        return None


class IdleWatch:
    """Marks this job's slot while the job and everything under it use next to no processor time."""

    def __init__(self, child, owner):
        self.child, self.owner, self.mark = child, owner, owner.with_suffix('.idle')
        self.every = max(.2, IDLE_S / 10)
        self.used, self.last = 0.0, self.times()  # seconds so far, and of each process when last read
        self.seen = [(time.time(), 0.0)]

    def times(self):
        """Processor seconds of each process in the job: below it in the tree, or in its group."""
        out = subprocess.run(['ps', '-Ao', 'pid=,ppid=,pgid=,time='], capture_output=True, text=True, timeout=120).stdout
        rows = {int(pid): (int(ppid), int(pgid), spent) for pid, ppid, pgid, spent in (l.split() for l in out.splitlines() if len(l.split()) == 4)}
        children = {}
        for pid, (ppid, _, _) in rows.items():
            children.setdefault(ppid, []).append(pid)
        job, todo = set(), [self.child.pid, *(p for p, r in rows.items() if r[1] == self.child.pid)]
        while todo:
            pid = todo.pop()
            if pid in rows and pid not in job:
                job.add(pid)
                todo += children.get(pid, [])
        seconds = {}
        for pid in job:
            total = 0.0
            for part in rows[pid][2].replace('-', ':').split(':'):  # 1-02:03:04.05, or 3:04.05
                total = total * 60 + float(part)
            seconds[pid] = total
        return seconds

    def look(self):
        try:
            now = self.times()
        except (OSError, ValueError, subprocess.SubprocessError):
            return  # a job is never disturbed because it could not be watched
        self.used += sum(max(0.0, spent - self.last.get(pid, 0.0)) for pid, spent in now.items())
        self.last = now
        at = time.time()
        self.seen.append((at, self.used))
        while len(self.seen) > 2 and at - self.seen[1][0] >= IDLE_S:
            self.seen.pop(0)
        began, before = self.seen[0]
        if at - began < IDLE_S:
            return
        if (self.used - before) / (at - began) >= IDLE_CORES:
            self.mark.unlink(missing_ok=True)
        elif idle_since(self.owner) is None:
            draft = self.mark.with_suffix('.idle-draft')
            draft.write_text(f'{os.getpid()} {began:.0f}\n')
            os.replace(draft, self.mark)
            with open(log, 'a') as f:
                f.write(f'{time.strftime("%Y-%m-%d %H:%M:%S")} heavy: idle in {self.owner.stem} for {age(began)}, {who(self.owner)}: {" ".join(sys.argv[1:])[:300]}\n')


def reap(group, grace=3.0):
    """Stop what is left of a job's own process group once its command has ended (or been
    stopped): TERM, up to `grace` seconds, then KILL. Only that group: a process that left it
    (setsid) is not chased, and status shows it if it still holds a slot."""
    for sig in (signal.SIGTERM, signal.SIGKILL):
        try:
            os.killpg(group, sig)
        except (ProcessLookupError, PermissionError):
            return
        deadline = time.time() + grace
        while time.time() < deadline:
            try:
                os.killpg(group, 0)
            except (ProcessLookupError, PermissionError):
                return
            time.sleep(0.1)


def waiter_lines(wait_prefix, is_fast=False):
    lines = []
    for path in sorted(root.glob(f'{wait_prefix}*')):
        try:
            pid, start, command = record(path)
        except (FileNotFoundError, ValueError, IndexError):
            continue
        if alive(pid):
            tail = path.name[len(wait_prefix):]
            tags = ['fast'] if is_fast else []
            if tail.startswith('r-'):
                tags.append('release')
            elif tail.startswith('p-'):
                tags.append('priority')
            suffix = f' ({", ".join(tags)})' if tags else ''
            lines.append(f'  waiting{suffix}: pid {pid}, {age(start) if start else "?"}: {command[:160]}')
        else:
            path.unlink(missing_ok=True)  # a waiter that died without tidying up
    return lines


def status():
    """Who holds each slot and for how long, who waits, and any release hold. Takes no slot."""
    print(f'heavy: {slots} slots, {fast_slots} fast slots under {root}')
    for i in range(1, slots + 1):
        print(slot_status_line(f'slot {i}', root / f'slot-{i}.lock', root / f'slot-{i}.owner'))
    print(slot_status_line('release slot', root / f'slot-{RELEASE_SLOT}.lock', root / f'slot-{RELEASE_SLOT}.owner'))
    for i in range(1, fast_slots + 1):
        print(slot_status_line(f'fast {i}', root / f'fast-{i}.lock', root / f'fast-{i}.owner'))
    waiters = waiter_lines('waiting-') + waiter_lines('fast-waiting-', is_fast=True)
    print('\n'.join(waiters) if waiters else '  nobody waiting')
    phase = hold_phase()
    print('  release hold: none' if phase is None else f'  release hold: {phase or "full"} ({hold.read_text().split()[0]})')


if sys.argv[1:] == ['status']:
    os.environ.pop('MIRA_HEAVY_RELEASE', None)  # report the hold as other jobs see it
if slots < 1 or fast_slots < 1 or not sys.argv[1:]:
    sys.exit('heavy: a positive slot count and a command are required')


# Programs that only start another one: their flags that take a value, and the plain words that stand before the
# command (the time, for timeout). A suite behind `timeout 900` or `nice` is still a suite (#1050).
WRAPPERS = {
    **dict.fromkeys(('timeout', 'gtimeout'), (('-s', '--signal', '-k', '--kill-after'), 1)),
    **dict.fromkeys(('nice', 'gnice'), (('-n', '--adjustment'), 0)),
    **dict.fromkeys(('nohup', 'command', 'builtin', 'noglob', 'setsid'), ((), 0)),
    **dict.fromkeys(('time', 'gtime'), (('-o', '-f'), 0)),
    'exec': (('-a',), 0),
    'caffeinate': (('-t', '-w'), 0),
    'stdbuf': (('-i', '-o', '-e'), 0),
    'taskpolicy': (('-c', '-d', '-g', '-l', '-t'), 0),
}


def _after_env(args):
    """What `env [flags] [NAME=value...]` runs."""
    i = 1
    while i < len(args):
        tok = args[i]
        if tok == '--':
            i += 1
            break
        if tok in ('-S', '--split-string'):
            return shlex.split(args[i + 1] if i + 1 < len(args) else '') + args[i + 2:]
        if tok in ('-u', '-C', '--unset', '--chdir'):
            i += 2
            continue
        if tok.startswith('-') and len(tok) > 1:
            i += 1
            continue
        if '=' in tok and not tok.startswith('/'):
            i += 1
            continue
        break
    return args[i:]


def unwrap(argv):
    """The command itself, without env, timeout, nice and the like before it, or [] when there is none."""
    args = list(argv)
    while args:
        name = os.path.basename(args[0])
        if re.match(r'[A-Za-z_]\w*\+?=', args[0]):  # NAME=value before a command, in a shell
            args = args[1:]
        elif name == 'env':
            args = _after_env(args)
        elif name == 'command' and args[1:2] and args[1] in ('-v', '-V'):
            return []  # it only asks where a program is
        elif name in WRAPPERS:
            flags, words = WRAPPERS[name]
            i = _next_arg(args, 1, flags)
            args = args[i + words:] if i >= 0 else []
        else:
            break
    return args


def _next_arg(args, idx, value_flags, stop_flags=()):
    """Advance past leading flags in args starting at idx; return index or -1 if stopped/missing."""
    i = idx
    while i < len(args):
        tok = args[i]
        if tok == '--':
            return i + 1 if i + 1 < len(args) else -1
        if tok in stop_flags:
            return -1
        if tok in value_flags:
            i += 2
            continue
        if tok.startswith('-'):
            i += 1
            continue
        return i
    return -1


# Vitest flags that take no value. Any other flag written without '=' is taken to swallow the next
# word, so a flag missing here can only send a run to the heavy lane, never a full suite to the fast.
VITEST_SWITCHES = {'--', '--run', '--silent', '--coverage', '--globals', '--dom', '--passWithNoTests', '--allowOnly',
                   '--hideSkippedTests', '--expandSnapshotDiff', '-w', '--watch', '-u', '--update'}


MOST_NAMED = 100  # test files one run may name; a pattern the shell filled in can name all of them


def vitest_lane(args, at=Path('.')):
    """'fast' only when the run names its tests: with no file filter, or the whole tests folder,
    `vitest run` is the full suite, and two of those once shared the machine (#832). A filter matches any
    part of a path, so one that every test file's path holds, such as `test` or `.test.ts`, names nothing. A pattern
    is filled in from the folder the run starts in, `at`. One that matches nothing there counts as the name in it:
    Vitest then runs no file and says so."""
    def names(tok):
        # A folder that a pattern finds stands for the test files in it: `tests/*` names 22 folders and is the full suite.
        found = [f for n in glob.glob(str(at / tok)) for f in (map(str, Path(n).rglob('*.test.*')) if os.path.isdir(n) else [n])] if '*' in tok else [tok]
        said = [part for part in tok.replace('*', '').split('/') if part not in 'tests' and part not in '.test.ts']
        return [os.path.basename(os.path.normpath(n)) for n in found] or said[:1] or ['tests']

    named = []
    i = 1 if args[:1] and args[0] in ('run', 'watch', 'dev', 'related', 'bench', 'list') else 0
    while i < len(args):
        tok = args[i]
        if not tok.startswith('-'):
            named += names(tok)
        elif '=' not in tok and tok not in VITEST_SWITCHES and not tok.startswith('--no-'):
            i += 1
        i += 1
    everything = len(named) > MOST_NAMED or any(n in 'tests' or n in '.test.ts' for n in named)
    return 'fast' if named and not everything else 'heavy'


def classify_lane(argv):
    """Route typechecks and unit runs that name their tests to the fast lane; keep full suites,
    browsers, builds and shells heavy."""
    args = unwrap(argv)
    if not args:
        return 'heavy'
    cmd = os.path.basename(args[0])
    rest = args[1:]
    if cmd == 'vitest':
        return vitest_lane(rest)
    if cmd in ('tsc', 'pytest'):
        return 'fast'
    if cmd in ('npx', 'pnpx'):
        i = _next_arg(rest, 0, ('-p', '--package', '--prefix', '-C', '--cache'), stop_flags=('-c', '--call'))
        if i >= 0 and os.path.basename(rest[i]) == 'vitest':
            return vitest_lane(rest[i + 1:])
        if i >= 0 and os.path.basename(rest[i]) == 'tsc':
            return 'fast'
        return 'heavy'
    if cmd == 'npm':
        i = _next_arg(rest, 0, ('--prefix', '-C', '--cache', '--workspace', '-w'))
        if i < 0:
            return 'heavy'
        sub = rest[i]
        # `npm test` is the full suite (package.json), whatever arguments follow: heavy.
        if sub in ('run', 'run-script'):
            j = _next_arg(rest, i + 1, ('--prefix', '-C'))
            if j >= 0 and rest[j] in ('typecheck', 'test:tools'):
                return 'fast'
        return 'heavy'
    if cmd == 'node':
        i = 0
        test_flag = False
        while i < len(rest):
            tok = rest[i]
            if tok == '--':
                break
            if tok == '--test' or tok.startswith('--test-'):
                test_flag = True
                i += 1
                continue
            if tok in ('-r', '--require', '--import', '--loader', '-e', '--eval', '-p', '--print', '-C', '--conditions'):
                i += 2
                continue
            if tok.startswith('-'):
                i += 1
                continue
            break
        return 'fast' if test_flag else 'heavy'
    if cmd == 'python' or cmd.startswith('python3'):
        i = 0
        while i < len(rest):
            tok = rest[i]
            if tok == '--':
                i += 1
                break
            if tok in ('-c', '-'):
                return 'heavy'
            if tok == '-m':
                return 'fast' if i + 1 < len(rest) and rest[i + 1] in ('unittest', 'pytest') else 'heavy'
            if tok in ('-W', '-X', '--check-hash-based-pycs'):
                i += 2
                continue
            if tok.startswith('-'):
                i += 1
                continue
            break
        if i < len(rest):
            name = os.path.basename(rest[i])
            if name.endswith(('.test.py', '_test.py')) or (name.startswith('test_') and name.endswith('.py')):
                return 'fast'
        return 'heavy'
    return 'heavy'


# Work that does need this machine names itself in MIRA_HEAVY_NEEDS_MAC and is not refused below: what the name
# stands for, and the kinds of job it lets through. A suite needs this machine for none of them.
NEEDS_MAC = {
    'pixel': ("serving a build to the USB-connected Pixel", ('build', 'capture')),
    'shader-probe': ("a production shader probe that needs this machine's GPU", ('capture',)),
    'owner-preview': ("a preview server the owner asked for", ('build',)),
}
BROWSER_WORDS = ('playwright', 'puppeteer')
SCRIPT_NAME = re.compile(r"""['"`]([\w@./-]+\.[cm]?[jt]s)['"`]""")


def _drives_a_browser(file, at, deeper=True):
    """True when this script drives a browser on this machine: it imports Playwright or Puppeteer, or a script it
    imports or starts by name does. Read from the files themselves, so a new capture tool is caught without a list
    to keep; one step further than the script itself, because tools/lobby-captures.mjs, cinema-batch.mjs and
    cinema-edit/bin/week.mjs only start or import the one that opens it (#1050). A script that talks to a phone over
    USB (it calls adb) drives the phone's browser, which only this machine can reach, so it is not one."""
    try:
        text = file.read_text(errors='replace')[:400_000]
    except OSError:
        return False
    if re.search(r'\badb\b', text):
        return False
    if any(word in text for word in BROWSER_WORDS):
        return True
    if not deeper or '.test.' in file.name:  # a test names the tool it tests and starts none
        return False
    code = '\n'.join(line for line in text.split('\n') if not re.match(r'\s*(//|/?\*)', line))
    beside = (next((base / name for base in (file.parent, at) if (base / name).is_file()), None) for name in SCRIPT_NAME.findall(code))
    return any(_drives_a_browser(other, at, False) for other in beside if other)


def _script_opens_a_browser(args, at):
    """True when a script among the arguments does: the one that runs, or one it is given to run."""
    scripts = [a for a in args if not a.startswith('-') and re.search(r'\.[cm]?[jt]s$', a)]
    return any(_drives_a_browser(at / a, at) for n, a in enumerate(scripts) if n == 0 or '.test.' not in a)


SHELLS = ('sh', 'bash', 'zsh', 'dash', 'ksh')
NPM_FLAGS = ('--prefix', '-C', '--cache', '--workspace', '-w')
# A tool started by its own file, as in `node node_modules/vitest/vitest.mjs run`, and what it is called.
TOOL_FILES = ((r'vitest(\.m?js)?', 'vitest'), (r'vite(\.m?js)?', 'vite'), (r'.*playwright[^/]*/cli\.js', 'playwright'),
              (r'.*/tsx/.*cli\.[cm]?js', 'tsx'), (r'npm-cli\.js', 'npm'), (r'npx-cli\.js', 'npx'))
BREAKS = re.compile(r"""([;&|()'"`]+)""")
SHELL_WORDS = {'if', 'then', 'else', 'elif', 'do', 'while', 'until', '!', '{', '}'}


def _words(line):
    """The words of one shell line, with ; & | ( ) as words of their own."""
    lexer = shlex.shlex(line, posix=True, punctuation_chars=';&|()')
    lexer.whitespace_split, lexer.commenters = True, ''
    return list(lexer)


def shell_commands(text):
    """Every simple command written in a piece of shell, as lists of words. It reads and does not run, so it finds
    the commands of both branches of an `if`, and it does not find one that is put together from variables."""
    lines = iter(re.sub(r'\\\n', ' ', text).split('\n'))
    for line in lines:
        if re.match(r'\s*(#|$)', line):
            continue
        try:
            words = _words(line)
        except ValueError:  # a quote that ends on another line: take the line apart at its quotes instead
            words = [w for part in BREAKS.split(line) for w in ([';'] if BREAKS.fullmatch(part) else part.split())]
        found, command, skip = [], [], 0
        for n, word in enumerate(words):
            if skip:
                skip -= 1
            elif word.startswith('#'):
                break
            elif re.fullmatch(r'\d*(>>?|<|>\|)', word):  # a redirect and its file, or `2>&1`, which comes as 2> & 1
                skip = 2 if words[n + 1:n + 2] == ['&'] else 1
            elif re.match(r'\d*[<>]', word):
                continue
            elif re.fullmatch(r'[;&|()]+', word):
                found.append(command)
                command = []
            elif command or word not in SHELL_WORDS:
                command.append(word)
                for inner in re.findall(r'\$\(([^()]*)\)|`([^`]*)`', word):  # a command inside quotes
                    yield from shell_commands(inner[0] or inner[1])
        found.append(command)
        yield from (c for c in found if c)
        here = re.search(r'(?<!<)<<-?\s*[\'"]?(\w+)', line)
        if here and not any(os.path.basename(c[0]) in SHELLS for c in map(unwrap, found) if c):
            for body in lines:  # text for another program, not commands
                if body.strip() == here[1]:
                    break


def _npm_script(name, more, rest, at):
    """The shell text npm runs for `npm run <name>` in the folder `at`, from the package.json npm would use, or None without one."""
    where = next((b for a, b in zip(rest, rest[1:]) if a in ('--prefix', '-C')), None) or next((a[9:] for a in rest if a.startswith('--prefix=')), '.')
    where = (at / where).resolve()
    for folder in (where, *where.parents):
        try:
            scripts = json.loads((folder / 'package.json').read_text()).get('scripts', {})
        except (OSError, ValueError):
            continue
        given = ' '.join(shlex.quote(a) for a in more if a != '--')
        return '\n'.join(scripts[n] + (f' {given}' if n == name and given else '') for n in (f'pre{name}', name, f'post{name}') if n in scripts)
    return None


# Checks of the live addresses, which this machine makes, though a browser of theirs opens for a moment.
LIVE_CHECKS = ('rollback.sh', 'domain.sh')


def is_rollback(argv):
    """Putting an earlier release back by hand (tools/rollback.sh), whatever stands before it, `bash -c` too."""
    args = unwrap(argv)
    while args and os.path.basename(args[0]) in SHELLS and len(args) > 1:
        if re.fullmatch(r'-[A-Za-z]*c[A-Za-z]*', args[1]):
            text = next((a for a in args[2:] if not a.startswith('-')), '')
            return any(is_rollback(command) for command in shell_commands(text))
        if args[1].startswith(('-', '+')):
            args = [args[0], *args[3 if args[1].endswith(('o', 'O')) else 2:]]
        else:
            args = args[1:]
    return bool(args) and os.path.basename(args[0]) == 'rollback.sh'


def nexus_jobs(argv, at=Path('.'), seen=None, depth=0):
    """What in this command must run on Nexus, each as (kind, the command that is one, the folder it runs in). The
    kinds are 'suite' (a Vitest run that names no tests), 'build', 'cave' (the cave driving sweep) and 'capture' (it
    opens a browser). It looks through env, timeout and nice, into npm scripts, `bash -c` and shell scripts, and at
    tools started by their own file, and it follows a `cd` to a folder that is written out."""
    seen = set() if seen is None else seen
    args = unwrap(argv)
    if not args or depth > 8:
        return
    cmd, rest = os.path.basename(args[0]), args[1:]

    def shell(text, given=(), folder=None):
        here = at

        def named(word):
            # "$HERE/shots.mjs" and "$(dirname "$0")/shots.mjs": the file beside this script, or below where we are.
            inside = re.match(r'(?:\$\{?\w+\}?|\$\(dirname \$0\))/(.+)', word)
            return next((str(base / inside[1]) for base in (folder, here) if (base / inside[1]).is_file()), word) if inside and folder else word

        for command in shell_commands(text):
            words = [named(w) for word in command for w in (given if word in ('$@', '$*', '${@}') else [word])]
            if words and words[0] in ('cd', 'pushd') and len(words) > 1:
                own = folder and re.fullmatch(r'\$\(dirname "?\$0"?\)', words[-1])
                there = folder if own else here / os.path.expanduser(words[-1])
                here = there if there.is_dir() else here
                continue
            yield from nexus_jobs(words, here, seen, depth + 1)

    def script(path, given=()):
        try:
            file = (at / path).resolve(strict=True)
            if file in seen or file.stat().st_size > 400_000 or file.name in LIVE_CHECKS:
                return
            seen.add(file)
            text = file.read_text()
        except (OSError, ValueError, RuntimeError):
            return  # not a file we can read as text
        first = text.split('\n', 1)[0]
        if first.startswith('#!') and not re.search(r'\b(ba|z|da|k)?sh\b', first):
            if 'node' in first or 'tsx' in first:
                yield from nexus_jobs(['node', str(path), *given], at, seen, depth + 1)
            return
        yield from shell(text, given, file.parent)

    if cmd in ('heavy.sh', 'heavy.py'):
        return  # it asks this same question about its own command
    if cmd == 'eval':
        yield from shell(' '.join(rest))
        return
    if cmd in SHELLS:
        i = 0
        while i < len(rest):
            if re.fullmatch(r'-[A-Za-z]*c[A-Za-z]*', rest[i]):
                i = next((n for n in range(i + 1, len(rest)) if not rest[n].startswith('-')), len(rest))
                if i < len(rest):
                    yield from shell(rest[i], rest[i + 2:])
                return
            if re.fullmatch(r'[-+][A-Za-z]*[oO]', rest[i]) or rest[i] in ('--rcfile', '--init-file'):
                i += 1
            elif not rest[i].startswith(('-', '+')):
                yield from script(rest[i], rest[i + 1:])
                return
            i += 1
        return
    if cmd in ('source', '.'):
        if rest:
            yield from script(rest[0], rest[1:])
        return
    if cmd in ('npx', 'pnpx'):
        call = next((b for a, b in zip(rest, rest[1:]) if a in ('-c', '--call')), None)
        if call:
            yield from shell(call)
            return
        i = _next_arg(rest, 0, ('-p', '--package', *NPM_FLAGS))
        if i >= 0:
            yield from nexus_jobs([re.sub(r'(?<=.)@.*', '', rest[i]), *rest[i + 1:]], at, seen, depth + 1)
        return
    if cmd == 'npm':
        i = _next_arg(rest, 0, NPM_FLAGS)
        if i < 0:
            return
        if rest[i] in ('exec', 'x'):
            yield from nexus_jobs(['npx', *rest[i + 1:]], at, seen, depth + 1)
            return
        if rest[i] in ('test', 't', 'tst'):
            name, more = 'test', rest[i + 1:]
        elif rest[i] in ('run', 'run-script'):
            j = _next_arg(rest, i + 1, NPM_FLAGS)
            if j < 0:
                return
            name, more = rest[j], rest[j + 1:]
        else:
            return
        text = _npm_script(name, more, rest, at)
        if text is not None:
            yield from shell(text)
        elif name in ('test', 'build'):  # no package.json to read: what these two names mean in this project
            yield {'test': 'suite', 'build': 'build'}[name], args, at
        return
    if cmd == 'vitest':
        if vitest_lane(rest, at) == 'heavy' and rest[:1] != ['bench']:
            yield 'suite', args, at
        return
    if cmd == 'vite':
        if rest[:1] == ['build']:
            yield 'build', args, at
        return
    if cmd == 'playwright':
        yield 'capture', args, at
        return
    if cmd in ('node', 'tsx'):
        if any(os.path.basename(a) == 'cave-drive-report.ts' for a in rest):
            yield 'cave', args, at  # minutes of physics on every core: Nexus makes the report, a promotion reads it
            return
        if '--test' in rest:
            return
        i = _next_arg(rest, 0, ('-r', '--require', '--import', '--loader', '-C', '--conditions', '--env-file', '-e', '--eval', '-p', '--print'))
        tool = next((name for pattern, name in TOOL_FILES if i >= 0 and re.fullmatch(pattern, rest[i] if '/' in pattern else os.path.basename(rest[i]))), None)
        if tool:
            yield from nexus_jobs([tool, *rest[i + 1:]], at, seen, depth + 1)
        elif _script_opens_a_browser(rest, at):
            yield 'capture', args, at
        return
    if cmd.startswith('$'):  # "$NODE" and the like: what stands behind it decides
        yield from list(nexus_jobs(rest, at, seen, depth + 1)) or nexus_jobs(['node', *rest], at, seen, depth + 1)
    elif '/' in args[0] or cmd.endswith('.sh'):
        yield from script(args[0], rest)


def nexus_line(kind, argv, at):
    """The exact line that queues this job on Nexus instead, on the commit of the folder it runs in."""
    head = subprocess.run(['git', '-C', str(at), 'rev-parse', 'HEAD'], capture_output=True, text=True).stdout.strip() or '<commit>'
    queue = 'python3 ~/mira-runner/nexus-queue.py add'
    if kind == 'suite':
        return f'{queue} suite {head}'
    if kind == 'build':
        return f"{queue} run {head} build-{head[:9]} -- '~/mira-runner/nexus-build.sh {head}'"
    if kind == 'cave':
        return f"{queue} run {head} cave-drive-report --limit 1200 -- 'bash \"$HOME/mira-runner/nexus-cave.sh\"'"
    # WebKit crashes on Nexus, so what opens Safari's engine goes to the M5. The word stands alone in those scripts;
    # Chrome's own user agent and the names of its CSS properties have it inside a longer one.
    scripts = [at / a for a in argv if a.endswith(('.mjs', '.js')) and (at / a).is_file()]
    away = any(re.search(r'(?<![\w-])webkit(?![\w-])|safaridriver', f.name + ' ' + f.read_text(errors='replace')[:400_000]) for f in scripts)
    return f"{queue}{' --away' if away else ''} capture {head} <name> -- {shlex.quote(shlex.join(argv))}"


def note(line):
    with log.open('a') as out:
        out.write(f"{time.strftime('%Y-%m-%d %H:%M:%S')} pid {os.getpid()} {line}\n")


def refuse_what_nexus_runs(argv):
    """Exit 2 with the Nexus line for a suite, a build or a browser capture, unless the caller is a release
    (its deploy checks need this machine) or names why the job needs this machine. Either way heavy.log says so."""
    what = {'suite': 'a full unit suite', 'build': 'a build', 'cave': 'the cave driving sweep', 'capture': 'a browser capture'}
    if os.environ.get('MIRA_HEAVY_RELEASE'):
        try:  # only so that one marked by hand leaves a trace: nothing here may stop a release
            kinds = list(dict.fromkeys(what[kind] for kind, _, _ in nexus_jobs(argv)))
            if kinds:
                note(f"runs {', '.join(kinds)} here as a release's, by agent {os.environ.get('PASEO_AGENT_ID') or 'unknown'}: {' '.join(argv)[:200]}")
        except Exception:
            pass
        return
    why = os.environ.get('MIRA_HEAVY_NEEDS_MAC', '').strip()
    covered = NEEDS_MAC.get(why, ('', ()))[1]
    let = []
    for kind, command, at in nexus_jobs(argv):
        if kind in covered:
            let.append(kind)
            continue
        said = what[kind]
        if command != unwrap(argv):
            said += f' (it runs `{shlex.join(command)[:200]}`)'
        names = ', '.join(f'{name} ({text}: {" or ".join(what[k] for k in kinds)})' for name, (text, kinds) in NEEDS_MAC.items())
        # A command that changes folder first names a folder of this machine, which Nexus does not have.
        line = nexus_line(kind, argv if at.resolve() == Path.cwd() else command, at)
        print(f"heavy: refused: {said} does not run on this machine. It is the Host the owner talks to and must stay "
              f"responsive (#1050).\nQueue it on Nexus, after shipping the commit there (tools/nexus/nexus-ship.sh):\n  {line}\n"
              f"  python3 ~/mira-runner/nexus-queue.py wait <the id it prints>\n"
              f"If it truly needs this machine, say which of these it is with MIRA_HEAVY_NEEDS_MAC=<name>: {names}."
              + ('' if not why else f"\n(MIRA_HEAVY_NEEDS_MAC={why} does not cover {what[kind]}.)" if why in NEEDS_MAC else f"\n(MIRA_HEAVY_NEEDS_MAC={why!r} is not one of them.)"), file=sys.stderr)
        sys.exit(2)
    if let:
        note(f"runs {', '.join(dict.fromkeys(what[k] for k in let))} here, MIRA_HEAVY_NEEDS_MAC={why}: {' '.join(argv)[:200]}")


# The Node that checks use, as on Nexus and in GitHub's own checks. Shells differ: on 24 December 2026 a plain zsh here
# found 24.14.1 and a login shell 26.9.0, and the M5's 26.4.0 and 22.23.2, so two people could see two results.
NODE_MAJOR = 24
RUNS_ON_NODE = ('node', 'npm', 'npx', 'pnpx', 'vitest', 'tsc', 'tsx', 'vite', 'playwright')


def refuse_another_node(argv):
    """Exit 2 with one line when a check started by hand would run on another Node than NODE_MAJOR. A release is let
    through: it is not a check, and it must not stop half way for this. So is a Node that does not say its version."""
    args = unwrap(argv)
    cmd = os.path.basename(args[0]) if args else ''
    if cmd not in RUNS_ON_NODE or os.environ.get('MIRA_HEAVY_RELEASE'):
        return
    path = next((a[5:] for a in argv[:len(argv) - len(args)] if a.startswith('PATH=')), os.environ.get('PATH'))
    node = args[0] if cmd == 'node' and '/' in args[0] else shutil.which('node', path=path)
    try:
        said = subprocess.run([node, '-v'], capture_output=True, text=True, timeout=30).stdout.strip() if node else ''
    except (OSError, subprocess.SubprocessError):
        said = ''
    version = re.fullmatch(r'v(\d+)\.\d+\.\d+', said)
    if not version or int(version[1]) == NODE_MAJOR:
        return
    kept = [p for folder in ('.nvm/versions/node', 'toolchains') for p in (Path.home() / folder).glob(f'*v{NODE_MAJOR}.*/bin/node')]
    best = max(kept, key=lambda p: [int(n) for n in re.findall(r'\d+', p.parts[-3])[:3]], default=None)
    get = f'put PATH="{best.parent}:$PATH" before the same command' if best else f'run `nvm install {NODE_MAJOR}` first'
    print(f'heavy: refused: checks use Node {NODE_MAJOR} and this shell has {said}: {get}', file=sys.stderr)
    sys.exit(2)


def select_lane(argv):
    lane_env = os.environ.get('MIRA_HEAVY_LANE', '').strip().lower()
    if lane_env:
        if lane_env not in ('fast', 'heavy'):
            sys.exit("heavy: MIRA_HEAVY_LANE must be 'fast' or 'heavy'")
        return lane_env
    if os.environ.get('MIRA_HEAVY_FAST') == '1':
        return 'fast'
    if os.environ.get('MIRA_HEAVY_RELEASE'):
        return 'heavy'
    return classify_lane(argv)


def hold_phase():
    """The phase of a release holding the machine, or None when nothing holds it.

    The hold file names the release's PID on its first line and, from tools/ship.sh and
    release.sh, its phase on the second: 'gate' while it waits for the load to fall before
    starting, 'running' while release.sh can share, 'quiet' while it runs a beta's unit suite, deploys
    or measures the live game in a browser (set_phase). A hold without a phase (an older writer) is ''.
    It holds only while that process lives, so a crashed release cannot block anyone, and
    never once it is three hours old, so a dead PID recycled by some long-lived process cannot
    either. The release's own jobs set MIRA_HEAVY_RELEASE and are never held."""
    if os.environ.get('MIRA_HEAVY_RELEASE'):
        return None
    try:
        if time.time() - hold.stat().st_mtime > HOLD_MAX_AGE:
            return None
        parts = hold.read_text().split()
        pid = int(parts[0])
        os.kill(pid, 0)
    except (FileNotFoundError, ValueError, IndexError, ProcessLookupError):
        return None
    except PermissionError:
        pass
    return parts[1] if len(parts) > 1 and parts[1] in ('gate', 'running', 'quiet') else ''


def hold_guard():
    """The kernel lock on changing the hold file, so two releases cannot both find it free."""
    guard = open(root / 'hold.lock', 'a+')
    fcntl.flock(guard, fcntl.LOCK_EX)
    return guard


def write_hold(pid, phase):
    # Replaced whole: a job reading a half-written hold would see none and start.
    draft = root / f'hold-draft.{os.getpid()}'
    draft.write_text(f'{pid}\n{phase}\n')
    os.replace(draft, hold)


def holder():
    """The PID of the live release that holds the machine, or None."""
    try:
        return None if hold_phase_for_others() is None else int(hold.read_text().split()[0])
    except (FileNotFoundError, ValueError, IndexError):
        return None


def ancestry(pid):
    """`pid` and every process above it."""
    # A long limit: a machine once stalled for 16 s (#913), and a release that gives up here goes on without its quiet.
    rows = subprocess.run(['ps', '-Ao', 'pid=,ppid='], capture_output=True, text=True, timeout=120).stdout.split()
    parents = dict(zip(map(int, rows[::2]), map(int, rows[1::2])))
    line = []
    while pid and pid not in line:
        line.append(pid)
        pid = parents.get(pid, 0)
    return line


def take_hold(phase, pid):
    """`heavy.py hold gate|running <pid>`: take the machine for the release that is `pid`. One release
    at a time: refused, exit 3, while another live one has it. The second used to overwrite the
    first's hold, and each then waited out the other and deployed beside it (#832). A release started
    by tools/ship.sh takes over from it, because ship.sh is above it in the process tree."""
    with hold_guard():
        other = holder()
        if other is not None and other not in ancestry(pid):
            print(f'heavy: REFUSED, another release (pid {other}) holds the machine. Start again when it has ended. '
                  f'If pid {other} is not a release, remove {hold}', file=sys.stderr)
            sys.exit(3)
        write_hold(pid, phase)


def set_phase(phase):
    """Change a running release's own hold: `heavy.py phase quiet` before it deploys and smoke tests,
    `heavy.py phase running` when builders may share again. No new heavy job starts while quiet, and
    because one admitted earlier is never stopped, quiet also waits for it, up to
    MIRA_HEAVY_QUIET_WAIT_S (default 600), then says who is still there and goes on. Without that
    wait a capture let in during the build still spoils the smoke test (#832). Always exits 0:
    a crowded machine is a reason to say so, not to fail a release. Only the release that holds the
    machine can change it: from anywhere else, by hand or from another release, it does nothing."""
    with hold_guard():
        pid = holder()
        if pid is None:
            print('heavy: no release hold to change')
            return
        if pid not in ancestry(os.getpid()):
            print(f'heavy: the hold belongs to another release (pid {pid}); left as it is')
            return
        write_hold(pid, phase)
    print(f'heavy: release hold is now {phase}', flush=True)
    if phase != 'quiet':
        return

    def owner(i):
        try:
            return record(root / f'slot-{i}.owner')[0]
        except (FileNotFoundError, ValueError, IndexError):
            return None

    mine = [i for i in range(1, RELEASE_SLOT + 1) if owner(i) == pid]
    limit = float(os.environ.get('MIRA_HEAVY_QUIET_WAIT_S', '600'))
    started = time.time()
    clear, passed = 0, set()
    while True:
        busy = [i for i in range(1, RELEASE_SLOT + 1) if i not in mine and not slot_free(i)]
        for i in list(busy):
            path = root / f'slot-{i}.owner'
            if idle_since(path) is not None:  # it is using nothing, so there is nothing to wait for (#918)
                busy.remove(i)
                if owner(i) not in passed:
                    passed.add(owner(i))
                    print('heavy: not waiting for an idle job, which is left running:\n'
                          + slot_status_line(f'slot {i}', root / f'slot-{i}.lock', path) + f'\n    {who(path)}', flush=True)
        # Twice in a row: a job that read the old phase may be taking its slot right now.
        clear = 0 if busy else clear + 1
        if clear == 2:
            print(f'heavy: quiet after {age(started)}')
            return
        if busy and time.time() - started >= limit:
            print(f'heavy: NOT QUIET after {age(started)}, going on beside:')
            for i in busy:
                print(slot_status_line(f'slot {i}', root / f'slot-{i}.lock', root / f'slot-{i}.owner'))
            return
        time.sleep(1)


def hold_phase_for_others():
    """The hold phase as an ordinary job sees it, whatever this job's own environment says."""
    saved = os.environ.pop('MIRA_HEAVY_RELEASE', None)
    try:
        return hold_phase()
    finally:
        if saved is not None:
            os.environ['MIRA_HEAVY_RELEASE'] = saved


def env_slots(name, default):
    return int(os.environ.get(name, default))


# How many other jobs may share the last slots while a release holds the machine, by phase:
#   gate     0: it waits for the load to fall, and any new job keeps it up (release-97, 21 Nov,
#              waited over 20 minutes at load 16 to 27 while jobs kept starting);
#   running  1: past the gate, one builder job beside it keeps work moving without taking the
#              load near the release's own limits (the 17 November reason for sharing);
#   quiet    0: the release is running a beta's unit suite, where a 5 s test timed out at 60 s
#              beside other jobs, or measuring the live game in a browser, and a capture beside it
#              took the smoke test to 1.29 fps (#832). The fast lane keeps its running share: typechecks
#              and named unit tests draw nothing, and builders are not paused during a deploy;
#   ''       0: a hold without a phase, from a wrapper that does not say, is a full hold.
# A job already running is never stopped; only new ones wait.
HELD_SLOTS = {
    'gate': env_slots('MIRA_HEAVY_GATE_SLOTS', '0'),
    'running': env_slots('MIRA_HEAVY_RUNNING_SLOTS', '1'),
    'quiet': env_slots('MIRA_HEAVY_QUIET_SLOTS', '0'),
    '': env_slots('MIRA_HEAVY_HELD_SLOTS', '0'),
}
FAST_HELD_SLOTS = {
    'gate': env_slots('MIRA_HEAVY_FAST_GATE_SLOTS', '0'),
    'running': env_slots('MIRA_HEAVY_FAST_RUNNING_SLOTS', '1'),
    'quiet': env_slots('MIRA_HEAVY_FAST_QUIET_SLOTS', '1'),
    '': env_slots('MIRA_HEAVY_FAST_HELD_SLOTS', '0'),
}

if sys.argv[1:] == ['status']:
    status()
    sys.exit(0)
if sys.argv[1:] in (['phase', 'quiet'], ['phase', 'running']):
    set_phase(sys.argv[2])
    sys.exit(0)
if len(sys.argv) == 4 and sys.argv[1] == 'hold' and sys.argv[2] in ('gate', 'running') and sys.argv[3].isdigit():
    take_hold(sys.argv[2], int(sys.argv[3]))
    sys.exit(0)

if is_rollback(sys.argv[1:]):  # production is broken: no refusal, no slot, no hold and no other wait
    try:  # whatever else the command runs goes past the same rules, so it leaves a trace
        note(f"a rollback, past every rule, by agent {os.environ.get('PASEO_AGENT_ID') or 'unknown'}: {' '.join(sys.argv[1:])[:200]}")
    except OSError:
        pass
    os.execvp(sys.argv[1], sys.argv[1:])
refuse_what_nexus_runs(sys.argv[1:])
refuse_another_node(sys.argv[1:])
if os.environ.get('MIRA_HEAVY_BYPASS'):  # no slot, but what belongs on Nexus is refused all the same
    os.execvp('nice', ['nice', '-n', '5', *sys.argv[1:]])
lane = select_lane(sys.argv[1:])
if lane == 'fast':
    lane_prefix = 'fast'
    lane_wait_prefix = 'fast-waiting-'
    lane_slots = fast_slots
    lane_held_slots = FAST_HELD_SLOTS
else:
    lane_prefix = 'slot'
    lane_wait_prefix = 'waiting-'
    lane_slots = slots
    lane_held_slots = HELD_SLOTS

# A waiter says so while it waits, so status can list it; gone once it has a slot or ends.
# MIRA_HEAVY_PRIORITY=1: a release-path job (a train run, or a branch blocking a release), or a
# weekly video render the owner specifically asked to prioritise (11 December 2026;
# ops/DECISIONS.md). While
# a priority waiter waits, ordinary waiters take no free slot; among equals the oldest goes
# first, so a free slot goes in turn rather than to whoever polls first.
PRIORITY = os.environ.get('MIRA_HEAVY_PRIORITY') == '1'
# A release's own job (MIRA_HEAVY_RELEASE, or the PID the hold names) is never out-ranked: it
# takes any free slot at once. 26 November: release 130 ranked behind older waiters that the
# hold confined to one busy slot, so free slots stayed free and nothing moved for 17 minutes.
RELEASE = bool(os.environ.get('MIRA_HEAVY_RELEASE'))
waiting = root / f'{lane_wait_prefix}{"r-" if RELEASE else "p-" if PRIORITY else ""}{os.getpid()}'
# The rank uses exactly the start time written, so two waiters always agree who is ahead.
waiting_since = float(f'{time.time():.3f}')
waiting.write_text(f'{os.getpid()} {waiting_since:.3f} ' + ' '.join(sys.argv[1:]) + '\n')


def rank_of(name, wait_prefix):
    tail = name[len(wait_prefix):]
    return 0 if tail.startswith('r-') else 1 if tail.startswith('p-') else 2


MY_RANK = (rank_of(waiting.name, lane_wait_prefix), waiting_since, os.getpid())


def ahead_of_me(free, shared, wait_prefix):
    """Live waiters that go before this one and may take one of the slots free for me: a
    release's job first, then priority, then the oldest. Under a release hold the others may
    use only the `shared` slots, so a waiter confined there does not hold up one that is not."""
    count = 0
    for path in root.glob(f'{wait_prefix}*'):
        try:
            pid, start, _ = record(path)
        except (FileNotFoundError, ValueError, IndexError):
            continue
        if pid == os.getpid() or not alive(pid):
            continue
        rank = rank_of(path.name, wait_prefix)
        if (rank, start or 0, pid) >= MY_RANK:
            continue
        allowed = free if rank == 0 or shared is None else free & shared
        if allowed:
            count += 1
    return count


def done_waiting():
    try:
        waiting.unlink()
    except FileNotFoundError:
        pass


import atexit  # noqa: E402
atexit.register(done_waiting)

while True:
    usable = [*([RELEASE_SLOT] if RELEASE and lane == 'heavy' else []), *range(1, lane_slots + 1)]  # its own first
    phase = hold_phase()
    if phase is not None:
        shared = lane_held_slots[phase]
        if shared < 1:
            time.sleep(2)
            continue
        usable = range(max(1, lane_slots - shared + 1), lane_slots + 1)
    # Wait my turn: only as many waiters as there are free slots may take one. A release's own
    # job never waits its turn.
    if not RELEASE:
        free = {i for i in usable if slot_free(i, lane_prefix)}
        other = hold_phase_for_others()
        shared = None if other is None else set(range(max(1, lane_slots - lane_held_slots[other] + 1), lane_slots + 1)) if lane_held_slots[other] > 0 else set()
        if ahead_of_me(free, shared, lane_wait_prefix) >= len(free):
            time.sleep(1)
            continue
    for i in usable:
        lock = open(root / f'{lane_prefix}-{i}.lock', 'a+')
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            lock.close()
            continue
        # This namespace is never used by legacy shell jobs. Kernel ownership, not age
        # or a PID receipt, decides whether a slot is free. Never unlink a lock file.
        owner = root / f'{lane_prefix}-{i}.owner'
        token = f'{os.getpid()} {uuid.uuid4()}'
        started = time.time()
        owner.with_suffix('.idle').unlink(missing_ok=True)
        owner.with_suffix('.who').write_text(f'started by agent {os.environ.get("PASEO_AGENT_ID") or "unknown"} in {os.getcwd()}\n')
        owner.write_text(token + f' {started:.0f} ' + ' '.join(sys.argv[1:]) + '\n')
        done_waiting()
        child = None
        pending = None

        def forward(sig, _frame):
            global pending
            pending = sig
            if child is not None:
                try:
                    os.killpg(child.pid, sig)
                except ProcessLookupError:
                    pass
                except PermissionError as refused:
                    # macOS answers so for a job that has ended and was not collected yet, and that is no fault.
                    # When the job lives it is a real refusal: said here, and the job stays ours until it ends.
                    if child.poll() is None:
                        os.write(2, f'heavy: signal {sig} did not reach pid {child.pid}, which runs on: {refused}\n'.encode())

        signal.signal(signal.SIGTERM, forward)
        signal.signal(signal.SIGINT, forward)
        try:
            # Tell the job when it will be stopped (an epoch second), so one that needs longer can refuse
            # to start instead of being cut short (tools/release-tiers.mjs, #1103). An earlier deadline
            # inherited from an outer wrapper stands.
            if TIMEOUT_S > 0:
                try:
                    outer = float(os.environ.get('MIRA_HEAVY_DEADLINE') or 'inf')
                except ValueError:
                    outer = float('inf')
                os.environ['MIRA_HEAVY_DEADLINE'] = f'{min(started + TIMEOUT_S, outer):.0f}'
            child = subprocess.Popen(['nice', '-n', '10', *sys.argv[1:]],
                                     start_new_session=True, pass_fds=(lock.fileno(),))
            # A signal can arrive inside Popen before it returns the child handle.
            # Remember it and forward after assignment instead of abandoning the child.
            if pending is not None:
                forward(pending, None)
            try:
                watch = IdleWatch(child, owner)
            except (OSError, ValueError, subprocess.SubprocessError):
                watch = None
            over = started + TIMEOUT_S if TIMEOUT_S > 0 else float('inf')
            code = None
            while code is None and time.time() < over:
                try:
                    code = child.wait(timeout=max(0, min(over - time.time(), watch.every if watch else 60)))
                except subprocess.TimeoutExpired:
                    if watch:
                        watch.look()
            if code is None:
                code = child.poll()  # it may have ended during the last look: then it is done, not stopped
            if code is None:
                # Over its limit: stop this job's own process group (never anything else),
                # give it 15 s to end, then kill what is left; the slot frees when we exit.
                line = (f'{time.strftime("%Y-%m-%d %H:%M:%S")} heavy: stopped pid {child.pid} after '
                        f'{age(started)} (limit {TIMEOUT_S:.0f} s, MIRA_HEAVY_TIMEOUT_S) in {os.getcwd()}: {" ".join(sys.argv[1:])[:300]}')
                print(line, file=sys.stderr, flush=True)
                with open(log, 'a') as f:
                    f.write(line + '\n')
                for sig, grace in ((signal.SIGTERM, 15), (signal.SIGKILL, 5)):
                    try:
                        os.killpg(child.pid, sig)
                    except ProcessLookupError:
                        break
                    except PermissionError:
                        # macOS answers so when the job has ended and nobody has collected it yet.
                        if child.poll() is None:
                            raise
                        break
                    try:
                        child.wait(timeout=grace)
                        break
                    except subprocess.TimeoutExpired:
                        continue
                code = 124
            # The command has ended: anything it left running in its own group (a watchdog's
            # sleep inherits the slot's lock) goes too, so the slot frees now, not later.
            reap(child.pid)
        finally:
            try:
                if owner.read_text().startswith(token + ' '):
                    owner.unlink()
                    owner.with_suffix('.idle').unlink(missing_ok=True)
                    owner.with_suffix('.who').unlink(missing_ok=True)
            except FileNotFoundError:
                pass
            lock.close()
            # A release exec'd into this wrapper (same PID): lift its hold now it is over.
            try:
                if hold.read_text().split()[:1] == [str(os.getpid())]:
                    hold.unlink()
            except (FileNotFoundError, IndexError):
                pass
        sys.exit(code if code >= 0 else 128 - code)
    time.sleep(1)
