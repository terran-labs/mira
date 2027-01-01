/**
 * Narwhals in the open leads (#1019, on #892's leads).
 *
 * A small pod, three adults and a calf, lives in the deepest open water the lead plan offers: a run of
 * a lead's capsules (or a pool) wide and deep enough that a 4.2 m body and a 2 m tusk always clear the
 * ice. The home is found by query from the plan, so longer and wider leads are simply more range. With
 * no water good enough the world has no pod: none is ever squeezed in.
 *
 * Real behaviour this draws on: narwhals travel in small groups, surface to breathe in a loose rhythm
 * with the head and tusk rising first, and rest at the surface; drone footage (2025) shows them raising
 * tusks near vertical out of the water and touching or crossing them ("tusking"), which reads here as a
 * slow greeting. They are curious: one turns to look at a person who waits quietly.
 *
 * The round: the pod swims out along the run and back on two lanes a few metres apart, turning in an
 * easy loop at each end; at the far end it gathers in a loose circle and rests upright with tusks out
 * of the water, two of them slowly touching tusks, then disperses and swims on.
 *
 * To be met (#1019, #1065): in the middle of a great lead the pod is 20 to 40 m from anywhere a vehicle
 * can stand, a speck in the game's own view, and a pod that swims past shows one breath and is gone. So
 * where the lead allows, the pod keeps along one shore (`NarwhalEdge`), and stops there at one breathing
 * place after another. At each the three adults come up in turns, twelve seconds apart, the calf a beat
 * after its mother, twice round; then they swim on under water to the next, some sixteen metres further.
 * So whoever stands there sees one of them every few seconds. They keep to the stretch of the lead with
 * the most flat ice beside it. The ice slopes away under the water from its edge, 2.6 m down for every
 * `shelf` metres, so 12 to 13 m off is as near as a breathing body has water under it. A pod whose lead
 * has no such shore keeps the middle line and its own hours, the leading pair breathing together.
 *
 * Every position is a pure function of the lead plan, the world seed and the room clock. Planning uses
 * integer hashing and + - * / sqrt only; trigonometry is in the pose. Acts: 'travel', 'breathe',
 * 'rest', 'tusk'; 'look' is applied by the family when someone waits nearby (index.ts).
 * There is no fear state because none exists.
 */
import { wrapCoord } from '../../../../shared/wrap'
import { drain, type SliceStep } from '../../../core/sliced'
import { hash2, subSeed } from '../../terrain/noise'
import { SHELF_DROP, leadEdgeAt, type LeadPlan } from '../../terrain/seaLeads'
import { strokePhase } from '../seaFauna/swimBody'
import type { Attention } from './attention'
import type { WhalePose } from './models/types'
import { flatIce, type IceWorld } from './plan'
import type { IceBody } from './pose'

/** Narrowest open water (metres from the centre line to the shelf) the pod will use. */
export const NARWHAL_MIN_OPEN = 7
/** Shallowest water (metres) anywhere along the run. */
export const NARWHAL_MIN_DEPTH = 5.5
/** Cruise speed, m/s. */
export const NARWHAL_SPEED = 1.5
/** Body length (m) and the reach of the tusk ahead of the body's centre. */
export const NARWHAL_HALF = 2.1
const LANE = 2.4
/** Shallow nose-first rise, in radians. */
const BREATH_PITCH = .225
/** Where along the tusk (root frame, metres at scale 1) the two greeting tusks cross, and their pitch. */
const CROSS_AT = 3.1, CROSS_PITCH = .6
const REST = 46
const CROSS_HEIGHT = 1
// At a breathing place the third adult used to close in from behind.
// The shelf often left no water for her tusk under the flukes ahead.
// Give her a full lane alongside the mother, clear of both sets of flippers.
const ADULT_GAP = 1.6, CALF_ASIDE = ADULT_GAP + 1.24
const NARWHAL_EDGE = 14.5, GREET_EDGE = 13, CALF_EDGE = 11.4, CALF_EDGE_LEAST = -10.7
/** Metres along a turn for the clock. The outside lane swims further than the inside one. */
const SHORE_TURN = Math.PI * 3
/** Distance to fan out into open water for the turn and come back to the ice. */
const RUN_IN = 12
/** Seconds from the start of the rest to the breath that falls in it. */
const REST_BREATH = 13.5
/** A pod at its shore, seconds: under way from one breathing place to the next, with a slow start and end of `RAMP`, and still at each. */
const MOVE = 20, RAMP = 5, STAY = 65
/** The turns of a stay: seconds from one to the next, the first a moment before they have come to rest; and how often each comes up. */
const TURN = 12, TURN_FROM = -1, ROUNDS = 2
/** The furthest from one place to the next, metres. */
const STEP = 16.5
/** The most of a lead's length a pod keeps to, metres: a round of a quarter of an hour, so the tusks cross as often as they did. */
const RANGE = 91
/** Resting depth between breaths, metres. */
const LIE = 1.15
/** The steepest the shore line runs in or out where the lead widens or narrows, metres for each metre along. */
const STEEP = .5
/** The furthest the shore line may be from the middle line, metres. */
const FAR_SHORE = 45

export interface NarwhalMember {
  scale: number; back: number; lane: number; calf: boolean; breathEvery: number; breathPhase: number; slot: number
  tuskPitch: number; tuskYaw: number
}

interface SwimLine { line: Float64Array; at: Float64Array; length: number }
/** The route along the chosen shore, measured from its own bends. */
export interface NarwhalEdge extends SwimLine {
  /** Metres round the loop at which it stops: the start, `stays` places on the way out, the greeting, as many on the way home, and the start again. */
  stops: Float64Array
  stays: number
  /** When each member's breaths begin, seconds of the round. */
  breaths: Float64Array[]
}

export interface NarwhalPod {
  /** Which way round it swims: 1 has the outward lane on the right normal of the line, (-hz, hx); -1 is the mirror image. With an edge, its shore lies on that side of the line. */
  hand: 1 | -1
  /** Where it gathers to rest and greet, and the way the greeting pair lies. */
  gather: { x: number; z: number; hx: number; hz: number }
  edge: NarwhalEdge | null
  /**
   * The line along each shore it could keep to, x,z pairs, one for each point of its own line. Which of them it does keep to
   * depends on what lives and grows beside it, which not every asker knows: the ice slabs stay clear of both (terrain/floes/mount.ts).
   */
  shores: Float64Array[]
  /** The run's centre line, x,z pairs, from one end to the other. */
  line: Float64Array
  /** Cumulative length at each point, metres. */
  at: Float64Array
  length: number
  members: NarwhalMember[]
  /** Seconds to the far end, resting there, and the whole round; the clock offset. */
  out: number
  rest: number
  period: number
  offset: number
  sea: number
}

const unit = (h: number): number => (h >>> 8) / 16777216

/**
 * Water depth at (x, z): the sea down to the higher of the bed and the shelving ice under the lead
 * (the ice-top grid starts its drop one grid cell inside the edge, terrain/seaLeads.ts). Without
 * interpolation; callers keep a metre or more of margin.
 */
export function leadDepthAt(plan: LeadPlan, world: IceWorld, x: number, z: number, cell: number): number {
  const edge = leadEdgeAt(plan, x, z)
  if (!(edge < 0)) return 0
  const shelf = SHELF_DROP * Math.max(0, -edge - cell) / plan.shelf
  return Math.min(plan.sea - world.ground(x, z), shelf)
}

/** Where the pod surfaces to rest: its far end. The ice slabs keep clear of the pod, not the pod of them (terrain/floes/mount.ts). */
export function narwhalBreathingSpots(pod: NarwhalPod): [number, number][] {
  return [[pod.gather.x, pod.gather.z]]
}

/** Plan the pod, or null when no water in the plan is wide and deep enough. */
export function planNarwhals(world: IceWorld, leads: LeadPlan | null, cell: number): NarwhalPod | null {
  return drain(planNarwhalsSteps(world, leads, cell))
}

/** `planNarwhals` in pieces, for the start behind a lobby that keeps moving (#866): finding the two shores takes nearly all of its time. */
export function* planNarwhalsSteps(world: IceWorld, leads: LeadPlan | null, cell: number): Generator<SliceStep, NarwhalPod | null> {
  if (!leads || !leads.count) return null
  const seed = subSeed(world.seed, 0x1019a)
  const caps = leads.caps
  let best: number[] = [], bestLen = 0
  // Within each shape, the longest run of consecutive capsules that is all wide and deep enough.
  for (let s = 0; s + 1 < leads.shapes.length; s++) {
    let run: number[] = [], len = 0
    const flush = () => { if (len > bestLen || (run.length && !best.length)) { best = run; bestLen = len } run = []; len = 0 }
    for (let c = leads.shapes[s]; c < leads.shapes[s + 1]; c++) {
      const k = c * 5, open = caps[k + 4] - leads.shelf
      const mx = (caps[k] + caps[k + 2]) / 2, mz = (caps[k + 1] + caps[k + 3]) / 2
      const deep = leadDepthAt(leads, world, mx, mz, cell) >= NARWHAL_MIN_DEPTH
      if (open >= NARWHAL_MIN_OPEN + LANE && deep) { run.push(c); len += Math.sqrt((caps[k + 2] - caps[k]) ** 2 + (caps[k + 3] - caps[k + 1]) ** 2) + 1e-3 }
      else flush()
    }
    flush()
  }
  if (!best.length) return null
  // The centre line: the run's end points, with a pool (a capsule with no length) given a short axis.
  const pts: number[] = []
  for (let i = 0; i < best.length; i++) {
    const k = best[i] * 5
    if (i === 0) pts.push(caps[k], caps[k + 1])
    pts.push(caps[k + 2], caps[k + 3])
  }
  let length = 0
  const at = [0]
  for (let i = 1; i < pts.length / 2; i++) {
    length += Math.sqrt((pts[i * 2] - pts[i * 2 - 2]) ** 2 + (pts[i * 2 + 1] - pts[i * 2 - 1]) ** 2)
    at.push(length)
  }
  if (length < 8) {
    // A round pool: swim a short line across it, square to nothing in particular, inside its open water.
    const k = best[0] * 5, open = caps[k + 4] - leads.shelf - LANE - NARWHAL_HALF
    const cx = (caps[k] + caps[k + 2]) / 2, cz = (caps[k + 1] + caps[k + 3]) / 2
    pts.length = 0; pts.push(cx - open * 0.7, cz, cx + open * 0.7, cz)
    at.length = 0; at.push(0, open * 1.4); length = open * 1.4
    if (length < 6) return null
  }
  // Round the corners: resample every 2 m, three passes of corner cutting (Chaikin), resample again,
  // so lanes offset from the line never jump and headings turn smoothly (+ - * / sqrt only).
  {
    let line = resample(pts, 2)
    for (let pass = 0; pass < 3; pass++) line = chaikin(line)
    const smooth = resample(line, 2)
    pts.length = 0; for (const v of smooth) pts.push(v)
    at.length = 0; at.push(0); length = 0
    for (let i = 1; i < pts.length / 2; i++) {
      length += Math.sqrt((pts[i * 2] - pts[i * 2 - 2]) ** 2 + (pts[i * 2 + 1] - pts[i * 2 - 1]) ** 2)
      at.push(length)
    }
  }
  const members: NarwhalMember[] = []
  const familyBreath = 50 + 40 * unit(hash2(0, 4, seed))
  const familyPhase = 200 * unit(hash2(0, 5, seed))
  for (let m = 0; m < 4; m++) {
    const calf = m === 3
    members.push({
      scale: calf ? 0.55 : 0.92 + 0.14 * unit(hash2(m, 1, seed)),
      // The leading adults share a station, including on bends. The calf has
      // the outside of the turn and surfaces just after its mother.
      back: calf ? .55 : m === 2 ? 9 + unit(hash2(m, 2, seed)) : 0,
      lane: calf ? 1.96 : m === 0 ? .48 : m === 1 ? -1.38 : .4 * unit(hash2(m, 3, seed)),
      calf, slot: m,
      // Separate the four silhouettes even when the leading pair share a breath.
      tuskPitch: (m - 1.5 + .5 * (unit(hash2(m, 6, seed)) - .5)) * .021,
      tuskYaw: (m % 2 ? -1 : 1) * (.009 + .014 * unit(hash2(m, 7, seed))),
      breathEvery: m === 2 ? 50 + 40 * unit(hash2(m, 4, seed)) : familyBreath,
      breathPhase: m === 2 ? 200 * unit(hash2(m, 5, seed)) : familyPhase - (calf ? .8 : m * .22),
    })
  }
  const out = (length + Math.PI * LANE) / NARWHAL_SPEED
  const period = 2 * out + REST
  const pod: NarwhalPod = {
    line: Float64Array.from(pts), at: Float64Array.from(at), length, members,
    out, rest: REST, period, offset: period * unit(hash2(9, 9, seed)), sea: leads.sea,
    hand: 1, gather: { x: 0, z: 0, hx: 1, hz: 0 }, edge: null, shores: [],
  }
  lineAt(pod, length, pod.gather)
  yield* comeToShore(pod, world, leads, cell)
  return pod
}

/** A pod's round along one shore: the line, where the greeting lies, the places it stops at, and how much of it a driver can stand beside. */
interface Shore extends SwimLine { side: 1 | -1; gather: { x: number; z: number }; stops: number[]; stays: number; stand: number; places: number }

/** Cumulative length at each point of a line of x,z pairs. */
function measured(line: Float64Array): SwimLine {
  const at = new Float64Array(line.length / 2)
  for (let i = 1; i < at.length; i++) at[i] = at[i - 1] + Math.sqrt((line[i * 2] - line[i * 2 - 2]) ** 2 + (line[i * 2 + 1] - line[i * 2 - 1]) ** 2)
  return { line, at, length: at[at.length - 1] }
}

/** Use the same breathing places in both directions. Leave open water
 * at each end to bring the four lanes round before the next stop. */
function placesOn(length: number, intervals?: number) {
  const leg = length + SHORE_TURN, run = Math.min(RUN_IN, length / 3)
  const home = Math.min(2, run / 2), count = intervals ?? Math.ceil((length - 2 * run) / STEP)
  const along = Array.from({ length: count + 1 }, (_, i) => run + i * (length - 2 * run) / count)
  const stops = [home, ...along, leg, ...along.map(s => leg + s), 2 * leg + home]
  return { stops, stays: along.length, along: [home, ...along] }
}

/** The stretches of its lead a pod may keep to, by their first and last point: all of a short one, else from the middle outward. */
function stretches(at: Float64Array): [number, number][] {
  const n = at.length
  if (at[n - 1] <= RANGE) return [[0, n - 1]]
  const long = Math.floor(RANGE / 2), room = n - 1 - long, step = Math.max(20, Math.ceil(room / 6)), first = room >> 1, out: [number, number][] = [[first, first + long]]
  for (let by = step; by <= first; by += step) out.push([first + by, first + by + long], [first - by, first - by + long])
  return out
}

/** Give the pod its shore and its breathing places, or leave it in the middle. */
function* comeToShore(pod: NarwhalPod, world: IceWorld, leads: LeadPlan, cell: number): Generator<SliceStep, void> {
  let best: Shore | null = null
  // Floes are planned without knowing which bank a camp or a plant might rule out.
  // Keep the full middle run and the outermost usable route on each side on its grid.
  const banks = new Map<number, Float64Array>()
  for (const [i, j] of stretches(pod.at)) {
    const part = measured(pod.line.slice(i * 2, j * 2 + 2))
    for (const side of [1, -1] as const) {
      const shore = yield* shoreOn(part, side, world, leads, cell)
      if (!shore?.stand) continue
      if (!best || shore.stand / shore.places > best.stand / best.places) best = shore
      let bank = banks.get(side)
      if (!bank) { bank = pod.line.slice(); banks.set(side, bank); pod.shores.push(bank) }
      for (let k = i; k <= j; k++) {
        lineAt(shore, shore.length * (k - i) / (j - i), scratch)
        const a = 2 * k, x = pod.line[a], z = pod.line[a + 1]
        if ((scratch.x - x) ** 2 + (scratch.z - z) ** 2 > (bank[a] - x) ** 2 + (bank[a + 1] - z) ** 2) {
          bank[a] = scratch.x; bank[a + 1] = scratch.z
        }
      }
    }
    if (world.clear && best && best.stand === best.places) break
  }
  if (!best) return
  const { stops, stays } = best, lucky = pod.offset / pod.period
  pod.hand = best.side
  lineAt(best, best.length, pod.gather)
  pod.gather.x = best.gather.x; pod.gather.z = best.gather.z
  pod.out = (stays + 1) * MOVE + stays * STAY
  pod.period = pod.out + pod.rest + (stays + 1) * (MOVE + STAY)
  pod.offset = lucky * pod.period
  // At a shore they stop abreast. The calf keeps the outside of its
  // mother's turn. Each breath still rises on the animal's own clock.
  const lanes = [ADULT_GAP, -ADULT_GAP, 0, CALF_ASIDE]
  for (const m of pod.members) { m.back = 0; m.lane = lanes[m.slot] }
  // Each stay but the greeting, by when they have come to rest there.
  const rests: number[] = []
  for (let k = 0; k < stays; k++) rests.push(k * (MOVE + STAY) + MOVE)
  for (let k = 0; k <= stays; k++) rests.push(pod.out + pod.rest + k * (MOVE + STAY) + MOVE)
  const breaths = pod.members.map(m => {
    // The calf comes up a beat after its mother, in her turn.
    const turnOf = m.calf ? 0 : m.slot, late = m.calf ? .8 : 0, starts = [pod.out + REST_BREATH + (m.calf ? .8 : m.slot * .22)]
    for (const rest of rests) for (let round = 0; round < ROUNDS; round++) starts.push(rest + TURN_FROM + late + TURN * (turnOf + 3 * round))
    return Float64Array.from(starts).sort()
  })
  pod.edge = { line: best.line, at: best.at, length: best.length, stops: Float64Array.from(stops), stays, breaths }
}

/** The shore on one side of the line, or null where it is out of reach or leaves no depth for the greeting. */
function* shoreOn(pod: SwimLine, side: 1 | -1, world: IceWorld, leads: LeadPlan, cell: number): Generator<SliceStep, Shore | null> {
  let n = pod.line.length / 2, line = new Float64Array(n * 2)
  const across = new Float64Array(n)
  const edge = (x: number, z: number) => leadEdgeAt(leads, x, z)
  const here = { x: 0, z: 0, hx: 1, hz: 0 }
  for (let i = 0; i < n; i++) {
    if (i % 16 === 0) yield
    lineAt(pod, pod.at[i], here)
    const nx = -here.hz * side, nz = here.hx * side
    let r = 0
    for (let d = 0; d <= FAR_SHORE; d += .5) {
      const x = here.x + nx * d, z = here.z + nz * d
      if (edge(x, z) > -NARWHAL_EDGE) break
      r = d
    }
    if (r >= FAR_SHORE) return null
    across[i] = r
  }
  for (let i = 1; i < n; i++) across[i] = Math.min(across[i], across[i - 1] + STEEP * (pod.at[i] - pod.at[i - 1]))
  for (let i = n - 2; i >= 0; i--) across[i] = Math.min(across[i], across[i + 1] + STEEP * (pod.at[i + 1] - pod.at[i]))
  for (let i = 0; i < n; i++) {
    lineAt(pod, pod.at[i], here)
    line[i * 2] = here.x - here.hz * side * across[i]; line[i * 2 + 1] = here.z + here.hx * side * across[i]
  }
  // An animal does not follow every notch of the ice. Smoothed over the length of a bend, where the square across from the middle
  // leaps along the shore, and drawn in again where that brought it too near.
  let mid = pod.line
  smoothAcross(line, mid, 4, 4)
  for (let pass = 0; pass < 3; pass++) {
    yield
    for (let i = 0; i < n; i++) {
      const dx = pod.line[i * 2] - line[i * 2], dz = pod.line[i * 2 + 1] - line[i * 2 + 1], l = Math.sqrt(dx * dx + dz * dz)
      if (l < 1) continue
      // The line itself, and the calf between it and the ice.
      const near = Math.max(edge(line[i * 2], line[i * 2 + 1]) + NARWHAL_EDGE - 1.5, edge(line[i * 2] - dx / l * CALF_ASIDE, line[i * 2 + 1] - dz / l * CALF_ASIDE) + CALF_EDGE)
      if (near > 0 && l > near) { line[i * 2] += dx / l * near; line[i * 2 + 1] += dz / l * near }
    }
    smoothAcross(line, mid, 4, 1)
  }
  /** Moves the line sideways by `d` at one place, and less and less up to `reach` metres before and after. */
  const lean = (s: number, nx: number, nz: number, d: number, reach: number): void => {
    for (let j = 0; j < n; j++) {
      const w = ease(1 - Math.abs(pod.at[j] - s) / reach)
      line[j * 2] += nx * d * w; line[j * 2 + 1] += nz * d * w
    }
  }
  // At the ends the pod turns, and reaches past the end of the line.
  for (const [i, over] of [[0, -4.5], [n - 1, 4.5]]) {
    lineAt(pod, pod.at[i], here)
    const nx = -here.hz * side, nz = here.hx * side
    let d = 0
    while (d < FAR_SHORE && edge(line[i * 2] - nx * d + here.hx * over, line[i * 2 + 1] - nz * d + here.hz * over) > CALF_EDGE_LEAST) d += .5
    if (d) lean(pod.at[i], nx, nz, -d, 40)
  }
  // From here on it is the pod's own line, by its own length: every member keeps its way beside the shore, not beside the middle.
  const even = (): void => {
    roundOff(line)
    mid = Float64Array.from(resample(Array.from(line), 2)); line = mid.slice(); n = line.length / 2
    pod = measured(mid)
  }
  even()
  if (pod.length < 8) return null
  const planned = placesOn(pod.length)
  // Centre the three adult lanes over deep water at each breathing place,
  // then draw back from any point of the ice that comes too near the calf.
  for (let pass = 0; pass < 4; pass++) {
    yield
    if (pass) smoothAcross(line, mid, 3, 1)
    for (const s of planned.along) {
      lineAt(pod, s, here)
      const i = nearestIndex(pod, s), nx = -here.hz * side, nz = here.hx * side
      const a = pod.at[i - 1], b = pod.at[i], u = b > a ? (s - a) / (b - a) : 0
      const x = line[i * 2 - 2] + (line[i * 2] - line[i * 2 - 2]) * u, z = line[i * 2 - 1] + (line[i * 2 + 1] - line[i * 2 - 1]) * u
      const far = (d: number): boolean => edge(x + nx * d, z + nz * d) < -NARWHAL_EDGE
      const out = far(0)
      let d = 0
      while (Math.abs(d) < 8 && far(d) === out) d += out ? .1 : -.1
      if (Math.abs(d) < 8) lean(s, nx, nz, d, 15)
    }
    const away = new Float64Array(n)
    for (let i = 0; i < n; i++) {
      lineAt(pod, pod.at[i], here)
      const x = line[i * 2] - here.hz * side * CALF_ASIDE, z = line[i * 2 + 1] + here.hx * side * CALF_ASIDE
      away[i] = Math.max(0, edge(x, z) - CALF_EDGE_LEAST)
    }
    const push = new Float64Array(n)
    for (let i = 0; i < n; i++) if (away[i]) for (let j = 0; j < n; j++) push[j] = Math.max(push[j], away[i] * ease(1 - Math.abs(pod.at[j] - pod.at[i]) / 12))
    for (let i = 0; i < n; i++) if (push[i]) {
      lineAt(pod, pod.at[i], here)
      line[i * 2] += here.hz * side * push[i]; line[i * 2 + 1] -= here.hx * side * push[i]
    }
  }
  even()
  // The greeting: as near as every body in it has water under it, those resting beside the pair on the open side.
  lineAt(pod, pod.length, here)
  const nx = -here.hz * side, nz = here.hx * side
  const deep = (x: number, z: number, a: number) => leadDepthAt(leads, world, x + here.hx * a, z + here.hz * a, cell)
  let r = NaN
  for (let d = -12; d <= 6; d += .25) {
    const x = here.x + nx * d, z = here.z + nz * d
    if (edge(x, z) > -GREET_EDGE || Math.min(deep(x, z, 0), deep(x, z, 2.7), deep(x, z, -2.7)) < 2.42 || Math.min(deep(x, z, 4.2), deep(x, z, -4.2)) < 2.2) { if (r === r) break; continue }
    r = d
  }
  if (!(r === r)) return null
  const gather = { x: here.x + nx * r, z: here.z + nz * r }
  /** Flat ice for a vehicle straight across from a place on the shore line. */
  const stands = (x: number, z: number, nx: number, nz: number): boolean => {
    for (let d = 8; d < 26; d += 1) if (edge(x + nx * d, z + nz * d) > 4) return flatIce(world, x + nx * d, z + nz * d) && flatIce(world, x + nx * (d + 4), z + nz * (d + 4))
    return false
  }
  let stand = stands(gather.x, gather.z, nx, nz) ? 2 : 0
  // Rounding may change the measured length by a fraction of a metre.
  // Keep the stops the bank was fitted to, including on the return.
  const { stops, stays, along: places } = placesOn(pod.length, planned.stays - 1)
  for (const s of places) {
    lineAt(pod, s, here)
    if (stands(here.x, here.z, -here.hz * side, here.hx * side)) stand++
  }
  return { side, line, at: pod.at, length: pod.length, gather, stops, stays, stand, places: places.length + 2 }
}

/**
 * Evens out the way across from the middle line to the shore line: each the mean of its neighbours up to `reach` points away,
 * `passes` times. At the ends, where the pod turns, of those on the one side, so the last step is no longer than the others.
 */
function smoothAcross(line: Float64Array, mid: Float64Array, reach: number, passes: number): void {
  const n = line.length / 2
  for (let pass = 0; pass < passes; pass++) {
    const was = line.map((v, i) => v - mid[i])
    for (let i = 0; i < n; i++) {
      const from = Math.max(0, i - reach), to = Math.min(n - 1, i + reach)
      let x = 0, z = 0
      for (let j = from; j <= to; j++) { x += was[j * 2]; z += was[j * 2 + 1] }
      line[i * 2] = mid[i * 2] + x / (to - from + 1); line[i * 2 + 1] = mid[i * 2 + 1] + z / (to - from + 1)
    }
  }
}

// On the return the calf can be over six metres inside a bend. Allow room
// for its lane to curve too, even where the shore turns away from it.
const BEND = .987
/** Draws in every corner sharper than that, a little at a time. */
function roundOff(line: Float64Array): void {
  for (let pass = 0; pass < 12; pass++) {
    let sharp = false
    for (let i = 1; i < line.length / 2 - 1; i++) {
      const k = i * 2, ax = line[k] - line[k - 2], az = line[k + 1] - line[k - 1], bx = line[k + 2] - line[k], bz = line[k + 3] - line[k + 1]
      if (ax * bx + az * bz >= BEND * Math.sqrt((ax * ax + az * az) * (bx * bx + bz * bz))) continue
      sharp = true
      line[k] += (bx - ax) / 4; line[k + 1] += (bz - az) / 4
    }
    if (!sharp) return
  }
}

/** Points every `step` metres along a polyline of x,z pairs (ends kept). The last step may be half as long again, never a sliver, whose heading is nobody's. */
function resample(pts: readonly number[], step: number): number[] {
  const out = [pts[0], pts[1]]
  let carry = 0
  for (let i = 2; i < pts.length; i += 2) {
    const ax = pts[i - 2], az = pts[i - 1], bx = pts[i], bz = pts[i + 1]
    const l = Math.sqrt((bx - ax) ** 2 + (bz - az) ** 2)
    let d = step - carry
    while (d < l) { out.push(ax + (bx - ax) * d / l, az + (bz - az) * d / l); d += step }
    carry = l - (d - step)
  }
  if (carry < step / 2 && out.length > 2) out.length -= 2
  out.push(pts[pts.length - 2], pts[pts.length - 1])
  return out
}
/** One pass of corner cutting, ends kept. */
function chaikin(pts: readonly number[]): number[] {
  const out = [pts[0], pts[1]]
  for (let i = 2; i < pts.length; i += 2) {
    const ax = pts[i - 2], az = pts[i - 1], bx = pts[i], bz = pts[i + 1]
    out.push(ax * 0.75 + bx * 0.25, az * 0.75 + bz * 0.25, ax * 0.25 + bx * 0.75, az * 0.25 + bz * 0.75)
  }
  out.push(pts[pts.length - 2], pts[pts.length - 1])
  return out
}

const clamp01 = (u: number): number => (u < 0 ? 0 : u > 1 ? 1 : u)
const ease = (u: number): number => { const c = clamp01(u); return c * c * (3 - 2 * c) }
const wrap = (t: number, p: number): number => ((t % p) + p) % p
const yawOf = (hx: number, hz: number): number => Math.atan2(-hz, hx)
const turnTo = (a: number, b: number, k: number): number => a + Math.atan2(Math.sin(b - a), Math.cos(b - a)) * k

/** The first point at or past `d` metres along the line, never the start. Points lie 2 m apart at most, but for the last, so none before half of `d` can be. */
function nearestIndex(pod: SwimLine, d: number): number {
  const n = pod.line.length / 2
  let i = Math.max(1, Math.min(n - 1, Math.floor(d / 2)))
  while (i < n - 1 && pod.at[i] < d) i++
  return i
}

/** The point `s` metres along the centre line, with its unit heading. */
function lineAt(pod: SwimLine, s: number, out: { x: number; z: number; hx: number; hz: number }): void {
  const n = pod.line.length / 2
  const d = Math.max(0, Math.min(pod.length, s))
  const i = nearestIndex(pod, d)
  const a = pod.at[i - 1], b = pod.at[i], u = b > a ? (d - a) / (b - a) : 0
  const ax = pod.line[(i - 1) * 2], az = pod.line[(i - 1) * 2 + 1], bx = pod.line[i * 2], bz = pod.line[i * 2 + 1]
  out.x = ax + (bx - ax) * u; out.z = az + (bz - az) * u
  // Follow a quadratic arc round each corner. Blending only the heading
  // left the centre on a kink, magnified at the calf's offset on a bend.
  const seg = (j: number, o: { x: number; z: number }) => {
    const k = Math.max(1, Math.min(n - 1, j))
    const dx = pod.line[k * 2] - pod.line[k * 2 - 2], dz = pod.line[k * 2 + 1] - pod.line[k * 2 - 1], l = Math.sqrt(dx * dx + dz * dz)
    o.x = l > 1e-6 ? dx / l : 1; o.z = l > 1e-6 ? dz / l : 0
    return l
  }
  const first = u < .5, span = .5 * Math.min(seg(i, segA), seg(first ? i - 1 : i + 1, segB))
  const w = span > 0 ? .5 * Math.max(0, 1 - (first ? d - a : b - d) / span) : 0
  const rounding = (first ? -span : span) * w * w
  out.x += (segB.x - segA.x) * rounding
  out.z += (segB.z - segA.z) * rounding
  const hx = segA.x * (1 - w) + segB.x * w, hz = segA.z * (1 - w) + segB.z * w, hl = Math.sqrt(hx * hx + hz * hz)
  out.hx = hl > 1e-6 ? hx / hl : 1; out.hz = hl > 1e-6 ? hz / hl : 0
}
const segA = { x: 1, z: 0 }, segB = { x: 1, z: 0 }

/**
 * A place on the round: how far along the line it is, and which lane the way to the shore is reckoned from, 1 outward to -1
 * homeward. It is 1 through both turns, so a pod at its shore swings out into the lead for them and never in toward the ice.
 */
interface Lap { x: number; z: number; hx: number; hz: number; at: number; lean: number }
const newLap = (): Lap => ({ x: 0, z: 0, hx: 1, hz: 0, at: 0, lean: 1 })
const scratch = { x: 0, z: 0, hx: 1, hz: 0 }
const ahead = newLap(), scratch2 = newLap()
const signedTurn = (cross: number) => Math.max(-1,Math.min(1,3*cross))

/**
 * Where a member travels at loop distance `s`: out along the right lane, an easy half loop at the far
 * end, back along the left lane, a half loop at the near end. Writes x, z and the heading. A pod whose
 * shore is on the other side swims the mirror image, so it always turns away from the ice.
 */
function loopAt(pod: NarwhalPod, s: number, lane: number, out: Lap): void {
  const path = pod.edge ?? pod
  const L = path.length, turn = pod.edge ? SHORE_TURN : Math.PI * LANE
  const total = 2 * L + 2 * turn
  const d = wrap(s, total), hand = pod.hand
  if (d < L) { out.at = d; out.lean = 1; lineAt(path, d, scratch); const nx = -scratch.hz * hand, nz = scratch.hx * hand; out.x = scratch.x + nx * (LANE + lane); out.z = scratch.z + nz * (LANE + lane); out.hx = scratch.hx; out.hz = scratch.hz; return }
  if (d < L + turn) {
    out.at = L; out.lean = 1
    lineAt(path, L, scratch)
    const a = (d - L) / turn * Math.PI, r = LANE + lane
    const nx = -scratch.hz * hand, nz = scratch.hx * hand
    out.x = scratch.x + nx * r * Math.cos(a) + scratch.hx * r * Math.sin(a)
    out.z = scratch.z + nz * r * Math.cos(a) + scratch.hz * r * Math.sin(a)
    const tx = -nx * Math.sin(a) + scratch.hx * Math.cos(a), tz = -nz * Math.sin(a) + scratch.hz * Math.cos(a)
    out.hx = tx; out.hz = tz
    return
  }
  if (d < 2 * L + turn) {
    out.at = L - (d - L - turn)
    const run = Math.min(RUN_IN, L / 3)
    out.lean = 1 - 2 * ease(Math.min(L - out.at, out.at) / run)
    lineAt(path, out.at, scratch)
    const nx = -scratch.hz * hand, nz = scratch.hx * hand
    out.x = scratch.x - nx * (LANE + lane); out.z = scratch.z - nz * (LANE + lane); out.hx = -scratch.hx; out.hz = -scratch.hz
    return
  }
  lineAt(path, 0, scratch)
  const a = (d - 2 * L - turn) / turn * Math.PI, r = LANE + lane
  const nx = -scratch.hz * hand, nz = scratch.hx * hand
  out.at = 0; out.lean = 1
  out.x = scratch.x - nx * r * Math.cos(a) - scratch.hx * r * Math.sin(a)
  out.z = scratch.z - nz * r * Math.cos(a) - scratch.hz * r * Math.sin(a)
  out.hx = nx * Math.sin(a) - scratch.hx * Math.cos(a); out.hz = nz * Math.sin(a) - scratch.hz * Math.cos(a)
}

/** Where the pod is in its round: how far round the loop, how much of its cruising speed it has, and seconds since it last set off. */
interface Way { d: number; speed: number; since: number }
const under: Way = { d: 0, speed: 0, since: 0 }
function wayAt(pod: NarwhalPod, u: number, out: Way): void {
  const { stops, stays } = pod.edge!, home = u >= pod.out
  if (home && u < pod.out + pod.rest) { out.d = stops[stays + 1]; out.speed = 0; out.since = Infinity; return }
  const x = home ? u - pod.out - pod.rest : u, k = Math.min(stays, Math.floor(x / (MOVE + STAY))), from = stops[k + (home ? stays + 1 : 0)], to = stops[k + (home ? stays + 2 : 1)]
  const v = x - k * (MOVE + STAY), left = MOVE - v, full = MOVE - RAMP
  const gone = left <= 0 ? full : v < RAMP ? v * v / (2 * RAMP) : left < RAMP ? full - left * left / (2 * RAMP) : v - RAMP / 2
  out.d = from + (to - from) * gone / full
  out.speed = left <= 0 ? 0 : Math.min(1, v / RAMP, left / RAMP) * (to - from) / full / NARWHAL_SPEED
  out.since = v
}

/** Where a member of a pod with a shore is `d` metres round the loop: out and home on the same water, each beside the shore line by its own lane. */
function swimAt(pod: NarwhalPod, d: number, lane: number, out: Lap): void {
  loopAt(pod, d, lane, out)
  // Travelling diagonally between the turn and the shore compresses
  // the gap across their shoulders. Fan out there, then close up to rest.
  const spread = .22 * (1 - out.lean * out.lean)
  const own = pod.hand * (LANE * out.lean + lane * spread)
  out.x += scratch.hz * own
  out.z -= scratch.hx * own
}

/** Seconds since a member's last breath began, at room time t. */
export function narwhalBreath(pod: NarwhalPod, m: number, t: number): number {
  const { breathPhase, breathEvery } = pod.members[m]
  if (!pod.edge) return wrap(t + breathPhase, breathEvery)
  let since = Infinity
  for (const start of pod.edge.breaths[m]) since = Math.min(since, wrap(t + pod.offset - start, pod.period))
  return since
}

/** Seconds into a breath at which the blow is seen. */
const BLOW = 3.5
/** The next blow of an adult from room time t on: whose, and when. Of a pod in the middle of its lead always the mother's. */
export function nextNarwhalBlow(pod: NarwhalPod, t: number): { m: number; t: number } {
  const { breathPhase, breathEvery } = pod.members[0]
  if (!pod.edge) return { m: 0, t: t + wrap(BLOW - (t + breathPhase), breathEvery) }
  let next = Infinity, who = 0
  for (let m = 0; m < 3; m++) for (const start of pod.edge.breaths[m]) {
    const wait = wrap(start + BLOW - (t + pod.offset), pod.period)
    if (wait < next) { next = wait; who = m }
  }
  return { m: who, t: t + next }
}

/** From the pod toward the ice a visitor stands on, at room time t: a unit vector, square to the lead. Its own shore, or the side it always was. */
export function narwhalShoreward(pod: NarwhalPod, t: number): { hx: number; hz: number } {
  const u = wrap(t + pod.offset, pod.period)
  if (pod.edge) wayAt(pod, u, under)
  else under.d = (u < pod.out ? u : Math.max(pod.out, u - pod.rest)) * NARWHAL_SPEED
  loopAt(pod, under.d, 0, scratch2)
  lineAt(pod.edge ?? pod, scratch2.at, scratch)
  return { hx: -scratch.hz * pod.hand, hz: scratch.hx * pod.hand }
}

const here = newLap(), before = newLap()
const greet = { x: 0, y: 0, z: 0, hx: 1, hz: 0 }

/**
 * Where a greeting adult holds: the meeting point is above the circle's middle, a metre over the
 * water. The ivory shafts lean against each other there. Their axes
 * stay a radius to either side so one tooth never spears the other.
 */
export function greetingPlace(pod: NarwhalPod, slot: number, scale: number): typeof greet {
  const { gather } = pod, ex = gather.hx, ez = gather.hz
  const cos = Math.cos(CROSS_PITCH), sin = Math.sin(CROSS_PITCH)
  const flat = scale * (CROSS_AT * cos - .017 * sin), up = scale * (CROSS_AT * sin + .017 * cos)
  // Left tooth, 17 mm high and 90 mm off centre, radius 22 mm at the crossing.
  const lat = (-.09 + .022) * scale
  const ax = gather.x - (ex * flat + -ez * lat), az = gather.z - (ez * flat + ex * lat)
  const my = pod.sea + CROSS_HEIGHT
  greet.y = my - up
  if (slot === 0) { greet.x = ax; greet.z = az; greet.hx = ex; greet.hz = ez }
  else { greet.x = 2 * gather.x - ax; greet.z = 2 * gather.z - az; greet.hx = -ex; greet.hz = -ez }
  return greet
}

/** The next time the two adults cross tusks, in room seconds. The plan's
 * line can run through a map seam. Return the crossing on the central tile
 * and the first adult's heading so a visitor can see the pair side on. */
export function nextNarwhalMeeting(pod: NarwhalPod | null, size: number, now: number) {
  if (!pod || !Number.isFinite(now)) return null
  const phase = wrap(now + pod.offset, pod.period)
  const t = now + wrap(pod.out + pod.rest / 2 - phase, pod.period)
  const { x, z, hx, hz } = pod.gather
  return { x: wrapCoord(x, size), y: pod.sea + CROSS_HEIGHT, z: wrapCoord(z, size), t, hx, hz }
}

/** The unit heading from one place to another, written to `out`; both may be `out`. */
function heading(a: Lap, b: Lap, out: Lap): void {
  const dx = b.x - a.x, dz = b.z - a.z, l = Math.sqrt(dx * dx + dz * dz)
  if (l > 1e-6) { out.hx = dx / l; out.hz = dz / l } else { out.hx = b.hx; out.hz = b.hz }
}
/** The heading halfway between two. */
function halfway(a: Lap, b: Lap, out: Lap): void {
  const hx = a.hx + b.hx, hz = a.hz + b.hz, l = Math.sqrt(hx * hx + hz * hz)
  if (l > 1e-6) { out.hx = hx / l; out.hz = hz / l }
}

/**
 * Fit the eased approach to this member's share of the water. The previous
 * visitor may still be turning home. Reserve both halves of every gap even
 * when the pod is lying still, without looking up anyone else's pose.
 */
export function narwhalVisit(pod: NarwhalPod, m: number, t: number, body: IceBody, pose: WhalePose, notice: Readonly<Attention>): void {
  const member = pod.members[m]
  if (!notice.interest || member.calf) return
  const u = wrap(t + pod.offset, pod.period), edge = pod.edge
  const toRest = Math.max(pod.out - u, u - pod.out - pod.rest)
  // The greeting needs the full length and width of every lane. On the
  // return leg the pod also swims diagonally as it fans out for each turn.
  if (edge) wayAt(pod, u, under)
  const d = edge ? under.d : (u < pod.out ? u : Math.max(pod.out, u - pod.rest)) * NARWHAL_SPEED - member.back
  loopAt(pod, d, member.lane, scratch2)
  const { hx, hz, at } = scratch2, length = (edge ?? pod).length
  const returning = edge && d >= length + SHORE_TURN && d < 2 * length + SHORE_TURN
  // The home stop is just beyond the turn. They are abreast again by
  // then, even though the line has only advanced a couple of metres.
  const run = edge ? Math.min(RUN_IN, length / 3) : NARWHAL_SPEED * RAMP
  const near = edge && !returning ? edge.stops[0] : run
  const room = ease(Math.min(toRest / RAMP, at / near, (length - at) / run))

  // Use the component along the lane. The adult on the open flank can
  // also swim out sideways. A pod without a shore has a follower astern,
  // so each keeps half the spare length of that gap.
  const nx = -hz * pod.hand, nz = hx * pod.hand
  const dx = (notice.x - body.x) * notice.lean, dz = (notice.z - body.z) * notice.lean
  const along = dx * hx + dz * hz, outward = m === 1 ? Math.max(0, -dx * nx - dz * nz) : 0
  const travel = edge ? room : room / Math.max(1, Math.hypot(along, outward))
  body.x += (hx * along - nx * outward) * travel
  body.z += (hz * along - nz * outward) * travel

  // In local metres the flukes reach .62 sideways and 2.7 aft. The tusk
  // starts .09 off centre and reaches 3.8 forward. Sideways sweep is at
  // most reach times the angle in radians. Allow for the bend in the
  // spine and turn the neck for the part the tail cannot follow.
  const half = (ADULT_GAP / 2 + outward * travel) / member.scale
  const skew = Math.abs(nx * Math.cos(body.yaw) - nz * Math.sin(body.yaw)) + .25 * Math.abs(pose.bend)
  const tail = Math.max(0, (half - .62) / 2.7 - skew)
  const tusk = Math.max(0, (half - .1) / 3.8 - skew)
  const want = Math.abs(notice.turn)
  // Let the look pass through neutral when the visitor passes behind.
  const side = Math.sign(notice.turn) * ease((Math.PI - want) / 1.2) * room
  const look = Math.min(want, tusk), turn = Math.min(look, tail)
  body.yaw += side * turn
  pose.headYaw = pose.headYaw * (1 - notice.interest) - side * (look - turn)
  const rise = room * notice.interest
  body.y += (pod.sea - 1.1 - body.y) * rise
  body.pitch *= 1 - rise
  pose.stroke *= 1 - .8 * rise
  if (notice.interest > .5) body.act = 'look'
}

/** One narwhal at time t. */
export function narwhalAt(pod: NarwhalPod, m: number, plan: LeadPlan, world: IceWorld, cell: number, t: number, body: IceBody, pose: WhalePose): void {
  const member = pod.members[m]
  const u = wrap(t + pod.offset, pod.period)
  pose.headRoll = 0
  const blink = wrap(t + member.breathPhase, member.breathEvery * .47)
  pose.blink = ease(blink / .12) * ease((.38 - blink) / .22)
  pose.bend = 0; pose.arch = 0; pose.flipperL = 0.2; pose.flipperR = 0.2; pose.melon = 0; pose.purse = 0; pose.blowhole = 0
  body.roll = 0
  // Loop distance: out to the far end, a rest there, then on round the loop and home.
  const edge = pod.edge, inRest = Math.min(u - pod.out, pod.out + pod.rest - u)
  const resting = ease(inRest / 7)
  // The tooth belongs to the skull. Settle the greeting pair onto their
  // precise crossing lines before either turns in to meet the other.
  const free = m < 2 ? 1 - resting : 1
  pose.headPitch = member.tuskPitch * free
  pose.headYaw = member.tuskYaw * free
  // How much of its cruising speed it has: a pod in the middle never stops but to greet.
  let moving = 1, since = Infinity
  if (edge) {
    wayAt(pod, u, under)
    moving = under.speed; since = under.since
    // Steer along each lane as the pod arcs out from the shore and back.
    swimAt(pod, under.d - .9, member.lane, before)
    swimAt(pod, under.d + .9, member.lane, ahead)
    swimAt(pod, under.d, member.lane, here)
    heading(before, here, before); heading(here, ahead, ahead)
    halfway(before, ahead, here)
  } else {
    const ms = (u < pod.out ? u : Math.max(pod.out, u - pod.rest)) * NARWHAL_SPEED - member.back
    loopAt(pod, ms, member.lane, here); loopAt(pod, ms + 1, member.lane, ahead)
  }
  let x = here.x, z = here.z
  let yaw = yawOf(here.hx, here.hz)
  // Depth: cruise three metres down, and lie nearer the surface between two turns; never deeper than the water allows with a metre
  // and a half to spare.
  const depth = leadDepthAt(plan, world, x, z, cell)
  const lie = edge ? LIE : 3, cruise = Math.min(lie + (3 - lie) * Math.min(1, moving), depth - 1.5)
  let y = pod.sea - cruise
  let pitch = 0
  body.act = moving > .05 ? 'travel' : 'rest'
  // The tail beats as hard as the body goes: a still one only treads water.
  const work = edge ? Math.min(1, moving) : 1 - resting
  pose.stroke = .15 + .85 * work
  if (edge) pose.flipperL = pose.flipperR = .2 + .25 * (1 - work)
  // Distance stops during a greeting or a stay and wraps at home. The stroke keeps
  // its own continuous time, even as the pod slows to tread water.
  pose.strokePhase = strokePhase(t,NARWHAL_SPEED / (2.2*Math.sqrt(member.scale)),member.breathPhase)
  const from = edge ? before : here
  pose.bend = signedTurn(from.hx*ahead.hz-from.hz*ahead.hx)*(1-resting)
  body.roll = pose.bend*.32
  const b = narwhalBreath(pod, m, t)
  if (edge) {
    // Half way to the next place the backs show for a moment, so somebody at the edge sees them come.
    const roll = (v: number): number => ease(v / 2) * ease((5 - v) / 2)
    const up = roll(since - 7 - member.slot * .5)
    y += (cruise - .3 * member.scale) * up
    pose.arch = .12 * up
  }
  if (b < 7) {
    // Lift the brow, pause with the slit in air and spread the paddles.
    // The nose tips down while the back still breaks the surface.
    const rise = ease(b / 2.85) * ease((7 - b) / 2.48)
    const tip = ease(b / 2.1) * ease((7 - b) / 1.65)
    const hold = rise * (1 - resting)
    y += (cruise - .34 * member.scale) * rise
    pitch = tip * BREATH_PITCH * (1 - 2 * ease((b - 3.57) / 1.58))
    pose.blowhole = ease((b - 2.78) / .23) * ease((4.28 - b) / .32) * (1 - resting)
    pose.arch = Math.max(pose.arch, (.08 + .18 * ease((b - 3.7) / 1.35)) * hold)
    pose.stroke *= 1 - .76 * hold
    pose.bend *= 1 - hold
    body.roll *= 1 - hold
    pose.flipperL = pose.flipperR = pose.flipperL + (.88 - pose.flipperL) * hold
    if (rise > .3 && resting === 0) body.act = 'breathe'
  }
  if (resting > 0) {
    // Open the circle before the mother turns. Her calf drifts wide of
    // the swinging flukes. The third adult waits off the far shoulder
    // until the two in front have parted, then lifts its tusk to watch.
    const { gather } = pod
    const watch = 5.1
    const along = m === 0 ? -5 : m === 1 ? 4.2 : member.calf ? -2.2 : edge ? 0 : 1.9
    const aside = m === 0 ? -1.7 : m === 1 ? -.45 : member.calf ? -watch - CALF_ASIDE : edge ? -watch : watch
    const right = pod.hand * aside
    const dx = gather.hx * along - gather.hz * right
    const dz = gather.hz * along + gather.hx * right
    const face = m === 1 ? resting : edge && m === 2 ? ease((inRest - 2.6) / 3) : ease((inRest - 3) / 5)
    if (edge) {
      // Make room lengthwise first. Only once the third has lifted her
      // tusk can the mother turn back across its former line.
      const spread = ease(inRest / 4.5), lift = ease((inRest - 4) / 4)
      const past = along * (spread - resting)
      // As the mother's flukes pass the third adult's flipper, use a
      // handspan of the space the outer adult has already opened.
      const wide = m === 0 ? pod.hand * (watch + ADULT_GAP + aside) * (lift - resting)
        : m === 2 ? pod.hand * .6 * spread * (1 - spread) : 0
      x += gather.hx * past - gather.hz * wide + (gather.x + dx - x) * resting
      z += gather.hz * past + gather.hx * wide + (gather.z + dz - z) * resting
    } else {
      x += (gather.x + dx - x) * resting
      z += (gather.z + dz - z) * resting
    }
    yaw = turnTo(yaw, yawOf(-dx, -dz), face)
    pitch += ((member.calf ? .32 : .42) - pitch) * resting
    y += (pod.sea - .61 * member.scale - y) * resting
    pose.flipperL = pose.flipperR = pose.flipperL + (.77 - pose.flipperL) * resting
    body.act = 'rest'
    if (m < 2) {
      // Ease over twelve seconds, hold for six, then part just as slowly.
      const contact = ease((inRest - 8) / 12)
      if (contact > 0) {
        const g = greetingPlace(pod, m, member.scale)
        // Line up side by side before the tips reach each other. The
        // two left teeth must pass on the same side on either bank.
        const align = ease((inRest - 8) / 6)
        const across = ((g.z - z) * gather.hx - (g.x - x) * gather.hz) * (align - contact)
        x += (g.x - x) * contact - gather.hz * across
        z += (g.z - z) * contact + gather.hx * across
        y += (g.y - y) * contact
        yaw = turnTo(yaw, yawOf(g.hx, g.hz), align)
        pitch += (CROSS_PITCH - pitch) * contact
        pose.blink += (.49 - pose.blink) * contact
        pose.stroke *= 1 - .8 * contact
        if (contact > .5) body.act = 'tusk'
      }
    }
    // The shelf underneath the resting circle can differ from the lane.
    if (!edge) y = Math.max(y, pod.sea - leadDepthAt(plan, world, x, z, cell) + 1.5)
  }
  // Over the slope off a shore, whatever the ragged ice does there.
  if (edge) y = Math.max(y, pod.sea - leadDepthAt(plan, world, x, z, cell) + 1.5)
  body.x = x; body.z = z; body.y = y
  body.yaw = yaw
  body.pitch = pitch
}
