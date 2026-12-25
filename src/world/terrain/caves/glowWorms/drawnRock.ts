/**
 * A cave's rock as it is drawn, for what hangs on it (#1003). Pure: no three, no GPU.
 *
 * The rock is meshed from the cave's field on a metre grid (cavernVolume.ts), which rounds it off: the
 * drawn roof stands up to 40 cm from the field's, more at a ledge. A light hung on the field is behind
 * the drawn rock, cut in half by it, or adrift under it, and light laid on the field misses the rock.
 * So the same mesher is run on the same grid here, a tile at a time and only where it is asked for.
 *
 * The one metre grid is the near rock's. The far rock's is two, and is first drawn well past the
 * distance a colony is (LOD_DISTANCE in Caverns.ts, GLOW_WORM_REACH in material.ts).
 */
import type { TerrainData } from '../../generate'
import { type CavernPlacement, rockFieldColumn, toWorld } from '../cavernShape'
import { cavernGroundPlan, cavernRoofAt } from '../cavernVolume'
import { surfaceNets } from '../surfaceNets'

/** Side of a tile (m). */
export const TILE = 8
/** Grid nodes across a tile's field: one cell more on every side, as a cell's quads reach into its neighbours. */
const N = TILE + 3

const _w = { x: 0, z: 0 }

/** A place on a roof: its height, and the rock's normal there along the plan's s, up and t. */
export interface Roof { y: number; ns: number; nu: number; nt: number }

export class RockTile {
  /** Triangles by the square metre of plan they lie over. */
  private readonly over: number[][] = Array.from({ length: N * N }, () => [])
  /** Vertex normals, out of the rock into the air. */
  readonly normals: Float32Array

  /** `positions` are metres from (s0, y0, t0) in the cavern's plan. */
  constructor(readonly s0: number, readonly y0: number, readonly t0: number, readonly positions: Float32Array, readonly indices: Uint32Array) {
    const p = positions, normals = this.normals = new Float32Array(p.length)
    for (let q = 0; q < indices.length; q += 3) {
      const a = indices[q] * 3, b = indices[q + 1] * 3, d = indices[q + 2] * 3
      const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2]
      const vx = p[d] - p[a], vy = p[d + 1] - p[a + 1], vz = p[d + 2] - p[a + 2]
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx
      for (const v of [a, b, d]) { normals[v] += nx; normals[v + 1] += ny; normals[v + 2] += nz }
      const x0 = Math.floor(Math.min(p[a], p[b], p[d])), x1 = Math.floor(Math.max(p[a], p[b], p[d]))
      const z0 = Math.floor(Math.min(p[a + 2], p[b + 2], p[d + 2])), z1 = Math.floor(Math.max(p[a + 2], p[b + 2], p[d + 2]))
      for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) this.over[Math.min(N - 1, z) * N + Math.min(N - 1, x)].push(q)
    }
    for (let v = 0; v < normals.length; v += 3) {
      const l = Math.hypot(normals[v], normals[v + 1], normals[v + 2]) || 1
      normals[v] /= l; normals[v + 1] /= l; normals[v + 2] /= l
    }
  }

  /** Whether the triangle starting at index `q` is this tile's own, not its margin's. */
  owns(q: number): boolean {
    const p = this.positions, ix = this.indices
    const x = (p[ix[q] * 3] + p[ix[q + 1] * 3] + p[ix[q + 2] * 3]) / 3, z = (p[ix[q] * 3 + 2] + p[ix[q + 1] * 3 + 2] + p[ix[q + 2] * 3 + 2]) / 3
    return x >= 1 && x < TILE + 1 && z >= 1 && z < TILE + 1
  }

  /** The first roof over plan point (s, t) above height `from`. False where `from` is not in open air under one. */
  roofOver(s: number, t: number, from: number, out: Roof): boolean {
    const p = this.positions, n = this.normals, ix = this.indices, x = s - this.s0, z = t - this.t0
    let found = Infinity, roof = false
    for (const q of this.over[Math.floor(z) * N + Math.floor(x)]) {
      const a = ix[q] * 3, b = ix[q + 1] * 3, d = ix[q + 2] * 3
      const bx = p[b] - p[a], bz = p[b + 2] - p[a + 2], dx = p[d] - p[a], dz = p[d + 2] - p[a + 2], det = bx * dz - dx * bz
      if (Math.abs(det) < 1e-9) continue
      const e = ((x - p[a]) * dz - dx * (z - p[a + 2])) / det, f = (bx * (z - p[a + 2]) - (x - p[a]) * bz) / det
      if (e < -1e-6 || f < -1e-6 || e + f > 1 + 1e-6) continue
      const y = this.y0 + p[a + 1] + e * (p[b + 1] - p[a + 1]) + f * (p[d + 1] - p[a + 1])
      if (y <= from || y >= found) continue
      found = y
      // Wound to face the air, a triangle seen from below turns the other way about than one seen from above.
      roof = det > 0
      const g = 1 - e - f
      out.ns = g * n[a] + e * n[b] + f * n[d]
      out.nu = g * n[a + 1] + e * n[b + 1] + f * n[d + 1]
      out.nt = g * n[a + 2] + e * n[b + 2] + f * n[d + 2]
    }
    if (!roof) return false
    const l = Math.hypot(out.ns, out.nu, out.nt) || 1
    out.y = found
    out.ns /= l; out.nu /= l; out.nt /= l
    return true
  }
}

export class DrawnRock {
  private readonly tiles = new Map<number, RockTile>()
  private readonly s0: number
  private readonly t0: number
  private readonly y0: number
  private readonly ny: number

  constructor(private readonly data: TerrainData, private readonly c: CavernPlacement) {
    const { s0, t0, y0, yTop } = cavernGroundPlan(data, c)
    this.s0 = s0; this.t0 = t0; this.y0 = y0
    this.ny = Math.ceil(yTop - y0) + 1
  }

  /** The tile over plan point (s, t), made if it is new, in slices: a row of the grid between yields. */
  *over(s: number, t: number): Generator<undefined, RockTile, unknown> {
    const ti = Math.floor((s - this.s0) / TILE), tj = Math.floor((t - this.t0) / TILE), key = (ti + 512) * 4096 + tj + 512
    const made = this.tiles.get(key)
    if (made) return made
    const { c, data, ny } = this
    const s0 = this.s0 + ti * TILE - 1, t0 = this.t0 + tj * TILE - 1
    const field = new Float32Array(N * ny * N)
    for (let k = 0; k < N; k++) {
      for (let i = 0; i < N; i++) {
        toWorld(c, s0 + i, t0 + k, _w)
        rockFieldColumn(c, s0 + i, t0 + k, this.y0, 1, ny, cavernRoofAt(data, c, _w.x, _w.z), field, k * ny * N + i, N)
      }
      yield
    }
    const { positions, indices } = surfaceNets(field, N, ny, N)
    const tile = new RockTile(s0, this.y0, t0, positions, indices)
    this.tiles.set(key, tile)
    yield
    return tile
  }
}
