"""nexus-strays.py <folder> [--pids 1,2,3] [--parent-gone] [--look]

Stop the endless loops that tools/heavy.test.py left behind before its fix at ad3543780 (24 December 2026):
`python3 -c 'while True: pass'`, one a suite run, each burning a core for ever. Branches cut before the fix
still leave them. A process is stopped only when all of these hold, each read for that one PID:

  - it belongs to our user,
  - its command line is exactly that loop,
  - its working folder is inside <folder> (a job's own worktree, or the folder that holds them all),
  - with --parent-gone, its parent has ended (parent PID 1),
  - with --pids, it is one of those PIDs.

Never by name or pattern alone, never another user's process. --look lists and stops nothing.
Prints one line for each process and ends with 'strays: N', the number stopped (or found, with --look)."""
import os
import re
import signal
import subprocess
import sys

LOOP = re.compile(r'^(\S+) -c while True: pass$')


def cwd_of(pid):
    out = subprocess.run(['lsof', '-a', '-p', str(pid), '-d', 'cwd', '-Fn'], capture_output=True, text=True).stdout
    return next((line[1:] for line in out.splitlines() if line.startswith('n')), '')


def strays(folder, only=None, parent_gone=False):
    folder = os.path.realpath(folder)
    found = []
    ps = subprocess.run(['ps', '-U', str(os.getuid()), '-o', 'pid=,ppid=,uid=,args=', '-ww'], capture_output=True, text=True).stdout
    for line in ps.splitlines():
        parts = line.strip().split(None, 3)
        if len(parts) < 4:
            continue
        pid, ppid, uid, args = int(parts[0]), int(parts[1]), int(parts[2]), parts[3]
        m = LOOP.match(args)
        if uid != os.getuid() or not m or not os.path.basename(m.group(1)).lower().startswith('python'):
            continue
        if only is not None and pid not in only:
            continue
        if parent_gone and ppid != 1:
            continue
        cwd = cwd_of(pid)
        if not cwd or not (os.path.realpath(cwd) + '/').startswith(folder + '/'):
            continue
        found.append((pid, ppid, cwd))
    return found


def main(argv):
    if not argv or argv[0].startswith('-'):
        print(__doc__)
        return 2
    folder, rest = argv[0], argv[1:]
    only = {int(p) for p in rest[rest.index('--pids') + 1].split(',')} if '--pids' in rest else None
    look = '--look' in rest
    n = 0
    for pid, ppid, cwd in strays(folder, only, '--parent-gone' in rest):
        if not look:
            try:
                os.kill(pid, signal.SIGTERM)
            except ProcessLookupError:
                continue
        n += 1
        print(f"{'found' if look else 'stopped'} {pid} parent {ppid} in {cwd}")
    print(f'strays: {n}')
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
