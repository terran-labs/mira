import * as THREE from 'three/webgpu'
import type { HeightSampler } from './sampler'
import type { TerrainOutcropping } from './TerrainOutcroppings'

// ClipmapField interpolates three packed, central-difference normals,
// rather than the face normal returned by the physics sampler.
export function matchMarsRimNormals(g: THREE.BufferGeometry, rim: number[], site: TerrainOutcropping, sampler: HeightSampler) {
  const { cell, size, resolution, heights } = sampler.data
  const c = Math.cos(site.yaw), s = Math.sin(site.yaw)
  const p = g.getAttribute('position'), normal = g.getAttribute('normal')
  const apron = g.getAttribute('marsBed')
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
    const blend = apron.getZ(i)
    out.multiplyScalar(1 - blend)
    out.x += normal.getX(i) * blend
    out.y += normal.getY(i) * blend
    out.z += normal.getZ(i) * blend
    out.normalize()
    normal.setXYZ(i, out.x, out.y, out.z)
  }
}
