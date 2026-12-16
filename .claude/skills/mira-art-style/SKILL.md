---
name: mira-art-style
description: Enforce Mira's visual craft, photorealistic particle/FX standards, smooth geometry rules, bioluminescent symphony, and water transparency invariants across all builders and reviewers.
---

# Mira Art Style & Visual Craft

Read [docs/ART-STYLE.md](../../../docs/ART-STYLE.md) in full before creating or modifying meshes, particles, TSL shaders, terrain silhouettes, structures, creatures, lighting, or previews. What the same work may cost is the `mira-performance` skill and [docs/PERFORMANCE-STANDARDS.md](../../../docs/PERFORMANCE-STANDARDS.md); a look that cannot pay for itself at the level it ships on is not finished.

## Gold-Standard Benchmark
- **Glowing manta rays** (`src/world/water/AbyssalFauna.ts`) set our visual bar: fluid continuous anatomy, calm ambient presence punctuated by organic low-frequency bioluminescent cascades, and seamless integration into water absorption and refraction.

## Non-Negotiable Rules

1. **Sci-fi precision vs. organic nature:**
   - Monoliths, ramps, bridges, pads, and ruins use crisp bevelled basalt/obsidian geometry grounded cleanly into terrain (site aprons, bevelled wedge colliders, ground-creep moss/silt blending, and grass exclusion).
   - Natural boulders, reef mounds, cobbles, arches, and central mountains NEVER use `flat: true`, flat per-face normals, or blocky low-poly facets. Weld vertex normals and pair smooth organic rock forms with rich world-space strata, grain, bump, crevice AO, and sediment shading.

2. **Photorealistic FX & Strict Cutout Ban:**
   - Build fire, heat, thermal updrafts, smoke, silt, and weapon/charge FX from soft volumetric noise wisps, delicate heat shimmer, and fine pinpoint embers or particles.
   - **Strictly banned:** opaque cartoon teardrop sprites, hard-edged cutout shapes, cover-blended billboard silhouettes, flat solid cones or discs, and blinding full-viewport muzzle flashes.

3. **Geometry-Matched Structure Glows:**
   - Every structure aura or particle field must fit the host shape. Giant underwater rings hold a gentle dancing interior glow within the opening, never a vertical light bar slicing through the ring. Reserve vertical columns for vertical obelisks and spires.

4. **Underwater Transparency & Refraction:**
   - Every transparent mesh you add declares how it stands against the water in the same change (owner, 15 December 2026, `#736`: "ensure that all future transparent objects integrate with the water correctly on the first try"). Always under water: `registerAcrossWater(mesh, 'below')`. Never under water: `registerAcrossWater(mesh, 'above')`. Crosses as a whole: `'origin'` or `'auto'`. One batch on both sides at once: `attachWaterHalf` (`src/world/water/sideOfSurface.ts`). Vehicle parts are sorted for you. Never below any water (screen overlays, sky): `userData.waterSortExempt = '<why>'`. Pair every register with `unregisterAcrossWater` in `dispose`.
   - Worked example: the vent bubble plume (`src/world/terrain/ventFauna.ts`) drew crisp on top of the sea at render order 2 until it was registered `'below'`.
   - `waterSortOf` (`src/world/water/acrossSurface.ts`) is the rule; `tests/water/transparent-water-sort-736.test.ts` walks the real scene graph and fails on any transparent mesh nothing sorts, and development builds warn in the console (`[water] transparent mesh ...`). Fix every such warning before handing a change over.

5. **Mandatory 3-Variant Preview Gate:**
   - Any rework of lava surface appearance, fire/smoke FX, cockpit geometry, or vehicle transform morphs must publish **3 distinct visual previews** (`publish_preview` with `variantSet`) for owner selection before merging into `main`.
