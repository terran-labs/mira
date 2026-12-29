// Cutting shadows on a distant other vehicle (Vehicle.applyRemoteShadow). Bug it catches: a
// detail model built and shown below the top level after the cut (a jet's medium or far model)
// still casting into every shadow cascade.
import { afterEach, beforeEach, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { VehicleMatrixWalk } from '../../src/vehicles/matrixWalk'
import { VehicleShadowFade } from '../../src/vehicles/shadowFade'
import { lodFadeSeconds, lodSolidMask } from '../../src/world/lod/lodTransitions'
import { Vehicle } from '../../src/vehicles/Vehicle'

function standIn() {
  const scene = new THREE.Scene(), object = new THREE.Group(), model = new THREE.Group()
  const body = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial()); body.castShadow = true
  model.add(body); object.add(model); scene.add(object)
  type Inside = { applyRemoteShadow(off: boolean): void; meetPart(part: THREE.Object3D): void }
  const v = Object.assign(Object.create(Vehicle.prototype) as Inside, { object, remoteShadowOff: false, authoredShadow: new Map(), shadowFade: new VehicleShadowFade() })
  new VehicleMatrixWalk(object, part => v.meetPart(part))
  const apply = (off: boolean) => v.applyRemoteShadow(off)
  return { scene, object, model, body, apply }
}

it('keeps every model of a distant vehicle from casting, built before or after the cut', () => {
  const { scene, model, body, apply } = standIn()
  apply(true)
  expect(body.castShadow).toBe(false)
  // A far model built now, below the top level: the top level's child count does not change.
  const far = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial()); far.castShadow = true
  model.add(far)
  scene.updateMatrixWorld()
  apply(true)
  expect(far.castShadow).toBe(false)
  // Close again: both cast as they were authored to.
  apply(false)
  expect([body.castShadow, far.castShadow]).toEqual([true, true])
})

beforeEach(() => { params.set(lodSolidMask.def.id, 1) })
afterEach(() => { for (const p of [lodFadeSeconds, lodSolidMask]) params.set(p.def.id, p.def.default) })

// Bug it catches: the dark patch under a car ahead of you blinking out in one frame (#1015).
it('dissolves a shadow over the shared fade, both ways, and starts a new vehicle at its end state', () => {
  const seconds = Number(lodFadeSeconds.def.default), dt = 1 / 60
  const near = new VehicleShadowFade(), far = new VehicleShadowFade()
  expect([near.step(dt, false), near.share]).toEqual([true, 1])
  expect([far.step(dt, true), far.share]).toEqual([false, 0])
  for (const gone of [true, false]) {
    let last = near.share, frames = 0
    while (near.share !== (gone ? 0 : 1)) {
      expect(near.step(dt, gone)).toBe(near.share > 0)
      expect(Math.abs(near.share - last)).toBeLessThanOrEqual(dt / seconds + 1e-9)
      last = near.share; frames++
      expect(frames).toBeLessThan(600)
    }
    expect(frames * dt).toBeGreaterThan(seconds * 0.9)
  }
  // Turned round part way: it goes back from where it is.
  near.step(seconds / 2, true); near.step(dt, false)
  expect(near.share).toBeGreaterThan(0.5)
  // Where masks are kept off solid shapes the shadow goes at once, and is never left half there.
  params.set(lodSolidMask.def.id, 2)
  near.step(dt, true)
  expect(near.share).toBe(0)
})

// Bug it catches: a Buggy's shadow staying whole and blinking out, because its body, built after its
// first frames, was drawn once without the fade and the renderer keeps a part's first shadow shader.
it('puts the fade on every part before its first draw, however late and deep it is built, and leaves it casting as it was', () => {
  const { scene, model, body } = standIn()
  const glass = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial()); model.add(glass)
  // Rey's outline narrows its own draw for the shadow pass; the fade must not replace that.
  const own: string[] = []
  const rey = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial())
  rey.onBeforeShadow = () => { own.push('before') }; rey.onAfterShadow = () => { own.push('after') }
  model.add(rey)
  // The renderer walks the scene, then draws. No vehicle step comes in between.
  scene.updateMatrixWorld()
  const holder = new THREE.Group(); model.add(holder)
  const late = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial()); holder.add(late)
  scene.updateMatrixWorld()
  new VehicleShadowFade().step(0, false)
  expect([body.castShadow, glass.castShadow, late.castShadow]).toEqual([true, false, false])
  const whole = {}, material = { colorNode: whole as unknown }
  for (const part of [body, late, rey]) {
    const call = [null, part, null, null, null, material, null] as unknown as Parameters<THREE.Mesh['onBeforeShadow']>
    part.onBeforeShadow(...call)
    expect(material.colorNode).not.toBe(whole)
    part.onAfterShadow(...call)
    expect(material.colorNode).toBe(whole)
  }
  expect(own).toEqual(['before', 'after'])
})
