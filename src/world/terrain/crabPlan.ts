/**
 * Where a beach crab means to be at a given moment (#707): a pure function of its seed, its
 * colony's beach route and the room's clock, so every player in a room sees the same crab in the
 * same place doing the same thing, and a crab that comes into view is already about its business.
 *
 * The owner, 15 December 2026, on the first crabs: "Rather than continuously straping left and
 * right, they should: occasionally walk slowly; walk at different speeds; walk along curves; walk
 * long distances to other parts of the beach; do little patterned dances with each other, like
 * square dances and line dances, etc."
 *
 * How:
 *   - Each colony has a route: points along its stretch of beach, a few metres apart, every one
 *     checked as dry, gentle beach when the world is laid out (`buildCrabRoute`).
 *   - A crab's day is cut into legs of `LEG_S` seconds. Each leg starts with a rest of its own
 *     length and then walks from that leg's waypoint to the next along a curve (a quadratic bend to
 *     one side), so speed varies leg to leg: an amble when the waypoints are close, a dash when far.
 *   - The waypoints come from a smooth noise along the route, so most legs stay near home and now
 *     and then a run of them carries the crab far down the beach and back (a journey).
 *   - Neighbours leave a strip of sand between their walks (#1303). A crab can stop at the water's
 *     edge for as long as it likes without another crab walking through it.
 *   - Colonies dance. In some dance windows (`DANCE_WINDOW_S`, seeded per colony), when every member
 *     is within `DANCE_GATHER_M` of the middle of them, the crabs gather there, dance one of the
 *     figures below for `DANCE_S` seconds on a shared beat, and go back to their walks. Gathering and
 *     parting are eased walks, so no crab jumps or sprints.
 *
 * The plan is only where a crab wants to be. The crab itself (`stepSpaceCrabAgent`) walks toward
 * it sideways, and everything about vehicles and beams overrides it: a crab hides first and
 * rejoins its plan after.
 */
import { nearestImage, wrapDelta } from '../../../shared/wrap'
import { hash2 } from './noise'

/** Seconds a leg of a crab's walk takes, rest included. */
export const LEG_S = 20
/** Seconds between the starts of a colony's possible dances, and how long a dance lasts. */
export const DANCE_WINDOW_S = 90
export const DANCE_S = 24
/** Seconds to gather before a dance and to part after it. */
export const DANCE_EASE_S = 5
/** Seconds a dance beat lasts. */
export const DANCE_BEAT_S = 0.8
/** The fastest a planned walk ever asks of a crab, metres a second (the dash between far waypoints). */
export const PLAN_MAX_SPEED = 2.2
/** The most a walk bends to one side of the straight line, metres: it stays on its beach. */
export const BEND_MAX = 1.5

export const DANCE_FIGURES = ['line', 'square', 'circle', 'dosido'] as const
export type DanceFigure = typeof DANCE_FIGURES[number]

/** A colony's stretch of beach: points about `ROUTE_STEP` m apart, and its seaward direction. */
export interface CrabRoute {
  xs: Float64Array
  zs: Float64Array
  /** Unit vector toward the sea at each point. */
  seaX: Float64Array
  seaZ: Float64Array
  /** Index of the colony's home on the route. */
  home: number
  /** Room for each member, in the route's unwrapped coordinates. */
  places?: CrabPlace[]
}
export const ROUTE_STEP = 3

interface CrabHome { homeX: number; homeZ: number; scale: number; colony?: number }
interface CrabPlace {
  x: number
  z: number
  slot: number
  edges: { nx: number; nz: number; limit: number }[]
}

/** The shell's radius at full size, also used by the wildlife registry. */
export const CRAB_RADIUS = 0.45

/**
 * Reserve sand once, including between colonies that can meet round the world seam. Each crab
 * keeps its shell and half a metre for turning on its side of the perpendicular bisector of
 * the two homes. A route can approach an edge, bend along it and turn back.
 */
export function crabPlace(route: CrabRoute, home: CrabHome, homes: readonly CrabHome[], size: number): CrabPlace {
  const x = nearestImage(home.homeX, route.xs[route.home], size)
  const z = nearestImage(home.homeZ, route.zs[route.home], size)
  const edges: CrabPlace['edges'] = []
  let slot = 0
  // The dance floor is an average of walks. Allow for the across-shore wander, the bend and
  // the widest figure beyond either end of the route.
  const reach = Math.max(route.home, route.xs.length - 1 - route.home) * ROUTE_STEP
    + Math.hypot(x - route.xs[route.home], z - route.zs[route.home]) + BEND_MAX + 6
  for (const other of homes) {
    if (other === home) continue
    const dx = wrapDelta(x, other.homeX, size), dz = wrapDelta(z, other.homeZ, size)
    // Enter the dance in beach order so partners needn't trade sides to form a line.
    if (other.colony === home.colony && dx * route.seaZ[route.home] - dz * route.seaX[route.home] < 0) slot++
    const distance = Math.hypot(dx, dz)
    const limit = distance / 2 - CRAB_RADIUS * home.scale - 0.5
    if (limit < reach) edges.push({ nx: dx / distance, nz: dz / distance, limit })
  }
  return { x, z, slot, edges }
}

/** Shorten the reach from home as the crab approaches another's sand. The last metre
 * eases into a wait so a dancer can reverse on the beat without a sudden stop. */
function keepRoom(place: CrabPlace, p: { x: number; z: number }): void {
  const dx = p.x - place.x, dz = p.z - place.z
  let share = 1
  for (const { nx, nz, limit } of place.edges) {
    const along = dx * nx + dz * nz
    const remaining = limit - along
    if (remaining >= 0.5) continue
    const ease = Math.max(0, 0.5 + remaining)
    share = Math.min(share, (limit - 0.5 * ease * ease) / along)
  }
  p.x = place.x + share * dx
  p.z = place.z + share * dz
}

/** The walker steers towards the plan plus velocity / FOLLOW_RATE. Leave it the same turning
 * room at the end of that lead, including when the sand held it back on the last step. */
export const FOLLOW_RATE = 1.5
export function limitCrabLead(route: CrabRoute, member: number, p: CrabPlanPoint): void {
  const place = route.places?.[member]
  if (!place) return
  const dx = p.x - place.x, dz = p.z - place.z
  let share = 1
  for (const { nx, nz, limit } of place.edges) {
    const speed = p.vx * nx + p.vz * nz
    if (speed > 1e-6) share = Math.min(share, Math.max(0, limit - dx * nx - dz * nz) * FOLLOW_RATE / speed)
  }
  p.vx *= share
  p.vz *= share
}

/** Where a crab means to be and what it is doing, written into `out`. */
export interface CrabPlanPoint {
  x: number
  z: number
  /** Planned velocity, m/s (0 at rest). */
  vx: number
  vz: number
  /** 0 walking or resting, 1 fully in a dance (eased between). */
  dance: number
  /** The dance's figure while dancing, else -1. */
  figure: number
  /** 0..1 within the current dance beat (for steps and the light), else 0. */
  beat: number
  /** Which way the crab should face in a dance (radians, forward = (sin, cos)), NaN when free. */
  danceYaw: number
}

const unit = (bits: number): number => (bits >>> 0) / 4294967296
const smooth = (t: number): number => t * t * (3 - 2 * t)

/** Value noise on the integers, eased between, -1..1: the walk of the waypoints along the route. */
function noise1(x: number, seed: number): number {
  const i = Math.floor(x), f = x - i
  const a = unit(hash2(i, 0, seed)) * 2 - 1, b = unit(hash2(i + 1, 0, seed)) * 2 - 1
  return a + (b - a) * smooth(f)
}

/**
 * The route along a colony's beach: from `home`, out along `tangent` both ways in steps of
 * `ROUTE_STEP`, stopping each way at the first point `isBeach` refuses or at `maxSteps`.
 * `isBeach` returns the seaward unit vector of a good point, or null.
 */
export function buildCrabRoute(
  homeX: number, homeZ: number, tangentX: number, tangentZ: number, maxSteps: number,
  isBeach: (x: number, z: number) => { seaX: number; seaZ: number } | null,
): CrabRoute | null {
  const home = isBeach(homeX, homeZ)
  if (!home) return null
  const back: { x: number; z: number; sx: number; sz: number }[] = []
  const ahead: { x: number; z: number; sx: number; sz: number }[] = []
  for (const [dir, list] of [[-1, back], [1, ahead]] as const) {
    let px = homeX, pz = homeZ, tx = tangentX * dir, tz = tangentZ * dir
    for (let k = 1; k <= maxSteps; k++) {
      // Follow the shore as it bends: try straight on, then a little toward and away from the sea.
      let found = null as null | { x: number; z: number; sx: number; sz: number }
      for (const turn of [0, 0.35, -0.35, 0.7, -0.7]) {
        const c = Math.cos(turn), s = Math.sin(turn)
        const dx = tx * c - tz * s, dz = tx * s + tz * c
        const x = px + dx * ROUTE_STEP, z = pz + dz * ROUTE_STEP
        const b = isBeach(x, z)
        if (b) { found = { x, z, sx: b.seaX, sz: b.seaZ }; tx = dx; tz = dz; break }
      }
      if (!found) break
      list.push(found)
      px = found.x; pz = found.z
    }
  }
  const all = [...back.reverse(), { x: homeX, z: homeZ, sx: home.seaX, sz: home.seaZ }, ...ahead]
  const r: CrabRoute = {
    xs: new Float64Array(all.length), zs: new Float64Array(all.length),
    seaX: new Float64Array(all.length), seaZ: new Float64Array(all.length), home: back.length,
  }
  all.forEach((p, i) => { r.xs[i] = p.x; r.zs[i] = p.z; r.seaX[i] = p.sx; r.seaZ[i] = p.sz })
  return r
}

/** Waypoint `k` of a crab: a place on its route (and a little toward or away from the sea). */
function waypoint(route: CrabRoute, seed: number, k: number, slot: number, out: { x: number; z: number }): void {
  const n = route.xs.length
  // Two octaves: a slow drift that carries a crab far down the beach now and then (up to `reach`
  // route points from home), and a wander of a few points near wherever it is. Both are slow enough
  // that one leg never asks for more than the top speed (`LEG_REACH`).
  const reach = Math.min(20, n - 1)
  const far = noise1(k * 0.11 + slot * 7.1, seed) * 0.85 * reach
  const near = noise1(k * 0.37 + 3.3, seed ^ 0x5bd1e995) * 3
  const at = Math.max(0, Math.min(n - 1, route.home + far + near))
  const i = Math.floor(at), f = at - i
  const j = Math.min(n - 1, i + 1)
  const across = (unit(hash2(k, 3, seed)) - 0.5) * 1.4
  const sx = route.seaX[i] + (route.seaX[j] - route.seaX[i]) * f, sz = route.seaZ[i] + (route.seaZ[j] - route.seaZ[i]) * f
  out.x = route.xs[i] + (route.xs[j] - route.xs[i]) * f + sx * across
  out.z = route.zs[i] + (route.zs[j] - route.zs[i]) * f + sz * across
  const place = route.places?.[slot]
  if (place) keepRoom(place, out)
}

const wpA = { x: 0, z: 0 }, wpB = { x: 0, z: 0 }, control = { x: 0, z: 0 }

/** Where a crab walking its legs means to be at room time `t` (no dance). */
export function walkPlan(route: CrabRoute, seed: number, slot: number, t: number, out: CrabPlanPoint): void {
  const shift = unit(hash2(slot, 9, seed)) * LEG_S
  const local = t + shift
  const k = Math.floor(local / LEG_S), into = local - k * LEG_S
  waypoint(route, seed, k, slot, wpA)
  waypoint(route, seed, k + 1, slot, wpB)
  const dx = wpB.x - wpA.x, dz = wpB.z - wpA.z, dist = Math.hypot(dx, dz)
  // The bend to one side, at most `BEND_MAX` m, and the walk's length along it.
  const bend = Math.max(-BEND_MAX, Math.min(BEND_MAX, (unit(hash2(k, 7, seed)) - 0.5) * 0.7 * dist))
  const arc = Math.hypot(dist, 2 * bend)
  // The rest at the start of the leg, never so long that the walk would have to be too fast: the
  // eased walk peaks at 1.5 times its average speed.
  const restWant = 2 + unit(hash2(k, 5, seed)) * 10
  const rest = Math.min(restWant, Math.max(0, LEG_S - (1.5 * arc) / PLAN_MAX_SPEED))
  const walk = LEG_S - rest
  out.dance = 0; out.figure = -1; out.beat = 0; out.danceYaw = NaN
  if (into <= rest || dist < 1e-3) {
    out.x = wpA.x; out.z = wpA.z; out.vx = 0; out.vz = 0
    return
  }
  // Along a gentle bend to one side, eased in and out of the walk.
  const u = (into - rest) / walk, e = smooth(u), de = 6 * u * (1 - u) / walk
  const nx = -dz / dist, nz = dx / dist
  // The whole quadratic stays on the same side as its three control points.
  control.x = (wpA.x + wpB.x) * 0.5 + nx * bend
  control.z = (wpA.z + wpB.z) * 0.5 + nz * bend
  const place = route.places?.[slot]
  if (place) keepRoom(place, control)
  const { x: cx, z: cz } = control
  const a = 1 - e
  out.x = a * a * wpA.x + 2 * a * e * cx + e * e * wpB.x
  out.z = a * a * wpA.z + 2 * a * e * cz + e * e * wpB.z
  out.vx = (2 * a * (cx - wpA.x) + 2 * e * (wpB.x - cx)) * de
  out.vz = (2 * a * (cz - wpA.z) + 2 * e * (wpB.z - cz)) * de
}

/** The farthest a dancer may be from the floor when its dance window opens, metres: gathering stays a walk. */
export const DANCE_GATHER_M = 8

/**
 * Where a colony dances in the window that holds room time `t`: the middle of its members' walk
 * positions as the window opens, or null when any member is further than `DANCE_GATHER_M` from it
 * (one is off down the beach on a journey: no dance this time). A pure function, so every player
 * agrees. `seeds[m]` is member m's seed.
 */
export function danceFloor(route: CrabRoute, seeds: readonly number[], t: number, out: { x: number; z: number }): boolean {
  const opens = Math.floor(t / DANCE_WINDOW_S) * DANCE_WINDOW_S
  const p: CrabPlanPoint = { x: 0, z: 0, vx: 0, vz: 0, dance: 0, figure: -1, beat: 0, danceYaw: NaN }
  let sx = 0, sz = 0
  const xs: number[] = [], zs: number[] = []
  for (let m = 0; m < seeds.length; m++) {
    walkPlan(route, seeds[m], m, opens, p)
    xs.push(p.x); zs.push(p.z); sx += p.x; sz += p.z
  }
  out.x = sx / seeds.length; out.z = sz / seeds.length
  for (let m = 0; m < seeds.length; m++) if (Math.hypot(xs[m] - out.x, zs[m] - out.z) > DANCE_GATHER_M) return false
  return true
}

/** The colony's dance at room time `t`, if one is on: its figure, how far in, and the eased share. */
export function danceAt(colonySeed: number, members: number, t: number): { figure: number; into: number; share: number } | null {
  if (members < 2) return null
  const w = Math.floor(t / DANCE_WINDOW_S), into = t - w * DANCE_WINDOW_S
  if (into > DANCE_S + 2 * DANCE_EASE_S) return null
  if (unit(hash2(w, 11, colonySeed)) > 0.35) return null
  const figure = hash2(w, 13, colonySeed) % DANCE_FIGURES.length
  const share = into < DANCE_EASE_S ? smooth(into / DANCE_EASE_S)
    : into > DANCE_S + DANCE_EASE_S ? smooth(1 - (into - DANCE_S - DANCE_EASE_S) / DANCE_EASE_S)
      : 1
  return { figure, into: Math.max(0, into - DANCE_EASE_S), share }
}

/**
 * Member `m` of `members` in figure `figure`, `into` seconds into the dance, round the floor at
 * (fx, fz) whose shore runs along (tx, tz) with the sea toward (sx, sz). Writes position, velocity
 * by difference, the beat and the yaw the dancer faces.
 */
export function dancePose(
  figure: number, m: number, members: number, into: number,
  fx: number, fz: number, tx: number, tz: number, sx: number, sz: number,
  out: CrabPlanPoint, place?: CrabPlace,
): void {
  const pos = (time: number, o: { x: number; z: number }): number => {
    const beat = time / DANCE_BEAT_S
    let a = 0, b = 0, yawLocal = 0
    const centred = m - (members - 1) / 2
    switch (DANCE_FIGURES[figure]) {
      case 'line': {
        // Side by side along the shore (2.1 m apart: a large crab is about 1.6 m across its legs), all
        // stepping left two, right two, then a quarter turn and back.
        const step = Math.sin(beat * Math.PI * 0.5) * 0.5
        a = centred * 2.1 + step
        b = 0
        yawLocal = Math.floor(beat / 8) % 2 === 0 ? 0 : Math.PI * 0.5
        break
      }
      case 'square': {
        // Corners of a square, passing to the next corner every four beats (a promenade).
        const corner = (m + Math.floor(beat / 4)) % 4, f = smooth((beat % 4) / 4 > 0.5 ? ((beat % 4) / 4 - 0.5) * 2 : 0)
        const cs = [[-1, -1], [1, -1], [1, 1], [-1, 1]]
        const p0 = cs[corner], p1 = cs[(corner + 1) % 4]
        a = (p0[0] + (p1[0] - p0[0]) * f) * 1.5
        b = (p0[1] + (p1[1] - p0[1]) * f) * 1.5
        yawLocal = Math.PI * 0.25 * ((corner + f) * 2)
        break
      }
      case 'circle': {
        // A ring facing in, stepping round sideways, the way a crab walks.
        const ang = (m / members) * Math.PI * 2 + beat * 0.25
        a = Math.cos(ang) * 1.9
        b = Math.sin(ang) * 1.9
        yawLocal = Math.atan2(-a, -b)
        break
      }
      default: {
        // Do-si-do: pairs circle each other back to back, then return.
        const pair = Math.floor(m / 2), partner = m % 2 === 0 ? 1 : -1
        const pairX = (pair - (Math.ceil(members / 2) - 1) / 2) * 3.6
        const ang = beat * Math.PI * 0.25 + (partner > 0 ? 0 : Math.PI)
        a = pairX + Math.cos(ang) * 1.15
        b = Math.sin(ang) * 1.15
        yawLocal = ang
        break
      }
    }
    o.x = fx + tx * a + sx * b
    o.z = fz + tz * a + sz * b
    if (place) keepRoom(place, o)
    return yawLocal + Math.atan2(sx, sz)
  }
  const now = { x: 0, z: 0 }, later = { x: 0, z: 0 }
  out.danceYaw = pos(into, now)
  pos(into + 0.05, later)
  out.x = now.x; out.z = now.z
  out.vx = (later.x - now.x) / 0.05; out.vz = (later.z - now.z) / 0.05
  out.beat = (into / DANCE_BEAT_S) % 1
  out.figure = figure
}
