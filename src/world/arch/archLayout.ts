/**
 * World arch (#993): where a world's arch stands.
 *
 * `archSite` is a pure function of the ground it is given, so the same recipe and seed give the
 * same site on every client and the server and nothing is sent to agree on it. It needs no
 * three.js and no renderer.
 *
 * What it looks for, in order of what a player would notice:
 *  - 120 to 200 m from the landing, and farther only where no site that near will do (`STAGES`).
 *    A strict site within about 36 degrees of the way the landing faces, with no ground between
 *    them hiding the opening, is taken before any other, so a new arrival sees the arch, even at
 *    a taller plinth; only where the ground ahead has none does the search turn;
 *  - never on the landing, a road, a monument, a space base, a cavern or cave mouth, a natural
 *    arch or a ramp;
 *  - ground the plinth and its ramps can take up (the deck is filled down to the ground, may
 *    stand at most ARCH_DECK_MAX_PROUD above its low side, and each ramp must meet the ground
 *    within its length), 60 m of clear approach in front and 40 m of run-out behind;
 *    among those, the more level the better;
 *  - no crest between the landing and the plinth, so the whole arch stands in view from its own
 *    approach, and an outlook behind it: hills, cliffs or open sea standing over the horizon on
 *    the side away from the landing, because that is the way a driver comes out (`archExitPose`)
 *    and the picture the arch gives every other world of this one. Where that view is poor
 *    straight on, the arch may stand turned a little from the landing to face a better one
 *    (`TURNS`). It is never turned right round: the door pairs front with back, so what one
 *    world's arrivals would gain, drivers leaving it would lose on every other world;
 *  - dry ground on the landing's own land. Where a small island has none, the arch stands in
 *    the shallows with its sill above the surface and `wet` set, so the monolith builds its
 *    causeway. It is never under the surface of water or lava.
 *
 * Determinism across browsers and the room server: candidates lie on a whole-metre lattice
 * round the landing and are compared by height samples, sums and square roots, which are exact
 * in every engine. The only trigonometry is the landing's facing, rounded to sixteenths before
 * it is used, so a last-bit difference in `sin` cannot change which candidate wins.
 */
import { wrapCoord } from '../../../shared/wrap'
import { ROAD_DIST_CAP, SPAWN_BLEND_RADIUS, type TerrainData } from '../terrain/generate'
import { lavaSurfaceAt } from '../terrain/lava'
import { ROAD_FLAT_HALF } from '../terrain/roadConstants'
import { HeightSampler } from '../terrain/sampler'
import { isLandlocked } from '../terrain/settings'
import { materializationPointOf } from '../terrain/spawn'
import { ARCH_APPROACH, ARCH_FOOTPRINT_RADIUS, ARCH_RUNOUT, archFootprintRadiusFor } from './archClearing'
import {
  ARCH_DECK_BACK, ARCH_DECK_FRONT, ARCH_DECK_HALF_WIDTH, ARCH_OPENING_HEIGHT, ARCH_RAMP_MAX_LENGTH, ARCH_RAMP_SLOPE,
  type ArchSite,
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
 * The most a deck may stand proud where that keeps the arch ahead of the landing, metres. The
 * same kind of judgement (the lead, 24 December 2026): being ahead matters more to a player than
 * a metre of plinth, and the monolith terraces a deck over ARCH_DECK_MAX_PROUD.
 */
export const ARCH_DECK_MAX_PROUD_AHEAD = 6
/** How far the sill of a wet site stands above the liquid at rest, metres. */
export const ARCH_WET_FREEBOARD = 1.2
/** Nearest and farthest a site is wanted from the landing, metres. */
export const ARCH_NEAR = 120
export const ARCH_FAR = 200
/**
 * How far the search goes once no site ahead of the landing will do, metres, and how far where
 * even that has none. A public world's landing is its space base's and faces it, so the ground
 * ahead is always built on; within 200 m Alpine, Desert and Moon then had nothing but the last
 * resort, Alpine on a 14 m plinth (24 December 2026). A longer drive beats a tower.
 */
export const ARCH_WIDE = 320
export const ARCH_FARTHEST = 560
/**
 * How the arch may stand to the landing, as the cosine and sine of its turn: square on, or
 * 16 or 37 degrees to either side. Exact fractions (the 7-24-25 and 3-4-5 triangles), so every
 * engine turns it the same.
 */
const TURNS: readonly (readonly [number, number])[] = [[1, 0], [0.96, 0.28], [0.96, -0.28], [0.8, 0.6], [0.8, -0.6]]
/** What a turn costs a site, in points for each unit of its sine: square on unless the view gains. */
const TURN_COST = 12
/**
 * The ground in front of or behind the arch counts as a wall when it stands above the sill by
 * more than this step plus this grade times the distance from the opening.
 */
export const ARCH_WALL_STEP = 1.5
export const ARCH_WALL_GRADE = 0.3

/**
 * How far from the arrival point the ground is open without the arch doing anything: the
 * forest keeps SPAWN_BLEND_RADIUS clear of a pad (sceneryOccupancy.ts) and the corridor reaches
 * ARCH_APPROACH out from the arch. A site within this has no forest between the two. Farther
 * sites are allowed and cost a little by the metre; it is a preference, never a limit. Plants on
 * the way there are counted for what they are.
 */
export const ARCH_OPEN_REACH = SPAWN_BLEND_RADIUS + ARCH_APPROACH

/** How high over the ground the approaching player's eye is taken to be, metres: the chase camera's, about. */
const APPROACH_EYE = 3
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
/** The round planet's radius over the tile's side at the default roundness (curve.ts): 1 / (2 sqrt(pi) 0.75). */
const PLANET_SHARE = 0.37613

/** Liquid deeper than this over the ground cannot be driven through on wheels, metres. */
const WADE = 0.6
/** The deepest shallows a wet site may stand in, metres. */
const WET_MAX_DEPTH = 5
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
  /** The landing (the materialization pad): its place and the heading an arrival faces. */
  readonly landing: { readonly x: number; readonly z: number; readonly heading: number }
  /** The drivable surface at (x, z): the ground, or the ice sheet where the sea is frozen. */
  heightAt(x: number, z: number): number
  /** The liquid's surface at rest at (x, z), or -Infinity where the ground there is dry. */
  liquidAt(x: number, z: number): number
  /** Metres from (x, z) to the nearest edge of anything built or carved; negative inside one. */
  structureClearance(x: number, z: number): number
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

/** What the strict searches met, for reports and tests. Never read by the game. */
export interface ArchTally {
  /** Places all round the landing by why they were refused, square on, where none ahead would do. */
  around: Record<string, number>
  /** Places ahead of the landing by why they were refused; `ok` for those that qualified. */
  counts: Record<string, number>
  /** How far the deck would stand above its lowest ground at each place refused as too proud, metres. */
  proudRefused: number[]
  /** Places ahead that only the proud cap refused: everything else about them qualified. */
  nearMisses: { proud: number; distance: number; dirX: number; dirZ: number }[]
}

/** The site with how it was found, for reports and tests. */
export interface ArchSiteSearch {
  readonly site: ArchSite
  /** 0 strict dry site, 1 dry with a shorter or rougher approach, 2 in the shallows, 3 the least bad place. */
  readonly pass: 0 | 1 | 2 | 3
  /** True when the site is ahead of the landing and in plain sight of it. */
  readonly ahead: boolean
  /** 1 ahead and at most ARCH_DECK_MAX_PROUD proud, 2 ahead and at most ARCH_DECK_MAX_PROUD_AHEAD, 3 not ahead. */
  readonly rung: 1 | 2 | 3
  /** The radius the site keeps clear round its plinth, terraces included, metres. */
  readonly footprintRadius: number
  /** Forest plants within 8 m of the straight line from the arrival point to the corridor's start. */
  readonly standingOnLine: number
  /** Metres from the landing to the opening's centre. */
  readonly distance: number
  /** Unit direction from the landing to the arch on the ground (x, z). */
  readonly dirX: number
  readonly dirZ: number
  /** Metres of ground standing over the sight line from the approach to the plinth's front edge; 0 when none does. */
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

  // Everything built or carved that the arch must not stand on, as discs.
  const discs: number[] = []
  const disc = (x: number, z: number, r: number) => {
    if (Number.isFinite(x) && Number.isFinite(z) && Number.isFinite(r)) discs.push(x, z, r)
  }
  const m = data.monument
  if (m) disc(m.x, m.z, m.radius * Math.max(1, m.scale) + 12)
  // What stands there, not the graded apron round it: that is smooth open ground, the best there is.
  for (const b of data.spaceBases ?? []) disc(b.x, b.z, Math.max(b.footprintRadius, b.plinthRadius) + 12)
  for (const c of data.caverns ?? []) {
    disc(c.centreX, c.centreZ, c.clearRadius + 8)
    disc(c.x, c.z, 30)
  }
  for (const c of data.caves ?? []) disc(c.x, c.z, c.depthBack + c.depthFront + 20)
  for (const a of data.arches ?? []) disc(a.x, a.z, a.halfSpan + a.pierRadius + 20)
  for (const a of data.architectures ?? []) disc(a.x, a.z, a.radius * Math.max(1, a.scale) + 10)

  const spot = materializationPointOf(sampler)
  const landing = { x: spot.x, z: spot.z, heading: spot.heading }

  // Trees within reach of any candidate, so scoring can prefer open ground.
  const standing: number[] = []
  const trees = data.trees
  const reach = sq(ARCH_FARTHEST + 140)
  for (let i = 0; i + 4 < trees.length; i += 5) {
    const dx = wrapCoord(trees[i] - landing.x, size), dz = wrapCoord(trees[i + 2] - landing.z, size)
    if (dx * dx + dz * dz < reach) standing.push(trees[i], trees[i + 2])
  }

  const res = data.resolution
  const invCell = 1 / data.cell
  const roadDist = data.roadDist
  return {
    size,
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
      return best
    },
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
 * within a hundred metres.
 */
function outlookFrom(g: ArchGround, x: number, z: number, nx: number, nz: number, sill: number): number {
  const rx = -nz, rz = nx, eye = sill + APPROACH_EYE
  const fall = 1 / (2 * PLANET_SHARE * g.size)
  // The bare horizon's own dip, from this eye over ground at the sill: rise per metre.
  const bare = -2 * Math.sqrt(APPROACH_EYE * fall)
  let sum = 0
  for (const k of OUTLOOK_FAN) {
    const inv = 1 / Math.sqrt(1 + k * k)
    const dx = (nx + rx * k) * inv, dz = (nz + rz * k) * inv
    let skyline = bare, sea = false
    for (let d = OUTLOOK_FROM; d <= OUTLOOK_TO; d += OUTLOOK_STEP) {
      const px = x + dx * d, pz = z + dz * d
      const liquid = g.liquidAt(px, pz)
      const wet = liquid > -Infinity
      const rise = ((wet ? liquid : g.heightAt(px, pz)) - eye - d * d * fall) / d
      // Sea in sight: its surface is not behind anything nearer.
      if (wet && rise >= skyline - 0.01) sea = true
      if (rise > skyline) skyline = rise
    }
    sum += Math.max(sea ? OUTLOOK_SEA : 0, Math.min(1, (skyline - bare) / OUTLOOK_FULL))
  }
  return sum / OUTLOOK_FAN.length
}

/** One sweep of the lattice: how strict, which places, and how proud a deck it takes. */
interface Stage {
  readonly pass: 0 | 1 | 2 | 3
  /** Take only sites ahead of the landing and in plain sight of it. */
  readonly ahead: boolean
  readonly proudCap: number
  /** Metres from the landing. Every stage stays more than 100 m from it. */
  readonly near: number
  readonly far: number
  readonly rung: 1 | 2 | 3
}
/**
 * The order, the same on every world; the first with any site decides. Being ahead of the
 * landing, where a new arrival sees the arch, matters more than a metre of plinth, and a sound
 * site a drive away matters more than a poor one close by.
 */
const STAGES: readonly Stage[] = [
  { pass: 0, ahead: true, proudCap: ARCH_DECK_MAX_PROUD, near: ARCH_NEAR, far: ARCH_FAR, rung: 1 },
  { pass: 0, ahead: true, proudCap: ARCH_DECK_MAX_PROUD_AHEAD, near: ARCH_NEAR, far: ARCH_FAR, rung: 2 },
  { pass: 0, ahead: false, proudCap: ARCH_DECK_MAX_PROUD, near: ARCH_NEAR, far: ARCH_WIDE, rung: 3 },
  { pass: 0, ahead: false, proudCap: ARCH_DECK_MAX_PROUD, near: ARCH_WIDE, far: ARCH_FARTHEST, rung: 3 },
  { pass: 1, ahead: false, proudCap: ARCH_DECK_MAX_PROUD, near: 110, far: ARCH_WIDE, rung: 3 },
  { pass: 2, ahead: false, proudCap: ARCH_DECK_MAX_PROUD, near: 110, far: ARCH_WIDE, rung: 3 },
  { pass: 3, ahead: false, proudCap: ARCH_DECK_MAX_PROUD, near: 105, far: ARCH_WIDE, rung: 3 },
]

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
  const { pass, ahead, proudCap } = stage
  const toLandX = wrapCoord(g.landing.x - x, size), toLandZ = wrapCoord(g.landing.z - z, size)
  const dist = Math.sqrt(toLandX * toLandX + toLandZ * toLandZ)
  if (!(dist >= stage.near && dist <= stage.far)) return Infinity
  // The front faces back toward the landing, give or take the turn: n points out of the front face.
  const lx = toLandX / dist, lz = toLandZ / dist
  const [turnCos, turnSin] = TURNS[turn]
  const nx = lx * turnCos - lz * turnSin, nz = lx * turnSin + lz * turnCos
  const rx = -nz, rz = nx
  const last = pass === 3
  // How well the site lies in the direction the landing faces, in sixteenths (see the header).
  const align = Math.round((-lx * faceX - lz * faceZ) * 16) / 16
  const inFront = align >= AHEAD_ALIGN
  if (ahead && !inFront) return Infinity
  // Set once a place has been counted as too proud and is only being followed for the report.
  let muted = false
  const met = tally && (ahead ? tally.counts : tally.around)
  const out_ = (why: string): number => {
    if (met && !muted) met[why] = (met[why] ?? 0) + 1
    return Infinity
  }

  // The plinth: level, clear of built things and roads, and dry or in the shallows.
  const clearance = g.structureClearance(x, z)
  const road = g.roadDistance(x, z)
  const roadNeed = ROAD_FLAT_HALF + ARCH_FOOTPRINT_RADIUS
  let penalty = 0
  if (clearance < ARCH_FOOTPRINT_RADIUS) { if (!last) return out_('built'); penalty += 200 + (ARCH_FOOTPRINT_RADIUS - clearance) }
  if (road < roadNeed) { if (!last) return out_('road'); penalty += 120 + (roadNeed - road) }

  // Under the whole deck: the sill is its highest ground, so no ground stands through the deck.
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
      const l = g.liquidAt(px, pz)
      if (l > liquid) liquid = l
      if (l - h > depth) depth = l - h
    }
  }
  const wet = depth > 0
  const relief = hMax - hMin
  // Uneven ground is the plinth's job, up to the height a deck may stand proud of its low side.
  if (pass === 0) {
    if (wet) return out_('wet')
    if (relief > proudCap) {
      // Counted as refused; ahead it is followed on only to report whether the cap alone refused it.
      out_('uneven')
      if (!(tally && ahead)) return Infinity
      tally.proudRefused.push(relief)
      muted = true
    }
  }
  else if (pass === 1) { if (wet || relief > ARCH_DECK_MAX_PROUD) return Infinity }
  else if (pass === 2) { if (!wet || depth > WET_MAX_DEPTH || relief > ARCH_DECK_MAX_PROUD) return Infinity }
  else penalty += depth * 6 + Math.max(0, relief - ARCH_DECK_MAX_PROUD) * 4
  const sill = wet ? Math.max(hMax, liquid + ARCH_WET_FREEBOARD) : hMax
  // A deck that steps down in terraces stands on a wider footing: roads and built things keep
  // clear of that, not of the plain deck checked above.
  const footprint = archFootprintRadiusFor(sill - hMin, wet)
  if (footprint > ARCH_FOOTPRINT_RADIUS) {
    if (clearance < footprint) { if (!last) return out_('built'); penalty += 200 + (footprint - clearance) }
    if (road < ROAD_FLAT_HALF + footprint) { if (!last) return out_('road'); penalty += 120 + (ROAD_FLAT_HALF + footprint - road) }
  }

  // The approach in front and the run-out behind: no wall, no drop-off, nothing built in the way.
  const frontLen = pass === 1 ? 32 : ARCH_APPROACH
  const backLen = pass === 1 ? 20 : ARCH_RUNOUT
  let rough = 0, wade = 0, samples = 0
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
        const built = g.structureClearance(px, pz) < 2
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

  // The way from the landing: on the same land (no water to cross), and in sight.
  let crossings = 0, hidden = 0
  const eyeA = g.heightAt(g.landing.x, g.landing.z) + 2
  const eyeB = sill + ARCH_OPENING_HEIGHT * 0.5
  // Turned, the way from the landing is not the approach just walked, so look from the footprint on.
  for (let d = (turn === 0 ? ARCH_APPROACH : ARCH_FOOTPRINT_RADIUS) + LATTICE; d < dist - 26; d += LATTICE) {
    const px = x + lx * d, pz = z + lz * d
    const h = g.heightAt(px, pz)
    if (g.liquidAt(px, pz) - h > WADE) crossings++
    const t = d / dist
    if (h > eyeB + (eyeA - eyeB) * t) hidden++
  }
  if (pass === 0 && crossings > 0) return out_('waterBetween')
  if (ahead && hidden > 0) return out_('hidden')

  const smooth = penalty
    + (1 - align) * 22
    + Math.abs(turnSin) * TURN_COST
    + relief * 4
    + (samples > 0 ? rough / samples : 0) * 60
    + hidden * 5
    + (wade + crossings) * 3
    + Math.abs(dist - 130) * 0.08
    + Math.max(0, dist - ARCH_OPEN_REACH) * 0.12
    + (wet ? depth * 3 : 0)
    + tie
  // Plants and views only ever add to a score, and take the longest to measure.
  if (!tally && smooth >= beat) return Infinity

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

  if (muted) {
    tally?.nearMisses.push({ proud: relief, distance: dist, dirX: -lx, dirZ: -lz })
    return Infinity
  }
  if (met) met.ok = (met.ok ?? 0) + 1
  // An open line from the arrival point is worth more than any other term: uncapped.
  const plain = smooth + Math.min(crowd, 40) * 1.5 + onLine * 1.5
  if (plain >= beat) return Infinity
  // From the landing, from the approach, and from the side a driver comes out on and turns back to.
  const crest = Math.max(
    crestOver(g, x, z, nx, nz, sill, ARCH_DECK_FRONT, x + lx * dist, z + lz * dist),
    crestOver(g, x, z, nx, nz, sill, ARCH_DECK_FRONT, x + nx * ARCH_APPROACH, z + nz * ARCH_APPROACH),
    crestOver(g, x, z, -nx, -nz, sill, ARCH_DECK_BACK, x - nx * ARCH_RUNOUT, z - nz * ARCH_RUNOUT),
  )
  const outlook = outlookFrom(g, x, z, -nx, -nz, sill)
  const score = plain + crest * CREST_COST + (1 - outlook) * OUTLOOK_COST
  out.x = x; out.z = z; out.nx = nx; out.nz = nz; out.lx = lx; out.lz = lz; out.dist = dist
  out.sill = sill; out.groundY = hMin; out.wet = wet; out.score = score; out.onLine = onLine
  out.crest = crest; out.outlook = outlook
  return score
}

/**
 * Find the arch's site and say how it was found. `recipe` and `seed` only vary the search
 * between worlds (the lattice's offset and the order of equal candidates); the ground decides.
 * Always returns a finite, canonical site.
 */
export function archSiteSearch(ground: ArchGround, recipe: string, seed: number, tally?: ArchTally): ArchSiteSearch {
  const size = ground.size
  const salt = (textHash(`mira.arch:${recipe}`) ^ (Number.isFinite(seed) ? Math.floor(seed) : 0)) | 0
  const lx = Number.isFinite(ground.landing.x) ? ground.landing.x : 0
  const lz = Number.isFinite(ground.landing.z) ? ground.landing.z : 0
  const heading = Number.isFinite(ground.landing.heading) ? ground.landing.heading : 0
  // Heading h faces (-sin h, -cos h).
  const faceX = -Math.sin(heading), faceZ = -Math.cos(heading)
  const originX = Math.round(lx) + (hash32(salt, 1, 0) % LATTICE)
  const originZ = Math.round(lz) + (hash32(salt, 2, 0) % LATTICE)

  const trial: Candidate = { x: 0, z: 0, nx: 0, nz: 1, lx: 0, lz: 1, dist: 0, sill: 0, groundY: 0, wet: false, score: Infinity, onLine: 0, crest: 0, outlook: 0 }
  const best: Candidate = { ...trial }
  let found: Stage | null = null
  for (const stage of STAGES) {
    // The report counts the strict stages of the nearer ring, once each.
    const counted = stage.pass === 0 && stage.rung !== 2 && stage.near === ARCH_NEAR
    const reachCells = Math.ceil(stage.far / LATTICE) + 1
    for (let iz = -reachCells; iz <= reachCells; iz++) {
      for (let ix = -reachCells; ix <= reachCells; ix++) {
        const x = originX + ix * LATTICE, z = originZ + iz * LATTICE
        const tie = hash32(salt, ix, iz) / 4294967296
        for (let turn = 0; turn < TURNS.length; turn++) {
          const score = consider(ground, stage, turn, x, z, tie, faceX, faceZ, trial, best.score, counted && turn === 0 ? tally : undefined)
          if (score < best.score) Object.assign(best, trial)
        }
      }
    }
    if (best.score < Infinity) { found = stage; break }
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
  }
  const site: ArchSite = {
    pose: {
      p: [wrapCoord(best.x, size), best.sill + ARCH_OPENING_HEIGHT * 0.5, wrapCoord(best.z, size)],
      n: [best.nx, 0, best.nz],
      up: [0, 1, 0],
    },
    groundY: best.groundY,
    wet: best.wet,
  }
  return { site, pass: found?.pass ?? 3, ahead: found?.ahead ?? false, rung: found?.rung ?? 3, footprintRadius: archFootprintRadiusFor(best.sill - best.groundY, best.wet), standingOnLine: best.onLine, crest: best.crest, outlook: best.outlook, outlookBack: outlookFrom(ground, best.x, best.z, best.nx, best.nz, best.sill), distance: best.dist, dirX: -best.lx, dirZ: -best.lz }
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
