import RAPIER from '@dimforge/rapier3d-compat'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { MODE_EXPLORE, MODE_TAG, type PlayerInfo, type WireState } from '../../shared/protocol'
import { BoundsGuard } from '../../src/modes/Tag'
import { BotRamReporter } from '../../src/net/botRams'
import { ServerClock } from '../../src/net/Clock'
import { NetClient } from '../../src/net'
import { RemotePlayer } from '../../src/net/RemotePlayer'
import { ShoveQueue } from '../../src/net/shove'
import { DELAY_FLOOR, SnapshotBuffer } from '../../src/net/SnapshotBuffer'
import { emptyInputLike } from './helpers'

beforeAll(async () => {
  await RAPIER.init()
})

describe('ServerClock finite-input resilience', () => {
  it('ignores non-finite seed and pong inputs without poisoning offset or rtt', () => {
    let localMs = 1000
    const clock = new ServerClock(() => localMs)
    clock.seed(NaN)
    clock.seed(Infinity)
    expect(Number.isFinite(clock.now())).toBe(true)

    clock.seed(50)
    expect(clock.now()).toBeCloseTo(50, 4)

    localMs = 1040
    clock.pong(1000, 50.02)
    expect(clock.synced).toBe(true)
    const goodNow = clock.now()
    const goodRtt = clock.rtt

    localMs = 1080
    clock.pong(NaN, 50.06)
    clock.pong(1060, NaN)
    clock.pong(Infinity, 50.06)
    clock.pong(1060, Infinity)
    expect(Number.isFinite(clock.now())).toBe(true)
    expect(clock.rtt).toBe(goodRtt)
    expect(clock.now()).toBeCloseTo(goodNow + 0.04, 4)
  })

  it('recovers at once on the first slower pong after a device sleep stalls the local clock (#948)', () => {
    let local = 0, server = 1_000_000
    const clock = new ServerClock(() => local)
    for (let i = 0; i < 8; i++) {
      const sent = local
      local += 20; server += 20
      clock.pong(sent, (server - 10) / 1000)
      local += 2000; server += 2000
    }
    expect(Math.abs(clock.now() * 1000 - server)).toBeLessThan(15)

    // Device sleeps 30 s: room time advances while performance.now() stands still (macOS/iOS/Android).
    server += 30_000
    const sent = local
    local += 60; server += 60
    clock.pong(sent, (server - 30) / 1000)
    expect(Math.abs(clock.now() * 1000 - server)).toBeLessThan(100)
    expect(clock.rtt).toBeCloseTo(0.06, 4)

    // A 60 s sleep where a stale pre-sleep pong drains first, followed by one slower post-wake pong.
    const preSleepSent = local
    const preSleepServer = (server + 10) / 1000
    server += 60_000
    local += 20; server += 20
    clock.pong(preSleepSent, preSleepServer)
    const wakeSent = local
    local += 80; server += 80
    clock.pong(wakeSent, (server - 40) / 1000)
    expect(Math.abs(clock.now() * 1000 - server)).toBeLessThan(100)
  })

  it('keeps the quickest sample through extreme asymmetric jitter and delayed pongs on a continuous clock (#948)', () => {
    let local = 0, server = 1_000_000
    const clock = new ServerClock(() => local)
    for (let i = 0; i < 8; i++) {
      const sent = local
      local += 20; server += 20
      clock.pong(sent, (server - 10) / 1000)
      local += 2000; server += 2000
    }

    // Severe asymmetric jitter: 590 ms uplink, 10 ms downlink (rtt 600 ms, midpoint offset +290 ms).
    const jitterSent = local
    local += 600; server += 600
    clock.pong(jitterSent, (server - 10) / 1000)
    expect(Math.abs(clock.now() * 1000 - server)).toBeLessThan(15)

    // Continuous local clock with a 5 s in-flight stall (e.g. Windows sleep where performance.now() ticked).
    const stallSent = local
    const stallServer = (server + 10) / 1000
    local += 5050; server += 5050
    clock.pong(stallSent, stallServer)
    expect(Math.abs(clock.now() * 1000 - server)).toBeLessThan(15)
  })
})

describe('SnapshotBuffer and RemotePlayer resilience', () => {
  const makeState = (t: number, x = 0): WireState => ({
    id: 2, t, p: [x, 5, 0], q: [0, 0, 0, 1], v: [10, 0, 0], w: [0, 0, 0], input: emptyInputLike(),
  })

  it('rejects non-finite snapshots and guards non-finite dt/t/maxExtrapolate', () => {
    const buf = new SnapshotBuffer(8)
    expect(buf.push({ ...makeState(NaN), p: [0, 5, 0] }, 1)).toBe(false)
    expect(buf.push(makeState(1), NaN)).toBe(false)
    expect(buf.push({ ...makeState(1), p: [NaN, 5, 0] }, 1)).toBe(false)
    expect(buf.push({ ...makeState(1), q: [0, 0, Infinity, 1] }, 1)).toBe(false)
    expect(buf.states.length).toBe(0)

    expect(buf.push(makeState(1, 10), 1.05, 20)).toBe(true)
    expect(buf.push(makeState(1.05, 11), 1.12, 20)).toBe(true)
    expect(buf.push(makeState(1.1, 12), 1.18, 20)).toBe(true)

    const d1 = buf.delay(NaN)
    expect(Number.isFinite(d1)).toBe(true)
    expect(d1).toBeGreaterThanOrEqual(DELAY_FLOOR)

    const s1 = buf.sample(NaN, NaN)
    expect(s1.mode).not.toBe('empty')
    expect(Number.isFinite(s1.p[0])).toBe(true)
  })

  it('preserves converged timing via copyTimingFrom without resetting delay to floor', () => {
    const src = new SnapshotBuffer(8)
    for (let i = 0; i < 10; i++) {
      const t = 1 + i * 0.05
      src.push(makeState(t, i), t + 0.12 + (i % 2) * 0.02, 20, true)
    }
    for (let i = 0; i < 120; i++) src.delay(0.05, 0, 0.5)
    expect(src.autoDelay).toBeGreaterThan(DELAY_FLOOR + 0.05)

    const dst = new SnapshotBuffer(8)
    for (const s of [...src.states].reverse()) dst.push(s, s.t, 20, false)
    dst.copyTimingFrom(src)
    expect(dst.autoDelay).toBeCloseTo(src.autoDelay, 6)
    expect(dst.ping).toBeCloseTo(src.ping, 6)
    expect(dst.jitter).toBeCloseTo(src.jitter, 6)
  })

  it('ignores NaN groundAt results during RemotePlayer.steer', () => {
    const world = new RAPIER.World({ x: 0, y: 0, z: 0 })
    const body = world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased())
    const info: PlayerInfo = { id: 2, name: 'Remote', slot: 1, score: 0, kind: 'buggy', colors: ['#fff', '#000'] }
    const vehicle = {
      kind: 'buggy', body, input: emptyInputLike(), isLocal: true, id: '', name: '',
      zorb: { followsRemotePose: false }, object: new THREE.Object3D(),
      shiftBy(dx: number, dz: number) { const t = body.translation(); body.setTranslation({ x: t.x + dx, y: t.y, z: t.z + dz }, true) },
    }
    const r = new RemotePlayer(info, vehicle as never)
    r.groundAt = () => NaN
    r.push(makeState(1.0, 5), 1.0, 20)
    r.push(makeState(1.1, 6), 1.1, 20)
    r.steer(1.05, 1, { x: 0, y: 5, z: 0 }, 0, 0.1)
    world.step()
    const pos = body.translation()
    expect(Number.isFinite(pos.x)).toBe(true)
    expect(Number.isFinite(pos.y)).toBe(true)
    expect(Number.isFinite(pos.z)).toBe(true)
    expect(pos.y).toBeCloseTo(5, 3)
  })
})

describe('ShoveQueue and BotRamReporter hygiene', () => {
  it('skips zero-length pushes without producing NaN and supports remove/clear', () => {
    const q = new ShoveQueue()
    q.add(2, [0, 0, 0], 1, 0.1)
    q.add(3, [10, 0, 0], 1, 0.1)
    q.remove(3)
    expect(q.size).toBe(1)
    const due = q.take(2, () => -Infinity, [0, 0, 0])
    expect(due).toEqual([])
    q.add(4, [8, 0, 0], 2, 0.1)
    q.clear()
    expect(q.size).toBe(0)
  })

  it('canonicalizes bot pair keys across array reorderings and prunes departed bots', () => {
    const rep = new BotRamReporter(0.5)
    rep.enabled = true
    const a = { id: 'a' }
    const b = { id: 'b' }
    const first = rep.step(1.0, [[1000, a, 12], [1001, b, 5]], () => true)
    expect(first).toEqual([{ bot: 1000, other: 1001 }])

    // Reorder [b, a] while still touching within cooldown: must NOT double-report.
    const reordered = rep.step(1.1, [[1001, b, 5], [1000, a, 12]], () => true)
    expect(reordered).toEqual([])

    // Bot 1001 leaves and rejoins later: stale key was pruned, reset clears cleanly.
    expect(rep.step(1.2, [[1000, a, 12]], () => false)).toEqual([])
    rep.reset()
    const fresh = rep.step(1.3, [[1001, b, 5], [1000, a, 12]], () => true)
    expect(fresh).toEqual([{ bot: 1000, other: 1001 }])
  })
})

describe('BoundsGuard non-finite horizontal coordinate handling', () => {
  it('rescues non-finite horizontal coordinates and zeroes non-finite velocity', () => {
    const world = new RAPIER.World({ x: 0, y: 0, z: 0 })
    const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic())
    let teleported = 0
    let resetCalled = 0
    const player = {
      body,
      teleport(pos: THREE.Vector3) {
        teleported++
        body.setTranslation({ x: pos.x, y: pos.y, z: pos.z }, true)
      },
    }
    const terrain = {
      wrapSize: 2048,
      size: 2048,
      spawnPoint: () => ({ position: new THREE.Vector3(10, 5, 20), heading: 0 }),
    }
    const guard = new BoundsGuard(player as never, terrain as never)
    guard.onReset = () => { resetCalled++ }

    body.setTranslation({ x: NaN, y: 10, z: 0 }, true)
    guard.postPhysics()
    expect(teleported).toBe(1)
    expect(resetCalled).toBe(1)
    expect(Number.isFinite(body.translation().x)).toBe(true)

    body.setLinvel({ x: NaN, y: 0, z: 0 }, true)
    guard.postPhysics()
    const v = body.linvel()
    expect(v.x).toBe(0)
    expect(v.y).toBe(0)
    expect(v.z).toBe(0)
  })
})

describe('NetClient mode, wrap-seam spawn, and wrap-seam shove correctness', () => {
  it('hides ItMarker in MODE_EXPLORE even if game.it is non-zero', () => {
    const net = Object.create(NetClient.prototype)
    const remoteVehicle = { object: new THREE.Object3D(), body: { translation: () => ({ x: 0, y: 0, z: 0 }) }, colors: { body: '#fff', accent: '#000' }, setHidden: vi.fn() }
    const marker = { target: remoteVehicle as unknown }
    Object.assign(net, {
      outsideWorld: false,
      welcomed: true,
      id: 1,
      game: { it: 2, scores: {}, host: 1, locked: false, mode: MODE_EXPLORE, koth: { zone: null, holder: 0, contested: false, winner: 0, resetAt: 0, out: {} } },
      marker,
      remotes: new Map(),
      tagList: [],
      tags: { update: vi.fn() },
      hill: { setZone: vi.fn(), setImage: vi.fn(), tint: 'free' },
      arrivals: { update: vi.fn(), isWaiting: () => false },
      raceBridge: { update: vi.fn(), driving: true },
      botGear: new Map(),
      remoteCharges: { update: vi.fn() },
      conn: { state: 'open' },
      ctx: {
        player: { body: { translation: () => ({ x: 0, y: 0, z: 0 }) } },
        terrain: { wrapSize: 0 },
        game: { camera: new THREE.PerspectiveCamera(), scene: new THREE.Scene(), world: { getRigidBody: () => null }, time: 1 },
        setStatus: vi.fn(),
      },
      frameAt: 0,
      stallUntil: 0,
      pingTimer: 1,
      pingsSent: 0,
      uiTimer: 1,
      uiDirty: false,
      mapTimer: 1,
      frameGapTime: new Float64Array(8),
      frameGapMs: new Float64Array(8),
      frameGapHead: 0,
      frameGapCount: 0,
      recordFrameGap: vi.fn(),
      reportCharges: vi.fn(),
      updateRemoteTints: vi.fn(),
      updateBotRole: vi.fn(),
      updateHill: vi.fn(),
      placeHill: vi.fn(),
      syncBotMatch: vi.fn(),
      shareClock: vi.fn(),
      vehicleOf: (id: number) => (id === 2 ? remoteVehicle : undefined),
    })

    net.update(0.016)
    expect(marker.target).toBeNull()

    net.game.mode = MODE_TAG
    net.update(0.016)
    expect(marker.target).toBe(remoteVehicle)
  })

  it('computes shoveFor using toroidal nearestImage across the wrap seam', () => {
    const net = Object.create(NetClient.prototype)
    const sent: unknown[] = []
    Object.assign(net, {
      pendingPadStack: null,
      stats: { rams: 0 },
      preVel: [20, 0, 0],
      game: { mode: MODE_EXPLORE, it: 0 },
      id: 1,
      ctx: {
        player: { object: { userData: {} }, body: { translation: () => ({ x: 1022, y: 5, z: 0 }), linvel: () => ({ x: 20, y: 0, z: 0 }) } },
        terrain: { wrapSize: 2048 },
        audio: undefined,
      },
      event: vi.fn(),
      nameOf: () => 'Guest',
      send: (msg: unknown) => sent.push(msg),
    })
    const other = { object: { userData: {} }, body: { translation: () => ({ x: -1022, y: 5, z: 0 }), linvel: () => ({ x: 0, y: 0, z: 0 }) } }
    const remote = { sample: { v: [0, 0, 0] } }

    // Player at +1022 closing +20 m/s toward remote at canonical -1022 (= +1026 across 2048 wrap).
    net.onContact(2, other, remote)
    expect(sent).toHaveLength(1)
    const ram = sent[0] as { type: string; other: number; push: [number, number, number] }
    expect(ram.type).toBe('ram')
    expect(ram.other).toBe(2)
    expect(ram.push[0]).toBeGreaterThan(10)
    expect(Math.abs(ram.push[2])).toBeLessThan(1e-6)
  })

  it('spawns a new remote at the wrap-seam image nearest the local player', () => {
    const net = Object.create(NetClient.prototype)
    let spawnedAt: THREE.Vector3 | null = null
    const played: Array<{ sound: string; pos?: { x: number; y: number; z: number } }> = []
    const fakeVehicle = {
      kind: 'buggy',
      isLocal: true,
      id: '',
      name: '',
      body: {
        bodyType: () => RAPIER.RigidBodyType.Dynamic,
        setRotation: vi.fn(),
        translation: () => ({ x: 1028, y: 5, z: 0 }),
      },
      zorb: { followsRemotePose: false },
      setColors: vi.fn(),
    }
    Object.assign(net, {
      ctx: {
        player: { body: { translation: () => ({ x: 1020, y: 5, z: 0 }) } },
        terrain: { wrapSize: 2048 },
        game: { add: vi.fn() },
        audio: { play: (sound: string, pos?: { x: number; y: number; z: number }) => played.push({ sound, pos }) },
        onRemoteArrival: vi.fn(),
      },
      remotes: new Map(),
      departing: new Map(),
      groundAt: null,
      makeReplica: (_info: PlayerInfo, pos: THREE.Vector3) => {
        spawnedAt = pos.clone()
        return fakeVehicle
      },
      attachEffects: () => vi.fn(),
    })

    const info: PlayerInfo = { id: 2, name: 'SeamGuest', slot: 1, score: 0, kind: 'buggy', colors: ['#fff', '#000'] }
    const s: WireState = { id: 2, t: 10, p: [-1020, 5, 0], q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0], input: emptyInputLike() }
    net.spawnRemote(info, s)

    // Local is at +1020; canonical -1020 across 2048 wrap maps to +1028 (8 m away, not 2040 m).
    expect(spawnedAt).not.toBeNull()
    expect(spawnedAt!.x).toBeCloseTo(1028, 3)
    expect(played).toHaveLength(1)
    expect(played[0]!.pos?.x).toBeCloseTo(1028, 3)
  })

  it('snaps room clock, restarts remote latency estimates, and pings immediately on wake after sleep (#948)', () => {
    let local = 0, server = 1_000_000
    const clock = new ServerClock(() => local)
    for (let i = 0; i < 8; i++) {
      const sent = local
      local += 20; server += 20
      clock.pong(sent, (server - 10) / 1000)
      local += 2000; server += 2000
    }

    const buf = new SnapshotBuffer(32)
    const preT = server / 1000
    buf.push({ t: preT - 0.1, p: [0, 5, 0], q: [0, 0, 0, 1], v: [10, 0, 0], w: [0, 0, 0], input: emptyInputLike() }, preT - 0.07)
    buf.push({ t: preT - 0.05, p: [0.5, 5, 0], q: [0, 0, 0, 1], v: [10, 0, 0], w: [0, 0, 0], input: emptyInputLike() }, preT - 0.02)

    const sentMsgs: unknown[] = []
    const net = Object.create(NetClient.prototype)
    Object.assign(net, {
      clock,
      remotes: new Map([[2, { buffer: buf }]]),
      conn: { state: 'open' },
      pingsSent: 8,
      pingTimer: 1.9,
      lastPingAt: -Infinity,
      heartbeat: { visibility: vi.fn() },
      send: (msg: unknown) => sentMsgs.push(msg),
    })

    // Sleep 30 s with socket open: server advances 30 s while local clock stands still.
    server += 30_000

    // Returning to visible triggers an immediate ping instead of waiting up to 2 s,
    // and back-to-back resume events within 100 ms do not spam duplicate pings.
    const prevDoc = globalThis.document
    vi.stubGlobal('document', { hidden: false })
    try {
      net.onVisibility()
      net.onResumed()
    } finally {
      if (prevDoc === undefined) vi.unstubAllGlobals()
      else vi.stubGlobal('document', prevDoc)
    }
    expect(sentMsgs.filter((m) => (m as { type?: string }).type === 'ping')).toHaveLength(1)

    // Remote states arriving before the post-wake pong land with clock still 30 s behind.
    const postT = server / 1000
    buf.push({ t: postT, p: [300, 5, 0], q: [0, 0, 0, 1], v: [10, 0, 0], w: [0, 0, 0], input: emptyInputLike() }, clock.now())
    buf.push({ t: postT + 0.05, p: [300.5, 5, 0], q: [0, 0, 0, 1], v: [10, 0, 0], w: [0, 0, 0], input: emptyInputLike() }, clock.now())
    expect(buf.ping).toBeLessThan(-20)

    // First post-wake pong (slower 60 ms RTT) arrives.
    const wakePingSent = local
    local += 60; server += 60
    net.onMessage({ type: 'pong', t: wakePingSent, serverTime: (server - 30) / 1000 })

    // Clock snapped back to room time, remote buffer latency restarted, and fast pings re-armed.
    expect(Math.abs(clock.now() * 1000 - server)).toBeLessThan(100)
    expect(buf.ping).toBe(0)
    expect(buf.jitter).toBe(0)
    expect(buf.autoDelay).toBe(DELAY_FLOOR)
    expect(net.pingsSent).toBeLessThanOrEqual(1)
    expect(net.pingTimer).toBeLessThanOrEqual(0.25)

    // Subsequent remote states measure clean positive latency and interpolate without stalling.
    local += 50; server += 50
    const s1 = server / 1000 - 0.03
    buf.push({ t: s1, p: [301, 5, 0], q: [0, 0, 0, 1], v: [10, 0, 0], w: [0, 0, 0], input: emptyInputLike() }, clock.now())
    local += 50; server += 50
    const s2 = server / 1000 - 0.03
    buf.push({ t: s2, p: [301.5, 5, 0], q: [0, 0, 0, 1], v: [10, 0, 0], w: [0, 0, 0], input: emptyInputLike() }, clock.now())
    expect(buf.ping).toBeGreaterThanOrEqual(0)
    expect(buf.ping).toBeLessThan(0.2)
    const sample = buf.sample(clock.now() - buf.delay(0.05, 0, 0.5), 1)
    expect(sample.mode).toBe('interpolate')
    expect(sample.p[0]).toBeGreaterThan(300)
  })
})
