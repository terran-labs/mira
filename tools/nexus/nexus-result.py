"""nexus-result.py <commit> <PASS|FAIL> <typecheck rc> <vitest rc> <tools rc> <log prefix> <wall seconds>

Write what a suite found to ~/mira-queue/suites/suite-<commit>.json, for a release on the Mac to read back
(tools/release-tiers.mjs, #1050). The release does not run its unit suite on the Mac: the owner, 24 December
2026, "This box needs to be responsive at all times." It accepts this file instead, for the exact commit it
is about to freeze, and counts the results again from the lines kept here.

The file names the commit and its tree, so a pass for another commit cannot be used, and carries the ends
of the three logs, so the release reads the same summary lines it would have printed itself. It is a plain
file and proves nothing about who wrote it: the release trusts our own home folder on Nexus.
Prints the path as `NEXUS SUITE RESULT <path>`."""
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


def main(argv):
    if len(argv) != 7:
        print(__doc__)
        return 2
    commit, verdict, t, v, o, log, wall = argv
    repo = Path.home() / 'mira'
    tree = subprocess.run(['git', '-C', str(repo), 'rev-parse', f'{commit}^{{tree}}'], capture_output=True, text=True).stdout.strip()
    installed = Path.home() / 'mira-runner/INSTALLED'
    result = {
        'kind': 'nexus-suite', 'version': 1, 'commit': commit, 'tree': tree, 'verdict': verdict,
        'checks': {
            'typecheck': {'exit': int(t), 'output': kept(f'{log}-typecheck.log')},
            'unit-suite': {'exit': int(v), 'output': kept(f'{log}-vitest.log')},
            'tool-tests': {'exit': int(o), 'output': kept(f'{log}-tools.log')},
        },
        'finished': time.strftime('%Y-%m-%dT%H:%M:%S%z'), 'wallS': int(wall), 'load': os.getloadavg()[0],
        'cores': os.cpu_count(), 'queueJob': os.environ.get('NEXUS_QUEUE_JOB', ''),
        'runner': installed.read_text().strip() if installed.exists() else '',
    }
    folder = Path.home() / 'mira-queue/suites'
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / f'suite-{commit}.json'
    # A pass is never replaced by a later failure of the same commit without a trace: the old file is kept beside it.
    if path.exists():
        path.rename(folder / f'suite-{commit}.{int(path.stat().st_mtime)}.json')
    tmp = path.with_suffix('.tmp')
    tmp.write_text(json.dumps(result, indent=1) + '\n')
    tmp.rename(path)
    print(f'NEXUS SUITE RESULT {path}')
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
