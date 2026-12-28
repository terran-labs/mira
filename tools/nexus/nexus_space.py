"""nexus_space.py: nothing new starts while the disk is short (#1066). On 24 December 2026 the disk of Nexus had hours left, and the owner
asked that it never comes to that again.

  nexus-queue.py space                                              what is free, what our home folder holds, the limits, and what waits
  nexus-queue.py space set <limit>=<number>... -- <whose word>      change limits of this machine. They stand in ~/mira-runner/limits.json
  nexus-queue.py space tell <thread id>                             who hears it when the jobs stop, and when they go on
  nexus-queue.py space disk <folder>                                the folder on a disk of our own in which the queue lies, and our other
                                                                    folders may. Move the queue there first and leave a link to it
  nexus-queue.py space pass <job id> <whose word>                   let this one job start all the same, however short the disk is
  nexus-queue.py space hold <minutes> -- <whose word>               hold the queue by hand, whatever is free: no new job starts until the minutes are over
                                                                    or it is opened. Prints the id of the hold. There is one at a time
  nexus-queue.py space open <hold id>                               end that hold. Another one that came after it stays
  nexus-queue.py space quiet <job id> <hold id>                     let this one job start past that hold and no other, and only while the disks have room

A new job starts only while so much of the disk is free, whoever fills it: `free_gib`, or `free_percent` of a disk so small that this is less.
That goes for the disk of the queue and, when our home folder lies on another one, for that as well. What runs already may still write, so WRITES
of each counts as gone. And it starts only while our home folder holds no more than `home_gib`, all of it, whoever put it there. When nothing can be measured, that counts as too much; a single folder that nobody may open is named and counts
as nothing. A queue that is not there, such as a link to a disk that is gone, is no room either. The jobs that run finish, and those that wait keep their places.

nexus-tidy.py cleans after every job and when this stops them. It never removes what it has a reason to keep, whatever the limits say: when
the rest is too much, the jobs stay stopped, and the thread named with `tell` hears it at once, with the sizes. Then somebody clears something
by hand, raises a limit, or lets one job through."""
import fcntl
import json
import math
import os
import subprocess
import time
from pathlib import Path

HOME = Path.home()
ROOT = HOME / 'mira-queue'
SETTINGS = HOME / 'mira-runner/limits.json'  # each machine its own; install-runner.sh leaves it alone
SIZES = ROOT / 'space.json'  # what our home folder held when nexus-tidy.py last measured it
TOLD = ROOT / 'space-told'  # what `news` said last
OPEN = ROOT / 'open.json'  # when the queue went on: [[from, to], ...]
HOLD = ROOT / 'hold.json'  # the hold by hand: its id, until when, and on whose word
HELD = 'held by hand'  # how the reason begins when that is what stops the jobs
LIMITS = {'free_gib': 30, 'free_percent': 15, 'home_gib': 140, 'builds_gib': 8, 'builds_most': 10, 'builds_hours': 2, 'folder_minutes': 10, 'pictures_hours': 12,
          'released_hours': 24, 'small_pictures_hours': 24, 'scratch_hours': 48, 'temp_hours': 24, 'small_days': 14, 'results_days': 7}
# GiB that a job may write before it ends: its checkout, its folder, the archive of that, a browser's own files. Set high and not measured.
WRITES = {'suite': 1, 'capture': 1, 'film': 4, 'run': 1, 'fast': 1, 'rest': 1, 'cost': 1}
AGAIN_GIB = 2  # so much better than the limit it has to be before jobs start again, or they would stop and start by turns
LOW_GIB = 10  # and so far above the limit the one who is told hears it for the first time
OPEN_EVERY_S = 60  # how often it is written down that the queue goes on
HOLD_MOST = 240  # minutes that a hold by hand may last
KNOWN_S = 4 * 3600  # a measurement is good for so long: it is made every half hour, but not beside a frame cost run
MEASURE_S = float(os.environ.get('NEXUS_MEASURE_S') or 600)  # and so long a worker that has just begun may take for its first one


def settings():
    try:
        said = json.loads(SETTINGS.read_text())
    except FileNotFoundError:
        return {}
    if not isinstance(said, dict):
        raise ValueError(f'{SETTINGS} is not what this script writes')
    return said


def limits():
    return {k: float(settings().get(k, v)) for k, v in LIMITS.items()}


def moved():
    """Our folders on another disk that a link right in our home folder leads to: since 27 December 2026 more and more of ours lies on a disk of our
    own, and the old paths go on working. A link to something that is not ours, or to a file, is none."""
    real, found = Path(os.path.realpath(HOME)), []
    for e in os.scandir(real):
        try:
            if e.is_symlink() and e.is_dir() and e.stat().st_uid == os.getuid() and real not in (p := Path(os.path.realpath(e.path))).parents and p != real:
                found.append(p)
        except OSError:
            continue  # it leads nowhere
    return found


def homes():
    """Where our folders may lie: in our home folder, and in that on a disk of our own which `own_disk` in limits.json names."""
    own = settings().get('own_disk')
    fits = isinstance(own, str) and os.path.isdir(own) and os.path.realpath(own) == own and os.stat(own).st_uid == os.getuid()
    return [Path(os.path.realpath(HOME)), *([Path(own)] if fits else [])]


def lies(name):
    """Where this folder of ours really is when a cleaning may remove something in it, or None. It has its own name right in one of homes(). A link to
    anything else, also to another folder of ours, would bring what lies there under the wrong rule."""
    real = Path(os.path.realpath(HOME / name))
    return real if real.is_dir() and real in [home / name for home in homes()] else None


def queue_is_there(own=None):
    """An error when the queue is no folder, or not where it has to be. Once `space disk` has named a disk of our own it lies there, and ~/mira-queue
    leads to it, with the folders of a queue that has worked before. When the link is gone or leads elsewhere, or an empty folder stands there, a new
    queue would take jobs while the old one with its jobs and its hold is out of sight. `own` is the disk that somebody is about to name."""
    os.scandir(ROOT).close()
    own = own or settings().get('own_disk')
    if own and os.path.realpath(ROOT) != os.path.join(own, ROOT.name):
        raise OSError(f'it is {os.path.realpath(ROOT)}, and it has to lie in {own}')
    for part in ('waiting', 'running', 'done', 'results') if own else ():
        os.scandir(ROOT / part).close()


def disks(queue=True):
    """[(GiB free to us, GiB in all, which one), ...]: the disk of the queue, where nearly all is written, and that of our home folder when it is
    another one. Since 28 December 2026 the queue of Nexus lies on a disk of our own, but what a job writes for the moment (~/.tmp) still goes to the
    one that we share with others, and that one must not run full either. While there is one disk it needs no name. On a Mac that only takes work
    from a queue elsewhere `queue` is False, and our home folder alone is asked. Whatever cannot be right is an error, and so no room. In this
    script's own test a file says the numbers, those of the queue first."""
    if queue:
        queue_is_there()
    given = os.environ.get('NEXUS_FREE_FOR_TEST')
    if given:
        said = [float(x) for x in Path(given).read_text().split()]
        if len(said) not in (2, 4):
            raise ValueError(f'{len(said)} numbers')
        found = list(zip(said[::2], said[1::2]))
    else:
        found = []
        for p in {os.stat(p).st_dev: p for p in ([ROOT, HOME] if queue else [HOME])}.values():
            s = os.statvfs(p)
            found.append((s.f_bavail * s.f_frsize / 2**30, s.f_blocks * s.f_frsize / 2**30))
    for free, total in found:
        if not (0 <= free <= total < math.inf and total > 0):  # a number that is none fails every comparison
            raise ValueError(f'{free} of {total} GiB cannot be')
    names = [' on the disk of the queue', ' on the disk of our home folder'] if len(found) > 1 else ['']
    return [(free, total, name) for (free, total), name in zip(found, names)]


def least(total, most=None):
    most = most or limits()
    return min(most['free_gib'], most['free_percent'] / 100 * total)


def by_hand(total):
    """What somebody said who made this disk stop earlier than it would by itself. On 27 December 2026 the queue was held for a release suite that way,
    and three lanes read a full disk."""
    why = settings().get('free_word')
    return f' (set by hand on {why})' if why and least(total) > least(total, LIMITS) else ''


def sizes():
    try:
        said = json.loads(SIZES.read_text())
        return said if {'at', 'home', 'kinds'} <= set(said) else {}
    except (OSError, ValueError, TypeError):
        return {}


def held():
    """The hold by hand that is in force, {'id', 'until', 'word'}, or {}. It ends at its time also when whoever made it is gone."""
    try:
        said = json.loads(HOLD.read_text())
    except FileNotFoundError:
        return {}
    if not (isinstance(said, dict) and all(isinstance(said.get(k), str) and said[k] for k in ('id', 'word')) and type(said.get('until')) in (int, float) and 0 < said['until'] < 1e11):
        raise ValueError(f'{HOLD} is not what `space hold` writes')
    return said if time.time() < said['until'] else {}


def way_past(why, jid='<job id>'):
    """What lets one job start although `why` stops the others. For a hold by hand that is not the word that goes past a short disk as well."""
    return f"space quiet {jid} {held().get('id', '<hold id>')}" if why.startswith(HELD) else f'space pass {jid} <whose word>'


def hold(what, said):
    """`space hold` and `space open`, one at a time. Nobody ends or replaces a hold that is not their own."""
    with open(ROOT / 'hold.lock', 'a') as turn:
        fcntl.flock(turn, fcntl.LOCK_EX)
        try:
            now = held()
        except (ValueError, TypeError) as e:
            raise SystemExit(f'nothing was changed: {e}. Look at {HOLD}, and remove it when it is nobody\'s')
        until = f"{now['id']} holds the queue until {time.strftime('%H:%M', time.localtime(now['until']))}: {now['word']}" if now else ''
        if what == 'open':
            if now.get('id') == said:
                HOLD.unlink()
                return print(f'{said} is over')
            return print(f'{said} does not hold the queue, so nothing was changed' + (f'. {until}' if now else ''))
        if now:
            raise SystemExit(f'nothing was changed, because {until}')
        minutes, word = said
        name = f"hold-{time.strftime('%m%d-%H%M%S')}-{os.getpid()}"
        draft = HOLD.with_name(f'.hold.json.{os.getpid()}')
        draft.write_text(json.dumps({'id': name, 'until': time.time() + minutes * 60, 'word': word}))
        os.replace(draft, HOLD)
        print(name)


def stops(running=(), stopped=False, up=0, queue=True, past=None):
    """Why no new job may start beside those of the kinds in `running`, or ''. `stopped` says that it was so a moment ago, `up` for how many seconds
    the worker has been there, `queue` is as in disks(), and `past` is the hold by hand that does not count here, while that one is in force."""
    better = AGAIN_GIB if stopped else 0
    try:
        there, most, known = disks(queue), limits()['home_gib'], sizes()
        for free, total, which in there:
            if free < least(total) + better:
                return f'{free:.1f} of {total:.0f} GiB are free{which}, and {least(total) + better:.0f} have to be{by_hand(total)}'
        if queue:  # where there is no queue, our home folder is somebody's own as well, and nobody measures it
            if time.time() - known.get('at', 0) < KNOWN_S:
                if known['home'] > most - better:
                    return f"our home folder holds {known['home']:.0f} GiB, and {most - better:.0f} is the most"
            elif up > MEASURE_S:
                return 'our home folder ' + (f"was last measured at {time.strftime('%H:%M on %d %B', time.localtime(known['at']))}, and that is too long ago" if known else 'has never been measured')
        writes = sum(WRITES[k] for k in running)
        for free, total, which in there:  # nobody knows which of the two a job will fill, so each has to have room for all of it
            if running and free - writes < least(total) + better:
                return f'{free:.1f} of {total:.0f} GiB are free{which}, the {len(running)} that run may still write {writes}, and {least(total) + better:.0f} have to stay free{by_hand(total)}'
        now = held()
        if now.get('id') != past:
            return f"{HELD} until {time.strftime('%H:%M', time.localtime(now['until']))}, the disks have room: {now['word']}" if now else 'the hold that this job may pass is over'
    except (OSError, ValueError, KeyError, TypeError) as e:
        return f'what is free, or the limit for it, cannot be read ({type(e).__name__} {e})'
    return ''


def news(why, running, waiting, send):
    """Tell the thread named with `tell` once when the disk stops the jobs, when it soon may, and when they go on. `send` puts it among the ends
    of the jobs, because that is what the program that tells threads reads. It looks once a minute and passes on 300 letters, so this is the news
    of the stop and not what stops anything."""
    was = TOLD.read_text() if TOLD.exists() else 'clear'
    try:
        free, total, which = min(disks(), key=lambda d: d[0] - least(d[1]))  # the one that is closest to its limit
        left = f'{free:.1f} of {total:.0f} GiB are free{which}'
        floor, tell = least(total), settings().get('tell')
        low = free < floor + LOW_GIB + (AGAIN_GIB if was == 'low' else 0)
    except (OSError, ValueError, TypeError) as e:
        left, floor, tell, low = f'what is free cannot be read ({type(e).__name__})', 0, None, True
    now = 'held' if why.startswith(HELD) else 'stop' if why else 'low' if low else 'clear'  # a disk that gets short during a hold is news of its own
    if now == was:
        return
    if now != 'clear' or was in ('stop', 'held'):
        said = (f'NEXUS QUEUE HELD: {why}. No new job starts, {running} running finish, {waiting} wait' if now == 'held'
                else f'NEXUS SPACE STOP: {why}. No new job starts, {running} running finish, {waiting} wait. If the cleaning is not enough: clear something, or `space pass <job id> <whose word>`' if why
                else f'NEXUS SPACE CLEAR: jobs start again, {left}' if was in ('stop', 'held') else f'NEXUS SPACE LOW: {left}, and under {floor:.0f} no new job starts')
        send({'id': time.strftime('space-%m%d-%H%M%S'), 'type': 'space', 'name': f'disk-{now}', 'rc': now, 'by': tell, 'host': None,
              'started': time.time(), 'finished': time.time(), 'commit': None, 'ended_by': None, 'line': f'{said}. Ours in GiB: {by_size()}'[:300], 'doubt': None, 'log': str(SIZES), 'result': None})
    TOLD.write_text(now)


said_last = ''  # what the worker said in its last round: 'open', 'held', or nothing yet


def stays_open(held=False):
    """Said by the worker in every round: it writes down that the queue goes on, once a minute. Only that time counts against a picture. The time in
    which a measurement has the machine alone or the line waits for one (`held`) does not, and neither does a gap of more than five minutes, in which
    no worker ran. Busy cores are no such hold: on 24 December 2026 they held the line for 21 of 39 minutes, and twelve hours would have been a whole
    day. A disk stop is none either: the cleaning is what ends it, and it would wait for a clock that stands still (the coordinator, 25 December
    2026). A full disk does not end the worker: what is not written down does not count. A damaged file is begun anew, and so are the 12 hours of
    every picture."""
    global said_last
    before, said_last = said_last, 'held' if held else 'open'
    if held and before != 'open':
        return
    now = time.time()
    try:
        try:
            times = [[float(begin), float(end)] for begin, end in json.loads(OPEN.read_text())]
        except (FileNotFoundError, ValueError, TypeError):
            times = []
        since = now - times[-1][1] if times else 300
        if before != 'held' and since < 300:
            if since < OPEN_EVERY_S and not held:
                return
            times[-1][1] = now
        elif held:
            return
        else:
            times.append([now, now])
        draft = OPEN.with_name(f'.open.json.{os.getpid()}')
        draft.write_text(json.dumps(times[-5000:]))  # four days, if the line is held fifty times an hour
        os.replace(draft, OPEN)
    except OSError:
        said_last = 'held'  # what comes next is not joined to what was written last


def open_since(then, times=None):
    """For how many seconds since then the queue went on. An error when nobody can say. Who asks for thousands of files reads OPEN once."""
    return sum(max(0, end - max(begin, then)) for begin, end in (json.loads(OPEN.read_text()) if times is None else times))


def measure():
    """What each thing in our home folder takes, in GiB. The packages of a build and of a checkout are clones of those in mira-nm and take no
    room of their own, but `du` counts them each time: on 24 December 2026 it saw 157 GiB of builds where there were 20."""
    there = {p.name: p for p in moved()}  # `du` counts a link as nothing, so these are asked by their own path
    cloned = [there.get(n, HOME / n) for n in ('mira-builds', 'mira-wt.noindex') if (HOME / n).is_dir()]
    found, shut = {}, []  # one that nobody may open counts as nothing and is named: it must not stop every job of everybody
    for some, options in (([p for n in HOME.iterdir() for p in [there.get(n.name, n)] if p not in cloned], []), (cloned, ['-I', 'node_modules'])):
        said = subprocess.run(['du', '-skx', *options, '--', *map(str, some)], capture_output=True, text=True, errors='replace', timeout=900).stdout if some else ''
        for line in said.splitlines():
            size, _, path = line.partition('\t')
            found[path] = int(size) / 2**20
        shut += [p.name for p in some if str(p) not in found and os.path.lexists(p)]
    if not found:
        raise OSError('du says nothing of our home folder')
    known = {'at': time.time(), 'home': sum(found.values()), 'shut': sorted(shut), 'kinds': {os.path.basename(p): round(s, 5) for p, s in sorted(found.items(), key=lambda x: -x[1])}}
    remember(known)
    return known


def remember(known):
    draft = SIZES.with_name(f'.space.json.{os.getpid()}')
    draft.write_text(json.dumps(known))
    os.replace(draft, SIZES)


def freed(name, gib):
    """nexus-tidy.py removed so much of this folder. Until the next measurement the old numbers would have it remove as much again."""
    known = sizes()
    if gib and name in known.get('kinds', {}):
        gib = min(gib, known['kinds'][name])
        known['kinds'][name] -= gib
        known['home'] -= gib
        remember(known)


def by_size(most=12):
    """The largest things in our home folder, for whoever has to decide what goes."""
    known = sizes()
    shut = f"; not counted, because nobody may open it: {' '.join(known['shut'][:3])}" if known.get('shut') else ''
    return (', '.join(f'{name} {size:.1f}' for name, size in list(known.get('kinds', {}).items())[:most]) or 'not measured') + shut


def change(more):
    draft = SETTINGS.with_name(f'.limits.json.{os.getpid()}')
    draft.write_text(json.dumps({**settings(), **more}, indent=1) + '\n')
    os.replace(draft, SETTINGS)


def show(running=()):
    known = sizes()
    for free, total, which in disks():
        print(f'{free:.1f} of {total:.0f} GiB are free{which}, and {least(total):.0f} have to stay free')
    print(f"our home folder: {known['home']:.0f} of {limits()['home_gib']:.0f} GiB at {time.strftime('%H:%M', time.localtime(known['at']))}: {by_size()}" if known else 'our home folder has not been measured')
    print('limits:', ' '.join(f'{k}={v:g}' for k, v in limits().items()), '' if settings() else '(nobody has changed any)')
    if settings().get('word'):
        print('last changed', settings()['word'])
    print('our folders may lie in', ' and '.join(map(str, homes())))
    if held():
        print(f"{held()['id']} holds the queue. End it with: space open {held()['id']}")
    print('told:', settings().get('tell') or 'NOBODY. Name a thread with: space tell <thread id>')
    print(f'STOPPED: {stops(running)}' if stops(running) else 'jobs may start')


def main(args, running=()):
    """Everything but `pass` and `quiet`, which are about a job and so the queue's. `disk` comes here before the queue has made a folder."""
    if not args:
        return show(running)
    if args[0] == 'tell' and len(args) == 2 and len(args[1]) >= 8:
        change({'tell': args[1]})
        return show(running)
    if args[0] == 'disk' and len(args) == 2:
        own = os.path.realpath(args[1])
        if not os.path.isdir(own) or os.stat(own).st_uid != os.getuid():
            raise SystemExit(f'{args[1]} is no folder of ours, so nothing was changed')
        try:
            queue_is_there(own)
        except OSError as e:
            raise SystemExit(f'nothing was changed: {ROOT} has to be the queue in {own} already ({e}). Move it to {own}/{ROOT.name} first and leave a link')
        change({'own_disk': own})
        return show(running)
    if args[0] == 'open' and len(args) == 2:
        return hold('open', args[1])
    if args[0] == 'hold' and len(args) > 3 and args[2] == '--':
        try:
            minutes = float(args[1])
        except ValueError:
            minutes = 0
        if 0 < minutes <= HOLD_MOST and (word := ' '.join(args[3:]).strip()):  # held() takes no hold without words
            return hold('hold', (minutes, word))
    cut = args.index('--') if '--' in args else 0
    given = [a.partition('=') for a in args[1:cut]]
    try:
        new = {k: float(v) for k, _, v in given}
    except ValueError:
        new = {}
    if args[0] != 'set' or not new or not args[cut + 1:] or set(new) - set(LIMITS) or not all(0 <= v < 1e6 for v in new.values()):
        raise SystemExit(f'{__doc__}\n\nNothing was changed. The limits are: {" ".join(LIMITS)}')
    said = f"{time.strftime('%Y-%m-%d %H:%M')}: {' '.join(args[1:cut])}, {' '.join(args[cut + 1:])}"
    # The words about free space stay until somebody names that limit again, with the same number too: a hold that goes on for the next suite has a new reason.
    change({**new, 'word': said, **({'free_word': said} if {'free_gib', 'free_percent'} & set(new) else {})})
    show(running)
