---
name: mira-art-style
description: Enforce Mira's visual craft, creature standards, photorealistic FX rules, smooth geometry, bioluminescence, and water transparency sorting across builders and reviewers.
---

# Mira Art Style & Visual Craft

Read [docs/ART-STYLE.md](../../../docs/ART-STYLE.md) in full before creating or modifying meshes, particles, TSL shaders, terrain silhouettes, structures, creatures, lighting, or previews. Pair it with `mira-performance` and [docs/PERFORMANCE-STANDARDS.md](../../../docs/PERFORMANCE-STANDARDS.md): a look that cannot pay for itself at its shipping graphics level is not finished.

## Gold-Standard Benchmark
- **Glowing manta rays** (`src/world/water/AbyssalFauna.ts`) set the visual bar: whimsical, photorealistic, performant on low-end hardware, fluid continuous anatomy, calm ambient presence with asynchronous low-frequency bioluminescent cascades, and seamless water absorption/refraction.

## Creatures and Characters (`docs/ART-STYLE.md` Section 4)
Every creature or character meets the manta bar before acceptance:
- **Smooth form:** shared vertices with surface normals or unlit smooth gradients (no flat facets). Report before/after vertex and triangle counts without substantial increases. Provide a discrete far LOD when seen in numbers.
- **Place and colour explicitly:** never displace from `positionLocal` on an `InstancedMesh` (Three.js applies the instance matrix first, acting in world space) and never read `instanceColor` in a colour node on an instanced-colour mesh (Three.js multiplies by it again).
- **Bioluminescence:** one light colour per organism kind, night-gated through `bioGlow.ts`, individual tempo, reactive to behaviour and players, intensity capped.
- **Motion and ground traces:** varied, intentional, deterministic from world seed and room clock (`crabPlan.ts`), strictly non-violent. Draw burrows/marks on the ground via scorch marks, never inside creature geometry.
- **Acceptance evidence:** eye-level day, dusk, and night frames at desktop and phone sizes; a clip of each behaviour (already in motion on frame 1); one frame beside a manta under identical light; counts and frame cost (measured or stated unmeasured).

## Non-Negotiable Visual Rules

1. **Sci-fi precision vs. organic nature:**
   - Monoliths, ramps, bridges, pads, and ruins use crisp bevelled basalt/obsidian geometry grounded cleanly into terrain (site aprons, bevelled wedge colliders, ground-creep moss/silt blending, grass exclusion).
   - Natural boulders, reef mounds, cobbles, arches, and central mountains never use `flat: true`, flat per-face normals, or blocky low-poly facets. Weld smooth vertex normals and shade with world-space strata, grain, bump, crevice AO, and sediment.

2. **Photorealistic FX and cutout ban (`docs/ART-STYLE.md` Section 7):**
   - Build fire, heat, thermal updrafts, smoke, silt, and weapon/charge FX from soft volumetric noise wisps, delicate heat shimmer, and fine pinpoint embers or particles.
   - Strictly banned: opaque cartoon teardrop sprites, hard-edged cutout shapes, cover-blended billboard silhouettes, flat solid cones or discs, and blinding full-viewport muzzle flashes.

3. **Geometry-matched structure glows:**
   - Every structure aura or particle field fits its host shape (for example, gentle dancing interior glow inside underwater rings, never a vertical light bar slicing through them; reserve vertical columns for vertical obelisks and spires).

4. **Water transparency and refraction draw order (`AGENTS.md` Section 5):**
   - Every new transparent world mesh declares its water relation in the same change and pairs registration with `unregisterAcrossWater` in `dispose`: `'below'`, `'above'`, `'origin'`/`'auto'` (`src/world/water/acrossSurface.ts`), `attachWaterHalf` (`src/world/water/sideOfSurface.ts`) for batches spanning the waterline, or `mesh.userData.waterSortExempt = '<reason>'`. Vehicle parts are auto-sorted.
   - Held by `waterSortOf`, `tests/water/transparent-water-sort-736.test.ts`, and dev console warnings (`[water] transparent mesh ...`). Fix every warning before handoff.

5. **Distance fog and occlusion (`AGENTS.md#distance-fog-and-occlusion`):**
   - Use shared air evaluation (`src/world/weather/atmosphere.ts`) across lite, full, fallback, and LOD paths, composite by actual blend state, and hide occluded geometry with depth/culling rather than thicker fog.

6. **Mandatory 3-variant preview gate:**
   - Any rework of lava surface appearance, fire/smoke FX, cockpit geometry, or vehicle transform morphs must publish 3 distinct visual previews (`publish_preview` with `variantSet`) for owner selection before merging.
