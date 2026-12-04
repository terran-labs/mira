---
name: mira-performance
description: Hold any change to a mesh, material, shader, effect, post pass, particle system, quality level, governor, startup or bundle to Mira's performance standard; what to measure, with which tool, on which device, and what the pull request must report.
---

# Mira Performance

Read [docs/PERFORMANCE-STANDARDS.md](../../../docs/PERFORMANCE-STANDARDS.md) in full before
adding or changing a mesh, material, TSL shader, effect, post pass, particle system, quality
level, the governor, startup or the bundle. It states only what was measured, what the code
enforces and what the owner decided. Then run `node tools/living-docs.mjs report`: if it lists
commits under the standard, the numbers you are about to rely on may be stale; read those
commits first.

## Before you build

1. **Know the budget you are spending.** On the reference phone at its sustained clocks, High
   in Chrome is already over budget (19 ms of GPU against about 14). A cost added at High or
   below is one the governor sheds, and the player sees a lower render scale, then a lower
   level. Place a feature by the level that can afford it: a `PRESET_TABLE` row in
   `src/core/quality.ts`, with its parameter on the registry (`shared/params.ts`). Never
   branch on the level number.
2. **Generate, do not ship.** No binary asset is fetched in ordinary play. Shaders, geometry
   and audio are generated (`AGENTS.md`, generate it, do not ship it).
3. **Build nothing in view.** A material or pipeline is built during the covered entry
   preparation (a system's `precompileMeshes`) or behind the settings veil on a quality change
   (`precompileQualityMeshes`). The production tier's `tools/gl-error-probe.mjs` fails a
   release on a build it sees in play.
4. **Transparent meshes join the water draw order** (`registerAcrossWater` or
   `attachWaterHalf`); `tests/water/underwater-fx-refraction.test.ts` blocks on it.
5. **Levels of detail are discrete** and switched per object by proximity and graphics level.
   Never one mesh thinned by level (the owner, 4 December 2026).

## Measure before you claim

Measure on the device class the change is for, at matched thermal state, with the fixed
scene and inputs the rig provides. Numbers from the first cool minute on a phone, from a hot
uncontrolled run, or from a loaded shared machine are not evidence.

| What | Tool | Notes |
|---|---|---|
| Frame cost on a phone, A against B | `node tools/device-bench.mjs --arm a=URL --arm b=URL --scene alpine-drive --levels 3,2 --rounds 2` | ABBA across loads; `--toggle` within a load; `--cool N` waits for a thermal status; `--target android-chrome` or `android-webview` |
| Frame cost per level on desktop Chrome, both backends | `tools/heavy.sh node tools/quality-frame-cost.mjs <checkout>` | the release-notes table; stops on any GL error |
| Builds and GL errors in play | `tools/heavy.sh node tools/gl-error-probe.mjs <checkout>` | the production tier's check; run it when a material, pipeline or pass changes |
| Time to first frame, bytes shipped | `tools/heavy.sh node tools/startup-profile.mjs URL --runs 3` | cold runs with an empty cache; `--cpu`, `--latency`, `--down` for a phone-like network; the boot set's byte total is what `tools/boot-bytes.mjs` writes into the page |
| A frame-rate cap | `node tests/core/frame-cap-browser.mjs URL` | headless Chrome; under a cap the FPS readouts are draws |
| The lobby on a phone, from a fresh load | `node tools/lobby-timeline.mjs URL 70 [--serial S]` | Chrome on the phone over adb; per sample the page's frame rate, GPU-process and main-thread busy time, pipelines, level, view and thermal status; a first-sample p90 in the thousands is a startup stall |
| A release against the one before | `ops/RELEASE-PERFORMANCE.md` | `tools/perf-baseline.mjs`, paired AB, BA, AB; reported in the notes, never a gate |

Read a toggle's steady cost only after frames hold: a pipeline compile costs frames, not GPU
time (temporal anti-aliasing read 57 to 21 fps while compiling, 0.3 ms steady). GPU time from
timestamp queries excludes the compositor. Read each row's pair, not a column across rows.

## What the pull request reports

A change that adds, moves or removes cost states, in its body: the device and browser or app,
the thermal state, the scene and level, the tool and its arguments, and the three numbers the
owner asked for where they apply: bytes shipped, time to first frame, frame cost (as GPU time
and frame time, before and after). Say plainly when one was not measured and why. Count from
the tool's result lines, never from what should have run.

## Keep the standard true

- A change to `LEVELS`, `PRESET_TABLE`, the frame cap, the resolution axis or the governor's
  thermal constants runs `node tools/living-docs.mjs sync` and commits the result in the same
  change. `tools/release.sh` refuses to build while a generated table is stale.
- A new measurement on a reference device replaces the standard's numbers together with its
  source, in the same change.
- Known departures from the standard are GitHub issues labelled `performance`
  (`gh issue list --label performance`). Check them before you measure, so a known freeze or
  an open build-in-view (such as the first dusk on Alpine) is not read as your change's cost.
- Proposals and open questions go to an issue or to the owner, never into the standard.
