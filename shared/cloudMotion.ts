/**
 * Where a room's clouds are at a moment (#871), for the server and every player alike.
 *
 * With weather.shared on, the clouds' place comes from the room's clock: speed times all the time since 1970. So the smallest
 * step of a slider would put them hundreds of thousands of cells away, at once. A room keeps a record instead: where the
 * clouds were when somebody last moved a slider, and how they have moved since. The server alone writes it, whatever a
 * player sends (server/room.ts). A room nobody has touched has none, and the plain formula stands.
 */

/** What moves the clouds. */
export interface CloudLaw {
  seed: number
  /** weather.cloudSpeed and weather.storminess. */
  speed: number; storminess: number
  /** The steady wind's heading, radians, 0 toward +x: windBaseHeading. */
  heading: number
}

/** The clouds' place at room second `at`, and what has moved them since. Lattice cells, whole, not wrapped to the world. */
export interface CloudRecord extends CloudLaw { at: number; x: number; z: number; turn: number }

/** Either one: a law alone has moved the clouds since second 0. */
export type CloudMotion = CloudLaw & Partial<Pick<CloudRecord, 'at' | 'x' | 'z' | 'turn'>>

/**
 * The three sliders' own ranges and defaults, for the server: their settings live in client code, so it stores whatever number
 * it is sent, and nothing where nobody has moved one. A test holds these to the settings.
 */
export const CLOUD_SLIDERS = {
  speed: { id: 'weather.cloudSpeed', default: 0.000008, min: 0, max: 0.0002 },
  storminess: { id: 'weather.storminess', default: 0.5, min: 0, max: 1 },
  direction: { id: 'weather.windDirection', default: 0, min: 0, max: 360 },
} as const

/** The most records a room sends in a second, whoever is dragging: one each this many milliseconds. */
export const CLOUD_RECORD_MS = 100

/** How much faster the clouds move in a gale than in calm air. */
export const CLOUD_STORM_SPEEDUP = 2

/** The sway across the wind: periods in seconds, and the most it turns the drift, as a slope. */
const SWAY = [{ period: 540, slope: 0.2 }, { period: 1270, slope: 0.15 }] as const
/** The cloud noise turns over at this many units a second per unit of cloud speed. */
export const TURN_RATE = 300

/** A lattice point's value in [-1, 1]: the wind's own noise (src/world/weather/wind.ts). */
export function windHash(n: number, seed: number): number {
  // n can be about 2e9 (wall clock seconds): fold it into 32 bits before mixing.
  const lo = n - Math.floor(n / 4294967296) * 4294967296
  let h = Math.imul((lo >>> 0) ^ Math.imul(seed | 0, 0x27d4eb2d), 0x9e3779b1)
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b)
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295 * 2 - 1
}

/** One of a seed's own fixed angles, 0 to 2 pi. */
export const windSeedAngle = (seed: number, k: number): number => (windHash(k, seed) + 1) * Math.PI

/** The room's steady wind: the seed's own direction turned by weather.windDirection, degrees. */
export const windBaseHeading = (seed: number, direction: number): number => windSeedAngle(seed, 3) + (direction * Math.PI) / 180

/** How fast the clouds drift, in lattice cells a second. */
export function driftSpeed(law: CloudLaw): number {
  return Math.SQRT2 * 1000 * law.speed * (1 + CLOUD_STORM_SPEEDUP * Math.max(0, law.storminess))
}

function swayAt(law: CloudLaw, t: number): number {
  const rate = driftSpeed(law)
  let sway = 0
  for (let i = 0; i < SWAY.length; i++) {
    const w = 2 * Math.PI / SWAY[i].period
    sway += rate * SWAY[i].slope / w * Math.sin((t - Math.floor(t / SWAY[i].period) * SWAY[i].period) * w + (law.seed % 997) * (1.7 + i))
  }
  return sway
}

/** The clouds' place at room second `t`, not wrapped to the world, and how far their noise has turned over. */
export function cloudPlaceAt(m: CloudMotion, t: number, out = { x: 0, z: 0, turn: 0 }): { x: number; z: number; turn: number } {
  const from = m.at ?? 0, since = t - from
  const cos = Math.cos(m.heading), sin = Math.sin(m.heading), along = driftSpeed(m) * since
  const sway = m.at === undefined ? swayAt(m, t) : swayAt(m, t) - swayAt(m, from)
  // The lookup moves against the wind, so the pattern is carried down it.
  out.x = (m.x ?? 0) - (cos * along - sin * sway)
  out.z = (m.z ?? 0) - (sin * along + cos * sway)
  out.turn = (m.turn ?? 0) + m.speed * TURN_RATE * since
  return out
}

export const sameCloudLaw = (a: CloudLaw, b: CloudLaw): boolean =>
  a.seed === b.seed && a.speed === b.speed && a.storminess === b.storminess && a.heading === b.heading

/** The record from second `t` on: the clouds stay where `before` has carried them, and `after` moves them from there. */
export function nextCloudRecord(before: CloudMotion, after: CloudLaw, t: number): CloudRecord {
  return { seed: after.seed, speed: after.speed, storminess: after.storminess, heading: after.heading, at: t, ...cloudPlaceAt(before, t) }
}

/** The furthest a place may be from the start, in cells: a thousand years at the highest speed. Beyond it a number has lost its parts of a cell. */
const FURTHEST = 1e11

/** A record read back from storage or off the wire, or null for one that cannot be true. `now` is the room's second. */
export function cleanCloudRecord(raw: unknown, now: number): CloudRecord | null {
  if (!raw || typeof raw !== 'object') return null
  const { seed, speed, storminess, heading, at, x, z, turn } = raw as Record<string, unknown>
  const within = (v: unknown, low: number, high: number): v is number => typeof v === 'number' && v >= low && v <= high
  if (!within(seed, -2147483648, 2147483647) || !Number.isInteger(seed)) return null
  if (!within(speed, CLOUD_SLIDERS.speed.min, CLOUD_SLIDERS.speed.max) || !within(storminess, CLOUD_SLIDERS.storminess.min, CLOUD_SLIDERS.storminess.max)) return null
  // A seed's own angle and a whole turn of the slider.
  if (!within(heading, 0, 4 * Math.PI + 1e-6)) return null
  // A player's clock may be a little behind the room's.
  if (!within(at, 0, now + 60) || !within(x, -FURTHEST, FURTHEST) || !within(z, -FURTHEST, FURTHEST) || !within(turn, -FURTHEST, FURTHEST)) return null
  return { seed, speed, storminess, heading, at, x, z, turn }
}
