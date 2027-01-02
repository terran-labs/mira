import { onGraniteShelf, type ShelfMaskWorld } from './alpineGeo/shelfKeepOut'
import { wrapDelta } from '../../../shared/wrap'
import { archClearingDiscs } from '../arch/archClearing'

import { SPAWN_BLEND_RADIUS, type TerrainData } from './generate'
import { sillSites } from './obsidianBlades/obstacles'
import { length2D } from './noise'
import { ROAD_FLAT_HALF } from './roadConstants'
import { LOOK_SWAMP } from './routeSurface'
import { KIND_DESERT } from './settings'
import { underInsetRoof } from './terrainInsets'
import { spaceBaseDiscs } from '../architecture/baseFootprint'
import type { ArchitectureKind } from './architectureLayout'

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
  private readonly terrainHalf: number
  private readonly terrainInvCell: number
  private readonly terrainRes: number
  private readonly terrainSize: number
  private readonly terrainRoadDist: Float32Array | undefined
  private count = 0
  /** The world whose insets' roofs keep scenery out (#762), set by reserveInsets. */
  private insets: TerrainData | null = null
  constructor(readonly worldSize: number, terrain?: TerrainData) {
    this.cells = Math.max(1, Math.floor(worldSize / 32))
    this.cellSize = worldSize / this.cells
    this.invCellSize = 1 / this.cellSize
    this.halfWorld = worldSize * 0.5
    this.buckets = new Array<T[] | undefined>(this.cells * this.cells)
    if (terrain) {
      this.terrainHalf = terrain.size * 0.5
      this.terrainInvCell = 1 / terrain.cell
      this.terrainRes = terrain.resolution
      this.terrainSize = terrain.size
      this.terrainRoadDist = terrain.roadDist
      if (terrain.graniteShelfClear) this.shelfWorld = terrain
    } else {
      this.terrainHalf = 0
      this.terrainInvCell = 0
      this.terrainRes = 0
      this.terrainSize = 0
      this.terrainRoadDist = undefined
    }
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
    const buckets = this.buckets
    let startBi = left % n; if (startBi < 0) startBi += n
    let bj = top % n; if (bj < 0) bj += n
    for (let j = top; j <= bottom; j++) {
      const row = bj * n
      let bi = startBi
      for (let i = left; i <= right; i++) {
        const key = row + bi
        const bucket = buckets[key]
        if (bucket) bucket.push(f)
        else buckets[key] = [f]
        if (++bi === n) bi = 0
      }
      if (++bj === n) bj = 0
    }
  }

  /** Keep every query clear of ground with an inset's rock over it (terrainInsets.ts): nothing grows under a roof. */
  reserveInsets(data: TerrainData): void {
    this.insets = data
  }
  /** The world whose granite shelves keep scenery out (#820), set from the terrain at construction. */
  private shelfWorld: ShelfMaskWorld | undefined

  overlaps(x: number, z: number, radius: number, clearance = 0, avoidRoads = true): boolean {
    const roadDist = avoidRoads && this.terrainRoadDist
    if (roadDist) {
      const half = this.terrainHalf
      const size = this.terrainSize
      const invCell = this.terrainInvCell
      const resolution = this.terrainRes
      const wx = x >= -half && x < half ? x : wrapDelta(0, x, size)
      const wz = z >= -half && z < half ? z : wrapDelta(0, z, size)
      let ix = Math.round((wx + half) * invCell)
      let iz = Math.round((wz + half) * invCell)
      if (ix < 0) ix = 0; else if (ix >= resolution) ix = resolution - 1
      if (iz < 0) iz = 0; else if (iz >= resolution) iz = resolution - 1
      if (roadDist[iz * resolution + ix] < ROAD_FLAT_HALF + radius + clearance) return true
    }
    // Granite shelves and their approaches stay open (#820); no mask, no change.
    if (this.shelfWorld && onGraniteShelf(this.shelfWorld, x, z, radius + clearance)) return true
    if (this.insets && underInsetRoof(this.insets, x, z, radius + clearance)) return true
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
        const reach = radius + f.radius + (clearance > f.clearance ? clearance : f.clearance)
        let dx = x - f.x
        if (dx > halfWorld) { dx -= worldSize; if (dx > halfWorld) dx = wrapDelta(x, f.x, worldSize) }
        else if (dx < -halfWorld) { dx += worldSize; if (dx < -halfWorld) dx = wrapDelta(x, f.x, worldSize) }
        if (dx >= reach || dx <= -reach) continue
        let dz = z - f.z
        if (dz > halfWorld) { dz -= worldSize; if (dz > halfWorld) dz = wrapDelta(z, f.z, worldSize) }
        else if (dz < -halfWorld) { dz += worldSize; if (dz < -halfWorld) dz = wrapDelta(z, f.z, worldSize) }
        if (dz >= reach || dz <= -reach) continue
        if (dx * dx + dz * dz < reach * reach) return true
      }
      return false
    }
    let startBi = left % n; if (startBi < 0) startBi += n
    let bj = top % n; if (bj < 0) bj += n
    for (let j = top; j <= bottom; j++) {
      const row = bj * n
      let bi = startBi
      for (let i = left; i <= right; i++) {
        const bucket = buckets[row + bi]
        if (bucket) {
          for (let k = 0; k < bucket.length; k++) {
            const f = bucket[k]
            const reach = radius + f.radius + (clearance > f.clearance ? clearance : f.clearance)
            let dx = x - f.x
            if (dx > halfWorld) { dx -= worldSize; if (dx > halfWorld) dx = wrapDelta(x, f.x, worldSize) }
            else if (dx < -halfWorld) { dx += worldSize; if (dx < -halfWorld) dx = wrapDelta(x, f.x, worldSize) }
            if (dx >= reach || dx <= -reach) continue
            let dz = z - f.z
            if (dz > halfWorld) { dz -= worldSize; if (dz > halfWorld) dz = wrapDelta(z, f.z, worldSize) }
            else if (dz < -halfWorld) { dz += worldSize; if (dz < -halfWorld) dz = wrapDelta(z, f.z, worldSize) }
            if (dz >= reach || dz <= -reach) continue
            if (dx * dx + dz * dz < reach * reach) return true
          }
        }
        if (++bi === n) bi = 0
      }
      if (++bj === n) bj = 0
    }
    return false
  }
}

/** Surveyed distances from the ramp centre, until the shared launch survey replaces them. */
const BOTH_WAYS = { back: 78, ahead: 78, halfWidth: 7 }
export const MIRE_LANES: Partial<Record<ArchitectureKind, typeof BOTH_WAYS>> = {
  'launch-ramp': { back: 70, ahead: 100, halfWidth: 6 },
  'spine-ramp': BOTH_WAYS,
  'split-kickers': BOTH_WAYS,
}

/** The forest pass precedes mireCourse. Use the same world check here so it also sees the lanes. */
export function reserveMireRampLanes(data: TerrainData, occupancy: SceneryOccupancy) {
  if (!data.architectures?.length || data.settings?.kind !== KIND_DESERT || data.settings.look !== LOOK_SWAMP) return
  for (const ramp of data.architectures) {
    const lane = MIRE_LANES[ramp.kind]
    if (!lane) continue
    const { back, ahead, halfWidth } = lane
    // Cover even the corners halfway between two discs, including at the wrap.
    const steps = Math.floor((back + ahead) / 6) + 1
    const step = (back + ahead) / steps, radius = length2D(halfWidth, step / 2)
    for (let i = 0; i <= steps; i++) {
      const along = i * step - back
      occupancy.register({
        x: ramp.x + ramp.dirX * along, z: ramp.z + ramp.dirZ * along,
        radius, category: 'ramp lane', clearance: 0,
      })
    }
  }
}

/** Permanent structures reserve first, independently of visual system rebuild order. `pad` is how much ground round each arrival pad they take. */
export function structuralOccupancy(data: TerrainData, wrecks: readonly { x: number; z: number; radius: number }[] = [],
  pad: number = SPAWN_BLEND_RADIUS, lanes: 'reserve' | 'defer' = 'reserve'): SceneryOccupancy {
  const occupancy = new SceneryOccupancy(data.size, data)
  const reserve = (site: { x: number; z: number }, radius: number, category: string, clearance = 0) =>
    occupancy.register({ x: site.x, z: site.z, radius, category, clearance })
  if (data.monument) reserve(data.monument, data.monument.radius, 'monument', 4)
  for (const spawn of data.layout.spawns) reserve(spawn, pad, 'pad')
  for (const cluster of data.bladeClusters ?? []) reserve(cluster, cluster.radius, 'obsidian')
  // The whole turn, including the floor and the two escape lanes, is drivable.
  if (data.mireCourse) {
    for (const t of data.mireCourse.tracks) {
      reserve(t, t.radius + 34, 'raceway')
      for (const sign of [-1, 1]) {
        const x = t.x + sign * t.dx * t.straight / 2, z = t.z + sign * t.dz * t.straight / 2
        reserve({ x, z }, t.radius + 40, 'raceway')
        if (t.straight) for (const along of [30, 54, 78]) {
          reserve({
            x: x + sign * (along * t.dx - (t.radius + 24) * t.dz),
            z: z + sign * (along * t.dz + (t.radius + 24) * t.dx),
          }, 21, 'takeoff')
        }
      }
    }
    // Leave a run up, a landing and a dry bypass even for the last slab in a row.
    for (const s of data.mireCourse.slabs) {
      if (s.standing) {
        reserve(s, 12, 'shale')
        continue
      }
      for (let a = -36; a <= 36; a += 18) {
        reserve({ x: s.x + s.dx * a, z: s.z + s.dz * a }, 19, 'shale')
      }
    }
  }
  for (const sill of sillSites(data.lava?.rivers)) reserve(sill, sill.radius, 'obsidian')
  // The ground beneath the decks is flat enough to grow trees. Leave both
  // the deck and the run onto its toe open, including the outer corners.
  for (const s of data.fireShelves ?? []) {
    const dx = s.dirX, dz = s.dirZ
    const step = s.length / 2
    const radius = length2D(s.width / 2 + 6, step / 2)
    for (let i = 0; i < 3; i++) {
      const d = (i + .5) * step
      reserve({ x: s.x - d * dx, z: s.z - d * dz }, radius, 'obsidian')
    }
  }
  for (const arch of data.arches ?? []) reserve(arch, arch.halfSpan + 2 * arch.pierRadius, 'arch')
  for (const structure of data.architectures ?? []) reserve(structure, structure.radius * structure.scale, 'architecture')
  if (lanes === 'reserve') reserveMireRampLanes(data, occupancy)
  for (const base of data.spaceBases ?? []) {
    // Only the ground the base stands on, so scenery returns between its roads and domes (#542).
    for (const d of spaceBaseDiscs(base)) reserve(d, d.r, 'spaceBase', 6)
    if (base.featured) reserve(base.featured, 36, 'spaceBase')
  }
  for (const wreck of wrecks) reserve(wreck, wreck.radius, 'wreck', 2)
  // The world arch (#993): its plinth and the corridor driven through it. Absent while `world.arch` is off.
  if (data.worldArch) for (const disc of archClearingDiscs(data.worldArch)) reserve(disc, disc.radius, 'worldArch', 2)
  occupancy.reserveInsets(data)
  return occupancy
}
