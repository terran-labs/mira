/**
 * Bigfoot on the laboratory's stand (#1099). The bugs this catches: the owner opens the page and he stands off the
 * ground, walks out of the picture, jumps when a walk starts over, or a level of detail shows nothing.
 */
import { afterAll, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { momentAt, standBigfoot } from '../../src/dev/theLab/bigfoot'
import { bigfootSpecies, moments } from '../../src/world/creatures/bigfoot'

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

it('starts a chosen moment over without a jump', () => {
  const joints = () => {
    const all: number[] = []
    model.object.updateMatrixWorld(true)
    model.object.getObjectByName('Bigfoot')!.traverse(node => { if (!(node as THREE.Mesh).isMesh) all.push(...new THREE.Vector3().setFromMatrixPosition(node.matrixWorld).toArray()) })
    return all
  }
  const { stride, speed } = bigfootSpecies(2).walk
  for (const { id, from, to } of moments) {
    // How long it lasts: until the time shown comes back to where it began.
    const first = momentAt(id, 0), lasts = id === 'stand' ? 2 * (to - from) : to - first
    if (id !== 'stand') expect(lasts * speed / stride, `${id}, whole step cycles`).toBeCloseTo(Math.round(lasts * speed / stride), 6)
    choice('pose').set(id)
    model.update!(lasts - 1e-4)
    const last = joints()
    choice('pose').set(id)
    expect(Math.max(...joints().map((v, i) => Math.abs(v - last[i]))), id).toBeLessThan(.02)
  }
})
