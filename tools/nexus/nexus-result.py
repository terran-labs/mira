"""nexus-result.py <commit> <PASS|FAIL> <typecheck rc> <vitest rc> <tools rc> <log prefix> <wall seconds>
nexus-result.py report <name> <commit> <exit code> <log file> <wall seconds>

Write what a suite found to ~/mira-queue/suites/suite-<commit>.json, for a release on the Mac to read back
(tools/release-tiers.mjs, #1050). The release does not run its unit suite on the Mac: the owner, 24 December
2026, "This box needs to be responsive at all times." It accepts this file instead, for the exact commit it
is about to freeze, and counts the results again from the lines kept here.

The file names the commit and its tree, so a pass for another commit cannot be used, and carries the ends
of the three logs, so the release reads the same summary lines it would have printed itself. It is a plain
file and proves nothing about who wrote it: the release trusts our own home folder on Nexus.

A suite that ran in a checkout an earlier job had used (#1066) is written as suite-reused-<commit>.json, where no
release looks. So a release never rests on one, whoever queued it, and it never takes the place of a fresh one.
Prints the path as `NEXUS SUITE RESULT <path>`.

The second form is for a report that a production promotion reads and that never decides it (the cave driving
report, nexus-cave.sh): it writes ~/mira-queue/suites/<name>-<commit>.json with the report's exit code and its
output, and prints `NEXUS REPORT RESULT <path>`."""
import json
import os
import re
import subprocess
import sys
import time
from pathlib import Path

ANSI = re.compile(r'\x1b\[[0-9;?]*[ -/]*[@-~]')
# The lines the release counts from: Vitest's summary, node --test's summary and unittest's.
SUMMARY = re.compile(r'^\s*(Test Files|Tests|Duration)\s|^(ℹ|#)\s+(tests|pass|fail|cancelled|skipped|todo)\s+\d+\s*$|^Ran \d+ tests? in |^OK\b|^FAILED\b')


def kept(path, tail=40):
    """The summary lines of a log wherever they are, then its last lines, without colour codes."""
    try:
        lines = ANSI.sub('', Path(path).read_text(errors='replace')).splitlines()
    except FileNotFoundError:
        return ''
    head = [line for line in lines[:-tail] if SUMMARY.search(line)]
    return '\n'.join(head + lines[-tail:])


def write(stem, commit, wall, result):
    """Add what every result carries and put it at ~/mira-queue/suites/<stem>-<commit>.json. Returns the path."""
    repo = Path.home() / 'mira'
    tree = subprocess.run(['git', '-C', str(repo), 'rev-parse', f'{commit}^{{tree}}'], capture_output=True, text=True).stdout.strip()
    installed = Path.home() / 'mira-runner/INSTALLED'
    result = {
        **result, 'version': 1, 'commit': commit, 'tree': tree,
        'finished': time.strftime('%Y-%m-%dT%H:%M:%S%z'), 'wallS': int(wall), 'load': os.getloadavg()[0],
        'cores': os.cpu_count(), 'checkout': os.environ.get('NEXUS_CHECKOUT', ''), 'queueJob': os.environ.get('NEXUS_QUEUE_JOB', ''),
        'runner': installed.read_text().strip() if installed.exists() else '',
    }
    folder = Path.home() / 'mira-queue/suites'
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / f'{stem}-{commit}.json'
    # A pass is never replaced by a later failure of the same commit without a trace: the old file is kept beside it.
    if path.exists():
        path.rename(folder / f'{stem}-{commit}.{int(path.stat().st_mtime)}.json')
    tmp = path.with_suffix('.tmp')
    tmp.write_text(json.dumps(result, indent=1) + '\n')
    tmp.rename(path)
    return path


def main(argv):
    if len(argv) == 6 and argv[0] == 'report':
        _, name, commit, code, log, wall = argv
        if not re.fullmatch(r'[a-z][a-z0-9-]*', name):
            print(f'a report is named in small letters and hyphens, not {name!r}')
            return 2
        try:  # a report's table is short, so all of it is kept, up to a size no table reaches
            output = ANSI.sub('', Path(log).read_text(errors='replace'))[-60000:]
        except FileNotFoundError:
            output = ''
        print(f"NEXUS REPORT RESULT {write(name, commit, wall, {'kind': 'nexus-report', 'name': name, 'exit': int(code), 'output': output})}")
        return 0
    if len(argv) != 7:
        print(__doc__)
        return 2
    commit, verdict, t, v, o, log, wall = argv
    payload = {
        'kind': 'nexus-suite', 'verdict': verdict, 'vitestLog': f'{log}-vitest.log',  # whole, for the weekly test report (#1103)
        'checks': {
            'typecheck': {'exit': int(t), 'output': kept(f'{log}-typecheck.log')},
            'unit-suite': {'exit': int(v), 'output': kept(f'{log}-vitest.log')},
            'tool-tests': {'exit': int(o), 'output': kept(f'{log}-tools.log')},
        },
    }
    timeouts_path = Path(f'{log}-timeouts.json')
    if timeouts_path.exists():
        try:
            payload['shortTimeouts'] = json.loads(timeouts_path.read_text(errors='replace'))
        except ValueError:
            pass
    path = write('suite-reused' if os.environ.get('NEXUS_CHECKOUT') == 'reused' else 'suite', commit, wall, payload)
    print(f'NEXUS SUITE RESULT {path}')
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
