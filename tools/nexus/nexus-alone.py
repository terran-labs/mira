"""nexus-alone.py <timeout s> <command...>: run one job of ours with no other job of ours beside it.

It takes a turn among cost runs, lets every job already waiting go first, asks the suite, run and browser queues (heavy.py) to start nothing new,
waits for the jobs already running to finish, then runs the command holding every slot. Nothing is
stopped to make room. The holds name this process, so they lift when it ends, even if killed."""
import fcntl, os, re, signal, subprocess, sys, time
from pathlib import Path

LOCKS = Path.home() / 'mira-locks'
QUEUES = {n.lower(): int(k) for n, k in re.findall(r'^(\w+)_SLOTS=(\d+)', (Path.home() / 'mira-runner/nexus-lanes.sh').read_text(), re.M)}
if os.environ.get('NEXUS_ALONE'):  # alone in one lane only, for example NEXUS_ALONE=browser
    QUEUES = {k: v for k, v in QUEUES.items() if k == os.environ['NEXUS_ALONE']}
limit, command = float(sys.argv[1]), sys.argv[2:]
fds = []


def take(path, label):
    f = open(path, 'a+')
    said = False
    while True:
        try:
            fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
            fds.append(f)
            return
        except BlockingIOError:
            if not said:
                print(f'[alone {time.strftime("%H:%M:%S")}] waiting for {label}', flush=True)
                said = True
            time.sleep(1)


def let_earlier_jobs_start(since):
    """Fair turns: whoever was waiting for a slot before this run came gets it first."""
    said = False
    while True:
        ahead = 0
        for name in QUEUES:
            for path in (LOCKS / name).glob('waiting-*'):
                try:
                    pid, began = path.read_text().split()[:2]
                    os.kill(int(pid), 0)
                    ahead += float(began) < since
                except (OSError, ValueError):
                    pass  # it started, or it died
        if not ahead:
            return
        if not said:
            print(f'[alone {time.strftime("%H:%M:%S")}] {ahead} of our jobs came first; waiting for them', flush=True)
            said = True
        time.sleep(1)


def main():
    since = time.time()
    for name in QUEUES:
        (LOCKS / name).mkdir(parents=True, exist_ok=True)
    take(LOCKS / 'cost.lock', 'another cost run')
    let_earlier_jobs_start(since)
    owners, holds, child = [], [], None

    def stop(sig, _frame):
        if child is not None and child.poll() is None:
            os.killpg(child.pid, sig)
        else:
            raise SystemExit(128 + sig)
    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    try:
        # One queue at a time, the slow one first: captures keep running while the suites finish.
        for name, slots in QUEUES.items():
            draft = LOCKS / name / f'hold-draft.{os.getpid()}'
            draft.write_text(f'{os.getpid()}\n')
            os.replace(draft, LOCKS / name / 'hold')
            holds.append(LOCKS / name / 'hold')
            for i in range(1, slots + 1):
                take(LOCKS / name / f'slot-{i}.lock', f'our running {name} job to finish')
                owner = LOCKS / name / f'slot-{i}.owner'
                owner.write_text(f'{os.getpid()} alone {time.time():.0f} ' + ' '.join(command) + '\n')
                owners.append(owner)
        print(f'[alone {time.strftime("%H:%M:%S")}] nothing else of ours is running, load {os.getloadavg()[0]:.1f}', flush=True)
        child = subprocess.Popen(['nice', '-n', '5', *command], start_new_session=True, pass_fds=[f.fileno() for f in fds])
        try:
            code = child.wait(timeout=limit)
        except subprocess.TimeoutExpired:
            print(f'[alone] stopped after {limit:.0f} s', flush=True)
            code = 124
        for sig in (signal.SIGTERM, signal.SIGKILL):  # what is left of this job's own group
            try:
                os.killpg(child.pid, sig)
            except (ProcessLookupError, PermissionError):
                break
            time.sleep(3)
        child.wait()
        return code if code >= 0 else 128 - code
    finally:
        for path in owners + holds:
            path.unlink(missing_ok=True)


sys.exit(main())
