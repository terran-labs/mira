/**
 * The blades of glass round the open shaft of a great cave (#1999). They are thinner than the field's cells, so they are added to
 * the rock by hand, and three things can go wrong that the field cannot prevent: one that hangs in the air, one that stands in
 * the way of whoever falls down the shaft or drives under it, and one that is drawn but not met.
 */
import { describe, expect, it } from 'vitest'
import type { CavernRockMesh } from '../../src/world/terrain/caves/cavernVolume'
import { raisePlan, deepFloorAt } from '../../src/world/terrain/caves/deep/deepPlan'
import { deepCavity } from '../../src/world/terrain/caves/deep/deepRock'
import { deepSystem } from '../../src/world/terrain/caves/deep/deepSystem'
import { glassBlades, growGlassBlades } from '../../src/world/terrain/caves/deep/glassBlades'

const bare = (): CavernRockMesh => ({
  positions: new Float32Array(3), normals: new Float32Array([0, -1, 0]), volcanic: new Float32Array(1), skin: new Float32Array(1), occlusion: new Float32Array([0.4]),
  ao: new Float32Array(1), fill: new Float32Array([0.7]), mouth: new Float32Array(1), glow: new Float32Array(1), indices: new Uint32Array(0),
})

describe('the glass blades of a great cave', () => {
  it.each([1, 77123, 255104, 900001])('hang from rock, clear of the shaft, the fall and every way, with seed %i', seed => {
    const plan = raisePlan(deepSystem('whole'), 52), shaft = plan.shafts[0], fall = plan.falls[0], blades = glassBlades(plan, seed)
    expect(blades.length).toBeGreaterThan(15)
    for (const b of blades) {
      for (const e of [-0.8, 0, 0.8]) expect(deepCavity(plan, seed, b.s + b.acrossS * b.wide * e, b.t + b.acrossT * b.wide * e, b.top), 'its root').toBeGreaterThan(0)
      expect(b.roof - b.long - deepFloorAt(plan, b.s, b.t), 'its tip over the floor').toBeGreaterThan(13)
      expect(Math.hypot(b.s - shaft.s, b.t - shaft.t) - b.wide, 'the shaft').toBeGreaterThan(shaft.radius)
      if (Math.abs(b.t - fall.t) < fall.width / 2) expect(Math.abs(b.s - fall.s), 'the fall').toBeGreaterThan(5)
    }
  })

  it('are one mesh with the rock, with its numbers, and the same each time', () => {
    const c = { x: 0, z: 0, dirX: 0, dirZ: 1, centreX: 40, centreZ: 210, seed: 77123, deep: deepSystem('whole') }
    for (const [voxel, most] of [[1, 3500], [1.75, 1500]]) {
      const a = bare(), b = bare(), n = growGlassBlades(c, a, voxel)
      growGlassBlades(c, b, voxel)
      expect(a).toEqual(b)
      expect(n).toBeLessThan(most)
      expect(a.indices.length).toBe(3 * n)
      expect(Math.max(...a.indices)).toBeLessThan(a.skin.length)
      for (const k of ['volcanic', 'skin', 'occlusion', 'ao', 'fill', 'mouth', 'glow'] as const) expect(a[k].length, k).toBe(a.positions.length / 3)
      expect(a.fill.every(f => f === a.fill[0])).toBe(true)
      for (let v = 0; v < a.skin.length; v++) expect(Math.hypot(a.normals[3 * v], a.normals[3 * v + 1], a.normals[3 * v + 2])).toBeCloseTo(1, 3)
      expect(a.positions.every(Number.isFinite)).toBe(true)
    }
  })
})
