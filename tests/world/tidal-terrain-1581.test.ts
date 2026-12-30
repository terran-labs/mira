/** A band in the sea, a plugged channel or a floor that drops a player through the rock. */
import { afterEach, beforeAll, expect, it } from 'vitest'
import { createWorld, initPhysics, RAPIER } from '../../src/core/physics'
import { drain } from '../../src/core/sliced'
import { applyPlanet } from '../../src/world/planets'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import { centreline, CLEAR_LANE_HALF, CLEAR_LANE_TOP, toWorld } from '../../src/world/terrain/caves/cavernShape'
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

it.each([1, 326029, 517214])('keeps the full water circuit between solid raised curbs on Mire %i', seed => {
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
    // A wheel or boot must meet precisely the ground the geckos stand on.
    // Cast from cab height so a low rock in the way fails the same check.
    function floor(x: number, z: number) {
      const y = site.ground(x, z)
      const ray = new RAPIER.Ray({ x, y: y + CLEAR_LANE_TOP, z }, { x: 0, y: -1, z: 0 })
      expect(world.castRay(ray, CLEAR_LANE_TOP + 1, true)?.timeOfImpact, JSON.stringify({x:x-site.x,z:z-site.z,y})).toBeCloseTo(CLEAR_LANE_TOP, 2)
      return y
    }
    expect(floor(site.x, site.z)).toBe(site.y)
    for (let i = 0; i < 16; ++i) {
      const angle = i * Math.PI / 8
      const x = site.x + 5.6 * Math.cos(angle), z = site.z + 5.6 * Math.sin(angle)
      const y = floor(x, z)
      expect(y).toBeGreaterThan(sea)
      expect(site.canStand!(x, z, .25)).toBe(true)
      const roof = world.castRay(new RAPIER.Ray({ x, y: y + .1, z }, { x: 0, y: 1, z: 0 }), hall.height, true)
      expect(roof?.timeOfImpact).toBeGreaterThan(CLEAR_LANE_TOP)
    }
    for (let i=0;i<72;i++) {
      const a=i*Math.PI/36, dx=Math.sin(a), dz=Math.cos(a)
      for (const r of [club.road-2.4,club.road,club.road+2.4]) {
        const p = toWorld(c,hall.s-r*dz,hall.t+r*dx,{x:0,z:0})
        const y = floor(p.x,p.z)
        expect(y).toBeLessThan(sea)
        expect(y).toBeGreaterThan(sea-.4)
      }
      const p = toWorld(c,hall.s-club.road*dz,hall.t+club.road*dx,{x:0,z:0})
      for (const side of [-1,1]) {
        if (side>0 && dz>Math.cos(club.gate)) continue
        const dir={x:-side*(c.dirX*dz+c.dirZ*dx),y:0,z:side*(c.dirX*dx-c.dirZ*dz)}
        const ray=new RAPIER.Ray({...p,y:sea+.6},dir)
        const hit=world.castRay(ray,4,true)
        expect(hit?.timeOfImpact).toBeGreaterThan(2.4)
        expect(hit?.timeOfImpact).toBeLessThan(3)
      }
    }
    for (const offset of [-CLEAR_LANE_HALF, 0, CLEAR_LANE_HALF]) {
      for (let s = -c.apron; s <= hall.s-club.road; ++s) {
        const t = s <= c.length ? centreline(c, s) : c.bend + (hall.t - c.bend) * (s - c.length) / (hall.s - c.length)
        const { x, z } = toWorld(c, s, t + offset, { x: 0, z: 0 })
        const y = floor(x, z)
        if (s <= c.length) expect(y).toBeLessThan(sea)
      }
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
