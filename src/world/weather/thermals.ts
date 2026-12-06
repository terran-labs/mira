import { localizedThermals, thermalRadius } from '../../../shared/params'
import { wrapDelta } from '../../../shared/wrap'
import type { LavaFeatures } from '../terrain/lava'
import type { Terrain } from '../Terrain'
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
    if (columns.some(c => {
      const dx = terrain.wrapSize ? wrapDelta(c.x, x, terrain.wrapSize) : x - c.x
      const dz = terrain.wrapSize ? wrapDelta(c.z, z, terrain.wrapSize) : z - c.z
      const minR = radius + c.radius
      return dx * dx + dz * dz < minR * minR
    })) return
    columns.push({ x, y, z, radius, hotSpring, height: localized ? 120 + 80 * random() : radius * (4 + random() * 2) })
  }
  const world = terrain as Terrain & { data?: { lava: LavaFeatures } }
  for (const pool of world.data?.lava.pools ?? []) {
    if (pool.hotSpring) add(pool.x, pool.surface, pool.z, 62, true)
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
  for (let i = 0; i < columns.length; i++) {
    const c = columns[i]
    const dy = p.y - c.y
    if (dy <= 0 || dy >= c.height) continue
    const r = c.radius
    const rawDx = size ? wrapDelta(c.x, p.x, size) : p.x - c.x
    if (rawDx >= r || rawDx <= -r) continue
    const rawDz = size ? wrapDelta(c.z, p.z, size) : p.z - c.z
    if (rawDx * rawDx + rawDz * rawDz < r * r) return true
  }
  return false
}

export function addThermalWind(columns: readonly ThermalColumn[], size: number | undefined,
  p: Vec3Like, scale: number, out: Vec3Like): void {
  for (let i = 0; i < columns.length; i++) {
    const c = columns[i]
    const dy = p.y - c.y
    if (dy <= 0 || dy >= c.height) continue
    const r = c.radius
    const rawDx = size ? wrapDelta(c.x, p.x, size) : p.x - c.x
    if (rawDx >= r || rawDx <= -r) continue
    const rawDz = size ? wrapDelta(c.z, p.z, size) : p.z - c.z
    if (rawDx * rawDx + rawDz * rawDz >= r * r) continue
    const invR = 1 / r
    const dx = rawDx * invR
    const dz = rawDz * invR
    const r2 = dx * dx + dz * dz
    const h = dy / c.height
    const lift = scale * (c.hotSpring ? 1.65 : 1) * smooth(1 - r2) * smooth(dy * 0.1) * smooth((1 - h) * 3)
    out.y += lift
    out.x -= dz * lift * 0.12
    out.z += dx * lift * 0.12
  }
}

// Reduce gravity support over the last metre per second so crossing the cap is smooth.
export function thermalAcceleration(strength: number, cap: number, verticalSpeed: number, gravity: number): number {
  const error = cap - verticalSpeed
  const support = Math.min(1, Math.max(0, error))
  return strength * support * (gravity + 2 * Math.min(cap, Math.max(0, error)))
}

/** Distribute rising wisps through the same volume sampled by the vehicle. */
export function plumePosition(c: ThermalColumn, i: number, count: number, angle: number,
  phase: number, localized: boolean, out: Vec3Like): void {
  const radius = localized ? c.radius * Math.sqrt((i + 0.5) / count) : 1 + i % 6
  const drift = Math.sin(angle + phase * 5) * phase
  const heading = localized ? angle + drift * 0.15 : angle
  out.x = c.x + Math.cos(heading) * radius + (localized ? 0 : drift)
  out.y = c.y + phase * (localized ? c.height : 17)
  out.z = c.z + Math.sin(heading) * radius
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
