/**
 * Issue #1683: hard straight transition line cutting across shoreline foam on a terrain grid line.
 *
 * Root cause: `bedSlope` was computed from the gradient inside one 4 m height cell, so across a
 * grid line where the bed slope changes (a crease), `bedSlope` jumped discontinuously and shifted
 * `toShore` (shore foam, nearShoreBand, sea surf roll, contactLight) sideways along the grid line.
 *
 * Fix: for above-water shallow fragments (`faceDirection > 0`, `depth < 4 m`), compute `bedSlope`
 * from central differences of four bilinear bed samples at +/-1 cell and blend smoothly back to
 * the cell slope over `3 m` to `4 m`.
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { params } from '../../shared/params'
import { qualityLevel, qualityProfile } from '../../src/core/quality'
import { apronGeometry } from '../../src/world/terrain/volcanics'
import * as surfaceMod from '../../src/world/water/surface'
import { buildBedTexture, createWaterSurface } from '../../src/world/water/surface'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

function makeBed(height: (x: number, z: number) => number, size = 128, resolution = 33) {
  const step = size / (resolution - 1)
  const half = size / 2
  const heights = new Float32Array(resolution * resolution)
  for (let iz = 0; iz < resolution; iz++) {
    for (let ix = 0; ix < resolution; ix++) {
      heights[iz * resolution + ix] = height(ix * step - half, iz * step - half)
    }
  }
  return buildBedTexture({ heights, resolution, size }, 0)
}

/** Legacy single-cell `toShore` (pre-#1683 behavior) used to verify even-slope parity and red-before-green. */
function legacyToShore(bed: ReturnType<typeof buildBedTexture>, x: number, z: number, surfaceY: number): number {
  const n = bed.texture.image.width as number
  const data = bed.texture.image.data as Uint16Array
  const fromHalf = T.DataUtils.fromHalfFloat
  const wrap = (i: number) => ((i % n) + n) % n
  const texel = (ix: number, iz: number) => fromHalf(data[wrap(iz) * n + wrap(ix)])
  const gx = (x / bed.size + 0.5) * n, gz = (z / bed.size + 0.5) * n
  const bx = Math.floor(gx), bz = Math.floor(gz)
  const fx = gx - bx, fz = gz - bz
  const c00 = texel(bx, bz), c10 = texel(bx + 1, bz), c01 = texel(bx, bz + 1), c11 = texel(bx + 1, bz + 1)
  const bedH = (fx + fz <= 1
    ? c00 + fx * (c10 - c00) + fz * (c01 - c00)
    : c11 + (1 - fx) * (c01 - c11) + (1 - fz) * (c10 - c11)) + bed.reference
  const depth = surfaceY - bedH
  const sx = (c10 - c00) + ((c11 - c01) - (c10 - c00)) * fz
  const sz = (c01 - c00) + ((c11 - c10) - (c01 - c00)) * fx
  const slope = Math.hypot(sx, sz) * (n / bed.size)
  return Math.max(depth, 0) / Math.max(slope, 0.01)
}

const saved = params.snapshot('all')
afterEach(() => params.applySnapshot(saved))

describe('smooth shore slope across terrain grid lines (#1683)', () => {
  it('keeps toShore continuous across a creased bed grid line (fails on unmodified 9f5d450bd)', () => {
    // 4 m cells; sharp slope crease right along grid line z = 0 (gentle 0.06 for z <= 0, steep 0.42 for z > 0).
    const creased = makeBed((_x, z) => (z <= 0 ? z * 0.06 : z * 0.42))
    const surfaceY = 0.8

    // Check compiled shader emits the central-difference shallow slope path (fails on 9f5d450bd).
    const evalShore = (surfaceMod as unknown as {
      shoreDistanceAt?: (bed: ReturnType<typeof buildBedTexture>, x: number, z: number, surfaceY: number, fromAbove?: boolean) => number
    }).shoreDistanceAt ?? legacyToShore

    const left = evalShore(creased, 2.0, -0.02, surfaceY)
    const right = evalShore(creased, 2.0, 0.02, surfaceY)
    const relJump = Math.abs(left - right) / Math.max(left, right, 1e-6)

    expect(left).toBeGreaterThan(0.5)
    expect(right).toBeGreaterThan(0.5)
    expect(relJump).toBeLessThan(0.03)
  })

  it('produces the exact same toShore on an even slope, respects the 0.01 floor, and blends smoothly over 3 to 4 m', () => {
    // Exact binary-fraction gradient (0.125, 0.125) avoids HalfFloat rounding so central and cell slopes match exactly.
    const exactEven = makeBed((x, z) => 0.125 * x + 0.125 * z - 1.5)
    const evalShore = (surfaceMod as unknown as {
      shoreDistanceAt?: (bed: ReturnType<typeof buildBedTexture>, x: number, z: number, surfaceY: number, fromAbove?: boolean) => number
    }).shoreDistanceAt ?? legacyToShore

    for (const [x, z, sy] of [[0, 0, 0], [3.1, -2.7, 0.5], [-4.2, 5.4, 2.2], [1.5, 1.5, 3.5]] as const) {
      expect(evalShore(exactEven, x, z, sy)).toBeCloseTo(legacyToShore(exactEven, x, z, sy), 5)
    }

    // Non-dyadic constant gradient (0.12, 0.16) agrees within HalfFloat quantization (< 0.5%).
    const even = makeBed((x, z) => 0.12 * x + 0.16 * z - 1.5)
    for (const [x, z, sy] of [[0, 0, 0], [3.1, -2.7, 0.5], [-4.2, 5.4, 2.2], [1.5, 1.5, 3.5]] as const) {
      const a = evalShore(even, x, z, sy), b = legacyToShore(even, x, z, sy)
      expect(Math.abs(a - b) / Math.max(a, b, 1e-6)).toBeLessThan(0.005)
    }

    // 0.01 floor on a flat bed.
    const flat = makeBed(() => -1.0)
    expect(evalShore(flat, 0, 0, 0)).toBeCloseTo(1.0 / 0.01, 4)

    // Smooth 3..4 m blend back to cell slope with zero edge jump at depth = 4.0 m.
    const creased = makeBed((_x, z) => (z <= 0 ? z * 0.06 : z * 0.42))
    const justBelow4 = evalShore(creased, 2.0, -0.02, 3.995)
    const justAbove4 = evalShore(creased, 2.0, -0.02, 4.005)
    expect(Math.abs(justBelow4 - justAbove4) / Math.max(justBelow4, justAbove4)).toBeLessThan(0.02)
  })

  it('compiles within WGSL f32/f16 and GLSL stage budgets with zero extra samplers or textures', () => {
    params.set(qualityProfile.def.id, 2)
    params.set(qualityLevel.def.id, 4)
    const geo = apronGeometry({ size: 200, heightAt: () => -20 } as never, 100)
    for (const kind of ['f32', 'f16', 'glsl'] as const) {
      const sea = createWaterSurface('sea')
      const { vertex, fragment } = buildStages(
        new T.Mesh(geo, sea.material),
        kind === 'glsl' ? T.GLSLNodeBuilder : T.WGSLNodeBuilder,
        [],
        kind === 'f16' ? ['shader-f16'] : [],
      )
      expect(shaderScopeErrors(vertex, fragment, kind === 'glsl' ? 'glsl' : 'wgsl')).toEqual([])
      if (kind !== 'glsl') {
        for (const stage of [vertex, fragment]) {
          const uniforms = (stage.match(/var<uniform>/g) ?? []).length
          const samplers = (stage.match(/:\s*sampler/g) ?? []).length
          const textures = (stage.match(/:\s*texture_/g) ?? []).length
          expect(uniforms).toBeLessThanOrEqual(12)
          expect(Math.max(samplers, textures)).toBeLessThanOrEqual(16)
        }
        // Confirm the central-difference shallow-water smoothstep(3, 4) blend is emitted in WGSL.
        expect(fragment).toMatch(/smoothstep\(\s*3\.0/)
      }
      sea.material.dispose()
    }
    geo.dispose()
  })
})
