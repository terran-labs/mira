"""nexus-tidy.py [--look] [--all]

A capture is kept twice: its folder ~/mira-out/<name>, and the archive ~/mira-queue/results/<id>.tgz that the queue makes of that
folder when the job ends. On 24 December 2026 the second copies were 17 of the 218 GiB in use, and the disk had hours left (#1066).
This removes a folder ten minutes after its job ended (`folder_minutes`), when its archive holds all of it. The worker starts it after each job,
when the disk is short, and every half hour. A folder stays when any of these holds:

  - something in it, the folder itself or its archive is younger than that,
  - a waiting or running job may read it: its command says so, or a file of our home folder that the command names. What is not
    understood counts as a yes. `~/mira-out/$n` or `cd ~/mira-out` protects every folder, and the last line says which job that is,
  - a program of ours has something in it open,
  - no job that wrote it left an archive, or one file, link or byte of it is not in the archive.

The archive is read to its end first: one that is cut off or damaged fails its own checksum, and then the folder stays. Which archive
has a removed folder is written in ~/mira-queue/tidied.tsv. To get one back, as long as its archive has its pictures:

    grep '<name>' ~/mira-queue/tidied.tsv      # when, name, files, bytes, archive
    mkdir -p ~/mira-out/<name> && tar -xzf ~/mira-queue/results/<id>.tgz -C ~/mira-out/<name> --strip-components 1

Without the word `out` at its end: what lay in the folder before that job began is under `earlier/` in the archive, and comes back too.

A build in ~/mira-builds goes too, because nexus-build.sh makes it again from its commit: when it is two hours old (`builds_hours`), when ten
newer ones that nobody names are there (`builds_most`), or, the oldest first, while all of them take more than 8 GiB (`builds_gib`). The limits
are those of nexus_space.py, and none of them is stronger than a reason to stay. A build stays when it is ten minutes old, when its commit was
released and it is no day old (`released_hours`), when that is the live production, one of the last two betas or a tip of the last three release
branches, when its commit is on no branch here, when somebody put a file into it in the last two days or marked it with one called .keep, when a
waiting or running job names it, and when something of ours uses it or links to it. A package that somebody changed in its
node_modules is not noticed, and goes with it. A job that puts the folder together from a variable, as in
`~/mira-builds/$1` or join(home, 'mira-builds', sha), keeps only the builds whose commit stands somewhere in what it says.

An archive over 10 MB loses its pictures and clips 12 hours after its job ended (`pictures_hours`; the owner, 24 December 2026), a smaller one after 24
(`small_pictures_hours`; the owner, 27 December 2026), and from then on both lose every other file over 1 MB that is no log or text. PICTURES below are
the endings that go. A week after its job (`results_days`) an archive goes whole, and its .txt stays. The hours do not count in which no worker ran or a measurement had the machine alone; those count in which
the disk or busy cores held the line. The rest is then <id>.no-pictures.tar.gz, and <id>.tgz is gone, so a job that did not say what it needs stops with "no
such file" and does not compare nothing with nothing. PICTURES-REMOVED.txt, the first file in it, lists what went and how the job was asked for,
and ~/mira-queue/pictures-removed.tsv has the old sha256. One stays whole when a thread keeps it, when it is locked, when a waiting or running job
needs it (`add --needs`, and every id that its command or scripts name), when it is no result of the queue's, when its commit is on no branch here
to make it again, and when it cannot be read to its end.

Nothing at all goes while the list of what threads keep (nexus_keep.py) is missing or not whole.

--all also removes what two caches of ours in ~/.tmp have not written for a day, what nobody used for two days in the folders that hold things for jobs
(SCRATCH, `scratch_hours`; `small_days` for what is small, `temp_hours` in ~/.tmp; see tidy_scratch), and checkouts that no job came back to. Then it
measures our home folder for nexus_space.py.
--look says what would go and removes nothing."""
import fcntl
import fnmatch
import functools
import glob
import io
import itertools
import json
import os
import re
import shutil
import stat
import subprocess
import sys
import tarfile
import time
import zlib
from pathlib import Path

sys.path.append(os.path.dirname(os.path.realpath(__file__)))  # python3 -I leaves this folder out
import nexus_keep
import nexus_space

HOME = Path.home()
REAL = Path(os.path.realpath(HOME))  # the home folder may be a link, as on Nexus, where it leads to a disk of its own
OUT, ROOT = HOME / 'mira-out', HOME / 'mira-queue'
RESULTS = ROOT / 'results'
BUILDS = HOME / 'mira-builds'
OLD_S = float(os.environ.get('NEXUS_TIDY_S') or nexus_space.limits()['folder_minutes'] * 60)
CACHES, CACHE_OLD_S = ('node-compile-cache', 'tsx-*'), 24 * 3600  # in ~/.tmp. Whoever misses something there makes it again
BIG = int(os.environ.get('NEXUS_TIDY_BIG') or 10 << 20)
HEAVY = int(os.environ.get('NEXUS_TIDY_HEAVY') or 1 << 20)  # what is smaller takes no room worth a risk, and stays longer
THIN_S = float(os.environ.get('NEXUS_TIDY_THIN_S') or nexus_space.limits()['pictures_hours'] * 3600)
SMALL_THIN_S = float(os.environ.get('NEXUS_TIDY_SMALL_THIN_S') or nexus_space.limits()['small_pictures_hours'] * 3600)
THIN_MOST = int(os.environ.get('NEXUS_TIDY_THIN_MOST') or 1000)  # in one run
THIN_BYTES = int(os.environ.get('NEXUS_TIDY_THIN_BYTES') or 2 << 30)  # and of so many bytes
THIN_FOR_S = float(os.environ.get('NEXUS_TIDY_THIN_FOR_S') or 600)  # and for so long: the worker ends a cleaning after 30 minutes, and the rest has the next run
SCRATCH_FOR_S = float(os.environ.get('NEXUS_TIDY_SCRATCH_FOR_S') or 600)  # and so long for all folders of SCRATCH
THIN_AT_ONCE, THIN_BYTES_AT_ONCE = 100, 300 << 20  # until the old ones are replaced both lie on the disk
TEXTS = {'.log', '.md', '.txt'}  # what a job said, however long
SCRATCH_S = float(os.environ.get('NEXUS_TIDY_SCRATCH_S') or nexus_space.limits()['scratch_hours'] * 3600)
TEMP_S = float(os.environ.get('NEXUS_TIDY_TEMP_S') or nexus_space.limits()['temp_hours'] * 3600)
SMALL_S = float(os.environ.get('NEXUS_TIDY_SMALL_S') or nexus_space.limits()['small_days'] * 86400)
RESULTS_S = float(os.environ.get('NEXUS_TIDY_RESULTS_S') or nexus_space.limits()['results_days'] * 86400)
RELEASED_S = float(os.environ.get('NEXUS_TIDY_RELEASED_S') or nexus_space.limits()['released_hours'] * 3600)
REST_S = float(os.environ.get('NEXUS_TIDY_REST_S') or 3)  # after some 8,000 files, because macOS reports every one
# The folders that hold things for a job. In ~/mira-out and ~/mira-builds these are the loose files: their folders have rules of their own.
SCRATCH = ('bundles', 'mira-in', 'npc-out', 'mira-tmp', 'mira-logs', 'mira-builds', 'mira-out', '.tmp')
TREES = HOME / 'mira-wt.noindex'
PICTURES = {'.avi', '.avif', '.bmp', '.gif', '.heic', '.jpeg', '.jpg', '.m4v', '.mkv', '.mov', '.mp4', '.png', '.tif', '.tiff', '.webm', '.webp'}
OWN_S = float(os.environ.get('NEXUS_TIDY_OWN_S') or 60)  # a file that came this long after build.json is not the build's
RUNNER, REPO = HOME / 'mira-runner', HOME / 'mira'  # their scripts write a job's own folder only


moved = nexus_space.moved
OWN_CODE = {Path(os.path.realpath(p)) for p in (RUNNER, REPO)}
# Our home folder under each of its names. On that other disk a folder has the name that it had at home, so the disk's own path is one more.
HOMES = list(dict.fromkeys([HOME, REAL, *(p.parent for p in moved() if (REAL / p.name).is_symlink())]))
AT_HOME = r'(?:~|\$HOME|\$\{HOME\}|' + '|'.join(re.escape(str(h)) for h in HOMES) + ')'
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
    that cannot be read, which may say anything. And which of them lie right in the queue's folder."""
    # A script runs in the folder from which it is called, so it is read together with the folders its callers went to, and once more when
    # another caller comes from somewhere else. `seen` holds the text of each file and the folders it was read for.
    def plain(text):
        return re.sub(r'\\\n|["\'`]', '', text)

    texts, seen, opened, ours = [plain(command)], {}, set(), {REAL, *moved()}
    todo = [(texts[0], set())]
    while todo:
        text, called_in = todo.pop()
        beside = called_in | {HOME / f for f in re.findall(r'\bcd\s+' + AT_HOME + r'/([\w./-]+)', text)}
        for name in {name for t in [text, *filled(text)] for pattern in FILES for name in pattern.findall(t)}:
            # `~/lists/$n.json` and `~/lists/*.json` can be any of the files that fit, and all of those are read. Too many are a no.
            whole = re.sub('^' + AT_HOME + '/+', lambda _: f'{HOME}/', name)
            whole = re.sub(r'\$\{?\w*\}?|\{[^{}]*,[^{}]*\}|\[[^\[\]]*\]|[*?]+', '*', whole)
            fits = [whole] if whole.startswith('/') else [f'{folder}/{whole}' for folder in beside]
            if '*' in whole:  # in mira-out the text itself says which folders, see beginnings(); and a build holds what its commit holds
                fits = [w for w in fits if w.startswith(f'{HOME}/') and not w.startswith((f'{OUT}/', f'{BUILDS}/*/', f'{RUNNER}/', f'{REPO}/'))]
                fits = list(itertools.islice((f for w in fits for f in glob.iglob(w)), 201))
                if len(fits) > 200:
                    texts.append(None)
                    continue
            for f in fits:
                f = Path(os.path.realpath(f))
                if f in seen and beside <= seen[f][1] or not ours & set(f.parents) or OWN_CODE & set(f.parents) or not os.path.isfile(f):
                    continue
                try:
                    if f not in seen:
                        seen[f] = '', set()
                        if f.stat().st_size > 1 << 22 or len(seen) > 500:
                            raise OSError
                        seen[f] = plain(f.read_text(errors='replace')), set()
                        texts.append(seen[f][0])
                    seen[f][1].update(beside)
                    todo.append((seen[f][0], set(seen[f][1])))
                    if f.parent == Path(os.path.realpath(ROOT)):
                        opened.add(f.name)
                except OSError:
                    texts.append(None)
    return texts, opened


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
    """(id, its own folder, how the names begin that it may read, all it says, whether some of that cannot be read, which scripts of the queue's
    folder are part of it) of every waiting and running job."""
    said = []
    for folder in ('waiting', 'running', 'waiting'):  # once more: one that ran and waits again
        for f in (ROOT / folder).glob('*.json'):
            try:
                key = f.name, f.stat().st_mtime
                if key not in read:
                    args = [str(a) for a in json.loads(f.read_text()).get('args', [])]
                    texts, opened = texts_of('\n'.join(args))
                    read[key] = f.stem, (args + ['', ''])[1], set().union(*map(beginnings, texts)), '\n'.join(filter(None, texts)), None in texts, opened
                said.append(read[key])
            except FileNotFoundError:
                continue  # it went on to the next folder: a job that has just started is read there, one that ended has no more to say
            except ValueError:
                said.append((f.stem, '', {''}, '', True, set()))
    return said


def who_needs(name):
    """The job that may read this folder, or None. The name alone is enough: a script of the commit may put the path before it."""
    return next((jid for jid, own, begin, text, _, _ in jobs() if name == own or name in text or name.startswith(tuple(begin))), None)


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
                where, _, name = m.name.partition('/')  # `earlier` holds what lay in the folder before that job began
                p = left.get(name) if where in ('out', 'earlier') else None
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
                    del left[name]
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


def tidy(p, archive, going, stays, now, look, late):
    """Remove one folder, or say why it stays: (why, bytes). `late` says when a job that named one of them last ended, and is None when nobody has
    looked: then one that no archive holds stays."""
    if who_needs(p.name):
        return 'named by a job', 0
    last, held = newest(p)
    if time.time() - last < OLD_S:
        return 'young', 0
    # Nobody makes a second copy of what no archive holds, and it was nearly all that was left here on 27 December 2026: 10 GiB. After two days it goes.
    spare = late is not None and time.time() - max(last, late.get(f'{OUT.name}/{p.name}', 0)) > SCRATCH_S
    if spare:
        changed, _, _, own = look_into(p)
        spare = time.time() - changed > SCRATCH_S
        if spare and own:
            return own, 0
    if not spare and (not archive or not archive.is_file()):
        return 'no archive', 0
    if not spare and time.time() - archive.lstat().st_mtime < OLD_S:
        return 'young', 0  # its job has just ended, however long ago it wrote the last picture
    known = [last, len(held), archive.name if archive else '']
    lack = '' if spare or stays.get(p.name) == known else missing(held, archive)
    if not spare and (lack or stays.get(p.name) == known):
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
            log.write(f"{time.strftime('%Y-%m-%d %H:%M:%S')}\t{p.name}\t{len(held)}\t{size}\t{archive.name if archive and archive.is_file() else f'none: nobody used it for {SCRATCH_S / 3600:.0f} hours'}\n")
        aside = going / f'{p.name}.{time.time_ns()}'
        os.rename(p, aside)
        shutil.rmtree(aside)
    return '', size


def git(*args):
    return subprocess.run(['git', '-C', str(REPO), *args], capture_output=True, text=True, timeout=60).stdout


def released():
    """How the names begin of the commits that were released, and of those that are out now. The first: what the ledgers of the last release branches
    say, and what lies directly on any release branch, because the ledger learns of a release only with the next one. The second: the live production,
    the last two betas, and the tips of those branches."""
    names = ('refs/heads/release/*', 'refs/remotes/*/release/*', 'refs/tags/release-*')
    # Not `rev-list --no-walk --max-count`: that walks on from the newest one, and gives three commits of one branch.
    tips = list(dict.fromkeys(git('for-each-ref', '--sort=-creatordate', '--format=%(if)%(*objectname)%(then)%(*objectname)%(else)%(objectname)%(end)', *names).split()))[:3]
    said = {ledger: set(re.findall(r'\b[0-9a-f]{9,40}\b', ''.join(git('show', f'{tip}:release-notes/{ledger}.tsv') for tip in tips))) for ledger in ('betas', 'history')}
    if len(said['betas']) < 20 or not said['history']:
        return set(), set()  # without the ledgers nothing says which older ones were released, and which one is live
    live = set(tips)
    for ledger, last in (('betas', 2), ('history', 1)):
        for tip in tips:
            rows = [row for row in git('show', f'{tip}:release-notes/{ledger}.tsv').splitlines() if re.search(r'\b[0-9a-f]{9,40}\b', row)]
            live |= {c for row in rows[-last:] for c in re.findall(r'\b[0-9a-f]{9,40}\b', row)}
    return ({c[:9] for c in some} for some in (said['betas'] | said['history'] | set(git('rev-list', '--first-parent', '--since=30.days', *(f'--glob={n}' for n in names)).split()), live))


def find(*args):
    """What `find` prints. An error when there is something it could not look into, because a link in there may be the one that counts. That
    something went away meanwhile is none: on 27 December 2026 two of ten searches met a browser's temporary folder that had just gone. `find` goes on
    then and ends with 1. With any other number, or a signal, it was cut off, and what it had said before that explains nothing."""
    r = subprocess.run(['find', *args], capture_output=True, text=True, timeout=120)
    said = r.stderr.splitlines()
    unread = [line for line in said if not line.endswith(': No such file or directory')]
    if unread or r.returncode not in (0, 1) or r.returncode == 1 and not said:
        raise OSError(f"the links to them could not all be found, so none goes: {unread[0] if unread else f'find ended with {r.returncode}'}")
    return r.stdout


@functools.lru_cache(None)
def links():
    """Builds, and things in the folders of SCRATCH, that a link of our home folder points to, as `mira-builds/<name>`: a checkout made by hand may
    borrow a build's packages."""
    # From the real folder: `find` does not go into a home folder that is a link itself, and says nothing of it.
    passed = ('Library', OUT.name, BUILDS.name, TREES.name)
    skip = [x for name in passed for x in ('-path', str(REAL / name), '-o')]
    said = find(str(REAL), '-maxdepth', '4', '(', *skip[:-1], ')', '-prune', '-o', '-type', 'l', '-print')
    if there := [p for p in moved() if p.name not in passed]:  # `find` does not follow the links to them, and one level of the four is the folder itself
        said += find(*map(str, there), '-maxdepth', '3', '-type', 'l', '-print')
    # Each place in it that may be one of ours: a job's own folder can hold a home folder of its own, `mira-out/<job>/mira-builds/<name>`.
    ours = re.compile('(?=/((?:' + '|'.join(map(re.escape, SCRATCH)) + ')/[^/]+))')
    return {name for link in said.splitlines() if os.path.islink(link) for name in ours.findall(os.readlink(link))}


@functools.lru_cache(None)
def commits_here():
    """Every commit and tag that a ref of our clone holds, and none unless all that they need is there too. What only its HEAD holds does not count."""
    refs = git('for-each-ref', '--format=%(objectname)')
    ask = lambda *how: subprocess.run(['git', '-C', str(REPO), 'rev-list', *how, '--stdin'], input=refs, capture_output=True, text=True, timeout=600)
    whole, commits = ask('--objects', '--quiet'), ask()
    return set(refs.split()) | set(commits.stdout.split()) if whole.returncode == commits.returncode == 0 else set()


@functools.lru_cache(None)
def builds_here():
    return {c[:9] for c in commits_here()}


def on_a_branch(commit):
    """One that no branch holds can go with git's next cleaning, and then nobody makes its pictures or its build again. `commit` is whole, or the first
    nine letters of it."""
    return commit in (commits_here() if len(commit) == 40 else builds_here())


@functools.lru_cache(None)
def of_builds(text):
    """Whether a text looks at the folder of all builds, and the short commits in it."""
    return bool(re.search(r'mira-builds(?:/*[*;&|\s)]|/*$)', text)), tuple(set(re.findall(r'\b[0-9a-f]{7,8}\b', text)))


def who_builds(name):
    """The job that names this build, or None: by the whole commit, its first nine letters or fewer, or all of the folder. An unreadable one may
    name any."""
    return next((jid for jid, _, _, text, unsure, _ in jobs() if unsure or name in text or of_builds(text)[0] or name.startswith(of_builds(text)[1])), None)


def tidy_builds(going, look):
    made, limit = {}, nexus_space.limits()
    for p in BUILDS.iterdir() if BUILDS.is_dir() else []:
        if re.fullmatch('[0-9a-f]{9}', p.name) and p.is_dir() and not p.is_symlink():
            made[p] = max((f.lstat().st_mtime for f in (p, p / 'dist/build.json') if f.exists()), default=time.time())
    old = sorted((p for p in made if time.time() - made[p] > OLD_S), key=made.get)  # the oldest first
    if not old:
        return print('no build is old enough')
    gone, freed, kept, (out, live) = 0, 0, {}, released()
    takes = nexus_space.sizes().get('kinds', {}).get(BUILDS.name, 0)  # GiB, as last measured

    def stays(p):
        """Why it stays, for all that is quickly said."""
        return ('which ones were released cannot be told' if not out else 'out now' if p.name in live else 'marked with .keep' if (p / '.keep').exists()
                else 'released' if p.name in out and time.time() - made[p] <= RELEASED_S else 'named by a job' if who_builds(p.name) else '')
    free = []
    for p in old:
        why = stays(p)
        if why:
            kept[why] = kept.get(why, 0) + 1
        else:
            free.append(p)
    for n, p in enumerate(free):
        why = ''
        if time.time() - made[p] <= limit['builds_hours'] * 3600 and len(free) - n <= limit['builds_most'] and takes - freed / 2**30 <= limit['builds_gib']:
            why = 'within the limits'
        else:
            busy = in_use(BUILDS)
            why = ('its commit is on no branch here' if not on_a_branch(p.name) else 'asked for again' if os.lstat(p).st_mtime > made[p]
                   else 'lsof did not answer' if busy is None else 'in use' if p.name in busy or f'{BUILDS.name}/{p.name}' in links() else stays(p))  # once more, and last
        if why:
            kept[why] = kept.get(why, 0) + 1
            continue
        # What nexus-build.sh put there it can put there again, and build.json was its last file. Anything later is somebody's own. By ctime,
        # which nobody can set: a file that `cp -p` or `rsync -a` puts there keeps the date of its original, and that is older than the build.
        # Nobody used that for two days: then it goes like all else that lies about.
        size, files, own = 0, 0, ''
        try:
            built = os.lstat(p / 'dist/build.json').st_ctime if (p / 'dist/build.json').exists() else 0
            for d, folders, names in os.walk(p, onerror=fail):
                if d == str(p) and 'node_modules' in folders:
                    folders.remove('node_modules')  # a clone of the store: some 8,000 files, and next to no bytes of its own
                for f in [os.path.join(d, n) for n in names + [x for x in folders if os.path.islink(os.path.join(d, x))]]:
                    files, size = files + 1, size + os.lstat(f).st_size
                    own = own or (os.path.relpath(f, p) if os.lstat(f).st_ctime > max(built + OWN_S, time.time() - SCRATCH_S) else '')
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
            time.sleep(REST_S)
        gone, freed = gone + 1, freed + size
    if not look:
        nexus_space.freed(BUILDS.name, freed / 2**30)
    print(f"{'would remove' if look else 'removed'} {gone} builds, {freed / 2**30:.2f} GiB, of {len(made)}, and stay: {kept or 'none'}")


def records():
    """What every waiting and running job says of itself; None for one that cannot be read."""
    for folder in ('waiting', 'running', 'waiting'):  # once more: one that ran and waits again
        for f in (ROOT / folder).glob('*.json'):
            try:
                yield f.stem, json.loads(f.read_text())
            except FileNotFoundError:
                continue  # it went on to the next folder, and is read there
            except ValueError:
                yield f.stem, None


def needed():
    """The results that waiting and running jobs need, and a job that may need any of them, or None. What a job names itself counts always. One that
    was added before the queue asked for the needs may need any when it speaks of the queue's folder and not only of results that it names in full."""
    older = {name: said for name, _, _, *said in jobs()}
    ids, any_of_them = set(), None
    for name, job in records():
        text, unsure, opened = older.get(name, ('', True, set()))
        ids |= set(re.findall(nexus_keep.RESULT, text))
        if job and 'needs' in job:
            ids |= set(job['needs'])
        elif unsure or nexus_keep.may_read_any(text, opened):
            any_of_them = name
    return ids, any_of_them


def pictures_in(archive, dumps):
    """[(bytes, name)] of its pictures and clips, and with `dumps` of every other large file that is no text. It is read to its end, because the
    checksum of the whole comes last."""
    with tarfile.open(archive) as tar:
        found = []
        for m in tar:
            if m.islnk():  # it may point to a picture that goes
                raise ValueError(f'{m.name} is a hard link')
            kind = os.path.splitext(m.name)[1].lower()
            if m.isfile() and (kind in PICTURES or dumps and m.size > HEAVY and kind not in TEXTS):
                found.append((m.size, m.name))
        while tar.fileobj.read(1 << 20):
            pass
    return found


def thinned(archive, new, gone, asked):
    """Write the archive without what is gone into `new`, and a list of that as its first file. It is on the disk when this returns."""
    say = '\n'.join([f"The pictures and clips of this archive, and any large file listed here, were removed on {time.strftime('%Y-%m-%d')}, to keep the disk of Nexus free (#1066).",
                     f'Everything else is as it was. To make them again, add the job once more. It was asked for as: {json.dumps(asked)}', '', 'bytes\tfile',
                     *(f'{size}\t{name}' for size, name in gone), '']).encode()
    names, left = {name for _, name in gone}, []
    with open(new, 'wb') as raw:
        with tarfile.open(archive) as old, tarfile.open(fileobj=raw, mode='w:gz', compresslevel=6) as out:
            note = tarfile.TarInfo('PICTURES-REMOVED.txt')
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
    shutil.copymode(archive, new)  # and not its flags: a locked copy could not be put in its place
    os.utime(new, ns=(os.lstat(archive).st_atime_ns, os.lstat(archive).st_mtime_ns))


def tidy_archives(look):
    """Take the pictures out of the old archives, and what else is large in them: of those over BIG after THIN_S, of the others after SMALL_THIN_S. One
    with nothing to take is read once, and tidy-bare.json says so from then on."""
    for f in RESULTS.glob('.*.thin'):  # of a run that was cut off
        f.unlink()
    note = ROOT / 'tidy-bare.json'
    try:
        bare = json.loads(note.read_text())
    except (OSError, ValueError):
        bare = {}

    def as_it_is(f):  # not the whole of lstat: that has the time of the last reading in it
        s = os.lstat(f)
        return [s.st_ino, s.st_size, s.st_mtime_ns, s.st_ctime_ns]

    times = json.loads(nexus_space.OPEN.read_text())

    def age(f):
        s = os.lstat(f)
        return nexus_space.open_since(max(s.st_mtime, s.st_ctime), times)

    def is_old(f):
        return not f.is_symlink() and re.fullmatch(nexus_keep.RESULT, f.stem) and age(f) > (THIN_S if os.lstat(f).st_size > BIG else SMALL_THIN_S)
    old = [f for f in sorted(RESULTS.glob('*.tgz'), key=lambda f: f.lstat().st_mtime) if is_old(f)]
    held, need, count, freed, stay, ready = nexus_keep.kept(), needed(), 0, 0, {}, []

    def stays_whole(why):
        stay[why] = stay.get(why, 0) + 1

    def in_need(f):
        return ('kept by a thread' if f.name in held else 'locked' if nexus_keep.is_locked(f) else 'needed by a job' if f.stem in need[0]
                else f'{need[1]} may need any' if need[1] else '')

    def asked_for(f):
        """What its job was asked for, or None when it can not be made again."""
        try:
            job = json.loads((ROOT / 'done' / f'{f.stem}.json').read_text())
            commits = job['args'][:2 if job.get('type') == 'cost' else 1]
        except (OSError, ValueError, KeyError):
            return None
        return job['args'] if commits and all(re.fullmatch('[0-9a-f]{40}', c) and on_a_branch(c) for c in commits) else None

    def put_in_place():
        """Everything is asked once more, and all of it anew, when only this is left. Nobody can keep one meanwhile, and no job is added."""
        nonlocal held, need, count, freed
        with nexus_keep.locked():
            read.clear()
            try:
                held, need = nexus_keep.kept(), needed()
            except (OSError, ValueError, KeyError):
                held = {f.name for f, *_ in ready}
            for f, new, was, pictures, sha in ready:
                try:
                    why = in_need(f) or ('changed meanwhile' if as_it_is(f) != was else '')
                    if why:
                        stays_whole(why)
                        continue
                    after = os.lstat(new).st_size
                    with open(ROOT / 'pictures-removed.tsv', 'a') as log:  # written first: a line too many does no harm
                        log.write(f"{time.strftime('%Y-%m-%d %H:%M:%S')}\t{f.name}\t{was[1]}\t{after}\t{pictures}\t{sha}\n")
                        log.flush()
                        os.fsync(log.fileno())
                    os.replace(new, RESULTS / f'{f.stem}{nexus_keep.THIN}')
                    f.unlink()
                    nexus_space.freed(ROOT.name, (was[1] - after) / 2**30)
                    count, freed = count + 1, freed + was[1] - after
                except OSError as e:
                    print(f'{f.name} stays whole: {type(e).__name__} {e}')
                    stays_whole('an error')
                finally:
                    new.unlink(missing_ok=True)
        ready.clear()
        remember_bare()

    def remember_bare():
        note.write_text(json.dumps({name: was for name, was in bare.items() if (RESULTS / name).exists()}))
    began, taken, size, noted = time.time(), 0, 0, time.time()
    for n, f in enumerate(old):
        if taken == THIN_MOST or taken and (size > THIN_BYTES or time.time() - began > THIN_FOR_S):
            stay['their turn comes with the next run'] = len(old) - n
            break
        new = RESULTS / f'.{f.name}.thin'  # a dot first: no `*.tgz` finds it
        try:
            was, why = as_it_is(f), in_need(f)
            asked = None if why else asked_for(f)
            if not why and asked is None:
                why = 'its commit is on no branch here'
            dumps = age(f) > SMALL_THIN_S  # what is large and no picture goes after the longer time only
            if not why and bare.get(f.name) not in ([*was, True], [*was, dumps]):
                gone = pictures_in(f, dumps)
                if gone and look:
                    print(f'would take {len(gone)} pictures, {sum(size for size, _ in gone) / 2**20:.1f} MB, out of {f.name}, {was[1] / 2**20:.1f} MB')
                    count, freed = count + 1, freed + sum(size for size, _ in gone)
                elif gone:
                    thinned(f, new, gone, asked)
                    ready.append((f, new, was, len(gone), nexus_keep.sha256(f)))
                    taken, size = taken + 1, size + was[1]
                    if len(ready) >= THIN_AT_ONCE or sum(r[2][1] for r in ready) > THIN_BYTES_AT_ONCE:
                        put_in_place()
                if gone:
                    continue
                bare[f.name] = [*was, dumps]
                if not look and time.time() - noted > 10:  # a run may be cut off, and the next one need not read them all again
                    remember_bare()
                    noted = time.time()
            stays_whole(why or 'no picture in it')
        except (OSError, EOFError, zlib.error, tarfile.TarError, ValueError) as e:
            print(f'{f.name} stays whole: {type(e).__name__} {e}')
            stays_whole('an error')
            new.unlink(missing_ok=True)
    if ready:
        put_in_place()
    if not look:
        remember_bare()
    print(f"{'would take' if look else 'took'} the pictures out of {count} archives, {freed / 2**30:.2f} GiB; {len(old)} were old enough, and stay whole: {stay or 'none'}")


def tidy_caches(look):
    """What two caches of ours have not written for a day: 3.8 GiB on 24 December 2026, and nothing else ever cleared them."""
    count, freed = 0, 0
    for top in [p for name in CACHES for p in (HOME / '.tmp').glob(name) if p.is_dir() and not p.is_symlink()]:
        for d, _, names in os.walk(top):  # it follows no link
            for f in (os.path.join(d, n) for n in names):
                try:
                    s = os.lstat(f)
                    if time.time() - max(s.st_mtime, s.st_ctime) > CACHE_OLD_S:
                        if not look:
                            os.unlink(f)
                        count, freed = count + 1, freed + s.st_size
                except OSError:
                    pass  # somebody else was quicker
    print(f"{'would remove' if look else 'removed'} {count} files of caches, {freed / 2**30:.2f} GiB")


def tidy_results(look):
    """What is left of a result goes a week after its job ended: its log and what it wrote down. The .txt with its last lines stays."""
    held, (need, any_of_them), count, freed, stay = nexus_keep.kept(), needed(), 0, 0, {}
    for f in [*RESULTS.glob('*.tgz'), *RESULTS.glob('*' + nexus_keep.THIN)]:
        s, jid = os.lstat(f), f.name.partition('.')[0]
        if time.time() - s.st_mtime <= RESULTS_S or f.is_symlink() or not re.fullmatch(nexus_keep.RESULT, jid):
            continue
        why = 'kept by a thread' if f.name in held else 'locked' if nexus_keep.is_locked(f) else 'needed by a job' if jid in need else f'{any_of_them} may need any' if any_of_them else ''
        if why:
            stay[why] = stay.get(why, 0) + 1
            continue
        if not look:
            noted(f'results/{f.name}', 1, s.st_size, f'none: its job ended {RESULTS_S / 86400:.0f} days ago')
            f.unlink()
        count, freed = count + 1, freed + s.st_size
    if not look:
        nexus_space.freed(ROOT.name, freed / 2**30)
    print(f"{'would remove' if look else 'removed'} {count} old results, {freed / 2**30:.2f} GiB, and stay: {stay or 'none'}")


def noted(name, files, size, why):
    """Written before something goes, so that what is half gone can still be found."""
    with open(ROOT / 'tidied.tsv', 'a') as log:
        log.write(f"{time.strftime('%Y-%m-%d %H:%M:%S')}\t{name}\t{files}\t{size}\t{why}\n")


def look_into(p, enough=None):
    """When anything of it was last written, moved or changed, its bytes, its files, and why nobody but its owner may remove it: by the later of its two
    dates, because nobody can set the second one. It ends early at the first thing that is younger than `enough` seconds."""
    s = os.lstat(p)
    last, size, files, why = max(s.st_mtime, s.st_ctime), 0 if stat.S_ISDIR(s.st_mode) else s.st_size, 1, 'locked' if s.st_flags & stat.UF_IMMUTABLE else ''
    for d, folders, names in os.walk(p, onerror=fail) if stat.S_ISDIR(s.st_mode) else ():
        if '.git' in folders or '.git' in names or 'HEAD' in names and 'objects' in folders:
            why = 'a checkout in it'
        elif d == str(p) and '.keep' in names:
            why = 'marked with .keep'
        for n in folders + names:
            s = os.lstat(os.path.join(d, n))
            last, files, why = max(last, s.st_mtime, s.st_ctime), files + 1, why or ('locked' if s.st_flags & stat.UF_IMMUTABLE else '')
            size += 0 if stat.S_ISDIR(s.st_mode) else s.st_size
        if enough and time.time() - last < enough:
            break
    return last, size, files, why


@functools.lru_cache(None)
def reaches(area, text):
    """How the names begin in this folder that a text may use; '' is all of them: `~/bundles/x-$n.tgz`, `ls ~/bundles`."""
    at = re.escape(area)
    return {n.rstrip('.') for n in re.findall(rf'(?:(?<=/){at}|(?<![\w.-]){at}(?=/))(?![\w.-])(?:/+([\w.~+@,-]*))?', text)}


def lately_used():
    """{'<folder>/<name>': when a job that named it last ended}, for SCRATCH. What a lane's jobs use every day is no scratch, however long ago it was
    written. Each ended job is read once, and scratch.json has the rest."""
    note, begun = ROOT / 'scratch.json', time.time()
    try:
        said = json.loads(note.read_text())
        since, used = float(said['upto']), {k: float(v) for k, v in said['used'].items()}
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        since, used = begun - SCRATCH_S, {}
    there = {area: [n for n in os.listdir(HOME / area)] for area in SCRATCH if (HOME / area).is_dir()}
    times = {}
    for f in (ROOT / 'done').glob('*.json') if (ROOT / 'done').is_dir() else ():
        try:
            if (at := f.stat().st_mtime) > since:
                times.setdefault(int(at // 7200), []).append((at, f))
        except FileNotFoundError:
            continue
    for some in times.values():  # two hours of them together: the names are many, and are compared once for each
        texts = set()
        for _, f in some:
            try:
                texts |= set(filter(None, texts_of('\n'.join(map(str, json.loads(f.read_text()).get('args', []))))[0]))
            except (OSError, ValueError):
                continue
        words = {w for t in texts for w in re.findall(r'[\w.~+@,-]+', t)}
        for area, names in there.items():
            begin = tuple({b for t in texts for b in reaches(area, t)} - {''})
            used.update({f'{area}/{n}': max(at for at, _ in some) for n in names if n in words or n.startswith(begin)})
    used = {k: at for k, at in used.items() if begun - at < max(SMALL_S, SCRATCH_S)}
    note.write_text(json.dumps({'upto': begun - 60, 'used': used}))
    return used


at_first = []  # the jobs that waited or ran when this began: one that has ended meanwhile used its things just now


def wanted(area, name):
    """The job that waits or runs and may use this, or None. One that cannot be read may use anything."""
    return next((jid for jid, _, _, text, unsure, _ in [*jobs(), *at_first] if unsure or name in text or name.startswith(tuple(reaches(area, text)))), None)


def heads_of(bundle):
    """[(commit, ref)] of a bundle whose commits our clone holds, or None: then it may be the only copy. One that is cut off, or that names no commit,
    is no proof of anything either. Its first lines say what is in it, and it is read here because there are thousands of them."""
    heads = []
    with open(bundle, 'rb') as f:
        if f.readline(100) not in (b'# v2 git bundle\n', b'# v3 git bundle\n'):
            return None
        while (line := f.readline(5000)) != b'\n':
            if m := re.fullmatch(rb'([0-9a-f]{40}) (\S.*)\n', line):
                heads.append((m[1].decode(), m[2].decode(errors='replace')))
            elif not re.fullmatch(rb'(?:-[0-9a-f]{40}\b.*|@.*)\n', line):  # what it builds on, and what git must be able to do
                return None
        if f.read(4) != b'PACK':
            return None
    return heads if heads and all(c in commits_here() for c, _ in heads) else None


def bundles_in(path):
    return [path] if os.path.isfile(path) and path.endswith('.bundle') else sorted(os.path.join(d, n) for d, _, names in os.walk(path) for n in names if n.endswith('.bundle'))


def tidy_scratch(look, late):
    """What lies in the folders of SCRATCH and nobody used for two days: written, changed, or named by a job. Small things stay two weeks. It never takes
    a checkout, what a thread keeps, what is locked or marked with .keep, a commit that is nowhere else, or what a waiting job may use."""
    held, began = nexus_keep.kept(), time.time()
    for area in SCRATCH:
        top = Path(os.path.realpath(HOME / area))
        if not top.is_dir():
            continue
        going, count, freed, stay, named = top / '.tidied', 0, 0, {}, []
        if not look:
            shutil.rmtree(going, ignore_errors=True)
        limit = TEMP_S if area == '.tmp' else SCRATCH_S
        loose = area in (OUT.name, BUILDS.name)
        for e in list(os.scandir(top)):
            if e.is_symlink() or e.name == going.name or e.name.startswith('.') and area != '.tmp' or loose and e.is_dir() or area == '.tmp' and any(fnmatch.fnmatch(e.name, c) for c in CACHES):
                continue
            name, why = f'{area}/{e.name}', ''
            if not look and time.time() - began > SCRATCH_FOR_S:
                stay['their turn comes with the next run'] = stay.get('their turn comes with the next run', 0) + 1
                continue
            try:
                before = last, size, files, own = look_into(e.path, limit)
                if time.time() - max(last, late.get(name, 0)) < (limit if size > HEAVY or area == '.tmp' else max(SMALL_S, limit)):
                    why = 'young'
                elif name in held:
                    why = 'kept by a thread'
                elif own:
                    why = own
                elif wanted(area, e.name):
                    why = 'named by a job'
                elif None in (heads := {b: heads_of(b) for b in bundles_in(e.path)}).values():
                    why = 'commits that are nowhere else'
                elif name in links():
                    why = 'a link leads to it'
                elif (busy := in_use(top)) is None or e.name in busy:
                    why = 'lsof did not answer' if busy is None else 'in use'
                elif wanted(area, e.name) or name in nexus_keep.kept() or {b: heads_of(b) for b in bundles_in(e.path)} != heads or look_into(e.path) != before:  # once more, and last
                    why = 'changed meanwhile'
                elif not look:
                    noted(name, files, size, f'none: nobody used it for {limit / 3600:.0f} hours')
                    if heads:  # from now on our clone may be the only one that has these, so it says which and under what name
                        with open(ROOT / 'bundles-removed.tsv', 'a') as log:
                            log.write(''.join(f"{time.strftime('%Y-%m-%d %H:%M:%S')}\t{os.path.relpath(b, top.parent)}\t{nexus_keep.sha256(b)}\t{c}\t{ref}\n" for b, said in heads.items() for c, ref in said))
                    going.mkdir(exist_ok=True)
                    aside = going / f'{e.name}.{time.time_ns()}'
                    os.rename(e.path, aside)
                    shutil.rmtree(aside) if aside.is_dir() else aside.unlink()
                    time.sleep(REST_S * files / 8000)
            except FileNotFoundError:
                continue  # somebody else was quicker
            except OSError as error:
                print(f'{name}: {error}')
                why = 'an error'
            if why:
                stay[why] = stay.get(why, 0) + 1
                if why in ('a checkout in it', 'commits that are nowhere else', 'marked with .keep', 'locked'):
                    named.append((size, e.name))
            else:
                count, freed = count + 1, freed + size
                if look:
                    print(f'would remove {name}, {size / 2**20:.1f} MB')
        if not look:
            shutil.rmtree(going, ignore_errors=True)
            nexus_space.freed(area, freed / 2**30)
        print(f"{area}: {'would remove' if look else 'removed'} {count}, {freed / 2**30:.2f} GiB, and stay: {stay or 'none'}{'; look at these: ' + ', '.join(f'{n} {size / 2**20:.0f} MB' for size, n in sorted(named, reverse=True)[:8]) if named else ''}")


def tidy_trees(look):
    """Checkouts of ours that no job has come back to for two days, and that hold nothing but their commit and their packages. Git itself refuses to
    remove one with a change in it."""
    top = Path(os.path.realpath(TREES))
    waits = {Path(f.read_text().strip()).name for f in top.glob('kept/*.ready')} if top.is_dir() else set()
    count, stay = 0, {}
    for p in sorted(top.iterdir()) if top.is_dir() else ():
        if p.name in ('kept', '.keep') or p.name in waits or p.is_symlink() or not (p / '.git').is_file():
            continue
        where = Path((p / '.git').read_text().partition('gitdir:')[2].strip())
        if any(time.time() - f.lstat().st_mtime < SCRATCH_S for f in (p, where / 'HEAD', where / 'index') if f.exists()):
            continue
        # Without its optional locks: git would write its index anew, and the checkout would look used.
        r = subprocess.run(['git', '--no-optional-locks', '-C', str(p), 'status', '--porcelain', '--ignored'], capture_output=True, text=True, errors='replace', timeout=120)
        more = [line for line in r.stdout.splitlines() if line.strip() != '!! node_modules/']
        busy = in_use(top)
        why = ('git cannot read it' if r.returncode else 'something of its own in it' if more else 'lsof did not answer' if busy is None else 'in use' if p.name in busy
               else 'named by a job' if wanted(TREES.name, p.name)
               else 'its commit is on no branch here' if not on_a_branch(subprocess.run(['git', '-C', str(p), 'rev-parse', 'HEAD'], capture_output=True, text=True).stdout.strip() or 'none') else '')
        if not why and not look:
            r = subprocess.run(['git', '-C', str(REPO), 'worktree', 'remove', str(p)], capture_output=True, text=True, timeout=300)
            why = '' if r.returncode == 0 else 'git refused'
        if why:
            stay[why] = stay.get(why, []) + [p.name]
        else:
            count += 1
    print(f"{'would remove' if look else 'removed'} {count} checkouts, and stay: {stay or 'none'}")


def main():
    look, whole = '--look' in sys.argv[1:], '--all' in sys.argv[1:]
    if not OUT.is_dir() or Path(os.path.realpath(OUT)) not in (REAL / OUT.name, *moved()):
        print(f'nothing is removed, because {OUT} is not a folder of its own')
        return measured(whole)
    lock = open(ROOT / 'tidy.lock', 'a')  # held until this ends: two workers overlap for a while when one takes over
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        return print('another one is at work')
    try:
        nexus_keep.kept()
    except (OSError, ValueError, KeyError) as e:
        print(f'nothing is removed, because the list of what threads keep is missing or not whole: {type(e).__name__} {e}')
        return measured(whole)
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
    kept, gone, freed, now, late = {}, 0, 0, {}, None
    if whole:
        try:
            at_first.extend(jobs())
            late = lately_used()
        except (OSError, ValueError) as e:
            print(f'what the last jobs used cannot be told, so only what an archive holds goes: {type(e).__name__} {e}')
    packed = archives() if old else {}
    for p in old:
        try:
            known = len(now)
            why, size = tidy(p, packed.get(p.name), going, stays, now, look, late)
            if len(now) > known and now[p.name] != stays.get(p.name) and not look:  # it took reading a whole archive, and a run may be cut off
                note.write_text(json.dumps({**stays, **now}))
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
    steps(('builds', lambda: tidy_builds(going, look)), *([('caches', lambda: tidy_caches(look))] if whole else []),
          *([('scratch', lambda: tidy_scratch(look, late)), ('checkouts', lambda: tidy_trees(look)), ('results', lambda: tidy_results(look))] if late is not None else []))
    if not look:
        nexus_space.freed(OUT.name, freed / 2**30)
    print(f"{'would remove' if look else 'removed'} {gone} folders, {freed / 2**30:.2f} GiB; {len(old)} were old enough, and stay: {kept or 'none'}")
    measured(whole)  # before the archives, which take the longest: without a measurement the queue stops after four hours
    if whole:
        steps(('archives', lambda: tidy_archives(look)))


def steps(*some):
    """One after the other, and an error in one does not keep the rest from its turn."""
    for name, step in some:
        try:
            step()
        except (OSError, subprocess.SubprocessError, ValueError) as e:
            print(f'{name}: {e}')


def measured(whole):
    if whole:  # after the cleaning, so that nobody stops for what has just gone
        try:
            print(f"our home folder holds {nexus_space.measure()['home']:.1f} GiB: {nexus_space.by_size()}")
        except (OSError, subprocess.SubprocessError, ValueError) as e:
            print(f'our home folder was not measured: {type(e).__name__} {e}')


if __name__ == '__main__':
    main()
