/**
 * A rock brick's field and mesh (#762, stage S3a).
 *
 * The field is the height grid's own half-space, scaled to metres along the slope's normal,
 * plus the cliff's relief where the rock's share (brickLayout.ts `nodeWeights`) is above 0:
 *
 *   field(x, y, z) = s (h(x, z) - y) + w(x, z) D(x, y, z),   s = 1 / sqrt(1 + |grad h|^2)
 *
 * Positive is rock, negative is air (the convention of ../caves/field.ts). `h` is the height the
 * collider has (Rapier's two triangles a cell, as HeightSampler), so where `w` is 0 the surface
 * is exactly the ground every other system stands on. `D` is the cliff's relief in metres along
 * the outward normal, at most DISP_MAX either way: the granite's joints and scarps from
 * graniteJoints.ts (the shader's own fracture planes, so painted cracks land on real edges) and
 * seeded fracture blocks.
 *
 * `buildBrick` meshes one brick with the caves' surface nets on a lattice aligned to the world,
 * one voxel wider than the brick on every side, and keeps only the quads whose lattice edge
 * starts inside the brick: neighbouring bricks meet with no gap and no doubled triangle. Quads
 * entirely on ordinary ground (every corner at share 0) are dropped; the ring that remains is the
 * overlap band where the brick crosses the terrain's own surface.
 *
 * It also returns the carve: how far each of the brick's grid nodes must be lowered so the height
 * grid lies inside the rock everywhere (only ever down, and only where the share is above 0). The
 * grid stays the floor under an overhang, as a cavern's carve keeps it the floor of the tunnel
 * (../caves/cavernLayout.ts). Applying it changes collision, so it is applied only on worlds
 * brickLayout.ts `rockBricksEnabled` allows.
 *
 * Pure TypeScript, deterministic under the rules of ../noise.ts. Runs in a test or a worker.
 */
import { fbm3, noise3 } from '../caves/field'
import { fieldGradient, surfaceNets } from '../caves/surfaceNets'
import { subSeed } from '../noise'
import { BRICK_SIZE, type BrickPatch, PATCH_APRON, cliffCells, nodeWeights } from './brickLayout'
import { graniteJointRelief } from './graniteJoints'

/** Lattice spacings, one per discrete level of detail: near, middle and far (phones' floor). */
export type BrickVoxel = 1 | 2 | 4
export const BRICK_VOXELS: readonly BrickVoxel[] = [1, 2, 4]
/**
 * The rock stands proud of the height grid: its relief is biased outward by PROUD_BIAS and held
 * between PROUD_MIN and DISP_MAX metres along the normal (times the rock's share). So the grid
 * always lies inside the rock, and bricks never lower it: `heightAt`, placement, saves and every
 * other reader of the grid see the same ground with bricks or without. A joint's recess is a
 * recess relative to the slabs round it, not into the grid.
 */
export const PROUD_BIAS = 5
export const PROUD_MIN = 0.3
export const DISP_MAX = 9
/**
 * The skirt: where the rock's share is low (its last metres before ordinary ground) the rock dives
 * this far under the drawn ground, so the join is the two surfaces crossing, not lying on each
 * other (which drew a sawtooth). It returns to the collider's surface where the share is 0.
 */
export const SKIRT_DEPTH = 1.5
/**
 * Metres over which rock fades in from the edge of an unchosen brick, its outline broken by noise.
 * Their reach together (feather times one plus noise) must stay under one brick, 32 m: a brick's
 * patch knows only its eight neighbours, and two bricks must agree on every point they share.
 */
const OUTLINE_FEATHER = 16
const OUTLINE_NOISE = 0.75
/** The carved grid sits at least this far inside the rock, metres. */
export const CARVE_MARGIN = 0.3
/**
 * Exfoliation sheets, the Sierra granite's own form: smooth plates parallel to the face that
 * peel away in steps. A slow noise sets how many plates thick the rock is at each point; whole
 * plates are SHEET_THICKNESS apart and the step between them is sharp, so the face is smooth
 * sheets bounded by curving lips (lips that face down overhang). Not faceted: every sheet is
 * the smooth parent face moved out (docs/ART-STYLE.md, section 3).
 */
const SHEET_RANGE = 4.8
const SHEET_SCALE = 34
// Thick enough to survive the 2 m level, which draws most walls in view from their feet (#762:
// at the wallfoot pose every visible cube was 2 m or 4 m, and 1.2 m sheets were softened away).
const SHEET_THICKNESS = 2.4
/** Share of a sheet's thickness taken by the step at its edge. */
const SHEET_STEP = 0.18
/** A little grain at the near level only, metres. */
const GRAIN_RELIEF = 0.12
const GRAIN_SCALE = 2.4

export interface BrickColumn {
  /** Collider height. */
  h: number
  /**
   * The height the terrain draws there where the rock has a share: the higher of the collider's
   * and the clipmap's bicubic surface (clipmapField.ts smooths with the same Catmull-Rom). The
   * rock is never below it, so the drawn ground cannot show through the rock.
   */
  hd: number
  /**
   * The parent face the rock follows: the collider's height eased toward a smooth Catmull-Rom fit
   * of the grid by the rock's share, so a cliff does not inherit the grid's 4 m triangle creases.
   */
  hs: number
  /** Metres along the normal per metre of height: 1 / sqrt(1 + |grad h|^2). */
  s: number
  /** Horizontal parts of the smoothed upward normal (for the joint families' blend). */
  nx: number
  nz: number
  /** Rock's share, 0 to 1. */
  w: number
}

/** A brick's patch made samplable: heights as the collider has them, smoothed slope, rock share. */
export class BrickPatchField {
  readonly weights: Float32Array
  private readonly gx: Float32Array
  private readonly gz: Float32Array
  private readonly invCell: number
  private readonly invTile: number
  private readonly blockSeed: number
  private readonly grainSeed: number

  constructor(readonly patch: BrickPatch) {
    const { n, cell, heights } = patch
    this.invCell = 1 / cell
    this.invTile = 1 / patch.size
    this.weights = nodeWeights(cliffCells(heights, patch.roadDist, n, cell, patch.chosen), n, cell)
    // Node gradients by central differences (one-sided on the patch's edge), bilinear between.
    this.gx = new Float32Array(n * n)
    this.gz = new Float32Array(n * n)
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const l = i > 0 ? i - 1 : i, r = i < n - 1 ? i + 1 : i
        const d = j > 0 ? j - 1 : j, u = j < n - 1 ? j + 1 : j
        this.gx[j * n + i] = (heights[j * n + r] - heights[j * n + l]) / ((r - l) * cell)
        this.gz[j * n + i] = (heights[u * n + i] - heights[d * n + i]) / ((u - d) * cell)
      }
    }
    this.blockSeed = subSeed(patch.seed, 0x762b)
    this.grainSeed = subSeed(patch.seed, 0x762c)
  }

  /** The collider's height at a world point inside the patch (HeightSampler's triangle split). */
  heightAt(x: number, z: number): number {
    const { n, heights } = this.patch
    const gx = (x - this.patch.x0) * this.invCell, gz = (z - this.patch.z0) * this.invCell
    const ix = Math.min(n - 2, Math.max(0, Math.floor(gx))), iz = Math.min(n - 2, Math.max(0, Math.floor(gz)))
    const fx = gx - ix, fz = gz - iz
    const i = iz * n + ix
    const h10 = heights[i + 1], h01 = heights[i + n]
    if (fx + fz <= 1) {
      const h00 = heights[i]
      return h00 + (h10 - h00) * fx + (h01 - h00) * fz
    }
    const h11 = heights[i + n + 1]
    return h11 + (h01 - h11) * (1 - fx) + (h10 - h11) * (1 - fz)
  }

  /** Everything about the column at (x, z) the field needs. */
  column(x: number, z: number, out: BrickColumn): BrickColumn {
    const { n } = this.patch
    const gx = (x - this.patch.x0) * this.invCell, gz = (z - this.patch.z0) * this.invCell
    const ix = Math.min(n - 2, Math.max(0, Math.floor(gx))), iz = Math.min(n - 2, Math.max(0, Math.floor(gz)))
    const fx = gx - ix, fz = gz - iz
    const i = iz * n + ix
    const bl = (a: Float32Array) => {
      const lo = a[i] + (a[i + 1] - a[i]) * fx
      const hi = a[i + n] + (a[i + n + 1] - a[i + n]) * fx
      return lo + (hi - lo) * fz
    }
    const gradX = bl(this.gx), gradZ = bl(this.gz)
    const s = 1 / Math.sqrt(1 + gradX * gradX + gradZ * gradZ)
    out.h = this.heightAt(x, z)
    out.w = bl(this.weights)
    if (out.w > 0) out.w *= this.outline(x, z)
    const smooth = out.w > 0 ? this.smoothHeightAt(gx, gz) : out.h
    out.hs = out.h + (smooth - out.h) * out.w
    out.hd = smooth > out.h ? smooth : out.h
    out.s = s
    out.nx = -gradX * s
    out.nz = -gradZ * s
    return out
  }

  /**
   * Fade toward bricks that were not chosen, over OUTLINE_FEATHER metres warped by noise, so a
   * wall's rock ends in an irregular edge rather than a brick's square one. Exactly 0 at the edge.
   */
  private outline(x: number, z: number): number {
    const chosen = this.patch.chosen
    let nearest = Infinity
    for (let j = 0; j < 3; j++) {
      for (let i = 0; i < 3; i++) {
        if (chosen[j * 3 + i]) continue
        const bx0 = this.patch.brickX0 + (i - 1) * BRICK_SIZE, bz0 = this.patch.brickZ0 + (j - 1) * BRICK_SIZE
        const dx = Math.max(bx0 - x, 0, x - bx0 - BRICK_SIZE), dz = Math.max(bz0 - z, 0, z - bz0 - BRICK_SIZE)
        const d = Math.sqrt(dx * dx + dz * dz)
        if (d < nearest) nearest = d
      }
    }
    if (nearest >= OUTLINE_FEATHER * (1 + OUTLINE_NOISE)) return 1
    const warp = 1 + OUTLINE_NOISE * noise3(x / 13, 0.5, z / 13, this.grainSeed)
    const t = Math.min(1, Math.max(0, (nearest * warp) / OUTLINE_FEATHER))
    return t * t * (3 - 2 * t)
  }

  /** Catmull-Rom through the grid's nodes at patch grid coordinates (gx, gz). */
  private smoothHeightAt(gx: number, gz: number): number {
    const { n, heights } = this.patch
    const ix = Math.min(n - 3, Math.max(1, Math.floor(gx))), iz = Math.min(n - 3, Math.max(1, Math.floor(gz)))
    const fx = gx - ix, fz = gz - iz
    const cr = (a: number, b: number, c: number, d: number, t: number) =>
      b + 0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a)))
    let r0 = 0, r1 = 0, r2 = 0, r3 = 0
    for (let k = -1; k <= 2; k++) {
      const o = (iz + k) * n + ix
      const v = cr(heights[o - 1], heights[o], heights[o + 1], heights[o + 2], fx)
      if (k === -1) r0 = v; else if (k === 0) r1 = v; else if (k === 1) r2 = v; else r3 = v
    }
    return cr(r0, r1, r2, r3, fz)
  }

  /** The cliff's relief at a point, metres along the outward normal, PROUD_MIN to DISP_MAX. */
  relief(x: number, y: number, z: number, col: BrickColumn, voxel: number): number {
    let d = graniteJointRelief(this.invTile, x, y, z, col.nx, col.nz, voxel)
    // Sheets: thickness in plates, quantised with a sharp step. The step softens to a voxel and a
    // half at coarse levels so the lattice never aliases it into a staircase.
    const q = (SHEET_RANGE * fbm3(x / SHEET_SCALE, y / SHEET_SCALE, z / SHEET_SCALE, this.blockSeed, 2)) / SHEET_THICKNESS
    const whole = Math.floor(q), part = q - whole
    const step = Math.min(1, Math.max(SHEET_STEP, (1.5 * voxel) / (SHEET_THICKNESS * 4)))
    const t = part < 1 - step ? 0 : (part - (1 - step)) / step
    d += SHEET_THICKNESS * (whole + t * t * (3 - 2 * t))
    // The grain is finer than two voxels at the middle level: only the near level carries it.
    if (voxel < 2) d += GRAIN_RELIEF * (2 - voxel) * noise3(x / GRAIN_SCALE, y / GRAIN_SCALE, z / GRAIN_SCALE, this.grainSeed)
    d += PROUD_BIAS
    return d > DISP_MAX ? DISP_MAX : d < PROUD_MIN ? PROUD_MIN : d
  }

  /** The field at a point, given its column. */
  valueIn(x: number, y: number, z: number, col: BrickColumn, voxel: number): number {
    const base = col.s * (col.h - y)
    if (col.w <= 0) return base
    // The drawn ground's half-space, a hair proud: the rock is its union with this, so neither the
    // collider's grid nor the terrain's smoothed surface shows through the rock.
    const grid = col.s * (col.hd - y) + col.w * PROUD_MIN - skirt(col.w)
    const smooth = col.s * (col.hs - y) - skirt(col.w)
    // Deep in the rock nothing can reach the surface; high in the air only the proud rock can.
    if (smooth > 2 * voxel || smooth < -(DISP_MAX + 2 * voxel)) return grid > smooth ? grid : smooth
    const rock = smooth + col.w * this.relief(x, y, z, col, voxel)
    return rock > grid ? rock : grid
  }

  value(x: number, y: number, z: number, voxel: number): number {
    return this.valueIn(x, y, z, this.column(x, z, scratch), voxel)
  }

  /**
   * The lowest height in a column where rock gives way to air going up: the floor under any
   * overhang. Scans up from inside the rock in quarter metres and refines by bisection.
   */
  floorAt(x: number, z: number, voxel: number): number {
    const col = this.column(x, z, { h: 0, hs: 0, hd: 0, s: 1, nx: 0, nz: 0, w: 0 })
    // Ordinary ground, and the skirt band where the rock dives under the drawn ground on purpose:
    // there the grid is the floor and the surface the player sees.
    if (col.w < 0.4) return col.h
    // The relief is never below the grid, so the column is rock just under it.
    let lo = col.h - 0.5
    let hi = lo
    for (;;) {
      hi = lo + 0.25
      if (this.valueIn(x, hi, z, col, voxel) <= 0) break
      lo = hi
    }
    for (let k = 0; k < 8; k++) {
      const mid = (lo + hi) * 0.5
      if (this.valueIn(x, mid, z, col, voxel) > 0) lo = mid
      else hi = mid
    }
    return lo
  }
}

/** How far the rock dives under the drawn ground at share `w`: 0 at 0, deepest near 0.1, 0 from 0.4. */
function skirt(w: number): number {
  if (w <= 0 || w >= 0.4) return 0
  const a = Math.min(1, w / 0.1), b = Math.min(1, Math.max(0, (w - 0.1) / 0.3))
  return SKIRT_DEPTH * a * a * (3 - 2 * a) * (1 - b * b * (3 - 2 * b))
}

const scratch: BrickColumn = { h: 0, hs: 0, hd: 0, s: 1, nx: 0, nz: 0, w: 0 }

export interface BrickMesh {
  /** Metres from (brickX0, 0, brickZ0), xyz. */
  positions: Float32Array
  /** Unit outward normals, xyz. */
  normals: Float32Array
  /** Rock's share at each vertex: 0 where the surface is the terrain's own, 1 on the cliff. */
  rock: Float32Array
  /** Triangles wound to face out of the rock. The same list feeds the drawn mesh and the collider. */
  indices: Uint32Array
  stats: { voxel: BrickVoxel; voxels: number; triangles: number; vertices: number; ms: number }
}

/**
 * The brick's vertical span in whole cubes: the 32 m slabs, counted from the world's y = 0, that
 * the surface can reach over the brick and one cell round it. A brick is meshed one cube at a
 * time so a level of detail is chosen by distance to the cube, not to a whole 250 m wall.
 */
export function brickSlabs(patch: BrickPatch): { first: number; last: number } {
  const { hMin, hMax } = groundSpan(patch)
  return { first: Math.floor((hMin - 1) / BRICK_SIZE), last: Math.floor((hMax + DISP_MAX + 1) / BRICK_SIZE) }
}

function groundSpan(patch: BrickPatch): { hMin: number; hMax: number } {
  const n = patch.n, cell = patch.cell
  // The ground the surface can reach: the brick and one cell round it.
  const a = PATCH_APRON - 1, b = PATCH_APRON + Math.round(BRICK_SIZE / cell) + 1
  let hMin = Infinity, hMax = -Infinity
  for (let j = a; j <= b; j++) {
    for (let i = a; i <= b; i++) {
      const h = patch.heights[j * n + i]
      if (h < hMin) hMin = h
      if (h > hMax) hMax = h
    }
  }
  return { hMin, hMax }
}

/**
 * Mesh one cube of a brick (slab `slab`, from brickSlabs) at one level of detail. The lattice runs
 * from one voxel before the cube to one voxel past it on every axis, on planes shared with every
 * neighbouring cube; the mesh keeps the quads whose edge starts inside the cube.
 */
export function buildBrick(patch: BrickPatch, voxel: BrickVoxel, slab: number, field = new BrickPatchField(patch)): BrickMesh {
  const start = performance.now()
  const perAxis = BRICK_SIZE / voxel
  const nx = perAxis + 2, ny = perAxis + 2, nz = perAxis + 2
  const y0 = slab * BRICK_SIZE - voxel
  const ox = patch.brickX0 - voxel, oz = patch.brickZ0 - voxel
  const values = new Float32Array(nx * ny * nz)
  const col: BrickColumn = { h: 0, hs: 0, hd: 0, s: 1, nx: 0, nz: 0, w: 0 }
  const colW = new Float32Array(nx * nz)
  for (let k = 0; k < nz; k++) {
    const z = oz + k * voxel
    for (let i = 0; i < nx; i++) {
      const x = ox + i * voxel
      field.column(x, z, col)
      colW[k * nx + i] = col.w
      const base = (k * ny) * nx + i
      // A column whose surface cannot reach this cube (judged along the normal, as the relief is,
      // and allowing for the skirt) is rock or air throughout: fill it plainly. This must agree
      // exactly with valueIn's early exit, or two cubes sharing a lattice plane disagree there.
      const hLo = col.h < col.hs ? col.h : col.hs, hHi = Math.max(col.hd, col.hs)
      if (col.w <= 0 || col.s * (y0 - hHi) > DISP_MAX + 2 * voxel || col.s * (hLo - (y0 + (ny - 1) * voxel)) > 2 * voxel + SKIRT_DEPTH) {
        for (let j = 0, fi = base; j < ny; j++, fi += nx) {
          // Exactly valueIn's early-out, so a lattice point two cubes share has one value.
          const y = y0 + j * voxel, b = col.s * (col.h - y)
          if (col.w <= 0) { values[fi] = b; continue }
          const k = skirt(col.w)
          const g = col.s * (col.hd - y) + col.w * PROUD_MIN - k, sm = col.s * (col.hs - y) - k
          values[fi] = g > sm ? g : sm
        }
        continue
      }
      for (let j = 0, fi = base; j < ny; j++, fi += nx) values[fi] = field.valueIn(x, y0 + j * voxel, z, col, voxel)
    }
  }
  const net = surfaceNets(values, nx, ny, nz, { x0: 1, x1: perAxis + 1, z0: 1, z1: perAxis + 1, y0: 1, y1: perAxis + 1 })

  // Rock's share at each vertex, bilinear on the lattice's columns.
  const total = net.positions.length / 3
  const share = new Float32Array(total)
  for (let v = 0; v < total; v++) {
    const px = net.positions[v * 3], pz = net.positions[v * 3 + 2]
    const i = Math.min(nx - 2, Math.floor(px)), k = Math.min(nz - 2, Math.floor(pz))
    const fx = px - i, fz = pz - k
    const r0 = colW[k * nx + i] + (colW[k * nx + i + 1] - colW[k * nx + i]) * fx
    const r1 = colW[(k + 1) * nx + i] + (colW[(k + 1) * nx + i + 1] - colW[(k + 1) * nx + i]) * fx
    share[v] = r0 + (r1 - r0) * fz
  }
  // Keep a quad (six indices) where any corner has rock; drop the rest, then the unused vertices.
  const src = net.indices
  const remap = new Int32Array(total).fill(-1)
  const kept: number[] = []
  let used = 0
  for (let q = 0; q < src.length; q += 6) {
    let w = 0
    for (let e = 0; e < 6; e++) { const s = share[src[q + e]]; if (s > w) w = s }
    if (w <= 0) continue
    for (let e = 0; e < 6; e++) {
      const v = src[q + e]
      if (remap[v] < 0) remap[v] = used++
      kept.push(remap[v])
    }
  }
  const positions = new Float32Array(used * 3), normals = new Float32Array(used * 3), rock = new Float32Array(used)
  const g = { x: 0, y: 0, z: 0 }
  for (let v = 0; v < total; v++) {
    const o = remap[v]
    if (o < 0) continue
    const px = net.positions[v * 3], py = net.positions[v * 3 + 1], pz = net.positions[v * 3 + 2]
    positions[o * 3] = (px - 1) * voxel
    positions[o * 3 + 1] = y0 + py * voxel
    positions[o * 3 + 2] = (pz - 1) * voxel
    fieldGradient(values, nx, ny, nz, px, py, pz, g)
    normals[o * 3] = -g.x
    normals[o * 3 + 1] = -g.y
    normals[o * 3 + 2] = -g.z
    rock[o] = share[v]
  }
  const indices = new Uint32Array(kept)
  return {
    positions, normals, rock, indices,
    stats: { voxel, voxels: nx * ny * nz, triangles: indices.length / 3, vertices: used, ms: performance.now() - start },
  }
}

/**
 * How far to lower each of the brick's grid nodes, row major in z, (BRICK_SIZE / cell + 1)
 * squared, metres, never above 0. A node whose share is 0 is never moved, so drivable ground and
 * the cells round it keep their heights. Elsewhere the node goes to CARVE_MARGIN under the lowest
 * floor found at it and half a cell round it, so the grid's triangles stay inside the rock.
 * Judged on the near level's field, the one with the most relief.
 */
export function brickCarve(patch: BrickPatch, field = new BrickPatchField(patch)): Float32Array {
  const cell = patch.cell, n = patch.n
  const per = Math.round(BRICK_SIZE / cell) + 1
  const out = new Float32Array(per * per)
  for (let j = 0; j < per; j++) {
    for (let i = 0; i < per; i++) {
      const pi = PATCH_APRON + i, pj = PATCH_APRON + j
      if (field.weights[pj * n + pi] <= 0) continue
      const x = patch.x0 + pi * cell, z = patch.z0 + pj * cell
      let floor = Infinity
      for (let dz = -0.5; dz <= 0.5; dz += 0.5) {
        for (let dx = -0.5; dx <= 0.5; dx += 0.5) {
          const f = field.floorAt(x + dx * cell, z + dz * cell, 1)
          // A neighbour's floor counts as it stands under this node's own slope.
          const rel = f - field.heightAt(x + dx * cell, z + dz * cell)
          if (rel < floor) floor = rel
        }
      }
      // Rock never under the grid needs no carve (the proud field guarantees it on cliffs). Where
      // a field dips under it (caves, S4), the grid goes CARVE_MARGIN below the lowest floor.
      out[j * per + i] = floor < 0 ? floor - CARVE_MARGIN : 0
    }
  }
  return out
}
