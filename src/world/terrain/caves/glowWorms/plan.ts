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
 *  - They sit on the rock, and light it. Every light hangs from the roof as it is drawn
 *    (drawnRock.ts), and the glow round a cluster is worked out on that same surface: it follows
 *    every ledge and stops at it.
 *
 * The plan is a pure function of the terrain data and the cavern, so every player in a
 * room sees the same sky. It is built in slices (a generator) because a large chamber's rock takes
 * a tenth of a second or more to mesh, and no frame may wait for it.
 */
import type { TerrainData } from '../../generate'
import { LOOK_SWAMP } from '../../routeSurface'
import type { HangingRoot } from '../formations/types'
import { SPRING_MIRRORS } from '../springBed'
import {
  type CavernPlacement,
  centreline,
  floorAt,
  hasChamber,
  hasSpringFan,
  chamberCentreS,
  isBurrow,
  isVolcanoChamber,
  planDistance,
  toWorld,
  tunnelEndS,
} from '../cavernShape'
import { isSubmergedCavern } from '../seaCaveLayout'
import { cavernEnclosure, cavernSkylights } from '../skyAccess'
import { DrawnRock, type RockTile, type Roof } from './drawnRock'
import { isFeaturePermitted, resolveBiomeContext } from '../../../biomeCanon'

/** Looks whose caves are damp enough: alpine (2), archipelago (3) and swamp (8). */
export const GLOW_WORM_BIOMES: readonly number[] = [2, 3, 8]

/** What the look asks of the plan. Its shading half, and its numbers, live in material.ts. */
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
  /** A fast approach reached the lights before the detailed roof arrived. */
  waitingForRoots: boolean
  /** Lights, shuffled, so any leading share of them is an even sample of the whole. */
  count: number
  /** Per light: x, y, z relative to (centreX, 0, centreZ). */
  positions: Float32Array
  /** Per light: the rock's normal there, pointing into the air. */
  normals: Float32Array
  /** Per light: seed 0..1, brightness 0..1, thread length in metres, water level below (or -1e9). */
  data: Float32Array
  /** The drawn rock that the lights fall on, relative to (centreX, 0, centreZ), and how strongly at each vertex. */
  lit: { positions: Float32Array; glow: Float32Array; indices: Uint32Array }
  /** The brightest lights that hang over water, as rising indices into the arrays above. */
  overWater: Uint32Array
  /**
   * For each of those, the lowest roof on the way to it from the mouth, relative like the lights: past
   * it a reflection in the water shows no more of the roof than the eye would.
   */
  lips: Float32Array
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
 * The first, less a light's reach over the rock, must stay above 6: the rock within about 6 m of a
 * spring opening is reshaped after the cave field is computed (#819), so rock worked out from the
 * field there is not the rock that is drawn.
 */
const MOUTH_BARE = 8
const MOUTH_FULL = 24
/** How far a light carries over the rock it hangs on (m). */
const GLOW_REACH = 1.9
/** Glow of one brightest light at its own foot, and the most any number of them give. */
const GLOW_GAIN = 0.78
const GLOW_MOST = 1.2
/** Glow too faint to draw, and the least bend in it that is worth more triangles. */
const GLOW_LEAST = 0.012
const GLOW_BEND = 0.03
/** How far a light sits off the drawn rock (m). */
const OFF_ROCK = 0.05
/** Least height of a light over the floor (m): out of the lane. */
const HEADROOM = 2.2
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
  if (!isFeaturePermitted(resolveBiomeContext({ settings: data.settings }), 'fauna:cave-glow-worms')) return false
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
const _roof: Roof = { y: 0, ns: 0, nu: -1, nt: 0 }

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
  roots: readonly HangingRoot[] | null = [],
): Generator<undefined, GlowWormColony | null, unknown> {
  if (!cavernHostsGlowWorms(data, c)) return null
  const e = cavernEnclosure(data, c)
  const endS = tunnelEndS(c)
  const seed = (c.seed ^ 0x51c3a7) | 0
  const perCell = look.density * CELL * CELL
  const drawn = new DrawnRock(data, c)
  yield
  const pos: number[] = [], nrm: number[] = [], dat: number[] = [], plan: number[] = []
  // Reserve one other hanging place per sheltered half metre. Use a separate
  // jitter so a worm moving off a root never lands on an existing light.
  const places: number[] = []
  const displaced: number[] = []
  const clearance = (x: number, z: number) => {
    let gap = Infinity
    if (!roots) return gap
    for (const r of roots) {
      gap = Math.min(gap, Math.sqrt((x - r.x) ** 2 + (z - r.z) ** 2) - r.radius - GLOW_REACH)
    }
    return gap
  }
  let work = 0
  const ns = Math.ceil((e.sMax - e.sMin) / CELL), nt = Math.ceil((e.tMax - e.tMin) / CELL)
  for (let i = 0; i < ns && pos.length < GLOW_WORM_MAX * 3; i++) {
    for (let j = 0; j < nt && pos.length < GLOW_WORM_MAX * 3; j++) {
      if (++work >= 400) { work = 0; yield }
      const s0 = e.sMin + (i + 0.5) * CELL, t0 = e.tMin + (j + 0.5) * CELL
      if (planDistance(c, s0, t0) > -0.4) continue
      const shelter = glowWormShelter(c, s0, t0)
      if (shelter <= 0) continue
      if (roots?.length) {
        const s = s0 + (hash(i, j, seed + 61) - 0.5) * CELL
        const t = t0 + (hash(i, j, seed + 62) - 0.5) * CELL
        const { x, z } = toWorld(c, s, t, _w)
        const gap = clearance(x - c.centreX, z - c.centreZ) - OFF_ROCK
        if (gap >= 0) places.push(s, t, gap)
      }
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
        // The roof over the open air a little way off the floor. A flooded cave's lower overhangs can be
        // under its water, where nothing lives: there the air is looked for over the water.
        const tile = yield* drawn.over(s, t)
        work += 4
        if (!tile.roofOver(s, t, wet ? Math.max(floor + 1.2, level + OVER_WATER) : floor + 1.2, _roof)) continue
        // Only roofs and overhangs: a larva hangs its threads straight down.
        if (_roof.y - floor < HEADROOM || _roof.nu > -0.25) continue
        const { x, z } = toWorld(c, s, t, _w)
        const nx = _roof.ns * c.dirX - _roof.nt * c.dirZ, ny = _roof.nu, nz = _roof.ns * c.dirZ + _roof.nt * c.dirX
        // The wash follows the roof, so stop it short of any skirt covering the roof.
        const lx = x - c.centreX + nx * OFF_ROCK, lz = z - c.centreZ + nz * OFF_ROCK
        // Feather the edge over a cell so the untouched lights have no hard border either.
        if (roots?.length && clearance(lx, lz) < CELL * hash(i, j * 4 + k, seed + 63)) displaced.push(pos.length / 3)
        const r1 = hash(i * 8 + k, j * 8 + 3, seed + 31), r2 = hash(i * 8 + 5, j * 8 + k, seed + 32)
        // Most are faint and a few are brilliant, as stars are (a hungry larva burns brighter).
        const bright = 0.06 + 0.94 * r1 ** 4
        const still = shelter * (wet ? 1 : 0.6)
        const thread = look.thread * (0.25 + 0.75 * r2) * (0.35 + 0.65 * still)
        pos.push(lx, _roof.y + ny * OFF_ROCK, lz)
        nrm.push(nx, ny, nz)
        plan.push(s, t)
        dat.push(hash(i * 16 + k, j * 16 + k, seed + 41), bright, thread, wet ? level : NO_WATER)
      }
    }
  }
  const count = pos.length / 3
  if (count === 0) return null
  yield

  // A common clearance packs the nearest places into a bright ring. Give
  // each worm its own margin, sampled by area across one drift. On a small
  // roof, any free sheltered spot beyond the glow's reach will do.
  for (const i of displaced) {
    const margin = look.drift * Math.sqrt(hash(i, count, seed + 64))
    while (places.length) {
      let best = -1, distance = Infinity
      for (let j = 0; j < places.length; j += 3) {
        if (places[j + 2] < margin) continue
        const d = (places[j] - plan[2 * i]) ** 2 + (places[j + 1] - plan[2 * i + 1]) ** 2
        if (d < distance) { best = j; distance = d }
      }
      work += 4 + Math.ceil(places.length / 128)
      if (work >= 400) { work = 0; yield }
      if (best < 0) best = 3 * Math.floor(hash(i, places.length, seed + 65) * (places.length / 3))
      const s = places[best], t = places[best + 1]
      for (let k = 0; k < 3; k++) places[best + k] = places[places.length - 3 + k]
      places.length -= 3
      const shelter = glowWormShelter(c, s, t)
      if (shelter <= 0 || planDistance(c, s, t) > -0.4) continue
      const { x, z } = toWorld(c, s, t, _w)
      const floor = floorAt(c, Math.min(endS, Math.max(-c.apron, s)))
      const level = waterAt(x, z), wet = level > floor + 0.05
      const tile = yield* drawn.over(s, t)
      if (!tile.roofOver(s, t, wet ? Math.max(floor + 1.2, level + OVER_WATER) : floor + 1.2, _roof)) continue
      if (_roof.y - floor < HEADROOM || _roof.nu > -0.25) continue
      const nx = _roof.ns * c.dirX - _roof.nt * c.dirZ, ny = _roof.nu, nz = _roof.ns * c.dirZ + _roof.nt * c.dirX
      pos[3 * i] = x - c.centreX + nx * OFF_ROCK
      pos[3 * i + 1] = _roof.y + ny * OFF_ROCK
      pos[3 * i + 2] = z - c.centreZ + nz * OFF_ROCK
      nrm[3 * i] = nx; nrm[3 * i + 1] = ny; nrm[3 * i + 2] = nz
      plan[2 * i] = s; plan[2 * i + 1] = t
      dat[4 * i + 2] = Math.min(dat[4 * i + 2], look.thread * (0.35 + 0.65 * shelter * (wet ? 1 : 0.6)))
      dat[4 * i + 3] = wet ? level : NO_WATER
      break
    }
  }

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

  const lit = yield* lightRock(c, drawn, plan, positions, out)

  // A spring lies below the gallery grade, unlike a flooded grotto.
  // Mirror nearby lights after planning so their density, threads and
  // light on the vault stay the same. The solid bank hides the reflected
  // ray outside the pool. Cancel the sea mirror's four cm wave offset.
  const pool = data.settings.look === LOOK_SWAMP && hasSpringFan(c) ? c.mineralPool : undefined
  const wetOnes: number[] = []
  const gleam = pool ? new Float32Array(count) : null
  for (let i = 0; i < count; i++) {
    if (pool && gleam) {
      const dx = positions[i*3] + c.centreX - pool.x
      const dz = positions[i*3+2] + c.centreZ - pool.z
      const reach = pool.radius / 0.64
      const h = positions[i*3+1] - pool.surface
      if (dx*dx + dz*dz > reach*reach || h < OVER_WATER) continue
      // A high light directly overhead reflects onto dry ground. Prefer
      // low, grazing rays from across the pool, seen from the approach
      // at chase height. This changes selection only, never brightness.
      const along = (dx*(pool.fallX-pool.x) + dz*(pool.fallZ-pool.z)) / (0.56*pool.radius)
      gleam[i] = out[i*4+1] * ((reach+along) / (3+h)) ** 3
      out[i*4+3] = pool.surface - 0.04
    }
    if (out[i * 4 + 3] > NO_WATER / 2) wetOnes.push(i)
  }
  wetOnes.sort((p, q) => gleam ? gleam[q] - gleam[p] : out[q * 4 + 1] - out[p * 4 + 1])
  wetOnes.length = Math.min(wetOnes.length, pool ? SPRING_MIRRORS : GLOW_WORM_MAX_MIRRORS)
  // In the lights' own order again, so the first of them are the reflections of the first lights.
  wetOnes.sort((p, q) => p - q)

  const lips = new Float32Array(wetOnes.length * 3), found = new Map<number, [number, number, number]>()
  for (let k = 0; k < wetOnes.length; k++) {
    const i = wetOnes[k], s = plan[order[i] * 2], t = plan[order[i] * 2 + 1]
    // Lights within two metres of each other are seen under the same lip.
    const key = (Math.floor(s / 2) + 4096) * 8192 + Math.floor(t / 2) + 4096
    let lip = found.get(key)
    if (!lip) found.set(key, lip = yield* lipBefore(c, drawn, s, t, out[i * 4 + 3]))
    lips.set(lip, k * 3)
  }

  return { count, positions, normals, data: out, lit, overWater: new Uint32Array(wetOnes), lips, waitingForRoots: roots === null }
}

/** The roof that stands lowest in the way of a light over (s, t) for an eye at the mouth, by its reflection in water at `level`. */
function* lipBefore(c: CavernPlacement, drawn: DrawnRock, s: number, t: number, level: number): Generator<undefined, [number, number, number], unknown> {
  const s0 = c.portal, t0 = centreline(c, s0), n = Math.ceil(Math.hypot(s - s0, t - t0))
  // The eye in the mirror is as far under the water as a driver's is over it.
  const eye = level - 1.5
  let steepest = Infinity, ls = s, lt = t, ly = 1e4
  for (let k = 1; k < n - 1; k++) {
    const a = k / n, ps = s0 + (s - s0) * a, pt = t0 + (t - t0) * a
    if (!(yield* drawn.over(ps, pt)).roofOver(ps, pt, level + 0.3, _roof)) continue
    const steep = (_roof.y - eye) / k
    if (steep < steepest) { steepest = steep; ls = ps; lt = pt; ly = _roof.y }
  }
  yield
  const { x, z } = toWorld(c, ls, lt, _w)
  return [x - c.centreX, ly, z - c.centreZ]
}

/**
 * The light the colony throws on its rock. Every triangle of the drawn rock within reach of a light is
 * taken as it is, cut finer where the light bends across it, and the light reaching each corner added
 * up. It is laid back over the rock in one layer (material.ts), so it follows the rock wherever it is
 * seen from.
 */
function* lightRock(c: CavernPlacement, drawn: DrawnRock, plan: readonly number[], lights: Float32Array, data: Float32Array): Generator<undefined, GlowWormColony['lit'], unknown> {
  // The lights by the square of roof they are in, and the tiles any of them reaches into.
  const cells = new Map<number, number[]>()
  const cellOf = (x: number, z: number): number => (Math.floor(x / GLOW_REACH) + 4096) * 8192 + Math.floor(z / GLOW_REACH) + 4096
  for (let i = 0; i < data.length / 4; i++) {
    const key = cellOf(lights[i * 3], lights[i * 3 + 2]), cell = cells.get(key)
    if (cell) cell.push(i)
    else cells.set(key, [i])
  }
  const tiles = new Set<RockTile>()
  for (let i = 0; i < plan.length; i += 2) {
    for (const ds of [-GLOW_REACH, GLOW_REACH]) for (const dt of [-GLOW_REACH, GLOW_REACH]) tiles.add(yield* drawn.over(plan[i] + ds, plan[i + 1] + dt))
    if (i % 512 === 510) yield
  }
  yield

  /** Light at a place on the rock, from every light near enough. */
  const glowAt = (x: number, y: number, z: number, nx: number, ny: number, nz: number): number => {
    let sum = 0
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) {
      for (const i of cells.get(cellOf(x + a * GLOW_REACH, z + b * GLOW_REACH)) ?? []) {
        const dx = lights[i * 3] - x, dy = lights[i * 3 + 1] - y, dz = lights[i * 3 + 2] - z
        const d2 = (dx * dx + dy * dy + dz * dz) / (GLOW_REACH * GLOW_REACH)
        if (d2 >= 1) continue
        // Rock that turns to face a light takes more of it, and the far side of a ridge none.
        const facing = Math.min(1, Math.max(0, 0.5 + 1.4 * (dx * nx + dy * ny + dz * nz) / (Math.sqrt(d2) * GLOW_REACH + 0.05)))
        // No light reaches the rock under a flooded cave's water.
        const level = data[i * 4 + 3], dry = level > NO_WATER / 2 ? ramp(level, level + 0.4, y) : 1
        sum += data[i * 4 + 1] * (1 - d2) * (1 - d2) * facing * dry
      }
    }
    return GLOW_MOST * (1 - Math.exp(-sum * GLOW_GAIN / GLOW_MOST))
  }

  const positions: number[] = [], glow: number[] = [], indices: number[] = []
  const w = { x: 0, z: 0 }
  for (const tile of tiles) {
    const p = tile.positions, n = tile.normals, ix = tile.indices
    // Corners and the middles of edges, each once: a middle belongs to both triangles on its edge.
    const known = new Map<number, number>()
    const strength: number[] = [], place: number[] = [], put: number[] = []
    const corner = (a: number, b: number): number => {
      const key = a < b ? a * 65536 + b : b * 65536 + a
      let v = known.get(key)
      if (v === undefined) {
        const s = tile.s0 + (p[a * 3] + p[b * 3]) / 2, y = tile.y0 + (p[a * 3 + 1] + p[b * 3 + 1]) / 2, t = tile.t0 + (p[a * 3 + 2] + p[b * 3 + 2]) / 2
        toWorld(c, s, t, w)
        const x = w.x - c.centreX, z = w.z - c.centreZ
        // The normal in the world: the plan's, turned as toWorld turns a step in it.
        let ns = n[a * 3] + n[b * 3], nu = n[a * 3 + 1] + n[b * 3 + 1], nt = n[a * 3 + 2] + n[b * 3 + 2]
        const l = Math.hypot(ns, nu, nt) || 1
        ns /= l; nu /= l; nt /= l
        v = strength.length
        strength.push(glowAt(x, y, z, ns * c.dirX - nt * c.dirZ, nu, ns * c.dirZ + nt * c.dirX))
        place.push(x, y, z)
        put.push(-1)
        known.set(key, v)
      }
      return v
    }
    const use = (v: number): number => {
      if (put[v] < 0) {
        put[v] = glow.length
        glow.push(strength[v])
        positions.push(place[v * 3], place[v * 3 + 1], place[v * 3 + 2])
      }
      return put[v]
    }
    /** Whether the light at the middle of an edge is not what its ends would make it. */
    const bent = (from: number, middle: number, to: number): boolean => Math.abs(strength[middle] - (strength[from] + strength[to]) / 2) > GLOW_BEND
    let since = 0
    for (let q = 0; q < ix.length; q += 3) {
      if (!tile.owns(q)) continue
      const a = ix[q], b = ix[q + 1], d = ix[q + 2]
      const A = corner(a, a), B = corner(b, b), D = corner(d, d), ab = corner(a, b), bd = corner(b, d), da = corner(d, a)
      // An edge is judged by itself, so the triangle on its other side cuts it the same way.
      const cuts = [bent(A, ab, B), bent(B, bd, D), bent(D, da, A)]
      let pieces: number[]
      if (cuts[0] && cuts[1] && cuts[2]) pieces = [A, ab, da, ab, B, bd, da, bd, D, ab, bd, da]
      else {
        // The outline as a fan, from the middle of a cut edge when there is one.
        const ring = [A, ...(cuts[0] ? [ab] : []), B, ...(cuts[1] ? [bd] : []), D, ...(cuts[2] ? [da] : [])]
        const from = Math.max(0, ring.indexOf(cuts[0] ? ab : cuts[1] ? bd : cuts[2] ? da : A))
        pieces = []
        for (let k = 1; k + 1 < ring.length; k++) pieces.push(ring[from], ring[(from + k) % ring.length], ring[(from + k + 1) % ring.length])
      }
      for (let k = 0; k < pieces.length; k += 3) {
        const [e, f, g] = [pieces[k], pieces[k + 1], pieces[k + 2]]
        if (Math.max(strength[e], strength[f], strength[g]) >= GLOW_LEAST) indices.push(use(e), use(f), use(g))
      }
      if (++since >= 24) { since = 0; yield }
    }
    yield
  }
  return { positions: new Float32Array(positions), glow: new Float32Array(glow), indices: new Uint32Array(indices) }
}

/** Plan a cavern's colony in one go (tests and tools). */
export function planGlowWorms(
  data: TerrainData,
  c: CavernPlacement,
  look: GlowWormPlanLook,
  waterAt?: (x: number, z: number) => number,
  roots?: readonly HangingRoot[],
): GlowWormColony | null {
  const steps = planGlowWormSteps(data, c, look, waterAt, roots)
  for (;;) {
    const r = steps.next()
    if (r.done) return r.value
  }
}
