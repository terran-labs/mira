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
    if (columns.some(c => {
      const dx = terrain.wrapSize ? wrapDelta(c.x, x, terrain.wrapSize) : x - c.x
      const dz = terrain.wrapSize ? wrapDelta(c.z, z, terrain.wrapSize) : z - c.z
      return Math.hypot(dx, dz) < radius + c.radius
    })) return
    columns.push({ x, y, z, radius, hotSpring, height: radius * (4 + random() * 2) })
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

export function addThermalWind(columns: readonly ThermalColumn[], size: number | undefined,
  p: Vec3Like, scale: number, out: Vec3Like): void {
  for (const c of columns) {
    const h = (p.y - c.y) / c.height
    if (h <= 0 || h >= 1) continue
    const dx = (size ? wrapDelta(c.x, p.x, size) : p.x - c.x) / c.radius
    const dz = (size ? wrapDelta(c.z, p.z, size) : p.z - c.z) / c.radius
    const lift = scale * (c.hotSpring ? 1.65 : 1) * smooth(1 - dx * dx - dz * dz) * smooth((p.y - c.y) / 10) * smooth((1 - h) * 3)
    out.y += lift
    out.x -= dz * lift * 0.12
    out.z += dx * lift * 0.12
  }
}

const cache = new WeakMap<Terrain, { seed: number; columns: ThermalColumn[] }>()
export function thermalColumns(terrain: Terrain, seed: number): readonly ThermalColumn[] {
  let entry = cache.get(terrain)
  if (!entry) {
    entry = { seed: NaN, columns: [] }
    cache.set(terrain, entry)
    terrain.onRegenerate?.(() => { entry!.seed = NaN })
  }
  if (entry.seed !== seed) {
    entry.columns = buildThermals(terrain, seed)
    entry.seed = seed
  }
  return entry.columns
}
