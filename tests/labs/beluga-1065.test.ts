/**
 * The beluga on the laboratory's stand (#1065). The bugs this catches: the owner opens the page and it swims out of the
 * picture, jumps where a moment starts over or gives way to the next, turns its face away from whoever looks, or a level
 * of detail shows nothing.
 */
import { afterAll, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { LONG, standBeluga } from '../../src/dev/theLab/beluga'
import { forgeRoute } from '../../src/dev/theLab/forgeRoute'
import { skinPlacer } from '../../src/world/creatures/worldFauna/skin'

const model = standBeluga(), choice = (id: string) => model.choices!().find(each => each.id === id)!
const POSES = choice('pose').options.map(each => each.value).filter(Boolean)
afterAll(() => model.dispose!())

const corner = new THREE.Vector3(), identity = new THREE.Matrix4()
function measured() {
  const box = new THREE.Box3()
  let triangles = 0
  model.object.updateMatrixWorld(true)
  model.object.traverseVisible(node => {
    const mesh = node as THREE.SkinnedMesh
    if (!mesh.isSkinnedMesh) return
    const { position } = mesh.geometry.attributes, at = skinPlacer(mesh, identity)
    triangles += (mesh.geometry.index?.count ?? position.count) / 3
    for (let i = 0; i < position.count; i++) box.expandByPoint(at(i, corner))
  })
  return { box, triangles }
}
/** Where every joint is. */
function joints() {
  const all: number[] = []
  model.object.updateMatrixWorld(true)
  model.object.getObjectByName('Beluga')!.traverse(node => { if (!(node as THREE.Mesh).isMesh) all.push(...corner.setFromMatrixPosition(node.matrixWorld).toArray()) })
  return all
}
const apart = (a: number[], b: number[]) => Math.max(...a.map((v, i) => Math.abs(v - b[i])))

it.each(['desktop', 'phone'])('stays in its picture through all it does, at every detail of the %s shapes', shapes => {
  choice('shapes').set(shapes)
  for (const pose of POSES) {
    choice('pose').set(pose)
    let before = Infinity
    for (const detail of ['near', 'middle', 'far']) {
      choice('detail').set(detail)
      for (let i = 0; i < 9; i++) {
        model.update!(.93)
        const { box } = measured()
        expect(model.frame!.containsBox(box), `${pose}, ${detail}`).toBe(true)
        // All of a whale of four metres, not a part of it.
        expect(box.max.x - box.min.x).toBeGreaterThan(3.4)
      }
      const { triangles } = measured()
      expect(triangles).toBeGreaterThan(100)
      expect(triangles).toBeLessThan(before)
      before = triangles
    }
  }
  choice('detail').set('near'); choice('shapes').set('desktop')
})

it.each(['', ...POSES])('goes on and starts over without a jump: "%s"', pose => {
  choice('pose').set(pose)
  const first = joints(), rounds = pose ? 1 : POSES.length
  let before = first
  for (let i = 0; i < rounds * LONG * 60; i++) {
    model.update!(1 / 60)
    const now = joints()
    expect(apart(now, before), `frame ${i}`).toBeLessThan(.03)
    before = now
  }
  expect(apart(before, first), 'where it starts over').toBeLessThan(1e-3)
})

it('turns its face to whoever opens the page', () => {
  const { yaw, pitch } = model.view!, seen = new THREE.Vector3().setFromSphericalCoords(1, Math.PI / 2 - pitch, yaw)
  const facing = () => {
    model.object.updateMatrixWorld(true)
    const head = model.object.getObjectByName('nose')!.parent!.parent!
    return new THREE.Vector3(1, 0, 0).transformDirection(head.matrixWorld).dot(seen)
  }
  choice('pose').set('curious')
  const ahead = facing()
  model.update!(LONG / 2)
  expect(facing()).toBeGreaterThan(Math.max(.95, ahead + .1))
  // And the address that shows it stays as it was asked for.
  expect(forgeRoute(new URLSearchParams({ forge: 'npcs', item: 'beluga', pose: 'curious' })).get('pose')).toBe('curious')
})
