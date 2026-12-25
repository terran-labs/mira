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
 * of the water, two of them slowly touching tusks, then disperses and swims on. The leading pair
 * breathe together on the way, the calf a beat later beside its mother.
 *
 * To be met (#1019): in the middle of a great lead the pod is 20 to 40 m from anywhere a vehicle can
 * stand, a speck in the game's own view. So where the lead allows, the pod swims over to one shore for
 * every breath and for the greeting (`NarwhalEdge`), and back toward the middle between them. The shore
 * is the one with more flat ice to stand on. The ice slopes away under the water from its edge, 2.6 m
 * down for every `shelf` metres, so 12 to 13 m off is as near as a breathing body has water under it.
 * A pod whose lead has no such shore keeps the middle line and its own hours, as before.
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
/** Between the lanes of the two adults who breathe abreast. */
const LANE_MID = -.45
/**
 * How far off the ice edge the pod's line along the shore runs, metres; how far off the mother breathes there, and where the
 * calf swims between her and the ice; and the least the greeting keeps, which lies deeper with its tails down.
 */
const NARWHAL_EDGE = 14.5, BREATH_EDGE = 12.5, BREATH_EDGE_CALF = 13.8, GREET_EDGE = 13
/** How far toward the ice from the pod's line the calf swims on the way out, metres, and how far off the ice it keeps. */
const CALF_ASIDE = 1.96 - LANE_MID, CALF_EDGE = 11.6, CALF_EDGE_LEAST = -10.7
/**
 * Seconds from the start of the rest to the breath that falls in it: early, so that the breaths going and those coming back lie
 * 18 m apart along the shore, and each may have its own way in. And the breath's seconds in which the pod keeps to the shore.
 */
const REST_BREATH = 13.5, SHORE_FROM = -1, SHORE_TO = 8
/** Seconds the way over takes at most, and the fastest it goes sideways, m/s. */
const CROSS_OVER = 24, SIDEWAYS = 1.4
/** The steepest the shore line runs in or out where the lead widens or narrows, metres for each metre along. */
const STEEP = .5
/** The furthest the shore line may be from the middle line, metres. */
const FAR_SHORE = 45
/** The time between two breaths of a pod that comes to the shore, seconds: at least this, and this if it could choose. */
const BREATH_LEAST = 45, BREATH_WISH = 66

export interface NarwhalMember { scale: number; back: number; lane: number; calf: boolean; breathEvery: number; breathPhase: number; slot: number }

/** Where the pod comes to the ice edge: the same for everyone, from the plan. */
export interface NarwhalEdge {
  /** The line along the shore, x,z pairs, one for each point of the pod's own line. */
  line: Float64Array
  /** The times between two stays at the shore, by the round: when each starts, how long it is, and how much of the way back to the middle the pod goes. */
  from: Float64Array
  long: Float64Array
  back: Float64Array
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
  /** Seconds out, resting at the far end, and back; the clock offset. */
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
      // The adults share a station, including on bends. The calf has
      // the outside of the turn and surfaces just after its mother.
      back: calf ? .55 : m === 2 ? 9 + unit(hash2(m, 2, seed)) : 0,
      lane: calf ? 1.96 : m === 0 ? .48 : m === 1 ? -1.38 : .4 * unit(hash2(m, 3, seed)),
      calf, slot: m,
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

/** The shore line on one side, where the greeting lies there, and how much of it a driver can stand beside. */
interface Shore { side: 1 | -1; line: Float64Array; gather: { x: number; z: number }; stand: number }

/**
 * Give the pod its shore, or leave it in the middle. The breaths get their places here: the round is cut into an odd number of
 * equal times with one breath in the rest, so none falls in the turn at the near end, half a round away.
 */
function* comeToShore(pod: NarwhalPod, world: IceWorld, leads: LeadPlan, cell: number): Generator<SliceStep, void> {
  const breaths = Math.max(3, 2 * Math.round((pod.period / BREATH_WISH - 1) / 2) + 1), every = pod.period / breaths
  if (every < BREATH_LEAST) return
  const starts: number[] = [], along: { s: number; lean: 1 | -1 }[] = []
  for (let k = 1; k < breaths; k++) {
    const u = pod.out + REST_BREATH + k * every
    starts.push(u)
    // The mother's place on the line at the middle of that breath.
    const v = wrap(u + 3.5, pod.period)
    const d = (v < pod.out ? v : v - pod.rest) * NARWHAL_SPEED, turn = Math.PI * LANE
    along.push({ s: Math.max(0, Math.min(pod.length, d < pod.length ? d : 2 * pod.length + turn - d)), lean: d < pod.length + turn ? 1 : -1 })
  }
  const right = yield* shoreOn(pod, 1, along, world, leads, cell), left = yield* shoreOn(pod, -1, along, world, leads, cell)
  for (const one of [right, left]) if (one?.stand) pod.shores.push(one.line)
  const shore = left && (!right || left.stand > right.stand) ? left : right
  if (!shore || !shore.stand) return
  pod.hand = shore.side
  pod.gather.x = shore.gather.x; pod.gather.z = shore.gather.z
  // One rhythm for the whole pod. The one behind breathes where the others did, as long after them as it swims behind.
  for (const m of pod.members) {
    m.breathEvery = every
    m.breathPhase = pod.offset - pod.out - REST_BREATH - (m.calf ? .8 : m.back > 0 ? m.back / NARWHAL_SPEED : m.slot * .22)
  }
  // The stays at the shore in the order of the round, the rest first, and what is left between each and the next.
  const stays = [[pod.out - 6, pod.out + pod.rest + 1], ...starts.map(u => [u + SHORE_FROM, u + SHORE_TO])]
  const edge: NarwhalEdge = { line: shore.line, from: new Float64Array(breaths), long: new Float64Array(breaths), back: new Float64Array(breaths) }
  pod.edge = edge
  for (let i = 0; i < breaths; i++) {
    const from = stays[i][1], long = (i + 1 < breaths ? stays[i + 1][0] : stays[0][0] + pod.period) - from
    edge.from[i] = wrap(from, pod.period); edge.long[i] = long
    // As far as it can go and come again without hurrying, by the widest the two lines part on the way.
    let apart = 0
    for (let x = 0; x <= long; x += 1) {
      const u = wrap(from + x, pod.period), d = (u < pod.out ? u : Math.max(pod.out, u - pod.rest)) * NARWHAL_SPEED
      loopAt(pod, d, LANE_MID, scratch2)
      shoreAt(pod, scratch2.at, beside)
      lineAt(pod, scratch2.at, scratch)
      const a = beside.x - scratch.x + scratch.hz * pod.hand * (LANE + LANE_MID) * scratch2.lean, b = beside.z - scratch.z - scratch.hx * pod.hand * (LANE + LANE_MID) * scratch2.lean
      apart = Math.max(apart, Math.sqrt(a * a + b * b))
    }
    edge.back[i] = Math.min(1, SIDEWAYS * Math.min(CROSS_OVER, long / 2) / (1.5 * Math.max(1, apart)))
  }
}

/** The shore on one side of the line, or null where it is out of reach or leaves no depth for the greeting. */
function* shoreOn(pod: NarwhalPod, side: 1 | -1, along: readonly { s: number; lean: 1 | -1 }[], world: IceWorld, leads: LeadPlan, cell: number): Generator<SliceStep, Shore | null> {
  const n = pod.line.length / 2, line = new Float64Array(n * 2), across = new Float64Array(n)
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
  const mid = pod.line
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
  // At each breath the line leans in or out until the mother comes up as far off the ice as there is really water for: the
  // ragged edge moves by metres. Then away from any point of the ice that comes too near the calf.
  for (let pass = 0; pass < 3; pass++) {
    yield
    for (const { s, lean: way } of along) {
      lineAt(pod, s, here)
      const i = nearestIndex(pod, s), nx = -here.hz * side, nz = here.hx * side, aside = way * (.48 - LANE_MID), want = way > 0 ? BREATH_EDGE_CALF : BREATH_EDGE
      const a = pod.at[i - 1], b = pod.at[i], u = b > a ? (s - a) / (b - a) : 0
      const x = line[i * 2 - 2] + (line[i * 2] - line[i * 2 - 2]) * u + nx * aside, z = line[i * 2 - 1] + (line[i * 2 + 1] - line[i * 2 - 1]) * u + nz * aside
      const far = (d: number): boolean => edge(x + nx * d, z + nz * d) < -want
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
  // The greeting: as near as every body in it has water under it, those resting beside the pair on the open side.
  lineAt(pod, pod.length, here)
  const nx = -here.hz * side, nz = here.hx * side
  const deep = (x: number, z: number, a: number) => leadDepthAt(leads, world, x + here.hx * a, z + here.hz * a, cell)
  let r = 0
  for (let d = 0; d <= FAR_SHORE; d += .25) {
    const x = here.x + nx * d, z = here.z + nz * d
    if (edge(x, z) > -GREET_EDGE || Math.min(deep(x, z, 0), deep(x, z, 2.7), deep(x, z, -2.7)) < 2.42 || Math.min(deep(x, z, 4.2), deep(x, z, -4.2)) < 2.2) break
    r = d
  }
  if (!r) return null
  const gather = { x: here.x + nx * r, z: here.z + nz * r }
  /** Flat ice for a vehicle straight across from a place on the shore line. */
  const stands = (x: number, z: number, nx: number, nz: number): boolean => {
    for (let d = 8; d < 26; d += 1) if (edge(x + nx * d, z + nz * d) > 4) return flatIce(world, x + nx * d, z + nz * d) && flatIce(world, x + nx * (d + 4), z + nz * (d + 4))
    return false
  }
  let stand = stands(gather.x, gather.z, nx, nz) ? 2 : 0
  for (const { s } of along) {
    lineAt(pod, s, here)
    const i = nearestIndex(pod, s)
    if (stands(line[i * 2], line[i * 2 + 1], -here.hz * side, here.hx * side)) stand++
  }
  return { side, line, gather, stand }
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
function nearestIndex(pod: NarwhalPod, d: number): number {
  const n = pod.line.length / 2
  let i = Math.max(1, Math.min(n - 1, Math.floor(d / 2)))
  while (i < n - 1 && pod.at[i] < d) i++
  return i
}

/** The point `s` metres along the centre line, with its unit heading. */
function lineAt(pod: NarwhalPod, s: number, out: { x: number; z: number; hx: number; hz: number }): void {
  const n = pod.line.length / 2
  const d = Math.max(0, Math.min(pod.length, s))
  const i = nearestIndex(pod, d)
  const a = pod.at[i - 1], b = pod.at[i], u = b > a ? (d - a) / (b - a) : 0
  const ax = pod.line[(i - 1) * 2], az = pod.line[(i - 1) * 2 + 1], bx = pod.line[i * 2], bz = pod.line[i * 2 + 1]
  out.x = ax + (bx - ax) * u; out.z = az + (bz - az) * u
  // The heading blends from the previous segment's to the next one's across each sample, so it never snaps.
  const seg = (j: number, o: { x: number; z: number }) => {
    const k = Math.max(1, Math.min(n - 1, j))
    const dx = pod.line[k * 2] - pod.line[k * 2 - 2], dz = pod.line[k * 2 + 1] - pod.line[k * 2 - 1], l = Math.sqrt(dx * dx + dz * dz)
    o.x = l > 1e-6 ? dx / l : 1; o.z = l > 1e-6 ? dz / l : 0
  }
  seg(i, segA); seg(u < 0.5 ? i - 1 : i + 1, segB)
  const w = u < 0.5 ? 0.5 - u : u - 0.5
  const hx = segA.x * (1 - w) + segB.x * w, hz = segA.z * (1 - w) + segB.z * w, hl = Math.sqrt(hx * hx + hz * hz)
  out.hx = hl > 1e-6 ? hx / hl : 1; out.hz = hl > 1e-6 ? hz / hl : 0
}
const segA = { x: 1, z: 0 }, segB = { x: 1, z: 0 }

/** The point of the shore line beside `s` metres along the pod's own line. */
function shoreAt(pod: NarwhalPod, s: number, out: { x: number; z: number }): void {
  const line = pod.edge!.line, d = Math.max(0, Math.min(pod.length, s)), i = nearestIndex(pod, d)
  const a = pod.at[i - 1], b = pod.at[i], u = b > a ? (d - a) / (b - a) : 0
  out.x = line[i * 2 - 2] + (line[i * 2] - line[i * 2 - 2]) * u
  out.z = line[i * 2 - 1] + (line[i * 2 + 1] - line[i * 2 - 1]) * u
}

/** A place on the round: how far along the line it is, and which lane the way to the shore is reckoned from, 1 outward to -1 homeward. */
interface Lap { x: number; z: number; hx: number; hz: number; at: number; lean: number }
const newLap = (): Lap => ({ x: 0, z: 0, hx: 1, hz: 0, at: 0, lean: 1 })
const scratch = { x: 0, z: 0, hx: 1, hz: 0 }, beside = { x: 0, z: 0 }
const ahead = newLap(), scratch2 = newLap()
const signedTurn = (cross: number) => Math.max(-1,Math.min(1,3*cross))

/**
 * Where a member travels at loop distance `s`: out along the right lane, an easy half loop at the far
 * end, back along the left lane, a half loop at the near end. Writes x, z and the heading. A pod whose
 * shore is on the other side swims the mirror image, so it always turns away from the ice.
 */
function loopAt(pod: NarwhalPod, s: number, lane: number, out: Lap): void {
  const L = pod.length, turn = Math.PI * LANE
  const total = 2 * L + 2 * turn
  const d = wrap(s, total), hand = pod.hand
  if (d < L) { out.at = d; out.lean = 1; lineAt(pod, d, scratch); const nx = -scratch.hz * hand, nz = scratch.hx * hand; out.x = scratch.x + nx * (LANE + lane); out.z = scratch.z + nz * (LANE + lane); out.hx = scratch.hx; out.hz = scratch.hz; return }
  if (d < L + turn) {
    out.at = L; out.lean = 1
    lineAt(pod, L, scratch)
    const a = (d - L) / turn * Math.PI, r = LANE + lane
    const nx = -scratch.hz * hand, nz = scratch.hx * hand
    out.x = scratch.x + nx * r * Math.cos(a) + scratch.hx * r * Math.sin(a)
    out.z = scratch.z + nz * r * Math.cos(a) + scratch.hz * r * Math.sin(a)
    const tx = -nx * Math.sin(a) + scratch.hx * Math.cos(a), tz = -nz * Math.sin(a) + scratch.hz * Math.cos(a)
    out.hx = tx; out.hz = tz
    return
  }
  if (d < 2 * L + turn) {
    out.at = L - (d - L - turn); out.lean = 1 - 2 * ease((d - L - turn) / 12)
    lineAt(pod, out.at, scratch)
    const nx = -scratch.hz * hand, nz = scratch.hx * hand
    out.x = scratch.x - nx * (LANE + lane); out.z = scratch.z - nz * (LANE + lane); out.hx = -scratch.hx; out.hz = -scratch.hz
    return
  }
  lineAt(pod, 0, scratch)
  const a = (d - 2 * L - turn) / turn * Math.PI, r = LANE + lane
  const nx = -scratch.hz * hand, nz = scratch.hx * hand
  out.at = 0; out.lean = -Math.cos(a)
  out.x = scratch.x - nx * r * Math.cos(a) - scratch.hx * r * Math.sin(a)
  out.z = scratch.z - nz * r * Math.cos(a) - scratch.hz * r * Math.sin(a)
  out.hx = nx * Math.sin(a) - scratch.hx * Math.cos(a); out.hz = nz * Math.sin(a) - scratch.hz * Math.cos(a)
}

/** How near the shore the pod is at a time of its round: 1 on the shore line, 0 on its own. */
function ashore(edge: NarwhalEdge, u: number, period: number): number {
  for (let i = 0; i < edge.from.length; i++) {
    const x = wrap(u - edge.from[i], period), long = edge.long[i]
    if (x >= long) continue
    const over = Math.min(CROSS_OVER, long / 2)
    return 1 - edge.back[i] * ease(x / over) * ease((long - x) / over)
  }
  return 1
}

/**
 * Where a member of a pod with a shore swims after `q` seconds of swimming, the rest left out. Whoever is behind takes the
 * same way as far behind.
 */
function swimAt(pod: NarwhalPod, q: number, back: number, lane: number, out: Lap): void {
  const v = wrap(q - back / NARWHAL_SPEED, 2 * pod.out)
  loopAt(pod, v * NARWHAL_SPEED, lane, out)
  const w = ashore(pod.edge!, v < pod.out ? v : v + pod.rest, pod.period)
  if (!w) return
  lineAt(pod, out.at, scratch)
  shoreAt(pod, out.at, beside)
  const own = pod.hand * (LANE + LANE_MID) * out.lean
  out.x += w * (beside.x - scratch.x + scratch.hz * own)
  out.z += w * (beside.z - scratch.z - scratch.hx * own)
}

/** From the pod toward the ice a visitor stands on, at room time t: a unit vector, square to the lead. Its own shore, or the side it always was. */
export function narwhalShoreward(pod: NarwhalPod, t: number): { hx: number; hz: number } {
  const u = wrap(t + pod.offset, pod.period)
  loopAt(pod, (u < pod.out ? u : Math.max(pod.out, u - pod.rest)) * NARWHAL_SPEED, 0, scratch2)
  lineAt(pod, scratch2.at, scratch)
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

/** One narwhal at time t. */
export function narwhalAt(pod: NarwhalPod, m: number, plan: LeadPlan, world: IceWorld, cell: number, t: number, body: IceBody, pose: WhalePose): void {
  const member = pod.members[m]
  const u = wrap(t + pod.offset, pod.period)
  pose.headYaw = 0; pose.headPitch = 0; pose.headRoll = 0
  const blink = wrap(t + member.breathPhase, member.breathEvery * .47)
  pose.blink = ease(blink / .12) * ease((.38 - blink) / .22)
  pose.bend = 0; pose.arch = 0; pose.flipperL = 0.2; pose.flipperR = 0.2; pose.melon = 0; pose.purse = 0; pose.blowhole = 0
  body.roll = 0
  // Loop distance: out to the far end, a rest there, then on round the loop and home.
  let s: number
  let resting = 0
  if (u < pod.out) s = u * NARWHAL_SPEED
  else if (u < pod.out + pod.rest) { s = pod.out * NARWHAL_SPEED; resting = Math.min(ease((u - pod.out) / 6), ease((pod.out + pod.rest - u) / 6)) }
  else s = (u - pod.rest) * NARWHAL_SPEED
  // The member's own place: behind the mother by its spacing (the calf beside her).
  const ms = s - member.back
  const edge = pod.edge
  if (edge) {
    // The way over to the shore and back is swum, never slid: the body lies along the path it takes, and bends into it.
    const q = s / NARWHAL_SPEED
    swimAt(pod, q - .6, member.back, member.lane, before)
    swimAt(pod, q + .6, member.back, member.lane, ahead)
    swimAt(pod, q, member.back, member.lane, here)
    heading(before, here, before); heading(here, ahead, ahead)
    halfway(before, ahead, here)
  } else { loopAt(pod, ms, member.lane, here); loopAt(pod, ms + 1, member.lane, ahead) }
  let x = here.x, z = here.z
  let yaw = yawOf(here.hx, here.hz)
  // Depth: cruise three metres down, never deeper than the water allows with a metre and a half to spare.
  const depth = leadDepthAt(plan, world, x, z, cell)
  const cruise = Math.min(3, depth - 1.5)
  let y = pod.sea - cruise
  let pitch = 0
  body.act = 'travel'
  pose.stroke = 1 - .85*resting
  // Distance stops during a greeting and wraps at home. The stroke keeps
  // its own continuous time, even as the pod slows to tread water.
  pose.strokePhase = strokePhase(t,NARWHAL_SPEED / (2.2*Math.sqrt(member.scale)),member.breathPhase)
  const from = edge ? before : here
  pose.bend = signedTurn(from.hx*ahead.hz-from.hz*ahead.hx)*(1-resting)
  body.roll = pose.bend*.32
  const b = wrap(t + member.breathPhase, member.breathEvery)
  if (edge) {
    // On the way over and back the backs show for a moment, so somebody at the edge sees them come.
    const roll = (v: number): number => ease(v / 2) * ease((5 - v) / 2)
    const up = Math.max(roll(wrap(b + 12, member.breathEvery)), roll(b - 13), roll(u - pod.out + 16)) * (1 - resting)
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
    pose.flipperL = pose.flipperR = .2 + .68 * hold
    if (rise > .3 && resting === 0) body.act = 'breathe'
  }
  if (resting > 0) {
    // Place the circle relative to the last heading of the lead. The
    // adults separate along the lead before they lean their tusks in.
    const { gather } = pod
    const along = m === 0 ? -4.2 : m === 1 ? 4.2 : member.calf ? -3.4 : 0
    // At a shore all of them lie on the open side of the greeting, where the water is deeper.
    const right = edge ? -pod.hand * (m === 0 ? 2.1 : m === 1 ? .65 : member.calf ? 5 : 4.2) : m === 0 ? -2.1 : m === 1 ? .65 : member.calf ? -5 : 4.2
    const dx = gather.hx * along - gather.hz * right
    const dz = gather.hz * along + gather.hx * right
    x += (gather.x + dx - x) * resting
    z += (gather.z + dz - z) * resting
    yaw = turnTo(yaw, yawOf(-dx, -dz), resting)
    pitch += ((member.calf ? .32 : .42) - pitch) * resting
    y += (pod.sea - .61 * member.scale - y) * resting
    pose.flipperL = pose.flipperR = pose.flipperL + (.77 - pose.flipperL) * resting
    body.act = 'rest'
    if (m < 2) {
      // Ease over twelve seconds, hold for six, then part just as slowly.
      const w = u - pod.out
      const contact = ease((w - 8) / 12) * ease((38 - w) / 12)
      if (contact > 0) {
        const g = greetingPlace(pod, m, member.scale)
        x += (g.x - x) * contact; z += (g.z - z) * contact; y += (g.y - y) * contact
        yaw = turnTo(yaw, yawOf(g.hx, g.hz), contact)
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
