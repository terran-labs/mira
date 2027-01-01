import { beforeAll, describe, expect, it, vi } from 'vitest'
import { PerspectiveCamera, Scene, Vector3 } from 'three/webgpu'
import { params } from '../../shared/params'
import type { Game, System } from '../../src/core/Game'
import { emptyInput } from '../../src/core/Input'
import { createWorld, initPhysics } from '../../src/core/physics'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import { BotBrain, type BotTerrain } from '../../src/bots/BotBrain'
import { BotManager } from '../../src/bots/BotManager'
import { HostBanter, type BanterNet } from '../../src/bots/banter/HostBanter'
import { LINE_START } from '../../src/bots/duck'
import { botCount, botsKeepCount } from '../../src/bots/params'
import { MODE_EXPLORE } from '../../shared/protocol'

beforeAll(initPhysics)

function makeGame(world: ReturnType<typeof createWorld>) {
  const systems = new Set<System>()
  const scene = new Scene()
  const game = {
    world,
    scene,
    camera: new PerspectiveCamera(),
    tick: 0,
    time: 0,
    frames: 1,
    input: { state: emptyInput(), external: emptyInput(), suspended: false },
    add<T extends System>(sys: T): T { systems.add(sys); return sys },
    remove(sys: System, dispose = true) {
      systems.delete(sys)
      if (dispose) sys.dispose?.()
    },
  } as unknown as Game
  return { game, systems, scene }
}

function makeTerrain(listeners?: Set<() => void>): BotTerrain {
  const subs = listeners ?? new Set<() => void>()
  return {
    size: 2000,
    heightAt: () => 0,
    normalAt: (_x: number, _z: number, out: Vector3) => out.set(0, 1, 0),
    spawnPoint: (i: number) => ({ position: new Vector3(20 + i * 25, 1, 0), heading: 0 }),
    onRegenerate(fn: () => void) {
      subs.add(fn)
      return () => { subs.delete(fn) }
    },
    dispose() {},
  } as unknown as BotTerrain
}

describe('Bot lifecycle, disposal, and host handoff', () => {
  it('binds setBotKind requestRecovery to the new vehicle instead of the retired old vehicle', () => {
    const saved = params.snapshot('all')
    const world = createWorld(9.81)
    const { game } = makeGame(world)
    const terrain = makeTerrain()
    const player = new MiraBuggy(game, terrain, new Vector3(0, 1, 0))
    player.id = 'player'
    params.set(botsKeepCount.def.id, true)
    params.set(botCount.def.id, 1)
    const manager = new BotManager(game, terrain, player)
    try {
      manager.update(1 / 60)
      expect(manager.vehicles).toHaveLength(1)
      const oldBot = manager.vehicles[0]
      const oldTeleport = vi.spyOn(oldBot, 'teleport')

      expect(manager.setBotKind(0, 'hovercraft')).toBe(true)
      const nextBot = manager.vehicles[0]
      const nextBrain = manager.brainList[0]
      expect(nextBot).not.toBe(oldBot)
      expect(nextBot.kind).toBe('hovercraft')

      const nextTeleport = vi.spyOn(nextBot, 'teleport')
      expect(nextBrain.requestRecovery?.()).toBe(true)
      expect(nextTeleport).toHaveBeenCalledTimes(1)
      expect(oldTeleport).not.toHaveBeenCalled()
    } finally {
      manager.dispose()
      player.dispose()
      world.free()
      params.applySnapshot(saved)
    }
  })

  it('detaches DuckFollower from leader rank sets on BotBrain.dispose even while the vehicle stays pooled', () => {
    const world = createWorld(9.81)
    const { game } = makeGame(world)
    const terrain = makeTerrain()
    const player = new MiraBuggy(game, terrain, new Vector3(0, 1, 0))
    player.id = 'player'
    const bot0 = new MiraBuggy(game, terrain, new Vector3(0, 1, 10))
    bot0.id = 'bot-0'
    const bot1 = new MiraBuggy(game, terrain, new Vector3(0, 1, 20))
    bot1.id = 'bot-1'
    const brain0 = new BotBrain(game, terrain, bot0, player, 0)
    const brain1 = new BotBrain(game, terrain, bot1, player, 1)
    try {
      brain0.duck.follow(player)
      brain0.duck.active = true
      brain1.duck.follow(player)
      brain1.duck.active = true

      // With brain0 active, brain1 is rank 1 (LINE_START + LINE_SPACING behind player at z=0).
      const before = brain1.duck.step(0.02, { x: 0, z: 20 }, { x: 0, z: 0 }, 0, () => true)
      expect(before.z).toBeGreaterThan(LINE_START + 2)

      // Disposing brain0 while bot0 remains valid (simulating BotRenderWarm pooling) must detach brain0's duck.
      brain0.dispose()
      expect(bot0.body.isValid()).toBe(true)
      expect(brain0.duck.following).toBeNull()
      expect(brain0.duck.active).toBe(false)

      // brain1 now steps at rank 0 (LINE_START = 8 m behind player at z=0).
      const after = brain1.duck.step(0.02, { x: 0, z: 20 }, { x: 0, z: 0 }, 0, () => true)
      expect(after.z).toBeCloseTo(LINE_START, 1)
    } finally {
      brain0.dispose()
      brain1.dispose()
      bot0.dispose()
      bot1.dispose()
      player.dispose()
      world.free()
    }
  })

  it('clears bots, restarts pacer/hysteresis on remote handoff, and unsubscribes all listeners on dispose', () => {
    const saved = params.snapshot('all')
    const world = createWorld(9.81)
    const { game } = makeGame(world)
    const regenListeners = new Set<() => void>()
    const terrain = makeTerrain(regenListeners)
    const player = new MiraBuggy(game, terrain, new Vector3(0, 1, 0))
    player.id = 'player'
    params.set(botsKeepCount.def.id, true)
    params.set(botCount.def.id, 3)
    const manager = new BotManager(game, terrain, player)
    const initialBodies = world.bodies.len()
    try {
      manager.update(1 / 60)
      expect(manager.vehicles).toHaveLength(3)
      expect(regenListeners.size).toBeGreaterThan(0)

      // Become non-host remote client: clears all local bots and bodies cleanly.
      manager.remote = true
      expect(manager.vehicles).toHaveLength(0)
      expect(world.bodies.len()).toBe(initialBodies)

      // Become host again: respawns bots cleanly.
      manager.remote = false
      manager.update(1 / 60)
      expect(manager.vehicles).toHaveLength(3)

      // Disposal removes every bot and unsubscribes all terrain.onRegenerate listeners.
      manager.dispose()
      expect(manager.vehicles).toHaveLength(0)
      expect(world.bodies.len()).toBe(initialBodies)
      expect(regenListeners.size).toBe(0)
    } finally {
      manager.dispose()
      player.dispose()
      world.free()
      params.applySnapshot(saved)
    }
  })

  it('unsubscribes HostBanter terrain.onRegenerate on dispose and survives invalid chase leader bodies', () => {
    const world = createWorld(9.81)
    const { game } = makeGame(world)
    const regenListeners = new Set<() => void>()
    const terrain = makeTerrain(regenListeners)
    const player = new MiraBuggy(game, terrain, new Vector3(0, 1, 0))
    player.id = 'player'
    const bot = new MiraBuggy(game, terrain, new Vector3(12, 1, 0))
    bot.id = 'bot-0'
    const brain = new BotBrain(game, terrain, bot, player, 0)
    const chatListeners = new Set<(line: never) => void>()
    const net: BanterNet = {
      id: 1,
      isHost: true,
      hostTerm: 1,
      connected: true,
      mode: MODE_EXPLORE,
      players: new Map([[1, { id: 1, name: 'Host', kind: 'buggy' }]]),
      chat: {
        lines: [],
        onHear(fn: unknown) { chatListeners.add(fn as never); return () => { chatListeners.delete(fn as never) } },
        sendAsBot() {},
      } as unknown as BanterNet['chat'],
      vehicleOf: (id) => (id === 1 ? player : undefined),
      displayName: () => 'Host',
      botGearHooks: {} as unknown as BanterNet['botGearHooks'],
      botCord: () => null,
    }
    const banter = new HostBanter(game, terrain, net, {
      vehicles: [bot],
      brainList: [brain],
      setCreatureEncounterSpeaker() {},
    })
    try {
      expect(regenListeners.size).toBe(1)
      expect(chatListeners.size).toBe(1)

      // Dispose player body while bot has a chase directive targeting it: sample/update must not panic.
      brain.directive = { kind: 'chase', leader: player, until: 100 }
      player.dispose()
      expect(() => banter.update(0.6)).not.toThrow()

      banter.dispose()
      expect(regenListeners.size).toBe(0)
      expect(chatListeners.size).toBe(0)
    } finally {
      banter.dispose()
      brain.dispose()
      bot.dispose()
      if (player.body.isValid()) player.dispose()
      world.free()
    }
  })

  it('preserves slot ids, names, and personality natures across terrain regeneration', () => {
    const saved = params.snapshot('all')
    const world = createWorld(9.81)
    const { game } = makeGame(world)
    const regenListeners = new Set<() => void>()
    const terrain = makeTerrain(regenListeners)
    const player = new MiraBuggy(game, terrain, new Vector3(0, 1, 0))
    player.id = 'player'
    params.set(botsKeepCount.def.id, true)
    params.set(botCount.def.id, 2)
    const manager = new BotManager(game, terrain, player)
    try {
      manager.update(1 / 60)
      expect(manager.vehicles).toHaveLength(2)
      const firstId = manager.vehicles[0].id
      const firstName = manager.vehicles[0].name
      const firstNature = { ...manager.traitsOf(0) }
      expect(firstId).toBe('bot-0')

      // Simulate same-world quality rebuild: terrain regenerates and bots respawn on the same seed.
      for (const listener of regenListeners) listener()
      expect(manager.vehicles).toHaveLength(0)

      manager.update(1 / 60)
      expect(manager.vehicles).toHaveLength(2)
      expect(manager.vehicles[0].id).toBe(firstId)
      expect(manager.vehicles[0].name).toBe(firstName)
      expect(manager.traitsOf(0)).toEqual(firstNature)

      // Simulate pacer/budget lowering botCount to 0 and restoring it: slot 0 keeps bot-0 and its nature.
      params.set(botCount.def.id, 0)
      manager.update(1 / 60)
      expect(manager.vehicles).toHaveLength(0)
      params.set(botCount.def.id, 2)
      manager.update(1 / 60)
      expect(manager.vehicles).toHaveLength(2)
      expect(manager.vehicles[0].id).toBe(firstId)
      expect(manager.vehicles[0].name).toBe(firstName)
      expect(manager.traitsOf(0)).toEqual(firstNature)

      // Ejecting slot 0 shifts bot-1 into slot 0; a newly added slot 1 gets a distinct id instead of colliding with bot-1.
      manager.ejectBot(0)
      expect(manager.vehicles).toHaveLength(1)
      expect(manager.vehicles[0].id).toBe('bot-1')
      params.set(botCount.def.id, 2)
      manager.update(1 / 60)
      expect(manager.vehicles).toHaveLength(2)
      expect(manager.vehicles[1].id).not.toBe(manager.vehicles[0].id)
    } finally {
      manager.dispose()
      player.dispose()
      world.free()
      params.applySnapshot(saved)
    }
  })

  it('preserves bot-grab stop across world rebuilds and host handoffs in HostBanter (#978)', () => {
    const world = createWorld(9.81)
    const { game } = makeGame(world)
    const regenListeners = new Set<() => void>()
    const terrain = makeTerrain(regenListeners)
    const player = new MiraBuggy(game, terrain, new Vector3(0, 1, 0))
    player.id = 'player'
    const bot = new MiraBuggy(game, terrain, new Vector3(12, 1, 0))
    bot.id = 'bot-0'
    const brain = new BotBrain(game, terrain, bot, player, 0)
    const chatListeners = new Set<(line: { from: number; text: string; bot: boolean; system?: boolean }) => void>()
    const roomPlay = new Map<number, import('../../shared/protocol').BotPlayState>()
    const net: BanterNet & { hostTerm: number } = {
      id: 1,
      isHost: true,
      hostTerm: 1,
      connected: true,
      mode: MODE_EXPLORE,
      players: new Map([[1, { id: 1, kind: 'buggy' }]]),
      chat: {
        lines: [],
        onHear(fn: unknown) { chatListeners.add(fn as never); return () => { chatListeners.delete(fn as never) } },
        sendAsBot() {},
      } as unknown as BanterNet['chat'],
      vehicleOf: (id) => (id === 1 ? player : undefined),
      displayName: () => 'Sam',
      botGearHooks: {} as unknown as BanterNet['botGearHooks'],
      botCord: () => null,
      botPlayStates: () => roomPlay,
      setBotPlayState: (id, state) => { roomPlay.set(id, state) },
    }
    const banter = new HostBanter(game, terrain, net, {
      vehicles: [bot],
      brainList: [brain],
      setCreatureEncounterSpeaker() {},
    })
    try {
      banter.update(0.6)
      const rescueBefore = banter.rescue
      expect(rescueBefore).not.toBeNull()
      expect(banter.play?.stopped(1)).toBe(false)

      // Player asks bots to stop; world rebuilds twice.
      for (const listener of chatListeners) listener({ from: 1, text: 'leave me alone', bot: false })
      expect(banter.play?.stopped(1)).toBe(true)
      expect(roomPlay.get(1)?.stopped).toBe(true)

      for (const listener of regenListeners) listener()
      expect(banter.rescue).toBeNull()
      banter.update(0.6)
      expect(banter.rescue).not.toBeNull()
      expect(banter.rescue).not.toBe(rescueBefore)
      expect(banter.play?.stopped(1)).toBe(true)

      // The preserved PlayDirector's tug hook must call the replacement HostRescue, not the disposed one.
      const oldTug = vi.spyOn(rescueBefore!, 'tug')
      const newTug = vi.spyOn(banter.rescue!, 'tug')
      const playHooks = (banter.play as unknown as { hooks: { tug: (bot: number, target: unknown, pull: { x: number; z: number }, hold: number) => unknown } }).hooks
      playHooks.tug(0xff00, player, { x: 1, z: 0 }, 5)
      expect(oldTug).not.toHaveBeenCalled()
      expect(newTug).toHaveBeenCalledTimes(1)

      // Host term changes (reconnect or host transfer): replacement PlayDirector stays stopped.
      net.hostTerm = 2
      banter.update(0.6)
      expect(banter.play?.stopped(1)).toBe(true)

      // Re-inviting bots back updates the synced room state.
      for (const listener of chatListeners) listener({ from: 1, text: 'you can play again', bot: false })
      expect(banter.play?.stopped(1)).toBe(false)
      expect(roomPlay.get(1)?.stopped).toBeUndefined()
    } finally {
      banter.dispose()
      brain.dispose()
      bot.dispose()
      player.dispose()
      world.free()
    }
  })
})
