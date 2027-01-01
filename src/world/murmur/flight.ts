/** Rift flight (#1744). Each waypoint is a choice in a fixed territory.
 * The GPU flies a uniform cubic B-spline through four successive choices.
 * A new choice enters at zero weight, speed and acceleration. Even a complete
 * change of plans cannot move the three points already in flight. */
import { wrapDelta, wrapDistance } from '../../../shared/wrap'
import type { TerrainData } from '../terrain/generate'
import { rng } from '../terrain/noise'
import { hash01, type MurmurHome } from './score'
import type { MurmurShape } from './shape'

const TAU = 2 * Math.PI
export const STEP_SECONDS = 3.5
export const RADIUS = 38
// The first derivative is a convex blend of consecutive differences / step.
// The second is a blend of second differences / step². Bound the controls,
// including sampled vehicles, before the shader ever sees them.
export const MAX_SPEED = 2 * RADIUS / STEP_SECONDS
export const MAX_ACCELERATION = 4 * RADIUS / STEP_SECONDS ** 2
export const MIMIC_INTERVAL = 144 // knots, about eight minutes
const ROOSTS = 6
const GROUP = 16

export interface Visitor {
  id: number
  x: number
  y: number
  z: number
}

/** The canyon start may be nowhere near the original launch pad. Prefer a
 * shoulder with both an updraft and low ground, to one side of the drive. */
export function habitat(data: TerrainData, height: (x: number, z: number) => number, sea: number): MurmurHome {
  const pads = data.layout.spawns, pad = pads[0]
  const start = data.riftStart ?? data.spaceBases?.[0]?.featured
  const origin = start ?? pad
  const heading = start?.heading ?? Math.atan2(pad.dirX ?? 0, pad.dirZ ?? 1)
  const random = rng(data.seed ^ 0x686f6d65)
  let best = -Infinity, x = origin.x, z = origin.z
  for (let i = 0; i < 64; i++) {
    const distance = Math.min(310 + random() * 145, data.size * .44)
    const angle = heading + (i % 2 ? 1 : -1) * (1.48 + random() * 1.48)
    const px = origin.x - Math.sin(angle) * distance, pz = origin.z - Math.cos(angle) * distance
    let gap = distance
    for (const p of pads) gap = Math.min(gap, wrapDistance(p.x, p.z, px, pz, data.size))
    const centre = height(px, pz)
    const relief = Math.abs(height(px - 25, pz) - height(px + 25, pz))
      + Math.abs(height(px, pz - 25) - height(px, pz + 25))
    const score = Math.min(gap, 300) * 10 + Math.min(relief, 35) - (centre < sea ? 40 : 0)
    if (score > best) { x = px; z = pz; best = score }
  }
  // Include the whole flight envelope, even when the centre is over a ravine.
  let peak = sea
  for (let u = -40; u <= 40; u += 5) for (let v = -40; v <= 40; v += 5) {
    peak = Math.max(peak, height(x + u, z + v))
  }
  return { seed: data.seed, x, y: peak + RADIUS + 6, z }
}

/** Both arrays follow the circular storage order of the four GPU buffers. */
export function basis(knot: number, t: number, position: number[], velocity: number[]): void {
  const s = 1 - t
  position[knot & 3] = s ** 3 / 6
  position[(knot + 1) & 3] = (4 - 6 * t * t + 3 * t ** 3) / 6
  position[(knot + 2) & 3] = (4 - 6 * s * s + 3 * s ** 3) / 6
  position[(knot + 3) & 3] = t ** 3 / 6
  velocity[knot & 3] = -.5 * s * s / STEP_SECONDS
  velocity[(knot + 1) & 3] = (1.5 * t * t - 2 * t) / STEP_SECONDS
  velocity[(knot + 2) & 3] = (2 * s - 1.5 * s * s) / STEP_SECONDS
  velocity[(knot + 3) & 3] = .5 * t * t / STEP_SECONDS
}

export const enum Errand { Forage, Thermal, Scout, Ribbon, Visit, Wave, Mirror }

interface Drawing {
  id: number
  points: Float32Array
  angle: number
  size: number
}

/** All coordinates in a knot are relative to the roost, never to the eye.
 * Neighbours decide together in groups of sixteen. A phone sees a prefix of
 * the same groups, so the number drawn cannot change anyone's route. */
export class Flight {
  readonly controls: Float32Array[]
  readonly errand: Uint8Array
  readonly weights = [0, 0, 0, 0]
  readonly velocity = [0, 0, 0, 0]
  private readonly traits: Float32Array
  private readonly roosts: Float32Array
  private knot: number
  private phase: number
  private observer = -1
  private linger = 0
  private drawing?: Drawing
  private remaining = 0
  private cooldown = 0
  private readonly epoch: number

  constructor(readonly home: MurmurHome, readonly count: number, clock: number,
    height: (x: number, z: number) => number) {
    const random = rng(home.seed ^ 0x72696674)
    this.epoch = Math.floor(random() * MIMIC_INTERVAL)
    this.controls = Array.from({ length: 4 }, () => new Float32Array(count * 4))
    this.errand = new Uint8Array(count)
    // Varying the number of birds must never consume the habitat's random stream.
    this.traits = Float32Array.from({ length: count * 4 }, rng(home.seed ^ 0x62697264))
    this.roosts = new Float32Array(3 * ROOSTS)
    for (let i = 0; i < ROOSTS; i++) {
      const a = TAU * (i + random() * .35) / ROOSTS, r = 24 + random() * 7
      const x = Math.cos(a) * r, z = Math.sin(a) * r
      // Sheltered pockets along the rim alternate with rising columns.
      const rise = (i % 2 ? 14 : -9) + random() * 6
      const floor = Math.max(-11, height(home.x + x, home.z + z) - home.y + 42)
      this.roosts.set([x, floor + rise, z], i * 3)
    }
    const time = Number.isFinite(clock) ? clock / STEP_SECONDS : 0
    this.knot = Math.floor(time)
    this.phase = time - this.knot
    for (let i = 0; i < 4; i++) this.plan(this.knot + i, undefined)
    basis(this.knot, this.phase, this.weights, this.velocity)
  }

  get subject(): number { return this.drawing?.id ?? -1 }

  // Only the next new control point can join a greeting. Never change a
  // segment already in flight, or break up a portrait for a second visitor.
  private answering = false
  greet() { if (!this.drawing) this.answering = true }

  /** Only the oldest buffer is replaced. A clock correction affects the next
   * choice, never the segment being flown. No catch-up jump after a pause. */
  advance(dt: number, clock: number, observe: () => Visitor | undefined,
    shape: (id: number) => MurmurShape | null, size: number): number {
    if (!Number.isFinite(dt) || dt <= 0) return -1
    this.phase += Math.min(dt / STEP_SECONDS, 1)
    let changed = -1
    if (this.phase >= 1) {
      this.phase -= 1
      changed = this.knot++ & 3
      const time = Number.isFinite(clock) ? Math.round(clock / STEP_SECONDS - this.phase) : this.knot
      const next = time + 3
      const visitor = observe()
      const id = visitor?.id ?? -1
      this.linger = id === this.observer ? this.linger + 1 : 1
      this.observer = id
      if (this.remaining > 0 && --this.remaining === 0) this.drawing = undefined
      if (this.cooldown > 0) this.cooldown--
      const cue = (next + this.epoch) % MIMIC_INTERVAL
      // Start the sliced mesh sampling one leg early for a newly met vehicle.
      if (visitor && this.linger >= 2 && cue === MIMIC_INTERVAL - 1) shape(id)
      // A passing jet never earns a portrait. Sample once and hold the
      // original bearing and silhouette, even if the visitor leaves or swaps.
      if (visitor && !this.cooldown && this.linger >= 3 && cue === 0) {
        const model = shape(id)
        if (model) {
          this.drawing = { id, points: model.points, size, angle: Math.atan2(visitor.x, visitor.z) + Math.PI / 3 }
          this.remaining = 4
          this.cooldown = MIMIC_INTERVAL
        }
      }
      this.plan(next, visitor, changed)
      this.answering = false
    }
    basis(this.knot, this.phase, this.weights, this.velocity)
    return changed
  }

  private plan(time: number, visitor: Visitor | undefined, slot = time & 3): void {
    const out = this.controls[slot], traits = this.traits, roosts = this.roosts
    const { seed } = this.home, drawing = this.drawing
    const beat = (time + this.epoch) % 36
    const visit = visitor && beat >= 18 && beat < 21
    const ca = Math.cos(drawing?.angle ?? 0), sa = Math.sin(drawing?.angle ?? 0)
    for (let first = 0; first < this.count; first += GROUP) {
      const end = Math.min(first + GROUP, this.count)
      const group = first / GROUP, root = group % ROOSTS
      const turn = hash01(seed, group)
      const circuit = time * (.33 + .24 * turn) + TAU * turn
      const roost = root * 3
      // Most groups stay at their own ledge. Occasionally one peels off
      // and crosses to the next updraft before easing back to its ledge.
      const across = Math.max(0, Math.sin(circuit * .42) * 4 - 3)
      const next = ((root + 1) % ROOSTS) * 3
      const cx = roosts[roost] * (1 - across) + roosts[next] * across + Math.cos(circuit) * 4
      const cy = roosts[roost + 1] * (1 - across) + roosts[next + 1] * across + Math.sin(circuit * 2) * 4
      const cz = roosts[roost + 2] * (1 - across) + roosts[next + 2] * across + Math.sin(circuit) * 4
      // A wave passes between adjacent ledges. Join only if enough
      // neighbours answer the call. A few continue foraging through it.
      const call = beat - (root >> 1)
      let answers = 0
      if (this.answering || (call >= 7 && call < 11)) {
        for (let i = first; i < end; i++) {
          if (traits[i * 4 + 3] < .72) answers++
        }
      }
      const wave = answers > (end - first) / 2
      let mx = 0, my = 0, mz = 0
      for (let i = first; i < end; i++) {
        const j = i * 4
        const phase = traits[j] * TAU + time * (.6 + traits[j + 1] * .85)
        const choice = hash01(seed ^ i, Math.floor((time + traits[j + 2] * 6) / 6))
        const lag = traits[j + 3]
        let x = cx, y = cy, z = cz, activity: Errand
        if (drawing && lag < .96) {
          const k = (i % (drawing.points.length / 3)) * 3, p = drawing.points, r = drawing.size / 2
          x = (ca * p[k] + sa * p[k + 2]) * r + .35 * Math.sin(phase)
          y = p[k + 1] * r + .35 * Math.cos(phase)
          z = (ca * p[k + 2] - sa * p[k]) * r
          activity = Errand.Mirror
        } else if (wave && lag < .88) {
          const a = TAU * traits[j] + beat * .21
          const radius = 22 + 4 * Math.sin(3 * a - beat) + lag
          x = Math.cos(a) * radius
          z = Math.sin(a) * radius
          y = 11 * Math.sin(2 * a + beat * .46) + lag * 2
          activity = Errand.Wave
        } else if (visit && (group + Math.floor(time / 36)) % 7 === 0) {
          x = visitor.x * .62 + 5 * Math.cos(phase)
          y = Math.max(-15, Math.min(12, visitor.y * .45)) + 4 * Math.sin(phase)
          z = visitor.z * .62 + 5 * Math.sin(phase)
          activity = Errand.Visit
        } else if ((i - first) < 2) {
          // Scouts take the long crossing in pairs and trade the lead.
          const side = (i & 1) ? 1 : -1
          x = (22 + 10 * turn) * Math.cos(circuit) + side * 2
          z = 28 * Math.sin(circuit) - side * 2
          y = 12 * Math.sin(circuit * 2 + turn * TAU) + side * 3 * Math.sin(circuit)
          activity = Errand.Scout
        } else if (choice < .36) {
          x += Math.cos(phase) * 5
          z += Math.sin(phase) * 5
          y += Math.sin(phase * .61) * 10 + 5
          activity = Errand.Thermal
        } else if (choice < .62) {
          const a = circuit * 2 - lag * 2.8
          x += Math.cos(a) * 9
          z += Math.sin(a) * 9
          y += Math.sin(a * 2) * 8
          activity = Errand.Ribbon
        } else {
          x += Math.cos(phase) * (4 + 5 * lag)
          z += Math.sin(phase * .84) * 7
          y += Math.cos(phase * 1.2) * 5 - 5
          activity = Errand.Forage
        }
        this.errand[i] = activity
        mx += x; my += y; mz += z
        out[j] = x; out[j + 1] = y; out[j + 2] = z
        out[j + 3] = activity === Errand.Mirror || activity === Errand.Wave ? 1 : 0
      }
      // Local feedback pulls foragers toward the same group decision.
      // Compute the mean first so their order cannot bias the result.
      const n = end - first
      for (let i = first; i < end; i++) {
        const j = i * 4
        let x = out[j], y = out[j + 1], z = out[j + 2]
        if (this.errand[i] <= Errand.Thermal || this.errand[i] === Errand.Ribbon) {
          const align = .12 + .18 * traits[j + 1]
          x += (mx / n - x) * align
          y += (my / n - y) * align
          z += (mz / n - z) * align
        }
        const length2 = x * x + y * y + z * z
        const scale = length2 > RADIUS ** 2 ? (RADIUS - 1e-5) / Math.sqrt(length2) : 1
        out[j] = x * scale
        out[j + 1] = y * scale
        out[j + 2] = z * scale
      }
    }
  }
}

/** Resolve wrapping once, at the habitat. The eye never enters this calculation. */
export function relativeVisitor(home: MurmurHome, size: number, id: number, p: Omit<Visitor, 'id'>): Visitor | undefined {
  const x = wrapDelta(home.x, p.x, size), z = wrapDelta(home.z, p.z, size), y = p.y - home.y
  if (Math.hypot(x, z) <= 120 && Math.abs(y) <= 150) return { id, x, y, z }
}
