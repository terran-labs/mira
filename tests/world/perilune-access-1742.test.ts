import { beforeAll, expect, it } from 'vitest'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { wrapDistance } from '../../shared/wrap'
import { initPhysics } from '../../src/core/physics'
import { MAX_DRIVABLE_RAMP_TAN } from '../../src/world/architecture/grammar'
import { entrance, lunarCircuit, offset, type Point } from '../../src/world/architecture/lunarCircuit'
import { attachSpaceBaseCollider, buildSpaceBaseGeometry } from '../../src/world/architecture/meshBuilder'
import { periluneDetail, periluneSite } from '../../src/world/architecture/perilune'
import { settingsForRecipe } from '../../src/world/planetMap'
import { planetById } from '../../src/world/planetRecipes'
import { createTerrainCollider } from '../../src/world/terrain/collider'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { materializationPointOf } from '../../src/world/terrain/spawn'
import { harness } from '../vehicles2/harness'
import { sharedTerrain } from './sharedTerrain'
import { followRoute } from './spaceBaseDriver'

beforeAll(initPhysics)
function course(seed: number) {
  const data = sharedTerrain(seed, settingsForRecipe(planetById('moon')!))
  const sampler = new HeightSampler(data)
  const site = periluneSite(sampler)!
  const ground = (x: number, z: number) => sampler.heightAt(site.x + x, site.z + z) - site.y
  const roads = lunarCircuit(ground)
  const ramp = roads.find(r => r.id === 'access')!.rows
  return { data, sampler, site, ground, roads, ramp }
}

it.each([canonicalSeed('moon'), 42, 219, 553386, 333409])('keeps the entrance on the launch side of Moon %i', seed => {
  const { data, sampler, site, ground, roads, ramp } = course(seed)
  const pad = materializationPointOf(sampler)
  const toe = ramp[0]
  const x = site.x + toe.centre[0], z = site.z + toe.centre[2]
  const distance = wrapDistance(x, z, pad.x, pad.z, data.size)
  console.log({ seed, distance, rise: -toe.centre[1], peakGrade: Math.max(...ramp.map(r => Math.hypot(r.up[0], r.up[2])/r.up[1])) })
  expect(distance).toBeLessThan(data.size / 4)
  for (let i = -16; i <= 16; i++) {
    const [a, h, b] = offset(toe, toe.half * i / 16)
    expect(h).toBeLessThan(ground(a, b))
  }
  for (const r of ramp) expect(Math.hypot(r.up[0], r.up[2])/r.up[1]).toBeLessThan(MAX_DRIVABLE_RAMP_TAN)
  const junction = roads.find(r => r.id === 'apron')!.rows[0]
  const top = ramp.at(-1)!
  expect(top.centre[1]).toBe(0)
  expect(top.up[1]).toBe(1)
  for (const edge of [-top.half, top.half]) {
    const [a, , b] = offset(top, edge)
    expect(b).toBeCloseTo(junction.centre[2])
    expect(Math.abs(a-junction.centre[0])).toBeLessThan(junction.half)
  }
  const built = [{ x, z, x2: x+8, z2: z, r: 5 }]
  const moved = periluneSite(new HeightSampler({ ...data, built }))!
  expect(wrapDistance(moved.x+entrance.x, moved.z+entrance.z, x, z, data.size)).toBeGreaterThan(toe.half)
})

it.each([1.62, 3.72])('drives the Buggy from dust onto the track apron at %f m/s²', gravity => {
  const { sampler, site, ground, ramp, data } = course(canonicalSeed('moon'))
  const h = harness(gravity, false)
  try {
    const { x, y, z } = site
    createTerrainCollider(h.world, data, x, z)
    Object.assign(h.terrain, {
      size: data.size, heightAt: sampler.heightAt.bind(sampler), normalAt: sampler.normalAt.bind(sampler),
      liquidHeightAt: () => -Infinity, liquidKindAt: () => null,
    })
    const geometry = buildSpaceBaseGeometry(site.plan!, 1, true, ground, periluneDetail(ground))
    attachSpaceBaseCollider(h.world, geometry, site)
    const route = ramp.map(({ centre: [u, v, w] }): Point => [x+u, y+v, z+w])
    const [start, , lane] = route[0]
    route.unshift([start+15, sampler.heightAt(start+15, lane), lane])
    const [end, , apron] = route.at(-1)!
    route.push([end, y, apron-13])
    expect(followRoute(h, route, 'Perilune entrance', 'buggy', 0, gravity)).toBeNull()
  } finally { h.world.free() }
})
