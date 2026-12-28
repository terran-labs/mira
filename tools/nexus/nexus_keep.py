"""nexus-queue.py keep: files that nobody removes and no cleaning touches until the thread that keeps them lets them go (#1066).

  keep                                                       what is kept, by whom, since when and why
  keep --by <thread id> <file>[=<sha256>]... -- <why>        keep these. With its sha256 a file must be exactly that one
  keep --by <thread id> --release <file>... -- <why>         this thread needs them no longer. Another thread's word stays

An archive loses its pictures and clips after 12 hours when it is over 10 MB and after 24 when it is smaller, and goes after a week. What lies in ~/bundles
or beside the builds goes 48 hours after it was last used (nexus-tidy.py, the owner, 24 and 27 December 2026). What is kept here stays, all of it, and a
result that a waiting job needs (`add --needs`) does too. One that has lost them is called `<job id>.no-pictures.tar.gz` and can no longer be kept.

A file is a result, `<job id>.tgz` or `<job id>.txt`, where a job id alone is its archive, or a file that lies right in one of FOLDERS, such as
`bundles/x-dist.tgz`. All of them are taken or none: when one is missing, is another one or is reached through a link, that is said, nothing is
written, and the command ends 1. Take ended 0 as the promise, not the text.

A kept file is locked (`chflags uchg`) until the last thread has released it, so an upload under its name, `mv` and `rm` end with "Operation not
permitted". It can be read and unpacked as before. `cp -p` takes the lock along to the copy, and `chflags nouchg <copy>` takes it off there.

~/mira-queue/keep.jsonl is only ever added to, so a new version of
the queue finds what the old one was told. nexus-tidy.py removes nothing at all while there is no such list or it is not whole."""
import fcntl
import hashlib
import json
import os
import re
import stat
import sys
import time
from contextlib import contextmanager
from pathlib import Path

import nexus_space

HOME = Path.home()
ROOT = HOME / 'mira-queue'
RESULTS, LIST, LOCK = ROOT / 'results', ROOT / 'keep.jsonl', ROOT / 'keep.lock'
THIN = '.no-pictures.tar.gz'  # what an archive without its pictures is called, so that no old command unpacks it and finds none to compare
FOLDERS = ('bundles', 'mira-builds')
RESULT = r'\d{4}-\d{6}-[a-z]+-[0-9a-z~]+'  # the id of a job, and so the name of its result
SCRIPT = r'[\w-][\w.-]*\.(?:sh|[mc]?js|m?ts|py)'  # one that a lane has put right into the queue's folder
# What a job may say of the queue's folder without a reach for old results: one of them in full, what the release tool writes there, and a script
# right in it, when somebody has read that for what it says itself.
IN_FULL = re.compile(r'mira-queue/+(?:results/+' + RESULT + r'(?![\w~*?$\[{/])|(?:(' + SCRIPT + r')|suites/+[\w-][\w.-]*)(?![\w.~*?$\[{/-]))')


@contextmanager
def locked():
    """Nothing is removed while somebody is being told that it is kept. The file says how many lines the list has."""
    with open(LOCK, 'a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        yield


def written():
    try:
        return int(LOCK.read_text() or 0)
    except FileNotFoundError:
        return 0


def kept():
    """{file: {thread: what it said}}. An error when there is no list, a line cannot be read or some are gone: whoever removes something must
    stop then."""
    held, lines = {}, LIST.read_text().splitlines()
    if len(lines) < max(written(), 1):
        raise ValueError(f'it had {written()} lines and has {len(lines)}')
    for line in lines:
        said = json.loads(line)
        if said.get('released'):
            held.get(said['file'], {}).pop(said['by'], None)
        else:
            held.setdefault(said['file'], {})[said['by']] = {k: said[k] for k in ('sha256', 'size', 'at', 'why')}
    return {f: who for f, who in held.items() if who}


def may_read_any(text, opened):
    """Whether a text may reach a result that it does not name in full: `results/$i.tgz`, `results/*`, `cd ~/mira-queue`, `nexus-queue.py ended`,
    or a script in the queue's folder that is not among those `opened`, whose text is part of this one. A test of the runner starts the one of its
    own checkout, and that is no reach."""
    return bool(re.search(r'mira-queue|(?<!tools/nexus/)nexus-(?:queue|result)\.py', IN_FULL.sub(lambda m: '' if m[1] is None or m[1] in opened else m[0], text)))


def place(name):
    """Where a kept file lies: a result in its folder, everything else by its way from our home folder."""
    return HOME / name if '/' in name else RESULTS / name


def is_locked(path):
    return bool(os.lstat(path).st_flags & stat.UF_IMMUTABLE)


def lock(path, on=True):
    flags = os.lstat(path).st_flags
    os.chflags(path, flags | stat.UF_IMMUTABLE if on else flags & ~stat.UF_IMMUTABLE)


def sha256(path):
    with open(path, 'rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest() if hasattr(hashlib, 'file_digest') else hashlib.sha256(f.read()).hexdigest()


def show(held):
    for name in sorted(held):
        for by, said in held[name].items():
            here = place(name)
            wrong = '  NOT AS IT WAS' if not here.is_file() or here.stat().st_size != said['size'] else '' if is_locked(here) else '  not locked: keep it once more'
            print(f"{name}  {said['sha256']}  {said['size']}  by {by}  {time.strftime('%Y-%m-%d %H:%M', time.localtime(said['at']))}  {said['why']}{wrong}")
    print(f"{len(held)} files are kept, {sum(max(s['size'] for s in who.values()) for who in held.values()) / 2**30:.2f} GiB")


def main(args):
    if not args:
        try:
            return show(kept() if LIST.exists() or written() else {})
        except (OSError, ValueError, KeyError) as e:
            sys.exit(f'{LIST} is gone or not whole ({e}), and nothing is removed while it is so. Tell the queue lead')
    if len(args) < 5 or args[0] != '--by' or '--' not in args[3:-1]:
        sys.exit(__doc__)
    by, cut = args[1], args.index('--', 3)
    names, why = args[2:cut], ' '.join(args[cut + 1:]).strip()
    release = names[0] == '--release'
    names = names[1:] if release else names
    if not re.fullmatch(r'[\w-]{8,}', by) or not names or not why:
        sys.exit(__doc__)
    there = {p.name: str(p) for p in nexus_space.moved()}
    homes = {there.get(f, os.path.join(os.path.realpath(HOME), f)) for f in FOLDERS} | {os.path.join(there.get(ROOT.name, os.path.join(os.path.realpath(HOME), ROOT.name)), RESULTS.name)}
    with locked():
        try:
            held, wrong, new, fresh = kept() if LIST.exists() or written() else {}, [], [], []
        except (OSError, ValueError, KeyError) as e:  # a new list would forget what others keep
            sys.exit(f'{LIST} is gone or not whole ({e}). Nothing was changed, and nothing is removed while it is so. Tell the queue lead')
        for said in names:
            m = re.fullmatch(r'(?:(' + RESULT + r')(\.tgz|\.txt)?|((?:' + '|'.join(FOLDERS) + r')/[\w][\w.~+-]*))(?:=([0-9a-f]{64}))?', said)
            if not m:
                wrong.append(f"{said!r} is neither the name of a result nor of a file right in {' or '.join(f'~/{f}' for f in FOLDERS)}")
                continue
            name, sha = m[3] or m[1] + (m[2] or '.tgz'), m[4]
            path = place(name)
            if release:
                if by not in held.get(name, {}):
                    wrong.append(f"{name} is not kept by {by}{', but by ' + ', '.join(held[name]) if name in held else ''}")
                new.append({'file': name, 'released': True, 'by': by, 'at': time.time(), 'why': why})
                continue
            if not path.is_file():
                wrong.append(f"{name} is not there{', its pictures were removed and the rest is in ' + m[1] + THIN if m[1] and (RESULTS / (m[1] + THIN)).exists() else ''}")
                continue
            folder = os.path.realpath(path.parent)  # one of ours at home, or on our own disk with a link at home
            if os.path.realpath(path) != os.path.join(folder, path.name) or folder not in homes:
                wrong.append(f'{name} is reached through a link')
                continue
            try:
                if not is_locked(path):  # before it is read, so that what is promised is what nobody can change any more
                    lock(path)
                    fresh.append(path)
            except OSError as e:
                wrong.append(f'{name} cannot be locked: {e}')
                continue
            is_now = sha256(path)
            if sha and sha != is_now:
                wrong.append(f'{name} is another file: {is_now}')
            new.append({'file': name, 'sha256': is_now, 'size': path.stat().st_size, 'by': by, 'at': time.time(), 'why': why})
        if wrong:
            for path in fresh:
                lock(path, False)
            sys.exit('\n'.join([*wrong, f'nothing was changed, for none of the {len(names)}']))
        with open(LIST, 'a') as f:
            f.write(''.join(json.dumps(n) + '\n' for n in new))
            f.flush()
            os.fsync(f.fileno())
        LOCK.write_text(str(len(LIST.read_text().splitlines())))  # after the list: a number that is too small does no harm
        held = kept()
        for path in {place(n['file']) for n in new if release and n['file'] not in held}:
            if path.is_file():
                lock(path, False)
    if release:
        print(f"{len(new)} released by {by}; still kept by others: {' '.join(n['file'] for n in new if n['file'] in held) or 'none'}")
    else:
        show({n['file']: {by: held[n['file']][by]} for n in new})
