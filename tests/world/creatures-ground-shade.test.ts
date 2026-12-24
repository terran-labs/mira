import { afterEach, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { faunaShade } from '../../shared/faunaParams'
import { footprintOf, GroundShade, GROUND_SHADE_ORDER } from '../../src/world/creatures/groundShade'
import { WATER_RENDER_ORDER } from '../../src/world/terrain/volcanics'

afterEach(() => { params.set(faunaShade.def.id, 1) })

/** Where slot `i`'s disc puts a point of the unit disc, or null when it is taken up. */
function on(shade: GroundShade, i: number, x: number, z: number): THREE.Vector3 | null {
  const m = new THREE.Matrix4()
  shade.mesh.getMatrixAt(i, m)
  return m.determinant() === 0 ? null : new THREE.Vector3(x, 0, z).applyMatrix4(m)
}
const plan = { x: 0, z: 0, long: 1, wide: .5, low: 0 }

it('lays each standing animal a shade on its own ground, under every heading and slope', () => {
  const ground = (x: number, z: number) => 5 + .3 * x - .2 * z
  const root = new THREE.Group(), shade = new GroundShade([plan], ground, false)
  for (const yaw of [0, .7, 2.4, -1.9]) {
    root.position.set(12, ground(12, -7), -7)
    root.rotation.y = yaw
    shade.begin(); shade.lay(0, root, 0, 0); shade.end()
    expect(shade.mesh.visible).toBe(true)
    for (const [x, z] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const p = on(shade, 0, x, z)!
      const over = p.y - ground(p.x, p.z)
      expect(over).toBeGreaterThan(0)
      expect(over).toBeLessThan(.03)
    }
    // Its long side lies along the animal's own heading.
    const nose = on(shade, 0, 1, 0)!.sub(on(shade, 0, 0, 0)!), ahead = new THREE.Vector3(1, 0, 0).applyEuler(root.rotation)
    expect(nose.x * ahead.x + nose.z * ahead.z).toBeCloseTo(1, 3)
  }
  shade.dispose()
})

it('takes the shade up when an animal flies, swims under the ice, hides or the setting is off', () => {
  const root = new THREE.Group(), shade = new GroundShade([plan], () => 0, true)
  const step = () => { shade.begin(); shade.lay(0, root, 0, 0); shade.end(); return on(shade, 0, 0, 0) }
  expect(step()).not.toBeNull()
  root.position.y = 3; expect(step()).toBeNull()
  root.position.y = -2; expect(step()).toBeNull()
  root.position.y = 0; expect(step()).not.toBeNull()
  root.visible = false; expect(step()).toBeNull(); expect(shade.mesh.visible).toBe(false)
  root.visible = true; expect(step()).not.toBeNull()
  params.set(faunaShade.def.id, 0); expect(step()).toBeNull()
  shade.dispose()
})

it('draws before the water, so the water covers and bends it like the ground it lies on', () => {
  const shade = new GroundShade([plan], () => 0, false)
  expect(shade.mesh.renderOrder).toBe(GROUND_SHADE_ORDER)
  expect(GROUND_SHADE_ORDER).toBeLessThan(WATER_RENDER_ORDER)
  shade.dispose()
})

it('measures a body by its bulk, not by one long thin part', () => {
  const box = new THREE.BoxGeometry(2, 1, .6).translate(0, .5, 0), tail = new THREE.BoxGeometry(3, .01, .01).translate(-2.5, .5, 0)
  const read = (g: THREE.BufferGeometry) => (i: number, out: THREE.Vector3) => { out.fromBufferAttribute(g.attributes.position as THREE.BufferAttribute, i) }
  const body = footprintOf(box.index!.array, read(box))
  expect(body.long).toBeGreaterThan(1)
  expect(body.long).toBeLessThan(2.2)
  expect(body.wide).toBeLessThan(body.long / 2)
  expect(body.low).toBe(0)
  const n = box.attributes.position.count
  const both = footprintOf([...box.index!.array, ...[...tail.index!.array].map(i => i + n)], (i, out) => i < n ? read(box)(i, out) : read(tail)(i - n, out))
  expect(both.long).toBeLessThan(body.long * 1.35)
})
