# Performance Standards for Mira

Companion to `docs/ART-STYLE.md`: that guide says what a thing should look like, this one says
what it may cost. Every agent adding or changing a mesh, material, effect or pass follows both.

Last reviewed: 2026-12-04. How this document is kept true is in section 7.

This document states only what has been measured, what the code enforces, and what the owner
has decided. Each entry says which. Anything not yet settled is left out until it is.

## 1. What the frame is spent on

Measured on a Galaxy Z Fold8 on the night of 3 to 4 December 2026, at the clocks the phone
sustains after a minute of play (`docs/research/fold-frame-rate.md`).

- **Heat sets the ceiling.** The phone draws 60 frames a second at High in its first cool
  minute and 37 once its clocks settle.
- **Pixels cost the most.** At High, the step from pixel ratio 1.25 to 1.5 costs 12 ms of GPU
  time, more than every effect together.
- **Full-screen passes come next.** The post chain is 6.8 ms of High's 19 ms of GPU time; the
  volumetric clouds alone are 5.9 ms. Ambient occlusion adds 9.1 ms and contact shadows 5.5 ms.
- **Most single effects are small.** Bloom is 0.6 to 1.2 ms. Ground cover is 0.5 to 1.2 ms in
  10 draw calls. Flare, motion blur, caustics, ripples, tyre marks, fog banks and headlight
  cones are each within 0.3 ms.
- **Physics is 1.3 ms a frame**, 2.1 to 2.7 with four live bots.
- **The interface costs 1.4 ms a frame at High** and nothing measurable at Medium.
- **Audio is heat, not frame time.** All audio off moves the frame rate by nothing and takes a
  thread from 740 to 18 ms busy per second.

## 2. Budgets the game enforces

In code: `LEVELS` and `PRESET_TABLE` in `src/core/quality.ts`. A feature reads these budgets.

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

Settings each level owns ("default" is the parameter's own default):

<!-- generated:presets (from PRESET_TABLE in src/core/quality.ts; do not edit, run: node tools/living-docs.mjs sync) -->
| Setting | Minimal | Low | Medium | High | Ultra | Cinematic |
|---|---|---|---|---|---|---|
| `vehicle.detailNear` | 30 | 30 | 45 | 70 | 90 | 110 |
| `lava.particleBudget` | 240 | 960 | 960 | 1600 | 2400 | 4800 |
| `water.seabedLife` | 0 | 0 | 0.45 | 0.75 | default | default |
| `water.rippleSize` | 64 | 64 | 96 | 128 | 128 | 256 |
<!-- /generated:presets -->

- Render resolution is the governor's own axis: it moves the pixel ratio up and down in play,
  whatever the level (`src/core/quality.ts`, since 4 December 2026).
- The frame-rate cap (`gfx.frameCap`) is the governor's target. Phones and tablets default to 60.
- Other vehicles draw in full detail only within `vehicle.detailNear` metres (table above).

## 3. Mesh density and levels of detail

Owner's decision, 4 December 2026: an object has a number of discrete levels of detail, and
the game switches between them per object by proximity and graphics level. Do not make one
mesh and thin it by graphics level.

## 4. Transparency

Owner's decision, 3 December 2026 (`AGENTS.md`, water transparency and refraction draw order):
every transparent mesh in the world takes part in the water surface draw order. Register it
with `registerAcrossWater` (`src/world/water/acrossSurface.ts`) or split it with
`attachWaterHalf` (`src/world/water/sideOfSurface.ts`).
`tests/water/underwater-fx-refraction.test.ts` blocks a release on this.

## 5. Shaders, materials and assets

- **Nothing is built in view.** Enforced by the production checks: a shader or pipeline built
  during play fails `tools/gl-error-probe.mjs`. Materials are built during the covered entry
  preparation (`precompileMeshes` in `src/core/Game.ts`) or behind the settings veil during a
  quality change.
- **No binary assets in ordinary play.** Owner's decision, 14 November 2026 (`AGENTS.md`,
  generate it, do not ship it): geometry, shaders and audio are generated.
- **Everything adjustable is on the parameter registry** (`shared/params.ts`). Owner's
  decision (`AGENTS.md`, how the owner wants things built).

## 6. Measuring

Owner's decision, 14 November 2026 (`AGENTS.md`): measure before claiming a win, in bytes
shipped, time to first frame and frame cost. The phone rig is `tools/device-bench.mjs`.

## 7. Keeping this document true

This is a living document under the policy in `AGENTS.md` (Living documents). It is listed in
`docs/living-docs.json` with the files it describes.

- **Only settled things go in.** An entry is a measurement with its source, a budget the code
  enforces, or a decision the owner has made, with its date. Proposals and questions belong on
  an issue or in front of the owner, never here.
- **Numbers that live in code are generated.** The tables in section 2 are written by
  `node tools/living-docs.mjs sync` from `src/core/quality.ts`. Do not edit between the
  markers. `tools/living-docs.test.mjs` runs with the tool tests and fails when a table no
  longer matches the code.
- **Measured numbers change only with a new measurement**, replaced together with their source.
- **When to update.** In the same change that alters a budget or level, measures a cost on a
  device, or acts on an owner's decision about cost.
- **How to tell it has drifted.** `node tools/living-docs.mjs report` lists the commits that
  touched the files this document describes since it was last edited.
- **Review line.** Change "Last reviewed" only after reading the whole document against the code.
