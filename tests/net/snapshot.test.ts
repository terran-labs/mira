import { describe, expect, it } from 'vitest'
import { decodeState, encodeState, STATE_BYTES } from '../../shared/protocol'
import { ServerClock } from '../../src/net/Clock'
import { type Snapshot, SnapshotBuffer } from '../../src/net/SnapshotBuffer'
import { emptyInputLike } from './helpers'

const snap = (t: number, x: number, vx = 10, yaw = 0): Snapshot => ({
  t,
  p: [x, 0, 0],
  q: [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)],
  v: [vx, 0, 0],
  w: [0, 0, 0],
  input: { ...emptyInputLike(), y: x },
})

function filled(): SnapshotBuffer {
  const b = new SnapshotBuffer(8)
  // A vehicle moving at 10 m/s, sampled 20 times a second.
  for (let i = 0; i <= 10; i++) b.push(snap(i * 0.05, i * 0.5, 10, i * 0.1), i * 0.05 + 0.03)
  return b
}

describe('SnapshotBuffer', () => {
  it('keeps the newest states up to capacity and drops out of order ones', () => {
    const b = filled()
    expect(b.states.length).toBe(8)
    expect(b.newest!.t).toBeCloseTo(0.5)
    expect(b.push(snap(0.2, 99), 0.6)).toBe(false)
    expect(b.newest!.p[0]).toBe(5)
  })

  it('interpolates position and rotation between the two states around the playback time', () => {
    const s = filled().sample(0.375, 1)
    expect(s.mode).toBe('interpolate')
    expect(s.p[0]).toBeCloseTo(3.75)
    // Yaw halfway between 0.7 and 0.8 rad.
    expect(2 * Math.asin(s.q[1])).toBeCloseTo(0.75, 3)
    // Input comes from the older state, which is what the vehicle was doing at that time.
    expect(s.input.y).toBeCloseTo(3.5)
  })

  it('holds the oldest state when playback is older than the buffer', () => {
    const s = filled().sample(-5, 1)
    expect(s.mode).toBe('interpolate')
    expect(s.p[0]).toBeCloseTo(1.5)
  })

  it('extrapolates along the newest velocity, then reports stale', () => {
    const b = filled()
    const e = b.sample(0.7, 1)
    expect(e.mode).toBe('extrapolate')
    expect(e.p[0]).toBeCloseTo(5 + 10 * 0.2)
    const stale = b.sample(3, 1)
    expect(stale.mode).toBe('stale')
    // Stops moving after the extrapolation limit.
    expect(stale.p[0]).toBeCloseTo(5 + 10 * 1)
  })

  it('estimates ping and derives the automatic delay with a 0.1 s floor', () => {
    const b = filled()
    expect(b.ping).toBeCloseTo(0.03, 3)
    expect(b.jitter).toBeLessThan(0.005)
    let d = 0
    for (let i = 0; i < 2000; i++) d = b.delay(0.02)
    expect(d).toBeCloseTo(0.1, 3)
    // High latency raises it toward ping * 1.5 + jitter * 8.
    b.ping = 0.2
    b.jitter = 0.01
    for (let i = 0; i < 5000; i++) d = b.delay(0.02)
    expect(d).toBeCloseTo(0.38, 2)
    expect(b.delay(0.02, 0.25)).toBe(0.25)
  })

  it('caps the automatic delay, and eases down to a cap that is lowered', () => {
    const b = filled()
    b.ping = 0.2
    b.jitter = 0.01
    let d = 0
    for (let i = 0; i < 5000; i++) d = b.delay(0.02, 0, 0.15)
    expect(d).toBeCloseTo(0.15, 3)
    // A good connection is unaffected: its delay sits at the floor, under the cap.
    const good = filled()
    for (let i = 0; i < 2000; i++) d = good.delay(0.02, 0, 0.15)
    expect(d).toBeCloseTo(0.1, 3)
    // A cap below the floor does not go under the floor.
    for (let i = 0; i < 2000; i++) d = b.delay(0.02, 0, 0.05)
    expect(d).toBeCloseTo(0.1, 3)
    // An explicit delay still overrides everything.
    expect(b.delay(0.02, 0.4, 0.15)).toBe(0.4)
    // Raised from a low delay the cap is approached, never passed.
    let worst = 0
    for (let i = 0; i < 5000; i++) worst = Math.max(worst, b.delay(0.02, 0, 0.2))
    expect(worst).toBeLessThanOrEqual(0.2)
    expect(worst).toBeCloseTo(0.2, 2)
  })

  it('keeps the automatic delay near its floor through one late burst', () => {
    // 1.5 s of states queued behind a stall, then handled at once: the 342 ms HUD report.
    const run = (measure: (late: boolean) => boolean) => {
      const b = new SnapshotBuffer()
      let t = 0
      const steady = (n: number) => { for (let i = 0; i < n; i++, t += 0.05) b.push(snap(t, t * 10), t + 0.01, 20, measure(false)) }
      steady(200)
      const handledAt = t + 1.5
      for (let i = 0; i < 30; i++, t += 0.05) b.push(snap(t, t * 10), handledAt, 20, measure(true))
      let worst = 0
      for (let i = 0; i < 200; i++) { steady(1); for (let k = 0; k < 3; k++) worst = Math.max(worst, b.delay(1 / 60)) }
      return worst
    }
    // Flagged as a local stall: no effect at all.
    expect(run((late) => !late)).toBeCloseTo(0.1, 3)
    // Even unflagged (a real network burst), one burst moves the delay only modestly.
    // Unflagged (a real network burst) it peaks near 0.24 s; before the jitter cap it reached 0.79 s.
    expect(run(() => true)).toBeLessThan(0.3)
  })

  it('still follows sustained jitter', () => {
    const b = new SnapshotBuffer()
    for (let i = 0; i < 400; i++) b.push(snap(i * 0.05, i), i * 0.05 + 0.05 + (i % 2 ? 0.04 : 0))
    expect(b.jitter).toBeGreaterThan(0.02)
    let d = 0
    for (let i = 0; i < 3000; i++) d = b.delay(1 / 60)
    expect(d).toBeGreaterThan(0.2)
  })

  it('ignores a stale replayed first state and follows slow heartbeats quickly', () => {
    // Joining replays a hidden tab's last heartbeat, 0.7 s old; then heartbeats arrive 30 ms old.
    const b = new SnapshotBuffer()
    b.push({ ...snap(0, 0), paused: true }, 0.7)
    for (let i = 1; i <= 3; i++) b.push({ ...snap(i, 0), paused: true }, i + 0.03)
    expect(b.ping).toBeCloseTo(0.03, 3)
    let d = 0
    for (let i = 0; i < 180; i++) d = b.delay(1 / 60)
    expect(d).toBeCloseTo(0.1, 3)
  })

  it('falls back to the floor within a few seconds of a restart', () => {
    const b = filled()
    b.ping = 0.5
    for (let i = 0; i < 600; i++) b.delay(1 / 60)
    expect(b.autoDelay).toBeGreaterThan(0.3)
    b.restartEstimate()
    expect(b.delay(1 / 60)).toBeCloseTo(0.1, 3)
    // A falling target is followed with a two second time constant.
    const c = filled()
    c.autoDelay = 0.8
    let d = 0
    for (let i = 0; i < 60 * 5; i++) d = c.delay(1 / 60)
    expect(d).toBeLessThan(0.16)
  })

  it('holds a paused vehicle still and keeps it responding through slow heartbeats', () => {
    const b = new SnapshotBuffer()
    b.push({ ...snap(0, 3, 10), paused: true }, 0)
    const s = b.sample(30, 1)
    expect(s.mode).toBe('extrapolate')
    expect(s.paused).toBe(true)
    expect(s.p[0]).toBe(3)
    expect(b.sample(200, 1).mode).toBe('stale')
  })

  it('picks the shortest arc between quaternions', () => {
    const b = new SnapshotBuffer()
    b.push({ ...snap(0, 0), q: [0, 0, 0, 1] }, 0)
    b.push({ ...snap(1, 0), q: [0, 0, 0, -1] }, 1)
    const s = b.sample(0.5, 1)
    expect(Math.abs(s.q[3])).toBeCloseTo(1)
  })

  it('never interpolates across a teleported discontinuity and advances epoch cleanly', () => {
    const b = new SnapshotBuffer(8)
    b.push(snap(1.0, 100, 10), 1.03)
    b.push(snap(1.05, 100.5, 10), 1.08)
    b.push({ ...snap(1.10, 220, 10), teleported: true }, 1.13)
    b.push(snap(1.15, 220.5, 10), 1.18)

    // Before the portal jump: smooth interpolation on epoch 0.
    const pre = b.sample(1.025, 1)
    expect(pre.p[0]).toBeCloseTo(100.25)
    expect(pre.epoch).toBe(0)

    // Mid-interval across the portal jump: holds pre-portal pose (zero midpoint smear).
    const across = b.sample(1.075, 1)
    expect(across.p[0]).toBeCloseTo(100.5)
    expect(across.epoch).toBe(0)

    // At and after the post-portal timestamp: snaps to post-portal epoch 1 and resumes smooth interpolation.
    const landed = b.sample(1.10, 1)
    expect(landed.p[0]).toBeCloseTo(220)
    expect(landed.epoch).toBe(1)

    const post = b.sample(1.125, 1)
    expect(post.p[0]).toBeCloseTo(220.25)
    expect(post.epoch).toBe(1)
  })

  it('round-trips the teleported flag in WireState without changing STATE_BYTES', () => {
    const raw = encodeState({ id: 7, ...snap(2.5, 220, 10), teleported: true, hoverSub: true })
    expect(raw.byteLength).toBe(STATE_BYTES)
    const decoded = decodeState(raw)!
    expect(decoded.teleported).toBe(true)
    expect(decoded.hoverSub).toBe(true)
    const plain = decodeState(encodeState({ id: 7, ...snap(2.5, 220, 10) }))!
    expect(plain.teleported).toBeUndefined()
  })

  it('a paused player parked on an ice slab says so, and it is read as neither a jump nor a shot (#1019)', () => {
    const parked = decodeState(encodeState({ id: 7, ...snap(2.5, 220, 10), paused: true, onIce: true }))!
    expect([parked.onIce, parked.teleported]).toEqual([true, undefined])
    // The room keeps a player's last state decoded and encodes it again for a newcomer.
    expect(decodeState(encodeState(parked))!.onIce).toBe(true)
    // A paused page given another place says so too (#1201), on the ice or off it, and a stopped game fires nothing.
    const firing = snap(2.5, 220, 10); firing.input = { ...firing.input, fire: true }
    for (const onIce of [true, undefined]) {
      const moved = decodeState(encodeState({ id: 7, ...firing, paused: true, onIce, teleported: true }))!
      expect([moved.onIce, moved.teleported, moved.input.fire]).toEqual([onIce, true, false])
    }
    expect(decodeState(encodeState({ id: 7, ...firing }))!).toMatchObject({ input: { fire: true } })
    expect(decodeState(encodeState({ id: 7, ...firing }))!.onIce).toBeUndefined()
    expect(decodeState(encodeState({ id: 7, ...snap(2.5, 220, 10), paused: true }))!.onIce).toBeUndefined()
    expect(decodeState(encodeState({ id: 7, ...snap(2.5, 220, 10), teleported: true }))!.onIce).toBeUndefined()
  })
})

describe('ServerClock', () => {
  it('uses the lowest round trip sample for the offset', () => {
    let local = 1000
    const c = new ServerClock(() => local)
    // Server is 5000 s ahead. Round trip 100 ms, symmetric.
    local = 1100
    c.pong(1000, 5001.05)
    expect(c.now()).toBeCloseTo(5001.1, 3)
    // A slow sample with asymmetric delay must not move the estimate.
    local = 2400
    c.pong(1400, 5001.5)
    expect(c.now()).toBeCloseTo(5002.4, 3)
    expect(c.synced).toBe(true)
  })
})
