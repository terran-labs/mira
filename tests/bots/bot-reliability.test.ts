/**
 * Bot reliability invariants (#142):
 *  - Interrupted/stalled frames (unclamped wall ms >= PACING.interruptedMs) never penalize bots.
 *  - Turning Automatic quality off releases prior pacer locks so shed bots return.
 *  - Raising/changing the local Bots slider clears prior pacer locks and budget hysteresis.
 *  - Spawn fallback seats floating vehicles over water and handles crowded spawn pads.
 *  - BotManager.capReason distinguishes quality, room capacity, performance, and uncapped states.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { PerspectiveCamera, Scene, Vector3 } from 'three/webgpu'
import { BotPacer, BudgetHysteresis, PACING } from '../../src/bots/pacing'
import { QualityGovernor } from '../../src/core/quality'
import { BotManager } from '../../src/bots/BotManager'
import { params } from '../../shared/params'
import { createWorld, initPhysics } from '../../src/core/physics'
import { PlaceholderVehicle } from '../../src/vehicles/Vehicle'
import { emptyInput } from '../../src/core/Input'
import { island } from './island'

beforeAll(initPhysics)

afterEach(() => {
  vi.restoreAllMocks()
  params.set('bots.count', 4)
  params.set('bots.keepCount', false)
  params.set('gfx.quality', 3)
  params.set('bots.fleet', 1)
})

describe('bot pacing stall immunity and recovery', () => {
  it('ignores stalled frames (>= interruptedMs) instead of shedding bots or locking headroom', () => {
    const pacer = new BotPacer(() => 1)
    let now = 0, have = 0
    const state = () => ({ have, wanted: 4, targetMs: 1000 / 60, level: 3, open: true })
    // Warm baseline + first bot arrival.
    for (let i = 0; i < 150; i++) {
      now += 10
      const a = pacer.step(now, 10, state())
      if (a === 'add') have++
    }
    expect(have).toBeGreaterThanOrEqual(1)
    // Inject 1500 ms wall-time stalls (above PACING.interruptedMs) during measurement.
    for (let i = 0; i < 6; i++) {
      now += 1500
      const a = pacer.step(now, 1500, state())
      expect(a).not.toBe('remove')
    }
    expect(pacer.goal({ wanted: 4 })).toBe(4)
  })

  it('QualityGovernor.setAuto(false) releases shed bots and resetUserChoice clears pacer lockouts', () => {
    const pacer = new BotPacer(() => 1)
    expect(pacer.shed(4, false, 10_000)).toBe(true)
    expect(pacer.goal({ wanted: 4 })).toBe(3)
    expect(pacer.climb(3, 4, 20_000)).toBe(false)

    const release = vi.fn(() => pacer.releasePerformanceCap())
    const gov = new QualityGovernor({ level: 3, auto: true })
    gov.bots = {
      carried: () => 3,
      requested: () => 4,
      costly: () => false,
      shed: () => true,
      climb: () => true,
      release,
    }
    gov.setAuto(false)
    expect(release).toHaveBeenCalledOnce()
    expect(pacer.goal({ wanted: 4 })).toBe(4)

    // User-accepted shed sets ceiling, and resetUserChoice clears both ceiling and performanceCap + BudgetHysteresis.
    pacer.shed(4, true, 30_000)
    expect(pacer.goal({ wanted: 4, keep: true })).toBe(3)
    pacer.resetUserChoice()
    expect(pacer.goal({ wanted: 4 })).toBe(4)

    const hold = new BudgetHysteresis()
    expect(hold.value(2, 0)).toBe(2)
    expect(hold.value(8, 1000)).toBe(2)
    hold.reset()
    expect(hold.value(8, 1001)).toBe(8)
  })
})

describe('BotManager capReason and spawn fallback', () => {
  it('reports quality, room, performance, and null cap reasons accurately', () => {
    const world = createWorld(9.81), terrain = island(world, 1)
    const systems: unknown[] = []
    const game = {
      world, scene: new Scene(), camera: new PerspectiveCamera(), tick: 0,
      input: { state: emptyInput(), external: {}, suspended: false },
      add<T>(s: T) { systems.push(s); return s },
      remove() {},
    } as never
    const player = new PlaceholderVehicle(game, terrain, new Vector3(0, 10, 0))
    const manager = new BotManager(game, terrain, player)
    try {
      // Minimal quality (level 0) has a budget of 2 bots vs requested 6 -> quality cap.
      params.set('gfx.quality', 0)
      params.set('bots.count', 6, 'local')
      params.set('bots.keepCount', false)
      expect(manager.capReason()).toEqual({ reason: 'quality', limit: 2 })

      // Turning keepCount on removes the quality cap.
      params.set('bots.keepCount', true)
      expect(manager.capReason()).toBeNull()

      // Filling the room with humans leaves fewer bot slots than requested -> room cap.
      params.set('bots.count', 6, 'local')
      manager.setPlayerCount(9) // 12 - 9 = 3 slots left
      expect(manager.capReason()).toEqual({ reason: 'room', limit: 3 })
      manager.setPlayerCount(1)

      // Performance shed -> performance cap, cleared immediately by a local bots.count edit.
      params.set('bots.keepCount', false)
      params.set('gfx.quality', 4) // Cinematic budget = 8
      manager.pacer.shed(4, false, 10_000)
      expect(manager.capReason()).toEqual({ reason: 'performance', limit: 3 })
      params.set('bots.count', 5, 'local')
      expect(manager.capReason()).toBeNull()
    } finally {
      manager.dispose()
      player.dispose()
      world.free()
    }
  })

  it('places floating fallback bots on flooded spawn pads and handles crowded pads', () => {
    const world = createWorld(9.81), terrain = island(world, 1)
    const game = {
      world, scene: new Scene(), camera: new PerspectiveCamera(), tick: 0,
      input: { state: emptyInput(), external: {}, suspended: false },
      add: <T>(s: T) => s, remove() {},
    } as never
    // Flood the island except lava checks: spot should still place a hovercraft on water fallback pads and offset crowded spots.
    const floodedTerrain = Object.create(terrain) as typeof terrain
    floodedTerrain.heightAt = () => -2
    floodedTerrain.liquidHeightAt = () => 1
    floodedTerrain.liquidKindAt = () => 'water'
    floodedTerrain.spawnPoint = (i = 0) => ({ position: new Vector3((i % 2) * 2, 1.5, 0), heading: 0 })
    const player = new PlaceholderVehicle(game, floodedTerrain, new Vector3(0, 3, 0))
    const manager = new BotManager(game, floodedTerrain, player)
    try {
      const spot = (manager as unknown as { spot(i: number, kind: string): { position: Vector3; heading: number } | null }).spot
      const p1 = spot.call(manager, 0, 'hovercraft')
      const p2 = spot.call(manager, 1, 'jet')
      expect(p1).toBeTruthy()
      expect(p2).toBeTruthy()
      expect(p1!.position.y).toBeGreaterThanOrEqual(3)
    } finally {
      manager.dispose()
      player.dispose()
      world.free()
    }
  })
})
