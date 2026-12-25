/**
 * The Tropic whale on the laboratory's stand (#1089). The bugs this catches: a new shape or stroke swims out of the
 * picture or into the whale shark beside it, a level of detail shows nothing, the two are not drawn at the sizes the
 * caption gives, or it rises with its eye still under water, and the owner judges the wrong whale.
 */
import { afterAll, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { standWhale } from '../../src/dev/theLab/whale'
import { buildTropicWhale } from '../../src/world/creatures/seaFauna/models/tropicWhale'
import { forgeRoute } from '../../src/dev/theLab/forgeRoute'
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

it.each(['head', 'eye', 'eye-above', 'boat'])('is looked at from in front of its eye in the view "%s"', id => {
  expect(forgeRoute(new URLSearchParams({ forge: 'npcs', item: 'tropic-whale', view: id })).get('view')).toBe(id)
  choice('view').set(id)
  model.update!(3)
  const { yaw, pitch } = model.view!, eye = model.object.getObjectByName('Eye')!
  // Out of its cheek, and to whoever opens that view.
  const out = new THREE.Vector3(0, 0, 1).transformDirection(eye.matrixWorld), seen = new THREE.Vector3().setFromSphericalCoords(1, Math.PI / 2 - pitch, yaw)
  expect(out.dot(seen)).toBeGreaterThan(.6)
  expect(model.dry).toBe(true)
  if (id !== 'head') expect([choice('pose').value, model.view!.away! > 1.5]).toEqual([id === 'boat' ? 'night-rise' : 'looking-at-you', true])
  choice('view').set(''); choice('pose').set('')
})

it('rises in the night until its eye is out of the water, and the boat looks into it from the air', () => {
  choice('pose').set('night-rise')
  expect(choice('light').value).toBe('night')
  const beside = shark(), eye = () => model.object.getObjectByName('Eye')!.getWorldPosition(new THREE.Vector3()), water = model.object.getObjectByName('Water')!
  expect(water.visible).toBe(true)
  expect(eye().y).toBeLessThan(water.position.y)
  let before = eye()
  for (let i = 0; i < 100; i++) {
    model.update!(.1)
    const box = whale(), now = eye()
    expect(model.frame!.containsBox(box)).toBe(true)
    expect(box.intersectsBox(beside.box)).toBe(false)
    // Twenty eight metres of whale come up without a jolt.
    expect(now.distanceTo(before)).toBeLessThan(.5)
    before = now
  }
  for (let i = 0; i < 24; i++) { model.update!(2.5); expect(eye().y).toBeGreaterThan(water.position.y) }

  choice('view').set('boat')
  const { view } = model
  expect(model.dry).toBe(true)
  // The camera stands over the water, six metres from the eye wherever that goes, with the eye and the nose in the picture.
  for (let i = 0; i < 8; i++) {
    const { yaw, pitch, away, at, lens } = view!, ahead = new THREE.Vector3().setFromSphericalCoords(1, Math.PI / 2 - pitch, yaw).negate()
    const stands = at!.clone().addScaledVector(ahead, -away!), nose = new THREE.Vector3(whale().max.x, whale().max.y, eye().z)
    expect(stands.y).toBeGreaterThan(water.position.y + 1)
    expect(stands.distanceTo(eye())).toBeCloseTo(6, 2)
    for (const seen of [eye(), nose.setX(eye().x)]) expect(THREE.MathUtils.radToDeg(seen.sub(stands).normalize().angleTo(ahead))).toBeLessThan(lens / 2)
    model.update!(3)
  }

  choice('pose').set('')
  expect([choice('view').value, choice('light').value, water.visible]).toEqual(['', 'day', false])
})
