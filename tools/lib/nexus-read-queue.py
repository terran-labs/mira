"""The Nexus queue as one JSON object on stdout: {now, more, jobs}. It opens files for reading and nothing else.

tools/nexus-collector.mjs sends this file over SSH: python3 -I - <since> [seconds], with <since> a Unix time. Every
waiting and running job is printed, and each finished one whose record was written after <since>, oldest first. After
[seconds] it stops: `more` is true and `now` is how far it came, so the next call goes on from there.
nexus-queue.py is not called: its `list` stops at the last 40 finished jobs, and starting it creates folders.
Waiting is read before running and running before done, so a job that moves on meanwhile is seen at least once.

The last lines of a job say how it ended. What its tests did is often further up, or only in a file the job wrote for
itself, so `evidence` holds those lines from the whole log and from the text files it kept, in their order, one list for
each. An output folder is named after the job and never emptied, so a file older than the job is an earlier job's and is
not read. What decides is never dropped and never merged with an equal line: two runs may both print "1 failed (1)".
"""
import json, os, re, sys, tarfile, time
from pathlib import Path

ROOT = Path.home() / 'mira-queue'
KEEP = ('id', 'type', 'kind', 'name', 'branch', 'issues', 'by', 'added', 'started', 'finished', 'rc', 'unmeasured')
MOST = 2000  # lines of failures, and of the rest, from one file

ANSI = re.compile(r'\x1b\[[0-9;]*[A-Za-z]')
COUNT = re.compile(r'^\s*(?:Tests|Test Files)\s+(?:.*\d+ (?:passed|failed|skipped)|no tests)|^[#\u2139] fail \d')
DECIDES = re.compile(r'^\s*Errors\s+\d+ error|WANT_FAIL|\b(?:tsc|typecheck)(?:[ _]?(?:exit|rc|code|status)|\s*=)', re.I)
FAILS = re.compile(r'\bFAIL(?:ED)?\b|^test at \S+\.test\.|\berror TS\d+:|^=+ .*\d+ failed')
REST = re.compile(r'\u2713\s+tests/|should fail|must not be 0|failure is what|without the|unfixed|red ?proof|old (?:game )?code', re.I)


def told(text):
    """The lines about tests, in order. A count carries the time its run printed below it, which tells one run from another."""
    lines, kept, seen, room = ANSI.sub('', text).splitlines(), [], set(), {'fails': MOST, 'rest': MOST}
    for i, line in enumerate(lines):
        line = line.rstrip()[:240]
        if COUNT.search(line):
            when = re.match(r'(?:(?!\s*Test Files).*\n){0,4}?\s*Start at +(\S+)\n\s*Duration +(.*)|(?:.*\n){0,4}?[#\u2139] duration_ms (.*)', '\n'.join(lines[i + 1:i + 7]))
            kept.append(line + (' @ ' + ' '.join(filter(None, when.groups())) if when else ''))
        elif DECIDES.search(line):
            kept.append(line)
        else:
            kind = 'fails' if FAILS.search(line) else 'rest' if REST.search(line) else None
            if kind and room[kind] and not (kind == 'rest' and line in seen):
                room[kind] -= 1
                seen.add(line)
                kept.append(line)
    return kept


def evidence(job):
    found = []
    for end in ('.log', '.txt'):  # the second is the end of the first
        path = ROOT / 'results' / (job['id'] + end)
        if path.exists():
            found.append(told(path.read_text(errors='replace')))
            break
    kept = ROOT / 'results' / (job['id'] + '.tgz')
    if (job.get('type') or job.get('kind')) == 'run' and kept.exists() and kept.stat().st_size < 8_000_000:  # a capture's is pictures
        try:
            with tarfile.open(kept) as tar:
                for m in tar:
                    if m.isfile() and re.match(r'out/(?!capture\.log$).*\.(?:log|txt)$', m.name) and m.size < 3_000_000 and m.mtime >= job.get('started', 0) - 1:
                        found.append(told(tar.extractfile(m).read().decode(errors='replace')))
        except (tarfile.TarError, OSError, EOFError):
            pass
    return [lines for lines in found if lines]


def written(folder):
    """The job records of a folder with the time each was written, oldest first."""
    found = []
    for entry in os.scandir(ROOT / folder):
        if not entry.name.startswith('.') and entry.name.endswith('.json'):
            try:
                found.append((entry.stat().st_mtime, entry.path))
            except FileNotFoundError:
                pass  # it moved on
    return sorted(found)


def read(folder, path):
    try:
        job = json.loads(Path(path).read_text())
    except (FileNotFoundError, ValueError):
        return []  # it moved on, or is being written: the next read has it
    row = {k: job[k] for k in KEEP if k in job}
    row.update(folder=folder, commit=(job.get('args') or [None])[0], type=job.get('type') or job.get('kind'))
    if folder == 'done':
        result = ROOT / 'results' / (job['id'] + '.txt')
        row['resultFile'] = str(result)
        row['lines'] = [l[:400] for l in result.read_text(errors='replace').splitlines()[-41:]] if result.exists() else []
        row.update(evidence=evidence(job), args=[str(a)[:6000] for a in job.get('args', [])[1:]])
    return [row]


if not (ROOT / 'done').is_dir():
    sys.exit(f'there is no queue at {ROOT}')
now, since, seconds = time.time(), float(sys.argv[1]), float(sys.argv[2]) if len(sys.argv) > 2 else 20
jobs = {row['id']: row for folder in ('waiting', 'running') for _, path in written(folder) for row in read(folder, path)}
due = [(at, path) for at, path in written('done') if at > since]
for n, (at, path) in enumerate(due, 1):
    jobs.update((row['id'], row) for row in read('done', path))  # it may have ended since it was read as running
    if n < len(due) and time.time() - now > seconds:
        now, due = at, None
        break
json.dump({'now': now, 'more': due is None, 'jobs': list(jobs.values())}, sys.stdout)
