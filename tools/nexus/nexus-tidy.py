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

An archive over 10 MB loses its pictures and clips 48 hours after its job ended (the owner, 24 December 2026), and nothing else: PICTURES
below are the endings that go. `PICTURES-REMOVED.txt`, the first file in it from then on, lists them and says how the job was asked for, and
~/mira-queue/pictures-removed.tsv has a line with the old sha256. One stays whole when a thread keeps it (`nexus-queue.py keep`), when a waiting
or running job may unpack it, when it is no result of the queue's, and when it cannot be read to its end. None goes while the keep list is
missing, empty or cannot be read. Jobs are read more strictly here than for a folder, which can be had back: a script or list that is not
found, or lies outside our home folder, counts as a yes for every archive. What a script inside the commit says is not read, here as there.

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
THIN_MOST = int(os.environ.get('NEXUS_TIDY_THIN_MOST') or 50)  # in one run: until the old ones are replaced both lie on the disk
PICTURES = {'.avi', '.avif', '.bmp', '.gif', '.heic', '.jpeg', '.jpg', '.m4v', '.mkv', '.mov', '.mp4', '.png', '.tif', '.tiff', '.webm', '.webp'}
REGISTERS = {'ended.jsonl', 'keep.jsonl', 'pictures-removed.tsv', 'tidied.tsv'}  # the queue's own lists of nearly everything
OWN_S = float(os.environ.get('NEXUS_TIDY_OWN_S') or 60)  # a file that came this long after build.json is not the build's
RUNNER, REPO = HOME / 'mira-runner', HOME / 'mira'  # their scripts write a job's own folder only
AT_HOME = r'(?:~|\$HOME|\$\{HOME\}|' + re.escape(str(HOME)) + ')'
ENDS = r'\.(?:sh|mjs|cjs|js|json|jsonl|mts|ts|py|txt|tsv|csv|list)(?!\w)'
NAME, WIDE = r'[\w./~${}-]', r'[\w./~${}*?,\[\]-]'
# Each finds names that the others draw together. The first two begin only where a run of their letters begins: a list of numbers without
# spaces or a picture in base64 is one run, and a search from every letter of it would take hours for a file of 4 MB. The third begins at
# every path at home, and so looks 300 letters far: a list of ten thousand pictures in one line would take it twenty seconds otherwise.
FILES = [re.compile(p + ENDS) for p in (f'(?<!{NAME}){NAME}+', f'(?<!{WIDE}){WIDE}*', f'{AT_HOME}/{WIDE}{{0,300}}')]
# What a text starts, whatever its name ends in, but not the code after `bash -c` or `node -e`; `./step` and `../step`; and every path at home
# that is written out.
STARTS = re.compile(r'(?:(?:^|[\s;&|(/])(?:bash|sh|zsh|source|node|perl|python3?|tsx)|(?:^|[;&|(\n])[ \t]*\.)[ \t]+(?:-(?!\w*c\b|e\b|p\b|m\b|-eval\b)[\w=.,/-]+[ \t]+)*(?!-)([^\s;|&<>()]{1,300})', re.M)
BESIDE = re.compile(r'(?<![^\s;&|(=])(\.\.?/[^\s;|&<>()]{1,300})')
AT = re.compile(AT_HOME + r'/[\w./~${}*?-]{1,300}')
GOES = re.compile(r'\b(?:cd|pushd)(?:[ \t]+(?!-)([^\s;|&<>()]+)|(?=\s*(?:$|[;&|)\n])))')
SYSTEM = ('/bin/', '/dev/', '/opt/', '/usr/', '/System/', '/Library/')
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


def folders_in(text):
    """The folders at home that a text goes to, one after the other: `cd ~/lists && cd new`. A variable in one is a `*`."""
    found = []
    for to in GOES.findall(text):
        to = re.sub('^' + AT_HOME + '(?=/|$)', lambda _: str(HOME), re.sub(r'\$\{?(?!HOME\b)\w+\}?', '*', to)) or str(HOME)
        found += [to] if to.startswith('/') else [f'{folder}/{to}' for folder in found]
    return {folder for folder in found if f'{folder}/'.startswith(f'{HOME}/')}


def texts_of(command):
    """(The command and every file of our home folder that it names, and that those name, without quotes; whether it may start or read
    something that could not be told.) None stands among the texts for a script or a list that cannot be read and may say anything."""
    texts, todo, seen, beside, untold = [], [(command, set())], set(), set(), False

    def lost(name):
        nonlocal untold
        untold = True
        if re.search(ENDS + '$', name) and not name.endswith('.jsonl'):
            texts.append(None)
    while todo:
        text, own = todo.pop()  # and the folder it lies in: `import ./steps.mjs`
        text = re.sub(r'\\\n|["\'`]', '', text)
        texts.append(text)
        full = filled(text)
        said = [text, *full]
        beside |= {folder for t in said for folder in folders_in(t)}  # a script starts in the folder that its caller went to
        started = {name for t in full for name in STARTS.findall(t)}
        near = {name for t in full for name in BESIDE.findall(t)}
        for name in {name for t in said for pattern in (*FILES, AT) for name in pattern.findall(t)} | started | near:
            # `~/lists/$n.json` and `~/lists/*.json` can be any of the files that fit, and all of those are read. Too many are a no.
            whole = re.sub('^' + AT_HOME + '/+', lambda _: f'{HOME}/', name)
            whole = re.sub(r'\$\{?\w*\}?|\{[^{}]*,[^{}]*\}|\[[^\[\]]*\]|[*?]+', '*', whole)
            fits, found = [], False
            for w in [whole] if whole.startswith('/') else [f'{folder}/{whole}' for folder in beside | own]:
                last = None
                while w != last:  # ~/mira-builds/$1/../list.json is ~/mira-builds/list.json
                    last, w = w, re.sub(r'/\.(?=/)|/(?!\.\./)[^/]+/\.\.(?=/)', '', w)
                if '*' not in w:
                    fits.append(w)
                # In mira-out the text itself says which folders, see beginnings(), and so it does for results. A build holds what its commit holds.
                elif w.startswith(f'{HOME}/') and w != f'{BUILDS}/*' and not w.startswith((f'{OUT}/', f'{RESULTS}/', f'{BUILDS}/*/', f'{RUNNER}/', f'{REPO}/')):
                    some = list(itertools.islice(glob.iglob(w), 201))
                    if len(some) > 200:
                        lost(w)
                        found = True
                    else:
                        fits += some
                else:
                    found = True
            for f in fits:
                f = Path(os.path.realpath(f))
                is_file = os.path.isfile(f)
                found = found or os.path.exists(f)
                if HOME not in f.parents:  # nobody of ours should have a script there, and what it says is not looked at
                    untold = untold or not str(f).startswith(SYSTEM) and (name in started or is_file)
                    continue
                if f in seen or RUNNER in f.parents or REPO in f.parents or not is_file or f.parent == ROOT and f.name in REGISTERS:
                    continue
                seen.add(f)
                try:
                    if not re.search(ENDS + '$', f.name):
                        with open(f, 'rb') as head:
                            if b'\0' in head.read(4096):
                                continue  # a program, a picture, an archive
                    if f.stat().st_size > 1 << 22 or len(texts) + len(todo) > 500:
                        raise OSError
                    todo.append((f.read_text(errors='replace'), {str(f.parent)}))
                except OSError:
                    lost(f.name)
            # `bash go` after a cd, or `bash $S`: when it is not found it may be any file of ours, unless the text never leaves its commit.
            if not found and not whole.startswith('/') and (beside and name in started | near or '*' in whole and name in started and re.search(AT_HOME, text)):
                untold = True
    return texts, untold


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
    if text is None or re.search(r'nexus-(?:queue|result|tidy)\b|nexus_keep', text):  # these say where the results are
        return {''}
    names = set()
    for rest in re.findall(r'mira-queue((?:/+[\w.~-]*)*)', text):
        folder, *more = [part for part in rest.split('/') if part] or ['']
        if folder == 'results':
            names.add(more[0].rstrip('.') if more else '')
        elif folder != 'suites' and (more or folder in REGISTERS or not re.search(ENDS + '$', folder)):  # else a script or a list that somebody put there, and that is read
            names.add('')
    return names


def jobs():
    """(id, its own folder, how the names begin of the folders it may read, the same for archives, all it says, whether some of that cannot
    be read) of every waiting and running job. What `texts_of` could not tell counts for the archives alone: a folder comes back out of
    its archive and a build is made again, but a picture is gone."""
    said = []
    for folder in ('waiting', 'running'):
        for f in (ROOT / folder).glob('*.json'):
            try:
                key = f.name, f.stat().st_mtime
                if key not in read:
                    args = [str(a) for a in json.loads(f.read_text()).get('args', [])]
                    texts, untold = texts_of('\n'.join(args))
                    read[key] = f.stem, (args + ['', ''])[1], set().union(*map(beginnings, texts)), {''} if untold else set().union(*map(packed, texts)), '\n'.join(filter(None, texts)), None in texts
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


def pictures_in(archive):
    """[(bytes, name)] of its pictures and clips. It is read to its end, because the checksum of the whole comes last."""
    with tarfile.open(archive) as tar:
        found = []
        for m in tar:
            if m.islnk():  # it may point to a picture that goes
                raise ValueError(f'{m.name} is a hard link')
            if m.isfile() and os.path.splitext(m.name)[1].lower() in PICTURES:
                found.append((m.size, m.name))
        while tar.fileobj.read(1 << 20):
            pass
    return found


def thinned(archive, new, gone):
    """Write the archive without what is gone into `new`, and a list of that as its first file. It is on the disk when this returns."""
    try:
        asked = json.loads((ROOT / 'done' / f'{archive.stem}.json').read_text()).get('args', [])
    except (OSError, ValueError):
        asked = []
    say = '\n'.join([f"The pictures and clips of this archive were removed on {time.strftime('%Y-%m-%d')}, 48 hours after its job had ended, to keep the disk of Nexus free (#1066).",
                     f'Everything else is as it was. To make them again, add the job once more. It was asked for as: {json.dumps(asked)}', '', 'bytes\tfile',
                     *(f'{size}\t{name}' for size, name in gone), '']).encode()
    names, left = {name for _, name in gone}, []
    with open(new, 'wb') as raw:
        with tarfile.open(archive) as old, tarfile.open(fileobj=raw, mode='w:gz', compresslevel=6) as out:
            note = tarfile.TarInfo(nexus_keep.NOTE)
            note.size, note.mtime = len(say), int(time.time())
            out.addfile(note, io.BytesIO(say))
            for m in old:
                if m.name not in names:
                    left.append((m.name, m.size, m.type))
                    out.addfile(m, old.extractfile(m) if m.isfile() else None)
        raw.flush()
        os.fsync(raw.fileno())
    with tarfile.open(new) as tar:  # read once more: the old one is gone after this
        if [(m.name, m.size, m.type) for m in tar][1:] != left:
            raise ValueError('the new one does not hold what it should')
        while tar.fileobj.read(1 << 20):  # its checksum
            pass
    shutil.copystat(archive, new)


def tidy_archives(look, stays, now):
    """Take the pictures out of the large old archives. `stays` and `now` are what the last run and this one know of those with nothing to go."""
    for f in RESULTS.glob('.*.thin'):  # of a run that was cut off
        f.unlink()

    def as_it_is(f):  # not the whole of lstat: that has the time of the last reading in it
        s = os.lstat(f)
        return [s.st_ino, s.st_size, s.st_mtime_ns, s.st_ctime_ns]

    def is_old(f):
        s = os.lstat(f)
        return (s.st_size > nexus_keep.BIG and time.time() - max(s.st_mtime, s.st_ctime) > THIN_S and not f.is_symlink()
                and re.fullmatch(nexus_keep.RESULT, f.stem) and (ROOT / 'done' / f'{f.stem}.json').is_file())
    old = [f for f in sorted(RESULTS.glob('*.tgz')) if is_old(f)]
    if not old:
        return print('no large archive is old enough')
    try:
        held = nexus_keep.kept()
    except (OSError, ValueError, KeyError) as e:
        return print(f'the keep list cannot be read, so all {len(old)} old large archives stay whole: {type(e).__name__} {e}')
    count, freed, stay, ready = 0, 0, {}, []

    def stays_whole(f, why):
        stay[why] = stay.get(why, 0) + 1

    def in_need(f, held):
        return 'kept by a thread' if f.name in held else 'named by a job' if who_unpacks(f, made_of(f)) else ''
    for n, f in enumerate(old):
        if len(ready) == THIN_MOST:
            stay['their turn comes with the next run'] = len(old) - n
            break
        new = RESULTS / f'.{f.name}.thin'  # a dot first: no `*.tgz` finds it
        try:
            was, why = as_it_is(f), in_need(f, held)
            if not why and stays.get(f.name) != was:
                gone = [] if nexus_keep.is_thin(f) else pictures_in(f)
                if gone and look:
                    count, freed = count + 1, freed + sum(size for size, _ in gone)
                elif gone:
                    thinned(f, new, gone)
                    ready.append((f, new, was, len(gone), nexus_keep.sha256(f)))
                if gone:
                    continue
            if not why:
                now[f.name] = was
            stays_whole(f, why or 'no picture in it')
        except (OSError, EOFError, zlib.error, tarfile.TarError, ValueError) as e:
            print(f'{f.name} stays whole: {type(e).__name__} {e}')
            stays_whole(f, 'an error')
            new.unlink(missing_ok=True)
    # Everything is asked once more, and all of it anew, when only the putting in place is left. Nobody can keep one meanwhile.
    with nexus_keep.locked():
        read.clear()
        try:
            held = nexus_keep.kept()
        except (OSError, ValueError, KeyError):
            held = {f.name for f, *_ in ready}
        for f, new, was, pictures, sha in ready:
            try:
                why = in_need(f, held) or ('changed meanwhile' if as_it_is(f) != was else '')
                if why:
                    stays_whole(f, why)
                    continue
                after = os.lstat(new).st_size
                with open(ROOT / 'pictures-removed.tsv', 'a') as log:  # written first: a line too many does no harm
                    log.write(f"{time.strftime('%Y-%m-%d %H:%M:%S')}\t{f.name}\t{was[1]}\t{after}\t{pictures}\t{sha}\n")
                    log.flush()
                    os.fsync(log.fileno())
                os.replace(new, f)
                count, freed = count + 1, freed + was[1] - after
            except OSError as e:
                print(f'{f.name} stays whole: {type(e).__name__} {e}')
                stays_whole(f, 'an error')
            finally:
                new.unlink(missing_ok=True)
    for jid in [j for j, _, _, begin, _, unsure in jobs() if unsure or '' in begin][:3]:
        print(f'{jid} may unpack any archive, so none loses its pictures before it has ended')
    print(f"{'would take' if look else 'took'} the pictures out of {count} archives, {freed / 2**30:.2f} GiB; {len(old)} were old enough, and stay whole: {stay or 'none'}")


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
    try:
        tidy_builds(going, look)
    except (OSError, subprocess.SubprocessError) as e:
        print(f'builds: {e}')
    try:
        tidy_archives(look, stays, now)
    except OSError as e:
        print(f'archives: {e}')
    if not look:
        note.write_text(json.dumps(now))
    print(f"{'would remove' if look else 'removed'} {gone} folders, {freed / 2**30:.2f} GiB; {len(old)} were old enough, and stay: {kept or 'none'}")


if __name__ == '__main__':
    main()
