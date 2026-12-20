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

- **Sci-fi vs. organic craft (`docs/ART-STYLE.md`):** sharp bevels belong to sci-fi structures; natural rocks, cobbles, arches, and marine life never use `flat: true` or flat-faceted low-poly geometry. Major lava or fire/smoke FX reworks follow Section 7 cutout bans and ship 3 previews (`publish_preview` with `variantSet`).
- **Creature standard (`docs/ART-STYLE.md` Section 4):** match the manta bar (`AbyssalFauna.ts`): smooth shared-normal or smooth-gradient forms, discrete far LODs, never displace `positionLocal` or double-multiply `instanceColor` on an `InstancedMesh`, one night-gated `bioGlow.ts` colour per kind, deterministic varied non-violent motion (`crabPlan.ts`), ground traces via scorch marks, and day/dusk/night desktop plus phone frames beside a manta.
- **Performance and living docs:** gate features via `PRESET_TABLE` (`src/core/quality.ts`) + `shared/params.ts` (never branch on level number); precompile everything off-screen (`tools/gl-error-probe.mjs`); use discrete per-object LODs (never thin one mesh by level); update governed living docs and run `node tools/living-docs.mjs sync` in the same change.
