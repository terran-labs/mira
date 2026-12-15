import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Quaternion, Scene, Vector3 } from 'three/webgpu'
import type { Game, System } from '../../src/core/Game'
import { emptyInput } from '../../src/core/Input'
import { createWorld, initPhysics, RAPIER } from '../../src/core/physics'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import { PlaceholderVehicle } from '../../src/vehicles/Vehicle'
import type { Terrain } from '../../src/world/Terrain'
import { HUMAN_CLEAR_RADIUS } from '../../src/world/terrain/spawn'
import { BotBrain } from '../../src/bots/BotBrain'
import { BotManager } from '../../src/bots/BotManager'
import { RaceBridge } from '../../src/net/races'
import { NetClient } from '../../src/net'
import { MAX_WORLD_BOTS, MAX_WORLD_VEHICLES, params } from '../../shared/params'
import '../../src/bots/params'
import { generateName } from '../../src/ui/data/names'
const effects = vi.hoisted(() => ({ attached: [] as { vehicle: { body: { isValid(): boolean } }; local: boolean; disposed: boolean }[] }))
vi.mock('../../src/vehicles/effects', () => ({ attachVehicleEffects: (_game: unknown, _terrain: unknown, vehicle: { body: { isValid(): boolean } }, options: {local: boolean}) => {
  const entry = { vehicle, local: options.local, disposed: false }; effects.attached.push(entry)
  return () => { expect(vehicle.body.isValid()).toBe(true); entry.disposed = true }
} }))
const terrain: Terrain = {
  size: 200, heightAt: () => 0, normalAt: (_x, _z, out) => out.set(0, 1, 0),
  spawnPoint: (i) => ({ position: new Vector3(i * 4, 2, 0), heading: 0 }), dispose() {},
}
let world: RAPIER.World
beforeAll(initPhysics)
beforeEach(() => {
  for (const p of params.all().filter(p => p.def.group === 'Bots')) params.set(p.def.id, p.def.default)
  effects.attached.length = 0
  world = createWorld(9.81)
  world.createCollider(RAPIER.ColliderDesc.cuboid(100, 0.5, 100).setTranslation(0, -0.5, 0))
})
afterEach(() => world.free())
function harness() {
  const systems: System[] = []
  const game = {
    world, scene: new Scene(), tick: 0, input: { state: emptyInput() },
    add<T extends System>(s: T) { systems.push(s); return s },
    remove(s: System) { const i = systems.indexOf(s); if (i >= 0) systems.splice(i, 1); s.dispose?.() },
  } as unknown as Game
  const step = () => { for (const s of systems) s.fixedUpdate?.(0.02); world.step(); for (const s of systems) s.postPhysics?.(0.02); game.tick++ }
  return { game, systems, step }
}
function stationaryTarget(game: Game, position = new Vector3(0, 0.5, 0)) {
  const target = new PlaceholderVehicle(game, terrain, position)
  target.body.setBodyType(RAPIER.RigidBodyType.Fixed, true)
  return target
}
describe('bot pursuit', () => {
  it.each(['placeholder', 'mira'])('%s closes distance and makes real Rapier contact with a stationary target when aggression allows ramming', kind => {
    params.set('bots.aggression', 2)
    const { game, step } = harness(), target = stationaryTarget(game)
    const bot = kind === 'mira' ? new MiraBuggy(game, terrain, new Vector3(0, 1, 25)) : new PlaceholderVehicle(game, terrain, new Vector3(0, 0.5, 25))
    const brain = game.add(new BotBrain(game, terrain, bot, target)); game.add(bot)
    let contact = false, nearest = Infinity
    for (let i = 0; i < 750 && !contact; i++) {
      step()
      nearest = Math.min(nearest, new Vector3().copy(bot.body.translation()).distanceTo(target.body.translation()))
      // Any of the bot's colliders counts: a Buggy that climbs onto the target can rest on it with
      // another collider, and since #712 held throttle no longer tips its hull onto the target.
      for (let c = 0; c < bot.body.numColliders(); c++) {
        world.contactPair(bot.body.collider(c), target.body.collider(0), manifold => { if (manifold.numContacts() > 0) contact = true })
      }
    }
    expect(brain.target).toBe(target); expect(nearest).toBeLessThan(4); expect(contact).toBe(true)
  })
  it.each([{ x: 10, sign: 1 }, { x: -10, sign: -1 }])('turns toward world x=$x while initially facing away', ({ x, sign }) => {
    const { game, step } = harness()
    const target = stationaryTarget(game, new Vector3(x, 0.5, -20))
    const bot = new PlaceholderVehicle(game, terrain, new Vector3(0, 0.5, 0), Math.PI)
    const brain = game.add(new BotBrain(game, terrain, bot, target)); game.add(bot)
    brain.fixedUpdate(0.02)
    // Facing +Z, world +X lies to the driver's left. Input must therefore be negative.
    expect(Math.sign(bot.input.x)).toBe(-sign)
    for (let i = 0; i < 30; i++) step()
    const forward = new Vector3(0, 0, -1).applyQuaternion(new Quaternion().copy(bot.body.rotation()))
    expect(Math.sign(forward.x)).toBe(sign)
  })
  it('selects nearest supplied target and honors drive and fire switches', () => {
    const { game } = harness(), player = stationaryTarget(game, new Vector3(0, 0.5, -30))
    const remote = stationaryTarget(game, new Vector3(5, 0.5, 0))
    const bot = new PlaceholderVehicle(game, terrain, new Vector3(0, 0.5, 0))
    const brain = new BotBrain(game, terrain, bot, player)
    brain.setTargets([bot, player, remote]); params.set('bots.targetMode', 1)
    params.set('bots.canDrive', false); params.set('bots.tagBeams', false)
    brain.fixedUpdate(2)
    expect(brain.target).toBe(remote); expect(bot.input.x).toBe(0); expect(bot.input.y).toBe(0); expect(bot.input.fire).toBe(false)
    params.set('bots.tagBeams', true); world.step(); brain.fixedUpdate(0.02)
    expect(bot.input.fire).toBe(true)
  })
  it('reverses when stuck and rescues only after the recovery interval', () => {
    const { game } = harness(), target = stationaryTarget(game)
    const bot = new PlaceholderVehicle(game, terrain, new Vector3(0, 0.5, 20))
    const brain = new BotBrain(game, terrain, bot, target)
    for (let i = 0; i < 76; i++) brain.fixedUpdate(0.02)
    expect(bot.input.y).toBeLessThan(0); expect(bot.input.brakes).toBe(true); expect(brain.rescues).toBe(0)
    for (let i = 0; i < 400; i++) brain.fixedUpdate(0.02)
    expect(brain.rescues).toBe(1)
  })
  it('paddles toward dry ground when already floating and rescues a flipped bot', () => {
    const { game } = harness(), target = stationaryTarget(game, new Vector3(0, 0.5, -20))
    const wet = { ...terrain, liquidHeightAt: (_x: number, z: number) => z > -10 ? 2 : -2 }
    const bot = new MiraBuggy(game, wet, new Vector3(0, 2, 0))
    const brain = new BotBrain(game, wet, bot, target); brain.fixedUpdate(0.02)
    expect(bot.input.y).toBeGreaterThan(0)
    expect(Math.abs(bot.input.x)).toBeLessThan(0.2)
    bot.body.setRotation(new Quaternion().setFromAxisAngle(new Vector3(0,0,1), Math.PI), true)
    const dryBrain = new BotBrain(game, terrain, bot, target)
    for (let i = 0; i < 210; i++) dryBrain.fixedUpdate(0.02)
    expect(dryBrain.rescues).toBe(1)
  })
  it('reverses before reaching optional lava and refuses underwater spawn positions', () => {
    const { game } = harness(), target = stationaryTarget(game, new Vector3(0, 0.5, -20))
    const wet = { ...terrain, liquidHeightAt: (_x: number, z: number) => z < -2 ? 2 : -2 }
    const bot = new PlaceholderVehicle(game, terrain, new Vector3(0, 0.5, 0))
    const brain = new BotBrain(game, wet, bot, target); brain.fixedUpdate(0.02)
    expect(bot.input.y).toBeLessThan(0)
    // Ground vehicles only: a hovercraft or jet may arrive over water, where it belongs.
    params.set('bots.count', 5); params.set('bots.fleet', 0)
    const manager = new BotManager(game, { ...terrain, liquidHeightAt: () => 10 }, target)
    try { manager.update(); expect(manager.vehicles).toHaveLength(0) } finally { params.set('bots.fleet', params.get('bots.fleet')!.def.default) }
  })
})
describe('bot population', () => {
  it('returns a stuck bot to dry ground without replacing its body, name or effects', () => {
    const {game,systems,step}=harness(), player=stationaryTarget(game)
    const wet={...terrain,liquidHeightAt:(_x:number,z:number)=>z>10?2:-Infinity}
    const manager=game.add(new BotManager(game,wet,player))
    params.set('bots.count',1);manager.update()
    const bot=manager.vehicles[0],handle=bot.body.handle,id=bot.id,name=bot.name
    bot.teleport(new Vector3(0,1,20));bot.body.setBodyType(RAPIER.RigidBodyType.Fixed,true)
    for(let i=0;i<700;i++)step()
    expect(manager.vehicles[0]).toBe(bot);expect(bot.body.handle).toBe(handle)
    expect(bot.id).toBe(id);expect(bot.name).toBe(name);expect(bot.body.translation().z).toBeLessThan(10)
    expect(effects.attached[0].disposed).toBe(false)
    expect(systems.some(s=>s instanceof BotBrain&&s.rescues>0)).toBe(true)
    manager.dispose()
  })

  it('keeps Rapier usable when graphics and count drop together or in adjacent frames', () => {
    const { game, systems, step } = harness(), player = stationaryTarget(game)
    const manager = game.add(new BotManager(game, terrain, player))
    const previousQuality = params.get('gfx.quality')!.value
    try {
      for (const separateFrames of [false, true]) {
        params.set('gfx.quality', 4); params.set('bots.count', 8); manager.update()
        expect(manager.vehicles).toHaveLength(8)
        for (let i = 0; i < 20; i++) step()
        params.set('gfx.quality', 2)
        if (separateFrames) { manager.update(); expect(manager.vehicles).toHaveLength(4); step() }
        params.set('bots.count', 0)
        // Use the real mutable update list, as Game.frame does.
        for (const system of systems) system.update?.(0.02, 1)
        expect(manager.vehicles).toHaveLength(0)
        expect(world.bodies.len()).toBe(1)
        expect(systems).toEqual([manager])
        for (let i = 0; i < 50; i++) step()
        expect(player.body.isValid()).toBe(true)
        expect(effects.attached.every(entry => entry.disposed)).toBe(true)
      }
    } finally { manager.dispose(); params.set('gfx.quality', previousQuality) }
  })

  it('follows the player into a vehicle swapped in place: targets, spawn centre and daydream', () => {
    const { game, systems, step } = harness()
    const old = new MiraBuggy(game, terrain, new Vector3(0, 1, 0)); game.add(old)
    const manager = game.add(new BotManager(game, terrain, old))
    try {
      params.set('bots.count', 2); params.set('daydream.seconds', 1); manager.update()
      for (let i = 0; i < 10; i++) step()
      // Idle long enough to start daydreaming in the old vehicle.
      for (let i = 0; i < 4; i++) manager.update(0.5)
      expect(manager.daydream.active).toBe(true)
      const brains = systems.filter((s): s is BotBrain => s instanceof BotBrain)
      expect(brains.length).toBe(2)
      expect(brains.every(b => b.target === old)).toBe(true)

      const next = new MiraBuggy(game, terrain, new Vector3(60, 1, 60)); game.add(next)
      manager.setPlayer(next)
      // At once: every bot chases the new vehicle, and the daydream built for the old one ends.
      expect(brains.every(b => b.target === next)).toBe(true)
      expect(manager.daydream.active).toBe(false)
      // And it stays so after the bots' own target refresh.
      for (let i = 0; i < 150; i++) step()
      expect(brains.every(b => b.target === next)).toBe(true)
      // New bots spawn round the new vehicle when materialize-near-player is enabled.
      params.set('bots.spawnNearPlayer', true)
      params.set('bots.count', 3); manager.update()
      const fresh = manager.vehicles[2].body.translation()
      expect(Math.hypot(fresh.x - 60, fresh.z - 60)).toBeLessThan(40)
      // The daydream picks up again, driving the new vehicle.
      for (let i = 0; i < 4; i++) manager.update(0.5)
      expect(manager.daydream.active).toBe(true)
      expect(manager.daydream.mind?.vehicle).toBe(next)
    } finally {
      manager.dispose()
      params.set('bots.spawnNearPlayer', params.get('bots.spawnNearPlayer')!.def.default)
      params.set('daydream.seconds', params.get('daydream.seconds')!.def.default)
    }
  })

  it('owns no vehicles remotely and creates fresh named bots on takeover', () => {
    const { game, systems } = harness(), player = stationaryTarget(game)
    const manager = new BotManager(game, terrain, player)
    params.set('bots.count', 2); manager.remote = true; manager.update()
    expect(manager.vehicles).toHaveLength(0); expect(systems).toHaveLength(0)
    manager.remote = false; manager.update()
    const old = [...manager.vehicles], ids = old.map(v => v.id)
    expect(new Set(ids).size).toBe(2)
    expect(old[0].name).toBe(generateName(`${params.get('world.seed')!.value}:${old[0].id}`, 'bot'))
    expect(effects.attached.every(e => !e.local)).toBe(true)
    manager.remote = true
    expect(manager.vehicles).toHaveLength(0); expect(systems).toHaveLength(0)
    expect(old.every(v => !v.body.isValid())).toBe(true)
    expect(effects.attached.every(e => e.disposed)).toBe(true)
    manager.update(); expect(manager.vehicles).toHaveLength(0)
    manager.remote = false; manager.update()
    expect(manager.vehicles).toHaveLength(2)
    expect(manager.vehicles.every(v => !ids.includes(v.id))).toBe(true)
    expect(manager.vehicles.every(v => !old.includes(v))).toBe(true)
    manager.dispose(); expect(effects.attached.every(e => e.disposed)).toBe(true)
  })
  it('spawns bots vertically stacked at the materialization point by default and near player when toggled', () => {
    const { game } = harness()
    const padTerrain: Terrain = {
      ...terrain,
      materializationPoint: () => ({ position: new Vector3(42, 2, -18), heading: 0.4 }),
    }
    const player = stationaryTarget(game, new Vector3(-60, 0.5, 60))
    const manager = game.add(new BotManager(game, padTerrain, player))
    try {
      expect(params.get('bots.spawnNearPlayer')!.value).toBe(false)
      params.set('bots.count', 3); manager.update()
      expect(manager.vehicles).toHaveLength(3)
      const [b0, b1, b2] = manager.vehicles.map(v => v.body.translation())
      expect(Math.hypot(b0.x - 42, b0.z + 18)).toBeLessThan(0.5)
      expect(Math.hypot(b1.x - 42, b1.z + 18)).toBeLessThan(0.5)
      expect(Math.hypot(b2.x - 42, b2.z + 18)).toBeLessThan(0.5)
      expect(b1.y - b0.y).toBeGreaterThanOrEqual(3.1)
      expect(b2.y - b1.y).toBeGreaterThanOrEqual(3.1)

      params.set('bots.spawnNearPlayer', true)
      params.set('bots.count', 4); manager.update()
      const near = manager.vehicles[3].body.translation()
      expect(Math.hypot(near.x - (-60), near.z - 60)).toBeLessThan(40)
    } finally {
      manager.dispose()
      params.set('bots.spawnNearPlayer', false)
    }
  })

  it('never materializes bots vertically above local or remote human players on the materialization pad', () => {
    const { game } = harness()
    const padTerrain: Terrain = {
      ...terrain,
      materializationPoint: () => ({ position: new Vector3(42, 2, -18), heading: 0.4 }),
    }
    const localPlayer = stationaryTarget(game, new Vector3(42, 0.5, -18))
    const remoteHuman = stationaryTarget(game, new Vector3(50, 0.5, -18))
    const manager = game.add(new BotManager(game, padTerrain, localPlayer))
    manager.setTargets([localPlayer, remoteHuman])
    try {
      expect(params.get('bots.spawnNearPlayer')!.value).toBe(false)
      params.set('bots.count', 4); manager.update()
      expect(manager.vehicles).toHaveLength(4)
      const humans = [localPlayer.body.translation(), remoteHuman.body.translation()]
      for (const bot of manager.vehicles) {
        const bp = bot.body.translation()
        for (const hp of humans) {
          expect(Math.hypot(bp.x - hp.x, bp.z - hp.z)).toBeGreaterThanOrEqual(HUMAN_CLEAR_RADIUS)
        }
        expect(bp.y).toBeLessThan(3)
      }
      // Every spawned bot is horizontally separated from the other bots too.
      for (let i = 0; i < manager.vehicles.length; i++) {
        for (let j = i + 1; j < manager.vehicles.length; j++) {
          const a = manager.vehicles[i].body.translation(), b = manager.vehicles[j].body.translation()
          expect(Math.hypot(a.x - b.x, a.z - b.z)).toBeGreaterThanOrEqual(6.5)
        }
      }
    } finally {
      manager.dispose()
    }
  })

  it('spawns and removes bodies and systems when count changes', () => {
    const { game, systems } = harness(), player = stationaryTarget(game)
    const manager = new BotManager(game, terrain, player)
    params.set('bots.count', 5); manager.update()
    expect(manager.vehicles).toHaveLength(5); expect(systems).toHaveLength(10)
    expect(world.bodies.len()).toBe(6)
    expect(manager.vehicles.every(v => !v.isLocal)).toBe(true)
    params.set('bots.count', 2); manager.update()
    expect(manager.vehicles).toHaveLength(2); expect(world.bodies.len()).toBe(3); expect(systems).toHaveLength(4)
    manager.dispose(); expect(world.bodies.len()).toBe(1); expect(systems).toHaveLength(0)
  })
})
describe('wrapping world', () => {
  it('chases the nearest image of a target across the seam, and selects by wrapped distance', () => {
    const { game } = harness()
    const wrapping: Terrain = { ...terrain, size: 400, wrapSize: 400 }
    // 20 m apart across the seam at x = +-200; 380 m apart the long way round.
    const near = new PlaceholderVehicle(game, wrapping, new Vector3(-190, 0.5, 0)); near.body.setBodyType(RAPIER.RigidBodyType.Fixed, true)
    const far = new PlaceholderVehicle(game, wrapping, new Vector3(120, 0.5, 0)); far.body.setBodyType(RAPIER.RigidBodyType.Fixed, true)
    // Heading 0 faces -Z; -PI/2 about +Y faces +X, toward the seam.
    const bot = new PlaceholderVehicle(game, wrapping, new Vector3(190, 0.5, 0), -Math.PI / 2)
    const brain = new BotBrain(game, wrapping, bot, near)
    brain.setTargets([near, far]); params.set('bots.targetMode', 1); params.set('bots.tagBeams', false); params.set('bots.approachSpread', 0)
    brain.fixedUpdate(0.02)
    expect(brain.target).toBe(near)
    // Straight ahead through the seam: full throttle, no turn back toward the far image.
    expect(bot.input.y).toBeGreaterThan(0); expect(Math.abs(bot.input.x)).toBeLessThan(0.2)
    // The same layout on a world that does not wrap: the other vehicle is nearer, and the
    // edge ahead is the end of the world.
    const flatBot = new PlaceholderVehicle(game, { ...terrain, size: 400 }, new Vector3(190, 0.5, 0), -Math.PI / 2)
    const flatBrain = new BotBrain(game, { ...terrain, size: 400 }, flatBot, near)
    flatBrain.setTargets([near, far]); flatBrain.fixedUpdate(0.02)
    expect(flatBrain.target).toBe(far)
  })
})

describe('the race director behind the race bridge', () => {
  /**
   * NetClient builds its bot manager remote and, every frame, runs the race bridge before the
   * update that makes the host's bots local. Before the fix the bridge installed its hooks in
   * that frame, while the bots were still remote, so the director got none and no race with
   * bots ever started for a host (v26.11.1500 to v26.11.1706).
   */
  function room(host: boolean) {
    const { game } = harness(), player = stationaryTarget(game)
    const manager = new BotManager(game, terrain, player)
    manager.remote = true
    const role = { id: 1, host, connected: true }
    const bridge = new RaceBridge({ now: () => 100, role: () => role, synced: () => true, bots: () => manager, candidates: () => [], send: () => {} })
    bridge.configure({ isDriving: () => true })
    /** One NetClient frame: the bridge first, then the bot role. */
    const frame = () => { bridge.update(); manager.remote = !role.host }
    const directed = () => (manager.races as unknown as { hooks: unknown }).hooks !== null
    return { manager, role, frame, directed }
  }

  it('directs races for a lone host from the frame it becomes host', () => {
    const r = room(true)
    r.frame()
    expect(r.manager.remote).toBe(false)
    expect(r.directed()).toBe(true)
  })

  it('follows the host role from guest to host, host to guest and back', () => {
    const r = room(false)
    r.frame(); expect(r.directed()).toBe(false)
    r.role.host = true; r.frame(); expect(r.directed()).toBe(true)
    r.role.host = false; r.frame(); expect(r.directed()).toBe(false)
    r.role.host = true; r.frame(); expect(r.directed()).toBe(true)
  })
})

describe('the host\'s bots through a dropped connection', () => {
  /**
   * A host whose socket dropped used to stop being host at once: every bot was cleared and,
   * on reconnect, rebuilt with new ids and names. Players saw every bot leave and new ones join
   * each time (v26.11.1707 and 1708 on the live site). The real NetClient role logic and the
   * real BotManager, with the connection and the room's welcome reduced to their state.
   */
  function hostWithBots(count: number) {
    const { game, step } = harness(), player = stationaryTarget(game)
    const manager = game.add(new BotManager(game, terrain, player))
    manager.remote = true // as NetClient's constructor leaves it
    const net = Object.create(NetClient.prototype) as Record<string, any>
    Object.assign(net, {
      bots: manager, id: 1, game: { host: 1 }, welcomed: true, conn: { state: 'open' },
      wasHost: false, localAfterFull: false, hostThroughDrop: false,
      botGear: new Map(), botKinds: new Map(), remotes: new Map(), uiDirty: false,
      // Object.create bypasses the field initializers used by disconnect cleanup.
      departing: new Map(), sessionDrops: 0,
      clock: { reset() {} }, raceBridge: { disconnect() {} }, resetGear() {}, event() {}, pingsSent: 0,
    })
    const previous = params.get('bots.count')!.value
    params.set('bots.count', count)
    net.updateBotRole(); manager.update()
    const ids = () => manager.vehicles.map(v => v.id).join(',')
    const drop = () => { net.conn.state = 'closed'; net.onDisconnect(true); net.updateBotRole(); manager.update() }
    const welcome = (host: number, id = 1) => { net.conn.state = 'open'; net.welcomed = true; net.hostThroughDrop = false; net.id = id; net.game = { host }; net.updateBotRole(); manager.update() }
    return { manager, ids, drop, welcome, step, restore: () => params.set('bots.count', previous) }
  }

  it('keeps the same bots, ids and names, through a drop and a reconnect as host', () => {
    const h = hostWithBots(3)
    try {
      const before = h.ids(), names = h.manager.vehicles.map(v => v.name).join(',')
      expect(h.manager.vehicles).toHaveLength(3)
      h.drop()
      expect(h.ids()).toBe(before)
      h.welcome(1)
      expect(h.ids()).toBe(before)
      expect(h.manager.vehicles.map(v => v.name).join(',')).toBe(names)
      expect(h.manager.remote).toBe(false)
    } finally { h.restore() }
  })

  it('clears them when the room handed the host to someone else meanwhile', () => {
    const h = hostWithBots(3)
    try {
      h.drop()
      h.welcome(2)
      expect(h.manager.remote).toBe(true)
      expect(h.manager.vehicles).toHaveLength(0)
    } finally { h.restore() }
  })

  it('after the hold expired, back as a new player hosting an empty room: still one fleet', () => {
    const h = hostWithBots(3)
    try {
      const before = h.ids()
      h.drop()
      h.welcome(7, 7) // a new player id, and the room's host
      expect(h.manager.remote).toBe(false)
      expect(h.ids()).toBe(before)
      expect(h.manager.vehicles).toHaveLength(3)
    } finally { h.restore() }
  })

  it('after the hold expired, back as a new player beside another host: no second fleet', () => {
    const h = hostWithBots(3)
    try {
      h.drop()
      h.welcome(2, 7) // someone else hosts now; we are player 7
      expect(h.manager.remote).toBe(true)
      expect(h.manager.vehicles).toHaveLength(0)
    } finally { h.restore() }
  })

  it('keeps driving its bots locally, without errors, if it never reconnects', () => {
    const h = hostWithBots(3)
    try {
      const before = h.ids()
      h.drop()
      expect(() => { for (let i = 0; i < 300; i++) { h.step(); h.manager.update(0.02) } }).not.toThrow()
      expect(h.ids()).toBe(before)
      expect(h.manager.remote).toBe(false)
    } finally { h.restore() }
  })
})

describe('twelve-vehicle world cap', () => {
  it('clamps bots.count at MAX_WORLD_BOTS even at Ultra quality and with keepCount on', () => {
    const { game } = harness(), player = stationaryTarget(game)
    const manager = game.add(new BotManager(game, terrain, player))
    const prevQuality = params.get('gfx.quality')!.value
    const prevKeep = params.get('bots.keepCount')!.value
    try {
      params.set('gfx.quality', 5)
      params.set('bots.keepCount', true)
      params.set('bots.count', 16)
      expect(params.get('bots.count')!.value).toBe(MAX_WORLD_BOTS)
      manager.update()
      expect(manager.vehicles).toHaveLength(MAX_WORLD_BOTS)
      expect(1 + manager.vehicles.length).toBe(MAX_WORLD_VEHICLES)
    } finally {
      manager.dispose()
      params.set('gfx.quality', prevQuality)
      params.set('bots.keepCount', prevKeep)
    }
  })

  it('caps and trims bots as human players fill the room without overwriting bots.count', () => {
    const { game } = harness(), player = stationaryTarget(game)
    const manager = game.add(new BotManager(game, terrain, player))
    const prevKeep = params.get('bots.keepCount')!.value
    try {
      params.set('bots.keepCount', true)
      params.set('bots.count', 8)
      manager.setPlayerCount(10)
      expect(manager.requested).toBe(2)
      manager.update()
      expect(manager.vehicles).toHaveLength(2)

      manager.setPlayerCount(12)
      expect(manager.requested).toBe(0)
      manager.update()
      expect(manager.vehicles).toHaveLength(0)

      manager.setPlayerCount(9)
      expect(manager.requested).toBe(3)
      manager.update()
      expect(manager.vehicles).toHaveLength(3)
      expect(params.get('bots.count')!.value).toBe(8)
    } finally {
      manager.dispose()
      params.set('bots.keepCount', prevKeep)
    }
  })

  it('synchronizes BotManager playerCount from NetClient welcome, join, leave, stoppedHere and dispose', () => {
    const { game } = harness(), player = stationaryTarget(game)
    const manager = game.add(new BotManager(game, terrain, player))
    const prevKeep = params.get('bots.keepCount')!.value
    try {
      params.set('bots.keepCount', true)
      params.set('bots.count', 8)
      const players = new Map<number, { id: number; bot?: boolean }>()
      for (let id = 1; id <= 10; id++) players.set(id, { id })
      players.set(0xff00, { id: 0xff00, bot: true })

      const net = Object.create(NetClient.prototype) as Record<string, any>
      Object.assign(net, {
        bots: manager, id: 1, game: { host: 1 }, welcomed: true, conn: { state: 'open' },
        wasHost: false, localAfterFull: false, hostThroughDrop: false,
        players, botGear: new Map(), botKinds: new Map(), remotes: new Map(), uiDirty: false,
        departing: new Map(), sessionDrops: 0, clock: { reset() {} }, raceBridge: { disconnect() {} },
        resetGear() {}, event() {}, pingsSent: 0, syncBotPlayerCount: (NetClient.prototype as any).syncBotPlayerCount,
        humanCount: (NetClient.prototype as any).humanCount,
      })
      net.updateBotRole()
      manager.update()
      // Bot entries in players do not reduce the human count; 10 humans leaves 2 bot seats.
      expect(manager.vehicles).toHaveLength(2)

      // 11th human joins -> 1 bot seat.
      players.set(11, { id: 11 })
      net.syncBotPlayerCount()
      manager.update()
      expect(manager.vehicles).toHaveLength(1)

      // Human leaves -> 2 bot seats again.
      players.delete(11)
      net.syncBotPlayerCount()
      manager.update()
      expect(manager.vehicles).toHaveLength(2)

      // Disconnect/dispose resets human count to 1.
      players.clear()
      net.welcomed = false
      net.hostThroughDrop = false
      net.syncBotPlayerCount()
      manager.update()
      expect(manager.vehicles).toHaveLength(8)
    } finally {
      manager.dispose()
      params.set('bots.keepCount', prevKeep)
    }
  })

  it('switches a live bot vehicle in place while keeping its slot, id, name, and personality traits', () => {
    const { game } = harness(), player = stationaryTarget(game)
    const manager = game.add(new BotManager(game, terrain, player))
    const prevKeep = params.get('bots.keepCount')!.value
    try {
      params.set('bots.keepCount', true)
      params.set('bots.count', 2)
      manager.update()
      expect(manager.vehicles).toHaveLength(2)
      const original = manager.vehicles[0], originalId = original.id, originalName = original.name
      const customTraits = { boldness: 0.91, curiosity: 0.12, sociability: 0.77, mischief: 0.64, patience: 0.25 }
      manager.setBotTraits(0, customTraits)
      const beforeSwap = vi.fn()
      manager.onBotBeforeSwap = beforeSwap

      expect(manager.setBotKind(0, 'tank')).toBe(false)
      expect(manager.setBotKind(0, 'jet')).toBe(true)
      expect(beforeSwap).toHaveBeenCalledTimes(1)
      const swapped = manager.vehicles[0]
      expect(swapped).not.toBe(original)
      expect(swapped.kind).toBe('jet')
      expect(swapped.id).toBe(originalId)
      expect(swapped.name).toBe(originalName)
      expect(manager.brainList[0]?.vehicle).toBe(swapped)
      expect(manager.brainList[0]?.mind?.personality).toMatchObject(customTraits)
      expect(effects.attached.filter(e => e.disposed)).toHaveLength(1)

      expect(manager.setBotKind(0, 'hovercraft')).toBe(true)
      expect(manager.vehicles[0]?.kind).toBe('hovercraft')
      expect(manager.setBotKind(0, 'buggy-syn3h')).toBe(true)
      expect(manager.vehicles[0]?.kind).toBe('buggy')
    } finally {
      manager.dispose()
      params.set('bots.keepCount', prevKeep)
    }
  })
})
