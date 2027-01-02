# Mira

## Coordinator / Factory Foreman mode

Coordinator, Triage, Integrator and Release Operator first read `.claude/skills/mira-pico-factory/SKILL.md` from the target revision.
Reload after handoff or restart. Stop and report if missing.
Roll `mira-live` fast when features verify or beta ships (no full-suite wait): require `typecheck`, `check:rules`, affected tests and visual/handling review (no uninspected WIP); carry `.runtime/mira-live-manifest.json`, pass `node tools/preview-nonregression.mjs --prev <sha> --next HEAD` (no silent drops, 48h unpushed branch audit, tree assertions), refresh `publish_artifact` and post a 4-section Preview Question Card (`ops/PROTOCOL.md` section 6).

## Shared rules

- Judge every planet's terrain first for playful [driving](src/world/AGENTS.md#driving) (buggy launches and catches over noise or dead-end walls; `src/world/AGENTS.md#playful-terrain-drivability-north-star`).
- Work in an isolated worktree; track work only in GitHub issues. Name branches by issue, label on push, target `origin/beta` with thin PRs (including peer tips) and declare stacks with `Depends-On: #<pr>` (`ops/PROTOCOL.md` section 3). Log owner feedback before building; use Global Question Cards (`update_questions`, `audience: "owner"`) for owner decisions; get approval before changing standing rules; coordinate shared changes.
- Require explicit owner approval each time for production, staging crowd tests, repo images, studio site changes and history rewrites. Promote exact approved betas. Keep channel defaults identical.
- Share the one managed preview; never start your own. Queue suites, builds and captures on Nexus; follow `ops/PROTOCOL.md` sections 4 and 6. Never print secrets or crash dumps. Stop only your own recorded PIDs.
- Generate assets by default; load only owner-approved exceptions by name. Keep reference meshes in `/tmp/` (never commit or cite). Expose tuning in `shared/params.ts`.
- Only Omega and Cyber may load Meshopt GLBs under cover, never on first load or in the lobby (#1025, #1833; <= 250 KiB gzip, <= 400 KiB raw). Follow the vehicle guide for topology and Studio checks.
- Keep play nonviolent. Never move, reset or respawn a player for where they drove. Preserve saved poses.
- Keep diagnostic switches in production forever. Register each new device gate in `src/core/fieldSwitches.ts` (read once, default no-op, shown in Diagnostics).
- Test player invariants (`docs/TEST-STANDARD.md`); report tuning separately. Typecheck and run affected tests; check UI on phone and desktop. Run the full suite for shared code, physics, bots, worldgen or networking. Drive physics against `main`; boot Workers for two-player net smoke. Fix or delete failures that day; carry no known failures. After two runs of an understood failure, fix product or test. Review diff and result once.
- Report verified results only; distinguish proposed, built, tested, accepted, beta and live. Correct errors immediately.
- Prefix GitHub issues, comments and PRs with `(AI Generated)` plus a blank line (omit on release notes and internal messages). Never use em dashes, en dashes or double hyphens in prose.

## Required reading by task

Follow every matching guide, including reviews and cross-area edits.

- UI, lobby switches: `src/ui/AGENTS.md`
- Vehicles, physics: `src/vehicles/AGENTS.md`
- World, water, terrain, saves: `src/world/AGENTS.md`
- Visuals, captures: `.claude/skills/mira-art-style/SKILL.md`
- Rendering, startup, living docs, budgets: `.claude/skills/mira-performance/SKILL.md`, `docs/PERFORMANCE-STANDARDS.md`
- Issues, pushes, reviews: `.claude/skills/mira-github-story/SKILL.md`, `ops/PROTOCOL.md` (sections 2, 3, 5)
- Releases, weekly updates: `ops/RELEASE.md`, `.claude/skills/mira-release-notes/SKILL.md`
- Video, reels, docs: `.claude/skills/mira-video-production/SKILL.md`

## Distance fog and occlusion

See `src/world/AGENTS.md#distance-fog-and-occlusion`.
