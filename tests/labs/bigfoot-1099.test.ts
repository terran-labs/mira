/**
 * Bigfoot on the laboratory's stand (#1099). The bugs this catches: the owner opens the page and he stands off the
 * ground, walks out of the picture, jumps when a walk starts over, or a level of detail shows nothing.
 */
import { afterAll, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { momentAt, standBigfoot } from '../../src/dev/theLab/bigfoot'
import { moments } from '../../src/world/creatures/bigfoot'

const camera = new THREE.PerspectiveCamera()
camera.position.set(-5, 1, 2)
const model = standBigfoot(camera), choice = (id: string) => model.choices!().find(each => each.id === id)!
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
    const { position } = mesh.geometry.attributes
    triangles += Math.min(mesh.geometry.drawRange.count, mesh.geometry.index?.count ?? position.count) / 3
    for (let i = 0; i < position.count; i += 3) box.expandByPoint(mesh.getVertexPosition(i, corner).applyMatrix4(mesh.matrixWorld))
  })
  return { box, ground: sole.max.y, triangles, middle: box.getCenter(new THREE.Vector3()) }
}

it.each(moments)('$label, on the ground and in the middle of the picture at every detail', ({ id }) => {
  choice('pose').set(id)
  let before = Infinity
  for (const detail of ['near', 'middle', 'far']) {
    choice('detail').set(detail)
    let lowest = Infinity
    for (let i = 0; i < 12; i++) {
      model.update!(.17)
      const { box, ground, middle } = measured()
      lowest = Math.min(lowest, box.min.y - ground)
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

it.each(['walk', 'look'])('starts over without a jump: %s', id => {
  const joints = () => {
    const all: number[] = []
    model.object.updateMatrixWorld(true)
    model.object.getObjectByName('Bigfoot')!.traverse(node => { if (!(node as THREE.Mesh).isMesh) all.push(...new THREE.Vector3().setFromMatrixPosition(node.matrixWorld).toArray()) })
    return all
  }
  // Standing goes there and back. These two go back to their beginning: the last moment before that, against the first.
  let lasts = .001
  while (momentAt(id, lasts + .001) > momentAt(id, lasts)) lasts += .001
  expect(momentAt(id, lasts) - momentAt(id, 0), 'seconds').toBeGreaterThan(1)
  const apart = (a: number[], b: number[]) => Math.max(...a.map((v, i) => Math.abs(v - b[i])))
  choice('pose').set(id)
  model.update!(lasts)
  const last = joints()
  choice('pose').set(id)
  expect(apart(joints(), last), 'where it starts over').toBeLessThan(.02)
  // Nor on the way there: a sixtieth of a second moves no joint further than a foot swings in it.
  let before = joints()
  for (let i = 0; i < lasts * 60; i++) {
    model.update!(1 / 60)
    const now = joints()
    expect(apart(now, before), `frame ${i}`).toBeLessThan(.08)
    before = now
  }
})
