/**
 * Where a frozen sea's ice floes are (issue #1019): planned once per world from its seed and the
 * open water the lead planner cut (seaLeads.ts, #892), the same on every client.
 *
 * A floe has a home, a size, an outline (shape.ts) and a slow wander round its home. The plan
 * guarantees, by construction, what the game then never has to check while playing:
 *  - the whole of every floe, anywhere on its wander, is over water deep enough to float it, and at
 *    least FLOE_CLEAR metres from the shelving ice at the water's edge, so a slab can never pin a
 *    vehicle against the ramp it drives out by;
 *  - no two floes can touch, wherever each is on its wander.
 *
 * Planning decisions use integer hashing and + - * / sqrt only, so every client keeps or rejects
 * the same candidates. Where a floe is at a given moment (floePoseAt) uses sine and cosine of the
 * room clock; engines may differ there in the last bit, which moves nothing a player could see.
 */
import { drain, type SliceStep } from '../../../core/sliced'
import { hash2, subSeed } from '../noise'
import { FLOE_SHAPES } from './shape'

/** Ice thickness, metres, and how much of it stands out of the water. */
export const FLOE_THICKNESS = 2.2
export const FLOE_FREEBOARD = 0.5
/**
 * The water a floe of radius `r` needs under it, metres: its keel (floeKeelDepth) and the dip of its
 * low rim at full lean, with a metre to spare. A giant needs about 8 m, a small floe about 3.
 */
export function floeWaterDepth(r: number): number { return 2 + 0.15 * r }
/** How far the keel's middle hangs below the top, metres: the underside is a shallow cone (geometry.ts floeSolid). */
export function floeKeelDepth(r: number): number { return FLOE_THICKNESS + 0.12 * 0.8 * r }
/** Metres kept between a floe, anywhere on its wander, and the edge of the deep water. */
export const FLOE_CLEAR = 8
/** Metres kept between two floes at their closest. */
const FLOE_GAP = 3
/** The most floes a world holds: what the room and the wire are sized for. */
export const MAX_FLOES = 64
/** A floe never moves faster than this, metres a second. */
export const FLOE_MAX_SPEED = 0.3
/** The smallest floe worth placing, metres of radius. */
const MIN_RADIUS = 5

/** One stretch of open water to put floes in: capsules as [ax, az, bx, bz, R] runs, and how many floes. */
export interface FloeSite {
  caps: ArrayLike<number>
  /** A basin takes a spread of sizes, giants first; a lead takes a few mid-sized slabs. */
  kind: 'basin' | 'lead'
  count: number
}

export interface FloeOptions {
  /** The widest floe's diameter, metres. */
  giant: number
  /** How far a floe may wander from home, metres. */
  drift: number
}

export interface FloePlan {
  count: number
  /** The world tile's side, metres: coordinates are on the tile and wrap. */
  size: number
  /** The sea level the floes ride: the one the plan was made for, then kept live by the game (mount.ts). */
  sea: number
  homeX: Float64Array
  homeZ: Float64Array
  /** Radius of the circle round the outline, metres. */
  radius: Float32Array
  /** Which outline (shape.ts floeOutline). */
  shape: Uint8Array
  /** The wander: amplitude (metres), angular rate (radians a second) and two phases. */
  amp: Float32Array
  rate: Float32Array
  phaseA: Float32Array
  phaseB: Float32Array
  /** The heading: its middle, how far it swings either way, the swing's rate and phase. */
  yaw: Float32Array
  swing: Float32Array
  swingRate: Float32Array
  swingPhase: Float32Array
}

export function emptyFloePlan(size = 1, sea = 0): FloePlan {
  const f = () => new Float32Array(0)
  return { count: 0, size, sea, homeX: new Float64Array(0), homeZ: new Float64Array(0), radius: f(), shape: new Uint8Array(0),
    amp: f(), rate: f(), phaseA: f(), phaseB: f(), yaw: f(), swing: f(), swingRate: f(), swingPhase: f() }
}

const unit = (h: number): number => (h >>> 8) / 16777216
const TAU = 6.283185307179586
const wrapDelta = (d: number, size: number): number => d - size * Math.round(d / size)

/**
 * Plan the floes. `deep(x, z, depth)` is how far (x, z) lies inside water at least `depth` deep,
 * metres, positive inside (the lead planner's `leadOpenAt`); it must not rise faster than a metre a
 * metre, which a distance does not. Deterministic: the same inputs give the same plan everywhere.
 */
export function planFloes(seed: number, size: number, sea: number, sites: readonly FloeSite[],
  deep: (x: number, z: number, depth: number) => number, o: FloeOptions): FloePlan {
  return drain(planFloesSteps(seed, size, sea, sites, deep, o))
}

/** `planFloes` in pieces, a floe at a time, for the start behind a lobby that keeps moving (#866). */
export function* planFloesSteps(seed: number, size: number, sea: number, sites: readonly FloeSite[],
  deep: (x: number, z: number, depth: number) => number, o: FloeOptions): Generator<SliceStep, FloePlan> {
  const s = subSeed(seed, 0x1019)
  const giantR = Math.max(MIN_RADIUS, o.giant / 2)
  const rows: number[][] = []
  // Room for a floe of radius r at (x, z): returns the wander it can have there, or -1.
  const wanderAt = (x: number, z: number, r: number): number => {
    const inside = deep(x, z, floeWaterDepth(r))
    if (!(inside >= r + FLOE_CLEAR)) return -1
    let amp = Math.min(o.drift, inside - r - FLOE_CLEAR)
    for (const q of rows) {
      const dx = wrapDelta(x - q[0], size), dz = wrapDelta(z - q[1], size)
      const room = Math.sqrt(dx * dx + dz * dz) - r - q[2] - q[4] - FLOE_GAP
      if (room < 0) return -1
      if (room < amp) amp = room
    }
    return amp
  }
  for (let si = 0; si < sites.length && rows.length < MAX_FLOES; si++) {
    const site = sites[si], nCaps = Math.floor(site.caps.length / 5)
    if (nCaps === 0) continue
    const want = Math.min(site.count, MAX_FLOES - rows.length)
    for (let f = 0; f < want; f++) {
      yield
      // Sizes by rank: in a basin about one in five is a giant, two in five mediums, the rest small.
      const rank = site.kind === 'lead' ? 0.4 : f / Math.max(1, want)
      const pick = unit(hash2(si * 131 + f, 7, s))
      let r = rank < 0.2 ? giantR * (0.75 + 0.25 * pick)
        : rank < 0.6 ? giantR * (0.38 + 0.18 * pick)
          : giantR * (0.18 + 0.1 * pick)
      let placed = false
      // A size that will not fit is tried smaller, so a tight basin still gets its floes.
      for (let shrink = 0; shrink < 4 && !placed && r >= MIN_RADIUS; shrink++, r *= 0.75) {
        for (let attempt = 0; attempt < 40 && !placed; attempt++) {
          const k = (si * 131 + f) * 64 + shrink * 40 + attempt
          const c = Math.min(nCaps - 1, Math.floor(unit(hash2(k, 1, s)) * nCaps)) * 5
          const ax = site.caps[c], az = site.caps[c + 1], bx = site.caps[c + 2], bz = site.caps[c + 3], R = site.caps[c + 4]
          const t = unit(hash2(k, 2, s))
          // Anywhere in the capsule's bounding box; `deep` rejects what falls outside the water.
          const x = ax + (bx - ax) * t + (unit(hash2(k, 3, s)) * 2 - 1) * R
          const z = az + (bz - az) * t + (unit(hash2(k, 4, s)) * 2 - 1) * R
          const amp = wanderAt(x, z, r)
          if (amp < 0) continue
          const id = si * 131 + f
          // Slow enough that the fastest point of the loop stays under FLOE_MAX_SPEED.
          const period = 500 + 400 * unit(hash2(id, 11, s))
          const rate = Math.min(TAU / period, amp > 0.01 ? FLOE_MAX_SPEED / (1.6 * amp) : TAU / period)
          rows.push([
            x - size * Math.round(x / size), z - size * Math.round(z / size), r,
            Math.floor(unit(hash2(id, 12, s)) * FLOE_SHAPES) % FLOE_SHAPES,
            amp, rate, unit(hash2(id, 13, s)) * TAU, unit(hash2(id, 14, s)) * TAU,
            unit(hash2(id, 15, s)) * TAU, 0.25 + 0.35 * unit(hash2(id, 16, s)), TAU / (600 + 600 * unit(hash2(id, 17, s))), unit(hash2(id, 18, s)) * TAU,
          ])
          placed = true
        }
      }
    }
  }
  const n = rows.length
  const col = (j: number) => Float32Array.from(rows, row => row[j])
  return {
    count: n, size, sea,
    homeX: Float64Array.from(rows, row => row[0]), homeZ: Float64Array.from(rows, row => row[1]),
    radius: col(2), shape: Uint8Array.from(rows, row => row[3]),
    amp: col(4), rate: col(5), phaseA: col(6), phaseB: col(7),
    yaw: col(8), swing: col(9), swingRate: col(10), swingPhase: col(11),
  }
}

export interface FloePose { x: number; z: number; yaw: number }

/**
 * Where floe `i` is at room time `t` (seconds): a slow figure of eight round its home and a slow
 * swing of its heading. A function of the clock alone, so it needs no network.
 */
export function floePoseAt(plan: FloePlan, i: number, t: number, out: FloePose): FloePose {
  const a = plan.amp[i], w = plan.rate[i]
  // 0.85 and 0.5: the farthest point of the loop is within `a` of home (0.85² + 0.5² < 1), which
  // is the wander the plan cleared; its fastest point is under 1.6 a w.
  out.x = plan.homeX[i] + a * 0.85 * Math.sin(w * t + plan.phaseA[i])
  out.z = plan.homeZ[i] + a * 0.5 * Math.sin(2 * w * t + plan.phaseB[i])
  out.yaw = plan.yaw[i] + plan.swing[i] * Math.sin(plan.swingRate[i] * t + plan.swingPhase[i])
  return out
}

/** The two trains of the swell: heading, length (m), period (s) and share of the slope. */
const SWELL = [
  { x: Math.cos(0.6), z: Math.sin(0.6), k: 2 * Math.PI / 140, w: 2 * Math.PI / 9, share: 0.75 },
  { x: Math.cos(1.9), z: Math.sin(1.9), k: 2 * Math.PI / 90, w: 2 * Math.PI / 6.1, share: 0.25 },
] as const
/** A floe of this radius, metres, follows half the swell: smaller ones follow more, giants less. */
const SWELL_HALF = 30

/**
 * The slope floe `i`'s top takes from the swell alone at room time `t` (rise per metre toward +x and
 * +z), for a swell of `degrees`. Neighbours rock one after another as each train passes. Like the
 * drift, a function of the clock alone: everyone sees the same rocking and nothing is sent.
 */
export function floeSwellAt(plan: FloePlan, i: number, t: number, degrees: number, out: { x: number; z: number }): { x: number; z: number } {
  const r = plan.radius[i] / SWELL_HALF
  const slope = Math.tan(Math.max(0, degrees) * Math.PI / 180) / (1 + r * r)
  out.x = 0; out.z = 0
  for (const s of SWELL) {
    const g = slope * s.share * Math.sin(s.k * (s.x * plan.homeX[i] + s.z * plan.homeZ[i]) - s.w * t)
    out.x += g * s.x; out.z += g * s.z
  }
  return out
}
