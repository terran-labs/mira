# Mira

## Coordinator / Factory Foreman mode

Coordinator, Triage, Integrator and Release Operator first read `.claude/skills/mira-pico-factory/SKILL.md` at target revision (reload after handoff/restart; stop if missing).
Roll `mira-live` fast on verified work or beta cut (no full-suite wait): gate on `typecheck`, `check:rules`, affected tests and visual/handling review (no uninspected WIP); carry `.runtime/mira-live-manifest.json` and pass `tools/preview-nonregression.mjs` (no silent drops, 48h local audit, tree checks; `ops/PROTOCOL.md` section 6).
On every `mira-live` or WIP preview update (even same URL), refresh `publish_artifact` and open a fresh owner Question Card (`update_questions`) same turn with verified link, 4-section summary and feedback/approval options.
Sync the Vorteo checklist live at every transition (zero drift): track active issues/workers 1:1 `in_progress` same turn, mark `completed` + reorder once live in `mira-live` (issues stay `built-unshipped` until beta), mark waits `blocked` with reason/unblock, and reconcile on resume (`ops/PROTOCOL.md` section 1).

## Shared rules

- Judge every planet's terrain first for playful [driving](src/world/AGENTS.md#driving) (buggy launches/catches over noise or dead ends; `src/world/AGENTS.md#playful-terrain-drivability-north-star`).
- Use an isolated worktree; track work only in GitHub issues. Name branches by issue, label on push, target `origin/beta` with thin PRs (incl. peer tips) and mark stacks `Depends-On: #<pr>` (`ops/PROTOCOL.md` section 3). Log owner feedback first; use Global Question Cards (`update_questions`, `audience: "owner"`) for owner choices; get approval before changing standing rules; coordinate shared edits.
- Require explicit owner approval each time for production, staging crowd tests, repo images, studio site edits and history rewrites. Promote exact approved betas; keep channel defaults identical.
- Use only the managed preview. Queue suites, builds and captures on Nexus (`ops/PROTOCOL.md` sections 4, 6). Never print secrets or crash dumps; stop only your recorded PIDs.
- Generate assets unless the owner approves a named type. Keep reference meshes in `/tmp/` (never commit or cite). Tune via `shared/params.ts`.
- Only Omega and Cyber may load Meshopt GLBs under cover, never on first load or in lobby (#1025, #1833; <= 250 KiB gzip, <= 400 KiB raw). Follow the vehicle guide for topology and Studio checks.
- Keep play nonviolent: never move, reset or respawn a player for where they drove; preserve saved poses.
- Keep diagnostic switches in production forever; register each new device gate in `src/core/fieldSwitches.ts` (read once, default no-op, shown in Diagnostics).
- Test player invariants (`docs/TEST-STANDARD.md`); report tuning separately. Typecheck, run affected tests, check phone/desktop UI; full suite for shared core, physics, bots, worldgen or net. Drive physics vs `main`; boot Workers for 2-player smoke. Fix/delete failures same day; after two runs of an understood failure, fix product or test. Review diff/result once.
- Report verified results only (proposed, built, tested, accepted, beta, live); correct errors at once.
- Prefix GitHub issues/comments/PRs with `(AI Generated)` + blank line (omit in release notes/internal msgs). No em dashes, en dashes or double hyphens in prose.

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
