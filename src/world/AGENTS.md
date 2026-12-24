# World, rendering, and creature instructions (`src/world/`)

Domain rules for terrain, water, sky, atmosphere, lighting, vegetation, structures, creatures, and shaders. Read `docs/ART-STYLE.md`, `docs/PERFORMANCE-STANDARDS.md`, `.claude/skills/mira-art-style/SKILL.md`, and `.claude/skills/mira-performance/SKILL.md`, and run `node tools/living-docs.mjs report` before editing. Root invariants remain in `AGENTS.md`.

## Distance fog and occlusion

Every world surface and effect at the same point on a sight line takes the same air (`AGENTS.md#distance-fog-and-occlusion`).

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

## Art style, creatures, and performance

- **Biome KTX2 PBR terrain packs (`src/world/terrain/pbrTerrainPacks.ts`):** biomes that adopt KTX2 PBR terrain register a pack in `TERRAIN_PBR_PACKS` (`pbrTerrainPackRegistry.ts`: id, four layers in role order wall rock / loose rock / shore or bed / ground cover, a `world` matcher and a `ground` shading entry as data, never a biome-name branch in a shader), build its two files with `tools/terrain-pack-build.mjs`, and pack four surface sets into strictly **1 sampled `texture_2d_array<f32>` binding** with **8 layers** (layers 0 to 3 sRGB albedo, layers 4 to 7 linear tangent-space normal XY + roughness B) so every ground variant stays inside `#772`'s 16/17-texture budget. Import compiled packs via Vite `?url` from `src/assets/terrain/*.ktx2` (never `public/`) so Vite emits content-hashed `assets/terrain/<name>.<hash>.ktx2` beside the lazy Basis transcoder (`assets/terrain/basis/basis_transcoder.{js,wasm}`). Never fetch a pack or the transcoder in the lobby or on biomes without a pack; select mobile `512` (`<= 600 KiB`) vs desktop `1024` (`<= 1.5 MiB`) by quality profile (per download; the total of all packs is reported by `tools/build-size-check.mjs`, not capped); keep one pack in graphics memory at a time (`setResidentTerrainPbrPack` on world entry releases the previous world's, `pbrPackResidency.ts`); two worlds that want the same four surfaces share one pack id, since a layer cannot be shared between two array files; pass `shadeAt(p)` (`seamShift.ts`, `#784`) for every world-space texture lookup so world-wrap crossings never shift rock or boulder patterns; preserve `?pbrRocks=0` and automatic load-error fallback to the procedural shader; and never cite third-party asset sites, artist names, texture names, or URLs in commits, docs, or code.
- **How a layered pack reads (`pbrLayeredGround.ts`):** a photograph is contrast round its own average, so its grain and stains survive; only the average is matched, `share` of it the layer's `colour` and the rest the generated ground's. Copy `mean` from the pack build (`--means` prints it without encoding), set `tile` from the surface's measured size, and give every source an `even` in its recipe so no blotch repeats up a cliff. A biome that maps its own ground names a `zones` entry (the Mire, `mireZones.ts`). Whatever rebuilds the ground colour after `setLook` must rebuild the pack over it (`tests/world/terrain-pbr-762.test.ts`). A lava world reads the lava field's array as well, so its pack is laid only where the device grants the extra texture (`lavaPackFits`, `src/core/textureBudget.ts`). Judge a pack from `tools/ground-pack-shots.mjs` frames, pack on against off, and prove its downloads with `tools/ground-pack-network.mjs`.
- **Sci-fi vs. organic craft (`docs/ART-STYLE.md`):** sharp bevels belong to sci-fi structures; natural rocks, cobbles, arches, and marine life never use `flat: true` or flat-faceted low-poly geometry. Major lava or fire/smoke FX reworks follow Section 7 cutout bans and ship 3 previews (`publish_preview` with `variantSet`).
- **Creature standard (`docs/ART-STYLE.md` Section 4):** match the manta bar (`AbyssalFauna.ts`): smooth shared-normal or smooth-gradient forms, discrete far LODs, never displace `positionLocal` or double-multiply `instanceColor` on an `InstancedMesh`, one night-gated `bioGlow.ts` colour per kind, deterministic varied non-violent motion (`crabPlan.ts`), ground traces via scorch marks, and day/dusk/night desktop plus phone frames beside a manta.
- **Performance and living docs:** gate features via `PRESET_TABLE` (`src/core/quality.ts`) + `shared/params.ts` (never branch on level number); precompile everything off-screen (`tools/gl-error-probe.mjs`); use discrete per-object LODs (never thin one mesh by level); update governed living docs and run `node tools/living-docs.mjs sync` in the same change.
