import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { Trees } from '../../src/world/terrain/trees'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { sharedTerrain } from './sharedTerrain'
import { SPECIES } from '../../src/world/terrain/forest'
import { expect, it } from 'vitest'
import { FIXED_DT } from '../../src/core/physics'
import { spawn } from '../vehicles/miraScenarios'
import { SpringFlora, mushroomShapes, reefShapes, shrubShapes } from '../../src/world/terrain/springFlora'
import { buildReefShape, REEF_KIND } from '../../src/world/terrain/reefShapes'
import { floraBend } from '../../shared/previewParams'

const shapes = {
  mushroom: () => mushroomShapes(2.2, 0.26, 1),
  coral: () => reefShapes(buildReefShape(REEF_KIND.tubeCoral, 1).hulls, 0.7, 0.65),
  bush: () => shrubShapes(1.5, 1.1),
}

it.each(Object.entries(shapes))('a buggy bends and clears a physical %s', async (_, makeShapes) => {
  const { bed, b } = await spawn()
  const flora = new SpringFlora(bed.game.world, 1024)
  let peakBend = 0, peakRise = 0, peakPitchRoll = 0
  try {
    bed.run(1)
    const restY = b.body.translation().y
    flora.register({ x: 0.15, y: 0, z: -8, yaw: 0, radius: 6, visible: () => true, shapes: makeShapes,
      draw: q => { peakBend = Math.max(peakBend, 2 * Math.acos(q.w)) } })
    b.body.setLinvel({ x: 0, y: 0, z: -16 }, true)
    bed.run(2, () => {
      flora.step(b.body, FIXED_DT)
      const p = b.body.translation(), v = b.body.linvel(), q = b.body.rotation(), w = b.body.angvel()
      expect([p.x,p.y,p.z,v.x,v.y,v.z,q.x,q.y,q.z,q.w,w.x,w.y,w.z].every(Number.isFinite)).toBe(true)
      expect(p.y).toBeGreaterThan(0)
      peakRise = Math.max(peakRise, p.y - restY)
      peakPitchRoll = Math.max(peakPitchRoll, Math.hypot(q.x, q.z))
    })
    expect(peakBend).toBeGreaterThan(floraBend.value / 2)
    expect(peakRise).toBeGreaterThan(restY)
    expect(peakPitchRoll).toBeGreaterThan(0.1)
    expect(b.body.translation().z).toBeLessThan(-8)
  } finally { flora.dispose(); b.dispose(); bed.game.world.free() }
})

it('keeps bushes passable with spring physics off and removes their colliders when switched back', async () => {
  const { bed, b } = await spawn()
  const data = { ...sharedTerrain(1, currentTerrainSettings(), { resolution: 33 }),
    trees: new Float32Array([0, 0, -4, 1, SPECIES.bush]) }
  const setting = 'world.scenerySpringPhysics', saved = params.get(setting)!.value
  params.set(setting, 0)
  const world = bed.game.world, baseline = world.colliders.len()
  const trees = new Trees(bed.game.scene, new HeightSampler(data), new THREE.PerspectiveCamera(), world)
  try {
    for (const enabled of [0, 1, 0]) {
      params.set(setting, enabled)
      trees.syncColliders(0, 0)
      trees.interact(b.body, FIXED_DT)
      expect(world.colliders.len()).toBe(baseline + enabled)
    }
  } finally {
    trees.dispose()
    params.set(setting, saved)
    b.dispose()
    world.free()
  }
})
