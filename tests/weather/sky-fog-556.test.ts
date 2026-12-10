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
})
