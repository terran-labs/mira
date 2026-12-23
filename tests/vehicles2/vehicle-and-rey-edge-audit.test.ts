import { beforeAll, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { FIXED_DT, initPhysics } from '../../src/core/physics'
import { onRescue, type RescueCause } from '../../src/core/rescueLog'
import { createVehicle } from '../../src/vehicles'
import { Rey } from '../../src/vehicles/rey/Rey'
import { harness } from './harness'

beforeAll(initPhysics)

describe('Vehicle & Rey toroidal wrap-seam and non-finite resilience', () => {
  it('Rey defensive shield intercepts and deflects a speeding vehicle across the toroidal wrap seam', () => {
    const h = harness()
    ;(h.terrain as { wrapSize?: number }).wrapSize = 2048
    const rey = createVehicle(h.game, h.terrain, 'rey', new THREE.Vector3(1022, 1.5, 0), 0) as Rey
    const oncoming = createVehicle(h.game, h.terrain, 'buggy', new THREE.Vector3(-1022, 1.5, 0), 0)
    rey.isLocal = true
    oncoming.isLocal = false
    try {
      // Settle mass/colliders once, then place Rey and oncoming buggy 4 m apart across the +-1024 m seam.
      h.world.step()
      rey.teleport(new THREE.Vector3(1022, 1.5, 0), 0)
      oncoming.teleport(new THREE.Vector3(-1022, 1.5, 0), 0)
      // Oncoming buggy races in -x direction toward Rey across the seam (wrapDelta(1022, -1022, 2048) = +4 m).
      oncoming.body.setLinvel({ x: -30, y: 0, z: 0 }, true)
      rey.body.setLinvel({ x: 0, y: 0, z: 0 }, true)

      const vxBefore = oncoming.body.linvel().x
      rey.fixedUpdate(FIXED_DT)
      h.world.step()
      rey.postPhysics(FIXED_DT)

      // Shield should push oncoming buggy away in +x (reducing its -30 m/s inward speed) and stay finite.
      const vxAfter = oncoming.body.linvel().x
      expect(Number.isFinite(vxAfter)).toBe(true)
      expect(vxAfter).toBeGreaterThan(vxBefore + 1)
    } finally {
      oncoming.dispose()
      rey.dispose()
      h.world.free()
    }
  })

  it('Vehicle.localSafety rescues non-finite body translations via reportRescue("nonfinite") and zeroes non-finite velocities', () => {
    const h = harness()
    const buggy = createVehicle(h.game, h.terrain, 'buggy', new THREE.Vector3(0, 2, 0), 0)
    buggy.isLocal = true
    const causes: RescueCause[] = []
    const unsub = onRescue((cause) => causes.push(cause))
    try {
      h.world.step()

      // Case 1: non-finite translation triggers nonfinite rescue net and teleports back to spawn.
      const origTrans = buggy.body.translation.bind(buggy.body)
      const teleportSpy = vi.spyOn(buggy, 'teleport')
      buggy.body.translation = () => ({ x: NaN, y: 2, z: 0 })
      const res1 = (buggy as unknown as { localSafety(): unknown }).localSafety()
      expect(res1).toBeNull()
      expect(causes).toContain('nonfinite')
      expect(teleportSpy).toHaveBeenCalledTimes(1)
      buggy.body.translation = origTrans

      // Case 2: non-finite linvel is zeroed cleanly rather than propagating NaN.
      const origLinvel = buggy.body.linvel.bind(buggy.body)
      const setLinvelSpy = vi.spyOn(buggy.body, 'setLinvel')
      buggy.body.linvel = () => ({ x: Infinity, y: NaN, z: 0 })
      const res2 = (buggy as unknown as { localSafety(): { speedSq: number; v: { x: number; y: number; z: number } } | null }).localSafety()
      expect(res2).not.toBeNull()
      expect(res2!.speedSq).toBe(0)
      expect(Number.isFinite(res2!.v.x + res2!.v.y + res2!.v.z)).toBe(true)
      expect(setLinvelSpy).toHaveBeenCalled()
      buggy.body.linvel = origLinvel
    } finally {
      unsub()
      buggy.dispose()
      h.world.free()
    }
  })
})
