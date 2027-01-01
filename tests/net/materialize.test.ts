import { describe, expect, it, vi } from 'vitest'
import { BOT_ID_BASE, encodeState } from '../../shared/protocol'
import { NetClient } from '../../src/net'
import { params } from '../../shared/params'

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

  it('uses a raised deck only for the visit that requested it (#1534)', () => {
    const { net, player } = fixture()
    const teleport = vi.fn(), pad = { position: { x: 2, y: 31, z: 3 }, heading: 0 }
    Object.assign(player, { teleport, restHeight: () => 1.2 })
    const terrain = { size: 2048, wrapSize: 2048, heightAt: () => -10 }
    Object.assign(net, { kind: 'buggy', slot: 0, ctx: { ...net.ctx, terrain,
      arrivalStart: () => ({ ...pad, deckY: 30, beside: [] }),
    } })
    net.placePlayerAtMaterialization(net.askedStart([]), [])
    expect(teleport.mock.calls[0][0].y).toBeCloseTo(31.2)
    expect(net.probePlayerMaterialization(3, 3).surfaceY).toEqual(-10)
    net.ctx.arrivalStart = undefined
    net.askedStart([])
    expect(net.probePlayerMaterialization(2, 3).surfaceY).toEqual(-10)
  })

  it('starts a wheeled vehicle on an ice floe over deep water, and off the floe refuses that water (#1019)', () => {
    // The bug: only the seabed and the sea were counted, so a start on a slab was moved to the shore or sunk.
    const { net, player } = fixture()
    const teleport = vi.fn()
    Object.assign(player, { teleport, restHeight: () => 1.2 })
    Object.assign(net, {
      kind: 'buggy', slot: 0,
      ctx: { ...net.ctx, terrain: {
        size: 2048, wrapSize: 2048, heightAt: () => -20, liquidKindAt: () => 'water', liquidHeightAt: () => 0, normalAt: () => ({ y: 1 }),
        floeTopAt: (x: number, z: number) => Math.hypot(x, z) < 40 ? 0.5 : -Infinity,
        spawnPoint: () => ({ position: { x: 300, y: 4, z: 300 }, heading: 0 }),
      } },
    })
    net.placePlayerAtMaterialization({ position: { x: 2, y: 0.5, z: 3 }, heading: 0.7 }, [])
    const [at, heading] = teleport.mock.calls[0]
    expect([at.x, at.y, at.z, heading]).toEqual([2, 1.7, 3, 0.7])
    expect(net.probePlayerMaterialization(60, 0)).toBeNull()
  })

  it('leaves a start on the sea at the surface when a wave passes over it, and one on the bed on the bed (#1065)', () => {
    // The bug: the crest was higher than the start chosen a moment before, and the Hovercraft was set on the bottom, 58 m down.
    const start = (y: number, bed: number) => {
      const { net, player } = fixture(), teleport = vi.fn()
      Object.assign(player, { teleport, restHeight: () => 1.2 })
      Object.assign(net, { kind: 'hovercraft', slot: 0, ctx: { ...net.ctx, terrain: {
        size: 2048, wrapSize: 2048, heightAt: () => bed, liquidKindAt: () => 'water', liquidHeightAt: () => 0.6, normalAt: () => ({ y: 1 }),
        spawnPoint: () => ({ position: { x: 300, y: 4, z: 300 }, heading: 0 }),
      } } })
      net.placePlayerAtMaterialization({ position: { x: 2, y, z: 3 }, heading: 0 }, [])
      return teleport.mock.calls[0][0].y
    }
    expect(start(0, -58)).toBeGreaterThan(0)
    expect(start(-57, -58)).toBeCloseTo(-56.8)
    expect(start(-0.8, -2)).toBeCloseTo(-0.8)
  })

  it('lands clear of a player and a bot it has heard from but does not draw yet (#1197)', () => {
    const { net } = fixture()
    const pad = { x: 100, y: 2, z: 100 }, place = vi.fn(() => pad)
    const heard = (p: number[]) => ({ buffer: { newest: { p } }, vehicle: { body: { translation: () => ({ x: 0, y: 0, z: 0 }) } } })
    Object.assign(net, {
      arrivalSpawnNeeded: true, pendingPadStack: null, players: new Map(),
      remotes: new Map([[2, heard([100, 2, 100])], [BOT_ID_BASE, heard([107, 2, 100])]]),
      arrivals: { isWaiting: () => true },
      ctx: {
        ...net.ctx, terrain: { materializationPoint: () => ({ position: { ...pad, clone: () => pad }, heading: 0 }) },
        restoreArrivalPose: () => false, onFreshArrival: () => {},
      },
      placePlayerAtMaterialization: place,
    })
    net.placeArrivalAfterWelcome()
    expect(place).toHaveBeenCalledWith(expect.anything(), [
      { x: 100, y: 2, z: 100, human: true },
      { x: 107, y: 2, z: 100, human: false },
    ])
  })

  it('still hears where the others stand when making the world blocked the page past the whole wait (#1197)', () => {
    const { net } = fixture()
    const place = vi.fn((_pad: unknown, _occupants: unknown[]) => ({ x: 1, y: 2, z: 3 }))
    let clock = 1000
    const now = vi.spyOn(performance, 'now').mockImplementation(() => clock)
    try {
      Object.assign(net, {
        arrivalSpawnNeeded: true, pendingPadStack: null, players: new Map([1, 2, 3].map(id => [id, { id }])),
        ctx: {
          ...net.ctx, terrain: { materializationPoint: () => ({ position: { x: 1, y: 2, z: 3, clone: () => ({ x: 1, y: 2, z: 3 }) }, heading: 0 }) },
          restoreArrivalPose: () => false, onFreshArrival: () => {},
        },
        placePlayerAtMaterialization: place, spawnRemote: () => ({ push: () => {} }),
      })
      net.placeArrivalAfterWelcome()
      expect(place).toHaveBeenCalledTimes(1)
      clock += 3000 // The first frame of the world, with both their positions waiting behind it.
      const input = { x: 0, y: 0, z: 0, w: 0, brakes: false, special: false, fire: false }
      for (const [id, x] of [[3, 107], [2, 100]]) {
        net.onState(encodeState({ id, t: 1, p: [x, 2, 100], q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0], input }).buffer)
      }
      expect(place).toHaveBeenCalledTimes(2)
      expect(place.mock.calls[1][1]).toEqual([{ x: 107, y: 2, z: 100, human: true }, { x: 100, y: 2, z: 100, human: true }])
      expect(net.arrivalPlacementPending).toBe(false)
    } finally { now.mockRestore() }
  })

  it("asks a link's start again once it hears who stands there, and only the people (#1065)", () => {
    const { net } = fixture()
    const at = (x: number) => ({ position: { x, y: 2, z: 3, clone: () => ({ x, y: 2, z: 3 }) }, heading: 0, beside: [] }), alone = at(1), clear = at(20)
    const place = vi.fn((_pad: unknown, _occupants: unknown[]) => ({ x: 1, y: 2, z: 3 })), arrivalStart = vi.fn((_others: readonly unknown[], again?: boolean) => again ? clear : alone)
    Object.assign(net, {
      arrivalSpawnNeeded: true, pendingPadStack: null, players: new Map([1, 2, BOT_ID_BASE].map(id => [id, { id }])),
      ctx: { ...net.ctx, terrain: {}, restoreArrivalPose: () => false, onFreshArrival: () => {}, arrivalStart },
      placePlayerAtMaterialization: place, spawnRemote: () => ({ push: () => {} }),
    })
    net.placeArrivalAfterWelcome()
    const input = { x: 0, y: 0, z: 0, w: 0, brakes: false, special: false, fire: false }
    for (const id of [2, BOT_ID_BASE]) net.onState(encodeState({ id, bot: id === BOT_ID_BASE, t: 1, p: [id === 2 ? 1 : 9, 2, 3], q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0], input }).buffer)
    expect(place.mock.calls.map(call => call[0])).toEqual([alone, clear])
    expect(arrivalStart.mock.calls).toEqual([[[], false], [[{ x: 1, y: 2, z: 3, human: true }], true]])
  })

  it("puts a friend at the pad, among the pad's own places, when a link's animal has no room for one more (#1065)", () => {
    const { net } = fixture(), at = (x: number) => ({ position: { x, y: 2, z: 3, clone: () => ({ x, y: 2, z: 3 }) }, heading: 0 }), pad = at(50)
    const place = vi.fn((_pad: unknown, _occupants: unknown[]) => ({ x: 1, y: 2, z: 3 }))
    Object.assign(net, {
      arrivalSpawnNeeded: true, pendingPadStack: null, players: new Map([1, 2].map(id => [id, { id }])),
      ctx: { ...net.ctx, terrain: { materializationPoint: () => pad }, restoreArrivalPose: () => false, onFreshArrival: () => {}, arrivalStart: (_others: unknown, again?: boolean) => again ? null : { ...at(1), beside: [{ x: 8, z: 3 }] } },
      placePlayerAtMaterialization: place, spawnRemote: () => ({ push: () => {} }),
    })
    net.placeArrivalAfterWelcome()
    const input = { x: 0, y: 0, z: 0, w: 0, brakes: false, special: false, fire: false }
    net.onState(encodeState({ id: 2, t: 1, p: [1, 2, 3], q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0], input }).buffer)
    expect(place.mock.calls.at(-1)![0]).toBe(pad)
    expect(net.besideStart).toBeUndefined()
  })

  it("chooses a link's start once more as the cover lifts, and never moves a visitor who has none (#1065)", () => {
    const { net } = fixture(), at = (x: number) => ({ position: { x, y: 0, z: 3 }, heading: 0, beside: [{ x: x + 8, z: 3 }] })
    const place = vi.fn(), arrivalStart = vi.fn((_others: readonly unknown[], again?: boolean | string) => again === 'lifting' ? at(20) : undefined)
    Object.assign(net, { ctx: { ...net.ctx, terrain: {}, arrivalStart }, placePlayerAtMaterialization: place })
    net.placeAsCoverLifts()
    expect(arrivalStart).not.toHaveBeenCalled()
    net.besideStart = []
    net.placeAsCoverLifts()
    expect(arrivalStart.mock.calls).toEqual([[[], 'lifting']])
    expect(place.mock.calls[0][0].position.x).toBe(20)
    expect(net.besideStart).toEqual([{ x: 28, z: 3 }])
    // No better answer: they stay where they are.
    arrivalStart.mockImplementation(() => undefined)
    net.placeAsCoverLifts()
    expect(place).toHaveBeenCalledTimes(1)
  })

  it("puts nobody anywhere while a link's start is looked for, and at once when the entry waits no longer (#1065)", async () => {
    for (const hurry of [false, true]) {
      const { net } = fixture(), at = (x: number) => ({ position: { x, y: 2, z: 3, clone: () => ({ x, y: 2, z: 3 }) }, heading: 0, beside: [] }), ends: (() => void)[] = []
      const place = vi.fn((_pad: unknown, _occupants: unknown[]) => ({ x: 1, y: 2, z: 3 })), fresh = vi.fn(), look = vi.fn((_others: readonly unknown[], _again?: boolean | string) => new Promise<void>(done => { ends.push(done) }))
      const alone = at(1), clear = at(20), input = { x: 0, y: 0, z: 0, w: 0, brakes: false, special: false, fire: false }
      Object.assign(net, {
        conn: { state: 'open' }, arrivalSpawnNeeded: true, pendingPadStack: null, players: new Map([1, 2].map(id => [id, { id }])),
        ctx: { ...net.ctx, terrain: {}, restoreArrivalPose: () => false, onFreshArrival: fresh, arrivalLook: look, arrivalStart: (_others: unknown, again?: boolean) => again ? clear : alone },
        placePlayerAtMaterialization: place, spawnRemote: () => ({ push: () => {} }), sendState: () => {}, sendHeartbeat: () => {},
      })
      net.placeArrivalAfterWelcome()
      net.placeArrivalAfterWelcome() // As every frame asks.
      expect([place.mock.calls.length, fresh.mock.calls.length, look.mock.calls.length, net.arrivalPlacementPending]).toEqual([0, 1, 1, true])
      if (!hurry) {
        ends[0]()
        await new Promise(done => setTimeout(done))
        expect(place.mock.calls.map(call => call[0])).toEqual([alone])
        // Somebody is heard from: looked for again, and no place is given out before that is over either.
        net.onState(encodeState({ id: 2, t: 1, p: [1, 2, 3], q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0], input }).buffer)
        expect([place.mock.calls.length, look.mock.calls.length, net.arrivalPlacementPending]).toEqual([1, 2, true])
        ends[1]()
        await new Promise(done => setTimeout(done))
        expect(place.mock.calls.map(call => call[0])).toEqual([alone, clear])
      } else {
        net.finishArrivalPlacement()
        expect(place.mock.calls[0][0]).toBe(alone)
        const before = place.mock.calls.length
        for (const end of ends) end()
        await new Promise(done => setTimeout(done))
        expect(place, 'the look ends after the car was put down').toHaveBeenCalledTimes(before)
      }
      expect(net.arrivalPlacementPending).toBe(false)
    }
  })

  it("places a visitor of a link anew after a drop, and again where the host set the hour during the first look (#1065)", async () => {
    const at = { position: { x: 1, y: 2, z: 3, clone: () => ({ x: 1, y: 2, z: 3 }) }, heading: 0, beside: [] }, hour = params.get('sun.timeOfDay')!.value
    const looks = (more = {}) => {
      const { net } = fixture(), ends: (() => void)[] = [], asked = vi.fn((_others: unknown, _again?: boolean) => at)
      Object.assign(net, {
        conn: { state: 'open' }, arrivalSpawnNeeded: true, pendingPadStack: null, players: new Map([[1, { id: 1 }]]), game: { host: 2 },
        ctx: { ...net.ctx, terrain: {}, restoreArrivalPose: () => false, onFreshArrival: vi.fn(), arrivalLook: () => new Promise<void>(done => { ends.push(done) }), arrivalStart: asked },
        placePlayerAtMaterialization: vi.fn(() => ({ x: 1, y: 2, z: 3 })), sendState: () => {}, sendHeartbeat: () => {}, ...more,
      })
      net.placeArrivalAfterWelcome()
      return { net, ends, asked }
    }
    try {
      const { net, ends, asked } = looks()
      net.onMessage({ type: 'param', id: 'sun.timeOfDay', value: 9, from: 2 })
      ends[0]()
      await new Promise(done => setTimeout(done))
      expect(asked.mock.calls.map(call => !!call[1])).toEqual([false])
      net.finishArrivalPlacement()
      expect(asked.mock.calls.map(call => !!call[1]), 'the place was looked for at the old hour').toEqual([false, true])
    } finally { params.set('sun.timeOfDay', hour, 'remote') }
    // The connection goes in the middle of it: nobody is put anywhere, and the next welcome looks for them again.
    const { net, ends, asked } = looks({ clearPendingReports: () => {}, leaveVoiceRoom: () => {}, noteDrop: () => {}, clock: { now: () => 1, reset: () => {} }, botKinds: new Map() })
    try { net.onDisconnect() } catch { /* The rest of what a drop clears is not in this fixture. */ }
    ends[0]()
    await new Promise(done => setTimeout(done))
    expect([asked.mock.calls.length, net.arrivalSpawnNeeded, net.looking]).toEqual([0, true, undefined])
  })

  it('stops waiting for someone who never says where they are', () => {
    const { net } = fixture()
    let clock = 1000
    const now = vi.spyOn(performance, 'now').mockImplementation(() => clock)
    try {
      net.pendingPadStack = { waited: 0, counted: clock }
      const over = Array.from({ length: 20 }, () => { clock += 17; return net.padWaitOver() })
      expect(over.indexOf(true)).toBe(14) // 15 frames of 17 ms: a quarter of a second.
    } finally { now.mockRestore() }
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

  it.each([
    { ground: 8, liquid: 4, y: 9 },
    { ground: 2, liquid: 12, y: 13 },
    { ground: 2, liquid: 3, y: 6 },
  ])('keeps the drive above new ground $ground and liquid $liquid on a late welcome', ({ ground, liquid, y }) => {
    const { net, player } = fixture()
    const rotation = { x: 0, y: 0.6, z: 0, w: 0.8 }
    const snapPose = vi.fn(), teleport = vi.fn()
    Object.assign(player.body, { translation: () => ({ x: 35, y: 6, z: -41 }), rotation: () => rotation })
    Object.assign(player, { restHeight: () => 1, snapPose, teleport })
    Object.assign(net, {
      everWelcomed: true, offlineArrival: 'rebuilding', enteredWorld: () => true,
      resetGear: vi.fn(), seat: { rescue: { release: vi.fn() } },
      ctx: { ...net.ctx, terrain: {
        heightAt: () => ground, liquidHeightAt: () => liquid,
        spawnPoint: () => ({ position: { x: 0, z: 0 }, heading: 0 }),
      } },
    })
    net.onTerrainRegenerated()
    expect(teleport).not.toHaveBeenCalled()
    if (y === 6) expect(snapPose).not.toHaveBeenCalled()
    else {
      expect(snapPose.mock.calls[0][0].toArray()).toEqual([35, y, -41])
      expect(snapPose.mock.calls[0][1]).toMatchObject(rotation)
    }
    // The exception ends here. A subsequent deliberate world change still uses its pad.
    net.onTerrainRegenerated()
    expect(teleport.mock.calls[0][0].toArray()).toEqual([0, Math.max(ground, liquid) + 1, 0])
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
      welcomed: true, wasHost: false, sessionDrops: 0, hostThroughDrop: false, game: {},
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
