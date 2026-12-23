import { smoothstep } from '../noise'
import { floorAt, type CavernPlacement } from './cavernShape'
import type { NetMesh } from './surfaceNets'

/** Subdivide the exposed throat, where one voxel can span much of the
 * skyline. Share every split across both triangles, then relax the new
 * surface before sampling normals and clipping it to the original hill.
 * The driving floor and the buried perimeter keep their original vertices. */
export function roundSpringRim(
  mesh: NetMesh, c: CavernPlacement, pitch: number, s0: number, y0: number, t0: number,
): NetMesh {
  const { positions, indices } = mesh
  const count = positions.length / 3
  const weight = new Float32Array(count)
  for (let i = 0; i < count; i++) {
    const s = s0 + positions[i * 3] * pitch
    if (s < -2 || s > c.portal + 5) continue
    const height = y0 + positions[i * 3 + 1] * pitch - floorAt(c, s)
    const t = Math.abs(t0 + positions[i * 3 + 2] * pitch)
    const lip = smoothstep(c.portal, 0, s)
    const crown = c.tunnelHeight + 3.6 * lip
    const shoulder = c.tunnelHalf + 2.2 * lip
    weight[i] = smoothstep(0.8, 2, height) * smoothstep(crown + 2, crown, height)
      * smoothstep(shoulder + 2, shoulder, t) * smoothstep(c.portal + 5, c.portal + 2, s)
  }
  // Corner cutting on the shared net removes solitary spikes at saddles
  // without erasing the bedding steps further upstream.
  const sums = new Float32Array(positions.length)
  const degree = new Uint16Array(count)
  for (let pass = 0; pass < 3; pass++) {
    sums.fill(0)
    degree.fill(0)
    for (let i = 0; i < indices.length; i += 3) {
      for (let j = 0; j < 3; j++) {
        const a = indices[i + j], b = indices[i + (j + 1) % 3]
        if (!weight[a]) continue
        degree[a]++
        for (let k = 0; k < 3; k++) sums[3 * a + k] += positions[3 * b + k]
      }
    }
    for (let i = 0; i < count; i++) {
      if (!degree[i]) continue
      for (let k = i * 3; k < i * 3 + 3; k++) {
        positions[k] += weight[i] * 0.47 * (sums[k] / degree[i] - positions[k])
      }
    }
  }
  // Split edges only where the rim is visible. Across the transition a
  // single split turns a triangle into two, two splits into three.
  const points = Array.from(positions), triangles: number[] = []
  const edges = new Map<number, number>()
  const split = (a: number, b: number, opposite: number) => {
    if (weight[a] * weight[b] < 0.15) return -1
    const key = Math.min(a, b) * count + Math.max(a, b)
    let v = edges.get(key)
    if (v === undefined) {
      v = points.length / 3
      edges.set(key, v)
      for (let k = 0; k < 3; k++) points.push((positions[a * 3 + k] + positions[b * 3 + k]) * 0.5)
    }
    // Each opposite vertex contributes one eighth of a Loop edge stencil.
    for (let k = 0; k < 3; k++) {
      const mid = (positions[a * 3 + k] + positions[b * 3 + k]) * 0.5
      points[3 * v + k] += (positions[3 * opposite + k] - mid) * 0.125
    }
    return v
  }
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i], b = indices[i + 1], d = indices[i + 2]
    if (!(weight[a] || weight[b] || weight[d])) { triangles.push(a, b, d); continue }
    const ab = split(a, b, d), bd = split(b, d, a), da = split(d, a, b)
    if (ab >= 0 && bd >= 0 && da >= 0) {
      triangles.push(a, ab, da, ab, b, bd, da, bd, d, ab, bd, da)
    } else if (ab < 0 && bd < 0 && da < 0) triangles.push(a, b, d)
    else {
      const v = [a, b, d], m = [ab, bd, da]
      const j = m.findIndex((p, j) => p >= 0 && m[(j + 2) % 3] < 0)
      const next = (j + 1) % 3, last = (j + 2) % 3
      triangles.push(v[j], m[j], v[last])
      if (m[next] >= 0) triangles.push(m[j], v[next], m[next], m[j], m[next], v[last])
      else triangles.push(m[j], v[next], v[last])
    }
  }
  return { positions: new Float32Array(points), indices: new Uint32Array(triangles) }
}
