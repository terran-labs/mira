import { beforeAll, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import type { System } from '../../src/core/Game'
import { FIXED_DT, initPhysics, RAPIER, WALKER_WALL_GROUPS } from '../../src/core/physics'
import { Materialize } from '../../src/vehicles/effects/Materialize'
import { Omega } from '../../src/vehicles/omega/Omega'
import { loadOmegaShape } from '../../src/vehicles/omega/stockBase'
import { VEHICLE_KINDS } from '../../src/vehicles'
import { PlayerSlot } from '../../src/vehicles/PlayerSlot'
import { Rey } from '../../src/vehicles/rey/Rey'
import { OMEGA_TRANSFER_SECONDS } from '../../src/vehicles/rey/omegaTransfer'
import { capturePlayerSwap, createVehicleSwapper } from '../../src/vehicles/swap'
import { harness } from './harness'

beforeAll(initPhysics)

async function setup(config = 0) {
  const { game, terrain, world, step } = harness()
  const systems = new Set<System>()
  const regenListeners = new Set<() => void>()
  let reshaped = false
  Object.assign(game, {
    add(system: System) { systems.add(system); return system },
    remove(system: System) { systems.delete(system) },
  })
  terrain.onRegenerate = (listener: () => void) => {
    regenListeners.add(listener)
    return () => { regenListeners.delete(listener) }
  }
  terrain.regeneratedByReshape = () => reshaped

  const omega = new Omega(game, terrain, new T.Vector3(6, 1.0, 4), 0.35, config)
  omega.isLocal = true
  const [base, delta] = await loadOmegaShape(config)
  omega.mountSculpted(base, undefined, delta)
  systems.add(omega)
  // Settle Omega squarely on flat ground before stepping out.
  for (let i = 0; i < 60; i++) step(omega)
  omega.body.setLinvel({ x: 0, y: 0, z: 0 }, true)
  omega.body.setAngvel({ x: 0, y: 0, z: 0 }, true)
  omega.update(FIXED_DT, 1)

  const slot = new PlayerSlot(omega)
  const swapper = createVehicleSwapper(game, terrain, slot, () => () => {})
  const materialize = new Materialize(game, terrain)
  let permitted = true
  const presentation = {
    wasHeld: false,
    materialize,
    isHeld: (v: Omega | Rey) => materialize.isHeld(v),
    permitted: () => permitted,
  } as NonNullable<Parameters<typeof swapper.swap>[3]>

  const frame = (dt = FIXED_DT) => {
    for (const s of systems) if (s !== slot.current) s.update?.(dt, 1)
  }
  const triggerRegenerate = (byReshape: boolean) => {
    reshaped = byReshape
    for (const fn of regenListeners) fn()
    reshaped = false
  }
  const exitToRey = () => {
    const pose = capturePlayerSwap(omega, world, true)
    return swapper.swap('rey', 0, pose, presentation) as Rey
  }
  const finishExit = () => {
    const total = Math.ceil((OMEGA_TRANSFER_SECONDS + 1.2) / FIXED_DT)
    for (let i = 0; i < total; i++) {
      step(slot.current)
      slot.current.update(FIXED_DT, 1)
      frame(FIXED_DT)
    }
  }
  const dispose = () => {
    materialize.dispose()
    swapper.dispose()
    slot.current.dispose()
    world.free()
  }
  return {
    game, terrain, world, step, omega, slot, swapper, materialize,
    presentation, frame, triggerRegenerate, exitToRey, finishExit, dispose,
    setPermitted: (value: boolean) => { permitted = value },
  }
}

describe('parked Omega persistence on Rey exit (#1613)', () => {
  it('keeps parked Omega visible, grounded, solid, closed-door, and empty-cab while Rey walks away', async () => {
    const ctx = await setup()
    try {
      const { game, world, step, omega, exitToRey, finishExit, materialize } = ctx
      const parkedPos = new T.Vector3().copy(omega.body.translation())
      const parkedQuat = new T.Quaternion().copy(omega.body.rotation())
      const collidersBefore = world.colliders.len()

      const rey = exitToRey()
      expect(omega.object.parent).toBe(game.scene)
      expect(omega.craft.driver.object.visible).toBe(false)
      expect(materialize.isMaterializing(omega)).toBe(false)
      expect(materialize.isMaterializing(rey)).toBe(false)
      expect(rey.parkedSupport?.length).toBeGreaterThan(0)

      finishExit()

      // Parked Omega stays right where it was parked, never dematerializing.
      expect(omega.object.parent).toBe(game.scene)
      expect(omega.object.visible).toBe(true)
      expect(omega.object.position.distanceTo(parkedPos)).toBeLessThan(1e-4)
      expect(omega.object.quaternion.angleTo(parkedQuat)).toBeLessThan(1e-4)
      expect(omega.craft.driverDoorMatrix!.equals(new T.Matrix4())).toBe(true)
      expect(omega.craft.driver.object.visible).toBe(false)
      expect(materialize.isMaterializing(omega)).toBe(false)
      expect(rey.rig.object.parent).toBe(rey.object)
      expect(world.colliders.len()).toBeGreaterThan(collidersBefore)

      // Parked Omega hull is solid to Rey (walker raycast hits its support colliders).
      const roofRay = new RAPIER.Ray({ x: parkedPos.x, y: parkedPos.y + 3, z: parkedPos.z }, { x: 0, y: -1, z: 0 })
      const hit = world.castRay(roofRay, 4, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, WALKER_WALL_GROUPS, undefined, rey.body)
      expect(hit).not.toBeNull()
      expect(rey.parkedSupport!.includes(hit!.collider)).toBe(true)

      // Walk Rey 5+ m away on foot: parked Omega stays solidly in-world behind him.
      game.input.state.y = 1
      for (let i = 0; i < 100; i++) {
        step(rey)
        rey.update(FIXED_DT, 1)
        ctx.frame(FIXED_DT)
      }
      game.input.state.y = 0
      const walkedDist = new T.Vector3().copy(rey.body.translation()).distanceTo(parkedPos)
      expect(walkedDist).toBeGreaterThan(5)
      expect(omega.object.parent).toBe(game.scene)
      expect(omega.craft.driver.object.visible).toBe(false)
      expect(omega.object.position.distanceTo(parkedPos)).toBeLessThan(1e-4)
    } finally { ctx.dispose() }
  })

  it('still keeps parked Omega in-world when movement cancels exit early or reduced motion skips the climb', async () => {
    const ctx = await setup()
    try {
      const { game, omega, exitToRey, frame, step, setPermitted } = ctx
      const rey = exitToRey()
      for (let i = 0; i < 20; i++) frame(FIXED_DT)
      // Player starts walking mid-exit: animation cancels cleanly, door shuts, Omega stays parked empty.
      rey.input.y = 1
      frame(FIXED_DT)
      rey.input.y = 0
      expect(rey.rig.object.parent).toBe(rey.object)
      expect(omega.object.parent).toBe(game.scene)
      expect(omega.craft.driverDoorMatrix!.equals(new T.Matrix4())).toBe(true)
      expect(omega.craft.driver.object.visible).toBe(false)
      expect(rey.parkedSupport?.length).toBeGreaterThan(0)

      // Re-enter and exit again under reduced motion / ride camera (`permitted: false`).
      ctx.swapper.swap('omega', 0, capturePlayerSwap(rey, ctx.world, true), ctx.presentation)
      for (let i = 0; i < 10; i++) step(omega)
      setPermitted(false)
      const rey2 = exitToRey()
      expect(rey2).toBe(rey)
      expect(omega.object.parent).toBe(game.scene)
      expect(omega.craft.driverDoorMatrix!.equals(new T.Matrix4())).toBe(true)
      expect(omega.craft.driver.object.visible).toBe(false)
      expect(rey.parkedSupport?.length).toBeGreaterThan(0)
    } finally { ctx.dispose() }
  })

  it('re-enters the parked Omega cleanly from the driver door and from nearby without duplication or leaks', async () => {
    const ctx = await setup()
    try {
      const { game, world, step, omega, swapper, presentation, materialize, exitToRey, finishExit, frame } = ctx
      const parkedPos = new T.Vector3().copy(omega.body.translation())
      const parkedQuat = new T.Quaternion().copy(omega.body.rotation())
      const rey = exitToRey()
      finishExit()
      const collidersWithParked = world.colliders.len()
      const boundaryCount = rey.parkedSupport!.length
      expect(boundaryCount).toBeGreaterThan(0)

      // 1) Re-enter directly from the driver door step: climbs back into the same Omega in place.
      const reentered = swapper.swap('omega', 0, capturePlayerSwap(rey, world, true), presentation)
      expect(reentered).toBe(omega)
      expect(materialize.isMaterializing(omega)).toBe(false)
      expect(rey.parkedSupport).toBeUndefined()
      expect(world.colliders.len()).toBe(collidersWithParked - boundaryCount)
      expect(omega.object.parent).toBe(game.scene)
      expect(omega.object.position.distanceTo(parkedPos)).toBeLessThan(1e-4)
      expect(omega.boarding).toBe(true)
      expect(omega.craft.driver.object.visible).toBe(false)

      // Count Omega roots in scene: exactly one (zero duplication).
      const omegaRoots = game.scene.children.filter(c => c === omega.object)
      expect(omegaRoots).toHaveLength(1)

      for (let i = 0; i < Math.ceil((OMEGA_TRANSFER_SECONDS + 0.4) / FIXED_DT); i++) {
        step(omega)
        omega.update(FIXED_DT, 1)
        frame(FIXED_DT)
      }
      expect(omega.boarding).toBe(false)
      expect(omega.craft.driver.object.visible).toBe(true)
      expect(omega.craft.driverDoorMatrix!.equals(new T.Matrix4())).toBe(true)
      expect(rey.rig.object.parent).toBe(rey.object)

      // 2) Exit again, walk around to the passenger side (still within 6 m), and re-enter in place.
      exitToRey()
      finishExit()
      const passengerSpot = new T.Vector3(2.2, 0, 0).applyQuaternion(parkedQuat).add(parkedPos)
      passengerSpot.y = rey.restHeight()
      rey.teleport(passengerSpot, 0)
      rey.wheelsGrounded = 2
      const instant = swapper.swap('omega', 0, capturePlayerSwap(rey, world, true), presentation)
      expect(instant).toBe(omega)
      expect(materialize.isMaterializing(omega)).toBe(false)
      expect(omega.object.position.distanceTo(parkedPos)).toBeLessThan(0.05)
      expect(omega.craft.driver.object.visible).toBe(true)
      expect(rey.parkedSupport).toBeUndefined()
      expect(world.colliders.len()).toBe(collidersWithParked - boundaryCount)

      // 3) Exit again, walk far away (> 10 m), and switch to Omega: cleanly clears parked shell and summons at Rey.
      exitToRey()
      finishExit()
      const farSpot = new T.Vector3(parkedPos.x + 15, rey.restHeight(), parkedPos.z + 15)
      rey.teleport(farSpot, 0)
      rey.wheelsGrounded = 2
      const summoned = swapper.swap('omega', 0, capturePlayerSwap(rey, world, true), presentation)
      expect(summoned).toBe(omega)
      expect(rey.parkedSupport).toBeUndefined()
      expect(world.colliders.len()).toBe(collidersWithParked - boundaryCount)
      const summonedPos = new T.Vector3().copy(omega.body.translation())
      expect(summonedPos.distanceTo(farSpot)).toBeLessThan(3.5)
    } finally { ctx.dispose() }
  })

  it.each(VEHICLE_KINDS.filter(({ kind }) => kind !== 'omega' && kind !== 'rey'))(
    'cleans up left-behind parked Omega when switching from Rey to $kind',
    async ({ kind }) => {
      const ctx = await setup()
      try {
        const { game, world, omega, swapper, presentation, exitToRey, finishExit } = ctx
        const rey = exitToRey()
        finishExit()
        const boundaryCount = rey.parkedSupport!.length
        const collidersWithParked = world.colliders.len()
        expect(omega.object.parent).toBe(game.scene)

        const other = swapper.swap(kind, 0, capturePlayerSwap(rey, world, true), presentation)
        expect(other.kind).toBe(kind)
        expect(omega.object.parent).toBeNull()
        expect(omega.craft.driver.object.visible).toBe(true)
        expect(omega.craft.driverDoorMatrix!.equals(new T.Matrix4())).toBe(true)
        expect(rey.parkedSupport).toBeUndefined()
        // All parked boundary colliders were removed (accounting for the new vehicle's own colliders).
        const newVehicleColliders = other.body.numColliders()
        expect(world.colliders.len()).toBe(collidersWithParked - boundaryCount + newVehicleColliders)
      } finally { ctx.dispose() }
    },
  )

  it('cleans up parked Omega on world reset, terrain rebuild, ground loss, and swapper disposal with zero leaks', async () => {
    const ctx = await setup()
    try {
      const { game, world, terrain, omega, swapper, exitToRey, finishExit, triggerRegenerate, frame } = ctx

      // 1) World reset on Rey clears parked Omega.
      const rey = exitToRey()
      finishExit()
      const boundaryCount = rey.parkedSupport!.length
      const collidersWithParked = world.colliders.len()
      rey.resetForWorld()
      expect(omega.object.parent).toBeNull()
      expect(omega.craft.driver.object.visible).toBe(true)
      expect(rey.parkedSupport).toBeUndefined()
      expect(world.colliders.len()).toBe(collidersWithParked - boundaryCount)

      // 2) Full terrain rebuild clears parked Omega.
      swapper.swap('omega')
      omega.wheelsGrounded = 4
      exitToRey()
      finishExit()
      expect(omega.object.parent).toBe(game.scene)
      triggerRegenerate(false)
      expect(omega.object.parent).toBeNull()
      expect(rey.parkedSupport).toBeUndefined()
      expect(world.colliders.len()).toBe(collidersWithParked - boundaryCount)

      // 3) Ground dropping away under parked Omega clears it on update.
      swapper.swap('omega')
      omega.wheelsGrounded = 4
      exitToRey()
      finishExit()
      expect(omega.object.parent).toBe(game.scene)
      const origHeight = terrain.heightAt
      terrain.heightAt = () => -2
      frame(FIXED_DT)
      expect(omega.object.parent).toBeNull()
      expect(rey.parkedSupport).toBeUndefined()
      expect(world.colliders.len()).toBe(collidersWithParked - boundaryCount)
      terrain.heightAt = origHeight

      // 4) Seam wrap shifts parked Omega and its boundary colliders cleanly.
      swapper.swap('omega')
      omega.wheelsGrounded = 4
      exitToRey()
      finishExit()
      const beforeX = omega.object.position.x
      const beforeColliderX = rey.parkedSupport![0].translation().x
      rey.shiftBy(100, -50)
      expect(omega.object.position.x).toBeCloseTo(beforeX + 100, 4)
      expect(rey.parkedSupport![0].translation().x).toBeCloseTo(beforeColliderX + 100, 4)

      // 5) Disposing swapper frees parked boundary colliders and clears scene & parkedSupport.
      const reyColliders = rey.body.numColliders()
      const omegaColliders = omega.body.numColliders()
      const collidersBeforeDispose = world.colliders.len()
      swapper.dispose()
      expect(omega.object.parent).toBeNull()
      expect(rey.parkedSupport).toBeUndefined()
      // Both the parked boundary colliders and the cached Omega's own colliders are freed; only ground + Rey remain.
      expect(world.colliders.len()).toBe(collidersBeforeDispose - boundaryCount - omegaColliders)
      expect(rey.body.numColliders()).toBe(reyColliders)
    } finally {
      ctx.materialize.dispose()
      ctx.swapper.dispose()
      ctx.slot.current.dispose()
      ctx.world.free()
    }
  })
})
