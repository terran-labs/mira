#!/usr/bin/env python3
"""nexus-away.py <host> [--hours H]: make captures from the Nexus queue on another Mac, and send the results back.

It runs on that other Mac, which belongs to other work too. A capture starts only when the processors have been at
least 40 percent idle over the last 30 seconds, and a second beside it only at 60 percent; a job that finds the
Mac busy waits. The load average is not used: on the M5 it read 40 while half the machine was idle.

`nexus-queue.py lend` on Nexus decides what may go (see there) and hands over one job. This script fetches its
commit and its files, runs the same nexus-capture.sh Nexus uses, sends the log and the pictures back and reports the
end with `returned`. Nexus is reached by the SSH alias `nexus` (NEXUS_SSH) that this Mac already has: no key,
password or host key is added. Everything stays in the home folder: ~/mira, ~/mira-runner, ~/mira-nm, ~/mira-out.
Whoever measures time on this Mac does `touch ~/mira-lent/timing` first and removes it afterwards: meanwhile nothing
starts. Nothing starts while the Mac runs on its battery either: somebody has it with them. If this script dies, Nexus takes its jobs back after ten minutes without a word. SIGTERM hands them back at once.
"""
import json, os, re, shlex, shutil, signal, subprocess, sys, time
from pathlib import Path

HOME = Path.home()
SSH = ['ssh', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ConnectTimeout=10', '-o', 'ServerAliveInterval=15']
NEXUS = os.environ.get('NEXUS_SSH', 'nexus')
IDLE = (40, 60)  # percent idle before the first capture, and before a second one beside it
LOOK_S = int(os.environ.get('NEXUS_AWAY_LOOK_S') or 15)  # two looks of this length, and both must be idle enough
EMPTY_S = float(os.environ.get('NEXUS_AWAY_EMPTY_S') or 60)  # nothing to take: ask again after this
LIMIT_S = 2 * 3600  # nexus-capture.sh stops a capture at its own limit; this covers one that hangs outside it
TIMING_S = 2 * 3600  # a timing run's mark that is older was forgotten
PLACE, OUT = HOME / 'mira-lent', HOME / 'mira-out'
PLAIN = re.compile(r'[A-Za-z0-9][A-Za-z0-9._~-]{0,119}')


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
    """Start measuring how idle the processors are. It takes two times LOOK_S, and a capture that ends meanwhile is
    sent back meanwhile."""
    return subprocess.Popen(['top', '-l', '3', '-n', '0', '-s', str(LOOK_S)], stdout=subprocess.PIPE, text=True)


def idle(top):
    """The lower of the two looks, in percent. The first sample of top is since boot."""
    seen = [float(v) for v in re.findall(r'CPU usage:.*?([\d.]+)% idle', top.stdout.read())][1:]
    return min(seen) if seen else 0.0


def on_battery():
    """True while this Mac runs on its battery. A Mac that cannot say counts as plugged in."""
    try:
        return "'Battery Power'" in subprocess.run(['pmset', '-g', 'batt'], capture_output=True, text=True, timeout=10).stdout
    except (OSError, subprocess.TimeoutExpired):
        return False


def inside(parent, name):
    """parent/name, when that is one plain name right inside parent, and an error for anything else: `..`, `/`, a
    path, a link to elsewhere. This Mac is not ours, so everything this script writes or deletes goes through here."""
    if not isinstance(name, str) or not PLAIN.fullmatch(name) or (parent / name).resolve() != parent.resolve() / name:
        raise ValueError(f'{name!r} is not one plain name inside {parent}')
    return parent / name


def paths(job):
    """What a job has on this Mac: its files, its log and its pictures."""
    return inside(PLACE, job['id']), inside(PLACE, job['id'] + '.log'), inside(OUT, job['args'][1])


def prepare(job):
    """Fetch the commits and files a job needs. Its arguments, with the files where they are here."""
    folder, _, pictures = paths(job)
    if pictures.exists():  # not this job's, so it is not this script's to fill or to delete
        raise RuntimeError(f'{pictures} is here already')
    folder.mkdir()
    git = ['git', '-C', str(HOME / 'mira')]
    missing = [c for c in job['commits'] if subprocess.run([*git, 'cat-file', '-e', c + '^{commit}'], capture_output=True).returncode]
    if missing:
        subprocess.run([*git, 'fetch', '-q', f'{NEXUS}:mira', *missing], check=True, timeout=600, env={**os.environ, 'GIT_SSH_COMMAND': shlex.join(SSH)})
    args = list(job['args'])
    for i, flag in enumerate(args[:-1]):
        if flag == '--with':
            r = subprocess.run([*SSH, NEXUS, 'cat ' + shlex.quote(args[i + 1])], capture_output=True, timeout=120)
            if r.returncode:
                raise RuntimeError(f'could not fetch {args[i + 1]}')
            args[i + 1] = str(inside(folder, Path(args[i + 1]).name))
            Path(args[i + 1]).write_bytes(r.stdout)
    return args


def start(job):
    args, log = prepare(job), paths(job)[1]
    env = {**os.environ, 'NEXUS_QUEUE_JOB': job['id']}
    with open(log, 'w') as out:
        child = subprocess.Popen(['bash', str(HOME / 'mira-runner/nexus-capture.sh'), *args], stdout=out, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL, start_new_session=True, env=env)
    say(f"{job['id']} {job.get('name', '')} started, pid {child.pid}")
    return child, log, time.time()


def stop(child):
    """Stop a capture this script started, with everything it started, by its own process group."""
    try:
        os.killpg(child.pid, signal.SIGTERM)
        child.wait(timeout=40)
    except subprocess.TimeoutExpired:
        os.killpg(child.pid, signal.SIGKILL)
        child.wait()
    except ProcessLookupError:
        pass


def clean(job, ran=True):
    """Remove this Mac's copies of a job. The pictures only when it ran: prepare() saw that they were not there before."""
    try:
        folder, log, pictures = paths(job)
    except ValueError as e:
        return say(f'nothing deleted: {e}')
    shutil.rmtree(folder, ignore_errors=True)
    log.unlink(missing_ok=True)
    if ran:
        shutil.rmtree(pictures, ignore_errors=True)


def send(job, code, log):
    """Send the log and the pictures, then report the end. False while Nexus cannot be reached."""
    still, _ = on_nexus(f"test -e mira-queue/running/{shlex.quote(job['id'])}.json")
    if still == 1:  # Nexus had no word from here for too long, took the job back and makes it itself
        say(f"{job['id']} was taken back meanwhile, its result is dropped")
        clean(job)
        return True
    if still:
        return False
    pictures = OUT / job['args'][1]
    if pictures.is_dir() and not pictures.is_symlink():
        tar = subprocess.run(['tar', '-C', str(pictures.parent), '-cf', '-', pictures.name], capture_output=True)
        if on_nexus('mkdir -p mira-out && tar -C mira-out -xf -', tar.stdout, 600)[0]:
            return False
    if on_nexus(f"cat > mira-queue/results/{shlex.quote(job['id'])}.log", log.read_bytes(), 120)[0]:
        return False
    if queue('returned', job['id'], str(code))[0]:
        return False
    clean(job)
    say(f"{job['id']} {job.get('name', '')} ended rc={code}, sent back")
    return True


def main(host, hours):
    PLACE.mkdir(exist_ok=True)
    stopping, live, unsent, told, empty, top, words, sent, heard = [], {}, [], 0, 0, None, 'looking how idle this Mac is', '', ''
    for s in (signal.SIGTERM, signal.SIGINT):
        signal.signal(s, lambda sig, _f: stopping.append(sig))
    until = time.time() + hours * 3600
    say(f'{host} takes captures until {time.strftime("%H:%M", time.localtime(until))}, pid {os.getpid()}')
    while True:
        for jid, (job, child, log, began) in list(live.items()):
            if child.poll() is None and time.time() - began > LIMIT_S:
                stop(child)
            if child.poll() is not None:
                del live[jid]
                unsent.append((job, child.returncode, log))
        unsent = [u for u in unsent if not send(*u)]
        ending = stopping or time.time() > until or (PLACE / 'drain').exists()
        if stopping:
            for jid, (job, child, log, _) in live.items():
                stop(child)
                queue('returned', jid, 'again')
                clean(job)
            break
        if ending and not live and not unsent:
            break
        timing = (PLACE / 'timing').exists() and time.time() - (PLACE / 'timing').stat().st_mtime < TIMING_S
        battery = on_battery()
        may = not ending and not timing and not battery and len(live) < len(IDLE) and time.time() > empty and not unsent
        if ending or timing or battery:
            words = f"{len(live)} running, {'it takes no more' if ending else 'nothing starts beside a timing run' if timing else 'nothing starts on battery power'}"
        if top is None and may:
            top = look()
        elif top is not None and top.poll() is not None:
            seen, top = idle(top), None
            if may:  # still, now that the look has ended
                need = IDLE[len(live)]
                words = f'{len(live)} running, {seen:.0f} percent idle' + ('' if seen >= need else f', the next one starts at {need}')
                if seen >= need:
                    code, text = queue('lend', host)
                    line = next((l for l in reversed(text.splitlines()) if l.startswith('{')), None)
                    if line:
                        job = json.loads(line)
                        try:
                            live[job['id']] = (job, *start(job))
                            words, heard = f'{len(live)} running', ''
                        except Exception as e:  # a commit or a file did not come: Nexus makes this one itself
                            say(f"{job['id']} goes back: {e}")
                            queue('returned', job['id'], 'again')
                            clean(job, ran=False)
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
    if len(sys.argv) < 2 or sys.argv[1].startswith('-'):
        sys.exit(__doc__)
    main(sys.argv[1], float(sys.argv[sys.argv.index('--hours') + 1]) if '--hours' in sys.argv else 10)
