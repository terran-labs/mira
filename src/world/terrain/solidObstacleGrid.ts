import { wrapDelta } from '../../../shared/wrap'
import type { TerrainStaticObstacle } from '../Terrain'
import { SPECIES, TREE_STRIDE } from './forest'
import type { TerrainData } from './generate'
import { hash2 } from './noise'
import { LOG_HEADINGS, REDWOOD_LOG, REDWOOD_STUMP, logHeading } from './forestKinds'
import { SceneryCatalog } from './sceneryCatalog'

const STEMS: Readonly<Record<number, { height: number; radius: number; tip: number; lean: number }>> = {
  [SPECIES.conifer]: SceneryCatalog.conifer.stem,
  [SPECIES.alpineFir]: SceneryCatalog.alpineFir.stem,
  [SPECIES.alpineHemlock]: SceneryCatalog.alpineHemlock.stem,
  [SPECIES.alpineKrum]: SceneryCatalog.alpineKrum.stem,
  [SPECIES.broadleaf]: SceneryCatalog.broadleaf.stem,
  [SPECIES.cactus]: SceneryCatalog.cactus.stem,
  [SPECIES.palm]: SceneryCatalog.palm.stem,
  [SPECIES.snag]: SceneryCatalog.snag.stem,
  [SPECIES.redwood]: SceneryCatalog.redwood.stem,
  [SPECIES.redwoodYoung]: SceneryCatalog.redwoodYoung.stem,
  [SPECIES.alpinePine]: SceneryCatalog.alpinePine.stem,
  [SPECIES.aspen]: SceneryCatalog.aspen.stem,
  [SPECIES.cottonwood]: SceneryCatalog.cottonwood.stem,
  [SPECIES.willow]: SceneryCatalog.willow.stem,
}

const INV_255 = 1 / 255
/** A fallen log for steering, at scale 1: circles along its axis as [metres from its middle, radius], the root plate first. */
const LOG_CIRCLES: readonly (readonly [number, number])[] = [
  [REDWOOD_LOG.rootAt, REDWOOD_LOG.rootRadius], [-4.5, 1.6], [-1.5, 1.6], [1.5, 1.6], [4.5, 1.6], [7, 1.6],
]

/**
 * Ground-level solid collision radius for a planted tree stem, matching `trees.ts`
 * `treeContact` and capsule collider girth rules. Returns 0 for non-solid shrubs,
 * crystals, and springy small cacti so bots drive right through soft flora.
 */
export function solidTreeStemRadius(species: number, scale: number, hash: number, springs: boolean): number {
  if (springs && (species === SPECIES.bush || (species === SPECIES.cactus && scale < 1))) return 0
  const stem = STEMS[species]
  if (!stem) return 0
  const girth = scale * (0.85 + 0.3 * (((hash >>> 8) & 255) * INV_255))
  // A giant redwood is as wide as the foot round its flare (trees.ts plants that cylinder too).
  if (species === SPECIES.redwood) return SceneryCatalog.redwood.foot.radius * girth
  const leanExtra = stem.lean > 0 ? Math.min(0.45, stem.lean * 0.25 * girth) : 0
  return Math.max(0.25, stem.radius * girth + leanExtra)
}

/**
 * Zero-allocation O(1) spatial hash grid of solid ground obstacles (colliding tree trunks
 * and optional small/medium solid boulders/rocks). Stored in flat CSR typed arrays so per-frame
 * bot queries allocate zero objects and stay cache-local across world wrap seams.
 */
export class SolidObstacleGrid {
  readonly count: number
  private readonly cells: number
  private readonly invCellSize: number
  private readonly halfWorld: number
  private readonly maxRadius: number
  private readonly xs: Float32Array
  private readonly zs: Float32Array
  private readonly radii: Float32Array
  private readonly bucketOffsets: Int32Array
  private readonly bucketIndices: Int32Array

  constructor(
    readonly worldSize: number,
    xs: Float32Array,
    zs: Float32Array,
    radii: Float32Array,
    count: number,
  ) {
    this.count = count
    this.xs = xs
    this.zs = zs
    this.radii = radii
    this.halfWorld = worldSize * 0.5
    // ~16 m grid cells keep local 12-20 m steering queries to 1-9 cells with 0-3 entries each.
    const cells = Math.max(1, Math.round(worldSize / 16))
    this.cells = cells
    this.invCellSize = cells / worldSize
    const totalCells = cells * cells
    const counts = new Int32Array(totalCells)
    let maxR = 0
    for (let i = 0; i < count; i++) {
      const r = radii[i]
      if (r > maxR) maxR = r
      let ix = Math.floor((xs[i] + this.halfWorld) * this.invCellSize) % cells
      if (ix < 0) ix += cells
      let iz = Math.floor((zs[i] + this.halfWorld) * this.invCellSize) % cells
      if (iz < 0) iz += cells
      counts[iz * cells + ix]++
    }
    this.maxRadius = maxR
    const offsets = new Int32Array(totalCells + 1)
    for (let c = 0; c < totalCells; c++) offsets[c + 1] = offsets[c] + counts[c]
    const indices = new Int32Array(count)
    const cursor = offsets.slice(0, totalCells)
    for (let i = 0; i < count; i++) {
      let ix = Math.floor((xs[i] + this.halfWorld) * this.invCellSize) % cells
      if (ix < 0) ix += cells
      let iz = Math.floor((zs[i] + this.halfWorld) * this.invCellSize) % cells
      if (iz < 0) iz += cells
      const cell = iz * cells + ix
      indices[cursor[cell]++] = i
    }
    this.bucketOffsets = offsets
    this.bucketIndices = indices
  }

  /**
   * Invoke `visit(ox, oz, radius)` for every solid obstacle within `queryRadius + radius`
   * of `(x, z)`, passing the obstacle's nearest wrapped image `(ox, oz)`. Zero allocations.
   */
  forEachNear(
    x: number,
    z: number,
    queryRadius: number,
    visit: (ox: number, oz: number, radius: number) => void,
  ): void {
    if (this.count === 0) return
    const cells = this.cells
    const inv = this.invCellSize
    const half = this.halfWorld
    const size = this.worldSize
    const pad = queryRadius + this.maxRadius
    let minIx = Math.floor((x - pad + half) * inv)
    let maxIx = Math.floor((x + pad + half) * inv)
    let minIz = Math.floor((z - pad + half) * inv)
    let maxIz = Math.floor((z + pad + half) * inv)
    if (maxIx - minIx >= cells) { minIx = 0; maxIx = cells - 1 }
    if (maxIz - minIz >= cells) { minIz = 0; maxIz = cells - 1 }

    const offsets = this.bucketOffsets
    const indices = this.bucketIndices
    const xs = this.xs
    const zs = this.zs
    const radii = this.radii

    for (let iz = minIz; iz <= maxIz; iz++) {
      let wz = iz % cells
      if (wz < 0) wz += cells
      const row = wz * cells
      for (let ix = minIx; ix <= maxIx; ix++) {
        let wx = ix % cells
        if (wx < 0) wx += cells
        const cell = row + wx
        const start = offsets[cell]
        const end = offsets[cell + 1]
        for (let k = start; k < end; k++) {
          const i = indices[k]
          const r = radii[i]
          const reach = queryRadius + r
          let dx = xs[i] - x
          if (dx > half || dx < -half) dx = wrapDelta(x, xs[i], size)
          if (dx > reach || dx < -reach) continue
          let dz = zs[i] - z
          if (dz > half || dz < -half) dz = wrapDelta(z, zs[i], size)
          if (dz > reach || dz < -reach) continue
          if (dx * dx + dz * dz <= reach * reach) {
            visit(x + dx, z + dz, r)
          }
        }
      }
    }
  }
}

/**
 * Build a spatial grid of every solid colliding tree trunk in `data.trees` plus optional
 * ground-level solid boulders/rocks (skipping `airOnly` roofs and soft shrubs/sprigs).
 */
export function buildSolidObstacleGrid(
  data: Pick<TerrainData, 'trees' | 'treeOriginalSlots' | 'size' | 'seed'>,
  springs: boolean,
  ...extraObstacleLists: readonly (readonly TerrainStaticObstacle[] | undefined)[]
): SolidObstacleGrid {
  const trees = data.trees
  const slots = data.treeOriginalSlots
  const seed = data.seed
  const treeCount = Math.floor(trees.length / TREE_STRIDE)
  let extraCap = 0
  for (let l = 0; l < extraObstacleLists.length; l++) {
    const list = extraObstacleLists[l]
    if (list) extraCap += list.length
  }
  // A fallen log is a row of circles along it, not one standing trunk.
  let logCount = 0
  for (let i = 0; i < treeCount; i++) if (trees[i * TREE_STRIDE + 4] === SPECIES.redwoodLog) logCount++
  const maxCap = treeCount + extraCap + logCount * LOG_CIRCLES.length
  const xs = new Float32Array(maxCap)
  const zs = new Float32Array(maxCap)
  const radii = new Float32Array(maxCap)
  let n = 0

  for (let i = 0; i < treeCount; i++) {
    const k = i * TREE_STRIDE
    const species = trees[k + 4]
    const scale = trees[k + 3]
    if (species === SPECIES.redwoodStump) {
      xs[n] = trees[k]
      zs[n] = trees[k + 2]
      radii[n] = REDWOOD_STUMP.most * scale
      n++
      continue
    }
    if (species === SPECIES.redwoodLog) {
      const dir = LOG_HEADINGS[logHeading(trees[k], trees[k + 2], seed)]
      for (const [at, radius] of LOG_CIRCLES) {
        xs[n] = trees[k] + dir[0] * at * scale
        zs[n] = trees[k + 2] + dir[1] * at * scale
        radii[n] = radius * scale
        n++
      }
      continue
    }
    const hash = hash2(slots?.[i] ?? i, 7, seed)
    const r = solidTreeStemRadius(species, scale, hash, springs)
    if (r <= 0) continue
    xs[n] = trees[k]
    zs[n] = trees[k + 2]
    radii[n] = r
    n++
  }

  for (let l = 0; l < extraObstacleLists.length; l++) {
    const extraObstacles = extraObstacleLists[l]
    if (!extraObstacles) continue
    for (let i = 0; i < extraObstacles.length; i++) {
      const o = extraObstacles[i]
      if (o.airOnly || o.radius <= 0) continue
      xs[n] = o.x
      zs[n] = o.z
      radii[n] = o.radius
      n++
    }
  }

  return new SolidObstacleGrid(data.size, xs, zs, radii, n)
}
