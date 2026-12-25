"""nexus-queue.py keep: results that stay whole. An archive over 10 MB in ~/mira-queue/results loses its pictures and clips 48 hours after
its job ended (nexus-tidy.py; the owner, 24 December 2026, #1066). One that a thread keeps loses nothing until that thread lets it go.

  keep                                                       what is kept, by whom, since when and why
  keep --by <thread id> <file>[=<sha256>]... -- <why>        keep these whole. With its sha256 a file must be exactly that one
  keep --by <thread id> --release <file>... -- <why>         this thread needs them no longer. Another thread's word stays

A file is `<job id>.tgz` or `<job id>.txt`; a job id alone is its archive. All of them are taken or none: when one is missing, is another
one or has lost its pictures already, that is said, nothing is written, and the command ends 1. Take ended 0 as the promise, not the text.
~/mira-queue/keep.jsonl is only ever added to, so a new version of the queue finds what the old one was told."""
import fcntl
import hashlib
import json
import os
import re
import sys
import tarfile
import time
from contextlib import contextmanager
from pathlib import Path

ROOT = Path.home() / 'mira-queue'
RESULTS, LIST = ROOT / 'results', ROOT / 'keep.jsonl'
NOTE = 'PICTURES-REMOVED.txt'  # the first file in an archive whose pictures nexus-tidy.py took out
RESULT = r'\d{4}-\d{6}-[a-z]+-[0-9a-z~]+'  # the id of a job, and so the name of its result
BIG = int(os.environ.get('NEXUS_TIDY_BIG') or 10 << 20)


@contextmanager
def locked():
    """Nothing is kept while an archive is being replaced, and none is replaced while somebody is told that it is kept."""
    with open(ROOT / 'keep.lock', 'a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        yield


def kept():
    """{file: {thread: what it said}}. An error when there is no list or a line cannot be read: whoever removes something must stop then."""
    held, lines = {}, LIST.read_text().splitlines()
    if not lines:
        raise ValueError('it is empty, and nobody empties it: a release is a line of its own')
    for line in lines:
        said = json.loads(line)
        if said.get('released'):
            held.get(said['file'], {}).pop(said['by'], None)
        else:
            held.setdefault(said['file'], {})[said['by']] = {k: said[k] for k in ('sha256', 'size', 'at', 'why')}
    return {f: who for f, who in held.items() if who}


def sha256(path):
    with open(path, 'rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest() if hasattr(hashlib, 'file_digest') else hashlib.sha256(f.read()).hexdigest()


def is_thin(path):
    try:
        with tarfile.open(path) as tar:
            first = tar.next()
            return bool(first) and first.name == NOTE
    except (OSError, EOFError, tarfile.TarError):
        return False


def show(held):
    for name in sorted(held):
        for by, said in held[name].items():
            here = RESULTS / name
            wrong = '' if here.is_file() and here.stat().st_size == said['size'] else '  NOT AS IT WAS'
            print(f"{name}  {said['sha256']}  {said['size']}  by {by}  {time.strftime('%Y-%m-%d %H:%M', time.localtime(said['at']))}  {said['why']}{wrong}")
    print(f"{len(held)} files are kept, {sum(max(s['size'] for s in who.values()) for who in held.values()) / 2**30:.2f} GiB")


def main(args):
    if not LIST.exists() and (ROOT / 'pictures-removed.tsv').exists():
        sys.exit(f'{LIST} is gone, though archives have lost their pictures already. A new one would forget what others keep, so nothing was '
                 'changed, and no archive loses its pictures while it is so. Tell the queue lead')
    if not args:
        return show(kept() if LIST.exists() else {})
    if len(args) < 5 or args[0] != '--by' or '--' not in args[3:-1]:
        sys.exit(__doc__)
    by, cut = args[1], args.index('--', 3)
    names, why = args[2:cut], ' '.join(args[cut + 1:]).strip()
    release = names[0] == '--release'
    names = names[1:] if release else names
    if not re.fullmatch(r'[\w-]{8,}', by) or not names or not why:
        sys.exit(__doc__)
    with locked():
        try:
            held, wrong, new = kept() if LIST.exists() else {}, [], []
        except (ValueError, KeyError) as e:
            sys.exit(f'{LIST} cannot be read ({e}). Nothing was changed, and no archive loses its pictures while it is so. Tell the queue lead')
        for said in names:
            m = re.fullmatch(r'(' + RESULT + r')(\.tgz|\.txt)?(?:=([0-9a-f]{64}))?', said)
            if not m:
                wrong.append(f'{said!r} is not the name of a result')
                continue
            name, sha = m[1] + (m[2] or '.tgz'), m[3]
            path = RESULTS / name
            if release:
                if by not in held.get(name, {}):
                    wrong.append(f"{name} is not kept by {by}{', but by ' + ', '.join(held[name]) if name in held else ''}")
                new.append({'file': name, 'released': True, 'by': by, 'at': time.time(), 'why': why})
                continue
            if not path.is_file() or path.is_symlink():
                wrong.append(f'{name} is not there')
                continue
            is_now = sha256(path)
            if is_thin(path):
                wrong.append(f'{name} has lost its pictures already')
            elif sha and sha != is_now:
                wrong.append(f'{name} is another file: {is_now}')
            new.append({'file': name, 'sha256': is_now, 'size': path.stat().st_size, 'by': by, 'at': time.time(), 'why': why})
        if wrong:
            sys.exit('\n'.join([*wrong, f'nothing was changed, for none of the {len(names)}']))
        with open(LIST, 'a') as f:
            f.write(''.join(json.dumps(n) + '\n' for n in new))
            f.flush()
            os.fsync(f.fileno())
        held = kept()
    if release:
        print(f"{len(new)} released by {by}; still kept by others: {' '.join(n['file'] for n in new if n['file'] in held) or 'none'}")
    else:
        show({n['file']: {by: held[n['file']][by]} for n in new})
