/**
 * Where cave glow worms live (#1003). Pure planning: no three, no GPU, the same on every client.
 *
 * The animal is Arachnocampa, the cave glow worm of New Zealand and Australia: a larva a few
 * centimetres long that hangs a curtain of silk threads beaded with sticky droplets from a damp
 * roof and lights its tail a steady blue-green to draw midges into them. Seen from the floor a
 * colony is a night sky. What makes it read as real, and what the first attempt (#724) lacked:
 *
 *  - Numbers. A good roof carries thousands, so each is a point, never an object.
 *  - Drifts. They crowd where the air is still and wet (over water, in a chamber's dome) and
 *    leave bare rock between, as stars gather into a milky way. Never an even scatter.
 *  - The mouth is bare. Draughts dry the threads and daylight hides the light, so a colony
 *    thins to nothing toward any opening to the sky, and a through tunnel holds few.
 *  - They sit on the rock. Every light is found by walking the cave's own rock field up to its
 *    roof, so it hangs from the surface that is drawn.
 *
 * The plan is a pure function of the terrain data, the cavern and the look, so every player in a
 * room sees the same sky. It is built in slices (a generator) because a large chamber needs a few
 * hundred thousand rock field samples.
 */
import type { TerrainData } from '../../generate'
import {
  type CavernPlacement,
  type RockSample,
  floorAt,
  hasChamber,
  chamberCentreS,
  isBurrow,
  isVolcanoChamber,
  planDistance,
  rockField,
  toWorld,
  tunnelEndS,
} from '../cavernShape'
import { cavernRoofAt } from '../cavernVolume'
import { isSubmergedCavern } from '../seaCaveLayout'
import { cavernEnclosure, cavernSkylights } from '../skyAccess'

/** Looks whose caves are damp enough: alpine (2), archipelago (3) and swamp (8). */
export const GLOW_WORM_BIOMES: readonly number[] = [2, 3, 8]

/** What a look asks of the plan. The shading half of a look lives in material.ts. */
export interface GlowWormPlanLook {
  /** Lights per square metre at the heart of a drift. */
  density: number
  /** Size of a drift in metres: the scale of the slow noise that gathers them. */
  drift: number
  /** Share of the roof that carries a drift at all, 0..1. */
  cover: number
  /** Longest silk thread in metres, in still air over water. */
  thread: number
}

export interface GlowWormColony {
  /** Lights, shuffled, so any leading share of them is an even sample of the whole. */
  count: number
  /** Per light: x, y, z relative to (centreX, 0, centreZ). */
  positions: Float32Array
  /** Per light: the rock's normal there, pointing into the air. */
  normals: Float32Array
  /** Per light: seed 0..1, brightness 0..1, thread length in metres, water level below (or -1e9). */
  data: Float32Array
  /** Soft pools of light on the rock under each cluster: x, y, z, nx, ny, nz, size, gain. */
  washes: Float32Array
  washCount: number
  /** The brightest lights that hang over water, as rising indices into the arrays above. */
  overWater: Uint32Array
}

/** Most lights one cavern may carry: the buffers and the frame are sized to this. */
export const GLOW_WORM_MAX = 9000
/** Most reflections drawn for one cavern. */
export const GLOW_WORM_MAX_MIRRORS = 2600
/** No water under a light. */
export const NO_WATER = -1e9

const CELL = 0.5
/**
 * Metres past the portal before the first light, and where a colony reaches full strength.
 * The first must stay above 6: the rock within about 6 m of a spring opening is reshaped after the
 * cave field is computed (#819), so a place worked out from the field there can be off the rock.
 */
const MOUTH_BARE = 7
const MOUTH_FULL = 24
const WASH_CELL = 1.7
/** How far a light sits off the rock field it was found on (m). */
const OFF_ROCK = 0.12
/** Least height of a light over standing water (m): past the longest thread, so no silk trails in it. */
const OVER_WATER = 1.2

function hash(x: number, y: number, seed: number): number {
  let h = (Math.imul(x | 0, 0x27d4eb2d) ^ Math.imul(y | 0, 0x165667b1) ^ Math.imul(seed | 0, 0x9e3779b1)) >>> 0
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b) >>> 0
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}

const fade = (t: number): number => t * t * (3 - 2 * t)
const ramp = (a: number, b: number, x: number): number => fade(Math.min(1, Math.max(0, (x - a) / (b - a))))

/** Smooth value noise, 0..1. */
function noise(x: number, y: number, seed: number): number {
  const xi = Math.floor(x), yi = Math.floor(y)
  const u = fade(x - xi), v = fade(y - yi)
  const a = hash(xi, yi, seed), b = hash(xi + 1, yi, seed)
  const c = hash(xi, yi + 1, seed), d = hash(xi + 1, yi + 1, seed)
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v
}

/** True when a cavern can hold a colony at all: a cool, damp, roofed dry cave with some depth. */
export function cavernHostsGlowWorms(data: TerrainData, c: CavernPlacement): boolean {
  if (!GLOW_WORM_BIOMES.includes(data.settings.look)) return false
  if (isSubmergedCavern(c) || isBurrow(c) || isVolcanoChamber(c) || c.shelter) return false
  if (c.kind === 'lava-tube' || (c.volcanicGlow ?? 0) > 0 || c.magmaPool) return false
  return deepestReach(c) > MOUTH_BARE + 4
}

/** How far the cave runs past its portal (for a through tunnel, to its middle). */
function deepestReach(c: CavernPlacement): number {
  if (c.through && c.exitPortal !== undefined) return (c.exitPortal - c.portal) / 2
  const end = hasChamber(c) ? chamberCentreS(c) + c.chamberLong : tunnelEndS(c)
  return end - c.portal
}

/**
 * How strongly a colony takes to the roof over plan point (s, t), 0..1, before the drifts: nothing
 * near an opening to the sky, less in a draughty through tunnel, most in a still chamber.
 */
export function glowWormShelter(c: CavernPlacement, s: number, t: number): number {
  let depth = s - c.portal
  if (c.through && c.exitPortal !== undefined) depth = Math.min(depth, c.exitPortal - s)
  let shelter = ramp(MOUTH_BARE, MOUTH_FULL, depth)
  if (shelter <= 0) return 0
  if (c.through) shelter *= 0.3
  for (const sk of cavernSkylights(c)) {
    if (sk.s === undefined || sk.t === undefined) continue
    shelter *= ramp(sk.radius + 2, sk.radius + 10, Math.hypot(s - sk.s, t - sk.t))
  }
  if (hasChamber(c)) {
    const cs = chamberCentreS(c)
    const inChamber = 1 - ramp(0.7, 1.15, Math.hypot((s - cs) / Math.max(1, c.chamberLong), t / Math.max(1, c.chamberWide)))
    shelter *= 0.55 + 0.45 * inChamber
  } else {
    shelter *= 0.6
  }
  return shelter
}

const _w = { x: 0, z: 0 }
const _r: RockSample = { value: 0, skin: 0 }

/** The roof over (s, t): its height, or NaN where there is no open air under a roof. */
function roofOver(c: CavernPlacement, s: number, t: number, ground: number, floor: number, top: number): number {
  let y = floor + 1.2
  if (rockField(c, s, t, y, ground, _r).value >= 0) return NaN
  for (y += 0.35; y <= top; y += 0.35) {
    if (rockField(c, s, t, y, ground, _r).value < 0) continue
    let lo = y - 0.35, hi = y
    for (let i = 0; i < 5; i++) {
      const mid = (lo + hi) / 2
      if (rockField(c, s, t, mid, ground, _r).value < 0) lo = mid
      else hi = mid
    }
    return lo
  }
  return NaN
}

/**
 * Plan one cavern's colony in slices. Yields between batches of work (run it to the end in a test,
 * or a few milliseconds a frame in play); the colony is the generator's return value, or null
 * where the cavern holds none.
 *
 * `waterAt` is the resting water level at a world point (or -Infinity): lights over water are
 * denser, hang longer threads and are the ones reflected.
 */
export function* planGlowWormSteps(
  data: TerrainData,
  c: CavernPlacement,
  look: GlowWormPlanLook,
  waterAt: (x: number, z: number) => number = () => -Infinity,
): Generator<undefined, GlowWormColony | null, unknown> {
  if (!cavernHostsGlowWorms(data, c)) return null
  const e = cavernEnclosure(data, c)
  const endS = tunnelEndS(c)
  const seed = (c.seed ^ 0x51c3a7) | 0
  const top = Math.max(c.tunnelHeight, c.chamberHeight) + 14
  const perCell = look.density * CELL * CELL
  const pos: number[] = [], nrm: number[] = [], dat: number[] = []
  let work = 0
  const ns = Math.ceil((e.sMax - e.sMin) / CELL), nt = Math.ceil((e.tMax - e.tMin) / CELL)
  for (let i = 0; i < ns && pos.length < GLOW_WORM_MAX * 3; i++) {
    for (let j = 0; j < nt && pos.length < GLOW_WORM_MAX * 3; j++) {
      if (++work % 4000 === 0) yield
      const s0 = e.sMin + (i + 0.5) * CELL, t0 = e.tMin + (j + 0.5) * CELL
      if (planDistance(c, s0, t0) > -0.4) continue
      const shelter = glowWormShelter(c, s0, t0)
      if (shelter <= 0) continue
      // Drifts: a slow noise picks which stretches of roof are taken at all, a finer one gathers
      // the lights inside a drift into knots.
      const big = noise(s0 / look.drift, t0 / look.drift, seed)
      const drift = ramp(1 - look.cover, 1 - look.cover + 0.22, big)
      if (drift <= 0) continue
      const knot = noise(s0 / 1.6, t0 / 1.6, seed + 7)
      toWorld(c, s0, t0, _w)
      const sc = s0 < -c.apron ? -c.apron : s0 > endS ? endS : s0
      const floor = floorAt(c, sc)
      const level = waterAt(_w.x, _w.z)
      const wet = level > floor + 0.05
      const want = perCell * shelter * drift * (0.12 + 0.88 * knot * knot) * (wet ? 1.7 : 1)
      const n = Math.floor(want + hash(i, j, seed + 11))
      for (let k = 0; k < n && pos.length < GLOW_WORM_MAX * 3; k++) {
        const s = s0 + (hash(i * 4 + k, j, seed + 21) - 0.5) * CELL
        const t = t0 + (hash(i, j * 4 + k, seed + 22) - 0.5) * CELL
        toWorld(c, s, t, _w)
        const ground = cavernRoofAt(data, c, _w.x, _w.z)
        const roof = roofOver(c, s, t, ground, floor, floor + top)
        work += 24
        if (!(roof - floor > 2.2)) continue
        // A flooded cave's first roof can be an overhang under its water. Nothing lives there.
        if (wet && roof < level + OVER_WATER) continue
        // The rock's own gradient there: the light hangs a little way out along it.
        const h = 0.2
        const gs = rockField(c, s + h, t, roof, ground, _r).value - rockField(c, s - h, t, roof, ground, _r).value
        const gt = rockField(c, s, t + h, roof, ground, _r).value - rockField(c, s, t - h, roof, ground, _r).value
        const gy = rockField(c, s, t, roof + h, ground, _r).value - rockField(c, s, t, roof - h, ground, _r).value
        let nx = -(gs * c.dirX - gt * c.dirZ), ny = -gy, nz = -(gs * c.dirZ + gt * c.dirX)
        const nl = Math.hypot(nx, ny, nz)
        if (!(nl > 1e-6)) { nx = 0; ny = -1; nz = 0 } else { nx /= nl; ny /= nl; nz /= nl }
        // Only roofs and overhangs: a larva hangs its threads straight down.
        if (ny > -0.25) continue
        const r1 = hash(i * 8 + k, j * 8 + 3, seed + 31), r2 = hash(i * 8 + 5, j * 8 + k, seed + 32)
        // Most are faint and a few are brilliant, as stars are (a hungry larva burns brighter).
        const bright = 0.06 + 0.94 * r1 ** 4
        const still = shelter * (wet ? 1 : 0.6)
        const thread = look.thread * (0.25 + 0.75 * r2) * (0.35 + 0.65 * still)
        // Out along the normal: the drawn rock is a metre grid's reading of this field, so it
        // stands a little proud of it in places and would cut a light in half.
        pos.push(_w.x - c.centreX + nx * OFF_ROCK, roof + ny * OFF_ROCK, _w.z - c.centreZ + nz * OFF_ROCK)
        nrm.push(nx, ny, nz)
        dat.push(hash(i * 16 + k, j * 16 + k, seed + 41), bright, thread, wet ? level : NO_WATER)
      }
    }
  }
  const count = pos.length / 3
  if (count === 0) return null
  yield

  // Shuffle, so drawing the first share of the lights thins the whole sky evenly.
  const order = new Uint32Array(count)
  for (let i = 0; i < count; i++) order[i] = i
  for (let i = count - 1; i > 0; i--) {
    const j = Math.floor(hash(i, count, seed + 51) * (i + 1))
    const tmp = order[i]; order[i] = order[j]; order[j] = tmp
  }
  const positions = new Float32Array(count * 3), normals = new Float32Array(count * 3), out = new Float32Array(count * 4)
  for (let i = 0; i < count; i++) {
    const o = order[i]
    positions.set(pos.slice(o * 3, o * 3 + 3), i * 3)
    normals.set(nrm.slice(o * 3, o * 3 + 3), i * 3)
    out.set(dat.slice(o * 4, o * 4 + 4), i * 4)
  }
  yield

  // The light a cluster throws on its own rock: one soft pool per patch of roof, as strong as
  // the lights gathered there.
  const cells = new Map<number, number[]>()
  for (let i = 0; i < count; i++) {
    const cx = Math.floor(positions[i * 3] / WASH_CELL), cz = Math.floor(positions[i * 3 + 2] / WASH_CELL)
    const key = (cx + 4096) * 8192 + (cz + 4096)
    let a = cells.get(key)
    if (!a) { a = [0, 0, 0, 0, 0, 0, 0]; cells.set(key, a) }
    const b = out[i * 4 + 1]
    a[0] += positions[i * 3] * b; a[1] += positions[i * 3 + 1] * b; a[2] += positions[i * 3 + 2] * b
    a[3] += normals[i * 3] * b; a[4] += normals[i * 3 + 1] * b; a[5] += normals[i * 3 + 2] * b
    a[6] += b
  }
  const washes: number[] = []
  for (const a of cells.values()) {
    if (a[6] < 0.23) continue
    const nl = Math.hypot(a[3], a[4], a[5]) || 1
    washes.push(a[0] / a[6], a[1] / a[6], a[2] / a[6], a[3] / nl, a[4] / nl, a[5] / nl, WASH_CELL * 1.9, Math.min(1.2, a[6] / 1.66))
  }

  const wetOnes: number[] = []
  for (let i = 0; i < count; i++) if (out[i * 4 + 3] > NO_WATER / 2) wetOnes.push(i)
  wetOnes.sort((p, q) => out[q * 4 + 1] - out[p * 4 + 1])
  wetOnes.length = Math.min(wetOnes.length, GLOW_WORM_MAX_MIRRORS)
  // In the lights' own order again, so the first of them are the reflections of the first lights.
  wetOnes.sort((p, q) => p - q)

  return {
    count, positions, normals, data: out,
    washes: new Float32Array(washes), washCount: washes.length / 8,
    overWater: new Uint32Array(wetOnes),
  }
}

/** Plan a cavern's colony in one go (tests and tools). */
export function planGlowWorms(
  data: TerrainData,
  c: CavernPlacement,
  look: GlowWormPlanLook,
  waterAt?: (x: number, z: number) => number,
): GlowWormColony | null {
  const steps = planGlowWormSteps(data, c, look, waterAt)
  for (;;) {
    const r = steps.next()
    if (r.done) return r.value
  }
}
