import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { ShoveQueue, shoveFor } from '../../src/net/shove'
import { SnapshotBuffer } from '../../src/net/SnapshotBuffer'
import { stepOwnMarker } from '../../src/net/itMarkerRules'
import { ItMarker } from '../../src/net/ItMarker'
import { RETIRE_FRAMES, freeRetired } from '../../src/core/retire'
import { ChatChannel } from '../../src/net/chat'
import { hillHold } from '../../src/net/bots'
import { NetClient } from '../../src/net/index'
import { MODE_KOTH } from '../../shared/protocol'

describe('net reliability audit regressions', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('shoveFor rejects NaN and Infinity positions or velocities instead of returning NaN push', () => {
    expect(shoveFor([Number.NaN, 0, 0], [5, 0, 0], [10, 0, 0], [0, 0, 0])).toBeNull()
    expect(shoveFor([0, 0, 0], [5, 0, Number.NaN], [10, 0, 0], [0, 0, 0])).toBeNull()
    expect(shoveFor([0, 0, 0], [5, 0, 0], [Number.NaN, 0, 0], [0, 0, 0])).toBeNull()
    expect(shoveFor([0, 0, 0], [5, 0, 0], [10, 0, 0], [0, 0, Number.POSITIVE_INFINITY])).toBeNull()
    const valid = shoveFor([0, 0, 0], [5, 0, 0], [10, 0, 0], [0, 0, 0])
    expect(valid).not.toBeNull()
    expect(valid!.every(Number.isFinite)).toBe(true)
  })

  it('ShoveQueue.add ignores non-finite now and clamps non-finite or negative delay', () => {
    const q = new ShoveQueue()
    q.add(1, [5, 0, 0], Number.NaN, 0.1)
    expect(q.take(100, () => -Infinity)).toHaveLength(0)

    q.add(2, [5, 0, 0], 10, Number.NaN)
    const due = q.take(10.2, () => -Infinity)
    expect(due).toHaveLength(1)
    expect(due[0].from).toBe(2)

    q.add(3, [5, 0, 0], 10, -5)
    expect(q.take(10.05, () => -Infinity)).toHaveLength(0)
    expect(q.take(10.15, () => -Infinity)).toHaveLength(1)
  })

  it('SnapshotBuffer rejects degenerate zero quaternions and slerp falls back to identity', () => {
    const buf = new SnapshotBuffer()
    const input = { x: 0, y: 0, z: 0, w: 0, brakes: false, special: false, fire: false }
    expect(buf.push({ t: 1, p: [0, 0, 0], q: [0, 0, 0, 0], v: [0, 0, 0], w: [0, 0, 0], input }, 1)).toBe(false)
    expect(buf.push({ t: 1, p: [0, 0, 0], q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0], input }, 1)).toBe(true)
    expect(buf.push({ t: 2, p: [1, 0, 0], q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0], input }, 2)).toBe(true)
    const sample = buf.sample(1.5, 0.25)
    expect(sample).not.toBeNull()
    const q = sample.q
    expect(Math.hypot(q[0], q[1], q[2], q[3])).toBeCloseTo(1, 5)
  })

  it('stepOwnMarker and ItMarker ignore non-finite dt and ItMarker retires its mesh on dispose', () => {
    const screenOf = (lift: number) => [0.5, 0.2 + lift * 0.01] as const
    const first = stepOwnMarker(null, 5, 0.1, screenOf, 0.016)
    const afterNaN = stepOwnMarker(first, 5, 0.1, screenOf, Number.NaN)
    expect(Number.isFinite(afterNaN.fade)).toBe(true)
    expect(Number.isFinite(afterNaN.opacity)).toBe(true)
    const afterInf = stepOwnMarker(afterNaN, 5, 0.1, screenOf, Number.POSITIVE_INFINITY)
    expect(Number.isFinite(afterInf.fade)).toBe(true)
    expect(Number.isFinite(afterInf.opacity)).toBe(true)

    const scene = new THREE.Scene()
    const game = {
      scene,
      camera: new THREE.PerspectiveCamera(),
      renderer: { domElement: { width: 800, height: 600 }, toneMappingExposure: 1 },
    }
    const marker = new ItMarker(game as never)
    marker.update(Number.NaN)
    marker.update(Number.POSITIVE_INFINITY)
    marker.update(0.016)
    expect(Number.isFinite((marker as unknown as { t: number }).t)).toBe(true)
    const mesh = (marker as unknown as { mesh: THREE.Mesh }).mesh
    let removedDisposed = false
    mesh.addEventListener('dispose' as never, () => { removedDisposed = true })
    marker.dispose()
    for (let i = 0; i < RETIRE_FRAMES; i++) freeRetired({})
    expect(removedDisposed).toBe(true)
    expect(scene.children).not.toContain(mesh)
  })

  it('ChatChannel.clearPendingEcho cancels stale echo timeout across room switches', () => {
    vi.useFakeTimers()
    const notes: string[] = []
    const chat = new ChatChannel({
      connected: () => true,
      selfId: () => 1,
      send: () => {},
      nameOf: () => 'Me',
      colorOf: () => '#fff',
    })
    chat.onShow(line => { if (line.system) notes.push(line.text) })
    expect(chat.send('hello')).toBe(true)
    chat.clearPendingEcho()
    vi.advanceTimersByTime(5000)
    expect(notes).toHaveLength(0)
    chat.dispose()
  })

  it('NetClient handles wrap-seam fire target, non-finite direction, wrapped remote fire audio, thunder timers, hillHold wrapSize, and leave pad-stack completion', () => {
    vi.useFakeTimers()
    const spawned: { o: number[]; d: number[] }[] = []
    const audioPlays: { kind: string; at: { x: number; y: number; z: number } }[] = []
    const gearCues: { kind: string; at: THREE.Vector3 }[] = []
    const detonations: THREE.Vector3[] = []
    const matches: unknown[] = []
    let finishPadCalls = 0

    const fake = Object.create(NetClient.prototype) as Record<string, unknown>
    fake.id = 1
    fake.disposed = false
    fake.welcomed = true
    fake.conn = { state: 'open' }
    fake.flares = []
    fake.thunderTimers = new Set()
    fake.players = new Map([[2, { id: 2, name: 'Remote', bot: false }]])
    fake.departed = new Map()
    fake.botKinds = new Map()
    fake.remotes = new Map()
    fake.stats = { shotsFired: 0 }
    fake.clock = { now: () => 10 }
    fake.game = { host: 1, mode: MODE_KOTH, it: 0, koth: { zone: { x: -1010, z: 0, inner: 10, outer: 30 }, holder: 0 } }
    fake.bots = { setMatch: (m: unknown) => matches.push(m) }
    fake.ctx = {
      game: { time: 5 },
      terrain: { wrapSize: 2048, liquidHeightAt: () => -Infinity },
      player: {
        object: { userData: {} },
        body: { translation: () => ({ x: 1018, y: 2, z: 0 }) },
      },
      audio: {
        play: (kind: string, at: { x: number; y: number; z: number }) => audioPlays.push({ kind, at }),
      },
    }
    fake.lasers = {
      aim: () => ({ id: 1, t: 10, o: [1018, 2, 0], d: [0, 0, -1], s: 100 }),
      spawn: (_id: number, shot: { o: number[]; d: number[] }) => spawned.push({ o: [...shot.o], d: [...shot.d] }),
      detonated: (_s: number, _id: number, at: THREE.Vector3) => detonations.push(at),
      reset: () => {},
    }
    fake.pesters = { spawn: () => {}, reset: () => {} }
    fake.blast = { reset: () => {} }
    fake.bungee = { reset: () => {} }
    fake.yoink = { reset: () => {} }
    fake.bigRed = { reset: () => {} }
    fake.remoteCharges = { reset: () => {}, end: () => {} }
    fake.botGear = new Map()
    fake.send = () => {}
    fake.canonical = (p: [number, number, number]) => p
    fake.vehicleOf = () => undefined
    fake.gearCue = (kind: string, at: THREE.Vector3) => gearCues.push({ kind, at })
    fake.reportCharges = () => {}
    fake.syncBotPeople = () => {}
    fake.syncBotPlayerCount = () => {}
    fake.displayName = () => 'Remote'
    fake.nameOf = () => 'Remote'
    fake.event = () => {}
    fake.removeRemote = () => {}
    fake.finishPadStack = () => { finishPadCalls++; fake.pendingPadStack = null }
    fake.pendingPadStack = { expected: new Set([2]), seen: new Set<number>() }

    // 1. fire() across wrap seam aims +X (+20 m) instead of -2028 m, and ignores NaN/zero direction.
    ;(fake as unknown as NetClient).fire(undefined, { x: -1010, y: 2, z: 0 })
    expect(spawned[0].d[0]).toBeGreaterThan(0.99)
    ;(fake as unknown as NetClient).fire([Number.NaN, 0, 0])
    expect(spawned[1].d).toEqual([0, 0, -1])
    ;(fake as unknown as NetClient).fire([0, 0, 0])
    expect(spawned[2].d).toEqual([0, 0, -1])

    // 2. syncBotMatch passes wrapSize into hillHold so ring near -1010 wraps next to host at +1018.
    ;(fake as unknown as { syncBotMatch(): void }).syncBotMatch()
    const expectedHold = hillHold({ x: -1010, z: 0, inner: 10, outer: 30 }, { x: 1018, z: 0 }, 2048)
    expect((matches[0] as { zone: { x: number; z: number } }).zone.x).toBeCloseTo(expectedHold.x, 4)

    // 3. thunderBurst cancels pending timers on resetGear('all') and tolerates NaN delay.
    ;(fake as unknown as { thunderBurst(s: number, at: THREE.Vector3, c: string, d: number): void }).thunderBurst(1, new THREE.Vector3(0, 0, 0), 'hit', 1)
    ;(fake as unknown as NetClient).resetGear('all')
    vi.advanceTimersByTime(3000)
    expect(gearCues).toHaveLength(0)

    ;(fake as unknown as { thunderBurst(s: number, at: THREE.Vector3, c: string, d: number): void }).thunderBurst(1, new THREE.Vector3(1, 2, 3), 'hit', Number.NaN)
    expect(gearCues).toHaveLength(1)
    ;(fake as unknown as NetClient).resetGear('all')
    vi.advanceTimersByTime(1500)
    expect(gearCues).toHaveLength(1)

    // 4. Remote fire audio plays at the nearest wrapped image, not across the 2048 m seam.
    ;(fake as unknown as { onMessage(msg: unknown): void }).onMessage({
      type: 'fire',
      from: 2,
      shot: { id: 9, t: 10, o: [-1020, 2, 0], d: [1, 0, 0], s: 100 },
    })
    expect(Math.abs(audioPlays.at(-1)!.at.x - 1028)).toBeLessThan(1e-3)

    // 5. Detonated ignores non-finite coordinates.
    ;(fake as unknown as { onMessage(msg: unknown): void }).onMessage({
      type: 'detonated',
      shooter: 2,
      shot: 9,
      at: [Number.NaN, 2, 0],
      cause: 'terrain',
    })
    expect(detonations).toHaveLength(0)

    // 6. Leave removes player from pendingPadStack.expected and finishes pad stack immediately.
    ;(fake as unknown as { onMessage(msg: unknown): void }).onMessage({ type: 'leave', id: 2 })
    expect(finishPadCalls).toBe(1)
  })
})
