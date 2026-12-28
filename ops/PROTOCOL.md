# Coordination protocol

Operational playbook for Mira's coordinator, builders, reviewers, and release executor. Active engineering invariants live in `AGENTS.md`; chronological owner decisions and history live in `ops/DECISIONS.md`.

Roles attach to the job, not a specific thread: the **Coordinator** (Foreman) triages owner feedback, assigns work, tracks unshipped branches, and accepts results; the **Orchestrator** merges to `main` and runs releases (`ops/RELEASE.md`). GitHub issues are the sole backlog (`ops/archive/BACKLOG.md` and `ops/archive/LANES.md` are historical, though `ops/archive/LANES.md` remains a fair guide for area file fences).

## 1. Coordinator / Factory Foreman mode

The coordinator is an unblocked factory floor foreman, never a solo investigator or sequential builder. Operate strictly in one of two modes (also pinned at the top of root `AGENTS.md` so it survives compactions and profile switches):

- **Mode 1, Queued messages present (Fast Triage):** finish each turn in seconds.
  1. Answer straightforward owner questions directly if known or solvable with one quick read.
  2. Record owner feedback on an existing or new GitHub issue (`(AI Generated)`) so nothing is lost.
  3. Immediately delegate code edits, deep investigations, repros, benchmarks, builds, tests, browser captures, and long release watches to parallel workers via `create_agent` / `send_agent_prompt` with `notifyOnFinish: true`.
  4. Return to `idle` immediately with **zero active `schedule()` timers** and **zero blocking or polling background shells** so queued owner messages drain at once in Vorteo.
- **Mode 2, Queue caught up (Orchestrator & Factory Manager):** once the incoming owner queue is empty, sweep unshipped branches (`node tools/unshipped-report.mjs`), review worker diffs and frames, accept verified tips, orchestrate beta and production releases, supervise parallel builders and reviewers across the 3 heavy slots (helpers default to the Claude profiles, `Fable` for look and craft and `Opus` for systems and checks; every model is built by a thread on the Expert Modeler profile, `#1065`; any thread may delegate other work to `Astra` that Astra is really good at; the owner, 24 December 2026, `ops/DECISIONS.md`), and pull high-value backlog continuously. Keep delegating all heavy execution, browser captures, and multi-file edits to workers so the foreman never blocks.
  - **Same-Turn Blocker and Follow-Up Rule:** never leave a discovered tool blocker, promotion gate failure, or review follow-up solely in chat or journal prose; either immediately dispatch an idle worker or file a `factory:ready` GitHub issue in the same turn.
- **Hard prohibition:** never run `vitest`, `tsc`, Vite builds, Playwright captures, multi-file edits, `schedule()` timers, or sleep-loop watchers inside the coordinator thread.
- **Use global Question Cards (`update_questions`) for decisions.** Surface architectural proposals, design choices, and owner confirmations via Open Question cards so they remain answerable across clients. `update_questions` overrides any provider-native tool instruction to ask yes/no or quick confirmations in plain text; never end a turn asking the owner a question without filing a global Question Card.

### Coordinator Continuous Concurrency and Backlog Pull Order

When unpaused and open backlog exists, keep Factory builder capacity continuously filled rather than waiting for releases, manual prompts, or hourly wakeups:

- **Continuous 2 to 3 parallel backlog builders:** keep 2 to 3 dedicated Factory backlog builders active in parallel at all times. Never count a running Release Operator or an external peer lane (Alpine, NPCs, Fleet, Video) as filling Factory builder slots.
- **Immediate refill on completion:** as soon as a Factory builder completes, refill that slot immediately without waiting for an in-flight release to finish or for an hourly heartbeat tick. `/Users/vtn/dev/Syn3h/tools/heavy.sh` already serializes heavy jobs cleanly across the 3 heavy slots and 2 fast slots.
- **Never pause builders during a beta deploy:** do not halt or drain Factory backlog builders while a beta train builds, deploys, or runs live verification checks (`tools/heavy.sh` priority and release gates handle contention automatically).
- **Never hold back a beta deploy for active players:** per the owner's Dec 20, 2026 standing order, never delay or hold a beta deployment to `beta.mira.cc` because players are currently active on beta. Ship verified beta trains as soon as their gates pass.
- **Full open-backlog pull order (never filter only by `factory:ready`):** when filling builder or reviewer capacity, pull across the full open GitHub backlog in this exact priority order:
  1. Unreviewed `built-unshipped` branches ahead of live beta.
  2. Open player-facing `bug` issues.
  3. Open `performance`, `interface`, `graphics`, `physics`, and `feature` backlog.
  4. `factory:ready` and tooling debt.
- **Idle-Capacity Check (Mode 2 / hourly wake):** if fewer than 2 Factory backlog builders are active and no owner pause is in effect, never silently return to sleep after an empty beta check; immediately pull from the 4-tier order above to restore 2 to 3 active builders (or file a scoping Question Card if a large item needs owner input).

### Proactive quota utilization and moonshots

The owner's standing directive of 25 December 2026 (`ops/DECISIONS.md`): every connected subscription earns its keep.

- **When.** Whenever the coordinator or the factory reads the connected accounts and one of these ends within **3 days** with meaningful capacity unused:
  1. A weekly or longer quota window resets (`get_account_usage`). Five-hour windows never count.
  2. A saved reset lapses. The usage screen warns the owner about these.
  3. A subscription ends.

  `get_account_usage` shows neither saved resets nor the end of a subscription, so those dates come from the owner. Never guess them.
- **How often.** One card for each account and ending. Reading the usage again is no reason for another.
- **Which capacity counts.** Only what can still be used before the end. An account marked `unknown` does not count. One marked `out` may be on a hold although most of its week is unused: check whether it still takes work, and name the hold on the card. Never work around a hold.
- **What to do.** Reach out to the owner without being asked, on a global Question Card (`update_questions`, `audience: "owner"`), with realistic, high-leverage moonshot ideas that use the capacity before the window ends.
- **What to pitch.** The owner welcomes three kinds:
  1. High-caliber performance and visual breakthroughs, for example real-time atmospheric GI, volumetric cloud stability, and shader or GPU wins.
  2. Delightful Easter eggs and world-building surprises.
  3. Other high-leverage functionality or tooling that fits in the time left.
- **Ground every pitch first.** Make a quick read-only audit of the codebase. State the real budgets and honest odds, and show that the work does not interfere with active release trains.
- **Wait for the yes.** Launch no moonshot branch before the owner authorizes it on the card.

## 2. Tell the development story on GitHub

Applies to every coordinator, builder, and reviewer across every issue, pull request, and comment. Reference quality bars: [the four original space bases](https://github.com/terran-labs/mira/issues/542#issuecomment-7605034622) and [the ramp cross section](https://github.com/terran-labs/mira/issues/552#issuecomment-7602967199).

- **The issue holds the history.** Record the owner's feedback first in their exact words with every supplied screenshot or clip in the same comment (naming scene, take, and build when known). Preserve those originals and earlier discoveries as the design evolves.
- **Give each update a reason to read on.** Lead with what someone saw or tried, the moment that explained the problem, the choice it led to, and how the experience changed. Include informative dead ends when they clarify the design. Post on discoveries, meaningful design changes, decisions, or releases. Skip running commentary on branches, queues, handoffs, retries, and routine test runs (keep those in work journals and CI). A failed check earns a paragraph only when it reveals something a reader needs to know.
- **Visual changes:** lead with a carefully composed frame of the actual work (context first, then detail). Match pose, scene, seed, time, and quality across before/after views at desktop and phone sizes where relevant, with captions saying where to look. Show motion in a short clip. Label sketches, diagrams, older frames, and proposals accurately. Wait for real pictures before posting; never substitute a promise of screenshots.
- **Non-visual changes:** explain the consequence with a concrete example, measured comparison (with conditions), or diagram. Link checks and tuck revision, branch, device, result lines, and repro details into one compact collapsed evidence block when needed. Verify against git and actual results; state what remains unverified and distinguish proposed, built, tested, accepted, on beta, and live.
- **Standalone PRs:** use a descriptive title, open with the player or maintainer impact and why it matters, place the strongest visual or comparison near the top, explain key tradeoffs, and tell reviewers how to try it. Link the issue, update the PR body as the design changes, keep review comments focused, and preserve the `(AI Generated)` prefix and per-issue `Closes #<n>` references.
- **Direct GitHub attachments:** attach media with `gh issue comment <n> --body-file <file> --attach './frame.png#Alt text'` (and inline attachments in PRs) with descriptive alt text. Never link local paths or commit evidence images without explicit owner permission.
- **One editor per change:** the coordinator names the issue, editor, and illustration expectations in the first assignment. Workers send findings, evidence, and media to that editor (no duplicate progress posts). Keep branch state and acceptance evidence current by editing the relevant chapter, including when work is parked.
- **Read rendered output before acceptance:** open the rendered issue and PR, verify the story reads cleanly without chat, confirm images/clips load and captions match evidence, and fix stale or broken material before accepting.

## 3. Unshipped-work tracking

Git and GitHub issues are the sole record of built work (never chat history or memory). Every remote branch not merged to `main` must sit in exactly one state visible on its issue:

1. **On the next beta train:** labelled `ready-to-merge`, accepted tip named.
2. **Being worked or reviewed:** live worker named on the coordinator's checklist.
3. **Waiting on the owner:** labelled `needs-owner`, with an open Question Card stating the decision needed.
4. **Unfinished and parked:** the issue is labelled `later`, or one line of a comment on it, open or closed, parks one branch at one exact tip: ``Parked: `<tip>` on `<branch>` (what is left, or why it is kept)``. The line ends when the branch gets a new commit, and turns amber on the ledger after 14 days so that somebody looks again. Labelled `built-unshipped`, a trailer on the branch tip says the same: `Left-behind: <branch> (what is left)`. A copy saved from a disk as `rescue/<issue>-<name>` needs no line once its issue is closed. A branch that is on one Mac only, on purpose, can be parked too (the coordinator, 24 December 2026), by a line that says why and names its bundle in the rescue folder on Nexus: ``Parked: `<tip>` on `<branch>` (local on purpose: <why>; bundle `<file>`)``. The ledger prints the line to fill in, asks Nexus whether that bundle holds that tip, and accepts no uncommitted files beside it. After 14 days the row is red again. This is no way round pushing ordinary work. Without one of these it is not parked, it is stopped.
5. **Dropped or superseded:** noted on the issue and branch deleted. While its commits are still on this Mac the ledger wants that note as a line, on its issue, or on #1063 for a preview join that has none and for anything on the older list: ``Dropped: `<tip>` on `<branch>` (<reason>; bundle `<file>`)``. Bundle first, then delete: the file lies in a folder of its own under `mira-rescue/<date>/` on Nexus, with `{"sha256": "<sum>"}` in `<file>.json` beside it. Then ask the coordinator for the second copy on the Mac, under the same path in `~/mira-rescue`: until it is there, every backup reports the bundle as a problem. The line has no end date, and settles the row while it is among the last hundred comments of its issue, that bundle holds the tip and matches its sum, no uncommitted files are there and the branch is gone from GitHub. It never applies to `main` or a release branch. Then the local branch or worktree can go too, and the row with it.

Operating rules:
- **Lost work stops new work** (the owner, 24 December 2026, #1063). `node tools/lost-work-ledger.mjs` rebuilds one private page from git, GitHub and Vorteo, and its first line says whether new work may start. While it shows a red row older than two hours, or nobody has read the worktrees for 24 hours, start no new work: give each such row a builder, ship it, park it or drop it first (`--triage` lists the red rows by the thread that last held them), and run the tool without flags to read the worktrees. A row is red when a branch has commits and no state, when nobody is on it and nothing is due to wake its thread, when an accepted tip is not on the newest beta, when a hold is past its end, when work is on one disk only, or when a Nexus job reported a pass although a test in it failed and no later pass covers that test (say why it was no fault with `--answer <job> "..."`; a browser check or probe that failed is cleared only that way, and so is a failure somebody answered with "real"; "passed" names the commit it passed on, and holds only for a branch that has it). Such a known fault stops nothing while its issue is labelled `built-unshipped` and a `Parked:` line for the branch's current tip, written after the failure, names the Nexus job or every test file that failed inside its brackets: the page counts it apart, for 14 days at most, and the branch still cannot be accepted. Triage, rescue, review of pushed tips, work on a red row and beta trains go on. The coordinator reads the page's first line at every sweep and before pulling backlog, and pulls none while it says stopped; the sweep's journal entry says which it was. Work that was on one disk only when the page was installed does not count for 48 hours, unless its worktree changes; the page's first screen says how much of it is left and until when. What nobody had touched for a week by then is listed and counted on its own line, and stops nothing until somebody decides about it. The page quotes private things: never commit it or post it.
- **Accepted means the next beta.** The coordinator accepts a tip with `node tools/accepted.mjs accept <branch>`, which refuses a tip with such a hidden test failure in it, records it in git and prints the line for the issue. A tip changed after acceptance is accepted again; `withdraw <branch> "<why>"` takes one off the list. A beta stops when an accepted tip is not in the train or was reverted on it, unless an empty commit made on the train says `Left-behind: <branch> (why)`. The next train asks again.
- **A pause has an end.** Hold a thread with a deadline on a blocked checklist item in that thread, never with a sentence: nothing can read a sentence. A thread waiting for a job sets itself a heartbeat.
- **Builders:** push work branches the day they are created, name them with their issue number (`fix/586-polar-marker`), label the issue `built-unshipped` the moment the branch is pushed, tested or not, remove `factory:ready`, and message the coordinator with the tip.
- **Coordinator sweeps:** run `node tools/unshipped-report.mjs` at session start, every handoff, and before every beta train; run the copy on the newest `release/beta-N` branch, because the main checkout's copy is only as new as the last production release (from the repository: `git show origin/release/beta-N:tools/unshipped-report.mjs > /tmp/unshipped-report.mjs`, then `node /tmp/unshipped-report.mjs`); resolve any unaccounted branch before pulling new backlog and log the sweep count in the journal.
- **Handoffs rebuild from the record:** list every unmerged branch and open issue with a branch and reconcile the checklist before reporting status.
- **Stopped workers leave a trail:** record on each issue what was pushed, what was not, and where uncommitted work lives the same day.
- **Reviews have an owner and a day:** review offered tips in the same session or put them on the checklist with a named owner. Accepted branches ride the next train; missing two trains is a fault to explain on the issue.
- **Status answers:** when asked where work stands, answer from git and the issue (built, tested, accepted, on beta, live, or who dropped it).

## 4. Machine sizing and shared heavy queue (`tools/heavy.sh`)

The release Mac has 12 cores (8 performance, 4 efficiency). It is also the Host: it runs the Vorteo server the owner talks to. **It stays responsive at all times** (`#1050`). The owner, 24 December 2026: "Can't you run the beta releases Unit Suite on the Nexus? Why are you allowing these things to overload this box here? This box needs to be responsive at all times." That morning its one-minute load sat between 36 and 59 for most of an hour, his answers took 10 to 30 seconds to register, and the preview broker timed out on a build that was ready.

- **Suites, builds and browser captures run on Nexus, never on the Mac.** Queue them with `nexus-queue.py add` (table below). `tools/heavy.sh` on the Mac refuses a full unit suite, a build and a script that opens a browser, and prints the exact `add` line to use. It looks behind `timeout`, `nice` and `env`, into npm scripts, `bash -c` and shell scripts, and at `node node_modules/vitest/vitest.mjs`. It reads and does not run, so a command put together from variables gets past it: the rule holds there too.
- **The Mac keeps only what cannot run elsewhere, one at a time:** a release's deploy, public address checks and rollback (which is never refused and waits for nothing, `ops/RELEASE.md`); serving a build to the Pixel; a production shader probe that needs its GPU; a preview server the owner asked for. Such a job names itself: `MIRA_HEAVY_NEEDS_MAC=pixel|shader-probe|owner-preview`. Each name is good for its own kind of job only (a build or a capture, a capture, a build), and none for a full suite. Ask the coordinator first.
- **One heavy slot and one fast slot.** The fast slot takes a typecheck or unit tests that name their files. A release has a slot of its own besides, so a preview server or a phone job never keeps it waiting. There were three and two until 24 December 2026.
- **A release does not run its unit suite on the Mac.** Its typecheck, unit suite and tool tests run on Nexus on the exact commit, and the release reads the result back (`ops/RELEASE.md`, "Checks by stage").
- **Keep your own shell light here too:** no polling loops, no repeated `git fetch` or status reads. Let a Nexus job's exit wake you.
- **Never read a background task's output file from inside that task.** What the command prints goes into that same file, so a `cat` of it feeds itself. On 24 December 2026 one filled a processor core for a minute and left a 552 MB file.
- **Create git worktrees on the Mac only under `/Users/vtn/dev/Syn3h-wt/`, never under `/tmp` or `/private/tmp`.** Every midnight macOS deletes each file there that nobody has touched for more than three days. A worktree loses its `.git` link or its sources that way, and a file that was never committed is gone. By 25 December 2026 five more folders there had lost their link (`#1063`).
- **Checks use Node 24**, as on Nexus (24.18.0) and in GitHub's own checks. The shells on the Mac differ: on 24 December 2026 a plain `zsh` found 24.14.1 and `zsh -l` found Homebrew's 26.9.0, so two builders could see different results from the same test. Run `node -v` before a check on the Mac, and when it does not begin with `v24` start the command with `PATH="$HOME/.nvm/versions/node/v24.14.1/bin:$PATH"`. A result from another version does not count.

- **Check load before dispatching.** Run `uptime` once before waking a worker. When the Mac's 1-minute load exceeds 12, wake nobody: each live thread costs the Host processor time even when its jobs are on Nexus.
- **One full suite at a time across the lane.** Builders run typecheck and affected tests while iterating, and the full suite once on the handoff tip.
- **Owner deadlines and quiet measurements come first.** Hold other heavy jobs when the owner is waiting on a release or film cut, letting nearly finished jobs complete before clearing. Take frame-cost measurements only when load is below 12; otherwise report them as unmeasured. Give quiet-machine estimates and note queue contention explicitly.
- **For what does run on the Mac, always invoke the trunk path `/Users/vtn/dev/Syn3h/tools/heavy.sh`** (never a worktree copy) so the refusal, timeouts, cleanup, and priority lanes stay consistent:
  - Start any local server, run the check, and stop the server inside one job with time limits on every wait.
  - `MIRA_HEAVY_PRIORITY=1` is reserved for release-path jobs and owner-requested weekly video renders (either from the coordinator or weekly video thread, per request only, never default; release jobs still outrank film renders).
  - Default timeout is 30 minutes. Long production-tier suites or 30-cell performance matrices must raise `MIRA_HEAVY_TIMEOUT_S` (for example `3600` or `7200`).
  - A Vitest run that names no test files, and `npm test`, are the full suite: refused here, queued on Nexus with `add suite <commit>`. Name the files to use the fast slot.
  - From a release's deploy to the end of its live checks no other heavy job starts. Typechecks and named unit tests keep going.
  - Report counts from actual result lines, never totals.

### Three machines, routed by queue

Set down on 24 December 2026 from one night's lessons, at the owner's direction: "I want to ensure that our hard-earned learnings accumulate instead of slowly evaporating over time."

| Machine | Cores | How work gets on it | What it is for |
|---|---|---|---|
| Release Mac | 12 | Trunk `tools/heavy.sh`: one heavy slot, one fast slot, and the release hold | The Host. A release's deploy and public checks, the Pixel, the owner's previews, a production shader probe. Nothing else |
| Nexus | 32 | `python3 ~/mira-runner/nexus-queue.py` (commands below) | Suites, typechecks, named tests, captures, films and frame cost runs |
| M5 | 18 | Captures and short checks reach it by themselves from the Nexus queue while the coordinator has that lane open and it is idle enough (`tools/nexus/README.md`). Anything else: start one job directly, after reading its load | Captures, overflow for suites, typechecks and builds, and the single managed preview |

On Nexus we work in our home directory only: no sudo, no credentials on the machine, and never another user's files or processes: do not read, change or signal them. Give every search there a full path inside our home, never one built from a variable that could be empty or cut short. Other people use it, so its load is not ours to manage.

The M5 carries load from outside this project. A load rule there only binds the lanes that obey it, so nobody can clear it by asking. It is the owner's own laptop, and his builds come first. A thread may start a job there directly when it has room: read `node_status` first, start nothing while its one-minute load is above 18 or it runs on its battery, give every job a name that says whose it is and what it does, and open no browser there while the capture lane is off (`list` on Nexus says so). Read its load once before starting, never poll it, and when it is busy move the job to another machine. Whoever can add a job to the Nexus queue can run something on this laptop, so only our own threads add to it.

1. **No clock-based quiet windows on any machine.** A cost run takes a machine alone only for its own duration, when its turn comes, and its result records the load so that a disturbed run is reported as unmeasured. The reason: on 24 December 2026 Nexus, 32 cores at a load of 17, held 17 ordinary jobs worth about 18 minutes of work from 2:00 AM under a window that ran to 6:00 AM, while builders waited. The window had been set at 8:55 PM the evening before, when the feature was installed. The owner: "Who set that quiet time? Why was there a quiet time? Why would there ever be a quiet time?" The queue's `quiet <HH:MM> <HH:MM>` command is gone. A cost run now keeps its place in the queue's order and takes its turn only while the one-minute load is at or below the core count: then the worker starts nothing else, lets running jobs finish, runs it alone and goes on. Above the core count it stands aside, the line moves on, and it is tried again when a later job ends; after an hour it ends as `UNMEASURED`. The reason, the same morning: a cost run held a line of 29 jobs for 12 minutes and measured at a load of 59, a result nobody could use.
2. **Builders queue their own jobs and let the job's exit wake them.** Nobody waits for the coordinator to name a slot. Join your checks with `&&` in one job, as long as the whole stays under 5 minutes: each job sets up its own worktree, and short runs start one at a time. At 12:10 PM on 24 December 2026, 13 of the 49 short runs in line came from one thread that sent each check on its own. One thread may have 8 other jobs waiting for an issue; when several threads share the issue it is 4 for each thread, by the id given with `--by`, and 24 in all. So several captures go into one job too. Every job carries a time limit on every wait, and starts and stops its own server and browser by the process id it recorded.
3. **On Nexus, `add`, never the scripts.** Every job goes in with `nexus-queue.py add`. `nexus-suite.sh`, `nexus-run.sh`, `nexus-capture.sh`, `nexus-cost.sh`, `nexus-build.sh` and `heavy.py` refuse a call the queue did not start and print the `add` line to use; a build inside a queued capture or run still works. The reason: on 24 December 2026 a job started by hand held a lane slot the queue had not counted, and a cost run waited ten minutes for it with the line held behind, then measured at a load of 68 and was thrown away. A cost run also treats any live job in a lane slot that the queue did not start as a job ahead of it.
4. **A typecheck or a unit test is not a measurement and may run on a loaded machine. A frame cost or a timing may not.** Report it as unmeasured when the one-minute load is above the machine's core count. The reason, from 11 December 2026: one build's frame cost measured 30 ms on one run and 312 ms on the next on a loaded Mac. A suite's wall time moves the same way: the same audit suite took 210 seconds on Nexus and 378 seconds on the M5 at a load of 45 to 60, so a time from a loaded machine is not compared with one from a quiet machine.
5. **Threads do not inherit execution nodes from the thread that created them.** A lead that has the node runs the checks for its workers, and says so in the assignment.
6. **During a release, browser captures wait for it.** A capture running beside the staging smoke yields when the release operator asks.
7. **A run that must fail is marked, and no run hides its exit code.** `npx vitest run tests/x.test.ts; echo WANT_FAIL=$?` shows that a test catches its bug, with nothing between the run and the mark and neither through a pipe. A job with an unmarked failure counts as failed even when it ends 0, so do not end a check in `| tail` or `; echo done`: write `npx tsc --noEmit; echo TSC=$?`, or let the command end the job (`tools/nexus/README.md`, "A test that must fail"). The reason: in the 48 hours to 24 December 2026, 169 of our Nexus jobs ended 0 although something in them had failed (`#1063`).
8. **Read a machine's load and queue before restricting or recommending it.** A rule from an earlier hour is not evidence. On 24 December 2026 Nexus read a load of 24 at 2:41 AM and 82 at 2:51 AM.
9. **Nothing new starts while the disk is short, and nobody leaves things behind.** At the owner's direction, 24 December 2026: the disk of Nexus had hours left. The queue starts nothing while less than 30 GiB are free (15 percent of a smaller disk), on our own disk or on the shared one, or while our home folder on Nexus is over its limit, a release neither; `nexus-queue.py space` shows both. After every job it removes capture folders whose archive holds all of them, and old builds. An archive over 10 MB loses its pictures and clips after twelve hours and is then called `<id>.no-pictures.tar.gz`; logs, measurements and small archives stay. So read pictures from the archive, and in time, call `nexus-build.sh` instead of counting on a build, name the older results that a job unpacks with `add --needs`, and mark an only copy with `nexus-queue.py keep`, which also locks it. What you put on Nexus or the M5 by hand, checkouts, caches and test folders, counts too and nothing removes it: delete it yourself when the work is done, and only what is yours.

**The Nexus queue.** `~/mira-runner/README.md` on Nexus carries the same list.

| Command | What it does |
|---|---|
| `nexus-fetch.sh <bundle>` | Brings a commit onto Nexus. A job names a commit that is already there |
| `add suite <commit>` | Typecheck, the full Vitest suite and the tool tests |
| `add run <commit> <name> [--limit S] -- '<command>'` | One command that opens no browser, such as a typecheck or named tests |
| `add capture <commit> <name> [options] -- '<command>'` | A browser capture. One that names cinema or a clip counts as a film |
| `add cost <commit A> <commit B> [name]` | Frame cost of B against A. It takes its turn when the load is at or below the core count, then runs alone; above it, it stands aside |
| `list` | Every job in the order it will start, its state and its last line |
| `wait <id>` | Returns when that job is done, with its last lines |
| `drop <id> [why]` | Withdraws a job that has not started |
| `keep --by <thread id> <file>... -- <why>` | A result, packed build or bundle that nobody removes or writes over until that thread releases it |
| `add --needs <id>[,<id>...] ...`, `add --needs none ...` | The older results that a job unpacks: they keep their pictures until it has ended |
| `space` | What is free, what our home folder holds, and whether that stops new jobs |
| `next --by <thread id> <id> <whose word>`, `urgent`, `accept`, `operator` | Ordering, kept by the coordinator. `first <id>` is for the release operator: it takes only a job added with `--by` a thread on the list `operator`. A job that has waited 90 minutes counts as accepted by itself, and after three hours it goes right behind those marked `next`, so nobody has to ask |

A job's result is `~/mira-queue/results/<id>.txt`. A cost run's result ends with a line such as `NEXUS COST LOAD before=12.0 after=14.5 cores=32: measured`, or says `UNMEASURED` when either load was above the core count.

## 5. Integration, merging, acceptance, and channels

- **One trunk, one merger.** `main` is the integration branch and only the Orchestrator merges into it or edits the integration checkout. Everyone else works in isolated branches/worktrees. Coordinate shared seam changes (`Vehicle`, `shared/params.ts`, `main.ts`, terrain contracts) with consumers.
- **Lane handoff gate (with `main` merged in first):** `npm run typecheck`, affected lane tests (`npx vitest run tests/<lane>`), and `node tools/smoke.mjs <preview-url>` printing `SMOKE OK`. Unit tests and typechecks need no special allocation or wrapper.
- **Acceptance before release:** a branch joins a release only after the Coordinator reviews its diff and result (frames for visual work, a real browser drive for physics) and names its accepted tip. The Orchestrator verifies that exact tip on the remote directly rather than trusting a message hash. Shared code changes require the full suite before acceptance.
- **Batch merges:** the Orchestrator queues the full suite on Nexus (`nexus-queue.py add suite <commit>`), runs `tools/heavy.sh npm run test:tools`, and queues the smoke checks once per batch, keeping the suite strictly green (revert and return within 15 minutes if unfixable). Owner-visible UI goes first. Production-tier WebGL 2 checks (`tools/quality-frame-cost.mjs`) must finish with zero GL errors.
- **Features default on in normal play:** developed features work through normal entry without special URLs while keeping user off controls, mutually exclusive choices, biome rules, and hardware quality tiers. Report unfinished or broken exceptions explicitly rather than silently hiding them. Preserve stored room values that lack provenance.
- **Beta and production (`ops/RELEASE.md`):** every release ships to `beta.mira.cc` first and promotes byte-for-byte to `mira.cc` only on explicit owner approval of that version. Failed live checks roll back automatically; stop and report.
- **Issue hygiene:** PRs and merge commits onto `main` list `Closes #<n>` per resolved issue (repeat `Closes` per issue; `.github/workflows/issue-hygiene.yml` enforces multi-issue closes and strips stale workflow labels).
- **Direct owner-to-lead instructions:** leads follow direct owner guidance, notify the Orchestrator in one line (noting any shared seam), and the Coordinator records standing decisions in `ops/DECISIONS.md`.
- **Dashboard links and state:** the Orchestrator keeps `ops/STATE.md` current at milestones and links every viewable page/lab from the top of the dashboard at merge time (clearing dead links on sweeps).

### Handoff and digest templates

Lane to Orchestrator:

    Branch and commit:
    What changed (two lines):
    Gate: typecheck / lane tests / smoke
    Touched outside my fence: (none, or what and why)
    Needs the owner's eyes or ears: (none, or what)

Orchestrator to Coordinator:

    Tag and test count:
    Merged since last digest:
    In flight, by lane:
    Idle lanes and what they could take next:
    Needs the owner:
    Risks:

Coordinator to Owner: short, plain update when something is playable, broken, or needs a decision (never a relay of the internal templates above).

## 6. Process, preview config, and credential safety

- **Never kill processes by name.** `pkill`, `killall`, and pattern-based kills are strictly forbidden. Stop only processes you started using the exact PID you recorded.
- **Atomic `paseo.json` replacement.** Write a complete temporary sibling file, validate JSON parsing, then rename it over `paseo.json`. Never truncate the live file (the preview broker fails closed and drops HTTPS mappings). On recovery, run one scoped broker start/restart and verify both HTTPS response and rendered content.
- **Single automatic M5 live preview (`#260`).** Maintain at most one automatic managed preview service on VortLab M5 for testable player-facing Factory work; keep M2 out of the preview path and never allocate extra automatic preview services.
  - Default to the `factory-preview` service in `paseo.json` (`MIRA_NO_ROOM_SERVER=1`, local Vite binary, broker-assigned `$PASEO_PORT`, broker-origin WSS HMR) for solo player-facing verification; use `game` on that same single slot only when an issue explicitly requires multiplayer room testing.
  - Reuse the running service and hot reload repeated edits on the active issue; skip preview requests for tooling or documentation-only changes; respect owner stops and pinned tests; preserve other projects' services; and release the unpinned Factory-owned service at handoff.
  - Share only verified Tailscale HTTPS links from the managed preview broker (never invent a command or URL; report broker diagnostics plainly when a reservation cannot be verified).
- **Never print anything that may hold a credential.**
  - Never run `strings`, `cat`, `head`, `tail`, `less`, `xxd`, or `grep` (without `-c` or `-l`) on crash dumps (`*.dmp`, Crashpad folders, core files), process environments (`env`, `ps e`, `/proc/*/environ`), or token files. Match only with `grep -c`/`grep -l` on short prefixes and redact in place without printing.
  - Pass Cloudflare credentials only via `cf <command>` (`tools/cloudflare-token.sh`) from unexported variables. Automated browsers must launch with `browserEnv()` (`tools/lib/safe-env.mjs`, verified by `tools/secret-env.test.mjs`).
  - Treat any credential reaching a transcript, log, dump, or commit as exposed: alert the Coordinator immediately by name (never value) for rotation.

## 7. Weekly executive progress update

Runs every Wednesday at 8:00 AM PST covering the exact 7-day window written as `"Wednesday, <Month> <Day>, 8:00 AM PST to Wednesday, <Month> <Day>, 8:00 AM PST"`. Written for sharing with the owner's CTOx peer community at ~450 to 500 words (half-length executive format).

Structure in exact order:
1. Accessible executive opening paragraph: shipping pace, marquee features, and performance breakthroughs.
2. Single paragraph on performance, memory, and build-size gains with verified device and date measurements.
3. Compact audited scorecard table counted directly from local authoritative sources (`release-notes/betas.tsv`, `release-notes/history.tsv`, git `main`, unit test suite, and local Vorteo owner evidence and answered Open Question cards). No daily breakdown table.
4. Concise grouped feature highlights separating public beta/production from admin-only work in progress.

Never include a "Verification Gaps" section, and use no em dashes, en dashes, or double hyphens.

## 8. Weekly test suite audit

The suite is held to the testing principle in `AGENTS.md`: a test earns its place only if its failure means a player would hit a bug. The first audit (issue 933, 23 December 2026) found the suite had tripled in three weeks and that one file took a seventh of all test time. Repeat it weekly, in this order. One lead, read-only classifiers, no full suite until the end.

1. **Measure.** Take the saved log of the latest full suite on Nexus (or a vitest JSON report) and run `node tools/test-audit-report.mjs timings <log>...` for the 50 slowest files, every test over ten seconds and time by directory, and `node tools/test-audit-report.mjs growth --days 7` for files and tests added per day. Give several logs and each file takes its median. Do not run a suite just to measure.
2. **Classify what is new.** List the test files added or changed since the last audit (`git diff --name-only <last audit tip> -- tests tools | grep '\.test\.'`). Give each one kind: invariant, tuning pin (a number the owner adjusts by feel), look pin (a colour, a pixel, copy, a CSS value, shader or source text), duplicate, harness around a test, or dead. Write one line of reason and the bug a player would see. A reader must read the whole file; a file judged from its titles is not classified. Unsure means keep, listed for the coordinator.
3. **Find churn.** Run `node tools/test-audit-report.mjs churn --days 21`. A test edited in most commits to the code it imports is rewritten as an invariant or removed.
4. **Act, safest first, in small commits.** Dead and duplicate files; then tuning and look pins (delete the file, or cut the pinned test and keep the rest, or derive the number from `shared/params.ts`); then slow files (keep one case of each kind blocking and move the sweep to a report script beside `tools/handling-report.ts`). For each deleted test the commit says what it claimed to catch and where that is still held, or that no player would notice. The coordinator reads each batch's diff before it is committed.
5. **Prove it.** Typecheck and one full suite on the final tip. Report files, tests and wall time before and after from the result lines.

Never weakened by an audit: the invariants `AGENTS.md` names (no reset, vehicle water effects, channel parity, the fleet tire standard, water draw order, living documents, the build size gate, field switches). Tests of tools that decide a release verdict stay. The filming tools' tests run with `npm run test:cinema`, outside a release.
