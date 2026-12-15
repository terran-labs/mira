/**
 * Open the rails wherever a drivable route meets another railed surface at its own height (#542).
 *
 * Bases are composed of decks, ramps, overpasses and skybridges, each railed along its own edges.
 * Where one route runs onto another (a ramp onto a deck, a skybridge onto an overpass), the second
 * one's rail stood across the first one's lane: a measured drive found railings closing routes on
 * the Geodesic Overpass and the Spiral Skydeck for every vehicle. Rather than placing gaps by hand
 * per design, this pass finds every such join from the plan itself and adds a rail gap there.
 */
import type { ArchPrimitive, RailGap, SpaceBasePlan } from './grammar'

type V3 = readonly [number, number, number]

/** How close (m) a route's centre line must come to a rail line to count as crossing it. */
const CROSS = 1.2
/** Height difference (m) under which a route and a surface meet rather than pass over each other. */
const SAME_LEVEL = 1.5
/** Extra gap radius (m) beyond the route's half width, so the rail ends clear of a turning vehicle. */
const GAP_MARGIN = 1.5

interface Route { index: number; points: V3[]; halfWidth: number }

function sampleLine(points: readonly V3[], step: number, closed = false): V3[] {
  const out: V3[] = []
  const n = points.length
  const count = closed ? n : n - 1
  for (let i = 0; i < count; i++) {
    const a = points[i], b = points[(i + 1) % n]
    const len = Math.hypot(b[0] - a[0], b[2] - a[2])
    const k = Math.max(1, Math.ceil(len / step))
    for (let j = 0; j < k; j++) { const t = j / k; out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]) }
  }
  if (!closed) out.push(points[n - 1])
  return out
}

/** Drivable routes in a plan, as centre lines with their half widths. */
function routesOf(plan: SpaceBasePlan): Route[] {
  const out: Route[] = []
  plan.primitives.forEach((p, index) => {
    if (p.kind === 'ramp') out.push({ index, points: sampleLine(p.points as V3[], 1), halfWidth: p.halfWidth })
    else if (p.kind === 'overpass') out.push({ index, points: sampleLine(p.points as V3[], 1, p.closed), halfWidth: p.halfWidth })
    else if (p.kind === 'skybridge') out.push({ index, points: sampleLine([p.from as V3, p.to as V3], 1), halfWidth: p.halfWidth })
  })
  return out
}

/** Nearest point of a polyline in plan: its lateral distance and the surface height there. */
function nearestOnLine(points: readonly V3[], x: number, z: number, closed = false): { d: number; y: number } {
  let best = { d: Infinity, y: 0 }
  const n = points.length
  const count = closed ? n : n - 1
  for (let i = 0; i < count; i++) {
    const a = points[i], b = points[(i + 1) % n]
    const dx = b[0] - a[0], dz = b[2] - a[2], len2 = dx * dx + dz * dz
    const t = len2 > 0 ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[2]) * dz) / len2)) : 0
    const d = Math.hypot(x - a[0] - t * dx, z - a[2] - t * dz)
    if (d < best.d) best = { d, y: a[1] + (b[1] - a[1]) * t }
  }
  return best
}

/**
 * Where a railed primitive's rail line passes (x, z): the distance from it in plan and the surface
 * height there, or null for a primitive without rails.
 */
function railAt(p: ArchPrimitive, x: number, z: number): { e: number; y: number } | null {
  if (p.kind === 'deck') {
    if (!p.guardRails) return null
    const r = Math.hypot(x - p.x, z - p.z)
    const outer = Math.abs(r - p.radius)
    const inner = p.innerRadius && p.innerRadius > 0 ? Math.abs(r - p.innerRadius) : Infinity
    return { e: Math.min(outer, inner), y: p.y }
  }
  if (p.kind === 'ramp' || p.kind === 'overpass') {
    if (!p.guardRails) return null
    const n = nearestOnLine(p.points as V3[], x, z, p.kind === 'overpass' && p.closed)
    return { e: Math.abs(n.d - p.halfWidth), y: n.y }
  }
  if (p.kind === 'skybridge') {
    if (p.guardRails === false) return null
    const n = nearestOnLine([p.from as V3, p.to as V3], x, z)
    return { e: Math.abs(n.d - p.halfWidth), y: n.y }
  }
  return null
}

/** The plan with a rail gap added to every railed primitive wherever another route meets it level. */
export function withRouteRailGaps(plan: SpaceBasePlan): SpaceBasePlan {
  const routes = routesOf(plan)
  const added = new Map<number, RailGap[]>()
  plan.primitives.forEach((p, k) => {
    for (const route of routes) {
      if (route.index === k) continue
      let last: V3 | null = null
      for (const q of route.points) {
        const rail = railAt(p, q[0], q[2])
        if (!rail || rail.e > CROSS || Math.abs(rail.y - q[1]) > SAME_LEVEL) continue
        // One gap per crossing: skip samples within the gap already placed.
        if (last && Math.hypot(q[0] - last[0], q[2] - last[2]) < route.halfWidth) continue
        last = q
        const gaps = added.get(k) ?? []
        gaps.push({ x: q[0], z: q[2], radius: route.halfWidth + GAP_MARGIN })
        added.set(k, gaps)
      }
    }
  })
  if (added.size === 0) return plan
  const primitives = plan.primitives.map((p, k) => {
    const gaps = added.get(k)
    if (!gaps || !('railGaps' in p || p.kind === 'deck' || p.kind === 'ramp' || p.kind === 'overpass' || p.kind === 'skybridge')) return p
    const old = (p as { railGaps?: readonly RailGap[] }).railGaps ?? []
    return { ...p, railGaps: [...old, ...gaps] } as ArchPrimitive
  })
  return { ...plan, primitives }
}

/** A drivable route's centre line and half width, for keeping its lane clear of supports. */
export interface RouteLane { readonly points: readonly V3[]; readonly halfWidth: number }

export function routeLanes(plan: SpaceBasePlan): RouteLane[] {
  return routesOf(plan).map(r => ({ points: r.points, halfWidth: r.halfWidth }))
}

/**
 * True when a support of radius r at (x, z), holding up something whose underside is at topY,
 * would stand in another route's lane: the route passes within reach of it, lower than what the
 * support holds up. A skybridge pylon in a ramp it crosses stopped every vehicle (#542).
 */
export function standsInLane(lanes: readonly RouteLane[], x: number, z: number, r: number, topY: number): boolean {
  for (const lane of lanes) {
    // Judge each lane by its nearest point: directly over a ramp's own support that is the ramp
    // itself, above the support, so a route never clears away its own supports.
    const reach = lane.halfWidth + r + 0.3
    let best = Infinity, at = 0
    lane.points.forEach((q, i) => {
      const d = Math.hypot(q[0] - x, q[2] - z)
      if (d < best) { best = d; at = i }
    })
    if (best >= reach) continue
    if (lane.points[at][1] < topY - 0.5) return true
    // A route that winds back beneath itself (a spiral's lower turn under its upper one): any other
    // stretch of it, more than a lane's width along from the nearest point, counts as another route.
    for (let i = 0; i < lane.points.length; i++) {
      const q = lane.points[i]
      if (Math.abs(i - at) > 2 * reach + 2 && q[1] < topY - 0.5 && Math.hypot(q[0] - x, q[2] - z) < reach) return true
    }
  }
  return false
}
