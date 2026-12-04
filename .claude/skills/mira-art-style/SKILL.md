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
   - Every underwater or cross-surface transparent mesh must register with `registerAcrossWater` or split via `attachWaterHalf` so it sorts cleanly against `WATER_RENDER_ORDER (-2)` and receives Snell's-window distortion and water absorption.

5. **Mandatory 3-Variant Preview Gate:**
   - Any rework of lava surface appearance, fire/smoke FX, cockpit geometry, or vehicle transform morphs must publish **3 distinct visual previews** (`publish_preview` with `variantSet`) for owner selection before merging into `main`.
