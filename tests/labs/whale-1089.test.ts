/**
 * The Tropic whale on the laboratory's stand (#1089). The bugs this catches: a new shape or stroke swims out of the
 * picture or into the whale shark beside it, a level of detail shows nothing, or the two are not drawn at the sizes
 * the caption gives, and the owner judges the wrong whale.
 */
import { afterAll, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { standWhale } from '../../src/dev/theLab/whale'
import { buildTropicWhale } from '../../src/world/creatures/seaFauna/models/tropicWhale'
import { skinPlacer } from '../../src/world/creatures/worldFauna/skin'

const buggy = new THREE.Mesh(new THREE.BoxGeometry(2, 1.5, 4))
let length = 0
const camera = new THREE.PerspectiveCamera()
const model = standWhale(ctx => { const whale = buildTropicWhale(ctx); length = whale.length; return whale }, camera, { object: buggy })
const choice = (id: string) => model.choices!().find(each => each.id === id)!
afterAll(() => model.dispose!())

const corner = new THREE.Vector3()
function whale() {
  const box = new THREE.Box3()
  model.object.updateMatrixWorld(true)
  model.object.traverseVisible(node => {
    const mesh = node as THREE.SkinnedMesh
    if (!mesh.isSkinnedMesh) return
    const at = skinPlacer(mesh, new THREE.Matrix4())
    for (let i = 0; i < mesh.geometry.attributes.position.count; i++) box.expandByPoint(at(i, corner))
  })
  return box
}
/** The box round the shark the shader draws: where it is told to be, at the length it is told, its nose towards -x. */
function shark() {
  const mesh = model.object.getObjectByName('whale-sharks-lod0') as THREE.Mesh, at = mesh.geometry.getAttribute('sharkAt'), turned = mesh.geometry.getAttribute('sharkPose').getX(0)
  const unit = new THREE.Box3().setFromBufferAttribute(mesh.geometry.getAttribute('position') as THREE.BufferAttribute)
  const placed = new THREE.Matrix4().compose(new THREE.Vector3(at.getX(0), at.getY(0), at.getZ(0)), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), turned), new THREE.Vector3().setScalar(at.getW(0)))
  return { box: unit.applyMatrix4(placed), length: at.getW(0) }
}

it.each(['desktop', 'phone'])('swims inside its picture, clear of the shark, at every detail of the %s shapes', shapes => {
  choice('shapes').set(shapes)
  const beside = shark()
  expect(model.frame!.containsBox(beside.box)).toBe(true)
  expect(model.frame!.containsBox(new THREE.Box3().setFromObject(buggy))).toBe(true)
  for (const detail of ['near', 'middle', 'far']) {
    choice('detail').set(detail)
    for (let i = 0; i < 24; i++) {
      model.update!(2.5)
      const box = whale()
      expect(model.frame!.containsBox(box)).toBe(true)
      expect(box.intersectsBox(beside.box)).toBe(false)
      // Nose by nose, so that one length can be read against the other.
      expect(Math.abs(box.min.x - beside.box.min.x)).toBeLessThan(.05 * length)
      expect(box.max.x - box.min.x).toBeGreaterThan(.9 * length)
    }
  }
  expect(model.caption).toContain(`${length} m`)
  expect(model.caption).toContain(`${beside.length} m`)
})
