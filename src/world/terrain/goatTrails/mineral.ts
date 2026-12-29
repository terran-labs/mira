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

type Point = { x: number; z: number }

export function mineralSurface(site: Rib, ground: Height, low: Point, edge: Point, high: Point) {
  const { x, z, hx, hz } = site
  const y = ground(x, z)
  const length = Math.hypot(edge.x - low.x, edge.z - low.z)
  const ex = (edge.x - low.x) / length, ez = (edge.z - low.z) / length
  // When viewed end on, a channel to the edge can cut right through the
  // billy's spot. Keep a round cup in that case.
  const bx = high.x - low.x, bz = high.z - low.z
  const open = bx * ex + bz * ez <= 0 || Math.abs(bx * ez - bz * ex) >= 2 * mineral.runnelWidth
  const geometry = mineralGeometry()
  const points = geometry.getAttribute('position').array
  const ao = geometry.getAttribute('aStoneAo').array, joint = geometry.getAttribute('aStoneJoint').array
  for (let j = 0; j <= V; j++) for (let i = 0; i <= U; i++) {
    const u = i * 2 / U - 1, v = j * 2 / V - 1, k = j * stride + i
    const dx = hx * a * u - hz * b * v, dz = hz * a * u + hx * b * v
    const grain = Math.sin(u * 18 + v * 7) * Math.sin(11 * v - 5 * u)
    const drift = v + .14 * u + .06 * Math.sin(6 * u) + .034 * grain
    const rim = u * u + (v + .1 * Math.sin(9 * u)) ** 2 + .1 * grain + .21 * u * v
    const lip = smoothstep(rim, .35, .99)
    const worn = (1 - smoothstep(Math.abs(drift) * b, vein * .43, vein * 1.7)) * (1 - lip)
    const cups = .57 + .34 * Math.cos(10 * u + .7) + .09 * grain
    // Open the kid's hollow into a shallow runnel. A closed rim hides her muzzle
    // at eye level. The edge faces the fixed parking place regardless of camera.
    const rx = x + dx - low.x, rz = z + dz - low.z
    const along = open ? Math.max(0, rx * ex + rz * ez) : 0
    const across = Math.hypot(rx - along * ex, rz - along * ez)
    const trough = 1 - smoothstep(across, mineral.runnelWidth * .6, mineral.runnelWidth * 2)
    const lower = trough * (mineral.lowLip + along * mineral.runnelFall)
    const thickness = rise * (1 - .42 * v * v + .07 * grain) - hollow * worn * cups - lower - lip * (rise + .12)
    points.set([dx, ground(x + dx, z + dz) - y + thickness, dz], k * 3)
    ao[k] = .47 - .39 * lip + polish * Math.max(worn, trough * (1 - lip))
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
