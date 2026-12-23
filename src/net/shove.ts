/**
 * Shoves that cross the network.
 *
 * Each client simulates only its own vehicle. When A rams B, A's client collides with its
 * copy of B, but B is moved only if A's copy on B's screen then hits the real B. In a chase
 * it never does: A bounces off a copy that trails the real B, so on B's screen A's copy stops
 * short and B feels nothing (measured: no shove in five of five chases, at any latency).
 *
 * So the rammer works out the push it would have given and sends it with its ram report. The
 * server checks and relays it to the rammed player, whose client waits until its own playback
 * has reached the moment of the ram: if its own physics felt the hit, the push is dropped;
 * if not, it is applied. Either way the rammed vehicle is shoved once.
 */

export type Vec3 = readonly [number, number, number]

/** Share of the closing speed handed to the rammed vehicle: equal masses, a fairly dead
 * bounce (restitution 0.3 gives (1 + 0.3) / 2). */
export const SHOVE_SHARE = 0.65
/** Closing speeds under this are a nudge, not a ram, m/s. */
export const MIN_CLOSING = 2
/** The most a relayed push may change a vehicle's velocity, m/s. Also the server's limit. */
export const MAX_SHOVE = 30
/** How long after its own contact a client treats a relayed push as already felt, seconds. */
export const FELT_WINDOW = 0.6
/** Extra wait past the playback delay before deciding the hit was not felt, seconds. */
export const SHOVE_MARGIN = 0.1

/**
 * The velocity change A's ram would give B: along the horizontal line from A to B, in
 * proportion to how fast A was closing on B just before contact. Null if A was not closing.
 */
export function shoveFor(posA: Vec3, posB: Vec3, velA: Vec3, velB: Vec3): [number, number, number] | null {
  let nx = posB[0] - posA[0]
  let nz = posB[2] - posA[2]
  const dSq = nx * nx + nz * nz
  if (!(dSq >= 1e-6)) return null
  const invD = 1 / Math.sqrt(dSq)
  nx *= invD
  nz *= invD
  const closing = (velA[0] - velB[0]) * nx + (velA[2] - velB[2]) * nz
  if (!(closing >= MIN_CLOSING)) return null
  const dv = Math.min(MAX_SHOVE, closing * SHOVE_SHARE)
  if (!Number.isFinite(dv)) return null
  return [nx * dv, 0, nz * dv]
}

/** A push as it arrived off the wire, made safe: three finite numbers, clamped in length. */
export function cleanShove(raw: unknown): [number, number, number] | null {
  if (!Array.isArray(raw) || raw.length !== 3) return null
  const x = raw[0], y = raw[1], z = raw[2]
  if (typeof x !== 'number' || typeof y !== 'number' || typeof z !== 'number' ||
    !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null
  const lenSq = x * x + y * y + z * z
  if (lenSq < 1e-6) return null
  const k = lenSq > MAX_SHOVE * MAX_SHOVE ? MAX_SHOVE / Math.sqrt(lenSq) : 1
  return [x * k, y * k, z * k]
}

/** A remainder under this is not worth a jolt, m/s. */
export const MIN_REMAINDER = 1

const ZERO_VEC3: Vec3 = [0, 0, 0]
const EMPTY_SHOVES: { from: number; push: [number, number, number] }[] = []

interface Pending {
  from: number
  push: [number, number, number]
  /** Game time the push arrived, and when to decide. */
  arrived: number
  due: number
  /** Our velocity when the push arrived, and a little earlier, before any contact. */
  velAtArrival: Vec3
  velBefore: Vec3
}

/** Relayed pushes waiting for this client's playback to reach the ram. */
export class ShoveQueue {
  private readonly pending: Pending[] = []

  /**
   * `delay` is the playback delay of the rammer's copy here, seconds. `velNow` is our
   * velocity now and `velBefore` what it was about FELT_WINDOW ago.
   */
  add(from: number, push: [number, number, number], now: number, delay: number, velNow: Vec3 = ZERO_VEC3, velBefore: Vec3 = velNow): void {
    if (!Number.isFinite(now)) return
    const safeDelay = Number.isFinite(delay) && delay > 0 ? delay : 0
    // One push per rammer at a time: a repeat while one waits replaces it.
    const entry = { from, push, arrived: now, due: now + safeDelay + SHOVE_MARGIN, velAtArrival: velNow, velBefore }
    const list = this.pending
    for (let i = 0; i < list.length; i++) {
      if (list[i].from === from) { list[i] = entry; return }
    }
    list.push(entry)
  }

  /**
   * The pushes to apply now, each reduced by what our own physics already delivered.
   *
   * Touching the rammer's copy is not the same as being shoved by it: under loss the copy
   * often only grazes us, late and already slowing. So the test is our velocity: how much we
   * have gained along the push since before the ram. The reference is our velocity when the
   * push arrived, or, if we touched the rammer's copy shortly before that (`lastContact`,
   * game time, -Infinity if never), our velocity from before that contact. Only the
   * shortfall is returned, so a ram our physics felt in full is dropped and one it felt in
   * part is topped up: once shoved, never twice.
   */
  take(now: number, lastContact: (from: number) => number, velNow: Vec3 = ZERO_VEC3): { from: number; push: [number, number, number] }[] {
    const list = this.pending
    if (list.length === 0) return EMPTY_SHOVES
    let out: { from: number; push: [number, number, number] }[] | null = null
    for (let i = list.length - 1; i >= 0; i--) {
      const p = list[i]
      if (now < p.due) continue
      list.splice(i, 1)
      const px = p.push[0], py = p.push[1], pz = p.push[2]
      const len = Math.sqrt(px * px + py * py + pz * pz)
      if (!Number.isFinite(len) || len < 1e-6) continue
      const invLen = 1 / len
      const nx = px * invLen, ny = py * invLen, nz = pz * invLen
      const lc = lastContact(p.from)
      const touchedBefore = lc >= p.arrived - FELT_WINDOW && lc <= p.arrived
      const ref = touchedBefore ? p.velBefore : p.velAtArrival
      const gained = (velNow[0] - ref[0]) * nx + (velNow[1] - ref[1]) * ny + (velNow[2] - ref[2]) * nz
      const rest = len - gained < len ? len - gained : len
      if (!Number.isFinite(rest) || rest < MIN_REMAINDER) continue
      if (!out) out = []
      out.push({ from: p.from, push: [nx * rest, ny * rest, nz * rest] })
    }
    return out ?? EMPTY_SHOVES
  }

  /** Drop any pending shove from a player who left. */
  remove(from: number): void {
    const list = this.pending
    for (let i = list.length - 1; i >= 0; i--) {
      if (list[i].from === from) list.splice(i, 1)
    }
  }

  /** Drop all pending shoves (disconnect, room switch, terrain rebuild, vehicle swap). */
  clear(): void {
    this.pending.length = 0
  }

  get size(): number {
    return this.pending.length
  }
}
