/**
 * Approach roads that arrive (#1009).
 *
 * This is how every world's outer roads are laid. Until 24 December 2026 it sat behind a world
 * setting beside the roads it replaced; those are gone (the owner ruled out a switch that keeps
 * old ground), and a saved world gets these roads when it is next built.
 *
 * The outer roads used to run from seven fixed points on the spawn ring inward to the foot ring.
 * Those points were spawn pads until 3 December 2026. Since then nothing stands there, the ground
 * is no longer levelled or kept clear, and the planner still pinned each road's outer end to the
 * old pad height: a trench into whatever high ground the point fell on, stopping dead. The owner,
 * 24 December 2026: "roads that lead into dead-end box canyons on several worlds".
 *
 * Here a road is planned from the ground. From the foot ring, in each of the seven directions, a
 * least-cost search over an 8 m lattice of the finished shape finds what a graded road can reach,
 * and the road is laid only if it arrives somewhere. In order:
 *
 *   coast      the sea's edge, on a world with a sea
 *   circuit    out from the foot ring and home to it further round, where there is ground to
 *              drive and nowhere to arrive
 *   join       the neighbouring approach, well out from the foot ring, so the two make a loop
 *   viewpoint  open ground that stands above its surroundings
 *   meadow     a broad level floor: most of the ground for 100 m around is gentle and can be
 *              driven onto from the road. A canyon floor is too narrow to count.
 *   loop       with the next direction, where neither has a road yet: out from the foot ring,
 *              across to the neighbour's side and back in, so the two share one road over
 *              whatever pass lies between them
 *
 * A viewpoint or meadow road ends in a level turnout (data.roadTurnouts). A direction with none
 * of these gets no road, and data.roadRefusals says how far the search got and why. Where a join with the neighbouring direction exists
 * only on ground too steep to grade, the crossing's high point is recorded in data.roadSaddles for
 * a later pass that eases passes.
 *
 * A road's height follows the ground under it. The search refuses a step steeper than a road may
 * be and charges for side slope, so the line contours where it must.
 *
 * Integer and IEEE arithmetic only (no trigonometry), like the rest of the planner: the room
 * server and every client must lay the same roads.
 */
import { FOOT_RING, SEA_LEVEL, SPAWN_BLEND_RADIUS, type TerrainData } from './generate'
import { smoothstep } from './noise'
import { distanceToPolylineCapped, sq } from './raster'
import { MAX_GRADE, ROAD_FLAT_HALF, ROAD_SHOULDER, ROAD_WIDTH } from './roadConstants'
import { RoadHeap } from './roadHeap'
import { footRadius, profile, smoothPlan, type Road, type RoadPoint } from './roads'
import type { HeightSampler } from './sampler'
import { KIND_ALPINE, hasMarsOceans, isLandlocked } from './settings'
import { turnoutRoadDist, turnoutShapes } from './turnoutPaint'

/** A crossing between two approach directions that exists but is too steep to grade. */
export interface RoadSaddle {
  /** The crossing's highest point. */
  x: number
  y: number
  z: number
  /** Where the crossing leaves the foot ring, and where it reaches the neighbouring direction. */
  from: { x: number; z: number }
  to: { x: number; z: number }
  /** The steepest step along it, rise over run. */
  grade: number
}

/** A level turning place at the end of a road that arrives at a viewpoint. */
export interface RoadTurnout {
  x: number
  y: number
  z: number
  radius: number
  /** Cut into a hillside: the ground round it is battered back to it, not blended over a shoulder. */
  bench?: boolean
  /** The summit's, on a planet whose rim road is flagstone and a world that has no rim road: it wears the flagstone. */
  surface?: 'causeway'
}

/**
 * The place the summit road ends at. Where none fits (`refused` says what the nearest fit
 * lacked) the top is left classic: the climb and the spur are laid as they always were.
 */
export interface RoadSummit {
  x: number
  y: number
  z: number
  radius: number
  /**
   * Where it stands: at the spur's end, back along the spur, or at the landing with no spur laid,
   * there on level ground or on a bench cut into the mountainside; or lower, where the summit
   * road now ends: on a shoulder (a bench beside the climb), on the outside of a hairpin, or in
   * a lay-by (the place on the road itself, the road level through it and ending at its far edge).
   * 'classic': no place fits within 120 m of the landing, and the climb and spur are laid as the
   * classic roads lay them (`refused` says what the nearest fit lacked).
   */
  where: 'end' | 'spur' | 'landing' | 'bench' | 'shoulder' | 'hairpin' | 'layby' | 'classic'
  /** A shoulder: how far down the climb from the landing it stands, metres. The climb above is not laid. */
  back?: number
  /** A place below the landing: how far under the landing's height it stands, metres. */
  drop?: number
  /**
   * Every point tried down the climb, in order, with the nearest fit there: how far back, the
   * fill and cut face it would take, the open share of its horizon, how far its cut would stand
   * off the crater (negative: into it), and why it was refused (absent on the one taken).
   */
  tried?: { back: number; hairpin: boolean; layby?: boolean; fill: number; face: number; view: number; lip: number; why?: string }[]
  /** A bench: the height of the cut face behind it and the depth of fill at its outer edge, metres. */
  face?: number
  fill?: number
  /**
   * A lay-by: how high the ground stands over the place at the hill side edge of the road's flat,
   * metres. That wall is the climb's own cutting, not the place's, and is not held to the cut
   * limit; it is recorded because a driver arriving sees it all the same.
   */
  wall?: number
  /**
   * A bench or lay-by: the step left where its grading runs out, metres, on the fill side and the
   * cut side. On ground steeper than a bank or a face lies, the bank or face never meets the
   * mountain, and the grading stops at its reach with this much between it and the ground beyond.
   */
  stepFill?: number
  stepCut?: number
  /** The cut and fill it takes to level, metres: highest less lowest natural ground under the disc. */
  relief: number
  /** The widest unbroken share of the circumference from which the ground falls away, 0 to 1. */
  view: number
  /** Spur left unlaid beyond a turnout on the spur, metres. */
  cut: number
  refused?: string
}

/**
 * One ramp strip as the ramp placer left it (architectureLayout.ts): its open end, the way it
 * runs, the barrier distance its check used, what the check said on the ground as graded, and how
 * many times the ramps had been placed afresh by then. For the census, which runs the same check
 * again on the finished world to tell a check that differs from the classifier from ground that a
 * later pass moved.
 */
export interface RoadApronCheck {
  x: number
  z: number
  dx: number
  dz: number
  back: number
  walled: boolean
  rounds: number
}

/** A direction that got no road, and why: for the census, and for whoever tunes the ground. */
export interface RoadRefusal {
  /** Route anchor index, 1 to 7, or 0 for the summit turnout. */
  index: number
  /** Ground a road could reach from the foot ring in this direction, hectares. */
  reachable: number
  /** The furthest of it beyond the foot ring, metres. */
  furthest: number
  /**
   * 'box canyon': open ground runs out from the ring and ends hemmed by cliff, so a road there
   * would be the dead end this module exists to prevent (the ground is at fault, not the road).
   * 'no target': nothing to arrive at within reach. Otherwise what was wrong with the last line tried.
   */
  why: string
}

/** Where the planner's time went on one world, milliseconds on the clock. For the census only. */
export interface RoadPlanStats {
  /** Searches run (kept ones are not counted again), their time, and the lattice points they settled. */
  searches: number
  searchMs: number
  settled: number
  /** The dearest search cost any laid road ends at: what a limit on the search must stay above. */
  longestCost: number
  /** Time by stage of the roads pass and round of the planner, searches included. */
  ms: Record<string, number>
  /** When the last stage ended. */
  at: number
}

/**
 * Close a stage of the roads pass: the time since the last call goes under `name`. Without a name
 * it only starts the clock. The census prints the result; nothing in the game reads it.
 */
export function planLap(data: TerrainData, name?: string): void {
  const now = performance.now()
  const stats = (data.roadPlanStats ??= { searches: 0, searchMs: 0, settled: 0, longestCost: 0, ms: {}, at: now })
  if (name) stats.ms[name] = (stats.ms[name] ?? 0) + now - stats.at
  stats.at = now
}

declare module './generate' {
  interface TerrainData {
    /** Where the outer road planner's time went (roadArrivals.ts). */
    roadPlanStats?: RoadPlanStats
    /** Directions left without an outer road (roadArrivals.ts). */
    roadRefusals?: RoadRefusal[]
    /** Viewpoint turnouts at road ends (roadArrivals.ts). */
    roadTurnouts?: RoadTurnout[]
    /** The place the summit road ends at, or why there is none (roadArrivals.ts). */
    roadSummit?: RoadSummit
    /**
     * The summit rim line: the spur off the summit landing as the planner draws it, whether or
     * not it is laid as a road. On a classic top it is the laid 'rim' road itself. With
     * roads that arrive the laid road may stop short of it or not exist (roadSummit says), and
     * this stays whole, so passes that take their bearings from the line (the Alpine ascent and
     * valley) read the same line either way. Never painted, never driven from this field.
     */
    summitRim?: Road
    /** What the ramp placer's own check made of each strip it laid (architectureLayout.ts). */
    roadApronChecks?: RoadApronCheck[]
    /** Crossings too steep for a road, for a pass that eases them (roadArrivals.ts). */
    roadSaddles?: RoadSaddle[]
  }
}

/**
 * How far a road's plan may stand off the level of a turnout it passes, metres. The disc is
 * levelled after the roads, so a road over its edge at another height is cut by it.
 */
const PASSING_STEP = 0.5
/** The first turnout this road's level strip crosses at another height, not counting one it ends in. */
export function crossedTurnout(points: readonly RoadPoint[], turnouts: readonly RoadTurnout[]): RoadTurnout | undefined {
  return turnouts.find((t) => {
    const off = (p: RoadPoint) => sq(p.x - t.x) + sq(p.z - t.z)
    if (off(points[0]) < sq(t.radius) || off(points[points.length - 1]) < sq(t.radius)) return false
    return points.some(p => off(p) < sq(t.radius + ROAD_FLAT_HALF) && Math.abs(p.y - t.y) > PASSING_STEP)
  })
}

/** Lattice spacing, metres. */
export const LS = 8
/** The steepest step the search takes: under the cap, to leave the profile room to smooth. */
export const SEARCH_GRADE = 0.17
/** Side slope beyond which a bench would leave a wall beside the road. */
export const SEARCH_CROSS = 0.55
/** The loosened limits used only to find a saddle worth easing. */
const SADDLE_GRADE = 0.5
const SADDLE_CROSS = 1.2
/** A road keeps this far from the main climb and from other approaches, except where it joins. */
export const ROAD_CLEAR = 44
/** The furthest a road's surface may sit from the natural ground: no trench, no causeway. */
export const MAX_EARTHWORK = 9
export const TURNOUT_RADIUS = 16
/**
 * The summit turnout may shrink to this where 16 m finds no ground. The longest wheeled builds are
 * the six wheelers (4.4 m from the first axle to the last, Cyber.ts and omegaChassis.ts). At the
 * 25 degrees they steer in ordinary driving the rear axle follows a circle of 4.4 / tan 25 = 9.4 m,
 * and the outer front corner sweeps about 11.5 m: a 23 m circle, which fits a 24 m disc without
 * reversing at all. At the creep lock (29 degrees, rears turned against the fronts) it is tighter.
 * Worked from the steering limits, not driven.
 */
export const SUMMIT_RADIUS_LEAST = 12
/** The most natural relief a summit place may level: a cut and a fill of 3 m at its edges. */
export const SUMMIT_RELIEF = 6
/** The summit turnout stands at least this far along the spur from the landing, metres. */
const SUMMIT_ARC_LEAST = 24
/** Bearings the ground round a summit turnout is read on, and how many in a row make a view. */
const SUMMIT_BEARINGS = 24
/**
 * Level a bench and lay its faces back. Inside the disc the ground is the bench. Beyond a 2 m
 * verge the ground may stand no higher than a face rising at BENCH_BATTER from the verge, and no
 * lower than a bank falling at BENCH_BANK from it: ground already between the two is left alone,
 * so the faces run out into the mountain where they meet it and nothing is cut to a slot.
 */
/** How far beyond its verge a bench's faces and banks are graded, metres (a cell more in practice). */
function benchRunOut(): number {
  return Math.max(BENCH_FACE / BENCH_BATTER, BENCH_FILL / (BENCH_BANK - 0.6))
}
function gradeBench(data: TerrainData, t: RoadTurnout): void {
  const { heights, roadDist, resolution: n, cell: c } = data
  const half = data.size / 2
  const verge = t.radius + BENCH_VERGE
  const reach = verge + benchRunOut() + c
  const i0 = Math.max(0, Math.floor((t.x - reach + half) / c)), i1 = Math.min(n - 1, Math.ceil((t.x + reach + half) / c))
  const j0 = Math.max(0, Math.floor((t.z - reach + half) / c)), j1 = Math.min(n - 1, Math.ceil((t.z + reach + half) / c))
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
    const d = Math.sqrt(sq(i * c - half - t.x) + sq(j * c - half - t.z))
    if (d >= reach) continue
    const k = j * n + i
    const out = Math.max(0, d - verge)
    // A road already graded here (the climb running in) keeps its own height outside the disc.
    if (d > t.radius && roadDist[k] <= ROAD_FLAT_HALF) continue
    const high = t.y + out * BENCH_BATTER, low = t.y - out * BENCH_BANK
    if (heights[k] > high) heights[k] = high
    else if (heights[k] < low) heights[k] = low
    const asRoad = Math.max(0, d - (t.radius - ROAD_FLAT_HALF))
    if (d <= t.radius) {
      if (asRoad < roadDist[k]) roadDist[k] = asRoad
    } else if (d <= verge + 0.75 && roadDist[k] > ROAD_FLAT_HALF + 1) {
      // The verge, and the cell past it that a wheel at the disc's edge still stands on, are the
      // place's own ground: marked a metre off a road's flat, which is as near as the passes that
      // follow may reshape ground. Left unmarked, the lava pass raised those cells by up to 3.5 m
      // on two Archipelago worlds and the place finished out of level (24 December 2026).
      roadDist[k] = ROAD_FLAT_HALF + 1
    }
  }
}

/**
 * A bench at the summit landing. Its cut face lies back no steeper than BENCH_BATTER (rise over
 * run, about 50 degrees) and is refused over BENCH_FACE metres high; its fill lies at BENCH_BANK
 * (about 38 degrees, the banks of the climb) and is refused over BENCH_FILL metres deep.
 */
export const BENCH_BATTER = 1.19
export const BENCH_BANK = 0.78
export const BENCH_FACE = 14
export const BENCH_FILL = 4
/**
 * How far below the landing the summit place may stand, metres of road. Past that it is not a
 * summit place: a search to the foot of the climb (tried 24 December 2026) put Volcanic's
 * "summit" 1487 m down the road at 16 m of height with the climb above it unlaid. Where nothing
 * fits within this, the top is left as the classic roads lay it.
 */
const SHOULDER_BACK = 120
/** Level ground kept round a bench beyond its disc, metres, before its faces begin. */
const BENCH_VERGE = 2
/** The road comes into a bench level over this many metres: the verge, a cell and a half, and the 8 m its end stands inside. */
const BENCH_RUN_IN = 12
const LIP = 'the cut would breach the crater lip'
/**
 * A lay-by: the summit place on the road itself, where no bench fits beyond the road's end or
 * beside it. A bench is 24 m of new ground across the mountainside, and on a 45 degree face that
 * is 24 m of relief to cut and fill. A lay-by's disc stands LAYBY_OFF to the view side of the
 * centreline, so the road's own flat (9.5 m either side) is most of it and the mountain gives
 * only the strip beyond. The road ends at the disc's far edge and runs level through it and the
 * ring just outside, LAYBY_RUN metres in all (measured 24 December 2026 on Volcanic, Obsidian and
 * Ares seed 349433, where every bench within 120 m of the landing overran: tools/summit-cross-section.ts).
 */
const LAYBY_OFF = 3
const LAYBY_RUN = 28
/**
 * For tools/summit-place-search.ts only: the search for a place below the landing with its
 * limits of reach lifted, to print what the mountain would allow. No build writes this. `back` is
 * how far down the climb a place is looked for, `radius` the disc, `off` how far a lay-by stands
 * to the view side, `atEnd` puts a lay-by's centre on the road's last point (with a radius of
 * the road's own half flat and no offset that is a road simply ending level, nothing widened),
 * and the four switches say which kinds of place are tried.
 */
export const SUMMIT_PROBE = { back: SHOULDER_BACK, radius: SUMMIT_RADIUS_LEAST, off: LAYBY_OFF, atEnd: false, bench: true, hairpin: true, shoulder: true, layby: true }
/** The share of the circumference that must be open, unbroken, for a summit place to have a view. */
export const SUMMIT_VIEW = 0.25
/** A meadow: this share of the lattice within MEADOW_REACH steps is gentle ground the road reaches. */
const MEADOW_REACH = 12
const MEADOW_SHARE = 0.6
const GENTLE = 0.12
export const DI = [1, -1, 0, 0, 1, 1, -1, -1]
export const DJ = [0, 0, 1, -1, 1, -1, 1, -1]
export const DLEN = [LS, LS, LS, LS, LS * Math.SQRT2, LS * Math.SQRT2, LS * Math.SQRT2, LS * Math.SQRT2]
/** cos of 23, 37 and 60 degrees: how far off its direction a road may end, search, and seek a saddle. */
/** The deepest cutting or fill a search through cuttings may plan, metres from the natural ground. */
const CUT_DEPTH = 4
/** How far down a beach the sea may lie from a coast road's end, in lattice steps (80 m). */
const BEACH_STEPS = 10
/** The longest stretch of a searched line one chord may replace, in lattice points (about 320 m). */
export const TAUT_SPAN = 40
/**
 * Passes of smoothPlan over a line sampled every 4 m. Ten round a corner over about 12 m, which
 * is what the planner did before lines were pulled taut; sixty round it over about 30 m.
 */
export const ROUND_TIGHT = 10
export const ROUND_WIDE = 60
/**
 * A road search runs until it has settled everything it can reach. A limit was tried on
 * 24 December 2026 (stop at 3900 of cost, a quarter above the dearest road laid on the 120 census
 * worlds, 3114 on Ares) and taken out again: the roads were identical, the points settled fell on
 * one kind of ten by a tenth of a thousand, and the cold roads pass moved by run to run noise
 * (two kinds 5 ms down, three 5 ms up). A world is 2048 m across, so a search has covered what
 * it can reach long before any limit worth setting.
 */
const SEARCH_REACH = Infinity
const DOT_END = 0.92
const DOT_SEARCH = 0.8
const DOT_SADDLE = 0.5

/**
 * Plan a road level through the turnout it ends at (#1009).
 *
 * A turnout is a level disc graded after the roads are flattened. A road used to be planned
 * sloping all the way to its last point, the disc's centre. The disc then levelled the last
 * 16 m of it, and the rise the road had over its last 28 m was pressed into the 12 m skirt:
 * about 2.3 times the planned grade there. A summit spur planned at 6 degrees finished at 17 on
 * the collider (Swamp 417, 24 December 2026), and the rule is 15.
 *
 * `points` end at the disc: at their first point where `atStart`, else at their last. From that
 * end every point inside the disc stands at `level`. From the disc's edge outward each height
 * is held within MAX_GRADE of the one before it until the heights meet the profile the road
 * already had, so what the level stretch gave up is taken back at the road's own limit. The
 * place does not move and nor does the road's far end.
 */
export function levelThroughDisc(points: RoadPoint[], atStart: boolean, x: number, z: number, radius: number, level: number): void {
  const n = points.length
  const at = (k: number) => points[atStart ? k : n - 1 - k]
  let k = 0
  for (; k < n - 1 && sq(at(k).x - x) + sq(at(k).z - z) < radius * radius; k++) at(k).y = level
  if (k === 0) return
  // The first point outside: the ramp starts at the disc's edge, not at the last point inside.
  const first = at(k)
  const rise = MAX_GRADE * (Math.sqrt(sq(first.x - x) + sq(first.z - z)) - radius)
  if (first.y > level + rise) first.y = level + rise
  else if (first.y < level - rise) first.y = level - rise
  else return
  for (k++; k < n - 1; k++) {
    const p = at(k), q = at(k - 1)
    const lim = MAX_GRADE * Math.sqrt(sq(p.x - q.x) + sq(p.z - q.z))
    if (p.y > q.y + lim) p.y = q.y + lim
    else if (p.y < q.y - lim) p.y = q.y - lim
    else return
  }
}

/**
 * Plan every road that ends inside a turnout level through its disc, whatever order the two
 * were built in (#1009). Call once every road is planned and before flattenRoads.
 *
 * A turnout's own road is levelled where the turnout is made. A road planned afterwards knows
 * nothing of it: a hill road hung from the foot ring 10 m from the ring's open end, inside the
 * overlook there, came down to the ring at its full grade, and the disc levelled its last 8 m
 * into a 1.5 m step at the disc's edge, 17 degrees on the collider (Volcanic 417, 24 December
 * 2026). The same rule is applied here to any road's end, so it holds for roads not yet thought
 * of. A road already level through its disc is left exactly as it is.
 *
 * A hill road's last step may be up to 24 m long (it runs straight to its far end once close);
 * it is first cut into steps of 4 m so that the disc's edge falls between two points near it.
 */
export function levelRoadEndsInTurnouts(data: TerrainData): void {
  for (const t of data.roadTurnouts ?? []) {
    if (t.bench) continue
    for (const road of data.roads) {
      if (road.closed || road.points.length < 2) continue
      for (const atStart of [true, false]) {
        const pts = road.points
        const end = atStart ? pts[0] : pts[pts.length - 1]
        if (sq(end.x - t.x) + sq(end.z - t.z) >= sq(t.radius)) continue
        // Walk in from the end while still near the disc, splitting any long step met.
        const near = sq(t.radius + 8)
        for (let k = 0; k < pts.length - 1; k++) {
          const ia = atStart ? k : pts.length - 1 - k
          const ib = atStart ? k + 1 : pts.length - 2 - k
          const a = pts[ia], b = pts[ib]
          if (sq(a.x - t.x) + sq(a.z - t.z) >= near) break
          const len = Math.sqrt(sq(b.x - a.x) + sq(b.z - a.z))
          const parts = Math.ceil(len / 4 - 1e-9)
          if (len <= 6 || parts < 2) continue
          const mid: RoadPoint[] = []
          for (let q = 1; q < parts; q++) {
            // From the lower index to the higher, so the points stay in the road's order.
            const lo = atStart ? a : b, hi = atStart ? b : a
            const u = q / parts
            mid.push({ x: lo.x + (hi.x - lo.x) * u, y: lo.y + (hi.y - lo.y) * u, z: lo.z + (hi.z - lo.z) * u })
          }
          pts.splice(Math.max(ia, ib), 0, ...mid)
          // (The next step in from the end is now the first of the new short ones.)
        }
        levelThroughDisc(pts, atStart, t.x, t.z, t.radius, t.y)
      }
    }
  }
}

/**
 * Level the turnouts and paint them. Call after flattenRoads.
 *
 * Nothing built beside a road regrades the road (#1009). The disc is level out to its radius,
 * and its own road is planned level through it (levelThroughDisc). The skirt, which blends the
 * disc back to the ground round it, leaves alone whatever lies on a road's flat: the road that
 * leaves the disc, another road passing by, or a far stretch of the same road curling in to
 * its end. It blends to that flat from the side over one cell. Before this the skirt lifted a
 * viewpoint road 2.1 m where it passed 23 m from its own end, which is 27 degrees on the
 * collider (Ares 417).
 */
export function gradeTurnouts(data: TerrainData): void {
  const { heights, roadDist, resolution: n, cell: c } = data
  const half = data.size / 2
  for (const t of data.roadTurnouts ?? []) {
    if (t.bench) { gradeBench(data, t); continue }
    const reach = t.radius + ROAD_SHOULDER
    const i0 = Math.max(0, Math.floor((t.x - reach + half) / c)), i1 = Math.min(n - 1, Math.ceil((t.x + reach + half) / c))
    const j0 = Math.max(0, Math.floor((t.z - reach + half) / c)), j1 = Math.min(n - 1, Math.ceil((t.z + reach + half) / c))
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const d = Math.sqrt(sq(i * c - half - t.x) + sq(j * c - half - t.z))
      if (d >= reach) continue
      const k = j * n + i
      // (roadDist here is a road's, or an earlier turnout's as written below: this one's own
      // write comes after the read.)
      const offRoad = d <= t.radius ? 1 : smoothstep(ROAD_FLAT_HALF, ROAD_FLAT_HALF + c, roadDist[k])
      heights[k] += (t.y - heights[k]) * (d <= t.radius ? 1 : smoothstep(reach, t.radius, d) * offRoad)
      // The paint reads distance to a centreline: give the disc one that reaches its edge.
      const asRoad = Math.max(0, d - (t.radius - ROAD_FLAT_HALF))
      if (asRoad < roadDist[k]) roadDist[k] = asRoad
    }
  }
}

/**
 * Mark each turnout as road out to near its rim. Call once, after the last pass: the marks the
 * grading leaves are what later passes keep clear of, and changing those would move what they
 * build. As marked by the grading a disc reads as a road that stops 4 m short of its rim, so
 * less than two thirds of the level ground was painted, and the rest sounded and grew grass as
 * open ground (24 December 2026).
 *
 * Nothing changes outside a disc but the paint that joins it to its road, which lies on the
 * road's own level strip.
 */
export function paintTurnouts(data: TerrainData): void {
  const turnouts = data.roadTurnouts
  if (!turnouts?.length) return
  const { roadDist, resolution: n, cell: c } = data
  const half = data.size / 2, edge = ROAD_WIDTH / 2
  const shapes = turnoutShapes(turnouts, data.roads)
  shapes.forEach((shape, index) => {
    const { x, z, radius } = turnouts[index]
    const i0 = Math.max(0, Math.floor((Math.min(shape.minX, x - radius) + half) / c)), i1 = Math.min(n - 1, Math.ceil((Math.max(shape.maxX, x + radius) + half) / c))
    const j0 = Math.max(0, Math.floor((Math.min(shape.minZ, z - radius) + half) / c)), j1 = Math.min(n - 1, Math.ceil((Math.max(shape.maxZ, z + radius) + half) / c))
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const px = i * c - half, pz = j * c - half, k = j * n + i
      const d = Math.sqrt(sq(px - x) + sq(pz - z))
      const mark = turnoutRoadDist(shape, px, pz)
      let was = roadDist[k]
      if (d > radius) {
        if (mark > edge) continue
      } else if (was >= Math.max(0, d - (radius - ROAD_FLAT_HALF)) - 1e-3) {
        // The grading's own mark, not a road's: what the roads, and any disc that overlaps, say.
        was = mark
        for (const other of shapes) was = Math.min(was, turnoutRoadDist(other, px, pz))
        for (const road of data.roads) was = Math.min(was, distanceToPolylineCapped(road.points, road.closed, px, pz, was))
      }
      roadDist[k] = Math.min(was, mark)
    }
  })
}

/** What the ground makes of a disc: its mean height, its relief, and how much of the horizon is open. */
export function readDisc(heightAt: (x: number, z: number) => number, x: number, z: number, radius: number, inner = 1, level?: number): { y: number; relief: number; view: number; low: number; high: number } {
  // Bearings by repeated rotation through 15 degrees: no trigonometry at run time.
  const C15 = 0.9659258262890683, S15 = 0.25881904510252074
  let sum = heightAt(x, z), low = sum, high = sum, count = 1
  let bx = 1, bz = 0
  const beyond: number[] = []
  for (let d = 0; d < SUMMIT_BEARINGS; d++) {
    for (let ring = 1; ring <= 3; ring++) {
      const y = heightAt(x + bx * radius * inner * ring / 3, z + bz * radius * inner * ring / 3)
      sum += y; count++
      if (y < low) low = y
      if (y > high) high = y
    }
    beyond.push(heightAt(x + bx * (radius + 12), z + bz * (radius + 12)), heightAt(x + bx * (radius + 24), z + bz * (radius + 24)))
    const nx = bx * C15 - bz * S15
    bz = bx * S15 + bz * C15
    bx = nx
  }
  const y = level ?? sum / count
  // The widest unbroken run of bearings on which the ground beyond the edge lies below the disc.
  let run = 0, widest = 0
  for (let d = 0; d < 2 * SUMMIT_BEARINGS && widest < SUMMIT_BEARINGS; d++) {
    const k = d % SUMMIT_BEARINGS
    run = beyond[2 * k] < y - 1 && beyond[2 * k + 1] < y - 1 ? run + 1 : 0
    if (run > widest) widest = run
  }
  return { y, relief: high - low, view: Math.min(1, widest / SUMMIT_BEARINGS), low, high }
}

/**
 * The summit place as it stands on a finished world, for the test and the census: how level the
 * disc is (relief across its inner 85%, clear of the blended edge), how much room it has, and
 * how much of the horizon falls away from it. Null where the world laid none.
 */
export function summitHeld(data: TerrainData, heightAt: (x: number, z: number) => number): { relief: number; radius: number; view: number } | null {
  const place = data.roadSummit
  if (!place || place.refused) return null
  const now = readDisc(heightAt, place.x, place.z, place.radius, 0.85)
  return { relief: now.relief, radius: place.radius, view: now.view }
}

/**
 * The end of the summit road (#1009). The spur off the summit landing used to stop wherever its
 * curve ran out: on a steep mountain, 120 m along a ledge to a wall. With roads that arrive the
 * summit road ends at a place: level, with room to turn round, and open to the view. The ground
 * decides where, by one rule on every kind:
 *
 *   level   the natural ground under the disc varies by no more than SUMMIT_RELIEF, so levelling
 *           it cuts and fills by about half that and builds no wall of its own;
 *   room    a disc of 16 m radius, or 12 m where 16 finds no ground (SUMMIT_RADIUS_LEAST);
 *   view    over at least a quarter of the circumference, unbroken, the ground 12 m and 24 m
 *           beyond the disc's edge lies below it.
 *
 * Tried in this order, and the first that passes is taken:
 *
 *   end      at the spur's end: the end itself and eight spots round it, the most level first;
 *   spur     back along the spur toward the landing, the disc centred on the road and the spur
 *            beyond it not laid. These two must also stay off the crater and off the climb, whose
 *            last stretch a disc would level into a step, and within a road's grade of the landing;
 *   landing  at the landing itself, where the climb tops out, at the climb's own height. The spur
 *            is then not laid at all: a road that climbs to a level place with a view and stops
 *            has arrived (the lead, 24 December 2026, after 89 of 120 worlds had no level ground
 *            anywhere along the spur);
 *   bench    still at the landing, where the ground there is not level either: a 12 m bench cut
 *            into the mountainside, turned into the hill until its fill is small, its cut face
 *            laid back and bounded (BENCH_FACE), and nowhere near enough the crater to breach it;
 *   hairpin  the same bench on the outside of the highest switchback corner where it fits;
 *   shoulder failing that, beside the climb at the highest point where it fits;
 *   lay-by   failing that, on the road itself: the disc mostly on the road's own flat, the
 *            road level through it. These three lie within SHOULDER_BACK of the landing, and
 *            the climb ends there (`climbEnd` is its last point to lay).
 *
 * `spur` holds the natural ground heights from the landing out. Returned: the spur points to lay
 * (none when the place is the landing or below it) and the level their end is pinned to. Where
 * nothing fits, the spur comes back whole and the caller lays the classic top, and
 * data.roadSummit and data.roadRefusals say what the nearest fit overran.
 */
export function summitTurnout(data: TerrainData, s: HeightSampler, spur: RoadPoint[], climb: Road): {
  points: RoadPoint[]; endY?: number
  /** The climb ends at this point, and from `climbLevelFrom` to it runs level at `climbLevel`. */
  climbEnd?: number; climbLevel?: number; climbLevelFrom?: number
} {
  const v = data.layout.volcano
  const heightAt = (x: number, z: number) => s.heightAt(x, z)
  const n = spur.length, end = spur[n - 1], startY = spur[0].y
  const arc = new Float64Array(n)
  for (let i = 1; i < n; i++) arc[i] = arc[i - 1] + Math.sqrt(sq(spur[i].x - spur[i - 1].x) + sq(spur[i].z - spur[i - 1].z))
  interface Spot { x: number; y: number; z: number; radius: number; relief: number; view: number; index: number; why?: string }
  const read = (x: number, z: number, radius: number, index: number): Spot => {
    const { y, relief, view } = readDisc(heightAt, x, z, radius)
    const spot: Spot = { x, y, z, radius, relief, view, index }
    const offCrater = Math.sqrt(sq(x - v.x) + sq(z - v.z)) - v.calderaRadius
    let offClimb = Infinity
    for (const p of climb.points) offClimb = Math.min(offClimb, sq(p.x - x) + sq(p.z - z))
    if (offCrater < radius + ROAD_SHOULDER) spot.why = 'on the crater'
    else if (offClimb < sq(radius + ROAD_FLAT_HALF)) spot.why = 'on the climb'
    else if (spot.relief > SUMMIT_RELIEF) spot.why = 'no level ground'
    else if (spot.view < SUMMIT_VIEW) spot.why = 'no view'
    else if (Math.abs(spot.y - startY) > MAX_GRADE * 0.8 * arc[index]) spot.why = 'too steep to reach'
    return spot
  }
  const lay = (spot: Spot, where: RoadSummit['where']) => {
    data.roadSummit = { x: spot.x, y: spot.y, z: spot.z, radius: spot.radius, relief: spot.relief, view: spot.view, where, cut: arc[n - 1] - arc[spot.index] }
    ;(data.roadTurnouts ??= []).push({ x: spot.x, y: spot.y, z: spot.z, radius: spot.radius })
  }
  // Eight compass bearings as (x, z): z is x a quarter turn on.
  const bearing = [1, 0.7071067811865476, 0, -0.7071067811865476, -1, -0.7071067811865476, 0, 0.7071067811865476]
  for (const radius of [TURNOUT_RADIUS, SUMMIT_RADIUS_LEAST]) {
    // At the end: the road's last point stays inside the disc.
    const spots = [read(end.x, end.z, radius, n - 1)]
    for (let d = 0; d < 8; d++) spots.push(read(end.x + bearing[d] * radius * 0.75, end.z + bearing[(d + 6) % 8] * radius * 0.75, radius, n - 1))
    const fit = spots.filter(spot => !spot.why).sort((a, b) => a.relief - b.relief || b.view - a.view)[0]
    if (fit) {
      lay(fit, 'end')
      return { points: spur, endY: fit.y }
    }
    // Back along the spur, nearest the end first.
    for (let i = n - 3; i > 0 && arc[i] >= SUMMIT_ARC_LEAST; i -= 2) {
      const spot = read(spur[i].x, spur[i].z, radius, i)
      if (spot.why) continue
      lay(spot, 'spur')
      return { points: spur.slice(0, i + 1), endY: spot.y }
    }
  }
  // The landing: where the climb tops out, with no spur laid. And where the landing cannot hold
  // a place (its fill would hang over the face, or its cut would reach the crater), a little
  // below it, within SHOULDER_BACK of road, where the climb then ends and is not laid above. In
  // order, the first that fits:
  //   landing   level ground of full size, else a bench, where the climb tops out;
  //   hairpin   the outside of each switchback corner from the top down: the corner is already
  //             graded wide there, so a place costs least and looks like something a road
  //             builder made (the lead, 24 December 2026);
  //   shoulder  a bench beside the climb, every 8 m or so from the top down.
  // A road that ends at a view with room to turn just below the rim beats a spur into a wall.
  // Where nothing fits that near the top, the top stays classic.
  const road = climb.points, top = road.length - 1
  const along = new Float64Array(road.length)
  for (let i = 1; i <= top; i++) along[i] = along[i - 1] + Math.sqrt(sq(road[i].x - road[i - 1].x) + sq(road[i].z - road[i - 1].z))
  /** The first point at least `metres` of road before point k. */
  const before = (k: number, metres: number) => { let j = k; while (j > 0 && along[k] - along[j] < metres) j--; return j }
  const after = (k: number, metres: number) => { let j = k; while (j < top && along[j] - along[k] < metres) j++; return j }
  /** Whether a disc and whatever is cut round it stay off the crater: never breach a lip. */
  const offLip = (x: number, z: number, footprint: number) => Math.sqrt(sq(x - v.x) + sq(z - v.z)) - footprint >= v.calderaRadius + 2
  interface Bench { x: number; y: number; z: number; face: number; fill: number; view: number; lip: number; at: number; from: number; back: number; hairpin: boolean; layby?: boolean; wall?: number; why?: string }
  const over = (c: Bench) => Math.max(0, c.fill - BENCH_FILL) + Math.max(0, c.face - BENCH_FACE) + (c.why === LIP ? 100 : 0) + (c.why === 'no view' || c.why === 'on the climb' ? 50 : 0)
  let least: Bench | null = null
  const tried: NonNullable<RoadSummit['tried']> = []
  const radius = SUMMIT_PROBE.radius
  /**
   * Whether a stretch of the climb other than the level run-in (points `from` to k) lies under a
   * place at (x, z), its verge, or the ring of cells just outside that the surface is read from.
   * A road keeps its own height outside a disc, and inside one the disc levels it: either way a
   * stretch more than half a metre off the place's level there leaves the place out of level and
   * a step across that stretch. Two Archipelago shoulders finished 1.2 and 1.5 m out of level on
   * 24 December 2026 with the grid inside 10 m dead level and no later pass moving a cell: the
   * test for a lower stretch only looked more than 40 m back along the road. This reads the cells.
   */
  const climbUnder = (x: number, z: number, level: number, from: number, k: number): boolean => {
    const ring = radius + BENCH_VERGE + 0.75
    // A cell takes its height from along the road, and this reads the nearest point, up to half
    // a step (2 m, so 0.4 m of height at full grade) from there: half a metre off, plus that.
    const most = 0.9
    const near: number[] = []
    let off = false
    for (let i = 0; i <= k; i++) {
      if (sq(road[i].x - x) + sq(road[i].z - z) > sq(ring + ROAD_FLAT_HALF + 2)) continue
      near.push(i)
      if (i < from && Math.abs(road[i].y - level) > most) off = true
    }
    if (!off) return false
    const c = data.cell, half = data.size / 2
    const i0 = Math.ceil((x - ring + half) / c), i1 = Math.floor((x + ring + half) / c)
    const j0 = Math.ceil((z - ring + half) / c), j1 = Math.floor((z + ring + half) / c)
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const cx = i * c - half, cz = j * c - half
      if (sq(cx - x) + sq(cz - z) > ring * ring) continue
      // The road point this cell takes its height from: the nearest, if the cell is on its flat.
      let best = Infinity, at = -1
      for (const q of near) {
        const d = sq(road[q].x - cx) + sq(road[q].z - cz)
        if (d < best) { best = d; at = q }
      }
      if (best <= sq(ROAD_FLAT_HALF + 1) && at < from && Math.abs(road[at].y - level) > most) return true
    }
    return false
  }
  /**
   * A bench at the end of the road cut short at point k (the lead: a bench with a face behind it
   * and the world falling away in front is what a summit car park is). The disc stands just
   * beyond the road's last point, in the direction (dx, dz), so the road runs into its edge.
   * Its level is the road's height BENCH_RUN_IN back, and the road comes in level from there:
   * the ground just outside the disc is the road's own, and a road still climbing as it arrives
   * leaves that ring 1 to 2 m under the bench (every place that finished out of level on
   * 24 December 2026 was this).
   */
  const tryAt = (k: number, dx: number, dz: number, hairpin: boolean): Bench | null => {
    const from = before(k, BENCH_RUN_IN)
    const here = road[k], level = road[from].y
    let nearestHere: Bench | null = null, fit: Bench | null = null
    // Uphill is against the fall of the natural ground here.
    let gx = heightAt(here.x + 8, here.z) - heightAt(here.x - 8, here.z)
    let gz = heightAt(here.x, here.z + 8) - heightAt(here.x, here.z - 8)
    const gl = Math.sqrt(gx * gx + gz * gz) || 1
    gx /= gl; gz /= gl
    // From straight on, turning by steps into the hill until the fill is small: on a steep face
    // fill is a tongue in the air, and cut is rock.
    for (const lean of [0, 0.35, 0.7, 1.2, 2, 4, Infinity]) {
      let ux = lean === Infinity ? gx : dx + gx * lean, uz = lean === Infinity ? gz : dz + gz * lean
      const ul = Math.sqrt(ux * ux + uz * uz) || 1
      ux /= ul; uz /= ul
      const x = here.x + ux * (radius - 4), z = here.z + uz * (radius - 4)
      const disc = readDisc(heightAt, x, z, radius, 1, level)
      const face = Math.max(0, disc.high - level)
      // The cut face lies back at BENCH_BATTER beyond the verge.
      const footprint = radius + BENCH_VERGE + face / BENCH_BATTER
      const spot: Bench = {
        x, y: level, z, face, fill: Math.max(0, level - disc.low), view: disc.view, at: k, from, back: along[top] - along[k], hairpin,
        lip: Math.sqrt(sq(x - v.x) + sq(z - v.z)) - footprint - v.calderaRadius,
      }
      // No lower stretch of the climb may pass through the disc or its verge: a second road there
      // keeps its own height and the place does not finish level.
      let clear = true
      for (let i = 0; i <= top && clear; i++) {
        // The climb above this point is not laid, and the run-in is the road arriving.
        if (i > k || along[k] - along[i] < 40) continue
        if (sq(road[i].x - x) + sq(road[i].z - z) < sq(radius + BENCH_VERGE + ROAD_FLAT_HALF)) clear = false
      }
      if (!offLip(x, z, footprint)) spot.why = LIP
      else if (!clear || climbUnder(x, z, level, from, k)) spot.why = 'on the climb'
      else if (spot.fill > BENCH_FILL) spot.why = `fill over ${BENCH_FILL} m`
      else if (spot.face > BENCH_FACE) spot.why = `cut face over ${BENCH_FACE} m`
      else if (spot.view < SUMMIT_VIEW) spot.why = 'no view'
      if (!spot.why) { fit = nearestHere = spot; break }
      // What a refusal reports: the candidate that came nearest, by how far it overran.
      if (!least || over(spot) < over(least)) least = spot
      if (!nearestHere || over(spot) < over(nearestHere)) nearestHere = spot
    }
    if (nearestHere) tried.push({ back: nearestHere.back, hairpin, fill: nearestHere.fill, face: nearestHere.face, view: nearestHere.view, lip: nearestHere.lip, ...(nearestHere.why ? { why: nearestHere.why } : {}) })
    return fit
  }
  /**
   * A lay-by with the road ending at point k: the disc centred radius back along the road and
   * LAYBY_OFF to the view side, the road level from LAYBY_RUN back. Its fill and cut are read on
   * the ground under the disc and verge that is not the road's own flat: the strip on the view
   * side, and the ground ahead of the road's end, which the climb no longer cuts through.
   */
  const tryOn = (k: number): Bench | null => {
    const from = before(k, LAYBY_RUN), mid = SUMMIT_PROBE.atEnd ? k : before(k, radius + 0.5)
    // Too near the foot of the climb for a level run.
    if (along[k] - along[from] < LAYBY_RUN) return null
    const here = road[mid], level = road[from].y
    const a = road[before(mid, 8)], b = road[Math.min(k, after(mid, 8))]
    let tx = b.x - a.x, tz = b.z - a.z
    const tl = Math.sqrt(tx * tx + tz * tz) || 1
    tx /= tl; tz /= tl
    // Across the road, away from the mountain's centre: the view side.
    let nx = -tz, nz = tx
    if (nx * (here.x - v.x) + nz * (here.z - v.z) < 0) { nx = -nx; nz = -nz }
    const x = here.x + nx * SUMMIT_PROBE.off, z = here.z + nz * SUMMIT_PROBE.off
    const full = radius + BENCH_VERGE
    // The climb's own cutting beside the place: the ground at the hill side edge of its flat.
    let wall = 0
    for (let i = from; i <= k; i++) wall = Math.max(wall, heightAt(road[i].x - nx * ROAD_FLAT_HALF, road[i].z - nz * ROAD_FLAT_HALF) - level)
    let fill = 0, face = 0
    for (let ox = -full; ox <= full; ox += 2.8) for (let oz = -full; oz <= full; oz += 2.8) {
      if (ox * ox + oz * oz > full * full) continue
      const px = x + ox, pz = z + oz
      let own = false
      for (let i = from; i <= k && !own; i++) own = sq(road[i].x - px) + sq(road[i].z - pz) <= sq(ROAD_FLAT_HALF)
      if (own) continue
      const y = heightAt(px, pz)
      if (level - y > fill) fill = level - y
      if (y - level > face) face = y - level
    }
    const spot: Bench = {
      x, y: level, z, face, fill, view: readDisc(heightAt, x, z, radius, 1, level).view, at: k, from, back: along[top] - along[k], hairpin: false, layby: true, wall,
      lip: Math.sqrt(sq(x - v.x) + sq(z - v.z)) - full - v.calderaRadius,
    }
    let clear = true
    for (let i = 0; i < from && clear; i++) {
      if (along[k] - along[i] < 40) continue
      if (sq(road[i].x - x) + sq(road[i].z - z) < sq(radius + BENCH_VERGE + ROAD_FLAT_HALF)) clear = false
    }
    if (spot.lip < 2) spot.why = LIP
    else if (!clear || climbUnder(x, z, level, from, k)) spot.why = 'on the climb'
    else if (fill > BENCH_FILL) spot.why = `fill over ${BENCH_FILL} m`
    else if (face > BENCH_FACE) spot.why = `cut face over ${BENCH_FACE} m`
    else if (spot.view < SUMMIT_VIEW) spot.why = 'no view'
    tried.push({ back: spot.back, hairpin: false, layby: true, fill, face, view: spot.view, lip: spot.lip, ...(spot.why ? { why: spot.why } : {}) })
    if (!spot.why) return spot
    if (!least || over(spot) < over(least)) least = spot
    return null
  }
  /** The way the road is travelling as it arrives at point k. */
  const heading = (k: number) => {
    const j = before(k, 6)
    const l = Math.sqrt(sq(road[k].x - road[j].x) + sq(road[k].z - road[j].z)) || 1
    return [(road[k].x - road[j].x) / l, (road[k].z - road[j].z) / l]
  }
  const [topX, topZ] = heading(top)
  {
    // Where level ground is to be had at the landing, a level place of full size.
    const here = road[top], full = TURNOUT_RADIUS
    const x = here.x + topX * (full - 6), z = here.z + topZ * (full - 6)
    const disc = readDisc(heightAt, x, z, full, 1, here.y)
    const relief = Math.max(disc.high - here.y, 0) + Math.max(here.y - disc.low, 0)
    if (relief <= SUMMIT_RELIEF && disc.view >= SUMMIT_VIEW && offLip(x, z, full + ROAD_SHOULDER)) {
      lay({ x, y: here.y, z, radius: full, relief, view: disc.view, index: n - 1 }, 'landing')
      return { points: [] }
    }
  }
  // A bench at the landing itself.
  let bench: Bench | null = SUMMIT_PROBE.bench ? tryAt(top, topX, topZ, false) : null
  // The switchback corners within SHOULDER_BACK of the landing, from the top down: where the
  // road's chords 28 m either side turn through more than a third of a turn, at the sharpest
  // point of each such stretch.
  if (!bench && SUMMIT_PROBE.hairpin) {
    const turn = (i: number) => {
      const p = before(i, 28), q = after(i, 28)
      const ax = road[i].x - road[p].x, az = road[i].z - road[p].z, bx = road[q].x - road[i].x, bz = road[q].z - road[i].z
      return (ax * bx + az * bz) / (Math.sqrt(ax * ax + az * az) * Math.sqrt(bx * bx + bz * bz) || 1)
    }
    for (let i = top - 8; i >= 2 && along[top] - along[i] <= SUMMIT_PROBE.back && !bench; i--) {
      if (turn(i) >= 0.5) continue
      // The sharpest point of this corner.
      let apex = i
      while (i - 1 >= 2 && turn(i - 1) < 0.5) { i--; if (turn(i) < turn(apex)) apex = i }
      if (along[top] - along[apex] > SUMMIT_PROBE.back) break
      // Outward: away from the chord between the road 28 m before and after the corner.
      const p = road[before(apex, 28)], q = road[after(apex, 28)]
      let ox = road[apex].x - (p.x + q.x) / 2, oz = road[apex].z - (p.z + q.z) / 2
      const ol = Math.sqrt(ox * ox + oz * oz) || 1
      ox /= ol; oz /= ol
      bench = tryAt(apex, ox, oz, true)
    }
  }
  // A shoulder: every point of the climb within SHOULDER_BACK of the landing, from the top down.
  for (let k = before(top, 7); SUMMIT_PROBE.shoulder && !bench && k >= 2 && along[top] - along[k] <= SUMMIT_PROBE.back; k = before(k, 7)) {
    const [hx, hz] = heading(k)
    bench = tryAt(k, hx, hz, false)
  }
  // A lay-by: the place on the road itself, from the landing down, its centre within SHOULDER_BACK.
  for (let k = top; SUMMIT_PROBE.layby && !bench && k >= 2 && along[top] - along[k] <= SUMMIT_PROBE.back - radius; k = before(k, 7)) bench = tryOn(k)
  const spot = (bench ?? least)!
  // Where the grading of a place runs out: what stands between its bank or face and the ground
  // beyond, read on 24 bearings a cell past the reach.
  let stepFill = 0, stepCut = 0
  if (bench) {
    const out = benchRunOut() + data.cell, far = radius + BENCH_VERGE + out
    const C15 = 0.9659258262890683, S15 = 0.25881904510252074
    let bx = 1, bz = 0
    for (let d = 0; d < SUMMIT_BEARINGS; d++) {
      const y = heightAt(bench.x + bx * far, bench.z + bz * far)
      stepFill = Math.max(stepFill, bench.y - out * BENCH_BANK - y)
      stepCut = Math.max(stepCut, y - (bench.y + out * BENCH_BATTER))
      const rx = bx * C15 - bz * S15
      bz = bx * S15 + bz * C15
      bx = rx
    }
  }
  data.roadSummit = {
    x: spot.x, y: spot.y, z: spot.z, radius, relief: spot.face + spot.fill, view: spot.view,
    where: !bench ? 'classic' : spot.layby ? 'layby' : spot.hairpin ? 'hairpin' : spot.at === top ? 'bench' : 'shoulder',
    cut: 0, face: spot.face, fill: spot.fill, back: spot.back, drop: road[top].y - spot.y, tried, ...(spot.why ? { refused: spot.why } : {}),
    ...(spot.wall !== undefined ? { wall: spot.wall } : {}), ...(bench ? { stepFill, stepCut } : {}),
  }
  if (bench) {
    ;(data.roadTurnouts ??= []).push({ x: bench.x, y: bench.y, z: bench.z, radius, bench: true })
    return { points: [], climbEnd: bench.at, climbLevel: bench.y, climbLevelFrom: bench.from }
  }
  // The classic top: the place is not moved down the mountain to find it ground. The climb and
  // the spur are laid as they always were, and the record says what the nearest fit lacked.
  ;(data.roadRefusals ??= []).push({ index: 0, reachable: 0, furthest: 0, why: `summit left classic: ${spot.why} at the nearest fit, ${Math.round(spot.back)} m down the climb` })
  return { points: spur }
}

/**
 * Plan the outer roads. Returns one entry per route anchor (entry 0, the arrival pad's own road,
 * is always null): the road laid in that direction, or null where none arrives.
 * `keepOut` marks ground no road may enter (the outflow). `reserved` is a direction whose road is
 * laid already and handed back in its place (the surveyed Alpine valley's approach, roads.ts).
 */
export function arrivingApproaches(
  data: TerrainData, s: HeightSampler, foot: Road, main: Road, keepOut: (x: number, z: number) => boolean,
  reserved?: { index: number; road: Road },
): (Road | null)[] {
  const L = data.layout, v = L.volcano, half = data.size / 2
  const wet = data.settings.dry === 0
  const sea = wet && !isLandlocked(data.settings) && !hasMarsOceans(data.settings)
  /** The route anchors, 0 to count - 1. */
  const count = L.routeAnchors.length
  // After them, a way back onto the foot ring halfway between each pair of neighbouring
  // directions: where a circuit, a road out from one direction and home again, rejoins the ring.
  const anchors = [...L.routeAnchors]
  for (let index = 1; index < count; index++) {
    const a = L.routeAnchors[index], b = L.routeAnchors[index === count - 1 ? 1 : index + 1]
    const mx = a.dirX + b.dirX, mz = a.dirZ + b.dirZ, len = Math.sqrt(mx * mx + mz * mz)
    // Neighbours a quarter turn apart or more (the pair either side of the arrival pad) share none.
    const dirX = len > 1.5 ? mx / len : 0, dirZ = len > 1.5 ? mz / len : 0
    anchors.push({ dirX, dirZ, x: v.x + dirX * L.spawnRadius, z: v.z + dirZ * L.spawnRadius })
  }
  /** The way back between `index` and the next direction round (`toNext`) or the one before. */
  const between = (index: number, toNext: boolean) => count + (toNext ? index : index === 1 ? count - 1 : index - 1) - 1
  const n = Math.floor(data.size / LS), N = n * n
  const X = (i: number) => -half + i * LS

  // The lattice: height, gradient, direction from the mountain, and where no road may go.
  const H = new Float32Array(N), GX = new Float32Array(N), GZ = new Float32Array(N)
  const UX = new Float32Array(N), UZ = new Float32Array(N), RR = new Float32Array(N)
  const blocked = new Uint8Array(N)
  // Where the lattice falls on the heights grid (a 2 or 4 m grid under an 8 m lattice) the
  // heights are read straight off it: the same values the sampler returns at a grid point, without
  // 65,000 calls made while this code is still cold. A world is built once, so cold is what counts.
  // (The fill is a function of its own only to keep it apart. Splitting it out was tried as a way
  // to make it faster cold and measured no faster, 24 December 2026.)
  const maxFootR = v.radius * (1 + v.gentleStretch) * (FOOT_RING + 0.12) + 14
  const pad = L.spawns[0]
  const fillLattice = () => {
  const stride = LS / data.cell, res = data.resolution
  if (Number.isInteger(stride) && (n - 1) * stride <= res - 1) {
    const heights = data.heights
    for (let j = 0; j < n; j++) {
      const row = j * stride * res
      for (let i = 0; i < n; i++) H[j * n + i] = heights[row + i * stride]
    }
  } else {
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) H[j * n + i] = s.heightAt(X(i), X(j))
  }
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const k = j * n + i, x = X(i), z = X(j)
    const rx = x - v.x, rz = z - v.z, r = Math.sqrt(rx * rx + rz * rz) || 1
    UX[k] = rx / r; UZ[k] = rz / r; RR[k] = r
    if (i === 0 || j === 0 || i === n - 1 || j === n - 1) { blocked[k] = 1; continue }
    GX[k] = (H[k + 1] - H[k - 1]) / (2 * LS)
    GZ[k] = (H[k + n] - H[k - n]) / (2 * LS)
    if (Math.abs(x) > half - 50 || Math.abs(z) > half - 50) blocked[k] = 1
    else if (wet && H[k] < 2.6) blocked[k] = 1
    else if (pad && sq(x - pad.x) + sq(z - pad.z) < sq(SPAWN_BLEND_RADIUS + 18)) blocked[k] = 1
    else if (r < maxFootR + 18 && r < footRadius(data, rx / r, rz / r) + 18) blocked[k] = 1
    else if (keepOut(x, z)) blocked[k] = 1
  }
  }
  fillLattice()
  // The ground as a road's profile leaves it: heights averaged over 56 m, which is about what
  // profile() does along a road. A search "through cuttings" grades itself on this, so it may
  // cross a dune rib in a shallow cutting, and stays off ground more than CUT_DEPTH from it
  // (a crag or a mesa wall, which no road cuts).
  // Built the first time a direction reaches the cuttings round; most worlds never do.
  let HS = H, SGX = GX, SGZ = GZ, smoothed = false
  const smoothGround = () => {
    if (smoothed) return
    smoothed = true
    HS = H.slice(); SGX = new Float32Array(N); SGZ = new Float32Array(N)
    // The outer three rows and columns stay as they are: no road comes within 50 m of the edge.
    const row = H.slice()
    for (let j = 0; j < n; j++) for (let i = 3, k = j * n + 3; i < n - 3; i++, k++) {
      row[k] = (H[k - 3] + H[k - 2] + H[k - 1] + H[k] + H[k + 1] + H[k + 2] + H[k + 3]) / 7
    }
    for (let j = 3; j < n - 3; j++) for (let i = 0, k = j * n; i < n; i++, k++) {
      HS[k] = (row[k - 3 * n] + row[k - 2 * n] + row[k - n] + row[k] + row[k + n] + row[k + 2 * n] + row[k + 3 * n]) / 7
    }
    for (let j = 1; j < n - 1; j++) for (let i = 1; i < n - 1; i++) {
      const k = j * n + i
      SGX[k] = (HS[k + 1] - HS[k - 1]) / (2 * LS)
      SGZ[k] = (HS[k + n] - HS[k - n]) / (2 * LS)
    }
  }
  /** While set, searches grade themselves on the smoothed ground. */
  let cutting = false
  /** Write `value` into `into` at every node within `radius` of the polyline's points. */
  const mark = (points: readonly RoadPoint[], radius: number, into: Uint8Array, value: number) => {
    const reach = Math.ceil(radius / LS)
    for (const p of points) {
      const ci = Math.round((p.x + half) / LS), cj = Math.round((p.z + half) / LS)
      for (let j = Math.max(0, cj - reach); j <= Math.min(n - 1, cj + reach); j++) {
        for (let i = Math.max(0, ci - reach); i <= Math.min(n - 1, ci + reach); i++) {
          if (sq(X(i) - p.x) + sq(X(j) - p.z) <= radius * radius) into[j * n + i] = value
        }
      }
    }
  }
  mark(main.points, ROAD_CLEAR, blocked, 1)
  // A direction whose road is already laid (the surveyed valley's approach): no road is planned
  // there, and none of the others crosses it or runs beside it.
  if (reserved) mark(reserved.road.points, ROAD_CLEAR, blocked, 1)
  /** 1 + anchor index of the approach road a node lies on, and of the one it lies beside. */
  const onRoad = new Uint8Array(N), nearRoad = new Uint8Array(N)

  // One search at a time: its cost and way back for every node it settled.
  let dist = new Float64Array(N), prev = new Int32Array(N)
  /** The first and last lattice row the search came to: one direction's wedge is a part of the world. */
  let rows = { first: 0, last: n - 1 }
  // A second search kept beside the first, for a loop between two directions.
  let distB = dist, prevB = prev
  /**
   * Searches kept by direction and width. A road laid later would change one a little (the
   * charge for running beside it), which is not worth a fresh search: the joins and loops that
   * care are tested against the laid roads directly.
   */
  const kept = new Map<number, { dist: Float64Array<ArrayBuffer>; prev: Int32Array<ArrayBuffer>; rows: { first: number; last: number } }>()
  /** Gentle ground the last search settled, summed from the corner, so any window is four reads. */
  const gentleSum = new Int32Array((n + 1) * (n + 1))
  const sumGentle = () => {
    for (let j = 0; j < n; j++) {
      // Nothing settled in this row: its sums are those of the row before.
      if (j < rows.first || j > rows.last) { gentleSum.copyWithin((j + 1) * (n + 1), j * (n + 1), (j + 1) * (n + 1)); continue }
      let row = 0
      for (let i = 0; i < n; i++) {
        const k = j * n + i
        if (dist[k] !== Infinity && GX[k] * GX[k] + GZ[k] * GZ[k] <= GENTLE * GENTLE) row++
        gentleSum[(j + 1) * (n + 1) + i + 1] = gentleSum[j * (n + 1) + i + 1] + row
      }
    }
  }
  /** Share of the square of lattice round a node that is gentle, settled ground. */
  const openShare = (i: number, j: number): number => {
    const a = i - MEADOW_REACH, b = j - MEADOW_REACH, c = i + MEADOW_REACH + 1, d = j + MEADOW_REACH + 1
    const side = 2 * MEADOW_REACH + 1
    return (gentleSum[d * (n + 1) + c] - gentleSum[b * (n + 1) + c] - gentleSum[d * (n + 1) + a] + gentleSum[b * (n + 1) + a]) / (side * side)
  }
  let why = ''
  // Where the time goes, for the census. Not read by the game.
  const lap = (name: string) => planLap(data, name)
  lap('lattice')
  const stats = data.roadPlanStats!
  /** Why a direction's circuit was refused, where one was planned and then thrown out. */
  const circuitWhy: string[] = []
  const heap = new RoadHeap(N * 4)

  interface Start { vertex: RoadPoint; node: number }
  const starts: (Start | null)[] = anchors.map((a, index) => {
    if (index === 0 || index === reserved?.index || (a.dirX === 0 && a.dirZ === 0)) return null
    const fr = footRadius(data, a.dirX, a.dirZ)
    const ix = v.x + a.dirX * fr, iz = v.z + a.dirZ * fr
    let vertex: RoadPoint | null = null, best = sq(40)
    for (const p of foot.points) {
      const d = sq(p.x - ix) + sq(p.z - iz)
      if (d < best) { best = d; vertex = p }
    }
    // The foot ring is open at the outflow: no road leaves it there.
    if (!vertex) return null
    const ox = vertex.x + a.dirX * 26, oz = vertex.z + a.dirZ * 26
    const ci = Math.round((ox + half) / LS), cj = Math.round((oz + half) / LS)
    let node = -1
    best = Infinity
    for (let j = cj - 2; j <= cj + 2; j++) for (let i = ci - 2; i <= ci + 2; i++) {
      if (i < 1 || j < 1 || i >= n - 1 || j >= n - 1 || blocked[j * n + i]) continue
      const d = sq(X(i) - ox) + sq(X(j) - oz)
      if (d < best) { best = d; node = j * n + i }
    }
    return node < 0 ? null : { vertex, node }
  })

  /**
   * Settle every node a road can reach from `index`'s start, within `minDot` of its direction
   * (a lower `minDot` lets the search look into the neighbouring directions).
   */
  const search = (index: number, gradeLimit: number, crossLimit: number, minDot: number, limit = SEARCH_REACH) => {
    const a = anchors[index], start = starts[index]!
    if (cutting) smoothGround()
    const key = gradeLimit === SEARCH_GRADE && limit === SEARCH_REACH ? index * 2 + (minDot === DOT_SEARCH ? 0 : 1) + (cutting ? 1000 : 0) : -1
    const h = cutting ? HS : H, gx = cutting ? SGX : GX, gz = cutting ? SGZ : GZ
    const had = kept.get(key)
    if (had) { dist = had.dist; prev = had.prev; rows = had.rows; return }
    dist = new Float64Array(N)
    prev = new Int32Array(N)
    rows = { first: n - 1, last: 0 }
    if (key >= 0) kept.set(key, { dist, prev, rows })
    dist.fill(Infinity)
    const began = performance.now()
    stats.searches++
    heap.size = 0
    dist[start.node] = 0
    prev[start.node] = -1
    heap.push(0, start.node)
    while (heap.size > 0) {
      const key = heap.least, k = heap.pop()
      if (key > dist[k]) continue
      // A search with a limit is for a road no longer than it: nothing further out matters.
      if (key > limit) break
      stats.settled++
      const i = k % n, j = (k - i) / n
      // (A step reaches one row further, and a point may be reached and not settled.)
      if (j - 1 < rows.first) rows.first = j - 1
      if (j + 1 > rows.last) rows.last = j + 1
      for (let d = 0; d < 8; d++) {
        const q = (j + DJ[d]) * n + i + DI[d]
        if (blocked[q]) continue
        // Every charge below only adds to the step's length: no use reading ground for a point
        // already reached for less than that.
        const len = DLEN[d]
        if (key + len >= dist[q]) continue
        const depth = cutting ? Math.abs(H[q] - HS[q]) : 0
        if (depth > CUT_DEPTH) continue
        if (UX[q] * a.dirX + UZ[q] * a.dirZ < minDot && sq(X(i + DI[d]) - start.vertex.x) + sq(X(j + DJ[d]) - start.vertex.z) > sq(60)) continue
        const grade = Math.abs(h[q] - h[k]) / len
        if (grade > gradeLimit) continue
        // Slope across the direction of travel, from the ground's gradient at both ends.
        const ex = DI[d] * LS / len, ez = DJ[d] * LS / len
        const cross = (Math.abs(gz[k] * ex - gx[k] * ez) + Math.abs(gz[q] * ex - gx[q] * ez)) / 2
        if (cross > crossLimit) continue
        // Beside another approach costs more, so roads do not run in pairs.
        const crowd = nearRoad[q] && !onRoad[q] ? 3 : 1
        const cost = key + len * crowd * (1 + 8 * (grade > 0.07 ? grade - 0.07 : 0) + 2.5 * cross + 0.3 * depth)
        if (cost < dist[q]) { dist[q] = cost; prev[q] = k; heap.push(cost, q) }
      }
    }
    stats.searchMs += performance.now() - began
  }

  /** A road along `line`, pinned to `y0` at its first point (if given) and `y1` at its last, or null if it is not sound. */
  /** Height of the search's ground at a point, between the four lattice points round it. */
  const groundAt = (h: Float32Array, x: number, z: number): number => {
    const gx = (x + half) / LS, gz = (z + half) / LS
    const i = Math.max(0, Math.min(n - 2, Math.floor(gx))), j = Math.max(0, Math.min(n - 2, Math.floor(gz)))
    const fx = gx - i, fz = gz - j, k = j * n + i
    return (h[k] * (1 - fx) + h[k + 1] * fx) * (1 - fz) + (h[k + n] * (1 - fx) + h[k + n + 1] * fx) * fz
  }
  /**
   * Whether a road may run straight from `p` to `q`: every 4 m of the chord passes the tests the
   * search put to each of its steps (open ground, grade, slope across, and in the cuttings round
   * the depth of cut), and keeps off the roads already laid.
   */
  const chordOK = (p: { x: number; z: number }, q: { x: number; z: number }): boolean => {
    const len = Math.sqrt(sq(q.x - p.x) + sq(q.z - p.z))
    if (len < 1e-6) return true
    const h = cutting ? HS : H, gx = cutting ? SGX : GX, gz = cutting ? SGZ : GZ
    const ex = (q.x - p.x) / len, ez = (q.z - p.z) / len
    const steps = Math.ceil(len / 4), step = len / steps
    let before = groundAt(h, p.x, p.z)
    for (let t = 1; t <= steps; t++) {
      const x = p.x + ex * step * t, z = p.z + ez * step * t
      const k = Math.round((z + half) / LS) * n + Math.round((x + half) / LS)
      if (blocked[k] || nearRoad[k]) return false
      if (cutting && Math.abs(H[k] - HS[k]) > CUT_DEPTH) return false
      const here = groundAt(h, x, z)
      if (Math.abs(here - before) > SEARCH_GRADE * step) return false
      if (Math.abs(gz[k] * ex - gx[k] * ez) > SEARCH_CROSS) return false
      before = here
    }
    return true
  }
  /**
   * Pull a searched line taut. The search walks a lattice, so across open ground its cheapest
   * line is a run along one axis, a corner, and a run along the other; a road there should go
   * the way a road would. Each stretch is replaced by its chord where the chord passes
   * `chordOK`, the first and last points stay where they are, and a chord over 150 m is given a
   * bow of a twelfth of its length, to the side that keeps its middle nearer the height of its
   * ends (the contour), so open ground gets a bend and not a ruled line.
   */
  const taut = (line: { x: number; z: number }[]): { x: number; z: number }[] => {
    const out = [line[0]]
    let a = 0
    while (a < line.length - 1) {
      // Halving the reach keeps the tests few on rough ground, where no long chord will pass.
      let b = a + 1
      for (let span = TAUT_SPAN; span > 1; span = span > 3 ? span >> 1 : span - 1) {
        const far = Math.min(line.length - 1, a + span)
        if (far > a + 1 && chordOK(line[a], line[far])) { b = far; break }
      }
      bow(line[a], line[b], out, 0)
      out.push(line[b])
      a = b
    }
    return out
  }
  /** Push the points of a bow between `p` and `q` (neither end) onto `out`, if the chord is long enough to want one. */
  const bow = (p: { x: number; z: number }, q: { x: number; z: number }, out: { x: number; z: number }[], depth: number) => {
    const len = Math.sqrt(sq(q.x - p.x) + sq(q.z - p.z))
    if (len < 150 || depth > 1) return
    const mx = (p.x + q.x) / 2, mz = (p.z + q.z) / 2, off = len / 12
    const px = -(q.z - p.z) / len * off, pz = (q.x - p.x) / len * off
    const level = (groundAt(H, p.x, p.z) + groundAt(H, q.x, q.z)) / 2
    const left = { x: mx + px, z: mz + pz }, right = { x: mx - px, z: mz - pz }
    const leftFirst = Math.abs(groundAt(H, left.x, left.z) - level) <= Math.abs(groundAt(H, right.x, right.z) - level)
    for (const m of leftFirst ? [left, right] : [right, left]) {
      if (!chordOK(p, m) || !chordOK(m, q)) continue
      bow(p, m, out, depth + 1)
      out.push(m)
      bow(m, q, out, depth + 1)
      return
    }
  }
  const build = (searched: { x: number; z: number }[], y0: number | undefined, y1: number, arrives: NonNullable<Road['arrives']>): Road | null => {
    const line = taut(searched)
    // Corners rounded to a road's radius, about 30 m, where the rounded line stays on open ground
    // and passes every check; otherwise the tight rounding the searched line always had.
    return shape(line, y0, y1, arrives, ROUND_WIDE) ?? shape(line, y0, y1, arrives, ROUND_TIGHT)
  }
  const shape = (line: { x: number; z: number }[], y0: number | undefined, y1: number, arrives: NonNullable<Road['arrives']>, passes: number): Road | null => {
    // Resample at the planner's spacing.
    const points: RoadPoint[] = [{ x: line[0].x, y: 0, z: line[0].z }]
    let carry = 0
    for (let t = 1; t < line.length; t++) {
      const p = line[t - 1], q = line[t]
      const len = Math.sqrt(sq(q.x - p.x) + sq(q.z - p.z))
      if (len < 1e-6) continue
      let at = 4 - carry
      for (; at <= len; at += 4) points.push({ x: p.x + (q.x - p.x) * at / len, y: 0, z: p.z + (q.z - p.z) * at / len })
      carry = len - (at - 4)
    }
    const tail = line[line.length - 1], last = points[points.length - 1]
    if (sq(last.x - tail.x) + sq(last.z - tail.z) > 1) points.push({ x: tail.x, y: 0, z: tail.z })
    else { last.x = tail.x; last.z = tail.z }
    if (points.length < 30) { why = 'too short'; return null }
    // Round the corners off, then take the ground's height.
    smoothPlan(points, s, false, passes)
    if (passes > ROUND_TIGHT) {
      // The wide rounding moves the line up to a few tens of metres: away from both ends (which
      // stand on the foot ring or the road they join) it must still be on ground a road may use.
      for (let t = 15; t < points.length - 15; t++) {
        const k = Math.round((points[t].z + half) / LS) * n + Math.round((points[t].x + half) / LS)
        if (blocked[k]) { why = 'the rounded line leaves open ground'; return null }
      }
    }
    profile(points, false, y0, y1)
    for (let t = 0; t < points.length; t++) {
      const p = points[t]
      if (wet && p.y < 2.2) { why = 'below the waterline'; return null }
      if (Math.abs(p.y - s.heightAt(p.x, p.z)) > MAX_EARTHWORK) { why = 'needs a cut or fill over 9 m'; return null }
      if (t > 0) {
        const q = points[t - 1]
        const run = Math.sqrt(sq(p.x - q.x) + sq(p.z - q.z))
        if (run < 1e-4 || Math.abs(p.y - q.y) > (MAX_GRADE + 1e-4) * run) { why = 'over the grade cap once smoothed'; return null }
      }
    }
    // Running beside a laid road only costs a search more, so a line may come right past its end.
    if (crossedTurnout(points, data.roadTurnouts ?? [])) { why = "runs through another road's turnaround"; return null }
    return { kind: 'plain', closed: false, width: ROAD_WIDTH, points, fords: [], arrives }
  }
  const nodeXZ = (k: number) => ({ x: X(k % n), z: X((k - (k % n)) / n) })
  /** The road from the node `end` back to the foot ring, outer end first. */
  const lay = (index: number, end: number, arrives: NonNullable<Road['arrives']>, endPoint?: RoadPoint): Road | null => {
    const start = starts[index]!
    const line: { x: number; z: number }[] = endPoint ? [endPoint] : []
    for (let k = end; k >= 0; k = prev[k]) line.push(nodeXZ(k))
    line.push(start.vertex)
    laidCost = dist[end]
    return build(line, endPoint ? endPoint.y : undefined, start.vertex.y, arrives)
  }

  /** The search cost at the far end of the road last built, for the census. */
  let laidCost = 0
  const roads: (Road | null)[] = anchors.map(() => null)
  /** Directions served by a loop laid from their neighbour. */
  const served = new Uint8Array(anchors.length)
  const accept = (index: number, road: Road) => {
    if (laidCost > stats.longestCost) stats.longestCost = laidCost
    roads[index] = road
    mark(road.points, ROAD_CLEAR, nearRoad, index + 1)
    mark(road.points, LS * 0.75, onRoad, index + 1)
  }
  /** The best few nodes by `score` (higher is better) among those the search settled. */
  const best = (score: (k: number) => number, count = 3): number[] => {
    const picks: { k: number; value: number }[] = []
    for (let k = rows.first * n; k < (rows.last + 1) * n; k++) {
      if (dist[k] === Infinity) continue
      const value = score(k)
      if (!(value > -Infinity)) continue
      if (picks.length === count && value <= picks[count - 1].value) continue
      // Keep picks apart, so a second try is a different place.
      const near = picks.findIndex(p => sq((p.k % n) - (k % n)) + sq(Math.floor(p.k / n) - Math.floor(k / n)) < sq(12))
      if (near >= 0) { if (value > picks[near].value) picks[near] = { k, value }; else continue }
      else picks.push({ k, value })
      picks.sort((p, q) => q.value - p.value || p.k - q.k)
      if (picks.length > count) picks.length = count
    }
    return picks.map(p => p.k)
  }
  /**
   * How close to its own direction a road must end. The first rounds hold it to DOT_END, so each
   * road serves the side of the mountain it sets out from. A direction with nothing there (on
   * dune ground the sea or the open flat is often off to one side) may then end anywhere in the
   * wedge its search covers. The grade and cross slope limits are the same in both.
   */
  let endDot = DOT_END
  const outward = (index: number, k: number) => UX[k] * anchors[index].dirX + UZ[k] * anchors[index].dirZ >= endDot
  const beyondFoot = (k: number, by: number) => RR[k] > footRadius(data, UX[k], UZ[k]) + by

  const toCoast = (index: number): Road | null => {
    search(index, SEARCH_GRADE, SEARCH_CROSS, DOT_SEARCH)
    const picks = best(k => {
      if (H[k] < 2.8 || H[k] > 7 || !outward(index, k) || !beyondFoot(k, 90)) return -Infinity
      const i = k % n, j = (k - i) / n
      if (i < 3 || j < 3 || i >= n - 3 || j >= n - 3) return -Infinity
      // The sea within two lattice steps: ground under the sea's surface, not a flat a little
      // over it (an Ice world's shore shelf sits between 0 and half a metre and is no coast).
      // Or a beach: the sea further off, down ground that never rises on the way. A road keeps
      // above the waterline, so on a gentle shore it stops at the head of the beach.
      let steps = 99
      for (let d = 0; d < 8; d++) {
        for (let step = 1; step <= BEACH_STEPS && step < steps; step++) {
          const qi = i + step * DI[d], qj = j + step * DJ[d]
          if (qi < 0 || qj < 0 || qi >= n || qj >= n) break
          const h = H[qj * n + qi]
          if (h > H[k] + 0.5) break
          if (h < SEA_LEVEL - 0.2) { steps = step; break }
        }
      }
      return steps === 99 ? -Infinity : -dist[k] - (steps > 2 ? 3 * steps * LS : 0)
    })
    for (const k of picks) {
      const road = lay(index, k, 'coast')
      if (!road) continue
      // Smoothing moves the end a little: the sea must still be within 24 m of where it finished.
      const end = road.points[0]
      let water = false
      for (let d = 0; d < 8 && !water; d++) {
        const len = DLEN[d] / LS
        for (let reach = 12; reach <= 24 && !water; reach += 12) {
          water = s.heightAt(end.x + DI[d] / len * reach, end.z + DJ[d] / len * reach) < SEA_LEVEL
        }
      }
      if (water) return road
      // The head of a beach: the sea in sight down open ground, and a turnout to stop on.
      let beach = false
      for (let d = 0; d < 8 && !beach; d++) {
        const len = DLEN[d] / LS
        for (let reach = 12; reach <= BEACH_STEPS * LS + 12; reach += 12) {
          const h = s.heightAt(end.x + DI[d] / len * reach, end.z + DJ[d] / len * reach)
          if (h > end.y + 1.5) break
          if (h < SEA_LEVEL) { beach = true; break }
        }
      }
      if (beach) {
        levelThroughDisc(road.points, true, end.x, end.z, TURNOUT_RADIUS, end.y)
        ;(data.roadTurnouts ??= []).push({ x: end.x, y: end.y, z: end.z, radius: TURNOUT_RADIUS })
        return road
      }
      why = 'the road stopped short of the sea'
    }
    return null
  }

  const toNeighbour = (index: number): Road | null => {
    const sides = [index === count - 1 ? 1 : index + 1, index === 1 ? count - 1 : index - 1].filter(o => roads[o])
    if (!sides.length) return null
    search(index, SEARCH_GRADE, SEARCH_CROSS, DOT_SADDLE)
    for (const other of sides) {
      const points = roads[other]!.points
      // Join the outer half of the neighbour (the middle of one that is itself a loop), so the
      // two make a circuit and not a second way onto the foot ring.
      const loop = roads[other]!.arrives === 'loop' || roads[other]!.arrives === 'circuit'
      let pick = -1, pickAt = -1, cost = Infinity
      for (let t = loop ? Math.ceil(points.length * 0.25) : 2; t < points.length * (loop ? 0.75 : 0.55); t++) {
        const k = Math.round((points[t].z + half) / LS) * n + Math.round((points[t].x + half) / LS)
        if (dist[k] < cost && dist[k] > 160) { cost = dist[k]; pick = k; pickAt = t }
      }
      if (pick < 0) continue
      const road = lay(index, pick, 'join', points[pickAt])
      if (road) return road
    }
    return null
  }

  /** A viewpoint or a meadow: open ground worth stopping on, finished with a turnout. */
  const toOpenGround = (index: number): Road | null => {
    search(index, SEARCH_GRADE, SEARCH_CROSS, DOT_SEARCH)
    sumGentle()
    const reach = MEADOW_REACH + 4
    const prominenceAt = (k: number): number => {
      const i = k % n, j = (k - i) / n
      // It stands over the ground 120 m off, and nothing 40 m off stands over it.
      let around = 0, hemmed = 0
      for (let d = 0; d < 8; d++) {
        const far = d < 4 ? 15 : 11, close = d < 4 ? 5 : 4
        around += H[(j + far * DJ[d]) * n + i + far * DI[d]]
        if (H[(j + close * DJ[d]) * n + i + close * DI[d]] > H[k] + 4) hemmed++
      }
      return hemmed > 2 ? 0 : H[k] - around / 8
    }
    const picks = best(k => {
      // The cheapest test that turns most ground away comes first.
      if (GX[k] * GX[k] + GZ[k] * GZ[k] > GENTLE * GENTLE || nearRoad[k]) return -Infinity
      if (!outward(index, k) || !beyondFoot(k, 140)) return -Infinity
      const i = k % n, j = (k - i) / n
      if (i < reach || j < reach || i >= n - reach || j >= n - reach) return -Infinity
      const prominence = prominenceAt(k), share = openShare(i, j)
      if (prominence < 5 && share < MEADOW_SHARE) return -Infinity
      // Further out is a better drive; a longer road costs a little.
      return (prominence >= 5 ? prominence * 4 : 0) + share * 20 + 0.04 * (RR[k] - footRadius(data, UX[k], UZ[k])) - dist[k] * 0.02
    })
    for (const k of picks) {
      const road = lay(index, k, prominenceAt(k) >= 5 ? 'viewpoint' : 'meadow')
      if (!road) continue
      const end = road.points[0]
      levelThroughDisc(road.points, true, end.x, end.z, TURNOUT_RADIUS, end.y)
      ;(data.roadTurnouts ??= []).push({ x: end.x, y: end.y, z: end.z, radius: TURNOUT_RADIUS })
      return road
    }
    return null
  }

  /**
   * One road for two neighbouring directions that have none: out from one, across, and in by the
   * other. With `circuit`, `other` is a way back between two directions instead: the road serves
   * `index` alone, keeps clear of the roads already laid, and is held to a length that makes it a
   * drive and not a second ring (twice the gap between its two ends on the ring, plus 400 m).
   */
  const toLoop = (index: number, other: number, circuit = false): Road | null => {
    // A circuit is short, so the search from its way back stops at the longest it could be.
    search(other, SEARCH_GRADE, SEARCH_CROSS, DOT_SEARCH, circuit ? 900 : SEARCH_REACH)
    distB = dist
    prevB = prev
    search(index, SEARCH_GRADE, SEARCH_CROSS, DOT_SADDLE)
    const picks = best(k => (distB[k] === Infinity || !outward(other, k) || !beyondFoot(k, 160) ? -Infinity : -(dist[k] + distB[k])))
    for (const k of picks) {
      const line: { x: number; z: number }[] = []
      const inward: { x: number; z: number }[] = []
      for (let q = prevB[k]; q >= 0; q = prevB[q]) inward.push(nodeXZ(q))
      line.push(starts[other]!.vertex, ...inward.reverse())
      for (let q = k; q >= 0; q = prev[q]) line.push(nodeXZ(q))
      line.push(starts[index]!.vertex)
      laidCost = Math.max(dist[k], distB[k])
      const road = build(line, starts[other]!.vertex.y, starts[index]!.vertex.y, circuit ? 'circuit' : 'loop')
      if (!road) continue
      if (circuit) {
        const a = starts[other]!.vertex, b = starts[index]!.vertex
        const gap = Math.sqrt(sq(a.x - b.x) + sq(a.z - b.z))
        if (road.points.length * 4 > 2 * gap + 400) { circuitWhy[index] = 'the circuit would be too long'; continue }
        if (road.points.some(p => nearRoad[Math.round((p.z + half) / LS) * n + Math.round((p.x + half) / LS)])) {
          circuitWhy[index] = 'the circuit would run beside another road'; continue
        }
      }
      // The two legs must stay apart: one road, not a road doubled back along itself.
      const points = road.points
      let doubled = false
      for (let t = 0; t < points.length && !doubled; t++) {
        for (let u = t + 30; u < points.length; u++) {
          if (sq(points[t].x - points[u].x) + sq(points[t].z - points[u].z) < sq(34)) { doubled = true; break }
        }
      }
      if (doubled) { why = 'the two legs of the loop run together'; continue }
      return road
    }
    return null
  }

  /** A direction left without a road: note the crossing to its neighbour if only steepness refused it. */
  const noteSaddle = (index: number) => {
    const sides = [index === count - 1 ? 1 : index + 1, index === 1 ? count - 1 : index - 1].filter(o => starts[o])
    if (!sides.length) return
    // The neighbouring direction is a few hundred metres round: nothing further matters to a note.
    search(index, SADDLE_GRADE, SADDLE_CROSS, DOT_SADDLE, 1500)
    for (const other of sides) {
      let end = -1, cost = Infinity
      for (let k = 0; k < N; k++) {
        if (dist[k] >= cost || UX[k] * anchors[other].dirX + UZ[k] * anchors[other].dirZ < 0.97 || !beyondFoot(k, 140)) continue
        cost = dist[k]; end = k
      }
      if (end < 0) continue
      let top = end, grade = 0
      for (let k = end; prev[k] >= 0; k = prev[k]) {
        const p = prev[k]
        const run = Math.sqrt(sq(X(k % n) - X(p % n)) + sq(X(Math.floor(k / n)) - X(Math.floor(p / n))))
        grade = Math.max(grade, Math.abs(H[k] - H[p]) / run)
        if (H[k] > H[top]) top = k
      }
      if (grade <= SEARCH_GRADE) continue
      const from = starts[index]!.vertex
      ;(data.roadSaddles ??= []).push({
        x: X(top % n), y: H[top], z: X(Math.floor(top / n)), grade,
        from: { x: from.x, z: from.z }, to: { x: X(end % n), z: X(Math.floor(end / n)) },
      })
    }
  }

  const open = () => L.routeAnchors.map((_, index) => index).filter(index => index > 0 && starts[index] && !roads[index] && !served[index])
  lap('setup')
  if (sea) for (const index of open()) { const road = toCoast(index); if (road) accept(index, road) }
  lap('coast')
  for (const index of open()) { const road = toNeighbour(index); if (road) accept(index, road) }
  lap('join')
  for (const index of open()) { const road = toOpenGround(index); if (road) accept(index, road) }
  lap('open ground')
  endDot = DOT_SEARCH
  if (sea) for (const index of open()) { const road = toCoast(index); if (road) accept(index, road) }
  for (const index of open()) { const road = toOpenGround(index); if (road) accept(index, road) }
  endDot = DOT_END
  lap('wide wedge')
  // Two neighbours still without a road share a loop.
  for (const index of open()) {
    const other = index === count - 1 ? 1 : index + 1
    if (other === index || roads[other] || served[other] || !starts[other] || served[index]) continue
    const road = toLoop(index, other)
    if (road) { accept(index, road); served[other] = 1 }
  }
  // A road laid in the last two rounds may be the neighbour another direction was waiting for.
  for (const index of open()) { const road = toNeighbour(index); if (road) accept(index, road) }
  lap('loops')
  // Through cuttings: the same arrivals, graded on the smoothed ground, for a direction whose
  // first hundred metres are dune ribs. A road cuts a rib; it does not cut a crag.
  cutting = true
  endDot = DOT_SEARCH
  if (sea) for (const index of open()) { const road = toCoast(index); if (road) accept(index, road) }
  for (const index of open()) { const road = toOpenGround(index); if (road) accept(index, road) }
  endDot = DOT_END
  cutting = false
  lap('cuttings')
  // Ground to drive and nowhere to arrive (dunes, mostly): out and home again by the next way back.
  for (const index of open()) {
    // Only where the direction's own search (the one it has already made) found ground to make a drive of.
    search(index, SEARCH_GRADE, SEARCH_CROSS, DOT_SEARCH)
    let ground = 0
    for (let k = 0; k < N && ground < 160; k++) if (dist[k] !== Infinity && beyondFoot(k, 160)) ground++
    if (ground < 160) continue
    for (const way of [between(index, true), between(index, false)]) {
      if (!starts[way]) continue
      const road = toLoop(index, way, true)
      if (road) { accept(index, road); break }
    }
  }
  lap('circuits')
  // Crossings are noted where they are used: the Alpine pass easing reads data.roadSaddles.
  if (data.settings.kind === KIND_ALPINE) for (const index of open()) noteSaddle(index)
  for (let index = 1; index < count; index++) {
    if (roads[index] || served[index]) continue
    // No start: the foot ring is open there for the outflow. No road by design, so not a refusal.
    if (!starts[index]) continue
    why = 'no target'
    // Try once more only to say why: what the search reached, and what stopped the last line.
    endDot = DOT_SEARCH
    const road = toOpenGround(index)
    endDot = DOT_END
    if (road) { accept(index, road); continue }
    let settled = 0, furthest = 0, far = -1
    for (let k = 0; k < N; k++) {
      if (dist[k] === Infinity) continue
      settled++
      const out = RR[k] - footRadius(data, UX[k], UZ[k])
      if (out > furthest) { furthest = out; far = k }
    }
    // A lobe: over a hectare of road ground reaching well out, whose far end has ground
    // standing 12 m over it within 40 m on five sides of eight.
    if (why === 'no target' && far >= 0 && furthest >= 120 && settled * LS * LS >= 10000) {
      const i = far % n, j = (far - i) / n
      let hemmed = 0
      for (let d = 0; d < 8; d++) {
        for (let step = 2; step <= 5; step++) {
          const qi = i + step * DI[d], qj = j + step * DJ[d]
          if (qi < 0 || qj < 0 || qi >= n || qj >= n) break
          if (H[qj * n + qi] > H[far] + 12) { hemmed++; break }
        }
      }
      if (hemmed >= 5) why = 'box canyon'
    }
    if (why === 'no target' && circuitWhy[index]) why = circuitWhy[index]
    ;(data.roadRefusals ??= []).push({ index, reachable: settled * LS * LS / 10000, furthest, why })
  }
  lap('notes')
  if (reserved) roads[reserved.index] = reserved.road
  return roads.slice(0, count)
}
