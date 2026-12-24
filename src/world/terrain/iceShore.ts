import { BufferAttribute, type BufferGeometry } from 'three/webgpu'
import { type Steps, finishSteps } from '../../core/steps'
import { ZONE_WIND } from './elevationZones'
import type { HeightSampler } from './sampler'

/** Reference fetch in metres for the coast and small pools. */
export const SHORE_REACH = 8
/** Linear albedo and roughness at the common snow and ice contact. */
export const SHORE_SNOW = [0.76, 0.83, 0.91] as const
export const SHORE_ROUGHNESS = 0.51

type Segment = { x: number; z: number; dx: number; dz: number; inv: number; drift: number }

/**
 * Local contour of the raw heightfield at the level of a still body. A shallow
 * underwater shelf can be a long way from land, so depth alone is insufficient.
 * Cache only tiles visited by the mesh, with an overlap for the nearest segment.
 */
export class IceShore {
  private readonly tiles = new Map<number, Segment[]>()
  private readonly coast = new Map<number, Int16Array>()

  constructor(private readonly ground: HeightSampler, readonly level: number, private readonly reach = SHORE_REACH) {}

  private tile(tx: number, tz: number): Segment[] {
    const key = tx * 65536 + tz
    const hit = this.tiles.get(key)
    if (hit) return hit
    const segments: Segment[] = []
    const cell = this.ground.data.cell
    const edge = (x: number, z: number, step: number, a: number, b: number, c: number) => {
      // Right triangle, with the right angle at (x,z). The second half of
      // each heightfield cell has both axes reversed.
      if ((a < 0) === (b < 0) && (a < 0) === (c < 0)) return
      const start = (a < 0) !== (b < 0)
      const end = (a < 0) !== (c < 0)
      const bc = start && end ? 0 : b / (b - c)
      const u = start ? a / (a - b) : 1 - bc, v = start ? 0 : bc
      const dx = ((end ? 0 : 1 - bc) - u) * step
      const dz = ((end ? a / (a - c) : bc) - v) * step
      const len2 = dx * dx + dz * dz
      if (len2 < 1e-10) return
      const gx = (a - b) / step, gz = (a - c) / step
      const up = 1 / Math.sqrt(1 + gx * gx + gz * gz)
      const lee = (gx * ZONE_WIND[0] + gz * ZONE_WIND[1]) * up
      const drift = Math.max(0, Math.min(1, (up - 0.55) * 1.4 + lee * 0.72))
      segments.push({ x: x + u * step, z: z + v * step, dx, dz, inv: 1 / len2, drift })
    }
    const x0 = (tx * 2 - 1) * this.reach, z0 = (tz * 2 - 1) * this.reach
    for (let z = Math.floor(z0 / cell) * cell; z < z0 + 4 * this.reach; z += cell) {
      for (let x = Math.floor(x0 / cell) * cell; x < x0 + 4 * this.reach; x += cell) {
        const a = this.ground.heightAt(x, z) - this.level
        const b = this.ground.heightAt(x + cell, z) - this.level
        const c = this.ground.heightAt(x, z + cell) - this.level
        const d = this.ground.heightAt(x + cell, z + cell) - this.level
        edge(x, z, cell, a, b, c)
        edge(x + cell, z + cell, -cell, d, c, b)
      }
    }
    // Bound memory even on a long flight around a wrapping sea.
    if (this.tiles.size >= 512) this.tiles.delete(this.tiles.keys().next().value!)
    this.tiles.set(key, segments)
    return segments
  }

  write(out: BufferAttribute, i: number, x: number, z: number, y = this.level) {
    const segments = this.tile(Math.floor(x / (2 * this.reach)), Math.floor(z / (2 * this.reach)))
    this.measure(out, i, segments, x, z, y)
  }

  private measure(out: BufferAttribute, i: number, segments: Segment[], x: number, z: number, y: number) {
    let best = this.reach * this.reach, drift = 0
    for (const s of segments) {
      const u = x - s.x, v = z - s.z
      const t = Math.max(0, Math.min(1, (u * s.dx + v * s.dz) * s.inv))
      const dx = u - s.dx * t, dz = v - s.dz * t
      const d2 = dx * dx + dz * dz
      if (d2 < best) { best = d2; drift = s.drift }
    }
    const depth = y - this.ground.heightAt(x, z)
    // Seated lake lips can descend below the surveyed water plane.
    const distance = y < this.level ? Math.min(Math.sqrt(best), Math.abs(depth)) : Math.sqrt(best)
    out.setXY(i, (depth < 0 ? -distance : distance) / this.reach, drift)
  }

  // Moving sea grids revisit the same coast on every snap. Bake a metre
  // lattice per tile once, including a shared border for the morphed vertices.
  // Uniform tiles need only one pair. The cache holds at most 578 KiB of pairs.
  writeSea(out: Int16Array, i: number, x: number, z: number) {
    const size = 2 * SHORE_REACH, stride = size + 1
    const tx = Math.floor(x / size), tz = Math.floor(z / size)
    const key = tx * 65536 + tz
    const x0 = tx * size, z0 = tz * size
    let a = this.coast.get(key)
    if (!a) {
      const segments = this.tile(tx, tz)
      this.tiles.delete(key) // Only the baked pairs need to survive a snap.
      const field = iceShoreAttribute(segments.length ? stride * stride : 1)
      if (segments.length) {
        for (let j = 0; j <= size; j++) for (let k = 0; k <= size; k++) {
          this.measure(field, j * stride + k, segments, x0 + k, z0 + j, this.level)
        }
      } else if (this.ground.heightAt(x0, z0) > this.level) field.setX(0, -1)
      a = field.array as Int16Array
      if (this.coast.size >= 512) this.coast.delete(this.coast.keys().next().value!)
      this.coast.set(key, a)
    }
    if (a.length === 2) {
      out[i * 2] = a[0]
      out[i * 2 + 1] = 0
      return
    }
    const u = x - x0, v = z - z0, ix = Math.floor(u), iz = Math.floor(v)
    const fx = u - ix, fz = v - iz, lo = 2 * (iz * stride + ix), hi = lo + 2 * stride
    for (let c = 0; c < 2; c++) {
      const top = a[lo + c] * (1 - fx) + a[lo + c + 2] * fx
      const bottom = a[hi + c] * (1 - fx) + a[hi + c + 2] * fx
      out[i * 2 + c] = Math.round(top * (1 - fz) + bottom * fz)
    }
  }
}

/** Four bytes per vertex. Neutral on the horizon apron and on non-basin ice. */
export function iceShoreAttribute(count: number): BufferAttribute {
  const a = new BufferAttribute(new Int16Array(count * 2), 2, true)
  for (let i = 0; i < count; i++) a.setX(i, 1)
  return a
}

export function bakeIceShore(geometry: BufferGeometry, ground?: HeightSampler) {
  finishSteps(iceShoreSteps(geometry, ground))
}

/** `bakeIceShore` in steps, for ice replaced in play (#1034). */
export function* iceShoreSteps(geometry: BufferGeometry, ground?: HeightSampler): Steps<void> {
  const p = geometry.getAttribute('position')
  const shore = iceShoreAttribute(p.count)
  if (ground && p.count) {
    // buildStillSurface stores the centre first and the outer ring last.
    // Scale the signed distance by the basin's fetch so a broad drift can
    // reach across a large tarn without covering the middle of small pools.
    const radius = Math.hypot(p.getX(p.count - 1) - p.getX(0), p.getZ(p.count - 1) - p.getZ(0))
    const reach = Math.max(SHORE_REACH, Math.min(radius * 0.45, 24))
    const field = new IceShore(ground, p.getY(0), reach)
    for (let i = 0; i < p.count; i++) {
      if (i % 64 === 0) yield
      field.write(shore, i, p.getX(i), p.getZ(i), p.getY(i))
    }
  }
  geometry.setAttribute('iceShore', shore)
}
