/**
 * Issue #556: Objective sky, bloom, and cloud-march bugfixes:
 *  1. Sky ~110-150 px checkerboard/grid blocks (FastBloomNode Pass 1 _srcInvSize + 9-tap Jimenez
 *     tent upsample, near-camera limbShafts blur/jitter, terrainShade ceiling blur, cloud high-layer warp).
 *  2. Concentric horizontal banded cloud rings & 3x3 stipple (interleavedGradientNoise spatial
 *     dither, near-camera gather & lens fade, cross filter pass at <= 0.25x).
 *  3. Alpine white-out mountain silhouette behind clouds (sky-consistent march interval using
 *     continuous planet-horizon skyStop, near-slab terminator midpoint when gap > 0, and smooth
 *     per-step depth clipping against scene depth stop).
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { vec4 } from 'three/tsl'
import { fastBloom } from '../../src/fx/post/FastBloomNode'
import { CLOUD_BASE_SMOOTH } from '../../src/fx/post/cloudTemporal'
import { SHAFT_CLOUD_MOST, SHAFT_SKY_FLOOR, shaftCloud, shaftSun } from '../../src/world/sky/atmoNodes'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

describe('sky grid, cloud rings & mountain silhouette fixes (#556)', () => {
  it('scales FastBloomNode Pass 1 _srcInvSize when maxBaseSize caps downTargets[0] below 0.25x and compiles 9-tap tent upsample cleanly', () => {
    const node = fastBloom(vec4(1, 1, 1, 1), 0.5, 0.4, 3)
    const srcInv = (node as unknown as { _srcInvSize: { value: { x: number; y: number } } })._srcInvSize
    node.setResolutionScale(0.25).setMaxBaseSize(512)
    // At 3840x2160, 0.25x would be 960x540; maxBaseSize caps to 512x288 (~0.133x), so _srcInvSize must scale up (> 1/3840).
    node.setSize(3840, 2160)
    expect(node._downTargets[0].width).toBe(512)
    expect(srcInv.value.x).toBeGreaterThan((1 / 3840) * 1.8)
    expect(srcInv.value.y).toBeGreaterThan((1 / 2160) * 1.8)

    // Uncapped 1920x1080 at 0.25x (480x270) keeps 1/width step.
    node.setSize(1920, 1080)
    expect(srcInv.value.x).toBeCloseTo(1 / 1920, 8)

    node.setup(null)
    const quadGeo = new T.PlaneGeometry(2, 2)
    for (const mat of node._separableBlurMaterials) {
      const mesh = new T.Mesh(quadGeo, mat)
      for (const [Builder, lang] of [[T.WGSLNodeBuilder, 'wgsl'], [T.GLSLNodeBuilder, 'glsl']] as const) {
        const stages = buildStages(mesh, Builder)
        expect(shaderScopeErrors(stages.vertex, stages.fragment, lang), `${mat.name} ${lang}`).toEqual([])
      }
    }
    quadGeo.dispose()
    node.dispose()
  })

  it('keeps cloudStrata march intervals sky-consistent with per-step terrain clipping and isotropic spatial jitter', () => {
    const strata = readFileSync(new URL('../../src/fx/post/cloudStrata.ts', import.meta.url), 'utf8')
    // Non-temporal jitter uses isotropic interleavedGradientNoise instead of a repeating 3x3 lattice.
    expect(strata).toContain('const marchOffset = (): N => interleavedGradientNoise(screenCoordinate.xy)')
    // Deck interval uses continuous planet-horizon skyStop rather than jagged terrain depth stop.
    expect(strata).toContain('const e0 = min(skyStop, outer.y).toVar()')
    // Per-step terrain depth clip preserves exact front/behind occlusion without silhouette jumps.
    expect(strata).toContain('const effStep = clamp(stop.sub(stepStart), float(0), stepHere).toVar()')
    // Curved-limb gap rays sample near-slab midpoint for terminator lighting instead of the empty gap.
    expect(strata).toContain('const sunMid = select(gap.greaterThan(0), start.add(gapStart).mul(0.5), start.add(end).mul(0.5))')
  })

  it('stratifies temporal cloud march with 2x2 Bayer + 3x3 tent so stationary and moving clouds have exact zero spatial stipple', () => {
    expect(CLOUD_BASE_SMOOTH).toBe(1)
    const temporalSrc = readFileSync(new URL('../../src/fx/post/cloudTemporal.ts', import.meta.url), 'utf8')
    // Depth-gated 3x3 tent mean is assigned before history reprojection so disoccluded/panning edges never fall back to raw dither.
    expect(temporalSrc).toContain('result.assign(mean)')
    // 2x2 Bayer spatial offset (0.5*x + 0.75*y) cancels identically under [1,2,1]x[1,2,1] tent weights on every frame.
    expect(temporalSrc).toContain('cell.x.mul(0.5).add(cell.y.mul(0.75))')
    const tent = [[1, 2, 1], [2, 4, 2], [1, 2, 1]]
    for (let f = 0; f < 8; f++) {
      const phi = (f * 0.61803398875) % 1
      const stepVal = (x: number, y: number) => (((x * 0.5 + y * 0.75 + phi) % 1) < 0.37 ? 1 : 0)
      const first = (() => {
        let s = 0
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) s += stepVal(10 + dx, 10 + dy) * tent[dy + 1][dx + 1]
        return s / 16
      })()
      for (let y = 10; y < 14; y++) for (let x = 10; x < 14; x++) {
        let s = 0
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) s += stepVal(x + dx, y + dy) * tent[dy + 1][dx + 1]
        expect(s / 16).toBeCloseTo(first, 12)
      }
    }
  })

  it('keeps an ambient skylight floor in sky.limbShafts so mountain/cloud shadows preserve shafts without turning blue sky black', () => {
    expect(SHAFT_SKY_FLOOR).toBeGreaterThanOrEqual(0.3)
    expect(SHAFT_SKY_FLOOR).toBeLessThanOrEqual(0.55)
    expect(SHAFT_CLOUD_MOST).toBeGreaterThanOrEqual(0.3)
    expect(SHAFT_CLOUD_MOST).toBeLessThanOrEqual(0.55)
    // Combined full land + cloud shadow keeps multiple-scattered skylight instead of collapsing to 0.
    expect(shaftSun(1, 0, 0, 1)).toBeCloseTo(SHAFT_SKY_FLOOR, 9)
    // Unshaded sky stays full brightness and shaded shafts still have clear contrast (< 0.7).
    expect(shaftSun(1, 1, 1, 1)).toBe(1)
    expect(shaftSun(1, 0, 1, 1)).toBeLessThan(0.7)
    expect(shaftCloud(1, 1)).toBeCloseTo(1 - SHAFT_CLOUD_MOST, 9)
  })
})
