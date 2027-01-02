# Release protocol: beta first, production on the owner's approval

Set by the owner on 25 November 2026: "We should also now introduce beta versus production
releases for Mira. The next release after this one should be a beta and should not go prod until
I physically approve it for production release. You should add beta.mira.cc for testing beta
builds." It applies to every release after v26.11.2500.

**There is no standing approval.** The owner once pre-authorized a single production release;
it was used by v26.11.2606 on 26 November 2026. Every later version needs the owner's own
words again, for that version.

## Assemble the beta train

Fetch origin. Factory and peer lanes submit thin PRs against rolling `beta`. A stack declares its open parent with `Depends-On: #<pr>`. Follow [the stage rules](PROTOCOL.md#3-unshipped-work-tracking) and [Pico operations](../.claude/skills/mira-pico-factory/local-operations.md) to sync the latest Nexus receipts and run the strict audit.

Build the train from `node tools/pr-pipeline-audit.mjs -t -j`. Check the exact heads, linked issues, receipts or exemptions and dependency order against the accepted register. The merge check compares each head with its target. Trial merge the whole sequence privately to catch conflicts between PRs. Regenerate the manifest if any head or base changes. Never assemble from a list pasted in chat.

After verifying the deployed version and commit at `https://beta.mira.cc/`, the Release Operator fast-forwards `origin/beta` to the verified record. Never force it. Review `node tools/reconcile-beta-shipped.mjs -v <version>` before applying. Close shipped PRs first. GitHub rejects a base change when a PR has no commits left to merge. Retarget only remaining children whose base reached beta.

GitHub closes linked issues automatically only on the default branch, `main`. A beta merge leaves them open. Reconciliation marks open linked issues `stage:on-beta`. Triage verifies and closes each finished issue explicitly under Rules below. Never use `Closes #<n>` for partial work. Repeat it for each finished issue on promotion to `main`.

### Local preview rolls (`mira-live`)

Rolling `mira-live` previews (`NYE<n>`) run on top of latest `beta` (or the active verified release train) and refresh immediately whenever verified features land or a new beta ships (`ops/PROTOCOL.md` section 6, "Fast-Lane Roll-In"):

- **Machine-checked carry-forward manifest, unpushed local audit, and tree assertions (Rule 1):** Carry forward every unshipped feature recorded in `.runtime/mira-live-manifest.json` and pass `node tools/preview-nonregression.mjs --prev <prev-live-sha> --next HEAD` (with `--manifest` for superseded tips and `--write-manifest .runtime/mira-live-manifest.json`) before building or restarting `mira-live`. Silent drops are forbidden; intentional drops require `--allow-drop <issueOrSha>:<reason>` with a non-empty reason and must appear on the Preview Question Card. The gate also runs a mandatory 48-hour `Unpushed Local Work Audit` across local `refs/heads/feat/*` and `refs/heads/fix/*` with no upstream or ahead of `origin` (failing with exit 1 unless merged into `--next` or explicitly listed in `manifest.held` or `manifest.ignoredLocal`) and checks optional per-feature `verifyFiles` and `verifyPatterns` assertions directly against `--next`'s Git tree so key visual replacements are verified in the built tree.
- **Fast roll entry gate (Rule 2):** Merge features into default `mira-live` only after `npm run typecheck`, `npm run check:rules`, affected focused tests, and visual frame inspection (visual/geometry) or handling check (physics), without waiting hours for full 18,000-test suites. Uninspected WIP stays on its branch (or an explicitly labeled separate WIP preview only if asked).
- **Continuous fast incremental rolls (Rule 3):** Build `dist/` on Nexus via `nexus-build.sh` outside quiet release browser gates, pull via `node_transfer`, restart via `paseo-preview.mjs`, and verify live `/build.json` and bundle assets over Tailscale HTTPS.
- **Transparent Co-Pilot Preview Card (Rule 4):** Refresh `publish_artifact` (`kind: "url"`) and open a fresh Global Question Card listing (1) Newly Added, (2) Carried Forward / Updated, (3) Intentionally Held or Dropped (with reasons), and (4) Actively In Flight.

## Checks by stage

Agreed with the owner on 26 November 2026, after measuring that browser checks and the
shared heavy slots, not the unit suite, were what made releases slow.

- **Branch:** low/medium-risk PRs (UI, copy, styling, single-module graphics/FX/tools) graduate to `ready-to-merge` on `npm run typecheck`, `npm run check:rules`, affected focused tests, and verified visual proof when visually relevant (pure logic, net, tooling, and test-only PRs skip browser captures; rendering and UI builders reuse shared per-release cached `origin/beta` baseline captures keyed by `(commit, world link, capture script, WebGPU/WebGL, quality level)` when available, while performance/cost measurements NEVER read from cache). Individual pre-merge full suites are required only for high-risk shared-core, physics, networking/server, or worldgen changes.
- **Beta:** typecheck, the beta train's single combined full unit suite covering the assembled batch (bisecting only if red; run on Nexus, or proactively on M5 Max whenever `draining: false` and `>= 130 GB` free disk; target `< 5 min` by splitting/pruning `> 10 s` non-invariant tests starting with `world/first-step-ahead-866` alongside higher Vitest file parallelism when the release suite owns Nexus quietly), a short works-at-all check on the beta address (loads, enter a world, drive, two players), and the new feature's own checks.
- **Narrow full-queue holds (`away:true`):** full-queue `away:true` holds apply strictly during (a) frame-time/FPS quiet timing measurements, (b) the 2-minute two-player smoke (under heavy load of 41 to 45, joins stretched from 1.5 s to 15 s), and (c) the ~20-minute 10-browser release gate. Never freeze ordinary queue work for 60 to 90 minutes during non-timing build, prep, or other non-quiet steps.
- **At the beta cut, for the promotion:** the core browser checks (`ops/browser-core.json`, ten
  scripts, Chrome in eight and WebKit in eight). They run from source on a dev server at the
  beta's commit, never on the frozen copy, so nothing is gained by waiting for the promotion
  (the owner, 24 December 2026, #1103). One command runs them and saves the result against the
  commit:
  `node tools/release-tiers.mjs browser-core --commit <commit> --result <file>`.
  `tools/release.sh --beta` prints that line under `BETA OK` and does not run it on the release
  machine, which stays free of heavy work (#1050), unless `MIRA_BROWSER_CORE_ON_MAC` names a
  reason; then it runs after `BETA OK` is printed, never before. Run it on Nexus with Chrome
  (below) and put
  the result at `../Syn3h-stable/tiers/browser-core-<commit>.json` on the release machine. A
  failure never takes a live beta down. A result is saved only from a checkout with no changed
  tracked files: a runner sets `MIRA_BROWSER_CHECKS_SERVER` and `MIRA_CHECK_OUT` instead of
  editing the check files. The dev server of these checks watches no files without being told, so
  a late file event from macOS cannot reload the page under a check. The promotion also refuses a
  result whose checks ran in a checkout of another commit, whatever commit the file claims. A saved
  pass for the commit is not run again without `--force`. The command stops inside
  `MIRA_HEAVY_DEADLINE` when the job that runs it sets one, and does not start with too little
  time left.
- **At the beta cut, the operator's step:** the long sweeps (`npm run test:sweeps`: the sweep
  cases held out of the blocking suite behind `MIRA_LONG_SWEEPS=1`). Nothing else runs them, so
  queuing them is a step, not a suggestion (the coordinator, 24 December 2026). After `BETA OK`
  the release operator queues them on Nexus for the beta's commit, in turn (never `first`, never
  on the Mac), under the operator's own thread id, with the line `release.sh --beta` prints:
  `python3 ~/mira-runner/nexus-queue.py add --base --by <thread id> run <commit> long-sweeps --limit 1200
  -- 'node tools/release-tiers.mjs sweeps --commit <commit> --result
  "$HOME/mira-queue/suites/sweeps-<commit>.json"'`. The operator sends the result line to the
  coordinator and puts the result file at `../Syn3h-stable/tiers/sweeps-<commit>.json` on the
  release machine (and beside the receipt on Nexus when the tier runs after them). It never
  blocks the beta. `--base` keeps the job from being skipped as stale: the release's record
  commit moves the branch a minute after the beta, and a later beta's sweeps would otherwise
  replace it. At a promotion the tier states whether the sweeps ran and passed on that exact
  build, in one line that begins `LONG SWEEPS:`; not run or failed reads `NOT PASSED ON THIS
  BUILD`. It prints that line whether it reads Nexus's receipt or runs the checks itself, from
  the result file beside the receipt, else from a real pass in the receipt. A receipt that says
  there were none is asked again on the release machine, and a commit git cannot read counts as
  not passed. That line shows and does not refuse. `MIRA_SWEEPS_REQUIRED=1` makes it a refusal
  of a promotion, before any check starts; a run that promotes nothing only says a promotion
  will be refused. The setting is off until the coordinator turns it on. The tier's own report line reads `NOTE` when
  they passed and `LOOK` when they failed or were never run. A commit from before the script
  existed says the sweeps are not present.
  The sweeps run in turn by day while they fit the queue's day limit of 1,200 s (the
  coordinator, 24 December 2026). One run on Nexus took 94 s of wall time on 24 December 2026
  (7 files, 77 tests, job `1224-192416-run-44f70d0dc`; the load was not read). Any measurement
  that needs more than 1,200 s waits for the night under the owner's overnight measurement
  rule (24 December 2026), and a promotion on the day of its beta then shows `LOOK` for it.
- **Production:** seven checks, once, on the exact beta build: the saved core browser result for
  the build's commit, the shader and error probe on WebGPU and WebGL 2 (and three
  reports of the same probe: at Ultra, on a trip into a second world, and on a phone page while Auto
  changes level in play, about one minute (#961)), the frame cost tool's error verdict,
  the vehicle switch cost, the latency smoke, the runtime assets check and the reconnect check.
  The tier reads the core browser result and refuses when it is missing, failed or for another
  commit, printing the command that produces it.
- **Build nothing in view.** Review the late build log on both backends (#1130, #1477).
  Each line gives the object, request and finish times, neighbouring frames and verdict.
  A covered request that finishes in play appears too. Only async work on an undrawn object
  kept out of play until completion may pass. Synchronous work in view, premature draws,
  visible builds, missing proof and page or graphics errors fail. The `built in play` count
  covers failures. WebGL repeats the route without per-call error polling for timing.
  Check every frame from one before each request through one after completion, including
  any landing frame in that span. Allow at most one interval over 25 ms per span and none
  over 36 ms. Consecutive intervals over 25 ms fail even across spans. If load exceeds the
  core count during a timing run with late builds, or WebGL timing sees fewer late builds
  or undrawn async pipelines than the error pass, the probe prints `UNMEASURED` and exits 3. Run it again on a quiet machine. No receipt
  can use that result. Zero late builds need no timing sample. The three extra reports
  retain their advisory role.
- **A probe that never ends.** `tools/gl-error-probe.mjs` gives up after 40 minutes, prints
  `GL ERROR PROBE: gave up` and exits 2. That fails the required check. In one of the three
  reports it reads `LOOK AT THIS: did not finish` and
  fails nothing; the Auto report's limit is 4 minutes (#961).
- **Frame cost: errors block, timings report** (the owner took the timings out of the verdict;
  the coordinator ruled that errors keep blocking; both 24 December 2026, #1103).
  `tools/quality-frame-cost.mjs` fails on an uncaught page error or a WebGL error at any of the
  six levels, on WebGPU and WebGL 2, and nothing else in the tier draws Low or Ultra. So the
  tool's error verdict stays a required check before the receipt: it passes when the tool ends
  well having drawn all six levels on both backends. A WebGL error left by the change to a
  level, where that level's materials are built, fails it too (the coordinator, 24 December
  2026): the tool prints it and still ends well, so the tier reads the line. The timings from
  the same run are saved and reported and never fail anything. Timings kept from a stopped run
  say so, with that run's time and machine, in the report line and under the table for the
  release notes. A run taken while the one-minute load was above the
  machine's core count still reads unmeasured for the timings, while its error verdict stands.
- **Reports after a passing production tier.** After the receipt is written, and never part of
  the verdict: the frame cost timings (`frame-cost-timings`, from the check's own run;
  `ops/RELEASE-PERFORMANCE.md`), the long sweeps' saved result, which is only read, and the
  cave drive sweep's (`tools/cave-drive-report.ts`: every wheeled vehicle into every cave mouth
  on 14 worlds, #720, from the frozen release's commit), which is read as well. That sweep is
  minutes of physics and runs on Nexus through the queue, never on the release Mac (#1050):
  queue it before the promotion with `python3 ~/mira-runner/nexus-queue.py add --base --by <thread id> run <commit> cave-drive-report
  --limit 1200 -- 'bash "$HOME/mira-runner/nexus-cave.sh"'`, then place
  `~/mira-queue/suites/cave-drive-report-<commit>.json` in `../Syn3h-stable/nexus-suites/`
  beside the checkout that runs the tier on Nexus (or name the file with
  `--nexus-cave` or `MIRA_NEXUS_CAVE_REPORT`). The tier prints these lines
  itself when it finds no report. Each prints one line under the tier summary. `NOTE` means it is
  clean. `LOOK` means somebody reads it before promoting: a vehicle stopped short of a mouth,
  timings that are not a measurement, sweeps that failed or never ran, or a report that could
  not run or did not finish inside its limit. When any line says `LOOK`, the tier ends with one
  line, `READ BEFORE PROMOTING`, that counts and names them, and the promotion prints the same
  count as `READ THIS` when it reads the receipt, before anything is deployed. None is reported with
  `--only`. `MIRA_CAVE_REPORT_ON_MAC=<reason>` runs the cave sweep on the machine that runs the
  tier instead (the setting keeps its older name), with a
  warning in the record (limit 900 s, `MIRA_CAVE_REPORT_TIMEOUT_S`); a tier stopped during such a
  run can leave a checkout under `/tmp` listed by `git worktree list`, which the next run or
  `git worktree prune` clears.

**The beta's typecheck, unit suite and tool tests run on Nexus, not on the release Mac** (`#1050`,
the owner, 24 December 2026: "This box needs to be responsive at all times."). Before `--beta`, the
operator queues the suite on Nexus for the exact commit to be frozen and pulls its result back:

    python3 ~/mira-runner/nexus-queue.py add suite <commit>        # on Nexus, after shipping the commit there
    python3 ~/mira-runner/nexus-queue.py release <the id it prints>   # a release needs it: 15 minutes at the gate at most
    python3 ~/mira-runner/nexus-queue.py wait <the id it prints>
    # then copy ~/mira-queue/suites/suite-<commit>.json from Nexus to ../Syn3h-stable/nexus-suites/
    # on the Mac, or name the pulled file in MIRA_NEXUS_SUITE_RESULT

`tools/release.sh --beta` reads that file, checks that it names the commit and tree it is about to
freeze, counts the results again from the log lines it carries, and **stops before freezing when
there is no pass for that exact commit**. `tools/ship.sh --beta` asks the same question first, before
the gap, the dry run and the load gate, so queue the suite before you start it. A commit added after the suite ran needs a new suite.
`MIRA_BETA_SUITE_ON_MAC=<reason>` runs the suite on the Mac instead; use it only when Nexus is
down and the coordinator has said so. The build, the deploy, the public address checks and the
rollback stay on the Mac.

- `release <id>` on a suite that has started or ended already is not a mistake. It says so and ends 0;
  on a quiet Nexus a suite starts within seconds of `add`. Go on with `wait <id>`.
- When a beta is refused because there is no pass, the lines it prints are these same steps for that
  exact commit, `release <id>` included. Without that one the suite waits for as long as Nexus is
  busy, and `wait` ends after 15 minutes with exit 3 and the reason.

**Rolling production back by hand.** From the main checkout, whose neighbour is `../Syn3h-stable`:

    tools/rollback.sh                # to the release before the newest one
    tools/rollback.sh release-<n>    # to that release

Run it directly. It waits for no slot, no load gate and no hold, and behind `tools/heavy.sh` it is not
refused and does not wait either (`tools/heavy.test.py` runs these two lines).

**Production checks run on Nexus with Chrome.** Per the owner's standing guidance (1 January
2027, `#2027`), the M5 is a transient personal machine and nothing heavy runs on the release Mac
(`#1050`), so Nexus with installed Chrome is the canonical host for frozen production verification
checks (superseding the 24 December 2026 M5 default). WebKit crashes on Nexus, so Nexus runs the
Chrome production verification checks; WebKit-only checks remain optional on a Mac with WebKit when
explicitly needed. The core browser result and the production tier's checks are produced on Nexus
and carried to the release machine:

1. On Nexus (with Chrome), at the beta's commit:
   `node tools/release-tiers.mjs browser-core --commit <commit> --result <file>`.
2. On Nexus (with Chrome), on a copy of the frozen build, with the fingerprint `release.sh --beta` printed:
   `node tools/release-tiers.mjs production --frozen <copy> --fingerprint <fingerprint> --receipt <tiers>/<id>.json`,
   with the core browser result (and the sweeps result, when there is one) in the same `<tiers>`
   folder, and the cave driving report from Nexus in `../Syn3h-stable/nexus-suites/`
   there or named with `--nexus-cave`; without it that line reads `LOOK`. Read its `LOOK` lines there, ahead of the promotion.
3. Carry `<id>.json`, and `<id>.json.frame-cost.md` when there is one, to
   `../Syn3h-stable/tiers/` on the release machine.

`tools/release.sh --promote` reads that receipt and runs none of the checks itself. It reads it
first, straight after the fingerprint is compared with the beta's and before
`../Syn3h-stable/current` is moved, so a promotion that stops for a missing receipt leaves
nothing changed, and prints these lines. `MIRA_PRODUCTION_TIER_ON_MAC=<reason>` runs the tier on
the release machine instead, at the same early place, prints the reason, and needs the
coordinator's word each time. A
direct release (`MIRA_DIRECT_RELEASE`) is always an override: it freezes a new build in the same
run, so no receipt from Nexus can exist for it, and it is refused at the start without the same
named reason, which needs the coordinator's word each time.
`MIRA_TIER_FORCE=1` on a promotion that reads a receipt is refused in words: a new receipt is
made on Nexus. `MIRA_SKIP_TIER=1` is refused on a promotion and on a direct release (the
coordinator, 24 December 2026): it would ship with no receipt. It stays for a beta, whose suite
ran on Nexus on the exact commit, on the coordinator's word. The only way past the receipt is
`MIRA_PRODUCTION_TIER_ON_MAC=<reason>`.

**There is no dry promotion.** `tools/release.sh` and `tools/ship.sh` refuse `--promote` when
`MIRA_SHIP_DRY` asks for a dry run; until 24 December 2026 they ignored it and would have shipped.
To check a promotion without making one, on the release machine, in the checkout it would run from:
`node tools/frozen-fingerprint.mjs hash <frozen copy>`, which must print the fingerprint in
`release-notes/betas.tsv`, then `node tools/release-tiers.mjs production --frozen <frozen copy>
--fingerprint <fingerprint> --receipt ../Syn3h-stable/tiers/<id>.json --require-receipt`, which only
reads the receipt and must end 0. Neither deploys anything or moves `../Syn3h-stable/current`.
Ending 0 does not mean the promotion will pass: a promotion also checks the secrets, the approval,
the version and the notes.

**A receipt describes bytes, not a claim.** The fingerprint is given to the tier on the command
line. Nexus cannot recompute it: the fingerprint bundles the Worker with the release
checkout's `node_modules`, which a frozen copy only links to, so on another machine it fails or
differs for no fault. Do not replace the content hash with it. So the tier hashes what it tests, one sha256 over every file of the frozen copy
outside `node_modules` and top-level dot folders (a link is hashed by where it points; a Finder `.DS_Store` is passed over except inside `dist`, where it would be deployed), before the first check and again before the receipt,
and writes it into the receipt and the progress file. The promotion hashes the copy it is about
to ship the same way and refuses a receipt made on other bytes, saying which top-level part
differs or is missing. When it says `dist differs` and nothing was changed on purpose, look for
a `.DS_Store` that Finder left inside `dist` and delete it. A copy with one changed byte gets no promotion.

**The tools that made a receipt** (the coordinator, 24 December 2026). A receipt made by tools at
a commit the release checkout does not have is refused. So is one made when what the checks are
was different from the release checkout: `ops/browser-core.json`, a `tests/ui` file that list
names, or one of the tier's own files (`TIER_FILES` in `tools/release-tiers.mjs`: the tier and
the scripts it runs as checks). A receipt for a different set of checks is not a receipt for
these. Any other change under `tools/` or `tests/ui`, to `server/latency-proxy.ts` or to
`package-lock.json` since that commit prints a `LOOK` line
naming the commit and the changed files, and the promotion goes on.

`tools/release-tiers.mjs` runs these tiers directly and fails on any short result-line count.
`tools/release.sh --beta` runs the beta tier before freezing and summarizes live staging/beta
result counts; `--promote` reads the production tier's receipt for the exact frozen beta copy
before deploying.

**The receipt.** A passing production tier writes `../Syn3h-stable/tiers/<id>.json`, keyed by
the fingerprint, and a later run for the same id and fingerprint prints it instead of running
again. It says what ran the checks (the owner, 24 December 2026, #1103): the commit of the
checkout the tools ran from and that it had no changed tracked files, the machine, and for each
check the browser and its build as the browser reports itself. The tier refuses to start a
receipt run from a checkout with changed tracked files, and writes no receipt if the checkout
changed while the checks ran. It also refuses a receipt run whose settings change what the
checks do (`--switch-levels`, `MIRA_PROBE_GFX`, `MIRA_PROBE_PLANET`, `MIRA_PROBE_BACKENDS`,
`MIRA_PROBE_DROP`, `MIRA_PROBE_SECOND`, `MIRA_PROBE_AUTO`, `MIRA_FRAME_COST_PARAMS`, `MIRA_FRAME_COST_SKY`). A browser that is a headless shell, or anything other than
installed Chrome where a check asked for channel `chrome`, is recorded and printed as
`SUBSTITUTED BROWSER`; it is never refused on its name. A receipt written before 24 December
2026 does not say what ran it and is not reused: the tier says so and runs the checks again.

**A stopped promotion resumes.** Each check's pass is saved as it happens in
`../Syn3h-stable/tiers/<id>.json.progress`. A rerun keeps a saved pass only for the same frozen
id and fingerprint, the same bytes of the copy, the same machine, the same commit of an
unmodified checkout and the same browser builds, and
runs the rest; anything else runs again. The checkout is looked at again before every save, and
nothing more is saved once a tracked file has changed or the commit has moved. A pass made with
one of the settings above is never saved. `--only <check>` runs that check again whatever was
saved and never writes a receipt by itself, but its pass is saved, so a full run afterwards
keeps it. `--force` (`MIRA_TIER_FORCE=1` through `release.sh`) discards the saved passes and
the receipt. The reports do not resume: a stopped report is run by hand or left as `LOOK`.

**The time limit.** The production tier refuses to start with less than 5,400 s. It reads
`MIRA_HEAVY_TIMEOUT_S` and `MIRA_HEAVY_DEADLINE`, the epoch second at which whatever runs the
job will stop it; `tools/heavy.py` and the Nexus runner set the deadline for every job. The
deadline is the limit that applies whatever the job asked for: on 24 December 2026 a runner
removed the first variable and stopped a tier at 2,700 s that believed it had 7,200.

## The two steps

**Two stops the operator meets first** (24 December 2026, `#1050`, `#1103`):

- **A beta stops before freezing** unless a Nexus suite pass for the exact commit has been copied
  to the Mac (`../Syn3h-stable/nexus-suites/suite-<commit>.json`). Queue the suite on Nexus and
  pull its result before starting `tools/ship.sh --beta`; the refusal prints the lines.
- **A promotion stops before anything moves** unless Nexus's receipt for the frozen build is in
  `../Syn3h-stable/tiers/<id>.json`. Run the core browser checks and the production checks on
  Nexus with Chrome ahead of the promotion and carry the receipt over ("Production checks run on
  Nexus with Chrome", above); the refusal prints the lines.

1. **Beta.** The train is the exact tree the shared preview has shown (`ops/DECISIONS.md`, 24 December 2026, `#761`).
   During assembly, compare the [shader census](RELEASE-PERFORMANCE.md#shader-census) with the last beta.
   Report regressions for review before staging. The census does not block a build.
   The Orchestrator assembles the train on the Foreman's word, runs the train's checks,
   then `tools/ship.sh <n> "note" --beta` (accepted work check, Nexus pass, gap, load gate, dry run, load gate again, then `tools/release.sh <n>
   "note" --beta`). That freezes the build, deploys the frozen copy unedited to the staging
   Worker, checks it there (settle, frozen versions, full two-player smoke) and at
   https://beta.mira.cc/ (certificate, socket, short public check), and records it in
   `release-notes/betas.tsv` (version, milestone, commit, time, frozen id; commit it with the
   beta's record). Each two-player smoke waits up to ten minutes for half the processor to be idle
   (on staging, before the deploy), then goes on; `ship.sh` ends with how busy the machine was, and
   the operator passes those lines on (`tools/smoke-busy.py`, #920). Last, it checks room voice
   between two players on the live beta. A failure there prints `VOICE CHECK FAILED` and leaves the
   beta up: pass it on with the version. Production is
   not touched and no production tag is made. The Orchestrator tells the Foreman the version and
   the frozen id; the Foreman tells the owner.
2. **Promote.** Before asking for the owner's words, the coordinator runs
   `node tools/living-docs.mjs report` and reads each listed living document against the code
   (`AGENTS.md`, Living documents), updating it or stating that nothing it says has changed.
   Then, only when the Foreman relays the owner's approval of that version in their own
   words: `tools/ship.sh <n> "note" --promote <frozen-id> --approved <version> --approval "<the
   owner's words>"` (gap and load gate, no dry run, no build). release.sh refuses unless the
   version named is the version inside that frozen copy, the copy shipped as a beta, and
   production has not moved on since the beta was built. It deploys that same frozen copy to
   production, runs the public checks on both addresses, rolls back by itself on any failure,
   and records the owner's words beside the version in `../Syn3h-stable/approvals.tsv`. Then the
   usual record steps (notes time, STATE.md, push main and the three tags, the hosted check,
   publish the notes).

No rebuild between beta and production: the bytes the owner approved are the bytes that ship.

## Rules

- **Versions** are v26.11.DDnn, fixed when the beta is built and promoted unchanged, even on a
  later day. A beta that fails the owner's test is superseded by the next beta number; a
  version number is never reused for different bytes.
- **The beta is the build itself.** The page and the Worker tell beta from production by the
  hostname they are served on (robots and noindex, the beta mark by the version, invites and the
  share card on beta.mira.cc, an Updates notice that never sends testers to production). Nothing
  in the frozen copy is edited for beta. `--staging` (a check-only deploy) still marks its copy
  "[staging]" with a robots file; a beta never does.
- **Never hold back a beta deploy for active players.** Owner standing order (20 December 2026):
  never hold back a public beta deploy to `beta.mira.cc` because a player is in it. Keep
  active-player caution for production (`mira.cc`) deploys only. Automated checks still use
  private room names; a check that fills the public room (the full-room look) runs on a local
  Worker only, never on `beta.mira.cc`.
- **Close fully implemented issues on beta.** Owner standing direction (22 December 2026): once a
  GitHub issue is fully implemented and verified live on public beta (`https://beta.mira.cc/`),
  close it on GitHub immediately with a concise `(AI Generated)` closing comment naming the live
  beta version and commit, and strip stale workflow labels (`ready-to-merge`, `built-unshipped`,
  `factory:ready`, `factory:running`). Do not close issues that are only partially implemented,
  waiting on owner input (`needs-owner`), or parked on unshipped branches (`built-unshipped`).
- **The fingerprint.** A beta records a sha256 over everything its frozen copy would deploy: each
  file under dist/, both wrangler configs, and the Worker script wrangler bundles from the copy's
  own server code (which takes in the dependencies and bundler too, since a frozen copy links the
  checkout's node_modules). Promote recomputes it and refuses on any difference, so nothing can
  change between the owner's test and production without the tool noticing. Promote deploys
  from the frozen copy itself (its wrangler.toml, server/ and shared/), never from the checkout.
- **Secrets.** A Worker secret is declared in the config's `[secrets] required = [...]` (wrangler
  supports it). Setting a secret (`wrangler secret put`) deploys a new version of that Worker, so
  occupied rooms reset as in a release: set each one only where a deploy is about to reset them
  anyway. New bindings and vars are in the frozen copy's config and travel with it; a new resource
  such as an Analytics Engine dataset is created by Cloudflare on first write.
  - `--beta` requires every declared secret on the staging Worker (set it right before the beta's
    deploy) and only warns about production: "promote will need: <name> on syn3h". <!-- rename-keep -->
  - `--promote` (and any release to production) refuses, before deploying, if production lacks one.
  - The promote step, by hand, in one minute: wait until the load is under the gate, set the
    secret on syn3h from its private file (`wrangler secret put <name> --name syn3h < <!-- rename-keep -->
    <file>`, the value never printed), confirm it by name with `wrangler secret list --name
    syn3h`, then run `tools/release.sh <n> "note" --promote ...` at once (no ship.sh gap or <!-- rename-keep -->
    gate in between, so production's rooms reset once). Delete the private file after.
  - The creator key's hash waits in `~/.config/syn3h/creator-hash.pending` (mode 600) from the <!-- rename-keep -->
    key tool's run (tools/creator-key.mjs) until production has it. The key itself is only in the
    owner's `~/.config/syn3h/creator-links.txt`, which nobody else opens. A rotation reruns the <!-- rename-keep -->
    tool and repeats both steps.
- **Beta hosts are checked as they serve.** The beta Worker rewrites https://mira.cc/ in HTML and
  plain text to its own origin and marks HTML noindex, on beta.* and every workers.dev address
  (production's own workers.dev name included). The checkers (tools/lib/served.mjs) compare what a
  host serves against the frozen bytes with that same rewrite on beta hosts, and require noindex;
  production hosts stay byte for byte.
- **Resume, never redeploy.** If a beta's staging deploy happened but its checks or record did not,
  `tools/release.sh <n> "note" --beta --resume <frozen-id> --fingerprint <hash>` (the id and hash
  printed by the failed run) runs only the missing steps against that same copy. It refuses unless
  staging serves exactly that id and the copy still fingerprints to that hash. No second deploy,
  no second room reset, the same version for the same bytes.
- **No direct production release.** A plain `tools/release.sh <n> "note"` (or `--immediate`)
  builds and ships straight to production; it is refused unless `MIRA_DIRECT_RELEASE=<reason>`
  is set, and that is set only on the Foreman's explicit word. The reason is recorded beside the
  release in `../Syn3h-stable/approvals.tsv` as "DIRECT: <reason>".
- **Hotfix.** A fault that breaks production still goes through beta: ship the fix as a beta,
  and the owner may approve it in minutes. The Foreman relays the approval in the owner's own
  words as usual.

## Addresses

- Production: https://mira.cc/ (Worker `syn3h`). <!-- rename-keep: the Worker name -->
- Beta: https://beta.mira.cc/ (Worker `syn3h-staging`, its own rooms; Custom Domain attached on
  25 November 2026 with `MIRA_DOMAIN_WORKER=syn3h-staging tools/domain.sh attach beta.mira.cc
  --owner-approved --zone mira.cc`; rollback from the zone export
  `../Syn3h-stable/dns/20261125-133916-mira.cc`).

### Shared Players today counter

Before the first beta with the shared binding, confirm the deployed production Worker
exports `PlayersTodayDO` with its SQLite migration `v2` and binds it as `PLAYERS_TODAY`.
Hold the beta if that prerequisite is missing. The normal beta deploy binds the same
class through `script_name = "syn3h"` in `wrangler.staging.toml`. Keep `ROOMS` local
to each Worker. Beta needs no new migration, KV namespace or secret.

Check `/presence` on each host after the beta deploy. The first beta read or room report
forwards unexpired visits with their original deadlines. Allow for cached reads and
renewals before comparing `population.today`. A browser playing on both hosts counts
once over the rolling day. Each host reports only its own active players in
`population.online`. If the shared count is unavailable, the lobby can omit the daily
line. Rolling beta back to its old binding leaves existing visits to expire normally.
