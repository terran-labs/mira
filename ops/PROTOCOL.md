# Coordination protocol

How the Mira lanes work together. Written for the first weekend (14 and 15 November 2026) and
revised on 27 November 2026 for the handover to factory operation. Later explicit owner
decisions take precedence over historical notes.

Roles: the Foreman is whoever coordinates the work and accepts results; the Orchestrator is
whoever merges and releases. A factory may name these roles differently; the rules attach to
the role, not the thread. The backlog is this repository's GitHub issues (`AGENTS.md`, the
working agreement).

## 1. One trunk, one merger

`main` is the only integration branch and the Orchestrator is the only thread that
merges into it. Everyone else commits to their own branch in their own worktree and hands
off by message. Nobody but the Orchestrator edits the integration checkout.

## 2. Every lane has a file fence

A lane owns the paths listed for it in `ops/LANES.md` and nothing else. A change outside the
fence is a request to the Orchestrator, which routes it to the owning lane. Shared seams
(the `Vehicle` interface, `shared/params.ts`, `main.ts` wiring, the terrain data contract)
change only through the lane that owns them, and the Orchestrator announces a seam change
to every lane that consumes it.

## 3. One gate, the same for everyone

A handoff is ready when, on the lane branch with `main` merged in first:

1. `npm run typecheck` passes.
2. The lane's own test folder passes (`npx vitest run tests/<lane>`).
3. `node tools/smoke.mjs <lane preview url>` prints `SMOKE OK`.

Lanes run their own tests; the Orchestrator owns combined acceptance. Heavy jobs
(test runs, builds, headless browsers) go through the integration `tools/heavy.sh`, which
allows three at once machine-wide. Always call it by the trunk path,
`/Users/vtn/dev/Syn3h/tools/heavy.sh`, never a worktree copy: only the trunk's carries the time
limit, the reaping of a finished job's leftovers and the priority lane (`MIRA_HEAVY_PRIORITY=1`,
for release-path jobs, and for a weekly video render the owner has specifically asked to
prioritise, in the coordinator's thread or the weekly video thread, 11 December 2026; nothing
else), and a waiter on an old copy does not honour the lane (26 November
2026). `tools/heavy.sh status` shows holders, ages and waiters without taking a slot.
Every job is stopped after 30 minutes unless it sets `MIRA_HEAVY_TIMEOUT_S`: a production-tier run
(the full browser set, the 5x6 performance matrix) sets its own, for example 3600, or it is cut
short and only part of it runs (26 November 2026: a step-2 batch stopped after 26 of 51 checks and
the matrix after 17 of 30 cells). Report what ran from the result lines, never as a total.
`tools/vehicle-switch-cost.mjs`'s camera orbit does not move under the Orchestrator's runner (every
row invalid, "camera did not move", 26 November); its builder's runs measure. To fix another day.
The production tier includes a GL error check on WebGL 2: the frame-cost table on both backends
(tools/quality-frame-cost.mjs stops on any gl.getError() after a level) must finish with zero GL
errors (26 November: v26.11.2601 raised about six per frame on WebGL 2, and was not promoted).
Unit tests and typechecks need no allocation or
permission: run them. There is no separate runtime allocation, receipt or pin step; the
testing principle in `AGENTS.md` sets how much checking a change needs.

Replace preview configuration atomically. When editing `paseo.json`, write a complete
temporary sibling file, parse it successfully, then rename it over the destination. Do not
truncate the live file while writing: the broker can read invalid JSON, fail closed and
remove every affected HTTPS mapping even while its backend continues running. The service
owner handles recovery through one scoped broker start, or restart if the definition changed,
then verifies both the HTTPS response and rendered content. Old ready receipts do not prove
current availability. Query one service when needed, not every reservation with bare status.

## 4. Merge in batches, tag what is good

The Orchestrator merges ready handoffs in a batch, runs the full suite (`tools/heavy.sh npx vitest run`
and `tools/heavy.sh npm run test:tools`, the Node tooling tests vitest excludes) and the smoke test
once, fixes seam breakage, tags a milestone, and updates the dashboard. A batch that cannot
be made green in fifteen minutes is reverted and returned to its lane. Green means the
suite exits zero: there is no list of accepted failures.

The Foreman sets priorities, assigns builders and accepts results. The Orchestrator is
the single merger and release executor and acts on the Foreman's direction (the owner,
16 November 2026). Owner-visible interface work goes first in every batch.

## 5. Features default on in normal play

The owner superseded the default-off policy. Developed features must work through normal
entry without special URLs. Keep user off controls, mutually exclusive choices, biome
rules and hardware quality tiers. Report unfinished or broken exceptions explicitly,
with the work needed to validate them; do not silently hide them behind a flag.

The Orchestrator owns shared defaults in `shared/params.ts` and composition in
`src/main.ts`. Lanes may change their own parameter modules and send shared wiring
hunks. Validate the combined default experience, including fresh rooms and deliberate
off choices. Stored room values lack provenance: preserve them rather than guessing
which false values were old defaults and which were host choices.

## 6. Two channels: beta and production

`ops/RELEASE.md` is the rule. Every release is a beta first, on the beta address, and reaches
production only when the owner approves that exact version in their own words. Production
ships the frozen beta build, never a rebuild. A failed live check rolls back by itself; then
stop and report. Results from one frozen build do not validate another.

The first weekend's permission for overnight production releases without the owner's viewing
ended on 25 November 2026 and must not be relied on.

## 7. Handoffs and digests have a fixed shape

Lane to Orchestrator, on handoff:

    Branch and commit:
    What changed (two lines):
    Gate: typecheck / lane tests / smoke
    Touched outside my fence: (none, or what and why)
    Needs the owner's eyes or ears: (none, or what)

Orchestrator to Foreman, at each milestone tag and whenever the owner is needed:

    Tag and test count:
    Merged since last digest:
    In flight, by lane:
    Idle lanes and what they could take next:
    Needs the owner:
    Risks:

Foreman to owner: a short update when something is playable, broken, or needs him. Not a
relay of the above.

## 8. State lives in files, not in a context window

The Orchestrator's thread was 71 percent through its context when this was written. It
keeps `ops/STATE.md` on `main` current at every milestone: lanes and their agent
ids, what each is doing, preview commands, known breakage, and what is owed. A compacted or
replacement Orchestrator must be able to resume from that file and `ops/BACKLOG.md` alone.

## 9. The owner talks to leads directly; decisions still get written down

When the owner gives a lead an instruction in its own thread, the lead follows it and sends
the Orchestrator one line saying what changed and whether it touches a shared seam. The
Foreman reads lead threads on each sweep and records owner decisions in `ops/DECISIONS.md`.

## 10. Acceptance comes before a release, and from one place

A branch joins a release only when the Foreman has reviewed its diff and its result (frames
for anything visible, a real browser drive for physics) and named its tip as accepted. The
Orchestrator checks that the tip it merges is the tip that was named, on the remote, and does
not take a hash from a builder's message. A branch that changes shared code runs the whole
suite before it is accepted. One review, of the change: see the testing principle in
`AGENTS.md`.

## 11. Never kill processes by name

`pkill`, `killall` and any kill that matches on a name or command line are forbidden for
every lane, with no exceptions. Stop only processes you started, by the PID you recorded
when you started them. At 5:30pm on Saturday a malformed `pkill` terminated every lane's
servers, Chrome, the Claude app and the Vorteo host daemons. It was the second name based
kill to cause damage that day.

## 12. Every viewable page is linked from the top of the dashboard

Set by the owner at 7:10pm on Saturday. The dashboard opens with one block of links to
everything he can look at: the live game, production once it exists, each lab page (terrain,
planets, score, effects, bots, skins) and each lane's own preview. A handoff that adds or
moves a viewable page names its path in the handoff note, and the Orchestrator adds the
link in the same merge. Since 16 November 2026 this is the Orchestrator's job at each
merge and not an automated test: a missing link is not a bug a player can hit, so it does
not block a release. Dead links come off, or
are marked down, at each sweep.

## 13. Never print anything that may hold a credential

Set by the Foreman on 17 November 2026, after a Chrome crash dump from a smoke held the
Cloudflare token and an agent printed part of that dump into its own transcript.

- Never run `strings`, `cat`, `head`, `tail`, `less`, `xxd`, or `grep` without `-c` or `-l` on a
  crash dump (`*.dmp`, Crashpad folders, core files), a process environment (`env`, `ps e`,
  `/proc/*/environ`), a token file, or any file that may hold a credential. Count or list
  matches only (`grep -c`, `grep -l`), match on a short prefix, and redact in place without
  printing (keep the length, overwrite the value).
- Credentials go only to the command that needs them: release scripts read the Cloudflare token
  into an unexported variable and pass it with `cf <command>` (tools/cloudflare-token.sh).
  Browsers a check launches get `browserEnv()` (tools/lib/safe-env.mjs), which drops every
  variable named like TOKEN, SECRET, KEY, PASSWORD or CLOUDFLARE. tools/secret-env.test.mjs fails
  if a child can see one.
- A credential that reaches a transcript, a log, a dump or a commit is treated as exposed: say
  so to the Foreman at once, by name never value, and the owner rotates it.
