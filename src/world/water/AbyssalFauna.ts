/**
 * Abyssal fauna: living light in the deep water. Two generated creature families drift through
 * basins deep enough to hold them:
 *
 *   - jellies: a translucent bell that contracts and relaxes, trailing ribbons of tentacle with a
 *     band of light travelling down them;
 *   - mantas: a broad wing that undulates from root to tip as it circles a trench, its edges and
 *     fin rays veined with light.
 *
 * By day they are faint, glassy shapes in the deep. From dusk they glow. A vehicle's headlight
 * beam sweeping over one, or its wake passing close, makes it flare and then fade, and creatures
 * drift out of a hull's way so nothing swims through a vehicle. They are drawn only: they push
 * nothing, and nothing here moves a vehicle.
 *
 * Nothing is shipped: both shapes are a few hundred generated vertices and their looks are node
 * shaders. Where the creatures live is a pure function of the world: the tile is cut into cells
 * that divide it exactly, each cell's residents come from its own seed and the terrain's depth,
 * and cells are laid out only when the camera comes near. So the population repeats seamlessly
 * across the world's seam and is the same on every visit.
 *
 * Cost: two instanced draws, allocated once and kept in the scene with no live instances, so
 * their pipelines compile with everything else at load. Per frame the CPU moves only the few
 * dozen creatures within sight of the camera and uploads three small instance buffers per family.
 */
import * as T from 'three/webgpu'
import { attribute, cameraPosition, cos, float, positionLocal, positionWorld, renderGroup, sin, smoothstep, time, uniform, vec2, vec3 } from 'three/tsl'
import { defineParam } from '../../../shared/params'
import { levelNumber, qualityLevel } from '../../core/quality'
import type { Terrain } from '../Terrain'
import { applyCurve } from '../curve'
import { paletteFor } from '../terrain/palettes'
import { cameraInWaterNode, liquidDaylightNode } from './daylight'

/** How many creatures live in the deep: 0 none, 1 the default, 2 every one the world holds. */
export const waterAbyssalFauna = defineParam({
  id: 'water.abyssalFauna', label: 'Deep-sea jellies and mantas', group: 'Water', scope: 'client', default: 1, min: 0, max: 2, step: 0.05,
})
/** How brightly the creatures glow, and how strongly they flare at a beam or a wake. */
export const waterAbyssalGlow = defineParam({
  id: 'water.abyssalGlow', label: 'Deep-sea creature glow', group: 'Water', scope: 'client', default: 1, min: 0, max: 2, step: 0.05,
})

/** The terrain questions the fauna asks. A stand-in may leave the optional ones out. */
export type FaunaWater = Pick<Terrain, 'heightAt' | 'liquidHeightAt' | 'liquidLevelAt' | 'liquidKindAt'>
export type FaunaTerrain = FaunaWater & Partial<Pick<Terrain, 'size' | 'wrapSize' | 'lookIndex' | 'mapColourKey' | 'onRegenerate'>>

/** A vehicle near the camera, in the camera's image of the world. `f` is its unit forward. */
export interface FaunaStimulus {
  x: number; y: number; z: number
  vx: number; vy: number; vz: number
  fx: number; fy: number; fz: number
  /** 0..1: how lit its headlights are (0 by day). */
  beam: number
  /** Metres from its centre that its hull reaches. */
  radius: number
}

/** Largest batches. Counts in view stay well under these at the default density. */
export const JELLY_CAPACITY = 160
export const MANTA_CAPACITY = 12
/** Metres from the camera past which nothing is drawn, and where the fade to it begins. */
export const FAUNA_REACH = 85
const FAUNA_FADE = 62
/** Target edge of a layout cell, metres. The real edge divides the tile exactly. */
const CELL = 44
/** Water needed over the bed for a jelly and for a manta's whole circuit, metres. */
export const JELLY_MIN_DEPTH = 8
export const MANTA_MIN_DEPTH = 13
/** Clear water kept above a creature's home, under the still surface (the swell is 2.4 m at most). */
const SURFACE_CLEAR = 3
/** A wake reaches this far from the line a vehicle has just travelled, and a beam this far ahead. */
const WAKE_REACH = 12
const WAKE_SECONDS = 1.2
const BEAM_REACH = 55
/** Cosines of the beam's outer and inner half angles (32 and 12 degrees). */
const BEAM_OUTER = Math.cos(32 * Math.PI / 180), BEAM_INNER = Math.cos(12 * Math.PI / 180)
/** Metres round the camera kept clear of creatures, as round a small hull. */
export const LENS_CLEAR = 2
/**
 * A jelly's body for giving way: a ball this many bell radii across, centred this many below
 * the crown, which holds the bell and its broad arms (the thin tentacle tips trail outside it).
 */
export const JELLY_BODY = { drop: 1.3, radius: 2.2 }
/** Extra metres round a hull within which a creature starts to drift aside. */
const AVOID_MARGIN = 3

const HUES: readonly (readonly [number, number, number])[] = [
  [0.16, 0.82, 1.0], // cyan
  [0.60, 0.34, 1.0], // violet
  [0.12, 0.95, 0.58], // sea emerald
]

/**
 * The share of each hue for a planet look, from its own shallow sea colour: blue seas lean
 * cyan, green and murky seas lean emerald, grey seas lean violet. Every world keeps all three.
 */
export function hueWeights(look: number): [number, number, number] {
  const c = paletteFor(look).seaShallow, r = (c >> 16) & 255, g = (c >> 8) & 255, b = c & 255
  const hi = Math.max(r, g, b), lo = Math.min(r, g, b), saturation = hi > 0 ? (hi - lo) / hi : 0
  const lead = saturation < 0.25 ? 1 : g > b * 1.12 ? 2 : 0
  const w: [number, number, number] = [0.22, 0.22, 0.22]
  w[lead] = 0.56
  return w
}

interface Reactive { flare: number; ox: number; oy: number; oz: number }
export interface Jelly extends Reactive { x: number; y: number; z: number; scale: number; phase: number; rank: number; hue: number; sway: number }
export interface Manta extends Reactive {
  cx: number; cz: number; y: number
  /** The circuit: an ellipse of radii a and b, turned by `turn`, travelled at `rate` rad/s (signed). */
  a: number; b: number; turn: number; rate: number
  /** How far it rises and falls along the circuit, metres. */
  heave: number
  scale: number; phase: number; rank: number; hue: number
}
export interface FaunaCell { jellies: Jelly[]; mantas: Manta[] }

/** Where a jelly's slow drift takes it round its home, metres. */
const DRIFT_RING: readonly (readonly [number, number])[] = [[4, 0], [-4, 0], [0, 4], [0, -4]]
const still = (water: FaunaWater, x: number, z: number) => water.liquidLevelAt?.(x, z) ?? water.liquidHeightAt?.(x, z) ?? -Infinity
/** Metres of water over the bed at (x, z); 0 on land, over lava and on a frozen sea. */
export function waterDepthAt(water: FaunaWater, x: number, z: number): number {
  if (water.liquidKindAt?.(x, z) !== 'water') return 0
  const depth = still(water, x, z) - water.heightAt(x, z)
  return Number.isFinite(depth) && depth > 0 ? depth : 0
}

/**
 * Who lives in one cell: a pure function of the cell, the seed and the terrain. (x0, z0) is the
 * cell's corner in the canonical tile and `cell` its edge.
 */
export function layoutCell(water: FaunaWater, x0: number, z0: number, cell: number, seed: number, weights: readonly number[] = [0.56, 0.22, 0.22]): FaunaCell {
  let s = (seed ^ 0x9e3779b9) >>> 0
  const next = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296)
  // The first draws of a generator seeded with nearby numbers are alike: run it in.
  for (let i = 0; i < 4; i++) next()
  const hue = () => { const r = next(); return r < weights[0] ? 0 : r < weights[0] + weights[1] ? 1 : 2 }
  const rest = { flare: 0, ox: 0, oy: 0, oz: 0 }
  const jellies: Jelly[] = [], mantas: Manta[] = []
  const cx = x0 + (0.2 + 0.6 * next()) * cell, cz = z0 + (0.2 + 0.6 * next()) * cell
  const swarm = next() < 0.6, cruiser = next() < 0.3
  const depth = waterDepthAt(water, cx, cz)
  if (swarm && depth >= JELLY_MIN_DEPTH) {
    const count = 3 + Math.floor(next() * 5), lead = hue(), level = next()
    for (let i = 0; i < count; i++) {
      const a = next() * Math.PI * 2, r = Math.sqrt(next()) * cell * 0.2
      const x = cx + Math.cos(a) * r, z = cz + Math.sin(a) * r
      const scale = 0.35 + 0.65 * next() ** 2, u = next(), rank = next(), phase = next(), own = next() < 0.75 ? lead : hue()
      // Deep enough here and a few metres round it, where it will drift.
      let least = waterDepthAt(water, x, z)
      for (const [ox, oz] of DRIFT_RING) least = Math.min(least, waterDepthAt(water, x + ox, z + oz))
      if (least < JELLY_MIN_DEPTH - 1) continue
      // Room for the bell under the surface and for most of its tentacles over the bed.
      const top = still(water, x, z) - SURFACE_CLEAR - scale, floor = water.heightAt(x, z) + scale * 3 + 1
      if (floor > top) continue
      // The swarm keeps one depth, each member within a few metres of it.
      const y = Math.max(floor, Math.min(top, floor + (top - floor) * level + (u - 0.5) * 6))
      jellies.push({ ...rest, x, z, y, scale, phase, rank, hue: own, sway: Math.min(1.2, (top - floor) * 0.5) })
    }
  }
  if (cruiser && depth >= MANTA_MIN_DEPTH) {
    const a = 14 + 16 * next(), b = a * (0.55 + 0.35 * next()), turn = next() * Math.PI * 2
    const scale = 1.6 + 1.6 * next(), speed = 1.7 + 1.2 * next(), sign = next() < 0.5 ? -1 : 1
    const u = next(), phase = next(), rank = next(), own = hue()
    // The whole circuit must run over deep water: its shallowest point sets the height.
    let least = depth, ceiling = Infinity, bed = -Infinity
    const ct = Math.cos(turn), st = Math.sin(turn)
    for (let k = 0; k < 10; k++) {
      const t = k / 10 * Math.PI * 2, ex = Math.cos(t) * a, ez = Math.sin(t) * b
      const x = cx + ex * ct - ez * st, z = cz + ex * st + ez * ct
      least = Math.min(least, waterDepthAt(water, x, z))
      ceiling = Math.min(ceiling, still(water, x, z)); bed = Math.max(bed, water.heightAt(x, z))
    }
    const top = ceiling - SURFACE_CLEAR - 1, floor = bed + 3
    if (least >= MANTA_MIN_DEPTH - 3 && top - floor >= 1) {
      const heave = Math.min(1.5, (top - floor) * 0.4)
      mantas.push({ ...rest, cx, cz, y: floor + heave + (top - floor - 2 * heave) * u, a, b, turn, rate: sign * speed / ((a + b) / 2), heave, scale, phase, rank, hue: own })
    }
  }
  return { jellies, mantas }
}

export interface FaunaResponse { flare: number; x: number; y: number; z: number }
/**
 * What one vehicle does to a creature of `radius` at (px, py, pz): how brightly it flares
 * (0..1, the stronger of the wake and the beam) and which way it is pushed aside, in metres.
 * The wake is the stretch the vehicle has just travelled, stronger the faster it moves. The
 * beam is a cone along its forward, fading with distance.
 */
export function stimulusResponse(px: number, py: number, pz: number, radius: number, s: FaunaStimulus, out: FaunaResponse): FaunaResponse {
  const dx = px - s.x, dy = py - s.y, dz = pz - s.z, d = Math.hypot(dx, dy, dz)
  const speed = Math.hypot(s.vx, s.vy, s.vz)
  // Nearest point of the wake: the segment from the vehicle back along where it came from.
  const wx = -s.vx * WAKE_SECONDS, wy = -s.vy * WAKE_SECONDS, wz = -s.vz * WAKE_SECONDS, w2 = wx * wx + wy * wy + wz * wz
  const along = w2 > 1e-6 ? Math.max(0, Math.min(1, (dx * wx + dy * wy + dz * wz) / w2)) : 0
  const wakeDistance = Math.hypot(dx - wx * along, dy - wy * along, dz - wz * along)
  const wake = Math.min(1, speed / 8) * Math.max(0, 1 - wakeDistance / WAKE_REACH)
  let beam = 0
  if (s.beam > 0 && d > 1e-3 && d < BEAM_REACH) {
    const c = (dx * s.fx + dy * s.fy + dz * s.fz) / d
    const cone = Math.max(0, Math.min(1, (c - BEAM_OUTER) / (BEAM_INNER - BEAM_OUTER)))
    beam = s.beam * cone * cone * (3 - 2 * cone) * (1 - d / BEAM_REACH)
  }
  out.flare = Math.min(1, Math.max(wake, beam))
  // Aside from where the hull will be in a moment, so a creature starts to move before it arrives.
  const hx = px - (s.x + s.vx * 0.35), hy = py - (s.y + s.vy * 0.35), hz = pz - (s.z + s.vz * 0.35)
  const r = Math.hypot(hx, hy, hz), keep = s.radius + radius + AVOID_MARGIN
  if (r < keep) {
    const k = (keep - r) / Math.max(r, 1e-3)
    // Dead ahead and dead centre there is no side to pick: sink.
    if (r < 1e-3) { out.x = 0; out.y = -(keep - r); out.z = 0 } else { out.x = hx * k; out.y = hy * k; out.z = hz * k }
  } else { out.x = 0; out.y = 0; out.z = 0 }
  return out
}

const mod = (v: number, n: number) => ((v % n) + n) % n

/**
 * The creatures near the camera, on the CPU: where each is now, how brightly it flares and
 * how far it has drifted aside. No rendering, so tests drive it directly. `at`, `pose` and
 * `tint` are the instance buffers the batches draw from, four numbers a creature:
 * position and size; heading, bank, phase and flare; colour and fade.
 */
export class AbyssalField {
  readonly jellyAt = new Float32Array(JELLY_CAPACITY * 4)
  readonly jellyPose = new Float32Array(JELLY_CAPACITY * 4)
  readonly jellyTint = new Float32Array(JELLY_CAPACITY * 4)
  readonly mantaAt = new Float32Array(MANTA_CAPACITY * 4)
  readonly mantaPose = new Float32Array(MANTA_CAPACITY * 4)
  readonly mantaTint = new Float32Array(MANTA_CAPACITY * 4)
  jellyCount = 0
  mantaCount = 0
  time = 0
  private readonly cells = new Map<number, FaunaCell>()
  private readonly response: FaunaResponse = { flare: 0, x: 0, y: 0, z: 0 }
  private readonly placed = { x: 0, y: 0, z: 0 }
  private weights: readonly number[]
  private size = 0
  private perSide = 1
  private cell = CELL

  constructor(private readonly water: FaunaWater, size: number, private look = 0) {
    this.weights = hueWeights(look)
    this.resize(size)
  }

  /** Forget every laid-out cell: the world, its sea or its look changed. */
  clear(look = this.look): void {
    this.look = look; this.weights = hueWeights(look)
    this.cells.clear(); this.jellyCount = 0; this.mantaCount = 0
  }

  private resize(size: number): void {
    this.size = size
    this.perSide = Math.max(1, Math.round(size / CELL))
    this.cell = size / this.perSide
    this.clear()
  }

  /** The residents of canonical cell (i, j), laid out on first use. */
  cellAt(i: number, j: number): FaunaCell {
    const key = j * this.perSide + i
    let c = this.cells.get(key)
    if (!c) {
      // A long flight can visit every cell of a large world: keep only the recent ones.
      if (this.cells.size > 600) this.cells.clear()
      c = layoutCell(this.water, -this.size / 2 + i * this.cell, -this.size / 2 + j * this.cell, this.cell, Math.imul(key + 1, 0x85ebca6b) ^ this.look, this.weights)
      this.cells.set(key, c)
    }
    return c
  }

  /**
   * Advance by `dt` and fill the instance buffers with the creatures within reach of `eye`.
   * `share` (0..1) is how much of the population is shown; stimuli are in the eye's image.
   */
  step(dt: number, eye: { x: number; y: number; z: number }, stimuli: readonly FaunaStimulus[], share: number, size = this.size): void {
    if (size !== this.size) this.resize(size)
    dt = Math.max(0, Math.min(0.1, dt))
    this.time += dt
    this.jellyCount = 0; this.mantaCount = 0
    if (!(share > 0)) return
    const { cell, perSide, time: t } = this, half = size / 2
    const i0 = Math.floor((eye.x - FAUNA_REACH + half) / cell), i1 = Math.floor((eye.x + FAUNA_REACH + half) / cell)
    const j0 = Math.floor((eye.z - FAUNA_REACH + half) / cell), j1 = Math.floor((eye.z + FAUNA_REACH + half) / cell)
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const ci = mod(i, perSide), cj = mod(j, perSide), c = this.cellAt(ci, cj)
      // The image of this cell the eye is in: whole tiles away from its canonical place.
      const sx = (i - ci) * cell, sz = (j - cj) * cell
      for (const it of c.jellies) {
        if (it.rank >= share || this.jellyCount >= JELLY_CAPACITY) continue
        const p = it.phase * 40
        const x = it.x + sx + Math.sin(t * 0.11 + p) * 2 + Math.sin(t * 0.047 + p * 1.7) * 1.5
        const z = it.z + sz + Math.cos(t * 0.093 + p * 1.3) * 2 + Math.sin(t * 0.052 + p * 0.6) * 1.5
        const y = it.y + Math.sin(t * 0.09 + p * 2.1) * it.sway
        const fade = this.fade(x, y, z, eye)
        if (!(fade > 0)) { it.flare = 0; continue }
        const at = this.react(it, x, y, z, it.scale * JELLY_BODY.radius, stimuli, dt, it.scale * JELLY_BODY.drop)
        const o = this.jellyCount++ * 4, h = HUES[it.hue]
        this.jellyAt[o] = at.x; this.jellyAt[o + 1] = at.y; this.jellyAt[o + 2] = at.z; this.jellyAt[o + 3] = it.scale
        this.jellyPose[o] = 0; this.jellyPose[o + 1] = 0; this.jellyPose[o + 2] = it.phase; this.jellyPose[o + 3] = it.flare
        this.jellyTint[o] = h[0]; this.jellyTint[o + 1] = h[1]; this.jellyTint[o + 2] = h[2]; this.jellyTint[o + 3] = fade
      }
      for (const it of c.mantas) {
        if (it.rank >= share || this.mantaCount >= MANTA_CAPACITY) continue
        const th = it.phase * Math.PI * 2 + t * it.rate, ct = Math.cos(it.turn), st = Math.sin(it.turn)
        const ex = Math.cos(th) * it.a, ez = Math.sin(th) * it.b, tx = -Math.sin(th) * it.a * it.rate, tz = Math.cos(th) * it.b * it.rate
        const x = it.cx + sx + ex * ct - ez * st, z = it.cz + sz + ex * st + ez * ct
        const y = it.y + Math.sin(t * 0.13 + it.phase * 40) * it.heave
        const fade = this.fade(x, y, z, eye)
        if (!(fade > 0)) { it.flare = 0; continue }
        // Forward is the model's -z: heading turns it to the direction of travel.
        const vx = tx * ct - tz * st, vz = tx * st + tz * ct, heading = Math.atan2(-vx, -vz)
        const rx = Math.cos(heading), rz = -Math.sin(heading)
        const at = this.react(it, x, y, z, it.scale, stimuli, dt)
        // Lean into the circuit's turn, and away from whatever it is drifting round.
        const inward = (it.cx + sx - x) * rx + (it.cz + sz - z) * rz, aside = it.ox * rx + it.oz * rz
        const bank = -Math.sign(inward) * 0.2 - Math.max(-0.6, Math.min(0.6, aside * 0.14))
        const o = this.mantaCount++ * 4, h = HUES[it.hue]
        this.mantaAt[o] = at.x; this.mantaAt[o + 1] = at.y; this.mantaAt[o + 2] = at.z; this.mantaAt[o + 3] = it.scale
        this.mantaPose[o] = heading; this.mantaPose[o + 1] = bank; this.mantaPose[o + 2] = it.phase; this.mantaPose[o + 3] = it.flare
        this.mantaTint[o] = h[0]; this.mantaTint[o + 1] = h[1]; this.mantaTint[o + 2] = h[2]; this.mantaTint[o + 3] = fade
      }
    }
  }

  private fade(x: number, y: number, z: number, eye: { x: number; y: number; z: number }): number {
    const d = Math.hypot(x - eye.x, y - eye.y, z - eye.z)
    return d >= FAUNA_REACH ? 0 : Math.min(1, (FAUNA_REACH - d) / (FAUNA_REACH - FAUNA_FADE))
  }

  /**
   * Ease a creature's flare and drift toward what the vehicles ask, and return where it is drawn.
   * Its body is a ball of `radius` centred `drop` metres under the point it is drawn from.
   */
  private react(it: Reactive, x: number, y: number, z: number, radius: number, stimuli: readonly FaunaStimulus[], dt: number, drop = 0) {
    y -= drop
    let flare = 0, tx = 0, ty = 0, tz = 0
    for (const s of stimuli) {
      const r = stimulusResponse(x, y, z, radius, s, this.response)
      flare = Math.max(flare, r.flare); tx += r.x; ty += r.y; tz += r.z
    }
    // Quick to light and to give way, slow to settle: a startle and a long exhale.
    it.flare += (flare - it.flare) * (1 - Math.exp(-dt * (flare > it.flare ? 5 : 0.7)))
    const growing = tx * tx + ty * ty + tz * tz > it.ox * it.ox + it.oy * it.oy + it.oz * it.oz
    const k = 1 - Math.exp(-dt * (growing ? 4 : 0.5))
    it.ox += (tx - it.ox) * k; it.oy += (ty - it.oy) * k; it.oz += (tz - it.oz) * k
    const p = this.placed
    p.x = x + it.ox; p.y = y + it.oy; p.z = z + it.oz
    const moved = Math.abs(it.ox) + Math.abs(it.oy) + Math.abs(it.oz) > 0.02
    if (moved) {
      // However fast the hull came, the creature is never drawn inside it.
      for (const s of stimuli) {
        const dx = p.x - s.x, dy = p.y - s.y, dz = p.z - s.z, d = Math.hypot(dx, dy, dz), least = s.radius + radius * 0.6
        if (d >= least) continue
        const push = least / Math.max(d, 1e-3)
        if (d < 1e-3) p.y = s.y - least; else { p.x = s.x + dx * push; p.y = s.y + dy * push; p.z = s.z + dz * push }
      }
      // Pushed aside, it still stays in the water: under the moving surface and off the bed.
      const top = (this.water.liquidHeightAt?.(p.x, p.z) ?? Infinity) - radius - 0.6, bed = this.water.heightAt(p.x, p.z) + radius + 0.4
      if (p.y > top) p.y = top
      if (p.y < bed) p.y = Math.min(bed, top)
    }
    p.y += drop
    return p
  }
}

/** Positions and the per-vertex part: x and y are the shape's own coordinates, z its kind, w a free value. */
interface Shape { position: number[]; normal: number[]; part: number[]; index: number[] }
const newShape = (): Shape => ({ position: [], normal: [], part: [], index: [] })

/**
 * One jelly of bell radius 1, its crown at the origin's height: a dome that curls in a little
 * past its widest ring, eight thin tentacles from the rim and four broader frilled arms from
 * under the crown. Part: (0 crown to 1 rim or root to tip, turn round the axis 0..1, 0 bell or
 * 1 ribbon, root radius).
 */
export function jellyShape(): Shape {
  const s = newShape(), RINGS = 8, SEGMENTS = 16, SPAN = 100 * Math.PI / 180
  for (let i = 0; i <= RINGS; i++) for (let j = 0; j <= SEGMENTS; j++) {
    const a = i / RINGS * SPAN, th = j / SEGMENTS * Math.PI * 2
    s.position.push(Math.sin(a) * Math.cos(th), Math.cos(a) * 0.85, Math.sin(a) * Math.sin(th))
    s.normal.push(Math.sin(a) * Math.cos(th), Math.cos(a), Math.sin(a) * Math.sin(th))
    s.part.push(i / RINGS, j / SEGMENTS, 0, 0)
  }
  for (let i = 0; i < RINGS; i++) for (let j = 0; j < SEGMENTS; j++) {
    const a = i * (SEGMENTS + 1) + j, b = a + SEGMENTS + 1
    s.index.push(a, b, a + 1, a + 1, b, b + 1)
  }
  const ribbon = (th: number, root: number, y0: number, length: number, width: number, steps: number) => {
    const base = s.position.length / 3, cx = Math.cos(th), cz = Math.sin(th)
    for (let i = 0; i <= steps; i++) for (const side of [-1, 1]) {
      const t = i / steps, w = side * width * (1 - 0.7 * t) * 0.5
      // Laid across the radius, so the ribbon faces outward.
      s.position.push(cx * root - cz * w, y0 - t * length, cz * root + cx * w)
      s.normal.push(cx, 0, cz)
      s.part.push(t, th / (Math.PI * 2), 1, root)
    }
    for (let i = 0; i < steps; i++) { const a = base + i * 2; s.index.push(a, a + 2, a + 1, a + 1, a + 2, a + 3) }
  }
  const rimY = Math.cos(SPAN) * 0.85, rim = Math.sin(SPAN)
  for (let k = 0; k < 8; k++) ribbon((k + 0.5) / 8 * Math.PI * 2, rim * 0.96, rimY, 3.4 + (k % 3) * 0.5, 0.07, 8)
  for (let k = 0; k < 4; k++) ribbon((k + 0.25) / 4 * Math.PI * 2, 0.24, 0.1, 1.7 + (k % 2) * 0.3, 0.3, 6)
  return s
}

/** Where a manta's wing meets the water ahead of and behind it, at `a` of the way out to the tip. */
const leading = (a: number) => -0.6 + 0.75 * a ** 1.5 - 0.11 * Math.exp(-(((a - 0.14) / 0.05) ** 2))
const trailing = (a: number) => 0.5 - 0.3 * a - 0.05 * Math.sin(a * Math.PI)

/**
 * One manta of half span 1, nose toward -z: a single sheet with a low hump along the spine,
 * two small lobes ahead of the mouth and a whip of a tail. Part: (0 spine to 1 wingtip, 0
 * leading to 1 trailing edge or tail root to tip, 0 wing or 1 tail, 0 at the outline to 1
 * well inside it).
 */
export function mantaShape(): Shape {
  const s = newShape(), SPANS = [0, 0.08, 0.14, 0.2, 0.35, 0.5, 0.65, 0.8, 0.92, 1], ROWS = 5
  const columns = [...SPANS.slice(1).reverse().map(a => -a), ...SPANS]
  for (const xn of columns) for (let r = 0; r <= ROWS; r++) {
    const a = Math.abs(xn), c = r / ROWS, z = leading(a) + (trailing(a) - leading(a)) * c
    s.position.push(xn, 0.13 * (1 - a) ** 1.5 * Math.sin(Math.PI * c) ** 0.8, z)
    s.normal.push(0, 1, 0)
    s.part.push(a, c, 0, Math.min(1, Math.min(c, 1 - c) * 2, (1 - a) * 3))
  }
  for (let i = 0; i < columns.length - 1; i++) for (let r = 0; r < ROWS; r++) {
    const a = i * (ROWS + 1) + r, b = a + ROWS + 1
    s.index.push(a, a + 1, b, b, a + 1, b + 1)
  }
  const base = s.position.length / 3, STEPS = 6
  for (let i = 0; i <= STEPS; i++) for (const side of [-1, 1]) {
    const t = i / STEPS
    s.position.push(side * (0.02 * (1 - t) + 0.003), 0.02 * (1 - t), 0.48 + t * 1.05)
    s.normal.push(0, 1, 0)
    s.part.push(0, t, 1, 0)
  }
  for (let i = 0; i < STEPS; i++) { const a = base + i * 2; s.index.push(a, a + 1, a + 2, a + 2, a + 1, a + 3) }
  return s
}

type Batch = T.Mesh<T.InstancedBufferGeometry, T.MeshBasicNodeMaterial>

function batch(shape: Shape, capacity: number, material: T.MeshBasicNodeMaterial, name: string): Batch {
  const g = new T.InstancedBufferGeometry()
  g.setAttribute('position', new T.Float32BufferAttribute(shape.position, 3))
  g.setAttribute('normal', new T.Float32BufferAttribute(shape.normal, 3))
  g.setAttribute('faunaPart', new T.Float32BufferAttribute(shape.part, 4))
  g.setIndex(shape.index)
  for (const id of ['faunaAt', 'faunaPose', 'faunaTint']) g.setAttribute(id, new T.InstancedBufferAttribute(new Float32Array(capacity * 4), 4).setUsage(T.StreamDrawUsage))
  g.instanceCount = 0
  const mesh = new T.Mesh(g, material)
  mesh.name = name
  // Placed by the shader anywhere round the camera: there is no fixed box to cull by.
  mesh.frustumCulled = false
  mesh.castShadow = false
  mesh.receiveShadow = false
  mesh.matrixAutoUpdate = false
  return mesh
}

/** The two batches and their looks, fed each frame from an AbyssalField. */
export class AbyssalFauna {
  readonly field: AbyssalField
  readonly jellies: Batch
  readonly mantas: Batch
  private readonly unsubscribe: (() => void) | undefined
  private key = ''
  /** The still water's height near the camera, kept from the last place it stood over water. */
  private level = 0
  private readonly stimuli: FaunaStimulus[] = []
  private readonly lens: FaunaStimulus = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, fx: 0, fy: 0, fz: -1, beam: 0, radius: LENS_CLEAR }
  private sinceKey = 0

  constructor(private readonly scene: T.Scene, private readonly terrain: FaunaTerrain, private readonly camera: T.Camera) {
    this.field = new AbyssalField(terrain, terrain.wrapSize ?? terrain.size ?? 2048, terrain.lookIndex?.() ?? 0)
    this.key = this.worldKey()
    this.unsubscribe = terrain.onRegenerate?.(() => this.field.clear(terrain.lookIndex?.() ?? 0))

    const glow = uniform(1).setGroup(renderGroup).onRenderUpdate(() => Math.max(0, Math.min(2, waterAbyssalGlow.value)))
    // 0 in daylight to 1 from dusk, as the seabed's own glow reads it (terrain/bioGlow.ts).
    const night = smoothstep(float(0.65), float(0.08), liquidDaylightNode)
    const at = attribute('faunaAt', 'vec4'), pose = attribute('faunaPose', 'vec4'), tint = attribute('faunaTint', 'vec4'), part = attribute('faunaPart', 'vec4')
    const hue = tint.xyz, flare = pose.w, phase = pose.z.mul(Math.PI * 2)
    // A second colour a step round the wheel, for gradients along a tentacle or a wing.
    const hue2 = vec3(hue.z.mul(0.6).add(hue.x.mul(0.45)), hue.x.mul(0.3).add(hue.y.mul(0.5)), hue.y.mul(0.35).add(hue.z.mul(0.75)))
    // Faint by day, alive from dusk, and brighter for a moment when a beam or a wake finds it.
    // The eye's exposure opens up in the dark, so a little light goes a long way.
    const emission = glow.mul(night.mul(0.9).add(0.1)).mul(flare.mul(1.5).add(1)).mul(0.55)
    const lit = liquidDaylightNode.mul(0.9).add(0.04)
    const view = cameraPosition.sub(positionWorld).normalize()
    // The water's own fog would put out a light at the distance it hides a rock. A thing that
    // shines carries further than a thing that is lit, so the creatures leave the scene fog and
    // fade with distance themselves: soon by day, when they are only glass, far at night.
    // And they thin to nothing in the last metres before the lens, so one drifting past the
    // camera never fills the view. A flared creature can be brighter than white, which bloom
    // turns into a starburst: its light is capped, and dimmed near the lens with its opacity.
    const range = positionWorld.sub(cameraPosition).length()
    const close = smoothstep(float(1), float(4), range)
    const through = range.div(night.mul(26).add(14)).negate().exp().mul(close)
    // From the air only their light comes up through the surface, dimmer the deeper they swim.
    // They draw after the surface for this: the surface is a sheet that would paint over them.
    const level = uniform(0).setGroup(renderGroup).onRenderUpdate(() => this.level)
    const wet = cameraInWaterNode
    const seen = through.mul(wet.add(float(1).sub(wet).mul(level.sub(positionWorld.y).max(0).div(-4.5).exp().mul(0.7))))
    const material = () => { const m = new T.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, side: T.DoubleSide }); m.fog = false; return m }

    // Jellies. The bell snaps shut and eases open: the skewed sine spends longer relaxing.
    {
      const m = material(), along = part.x, isRibbon = part.z, beat = time.mul(1.55).add(phase)
      const squeeze = sin(beat.add(sin(beat).mul(0.7))).mul(0.5).add(0.5)
      const radial = positionLocal.xz.div(positionLocal.xz.length().max(1e-4))
      // The rim closes most; the crown lifts as the water is driven out below.
      const bellXZ = positionLocal.xz.mul(float(1).sub(squeeze.mul(0.3).mul(along.mul(along))))
      const bellY = positionLocal.y.mul(squeeze.mul(0.14).add(1))
      // Ribbons follow the rim in, then trail a wave down their length that lags the beat.
      const wave = sin(along.mul(5.5).sub(time.mul(1.7)).add(part.y.mul(17)).add(phase))
      const curl = cos(along.mul(4.1).sub(time.mul(1.3)).add(part.y.mul(11)).add(phase))
      const ribbonXZ = positionLocal.xz.sub(radial.mul(part.w).mul(squeeze.mul(0.3)))
        .add(radial.mul(wave.mul(along).mul(0.3)))
        .add(vec2(radial.y.negate(), radial.x).mul(curl.mul(along).mul(0.22)))
      const ribbonY = positionLocal.y.mul(sin(beat.sub(along.mul(3))).mul(0.08).add(1))
      const xz = bellXZ.mul(float(1).sub(isRibbon)).add(ribbonXZ.mul(isRibbon))
      const y = bellY.mul(float(1).sub(isRibbon)).add(ribbonY.mul(isRibbon)).add(squeeze.sub(0.5).mul(0.22))
      m.positionNode = vec3(at.x.add(xz.x.mul(at.w)), at.y.add(y.mul(at.w)), at.z.add(xz.y.mul(at.w)))
      // The bell: a glassy film that thickens where the eye grazes it, eight canals down it
      // and a bright margin, with a band of light running from the crown to the rim.
      const graze = float(1).sub(attribute('normal', 'vec3').dot(view).abs()), rim = graze.mul(graze)
      const canal = smoothstep(float(0.78), float(1), sin(part.y.mul(Math.PI * 16)).abs())
      const margin = smoothstep(float(0.8), float(1), along)
      const crown = float(1).sub(smoothstep(float(0), float(0.45), along))
      const band = sin(along.mul(7).sub(time.mul(2.2)).add(phase)).mul(0.5).add(0.5), run = band.mul(band).mul(band)
      // The whole dome holds a little light, like a lantern's paper.
      const bellGlow = hue.mul(rim.mul(0.3).add(canal.mul(run.mul(0.7).add(0.2))).add(margin.mul(0.6)).add(0.14)).add(hue2.mul(crown.mul(0.35)))
      const bellAlpha = rim.mul(0.4).add(canal.mul(0.2)).add(margin.mul(0.3)).add(0.12)
      // A ribbon: the same band, sliding from the first colour to the second toward its tip.
      const tip = float(1).sub(smoothstep(float(0.7), float(1), along))
      // The broad arms under the crown are dimmer than the thin tentacles from the rim.
      const ribbonGlow = hue.mul(float(1).sub(along)).add(hue2.mul(along)).mul(run.mul(1.1).add(0.15)).mul(tip).mul(part.w.mul(0.6).add(0.4))
      const ribbonAlpha = run.mul(0.5).add(0.3).mul(tip)
      const shine = bellGlow.mul(float(1).sub(isRibbon)).add(ribbonGlow.mul(isRibbon)).mul(emission)
      const film = bellAlpha.mul(float(1).sub(isRibbon)).add(ribbonAlpha.mul(isRibbon))
      m.colorNode = hue.mul(0.35).add(0.4).mul(lit).mul(0.5).mul(wet).add(shine.min(1.1)).mul(close)
      m.opacityNode = film.mul(0.7).mul(wet).add(shine.dot(vec3(0.3, 0.45, 0.25))).clamp(0, 1).mul(tint.w).mul(seen)
      applyCurve(m)
      this.jellies = batch(jellyShape(), JELLY_CAPACITY, m, 'abyssal-jellies')
    }

    // Mantas. A wave runs out each wing from the spine, later and larger toward the tip.
    {
      const m = material(), span = part.x, chord = part.y, isTail = part.z, inside = part.w, beat = time.mul(1.7).add(phase)
      const flap = sin(beat.sub(span.mul(1.9)).add(chord.mul(0.6))).mul(span.mul(span)).mul(0.42).add(span.mul(0.05))
      const whip = sin(beat.mul(0.6).sub(chord.mul(2.5))).mul(chord).mul(0.12).mul(isTail)
      // The body counters the wings: it sinks as they rise.
      const lx = positionLocal.x.add(whip).mul(at.w)
      const ly = positionLocal.y.add(flap.mul(float(1).sub(isTail))).add(sin(beat.add(1.2)).mul(0.04)).mul(at.w)
      const lz = positionLocal.z.mul(at.w)
      // Bank about the spine, then turn to the heading.
      const cb = cos(pose.y), sb = sin(pose.y), ch = cos(pose.x), sh = sin(pose.x)
      const bx = lx.mul(cb).sub(ly.mul(sb)), by = lx.mul(sb).add(ly.mul(cb))
      m.positionNode = vec3(at.x.add(bx.mul(ch)).add(lz.mul(sh)), at.y.add(by), at.z.sub(bx.mul(sh)).add(lz.mul(ch)))
      // Seen from below it shows its pale belly, from above its dark back.
      const belly = smoothstep(float(-0.3), float(0.3), positionWorld.y.sub(cameraPosition.y))
      const skin = vec3(0.03, 0.055, 0.1).mul(float(1).sub(belly)).add(vec3(0.12, 0.17, 0.2).mul(belly)).mul(float(1).sub(span.mul(0.35))).mul(lit)
      // Light along the outline and down five fin rays, pulsing from the spine to the tips.
      const edge = float(1).sub(smoothstep(float(0), float(0.16), inside)).mul(float(1).sub(isTail.mul(0.65)))
      const ray = float(1).sub(smoothstep(float(0.02), float(0.09), chord.mul(5).fract().sub(0.5).abs())).mul(smoothstep(float(0.1), float(0.35), span)).mul(float(1).sub(isTail))
      const pulse = sin(span.add(chord.mul(isTail)).mul(6).sub(time.mul(2.4)).add(phase)).mul(0.5).add(0.5), run = pulse.mul(pulse)
      // And a faint wash over the whole wing, so its shape reads in the dark between pulses.
      // A flare lights the edges and rays, not the wash: a lit wing is drawn, not filled.
      const wash = hue.mul(float(1).sub(span.mul(0.6))).mul(run.mul(0.05).add(0.035)).mul(float(1).sub(isTail))
      const shine = hue.mul(edge.mul(run.mul(0.45).add(0.22))).add(hue2.mul(ray.mul(run.mul(0.4).add(0.06)))).mul(emission).add(wash.mul(glow).mul(night.mul(0.9).add(0.1)).mul(0.55))
      m.colorNode = skin.mul(wet).add(shine.min(1.1)).mul(close)
      m.opacityNode = float(0.78).mul(wet).add(shine.dot(vec3(0.3, 0.45, 0.25))).clamp(0, 1).mul(tint.w).mul(seen)
      applyCurve(m)
      this.mantas = batch(mantaShape(), MANTA_CAPACITY, m, 'abyssal-mantas')
    }
    // Mantas first: a jelly's film then blends over a manta behind it. Both after the water's
    // surface (acrossSurface.ts), which sorts first among transparent things.
    this.mantas.renderOrder = 2
    this.jellies.renderOrder = 3
    scene.add(this.mantas, this.jellies)
  }

  get meshes(): readonly Batch[] { return [this.mantas, this.jellies] }

  /** What the layout depends on beyond the heights: the sea's level, kind and freeze. */
  private worldKey(): string { return `${this.terrain.mapColourKey?.() ?? ''}|${this.terrain.lookIndex?.() ?? 0}` }

  /** Per frame, after the camera is placed. `stimuli` are the vehicles near it, in its image. */
  update(dt: number, stimuli: readonly FaunaStimulus[]): void {
    // A slider moving the sea changes the key every frame: lay out again once it has settled.
    const key = this.worldKey()
    if (key !== this.key) { this.key = key; this.sinceKey = 0.4; this.field.clear(this.terrain.lookIndex?.() ?? 0) }
    if (this.sinceKey > 0) this.sinceKey -= Math.max(0, dt)
    // Minimal draws none; Low half. Above that the slider alone decides.
    const quality = [0, 0.5, 0.75, 1, 1, 1][levelNumber(qualityLevel.value)]
    const share = this.sinceKey > 0 ? 0 : Math.max(0, Math.min(2, waterAbyssalFauna.value)) * 0.6 * quality
    const eye = this.camera.position, level = this.terrain.liquidKindAt?.(eye.x, eye.z) === 'water' ? this.terrain.liquidLevelAt?.(eye.x, eye.z) ?? this.terrain.liquidHeightAt?.(eye.x, eye.z) ?? NaN : NaN
    if (Number.isFinite(level)) this.level = level
    // The camera is one more thing to drift round: it wakes nothing, but nothing swims into it.
    const all = this.stimuli, lens = this.lens
    all.length = 0
    for (const s of stimuli) all.push(s)
    lens.x = eye.x; lens.y = eye.y; lens.z = eye.z
    all.push(lens)
    this.field.step(dt, eye, all, Math.min(1, share), this.terrain.wrapSize ?? this.terrain.size ?? 2048)
    this.upload(this.jellies, this.field.jellyCount, this.field.jellyAt, this.field.jellyPose, this.field.jellyTint)
    this.upload(this.mantas, this.field.mantaCount, this.field.mantaAt, this.field.mantaPose, this.field.mantaTint)
  }

  private upload(mesh: Batch, count: number, at: Float32Array, pose: Float32Array, tint: Float32Array): void {
    const g = mesh.geometry
    if (count === 0 && g.instanceCount === 0) return
    g.instanceCount = count
    if (count === 0) return
    for (const [id, source] of [['faunaAt', at], ['faunaPose', pose], ['faunaTint', tint]] as const) {
      const a = g.getAttribute(id) as T.InstancedBufferAttribute
      ;(a.array as Float32Array).set(source.subarray(0, count * 4))
      a.clearUpdateRanges(); a.addUpdateRange(0, count * 4); a.needsUpdate = true
    }
  }

  dispose(): void {
    this.unsubscribe?.()
    this.field.clear()
    for (const mesh of this.meshes) { this.scene.remove(mesh); mesh.geometry.dispose(); mesh.material.dispose() }
  }
}
