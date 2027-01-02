import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { LINE_START } from '../../src/bots/duck'
import { ChaseCamera } from '../../src/core/ChaseCamera'
import { LENS_HIDE_ENTER, LENS_HIDE_EXIT, VehicleLensHide } from '../../src/core/vehicleLensHide'
import { initPhysics } from '../../src/core/physics'
import { createVehicle } from '../../src/vehicles'
import { VehicleHidden, type Vehicle } from '../../src/vehicles/Vehicle'
import { harness } from '../vehicles2/harness'

beforeAll(initPhysics)
afterEach(() => {
  for (const p of params.all()) if (p.def.group === 'Camera') params.set(p.def.id, p.def.default)
})

/** World-space eye plus the 4 corners and 4 edge midpoints of the camera's near plane. */
function nearPlaneSamples(camera: THREE.PerspectiveCamera): THREE.Vector3[] {
  const near = camera.near
  const hh = near * Math.tan(camera.fov * Math.PI / 360)
  const hw = hh * camera.aspect
  const right = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion)
  const up = new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion)
  const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion)
  const center = camera.position.clone().addScaledVector(fwd, near)
  const out = [camera.position.clone(), center]
  for (const sx of [-1, 0, 1]) {
    for (const sy of [-1, 0, 1]) {
      if (sx === 0 && sy === 0) continue
      out.push(center.clone().addScaledVector(right, sx * hw).addScaledVector(up, sy * hh))
    }
  }
  return out
}

/** True when any point in `samples` lies inside `vehicle`'s local bounding box. */
function anySampleInVehicleBox(samples: readonly THREE.Vector3[], vehicle: Vehicle, helper: VehicleLensHide): boolean {
  const box = new THREE.Box3()
  if (!helper.localBounds(vehicle, box)) return false
  const inv = vehicle.object.quaternion.clone().invert()
  const local = new THREE.Vector3()
  for (const p of samples) {
    local.subVectors(p, vehicle.object.position).applyQuaternion(inv)
    if (box.containsPoint(local)) return true
  }
  return false
}

describe('Near-plane hiding for bots and other vehicles (#2140)', () => {
  it.each([
    ['desktop 16:9', 16 / 9, 80],
    ['phone portrait 9:19.5', 9 / 19.5, 95],
  ])('hides a car driven slowly through the chase camera from behind with zero cut pieces (%s)', (_label, aspect, fov) => {
    const { world, game, terrain } = harness(0, false)
    const camera = new THREE.PerspectiveCamera(fov, aspect, 0.5, 2000)
    Object.assign(game, { camera })
    const player = createVehicle(game, terrain, 'buggy', new THREE.Vector3(0, 0.69, 0), 0)
    const bot = createVehicle(game, terrain, 'buggy', new THREE.Vector3(0, 0.69, 18), 0)
    const chase = new ChaseCamera(game, terrain)
    const probe = new VehicleLensHide()
    try {
      player.snapPose(new THREE.Vector3(0, player.restHeight(), 0), new THREE.Quaternion())
      bot.snapPose(new THREE.Vector3(0, bot.restHeight(), 18), new THREE.Quaternion())
      chase.setVehicle(player)
      // Settle chase camera behind the player at its standard ~9.25 m stand.
      for (let i = 0; i < 60; i++) chase.update(1 / 60)

      let sawHidden = false
      let sawVisibleBefore = false
      let sawVisibleAfter = false
      let transitions = 0
      let prevVisible = bot.object.visible

      // Drive the bot slowly straight through the camera from 18 m behind the player to 2.5 m behind.
      for (let z = 18; z >= 2.5; z -= 0.05) {
        const pos = new THREE.Vector3(0, bot.restHeight(), z)
        bot.object.position.copy(pos)
        bot.body.setTranslation(pos, true)
        chase.update(1 / 60)
        chase.prepareWorldDraw()

        const samples = nearPlaneSamples(camera)
        const cutting = anySampleInVehicleBox(samples, bot, probe)
        if (cutting) {
          expect(bot.object.visible, `bot visible while near plane cuts box at z=${z.toFixed(2)}`).toBe(false)
          expect(bot.hiddenBy & VehicleHidden.lens).toBe(VehicleHidden.lens)
        }
        // The player's own vehicle is never hidden by near-lens hiding.
        expect(player.object.visible).toBe(true)
        expect(player.hiddenBy & VehicleHidden.lens).toBe(0)

        if (!bot.object.visible) sawHidden = true
        else if (z > 14) sawVisibleBefore = true
        else if (z < 4) sawVisibleAfter = true

        if (bot.object.visible !== prevVisible) {
          transitions++
          prevVisible = bot.object.visible
        }
      }

      expect(sawVisibleBefore).toBe(true)
      expect(sawHidden).toBe(true)
      expect(sawVisibleAfter).toBe(true)
      // Exactly one clean hide on entry and one clean reveal on exit: zero flicker.
      expect(transitions).toBe(2)
      // Bots keep their existing LINE_START = 8 m follow distance.
      expect(LINE_START).toBe(8)
    } finally {
      chase.dispose()
      bot.dispose()
      player.dispose()
      world.free()
    }
  })

  it('hides the first following bot at LINE_START = 8 m when the chase camera near plane dips into its roof', () => {
    const { world, game, terrain } = harness(0, false)
    const camera = new THREE.PerspectiveCamera(80, 16 / 9, 0.5, 2000)
    Object.assign(game, { camera })
    const player = createVehicle(game, terrain, 'buggy', new THREE.Vector3(0, 0.69, 0), 0)
    const bot = createVehicle(game, terrain, 'buggy', new THREE.Vector3(0, 0.69, LINE_START), 0)
    const chase = new ChaseCamera(game, terrain)
    try {
      player.snapPose(new THREE.Vector3(0, player.restHeight(), 0), new THREE.Quaternion())
      bot.snapPose(new THREE.Vector3(0, bot.restHeight(), LINE_START), new THREE.Quaternion())
      chase.setVehicle(player)
      for (let i = 0; i < 60; i++) chase.update(1 / 60)
      chase.prepareWorldDraw()

      expect(bot.object.visible).toBe(false)
      expect(bot.hiddenBy & VehicleHidden.lens).toBe(VehicleHidden.lens)
      expect(player.object.visible).toBe(true)
    } finally {
      chase.dispose()
      bot.dispose()
      player.dispose()
      world.free()
    }
  })

  it('applies hysteresis slack at the box edge so micro-jitter never flickers', () => {
    const { world, game, terrain } = harness(0, false)
    const camera = new THREE.PerspectiveCamera(80, 16 / 9, 0.5, 2000)
    camera.position.set(0, 1.0, 0)
    camera.lookAt(0, 1.0, -10)
    camera.updateMatrixWorld()
    Object.assign(game, { camera })

    const other = createVehicle(game, terrain, 'buggy', new THREE.Vector3(0, 0.69, -10), 0)
    const hide = new VehicleLensHide()
    const box = new THREE.Box3()
    try {
      expect(hide.localBounds(other, box)).toBe(true)
      // Near plane sits at z = -0.5. Place the car's tail (box.max.z) right across the enter/exit band.
      const tailOffset = box.max.z
      const atGap = (gapPastNear: number) => {
        other.object.position.set(0, 0.69, -camera.near - tailOffset - gapPastNear)
        hide.update(camera, game.scene, null, null)
        return other.object.visible
      }

      // Start clearly outside exit slack -> visible.
      expect(atGap(LENS_HIDE_EXIT + 0.15)).toBe(true)
      // Step inside the deadband (between enter and exit) -> stays visible.
      expect(atGap((LENS_HIDE_ENTER + LENS_HIDE_EXIT) * 0.5)).toBe(true)
      // Cross inside enter slack -> hides.
      expect(atGap(LENS_HIDE_ENTER - 0.05)).toBe(false)
      // Jitter back and forth inside the hysteresis band -> stays hidden with zero flicker.
      for (let i = 0; i < 10; i++) {
        const gap = i % 2 === 0 ? LENS_HIDE_ENTER + 0.05 : LENS_HIDE_EXIT - 0.05
        expect(atGap(gap), `flickered at jitter step ${i} (gap=${gap})`).toBe(false)
      }
      // Finally move past exit slack -> reveals cleanly.
      expect(atGap(LENS_HIDE_EXIT + 0.05)).toBe(true)
      // Jitter back inside the deadband -> stays visible with zero flicker.
      for (let i = 0; i < 10; i++) {
        const gap = i % 2 === 0 ? LENS_HIDE_EXIT - 0.05 : LENS_HIDE_ENTER + 0.05
        expect(atGap(gap), `re-hid early at jitter step ${i} (gap=${gap})`).toBe(true)
      }
    } finally {
      hide.clear()
      other.dispose()
      world.free()
    }
  })

  it('hides when only a corner of the near plane grazes a vehicle side, catches late motion in prepareWorldDraw, and preserves other VehicleHidden bits', () => {
    const { world, game, terrain } = harness(0, false)
    const camera = new THREE.PerspectiveCamera(80, 16 / 9, 0.5, 2000)
    Object.assign(game, { camera })

    const player = createVehicle(game, terrain, 'buggy', new THREE.Vector3(0, 0.69, 0), 0)
    const peer = createVehicle(game, terrain, 'cyber', new THREE.Vector3(0, 0.9, 30), 0)
    const chase = new ChaseCamera(game, terrain)
    const probe = new VehicleLensHide()
    const box = new THREE.Box3()
    try {
      player.snapPose(new THREE.Vector3(0, player.restHeight(), 0), new THREE.Quaternion())
      chase.setVehicle(player)
      for (let i = 0; i < 30; i++) chase.update(1 / 60)

      expect(probe.localBounds(peer, box)).toBe(true)
      // Place peer so its left flank sits inside the right edge of the near plane while camera eye is well outside.
      const hh = camera.near * Math.tan(camera.fov * Math.PI / 360)
      const hw = hh * camera.aspect
      const right = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion)
      const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion)
      const nearCenter = camera.position.clone().addScaledVector(fwd, camera.near)
      const halfWidth = (box.max.x - box.min.x) * 0.5
      // Put peer's left face at x = hw - 0.05 in camera space (inside near-plane right corner, far from eye at x = 0).
      peer.object.position.copy(nearCenter).addScaledVector(right, hw - 0.05 + halfWidth)
      peer.object.position.y = camera.position.y - 0.3

      // Simulate bot/remote moving AFTER ChaseCamera.update(): prepareWorldDraw must still catch it before render.
      expect(peer.object.visible).toBe(true)
      chase.prepareWorldDraw()
      expect(peer.object.visible).toBe(false)
      expect(peer.hiddenBy & VehicleHidden.lens).toBe(VehicleHidden.lens)

      // Combining with VehicleHidden.conceal keeps the vehicle hidden after lens clears.
      peer.setHidden(VehicleHidden.conceal, true)
      peer.object.position.set(0, 0.9, 40)
      chase.prepareWorldDraw()
      expect(peer.hiddenBy & VehicleHidden.lens).toBe(0)
      expect(peer.hiddenBy & VehicleHidden.conceal).toBe(VehicleHidden.conceal)
      expect(peer.object.visible).toBe(false)
      peer.setHidden(VehicleHidden.conceal, false)
      expect(peer.object.visible).toBe(true)

      // Disposing ChaseCamera clears any active lens hide.
      peer.object.position.copy(nearCenter)
      chase.prepareWorldDraw()
      expect(peer.object.visible).toBe(false)
      chase.dispose()
      expect(peer.hiddenBy & VehicleHidden.lens).toBe(0)
      expect(peer.object.visible).toBe(true)
    } finally {
      chase.dispose()
      peer.dispose()
      player.dispose()
      world.free()
    }
  })
})
