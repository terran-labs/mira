/**
 * Where a space base actually stands (#542, #1200).
 *
 * A base used to be one solid disc as wide as itself to everything that asked. A fitted base knows
 * its own plan. This lists the ground it really occupies, as world-space discs: decks, domes, rooms,
 * spires, the plinth, and each road as a string of discs along its centreline. Everything between
 * them is open ground.
 *
 * Scenery and bots read this. Passes that shape the heightfield (caves, cliffs, landforms) keep the
 * full disc, so no terrain moves.
 */
import type { ArchPrimitive } from './grammar'
import type { SpaceBasePlacement } from './spaceBaseLayout'
import { skybridgeCenterline } from './roadRibbon'

export interface BaseDisc { readonly x: number; readonly z: number; readonly r: number }

type Point = readonly [number, number, number]

/** Clear run kept beyond the foot of a ground ramp, so nothing is planted where a vehicle leaves it. */
const RUN_OUT = 26
/** Ground beyond an arrival pad's edge that stays open to bots, m: room for one to come alongside. */
const PAD_YARD = 4
/** Ground round each other arrival place that stays open to bots, m. Nothing stands nearer: siteFootprint.ts keeps 5.5. */
const SPOT_YARD = 5
/** How far past an unfitted base's footprint bots keep, m. */
const STATION_CLEAR = 6

const cache = new WeakMap<SpaceBasePlacement, readonly BaseDisc[]>()
const solids = new WeakMap<SpaceBasePlacement, readonly BaseDisc[]>()

function outerRadius(base: SpaceBasePlacement): number {
  return Math.max(base.gradeRadius ?? 0, base.footprintRadius, base.plinthRadius)
}

/** The radius a part stands on, or undefined for the roads, which are laid out along their lines below. */
function solid(p: ArchPrimitive): number | undefined {
  switch (p.kind) {
    case 'deck':
    case 'dome':
    case 'onion-dome':
    case 'girih-rosette':
    case 'oasis-pool': return p.radius
    case 'minaret':
    case 'spire': return p.baseRadius * 1.5 + Math.hypot((p as { leanX?: number }).leanX ?? 0, (p as { leanZ?: number }).leanZ ?? 0)
    // Their feet only, as siteFootprint.ts has them: at a vehicle's height a blade has leaned about a metre.
    case 'shard': return p.width * 0.5
    case 'sail': return p.mastRadius * 2
    // The skirt is buried in the slope below the deck. Nothing may grow up through it.
    case 'plinth': return p.bottomRadius
    case 'room': return Math.hypot(p.length * 0.5, p.halfWidth + p.wallThickness)
    case 'arch': return p.halfSpan + p.thickness + Math.abs(p.sweep)
    case 'ogee-arch': return p.halfSpan + p.frameWidth + p.depth * 0.5
    case 'ramp':
    case 'overpass':
    case 'skybridge':
    case 'avenue': return undefined
    // A new kind of part does not compile until it is listed: unlisted, it would be open ground to bots.
    default: { const unlisted: never = p; return unlisted }
  }
}

/**
 * The ground a base occupies, in world coordinates. A base placed without a fitted plan (the
 * older overlook stations) reports one disc.
 */
export function spaceBaseDiscs(base: SpaceBasePlacement): readonly BaseDisc[] {
  const known = cache.get(base)
  if (known) return known
  const plan = base.plan
  if (!plan) {
    const whole = [{ x: base.x, z: base.z, r: outerRadius(base) }]
    cache.set(base, whole)
    // Its graded ground runs out past the ramps and is open to drive on.
    solids.set(base, [{ x: base.x, z: base.z, r: base.footprintRadius + STATION_CLEAR }])
    return whole
  }
  const c = Math.cos(base.yaw), s = Math.sin(base.yaw)
  const discs: BaseDisc[] = [], hard: BaseDisc[] = []
  // `open`: ground kept clear that a vehicle may still stand on.
  const add = (lx: number, lz: number, r: number, open = false) => {
    const disc = { x: base.x + lx * c + lz * s, z: base.z - lx * s + lz * c, r }
    discs.push(disc)
    if (!open) hard.push(disc)
  }
  const ribbon = (points: readonly Point[], halfWidth: number, closed: boolean, open = false) => {
    const r = halfWidth + 2
    const step = halfWidth * 1.4
    const count = points.length - (closed ? 0 : 1)
    for (let i = 0; i < count; i++) {
      const a = points[i], b = points[(i + 1) % points.length]
      const length = Math.hypot(b[0] - a[0], b[2] - a[2])
      const n = Math.max(1, Math.ceil(length / step))
      for (let k = 0; k < n; k++) {
        const t = k / n
        add(a[0] + (b[0] - a[0]) * t, a[2] + (b[2] - a[2]) * t, r, open)
      }
    }
    const last = points[closed ? 0 : points.length - 1]
    add(last[0], last[2], r, open)
  }
  for (const p of plan.primitives) {
    const r = solid(p)
    if (r !== undefined && 'x' in p && 'z' in p) { add(p.x, p.z, r); continue }
    if (p.kind === 'skybridge') { ribbon(skybridgeCenterline(p.from, p.to, p.halfWidth), p.halfWidth, false); continue }
    if (p.kind !== 'ramp' && p.kind !== 'overpass' && p.kind !== 'avenue') continue
    if (p.points.length < 2) continue
    ribbon(p.points, p.halfWidth, p.kind === 'overpass' && !!p.closed, p.kind === 'avenue')
    if (p.kind !== 'ramp' || p.openTip) continue
    const [toe, uphill] = p.points
    if (!p.groundEntry && !p.terrainSeated && toe[1] > 1.5) continue
    const dx = toe[0] - uphill[0], dz = toe[2] - uphill[2]
    const length = Math.hypot(dx, dz) || 1
    for (let d = p.halfWidth; d <= RUN_OUT; d += p.halfWidth) {
      add(toe[0] + dx / length * d, toe[2] + dz / length * d, p.halfWidth + 2, true)
    }
  }
  if (plan.arrivalDisc) add(plan.arrivalDisc.x, plan.arrivalDisc.z, plan.arrivalDisc.radius + 4, true)
  cache.set(base, discs)
  // A raised deck or road may reach over the edge of the arrival pad, and a plinth's buried skirt under the
  // places beside it where later players arrive (#1200): the ground there is open.
  const pad = discs.at(-1)!
  const open = !plan.arrivalDisc ? [] : [
    { x: pad.x, z: pad.z, r: plan.arrivalDisc.radius + PAD_YARD },
    ...(base.featured?.spots ?? []).map(spot => ({ x: spot.x, z: spot.z, r: SPOT_YARD })),
  ]
  solids.set(base, hard.flatMap(d => {
    const r = open.reduce((least, o) => Math.min(least, Math.hypot(d.x - o.x, d.z - o.z) - o.r), d.r)
    return r > 1 ? [{ x: d.x, z: d.z, r }] : []
  }))
  return discs
}

/**
 * What a bot on wheels may not drive through: the same ground without the arrival places, the avenues
 * and the clear run beyond each ramp. A player parked in a base's yard can then be reached. Taking the
 * whole base for one solid disc, every bot drove to the nearest spot outside it, which was often
 * through the player.
 */
export function spaceBaseSolids(base: SpaceBasePlacement): readonly BaseDisc[] {
  spaceBaseDiscs(base)
  return solids.get(base)!
}

/**
 * A test for one world's bases: true where a thing of the given margin would touch a base.
 * The whole-base disc is the broad phase, so points far from every base cost one distance each.
 */
export function spaceBaseBlocker(
  bases: readonly SpaceBasePlacement[] | undefined, wrap: (d: number) => number = d => d,
): (x: number, z: number, margin: number) => boolean {
  const sites = (bases ?? []).map(base => ({ base, reach: outerRadius(base), discs: spaceBaseDiscs(base) }))
  if (!sites.length) return () => false
  return (x, z, margin) => {
    for (const { base, reach, discs } of sites) {
      const bx = wrap(x - base.x), bz = wrap(z - base.z)
      const far = reach + margin
      if (bx * bx + bz * bz > far * far) continue
      for (const d of discs) {
        const dx = wrap(x - d.x), dz = wrap(z - d.z), r = d.r + margin
        if (dx * dx + dz * dz < r * r) return true
      }
    }
    return false
  }
}
