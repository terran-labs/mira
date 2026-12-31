import { MAX_DRIVABLE_RAMP_TAN, type RailGap } from './grammar'

export type RoadPoint = readonly [number, number, number]
export type RoadVertex = [number, number, number]

/** Optional per-station width flares and inward curve banking for `ribbonEdges` (#1696). */
export interface RibbonEdgeOptions {
  readonly leftHalfWidths?: readonly number[]
  readonly rightHalfWidths?: readonly number[]
  /** Inward bank angle in radians per station. Positive = right turn (left edge UP, right edge DOWN). */
  readonly bankAngles?: readonly number[]
}

export interface FlatBankZone {
  readonly x: number
  readonly y: number
  readonly z: number
  readonly radius: number
}

export interface RoadBankOptions {
  /** Maximum inward bank angle in radians on level curves (default 19 degrees). */
  readonly maxBankRad?: number
  /** Flat decks or junctions where banking must smoothly unwind to 0 degrees. */
  readonly flatZones?: readonly FlatBankZone[]
  /** Marked rail openings where connecting routes meet this road level. */
  readonly railGaps?: readonly RailGap[]
  /** Local terrain height callback so ground-entry approaches stay flush with terrain. */
  readonly ground?: (x: number, z: number) => number
}

export interface RoadFlareJunction {
  readonly x: number
  readonly y: number
  readonly z: number
  /** Radius of the circular/polygonal deck (or effective junction half-width for road-to-road joins). */
  readonly radius: number
  /** True for circular/polygonal decks, false for road-to-road profile joins. */
  readonly isDeck: boolean
}

export interface RoadObstacle {
  readonly x: number
  readonly z: number
  readonly r: number
}

/** Default generous inward banking cap on level elevated space-base curves (18 degrees). */
export const DEFAULT_MAX_BANK_RAD = (18 * Math.PI) / 180
/** Combined normal floor (23.5 degrees) leaving clear margin above MAX_DRIVABLE_RAMP_SLOPE_DEG (26 degrees). */
const MAX_COMBINED_TILT_TAN2 = Math.tan((23.5 * Math.PI) / 180) ** 2
/** Physics design factor V^2 / g (~14.5 m/s at 9.81 m/s^2) mapping horizontal curvature to inward bank angle. */
const DESIGN_BANK_FACTOR = 21.5
/** Highway superelevation runoff rate limit (rad/m, ~0.60 deg/m) so 7 m vehicles never twist or scrape on transitions. */
const MAX_BANK_RATE_RAD_PER_M = 0.0105

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)))
  return t * t * (3 - 2 * t)
}

function stationArcLengths(points: readonly RoadPoint[], closed: boolean): { s: number[]; total: number } {
  const n = points.length
  const s = new Array<number>(n).fill(0)
  for (let i = 1; i < n; i++) {
    s[i] = s[i - 1] + Math.hypot(points[i][0] - points[i - 1][0], points[i][2] - points[i - 1][2])
  }
  const closing = closed && n > 1
    ? Math.hypot(points[0][0] - points[n - 1][0], points[0][2] - points[n - 1][2])
    : 0
  return { s, total: (n > 0 ? s[n - 1] : 0) + closing }
}

/**
 * Compute smooth, curvature-driven inward bank angles (radians) for an elevated curved road (#1696).
 *
 * Sign convention matches `ribbonEdges` right vector `[-dz, dx] / len`:
 *  - Positive bank angle = turning right -> left (outside) edge lifted, right (inside) edge lowered.
 *  - Negative bank angle = turning left  -> right (outside) edge lifted, left (inside) edge lowered.
 *
 * Smoothly unwinds to exact 0 at open road ends, flat decks/pads, marked rail gaps, and ground approaches.
 */
export function computeRoadBanking(
  points: readonly RoadPoint[],
  halfWidth: number,
  closed: boolean,
  options: RoadBankOptions = {},
): number[] {
  const n = points.length
  const zeros = new Array<number>(n).fill(0)
  if (n < 3) return zeros

  const maxBankRad = Math.max(0, Math.min((22 * Math.PI) / 180, options.maxBankRad ?? DEFAULT_MAX_BANK_RAD))
  if (maxBankRad <= 1e-4) return zeros

  const { s, total } = stationArcLengths(points, closed)
  const fadeLen = Math.max(9.5, halfWidth * 2.0)
  if (!closed && total < fadeLen * 1.35) return zeros

  const raw = new Array<number>(n).fill(0)
  const flatWeight = new Array<number>(n).fill(1)
  const maxTan = Math.tan(maxBankRad)

  for (let i = 0; i < n; i++) {
    const p = points[i]
    const prevIdx = i > 0 ? i - 1 : closed ? n - 1 : 0
    const nextIdx = i + 1 < n ? i + 1 : closed ? 0 : n - 1
    const prev = points[prevIdx], next = points[nextIdx]

    const dx0 = p[0] - prev[0], dz0 = p[2] - prev[2], l0 = Math.hypot(dx0, dz0)
    const dx1 = next[0] - p[0], dz1 = next[2] - p[2], l1 = Math.hypot(dx1, dz1)

    if (l0 > 1e-4 && l1 > 1e-4) {
      const t0x = dx0 / l0, t0z = dz0 / l0
      const t1x = dx1 / l1, t1z = dz1 / l1
      // Right vector along mean tangent matching ribbonEdges: [-dz, dx] / len.
      const mdx = next[0] - prev[0], mdz = next[2] - prev[2], ml = Math.hypot(mdx, mdz) || 1
      const rx = -mdz / ml, rz = mdx / ml
      // Signed curvature toward the right: positive when curving right, negative when curving left.
      const dtx = t1x - t0x, dtz = t1z - t0z
      const ds = 0.5 * (l0 + l1)
      const kappaRight = (dtx * rx + dtz * rz) / ds

      // Longitudinal grade coupling: combine normal floor with smooth reduction on steep
      // vertical sag/crest grades (> 6 deg) so long-wheelbase vehicles never scrape on banked sags.
      const span = l0 + l1
      const tanPitch = span > 1e-4 ? Math.abs(next[1] - prev[1]) / span : 0
      const allowedTan = Math.sqrt(Math.max(0, MAX_COMBINED_TILT_TAN2 - tanPitch * tanPitch))
      const gradeScale = 1 - smoothstep(0.11, 0.26, tanPitch)
      const stationMaxTan = Math.min(maxTan, allowedTan) * gradeScale
      const targetTan = Math.max(-stationMaxTan, Math.min(stationMaxTan, kappaRight * DESIGN_BANK_FACTOR))
      raw[i] = Math.atan(targetTan)
    }

    let w = 1
    if (!closed) {
      const endDist = Math.min(s[i], total - s[i])
      w *= smoothstep(0, fadeLen, endDist)
    }
    if (options.flatZones) {
      for (const zone of options.flatZones) {
        if (Math.abs(p[1] - zone.y) > 2.6) continue
        const d = Math.hypot(p[0] - zone.x, p[2] - zone.z)
        // Pin the full deck/junction collar to 0 deg so rail welds and landings stay dead level.
        const rimStart = zone.radius + 1.8
        w *= smoothstep(rimStart, rimStart + fadeLen, d)
      }
    }
    if (options.railGaps) {
      for (const gap of options.railGaps) {
        const d = Math.hypot(p[0] - gap.x, p[2] - gap.z)
        const gapCollar = gap.radius + 3.2
        w *= smoothstep(gapCollar, gapCollar + fadeLen, d)
      }
    }
    if (!closed) {
      const groundClear = options.ground ? p[1] - options.ground(p[0], p[2]) : p[1]
      w *= smoothstep(1.2, 3.0, groundClear)
    }
    flatWeight[i] = w
  }

  // Smooth raw curvature-driven targets along the road so roll entry/exit has zero kinks.
  let cur = raw
  for (let pass = 0; pass < 3; pass++) {
    const next = new Array<number>(n).fill(0)
    for (let i = 0; i < n; i++) {
      const a = i > 0 ? cur[i - 1] : closed ? cur[n - 1] : cur[0]
      const b = cur[i]
      const c = i + 1 < n ? cur[i + 1] : closed ? cur[0] : cur[n - 1]
      next[i] = 0.25 * a + 0.5 * b + 0.25 * c
    }
    cur = next
  }

  // Apply flat-zone mask, pinning flat collars to exact 0.
  const out = cur.map((angle, i) => (flatWeight[i] <= 0.05 ? 0 : Math.max(-maxBankRad, Math.min(maxBankRad, angle * flatWeight[i]))))

  // Bidirectional superelevation runoff rate limiter along arc length so bank entry/exit is always
  // silky smooth for long wheelbases (never corkscrewing within a 7 m vehicle body).
  // Never raise a pinned flat-zone station (flatWeight <= 0.05) above 0; only reduce neighboring
  // bank angles smoothly toward every pinned 0 anchor.
  const segDist = (a: number, b: number) =>
    Math.hypot(points[b][0] - points[a][0], points[b][2] - points[a][2])
  const clampToward = (src: number, dst: number) => {
    if (flatWeight[dst] <= 0.05) return
    const step = segDist(src, dst) * MAX_BANK_RATE_RAD_PER_M
    const lo = out[src] - step, hi = out[src] + step
    if (out[dst] > hi) out[dst] = hi
    else if (out[dst] < lo) out[dst] = lo
  }
  const passes = closed ? 2 : 1
  for (let pass = 0; pass < passes; pass++) {
    for (let i = 1; i < n; i++) clampToward(i - 1, i)
    if (closed) clampToward(n - 1, 0)
    for (let i = n - 2; i >= 0; i--) clampToward(i + 1, i)
    if (closed) clampToward(0, n - 1)
  }

  // Final light smoothing on non-pinned interior stations while preserving exact 0 at flat zones
  // and respecting the runoff rate bound everywhere.
  const finalOut = out.slice()
  for (let i = 0; i < n; i++) {
    if (flatWeight[i] <= 0.05) {
      finalOut[i] = 0
      continue
    }
    const a = i > 0 ? out[i - 1] : closed ? out[n - 1] : out[0]
    const b = out[i]
    const c = i + 1 < n ? out[i + 1] : closed ? out[0] : out[n - 1]
    finalOut[i] = Math.max(-maxBankRad, Math.min(maxBankRad, 0.2 * a + 0.6 * b + 0.2 * c))
  }
  return finalOut
}

/**
 * Compute per-station left/right half-widths that organically flare wider wherever a road meets
 * a same-level circular deck, station pad, or another road junction (#1696).
 *
 * Uses a C1 tangent-continuous bell-mouth curve (`u^2`) that leaves the normal roadway tangentially
 * and sweeps gracefully outward toward the junction rim, clamping each side independently against
 * nearby solid obstacles (domes, spires, shards, rooms, arches).
 */
export function computeJunctionFlares(
  points: readonly RoadPoint[],
  halfWidth: number,
  closed: boolean,
  junctions: readonly RoadFlareJunction[],
  obstacles: readonly RoadObstacle[],
  ground?: (x: number, z: number) => number,
  flareScale = 1,
): { leftHalfWidths: number[]; rightHalfWidths: number[] } {
  const n = points.length
  const left = new Array<number>(n).fill(halfWidth)
  const right = new Array<number>(n).fill(halfWidth)
  if (n < 2 || !junctions.length || flareScale <= 0) return { leftHalfWidths: left, rightHalfWidths: right }

  const { total } = stationArcLengths(points, closed)
  const baseReach = Math.min(13.5, Math.max(7.5, halfWidth * 2.15)) * Math.min(1.4, flareScale)
  const flareReach = closed ? baseReach : Math.min(baseReach, total * 0.42)
  if (flareReach < 2.0) return { leftHalfWidths: left, rightHalfWidths: right }

  // Precompute horizontal right vectors for per-side obstacle clamping.
  const rightVecs: [number, number][] = new Array(n)
  for (let i = 0; i < n; i++) {
    const prev = points[i > 0 ? i - 1 : closed ? n - 1 : 0]
    const next = points[i + 1 < n ? i + 1 : closed ? 0 : n - 1]
    const dx = next[0] - prev[0], dz = next[2] - prev[2]
    const len = Math.hypot(dx, dz) || 1
    rightVecs[i] = [-dz / len, dx / len]
  }

  for (let i = 0; i < n; i++) {
    const p = points[i]
    // Keep ground-level ramp toes at their authored width so terrain grading and approach lanes stay exact.
    if (!closed) {
      const groundClear = ground ? p[1] - ground(p[0], p[2]) : p[1]
      if (groundClear < 1.0) continue
    }

    let extra = 0
    for (const junc of junctions) {
      if (Math.abs(p[1] - junc.y) > 0.65) continue
      const distToCenter = Math.hypot(p[0] - junc.x, p[2] - junc.z)
      const distFromRim = distToCenter - junc.radius
      if (distFromRim >= flareReach) continue

      const maxExtra = junc.isDeck
        ? Math.min(halfWidth * 0.52, Math.max(0, junc.radius * 0.78 - halfWidth))
        : halfWidth * 0.32
      if (maxExtra <= 0.15) continue

      // Continue the flare smoothly inside the deck rim (u=1 at 0.42*radius) with C1 smoothstep
      // so the flared shoulder sweeps organically into the circle without a knee bump at the rim.
      const innerR = junc.isDeck ? junc.radius * 0.42 : 0
      const span = (junc.radius - innerR) + flareReach
      const u = Math.max(0, Math.min(1, 1 - Math.max(0, distToCenter - innerR) / span))
      const flared = maxExtra * u * u * (3 - 2 * u)
      if (flared > extra) extra = flared
    }
    if (extra <= 1e-4) continue

    const [rx, rz] = rightVecs[i]
    const clampSide = (sign: -1 | 1): number => {
      let allowed = halfWidth + extra
      for (const obs of obstacles) {
        // Project obstacle onto station frame: check only obstacles beside this station.
        const ox = obs.x - p[0], oz = obs.z - p[2]
        const along = ox * rz - oz * rx
        const margin = obs.r + 0.75
        if (Math.abs(along) > margin + 2.0) continue
        const across = (ox * rx + oz * rz) * sign
        if (across <= 0) continue
        const radialClear = across - Math.sqrt(Math.max(0, margin * margin - Math.min(along * along, margin * margin)))
        if (radialClear < allowed) allowed = Math.max(halfWidth, radialClear)
      }
      return allowed
    }
    left[i] = clampSide(-1)
    right[i] = clampSide(1)
  }

  // Distance-weighted smoothing so short segments blend smoothly while coarse (> 7 m) spans never
  // leak a junction flare far back down an unrelated straight section.
  const segLen = (a: number, b: number) => Math.hypot(points[b][0] - points[a][0], points[b][2] - points[a][2])
  const smoothSide = (arr: number[]) => {
    const out = arr.slice()
    for (let i = 0; i < n; i++) {
      const prevIdx = i > 0 ? i - 1 : closed ? n - 1 : i
      const nextIdx = i + 1 < n ? i + 1 : closed ? 0 : i
      const wPrev = prevIdx !== i ? 0.175 * Math.max(0, 1 - segLen(prevIdx, i) / 7.5) : 0
      const wNext = nextIdx !== i ? 0.175 * Math.max(0, 1 - segLen(i, nextIdx) / 7.5) : 0
      const wSelf = 1 - wPrev - wNext
      out[i] = Math.max(halfWidth, arr[i] * wSelf + arr[prevIdx] * wPrev + arr[nextIdx] * wNext)
    }
    return out
  }

  return { leftHalfWidths: smoothSide(left), rightHalfWidths: smoothSide(right) }
}

/** Road edges shared by placement checks and the actual deck triangles. */
export function ribbonEdges(
  points: readonly RoadPoint[],
  halfWidth: number,
  closed: boolean,
  options?: RibbonEdgeOptions,
) {
  const rightVecs: [number, number][] = []
  const left: RoadVertex[] = [], right: RoadVertex[] = []
  const n = points.length
  const bankAngles: number[] = new Array(n).fill(0)
  for (let i = 0; i < n; i++) {
    const prev = points[i > 0 ? i - 1 : closed ? n - 1 : 0]
    const next = points[i + 1 < n ? i + 1 : closed ? 0 : n - 1]
    const dx = next[0] - prev[0], dz = next[2] - prev[2]
    const length = Math.hypot(dx, dz) || 1
    const rx = -dz / length, rz = dx / length
    rightVecs.push([rx, rz])

    const p = points[i]
    const lw = options?.leftHalfWidths?.[i] ?? halfWidth
    const rw = options?.rightHalfWidths?.[i] ?? halfWidth
    const bank = options?.bankAngles?.[i] ?? 0
    bankAngles[i] = bank
    const tanBank = bank !== 0 ? Math.tan(bank) : 0
    // Positive bank (right turn) lifts the left (outer) edge and lowers the right (inner) edge.
    let l: RoadVertex = [p[0] - rx * lw, p[1] + lw * tanBank, p[2] - rz * lw]
    let r: RoadVertex = [p[0] + rx * rw, p[1] - rw * tanBank, p[2] + rz * rw]
    if (i > 0 && !closed) {
      // Hold an inside edge that would fold backwards when the bend is tighter than the road.
      const q = points[i - 1], sx = p[0] - q[0], sz = p[2] - q[2]
      const ahead = (a: RoadVertex, b: RoadVertex) => (a[0] - b[0]) * sx + (a[2] - b[2]) * sz > 0
      if (!ahead(l, left[i - 1])) l = left[i - 1]
      if (!ahead(r, right[i - 1])) r = right[i - 1]
    }
    left.push(l)
    right.push(r)
  }
  return { left, right, rightVecs, bankAngles }
}

export function skybridgeCenterline(from: RoadPoint, to: RoadPoint, halfWidth = 0): RoadVertex[] {
  const span = Math.hypot(to[0] - from[0], to[2] - from[2])
  // Reserve half the available grade for saddles where the deck and bridge meet.
  // A connector shorter than its own half-width is a landing, with no separate arch.
  const crown = span <= halfWidth ? 0
    : Math.min(0.45, Math.max(0, span * MAX_DRIVABLE_RAMP_TAN - Math.abs(to[1] - from[1])) / (2 * Math.PI))
  return Array.from({ length: 9 }, (_, i) => {
    const t = i / 8
    return [
      from[0] + (to[0] - from[0]) * t,
      from[1] + (to[1] - from[1]) * t + Math.sin(t * Math.PI) * crown,
      from[2] + (to[2] - from[2]) * t,
    ]
  })
}

function upwardArea(a: RoadPoint, b: RoadPoint, c: RoadPoint): number {
  return (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2])
}

/** One column every so many points of a road's centreline, or 0 for a road without any. */
export function columnEvery(p: { kind: 'ramp'; supportEvery?: number } | { kind: 'overpass' | 'skybridge'; pylons?: number }, points: number): number {
  if (p.kind === 'ramp') return p.supportEvery ?? 4
  if (p.kind === 'overpass') return p.pylons && p.pylons > 0 ? Math.max(2, Math.floor(points / p.pylons)) : 4
  return p.pylons && p.pylons > 0 ? Math.max(2, Math.floor((points - 1) / (p.pylons + 1))) : 0
}

/** Split each section on the diagonal that leaves both driving faces forward wound. */
export function ribbonTriangles(a: RoadVertex, b: RoadVertex, c: RoadVertex, d: RoadVertex): RoadVertex[][] {
  const ac = Math.min(upwardArea(a, b, c), upwardArea(a, c, d))
  const bd = Math.min(upwardArea(a, b, d), upwardArea(b, c, d))
  // Preserve the existing driving plane on well-formed quads. Switch diagonals
  // only where the authored split would fold or erase part of the bend.
  const triangles = ac > 1e-7 || ac >= bd ? [[a, b, c], [a, c, d]] : [[a, b, d], [b, c, d]]
  return triangles.filter(([p, q, r]) => upwardArea(p, q, r) > 1e-7)
}

export function roadTriangleArea(a: RoadPoint, b: RoadPoint, c: RoadPoint): number {
  return upwardArea(a, b, c) * 0.5
}

/** Area-weighted normals shared across both triangles and consecutive sections of the ribbon. */
export function ribbonNormals(triangles: readonly RoadVertex[][]): Map<RoadVertex, RoadVertex> {
  const normals = new Map<RoadVertex, RoadVertex>()
  const byPosition = new Map<string, RoadVertex>()
  for (const [a, b, c] of triangles) {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2]
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2]
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx
    for (const p of [a, b, c]) {
      let normal = normals.get(p)
      if (!normal) {
        // Both mesh buffers store float32 positions. Separate clip pieces can reach
        // the same stored vertex through different intersections.
        const key = `${Math.fround(p[0])},${Math.fround(p[1])},${Math.fround(p[2])}`
        normal = byPosition.get(key)
        if (!normal) {
          normal = [0, 0, 0]
          byPosition.set(key, normal)
        }
        normals.set(p, normal)
      }
      normal[0] += nx
      normal[1] += ny
      normal[2] += nz
    }
  }
  for (const normal of byPosition.values()) {
    const length = Math.hypot(...normal)
    normal[0] /= length
    normal[1] /= length
    normal[2] /= length
  }
  return normals
}
