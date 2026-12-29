/** The rubbed seam on an Alpine ledge (#1528). One continuous surface down into the hillside. */
import * as T from 'three/webgpu'
import { goatMineral as mineral } from '../../../../shared/faunaParams'
import { graniteMaterial } from '../graniteBoulders/surface'

type Height = (x: number, z: number) => number
export interface Rib { x: number; z: number; hx: number; hz: number }

// The same triangles tell the lips where the rock is. Rows run along the vein.
const U = 26, V = 18, stride = U + 1
const { halfLength: a, halfWidth: b, rise, hollow, vein, polish } = mineral
const { smoothstep } = T.MathUtils

function mineralGeometry() {
  const geometry = new T.BufferGeometry()
  const n = stride * (V + 1)
  for (const [key, size] of [['position', 3], ['aStoneAo', 1], ['aStoneJoint', 4]] as const) {
    geometry.setAttribute(key, new T.BufferAttribute(new Float32Array(n * size), size))
  }
  const index = []
  for (let j = 0; j < V; j++) for (let i = 0; i < U; i++) {
    const k = j * stride + i
    index.push(k, k + stride, k + 1, k + 1, k + stride, k + stride + 1)
  }
  geometry.setIndex(index)
  return geometry
}

export function mineralMesh() {
  const geometry = mineralGeometry()
  geometry.computeVertexNormals()
  const mesh = new T.Mesh(geometry, graniteMaterial(false))
  mesh.name = 'Goat mineral seam'
  mesh.visible = false
  mesh.receiveShadow = true
  return mesh
}

export function mineralSurface(site: Rib, ground: Height, low?: { x: number; z: number }) {
  const { x, z, hx, hz } = site
  const y = ground(x, z)
  const geometry = mineralGeometry()
  const points = geometry.getAttribute('position').array
  const ao = geometry.getAttribute('aStoneAo').array, joint = geometry.getAttribute('aStoneJoint').array
  for (let j = 0; j <= V; j++) for (let i = 0; i <= U; i++) {
    const u = i * 2 / U - 1, v = j * 2 / V - 1, k = j * stride + i
    const dx = hx * a * u - hz * b * v, dz = hz * a * u + hx * b * v
    const grain = Math.sin(u * 18 + v * 7) * Math.sin(11 * v - 5 * u)
    const drift = v + .14 * u + .06 * Math.sin(6 * u) + .034 * grain
    const rim = u ** 4 + (v + .08 * Math.sin(9 * u)) ** 4 + .08 * grain + .12 * u * v
    const lip = smoothstep(rim, .1, .87)
    const worn = (1 - smoothstep(Math.abs(drift) * b, vein * .43, vein * 1.7)) * (1 - lip)
    const cups = .57 + .34 * Math.cos(10 * u + .7) + .09 * grain
    // The pale vein splits and pinches out. The rough shoulders continue under the ground.
    const lower = low ? mineral.lowLip * (1 - smoothstep(Math.hypot(x + dx - low.x, z + dz - low.z), .11, .43)) : 0
    const thickness = rise * (1 - .42 * v * v + .07 * grain) - hollow * worn * cups - lower - lip * (rise + .12)
    points.set([dx, ground(x + dx, z + dz) - y + thickness, dz], k * 3)
    ao[k] = .68 - .44 * lip + polish * Math.max(worn, lower / mineral.lowLip)
    joint.set([u + .13 * v, drift, .36 + .77 * worn, .93 - .43 * lip], k * 4)
  }
  geometry.computeVertexNormals()
  geometry.computeBoundingSphere()
  return {
    y,
    seat(mesh: ReturnType<typeof mineralMesh>) {
      const g = mesh.geometry
      // Only copy into the already warm buffers when the nearest band changes.
      for (const name of ['position', 'normal', 'aStoneAo', 'aStoneJoint']) {
        const attr = g.getAttribute(name)
        attr.array.set(geometry.getAttribute(name).array)
        attr.needsUpdate = true
      }
      g.boundingSphere = geometry.boundingSphere
    },
    height(px: number, pz: number) {
      const dx = px - x, dz = pz - z
      const u = ((dx * hx + dz * hz) / a + 1) * U / 2
      const v = ((dz * hx - dx * hz) / b + 1) * V / 2
      const base = ground(px, pz)
      if (u < 0 || v < 0 || u >= U || v >= V) return base
      const i = Math.floor(u), j = Math.floor(v), f = u - i, h = v - j
      const k = (j * stride + i) * 3 + 1, l = k + stride * 3
      const top = f + h <= 1
        ? points[k] * (1 - f - h) + points[k + 3] * f + points[l] * h
        : points[l + 3] * (f + h - 1) + points[k + 3] * (1 - h) + points[l] * (1 - f)
      return Math.max(base, y + top)
    },
  }
}
