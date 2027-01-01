import { beforeAll, expect, it } from 'vitest'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { wrapDistance } from '../../shared/wrap'
import { initPhysics } from '../../src/core/physics'
import { MAX_DRIVABLE_RAMP_TAN } from '../../src/world/architecture/grammar'
import { entrance, lunarCircuit, recovery, offset, type Point } from '../../src/world/architecture/lunarCircuit'
import { attachSpaceBaseCollider, buildSpaceBaseGeometry } from '../../src/world/architecture/meshBuilder'
import { coursePoint, periluneDetail, periluneSite } from '../../src/world/architecture/perilune'
import { settingsForRecipe } from '../../src/world/planetMap'
import { planetById } from '../../src/world/planetRecipes'
import { createTerrainCollider } from '../../src/world/terrain/collider'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { alienSite } from '../../src/world/moonAlienBase/site'
import { moonMarkerSite } from '../../src/world/terrain/moonMarkerLayout'
import { materializationPointOf } from '../../src/world/terrain/spawn'
import { harness } from '../vehicles2/harness'
import { sharedTerrain } from './sharedTerrain'
import { Vector3 } from 'three/webgpu'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'

beforeAll(initPhysics)
function course(seed: number) {
  const data = sharedTerrain(seed, settingsForRecipe(planetById('moon')!))
  const sampler = new HeightSampler(data)
  const site = periluneSite(sampler)!
  const ground = (u: number, v: number) => {
    const { x, z } = coursePoint(site, u, v)
    return sampler.heightAt(x, z) - site.y
  }
  const roads = lunarCircuit(ground)
  const ramp = roads.find(r => r.id === 'access')!.rows
  return { data, sampler, site, ground, roads, ramp }
}

it.each([canonicalSeed('moon'), 23956, 42, 219, 553386, 333409])('keeps the entrance on the launch side of Moon %i', seed => {
  const { data, sampler, site, ground, roads, ramp } = course(seed)
  const pad = materializationPointOf(sampler)
  const toe = ramp[0]
  const { x, z } = coursePoint(site, toe.centre[0], toe.centre[2])
  const distance = wrapDistance(x, z, pad.x, pad.z, data.size)
  const human = data.spaceBases![0], alien = alienSite(sampler, moonMarkerSite(data))!
  const from = (p: { x: number; z: number }, a: number, b: number) => {
    const point = coursePoint(site,a,b)
    return wrapDistance(point.x, point.z, p.x, p.z, data.size)
  }
  const nearest = (p: { x: number; z: number }) => {
    let d = Infinity
    for (const { rows } of roads) for (const r of rows) {
      d = Math.min(d, from(p, r.centre[0], r.centre[2])-r.half)
    }
    return d
  }
  const humanDistance = from(human, 0, 0), alienDistance = from(alien, 0, 0)
  console.log({ seed, distance, humanDistance, alienDistance, nearestAlien: nearest(alien) })
  expect(humanDistance).toBeLessThan(alienDistance)
  expect(distance).toBeLessThan(nearest(alien))
  expect(nearest(pad)).toBeGreaterThanOrEqual(120)
  const recovery = roads.find(r => r.id === 'recovery')!.rows
  const [rx, , rz] = recovery[0].centre
  for (const edge of [-1,0,1]) {
    expect(recovery[0].centre[1]).toBeLessThan(ground(rx+edge*recovery[0].half,rz))
  }
  for (const r of recovery) expect(Math.hypot(r.up[0], r.up[2])/r.up[1]).toBeLessThan(MAX_DRIVABLE_RAMP_TAN)
  expect(recovery.at(-1)!.centre[1]).toBeCloseTo(0)
  expect(recovery.at(-1)!.centre[2]).toBeCloseTo(ramp.at(-1)!.centre[2])
  expect(distance).toBeLessThan(data.size / 4)
  for (let i = -16; i <= 16; i++) {
    const [a, h, b] = offset(toe, toe.half * i / 16)
    expect(h).toBeLessThan(ground(a, b))
  }
  for (const r of ramp) expect(Math.hypot(r.up[0], r.up[2])/r.up[1]).toBeLessThan(MAX_DRIVABLE_RAMP_TAN)
  const junction = roads.find(r => r.id === 'apron')!.rows[0]
  const top = ramp.at(-1)!
  expect(top.centre[1]).toBeCloseTo(0)
  expect(top.up[1]).toBe(1)
  for (const edge of [-top.half, top.half]) {
    const [a, , b] = offset(top, edge)
    expect(b).toBeCloseTo(junction.centre[2])
    expect(Math.abs(a-junction.centre[0])).toBeLessThan(junction.half)
  }
  const built = [{ x, z, x2: x+8, z2: z, r: 5 }]
  const moved = periluneSite(new HeightSampler({ ...data, built }))!
  const foot = coursePoint(moved, entrance.x, entrance.z)
  expect(wrapDistance(foot.x, foot.z, x, z, data.size)).toBeGreaterThan(toe.half)
})

it.each([
  ['access',1.62], ['access',3.72], ['access',9.81], ['recovery',1.62], ['recovery',9.81],
] as const)('drives the Buggy from dust up the %s ramp at %f m/s²', (id, gravity) => {
  const { sampler, site, ground, roads, data } = course(canonicalSeed('moon'))
  const ramp = roads.find(r => r.id === id)!.rows
  const h = harness(gravity, false)
  try {
    const { x, y, z } = site
    createTerrainCollider(h.world, data, x, z)
    Object.assign(h.terrain, {
      size: data.size, heightAt: sampler.heightAt.bind(sampler), normalAt: sampler.normalAt.bind(sampler),
      liquidHeightAt: () => -Infinity, liquidKindAt: () => null,
    })
    const geometry = buildSpaceBaseGeometry(site.plan!, 1, true, ground, periluneDetail(ground))
    attachSpaceBaseCollider(h.world, geometry, site, site.yaw)
    const point = (u: number, v: number, w: number): Point => {
      const pos = coursePoint(site,u,w)
      return [pos.x, y+v, pos.z]
    }
    const route = ramp.map(({ centre }): Point => point(...centre))
    const start = id === 'access' ? point(entrance.x+15,0,entrance.z) : point(recovery.x,0,recovery.z-15)
    start[1] = sampler.heightAt(start[0],start[2])
    route.unshift(start)
    const [end, , apron] = ramp.at(-1)!.centre
    route.push(point(end, 0, apron-13))
    h.world.step()
    const buggy = new MiraBuggy(h.game, h.terrain, new Vector3(start[0], start[1]+1, start[2]))
    buggy.isLocal = false
    const yaw = site.yaw + (id === 'access' ? Math.PI/2 : Math.PI)
    buggy.body.setRotation({ x: 0, y: Math.sin(yaw/2), z: 0, w: Math.cos(yaw/2) }, true)
    h.step(buggy, 90)
    const direction = new Vector3()
    let next = 1
    for (let step = 0; step < 6000; step++) {
      const p = buggy.body.translation()
      const distance = (i: number) => Math.hypot(p.x - route[i][0], p.z - route[i][2])
      while (next < route.length-1 && distance(next+1) < distance(next)) next++
      if (distance(route.length-1) < 5 && Math.abs(p.y-y) < 2) return
      // Steer towards a point about 17 m ahead, leaving room to correct for wheel slip.
      const goal = route[Math.min(next+4, route.length-1)]
      direction.set(0, 0, -1).applyQuaternion(buggy.body.rotation())
      const dx = goal[0]-p.x, dz = goal[2]-p.z
      const error = Math.atan2(direction.x*dz-direction.z*dx, direction.x*dx+direction.z*dz)
      const v = buggy.body.linvel()
      buggy.input.x = Math.max(-1, Math.min(1, error))
      buggy.input.y = Math.max(-.25, Math.min(.8, (9-Math.hypot(v.x,v.z))*.16))
      if (distance(next) > 20 || p.y < route[next][1]-3) break
      h.step(buggy)
    }
    throw new Error('Buggy left the ramp at row '+next+' of '+route.length)
  } finally { h.world.free() }
})
