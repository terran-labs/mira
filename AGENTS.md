# Mira

## Coordinator / Factory Foreman mode

Coordinator, Triage, Integrator and Release Operator first read `.claude/skills/mira-pico-factory/SKILL.md` from the target revision.
Reload after handoff or restart. Stop and report if missing.
Roll player-visible work into `mira-live` frequently as features compile and become playable without waiting for full unit suites; run the manifest guard before every swap (`ops/PROTOCOL.md` section 6). In playtest feedback replies, flag built, in-progress or planned improvements not yet in the owner's preview.
On every `mira-live` or WIP preview update, the Coordinator must open a fresh Global Question Card (`update_questions`, `audience: "owner"`) that same turn with the verified link, what changed and options for feedback and approval.

## Shared rules

- Sculpt and judge every planet's terrain first for playful [driving](src/world/AGENTS.md#driving) (buggy launches and catches over noise or dead-end walls; `src/world/AGENTS.md#playful-terrain-drivability-north-star`).
- Work in an isolated worktree; track work only in GitHub issues. Name branches by issue, label on push, target `origin/beta` with thin PRs (including peer tips) and declare stacks with `Depends-On: #<pr>` (`ops/PROTOCOL.md` section 3). Log owner feedback before building; use Global Question Cards (`update_questions`, `audience: "owner"`) for owner decisions; get approval before changing standing rules; coordinate shared changes.
- Require owner approval each time for production, staging crowd tests, repo images, studio site edits and history rewrites. Promote only the exact approved beta. Keep channel defaults identical.
- Use only the managed preview. Queue suites, builds and captures on Nexus (and M5 Max for portable full suites when eligible); follow `ops/PROTOCOL.md` sections 4, 6. Never print secrets or crash dumps. Stop only your own recorded PIDs.
- Generate assets unless the owner approves loading a named type. Keep reference meshes in `/tmp/` (never commit or cite). Tune via `shared/params.ts`.
- Only Omega and Cyber load Meshopt GLBs under cover, never at first load or lobby (#1025, #1833), max 250 KiB gzip / 400 KiB raw each; follow vehicle guide topology and Studio checks.
- Nonviolent play: never move, reset or respawn a player for where they drove; preserve saved poses.
- Keep diagnostic switches in production forever; register each new device gate in `src/core/fieldSwitches.ts` (read once, default no-op, shown in Diagnostics).
- Test player invariants (`docs/TEST-STANDARD.md`), report tuning separately, drive full-suite time toward `< 5 min` and justify blocking tests `> 10 s`. Check UI on phone and desktop. Low/medium-risk PRs reach `ready-to-merge` on `typecheck`, `check:rules`, affected tests and visual proof when relevant, riding the beta train's combined full suite (bisect if red); pre-merge full suites only for high-risk shared core, physics, net/server or worldgen. Drive physics against `main`; boot Workers for net. Fix or delete failures that day.
- Report verified results only; distinguish proposed, built, tested, accepted, beta and live; correct errors immediately.
- Start GitHub issues, comments and PR bodies with `(AI Generated)` and a blank line. Omit it from release notes and internal messages. Never use em dashes, en dashes or double hyphens in prose.

## Required reading by task

Apply across directories and reviews.

- UI, lobby switches `src/ui/AGENTS.md`
- Vehicles, physics `src/vehicles/AGENTS.md`
- World, water, terrain, saves `src/world/AGENTS.md`
- Visuals, captures `.claude/skills/mira-art-style/SKILL.md`
- Rendering, startup, living docs, budgets `.claude/skills/mira-performance/SKILL.md`, `docs/PERFORMANCE-STANDARDS.md`
- Issues, pushes, reviews `.claude/skills/mira-github-story/SKILL.md`, `ops/PROTOCOL.md` sections 2, 3, 5
- Releases, weekly updates `ops/RELEASE.md`, `.claude/skills/mira-release-notes/SKILL.md`
- Video `.claude/skills/mira-video-production/SKILL.md`

## Distance fog and occlusion

See `src/world/AGENTS.md#distance-fog-and-occlusion`.
