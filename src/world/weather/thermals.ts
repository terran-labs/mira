import { localizedThermals, thermalRadius } from '../../../shared/params'
import { wrapDelta } from '../../../shared/wrap'
import type { LavaFeatures } from '../terrain/lava'
import type { TerrainData } from '../terrain/generate'
import type { Terrain } from '../Terrain'
import { seaLevel } from '../seaLevel'
import { isHotSpringExposed, resolveBiomeContext } from '../biomeCanon'
import type { Vec3Like } from './wind'

export interface ThermalColumn { x: number; y: number; z: number; radius: number; height: number; hotSpring?: boolean }

/**
 * Where a column over ground at height `ground` starts: the ground, or the resting surface of
 * the sea, a lake or lava standing over it. A thermal is rising air, so one over a sunken vent
 * begins where the air does. Rooted on the bed, its lift acted on vehicles
 * under water and its drawn strands (ThermalPlumes.ts) stood in the sea as pale bands tens of
 * metres tall, unfogged, sweeping across a submerged camera (issue 184).
 */
export function thermalFoot(terrain: Terrain, x: number, z: number, ground: number): number {
  const level = terrain.liquidLevelAt?.(x, z)
  return level !== undefined && Number.isFinite(level) ? Math.max(ground, level) : ground
}

export function buildThermals(terrain: Terrain, seed: number): ThermalColumn[] {
  const columns: ThermalColumn[] = []
  let state = seed | 0
  function random(): number {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0
    return state / 4294967296
  }
  function add(x: number, y: number, z: number, radius: number, hotSpring = false): void {
    const localized = localizedThermals.value > 0
    if (localized) radius = (20 + (radius - 48) / 3) * thermalRadius.value
    const wrap = terrain.wrapSize
    for (let i = 0; i < columns.length; i++) {
      const c = columns[i]
      const dx = wrap ? wrapDelta(c.x, x, wrap) : x - c.x
      const dz = wrap ? wrapDelta(c.z, z, wrap) : z - c.z
      const minR = radius + c.radius
      if (dx * dx + dz * dz < minR * minR) return
    }
    columns.push({ x, y, z, radius, hotSpring, height: localized ? 120 + 80 * random() : radius * (4 + random() * 2) })
  }
  const world = terrain as Terrain & { data?: Pick<TerrainData, 'settings' | 'layout'> & { lava: LavaFeatures } }
  const springCtx = world.data?.settings
    ? resolveBiomeContext({ settings: world.data.settings, layout: world.data.layout, sea: world.data.settings.dry > 0 ? -Infinity : seaLevel() })
    : null
  for (const pool of world.data?.lava.pools ?? []) {
    if (pool.hotSpring && (!springCtx || isHotSpringExposed(springCtx, pool))) add(pool.x, pool.surface, pool.z, 62, true)
  }
  for (const vent of terrain.vents?.() ?? []) {
    if (columns.length >= 12) break
    add(vent.x, thermalFoot(terrain, vent.x, vent.z, vent.y), vent.z, 48 + Math.min(24, vent.size))
  }
  return columns
}

const smooth = (x: number): number => {
  const t = Math.max(0, Math.min(1, x))
  return t * t * (3 - 2 * t)
}

export function hasThermalAt(columns: readonly ThermalColumn[], size: number | undefined, p: Vec3Like): boolean {
  const half = size ? size * 0.5 : 0
  const px = p.x, py = p.y, pz = p.z
  for (let i = 0; i < columns.length; i++) {
    const c = columns[i]
    const dy = py - c.y
    if (dy <= 0 || dy >= c.height) continue
    const r = c.radius
    let rawDx = px - c.x
    if (size && (rawDx > half || rawDx < -half)) rawDx = wrapDelta(c.x, px, size)
    if (rawDx >= r || rawDx <= -r) continue
    let rawDz = pz - c.z
    if (size && (rawDz > half || rawDz < -half)) rawDz = wrapDelta(c.z, pz, size)
    if (rawDz >= r || rawDz <= -r) continue
    if (rawDx * rawDx + rawDz * rawDz < r * r) return true
  }
  return false
}

export function addThermalWind(columns: readonly ThermalColumn[], size: number | undefined,
  p: Vec3Like, scale: number, out: Vec3Like): void {
  const half = size ? size * 0.5 : 0
  const px = p.x, py = p.y, pz = p.z
  for (let i = 0; i < columns.length; i++) {
    const c = columns[i]
    const dy = py - c.y
    if (dy <= 0 || dy >= c.height) continue
    const r = c.radius
    let rawDx = px - c.x
    if (size && (rawDx > half || rawDx < -half)) rawDx = wrapDelta(c.x, px, size)
    if (rawDx >= r || rawDx <= -r) continue
    let rawDz = pz - c.z
    if (size && (rawDz > half || rawDz < -half)) rawDz = wrapDelta(c.z, pz, size)
    if (rawDz >= r || rawDz <= -r) continue
    const dSq = rawDx * rawDx + rawDz * rawDz
    if (dSq >= r * r) continue
    const invR = 1 / r
    const r2 = dSq * invR * invR
    const h = dy / c.height
    const lift = scale * (c.hotSpring ? 1.65 : 1) * smooth(1 - r2) * smooth(dy * 0.1) * smooth((1 - h) * 3)
    const swirl = lift * 0.12 * invR
    out.y += lift
    out.x -= rawDz * swirl
    out.z += rawDx * swirl
  }
}

// Reduce gravity support over the last metre per second so crossing the cap is smooth.
export function thermalAcceleration(strength: number, cap: number, verticalSpeed: number, gravity: number): number {
  const error = cap - verticalSpeed
  const support = Math.min(1, Math.max(0, error))
  return strength * support * (gravity + 2 * Math.min(cap, Math.max(0, error)))
}

const plumeRadialCache = new Map<number, Float32Array>()
function plumeRadialTable(count: number): Float32Array {
  let tbl = plumeRadialCache.get(count)
  if (!tbl) {
    tbl = new Float32Array(count)
    for (let i = 0; i < count; i++) tbl[i] = Math.sqrt((i + 0.5) / count)
    plumeRadialCache.set(count, tbl)
  }
  return tbl
}

/**
 * Distribute what marks a thermal through the same volume sampled by the vehicle. In a
 * localized pocket each mote keeps its own distance from the axis and turns slowly round it as
 * it rises, about a third of a turn from foot to top: a buoyant draft, not a straight line.
 */
export function plumePosition(c: ThermalColumn, i: number, count: number, angle: number,
  phase: number, localized: boolean, out: Vec3Like): void {
  const radius = localized ? c.radius * (i >= 0 && i < count ? plumeRadialTable(count)[i] : Math.sqrt((i + 0.5) / count)) : 1 + i % 6
  const drift = Math.sin(angle + phase * 5) * phase
  const heading = localized ? angle + phase * 2.1 + drift * 0.15 : angle
  out.x = c.x + Math.cos(heading) * radius + (localized ? 0 : drift)
  out.y = c.y + phase * (localized ? c.height : 17)
  out.z = c.z + Math.sin(heading) * radius
}

/**
 * The sparkles that mark a localized thermal (issue 376). The owner, 6 December 2026: thermals
 * are to be subtle and elegant, "perhaps just like sparkles or shimmers, not like giant blobs in
 * the sky". Each mote is a speck a hand wide. Far off it is drawn no smaller than a few pixels
 * and dimmed to match, and close to it is held to a fleck, so a column is a faint shimmer from
 * anywhere and never a patch of sky.
 */
export const SPARKLE = {
  /** Motes in one column. */
  count: 72,
  /** A mote's width, metres: the smallest, and how much more the largest has. */
  size: 0.16, vary: 0.14,
  /**
   * The narrowest and the widest a mote is ever drawn, as shares of its distance from the eye:
   * a few pixels far off, so it does not flicker out between them, and no more than a fleck
   * when it drifts past the camera.
   */
  pixel: 0.008, near: 0.02,
  /** How much brighter than the sky's own white a glint is: it is a point of light, in a scene that is tone mapped. */
  gain: 20,
  /** Light a mote keeps between glints, as a share of a glint's. */
  rest: 0.25,
} as const

/** A repeatable 0..1 number for mote `i`, different for each `salt`. */
const moteHash = (i: number, salt: number): number => { const v = Math.sin(i * 12.9898 + salt * 78.233) * 43758.5453; return v - Math.floor(v) }
const SPARKLE_BASE_WIDTH = Float64Array.from({ length: SPARKLE.count }, (_, i) => SPARKLE.size + SPARKLE.vary * moteHash(i, 1))
const SPARKLE_TURN_RATE = Float64Array.from({ length: SPARKLE.count }, (_, i) => 1.9 + 1.8 * moteHash(i, 2))
const SPARKLE_GLINT_RANGE = 1 - SPARKLE.rest

/** How wide mote `i` is, metres. `scale` is the size slider. */
export function sparkleWidth(i: number, scale: number): number {
  const base = i >= 0 && i < SPARKLE.count && (i | 0) === i ? SPARKLE_BASE_WIDTH[i] : SPARKLE.size + SPARKLE.vary * moteHash(i, 1)
  return base * scale
}

/** How wide mote `i` is drawn, metres, `distance` metres from the eye. */
export function sparkleSize(i: number, distance: number, scale: number): number {
  return Math.min(Math.max(sparkleWidth(i, scale), distance * SPARKLE.pixel), distance * Math.max(SPARKLE.near * scale, SPARKLE.pixel))
}

/**
 * How bright mote `i` is, 0 to 1, at `time` seconds and `phase` (0 as it leaves the foot of the
 * column, 1 at its top). It fades in from nothing and out to nothing, and between a low resting
 * light it glints briefly, each mote on its own beat, as a speck turning in sunlight does.
 */
export function sparkleLight(i: number, time: number, phase: number): number {
  const envelope = Math.sin(Math.PI * Math.min(1, Math.max(0, phase)))
  const rate = i >= 0 && i < SPARKLE.count && (i | 0) === i ? SPARKLE_TURN_RATE[i] : 1.9 + 1.8 * moteHash(i, 2)
  const turn = Math.max(0, Math.sin(time * rate + i * 1.3))
  const t2 = turn * turn
  return envelope * (SPARKLE.rest + SPARKLE_GLINT_RANGE * t2 * t2)
}

const cache = new WeakMap<Terrain, { seed: number; radiusScale: number; columns: ThermalColumn[] }>()
export function thermalColumns(terrain: Terrain, seed: number): readonly ThermalColumn[] {
  let entry = cache.get(terrain)
  if (!entry) {
    entry = { seed: NaN, radiusScale: NaN, columns: [] }
    cache.set(terrain, entry)
    terrain.onRegenerate?.(() => { entry!.seed = NaN })
  }
  const radiusScale = localizedThermals.value ? thermalRadius.value : 0
  if (entry.seed !== seed || entry.radiusScale !== radiusScale) {
    entry.columns = buildThermals(terrain, seed)
    entry.radiusScale = radiusScale
    entry.seed = seed
  }
  return entry.columns
}
