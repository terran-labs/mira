/**
 * Where Alpine's mountain goats live and what they do all day (#820). The owner, 23 December 2026:
 * "Please also add mountain goats that scurry around the shelves as you build them as well."
 *
 * A world holds a few bands of four (a nanny, her kid, a yearling and a billy), far enough apart
 * that a player meets one band at a time. Each band's round comes from the shared planner
 * (`creatures/plan.ts`) and the room clock, so every player sees the same goat on the same ledge.
 *
 * They live high (owner, 24 December 2026: "The whole point of mountain goats is that they scurry
 * around way up on the mountains"). Height comes first: ground above the tree limit, then the
 * highest there is, and never below a fifth of the way up, so a world short of high ground has
 * fewer bands and none in a valley. At one height a drivable granite shelf
 * (`TerrainData.graniteShelves`) or bench (`benchPatches`) beats one only a goat can get to, and
 * either beats a natural bench in the rock. Reserve one round for a wide shelf if the band can get
 * there and back. A band walks a narrow ledge in single file, and stands or lies at the outer edge.
 * Where a way a goat can bound up joins two benches (`benchLinks`), the band lives on both and goes up and down
 * between them. A grassy alp is a bench too, and nobody's home.
 *
 * They never show fear (owner, 18 December 2026). They scurry because they like to, and walk off a
 * vehicle's line in their own time.
 *
 * Homes are chosen with integer hashing and + - * / sqrt only, like the plan itself, from the
 * seed and the generated ground: nothing a player's own graphics settings change is read here.
 */
import { GOATS_PER_BAND, GOAT_BANDS_MAX } from '../../../../shared/creatureEvents'
import { wrapCoord, wrapDelta } from '../../../../shared/wrap'
import { drain, type SliceStep } from '../../../core/sliced'
import { planCreatureSteps, type CreatureActivity, type CreatureGroup, type CreaturePlan, type CreatureWorld, type GaitSpec, type GroupSpec, type SpeciesSpec } from '../plan'
import { ALPINE_CROWN_RADIUS } from '../../terrain/alpineCanopy'
import { SPECIES, TREE_STRIDE, plannedTrees } from '../../terrain/forest'
import { REDWOOD_CROWN_RADIUS } from '../../terrain/forestKinds'
import { freshwaterLakesOf } from '../../terrain/forestLayout'
import { ZONE_BANDS } from '../../terrain/elevationZones'
import type { BenchLink } from '../../terrain/alpineGeo/benchPatches'
import type { TerrainData } from '../../terrain/generate'
import { hash2, subSeed } from '../../terrain/noise'
import { ROAD_FLAT_HALF } from '../../terrain/roadConstants'
import type { HeightSampler } from '../../terrain/sampler'

// The pivots sit inside a barrel as deep as the legs are long. The bones have more slack in them
// than a deer's, for one foot up on a step and another below it.
const fore = { hipX: .29, hipY: .7, upper: .27, lower: .26, cannon: .2, ankle: .06, footX: .3, fore: true }
const hind = { hipX: -.35, hipY: .71, upper: .27, lower: .27, cannon: .21, ankle: .06, footX: -.375, fore: false }
const legs = [
  { ...fore, hipZ: .085, footZ: .145 }, { ...fore, hipZ: -.085, footZ: -.145 },
  { ...hind, hipZ: .09, footZ: .15 }, { ...hind, hipZ: -.09, footZ: -.15 },
]

/** A bound: fore feet, then hind, then all four off the rock for a fifth of the stride. */
const bound: GaitSpec = {
  phases: [0, .07, .42, .47], duty: .34, stride: 1.3, speed: 3.2, lift: .15, bob: .13, bobRate: 1, rock: .15,
  ramp: .5, bound: { at: .81, span: .19, surge: .35 },
}

export const MOUNTAIN_GOAT: SpeciesSpec = {
  legs,
  radius: .64,
  // Lateral sequence walk, short and deliberate, with three feet down more often than not.
  walk: { phases: [.75, .25, .5, 0], duty: .67, stride: .62, speed: .8, lift: .1, bob: .008, bobRate: 2, rock: 0, ramp: .7 },
  fast: bound,
  turnRadius: .8,
  hurryOver: 4,
  tilt: { pitch: .8, roll: .4 },
}

/**
 * A kid keeps up on legs half as long, so it goes everywhere at a spring. Its hooves go no higher than in the others'
 * bound: so quick a foreleg, carried higher, folds up close under the shoulder and whips round there in a frame or two.
 */
const spring: GaitSpec = { ...bound, stride: 1.5, speed: 5, bob: .22, rock: .2, ramp: .3 }
export const GOAT_KID: SpeciesSpec = { ...MOUNTAIN_GOAT, fast: spring, turnRadius: .7, hurryOver: 2 }

/** The leader's own order of march: nanny, kid at her heel, yearling, then the billy in no hurry. */
export const GOAT_MEMBERS: GroupSpec['members'] = [
  { species: MOUNTAIN_GOAT, scale: .86, lag: 0, side: 0 },
  { species: GOAT_KID, scale: .5, lag: .8, side: .8 },
  { species: MOUNTAIN_GOAT, scale: .7, lag: 2, side: 1.35 },
  { species: MOUNTAIN_GOAT, scale: 1, lag: 3.8, side: 2.2 },
]

/** On a ledge nobody stands beside anybody: each stops behind the one it followed. */
const IN_FILE: GroupSpec['members'] = GOAT_MEMBERS.map(member => ({ ...member, side: 0 }))
/** On the heights they mostly stand and look out, or lie up. There is a tuft to crop here and there. */
const ON_ROCK: readonly CreatureActivity[] = ['look', 'rest', 'look', 'graze', 'rest', 'look']

/**
 * The steepest ground a goat walks, rise over run: about 41 degrees. Straight up anything steeper,
 * a bound reaches so far down the hill for its hind feet that the belly meets the rock.
 */
export const GOAT_MAX_SLOPE = .86
/** The steepest they stop on, about 29 degrees: a goat finds a level perch, and has room to turn round there. */
export const PERCH_SLOPE = .55
/** Least distance between two bands' homes, metres. Shelves are cut near one another, and most should have goats. */
export const GOAT_SPACING = 300
/** A band with only a natural bench to live on keeps this many times further from the others. */
const BENCH_SPACING = 1.4
/** The lowest ground a goat ever sets foot on, as a share of the summit's height. */
export const GOAT_LOWEST = .2
/** The widest a band's home is, metres from its middle. */
const GOAT_HOME_MAX = 44
/** The furthest from one stop to the next, metres: on two benches as far as their home is wide, or the way between would be too long to use. */
const REACH = 26
/** The shortest round worth living on, metres. On less than this a goat only shuffles about. */
const LEAST_ROUND = 28
/** How near both ends of a way between two benches must be for a band to live on the pair, metres. */
const HOP_REACH = 36
/** How far round either end of it they like to stop, metres. */
const HOP_FOOT = 12
/** Homes keep this far from an arrival pad, metres. */
const PAD_CLEAR = 60

/**
 * What the goats need of a granite shelf: the middle of its floor and its length, and the carved
 * line it was cut along as [x, z, floor height, half width] per point, floor first and then the
 * way up to it from `approachStart`. This is the shape `GraniteShelf` (terrain/alpineGeo/shelves.ts)
 * already has, so a world that carves shelves needs to hand over nothing else.
 */
export interface GoatLedge {
  readonly x: number
  readonly z: number
  readonly length: number
  readonly path: ArrayLike<number>
  readonly approachStart: number
}

export function goatLedgesOf(data: TerrainData): readonly GoatLedge[] {
  return (data as TerrainData & { graniteShelves?: readonly GoatLedge[] }).graniteShelves ?? []
}

/** The narrow ledges on the steep rock (#928): too high for any vehicle, and just wide enough for a band. */
export function highLedgesOf(data: TerrainData): readonly GoatLedge[] {
  return (data as TerrainData & { goatLedges?: readonly GoatLedge[] }).goatLedges ?? []
}

/** The ways up and down between two level treads that a goat takes at a bound, where neither tread is a meadow (#820). */
export function goatHopsOf(data: TerrainData): readonly BenchLink[] {
  const { benchPatches: benches = [], benchLinks = [] } = data
  return benchLinks.filter(link => link.bound && !benches[link.a].alp && !benches[link.b].alp)
}

export interface GoatTuning {
  /** Bands wanted, share of longer moves made at a bound, and a scale on how long they stand. */
  bands: number
  scurry: number
  linger: number
  /** The pace of a step aside at unit scale, m/s. */
  pace: number
}

export interface GoatBands {
  plan: CreaturePlan
  /** Each planned band's home, in the plan's group order. */
  homes: readonly GroupSpec['home'][]
  /**
   * The furthest each band may be drawn from, metres. One set of bodies stands in for whichever
   * band is nearest the eye, so none may be in sight from where another is nearer.
   */
  sight: readonly number[]
}

/** Eight ways round a point. */
const ROUND = [[1, 0], [.7, .7], [0, 1], [-.7, .7], [-1, 0], [-.7, -.7], [0, -1], [.7, -.7]] as const
interface Spot {
  x: number; z: number; score: number; order: number; ledge?: GoatLedge
  /** Room for one goat abreast, and whether the world made it for them rather than the rock happening to be level. */
  narrow: boolean; made: boolean
  /** Whether a way a goat can bound up joins it to another bench. */
  two: boolean
}
type Clear = (x: number, z: number, radius: number) => boolean

/** Whether a band has somewhere to go: three stops or more, and a fair walk round them for every goat. */
const roams = (band: CreatureGroup) => band.stops.length >= 3 && band.members.length === GOATS_PER_BAND
  && band.members.every(member => member.legs.reduce((sum, leg) => sum + leg.path.length, 0) >= LEAST_ROUND)

const clamp01 = (x: number) => x < 0 ? 0 : x > 1 ? 1 : x

/** How far round its stem a tree has boughs, metres at unit scale: none for a bush, a fallen log or a stump. */
export function crownOf(species: number): number {
  if (species === SPECIES.bush || species === SPECIES.redwoodLog || species === SPECIES.redwoodStump) return 0
  return species === SPECIES.redwood ? REDWOOD_CROWN_RADIUS : ALPINE_CROWN_RADIUS
}

/** Plan every band this world holds. Pure: the same world and tuning give the same bands. */
export function planGoats(data: TerrainData, sampler: HeightSampler, tuning: GoatTuning, clear?: Clear): GoatBands {
  return drain(goatPlanSteps(data, sampler, tuning, clear))
}

/** `planGoats`, a piece at a time (#866). */
export function* goatPlanSteps(data: TerrainData, sampler: HeightSampler, tuning: GoatTuning, clear?: Clear): Generator<SliceStep, GoatBands> {
  const groups: CreatureGroup[] = [], homes: GroupSpec['home'][] = []
  const wanted = Math.min(GOAT_BANDS_MAX, Math.max(0, Math.round(tuning.bands)))
  if (!(wanted > 0)) return { plan: { groups }, homes, sight: [] }
  const { size } = data, half = size / 2, seed = subSeed(data.seed, 8201)
  const ground = (x: number, z: number) => sampler.heightAt(x, z)
  const { summitHeight } = data.layout, lowest = Math.max(2.2, GOAT_LOWEST * summitHeight)
  const roadAt = (x: number, z: number) => {
    const i = Math.round((wrapCoord(x, size) + half) / data.cell), j = Math.round((wrapCoord(z, size) + half) / data.cell)
    return data.roadDist[j * data.resolution + i]
  }
  const within = (x: number, z: number, at: { x: number; z: number }, r: number) => {
    const dx = wrapDelta(at.x, x, size), dz = wrapDelta(at.z, z, size)
    return dx * dx + dz * dz < r * r
  }
  // Everything built or hollow on the hillside, as discs. Lakes are their own discs with a level.
  const built = [
    ...data.layout.spawns.map(p => ({ x: p.x, z: p.z, r: PAD_CLEAR })),
    ...(data.caverns ?? []).map(c => ({ x: c.centreX, z: c.centreZ, r: c.clearRadius })),
    ...(data.caves ?? []).map(c => ({ x: c.x, z: c.z, r: c.depthBack + c.halfWidth + 6 })),
    ...(data.arches ?? []).map(a => ({ x: a.x, z: a.z, r: a.halfSpan + 2 * a.pierRadius })),
    ...(data.architectures ?? []).map(a => ({ x: a.x, z: a.z, r: a.radius * a.scale })),
    ...(data.spaceBases ?? []).map(b => ({ x: b.x, z: b.z, r: b.footprintRadius })),
    ...(data.monument ? [{ x: data.monument.x, z: data.monument.z, r: data.monument.radius }] : []),
  ]
  const lakes = freshwaterLakesOf(data), trees = plannedTrees(data)

  const hops = goatHopsOf(data)
  /** The ways between benches with both ends by here. */
  const hopsBy = (x: number, z: number) => hops.filter(l => within(x, z, { x: l.ax, z: l.az }, HOP_REACH) && within(x, z, { x: l.bx, z: l.bz }, HOP_REACH))

  /** The ground round one home, asked only of what stands near it. */
  const worldAt = (home: GroupSpec['home'], ledges: readonly GoatLedge[]): CreatureWorld => {
    const near = built.filter(b => within(home.x, home.z, b, b.r + home.radius + 4))
    // A goat's field lifts it straight up over whatever drives at it, wherever it is on its round. So there
    // is open sky over all of that: no bough reaches over it.
    const crowns: { x: number; z: number; r: number }[] = []
    for (let i = 0; i < trees.length; i += TREE_STRIDE) {
      const r = crownOf(trees[i + 4]) * trees[i + 3]
      if (r > 0 && within(home.x, home.z, { x: trees[i], z: trees[i + 2] }, r + home.radius + 4)) crowns.push({ x: trees[i], z: trees[i + 2], r })
    }
    const wet = lakes.filter(l => within(home.x, home.z, l, l.radius + home.radius + 8))
    const shelves = ledges.filter(l => within(home.x, home.z, l, home.radius + l.length))
    const feet = hopsBy(home.x, home.z).flatMap(l => [{ x: l.ax, z: l.az }, { x: l.bx, z: l.bz }])
    return {
      seed: data.seed, ground,
      // Lakes stand at many levels here, so each is kept off by its own shore below.
      water: Number.NEGATIVE_INFINITY,
      clear(x, z, r) {
        const h = ground(x, z)
        if (!(h > lowest) || roadAt(x, z) < ROAD_FLAT_HALF + r) return false
        for (const b of near) if (within(x, z, b, b.r + r)) return false
        for (const t of crowns) if (within(x, z, t, t.r + r)) return false
        for (const l of wet) if (h < l.elevation + 1 && within(x, z, l, l.radius + 4 + r)) return false
        return clear?.(x, z, r) ?? true
      },
      // How poor a perch this is. Nothing beats the edge of a ledge with the valley under it, then the rest of
      // its floor, then its trail, then anywhere that stands out from the slope.
      cover(x, z) {
        const h = ground(x, z)
        let least = h, sum = 0
        for (const [dx, dz] of ROUND) { const y = ground(x + 5 * dx, z + 5 * dz); least = Math.min(least, y); sum += y }
        const edge = clamp01((h - least) / 4), proud = clamp01((h - sum / ROUND.length) / 2)
        let poor = 1 - .35 * edge - .3 * proud
        for (const { path, approachStart } of shelves) for (let k = 0; k < path.length; k += 8) {
          if (within(x, z, { x: path[k], z: path[k + 1] }, path[k + 3])) poor = Math.min(poor, k / 4 < approachStart ? .3 - .3 * edge : .4)
        }
        for (const foot of feet) if (within(x, z, foot, HOP_FOOT)) poor = Math.min(poor, .3 - .3 * edge)
        return poor
      },
    }
  }

  const spots: Spot[] = []
  const shelves = goatLedgesOf(data), high = highLedgesOf(data), ledges = [...shelves, ...high]
  const luck = (k: number, stream: number) => hash2(k, stream, seed) / 4294967296
  const limit = ZONE_BANDS.treeLimit * summitHeight
  const add = (x: number, z: number, bonus: number, ledge?: GoatLedge, narrow = Boolean(ledge)) => {
    const h = ground(x, z)
    if (!(h > lowest)) return
    // Height decides, up to the tree limit. Of two as high, the one somebody on a road below can look up and see.
    const seen = clamp01(1 - (roadAt(x, z) - 40) / 160)
    const two = bonus >= 2 && hopsBy(x, z).length > 0
    spots.push({ x, z, score: 10 * Math.min(1, h / limit) + bonus + seen + (two ? .5 : 0), order: spots.length, ledge, narrow, made: bonus >= 2, two })
  }
  for (let k = 0; k < shelves.length; k++) add(shelves[k].x, shelves[k].z, 3 + .5 * luck(k, 1), shelves[k])
  for (let k = 0; k < high.length; k++) add(high[k].x, high[k].z, 2 + .5 * luck(k, 5), high[k])
  // The floor of a shelf or a ledge is a bench as well, and is in already.
  const carved = (x: number, z: number) => ledges.some(({ path, approachStart }) => {
    for (let k = 0; k < 4 * approachStart; k += 4) if (within(x, z, { x: path[k], z: path[k + 1] }, path[k + 3] + 4)) return true
    return false
  })
  const benches = data.benchPatches ?? []
  for (let k = 0; k < benches.length; k++) {
    const { x, z, alp, drivable, minWidth } = benches[k]
    if (!alp && !carved(x, z)) add(x, z, (drivable ? 3 : 2) + .5 * luck(k, 6), undefined, minWidth < 14)
  }
  // An alp is known by one spot and its size: about that far round the spot, and as high, is meadow.
  const alps = benches.filter(bench => bench.alp)
  // Two connected meadows include the slope between them, even halfway up a tall step.
  const slopes = (data.benchLinks ?? []).flatMap(link => {
    const a = benches[link.a], b = benches[link.b]
    if (!a?.alp || !b?.alp) return []
    return [{
      x: a.x + .5 * wrapDelta(a.x, b.x, size), z: a.z + .5 * wrapDelta(a.z, b.z, size),
      radius: .5 * Math.sqrt(Math.min(a.area, b.area)), lo: Math.min(a.y, b.y) - 3, hi: Math.max(a.y, b.y) + 3,
    }]
  })
  const grassy = (x: number, z: number, h: number) =>
    alps.some(alp => Math.abs(h - alp.y) < 3 && within(x, z, alp, .5 * Math.sqrt(alp.area))) ||
    slopes.some(s => s.lo < h && h < s.hi && within(x, z, s, s.radius))
  // Benches the mountain has of its own, read off the height grid: the best of each patch of eight cells by
  // eight, asked only for room enough for a band, not for a hillside a goat could walk all over.
  yield
  const n = data.resolution, { heights, cell } = data, wide = 8
  const rise = (k: number) => {
    const dx = heights[k + 1] - heights[k - 1], dz = heights[k + n] - heights[k - n]
    return Math.sqrt(dx * dx + dz * dz) / (2 * cell)
  }
  for (let j = 3; j + wide + 3 <= n; j += wide) for (let i = 3; i + wide + 3 <= n; i += wide) {
    if (!(heights[(j + 4) * n + i + 4] > .8 * lowest)) continue
    let best = 0, at = -1
    for (let b = 0; b < wide; b += 2) for (let a = 0; a < wide; a += 2) {
      const k = (j + b) * n + i + a
      if (!(heights[k] > lowest) || rise(k) > .5) continue
      let room = 0
      for (let v = -2; v <= 2; v++) for (let u = -2; u <= 2; u++) if (rise(k + v * n + u) <= GOAT_MAX_SLOPE) room++
      if (room > best) { best = room; at = k }
    }
    if (best < 9) continue
    const x = (at % n) * cell - half, z = Math.floor(at / n) * cell - half
    if (!grassy(x, z, heights[at])) add(x, z, best / 25 + .5 * luck(at, 4))
  }
  spots.sort((a, b) => b.score - a.score || a.order - b.order)
  yield

  const route = (home: GroupSpec['home'], reach: number): Omit<GroupSpec, 'id' | 'members'> => ({
    home, stops: 6, drinks: false, activities: ON_ROCK,
    linger: [7 * tuning.linger, 17 * tuning.linger],
    cell: .75, reach, maxSlope: GOAT_MAX_SLOPE, stands: PERCH_SLOPE, sparse: 1.6, contour: 2.2, hurry: clamp01(tuning.scurry),
  })

  // Best first, each a proper distance from the last. A bench that will not hold a round (cut up by
  // cliffs, or grown over) is passed by; a bounded number of tries keeps loading quick.
  let tries = 0
  for (const spot of spots) {
    if (groups.length >= wanted || tries >= 5 * wanted) break
    if (homes.some(home => within(spot.x, spot.z, home, GOAT_SPACING * (spot.ledge ? 1 : BENCH_SPACING)))) continue
    // A shelf may run right up to a cavern's rim: the walkable ground leaves the cavern out.
    if (built.some(b => within(spot.x, spot.z, b, b.r + (spot.ledge ? 2 : 20)))) continue
    tries++
    const home = { x: spot.x, z: spot.z, radius: spot.two ? GOAT_HOME_MAX : spot.ledge ? Math.min(GOAT_HOME_MAX, Math.max(32, spot.ledge.length / 2 + 14)) : 34 }
    const spec = route(home, spot.two ? GOAT_HOME_MAX : REACH)
    const near = worldAt(home, ledges)
    // One draw of stops may strand somebody where the next would not. A home made for them is worth another two.
    let band: CreatureGroup | undefined
    for (const members of spot.narrow ? [IN_FILE, GOAT_MEMBERS] : [GOAT_MEMBERS]) for (const draw of spot.made ? [0, 100, 200] : [0]) {
      if (band) break
      const drawn = (yield* planCreatureSteps(near, [{ ...spec, id: 40 + groups.length + draw, members }])).groups[0]
      if (roams(drawn)) band = drawn
    }
    if (!band) continue
    band.aside = { pace: tuning.pace }
    groups.push(band)
    homes.push(home)
  }

  // Peak scores alone can fill every slot before the first drivable shelf.
  // Keep the established routes and their seeds until a whole replacement
  // round fits. Try three lookouts on the level part, starting near the trail.
  const above = homes.filter(p => ground(p.x, p.z) > limit).length
  const carvedHome = homes.map(p => ledges.some(l => l.x === p.x && l.z === p.z))
  const floors = shelves.filter(s => s.approachStart > 1 && s.path[2] > lowest)
    .sort((a, b) => b.path[2] - a.path[2])
  shelf: for (const { path, approachStart } of floors) {
    const onFloor = (x: number, z: number, margin: number) => {
      for (let k = 4; k < approachStart * 4; k += 4) {
        const dx = wrapDelta(path[k], path[k - 4], size), dz = wrapDelta(path[k + 1], path[k - 3], size)
        const u = wrapDelta(x, path[k - 4], size), v = wrapDelta(z, path[k - 3], size)
        const t = clamp01((u * dx + v * dz) / (dx * dx + dz * dz || 1))
        const radius = path[k - 1] + (path[k + 3] - path[k - 1]) * t
        if (Math.hypot(u - t * dx, v - t * dz) + margin <= radius) return true
      }
      return false
    }
    if (groups.some(g => g.stops.some(p => onFloor(p.x, p.z, 1)))) break
    for (const [draw, fraction] of [.75, .5, .85].entries()) {
      const at = 4 * Math.floor((approachStart - 1) * fraction)
      const x = path[at], z = path[at + 1], h = ground(x, z)
      if (h <= lowest || built.some(b => within(x, z, b, b.r + 2))) continue
      // Keep the leading bands on their ledges for visitors. Prefer replacing
      // an ordinary bench. A shelf near another band can only belong to it.
      let slot = -1
      for (let i = homes.length - 1; i > 0; i--) {
        if (carvedHome[i] && i !== homes.length - 1) continue
        if (h <= limit && ground(homes[i].x, homes[i].z) > limit && above - 1 < homes.length / 2) continue
        if (homes.some((p, j) => j !== i && within(x, z, p, GOAT_SPACING))) continue
        slot = i
        if (!carvedHome[i]) break
      }
      if (slot < 0) continue
      const home = { x, z, radius: 34 }, near = worldAt(home, ledges)
      const spec = { ...route(home, REACH), id: 40 + slot + 100 * draw, members: GOAT_MEMBERS }
      const band = (yield* planCreatureSteps(near, [spec])).groups[0]
      if (!roams(band) || !band.stops.some(p => !onFloor(p.x, p.z, -1))) continue
      // Allow room for all four at the lookout. The planner has already
      // checked the climb, turns and return for each member of the family.
      if (!band.members.every(m => onFloor(m.x, m.z, 1))) continue
      band.aside = { pace: tuning.pace }
      homes[slot] = home
      groups[slot] = band
      break shelf
    }
  }
  const sight = homes.map(a => homes.reduce((least, b) => a === b ? least
    : Math.min(least, Math.hypot(wrapDelta(a.x, b.x, size), wrapDelta(a.z, b.z, size)) / 2 - GOAT_HOME_MAX), Infinity))
  return { plan: { groups }, homes, sight }
}
