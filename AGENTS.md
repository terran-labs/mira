# Agent instructions for Mira

Active engineering rules and hard gates for every agent working on Mira. Chronological owner decisions, quotes, and experiment records live in `ops/DECISIONS.md`.

## Reference map

- **Coordination, GitHub storytelling, unshipped branches, machine load, safety, weekly update:** `ops/PROTOCOL.md`
- **Releases, stage checks, paired baselines:** `ops/RELEASE.md`, `ops/RELEASE-PERFORMANCE.md`
- **Art style, creatures, FX, 3-variant previews:** `docs/ART-STYLE.md`, `.claude/skills/mira-art-style/SKILL.md`
- **Performance budgets, device benches, PR reporting:** `docs/PERFORMANCE-STANDARDS.md`, `.claude/skills/mira-performance/SKILL.md`
- **Vehicle roles, cockpits, LODs, anchors, tires:** `src/vehicles/PATTERN.md`
- **Player digests and daily release summaries:** `release-notes/README.md`
- **Decision log and experiment history:** `ops/DECISIONS.md`

## 1. Procedural-first assets and build gates

**Generate it, do not ship it.** Prefer shaders, vector paths, CSS, synthesised audio, and seeded generators over textures, sprites, image files, or recordings.

- **Default to procedural generation for all assets** for the immediate future. Keep running honest head-to-head comparisons whenever new asset classes or superior pre-generated techniques emerge, and revisit this rule as the tech evolves.
- **Parameterise and measure.** Expose controls in `shared/params.ts` or seeded options; measure quality and cost (bytes, TTFF, frame cost) before claiming a win. Use WebGPU, WebGL 2, modern CSS, and Web Audio.
- **Zero binary asset loads in ordinary play.** Game and lab generate vehicle meshes at run time (`tests/ops/no-bitmaps.test.ts`, `tools/check-shipped-assets.mjs`). Retained originals never authorise runtime fetches. Curated Welcome/About WebP stills load strictly after deliberate About entry, with zero requests beforehand (lazy loading alone does not qualify).
- **Build size and zero media (`tools/build-size-check.mjs`).** Never ship video/animation binaries (`.mp4`, `.mov`, `.webm`, `.avi`, `.gif`), GLBs, or dead images in `dist/`. Hard limits: `<= 21.0 MiB` raw / `<= 8.2 MiB` gzip deployed `dist/` (excl. `.map` and frozen `v/`), `0` video binaries or GLBs, `<= 250 KiB` per non-share-card image.
- **No third-party reference meshes in git.** Keep external `.glb`, `.fbx`, `.blend`, or downloaded models strictly in `/tmp/`; never commit or cite them.
- **Vehicle contracts (`src/vehicles/PATTERN.md`):**
  - *Anchor sync (Rule 9):* geometry or cabin changes update cameras, `noseLocal`, `towHitchLocal`, ports, lamps, hubs, and cockpit cutouts in the same change.
  - *Generic liquid FX:* derive splashes, spray, wakes, ripples, wet sheen, and liquid audio from `Vehicle.getWaterWheels`, collider bounds, mass, beam, wet footprint, and `liquidAir`, never vehicle kind or wheel count (`tests/water/vehicle-water-fx.test.ts`).
  - *Option A Hybrid tires (Rule 10):* smooth crown + unified procedural `tyre` TSL shader with zero 3D crown lug stacking; heavy off-road outer-shoulder lugs only; smooth LOD1/LOD2 (`tests/vehicles2/fleet-tire-standard.test.ts`).

## 2. Testing: test what must stay true, report what is tuned

A test earns its place only if its failure means a player hits a bug.

- **Invariants block releases; tuning does not.** Stability, finite math, input movement, network round trips, saves, and mode rules stay green (fix or delete failures same day; zero known failures). Never pin feel-tuned values; derive thresholds from `shared/params.ts` and report handling via `npx tsx tools/handling-report.ts`.
- **Scale validation to risk:** UI/copy/styling gets typecheck + affected tests + desktop/phone look; physics/bots/worldgen adds full suite + one real browser drive against `main`; networking/server adds real Workers boot + two-player smoke; shared code needs full suite; releases use `ops/RELEASE.md` stage tiers (light beta, full production once on exact frozen beta). Add blocking browser look checks only when a named fault recurred.
- **Keep checks lean.** Run directly via `/Users/vtn/dev/Syn3h/tools/heavy.sh` (no bespoke wrappers, hash pins, or receipt harnesses). Review diff and result once. After two failed runs on an understood failure, fix product or test. Delete high-churn tests freely; justify blocking tests over 10 s.

## 3. Game principle: nothing but physics moves a player for where they drove

Non-violent exploration game: never move, reset, or respawn a player's vehicle because of where they drove (lava, deep water, falls, stuck, upside down).

- Lava and water act by physics only; every vehicle can leave a pool under its own power. King of the Hill counts lava as off-hill without teleporting.
- `Vehicle.uprightRescue` never fires in or over liquid. Only explicit player controls (Flip `U` / touch `FLIP` when applicable, Zorb) and in-fiction physics help (grapple, bot tow cords) may move a player; bot hops never apply to human-driven vehicles.
- Reload resumes saved pose (including in liquid); rebuilding the same world reseats at ground or liquid surface (whichever is higher); only entering a different world spawns at a pad.
- Broken-state nets (below world, non-finite, underground tunnel) are bugs when triggered and log via `src/core/rescueLog.ts`. Held by `tests/vehicles2/no-reset.test.ts`.

## 4. Field diagnostics: link switches ship and stay

Diagnostic URL switches ship in every production release and stay permanently; never strip one when its bug closes. Read once at start, no-op when absent, report in copied Diagnostics, and add a switch for every new device-specific gate. Canonical lists: `FIELD_SWITCHES` (`src/core/fieldSwitches.ts`) and lobby switches (`src/ui/brand/wordmarkFlags.ts`).

## 5. Rendering, water, art style, and filming

### Distance fog and occlusion

Every world surface and effect at the same point on a sight line takes the same air.

- Evaluate shared air via `src/world/weather/atmosphere.ts` with terrain's depth, height, and sight-line conventions (haze, aerial scattering, horizon veil, fog banks), once per segment (refraction undoes sampled air).
- Keep base air parity across lite (volumetrics off), full graph, fallbacks, instancing, and LOD transitions.
- Composite by blend state (normal alpha keeps coverage; premultiplied RGB weights scatter by coverage; additive uses transmission only; custom blends attenuate emission and weight scatter by replacement coverage; empty sprites contribute nothing; bypassed fog hooks including emissive fire apply shared air explicitly).
- Occlude behind terrain via depth, culling, and geometry, never thicker fog. Verify with matched lite/full desktop and phone frames (foreground occluder, motion/LOD clip) plus non-tuning regression tests.

### Water transparency and refraction draw order

Water renders at `WATER_RENDER_ORDER` (-2) without writing depth. Register every new transparent world mesh in the same change (and `unregisterAcrossWater` in `dispose`): `'below'`, `'above'`, `'origin'` or `'auto'` (`src/world/water/acrossSurface.ts`); `attachWaterHalf` (`src/world/water/sideOfSurface.ts`) for batches spanning both sides; vehicle parts auto-sorted by `WaterEffects`; or `mesh.userData.waterSortExempt = '<reason>'` for overlays/sky. Never substitute `renderOrder >= WATER_RENDER_ORDER`. Held by `waterSortOf`, `tests/water/transparent-water-sort-736.test.ts`, `tests/water/underwater-fx-refraction.test.ts`, and dev console warnings (fix every warning before handoff).

### Art style, creatures, and filming

- **Art style (`docs/ART-STYLE.md`, `mira-art-style`):** crisp bevels for sci-fi structures; never flat-faceted low-poly natural rock or marine life. Major lava, fire/smoke FX, cockpit, and morph reworks obey Section 7 cutout bans and ship 3 previews (`publish_preview` with `variantSet`) for owner sign-off.
- **Creatures (`docs/ART-STYLE.md` Section 4):** match the manta bar (smooth form, discrete far LOD, never displace `positionLocal` or double-multiply `instanceColor` on `InstancedMesh`, one night-gated `bioGlow.ts` colour per kind, deterministic non-violent motion, scorch-mark traces, day/dusk/night desktop + phone frames beside a manta).
- **Filming and captures:** preroll before frame 1 so vehicles live organically in the scene (parked settled >= 1 s; moving at steady speed with FX established). Verify from the first-second trace before review; disclose rigidly locked cameras.

## 6. UX principles (`src/ui/`)

- Use shared smoked-glass chrome (`card-chrome.css`, `theme-halo.css`, `glass.css`), generous padding, `button.card-close` + `CARD_CLOSE` (`src/ui/cardClose.ts`), and existing domain controls/SVG icons.
- Blocking modals hide the right inspector, tooltip, and FPS meter (opacity 0, 24 px right shift, pointer-events off; respect reduced motion). Review desktop and phone frames before acceptance.
- **Scroll-revealed header rules:** never draw a fixed `--rule` border between a fixed header and vertical scroller. Use an `::after` hairline (`opacity: var(--scroll-rule-opacity, 0)`) hidden at `scrollTop <= 0.5 px` and fading over `16 px` in `120 ms ease-out` (instant under reduced motion) via `data-scroll-header-rule`, `data-scroll-header-body` (if non-adjacent), and `mountScrollBoundaryFades` (`src/ui/scrollBoundaryFade.ts`). Keep static dividers unchanged.
- **Motion and controls:** no slide animations; nothing already on screen jumps when another element appears. Put adjustable knobs on `shared/params.ts`.

## 7. Performance standards and living documents

- **Performance (`docs/PERFORMANCE-STANDARDS.md`, `mira-performance`):** read the standard and run `node tools/living-docs.mjs report` before changing meshes, shaders, passes, quality levels, governor, startup, or bundles. Gate features via `PRESET_TABLE` (`src/core/quality.ts`) + `shared/params.ts` (never branch on level number). Build nothing in view (`tools/gl-error-probe.mjs`). Use discrete per-object LODs (never thin one mesh by level). Measure at matched thermal state on the target device class and report bytes, TTFF, and frame cost in PRs (`ops/RELEASE-PERFORMANCE.md`).
- **Living documents (`docs/living-docs.json`):** update governed docs in the same change and run `node tools/living-docs.mjs sync` for code-derived tables (never hand-edit generated blocks; checked by `tools/living-docs.test.mjs` and `tools/release.sh`). State only settled facts and sourced measurements (device, date, source), never proposals or open questions.

## 8. Workflow, releases, safety, and reporting

Full operational playbooks live in `ops/PROTOCOL.md` and `ops/RELEASE.md`. Non-negotiables:

- **Backlog and branches:** GitHub issues are the only backlog (`ops/BACKLOG.md` and `ops/LANES.md` are history). State labels: `ready-to-merge`, `built-unshipped`, `needs-owner`, `later`; add `--label factory:ready` at creation for Factory-ready issues. Include the issue number in every branch name (`fix/586-...`), push daily, and repeat `Closes #<n>` per issue on PRs/merges to `main`.
- **GitHub storytelling (`ops/PROTOCOL.md` Section 2):** record owner feedback first in exact words with original media. One named editor per change posts meaningful discoveries, design shifts, and matched evidence via `gh issue comment --attach` (never local paths or committed evidence images). Standalone PRs; read rendered output before acceptance.
- **Zero lost work (`ops/PROTOCOL.md` Section 3):** every unmerged branch sits in one of 5 explicit states and is swept via `node tools/unshipped-report.mjs` at session start, handoff, and pre-beta. Acceptance requires verifying remote tip, diff, and frames.
- **Releases and channel parity (`ops/RELEASE.md`):** beta first; production promotes the exact frozen beta only on explicit owner approval of that version (no standing approval). Beta and production share identical feature defaults (`tests/core/channel-parity-680.test.ts`; never use `betaDefault`).
- **Player release notes (`release-notes/README.md`):** digests (`release-notes/player/v*.md`) open with `< 70` char summary + 2 to 5 bullets (`node tools/release-notes.mjs check <version>`). Release days carry `release-notes/days/YYYY-MM-DD.md` (1 to 3 plain paragraphs, player impact, Terran Labs/Freed voice, no jargon, no banned words in `tools/lib/public-words.mjs`, no em/en dashes or double hyphens). List delta since prior release/beta only.
- **Owner-only gates (explicit approval each time):** production releases, staging Worker crowd tests, committing images to the repo/README, editing/publishing the studio website, rewriting pushed history.
- **Machine, foreman triage, and safety (`ops/PROTOCOL.md` Sections 1, 4, 6):** run heavy jobs via `/Users/vtn/dev/Syn3h/tools/heavy.sh` (max 3 heavy builders; check `uptime` and `tools/heavy.sh status`; hold heavy jobs for releases/measurements). Stop only PIDs you started (never `pkill`/`killall`). Never print credentials or crash dumps. Keep the coordinator unblocked with zero `schedule()` waits and use global Question Cards (`update_questions`) for owner decisions.
- **Reporting and prose:** lead with the point; distinguish proposed, built, tested, accepted, on beta, and live; count from result lines; correct errors immediately. Prefix agent-written GitHub issues, comments, and PRs with `(AI Generated)` (never on release notes or internal agent messages). Never use em dashes, en dashes, or double hyphens in prose.
