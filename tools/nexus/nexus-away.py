#!/usr/bin/env python3
"""nexus-away.py <host> --take <runs|captures|captures,runs> [--hours H] [--most N]: do jobs from the Nexus queue on
another Mac, and send the results back. `--take` has no default, so that neither lane opens by accident.

It runs on that other Mac, which belongs to other work too, and that work comes first. A job starts only when the
processors have been at least 40 percent idle over the last 30 seconds. One capture at a time, and never beside another
job; a short run may start beside one other job from 60 percent. Only one copy of this script runs. Nothing starts while the one-minute load is above 18, on battery power, or beside a timing run (whoever
measures time here does `touch ~/mira-lent/timing` first and removes it afterwards). A job that finds the Mac busy waits.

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
import fcntl, json, os, re, shlex, shutil, signal, subprocess, sys, time
from pathlib import Path

sys.path.append(os.path.dirname(os.path.realpath(__file__)))  # python3 -I leaves this folder out
import nexus_short

HOME = Path.home()
SSH = ['ssh', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ConnectTimeout=10', '-o', 'ServerAliveInterval=15']
NEXUS = os.environ.get('NEXUS_SSH', 'nexus')
IDLE = {'capture': (40,), 'run': (40, 60)}  # percent idle before one starts with nothing else of ours here, and beside one other job
LOAD = 18  # above this one-minute load nothing starts: the coordinator's rule of 24 December 2026 for the M5, which has 18 cores
LOOK_S = int(os.environ.get('NEXUS_AWAY_LOOK_S') or 15)  # two looks of this length, and both must be idle enough
EMPTY_S = float(os.environ.get('NEXUS_AWAY_EMPTY_S') or 60)  # nothing to take: ask again after this
KINDS = {'runs': 'run', 'captures': 'capture'}
# nexus-capture.sh stops a capture at its own limit; two hours cover one that hangs outside it. A run gets the 300 s of the fast lane.
LIMIT_S = {'capture': 2 * 3600, 'run': float(os.environ.get('NEXUS_FAST_LIMIT_S') or 300)}
TIMING_S = 2 * 3600  # a timing run's mark that is older was forgotten
PLACE, OUT = HOME / 'mira-lent', HOME / 'mira-out'
PLAIN = re.compile(r'[A-Za-z0-9][A-Za-z0-9._~-]{0,119}')
MARK = re.compile(r'\d{4}-\d{6}-\d{1,6}')


def say(text):
    print(f"[away {time.strftime('%H:%M:%S')}] {text}", flush=True)


def on_nexus(command, data=None, limit=60):
    """Run one command line in our home folder on Nexus: (exit code, output)."""
    try:
        r = subprocess.run([*SSH, NEXUS, command], input=data, capture_output=True, timeout=limit)
        return r.returncode, r.stdout.decode(errors='replace')
    except subprocess.TimeoutExpired:
        return 124, ''


def queue(*words):
    return on_nexus('python3 -I mira-runner/nexus-queue.py ' + shlex.join(words))


def look():
    """Start measuring how idle the processors are. It takes two times LOOK_S, and a job that ends meanwhile is sent
    back meanwhile."""
    return subprocess.Popen(['top', '-l', '3', '-n', '0', '-s', str(LOOK_S)], stdout=subprocess.PIPE, text=True)


def idle(top):
    """The lower of the two looks, in percent. The first sample of top is since boot."""
    seen = [float(v) for v in re.findall(r'CPU usage:.*?([\d.]+)% idle', top.stdout.read())][1:]
    return min(seen) if seen else 0.0


def on_battery():
    """False only when this Mac says that it runs on mains power."""
    try:
        return "'AC Power'" not in subprocess.run(['pmset', '-g', 'batt'], capture_output=True, text=True, timeout=10).stdout
    except (OSError, subprocess.TimeoutExpired):
        return True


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
        raise ValueError('it is not a typecheck, named tests or a tool of ours alone')
    git = ['git', '-C', str(HOME / 'mira')]
    missing = [c for c in job['commits'] if subprocess.run([*git, 'cat-file', '-e', c + '^{commit}'], capture_output=True).returncode]
    if missing:
        subprocess.run([*git, 'fetch', '-q', f'{NEXUS}:mira', *missing], check=True, timeout=600, env={**os.environ, 'GIT_SSH_COMMAND': shlex.join(SSH)})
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


def family(pid):
    """This process and all below it now: {pid: (when it began, KiB)}. When it began tells it from a later process that
    got the same number."""
    rows = {}
    for line in subprocess.run(['ps', '-Ao', 'pid=,ppid=,rss=,lstart='], capture_output=True, text=True).stdout.splitlines():
        p, parent, size, began = line.split(None, 3)
        rows[int(p)] = int(parent), int(size), began.strip()
    found, new = {}, [pid]
    while new:
        p = new.pop()
        if p in rows and p not in found:
            found[p] = rows[p][2], rows[p][1]
            new += [c for c, r in rows.items() if r[0] == p]
    return found


class Job:
    """One job on this Mac, from its start until its result has arrived on Nexus."""

    def __init__(self, job, before):
        self.job, self.id, self.kind, self.mark = job, job['id'], job['type'], new_mark()
        self.late, self.peak, self.seen, self.looked, self.before = False, 0, {}, 0, before
        try:
            args = prepare(job, self.mark)
            self.log = places(self.mark)[0] / 'log.txt'
            # The last one keeps playwright's install from deleting browsers in this account's shared cache: another project's may be there.
            env = {**os.environ, 'NEXUS_QUEUE_JOB': self.id, **({'NEXUS_FAST': '1'} if self.kind == 'run' else {}), 'PLAYWRIGHT_SKIP_BROWSER_GC': '1'}
            low = ['nice', '-n', '10'] if self.kind == 'run' else []  # heavy.py adds ten more, and nineteen is the lowest there is
            with open(self.log, 'w') as out:
                self.child = subprocess.Popen([*low, 'bash', str(HOME / f'mira-runner/nexus-{self.kind}.sh'), *args], stdout=out, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL, start_new_session=True, env=env)
        except BaseException:
            clean(self.mark)
            raise
        self.began = time.time()
        say(f"{self.id} {job.get('name', '')} started, pid {self.child.pid}")

    def look(self):
        """Every five seconds: which processes are its own, and how much memory they take together."""
        if time.time() - self.looked < 5 or self.child.poll() is not None:
            return
        self.looked = time.time()
        now = family(self.child.pid)
        self.seen.update({p: began for p, (began, _) in now.items()})
        self.peak = max(self.peak, sum(size for _, size in now.values()) // 1024)

    def stop(self):
        """Ask it to end, by its own process group, and after 40 seconds make it."""
        self.looked = 0
        self.look()
        try:
            os.killpg(self.child.pid, signal.SIGTERM)
            self.child.wait(timeout=40)
        except subprocess.TimeoutExpired:
            os.killpg(self.child.pid, signal.SIGKILL)
            self.child.wait()
        except ProcessLookupError:
            pass
        self.sweep()

    def sweep(self):
        """End what the job left running. Only processes seen below it while it ran, by number and start time."""
        table = subprocess.run(['ps', '-U', str(os.getuid()), '-o', 'pid=,lstart='], capture_output=True, text=True).stdout.splitlines()
        now = {int(p): began.strip() for p, began in (line.split(None, 1) for line in table)}
        for p, began in self.seen.items():
            if now.get(p) == began and p != self.child.pid:
                say(f'{self.id} left process {p} running: ended')
                try:
                    os.kill(p, signal.SIGKILL)
                except ProcessLookupError:
                    pass

    def ended(self):
        self.took = time.time() - self.began
        self.sweep()
        self.word = 'slow' if self.late and self.kind == 'run' else str(self.child.returncode)
        after = f'{self.took:.0f} s, at most {self.peak} MiB of memory, {self.before} when it started, load {load_now():.0f} when it ended'
        say(f"{self.id} {self.job.get('name', '')} ended {'after its limit' if self.late else f'rc={self.child.returncode}'}: {after}")
        with open(self.log, 'a') as out:
            out.write(f'[away] {after}\n')

    def send(self):
        """Send the log and the pictures, then report the end. False while Nexus cannot be reached."""
        still, _ = on_nexus(f'test -e mira-queue/running/{shlex.quote(self.id)}.json')
        if still == 1:  # Nexus had no word from here for too long, took the job back and makes it itself
            say(f'{self.id} was taken back meanwhile, its result is dropped')
            clean(self.mark)
            return True
        if still:
            return False
        if self.kind == 'capture' or self.word == '0':  # a run that did not pass runs again on Nexus, with a log from there
            pictures, there = places(self.mark)[1], 'mira-out/' + shlex.quote(self.job['args'][1])
            if pictures.is_dir():
                tar = subprocess.run(['tar', '-C', str(pictures), '-cf', '-', '.'], capture_output=True)
                if on_nexus(f'mkdir -p {there} && tar -C {there} -xf -', tar.stdout, 600)[0]:
                    return False
            if on_nexus(f'cat > mira-queue/results/{shlex.quote(self.id)}.log', self.log.read_bytes(), 120)[0]:
                return False
        if queue('returned', self.id, self.word)[0]:
            return False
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
    for s in (signal.SIGTERM, signal.SIGINT):
        signal.signal(s, lambda sig, _f: stopping.append(sig))
    until = time.time() + hours * 3600
    say(f"{host} takes {' and '.join(take)} until {time.strftime('%H:%M', time.localtime(until))}{f', {most} at most' if most else ''}, pid {os.getpid()}")
    while True:
        for j in list(live):
            j.look()
            if j.child.poll() is None and time.time() - j.began > LIMIT_S[j.kind]:
                j.late = True
                j.stop()
            if j.child.poll() is not None:
                live.remove(j)
                j.ended()
                unsent.append(j)
        unsent = [j for j in unsent if not j.send()]
        ending = stopping or time.time() > until or most and count >= most or (PLACE / 'drain').exists()
        if stopping:
            for j in live:
                j.stop()
                queue('returned', j.id, 'again')
                clean(j.mark)
            break
        if ending and not live and not unsent:
            break
        timing = (PLACE / 'timing').exists() and time.time() - (PLACE / 'timing').stat().st_mtime < TIMING_S
        load = load_now()
        why = ('it takes no more' if ending else 'nothing starts beside a timing run' if timing else 'nothing starts on battery power' if on_battery()
               else f'nothing starts while the load is above {LOAD}, it is {load:.0f}' if load > LOAD else '')
        able = [k for k in take if len(live) < len(IDLE[KINDS[k]])]
        may = able and not why and time.time() > empty and not unsent
        if why:
            words = f'{len(live)} running, {why}'
        if top is None and may:
            top = look()
        elif top is not None and top.poll() is not None:
            seen, top = idle(top), None
            if may:  # still, now that the look has ended
                need = min(IDLE[KINDS[k]][len(live)] for k in able)
                words = f'{len(live)} running, {seen:.0f} percent idle' + ('' if seen >= need else f', the next one starts at {need}')
                if seen >= need:
                    for kind in able:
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
                            queue('returned', job['id'], 'again')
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
    (PLACE / 'drain').unlink(missing_ok=True)
    queue('beat', host, 'its worker has ended')
    say('ended')


if __name__ == '__main__':
    given = dict(zip(sys.argv[2::2], sys.argv[3::2]))
    lanes = given.get('--take', '').split(',')
    if len(sys.argv) < 4 or len(sys.argv) % 2 or sys.argv[1].startswith('-') or set(given) - {'--take', '--hours', '--most'} or not set(lanes) <= set(KINDS):
        sys.exit(__doc__)
    main(sys.argv[1], lanes, float(given.get('--hours', 10)), int(given.get('--most', 0)))
