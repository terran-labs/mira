/**
 * Dressing for granite fissures (#820): what lies on the ground a cleft or gully laid bare. The carve
 * (fissures.ts) is not touched here; this decides only what the bare ground looks like and what has
 * fallen onto it.
 *
 * The coordinator's direction, 23 December 2026, after the first frames read as a lawn terrace:
 * "Change the dressing, not the carve: the floor should be mostly broken rock and scree with grass
 * only in patches and along the wetter line, the foot of each wall should carry fallen blocks or a
 * talus skirt so the floor does not meet the wall on a drawn line, and the rim should break up
 * instead of following one smooth curve." For gullies: "Bare rock or gravel in the bed would help it
 * read more than depth alone."
 *
 * Two parts:
 *
 * 1. `dressFissureBeds` writes a 0..1 bed value per cell into the terrain's existing rock-mask
 *    channel (`TerrainData.volcanic`, which Alpine ground shading did not use). The terrain shader
 *    turns it into talus (elevationZonesShader.ts fissureBedAmount), and the CPU readers of the same
 *    channel follow for free: the surface under a wheel reads as rock, the forest floor thins, the
 *    map draws stone. No new texture and no new vertex attribute.
 * 2. `plantFissureDebris` returns the fallen stones, in the cliffs' own talus format, so they draw,
 *    collide and are listed for bots through the batch the cliff talus already uses
 *    (TerrainOutcroppings): no new draw call, material or pipeline.
 *
 * The safety rule: no stone with a collider reaches a cleft's level floor. A solid block stands on a
 * wall-foot cell and its footprint stays outside the hull of the floor's cell centres (`clearOfFloor`),
 * so the floor a vehicle drives stays as wide as the carve made it. Small scree has no collider.
 * Held by tests/world/granite-fissure-dressing-820.test.ts.
 *
 * Deterministic across engines: hashes, arithmetic and square roots; no trig. No renderer imports.
 */
import { hash2, subSeed } from '../noise'
import { FISSURE_BED, type GraniteFissure } from './fissures'

/** A fallen stone, in the shape the cliffs' talus batch draws (ShoreBoulders.ts GraniteInstance). */
export interface FissureStone {
  x: number; y: number; z: number
  yaw: number; pitch: number; roll: number
  sx: number; sy: number; sz: number
  radius: number
  kind: 0 | 1
  form: 6 | 7
  solid: boolean
  rank: number
}

export const FISSURE_DRESSING = {
  /** Share of a cleft's floor left as grass, in patches about `patch` metres across. */
  grassShare: 0.25,
  patch: 11,
  /** The bed value along a cleft's wet line: mostly grass, broken by the shader's noise. */
  wetLine: 0.36,
  /** A solid stone is at least this wide in radius (m), as the cliffs' talus (talus.ts). */
  solidRadius: 0.66,
  /** A stone lying over the level floor is at most this wide in radius (m): a chip, never an obstacle. */
  floorChip: 0.38,
  /** A wall-foot block's base lies no higher than this above the floor (m): it is at the foot, not up the wall. */
  footLift: 4.5,
  /** Ceilings per world, so a world with many clefts cannot flood the talus batch. */
  maxBlocks: 220,
  maxScree: 3200,
} as const

interface Grid { resolution: number; cell: number; size: number }
interface BedWorld extends Grid {
  seed: number
  volcanic: Float32Array
  graniteFissures?: { clefts: readonly GraniteFissure[]; gullies: readonly GraniteFissure[]; bed: Uint8Array }
}

const unit = (h: number) => h / 4294967296
const smooth = (t: number) => t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t)
const wrap = (d: number, size: number) => d - size * Math.round(d / size)

/** Smooth value noise on a `step` metre lattice, 0..1. */
function valueNoise(x: number, z: number, step: number, seed: number): number {
  const fx = x / step, fz = z / step, i = Math.floor(fx), j = Math.floor(fz)
  const u = smooth(fx - i), v = smooth(fz - j)
  const a = unit(hash2(i, j, seed)), b = unit(hash2(i + 1, j, seed)), c = unit(hash2(i, j + 1, seed)), d = unit(hash2(i + 1, j + 1, seed))
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v
}

/**
 * Write the bed value of every fissure cell into the rock-mask channel: 1 bare rock and scree, 0 the
 * meadow as it was. A cleft's floor keeps grass on `grassShare` of its cells, the ones a seeded patch
 * noise ranks highest (so the share holds whatever the seed), and along one wandering wet line down
 * its length. Its wall foot and a gully's bed are bare.
 */
export function dressFissureBeds(data: BedWorld): void {
  const f = data.graniteFissures
  if (!f) return
  const { resolution: n, cell, size, volcanic } = data, bed = f.bed
  const span = n - 1, half = size / 2, D = FISSURE_DRESSING
  const seed = subSeed(data.seed, 8207)
  const index = (i: number, j: number) => (((j % span) + span) % span) * n + ((i % span) + span) % span

  // Grass patches: rank the floor's cells by a smooth noise and keep the top share.
  const floor: number[] = []
  const noise = new Float32Array(n * n)
  for (let j = 0; j < span; j++) for (let i = 0; i < span; i++) {
    const k = j * n + i
    if (bed[k] === FISSURE_BED.cleftWallFoot) volcanic[k] = 1
    else if (bed[k] === FISSURE_BED.gullyBed) volcanic[k] = Math.max(volcanic[k], 0.8 + 0.2 * unit(hash2(i, j, seed + 3)))
    else if (bed[k] === FISSURE_BED.cleftFloor) {
      noise[k] = valueNoise(i * cell, j * cell, D.patch, seed)
      floor.push(k)
    }
  }
  floor.sort((a, b) => noise[b] - noise[a] || a - b)
  for (let q = 0; q < floor.length; q++) {
    // Full grass on the first three fifths of the share, easing to bare rock a little past it.
    const rank = q / Math.max(1, floor.length)
    volcanic[floor[q]] = smooth((rank - D.grassShare * 0.6) / (D.grassShare * 0.8))
  }

  // The wet line: one cell wide, wandering up to 0.45 of the floor's half width either side of the axis.
  f.clefts.forEach((cleft, ci) => {
    const p = cleft.path, count = p.length / 4
    if (count < 2) return
    let ux = wrap(p[4 * count - 4] - p[0], size), uz = wrap(p[4 * count - 3] - p[1], size)
    const ul = Math.sqrt(ux * ux + uz * uz) || 1
    ux /= ul; uz /= ul
    for (let s = 0; s < count; s++) {
      const off = (valueNoise(s * 2, ci * 37.5, 14, seed + 1) - 0.5) * 0.9 * p[4 * s + 3]
      const x = p[4 * s] - uz * off, z = p[4 * s + 1] + ux * off
      const k = index(Math.round((x + half) / cell), Math.round((z + half) / cell))
      if (bed[k] === FISSURE_BED.cleftFloor && volcanic[k] > D.wetLine) volcanic[k] = D.wetLine
    }
  })

  for (let j = 0; j < n; j++) volcanic[j * n + span] = volcanic[j * n]
  for (let i = 0; i < n; i++) volcanic[span * n + i] = volcanic[i]
}

/**
 * Whether a disc stays outside a cleft's level floor: outside the hull of the floor's cell centres.
 * Floor cells that neighbour each other lie at most a cell's diagonal apart, so a centre at least
 * sqrt(r² + (diagonal / 2)²) from every floor cell centre is at least r from every edge between them.
 */
export function clearOfFloor(grid: Grid, bed: Uint8Array, x: number, z: number, radius: number, margin = 0.3): boolean {
  const { resolution: n, cell, size } = grid
  const span = n - 1, half = size / 2
  const need = Math.sqrt(radius * radius + cell * cell * 0.5) + margin
  const reach = Math.ceil(need / cell) + 1
  const ci = Math.round((x + half) / cell), cj = Math.round((z + half) / cell)
  for (let j = cj - reach; j <= cj + reach; j++) for (let i = ci - reach; i <= ci + reach; i++) {
    if (bed[(((j % span) + span) % span) * n + ((i % span) + span) % span] !== FISSURE_BED.cleftFloor) continue
    const dx = i * cell - half - x, dz = j * cell - half - z
    if (dx * dx + dz * dz < need * need) return false
  }
  return true
}

interface DebrisWorld extends BedWorld {
  heights: Float32Array
  graniteShelfClear?: Uint8Array
}
interface Ground {
  heightAt(x: number, z: number): number
  heightAndNormalAt(x: number, z: number, out: { x: number; y: number; z: number }): number
}

/**
 * The fallen stones of every cleft, largest first within each cell:
 *
 * - blocks at the wall's foot (solid, on wall-foot cells only, seated on their low side and sunk into
 *   the wall behind), so the floor does not meet the wall on a line;
 * - a skirt of scree over the foot and a little way onto the floor (no collider; over the floor only
 *   chips), thinning with distance from the wall;
 * - a few blocks standing on the rim above the wall, so its top edge is not one curve.
 *
 * `blocked(x, z, radius)` is the caller's check against trees, structures and water. `share` (0..1)
 * thins the scree only: the blocks carry colliders, so every player gets the same ones whatever their
 * settings. Gullies get no stones: their bed is bare gravel in the ground's own shading.
 */
export function plantFissureDebris(data: DebrisWorld, ground: Ground,
  blocked: (x: number, z: number, radius: number) => boolean = () => false, share = 1): FissureStone[] {
  const f = data.graniteFissures
  if (!f || !f.clefts.length) return []
  const { resolution: n, cell, size, heights } = data, bed = f.bed, D = FISSURE_DRESSING
  const span = n - 1, half = size / 2
  const seed = subSeed(data.seed, 8208)
  const index = (i: number, j: number) => (((j % span) + span) % span) * n + ((i % span) + span) % span
  const out: FissureStone[] = []
  const blocks: FissureStone[] = []
  const nrm = { x: 0, y: 1, z: 0 }
  let salt = 0
  /** The next number of a cell's own stream, 0..1. */
  const next = (i: number, j: number) => unit(hash2(i, j, seed + (salt++) * 7919))
  /** The lowest floor cell within two cells, or NaN: the floor this wall stands on. */
  const floorNear = (ci: number, cj: number) => {
    let low = NaN
    for (let j = cj - 2; j <= cj + 2; j++) for (let i = ci - 2; i <= ci + 2; i++) {
      const k = index(i, j)
      if (bed[k] === FISSURE_BED.cleftFloor && !(heights[k] >= low)) low = heights[k]
    }
    return low
  }
  const apart = (x: number, z: number, r: number) => {
    for (const b of blocks) {
      const dx = wrap(x - b.x, size), dz = wrap(z - b.z, size), need = 0.7 * (r + b.sx)
      if (dx * dx + dz * dz < need * need) return false
    }
    return true
  }
  const stone = (x: number, y: number, z: number, r: number, solid: boolean, a: number, b: number, c: number, d: number): FissureStone => {
    const block = r > 1.1
    const sy = r * ((block ? 0.85 : 0.62) + a * 0.45)
    return {
      x, y: y - sy * (solid ? 0.1 : 0.14), z, radius: r * 1.17, sx: r, sy, sz: r * (0.73 + b * 0.31),
      yaw: c * 6.2832, pitch: (d - 0.5) * 0.5, roll: (a - 0.5) * 0.6,
      form: b < (block ? 0.31 : 0.55) ? 6 : 7, kind: r < 0.41 ? 1 : 0,
      solid, rank: solid ? 0 : c * 0.76,
    }
  }

  let screeCount = 0
  for (let cj = 0; cj < span; cj++) for (let ci = 0; ci < span; ci++) {
    const code = bed[cj * n + ci]
    if (code !== FISSURE_BED.cleftWallFoot && code !== FISSURE_BED.cleftFloor) continue
    salt = 0
    const cx = ci * cell - half, cz = cj * cell - half
    if (code === FISSURE_BED.cleftWallFoot) {
      const floor = floorNear(ci, cj)
      if (!(floor === floor)) continue
      // One block in about every third wall-foot cell, the first of three tries that fits.
      if (next(ci, cj) < 0.36 && blocks.length < D.maxBlocks) {
        for (let t = 0; t < 3; t++) {
          const u = next(ci, cj), r = 0.75 + 0.8 * u * u
          const x = cx + (next(ci, cj) - 0.5) * 3.4, z = cz + (next(ci, cj) - 0.5) * 3.4
          const a = next(ci, cj), b = next(ci, cj), c = next(ci, cj), d = next(ci, cj)
          const radius = r * 1.17
          if (!clearOfFloor(data, bed, x, z, radius) || !apart(x, z, r) || blocked(x, z, radius)) continue
          // Seat it on its low side: the ground under the downhill edge, the uphill side sunk in the wall.
          ground.heightAndNormalAt(x, z, nrm)
          const nl = Math.sqrt(nrm.x * nrm.x + nrm.z * nrm.z)
          const seat = nl > 1e-4 ? ground.heightAt(x + nrm.x / nl * r * 0.7, z + nrm.z / nl * r * 0.7) : ground.heightAt(x, z)
          if (seat - floor > D.footLift) continue
          const s = stone(x, seat, z, r, true, a, b, c, d)
          blocks.push(s); out.push(s)
          break
        }
      }
    }
    // Scree: over the wall's foot, and chips a little way onto the floor beside it.
    const onFloor = code === FISSURE_BED.cleftFloor
    let beside = !onFloor
    if (onFloor) for (let j = cj - 1; j <= cj + 1 && !beside; j++) for (let i = ci - 1; i <= ci + 1; i++) {
      if (bed[index(i, j)] === FISSURE_BED.cleftWallFoot) { beside = true; break }
    }
    const tries = onFloor ? (beside ? 3 : 1) : 8
    const floor = onFloor ? heights[cj * n + ci] : floorNear(ci, cj)
    for (let t = 0; t < tries && screeCount < D.maxScree; t++) {
      const u = next(ci, cj), keep = next(ci, cj)
      const x = cx + (next(ci, cj) - 0.5) * cell, z = cz + (next(ci, cj) - 0.5) * cell
      const a = next(ci, cj), b = next(ci, cj), c = next(ci, cj), d = next(ci, cj)
      // Away from any wall the floor keeps only an odd chip, and none on its grass.
      if (keep > share * (onFloor && !beside ? 0.5 * data.volcanic[cj * n + ci] : 1)) continue
      const r = onFloor ? 0.12 + (D.floorChip - 0.12) * u * u : 0.14 + (D.solidRadius - 0.16) * u * u
      const y = ground.heightAt(x, z)
      // At the foot only: scree does not hang on the wall above.
      if (!(y - floor < 2.4)) continue
      if (r > 0.3 && blocked(x, z, r)) continue
      out.push(stone(x, y, z, r, false, a, b, c, d))
      screeCount++
    }
  }

  // The rim: march out from the floor's edge up each wall to where the hill takes over, and stand a
  // block there about every 12 m, with a few chips beside it.
  const clearMask = data.graniteShelfClear
  /** No shelf, ledge, gully or cleft floor within reach: a rim block never stands on drivable cut ground. */
  const offCuts = (x: number, z: number, reach: number) => {
    const r = reach + cell * 0.71, steps = Math.ceil(r / cell)
    const ci = Math.round((x + half) / cell), cj = Math.round((z + half) / cell)
    for (let j = cj - steps; j <= cj + steps; j++) for (let i = ci - steps; i <= ci + steps; i++) {
      const dx = i * cell - half - x, dz = j * cell - half - z
      if (dx * dx + dz * dz > r * r) continue
      const k = index(i, j)
      if (bed[k] === FISSURE_BED.cleftFloor || bed[k] === FISSURE_BED.gullyBed || (clearMask?.[k] && !bed[k])) return false
    }
    return true
  }
  f.clefts.forEach((cleft, fi) => {
    const p = cleft.path, count = p.length / 4
    if (count < 4) return
    let ux = wrap(p[4 * count - 4] - p[0], size), uz = wrap(p[4 * count - 3] - p[1], size)
    const ul = Math.sqrt(ux * ux + uz * uz) || 1
    ux /= ul; uz /= ul
    for (let s = 2; s < count; s++) for (const side of [1, -1]) {
      const key = s * 2 + (side > 0 ? 1 : 0)
      salt = 1000
      if (next(fi, key) > 0.17 || blocks.length >= D.maxBlocks) continue
      const nx = -uz * side, nz = ux * side, floor = p[4 * s + 2]
      // Up the wall a metre at a time while it still climbs like a wall.
      let o = p[4 * s + 3], last = ground.heightAt(p[4 * s] + nx * o, p[4 * s + 1] + nz * o), found = false
      for (let m = 0; m < 22; m++) {
        const h = ground.heightAt(p[4 * s] + nx * (o + 1), p[4 * s + 1] + nz * (o + 1))
        if (h - last < 0.75) { found = last - floor > 2.5; break }
        o += 1; last = h
      }
      if (!found) continue
      const u = next(fi, key), r = 0.9 + 0.9 * u * u
      const at = o + 0.4 + r * (0.2 + 0.8 * next(fi, key))
      const x = wrap(p[4 * s] + nx * at, size), z = wrap(p[4 * s + 1] + nz * at, size)
      const a = next(fi, key), b = next(fi, key), c = next(fi, key), d = next(fi, key)
      const radius = r * 1.17
      if (!offCuts(x, z, radius) || !apart(x, z, r) || blocked(x, z, radius)) continue
      const block = stone(x, ground.heightAt(x, z), z, r, true, a, b, c, d)
      blocks.push(block); out.push(block)
      const chips = 2 + Math.floor(next(fi, key) * 3)
      for (let q = 0; q < chips && screeCount < D.maxScree; q++) {
        const kept = next(fi, key) <= share
        const cr = 0.16 + 0.4 * next(fi, key) * next(fi, key)
        const gx = x + (next(fi, key) - 0.5) * 2 * (r + 1.2), gz = z + (next(fi, key) - 0.5) * 2 * (r + 1.2)
        const e = next(fi, key), g = next(fi, key), h = next(fi, key), w = next(fi, key)
        // Over the floor only chips may lie; a rim chip that would land there is left out.
        if (!kept || bed[index(Math.round((gx + half) / cell), Math.round((gz + half) / cell))] === FISSURE_BED.cleftFloor) continue
        out.push(stone(gx, ground.heightAt(gx, gz), gz, cr, false, e, g, h, w))
        screeCount++
      }
    }
  })
  return out
}
