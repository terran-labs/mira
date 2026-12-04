# Art Style Guide for Mira

This document captures the visual art direction distilled from the owner's feedback across all biomes, structures, minerals, vegetation, marine life, sky effects, and underwater optics. All agents creating or updating meshes and TSL shaders must follow these rules.

What a mesh, material or effect may cost is set out in the companion `docs/PERFORMANCE-STANDARDS.md` (and, for Claude sessions, `.claude/skills/mira-performance/SKILL.md`): the budget, levels of detail, transparency, passes and what a change must report.

Last reviewed: 2026-12-04. This is a living document (`AGENTS.md`, Living documents): record a new owner direction about a look here in the same change that acts on it.

## 1. Core Aesthetic

Mira is a procedural, grounded, photorealistic-leaning sci-fi exploration world. Never build coarse low-poly geometric blobs or flat-faceted natural terrain objects. Everything must be procedurally generated in code (geometry and Three.js TSL node shaders), customizable via parameters where helpful, and visually cohesive across WebGPU and WebGL 2.

## 2. Sci-Fi Monoliths, Structures, and Ramps

- **Intentional sharp angles:** Constructed alien/sci-fi monoliths (`monumentShapes.ts`), launch ramps and bridges (`architectureShapes.ts`), pads (`MaterializationPad.ts`), and starship/gate wrecks (`sunkenStructures.ts`) intentionally wear sharp bevelled geometry, dark basalt or obsidian plating, machined joints, and restrained glowing accent inlays.
- **No floating or harsh seams:** Every structure must integrate with the terrain underneath and around it physically (site grading/aprons), collider-wise (buried lead-in wedges with zero snagging lips), and visually (ground-creep moss, silt, or dust blending into local soil and rock shaders, plus feathered groundcover clearing).

## 3. Natural Rocks, Boulders, Cobbles, Arches, and Mountains

- **Zero low-poly facets on natural rock:** Boulders, reef outcrops, seabed cobbles, rocky spires, vent chimneys, and natural stone arches must NEVER use flat shading (`flat: true`, flat face-per-triangle normals, or `toNonIndexed()`). Always weld smooth vertex normals across continuous rock surfaces.
- **Organic silhouettes and weathered micro-detail:** Shape silhouettes with multi-octave domain-warped FBM / eroded rock contours and rich TSL world-space shaders: sedimentary strata bands, mineral grain, subtle normal bump relief, dark crevice ambient occlusion, spatial roughness variation, and sediment settling on upward faces.
- **Quartz crystals vs rock mounds:** Hexagonal mineral quartz crystal prisms may keep sharp natural crystal planes, while their bedrock bases and mounds remain smooth weathered stone.
- **Majestic peaks, not wedding cakes:** Central mountain ranges must avoid uniform concentric terraced cones. Favor asymmetric ridged multifractal spurs, subordinate peaks, saddles, eroded rock faces, and organic road routing.

## 4. Organic Creatures and Marine Life

- **Smooth articulated anatomy:** Fish schools (`SeabedLife.ts`), jellies, mantas (`AbyssalFauna.ts`), corals, and anemones (`reefShapes.ts`) must have smooth, sinuous biological forms, never coarse boxy polygons.
- **Gold-standard visual exemplar (`AbyssalFauna.ts`):** Our glowing manta rays are the textbook benchmark for Mira art direction: fluid undulating form, restrained low-frequency bioluminescent rhythm, organic surface glow falloff, and seamless underwater shading.
- **Staggered bioluminescent symphony:** Glowing marine life must rest at a calm, subtle baseline and swell only occasionally to peak brightness. Every creature, coral colony, crystal cluster, and plant must carry its own seeded low-frequency rhythm so dark waters play like an asynchronous chorus rather than synchronized scrolling stripes.
- **Anatomical cascades & physical reactivity:** Animate illumination across distinct anatomical regions in sequence as waves propagate through an organism, and drive ripples and flares from player proximity, physical bumps/contacts, wake turbulence, headlights, and lasers/plasma streaks.

## 5. Vegetation, Biomes, and Placement

- **Zero underwater mushrooms:** Keep procedural mushroom shapes and gill-glow shaders for future above-ground mushroom grottos alongside trees and cacti (`#37`); do not spawn mushrooms underwater.
- **Zero high-altitude vegetation glitter:** Groundcover and terrain foliage must read crisply up close while damping distant pixel shimmer and specular sparkle from high flight altitude.
- **Clean staging pads:** Paint staging aprons and materialization rings only where a physical pad visually exists, excluding grass and rocks cleanly inside pad boundaries.

## 6. Sky, Atmosphere, Cockpit, and Underwater Optics

- **Subtle celestial phenomema:** Night meteors and comets (`AlienSkyMesh.ts`) must enter and fade gently at realistic delicate scales rather than popping in as abrupt bright blobs.
- **Unified horizon fog above and below water:** Distant mountain ranges, ocean surfaces (`surface.ts`), and the far underwater seafloor must blend smoothly into perceptual horizon haze with zero hard banded cutoff lines.
- **Banding-free gradients and depth cues:** Apply smooth HDR lamp/exposure rolloff and subtle pre-display dithering so underwater headlights and sky gradients never show 8-bit color contours.
- **Cockpit clarity:** Cockpit force-field glass shows a faint hex lattice softly near the lower rim and stays clear across the sightline with zero distracting timer pulse.
- **Cockpits are smooth matte bowls (owner, 4 December 2026, `#213`):** From the driver's seat no cockpit shows hexagon shapes, patterns or patches of different coloured materials. What is visible of the vehicle is a simple, smooth, shallow bowl in one matte material and one quiet neutral colour with only a hint of the vehicle's tint, so it does not distract, with a slim rail round its near edge carrying a thin line that is lit like the bowl and never glows, the same on every vehicle (`src/vehicles/cockpitBowl.ts`). Nothing crosses the sky. The exterior seen in chase view is unchanged.
- **The waterline on the lens never glows (owner, 4 December 2026, `#278`):** Where a liquid's surface crosses the lens, the cut is a subtle film several pixels wide, softened as water on glass softens it, and never a bright line. The film has no light of its own: it is shaded with the water's colour as the lens sees it, which follows daylight, so at night it is dark. Only lava's film glows, as lava does (`src/world/water/waterline.ts`, `src/world/water/drawnSurface.ts`, `src/fx/post/PostChain.ts`; tuned with `water.meniscusWidth`, `water.meniscusBlur`, `water.meniscusOpacity`).
- **Water transparency & refraction draw order:** Every underwater transparent mesh must draw before `WATER_RENDER_ORDER` (or split via `attachWaterHalf` / register with `registerAcrossWater`) so Snell's-window distortion, water refraction, and absorption apply accurately above and below the surface.

## 7. Photorealistic FX, Fire, Smoke, Energy, and Geometry-Matched Glows

- **Volumetric subtlety over hard silhouettes:** Fire, lava fumes, thermal plumes, smoke, mist, and energy FX must rely on soft volumetric noise wisps, delicate heat distortion or shimmer, and crisp pinpoint embers or floating sparks (`ThermalPlumes.ts`, `fx/`).
- **Strict cutout and cartoon ban:** Never use opaque cartoon cutouts, hard-edged teardrop sprites, cover-blended billboard silhouettes, flat solid cones or discs, or oversized uniform ring loops. Flame tongues and plasma bursts must dissolve organically into atmosphere with zero sticker-like borders.
- **Geometry-matched structure glows:** Particle glows and aura fields must belong to the geometry of their host structure. For example, giant underwater rings carry a soft dancing interior aura filling the ring opening rather than a vertical bar slicing across them; reserve vertical light columns strictly for vertical structures such as obelisks and spires.
- **Mandatory FX preview gate:** Any lava surface look, flame/ember rework, vehicle transition morph, or major atmospheric FX shader change requires **3 distinct visual previews** published via `publish_preview` (`variantSet`) for owner selection before merging to `main`.
