import { beforeAll, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import type { System } from '../../src/core/Game'
import { initPhysics } from '../../src/core/physics'
import { attachVehicleEffects } from '../../src/vehicles/effects'
import { hasCone } from '../../src/vehicles/effects/cones'
import { headlampMounts } from '../../src/vehicles/effects/headlampOptics'
import { headlightsEnabled, headlightBrightness } from '../../src/vehicles/effects/headlights'
import { HeadlightSpot } from '../../src/vehicles/effects/headlightSpot'
import { lampPoseFor } from '../../src/vehicles/effects/lamps'
import { getActivePoolLight } from '../../src/vehicles/effects/poolLight'
import { Rey } from '../../src/vehicles/rey/Rey'
import { torsoForms } from '../../src/vehicles/rey/sculptForms'
import { harness } from './harness'

beforeAll(initPhysics)

it('keeps one forward light on the moving chest lens with no car lamps or mist cones (#1985)', () => {
  const { game, terrain, world } = harness()
  const systems = new Set<System>()
  Object.assign(game, {
    add(system: System) { systems.add(system); return system },
    remove(system: System) { if (systems.delete(system)) system.dispose?.() },
    camera: new T.PerspectiveCamera(),
    renderer: { toneMappingExposure: 1 },
  })
  const rey = new Rey(game, terrain, new T.Vector3(0, 1, 0))
  const spots = [0, 1].map(() => new HeadlightSpot())
  const enabled = headlightsEnabled.value, brightness = headlightBrightness.value
  headlightsEnabled.value = true
  headlightBrightness.value = .125
  game.scene.userData.headlightLevel = 1
  const detach = attachVehicleEffects(game, terrain, rey, { local: true, spots })
  const tick = () => {
    for (const system of systems) if (system !== rey) system.update?.(1 / 60, 1)
    game.scene.updateMatrixWorld(true)
  }
  try {
    expect(rey.object.userData.ownLamps).toBe(true)
    expect(hasCone(rey.kind)).toBe(false)
    expect(headlampMounts(rey.kind, lampPoseFor(rey.kind))).toBeNull()
    const lens = new T.Box3()
    torsoForms((surface, geometry) => {
      if (surface === 'core') lens.setFromBufferAttribute(geometry.attributes.position as T.BufferAttribute)
      geometry.dispose()
    }, 0)
    expect(lens.isEmpty()).toBe(false)
    expect(lens.max.z).toBeLessThan(0)
    for (let frame = 0; frame < 60; frame++) tick()
    for (const [speed, steer, boardBlend] of [[0, 0, 0], [2, .3, 0], [8, 0, 0], [.4, 1, 0], [15, -.6, 1]]) {
      for (let frame = 0; frame < 25; frame++) {
        rey.object.position.z -= speed / 60
        rey.object.rotation.y += steer / 12
        rey.rig.update({ dt: 1 / 60, speed, forwardSpeed: speed, lateralSpeed: 0, verticalSpeed: 0,
          steer, grounded: true, boardBlend, bankRad: steer * boardBlend, glideBlend: 0, towed: false, crouch: 0 })
        tick()
        const active = spots.filter(spot => spot.intensity > 0)
        expect(active).toHaveLength(1)
        const origin = active[0].getWorldPosition(new T.Vector3())
        const direction = active[0].target.getWorldPosition(new T.Vector3()).sub(origin).normalize()
        expect(direction.dot(new T.Vector3(0, 0, -1).applyQuaternion(rey.object.quaternion))).toBeGreaterThan(0)
        expect(lens.distanceToPoint(rey.rig.torso.worldToLocal(origin))).toBeLessThan(1e-5)
      }
    }
    headlightsEnabled.value = false
    for (let frame = 0; frame < 60; frame++) tick()
    expect(spots.every(spot => spot.intensity === 0)).toBe(true)
    // Lower quality tiers replace real spots with a ground pool.
    const pool = getActivePoolLight()
    expect(pool.intensity).toBeGreaterThan(0)
    const origin = new T.Vector3(pool.lampX, pool.lampY, pool.lampZ)
    expect(lens.distanceToPoint(rey.rig.torso.worldToLocal(origin))).toBeLessThan(1e-5)
  } finally {
    detach()
    for (const spot of spots) spot.dispose()
    rey.dispose()
    world.free()
    headlightsEnabled.value = enabled
    headlightBrightness.value = brightness
  }
})
