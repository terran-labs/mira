import type * as THREE from 'three/webgpu'

/**
 * A body's surface as a flat list of triangles, for fittings that must sit on it: rays and
 * nearest point queries, brute force over a pre-filtered neighbourhood. The body has a few
 * thousand triangles and a fitting asks a few dozen questions, so no tree is needed.
 */
export type V3 = [number, number, number]
export interface Hit { point: V3; normal: V3 }

let filterScratch = new Float32Array(0)
function ensureScratch(len: number): Float32Array {
  if (filterScratch.length < len) filterScratch = new Float32Array(len)
  return filterScratch
}

export class Surface {
  /** Nine floats a triangle. */
  constructor(readonly tris: Float32Array) {}

  static from(geometries: THREE.BufferGeometry[]): Surface {
    let n = 0
    for (let gi = 0; gi < geometries.length; gi++) {
      const g = geometries[gi]
      n += (g.index ? g.index.count : g.attributes.position.count) / 3
    }
    const out = new Float32Array(n * 9)
    let o = 0
    for (let gi = 0; gi < geometries.length; gi++) {
      const g = geometries[gi]
      const p = g.attributes.position, idx = g.index
      const posArr = p.array
      if (idx) {
        const idxArr = idx.array, count = idx.count
        for (let k = 0; k < count; k++) {
          const i3 = idxArr[k] * 3
          out[o++] = posArr[i3]; out[o++] = posArr[i3 + 1]; out[o++] = posArr[i3 + 2]
        }
      } else {
        const len = p.count * 3
        for (let k = 0; k < len; k++) out[o++] = posArr[k]
      }
    }
    return new Surface(out)
  }

  /** The triangles with any corner within `r` of `c`. */
  near(c: V3, r: number): Surface {
    const r2 = r * r, t = this.tris, len = t.length
    const scratch = ensureScratch(len)
    const cx = c[0], cy = c[1], cz = c[2]
    let o = 0
    for (let i = 0; i < len; i += 9) {
      const dx0 = t[i] - cx, dy0 = t[i + 1] - cy, dz0 = t[i + 2] - cz
      let hit = dx0 * dx0 + dy0 * dy0 + dz0 * dz0 < r2
      if (!hit) {
        const dx1 = t[i + 3] - cx, dy1 = t[i + 4] - cy, dz1 = t[i + 5] - cz
        hit = dx1 * dx1 + dy1 * dy1 + dz1 * dz1 < r2
      }
      if (!hit) {
        const dx2 = t[i + 6] - cx, dy2 = t[i + 7] - cy, dz2 = t[i + 8] - cz
        hit = dx2 * dx2 + dy2 * dy2 + dz2 * dz2 < r2
      }
      if (hit) {
        scratch[o] = t[i]; scratch[o + 1] = t[i + 1]; scratch[o + 2] = t[i + 2]
        scratch[o + 3] = t[i + 3]; scratch[o + 4] = t[i + 4]; scratch[o + 5] = t[i + 5]
        scratch[o + 6] = t[i + 6]; scratch[o + 7] = t[i + 7]; scratch[o + 8] = t[i + 8]
        o += 9
      }
    }
    return new Surface(scratch.slice(0, o))
  }

  /**
   * The triangles whose AABB overlaps `[minX..maxX] x [minY..maxY] x [minZ..maxZ]`.
   * Conservative (never drops a triangle that intersects the box), so any ray segment
   * enclosed in the box returns the exact same hit and normal as on the full surface.
   */
  nearBox(minX: number, minY: number, minZ: number, maxX: number, maxY: number, maxZ: number): Surface {
    const t = this.tris, len = t.length
    const scratch = ensureScratch(len)
    let o = 0
    for (let i = 0; i < len; i += 9) {
      const ax = t[i], bx = t[i + 3], cx = t[i + 6]
      if ((ax < minX && bx < minX && cx < minX) || (ax > maxX && bx > maxX && cx > maxX)) continue
      const ay = t[i + 1], by = t[i + 4], cy = t[i + 7]
      if ((ay < minY && by < minY && cy < minY) || (ay > maxY && by > maxY && cy > maxY)) continue
      const az = t[i + 2], bz = t[i + 5], cz = t[i + 8]
      if ((az < minZ && bz < minZ && cz < minZ) || (az > maxZ && bz > maxZ && cz > maxZ)) continue
      scratch[o] = ax; scratch[o + 1] = ay; scratch[o + 2] = az
      scratch[o + 3] = bx; scratch[o + 4] = by; scratch[o + 5] = bz
      scratch[o + 6] = cx; scratch[o + 7] = cy; scratch[o + 8] = cz
      o += 9
    }
    return new Surface(scratch.slice(0, o))
  }

  /** First crossing of the ray o + s d, 0 <= s <= max, either face (Moller and Trumbore). */
  ray(o: V3, d: V3, max = Infinity): Hit | undefined {
    const t = this.tris, len = t.length
    const ox = o[0], oy = o[1], oz = o[2]
    const dx = d[0], dy = d[1], dz = d[2]
    let best = max, bestI = -1
    const bounded = max < Infinity
    const eps = 1e-6
    let rMinX = -Infinity, rMaxX = Infinity
    let rMinY = -Infinity, rMaxY = Infinity
    let rMinZ = -Infinity, rMaxZ = Infinity
    if (bounded) {
      const ex = ox + dx * max, ey = oy + dy * max, ez = oz + dz * max
      rMinX = (ox < ex ? ox : ex) - eps; rMaxX = (ox > ex ? ox : ex) + eps
      rMinY = (oy < ey ? oy : ey) - eps; rMaxY = (oy > ey ? oy : ey) + eps
      rMinZ = (oz < ez ? oz : ez) - eps; rMaxZ = (oz > ez ? oz : ez) + eps
    }
    for (let i = 0; i < len; i += 9) {
      const ax = t[i], bx = t[i + 3], cx = t[i + 6]
      if (bounded && ((ax < rMinX && bx < rMinX && cx < rMinX) || (ax > rMaxX && bx > rMaxX && cx > rMaxX))) continue
      const ay = t[i + 1], by = t[i + 4], cy = t[i + 7]
      if (bounded && ((ay < rMinY && by < rMinY && cy < rMinY) || (ay > rMaxY && by > rMaxY && cy > rMaxY))) continue
      const az = t[i + 2], bz = t[i + 5], cz = t[i + 8]
      if (bounded && ((az < rMinZ && bz < rMinZ && cz < rMinZ) || (az > rMaxZ && bz > rMaxZ && cz > rMaxZ))) continue
      const e1x = bx - ax, e1y = by - ay, e1z = bz - az
      const e2x = cx - ax, e2y = cy - ay, e2z = cz - az
      const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x
      const det = e1x * px + e1y * py + e1z * pz
      if (det > -1e-12 && det < 1e-12) continue
      const invDet = 1 / det
      const tvx = ox - ax, tvy = oy - ay, tvz = oz - az
      const u = (tvx * px + tvy * py + tvz * pz) * invDet
      if (u < 0 || u > 1) continue
      const qx = tvy * e1z - tvz * e1y, qy = tvz * e1x - tvx * e1z, qz = tvx * e1y - tvy * e1x
      const v = (dx * qx + dy * qy + dz * qz) * invDet
      if (v < 0 || u + v > 1) continue
      const s = (e2x * qx + e2y * qy + e2z * qz) * invDet
      if (s >= 0 && s < best) {
        best = s; bestI = i
        if (bounded) {
          const ex = ox + dx * best, ey = oy + dy * best, ez = oz + dz * best
          rMinX = (ox < ex ? ox : ex) - eps; rMaxX = (ox > ex ? ox : ex) + eps
          rMinY = (oy < ey ? oy : ey) - eps; rMaxY = (oy > ey ? oy : ey) + eps
          rMinZ = (oz < ez ? oz : ez) - eps; rMaxZ = (oz > ez ? oz : ez) + eps
        }
      }
    }
    if (bestI < 0) return undefined
    const ax = t[bestI], ay = t[bestI + 1], az = t[bestI + 2]
    const e1x = t[bestI + 3] - ax, e1y = t[bestI + 4] - ay, e1z = t[bestI + 5] - az
    const e2x = t[bestI + 6] - ax, e2y = t[bestI + 7] - ay, e2z = t[bestI + 8] - az
    const nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x
    const nl = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1
    const invNl = 1 / nl
    return {
      point: [ox + dx * best, oy + dy * best, oz + dz * best],
      normal: [nx * invNl, ny * invNl, nz * invNl],
    }
  }

  /** Nearest point on the surface, with its face normal (Ericson, Real-Time Collision Detection 5.1.5). */
  nearest(p: V3): Hit | undefined {
    const t = this.tris, len = t.length
    const px = p[0], py = p[1], pz = p[2]
    let best = Infinity, bestI = -1
    let bx = 0, by = 0, bz = 0
    for (let i = 0; i < len; i += 9) {
      const ax = t[i], ay = t[i + 1], az = t[i + 2]
      const b0x = t[i + 3], b0y = t[i + 4], b0z = t[i + 5]
      const c0x = t[i + 6], c0y = t[i + 7], c0z = t[i + 8]
      const abx = b0x - ax, aby = b0y - ay, abz = b0z - az
      const acx = c0x - ax, acy = c0y - ay, acz = c0z - az
      const apx = px - ax, apy = py - ay, apz = pz - az
      const d1 = abx * apx + aby * apy + abz * apz
      const d2 = acx * apx + acy * apy + acz * apz
      let qx: number, qy: number, qz: number
      if (d1 <= 0 && d2 <= 0) {
        qx = ax; qy = ay; qz = az
      } else {
        const bpx = px - b0x, bpy = py - b0y, bpz = pz - b0z
        const d3 = abx * bpx + aby * bpy + abz * bpz
        const d4 = acx * bpx + acy * bpy + acz * bpz
        if (d3 >= 0 && d4 <= d3) {
          qx = b0x; qy = b0y; qz = b0z
        } else {
          const vc = d1 * d4 - d3 * d2
          if (vc <= 0 && d1 >= 0 && d3 <= 0) {
            const v = d1 / (d1 - d3)
            qx = ax + abx * v; qy = ay + aby * v; qz = az + abz * v
          } else {
            const cpx = px - c0x, cpy = py - c0y, cpz = pz - c0z
            const d5 = abx * cpx + aby * cpy + abz * cpz
            const d6 = acx * cpx + acy * cpy + acz * cpz
            if (d6 >= 0 && d5 <= d6) {
              qx = c0x; qy = c0y; qz = c0z
            } else {
              const vb = d5 * d2 - d1 * d6
              if (vb <= 0 && d2 >= 0 && d6 <= 0) {
                const w = d2 / (d2 - d6)
                qx = ax + acx * w; qy = ay + acy * w; qz = az + acz * w
              } else {
                const va = d3 * d6 - d5 * d4
                if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
                  const w = (d4 - d3) / ((d4 - d3) + (d5 - d6))
                  qx = b0x + (c0x - b0x) * w; qy = b0y + (c0y - b0y) * w; qz = b0z + (c0z - b0z) * w
                } else {
                  const den = 1 / (va + vb + vc), v = vb * den, w = vc * den
                  qx = ax + abx * v + acx * w; qy = ay + aby * v + acy * w; qz = az + abz * v + acz * w
                }
              }
            }
          }
        }
      }
      const dx = px - qx, dy = py - qy, dz = pz - qz
      const d2s = dx * dx + dy * dy + dz * dz
      if (d2s < best) { best = d2s; bestI = i; bx = qx; by = qy; bz = qz }
    }
    if (bestI < 0) return undefined
    const ax = t[bestI], ay = t[bestI + 1], az = t[bestI + 2]
    const e1x = t[bestI + 3] - ax, e1y = t[bestI + 4] - ay, e1z = t[bestI + 5] - az
    const e2x = t[bestI + 6] - ax, e2y = t[bestI + 7] - ay, e2z = t[bestI + 8] - az
    const nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x
    const nl = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1
    const invNl = 1 / nl
    return { point: [bx, by, bz], normal: [nx * invNl, ny * invNl, nz * invNl] }
  }
}
