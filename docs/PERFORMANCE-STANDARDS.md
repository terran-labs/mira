# Performance Standards for Mira

Draft for the owner's review, 4 December 2026. Companion to `docs/ART-STYLE.md`: that guide
says what a thing should look like, this one says what it may cost. Every agent adding or
changing a mesh, material, effect or pass follows both.

Last reviewed: 2026-12-04 (draft, awaiting the owner's approval). How this document is kept
true is in section 11.

Each rule below is marked with where it comes from:

- **Measured**: a number taken on a device, with its source.
- **In code**: a budget the game already enforces, with its file.
- **Rule**: a standing direction from the owner or an invariant test.
- **Proposed**: a starting value nobody has measured yet. Treat it as a default to beat, and
  replace it with a measurement when one exists.

## 1. What the frame is spent on

Measured on a Galaxy Z Fold8 at the clocks it sustains after a minute of play
(`docs/research/fold-frame-rate.md`, sections 1, 4 and 5). Read that document before a large
visual change.

- **Heat sets the ceiling.** A phone draws 60 frames a second at High in its first cool minute
  and 37 once its clocks settle. Budget for the settled state, never the cool one.
- **Pixels cost more than anything else.** At High, the step from pixel ratio 1.25 to 1.5 costs
  12 ms of GPU time, more than every effect together.
- **Full-screen passes come next.** The post chain is 6.8 ms of High's 19 ms; the volumetric
  clouds alone are 5.9 ms. Ambient occlusion adds 9.1 ms and contact shadows 5.5 ms.
- **Most single effects are small.** Bloom is 0.6 to 1.2 ms. Ground cover is 0.5 to 1.2 ms in
  10 draw calls. Flare, motion blur, caustics, ripples, tyre marks, fog banks and headlight
  cones are each within 0.3 ms.
- **Physics is not the problem.** 1.3 ms a frame, 2.1 to 2.7 with four live bots.
- **The interface must stay near free.** After the 4 December work it costs 1.4 ms at High and
  nothing measurable at Medium. Write to the page only when a value changes.

The frame budget at the settled clocks: 16.7 ms for 60 frames a second, of which the GPU may
take about 14; 8.3 ms for 120, GPU about 6.5.

## 2. Budgets the game already enforces

In code: `LEVELS` and `PRESET_TABLE` in `src/core/quality.ts`. A new feature reads these; it
does not invent its own tiers.

<!-- generated:levels (from LEVELS in src/core/quality.ts; do not edit, run: node tools/living-docs.mjs sync) -->
| Level | Start pixel ratio | Target fps | Particles | Shadows | Draw distance (m) | Detail scale | Post chain |
|---|---|---|---|---|---|---|---|
| 0 Minimal | 1 | 30 | 240 | 0 | 700 | 0.5 | off |
| 1 Low | 1 | 30 | 960 | 0 | 1400 | 0.75 | base |
| 2 Medium | 1 | 60 | 960 | 1 | 1400 | 0.75 | lite |
| 3 High | 1.25 | 60 | 1600 | 1 | 2200 | 0.9 | lite |
| 4 Ultra | 1.5 | 60 | 2400 | 2 | 3000 | 1 | full |
| 5 Cinematic | 2 | 60 | 4800 | 3 | 3000 | 1 | full |
<!-- /generated:levels -->

Settings each level owns that bear on mesh and effect cost (`PRESET_TABLE`; "default" is the
parameter's own default):

<!-- generated:presets (from PRESET_TABLE in src/core/quality.ts; do not edit, run: node tools/living-docs.mjs sync) -->
| Setting | Minimal | Low | Medium | High | Ultra | Cinematic |
|---|---|---|---|---|---|---|
| `vehicle.detailNear` | 30 | 30 | 45 | 70 | 90 | 110 |
| `lava.particleBudget` | 240 | 960 | 960 | 1600 | 2400 | 4800 |
| `water.seabedLife` | 0 | 0 | 0.45 | 0.75 | default | default |
| `water.rippleSize` | 64 | 64 | 96 | 128 | 128 | 256 |
<!-- /generated:presets -->

- Render resolution is the governor's own axis: it moves the pixel ratio up and down in play,
  whatever the level. Nothing a feature draws may depend on a fixed resolution.
- The frame-rate cap (`gfx.frameCap`) is the governor's target. Phones and tablets default to 60.
- Other vehicles draw in full detail only within `vehicle.detailNear` metres (table above).
- Anything tunable goes on the parameter registry (`shared/params.ts`).

## 3. Mesh density and levels of detail

**Rule (owner, 4 December 2026):** an object's detail is chosen per instance by distance, from
a small set of discrete levels of detail. The graphics level scales the switch distances and
caps the best level a device may draw. Do not make one mesh and thin it by graphics level:
that spends the same triangles on an object 300 m away as on one beside the player.

For any natural or built object that can be seen from more than about 50 m:

1. **Three or four levels.** The nearest is the full form the art guide asks for (smooth, no
   faceting). The farthest is the cheapest shape that keeps the silhouette.
2. **Matching silhouettes.** Height, lean, outline and colour agree across levels, so a switch
   moves a pixel or two. A level that changes the outline is a different object.
3. **Switch where it cannot be seen.** Proposed: switch when the change in outline is under two
   pixels at a 900-pixel-tall view, and use fog and water absorption to hide the far switches.
4. **No flicker.** Switching up and switching down happen at different distances, so an object
   at a boundary holds its level.
5. **No stipple.** Do not cross-fade levels with screen-door dither or alpha. If a transition
   is needed, grow the detail in the vertex stage.
6. **One instanced draw per level and material.** Many objects of one kind are one draw, not
   one draw each.
7. **Report it.** A change that adds geometry reports triangles and draws in view at 10, 40,
   120 and 300 m, per graphics level, with the object toggled off and on in the same view.

Reference points, measured on the builders' own branches:

- A young grotto mushroom is about 950 triangles; a grown one with a smooth cap is about 4,700.
  That is acceptable beside the player and too much at 300 m, which is why it needs levels.
- Kelp today has two forms with one hard switch at 36 m, and the switch is visible (`#229`).
  It is the example of what rules 2 to 5 exist to prevent.

Proposed triangle guidance, to be replaced by measurement on a phone:

| Object, as seen | Nearest level | Farthest level |
|---|---|---|
| Hero form the player drives under (grotto cap, arch, landmark part) | up to 5,000 | under 300 |
| Mid-size scenery (boulder, kelp plant, young mushroom) | up to 1,000 | under 100 |
| Ground cover and small flora | under 60 per instance | not drawn |

Edges should not be smaller than about two pixels on screen at the distance a level is used.

## 4. Transparency and overdraw

- **Rule:** prefer opaque geometry. A transparent surface costs every pixel it covers again,
  and pixels are the scarce thing (section 1).
- **Rule (AGENTS.md, water draw order):** every transparent mesh in the world takes part in
  the water surface draw order. Register it with `registerAcrossWater`
  (`src/world/water/acrossSurface.ts`) or split it with `attachWaterHalf`
  (`src/world/water/sideOfSurface.ts`). `tests/water/underwater-fx-refraction.test.ts` blocks a
  release on this.
- **Rule:** no transparent draw that does nothing. If a sheet, blot or halo does not show in a
  frame, remove it.
- Additive points and soft particles are allowed where the art guide asks for them (fireflies,
  embers, spray), in one instanced draw, inside the level's particle budget.
- Proposed: a new effect may cover at most a quarter of the screen with blended pixels at High,
  and must be off or opaque at Minimal and Low.
- Large soft effects (smoke, mist, aurora, glow) are drawn in an existing shader or pass where
  possible, behind a uniform, not as a new layer.

## 5. Passes, shaders and materials

- **Rule:** a new full-screen pass or render target needs a measured cost on a phone before it
  ships, and a level below which it is off. The clouds are the cautionary case: 5.9 ms for one
  sky layer.
- **Rule:** nothing is built in view. Every material a player can meet is built during the
  covered entry preparation (`precompileMeshes` and its siblings in `src/core/Game.ts`), or
  behind the settings veil when a quality change needs it. A shader or pipeline built during
  play is a hitch and fails the production checks (`tools/gl-error-probe.mjs`).
- Switch looks with uniforms, not with new materials or shader variants.
- Share materials between instances and between levels of detail of the same object.
- Shader work per pixel is counted in noise lookups and texture reads: say how many a new
  effect adds per covered pixel. Prefer vertex-stage maths.
- No textures or other binary assets in ordinary play (AGENTS.md, generate it, do not ship it).

## 6. Shadows and lights

- Shadow casting is opt-in. Small, numerous or distant objects do not cast.
- A new caster reports what it does to the shadow pass at shadow levels 1, 2 and 3.
- Emissive glow belongs to the material. A new real light source needs a measured cost.

## 7. Particles and effects

- Stay inside the level's particle count (section 2) across everything in view, not per effect.
- One instanced draw per effect.
- Pure functions of a seed and the clock are preferred to simulation: nothing to update, send
  or save.
- Effects scale down with `effectsRate` and are off where the level table says so.

## 8. Audio and the interface

- Audio is heat, not frame time: all audio off moves the frame rate by nothing, but takes a
  thread from 740 to 18 ms busy per second. New voices glide parameters once per quantum
  (`src/audio/kRate.ts`) and leave no nodes connected when silent.
- Interface text and attributes are written only on change. No `:has()` rules anchored on the
  root, and closed panels stay out of the document.

## 9. What a change must report

Sized to the change, alongside the art guide's frames:

1. Triangles and draws added, by distance and graphics level (section 3).
2. Shaders and pipelines built at entry, and zero built in view, on WebGPU and WebGL 2.
3. For a pass or a large blended effect: GPU milliseconds on and off, on a phone at settled
   clocks, using `tools/device-bench.mjs`. If only a desktop was available, say so plainly;
   headless desktop frame times on the shared build machine are not evidence.
4. What is off at each graphics level.

## 10. Open questions for the owner

- The triangle table in section 3 and the quarter-screen limit in section 4 are proposals.
  Should they be measured on the Fold8 before they bind, or adopted now and corrected later?
- Should the two-pixel switch rule be an invariant test for each object with levels of detail,
  or reviewed from a drive-in frame sequence?
- Which device is the reference for "a phone": the Fold8 alone, or an iPhone as well?

## 11. Keeping this document true

This is a living document under the policy in `AGENTS.md` (Living documents). It is listed in
`docs/living-docs.json` with the files it describes.

- **Numbers that live in code are generated.** The tables in section 2 are written by
  `node tools/living-docs.mjs sync` from `src/core/quality.ts`. Do not edit between the
  markers. `tools/living-docs.test.mjs` runs with the tool tests and fails when a table no
  longer matches the code, so a change to a budget cannot land without the document following.
- **Numbers that were measured carry their source.** Each says the device, the date and the
  document or log it came from. When you measure again, replace the number and its source in
  the same change. Never edit a measured number without a new measurement.
- **Proposed values are promoted or removed.** When a proposal is measured, re-tag it Measured
  with its source. When the owner decides one, re-tag it Rule with the date.
- **When to update.** In the same change that: alters a budget or level; adds, removes or
  moves a pass, render target or effect between levels; measures a cost on a device; adds an
  object with levels of detail (add it to the reference points in section 3); or receives an
  owner direction about cost.
- **How to tell it has drifted.** `node tools/living-docs.mjs report` lists the commits that
  touched the files this document describes since it was last edited. Run it before starting
  visual or performance work and before a production promotion; read the list and update the
  document or note that nothing here changed.
- **Review line.** Change the "Last reviewed" date at the top when you have read the whole
  document against the code, not when you fix one line.
