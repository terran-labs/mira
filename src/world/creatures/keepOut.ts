/**
 * Ground the animals leave to the built world (#863, #1093): arrival pads, roads, bases and
 * monoliths. A family that plans far from the pad (the Ares animals, the obsidian country's) asks
 * this so its home and its routes never take a road or stand on a base. Pure in the world's data.
 */
import { wrapCoord, wrapDelta } from '../../../shared/wrap'
import type { TerrainData } from '../terrain/generate'

/** Metres a family keeps from the edge of each kind of built thing. */
export interface BuiltKeep { pad: number; road: number; base: number; monolith: number }

/**
 * Whether a disc is clear of everything built, by the distances in `keep`, plus whatever the
 * terrain itself reports (`extra`).
 */
export function builtKeepOut(data: TerrainData, keep: BuiltKeep, extra?: (x: number, z: number, radius: number) => boolean) {
  const size = data.size, wraps = size > 0 && Number.isFinite(size)
  const d2 = (ax: number, az: number, bx: number, bz: number) => {
    const dx = wraps ? wrapDelta(ax, bx, size) : bx - ax, dz = wraps ? wrapDelta(az, bz, size) : bz - az
    return dx * dx + dz * dz
  }
  const half = size * .5, last = data.resolution - 1
  const roadAt = (x: number, z: number) => {
    const wx = wraps ? wrapCoord(x, size) : x, wz = wraps ? wrapCoord(z, size) : z
    const ix = Math.max(0, Math.min(last, Math.round((wx + half) / data.cell)))
    const iz = Math.max(0, Math.min(last, Math.round((wz + half) / data.cell)))
    return data.roadDist[iz * data.resolution + ix]
  }
  return (x: number, z: number, radius: number): boolean => {
    for (const pad of data.layout.spawns) if (d2(x, z, pad.x, pad.z) < (keep.pad + radius) ** 2) return false
    if (roadAt(x, z) < keep.road + radius + data.cell) return false
    for (const base of data.spaceBases ?? []) if (d2(x, z, base.x, base.z) < (base.footprintRadius + keep.base + radius) ** 2) return false
    for (const built of data.architectures ?? []) if (d2(x, z, built.x, built.z) < (built.radius * built.scale + keep.monolith + radius) ** 2) return false
    return extra ? extra(x, z, radius) : true
  }
}
