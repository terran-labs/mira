import { afterEach, beforeAll, expect, it } from 'vitest'
import { Scene, type Mesh } from 'three/webgpu'
import { params } from '../../shared/params'
import { wrapDelta } from '../../shared/wrap'
import { createWorld, initPhysics } from '../../src/core/physics'
import { qualityLevel } from '../../src/core/quality'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { GroundTiles, changedGround } from '../../src/world/terrain/groundTiles'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { MIN_POND, SCULPT, pondRefusal, type SculptStamp } from '../../src/world/terrain/sculpt'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { Volcanics } from '../../src/world/terrain/volcanics'
import { trackedAcrossWater } from '../../src/world/water/acrossSurface'

const original = qualityLevel.value
const level = (value: number) => params.set(qualityLevel.def.id, value)
beforeAll(async () => { await initPhysics() })
afterEach(() => { level(original) })

function signature(water: Volcanics) {
  return water['meshes'].map(({ mesh, worldUv }) => {
    const g = mesh.geometry
    return [worldUv, mesh.userData.spacing, g.getAttribute('position').count, g.index?.count, g.boundingBox?.min.toArray()]
  }).sort()
}

it.each(['archipelago', 'volcanic', 'alpine'])('keeps %s surfaces and ice solid while replacing or cancelling a quality step', async planet => {
  applyPlanet(planet, 4)
  level(3)
  snapSeaLevel()
  const data = generateTerrain(4, currentTerrainSettings())
  sealSeam(data)
  const sampler = new HeightSampler(data)
  const world = createWorld(9.81)
  const water = new Volcanics(new Scene(), sampler, undefined, undefined, undefined, undefined, world, true)
  const disposed = new Map<Mesh, number>()
  function observe(mesh: Mesh) {
    if (disposed.has(mesh)) return
    disposed.set(mesh, 0)
    mesh.geometry.addEventListener('dispose', () => disposed.set(mesh, disposed.get(mesh)! + 1))
  }
  try {
    await water.warmCpuDuringBatch(async () => {})
    const initial = water['meshes'].slice()
    expect(initial.length).toBeGreaterThan(1)
    const group = initial[0].mesh.parent
    expect(group).not.toBeNull()
    for (const { mesh } of initial) observe(mesh)
    const checkOriginal = () => {
      for (const { mesh, collider } of initial) {
        expect(mesh.parent === group && disposed.get(mesh) === 0).toBe(true)
        if (collider) expect(collider.isEnabled()).toBe(true)
      }
      for (const { mesh, collider } of water['replacement']?.meshes ?? []) {
        observe(mesh)
        expect(mesh.parent).toBeNull()
        expect(trackedAcrossWater().has(mesh)).toBe(false)
        if (collider) expect(collider.isEnabled()).toBe(false)
      }
    }
    // Reverse a partial drop, then change again before the climb finishes.
    for (const target of [2, 3, 1]) {
      const cancelled = water['replacement']?.meshes.map(m => m.mesh) ?? []
      level(target)
      water.update()
      for (const mesh of cancelled) expect(disposed.get(mesh)).toBe(1)
      checkOriginal()
      let frames = 0
      while (water['replacement'] && frames++ < 300) {
        water.update()
        water.renderUpdate(1 / 60)
        if (!water['replacement']) break
        checkOriginal()
        const count = water['replacement'].meshes.length
        if (count && target !== 1) break
      }
      expect(frames).toBeLessThan(300)
      if (target !== 1) {
        const staged = water['replacement']?.meshes.length ?? 0
        expect(staged).toBeGreaterThan(0)
        expect(staged).toBeLessThan(initial.length)
      } else expect(frames).toBeGreaterThan(1)
    }
    expect(water['replacement']).toBeUndefined()
    const eager = new Volcanics(new Scene(), sampler)
    try {
      expect(signature(water)).toEqual(signature(eager))
    } finally { eager.dispose() }
    const live = new Set(water['meshes'].map(m => m.mesh))
    for (const { mesh, collider } of water['meshes']) {
      observe(mesh)
      expect(mesh.parent === group).toBe(true)
      if (collider) expect(collider.isEnabled()).toBe(true)
    }
    expect(world.colliders.len()).toBe(water['meshes'].filter(m => m.collider).length)
    for (const [mesh, count] of disposed) {
      expect(count).toBe(live.has(mesh) ? 0 : 1)
      if (!live.has(mesh)) expect(mesh.parent || trackedAcrossWater().has(mesh)).toBeFalsy()
    }
    // Leaving the world must also discard an unfinished replacement.
    level(3)
    water.update()
    for (let i = 0; i < 3; i++) water.renderUpdate(1 / 60)
    for (const { mesh } of water['replacement']?.meshes ?? []) observe(mesh)
  } finally {
    water.dispose()
    world.free()
  }
  for (const [mesh, count] of disposed) {
    expect(count).toBe(1)
    expect(mesh.parent || trackedAcrossWater().has(mesh)).toBeFalsy()
  }
})

// A brush stroke keeps the lakes and streams it did not touch (#542). Kept from the middle of a change of quality, they
// would be the old level's beside the new one's, with seams where the two meet.
it.each(['archipelago', 'volcanic', 'alpine'])('never mixes two levels on %s when a brush stroke lands in the middle of a quality step', async planet => {
  applyPlanet(planet, 4)
  level(3)
  snapSeaLevel()
  const data = generateTerrain(4, currentTerrainSettings())
  sealSeam(data)
  const sampler = new HeightSampler(data), world = createWorld(9.81)
  const water = new Volcanics(new Scene(), sampler, undefined, undefined, undefined, undefined, world, true)
  const pool = data.lava.pools[0], stroke = new GroundTiles(data.size)
  stroke.mark(pool.x, pool.z)
  try {
    await water.warmCpuDuringBatch(async () => {})
    level(1)
    water.update()
    for (let i = 0; i < 3; i++) water.renderUpdate(1 / 60)
    expect(water['replacement'], 'still changing when the stroke lands').toBeDefined()
    water.rebuild(stroke)
    water.renderUpdate(1 / 60)
    expect(water['replacement']).toBeUndefined()
    const eager = new Volcanics(new Scene(), sampler)
    try { expect(signature(water)).toEqual(signature(eager)) } finally { eager.dispose() }
    expect(world.colliders.len()).toBe(water['meshes'].filter(m => m.collider).length)
    // The change over, the next stroke keeps what it did not touch.
    level(2)
    water.update()
    for (let i = 0; i < 300 && water['replacement']; i++) water.renderUpdate(1 / 60)
    const before = new Set(water['meshes'].map(m => m.mesh))
    water.rebuild(stroke)
    const kept = water['meshes'].filter(m => before.has(m.mesh)).length
    expect(kept).toBeGreaterThan(0)
    expect(kept).toBeLessThan(before.size)
  } finally {
    water.dispose()
    world.free()
  }
})

/** A pond this world will hold, well away from all its other water. */
function lonelyPond(data: TerrainData): SculptStamp | undefined {
  const { lake, pools, rivers } = data.lava, half = data.size / 2
  const discs = [...(lake ? [lake] : []), ...pools, ...rivers.flatMap(r => r.points.map(({ x, z }) => ({ x, z, radius: r.width })))]
  for (let x = -half; x < half; x += 40) for (let z = -half; z < half; z += 40) {
    if (discs.some(d => Math.hypot(wrapDelta(x, d.x, data.size), wrapDelta(z, d.z, data.size)) < d.radius + 120)) continue
    if (!pondRefusal(data, x, z, MIN_POND)) return { t: SCULPT.pond, x, z, r: MIN_POND, a: 0 }
  }
}

// The bug this catches: water on a dry meadow. A stroke swaps the ground some frames before its water is laid again. A change
// of quality that finished in between took the new ground for the one it stood on, so the pond somebody undid was never missed.
it.each(['archipelago', 'volcanic', 'alpine'])('takes an undone pond away on %s when a quality step ends before its water is laid again', async planet => {
  applyPlanet(planet, 4)
  level(3)
  snapSeaLevel()
  const made = generateTerrain(4, currentTerrainSettings())
  sealSeam(made)
  const pond = lonelyPond(made)
  expect(pond, 'dry ground that holds a pond').toBeDefined()
  const poured = generateTerrain(4, currentTerrainSettings(), { sculpt: [pond!], made: false })
  sealSeam(poured)
  poured.made = made
  expect(poured.lava.pools.length).toBe(made.lava.pools.length + 1)
  const sampler = new HeightSampler(poured), world = createWorld(9.81)
  const water = new Volcanics(new Scene(), sampler, undefined, undefined, undefined, undefined, world, true)
  try {
    await water.warmCpuDuringBatch(async () => {})
    level(1)
    water.update()
    for (let i = 0; i < 3; i++) water.renderUpdate(1 / 60)
    expect(water['replacement'], 'still changing when the pond is undone').toBeDefined()
    sampler.data = made
    for (let i = 0; i < 300 && water['replacement']; i++) water.renderUpdate(1 / 60)
    expect(water['replacement']).toBeUndefined()
    water.rebuild(changedGround(poured, made))
    water.renderUpdate(1 / 60)
    const eager = new Volcanics(new Scene(), sampler)
    try { expect(signature(water)).toEqual(signature(eager)) } finally { eager.dispose() }
    expect(world.colliders.len()).toBe(water['meshes'].filter(m => m.collider).length)
  } finally {
    water.dispose()
    world.free()
  }
})
