# Art Style Guide for Mira

This document captures the visual art direction distilled from the owner's feedback across all biomes, structures, minerals, vegetation, marine life, sky effects, and underwater optics. All agents creating or updating meshes and TSL shaders must follow these rules.

What a mesh, material or effect may cost is set out in the companion `docs/PERFORMANCE-STANDARDS.md` (and, for Claude sessions, `.claude/skills/mira-performance/SKILL.md`): the budget, levels of detail, transparency, passes and what a change must report.

Last reviewed: 2026-12-04. This is a living document (`AGENTS.md`, Living documents): record a new owner direction about a look here in the same change that acts on it.

## 1. Core Aesthetic

Mira is a procedural, grounded, photorealistic-leaning sci-fi exploration world. Never build coarse low-poly geometric blobs or flat-faceted natural terrain objects. Everything must be procedurally generated in code (geometry and Three.js TSL node shaders), customizable via parameters where helpful, and visually cohesive across WebGPU and WebGL 2.

Summit lakes need gently sloping shores a buggy can climb and shallow outlets through the rim. Shape mountain crests as broad ridges that read smoothly at the resolution of the heightfield. Keep each planet's silhouette distinct. Owner direction, 4 December 2026, issue #280.

## 2. Sci-Fi Monoliths, Structures, and Ramps

- **Intentional sharp angles:** Constructed alien/sci-fi monoliths (`monumentShapes.ts`), launch ramps and bridges (`architectureShapes.ts`), pads (`MaterializationPad.ts`), and starship/gate wrecks (`sunkenStructures.ts`) intentionally wear sharp bevelled geometry, dark basalt or obsidian plating, machined joints, and restrained glowing accent inlays.
- **No floating or harsh seams:** Every structure must integrate with the terrain underneath and around it physically (site grading/aprons), collider-wise (buried lead-in wedges with zero snagging lips), and visually (ground-creep moss, silt, or dust blending into local soil and rock shaders, plus feathered groundcover clearing).

## 3. Natural Rocks, Boulders, Cobbles, Arches, and Mountains

- **Zero low-poly facets on natural rock:** Boulders, reef outcrops, seabed cobbles, rocky spires, vent chimneys, and natural stone arches must NEVER use flat shading (`flat: true`, flat face-per-triangle normals, or `toNonIndexed()`). Always weld smooth vertex normals across continuous rock surfaces.
- **Organic silhouettes and weathered micro-detail:** Shape silhouettes with multi-octave domain-warped FBM / eroded rock contours and rich TSL world-space shaders: sedimentary strata bands, mineral grain, subtle normal bump relief, dark crevice ambient occlusion, spatial roughness variation, and sediment settling on upward faces.
- **Caves, overhangs and arches grow out of the slope (owner, 5 December 2026, `#288`):** no visible crease or pasted-on seam where rock emerges from a hillside. Rock that meets the ground is built as one solid with the hill (a rounded union in the rock field, `src/world/terrain/caves/`), leaves the slope tangent to it, and at the join takes the ground's own colour and normal (`rockMaterial.ts`). The hill's surface over a cavern is drawn with the terrain's own material. In beta preview behind `terrain.caves`.
- **Quartz crystals vs rock mounds:** Hexagonal mineral quartz crystal prisms may keep sharp natural crystal planes, while their bedrock bases and mounds remain smooth weathered stone.
- **Majestic peaks, not wedding cakes:** Central mountain ranges must avoid uniform concentric terraced cones. Favor asymmetric ridged multifractal spurs, subordinate peaks, saddles, eroded rock faces, and organic road routing.

## 4. Organic Creatures and Marine Life

- **Smooth articulated anatomy:** Fish schools (`SeabedLife.ts`), jellies, mantas (`AbyssalFauna.ts`), corals, and anemones (`reefShapes.ts`) must have smooth, sinuous biological forms, never coarse boxy polygons.
- **Gold-standard visual exemplar (`AbyssalFauna.ts`):** Our glowing manta rays are the textbook benchmark for Mira art direction: fluid undulating form, restrained low-frequency bioluminescent rhythm, organic surface glow falloff, and seamless underwater shading.
- **Staggered bioluminescent symphony:** Glowing marine life must rest at a calm, subtle baseline and swell only occasionally to peak brightness. Every creature, coral colony, crystal cluster, and plant must carry its own seeded low-frequency rhythm so dark waters play like an asynchronous chorus rather than synchronized scrolling stripes.
- **Anatomical cascades & physical reactivity:** Animate illumination across distinct anatomical regions in sequence as waves propagate through an organism, and drive ripples and flares from player proximity, physical bumps/contacts, wake turbulence, headlights, and lasers/plasma streaks.

## 5. Vegetation, Biomes, and Placement

- **Zero underwater mushrooms:** Keep procedural mushroom shapes and gill-glow shaders for future above-ground mushroom grottos alongside trees and cacti (`#37`); do not spawn mushrooms underwater.
- **Every grotto is its own find (owner, 4 December 2026, `#283`):** "Seeing the same colors of mushroom clumps in multiple grotto locations is more boring than seeing no mushrooms at all." No two grottos of a world share a species: each stand has its own paint (stalk, dome, rim, gills), its own light after dark, its own dome marking (warts, growth rings, ribs, freckles, or smooth) and its own build, and a world's sites mix the three formations (elder grove, fairy ring, table stand). Within a stand the young are paler and fresher than the elders. Species are earthy and grounded (terracotta, plum, ivory and sage, russet, dusky rose, jade, slate blue, honey), graded toward their planet, never neon candy (`src/world/terrain/grottoSpecies.ts`). Variety is carried by numbers handed to the one grotto material, never by a second material or pipeline.
- **Zero high-altitude vegetation glitter:** Groundcover and terrain foliage must read crisply up close while damping distant pixel shimmer and specular sparkle from high flight altitude.
- **Clean staging pads:** Paint staging aprons and materialization rings only where a physical pad visually exists, excluding grass and rocks cleanly inside pad boundaries.
- On arrival at a new planet, the pad starts empty. The light column and cloud gather before the vehicle silhouette appears inside them. The solid vehicle appears when it can drive (owner, 4 December 2026, #302).

## 6. Sky, Atmosphere, Cockpit, and Underwater Optics

In the lobby-synced sky, show the satellites that orbit the player's world. From a moon, show its parent planet. Their apparent sizes follow their distance from the surface, the lit side faces the sun, and the atmosphere softens the limb near the horizon. A moonless world has only starlight after dark (owner, 4 December 2026, #284).

On the airless Moon, stars stay crisp and steady above sunlit ground. At night, cool starlight reveals the crater slopes even with Alpine below the horizon. Alpine adds warmer planetshine when visible (owner playtest, 5 December 2026, #326).

The lobby orbits are a miniature. In the surface sky, aim for a lunar diameter of 4° to 6° on Alpine and a parent diameter of 14° to 18° on Moon. Moon has pale highlands and darker grey maria. Alpine has blue seas, green land, broken white cloud bands and a thin sunlit atmospheric rim. The dark hemisphere hides the stars. Judge scale in a frame that includes the horizon (owner review of #284, 4 December 2026).

**The sky is the planet's own air (owner, 4 December 2026, #284; beta preview `sky.planetaryAtmo`).** "If I fly up in the air, I don't want to see a giant foggy zone below the center line of the screen with the planet down below me. I want to see the sun above, and I want to see gorgeous atmospheric rendering, including all the glows, Rayleigh scattering, etc., for the planetary surface. And potentially, if I fly high enough, I just want to see the backdrop of space and a little planet with a little glow around it below." With the preview on:

- The air is a shell round the sphere the terrain is drawn on (`src/world/sky/planetaryAtmo.ts`): the horizon dips where the land's does, and nothing is drawn level with the eye that is not there.
- From the ground the sky keeps each planet's own colours and the brightness it had. The sun's light, the sky's light and the exposure do not change with the preview.
- From a jet's hover height the air is a rim of light on the planet's edge, brightest and palest against the surface, thinning to its own blue (or the planet's hue) and then to black. Stars show by day wherever the sky is dark, and never in front of the planet.
- From high up it is a small planet with a glow round it against space.
- A world with no air has none of it at any height: black sky and stars from the ground up.
- Land and sea seen from above stay crisp and in their own colours under a thin veil that thickens only toward the planet's edge. Haze that hides the island from above is a fault.
- The sky's cloud layer is a shell round the planet, not a plane: it curves down to the horizon and is not stretched there.

- **Subtle celestial phenomema:** Night meteors and comets (`AlienSkyMesh.ts`) must enter and fade gently at realistic delicate scales rather than popping in as abrupt bright blobs.
- **Unified horizon fog above and below water:** Distant mountain ranges, ocean surfaces (`surface.ts`), and the far underwater seafloor must blend smoothly into perceptual horizon haze with zero hard banded cutoff lines.
- **Banding-free gradients and depth cues:** Apply smooth HDR lamp/exposure rolloff and subtle pre-display dithering so underwater headlights and sky gradients never show 8-bit color contours.
- **Cockpit clarity (owner, 4 December 2026, `#213`):** From the driver's seat the force-field canopy is clear: no hex lattice, band or pulse is drawn on its inside, across the sightline or over the tub. Its lattice and rim light show from outside only (`buildCanopy` in `src/vehicles/skins/showroom.ts`).
- **Cockpits are the real vehicle, smoothed (owner, 4 December 2026, `#213`):** Smooth the actual vehicle body's cockpit tub and interior geometry directly, inside each vehicle's own body generator (`src/vehicles/buggygen/parts/interior.ts`; `Builder.cockpit` in `src/vehicles/jetgen/shapes.ts` for the jet and the hovercraft). Never hide the real vehicle body from the driver's seat, and never place the camera inside a fake detached bowl. From the seat the player must see the real vehicle around them (front fenders, tire tips, hood or nose, wings, rear spoiler) framing a smooth, quiet matte interior tub with a slim clean rim: no hexagon shapes, no glowing lenses, no seats or dash blocks, and no busy patches of different coloured materials. This replaces the stand-in bowl shipped to beta in v26.12.413, which the owner rejected after driving it: "I should be able to see the tips of my tires, front fenders, rear spoiler, etc. ... you should be smoothing the actual vehicle body geometry, not creating a new fake bathtub to put the in-vehicle camera inside of."
- **The waterline on the lens never glows (owner, 4 December 2026, `#278`):** Where a liquid's surface crosses the lens, the cut is a subtle film several pixels wide, softened as water on glass softens it, and never a bright line. The film has no light of its own: it is shaded with the water's colour as the lens sees it, which follows daylight, so at night it is dark. Only lava's film glows, as lava does (`src/world/water/waterline.ts`, `src/world/water/drawnSurface.ts`, `src/fx/post/PostChain.ts`; tuned with `water.meniscusWidth`, `water.meniscusBlur`, `water.meniscusOpacity`).
- **Headlights at the water (owner, 4 December 2026, `#277`):** A headlight never lights the water's surface as a patch. On the surface a lamp shows only as glints on wave crests (`water.headlightGlint`, `src/world/water/headlightGlint.ts`), and its light on the ground lands on the bed under clear water, never on the sheet. A beam from a lamp in the air ends softly at the surface, and no beam in the air shows to a camera under the water. A submerged lamp's beam stays in the water and lights the bed. The owner on v26.12.416: "Headlights above the water should not be visible from below the water. It looks weird to see a consistent light cone illuminated by a passing hovercraft when everything else above me is dark."
- **Headlamps are chrome and glass when dark and a light source when lit (owner, 5 December 2026, `#304`; beta preview `light.headlampOptics`):** "The actual physical headlights on all of our vehicles are incredibly boring right now. They should look like reflective, scintillating chrome, potentially even with cool little shiny lenses when they are off, and they should have full glowing bloom effects when they are on." With the preview on, each lamp is a chrome bezel round a recessed, domed lens over a fluted reflector and a small projector, so the sun and sky glint in it as the vehicle or the camera moves. Lit, the lens emits far above the bloom's threshold and carries a soft glare with a faint streak, brightest from straight ahead and absent from behind and from the seat. The lens's brightness is its own (`light.headlampGlow`) and does not follow the player's ground beam brightness. The glare has no hard edge and is drawn in two halves across the water like the beams (`src/vehicles/effects/headlampOptics.ts`).
- **Water transparency & refraction draw order:** Every underwater transparent mesh must draw before `WATER_RENDER_ORDER` (or split via `attachWaterHalf` / register with `registerAcrossWater`) so Snell's-window distortion, water refraction, and absorption apply accurately above and below the surface.

## 7. Photorealistic FX, Fire, Smoke, Energy, and Geometry-Matched Glows

- **Volumetric subtlety over hard silhouettes:** Fire, lava fumes, thermal plumes, smoke, mist, and energy FX must rely on soft volumetric noise wisps, delicate heat distortion or shimmer, and crisp pinpoint embers or floating sparks (`ThermalPlumes.ts`, `fx/`).
- The owner chose localized thermal pockets on 5 December 2026. Spread their rising wisps across the radius and height where a vehicle can catch lift.
- **Strict cutout and cartoon ban:** Never use opaque cartoon cutouts, hard-edged teardrop sprites, cover-blended billboard silhouettes, flat solid cones or discs, or oversized uniform ring loops. Flame tongues and plasma bursts must dissolve organically into atmosphere with zero sticker-like borders.
- **Geometry-matched structure glows:** Particle glows and aura fields must belong to the geometry of their host structure. For example, giant underwater rings carry a soft dancing interior aura filling the ring opening rather than a vertical bar slicing across them; reserve vertical light columns strictly for vertical structures such as obelisks and spires.
- **Buggy wing scan** (owner, 5 December 2026, #320). Both force fields light from root to tip on deployment and erase from tip to root on retraction. Their horizontal lattice bloom crosses the Zorb’s vertical scan during the handoff.
- **Zorb lattice bloom** (owner, 4 December 2026, #226). Give the vertical scan time to read. The shell starts opening as the wings start folding and starts closing as the wings unfold.
- **Mandatory FX preview gate:** Any lava surface look, flame/ember rework, vehicle transition morph, or major atmospheric FX shader change requires **3 distinct visual previews** published via `publish_preview` (`variantSet`) for owner selection before merging to `main`.

On 5 December 2026 the owner asked for dark stretches between distinct Alpine and Archipelago firefly swarms. Flies range from grass to canopy height. Low flies part gently beside a passing vehicle while those overhead keep drifting. Preserve the volcanic embers.
