/**
 * Bot choreography for filmed shots (issue 535, src/bots/choreo.ts), on the real island with
 * Rapier and the real pilots:
 *   - capture mode gives exactly the asked-for bots at once, in a paced game and with networking
 *     saying another client hosts them (the capture runs with no room host);
 *   - choreographed bots (placed, on waypoints, in ground and jet formations, sent somewhere,
 *     held, freed) never produce a non-finite value;
 *   - when the timeline ends every bot is back under its own mind, and releasing capture mode
 *     gives the fleet back to the room;
 *   - the same timeline in the same world gives the same result, step for step.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import { PerspectiveCamera, Scene, Vector3 } from 'three/webgpu'
import type { Game, System } from '../../src/core/Game'
import { emptyInput } from '../../src/core/Input'
import { createWorld, FIXED_DT, initPhysics, RAPIER } from '../../src/core/physics'
import { PlaceholderVehicle } from '../../src/vehicles/Vehicle'
import { BotManager } from '../../src/bots/BotManager'
import type { ChoreoTimeline } from '../../src/bots/choreo'
import { params } from '../../shared/params'
import { fleetKind } from '../../src/bots/fleet'
import { island } from './island'

beforeAll(initPhysics)

function scene() {
  const world = createWorld(9.81), terrain = island(world, 1)
  const systems: System[] = []
  const game = {
    world, scene: new Scene(), camera: new PerspectiveCamera(), tick: 0, time: 0, input: { state: emptyInput(), external: {}, suspended: false },
    // A renderer's hook: with it the manager paces arrivals as in a running game.
    precompile() {},
    add<T extends System>(s: T) { systems.push(s); return s },
    remove(s: System, dispose = true) { const i = systems.indexOf(s); if (i >= 0) systems.splice(i, 1); if (dispose) s.dispose?.() },
  } as unknown as Game & { time: number; tick: number }
  const pad = terrain.spawnPoint(0)
  const player = new PlaceholderVehicle(game, terrain, pad.position.clone()); player.isLocal = false
  player.body.setBodyType(RAPIER.RigidBodyType.KinematicPositionBased, true)
  params.set('bots.fleet', 0); params.set('bots.count', 1); params.set('bots.tagBeams', false); params.set('daydream.seconds', 0)
  const manager = game.add(new BotManager(game, terrain, player))
  const step = () => {
    for (const s of [...systems]) s.fixedUpdate?.(FIXED_DT)
    world.step()
    for (const s of [...systems]) s.postPhysics?.(FIXED_DT)
    game.time += FIXED_DT; game.tick++
    manager.update(FIXED_DT)
  }
  return { game, terrain, manager, step, pad }
}

it('builds every default Rift slot as a distinct truck and keeps other worlds mixed', () => {
  const look = params.get('terrain.look')!
  const old = look.value
  const { manager, game } = scene()
  try {
    params.set('bots.fleet', 1)
    params.set('terrain.look', 9)
    manager.setCapture({ count: 6 })
    const bots = manager.vehicles
    expect(bots).toHaveLength(6)
    expect(bots.every(b => b.kind === 'cyber' && b.botDriven)).toBe(true)
    expect(new Set(bots.map(b => b.config))).toEqual(new Set([0, 1, 3]))
    expect(new Set(bots.map(b => b.colors.body)).size).toBe(bots.length)
    expect(new Set(bots.map(b => b.colors.trim)).size).toBeGreaterThan(1)
    expect(new Set(bots.map((_, i) => manager.traitsOf(i)?.boldness)).size).toBeGreaterThan(1)
    expect(manager.setBotKind(0, 'jet')).toBe(true)
    expect(manager.vehicles[0].kind).toBe('jet')
    expect(manager.setBotKind(1, 'cyber')).toBe(true)
    expect(manager.vehicles[1].config).toBe(0)
    manager.setCapture({ count: 0 })
    manager.clearBotOverrides()
    params.set('terrain.look', 2)
    manager.setCapture({ count: 4 })
    expect(manager.vehicles.map(b => b.kind)).toEqual(['buggy', 'hovercraft', 'buggy', 'jet'])
    expect(fleetKind(0, false)).toBe('buggy')
  } finally {
    manager.dispose()
    game.world.free()
    params.set('terrain.look', old)
    params.set('bots.fleet', 0)
  }
})

/** Two buggies and two jets near the first spawn pad: waypoints, formations, goto, stay and free. */
function timeline(pad: { position: Vector3; heading: number }): ChoreoTimeline {
  const bearing = pad.heading * 180 / Math.PI
  const at = (out: number, right = 0, up?: number) => ({ landmark: 'spawn' as const, index: 0, bearing, out, right, ...(up !== undefined ? { up } : {}) })
  return {
    bots: 4,
    kinds: ['buggy', 'buggy', 'jet', 'jet'],
    end: 4,
    cues: [
      { t: 0, bot: [0, 1, 2, 3], place: [
        { at: at(12, -3), heading: bearing, speed: 6 },
        { at: at(4, 3), heading: bearing, speed: 6 },
        { at: at(0, 0, 70), heading: bearing, speed: 40 },
        { at: at(-14, 14, 70), heading: bearing, speed: 40 },
      ] },
      { t: 0, bot: 0, do: 'waypoints', speed: 10, points: [at(30, -3), at(60, 0), at(90, 3)], until: 2.5 },
      { t: 0, bot: 1, do: 'formation', leader: 0, shape: 'echelon', spacing: 8, until: 2.5 },
      { t: 0, bot: 2, do: 'waypoints', speed: 40, points: [at(200, 0, 70), at(500, 0, 70)] },
      { t: 0, bot: 3, do: 'formation', leader: 2, shape: 'vee', slot: 1, spacing: 14 },
      { t: 2.5, bot: 0, do: 'stay', until: 3.5 },
      { t: 2.5, bot: 1, do: 'goto', at: at(20), radius: 4, until: 3.8 },
      { t: 3.5, bot: 0, do: 'free' },
    ],
  }
}

const finite = (v: { x: number; y: number; z: number }) => Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z)

describe('bot choreography', () => {
  it('films with exactly the bots asked for, never non-finite, and hands them back at the end', async () => {
    const { game, manager, step, pad } = scene()
    try {
      // Networking says another client simulates the bots: a capture with no room host.
      manager.remote = true
      expect(manager.vehicles.length).toBe(0)
      const keepBefore = params.get('bots.keepCount')?.value
      const started = await manager.choreo.play(timeline(pad))
      expect(manager.remote, 'capture simulates the bots here').toBe(false)
      expect(started.bots, 'every bot present at frame 0, unpaced').toBe(4)
      expect(manager.vehicles.map(v => v.kind)).toEqual(['buggy', 'buggy', 'jet', 'jet'])
      // A world without the landmark a place names fails in play, before anything moves: the
      // timeline already playing carries on untouched.
      await expect(manager.choreo.play({ cues: [{ t: 0, bot: 0, place: { at: { landmark: 'road', road: 'no-such-road' } } }] })).rejects.toThrow(TypeError)
      expect(manager.choreo.active).toBe(true)
      for (let i = 0; i < Math.ceil(4.3 / FIXED_DT); i++) {
        step()
        expect(manager.vehicles.length, 'the count holds through the shot').toBe(4)
        for (const bot of manager.vehicles) {
          expect(finite(bot.body.translation()), `${bot.id} position at ${game.time.toFixed(2)} s`).toBe(true)
          expect(finite(bot.body.linvel()), `${bot.id} velocity at ${game.time.toFixed(2)} s`).toBe(true)
        }
      }
      expect(manager.choreo.active).toBe(false)
      for (const brain of manager.brainList) {
        expect(brain.directive, 'back under its own mind').toBeNull()
        expect(brain.holdRecovery).toBe(false)
      }
      expect(params.get('bots.keepCount')?.value, 'capture writes no shared setting').toBe(keepBefore)
      manager.choreo.release()
      expect(manager.remote, 'the room hosts the bots again').toBe(true)
      expect(manager.vehicles.length).toBe(0)
    } finally { game.remove(manager) }
  }, 120_000)

  it('plays the same timeline the same way twice', async () => {
    const run = async () => {
      const { game, manager, step, pad } = scene()
      try {
        await manager.choreo.play(timeline(pad))
        for (let i = 0; i < Math.ceil(2 / FIXED_DT); i++) step()
        return manager.vehicles.map(v => { const p = v.body.translation(); return [p.x, p.y, p.z] })
      } finally { game.remove(manager) }
    }
    expect(await run()).toEqual(await run())
  }, 120_000)

  // Bugs caught: a jet route that would fly into the ground or the sea accepted and flown; a height
  // field that is meaningless or malformed accepted and silently ignored.
  it('refuses a jet route under the ground or water, and malformed height fields, before anything moves', async () => {
    const { game, manager, pad } = scene()
    try {
      const at = (dx: number) => [pad.position.x + dx, pad.position.z] as [number, number]
      const cue = (extra: object) => ({ bots: 1, kinds: ['jet'], cues: [{ t: 0, bot: 0, do: 'waypoints' as const, points: [at(0), at(200)], ...extra }] })
      await expect(manager.choreo.play(cue({ fixedAltitude: -500 }))).rejects.toThrow(/a jet needs/)
      await expect(manager.choreo.play(cue({ clearance: 1 }))).rejects.toThrow(/clearance/)
      await expect(manager.choreo.play(cue({ floor: 'below' }))).rejects.toThrow(/goes with a clearance/)
      await expect(manager.choreo.play(cue({ fixedAltitude: 300, clearance: 5 }))).rejects.toThrow(/not both/)
      expect(manager.choreo.active, 'nothing started').toBe(false)
      expect(manager.capturing, 'no capture began').toBe(false)
      // A route well above everything is accepted.
      await manager.choreo.play(cue({ fixedAltitude: 2000 }))
      expect(manager.choreo.active).toBe(true)
      manager.choreo.release()
    } finally { game.remove(manager) }
  }, 60_000)

  it('refuses a shared room, ends when someone joins, and gives back the line-up it changed', async () => {
    const { game, manager, pad } = scene()
    try {
      manager.setPlayerCount(2)
      await expect(manager.choreo.play(timeline(pad))).rejects.toThrow(/alone in its room/)
      expect(manager.capturing).toBe(false)
      manager.setPlayerCount(1)
      await manager.choreo.play(timeline(pad))
      expect(manager.vehicles.map(v => v.kind)).toEqual(['buggy', 'buggy', 'jet', 'jet'])
      // Someone joins: capture ends and the room's own count and line-up return.
      manager.setPlayerCount(2)
      expect(manager.capturing).toBe(false)
      expect(manager.choreo.active).toBe(false)
      // The room's fleet here is all buggies (bots.fleet 0); the pacer sends the extra bots away in its own time.
      expect(manager.vehicles.every(v => v.kind === 'buggy'), 'the line-up it changed is given back').toBe(true)
    } finally { game.remove(manager) }
  }, 60_000)
})
