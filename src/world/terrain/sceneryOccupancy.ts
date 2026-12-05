import { wrapDelta } from '../../../shared/wrap'

import { SPAWN_BLEND_RADIUS, type TerrainData } from './generate'
import { ROAD_FLAT_HALF } from './roadConstants'

export interface Footprint {
  x: number
  z: number
  radius: number
  clearance: number
  category: string
}

/** Buckets contain every disc touching their area, including its clearance. */
export class SceneryOccupancy<T extends Footprint = Footprint> {
  private readonly cells: number
  private readonly buckets = new Map<number, T[]>()
  constructor(readonly worldSize: number, private readonly terrain?: TerrainData) {
    this.cells = Math.max(1, Math.floor(worldSize / 32))
  }

  private *keys(x: number, z: number, reach: number) {
    const cell = this.worldSize / this.cells
    const index = (i: number) => ((i % this.cells) + this.cells) % this.cells
    const left = Math.floor((x - reach) / cell)
    const top = Math.floor((z - reach) / cell)
    const right = Math.min(left + this.cells - 1, Math.floor((x + reach) / cell))
    const bottom = Math.min(top + this.cells - 1, Math.floor((z + reach) / cell))
    for (let j = top; j <= bottom; j++)
      for (let i = left; i <= right; i++) yield index(j) * this.cells + index(i)
  }

  /** Every registered disc touching the query's cell. Callers narrow against the actual shape. */
  candidates(x: number, z: number): readonly T[] {
    const cell = this.worldSize / this.cells
    const index = (v: number) => ((Math.floor(v / cell) % this.cells) + this.cells) % this.cells
    return this.buckets.get(index(z) * this.cells + index(x)) ?? []
  }

  register(f: T): void {
    for (const key of this.keys(f.x, f.z, f.radius + f.clearance)) {
      const bucket = this.buckets.get(key)
      if (bucket) bucket.push(f)
      else this.buckets.set(key, [f])
    }
  }

  overlaps(x: number, z: number, radius: number, clearance = 0): boolean {
    if (this.terrain) {
      const { resolution, cell, size, roadDist } = this.terrain
      const index = (v: number) => Math.min(resolution - 1, Math.max(0, Math.round((wrapDelta(0, v, size) + size / 2) / cell)))
      if (roadDist[index(z) * resolution + index(x)] < ROAD_FLAT_HALF + radius + clearance) return true
    }
    for (const key of this.keys(x, z, radius + clearance)) {
      for (const f of this.buckets.get(key) ?? []) {
        const dx = wrapDelta(x, f.x, this.worldSize)
        const dz = wrapDelta(z, f.z, this.worldSize)
        const reach = radius + f.radius + Math.max(clearance, f.clearance)
        if (dx * dx + dz * dz < reach * reach) return true
      }
    }
    return false
  }
}

/** Permanent structures reserve first, independently of visual system rebuild order. */
export function structuralOccupancy(data: TerrainData, wrecks: readonly { x: number; z: number; radius: number }[] = []): SceneryOccupancy {
  const occupancy = new SceneryOccupancy(data.size, data)
  const reserve = (site: { x: number; z: number }, radius: number, category: string, clearance = 0) =>
    occupancy.register({ x: site.x, z: site.z, radius, category, clearance })
  if (data.monument) reserve(data.monument, data.monument.radius, 'monument', 4)
  for (const pad of data.layout.spawns) reserve(pad, SPAWN_BLEND_RADIUS, 'pad')
  for (const arch of data.arches ?? []) reserve(arch, arch.halfSpan + 2 * arch.pierRadius, 'arch')
  for (const structure of data.architectures ?? []) reserve(structure, structure.radius * structure.scale, 'architecture')
  for (const wreck of wrecks) reserve(wreck, wreck.radius, 'wreck', 2)
  return occupancy
}
