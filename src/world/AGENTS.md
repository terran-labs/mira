# World, rendering, and creature instructions (`src/world/`)

Domain rules for terrain, water, sky, atmosphere, flora, structures, creatures, and shaders. Read `docs/ART-STYLE.md`, `docs/PERFORMANCE-STANDARDS.md`, `.claude/skills/mira-art-style/SKILL.md`, and `.claude/skills/mira-performance/SKILL.md`, and run `node tools/living-docs.mjs report` before editing. Root invariants remain in `AGENTS.md`.

## Driving

Leave a way out after a missed jump.

## Distance fog and occlusion

Every world surface and effect at the same point on a sight line takes the same air.

- Evaluate shared air via `src/world/weather/atmosphere.ts` using terrain depth, height, and sight-line conventions (haze, aerial scattering, horizon veil, fog banks), once per segment (refraction undoes sampled air).
- Keep base air parity across lite (volumetrics off), full, fallback, instanced, and LOD paths.
- Composite by blend state: normal alpha keeps coverage; premultiplied RGB weights scatter by coverage; additive uses transmission only; custom blends attenuate emission and weight scatter by replacement coverage; empty sprites add nothing; bypassed fog hooks (including emissive fire) apply shared air explicitly.
- Hide objects behind solid terrain with depth, culling, and geometry, never thicker fog.
- Review matched lite/full desktop and phone before/after frames (with foreground occluder and motion/LOD clip) and add non-tuning regression tests.

## Water transparency and refraction draw order

Water renders at `WATER_RENDER_ORDER` (-2) without depth write. Register every new transparent world mesh in the same change and `unregisterAcrossWater` in `dispose`:

- Always below/above water: `registerAcrossWater(mesh, 'below' | 'above')` (`src/world/water/acrossSurface.ts`).
- Crosses surface as one object: `registerAcrossWater(mesh, 'origin' | 'auto')`.
- Batch spanning both sides: `attachWaterHalf(parent, beyondClone, baseOrder)` (`src/world/water/sideOfSurface.ts`).
- Overlays, sky, or high cloud always above water: `mesh.userData.waterSortExempt = '<reason>'`.

Never substitute `renderOrder >= WATER_RENDER_ORDER`. Held by `waterSortOf`, `tests/water/transparent-water-sort-736.test.ts`, `tests/water/underwater-fx-refraction.test.ts`, and dev console warnings (fix every warning).

## Playful terrain drivability North Star

Sculpt every planetary terrain first for joyful, playful driving, especially in the buggy. Favor flowing, readable launch-and-catch landforms over punishing noise or dead-end walls: Desert sets the benchmark with low, approachable hills whose profiles steepen smoothly toward the crest so drivers naturally kick off the lip, pull flips in midair, and stick landings onto neighboring downslopes. Each biome expresses that rhythm in its own geology: for Fire, striated obsidian slabs protruding at right angles (faces broken off square to the slab's top) act as natural launch shelves and landing ramps rather than jagged impassable clutter.

- **Sourced Desert benchmark (measurements, not limits):** Desert dune rhythm (7 seeds, 14,645 approaches, medians): crests `48 m` apart, climb `6.94 m`, slope `7`, `22`, and `26` degrees at `20`, `10`, and `5 m` before the lip. Simulated buggy flight from one such lip with flat runout (Fire gravity): `27 m` at `15 m/s`, `63 m` at `25 m/s`, `123 m` at `35 m/s`. Reachable launches with a downhill landing: Desert `96` per dry square kilometre (6 seeds).

## Terrain and saved poses

Apply better terrain to saves and old links; never add a setting or link row for old ground. Restore saved poses even in liquid. Same-world rebuilds keep the pose and lift only buried vehicles; only new worlds use a spawn pad.

## Vehicles resting on drifting ice slabs

Ice slabs (#1019, `src/world/terrain/floes/`) drift by room clock while paused. Vehicles resting on one resume at the same slab-local spot, heading, and speed after pause, hidden tab, room join, or reload. One step, once, never a rescue; move nothing in water, on shore, or in air. If the slab is gone, stay put (or lift above newly risen ground on reload). Held by `tests/vehicles2/no-reset.test.ts`.

One moored slab per basin (`sea.floes.moored`, `moorSteps`) neither drifts nor turns. A tongue of shelf ice lets every vehicle drive on.

- `tongueRide` joins firm ice to the slab rim. `passToSlab` transfers its load. Read `leadOf` before `state`. Only the slab sends its six numbers.
- Face the nearest rim squarely. Lean only along the tongue (`wayX` in `tilt.ts`). Sideways lean makes a step. Keep the drawn mouth, bent collision face and shared outline together (`MOUTH`).
- In play, `mount.ts` replans across frames. Keep old slabs until ready. Dependent plans wait for `floesUnderWay` to clear.
- Keep open water animals clear of held ice (`FloePlan.held`, `smallLife/nursery.ts`). Preserve the last beluga home (`sharedFloesSteps`).
- Plan ice animals after slabs. Check `onTongueWay` for seal rests, penguin routes, walrus banks and any new resting animal.

## Art style, creatures, and performance

- **Samplers run out before textures do (#1262):** fragment shaders cap at 16 samplers on any device, and three.js gives each filtered texture its own (above 16, ground stops drawing). Repeating filtered ground textures share the hill-shade sampler via `sampleThrough` (`src/core/sharedSampler.ts`); held by `tests/core/texture-budget-772.test.ts` across `f32`/`f16`.
- **Biome KTX2 PBR terrain packs (`src/world/terrain/pbrTerrainPacks.ts`):** register photographed ground in `TERRAIN_PBR_PACKS` (`pbrTerrainPackRegistry.ts`: 4 layers in role order, data-only, zero biome-name shader branches), built via `tools/terrain-pack-build.mjs` as **1 sampled `texture_2d_array<f32>`** with **8 layers** (0 to 3 sRGB albedo, 4 to 7 linear tangent normal XY + roughness B) within `#772`'s 16/17-texture budget. Import via Vite `?url` from `src/assets/terrain/*.ktx2` (never `public/`). Use mobile `512` (`<= 600 KiB`) vs desktop `1024` (`<= 1.5 MiB`); never fetch in lobby or packless biomes (`Terrain.beginEntry`/`beginWorldAtStart`/`ENTRY_WAIT_MS`, one resident pack via `pbrPackResidency.ts`). Use `shadeAt(p)` (`seamShift.ts`, `#784`) for wrap stability, keep `?pbrRocks=0` and load-error fallback, and never cite third-party sites, artists, texture names, or URLs.
- **Layered packs (`pbrLayeredGround.ts`, #926):** preserve generated beds, ripples, and paving at all distances; add photo contrast around mean; match broken cliff beds (#898); reapply after `setLook` colour rebuilds. Lava needs a spare texture (`lavaPackFits`); Fire uses all 16 on phones. Check `tools/ground-pack-shots.mjs` and `tools/ground-pack-network.mjs`.
- **Sci-fi vs. organic craft (`docs/ART-STYLE.md`):** sharp bevels belong to sci-fi structures; natural rocks, cobbles, arches, and marine life never use `flat: true` or flat-faceted low-poly geometry. Major lava/fire/smoke FX reworks follow Section 7 cutout bans and ship 3 previews (`publish_preview` with `variantSet`).
- **Creature standard (`docs/ART-STYLE.md` Section 4):** match the manta bar (`AbyssalFauna.ts`): smooth shared-normal/gradient forms, discrete far LODs, never displace `positionLocal` or double-multiply `instanceColor` on `InstancedMesh`, one night-gated `bioGlow.ts` colour per kind, deterministic non-violent motion (`crabPlan.ts`), scorch-mark ground traces, and day/dusk/night desktop + phone frames beside a manta.
- **Creature Ship Gate (`docs/ART-STYLE.md` Section 4, rule 10, `#1731`, `#1757`):** new/overhauled hero creatures need a standalone PR (never merged straight into a beta train) passing: (1) matched **4-angle turnaround** + **tight `~1.5 m` skin close-up** on Desktop Cinematic and Phone Medium; (2) organic geometry/shader audit with zero coarse LOD drops under `25 m`, zero shiny vertex-color-only finishes, zero `flat: true`, zero Cartesian `sin*cos` bump grids, `dFdx`/`dFdy` bump hacks, or vertex-Nyquist color noise (use analytical 3D fragment detail, `src/world/creatures/dermalDetail.ts`); (3) automated terrain/wall/obstacle clearance proving zero solid penetration; and (4) owner visual approval on an Open Question Card before beta.
- **A stroke is added up, never multiplied out (`#1148`):** never multiply the room clock (near two thousand million) by a changing pace or mood; accumulate phase or keep rate fixed so flippers never snap (`tests/world/creatures-no-snap-1148.test.ts`).
- **Caves and ground guard (#1364):** keep support queries aligned with collision triangles so cars never jump to the roof; after rock, mesh, skylight, or guard edits, run `npx tsx tools/cave-guard-report.ts --against <live commit>` on Nexus.
- **Performance and living docs:** gate via `PRESET_TABLE` (`src/core/quality.ts`) + `shared/params.ts` (never branch on level number); precompile off-screen (`tools/gl-error-probe.mjs`); use discrete per-object LODs via `registerLodKind` (`src/world/lod/lodTransitions.ts`, `#1015`, never thin one mesh by level); update governed living docs and run `node tools/living-docs.mjs sync` in the same change.
