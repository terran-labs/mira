import * as THREE from 'three/webgpu'
import type { HeightSampler } from './sampler'
import type { TerrainOutcropping } from './TerrainOutcroppings'

// The inset must end on the actual ground triangles. Two points sampled
// on the sand do not imply that the straight line between them touches it.
export function stitchMarsRim(site: TerrainOutcropping, sampler: HeightSampler, count: number,
  positions: number[], surface: number[], indices: number[]) {
  const c = Math.cos(site.yaw), s = Math.sin(site.yaw)
  const { cell, size } = sampler.data
  const grid = (i: number) => {
    const u = positions[3 * i] * site.sx, v = positions[3 * i + 2] * site.sz
    const x = (site.x + c * u + s * v + size / 2) / cell
    const z = (site.z + c * v - s * u + size / 2) / cell
    return [x, z, x + z]
  }
  const rim = Array.from({ length: count }, (_, i) => i)
  const edges = rim.map(i => {
    const j = (i + 1) % count
    const a = grid(i), b = grid(j)
    const ts: number[] = []
    // Lattice columns, rows and the anti-diagonal used by HeightSampler.
    for (let k = 0; k < 3; k++) {
      const lo = Math.min(a[k], b[k]), hi = Math.max(a[k], b[k])
      for (let line = Math.floor(lo) + 1; line < hi; line++) ts.push((line - a[k]) / (b[k] - a[k]))
    }
    const path = [i]
    let previous = 0
    for (const t of ts.sort((x, y) => x - y)) {
      if (t - previous < 1e-5 || t > 1 - 1e-5) continue
      previous = t
      const x = (a[0] + t * (b[0] - a[0])) * cell - size / 2
      const z = (a[1] + t * (b[1] - a[1])) * cell - size / 2
      const u = positions[3 * i] * (1 - t) + positions[3 * j] * t
      const v = positions[3 * i + 2] * (1 - t) + positions[3 * j + 2] * t
      const id = positions.length / 3
      path.push(id)
      rim.push(id)
      positions.push(u, (sampler.heightAt(x, z) - site.y) / site.sy, v)
      surface.push(255, 0, 0, 0)
    }
    path.push(j)
    return path
  })

  // Both incident faces use the identical split, including the underside.
  const end = indices.length
  for (let i = 0; i < end; i += 3) {
    for (let j = 0; j < 3; j++) {
      const a = indices[i + j], b = indices[i + (j + 1) % 3]
      if (a >= count || b >= count) continue
      const opposite = indices[i + (j + 2) % 3]
      const forward = (a + 1) % count === b
      const path = edges[forward ? a : b]
      for (let k = 1; k < path.length; k++) {
        const start = forward ? path[k - 1] : path[k], finish = forward ? path[k] : path[k - 1]
        if (k === 1) {
          indices[i] = start
          indices[i + 1] = finish
          indices[i + 2] = opposite
        } else indices.push(start, finish, opposite)
      }
      break
    }
  }
  return rim
}

// ClipmapField interpolates three packed, central-difference normals,
// rather than the face normal returned by the physics sampler.
export function matchMarsRimNormals(g: THREE.BufferGeometry, rim: number[], site: TerrainOutcropping, sampler: HeightSampler) {
  const { cell, size, resolution, heights } = sampler.data
  const c = Math.cos(site.yaw), s = Math.sin(site.yaw)
  const p = g.getAttribute('position'), normal = g.getAttribute('normal')
  const n = resolution - 1
  const h = (x: number, z: number) => heights[((z + n) % n) * resolution + (x + n) % n]
  const corner = new THREE.Vector3(), out = new THREE.Vector3()
  const add = (x: number, z: number, weight: number) => {
    const dx = h(x - 1, z) - h(x + 1, z), dz = h(x, z - 1) - h(x, z + 1)
    const sum = Math.abs(dx) + Math.abs(dz) + 2 * cell
    const quantized = (v: number) => Math.round((1 + v / sum) * 511.5) * (2 / 1023) - 1
    const nx = quantized(dx), nz = quantized(dz)
    corner.set(nx, Math.max(0, 1 - Math.abs(nx) - Math.abs(nz)), nz).normalize()
    out.addScaledVector(corner, weight)
  }
  for (const i of rim) {
    const u = p.getX(i) * site.sx, v = p.getZ(i) * site.sz
    const x = (site.x + c * u + s * v + size / 2) / cell
    const z = (site.z + c * v - s * u + size / 2) / cell
    const ix = Math.floor(x), iz = Math.floor(z), fx = x - ix, fz = z - iz
    const upper = fx + fz > 1
    out.set(0, 0, 0)
    add(ix + Number(upper), iz + Number(upper), Math.abs(1 - fx - fz))
    add(ix + 1, iz, upper ? 1 - fz : fx)
    add(ix, iz + 1, upper ? 1 - fx : fz)
    // OutcropBatch applies the inverse transpose when it bakes the mesh.
    out.set((out.x * c - out.z * s) * site.sx, out.y * site.sy, (out.x * s + out.z * c) * site.sz).normalize()
    normal.setXYZ(i, out.x, out.y, out.z)
  }
}
