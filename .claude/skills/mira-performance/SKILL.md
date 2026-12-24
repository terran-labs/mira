---
name: mira-performance
description: Hold changes to meshes, materials, shaders, effects, post passes, particles, quality presets, governor, startup, or bundles to Mira's performance standard, measurement tools, and PR reporting rules.
---

# Mira Performance

Read [docs/PERFORMANCE-STANDARDS.md](../../../docs/PERFORMANCE-STANDARDS.md) in full before adding or changing a mesh, material, TSL shader, effect, post pass, particle system, quality level, the governor, startup, or the bundle. Run `node tools/living-docs.mjs report` first so you see any watched commits that moved the code under the standard.

## Before You Build

1. **Know the budget.** On the reference phone at sustained clocks, High in Chrome is already over budget (~19 ms GPU vs ~14 ms). Any cost added at High or below forces the governor to shed render scale and then graphics level. Place features via a `PRESET_TABLE` row in `src/core/quality.ts` backed by `shared/params.ts`. Never branch on the level number.
2. **Procedural-first, zero runtime binary fetches.** Generate shaders, geometry, and audio (`AGENTS.md` Section 1); keep `dist/` under `tools/build-size-check.mjs` limits.
3. **Build nothing in view.** Compile materials and pipelines during covered entry preparation (`precompileMeshes`) or behind the settings veil on quality changes (`precompileQualityMeshes`). Production releases fail `tools/gl-error-probe.mjs` on builds seen in play.
4. **Water draw order.** Register every transparent world mesh via `registerAcrossWater` or `attachWaterHalf` (`AGENTS.md` Section 5; `tests/water/transparent-water-sort-736.test.ts`, `tests/water/underwater-fx-refraction.test.ts`).
5. **Discrete LODs.** Switch discrete meshes per object by proximity and graphics level. Never thin a single mesh by graphics level. A change of level is a transition: register the kind with `registerLodKind` (`src/world/lod/lodTransitions.ts`), pick its level from its own size on screen, and draw both levels through the hand-over (standard, section 4).

## Measure Before You Claim

Measure on the target device class at matched thermal state with fixed scenes and inputs. First-minute cool phone runs, hot uncontrolled runs, and loaded shared-machine runs are not evidence.

| What | Tool | Notes |
|---|---|---|
| Phone A/B frame cost | `node tools/device-bench.mjs --arm a=URL --arm b=URL --scene alpine-drive --levels 3,2 --rounds 2` | ABBA across loads; `--toggle` within load; `--cool N` waits on thermal status; `--target android-chrome` or `android-webview` |
| Desktop Chrome per-level cost (both backends) | `/Users/vtn/dev/Syn3h/tools/heavy.sh node tools/quality-frame-cost.mjs <checkout>` | Release-notes table; fails on any GL error |
| In-play builds and GL errors | `/Users/vtn/dev/Syn3h/tools/heavy.sh node tools/gl-error-probe.mjs <checkout>` | Production-tier gate; run whenever materials, pipelines, or passes change |
| Time to first frame and bytes shipped | `/Users/vtn/dev/Syn3h/tools/heavy.sh node tools/startup-profile.mjs URL --runs 3` | Cold empty-cache runs; `--cpu`, `--latency`, `--down` for phone network; boot total from `tools/boot-bytes.mjs` |
| Frame-rate cap | `node tests/core/frame-cap-browser.mjs URL` | Headless Chrome; verifies draw pacing under cap |
| Fresh phone lobby timeline | `node tools/lobby-timeline.mjs URL 70 [--serial S]` | Over adb; per-sample FPS, GPU/main busy time, pipelines, thermal status |
| Paired release baseline | `ops/RELEASE-PERFORMANCE.md` | `tools/perf-baseline.mjs`, paired AB/BA/AB; reported in notes, never a gate |

Wait for frames to settle before reading a toggle's steady GPU cost (pipeline compiles spike frame time without reflecting steady GPU cost). GPU timestamp queries exclude the compositor; compare pairs within each row.

## PR Reporting

Report: device and browser/app, thermal state, scene and graphics level, exact tool and arguments, and the three owner metrics where applicable: **bytes shipped**, **time to first frame**, and **frame cost** (GPU time and frame time, before and after). State plainly what was not measured and why. Count from actual tool result lines.

## Keep the Standard True

- Any change to `LEVELS`, `PRESET_TABLE`, frame cap, resolution axis, or governor thermal constants runs `node tools/living-docs.mjs sync` in the same commit (`tools/release.sh` and `tools/living-docs.test.mjs` fail on stale generated tables).
- Replace reference-device numbers together with their device, date, and source in the same change.
- Check open `performance` issues (`gh issue list --label performance`) before measuring so known stalls or builds-in-view are not misattributed.
- Keep proposals and open questions on issues or with the owner, never in the standard.
