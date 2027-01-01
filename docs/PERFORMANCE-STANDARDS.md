# Performance Standards for Mira

Companion to `docs/ART-STYLE.md`: that guide says what a thing should look like, this one says
what it may cost. Every agent adding or changing a mesh, material, effect or pass follows both.

Last reviewed: 2026-12-13. How this document is kept true is in section 10.

This document states only what has been measured, what the code enforces, and what the owner
has decided. Each entry says which. Anything not yet settled is left out until it is. The
checklist an agent works through is in `AGENTS.md` (Performance standards) and, for Claude
sessions, `.claude/skills/mira-performance/SKILL.md`; this document holds the numbers and the
rules they point at.

## Reference devices, and what has not been measured

- **Phone: Galaxy Z Fold8** (Snapdragon, Adreno 8xx, 120 Hz, 7.6 inch inner display), in
  Chrome 158 and in the Mira app, at the clocks it sustains after a minute of play. The Fold8
  tables in sections 1 and 2 are from it (`docs/research/fold-frame-rate.md`, 3 to 4 December 2026).
- **Phone: Pixel 11 Pro** (`grizzly`, Tensor G5 / PowerVR, 120 Hz), in `cc.mira.beta` WebView
  and Android Chrome, measured across `v26.12.1300` through `v26.12.1304` (12 to 13 December 2026,
  issues `#445`, `#408`, `#151`). Sustained High Auto: 59.3 fps with 0% sheds at 69.8% render scale
  (`523x1170`); Open Ocean 57 to 68 fps, Underwater 64.1 fps, Volcanic 67 to 72 fps, Space Bases
  68.3 fps. Cool cold entry `entryPrecompileMs` dropped below 5 s (4.84 s on `v26.12.1304` plus
  the `#151` sub-5 s pack, 102 native WebGPU render pipelines before further particle and chimney
  trimming).
- **Desktop: not measured beyond noise.** The one desktop table (`tests/core/quality.md`, a
  shared and loaded Mac, 14 November 2026) found only the full resolution range above the
  spread between passes. A desktop claim needs a quiet machine and `tools/quality-frame-cost.mjs`
  or `tools/perf-baseline.mjs`.
- **iPhone and WebKit: not measured.** Nothing here says what a frame costs there.

## 1. What a frame has

Measured on a Galaxy Z Fold8, 3 to 4 December 2026, at the clocks the phone sustains after a
minute of play (`docs/research/fold-frame-rate.md`, sections 2, 5 and 7). The owner's target
for that phone: a solid 60 at High, with 120 where it comes free.

- **The budget.** At 60 frames a second a frame has 16.7 ms, of which the GPU may take about 14;
  the compositor and present take the rest. At 120, 8.3 ms with about 6.5 for the GPU.
- **What the levels cost today**, GPU time per frame on that phone at its sustained clocks:

  | Level | In Chrome | In the Mira app |
  |---|---|---|
  | High | 19 ms (37 fps) | 11.3 ms (62 fps) |
  | Medium | 7.9 ms (58 fps, Chrome's cap) | 4.9 ms (102 fps) |

  High in Chrome is over its budget on this phone. A cost added to High there is one the
  governor sheds: first the render scale, then the level (section 3).
- **Chrome holds the page to 60 Hz on phones.** Chrome 158 for Android ships
  `ThrottleMainFrameTo60Hz` on by default; every exemption tried still measured 60. The Mira app
  (`tools/android-webview/`) has no such throttle, and the same frame costs about 60 per cent of
  the GPU time there, because the WebView's page is composited by the app's own path rather
  than shared with Chrome's GPU process.
- **Heat sets the ceiling.** The phone draws 60 frames a second at High in its first cool
  minute and 37 once its clocks settle, which they do within a minute and hold for the session.
  A fan shortens recovery and does not lift the caps. Numbers in this document are at the
  sustained clocks unless they say cool; a number taken in the first minute is not comparable.

## 2. What the frame is spent on

Same device, same night, same source. Costs are GPU time unless they say otherwise.

- **Pixels cost the most.** At High, the step from pixel ratio 1.25 to 1.5 costs 12 ms, more
  than every effect together: 80 per cent more GPU for 44 per cent more pixels. At Medium,
  1.25 against 1.0 costs 2.5 ms.
- **Full-screen passes come next.** The post chain is 6.8 ms of High's 19 ms; the volumetric
  clouds alone are 5.9 ms. Switching ambient occlusion on cost 9.1 ms and contact shadows
  5.5 ms, measured across the material recompile the switch causes; their steady cost was not
  separated from it. That was three's stock contact shadow node. Its replacement (issue #488,
  9 December 2026) reads four depth texels per step, keeping the farthest,, up to `post.contactSteps` steps, at half
  resolution, and skips pixels past `post.contactFar`; it has not been measured.
- **Ultra is a desktop level.** Its post chain alone is 34 ms of its frame on this GPU.
- **Most single effects are small.** Bloom is 0.6 to 1.2 ms. Ground cover is 0.5 to 1.2 ms in
  10 draw calls. Heat shimmer 0.7 ms. Shadows level 2 about 0.9 ms. Flare, motion blur,
  caustics, ripples, tyre marks, fog banks, headlight cones, sky reflection, water detail,
  seabed life and vehicle shading are each within 0.3 ms.
- **A pipeline compile costs frames, not GPU time.** Temporal anti-aliasing is 0.3 ms steady;
  switching it on dropped the block from 57 to 21 fps while its pipeline compiled. A measurement
  that wants a steady cost settles after the toggle (section 8).
- **Physics is 1.3 ms a frame** on the main thread, 2.2 to 2.7 with four live bots. The GPU is
  19 ms of the same High frame: making physics free would move High from 37 to about 39 fps.
- **The interface costs 1.4 ms a frame at High** and nothing measurable at Medium.
- **Audio is heat, not frame time.** All audio off moves the frame rate by nothing on the
  GPU-bound scenes and takes a thread from 740 to 18 ms busy per second: about three quarters
  of a core, which brings the thermal caps sooner and holds them longer.

## 3. Budgets the game enforces

Atmospheric acoustics uses one shared low-pass filter and one gain for airborne sound
(issue #435, 8 December 2026). Remote engines and environmental sounds share that pair.
The pilot's engine reuses its existing roar filter and gain for hull vibration. A hovercraft
jump creates its sound sources only on the jump edge and schedules their stops on the audio
clock. Its grass wash uses the four existing ground-cover bender slots (issue #436).

In code: `LEVELS`, `MOBILE_LEVELS`, `PRESET_TABLE`, `MOBILE_PRESET_OVERRIDES` and the governor in
`src/core/quality.ts` (`tests/core/quality.md` explains the design). The two tables below are
generated from the desktop profile; the phone and tablet level table and overrides appear further
down in this section.

<!-- generated:levels (from LEVELS in src/core/quality.ts; do not edit, run: node tools/living-docs.mjs sync) -->
| Level | Start pixel ratio | Target fps | Particles | Shadows | Bots | Draw distance (m) | Detail scale | Post chain |
|---|---|---|---|---|---|---|---|---|
| 0 Minimal | 1 | 30 | 240 | 0 | 2 | 700 | 0.5 | base |
| 1 Low | 1 | 30 | 960 | 0 | 4 | 1400 | 0.75 | base |
| 2 Medium | 1 | 60 | 960 | 1 | 4 | 1400 | 0.75 | lite |
| 3 High | 1.25 | 60 | 1600 | 1 | 6 | 2200 | 0.9 | lite |
| 4 Cinematic | 1.5 | 60 | 2400 | 2 | 8 | 3000 | 1 | full |
| 5 Ultra | 2 | 60 | 4800 | 3 | all | 3000 | 1 | full |
<!-- /generated:levels -->

Settings each level owns, chosen for what they cost ("default" is the parameter's own default):

<!-- generated:presets (from PRESET_TABLE in src/core/quality.ts; do not edit, run: node tools/living-docs.mjs sync) -->
| Setting | Minimal | Low | Medium | High | Cinematic | Ultra |
|---|---|---|---|---|---|---|
| `terrain.clipmapSpacing` | 4 | 4 | 2 | 1 | 1 | 0.5 |
| `terrain.lodRadius` | 32 | 32 | 48 | 64 | 80 | 96 |
| `terrain.lodMaxStep` | 0 | 0 | 64 | 32 | 16 | 16 |
| `terrain.microDisplacementScale` | 0 | 0 | 0 | 0 | 0.65 | 1 |
| `terrain.cliffGeologyDetail` | 0 | 0 | 1 | 2 | 2 | 2 |
| `gfx.shadowQuality` | 0 | 0 | 1 | 1 | 2 | 3 |
| `light.plantShadowReach` | 60 | 60 | 60 | 90 | 100 | 130 |
| `gfx.vehicleShading` | 0 | 0 | 1 | 2 | 3 | 3 |
| `gfx.glassBlur` | false | false | false | default | default | default |
| `vehicle.detailNear` | 30 | 30 | 45 | 70 | 90 | 110 |
| `lava.particleBudget` | 240 | 960 | 960 | 1600 | 2400 | 4800 |
| `thunder.chargeDetail` | 0.35 | 0.5 | 0.7 | 0.85 | 1 | 1 |
| `water.seabedLife` | 0 | 0 | 0.45 | 0.75 | default | default |
| `fauna.range` | 0.5 | 0.6 | 0.8 | 1 | 1 | 1.2 |
| `fauna.detail` | 0 | 0 | 0 | 1 | 1 | 1 |
| `fauna.residentNear` | 0 | 0 | 8 | 16 | 20 | 26 |
| `fauna.residentMid` | 14 | 20 | 32 | 55 | 70 | 90 |
| `water.mireNightGlow` | 0 | 0 | default | default | default | default |
| `bases.nightLights` | 0 | default | default | default | default | default |
| `water.rippleSize` | 64 | 64 | 96 | 128 | 128 | 256 |
| `water.riverStones` | 1 | 2 | default | default | default | default |
| `gfx.fogBanks` | 0 | 1 | 2 | 2 | 2 | 2 |
| `post.shafts` | default | default | default | default | default | default |
| `sky.limbShafts` | 0 | 0 | 0 | default | default | default |
| `post.clouds` | 0 | 0 | 0 | default | default | default |
| `post.cloudScale` | default | default | default | default | 0.5 | 0.5 |
| `post.cloudSteps` | default | default | default | default | 24 | 24 |
| `post.cloudLightTaps` | 2 | 2 | 2 | 2 | 3 | 3 |
| `post.cloudShape` | 0 | 0 | 0 | 0 | default | default |
| `post.cloudHighRes` | false | false | false | false | default | default |
| `post.cloudSun` | 0 | 0 | 0 | default | default | default |
| `post.cloudGround` | 0 | 0 | 0 | default | default | default |
| `weather.cloudShadows` | 0 | 0 | 0 | default | default | default |
| `post.underwaterFocus` | 0 | 0 | 0 | default | default | default |
| `post.underwaterFocusScale` | 0.25 | 0.25 | 0.25 | 0.25 | 0.5 | 0.5 |
| `post.volumetricFog` | 0 | 0 | 0 | 0 | default | default |
| `post.volumetricFogSteps` | 0 | 0 | 0 | 0 | 12 | 16 |
| `post.volumetricFogScale` | 0.25 | 0.25 | 0.25 | 0.25 | 0.3 | 0.35 |
| `post.froxelSlices` | 0 | 0 | 0 | 0 | 48 | 64 |
| `light.landShadow` | 0 | 0 | default | default | default | default |
| `sky.atmoRaySteps` | 4 | 4 | 6 | 8 | 10 | 12 |
| `sky.viewLut` | 0 | 0 | 0 | 0 | 0 | 0 |
| `sky.ionoLayers` | 0 | 0 | 4 | 6 | 8 | 8 |
| `sky.volcanicSteps` | 0 | 0 | 6 | 8 | 10 | 12 |
| `post.ao` | 0 | 0 | 0 | 0 | default | default |
| `post.contact` | 0 | 0 | 0 | 0 | 0 | 0 |
| `post.bloom` | 0 | 0 | 0 | default | default | default |
| `post.temporal` | false | false | false | false | true | true |
| `post.taauScale` | default | default | default | default | 1 | 1 |
| `post.gi` | 0 | 0 | 0 | 0 | 0 | default |
<!-- /generated:presets -->

Sunlit microfacet snow crystal glints (`terrain.snowSunGlints`, issue #1473, `src/world/terrain/sastrugi.ts`, `src/world/terrain/surfaceLook.ts`, `src/world/terrain/glacialMaterial.ts`) run at High, Cinematic and Ultra on desktops and at Cinematic and Ultra on phones and tablets (`MOBILE_PRESET_OVERRIDES` keeps phones through High compile-untouched on the lean terrain shader). They add no draw, pass, render target, texture or sampler: on non-lean snow worlds, `snowSunGlint` runs behind a `renderGroup` uniform so a level change builds no shader, evaluates two distance-staged ground-anchored octaves (10 cells/m near, 4 cells/m midground, fading by 24 m) with a crystal-disc hit test guarding three-face half-vector alignment, and injects direct specular inside `SubsurfaceLighting.direct` and `IceLighting.direct` using the existing shadowed-to-unshadowed directional key ratio (`sun.g / key.g`). Weather-coupled snow track refill and rim slumping (`gfx.tyreMarks.snowRefill`, issue #1473, `src/world/terrain/snowIndents.ts`, `src/vehicles/effects/RibbonBatch.ts`) run from Medium upward on desktops and phones, adding no texture, sampler or pass: a monotonic snow-refill clock integrates wind and storminess on the CPU, slumping raised snow rims before troughs fill in lockstep across both `RibbonBatch` and `snowIndents`. Frame cost has not been measured on the reference phone or on an idle desktop.

Round-planet day and night (`sky.orbitalTerminator`, issue #358, 5 December 2026; graduated to default 9 December 2026) adds no draw, pass, material or texture, and switching it in play builds no shader: every part of it sits behind one uniform test in shaders that are built either way (`src/world/sky/terminatorNodes.ts`). Off, each lit fragment pays that test in the sun light, the sky light, the shadow lookup and the fog. On, each lit fragment works out its place on the planet (a sine, a cosine and an inverse square root) three times, once each for the sun's direction, its colour and the sky light, and the fog once more; the sky's march reads a channel of the table it already samples; a cloud ray works out its light once; and the sun's look costs three noise lookups on sky pixels within a right angle of the sun. The spread near the ground (`sky.terminatorScale`, issue #640, 12 December 2026) costs the surfaces nothing more: it divides the frame's 1 / R once a frame on the CPU. A cloud sample and each step of the sky's march add an arc cosine, a sine and a cosine while the spread is above 1, and the march's step also works out the step's sunlight in place of the table's channel (an arc cosine and an exponential). Cinematic and Ultra now pay the round-planet sun light like every other level: before #640 the contact-shadow pass made them skip it. Its frame cost has not been measured on the reference phone or on desktop.

Orbital Sky Phase 2 (issue #387, 7 December 2026; graduated to default 9 December 2026). Shafts in the planet's air (`sky.limbShafts`; `src/world/sky/atmoNodes.ts`) run at High, Cinematic and Ultra on desktops (8 to 12 steps) and at Cinematic and Ultra on phones and tablets (8 to 10 steps), and only with the planet's air on and the sun up. Each step of a sky ray under the cloud deck's height reads the land's shade at its two ends and, under cloud, the weather map once: at most three more texture reads a step on sky pixels (up to 24 to 36 reads on desktop and 24 to 30 on phones). Both are in the sky's own shader, which had two samplers and now has four; the ground's shader is untouched (the Volcanic ground at Ultra stays at 16 of 16). They are in the shader from the start behind a uniform, so the setting and the level build nothing. The land's shade is the sky's own map (`src/world/weather/skyShade.ts`, issue #881, 23 December 2026), 128 cells across, worked out on the drawn sphere on the main thread over twelve frames when the sun turns or the camera moves 16 m. One working out takes about 3 ms in all and at most about 0.3 ms in a frame before the map is copied to the GPU (Node on the M2 desktop, Alpine 373048 heights, 120 runs at each of three sun heights, machine load 13, 23 December 2026). In the browser it is worked out about three times a second with the camera moving at 30 m/s and at 100 m/s, and costs 0.1 ms a frame on average and 0.4 ms at most; standing still it costs nothing. With the processor slowed four times the average is 0.4 to 0.6 ms a frame and the worst single frame was 8.2 ms (headless Chrome on the M5 desktop, High, Alpine 373048, 5 seconds at each speed, machine load 11 to 13, 23 December 2026). No phone has been measured. It is skipped on worlds with no air. Neighbour planets and small moons (`sky.neighbourWorlds`) use the sky's existing eight body slots: no new draw, texture or pass, and at most eight discs where there were one. The space sun (`sky.spaceSun`) changes numbers in the sun's existing terms and adds one spike term within a right angle of the sun above the air. None of the three has been measured for frame cost.

Resonant orbits (`lobby.resonantOrbits`, issue #421, 8 December 2026; Trojan spheres removed in #467; graduated to default 9 December 2026) add no draw, pass, shader loop or texture. The chain's phases for the shipped worlds are a table; a lobby with a copied or saved world has another chain, whose phases are searched once when it is first met (48 trials) and kept. Neither that search's time nor the lobby's frame cost has been measured.

Orbital stars (issue #437, 8 December 2026) use the sky dome's existing draw. The shader generates the star colours, the Milky Way and its dust rift without reading a texture. Bright daytime ground skips the starfield. On dark sky pixels, only directions near the galactic plane need the detailed band noise, and only clear views in the band need the finest stars. Bright stars have a narrow halo drawn on the dome; the post bloom pass excludes open sky by depth. Set `sky.orbitalStars` to zero to select the shipped starfield.

The organic Milky Way (`sky.milkyWayLook`, on by default, issue #510, 9 December 2026; `organicBand` in `src/world/sky/galacticSky.ts`) adds no draw, pass, texture or render target, and its settings are uniforms: switching it or dragging a slider builds nothing, because both bands are in the one sky shader behind a uniform branch. Where the band is drawn (within 30 degrees of the galactic plane, on sky pixels that already run the band) it takes 10 lattice noise lookups in place of the shipped band's 3, plus a few exponentials and smoothsteps. Its frame cost has not been measured. The airless shadow floor (`light.airlessFloor`, same issue) is a few multiplies on the CPU each frame into the hemisphere light's existing colours: no shader change.

The sky material opts out of screen-space ambient occlusion. Otherwise Three r187 binds the occlusion map as a fifth texture in the colour-and-velocity pass, even though sky radiance never uses it. Both the AO and global illumination paths must compile the dome with its four sky maps. Surface materials still use occlusion (`tests/sky/sky-lighting-context.test.ts`).

Atmospheric optics (issue #441, 8 December 2026; graduated to default 9 December 2026) use the existing dome draw and reflection capture. The client switch `sky.atmoOptics` defaults to 1. Twilight absorption, the anti-solar arch, lunar light and the ice halo use analytic functions of the viewing and lighting directions. They add no texture reads, samplers, render targets or passes. Frame cost on desktop and phone is unmeasured.

The ionosphere aurora (`sky.ionoLayers`, setting `sky.ionosphereAurora`) is drawn in the sky's own shader and costs nothing by day or on a night without an aurora. A sky pixel takes one step for each layer of the shell its ray crosses. From above the shell the layer count rises with the camera's height, to two and a half times the level's own, because a ray there skims the shell (`ionoLayers` in `src/world/sky/ionosphere.ts`). Minimal and Low draw no aurora of either kind, in the shell or on the dome (`AURORA_MIN_LEVEL` in `src/world/sky/aurora.ts`, issue #408).

From Medium upward, the camera film (#1752) reweights the five existing post samples along the split. On surfacing, the moving rim reads the existing scene colour once per affected pixel for less than a second. It adds no texture, copy or pass. Reduced motion freezes the glint pattern and skips the drain. Use `?water.meniscus=0` for the original blur. The optional droplet sheet stays off by default and uses a mid-pass copy only when enabled and supported. Wakes and fissures share the existing underwater bubble pool (#354).

Vehicle spray and splashes (`src/world/water/spraySim.ts`, `spray.ts`, `vehicleWaterFx.ts`; issue #498, 9 December 2026) are one instanced draw of droplets and one of foam, from a droplet pool of 384 at Minimal, 900 at Low and 1,800 from Medium up. Nothing is allocated per vehicle. Every source shares one throttle that holds demand to 85% of the pool, so a crowd of big tyres thins the spray rather than adding draws. A vehicle's entry splash takes the oldest droplets when the pool is full and adds at most 110 soft crown wisps, 70 thrown-sheet wisps and 40 mist puffs (sprite radii of about 0.3 to 2.8 m), planned from the vehicle's mass, beam and speed by `entryShape`. A smaller pool takes proportionally fewer sprites, never lower or narrower ones, and never more than a quarter of the smallest pool. One tyre throws at most 12 drops a frame times its footprint. The fill cost of a truck's entry is transient, for about a second; it has not been measured.

From desktop High, `water.rippleIsotropic` reads four diagonal neighbours in addition to the four axial neighbours on each active wave step. Sleeping water runs no simulation passes. `water.meniscus` catches light at contact with the shore and, where refraction supplies depth, with rocks and hulls. Within 20 cm of contact, one noise sample varies the width and brightness of the reflection. `water.splashSheets` trades five wisps per crest for a curved foam lip, froth and three beads. The lip uses three procedural noise samples with two octaves each. Each tyre leaving water can flick three more drops into the same pool. These effects add no texture, sampler or draw pass and stay off on every mobile preset. Their frame cost is unmeasured.

Underwater focus is enabled from High upward on desktops and from Cinematic upward on phones and tablets (`MOBILE_PRESET_OVERRIDES` in `src/core/quality.ts`, #445 and #151). Both blur passes sleep on dry frames (issue #332, 5 December 2026).

At an inland crossing (#1732), the lens reads up to 48 nearby triangles from the drawn sheets. The vertex shader reads the displaced corners. The fragment shader shares a single uniform buffer between bent inland faces and sea cells to stay within the 12 buffer limit. The sea grid reserves three metres either side of the eye at the finest spacing. The CPU computes the two slopes and the change across each diagonal so the fragment shader reads one cell. Neither path adds a pass or texture. The cost of the extra uniform data and triangle lookups has not been measured on a phone.

Sea, river and still water keep distinct material builder cache keys so each surface gets its own mode and wave bindings (#638, 11 December 2026). The correction adds no draw pass. The matched WebGPU check on the release Mac reported one water shader module and pipeline before and after. Reference phone cost was not measured.

Desktop tributaries keep the appearance of flowing water where they meet another stream (#1641). The ribbon builder sets the existing confluence attribute there. The phone path, water levels and shader programs stay unchanged.

River beds (`src/world/water/riverBed.ts`, `#816`, 23 December 2026) lay stones over the ground within 52 m of the camera wherever a river runs. When all inland water is frozen, the river has no gravel field and its banks keep their snow through the ice margin (#1470). Computers and phones at Cinematic and Ultra work each stone out for each pixel, in the sizes `water.riverStones` allows. Phones up to High read one 512 x 512 texture of all three sizes instead, drawn in code when the ground material is built. On a Pixel 11 Pro at Medium (Chrome 158, WebGPU, canvas 369 x 717, thermal status 1, GPU medians of three 4 s readings, 23 December 2026) a frame at the owner's bend took 18.28 ms and one close to the bank 16.45 ms, against 17.83 and 15.93 for v26.12.2313 in the same session. Working the stones out for each pixel cost that phone 1.7 to 1.9 ms. Desktop frame cost is unmeasured.

The mobile water tier uses a lighter surface path for open sea, rivers and still inland water (#445 and #151, 13 December 2026). The mobile underwater path retains capillary ripples. Underwater vegetation and reefs cull by view and distance on mobile (#445, 13 December 2026).

The wide underwater focus (`post.underwaterFocusWidth`, issue #501, 9 December 2026, `src/fx/post/underwaterFocusWidth.ts`) changes only the reduced picture's first pass away from a waterline: four colour and four depth reads a reduced texel in place of one and one at half resolution (Cinematic, Ultra), the same four and four at quarter resolution (High). Texture reads a screen pixel, counted from the shaders: 5 previously and 6.5 wide at half resolution, 3.1 either way at quarter resolution. This width is a uniform, so changing it builds nothing. The focus ramp now runs from 5 to 20 m at strength 0.85 and width 4.5 pixels (#1819, 31 December 2026). More pixels use the existing blurred read. The force-field canopy, nozzle glows, wings, tank field, zorb shells, thruster plumes, headlight beams and lamp glare now fade with the water between them and the camera (`src/world/water/glowSight.ts`): above water a fragment pays one uniform compare, under water one exponential and an inverse square root. The focus's guard round the watched vehicle is sized from the vehicle's mesh bounds (`src/fx/post/focusGuard.ts`, never smaller than the 3.6 m it replaced): a walk of the vehicle's visible meshes on the CPU twice a second while the focus is on, nothing on the GPU. Not measured on the reference phone or an idle desktop.

The manta focus buffer (issue #564, 10 December 2026) draws the manta batch at half resolution during underwater focus when mantas are present. The focus shader then reads wing distance and coverage for pixels beyond its clear range. The color pass and its depth buffer keep their existing water ordering. The added cost has yet to be measured on the reference phone or an idle desktop.

The reworked sun shafts (`post.shaftRework`, issue #360, 5 December 2026; graduated to default 9 December 2026; `src/fx/post/godRays.ts`) run wherever the shipped sun rays run in the post chain, Medium and up on desktops and High and up on phones and tablets (`MOBILE_PRESET_OVERRIDES` sets `post.shafts` to 0 at Medium), and replace them in the graph; with the switch off the graph is the shipped one. They are one pass more and fewer samples. Shipped: a mask and one march at half the frame's resolution at Cinematic and Ultra and a quarter at Medium and High, 48 taps a pixel (24 at Medium and High), then one mask read and five march reads a screen pixel. The reworked pass uses two quarter resolution blurs. On the full tier each takes 12 taps and the composite reads four blur samples. On the lite tier each takes six taps and the composite reads one bilinear sample. Both tiers also read the mask. Desktop Cinematic and Ultra and phone Ultra use the full tier. Phone High and Cinematic and desktop Medium and High use lite. The first blur spreads its taps across the beam and jitters only along the ray. The second follows the centre line so it no longer projects a noise pattern onto the shadow (#1537). This changes no tap count, texture, sampler or pass. Both blur targets are half float (the shipped march target was 8 bit at twice the size on a side at Cinematic and Ultra). The three looks and every slider are uniforms and build nothing. All three passes sleep while the sun is out of view, as the shipped ones do, and also wherever there is no air in view (an airless world, space) or none the physical sun (`sky.sunLook` 4, issue #470, 8 December 2026) finds to light; the composite skips them on the same strength. The physical sun's halo, parhelic band and sundogs are a few exponentials and two arc cosines inside the sky's existing guarded sun block, each behind its own strength and angle test: no pass, no render target. The in-world composite no longer evaluates the three-octave streak pattern. Since issue #493 (10 December 2026) the mask writes a third channel, the emitter as if nothing stood in the way, and evaluates the emitter on every mask texel, terrain included (it skipped solid texels before): a sky direction and the emitter's square root, inverse square root and two guarded exponentials more on solid texels, at a quarter or a sixteenth of the frame's pixels. The two blurs carry three channels in the same texture reads. The composite adds no light any more: where the way to the sun is open (most of the sky) it stops at one subtraction and compare, and where it is shut, within 45 degrees of the sun, it takes a division and two smoothsteps in place of the old lift, warm light and shoulder. The cascade now always reaches at least 0.95 of the way to the sun (the same taps, spread over a longer way). Expected about the same or cheaper overall; not measured. The sky's cheap rays gain one uniform branch that picks the pattern; with the switch off it evaluates the shipped arithmetic. Its frame cost has not been measured on the reference phone or on an idle desktop.

Volumetric fog (`post.volumetricFogSteps`, setting `post.volumetricFog`, issue #328, 5 December 2026) runs at Cinematic and Ultra only, and on desktops only: the phone and tablet profile turns it off at every level (`MOBILE_PRESET_OVERRIDES` in `src/core/quality.ts`). Below them the level gives it no steps and the post graph is the one without it. When it supplies the sunlight, it uses three passes at 0.3 of the frame's resolution (0.35 at Ultra): the march, 12 steps a pixel (16 at Ultra), and two 3x3 filters, plus a four-sample depth-aware read in the final pass. A step reads the terrain shade once, the fog bank map once where a bank lies (since issue #357, 5 December 2026, in sunlight as well as in shadow: sunlit bank mist glows), and one sun shadow cascade. The steps gather toward the camera (`post.volumetricFogNear`) at the same count. The three looks (`post.volumetricFogLook`) are uniforms: changing one builds nothing. It draws no shadow map of its own. The terrain shade (`src/world/weather/terrainShade.ts`) is a 256 by 256 four-channel half-float texture (512 KiB) holding two sweeps (see the land shadow's glide below), swept on the main thread in stages when the light has moved its step, and only while volumetric fog, land shadows or orbital limb shafts use it. Its frame cost has not been measured on an idle machine or on the reference phone: the one desktop run (`tools/quality-frame-cost.mjs`, M2 Max, Chrome 158, 1280 by 720, 5 December 2026) was taken at a machine load of 7.6 to 26, where the GPU time of Cinematic and Ultra moved by -1.8 to +1.0 ms with the fog on, no more than levels that never draw it moved between the two runs.

Land shadows (`light.landShadow`, issue #357, 5 December 2026; graduated to default 9 December 2026) are on at Medium and above on desktops and High and above on phones and tablets (`MOBILE_PRESET_OVERRIDES`), and off at Minimal and Low, which draw no sun shadows. Where on, every lit surface reads the terrain shade once (one bilinear four-channel half-float sample and two smoothsteps): the sun's shadow node takes the lesser of it and the cascades, and the hemisphere light's sky colour is scaled by the same read. The read is part of the light graph from the first time the setting is on in a page, and stays: that first time makes the sun's shadow node and the hemisphere light anew and rebuilds the lit materials behind the settings veil, as a change of `gfx.shadowQuality` does. After it, off is a uniform at 0, so a change between Low and Medium builds nothing for it; the cost is that a page which has had it on keeps the one read in its lit shaders at Minimal and Low, where its result is multiplied out (6 December 2026: making the lights anew at every crossing rebuilt every lit material, about 50 programs a crossing on WebGL 2 in desktop Chrome, some of them after the veil had lifted). A page that never has it on has it in no shader. The sea reads it at every level behind a uniform that is 0 while the setting is off, so the read is skipped. Each sweep also smooths two 256 by 256 fields on the main thread.

Moonlight (#1844, 31 December 2026) reuses the land shadow at the same presets. A night frame with the key up can now sample the map and update its staged sweep as the light turns. The cascade depth passes and filtered lookups stay off outdoors under starlight. Inside a desktop cave with shadows enabled, the prepared maps draw again so the roof blocks the key (#1857). The near rock casts at the Yeti vault’s own mesh resolution. Phones and receivers without a shadow map use the existing cave grid to keep direct moonlight at openings. The CPU changes the density, height and scattered light of the existing shared haze. Neither change adds a shader variant, sampler, render target or pass. Sustained phone cost is unmeasured.

The land shadow glides between sweeps (issue #416, 7 December 2026; `src/world/weather/terrainShade.ts`). The one terrain shade texture holds two sweeps, the one before in red and green and the latest in blue and alpha, and every reader mixes them by one uniform: no second texture and no extra sampler, because the Volcanic ground's shader at Ultra already used all 16. The light must turn 0.33 degrees before the next sweep under a high sun, down to 0.085 degrees under a low one, with at least 200 ms down to 60 ms between sweeps. A sweep is done in six stages, one a frame (the sweep, four smoothing passes, the packing), and the new texture is copied in whole when the shadow has arrived at the latest sweep. Measured once in headless desktop Chrome (M2 Max, WebGPU, Cinematic, Alpine seed 4, built bundle, sun 8.6 to 7.8 degrees and sinking, 7 December 2026, `state.work` of the terrain shade): 12.8 ms of shade work over 171 frames, 0.075 ms a frame on average, 1.3 ms at most in one frame, 5 sweeps. Under a loaded machine the same run read 0.45 to 1.1 ms a frame, which is the machine and not evidence. Not measured on the reference phone.

The volcanic skies over Fire and its obsidian country (`weather.volcanicSkyRegime`, issue #1373, 26 and 27 December 2026; `src/world/sky/volcanicNodes.ts`) are drawn in the sky's own shader: no draw, pass, render target, texture or sampler. Only the chosen sky's branch is in the graph, so choosing another rebuilds the dome behind the cover, and no other world's sky carries any of it. Everything else is a uniform and builds nothing: the level's detail (`sky.volcanicSteps`, a `PRESET_TABLE` row), the sky's settings and seed (`weather.volcanicSky*`, `weather.volcanicRing*`, `weather.volcanicLenticularCaps`, `weather.volcanicStormRate`, `weather.volcanicAshRays`), and the light, which is the land's own key, sky fill and ground bounce handed over once a frame on the CPU. The dry lightning plume marches the level's steps on the sky pixels its column covers, two 3D noise reads a step and three above 6 steps, and stops where the column is opaque. Minimal and Low take 0 steps: one flat layer with no 3D noise, a stroke with no forks, and the ring, the caps and the ash without their fine noise and shafts. From Medium up the step counts are the ones the first version took from `sky.atmoRaySteps`, and a phone takes 8 at most. The lighting adds a few multiplies a covered sky pixel. Its frame cost has not been measured on the reference phone or on an idle desktop.

Blue sunsets (`sky.blueSunset`, a world setting, issue #449, 8 December 2026) add no texture, sampler, uniform or shader code: the setting changes the two tints the sky already takes as uniforms (`glowTint`, the twilight tint), worked out on the CPU when the sky's settings change.

The Martian sky (`sky.marsRealism`, issue #486 Phase 2, 9 December 2026; graduated to default 9 December 2026; `src/world/sky/marsSky.ts`) adds no draw, pass, render target, texture or sampler, and its settings are uniforms, so switching it or dragging its sliders builds no shader. In the sky's march one uniform branch adds two phase lobes for the dust in place of the shipped one (two inverse square roots and a few multiplies a sky pixel, outside the step loop) and a per-channel scale on the dust's extinction. The horizon haze band gains one smoothstep a hazed sky pixel. The ice wisps are in the sky's own shader behind a uniform amount (`sky.marsCirrus`, 0.5 by default since 20 December 2026, #493) that is 0 on every other world and at Minimal and Low (`sky.marsWispsDrawn`, a `PRESET_TABLE` row): when raised on Mars, a sky pixel above the horizon away from the sun pays one noise lookup for the patch mask and, inside a patch, five more for the curl, the length and the fibres, an arc cosine, an exponential and an inverse square root. That is in place of the sky's flat cloud layer, which Mars does not draw with the preview on (its four octaves would have run wherever the coverage setting was raised). The disc's size is two uniforms in the existing disc term, and its sunset dimming one more multiply there. The wisps' debug view (`sky.marsWispsDebug`, `#493`) is two uniform branches in the wisps' block; on Mars the sun's look draws no air corona, lobe or fans (two existing strengths at 0) and the day stars' fade is a CPU number in existing uniforms. The land's aerial haze takes the dust's colour on the CPU, once a frame. None of it has been measured for frame cost on the reference phone or on desktop.

Aerial perspective from the planet's own air (`weather.aerialScattering`, issue #427, 8 December 2026; graduated to default 9 December 2026; `src/world/sky/aerialPerspective.ts`) runs at every level, inside the scene fog that every fogged surface already takes, so the land, the water, plants, rocks, vehicles and the Minimal picture all have it from the one place. It reads no texture and adds no pass, no render target and no buffer: two points along the curved sight line, two scalar exponentials for the air's density there, three per-channel exponentials and one inverse square root, with the sun's own air column read once a frame on the CPU from the sky's table. While it is on the shipped thin aerial layer (`weather.aerial`) and its sun glow stand down, so no surface is hazed twice; with it off the fog's sums are the shipped ones. The branch is by a uniform: switching the setting builds no shader. In Chrome on the M2 Max (built bundle, 8 December 2026) 50 off and on pairs across nine planets, WebGPU and WebGL 2, desktop and phone size and `?post=off`, built 0 shader modules, pipelines or programs between the two frames of a pair, with 0 page errors and 0 GL errors over 100 frames. At Ultra on Volcanic the most any one shader binds is what `main` binds, counted the same way on both builds: 17 textures and 16 samplers in one WebGPU bind group layout, 17 sampler uniforms in one WebGL 2 program (both shader stages together). It ships 2,235 bytes more JavaScript after gzip than `main` at `d300a5297` (index 1,669, the planet map worker 480, the terrain worker 83; `npm run build` of both, 8 December 2026). Its frame cost has not been measured: the shared M2 Max stood at a load of 27 to 31 all night, which is not evidence, and no phone was on the rig. `src/world/weather/fog.ts` is in the planet map worker's bundle, so a new import there is paid twice: the first build of this change imported the terminator's nodes into it and the worker grew by 38,501 bytes; passing the node in from `Environment.ts` removed that.

The sea's pattern breakup (`water.altitudeBreakup`, issue #439, 8 December 2026; `src/world/water/surface.ts`) costs the water's fragment shader the same six noise samples the far sea already took and no texture: four slow ones behind the breakup's own gate (they were the shared phase warp, and are now also the two wider bands of the far sea's shape and the wind slicks) and two for the finest band where a pixel can resolve it (they were the single macro band). Each swell and long chop component adds two multiplies and two adds to its phase. Still water now runs the four slow samples too once the camera is 25 m above it or the water 70 m away; it ran none. Its frame cost has not been measured.

Baked cavity light on the land (`terrain.cavityAO`, issue #428, 8 December 2026; graduated to default 9 December 2026; `src/world/terrain/cavity.ts`) runs at every level and adds no texture, sampler, pass or texture read. The occlusion and a signed cavity are baked from the heights when a terrain is packed (three box means over the 512 by 512 grid) and ride the whole-number part of the volcanic channel of the terrain atlas the vertex shader already reads; the vertex shader takes each of the three corners it already fetched apart and passes two more varyings to the fragment shader, which sets the material's ambient occlusion and scales its colour. The bake took 9.1 ms on the M2 Max at a load of 12 (best of five, Node, 8 December 2026), on the main thread, each time a terrain is packed with the setting on, and once more when the setting is switched. The volcanic mask is exact to 1.2 parts in 10,000 while it is on; heights, road distance, normals and flags are the same bits. Switching the setting uploads the atlas again and flips one uniform: no shader build. It ships 750 bytes more JavaScript after gzip than `main` at `d300a5297` (index 681, the two workers 70). Its frame cost has not been measured, and neither has the bake on a phone.

Wet shores and light through thin things (`terrain.wetShores` and `terrain.subsurfaceLook`, issues #429 and #430, 8 December 2026; graduated to default 9 December 2026; `src/world/terrain/surfaceLook.ts`) run at every level and add no texture, sampler, pass or noise sample. Desktop WebGPU at High and above also reads the existing local foam tile at terrain vertices (#1789). Dry cells retain swash while wet cells carry foam. One interpolated value controls colour and roughness without a fragment texture or sampler. Mobile and WebGL 2 keep the static band. The wet band reuses the ground's own mid noise and is skipped by one uniform and a height test everywhere but the metre above a water sea, where it costs one per-channel power. The light is a lighting model on the terrain, tree and sea ice materials that adds, per direct light, two dot products and a few multiplies behind one uniform; with the preview off it adds nothing to the light. Both switch by a uniform: no shader build. In Chrome on the M2 Max (built bundle, 8 December 2026) 22 off and on pairs on four worlds, WebGPU and WebGL 2, built 0 shader modules, pipelines or programs between the two frames of a pair, with 0 page errors and 0 GL errors over 44 frames; at Ultra on Volcanic the most any one shader binds is what `main` binds (17 textures and 16 samplers in one WebGPU layout, 17 sampler uniforms in one WebGL 2 program, both stages together). They ship 1,075 bytes more JavaScript after gzip than the cavity light they are stacked on. Their frame cost has not been measured.

Water's optics (`water.opticalLook`, issue #442, 8 December 2026; graduated to default 9 December 2026; `src/world/water/opticalLook.ts`) add no texture, sampler, pass or noise sample to the water. The crest light is one dot product, one normalise and a few multiplies, behind one uniform and three tests (the sun low, the surface seen from above, a crest), so it runs only on crests under a low sun. The body's colour with depth is one per-channel power on every water pixel seen from above, on every backend and level, with the preview on. The bed's colour loss is one per-channel exponential, only where the water already composites the bed itself (the refraction path). Both switch by a uniform: no shader build. They ship 721 bytes more JavaScript after gzip than `main` at `6649d4aaa` (`npm run build` of both, 8 December 2026). Their frame cost has not been measured.

The path-based water optics (#631) reuse the existing colour and depth copies on eligible WebGPU paths. The surface reads the centre depth before bending the sample. The direct path uses the same absorption law with terrain depth and live vehicle bounds, without either copy. The change adds no pass, draw or render target.

Underwater horizons (#1584). The phone blends the wave underside over the water column already drawn behind it. The same share of light survives as on a submerged ridge, so the surface needs no second shaft calculation. The sky and seabed share downwelling daylight and the Mire's distant glow. The phone keeps its single blended draw and uses the existing reflection sample in the shallows. No new pass, texture or sampler. Frame cost on a phone has not been measured.

Mobile ocean ripples (#1584). With water detail enabled, the near surface uses the three desktop wavelengths and bends their crests with the existing foam noise. Each wave fades between eight and four pixels per wavelength. The shader skips the group when the longest wave falls below that threshold and on the underside.

Fog continuity (#647, #652) uses the existing fog evaluation. The bank depth skips zero contributions and retains thin positive ones. Height haze bounds the haze-only veil, and the grazing weight confines foreground haze reduction to shallow sight lines.

Full fog banks (#1684) sample the midpoint even on sight lines of 28 m or less. This costs one more filtered map read and a second height interval on those rays. The cheap setting and open sky keep their existing samples.

One atmosphere for land and every water (#631, 11 December 2026; `src/world/weather/atmosphere.ts`, `src/world/weather/fog.ts`): land, the sea, lakes, rivers and pools take the air between the camera and a point from one evaluation of the existing fog sums (height haze, aerial scattering, the Balanced horizon veil and the fog banks), as a per-channel transmit and in-scatter pair. Water applies it to its own surface once, and takes the same evaluation at the bed point out of the refracted scene, so air is counted once. The open-water horizon melt and the fog banks are terms inside that one evaluation: no texture, sampler or pass is added for them. The melt uses the sea’s height, the sight line and the visible point’s distance (#1728) and fades out between 3 and 15 m above the sea on what stands there (`SEA_MELT_SHORE`). The fog banks apply in full on land and water alike. The full unified build has no frame-cost measurement. Four shared-air runs of `tools/quality-frame-cost.mjs` (Apple M2 Max, Chrome 158, 1280 by 720 at DPR 1, Alpine seed 4 at 23:00, 11 to 12 December 2026, beta v26.12.1104 against the shared-air branch at `9928381f2`, alternating builds) were each taken while the machine's load rose above its 12 cores (sampled peaks 29.3, 17.8, 15.5 and 12.6). The two beta runs at WebGPU Cinematic measured 22.5 and 14.9 ms total p50. In one pair WebGL 2 was slower with the change at every level (Cinematic 24.8 against 17.8 ms), and in the other it was not. This leaves the WebGL 2 cost unresolved. It has not been measured on the reference phone.

Open water in a frozen sea (#892, #1026, 24 December 2026; `src/world/terrain/seaLeads.ts`, `src/world/terrain/seaIce.ts`): cracks and pools are cut through the ice by a mask the ice material reads. The water under them is a set of rings that follow the camera, and the shelf and the walls are one mesh for each tile of the world (`src/world/terrain/volcanics.ts`); a ring or a tile is drawn only when open water it covers is in sight and above the horizon. Drawing them wherever the camera looked cost 2 to 3 ms on open ice with no crack in view. The ice receives sun shadows. The sea's ice, the wide apron of it beyond the detailed ground and the ice on lakes are one pipeline; every lit material reads one shared graph for the sun's cascades (`QualitySunShadow` in `src/world/Environment.ts`), because a graph made anew for each gave the first material drawn a shader of its own. On a Pixel 11 Pro (Chrome, beta `e8bf00e71` against `ee7454d30`, warm phone, median GPU milliseconds of four runs a cell, 24 December 2026) driving over cracked ice went from 11.0 to 14.3 at High and from 8.6 to 10.1 at Medium, and parked beside a crack from 9.5 to 10.2 at High (the runs overlap) and from 7.6 to 8.7 at Medium. Driving at High held 57.8 frames a second against 59.7. These phone figures are of `ee7454d30`, taken before the ice's shader was cut down (#1019), and describe that build. On an Apple M5 Max (Chrome, phone page at High, 24 December 2026), leaving parts out of the same drive put the hole in the ice at 0.4 ms, the ice's sun shadows at up to 0.5 ms and the animals at 0.1 ms, of 4.2 ms in all; single builds of that rig vary by up to 1 ms.

Sea ice highlights (#1509, 29 December 2026). On a Pixel 11 Pro at Medium facing the low sun on Glacial, the tilted highlights cost 0.41 ms per frame across four pairs. The limit was 0.2 ms. Phones and tablets build the level ice shader at every quality level. Computers keep the tilted highlights. Open `?seaIceGlint=0` on a computer to compare level ice after a reload.

Tropic sea on phones (#1571, 29 December 2026). In Chrome on Nexus at phone Medium, seed 373048, the WebGPU fragment shader including whale song, fog banks and sunlight went from 77,527 to 48,886 characters. The phone leaves out the phase warp and unused chop components. The rings use local values for their pattern. The full shader uses shorter generated names, vector types and spacing before it reaches the module cache. The water test checks the 50,000 character limit both with simple haze and with the full sky. The change in opening time on the Pixel has not been measured.

The whales' sky floor (#1089, 26 December 2026; `src/world/seabed/skyFloor/`): stones, coral heads and a thread of rising lights on the Tropic's sea bed. Measured on a Pixel 11 Pro (Chrome 159.0.8154.112, WebGPU, build `b150c9d89`, seed 7, hovercraft, local midnight, no bots, Auto off, High at scale 1.25 and Medium at 0.9, battery 35.8 to 38.3 °C, thermal status 0 to 1). Two cold visits hid and showed the parts in turn, with four 8 s readings of each state at each view and level. With the camera at the bed the game held 60 frames a second at both levels. The stones and coral are five draws: about 126,000 triangles at High, and about 75,000 at Medium, where a phone draws the outer ring of coral only. They added 0.31 ms to the median GPU frame at High and 0.18 ms at Medium, both inside the spread of one state against itself (0.65 and 0.52 ms). The GPU's clock moved between readings. GPU time multiplied by the clock rose by 0.83 ms x GHz at High and 0.64 at Medium, above that spread (0.33 and 0.49), which is about 0.7 ms at the clocks the phone used: a calculation, not a measured frame time. The lights are one draw of 180 points at High and 140 at Medium. They added at most 0.25 ms and stayed inside the spread at every view and level. The floor's update takes 0.25 to 0.30 ms of script a frame near the bed. The site search took 67 and 66 ms during entry. Nothing was built in view, and the longest frame when a view first appeared was 41.7 ms. From above the sea at High, readings of one state differed by up to 5.3 ms, so no cost can be stated there. Daylight, the Galaxy Z Fold8 and a moving vehicle were not measured.

The air volume (#771, 19 December 2026; `src/world/weather/airVolume.ts`) carries the shared air to the small things in the picture. #743 had given vehicles, sprites, ribbons, beams, points, lava particles and the props tagged for the cheap fog tiers the land's full air graph. Shader and pipeline counts stayed the same, but each of those shaders grew by about 18 KB of WGSL, and a Pixel 11 Pro's Medium to High preparation doubled (#771). Those materials now read the air from one half-float atlas of 32 x 18 cells by 40 slices (256 x 180 texels, the froxel atlas layout and logarithmic slice spacing from 4 m to 16 km). One full-screen draw fills the atlas with the scene's own `airAt` at each cell's centre, using the camera that is rendering. That is one fill a frame in chase view and two in ride view, where the hull pass draws the vehicle again. A reader takes four filtered reads from that one texture, in place of the fog bank map it bound before, so no reader's texture count changed. The land, cave walls (`userData.airVolume = false`) and liquid surfaces keep the per-pixel air and gain no binding. The fill material is a covered post quad: its pipeline is requested during covered preparation. `?airVolume=0` puts every reader back on the per-pixel graph for a visit. In headless Chrome on the M2 Max (default world, Medium entry then High; built bundles, 19 December 2026), shader modules and pipelines were unchanged apart from the fill. Entry WGSL fell from 4,509,908 to 3,631,953 bytes and the High change from 5,265,190 to 4,648,927 bytes against beta `85571e2f6`. With a phone user agent (mobile profile) entry fell from 4,509,013 to 3,478,491 bytes and the High change from 3,654,411 to 2,940,645 bytes. Shaders carrying the air graph fell from 67 to 17 on desktop and from 67 to 7 on the phone profile, the fill included. A fill measured 0.05 to 0.33 ms of wall time including submission, at a machine load of 17 to 31, which is not evidence of its cost. It has not been measured on the reference phone or on an idle desktop.

The ground's shading odometer (#784, 19 December 2026; `src/world/terrain/seamShift.ts`): the ground's shading patterns (the terrain material's noise, stones, bands and waves, the lava banks' crust and the Sierra stone) read the world position plus the tiles the camera has been carried across a wrapping world's seam, so a crossing changes no pattern. The patterns, their noise (`fastNoise3`) and their cost are the shipped ones; the shift is one uniform and one vector add. Built offline for the clipmap ring on every biome look (19 December 2026, against beta `c00acd0b4`), the fragment shader grows by 178 to 329 bytes and the vertex shader by 93 to 94 bytes at desktop Ultra and phone Medium, with and without f16, and sampled textures are unchanged (9 and 6). The shift is held within 8 tiles each way, where 32-bit floats still resolve the finest grain (23 cells a metre); past it the shift returns to zero, and that one crossing shows a change. The ground cover is carried across the seam instead of replanted (`GroundCover.shiftTile`). A tile-periodic gradient noise was tried first and cost 1.3 to 2.1 ms of GPU time a frame on a Pixel 11 Pro at Medium, against the f16 simplex it would have replaced (#784).

The inland water level map (#631 audit row A7; `src/world/weather/waterLevelMap.ts`) stops the froxel volume's air where a sight line meets a lake, river or pool, as the sea's sphere stops it at the sea. It is one 512 by 512 single-channel half-float texture (512 KiB) on any tile, holding each cell's inland surface height or a sea or dry mark. Wet worlds build it from analytic water bodies in slices only when froxel fog is active. A covered world rebuild prepares it when that fog is already enabled. Raising quality later can start the build on demand. The post chain reads it once per pixel inside the froxel branch, normally at Cinematic and Ultra (#151, 13 December 2026). The build batches clock checks to avoid a timer call for each cell. On Swamp 7 (Apple M2 Max, Chrome 158, WebGPU, Ultra, 11 December 2026, machine load 17.9) the earlier build took 33.8 ms in 12 slices, the longest 3.3 ms. Before the per-4-cell clock check, one slice measured 17.7 ms (77.9 ms in total), because river rows cost far more than dry ones. The build has not been timed on the reference phone.


Cloud look 2 (`post.cloudLook` 2, issue #384, 6 December 2026; graduated to default 9 December 2026) draws the low deck from two 3D textures baked once on the main thread when the first look 2 cloud graph is built, behind the entry cover or the settings veil: 64 cubed and 32 cubed RGBA8, 1,179,648 bytes of video memory together, kept for the life of the page (`src/fx/post/cloudAtlas.ts`). The bake took 32 ms warm and 58 ms cold in Node on an M2 Max; in Chrome 158 on the same machine at a load of 31 to 36 it took 61 to 329 ms (`performance.measure` entry `cloud-atlas-bake`). Each world also builds one 256 by 256 RGBA8 weather map with its terrain (`src/world/weather/weatherMap.ts`, entry `weather-map-build`): 5 to 94 ms in the same loaded runs. Neither has been timed on a quiet machine or on the reference phone. A march step reads the weather map once and the shape texture once, and the detail texture where cloud stands; a shadow tap reads the first two. Its frame cost against look 1 has not been measured: every desktop run was taken at a machine load of 17 to 52, where the numbers moved more between runs than between looks. It runs where the levels draw volumetric clouds: High and above on desktops, Cinematic and above on phones and tablets.

Cloud shapes (`post.cloudShape` 3 with the see-through edge of `post.cloudSoftEdge` 12, #859 and #954, on by default from 27 December 2026) are built into the march, and at 0 it is built without them. A level draws one only where its march takes 24 steps or more (`OUTLINE_STEPS`, `src/fx/post/cloudRelief.ts`): Cinematic and Ultra on desktops, no level on phones and tablets. In fewer steps a shape only makes the plain outline thicker. An automatic step down to High keeps the shaped clouds and builds nothing. A shape adds no draw, pass or render target. From shape 2 the march reads a volume of billows in place of the shape texture: 64 cubed RGBA8, 1,048,576 bytes, baked once on the main thread when the first such graph is built, behind the entry cover or the settings veil (`src/fx/post/cloudBillows.ts`, `performance.measure` entry `cloud-billow-bake`). Shape 3 takes 32 march steps where a level takes 24 or more. From shape 1 the full resolution composite scales cloud over open sky up with the cubic of `post.cloudUpsample`: four bilinear cloud reads and twelve depth checks where there is cloud. Frame cost and the bake's time have not been measured.

High on computers draws the plain cloud with a soft rim (`post.cloudThinEdge` 20 and `post.cloudThinAir` 0.3, #1053, on by default from 29 December 2026). It is built into the march and adds no texture read, draw, pass or render target; with both at 0 the march is built without it. Desktop levels hold one value, so an automatic step changes no rim. Phones and tablets hold 0.

The clouds' two lights (`post.cloudSun` 0.3 and `post.cloudGround` 0.5, #1053, 27 December 2026; `src/fx/post/cloudSun.ts`) are built into the cloud march at High, Cinematic and Ultra on desktops. They are 0 at every level on phones and tablets, and at 0 the march is built without them. They add no draw, pass, render target or texture read: one exponential for each sight line that crosses the deck and one product and sum for each step in cloud. The sky's sun is worked out on the CPU for the sky seen from the ground, and again only when the sky's settings change: a climb and a passing day leave it alone (`tests/fx/cloud-sun-1053.test.ts`). The Mire's march has both terms at a strength of 0, so a change of world builds nothing. Frame cost has not been measured.

Cloud shadows (`weather.cloudShadows`, issue #386, 6 December 2026; graduated to default 9 December 2026) run at High, Cinematic and Ultra on desktops and at Cinematic and Ultra on phones and tablets, the levels that draw the volumetric clouds, and only under cloud look 2. The shade is one node in the sun light's shadow node (`QualitySunShadow` in `src/world/Environment.ts`) and in the water surface's colour and sun glint, so it is in those shaders at every level behind a uniform (`cloudShade` in `src/world/weather/cloudShadow.ts`): a level change or the setting moves numbers and builds nothing. With the strength at 0 a lit fragment pays one branch. With it on, a lit fragment that takes shadows reads the weather map once and the 64 cubed shape texture once; a water fragment does the same. It adds no pass, no render target and no texture of its own. Its frame cost has not been measured on a quiet machine or on the reference phone.

The terrain binds one 512 by 512 RGBA8 texture for roads (`src/world/terrain/material.ts`). RGB holds distance and direction in a rolling window around the camera. Alpha holds the fixed 256 by 256 Alpine causeway mask. Both retain linear filtering at their own world scales.

On Alpine clipmap rings with cliff geology enabled (#1839), four nearest reads of the existing height atlas supply the road distance beyond the rolling window and the height and slopes for a bicubic normal. At road shoulders, three more reads locate the road surface so the rock blend follows the height of the cut. The road fades out by 500 m. Lighting and rock cover return to the ring normals from 140 to 220 m. The geology uniform skips the reads when its detail drops to zero. Inset meshes retain their own shading.

Lava banks (`lava.bankStyle`, issue #401, 6 December 2026; graduated to default 9 December 2026; `src/world/terrain/lavaBanks.ts`) are on volcanic worlds only, where a lava river, pool or lake is. Its three looks and every slider under it are uniforms: choosing a look builds nothing. What it adds:

- One half-float texture array holds both rolling fields in a single fragment binding. Each 256 by 256 layer has four channels (512 KB each, 1 MB together). The near layer covers half a metre per texel and the far layer four metres. Each updates independently as the camera crosses 16 texels (8 m and 64 m). The main thread rewrites the new strips and uploads only the changed layers.
- Each bank lookup in the ground shader samples one layer within 440 m of the camera, or both layers across the 10 m transition between ranges. The shader adds two noise reads within the scorch's reach of lava and nine hashes for cooling cracks on the sintered contact within 38 m of the camera. The first use on a page adds the bank code to the ground shader. A uniform controls it thereafter, so changing quality or look requires no build. Production defaults and worlds without lava retain the shipped shader.
- In the lava's shader, one uniform branch on shore fragments; inside it, with the setting on, four noise reads on the cooling edge. It is in the shipped shader at every level.
- Cooled lobes and clinker (`LavaBankRocks.ts`): one lit material and two instanced draws, 320 triangles a stone near and 80 far. Each stone changes on its own, at 50 m times the level's detail share for each metre of its radius, and shrinks into the ground at the end of its reach: 330 m for each metre of radius, 230 m at most (#1015). `lava.bankRocks` sets how many draw (none at Minimal and Low, 0.6 at Medium). A stone that does not draw, or is out of view, is not submitted. They cast no shadow. Counted offline on the volcanic world, seed 1, from 160 places on its banks at High (24 December 2026), before and after: the median view 139,000 and 28,000 triangles on desktop, 113,000 and 7,000 on phones held upright; the worst 317,000 and 73,000, 281,000 and 34,000. Its frame cost has not been measured.
- Embers and fumes (`LavaBankEmbers.ts`): two additive instanced draws of at most 72 and 18 quads, written on the main thread each frame; none at Minimal and Low (`lava.bankEmbers`).
- Fire's open lava (#1699) runs in the existing sea and river pipeline. The current follows the channel until it meets another ribbon or the sea. There the overlapping meshes share a clock and a repeating world pattern. The junction weights occupy the existing confluence attribute. The bank instances on Fire use glass fragments with 48 triangles near and 32 far. On Nexus, Chrome 159 generated 108,587 characters of Medium lava WGSL at 630f1f16a, up from 101,775 at b82fba07b. Both use eight fragment texture reads and one vertex texture read. Across four views on seed 397952 at 792 × 385, median lava draw cost ranged from 0.012 to 0.105 ms, compared with 0.112 to 0.234 ms at baseline. GPU timestamps compare frames with lava enabled and skipped in groups of four. The timing spread on the shared machine makes small differences inconclusive.
- Fire falls (#1699) split the river's own indexed ribbon around the broken lip. The lava shader reuses the confluence weights for flight time and the blend at the lip and foot. Only the falling section evaluates the extra flow noise. Impact sparks share the bank ember budget. The glass field batches the plates with the blades and bakes the distance to the two streams into the vertices under cover.
- Ground cover asks one more distance question of a cell beside lava when it is planted.

Its frame cost has not been measured on the reference phone or on an idle desktop.

Fire can host three sites with four horizontal ash drums each (#1095, #1398, `src/world/chime/`). The nearest suitable site becomes a sanctuary. Where the ring cannot fit, a lone caller stays beside a row of drums. Other worlds build none of these meshes or materials.

On WebGPU the sites, solid obstacles, Search result and map mark are available at entry. For a distant start, two jobs sculpt the tribe and the drums in slices of about 2 ms each. The renderer requests pipelines for one hidden mesh per frame using the live passes. An arrival within 220 m of the singer or within the 420 m drum draw distance prepares the corresponding meshes behind the cover. WebGL keeps covered preparation because parallel linking is optional.

- Each drum within 420 m uses one draw for its glass, rim and buried basalt plinth. It has 3,048 triangles within 70 m and 232 farther away. All drums share a lit material with sixteen per-object vectors for the previous and current figures. The master follows the choir and nearby horns.
- Grains of ash on the nearest plates within 45 m: one blended instanced draw a plate, registered in the water's draw order. `chime.ashGrains` sets the quads a plate (none at Minimal and Low, 1,200 at Medium to 8,000 at Ultra; on a phone none below High, then 1,200, 2,500 and 4,000) and `chime.grainPlates` how many plates carry them (1 to 4; on a phone 1 to 3 from High). Both are instance counts: a change of level builds nothing.
- Where each grain rests is computed on the main thread once when a note changes, from a 97 by 97 grid, and kept for the few figures a word uses; two 128 KB instance buffers a plate are written then, and nothing is written between notes. Every plate holds its buffers at every level, about 3 MB for 12.
- One upright cylinder covers each drum from the buried skirt to the lip. The sanctuary adds ten standing stones and sixteen vault segments with matching cylindrical colliders. The court uses two draws, one for the stonework and one for the brass bands. Both meshes share the drums' material across changes to the host's plate setting.
- Five singers share a pair of skin materials and the colour and emissive textures. Per-mesh uniforms follow each singer's breath and distance. Three spatial voices play through the world bus. The lab's glassblowing pipe stays out of the court.
- Each camera tests the same 20 m court sphere, adjusted for the planet's curvature. Turning away stops court draws once the sphere leaves the view. Shadows use the sun's own view, and the singers and ash keep time throughout.

Triangle counts come from the generator. These older measurements cover the original plates alone. On 25 December 2026 we measured them at `94786fa11` on Fire seed 4 at 13:00. Headless Chrome 159 ran WebGPU at 1280 by 720 on an Apple M3 Ultra with machine load between 1.4 and 2.8. Each value is the median GPU frame time with the plates visible minus the median with them hidden, over 120 frames per setting.

| Quality | Driver's view (ms) | Close up (ms) |
| --- | ---: | ---: |
| Low | 0.13 | 0.22 |
| Medium | 0.20 | 0.34 |
| High | 0.09 | -0.45 |
| Cinematic | 0.12 | 0.08 |
| Ultra | 0.21 | 0.62 |

The negative reading at High shows why differences around half a millisecond are hard to distinguish from noise in this run. The measurement excludes the singer. Minimal and all phone settings remain unmeasured, including the cost of settling ash on a phone.

Alpine lake ground cover (#762, 19 December 2026; `src/world/terrain/groundcover.ts`, `src/world/terrain/elevationUndergrowth.ts`). On the glacial Alpine lake world only, the cover adds a short sward near the camera, bank sward, waterline fern and sedge drifts, ferns, shrubs and cushions, litter, and above the meadow heath and sedge turf, cushions, dwarf willow and stones by height zone. It adds no texture and no pass. All of it is instanced in the existing cover draws, and every world's cover fits one merged draw (`MAX_COVER_ROWS`, held by `tests/world/sierra-undergrowth.test.ts`; the lake world uses all 32 shapes). Three rows of the preset table place it by level: `cover.undergrowth` (none at Minimal and Low; phone Medium 0.42), `cover.tundra` (the high turf, cushions and willow; phone Medium 0.4) and `cover.lakeThin` (where cover starts to thin with distance; 0.5 of reach elsewhere). Drawn cover instances on seed 373048 at phone Medium (`gfx=2`, 19 December 2026, headless Chrome on the Apple M2 Max, `cover.stats()`): 1,087 at the launch pad, 667 at a bank pose and 1,337 at a tree-limit pose with `cover.tundra` at 0.6, and 982 there at 0.4 (after the integration merge, `eaf8e9469`). With phone Medium's undergrowth at 0.42 and its waterline drifts kept to the first 1.3 m above the water (19 December 2026, settled): 1,076 at the launch pad, 657 at the bank pose and 883 at the tree-limit pose. On a Pixel 11 Pro at phone Medium, turning all ground cover off (`cover.density` 0) saved 1.90 ms a frame (14.22 to 12.32 ms, the Alpine lead, 19 December 2026). The cost of this cover alone has not been measured on the reference phone. Those counts are unreliable, too high as well as too low: two layers shared one fern shape and one count, so the bank's ferns were often missing and were read with the waterline's number (#1007, fixed 24 December 2026). Counted again on that day at phone Medium (`webgl=1`, a phone page in headless Chrome on the Apple M2 Max, settled): 1,644 at the launch pad of seed 373048, 132 of them the bank's ferns and shrubs, and 1,108 at a lakeside view of seed 894493 (eye -181, 25.5, -730). The bank and tree-limit poses above were not recorded, so they were not counted again. The 1,644 cannot be compared with the 1,076: the count itself changed on 19 December (`183acca82`, taken from where the camera is), and the Alpine land and its undergrowth were reshaped after it. At High, that lakeside view on a phone page draws 268 undergrowth plants where it drew 128; on the WebGL 2 path, which never drew the bank's ferns, a view into the wood on the same seed draws 466 where it drew 215. A 200 frame desktop drive over the meadow at High (seed 349433) averaged 1,230,618 triangles a frame against 1,229,007 on v26.12.2313. No frame time was measured for it.

Alpine lake shore granite (issue #762, 18 December 2026; reshaped as weathered granite by #821, 23 December 2026; `src/world/terrain/ShoreBoulders.ts`, planted by `shoreBoulderLayout.ts`, shapes from `graniteBoulders/weathered.ts`) is on the glacial basin only. Boulders, stones in the shallows and cobble aprons share the glacial erratics' lit material: a boulder draws 500 triangles near, 180 at mid range and 80 beyond it to the rock draw distance; a cobble draws 80 near, 20 out to 90 m and nothing beyond. Each stone chooses its level on its own, by its size on screen, and hands over through the shared fade (#1015): a boulder 2.5 m in radius takes the full `terrain.sierraShoreNear` (60 m at High and above, 0 at phone Minimal, 20 m at phone Medium) and mid reach of 50 m plus 1.5 times it, a smaller one in proportion to its radius; a cobble's near reach of 28 m scales the same way against 0.45 m. Solid boulders, which carry colliders, draw their near level within at least 12 m whatever the setting, so a player touching one sees the surface they collide with. A boulder's shadow is thrown by its 180-triangle form, whatever level is drawn, over the reach the near form used to have, and dissolves over the last quarter of it. Which stones draw is an instance count (`terrain.sierraShoreStones`, a PRESET_TABLE row) over stones sorted by rank, so a stone a level leaves out costs nothing and a level change builds nothing; solid boulders and each islet's heart stone draw at every level. Budgets set by the lane on 19 December 2026, at the worst of four lake cameras (the opening view, two bank points and an islet) on the seeded basin: phone Minimal 12k, phone Medium 30k, phone High 45k, desktop High 70k, desktop Ultra 100k triangles of shore stone. Counted offline on seeds 894493 and 373048 (23 December 2026, revision 2, the four-camera rig, before and after #821): phone Minimal 3.4k before, 4.8k after; phone Medium 4.3k, 5.8k; phone High 4.8k, 7.2k; desktop High and Ultra 5.9k, 11.4k. The Alpine talus fans (`graniteBoulders/talus.ts`, drawn by `TerrainOutcroppings.ts`) use the same shapes, with stones whose core lies inside a cliff removed after planting (#821); at the worst camera standing in a fan they count 16.0k before and 20.7k after at phone Minimal, 19.9k and 27.2k at phone Medium, 23.9k and 33.0k at phone High and 28.6k and 44.2k at desktop High, most of the rise being solid blocks held at their near level within 12 m. Moving them to the shared level changes (#1015, 24 December 2026) took the triangles submitted beside the talus at High from a median of 29,600 to 14,200 on desktop and from 26,000 to 7,100 on phones held upright, in part because stones behind the camera are no longer sent, and those in one shadow map there from 10,000 to 3,100 and 8,000 to 1,400 (counted offline, seed 1, 120 views). Draws: one mesh per boulder form and level present, and one shadow caster per boulder form. Its frame cost has not been measured.

Alpine's mountain goats (issue #820, 25 December 2026; `src/world/creatures/worldFauna/goats.ts`, `mountainGoat.ts`, `goatFleece.ts`) are one band of four bodies that stands in for whichever band is nearest the camera, so a world costs the same to draw with one band or eight. A goat is two draws near, its coat and its eyes, and one draw further off, each one skin over a skeleton of its own with 32 joints. All of them are built behind the entry cover, so a goat walking into view builds nothing. The band of four is 41,240 triangles near, 10,598 at middle distance and 4,224 far in the desktop build, and 17,920, 10,560 and 4,160 in the phone build (counted from the built meshes, 25 December 2026). The near mesh is drawn within 9 m of the camera on desktop and 6 m on a phone, the middle one to 30 m and 18 m, and the far one to 220 m and 130 m, all times `fauna.range`. `fauna.goatsDrawn` draws two of the four at Minimal, three at Low and all from Medium; one that is not drawn makes no sound. Changing a goat setting in play plans the bands afresh on the main thread. Their frame cost has not been measured, on a desktop or on the reference phone.

Mineral seams on Alpine (#1528, 29 December 2026). The goat job warms one opaque Sierra granite mesh. Only a family near the arrival gets a covered search. Other sites are planned in slices after entry and attached out of sight. The rock has 2,464 triangles (44 by 28 cells), one draw and no shadow caster at every detail level. Its triangles give the mouths and feet their contact heights. Trodden soil and approaches add 272 triangles to the nearest trail ribbon and extend the grass map. Phone frame cost and entry time remain unmeasured.

Animal shaders at entry (#863, #1477, #1517). Golden trout, Mire lily pools and tree frogs use the nearest reserved pool or occupied plant, including across a world seam. A nearby landing waits for the shaders. A distant landing can leave them for later. On Alpine the ranked redwood sites rule out distant arrivals before the path search. Nearby visitors get the first visible shape of Bigfoot's home under cover. At a distance, the search and carving wait for the landing to settle. For a distant start, deferred shaders wait until the camera comes within 600 m of the log. The complete distant view goes first. Each closer mesh waits a second after the previous one finishes, and each level appears only when both its parts are ready. The hollow, log, obstacles and clearing appear together, out of sight or beyond drawing range, once their shaders are ready. On Mire the first covered world draw requests both shared Waft shaders on one hidden gardener. Ground lights stay in the ordinary warm-up. One hidden star bloom edge joins the solid plants under cover so its shared transition shader is ready before the first change in detail. When an offline reload still has a valid saved pose, entry checks its position and speed as well as the camera and vehicle at the pad.

Mire entry (#1647). A WebGPU landing far from the Waft garden can leave both gardeners and their lights in the late shader queue. A distant vent field can leave embers, bubbles, tubeworms and creatures there too. The chimneys, vent lift and nearby reef stay on the ordinary path. Either a nearby landing or a fast arrival keeps the corresponding shaders under cover.

Wildlife at landing (#1512, #1663). The covered build checks the dive path, the driver and saved positions. Only sites in drawing range need models and shaders under cover. Desert courts use the lens at each point on the dive. From reveal, sites within 60 m of drawing range take priority for sliced models. The ordinary late list requests unseen wildlife shaders one at a time by distance after the first second. Each animation frame runs at most one 2 ms slice, checked between pieces. Priority decides which job gets that slice. A vehicle ahead of the camera can promote a job. Only a view in drawing range needs the whole model immediately. Fire prepares the audible Chime caller separately.

Desert dew carriers (#1101). The distance check includes the crest and the resting circle. Each carrier shares one draw for skin, eyes and stone at each level. When the shells are dry and dawn is still distant, even a nearby landing can request the dew shader last. The room clock reserves time for it before the first drops form.

Driver trails (#1853) use one indexed draw for up to 12 paths per room world. The dry ground samples share a textureless additive material warmed on entry and at quality changes. Minimal hides them. Low, Medium and High fade them out by 55, 75 and 95 metres respectively. Cinematic and Ultra use the default 110 metres. Frame cost has not been measured.

Goat trails on Alpine hillsides (issue #820, 25 December 2026; `src/world/terrain/goatTrails/`) are one transparent material on thin ribbons draped on the collider's triangles with a depth offset: no texture, render target or pass of their own, no shadow casting, depth writes off, registered above the water (section 5). The material's pipeline is built at entry by a zero-area warm mesh. Trails are built with the world, and again when a goat, trail or height zone setting changes, from the goats' plan in 96 m chunks and drawn within `terrain.goatTrailReach` (110 m): 59 to 104 lines and 3,724 to 6,844 triangles over the whole of a world, in the twelve worlds counted on 25 December 2026. Each vertex also carries the share of snow the ground is drawn with there and how hard the ground is, worked out once on the main thread when the trails are built (14 to 46 ms on the M5 while it was busy, the map of the shelves included): on snow the same draw shows single hoof marks in place of the worn line, out to 34 m, and on bare granite or a shelf's tread only a faint rubbed streak in broken stretches. Their frame cost has not been measured.

The Alpine lake's fine ripple streaks (issue #762, 19 December 2026; `surface.ts`, `water.lakeStreaks`, a PRESET_TABLE row) add one 3D noise and one sine per lake pixel within 140 m at a glancing sight line, at High and above on the desktop path only; the phone path never draws them. Their frame cost has not been measured.

Dust devils on Mars (`weather.dustDevils`, issue #486, 9 December 2026; graduated to default 9 December 2026; `src/world/weather/dustDevils.ts`) draw nothing and prepare nothing on any other world or with the setting off. On Mars they are one transparent instanced draw of at most 6 instances of one 504 triangle tube, placed through one interleaved instance buffer of 24 floats a devil (three vertex buffers bound in all), written on the main thread each frame, with eight ground heights sampled round each devil's skirt for its foot to follow. There is no texture, render target or pass of their own. A fragment reads 3D noise twice and takes the scene's fog; their overdraw is the columns' screen area. How many is `weather.dustDevilCount` (none at Minimal and Low; 2 at Medium and 3 at High on a desktop; on a phone none through Medium, 2 at High and 3 at Cinematic). The three looks and every slider are uniforms: changing them builds nothing. Their frame cost has not been measured.

One fog for land, sea and sky (`weather.unifiedFog`, issue #389, 7 December 2026; graduated to default 9 December 2026) adds no pass, render target or texture: it is a term in the post chain's existing output shader. With the switch off or no fog banks out it is two uniform tests a pixel and no texture read. With banks out it reads the depth buffer once on a sky pixel and five times on any other (so a ridge's edge pixels count as sky), and on sky pixels works out the banks from uniforms (no read of the fog map). The terrain and lava shaders are untouched: no sampler is added to them. Its frame cost has not been measured.

The froxel volume (`post.froxelSlices`, setting `post.froxelFog`, issue #403 stage 2a, 7 December 2026) runs at Cinematic and Ultra only: 96 x 54 x 48 cells in a 768 x 324 atlas at Cinematic, 128 x 72 x 64 in a 1024 x 576 atlas at Ultra, half-float. Its constructor (`FroxelFogNode` in `src/fx/post/froxelFog.ts`) allocates four half-float atlases of that size: two ping-pong inject render targets for the blend with the last frame, one gather render target for the WebGL 2 fragment pass, and one gather storage texture for the WebGPU compute pass (three are written per active frame on a given backend). The phone and tablet profile uses 32 slices at Cinematic and 40 at Ultra (`MOBILE_PRESET_OVERRIDES`). High is 0 in `PRESET_TABLE` until it is measured on the reference phone. With a lamp lit it runs two small passes a frame (the inject fragment draw, then a single-pass compute prefix sum on WebGPU or a full-atlas fragment draw reading each slice in front on WebGL 2), and the post chain reads the gathered atlas up to twice a pixel. In the Stage 2a headlights-only mode, neither pass runs after the last lamp goes dark and the lookup is one uniform test a pixel. It adds no sampler to any scene material. Measured on 7 December 2026 with `tools/quality-frame-cost.mjs` (Apple M2 Max, Chrome 158, 1280 x 720 at DPR 1, Alpine seed 4 at 23:00 with four parked bots, production defaults, `post.froxelFog` 0 then 1, machine load 3.6 to 8.8): total p50 at Cinematic 20.9 to 22.6 ms on WebGPU and 21.8 to 21.6 ms on WebGL 2; at Ultra 20.2 to 22.4 ms on WebGPU and 24.2 to 26.2 ms on WebGL 2. Levels the switch does not touch moved by -1.3 to +3.6 ms between the same two runs, so the volume's cost was not resolved: it is no more than about 2 ms a frame on this machine and may be less. It has not been measured on the reference phone or on an idle desktop.

Stage 2b (8 December 2026) uses the same four atlas allocations (three active per frame) and preset slice counts. With both `post.froxelFog` and `post.froxelSun` enabled, the injection pass also lights occupied cells from the sky and the active sun or moon. It reads the existing terrain shadow ceiling, sun cascades and cloud shadow inputs in the post pass. Terrain and sky materials gain no bindings. The combined path omits the separate sunlight march and its two filter targets. In air with mist the atlas runs even with the lamps off. In a vacuum its materials can warm behind the entry cover, then skip both passes during play. A world change invalidates the accumulated light in place.

Headlight beams summed along the line of sight (`post.beamSum`, issue #860, default since 25 December 2026; `src/fx/post/beamSum.ts`) run inside the post chain's existing output shader where the froxel volume runs on a desktop, at Cinematic and Ultra. They add no pass, render target or texture: one uniform array of four rows for each of at most eight lamps, and a loop over the lit lamps at each pixel. The volume's cells then hold no lamp light. With no lamp lit the loop is skipped. Phones and tablets hold the setting at 0 (`MOBILE_PRESET_OVERRIDES`), which builds none of it. Its frame cost has not been measured.

On 8 December 2026, native Chrome on the M2 Max drew both Ultra Volcanic sky fragment variants with four sampled textures and four samplers. Terrain fragment variants used either 14 or 16 of each. With the same production build command on the base and candidate, the game entry grew by 5,967 bytes raw and 1,880 bytes gzip. The matched Cinematic captures established the lighting change; they did not establish a GPU frame-time delta.

Cliff geology (`terrain.cliffGeology`, issue #448, 8 December 2026; graduated to default 9 December 2026; `src/world/terrain/cliffGeology.ts`) adds no texture, sampler, draw or pass to the ground, and no noise call: its beds are sines of the position and the slow noise the colour already computes, and its grain is the three close octaves the normal already computed. `terrain.cliffGeologyDetail` sets what a level draws (desktop draws beds at Medium and full detail from High, while phones and tablets draw none through Medium, beds at High and full detail from Cinematic); it is a uniform, so a change builds nothing. Every part is skipped past 320 m, off rock, and where a bed is under two pixels thick. Its frame cost has not been measured.

Bed breakup (`terrain.bedBreakup`, issue #898, 24 December 2026; `src/world/terrain/bedBreakup.ts`) adds no texture, sampler, draw, pass or noise call: its faults, dips and bed packages are sines and hashes of the position, worked out once a pixel for every term that reads the beds. The ground's shader grows by 13,100 to 13,900 characters on a desktop at High, 11,600 to 12,300 on a phone at High and 8,900 to 9,200 on a phone at Medium (the generated WGSL with the switch on and off, on Fire, Desert, Alpine, Tropic and Badlands, 24 December 2026). A world it leaves alone compiles the same shader as before. The variant is built with the world's ground during the covered entry; its three multipliers are one uniform. On a Pixel 11 Pro (Chrome, thermal status 1, rock filling the picture, four loads a side, 24 December 2026), before each term was worked out only once, it added at least 1.06 ms of GPU time on Fire and 0.80 ms on Desert at High, and at least 0.30 ms on Fire at Medium. These are floors: the GPU ran at a clock 5 to 9% higher with the beds on. A phone therefore draws it from Cinematic up only (`MOBILE_PRESET_OVERRIDES`): a drop below that in play sets uniforms and builds nothing, and the next world compiles without it. Its cost on a phone since that saving has not been measured. On a desktop with the saving in (Apple M3 Ultra, Chrome, WebGPU, 1280 x 720, High, the same two views, six rounds, 25 December 2026) whole-frame GPU time moved by +0.8% of 2.41 ms on Fire and +3.5% of 2.59 ms on Desert, inside the spread of one build against itself (-11 to +15% and -30 to +29%): a cost under about 0.35 ms on Fire or 0.8 ms on Desert would not have shown. One of the 13 rows read on Desert, the output pass, was 28% higher with the beds on (8 to 54%), just past its control's 27.6%.

Faults beneath soil (#1686) use the broad fold of the rock beds. Only the exposed rock share contributes to the sharp cut. The terrain shader reuses its cliff mask in the existing fault branch, with one multiply and no extra texture read, draw or pipeline.

Mire moss covers both layers and joints even on steep faces (#1684). The terrain shader uses continuous texture placement on unlayered rock and keeps plain rock when it omits the Moon’s block detail. Other worlds use the soil cover rule for detailed geology (#1709). Colour and ledge height share a continuous cliff mask. Whole beds lose their narrow lip as the projected bed width shrinks so the lighting cannot trace triangle edges. Broken beds meet at a level tangent. Snow softens narrow cracks on Glacial. Glacial snow spans both sides of the lip. Wet Martian sand keeps the broad ridges while the fine ripple normals flatten near sea level.

Cloud history over open sky (issue #709, 15 December 2026; `src/fx/post/cloudTemporal.ts`) adds no draw, pass, render target, texture or sampler. Its two settings (`post.cloudSkyHistory`, `post.cloudFreshSmooth`) are uniforms, so switching them builds nothing. In the history resolve, which runs at the cloud volume's resolution and only where cloud is near, each pixel adds one depth comparison against the far plane and one four-channel mix. Neither is in the shed graph, which has no history. Measured on 15 December 2026 (`tools/quality-frame-cost.mjs` with `MIRA_FRAME_COST_SKY=1`, Chrome 159, Apple M2 Max, 1280x720, Alpine seed 4, sampled load 4.4 to 9.4): native GPU span p50 at High, Cinematic and Ultra moved by -1.8 to -0.06 ms on WebGPU and -1.2 to -0.2 ms on WebGL 2 against both settings at 0, inside the run-to-run spread (Minimal, which draws no cloud volume, moved 1.3 ms between the runs). No cost was measurable. Not measured on the reference phone.

When the governor sheds every post effect on a level that draws the cloud volume, the volume stays (issue #433, 8 December 2026), with no temporal pass and no full-resolution high layers, in the shed graph the level already prepares. A phone or tablet keeps it at a quarter resolution in twelve steps. A computer keeps 0.28 of the picture's width and height in up to 24 steps, never more than its level draws (issue #1835, 31 December 2026; `src/fx/post/cloudKept.ts`): at a quarter, on a picture 3670 pixels wide, one cloud pixel covered more than five screen pixels, and twelve steps are too few for a cloud's outline. On Nexus (2752 by 1588 pixels, Cinematic, nothing beside it, 1 January 2027) the kept clouds cost about 0.3 ms more than the old quarter-size ones on Alpine and nothing measurable on the Mire; 0.35 of the picture cost about 0.55 and 0.7 ms and looked the same. Inside cloud the march stops at 2 percent transmission, leaves out the far shadow tap where under a quarter of the light still reaches the eye, and uses one tap in the thinnest wisps. Its frame cost, in cloud and out, has not been measured: the attempt on 8 December 2026 ran beside other lanes' jobs and read 60 to 85 ms a frame on both the old build and the new.

On desktop the reduced pass smooths clouds over open sky (`post.cloudUpsample`, #709). The cubic filter adds four bilinear cloud reads and twelve outer depth checks where the inner footprint contains cloud over sky. It uses the existing composite and targets. The march also fades fine detail as a cloud pixel grows with distance (`post.cloudDetailFootprint`). The phone presets leave both controls at zero. Frame cost has not been measured.

Cloud temporal stability phase 2 (#709, `post.cloudChromaClamp` and `post.cloudAdaptive`, both default on for levels that draw volumetric clouds on desktop and phone): `post.cloudChromaClamp` converts the existing depth-compatible 3x3 neighborhood in `CloudTemporal` to YCoCg (`src/fx/post/temporalColor.ts`, shared with `TAAUNode.ts`) so luminance and chroma clamp independently while opacity keeps its own bounds; it reuses the existing taps and targets with zero extra passes, textures, or VRAM. `post.cloudAdaptive` shortens the cloud march loop when terrain or the camera clips the visible stretch below one deck thickness (`cloudMarchStride`) and gathers samples toward entry (`cloudMarchFraction`, `gather >= 0.25`) using each interval's exact width, with zero extra passes or storage. Both keep identical beta and production defaults (#680).

Depth-aware cloud compositing (#737, `post.cloudBeforeTaau`) defaults on in cloud
and volumetric mist graphs with an RGBA16F scene. Opaque geometry and the sorted list through water,
including rivers and waterfalls, draw first. The post chain composites the
background's clouds, sky banks and volumetric mist before the later transparent
draws. Glass and force fields in that later list integrate clouds and mist only
as far as each fragment. Their blend still determines how much light and coverage
the surface contributes.

Temporal graphs borrow the next history write target. Single-sample graphs copy the
composited rectangle back into the scene color, keeping its depth and velocity.
Non-temporal graphs use one scratch color target. With native MSAA, the scratch
holds the premultiplied atmosphere layer and the renderer blends it onto the live
scene samples, preserving edge coverage. Debug views and other scene formats use
the original composite. The late Ride hull and contour use depth from the hull
target and draw on the camera side of the water surface.

The extra traversal, copy or multisample blend, and per-fragment atmosphere have
unmeasured GPU cost. At 2905 × 1873 the single-sample copy reads and writes an
estimated 83.02 MiB combined per frame before compression. Compare the earlier
near-clear Jet shot with the in-cloud Jet shot at matching camera and weather
settings. Check that the canopy still reads near the camera, cloud veils a
distant canopy, and the effect holds for Ride, Zorb and water spray.

A shed of the post effects keeps the level's anti-aliasing and render scale (issue #445, 8 December 2026; `antialiasFor` in `src/fx/post/gate.ts`). They used to go with the effects: a level drawing its scene at 0.75 of the canvas through the upscaler went, on the shed meant to relieve it, to the whole canvas with no anti-aliasing, 78% more pixels shaded. A shed never shades more scene pixels than the graph it sheds from. The shed graph is the one the covered shed preset describes, so it is prepared under cover.

Automatic level drops use the warmed paths on WebGPU and WebGL 2 (#408, 12 December 2026). The parked Jet Ride look is prepared in advance, and manual vehicle shading edits use the covered pipeline transition (#151, 12 December 2026).

Phone and tablet levels (`MOBILE_LEVELS`) and every row from the settings table above that `MOBILE_PRESET_OVERRIDES` changes for phones and tablets (rows not listed inherit the desktop preset table):

<!-- generated:mobileLevels (from MOBILE_LEVELS in src/core/quality.ts; do not edit, run: node tools/living-docs.mjs sync) -->
| Phone level | Start pixel ratio | Target fps | Particles | Shadows | Bots | Draw distance (m) | Detail scale | Post chain |
|---|---|---|---|---|---|---|---|---|
| 0 Minimal | 0.8 | 30 | 180 | 0 | 2 | 600 | 0.5 | base |
| 1 Low | 0.85 | 30 | 480 | 0 | 4 | 1000 | 0.65 | base |
| 2 Medium | 0.9 | 60 | 720 | 1 | 4 | 1200 | 0.75 | lite |
| 3 High | 1.25 | 60 | 1000 | 1 | 6 | 1600 | 0.8 | lite |
| 4 Cinematic | 1.25 | 60 | 1600 | 2 | 8 | 2200 | 0.9 | lite |
| 5 Ultra | 1.35 | 60 | 2400 | 2 | all | 2600 | 1 | full |
<!-- /generated:mobileLevels -->

<!-- generated:mobilePresets (from MOBILE_PRESET_OVERRIDES in src/core/quality.ts; do not edit, run: node tools/living-docs.mjs sync) -->
| Setting (phone override) | Minimal | Low | Medium | High | Cinematic | Ultra |
|---|---|---|---|---|---|---|
| `terrain.clipmapSpacing` | 4 | 4 | 2 | 2 | 2 | 0.5 |
| `terrain.lodRadius` | 32 | 32 | 32 | 32 | 48 | 80 |
| `terrain.lodMaxStep` | 0 | 0 | 64 | 64 | 32 | 16 |
| `terrain.microDisplacementScale` | 0 | 0 | 0 | 0 | 0 | 0.65 |
| `terrain.cliffGeologyDetail` | 0 | 0 | 0 | 1 | 2 | 2 |
| `gfx.shadowQuality` | 0 | 0 | 1 | 1 | 2 | 2 |
| `light.plantShadowReach` | 50 | 50 | 50 | 50 | 75 | 75 |
| `gfx.vehicleShading` | 0 | 0 | 2 | 2 | 2 | 3 |
| `vehicle.detailNear` | 25 | 25 | 35 | 50 | 70 | 90 |
| `lava.particleBudget` | 180 | 480 | 720 | 1000 | 1600 | 2400 |
| `water.seabedLife` | 0 | 0 | 0.25 | 0.35 | 0.55 | default |
| `fauna.range` | 0.35 | 0.45 | 0.6 | 0.8 | 1 | 1 |
| `fauna.residentNear` | 0 | 0 | 0 | 8 | 12 | 16 |
| `fauna.residentMid` | 10 | 14 | 20 | 30 | 42 | 55 |
| `water.rippleSize` | 64 | 64 | 64 | 96 | 128 | 128 |
| `post.shafts` | default | default | 0 | default | default | default |
| `sky.limbShafts` | 0 | 0 | 0 | 0 | default | default |
| `post.clouds` | 0 | 0 | 0 | 0 | default | default |
| `post.cloudScale` | 0.25 | 0.25 | 0.25 | 0.25 | 0.25 | 0.35 |
| `post.cloudSteps` | 12 | 12 | 12 | 12 | 12 | 16 |
| `post.cloudLightTaps` | 2 | 2 | 2 | 2 | 2 | 3 |
| `post.cloudShape` | 0 | 0 | 0 | 0 | 0 | 0 |
| `post.cloudHighRes` | false | false | false | false | false | default |
| `post.cloudSun` | 0 | 0 | 0 | 0 | 0 | 0 |
| `post.cloudGround` | 0 | 0 | 0 | 0 | 0 | 0 |
| `weather.cloudShadows` | 0 | 0 | 0 | 0 | default | default |
| `post.underwaterFocus` | 0 | 0 | 0 | 0 | default | default |
| `post.volumetricFog` | 0 | 0 | 0 | 0 | 0 | 0 |
| `post.froxelSlices` | 0 | 0 | 0 | 0 | 32 | 40 |
| `light.landShadow` | 0 | 0 | 0 | default | default | default |
| `sky.atmoRaySteps` | 4 | 4 | 4 | 6 | 8 | 10 |
| `sky.viewLut` | 1 | 1 | 1 | 1 | 0 | 0 |
| `sky.ionoLayers` | 0 | 0 | 3 | 4 | 6 | 8 |
| `sky.volcanicSteps` | 0 | 0 | 4 | 6 | 8 | 8 |
| `post.ao` | 0 | 0 | 0 | 0 | 0 | default |
| `post.contact` | 0 | 0 | 0 | 0 | 0 | default |
| `post.temporal` | false | false | false | false | false | true |
| `post.taauScale` | 0.65 | 0.7 | 0.75 | 0.85 | 0.85 | 0.9 |
<!-- /generated:mobilePresets -->

What each phone and tablet level draws where it starts (issue #1041, 24 December 2026). The scene is drawn small and upscaled to the canvas. A lower level never starts with more scene pixels than the one above it (`tests/core/phone-level-pixels-1041.test.ts`).

<!-- generated:phoneScene (from MOBILE_LEVELS and MOBILE_PRESET_OVERRIDES in src/core/quality.ts; do not edit, run: node tools/living-docs.mjs sync) -->
| Phone level | Canvas pixel ratio | Scene drawn at, each way | Scene pixels beside Medium |
|---|---|---|---|
| 0 Minimal | 0.8 | 0.65 | 0.59 |
| 1 Low | 0.85 | 0.7 | 0.78 |
| 2 Medium | 0.9 | 0.75 | 1.00 |
| 3 High | 1.25 | 0.85 | 2.48 |
| 4 Cinematic | 1.25 | 0.85 | 2.48 |
| 5 Ultra | 1.35 | 1 | 4.00 |
<!-- /generated:phoneScene -->

Minimal and Low draw no post effects, and the upscaler used to be tied to the effects, so both ignored their scale and drew the whole canvas. Measured on a Pixel 11 Pro in Chrome, river view, frame cap off, 24 December 2026, before the change: the scene pass took 16.0 ms at a chosen Low against 13.5 and 13.6 ms at Medium, and when Auto stepped from Low to Minimal it went from 11.1 and 11.2 ms up to 13.1 ms. After it, on the same phone the same day, two readings each: 11.1 and 11.0 ms at a chosen Low, 10.4 and 9.1 ms at a chosen Minimal, against 13.6 and 13.5 ms at Medium; Auto's own step from Low to Minimal went from 10.8 ms down to 9.4 and 9.2 ms. `post.upscaleAlone` turns the upscaler on for a level without effects: on at phone Minimal and Low, off on desktops. Phone Minimal therefore has the base post chain, where desktop Minimal has none. A drop for heat arrives at no more than the lower level's own starting pixel ratio.

Mobile Medium, High and Cinematic use 2 m spacing for the terrain grid around the camera (`terrain.clipmapSpacing` in `MOBILE_PRESET_OVERRIDES`, #1047 and #1573). High keeps a radius of 32 cells and a 64 m outer cell limit. Cinematic keeps 48 cells and a 32 m limit. Mobile Ultra and all desktop levels retain their own spacing.

Measured on the built change (issue #1047) on a Pixel 11 Pro in Chrome 158, 24 December 2026, one fixed Alpine view, frame cap off, GPU at its full 1286 MHz: GPU time a frame was 38.67 and 38.54 ms on beta v26.12.2406 at the 1 m spacing (one load, thermal status 1) against 35.13 ms at 2 m (three loads, thermal status 2), and triangles went from 336,434 to 322,610. The Pixel is not the reference phone: the Galaxy Z Fold8 has not been measured. The spacing is a uniform and a mesh scale, so the change builds no material. The owner, 24 December 2026: "Yes: 2 m grid only".

On every profile, a slow second that contains a shader build, or directly follows one, is no evidence for shedding (`GOVERNOR.buildEchoMs`, `GOVERNOR.buildExcuseMs`; #1835). At most 6 seconds in a row are excused, so a slow device eases later and never stays slow. On computers, a level picked by hand gives up its internal render scale before its post effects; an automatic level still fades the effects first.

On the phone and tablet profile (issue #445, 8 December 2026; `src/core/quality.ts`):

- The governor never sheds resolution below a pixel ratio of 0.8 (`MOBILE_RESOLUTION_FLOOR`), and Mobile Minimal starts there. Pixel ratios are in CSS pixels: the shared axis's floor of 0.6 is about a fifth of a phone panel each way. Below the floor a phone drops a level.
- On a phone or tablet the governor's highest ratio for a level is lowered so the render buffer stays within that level's megapixels (`MOBILE_RENDER_MEGAPIXELS`: 0.9 at Minimal, Low and Medium, 1.4 at High, 1.9 at Cinematic, 2.4 at Ultra), never below the floor. Ordinary phones sit under it at every rung; it bites on an unfolded foldable, where a Medium boost drew about 1.8 MP. A render resolution chosen by hand is not capped. Owner-approved 23 December 2026 (#810), after a Pixel 11 Pro measured 3.09 ms saved at a 0.75 render scale.
- While playing below High (Minimal, Low, Medium) interface glass keeps its dark translucent body and drops its blur (`gfx.glassBlur`, table above; `src/ui/hudFrost.ts`); High and above keep it, and the lobby keeps it at every level that allows frost. That covers both renderers of the glass: the stylesheets' `backdrop-filter`, and the glass drawn in the WebGPU frame on Android and for the Liquid style (`src/fx/post/GlassPost.ts`), whose two blur passes are not drawn while it is off. The switch is a uniform there, so a level change builds no shader and the blur fades over 240 ms. The owner, 23 December 2026 (#810): "re in-play hud blur - sounds like we should disable it on all layers below high", after the blur measured 1.84 ms on a Pixel 11 Pro.
- A level drop the governor takes on frame times gives back up to two rungs of resolution (`LEVEL_DROP_RESTORE`), never the post budget. When the lower level starts at the terrain radius already reduced under pressure, only output resolution can recover on the second step. On high-DPR manual resolution with post effects shed, recovery restores internal TAAU sharpness before re-enabling post effects; while warm, mobile levels hold reduced terrain radius and continue recovering sharpness and resolution toward base. A thermal drop and a drop the player asks for keep what was shed, as before.
- Under `MOBILE_RECOVERY`, 93% of frames must be on time for a window to count as headroom (95% on desktop). A borderline window reduces the accumulated time. A slow window clears it. A phone retries a resolution step after 6 s of headroom and waits at most four times that after repeated failures. A level climb keeps the shared rules.
- Mobile High draws no shafts in the planet's air (`sky.limbShafts`), and Mobile Medium draws no land shadows (`light.landShadow`) and no sun rays (`post.shafts`), so each level down sheds real work.
- Apart from the two Pixel 11 Pro measurements quoted above (#810), none of these has been measured on a phone. These phone rules left the desktop profile's ladder, timings and presets unchanged.

A graph that draws no effects (tier `base`: Low, and a shed) leaves out the four neighbour depth reads of the unified fog's silhouette test (issue #445). A silhouette against mist keeps a one-pixel line there.

Fog and cloud coupled (`post.cloudFogBridge`, a world setting, issue #438 stage 3, 8 December 2026; graduated to default 9 December 2026; `src/world/weather/fogBridge.ts`) adds no draw, pass, material, texture or sampler. The scene fog reads the fourth channel of the fog map it already samples, and skips that term when the setting is off. The two maps are re-coupled on the CPU only when one is rebuilt or the setting changes, never in steady play, and switching it builds no shader. With it on, the cloud march covers only the heights the world's weather map reaches (`columnExtremes` in `src/fx/post/cloudColumns.ts`), worked out once per map; the step count is unchanged. Its frame cost has not been measured.

The Mire's night glow (`water.mireNightGlow`, issue #402, 6 December 2026; graduated to default 9 December 2026) adds no mesh, pass, render target or texture. Its light is worked out in the underwater fog node that every material already evaluates (`src/world/water/underwater.ts`) and in the existing mote batch (`src/world/water/motes.ts`), behind one uniform (`mireGlowUniforms.strength` in `src/world/water/mireGlow.ts`): the code is in those shaders at every level, so the setting, a quality change, nightfall or a dive builds nothing. With the strength at 0 (any other world, daylight, out of water, Minimal and Low) a fragment pays two uniform branches. With it on, a submerged fragment adds two screen-space derivatives and about a dozen sines for the biofilm, and a fragment seen through the water adds six exponentials for the algal bands, the mist and underside terms, and a loop over the four nearest vents. Its frame cost has not been measured on a quiet machine or on the reference phone.

A base's night lighting (`bases.nightLights`, issue #542, 23 December 2026, `src/world/architecture/baseNight.ts`) adds no light source, mesh, draw, pass, render target, texture or material. Landing lights, the beacon and warm glass are emissive terms in the two shared base materials, behind one uniform, so the setting, a quality change or nightfall builds nothing. By day, with the setting at 0, and at Minimal a base fragment pays one uniform comparison. After dusk a solid fragment adds three smoothsteps, two sines, one cosine, one power and two square roots; a glass fragment adds one sine. The build-in sweep on a piece a player places (`build.arrival`, `src/world/architecture/baseArrival.ts`) is a branch of the same two materials: one comparison at rest, and for two and a half seconds on the one base being built, five smoothsteps and one square root. Neither has had its frame cost measured.

The world arch (`world.arch`, a world setting, issue #993, 25 December 2026, off by default on every channel; `src/world/arch/`). With it off nothing of it is built, drawn or requested, and the code of the ring and of the view through it is not downloaded: it is a file of its own, fetched when the setting comes on (`archSlot.ts`). With it on, the view of the next world is made only within `arch.farRange` (420 m) of the ring and while the opening is in sight. `arch.farView` sets how: painted at Minimal and Low and at every phone level, a small picture redrawn about ten times a second at Medium and High, and one redrawn every frame at Cinematic and Ultra. The painted form is laid in twelve pieces, one a frame, and its working picture (6 MB) is freed when it ends. No level below Cinematic redraws the next world every frame.

Measured on one desktop on 25 December 2026: an Apple M3 Ultra, headless Chrome 159, WebGPU, High, 1920 by 1080 at pixel ratio 1, Alpine looking into Desert from 25 m, 48 frames a case. This was a shared machine whose one-minute load rose from 2.7 to 30.3 on 32 cores during the run, and the frames of one case spread from 9.6 to 13.0 ms, so a difference under about half a millisecond is not a finding. These measurements predate the increase from 32,768 to 41,472 triangles in the finer ground around the far arch.

| Form of the view | GPU a frame | Against no opening | Its picture |
| --- | --- | --- | --- |
| No opening | 10.54 ms | | |
| Painted | 10.79 ms | +0.25 ms | 13.2 MB |
| Ten times a second (Medium and High) | 10.69 ms | +0.15 ms | 2.1 MB |
| Every frame (Cinematic and Ultra; measured at High) | 11.73 ms | +1.18 ms | 8.5 MB |

What a player downloads for it, from two production builds on 25 December 2026, beta v26.12.2507 and the same with the arch, gzip: with the setting off, 21 KB more at the start (2,913,541 to 2,934,736 bytes; the crossing's own code, the ring's place on the map and the settings). With it on, 64 KB more for the ring and the view, and 244 KB for the worker that built the next world, asked for when the view was first made. Since 28 December 2026 that work runs in the terrain worker the game has already fetched, with one small file more. A first load with and without an arch has not been timed.

The view of the next world also holds 6.0 MB of ground, shapes and tables, made in a worker in 477 ms. Desert has few trees. A wooded far world draws at most 2,600 plants in the same one draw: Alpine's public world has 580 in its picture, 38,737 triangles, and that has not been timed. Painting it anew when its sun has moved cost at most 0.49 ms of GPU in any one frame. Not measured: any phone, the ring's cost on a world's first load, and the crossing's length on a quiet machine. The setting stays off until a phone's first load has been measured with and without a ring.

The frame-rate cap, the render-scale axis and the thermal guard:

<!-- generated:axis (from src/core/quality.ts; do not edit, run: node tools/living-docs.mjs sync) -->
| Control | Phones and tablets | Desktops | In code |
|---|---|---|---|
| Frame-rate cap by default (Hz) | 60 | 60 | `defaultFrameCap`, `gfx.frameCap` |
| Frame-rate cap choices (Hz) | 30, 60, 90, display maximum | same | `FRAME_CAP_CHOICES` |
| Highest automatic render scale (pixel ratio) | 1.5 | 2 | `defaultMaxPixelRatio`, `gfx.maxPixelRatio` |
| Resolution axis (pixel ratios, richest first) | 2, 1.5, 1.25, 1, 0.85, 0.7, 0.6 | same | `RESOLUTION_LADDER` |
| Host thermal status that stops level climbs | 2 | not reported | `GOVERNOR.thermalHoldAt` |
| Host thermal status that drops a level | 3 | not reported | `GOVERNOR.thermalDropAt` |
<!-- /generated:axis -->

How the governor applies them:

- **The target is the slower of the level's target rate and the frame-rate cap**
  (`QualityGovernor.targetMs`; the cap also never asks for more than the display gives). Under
  a cap the frame rate shown, averaged and judged is the rate of world draws, not of animation
  frames (`v26.12.410`), so capped frames count as headroom, never as a slow device.
- **Behind the opaque galaxy the loop ticks about 30 times a second** (`COVERED_TICK_MS` in
  `src/core/renderOptions.ts`, `Game.coveredTickSkipped`), or at the cap when the cap is slower,
  once startup's three world draws are done. The world is simulated for the room in fewer,
  longer turns (physics catches up in fixed steps). The ordinary frame loop stops drawing
  the world; the idle lobby can still prepare retained vehicle and equipment looks. On
  the Fold8 the covered loop at 120 ticks a second held the main thread 40 to 50 per cent busy
  behind a lobby that drew at 30 (4 December 2026, `tools/lobby-timeline.mjs`).
- **The galaxy is drawn only while it can be seen.** Its last picture is the cloud over an entry. Once
  the shell has faded it out over the world, `Galaxy.restUnseen` stops its loop for the rest of the
  fall; `home()` or the next flight starts it again (#904). On a Pixel 11 Pro entering Alpine, the longest
  frame as the player gets the controls was 48, 51 and 64 ms with it, against 174 to 370 ms without
  (28 December 2026): the browser then destroys the lobby's graphics contexts without waiting for its frames.
- **Render resolution follows the player's setting** (6 December 2026, #412). On Auto, the
  governor starts at the level's pixel ratio and changes it with frame time and heat, up to
  the lower of native resolution and the maximum automatic render scale. A manual percentage
  fixes the ratio at that share of native across levels, reloads and thermal entry. Auto
  quality can still reduce effects, bot load and graphics level.
- **Returning to Auto on desktop** restores the current preset's starting resolution,
  effects and terrain radius. Manual native resolution can reduce internal TAAU scale to
  0.55, below Auto's minimum of 0.65. Auto discards the manual steps and their retry
  delays. With dynamic TAAU, Desktop High and above keep at least one output pixel per
  CSS pixel unless the display or an explicit ceiling limits the starting ratio (#1459).
- **Desktop recovery** takes 10 seconds of headroom per step after a slowdown. When a
  resolution increase fails and the ratio falls back to 1 or less below the preset,
  Auto waits at most 40 seconds of headroom to retry. A faster loading probe can coexist
  with steady 60 fps play. For steps within a level, Auto accepts a window whose fastest
  tenth matches 60 Hz, mean is within 2% of target and 95th percentile is within 10%.
- **Heat is heard before it is felt**, in the Mira app only. The app reports Android's thermal
  status (`src/core/thermal.ts`, `gfx.thermalGuard`, on by default); the governor stops level
  climbs at the hold status and drops a level at each step to the drop status and past it. A
  browser reports no thermal status, and there the governor works from frame times alone.
- **High-res distance shares the render-scale governor in the terrain preview.** Once post
  effects have eased, sustained slow draws shorten the radius one rung at a time before the
  governor lowers resolution. Both axes use the same frame windows, settling period and
  climb probation. With sustained headroom, the radius can climb one rung beyond its level's
  starting distance. When physics alone exceeds the target on most frames, shrinking terrain
  would leave that bottleneck in place. Dragging the distance slider pins the radius across
  reloads. Turning terrain Auto back on returns it to the governor.
- **A feature joins the levels through a parameter.** A level owns a setting through a row in
  `PRESET_TABLE`, one value per level, `D` where the level keeps the parameter's own default.
  The feature reads its parameter from the registry (`shared/params.ts`) and never asks the
  level number. Placement is by the kind of work a feature adds, and moving one is a one-line
  edit. A level never writes a world parameter.
- **Other vehicles draw in full detail only within `vehicle.detailNear` metres** (table above;
  `src/vehicles/skins/mergeStatic.ts`). For the sculpted Cyber (#450) and Omega (#451) truck
  meshes, the owner approved on 8 December 2026 a close LOD0 budget of 25,000 to 35,000
  triangles stepping down aggressively to ~2,500 triangles at LOD1 and ~500 triangles at LOD2,
  paired with real dark reflective automotive glass (no force-field hex shader).

## 4. Mesh density and levels of detail

Owner's decision, 4 December 2026: an object has a number of discrete levels of detail, and
the game switches between them per object by proximity and graphics level. Do not make one
mesh and thin it by graphics level. Other vehicles use the detail distance in section 3.

The Glacial cave village (#1858) batches the lodges and lamps into three draws at each distance.
Both hearths share one draw each for stones, wisps and reflected light. The coats and walls take
light from the nearer fire and a diffuse lantern fill without adding scene lights. Frame cost
has not been measured.

The Glacial Solstice Drum (#1597) follows the resident distance settings. The near and
middle shapes draw the hide, stand and frost together, with a second draw for the striker.
The far shape draws once. All three use the camp contact map and procedural paint.
The middle shape keeps the painted sun and frost because phone Medium skips the near shape.

**A change of level is a transition, never a swap (owner, 24 December 2026, #1015).** The owner
adopted these rules for everything in the game that changes shape, material or presence with
distance: plants, vehicles, creatures, structures, terrain and effects.

- **One mechanism.** A kind registers its levels with `registerLodKind` in
  `src/world/lod/lodTransitions.ts` and asks a `LodField` for them. A kind that switches levels
  in private code departs from this standard.
- **An object's level comes from its own size on screen.** That is its distance, its size and
  the camera's zoom. Never use a count of what else is in view, a nearest first list, or a
  triangle allowance shared with its neighbours. Hold the cost with the reaches.
- **A switch has a margin.** An object keeps its level until it is past the switch point by the
  margin below, so a camera rocking at that distance changes nothing.
- **Nothing changes in one frame.** Both levels are drawn while one hands over to the other, on
  a clock, so the change finishes even when the camera stops. Meshes hand over through
  complementary screen masks (`src/world/lod/lodFadeNode.ts`), where every pixel belongs to
  exactly one level. Terrain keeps its geometric morph. An object coming into view takes its
  level outright.
- **The mask goes to `maskNode`, never into opacity, and a leaf's cutout texture is read before
  any choice made per pixel.** A read inside a `select` or an `If` loses pixels that should stay,
  and the plant turns see-through part way through its change. Measured on an Alpine pine 30%
  through its change, on the phone page on an Apple desktop chip, 24 December 2026 (#1158): with
  the read inside the choice, half of those pixels were lost, with softened edges
  (`alphaToCoverage`) on or off. With the read outside the choice none were lost, and none with
  the mask in `maskNode`. That comparison has not been run on a phone. The mask in the opacity has a
  fault of its own where the picture has several samples a pixel, by default a desktop at Minimal:
  the softening takes the pattern for an edge at every pixel. A Tropic tree fern at Minimal
  (4 samples) turned see-through halfway through its change and stayed solid with the mask in
  `maskNode`; at Low (no samples) both stayed solid (desktop films, Apple M3 Ultra, 25 December
  2026, #1015).
- **The shadow is chosen apart from the drawn level.** The drawn level never casts it.
- **Edges thin out.** Where a kind ends with distance, its instances fade one by one across a
  band. No stand appears at a line.
- **Render scale never changes a level.** The governor lowering the resolution must not move a
  switch.
- **The graphics level moves the distances, never the mechanism.** Reaches scale with its detail
  share.
- **Solid kinds get no screen mask on phones by default** until a device run shows what it costs.
  A mask discards pixels, which gives up some of the hidden surface removal a phone's GPU does
  for free. Plants with leaf cutouts already discard. Each kind needs its own run.
- **Fire's lava stones were timed and stay without the mask on phones** (#1015, 26 December
  2026), because it bought nothing we could see. A stone changes shape when it is about 20 pixels
  across, and its two shapes share their points: in the phone view on an Apple chip, at noon, both
  looked the same even a few metres from the camera. Pixel 11 Pro, Chrome 159 with WebGPU, High held
  at render scale 1.25, heat status 1, standing with 234 small stones in view and none changing,
  four readings of 30 s each way: 10.68 to 10.88 ms of GPU time without the mask, 10.81 with it.
  Brought to one graphics clock, the medians differ by 0.15 ms. Driving was too short to settle a
  difference. Near stones filling the screen, other levels and other phones were not measured.
- **A new kind ships with its transition.** The change that adds it registers it and shows a
  clip of driving toward it at desktop and phone size.

How levels must match in shape and colour is in `docs/ART-STYLE.md`, section 1. Kinds that do
not meet these rules yet are tracked on #1015.

<!-- generated:lodTransition (from src/world/lod/lodTransitions.ts; do not edit, run: node tools/living-docs.mjs sync) -->
| Control | Default | Setting |
|---|---|---|
| Both levels drawn for | 0.4 s | `lod.fadeSeconds` |
| Margin past a switch point | 8% of its distance | `lod.hysteresis` |
<!-- /generated:lodTransition -->

Measured on a Pixel 11 Pro in Chrome with WebGPU at High, 24 December 2026, on a warm phone
(thermal status 1, 39.6 to 40.3 C), over the same 48 m slide through a Tropic grove (#1015). With
the fade a frame took 10.99 ms of GPU time (four readings, 10.88 to 11.14). With the fade off in
the same build it took 10.59 ms (two readings, 10.42 to 10.75). A script counted 0 sudden changes
with the fade and 6 without it, against 14 in v26.12.2313. The reference phone, a fast drive or
flight, Safari and WebGL 2 were not measured.

That run came before the fuller middle and far shapes of the Tropic trees. Counted, not timed, beside
220 trees of seed 751482 at High (24 December 2026), median and 95th percentile of the Tropic
triangles submitted: a phone 52,468 (67,696) with the earlier level rule and shapes, 38,228 (66,112)
now, because it changes shape closer in; desktop 146,712 (248,458) then, 199,766 (352,806) now.

Timed afterwards with those shapes, on the same phone (Pixel 11 Pro, Chrome 158, WebGPU, High, seed
751482, 24 December 2026, thermal status 1), four readings each: driving, 10.16 ms of GPU time a
frame in v26.12.2408 and 10.88 with the new Tropic trees and plant shadows (`3bc9e5420`); standing,
10.50 and 10.50. A second session with the fade off and on read 10.62 and 11.03 ms driving, 10.38 and
10.37 standing. So of the 0.7 ms while driving, about 0.4 is the fade and about 0.3 the rest; the
shares are rough. Every reading held 60 frames a second. Changes made after `3bc9e5420` have not been
timed on a phone, and the reference phone has not been timed at all.

**Creatures (owner approved, 24 December 2026, `#1065`; not yet enforced by a test).** An ordinary
creature has at most 12,000 triangles near on desktop and 5,000 near on a phone, 3,000 in the middle
version and 1,300 far. Some animals in the game are over this today and come inside it when each is
rebuilt. A creature the owner names as a hero may have up to 35,000 near, inside a scene budget
(`#1012`).

**Caustic shade (#1085, 29 December 2026).** Floating ice and the raised decks, roads and bridges of bases over water take the
caustics off the bed in their shade (`src/world/water/sunCover.ts`, `water.causticCover`, from Medium). It adds no texture to
any material: its 64 by 64 map is a corner of the cave sky access texture. A wet pixel with caustics on it
near something registered reads that map once; elsewhere it is one uniform test. The map is sent as a block,
never with the whole texture. Measured in headless Chrome on the Nexus Mac, main
thread per send, 24 December 2026: 0.018 ms on WebGPU and 0.003 ms on WebGL 2, against 0.79 ms and 0.19 ms
for the whole texture. Redrawing the map comes before that send, on the main thread, each time the camera crosses into
another 2 m cell. Where a floe can drift into range, a stationary view also redraws every quarter second
using the slab's current position, heading and outline. Beside Trade Wind Harbour's 58 pieces it takes 0.09 ms at the median, 0.15 ms at the 95th
percentile and 2.4 ms at worst over 2,500 redraws (Node on the Nexus Mac, an M3 Ultra busy with other jobs,
25 December 2026). On a Pixel 11 Pro (Chrome 159, WebGPU, Medium at 0.9 pixel ratio, build v26.12.2903, thermal status 0,
battery 34 to 35 C, 30 December 2026), with the lens under water beside the harbour, the GPU frame was 9.4 to
10.2 ms in four readings with the shade on and 9.7 to 11.1 ms in four with it off, one page, alternating: no
measurable cost. A 60 m run under water in four seconds redrew the map 38 times. Each send took 0.1 ms at the
median and 0.2 ms at worst, and no frame took longer than 16.8 ms. The road's shade itself lay outside that view.
The CPU time of a redraw before its send was not timed on the phone, nor was anything at its sustained clocks.

**Wake and splash caustics (#1473).** On desktop WebGPU at Cinematic and Ultra,
`water.wakeCaustics` projects the central 128 by 128 cells of the moving ripple field.
Both desktop presets have 256 cells across. The patch covers 64 m at Cinematic
and 128 m at Ultra. Ultra compensates for the wider
spacing of its height samples. Both limit displacement to 1.5 m per axis.
Two compute dispatches redistribute sunlight along rows and columns of one 32 KiB
buffer of packed half floats. Sleeping and unchanged fields need no dispatch.
The underwater shader reads the buffer before applying water and air. It adds no
texture, sampler or draw. The link switch `?wakeCaustics=0` disables the effect
and `?wakeCaustics=1` requests it within those same limits. Frame cost is unmeasured.

At night, moonlight uses the existing per-pixel wave calculation on submerged surfaces (#1819, 31 December 2026). The traced map, wake pass and solar shafts remain off. The shoreline tile no longer samples hull pressure or stores the two pressure history grids (#1820).

**Caustics from the water's optics (#1469, owner approved 27 December 2026).** Caustics are worked out from
the waves in two forms, and a device draws the one it can carry (`src/world/water/causticOptics.ts`).
Phones from Medium, a desktop at Medium, WebGL 2 and any device without a texture to spare use the
per-pixel form (`causticPatternWaves` in `src/world/water/underwater.ts`): seven waves, no texture, no
pass, and from Medium one step back along the ray (`water.causticRefine`). Low keeps the seven waves
without that step. Minimal draws none. A desktop at High and above on WebGPU draws the traced map
(`src/world/water/causticMap.ts`, `water.causticMap`): one pass a frame of a 288 by 288 grid, drawn
twice, into one 1536 by 768 half-float target with its smaller sizes, about 12.6 MB. A lit shader reads
that map as one sampled texture and no sampler, texel by texel, so the ground's 16 samplers of 16 are
untouched (#1262). A desktop asks its adapter for 18 sampled textures instead of 17, and the map is
compiled only where 18 were granted (`causticMapFits` in `src/core/textureBudget.ts`); a device granted
16 or 17 keeps every sun cascade it had and uses the per-pixel form. `?textures=16` therefore turns the
map off for a visit, and `?causticMap=0` and `?causticMap=1` hold it off or ask for it at every level. The choice between the forms is a uniform in shaders that hold both, so a change
of level builds nothing, and the map's own pipeline is built behind the entry cover. Held by
`tests/water/caustics-optics-1469.test.ts`. Frame cost has not been measured on any device.

After sunset, submerged surfaces use the existing per-pixel waves for moonlight (#1819, 31 December 2026).
The traced map, wake pass and solar shafts stay off. Night frame cost is unmeasured.

**Fire plants (#1502).** Leaf weight and warmth share a pair of floats in one vertex
buffer. With the fade between shapes this makes six buffers, leaving two for the
current and previous instance matrices at Cinematic and Ultra. The matrices need
those buffers once a batch exceeds 1,024 slots, including room for edits. Fire seed
11685 at 4,096 metres exceeds that limit even without the spare slots.

**Desktop Sierra pines (#1493).** The middle mesh stores the leaf weight in the fourth
component of the shoot displacement. Its five vertex buffers leave three of WebGPU's
eight for tint and the current and previous tree matrices at Cinematic and Ultra.
The shader widens the shoot before applying either matrix, so both frames share
the displacement without another four matrix columns. The test counts buffers and
vertex inputs with 1,000 and 1,025 trees allocated, on either side of the 64 KiB
uniform buffer limit, even with only two trees in view.

**Alpine redwoods (#1044, 24 December 2026).** Measured from the generated meshes at
unit scale. Each cell gives triangles / vertices. Near includes the middle mesh and
its extra detail. The game bakes the middle mesh for the distant picture. Only mature
trees have a separate light mesh before that picture takes over.

| Model and seed | Near | Middle | Light mesh |
|---|---:|---:|---:|
| Giant 18 | 6,139 / 7,941 | 5,010 / 6,225 | 484 / 778 |
| Giant 19 | 5,641 / 7,098 | 4,608 / 5,574 | 424 / 673 |
| Old 20 | 6,619 / 8,772 | 5,394 / 6,864 | 520 / 865 |
| Young 21 | 5,811 / 8,146 | 4,330 / 5,726 | None |

The ring stump (seed 29) draws 1,524 triangles and 1,309 vertices throughout
its mesh range. Its separate far model (468 triangles and 451 vertices) is
available in the lab. Fuller crowns keep the previous triangle counts but cover
more pixels. Pixel 11 Pro, Chrome, 25 December 2026, `tools/device-bench.mjs` alpine-grove,
Medium at render scale 0.9, heat status 0: 10.81 to 11.53 ms of graphics time in the
grove (`f33391309`, three blocks) against 11.08 to 11.86 on the open meadow at the same
place (`b3df2228d`, three blocks), a tie within the spread. High held at render scale
1.25, same phone, browser, scene and night, heat status 0, four blocks each in the order
before, after, after, before: 18.09 to 19.20 ms in the grove against 18.42 to 19.53 on the
open meadow, a tie within the spread. Both are over the 14 ms the graphics chip may take, at
49 to 53 frames a second. Triangles 444,000 against 320,000. On a warm phone (heat status 1),
after a minute of play that began at High with automatic quality on, the grove read about
1.6 ms above the meadow in both pairs, one reading each. Automatic quality had changed the
settings by then: the first pair ended at Medium, render scale 0.9 (14.35 against 12.78 ms),
the second at High, 0.85 in the grove and 1 on the meadow (15.07 against 13.43 ms). Warm
blocks at a held level are still to be measured. Night has not been measured.

**Terrain rings.** In the clipmap (`terrain.clipmap`, on by default), High-res distance controls the half-width of the
central grid around the camera. Its displayed reach is the ring radius times the selected
finest cell spacing. The grid snaps to the terrain physics lattice and blends into the next
ring before that outside edge. When the radius changes, the outgoing and incoming grids
first meet on the same surface. Ground effects sample that moving surface. Advanced LOD
also controls the width of this blend and the
largest permitted outer cell. Setting a cap extends the outer grid at its final spacing
to the world's wrap boundary. The two parameters' own defaults are a radius of 32 with no cap
(`terrain.lodRadius`, `terrain.lodMaxStep` in `shared/params.ts`); each level sets its own in
section 3.

The arrival pool and flash share a grid (#1472). Where the terrain grid is finer,
the light samples the intervening vertices and lifts the corners of the triangles that
would cut through a crest. It reuses those heights while the patch and terrain stay
fixed. Water and the beam still follow the surface at each refresh. In the fixed
part of the innermost ring, an exact vertex query evaluates only that vertex.
Frame cost on the reference phone has not been measured.

The orbital outline ease (#607) lowers relief on distant land toward the sphere in the
existing terrain draw. Static scenery and the terrain shadow ceiling follow the same
drawn height. Local ground and physics retain their own heights.

On Glacial (#1800) the sky, land and water shaders draw the rings and twilight
without another pass or texture. The sky projects ray derivatives onto the ring
plane and filters each radial wave at its local frequency. The ice sheet, lead
water, walls, shelves and floes share one coverage value based on flight clearance,
so the sheet closes before orbital lighting takes over. On phones the sheet
draws the distant ice and snow. The mobile water shader omits that graph even
in the leads, which close with the same mask (#1901). Above the mountains the
shaders sample a common field of pack ice. Orbital lighting uses the drawn
radius throughout the climb so the change in ground twilight cannot move the
limb. When clouds are active, two samples through the snow layer and one toward
the sun give the bands depth and a displaced shadow. The terrain draw uses its own
normals for the slopes. Light at the hearth follows its nearest wrapped position.
The CPU computes one pulse from the room clock per frame in orbit. A single
uniform controls the warmth and reach of the glow across surfaces.
The climb uses height above the surface radius and the flight clearance gate, so
the changing flight radius cannot reverse the blend. During that blend RTIN
keeps the horizon and screen error tests but skips the flat frustum bounds,
which can drop a visible ridge as the planet curves into view. Frame cost,
startup time and shipped bytes have yet to be measured.

<!-- generated:terrainRings (from shared/terrainLod.ts; do not edit, run: node tools/living-docs.mjs sync) -->
| Radius (cells) | Reach at 2 m spacing | Centre triangles | Triangles per surrounding ring |
|---:|---:|---:|---:|
| 32 | 64 m | 8192 | 6144 |
| 48 | 96 m | 18432 | 13824 |
| 64 | 128 m | 32768 | 24576 |
| 80 | 160 m | 51200 | 38400 |
| 96 | 192 m | 73728 | 55296 |
<!-- /generated:terrainRings -->

All rungs draw from a single position buffer and a single index buffer. On the M2 Max
checkout on 6 December 2026, the position array occupied 446,988 bytes (37,249 XYZ
vertices) and the 16-bit index array occupied 3,729,456 bytes, including indices for the
capped outer grid. Their combined GPU buffer payload is 4,176,444 bytes per clipmap, up
3,929,136 bytes from the fixed-radius buffers. JavaScript retains one typed-array copy.
Driver allocation overhead is implementation-dependent. The height and surface atlas
still costs 16 bytes per terrain cell, or 4 MiB on the 2 km, 512-cell-wide terrain.
The 2,048 m Cinematic world submits 204,800 terrain triangles at its beta preset, compared
with 45,056 at the shipped radius and spacing. At 4,096 m the same two configurations
submit 286,728 and 51,200. The measurements count the clipmap draw ranges, including the
clamped cells at the wrap boundary.

Grotto mushrooms bend in the existing instanced material at every level of detail. The
instance matrix supplies the tip direction and the existing vertex buffer carries the neck
height. A hit adds no vertex buffers, draw calls or material variants. With the spring
upgrade enabled, every drawn size uses the nearby spring system, including elders. The contact
profile is shared by plants of the same seed, formation and shape variant. Cap pieces use samples
from the finest drawn mesh (#625). Their convex faces are prepared with the world, and a sphere
check skips individual cap contact queries when the chassis is out of reach. Changing draw detail
leaves the contact profile in place. See `Grottos.ts` and `mushroomContact.ts` (#388, #625).

Cavern fill (#602) adds one vertex attribute to the existing cave rock geometry and uses its
existing draw. With the fill enabled, the game updates the direct-sun share for at most one
nearby cavern per frame, and measures again only after the sun has moved by a degree
(`Caverns.setSun`, `sunReach.ts`).

At a split cave mouth (#1364), one extra draw paints the first four to six metres
of stone with the hill material. It uses the same vertex layout and render state
as the outer lip. The stone draws over those triangles at the same depth and
blends the two lit colours. Neither the collision mesh nor the shadow gains triangles.

Cave planning (#1383) checks the distance to roads and the caldera before measuring
the exact footprint. A descent also checks changed ground for other hazards. If a route hits
a fixed obstacle or lacks rock overhead, raising its floor cannot save it. Excess rock can
still allow a shallower descent. The descent indexes fixed obstacles by grid square
and tests their exact radii nearby. The Alpine forest survey shares the first hillside
plan with the final cut before either pass alters the ground. Later sites stay separate.

During play, caverns prepare their far meshes with the world and build their near meshes and
colliders when the camera or a moving body approaches. Calls without a camera build eagerly
(`#151`, 13 December 2026; `Caverns.ts`).

Only the near rock casts directional shadows on desktop. The Yeti vault uses a
1.6 m mesh and ordinary caves use a 1 m mesh (#1857). If none is present at
entry or a quality change, a hidden triangle in the same rock material prepares
the sun depth graphs under cover. It has zero area and stays hidden during play (#1130).

The terrain worker builds the great hall (#1383) with the near cave and transfers its
stone, separate collision mesh and floor shading. The stone shares the dripstone draw.
On Medium the worker splits twelve spans on the curtain's broad face. The extra
384 triangles use the existing rock material and vertex layout.
At an ordinary landing outside the hall's reach there is no hall wait. On an arrival
near a hall the cover can wait up to two seconds alongside the existing settle step.
A late reply waits until the hall is out of sight or beyond 60 m and the vehicle is
clear before the columns and their collision appear together.

The spring refines the near rock before copying it to the collider. Both quality
profiles share the same floor. Splitting up to 1,100 edges adds up to 2,200 faces.
The pool, terraces, film and reflected lights share a further 1,300 triangles.
The pool uses 352 of these. In the Mire, up to 60 reflected lights use two each.

Cave mineral finds (#724, 15 December 2026; `caveFinds.ts`) replace the #662 shard scatter: two to
five finds a cave (`FINDS_PER_CAVE`), one draw a cave in one shared pipeline (`cave-finds`), built
with the cave's near detail. The pipeline is warmed with the cave materials through
`Caverns.precompileMeshes`, except on phones at Medium and below outside Glacial, where the entry
leaves it out unless the landing is within 280 m of a cave: that cave is in view during the fall, before
anything can be prepared in the background. With deferred shaders off, the covered sweep includes
`cavern-spring` wherever a pool exists. For a deferred pool or find, `Caverns.warmLate` asks for
it in the background after the landing: at once within 360 m of a cave, else after six seconds, and
again after a change of level or world (#1130, 27 December 2026).
Two discrete levels chosen by graphics level: LOD0 on desktop profiles, LOD1 on the mobile
profile. Measured on 40 caves of Alpine 373048, Volcanic 3, Desert 1, Archipelago 7 and
Moon 1 (15 December 2026, script count of generated geometry): 3,730 triangles a cave at LOD0
and 425 at LOD1 on average, against 10,566 for the shard scatter before; by family, a geode
2,990 / 224, a cluster 258 / 96 and a quartz seam 489 / 96. Volcano chambers on cold worlds bake no glow, and on hot
worlds the wall glow is limited to the ground near a magma pool; neither adds a draw.

**Vehicle shadows (#1015, 27 December 2026; `src/vehicles/shadowFade.ts`).** On a computer the shadow of another
player's vehicle dissolves over `lod.fadeSeconds` at the end of its reach, `vehicle.shadowFar`, and comes back the same
way. While it leaves, each texel of the shadow map keeps or drops the vehicle by the shared screen threshold. A whole
shadow uses the same shader, so none is built in play. On phones it still ends in one frame, because a mask on
a solid shape has not been timed in a phone's shadow maps. From High up on a computer a Buggy casts as far as
every other vehicle, where it stopped at 20 m; phones keep its 14 m. On a computer the longer reach costs too little
GPU time to tell from noise. With four Buggies 26 to 43 m away, the frame took 0.07 ms longer on average with their
shadows than without (95 percent range from 0.12 ms less to 0.26 ms more, on a frame of 5.7 ms). The shadows add 16
draws and about 70,600 triangles. Measured on 31 December 2026 at 2:00 AM PST on the Nexus Mac, an M3 Ultra with no
other job running: beta v26.12.3001, WebGPU, High, 1280 by 720, 16 blocks of 20 timed frames a side. No phone was
measured.

**Plant shadows (issue 1007, 24 December 2026; `light.plantShadowReach`; `src/world/terrain/plantShadows.ts`).** Plants do not
cast from the shapes that are drawn. Each plant kind that casts has one instanced caster on a layer only the
sun's shadow cameras draw, one draw a shape in each shadow map. A plant is given to the maps while it stands within the reach and
its shadow can land in view. The casters are built with the covered entry. Each kind keeps its shadows whole at least as far
as its drawn plants did: conifers 35, 58 or 82 m by shadow level, older Alpine patches and bank willows 50, 74 or
98 m, Tropic trees 90 m times the level's detail less 14, ferns 95 m, glacial plants 105 m (60 m on phones) and
desert plants 142 m (17 m on phones). The last quarter of the reach dissolves. A kind casts one
light shape at every distance, so no shadow changes shape as a player drives up: conifers their crown with each bent
foliage card laid flat, about 60 per cent of a fir's triangles; glacial plants every part of the mid shape at half the
steps, 29 to 44 per cent. Phones cast the far shape of glacial and desert plants, and no Tropic plants or ferns. Counted at six places a world, looking 24
ways (script count of what is handed to each shadow map, 24 December 2026), mean and most triangles:

| World | Device and level | Before | Now |
|---|---|---|---|
| Alpine | desktop High | 129,075 (256,484) | 106,103 (308,905) |
| Alpine | desktop Cinematic | 164,703 (330,003) | 116,763 (325,576) |
| Alpine | desktop Ultra | 201,734 (363,616) | 146,522 (358,148) |
| Alpine | phone Medium and High | 129,075 (256,484) | 58,022 (174,905) |
| Alpine | phone Cinematic and Ultra | 166,636 (330,003) | 91,408 (273,174) |
| Tropic | desktop Medium | 69,777 (124,542) | 51,202 (136,670) |
| Tropic | desktop High | 84,953 (172,882) | 67,961 (165,082) |
| Tropic | desktop Cinematic | 95,498 (183,336) | 75,983 (171,820) |
| Tropic | desktop Ultra | 95,498 (183,336) | 96,567 (185,240) |
| Glacial | desktop High | 114,686 (290,370) | 50,802 (169,806) |
| Glacial | phone, every level | 29,992 (47,354) | 14,301 (71,610) |
| Desert | desktop High | 52,731 (138,844) | 37,014 (94,672) |
| Desert | phone Medium and High | 17,651 (46,780) | 4,880 (10,232) |

The Tropic rows were counted before the middle shapes of its trees, which cast, were made fuller (#1015). Beside 123 trees
of seed 751482 at desktop High, looking six ways, that took a shadow map from 60,890 (176,256) to 84,848 (247,392).

The counts use a 62 degree picture 16 wide by 9 tall, so a phone's are for a phone held sideways, and a sun 0.861 high in
Alpine, 0.488 in Tropic and 0.4 elsewhere (the sine of its height). A lower sun reaches more trees: with it at 0.383
Alpine's High counts 119,709 (375,903), and at 0.116 Tropic's Ultra counts 106,529 (248,690). High reached 70 m until
the owner chose 90 m from matched pictures (24 December 2026), so that the long shadows of far trees under a low sun
are on the grass before a player arrives; Alpine's High counted 81,748 (251,027) at 70 m. The other worlds have no plants that cast. Phones on WebGPU draw no sun shadows
(`gateSunShadows`, `src/core/flashSwitches.ts`), so the phone rows apply to WebGL 2.

Measured on a Pixel 11 Pro (WebGL 2, Medium, one glacial view, 24 December 2026): 60.1 frames a second before and after,
and 31,784 fewer triangles a frame, the same as the count for that view. The same phone and view on WebGPU with the
shadows forced on (`?shadows=1`): GPU time a frame 11.14 ms before and 10.98 after at Medium, 12.73 and 12.78 at High,
inside the spread of one build. The phone stood upright; sideways, and other worlds, are not measured.

Measured on an Apple M2 Max (Chrome, WebGPU, 1280 by 720, four parked bots, four interleaved runs a build, load 4 to 13 on
12 cores, 24 December 2026), median GPU time a frame before and after: beside an Alpine wood at High 17.6 and 18.1 ms, and
17.2 with the reach set to 70 m; in a Tropic palm grove 15.6 and 15.9 ms at High (at 70 m), 16.9 and 16.6 at Ultra. A second set of
the before build gave 17.7, 16.2 and 17.4, so none of these is a measured change.

**Mars pebbles (issue 486 Phase 2, 9 December 2026; `terrain.marsPebbles`, graduated to default 9 December 2026; `src/world/terrain/MarsPebbles.ts`).** Two draws on Mars only: a near shape of 80
triangles for cells within 16 m and a far shape of 20 out to the reach; one geometry each blends
four shape targets per stone, and each draw reads 2 vertex buffers (one interleaved buffer for the
shape's eight vec3s and one instanced interleaved buffer for the stone's sixteen floats; WebGPU
allows 8, and one buffer an attribute made 12, which failed the pipeline). No collider. The near
draw casts into the existing shadow pass, its stones' contact shadow (one more draw a cascade, at
most 1,200 stones of 80 triangles, typically under 200); the far draw casts none. Both receive
shadows. The level's rows in
`PRESET_TABLE` set the reach, the share drawn and the most stones drawn: none at Minimal and Low,
then 30, 40, 50 and 60 m with budgets of 600, 1200, 2400 and 3600 stones on desktop; on mobile
none below Cinematic (40 m and 1200, Ultra 50 m and 2400). Instance buffers are allocated once
(1,200 near and 4,000 far stones, 64 bytes each) and only their written part is uploaded when the
camera's 8 m cell changes. Cells are planted on a budget of 0.6 ms a frame. Counted on the
canonical Mars world on the M2 Max checkout (CPU, 9 December 2026, after the stones were gathered
round Phase 1's rocks): 1 to 140 stones within 30 m of a point, 16 to 360 within 50 m, 40 to 400
within 60 m, 0 to 114 within the near 16 m; planting cost 0.013 ms a cell on average. The level
budgets are caps well above these. Frame cost has not been measured on any device.

The Mire's tidal stage (#1581, 29 December 2026) uses the coastal cave survey and the geckos' existing cast. The cast passes its steps to the stage so the score stays in the existing Mire request. A distant landing leaves the garden module and its geometry for the approach. The two levels of the stage use `fauna.range` and share two materials. The garden waits for both to warm out of sight. WebGPU uses 32-bit bone indices for both the stand-in and the shared coats so the first upload cannot change the next dancer's graph key. Mobile meshes use fewer sides on the same stems and crowns. The garden samples the drawn cave during preparation and writes reflected light into the existing glow channel on interior rock. Negative glow on mossy stone gives a cool reflection. The garden clears it on departure. Only the local faces under climbing dancers need to stay for foot placement. The spring shades fine currents per pixel within the translucent draw. The original five moss pools light the floor and the geckos share a coloured reflection from the ceiling. A direct Meet visit prepares the queued stage on the world render targets before the cover lifts. The moving silk, calcite and spring sort above the sea. The submerged ribbons write depth before the sea draws. Phone frame cost has not been measured.

## 5. Transparency

Particle contact (#2011) uses `src/fx/softDepth.ts` at every quality level, including Minimal and Low.
The materials share the opaque depth copy in `src/core/midPassCopy.ts` per render target and render ID.
No particle scene pass is added. The first reader can still trigger a copy and split a GPU pass.
Keep the WebKit and touch safety gate. Sand samples only this depth in the fragment shader.
Airborne spray also samples local water height at active vertices. Foam stays on the surface.
Check shader bindings, late builds and matched frame cost when adding a reader.

Glacial tyre spray and moving hover cushions (`src/vehicles/effects/snowSpray.ts`) share
the existing dust ring, its covered warmup and both water halves. Each contact emits at
most 12 samples per update. Overlapping samples cost fill and can displace older dust
sooner in a crowd. The existing birth size carries a sign bit for powder. Multi-octave
dust adds one procedural value noise sample for nearby snow, fading the detail out by
50 m. One shared uniform supplies exposure-adjusted sky fill and headlight bounce
for powder at dusk. Lamp bounce fades with particle age. Daylight skips both terms.
Glacial tyres sample local time once per moving vehicle to temper the powder tint
at dusk. Hover cushions keep their original tint.
The effect adds no texture, material, draw batch or pass. Frame cost on desktop
and phone has not been measured.

Blowing snow on Glacial and snowy Alpine ground (#1291, `weather.spindrift`) uses one
single-pass batch of ground strips and one instanced batch of ice crystals. Desktop High
and above draw up to 49 strips and 960 crystals. Mobile Medium and above draw up to
25 strips and 320 crystals. Lower presets skip both draws. Neither batch adds a terrain
texture or a render pass. At Glacial twilight the crystal vertices vary the size
and opacity of loose tufts and tint them by distance from the hearth. They reuse
the same instances and radial mask. Sustained phone cost has not been measured.
A strip checks snow and slope at all 15 of its points when it is laid (#1491). That adds
about 5 to 6 microseconds of CPU time a strip, timed in Node on a busy Nexus on
28 December 2026 and so only a guide. At 40 m/s desktop lays 62 strips a second and phones 43,
which works out to about 6 microseconds a frame on desktop at 60 frames a second, and under
0.1 ms in the frame that lays the most (14). The phone's share is worked out, not measured.
Over Glacial's frozen sea the same strips lie on the ice as low, short veils (#1505,
`weather.seaDrift`): three veils a strip on desktop and two on phones, with no new shader, texture,
pass or draw call. On a Pixel 11 Pro at Medium, in the driving view, the dearest one known, they add
about 0.15 to 0.2 ms of GPU time at equal clock (29 December 2026, commit `1b26ff4d0`, six blocks of
300 frames each way; single pairs ran from 0.3 ms less to 0.5 ms more). On an M3 Ultra at High and
1280 by 720 they add at most about 0.13 ms (29 December 2026, 30 sets, 95 percent range 0.00 to
0.16 ms), taken on the older commit `e65f29293`, which also drew the empty faces between veils.

Owner's decision, 3 December 2026 (`AGENTS.md`, water transparency and refraction draw order):
every transparent mesh in the world takes part in the water surface draw order. Register it
with `registerAcrossWater` (`src/world/water/acrossSurface.ts`) or split it with
`attachWaterHalf` (`src/world/water/sideOfSurface.ts`).
`tests/water/underwater-fx-refraction.test.ts` blocks a release on this.

See-through vehicle parts the showroom dresses on their own (canopies, glass, glows; issue #507,
9 December 2026) are split this way with `attachFollowingWaterHalf`: the beyond-water half wears
the part's own material, read live, so no second material or pipeline exists, and it is culled
while the part and the camera are both clearly on one side of the sea. One more draw per part
only near the water. Each fragment pays the half weight (the sea's swell, skipped outside its
band). `tests/water/canopy-waterline.test.ts` holds this. Not measured on any device.

Vehicle headlight fades and underwater range changes reuse the local spotlights and the
shared cone, glare and ground-pool batches. Switching the lamps or crossing the surface
must keep the same lights and materials in the scene, with no extra shadow map or render
pass (issues #398 and #399, 6 December 2026).

Rey's rebreather (#1849) uses one merged opaque mesh at close range. Breath puffs use the existing underwater bubble batch, which registers below the water surface and warms under cover.

Rey shares one forward walker ray between his spotlight and fallback pool when it is
dark and he is clear of climbing contact (#2015). Daylight and climbing skip the ray.
The lens uses the existing material. Frame cost has not been measured.

Headlights in a cave (#1227, 25 December 2026; `src/vehicles/effects/pools.ts`,
`src/world/terrain/caves/lampCave.ts`): where the level draws a ground pool in place of real
lamps, the pool in a cave lies on the cave's floor, in the same mesh, material and draw as every
other pool. A mouth takes two, one on the hill and one on the floor. On a Pixel 11 Pro in
Chrome 159, parked 23 m inside a tunnel on Archipelago 8526 at night, switching the pool on added
0.18 ms of GPU time a frame at Medium and 0.04 ms at High. Both are inside the noise: the same switch
does nothing on the build before it (v26.12.2509) and read from 0.10 ms less to 0.26 ms more. The whole
frame went from 9.57 to 9.66 ms at Medium and from 10.82 to 10.88 ms at High.

Those figures are for the floor pool as v26.12.2510 shipped it, under the player's own buggy. Since
#1254 (26 December 2026) the player's own beam lights cave rock in the rock's shader instead
(`src/world/terrain/caves/caveHeadlight.ts`), and only other vehicles still lay this floor pool.
The phone cost of that shader light is not measured. Neither are a cave's mouth, driving through,
Low, or any other phone.

Where the scene depth copy is disabled, each visible headlight cone fragment near the ground fades against the terrain height field (#1684). The cone uses one filtered read from the existing water bed map and two floats per lamp for tunnel floor heights. No new pass or depth copy. Frame cost is unmeasured.

## 6. Shaders, materials and assets

Mire manatees and golden trout (#1790) each share two generated RGBA8 textures across the family and its levels of detail. The pigment and tangent normals add two filtered samplers to each coat. At construction, mobile and desktop through Medium use 256 by 128 pixels. Desktop with `fauna.detail` enabled uses 512 by 256. Including mip levels, a pair takes 349,528 or 1,398,104 bytes before driver padding. The coat releases both on disposal. Reference phone frame cost has not been measured.

Terrain and cave rock (#1647, 30 December 2026). The terrain fragment shares Alpine scree masks and Mars ripple fields across colour, roughness and relief. Overlapping cave roofs share a single lookup of the native ground triangle. The old guard already limited execution to one triangle per pixel. Sharing the code removes two copies of the three height loads from the program. Glacial caves keep their ice shading under a separate material key. On the Pixel 11 Pro (30 December 2026, Medium, two pairs of cold link visits) the ground built in 6.93 instead of 7.40 s on Alpine 373048 and the world showed 0.50 and 0.08 s sooner. Mire 562949 changed by +0.01 and -0.09 s.

Phone Medium batches nearby vehicle shadows in one draw when both sun maps and contact shadows are off. Each footprint uses 49 vertices and 84 triangles with the same material as creature footprints. Each tyre in contact adds nine vertices and eight triangles within 40 m. Night and enclosed ground suppress the patch. A grounded vehicle can reuse dry rim heights for up to seven more frames while every probe stays within 1 mm per axis of its sample. Above the highest sea crest and clear of inland water, the patch skips liquid queries. In the fixed part of a refined ground ring without microrelief, it reuses drawn vertex heights and interpolates each moving rim point on its current triangle. The six rim samples estimate road curvature. The body clears a rounded crest while tyre contacts stay on their own planes. On fixed sea ice the wheel plane takes precedence over the seabed. Wheel contacts update every frame. Moving ice, a change in sea level or a terrain edit invalidates the samples. With eight moving vehicles the Pixel 11 Pro measured 0.127 ms of processor time a frame on v26.12.3001, before the skipped liquid queries and the reused vertices. This revision is unmeasured there. On the test computer at 4 times throttle it takes 48 percent less.

The `vehicle.wetBounce` setting, on by default, uses per-vehicle values on shared materials. Water contact supplies the wet line, and the local terrain palette supplies the reflected ground colour. Neither needs a texture lookup in the vehicle shader. Dry vehicles skip the wetness calculations. Ground bounce can still colour a dry underbody close to the ground. The frame-time delta has not been measured (issue #443, 8 December 2026).

Showroom shaders have a budget of 15 user-defined fragment input locations across all four shading tiers. Double-sided materials also use `front_facing`, which counts toward the WebGPU limit of 16 on the tested device. An extra varying on the Buggy's stators exceeded that limit at tiers 2 and 3 during the stock desktop probe (8 December 2026, #443).

- **Nothing is built in view.** On WebGPU and WebGL 2, `tools/gl-error-probe.mjs` follows
  native shader, program and pipeline creation and Three's graph and pipeline requests from
  the 26 second entry dwell through play, a quality change down and back up, four bots
  arriving and a vehicle switch. Keep synchronous builds under opaque cover.
  After reveal, only an undrawn object excluded from the live scene may warm asynchronously
  (#1130, #1477, 28 December 2026). Keep it hidden or detached until compilation succeeds.
  Turning the camera must never expose it. The probe checks actual renderer submissions,
  including draws that use a pending pipeline on another mesh. A name, distance or visibility
  flag alone proves nothing. A hidden graph can reuse the exact pipeline of a proven
  async request if it creates no new native shader or program. The probe follows that
  promise even if another mesh requests the pipeline after the graph lookup.
  The owner must stay hidden and no wearer may draw that pipeline from lookup
  through completion. Both distant scenery and covered visits wait for shared
  pipelines before notifying their owners. The probe logs both ends of each late build, including requests made
  under cover that finish in view. The entry hands deferred shaders to
  `LateShaderList`. For a covered draw, `leaveMeshes` must return the same hidden
  mesh with its path closed again. For `leaveHeld`, the render object that asks
  must already have been excluded at handoff. The probe follows each part
  through the queue, matches its pipeline and promise list at dispatch and
  checks exclusion again through completion. A missing hook invalidates the run.
  The probe reports `graph_only` when Three builds a node graph, returns the
  exact ready pipeline and makes no new GPU request. The same visibility,
  draw, async origin and frame checks still apply.
  In play, finish one late build and present two frames before starting the next
  held request or hidden graph. Pressed gear can still start immediately. Covered
  preparation keeps its own schedule (#1130).
  Allow at most one skipped 60 Hz refresh per spaced item. Each frame from one before
  the request through one after completion must take at most 36 ms. Count an interval
  over 25 ms as a skip. Two skips in one span fail even when separated. Consecutive
  skips fail even across spans. Each record lists the intervals, their maximum and
  the skip count (`over25`). The landing frame counts if it falls
  inside a span. Otherwise its duration is informational.
  WebGL checks errors after every call, then repeats the route without per-call polling
  to measure time. Fewer late builds or undrawn async pipelines on the timing pass leave
  timing unmeasured. If the one minute load exceeds the core count before or after a timing
  run with late builds, the probe requires a quiet rerun. Zero late builds need no timing
  sample. Build and error checks apply on every pass.
  The production tier then runs it once more at Ultra on WebGPU,
  dropping the post effects and bringing them back as automatic quality does on a slow machine, and
  once more at Desktop Cinematic on a trip of its own. The hovercraft waits in Glacial
  for 26 seconds before returning to the lobby and driving in Tropic for 30 seconds.
  The report includes both worlds. Set `MIRA_PROBE_SECOND_SEED` to replay the Tropic seed.
  Desktop Cinematic and Ultra include distant scenery and parked vehicles in covered
  preparation by default. Phones retain the spaced queue. Tropic prepares the actual
  canopy and lagoon batches at each level of detail because instance capacity affects
  the vertex shader (#1851). Both trips report builds without failing the release (`#915`,
  23 December 2026; the second world `#1090`, 24 December 2026). The trip has a page of its
  own because a second world at the end of the longer run found nothing on v26.12.2405, where
  this one found 12 builds in one run and 15 in another (Nexus, headless Chrome, 24 December
  2026). A last run enters as a phone with Auto on, forces each step Auto can take in play across
  a level edge and back, and reports the same way (`#961`, 23 December 2026). With
  `gfx.lobbyVehiclePreload` enabled
  on a driver with parallel pipeline compilation, the idle galaxy prepares the available
  player vehicles, bot reserve looks, Zorb shields and gear one cold mesh per available
  frame, then confirms the complete look.
  With the setting off or parallel compilation unavailable, they prepare under entry cover. A
  planet tap cancels pending slices. Covered entry finishes unconfirmed looks on the
  destination's actual rendering layout. Since 9 December 2026 (`src/vehicles/swap.ts`),
  covered entry warms only default shader-covering config 0 per vehicle kind (plus the
  player's active non-zero config), because
  alternate in-game builds reuse config 0's exact shaders and materials. For wheel seating
  (#592), covered entry also prepares the alternate tyres' contact hulls from the wheel
  meshes alone. Full-detail seating uses those hulls in place of a whole-tyre vertex scan.
  Independent player
  vehicles, bot models, gear
  registrations and shield materials share a covered draw. Entry waits for all
  Zorb shield variants because wildlife contact can trigger a pulse immediately.
  A change of gear or detail on
  the same model gets a separate draw. Each look's own material must submit before its
  preparation can be reused. Covered models use the retained scene target and its
  normals and depth prepass where present. Ordinary covered world
  draws prepare scenery and screen-space effects. When Auto can reduce the post budget
  within the current level, the first bot pose on that target includes the world, gear
  and arrival effects. Later poses submit only the vehicles on that target. Pinning the
  level still permits this post change. Manual level changes use the settings veil
  (`src/core/Game.ts`, issue #408, 7 December 2026).
- **An instanced mesh with more than 8 vertex buffers is drawn once under the cover, an empty
  one too.** three (0.187.0, `Instance.js`, `canReferenceInstanceData`) shares one shader graph
  between instanced meshes only while the geometry's attributes and the instance matrix fit in
  8 vertex buffers. Past that it builds a graph for each mesh, for the picture and for each sun
  cascade. The Alpine cliff shell has 9 with the instance matrix, so each of its four distance
  batches has graphs of its own, and a batch with no instance is not drawn. Every such batch is
  listed for the covered draw and given one piece when empty (`prepareCoveredDraw` in
  `src/world/terrain/TerrainOutcroppings.ts`; held by `tests/world/outcrop-covered-1045.test.ts`).
  Source: the production probe of v26.12.2400 on WebGPU, which saw the farthest batch build three
  graphs at the vehicle switch (`#1045`, 24 December 2026).
- Covered entry allows 15 seconds without progress. It prepares nearby player and bot
  vehicles and their equipment first, followed by the current world and its arrival effects.
  Distant vehicle models and alternate quality settings follow. The budget after nearby
  vehicles is 45 seconds on WebGPU and 90 seconds on WebGL 2.
  The game checks the deadline when the driver returns. WebGL finishes the RTT, TAAU
  resolve, GTAO, SSS and SSGI links before a target change can delete their programs
  (`src/core/Game.ts`, `src/core/coveredPipelines.ts`).
- **Auto raises the graphics level only behind an entry into another world (the coordinator, 25 December
  2026, `#932`; `Game.takeEntryClimb`).** A level needs the whole world prepared, which that entry does
  already. It still costs the player about 5 s more from Medium to High (14.6 s against 9.2 s) and 4 s more
  from High to Cinematic (14.5 s against 10.7 s), once for each level: Nexus, headless Chrome, WebGPU,
  shaders new to the machine, two runs each at load 31 to 43 on 32 cores, 25 December 2026. Nothing climbs
  in the lobby, on a flight or on a return to the world just left, which is given back at the level it was
  left at. WebGL 2 does not climb there: Low to Medium took 35.3 and 36.4 s against 27.4 s (same machine and
  day, load 28 to 36). Phones and tablets do not until one has been measured. In
  play Auto only goes back up to a level it has just dropped from (`canClimbVisible`). Held by
  `tests/core/galaxy-draw-hold.test.ts`.
- **A visit after an automatic drop starts one level higher (25 December 2026, `#1226`;
  `QualityController`).** Auto saves a level it dropped to, so on a phone, a tablet or WebGL 2, where
  nothing else raises the level, one hot visit lowered every later one. The next visit starts one above that
  level, never above the device's normal start (Medium on a phone or tablet). A level the player chose and
  one held with Auto off stay. The higher level is saved only once a world has loaded at it, and a level whose
  load did not finish is remembered and not tried again until the player chooses it. A save from before this
  is raised once too: a device whose level a crash had lowered can crash once more. A device that is always
  too slow drops once more in each visit, in view. Held by `tests/core/quality-levels.test.ts`.
- **An entry in the dark prepares shadows too (24 December 2026, `#1046`).** The game draws no sun
  shadow maps while the sun is down (`#808`). Every draw made only to prepare shaders (the covered
  entry, a quality change behind its veil) draws them anyway at zero strength, so no
  caster's shadow shader is left to build in play when the light returns (`Game.preparingDraws`,
  `src/world/Environment.ts`, held by `tests/sky/night-lighting-pacing-808.test.ts`).
- **Planet selection (owner, 6 December 2026, issue #406).** The galaxy camera has the
  screen through its flight to the selected planet. Keep the game canvas hidden and its
  loop throttled during that flight. Apply the destination world, join its room and warm its
  graphics once the cloud covers the view. Keep that cover through preparation.
- **Game and laboratory vehicle geometry.** Cyber Standard loads a sculpted shell, cabin and wheel kit
  under cover. The other Cyber builds use generated geometry (#610, #611, #616, #617). Omega loads
  its body and cabin from model files and generates its running gear and distant shapes (#783).
  Laboratory Tracks selection generates the shared mechanical pod on demand (#621). Earlier authored
  GLBs are archived in `tools/models/`. The runtime asset gate accepts only the model files listed
  next, and `tests/vehicles2/retired-kinds.test.ts` keeps model files out of `public/`.
- **Approved model files (#1025, #1833).** Omega and Cyber have approval by name. The five Omega GLBs
  and Cyber Standard ship. The Cyber Studio export stays outside the build. Load Meshopt
  and geometry on demand under cover, never on first load or in the lobby. Keep the discrete
  triangle and draw limits even when a file fits the byte limits. A higher limit needs the owner's
  approval with reasons first. The game requests the shared Omega file and one body
  when it builds an Omega (`src/vehicles/omega/stockBase.ts`). Entry preparation covers the standard
  body and the body of every truck already in the room, waiting up to 8 seconds
  (`src/vehicles/unseenBody.ts`). A Behemoth or Leviathan first met later is fetched in play, and its
  body mounts only while the truck cannot be seen (`Vehicle.whenUnseen`,
  `tests/vehicles2/unseen-body-mount-1025.test.ts`): a player who changes truck keeps the one they have
  until the new one is whole. Your own switch waits as long as the file takes. In your view of the room,
  another player's old truck gives way after at most 8 seconds, to the new truck's generated build (#1092,
  `tests/net/keep-truck-until-body-1092.test.ts`). Someone who has just arrived is not drawn until their
  truck's body is ready, for at most the same 8 seconds. One setting holds that limit for all three waits
  (`vehicles.bodyWait`).
  Measured on a Pixel 11 Pro in Chrome, Alpine, Medium with Auto, 24 December 2026: around the player's
  own first switch the longest frame was 50 to 63 ms, against 39 to 49 ms when the body mounted in view,
  and no shader or pipeline was built (`b35fa2175` against `f68fc3fda`, results on #1025).
  On the same phone, entering a room that already held a Behemoth, its body was mounted 7.6 to 8.6
  seconds before the cover lifted, on two entries with each build (`b35fa2175` and `ad3543780`), so no
  box build was in view.

  | File, before its content hash | Size | Source |
  |---|---:|---|
  | `assets/vehicles/cyber-base.glb` | 183.3 KiB | #1834 |
  | `assets/vehicles/omega-base.glb` | 126.9 KiB | #783 |
  | `assets/vehicles/omega-standard.glb` | 88.7 KiB | #783 |
  | `assets/vehicles/omega-leviathan.glb` | 87.2 KiB | #783 |
  | `assets/vehicles/omega-behemoth.glb` | 86.9 KiB | #783 |
  | `assets/vehicles/omega-tracks.glb` | 86.3 KiB | #783 |

  The owner approved them on 19 December 2026 (#783). Alpine cliffs are generated (#807). Their unused
  model kit, four GLBs and a texture, 617,811 bytes, no longer ships (#957).

  With `vehicles.newTrucks` enabled, guests can select Cyber and Omega and see them in shared rooms.
  Rey is not open to every player yet.
- **Everything adjustable is on the parameter registry** (`shared/params.ts`). Owner's
  decision (`AGENTS.md`, how the owner wants things built).
- **PowerVR Tensor G5 mobile shader and culling rules (13 December 2026, `#445`, `#151`):**
  - Mobile water uses a unified ~43 KB compile-time `f16` `MeshBasicNodeMaterial` tier
    (`src/world/water/mobileSea.ts`) across `'sea'`, `'river'`, and `'still'` modes instead of
    the ~126 KB desktop `MeshStandardNodeMaterial`. Keep existing `If(...)` CFG boundaries in
    `src/world/water/surface.ts` intact so PowerVR LLVM does not hit a register-chunk occupancy
    cliff (`tests/water/mobile-sea-tier.test.ts`).
  - Underwater cameras keep frustum culling enabled, cap underwater draw distance to Beer-Lambert
    extinction from `water.clarity`, halve mobile kelp full-detail reach, and disable mobile CSM
    `receiveShadow` on swaying seabed flora, benthic reefs, and hydrothermal chimneys
    (`SeabedLife.ts`, `BenthicReef.ts`, `thermalVents.ts`; held by `tests/world/seabed-life.test.ts`
    and `tests/world/benthic.test.ts`).
  - On 120 Hz Android displays, `FramePacer` uses integer vsync-divider pacing driven by rAF
    timestamps (`src/core/Game.ts`), `MiraNative.thermalHeadroom` caches finite readings for 11 s
    to stay clear of Android's 10 s OS rate limit (`src/core/thermal.ts`), and High Auto recovers
    render sharpness once frame headroom returns (`src/core/quality.ts`).
- **Zero-stall Auto downgrade latches (13 December 2026, `#408`):** WebGPU base post stays in
  `LinearSRGBColorSpace` and single-sample (`samples: 0`), headlights stay attached once enabled
  in a session (zeroing intensity when muted), and uncovered Auto drops preserve compiled CSM
  cascade counts and already-warmed `gfx.vehicleShading` tiers (`PostChain.ts`, `Environment.ts`,
  `quality.ts`, `vehicles/effects/index.ts`; WebGL 2 covered builds down to 25; held by
  `tests/core/auto-drop-zero-stall.test.ts`).
- **One lit shader per scene, effects on or off (23 December 2026, `#882`):** the screen-space
  inputs a lit material reads (occlusion, contact shadow, and Ultra's indirect light) come through
  shared textures that stay bound to a blank when the effects are dropped. A lit shader never holds
  the pass that makes them, because three discards the shader when that pass goes
  (`PostChain.ts`; held by `tests/core/post-chain.test.ts`). Glass that carries the clouds in its
  own shader does need two, so each is drawn under its own pass id and both are kept
  (`CloudBackdrop.ts`, `#911`; held by `tests/fx/cloud-foreground.test.ts`).
- **Cold-entry pipeline hygiene (13 December 2026, `#151`):** the playable fleet keeps zero
  opaque `DoubleSide` showroom materials (closed `FrontSide` shells on `GeckoDriver` cape and
  `NextJet` petals), unifies `tyre4`, pools additive
  and unfogged `ParticleBatch` `SpriteNodeMaterial`s (`ParticleBatch.ts`, `sprites.ts`), gates
  non-admin entry warming on `isVehicleSelectable`, warms the `preTarget` post graph on an empty
  scene, and dispatches primary visible world then near fleet ahead of hidden secondary FX so Dawn
  compiles the tail in parallel (`0` late Ride or swap pipelines, `< 5 s` cool `entryPrecompileMs`
  on Pixel 11 Pro).
  Under cover only the selectable trucks start during the room join. After the priority
  draws the other parked vehicles can take shape between world draws. Fleet staging fills
  any gaps and still waits for the bodies before submitting the parked poses (#1647).
  Wave 14 binds the showroom environment before its first draw and opts selected effects,
  underwater meshes and vehicle materials into a lighter
  air path. Horizon terrain, caves, monuments and Space Bases retain the full fog evaluation.
  Cave rock rebuilds for the active biome, while persistent ground helpers retain all biome paths
  (#151, 13 December 2026).
- **Ride hull fade (#653, 13 December 2026):** At full opacity the hull stays in the world pass.
  During a fade, the local hull uses its existing opaque materials in a separate colour and depth
  target. `rideHullOverlay.ts` composites that layer once and reads the hull mask to trace its outer
  contour. This replaces the mesh wireframe draw. The reference phone cost has not been measured.

## 7. Bytes shipped and the first frame

Owner's decision, 14 November 2026 (`AGENTS.md`, generate it, do not ship it): a thing that can
be generated at run time is generated, because a shader or a few numbers arrive in the first
bundle and a bitmap is a separate request and megabytes on a phone. What the build enforces:

- **The startup set is counted** (`tools/boot-bytes.mjs`): the document, the entry script and
  every chunk it imports statically with their CSS. The total is written
  into the page for the loading bar, and the build fails if the emitted files do not add up to
  it. The physics WebAssembly, dynamically imported chunks, worklets and workers are outside it
  and load behind the lobby.
- **DDGI workers** (#1339) load only for the desktop WebGPU triangle tracing trial.
  Isolated pages use the parallel worker and other pages use the single worker. In a
  production build the Blob retry reuses the same compiled file for each worker.
- **The page and the terrain worker share one generator** (#1548, #1483, #993). Both import
  the same hashed terrain module, so the browser can reuse the download. Planets, Atmosphere,
  Space Bases and the ring's far view start separate worker instances. Only a laboratory request
  loads the extra passes from `assets/lab/`. Only a far view request loads `farWorldJob`.
  The tree preparation worker reads redwood dimensions without loading the forest survey or Three.js.
- **Third-party code is split under half a megabyte a file** (`vite.config.ts`, the `three`
  and `vendor` groups, `maxSize` 480,000 bytes), so the loading bar counts files as they
  finish. Group game code by which entries use it. Splitting circular imports by size caused
  initialization to run in the wrong order.
- **Few binary assets in ordinary play.** Today's exceptions are the six truck model files in
  section 6 and the biome ground packs (#762, #926): a world with a pack fetches one file on
  entry, at most 600 KiB on phones and 1.5 MiB on desktops, the lobby fetches none, and one pack
  is in graphics memory at a time. It is fetched from the tap on, alongside the ground's
  build, with its unpacker beside it; a page that goes straight into the world its address or its
  saved session names asks for both at the start, at low priority. Once the world is built and the
  room has answered, the cover waits at most 1 s more for it (`ENTRY_WAIT_MS`, `pbrTerrainPacks.ts`),
  then play starts with the same shader. Late photographs fade in over 1.5 s through one
  uniform and the existing texture binding (#1838). Alpine starts on stand-in colours. The other
  worlds keep their generated ground underneath. Failed requests retry after 2, 5, 15 and 30 s.
  A lava world's ground with its pack needs 18 textures in one shader on a computer and 16 on a
  phone or tablet, whose levels compile two sun cascades (`lavaPackTextures`,
  `src/core/textureBudget.ts`): a device that grants fewer keeps the generated ground there and
  fetches nothing. Every WebGPU device grants 16, so Fire on phones has no texture to spare. The About images load only after a deliberate About entry.
  What the five new packs cost on a Pixel 11 Pro (#926, 29 December 2026; Chrome, WebGPU, Medium at 0.9
  scale, 120 blocks of 6 s, with and without by turns inside one load, two loads a world). Graphics time
  added, as read / worked out at one graphics clock, which is the upper bound:

  | World | Facing its dearest wall | Ordinary view after landing | Graphics clock at the wall |
  |---|---|---|---|
  | Tropic | 0.72 / 1.38 ms | -0.13 / 0.02 ms | 7.6 percent faster |
  | Fire | 0.33 / 1.29 ms | 0.21 / 0.57 ms | 8.8 percent faster |
  | Mars | 0.28 / 1.05 ms | 0.43 / 0.93 ms | 6.6 percent faster |
  | Desert | 0.15 / 0.62 ms | 0.40 / 0.53 ms | 4.0 percent faster |
  | Mire | 0.17 / 0.43 ms | 0.10 / 0.24 ms | 2.7 percent faster |

  60 frames a second held everywhere (slowest block 59.94). A frame over 20 ms fell in 5 of 50 blocks with
  the photographs and in 14 of 70 without. The faster clock is the price in heat. Three walls lie between
  1.0 and 1.5 ms at one clock; they were accepted by decision, not by the 1.0 ms limit. One phone was
  measured, and it says nothing about a weaker one.

No byte or first-frame budget is set beyond these. `tools/startup-profile.mjs` measures where
the time to the first frame goes (cold runs, empty cache, optional CPU and network throttling):
on a lobby URL (without `?autoplay`) it measures time to the lobby's first galaxy frame
(`firstLobbyFrameMs`) after the boot veil finishes loading; on an in-world URL (`?autoplay=1`, or
`--mode world`) it measures time to the game world's first rendered frame (`firstDrawSubmittedMs`).

**The first world draw requests its pipelines, it does not build them in line.** The first
startup frame behind the opaque galaxy goes through `CoveredPipelines` in discovery
(`Game.requestStartupPipelines`), the entry warm-up's path: every pipeline is requested with
`createRenderPipelineAsync`, built by the browser beside its GPU thread and in parallel while the
galaxy keeps drawing, and the three startup draws follow once they are built. Measured reason:
on the Fold8 at High the synchronous build of 165 draws' pipelines held the GPU process 22 s
(startup phase "frame 1 render end to GPU work done"), during which it presented nothing and the
lobby stood frozen for about 16 s after it appeared (4 December 2026, `window.miraStartup`).
The WebGL 2 path has no asynchronous request and draws as before.

The desktop inspector prepares its controls off screen during the pipeline wait.
The HUD entrance still decides when to show them. Adding or removing the Build
card keeps the existing settings controls in place (#1130).

**The lobby opens before the first world exists.** The loading screen lifts as soon as the lobby can
be used. The terrain worker makes the first world's ground, and the main thread builds the rest a piece
at a time with a frame of the lobby between pieces (`src/world/terrain/firstWorld.ts`, #866, 24 December
2026). A piece ends at the first pause after 10 ms while nobody waits, and after 100 ms once a player has
asked to enter. A new part of the world gives the build a pause (`yield`) before any work that would hold
the lobby still, and every other caller runs the same steps at once. A tap on another world drops the
build and makes the tapped world the first one. A plain first visit builds the public world it enters.
When a flight selects different Fire ground, the terrain worker also finds the Chime court,
forest sites and plant footprints after cutting the cave mouths (#1699). A tap during the
first terrain build starts the replacement before the dive. While the galaxy moves, the
page yields at the first pause after 4 ms. Vehicle setup, WebGL choir construction and
synchronous fallback terrain wait for cover. The page takes the sites with the same
heights. An edit, a world arch or a missing plan leaves placement to the page.
Glass still becomes solid under cover, with the same short task yields as the animals.
Fire fetches its tree module during the flight. The first covered world draw requests the
trees, their distant pictures and merged groundcover even over bare ground. Fire also requests
the arrival volume, beam and cloud, pad motes, shared guide hologram, waterline lens and
geyser sprites before staging the fleet. Both lava stone levels, embers and fumes join that
draw with a small sample of the bank. Full stone placement still overlaps compilation.
Once the banks are mapped, the liquid effects take the dive camera's position at
zero elapsed time under cover. Later discovery still picks up slow imports and unmerged plants.
A fresh automatic Rift entry also uses the terrain worker, which picks a canyon and room for the
other drivers while generating the ground (#1097). Saved positions and invites keep their destinations.
Both the worker and its fallback plan Rift's landing and roads at the recipe's sea level.
Raising the water can flood the road, but keeps the same ground for drivers joining later.
If the worker fails, the page plans the landing and colony together behind the cover. In a forced
failure on Nexus with Chrome's page CPU slowed fourfold (29 December 2026, seed 102488, #1409,
job `1229-001545-capture-3f9b329e5`), the landing took 1,359 ms and the roads and town took
1,206 ms within an 11,893 ms gap between frames. All twelve trucks and the town appeared.
This measures recovery only. Healthy entries run both searches in the terrain worker.
The terrain worker checks the lower turn, street width and return bend against the graded ground.
The flared ends sample the sand across both shoulders. The worker then surveys tangents
from the spiral to the launch loop after grading the
canyon road. It hands the page the exit bearing, rise, road end, parking place and ship
mounts with the heights. The town uses one opaque mesh for its roads. Wheel colliders
and the road sampler follow the same triangles, including the bank transitions.
The garden borrows the port finish and adds matte planted beds on a private copy. Its roof and terraces have collision at entry.
From a distant canyon the first view uses the untextured rings and crowns.
At reveal a worker starts painting the alders during the descent. The close
terraces, amber glass and grove prepare out of sight in slices and wait for the
hidden mesh queue. The seven homes, raised walks and pedestrian details share
the stone and glass batches. All recessed rooms share one more opaque
draw. Their wall coordinates supply depth, trim and
furnishings without a texture. Both levels of the ground shade the sand
at the eight foundations directly. No individual lamp adds a draw.
The Medium limit including the road is 105,000 triangles in seven draws.
If painting fails during play, the close garden uses the same untextured palms
as its other beds. Only an arrival under cover can paint leaves on the page.
A return near the town prepares them under cover instead. At the reference
field of view, the distance levels meet around 245 m with a margin on either side.
When the landing is within 400 m, both levels prepare under cover. The
landing has a 40,000 triangle limit including the road. The glass and rooms
stay in place while the planting and deck exchange detail through the shared
plant dither. The straight measures from its own elevated centre line so its
lane markings stay sharp all the way to the launch loop.
The garden paints only the alder foliage and bark in a 512 square atlas, at
the same density as the 1024 square forest atlas.
On a lobby descent, the colony starts as soon as the sampler uses the new
ground, alongside terrain preparation. The cover waits for the port and town.
If the cover expires first, the same build continues in slices. Both sites remain hidden
with collision disabled until their meshes have finished warming together. Each late
site then waits for vehicles to clear its footprint. Only the first retry, after
0.6 seconds, holds the cover. Further retries continue in the background for up
to 30 seconds while the player stays in the world (#1806).
Builders yield a task after about six milliseconds of work. Leaving during a
build releases its partial meshes and colliders. The roads connect the landing, town
and port without a scenery fleet. Before removal the twelve trucks used 3.4 ms of
page CPU in the first second after reveal on Nexus (Medium, seed 102488, 30 December
2026, job `1230-201641-capture-871f38409`). This measures the work removed, not
a change in phone frame time.
Keep wildlife on the late list when the flight and
possible landings are clear of them. On a dry canyon descent the waterline
can wait too. Check clearance above the sea and away from every inland
liquid along the flight, including across seams. Aim covered draws from the top of the
canyon flight after the room assigns the landing spot. The port sound worker starts
when the world comes into view, or when a muted player turns sound on.
Buttes keep the original normals for the standalone material. While wearing the
clipmap material they use the packed inset normals and the ring's vertex layout.
Rift keeps the truck lanes on the physics grid. The road texture rounds the bends independently.
Beyond the packed strip and shoulder, steep banks can use the existing bicubic terrain surface.
Triangles under arrival seats retain their original smoothing, including across the map seam.
The near-road exclusion for fine displacement stays in place.
The grader rounds steep shoulders outside the lanes and retains the indices of deep cuts on Rift.
It skips this smoothing within 96 m of the landing so vehicles can cross the original shoulder.
The clipmap filters the normals at excavations and steep embankments
across five grid samples in each direction for lighting. Rock cover follows the excavated
floor and its height, using the canopy fraction of the road channel on treeless Rift.
The slope fades the exposed beds on low sandy terraces. Each house and its entrance
have separate foundations surveyed against the terrain triangles. Distant houses
include the cap in the foundation mesh.
Up to 300 fallen stones fit inside existing rock draws and their culling bounds.
The tracks use the existing road distance and close grain, with no extra texture or pass.

The survey checks low floors first and ranks the two walls by their elevation. Among views within
three degrees of the strongest score it favours a wall visible on a phone. A turn of up to twelve
degrees still needs eighty clear metres ahead. Both screens use the same starting places and heading.
Frost uses the existing signed cavity, ground normal
and grain. It adds no texture read or draw.

Cold entry overlaps tread hull preparation with fleet prefetch and staging, then joins that work before it needs the vehicle draw (#151, 12 December 2026).

The next cold entry update defers helper passes through covered pipeline discovery and skips shader branches and vehicle warm paths the selected level does not use (#151, 13 December 2026).

Room connection can overlap the descent after Play, including the return to the same planet. The lobby leaves the room socket closed until Play (#151, 13 December 2026).

## 8. Measuring

Owner's decision, 14 November 2026 (`AGENTS.md`): measure before claiming a win, in bytes
shipped, time to first frame and frame cost. A change that adds or moves cost reports those
three, on the device class it is for, in its pull request.

The method that produced section 1 and 2, and the one a new measurement is compared against
(`docs/research/fold-frame-rate.md`, section 2):

- **The rig.** `tools/device-bench.mjs` holds fixed everything that can be held fixed: a named
  scene (planet, seed, stopped sun clock), a cast with bots absent or parked with their brains
  removed, the governor off and each level set directly, the player teleported to a fixed pad
  (or to the place a scene names) and driven by a scripted input plan keyed on the physics step,
  or the camera held still at a view the scene names. Targets: desktop Chrome,
  Android Chrome over the DevTools socket, and the Mira app.
- **Matched thermal state.** Numbers are taken at the sustained clocks after a minute of play.
  Comparisons across loads run as arms in ABBA order; within a load a feature is toggled base,
  off, base, off, base. Read each row's pair, not the column: the GPU clock cap drifts between
  rows. `--cool N` waits for a thermal status before each load.
- **What the numbers are.** GPU time comes from WebGPU timestamp queries and excludes the
  compositor. Trace busy times roughly double the cost of what they measure: read shares, not
  absolutes. A measurement after a toggle settles until frames hold, so a pipeline compile is
  not read as a steady cost. Settle also before reading a cost on a loaded shared machine, and
  say the load (`tools/heavy.sh status`).
- **Under a frame cap**, the frame-rate readouts are draws, so a cost measurement either sets
  the cap to Max or reads GPU time, which the cap does not change. `tests/core/frame-cap-browser.mjs`
  checks the cap itself in headless Chrome.
- **In play**, the Performance panel and the Diagnostics HUD show the same frame, GPU, physics,
  draw-call and thermal readings the governor acts on.
- **Periodic freezes.** `tools/hitch-bench.mjs` drives Alpine with bots and a moving sun for
  75 seconds by default. Match the browser, renderer, graphics level, governor mode, display
  density and seed before comparing runs. Each interval over 100 ms includes the preceding
  five frames when available. The GPU queue probe measures time until JavaScript observes
  completion. It includes scheduling delays. Players can add `?hitchTrace=1` and export
  the same frame evidence from Settings > Diagnostics.
- Missed refreshes: for every gap between frames that ends within the window after the reveal,
  Math.round(gap in ms * 60 / 1000) - 1, never below 0, added up. The gap that crosses the reveal
  counts whole. Windows: the first second and the first three seconds. Allowed over the version on
  mira.cc, average of at least two visits each: 2 and 3. Print the number of gaps over 25 ms beside
  it. Visits through the lobby are counted twice, from the reveal and from the first frame that can
  be driven, and both must hold. The longest frame passes at 55 ms or less when it misses no more
  refreshes than the longest frame on mira.cc, or is at most 3 ms longer than it. Where mira.cc itself
  is over 55 ms, it passes at no more than mira.cc plus 3 ms.
- **A release** is measured paired against the one before (`ops/RELEASE-PERFORMANCE.md`:
  `tools/perf-baseline.mjs`, AB, BA, AB rounds, medians with the spread) and the table goes in
  the notes under Performance. A single run hours apart on the shared machine reflects its load,
  not the change.

## 9. What is checked for you, and what done means

Enforced today, so a change need not re-prove it:

- `tests/core/quality-levels.test.ts`: six levels, each with a complete preset of the
  registered parameters; presets own only client parameters and never write a world
  parameter; a finished feature a level turns on is never off again at a higher level.
- `tests/world/lod-transitions.test.ts`: every kind registered with `registerLodKind` draws both
  levels through a switch, finishes on the clock, holds its level inside the margin, picks the
  same level alone or in a crowd, and never lets the drawn level cast its shadow (section 4).
- `tests/water/underwater-fx-refraction.test.ts`: every transparent world, fauna and effect
  mesh sorts correctly against the water surface (section 5).
- `tools/gl-error-probe.mjs`, in the production tier: no GL errors and no builds in view
  through loading, play, a quality change down and up, four bots arriving and a vehicle switch
  (section 6).
- `tools/quality-frame-cost.mjs`, in the production tier: all six levels on both backends. A
  page error or a WebGL error at any level fails the tier; the frame-cost table from the same
  run is a report (the owner, 24 December 2026, `#1103`). Timings taken while the one-minute
  load is above the machine's core count read `LOOK` as unmeasured and stop nothing
  (`ops/RELEASE-PERFORMANCE.md`: frame cost is reported for reference, and releases proceed
  regardless).
- `tools/living-docs.mjs check`, in `tools/release.sh`: the tables in section 3 match the code.
- `tools/build-size-check.mjs`, in `tools/release.sh` and `npm run test:tools` (settled owner
  rule, 8 December 2026, `#476`): enforces the limits in the table below. `LIMITS` in that file
  is the one place the numbers live, and the table is copied from it. The two totals were raised
  from 21.0 MiB raw and 8.2 MiB gzip to 23.5 and 10.5 on 20 December 2026 for the terrain texture
  packs and their decoder (`f05390542`, #762), and the owner set the gzip total to a round 10 MiB
  on 24 December 2026 (#1000, `ops/DECISIONS.md`).
  Both count everything except the biome ground packs, whose total is printed and not capped, because
  the owner answered on 23 December 2026 (#926) that the cap could go if each world's pack loads on
  entry and stays lean, so each download has its own limit.
  Welcome/About stills stay lightweight WebP files loaded only
  after deliberate entry, and external reference meshes stay outside git in `/tmp/`.

<!-- generated:buildSize (from LIMITS in tools/build-size-check.mjs; do not edit, run: node tools/living-docs.mjs sync) -->
| In deployed `dist/` (excluding `.map` and frozen `v/`) | Limit | In `tools/build-size-check.mjs` |
|---|---|---|
| Everything deployed except biome ground packs, raw | `<= 23.5 MiB` | `LIMITS.maxTotalRawBytes` |
| Everything deployed except biome ground packs, gzip | `<= 10 MiB` | `LIMITS.maxTotalGzipBytes` |
| Video and animation binaries (`.mp4`, `.mov`, `.webm`, `.avi`, `.gif`) | `0` | `VIDEO_RE` |
| Any other GLB, or one that is uncompressed, Draco or textured | `0` | `inspectVehicleGlb` |
| A model file that no deployed script names, or that an HTML page names | `0` | `MODEL_LOADERS`, #1025 |
| The generated share card | `<= 320 KiB` | `LIMITS.maxShareCardBytes` |
| Any other image | `<= 250 KiB` | `LIMITS.maxImageBytes` |
| One vehicle GLB under `assets/vehicles/`, raw | `<= 400 KiB` | `LIMITS.maxVehicleGlbBytes` |
| One vehicle GLB under `assets/vehicles/`, gzip | `<= 250 KiB` | `LIMITS.maxVehicleGlbGzipBytes` |
| All vehicle GLBs together | `<= 1.2 MiB` | `LIMITS.maxTotalVehicleGlbBytes` |
| One mobile (512 px) terrain KTX2 pack (one world entry) | `<= 600 KiB` | `LIMITS.maxTerrainKtx2MobileBytes` |
| One desktop (1024 px) terrain KTX2 pack (one world entry) | `<= 1.5 MiB` | `LIMITS.maxTerrainKtx2DesktopBytes` |
<!-- /generated:buildSize -->

Done, for a change that adds, moves or removes cost (each from a rule above or in `AGENTS.md`):

1. The feature's cost sits with the level that can afford it, through a `PRESET_TABLE` row and
   a registry parameter (section 3), and the generated tables are synced in the same change.
2. Its materials and pipelines are built during entry preparation or behind the veil
   (section 6); its transparent meshes are registered (section 5).
3. It was measured by the method in section 8, on the device class it is for, and the pull
   request reports device, thermal state, scene, level, tool, and bytes shipped, time to first
   frame and frame cost where they apply, saying what was not measured.
4. A departure it knowingly leaves (a build in view it cannot yet move, a cost above the level's
   budget) is an issue labelled `performance`, not a line here.

Known departures today are the open issues labelled `performance`; they are tracked there,
not in this document.

## 10. Keeping this document true

This is a living document under the policy in `AGENTS.md` (Living documents). It is listed in
`docs/living-docs.json` with the files it describes.

- **Only settled things go in.** An entry is a measurement with its source, a budget the code
  enforces, or a decision the owner has made, with its date. Proposals and questions belong on
  an issue or in front of the owner, never here.
- **Numbers that live in code are generated.** The tables in section 3 are written by
  `node tools/living-docs.mjs sync` from `src/core/quality.ts`. Do not edit between the
  markers. `tools/living-docs.test.mjs` runs with the tool tests, `tools/release.sh` runs the
  same check before it builds anything, and `tests/core/living-docs-quality.test.ts` checks the
  tables against the module itself.
- **Measured numbers change only with a new measurement**, replaced together with their source,
  taken by the method in section 8 or one that states how it differs.
- **When to update.** In the same change that alters a budget or level, measures a cost on a
  device, or acts on an owner's decision about cost.
- **How to tell it has drifted.** `node tools/living-docs.mjs report` lists the commits that
  touched the files this document describes since it was last edited.
- **Review line.** Change "Last reviewed" only after reading the whole document against the code.
