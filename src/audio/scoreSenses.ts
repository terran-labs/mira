/**
 * What the adaptive score hears of the world around the player, beyond the player's own
 * motion: the other vehicles nearby (a "convoy") and the shape of the ground ahead (its
 * "relief"). Pure functions over plain numbers, so they are tested without a renderer, and
 * they write into arrays the caller keeps, so nothing is allocated while the game runs.
 */
export interface Point { x: number; y: number; z: number }
/** One other vehicle as the listener hears it. */
export interface ConvoyVoice {
  /** Metres from the listener. */
  distance: number
  /** -1 hard left to 1 hard right of where the listener faces. */
  pan: number
  /** Metres per second toward the listener; negative when it is pulling away. */
  closing: number
}
/** Most voices the score is given. The nearest matter; a crowd is one sound. */
export const CONVOY_LIMIT = 12
/** Heights sampled ahead, and the step between them in metres. */
export const RELIEF_SAMPLES = 16
export const RELIEF_STEP = 10

/**
 * Fill `out` with the other vehicles, nearest first. `memory` holds each vehicle's last
 * distance so `closing` can be worked out; `seconds` is the time since the last call.
 * On a wrapping world the caller's positions are already the nearest image of each vehicle.
 */
const byDistance = (a: ConvoyVoice, b: ConvoyVoice) => a.distance - b.distance

export function senseConvoy<T extends object>(out: ConvoyVoice[], listener: Point, forward: Point, up: Point, others: readonly T[], where: (other: T) => Point, memory: WeakMap<T, number>, seconds: number): ConvoyVoice[] {
  const n = others.length
  if (n === 0) { out.length = 0; return out }
  // right = forward x up
  let rx = forward.y * up.z - forward.z * up.y, ry = forward.z * up.x - forward.x * up.z, rz = forward.x * up.y - forward.y * up.x
  const rlSq = rx * rx + ry * ry + rz * rz
  if (rlSq > 0) { const invRl = 1 / Math.sqrt(rlSq); rx *= invRl; ry *= invRl; rz *= invRl }
  const lx = listener.x, ly = listener.y, lz = listener.z
  const invSec = seconds > 0 ? 1 / seconds : 0
  let count = 0
  for (let i = 0; i < n; i++) {
    const other = others[i]
    const p = where(other), dx = p.x - lx, dy = p.y - ly, dz = p.z - lz
    const distSq = dx * dx + dy * dy + dz * dz
    if (!Number.isFinite(distSq)) continue
    const distance = Math.sqrt(distSq)
    const before = memory.get(other)
    memory.set(other, distance)
    const voice = out[count] ?? (out[count] = { distance: 0, pan: 0, closing: 0 })
    voice.distance = distance
    if (distance > 0.001) {
      const rawPan = (dx * rx + dy * ry + dz * rz) / distance
      voice.pan = rawPan < -1 ? -1 : rawPan > 1 ? 1 : rawPan
    } else {
      voice.pan = 0
    }
    voice.closing = before === undefined || invSec === 0 ? 0 : (before - distance) * invSec
    count++
  }
  out.length = count
  if (count > 1) out.sort(byDistance)
  if (out.length > CONVOY_LIMIT) out.length = CONVOY_LIMIT
  return out
}

/**
 * The ground ahead: sixteen heights, ten metres apart, along the direction of travel. Returns
 * undefined when the vehicle is all but still, since then there is no "ahead".
 */
export function senseRelief(out: number[], from: Point, velocity: Point, heightAt: (x: number, z: number) => number): number[] | undefined {
  const speedSq = velocity.x * velocity.x + velocity.z * velocity.z
  if (!(speedSq > 1)) return undefined
  const scale = RELIEF_STEP / Math.sqrt(speedSq)
  const stepX = velocity.x * scale, stepZ = velocity.z * scale
  let px = from.x, pz = from.z
  for (let i = 0; i < RELIEF_SAMPLES; i++) {
    px += stepX; pz += stepZ
    const height = heightAt(px, pz)
    out[i] = Number.isFinite(height) ? height : (i ? out[i - 1] : from.y)
  }
  out.length = RELIEF_SAMPLES
  return out
}
