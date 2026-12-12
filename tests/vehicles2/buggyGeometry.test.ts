import * as THREE from 'three/webgpu'
import { describe, expect, it } from 'vitest'
import { distantBuggyArm, distantBuggyBody, smoothBuggyWheel } from '../../src/vehicles/skins/buggyGeometry'
import { buggyTreadExtent } from '../../src/vehicles/skins/buggyTread'
import { WheelRenderSupport } from '../../src/vehicles/skins/wheelRenderSupport'

function triangles(root: THREE.Object3D): number {
  let count = 0
  root.traverse(o => { if (o instanceof THREE.Mesh) count += (o.geometry.index?.count ?? o.geometry.attributes.position.count) / 3 })
  return count
}

describe('generated buggy geometry', () => {
  it('seats the scaled, steered tread on the support plane through its suspension joint', () => {
    const root = new THREE.Object3D()
    root.position.set(30, 8, -15)
    root.rotation.set(.13, .48, -.1)
    const normal = new THREE.Vector3(.32, .86, -.39).normalize()
    const point = new THREE.Vector3(29.3, 7.3, -16.1)
    const hub = new THREE.Vector3(-1.36, 0, -1.3)
    const steer = .27, spin = .22, wide = 1.2, tall = 1.4
    const support = new WheelRenderSupport()
    support.setFrame(root)
    expect(support.setPlane(point, normal)).toBe(true)
    hub.y = support.height(hub, buggyTreadExtent(support.normal, steer, spin, tall, wide))

    const wheel = smoothBuggyWheel().children[0] as THREE.Mesh
    const vertices = wheel.geometry.attributes.position
    const vertex = new THREE.Vector3()
    const spinAxis = new THREE.Vector3(1, 0, 0)
    const steerAxis = new THREE.Vector3(0, 1, 0)
    let clearance = Infinity
    for (let i = 0; i < vertices.count; i++) {
      vertex.fromBufferAttribute(vertices, i).multiply(new THREE.Vector3(wide, tall, tall))
        .applyAxisAngle(spinAxis, spin).applyAxisAngle(steerAxis, steer)
        .add(hub).applyMatrix4(root.matrixWorld)
      clearance = Math.min(clearance, vertex.sub(point).dot(normal))
    }
    expect(clearance).toBeCloseTo(0, 6)
  })

  it('matches the approved tyre dimensions and budget, with outward tread normals', () => {
    const wheel = smoothBuggyWheel(), box = new THREE.Box3().setFromObject(wheel)
    expect(triangles(wheel)).toBe(320)
    expect(box.getSize(new THREE.Vector3()).toArray()).toEqual(expect.arrayContaining([expect.closeTo(.49), expect.closeTo(1.04)]))
    const mesh = wheel.children[0] as THREE.Mesh
    const p = mesh.geometry.attributes.position, n = mesh.geometry.attributes.normal
    for (let i = 0; i < p.count; i++) if (Math.hypot(p.getY(i), p.getZ(i)) > .51) {
      expect(p.getY(i) * n.getY(i) + p.getZ(i) * n.getZ(i)).toBeGreaterThan(0)
    }
  })
  it('meets the mid and far budgets including all wheels, arms and deployed wings', () => {
    const body = new THREE.Color('blue'), accent = new THREE.Color('cyan')
    const mid = distantBuggyBody(body, accent, false), far = distantBuggyBody(body, accent, true)
    expect(triangles(mid) + 4 * triangles(smoothBuggyWheel(12)) + 4 * triangles(distantBuggyArm())).toBeLessThanOrEqual(2500)
    expect(triangles(far)).toBeLessThanOrEqual(500)
    expect(mid.children).toHaveLength(1); expect(far.children).toHaveLength(1)
    far.userData.setWings(1)
    expect(new THREE.Box3().setFromObject(far).max.x).toBeCloseTo(7.9728508)
    far.userData.setWings(0)
    const folded = new THREE.Box3().setFromObject(far)
    expect(folded.max.x).toBeLessThan(1.4)
    expect(folded.getSize(new THREE.Vector3()).z).toBeCloseTo(4)
  })
})
