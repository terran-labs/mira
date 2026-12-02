import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { Scene, Vector3 } from 'three/webgpu'
import type { Game, System } from '../../src/core/Game'
import { emptyInput } from '../../src/core/Input'
import { createWorld, initPhysics, RAPIER } from '../../src/core/physics'
import { Materialize } from '../../src/vehicles/effects/Materialize'
import { PlaceholderVehicle } from '../../src/vehicles/Vehicle'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { defaultTerrainSettings } from '../../src/world/terrain/settings'
import { materializationPointOf, SPAWN_CLEARANCE } from '../../src/world/terrain/spawn'
import type { Terrain } from '../../src/world/Terrain'

let world: RAPIER.World
beforeAll(initPhysics)
afterEach(() => { world?.free() })

describe('designated planet materialization point', () => {
  it('places players on dry flat Pad 0 facing the volcano across seeds', () => {
    for (const seed of [1, 17, 4042]) {
      const data = generateTerrain(seed, defaultTerrainSettings())
      const sampler = new HeightSampler(data)
      const spot = materializationPointOf(sampler)
      const pad = data.layout.spawns[0]
      expect(Number.isFinite(spot.x)).toBe(true)
      expect(Number.isFinite(spot.y)).toBe(true)
      expect(Number.isFinite(spot.z)).toBe(true)
      expect(spot.x).toBe(pad.x)
      expect(spot.z).toBe(pad.z)
      const ground = sampler.heightAt(spot.x, spot.z)
      expect(ground).toBeGreaterThan(0)
      expect(spot.y).toBeCloseTo(ground + SPAWN_CLEARANCE, 4)

      // Heading 0 faces -Z; rotating by heading points toward volcano.
      const dirX = -Math.sin(spot.heading), dirZ = -Math.cos(spot.heading)
      const toVolcX = data.layout.volcano.x - spot.x, toVolcZ = data.layout.volcano.z - spot.z
      expect(dirX * toVolcX + dirZ * toVolcZ).toBeGreaterThan(0)
    }
  })

  it('preserves elevated stack coordinates in Materialize.begin when stack is true', () => {
    world = createWorld(9.81)
    world.createCollider(RAPIER.ColliderDesc.cuboid(100, 0.5, 100).setTranslation(0, -0.5, 0))
    const terrain: Terrain = {
      size: 200,
      heightAt: () => 0,
      normalAt: (_x, _z, out) => out.set(0, 1, 0),
      spawnPoint: () => ({ position: new Vector3(0, 2, 0), heading: 0 }),
      dispose() {},
    }
    const systems: System[] = []
    const game = {
      world, scene: new Scene(), tick: 0, input: { state: emptyInput() },
      add<T extends System>(s: T) { systems.push(s); return s },
      remove() {},
    } as unknown as Game

    const materialize = new Materialize(game, terrain)
    const stacked = new PlaceholderVehicle(game, terrain, new Vector3(10, 0.5, 10))
    const normal = new PlaceholderVehicle(game, terrain, new Vector3(20, 0.5, 20))
    try {
      void materialize.begin(stacked, { at: new Vector3(0, 8.6, 0), heading: 0, stack: true })
      expect(stacked.body.translation().y).toBeCloseTo(8.6, 3)

      void materialize.begin(normal, { at: new Vector3(5, 8.6, 5), heading: 0 })
      expect(normal.body.translation().y).toBeLessThan(4)
    } finally {
      materialize.dispose()
      stacked.dispose()
      normal.dispose()
    }
  })
})
