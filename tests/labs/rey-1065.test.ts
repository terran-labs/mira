/**
 * Rey on the laboratory's stand (#1065). The bugs this catches: a change to Rey's rig leaves him unposed, off the
 * ground or out of the picture on the stand, or a level of detail shows nothing, and the owner judges a broken Rey.
 */
import { afterAll, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { POSES, standRey } from '../../src/dev/theLab/rey'

const camera = new THREE.PerspectiveCamera()
camera.position.set(-5, 1, 2)
const model = standRey(camera), choice = (id: string) => model.choices!().find(each => each.id === id)!
afterAll(() => model.dispose!())

const corner = new THREE.Vector3()
function measured() {
  const box = new THREE.Box3(), sole = new THREE.Box3()
  let triangles = 0
  model.object.updateMatrixWorld(true)
  model.object.traverseVisible(node => {
    const mesh = node as THREE.Mesh
    if (!mesh.isMesh) return
    if (mesh.name === 'Stand') { sole.setFromObject(mesh); return }
    triangles += Math.min(mesh.geometry.drawRange.count, mesh.geometry.index?.count ?? mesh.geometry.attributes.position.count) / 3
    for (let i = 0; i < mesh.geometry.attributes.position.count; i++) box.expandByPoint(mesh.getVertexPosition(i, corner).applyMatrix4(mesh.matrixWorld))
  })
  return { box, ground: sole.max.y, triangles, middle: box.getCenter(new THREE.Vector3()) }
}

it.each(POSES)('$label, on the ground and in the middle of the picture at every detail', ({ id }) => {
  choice('pose').set(id)
  let before = Infinity
  for (const detail of ['near', 'middle', 'far']) {
    choice('detail').set(detail)
    expect(choice('detail').value).toBe(detail)
    let lowest = Infinity
    for (let i = 0; i < 45; i++) {
      model.update!(1 / 30)
      const { box, ground, middle } = measured()
      lowest = Math.min(lowest, box.min.y - ground)
      expect(Number.isFinite(box.min.y + box.max.y)).toBe(true)
      expect(Math.hypot(middle.x, middle.z)).toBeLessThan(.6)
    }
    expect(Math.abs(lowest)).toBeLessThan(.06)
    const { triangles } = measured()
    expect(triangles).toBeGreaterThan(100)
    expect(triangles).toBeLessThan(before)
    before = triangles
  }
  choice('detail').set('near')
})

it('looks at whoever is looking', () => {
  choice('pose').set('looking-at-you')
  const head = model.object.getObjectByName('rey-rig')!, facing = () => {
    let skull: THREE.Object3D | undefined
    head.traverse(node => { if (node.userData.hideInRide) skull = node })
    model.object.updateMatrixWorld(true)
    return new THREE.Vector3(0, 0, -1).transformDirection(skull!.matrixWorld)
  }
  for (const side of [-3, 3]) {
    camera.position.set(-5, .4, side)
    for (let i = 0; i < 90; i++) model.update!(1 / 30)
    expect(facing().angleTo(camera.position.clone().normalize())).toBeLessThan(.35)
  }
})
