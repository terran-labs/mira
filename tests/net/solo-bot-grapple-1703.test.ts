/**
 * Regression tests for #1703: in offline/solo play (`connected === false`, `isHost === false`,
 * `bots.remote === false`), locally simulated bots must resolve consistently through
 * `NetClient.vehicleOf`, `judgedId`, and `judgedVehicles` so Energy Grapple latches and tows
 * them (and sibling gear like Yoink, Pesters, and Lasers work) without breaking connected
 * non-host remote bot isolation.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { BOT_ID_BASE } from '../../shared/protocol'
import type { Game } from '../../src/core/Game'
import { initPhysics } from '../../src/core/physics'
import { Bungee, type BungeeVehicle } from '../../src/gear/bungee/Bungee'
import { noseWorld } from '../../src/gear/nose'
import { NetClient } from '../../src/net'
import { createVehicle } from '../../src/vehicles'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import { harness } from '../vehicles2/harness'

beforeAll(initPhysics)

const saved = new Map<string, unknown>()
afterEach(() => {
  vi.unstubAllGlobals()
  for (const [key, value] of saved) params.set(key, value as never)
  saved.clear()
})

function setParam(key: string, value: boolean | number) {
  if (!saved.has(key)) saved.set(key, params.get(key)!.value)
  params.set(key, value as never)
}

function setPose(v: Vehicle, x: number, y: number, z: number, yaw: number) {
  const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw)
  v.body.setTranslation({ x, y, z }, true)
  v.body.setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }, true)
  v.body.setLinvel({ x: 0, y: 0, z: 0 }, true)
  v.body.setAngvel({ x: 0, y: 0, z: 0 }, true)
  v.object.position.set(x, y, z)
  v.object.quaternion.copy(q)
}

interface NetProbe {
  id: number
  isHost: boolean
  connected: boolean
  vehicleOf(id: number): Vehicle | undefined
  ownsVehicle(id: number): boolean
  vehicleIds(): number[]
  vehicleIdOfBody(handle: number): number | null
  judgedId(handle: number): number | null
  judgedVehicles(): Generator<{ id: number; x: number; y: number; z: number; clearance: number }>
}

function makeNetProbe(opts: {
  world: ReturnType<typeof harness>['world']
  terrain: ReturnType<typeof harness>['terrain']
  player: Vehicle
  localBots: Vehicle[]
  botsRemote: boolean
  connected: boolean
  hostId: number
  remotes?: Map<number, { vehicle: Vehicle }>
  waitingIds?: Set<number>
}): NetProbe {
  const net = Object.create(NetClient.prototype)
  Object.assign(net, {
    id: 1,
    conn: { state: opts.connected ? 'open' : 'closed' },
    welcomed: opts.connected,
    localOffline: !opts.connected && !opts.botsRemote,
    localAfterFull: false,
    hostThroughDrop: false,
    game: { host: opts.hostId },
    remotes: opts.remotes ?? new Map(),
    arrivals: opts.waitingIds ? { isWaiting: (id: number) => opts.waitingIds!.has(id) } : null,
    bots: { remote: opts.botsRemote, vehicles: opts.localBots },
    ctx: {
      player: opts.player,
      terrain: opts.terrain,
      game: { world: opts.world },
    },
  })
  return net as NetProbe
}

describe('offline solo local bot resolution and grapple towing (#1703)', () => {
  it('resolves local bots in solo/offline play and keeps Grapple latched and towing buggy-syn3h -> buggy across physics steps', () => {
    setParam('bungee.allowed', true)
    setParam('bungee.vehicles', true)

    const h = harness(9.81, false)
    vi.stubGlobal('window', { performance })
    vi.stubGlobal('document', { pointerLockElement: null })
    const game = h.game as unknown as Game & { time: number; camera: THREE.PerspectiveCamera; input: { state: { fire: boolean } } }
    game.time = 0
    game.camera = new THREE.PerspectiveCamera()
    ;(game as unknown as { canvas: object }).canvas = {}
    Object.assign(game.input, { state: { ...(game.input as { state: object }).state, fire: false } })

    const player = createVehicle(game, h.terrain, 'buggy-syn3h', new THREE.Vector3(0, 20, 0), 0)
    const bot = createVehicle(game, h.terrain, 'buggy', new THREE.Vector3(0, 20, -12), 0)
    const grapple = new Bungee(game, {
      self: () => net.id,
      vehicleOf: id => net.vehicleOf(id) as BungeeVehicle | undefined,
      idOfBody: handle => net.vehicleIdOfBody(handle),
      owns: id => net.ownsVehicle(id),
      lagOf: () => 0,
      wrapSize: () => 0,
      now: () => game.time,
      inHand: () => true,
    }, { addEventListener() {} } as unknown as Window)

    const net = makeNetProbe({
      world: h.world,
      terrain: h.terrain,
      player,
      localBots: [bot],
      botsRemote: false,
      connected: false,
      hostId: 0,
    })

    try {
      for (const v of [player, bot]) {
        v.body.setGravityScale(0, true)
      }
      setPose(player, 0, 20, 0, 0)
      setPose(bot, 0, 20, -12, Math.PI)
      h.world.propagateModifiedBodyPositionsToColliders()
      h.world.step()

      const botId = BOT_ID_BASE
      expect(net.connected).toBe(false)
      expect(net.isHost).toBe(false)
      expect(net.vehicleIdOfBody(bot.body.handle)).toBe(botId)
      expect(net.ownsVehicle(botId)).toBe(true)
      expect(net.vehicleIds()).toContain(botId)
      expect(net.vehicleOf(botId)).toBe(bot)
      expect(net.judgedId(bot.body.handle)).toBe(botId)
      expect([...net.judgedVehicles()].map(v => v.id)).toContain(botId)

      // Launch Energy Grapple straight from buggy-syn3h nose into the buggy bot ahead.
      const targetPos = bot.body.collider(0).translation()
      const origin = noseWorld(player, new THREE.Vector3())
      expect(grapple.launch([targetPos.x - origin.x, targetPos.y - origin.y, targetPos.z - origin.z])).toBe(true)

      for (let i = 0; i < 120 && !grapple.attached; i++) {
        grapple.fixedUpdate(0.02)
        h.world.step()
        game.time += 0.02
      }
      expect(grapple.attached).toBe(true)
      expect(grapple.stats.attachedVehicle).toBe(1)
      expect(grapple.cordOf(net.id)).toEqual({ flying: false, to: botId })

      // Pull the player backward along +Z and step 40 physics ticks: the cord must stay attached
      // (never whipping back off on the next pullCord tick) and tow the bot toward +Z.
      const startBotZ = bot.body.translation().z
      player.body.setLinvel({ x: 0, y: 0, z: 12 }, true)
      for (let i = 0; i < 40; i++) {
        grapple.fixedUpdate(0.02)
        h.world.step()
        game.time += 0.02
      }

      expect(grapple.attached).toBe(true)
      expect(grapple.cordOf(net.id)).toEqual({ flying: false, to: botId })
      expect(bot.body.translation().z).toBeGreaterThan(startBotZ + 1.0)
    } finally {
      grapple.dispose()
      player.dispose()
      bot.dispose()
      h.world.free()
    }
  })

  it('respects materializing holds on local solo bots and keeps connected non-host guests isolated to remote bot replicas', () => {
    const h = harness(9.81, false)
    const game = h.game as unknown as Game
    const player = createVehicle(game, h.terrain, 'buggy-syn3h', new THREE.Vector3(0, 20, 0), 0)
    const localBot = createVehicle(game, h.terrain, 'buggy', new THREE.Vector3(0, 20, -10), 0)
    const remoteBot = createVehicle(game, h.terrain, 'buggy', new THREE.Vector3(10, 20, -10), 0)

    try {
      const botId = BOT_ID_BASE
      const solo = makeNetProbe({
        world: h.world,
        terrain: h.terrain,
        player,
        localBots: [localBot],
        botsRemote: false,
        connected: false,
        hostId: 0,
      })

      localBot.object.userData.materializing = true
      expect(solo.judgedId(localBot.body.handle)).toBeNull()
      expect([...solo.judgedVehicles()].map(v => v.id)).not.toContain(botId)
      delete localBot.object.userData.materializing
      expect(solo.judgedId(localBot.body.handle)).toBe(botId)

      // Connected non-host guest (hostId = 2, bots.remote = true):
      // remote bots resolve ONLY through remotes (respecting arrivals), never localBots,
      // and the guest never owns or judges them.
      const guest = makeNetProbe({
        world: h.world,
        terrain: h.terrain,
        player,
        localBots: [localBot],
        botsRemote: true,
        connected: true,
        hostId: 2,
        remotes: new Map([[botId, { vehicle: remoteBot }]]),
      })
      expect(guest.isHost).toBe(false)
      expect(guest.vehicleOf(botId)).toBe(remoteBot)
      expect(guest.vehicleOf(botId + 1)).toBeUndefined()
      expect(guest.ownsVehicle(botId)).toBe(false)
      expect(guest.judgedId(localBot.body.handle)).toBeNull()
      expect(guest.judgedId(remoteBot.body.handle)).toBeNull()
      expect([...guest.judgedVehicles()].map(v => v.id)).toEqual([1])

      // While a remote bot is waiting in RemoteArrivals, vehicleOf must stay undefined
      // and must not fall through to localBots.
      const guestWaiting = makeNetProbe({
        world: h.world,
        terrain: h.terrain,
        player,
        localBots: [localBot],
        botsRemote: true,
        connected: true,
        hostId: 2,
        remotes: new Map([[botId, { vehicle: remoteBot }]]),
        waitingIds: new Set([botId]),
      })
      expect(guestWaiting.vehicleOf(botId)).toBeUndefined()
    } finally {
      player.dispose()
      localBot.dispose()
      remoteBot.dispose()
      h.world.free()
    }
  })
})
