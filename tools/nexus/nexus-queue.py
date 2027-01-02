"""nexus-queue.py: the queue of our work on Nexus.

  add suite <commit>
  add capture <commit> <name> [nexus-capture.sh options] -- '<capture command>'
  add film ...          the same, for anything recorded in real time or with cinema.mjs. A capture whose
                        command mentions cinema or a clip is a film without being told
  add run <commit> <name> [--limit S] -- '<command that opens no browser>'
  add cost <commit A> <commit B> [name] [nexus-cost.mjs options]
  add rest <commit>
        prints the job id. `add --by <thread id> ...` records which Vorteo thread queued it, so that its result
        can find its way back. The commit must already be on Nexus (nexus-fetch.sh). A suite, capture,
        film or run auto-supersedes any unstarted waiting job on the exact same branch, kind and job name/tag from
        an older commit (never dropping distinct checks, --base baselines, running jobs, quiet/alone/night
        scheduled slots, or jobs queued with --keep-older). On a branch that came only in a bundle, only jobs of
        the same thread are superseded. `add --base ...` says that an older commit is meant, the "before" of a
        comparison, so the job is never skipped as stale or auto-superseded. `add --keep-older ...` opts out of
        auto-superseding older waiting jobs (and protects the queued job from being auto-superseded later). An issue may
        have 8 jobs waiting, short runs not counted: put several captures into one job. `add --here ...` keeps a
        capture or a run on Nexus; otherwise another Mac may take it (nexus-away.py) and send the result back here.
        A run can go only when it is typechecks and named tests, joined with && and nothing else. `add --away` is
        for a capture that only another Mac can make, such as a look at a page Nexus cannot reach: it waits for that
        Mac however long that takes, and never starts here. `add --night ...` is for a long measurement: the job
        waits until midnight and starts before 7:00 (America/Los_Angeles), as long as its limit ends by then. Some wait
        so without being told, and `add` says it: a cost run, a film that asks for more than 20 minutes, and a capture
        or a run that asks for more and is a sweep or measures cost. A release operator's job never waits so.
        `add --alone ...` is for a capture or a run that measures frame cost in a scene of its own: like a cost run it
        waits for the night, for its turn and for a load within the cores, and nothing of ours runs beside it. One a night
        `add --replaces <id> --by <thread id> ...` withdraws a waiting job of the same thread, issue and kind and takes
        over the time it has waited, for a new tip under another name. What that job had itself taken over it cannot
        pass on, and a mark does not go along. Under the same name on the same branch none of this is needed: `add`
        alone replaces the older one. Do not `drop` it first, or its place is gone
        `add --needs <id>[,<id>...] ...` names the older results that the job unpacks, or `none`. They stay whole until it has ended; every
        other one loses its pictures after twelve hours, or 24 when it is under 10 MB, and is then called <id>.no-pictures.tar.gz. An id that stands in the command
        or in a script it names counts by itself. Without either, a job that speaks of ~/mira-queue is refused, because it may need any
  list                  every job in the order it will start, its state and its last line
  stale [tips file]     waiting jobs that probably need not run: on a commit that is no longer a branch's tip,
                        or the same command twice on one commit. It only lists; the worker skips a stale one when
                        it reaches the front, and its result says NEXUS SKIPPED stale and why. With the output of
                        `git ls-remote origin 'refs/heads/*'` from the host it checks against the remote itself
  wait <id>...          return when that job is done, with its last lines. With several ids: when the first of them is
                        done, and it names those still to come. One ssh connection for each thread: a second one is
                        refused, and a wait whose connection is gone ends by itself
  drop [--by <thread id>] <id> [why]   withdraw a job that has not started. Its result says NEXUS DROPPED and why
  ended [--since <n>]   the jobs that ended, for the program that tells their threads: one JSON object a line, oldest
                        first, 200 at most, and last {"cursor": <n>}, which is the next call's --since. Without --since
                        only the cursor of now. `doubt` is the first line that says something failed in a job that
                        ended 0, from its whole log and the .log and .txt files a run kept
  first <id>            the release operator only: put a waiting job ahead of everything, with the release. It must
                        have been added with --by <a thread on the list `operator`>. Everybody else has `next`
  next --by <thread id> <id> <whose word>   put a waiting job right behind the release's. Its record keeps who marked it,
                        when and on whose word, and `list` shows the first two
  release <id>          the release operator only: this waiting suite of a release branch is the one a release needs.
                        It waits at the gate like the rest, but 15 minutes at most, then it starts anyway
  urgent [add|remove <branch>...]  branches whose jobs go with the release, for a fault that is live
  operator [add|remove <thread id>...]  the threads whose jobs may be marked first; the coordinator keeps the list
  keep [--by <thread id> [--release] <file>[=<sha256>]... -- <why>]   files that nobody removes until you release them (nexus_keep.py): results,
                        packed builds and bundles. Alone it lists them
  space                 how much of the disk is free, what our home folder holds, and the limits above which no new job starts
                        (nexus_space.py says how to change them, who hears it, and how one job is let through)
  accept [add|remove <issue or job id>...]   the issues, or single jobs, that go before other work
  away [add|remove <issue>...]      the issues whose captures another Mac takes first
  closed [add|remove <machine>...]  the other Macs that get no new job now; what they have still comes back
                        The coordinator keeps these lists. Without add or remove they are only shown
  quiet off             removes a quiet time left by an older version. There are no quiet times any more:
                        a cost run has the box to itself only for as long as it runs
  work [--hours H] [--memory GiB]   run jobs for H hours (default 10) within that much memory (default 46), then finish what is running
  drain                 the worker starts nothing more and ends with its last job. A new one may start at once

Order: a release's suite and checks, then at night the long measurements that waited for it, those that run alone
first, then jobs marked next, then the rest, oldest first. A job for an issue named
with accept counts as 30 minutes older than it is, so it goes ahead without ever holding an older job back for
longer than that. Any job that has waited 90 minutes counts as one of those, and after three hours it goes right behind the marked ones. A job's issue is the number in its name, or in its branch. A cost run keeps its place in
that order like any other job. When its turn comes the worker starts nothing else, lets what is running finish,
runs it alone and then goes on with the queue. It is cut off and put back when release work arrives. Its result
ends with the load before and after, and says UNMEASURED when either was above the number of cores. It takes its
turn only while the one-minute load is at or below the number of cores. At night it keeps the others waiting for 15
minutes at most and once an hour (HOLD_S). Otherwise it stands aside, the line moves
on, and it is tried again each time a later job ends. When the night ends and no quiet stretch came, it ends with the
UNMEASURED line, so that whoever waits for it is woken and can decide. The release operator's has one hour, by day too.
How many run at once is worked out before each start from what other people are using: see room().
No new job starts while the disk is short, a release's neither and in no lane (nexus_space.py).
No new job starts while more than three quarters of the cores are busy, or while the one-minute load is above twice
the number of cores, whoever is using them. What is running finishes, a release waits like the rest (a suite named
with `release` for 15 minutes at most, then it starts anyway), and `list` ends with a line that says which of the two
holds the line and since when. The fast lane is the other exception: a `run`
that asks for 900 s or less (--limit, default 900) may start while the cores are busy, as long as the load is at or
below its limit and no cost run is waiting for the box. There it is held to 300 s, and one that needs longer goes
back to its place in the line. Join your checks with && in one job, as long as the whole stays under 300 s: each job
sets up its own worktree, and non-quiet ordinary runs scale to 4 to 6 in parallel alongside captures while the 24-core
shared-machine busy gate is clear and no quiet timing slot or release quiet hold is active, subject to load and memory
safety guards; when busy cores hold the ordinary line, the fast lane stays capped at 2. A run that starts several programs side by side, with
a lone & in its command or in a shell script it calls, does not enter: it holds too much memory.
One file per job moves through ~/mira-queue/waiting, running and done. The result of job X is
~/mira-queue/results/X.txt (the last lines) and X.tgz (everything it kept, for one transfer to the host)."""
import fcntl, functools, json, os, re, shutil, signal, subprocess, sys, tarfile, threading, time, zoneinfo
from datetime import datetime, timedelta
from pathlib import Path

sys.path.append(os.path.dirname(os.path.realpath(__file__)))  # python3 -I leaves this folder out
import nexus_keep
import nexus_short
import nexus_space

HOME = Path.home()
ROOT, RUNNER = HOME / 'mira-queue', HOME / 'mira-runner'
WAITING, RUNNING, DONE, RESULTS = (ROOT / n for n in ('waiting', 'running', 'done', 'results'))
BACK, NOT_YOURS = ROOT / 'back', 3  # where another Mac puts a result, and the exit code that tells it the job is no longer its own
LOCKS = HOME / 'mira-locks'  # the lane slots heavy.py hands out, one folder a lane
SCRIPT = {'suite': 'nexus-suite.sh', 'capture': 'nexus-capture.sh', 'film': 'nexus-capture.sh', 'cost': 'nexus-cost.sh', 'rest': 'nexus-rest.sh', 'run': 'nexus-run.sh'}
# A suite takes 5 cores with the 4 test workers it uses when fewer than 8 are idle; it takes 8 workers only when they are.
# One suite at a time since 24 December 2026 (it was 3): AGENTS.md says one full suite at a time for the lane, and
# two suites together showed 15 ready threads each on 2 cores between them, so they wait on something shared and
# that is where to be small on a box that is not ours.
# The most of each kind at once, what one takes at its busiest, and how long one usually runs.
# Four captures: measured on 23 December 2026 (nexus-ladder.mjs) at Cinematic, 1920 x 1080. One or two run at 60
# frames a second, four at 47 to 57 with pictures no further apart than two single captures are. At six the game
# starts to lower its own quality, which would change what a capture shows. Four already fill the GPU.
MOST = {'suite': 1, 'capture': 4, 'film': 1, 'run': int(os.environ.get('NEXUS_RUN_SLOTS') or 6), 'rest': 1, 'cost': 1}
MOST_LONG_RUN = 4  # at most 4 runs that ask for > 900 s (or fail may_be_fast); places 5 and 6 stay reserved for lightweight runs
DEFAULT_MEMORY_GIB = 46  # owner-approved Nexus queue memory cap (raised from 32 GiB; 24-core shared-machine gate stays strict)
CORES = {'suite': 5, 'capture': 2, 'film': 3, 'run': 2, 'fast': 2, 'rest': 3, 'cost': 2}
# A run, measured on 24 December 2026 from 15:36 to 16:11, the whole process tree every three seconds, at a load of 36
# to 57: 29 in the fast lane held 2.2 GiB in the middle and 3.6 at most, leaving out one that starts several programs at
# once and enters no more; 47 in the ordinary line 2.3 in the middle, nine in ten under 5.6 and 6.6 at most.
GIB = {'suite': 3.5, 'capture': 4.6, 'film': 4.6, 'run': 4, 'fast': 4, 'rest': 4, 'cost': 3.5}
# Measured over the 12 hours to 10:22 on 24 December 2026 (69 suites, 389 captures, 621 runs, 10 films, 11 rests,
# 5 cost runs): medians 5.7, 1.7, 0.4, 1.3, 2.9 and 8.9 minutes, rounded up. The table before it said 10, 2.5,
# 1.5, 6, 4 and 12: for the line of 10:20 that day `list` would say 187 minutes with it and 130 with this one.
MINUTES = {'suite': 6, 'capture': 2, 'film': 2, 'run': 1, 'rest': 3, 'cost': 9}
# The most a job may ask for with --limit. Without a ceiling a slip for milliseconds would hold a slot for days, since
# nothing ends a running job before its limit. More than an hour goes to another Mac only when it was added for one.
ASKS_MOST_S, LENT_ASKS_S = 3 * 3600, 3600
AWAY_TRIES = 3  # a capture for another Mac alone that came back undone so often ends, and its result says so
BESIDE_FILM = 2  # captures beside a film
# The fast lane (#1066): short `run` jobs, typechecks and a few test files, start outside the core gate and beside
# the line, so nobody waits 18 minutes behind captures for 26 seconds of work. In the 12 hours to 11:23 on
# 24 December 2026, 700 runs took a median 26 s and nine in ten 71 s; of those that asked for FAST_ASKS_S or less
# none took over 300 s, so that is who may enter. The lane holds each to FAST_LIMIT_S itself: one that is still
# going then goes back to its place in the ordinary line, with its own limit, and does not enter again.
# It keeps to the load limit below, gives way to a frame cost run, and its test runs use four workers.
# Two at once in the fast lane (bypasses the 24-core busy gate only while load <= core count; throttles to 1 above).
# Non-quiet concurrency of 4 to 6 runs happens in the ordinary line (MOST['run'] = 6) strictly inside the 24-core gate.
FAST_SLOTS = int(os.environ.get('NEXUS_FAST_SLOTS') or 2)
FAST_MORE_LOAD = os.cpu_count()
FAST_ASKS_S = 900
FAST_LIMIT_S = float(os.environ.get('NEXUS_FAST_LIMIT_S') or 300)
# What starts several programs side by side has no place in the lane: a lone & (not && and not 2>&1), xargs -P, parallel.
SIDE_BY_SIDE = re.compile(r'(?<![&>|<\\])&(?![&>\d])|\bxargs\b[^\n;|]*\s-P|\bparallel(?![\w./-])')
DAY_S = 24 * 3600
SESSIONS = int(os.environ.get('NEXUS_SESSIONS') or 24)  # ssh sessions our account may hold before `wait` refuses one more
SESSION_LOOK_S = float(os.environ.get('NEXUS_SESSION_LOOK_S') or 30)  # how often a wait looks whether its connection is still there
KEEPS_PLACE_S = 2 * 3600  # how long the place of a job skipped as stale waits for the same job on a newer commit
# How many jobs of one issue may wait in the ordinary line, checked at `add` (#1066). One thread alone: 8. An issue that
# several threads work on (the --by ids of its jobs, running ones too) counts per thread instead: 4 each and 24 in all,
# because ten modelers shared one issue on 24 December 2026 and the first two of them used up its eight places.
MOST_WAITING, MOST_PER_THREAD, MOST_SHARED = 8, 4, 24
# The night (the owner, 24 December 2026): long measurements start between midnight and 7:00 and not by day, when people
# wait for short jobs and the load makes a measurement worthless anyway. The queue holds them, so nobody has to remember.
# A long limit alone says little: that day 201 of the 366 captures that asked for more than 20 minutes took less.
# NEXUS_NIGHT is the hours, as in 0-7, or `off`.
NIGHT, NIGHT_ZONE, LONG_S = os.environ.get('NEXUS_NIGHT') or '0-7', zoneinfo.ZoneInfo('America/Los_Angeles'), 1200
MEASURES = re.compile(r'sweep|cost|benchmark|perf(?:ormance)?\b|\bfps\b|(?:frame|gpu)-?time', re.I)
KEEP_FREE = 4  # idle cores we leave alone
RUNS_PAST_HELD = 2  # so many at once may pass a bigger job that waits for room, or they would keep it waiting
KEEP_FREE_RUN = 1  # beside a `run`: typechecks and named tests are small and somebody waits for each
ASIDE_RETRY_S = float(os.environ.get('NEXUS_ASIDE_RETRY_S', 60))  # a cost run that stood aside is tried again this often, as well as whenever a job ends
ASIDE_LIMIT_S = float(os.environ.get('NEXUS_ASIDE_LIMIT_S', 3600))  # after standing aside this long it ends as UNMEASURED, so its owner is woken. One held for the night has until the night ends
# At night a cost run whose turn has come holds the line: nothing else starts, so that the box empties for it. It does so
# although the load is above the cores, because much of that load is our own, and standing aside for it lets the next of
# our jobs start and make it again (the reviewer, 24 December 2026). For HOLD_S at most, whatever the load, or until
# HOLD_EMPTY_S after our last job ended: a load that is still above the cores by then belongs to other people. Then the
# run stands aside, and the next hold comes after HOLD_EVERY_S. On that day, 3,029 jobs, what ran at a
# random moment had ended within 15 minutes nine times in ten, and after 5 in the middle.
HOLD_S, HOLD_EMPTY_S, HOLD_EVERY_S = (float(os.environ.get(f'NEXUS_{name}_S') or s) for name, s in (('HOLD', 900), ('HOLD_EMPTY', 180), ('HOLD_EVERY', 3600)))
ALONE_MOST = int(os.environ.get('NEXUS_ALONE_MOST') or 1)  # captures and runs a night with --alone (the coordinator, 24 December 2026)
HEAD_START_S = 1800  # how much later than another job an accepted one may come and still go first
# A job that has waited so long counts as accepted, and then goes right behind those marked `next`, whoever sent it: on 24 December 2026 the
# jobs of five issues that nobody had listed fell back all morning, until their builders asked by hand (#1066).
AGED_ACCEPT_S, AGED_NEXT_S = 90 * 60, 3 * 3600
# The gate. No new job starts while more than BUSY_LIMIT cores are busy (three quarters of them: 24 of Nexus's 32)
# or while the one-minute load is above LOAD_LIMIT (twice the cores: 64). What is running finishes; a release waits
# like the rest. Processors first and the load only as a backstop, because the load is not ours to drive: on
# 24 December 2026 it read 73 to 92 while 13.5 of the 32 cores worked and 63 of the 100 ready threads belonged
# to other people, so a gate on the load alone would have parked the whole line behind a number we do not make.
BUSY_LIMIT = float(os.environ.get('NEXUS_BUSY_LIMIT') or 0.75 * os.cpu_count())
LOAD_LIMIT = float(os.environ.get('NEXUS_LOAD_LIMIT') or 2 * os.cpu_count())
# How long a release's suite waits at the gate (#1050). One named with `release` starts then anyway, on four or eight
# workers at low priority: the coordinator's ruling of 24 December 2026, for that suite and for nothing else. For one
# that was not named, `wait` ends then with the reason, so that somebody decides.
RELEASE_WAITS_S = float(os.environ.get('NEXUS_RELEASE_WAITS_S') or 900)
# While the suite of a release branch runs, nothing starts beside it but what has the release's priority (rank 0: its
# suite and checks, what its operator marked `first`, the urgent branches); what runs already finishes. On 27 December
# 2026 such a suite took 8 minutes alone and 20 to 22 beside five or six other jobs, and two in a row failed on tests
# that wait one second for something. For so long at most, then the line moves again. 0 is off.
RELEASE_QUIET_S = float(os.environ.get('NEXUS_RELEASE_QUIET_S') or 900)
TIDY_EVERY_S = float(os.environ.get('NEXUS_TIDY_EVERY_S') or 1800)  # how often nexus-tidy.py cleans and measures our home folder
TIDY_AFTER_S, TIDY_SHORT_S = 60, 300  # it cleans after each job too, but not oftener than this, and while the disk is short it measures as often as that
TIDY_LIMIT_S = 1800  # one that is still at it then hangs: it is ended, and the next one goes on
GATE = ROOT / 'gate'  # what holds the line now and since when, written by the worker for `list`
EMPTIES = ROOT / 'empties'  # the same for a job that is to run alone and waits for the others to end
HELD = ROOT / 'held'  # written when a night cost run begins to hold the line, so that a new worker keeps to HOLD_EVERY_S too
# Longer than the scripts' own limits, which stop the work itself; this one also covers a wait for a slot.
LIMIT_S = {'suite': 2 * 3600, 'capture': 2 * 3600, 'film': 3 * 3600, 'cost': 3 * 3600, 'rest': 2 * 3600, 'run': 2 * 3600}


# A job's name and its id become folder and file names, here and on a Mac that is not ours: one plain name, never `..`,
# `/` or a path. The worker on the M5 deletes ~/mira-out/<name> when it is done, and `..` would be the home folder (#1066).
PLAIN = re.compile(r'[A-Za-z0-9][A-Za-z0-9._~-]{0,119}')


def is_folder_name(name):
    """Whether ~/mira-out/<name> is one plain folder right inside it, and not a link to somewhere else."""
    out = HOME / 'mira-out'
    return bool(PLAIN.fullmatch(name)) and (out / name).resolve() == out.resolve() / name


def put(path, job):
    draft = path.with_name(f'.{path.name}.{os.getpid()}')
    draft.write_text(json.dumps(job, indent=1))
    os.replace(draft, path)


def jobs(folder):
    found = []
    for p in folder.glob('*.json'):
        try:
            found.append(json.loads(p.read_text()))
        except FileNotFoundError:
            pass  # it moved on while we were looking
    return sorted(found, key=lambda j: j.get('added', 0))


def ended(seconds):
    """The jobs that ended in the last so many seconds, oldest in the line first. By when they ended and not the last few
    hundred by when they were added: on 24 December 2026 two jobs that had waited four hours were not among those (#1038)."""
    since, found = time.time() - seconds, []
    for p in DONE.glob('*.json'):
        try:
            if p.stat().st_mtime >= since:  # a record is written when its job ends, so the others need not be read
                found.append(json.loads(p.read_text()))
        except FileNotFoundError:
            pass
    return sorted((j for j in found if j.get('finished', 0) >= since), key=lambda j: j['added'])


def git(*args):
    """What git prints, or '' when it fails. A file it shows can be in any encoding."""
    r = subprocess.run(['git', '-C', str(HOME / 'mira'), *args], capture_output=True, text=True, errors='replace')
    return r.stdout.strip() if r.returncode == 0 else ''


def known(commit):
    return git('rev-parse', '-q', '--verify', commit + '^{commit}') or sys.exit(f'{commit} is not on Nexus: ship it first (nexus-ship.sh on the host, then nexus-fetch.sh here)')


def describe(job):
    """Which branch and issue a job is for: the number in its name, else the branch its commit is the tip of."""
    kind, args = job['type'], job['args']
    job.pop('bundled', None)  # it may have been pushed since the job was first described
    refs = [r.removeprefix('origin/') for r in git('for-each-ref', '--points-at', args[0], '--format=%(refname:short)', 'refs/remotes').split()]
    refs.sort(key=lambda r: not r.startswith('release/'))
    if not refs:  # no tip of GitHub's: a bundle brings a thread's own branches, and none of those makes a release
        refs = [r for r in git('for-each-ref', '--points-at', args[0], '--format=%(refname:lstrip=2)', 'refs/heads').split() if not re.match(r'release/|(main|master)$', r)]
        if refs:
            job['bundled'] = True
    job['branch'] = refs[0] if refs else None
    name = args[2] if kind == 'cost' else args[1] if kind in ('capture', 'film', 'run') else ''
    job['name'] = name
    said = re.sub(r'(?<![0-9a-z])[0-9a-f]{7,40}(?![0-9a-z])', '', name)  # a commit in a name is no issue: 8392bd6ee was read as #8392
    numbers = re.findall(r'(?<!\d)\d{3,4}(?!\d)', '' if re.match(r'\d{4}-\d{6}-', name) else said) or re.findall(r'(?<!\d)\d{3,4}(?!\d)', job['branch'] or '')
    job['issues'] = numbers
    return job


def rank(job, accept):
    """Where a job stands: (class, ..., time), smallest first, and the word for it. An accepted issue is a head start
    of HEAD_START_S and not a class of its own, so a job is never overtaken by one that came later than that."""
    if job.get('first') or job.get('branch') in listed('urgent') and not job.get('bundled') or (job['type'] in ('suite', 'rest') and re.match(r'release/', job.get('branch') or '')):
        return (0, job['added']), 'release'
    if waits_for_night(job):
        if night_left() and job.get('aside_since', 0) >= night_hours()[0]:
            return (3, job['added']), 'stood aside tonight and would not end in time any more: it ends UNMEASURED with the night'
        return (3, job['added']), 'waits for midnight' if not night_left() else 'waits for the next midnight, its limit would pass the end of this night'
    if for_night(job):  # the night is theirs: before what is marked `next` or has waited long, and first those that need the box empty
        return (1, 0 if alone(job) else 1, job['added']), 'next, at night'
    waited = time.time() - job['added']
    # A mark goes ahead of age. When both were one class with the oldest first, every suite older than a marked one grew
    # past three hours before its turn: one marked at 3:20 PM on 24 December 2026 fell from place 5 to 13 in two hours.
    if job.get('next'):
        return (1, 2, job['added']), 'next'
    if waited > AGED_NEXT_S:
        return (1, 3, job['added']), 'next by age'
    is_listed = {job['id'], *job.get('issues', ())} & accept
    if is_listed or waited > AGED_ACCEPT_S:
        return (2, job['added']), 'to accept' if is_listed else 'to accept by age'
    # 'in turn', not 'later': it is no hold. The job runs when its turn comes, and only counts as HEAD_START_S
    # younger than it is. The word was 'later' until 24 December 2026 and was read as 'waits to be lifted'.
    return (2, job['added'] + HEAD_START_S), 'in turn'


def alone(job):
    """Whether no other job of ours may run beside it: a frame cost run, or another measurement added with --alone."""
    return job['type'] == 'cost' or bool(job.get('alone'))


def operators(job):
    """Whether it is one of the release operator's, which no rule about the night holds."""
    return bool(job.get('first') or job.get('by') and job['by'] in listed('operator'))


def for_night(job):
    """Whether this is a long measurement: added with --night, or one by its kind, its limit and what it says of itself.
    The release operator's jobs are not held, whatever they are."""
    if NIGHT == 'off' or job['type'] in ('suite', 'rest') or operators(job):
        return False
    return bool(job.get('night') or alone(job) or asks(job) > LONG_S and (job['type'] == 'film' or MEASURES.search(f"{job.get('name', '')} {job['args'][-1]}")))


def night_hours():
    """When the night of today begins and ends, in epoch seconds."""
    first, last = map(float, NIGHT.split('-')) if NIGHT != 'off' else (0, 0)
    midnight = datetime.now(NIGHT_ZONE).replace(hour=0, minute=0, second=0, microsecond=0)
    return tuple((midnight + timedelta(hours=h)).timestamp() for h in (first, last))


def night_left():
    """How many seconds of the night are left, 0 by day."""
    (start, end), now = night_hours(), time.time()
    return max(0, end - now) if start <= now else 0


def waits_for_night(job):
    """Held until midnight, and through a night in which its limit would no longer end."""
    return for_night(job) and night_left() < (MINUTES['cost'] * 60 if job['type'] == 'cost' else asks(job))


def listed(name):
    try:
        return set((ROOT / name).read_text().split())
    except FileNotFoundError:
        return set()


def waiting_job(jid):
    """The job of this id while it waits. It may start or end at any moment, so one that is gone is said and is no traceback."""
    try:
        return json.loads((WAITING / f'{jid}.json').read_text())
    except FileNotFoundError:
        state = next((said for d, said in ((RUNNING, 'is running already'), (DONE, 'has ended already')) if (d / f'{jid}.json').exists()), None)
        sys.exit(f'{jid} {state}, so nothing was changed' if state else f'no job {jid}')


def change(jid, without=(), **more):
    """Write something into the record of a job that waits, and only while it waits. It is taken out of the line for
    that moment: written over in place, a job that starts just then would be in the line again and run a second time.
    False when it has started or ended already."""
    try:
        os.rename(WAITING / f'{jid}.json', RUNNING / f'{jid}.json')
    except FileNotFoundError:
        return False
    job = json.loads((RUNNING / f'{jid}.json').read_text())
    wait_again({**{k: v for k, v in job.items() if k not in without}, **more})
    return True


def writes_to(job):
    """The folder in ~/mira-out that a job writes, or None. A before and after pair is easily queued under one name, and two that ran side by side
    left two equal archives of which nobody could say what showed which commit (join-night-863, 25 December 2026). In lower case, because `Pair` and
    `pair` are one folder on a disk that takes no notice of case."""
    return (job.get('name') or '').lower() or None if job.get('type') in ('capture', 'film', 'run', 'cost') else None


def folders_in_use(but=None):
    """The folders that running jobs write, here or on another Mac, except that of the job `but`: {folder: the job}."""
    return {writes_to(j): j.get('id') for j in jobs(RUNNING) if j.get('id') != but and writes_to(j)}


def taken(job, on='here'):
    """Take a waiting job out of the line to start it, here or `away`. Its record is read again: somebody may have changed
    it since the worker read the line, and the older one must not be written over that. False when it is gone, or when it
    says by now that it must not start in this place, at this hour or beside another. Then it stands in the line as before."""
    try:
        os.rename(WAITING / f"{job['id']}.json", RUNNING / f"{job['id']}.json")
    except FileNotFoundError:
        return False
    now, was = json.loads((RUNNING / f"{job['id']}.json").read_text()), alone(job)
    job.clear()
    job.update(now)
    if job.get('away' if on == 'here' else 'here') or waits_for_night(job) or alone(job) and not was or writes_to(job) in folders_in_use(but=job['id']):
        wait_again(job)
        return False
    return True


def wait_again(job):
    """Put a job from running back in the line, in one step: the record is written where it is and then moved. Written
    to the line first, it could start before the old record was deleted, and lose the new one."""
    put(RUNNING / f"{job['id']}.json", job)
    os.rename(RUNNING / f"{job['id']}.json", WAITING / f"{job['id']}.json")


def sessions():
    """The ssh sessions of our account, and for each process of ours that runs under one: (that session, its command)."""
    table, ours, under = {}, set(), {}
    for line in subprocess.run(['ps', '-axww', '-o', 'pid=,ppid=,uid=,command='], capture_output=True, text=True).stdout.splitlines():
        pid, parent, uid, command = (line.split(None, 3) + [''])[:4]
        if int(uid) == os.getuid():
            table[int(pid)] = (int(parent), command)
            if re.match(r'(\S*/)?sshd', command):
                ours.add(int(pid))
    for pid, (parent, command) in table.items():
        while parent in table and parent not in ours:
            parent = table[parent][0]
        if parent in ours and pid not in ours:
            under[pid] = (parent, command)
    return ours, under


def one_connection(ids):
    """The ssh session this wait hangs on, or None. A second one for the same thread is refused: on 24 December 2026 our
    waits held 36 of the 37 sessions on Nexus, one for each job, and nobody else could log in (#1066)."""
    ours, under = sessions()
    mine = under.get(os.getpid(), (None,))[0]
    if not mine:
        return None
    def threads(some):
        found = (json.loads(f.read_text()).get('by') for i in some for d in (WAITING, RUNNING, DONE) for f in [d / f'{i}.json'] if f.exists())
        return {by for by in found if by}
    for session, command in under.values():
        said = re.search(r'nexus-queue\.py"? wait ([^;|&>]*)', command)
        other = said and [w for w in said[1].split() if PLAIN.fullmatch(w)]
        if session != mine and other and threads(ids) & threads(other):
            print(f'REFUSED: this thread already waits for {" ".join(other)} over another connection (session {session}). One connection for each thread:\n'
                  f'end that one, by its own process id, and wait for all of them at once: python3 ~/mira-runner/nexus-queue.py wait {" ".join(dict.fromkeys(other + ids))}')
            sys.exit(4)
    if len(ours) > SESSIONS:
        print(f'REFUSED: our account holds {len(ours)} ssh sessions here, and other people need to log in too. Wait without one, with this same command under node_exec.')
        sys.exit(4)
    return mine


def wait(ids):
    """Returns when the first of these jobs is done."""
    asked = looked = time.time()
    session = one_connection(ids)
    while not any((DONE / f'{i}.json').exists() for i in ids):
        for i in ids:
            if not any((d / f'{i}.json').exists() for d in (WAITING, RUNNING, DONE)):
                sys.exit(f'no job {i}')
            if time.time() - asked > RELEASE_WAITS_S:
                say_release_waits(i)
        if session and time.time() - looked > SESSION_LOOK_S:
            looked = time.time()
            try:
                os.kill(session, 0)
            except ProcessLookupError:
                sys.exit('the connection of this wait is gone, so nobody hears it')
        time.sleep(2)
    done = [i for i in ids if (DONE / f'{i}.json').exists()]
    for i in done:
        if len(ids) > 1:
            print(f'== {i}')
        print((RESULTS / f'{i}.txt').read_text(), end='')
    if len(done) < len(ids):
        print(f'STILL TO COME, go on with: python3 ~/mira-runner/nexus-queue.py wait {" ".join(i for i in ids if i not in done)}')


def in_order():
    accept = listed('accept')
    ours = [j for j in jobs(WAITING) if 'type' in j]
    return sorted(ours, key=lambda j: rank(j, accept)[0]), accept


def kind_of(kind, args):
    return 'film' if kind == 'capture' and re.search(r'cinema|clip|recordVideo', args[-1], re.I) else kind


def take_place(job, old):
    """Give a new job the time that the one it replaces has waited since that one was itself added (`own`). What a job took
    over it cannot pass on, so a tip that is pushed ten times is never older in the line than its last push but one. A mark
    never goes along: it was given for one job."""
    job.setdefault('own', job['added'])
    job['added'] = min(job['added'], old.get('own', old['added']))


FOLLOWS = 5  # so many scripts of our home folder deep; what one of the commit names is not followed
CD = r'\b(?:cd|pushd)\s+((?:(?:~|\$HOME|\$\{HOME\})(?![\w-])|/)[\w./-]*)'


def reads(job):
    """The command, the scripts and lists that it names, at home, sent along or in its commit, and what those of our home folder name in turn. And
    which scripts right in the queue's folder are among them."""
    commit, seen, texts, opened = job['args'][0], set(), [], set()
    todo = [(' '.join(map(str, job['args'][1:])), 0, '')]
    while todo and len(seen) < 120:  # a name in a script of ours counts for the commit and for its folder
        text, deep, folder = todo.pop(0)
        texts.append(text)
        bare = re.sub(r'["\'`]', '', text)  # "$HOME"/lists/a.sh is the same file
        if folder:  # a script that names its own folder
            bare = re.sub(r'(?:\$\()?dirname (?:-- )?\$(?:0|\{0\}|BASH_SOURCE|\{BASH_SOURCE(?:\[0\])?\})\)?|\$\{0%/\*\}', lambda _: folder, bare)
        gone_to = re.findall(CD, bare)  # before the next line takes a `cd` away
        bare = re.sub(r'\$\(cd (\S+) && pwd(?: -P)?\)', r'\1', bare)
        if folder:  # $HERE/any.mjs in it: the variable is as a rule one of the folders below
            bare = re.sub(r'\$(?!HOME\b|\{HOME\})(?:\w+|\{\w+\})/', '', bare)
        # A script that imports './any.mjs' means the one beside it, so its own folder always counts.
        beside = [folder] * bool(folder) + [re.sub(r'^(~|\$HOME|\$\{HOME\})', lambda _: str(HOME), f).rstrip('/') for f in gone_to + re.findall(CD, bare)]
        names = re.findall(r'(?:~|\$HOME|\$\{HOME\})?[\w./-]+\.(?:sh|[mc]?js|m?ts|py|jsonl?|txt|list|[ct]sv)\b', bare) if deep < FOLLOWS else []
        for name in dict.fromkeys(n for name in names for n in [name, *(f'{f}/{name}' for f in beside if name[0] not in '~$/')]):
            path = re.sub(r'^(~|\$HOME|\$\{HOME\})(?=/)', str(HOME), name)
            path = os.path.normpath(path) if path.startswith('/') else path
            if path in seen or path.startswith(f'{RUNNER}/') or path.startswith(f'{ROOT}/') and not re.fullmatch(nexus_keep.SCRIPT, path[len(f'{ROOT}/'):]):
                continue
            seen.add(path)
            try:
                if not path.startswith('/'):
                    todo.append((git('show', f'{commit}:{os.path.normpath(path)}'), FOLLOWS, ''))
                elif os.path.isfile(path) and os.path.getsize(path) < 4 << 20:
                    todo.append((Path(path).read_text(errors='replace'), deep + 1, os.path.dirname(path)))
                    if path.startswith(f'{ROOT}/'):
                        opened.add(path[len(f'{ROOT}/'):])
            except (OSError, ValueError):
                pass
    return '\n'.join([*texts, *(text for text, *_ in todo)]), opened


def needs_of(job, said):
    """The results that must stay whole until this job has ended: those it was added with, and every id that it names somewhere. It ends
    the command when one of them is not there, or when the job may read any and says of none."""
    text, opened = reads(job)
    there, comes = lambda i: (RESULTS / f'{i}.tgz').exists(), lambda i: any((d / f'{i}.json').exists() for d in (WAITING, RUNNING))
    named = {i for i in re.findall(nexus_keep.RESULT, text) if there(i) or comes(i) or (RESULTS / f'{i}{nexus_keep.THIN}').exists()}
    how = 'Say which results it unpacks, or none: add --needs <id>[,<id>...] ... or add --needs none ...'
    if said is None and nexus_keep.may_read_any(text, opened):
        sys.exit("this job or a script of it speaks of the queue's own folder and not only of results that it names in full, so it may read any old one, and those lose their pictures "
                 f"after a while. Nothing was added. {how}{' It names these itself, and they count in any case: ' + ' '.join(sorted(named)) if named else ''}")
    missing = set(re.findall(r'mira-queue/+results/+(' + nexus_keep.RESULT + ')', text)) - named if said is None else ()
    for i in sorted({*(said if said is not None else named), *missing}):
        if (RESULTS / f'{i}{nexus_keep.THIN}').exists() and not there(i):
            sys.exit(f'the pictures of {i} were removed, so nothing was added. The rest is in ~/mira-queue/results/{i}{nexus_keep.THIN}, and its first file says how to make them again. If the rest is enough, read that one and say --needs none')
        if not (there(i) or comes(i)):
            sys.exit(f'there is no result {i} and no job that will make it, so nothing was added. {how}')
    gone = [n for n in dict.fromkeys(re.findall(r'mira-out/([\w~-][\w.~-]*)', text)) if n != (job['args'] + [''])[1] and not (HOME / 'mira-out' / n).exists()]
    tidied = (ROOT / 'tidied.tsv').read_text(errors='replace') if gone and (ROOT / 'tidied.tsv').exists() else ''
    for n, tgz in ((n, line.split('\t')[4]) for n in gone[:5] for line in tidied.splitlines()[::-1] if line.split('\t')[1:2] == [n]):
        if not tgz.endswith('.tgz'):
            print(f'~/mira-out/{n} is gone, and no archive holds it: nobody had used it for two days. Whatever this job wants there has to be made again', file=sys.stderr)
            break
        thin = re.sub(r'\.tgz$', nexus_keep.THIN, tgz)
        print(f'~/mira-out/{n} is gone and its archive has lost its pictures. The rest is in ~/mira-queue/results/{thin}, and its first file says how to make them again' if (RESULTS / thin).exists() and not (RESULTS / tgz).exists() else
              f'~/mira-out/{n} is gone and its archive is {tgz}. Unpack it in the command itself: mkdir -p ~/mira-out/{n} && tar -xzf ~/mira-queue/results/{tgz} -C ~/mira-out/{n} --strip-components 1', file=sys.stderr)
        break
    say_what_went(text)
    return sorted({*(said or ()), *named} - {i for i in named if not there(i) and not comes(i)})


def say_what_went(text):
    """Tell whoever adds a job which of the things it names nexus-tidy.py has removed: it would fail when its turn comes."""
    named = {f'{a}/{n}' for a, n in re.findall(r'(?<![\w.-])(bundles|mira-in|npc-out|mira-tmp|mira-logs|mira-builds|mira-wt\.noindex)/([\w.~+@-]*\w)', text)}
    gone = {n for n in named if not (HOME / n).exists()}
    log = ROOT / 'tidied.tsv'
    for n in sorted(n for n in gone if n.startswith('mira-wt.noindex/')):  # no job makes one there for another, and while one is being removed no line says so yet
        print(f'~/{n} is not there. Make that checkout again, or this job fails', file=sys.stderr)
    gone = {n for n in gone if not n.startswith('mira-wt.noindex/')}
    for n in sorted(gone & {line.split('\t')[1] for line in log.read_text(errors='replace').splitlines() if line.count('\t') > 3} if gone and log.exists() else ()):
        print(f'~/{n} is gone: nobody had used it for a while, and nexus-tidy.py removed it. Put it there again, or this job fails', file=sys.stderr)


def is_quiet_slot(job):
    """Whether a job holds or waits for a quiet/exclusive or scheduled overnight slot."""
    if 'type' not in job:
        return False
    return alone(job) or bool(job.get('night')) or for_night(job) or waits_for_night(job)


def same_name_or_tag(job, old):
    """Whether two waiting jobs of the same kind and branch share the same job name or version-stripped tag.
    Distinct checks on the same branch and kind (different names/tags) never supersede each other."""
    old_name, new_name = old.get('name', ''), job.get('name', '')
    if old_name == new_name:
        return True
    if old['args'][0] == job['args'][0]:
        return False
    old_tag, new_tag = VERSION.sub('', old_name), VERSION.sub('', new_name)
    return bool(old_tag and old_tag == new_tag)


def can_supersede(job, old, keep_older=False, base=False):
    """Whether queueing `job` should auto-supersede unstarted waiting job `old` on matching (branch, kind, name/tag).
    Never drops distinct checks, --base baselines, quiet/scheduled slots, or jobs opted out with --keep-older.
    When git cannot verify or compare the two commits, keeps the older job."""
    if job.get('type') not in ('capture', 'film', 'run', 'suite') or old.get('type') != job['type']:
        return False
    if keep_older or base or old.get('keep_older') or is_base(old) or is_quiet_slot(old):
        return False
    if not job.get('branch') or old.get('branch') != job['branch'] or not one_owner(job, old):
        return False
    if not same_name_or_tag(job, old):
        return False
    old_commit, new_commit = old['args'][0], job['args'][0]
    if old_commit != new_commit:
        if not git('rev-parse', '-q', '--verify', old_commit + '^{commit}') or not git('rev-parse', '-q', '--verify', new_commit + '^{commit}'):
            return False
        cmp = subprocess.run(['git', '-C', str(HOME / 'mira'), 'merge-base', '--is-ancestor', new_commit, old_commit], capture_output=True)
        if cmp.returncode != 1:
            return False
    return True


def add(kind, args, by=None, base=False, here=False, away=False, night=False, lone=False, replaces=None, needs=None, keep_older=False):
    commits = 2 if kind == 'cost' else 1
    if kind not in SCRIPT or len(args) < commits:
        sys.exit(__doc__)
    if kind in ('capture', 'film', 'run') and ('--' not in args or args.index('--') != len(args) - 2):
        sys.exit("a capture, film or run ends with: -- '<one quoted command>'")
    name = args[1] if kind in ('capture', 'film', 'run') else args[2] if kind == 'cost' and len(args) > 2 and not args[2].startswith('--') else None
    if name is not None and not is_folder_name(name):
        sys.exit(f'{name!r} cannot be a name, so nothing was added: it becomes a folder, so letters, digits, dots, dashes and underscores only, a letter or digit first, and no link to somewhere else')
    if kind == 'suite' and len(args) != 1:
        sys.exit('a suite takes the commit and nothing else')
    if (night or lone) and kind in ('suite', 'rest'):
        sys.exit(f"{'--night' if night else '--alone'} is for a long measurement and not for a {kind}, so nothing was added")
    options = args[:args.index('--')] if '--' in args else args
    for limit in [b for a, b in zip(options, options[1:]) if a == '--limit']:
        if not re.fullmatch(r'\d+(\.\d+)?', limit) or not 0 < float(limit) <= ASKS_MOST_S:
            sys.exit(f'--limit {limit} cannot be, so nothing was added: it is in seconds, and {ASKS_MOST_S} (three hours) is the most')
    for script in [b for a, b in zip(args, args[1:]) if a == '--with' and b.endswith(('.mjs', '.js', '.cjs'))]:
        node = next(iter(sorted((HOME / 'toolchains').glob('node-*/bin/node'))), None)
        bad = node and subprocess.run([str(node), '--check', script], capture_output=True, text=True)
        if bad and bad.returncode:  # a typo costs a second here and a slot later
            sys.exit(f'{script} does not parse, so nothing was added:\n{bad.stderr[:600]}')
    args = [known(a) for a in args[:commits]] + args[commits:]
    kind = kind_of(kind, args)
    if kind == 'cost' and (len(args) == 2 or args[2].startswith('--')):
        args.insert(2, 'pending')  # the output folder is named after the job
    jid = time.strftime('%m%d-%H%M%S') + f'-{kind}-{args[0][:9]}'
    n = 1
    while any((d / f'{jid}.json').exists() for d in (WAITING, RUNNING, DONE)):
        n += 1
        jid = re.sub(r'(~\d+)?$', f'~{n}', jid, count=1)
    job = describe({'id': jid, 'kind': 'v2', 'type': kind, 'args': args, 'added': time.time(), 'by': by, **({'base': True} if base else {}), **({'here': True} if here else {}), **({'away': True} if away else {}), **({'night': True} if night else {}), **({'alone': True} if lone else {}), **({'keep_older': True} if keep_older else {})})
    job['needs'] = needs_of(job, needs)
    if away and (here or not may_be_lent(job)):
        sys.exit('--away is for one capture that another Mac can make, so nothing was added. It cannot go with --here, with something that measures time, or with a path that only this machine has')
    if replaces:
        old = waiting_job(replaces)
        if not by or old.get('by') != by or old['type'] != kind or lane(old) != lane(job):
            sys.exit(f"{replaces} is a {old['type']} of {lane(old)}, added {'by ' + old['by'] if old.get('by') else 'without --by'}. A job replaces only one of its own thread, issue and kind, so nothing was added")
        take_place(job, old)
    if lone and kind != 'cost' and not operators(job):
        tonight = night_hours()[0] if night_left() else time.time()
        others = [j for d in (WAITING, RUNNING) for j in jobs(d) if not (j['id'] == replaces or d == WAITING and (j.get('type'), j.get('name')) == (kind, job['name']) and j['args'] == args)]
        others = [j for j in others + [j for j in ended(DAY_S / 2) if j.get('started', 0) >= tonight] if j.get('alone') and j['type'] != 'cost' and not operators(j)]
        if len(others) >= ALONE_MOST:
            sys.exit(f"{others[0]['id']} has the place of this night, and there is one job a night with --alone, so nothing was added. It can go in with --night, beside other jobs, or with --alone once this night has ended, or the coordinator allows one more: then add it with NEXUS_ALONE_MOST={len(others) + 1} in front")
    older = []  # withdrawn below, as the one it `replaces`: once nothing can refuse the new job any more
    for old in jobs(WAITING):
        if old['id'] == replaces and old['args'] != args:
            continue
        if old.get('type') == kind and old.get('name', '') == job['name'] and old['args'] == args:
            more = {word: True for word, on in (('here', here), ('away', away), ('night', night), ('alone', lone), ('keep_older', keep_older)) if on and not old.get(word)}
            said = f", from now on with --{next(iter(more)).replace('_', '-')}" if more else ''
            if by in listed('operator') and old.get('by') not in listed('operator') and not old.get('fresh'):
                more['fresh'] = True  # the release will read this one, whoever added it: no kept checkout
            # Where it may be made is news about the same job, unless it starts at this very moment.
            waits = not more or change(old['id'], without=('here', 'away') if here or away else (), **more)
            if more.get('fresh') and not waits:
                continue  # it started just now, in whatever checkout it got: the release gets one of its own
            print(f"the same job {'is waiting' if waits else 'has started'} already: {old['id']}{said if waits else ''}", file=sys.stderr)
            return print(old['id'])
        if can_supersede(job, old, keep_older=keep_older, base=base):
            older.append(old)
    # The cap. A short run does not count and is not refused: the fast lane takes it past the captures anyway.
    if (job['issues'] or job['branch']) and not may_be_fast(job) and rank(job, set())[1] != 'release':
        same = [j for j in jobs(WAITING) if 'type' in j and lane(j) == lane(job) and j['id'] not in (replaces, *(o['id'] for o in older)) and not may_be_fast(j) and waits_for_night(j) == waits_for_night(job)]
        busy = [j for j in jobs(RUNNING) if 'type' in j and lane(j) == lane(job) and not may_be_fast(j)]
        mine = [j for j in same if j.get('by') == by]
        full = None
        if len({by, *(j.get('by') for j in same + busy)}) == 1:
            if len(same) >= MOST_WAITING:
                full = same, f'{lane(job)} has {len(same)} jobs waiting and {MOST_WAITING} is the most'
        elif len(mine) >= MOST_PER_THREAD:
            full = mine, f"{'this thread' if by else 'jobs added without --by <thread id>'} has {len(mine)} jobs of {lane(job)} waiting and {MOST_PER_THREAD} is the most for each thread while several work on it"
        elif len(same) >= MOST_SHARED:
            full = same, f'{lane(job)} has {len(same)} jobs waiting from all its threads and {MOST_SHARED} is the most'
        if full:
            sys.exit(f"{full[1]}, so nothing was added:\n"
                     + '\n'.join(f"  {j['id']}  {j.get('name', '')}" for j in full[0])
                     + "\nPut several captures into one job: one worktree and one server serve them all, as in\n"
                     + f"  add capture <commit> <name> --limit 1800 -- 'node tools/a.mjs && node tools/b.mjs'\n"
                     + 'or withdraw one of your own that is no longer needed with: drop <id>')
    if kind == 'cost' and args[2] == 'pending':
        args[2] = jid
    if kind == 'run' and not may_be_fast(job):
        print(f'this run asks for {asks(job):.0f} s, so it waits in the ordinary line. With --limit {FAST_ASKS_S} or less it could take the fast lane' if asks(job) > FAST_ASKS_S
              else f'{several(job)} starts several programs side by side, so this run waits in the ordinary line. With && between them and no lone & it could take the fast lane', file=sys.stderr)
    twin = next((j['id'] for d in (RUNNING, WAITING) for j in jobs(d) if writes_to(job) and writes_to(j) == writes_to(job) and not alone(j) and j['id'] not in (replaces, *(o['id'] for o in older))), None)
    if twin and not alone(job):  # nothing runs beside a job that runs alone, whatever the two are called
        print(f"{twin} writes ~/mira-out/{job['name']} too, so the two run one after the other. Compare their archives, ~/mira-queue/results/<id>.tgz, and not that folder. A name for each, such as {job['name']}-before, lets them run together", file=sys.stderr)
    if waits_for_night(job):
        why = '' if night or alone(job) else f' (it asks for {asks(job):.0f} s; {LONG_S} or less runs by day and is stopped there)'
        print(f'a long measurement, so it is held until midnight and starts before 7:00{why}. No mark lifts that. If the branch moves on before then it is skipped as stale: add it again, or add it with --base', file=sys.stderr)
    if away:
        print('this capture waits for another Mac and never starts here. ' + (' '.join(f"{h.upper()}: {note_of(h).get('say') or 'ready'}" for h in hosts() if time.time() - note_of(h).get('seen', 0) < 180) or 'None is taking jobs now'), file=sys.stderr)
    if replaces:
        old = waiting_job(replaces)
        try:
            os.rename(WAITING / f'{replaces}.json', RUNNING / f'{replaces}.json')
        except FileNotFoundError:
            sys.exit(f'{replaces} has just started, so nothing was added')
        finish(old, None, 'replaced', f'NEXUS REPLACED {replaces} by {jid}', by)
        print(f"replaces {replaces} and counts as waiting since {time.strftime('%H:%M', time.localtime(job['added']))}", file=sys.stderr)
    for old in older:
        try:
            os.rename(WAITING / f"{old['id']}.json", RUNNING / f"{old['id']}.json")
        except FileNotFoundError:
            continue  # it has just started
        take_place(job, old)
        finish(old, None, 'replaced', f"NEXUS REPLACED {old['id']} by the newer {jid}", by)
        mark = next((m for m in ('first', 'next') if old.get(m)), None)
        print(f"replaces the older waiting {old['id']} and counts as waiting since {time.strftime('%H:%M', time.localtime(job['added']))}{f'. Its mark `{mark}` does not go along: ask the coordinator' if mark else ''}", file=sys.stderr)
    # A job skipped as stale gives its place to the same job on a newer commit, once. Otherwise a builder who pushes
    # more often than the line is long would start at the back every time and never see a picture.
    for old in ended(KEEPS_PLACE_S):
        if old.get('rc') == 'stale' and not old.get('kept') and old['type'] == kind and lane(old) == lane(job) and one_owner(old, job) \
                and VERSION.sub('', old.get('name') or '') == VERSION.sub('', job['name']):
            take_place(job, old)
            put(DONE / f"{old['id']}.json", {**old, 'kept': jid})
            print(f"keeps the place of {old['id']}, which was skipped as stale", file=sys.stderr)
            break
    put(WAITING / f'{jid}.json', job)
    short = nexus_space.stops([slot_kind(j) for j in jobs(RUNNING) if 'type' in j])
    if short:
        print(f'it waits like all the others until that is over: {short}', file=sys.stderr)
    print(jid)


def last_line(j):
    log = RESULTS / f"{j['id']}.txt"
    lines = log.read_text(errors='replace').strip().splitlines() if log.exists() else []
    last = [l for l in lines if l.startswith('NEXUS ')][-1:] or lines[-2:-1]
    return last[0][:150] if last else ''


def who_marked(j):
    mark = j.get('next') and j.get('marked')
    return f", marked {time.strftime('%H:%M', time.localtime(mark['at']))} by {mark['by'][:8]}" if mark else ''


def show():
    order, accept = in_order()
    for j in jobs(DONE)[-40:]:
        print(f"done     {j['id']}  rc={j.get('rc')}  {last_line(j)}")
    for j in jobs(RUNNING):
        print(f"running  {j['id']}  {j.get('name', '')}  {(time.time() - j['started']) / 60:.0f} min{', fast lane' if j.get('fast') else ''}{', on the ' + j['host'].upper() if j.get('host') else ''}" if 'started' in j else f"running  {j['id']}")
    written = folders_in_use()
    for i, j in enumerate(order, 1):
        print(f"waiting  {j['id']}  {i}. {rank(j, accept)[1]}{who_marked(j)}{f', after {written[writes_to(j)]}, same folder' if writes_to(j) in written else ''}{', alone' if alone(j) else ''}{', only on another Mac' if j.get('away') else ''}{', aside since ' + time.strftime('%H:%M', time.localtime(j['aside_since'])) if j.get('aside_since') else ''}  {j.get('name', '') or j.get('branch') or ''}")
    held = sum(map(waits_for_night, order))
    left, ours = ({k: sum(j['type'] == k for j in some) for k in MOST} for some in (order, [j for j in order if not j.get('away') and not waits_for_night(j)]))
    minutes = max([ours[k] * MINUTES[k] / MOST[k] for k in ('suite', 'capture', 'film', 'run', 'rest')]) + ours['cost'] * MINUTES['cost'] if order else 0
    print(f"{len(order)} waiting ({', '.join(f'{n} {k}' for k, n in left.items() if n)}), about {minutes:.0f} minutes if other people leave us the room" + (f'. {held} of them wait for midnight' if held else ''))
    short = [j for j in order if may_be_fast(j)]
    print(f"fast lane: {sum(bool(j.get('fast')) for j in jobs(RUNNING))} of {FAST_SLOTS} running, {len(short)} waiting" + (f", the oldest for {(time.time() - min(j['added'] for j in short)) / 60:.0f} minutes" if short else '') + '. It does not wait for busy cores, but for the load, the disk and a release suite')
    for host in hosts():
        note, able, runs = note_of(host), sum(may_be_lent(j) and not waits_for_night(j) for j in order), sum(may_be_lent(j, 'run') for j in order)
        ago = time.time() - note.get('seen', 0)
        print(f"{host.upper()}: {'CLOSED, it gets no new job. ' if host in listed('closed') else ''}" + (note.get('say') or 'ready' if ago < 180 else f'no word for {ago / 60:.0f} minutes') + f", {able} of the waiting captures and {runs} of the short runs could go there")
    try:
        gate = json.loads(GATE.read_text())
        if time.time() - gate['seen'] < 60:  # an older one was left by a worker that is gone
            print(f"held since {time.strftime('%H:%M', time.localtime(gate['since']))}: {gate['why']}. No new job starts until that clears{passes(gate['by'])}; what is running finishes{by_hand(gate['by'])}")
    except (OSError, ValueError, KeyError):
        pass
    disk = nexus_space.stops([slot_kind(j) for j in jobs(RUNNING) if 'type' in j])
    if disk:
        print(f'no job starts in any lane without `{nexus_space.way_past(disk)}`: {disk}. Say `space` for more')
    try:
        nexus_keep.kept()
    except (OSError, ValueError, KeyError) as e:
        print(f'nothing is cleaned, because the list of what threads keep is missing or not whole: {type(e).__name__} {e}')
    try:
        empties = json.loads(EMPTIES.read_text())
        if time.time() - empties['seen'] < 10:
            print(f"held since {time.strftime('%H:%M', time.localtime(empties['since']))} for {empties['id']}, which runs alone: nothing else starts, and {empties['running']} running finish")
    except (OSError, ValueError, KeyError):
        pass


# A commit in a capture's name, and a second version of the same capture: `ice-f84ff95a9`, `ice-v2`.
VERSION = re.compile(r'[-_](?:[0-9a-f]{7,40}|(?:v|r|try)\d+)(?=[-_]|$)')
BASE = re.compile(r'(?:^|[-_])(?:before|base|baseline|old|prev|previous)(?=[-_\d]|$)', re.I)


def one_owner(a, b):
    """Whether one of two jobs may stand for the other. The name of a branch that came in a bundle is only its thread's own:
    two threads may both have one called `work`, and one that merges another's work does not run the other's suite."""
    return bool(a.get('by') and a['by'] == b.get('by')) or not (a.get('bundled') or b.get('bundled'))


def lane(j):
    return '#' + j['issues'][0] if j.get('issues') else j.get('branch') or '(no issue or branch)'


def is_base(j):
    """An older commit on purpose, the "before" of a comparison: queued with --base, or its name says so."""
    return bool(j.get('base') or BASE.search(j.get('name') or ''))


def verdict(j, tip_of, tips, others):
    """What the commit of a waiting job says about it, as (word, why), or None when it is the tip of a branch.
    The worker skips a job that is `stale` when it reaches the front; the other words are only for `stale`'s list."""
    def behind(a, b):  # a is an older commit on the way to b
        return a != b and subprocess.run(['git', '-C', str(HOME / 'mira'), 'merge-base', '--is-ancestor', a, b], capture_output=True).returncode == 0

    c, tip = j['args'][0], None if j.get('bundled') else tip_of.get(j.get('branch'))
    if j['type'] == 'cost' or c in tips:
        return None  # a cost run names two commits and one of them is a base by design
    if is_base(j):
        return 'base', 'the base of a comparison, by its name or by --base'
    if tip and not git('rev-parse', '-q', '--verify', tip + '^{commit}'):
        return 'stale?', f"{j['branch']} has moved to {tip[:9]}, which is not on Nexus"
    if tip and behind(c, tip):
        many = git('rev-list', '--count', c + '..' + tip)
        if re.match(r'release/|main$', j['branch']):  # nobody builds there, so this is the "before" of a comparison
            return 'base?', f"{many} commits behind {j['branch']}: the base of a comparison?"
        theirs = re.findall(r'(?<!\d)\d{3,4}(?!\d)', j['branch'])
        if theirs and j.get('issues') and not set(theirs) & set(j['issues']):  # what #1044 sees on another issue's branch
            return 'base?', f"{many} commits behind {j['branch']}, a branch of another issue"
        return 'stale', f"{j['branch']} has moved on by {many} commit{'' if many == '1' else 's'}, to {tip[:9]}"
    if tip and behind(tip, c):
        return 'ahead', f"ahead of {j['branch']}: not pushed yet"
    called = VERSION.sub('', j.get('name') or '')
    newer = [o for o in others if o['added'] > j['added'] + 60 and o.get('type') == j['type'] and lane(o) == lane(j) and one_owner(o, j)
             and VERSION.sub('', o.get('name') or '') == called and behind(c, o['args'][0])]
    if newer:
        return 'stale', f"the newer {newer[-1]['id']} does the same on a later commit, {newer[-1]['args'][0][:9]}"
    inside = git('for-each-ref', '--contains', c, '--count=1', '--format=%(refname:short)', 'refs/remotes').removeprefix('origin/')
    return ('base?', f'an older commit of {inside}: the base of a comparison?') if inside else ('unpushed', 'on no branch: work that is not pushed')


def branch_tips(lines):
    return {re.sub(r'^refs/(heads|remotes/origin)/', '', ref): sha for sha, ref in lines}


def nexus_tips():
    """The branches as the last fetched bundles left them."""
    return branch_tips(line.split() for line in git('for-each-ref', '--format=%(objectname) %(refname)', 'refs/remotes').splitlines())


def outdated(job):
    """Why a job at the front of the line need not run any more, or ''. One marked `first` or `next` always runs."""
    if job.get('first') or job.get('next'):
        return ''
    tips = nexus_tips()
    found = verdict(job, tips, set(tips.values()), jobs(WAITING) + jobs(RUNNING) + ended(DAY_S))
    return found[1] if found and found[0] == 'stale' else ''


# Lending (#1066). nexus-away.py on another Mac takes captures from this line while that Mac is idle, and sends the
# result back here, so whoever waits sees no difference but one line. What may not go: anything that measures time,
# which belongs on the machine it is about; a build or a smoke test, which are no pictures; and a job that reads
# something only this home folder has. A pair of pictures is only a comparison when one machine made both, so the
# other Mac takes one issue at a time and its captures here wait for it, as long as it keeps working on them.
NOT_LENT = re.compile(r'cost|fps|perf|bench|timing|frame-?time|gpu-?time|realtime|startup|entry|hang|freeze|stall|latenc|phases|build|smoke', re.I)
ONLY_HERE = re.compile(r'/Volumes/|(?:~|\$HOME|\$\{HOME\})/')
SILENT_S = float(os.environ.get('NEXUS_SILENT_S') or 600)  # no word from the other Mac for so long: its jobs come back
ITS_ISSUE_S = 300  # how long after its last job an issue still waits for it
SAME_PLACE_S = 1800  # an issue with a picture made here in the last half hour stays here


def note_of(host):
    try:
        return json.loads((ROOT / f'lent-{host}').read_text())
    except (OSError, ValueError):
        return {}


def hosts():
    return [p.name[5:] for p in ROOT.glob('lent-*')]


def beat(host, **more):
    """A word from the other Mac: it is alive, and what it is doing."""
    if not re.fullmatch(r'[a-z0-9]+', host):
        sys.exit('a host is one short name')
    put(ROOT / f'lent-{host}', {**note_of(host), **more, 'seen': time.time()})


def texts_of(job):
    """The command, and the scripts that are sent along with it."""
    found = [job['args'][-1]]
    for flag, path in zip(job['args'], job['args'][1:]):
        if flag == '--server' or flag == '--with' and not os.path.isfile(path):
            found.append(path)
        elif flag == '--with':
            found.append(Path(path).read_text(errors='replace'))
    return found


def may_be_lent(job, kind='capture'):
    """Whether another Mac may do this job: a capture, or a short run made of typechecks and named tests alone,
    with nothing sent along that is in no commit (nexus_short.py). Nothing that measures time goes."""
    if job['type'] != kind or job.get('here') or alone(job) or not is_folder_name(job['args'][1]) or NOT_LENT.search(f"{job.get('name', '')} {job['args'][-1]}"):
        return False
    if asks(job) > LENT_ASKS_S and not job.get('away'):
        return False
    if kind == 'run':
        return may_be_fast(job) and not {'--with', '--server'} & set(job['args']) and bool(nexus_short.commands(job['args'][-1]))
    return kind == 'capture' and not any(ONLY_HERE.search(t) for t in texts_of(job))


def issues_away():
    """The issues another Mac is making pictures for now."""
    away = {lane(j) for j in jobs(RUNNING) if j.get('host') and j['type'] == 'capture'}  # a typecheck there says nothing about pictures
    for note in map(note_of, hosts()):
        if note.get('lane') and time.time() - note.get('last', 0) < ITS_ISSUE_S and time.time() - note.get('seen', 0) < 120:
            away.add(note['lane'])
    return away


def lend(host, kind):
    """Hand the first capture or short run that may go to the worker on another Mac and print it as JSON, or nothing."""
    beat(host)
    if host in listed('closed') or nexus_space.stops([slot_kind(j) for j in jobs(RUNNING) if 'type' in j]):  # what it makes comes back to this disk
        return
    its = note_of(host).get('lane') if note_of(host).get('lane') in issues_away() else None
    here = {lane(j) for j in jobs(RUNNING) + ended(SAME_PLACE_S) if j.get('type') == 'capture' and not j.get('host') and 'started' in j}
    written = folders_in_use()
    can = [j for j in in_order()[0] if may_be_lent(j, kind) and not waits_for_night(j) and writes_to(j) not in written]
    wanted = {'#' + i for i in listed('away')}  # the coordinator's list of issues that go there first
    free = [j for j in can if lane(j) not in here | issues_away()]
    for job in can if kind == 'run' else [j for j in can if lane(j) in wanted or j.get('away')] + [j for j in can if lane(j) == its] + free:
        jid, why = job['id'], outdated(job)
        if not taken(job, on='away'):
            continue  # it has just started here, for one
        if why and not (job.get('first') or job.get('next')):
            skip(job, why)
            continue
        job.update(host=host, started=time.time())
        put(RUNNING / f'{jid}.json', job)
        if kind == 'capture':
            beat(host, lane=lane(job), last=time.time())
        names = {w for t in texts_of(job) for w in re.findall(r'\b[0-9a-f]{7,40}\b', t) if re.search(r'\d', w) and re.search('[a-f]', w)}
        commits = {job['args'][0], *filter(None, (git('rev-parse', '-q', '--verify', w + '^{commit}') for w in sorted(names)[:40]))}
        return print(json.dumps({**job, 'most': most(job), 'commits': sorted(commits)}))


def is_lent(jid, host, started):
    """The record of a job that this Mac still has, lent at that time, or None. A Mac that was silent for too long lost
    its job: the job waits here, runs here under the same id, or has ended here, and what that Mac made is dropped."""
    try:
        job = json.loads((RUNNING / f'{jid}.json').read_text())
    except FileNotFoundError:
        return None
    return job if job.get('host') == host and repr(job.get('started')) == started else None


def returned(jid, rc, host=None, started=None):
    """A lent job is back. Its log and its pictures wait in ~/mira-queue/back/<id>-<when it was lent>, and only this
    command puts them where a job's log and pictures go, after it has seen that the job is still lent to that Mac. When
    it is not, it ends with NOT_YOURS and nothing here has changed. `again` puts the job back in the line, for this
    machine only. So does a run that did not pass there, whatever the reason: it runs again here, and only that result
    is told to anybody. `slow` is one that was stopped at the limit of the fast lane."""
    if host is None and rc == 'again':  # by hand, after a crash there
        job = json.loads((RUNNING / f'{jid}.json').read_text())
        if not job.get('host'):
            sys.exit(f'{jid} was not lent')
    else:
        beat(host)  # first, so that nobody takes the job for lost from here on
        # One at a time. When the connection breaks while a result is being put in place, the other Mac hears nothing
        # and sends it all again: that second one waits here, and then finds the job is not its own any more.
        turn = open(ROOT / 'returned.lock', 'a')
        fcntl.flock(turn, fcntl.LOCK_EX)
        job, back = is_lent(jid, host, started), BACK / f'{jid}-{started}'
        if job is None:
            shutil.rmtree(back, ignore_errors=True)
            print(f'{jid} is not lent to {host} any more, so its result is dropped')
            sys.exit(NOT_YOURS)
    if rc == 'again':
        return come_back(job, 'came back undone')
    if job['type'] == 'run' and rc != '0':
        return come_back({**job, **({'slow': True} if rc == 'slow' else {})}, f'was still going after {FAST_LIMIT_S:.0f} s there, so it came back' if rc == 'slow' else f'did not pass there (rc={rc}), so it came back')
    # Under a name that no upload writes to, or a second one could put half a picture under the hands of this copy.
    came, back = back, back.with_name(back.name + '.taken')
    shutil.rmtree(back, ignore_errors=True)  # left by one that was cut off here
    os.rename(came, back)
    log = RESULTS / f'{jid}.log'
    text = (back / 'log.txt').read_text(errors='replace')
    if (back / 'pictures').is_dir():
        out = HOME / 'mira-out' / job['args'][1]
        out.mkdir(parents=True, exist_ok=True)
        # From one to the other, never through this script's memory: a job can bring hundreds of megabytes.
        subprocess.run(['bash', '-o', 'pipefail', '-c', 'tar -C "$1" -cf - . | tar -C "$2" -xf -', 'copy', str(back / 'pictures'), str(out)], check=True)
    there = re.search(r'(?m)^NEXUS CAPTURE .*out=(\S+)$', text)
    if there:  # the folder has another name there
        text = text.replace(there[1], str(HOME / 'mira-out' / job['args'][1]))
    log.write_text(re.sub(r'(?m)^(?=NEXUS CAPTURE )', f"made on the {job['host'].upper()} and not on Nexus: compare its pictures with others made there\n" if job['type'] == 'capture' else f"made on the {job['host'].upper()} and not on Nexus\n", text, count=1))
    finish(job, log, int(rc))
    shutil.rmtree(back, ignore_errors=True)


def come_back(job, why):
    jid = job['id']
    for part in BACK.glob(f'{jid}-*'):  # what arrived of a result that will not be used
        shutil.rmtree(part, ignore_errors=True)
    tries = job.get('tries', 0) + 1
    if job.get('away') and tries >= AWAY_TRIES:  # it can wait for nobody else, and it must not go round for ever
        return finish(job, None, 'undone', f"NEXUS UNDONE {jid} came back from the {job['host'].upper()} {tries} times without a result, and only another Mac may make it. The log of the worker there says why")
    wait_again({**{k: v for k, v in job.items() if k not in ('host', 'started')}, 'tries': tries, **({} if job.get('away') else {'here': True})})
    print(f"[queue {time.strftime('%H:%M:%S')}] {jid} {why} from the {job['host'].upper()} and waits here again", flush=True)


def skip(job, why):
    finish(job, None, 'stale', f"NEXUS SKIPPED stale {job['id']}: {why}. Add it again under the same name on the newer commit within two hours and it keeps its place; to run an older one on purpose, add it with --base")


def stale(tips_file):
    """Waiting jobs that probably need not run: on a commit that is no longer the tip of a branch, or the same
    command queued again on one commit. It only lists. The worker skips the ones marked `stale` when they reach
    the front; until then each job's owner may withdraw their own with `drop`."""
    if tips_file:  # the remote's own word: `git ls-remote origin 'refs/heads/*'` on the host, sent over
        tip_of = branch_tips(line.split() for line in Path(tips_file).read_text().splitlines() if line.strip())
        source = f'the remote, as {tips_file} has it'
    else:  # what the bundles brought, so only as fresh as the last one fetched
        tip_of = nexus_tips()
        source = 'the branches Nexus has, which are as fresh as the last bundle'
    tips = set(tip_of.values())
    waiting, later = jobs(WAITING), jobs(WAITING) + jobs(RUNNING) + ended(DAY_S)
    rows = [(v[0], j, v[1]) for j, v in ((j, verdict(j, tip_of, tips, later)) for j in waiting) if v]
    groups = {}
    for j in waiting:
        groups.setdefault((j['args'][0], j['type']), []).append(j)
    twice = []
    for (c, kind), js in groups.items():
        seen = {}
        for j in js:
            command = json.dumps(j['args'][2:] if kind in ('capture', 'film', 'run') else j['args'][1:])
            if command in seen:
                twice.append((j, seen[command]))
            seen.setdefault(command, j)
    print(f"{len(waiting)} waiting, checked against {source}")
    order = {'stale': 0, 'stale?': 1, 'base': 2, 'base?': 3, 'unpushed': 4, 'ahead': 5}
    for word, j, why in sorted(rows, key=lambda r: (order[r[0]], r[1]['added'])):
        print(f"{word:9} {j['id']:34} {lane(j):8} {(time.time() - j['added']) / 60:4.0f} min  {j.get('name', '')[:32]:32}  {why}")
    for j, first in twice:
        print(f"twice     {j['id']:34} {lane(j):8} {(time.time() - j['added']) / 60:4.0f} min  {j.get('name', '')[:32]:32}  the same command on the same commit as {first['id']}")
    print()
    for (c, kind), js in sorted(groups.items(), key=lambda g: -len(g[1])):
        if len(js) > 1:
            print(f"{len(js)} {kind} jobs wait on {c[:9]} ({lane(js[0])}): {', '.join(j.get('name', '') or j['id'] for j in js)[:150]}")
    sure = [(j, w) for w, j, _ in rows if w in ('stale', 'stale?')] + [(j, 'twice') for j, _ in twice]
    per = {}
    for j, _ in sure:
        n, m = per.get(lane(j), (0, 0))
        per[lane(j)] = n + 1, m + MINUTES[j['type']]
    print(f"\nstale or twice: {len(sure)} jobs, about {sum(MINUTES[j['type']] for j, _ in sure):.0f} minutes one after another" + (': ' + ', '.join(f'{k} {n} jobs {m:.0f} min' for k, (n, m) in sorted(per.items(), key=lambda kv: -kv[1][1])) if per else ''))
    print(f"not counted: {sum(w == 'unpushed' for w, _, _ in rows)} on work that is not pushed, {sum(w in ('base', 'base?') for w, _, _ in rows)} on a base, {sum(w == 'ahead' for w, _, _ in rows)} ahead of the remote")
    print('The worker skips a stale one when it reaches the front, unless it is marked first or next. Withdraw your own with: python3 ~/mira-runner/nexus-queue.py drop <id>. Nobody withdraws for another lane.')


def load_now():
    """The one-minute load. In the queue's own tests NEXUS_LOAD_FOR_TEST stands in for it: a number, or a file that holds one."""
    given = os.environ.get('NEXUS_LOAD_FOR_TEST')
    if not given:
        return os.getloadavg()[0]
    return float(Path(given).read_text() if os.path.isfile(given) else given)


def outside():
    """Lane slots held or waited for by a live job that no queue job started, as 'lane pid command' lines.

    The scripts refuse a direct call, so this finds one only if somebody set the queue's mark by hand or an older
    script is still running. A cost run treats each as a job ahead of it: nexus-alone.py would wait for it with the
    whole queue held, and its measurement would be taken beside it."""
    ours = {j.get('pid') for j in jobs(RUNNING)}
    found = []
    for path in sorted(LOCKS.glob('*/slot-*.owner')) + sorted(LOCKS.glob('*/waiting-*')):
        try:
            words = path.read_text().split()
            pid = int(words[0])
            if pid in ours or os.getpgid(pid) in ours:
                continue
        except (OSError, ValueError, IndexError):
            continue  # no such process any more, or a file being written
        found.append(f"{path.parent.name} {pid} {' '.join(words[2:])[:120]}")
    return found


def load_word(job):
    return 'NEXUS COST LOAD' if job['type'] == 'cost' else 'NEXUS ALONE LOAD'


def gave_way(job):
    return f" cut={job['cut']}" if job.get('cut') else ''  # so many times a release cut it off, and it began again


def load_note(job, text):
    """The last line of a cost run's result: the one-minute load when it got the box to itself (nexus-alone.py says it, or
    the worker for one added with --alone) and when it ended (the worker reads it). A frame cost taken while either was above the number of
    cores is not a measurement, and neither is one that never got the box."""
    began = re.findall(r'nothing else of ours is running, load ([\d.]+)', text) if job['type'] == 'cost' else [job['load_start']] if 'load_start' in job else []
    after, cores = job.get('load_after'), os.cpu_count()
    if not began or after is None:
        job['unmeasured'] = True
        return f'{load_word(job)} not recorded, it did not run to its end alone: UNMEASURED'
    before = float(began[-1])
    job.update(load_before=before, unmeasured=max(before, after) > cores)
    verdict = f'UNMEASURED, the load was above the {cores} cores' if job['unmeasured'] else 'measured'
    return f"{load_word(job)} before={before:.1f} after={after:.1f} cores={cores} aside={job.get('aside_s', 0) / 60:.0f}min{gave_way(job)}: {verdict}"


def never_calm(job):
    """A cost run that found no quiet stretch ends UNMEASURED, so whoever waits for it is woken and can decide."""
    try:
        os.rename(WAITING / f"{job['id']}.json", RUNNING / f"{job['id']}.json")
    except FileNotFoundError:
        return  # dropped a moment ago
    job['unmeasured'] = True
    finish(job, None, 'unmeasured', f"{load_word(job)} it stood aside for {(job.get('aside_s', 0) + time.time() - job['aside_since']) / 60:.0f} minutes{', until the night ended,' if for_night(job) else ''} and no moment came with nothing else of ours running and the load within the {os.cpu_count()} cores (now {load_now():.0f}){gave_way(job)}: UNMEASURED")


ANSI = re.compile(r'\x1b\[[0-9;]*[A-Za-z]')
# How our tests, typechecks and browser checks say that something failed. The same rule as tools/nexus-collector.mjs
# (#1063), which found that two in three such lines are not among the last 40 of a log.
FAILED = re.compile(r'^\s*(?:Tests|Test Files)\s.*\b[1-9]\d* failed\b|^\s*Errors\s+[1-9]\d* errors?\b|^[#\u2139] fail [1-9]|\bFAIL\s+\S+?\.test\.[mc]?[jt]sx?\b|\berror TS\d+:'
                    r'|^\s*(?!REQUEST FAILED )(?:[A-Z]{2,}\b.*)?(?<!\b0 )\bFAIL(?:ED)?\b|^=+ .*\b[1-9]\d* failed\b')
TYPECHECK = re.compile(r'\b(?:tsc|typecheck)(?:(?:[ _]?(?:exit|rc|code|status))+\s*[=:]?|\s*=)\s*(\d+)\b', re.I)
WANTED, NOBODY = re.compile(r'^[\w .-]*WANT_FAIL=[1-9]\d*\s*$'), re.compile(r'(?<![\d.])127\.0\.0\.1:9(?!\d)')
ENDED = ROOT / 'ended.jsonl'  # one line for each job that ended. It only grows, about 1 MB a day, so a place in it stays right


def doubt(job, texts):
    """The first line that says something failed, or None. A failure that the job wanted is none: the line WANT_FAIL=1
    right behind the run says so, and so does a rehearsal that is aimed at the port nobody listens on."""
    aimed = NOBODY.search(' '.join(map(str, job['args'])))
    for text in texts:
        found = None
        for line in ANSI.sub('', text).splitlines():
            if WANTED.search(line):
                found = None
            elif found is None and not (aimed and NOBODY.search(line)):
                types = TYPECHECK.search(line)
                if FAILED.search(line) or types and int(types[1]):
                    found = line.strip()[:300]
        if found:
            return found


def note_end(job, text, folder, ended_by):
    """Append what whoever queued this job has to hear. One write, so two jobs that end together do not mix."""
    lines = [l for l in ANSI.sub('', text).splitlines() if l.strip()]
    texts = [text]
    if job.get('type') == 'run' and folder and job['rc'] == 0:
        for f in sorted(p for p in Path(folder).rglob('*') if p.suffix in ('.log', '.txt') and p.name != 'capture.log'):
            if f.is_file() and not f.is_symlink() and f.stat().st_size < 3_000_000 and f.stat().st_mtime >= job.get('started', 0) - 1:
                texts.append(f.read_text(errors='replace'))
    whole = RESULTS / f"{job['id']}.log"
    row = {**{k: job.get(k) for k in ('id', 'type', 'name', 'rc', 'by', 'host', 'started', 'finished')}, 'commit': job['args'][0], 'ended_by': ended_by,
           'line': ([l for l in lines if l.startswith('NEXUS ')] or lines or [''])[-1].strip()[:300], 'doubt': doubt(job, texts) if job['rc'] == 0 else None,
           'log': str(whole if whole.exists() else RESULTS / f"{job['id']}.txt"), 'result': str(RESULTS / f"{job['id']}.tgz")}
    append_end(row)


def append_end(row):
    out = os.open(ENDED, os.O_WRONLY | os.O_APPEND | os.O_CREAT, 0o600)
    try:
        os.write(out, (json.dumps(row) + '\n').encode())
    finally:
        os.close(out)


def tell_ended(since=None, most_lines=200):
    size = ENDED.stat().st_size if ENDED.exists() else 0
    if since is None or since > size:  # a file that is shorter than the cursor was begun anew: go on from now
        return print(json.dumps({'cursor': size}))
    if since < size:
        with open(ENDED, 'rb') as f:
            f.seek(since)
            for line in f:
                if not line.endswith(b'\n') or not most_lines:
                    break
                since, most_lines = since + len(line), most_lines - 1
                try:
                    row = json.loads(line)
                    thin = row.get('result') and re.sub(r'\.tgz$', nexus_keep.THIN, row['result'])
                    print(json.dumps({**row, 'result': thin} if thin and not os.path.exists(row['result']) and os.path.exists(thin) else row))
                except ValueError:
                    pass  # the rest of a line, from a cursor that was not one of ours
    print(json.dumps({'cursor': since}))


def before(folder, began):
    """What lay in this folder before the job began: an earlier job of the same name wrote it, perhaps on another commit. By the time that nobody
    can set (ctime): a copy that keeps the date of its original still counts as this job's own."""
    found = set()
    for d, folders, files in os.walk(folder):
        for p in (os.path.join(d, n) for n in folders + files):
            try:
                if (os.path.islink(p) or not os.path.isdir(p)) and os.lstat(p).st_ctime < began:
                    found.add(os.path.relpath(p, folder))
            except FileNotFoundError:
                pass  # it went while we were looking
    return found


def apart(m, older):
    """For the archive: what an earlier job left goes under `earlier`, so a picture that this one failed to make is never taken for its own."""
    if m.name[4:] in older:
        m.name = 'earlier' + m.name[3:]
        if m.islnk():  # another name of the same file, so that one has moved there too
            m.linkname = 'earlier' + m.linkname[3:]
    return m


def finish(job, log, rc, note='', ended_by=None):
    job.update(rc=rc, finished=time.time())
    text = Path(log).read_text(errors='replace') if log and Path(log).exists() else note
    if 'type' in job and alone(job) and log:
        text = text.rstrip('\n') + '\n' + load_note(job, text) + '\n'
    # What to send home: the log, and the folder the capture or cost run says it wrote.
    kept = re.findall(r'^NEXUS (?:CAPTURE|COST) .*out=(\S+)$', text, re.M)
    older = before(kept[-1], job.get('started', 0)) if kept else set()
    if older and log and Path(log).exists():
        say = f'{len(older)} files lay in this folder before the job began, such as {min(older)}. In the archive they are under earlier/ and not under out/: this job did not write them\n'
        text = re.sub(r'(?m)^(?=NEXUS (?:CAPTURE|COST) .*out=\S+$)', lambda _: say, text, count=1)
        Path(log).write_text(text)
    with tarfile.open(RESULTS / f"{job['id']}.part", 'w:gz') as tar:
        if log and text:
            tar.add(log, arcname='log.txt')
        for folder in kept[-1:]:
            if Path(folder).is_dir():
                tar.add(folder, arcname='out', filter=lambda m: apart(m, older))
    os.replace(RESULTS / f"{job['id']}.part", RESULTS / f"{job['id']}.tgz")
    (RESULTS / f"{job['id']}.txt").write_text('\n'.join(text.strip().splitlines()[-40:] + [f"rc={rc}"]) + '\n')
    put(DONE / f"{job['id']}.json", job)
    # Noted before it leaves `running`: a worker that dies in between leaves a job that the next one settles again, so an
    # end may be told twice, which the reader knows by its id, and is never lost.
    try:
        note_end(job, text, next((k for k in kept[-1:] if Path(k).is_dir()), None), ended_by)
    except Exception as e:  # a notice is no reason to stop the worker
        print(f"[queue] {job['id']}: its end was not noted: {e}", file=sys.stderr)
    (RUNNING / f"{job['id']}.json").unlink(missing_ok=True)
    print(f"[queue {time.strftime('%H:%M:%S')}] {job['id']} ended rc={rc}", flush=True, file=sys.stderr if rc in ('replaced', 'dropped') else sys.stdout)


class Box:
    """What the box has left: idle cores, and how much of the GPU other people use, over the last ten seconds."""

    def __init__(self):
        self.idle, self.gpu, self.last = 0.0, 0.0, None
        self.look()

    def gpu_time(self):
        """GPU time so far of each process that is not ours, in ns. It counts work that comes in bursts."""
        me, sums = os.getuid(), {}
        owner = dict(l.split()[:2] for l in subprocess.run(['ps', '-Ao', 'pid=,uid='], capture_output=True, text=True).stdout.splitlines())
        text = subprocess.run(['ioreg', '-r', '-c', 'AGXDeviceUserClient', '-l', '-w', '0'], capture_output=True, text=True).stdout
        for block in text.split('+-o ')[1:]:
            who = re.search(r'"IOUserClientCreator" = "pid (\d+)', block)
            if who and owner.get(who[1]) != str(me):
                sums[who[1]] = sums.get(who[1], 0) + sum(map(int, re.findall(r'"accumulatedGPUTime"=(\d+)', block)))
        return time.time(), sums

    def look(self):
        if self.last and time.time() - self.last[0] < 10:
            return
        rows = subprocess.run(['iostat', '-n', '0', '-c', '2', '-w', '3'], capture_output=True, text=True).stdout.split('\n')
        self.idle = float(rows[3].split()[2]) / 100 * os.cpu_count()  # us sy id: the second row covers these three seconds
        before, self.last = self.last, self.gpu_time()
        if before:
            self.gpu = sum(max(0, v - before[1].get(p, 0)) for p, v in self.last[1].items()) / 1e7 / (self.last[0] - before[0])


def asks(job):
    """The limit in seconds a run asks for: its --limit, else the 900 of nexus-capture.sh."""
    options = job['args'][:job['args'].index('--')] if '--' in job['args'] else job['args']
    try:
        return float(options[options.index('--limit') + 1])
    except (ValueError, IndexError):
        return 900.0


def most(job):
    """After how many seconds the worker ends a job that is still there: LIMIT_S, or what it asked for and 20 minutes
    more, since nexus-capture.sh gives it 15 to set up."""
    return max(LIMIT_S[job['type']], asks(job) + 1200)


def may_be_fast(job):
    return job['type'] == 'run' and not job.get('slow') and not alone(job) and asks(job) <= FAST_ASKS_S and not several(job)


def several(job):
    """What in a run starts several programs side by side: its command, or a shell script the command names, or one
    that script names. '' when nothing does. On 24 December 2026 such runs held 6.8 GiB, and no other short run held
    more than 3. It reads shell scripts only: one packed in an archive, or a Node script that starts several, passes."""
    args = job['args']
    at = args.index('--') if '--' in args else len(args) - 1
    try:
        return starts_several(args[0], tuple(args[i + 1] for i in range(at - 1) if args[i] == '--with'), ' '.join(args[at + 1:]))
    except (OSError, ValueError):  # a path that cannot be one, or no permission. The worker must not end on it
        return 'perhaps a script that cannot be read'


@functools.lru_cache(maxsize=None)  # the worker asks for every waiting run every two seconds
def starts_several(commit, given, command):
    todo, seen = [('its command', command)], set()
    while todo:
        where, text = todo.pop(0)
        text = '\n'.join(l for l in text.splitlines() if not l.lstrip().startswith('#'))
        if SIDE_BY_SIDE.search(text):
            return where
        for name in re.findall(r'(?:~|\$HOME|\$\{HOME\})?[\w./-]+\.sh\b', text):
            if name in seen or len(seen) > 20:
                continue
            seen.add(name)
            path = Path(next((g for g in given if Path(g).name == Path(name).name), re.sub(r'^(~|\$HOME|\$\{HOME\})(?=/)', str(HOME), name)))
            if path == RUNNER / 'nexus-lib.sh':
                continue  # our own: its limit() starts the one program beside the clock that stops it, and every build reads it
            if path.is_absolute():
                todo.append((name, path.read_text(errors='replace') if path.is_file() else ''))
            else:
                todo.append((name, git('show', f'{commit}:{os.path.normpath(name)}')))
    return ''


def slot_kind(job):
    """What a running job counts as: one in the fast lane takes none of the ordinary runs' places, and beside one that
    runs alone nothing starts, whatever it is."""
    return 'fast' if job.get('fast') else 'cost' if alone(job) else job['type']


def holds(box):
    """What holds every new job back now: which of the two limits ('cores', 'load', 'cores+load' or ''), and the
    words for the log and for `list`."""
    busy, load, by, why = os.cpu_count() - box.idle, load_now(), [], []
    if busy > BUSY_LIMIT + 1e-6:
        by.append('cores')
        why.append(f'{busy:.0f} of the {os.cpu_count()} cores are busy, above {BUSY_LIMIT:.0f}')
    if load > LOAD_LIMIT:
        by.append('load')
        why.append(f'the one-minute load is {load:.0f}, above {LOAD_LIMIT:.0f}')
    return '+'.join(by), ' and '.join(why)


def passes(by):
    """The end of `No new job starts until that clears` in `list`: what starts all the same while `by` holds the line."""
    if 'space' in by or 'load' in by:  # the fast lane waits for both as well
        return ''
    if by == 'release':
        return ', except jobs with release priority'
    return ', except in the fast lane' + (', and there only jobs with release priority' if 'release' in by else '')


def by_hand(by):
    """The words after it: what somebody can let through for one job while `by` holds the line (may_pass)."""
    some = [f"a release's suite named with `release`, once it has waited {RELEASE_WAITS_S / 60:.0f} minutes"] if 'cores' in by or 'load' in by else []
    some += ['a job with a `space pass`, or with a `space quiet` for this hold by hand'] if 'space' in by else []
    return f". Let through by hand, each past its own limit: {' and '.join(some)}" if some else ''


def release_suite(job):
    return job.get('type') == 'suite' and bool(re.match(r'release/', job.get('branch') or ''))


def quiet_for(now):
    """The words for a release's suite that has the box to itself now, or ''. `now` are the running jobs."""
    suite = next((j for j in now if release_suite(j) and time.time() - j.get('started', 0) < RELEASE_QUIET_S), None)
    return f"the suite of {suite['branch']} has the machine to itself, for {RELEASE_QUIET_S / 60:.0f} minutes at most" if suite else ''


def may_pass(job, why, short, kinds, up):
    """Whether this job starts although the line is held: by the cores or the load (`why`), because the disk is `short`, or by both."""
    return (not why or may_pass_gate(job)) and (not short or may_pass_space(job, kinds, up))


def may_pass_space(job, kinds, up):
    """With a `space pass` always. With a `space quiet` only past the one hold by hand that it names, while that is in force: the disks still need their
    room, with what the running `kinds` may write and what it takes to begin again, and they have to be measured."""
    return bool(job.get('space')) or bool(job.get('quiet')) and not nexus_space.stops(kinds, stopped=True, up=up, past=job['quiet'])


def may_pass_gate(job):
    """Only the suite of a release branch, named with `release`, and only once it has waited RELEASE_WAITS_S."""
    return bool(job.get('release')) and release_suite(job) and time.time() - job['added'] > RELEASE_WAITS_S


def say_release_waits(jid):
    """End `wait` with exit 3 and the reason when a release's suite has still not started: after RELEASE_WAITS_S when
    nobody named it, and five minutes later when somebody did, since the worker should have started it by then. The
    job keeps its place. For any other job, and once it runs, this does nothing."""
    try:
        job = json.loads((WAITING / f'{jid}.json').read_text())
    except FileNotFoundError:
        return
    if not release_suite(job) or job.get('release') and time.time() - job['added'] < RELEASE_WAITS_S + 300:
        return
    try:
        gate = json.loads(GATE.read_text())
        why = gate['why'] if time.time() - gate['seen'] < 60 else ''
    except (OSError, ValueError, KeyError):
        why = ''
    order = [j['id'] for j in in_order()[0]]
    short = nexus_space.stops([slot_kind(j) for j in jobs(RUNNING) if 'type' in j])
    why = short or why or f"{order.index(jid) if jid in order else 0} jobs go before it and {len([j for j in jobs(RUNNING) if 'type' in j])} are running"
    print(f"NEXUS RELEASE WAITS {jid} has not started after {RELEASE_WAITS_S / 60:.0f} minutes: {why}.\n"
          'It keeps its place in the line. '
          + (f'No name helps against that. On the coordinator\'s word: python3 ~/mira-runner/nexus-queue.py {nexus_space.way_past(short, jid)}' if short else
             'It was named and should have started: see that a worker runs and that no other suite does (list).' if job.get('release') else
             f'If a release needs it now, its operator names it and it starts within seconds:\n  python3 ~/mira-runner/nexus-queue.py release {jid}'))
    sys.exit(3)


def is_long_run(job):
    """Whether a run asks for > 900 s or otherwise cannot enter the fast lane (capped at MOST_LONG_RUN)."""
    return job.get('type') == 'run' and not job.get('fast') and not may_be_fast(job)


def fast_slots_now(load):
    """Concurrent fast-lane focused `run` slots permitted at `load`: up to FAST_SLOTS while load <= cores,
    falling back to at most 1 above cores and 0 above LOAD_LIMIT."""
    if load > LOAD_LIMIT:
        return 0
    return FAST_SLOTS if load <= FAST_MORE_LOAD else min(FAST_SLOTS, 1)


def room(kind, live, fresh, box, memory, film=False, light=True, long_runs=0):
    """'yes' when one more job of this kind fits now beside the kinds in `live`, 'enough' when there are as many
    of its kind as may run together, 'full' when the box has too little left. `fresh` are those started so
    recently that the idle cores do not show them yet. `film`: one that somebody marked waits for its place, so no
    more captures start than may run beside it. For `run`, at most MOST_LONG_RUN (4) long runs may run together;
    places 5 and 6 are reserved for lightweight `may_be_fast` runs."""
    n = live.count
    if n('cost'):
        return 'enough'
    # Four captures fill the GPU, so make room as soon as somebody else draws.
    captures = MOST['capture'] if box.gpu < 10 else 3 if box.gpu < 40 else 2 if box.gpu < 70 else 1
    if kind == 'film' and (n('capture') > BESIDE_FILM or box.gpu >= 40):
        return 'enough'
    most = min(captures, BESIDE_FILM) if kind == 'capture' and (film or n('film')) else captures if kind == 'capture' else MOST[kind]
    if kind == 'run':
        if not light and long_runs >= min(MOST_LONG_RUN, most):
            return 'enough'
        if n('run') + n('fast') >= most:
            return 'enough'
    elif n(kind) >= most:
        return 'enough'
    if sum(GIB[k] for k in live) + GIB[kind] > memory:
        return 'full'
    if not live:
        return 'yes'  # one job always runs, however busy the box
    return 'yes' if CORES[kind] + sum(CORES[k] for k in fresh) + (KEEP_FREE_RUN if kind == 'run' else KEEP_FREE) <= box.idle else 'full'


def watched(jid):
    """Print what the file event service of macOS holds, and the memory pressure (1 normal, 2 warning, 4 critical). One look
    at each start, beside the worker's own loop because `top` takes seconds on a full machine, so the log shows whether our jobs feed it. On 24 December 2026 it held 114 GiB, 92 of them compressed,
    and that kept the machine at `warning`, where its memory guard lets no big claim start (#1066)."""
    try:
        top = subprocess.run(['top', '-l', '1', '-stats', 'command,mem,cmprs'], capture_output=True, text=True, timeout=10).stdout
        level = subprocess.run(['sysctl', '-n', 'kern.memorystatus_vm_pressure_level'], capture_output=True, text=True, timeout=5).stdout.strip()
        held = next((l.split() for l in top.splitlines() if l.startswith('fseventsd')), None)
        said = f"fseventsd {held[1].rstrip('+-')}, {held[2].rstrip('+-')} compressed, pressure {level}" if held else f'pressure {level}'
    except (OSError, subprocess.TimeoutExpired, IndexError):
        said = 'fseventsd not read'
    print(f"[queue {time.strftime('%H:%M:%S')}] beside the start of {jid}: {said}", flush=True)


def orphans(seen):
    """Settle jobs whose worker died: note the result of one that ended, put one that was cut off back in the
    line once, and leave one that still runs alone. `seen` holds when each was first found without a worker."""
    table = dict(l.strip().split(None, 1) for l in subprocess.run(['ps', '-U', str(os.getuid()), '-o', 'pid=,args=', '-ww'], capture_output=True, text=True).stdout.splitlines() if ' ' in l.strip())
    for j in jobs(RUNNING):
        jid = j['id']
        if j.get('host'):
            if time.time() - max(note_of(j['host']).get('seen', 0), j.get('started', 0)) > SILENT_S:
                come_back(j, 'was lost')
            continue
        kind = j.get('type') or kind_of(j['kind'], j['args'])
        call = ' '.join([SCRIPT[kind], *j['args'][:1 if kind in ('suite', 'rest') else 2]])
        going = call in table.get(str(j['pid']), '') if 'pid' in j else any(call in a for a in table.values())
        if ('worker' in j and 'nexus-queue.py' in table.get(str(j['worker']), '')) or going:
            seen.pop(jid, None)
            continue
        if time.time() - seen.setdefault(jid, time.time()) < 15:
            continue  # look twice, so a job on its way from one folder to the next is not taken for a lost one
        del seen[jid]
        log = RESULTS / f'{jid}.log'
        ended = re.findall(r'^NEXUS (?:SUITE (PASS|FAIL)|CAPTURE .*?rc=(\d+)|COST rc=(\d+))', log.read_text(errors='replace') if log.exists() else '', re.M)
        if ended:
            verdict, *codes = ended[-1]
            finish(j, log, int(''.join(codes)) if not verdict else 0 if verdict == 'PASS' else 1)
        elif j.get('again'):
            finish(j, log, 'interrupted')
        else:
            for k in ('worker', 'pid', 'started'):
                j.pop(k, None)
            job = describe({**j, 'kind': 'v2', 'type': kind, 'again': True})
            wait_again(job)
            print(f"[queue {time.strftime('%H:%M:%S')}] {jid} was cut off with its worker and waits again", flush=True)


def work(hours, memory):
    lock = open(ROOT / 'worker-3.lock', 'a+')
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        sys.exit('a worker is already running this queue')
    lock.truncate(0)
    lock.write(str(os.getpid()))
    lock.flush()
    drain = ROOT / f'drain-{os.getpid()}'
    stopping, lost, looked = [], {}, 0
    aside, over = {}, 0  # cost runs that stood aside, and how many of our jobs have ended
    hold, held_at = None, HELD.stat().st_mtime if HELD.exists() else 0  # the cost run that holds the line now, and when one last began to
    emptying = None  # since when the box is emptied for a job that is to run alone
    tidy, tidied, whole, cleaned = None, 0, 0, 0  # nexus-tidy.py, when it last began, when it last measured as well, and how many jobs had ended then
    short, begun = '', time.time()  # why nothing starts because of the disk
    gate = None  # since when nothing starts because of the load
    for s in (signal.SIGTERM, signal.SIGINT):
        signal.signal(s, lambda sig, _f: stopping.append(sig))
    until, live, box = time.time() + hours * 3600, {}, Box()

    def start(job, accept, kinds, fresh, fast=False, past=''):
        """Move a waiting job to running and start its script. False when it was dropped a moment ago, or when
        its commit has been overtaken: then it ends here, and whoever waits for it is told why."""
        jid = job['id']
        why = outdated(job)
        if not taken(job):
            return False
        if why and not (job.get('first') or job.get('next')):
            skip(job, why)
            return False
        if job.get('aside_since'):
            job['aside_s'] = job.get('aside_s', 0) + round(time.time() - job.pop('aside_since'))
        job.update(started=time.time(), worker=os.getpid(), **({'fast': True} if fast else {}), **({'load_start': load_now()} if alone(job) else {}))
        put(RUNNING / f'{jid}.json', job)
        log = RESULTS / f'{jid}.log'
        fresh_only = rank(job, accept)[0][0] == 0 or job.get('fresh') or job.get('by') in listed('operator')  # a release trusts no kept checkout
        env = {**{k: v for k, v in os.environ.items() if k != 'NEXUS_KEEP'}, **({} if fresh_only else {'NEXUS_KEEP': '1'}), 'NEXUS_QUEUE_JOB': jid, 'MIRA_HEAVY_PRIORITY': '1' if rank(job, accept)[0][0] == 0 else '0'}  # first in line for a slot too
        # Results stay with the queue across worker restarts. Only scratch follows the worker's temporary disk.
        if env.get('MIRA_TMP_DIR'):
            env['TMPDIR'] = env['MIRA_TMP_DIR']
        # The lane wrapper borrows MIRA_HEAVY_ROOT for its own slot. Save the job root for nexus-lib.sh.
        env['MIRA_HEAVY_ROOT'] = env.get('MIRA_HEAVY_ROOT') or str(LOCKS / 'heavy')
        env['NEXUS_JOB_HEAVY_ROOT'] = env['MIRA_HEAVY_ROOT']
        if fast:
            env['NEXUS_FAST'] = '1'  # four test workers, however idle the box is (nexus-lib.sh)
        if past:
            env['NEXUS_PAST_GATE'] = past  # what holds everybody else (may_pass_gate)
        with open(log, 'w') as out:
            child = subprocess.Popen(['bash', str(RUNNER / SCRIPT[job['type']]), *job['args']], stdout=out, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL, start_new_session=True, env=env)
        job['pid'] = child.pid
        put(RUNNING / f'{jid}.json', job)
        live[jid] = (job, child, log, time.time())
        kinds.append(slot_kind(job))
        fresh.append(slot_kind(job))
        print(f"[queue {time.strftime('%H:%M:%S')}] {jid} {job.get('name', '')} started{' in the fast lane' if fast else ' past the gate' if past else ''}, pid {child.pid}, beside {len(kinds) - 1}, {box.idle:.0f} cores idle, other people use {box.gpu:.0f}% of the GPU, load {load_now():.0f}, waited {(job['started'] - job['added']) / 60:.0f} min", flush=True)
        threading.Thread(target=watched, args=(jid,), daemon=True).start()
        return True

    print(f'[queue {time.strftime("%H:%M:%S")}] worker {os.getpid()} until {time.strftime("%H:%M", time.localtime(until))}, {memory} GiB', flush=True)
    while True:
        for jid, (job, child, log, began) in list(live.items()):
            late = time.time() - began > most(job)
            if child.poll() is None and (late or stopping):
                os.killpg(child.pid, signal.SIGTERM)
                try:
                    child.wait(timeout=40)
                except subprocess.TimeoutExpired:
                    os.killpg(child.pid, signal.SIGKILL)
                    child.wait()
            if job.get('fast') and child.poll() is None and time.time() - began > FAST_LIMIT_S:
                # Longer than the lane allows: it gives up the slot and runs from the start in its place in the line.
                os.killpg(child.pid, signal.SIGTERM)
                try:
                    child.wait(timeout=40)
                except subprocess.TimeoutExpired:
                    os.killpg(child.pid, signal.SIGKILL)
                    child.wait()
                del live[jid]
                wait_again({**{k: v for k, v in job.items() if k not in ('worker', 'pid', 'started', 'fast')}, 'slow': True})
                print(f"[queue {time.strftime('%H:%M:%S')}] {jid} was still going after {FAST_LIMIT_S:.0f} s in the fast lane and waits again in the ordinary line", flush=True)
                continue
            if child.poll() is not None:
                if alone(job) and not late and not stopping:
                    job['load_after'] = load_now()  # within two seconds of its end
                finish(job, log, 'time limit' if late else child.returncode)
                del live[jid]
                over += 1
        ending = time.time() > until or drain.exists()
        if ending and lock:
            lock.close()  # the next worker may start while this one finishes its jobs
            lock = None
        if stopping or (ending and not live):
            break
        if not ending and time.time() - looked > 10:
            orphans(lost)
            looked = time.time()
            at = time.time()
            measure = at - whole > (TIDY_SHORT_S if short else TIDY_EVERY_S)
            if tidy and tidy.poll() is None:
                if at - tidied > TIDY_LIMIT_S:
                    print(f"[queue {time.strftime('%H:%M:%S')}] the cleaning, pid {tidy.pid}, was still at it after {TIDY_LIMIT_S / 60:.0f} minutes and is ended", flush=True)
                    tidy.kill()
            elif hold or emptying or any(alone(j) for j in jobs(RUNNING) if 'type' in j):
                pass  # a measurement has the machine to itself
            elif (measure or over > cleaned and at - tidied > TIDY_AFTER_S) and (RUNNER / 'nexus-tidy.py').exists():
                tidied, whole, cleaned = at, at if measure else whole, over
                tidy = subprocess.Popen(['nice', '-n', '15', sys.executable, '-I', str(RUNNER / 'nexus-tidy.py'), *(['--all'] if measure else [])], stdin=subprocess.DEVNULL, stderr=subprocess.STDOUT)
        if not ending:
            box.look()
            now = [j for j in jobs(RUNNING) if 'type' in j and not j.get('host')]  # another worker's too, while it finishes
            away = issues_away()
            kinds, fresh = [slot_kind(j) for j in now], [slot_kind(j) for j in now if time.time() - j.get('started', 0) < 25]
            long_runs = sum(is_long_run(j) for j in now)
            started, held = 0, False
            order, accept = in_order()
            for j in order:
                if j.get('aside_since') and waits_for_night(j):
                    begins, ends = night_hours()
                    if not begins <= j['aside_since'] < ends:
                        change(j['id'], without=('aside_since',))  # that was by day, and it has a night before it
                    elif not night_left():
                        never_calm(j)
            order = [j for j in order if not j.get('away') and not waits_for_night(j)]  # those for another Mac are none of this worker's business
            written = folders_in_use()
            order = [j for j in order if writes_to(j) not in written]  # it goes when the one that writes there has ended, and holds up nobody till then
            (by, why), quiet = holds(box), quiet_for(now)
            up = time.time() - begun
            short = nexus_space.stops(stopped=bool(short), up=up)
            nexus_space.news(short, len(kinds), len(order), append_end)
            # Those that could start now. One that the gate holds as well would only take the box from a measurement.
            release = [j for j in order if rank(j, accept)[0][0] == 0 and may_pass(j, why, short, kinds, up)]
            for jid, (job, child, log, _) in list(live.items()):
                if alone(job) and release:  # a release does not wait for a measurement: it runs again later
                    os.killpg(child.pid, signal.SIGTERM)
                    try:
                        child.wait(timeout=40)
                    except subprocess.TimeoutExpired:  # the release does not wait for a job that ignores the request
                        os.killpg(child.pid, signal.SIGKILL)
                        child.wait()
                    del live[jid]
                    wait_again({**{k: v for k, v in job.items() if k not in ('worker', 'pid', 'started')}, 'cut': job.get('cut', 0) + 1})
                    kinds.remove('cost')
                    print(f"[queue {time.strftime('%H:%M:%S')}] {jid} was cut off for {release[0]['id']} and waits again", flush=True)
            line, cost_next = order, None  # the job that the box is emptied for
            if hold:
                hold['empty'] = None if kinds else hold['empty'] or time.time()
                cost_next = next((j for j in order if j['id'] == hold['id']), None)
                if not cost_next:  # it has started, or was dropped
                    hold = None
                elif time.time() - held_at > HOLD_S or hold['empty'] and time.time() - hold['empty'] > HOLD_EMPTY_S:
                    print(f"[queue {time.strftime('%H:%M:%S')}] {hold['id']} held the line for {(time.time() - held_at) / 60:.0f} minutes: load {load_now():.0f}, {len(kinds)} of ours still running", flush=True)
                    hold = cost_next = None
            nexus_space.stays_open(held=not short and bool(hold or emptying or 'cost' in kinds))
            if why or short or quiet:
                by, says = '+'.join(filter(None, ('space' if short else '', 'release' if quiet else '', by))), ' and '.join(filter(None, (short, quiet, why)))
                if not gate or gate['by'] != by:  # once for each hold, and again when what holds it changes
                    print(f"[queue {time.strftime('%H:%M:%S')}] held: {says}, so no new job starts; {len(kinds)} running finish, {len(order)} wait", flush=True)
                gate = {'since': gate['since'] if gate else time.time(), 'by': by, 'why': says, 'seen': time.time()}
                put(GATE, gate)
                if quiet:  # In every lane. A measurement waits too, also one marked `first`: it cannot start beside the
                    # suite, and at its turn it would keep the release's checks behind it from starting.
                    order, line = ([j for j in some if rank(j, accept)[0][0] == 0 and not alone(j)] for some in (order, line))
                    cost_next = None
                if why or short:
                    order = [j for j in order if may_pass(j, why, short, kinds, up)][:1]
            elif gate:
                print(f"[queue {time.strftime('%H:%M:%S')}] clear after {(time.time() - gate['since']) / 60:.0f} minutes held: jobs start again", flush=True)
                gate = None
                GATE.unlink(missing_ok=True)
            ahead = False  # does a job that goes before this one still wait?
            film = False  # does a marked film wait for its place among the captures?
            for job in order:
                kind = job['type']
                if cost_next and job['id'] != cost_next['id'] and not (for_night(cost_next) and (operators(job) or rank(job, accept)[0][0] == 0)):
                    continue  # what goes before it has had its turn above, and at night the release operator's jobs go on
                if held and (kind != 'run' or kinds.count('run') >= RUNS_PAST_HELD):
                    ahead = True
                    continue
                if started >= 2:
                    break  # two at a time, then look again at what the box has left
                if kind == 'capture' and lane(job) in away and not job.get('next') and rank(job, accept)[0][0] > 0 and may_be_lent(job):
                    continue  # its pictures are being made on the other Mac
                if alone(job):
                    # Its turn has come when nothing that goes before it still waits. From then on nothing else starts:
                    # what is running finishes, the cost run goes alone, and the queue goes on when it ends. At night that
                    # wait has a limit (HOLD_S); by day only the release operator has cost runs. nexus-alone.py then closes
                    # the lanes, and a suite that had started but not yet taken its slot would be shut out until the
                    # measurement ends, which is why nothing of ours may be running when it starts.
                    jid = job['id']
                    if isinstance(aside.get(jid), tuple) and aside[jid][0] == over and time.time() < aside[jid][1]:
                        continue  # it stood aside, and no job of ours has ended since
                    if ahead:
                        continue
                    beside = outside()
                    if beside:
                        if aside.get(jid) != 'outside':
                            print(f"[queue {time.strftime('%H:%M:%S')}] {jid} waits for a job that did not come through the queue: {'; '.join(beside)}", flush=True)
                        aside[jid] = 'outside'
                        continue
                    if aside.get(jid) == 'outside':
                        del aside[jid]
                    # A frame cost taken above the core count is not a measurement, so it does not take the box for
                    # one: twelve minutes of a thirty deep line for a line that says UNMEASURED. It is asked here, at
                    # its turn, before the queue is held for it, and again at the moment it would start.
                    load = load_now()
                    if load > os.cpu_count() or kinds and for_night(job):
                        if not hold and for_night(job) and time.time() - held_at > HOLD_EVERY_S:
                            overtaken = outdated(job)
                            if overtaken:  # it would hold the line only to be skipped
                                if taken(job):
                                    skip(job, overtaken)
                                continue
                            hold, held_at = {'id': jid, 'empty': None}, time.time()
                            HELD.touch()
                            aside.pop(jid, None)
                            print(f"[queue {time.strftime('%H:%M:%S')}] {jid} holds the line for {HOLD_S / 60:.0f} minutes at most: load {load:.0f} on {os.cpu_count()} cores, {len(kinds)} of ours running", flush=True)
                        if hold and hold['id'] == jid:
                            cost_next = job
                            continue
                        since = job.setdefault('aside_since', time.time())
                        if time.time() - since > ASIDE_LIMIT_S and not for_night(job):  # at night it has until the night ends
                            never_calm(job)
                            continue
                        if not change(jid, aside_since=since):
                            continue  # dropped a moment ago
                        if jid not in aside:
                            print(f"[queue {time.strftime('%H:%M:%S')}] {jid} stands aside: load {load:.0f} on {os.cpu_count()} cores, {len(kinds)} of ours running, so it would not be a measurement", flush=True)
                        # Tried again when a job this worker started ends, and every ASIDE_RETRY_S besides, which covers
                        # an empty line and jobs that another worker is finishing.
                        aside[jid] = (over, time.time() + ASIDE_RETRY_S)
                        continue
                    if kinds:  # one of the release operator's, which no hold limits
                        cost_next = job
                        continue
                    aside.pop(jid, None)
                else:
                    light = kind != 'run' or may_be_fast(job)
                    fits = room(kind, kinds, fresh, box, memory, film, light=light, long_runs=long_runs)
                    if kind == 'film' and fits != 'yes' and (job.get('first') or job.get('next')):
                        film = True
                    active_kind = kinds.count('run') + kinds.count('fast') if kind == 'run' else kinds.count(kind)
                    long_cap_ok = kind != 'run' or light or long_runs < min(MOST_LONG_RUN, MOST['run'])
                    if fits == 'full' and rank(job, accept)[0][0] == 0 and active_kind < MOST[kind] and long_cap_ok:
                        fits = 'yes'  # a release does not wait for idle cores
                    if fits == 'full' and time.time() - job['added'] > 600:
                        held = kind != 'run'  # it has waited long enough: only a `run` slips in front of it now
                        ahead = True
                        continue
                    if fits != 'yes':
                        ahead = True
                        continue
                if nexus_space.stops(kinds) and not may_pass_space(job, kinds, up):
                    break  # those that run may still write as much as is left: the next one starts when one of them has ended
                if not start(job, accept, kinds, fresh, past=why):
                    continue  # dropped a moment ago, or skipped as stale
                if is_long_run(job):
                    long_runs += 1
                started += 1
                if quiet_for([job]):  # nothing starts behind it in this pass, in no lane; its own jobs do in the next one
                    line = []
                    break
                if alone(job):
                    break
            # The fast lane, after the ordinary line had its turn. `line` is the whole line: `order` is empty while the
            # gate holds, and during a release quiet hold `line` is already filtered to release-priority non-alone jobs.
            # Nothing starts here while a cost run runs or waits for the box to empty.
            fast_cap = fast_slots_now(load_now())
            run_cap = max(MOST['run'], fast_cap)
            if not cost_next and 'cost' not in kinds and fast_cap > 0:
                for job in line:
                    if (short or nexus_space.stops(kinds)) and not may_pass_space(job, kinds, up):
                        continue
                    if kinds.count('fast') >= fast_cap or kinds.count('run') + kinds.count('fast') >= run_cap or sum(GIB[k] for k in kinds) + GIB['fast'] > memory:
                        break
                    if may_be_fast(job):
                        start(job, accept, kinds, fresh, fast=True)
            if cost_next:
                emptying = emptying or time.time()
                put(EMPTIES, {'since': emptying, 'id': cost_next['id'], 'running': len(kinds), 'seen': time.time()})
            else:
                emptying = None
        time.sleep(2)
    drain.unlink(missing_ok=True)
    if gate:
        GATE.unlink(missing_ok=True)  # the next worker writes its own


def main(argv=None):
    argv = sys.argv[1:] if argv is None else argv
    what, rest = (argv[0] if argv else ''), argv[1:]
    if what == 'space' and rest[:1] == ['disk']:  # it looks where the queue is itself, and makes nothing there
        sys.exit(nexus_space.main(rest))
    try:  # A machine that never had a queue gets one here. One whose queue lies on a disk of our own does not get a second one when the way to it is lost.
        if os.path.lexists(ROOT) or nexus_space.settings().get('own_disk'):
            nexus_space.queue_is_there()
    except (OSError, ValueError, TypeError) as e:
        sys.exit(f'NEXUS QUEUE LOST: {ROOT} cannot be taken for the queue ({type(e).__name__} {e}). Nothing was made and nothing was changed. Mend the link, or the disk')
    for folder in (WAITING, RUNNING, DONE, RESULTS):
        folder.mkdir(parents=True, exist_ok=True)
    who = rest[1] if what in ('drop', 'next') and rest[:1] == ['--by'] and len(rest) > 2 else None
    if who:
        rest = rest[2:]
    if what in ('wait', 'drop', 'first', 'next', 'release', 'returned', 'lend', 'lent', 'beat') and rest and not PLAIN.fullmatch(rest[0]):
        sys.exit(f'{rest[0]!r} is not the id of a job or the name of a machine')
    if what == 'add' and rest:
        by, said, replaces, needs = None, set(), None, None
        while len(rest) > 2 and rest[0] in ('--by', '--base', '--here', '--away', '--night', '--alone', '--keep-older', '--replaces', '--needs'):  # before the kind of job, so a job's own arguments are never read
            if rest[0] == '--by':
                by, rest = rest[1], rest[2:]
            elif rest[0] == '--replaces':
                replaces, rest = rest[1], rest[2:]
                if not PLAIN.fullmatch(replaces):
                    sys.exit(f'{replaces!r} is not the id of a job')
            elif rest[0] == '--needs':
                needs, rest = (needs or []) + ([] if rest[1] == 'none' else [i.removesuffix('.tgz') for i in rest[1].split(',')]), rest[2:]
                if not all(re.fullmatch(nexus_keep.RESULT, i) for i in needs):
                    sys.exit(f"--needs takes the ids of jobs with commas between them, or none, and not {' '.join(needs)}")
            else:
                said.add(rest[0])
                rest = rest[1:]
        if not by:
            print('no --by <thread id>: nobody can be told when this job ends', file=sys.stderr)
        with nexus_keep.locked():  # no archive loses its pictures between the look at what this job needs and the moment it stands in the line
            add(rest[0], rest[1:], by=by, base='--base' in said, here='--here' in said, away='--away' in said, night='--night' in said, lone='--alone' in said, replaces=replaces, needs=needs, keep_older='--keep-older' in said)
    elif what == 'list':
        show()
    elif what == 'ended' and (not rest or rest[0] == '--since' and len(rest) == 2 and rest[1].isdigit()):
        tell_ended(int(rest[1]) if rest else None)
    elif what == 'stale':
        stale(rest[0] if rest else None)
    elif what == 'wait' and rest:
        if not all(PLAIN.fullmatch(i) for i in rest):
            sys.exit(f'one of these is not the id of a job: {" ".join(rest)}')
        wait(list(dict.fromkeys(rest)))
    elif what == 'drop' and rest:
        job = waiting_job(rest[0])
        try:  # as a replaced one goes: it leaves a result, so whoever added it can find out
            os.rename(WAITING / f'{rest[0]}.json', RUNNING / f'{rest[0]}.json')
        except FileNotFoundError:
            waiting_job(rest[0])  # it has just started, and this says so and ends
        finish(job, None, 'dropped', f"NEXUS DROPPED {rest[0]}: withdrawn before it started, {'because ' + ' '.join(rest[1:]) if rest[1:] else 'no reason given'}", who)
        print(f'{rest[0]} withdrawn')
    elif what in ('first', 'next') and rest:
        job = waiting_job(rest[0])
        if what == 'first' and job.get('by') not in listed('operator'):  # on 24 December 2026 ten lanes had marked their own work so
            sys.exit(f"`first` is for the release operator's jobs, and {rest[0]} was added {'by ' + job['by'] if job.get('by') else 'without --by'}. Nothing was changed.\n"
                     f'To go right behind the release, on the coordinator\'s word: python3 ~/mira-runner/nexus-queue.py next --by <your thread id> {rest[0]} <whose word>\nWhat cannot wait for that is a question for the coordinator.')
        if what == 'next' and not (who and rest[1:]):  # eight of eleven marks that evening could not be traced to anybody's word
            sys.exit(f'a mark says who set it and on whose word, so nothing was changed: python3 ~/mira-runner/nexus-queue.py next --by <your thread id> {rest[0]} <whose word>')
        if not change(rest[0], **{what: True}, **({'marked': {'by': who, 'at': time.time(), 'word': ' '.join(rest[1:])}} if what == 'next' else {})):
            waiting_job(rest[0])  # it has started or ended, and this says so and ends
            sys.exit(f'somebody else was changing {rest[0]} at that moment, so nothing was changed. Try again')
        print(f'{rest[0]} goes {what}')
    elif what == 'release' and rest:
        state = next((d for d in (WAITING, RUNNING, DONE) if (d / f'{rest[0]}.json').exists()), None)
        if state is None:
            sys.exit(f'no job {rest[0]}')
        if state != WAITING:  # on a quiet box it starts within seconds of `add`
            print(f"{rest[0]} {'is running already' if state == RUNNING else 'has ended already'}, so there is nothing to speed up. Go on with: wait {rest[0]}")
            sys.exit(0)
        job = waiting_job(rest[0])
        if not release_suite(job):
            sys.exit(f"{rest[0]} is not the suite of a release branch ({job.get('type')}, {job.get('branch') or 'no branch'}), so it waits at the gate like every other job")
        if not change(rest[0], release=True):
            waiting_job(rest[0])  # it has started or ended, and this says so and ends
            sys.exit(f'somebody else was changing {rest[0]} at that moment, so nothing was changed. Try again')
        print(f'{rest[0]} is a release\'s: it starts at {time.strftime("%H:%M", time.localtime(job["added"] + RELEASE_WAITS_S))} at the latest, or when no other suite runs after that')
    elif what == 'keep':
        nexus_keep.main(rest)
    elif what == 'space' and rest[:1] in (['pass'], ['quiet']):
        if rest[0] == 'pass' and not rest[2:]:
            sys.exit('say which job, and on whose word: space pass <job id> <whose word>')
        if rest[0] == 'quiet' and len(rest) != 3:
            sys.exit('say which job, and past which hold: space quiet <job id> <hold id>')
        waiting_job(rest[1])
        if rest[0] == 'quiet' and nexus_space.held().get('id') != rest[2]:
            sys.exit(f'{rest[2]} does not hold the queue, so nothing was changed')
        if not change(rest[1], **({'space': ' '.join(rest[2:])} if rest[0] == 'pass' else {'quiet': rest[2]})):
            waiting_job(rest[1])  # it has started or ended, and this says so and ends
            sys.exit(f'somebody else was changing {rest[1]} at that moment, so nothing was changed. Try again')
        print(f'{rest[1]} starts {"however short the disk is" if rest[0] == "pass" else f"past {rest[2]}, but not while a disk is short"}, when its turn comes')
    elif what == 'space':
        nexus_space.main(rest, [slot_kind(j) for j in jobs(RUNNING) if 'type' in j])
    elif what in ('accept', 'urgent', 'away', 'operator', 'closed'):
        if rest:  # by name, so that nobody clears the coordinator's list while adding to it
            if rest[0] not in ('add', 'remove') or len(rest) < 2:
                sys.exit(f'the coordinator keeps this list: {what} add <...>, {what} remove <...>, or {what} alone to see it')
            given = {r.lstrip('#') for r in rest[1:]}
            if what == 'closed':  # a wrong name would close nothing and say nothing
                given = {g.lower() for g in given}
                unknown = given - set(hosts()) - listed(what)
                if unknown:
                    sys.exit(f"no machine here is called {' or '.join(sorted(unknown))}, so nothing was changed. Known: {' '.join(sorted(hosts())) or 'none'}")
            now = listed(what) | given if rest[0] == 'add' else listed(what) - given
            (ROOT / what).write_text(' '.join(sorted(now)) + '\n')
        print(f'{what}:', ' '.join(sorted(listed(what))) or 'none')
    elif what == 'adopt':  # once: hand the jobs a worker of the first version has not started to this one
        for j in jobs(WAITING):
            if 'type' not in j:
                kind = kind_of(j['kind'], j['args'])
                put(WAITING / f"{j['id']}.json", describe({**j, 'kind': 'v2', 'type': kind}))
    elif what == 'quiet':
        if rest and rest != ['off']:
            sys.exit('there are no quiet times any more: a cost run takes its turn like any other job and has the box to itself only while it runs')
        (ROOT / 'quiet').unlink(missing_ok=True)  # one left by an older version
        print('no quiet time is set, and none can be')
    elif what == 'lend' and len(rest) == 2:  # these three are nexus-away.py's
        lend(*rest)
    elif what == 'lent' and len(rest) == 3:  # asked before a result is sent once more
        sys.exit(0 if is_lent(*rest) else NOT_YOURS)
    elif what == 'beat' and rest:
        beat(rest[0], say=' '.join(rest[1:]))
    elif what == 'returned' and (len(rest) == 2 and rest[1] == 'again' or len(rest) == 4 and re.fullmatch(r'\d+\.\d+', rest[3])):
        returned(*rest)
    elif what == 'drain':
        (ROOT / f"drain-{(ROOT / 'worker-3.lock').read_text().strip()}").touch()
    elif what == 'work':
        opts = dict(zip(rest[::2], rest[1::2]))
        work(float(opts.get('--hours', 10)), float(opts.get('--memory', DEFAULT_MEMORY_GIB)))
    else:
        sys.exit(__doc__)


if __name__ == '__main__':
    main()
