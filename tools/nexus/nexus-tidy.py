"""nexus-tidy.py [--look]

A capture is kept twice: its folder ~/mira-out/<name>, and the archive ~/mira-queue/results/<id>.tgz that the queue makes of that
folder when the job ends. On 24 December 2026 the second copies were 17 of the 218 GiB in use, and the disk had hours left (#1066).
This removes a folder once it is six hours old and its archive holds all of it. The worker starts it every half hour. A folder stays when
any of these holds:

  - something in it, or the folder itself, is younger than six hours,
  - a waiting or running job may read it: its command says so, or a file of our home folder that the command names. What is not
    understood counts as a yes. `~/mira-out/$n` or `cd ~/mira-out` protects every folder, and the last line says which job that is.
    One pattern is passed over: `~/mira-builds/$1/x`, a file inside a build, which holds only what its commit holds,
  - a program of ours has something in it open,
  - no job that wrote it left an archive, or one file, link or byte of it is not in the archive.

The archive is read to its end first: one that is cut off or damaged fails its own checksum, and then the folder stays. Which archive
has a removed folder is written in ~/mira-queue/tidied.tsv. To get one back, as long as its archive has its pictures:

    grep '<name>' ~/mira-queue/tidied.tsv      # when, name, files, bytes, archive
    mkdir -p ~/mira-out/<name> && tar -xzf ~/mira-queue/results/<id>.tgz -C ~/mira-out/<name> --strip-components 1 out

A build in ~/mira-builds goes too, twelve hours old, because nexus-build.sh makes it again from its commit. It stays when its commit was
released or is on no branch here, when a file in it was put there or changed after the build was made, when a waiting or running job names
it, and when something of ours uses it or links to it. What was packed there by hand stays. A package that somebody changed in its
node_modules is not noticed, and goes with it. A job that puts the folder together from a variable, as in
`~/mira-builds/$1` or join(home, 'mira-builds', sha), keeps only the builds whose commit stands somewhere in what it says.

An archive over 10 MB loses its pictures, clips and packed builds 48 hours after its job ended (the owner, 24 December 2026). It keeps its
name and, byte for byte, what is written in it: logs, tables, .json, the first 5 MB of them. `out/PICTURES-REMOVED.txt` in it lists what went, and how the job was
asked for. ~/mira-queue/pictures-removed.tsv has a line for each. One stays whole when a thread keeps it (`nexus-queue.py keep`), when a
waiting or running job may unpack it, told as for the folders, and when it cannot be read to its end. None goes when the keep list is
missing or cannot be read.

--look says what would go and removes nothing."""
import fcntl
import glob
import io
import itertools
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

sys.path.insert(0, str(Path(__file__).resolve().parent))
import nexus_keep

HOME = Path.home()
OUT, ROOT = HOME / 'mira-out', HOME / 'mira-queue'
RESULTS = ROOT / 'results'
BUILDS = HOME / 'mira-builds'
OLD_S = float(os.environ.get('NEXUS_TIDY_S') or 6 * 3600)
BUILD_OLD_S = float(os.environ.get('NEXUS_TIDY_BUILD_S') or 12 * 3600)
THIN_S = float(os.environ.get('NEXUS_TIDY_THIN_S') or 48 * 3600)
WRITTEN = {'.csv', '.html', '.json', '.jsonl', '.log', '.md', '.tsv', '.txt'}
OWN_S = float(os.environ.get('NEXUS_TIDY_OWN_S') or 60)  # a file that came this long after build.json is not the build's
RUNNER, REPO = HOME / 'mira-runner', HOME / 'mira'  # their scripts write a job's own folder only
AT_HOME = r'(?:~|\$HOME|\$\{HOME\}|' + re.escape(str(HOME)) + ')'
ENDS = r'\.(?:sh|mjs|cjs|js|json|mts|ts|py|txt|tsv|csv|list)(?!\w)'
NAME, WIDE = r'[\w./~${}-]', r'[\w./~${}*?,\[\]-]'
# Each finds names that the others draw together. The first two begin only where a run of their letters begins: a list of numbers without
# spaces or a picture in base64 is one run, and a search from every letter of it would take hours for a file of 4 MB. The third begins at
# every path at home, and so looks 300 letters far: a list of ten thousand pictures in one line would take it twenty seconds otherwise.
FILES = [re.compile(p + ENDS) for p in (f'(?<!{NAME}){NAME}+', f'(?<!{WIDE}){WIDE}*', f'{AT_HOME}/{WIDE}{{0,300}}')]
OWN = r'(?:NEXUS_OUT|MIRA_CHECK_OUT)'  # a job's own folder, and so the way to those beside it
read = {}


def filled(text):
    """The text with every path at home put in for its variable, and `$x` for each other variable that is more than a name."""
    texts = [text]
    for _ in range(3):  # D=~/lists; E=$D/new; cat $E/pairs.json
        more = []
        for t in texts:
            known = {}
            for name, path in re.findall(r'\b(\w+)=(' + AT_HOME + r'[\w./~-]*)', t):
                known.setdefault(name, []).append(path)
            for paths in itertools.islice(itertools.product(*known.values()), 50) if known else []:
                put = dict(zip(known, paths))
                more.append(re.sub(r'\$(?:(\w+)|\{(\w+)\})', lambda m: put.get(m[1] or m[2], m[0]), t))
        if not more or more == texts:
            break
        texts = more[:50]
    done = []
    for t in texts:
        last = None
        while t != last:  # from the inside out: $(basename $(dirname $f))
            last, t = t, re.sub(r'\$\{(?!HOME\})\w+[^{}\n]*\}|\$\([^()\n]*\)', '$x', t)
        done.append(t)
    return done


def texts_of(command):
    """The command and every file of our home folder that it names, and that those name, without quotes. None in the list for one
    that cannot be read, which may say anything."""
    texts, todo, seen = [], [command], set()
    while todo:
        text = re.sub(r'\\\n|["\'`]', '', todo.pop())
        texts.append(text)
        beside = [HOME / f for f in re.findall(r'\bcd\s+' + AT_HOME + r'/([\w./-]+)', text)]
        for name in {name for t in [text, *filled(text)] for pattern in FILES for name in pattern.findall(t)}:
            # `~/lists/$n.json` and `~/lists/*.json` can be any of the files that fit, and all of those are read. Too many are a no.
            whole = re.sub('^' + AT_HOME + '/+', lambda _: f'{HOME}/', name)
            whole = re.sub(r'\$\{?\w*\}?|\{[^{}]*,[^{}]*\}|\[[^\[\]]*\]|[*?]+', '*', whole)
            whole = re.sub(r'/(?!\.\./)[^/]+/\.\.(?=/)', '', whole)  # ~/mira-builds/$1/../list.json is ~/mira-builds/list.json
            fits = [whole] if whole.startswith('/') else [f'{folder}/{whole}' for folder in beside]
            if '*' in whole:  # in mira-out the text itself says which folders, see beginnings(); and a build holds what its commit holds
                fits = [w for w in fits if w.startswith(f'{HOME}/') and not w.startswith((f'{OUT}/', f'{BUILDS}/*/', f'{RUNNER}/', f'{REPO}/'))]
                fits = list(itertools.islice((f for w in fits for f in glob.iglob(w)), 201))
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


def packed(text):
    """How the names begin of the archives that a text may unpack; '' is all of them."""
    if text is None:
        return {''}
    said = re.findall(r'mira-queue(?:/+([\w.~-]*)(?:/+([\w.~-]*))?)?', text)
    return {name.rstrip('.') if folder == 'results' else '' for folder, name in said if 'results'.startswith(folder)}


def jobs():
    """(id, its own folder, how the names begin that it may read, the same for archives, all it says, whether some of that cannot be read)
    of every waiting and running job."""
    said = []
    for folder in ('waiting', 'running'):
        for f in (ROOT / folder).glob('*.json'):
            try:
                key = f.name, f.stat().st_mtime
                if key not in read:
                    args = [str(a) for a in json.loads(f.read_text()).get('args', [])]
                    texts = texts_of('\n'.join(args))
                    read[key] = f.stem, (args + ['', ''])[1], set().union(*map(beginnings, texts)), set().union(*map(packed, texts)), '\n'.join(filter(None, texts)), None in texts
                said.append(read[key])
            except FileNotFoundError:
                continue  # it went on to the next folder: a job that has just started is read there, one that ended has no more to say
            except ValueError:
                said.append((f.stem, '', {''}, {''}, '', True))
    return said


def who_needs(name):
    """The job that may read this folder, or None. The name alone is enough: a script of the commit may put the path before it."""
    return next((jid for jid, own, begin, _, text, _ in jobs() if name == own or name in text or name.startswith(tuple(begin))), None)


asked = {}


def in_use(base=OUT):
    """Folders of `base` in which a program of ours has something open, or None when lsof did not answer. Asked again after ten seconds."""
    if time.time() - asked.get('at', 0) > 10:
        asked.update(at=time.time(), said=ask_lsof())
    said = asked['said']
    return None if said is None else set(re.findall(re.escape(os.path.realpath(base)) + r'/([^/\n]+)', said))


def ask_lsof():
    try:
        said = subprocess.run(['lsof', '-a', '-u', str(os.getuid()), '-Fn'], capture_output=True, text=True, errors='replace', timeout=60).stdout
    except subprocess.TimeoutExpired:
        return None
    return said if '\nn' in said else None  # every program has a folder open, this one too, so a list without a single name is no answer


def fail(error):  # os.walk would pass over a folder that it cannot list, and what is in it would never be looked at
    raise error


def newest(folder):
    """When anything in it last changed, and what it holds: {path inside: path}, the files and links."""
    last, held = os.lstat(folder).st_mtime, {}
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


def git(*args):
    return subprocess.run(['git', '-C', str(REPO), *args], capture_output=True, text=True, timeout=60).stdout


def released():
    """How the names begin of the commits that were released: what the ledgers of the last release branches say, and what lies directly on
    any release branch, because the ledger learns of a release only with the next one."""
    refs = [f'--glob=refs/{r}' for r in ('heads/release/*', 'remotes/*/release/*', 'tags/release-*')]
    tips = git('rev-list', '--no-walk=sorted', '--max-count=3', *refs).split()
    said = {ledger: set(re.findall(r'\b[0-9a-f]{9,40}\b', ''.join(git('show', f'{tip}:release-notes/{ledger}.tsv') for tip in tips))) for ledger in ('betas', 'history')}
    if len(said['betas']) < 20:
        return set()  # without the ledger nothing says which older ones were released
    return {c[:9] for c in said['betas'] | said['history'] | set(git('rev-list', '--first-parent', '--since=30.days', *refs).split())}


def links():
    """Builds that a link of our home folder points to: a checkout made by hand may borrow a build's packages."""
    skip = [x for p in (HOME / 'Library', OUT, BUILDS, HOME / 'mira-wt.noindex') for x in ('-path', str(p), '-o')]
    said = subprocess.run(['find', str(HOME), '-maxdepth', '4', '(', *skip[:-1], ')', '-prune', '-o', '-type', 'l', '-print'], capture_output=True, text=True, timeout=120).stdout
    return {m[1] for link in said.splitlines() if os.path.islink(link) for m in [re.search(r'mira-builds/([^/]+)', os.readlink(link))] if m}


def tidy_builds(going, look):
    old = [p for p in sorted(BUILDS.iterdir()) if re.fullmatch('[0-9a-f]{9}', p.name) and p.is_dir() and not p.is_symlink()
           and time.time() - max((f.lstat().st_mtime for f in (p, p / 'dist/build.json') if f.exists()), default=time.time()) > BUILD_OLD_S] if BUILDS.is_dir() else []
    if not old:
        return print('no build is old enough')
    gone, freed, kept, out, linked = 0, 0, {}, released(), links()
    for p in old:
        busy = in_use(BUILDS)
        # A job says the whole commit, its first nine letters or fewer, or all of the folder. An unreadable one may say any.
        named = any(unsure or p.name in text or re.search(r'mira-builds(?:/*[*;&|\s)]|/*$)', text)
                    or any(p.name.startswith(c) for c in re.findall(r'\b[0-9a-f]{7,8}\b', text)) for *_, text, unsure in jobs())
        why = ('released' if p.name in out else 'which ones were released cannot be told' if not out else 'named by a job' if named
               else 'lsof did not answer' if busy is None else 'in use' if p.name in busy or p.name in linked
               else 'its commit is on no branch here' if not git('for-each-ref', '--count=1', '--contains', p.name).strip() else '')
        if why:
            kept[why] = kept.get(why, 0) + 1
            continue
        # What nexus-build.sh put there it can put there again, and build.json was its last file. Anything later is somebody's own. By ctime,
        # which nobody can set: a file that `cp -p` or `rsync -a` puts there keeps the date of its original, and that is older than the build.
        size, files, own = 0, 0, ''
        try:
            made = os.lstat(p / 'dist/build.json').st_ctime if (p / 'dist/build.json').exists() else 0
            for d, folders, names in os.walk(p, onerror=fail):
                if d == str(p) and 'node_modules' in folders:
                    folders.remove('node_modules')  # a clone of the store: some 8,000 files, and next to no bytes of its own
                for f in [os.path.join(d, n) for n in names + [x for x in folders if os.path.islink(os.path.join(d, x))]]:
                    files, size = files + 1, size + os.lstat(f).st_size
                    own = own or (os.path.relpath(f, p) if os.lstat(f).st_ctime > made + OWN_S else '')
        except OSError as e:
            print(f'{p.name}: {e}')
            kept['an error'] = kept.get('an error', 0) + 1
            continue
        if own:
            print(f'{p.name} stays: {own} came after the build')
            kept['something of its own in it'] = kept.get('something of its own in it', 0) + 1
            continue
        if not look:
            try:
                with open(ROOT / 'tidied.tsv', 'a') as log:
                    log.write(f"{time.strftime('%Y-%m-%d %H:%M:%S')}\tmira-builds/{p.name}\t{files}\t{size}\tnexus-build.sh {p.name}\n")
                aside = going / f'{p.name}.{time.time_ns()}'
                os.rename(p, aside)
                shutil.rmtree(aside)
            except OSError as e:
                print(f'{p.name}: {e}')
                kept['an error'] = kept.get('an error', 0) + 1
                continue
            time.sleep(float(os.environ.get('NEXUS_TIDY_REST_S') or 3))  # some 8,000 files each, and macOS reports every one
        gone, freed = gone + 1, freed + size
    print(f"{'would remove' if look else 'removed'} {gone} builds, {freed / 2**30:.2f} GiB; {len(old)} were old enough, and stay: {kept or 'none'}")


def made_of(archive):
    """The folder in ~/mira-out that an archive was made of, or ''."""
    try:
        return (re.findall(r' out=\S*/mira-out/([^/\s]+)$', archive.with_suffix('.txt').read_text(errors='replace'), re.M) or [''])[-1]
    except OSError:
        return ''


def who_unpacks(archive, folder):
    """The job that may read this archive, or None: it names it, or the folder it was made of, or something that cannot be told."""
    return next((jid for jid, own, _, begin, text, unsure in jobs() if unsure or archive.stem in text or archive.name.startswith(tuple(begin))
                 or folder and (folder == own or folder in text)), None)


def thinned(archive, new):
    """Write into `new` what is written in the archive, and a list of the rest. How many files that is. What is kept is half of BIG at most, so
    the new one is never looked at again."""
    gone, size = [], 0
    try:
        asked = json.loads((ROOT / 'done' / f'{archive.stem}.json').read_text()).get('args', [])
    except (OSError, ValueError):
        asked = []
    with tarfile.open(archive) as old, tarfile.open(new, 'w:gz') as out:
        for m in old:
            if m.isfile() and os.path.splitext(m.name)[1].lower() in WRITTEN and size + m.size <= nexus_keep.BIG // 2:
                size += m.size
                out.addfile(m, old.extractfile(m))
            elif not m.isdir():
                gone.append(f'{m.size}\t{m.name}')
        while old.fileobj.read(1 << 20):  # the checksum of the whole comes last
            pass
        say = '\n'.join([f"Removed on {time.strftime('%Y-%m-%d')}, 48 hours after this job ended, to keep the disk of Nexus free (#1066): the files below. The logs and tables are still here.",
                         f'To make the rest again, add the job once more. It was asked for as: {json.dumps(asked)}', '', 'bytes\tfile', *gone, '']).encode()
        note = tarfile.TarInfo(nexus_keep.NOTE)
        note.size, note.mtime = len(say), int(time.time())
        out.addfile(note, io.BytesIO(say))
    return len(gone)


def tidy_archives(look):
    def is_old(f):
        s = os.lstat(f)
        return not f.is_symlink() and s.st_size > nexus_keep.BIG and time.time() - max(s.st_mtime, s.st_ctime) > THIN_S
    old = [f for f in sorted(RESULTS.glob('*.tgz')) if is_old(f)]
    if not old:
        return print('no large archive is old enough')
    try:
        nexus_keep.kept()
    except (OSError, ValueError, KeyError) as e:
        return print(f'the keep list cannot be read, so all {len(old)} old large archives stay whole: {type(e).__name__} {e}')
    def as_it_is(f):  # not the whole of lstat: that has the time of the last reading in it
        s = os.lstat(f)
        return s.st_ino, s.st_size, s.st_mtime_ns, s.st_ctime_ns
    gone, freed, stay = 0, 0, {}
    for f in old:
        new, folder = RESULTS / f'.{f.name}.thin', made_of(f)  # a dot first: no `*.tgz` finds it
        def stays():
            return 'kept by a thread' if f.name in nexus_keep.kept() else 'named by a job' if who_unpacks(f, folder) else ''
        try:
            was, why = as_it_is(f), stays()
            after = 0
            if not why and not look:
                left_out, sha = thinned(f, new), nexus_keep.sha256(f)
                with nexus_keep.locked():  # asked again, and last: all that is left is to put the new one in its place
                    why = stays() or ('changed meanwhile' if as_it_is(f) != was else '')
                    if not why:
                        after = os.lstat(new).st_size
                        os.replace(new, f)
                        with open(ROOT / 'pictures-removed.tsv', 'a') as log:
                            log.write(f"{time.strftime('%Y-%m-%d %H:%M:%S')}\t{f.name}\t{was[1]}\t{after}\t{left_out}\t{sha}\n")
            if not why:
                gone, freed = gone + 1, freed + was[1] - after
        except (OSError, EOFError, zlib.error, tarfile.TarError, ValueError, KeyError) as e:
            print(f'{f.name} stays whole: {type(e).__name__} {e}')
            why = 'an error'
        if why:
            stay[why] = stay.get(why, 0) + 1
        new.unlink(missing_ok=True)
    for jid in [j for j, _, _, begin, _, unsure in jobs() if unsure or '' in begin][:3]:
        print(f'{jid} may unpack any archive, so none loses its pictures before it has ended')
    print(f"{'would thin' if look else 'thinned'} {gone} archives, {freed / 2**30:.2f} GiB; {len(old)} were old enough, and stay whole: {stay or 'none'}")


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
    for jid in [j for j, _, begin, *_ in jobs() if '' in begin][:3] if old else []:
        print(f'{jid} may read any folder, so none goes before it has ended')
    if not look:
        note.write_text(json.dumps(now))
    try:
        tidy_builds(going, look)
    except (OSError, subprocess.SubprocessError) as e:
        print(f'builds: {e}')
    try:
        tidy_archives(look)
    except OSError as e:
        print(f'archives: {e}')
    print(f"{'would remove' if look else 'removed'} {gone} folders, {freed / 2**30:.2f} GiB; {len(old)} were old enough, and stay: {kept or 'none'}")


if __name__ == '__main__':
    main()
