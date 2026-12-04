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
  // As the chase camera leaves it while the lens rides this vehicle (ChaseCamera's CameraSeat).
  camera.userData.seat = { vehicle, at: camera.position.clone() }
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
    // The camera's mode says cockpit but the lens is not in this seat (a cinematic shot, a blend back from one).
    params.set('camera.mode', 1)
    const seat = a.camera.userData.seat
    a.camera.userData.seat = null
    bowl.update(a.camera, true)
    expect(group.visible).toBe(false); expect(a.body.visible).toBe(true)
    a.camera.userData.seat = seat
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
      a.camera.userData.seat.at.copy(a.camera.position)
      a.vehicle.position.z -= 3
      a.vehicle.updateMatrixWorld(true)
      bowl.update(a.camera, true)
      expect(group.visible).toBe(true); expect(a.body.visible).toBe(false)
    }
    bowl.dispose()
  })

  // Bug this catches: the bowl dropping out, and the buggy's body filling the view, as the
  // driver goes under water. The water's lens rule holds the lens clear of the surface and
  // eases it through over a second, so the lens is metres above a seat that has sunk (2.6 m
  // measured in play, 4 December 2026); the bowl took that distance to mean nobody was in the seat.
  it('stays round the eye while the water carries the lens off the seat', () => {
    params.set(cockpitTreatment.def.id, 1)
    params.set('camera.mode', 1)
    const a = seated()
    a.vehicle.rotation.set(0.3, 1.1, -0.2)
    const bowl = new CockpitBowl(a.vehicle, a.seat, () => new THREE.Color(0x1768b4))
    const group = a.vehicle.getObjectByName('cockpit-bowl')!
    const at = new THREE.Vector3()
    for (const lift of [0, 0.7, 2.6, 5, 1.2, 0]) {
      // The vehicle sinks; the chase camera puts the lens in the seat; the water then lifts the lens.
      a.vehicle.position.y -= 0.5
      a.vehicle.updateMatrixWorld(true)
      a.camera.userData.seat.at.copy(a.seat.getWorldPosition(at))
      a.camera.position.copy(at).setY(at.y + lift)
      bowl.update(a.camera, true)
      expect(group.visible).toBe(true); expect(a.body.visible).toBe(false)
      a.vehicle.updateMatrixWorld(true)
      expect(group.getWorldPosition(at).distanceTo(a.camera.position)).toBeLessThan(1e-6)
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
