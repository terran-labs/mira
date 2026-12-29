import { BufferGeometry, DynamicDrawUsage, Float32BufferAttribute, Mesh, Vector3 } from 'three/webgpu'
import type { Group, Material, Object3D } from 'three/webgpu'
import { CYBER_SHAPE } from '../../vehicles/cyber/shape'
import { registerAcrossWater, unregisterAcrossWater } from '../water/acrossSurface'
import type { Truck } from './motion'

const columns = 5, rows = 7
const perGrid = columns * rows
const acrossBar = [-1.08, -.87, 0, .87, 1.08]
const alongBar = [-1, -.33, -.1, 0, .1, .33, 1]
const glow = [0, .065, .56, 1, .56, .065, 0]

/** One indexed draw shares the port's spill material, vertex layout and
 * depth test. Each moving truck can fill two bars and one road footprint. */
export function convoyLights(root: Group, material: Material,
  height: (x: number, z: number, referenceY: number) => number, capacity: number) {
  const geometry = new BufferGeometry()
  const count = capacity * 3 * perGrid
  const position = new Float32BufferAttribute(new Float32Array(count * 3), 3).setUsage(DynamicDrawUsage)
  const uv = new Float32BufferAttribute(new Float32Array(count * 2), 2).setUsage(DynamicDrawUsage)
  // Match the port planes even on the unlit path. Omitting the normal
  // makes WebGPU compile a second pipeline for the same material.
  const normal = new Float32BufferAttribute(new Float32Array(count * 3), 3)
  for (let i = 0; i < count; i++) normal.setY(i, 1)
  geometry.setAttribute('position', position)
  geometry.setAttribute('normal', normal)
  geometry.setAttribute('uv', uv)
  const indices: number[] = []
  for (let base = 0; base < count; base += perGrid) {
    for (let j = 0; j < rows - 1; j++) for (let i = 0; i < columns - 1; i++) {
      const a = base + j * columns + i, b = a + columns
      indices.push(a, a+1, b, b, a+1, b+1)
    }
  }
  geometry.setIndex(indices)
  geometry.setDrawRange(0, 0)
  const mesh = new Mesh(geometry, material)
  mesh.name = 'Convoy running lights'
  mesh.frustumCulled = false
  mesh.visible = false
  root.add(mesh)
  registerAcrossWater(mesh, 'above')
  const point = new Vector3()
  let used = 0

  function add(t: Truck, body: Object3D, distance: number, night: number) {
    if (distance >= 320) return
    const gain = night * Math.min(1, (320 - distance) / 80)
    // Subpixel strips disappear between samples. Widen only their glow
    // with distance, keeping the emitters on the stock Cyber lamp planes.
    const spread = .16 + .0028 * distance
    for (let side = -1; side <= 1; side += 2) {
      const front = side < 0
      const power = Math.sqrt(gain * (front ? 2.1 : t.held > 0 ? 6 : 2.9))
      const y = (front ? .98 : 1.315) - CYBER_SHAPE.ground
      for (let j = 0; j < rows; j++) for (let i = 0; i < columns; i++) {
        const x = acrossBar[i]
        // Front corners of the light strip follow the swept nose.
        const z = front ? -2.85 + Math.max(0, Math.abs(x)-.62)*.55 : 2.88
        point.set(-side*x, y - alongBar[j]*spread, z).applyQuaternion(body.quaternion).add(body.position)
        position.setXYZ(used, point.x, point.y, point.z)
        const brightness = i === 0 || i === columns-1 ? 0 : power * glow[j]
        uv.setXY(used++, -1 - brightness, front ? 1 : 0)
      }
    }

    if (distance >= 145) return
    const p = t.pose
    const light = Math.sqrt(night * .085 * Math.min(1, (145 - distance) / 40))
    // Sample across the lane as well as along it, using the truck's deck
    // height on the spiral so light cannot fall through to a lower turn.
    for (let j = 0; j < rows; j++) {
      const v = j / (rows-1), forward = 1.8 + 16*v
      // Ease in below the bumper. The shader squares this amplitude.
      const rowLight = light * Math.min(1, .86 + .28*v)
      for (let i = 0; i < columns; i++) {
        const u = i / (columns-1)*2 - 1, side = u * (2.5 + 3*v)
        const x = p.x + forward*p.dx - side*p.dz, z = p.z + forward*p.dz + side*p.dx
        const y = height(x, z, p.y + forward*Math.tan(p.pitch))
        position.setXYZ(used, body.position.x + x-p.x, y+.065, body.position.z + z-p.z)
        const falloff = Math.max(0, 1-u*u-(2*v-1)**2)
        uv.setXY(used++, -1 - rowLight*falloff*falloff, -1)
      }
    }
  }
  return {
    mesh, add,
    begin() { used = 0 },
    end() {
      mesh.visible = used > 0
      if (!used) return
      geometry.setDrawRange(0, used / perGrid * (columns-1) * (rows-1) * 6)
      for (const attr of [position, uv]) {
        attr.clearUpdateRanges()
        attr.addUpdateRange(0, used * attr.itemSize)
        attr.needsUpdate = true
      }
    },
    dispose() {
      unregisterAcrossWater(mesh)
      mesh.removeFromParent()
      geometry.dispose()
    },
  }
}
