import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { bigfootSpecies, createBigfoot } from '../../src/world/creatures/bigfoot'
import { ALPINE_SIERRA_SETTINGS } from '../../shared/alpineSierra'
import { planBigfoot } from '../../src/world/creatures/bigfootTrail'
import { creaturePose, newCreaturePose } from '../../src/world/creatures/pose'
import { settingsForRecipe } from '../../src/world/planetMap'
import { planetById } from '../../src/world/planetRecipes'
import { hourWhere } from '../../src/world/sky/hourWhere'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { sharedTerrain } from './sharedTerrain'

describe('Alpine tree line', () => {
  it('crosses the view of a parked driver at local dusk and walks behind a real tree', () => {
    const alpine = planetById('alpine')!
    const settings = settingsForRecipe({ ...alpine, values: { ...alpine.values, ...ALPINE_SIERRA_SETTINGS } })
    const data = sharedTerrain(373048, settings)
    const ctx = { data, sampler: new HeightSampler(data) }
    const trail = planBigfoot(ctx)
    if (!trail) throw Error('No walkable forest edge in the Alpine study')
    const { plan, world, group, member, tree, parking, crossing, dusk, line } = trail
    const start = crossing - group.phase
    const speed = member.spec.species.walk.speed
    const pose = newCreaturePose(2)
    expect(hourWhere(line.x, data.size, start)).toBeCloseTo(dusk)
    expect(planBigfoot(ctx)?.member.legs).toEqual(member.legs)
    let left = false, right = false, behind = false
    const dx = tree.x - parking.x, dz = tree.z - parking.z
    const out = member.legs[0], cruiseEnd = out.start + out.pre + out.move - out.ramp
    for (let i = 0; i < (cruiseEnd - crossing) * 20; i++) {
      creaturePose(plan, 0, 0, start + i/20, world.ground, pose)
      expect(pose.speed).toBeCloseTo(speed)
      expect(world.clear?.(pose.x, pose.z, member.spec.species.radius)).toBe(true)
      const x = pose.x - parking.x, z = pose.z - parking.z
      const side = (dx*z - dz*x) / Math.hypot(dx, dz)
      left ||= side < -1
      right ||= side > 1
      behind ||= Math.abs(side) < .06 && dx*x + dz*z > dx*dx + dz*dz
    }
    expect(left && behind && right).toBe(true)
    console.info('Alpine crossing', { seed: data.seed, tree, parking, start, dusk })
  })

  it('keeps walking through the glance and lands on the same pose when scrubbed', () => {
    for (const study of [0, 1, 2] as const) {
      const model = createBigfoot({ study })
      try {
        const species = bigfootSpecies(study)
        const head = model.root.getObjectByName('Skull')!
        const facing = () => new THREE.Vector3(1, 0, 0).transformDirection(head.matrixWorld)
        const pose = (t: number) => {
          model.update(t)
          model.object.updateMatrixWorld(true)
          return facing()
        }
        const before = pose(6.5), z = model.root.position.z
        const turned = pose(8.5)
        expect(model.root.position.z - z).toBeCloseTo(2 * species.walk.speed)
        expect(before.dot(turned)).toBeLessThan(.7)
        pose(.3)
        expect(pose(8.5).distanceTo(turned)).toBeLessThan(1e-5)
        expect(species.fast.speed).toBe(species.walk.speed)
      } finally { model.dispose() }
    }
  })

  it('shows the same walker at all distances within the family budget', () => {
    for (const mobile of [false, true]) {
      const model = createBigfoot({ mobile })
      try {
        for (const level of [0, 1, 2] as const) {
          model.setLevel(level)
          const shown = model.object.children.filter(m => m instanceof THREE.SkinnedMesh && m.visible)
          expect(shown.length).toBeGreaterThan(0)
          expect(model.triangles[level]).toBeLessThanOrEqual([mobile ? 9000 : 24000, 3000, 1300][level])
        }
      } finally { model.dispose() }
    }
  })
})
