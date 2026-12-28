/**
 * Where a space base actually stands (#542, #1200).
 *
 * A base used to be one solid disc as wide as itself to everything that asked. A fitted base knows
 * its own plan. This lists the ground it really occupies, as world-space discs: decks, domes, rooms,
 * spires, the plinth, and each road as a string of discs along its centreline. Everything between
 * them is open ground.
 *
 * Scenery, bots and animals read this, and caves beside the largest districts (`clearOfBase`). Passes that shape the
 * heightfield (caves elsewhere, cliffs, landforms) keep the full disc, so no terrain moves.
 */
import type { ArchPrimitive, SpaceBasePlan } from './grammar'
import type { SpaceBasePlacement } from './spaceBaseLayout'
import { columnEvery, skybridgeCenterline } from './roadRibbon'
import { wrapDelta } from '../../../shared/wrap'

/** `top` is the world height (m) of what stands on it. `road`: the height of the road it is a piece of. */
export interface BaseDisc { readonly x: number; readonly z: number; readonly r: number; readonly top: number; readonly road?: number }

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
const steerSolids = new WeakMap<SpaceBasePlacement, readonly BaseDisc[]>()

function outerRadius(base: SpaceBasePlacement): number {
  return Math.max(base.gradeRadius ?? 0, base.footprintRadius, base.plinthRadius)
}

/** All the ground a base has shaped, as discs: round the base, and round its landing where that stands apart (#1251). Nothing later may dig there. */
export function shapedGround(base: SpaceBasePlacement): readonly Pick<BaseDisc, 'x' | 'z' | 'r'>[] {
  const own = { x: base.x, z: base.z, r: outerRadius(base) }, apart = base.featured?.terrace
  return apart ? [own, apart] : [own]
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
    // Foot plus lean and kite depth at vehicle height (~3.2 m) so bots never clip the blade face (#1200).
    case 'shard': {
      const leanAtCar = Math.hypot(p.leanX, p.leanZ) * Math.min(1, 3.2 / Math.max(1, p.height))
      return Math.max(p.width * 0.5, p.depth * 0.62) + leanAtCar
    }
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
 * How wide a foot or a column is to a driver, at least (m). A bot reads the ground every 4 m, and a smaller
 * circle can lie between four of its samples unseen.
 */
const FOOT = 3

/** The two feet of a part that is driven through, as [x, z, r], or nothing for one that is not. */
function feet(p: ArchPrimitive): readonly (readonly [number, number, number])[] | undefined {
  if (p.kind !== 'arch' && p.kind !== 'ogee-arch') return undefined
  const [out, r] = p.kind === 'arch'
    ? [p.halfSpan + p.thickness * 0.5, p.thickness + 1]
    : [p.halfSpan + p.frameWidth * 0.5, Math.hypot(p.frameWidth, p.depth) * 0.5 + 1]
  return [-out, out].map(at => [p.x + at * Math.cos(p.yaw), p.z - at * Math.sin(p.yaw), Math.max(FOOT, r)])
}

/**
 * What a part holds out over ground it does not stand on, in slices by height: [x, z, r, how high the slice ends].
 * Wheels pass under it, and a jet does not (#1208): the tip of a tall blade is 16 m from its foot.
 */
function overhang(p: ArchPrimitive): readonly (readonly [number, number, number, number])[] {
  if (p.kind === 'shard') {
    const lean = Math.hypot(p.leanX, p.leanZ), n = Math.ceil(lean / 6)
    return Array.from({ length: n }, (_, i) => {
      const middle = (i + 0.5) / n
      return [p.x + p.leanX * middle, p.z + p.leanZ * middle, (p.width + lean / n) * 0.5, p.y + p.height * (i + 1) / n]
    })
  }
  if (p.kind === 'sail') {
    // The cloth, as sail.ts hangs it: widest at its foot, on a mast that rakes the same way.
    const n = 4, dx = Math.cos(p.heading), dz = Math.sin(p.heading), high = (t: number) => p.foot + (p.height - p.foot) * t
    const rake = (t: number) => p.rake * (high(t) / p.height) ** 2
    return Array.from({ length: n }, (_, i) => {
      const from = rake(i / n), to = rake((i + 1) / n) + p.reach * (0.05 + 0.95 * (1 - i / n) ** 0.72), middle = (from + to) * 0.5
      return [p.x + dx * middle, p.z + dz * middle, Math.hypot((to - from) * 0.5, p.belly), p.y + high((i + 1) / n) + (i ? 0 : p.reach * 0.14)]
    })
  }
  // An arch is open to wheels between its feet, and all of a piece to a jet.
  if (p.kind === 'arch' || p.kind === 'ogee-arch') return [[p.x, p.z, solid(p)!, top(p)]]
  // An onion dome swells past its drum, ribs and all, and is back inside it by half its height (meshBuilder.ts).
  if (p.kind === 'onion-dome') return [[p.x, p.z, p.radius * ((p.swell ?? 1.18) + 0.05), p.y + p.drumHeight + p.domeHeight * 0.5]]
  return []
}

/** How high a part reaches above its base's own ground (m), with whatever its planet grows on a garden dome. */
function top(p: ArchPrimitive): number {
  switch (p.kind) {
    case 'dome': return p.y + p.radius * (p.biosphere ? 2.6 : 1.2)
    // The lit tips of finials and spires stand a little past the height their plan gives (meshBuilder.ts).
    case 'onion-dome': return p.y + p.drumHeight + p.domeHeight + Math.max(2.6, p.finialHeight ?? p.radius * 0.52) * 1.06
    // A minaret wears a small onion dome on its full height.
    case 'minaret': return p.y + p.height + 0.75 + p.baseRadius * 1.56 + Math.max(2.6, p.finialHeight ?? p.height * 0.16) * 1.06
    case 'spire': return p.y + p.height * 1.02
    case 'shard':
    case 'sail': return p.y + p.height
    case 'arch':
    case 'ogee-arch': return p.y + p.height * 1.25
    case 'room': return p.y + p.ceilingHeight + 4
    case 'ramp':
    case 'overpass':
    case 'avenue': return Math.max(...p.points.map(q => q[1])) + 2
    case 'skybridge': return Math.max(p.from[1], p.to[1]) + 2
    case 'plinth':
    case 'deck':
    case 'girih-rosette':
    case 'oasis-pool': return p.y + 3
    default: { const unlisted: never = p; return unlisted }
  }
}

/** The tallest of the older overlook stations, which carry no plan (m). */
const STATION_TOP = 72
const tops = new WeakMap<SpaceBasePlan, number>()

/** The height (m) a flying vehicle has to clear a base by. */
export function spaceBaseTop({ y, plan }: Pick<SpaceBasePlacement, 'y' | 'plan'>): number {
  if (!plan) return y + STATION_TOP
  let high = tops.get(plan)
  if (high === undefined) tops.set(plan, high = Math.max(...plan.primitives.map(top)) + 0.5)
  return y + high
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
    const high = base.y + STATION_TOP, whole = [{ x: base.x, z: base.z, r: outerRadius(base), top: high }]
    cache.set(base, whole)
    // Its graded ground runs out past the ramps and is open to drive on.
    solids.set(base, [{ x: base.x, z: base.z, r: base.footprintRadius + STATION_CLEAR, top: high }])
    steerSolids.set(base, [{ x: base.x, z: base.z, r: base.footprintRadius, top: high }])
    return whole
  }
  const c = Math.cos(base.yaw), s = Math.sin(base.yaw)
  const discs: BaseDisc[] = [], hard: BaseDisc[] = [], hardSteer: BaseDisc[] = []
  // `high`: how far what stands there reaches above the base's own ground. `open`: ground kept clear that a vehicle may still stand on.
  const add = (lx: number, lz: number, r: number, high: number, open = false, steerR = r, road?: number) => {
    const disc = { x: base.x + lx * c + lz * s, z: base.z - lx * s + lz * c, r, top: base.y + high, ...(road === undefined ? {} : { road: base.y + road }) }
    discs.push(disc)
    if (!open) {
      hard.push(disc)
      hardSteer.push(steerR === r ? disc : { ...disc, r: steerR })
    }
  }
  // Something that stands inside ground already listed above, for what drives under or through the rest of it.
  const stands = (lx: number, lz: number, r: number, high: number) => {
    const disc = { x: base.x + lx * c + lz * s, z: base.z - lx * s + lz * c, r, top: base.y + high }
    hard.push(disc); hardSteer.push(disc)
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
        add(a[0] + (b[0] - a[0]) * t, a[2] + (b[2] - a[2]) * t, r, Math.max(a[1], b[1]) + 2, open, halfWidth, a[1] + (b[1] - a[1]) * t)
      }
    }
    const last = points[closed ? 0 : points.length - 1]
    add(last[0], last[2], r, last[1] + 2, open, halfWidth, last[1])
  }
  for (const p of plan.primitives) {
    const r = solid(p)
    if (r !== undefined && 'x' in p && 'z' in p) {
      const on = feet(p)
      add(p.x, p.z, r, top(p), on !== undefined)
      on?.forEach(([x, z, wide]) => stands(x, z, wide, top(p)))
      continue
    }
    if (p.kind !== 'skybridge' && p.kind !== 'ramp' && p.kind !== 'overpass' && p.kind !== 'avenue') continue
    const points = p.kind === 'skybridge' ? skybridgeCenterline(p.from, p.to, p.halfWidth) : p.points
    if (points.length < 2) continue
    const closed = p.kind === 'overpass' && !!p.closed
    ribbon(points, p.halfWidth, closed, p.kind === 'avenue')
    // Its columns, where meshBuilder.ts first tries to stand them, for whoever finds the road high enough to drive under.
    if (p.kind !== 'avenue') for (let every = columnEvery(p, points.length), i = every; every > 0 && i < points.length - (closed ? 0 : 1); i += every) stands(points[i][0], points[i][2], FOOT, points[i][1])
    if (p.kind !== 'ramp' || p.openTip) continue
    const [toe, uphill] = p.points
    if (!p.groundEntry && !p.terrainSeated && toe[1] > 1.5) continue
    const dx = toe[0] - uphill[0], dz = toe[2] - uphill[2]
    const length = Math.hypot(dx, dz) || 1
    for (let d = p.halfWidth; d <= RUN_OUT; d += p.halfWidth) {
      add(toe[0] + dx / length * d, toe[2] + dz / length * d, p.halfWidth + 2, 0, true)
    }
  }
  if (plan.arrivalDisc) add(plan.arrivalDisc.x, plan.arrivalDisc.z, plan.arrivalDisc.radius + 4, 0, true)
  cache.set(base, discs)
  // A raised deck or road may reach over the edge of the arrival pad, and a plinth's buried skirt under the
  // places beside it where later players arrive (#1200): the ground there is open.
  const pad = discs.at(-1)!
  const open = !plan.arrivalDisc ? [] : [
    { x: pad.x, z: pad.z, r: plan.arrivalDisc.radius + PAD_YARD },
    ...(base.featured?.spots ?? []).map(spot => ({ x: spot.x, z: spot.z, r: SPOT_YARD })),
  ]
  const trimOpen = (list: readonly BaseDisc[]) => list.flatMap(d => {
    const r = open.reduce((least, o) => Math.min(least, Math.hypot(d.x - o.x, d.z - o.z) - o.r), d.r)
    return r > 1 ? [{ ...d, r }] : []
  })
  solids.set(base, trimOpen(hard))
  steerSolids.set(base, trimOpen(hardSteer))
  return discs
}

const bare = new WeakMap<SpaceBasePlacement, readonly Pick<BaseDisc, 'x' | 'z' | 'r'>[]>()

/**
 * Where no grass, flower or boulder stands: every part of a base and a step round it, the ground levelled for its landing,
 * and each place beside that where somebody arrives. Between them the country grows as it does anywhere else: a district is
 * 400 m from its middle to its edge, and one bare circle that wide was a desert with towers in it (#542).
 */
export function spaceBaseBare(base: SpaceBasePlacement): readonly Pick<BaseDisc, 'x' | 'z' | 'r'>[] {
  let known = bare.get(base)
  if (!known) {
    const { terrace, spots = [] } = base.featured ?? {}
    known = [
      ...spaceBaseDiscs(base).map(d => ({ x: d.x, z: d.z, r: d.r + 4 })),
      ...terrace ? [terrace] : [],
      ...spots.map(spot => ({ x: spot.x, z: spot.z, r: SPOT_YARD + 3 })),
    ]
    bare.set(base, known)
  }
  return known
}

/**
 * Where no other road may run, for one that shapes the ground `reach` metres either side of its middle: every part of the
 * base, its landing, and the places beside it. Between them a district is open country, some of it crossed by the planet's roads.
 */
export function spaceBaseRoadClear(base: SpaceBasePlacement, reach: number): { x: number; z: number; r: number }[] {
  const { featured } = base
  return [
    ...spaceBaseDiscs(base).map(d => ({ x: d.x, z: d.z, r: d.r + reach + 14 })),
    ...featured ? [{ x: featured.x, z: featured.z, r: 32 + reach }, ...featured.spots.map(p => ({ x: p.x, z: p.z, r: 28 + reach }))] : [],
  ]
}

const kept = new WeakMap<SpaceBasePlacement, { reach: number; discs: readonly Pick<BaseDisc, 'x' | 'z' | 'r'>[] }>()
function caveGroundOf(base: SpaceBasePlacement, size: number): { reach: number; discs: readonly Pick<BaseDisc, 'x' | 'z' | 'r'>[] } {
  let known = kept.get(base)
  if (!known) {
    const discs = base.caveGround ? [...spaceBaseBare(base), ...base.caveGround] : shapedGround(base)
    known = { discs, reach: Math.max(...discs.map(d => Math.hypot(wrapDelta(d.x, base.x, size), wrapDelta(d.z, base.z, size)) + d.r)) }
    kept.set(base, known)
  }
  return known
}

/** The ground `clearOfBase` keeps caves off, for a search that asks about thousands of points and gathers its discs first. */
export function caveKeepOut(base: SpaceBasePlacement, size: number): readonly Pick<BaseDisc, 'x' | 'z' | 'r'>[] { return caveGroundOf(base, size).discs }

/**
 * Whether a cave may open at (x, z), `margin` metres or more from a base, on a world `size` metres round. The wider search
 * for room put a district 400 m from middle to edge where there had been a base of 80 m, and most of that circle is hillside
 * nobody touched: kept off all of it, the caves were gone (28 December 2026: 640 on 104 worlds, 650 before). There they keep
 * off its parts and the ground it moved. Every other base keeps the circle it always had, or its caves would move too.
 */
export function clearOfBase(base: SpaceBasePlacement, x: number, z: number, margin: number, size: number): boolean {
  const known = caveGroundOf(base, size)
  const away = (cx: number, cz: number, r: number) => wrapDelta(x, cx, size) ** 2 + wrapDelta(z, cz, size) ** 2 >= r * r
  return away(base.x, base.z, known.reach + margin) || known.discs.every(d => away(d.x, d.z, d.r + margin))
}

const overhead = new WeakMap<SpaceBasePlacement, readonly BaseDisc[]>()

/** What a base holds out over open ground, for aircraft to clear along with `spaceBaseSolids`. */
export function spaceBaseOverhangs(base: SpaceBasePlacement): readonly BaseDisc[] {
  let known = overhead.get(base)
  if (!known) {
    const c = Math.cos(base.yaw), s = Math.sin(base.yaw)
    known = (base.plan?.primitives ?? []).flatMap(p => overhang(p).map(([lx, lz, r, high]) =>
      ({ x: base.x + lx * c + lz * s, z: base.z - lx * s + lz * c, r, top: base.y + high })))
    overhead.set(base, known)
  }
  return known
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
 * Physical ground-level solid discs for close-range local steering (`SolidAvoidBuffer`, which adds
 * the vehicle's own half-width margin). Mirrors `chimeObstacles(..., 'steer')` by omitting the extra
 * coarse-grid ribbon padding so bots clear columns, decks and ramps without pinching narrow yards (#1200).
 */
export function spaceBaseSteerSolids(base: SpaceBasePlacement): readonly BaseDisc[] {
  spaceBaseDiscs(base)
  return steerSolids.get(base)!
}
