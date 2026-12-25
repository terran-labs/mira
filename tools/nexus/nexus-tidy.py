"""nexus-tidy.py [--look]

A capture is kept twice: its folder ~/mira-out/<name>, and the archive ~/mira-queue/results/<id>.tgz that the queue makes of that
folder when the job ends. On 24 December 2026 the second copies were 17 of the 218 GiB in use, and the disk had hours left (#1066).
This removes a folder once it is six hours old and its archive holds all of it. The worker starts it every half hour. An archive is
never removed. A folder stays when any of these holds:

  - something in it, or the folder itself, is younger than six hours,
  - a waiting or running job may read it: its command says so, or a file of our home folder that the command names. What is not
    understood counts as a yes. `~/mira-out/$n` or `cd ~/mira-out` protects every folder, and the last line says which job that is,
  - a program of ours has something in it open,
  - no job that wrote it left an archive, or one file, link or byte of it is not in the archive.

The archive is read to its end first: one that is cut off or damaged fails its own checksum, and then the folder stays. Which archive
has a removed folder is written in ~/mira-queue/tidied.tsv. To get one back:

    grep '<name>' ~/mira-queue/tidied.tsv      # when, name, files, bytes, archive
    mkdir -p ~/mira-out/<name> && tar -xzf ~/mira-queue/results/<id>.tgz -C ~/mira-out/<name> --strip-components 1 out

--look says what would go and removes nothing."""
import fcntl
import glob
import json
import os
import re
import shutil
import subprocess
import sys
import tarfile
import time
import zlib
from pathlib import Path

HOME = Path.home()
OUT, ROOT = HOME / 'mira-out', HOME / 'mira-queue'
RESULTS = ROOT / 'results'
OLD_S = float(os.environ.get('NEXUS_TIDY_S') or 6 * 3600)
RUNNER, REPO = HOME / 'mira-runner', HOME / 'mira'  # their scripts write a job's own folder only
FILE = re.compile(r'[\w./~${}*?-]+\.(?:sh|mjs|cjs|js|json|mts|ts|py|txt|tsv|csv|list)(?!\w)')
AT_HOME = r'(?:~|\$HOME|\$\{HOME\}|' + re.escape(str(HOME)) + ')'
OWN = r'(?:NEXUS_OUT|MIRA_CHECK_OUT)'  # a job's own folder, and so the way to those beside it
read = {}


def texts_of(command):
    """The command and every file of our home folder that it names, and that those name, without quotes. None in the list for one
    that cannot be read, which may say anything."""
    texts, todo, seen = [], [command], set()
    while todo:
        text = re.sub(r'\\\n|["\'`]', '', todo.pop())
        texts.append(text)
        beside = [HOME / f for f in re.findall(r'\bcd\s+' + AT_HOME + r'/([\w./-]+)', text)]
        # `~/lists/$n.json` and `~/lists/*.json` can be any of the files that fit, and all of those are read. Too many are a no.
        plain = re.sub(r'\$\{(?!HOME\})\w+[^}\n]*\}|\$\([^()\n]*\)', '$x', text)
        for name in set(FILE.findall(text) + FILE.findall(plain)):
            whole = re.sub('^' + AT_HOME + '/+', lambda _: f'{HOME}/', name)
            whole = re.sub(r'\$\{?\w*\}?|[*?]+', '*', whole)
            fits = [whole] if whole.startswith('/') else [f'{folder}/{whole}' for folder in beside]
            if '*' in whole:  # in mira-out the text itself says which folders, see beginnings()
                fits = [f for w in fits if w.startswith(f'{HOME}/') and not w.startswith((f'{OUT}/', f'{RUNNER}/', f'{REPO}/')) for f in glob.glob(w)]
                if len(fits) > 200:
                    texts.append(None)
                    continue
            for f in fits:
                f = Path(os.path.realpath(f))
                if f in seen or HOME not in f.parents or RUNNER in f.parents or REPO in f.parents or not os.path.isfile(f):
                    continue
                seen.add(f)
                try:
                    if f.stat().st_size > 1 << 22 or len(seen) > 500:
                        raise OSError
                    todo.append(f.read_text(errors='replace'))
                except OSError:
                    texts.append(None)
    return texts


def beginnings(text):
    """How the names begin of the folders that a text may read; '' is all of them."""
    if text is None:
        return {''}
    found = re.findall(r'mira-out(?:/+([\w.~-]*))?', text) + re.findall(OWN + r'\}?[\s,/]+\.\.(?:[\s,/]+([\w.~-]*))?', text)
    if re.search(r'\b(?:cd|pushd)\s+\$\{?' + OWN, text):
        found += re.findall(r'\.\./+([\w.~-]*)', text)
    if re.search(r'dirname[^\n;|&]*' + OWN + '|' + OWN + '%', text):  # `${NEXUS_OUT%/*}` is dirname too
        found.append('')
    return {name.rstrip('.') for name in found}


def jobs():
    """(id, its own folder, how the names begin that it may read, all it says) of every waiting and running job."""
    said = []
    for folder in ('waiting', 'running'):
        for f in (ROOT / folder).glob('*.json'):
            try:
                key = f.name, f.stat().st_mtime
                if key not in read:
                    args = [str(a) for a in json.loads(f.read_text()).get('args', [])]
                    texts = texts_of('\n'.join(args))
                    read[key] = f.stem, (args + ['', ''])[1], set().union(*map(beginnings, texts)), '\n'.join(filter(None, texts))
                said.append(read[key])
            except FileNotFoundError:
                continue  # it went on to the next folder: a job that has just started is read there, one that ended has no more to say
            except ValueError:
                said.append((f.stem, '', {''}, ''))
    return said


def who_needs(name):
    """The job that may read this folder, or None. The name alone is enough: a script of the commit may put the path before it."""
    return next((jid for jid, own, begin, text in jobs() if name == own or name in text or name.startswith(tuple(begin))), None)


asked = [0, None]


def in_use():
    """Folders in which a program of ours has something open, or None when lsof did not answer. Asked again after ten seconds."""
    if time.time() - asked[0] > 10:
        asked[:] = time.time(), ask_lsof()
    return asked[1]


def ask_lsof():
    try:
        said = subprocess.run(['lsof', '-a', '-u', str(os.getuid()), '-Fn'], capture_output=True, text=True, errors='replace', timeout=60).stdout
    except subprocess.TimeoutExpired:
        return None
    # Every program has a folder open, this one too, so a list without a single name is no answer.
    return set(re.findall(re.escape(os.path.realpath(OUT)) + r'/([^/\n]+)', said)) if '\nn' in said else None


def newest(folder):
    """When anything in it last changed, and what it holds: {path inside: path}, the files and links."""
    last, held = os.lstat(folder).st_mtime, {}
    def fail(error):  # os.walk would pass over a folder that it cannot list, and what is in it would never be compared
        raise error
    for d, folders, files in os.walk(folder, onerror=fail):
        for n in folders + files:
            p = os.path.join(d, n)
            last = max(last, os.lstat(p).st_mtime)
            if n in files or os.path.islink(p):
                held[os.path.relpath(p, folder)] = p
    return last, held


def missing(held, archive):
    """What of the folder the archive does not hold with the same bytes, or why the archive says nothing."""
    left = dict(held)
    try:
        with tarfile.open(archive) as tar:
            for m in tar:  # to the end, whatever is found: the checksum of the whole comes last
                p = left.get(m.name[4:]) if m.name.startswith('out/') else None
                if p is None:
                    continue
                if m.issym():
                    same = os.path.islink(p) and os.readlink(p) == m.linkname
                elif m.isfile() and not os.path.islink(p) and os.lstat(p).st_size == m.size:
                    with open(p, 'rb') as a:
                        b, same = tar.extractfile(m), True
                        while same:
                            x = b.read(1 << 20)
                            same = x == a.read(1 << 20)
                            if not x:
                                break
                else:
                    same = False  # a hard link inside the archive too: rare, and then the folder stays
                if same:
                    del left[m.name[4:]]
            while tar.fileobj.read(1 << 20):
                pass
    except (OSError, EOFError, zlib.error, tarfile.TarError, ValueError) as e:
        return f'its archive cannot be read ({type(e).__name__})'
    return f"{len(left)} of {len(held)} not in its archive, such as {sorted(left)[0]}" if left else ''


def archives():
    """The archive of the last job that wrote each folder."""
    last = {}
    for f in RESULTS.glob('*.txt'):
        out = re.findall(r'^NEXUS (?:CAPTURE|COST) .*out=\S*/mira-out/([^/\s]+)$', f.read_text(errors='replace'), re.M)
        if out:
            last[out[-1]] = max(last.get(out[-1], (0, '')), (f.stat().st_mtime, f'{f.stem}.tgz'))
    return {name: RESULTS / tgz for name, (_, tgz) in last.items()}


def tidy(p, archive, going, stays, now, look):
    """Remove one folder, or say why it stays: (why, bytes)."""
    if who_needs(p.name):
        return 'named by a job', 0
    last, held = newest(p)
    if time.time() - last < OLD_S:
        return 'young', 0
    if not archive or not archive.is_file():
        return 'no archive', 0
    known = [last, len(held), archive.name]
    lack = '' if stays.get(p.name) == known else missing(held, archive)
    if lack or stays.get(p.name) == known:
        now[p.name] = known
        if lack:
            print(f'{p.name} stays: {lack}')
        return 'not all in the archive', 0
    # Again, and last, because it can change while an archive is read.
    busy = in_use()
    if busy is None or p.name in busy:
        return 'lsof did not answer' if busy is None else 'in use', 0
    if who_needs(p.name):
        return 'named by a job', 0
    size = sum(os.lstat(f).st_size for f in held.values())
    if newest(p) != (last, held):
        return 'changed meanwhile', 0
    if not look:
        with open(ROOT / 'tidied.tsv', 'a') as log:  # written first: a folder that is half gone can still be found
            log.write(f"{time.strftime('%Y-%m-%d %H:%M:%S')}\t{p.name}\t{len(held)}\t{size}\t{archive.name}\n")
        aside = going / f'{p.name}.{time.time_ns()}'
        os.rename(p, aside)
        shutil.rmtree(aside)
    return '', size


def main():
    look = '--look' in sys.argv[1:]
    if OUT.is_symlink() or not OUT.is_dir():
        sys.exit(f'{OUT} is not a folder of its own')
    lock = open(ROOT / 'tidy.lock', 'a')  # held until this ends: two workers overlap for a while when one takes over
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        return print('another one is at work')
    # Folders whose archive did not hold all of it, as they were then: not read again until something about them is different.
    note = ROOT / 'tidy.json'
    try:
        stays = json.loads(note.read_text())
    except (OSError, ValueError):
        stays = {}
    # A folder is moved here before it is deleted, in one step: a job that begins to write one of the same name at that moment
    # makes a new folder, and this never touches it. What a run that was cut off left here goes now.
    going = OUT / '.tidied'
    if not look:
        shutil.rmtree(going, ignore_errors=True)
        going.mkdir(exist_ok=True)
    old = [p for p in sorted(OUT.iterdir()) if not p.name.startswith('.') and p.is_dir() and not p.is_symlink() and time.time() - p.lstat().st_mtime > OLD_S]
    kept, gone, freed, now = {}, 0, 0, {}
    packed = archives() if old else {}
    for p in old:
        try:
            why, size = tidy(p, packed.get(p.name), going, stays, now, look)
        except OSError as e:  # a file that went away meanwhile, a delete that is refused: this one, and not the others after it
            print(f'{p.name}: {e}')
            why = 'an error'
        if why:
            kept[why] = kept.get(why, 0) + 1
        else:
            gone, freed = gone + 1, freed + size
    for jid in [j for j, _, begin, _ in jobs() if '' in begin][:3] if old else []:
        print(f'{jid} may read any folder, so none goes before it has ended')
    if not look:
        note.write_text(json.dumps(now))
    print(f"{'would remove' if look else 'removed'} {gone} folders, {freed / 2**30:.2f} GiB; {len(old)} were old enough, and stay: {kept or 'none'}")


if __name__ == '__main__':
    main()
