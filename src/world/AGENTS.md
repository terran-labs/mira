# World, rendering, and creature instructions (`src/world/`)

Domain rules for terrain, water, sky, atmosphere, lighting, vegetation, structures, creatures, and shaders. Read `docs/ART-STYLE.md`, `docs/PERFORMANCE-STANDARDS.md`, `.claude/skills/mira-art-style/SKILL.md`, and `.claude/skills/mira-performance/SKILL.md`, and run `node tools/living-docs.mjs report` before editing. Root invariants remain in `AGENTS.md`.

## Distance fog and occlusion

Every world surface and effect at the same point on a sight line takes the same air.

- Evaluate shared air via `src/world/weather/atmosphere.ts` using terrain's depth, height, and sight-line conventions (haze, aerial scattering, horizon veil, fog banks), once per segment (when refraction samples scene colour, undo the sampled draw's air).
- Preserve base air parity across the lite graph (volumetrics off), full graph, fallbacks, instancing, and LOD transitions.
- Composite by actual blend state: normal alpha keeps coverage; premultiplied RGB weights scatter by coverage; additive uses transmission only; custom blends attenuate emission and weight scatter by replacement coverage; empty sprites contribute nothing; bypassed fog hooks (including emissive fire) apply shared air explicitly.
- Hide objects behind solid terrain using depth, culling, and geometry, never thicker fog.
- Review matched lite/full desktop and phone before/after frames (with foreground occluder and motion/LOD clip) and add or extend non-tuning regression tests.

## Water transparency and refraction draw order

Water renders at `WATER_RENDER_ORDER` (-2) without writing depth. Register every new transparent world mesh in the same change and pair every register with `unregisterAcrossWater` in `dispose`:

- Always below water: `registerAcrossWater(mesh, 'below')` (`src/world/water/acrossSurface.ts`).
- Always above water: `registerAcrossWater(mesh, 'above')`.
- Crosses surface as one object: `registerAcrossWater(mesh, 'origin')` or `'auto'`.
- Batch spanning both sides: `attachWaterHalf(parent, beyondClone, baseOrder)` (`src/world/water/sideOfSurface.ts`).
- Overlays, sky, or high cloud that can never sit below water: `mesh.userData.waterSortExempt = '<reason>'`.

Never substitute `renderOrder >= WATER_RENDER_ORDER`. Enforced by `waterSortOf`, `tests/water/transparent-water-sort-736.test.ts`, `tests/water/underwater-fx-refraction.test.ts`, and dev console warnings (fix every warning before handoff).

## Terrain and saved poses

Apply better terrain to saves and old links too. Never add a setting or a link row for old ground. Restore the saved pose even in liquid. A same-world rebuild keeps the pose and lifts only a buried vehicle. Only a new world uses a spawn pad.

## Vehicles resting on drifting ice slabs

Ice slabs (#1019, `src/world/terrain/floes/`) drift on by the room's clock while a player's game stands still. A vehicle resting on one therefore comes back to the same spot on the same slab, with the same heading and speed over the ice: after a pause or hidden tab, on first joining a room's clock, and from the pose saved for a reload.

- One step, once, never a rescue. Move nothing in the water, on the shore or in the air. If the slab is gone, the vehicle stays put and physics takes over. A reload whose slab is gone resumes on top of ground that has risen over the spot, else in the pose as saved. Held by `tests/vehicles2/no-reset.test.ts`.
- The Factory coordinator accepted this as within the rule that only physics moves a player; the owner may overrule it.

## Art style, creatures, and performance

- **Samplers run out before textures do (#1262):** a fragment shader may bind 16 samplers on any device, and three.js gives every filtered texture its own. Above 16 the ground is not drawn at all. A new ground texture that repeats and filters like the hill shade reads through its sampler: `sampleThrough` in `src/core/sharedSampler.ts`. Held by `tests/core/texture-budget-772.test.ts`, which counts both textures and samplers across `f32` and `f16`.
- **Biome KTX2 PBR terrain packs (`src/world/terrain/pbrTerrainPacks.ts`):** a biome that wears photographed ground registers a pack in `TERRAIN_PBR_PACKS` (`pbrTerrainPackRegistry.ts`: four layers in role order, a `world` matcher and a `ground` entry, all data, never a biome-name branch in a shader) and builds its two files with `tools/terrain-pack-build.mjs`: strictly **1 sampled `texture_2d_array<f32>` binding** with **8 layers** (layers 0 to 3 sRGB albedo, layers 4 to 7 linear tangent-space normal XY + roughness B), inside `#772`'s 16/17-texture budget. Import packs via Vite `?url` from `src/assets/terrain/*.ktx2` (never `public/`), so their addresses carry a content hash. Select mobile `512` (`<= 600 KiB`) vs desktop `1024` (`<= 1.5 MiB`) by quality profile; the total is reported, not capped. Never fetch a pack or the transcoder in the lobby or on biomes without a pack: `Terrain.beginEntry` fetches the chosen world's from the tap on, a page that goes straight in starts sooner (`beginWorldAtStart`), and the cover waits for it last, at most `ENTRY_WAIT_MS` (`Terrain.entryGround`). One that comes later is left out of that visit, because in play it would change the ground in view. One pack is in graphics memory at a time (`pbrPackResidency.ts`). Pass `shadeAt(p)` (`seamShift.ts`, `#784`) for every world-space texture lookup so world-wrap crossings never shift rock or boulder patterns; preserve `?pbrRocks=0` and automatic load-error fallback to the procedural shader; and never cite third-party asset sites, artist names, texture names, or URLs in commits, docs, or code.
- **How a layered pack reads (`pbrLayeredGround.ts`, #926):** the generated ground's own forms (cliff beds, ripples, paving) win at every distance; the photograph is contrast round its own average between them. The wall counts its beds as the cliff that draws them does, broken ones (#898) included. Whatever rebuilds the ground colour after `setLook` rebuilds the pack over it. A lava world wears its pack only where the device grants the extra texture (`lavaPackFits`): **on a phone Fire's ground fills all 16.** Judge a pack from `tools/ground-pack-shots.mjs` frames, its downloads with `tools/ground-pack-network.mjs`.
- **Sci-fi vs. organic craft (`docs/ART-STYLE.md`):** sharp bevels belong to sci-fi structures; natural rocks, cobbles, arches, and marine life never use `flat: true` or flat-faceted low-poly geometry. Major lava or fire/smoke FX reworks follow Section 7 cutout bans and ship 3 previews (`publish_preview` with `variantSet`).
- **Creature standard (`docs/ART-STYLE.md` Section 4):** match the manta bar (`AbyssalFauna.ts`): smooth shared-normal or smooth-gradient forms, discrete far LODs, never displace `positionLocal` or double-multiply `instanceColor` on an `InstancedMesh`, one night-gated `bioGlow.ts` colour per kind, deterministic varied non-violent motion (`crabPlan.ts`), ground traces via scorch marks, and day/dusk/night desktop plus phone frames beside a manta.
- **A stroke is added up, never multiplied out (`#1148`):** never multiply the room clock by something that changes, such as a pace or a mood; add up the phase, or keep the rate fixed. The clock is near two thousand million, so the smallest change of pace puts a flipper at another angle in every picture (`tests/world/creatures-no-snap-1148.test.ts`).
- **Caves and the ground guard (`#1364`):** the guard asks a cave's shape, the car drives on the mesh made from it. Where the two disagree, a car in open air is put up on the hill's roof. After any change to a cave's rock, mesh or skylights, or to the guard, run `npx tsx tools/cave-guard-report.ts --against <live commit>` on Nexus. Never move collision triangles after meshing unless the support queries learn of it.
- **Performance and living docs:** gate features via `PRESET_TABLE` (`src/core/quality.ts`) + `shared/params.ts` (never branch on level number); precompile everything off-screen (`tools/gl-error-probe.mjs`); use discrete per-object LODs (never thin one mesh by level), registered with `registerLodKind` (`src/world/lod/lodTransitions.ts`), which picks each object's level by its own size on screen and hands it over to the next (#1015); update governed living docs and run `node tools/living-docs.mjs sync` in the same change.
