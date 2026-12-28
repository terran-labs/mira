/**
 * Height and normal queries on the generated grid, matching the Rapier heightfield exactly.
 *
 * Rapier (parry) splits every cell into two triangles along the anti-diagonal from
 * (ix + 1, iz) to (ix, iz + 1); tests/world measured this against rays (the other diagonal
 * is off by up to half a metre, bilinear by a quarter). Interpolating on the same
 * triangles means `heightAt` returns the height the physics collides with, to float precision.
 *
 * The world wraps: the grid is one tile of a torus, and any (x, z) is first brought into the
 * tile with `wrapCoord`, so heights and normals repeat every `size` metres. The last row and
 * column of samples are the same world line as the first (see `sealSeam`).
 */
import { wrapCoord } from '../../../shared/wrap'
import type { TerrainData } from './generate'

export interface Vec3Like {
  x: number
  y: number
  z: number
}

export class HeightSampler {
  private _data: TerrainData | null = null
  private _heights!: Float32Array
  private _cell = 1
  private _invCell = 1
  private _cellSq = 1
  private _n = 0
  private _maxIdx = 0
  private _size = 0
  private _half = 0

  constructor(public data: TerrainData) {
    this._sync(data)
  }

  private _sync(data: TerrainData): void {
    this._data = data
    this._heights = data.heights
    this._cell = data.cell
    this._invCell = 1 / data.cell
    this._cellSq = data.cell * data.cell
    this._n = data.resolution
    this._maxIdx = data.resolution - 2
    this._size = data.size
    this._half = data.size * 0.5
  }

  /** A plan passed over this place without asking its height: what stands there, a road or a plant, decided. Only `NotingSampler` (groundTiles.ts) listens. */
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  note(_x: number, _z: number, _reach = 0): void {}

  heightAt(x: number, z: number): number {
    if (!Number.isFinite(x) || !Number.isFinite(z)) return 0
    const data = this.data
    if (data !== this._data) this._sync(data)
    const half = this._half
    const invCell = this._invCell
    const wx = x >= -half && x < half ? x : wrapCoord(x, this._size)
    const wz = z >= -half && z < half ? z : wrapCoord(z, this._size)
    const gx = (wx + half) * invCell
    const gz = (wz + half) * invCell
    // Rounding can land just outside [0, maxIdx]; clamp both bounds so grid reads never underflow.
    const maxIdx = this._maxIdx
    const ix = gx <= 0 ? 0 : gx > maxIdx ? maxIdx : gx | 0
    const iz = gz <= 0 ? 0 : gz > maxIdx ? maxIdx : gz | 0
    const fx = gx <= 0 ? 0 : gx > maxIdx + 1 ? 1 : gx - ix
    const fz = gz <= 0 ? 0 : gz > maxIdx + 1 ? 1 : gz - iz
    const h = this._heights
    const n = this._n
    const i = iz * n + ix
    const h10 = h[i + 1] // x + 1
    const h01 = h[i + n] // z + 1
    if (fx + fz <= 1) {
      const h00 = h[i]
      return h00 + (h10 - h00) * fx + (h01 - h00) * fz
    }
    const h11 = h[i + n + 1]
    return h11 + (h01 - h11) * (1 - fx) + (h10 - h11) * (1 - fz)
  }

  /** Face normal of the collider triangle under (x, z). */
  normalAt<T extends Vec3Like>(x: number, z: number, out: T): T {
    if (!Number.isFinite(x) || !Number.isFinite(z)) {
      out.x = 0; out.y = 1; out.z = 0
      return out
    }
    const data = this.data
    if (data !== this._data) this._sync(data)
    const c = this._cell
    const half = this._half
    const invCell = this._invCell
    const wx = x >= -half && x < half ? x : wrapCoord(x, this._size)
    const wz = z >= -half && z < half ? z : wrapCoord(z, this._size)
    const gx = (wx + half) * invCell
    const gz = (wz + half) * invCell
    const maxIdx = this._maxIdx
    const ix = gx <= 0 ? 0 : gx > maxIdx ? maxIdx : gx | 0
    const iz = gz <= 0 ? 0 : gz > maxIdx ? maxIdx : gz | 0
    const fx = gx <= 0 ? 0 : gx > maxIdx + 1 ? 1 : gx - ix
    const fz = gz <= 0 ? 0 : gz > maxIdx + 1 ? 1 : gz - iz
    const h = this._heights
    const n = this._n
    const i = iz * n + ix
    let dx: number
    let dz: number
    if (fx + fz <= 1) {
      const h00 = h[i]
      dx = h[i + 1] - h00
      dz = h[i + n] - h00
    } else {
      const h11 = h[i + n + 1]
      dx = h11 - h[i + n]
      dz = h11 - h[i + 1]
    }
    const inv = 1 / Math.sqrt(dx * dx + this._cellSq + dz * dz)
    out.x = -dx * inv
    out.y = c * inv
    out.z = -dz * inv
    return out
  }

  /** Combined height and collider-triangle face normal in a single grid lookup (zero allocations). */
  heightAndNormalAt<T extends Vec3Like>(x: number, z: number, out: T): number {
    if (!Number.isFinite(x) || !Number.isFinite(z)) {
      out.x = 0; out.y = 1; out.z = 0
      return 0
    }
    const data = this.data
    if (data !== this._data) this._sync(data)
    const c = this._cell
    const half = this._half
    const invCell = this._invCell
    const wx = x >= -half && x < half ? x : wrapCoord(x, this._size)
    const wz = z >= -half && z < half ? z : wrapCoord(z, this._size)
    const gx = (wx + half) * invCell
    const gz = (wz + half) * invCell
    const maxIdx = this._maxIdx
    const ix = gx <= 0 ? 0 : gx > maxIdx ? maxIdx : gx | 0
    const iz = gz <= 0 ? 0 : gz > maxIdx ? maxIdx : gz | 0
    const fx = gx <= 0 ? 0 : gx > maxIdx + 1 ? 1 : gx - ix
    const fz = gz <= 0 ? 0 : gz > maxIdx + 1 ? 1 : gz - iz
    const h = this._heights
    const n = this._n
    const i = iz * n + ix
    let y: number
    let dx: number
    let dz: number
    if (fx + fz <= 1) {
      const h00 = h[i]
      dx = h[i + 1] - h00
      dz = h[i + n] - h00
      y = h00 + dx * fx + dz * fz
    } else {
      const h10 = h[i + 1]
      const h01 = h[i + n]
      const h11 = h[i + n + 1]
      dx = h11 - h01
      dz = h11 - h10
      y = h11 - dx * (1 - fx) - dz * (1 - fz)
    }
    const inv = 1 / Math.sqrt(dx * dx + this._cellSq + dz * dz)
    out.x = -dx * inv
    out.y = c * inv
    out.z = -dz * inv
    return y
  }

  /** Grid sample by index, clamped. */
  sample(ix: number, iz: number): number {
    const data = this.data
    if (data !== this._data) this._sync(data)
    const n = this._n
    if (!(n > 0)) return 0
    const cx = Number.isFinite(ix) ? (ix < 0 ? 0 : ix >= n ? n - 1 : ix | 0) : 0
    const cz = Number.isFinite(iz) ? (iz < 0 ? 0 : iz >= n ? n - 1 : iz | 0) : 0
    return this._heights[cz * n + cx]
  }
}

function sealGrid(h: Float32Array, n: number): number {
  let worst = 0
  const last = n - 1
  for (let i = 0; i < n; i++) {
    const a = i * n, b = a + last
    const ha = h[a], m = (ha + h[b]) * 0.5
    const diff = ha > m ? ha - m : m - ha
    if (diff > worst) worst = diff
    h[a] = m
    h[b] = m
  }
  const bottom = last * n
  for (let i = 0; i < n; i++) {
    const b = bottom + i
    const ha = h[i], m = (ha + h[b]) * 0.5
    const diff = ha > m ? ha - m : m - ha
    if (diff > worst) worst = diff
    h[i] = m
    h[b] = m
  }
  return worst
}

/**
 * Make the tile's far row and column the exact copy of its first, since sample n - 1 lies
 * at +size / 2, the image of -size / 2. Each pair is set to its mean, columns first, then
 * rows, so the four corners end equal. The shading masks are sealed the same way. Returns
 * the largest change made to any height, in metres.
 */
export function sealSeam(data: TerrainData): number {
  const n = data.resolution
  sealGrid(data.volcanic, n)
  sealGrid(data.roadDist, n)
  return sealGrid(data.heights, n)
}
