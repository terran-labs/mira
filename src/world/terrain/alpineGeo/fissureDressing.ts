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
 * wall-foot cell and its footprint stays off the level floor, the edges between floor cells (`clearOfFloor`),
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
  /** Colour multiplier (ShoreBoulders.ts GraniteInstance.tone): these stones are darker than fresh talus. */
  tone: number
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
  /**
   * A wall-foot block's low side rests no higher than this above the floor (m). The 4 m heightfield's ramp
   * starts at the last floor cell's centre, so a block whose footprint stays off every floor cell already
   * stands 2 m or more up it; at 1.2 m nearly every block was refused (4 a cleft, frames of 24 Dec).
   */
  footLift: 2.6,
  /** A stone under this radius (m) draws as a light chip; wider ones are angular slabs and wedges. */
  chip: 0.26,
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
  // The noise level the grassiest `grassShare` of the floor lies above. The bed value falls through 0.5
  // there and changes gently either side, so the shader's noise has a slope to wander along and a
  // patch's edge never follows the 4 m cells (the hard squares of the first frames).
  floor.sort((a, b) => noise[b] - noise[a] || a - b)
  const level = floor.length ? noise[floor[Math.min(floor.length - 1, Math.floor(floor.length * D.grassShare))]] : 0
  for (const k of floor) volcanic[k] = Math.max(0, Math.min(1, 0.5 + (level - noise[k]) * 2.5))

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

/** Distance from a point to the segment a-b. */
function toSegment(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const ex = bx - ax, ez = bz - az, l2 = ex * ex + ez * ez
  let t = l2 > 0 ? ((px - ax) * ex + (pz - az) * ez) / l2 : 0
  t = t < 0 ? 0 : t > 1 ? 1 : t
  const dx = px - ax - ex * t, dz = pz - az - ez * t
  return Math.sqrt(dx * dx + dz * dz)
}
/** A floor cell and the neighbours it shares level ground with: itself, along each axis and both diagonals. */
const LINKS: readonly (readonly [number, number])[] = [[0, 0], [1, 0], [0, 1], [1, 1], [1, -1]]

/**
 * Whether a disc stays off a cleft's level floor: its centre's own cell is not a floor cell, and it
 * keeps `margin` clear of every edge between neighbouring floor cells (the ground is level only
 * between floor cells; from a floor cell to a wall-foot cell it is already the wall's ramp).
 */
export function clearOfFloor(grid: Grid, bed: Uint8Array, x: number, z: number, radius: number, margin = 0.1): boolean {
  const { resolution: n, cell, size } = grid
  const span = n - 1, half = size / 2
  const at = (i: number, j: number) => bed[(((j % span) + span) % span) * n + ((i % span) + span) % span]
  const ci = Math.round((x + half) / cell), cj = Math.round((z + half) / cell)
  if (at(ci, cj) === FISSURE_BED.cleftFloor) return false
  const need = radius + margin, reach = Math.ceil(need / cell) + 1
  for (let j = cj - reach; j <= cj + reach; j++) for (let i = ci - reach; i <= ci + reach; i++) {
    if (at(i, j) !== FISSURE_BED.cleftFloor) continue
    const ax = i * cell - half, az = j * cell - half
    for (const [di, dj] of LINKS) {
      if (at(i + di, j + dj) !== FISSURE_BED.cleftFloor) continue
      if (toSegment(x, z, ax, az, ax + di * cell, az + dj * cell) < need) return false
    }
  }
  return true
}

interface DebrisWorld extends BedWorld {
  heights: Float32Array
  graniteShelfClear?: Uint8Array
}
interface Ground {
  heightAt(x: number, z: number): number
}

/**
 * The fallen stones of every cleft, largest first within each cell:
 *
 * - blocks where the wall's ramp meets the floor, in clusters (solid, on wall-foot cells only, their low
 *   side resting at the floor's level and the rest sunk into the wall behind), each with scree spilled
 *   a metre or two onto the floor in front of it, so the floor does not meet the wall on a line;
 * - a thinner skirt of scree along the rest of the foot (no collider; over the floor only small stones);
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
  const apartBy = (x: number, z: number, r: number, share: number) => {
    for (const b of blocks) {
      const dx = wrap(x - b.x, size), dz = wrap(z - b.z, size), need = share * (r + b.sx)
      if (dx * dx + dz * dz < need * need) return false
    }
    return true
  }
  /**
   * One stone. Slabs and wedges (the talus forms, broken along joints) at every size but the smallest
   * chips; flat or tall, long or stubby by its own numbers; loose stones lie a third sunk and tipped,
   * so what shows is a broken edge and not a whole rounded stone.
   */
  const stone = (x: number, y: number, z: number, r: number, solid: boolean, a: number, b: number, c: number, d: number): FissureStone => {
    const block = r > 1.1
    const sy = r * ((block ? 0.78 : 0.5) + a * 0.6)
    return {
      x, y: y - sy * (solid ? 0.1 : 0.3), z, radius: r * 1.17, sx: r, sy, sz: r * (0.6 + b * 0.45),
      yaw: c * 6.2832, pitch: (d - 0.5) * (solid ? 0.5 : 0.9), roll: (a - 0.5) * (solid ? 0.6 : 0.9),
      form: b < (block ? 0.31 : 0.5) ? 6 : 7, kind: r < D.chip ? 1 : 0,
      solid, rank: solid ? 0 : c * 0.76,
      // Mid to dark granite, each stone a little different: fresh pale stone drew the eye off the wall.
      tone: 0.66 + 0.16 * d,
    }
  }
  const cellAt = (x: number, z: number) => bed[index(Math.round((x + half) / cell), Math.round((z + half) / cell))]
  const AROUND: readonly (readonly [number, number])[] = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1]]

  let screeCount = 0
  for (let cj = 0; cj < span; cj++) for (let ci = 0; ci < span; ci++) {
    const code = bed[cj * n + ci]
    if (code !== FISSURE_BED.cleftWallFoot && code !== FISSURE_BED.cleftFloor) continue
    salt = 0
    const cx = ci * cell - half, cz = cj * cell - half
    if (code === FISSURE_BED.cleftWallFoot) {
      // The floor cell this wall-foot cell rises from: along an axis first, then a diagonal.
      let fi = 0, fj = 0
      for (const [di, dj] of AROUND) if (bed[index(ci + di, cj + dj)] === FISSURE_BED.cleftFloor) { fi = di; fj = dj; break }
      if ((fi || fj) && blocks.length < D.maxBlocks) {
        const fl = Math.sqrt(fi * fi + fj * fj), ox = -fi / fl, oz = -fj / fl
        const fx = cx + fi * cell, fz = cz + fj * cell, floorY = heights[index(ci + fi, cj + fj)]
        // Clusters: a slow noise along the wall says where rock has come down; there a cell holds one
        // block, or two interlocked, and between clusters most cells hold none.
        const fall = smooth((valueNoise(cx, cz, 9, seed + 5) - 0.3) / 0.4)
        const first = next(ci, cj), second = next(ci, cj)
        const want = first < 0.25 + 0.75 * fall ? (second < 0.7 * fall ? 2 : 1) : 0
        let placed = 0
        for (let t = 0; t < 8 && placed < want; t++) {
          const u = next(ci, cj), r = placed ? 0.7 + 0.45 * u : 0.7 + 1.1 * u * u, radius = r * 1.17
          // As near the floor as the rule allows: its own cell, its footprint just clear of the level floor.
          // Past the floor cell's edge by the block's own radius, so the footprint test passes.
          const off = cell * 0.5 * fl + radius + 0.12 + next(ci, cj) * 0.6
          const lat = (next(ci, cj) - 0.5) * 3.6
          const x = fx + ox * off - oz * lat, z = fz + oz * off + ox * lat
          const a = next(ci, cj), b = next(ci, cj), c = next(ci, cj), d = next(ci, cj)
          const spill = 4 + Math.floor(next(ci, cj) * 5)
          if (!clearOfFloor(data, bed, x, z, radius) || !apartBy(x, z, r, 0.6) || blocked(x, z, radius)) continue
          // Seated on its low side, toward the floor; the uphill side is sunk in the wall.
          const seat = ground.heightAt(x - ox * r * 0.9, z - oz * r * 0.9)
          if (!(seat - floorY <= D.footLift)) continue
          const s = stone(x, seat, z, r, true, a, b, c, d)
          blocks.push(s); out.push(s)
          placed++
          // What broke off it: scree out over the floor in front, a metre or two, and round its sides.
          for (let q = 0; q < spill; q++) {
            const keep = next(ci, cj), ur = next(ci, cj)
            const fwd = radius * 0.5 + next(ci, cj) * 2.4, side = (next(ci, cj) - 0.5) * 2 * (radius + 1.2)
            const gx = x - ox * fwd - oz * side, gz = z - oz * fwd + ox * side
            const e = next(ci, cj), g = next(ci, cj), h = next(ci, cj), w = next(ci, cj)
            if (keep > share || screeCount >= D.maxScree) continue
            const cr = cellAt(gx, gz) === FISSURE_BED.cleftFloor ? 0.12 + (D.floorChip - 0.12) * ur : 0.16 + 0.46 * ur * ur
            const gy = ground.heightAt(gx, gz)
            if (!(gy - floorY < 2.4)) continue
            out.push(stone(gx, gy, gz, cr, false, e, g, h, w))
            screeCount++
          }
        }
      }
    }
    // Scree: over the wall's foot, and chips a little way onto the floor beside it.
    const onFloor = code === FISSURE_BED.cleftFloor
    let beside = !onFloor
    if (onFloor) for (let j = cj - 1; j <= cj + 1 && !beside; j++) for (let i = ci - 1; i <= ci + 1; i++) {
      if (bed[index(i, j)] === FISSURE_BED.cleftWallFoot) { beside = true; break }
    }
    const tries = onFloor ? (beside ? 2 : 1) : 4
    const floor = onFloor ? heights[cj * n + ci] : floorNear(ci, cj)
    for (let t = 0; t < tries && screeCount < D.maxScree; t++) {
      const u = next(ci, cj), keep = next(ci, cj)
      const x = cx + (next(ci, cj) - 0.5) * cell, z = cz + (next(ci, cj) - 0.5) * cell
      const a = next(ci, cj), b = next(ci, cj), c = next(ci, cj), d = next(ci, cj)
      // Away from any wall the floor keeps only an odd chip, and none on its grass.
      if (keep > share * (onFloor && !beside ? 0.5 * data.volcanic[cj * n + ci] : 1)) continue
      const r = onFloor ? 0.12 + (D.floorChip - 0.12) * u * u : 0.12 + (D.solidRadius - 0.14) * u * u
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
      if (!offCuts(x, z, radius) || !apartBy(x, z, r, 0.7) || blocked(x, z, radius)) continue
      const block = stone(x, ground.heightAt(x, z), z, r, true, a, b, c, d)
      blocks.push(block); out.push(block)
      const chips = 2 + Math.floor(next(fi, key) * 3)
      for (let q = 0; q < chips && screeCount < D.maxScree; q++) {
        const kept = next(fi, key) <= share
        const cr = 0.16 + 0.4 * next(fi, key) * next(fi, key)
        const gx = x + (next(fi, key) - 0.5) * 2 * (r + 1.2), gz = z + (next(fi, key) - 0.5) * 2 * (r + 1.2)
        const e = next(fi, key), g = next(fi, key), h = next(fi, key), w = next(fi, key)
        // Over the floor only chips may lie; a rim chip that would land there is left out.
        if (!kept || cellAt(gx, gz) === FISSURE_BED.cleftFloor) continue
        out.push(stone(gx, ground.heightAt(gx, gz), gz, cr, false, e, g, h, w))
        screeCount++
      }
    }
  })
  return out
}
