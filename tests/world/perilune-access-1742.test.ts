import { beforeAll, expect, it } from 'vitest'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { wrapDistance } from '../../shared/wrap'
import { initPhysics } from '../../src/core/physics'
import { MAX_DRIVABLE_RAMP_TAN } from '../../src/world/architecture/grammar'
import { entrance, lunarCircuit, recovery, gateHeight } from '../../src/world/architecture/lunarCircuit'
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
import { Quaternion, Vector3 } from 'three/webgpu'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import { followRoute, type P } from './spaceBaseDriver'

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
  const { x, z } = coursePoint(site, entrance.x, entrance.z)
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
  expect(distance).toBeLessThan(data.size / 4)
  for (const [id,gate] of [['access',entrance],['recovery',recovery]] as const) {
    const rows = roads.find(r => r.id === id)!.rows
    for (const r of rows) {
      expect(Math.hypot(r.up[0],r.up[2])/r.up[1]).toBeLessThan(MAX_DRIVABLE_RAMP_TAN)
      const [u,y,v] = r.centre
      if (Math.abs(v-gate.z) < 28) {
        expect(r.shoulder).toBe(0)
        for (const edge of [-1,1]) expect(y-ground(u+edge*(r.half+4),v)).toBeCloseTo(gateHeight)
        expect(y).toBeGreaterThan(ground(u,v))
      }
    }
  }
  const built = [{ x, z, x2: x+8, z2: z, r: 5 }]
  const moved = periluneSite(new HeightSampler({ ...data, built }))!
  const foot = coursePoint(moved, entrance.x, entrance.z)
  expect(wrapDistance(foot.x, foot.z, x, z, data.size)).toBeGreaterThan(ramp[0].half)
})

for (const kind of ['buggy','omega','cyber','rey','zorb'] as const) it.each([
  ['access',1.62], ['access',9.81], ['recovery',1.62], ['recovery',9.81],
] as const)(kind+' drives across dust and up the %s ramp at %f m/s²', (id, gravity) => {
  const { sampler, site, ground, data } = course(canonicalSeed('moon'))
  const h = harness(gravity, false)
  try {
    const { x, z } = site
    createTerrainCollider(h.world, data, x, z)
    Object.assign(h.terrain, {
      size: data.size, heightAt: sampler.heightAt.bind(sampler), normalAt: sampler.normalAt.bind(sampler),
      liquidHeightAt: () => -Infinity, liquidKindAt: () => null,
    })
    const geometry = buildSpaceBaseGeometry(site.plan!, 1, true, ground, periluneDetail(ground))
    attachSpaceBaseCollider(h.world, geometry, site, site.yaw)
    h.world.step()
    const gate = id === 'access' ? entrance : recovery
    const point = (u: number,v: number): P => {
      const pos = coursePoint(site,u,v)
      return [pos.x,sampler.heightAt(pos.x,pos.z),pos.z]
    }
    const route = [point(gate.x+(id === 'access' ? 24 : -24),gate.z+22),point(gate.x,gate.z-5)]
    const rows = lunarCircuit(ground).find(r => r.id === id)!.rows
    if (id === 'access') rows.reverse()
    for (const {centre:[u,y,v]} of rows) if (v < gate.z-18) {
      const p = coursePoint(site,u,v)
      route.push([p.x,site.y+y,p.z])
    }
    if (kind === 'zorb') {
      const start = point(gate.x,gate.z)
      const v = new MiraBuggy(h.game,h.terrain,new Vector3(start[0],start[1]+3,start[2]))
      v.isLocal = false
      v.input.zorb = true
      v.zorbView = new Quaternion().setFromAxisAngle(new Vector3(0,1,0),site.yaw)
      const seq = v.teleportSeq
      const [u,y,w] = route.at(-1)!
      const right = new Vector3(1,0,0).applyQuaternion(v.zorbView)
      for (let i=0; i<2500; i++) {
        const velocity = v.body.linvel(), pose = v.body.translation()
        const lateral = (u-pose.x)*right.x + (w-pose.z)*right.z
        const drift = velocity.x*right.x + velocity.z*right.z
        v.input.x = Math.max(-1,Math.min(1,lateral*.12-drift*.25))
        v.input.y = Math.max(-.25,Math.min(1,(10-Math.hypot(velocity.x,velocity.z))*.25))
        h.step(v)
        const p = v.body.translation()
        if (Math.hypot(u-p.x,w-p.z)<3 && p.y>y && p.y<y+6) {
          expect(v.zorbed).toBe(true)
          expect(v.teleportSeq).toBe(seq)
          return
        }
      }
      throw Error('Zorb missed the crest at '+JSON.stringify({start,end:route.at(-1),at:v.body.translation()}))
    }
    expect(followRoute(h,route,id,kind,0,gravity)).toBeNull()
  } finally { h.world.free() }
})
