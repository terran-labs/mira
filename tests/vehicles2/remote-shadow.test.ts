// Cutting shadows on a distant other vehicle (Vehicle.applyRemoteShadow). Bug it catches: a
// detail model built and shown below the top level after the cut (a jet's medium or far model)
// still casting into every shadow cascade.
import { expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { VehicleMatrixWalk } from '../../src/vehicles/matrixWalk'
import { Vehicle } from '../../src/vehicles/Vehicle'

function standIn() {
  const scene = new THREE.Scene(), object = new THREE.Group(), model = new THREE.Group()
  const body = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial()); body.castShadow = true
  model.add(body); object.add(model); scene.add(object)
  const walk = new VehicleMatrixWalk(object)
  scene.updateMatrixWorld()
  const v = { object, matrixWalk: walk, remoteShadowOff: false, shadowChildCount: -1, shadowStructure: -1, authoredShadow: new Map() } as unknown as Vehicle
  const apply = (off: boolean) => (Vehicle.prototype as unknown as { applyRemoteShadow(off: boolean): void }).applyRemoteShadow.call(v, off)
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
