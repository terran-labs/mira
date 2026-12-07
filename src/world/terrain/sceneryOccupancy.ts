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

const EMPTY: readonly never[] = []

/** Buckets contain every disc touching their area, including its clearance. */
export class SceneryOccupancy<T extends Footprint = Footprint> {
  private readonly cells: number
  private readonly cellSize: number
  private readonly invCellSize: number
  private readonly halfWorld: number
  private readonly buckets: (T[] | undefined)[]
  private count = 0
  constructor(readonly worldSize: number, private readonly terrain?: TerrainData) {
    this.cells = Math.max(1, Math.floor(worldSize / 32))
    this.cellSize = worldSize / this.cells
    this.invCellSize = 1 / this.cellSize
    this.halfWorld = worldSize * 0.5
    this.buckets = new Array<T[] | undefined>(this.cells * this.cells)
  }

  /** Every registered disc touching the query's cell. Callers narrow against the actual shape. */
  candidates(x: number, z: number): readonly T[] {
    if (this.count === 0) return EMPTY
    const n = this.cells
    const inv = this.invCellSize
    let ix = Math.floor(x * inv) % n
    if (ix < 0) ix += n
    let iz = Math.floor(z * inv) % n
    if (iz < 0) iz += n
    return this.buckets[iz * n + ix] ?? EMPTY
  }

  register(f: T): void {
    const n = this.cells
    const inv = this.invCellSize
    const reach = f.radius + f.clearance
    const left = Math.floor((f.x - reach) * inv)
    const top = Math.floor((f.z - reach) * inv)
    const right = Math.min(left + n - 1, Math.floor((f.x + reach) * inv))
    const bottom = Math.min(top + n - 1, Math.floor((f.z + reach) * inv))
    this.count++
    for (let j = top; j <= bottom; j++) {
      const row = (((j % n) + n) % n) * n
      for (let i = left; i <= right; i++) {
        const key = row + (((i % n) + n) % n)
        const bucket = this.buckets[key]
        if (bucket) bucket.push(f)
        else this.buckets[key] = [f]
      }
    }
  }

  overlaps(x: number, z: number, radius: number, clearance = 0): boolean {
    if (this.terrain) {
      const { resolution, cell, size, roadDist } = this.terrain
      const half = size * 0.5
      const invCell = 1 / cell
      const wx = x >= -half && x < half ? x : wrapDelta(0, x, size)
      const wz = z >= -half && z < half ? z : wrapDelta(0, z, size)
      let ix = Math.round((wx + half) * invCell)
      let iz = Math.round((wz + half) * invCell)
      if (ix < 0) ix = 0; else if (ix >= resolution) ix = resolution - 1
      if (iz < 0) iz = 0; else if (iz >= resolution) iz = resolution - 1
      if (roadDist[iz * resolution + ix] < ROAD_FLAT_HALF + radius + clearance) return true
    }
    if (this.count === 0) return false
    const n = this.cells
    const inv = this.invCellSize
    const reachQ = radius + clearance
    const left = Math.floor((x - reachQ) * inv)
    const top = Math.floor((z - reachQ) * inv)
    const right = Math.min(left + n - 1, Math.floor((x + reachQ) * inv))
    const bottom = Math.min(top + n - 1, Math.floor((z + reachQ) * inv))
    const worldSize = this.worldSize
    const halfWorld = this.halfWorld
    const buckets = this.buckets
    if (left === right && top === bottom) {
      let bi = left % n; if (bi < 0) bi += n
      let bj = top % n; if (bj < 0) bj += n
      const bucket = buckets[bj * n + bi]
      if (!bucket) return false
      for (let k = 0; k < bucket.length; k++) {
        const f = bucket[k]
        let dx = x - f.x
        if (dx > halfWorld) { dx -= worldSize; if (dx > halfWorld) dx = wrapDelta(x, f.x, worldSize) }
        else if (dx < -halfWorld) { dx += worldSize; if (dx < -halfWorld) dx = wrapDelta(x, f.x, worldSize) }
        let dz = z - f.z
        if (dz > halfWorld) { dz -= worldSize; if (dz > halfWorld) dz = wrapDelta(z, f.z, worldSize) }
        else if (dz < -halfWorld) { dz += worldSize; if (dz < -halfWorld) dz = wrapDelta(z, f.z, worldSize) }
        const reach = radius + f.radius + (clearance > f.clearance ? clearance : f.clearance)
        if (dx * dx + dz * dz < reach * reach) return true
      }
      return false
    }
    for (let j = top; j <= bottom; j++) {
      let bj = j % n; if (bj < 0) bj += n
      const row = bj * n
      for (let i = left; i <= right; i++) {
        let bi = i % n; if (bi < 0) bi += n
        const bucket = buckets[row + bi]
        if (!bucket) continue
        for (let k = 0; k < bucket.length; k++) {
          const f = bucket[k]
          let dx = x - f.x
          if (dx > halfWorld) { dx -= worldSize; if (dx > halfWorld) dx = wrapDelta(x, f.x, worldSize) }
          else if (dx < -halfWorld) { dx += worldSize; if (dx < -halfWorld) dx = wrapDelta(x, f.x, worldSize) }
          let dz = z - f.z
          if (dz > halfWorld) { dz -= worldSize; if (dz > halfWorld) dz = wrapDelta(z, f.z, worldSize) }
          else if (dz < -halfWorld) { dz += worldSize; if (dz < -halfWorld) dz = wrapDelta(z, f.z, worldSize) }
          const reach = radius + f.radius + (clearance > f.clearance ? clearance : f.clearance)
          if (dx * dx + dz * dz < reach * reach) return true
        }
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
