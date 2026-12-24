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
 * of the water, two of them slowly crossing tusks, then disperses and swims on. Members breathe on
 * their own staggered rhythm while travelling.
 *
 * Every position is a pure function of the lead plan, the world seed and the room clock. Planning uses
 * integer hashing and + - * / sqrt only; trigonometry is in the pose. Acts: 'travel', 'breathe',
 * 'rest', 'tusk'; 'look' is applied by the family when someone waits nearby (index.ts).
 * There is no fear state because none exists.
 */
import { hash2, subSeed } from '../../terrain/noise'
import { SHELF_DROP, leadEdgeAt, type LeadPlan } from '../../terrain/seaLeads'
import type { WhalePose } from './models/types'
import type { IceWorld } from './plan'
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
const REST = 46

export interface NarwhalMember { scale: number; back: number; lane: number; calf: boolean; breathEvery: number; breathPhase: number; slot: number }

export interface NarwhalPod {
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

/**
 * A moving obstacle in the water a narwhal must keep clear of (a floating floe, #1019): none today.
 * The floes' builder answers it later; the pod already asks.
 */
export function narwhalObstacleAt(_x: number, _z: number): boolean { return false }

/** Where the pod surfaces to rest: its far end. A query, so floes can later move it. */
export function narwhalBreathingSpots(pod: NarwhalPod): [number, number][] {
  const n = pod.line.length / 2
  return n ? [[pod.line[(n - 1) * 2], pod.line[(n - 1) * 2 + 1]]] : []
}

/** Plan the pod, or null when no water in the plan is wide and deep enough. */
export function planNarwhals(world: IceWorld, leads: LeadPlan | null, cell: number): NarwhalPod | null {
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
  const members: NarwhalMember[] = []
  for (let m = 0; m < 4; m++) {
    const calf = m === 3
    members.push({
      scale: calf ? 0.55 : 0.92 + 0.14 * unit(hash2(m, 1, seed)),
      // Mother (member 0) leads; the calf rides at her side, the others a body length or two behind.
      back: calf ? 0.6 : m * 5.5 + 1.5 * unit(hash2(m, 2, seed)),
      lane: calf ? 1.6 : (m % 2 ? -0.8 : 0.8) * unit(hash2(m, 3, seed)),
      calf, slot: m,
      breathEvery: 50 + 40 * unit(hash2(m, 4, seed)), breathPhase: 200 * unit(hash2(m, 5, seed)),
    })
  }
  const out = (length + Math.PI * LANE) / NARWHAL_SPEED
  const period = 2 * out + REST
  return {
    line: Float64Array.from(pts), at: Float64Array.from(at), length, members,
    out, rest: REST, period, offset: period * unit(hash2(9, 9, seed)), sea: leads.sea,
  }
}

const clamp01 = (u: number): number => (u < 0 ? 0 : u > 1 ? 1 : u)
const ease = (u: number): number => { const c = clamp01(u); return c * c * (3 - 2 * c) }
const wrap = (t: number, p: number): number => ((t % p) + p) % p
const yawOf = (hx: number, hz: number): number => Math.atan2(-hz, hx)

/** The point `s` metres along the centre line, with its unit heading. */
function lineAt(pod: NarwhalPod, s: number, out: { x: number; z: number; hx: number; hz: number }): void {
  const n = pod.line.length / 2
  const d = Math.max(0, Math.min(pod.length, s))
  let i = 1
  while (i < n - 1 && pod.at[i] < d) i++
  const a = pod.at[i - 1], b = pod.at[i], u = b > a ? (d - a) / (b - a) : 0
  const ax = pod.line[(i - 1) * 2], az = pod.line[(i - 1) * 2 + 1], bx = pod.line[i * 2], bz = pod.line[i * 2 + 1]
  out.x = ax + (bx - ax) * u; out.z = az + (bz - az) * u
  const hx = bx - ax, hz = bz - az, l = Math.sqrt(hx * hx + hz * hz)
  out.hx = l > 1e-6 ? hx / l : 1; out.hz = l > 1e-6 ? hz / l : 0
}

const scratch = { x: 0, z: 0, hx: 1, hz: 0 }

/**
 * Where a member travels at loop distance `s`: out along the right lane, an easy half loop at the far
 * end, back along the left lane, a half loop at the near end. Writes x, z and the heading.
 */
function loopAt(pod: NarwhalPod, s: number, lane: number, out: { x: number; z: number; hx: number; hz: number }): void {
  const L = pod.length, turn = Math.PI * LANE
  const total = 2 * L + 2 * turn
  const d = wrap(s, total)
  if (d < L) { lineAt(pod, d, scratch); const nx = -scratch.hz, nz = scratch.hx; out.x = scratch.x + nx * (LANE + lane); out.z = scratch.z + nz * (LANE + lane); out.hx = scratch.hx; out.hz = scratch.hz; return }
  if (d < L + turn) {
    lineAt(pod, L, scratch)
    const a = (d - L) / turn * Math.PI, r = LANE + lane
    const nx = -scratch.hz, nz = scratch.hx
    out.x = scratch.x + nx * r * Math.cos(a) + scratch.hx * r * Math.sin(a)
    out.z = scratch.z + nz * r * Math.cos(a) + scratch.hz * r * Math.sin(a)
    const tx = -nx * Math.sin(a) + scratch.hx * Math.cos(a), tz = -nz * Math.sin(a) + scratch.hz * Math.cos(a)
    out.hx = tx; out.hz = tz
    return
  }
  if (d < 2 * L + turn) {
    lineAt(pod, L - (d - L - turn), scratch)
    const nx = -scratch.hz, nz = scratch.hx
    out.x = scratch.x - nx * (LANE + lane); out.z = scratch.z - nz * (LANE + lane); out.hx = -scratch.hx; out.hz = -scratch.hz
    return
  }
  lineAt(pod, 0, scratch)
  const a = (d - 2 * L - turn) / turn * Math.PI, r = LANE + lane
  const nx = -scratch.hz, nz = scratch.hx
  out.x = scratch.x - nx * r * Math.cos(a) - scratch.hx * r * Math.sin(a)
  out.z = scratch.z - nz * r * Math.cos(a) - scratch.hz * r * Math.sin(a)
  out.hx = nx * Math.sin(a) - scratch.hx * Math.cos(a); out.hz = nz * Math.sin(a) - scratch.hz * Math.cos(a)
}

const here = { x: 0, z: 0, hx: 1, hz: 0 }

/** One narwhal at time t. */
export function narwhalAt(pod: NarwhalPod, m: number, plan: LeadPlan, world: IceWorld, cell: number, t: number, body: IceBody, pose: WhalePose): void {
  const member = pod.members[m]
  const u = wrap(t + pod.offset, pod.period)
  const L = pod.length
  pose.headYaw = 0; pose.headPitch = 0; pose.headRoll = 0; pose.blink = 0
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
  loopAt(pod, ms, member.lane, here)
  let x = here.x, z = here.z, hx = here.hx, hz = here.hz
  // Depth: cruise three metres down, never deeper than the water allows with a metre and a half to spare.
  const depth = leadDepthAt(plan, world, x, z, cell)
  const cruise = Math.max(1.0, Math.min(3.0, depth - 1.5))
  let y = pod.sea - cruise
  let pitch = 0
  body.act = 'travel'
  pose.stroke = 1 - 0.8 * resting
  pose.strokePhase = ms / 2.2 * Math.PI * 2
  // Breathing on its own rhythm while travelling: rise head first, tusk out, a blow, sink away.
  const b = wrap(t + member.breathPhase, member.breathEvery)
  if (b < 7) {
    const k = Math.sin(clamp01(b / 7) * Math.PI)
    y = pod.sea - cruise + (cruise - 0.35) * k
    pitch = 0.42 * Math.cos(clamp01(b / 7) * Math.PI) * k
    pose.blowhole = b > 2.5 && b < 4.5 ? 1 : 0
    pose.arch = 0.25 * k
    if (k > 0.3 && resting === 0) body.act = 'breathe'
  }
  if (resting > 0) {
    // Gathered in a loose circle at the far end, upright with tusks out of the water.
    lineAt(pod, L, scratch)
    const a = member.slot / pod.members.length * Math.PI * 2 + 0.6
    const r = member.calf ? 2.2 : 4.2
    const cx = scratch.x + Math.cos(a) * r, cz = scratch.z + Math.sin(a) * r
    x += (cx - x) * resting; z += (cz - z) * resting
    // Face the circle's middle.
    const fx = scratch.x - cx, fz = scratch.z - cz, fl = Math.sqrt(fx * fx + fz * fz) || 1
    hx = hx + (fx / fl - hx) * resting; hz = hz + (fz / fl - hz) * resting
    const upright = member.calf ? 0.9 : 1.15
    pitch = pitch + (upright - pitch) * resting
    y = y + (pod.sea - 1.0 * member.scale - y) * resting
    pose.stroke = 0.15
    body.act = 'rest'
    // Two adults slowly bring their tusks together and cross them, a greeting.
    if (!member.calf && member.slot < 2) {
      const w = wrap(u - pod.out, pod.rest)
      const cross = Math.sin(clamp01((w - 12) / 22) * Math.PI)
      if (cross > 0.05) {
        pose.headYaw = (member.slot === 0 ? 1 : -1) * 0.22 * cross
        pitch = pitch - 0.25 * cross
        body.act = 'tusk'
      }
    }
  }
  body.x = x; body.z = z; body.y = y
  body.yaw = yawOf(hx, hz)
  body.pitch = pitch
}
