import { Group, Mesh } from 'three/webgpu'
import { expect, it } from 'vitest'
import { drain } from '../../src/core/sliced'
import { settingsForRecipe } from '../../src/world/planetMap'
import { planetById } from '../../src/world/planetRecipes'
import { CLEAR_LANE_HALF, FLOOR_LIFT } from '../../src/world/terrain/caves/cavernShape'
import { applyRealHoleOpenings } from '../../src/world/terrain/caves/realHoles'
import { findYetiHomeCavern } from '../../src/world/terrain/caves/yetiHomeCave'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { planApproachLamps } from '../../src/world/yetiCamp/cave/approachLamps'
import { approachLightSteps, MAX_SWAY } from '../../src/world/yetiCamp/cave/approachLights'

it.each([827566, 526290])('keeps the visible posts on their solid bases and the swinging lamps out of the drive on %i', seed => {
  const data = generateTerrain(seed, settingsForRecipe(planetById('ice')!))
  sealSeam(data)
  applyRealHoleOpenings(data)
  const sampler = new HeightSampler(data)
  const ground = (x: number, z: number) => sampler.heightAt(x, z)
  const cave = findYetiHomeCavern(data)!
  const home = cave.yetiSanctuary!
  const ramp = home.snowApproach!
  const posts = planApproachLamps(cave, seed, ground)
  expect(posts.length).toBeGreaterThan(0)
  for (const mobile of [false, true]) {
    const group = new Group()
    const lights = drain(approachLightSteps(group, cave, seed, mobile, ground))
    try {
      const mesh = group.getObjectByName('Lantern posts') as Mesh
      const position = mesh.geometry.getAttribute('position')
      const swing = mesh.geometry.getAttribute('pendant')
      const anchored = new Set<number>()
      let clearance = Infinity
      for (let i = 0; i < position.count; i++) {
        const s = home.hearthS + position.getZ(i)
        const t = home.hearthT - position.getX(i)
        const y = home.hearthY + FLOOR_LIFT + position.getY(i)
        const travel = Math.hypot(swing.getX(i), swing.getY(i)) * MAX_SWAY
        clearance = Math.min(clearance, Math.abs(t - ramp.startT * s / ramp.startS) - travel)
        for (const [j, post] of posts.entries()) {
          if (y <= post.worldY && Math.hypot(s - post.s, t - post.t) <= post.postRadius) anchored.add(j)
        }
      }
      expect(anchored.size).toBe(posts.length)
      expect(clearance).toBeGreaterThan(CLEAR_LANE_HALF)
    } finally {
      lights.dispose()
      group.traverse(o => { if (o instanceof Mesh) o.geometry.dispose() })
    }
  }
})
