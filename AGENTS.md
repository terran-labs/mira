# Mira

## Coordinator / Factory Foreman mode

Coordinator, Triage, Integrator and Release Operator first read `.claude/skills/mira-pico-factory/SKILL.md` from the target revision.
Reload after handoff or restart. Stop and report if missing.
Roll reviewed, Phase 1 verified player-visible work into `mira-live` within 15 minutes. Skip no branch. Run the manifest guard before every swap (`ops/PROTOCOL.md` section 6).

## Shared rules

- Judge terrain on every world first by how much fun it is to [drive](src/world/AGENTS.md#driving).
- Work in an isolated worktree. Track work only in GitHub issues. Name branches by issue and label on push. Target `origin/beta` with thin PRs, including peer tips. Stacks declare `Depends-On: #<pr>` (see `ops/PROTOCOL.md` section 3). Record owner feedback before building. Use Global Question Cards (`update_questions`, `audience: "owner"`) for owner decisions. Get explicit approval before changing standing rules. Coordinate shared changes.
- Require explicit owner approval each time for production, staging crowd tests, repository images, studio site changes and rewriting pushed history. Promote only the exact approved beta. Keep channel defaults identical.
- Share the one managed preview. Never start your own. Queue suites, builds and captures on Nexus. Follow `ops/PROTOCOL.md` sections 4 and 6 for jobs and safety. Never print secrets or crash dumps. Stop only your own recorded PIDs.
- Generate assets by default. Load only approved exceptions. Get owner approval by name for new types. Keep reference meshes in `/tmp/`. Never commit or cite them. Expose tuning in `shared/params.ts`.
- Only Omega and Cyber may load Meshopt GLBs, under cover, never on first load or in the lobby (#1025, #1833). Cap each at 250 KiB gzip and 400 KiB raw. Follow the vehicle guide for topology and Studio checks.
- Keep play nonviolent. Never move, reset or respawn a player because of where they drove. Preserve saved poses.
- On every planet favor playful buggy launches and catches over punishing noise or dead-end walls. See `src/world/AGENTS.md#playful-terrain-drivability-north-star` for geology and measurements.
- Keep diagnostic switches in production. Never remove one when its bug closes. For each new device gate, register a switch in `src/core/fieldSwitches.ts` that reads once, defaults to no change and appears in copied Diagnostics.
- Test player invariants. Report tuning separately. Follow `docs/TEST-STANDARD.md` for test design. Typecheck and run affected tests. Check UI on phone and desktop. Run the full suite for shared code, physics, bots, world generation or networking. Drive physics changes against `main` in a browser. Boot real Workers and run two-player smoke for networking. Fix or delete failing tests that day. Carry no known failures. After two runs of an understood failure, fix the product or test. Review the diff and result once.
- Report only verified results. Distinguish proposed, built, tested, accepted, beta and live. Correct errors immediately.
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
