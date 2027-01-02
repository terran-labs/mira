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
| `add --by <thread id> ...` | Any of the above, with the thread that queued it on record (`echo $PASEO_AGENT_ID` on the Mac). `tools/nexus-collector.mjs` writes the result down under it, and wakes nobody |
| `add --base ...` | An older commit on purpose, the "before" of a comparison: never skipped as stale |
| `add --here capture ...` | Keeps a capture on Nexus; otherwise the M5 may make it |
| `add --away capture ...` | Only the M5 may make it, and it waits for that however long it takes. For WebKit, which crashes on Nexus, and for a page Nexus cannot reach |
| `add --alone ...` | A capture or run that measures frame cost in a scene of its own: held like a cost run, and nothing of ours runs beside it. Its result ends with `NEXUS ALONE LOAD` and the load before and after. One a night |
| `add --night ...` | A long measurement: held until midnight. A cost run, a long film and a long sweep wait so without being told (see "The night") |
| `add --replaces <id> --by <thread id> ...` | A new tip under another name: withdraws that waiting job and takes over the time it has waited (see "Pushed a new tip?") |
| `list` | Every job in the order it will start, its state and its last line |
| `wait <id>...` | Returns when that job is done, with its last lines. With several ids, when the first of them is done, and it names those still to come |
| `drop [--by <thread id>] <id> [why]` | Withdraws a job that has not started. Its result says `NEXUS DROPPED` and why. With `--by` the thread that waited for it hears who did |
| `ended [--since <n>]` | The jobs that ended since a cursor, one JSON object a line, for the program that tells their threads (see "Which jobs ended") |
| `next <id>` | Puts a waiting job right behind the release's |
| `first <id>` | Puts it with the release's. Only for a job added with `--by` a thread on the list `operator` |
| `release <id>` | The release operator names the suite a release needs: it waits at the gate 15 minutes at most |
| `urgent`, `accept`, `operator` | The coordinator's lists: branches that go with the release, issues that go before other work, and threads whose jobs may be marked `first` |
| `closed` | The coordinator's list of other Macs that get no new job now, as in `closed add m5`. A name that never asked for work is refused. What they have still comes back |
| `work [--hours H] [--memory GiB]` | Runs jobs for H hours (default 10) within that much memory (default 46), then finishes what is running |
| `drain` | The worker starts nothing more and ends with its last job |

WebKit crashes on Nexus. Use `--away` for WebKit.

On Nexus, `nexus-chrome-exec` normally starts Chromium's headless shell for the Chrome channel.
The shell refuses pointer lock. For a check that needs it, set `NEXUS_FULL_CHROME=1` on that browser
launch to run full Chromium headlessly, as `gear-wired` does for desktop. For a standalone check
such as `cursor`, set it on the command. Keep the shell for other checks because full Chromium
can crash when a page closes without a window server.

**A capture starts only with its room server.** The dev server starts one beside itself, and it answers within a second.
Three times on 24 December 2026 it never did and printed nothing, and one of those captures waited 150 seconds for a page
that had no room. Now a silent one is started once more after 20 seconds, and a second silence of 60 ends the job:

- `NO ROOM SERVER`: it runs and does not answer. Most likely the machine's fault: add the job again. A commit that loops while
  it loads looks the same, but its processes show processor time in the lines above.
- `THE ROOM SERVER ENDED BY ITSELF`: its error is in the lines above. The commit is the likely cause: read them before you add it again.

A capture with `--server` of its own, and a commit whose `vite.config.ts` does not name `MIRA_ROOM_PORT` (before 22 November
2026), are not waited for. Held by `tests/room.sh`.

A commit must be on Nexus before a job names it: `~/mira-runner/nexus-fetch.sh <bundle>`. It tries a failed fetch once
more, prints each ref with the hash the repository now has, and exits 1 if one did not arrive: read that
line before you add a job.

`nexus-queue.py stale [tips file]` lists waiting jobs that probably need not run: on a commit that is no
longer its branch's tip, or the same command twice on one commit. It only lists; each lane withdraws its own
with `drop`, and the worker skips the ones marked `stale` when they reach the front. Send it the host's `git ls-remote origin 'refs/heads/*'` output to check against the remote
itself, since Nexus only knows the branches the bundles brought.

A job's result is `~/mira-queue/results/<id>.txt`, and `<id>.tgz` holds everything it kept. Pull it under its own name, and
put a speaking name in the folder, not in the file. The Mac's disk is cleared by comparing names with Nexus, and a renamed
archive matches nothing there (#1063):

    mkdir -p .runtime/nexus/<what it shows> && scp nexus:mira-queue/results/<id>.tgz .runtime/nexus/<what it shows>/

**A capture's folder goes ten minutes after its job.** Then `~/mira-out/<name>` is removed, when its archive holds every file of it, byte for
byte. So look at pictures in the archive. The folder stays when somebody has put a file of their own in it, and while a waiting or running job names it: in its command, or in a
file of our home folder that the command names. A script inside the commit is not read. A command that only says
`~/mira-out/$n` keeps every folder until it has run, so write the names out. The archive
stays. A folder that no archive holds goes 48 hours after its last use. `~/mira-queue/tidied.tsv` says which archive has a folder that is gone, and `nexus-tidy.py` how to unpack it: do that
in the command of a job that compares with an old picture. Held by `tests/tidy.sh`.

**Older lane folders lie on a disk of our own**, and a link stands at their old place, since 27 December 2026. The cleaning follows a link right in our
home folder when what it leads to is ours, and reads scripts and lists there as before, by either path. A `../` in a script there leads to that disk,
where everything that stayed at home has a link too. The runner's own folders may lie there as well. They go together, because packages are clones, and
those work only within one disk: `mira`, `mira-nm`, `mira-builds` and `mira-wt.noindex` at the very least. Each keeps its name there, and
`nexus-queue.py space disk <folder>` says which folder on that disk is ours: the cleaning removes nothing behind a link that leads anywhere else. For `space` both disks count, the one
with the queue and the one with our home folder. A job's checkout has its real path, because a tool of ours that is called through a link does nothing and says nothing. Held by
`tests/moved.sh` and `tests/scratch.sh`.

**What nobody used for two days goes** (the owner, 27 December 2026, when 30 GiB of it lay on Nexus and nothing would ever have removed it). That is all in
`~/bundles`, `~/mira-in`, `~/npc-out`, `~/mira-tmp` and `~/mira-logs`, and what lies loose in `~/mira-out` and `~/mira-builds`. A use is the last
write to it, or the end of the last job that named it, in its command or in a script that this names. An ended job that cannot be read may have
used anything, also one that names a file of more than 32 MB. A name that a script puts together (`pixel-$n-dist.tgz`) counts for all that begin so,
but for a pack of a build beside the builds (`<any>-<commit>-dist.tgz`) only for four days after it was written, because it can be packed again while a
ref of our clone holds its commit, given whole or by nine letters: `keep` one, or write its name out. Small things, 1 MB or less in all, stay 14 days. A folder in `~/mira-out` that no archive holds goes after the same two days, however
small it is, and what is in `~/.tmp` after 24 hours. These stay as long as their reason holds:

- what a waiting or running job names. `~/bundles/$x` or `cd ~/bundles` keeps all of that folder until the job has run, so write the names out,
- what a thread keeps (`keep`, below), what is locked, and a folder with a file `.keep` anywhere in it,
- a git checkout, and a bundle of commits, whatever its name ends in, that is damaged or holds anything that
  our clone does not hold below a ref. Git unpacks each one to see what is in it, whatever its first lines say. The log of the worker names both.
  `~/mira-queue/bundles-removed.tsv` has the sha256 and the commits of each one that went. From then on our clone may be the only one that has them, so
  no ref of `~/mira` goes and git cleans nothing there before each is shown to be on GitHub or in `~/mira-rescue`,
- what is in use, and what a link of our home folder leads to, also one that says it from where it lies (`../bundles/x.tgz`).

The last question and the move out of the way are one step for `add` and `keep`: a job added at that moment either keeps what it names, or is told that it is gone.
The links, and the scripts that waiting jobs name, are read once more for it, so one that changed while the cleaning ran counts too. That took some three
seconds on Nexus on 27 December 2026, and `add` waits for it. A link made by hand, or a script edited, in just those seconds is not seen: `keep` a file
in `~/bundles` or beside the builds before you change what leads to it.

A checkout of ours in `~/mira-wt.noindex` goes too when no job came back to it for two days, unless it holds a change or a commit of its own. `add` says it
when a job names something that has gone. Lane folders beside these are nobody's but their lane's: no rule touches them. A run spends ten minutes on all this,
and the rest goes with the next. `python3 nexus-tidy.py --look --all` names each thing that would go and removes nothing. Held by `tests/scratch.sh`.

**Two jobs of one name never run at once**, here or on another Mac, because both write `~/mira-out/<name>`: on 25 December 2026 a before and after
pair ran side by side and left two equal archives, a perfect comparison of one build with itself. Give each a name of its own and they run together.
What an earlier job left in the folder is under `earlier/` in the next one's archive, and a line of the log says so: under `out/` is only what that
job wrote, so a picture that it failed to make is missing there instead of being the old one. `list` says which job one waits for. Held by `tests/pair.sh`.

**An archive loses its pictures and clips after twelve hours when it is over 10 MB, and after 24 when it is smaller** (the owner, 24 and 27 December 2026).
After 24 hours every other file over 1 MB goes from it as well, unless it is a log or a text. The rest is then `<id>.no-pictures.tar.gz` and `<id>.tgz` is gone, so a job that still wants the pictures
stops with "no such file" and never compares nothing with nothing. `PICTURES-REMOVED.txt`, the first file in it, says what went and how the job was
asked for, so that the same pictures can be made again. The clock stands still while no worker runs, during a drain, and while a measurement has the
machine alone. It goes on while busy cores hold the line, because results can be fetched then, and during a disk stop, because the cleaning is what
ends one (the coordinator, 25 December 2026).

**A week later by the same clock the archive goes, and `<id>.txt` stays.** It is a week since the archive last changed, so it begins again when the
pictures go or a thread releases it. One with a bundle of commits in it stays until somebody has looked at it, and no bundle is ever taken out of one. An
archive that is not called `<id>.tgz` or `<id>.no-pictures.tar.gz` is somebody's own copy and stays too.

Four things keep an archive whole, and keep it at all:

- `keep`, below, for one that must stay,
- a lock that somebody put on it by hand (`chflags uchg`),
- a waiting or running job that needs it. An id that stands in the command, or in a script or list that it names, counts by itself, also when the
  job that makes it still waits. Any other is named: `add --needs <id>[,<id>...] ...`. A job that speaks of `~/mira-queue` in any other way than by
  a whole id, such as `results/$i.tgz`, is refused until it says so or says `--needs none`. A script that lies right in that folder is read for
  what it says itself. For that it has to be there already, and its path has to be written out: `~/mira-queue/<script>`, or all of it. What a
  release writes into `suites` is no reach for old results,
- a commit that is on no branch here, because then nobody could make them again.

Five ways to read an old result are not seen, so say `--needs` yourself: a script of the commit that another script of the commit imports or
starts, a script of our home folder that is not there yet or that stands more than five scripts deep, one behind a variable, such as
`$D/any.sh` (in a script of our home folder only when that is another folder than its own or one it goes to), one after a second `cd` that starts from the first, and a path that is put together without the words `mira-queue`.

Post or copy the pictures that somebody has to judge while they are there. Held by `tests/thin.sh`.

**A build stays two hours.** After that `~/mira-builds/<commit>` goes, because `nexus-build.sh <commit>` makes it again in a
few minutes, and before that when ten newer ones are there or all of them take more than 8 GiB. It stays for a day when the commit was released, and for as long as it is the live
production, one of the last two betas or the tip of one of the last three release branches. When git or the ledgers of one of these three do not say
what was released, no build goes. It stays when it has a file `.keep` in it, when a waiting or running job names it (seven letters are enough), and when
something of ours uses it. So let a script that needs a build call `nexus-build.sh` and take the folder it prints; do
not count on one that was there this morning. What was packed there by hand stays, and so does a build into which somebody put or
changed a file. A package changed in its `node_modules` is not noticed, so keep such a change elsewhere.

**When the disk is short, nothing new starts.** On 24 December 2026 it had hours left, and the owner asked that this never happens again. A job
starts only while 30 GiB are free, or 15 percent of a disk so small that this is less (15 GiB on our own disk of 100), what the running jobs may still write counted as
gone, and while our whole home folder is under its limit, whoever put the things there. Where the queue lies on another disk than our home
folder, as on Nexus since 28 December 2026, both disks have to have that room: what a job writes for the moment still goes to the shared one.
What runs finishes, what waits keeps its place, and that holds for every lane, for a release and for what another Mac would send back. The cleaning runs after every job, every half hour, and at
once when this happens. It never removes what it has a reason to keep, whatever a limit says; then the thread that the coordinator has named
hears it with the sizes, and somebody decides:

    python3 ~/mira-runner/nexus-queue.py space                                          # free, ours by size, limits, who is told
    python3 ~/mira-runner/nexus-queue.py space set home_gib=100 -- <whose word>         # each machine has limits of its own
    python3 ~/mira-runner/nexus-queue.py space tell <thread id>
    python3 ~/mira-runner/nexus-queue.py space pass <job id> <whose word>               # this one job starts all the same, however short the disk is

To hold the queue for a while, for instance for the suite of a release, nobody touches the limits. A hold has an id, everybody who asks why nothing
starts reads its words, and it ends when its minutes are over, also when whoever made it is gone:

    python3 ~/mira-runner/nexus-queue.py space hold <minutes> -- <whose word>           # prints the id of the hold, 240 minutes at most
    python3 ~/mira-runner/nexus-queue.py space quiet <job id> <hold id>                 # this job starts past that hold, not past a short disk
    python3 ~/mira-runner/nexus-queue.py space open <hold id>                           # ends that hold, and never another one

Once `space disk` has named a disk of our own, the queue has to lie there. When `~/mira-queue` is gone, empty or leads elsewhere, every command ends with
NEXUS QUEUE LOST and makes no new one.

Folders that a lane makes by hand count as well, and nothing removes them but that lane. Delete yours when the work is done. On another Mac
the runner looks only at the free space, because the home folder there is not ours alone. Held by `tests/space.sh`.

**Keep a file that must not go.** For a result, a packed build or a bundle that is the only copy:

    python3 ~/mira-runner/nexus-queue.py keep --by <thread id> <job id>[=<sha256>] bundles/<file>[=<sha256>] mira-builds/<file> -- <why>
    python3 ~/mira-runner/nexus-queue.py keep --by <thread id> --release <file> -- <why>

It ends 0 when all of them are kept, and otherwise keeps none and says why. `keep` alone lists them. A kept file is locked: an upload under its name,
`mv` and `rm` end with "Operation not permitted" until the last thread has released it. No cleaning by us, by a script or by hand, takes a file on that list, and the runner removes nothing at all while the list is missing or not whole. Held by `tests/tidy.sh`.

**Keep the disk small.** Save wide picture sweeps as `.jpg` at a quality of 90 or so, and `.png` only for comparisons pixel by
pixel and for the final pictures: on 24 December 2026 one job of 1,665 lossless pictures took 2.8 GiB. Put a checkout
you make by hand into a folder whose name ends in `.noindex`, such as `~/alpine.noindex/wt1009`. macOS reads every new file
anywhere else for its search, and a checkout has some 16,000.

**Pushed a new tip?** Add the job again under the same name and do not `drop` the old one: on the same branch the new one
replaces it and takes its place. Under another name use `--replaces <id>`: same thread, same issue, same kind. One rule for
both, and for a job that was skipped as stale: a place goes on once. The new job counts from when the one it replaced was
itself added, never from what that one had taken over. A mark does not go along; the coordinator gives it anew. Each
replacement stands with both ids in `~/mira-queue/ended.jsonl`. Held by `tests/place.sh`.

Queue your own job and let `wait <id>` tell you when it ends. Nobody names a slot for you.

**One ssh connection for each thread.** Wait for all your jobs in one command: `wait <id> <id> ...`. On 24 December 2026
one connection for each job had filled the machine's ssh sessions, 36 of 37 of them ours, and the other people who
use it could not log in. A second connection of the same thread is refused, and so is any beyond 24 of our account. Under
node_exec a wait holds none. Stopping the ssh on the Mac does not stop what it started on Nexus, but a wait
notices within half a minute that its connection is gone and ends.

## A suite's result, for a release

Every `add suite <commit>` ends by writing `~/mira-queue/suites/suite-<commit>.json` (`nexus-result.py`):
the commit and its tree, PASS or FAIL, and the summary lines of the typecheck, the unit suite and the
tool tests. A beta release on the Mac does not run its unit suite there (#1050, the owner, 24 December
2026: "This box needs to be responsive at all times."). Its operator pulls this file back and
`tools/release.sh --beta` accepts it only for the exact commit it is about to freeze, counting the
results again from the lines in the file (`ops/RELEASE.md`). An older result for the same commit is kept
beside the new one with its time in the name.

## The cave driving report, for a promotion

A production promotion prints the cave driving report (`tools/cave-drive-report.ts`, about 190 s of
physics) under its tier summary. It does not run it on the Mac. Queue it on the commit being promoted:

    python3 ~/mira-runner/nexus-queue.py add run <commit> cave-drive-report --limit 1200 -- 'bash "$HOME/mira-runner/nexus-cave.sh"'

`nexus-cave.sh` runs the report in the job's worktree and `nexus-result.py report` writes
`~/mira-queue/suites/cave-drive-report-<commit>.json`: the commit, its tree, the report's exit code and
its table. Pull that file to `../Syn3h-stable/nexus-suites/` on the Mac. The tier reads it, counts the
table itself and prints `NOTE` or `LOOK` with the job id. A report for another commit is not counted.
Its `checkout` field says `fresh` when the operator queued it, as with every job of theirs.
The report never decides a promotion; somebody reads its line first. Held by `tests/result.sh`.

## The word beside a waiting job

`list` prints one word for where a job stands. None of them is a hold: every job runs when its turn comes.

- `release`: marked `first` or `urgent`, or a suite or rest on a `release/` branch. It goes first.
- `next`: marked, on the coordinator's word, with `next --by <your thread id> <id> <whose word>`. After release work, the
  oldest first. The list says who set the mark and when.
- `next by age`: any job that has waited three hours. It goes right behind the marked ones, the oldest first. What cannot
  wait for a mark's turn is the coordinator's decision: a branch on the list `urgent`, or a thread on the list
  `operator`, whose jobs may be marked `first`. Held by `tests/mark.sh`. While a marked film waits for its place, no capture
  behind it starts beside two others, so it begins when enough of them have ended. Held by `tests/film.sh`.
- `to accept`: its issue or its own id is on the `accept` list. `to accept by age` is any job that has waited 90
  minutes.
- `in turn`: everything else. It counts as 30 minutes younger than it is, so accepted work that arrives
  within half an hour goes ahead of it. Nothing needs lifting. This word was `later` until 24 December
  2026, and was misread as "waits until someone lifts it".

## A test that must fail

To show that a test catches its bug, run it without the fix and mark that run with its own exit code:

    npx vitest run tests/x.test.ts; echo WANT_FAIL=$?

Put nothing between the run and the mark, and send neither through a pipe or to a file: the failure and the mark
must both be in the job's log. A prefix is fine, as in `PROOF_LAMP_WANT_FAIL`. `node --test` works the same way.
Mark every run in the job that must fail. A job with an unmarked failure counts as failed even when it ends 0.
A mark speaks only for the run right before it, and only when that run is in the log and failed. A marked run that
never started excuses nothing, and neither does its mark excuse what ran earlier in the job, such as `npm test`. The
queue itself excuses nothing at all: it keeps the job's own exit code and reads no marks.

**Do not hide an exit code.** `npx vitest run ... | tail` and `npx tsc --noEmit; echo done` end 0 whatever they
found. Write `npx tsc --noEmit; echo TSC=$?`, or let the command end the job. In the 48 hours to 24 December 2026,
169 of our jobs ended 0 although something in them had failed, so the result collector (#1063) reports such a job as
failed.

## A job whose commit was overtaken is skipped

When a job reaches the front, the worker looks at its commit once more. It ends without running, with
`rc=stale` and a line `NEXUS SKIPPED stale <id>: <why>`, in two cases:

- its commit was the tip of its branch and the branch has moved on since, as far as the last bundle shows;
- a newer job of the same issue, kind and name sits on a later commit. A hash or `-v2` in the name does not
  make it another name; `part1` and `part2` are two names.

Add the same job on the newer commit within two hours and it takes the place the skipped one had in the line.

These always run: a "before", said with `add --base` or by a name with `before`, `base`, `baseline`, `old` or
`prev` in it; an older commit of a `release/` branch or of `main`; a job for another issue than the branch's;
a frame cost run; and a job marked `first` or `next`. Held by `tests/stale.sh`.

## How many jobs may wait for one issue

- One thread on the issue: eight. `add` refuses a ninth and prints the eight.
- Several threads on it: four for each thread, counted by `--by`, and 24 for the issue. The refusal prints the
  jobs that fill the place. Jobs added without `--by` count together as one thread.

Short runs do not count, and neither they nor a release's jobs are refused. Several captures fit into one job: they share one place in the line, and one worktree and server, which
take 9 seconds in the middle case and 25 in the slowest tenth (148 captures, 24 December 2026).

    add capture <commit> 954-storm --limit 1800 -- 'node tools/a.mjs && node tools/b.mjs'

`--limit` is the time the command has, in seconds: 900 without it, and 10800 (three hours) at most. The command can read it as `MIRA_HEAVY_TIMEOUT_S`, and the moment
it will be stopped, in epoch seconds, as `MIRA_HEAVY_DEADLINE`. Setting up the worktree does not count. A stopped job starts from zero, so ask for enough. At its limit a job is asked to
stop, and what still runs ten seconds later is ended for certain, with everything it started. Held by `tests/limit.sh`.

## The gate: when no new job starts

The box is shared, so the worker looks before every start and starts nothing while either holds:

- more than three quarters of the cores are busy (24 of the 32), whoever is using them;
- the one-minute load is above twice the cores (64). This is the backstop, not the gate.

What is running finishes. A release's suite is first in line and waits like the rest, but
for 15 minutes at most when its operator has named it with `release <id>`: then it starts anyway, on four or eight
workers, and its log begins with `STARTED PAST THE GATE`. Only a suite of a release branch can be named. Nothing
else starts past the gate but short runs in the fast lane (below). When nobody named it, `wait` ends after those 15 minutes with exit 3 and says how (#1050). `list` ends with
the line `held since HH:MM: ...` naming which of the two holds it. Suites run one at a time.

Why processors and not the load: on 24 December 2026 the load read 73 to 92 while 13.5 of the 32 cores
worked, and 63 of the 100 ready threads were other people's. A gate on the load alone would have parked
every lane behind a number we do not make. Every job's result still carries the load, so a frame cost
taken above the core count reads UNMEASURED as before. Held by `tests/gate.sh`.

**A release's suite has the machine to itself.** While the suite of a release branch runs, only jobs with the
release's priority start, in the fast lane too: its checks, what its operator marked `first`, and the urgent branches.
An ordinary `run` on the release's commit waits, and so does a measurement, which could not run beside the suite. The
gate and the space limit go on beside it. What was running when it began finishes. The line moves again when the suite
ends, and after 15 minutes at the latest (`NEXUS_RELEASE_QUIET_S`, in seconds; 0 turns it off). `list` says so. A
builder's suite holds nobody. On 27 December 2026 full suites took about 8 minutes alone and 20 to 22 beside five or six other
jobs, and the suite of v26.12.2704 failed twice on tests that wait one second for something. Held by
`tests/alone-release.sh`.

## The fast lane: short runs do not wait for the cores

A `run` that asks for 900 s or less (`--limit`, and 900 is what it gets without one) may start while the gate
holds the line for busy cores, two at a time, in its order in the line. It waits for the load to be at or
below 64, at or below 32 for the second of the two, for a disk that is short, for a release's suite that has the
machine to itself and for a frame cost run that has its turn. `list` ends with a line on the lane: how many run in
it, how many wait for it and how long the oldest has waited.

The lane holds each run to 300 s. One that is still going then is stopped and goes back to its place in the
ordinary line, with the limit it asked for, and does not enter again. Its test runs use four workers, so a
run in the lane takes about two cores, at the lowest priority there is. Give a long simulation `--limit 1500` and it never enters.
What is running when the load rises finishes: the lane stops nothing but a run that passes its 300 s.

A run that starts several programs side by side, with a lone `&`, `xargs -P` or `parallel` in its command or in a
shell script it calls, waits in the ordinary line. On 24 December 2026 such runs held up to 6.8 GiB, the others
at most 3. `add` says so when it happens. A build with `nexus-build.sh` is not such a run and may take the lane.

**Join your checks with `&&` in one job**, as long as the whole stays under 300 s. Each job sets up its own
worktree, and the lane takes two jobs at a time, so eight checks sent as eight jobs wait in line eight times:

    add run <commit> 954-checks -- 'npx tsc --noEmit && npx vitest run tests/a.test.ts tests/b.test.ts'

Why: in the 12 hours to 11:23 on 24 December 2026, 700 runs took a median of 26 seconds, and in the last of
those hours half of them had waited over 18 minutes behind captures. Of the 578 that asked for 900 s or less
none took over 300. Held by `tests/fast.sh` (#1066).

## Captures and short runs on another Mac: the M5

`nexus-away.py` runs on the M5 and takes jobs from this same line, so nobody queues anything twice. It has two
lanes, captures and short runs, and each is opened on the coordinator's word with `--take`. When a capture has run there, its log, its pictures and its result are where a Nexus one's would be, `wait` returns as
usual, and the result has one line more: `made on the M5 and not on Nexus`. The two Macs have different graphics
processors, so compare pictures only with others from the same machine.

That is why the M5 takes one issue at a time. The issue's other captures wait for it while it keeps working on
them, and an issue with a picture made on Nexus in the last half hour stays on Nexus. Say `add --here ...` to
keep a capture on Nexus, and `add --away ...` for one that Nexus must not make. One of those that comes back undone three
times ends with `NEXUS UNDONE`. The coordinator's list `away add <issue>` names the issues that go there first.

The M5 belongs to other work too:

- A job starts there only when the processors were idle enough in two readings ten seconds apart: 35 percent for a
  capture, 40 for a short run. One capture at a time, beside nothing else of ours; a short run may start beside one
  other job from 60 percent.
- Nothing starts while its one-minute load is above 40, however idle it is. The load is only a ceiling there, because
  it counts the owner's waiting build threads: it read 28 to 31 with half the processors idle.
- After a capture that took more than 200 s, twice the usual time, no capture starts for five minutes.
- Each job's log ends with how far the idle share fell while it ran and how much of the processors it used itself. If a
  capture alone takes the idle share below 20 percent, these limits are too loose: tell the coordinator.
- The four numbers are settings of the worker: `NEXUS_AWAY_IDLE`, `NEXUS_AWAY_LOAD`, `NEXUS_AWAY_USUAL_S` and
  `NEXUS_AWAY_REST_S`. Its second line says which ones it works with.
- Nothing starts while it runs on its battery: then somebody has it with them.
- Nothing starts while somebody measures time there: `touch ~/mira-lent/timing` before, remove it afterwards.
- Never sent: anything that measures time, a build, a smoke test, a film, and a capture whose command or
  script names a path in the Nexus home folder. Put what it needs in `--with` and it can go.
- A name is one plain folder: letters, digits, dots, dashes and underscores. `add` refuses anything else. On the M5
  the worker names a job's folders itself, by the time and a count, and those are all it ever deletes.
- When a job ends, the worker ends what the job left running, and only what it can prove is the job's: the process it
  started, one it saw below that before (by number and start time), and one whose parent or whose process group's member
  is the job's in the same listing. A remembered group number proves nothing, since the number may be an owner's
  program's by now. What a job hides in a session of its own between two looks stays.
- The pictures go straight from the disk into the connection. The worker held them in its memory once, and 314 MB of them
  took it over its memory limit on 24 December 2026: the worker and that result were lost.
- If the pictures cannot be packed, the capture comes back and runs on Nexus, and what was made stays on the M5. The
  worker's log says where.
- Whoever can add a job to this queue can run something on the owner's laptop. So only our own threads add to it.
- A job there sees nine plain settings of the account, such as `PATH` and `HOME`, and no token. Its log goes to Nexus.
- Nothing is installed there by a job. One whose commit has a new `package-lock.json` comes back and runs on Nexus until
  somebody installs those packages on purpose, on the coordinator's word: on the M5,
  `bash -c '. ~/mira-runner/nexus-lib.sh; make_tree <commit>; drop_tree'`.
- Everything stays in the home folder. The M5 reaches Nexus by an SSH entry it already had.

`list` says what the M5 is doing and how many of the waiting captures could go there. If it goes silent for ten
minutes its jobs come back to the line here, once, and run on Nexus. A result that arrives after that is dropped: what
the M5 sends waits in `~/mira-queue/back/`, and the queue puts it in place only while the job is still lent to the M5,
by the time it was lent. To start it, on the M5:

    python3 ~/mira-runner/nexus-away.py m5 --take captures --hours 12     # or runs, or captures,runs

It says its PID in its first line. SIGTERM to that PID ends it and hands its jobs back at once; `touch
~/mira-lent/drain` ends it after its last job. A second copy ends at once. After a crash or a restart of the M5 wait
ten minutes, or hand the lost jobs back with `nexus-queue.py returned <id> again`, before you start it again. It is
installed like the runner here, after a `git -C ~/mira fetch nexus:mira <commit>`, and always after Nexus has that same
version: an older queue refuses what a newer worker says, and the results wait there. Held by `tests/away.sh`.

**Which short runs go there.** One made only of typechecks and named tests under `tests/`, joined with `&&`, that asks
for 900 s or less:

    add run <commit> <name> -- 'npx tsc --noEmit && npx vitest run tests/a.test.ts tests/ui/b.test.ts'

Anything else stays on Nexus: a script in `tools/`, since some of them skip what is missing or read the remote's
branches, which are old there, so a pass could mean nothing; `;`, `|`, `2>&1`, `$`, `*`, a variable in front, `--with`, `--here`, an absolute path, and
a name or a command that speaks of time or cost. So write a check without a tail or a redirect. The log keeps
everything, and `wait` prints its last 40 lines.

A short run there has four test workers and the lowest priority, and macOS holds it to its own folders (the rules
are in `nexus_short.py`): it cannot write anywhere else, read the rest of the home folder, another disk or the account's temporary files, use the network or a server
on that Mac, reach the keychain or the clipboard, signal somebody else's process or open a browser. After 300 s it is stopped. Only a pass counts: one that fails or
takes too long there comes back to its place in the line and runs here. Its result says `made on the M5 and not on
Nexus`, with the time and the memory it took. Held by `tests/short.sh`.

## The night: when long measurements run

The owner's overnight rule for long measurements, 24 December 2026: they wait for the night. The queue holds them, so
nobody has to remember. They start between midnight and 7:00 AM (America/Los_Angeles), and only when their limit ends
before 7:00. A cost run counts there with the 9 minutes it usually takes and not with its limit, so one that starts late can run past 7:00.

| Waits for midnight | Runs by day |
|---|---|
| Any `add cost`, and anything added with `--alone` | A release operator's job, whatever it is |
| A film with a `--limit` above 1200 | A film of 20 minutes or less |
| A capture or a run with a `--limit` above 1200 whose name or command says sweep, cost, benchmark, perf, fps or frame time | The same with a `--limit` of 1200 or less, which is then stopped there |
| Anything added with `--night` | Everything else, however long: 201 of the 366 captures that asked for more than 20 minutes that day took less |

`add` says when a job is held, and `list` shows it as `waits for midnight`. No mark lifts it, and another Mac does not get
it by day either. At night these jobs go right behind a release, those that run alone first, before what is marked `next`
or has waited long. A capture or run with `--alone` has one place a night (the coordinator, 24 December 2026); the release
operator's do not count, and with the coordinator's word `NEXUS_ALONE_MOST=2` in front of `add` allows a second. A branch that moves on before midnight makes the job
stale like any other: add it again, or add it with `--base`. Nothing else is held at night. Held by `tests/night.sh`.

## Which jobs ended

`ended --since <n>` prints one JSON object for each job that ended after that cursor, oldest first, 200 at most, and last
`{"cursor": <n>}` for the next call. Without `--since` it prints only the cursor of now. Each line has the id, the thread
that queued the job (`by`), the exit code or the word for how it ended (`rc`), its last word (`line`), the files with its
log and result, and `ended_by` when another thread replaced or withdrew it. `doubt` is the first line that says something
failed in a job that ended 0, by the rule of `tools/nexus-collector.mjs`, from the whole log and from the `.log` and
`.txt` files a run kept. The lines stand in `~/mira-queue/ended.jsonl`, which only grows, about 1 MB a day: do not trim it,
the cursor is a place in it. Held by `tests/ended.sh`.

## Checkouts are kept and used again

A job used to unpack 5,300 files and copy 11,300 of packages, and delete them all at its end. macOS reports every one of
those files to a service that watches for changes, and on 24 December 2026 that service had stopped keeping up on Nexus.
So a checkout is now cleaned at the end of a job and given to a later one, which only moves it to its own commit. At most
seven are kept, in `~/mira-wt.noindex/kept`.

Nobody has to trust it. The next job looks before it takes one, and throws it away when a package file has changed or is
gone, when git finds anything but the commit, when a file is hidden from git or a merge is open, when a program still works
in it, when the job before was stopped at its limit or by a signal, or when the runner was installed since. Then it gets a fresh one, and its log says why. The release
operator's jobs, a job marked `first` and every build always start from a fresh one, and so does each job on another Mac.
A suite that ran in a reused one is written as `suite-reused-<commit>.json`, so a release that looks for
`suite-<commit>.json` never finds it.

The last line of a result says which it was: `checkout=fresh` or `checkout=reused`. When a pass or a failure looks strange
and it says `reused`, look at that first. Held by `tests/keep.sh`.

A job that was killed outright, or a restart of the machine, leaves its folder behind, and an older runner leaves the kept
ones. Nothing sweeps those. With the queue drained and no job running, this clears them all:

    git -C ~/mira worktree list | awk '$1 ~ /mira-wt.noindex/ { print $1 }' | while read -r d; do git -C ~/mira worktree remove --force "$d"; done
    rm -r ~/mira-wt.noindex/kept

## Chrome is asked to draw with metal

A script that starts Chrome without a graphics switch has its page drawn on the processor: 10 to 11 cores a job, and under 30
frames a second. In a capture and in `rest`, `nexus-chrome-exec` adds `--use-angle=metal --enable-gpu --ignore-gpu-blocklist` to
such a start. A script's own `--use-angle`, `--use-gl` or `--disable-gpu` stays. WebKit, Firefox, runs, cost runs and jobs added
with `--alone` are left as they were.

**This changes what a capture covers.** On 25 December 2026 a script that names no renderer drew the game with WebGL at Medium,
aiming for 2 frames a second; with metal the same script got WebGPU at High. A check that is about WebGL asks for it with
`?webgl=1`. A picture from before cannot be compared with one from after, unless the job says `NEXUS_METAL=0`.

The log ends with what Chrome was asked for, such as `Chrome started 3 times, asked to draw with metal`. That is the request, and
only the page can say what it got. For a pair whose first half was drawn on the processor: `-- 'NEXUS_METAL=0 node tools/shots.mjs'`.
Held by `tests/metal.sh`.

## No quiet times

By day no clock holds anything but the long measurements above, and at night none holds anything at all. On 24 December 2026 a window
set from 2:00 AM to 6:00 AM held 17 ordinary jobs, about 18 minutes of work, on 32 cores at a
load of 17, while builders waited. The owner: "Who set that quiet time? Why was there a quiet
time? Why would there ever be a quiet time?"

At night a cost run goes ahead of ordinary jobs, with release work still ahead of it. When its turn comes the worker starts nothing else, lets running jobs finish, runs
that one cost run alone and then goes on with the queue. Release work that arrives cuts a cost
run off and puts it back in line.

A cost run's result ends with the one-minute load before and after it:

    NEXUS COST LOAD before=12.0 after=14.5 cores=32: measured

It says UNMEASURED when either load was above the number of cores, or when the run never had the
machine to itself. An unmeasured cost run is not evidence of anything: run it again.

A cost run takes its turn only while the one-minute load is at or below the number of cores.
Above it, the run stands aside and the line moves on; `list` shows `aside since HH:MM`. It is
tried again each time a later job ends and once a minute, all night if it must: only at 7:00 AM does it end with the
UNMEASURED line and `rc=unmeasured`, so whoever waits for it is woken and can decide (the coordinator, 24 December 2026).
The release operator's cost runs are not held for the night and stand aside for an hour at most. They wait for the box to
empty without a limit, so one that comes while a long sweep runs keeps the line shut until that sweep ends. The result line of one
that ran says how long it stood aside and the load at its start and end: `before=12.0 after=14.1 cores=32 aside=47min`, and
`cut=1` when a release cut it off once and it began again. The
reason: on 24 December 2026 a cost run held 29 waiting jobs for twelve minutes at a load of 59
on 32 cores, for a number that could only be reported as unmeasured.

Much of the load is our own, though, and a run that only stands aside lets our next job start and make it again. So at
night a cost run, or a job with `--alone`, whose turn has come **holds the line**, whatever the load, for 15 minutes at most
and once an hour for all of them together, a restarted worker included. While it holds:

- nothing else starts, the fast lane neither. What is running finishes. A release job and anything of the release
  operator's starts as always, and the hold goes on beside it, so that the release has the box to itself too;
- it starts when our box is empty and the load is within the cores;
- 15 minutes after it began the hold is over, also when the load has come down and one long job of ours still runs. It
  ends three minutes after our last job as well: a load that is still above the cores by then belongs to other people.
  Then the run stands aside and the line goes on. A hold ends at once when its job is dropped, and one for a job that has
  become stale never begins.

`list` says who the line is held for. The worker's log says `holds the line` and `held the line for 15 minutes: load 41,
1 of ours still running`, so the holds that came to nothing can be counted. Over the 24 hours before this was built, 3,029
jobs, what ran at a random moment had ended after 5 minutes in the middle and within 15 minutes nine times in ten. Held by `tests/hold.sh`.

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
home folder with stand-in scripts and touch nothing real. Our home folder may one day be a link to a disk of its own:
since 27 December 2026 single folders in it are. `NEXUS_TEST_LINK=1` before a test gives it such a home: run
`tidy`, `thin`, `keep`, `space` and `pair` both ways when a script compares paths or looks through the home folder,
because `find` does not go into a link and a real path does not begin with the link's name. A job's own `$HOME` is
the real path (`nexus-lib.sh`). Outside a job, call a script by its real path or from its own folder: a Node script that
asks whether it was started itself does nothing when it is called through a link, and ends with 0. On Nexus, from a
checkout of the commit:

    bash tools/nexus/tests/turn.sh  "$PWD/tools/nexus/nexus-queue.py"   # ends TURN TEST PASS 9/9
    bash tools/nexus/tests/aside.sh "$PWD/tools/nexus/nexus-queue.py"   # ends ASIDE TEST PASS 9/9
    bash tools/nexus/tests/direct.sh "$PWD/tools/nexus/nexus-queue.py"  # ends DIRECT TEST PASS 20/20
    bash tools/nexus/tests/gate.sh "$PWD/tools/nexus/nexus-queue.py"    # ends GATE TEST PASS 18/18
    bash tools/nexus/tests/alone-release.sh "$PWD/tools/nexus/nexus-queue.py"  # ends ALONE RELEASE TEST PASS 15/15
    bash tools/nexus/tests/space.sh "$PWD/tools/nexus/nexus-queue.py"   # ends SPACE TEST PASS 54/54
    bash tools/nexus/tests/tidy.sh "$PWD/tools/nexus/nexus-queue.py"    # ends TIDY TEST PASS 96/96
    bash tools/nexus/tests/moved.sh "$PWD/tools/nexus/nexus-queue.py"   # ends MOVED TEST PASS 13/13
    bash tools/nexus/tests/scratch.sh "$PWD/tools/nexus/nexus-queue.py" # ends SCRATCH TEST PASS 64/64
    bash tools/nexus/tests/thin.sh "$PWD/tools/nexus/nexus-queue.py"    # ends THIN TEST PASS 97/97
    bash tools/nexus/tests/fast.sh "$PWD/tools/nexus/nexus-queue.py"    # ends FAST TEST PASS 12/12
    bash tools/nexus/tests/pair.sh "$PWD/tools/nexus/nexus-queue.py"    # ends PAIR TEST PASS 13/13
    bash tools/nexus/tests/stale.sh "$PWD/tools/nexus/nexus-queue.py"   # ends STALE TEST PASS 20/20
    bash tools/nexus/tests/age.sh "$PWD/tools/nexus/nexus-queue.py"     # ends AGE TEST PASS 9/9
    bash tools/nexus/tests/away.sh "$PWD/tools/nexus/nexus-queue.py"    # ends AWAY TEST PASS 38/38
    bash tools/nexus/tests/short.sh "$PWD/tools/nexus/nexus-queue.py"   # ends SHORT TEST PASS 13/13
    bash tools/nexus/tests/metal.sh "$PWD/tools/nexus/nexus-queue.py"   # ends METAL TEST PASS 23/23
    bash tools/nexus/tests/fetch.sh "$PWD/tools/nexus/nexus-queue.py"   # ends FETCH TEST PASS 3/3
    bash tools/nexus/tests/strays.sh "$PWD/tools/nexus/nexus-queue.py"  # ends STRAYS TEST PASS
    bash tools/nexus/tests/result.sh "$PWD/tools/nexus/nexus-queue.py"  # ends RESULT TEST PASS
    bash tools/nexus/tests/limit.sh "$PWD/tools/nexus/nexus-queue.py"   # ends LIMIT TEST PASS 6/6
    bash tools/nexus/tests/film.sh  "$PWD/tools/nexus/nexus-queue.py"   # ends FILM TEST PASS 5/5
    bash tools/nexus/tests/all.sh   "$PWD/tools/nexus/nexus-queue.py"   # ends ALL TEST PASS 49/49 on Nexus, 44/44 elsewhere; its seven refuse to run alone

Then ship the commit to Nexus (`nexus-ship.sh` on the host, `nexus-fetch.sh` there) and install it:

    bash ~/mira-runner/install-runner.sh <commit>

On a machine that has no `~/mira-queue/keep.jsonl` yet, nothing is cleaned until a thread keeps its first file, and no archive loses its
pictures before its queue has gone on for twelve hours (`~/mira-queue/open.json`). Its limits begin as they stand in
`nexus_space.py`: name who is told, look at the sizes after the first measurement, and set `home_gib` for that machine.

A running worker keeps the code it started with: `drain`, then start a new `work`.

## Two heavy.py files, on purpose

`tools/nexus/heavy.py` and the trunk's `tools/heavy.py` share a history and must not be merged into
one by accident. The trunk's file runs the release Mac: it carries what that
machine needs and Nexus does not, such as the release hold and the idle-job report added for
#918. The file here is the copy installed on Nexus on 23 December 2026, where slots come
from `nexus-lanes.sh` and `nexus-alone.py` holds them for a cost run. The two differ in
hundreds of lines. Change the Nexus file only for Nexus, and test it there.
