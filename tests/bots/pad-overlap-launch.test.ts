/**
 * Regression invariants for spawn-pad bot overlap and launch prevention:
 * 1. Hovercrafts following a parked non-Leviathan player (zero or sub-mm jitter velocity)
 *    never collapse their follow point onto the player, never cut across the parked player,
 *    and smoothly scoot clear if displaced inside standoff distance.
 * 2. BotBrain does not infinitely re-enter Mind.pursue() for non-wheeled bots after Mind
 *    voluntarily ends an idle follow on a stationary target.
 * 3. BotManager pad spawns keep >= 10 m (11 m for hover/jet) from parked humans and >= 8.5 m
 *    between bots, and bot recovery teleports stay clear of both humans and other bots.
 *    A bot sent somewhere past a parked player drives round them (#542: one leaned on a player's
 *    empty buggy at full throttle for seventy metres while they were building).
 * 4. SkyTowDirector never grapple-hoists bots off the materialization pad (or while materializing).
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { PerspectiveCamera, Scene, Vector3 } from 'three/webgpu'
import { params } from '../../shared/params'
import { BOT_ID_BASE } from '../../shared/protocol'
import type { Game, System } from '../../src/core/Game'
import { Input, emptyInput } from '../../src/core/Input'
import { FIXED_DT, initPhysics } from '../../src/core/physics'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import { Hovercraft } from '../../src/vehicles/Hovercraft'
import { Jet } from '../../src/vehicles/Jet'
import { BotBrain, type BotTerrain } from '../../src/bots/BotBrain'
import { BotManager } from '../../src/bots/BotManager'
import { Mind } from '../../src/bots/mind/Mind'
import { createPilot } from '../../src/bots/pilot'
import { SKY_TOW_PAD_CLEAR, SkyTowDirector } from '../../src/bots/play/SkyTow'
import type { TowGear } from '../../src/bots/rescue/TowRescue'
import { testWorld } from './pilot/world'

beforeAll(initPhysics)
const savedParams = params.snapshot('all')
afterEach(() => params.applySnapshot(savedParams, 'preset'))

describe('spawn-pad bot clearance and anti-overlap invariants', () => {
  it('a bot sent to a place beyond a parked player drives round the player and gets there', () => {
    for (const [kind, x] of [['buggy', 0], ['buggy', 1.5], ['hovercraft', -1]] as const) {
      const w = testWorld(() => 0, 800, 4)
      ;(w.game as unknown as { input: Input }).input = new Input(new EventTarget() as unknown as Window)
      const player = new MiraBuggy(w.game, w.terrain, new Vector3(0, 1, 0), 0)
      player.isLocal = true
      const bot = kind === 'buggy' ? new MiraBuggy(w.game, w.terrain, new Vector3(x, 1, 30), 0) : new Hovercraft(w.game, w.terrain, new Vector3(x, 1.2, 30), 0)
      bot.isLocal = false; bot.botDriven = true
      const terrain = w.terrain as unknown as BotTerrain
      const mind = new Mind(bot, terrain, createPilot(bot, terrain)!, { seed: `past-${kind}-${x}`, others: () => [player, bot] })
      const step = () => {
        player.fixedUpdate(FIXED_DT); bot.fixedUpdate(FIXED_DT); w.world.step()
        player.postPhysics(FIXED_DT); bot.postPhysics(FIXED_DT)
      }
      try {
        for (let i = 0; i < 60; i++) step()
        const from = { ...player.body.translation() }
        mind.hold({ x: 0, y: 0, z: -30 }, 4, 60)
        let closest = Infinity, arrived = -1
        for (let i = 0; i < 40 / FIXED_DT && arrived < 0; i++) {
          mind.step(FIXED_DT, bot.input); step()
          const b = bot.body.translation(), p = player.body.translation()
          closest = Math.min(closest, Math.hypot(b.x - p.x, b.z - p.z))
          if (Math.hypot(b.x, b.z + 30) < 6) arrived = i * FIXED_DT
        }
        const at = player.body.translation(), label = `${kind} from ${x}: closest ${closest.toFixed(1)} m, there after ${arrived.toFixed(1)} s`
        expect(Math.hypot(at.x - from.x, at.z - from.z), label).toBeLessThan(0.2)
        expect(arrived, label).toBeGreaterThan(0)
      } finally { w.free() }
    }
  }, 30000)

  it('Hovercraft following a parked Buggy from the opposite side routes around it without ramming or overlapping', () => {
    const w = testWorld(() => 0, 800, 4)
    ;(w.game as unknown as { input: Input }).input = new Input(new EventTarget() as unknown as Window)
    const player = new MiraBuggy(w.game, w.terrain, new Vector3(0, 1.0, 0), 0)
    player.isLocal = true
    // Spawn Hovercraft directly ahead of the parked Buggy (opposite side of its rear follow slot),
    // matching the exact pad geometry where a straight line to the follow slot crosses (0, 0).
    const hover = new Hovercraft(w.game, w.terrain, new Vector3(0.5, 1.2, -12), Math.PI)
    hover.isLocal = false
    hover.botDriven = true
    const terrain = w.terrain as unknown as BotTerrain
    const brain = new BotBrain(w.game, terrain, hover, player, 1)
    const pilot = createPilot(hover, terrain)!
    brain.mind = new Mind(hover, terrain, pilot, { seed: 'hover-parked-buggy', others: () => [player, hover] })
    brain.setTargets([player])
    brain.setPeers([hover])
    brain.mood = 'chase'
    params.set('bots.tagBeams', false)
    params.set('bots.followYou', 1)

    try {
      for (let i = 0; i < 40; i++) {
        player.fixedUpdate(FIXED_DT)
        hover.fixedUpdate(FIXED_DT)
        w.world.step()
        player.postPhysics(FIXED_DT)
        hover.postPhysics(FIXED_DT)
      }

      let minDist = Infinity
      let maxPlayerSpeed = 0
      let followEndStep = -1
      let reEnteredFollowWhileParked = false
      for (let i = 0; i < 600; i++) {
        brain.fixedUpdate(FIXED_DT)
        player.fixedUpdate(FIXED_DT)
        hover.fixedUpdate(FIXED_DT)
        w.world.step()
        player.postPhysics(FIXED_DT)
        hover.postPhysics(FIXED_DT)

        const pp = player.body.translation()
        const pv = player.body.linvel()
        const hp = hover.body.translation()
        minDist = Math.min(minDist, Math.hypot(hp.x - pp.x, hp.z - pp.z))
        maxPlayerSpeed = Math.max(maxPlayerSpeed, Math.hypot(pv.x, pv.z))

        const act = brain.mind.activity
        if (act.kind === 'follow' && act.destination) {
          // Follow destination must never collapse onto the parked player's centre.
          expect(Math.hypot(act.destination.x - pp.x, act.destination.z - pp.z)).toBeGreaterThan(8)
        }
        if (followEndStep < 0 && i > 10 && act.kind !== 'follow') {
          followEndStep = i
        } else if (followEndStep >= 0 && act.kind === 'follow') {
          reEnteredFollowWhileParked = true
        }
      }

      expect(minDist).toBeGreaterThan(6.5)
      expect(maxPlayerSpeed).toBeLessThan(0.35)
      expect(followEndStep).toBeGreaterThan(0)
      expect(reEnteredFollowWhileParked).toBe(false)
    } finally {
      brain.dispose()
      hover.dispose()
      player.dispose()
      w.free()
    }
  })

  it('Hovercraft displaced right next to a parked player Buggy scoots cleanly clear', () => {
    const w = testWorld(() => 0, 800, 4)
    ;(w.game as unknown as { input: Input }).input = new Input(new EventTarget() as unknown as Window)
    const player = new MiraBuggy(w.game, w.terrain, new Vector3(0, 1.0, 0), 0)
    player.isLocal = true
    const hover = new Hovercraft(w.game, w.terrain, new Vector3(5.0, 1.2, 0), 0)
    hover.isLocal = false
    hover.botDriven = true
    const terrain = w.terrain as unknown as BotTerrain
    const pilot = createPilot(hover, terrain)!
    const mind = new Mind(hover, terrain, pilot, { seed: 'hover-scoot-player', others: () => [player, hover] })

    try {
      for (let i = 0; i < 30; i++) {
        player.fixedUpdate(FIXED_DT)
        hover.fixedUpdate(FIXED_DT)
        w.world.step()
        player.postPhysics(FIXED_DT)
        hover.postPhysics(FIXED_DT)
      }
      const input = emptyInput()
      let maxPlayerSpeed = 0
      for (let i = 0; i < 350; i++) {
        mind.step(FIXED_DT, input)
        Object.assign(hover.input, input)
        hover.fixedUpdate(FIXED_DT)
        player.fixedUpdate(FIXED_DT)
        w.world.step()
        player.postPhysics(FIXED_DT)
        hover.postPhysics(FIXED_DT)
        const pv = player.body.linvel()
        maxPlayerSpeed = Math.max(maxPlayerSpeed, Math.hypot(pv.x, pv.z))
      }
      const pp = player.body.translation()
      const hp = hover.body.translation()
      expect(Math.hypot(hp.x - pp.x, hp.z - pp.z)).toBeGreaterThan(8.0)
      expect(maxPlayerSpeed).toBeLessThan(0.5)
    } finally {
      hover.dispose()
      player.dispose()
      w.free()
    }
  })

  it('BotManager pad arrivals and recovery teleports keep wide clearance from parked humans and fellow bots', () => {
    const w = testWorld(() => 0, 800, 4)
    const systems: System[] = []
    const game = {
      world: w.world, scene: new Scene(), camera: new PerspectiveCamera(), tick: 0, frames: 0,
      input: { state: emptyInput(), external: {}, suspended: false },
      add<T extends System>(s: T) { systems.push(s); return s },
      remove(s: System) { const i = systems.indexOf(s); if (i >= 0) systems.splice(i, 1); s.dispose?.() },
    } as unknown as Game
    const padPos = new Vector3(0, 2, 0)
    const padTerrain: BotTerrain = {
      ...(w.terrain as unknown as BotTerrain),
      materializationPoint: () => ({ position: padPos.clone(), heading: 0 }),
      spawnPoint: (idx = 0) => {
        const a = (idx % 8) * (Math.PI / 4)
        const r = idx === 0 ? 0 : idx < 9 ? 12 : 18
        return { position: new Vector3(Math.sin(a) * r, 2, Math.cos(a) * r), heading: 0 }
      },
    }
    const player = game.add(new MiraBuggy(game, padTerrain, new Vector3(0, 1.0, 0), 0))
    player.isLocal = true
    params.set('bots.fleet', 1)
    params.set('bots.count', 4)
    params.set('bots.spawnNearPlayer', false)
    const manager = game.add(new BotManager(game, padTerrain, player))

    try {
      manager.update()
      expect(manager.vehicles).toHaveLength(4)
      const pp = player.body.translation()
      for (const bot of manager.vehicles) {
        const bp = bot.body.translation()
        const minHuman = bot.kind === 'hovercraft' || bot.kind === 'jet' ? 11 : 10
        expect(Math.hypot(bp.x - pp.x, bp.z - pp.z)).toBeGreaterThanOrEqual(minHuman)
      }
      for (let i = 0; i < manager.vehicles.length; i++) {
        for (let j = i + 1; j < manager.vehicles.length; j++) {
          const a = manager.vehicles[i].body.translation()
          const b = manager.vehicles[j].body.translation()
          expect(Math.hypot(a.x - b.x, a.z - b.z)).toBeGreaterThanOrEqual(8.4)
        }
      }

      // Trigger recovery on bot 0 and verify it teleports clear of BOTH the player and all sibling bots.
      const recovered = manager.brainList[0].requestRecovery?.()
      expect(recovered).toBe(true)
      const rPos = manager.vehicles[0].body.translation()
      expect(Math.hypot(rPos.x - pp.x, rPos.z - pp.z)).toBeGreaterThanOrEqual(10)
      for (let j = 1; j < manager.vehicles.length; j++) {
        const b = manager.vehicles[j].body.translation()
        expect(Math.hypot(rPos.x - b.x, rPos.z - b.z)).toBeGreaterThanOrEqual(8.4)
      }
    } finally {
      game.remove(manager)
      game.remove(player)
      w.free()
    }
  })

  it('SkyTowDirector never grapple-hoists a bot parked on or near the materialization pad', () => {
    const w = testWorld(() => 0, 1200, 8)
    const padPos = new Vector3(0, 1, 0)
    const padTerrain: BotTerrain = {
      ...(w.terrain as unknown as BotTerrain),
      materializationPoint: () => ({ position: padPos.clone(), heading: 0 }),
    }
    const human = new MiraBuggy(w.game, padTerrain, new Vector3(0, 1, 0))
    const jet = new Jet(w.game, padTerrain, new Vector3(12, 14, 0), 0)
    const padBot = new MiraBuggy(w.game, padTerrain, new Vector3(-12, 1, 0))
    const hoisterBrain = new BotBrain(w.game, padTerrain, jet, human, 0)
    const targetBrain = new BotBrain(w.game, padTerrain, padBot, human, 1)
    const hoisterId = BOT_ID_BASE
    const targetId = BOT_ID_BASE + 1
    let now = 0
    const gear: TowGear = {
      fire() {}, reel() {}, hold() {}, release() {}, attachedTo: () => false, flying: () => false,
    }

    const director = new SkyTowDirector(
      {
        now: () => now,
        explore: () => true,
        bots: () => [
          { id: hoisterId, brain: hoisterBrain, vehicle: jet, mischief: 0.9, boldness: 0.9 },
          { id: targetId, brain: targetBrain, vehicle: padBot, mischief: 0.2, boldness: 0.2 },
        ],
        terrain: padTerrain,
        gear: () => gear,
        rescuing: () => false,
        distance: (a, b) => {
          const p = a.body.translation(), q = b.body.translation()
          return Math.hypot(p.x - q.x, p.z - q.z)
        },
      },
      { seed: 'pad-guard', cooldownS: 10, probabilityPerCheck: 1 },
    )

    try {
      // Bot inside SKY_TOW_PAD_CLEAR (12 m from pad): must never be hoisted.
      now = 5
      director.update()
      expect(director.current).toBeNull()

      // Move bot well away from the pad (> SKY_TOW_PAD_CLEAR) and confirm SkyTow still works in open world.
      padBot.teleport(new Vector3(-(SKY_TOW_PAD_CLEAR + 15), 1, 0), 0)
      jet.teleport(new Vector3(-(SKY_TOW_PAD_CLEAR + 5), 14, 0), 0)
      now = 10
      director.update()
      expect(director.current).not.toBeNull()
      expect(director.isTarget(targetId)).toBe(true)
    } finally {
      director.dispose()
      jet.dispose()
      padBot.dispose()
      human.dispose()
      w.free()
    }
  })
})
