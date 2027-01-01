import { afterEach, beforeAll, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { wrapCoord, wrapDistance } from '../../shared/wrap'
import { params } from '../../shared/params'
import { createTerrainCollider } from '../../src/world/terrain/collider'
import { harness } from '../vehicles2/harness'
import { followRoute } from './spaceBaseDriver'
import { createWorld, initPhysics, RAPIER } from '../../src/core/physics'
import { applyPlanet, PLANETS } from '../../src/world/planets'
import { findRank, placeFinds } from '../../src/world/guide/worldIndex'
import { alienBaseSteps, buildAlienBase } from '../../src/world/moonAlienBase'
import { changedGround } from '../../src/world/terrain/groundTiles'
import { Flight } from '../../src/world/moonAlienBase/flight'
import { alienMark, alienSite, deck, lip } from '../../src/world/moonAlienBase/site'
import { blades } from '../../src/world/moonAlienBase/shapes'
import { moonMarkerSite } from '../../src/world/terrain/moonMarkerLayout'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { materializationPointOf } from '../../src/world/terrain/spawn'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { sharedTerrain } from './sharedTerrain'

beforeAll(initPhysics)
afterEach(() => { applyPlanet('volcanic', 1) })

function moon(seed = 910692) {
  applyPlanet('moon', seed)
  return new HeightSampler(sharedTerrain(seed, currentTerrainSettings()))
}

it.each([910692, 219, 553386, 333409])('Moon %i leads both players to the same far-side courtyard', seed => {
  const ground = moon(seed), data = ground.data, stone = moonMarkerSite(data)
  const site = alienSite(ground, stone)!
  expect(site).toBeTruthy()
  expect(alienSite(new HeightSampler(structuredClone(data)), stone)).toEqual(site)
  const { x, y, z } = site
  const distance = (p: { x: number; z: number }) => wrapDistance(x, z, p.x, p.z, data.size)
  const arrival = distance(materializationPointOf(ground))
  const bases = (data.spaceBases ?? []).map(distance)
  const grid = (u: number) => Math.round((u + data.size / 2) / data.cell)
  const road = data.roadDist[grid(z) * data.resolution + grid(x)]
  console.log({ seed, size: data.size, site, arrival, bases, road })
  expect(arrival).toBeGreaterThan(Math.min(1400, data.size * .54))
  expect(road).toBeGreaterThan(50)
  for (const b of data.spaceBases ?? []) expect(distance(b)).toBeGreaterThan(Math.max(b.gradeRadius ?? 0, b.footprintRadius) + 50)
  for (const c of data.caverns ?? []) expect(distance({ x: c.centreX, z: c.centreZ })).toBeGreaterThan(c.clearRadius + 45)
  for (const c of data.caves ?? []) expect(distance(c)).toBeGreaterThan(c.clearRadius + 45)
  for (let i = 0; i < 64; i++) {
    const a = i * Math.PI / 32
    const at = (r: number) => ground.heightAt(x + r * Math.cos(a), z + r * Math.sin(a))
    expect((y - at(lip)) / (lip - deck), 'gentle entry ramp').toBeLessThan(.22)
    expect(Math.abs(at(36) - at(32)) / 4, 'drivable perimeter').toBeLessThan(.28)
  }
  const finds = placeFinds({ size: data.size, heightAt: ground.heightAt.bind(ground), landmarks: () => [alienMark(site)] })
  const entry = finds.find(f => f.name === 'Alien Base')!
  expect(findRank(entry, 'alien base')).toBeGreaterThanOrEqual(0)
  expect(findRank(entry, 'far-side anomaly')).toBeGreaterThanOrEqual(0)
})

it('never constructs a scene, shader or collider off the Moon', () => {
  const data = moon().data, world = createWorld(0), scene = new T.Scene()
  try {
    for (const p of PLANETS) {
      if (p.id === 'moon') continue
      applyPlanet(p.id, 1)
      const ground = new HeightSampler({ ...data, settings: currentTerrainSettings() })
      expect(buildAlienBase(scene, world, ground, new T.PerspectiveCamera()), p.id).toBeUndefined()
    }
    expect(scene.children).toHaveLength(0)
    expect(world.colliders.len()).toBe(0)
  } finally { world.free() }
})

it('orbits clear of the ground and answers a stationary driver without changing their pose', () => {
  const f = new Flight(), ground = (x: number) => Math.sin(x * .1)
  const driver = Object.freeze({ x: 0, y: 1, z: 0 })
  expect(f.step(.016, driver, ground)).toBe(true)
  for (let i = 0; i < 600; i++) {
    const before = f.craft.map(c => c.clone())
    expect(f.step(.1, driver, ground)).toBe(false)
    f.craft.forEach((p, j) => {
      expect(p.distanceTo(before[j])).toBeLessThan(1)
      expect(p.y - ground(p.x)).toBeGreaterThan(8)
    })
  }
  const scout = f.craft[1]
  const park = Object.freeze({ x: scout.x, y: 1, z: scout.z })
  f.step(.1, { x: 0, y: 1, z: -100 }, ground)
  expect(f.step(.1, park, ground)).toBe(true)
  expect(f.responding).toBe(1)
  for (let i = 0; i < 45; i++) f.step(.1, park, ground)
  f.honk(220)
  expect(f.step(.1, park, ground)).toBe(true)
  expect(f.pitch).toBe(220)
  f.step(.7, park, ground)
  expect(f.strength).toBeGreaterThan(0)
})

it('stands through a brush stroke elsewhere, its craft in the air, and is made again where a stroke moved its ground (#1557)', () => {
  const ground = moon(), world = createWorld(0), scene = new T.Scene(), camera = new T.PerspectiveCamera(), stone = moonMarkerSite(ground.data)
  const base = buildAlienBase(scene, world, ground, camera, stone)!, { x, z } = base.site
  /** What stands after a low mound was raised there, and in how many pieces it was found. */
  const after = (cx: number, cz: number) => {
    const { size, cell, resolution } = ground.data, heights = ground.data.heights.slice()
    const at = (v: number) => Math.round((wrapCoord(v, size) + size / 2) / cell)
    for (let i = -2; i <= 2; i++) for (let j = -2; j <= 2; j++) heights[at(cz + j * cell) * resolution + at(cx + i * cell)] += 0.4
    const data = { ...ground.data, heights }, job = alienBaseSteps(scene, world, new HeightSampler(data), camera, stone, base, changedGround(ground.data, data))
    let step = job.next(), pieces = 1
    for (; !step.done; pieces++) step = job.next()
    return { stands: step.value, pieces }
  }
  try {
    const far = after(x + ground.data.size / 2, z)
    expect(far.stands).toBe(base)
    expect(far.pieces, 'looking for its place holds no frame').toBeGreaterThan(10)
    const near = after(x, z)
    expect(near.stands).toBeTruthy()
    expect(near.stands).not.toBe(base)
    near.stands!.dispose()
  } finally {
    base.dispose()
    world.free()
  }
})

it.each(['buggy', 'omega', 'cyber'] as const)('%s drives from open regolith onto the court', kind => {
  const ground = moon(), gravity = Number(params.get('world.gravity')!.value)
  const h = harness(gravity, false)
  const base = buildAlienBase(new T.Scene(), h.world, ground, new T.PerspectiveCamera(), moonMarkerSite(ground.data))!
  try {
    const { x, y, z } = base.site
    createTerrainCollider(h.world, ground.data, x, z)
    Object.assign(h.terrain, {
      size: ground.data.size, heightAt: ground.heightAt.bind(ground), normalAt: ground.normalAt.bind(ground),
      liquidHeightAt: () => -Infinity, liquidKindAt: () => null,
    })
    const start = z + lip + 12
    const fault = followRoute(h, [[x, ground.heightAt(x, start), start], [x, y, z]], 'alien court', kind, 0, gravity)
    expect(fault).toBeNull()
  } finally {
    base.dispose()
    h.world.free()
  }
})

it('Rapier hits each blade, the level deck and a continuous buried lip across the seam', () => {
  const ground = moon(), world = createWorld(0), scene = new T.Scene()
  const base = buildAlienBase(scene, world, ground, new T.PerspectiveCamera(), moonMarkerSite(ground.data))!
  try {
    const { x, y, z } = base.site
    expect(base.art.meshes.length).toBeLessThanOrEqual(16)
    console.log('Meshes', base.art.meshes.length, 'Triangles', base.art.meshes.reduce((n, m) => n + (m.geometry.index!.count / 3) * (m instanceof T.InstancedMesh ? m.count : 1), 0))
    for (const lap of [0, ground.data.size]) {
      base.syncColliders({ x: x + lap, y, z })
      world.step()
      for (const { angle } of blades) {
        const hit = world.castRay(new RAPIER.Ray({ x: x + lap, y: y + 1, z },
          { x: Math.cos(angle), y: 0, z: Math.sin(angle) }), 32, true)
        expect(hit, 'a driver could pass through a blade').toBeTruthy()
      }
      let previous = y
      for (let i = 0; i <= 72; i++) {
        const r = i * (lip - .02) / 72
        const hit = world.castRay(new RAPIER.Ray({ x: x + lap, y: y + 3, z: z + r }, { x: 0, y: -1, z: 0 }), 8, true)!
        expect(hit, 'missing deck contact at radius ' + r + ' on lap ' + lap).toBeTruthy()
        const top = y + 3 - hit.timeOfImpact
        expect(Math.abs(top - previous)).toBeLessThan(.1)
        if (r < deck) expect(top).toBeCloseTo(y, 3)
        previous = top
      }
      expect(previous).toBeLessThan(ground.heightAt(x, z + lip))
    }
  } finally {
    base.dispose()
    expect(world.colliders.len()).toBe(0)
    expect(scene.children).toHaveLength(0)
    world.free()
  }
})
