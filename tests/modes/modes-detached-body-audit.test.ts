import { describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { BoundsGuard, TagMarker } from '../../src/modes/Tag'
import { LocalRescue } from '../../src/modes/Koth'

describe('mode system detached and invalid Rapier body guards', () => {
  it('BoundsGuard.postPhysics skips cleanly when the vehicle is detached or its Rapier body is invalid', () => {
    const translation = vi.fn(() => ({ x: 0, y: -500, z: 0 }))
    const teleport = vi.fn()
    const onReset = vi.fn()
    const terrain = {
      size: 2048,
      wrapSize: 2048,
      spawnPoint: () => ({ position: new THREE.Vector3(0, 5, 0), heading: 0 }),
    }

    const detachedPlayer = {
      detached: true,
      body: { isValid: () => true, translation, linvel: vi.fn(), setLinvel: vi.fn() },
      teleport,
    }
    const guardDetached = new BoundsGuard(detachedPlayer as never, terrain as never)
    guardDetached.onReset = onReset
    guardDetached.postPhysics()
    expect(translation).not.toHaveBeenCalled()
    expect(teleport).not.toHaveBeenCalled()
    expect(onReset).not.toHaveBeenCalled()

    const invalidBodyPlayer = {
      detached: false,
      body: { isValid: () => false, translation, linvel: vi.fn(), setLinvel: vi.fn() },
      teleport,
    }
    const guardInvalid = new BoundsGuard(invalidBodyPlayer as never, terrain as never)
    guardInvalid.onReset = onReset
    guardInvalid.postPhysics()
    expect(translation).not.toHaveBeenCalled()
    expect(teleport).not.toHaveBeenCalled()
    expect(onReset).not.toHaveBeenCalled()
  })

  it('LocalRescue.check skips cleanly when the vehicle is detached or its Rapier body is invalid', () => {
    const translation = vi.fn(() => ({ x: 0, y: -10, z: 0 }))
    const onStuck = vi.fn()
    const game = { time: 5 }
    const terrain = {
      liquidKindAt: () => 'lava' as const,
      liquidHeightAt: () => 0,
    }

    const detachedRescue = new LocalRescue(
      game as never,
      terrain as never,
      { detached: true, body: { isValid: () => true, translation } } as never,
    )
    detachedRescue.onStuck = onStuck
    detachedRescue.check()
    expect(translation).not.toHaveBeenCalled()
    expect(onStuck).not.toHaveBeenCalled()
    expect(detachedRescue.stuck).toBe(false)

    const invalidRescue = new LocalRescue(
      game as never,
      terrain as never,
      { detached: false, body: { isValid: () => false, translation } } as never,
    )
    invalidRescue.onStuck = onStuck
    invalidRescue.check()
    expect(translation).not.toHaveBeenCalled()
    expect(onStuck).not.toHaveBeenCalled()
    expect(invalidRescue.stuck).toBe(false)
  })

  it('TagMarker hides when its target vehicle is detached', () => {
    const scene = new THREE.Scene()
    const marker = new TagMarker({ scene, camera: new THREE.PerspectiveCamera() } as never)
    const target = { detached: false, object: new THREE.Object3D(), zorb: { active: false } }
    target.object.position.set(10, 5, 20)
    marker.target = target as never

    marker.update(0.016)
    const group = scene.children[0]
    expect(group.visible).toBe(true)

    target.detached = true
    marker.update(0.016)
    expect(group.visible).toBe(false)

    marker.dispose()
  })
})
