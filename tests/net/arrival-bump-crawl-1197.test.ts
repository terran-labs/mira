/**
 * #1197: A new arrival must not be bumped before touching a key or crawl on two wheels.
 *
 * When a second player landed on top of a parked player at Pad 0 (after `PAD_WAIT_MS` expired
 * before the first player's state arrived, after a terrain rebuild dropped `pendingPadStack`,
 * or after an occupant appeared during entry shader warmup before `materialize.begin`), the
 * newcomer dropped from `worldEntryHover()` onto the parked car's roof, pressing its suspension
 * down ~9 cm, counting pre-input rams on both pages, and pinning it to ~0.8 m/s on two wheels
 * when the driver pressed forward.
 */
import * as THREE from 'three/webgpu'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { params } from '../../shared/params'
import { encodeState, type PlayerInfo } from '../../shared/protocol'
import { emptyInput } from '../../src/core/Input'
import { FIXED_DT, initPhysics } from '../../src/core/physics'
import { NetClient } from '../../src/net'
import { RemotePlayer } from '../../src/net/RemotePlayer'
import { createVehicle, type VehicleKind } from '../../src/vehicles'
import { activeVehicles } from '../../src/vehicles/Vehicle'
import { Materialize, worldEntryMaterializeOptions } from '../../src/vehicles/effects/Materialize'
import { HUMAN_CLEAR_RADIUS } from '../../src/world/terrain/spawn'
import { harness } from '../vehicles2/harness'

beforeAll(initPhysics)
afterEach(() => {
  vi.restoreAllMocks()
  for (const p of params.all()) params.set(p.def.id, p.def.default)
})

const playerInfo = (id: number, slot: number, kind: VehicleKind = 'buggy'): PlayerInfo => ({
  id, name: `P${id}`, slot, score: 0, kind, colors: ['#ffffff', '#000000'],
})

function makeNetFixture(h: ReturnType<typeof harness>, player: ReturnType<typeof createVehicle>, id: number, slot: number, players: PlayerInfo[]) {
  const padPos = new THREE.Vector3(0, 2, 0)
  h.terrain.materializationPoint = () => ({ position: padPos.clone(), heading: 0 })
  h.terrain.spawnPoint = (i: number) => ({ position: new THREE.Vector3(i * 12, 2, 0), heading: 0 })
  const net = Object.create(NetClient.prototype) as NetClient & Record<string, any>
  Object.assign(net, {
    id, slot, kind: player.kind, welcomed: true, everWelcomed: true,
    game: { host: 1, mode: 2, it: 0, scores: {}, koth: { zone: null, holder: 0, contested: false, out: [] } },
    conn: { state: 'open', send: vi.fn() },
    players: new Map(players.map(p => [p.id, p])),
    remotes: new Map(),
    bots: null,
    arrivalSpawnNeeded: true,
    pendingPadStack: null,
    looking: undefined,
    offlineArrival: null,
    spotNormal: new THREE.Vector3(),
    heartbeat: { paused: false },
    pauseReason: null,
    sendTimer: 0,
    clock: { now: () => 1 },
    stats: { statesSent: 0, statesReceived: 0, heartbeats: 0, rams: 0 },
    shoves: { clear: vi.fn() },
    seat: { rescue: { stuck: false, release: vi.fn() } },
    resetGear: vi.fn(),
    enteredWorld: () => false,
    ctx: {
      player,
      game: h.game,
      terrain: h.terrain,
      restoreArrivalPose: () => false,
      onFreshArrival: () => {},
    },
  })
  return net
}

describe('arrival placement stays clear of parked players (#1197)', () => {
  it('reserves a shared canyon floor for simultaneous arrivals before any player has reported a position', () => {
    const h = harness()
    const players = [playerInfo(1, 0), playerInfo(2, 1), playerInfo(3, 2)]
    const cars = players.map(() => createVehicle(h.game, h.terrain, 'buggy', new THREE.Vector3(0, 1, 0)))
    const beside = [{ x: 27, z: 10 }, { x: 13, z: 10 }]
    try {
      for (const [i, car] of cars.entries()) {
        const net = makeNetFixture(h, car, i + 1, i, players) as any
        net.ctx.arrivalStart = (_others: unknown, again: boolean) => again ? undefined
          : { position: new THREE.Vector3(20, 2, 10), heading: 0, beside }
        net.placeArrivalAfterWelcome()
        net.finishPadStack()
        expect(car.body.translation()).toMatchObject(i === 0 ? { x: 20, z: 10 } : beside[i - 1])
      }
    } finally {
      for (const car of cars) car.dispose()
      h.world.free()
    }
  })

  it('keeps a late joiner clear of Pad 0 when an earlier human has not reported yet before PAD_WAIT_MS expires', () => {
    const h = harness()
    const bob = createVehicle(h.game, h.terrain, 'buggy', new THREE.Vector3(0, 1, 0))
    let clock = 1000
    const now = vi.spyOn(performance, 'now').mockImplementation(() => clock)
    try {
      const net = makeNetFixture(h, bob, 2, 1, [playerInfo(1, 0), playerInfo(2, 1)])
      ;(net as any).placeArrivalAfterWelcome()
      // Simulate Alice paused / stalled past the 250 ms wait so no state arrives for her.
      for (let i = 0; i < 20 && (net as any).pendingPadStack; i++) {
        clock += 20
        if ((net as any).padWaitOver()) (net as any).finishPadStack()
      }
      const pos = bob.body.translation()
      expect(Math.hypot(pos.x, pos.z), 'Bob keeps clear of Pad 0 reserved for unheard Alice').toBeGreaterThanOrEqual(HUMAN_CLEAR_RADIUS)
    } finally {
      now.mockRestore()
      bob.dispose()
      h.world.free()
    }
  })

  it('still places a late joiner on Pad 0 when the earlier human has reported far away', () => {
    const h = harness()
    const bob = createVehicle(h.game, h.terrain, 'buggy', new THREE.Vector3(0, 1, 0))
    const aliceCopy = createVehicle(h.game, h.terrain, 'buggy', new THREE.Vector3(80, 1, 80))
    try {
      const net = makeNetFixture(h, bob, 2, 1, [playerInfo(1, 0), playerInfo(2, 1)])
      const remoteAlice = new RemotePlayer(playerInfo(1, 0), aliceCopy)
      remoteAlice.push({ id: 1, t: 1, p: [80, 1, 80], q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0], input: emptyInput() }, 1, 20)
      net.remotes.set(1, remoteAlice)
      ;(net as any).placeArrivalAfterWelcome()
      const pos = bob.body.translation()
      expect(Math.hypot(pos.x, pos.z)).toBeLessThan(0.5)
    } finally {
      aliceCopy.dispose()
      bob.dispose()
      h.world.free()
    }
  })

  it('re-arms arrival placement when terrain regenerates while waiting for occupants in pendingPadStack', () => {
    const h = harness()
    const bob = createVehicle(h.game, h.terrain, 'buggy', new THREE.Vector3(0, 1, 0))
    try {
      const net = makeNetFixture(h, bob, 2, 1, [playerInfo(1, 0), playerInfo(2, 1)])
      ;(net as any).placeArrivalAfterWelcome()
      expect((net as any).pendingPadStack).not.toBeNull()
      ;(net as any).onTerrainRegenerated()
      expect(net.arrivalPlacementPending, 'rebuild during pendingPadStack must not drop arrival placement').toBe(true)
    } finally {
      bob.dispose()
      h.world.free()
    }
  })

  it('steps aside in finishArrivalPlacement if another player arrived on our pad during shader warmup', () => {
    const h = harness()
    const bob = createVehicle(h.game, h.terrain, 'buggy', new THREE.Vector3(0, 1, 0))
    const aliceCopy = createVehicle(h.game, h.terrain, 'buggy', new THREE.Vector3(0, 1, 0))
    try {
      // Bob arrived first while alone, before warmup finished.
      const net = makeNetFixture(h, bob, 1, 0, [playerInfo(1, 0)])
      ;(net as any).placeArrivalAfterWelcome()
      expect(net.arrivalPlacementPending).toBe(false)
      expect(Math.hypot(bob.body.translation().x, bob.body.translation().z)).toBeLessThan(0.5)

      // During warmEntryGraphics (still under lobby cover), Alice's state arrives at Pad 0.
      const remoteAlice = new RemotePlayer(playerInfo(2, 1), aliceCopy)
      remoteAlice.push({ id: 2, t: 1, p: [0, 0.7, 0], q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0], input: emptyInput() }, 1, 20)
      net.players.set(2, playerInfo(2, 1))
      net.remotes.set(2, remoteAlice)

      net.finishArrivalPlacement()
      const pos = bob.body.translation()
      expect(Math.hypot(pos.x, pos.z), 'Bob steps clear before materialize.begin runs').toBeGreaterThanOrEqual(HUMAN_CLEAR_RADIUS)
    } finally {
      aliceCopy.dispose()
      bob.dispose()
      h.world.free()
    }
  })

  it('records a player who joined while pendingPadStack was open and keeps clear of them', () => {
    const h = harness()
    const bob = createVehicle(h.game, h.terrain, 'buggy', new THREE.Vector3(0, 1, 0))
    const aliceCopy = createVehicle(h.game, h.terrain, 'buggy', new THREE.Vector3(50, 1, 0))
    const charlieCopy = createVehicle(h.game, h.terrain, 'buggy', new THREE.Vector3(0, 1, 0))
    try {
      const net = makeNetFixture(h, bob, 2, 1, [playerInfo(1, 0), playerInfo(2, 1)])
      ;(net as any).spawnRemote = (info: PlayerInfo) => new RemotePlayer(info, info.id === 1 ? aliceCopy : charlieCopy)
      ;(net as any).placeArrivalAfterWelcome()
      // Charlie joins after welcome and reports from Pad 0 before Alice reports from far away.
      net.players.set(3, playerInfo(3, 2))
      ;(net as any).onState(encodeState({ id: 3, t: 1, p: [0, 0.7, 0], q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0], input: emptyInput() }).buffer)
      ;(net as any).onState(encodeState({ id: 1, t: 1, p: [50, 0.7, 0], q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0], input: emptyInput() }).buffer)
      const pos = bob.body.translation()
      expect(Math.hypot(pos.x, pos.z), 'Bob keeps clear of Charlie who joined during the wait').toBeGreaterThanOrEqual(HUMAN_CLEAR_RADIUS)
    } finally {
      charlieCopy.dispose()
      aliceCopy.dispose()
      bob.dispose()
      h.world.free()
    }
  })
})

describe.each(['buggy', 'omega', 'cyber'] as const)('%s parked arrival is not bumped and pulls away on all wheels (#1197)', kind => {
  it('does not crawl on two wheels after a late joiner times out waiting for state and materializes', () => {
    const wa = harness(), wb = harness()
    const aLocal = createVehicle(wa.game, wa.terrain, kind, new THREE.Vector3(0, 1.0, 0), 0)
    const bLocal = createVehicle(wb.game, wb.terrain, kind, new THREE.Vector3(0, 1.0, 0), 0)
    aLocal.isLocal = false
    bLocal.isLocal = false
    const matB = new Materialize(wb.game, wb.terrain)
    let clock = 1000
    const now = vi.spyOn(performance, 'now').mockImplementation(() => clock)
    let bOnA: ReturnType<typeof createVehicle> | undefined
    let aOnB: ReturnType<typeof createVehicle> | undefined
    try {
      // Settle Alice cleanly at Pad 0 before Bob joins.
      for (let i = 0; i < 60; i++) {
        aLocal.fixedUpdate(FIXED_DT)
        wa.world.step()
        aLocal.postPhysics(FIXED_DT)
      }
      const cleanY = aLocal.body.translation().y
      const expectedWheels = aLocal.wheelsGrounded

      // Bob arrives while Alice's state is delayed past PAD_WAIT_MS, then materializes.
      const netB = makeNetFixture(wb, bLocal, 2, 1, [playerInfo(1, 0, kind), playerInfo(2, 1, kind)])
      ;(netB as any).placeArrivalAfterWelcome()
      for (let i = 0; i < 20 && (netB as any).pendingPadStack; i++) {
        clock += 20
        if ((netB as any).padWaitOver()) (netB as any).finishPadStack()
      }
      netB.finishArrivalPlacement()
      void matB.begin(bLocal, { ...worldEntryMaterializeOptions(), stagedArrival: false, holdSeconds: 0.3 })

      const bp0 = bLocal.body.translation()
      bOnA = createVehicle(wa.game, wa.terrain, kind, new THREE.Vector3(bp0.x, bp0.y, bp0.z), 0)
      aOnB = createVehicle(wb.game, wb.terrain, kind, new THREE.Vector3(0, cleanY, 0), 0)
      bOnA.isLocal = false
      aOnB.isLocal = false
      const remB = new RemotePlayer(playerInfo(2, 1, kind), bOnA)
      const remA = new RemotePlayer(playerInfo(1, 0, kind), aOnB)
      remB.groundAt = () => 0
      remA.groundAt = () => 0

      let t = 0
      const stepBoth = () => {
        if (Math.round(t * 50) % 2 === 0) {
          remA.push({ id: 1, t, ...aLocal.getState() }, t, 20)
          remB.push({ id: 2, t, ...bLocal.getState() }, t, 20)
        }
        remB.steer(t - 0.08, 1, aLocal.body.translation(), 40, 0.1)
        remA.steer(t - 0.08, 1, bLocal.body.translation(), 40, 0.1)
        matB.fixedUpdate(FIXED_DT)
        aLocal.fixedUpdate(FIXED_DT); bOnA!.fixedUpdate(FIXED_DT)
        bLocal.fixedUpdate(FIXED_DT); aOnB!.fixedUpdate(FIXED_DT)
        wa.world.step(); wb.world.step()
        matB.postPhysics()
        aLocal.postPhysics(FIXED_DT); bOnA!.postPhysics(FIXED_DT)
        bLocal.postPhysics(FIXED_DT); aOnB!.postPhysics(FIXED_DT)
        t += FIXED_DT
        wa.game.time = wb.game.time = t
      }

      // Bob finishes materializing and settles while Alice has pressed no keys.
      for (let i = 0; i < 120; i++) stepBoth()
      const beforeW = aLocal.body.translation()
      expect(cleanY - beforeW.y, 'Alice must not be weighed down before pressing a key').toBeLessThan(0.04)
      expect(aLocal.wheelsGrounded, 'Alice rests on all wheels before pressing a key').toBe(expectedWheels)

      // Alice presses forward for 1 second: must pull away on all wheels instead of crawling at ~0.8 m/s on two wheels.
      const startX = beforeW.x, startZ = beforeW.z
      aLocal.input.y = 1
      for (let i = 0; i < 50; i++) stepBoth()
      const after1s = aLocal.body.translation()
      const moved = Math.hypot(after1s.x - startX, after1s.z - startZ)
      expect(moved, `${kind} pulls away cleanly in the first second`).toBeGreaterThan(3.0)
      expect(aLocal.wheelsGrounded, `${kind} stays on all wheels while pulling away`).toBe(expectedWheels)
    } finally {
      now.mockRestore()
      matB.dispose()
      bOnA?.dispose(); aOnB?.dispose()
      aLocal.dispose(); bLocal.dispose()
      wa.world.free(); wb.world.free()
    }
  })

  it.each(kind === 'omega' ? [0, 1] : [0])('spills cleanly off a vehicle that drove underneath a hovering materialization instead of pinning it (config %i)', config => {
    const h = harness()
    const parked = createVehicle(h.game, h.terrain, kind, new THREE.Vector3(0, 1.0, 0), 0, config)
    parked.isLocal = false
    const mat = new Materialize(h.game, h.terrain)
    let arriving: ReturnType<typeof createVehicle> | undefined
    try {
      for (let i = 0; i < 60; i++) {
        parked.fixedUpdate(FIXED_DT)
        h.world.step()
        parked.postPhysics(FIXED_DT)
      }
      const cleanY = parked.body.translation().y
      const expectedWheels = parked.wheelsGrounded

      arriving = createVehicle(h.game, h.terrain, kind, new THREE.Vector3(0, 3.0, 0), 0, config)
      arriving.isLocal = false
      const body = arriving.body
      const collisionGroups = () => Array.from({ length: body.numColliders() }, (_, i) => body.collider(i).collisionGroups())
      const originalGroups = collisionGroups()
      void mat.begin(arriving, { ...worldEntryMaterializeOptions(), at: new THREE.Vector3(0, 1.0, 0), stagedArrival: false, holdSeconds: 0.3 })
      // While arriving is held in the air, parked stays completely undisturbed.
      for (let i = 0; i < 12; i++) {
        mat.fixedUpdate(FIXED_DT)
        parked.fixedUpdate(FIXED_DT)
        arriving.fixedUpdate(FIXED_DT)
        h.world.step()
        mat.postPhysics()
        parked.postPhysics(FIXED_DT)
        arriving.postPhysics(FIXED_DT)
      }
      expect(Math.abs(parked.body.translation().y - cleanY)).toBeLessThan(0.03)

      // Release arriving and let physics settle 2.5 seconds.
      for (let i = 0; i < 130; i++) {
        mat.fixedUpdate(FIXED_DT)
        parked.fixedUpdate(FIXED_DT)
        arriving.fixedUpdate(FIXED_DT)
        h.world.step()
        mat.postPhysics()
        parked.postPhysics(FIXED_DT)
        arriving.postPhysics(FIXED_DT)
      }
      const p0 = parked.body.translation()
      const a0 = arriving.body.translation()
      expect(collisionGroups(), 'the arriving vehicle is solid again').toEqual(originalGroups)
      expect(arriving.wheelsGrounded, 'the arriving vehicle rests on its own wheels').toBe(expectedWheels)
      expect(Math.hypot(a0.x - p0.x, a0.z - p0.z), 'arriving vehicle spilled off parked roof').toBeGreaterThan(2.0)
      expect(cleanY - p0.y, 'parked vehicle is not weighed down').toBeLessThan(0.04)

      // Parked vehicle drives away cleanly on all wheels.
      const sx = p0.x, sz = p0.z
      parked.input.y = 1
      for (let i = 0; i < 50; i++) {
        parked.fixedUpdate(FIXED_DT)
        arriving.fixedUpdate(FIXED_DT)
        h.world.step()
        parked.postPhysics(FIXED_DT)
        arriving.postPhysics(FIXED_DT)
      }
      const p1 = parked.body.translation()
      expect(Math.hypot(p1.x - sx, p1.z - sz)).toBeGreaterThan(3.0)
      expect(parked.wheelsGrounded).toBe(expectedWheels)
    } finally {
      mat.dispose()
      parked.dispose()
      arriving?.dispose()
      h.world.free()
    }
  })
})

it('ignores stale vehicles from another freed physics world during Materialize release (#1197)', () => {
  const stale = harness()
  const leaked = createVehicle(stale.game, stale.terrain, 'buggy', new THREE.Vector3(0, 1.0, 0), 0)
  // Simulate a freed physics world whose vehicle was not disposed before another world releases a hold.
  stale.world.free()
  const live = harness()
  const arriving = createVehicle(live.game, live.terrain, 'buggy', new THREE.Vector3(0, 1.0, 0), 0)
  arriving.isLocal = false
  const mat = new Materialize(live.game, live.terrain)
  try {
    void mat.begin(arriving, { ...worldEntryMaterializeOptions(), stagedArrival: false, holdSeconds: 0.1 })
    for (let i = 0; i < 12; i++) {
      mat.fixedUpdate(FIXED_DT)
      arriving.fixedUpdate(FIXED_DT)
      live.world.step()
      mat.postPhysics()
      arriving.postPhysics(FIXED_DT)
    }
    expect(mat.isHeld(arriving)).toBe(false)
    expect(Number.isFinite(arriving.body.translation().y)).toBe(true)
  } finally {
    mat.dispose()
    arriving.dispose()
    live.world.free()
    // Clean the intentionally leaked vehicle out of activeVehicles without touching its freed world.
    activeVehicles.delete(leaked)
  }
})
