"""Reads our job queue on Nexus and prints it as JSON. It writes nothing there.

tools/nexus-collector.mjs sends this file over SSH: python3 -I - <since>, a Unix time. Every waiting and running
job is printed, and each finished one whose record was written at or after <since>. nexus-queue.py is not called:
its `list` stops at the last 40 finished jobs, and starting it creates folders.
Waiting is read before running and running before done, so a job that moves on meanwhile is seen at least once.

The last lines of a job say how it ended. What its tests did is often further up, or only in a file the job wrote for
itself, so `evidence` holds those lines from the whole log and from the text files it kept. An output folder is named
after the job and never emptied, so a file older than the job is an earlier job's and is not read.
"""
import json, os, re, sys, tarfile, time
from pathlib import Path

ROOT = Path.home() / 'mira-queue'
KEEP = ('id', 'type', 'kind', 'name', 'branch', 'issues', 'by', 'added', 'started', 'finished', 'rc', 'unmeasured')


ANSI = re.compile(r'\x1b\[[0-9;]*[A-Za-z]')
TELLS = re.compile(r'^\s*(?:Tests|Test Files)\s+.*\d+ (?:passed|failed)|(?:FAIL|\u2713)\s+tests/|^[#\u2139] (?:pass|fail) \d|^test at \S+\.test\.'
                   r'|WANT_FAIL|should fail|must not be 0|failure is what|without the|unfixed|red ?proof|old (?:game )?code', re.I | re.M)


def told(text):
    return list(dict.fromkeys(l.rstrip()[:240] for l in ANSI.sub('', text).splitlines() if TELLS.search(l)))[:800]


def evidence(job):
    """Lines about tests, one list for each place they were found in."""
    found = []
    for end in ('.log', '.txt'):
        path = ROOT / 'results' / (job['id'] + end)
        if path.exists():
            found.append(told(path.read_text(errors='replace')))
    kept = ROOT / 'results' / (job['id'] + '.tgz')
    if (job.get('type') or job.get('kind')) == 'run' and kept.exists() and kept.stat().st_size < 8_000_000:  # a capture's is pictures
        try:
            with tarfile.open(kept) as tar:
                for m in tar:
                    if m.isfile() and m.name.startswith('out/') and re.search(r'\.(?:log|txt)$', m.name) and m.size < 3_000_000 and m.mtime >= job.get('started', 0) - 1:
                        found.append(told(tar.extractfile(m).read().decode(errors='replace')))
        except (tarfile.TarError, OSError, EOFError):
            pass
    return [lines for lines in found if lines]


def read(folder, since):
    for entry in os.scandir(ROOT / folder):
        if entry.name.startswith('.') or not entry.name.endswith('.json'):
            continue
        try:
            if entry.stat().st_mtime < since:
                continue
            job = json.loads(Path(entry.path).read_text())
        except (FileNotFoundError, ValueError):
            continue  # it moved on, or is being written: the next read has it
        row = {k: job[k] for k in KEEP if k in job}
        row.update(folder=folder, commit=(job.get('args') or [None])[0], type=job.get('type') or job.get('kind'))
        if folder == 'done':
            result = ROOT / 'results' / (job['id'] + '.txt')
            row['resultFile'] = str(result)
            row['lines'] = [l[:400] for l in result.read_text(errors='replace').splitlines()[-41:]] if result.exists() else []
            row.update(evidence=evidence(job), args=[str(a)[:6000] for a in job.get('args', [])[1:]])
        yield row


if not ROOT.is_dir():
    sys.exit('there is no job queue in this home folder')  # never an empty list: that reads as nothing to do
now = time.time()
jobs = {}
for folder, since in (('waiting', 0), ('running', 0), ('done', float(sys.argv[1]))):
    for row in read(folder, since):
        jobs[row['id']] = row
json.dump({'now': now, 'jobs': list(jobs.values())}, sys.stdout)
