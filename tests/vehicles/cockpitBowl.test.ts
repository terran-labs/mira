import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
// Registers camera.mode, which the bowl reads.
import '../../src/core/ChaseCamera'
import { CockpitBowl, cockpitBowlMeshes, cockpitBowlParts, cockpitTreatment } from '../../src/vehicles/cockpitBowl'

afterEach(() => { params.set(cockpitTreatment.def.id, cockpitTreatment.def.default); params.set('camera.mode', 0) })

function seated() {
  const vehicle = new THREE.Group(), seat = new THREE.Object3D(), body = new THREE.Mesh(), effects = new THREE.Group()
  effects.name = 'Vehicle effects'
  seat.position.set(0, 0.94, 0)
  vehicle.add(seat, body, effects)
  vehicle.updateMatrixWorld(true)
  const camera = new THREE.PerspectiveCamera()
  camera.position.set(0, 0.94, 0)
  return { vehicle, seat, body, effects, camera }
}

describe('the cockpit bowl (#213)', () => {
  // Bug this catches: another player's vehicle, or your own in chase view, drawn as a bowl with its body missing.
  it('stands in for the body only for the driver, in the cockpit view, and puts the body back', () => {
    params.set(cockpitTreatment.def.id, 1)
    const a = seated()
    const bowl = new CockpitBowl(a.vehicle, a.seat, () => new THREE.Color(0x1768b4))
    const group = a.vehicle.getObjectByName('cockpit-bowl')!
    // Someone else's vehicle, cockpit camera or not.
    params.set('camera.mode', 1)
    bowl.update(a.camera, false)
    expect(group.visible).toBe(false); expect(a.body.visible).toBe(true)
    // Your own, in chase view.
    params.set('camera.mode', 0)
    bowl.update(a.camera, true)
    expect(group.visible).toBe(false); expect(a.body.visible).toBe(true)
    // Your own, from the seat: the bowl, the body hidden, the lamps and beams kept.
    params.set('camera.mode', 1)
    bowl.update(a.camera, true)
    expect(group.visible).toBe(true); expect(a.body.visible).toBe(false); expect(a.effects.visible).toBe(true)
    // Back out to chase: everything as it was.
    params.set('camera.mode', 0)
    bowl.update(a.camera, true)
    expect(group.visible).toBe(false); expect(a.body.visible).toBe(true)
    // Turned off from the seat: the body is back.
    params.set('camera.mode', 1)
    bowl.update(a.camera, true)
    params.set(cockpitTreatment.def.id, 0)
    bowl.update(a.camera, true)
    expect(a.body.visible).toBe(true)
    bowl.dispose()
    expect([...cockpitBowlMeshes()].length).toBe(0)
  })

  // Bug this catches: the bowl dropping out, and the vehicle's body filling the view, at speed
  // (the camera reaches the seat a frame after the vehicle moves).
  it('stays for a driver at flying speed with the camera a frame behind', () => {
    params.set(cockpitTreatment.def.id, 1)
    params.set('camera.mode', 1)
    const a = seated()
    const bowl = new CockpitBowl(a.vehicle, a.seat, () => new THREE.Color(0x1768b4))
    const group = a.vehicle.getObjectByName('cockpit-bowl')!
    bowl.update(a.camera, true)
    // 90 m/s at 30 frames a second: 3 m a frame, the camera where the seat was a frame ago.
    for (let i = 0; i < 5; i++) {
      a.camera.position.copy(a.seat.getWorldPosition(new THREE.Vector3()))
      a.vehicle.position.z -= 3
      a.vehicle.updateMatrixWorld(true)
      bowl.update(a.camera, true)
      expect(group.visible).toBe(true); expect(a.body.visible).toBe(false)
    }
    bowl.dispose()
  })

  // Bug this catches: a bowl rim across the horizon or the scope, or a broken shape.
  it('keeps every part of each variant below the horizon, finite', () => {
    for (const variant of [1, 2]) {
      const parts = cockpitBowlParts(variant)!
      for (const g of [parts.bowl, parts.rail, parts.line]) {
        const p = g.getAttribute('position')
        for (let i = 0; i < p.count; i++) {
          expect(Number.isFinite(p.getX(i) + p.getY(i) + p.getZ(i))).toBe(true)
          // At least 15 degrees under the eye line, measured from the eye.
          expect(Math.atan2(-p.getY(i), Math.hypot(p.getX(i), p.getZ(i)))).toBeGreaterThan(15 * Math.PI / 180)
        }
      }
    }
    expect(cockpitBowlParts(0)).toBeNull()
  })
})
