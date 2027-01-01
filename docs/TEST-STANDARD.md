# Test Standard for Mira

Companion to the testing principle in `AGENTS.md` ("test what must stay true, report what is
tuned"). The principle says what a test is for. This document says how big the suite is, what
runs at each release stage, which limits a run meets, and how those facts are kept true.

Last reviewed: 2026-12-24. How this document is kept true is in section 6.

This document states only what has been measured, what the code enforces, and what has been
decided, and says which. Proposals and open questions are on issue `#1103` until they are settled.

## 1. The rule for a new or changed test

Four lines, carried in every builder's assignment since 24 December 2026 and approved by the
owner that day, after the audit on `#1103` measured about 40 new test files a day:

1. A fix adds a case to the existing test of that subject. It does not start a new file.
2. A new test file opens by naming the fault a player would hit if it failed.
3. A test asserts what the game does, never how the code is built. A test that reads source
   text, or has to be edited whenever its subject is rebuilt, is pinning the build.
4. A number in an assertion comes from the parameter registry (`shared/params.ts`), unless the
   owner would call a change to that number a bug.

One more, from a fault found on 24 December 2026: an assertion belongs in the test's own body.
An assertion inside a function the test hands to the game can be caught by the game's own error
handling, and then the test passes while its check fails. `tests/net/remote-arrival.test.ts` did
exactly that: it expected two arguments where the game had passed three since trim was added,
and stayed green.

`node tools/test-audit-report.mjs change <base>` lists the tests a change adds or edits that
deserve a second look under these lines. It reads git and the files, takes under a second, and
is advice: it never fails anything.

## 2. What the suite is

Measured on 24 December 2026 at commit `fd438e6c7`, from the files and from the saved log of one
full run on Nexus (source: the audit on `#1103`). These are measurements with a date, not
budgets. Replace them only with a new measurement.

| | Count |
|---|---:|
| Test files run by vitest (`tests/`) | 1,299 |
| Tests those files run | 10,481 (10,479 passed, 2 skipped) |
| Tests written as a call in source | 7,881 |
| Tests made by loops and tables | 2,600, in 303 files |
| Tool test files (`npm run test:tools`) | 55 node, 2 Python |
| Test files created in the 30 days before | 971 of 1,356 |
| Time inside test files, added across workers | 1,130 s on the quietest of four runs |
| Files over ten seconds | 15, holding 317 s of that |

Where the time goes, same run: `tests/world` 676 s, `tests/vehicles2` 152 s, `tests/water` 75 s,
`tests/bots` 71 s, `tests/core` 58 s. `tests/ui` runs 1,752 tests in 12 s.

Two kinds of test run in two places (`vite.config.ts`, `tools/run-tool-tests.mjs`): vitest runs
everything under `tests/`; the tools' own tests use `node:test` and Python's `unittest` and run
with `npm run test:tools`. The filming tools' tests run with `npm run test:cinema`, outside a
release.

## 3. What runs at each release stage

`ops/RELEASE.md` sets the stages. The table shows the default browsers for the checks in
`tools/release-tiers.mjs` and `ops/browser-core.json`. All ten core checks use Chrome by default.
Set `MIRA_CHECK_WEBKIT=1` to run the WebKit cases in eight of them.

<!-- generated:releaseChecks -->
| Tier | Required check | Runs | Browsers it starts |
|---|---|---|---|
| Beta | `typecheck` | | none |
| Beta | `unit-suite` | | none |
| Beta | `tool-tests` | | none |
| Production | `browser-core` | `tests/ui/galaxy.mjs` | Chrome |
| Production | `browser-core` | `tests/ui/tap-to-begin.mjs` | Chrome |
| Production | `browser-core` | `tests/ui/touch-stick.mjs` | Chrome |
| Production | `browser-core` | `tests/ui/play-controls-leave.mjs` | Chrome |
| Production | `browser-core` | `tests/ui/boot-veil.mjs` | Chrome |
| Production | `browser-core` | `tests/ui/cursor.mjs` | Chrome |
| Production | `browser-core` | `tests/ui/gear-wired.mjs` | Chrome |
| Production | `browser-core` | `tests/ui/saved-worlds.mjs` | Chrome |
| Production | `browser-core` | `tests/ui/phone-panels.mjs` | Chrome |
| Production | `browser-core` | `tests/ui/sidebar.mjs` | Chrome |
| Production | `gl-error-probe` | `tools/gl-error-probe.mjs` | Chrome |
| Production | `quality-frame-cost` | `tools/quality-frame-cost.mjs` | Chrome |
| Production | `vehicle-switch-cost` | `tools/vehicle-switch-cost.mjs` | Chrome |
| Production | `latency-smoke` | `tools/net-smoke.mjs` | Chrome |
| Production | `runtime-assets` | `tools/runtime-assets-check.mjs` | Chrome |
| Production | `reconnect-check` | `tools/reconnect-check.mjs` | Chrome |
<!-- /generated:releaseChecks -->

What the code enforces about these (`tools/release-tiers.mjs`, read 24 December 2026 at v26.12.2414):

- The beta tier runs none of its three checks on the release machine. It reads the suite result Nexus
  saved for exactly this commit and tree, counts all three again from the log lines, and refuses when
  the result is missing, failed or for another commit. Only `MIRA_BETA_SUITE_ON_MAC=<reason>` runs
  them there.
- The ten `browser-core` checks run when a beta is cut, from source, on a dev server, in a checkout
  of the beta's commit (`release-tiers.mjs browser-core`). The production tier only reads their saved
  result, and refuses when it is missing, failed or for another commit. The six other production
  checks run on the frozen copy that ships.
- The Rift traffic test compares opaque town surfaces and launch lights with the base
  warm-up mesh. Count actual pipeline requests before reveal on both entry routes,
  since a matching vertex layout alone cannot catch a second pass.
- The production `gl-error-probe` rejects page and graphics errors, synchronous builds in play
  and builds for visible or previously drawn objects. An async warm-up can pass only when the
  object stays excluded and undrawn until the promise resolves. A draw before completion fails.
  The probe logs late requests and finishes, even across reveal. It reports node graphs
  that reuse a ready pipeline as `graph_only` and checks their frames too. From one frame before
  each request through one after completion, allow at most one interval over 25 ms and
  none over 36 ms. Adjacent intervals over 25 ms fail even across spans. Landing frames
  inside a span count. WebGL timing must cover at least as many late builds and undrawn
  async pipelines as the separate error pass. Overloaded timing with late work blocks
  the receipt until a quiet rerun. See section 6 of
  `docs/PERFORMANCE-STANDARDS.md` and the decision of 28 December 2026 (#1130, #1477).
- `quality-frame-cost` fails on a page error or a WebGL error, and when it has not drawn all six levels
  on both backends. Its timings are a report.
- With `--receipt` and `--fingerprint`, the production tier saves each check as it passes, so a stopped
  run goes on where it stopped: on the same machine, for the same frozen copy, tools commit and browser
  builds. The saved `browser-core` result is read anew each time.
- It writes its receipt after all seven required checks have passed, and only from a checkout with no
  changed tracked files. A complete receipt for the same frozen copy and fingerprint is reused, unless
  the checks themselves have changed since. `--only <check>` runs one check and writes no receipt; with
  `--receipt` and `--fingerprint` its pass is saved for a later full run.
- The receipt records the version, commit, fingerprint, a hash of the frozen copy, the time limit, the
  tools' commit and machine, and each check's counted result, duration and browser builds.
- Reports come after the receipt: the frame cost timings, the long sweeps and the cave drive sweep. The
  last two are read from results saved for the commit; only `MIRA_CAVE_REPORT_ON_MAC=<reason>` makes
  the tier run the cave drive sweep. A report does not change the verdict, with one exception that is
  off today: `MIRA_SWEEPS_REQUIRED=1` refuses a promotion whose long sweeps have not passed.

The long sweeps are cases held out of the blocking suite: the same checks over more worlds, seeds and
They include the Rift survey of 40 worlds (#1097), which checks canyon views and the fallback pad. A blocking run prints them as skipped,
with names that begin "long sweep:"; `npm run test:sweeps` runs those files whole. No tier runs them: the
release operator queues them after each beta (`ops/RELEASE.md`).

Durations on the release Mac, from the eleven saved receipts of 30 November to 13 December 2026, when
the tier still ran `browser-core` itself (median, with the range): the whole production tier 1,402 s
(1,226 to 2,217); `browser-core` 561 s (510 to 1,077); `quality-frame-cost` 390 s; `gl-error-probe`
165 s; `vehicle-switch-cost` 158 s; `latency-smoke` 57 s; `runtime-assets` 40 s; `reconnect-check` 17 s.

## 4. The limits a run meets

A test sets no timeout of its own below the ordinary 60 seconds.

Generated from `vite.config.ts` and `tools/release-tiers.mjs`.

<!-- generated:testLimits -->
| Limit | Seconds | In code |
|---|---:|---|
| One test | 60 | `testTimeout`, `vite.config.ts` |
| One setup or teardown hook | 60 | `hookTimeout`, `vite.config.ts` |
| Branch tier, whole job | 1800 | `TIER_TIMEOUT_DEFAULTS.branch` |
| Beta tier, whole job | 3600 | `TIER_TIMEOUT_DEFAULTS.beta` |
| Production tier, whole job | 7200 | `TIER_TIMEOUT_DEFAULTS.production` |
| Shortest limit the production tier accepts | 5400 | `MIN_PRODUCTION_TIMEOUT_S` |
| Core browser checks, run at the beta cut | 2400 | `BROWSER_CORE_TIMEOUT_S` |
| Long sweeps (a report, unless `MIRA_SWEEPS_REQUIRED=1`) | 1800 | `SWEEPS_TIMEOUT_S` |
| Cave drive report (a report, never a verdict) | 900 | `CAVE_REPORT_TIMEOUT_S` |
<!-- /generated:testLimits -->

A timeout is there to stop a hung test, not to time one (`vite.config.ts`): the 60 second test
limit replaced vitest's 5 second default after world generation tests failed at a machine load of
45 with nothing wrong. A tier's limit stops nothing itself: the tier sets `MIRA_HEAVY_TIMEOUT_S`
for the heavy queue, which stops the whole job when it is reached. The limits of the queue and of
the Nexus scripts are in those tools.

## 5. What an audit must never weaken

From `ops/PROTOCOL.md`, section 8: the invariants `AGENTS.md` names (no reset, vehicle water
effects, channel parity, the fleet tire standard, water draw order, living documents, the build
size gate, field switches), and the tests of tools that decide a release verdict.

## 6. How this document is kept true

- **Generated blocks.** Sections 3 and 4 are filled by `node tools/living-docs.mjs sync`.
  `tools/living-docs.test.mjs` and `tools/release.sh` fail when a block is stale, so a change to
  a limit, to the required checks or to `ops/browser-core.json` runs `sync` in the same change.
- **Measured numbers.** Section 2 and the durations in section 3 carry their date and source.
  The suite's counts change with almost every merge, so they are not generated here: a generated
  count would go stale on every branch that adds a test. `node tools/test-audit-report.mjs
  weekly <suite log>` prints the current counts and the week's change.
- **The weekly report** runs on Tuesdays at 8:00 AM PST (the owner's approval of 24 December 2026)
  and only measures; acting on it follows `ops/PROTOCOL.md`, section 8. Its suite log is the one for
  the newest beta's commit: on Nexus, `~/mira-queue/suites/suite-<full commit>.json` holds the
  result and `~/mira-logs/suite-<first nine of the commit>-<MMDD-HHMMSS>-vitest.log` the log (the
  newest, if several). A missing log is reported as missing; the report never falls back to another
  commit. Its measurements come from `tools/test-audit-report.mjs` (`weekly`, `growth`, `churn`,
  `timings`), which reads git, the test files and saved suite logs and runs no test.
- **Drift.** `node tools/living-docs.mjs report` lists the commits to the files this document
  describes since it was last edited.
- **Review line.** Change "Last reviewed" only after reading the whole document against the code.
