/**
 * Plasma Thunder's rules as pure functions (thunderParams.ts holds the numbers): what a contact
 * with the ground does to the bolt, when its proximity fuse is armed and how far it reaches,
 * and what each kind of detonation does in each mode. No Three.js and no physics, so the room
 * server and every client apply exactly the same rule, and tests can pin it.
 */
import { WAVE_MAX_AMPLITUDE } from '../../shared/water/waves'

export type V3 = [number, number, number]

/** Why a bolt ended. contact: it touched a vehicle. fuse: it passed close to one. end: ground, steep contact or old age. */
export type ThunderCause = 'contact' | 'fuse' | 'end'

export interface SkipRule {
  /** Skips left before this contact. */
  left: number
  /** Steepest angle that still skips, degrees from the surface. */
  maxAngle: number
  /** Share of speed along the surface kept. */
  keep: number
  /** Share of speed off the surface kept (the bounce). */
  bounce: number
}

/**
 * The bolt, at speed `v`, meets ground whose unit normal is `n`. It skips if it has skips left
 * and came in at less than `maxAngle` to the surface: the speed into the surface comes back out
 * at `bounce` of itself and the speed along it keeps `keep`. Otherwise it detonates. Returns
 * the new velocity, or null to detonate.
 */
const RAD_TO_DEG = 180 / Math.PI
const INV_2_SQRT_PI = 1 / (2 * Math.sqrt(Math.PI))
const EFFECT_CONTACT: Readonly<DetonationEffect> = Object.freeze({ tag: true, contact: true })
const EFFECT_FUSE: Readonly<DetonationEffect> = Object.freeze({ tag: false, contact: true })
const EFFECT_END: Readonly<DetonationEffect> = Object.freeze({ tag: false, contact: false })

export function skipOff(v: Readonly<V3>, n: Readonly<V3>, rule: SkipRule): V3 | null {
  if (!Number.isFinite(rule.left) || !(rule.left > 0)) return null
  if (!Number.isFinite(rule.maxAngle) || !Number.isFinite(rule.keep) || !Number.isFinite(rule.bounce)) return null
  const vx = v[0], vy = v[1], vz = v[2]
  const speedSq = vx * vx + vy * vy + vz * vz
  if (!Number.isFinite(speedSq) || !(speedSq > 1e-12)) return null
  const speed = Math.sqrt(speedSq)
  const nx = n[0], ny = n[1], nz = n[2]
  if (!Number.isFinite(nx + ny + nz)) return null
  const into = vx * nx + vy * ny + vz * nz
  // Moving away from the surface (grazing out of it): nothing to skip.
  if (!Number.isFinite(into) || into >= 0) return null
  const angle = Math.asin(Math.min(1, -into / speed)) * RAD_TO_DEG
  if (!(angle < rule.maxAngle)) return null
  const ax = vx - into * nx, ay = vy - into * ny, az = vz - into * nz
  const out = -into * rule.bounce
  return [ax * rule.keep + nx * out, ay * rule.keep + ny * out, az * rule.keep + nz * out]
}

/** True once the bolt has flown long enough for its proximity fuse. */
export function fuseArmed(age: number, arm: number): boolean {
  return age >= Math.max(0, arm)
}

/** The fuse's reach against a vehicle `clearance` metres above the ground. */
export function fuseRadius(clearance: number, rule: { ground: number; air: number; airHeight: number }): number {
  return clearance > rule.airHeight ? rule.air : rule.ground
}

/**
 * How close the segment from `a` to `b` passes to `c`, and the point on it nearest `c`: the
 * fuse's test for one physics step of flight.
 */
export function nearestOnSegment(a: Readonly<V3>, b: Readonly<V3>, c: Readonly<V3>): { distance: number; point: V3 } {
  const ax = a[0], ay = a[1], az = a[2]
  const abx = b[0] - ax, aby = b[1] - ay, abz = b[2] - az
  const len2 = abx * abx + aby * aby + abz * abz
  const rawT = Number.isFinite(len2) && len2 > 0 ? ((c[0] - ax) * abx + (c[1] - ay) * aby + (c[2] - az) * abz) / len2 : 0
  const t = Number.isFinite(rawT) ? Math.max(0, Math.min(1, rawT)) : 0
  const px = ax + abx * t, py = ay + aby * t, pz = az + abz * t
  const dx = c[0] - px, dy = c[1] - py, dz = c[2] - pz
  return { distance: Math.sqrt(dx * dx + dy * dy + dz * dz), point: [px, py, pz] }
}

/** What a detonation does to the vehicle it was set off by, in a mode. */
export interface DetonationEffect {
  /** Counts as a tag (the tag rules then decide whether it scores). */
  tag: boolean
  /** Counts as contact by the shooter for King of the Hill's dunks. */
  contact: boolean
}

/** Contact tags and is contact, as a hit always was. A fuse never tags; it is a knock. An end catches nobody. */
export function detonationEffect(cause: ThunderCause): DetonationEffect {
  if (cause === 'contact') return EFFECT_CONTACT
  if (cause === 'fuse') return EFFECT_FUSE
  return EFFECT_END
}

/**
 * Who may report a detonation to the room. contact and fuse: the client that judges the vehicle
 * it caught (its own client; the host for a bot), as for any hit. end: the shooter's client (the
 * host for a bot's shot), which flies its own bolt from the exact launch.
 */
export function mayReport(cause: ThunderCause, reporter: number, shooter: number, victim: number | undefined, host: number, isBot: (id: number) => boolean): boolean {
  if (cause === 'end') return reporter === shooter || (isBot(shooter) && reporter === host)
  if (victim === undefined || victim === shooter) return false
  return reporter === victim || (isBot(victim) && reporter === host)
}

/**
 * The firework a detonation makes, chosen from the shot so every client draws the same one.
 * A simple integer hash of the shooter and the shot id, into the list of shapes.
 */
export const FIREWORK_SHAPES = ['peony', 'chrysanthemum', 'ring', 'willow', 'palm', 'crossette'] as const
export type FireworkShape = (typeof FIREWORK_SHAPES)[number]
export function fireworkSeed(shooter: number, shot: number): number {
  let h = (Math.imul(shooter | 0, 0x9e3779b1) ^ Math.imul(shot | 0, 0x85ebca6b)) >>> 0
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d) >>> 0
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b) >>> 0
  return (h ^ (h >>> 16)) >>> 0
}
export function fireworkShape(seed: number): FireworkShape {
  return FIREWORK_SHAPES[((Number.isFinite(seed) ? seed : 0) >>> 0) % FIREWORK_SHAPES.length]
}

/**
 * A Plasma Thunder bolt's life: its airburst time, but never longer than a tag beam's (the room
 * checks a shot's reports against that). A bolt still flying at the end bursts in the air ('end');
 * one quenched under water or lava dies quietly instead (thunderEnding).
 */
export function thunderLife(laserLife: number, airburst: number): number {
  return Math.min(laserLife, Math.max(0, airburst))
}

/** Metres of slack around the world for a reported burst point (thunder detonations). */
export const BURST_MARGIN = 200

/**
 * Whether a reported detonation point is somewhere a Thunder shot could have gone off: inside
 * the world's tile (positions arrive canonical, within half a tile of its centre) and no higher
 * than the planet's radius plus the flare height, with BURST_MARGIN to spare either way. The room
 * refuses any other, so a report cannot hang a firework at 1e30. The radius is the one the world
 * is drawn with (src/world/curve.ts planetRadius: size / (2 sqrt(pi))). `reach` adds the farthest a
 * bolt flies before its airburst (its speed times its life), so a bolt fired upward from a peak or
 * a jet bursts where everyone accepts it.
 */
export function burstPointPlausible(at: V3, size: number, flareHeight: number, reach = 0): boolean {
  const half = size * 0.5 + BURST_MARGIN, ceiling = size * INV_2_SQRT_PI + flareHeight + Math.max(0, reach) + BURST_MARGIN
  const x = at[0], y = at[1], z = at[2]
  return Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z) && Math.abs(x) <= half && Math.abs(z) <= half && y >= -BURST_MARGIN && y <= ceiling
}

/**
 * Plasma Thunder never detonates under water or lava (the owner, 26 November 2026: "The red laser
 * should not detonate underwater"). Its rays pass through liquids, so on its own it would fly on
 * and go off on the bed, on a fuse beside a submerged vehicle, or at old age below the surface.
 * Instead a bolt that goes under is quenched: it makes its splash where it crossed and runs on
 * QUENCH_LENGTH metres, fading, then dies with no burst, firework, flare or shove. A direct catch
 * on a vehicle in that run still tags, as a tag beam's hit would. Everything is decided from the
 * bolt's position and the shared wave height (terrain.liquidHeightAt, the function the impact
 * splash and the floating code read), so every client and the host's bots agree.
 */
/** Metres a quenched bolt runs on under lava while it fades out. Under water it flies on slowly (#733). */
export const QUENCH_LENGTH = 3

/** Below a liquid surface `level` (the shared wave height there; -Infinity where dry) by more than `margin` metres. */
export function underLiquid(at: Readonly<V3>, level: number, margin = 0): boolean {
  return Number.isFinite(level) && at[1] < level - margin
}

/**
 * Where a bolt's flight from `a` to `b` first goes below a liquid surface, as the fraction (0 to 1)
 * of the segment, or null if it stays above it. `level(x, z)` is the surface there. Sampled at
 * `samples` points so a crest between the ends is caught, then narrowed by bisection.
 */
export function submergedAt(a: Readonly<V3>, b: Readonly<V3>, level: (x: number, z: number) => number, samples = 4): number | null {
  const n = Number.isFinite(samples) ? Math.max(1, Math.min(64, Math.floor(samples))) : 4
  const ax = a[0], ay = a[1], az = a[2]
  const dx = b[0] - ax, dy = b[1] - ay, dz = b[2] - az
  const l0 = level(ax, az)
  if (Number.isFinite(l0) && ay < l0) return 0
  let prev = 0
  for (let i = 1; i <= n; i++) {
    const t = i / n
    const lv = level(ax + dx * t, az + dz * t)
    if (Number.isFinite(lv) && ay + dy * t < lv) {
      let lo = prev, hi = t
      for (let k = 0; k < 10; k++) {
        const mid = (lo + hi) * 0.5
        const mlv = level(ax + dx * mid, az + dz * mid)
        if (Number.isFinite(mlv) && ay + dy * mid < mlv) hi = mid; else lo = mid
      }
      return hi
    }
    prev = t
  }
  return null
}

/**
 * Where a shot's flight from `a` to `b`, starting under a liquid surface, first comes up through
 * it, as the fraction (0 to 1) of the segment, or null if it stays under (#733: a shot fired from
 * below picks up its air speed where it leaves the water). The mirror of submergedAt: sampled at
 * `samples` points, then narrowed by bisection, from the shared wave height, so every client finds
 * the same point.
 */
export function surfacedAt(a: Readonly<V3>, b: Readonly<V3>, level: (x: number, z: number) => number, samples = 4): number | null {
  const n = Number.isFinite(samples) ? Math.max(1, Math.min(64, Math.floor(samples))) : 4
  const ax = a[0], ay = a[1], az = a[2]
  const dx = b[0] - ax, dy = b[1] - ay, dz = b[2] - az
  const above = (t: number): boolean => { const lv = level(ax + dx * t, az + dz * t); return !Number.isFinite(lv) || ay + dy * t >= lv }
  if (above(0)) return 0
  let prev = 0
  for (let i = 1; i <= n; i++) {
    const t = i / n
    if (above(t)) {
      let lo = prev, hi = t
      for (let k = 0; k < 10; k++) { const mid = (lo + hi) * 0.5; if (above(mid)) hi = mid; else lo = mid }
      return hi
    }
    prev = t
  }
  return null
}

/**
 * Whether the proximity fuse senses a vehicle at `at` (its centre) over a liquid surface `level`:
 * not when the vehicle is under the surface. Without this a bolt going under right beside a
 * submerged vehicle would go off at the waterline and shove it. A floating vehicle, centre at or
 * above the surface, is sensed as before.
 */
export function fuseSenses(at: Readonly<V3>, level: number): boolean {
  return !underLiquid(at, level)
}

/**
 * What ends a bolt at `at`, with the liquid surface `level` there: today's cause above the
 * surface; under it, a quench, which is no detonation at all (no blast, no firework, no push).
 */
export type ThunderEnding = ThunderCause | 'quench'
export function thunderEnding(cause: ThunderCause, at: Readonly<V3>, level: number): ThunderEnding {
  return underLiquid(at, level) ? 'quench' : cause
}

/**
 * Metres of slack below the deepest wave trough before a burst the room reports is dropped. Each
 * client tests a reported point against the liquid's level at REST (no waves), less the largest
 * possible wave (WAVE_MAX_AMPLITUDE) and this: so a burst at the waterline, on a floating vehicle
 * or a beach, is kept by everyone whatever the waves were doing on the reporter's screen, and only
 * a point clearly under the surface (from a client that predates this rule) is dropped.
 */
export const BURST_UNDER_MARGIN = 0.5
/** Whether every client should draw a burst the room reports at `at`, over a liquid resting at `rest` (-Infinity where dry). */
export function burstKept(at: Readonly<V3>, rest: number): boolean {
  return !underLiquid(at, rest, WAVE_MAX_AMPLITUDE + BURST_UNDER_MARGIN)
}
