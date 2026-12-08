// A vehicle's own matrix walk (src/vehicles/matrixWalk.ts) against three's. Bug it catches: a
// part whose world matrix differs from what three would have computed, after the vehicle moves,
// a part animates, a covered climb moves a hidden detail model (Game.ts), a part is added or
// removed, a hand-managed matrix changes, or the vehicle is culled and shown again.
import { describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { VehicleMatrixWalk } from '../../src/vehicles/matrixWalk'

/** The same tree twice: `a` walked by VehicleMatrixWalk, `b` by three, each in a static scene as the game's. */
function twins() {
  const make = () => {
    const scene = new T.Scene(); scene.matrixAutoUpdate = false
    const root = new T.Group(), body = new T.Mesh(), wheelHub = new T.Group(), wheel = new T.Mesh(), detail = new T.Group(), hull = new T.Mesh(), fold = new T.Group(), flap = new T.Mesh()
    body.position.set(0, 0.5, 0); wheelHub.position.set(1, 0, 1.4); wheel.rotation.x = 0.3
    detail.visible = false; hull.scale.set(1.01, 1, 1)
    fold.matrixAutoUpdate = false; flap.position.set(0, 0.2, -1)
    wheelHub.add(wheel); detail.add(hull); fold.add(flap)
    root.add(body, wheelHub, detail, fold); scene.add(root)
    return { scene, root, body, wheelHub, wheel, detail, hull, fold, flap }
  }
  const a = make(), b = make()
  const walk = new VehicleMatrixWalk(a.root)
  /** Apply an edit to both trees, walk both scenes as the renderer does, and compare every world matrix. */
  const step = (edit: (t: ReturnType<typeof make>) => void = () => {}) => {
    edit(a); edit(b)
    a.scene.updateMatrixWorld(); b.scene.updateMatrixWorld()
  }
  const same = () => {
    const la: T.Object3D[] = [], lb: T.Object3D[] = []
    a.root.traverse(o => la.push(o)); b.root.traverse(o => lb.push(o))
    expect(la.length).toBe(lb.length)
    for (let i = 0; i < la.length; i++) expect(Array.from(la[i].matrixWorld.elements)).toEqual(Array.from(lb[i].matrixWorld.elements))
  }
  return { a, b, walk, step, same }
}

describe('vehicle matrix walk', () => {
  it('gives every part the world matrix three would, as the vehicle drives and its parts animate', () => {
    const { step, same } = twins()
    for (let k = 0; k < 20; k++) {
      step(t => {
        t.root.position.set(k * 0.7, 2 + Math.sin(k), -k * 0.3); t.root.rotation.set(0.01 * k, 0.2 * k, 0)
        t.wheel.rotation.x = 0.3 + k * 0.5
        if (k % 4 === 0) t.wheelHub.position.y = -0.05 * (k % 3)
      })
      same()
    }
  })

  it('follows a covered climb moving and shrinking a hidden detail model, and putting it back', () => {
    const { step, same } = twins()
    step(); same()
    step(t => { t.detail.visible = true; t.hull.position.set(0, -1000, 0); t.hull.scale.setScalar(1e-6) }); same()
    step(t => { t.detail.visible = false; t.hull.position.set(0, 0, 0); t.hull.scale.set(1.01, 1, 1) }); same()
  })

  it('keeps hand-managed matrices, parts switched to and from them, added parts and removals in step', () => {
    const { step, same } = twins()
    step(); same()
    step(t => { t.fold.matrix.makeRotationY(0.4); t.fold.matrixWorldNeedsUpdate = true }); same()
    // A part handed to manual control, written by hand, then given back to three.
    step(t => { t.body.matrixAutoUpdate = false; t.body.matrix.makeTranslation(0, 3, 0); t.body.matrixWorldNeedsUpdate = true }); same()
    step(t => { t.body.matrixAutoUpdate = true }); same()
    step(t => { const extra = new T.Mesh(); extra.position.set(0, 1, 0); extra.name = 'extra'; t.wheelHub.add(extra) }); same()
    step(t => { t.root.position.x += 3 }); same()
    step(t => { t.detail.removeFromParent() }); same()
    step(t => { t.root.position.z -= 2 }); same()
  })

  it('updates only the root of a culled vehicle, and everything the moment it is shown', () => {
    const { a, walk, step, same } = twins()
    step(); same()
    walk.setCulled(true)
    const before = Array.from(a.wheel.matrixWorld.elements)
    step(t => { t.root.position.set(40, 1, 40); t.wheel.rotation.x = 2 })
    expect(Array.from(a.wheel.matrixWorld.elements)).toEqual(before)
    expect(a.root.matrixWorld.elements[12]).toBe(40)
    // A forced update (a grapple's hit test) still walks everything, culled or not.
    const forced = new T.Matrix4().copy(a.wheel.matrixWorld)
    a.root.updateMatrixWorld(true)
    expect(a.wheel.matrixWorld.equals(forced)).toBe(false)
    walk.setCulled(false)
    same()
    step(t => { t.root.position.x += 1 }); same()
  })
})
