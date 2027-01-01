/**
 * World arch (#993): where a world's arch stands.
 *
 * `archSite` is a pure function of the ground it is given, so the same recipe and seed give the
 * same site on every client and the server and nothing is sent to agree on it. It needs no
 * three.js and no renderer.
 *
 * What it looks for, in order of what a player would notice:
 *  - 120 to 200 m from the landing, and farther only where no site that near will do (`STAGES`).
 *    One whose stone stands in sight from the landing, over the ground between and the curve of the
 *    planet, is worth a good deal, so a new arrival can find it, and more so the less they have to
 *    turn; but not more than the view through it, which is what the arch is for;
 *  - never on the landing, a road, a monument, a space base, a cavern or cave mouth, a natural
 *    arch or a ramp;
 *  - ground the plinth and its ramps can take up (the deck is filled down to the ground, may
 *    stand at most ARCH_DECK_MAX_PROUD above its low side, and each ramp must meet the ground
 *    within its length), 60 m of clear approach in front and 40 m of run-out behind;
 *    among those, the more level the better;
 *  - no crest between the landing and the plinth, so the whole arch stands in view from its own
 *    approach, and an outlook behind it: hills, cliffs or open sea standing over the horizon on
 *    the side away from the landing, because that is the way a driver comes out (`archExitPose`)
 *    and the picture the arch gives every other world of this one. Hills are a view as long as sky
 *    stands over them in the opening: a cliff that fills it from edge to edge is a wall. Where that view is poor
 *    straight on, the arch may stand turned a little from the landing to face a better one
 *    (`TURNS`). It is never turned right round: the door pairs front with back, so what one
 *    world's arrivals would gain, drivers leaving it would lose on every other world;
 *  - dry ground on the landing's own land. Where a small island has none, the arch stands in
 *    the shallows with its sill above the surface and `wet` set, so the monolith builds a
 *    causeway off each end, and both have to come ashore: a driver leaves by the front and
 *    arrives by the back. It is never under the surface of water or lava.
 *
 * Determinism across browsers and the room server: candidates lie on a whole-metre lattice
 * round the landing and are compared by height samples, sums and square roots, which are exact
 * in every engine. The only trigonometry is the landing's facing, rounded to sixteenths before
 * it is used, so a last-bit difference in `sin` cannot change which candidate wins.
 */
import { wrapCoord } from '../../../shared/wrap'
import type { ArchPrimitive } from '../architecture/grammar'
import { districtFootprintClear } from '../architecture/siteFootprint'
import type { SpaceBasePlacement } from '../architecture/spaceBaseLayout'
import { planetById } from '../planetRecipes'
import { ROAD_DIST_CAP, SPAWN_FLAT_RADIUS, type TerrainData } from '../terrain/generate'
import { plannedTrees } from '../terrain/forest'
import { lavaSurfaceAt } from '../terrain/lava'
import { ROAD_FLAT_HALF } from '../terrain/roadConstants'
import { HeightSampler } from '../terrain/sampler'
import { hasMarsOceans, isLandlocked } from '../terrain/settings'
import { riftLanding } from '../terrain/riftLanding'
import { materializationPointOf } from '../terrain/spawn'
import { ARCH_APPROACH, ARCH_FOOTPRINT_RADIUS, ARCH_RUNOUT, archFootprintRadiusFor } from './archClearing'
import { archGrade, wayRoundSteps } from './archWayRound'
import {
  ARCH_DECK_BACK, ARCH_DECK_FRONT, ARCH_DECK_HALF_WIDTH, ARCH_OPENING_HEIGHT, ARCH_RAMP_MAX_LENGTH, ARCH_RAMP_SLOPE, ARCH_RING_CENTRE, ARCH_RING_RADIUS,
  archCausewayFoot, archShore, type ArchSite,
} from './contract'

export { ARCH_APPROACH, ARCH_FOOTPRINT_RADIUS, ARCH_RUNOUT }

/**
 * The deck the monolith stands on, as archShapes.ts builds it (`footing`): level at the sill,
 * the widest look's half width across the opening, the forecourt in front and the deck behind.
 * Under the deck the plinth is filled down to the ground however far that is, so uneven ground
 * under it costs nothing but stone. The numbers are contract.ts's, shared with archShapes.ts.
 */
export { ARCH_DECK_BACK, ARCH_DECK_FRONT, ARCH_DECK_HALF_WIDTH }
/**
 * What the ramps off the deck can take up, from archShapes.ts `ramp`: laid no steeper than
 * RAMP_SLOPE (0.2) and no longer than 45 m, so a ramp meets ground at most 9 m below or above
 * the deck. Each ramp must meet the ground within that length.
 */
export { ARCH_RAMP_MAX_LENGTH, ARCH_RAMP_SLOPE }
/**
 * The most a deck may stand above the lowest ground under it, metres. A look judgement, pending
 * frames (24 December 2026, from the monolith's geometry): up to about 3 m reads as a plinth,
 * 4 m is the cap, and at the 9 m the ramps could still reach it reads as a tower.
 */
export const ARCH_DECK_MAX_PROUD = 4
/**
 * The most a deck may stand proud ahead of the landing, metres, where every new arrival sees it:
 * the monolith terraces a deck over ARCH_DECK_MAX_PROUD.
 */
export const ARCH_DECK_MAX_PROUD_AHEAD = 6
/** How far the sill of a wet site stands above the liquid at rest, metres. */
export const ARCH_WET_FREEBOARD = 1.2
/** Nearest and farthest a site is wanted from the landing, metres. */
export const ARCH_NEAR = 120
export const ARCH_FAR = 200
/**
 * How far the search goes, metres, and how far where that finds no sound site. Within 320 m Alpine
 * is too steep everywhere, and had stood its arch on a 14 m plinth (24 December 2026): a longer
 * drive beats a tower. On these small planets level ground hides a 40 m stone past about 300 m.
 */
export const ARCH_WIDE = 320
export const ARCH_FARTHEST = 560
/**
 * How the arch may stand to the landing, as the cosine and sine of its turn: square on, or
 * 16 or 37 degrees to either side. Exact fractions (the 7-24-25 and 3-4-5 triangles), so every
 * engine turns it the same.
 */
const TURNS: readonly (readonly [number, number])[] = [[1, 0], [0.96, 0.28], [0.96, -0.28], [0.8, 0.6], [0.8, -0.6]]
/**
 * What a site no stone of which shows from the landing costs, in points, and what one directly
 * behind a new arrival costs, half of it at a right angle.
 */
const UNSEEN_COST = 60, BEHIND_COST = 12
/** How much of the ring is counted on to show over the ground, metres of about 28 from deck to crown, and how much of that is plain sight: enough that the
 * middle of the opening shows, not the crown alone. */
const CROWN = 28, CROWN_PLAIN = 20
/** Where across the ring, metres from its centre line, the sight lines from the landing end. */
const SIGHT_ACROSS = [-9, 0, 9]
/** What stands solid along the edge of a base's raised roads, metres: their kerb. The railing over it is seen through. */
const KERB = 0.3
/** What a turn costs a site, in points for each unit of its sine: square on unless the view gains. */
const TURN_COST = 12
/**
 * The ground in front of or behind the arch counts as a wall when it stands above the sill by
 * more than this step plus this grade times the distance from the opening.
 */
export const ARCH_WALL_STEP = 1.5
export const ARCH_WALL_GRADE = 0.3

/**
 * What a metre nearer or farther than WANTED costs a site, in points: a hundred metres of driving
 * against a quarter of the view. A preference, never a limit.
 */
const WANTED = 130, METRE_COST = 0.1

/** How high over the ground the approaching player's eye is taken to be, metres: the chase camera's, about. */
export const APPROACH_EYE = 3
/** What a metre of ground standing in front of the plinth's foot costs a site, in points. A preference that outweighs the rest. */
const CREST_COST = 25
/** What a site with nothing at all over its horizon costs against one with a full view, in points. */
const OUTLOOK_COST = 40
/**
 * The outlook's sight lines: across per metre out, so about 31 degrees to each side, which is the
 * opening's own spread from a few metres back. They start past the approach and run this far.
 */
const OUTLOOK_FAN = [-0.6, -0.4, -0.2, 0, 0.2, 0.4, 0.6]
const OUTLOOK_FROM = 64, OUTLOOK_TO = 960, OUTLOOK_STEP = 32
/** Skyline over a bare horizon (rise per metre) that counts as a full view: about 7 degrees. */
const OUTLOOK_FULL = 0.12
/** What open sea in sight counts for on a sight line with no hill over it. */
const OUTLOOK_SEA = 0.6
/**
 * How a sight line crosses the opening for a driver on the way in: from OUTLOOK_BACK metres in front, or as near as brings
 * it in OUTLOOK_ACROSS metres off the middle. `top` is the ring's height over the deck there. Of that height
 * OUTLOOK_SKY has to be sky for a full view. A line with no sky at all counts OUTLOOK_WALL against the rest: looking at
 * a wall is worse than looking at a bare horizon, and no saving in distance or turn makes up for it.
 */
const OUTLOOK_BACK = 60, OUTLOOK_ACROSS = 11, OUTLOOK_SKY = 0.4, OUTLOOK_WALL = 1.5
/** Land from here on out can stand in the opening, metres: just past the ramp. */
const OUTLOOK_NEAR = 32
const OUTLOOK_THROUGH = OUTLOOK_FAN.map(k => {
  const back = Math.min(OUTLOOK_BACK, OUTLOOK_ACROSS / Math.max(Math.abs(k), 1e-6)), across = back * Math.abs(k)
  return { k, back, top: ARCH_RING_CENTRE + Math.sqrt(ARCH_RING_RADIUS * ARCH_RING_RADIUS - across * across) }
})
/** The round planet's radius over the tile's side at the default roundness (curve.ts): 1 / (2 sqrt(pi) 0.75). */
const PLANET_SHARE = 0.37613
/** How far level ground drops below a level sight line, per metre squared. */
export const planetFall = (size: number): number => 1 / (2 * PLANET_SHARE * size)

/** Liquid deeper than this over the ground cannot be driven through on wheels, metres. */
const WADE = 0.6
/** The deepest shallows a wet site may stand in, metres. */
const WET_MAX_DEPTH = 5
/** What it costs a last-resort site, in points, for each causeway that reaches no clear land: more than anything but standing on a road or on what is built. */
const NO_SHORE_COST = 100
/** How far on from a causeway's shore there must be land to drive on, metres: room to come off it and turn. */
const SHORE_WALK = 24
/** Where across a causeway its ground is measured, metres: the middle, and two metres in from each edge. */
const WAY_LANES = [0, -5, 5]
/** How far anything built stands from the middle of a causeway, metres: half its width and a metre. */
const CAUSEWAY_CLEAR = 8
const LATTICE = 8
/**
 * A site counts as ahead of the landing when the cosine of the angle between the landing's
 * facing and the way to the site is at least this: within about 36 degrees.
 */
const AHEAD_ALIGN = 0.8125
const STEP = 4

/** What the search needs to know about a world. `archGroundOf` builds one from terrain data. */
export interface ArchGround {
  /** Side of the wrapping tile, metres. */
  readonly size: number
  /** Spacing of the underlying terrain triangles, where the ground is a heightfield. */
  readonly cell?: number
  /** The landing (the materialization pad): its place and the heading an arrival faces. */
  readonly landing: { readonly x: number; readonly z: number; readonly heading: number }
  /** The drivable surface at (x, z): the ground, or the ice sheet where the sea is frozen. */
  heightAt(x: number, z: number): number
  /** The liquid's surface at rest at (x, z), or -Infinity where the ground there is dry. */
  liquidAt(x: number, z: number): number
  /** Metres from (x, z) to the nearest edge of anything built or carved within the search's reach; negative inside one. */
  structureClearance(x: number, z: number): number
  /** Calls back with the bottom and the top, world metres, of each part of a building over (x, z) that hides what is behind it. */
  buildingsAt(x: number, z: number, part: (bottom: number, top: number) => void): void
  /** Metres from (x, z) to the nearest road centreline (may be capped). */
  roadDistance(x: number, z: number): number
  /** Trees and other standing things near the landing as x, z pairs, for scoring only. */
  readonly standing?: ArrayLike<number>
}

/** A sea as the search needs it: its level, and whether it is frozen into drivable ice. */
export interface ArchSea {
  readonly level: number
  readonly frozen: boolean
}

/** What the strict search of the nearer ring met, for reports and tests. Never read by the game. */
export interface ArchTally {
  /**
   * Places by why they were refused, square on: `beaten` where a better one was already found, `ok`
   * for those scored in full. Places the search never came to are not counted.
   */
  around: Record<string, number>
  /** For the route survey, in score order. */
  routes?: boolean[]
}

/** The site with how it was found, for reports and tests. */
export interface ArchSiteSearch {
  readonly site: ArchSite
  /** 0 strict dry site, 1 dry with a shorter or rougher approach, 2 in the shallows, 3 the least bad place. */
  readonly pass: 0 | 1 | 2 | 3
  /** Metres of the monolith in sight from the landing over the ground between and the planet's curve, and over the space base's
   * buildings, of the CROWN counted on: the mean of three sight lines across the ring. Trees are not counted. */
  readonly shows: number
  /** The radius the site keeps clear round its plinth, terraces included, metres. */
  readonly footprintRadius: number
  /** Forest plants within 8 m of the straight line from the arrival point to the corridor's start. */
  readonly standingOnLine: number
  /** Metres from the landing to the opening's centre. */
  readonly distance: number
  /** Unit direction from the landing to the arch on the ground (x, z). */
  readonly dirX: number
  readonly dirZ: number
  /** Metres of ground standing over the sight lines to the plinth's edges, from the approach and the run-out. */
  readonly crest: number
  /** 0 bare horizon to 1 hills right across: behind the arch, the way a driver comes out and other worlds see through theirs. */
  readonly outlook: number
  /** The same back over the landing: what is seen through the far side of the door. For reports. */
  readonly outlookBack: number
}

const sq = (v: number) => v * v

function hash32(a: number, b: number, c: number): number {
  let h = Math.imul(a | 0, 0x27d4eb2d) ^ Math.imul(b | 0, 0x165667b1) ^ Math.imul(c | 0, 0x9e3779b1)
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d)
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39)
  return (h ^ (h >>> 15)) >>> 0
}

function textHash(text: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0 }
  return h >>> 0
}

/** The grid a base's streets and buildings are marked on, and how far out from them clearance is measured, metres. */
const BASE_CELL = 8, BASE_REACH = 96
/** The most `structureClearance` can change between two places beyond the distance between them, metres: the base grid's own rounding. */
const CLEARANCE_SLACK = BASE_CELL * Math.SQRT2 + 0.5

/**
 * The bottom and the top of a part of a base over (x, z), in the plan's own heights, or null for what
 * lies flat or is seen through. `y` is the height of its surface there, where the plan has one. A raised
 * road or deck is seen under as well as over; the rest stands on the ground.
 */
function partSpan(p: ArchPrimitive, x: number, z: number, y: number | undefined): readonly [number, number] | null {
  switch (p.kind) {
    case 'avenue': case 'oasis-pool': case 'arch': case 'ogee-arch': return null
    case 'ramp': case 'overpass': case 'skybridge': case 'deck': return y === undefined ? null : [y - p.thickness, y + KERB]
    case 'plinth': return [-Infinity, p.y]
    case 'dome': return [-Infinity, p.y + Math.sqrt(Math.max(0, sq(p.radius) - sq(x - p.x) - sq(z - p.z)))]
    case 'onion-dome': return [-Infinity, p.y + p.drumHeight + p.domeHeight]
    case 'room': return [-Infinity, p.y + p.ceilingHeight + p.wallThickness]
    // A sail takes ground only at its mast, which stands on it.
    case 'spire': case 'minaret': case 'shard': case 'sail': return [-Infinity, p.y + p.height]
    case 'girih-rosette': return p.orientation === 'vertical' ? [p.y - p.radius, p.y + p.radius] : null
  }
}

/** What a base has built, near a place. */
interface BaseGround {
  /**
   * Metres from a place to the nearest thing the base really has there: its streets, decks, rooms and
   * towers. A large district is mostly open land; as one disc it covered 335 m round Desert's centre.
   * Never more than the truth: a cell's whole diagonal is taken off.
   */
  clearance(x: number, z: number): number
  /** Each part standing there that hides what is behind it: its bottom and its top, world metres. */
  partsAt(x: number, z: number, part: (bottom: number, top: number) => void): void
}

function baseGround(base: SpaceBasePlacement, plan: NonNullable<SpaceBasePlacement['plan']>, size: number): BaseGround {
  const half = Math.ceil((base.footprintRadius + BASE_REACH) / BASE_CELL), side = half * 2 + 1
  const reach = BASE_REACH / BASE_CELL
  const near = new Float32Array(side * side).fill(BASE_REACH)
  /** By cell: the bottom and the top of each part over it, one pair after another. */
  const spans = new Map<number, number[]>()
  // To a sixteenth of a metre, so the last bits of an engine's sines decide nothing.
  const worldHeight = (y: number): number => Math.round((base.y + y) * 16) / 16
  const taken: number[] = []
  // Everything here is in the plan's own coordinates.
  for (const part of plan.primitives) {
    const own = new Map<number, [number, number]>()
    districtFootprintClear({ ...plan, primitives: [part] }, 0, (x, z, y) => {
      const ix = half + Math.round(x / BASE_CELL), iz = half + Math.round(z / BASE_CELL)
      if (!(ix >= 0 && iz >= 0 && ix < side && iz < side)) return true
      const at = iz * side + ix
      if (near[at] !== 0) { near[at] = 0; taken.push(ix, iz) }
      const span = partSpan(part, x, z, y)
      if (!span) return true
      const known = own.get(at)
      if (known) { known[0] = Math.min(known[0], span[0]); known[1] = Math.max(known[1], span[1]) } else own.set(at, [span[0], span[1]])
      return true
    })
    for (const [at, [bottom, top]] of own) {
      const list = spans.get(at)
      if (list) list.push(worldHeight(bottom), worldHeight(top)); else spans.set(at, [worldHeight(bottom), worldHeight(top)])
    }
  }
  for (let i = 0; i < taken.length; i += 2) {
    const tx = taken[i], tz = taken[i + 1]
    for (let iz = Math.max(0, tz - reach); iz <= Math.min(side - 1, tz + reach); iz++) {
      for (let ix = Math.max(0, tx - reach); ix <= Math.min(side - 1, tx + reach); ix++) {
        const d = Math.sqrt(sq(ix - tx) + sq(iz - tz)) * BASE_CELL
        if (d < near[iz * side + ix]) near[iz * side + ix] = d
      }
    }
  }
  const c = Math.cos(base.yaw), s = Math.sin(base.yaw)
  /** The cell a place falls in, or -1 past the grid. */
  const cellAt = (x: number, z: number): number => {
    const dx = wrapCoord(x - base.x, size), dz = wrapCoord(z - base.z, size)
    const ix = half + Math.round((dx * c - dz * s) / BASE_CELL), iz = half + Math.round((dx * s + dz * c) / BASE_CELL)
    return ix >= 0 && iz >= 0 && ix < side && iz < side ? iz * side + ix : -1
  }
  return {
    clearance(x, z) { const at = cellAt(x, z); return (at < 0 ? BASE_REACH : near[at]) - BASE_CELL * Math.SQRT2 },
    partsAt(x, z, part) {
      const at = cellAt(x, z), list = at < 0 ? undefined : spans.get(at)
      if (list) for (let i = 0; i < list.length; i += 2) part(list[i], list[i + 1])
    },
  }
}

/**
 * The search's view of a generated world. `sea` is the world's sea as the room holds it
 * (`world.lavaAltitude` once settled and `world.seaFrozen`): it is part of the world's shared
 * settings, so every client passes the same one.
 *
 * A frozen sea is ground: the game puts a collider at its level (terrain/seaIce.ts) and
 * vehicles drive on it. The Moon and a landlocked world have no sea at all.
 */
export function archGroundOf(data: TerrainData, sea: ArchSea): ArchGround {
  const sampler = new HeightSampler(data)
  const size = data.size
  const half = size * 0.5
  const noSea = data.settings.dry > 0 || isLandlocked(data.settings) || !Number.isFinite(sea.level)
  const ice = !noSea && sea.frozen
  const seaLevel = noSea || ice ? -Infinity : sea.level
  const iceTop = ice ? sea.level : -Infinity

  // Rift retires the old bases and seats drivers in a canyon. Search from that landing
  // before the traffic planner routes its roads around the ring, including in the picture.
  const rift = hasMarsOceans(data.settings)
  const canyon = rift && (data.riftStart ?? riftLanding(data, Number(planetById('ares')!.values['world.lavaAltitude'])))
  const spot = canyon || materializationPointOf(sampler)
  const landing = { x: spot.x, z: spot.z, heading: spot.heading }

  // Everything built or carved that the arch must not stand on, as discs: those the farthest site,
  // its corridor and its footing could come near.
  const discs: number[] = []
  const discReach = ARCH_FARTHEST + ARCH_APPROACH + BASE_REACH
  const disc = (x: number, z: number, r: number) => {
    if (!Number.isFinite(x) || !Number.isFinite(z) || !Number.isFinite(r)) return
    if (sq(wrapCoord(x - landing.x, size)) + sq(wrapCoord(z - landing.z, size)) <= sq(discReach + Math.max(0, r))) discs.push(x, z, r)
  }
  // Where a vehicle is put when it has no other place: a bot's hop back, a full landing, the nets.
  for (const s of data.layout.spawns) disc(s.x, s.z, SPAWN_FLAT_RADIUS)
  const m = data.monument
  if (m) disc(m.x, m.z, m.radius * Math.max(1, m.scale) + 12)
  // What stands there, not the graded apron round it nor the open land between a district's
  // streets: that is smooth ground, the best there is.
  const bases = (rift ? [] : data.spaceBases ?? []).flatMap(b => {
    if (b.plan) return [baseGround(b, b.plan, size)]
    disc(b.x, b.z, Math.max(b.footprintRadius, b.plinthRadius) + 12)
    return []
  })
  for (const c of data.caverns ?? []) {
    disc(c.centreX, c.centreZ, c.clearRadius + 8)
    disc(c.x, c.z, 30)
  }
  for (const c of data.caves ?? []) disc(c.x, c.z, c.depthBack + c.depthFront + 20)
  for (const a of data.arches ?? []) disc(a.x, a.z, a.halfSpan + a.pierRadius + 20)
  for (const a of data.architectures ?? []) disc(a.x, a.z, a.radius * Math.max(1, a.scale) + 10)

  // Trees within reach of any candidate, so scoring can prefer open ground: the forest as planned, on every page and in the far view.
  const standing: number[] = []
  const trees = plannedTrees(data)
  const reach = sq(ARCH_FARTHEST + 140)
  for (let i = 0; i + 4 < trees.length; i += 5) {
    const dx = wrapCoord(trees[i] - landing.x, size), dz = wrapCoord(trees[i + 2] - landing.z, size)
    if (dx * dx + dz * dz < reach) standing.push(trees[i], trees[i + 2])
  }

  const res = data.resolution
  const invCell = 1 / data.cell
  const roadDist = data.roadDist
  return {
    size, cell: data.cell,
    landing,
    standing,
    heightAt(x, z) {
      const h = sampler.heightAt(x, z)
      return h > iceTop ? h : iceTop
    },
    liquidAt(x, z) {
      const wx = wrapCoord(x, size), wz = wrapCoord(z, size)
      const h = sampler.heightAt(wx, wz)
      const ground = h > iceTop ? h : iceTop
      const surface = lavaSurfaceAt(data.lava, wx, wz, seaLevel)
      return surface > ground ? surface : -Infinity
    },
    structureClearance(x, z) {
      let best = Infinity
      for (let i = 0; i < discs.length; i += 3) {
        const dx = wrapCoord(discs[i] - x, size), dz = wrapCoord(discs[i + 1] - z, size)
        const d = Math.sqrt(dx * dx + dz * dz) - discs[i + 2]
        if (d < best) best = d
      }
      for (const base of bases) best = Math.min(best, base.clearance(x, z))
      return best
    },
    buildingsAt(x, z, part) { for (const base of bases) base.partsAt(x, z, part) },
    roadDistance(x, z) {
      const ix = Math.min(res - 1, Math.max(0, Math.round((wrapCoord(x, size) + half) * invCell)))
      const iz = Math.min(res - 1, Math.max(0, Math.round((wrapCoord(z, size) + half) * invCell)))
      const d = roadDist[iz * res + ix]
      return Number.isFinite(d) ? d : ROAD_DIST_CAP
    },
  }
}

interface Candidate {
  x: number; z: number
  /** The way the front faces, and the way to the landing. */
  nx: number; nz: number
  lx: number; lz: number
  dist: number
  sill: number
  groundY: number
  wet: boolean
  score: number
  onLine: number
  crest: number
  outlook: number
  shows: number
  /** The place itself is ruled out, however the arch would stand on it. */
  blocked: boolean
}

/**
 * How far the ground stands over the sight lines from a place (ex, ez) to the edge of the deck
 * on the (nx, nz) side, metres: to the middle of the edge and near each end. A dune over any of
 * them hides the plinth or half of it.
 */
function crestOver(g: ArchGround, x: number, z: number, nx: number, nz: number, sill: number, edge: number, ex: number, ez: number): number {
  const rx = -nz, rz = nx
  let crest = 0
  const from = Math.sqrt(sq(ex - x) + sq(ez - z))
  const eye = g.heightAt(ex, ez) + APPROACH_EYE
  for (const side of [-0.75, 0, 0.75]) {
    const u = side * ARCH_DECK_HALF_WIDTH
    const tx = x + nx * edge + rx * u, tz = z + nz * edge + rz * u
    const steps = Math.ceil((from - edge) / STEP)
    for (let i = 1; i < steps; i++) {
      const t = i / steps
      const over = g.heightAt(ex + (tx - ex) * t, ez + (tz - ez) * t) - (eye + (sill - eye) * t)
      if (over > crest) crest = over
    }
  }
  return crest
}

/**
 * What stands over the horizon from the arch along (nx, nz), 0 to 1, on the round planet as it is drawn. An
 * arch on a bare rise looks out on sky: on a world this small, level ground is under the horizon
 * within a hundred metres. What stands so high that no sky is left over it in the opening counts against the
 * site, so the answer can be under 0. Gives up with -Infinity once it cannot reach `least`: most places look out on nothing, and one or two sight lines say so.
 * `sky` asks for the share of the opening's height that is sky instead, as the mean of the lines.
 */
function outlookFrom(g: ArchGround, x: number, z: number, nx: number, nz: number, sill: number, least = -Infinity, sky = false): number {
  const rx = -nz, rz = nx, eye = sill + APPROACH_EYE
  const fall = planetFall(g.size)
  // The bare horizon's own dip, from this eye over ground at the sill: rise per metre.
  const bare = -2 * Math.sqrt(APPROACH_EYE * fall)
  let sum = 0, left = OUTLOOK_FAN.length
  for (const { k, back, top } of OUTLOOK_THROUGH) {
    const inv = 1 / Math.sqrt(1 + k * k)
    const dx = (nx + rx * k) * inv, dz = (nz + rz * k) * inv
    // `wall` is the skyline as the driver sees it, from `back` metres in front of the opening.
    let skyline = bare, sea = false, wall = bare
    for (let d = OUTLOOK_NEAR; d <= OUTLOOK_TO; d += OUTLOOK_STEP) {
      const px = x + dx * d, pz = z + dz * d
      const liquid = g.liquidAt(px, pz)
      const wet = liquid > -Infinity
      const over = (wet ? liquid : g.heightAt(px, pz)) - eye, far = d + back
      const seen = (over - far * far * fall) / far
      if (seen > wall) wall = seen
      if (d < OUTLOOK_FROM) continue
      const rise = (over - d * d * fall) / d
      // Sea in sight: its surface is not behind anything nearer.
      if (wet && rise >= skyline - 0.01) sea = true
      if (rise > skyline) skyline = rise
    }
    const open = Math.max(0, Math.min(1, 1 - (APPROACH_EYE + wall * back) / top))
    const clear = Math.min(1, open / OUTLOOK_SKY)
    sum += sky ? open : Math.max(sea ? OUTLOOK_SEA : 0, Math.min(1, (skyline - bare) / OUTLOOK_FULL)) * clear - OUTLOOK_WALL * (1 - clear)
    left--
    if (sum + left < least * OUTLOOK_FAN.length) return -Infinity
  }
  return sum / OUTLOOK_FAN.length
}

/** One sweep of the lattice: how strict, and how far from the landing, metres. Always more than 100 m from it. */
interface Stage {
  readonly pass: 0 | 1 | 2 | 3
  readonly near: number
  readonly far: number
}
/**
 * The order, the same on every world; the first with any site decides. A sound site a drive away
 * matters more than a poor one close by.
 */
const STAGES: readonly Stage[] = [
  { pass: 0, near: ARCH_NEAR, far: ARCH_WIDE },
  { pass: 0, near: ARCH_WIDE, far: ARCH_FARTHEST },
  { pass: 1, near: 110, far: ARCH_WIDE },
  { pass: 2, near: 110, far: ARCH_WIDE },
  { pass: 2, near: ARCH_WIDE, far: ARCH_FARTHEST },
  { pass: 3, near: 105, far: ARCH_WIDE },
]

/** What a place costs by its map position alone: how far, how far off the landing's own heading, and the turn. */
const placeCost = (align: number, turnSin: number, dist: number, tie: number): number =>
  (1 - align) * BEHIND_COST * 0.5 + Math.abs(turnSin) * TURN_COST + Math.abs(dist - WANTED) * METRE_COST + tie
/** How well a place lies in the direction the landing faces, in sixteenths (see the header). `lx`, `lz`: the way to the landing. */
const alignOf = (lx: number, lz: number, faceX: number, faceZ: number): number => Math.round((-lx * faceX - lz * faceZ) * 16) / 16

/**
 * Whether the causeway off one end of a wet place takes a driver to land they can drive on. Nothing stands up through it,
 * and for SHORE_WALK on from its shore there is no wall, no drop and no water or lava, however shallow: a bank with the sea
 * behind it is no shore. One side of the way may be closed there, never the middle: turned down for a rock at one edge,
 * two of eight drowned worlds got a deck twelve metres in the air instead. Nothing built stands in the way either, past
 * where the walk of the approach looks. (dx, dz) points out of that end, whose deck stops `deck` metres from the opening.
 */
function comesAshore(g: ArchGround, x: number, z: number, dx: number, dz: number, deck: number, sill: number): boolean {
  const over = (out: number): number => g.heightAt(x + dx * out, z + dz * out) - sill
  const shore = archShore(deck, over)
  if (!(over(shore) > -1)) return false
  /** The lanes met closed so far, a bit each: the middle is the first. */
  let closed = 0
  for (let d = deck + STEP; d <= shore + SHORE_WALK; d += STEP) {
    const past = d - shore
    for (let lane = 0; lane < WAY_LANES.length; lane++) {
      const px = x + dx * d - dz * WAY_LANES[lane], pz = z + dz * d + dx * WAY_LANES[lane], h = g.heightAt(px, pz)
      if (past < 0 ? h <= sill : Math.abs(h - sill) <= ARCH_WALL_STEP + ARCH_WALL_GRADE * past && g.liquidAt(px, pz) === -Infinity) continue
      closed |= 1 << lane
      if (past <= -STEP || closed & 1 || closed === 6) return false
    }
    if (d > ARCH_APPROACH && g.structureClearance(x + dx * d, z + dz * d) < CAUSEWAY_CLEAR) return false
  }
  return true
}

/**
 * Score one place for one stage, the arch standing at one of the TURNS to the landing, or return
 * Infinity where the stage rules it out. Lower is better. Fills `out` with what the site would be.
 */
function consider(
  g: ArchGround, stage: Stage, turn: number, x: number, z: number, tie: number, faceX: number, faceZ: number, out: Candidate,
  /** The best score so far: a place that cannot beat it is not measured for its views, the costly part. */
  beat: number,
  tally?: ArchTally,
): number {
  const size = g.size
  const { pass } = stage
  out.blocked = true
  const toLandX = wrapCoord(g.landing.x - x, size), toLandZ = wrapCoord(g.landing.z - z, size)
  const dist = Math.sqrt(toLandX * toLandX + toLandZ * toLandZ)
  if (!(dist >= stage.near && dist <= stage.far)) return Infinity
  // The front faces back toward the landing, give or take the turn: n points out of the front face.
  const lx = toLandX / dist, lz = toLandZ / dist
  const [turnCos, turnSin] = TURNS[turn]
  const nx = lx * turnCos - lz * turnSin, nz = lx * turnSin + lz * turnCos
  const rx = -nz, rz = nx
  const last = pass === 3
  const align = alignOf(lx, lz, faceX, faceZ)
  const inFront = align >= AHEAD_ALIGN
  const proudCap = pass === 3 ? Infinity : inFront ? ARCH_DECK_MAX_PROUD_AHEAD : ARCH_DECK_MAX_PROUD
  const out_ = (why: string): number => {
    if (tally) tally.around[why] = (tally.around[why] ?? 0) + 1
    return Infinity
  }

  // The plinth: level, clear of built things and roads, and dry or in the shallows.
  const clearance = g.structureClearance(x, z)
  const road = g.roadDistance(x, z)
  const roadNeed = ROAD_FLAT_HALF + ARCH_FOOTPRINT_RADIUS
  let penalty = 0
  if (clearance < ARCH_FOOTPRINT_RADIUS) { if (!last) return out_('built'); penalty += 200 + (ARCH_FOOTPRINT_RADIUS - clearance) }
  if (road < roadNeed) { if (!last) return out_('road'); penalty += 120 + (roadNeed - road) }
  out.blocked = false

  // Estimate the sill for scoring. The chosen site gets the full deck measurement below.
  let hMin = Infinity, hMax = -Infinity, liquid = -Infinity, depth = 0
  for (let iu = -2; iu <= 2; iu++) {
    const u = iu * ARCH_DECK_HALF_WIDTH * 0.5
    for (let iv = 0; iv <= 4; iv++) {
      const v = -ARCH_DECK_BACK + iv * (ARCH_DECK_FRONT + ARCH_DECK_BACK) * 0.25
      const px = x + rx * u + nx * v, pz = z + rz * u + nz * v
      const h = g.heightAt(px, pz)
      if (!Number.isFinite(h)) return Infinity
      if (h < hMin) hMin = h
      if (h > hMax) hMax = h
      // Uneven ground is the plinth's job, up to the height a deck may stand proud of its low side.
      if (hMax - hMin > proudCap) return out_('uneven')
      const l = g.liquidAt(px, pz)
      if (l > liquid) liquid = l
      if (l - h > depth) depth = l - h
    }
  }
  const wet = depth > 0
  const relief = hMax - hMin
  if (pass < 2) { if (wet) return out_('wet') }
  else if (pass === 2) { if (!wet || depth > WET_MAX_DEPTH) return Infinity }
  else penalty += depth * 6 + Math.max(0, relief - ARCH_DECK_MAX_PROUD) * 4
  const sill = wet ? Math.max(hMax, liquid + ARCH_WET_FREEBOARD) : hMax
  // A deck that steps down in terraces stands on a wider footing: roads and built things keep
  // clear of that, not of the plain deck checked above.
  const footprint = archFootprintRadiusFor(sill - hMin, wet)
  if (footprint > ARCH_FOOTPRINT_RADIUS) {
    if (clearance < footprint) { if (!last) return out_('built'); penalty += 200 + (footprint - clearance) }
    if (road < ROAD_FLAT_HALF + footprint) { if (!last) return out_('road'); penalty += 120 + (ROAD_FLAT_HALF + footprint - road) }
  }

  // What is known without walking the ground round it. The rest only ever adds to a score.
  const known = placeCost(align, turnSin, dist, tie) + penalty + relief * 4 + (wet ? depth * 3 : 0)
  if (known >= beat) return out_('beaten')
  penalty = 0

  // A causeway that takes nobody to land takes nobody to the arch by the front, or off it by the back.
  if (wet) for (const sign of [1, -1]) if (!comesAshore(g, x, z, nx * sign, nz * sign, sign > 0 ? ARCH_DECK_FRONT : ARCH_DECK_BACK, sill)) {
    if (!last) return out_('noShore')
    penalty += NO_SHORE_COST
  }

  // The approach in front and the run-out behind: no wall, no drop-off, nothing built in the way.
  const frontLen = pass === 1 ? 32 : ARCH_APPROACH
  const backLen = pass === 1 ? 20 : ARCH_RUNOUT
  let rough = 0, wade = 0, samples = 0
  // Where the clearance was last measured, and what it was: places nearer than that need no look.
  let clearX = x, clearZ = z, clear = clearance
  for (let side = 0; side < 2; side++) {
    const sign = side === 0 ? 1 : -1
    const len = side === 0 ? ARCH_APPROACH : ARCH_RUNOUT
    const hard = side === 0 ? frontLen : backLen
    const edge = side === 0 ? ARCH_DECK_FRONT : ARCH_DECK_BACK
    // The ramp off this edge of the deck must meet the ground before it runs out of length.
    let landed = wet
    for (let d = edge + STEP; d <= len; d += STEP) {
      for (let iu = -1; iu <= 1; iu++) {
        const u = iu * 5
        const px = x + rx * u + nx * d * sign, pz = z + rz * u + nz * d * sign
        const h = g.heightAt(px, pz)
        const rise = h - sill
        if (iu === 0 && d - edge <= ARCH_RAMP_MAX_LENGTH && -rise <= ARCH_RAMP_SLOPE * (d - edge) + 0.35) landed = true
        const wall = rise > ARCH_WALL_STEP + ARCH_WALL_GRADE * d
        if (clear - CLEARANCE_SLACK - Math.sqrt(sq(px - clearX) + sq(pz - clearZ)) < 2) {
          clear = g.structureClearance(px, pz)
          clearX = px; clearZ = pz
        }
        const built = clear < 2
        if (wall || built) {
          if (!last && d <= hard) return out_(wall ? (side === 0 ? 'wallFront' : 'wallBehind') : 'builtOnApproach')
          penalty += wall ? 14 : 6
        }
        rough += Math.abs(rise) / d
        samples++
        if (g.liquidAt(px, pz) - h > WADE) wade++
      }
    }
    if (!landed) {
      if (!last) return out_(side === 0 ? 'rampShortFront' : 'rampShortBehind')
      penalty += 20
    }
  }
  if (pass === 0 && wade > 0) return out_('wetApproach')

  // The way from the landing: on the same land (no water to cross), and how much of the ring
  // stands over it. The steepest thing on the way sets the lowest height in sight at the arch: the
  // ground, and the base's buildings. A new arrival faces the base's own ramp, and the first Alpine
  // frames had it standing square in front of the doorway (24 December 2026).
  let crossings = 0, steepest = -Infinity
  const fall = planetFall(size), eye = g.heightAt(g.landing.x, g.landing.z) + APPROACH_EYE
  for (let d = LATTICE; d < dist - ARCH_FOOTPRINT_RADIUS; d += LATTICE) {
    const px = x + lx * (dist - d), pz = z + lz * (dist - d)
    const h = g.heightAt(px, pz), l = g.liquidAt(px, pz)
    if (l - h > WADE && d > 26 && d < dist - ARCH_APPROACH) crossings++
    const rise = (Math.max(h, l) - eye - d * d * fall) / d
    if (rise > steepest) steepest = rise
  }
  if (pass === 0 && crossings > 0) return out_('waterBetween')
  // The ring's heights over its deck, a metre to a bit: set where something on the way hides it.
  /** How high over the deck a sight line meets the ring that passes (d metres out) at world height `y`. */
  const meets = (y: number, d: number): number => eye + (y - eye - d * d * fall) / d * dist + dist * dist * fall - sill
  const under = (h: number): number => { const n = Math.min(CROWN, Math.max(0, Math.round(h))); return n >= 32 ? -1 : (1 << n) - 1 }
  const overGround = under(eye + steepest * dist + dist * dist * fall - sill)
  let shows = 0
  for (const across of SIGHT_ACROSS) {
    let hidden = overGround
    for (let d = LATTICE; d < dist - ARCH_FOOTPRINT_RADIUS; d += LATTICE) {
      const off = across * d / dist
      g.buildingsAt(x + lx * (dist - d) + rx * off, z + lz * (dist - d) + rz * off, (bottom, top) => {
        hidden |= under(meets(top, d)) & ~under(meets(bottom, d))
      })
    }
    for (let k = 0; k < CROWN; k++) if (!(hidden >> k & 1)) shows += 1 / SIGHT_ACROSS.length
  }

  const walked = known + penalty
    + (1 - Math.min(1, shows / CROWN_PLAIN)) * UNSEEN_COST
    + (samples > 0 ? rough / samples : 0) * 60
    + (wade + crossings) * 3
  if (walked >= beat) return out_('beaten')

  // Standing things on the plinth and in the corridor through it, and on the line a player
  // drives from where they arrive to the corridor's start.
  let crowd = 0, onLine = 0
  const standing = g.standing
  if (standing) {
    for (let i = 0; i + 1 < standing.length; i += 2) {
      const dx = wrapCoord(standing[i] - x, size), dz = wrapCoord(standing[i + 1] - z, size)
      const toward = dx * lx + dz * lz
      if (toward > dist) continue
      if (toward > ARCH_APPROACH) {
        const off = dz * lx - dx * lz
        if (off > -8 && off < 8) onLine += 1
      }
      const along = dx * nx + dz * nz
      if (along < -ARCH_RUNOUT || along > ARCH_APPROACH) continue
      const across = dx * rx + dz * rz
      if (across > -8 && across < 8) crowd += 1
      else if (dx * dx + dz * dz < sq(footprint)) crowd += 2
    }
  }

  // An open line from the arrival point is worth more than any other term: uncapped.
  const plain = walked + Math.min(crowd, 40) * 1.5 + onLine * 1.5
  if (plain >= beat) return out_('beaten')
  out_('ok')
  // The least view that could still win, with no crest at all; a hair under it, so rounding cannot drop a winner.
  const least = 1 - (beat - plain) / OUTLOOK_COST - 1e-6
  const outlook = outlookFrom(g, x, z, -nx, -nz, sill, least)
  if (outlook === -Infinity) return Infinity
  // From the approach, and from the side a driver comes out on and turns back to.
  const crest = Math.max(
    crestOver(g, x, z, nx, nz, sill, ARCH_DECK_FRONT, x + nx * ARCH_APPROACH, z + nz * ARCH_APPROACH),
    crestOver(g, x, z, -nx, -nz, sill, ARCH_DECK_BACK, x - nx * ARCH_RUNOUT, z - nz * ARCH_RUNOUT),
  )
  const score = plain + crest * CREST_COST + (1 - outlook) * OUTLOOK_COST
  out.x = x; out.z = z; out.nx = nx; out.nz = nz; out.lx = lx; out.lz = lz; out.dist = dist
  out.sill = sill; out.groundY = hMin; out.wet = wet; out.score = score; out.onLine = onLine
  out.crest = crest; out.outlook = outlook; out.shows = shows
  return score
}

/**
 * Measure only the selected site. A metre grid alone can miss a pointed
 * crest. On HeightSampler's triangles the highest point is a terrain vertex,
 * a deck corner or where an edge cuts a grid line (including an anti-diagonal).
 */
function deckSill(g: ArchGround, { x, z, nx, nz, sill }: Candidate): number {
  const w = ARCH_DECK_HALF_WIDTH, back = -ARCH_DECK_BACK, front = ARCH_DECK_FRONT
  const read = (a: number, b: number) => {
    const y = g.heightAt(a, b)
    if (Number.isFinite(y) && y > sill) sill = y
  }
  for (let u = -w; u <= w; u++) for (let d = back; d <= front; d++)
    read(x + nz * u + nx * d, z - nx * u + nz * d)

  const cell = g.cell
  if (!cell || cell < 0) return sill
  const half = g.size / 2, reach = Math.hypot(w, Math.max(-back, front))
  for (let i = Math.ceil((x - reach + half) / cell); i * cell <= x + reach + half; i++)
    for (let j = Math.ceil((z - reach + half) / cell); j * cell <= z + reach + half; j++) {
      const a = i * cell - half, b = j * cell - half
      const u = (a - x) * nz - (b - z) * nx, d = (a - x) * nx + (b - z) * nz
      if (Math.abs(u) <= w && d >= back && d <= front) read(a, b)
    }
  const edge = (u: number, d: number, dx: number, dz: number) => {
    const a = x + nz * u + nx * d, b = z - nx * u + nz * d
    const cut = (start: number, delta: number) => {
      if (!delta) return
      for (let k = Math.ceil(Math.min(start, start + delta) / cell); k * cell <= Math.max(start, start + delta); k++) {
        const t = (k * cell - start) / delta
        if (t > 0 && t < 1) read(a + t * dx, b + t * dz)
      }
    }
    cut(a + half, dx)
    cut(b + half, dz)
    cut(a + b + g.size, dx + dz)
  }
  for (const u of [-w, w]) edge(u, back, nx * (front - back), nz * (front - back))
  for (const d of [back, front]) edge(-w, d, nz * 2 * w, -nx * 2 * w)
  return sill
}

/**
 * Find the arch's site and say how it was found. `recipe` and `seed` only vary the search
 * between worlds (the lattice's offset and the order of equal candidates); the ground decides.
 * Always returns a finite, canonical site.
 */
export function archSiteSearch(ground: ArchGround, recipe: string, seed: number, tally?: ArchTally): ArchSiteSearch {
  const steps = archSiteSteps(ground, recipe, seed, tally)
  for (;;) { const step = steps.next(); if (step.done) return step.value }
}

/** Places looked at between two yields of `archSiteSteps`. */
const PLACES_A_STEP = 16

/** The same search a few places at a time, for a world in play: on drowned islands it takes 0.4 s on a fast desktop. */
export function* archSiteSteps(ground: ArchGround, recipe: string, seed: number, tally?: ArchTally): Generator<void, ArchSiteSearch> {
  const size = ground.size
  const salt = (textHash(`mira.arch:${recipe}`) ^ (Number.isFinite(seed) ? Math.floor(seed) : 0)) | 0
  const lx = Number.isFinite(ground.landing.x) ? ground.landing.x : 0
  const lz = Number.isFinite(ground.landing.z) ? ground.landing.z : 0
  const heading = Number.isFinite(ground.landing.heading) ? ground.landing.heading : 0
  // Heading h faces (-sin h, -cos h).
  const faceX = -Math.sin(heading), faceZ = -Math.cos(heading)
  const originX = Math.round(lx) + (hash32(salt, 1, 0) % LATTICE)
  const originZ = Math.round(lz) + (hash32(salt, 2, 0) % LATTICE)

  const trial: Candidate = { x: 0, z: 0, nx: 0, nz: 1, lx: 0, lz: 1, dist: 0, sill: 0, groundY: 0, wet: false, score: Infinity, onLine: 0, crest: 0, outlook: 0, shows: 0, blocked: false }
  // Four alternatives in the same stage. Keep ties in the order the old search met them.
  const keep = 5, ranked: Candidate[] = []
  let found: Stage | null = null, looked = 0
  for (const stage of STAGES) {
    yield
    // Every place and turn of the ring, those that cost least by position alone first: a good site is
    // met early, and the search ends where position alone costs more than the last one kept.
    const reachCells = Math.ceil(stage.far / LATTICE) + 1
    const xs: number[] = [], zs: number[] = [], ties: number[] = [], costs: number[] = []
    // By whole points of cost, each put in order only when the search comes to it: the far stage has a hundred thousand.
    const byCost: number[][] = []
    for (let iz = -reachCells; iz <= reachCells; iz++) {
      if (iz % PLACES_A_STEP === 0) yield
      for (let ix = -reachCells; ix <= reachCells; ix++) {
        const x = originX + ix * LATTICE, z = originZ + iz * LATTICE
        const toX = wrapCoord(lx - x, size), toZ = wrapCoord(lz - z, size)
        const dist = Math.sqrt(toX * toX + toZ * toZ)
        if (!(dist >= stage.near && dist <= stage.far)) continue
        const tie = hash32(salt, ix, iz) / 4294967296, align = alignOf(toX / dist, toZ / dist, faceX, faceZ)
        xs.push(x); zs.push(z); ties.push(tie)
        for (const [, turnSin] of TURNS) {
          const cost = placeCost(align, turnSin, dist, tie)
          ;(byCost[Math.floor(cost)] ??= []).push(costs.push(cost) - 1)
        }
      }
    }
    const blocked = new Uint8Array(xs.length)
    search: for (const near of byCost) for (const at of near?.sort((a, b) => costs[a] - costs[b] || a - b) ?? []) {
      const place = Math.floor(at / TURNS.length), turn = at % TURNS.length
      if (blocked[place]) continue
      if (++looked % PLACES_A_STEP === 0) yield
      // A hair of slack: a score adds the same terms in another order.
      const beat = ranked.length < keep ? Infinity : ranked[keep - 1].score
      if (costs[at] - 1e-9 >= beat) break search
      const score = consider(ground, stage, turn, xs[place], zs[place], ties[place], faceX, faceZ, trial, beat, stage === STAGES[0] && turn === 0 ? tally : undefined)
      if (score < beat) {
        ranked.push({ ...trial })
        ranked.sort((a, b) => a.score - b.score)
        if (ranked.length > keep) ranked.pop()
      }
      if (trial.blocked) blocked[place] = 1
    }
    if (ranked.length) { found = stage; break }
  }
  // Prefer the original winner. If none has a short way round, keep it for the longer drive.
  // The host can change gravity while a driver is on the deck. Only the planet sets its place.
  const gravity = planetById(recipe)?.values['world.gravity']
  const grade = archGrade(typeof gravity === 'number' ? gravity : undefined)
  let best = ranked[0] ?? { ...trial }
  for (const place of ranked) {
    yield
    place.sill = deckSill(ground, place)
    const open = yield* wayRoundSteps(ground, wrapCoord(place.x, size), wrapCoord(place.z, size), place.nx, place.nz, place.sill, place.wet, grade)
    tally?.routes?.push(open)
    if (open) {
      best = place
      break
    }
  }
  if (!found) {
    // No finite ground anywhere in reach (a broken world): stand it ahead of the landing.
    const x = lx + faceX * 150, z = lz + faceZ * 150
    const h = ground.heightAt(x, z)
    const l = ground.liquidAt(x, z)
    const base = Number.isFinite(h) ? h : 0
    best.x = x; best.z = z; best.nx = best.lx = -faceX; best.nz = best.lz = -faceZ; best.dist = 150
    best.wet = l > base
    best.sill = best.wet ? l + ARCH_WET_FREEBOARD : base
    best.groundY = base
    best.sill = deckSill(ground, best)
  }
  /** The ground so far straight out from the place chosen, in front of it (1) or behind it (-1), over its deck. */
  const outward = (sign: 1 | -1) => (out: number): number => {
    const h = ground.heightAt(best.x + best.nx * out * sign, best.z + best.nz * out * sign)
    return Number.isFinite(h) ? h - best.sill : -Infinity
  }
  const site: ArchSite = {
    pose: {
      p: [wrapCoord(best.x, size), best.sill + ARCH_OPENING_HEIGHT * 0.5, wrapCoord(best.z, size)],
      n: [best.nx, 0, best.nz],
      up: [0, 1, 0],
    },
    groundY: best.groundY,
    wet: best.wet,
    // Measured once the place is chosen, so it has no say in which that is.
    ...(best.wet ? { causeways: { front: archCausewayFoot(ARCH_DECK_FRONT, outward(1)), back: archCausewayFoot(ARCH_DECK_BACK, outward(-1)) } } : {}),
  }
  return { site, pass: found?.pass ?? 3, shows: best.shows, footprintRadius: archFootprintRadiusFor(best.sill - best.groundY, best.wet), standingOnLine: best.onLine, crest: best.crest, outlook: best.outlook, outlookBack: outlookFrom(ground, best.x, best.z, best.nx, best.nz, best.sill), distance: best.dist, dirX: -best.lx, dirZ: -best.lz }
}

/** Where this world's arch stands. See `archSiteSearch`. */
export function archSite(ground: ArchGround, recipe: string, seed: number): ArchSite {
  return archSiteSearch(ground, recipe, seed).site
}

/** The height of the opening's foot at a site: the top of the plinth, where wheels cross. */
export function archSillY(site: ArchSite): number {
  return site.pose.p[1] - ARCH_OPENING_HEIGHT * 0.5
}

/**
 * The game heading (radians about +Y, 0 facing -Z) a driver holds to enter the arch's front
 * face: the way the map's icon points.
 */
export function archHeading(site: ArchSite): number {
  // Driving in is against n. Heading h faces (-sin h, -cos h).
  return Math.atan2(site.pose.n[0], site.pose.n[2])
}

/** Share of the ring's opening that is sky for a driver on the way in, 0 to 1: on the side the picture shows (`front`), or on the way back. */
export function archOpeningSky(ground: ArchGround, site: ArchSite, front = true): number {
  const { p, n } = site.pose, way = front ? -1 : 1
  return outlookFrom(ground, p[0], p[2], n[0] * way, n[2] * way, archSillY(site), -Infinity, true)
}
