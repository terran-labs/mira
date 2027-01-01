/**
 * What a player would hit if this failed: two players in one room find the Moon's stone in
 * different places or not at all, its sign looks away from Alpine or into a hill that hides it,
 * it floats or lies buried, a vehicle drives straight through it, or bots pile up against it (#1100).
 */
import { afterEach, beforeAll, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { RAPIER, createWorld, initPhysics } from '../../src/core/physics'
import { applyPlanet, PLANETS } from '../../src/world/planets'
import { planetDayLength } from '../../src/world/sky/dayCycle'
import { surfaceSky } from '../../src/world/sky/ephemeris'
import { solarCoordinates } from '../../src/world/sky/skyMath'
import { sunAzimuth, sunSpatialScale, sunTilt } from '../../src/world/sky/skyParams'
import { MoonMarker } from '../../src/world/terrain/MoonMarker'
import { MARKER, moonMarkerSite } from '../../src/world/terrain/moonMarkerLayout'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { SCULPT, type SculptStamp } from '../../src/world/terrain/sculpt'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { sharedTerrain } from './sharedTerrain'

beforeAll(initPhysics)
afterEach(() => { applyPlanet('volcanic', 1) })

/** The public Moon, by the rule that gives it its seed, an ordinary one, and one whose stone once stood behind a hill. */
const SEEDS = [canonicalSeed('moon'), 219, 333409]
const moon = (seed: number) => {
  applyPlanet('moon', seed)
  return sharedTerrain(seed, currentTerrainSettings())
}

it.each(SEEDS)('Moon %i has one stone, on the ground, facing Alpine at every hour', seed => {
  const data = moon(seed), site = moonMarkerSite(data)!
  expect(moonMarkerSite(structuredClone(data)), 'another player builds the same one').toEqual(site)
  const ground = new HeightSampler(data), at = { longitude: 0, latitude: 0 }
  solarCoordinates(site.x, site.z, data.size, sunSpatialScale.value, sunTilt.value, at)
  for (let hour = 0; hour < 24; hour++) {
    const now = 1_798_000_000 + hour / 24 * planetDayLength('moon')
    const { direction, radius } = surfaceSky('moon', now, hour, at.latitude * 180 / Math.PI, sunAzimuth.value, [0, 0, 0], at.longitude)
      .find(body => body.id === 'alpine')!
    const level = Math.hypot(direction[0], direction[2])
    // From a driver's eye at the sign, the whole of Alpine stands clear of every hill toward it.
    const foot = Math.tan(Math.asin(direction[1]) - radius)
    for (let r = 16; r < 600; r += 8) {
      const hill = (ground.heightAt(site.x + site.dirX * r, site.z + site.dirZ * r) - site.y - 2) / r
      if (hill > foot) expect.fail(`a hill ${r} m away hides Alpine`)
    }
    expect(foot, 'Alpine is up').toBeGreaterThan(0)
    expect((direction[0] * site.dirX + direction[2] * site.dirZ) / level, 'the sign looks at Alpine').toBeCloseTo(1, 3)
  }
  // Its foot is in the ground all the way round, and it stands clear of it.
  for (let turn = 0; turn < Math.PI * 2; turn += Math.PI / 8) {
    const h = ground.heightAt(site.x + Math.cos(turn) * MARKER.width / 2, site.z + Math.sin(turn) * MARKER.width / 2)
    expect(h).toBeGreaterThan(site.y - MARKER.sunk)
    expect(h).toBeLessThan(site.y + MARKER.height / 4)
  }
})

it('no other world has one', () => {
  const data = moon(SEEDS[0])
  for (const planet of PLANETS) {
    if (planet.id === 'moon') continue
    applyPlanet(planet.id, 1)
    expect(moonMarkerSite({ ...data, settings: currentTerrainSettings() }), planet.id).toBeNull()
  }
})

it('stays where it is when a player shapes the ground elsewhere, and rides down with its own (#542)', () => {
  const plain = moon(SEEDS[0]), site = moonMarkerSite(plain)!, settings = currentTerrainSettings()
  const world = createWorld(0), scene = new THREE.Scene()
  const stone = (sculpt: SculptStamp[]) => {
    const marker = new MoonMarker(scene, world, new HeightSampler(generateTerrain(SEEDS[0], settings, { sculpt, made: true })))
    const at = { ...marker.site! }
    marker.dispose()
    return at
  }
  try {
    const far = stone([{ t: SCULPT.raise, x: site.x + 400, z: site.z, r: 40, a: 20 }])
    expect([far.x, far.y, far.z, far.dirX, far.dirZ]).toEqual([site.x, site.y, site.z, site.dirX, site.dirZ])
    const under = stone([{ t: SCULPT.carve, x: site.x, z: site.z, r: 40, a: 8 }])
    expect([under.x, under.z]).toEqual([site.x, site.z])
    expect(under.y, 'a stone left in the air').toBeLessThan(site.y - 4)
  } finally { world.free() }
}, 60_000)

it('stops a vehicle from every side, is known to the bots, and is still solid across the edge of the world', () => {
  const data = moon(SEEDS[0]), world = createWorld(0), scene = new THREE.Scene()
  const marker = new MoonMarker(scene, world, new HeightSampler(data), new THREE.PerspectiveCamera())
  try {
    const { x, y, z, dirX, dirZ } = marker.site!, stone = scene.getObjectByName('moon-stone') as THREE.Mesh
    const drawn = new THREE.Box3().setFromObject(stone)
    expect([...drawn.min.toArray(), ...drawn.max.toArray()].every(Number.isFinite)).toBe(true)
    expect(marker.obstacles()).toHaveLength(1)
    expect(marker.obstacles()[0].radius).toBeGreaterThan(MARKER.width / 2)
    for (const lap of [0, data.size, -data.size]) {
      marker.syncColliders(x + lap, z)
      for (const [side, dx, dz] of [['front', -dirX, -dirZ], ['back', dirX, dirZ], ['left', dirZ, -dirX], ['right', -dirZ, dirX]] as const) {
        const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setCcdEnabled(true)
          .setTranslation(x + lap - dx * 9, y + 1, z - dz * 9).setLinvel(dx * 20, 0, dz * 20))
        world.createCollider(RAPIER.ColliderDesc.ball(0.8), body)
        for (let step = 0; step < 60; step++) world.step()
        const p = body.translation()
        expect((p.x - x - lap) * dx + (p.z - z) * dz, `lap ${lap}, from the ${side}: went through`).toBeLessThan(0)
        world.removeRigidBody(body)
      }
    }
  } finally {
    marker.dispose()
    expect(world.colliders.len()).toBe(0)
    world.free()
  }
})
