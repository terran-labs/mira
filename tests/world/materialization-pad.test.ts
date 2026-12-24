import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { Scene, Vector3 } from 'three/webgpu'
import type { Game, System } from '../../src/core/Game'
import { emptyInput } from '../../src/core/Input'
import { createWorld, FIXED_DT, GROUP_ALL, GROUP_TERRAIN, groups, initPhysics, RAPIER } from '../../src/core/physics'
import { Materialize } from '../../src/vehicles/effects/Materialize'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import { PlaceholderVehicle } from '../../src/vehicles/Vehicle'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { defaultTerrainSettings } from '../../src/world/terrain/settings'
import { HUMAN_CLEAR_RADIUS, materializationPointOf, resolveMaterializationSpot, SPAWN_CLEARANCE, stackSpill } from '../../src/world/terrain/spawn'
import type { Terrain } from '../../src/world/Terrain'

let world: RAPIER.World | undefined
beforeAll(initPhysics)
afterEach(() => { world?.free(); world = undefined })

describe('designated planet materialization point', () => {
  // With a base, the arrival is at its ramp instead: space-base-entry-542.test.ts.
  it('places players on dry flat Pad 0 facing the volcano in a world without a base, across seeds', () => {
    for (const seed of [1, 17, 4042]) {
      const data = generateTerrain(seed, { ...defaultTerrainSettings(), spaceBases: 0 })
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

  it('spills a vertically stacked buggy cleanly off a parked buggy onto the ground and drives off', () => {
    world = createWorld(9.81)
    world.createCollider(
      RAPIER.ColliderDesc.cuboid(100, 0.5, 100)
        .setTranslation(0, -0.5, 0)
        .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)),
    )
    const flatTerrain: Terrain = {
      size: 200,
      heightAt: () => 0,
      normalAt: (_x, _z, out) => out.set(0, 1, 0),
      spawnPoint: () => ({ position: new Vector3(0, 2, 0), heading: 0 }),
      dispose() {},
    }
    const game = {
      world,
      scene: new Scene(),
      tick: 0,
      time: 0,
      input: { state: emptyInput() },
      add<T extends System>(s: T) { return s },
      remove() {},
    } as unknown as Game

    const materialize = new Materialize(game, flatTerrain)
    const parked = new MiraBuggy(game, flatTerrain, new Vector3(0, 0.8, 0), 0)
    const stacked = new MiraBuggy(game, flatTerrain, new Vector3(0, 0.8, 0), 0)
    parked.isLocal = false
    stacked.isLocal = false
    try {
      for (let i = 0; i < 30; i++) {
        parked.fixedUpdate(FIXED_DT)
        world.step()
      }
      const spill = stackSpill(0, 0)
      void materialize.begin(stacked, {
        at: new Vector3(spill.ox, 4.0, spill.oz),
        heading: 0,
        holdSeconds: 0.2,
        stack: true,
        spill: { x: spill.vx, y: spill.vy, z: spill.vz },
      })
      for (let i = 0; i < 150; i++) {
        materialize.fixedUpdate(FIXED_DT)
        parked.fixedUpdate(FIXED_DT)
        stacked.fixedUpdate(FIXED_DT)
        world.step()
        materialize.postPhysics()
      }

      const pp = parked.body.translation()
      const sp0 = stacked.body.translation()
      expect(Number.isFinite(sp0.x)).toBe(true)
      expect(Number.isFinite(sp0.y)).toBe(true)
      expect(Number.isFinite(sp0.z)).toBe(true)
      expect(Math.hypot(sp0.x - pp.x, sp0.z - pp.z)).toBeGreaterThanOrEqual(2.0)
      expect(stacked.wheelsGrounded).toBeGreaterThanOrEqual(3)

      const startX = sp0.x, startZ = sp0.z
      stacked.input.y = 1
      for (let i = 0; i < 100; i++) {
        parked.fixedUpdate(FIXED_DT)
        stacked.fixedUpdate(FIXED_DT)
        world.step()
      }
      const sp1 = stacked.body.translation()
      expect(Math.hypot(sp1.x - startX, sp1.z - startZ)).toBeGreaterThanOrEqual(5.0)
    } finally {
      materialize.dispose()
      parked.dispose()
      stacked.dispose()
    }
  })

  it('keeps bot-above-bot stacking on an unoccupied pad when no human is in that column', () => {
    const pad = { x: 10, y: 16, z: 20, heading: 0.3 }
    const probe = () => ({ surfaceY: 14, baseY: 16 })
    const spot = resolveMaterializationSpot({
      pad,
      occupants: [
        { x: 10, y: 16, z: 20, human: false },
        { x: 10.2, y: 19.2, z: 19.9, human: false },
        { x: 40, y: 16, z: 20, human: true },
      ],
      probe,
      allowStackAboveBots: true,
      slot: 2,
    })
    expect(spot).not.toBeNull()
    expect(spot!.stacked).toBe(true)
    expect(Math.hypot(spot!.x - pad.x, spot!.z - pad.z)).toBeLessThan(1)
    expect(spot!.y).toBeGreaterThanOrEqual(19.2 + 3.1)
    expect(spot!.spill).toBeDefined()
  })

  it('never places a bot or arriving player vertically above a human player on the pad', () => {
    const pad = { x: 0, y: 16, z: 0, heading: 0 }
    const probe = () => ({ surfaceY: 14, baseY: 16 })
    const humanCenter = { x: 0, y: 16, z: 0, human: true }
    const humanEdge = { x: 3.5, y: 16, z: -2.0, human: true }

    for (const allowStackAboveBots of [true, false]) {
      const occupants = [humanCenter, humanEdge, { x: 0.2, y: 16, z: 0.1, human: false }]
      const placed = resolveMaterializationSpot({
        pad,
        occupants,
        probe,
        allowStackAboveBots,
        slot: 0,
      })
      expect(placed).not.toBeNull()
      expect(placed!.stacked).toBe(false)
      expect(placed!.y).toBe(16)
      expect(Math.hypot(placed!.x - humanCenter.x, placed!.z - humanCenter.z)).toBeGreaterThanOrEqual(HUMAN_CLEAR_RADIUS)
      expect(Math.hypot(placed!.x - humanEdge.x, placed!.z - humanEdge.z)).toBeGreaterThanOrEqual(HUMAN_CLEAR_RADIUS)
    }
  })

  it('handles wrapping world boundaries when keeping arriving vehicles clear of human columns', () => {
    const pad = { x: 198, y: 2, z: 0, heading: 0 }
    const probe = () => ({ surfaceY: 0, baseY: 2 })
    // Human sits at x = -199, only 3 m across the 400 m seam from x = 198.
    const spot = resolveMaterializationSpot({
      pad,
      occupants: [{ x: -199, y: 2, z: 0, human: true }],
      probe,
      allowStackAboveBots: true,
      wrapSize: 400,
      slot: 1,
    })
    expect(spot).not.toBeNull()
    expect(spot!.stacked).toBe(false)
    const dx = spot!.x - (-199) - 400 * Math.round((spot!.x - (-199)) / 400)
    expect(Math.hypot(dx, spot!.z)).toBeGreaterThanOrEqual(HUMAN_CLEAR_RADIUS)
  })

  it('places an arriving human player beside an occupied bot pad instead of stacking above it', () => {
    const pad = { x: 0, y: 16, z: 0, heading: 0 }
    const probe = () => ({ surfaceY: 14, baseY: 16 })
    const bot = { x: 0.2, y: 16, z: 0.1, human: false }
    const spot = resolveMaterializationSpot({
      pad,
      occupants: [bot],
      probe,
      allowStackAboveBots: false,
      slot: 1,
    })
    expect(spot).not.toBeNull()
    expect(spot!.stacked).toBe(false)
    expect(spot!.y).toBe(16)
    expect(Math.hypot(spot!.x - bot.x, spot!.z - bot.z)).toBeGreaterThanOrEqual(7)
  })
})
