/**
 * Ice under a lead's water on a phone (#1019), src/world/terrain/sunkIce.ts.
 *
 * The bugs these catch: the water closing over a slab's wall, so the slab is a white sheet on black water;
 * the wall shown where there is none (past the near rim of the slab a player stands on, or at a turn or
 * lean the slab does not have); and the edge distance, with its loop over every lead, worked out twice.
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { qualityProfile } from '../../src/core/quality'
import { updateCurve } from '../../src/world/curve'
import { Floes } from '../../src/world/terrain/floes/Floes'
import { FLOE_SHAPES, floeInside } from '../../src/world/terrain/floes/shape'
import { FLOE_FREEBOARD, FLOE_THICKNESS, type FloePlan } from '../../src/world/terrain/floes/plan'
import { seaLeadSlabs } from '../../src/world/terrain/seaIce'
import { SLABS, SUNK_SIZE, clearSlab, setSlab, slabDepthCpu } from '../../src/world/terrain/sunkIce'
import { createLeadWater } from '../../src/world/terrain/volcanics'

afterEach(() => { params.set(qualityProfile.def.id, qualityProfile.def.default) })

const vecs = () => Array.from({ length: SUNK_SIZE + 3 }, () => new THREE.Vector4())
/** Metres (x, z) lies inside the slab's outline. */
const inside = (shape: number, r: number, yaw: number, x: number, z: number): number => {
  const c = Math.cos(yaw), s = Math.sin(yaw)
  return floeInside(shape, (x * c + z * s) / r, (-x * s + z * c) / r) * r
}

describe('ice under the water on a phone', () => {
  it('is found where the line of sight meets the wall, on every shape, size and turn', () => {
    const data = vecs()
    let seen = 0, worst = 0
    for (let shape = 0; shape < FLOE_SHAPES; shape++) for (const r of [6, 15, 40]) for (const yaw of [0, 0.7, 2.9, -2]) {
      const slot = shape % SLABS, cx = 300 + 7 * shape, cz = -180
      for (let s = 0; s < SLABS; s++) clearSlab(data, 3, s)
      setSlab(data, 3, slot, shape, cx, cz, r, yaw, 0.5, 0, 0)
      for (let b = 0; b < 48; b++) for (const down of [0.35, 0.6, 1]) {
        // An eye outside the slab, looking at its middle: the water it sees the wall through lies before the rim.
        const a = b * Math.PI / 24, ux = Math.cos(a), uz = Math.sin(a)
        let rim = r; while (rim > 0 && inside(shape, r, yaw, ux * rim, uz * rim) < 0) rim -= 0.005
        for (const depth of [0.1, 0.4, 0.8]) {
          const out = rim + depth / Math.tan(down)
          const found = slabDepthCpu(data, 3, cx + ux * out, cz + uz * out, ux * Math.cos(down), Math.sin(down), uz * Math.cos(down))
          worst = Math.max(worst, Math.abs(found - depth)); seen++
        }
      }
    }
    expect(seen).toBe(FLOE_SHAPES * 3 * 4 * 48 * 3 * 3)
    // On a slab 80 metres across. A third of a metre of this water hides a twentieth of what is under it.
    expect(worst).toBeLessThan(0.4)
  })

  it('is not found looking away from the slab, below its foot, or with no slab near', () => {
    const data = vecs(), r = 20, eye = (down: number, way: number) => [way * Math.cos(down), Math.sin(down), 0] as const
    for (let s = 0; s < SLABS; s++) clearSlab(data, 0, s)
    expect(slabDepthCpu(data, 0, 0, 0, ...eye(0.5, 1))).toBeGreaterThan(1000)
    setSlab(data, 0, 2, 1, 0, 0, r, 0, 0.5, 0, 0)
    let rim = r; while (inside(1, r, 0, rim, 0) < 0) rim -= 0.005
    // From the slab, over its near rim: the open sea.
    expect(slabDepthCpu(data, 0, rim + 0.3, 0, ...eye(0.5, -1))).toBeGreaterThan(1000)
    // The line of sight passes under the foot, which is less than the slab's thickness down.
    expect(slabDepthCpu(data, 0, rim + (FLOE_THICKNESS - 0.4) / Math.tan(0.8), 0, ...eye(0.8, 1))).toBeGreaterThan(1000)
    expect(slabDepthCpu(data, 0, 200, 0, ...eye(0.5, 1))).toBeGreaterThan(1000)
  })

  it('is the slab\'s own top where a lean has put its rim under water', () => {
    const data = vecs(), r = 10, lean = 0.12
    for (let s = 0; s < SLABS; s++) clearSlab(data, 0, s)
    setSlab(data, 0, 0, 2, 50, 50, r, 1.1, 0.5, -lean, 0)
    const eye = [0.8, 0.6, 0] as const
    expect(slabDepthCpu(data, 0, 50 + 6.5, 50, ...eye)).toBeCloseTo(6.5 * lean - 0.5, 5)
    // The other side stands clear of the sea.
    expect(slabDepthCpu(data, 0, 50 - 5, 50, ...eye)).toBe(0)
  })

  it('is told of the slabs nearest the camera as they lie, over the edge of the world map too, and of none once they are gone', () => {
    params.set(qualityProfile.def.id, 1)
    const water = createLeadWater(), size = 2048, n = 7
    // A row of slabs over the seam: the camera beside the fourth.
    const f32 = (f: (i: number) => number) => Float32Array.from({ length: n }, (_, i) => f(i))
    const plan: FloePlan = { count: n, size, sea: 3, homeX: Float64Array.from({ length: n }, (_, i) => ((900 + 50 * i + 1024) % size) - 1024), homeZ: new Float64Array(n), radius: f32(i => 8 + i),
      shape: Uint8Array.from({ length: n }, (_, i) => i % FLOE_SHAPES), amp: f32(() => 0), rate: f32(() => 0), phaseA: f32(() => 0), phaseB: f32(() => 0), yaw: f32(i => i * 0.9), swing: f32(() => 0), swingRate: f32(() => 0), swingPhase: f32(() => 0) }
    const camera = new THREE.Vector3(1050, 6, 30)
    updateCurve(camera, size)
    const floes = new Floes(new THREE.Scene(), { plan: () => plan, revision: () => 1, roomTime: () => 0, riders: () => [], view: out => out.copy(camera),
      tuning: () => ({ tipGiant: 3, tipSmall: 8, refMass: 100, period: 3, damping: 0.5, giantRadius: 40, gravity: 9.81 }) }, null)
    try {
      floes.update()
      const { data, base } = seaLeadSlabs()!, down = 0.6
      // From the camera's side, each of the four nearest shows its wall 40 cm down, on the camera's side of the seam.
      for (const i of [2, 3, 4, 5]) {
        const x = 900 + 50 * i, r = plan.radius[i], yaw = plan.yaw[i]
        let rim = r; while (inside(plan.shape[i], r, yaw, 0, rim) < 0) rim -= 0.005
        const found = slabDepthCpu(data, base, x, rim + 0.4 / Math.tan(down), 0, Math.sin(down), Math.cos(down))
        expect(Math.abs(found - 0.4), `slab ${i}`).toBeLessThan(0.4)
      }
      expect(data[base + 3].getComponent(0)).toBeCloseTo(FLOE_FREEBOARD, 1)
      floes.dispose()
      expect(slabDepthCpu(data, base, 1050, 0, 0, 1, 0)).toBeGreaterThan(1000)
    } finally { water.material.dispose() }
  })
})
