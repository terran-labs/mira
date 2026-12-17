import { beforeAll, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import type { System } from '../../src/core/Game'
import { initPhysics } from '../../src/core/physics'
import { Materialize } from '../../src/vehicles/effects/Materialize'
import { Omega } from '../../src/vehicles/omega/Omega'
import { loadOmegaShape } from '../../src/vehicles/omega/stockBase'
import { PlayerSlot } from '../../src/vehicles/PlayerSlot'
import { Rey } from '../../src/vehicles/rey/Rey'
import { canTransfer } from '../../src/vehicles/rey/omegaTransfer'
import { capturePlayerSwap, createVehicleSwapper } from '../../src/vehicles/swap'
import { harness } from './harness'

beforeAll(initPhysics)

async function setup() {
  const { game, terrain, world } = harness()
  const systems = new Set<System>()
  Object.assign(game, {
    add(system: System) { systems.add(system); return system },
    remove(system: System) { systems.delete(system) },
  })
  const rey = new Rey(game, terrain, new T.Vector3(10, .95, 5), .4)
  rey.isLocal = true
  systems.add(rey)
  const slot = new PlayerSlot(rey)
  const swapper = createVehicleSwapper(game, terrain, slot, () => () => {})
  const omega = swapper.swap('omega') as Omega
  const [base] = await loadOmegaShape(0)
  omega.mountSculpted(base)
  swapper.swap('rey')
  const presentation = { wasHeld: false, isHeld: () => false, permitted: () => true }
  const frame = (seconds: number) => {
    for (const system of systems) if (system !== slot.current) system.update?.(seconds, 1)
  }
  const dispose = () => { swapper.dispose(); slot.current.dispose(); world.free() }
  return { game, terrain, world, rey, omega, slot, swapper, presentation, frame, dispose }
}

describe('local Rey / Omega transfer', () => {
  it('reuses one rider and a parked hull in reverse without changing the active swap pose', async () => {
    const { game, world, rey, omega, slot, swapper, presentation, frame, dispose } = await setup()
    try {
      const bones = rey.rig.object.children.slice()
      const pose = capturePlayerSwap(rey, world, true)
      const next = swapper.swap('omega', 0, pose, presentation)
      expect(next).toBe(omega)
      expect(omega.craft.driver.object.visible).toBe(false)
      expect(rey.rig.object.parent).toBe(game.scene)
      expect(rey.body.isEnabled()).toBe(false)
      expect(omega.body.isEnabled()).toBe(true)

      // A held or unlanded truck leaves the original rider waiting on the ground.
      const start = rey.rig.object.position.clone()
      frame(.25)
      expect(rey.rig.object.position).toEqual(start)
      omega.wheelsGrounded = 4
      frame(.49)
      expect(rey.rig.object.position.distanceTo(start)).toBeGreaterThan(.1)
      const sole = omega.object.worldToLocal(rey.rig.leftLeg.ankle.localToWorld(new T.Vector3(0, -.109, -.039)))
      const palm = omega.object.worldToLocal(rey.rig.leftArm.elbow.localToWorld(new T.Vector3(0, -.25, 0)))
      expect(sole.distanceTo(new T.Vector3(-1.06, -.502, -.346))).toBeLessThan(.025)
      expect(palm.distanceTo(new T.Vector3(-.93, .495, -.48))).toBeLessThan(.035)
      frame(1.5)
      expect(rey.rig.object.parent).toBe(rey.object)
      expect(omega.craft.driver.object.visible).toBe(true)

      const exitPose = capturePlayerSwap(omega, world)
      const authoredPosition = rey.rig.object.position.clone()
      const authoredFacing = rey.rig.object.quaternion.clone()
      let held = true
      swapper.swap('rey', 0, exitPose, { ...presentation, isHeld: () => held })
      expect(slot.current).toBe(rey)
      expect(omega.body.isEnabled()).toBe(false)
      expect(omega.object.parent).toBe(game.scene)
      expect(omega.craft.driver.object.visible).toBe(false)
      expect(rey.rig.object.parent).toBe(game.scene)
      expect(rey.body.linvel()).toEqual(exitPose.linvel)
      expect(rey.body.translation().x).toBe(exitPose.position.x)
      expect(rey.body.translation().z).toBe(exitPose.position.z)

      frame(.50)
      expect(rey.rig.object.parent).toBe(game.scene)
      frame(1.5)
      expect(omega.object.parent).toBeNull()
      expect(omega.craft.driver.object.visible).toBe(true)
      expect(rey.rig.object.parent).toBe(game.scene)
      const landing = rey.rig.object.position.clone()
      const live = rey.object.localToWorld(authoredPosition.clone())
      frame(.50)
      expect(rey.rig.object.position.distanceTo(live)).toBeLessThan(landing.distanceTo(live))
      expect(rey.rig.object.position.distanceTo(live)).toBeGreaterThan(.25)
      frame(.50)
      expect(rey.rig.object.parent).toBe(game.scene)
      expect(rey.rig.object.position.x).toBeCloseTo(live.x)
      expect(rey.rig.object.position.z).toBeCloseTo(live.z)
      held = false
      frame(.35)
      expect(rey.rig.object.parent).toBe(rey.object)
      expect(rey.rig.object.position).toEqual(authoredPosition)
      expect(rey.rig.object.quaternion.equals(authoredFacing)).toBe(true)
      expect(rey.rig.object.children).toEqual(bones)
    } finally { dispose() }
  })

  it('returns directly to the regular swap when moving, remote, held, or in liquid', async () => {
    const { terrain, world, rey, dispose } = await setup()
    try {
      const pose = capturePlayerSwap(rey, world, true)
      expect(canTransfer(pose, rey, terrain, false)).toBe(true)
      expect(canTransfer({ ...pose, linvel: { x: 1, y: 0, z: 0 } }, rey, terrain, false)).toBe(false)
      expect(canTransfer(pose, rey, terrain, true)).toBe(false)
      rey.input.brakes = true
      expect(canTransfer(pose, rey, terrain, false)).toBe(false)
      rey.input.brakes = false
      expect(canTransfer(pose, rey, { heightAt: () => 0, liquidHeightAt: () => 2 }, false)).toBe(false)
      rey.isLocal = false
      expect(canTransfer(pose, rey, terrain, false)).toBe(false)
    } finally { dispose() }
  })

  it('keeps the normal arrival hold and cleans up a climb interrupted by another swap', async () => {
    const { game, terrain, world, rey, omega, swapper, presentation, frame, dispose } = await setup()
    const materialize = new Materialize(game, terrain)
    try {
      const pose = capturePlayerSwap(rey, world, true)
      swapper.swap('omega', 0, pose, { ...presentation, isHeld: v => materialize.isHeld(v) })
      void materialize.begin(omega, { swap: 'resting' })
      expect(materialize.isHeld(omega)).toBe(true)
      const restingOnGround = rey.rig.object.position.clone()
      omega.update(.25, 1)
      frame(.25)
      expect(rey.rig.object.position).toEqual(restingOnGround)
      expect(rey.rig.object.parent).toBe(game.scene)
      expect(omega.craft.driver.object.visible).toBe(false)
      materialize.cancel(omega)
      swapper.swap('rey', 0, undefined, { ...presentation, wasHeld: true })
      expect(rey.rig.object.parent).toBe(rey.object)
      expect(omega.object.parent).toBeNull()
      expect(omega.craft.driver.object.visible).toBe(true)
    } finally { materialize.dispose(); dispose() }
  })
})
