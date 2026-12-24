import { describe, expect, it, vi } from 'vitest'
import { NetClient } from '../../src/net'
import { params } from '../../shared/params'
import { hoverSubMode } from '../../shared/previewParams'

// Exercise the real network entry points without constructing a renderer or opening sockets.
function fixture() {
  const player = { object: { userData: {} as Record<string, unknown> }, body: { handle: 7 } }
  const other = { object: { userData: {} as Record<string, unknown> }, body: { handle: 8 } }
  const net = Object.create(NetClient.prototype)
  Object.assign(net, {
    id: 1, ctx: { player, game: { time: 1 }, terrain: {} }, conn: { state: 'closed' },
    remotes: new Map(), bots: null, stats: { shotsFired: 0, rams: 0 },
    clock: { now: () => 1 }, lasers: { aim: vi.fn(() => ({ o: [0, 0, 0], d: [0, 0, -1] })), spawn: vi.fn() },
  })
  return { net, player, other }
}

describe('materialize hold in networking', () => {
  it('requests a new arrival spot only for a deliberate return from the lobby', () => {
    const { net } = fixture()
    const open = vi.fn()
    Object.assign(net, { conn: { open }, outsideWorld: true, arrivalSpawnNeeded: false, pendingPadStack: null })
    net.returnToWorld()
    expect(open).toHaveBeenCalledOnce()
    expect(net.arrivalPlacementPending).toBe(false)
    net.outsideWorld = true
    net.returnToWorld(true)
    expect(open).toHaveBeenCalledTimes(2)
    expect(net.arrivalPlacementPending).toBe(true)
  })

  it('uses a valid reload pose before trying the multiplayer pad and skips fresh-vehicle reset', () => {
    const { net } = fixture()
    Object.assign(net, { arrivalSpawnNeeded: true, pendingPadStack: null, players: new Map() })
    net.ctx.restoreArrivalPose = vi.fn(() => true)
    net.ctx.onFreshArrival = vi.fn()
    net.placePlayerAtMaterialization = vi.fn()
    net.placeArrivalAfterWelcome()
    expect(net.ctx.restoreArrivalPose).toHaveBeenCalledWith(false)
    expect(net.ctx.onFreshArrival).not.toHaveBeenCalled()
    expect(net.placePlayerAtMaterialization).not.toHaveBeenCalled()
    expect(net.arrivalPlacementPending).toBe(false)
  })

  it('resets transient vehicle modes before pad placement on a deliberate revisit', () => {
    const { net } = fixture()
    const order: string[] = []
    Object.assign(net, {
      arrivalSpawnNeeded: true, pendingPadStack: null, players: new Map(),
      ctx: {
        ...net.ctx,
        terrain: { materializationPoint: () => ({ position: { x: 1, y: 2, z: 3, clone: () => ({ x: 1, y: 2, z: 3 }) }, heading: 0.5 }) },
        restoreArrivalPose: vi.fn(() => false),
        onFreshArrival: vi.fn(() => order.push('fresh')),
      },
      placePlayerAtMaterialization: vi.fn(() => { order.push('place'); return { x: 1, y: 2, z: 3 } }),
    })
    net.placeArrivalAfterWelcome()
    expect(order).toEqual(['fresh', 'place'])
    expect(net.arrivalPlacementPending).toBe(false)
  })

  it('honors offline reload pose in finishArrivalPlacement and falls back to fresh spawn otherwise', () => {
    const { net, player } = fixture()
    const teleport = vi.fn()
    Object.assign(player, { teleport, restHeight: () => 1.2 })
    Object.assign(net, {
      conn: { state: 'closed' }, welcomed: false, slot: 0,
      arrivalSpawnNeeded: true, pendingPadStack: null,
      ctx: {
        ...net.ctx,
        terrain: {
          heightAt: () => 4,
          materializationPoint: () => ({ position: { x: 12, y: 4, z: -8 }, heading: 1.1 }),
          spawnPoint: () => ({ position: { x: 12, y: 4, z: -8 }, heading: 1.1 }),
        },
        restoreArrivalPose: vi.fn(() => true),
        onFreshArrival: vi.fn(),
      },
    })
    net.finishArrivalPlacement()
    expect(net.ctx.restoreArrivalPose).toHaveBeenCalledWith(true)
    expect(net.ctx.onFreshArrival).not.toHaveBeenCalled()
    expect(teleport).not.toHaveBeenCalled()

    net.arrivalSpawnNeeded = true
    net.ctx.restoreArrivalPose = vi.fn(() => false)
    net.finishArrivalPlacement()
    expect(net.ctx.onFreshArrival).toHaveBeenCalledOnce()
    expect(teleport).toHaveBeenCalledOnce()
    expect(teleport.mock.calls[0][0].x).toBe(12)
    expect(teleport.mock.calls[0][0].z).toBe(-8)
  })

  it('re-opens the socket from localAfterFull only on a deliberate lobby revisit', () => {
    const { net } = fixture()
    const open = vi.fn()
    Object.assign(net, {
      conn: { open }, outsideWorld: false, localAfterFull: true,
      joinStatus: 'You were ejected from this world. You may rejoin when you like.',
      arrivalSpawnNeeded: false, pendingPadStack: null,
      refusedRoom: 'public-alpine', overflowRetries: 2, busyRetries: 1, uiDirty: false,
    })
    net.returnToWorld(false)
    expect(open).not.toHaveBeenCalled()
    expect(net.localAfterFull).toBe(true)
    expect(net.arrivalPlacementPending).toBe(false)

    net.returnToWorld(true)
    expect(open).toHaveBeenCalledOnce()
    expect(net.localAfterFull).toBe(false)
    expect(net.joinStatus).toBe('')
    expect(net.refusedRoom).toBeNull()
    expect(net.overflowRetries).toBe(0)
    expect(net.busyRetries).toBe(0)
    expect(net.arrivalPlacementPending).toBe(true)
  })

  it('keeps existing pose across a transient disconnect without requesting a fresh spawn', () => {
    const { net } = fixture()
    Object.assign(net, {
      welcomed: true, wasHost: false, sessionDrops: 0, hostThroughDrop: false,
      arrivalSpawnNeeded: false, pendingPadStack: null,
      botKinds: new Map(), helloSent: true,
      leaveVoiceRoom: vi.fn(), noteDrop: vi.fn(), resetGear: vi.fn(),
      raceBridge: { disconnect: vi.fn() }, finishRemoteDepartures: vi.fn(), event: vi.fn(),
      clock: { reset: vi.fn() },
    })
    net.onDisconnect(true)
    expect(net.welcomed).toBe(false)
    expect(net.arrivalPlacementPending).toBe(false)
  })

  it('blocks outgoing beams while held and resumes firing when the flag is deleted', () => {
    const { net, player } = fixture()
    player.object.userData.materializing = true
    net.fire()
    expect(net.lasers.aim).not.toHaveBeenCalled()
    expect(net.stats.shotsFired).toBe(0)
    delete player.object.userData.materializing
    net.fire()
    expect(net.lasers.spawn).toHaveBeenCalledOnce()
    expect(net.stats.shotsFired).toBe(1)
  })

  it('does not judge beam hits on the local player until the hold ends', () => {
    const { net, player } = fixture()
    expect(net.judgedId(7)).toBe(1)
    player.object.userData.materializing = true
    expect(net.judgedId(7)).toBeNull()
    delete player.object.userData.materializing
    expect(net.judgedId(7)).toBe(1)
  })

  it.each(['player', 'other'] as const)('ignores contact when %s is held, before reading physics or sending a tag', held => {
    const f = fixture()
    f[held].object.userData.materializing = true
    expect(f.net.touching(f.player, f.other)).toBe(false)
    f.net.onContact(2, f.other)
    expect(f.net.stats.rams).toBe(0)
  })

  it('refuses a Pester launch during the hold without touching the projectile system', () => {
    const { net, player } = fixture()
    player.object.userData.materializing = true
    expect(net.launchPester(2)).toBe(false)
    expect(net.lasers.aim).not.toHaveBeenCalled()
  })
  it('drops relayed shoves received during the hold instead of queuing them until release', () => {
    const { net, player } = fixture()
    net.shoves = { add: vi.fn() }
    player.object.userData.materializing = true
    net.onMessage({ type: 'shove', from: 2, push: [3, 0, 0] })
    expect(net.shoves.add).not.toHaveBeenCalled()
  })

  it('drains already queued shoves without applying them during the hold', () => {
    const { net, player } = fixture()
    Object.assign(player.body, { linvel: () => ({ x: 0, y: 0, z: 0 }), setLinvel: vi.fn() })
    net.shoves = { take: vi.fn(() => [{ from: 2, push: [3, 0, 0] }]) }
    player.object.userData.materializing = true
    net.applyShoves()
    expect(net.shoves.take).toHaveBeenCalledOnce()
    expect((player.body as any).setLinvel).not.toHaveBeenCalled()
  })

})

/**
 * A link's start under the water (#1065). What must stay true: the arrival takes a start's own
 * height in that one case only, so no other arrival can be put under water or into the bed.
 */
describe('a start under the water', () => {
  function arrival(kind: string, liquid: 'water' | 'lava' | null = 'water') {
    const { net, player } = fixture()
    const teleport = vi.fn()
    Object.assign(player, { teleport, restHeight: () => 1.2 })
    Object.assign(net, {
      kind, slot: 0, conn: { state: 'closed' }, welcomed: false, pendingPadStack: null,
      ctx: {
        ...net.ctx,
        // A sea twenty metres deep.
        terrain: { heightAt: () => -20, liquidHeightAt: () => 0, liquidKindAt: () => liquid, spawnPoint: () => ({ position: { x: 0, y: 0, z: 0 }, heading: 0 }) },
        restoreArrivalPose: () => false,
      },
    })
    return (y: number, under: boolean, occupants: unknown[] = []) => {
      teleport.mockClear()
      net.placePlayerAtMaterialization({ position: { x: 5, y, z: 7 }, heading: .7, ...(under ? { under } : {}) }, occupants)
      expect(teleport).toHaveBeenCalledOnce()
      return { y: teleport.mock.calls[0][0].y as number, heading: teleport.mock.calls[0][1] as number }
    }
  }
  const SURFACE = 1.2

  it('keeps its height for a hovercraft between the bed and the surface', () => {
    const place = arrival('hovercraft')
    expect(place(-12, true)).toEqual({ y: -12, heading: .7 })
    expect(place(-18.5, true).y).toBe(-18.5)
    expect(place(-3, true).y).toBe(-3)
  })

  it('seats every other start on the surface', () => {
    const place = arrival('hovercraft')
    // A start that does not say it is under the water, whatever height it carries.
    expect(place(-12, false).y).toBe(SURFACE)
    // In the bed, and too near the surface for the craft to become the submarine.
    expect(place(-19.5, true).y).toBe(SURFACE)
    expect(place(-1, true).y).toBe(SURFACE)
    expect(place(NaN, true).y).toBe(SURFACE)
    // Somebody is already there.
    expect(place(-12, true, [{ x: 5, y: -11, z: 8, human: true }]).y).toBe(SURFACE)
    // A jet floats and does not dive; a frozen sea is not water to be under.
    expect(arrival('jet')(-12, true).y).toBe(SURFACE)
    expect(arrival('hovercraft', null)(-12, true).y).toBe(SURFACE)
  })

  it('is refused in a world that has turned the submarine off', () => {
    params.set(hoverSubMode.def.id, 0)
    try {
      expect(arrival('hovercraft')(-12, true).y).toBe(SURFACE)
    } finally {
      params.set(hoverSubMode.def.id, hoverSubMode.def.default)
    }
  })
})
