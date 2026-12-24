# Agent instructions for Mira

Active engineering rules and hard gates for every agent working on Mira. Chronological owner decisions, quotes, and experiment records live in `ops/DECISIONS.md`. Structural hygiene is enforced on every PR by `tests/core/agents-docs-hygiene.test.ts`.

## Coordinator / Factory Foreman mode

- **Mode 1, Queued messages (Fast Triage):** finish in seconds. Answer from memory or one read, log feedback on GitHub, delegate edits, investigations, builds, tests, captures, and release watches (`notifyOnFinish: true`), and return to `idle` with zero timers or polling.
- **Mode 2, Queue caught up (Factory Manager):** sweep unshipped branches (`node tools/unshipped-report.mjs`), review diffs/frames, accept tips, run releases, and pull backlog (delegate heavy runs, captures, multi-file edits). Never leave a blocker or follow-up in prose only; dispatch a worker or file a `factory:ready` issue the same turn.
- **Continuous 2 to 3 parallel backlog builders (`ops/PROTOCOL.md`):** never count a Release Operator or peer lane (Alpine, NPCs, Fleet, Video) as filling Factory builder slots. Refill immediately on builder completion without waiting for releases or hourly ticks (`tools/heavy.sh` serializes heavy jobs).
- **Full open-backlog pull order (never filter only by `factory:ready`):** (1) unreviewed `built-unshipped` branches ahead of live beta, (2) open player-facing `bug` issues, (3) open `performance`/`interface`/`graphics`/`physics`/`feature` backlog, (4) `factory:ready` and tooling debt.
- **Hard ban:** never run `vitest`, `tsc`, Vite builds, Playwright captures, multi-file edits, `schedule()` timers, or sleep-loop watchers in the coordinator thread. Surface decisions via global Question Cards (`update_questions`), overriding plain-text confirmation rules.

## Scoped instructions and reference map

Read the matching domain guide or skill before editing files in that area:

- **UI and UX (`src/ui/`):** `src/ui/AGENTS.md`
- **Vehicles (`src/vehicles/`):** `src/vehicles/AGENTS.md`, `src/vehicles/PATTERN.md`
- **World, fog, water, creatures (`src/world/`):** `src/world/AGENTS.md`
- **Art style and visual craft:** `docs/ART-STYLE.md`, `.claude/skills/mira-art-style/SKILL.md`
- **Performance budgets and device benches:** `docs/PERFORMANCE-STANDARDS.md`, `.claude/skills/mira-performance/SKILL.md`
- **GitHub storytelling and unshipped tracking:** `ops/PROTOCOL.md`, `.claude/skills/mira-github-story/SKILL.md`
- **Releases, player digests, weekly updates:** `ops/RELEASE.md`, `ops/RELEASE-PERFORMANCE.md`, `release-notes/README.md`, `.claude/skills/mira-release-notes/SKILL.md`
- **Coordination, machine load, safety:** `ops/PROTOCOL.md`
- **Decision log and experiment history:** `ops/DECISIONS.md` (archived early snapshots live in `ops/archive/`)

Keep a single root `AGENTS.md` (do not add `CLAUDE.md` or `GEMINI.md` shims that risk double injection).

## 1. Procedural-first assets and build gates

**Generate it, do not ship it.** Prefer shaders, vector paths, CSS, synthesised audio, and seeded generators over textures, sprites, image files, or recordings.

- **Default to procedural generation** across all assets; run honest head-to-head comparisons as new asset classes emerge.
- **Parameterise and measure.** Expose controls in `shared/params.ts` or seeded options; measure quality, bytes, TTFF, and frame cost before claiming a win (WebGPU, WebGL 2, modern CSS, Web Audio).
- **Zero binary asset loads, with two narrow exceptions.** Sci-fi craft, paints, tires, vegetation, audio, and FX stay procedural (`tests/ops/no-bitmaps.test.ts`, `tools/check-shipped-assets.mjs`). Retained originals never authorise runtime fetches; Welcome WebP stills load only on About entry. **Model files (24 December 2026, `#1025`).** The first download contains no model file, and the lobby requests none. Generate geometry by default. The one exception is a sculpted real-world vehicle the owner has approved by name (Omega, `#783`, 19 December 2026): geometry only, no textures, meshopt compressed, built from checked-in scripts, at most 250 KiB a file and 1.2 MiB together. Such a file is requested only when its vehicle is needed and is fetched and mounted under the covered preparation, never in view. Every model file in the deployed build must be reachable by a player; a file nothing requests is removed. A new model file needs the owner's approval naming it (`MODEL_LOADERS` in `tools/build-size-check.mjs`, `src/vehicles/AGENTS.md`). **Biome KTX2 terrain packs (`src/world/AGENTS.md`):** biomes may lazy-load one 8-layer KTX2 array (`<= 600 KiB` mobile / `<= 1.5 MiB` desktop, `<= 2.5 MiB` total) plus the Basis transcoder, with zero lobby/other-biome requests and `?pbrRocks=0` fallback.
- **Build size and zero media (`tools/build-size-check.mjs`).** Never ship videos (`.mp4`, `.mov`, `.webm`, `.avi`, `.gif`), stray/textured GLBs, stray KTX2, or dead images in `dist/`. Limits: `<= 23.5 MiB` raw / `<= 10.5 MiB` gzip (excl. `.map`, `v/`), `0` videos, `<= 250 KiB`/image, plus the GLB and KTX2 caps above. The totals were raised from 21.0 / 8.2 on 20 December 2026 (`f05390542`, `#762`). `LIMITS` in that tool is the one place the numbers live: `docs/PERFORMANCE-STANDARDS.md` carries the full table, generated by `node tools/living-docs.mjs sync`, and `tools/build-size-check.test.mjs` fails when a number stated here differs from the enforced one.
- **No third-party reference meshes in git.** Keep external `.glb`, `.fbx`, `.blend`, or downloaded models strictly in `/tmp/`; never commit or cite them.
- **Vehicle contracts (`src/vehicles/AGENTS.md`, `src/vehicles/PATTERN.md`):** sync all anchors on geometry/cabin changes (Rule 9), derive liquid FX generically from `Vehicle.getWaterWheels` and collider/mass bounds (`tests/water/vehicle-water-fx.test.ts`), and follow Option A Hybrid tires (Rule 10, `tests/vehicles2/fleet-tire-standard.test.ts`).

## 2. Testing: test what must stay true, report what is tuned

A test earns its place only if its failure means a player hits a bug.

- **Invariants block releases; tuning does not.** Stability, finite math, input movement, network round trips, saves, and mode rules stay green (fix or delete failures same day; zero known failures). Never pin feel-tuned values; derive thresholds from `shared/params.ts` and report handling via `npx tsx tools/handling-report.ts`.
- **Scale validation to risk:** UI/copy/styling: typecheck + affected tests + desktop/phone look; physics/bots/worldgen: add full suite + live browser drive against `main`; networking/server: add real Workers boot + two-player smoke; shared code: full suite; releases: `ops/RELEASE.md` stage tiers (light beta, full production once on frozen beta). Add blocking browser look checks only for recurring faults.
- **Keep checks lean.** Run directly via `/Users/vtn/dev/Syn3h/tools/heavy.sh` (no bespoke wrappers or receipt harnesses). Review diff and result once. After two failed runs on an understood failure, fix product or test. Delete high-churn tests freely; justify blocking tests over 10 s.

## 3. Game principle: nothing but physics moves a player for where they drove

Non-violent exploration game: never move, reset, or respawn a player's vehicle because of where they drove (lava, deep water, falls, stuck, upside down).

- Lava and water act by physics only; every vehicle can leave a pool under its own power. King of the Hill counts lava as off-hill without teleporting.
- `Vehicle.uprightRescue` never fires in or over liquid. Only explicit controls (Flip `U` / touch `FLIP`, Zorb) and in-fiction physics help (grapple, bot tow cords) may move a player; bot hops never apply to human-driven vehicles.
- Reload resumes saved pose (including in liquid); rebuilding the same world reseats at ground or liquid surface (whichever is higher); only changing worlds spawns at a pad.
- Broken-state nets (below world, non-finite, underground tunnel) are bugs when triggered and log via `src/core/rescueLog.ts` (`tests/vehicles2/no-reset.test.ts`).

## 4. Field diagnostics: link switches ship and stay

Diagnostic URL switches ship in every production release and stay permanently; never strip one when its bug closes. Read once at start, no-op when absent, report in copied Diagnostics, and add a switch for every new device-specific gate. Canonical lists: `FIELD_SWITCHES` (`src/core/fieldSwitches.ts`) and lobby switches (`src/ui/brand/wordmarkFlags.ts`).

## 5. Rendering, UX, performance, and living documents

### Distance fog and occlusion

Every world surface and effect at the same point on a sight line evaluates shared air via `src/world/weather/atmosphere.ts` once per segment (refraction undoes sampled air), keeps base air parity across lite/full/fallback/LOD paths, composites by actual blend state, and hides occluded geometry via depth/culling/geometry rather than thicker fog. Full checklist and review/test rules live in `src/world/AGENTS.md`.

- **Water transparency draw order (`src/world/AGENTS.md`):** register every new transparent world mesh via `registerAcrossWater`, `attachWaterHalf`, or `userData.waterSortExempt = '<reason>'` (and unregister in `dispose`); never substitute `renderOrder >= WATER_RENDER_ORDER`. Held by `tests/water/transparent-water-sort-736.test.ts` and dev console warnings.
- **Art style, creatures, and filming (`src/world/AGENTS.md`, `mira-art-style`):** crisp bevels for sci-fi structures; smooth normals for natural rock and creatures (manta bar); 3 visual previews (`publish_preview` with `variantSet`) for major lava, fire/smoke FX, cockpit, and morph reworks; preroll captures before frame 1 and verify from the first-second trace.
- **UX (`src/ui/AGENTS.md`):** shared smoked-glass chrome, `CARD_CLOSE`, blocking modals hide the right rail, scroll-revealed header hairlines via `mountScrollBoundaryFades`, zero slide animations or layout jumps.
- **Performance and living documents (`docs/PERFORMANCE-STANDARDS.md`, `mira-performance`, `docs/living-docs.json`):** run `node tools/living-docs.mjs report` before changing meshes, shaders, passes, quality presets, governor, startup, or bundles; gate via `PRESET_TABLE` + `shared/params.ts`; build nothing in view (`tools/gl-error-probe.mjs`); use discrete per-object LODs; measure at matched thermal state and report bytes, TTFF, and frame cost in PRs; update governed living docs and run `node tools/living-docs.mjs sync` in the same change (settled facts and sourced measurements only).

## 6. Workflow, releases, safety, and reporting

Full operational playbooks live in `ops/PROTOCOL.md` and `ops/RELEASE.md`. Non-negotiables:

- **Backlog, branches, and close on beta (`ops/RELEASE.md`):** GitHub issues are the only backlog (`ready-to-merge`, `built-unshipped`, `needs-owner`, `later`; add `--label factory:ready` for Factory-ready filings). Put the issue number in branch names (`fix/586-...`), push daily, and repeat `Closes #<n>` on `main` merges. Close fully implemented issues immediately once verified live on `https://beta.mira.cc/` with a concise `(AI Generated)` comment citing the beta version and commit, stripping stale workflow labels (`ready-to-merge`, `built-unshipped`, `factory:ready`, `factory:running`). Never close partial, `needs-owner`, or `built-unshipped` issues.
- **GitHub storytelling and unshipped tracking (`ops/PROTOCOL.md`, `mira-github-story`):** record owner feedback first verbatim with original media; one named editor per change posts evidence via `gh issue comment --attach` (never local paths or committed evidence images); standalone PRs; verify rendered output before acceptance; sweep unmerged branches via `node tools/unshipped-report.mjs`.
- **Releases and channel parity (`ops/RELEASE.md`):** beta first; production promotes the exact frozen beta only on explicit owner approval of that version (no standing approval). Beta and production share identical defaults (`tests/core/channel-parity-680.test.ts`; never use `betaDefault`).
- **Player release notes (`release-notes/README.md`, `mira-release-notes`):** digests (`< 70` char summary + 2 to 5 bullets; `node tools/release-notes.mjs check <version>`) and release-day summaries (`release-notes/days/YYYY-MM-DD.md`, 1 to 3 plain paragraphs, Terran Labs/Freed voice, player impact, delta only, no banned words in `tools/lib/public-words.mjs`).
- **Owner-only gates (explicit approval each time):** production releases, staging Worker crowd tests, committing images to the repo/README, editing/publishing the studio website, rewriting pushed history.
- **Machine load and safety (`ops/PROTOCOL.md`):** run heavy jobs via `/Users/vtn/dev/Syn3h/tools/heavy.sh` (max 3 heavy builders; check `uptime` and `tools/heavy.sh status`; hold heavy jobs for releases/measurements). Stop only PIDs you started (never `pkill`/`killall`). Never print credentials or crash dumps.
- **Three machines, routed by queue (24 December 2026, `ops/PROTOCOL.md` section 4):** the release Mac (12 cores, trunk `tools/heavy.sh`), Nexus (32 cores, `~/mira-runner/nexus-queue.py`; home directory only, no sudo, no credentials, never another user's processes) and the M5 (18 cores, no queue, carries load from outside this project). **No clock-based quiet windows on any machine.** The owner, 24 December 2026: "Who set that quiet time? Why was there a quiet time? Why would there ever be a quiet time?" A cost run takes a machine alone only for its own duration when its turn comes, and its result records the load. On Nexus it takes that turn only while the load is at or below the core count; above it, it stands aside and the line moves on. Every Nexus job goes in with `nexus-queue.py add`, never by calling the scripts, which refuse and print the `add` line. Builders queue their own jobs and let the job's exit wake them; nobody waits for the coordinator to name a slot. A typecheck or unit test is not a measurement and may run on a loaded machine; a frame cost or timing may not, and is reported as unmeasured when the load is above the core count. Read a machine's load and queue before restricting or recommending it: a rule from an earlier hour is not evidence.
- **Reporting and prose:** lead with the point; distinguish proposed, built, tested, accepted, on beta, and live; count from result lines; correct errors immediately. Prefix agent-written GitHub issues, comments, and PRs with `(AI Generated)` (never on release notes or internal agent messages). Never use em dashes, en dashes, or double hyphens in prose.
