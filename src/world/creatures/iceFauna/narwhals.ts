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
 * Every position is a pure function of the lead plan, the world seed and the room clock. Planning uses
 * integer hashing and + - * / sqrt only; trigonometry is in the pose. Acts: 'travel', 'breathe',
 * 'rest', 'tusk'; 'look' is applied by the family when someone waits nearby (index.ts).
 * There is no fear state because none exists.
 */
import { wrapCoord } from '../../../../shared/wrap'
import { hash2, subSeed } from '../../terrain/noise'
import { SHELF_DROP, leadEdgeAt, type LeadPlan } from '../../terrain/seaLeads'
import { strokePhase } from '../seaFauna/swimBody'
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
/** Shallow nose-first rise, in radians. */
const BREATH_PITCH = .225
/** Where along the tusk (root frame, metres at scale 1) the two greeting tusks cross, and their pitch. */
const CROSS_AT = 3.1, CROSS_PITCH = .6
const REST = 46
const CROSS_HEIGHT = 1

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
  return {
    line: Float64Array.from(pts), at: Float64Array.from(at), length, members,
    out, rest: REST, period, offset: period * unit(hash2(9, 9, seed)), sea: leads.sea,
  }
}

/** Points every `step` metres along a polyline of x,z pairs (ends kept). */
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

/** The point `s` metres along the centre line, with its unit heading. */
function lineAt(pod: NarwhalPod, s: number, out: { x: number; z: number; hx: number; hz: number }): void {
  const n = pod.line.length / 2
  const d = Math.max(0, Math.min(pod.length, s))
  let i = 1
  while (i < n - 1 && pod.at[i] < d) i++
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

const scratch = { x: 0, z: 0, hx: 1, hz: 0 }
const ahead = { ...scratch }
const signedTurn = (cross: number) => Math.max(-1,Math.min(1,3*cross))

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
const greet = { x: 0, y: 0, z: 0, hx: 1, hz: 0 }

/**
 * Where a greeting adult holds: the meeting point is above the circle's middle, a metre over the
 * water. The ivory shafts lean against each other there. Their axes
 * stay a radius to either side so one tooth never spears the other.
 */
export function greetingPlace(pod: NarwhalPod, slot: number, scale: number): typeof greet {
  lineAt(pod, pod.length, scratch)
  const ex = scratch.hx, ez = scratch.hz
  const cos = Math.cos(CROSS_PITCH), sin = Math.sin(CROSS_PITCH)
  const flat = scale * (CROSS_AT * cos - .017 * sin), up = scale * (CROSS_AT * sin + .017 * cos)
  // Left tooth, 17 mm high and 90 mm off centre, radius 22 mm at the crossing.
  const lat = (-.09 + .022) * scale
  const ax = scratch.x - (ex * flat + -ez * lat), az = scratch.z - (ez * flat + ex * lat)
  const my = pod.sea + CROSS_HEIGHT
  greet.y = my - up
  if (slot === 0) { greet.x = ax; greet.z = az; greet.hx = ex; greet.hz = ez }
  else { greet.x = 2 * scratch.x - ax; greet.z = 2 * scratch.z - az; greet.hx = -ex; greet.hz = -ez }
  return greet
}

/** The next time the two adults cross tusks, in room seconds. The plan's
 * line can run through a map seam. Return the crossing on the central tile
 * and the first adult's heading so a visitor can see the pair side on. */
export function nextNarwhalMeeting(pod: NarwhalPod | null, size: number, now: number) {
  if (!pod || !Number.isFinite(now)) return null
  const phase = wrap(now + pod.offset, pod.period)
  const t = now + wrap(pod.out + pod.rest / 2 - phase, pod.period)
  lineAt(pod, pod.length, scratch)
  const { x, z, hx, hz } = scratch
  return { x: wrapCoord(x, size), y: pod.sea + CROSS_HEIGHT, z: wrapCoord(z, size), t, hx, hz }
}

/** One narwhal at time t. */
export function narwhalAt(pod: NarwhalPod, m: number, plan: LeadPlan, world: IceWorld, cell: number, t: number, body: IceBody, pose: WhalePose): void {
  const member = pod.members[m]
  const u = wrap(t + pod.offset, pod.period)
  const L = pod.length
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
  loopAt(pod, ms, member.lane, here)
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
  loopAt(pod,ms+1,member.lane,ahead)
  pose.bend = signedTurn(here.hx*ahead.hz-here.hz*ahead.hx)*(1-resting)
  body.roll = pose.bend*.32
  const b = wrap(t + member.breathPhase, member.breathEvery)
  if (b < 7) {
    // Lift the brow, pause with the slit in air and spread the paddles.
    // The nose tips down while the back still breaks the surface.
    const rise = ease(b / 2.85) * ease((7 - b) / 2.48)
    const tip = ease(b / 2.1) * ease((7 - b) / 1.65)
    const hold = rise * (1 - resting)
    y += (cruise - .34 * member.scale) * rise
    pitch = tip * BREATH_PITCH * (1 - 2 * ease((b - 3.57) / 1.58))
    pose.blowhole = ease((b - 2.78) / .23) * ease((4.28 - b) / .32) * (1 - resting)
    pose.arch = (.08 + .18 * ease((b - 3.7) / 1.35)) * hold
    pose.stroke *= 1 - .76 * hold
    pose.bend *= 1 - hold
    body.roll *= 1 - hold
    pose.flipperL = pose.flipperR = .2 + .68 * hold
    if (rise > .3 && resting === 0) body.act = 'breathe'
  }
  if (resting > 0) {
    // Place the circle relative to the last heading of the lead. The
    // adults separate along the lead before they lean their tusks in.
    lineAt(pod, L, scratch)
    const along = m === 0 ? -4.2 : m === 1 ? 4.2 : member.calf ? -3.4 : 0
    const right = m === 0 ? -2.1 : m === 1 ? .65 : member.calf ? -5 : 4.2
    const dx = scratch.hx * along - scratch.hz * right
    const dz = scratch.hz * along + scratch.hx * right
    x += (scratch.x + dx - x) * resting
    z += (scratch.z + dz - z) * resting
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
    y = Math.max(y, pod.sea - leadDepthAt(plan, world, x, z, cell) + 1.5)
  }
  body.x = x; body.z = z; body.y = y
  body.yaw = yaw
  body.pitch = pitch
}
