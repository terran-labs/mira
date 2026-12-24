/**
 * Where Alpine's mountain goats live and what they do all day (#820). The owner, 23 December 2026:
 * "Please also add mountain goats that scurry around the shelves as you build them as well."
 *
 * A world holds a few bands of four (a nanny, her kid, a yearling and a billy), far enough apart
 * that a player meets one band at a time. Each band's round comes from the shared planner
 * (`creatures/plan.ts`) and the room clock, so every player sees the same goat on the same ledge.
 *
 * Granite shelves are the home they want: a world that has them (`TerrainData.graniteShelves`)
 * gives its bands to shelves first, and their stops to the shelf floors. Any band left over, and
 * every band in a world without shelves, lives on steep open hillside, where a road runs below if
 * it can, and stops where the slope eases.
 *
 * They never show fear (owner, 18 December 2026). They scurry because they like to, and walk off a
 * vehicle's line in their own time.
 *
 * Homes are chosen with integer hashing and + - * / sqrt only, like the plan itself, from the
 * seed and the generated ground: nothing a player's own graphics settings change is read here.
 */
import { GOATS_PER_BAND, GOAT_BANDS_MAX } from '../../../../shared/creatureEvents'
import { wrapCoord, wrapDelta } from '../../../../shared/wrap'
import { planCreatures, type CreatureGroup, type CreaturePlan, type CreatureWorld, type GaitSpec, type GroupSpec, type SpeciesSpec } from '../plan'
import { freshwaterLakesOf } from '../../terrain/forestLayout'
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

const spring: GaitSpec = { ...bound, stride: 1.5, speed: 5, lift: .2, bob: .22, rock: .2, ramp: .3 }
/** A kid keeps up on legs half as long, so it goes everywhere at a spring. */
export const GOAT_KID: SpeciesSpec = { ...MOUNTAIN_GOAT, fast: spring, turnRadius: .7, hurryOver: 2 }

/** The leader's own order of march: nanny, kid at her heel, yearling, then the billy in no hurry. */
export const GOAT_MEMBERS: GroupSpec['members'] = [
  { species: MOUNTAIN_GOAT, scale: .86, lag: 0, side: 0 },
  { species: GOAT_KID, scale: .5, lag: .8, side: .8 },
  { species: MOUNTAIN_GOAT, scale: .7, lag: 2, side: 1.35 },
  { species: MOUNTAIN_GOAT, scale: 1, lag: 3.8, side: 2.2 },
]

/**
 * The steepest ground a goat walks, rise over run: about 41 degrees. Straight up anything steeper,
 * a bound reaches so far down the hill for its hind feet that the belly meets the rock.
 */
export const GOAT_MAX_SLOPE = .86
/** Least distance between two bands' homes, metres. Shelves are cut near one another, and most should have goats. */
export const GOAT_SPACING = 300
/** A band with only a hillside to live on keeps this many times further from the others. */
const HILLSIDE_SPACING = 1.4
/** The widest a band's home is, metres from its middle. */
const GOAT_HOME_MAX = 44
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

/** The narrow ledges on the steep rock above the shelves (#928): too high for any vehicle, and just wide enough for a band. */
export function highLedgesOf(data: TerrainData): readonly GoatLedge[] {
  return (data as TerrainData & { goatLedges?: readonly GoatLedge[] }).goatLedges ?? []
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

interface Spot { x: number; z: number; score: number; order: number; ledge?: GoatLedge }
type Clear = (x: number, z: number, radius: number) => boolean

const clamp01 = (x: number) => x < 0 ? 0 : x > 1 ? 1 : x

/** Plan every band this world holds. Pure: the same world and tuning give the same bands. */
export function planGoats(data: TerrainData, sampler: HeightSampler, tuning: GoatTuning, clear?: Clear): GoatBands {
  const groups: CreatureGroup[] = [], homes: GroupSpec['home'][] = []
  const wanted = Math.min(GOAT_BANDS_MAX, Math.max(0, Math.round(tuning.bands)))
  if (!(wanted > 0)) return { plan: { groups }, homes, sight: [] }
  const { size } = data, half = size / 2, seed = subSeed(data.seed, 8201)
  const ground = (x: number, z: number) => sampler.heightAt(x, z)
  const slope = (x: number, z: number, e: number) => {
    const gx = (ground(x + e, z) - ground(x - e, z)) / (2 * e), gz = (ground(x, z + e) - ground(x, z - e)) / (2 * e)
    return Math.sqrt(gx * gx + gz * gz)
  }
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
  const lakes = freshwaterLakesOf(data)

  /** The ground round one home, asked only of what stands near it. */
  const worldAt = (home: GroupSpec['home'], ledges: readonly GoatLedge[]): CreatureWorld => {
    const near = built.filter(b => within(home.x, home.z, b, b.r + home.radius + 4))
    const wet = lakes.filter(l => within(home.x, home.z, l, l.radius + home.radius + 8))
    const shelves = ledges.filter(l => within(home.x, home.z, l, home.radius + l.length))
    return {
      seed: data.seed, ground,
      // Lakes stand at many levels here, so each is kept off by its own shore below.
      water: Number.NEGATIVE_INFINITY,
      clear(x, z, r) {
        const h = ground(x, z)
        if (!(h > 2.2) || roadAt(x, z) < ROAD_FLAT_HALF + r) return false
        for (const b of near) if (within(x, z, b, b.r + r)) return false
        for (const l of wet) if (h < l.elevation + 1 && within(x, z, l, l.radius + 4 + r)) return false
        return clear?.(x, z, r) ?? true
      },
      // How poor a perch this is: nothing beats a shelf, then its trail, then an easing of the slope.
      cover(x, z) {
        let poor = Math.min(1, Math.max(.35, .6 + .9 * (slope(x, z, 2) - slope(x, z, 12))))
        for (const { path, approachStart } of shelves) for (let k = 0; k < path.length; k += 8) {
          if (within(x, z, { x: path[k], z: path[k + 1] }, path[k + 3])) poor = Math.min(poor, k / 4 < approachStart ? 0 : .25)
        }
        return poor
      },
    }
  }

  const spots: Spot[] = []
  const shelves = goatLedgesOf(data), high = highLedgesOf(data), ledges = [...shelves, ...high]
  const luck = (k: number, stream: number) => hash2(k, stream, seed) / 4294967296
  const add = (x: number, z: number, score: number, ledge?: GoatLedge) => { spots.push({ x, z, score, order: spots.length, ledge }) }
  // Any shelf comes before any slope, and a drivable one before a ledge high on the rock. Of those, first the
  // ones that somebody on a road can look up and see goats on.
  for (let k = 0; k < shelves.length; k++) add(shelves[k].x, shelves[k].z, 10 + luck(k, 1), shelves[k])
  for (let k = 0; k < high.length; k++) add(high[k].x, high[k].z, 5 + luck(k, 5) + 2 * clamp01(1 - (roadAt(high[k].x, high[k].z) - 40) / 160), high[k])
  const across = Math.max(1, Math.round(size / 32)), step = size / across
  for (let j = 0; j < across; j++) for (let i = 0; i < across; i++) {
    const k = j * across + i
    const x = -half + (i + .25 + .5 * luck(k, 2)) * step, z = -half + (j + .25 + .5 * luck(k, 3)) * step
    const lie = slope(x, z, 12)
    if (lie < .38 || lie > .95 || ground(x, z) < 4) continue
    // Mostly walkable, mostly steep, over a patch the size of a band's round.
    let walkable = 0, steep = 0
    for (let b = -2; b <= 2; b++) for (let a = -2; a <= 2; a++) {
      const px = x + a * 9, pz = z + b * 9, s = slope(px, pz, 3)
      if (s <= GOAT_MAX_SLOPE && (clear?.(px, pz, 1.5) ?? true)) walkable++
      if (s > .38) steep++
    }
    if (walkable < 15 || steep < 13) continue
    // Above a road, where somebody will look up and see them.
    const road = roadAt(x, z)
    add(x, z, walkable / 25 + .8 * steep / 25 + (road > 24 && road < 62 ? .5 : 0) + .5 * luck(k, 4))
  }
  spots.sort((a, b) => b.score - a.score || a.order - b.order)

  // Best first, each a proper distance from the last. A hill that will not hold a round (cut up by
  // cliffs, or grown over) is passed by; a bounded number of tries keeps loading quick.
  let tries = 0
  for (const spot of spots) {
    if (groups.length >= wanted || tries >= 3 * wanted) break
    if (homes.some(home => within(spot.x, spot.z, home, GOAT_SPACING * (spot.ledge ? 1 : HILLSIDE_SPACING)))) continue
    // A shelf may run right up to a cavern's rim: the walkable ground leaves the cavern out.
    if (built.some(b => within(spot.x, spot.z, b, b.r + (spot.ledge ? 2 : 20)))) continue
    tries++
    const home = { x: spot.x, z: spot.z, radius: spot.ledge ? Math.min(GOAT_HOME_MAX, Math.max(32, spot.ledge.length / 2 + 14)) : 34 }
    const spec: GroupSpec = {
      id: 40 + groups.length, home, members: GOAT_MEMBERS,
      stops: 6, drinks: false,
      linger: [7 * tuning.linger, 17 * tuning.linger],
      cell: .75, reach: 26, maxSlope: GOAT_MAX_SLOPE, sparse: 1.6, contour: 2.2, hurry: clamp01(tuning.scurry),
    }
    const [band] = planCreatures(worldAt(home, ledges), [spec]).groups
    if (band.stops.length < 3 || band.members.length !== GOATS_PER_BAND) continue
    band.aside = { pace: tuning.pace }
    groups.push(band)
    homes.push(home)
  }
  const sight = homes.map(a => homes.reduce((least, b) => a === b ? least
    : Math.min(least, Math.hypot(wrapDelta(a.x, b.x, size), wrapDelta(a.z, b.z, size)) / 2 - GOAT_HOME_MAX), Infinity))
  return { plan: { groups }, homes, sight }
}
