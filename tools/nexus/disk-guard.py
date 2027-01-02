#!/usr/bin/env python3
"""disk-guard.py [--start 130] [--floor 120] [--load 12] -- <command> [args...]

For our jobs on the M5, the owner's laptop, whose own disk limit may be off (ops/PROTOCOL.md, section 4).
Starts the command only with at least --start GB free and a one minute load of at most --load, looks at the free
space every two seconds while it runs, and ends the job when less than --floor GB are free (GB = 1e9 bytes).

It signals only its own process group, which is this job and nothing else: it must be started directly by node_exec
(argv), so that it leads that group, and refuses otherwise. A cancel by the node reaches the same group.
Exit: the command's own code; 75 not started; 76 ended because of the disk.
"""
import os, signal, subprocess, sys, time

def free_gb():
    s = os.statvfs(os.path.expanduser('~'))
    return s.f_bavail * s.f_frsize / 1e9

def main():
    a = sys.argv[1:]
    want = {'--start': 130.0, '--floor': 120.0, '--load': 12.0}
    while a and a[0] in want:
        want[a[0]] = float(a[1]); a = a[2:]
    if len(a) < 2 or a[0] != '--': sys.exit(__doc__)
    say = lambda *w: print('[disk-guard %s]' % time.strftime('%H:%M:%S'), *w, flush=True)
    if os.getpgrp() != os.getpid():
        say('NOT STARTED: I do not lead my own process group; start me directly as argv'); return 75
    free, load = free_gb(), os.getloadavg()[0]
    if free < want['--start'] or load > want['--load'] or want['--floor'] > want['--start']:
        say('NOT STARTED: %.1f GB free (need %g), load %.1f (at most %g)' % (free, want['--start'], load, want['--load'])); return 75
    say('start: %.1f GB free, load %.1f, floor %g GB' % (free, load, want['--floor']))
    job, low = subprocess.Popen(a[1:]), free
    while job.poll() is None:
        try: job.wait(timeout=2)
        except subprocess.TimeoutExpired: pass
        free = free_gb(); low = min(low, free)
        if free < want['--floor'] and job.poll() is None:
            say('ENDED BECAUSE OF THE DISK: %.1f GB free, floor %g' % (free, want['--floor']))
            signal.signal(signal.SIGTERM, signal.SIG_IGN)
            os.killpg(0, signal.SIGTERM)          # 0 = my own group only
            try: job.wait(timeout=10)
            except subprocess.TimeoutExpired: pass
            time.sleep(1)
            say('exit 76; whatever is left of this job is killed now')
            signal.signal(signal.SIGCHLD, signal.SIG_DFL)
            left = subprocess.run(['ps', '-o', 'pid=,pgid=', '-ax'], capture_output=True, text=True).stdout.split('\n')
            for line in left:
                p = line.split()
                if len(p) == 2 and int(p[1]) == os.getpgrp() and int(p[0]) != os.getpid():
                    try: os.kill(int(p[0]), signal.SIGKILL)
                    except ProcessLookupError: pass
            return 76
    say('done: rc %s, lowest %.1f GB free' % (job.returncode, low))
    return job.returncode if job.returncode >= 0 else 128 - job.returncode

sys.exit(main())
