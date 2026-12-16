---
name: mira-art-style
description: Enforce Mira's visual craft, photorealistic particle/FX standards, smooth geometry rules, bioluminescent symphony, and water transparency invariants across all builders and reviewers.
---

# Mira Art Style & Visual Craft

Read [docs/ART-STYLE.md](../../../docs/ART-STYLE.md) in full before creating or modifying meshes, particles, TSL shaders, terrain silhouettes, structures, creatures, lighting, or previews. What the same work may cost is the `mira-performance` skill and [docs/PERFORMANCE-STANDARDS.md](../../../docs/PERFORMANCE-STANDARDS.md); a look that cannot pay for itself at the level it ships on is not finished.

## Gold-Standard Benchmark
- **Glowing manta rays** (`src/world/water/AbyssalFauna.ts`) set our visual bar: fluid continuous anatomy, calm ambient presence punctuated by organic low-frequency bioluminescent cascades, and seamless integration into water absorption and refraction.

## Creatures and characters (owner, 15 December 2026, #707)
Mira's style, in the owner's words: "whimsical, photorealistic, performant on low-end hardware and artistic as we possibly can given these constraints." "Our mantas are the gold standard." Every creature or character meets the standard in [docs/ART-STYLE.md](../../../docs/ART-STYLE.md) section 4, "The creature and character standard". In short:
- **Smooth form:** shared vertices and the surface's own normals, or unlit smooth gradients. No flat facets. Counts stated before and after, not substantially raised. A discrete far shape for creatures seen in numbers.
- **Place and colour it yourself:** never displace from `positionLocal` on an `InstancedMesh`; three has already placed it, so the offsets act on world coordinates. Never read `instanceColor` in a colour node of a mesh that has instance colours; three multiplies by it again.
- **Light:** one light colour per kind of organism, night-gated through `bioGlow.ts`, its own tempo, responsive to behaviour and the player, capped.
- **Motion:** variety and intent (rests, speeds, curves, journeys, things done together), deterministic from seed and room clock, and the non-violence rule.
- **Traces on the ground** (marks, burrows) through the scorch mark path, never inside the creature.
- **Acceptance:** eye-level frames day, dusk and night at desktop and phone size; a clip of each behaviour; one frame beside a manta under the same light; frame cost measured or stated unmeasured.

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
