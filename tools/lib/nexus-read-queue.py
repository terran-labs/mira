"""Reads our job queue on Nexus and prints it as JSON. It writes nothing there.

tools/nexus-collector.mjs sends this file over SSH: python3 -I - <since>, a Unix time. Every waiting and running
job is printed, and each finished one whose record was written at or after <since>. nexus-queue.py is not called:
its `list` stops at the last 40 finished jobs, and starting it creates folders.
Waiting is read before running and running before done, so a job that moves on meanwhile is seen at least once.
"""
import json, os, sys, time
from pathlib import Path

ROOT = Path.home() / 'mira-queue'
KEEP = ('id', 'type', 'kind', 'name', 'branch', 'issues', 'by', 'added', 'started', 'finished', 'rc', 'unmeasured')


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
        row.update(folder=folder, commit=(job.get('args') or [None])[0])
        if folder == 'done':
            result = ROOT / 'results' / (job['id'] + '.txt')
            row['resultFile'] = str(result)
            row['lines'] = [l[:400] for l in result.read_text(errors='replace').splitlines()[-41:]] if result.exists() else []
        yield row


if not ROOT.is_dir():
    sys.exit('there is no job queue in this home folder')  # never an empty list: that reads as nothing to do
now = time.time()
jobs = {}
for folder, since in (('waiting', 0), ('running', 0), ('done', float(sys.argv[1]))):
    for row in read(folder, since):
        jobs[row['id']] = row
json.dump({'now': now, 'jobs': list(jobs.values())}, sys.stdout)
