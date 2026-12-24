import { describe, expect, it, vi } from 'vitest'
import { createWorld, initPhysics } from '../../src/core/physics'
import type { TerrainStaticObstacle } from '../../src/world/Terrain'
import { ProceduralTerrain } from '../../src/world/terrain/ProceduralTerrain'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import '../../src/world/water/params'
import { sharedTerrain } from './sharedTerrain'

/**
 * A world rebuilt in slices behind the dive (regenerateStaged) must always finish, even when
 * a step throws: the dive waits on whenReady(), and a ground that never reports ready would
 * hold every later descent and reject into the page.
 */
describe('a staged terrain rebuild', () => {
  function terrain(steps: () => Generator<undefined>) {
    const t = Object.create(ProceduralTerrain.prototype) as { rebuildSteps: () => Generator<undefined>; regenerateStaged(): Promise<void>; readonly ready: boolean; whenReady(): Promise<void> }
    Object.assign(t, { serial: 0, building: 0, built: Promise.resolve() })
    t.rebuildSteps = steps
    return t
  }

  it('reports ready and resolves when a step throws', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const t = terrain(function* () { yield; throw new Error('mesh build failed') })
      const done = t.regenerateStaged()
      expect(t.ready).toBe(false)
      await expect(done).resolves.toBeUndefined()
      expect(t.ready).toBe(true)
      await expect(t.whenReady()).resolves.toBeUndefined()
      expect(warn).toHaveBeenCalledOnce()
    } finally { warn.mockRestore() }
  })

  /**
   * The ground changes first and the rocks many frames later. A bot that asked in between once had
   * the old world's rocks kept for it, and steered round nothing and into the new ones for good.
   */
  it('gives bots the new world\'s rocks once they stand, though a bot asked on the way', async () => {
    await initPhysics()
    const settings = currentTerrainSettings(), fresh = () => structuredClone(sharedTerrain(7, settings, { sealed: true }))
    // A radius no tree has marks the rocks: at x = -100 in the old world and at 100 in the new.
    const RADIUS = 3.25, old = -100, now = 100
    const rocks = (z: number) => {
      let list: TerrainStaticObstacle[] = [{ x: old, z, radius: RADIUS, topY: 9 }]
      return { active: true, rebuild() { list = [{ x: now, z, radius: RADIUS, topY: 9 }] }, obstacles: () => list }
    }
    const quiet = new Proxy({}, { get: () => () => {} }), data = fresh()
    const names = ['look', 'volcanics', 'monument', 'spaceBases', 'spawnPad', 'benthic', 'seabed', 'sunken', 'caves', 'arches', 'caverns', 'rtin',
      'cascadeFerns', 'tropicFlora', 'grottos', 'mireFlora', 'biomeFlora', 'glacialFlora', 'marsPebbles', 'cover']
    const t = Object.assign(Object.create(ProceduralTerrain.prototype), {
      ...Object.fromEntries(names.map(name => [name, quiet])),
      seed: 7, data, generate: fresh, lastGenerateMs: 0, sampler: new HeightSampler(data), game: { world: createWorld(9.81) },
      listeners: new Set(), prepared: new Map(), preparing: new Map(), building: 0, serial: 0, version: 0,
      colliderX: 0, colliderZ: 0, ice: null, iceKey: '', iceTop: -Infinity, restSurface: 0, restGround: 0,
      bodies: { sea: { kind: 'sea', liquid: 'water', frozen: false }, inland: { kind: 'inland', liquid: 'water', frozen: false } },
      meshes: { updateSteps: () => [] }, trees: { *rebuildSteps() {} },
      needsWaterLevelMap: () => false, buildSkyAccess() {}, refreshFauna() {},
      marsRocks: rocks(0), outcroppings: rocks(40), lakeFloor: rocks(80),
    }) as Pick<ProceduralTerrain, 'forEachSolidObstacleNear' | 'staticObstacles'> & { rebuildSteps(token: number): Generator<unknown> }
    /** Where the marked rocks are, as the steering and as the route planner are told. */
    const asked = () => {
      const steer: number[] = []
      for (const x of [old, now]) for (const z of [0, 40]) t.forEachSolidObstacleNear(x, z, 10, (ox, _oz, radius) => { if (radius === RADIUS) steer.push(ox) })
      return { steer, plan: t.staticObstacles().filter(o => o.radius === RADIUS).map(o => o.x) }
    }
    const steps = t.rebuildSteps(0)
    steps.next()
    expect(asked()).toEqual({ steer: [old, old], plan: [old, old, old] })
    for (const _ of steps) asked()
    expect(asked()).toEqual({ steer: [now, now], plan: [now, now, now] })
  }, 60_000)
})
