# The Mira runner on Nexus

This folder is the runner's source. It is installed on Nexus as `~/mira-runner` by
`install-runner.sh`, from a commit of this repository, so a reinstall cannot bring back an older
version.

Everything here lives in our home directory. No sudo, no credentials on this machine, and never a
signal to another user's process. The rules for all three machines are in the repository:
AGENTS.md and ops/PROTOCOL.md section 4.

## The queue

    python3 ~/mira-runner/nexus-queue.py <command>

| Command | What it does |
|---|---|
| `add suite <commit>` | Typecheck, the full Vitest suite and the tool tests |
| `add run <commit> <name> [--limit S] -- '<command>'` | One command that opens no browser |
| `add capture <commit> <name> [options] -- '<command>'` | A browser capture; one that names cinema or a clip is a film |
| `add cost <commit A> <commit B> [name]` | Frame cost of B against A |
| `add rest <commit>` | A release's local checks on a built commit: the Workers runtime, the two player smoke test and the startup profile |
| `list` | Every job in the order it will start, its state and its last line |
| `wait <id>` | Returns when that job is done, with its last lines |
| `drop <id>` | Withdraws a job that has not started |
| `first <id>`, `next <id>` | Puts a waiting job with the release, or right behind it |
| `urgent`, `accept` | The coordinator's lists of branches and issues that go first |
| `work [--hours H] [--memory GiB]` | Runs jobs for H hours, then finishes what is running |
| `drain` | The worker starts nothing more and ends with its last job |

A commit must be on Nexus before a job names it: `~/mira-runner/nexus-fetch.sh <bundle>`.
A job's result is `~/mira-queue/results/<id>.txt`, and `<id>.tgz` holds everything it kept.
Queue your own job and let `wait <id>` tell you when it ends. Nobody names a slot for you.

## No quiet times

There are no clock-based quiet windows, here or on any machine. On 24 December 2026 a window
set from 2:00 AM to 6:00 AM held 17 ordinary jobs, about 18 minutes of work, on 32 cores at a
load of 17, while builders waited. The owner: "Who set that quiet time? Why was there a quiet
time? Why would there ever be a quiet time?"

A cost run keeps its place in the queue's order like any other job, with release work still
ahead of it. When its turn comes the worker starts nothing else, lets running jobs finish, runs
that one cost run alone and then goes on with the queue. Release work that arrives cuts a cost
run off and puts it back in line.

A cost run's result ends with the one-minute load before and after it:

    NEXUS COST LOAD before=12.0 after=14.5 cores=32: measured

It says UNMEASURED when either load was above the number of cores, or when the run never had the
machine to itself. An unmeasured cost run is not evidence of anything: run it again.

A cost run takes its turn only while the one-minute load is at or below the number of cores.
Above it, the run stands aside and the line moves on; `list` shows `aside since HH:MM`. It is
tried again each time a later job ends. After an hour of standing aside it ends with the
UNMEASURED line and `rc=unmeasured`, so whoever waits for it is woken and can decide. The
reason: on 24 December 2026 a cost run held 29 waiting jobs for twelve minutes at a load of 59
on 32 cores, for a number that could only be reported as unmeasured.

`quiet off` still works and removes a window left by an older version. `quiet HH:MM HH:MM` is
refused.

## Settings for one arm, and the reflection cube

    add cost <A> <A> <name> --passes --params '{"sun.timeOfDay":12}' --params-b '{"sky.paintedDeck":3}'
    add cost <A> <A> <name> --passes --levels 4,5 --cube --params-b '{"sky.paintedDeck":3}'

`--params` goes to every arm. `--params-b` goes to B alone, on top of it, and is set again after each change
of level, so it also holds a setting the level's own preset writes, and is read back at every visit. Every
row names the setting. Where B did not hold it, because its build does not know it or something wrote over
it, the report says NOT IN EFFECT, withholds that level's comparison as REFUSED and the job ends 3.

`--cube` forces a whole reflection cube refresh, six faces of sky and their filtering, in every frame of all
three arms. The rig's sun stands still, so without it no timed frame holds one. Every row is marked worst
case: in play a refresh comes only when the sky has changed and is spread over five frames. Add `--passes` to
read the faces apart from the rest. If one counted frame went without its refresh, the job ends 3 and gives no
number.

`nexus-noise.mjs` sets the limits from runs of one build against itself. It refuses a run with `--params-b`, a
smoke run, one cut short, one whose load went above the cores, and a `--cube` run that missed a refresh.

Neither option changes the control arm, the load check or what is withheld.

## Every job goes through the queue

Call `nexus-queue.py add`, never a script. `nexus-suite.sh`, `nexus-run.sh`, `nexus-capture.sh`,
`nexus-cost.sh`, `nexus-build.sh` and `heavy.py` (for a lane slot) refuse a call that the queue did not
start, exit 2 and print the `add` line to use instead. The queue marks what it starts with
`NEXUS_QUEUE_JOB`, and a script called inside a queued job (a build inside a capture, say) inherits the
mark and runs. A build on its own goes in as `add run <commit> <name> -- '~/mira-runner/nexus-build.sh <commit>'`.

Why: on 24 December 2026 a job started by hand held a lane slot the queue had not counted. A frame cost
run waited ten minutes for it with the whole line held behind, then measured at load 68 and was thrown
away. A cost run also looks at the lane slots before it takes its turn and treats any live job there
that the queue did not start as a job ahead of it; the line moves on meanwhile.

## Changing the runner

Change it here, in `tools/nexus/`, never on Nexus alone. The tests run the queue in a throwaway
home folder with stand-in scripts and touch nothing real. On Nexus, from a checkout of the commit:

    bash tools/nexus/tests/turn.sh  "$PWD/tools/nexus/nexus-queue.py"   # ends TURN TEST PASS 9/9
    bash tools/nexus/tests/aside.sh "$PWD/tools/nexus/nexus-queue.py"   # ends ASIDE TEST PASS 7/7
    bash tools/nexus/tests/direct.sh "$PWD/tools/nexus/nexus-queue.py"  # ends DIRECT TEST PASS 14/14
    bash tools/nexus/tests/all.sh   "$PWD/tools/nexus/nexus-queue.py"   # prints no Error or Traceback line

Then ship the commit to Nexus (`nexus-ship.sh` on the host, `nexus-fetch.sh` there) and install it:

    bash ~/mira-runner/install-runner.sh <commit>

A running worker keeps the code it started with: `drain`, then start a new `work`.

## Two heavy.py files, on purpose

`tools/nexus/heavy.py` and the trunk's `tools/heavy.py` share a history and must not be merged into
one by accident. The trunk's file runs the release Mac: it carries what that
machine needs and Nexus does not, such as the release hold and the idle-job report added for
#918. The file here is the copy installed on Nexus on 23 December 2026, where slots come
from `nexus-lanes.sh` and `nexus-alone.py` holds them for a cost run. The two differ in
hundreds of lines. Change the Nexus file only for Nexus, and test it there.
