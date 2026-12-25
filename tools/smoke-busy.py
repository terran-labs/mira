#!/usr/bin/env python3
"""How busy the machine is around a release's two-player smoke test (#920).

  smoke-busy.py wait <what>          wait, ten minutes at most, for half the processor to be idle
  smoke-busy.py start <file> <what>  the same wait (none with MIRA_BUSY_WAIT_S=0), then keep a reading
  smoke-busy.py end <file> <what>    the machine again, and who used it since the start

A good build once failed its release because the Mac was busy with a backup, which the load, an
average over the last minute, did not show. This only waits and warns: it stops nothing, and always
exits 0. Half is a guess. If three releases show readings that never differ from the load, delete it.
"""
import os
import re
import subprocess
import sys
import time

SAMPLE_S = int(os.environ.get('MIRA_BUSY_SAMPLE_S', '10'))
WAIT_S = int(os.environ.get('MIRA_BUSY_WAIT_S', '600'))
IDLE = 50


def run(*argv):
    return subprocess.run(argv, stdout=subprocess.PIPE, text=True, timeout=SAMPLE_S + 60, check=True).stdout


def used():
    """Processor seconds so far of every process, by pid and name."""
    out = {}
    for line in run('ps', '-Axo', 'pid=,time=,comm=').splitlines():
        pid, clock, name = line.split(None, 2)
        seconds = 0.0
        for part in re.split('[:-]', clock):
            seconds = seconds * 60 + float(part)
        out[f'{pid} {os.path.basename(name)}'] = seconds
    return out


def busiest(before, after, seconds):
    rose = sorted(((after[k] - before[k], k.split(' ', 1)[1]) for k in after if k in before), reverse=True)
    return ', '.join(f'{name} {100 * s / seconds:.0f}%' for s, name in rose[:5] if s > 0) or 'none'


def reading():
    """Idle percent over the sample, and the line that reports it. Percentages of a process are of one core."""
    before, begun = used(), time.time()
    # The first row is the average since the machine started; the second is the sample.
    idle, load = (float(run('iostat', '-n', '0', '-c', '2', '-w', str(SAMPLE_S)).splitlines()[-1].split()[i]) for i in (2, 3))
    after = used()
    return idle, f'idle {idle:.0f}% over {SAMPLE_S} s, load {load}, busiest: {busiest(before, after, time.time() - begun)}'


def say(what, text):
    print(f'SMOKE MACHINE {what}: {text} ({time.strftime("%H:%M:%S")})', flush=True)


def wait(what):
    begun = time.time()
    idle, line = reading()
    if idle < IDLE and WAIT_S:
        say(what, f'busy, waiting up to {WAIT_S} s. {line}')
        while idle < IDLE and time.time() - begun < WAIT_S:
            idle, line = reading()
        waited = f'after {time.time() - begun:.0f} s'
        line = f'{"WARNING, still busy" if idle < IDLE else "quiet"} {waited}, going on. {line}'
    say(what, line)


def main(action, *rest):
    if action == 'wait':
        return wait(f'{rest[0]} before')
    path, what = rest
    if action == 'start':
        wait(f'{what} start')
        with open(path, 'w') as f:
            f.write(f'{time.time()}\n' + ''.join(f'{s} {k}\n' for k, s in used().items()))
        return
    # Read who used the machine during the test before sampling again. Our own browsers have gone by now.
    after, now = used(), time.time()
    with open(path) as f:
        begun = float(f.readline())
        before = {k: float(s) for s, k in (line.rstrip('\n').split(' ', 1) for line in f)}
    say(f'{what} end', f'{reading()[1]}; during the test: {busiest(before, after, now - begun)}')


try:
    main(*sys.argv[1:])
except Exception as e:  # a reading is never worth a release
    print(f'SMOKE MACHINE not read: {type(e).__name__}: {e}', flush=True)
