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

One large slab in each basin is moored (`sea.floes.moored`, `plan.ts` `moor`): it neither drifts nor turns, and a tongue of shelf ice reaches it from the firm ice, so a vehicle that cannot swim drives on.

- A tongue has no lean of its own. `tongueRide` lays it between the firm ice and its slab's rim, and `passToSlab` hands on what stands on it. Nothing about it is sent: whoever has the slab has the tongue. Its plates, cracks and rubble are for the eye (`tongue.ts`): what carries a tyre is one whole face. Ask `leadOf` whose six numbers count before reading `state` for a floe.
- It is held on its shore side: it leans along the way out and not across it (`wayX` in `tilt.ts`), because its tongue lies level from side to side and any lean across is a step where the two join. Its nearest side lies square to the tongue (`moorSteps`).
- With the world in view a changed sea or setting plans the slabs a few milliseconds a frame (`mount.ts`). The old ones stand till then, and whoever plans by the slabs waits for them (`floesUnderWay`).
- It stays where it is, so nothing may live under it. The slabs give way where they would take the belugas' last home (`sharedFloesSteps`), and the sea angels and cod plan round it (`smallLife/nursery.ts`). A new animal of the open water asks `FloePlan.held` too.
- Nobody rests in the way up to it: the seals ask `onTongueWay`, so the animals on the ice are planned after the slabs (`creatures/iceFauna/index.ts`). A new animal that lies still on the ice asks it too.

## Art style, creatures, and performance

- **Samplers run out before textures do (#1262):** a fragment shader may bind 16 samplers on any device, and three.js gives every filtered texture its own. Above 16 the ground is not drawn at all. A new ground texture that repeats and filters like the hill shade reads through its sampler: `sampleThrough` in `src/core/sharedSampler.ts`. Held by `tests/core/texture-budget-772.test.ts`, which counts both textures and samplers across `f32` and `f16`.
- **Biome KTX2 PBR terrain packs (`src/world/terrain/pbrTerrainPacks.ts`):** biomes that adopt KTX2 PBR terrain register a pack ID in `TERRAIN_PBR_PACKS` and pack four surface sets into strictly **1 sampled `texture_2d_array<f32>` binding** with **8 layers** (layers 0 to 3 sRGB albedo, layers 4 to 7 linear tangent-space normal XY + roughness B) so every ground variant stays inside `#772`'s 16/17-texture budget. Import compiled packs via Vite `?url` from `src/assets/terrain/*.ktx2` (never `public/`) so Vite emits content-hashed `assets/terrain/<name>.<hash>.ktx2` beside the lazy Basis transcoder (`assets/terrain/basis/basis_transcoder.{js,wasm}`). Never fetch a pack or the transcoder in the lobby or on biomes without a pack; select mobile `512` (`<= 600 KiB`) vs desktop `1024` (`<= 1.5 MiB`) by quality profile; pass `shadeAt(p)` (`seamShift.ts`, `#784`) for every world-space texture lookup so world-wrap crossings never shift rock or boulder patterns; preserve `?pbrRocks=0` and automatic load-error fallback to the procedural shader; and never cite third-party asset sites, artist names, texture names, or URLs in commits, docs, or code.
- **Sci-fi vs. organic craft (`docs/ART-STYLE.md`):** sharp bevels belong to sci-fi structures; natural rocks, cobbles, arches, and marine life never use `flat: true` or flat-faceted low-poly geometry. Major lava or fire/smoke FX reworks follow Section 7 cutout bans and ship 3 previews (`publish_preview` with `variantSet`).
- **Creature standard (`docs/ART-STYLE.md` Section 4):** match the manta bar (`AbyssalFauna.ts`): smooth shared-normal or smooth-gradient forms, discrete far LODs, never displace `positionLocal` or double-multiply `instanceColor` on an `InstancedMesh`, one night-gated `bioGlow.ts` colour per kind, deterministic varied non-violent motion (`crabPlan.ts`), ground traces via scorch marks, and day/dusk/night desktop plus phone frames beside a manta.
- **A stroke is added up, never multiplied out (`#1148`):** never multiply the room clock by something that changes, such as a pace or a mood; add up the phase, or keep the rate fixed. The clock is near two thousand million, so the smallest change of pace puts a flipper at another angle in every picture (`tests/world/creatures-no-snap-1148.test.ts`).
- **Performance and living docs:** gate features via `PRESET_TABLE` (`src/core/quality.ts`) + `shared/params.ts` (never branch on level number); precompile everything off-screen (`tools/gl-error-probe.mjs`); use discrete per-object LODs (never thin one mesh by level), registered with `registerLodKind` (`src/world/lod/lodTransitions.ts`), which picks each object's level by its own size on screen and hands it over to the next (#1015); update governed living docs and run `node tools/living-docs.mjs sync` in the same change.
