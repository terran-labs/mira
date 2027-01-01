/** A band in the sea, a plugged ocean channel, a flooded beach entry, or a floor that drops a player through rock. */
import { afterEach, beforeAll, expect, it } from 'vitest'
import { createWorld, initPhysics, RAPIER } from '../../src/core/physics'
import { drain } from '../../src/core/sliced'
import { applyPlanet } from '../../src/world/planets'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import { centreline, CLEAR_LANE_TOP, toWorld } from '../../src/world/terrain/caves/cavernShape'
import { club } from '../../src/world/terrain/caves/tidalClub'
import { buildCavernVolume } from '../../src/world/terrain/caves/cavernVolume'
import { isCoastalGrotto } from '../../src/world/terrain/caves/seaCaveLayout'
import { createTerrainColliders } from '../../src/world/terrain/collider'
import { circleSteps } from '../../src/world/terrain/mireFlora/geckoSites'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { sharedTerrain } from './sharedTerrain'

beforeAll(initPhysics)
afterEach(() => { applyPlanet('volcanic', 1); snapSeaLevel() })

it.each([1, 326029, 517214])('keeps wide dry beach entrance, incoming ocean channel, and solid sculpted ledges on Mire %i', seed => {
  applyPlanet('swamp', seed)
  snapSeaLevel()
  const sea = seaLevel()
  const data = sharedTerrain(seed, currentTerrainSettings(), { sealed: true })
  const sampler = new HeightSampler(data)
  const circles = (water: number) => drain(circleSteps(sampler, () => water, [], [], []))
  const sites = circles(sea)
  const tidal = sites.filter(site => site.tidal)
  expect(sites).toHaveLength(1)
  expect(tidal).toHaveLength(1)
  expect(sites.some(site => site.kind === 'reef')).toBe(false)
  expect(sites.some(site => site.kind === 'cave' && !site.tidal)).toBe(false)
  const site = tidal[0], c = site.tidal!, hall = c.tidalHall!
  expect(isCoastalGrotto(c)).toBe(true)
  expect(circles(site.y).some(s => s.tidal)).toBe(false)
  const world = createWorld(9.81)
  try {
    createTerrainColliders(world, data)
    const { collider } = buildCavernVolume(data, c, 1)
    world.createCollider(RAPIER.ColliderDesc.trimesh(collider.vertices, collider.indices)
      .setTranslation(c.centreX, 0, c.centreZ))
    world.step()

    // A wheel or boot must meet the sculpted stone floor with full vehicle cab headroom above.
    function floor(x: number, z: number, tol = 0.22) {
      const y = site.ground(x, z)
      const ray = new RAPIER.Ray({ x, y: y + CLEAR_LANE_TOP, z }, { x: 0, y: -1, z: 0 })
      const hit = world.castRay(ray, CLEAR_LANE_TOP + 1.5, true)
      expect(hit, `miss at (${(x - site.x).toFixed(2)}, ${(z - site.z).toFixed(2)})`).not.toBeNull()
      expect(Math.abs(hit!.timeOfImpact - CLEAR_LANE_TOP), JSON.stringify({ x: x - site.x, z: z - site.z, y, toi: hit!.timeOfImpact })).toBeLessThan(tol)
      return y
    }

    // 1. Central organic stage crown matches physics exactly.
    expect(floor(site.x, site.z, 0.08)).toBe(site.y)
    for (let i = 0; i < 12; ++i) {
      const angle = i * Math.PI / 6
      // Sample in hall space. The old world-space ring sometimes passed
      // straight through the DJ booth, which now has solid contact.
      const radius = Math.sin(angle)<-.7 ? 3 : 4.4
      const {x,z} = toWorld(c,hall.s-radius*Math.sin(angle),hall.t+radius*Math.cos(angle),{x:0,z:0})
      const y = floor(x, z)
      expect(y).toBeGreaterThan(sea + 0.4)
      const roof = world.castRay(new RAPIER.Ray({ x, y: y + 0.1, z }, { x: 0, y: 1, z: 0 }), hall.height + 4, true)
      expect(roof?.timeOfImpact).toBeGreaterThan(CLEAR_LANE_TOP)
    }

    const booth=toWorld(c,hall.s+5.1,hall.t,{x:0,z:0})
    const boothHit=world.castRay(new RAPIER.Ray({...booth,y:sea+5},{x:0,y:-1,z:0}),5,true)
    expect(boothHit?.timeOfImpact).toBeLessThan(5-club.top-1)

    // 2. Wide DRY coastal beach entrance corridor (+x flank, z = 4..26) stays completely dry
    //    above sea level with solid sculpted stone collider and full cab headroom!
    for (const lx of [5.2, 7.2, 9.2]) {
      for (let lz = 4; lz <= 26; lz += 3) {
        const p = toWorld(c, hall.s - lz, hall.t + lx, { x: 0, z: 0 })
        const y = floor(p.x, p.z)
        expect(y, `dry entrance at local (${lx}, ${lz})`).toBeGreaterThan(sea + 0.4)
      }
    }

    // 3. Incoming real ocean channel along the centreline stays open below sea level right into the cave.
    for (let s = -c.apron; s <= c.length; s += 4) {
      const t = centreline(c, s)
      const { x, z } = toWorld(c, s, t, { x: 0, z: 0 })
      expect(sampler.heightAt(x, z), `ocean channel at s=${s}`).toBeLessThan(sea)
    }
    const inlet = toWorld(c, c.length, c.bend, { x: 0, z: 0 })
    expect(sampler.heightAt(inlet.x, inlet.z)).toBeLessThan(sea - 3.5)

    // 4. Wide dry interior perimeter promenade around the right & back stays solid and dry.
    for (const [lx, lz] of [[10.2, 4.0], [10.8, 0.0], [10.2, -5.0], [6.5, -9.8], [0.0, -11.0]]) {
      const p = toWorld(c, hall.s - lz, hall.t + lx, { x: 0, z: 0 })
      const y = floor(p.x, p.z)
      expect(y, `interior drive promenade at (${lx}, ${lz})`).toBeGreaterThan(sea + 0.45)
    }
  } finally {
    world.free()
  }
})

it('leaves other ocean worlds without a Mire hall or band', () => {
  applyPlanet('archipelago', 7)
  snapSeaLevel()
  const data = sharedTerrain(7, currentTerrainSettings(), { sealed: true })
  expect(data.caverns?.some(c => c.tidalHall)).toBe(false)
  expect(drain(circleSteps(new HeightSampler(data), seaLevel, [], [], []))).toEqual([])
})
