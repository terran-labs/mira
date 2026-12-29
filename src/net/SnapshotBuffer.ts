/**
 * Timestamped states of one remote vehicle, and playback in the past.
 * A port of VehicleNet.js: interpolate between the two states around the playback time;
 * past the newest state, extrapolate for a while, then report the player as not responding.
 * Pure math, no Three.js, so it is unit tested directly.
 */
import type { WireInput } from '../../shared/protocol'

export type V3 = [number, number, number]
export type Q4 = [number, number, number, number]

export interface Snapshot {
  /** Server clock seconds. */
  t: number
  p: V3
  q: Q4
  v: V3
  w: V3
  input: WireInput
  /** Heartbeat from a hidden tab: the vehicle is parked, not lost. */
  paused?: boolean
  hoverSub?: boolean
  /** Discontinuous snap (Portal Gun transit or teleport): never interpolate from the prior state. */
  teleported?: boolean
  /** Parked on a floating ice slab (#1019): the pose as its sender gave it, where `p` and `q` are that spot as it lay here on arrival. */
  said?: { p: V3; q: Q4 }
}

/** The least automatic interpolation delay, seconds (VehicleNet.js 79). */
export const DELAY_FLOOR = 0.1

/** The most one state can move the jitter estimate, seconds. A single late state (a Wi-Fi
 * hiccup, a garbage collection pause) must not make every remote vehicle lag by half a second
 * for the next twenty; sustained jitter still raises the estimate to its true size. */
export const JITTER_SAMPLE_CAP = 0.1

/** The most a vehicle that came into the world moving is shown on its way before its first state, seconds. */
const LEAD_IN = 0.25

/** How long a paused player may go between heartbeats before counting as gone. Chrome
 * throttles timers in long hidden tabs to once a minute, so this is generous. */
export const PAUSE_TOLERANCE = 75

export type SampleMode = 'empty' | 'interpolate' | 'extrapolate' | 'stale'

export interface Sample {
  p: V3
  q: Q4
  v: V3
  w: V3
  input: WireInput
  mode: SampleMode
  /** How far past the newest state playback is, in seconds; 0 when interpolating. */
  overrun: number
  /** The newest state says the player's tab is hidden. */
  paused: boolean
  hoverSub: boolean
  /** Monotonic teleport epoch of the sampled pose; changes whenever playback crosses a teleported state. */
  epoch: number
}

export function emptySample(): Sample {
  return {
    p: [0, 0, 0], q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0],
    input: { x: 0, y: 0, z: 0, w: 0, brakes: false, special: false, fire: false },
    mode: 'empty', overrun: 0, paused: false, hoverSub: false, epoch: 0,
  }
}

export class SnapshotBuffer {
  /** Only an arrival through a world arch was moving before its first state. */
  leadIn = false
  /** Newest first. */
  readonly states: Snapshot[] = []
  /** Teleport epoch parallel to `states` (newest first); increments on each `teleported` snapshot. */
  private readonly epochs: number[] = []
  private nextEpoch = 0
  /** Smoothed age of states on arrival (sender to us), seconds. */
  ping = 0
  /** Smoothed variation of that age, seconds. */
  jitter = 0
  /** The automatic interpolation delay, seconds. */
  autoDelay = DELAY_FLOOR

  constructor(readonly capacity = 32) {}

  get newest(): Snapshot | undefined {
    return this.states[0]
  }

  /** The state in force at server time `t`: the newest no later than it, or the oldest held. */
  at(t: number): Snapshot | undefined {
    for (const s of this.states) if (s.t <= t) return s
    return this.states[this.states.length - 1]
  }

  /** States measured since the estimate was (re)started. */
  private measured = 0

  /**
   * Add a state. `now` is server seconds at arrival. `sendRate` is the sender's nominal rate;
   * the estimates follow with a one second time constant measured in the sender's own time,
   * which is VehicleNet.js 189-191's weight of 1/sendRate per state at the nominal rate, and
   * stays right when states come slower (a hidden tab's heartbeat arrives once a second).
   * Returns false for a state older than one already held.
   *
   * `measure` false stores the state without updating ping and jitter. The caller passes that
   * when its own main thread was stalled: states queued behind a long local frame arrive late
   * through no fault of the network, and counting them once sent the delay to 790 ms after a
   * 1.5 s stall, taking 20 s to recover.
   *
   * The first state after a (re)start is never measured: on joining, the server replays each
   * player's last stored state, which for a hidden tab may be a second or a minute old. Seeding
   * the ping from it showed a 1 s delay for a player whose states arrived 30 ms old.
   */
  push(s: Snapshot, now: number, sendRate = 20, measure = true): boolean {
    if (
      !Number.isFinite(s.t) || !Number.isFinite(now) ||
      !finite3(s.p) || !finite4(s.q) || !finite3(s.v) || !finite3(s.w)
    ) return false
    const qLenSq = s.q[0] * s.q[0] + s.q[1] * s.q[1] + s.q[2] * s.q[2] + s.q[3] * s.q[3]
    if (!(qLenSq >= 1e-8)) return false
    const head = this.states[0]
    if (head && s.t <= head.t) return false
    const rate = Number.isFinite(sendRate) && sendRate > 0 ? sendRate : 20
    const age = now - s.t
    if (head && measure) {
      if (this.measured === 0) {
        this.ping = age
        this.jitter = 0
      } else {
        const k = Math.min(1, Math.max(1 / rate, s.t - head.t))
        const dev = Math.min(JITTER_SAMPLE_CAP, Math.abs(this.ping - age))
        this.jitter += (dev - this.jitter) * k
        this.ping += (Math.min(age, this.ping + JITTER_SAMPLE_CAP) - this.ping) * k
      }
      this.measured++
    }
    if (s.teleported && head) this.nextEpoch++
    this.states.unshift(s)
    this.epochs.unshift(this.nextEpoch)
    if (this.states.length > this.capacity) {
      this.states.pop()
      this.epochs.pop()
    }
    return true
  }

  /** Forget the latency estimate (our tab was hidden, the clock jumped): re-seed from the next
   * two states and start the delay again from its floor. */
  restartEstimate(): void {
    this.measured = 0
    this.ping = 0
    this.jitter = 0
    this.autoDelay = DELAY_FLOOR
  }

  /** Copy converged latency and delay estimates when rebuilding a remote vehicle in place. */
  copyTimingFrom(other: SnapshotBuffer | Partial<Pick<SnapshotBuffer, 'ping' | 'jitter' | 'autoDelay'>>): void {
    if (typeof other.ping === 'number' && Number.isFinite(other.ping)) this.ping = other.ping
    if (typeof other.jitter === 'number' && Number.isFinite(other.jitter)) this.jitter = other.jitter
    if (typeof other.autoDelay === 'number' && Number.isFinite(other.autoDelay) && other.autoDelay >= DELAY_FLOOR) this.autoDelay = other.autoDelay
    if (other instanceof SnapshotBuffer && Number.isFinite(other.measured) && other.measured >= 0) this.measured = other.measured
  }

  /**
   * The delay to play back at. `override` > 0 forces it; otherwise it eases toward
   * max(0.1, ping * 1.5 + jitter * 8) as in VehicleNet.js 79. It rises slowly, as in the
   * original, but falls with a two second time constant so a passing disturbance does not
   * leave every vehicle lagging for half a minute.
   *
   * `cap` bounds the automatic delay. On a lossy connection the formula asks for 350 to
   * 400 ms (measured at 100 ms round trip with 3% loss), which buys smooth interpolation by
   * showing every vehicle a third of a second late: 9 m behind at speed, and 6 m from where
   * the other driver sees a head on ram. Capped, the copy runs past its newest state along
   * the sender's velocity instead, which measured as accurate along the path and half as far
   * behind. The floor still wins over a cap set below it.
   */
  delay(dt: number, override = 0, cap = Infinity): number {
    if (Number.isFinite(override) && override > 0) return override
    if (this.measured < 2) return this.autoDelay
    const step = Number.isFinite(dt) && dt > 0 ? dt : 0
    const ceiling = Number.isFinite(cap) ? cap : Infinity
    const target = Math.max(DELAY_FLOOR, Math.min(ceiling, this.ping * 1.5 + this.jitter * 8))
    const rate = target < this.autoDelay ? 0.5 : 0.15
    this.autoDelay = Math.max(DELAY_FLOOR, this.autoDelay + (target - this.autoDelay) * Math.min(1, step * rate))
    return this.autoDelay
  }

  /** Pose at server time `t`. */
  sample(t: number, maxExtrapolate: number, out: Sample = emptySample()): Sample {
    const s = this.states
    if (s.length === 0) {
      out.mode = 'empty'
      return out
    }
    const head = s[0]
    const at = Number.isFinite(t) ? t : head.t
    const maxEx = Number.isFinite(maxExtrapolate) && maxExtrapolate > 0 ? maxExtrapolate : 0
    out.paused = Boolean(head.paused)
    if (at <= head.t) {
      // Find the newest state at or before at. Older than everything: hold the oldest.
      let i = 1
      while (i < s.length && s[i].t > at) i++
      if (i >= s.length) {
        const first = s[s.length - 1]
        copy(out, first)
        // One that came through a door was moving before its first state (#993). Playback runs a little in
        // the past, so it is still that much farther back on its way, not standing at the door until then.
        if (this.leadIn && first.teleported) {
          const back = Math.max(at - first.t, -LEAD_IN)
          out.p[0] += first.v[0] * back; out.p[1] += first.v[1] * back; out.p[2] += first.v[2] * back
        }
        out.epoch = this.epochs[s.length - 1]
      } else {
        const lhs = s[i]
        const rhs = s[i - 1]
        const lhsEpoch = this.epochs[i]
        const rhsEpoch = this.epochs[i - 1]
        if (lhsEpoch !== rhsEpoch) {
          // Never interpolate across a Portal Gun transit or teleport discontinuity.
          const pick = at >= rhs.t ? rhs : lhs
          copy(out, pick)
          out.epoch = pick === rhs ? rhsEpoch : lhsEpoch
        } else {
          const span = rhs.t - lhs.t
          const a = span > 1e-4 ? (at - lhs.t) / span : 0
          lerp3(out.p, lhs.p, rhs.p, a)
          lerp3(out.v, lhs.v, rhs.v, a)
          lerp3(out.w, lhs.w, rhs.w, a)
          slerp(out.q, lhs.q, rhs.q, a)
          const controls = at >= rhs.t ? rhs : lhs
          copyWireInput(out.input, controls.input)
          out.hoverSub = Boolean(controls.hoverSub)
          out.epoch = lhsEpoch
        }
      }
      out.mode = 'interpolate'
      out.overrun = 0
      return out
    }
    // Past the newest state: carry on along its velocity, which we have from the sender.
    const over = at - head.t
    out.overrun = over
    out.epoch = this.epochs[0]
    out.q[0] = head.q[0]; out.q[1] = head.q[1]; out.q[2] = head.q[2]; out.q[3] = head.q[3]
    copyWireInput(out.input, head.input)
    out.hoverSub = Boolean(head.hoverSub)
    if (head.paused) {
      // A parked vehicle stays exactly where it was until the tab comes back.
      out.p[0] = head.p[0]; out.p[1] = head.p[1]; out.p[2] = head.p[2]
      out.v[0] = 0; out.v[1] = 0; out.v[2] = 0
      out.w[0] = 0; out.w[1] = 0; out.w[2] = 0
      out.mode = over <= PAUSE_TOLERANCE ? 'extrapolate' : 'stale'
      return out
    }
    const dt = Math.min(over, maxEx)
    out.p[0] = head.p[0] + head.v[0] * dt
    out.p[1] = head.p[1] + head.v[1] * dt
    out.p[2] = head.p[2] + head.v[2] * dt
    out.v[0] = head.v[0]; out.v[1] = head.v[1]; out.v[2] = head.v[2]
    out.w[0] = head.w[0]; out.w[1] = head.w[1]; out.w[2] = head.w[2]
    out.mode = over <= maxEx ? 'extrapolate' : 'stale'
    return out
  }

  clear(): void {
    this.states.length = 0
    this.epochs.length = 0
  }
}

function finite3(v: readonly number[]): boolean {
  return Number.isFinite(v[0]) && Number.isFinite(v[1]) && Number.isFinite(v[2])
}

function finite4(q: readonly number[]): boolean {
  return Number.isFinite(q[0]) && Number.isFinite(q[1]) && Number.isFinite(q[2]) && Number.isFinite(q[3])
}

function copyWireInput(dst: WireInput, src: WireInput): void {
  dst.x = src.x; dst.y = src.y; dst.z = src.z; dst.w = src.w
  dst.brakes = src.brakes; dst.special = src.special; dst.fire = src.fire
  if (src.zorb !== undefined) dst.zorb = src.zorb
  else if (dst.zorb !== undefined) delete dst.zorb
}

function copy(out: Sample, s: Snapshot): void {
  out.p[0] = s.p[0]; out.p[1] = s.p[1]; out.p[2] = s.p[2]
  out.v[0] = s.v[0]; out.v[1] = s.v[1]; out.v[2] = s.v[2]
  out.w[0] = s.w[0]; out.w[1] = s.w[1]; out.w[2] = s.w[2]
  out.q[0] = s.q[0]; out.q[1] = s.q[1]; out.q[2] = s.q[2]; out.q[3] = s.q[3]
  copyWireInput(out.input, s.input)
  out.hoverSub = Boolean(s.hoverSub)
}

function lerp3(out: number[], a: readonly number[], b: readonly number[], t: number): void {
  out[0] = a[0] + (b[0] - a[0]) * t
  out[1] = a[1] + (b[1] - a[1]) * t
  out[2] = a[2] + (b[2] - a[2]) * t
}

/** Shortest arc quaternion slerp. */
export function slerp(out: number[], a: readonly number[], b: readonly number[], t: number): void {
  if (t <= 0) { out[0] = a[0]; out[1] = a[1]; out[2] = a[2]; out[3] = a[3]; return }
  if (t >= 1) { out[0] = b[0]; out[1] = b[1]; out[2] = b[2]; out[3] = b[3]; return }
  let bx = b[0], by = b[1], bz = b[2], bw = b[3]
  let cos = a[0] * bx + a[1] * by + a[2] * bz + a[3] * bw
  if (cos < 0) {
    cos = -cos
    bx = -bx; by = -by; bz = -bz; bw = -bw
  }
  let ka: number
  let kb: number
  if (cos > 0.9995) {
    ka = 1 - t
    kb = t
  } else {
    const theta = Math.acos(cos)
    const invSin = 1 / Math.sqrt(1 - cos * cos)
    ka = Math.sin((1 - t) * theta) * invSin
    kb = Math.sin(t * theta) * invSin
  }
  const ox = a[0] * ka + bx * kb
  const oy = a[1] * ka + by * kb
  const oz = a[2] * ka + bz * kb
  const ow = a[3] * ka + bw * kb
  const lenSq = ox * ox + oy * oy + oz * oz + ow * ow
  if (Math.abs(lenSq - 1) <= 1e-6) {
    out[0] = ox; out[1] = oy; out[2] = oz; out[3] = ow
    return
  }
  if (!(lenSq > 1e-12)) {
    out[0] = 0; out[1] = 0; out[2] = 0; out[3] = 1
    return
  }
  const invLen = 1 / Math.sqrt(lenSq)
  out[0] = ox * invLen
  out[1] = oy * invLen
  out[2] = oz * invLen
  out[3] = ow * invLen
}
