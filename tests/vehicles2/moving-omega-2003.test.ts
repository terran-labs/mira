import { beforeAll, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { MARS_GRAVITY } from '../../shared/params'
import type { System } from '../../src/core/Game'
import { FIXED_DT, initPhysics, RAPIER } from '../../src/core/physics'
import { Materialize } from '../../src/vehicles/effects/Materialize'
import { HINGE_X } from '../../src/vehicles/omega/driverDoor'
import { Omega } from '../../src/vehicles/omega/Omega'
import { omegaRoofCrown, ROOF_BAY_PITCH, ROOF_BAY_Z } from '../../src/vehicles/omega/omegaGlb'
import { loadOmegaShape } from '../../src/vehicles/omega/stockBase'
import { PlayerSlot } from '../../src/vehicles/PlayerSlot'
import { MOVING_SPEED, ROOF_SPEED } from '../../src/vehicles/rey/movingOmegaTransfer'
import type { Rey } from '../../src/vehicles/rey/Rey'
import { createVehicleSwapper } from '../../src/vehicles/swap'
import { harness } from './harness'

beforeAll(initPhysics)

async function drive(speed: number, ceiling = false, gravity?: number) {
  const { game, terrain, world, step } = harness(gravity)
  const systems = new Set<System>()
  Object.assign(game, {
    add(s: System) { systems.add(s); return s },
    remove(s: System) { systems.delete(s) },
  })
  if (ceiling) world.createCollider(RAPIER.ColliderDesc.cuboid(30, .1, 80).setTranslation(0, 2.65, 0))
  const omega = new Omega(game, terrain, new T.Vector3(0, 1, 0), 0, 0)
  const [base, delta] = await loadOmegaShape(0)
  omega.mountSculpted(base, undefined, delta)
  omega.isLocal = true
  step(omega, 65)
  omega.body.setLinvel({ x: 0, y: 0, z: -speed }, true)
  omega.body.setAngvel({ x: 0, y: 0, z: 0 }, true)
  omega.update(FIXED_DT, 1)
  const slot = new PlayerSlot(omega)
  const swapper = createVehicleSwapper(game, terrain, slot, () => () => {})
  const materialize = new Materialize(game, terrain)
  const swap = (kind: 'omega' | 'rey') => {
    materialize.cancel(slot.current)
    return swapper.swap(kind, 0, undefined, {
      materialize, wasHeld: false, isHeld: v => materialize.isHeld(v), permitted: () => true,
    })
  }
  const tick = () => {
    const v = slot.current
    materialize.fixedUpdate(FIXED_DT)
    step(v)
    v.update(FIXED_DT, 1)
    for (const system of systems) if (system !== v) system.update?.(FIXED_DT, 1)
    expect(v.teleportSeq).toBe(0)
    expect(Number.isFinite(v.body.translation().y + v.body.linvel().z)).toBe(true)
  }
  return { omega, swap, tick, game, materialize, dispose() {
    materialize.dispose()
    swapper.dispose()
    slot.current.dispose()
    world.free()
  } }
}

const fast = ROOF_SPEED * 1.5
const cruise = (ROOF_SPEED + MOVING_SPEED) / 2
describe('moving Omega handoff', () => {
  it.each([0, MOVING_SPEED * .85])('parks an empty, solid truck at %s m/s', async speed => {
    const d = await drive(speed)
    try {
      const rey = d.swap('rey') as Rey
      for (let i = 0; i < .8 / FIXED_DT; i++) d.tick()
      expect(rey.rig.object.parent).toBe(d.game.scene)
      expect(rey.parkedSupport?.length).toBeGreaterThan(0)
      expect(d.omega.object.parent).toBe(d.game.scene)
      expect(d.omega.craft.driver.object.visible).toBe(false)
    } finally { d.dispose() }
  })

  it.each([false, true])('dives out the door, rolls and sheds the truck (low ceiling %s)', async ceiling => {
    const speed = ceiling ? fast : cruise
    const d = await drive(speed, ceiling)
    try {
      const rey = d.swap('rey') as Rey
      expect(rey.parkedSupport).toBeUndefined()
      const head = rey.rig.object.getObjectByName('rey-sculpt-head')!
      const bounds = new T.Box3()
      let opened = false, inverted = false, dissolved = false, launch = 0
      for (let i = 0; i < 2 / FIXED_DT; i++) {
        d.tick()
        const v = rey.body.linvel()
        opened ||= !d.omega.craft.driverDoorMatrix!.equals(new T.Matrix4())
        if (!launch && v.x < -1) launch = -v.z
        inverted ||= new T.Vector3(0, 1, 0).applyQuaternion(rey.rig.pelvis.quaternion).y < -.6
        dissolved ||= d.materialize.isMaterializing(d.omega)
        expect(d.omega.craft.roof.open).toBe(0)
        rey.object.updateMatrixWorld(true)
        expect(bounds.setFromObject(head, true).min.y).toBeGreaterThanOrEqual(0)
      }
      console.info({ speed, ceiling, opened, inverted, dissolved, launch, end: rey.body.linvel() })
      expect(launch).toBeGreaterThan(speed * .75)
      expect(opened && inverted && dissolved).toBe(true)
      expect(rey.body.translation().x).toBeLessThan(-1)
      expect(Math.abs(rey.body.linvel().z)).toBeLessThan(1)
      expect(d.omega.object.parent).toBeNull()
      expect(rey.movingExit).toBeUndefined()
    } finally { d.dispose() }
  })

  it.each([9.81, MARS_GRAVITY])('clears the glass, turns once and rides away at gravity %s', async gravity => {
    const d = await drive(fast, false, gravity)
    try {
      d.game.input.state.y = 1
      const rey = d.swap('rey') as Rey
      let apex = 0, spin = 0, launch = 0, landing = 0, dissolved = false, boardInAir = false
      const rotation = rey.rig.object.quaternion.clone()
      const bay = ROOF_BAY_Z[0], rim = omegaRoofCrown(bay)
      const boots = new Set<T.Object3D>()
      for (let i = 0; i < 4 / FIXED_DT; i++) {
        d.tick()
        const v = rey.body.linvel()
        if (!launch) {
          // Middle fingertip in the closed door's frame, before the arm lifts past the sill.
          const tip = rey.rig.leftArm.wrist.localToWorld(new T.Vector3(0, -.111, 0))
          expect(d.omega.object.worldToLocal(tip).x).toBeGreaterThan(-HINGE_X)
        }
        if (!launch && v.y > 2) {
          expect(d.omega.craft.roof.open).toBeCloseTo(1)
          launch = v.y
        }
        if (launch && v.y > 0 && !dissolved) {
          // Both boot tips must pass between the windshield and the fixed centre bow.
          for (const { ankle } of [rey.rig.leftLeg, rey.rig.rightLeg]) {
            const toe = d.omega.object.worldToLocal(ankle.localToWorld(new T.Vector3(0, -.09, -.15)))
            if (Math.abs(toe.y - rim) < .08) {
              expect(Math.abs(toe.z - bay)).toBeLessThan(ROOF_BAY_PITCH / 2)
              boots.add(ankle)
            }
          }
        }
        apex = Math.max(apex, rey.body.translation().y)
        if (!rey.wheelsGrounded) {
          spin += rotation.angleTo(rey.rig.object.quaternion)
          boardInAir ||= rey.hoverboard.deployed > .5
        } else if (boardInAir && !landing) landing = -v.z
        rotation.copy(rey.rig.object.quaternion)
        dissolved ||= d.materialize.isMaterializing(d.omega)
        expect(rey.isGliding).toBe(false)
      }
      console.info({ fast, launch, apex, spin, boardInAir, landing, dissolved })
      expect(launch).toBeGreaterThan(0)
      expect(boots.size).toBe(2)
      expect(spin).toBeGreaterThan(1.95 * Math.PI)
      expect(boardInAir && dissolved && rey.isHoverboarding).toBe(true)
      expect(landing).toBeGreaterThan(fast * .8)
      expect(d.omega.object.parent).toBeNull()
      expect(d.omega.craft.roof.open).toBe(0)
      expect(rey.movingExit).toBeUndefined()
    } finally { d.dispose() }
  })

  it.each([false, true])('vaults into the moving truck without a hold (board %s)', async board => {
    const d = await drive(cruise)
    try {
      const rey = d.swap('rey') as Rey
      d.game.input.state.y = 1
      for (let i = 0; i < 2 / FIXED_DT; i++) d.tick()
      d.game.input.state.special = board
      for (let i = 0; i < .4 / FIXED_DT; i++) d.tick()
      const v = rey.body.linvel(), p = rey.body.translation()
      const truck = d.swap('omega') as Omega
      expect(truck).toBe(d.omega)
      expect(truck.body.translation()).toEqual(p)
      expect(truck.body.linvel()).toEqual(v)
      expect(d.materialize.isHeld(truck)).toBe(false)
      expect(truck.standHold).toBe(false)
      let vault = 0
      for (let i = 0; i < 1.3 / FIXED_DT; i++) {
        d.tick()
        vault = Math.max(vault, rey.rig.object.position.y - truck.object.position.y)
        expect(rey.rig.transferJoints.every(j => j.quaternion.toArray().every(Number.isFinite))).toBe(true)
      }
      console.info({ board, before: v, after: truck.body.linvel(), vault })
      expect(vault).toBeGreaterThan(1)
      expect(truck.body.linvel().z).toBeLessThan(0)
      expect(truck.craft.roof.open).toBe(0)
      expect(truck.craft.driver.object.visible).toBe(true)
      expect(rey.rig.object.parent).toBe(rey.object)
    } finally { d.dispose() }
  })

  it('honours the seal and cancels a launch on brake input', async () => {
    const d = await drive(fast)
    try {
      d.omega.underwaterSeal = true
      expect((d.swap('rey') as Rey).movingExit).toBeUndefined()
      d.swap('omega')
      const rey = d.swap('rey') as Rey
      d.tick()
      expect(d.omega.craft.roof.open).toBeGreaterThan(0)
      d.game.input.state.brakes = true
      d.tick()
      expect(rey.movingExit).toBeUndefined()
      expect(d.omega.craft.roof.open).toBe(0)
      expect(d.omega.object.parent).toBeNull()
    } finally { d.dispose() }
  })
})
