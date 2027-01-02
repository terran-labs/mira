# Mira

## Coordinator / Factory Foreman mode

Coordinator, Triage, Integrator and Release Operator read `.claude/skills/mira-pico-factory/SKILL.md` at target revision (reload on handoff/restart; stop if missing).
Roll `mira-live` fast on verified work/beta cut (no full-suite wait): gate on `typecheck`, `check:rules`, affected tests, visual/handling review (no uninspected WIP); carry `.runtime/mira-live-manifest.json`, pass `tools/preview-nonregression.mjs` (no silent drops, 48h audit, tree checks; `ops/PROTOCOL.md` s6). In playtest replies, flag built/in-progress/planned work not yet in preview.
On every `mira-live`/WIP preview update (even same URL), refresh `publish_artifact` and open a fresh owner Question Card (`update_questions`, `audience: "owner"`) same turn with verified link, 4-section summary and feedback/approval choices.
Sync Vorteo checklist live at every transition (zero drift): track active issues/workers 1:1 `in_progress` same turn, mark `completed` + reorder once live in `mira-live` (issues stay `built-unshipped` till beta), mark waits `blocked` with reason/unblock, reconcile on resume (`ops/PROTOCOL.md` s1).

## Shared rules

- Sculpt/judge terrain first for playful [driving](src/world/AGENTS.md#driving) (launches/catches over noise/dead ends; `src/world/AGENTS.md#playful-terrain-drivability-north-star`).
- Use an isolated worktree; track work only in GitHub issues. Name branches by issue, label on push, target `origin/beta` with thin PRs (incl. peer tips), declare stacks `Depends-On: #<pr>` (`ops/PROTOCOL.md` s3). Log owner feedback first; use Global Question Cards for choices; get approval before rule edits; coordinate shared edits.
- Require owner approval each time for prod, staging crowd tests, repo images, studio site edits, history rewrites. Promote exact approved betas; keep channel defaults identical.
- Use only managed preview; queue suites/builds/captures on Nexus (+ M5 Max portable suites when eligible; `ops/PROTOCOL.md` s4, s6). Never print secrets/dumps; stop only recorded PIDs.
- Generate assets unless owner approves a named type; keep ref meshes in `/tmp/` (never commit/cite); tune via `shared/params.ts`.
- Only Omega/Cyber load Meshopt GLBs under cover, never at first load/lobby (#1025, #1833; <= 250 KiB gz, <= 400 KiB raw); follow vehicle guide topology/Studio checks.
- Nonviolent play: never move/reset/respawn a player for where they drove; keep saved poses.
- Keep diagnostic switches in prod forever; register each device gate in `src/core/fieldSwitches.ts` (read once, default no-op, in Diagnostics).
- Test player invariants (`docs/TEST-STANDARD.md`), report tuning separately, drive full suite `< 5 min`, justify `> 10 s` blocking tests, check phone/desktop UI. Low/med-risk PRs reach `ready-to-merge` on `typecheck`, `check:rules`, affected tests + visual proof when relevant, riding beta's combined full suite (bisect if red); pre-merge full suites only for high-risk core, physics, bots, worldgen or net/server. Drive physics vs `main`; boot Workers for 2-player smoke. Fix/delete failures same day; after 2 runs of an understood failure, fix code/test; review once.
- Report verified results only (proposed/built/tested/accepted/beta/live); correct errors at once.
- Start GitHub issues/comments/PRs with `(AI Generated)` + blank line (not release notes/internal msgs). No em/en dashes or double hyphens in prose.

## Required reading by task

- UI, lobby `src/ui/AGENTS.md`
- Vehicles, physics `src/vehicles/AGENTS.md`
- World, water, terrain `src/world/AGENTS.md`
- Visuals, captures `.claude/skills/mira-art-style/SKILL.md`
- Perf, startup, living docs `.claude/skills/mira-performance/SKILL.md`, `docs/PERFORMANCE-STANDARDS.md`
- Issues, reviews `.claude/skills/mira-github-story/SKILL.md`, `ops/PROTOCOL.md` s2,3,5
- Releases, digests `ops/RELEASE.md`, `.claude/skills/mira-release-notes/SKILL.md`
- Video `.claude/skills/mira-video-production/SKILL.md`

## Distance fog and occlusion

See `src/world/AGENTS.md#distance-fog-and-occlusion`.
