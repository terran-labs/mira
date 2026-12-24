# Materials, textures, light and effects

Open this for any surface: fur, skin, stone, bark, water's edge, glow, glass, fire. Costs are in [performance-on-phones.md](performance-on-phones.md).

## Where a surface comes from

- **Generated first.** Shaders, vertex colour, seeded noise and small textures drawn at load. If a prepared surface would be clearly better, test it ([generate-or-load.md](generate-or-load.md)). A texture shipped as a file needs the owner's approval by name. What ships as files today, Omega's body and Alpine's texture packs, is listed in `docs/PERFORMANCE-STANDARDS.md` sections 6 and 7.
- **One material for a kind, variety by numbers.** Each extra material is another pipeline to build and warm. Species, age, dirt and glow arrive as attributes or uniforms (`docs/ART-STYLE.md` section 5, the grottos).
- **Tunable.** Anything the owner may want to nudge is on the parameter registry (`shared/params.ts`) with one default for beta and production.
- **Both renderers.** It must read the same on WebGPU and on the WebGL 2 fallback.
- **Vertex buffers are limited to eight.** An animal's coat uses six: position, normal, colour, uv, bone indices, bone weights. Pack new data into the channels you have.

## Stone

- No natural rock reads as faceted. In a near boulder the largest flat patch is at most 3 per cent of the surface, 5 in the middle version, 8 in the far one (`docs/ART-STYLE.md` section 3, #821).
- Rounded mass first, then joints and spalls, then grain, lichen, damp and grit. Colour follows structure: darker in cracks, paler on worn edges.
- Pattern is laid in world space, so two stones side by side do not repeat and a stone matches its cliff.

## Fur, wool and hair

**N12. Fur that survives on a phone.** Owner approved, 24 December 2026 (#1065). Family C is the working example. Spend in this order and stop when it reads:

1. **Pattern in the vertices.** Dark roots, pale tips, saddle, belly, stockings. It costs nothing extra and is there at every distance.
2. **A shaped outline.** Beard, skirt and crest are modelled into the body skin, so the coat has thickness from the side.
3. **Shading that reads as soft.** Light wraps a little past the edge, a faint fuzz brightens the outline, and deep folds keep the coat's own colour instead of going grey. Do this at every distance; it is the default coat.
4. **One small generated hair texture,** 256 pixels, shared by every animal. Off phones it also raises fine relief (`furPixels` in `sculpt.ts`).
5. **Real tufts, near only.** Family C draws all of them near on desktop, 19 per cent near on a phone, 4 per cent in the middle and none far.

Hair lies along the body and is combed by gravity and movement. It crosses joints instead of stopping at them. Scatter it by surface area so that thin legs are not bald and the chest is not a brush.

Do not stack see-through shells of fur on a phone. Each shell shades the same pixels again, and pixels are the most expensive thing the phone draws. The phone figures we found are from demos with one animal and no world round it. If you want to try them, use a few on the nearest animal only, with hard cutout edges in place of blending, and measure one animal before you promise a herd.

Wool drawn as hard flat plates is a fail at any distance.

## Eyes, noses, mouths, horn

- Eyes are wet, dark and set into lids. One highlight, from the real sun. Pupils are right for the animal: level for goats and deer.
- The eye is the glossiest thing on the animal, the nose next, then horn and hoof. Fur is matt.
- An eye never glows on an animal that would not glow.

## Wetness

**N13. One wetness for everything.** Owner approved, 24 December 2026 (#1065). Ground, bark, rock and coat use one rule with two inputs: how wet it is and how much it soaks up. Soft, thirsty surfaces go darker. Hard ones go glossy. Only standing water is flat and mirror bright. A trunk at the shore is as wet as the sand at its foot. The technique is from Uncharted 4. Today vehicles, the shore and the ground each have wetness of their own.

## Glow

Glowing plants are part of what makes Mira, and the glow lives in small sections. The whole surface of a plant never emits light (owner, #1056).

- One light colour for a kind of organism, faint by day and alive from dusk, through `nightVisNode` in `src/world/terrain/bioGlow.ts`.
- It rests dim and swells now and then, each plant on slow periods of its own (`bioSwell`). Never in step, never scrolling stripes.
- It answers something: a wake, a headlight, a touch, a mood. Then it fades.
- It is capped, and dims close to the lens.
- Headlights stay the brightest thing in the water (#402).

**N14. Light that has a source and a reason.** Owner approved, 24 December 2026 (#1065).
- Bark, trunk, stem and leaf blade never emit. Tips, veins, buds, gills, spores and cores do.
- As a starting figure, not a measurement: at night no more than about a fifth of the plant you can see is lit, and the rest is as dark as the ground beside it.
- The light touches its neighbours. Tint the bark next to it, and lay a soft pool of the same colour on the ground, painted into a ground map when the world is built (`puddles` in `vegBlend.ts` already lays shade this way).
- **Never a real light in each plant.** I Was a Teenage Exocolonist tried it: 1,600 lights and about one frame a second. It kept colour only in the glowing parts, painted a few pools on the ground, and ran at 60.
- Set the strength against the lit ground beside it at night, then check it again at noon.
- Each world's glow has its own colour and cause, from its own ground and chemistry. No default cyan and violet: that is Avatar's palette, not ours.

## Transparency and water

- Every see-through mesh says where it stands against the water surface, in the same change: `registerAcrossWater` (`src/world/water/acrossSurface.ts`) with `'below'`, `'above'`, `'origin'` or `'auto'`; `attachWaterHalf` (`src/world/water/sideOfSurface.ts`) for a batch that spans the waterline; or `userData.waterSortExempt` with a reason. Pair it with `unregisterAcrossWater` in `dispose`. Vehicle parts are sorted for you.
- Never fix the order by hand with `renderOrder` at or above the water's.
- Fix every `[water] transparent mesh` warning in the console before handover.
- Prefer solid shapes with soft shading to stacked transparency. Overlapping see-through layers are paid for once per layer.

## Instances

On an `InstancedMesh`, three applies the instance matrix to `positionLocal` before your `positionNode` runs, and multiplies the material's colour by `instanceColor` after your colour node. Move things from the untransformed `position`, and give each colour one owner (`docs/ART-STYLE.md` section 4, rule 3).

## Air

Everything takes its haze and fog from `src/world/weather/atmosphere.ts`, at every graphics level and every distance. A far animal, tree or lava river fades like the land beside it (#743).

## Fire, smoke, heat, dust and energy

`docs/ART-STYLE.md` section 7 is the rule. In short: soft wisps of noise, faint heat shimmer, pinpoint embers. No teardrop flames, cutouts, solid cones, discs, light bars or full-screen flash. Rework of lava, fire or smoke goes to the owner as three previews before it merges.

## Structures

Structures are where straight lines live: monoliths, ramps, bridges, pads and ruins in basalt and obsidian, with crisp bevels, bedded into the ground with an apron and creeping moss or silt. A glow or particle field takes the shape of the thing that makes it: a ring glows inside the ring.
