#!/usr/bin/env python3
"""nexus-away.py <host> --take <runs|captures|captures,runs> [--hours H] [--most N]: do jobs from the Nexus queue on
another Mac, and send the results back. `--take` has no default, so that neither lane opens by accident.

It runs on that other Mac, which belongs to other work too, and that work comes first. A job starts only when the
processors were idle enough in two readings ten seconds apart: 35 percent for a capture, 40 for a short run. One capture
at a time, and never beside another job; a short run may start beside one other job from 60 percent. After a capture
that took more than twice the usual time no capture starts for five minutes. Only one copy of this script runs. Nothing
starts while the one-minute load is above 40, on battery power, or beside a timing run (whoever measures time here does
`touch ~/mira-lent/timing` first and removes it afterwards). A job that finds the Mac busy waits. Each job's log ends
with how far the idle share fell while it ran and how much of the processors it used itself.

`nexus-queue.py lend` on Nexus decides what may go (see there) and hands over one job. This script fetches its
commit and its files, runs the same script Nexus uses, sends the log and the pictures back and reports the end with
`returned`. A short run goes at the lowest priority and inside the limits of nexus_short.py. After 300 s it is stopped
and goes back to its place in the line, and so does one that fails: only a pass from here counts, so a difference
between the two Macs never tells anybody that their work is broken.

Nexus is reached by the SSH alias `nexus` (NEXUS_SSH) that this Mac already has: no key, password or host key is
added. Everything stays in the home folder: ~/mira, ~/mira-runner, ~/mira-nm, ~/mira-out, ~/mira-lent. What a job has
here is in two folders named by this script and by nobody else (new_mark), and nothing else is ever deleted. If this
script dies, Nexus takes its jobs back after ten minutes without a word. SIGTERM hands them back at once. `--most N`
ends it after N jobs.
"""
import fcntl, hashlib, json, os, re, shlex, shutil, signal, subprocess, sys, time
from pathlib import Path

sys.path.append(os.path.dirname(os.path.realpath(__file__)))  # python3 -I leaves this folder out
import nexus_short
import nexus_space

HOME = Path.home()
SSH = ['ssh', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ConnectTimeout=10', '-o', 'ServerAliveInterval=15']
NEXUS = os.environ.get('NEXUS_SSH', 'nexus')
# The coordinator's rule of 24 December 2026 for the M5, 18 cores. Its load counts the owner's waiting build threads: it
# read 28 to 31 with half the processors idle. So idle time decides, and the load is only a ceiling.
IDLE = {'capture': (int(os.environ.get('NEXUS_AWAY_IDLE') or 35),), 'run': (40, 60)}  # percent idle before one starts with nothing else of ours here, and beside one other job
LOAD = int(os.environ.get('NEXUS_AWAY_LOAD') or 40)  # above this one-minute load nothing starts, however idle
LOOK_S = int(os.environ.get('NEXUS_AWAY_LOOK_S') or 10)  # two readings of this length, and both must be idle enough
USUAL_S = float(os.environ.get('NEXUS_AWAY_USUAL_S') or 100)  # a capture's middle time on Nexus, twelve hours to 24 December 2026
REST_S = float(os.environ.get('NEXUS_AWAY_REST_S') or 300)  # no capture for so long after one that took over twice that
EMPTY_S = float(os.environ.get('NEXUS_AWAY_EMPTY_S') or 60)  # nothing to take: ask again after this
RETRY_S = min(15, EMPTY_S)  # a result that did not arrive is sent again after this
SENDS = 3  # times that Nexus may answer and still not have the result; then the job goes back and its pictures stay here
UPLOAD_S = float(os.environ.get('NEXUS_AWAY_UPLOAD_S') or 480)  # for one upload. Nexus takes a job back after 600 s without a word (SILENT_S there), and none goes out during an upload
NOT_YOURS = 3  # what `returned` ends with when the job is no longer lent to this Mac
KINDS = {'runs': 'run', 'captures': 'capture'}
# nexus-capture.sh stops a capture at its own limit; two hours, or what the queue says for a longer one, cover one that hangs outside it. A run gets the 300 s of the fast lane.
LIMIT_S = {'capture': 2 * 3600, 'run': float(os.environ.get('NEXUS_FAST_LIMIT_S') or 300)}
TIMING_S = 2 * 3600  # a timing run's mark that is older was forgotten
PLACE, OUT = HOME / 'mira-lent', HOME / 'mira-out'
# All that a job sees of this account's settings. A shell's environment can hold tokens, and a job's log goes to Nexus.
PASSED_ON = ('PATH', 'HOME', 'TMPDIR', 'LANG', 'LC_ALL', 'LC_CTYPE', 'USER', 'LOGNAME', 'SHELL')
PLAIN = re.compile(r'[A-Za-z0-9][A-Za-z0-9._~-]{0,119}')
MARK = re.compile(r'\d{4}-\d{6}-\d{1,6}')


def say(text):
    print(f"[away {time.strftime('%H:%M:%S')}] {text}", flush=True)


def on_nexus(command, source=subprocess.DEVNULL, limit=60):
    """Run one command line in our home folder on Nexus: (exit code, output). `source` is an open file or pipe that it
    reads. It goes there directly and never through this script's memory."""
    try:
        r = subprocess.run([*SSH, NEXUS, command], stdin=source, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=limit)
        return r.returncode, r.stdout.decode(errors='replace')
    except subprocess.TimeoutExpired:
        return 124, ''


def queue(*words, limit=60):
    return on_nexus('python3 -I mira-runner/nexus-queue.py ' + shlex.join(words), limit=limit)


def look():
    """Start measuring how idle the processors are. It takes two times LOOK_S, and a job that ends meanwhile is sent
    back meanwhile."""
    return subprocess.Popen(['top', '-l', '3', '-n', '0', '-s', str(LOOK_S)], stdout=subprocess.PIPE, text=True)


def idle(top):
    """The lower of the two readings, in percent. The first sample of top is since boot."""
    seen = [float(v) for v in re.findall(r'CPU usage:.*?([\d.]+)% idle', top.stdout.read())][1:]
    return min(seen) if seen else 0.0


def fits(take, live, seen):
    """The lanes that may start a job beside `live` others of ours when so much of the processors is idle."""
    return [k for k in take if live < len(IDLE[KINDS[k]]) and seen >= IDLE[KINDS[k]][live]]


mains = 0, False  # when it was last asked, and the answer


def on_battery():
    """False only when this Mac says that it runs on mains power. Asked every ten seconds at most."""
    global mains
    if time.time() - mains[0] > min(10, EMPTY_S):
        try:
            mains = time.time(), "'AC Power'" in subprocess.run(['pmset', '-g', 'batt'], capture_output=True, text=True, timeout=10).stdout
        except (OSError, subprocess.TimeoutExpired):
            mains = time.time(), False
    return not mains[1]


def load_now():
    """The one-minute load, or in this script's own test the number in the file NEXUS_AWAY_LOAD_FOR_TEST names."""
    given = os.environ.get('NEXUS_AWAY_LOAD_FOR_TEST')
    return float(Path(given).read_text()) if given else os.getloadavg()[0]


def inside(parent, name):
    """parent/name, when that is one plain name right inside parent, and an error for anything else: `..`, `/`, a
    path, a link to elsewhere. This Mac is not ours, so everything this script writes or deletes goes through here."""
    if not isinstance(name, str) or not PLAIN.fullmatch(name) or (parent / name).resolve() != parent.resolve() / name:
        raise ValueError(f'{name!r} is not one plain name inside {parent}')
    return parent / name


made = 0


def places(mark):
    """What a job has on this Mac: a folder for its files, log and temporary files, and one for its pictures. Both are
    named with a mark that new_mark() made, never with a word from the job."""
    if not isinstance(mark, str) or not MARK.fullmatch(mark):
        raise ValueError(f'{mark!r} is not a mark this script made')
    return inside(PLACE, mark), inside(OUT, mark)


def new_mark():
    """Name one job on this Mac by the time and a count, and make its two folders. When either is there already it takes
    the next count, so what clean() deletes later is always something this script made for this job."""
    global made
    OUT.mkdir(exist_ok=True)
    while True:
        made += 1
        mark = f"{time.strftime('%m%d-%H%M%S')}-{made}"
        folder, pictures = places(mark)
        if folder.exists() or pictures.exists():
            continue
        folder.mkdir()  # an error when somebody else made it in this moment
        pictures.mkdir()
        (folder / 'tmp').mkdir()
        return mark


def prepare(job, mark):
    """Fetch the commits and files a job needs. The arguments for the script here."""
    folder = places(mark)[0]
    for name in (job['id'], job['args'][1]):  # they become a file and a folder on Nexus when the result goes back
        if not isinstance(name, str) or not PLAIN.fullmatch(name):
            raise ValueError(f'{name!r} is not one plain name')
    parts = nexus_short.commands(job['args'][-1]) if job['type'] == 'run' else None
    if job['type'] == 'run' and (not parts or '--with' in job['args'] or '--server' in job['args']):
        raise ValueError('it is not a typecheck or named tests alone')
    git = ['git', '-C', str(HOME / 'mira')]
    missing = [c for c in job['commits'] if subprocess.run([*git, 'cat-file', '-e', c + '^{commit}'], capture_output=True).returncode]
    if missing:
        subprocess.run([*git, 'fetch', '-q', f'{NEXUS}:mira', *missing], check=True, timeout=600, env={**os.environ, 'GIT_SSH_COMMAND': shlex.join(SSH)})
    for c in job['commits']:  # the scripts here would install what is missing, unasked, with the network and outside any sandbox
        lock = subprocess.run([*git, 'show', f'{c}:package-lock.json'], capture_output=True)
        if lock.returncode or not (HOME / 'mira-nm' / hashlib.sha256(lock.stdout).hexdigest()[:16]).is_dir():
            raise ValueError(f'the packages of {c[:9]} are not installed here')
    args = [job['args'][0], mark, *job['args'][2:]]
    if parts:
        args[-1] = nexus_short.held(parts, str(HOME.resolve()), str((folder / 'tmp').resolve()))
    for i, flag in enumerate(args[:-1]):
        if flag == '--with':
            r = subprocess.run([*SSH, NEXUS, 'cat ' + shlex.quote(args[i + 1])], capture_output=True, timeout=120)
            if r.returncode:
                raise RuntimeError(f'could not fetch {args[i + 1]}')
            args[i + 1] = str(inside(folder, Path(args[i + 1]).name))
            Path(args[i + 1]).write_bytes(r.stdout)
    return args


def clean(mark):
    """Remove this Mac's copies of a job: the two folders named with its mark, and nothing else."""
    try:
        folder, pictures = places(mark)
    except ValueError as e:
        return say(f'nothing deleted: {e}')
    shutil.rmtree(folder, ignore_errors=True)
    shutil.rmtree(pictures, ignore_errors=True)


def processes():
    """Every process on this Mac now: {pid: (parent, group, when it began, KiB, percent of one core, state)}. When it
    began tells one from a later process that got the same number. One that ended and was not collected yet is there too,
    with a state of Z."""
    rows = {}
    for line in subprocess.run(['ps', '-Ao', 'pid=,ppid=,pgid=,rss=,pcpu=,stat=,lstart='], capture_output=True, text=True, check=True).stdout.splitlines():
        p, parent, group, size, cpu, state, began = line.split(None, 6)
        rows[int(p)] = int(parent), int(group), began.strip(), int(size), float(cpu.replace(',', '.')), state
    return rows


class Job:
    """One job on this Mac, from its start until its result has arrived on Nexus."""

    def __init__(self, job, before):
        self.job, self.id, self.kind, self.mark = job, job['id'], job['type'], new_mark()
        self.late, self.keep, self.peak, self.used, self.low, self.seen, self.looked, self.wait, self.before = False, False, 0, 0, None, {}, 0, 0, before
        self.sends, self.lost, self.tried, self.fault = 0, False, False, ''  # failed tries, whether the last one found no connection, whether there was one, why it goes back
        try:
            args = prepare(job, self.mark)
            self.log = places(self.mark)[0] / 'log.txt'
            # The last one keeps playwright's install from deleting browsers in this account's shared cache: another project's may be there.
            env = {**{k: os.environ[k] for k in PASSED_ON if k in os.environ}, 'NEXUS_QUEUE_JOB': self.id, 'NEXUS_LENT': '1', **({'NEXUS_FAST': '1'} if self.kind == 'run' else {}), 'PLAYWRIGHT_SKIP_BROWSER_GC': '1'}
            low = ['nice', '-n', '10'] if self.kind == 'run' else []  # heavy.py adds ten more, and nineteen is the lowest there is
            with open(self.log, 'w') as out:
                self.child = subprocess.Popen([*low, 'bash', str(HOME / f'mira-runner/nexus-{self.kind}.sh'), *args], stdout=out, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL, start_new_session=True, env=env)
        except BaseException:
            clean(self.mark)
            raise
        self.began = time.time()
        say(f"{self.id} {job.get('name', '')} started, pid {self.child.pid}")

    def report(self, word):
        return queue('returned', self.id, word, self.job['host'], repr(self.job['started']), limit=600)  # it moves and packs the pictures

    def over(self):
        """Whether it has ended, asked without collecting it: until we do, nobody else can get its number or its group's."""
        if self.child.returncode is not None:
            return True
        state = subprocess.run(['ps', '-o', 'stat=', '-p', str(self.child.pid)], capture_output=True, text=True).stdout.strip()
        return state.startswith('Z') if state else self.child.poll() is not None

    def own(self):
        """The processes of this job that are there now, as in processes(). Only what can be proved: the one we started,
        while it is not collected; one that was seen to be the job's before, by its number and when it began; and one
        whose parent, or a member of whose process group, is the job's in this same listing. A group number alone
        proves nothing: once the group is empty the number can be given to a program of this Mac's owner."""
        now = processes()
        mine = {p for p, row in now.items() if self.seen.get(p) == row[2] or p == self.child.pid and self.child.returncode is None}
        while True:
            groups = {now[p][1] for p in mine}
            more = {p for p, row in now.items() if row[0] in mine or row[1] in groups} - mine
            if not more:
                break
            mine |= more
        self.seen.update({p: now[p][2] for p in mine})
        return {p: now[p] for p in mine}

    def look(self):
        """Every five seconds: which processes are its own, and how much memory and processor time they take together."""
        if time.time() - self.looked < 5:
            return
        self.looked = time.time()
        rows = self.own().values()
        self.peak = max(self.peak, sum(row[3] for row in rows) // 1024)
        self.used = max(self.used, sum(row[4] for row in rows) / os.cpu_count())

    def stop(self):
        """Ask it to end, by its own process group, and after 40 seconds make it."""
        try:
            self.own()
        except (OSError, ValueError, subprocess.SubprocessError) as e:  # `ps` failed: its own group is ours all the same
            say(f'{self.id}: its processes could not be listed before it was stopped: {e!r}')
        for sign, patience in ((signal.SIGTERM, 40), (signal.SIGKILL, 10)):
            if self.over():
                break
            try:
                os.killpg(self.child.pid, sign)
            except (ProcessLookupError, PermissionError):  # macOS says the second of a group that has ended and was not collected yet
                pass
            end = time.time() + patience
            while not self.over() and time.time() < end:
                time.sleep(0.2)
        try:
            self.sweep()
        except (OSError, ValueError, subprocess.SubprocessError) as e:  # the job must still be handed back
            say(f'{self.id}: what it may have left running could not be listed: {e!r}')

    def sweep(self):
        """End what the job left running. What it started between two looks and put in a session of its own is not
        known to be the job's, so it stays: a process too many is better than ending one of the owner's."""
        for p, row in self.own().items():
            if p != self.child.pid and not row[5].startswith('Z'):
                say(f'{self.id} left process {p} running: ended')
                try:
                    os.kill(p, signal.SIGKILL)
                except (ProcessLookupError, PermissionError):
                    pass

    def ended(self):
        self.took = time.time() - self.began
        self.sweep()  # before it is collected: its number and its group's are still its own
        self.child.wait(timeout=10)
        self.word = 'slow' if self.late and self.kind == 'run' else str(self.child.returncode)
        after = f'{self.took:.0f} s, at most {self.peak} MiB of memory, {self.before} when it started, load {load_now():.0f} when it ended; '
        after += 'too short for a reading of the idle share' if self.low is None else f'idle fell to {self.low:.0f} percent while it ran'
        after += f', and its own processes used at most {self.used:.0f} percent of the processors'
        say(f"{self.id} {self.job.get('name', '')} ended {'after its limit' if self.late else f'rc={self.child.returncode}'}: {after}")
        with open(self.log, 'a') as out:
            out.write(f'[away] {after}\n')

    def pack(self, pictures, there):
        """Pack the pictures straight into the connection: (how the connection ended, 0 when they arrived, and what tar
        said when it could not read them). On 24 December 2026 this script held them in memory first. A job with 314 MB of them took it over its
        memory limit, and the worker and that result were lost."""
        with open(places(self.mark)[0] / 'tar.txt', 'w+b') as said:
            tar = subprocess.Popen(['tar', '-C', str(pictures), '-cf', '-', '.'], stdout=subprocess.PIPE, stderr=said)
            code = on_nexus(f'mkdir -p {there}/pictures && tar -C {there}/pictures -xf -', tar.stdout, UPLOAD_S)[0]
            tar.stdout.close()  # when the connection broke, tar ends on its next write
            # Ask the connection first. macOS's tar answers a broken one with an error of its own ("Write error", exit 1),
            # which says nothing about the pictures: they are whole here, and are sent again.
            if tar.wait() == 0 or code in (124, 255):
                return code, ''
            said.seek(0)
            return code, said.read().decode(errors='replace').strip()[-200:] or f'tar ended with {tar.returncode}'

    def failed(self, code, said=''):
        """Write down a try that did not bring the result to Nexus. No connection (255) costs nothing and is tried for as
        long as it takes, so it is said once and not every RETRY_S. Any other end means that Nexus was there all along,
        with a line too slow for these pictures say (124) or a full disk, and the next try costs as much again: after
        SENDS of them the job goes back."""
        if code == 255:
            if not self.lost:
                say(f'{self.id}: no connection to Nexus, its result waits here and is sent again')
            self.lost = True
            return False
        self.lost, self.sends = False, self.sends + 1
        say(f"{self.id}: its result did not arrive ({'cut off at its time limit' if code == 124 else f'exit {code}'}{said and ', ' + said}), try {self.sends} of {SENDS}")
        return self.sends >= SENDS and self.give_up(f'its result did not get through in {SENDS} tries')

    def give_up(self, fault=''):
        """Nexus makes this one itself, since half a folder must not pass for a whole one, and what is here stays. When
        this word does not arrive, only the word is sent again and nothing else."""
        if fault:
            self.fault, self.keep = fault, True
            say(f'{self.id} goes back and its pictures stay in {places(self.mark)[1]}: {fault}')
        return self.report('again')[0] in (0, NOT_YOURS)

    def not_ours(self):
        """Nexus had no word from here for too long and took the job back, or its answer to the last try was lost."""
        clean(self.mark)
        say(f'{self.id} is not lent to this Mac any more, its result is dropped: Nexus has it already or makes it itself')
        return True

    def send(self):
        """Send the log and the pictures to a folder of their own on Nexus, then report the end. Only that report moves
        them into place there, and only while the job is still lent to this Mac. False while Nexus cannot be reached;
        the next try comes after RETRY_S."""
        if time.time() < self.wait:
            return False
        self.wait = time.time() + RETRY_S
        if self.fault:
            return self.give_up()
        if self.tried:  # minutes of sending are for nothing when Nexus took the job back meanwhile
            code = queue('lent', self.id, self.job['host'], repr(self.job['started']))[0]
            if code in (255, NOT_YOURS):
                return self.not_ours() if code == NOT_YOURS else self.failed(code)
        self.tried = True
        if self.kind == 'capture' or self.word == '0':  # a run that did not pass runs again on Nexus, with a log from there
            try:
                pictures = places(self.mark)[1]
            except ValueError as e:  # the job put a link where its folder was: Nexus makes this one itself
                say(f'{self.id} goes back, nothing sent: {e}')
                return self.report('again')[0] in (0, NOT_YOURS)
            there = 'mira-queue/back/' + shlex.quote(f"{self.id}-{self.job['started']!r}")
            queue('beat', self.job['host'], 'sending a result')
            code, fault = self.pack(pictures, there)
            if fault:
                return self.give_up(f'its pictures could not be packed: {fault}')
            if not code:
                queue('beat', self.job['host'], 'sending a result')
                with open(self.log, 'rb') as log:
                    code = on_nexus(f'cat > {there}/log.txt', log, 120)[0]
            if code:
                return self.failed(code)
        code, text = self.report(self.word)
        if code == NOT_YOURS:
            return self.not_ours()
        if code:  # Nexus could not take it
            return self.failed(code, text.strip()[-200:])
        clean(self.mark)
        say(f"{self.id} {'sent back' if self.kind == 'capture' or self.word == '0' else 'goes back to the line'}")
        return True


def main(host, take, hours, most):
    PLACE.mkdir(exist_ok=True)
    lock = open(PLACE / 'lock', 'a+')  # held until this script ends, however it ends
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        lock.seek(0)
        sys.exit(f'one runs already, pid {lock.read().strip()}, so this one ends')
    lock.truncate(0)
    lock.write(str(os.getpid()))
    lock.flush()
    stopping, live, unsent, told, empty, top, words, sent, heard, count = [], [], [], 0, 0, None, 'looking how idle this Mac is', '', '', 0
    rest = asked = 0  # no capture before this time; when the running look began
    for s in (signal.SIGTERM, signal.SIGINT):
        signal.signal(s, lambda sig, _f: stopping.append(sig))
    until = time.time() + hours * 3600
    say(f"{host} takes {' and '.join(take)} until {time.strftime('%H:%M', time.localtime(until))}{f', {most} at most' if most else ''}, pid {os.getpid()}")
    say(f"a capture from {IDLE['capture'][0]} percent idle, a run from {IDLE['run'][0]}, nothing above load {LOAD}, {REST_S:.0f} s of rest after a capture of more than {2 * USUAL_S:.0f} s")
    try:
        while True:
            for j in list(live):
                j.look()
                if time.time() - j.began > (j.job.get('most', LIMIT_S['capture']) if j.kind == 'capture' else LIMIT_S[j.kind]) and not j.over():
                    j.late = True
                    j.stop()
                if j.over():
                    j.ended()
                    live.remove(j)
                    unsent.append(j)
                    if j.kind == 'capture' and j.took > 2 * USUAL_S:
                        rest = time.time() + REST_S
                        say(f"no capture before {time.strftime('%H:%M:%S', time.localtime(rest))}: the last one took more than twice the usual time")
                    if top is not None:  # it measured this job too, so the next one is decided on a fresh look
                        top.kill()
                        top.wait()
                        top = None
            unsent = [j for j in unsent if not j.send()]
            ending = stopping or time.time() > until or most and count >= most or (PLACE / 'drain').exists()
            if stopping:
                break
            if ending and not live and not unsent:
                break
            timing = (PLACE / 'timing').exists() and time.time() - (PLACE / 'timing').stat().st_mtime < TIMING_S
            load = load_now()
            why = ('it takes no more' if ending else 'nothing starts beside a timing run' if timing else 'nothing starts on battery power' if on_battery()
                   else f'nothing starts while the load is above {LOAD}, it is {load:.0f}' if load > LOAD else nexus_space.stops([j.kind for j in live], queue=False))
            able = [k for k in fits(take, len(live), 100) if k != 'captures' or time.time() > rest]
            may = able and not why and time.time() > empty and not unsent
            if why:
                words = f'{len(live)} running, {why}'
            elif not able and not live:
                words = f"0 running, resting until {time.strftime('%H:%M', time.localtime(rest))} after a slow capture"
            if top is None and (may or live):  # beside a running job too, to see what it leaves of this Mac
                top, asked = look(), time.time()
            elif top is not None and top.poll() is not None:
                seen, top = idle(top), None
                for j in live:
                    if j.began <= asked:
                        j.low = seen if j.low is None else min(j.low, seen)
                if may:  # still, now that the look has ended
                    fit = fits(able, len(live), seen)
                    words = f'{len(live)} running, {seen:.0f} percent idle' + ('' if fit else f', the next one starts at {min(IDLE[KINDS[k]][len(live)] for k in able)}')
                    if fit:
                        for kind in fit:
                            code, text = queue('lend', host, KINDS[kind])
                            line = next((l for l in reversed(text.splitlines()) if l.startswith('{')), None)
                            if line or code:
                                break
                        if line:
                            job = json.loads(line)
                            try:
                                if job.get('type') != KINDS[kind]:
                                    raise ValueError(f"a {job.get('type')} came instead of a {KINDS[kind]}")
                                live.append(Job(job, f'{seen:.0f} percent idle and load {load:.0f}'))
                                words, heard, count = f'{len(live)} running', '', count + 1
                            except Exception as e:  # a commit or a file did not come: Nexus makes this one itself
                                say(f"{job['id']} goes back: {e}")
                                queue('returned', job['id'], 'again', job['host'], repr(job['started']))
                        else:
                            empty = time.time() + EMPTY_S
                            words += ', nothing to take' if not code else ''
                            now = 'cannot reach Nexus' if code else 'nothing to take'
                            if now != heard:  # said once, not every minute
                                say(now)
                            heard = now
            time.sleep(min(2, EMPTY_S))
            if words != sent or time.time() - told > 30:
                queue('beat', host, words)
                sent, told = words, time.time()  # also when it did not arrive: the next one is soon enough
    finally:  # SIGTERM, or a fault in this script: no job stays here with nobody watching it
        for j in live + unsent:
            try:
                if j in live:
                    j.stop()
                j.report('again')
                if not j.keep:
                    clean(j.mark)
            except Exception as e:
                say(f'{j.id}: {e!r}')
    (PLACE / 'drain').unlink(missing_ok=True)
    queue('beat', host, 'its worker has ended')
    say('ended')


if __name__ == '__main__':
    given = dict(zip(sys.argv[2::2], sys.argv[3::2]))
    lanes = given.get('--take', '').split(',')
    if len(sys.argv) < 4 or len(sys.argv) % 2 or sys.argv[1].startswith('-') or set(given) - {'--take', '--hours', '--most'} or not set(lanes) <= set(KINDS):
        sys.exit(__doc__)
    main(sys.argv[1], lanes, float(given.get('--hours', 10)), int(given.get('--most', 0)))
