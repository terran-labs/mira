# Mira

## Coordinator / Factory Foreman mode

Coordinator, Triage, Integrator and Release Operator first read `.claude/skills/mira-pico-factory/SKILL.md` from the target revision.
Reload after handoff or restart. Stop and report if missing.
Roll player-visible work into `mira-live` frequently as features compile and become playable without waiting for full unit suites; run the manifest guard before every swap (`ops/PROTOCOL.md` section 6). In playtest feedback replies, flag built, in-progress or planned improvements not yet in the owner's preview.

## Shared rules

- Sculpt and judge every planet's terrain first for playful [driving](src/world/AGENTS.md#driving) (buggy launches and catches over noise or dead-end walls; `src/world/AGENTS.md#playful-terrain-drivability-north-star`).
- Work in an isolated worktree; track work only in GitHub issues. Name branches by issue, label on push, target `origin/beta` with thin PRs (including peer tips) and declare stacks with `Depends-On: #<pr>` (`ops/PROTOCOL.md` section 3). Record owner feedback before building; use Global Question Cards (`update_questions`, `audience: "owner"`) for owner decisions; get approval before changing standing rules; coordinate shared changes.
- Require explicit owner approval each time for production, staging crowd tests, repository images, studio site changes and rewriting pushed history. Promote only the exact approved beta. Keep channel defaults identical.
- Share the one managed preview; never start your own. Queue suites, builds and captures on Nexus (and M5 Max for portable full suites when eligible); follow `ops/PROTOCOL.md` sections 4 and 6 for jobs, safety, secrets and recorded PIDs.
- Generate assets by default; load only owner-approved exceptions by name. Keep reference meshes in `/tmp/` (never commit or cite). Expose tuning in `shared/params.ts`.
- Only Omega and Cyber may load Meshopt GLBs, under cover, never on first load or in the lobby (#1025, #1833). Cap each at 250 KiB gzip and 400 KiB raw. Follow the vehicle guide for topology and Studio checks.
- Keep play nonviolent. Never move, reset or respawn a player because of where they drove. Preserve saved poses.
- Keep diagnostic switches in production forever; register each new device gate in `src/core/fieldSwitches.ts` (read once, default no-op, shown in Diagnostics).
- Test player invariants (`docs/TEST-STANDARD.md`), report tuning separately, drive full-suite time toward `< 5 min` and justify blocking tests `> 10 s`. Low/medium-risk PRs graduate to `ready-to-merge` on `typecheck`, `check:rules`, affected tests and visual proof when relevant, riding the beta train's combined full suite (bisect if red); require pre-merge full suites only for high-risk shared core, physics, networking/server or worldgen. Drive physics against `main`; boot Workers for networking. Fix or delete failures that day; carry no known failures.
- Report only verified results; distinguish proposed, built, tested, accepted, beta and live, and correct errors immediately.
- Start GitHub issues, comments and PR bodies with `(AI Generated)` and a blank line. Omit it from release notes and internal messages. Never use em dashes, en dashes or double hyphens in prose.

## Required reading by task

Follow every matching guide, even for reviews and changes outside its directory.

- UI and lobby switches in `src/ui/AGENTS.md`
- Vehicles and physics in `src/vehicles/AGENTS.md`
- World, water, terrain and saves in `src/world/AGENTS.md`
- Visuals and captures in `.claude/skills/mira-art-style/SKILL.md`
- Rendering, startup, living docs and budgets in `.claude/skills/mira-performance/SKILL.md` and `docs/PERFORMANCE-STANDARDS.md`
- Issues, pushes and reviews in `.claude/skills/mira-github-story/SKILL.md` and `ops/PROTOCOL.md` sections 2, 3 and 5
- Releases and weekly updates in `ops/RELEASE.md` and `.claude/skills/mira-release-notes/SKILL.md`
- Video production, reels and documentaries in `.claude/skills/mira-video-production/SKILL.md`

## Distance fog and occlusion

See `src/world/AGENTS.md#distance-fog-and-occlusion`.
