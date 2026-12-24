/**
 * Arrivals and departures as pure, seeded descriptions: a plan is a duration and a function
 * from time to a pose plus effect channels. Nothing here draws or reads a clock; the lab (and
 * one day the game) samples a plan at its own time. The same seed, options and time always
 * give the same sample, so every player in a room sees the same arrival (see encounter/).
 *
 * Coordinates are the flat world's (x east, y height above the sea, z south), metres, with the
 * observer the arrival is staged for at the origin. The drawn planet bends them
 * (planet.ts bendPoint): a craft flying level beyond the horizon is drawn below it.
 *
 * Arrivals (from the owner's brief, 11 December 2026, and the motion signatures in the
 * issue's research taxonomy):
 *  - fold, shimmer, condense, pop: four ways to materialise "from another dimension"
 *  - plunge: a very fast drop from high altitude that stops dead, no deceleration arc
 *    (the radar accounts of the 2004 Nimitz case: returns dropping from very high, then a hover)
 *  - horizon: born on the planet's surface beyond the horizon, it cruises in low and slow,
 *    and the curve raises it over the horizon by itself
 *  - present: no arrival at all; it is already there when you crest the hill
 * Departures: streak (instant), fade (slow), fold (folds away), ascend (straight up).
 */
import { hiddenBeyond } from './planet'
import { clamp01, lerp, smooth, smoother, smoothRange, unitHash, wrapAngle } from './rng'

export type MaterialiseLook = 'fold' | 'shimmer' | 'condense' | 'pop'
export type ArrivalKind = MaterialiseLook | 'plunge' | 'horizon' | 'present'
export type DepartureKind = 'streak' | 'fade' | 'fold' | 'ascend'

export const ARRIVAL_KINDS: readonly ArrivalKind[] = ['fold', 'shimmer', 'condense', 'pop', 'plunge', 'horizon', 'present']
export const DEPARTURE_KINDS: readonly DepartureKind[] = ['streak', 'fade', 'fold', 'ascend']

export const ARRIVAL_LABELS: Record<ArrivalKind, string> = {
  fold: 'Fold open', shimmer: 'Shimmer resolving', condense: 'Light condensing', pop: 'Silent pop and mist',
  plunge: 'Plunge from altitude', horizon: 'Over the horizon, low and slow', present: 'Already there',
}
export const DEPARTURE_LABELS: Record<DepartureKind, string> = {
  streak: 'Instant streak', fade: 'Slow fade', fold: 'Fold away', ascend: 'Straight up',
}

/** One moment of a craft: where it is, how it is turned, and how much of it is here. */
export interface MotionSample {
  x: number; y: number; z: number
  /** Velocity, m/s, for streaks, Doppler and the sound of passing. */
  vx: number; vy: number; vz: number
  yaw: number; pitch: number; roll: number
  /** Uniform scale. */
  scale: number
  /** 0..1 the craft's width along its local X while it folds open or shut (1 open). */
  fold: number
  /** 0 not in this dimension, 1 fully here. */
  presence: number
  /** 0..1 how much of the hull is still broken into shimmering noise. */
  dissolve: number
  /** 0..1 how far scattered motes of light have gathered onto the hull (1 gathered). */
  condense: number
  /** Extra light, 0 and up. */
  glow: number
  /** 0..1 displaced air and mist. */
  mist: number
  /** 0..1 the age of the ring of displaced air, 0 when there is none. */
  ring: number
  /** 1 none; above 1 the craft is drawn stretched along its velocity. */
  stretch: number
  /** 0..1 the craft's light pattern level (behaviours write it). */
  lights: number
}

export function emptySample(): MotionSample {
  return {
    x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, yaw: 0, pitch: 0, roll: 0, scale: 1, fold: 1, presence: 1,
    dissolve: 0, condense: 1, glow: 0, mist: 0, ring: 0, stretch: 1, lights: 0.5,
  }
}

export function copySample(from: MotionSample, to: MotionSample): MotionSample {
  return Object.assign(to, from)
}

/** Where the craft settles. */
export interface Hover { x: number; y: number; z: number; yaw: number }

export interface Timing {
  materialise: number
  depart: number
  cruiseSpeed: number
  plungeSpeed: number
  plungeHeight: number
}

export const DEFAULT_TIMING: Timing = { materialise: 3.4, depart: 2.6, cruiseSpeed: 14, plungeSpeed: 2200, plungeHeight: 3000 }

export interface PlanOptions {
  seed: number
  hover: Hover
  /** Planet radius drawn (planet.ts). */
  R: number
  /** Observer eye height the arrival is staged for: the horizon arrival starts hidden from it. */
  eye: number
  /** Half the craft's greatest extent, metres: a big hull must start further out to hide. */
  halfSize: number
  timing?: Partial<Timing>
}

export interface MotionPlan {
  readonly kind: ArrivalKind | DepartureKind
  readonly duration: number
  /** Sample at time t seconds from the plan's start; t is clamped to [0, duration]. */
  sample(t: number, out: MotionSample): MotionSample
}

function settled(h: Hover, out: MotionSample): MotionSample {
  out.x = h.x; out.y = h.y; out.z = h.z; out.vx = 0; out.vy = 0; out.vz = 0
  out.yaw = h.yaw; out.pitch = 0; out.roll = 0; out.scale = 1; out.fold = 1; out.presence = 1
  out.dissolve = 0; out.condense = 1; out.glow = 0; out.mist = 0; out.ring = 0; out.stretch = 1; out.lights = 0.5
  return out
}

const timingOf = (o: PlanOptions): Timing => ({ ...DEFAULT_TIMING, ...o.timing })
const finiteOr = (v: number, d: number) => (Number.isFinite(v) ? v : d)

/**
 * The point an over-the-horizon arrival starts from: on the bearing from the observer through
 * the hover point, far enough out that the craft's top is below the observer's horizon, plus
 * a seeded margin. Its height is the hover height, so the flat path is level.
 */
export function horizonStart(o: PlanOptions): { x: number; z: number; distance: number } {
  const hd = Math.hypot(o.hover.x, o.hover.z)
  const bx = hd > 1e-6 ? o.hover.x / hd : 0
  const bz = hd > 1e-6 ? o.hover.z / hd : -1
  const top = Math.max(0, o.hover.y) + o.halfSize
  const margin = 40 + 60 * unitHash(o.seed, 11)
  const distance = Math.max(hd + 40, hiddenBeyond(o.R, o.eye, top) + margin)
  return { x: bx * distance, z: bz * distance, distance }
}

/** An arrival that ends exactly at the hover pose with presence 1. */
export function arrivalPlan(kind: ArrivalKind, o: PlanOptions): MotionPlan {
  const tm = timingOf(o)
  const h = o.hover
  const u = (k: number) => unitHash(o.seed, 101, k)
  switch (kind) {
    case 'present':
      return { kind, duration: 0, sample: (_t, out) => settled(h, out) }

    case 'fold': {
      const T = Math.max(0.2, tm.materialise)
      // A seam of light opens first, then the craft unfolds from it, widthwise.
      return {
        kind, duration: T, sample(t, out) {
          settled(h, out)
          const s = clamp01(t / T)
          const seam = smoothRange(0, 0.35, s)
          out.fold = Math.max(0.002, smoother((s - 0.25) / 0.75))
          out.presence = s < 0.25 ? 0 : 1
          out.glow = seam * (1 - smoothRange(0.6, 1, s)) * 2.2
          out.mist = 0.25 * smoothRange(0.3, 0.6, s) * (1 - smoothRange(0.7, 1, s))
          return out
        },
      }
    }

    case 'shimmer': {
      const T = Math.max(0.2, tm.materialise * 1.25)
      const ph = u(1) * 6.283
      return {
        kind, duration: T, sample(t, out) {
          settled(h, out)
          const s = clamp01(t / T)
          out.presence = smoothRange(0, 0.5, s)
          out.dissolve = 1 - smoother(s)
          // A heat-haze tremble that settles to nothing as the craft resolves.
          const tremble = (1 - s) * (1 - s) * 0.35
          out.x += Math.sin(t * 23 + ph) * tremble
          out.y += Math.sin(t * 17.3 + ph * 2) * tremble * 0.6
          out.glow = 0.6 * Math.sin(Math.PI * s)
          return out
        },
      }
    }

    case 'condense': {
      const T = Math.max(0.2, tm.materialise * 1.4)
      return {
        kind, duration: T, sample(t, out) {
          settled(h, out)
          const s = clamp01(t / T)
          out.condense = smooth(s)
          out.presence = smoothRange(0.55, 0.95, s)
          out.glow = 1.6 * smoothRange(0.45, 0.8, s) * (1 - smoothRange(0.85, 1, s))
          return out
        },
      }
    }

    case 'pop': {
      // There is nothing, then there is a craft, with a ring of displaced air and mist.
      const T = Math.max(1.5, tm.materialise)
      return {
        kind, duration: T, sample(t, out) {
          settled(h, out)
          const s = clamp01(t / T)
          const at = 0.08
          out.presence = s < at ? 0 : 1
          const after = s < at ? 0 : (s - at) / (1 - at)
          out.ring = s < at ? 0 : Math.max(1e-3, after)
          out.mist = s < at ? 0 : Math.exp(-after * 3.2)
          out.scale = s < at ? 1 : 1 + 0.035 * Math.exp(-after * 9) * Math.cos(after * 40)
          out.glow = s < at ? 0 : 0.8 * Math.exp(-after * 10)
          return out
        },
      }
    }

    case 'plunge': {
      // Straight down a slightly slanted line at constant speed, then stops dead. The tiny
      // settle afterwards belongs to the encounter's settle phase, not to this plan.
      const H = Math.max(50, tm.plungeHeight)
      const V = Math.max(50, tm.plungeSpeed)
      const T = H / V
      const slant = 0.12 + 0.18 * u(2)
      const az = u(3) * Math.PI * 2
      const ox = Math.cos(az) * H * slant, oz = Math.sin(az) * H * slant
      return {
        kind, duration: T, sample(t, out) {
          settled(h, out)
          const s = clamp01(t / T)
          const k = 1 - s
          out.x = h.x + ox * k; out.y = h.y + H * k; out.z = h.z + oz * k
          if (s < 1) { out.vx = -ox / T; out.vy = -H / T; out.vz = -oz / T; out.stretch = 1 + Math.min(14, V / 180) }
          return out
        },
      }
    }

    case 'horizon': {
      const start = horizonStart(o)
      const V = Math.max(1, tm.cruiseSpeed)
      const dx = h.x - start.x, dz = h.z - start.z
      const L = Math.hypot(dx, dz)
      // Level cruise at constant speed, easing only over the last few seconds into the hover.
      const easeL = Math.min(L * 0.3, V * 4)
      const cruiseT = (L - easeL) / V
      const easeT = (2 * easeL) / V
      const T = cruiseT + easeT
      const heading = Math.atan2(-dx, -dz)
      return {
        kind, duration: T, sample(t, out) {
          settled(h, out)
          const tt = Math.min(Math.max(t, 0), T)
          let along: number, speed: number
          if (tt <= cruiseT) { along = V * tt; speed = V }
          else {
            const e = (tt - cruiseT) / easeT
            along = L - easeL + easeL * (2 * e - e * e)
            speed = V * (1 - e)
          }
          const f = L > 1e-9 ? along / L : 1
          out.x = start.x + dx * f; out.z = start.z + dz * f
          out.vx = L > 0 ? (dx / L) * speed : 0; out.vz = L > 0 ? (dz / L) * speed : 0
          // Faces its way of travel, turning to the hover yaw only as it stops.
          const turn = smoothRange(cruiseT, T, tt)
          // The short way round, never a spin: at most half a turn to the hover heading.
          out.yaw = heading + wrapAngle(h.yaw - heading) * turn
          out.pitch = -0.04 * (1 - turn)
          return out
        },
      }
    }
  }
}

/** A departure that starts exactly at the hover pose with presence 1 and ends gone. */
export function departurePlan(kind: DepartureKind, o: PlanOptions): MotionPlan {
  const tm = timingOf(o)
  const h = o.hover
  const u = (k: number) => unitHash(o.seed, 203, k)
  switch (kind) {
    case 'streak': {
      // A breath of gathering light, then an exponential run to several kilometres in well
      // under a second: gone faster than the eye can follow.
      const hold = 0.35
      const run = 0.55
      const T = hold + run
      const az = u(1) * Math.PI * 2
      const climb = 0.25 + 0.5 * u(2)
      const dx = Math.cos(az) * Math.cos(climb), dz = Math.sin(az) * Math.cos(climb), dy = Math.sin(climb)
      const k = 14
      const reach = 6000
      const a = reach / (Math.exp(k * run) - 1)
      return {
        kind, duration: T, sample(t, out) {
          settled(h, out)
          const tt = Math.min(Math.max(t, 0), T)
          out.glow = 1.4 * smoothRange(0, hold, tt)
          if (tt > hold) {
            const r = tt - hold
            const dist = a * (Math.exp(k * r) - 1)
            const v = a * k * Math.exp(k * r)
            out.x += dx * dist; out.y += dy * dist; out.z += dz * dist
            out.vx = dx * v; out.vy = dy * v; out.vz = dz * v
            out.stretch = 1 + Math.min(40, v / 60)
            out.presence = tt >= T ? 0 : 1
          }
          return out
        },
      }
    }
    case 'fade': {
      const T = Math.max(0.3, tm.depart * 2.2)
      return {
        kind, duration: T, sample(t, out) {
          settled(h, out)
          const s = clamp01(t / T)
          out.presence = 1 - smoother(s)
          out.dissolve = smoothRange(0.2, 1, s)
          out.y += 3 * s * s
          out.vy = 6 * s / T
          return out
        },
      }
    }
    case 'fold': {
      const T = Math.max(0.2, tm.depart)
      return {
        kind, duration: T, sample(t, out) {
          settled(h, out)
          const s = clamp01(t / T)
          out.fold = Math.max(0.002, 1 - smoother(s / 0.8))
          out.presence = s >= 0.85 ? 0 : 1
          out.glow = 2.2 * smoothRange(0.5, 0.8, s) * (1 - smoothRange(0.85, 1, s))
          return out
        },
      }
    }
    case 'ascend': {
      // Straight up, slowly at first, then quicker and quicker until it is a point and gone.
      const T = Math.max(0.5, tm.depart * 2)
      const top = 4000
      return {
        kind, duration: T, sample(t, out) {
          settled(h, out)
          const s = clamp01(t / T)
          const e = Math.pow(s, 3.2)
          out.y = h.y + top * e
          out.vy = (top * 3.2 * Math.pow(s, 2.2)) / T
          out.stretch = 1 + Math.min(10, out.vy / 120)
          out.presence = s >= 1 ? 0 : 1
          return out
        },
      }
    }
  }
}

/** Replace any non-finite channel with its settled value. A guard, never expected to fire. */
export function sanitizeSample(s: MotionSample, h: Hover): MotionSample {
  s.x = finiteOr(s.x, h.x); s.y = finiteOr(s.y, h.y); s.z = finiteOr(s.z, h.z)
  for (const k of ['vx', 'vy', 'vz', 'yaw', 'pitch', 'roll', 'glow', 'mist', 'ring', 'dissolve'] as const) s[k] = finiteOr(s[k], 0)
  for (const k of ['scale', 'fold', 'presence', 'condense', 'stretch'] as const) s[k] = finiteOr(s[k], 1)
  s.lights = finiteOr(s.lights, 0.5)
  return s
}
