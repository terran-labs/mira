"""nexus-tidy.py [--look]

A capture is kept twice: its folder ~/mira-out/<name>, and the archive ~/mira-queue/results/<id>.tgz that the queue makes of that
folder when the job ends. On 24 December 2026 the second copies were 17 of the 218 GiB in use, and the disk had hours left (#1066).
This removes a folder once it is six hours old and its archive holds all of it. The worker starts it every half hour. An archive is
never removed. A folder stays when any of these holds:

  - something in it, or the folder itself, is younger than six hours,
  - a waiting or running job names it, or a file in our home folder that such a job names does,
  - a program of ours has something in it open,
  - no job that wrote it left an archive, or one file, link or byte of it is not in the archive.

The archive is read to its end first: one that is cut off or damaged fails its own checksum, and then the folder stays. Which archive
has a removed folder is written in ~/mira-queue/tidied.tsv. To get one back:

    grep '<name>' ~/mira-queue/tidied.tsv      # when, name, files, bytes, archive
    mkdir -p ~/mira-out/<name> && tar -xzf ~/mira-queue/results/<id>.tgz -C ~/mira-out/<name> --strip-components 1 out

--look says what would go and removes nothing."""
import fcntl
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
SAID = re.compile(r'(?:~|\$HOME|\$\{HOME\}|' + re.escape(str(HOME)) + r')/([\w./~-]+\.(?:sh|mjs|cjs|js|ts|py|txt|json))')


def named():
    """What the waiting and running jobs say, and what the files in our home folder say that they name."""
    said = []
    for folder in ('waiting', 'running'):
        for f in (ROOT / folder).glob('*.json'):
            try:
                text = f.read_text(errors='replace')
            except FileNotFoundError:
                continue  # it went on to the next folder: a job that has just started is read there, one that ended has no more to say
            said.append(text)
            for name in set(SAID.findall(text)):
                try:
                    if (HOME / name).stat().st_size < 1 << 20:
                        said.append((HOME / name).read_text(errors='replace'))
                except OSError:
                    pass
    return '\n'.join(said)


def is_named(name, said):
    """The name itself, anywhere, or a pattern that covers it: `mira-out/1003-*` or `mira-out/$n-after`."""
    return name in said or any(name.startswith(p) for p in re.findall(r'mira-out/([\w.~-]*)[*?\[{$]', said))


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
    for d, folders, files in os.walk(folder):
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
            why, (last, held) = '', newest(p)
        except FileNotFoundError:  # somebody is at work in it
            kept['changed meanwhile'] = kept.get('changed meanwhile', 0) + 1
            continue
        archive = packed.get(p.name)
        if time.time() - last < OLD_S:
            why = 'young'
        elif not archive or not archive.is_file():
            why = 'no archive'
        elif stays.get(p.name) == [last, len(held), archive.name]:
            why, now[p.name] = 'not all in the archive', stays[p.name]
        else:
            lack = missing(held, archive)
            if lack:
                why, now[p.name] = 'not all in the archive', [last, len(held), archive.name]
                print(f'{p.name} stays: {lack}')
        if not why:  # last, because it can change while an archive is read
            busy = in_use()
            why = 'lsof did not answer' if busy is None else 'in use' if p.name in busy else 'named by a job' if is_named(p.name, named()) else ''
        if why:
            kept[why] = kept.get(why, 0) + 1
            continue
        size = sum(os.lstat(f).st_size for f in held.values())
        if newest(p) != (last, held):
            kept['changed meanwhile'] = kept.get('changed meanwhile', 0) + 1
            continue
        if not look:
            with open(ROOT / 'tidied.tsv', 'a') as log:  # written first: a folder that is half gone can still be found
                log.write(f"{time.strftime('%Y-%m-%d %H:%M:%S')}\t{p.name}\t{len(held)}\t{size}\t{archive.name}\n")
            os.rename(p, going / p.name)
            shutil.rmtree(going / p.name)
        gone, freed = gone + 1, freed + size
    if not look:
        note.write_text(json.dumps(now))
    print(f"{'would remove' if look else 'removed'} {gone} folders, {freed / 2**30:.2f} GiB; {len(old)} were old enough, and stay: {kept or 'none'}")


if __name__ == '__main__':
    main()
