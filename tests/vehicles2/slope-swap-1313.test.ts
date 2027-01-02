import * as T from 'three/webgpu'
import { beforeAll, describe, expect, it } from 'vitest'
import { FIXED_DT, GROUP_ALL, GROUP_TERRAIN, groups, initPhysics, markTerrainFloor, RAPIER } from '../../src/core/physics'
import { Materialize } from '../../src/vehicles/effects/Materialize'
import { Omega } from '../../src/vehicles/omega/Omega'
import { OMEGA_SEAT } from '../../src/vehicles/omega/omegaBody'
import { loadOmegaShape } from '../../src/vehicles/omega/stockBase'
import { PlayerSlot } from '../../src/vehicles/PlayerSlot'
import { OMEGA_TRANSFER_SECONDS } from '../../src/vehicles/rey/omegaTransfer'
import { Rey } from '../../src/vehicles/rey/Rey'
import { capturePlayerSwap, createVehicleSwapper } from '../../src/vehicles/swap'
import { harness } from './harness'
import type { System } from '../../src/core/Game'

beforeAll(initPhysics)

const azimuth = .37

function bank(degrees: number) {
  const { world, game, terrain, step } = harness(9.81, false)
  const slope = new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 0, 1), degrees * Math.PI / 180)
  slope.premultiply(new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 1, 0), azimuth))
  const normal = new T.Vector3(0, 1, 0).applyQuaternion(slope)
  terrain.heightAt = (x, z) => -(x * normal.x + z * normal.z) / normal.y
  terrain.normalAt = (_x, _z, out) => out.copy(normal)
  // The bank is ground, as in the game, not a wall the arriving vehicle must keep clear of.
  markTerrainFloor(world.createCollider(RAPIER.ColliderDesc.cuboid(300, .5, 300).setRotation(slope)
    .setTranslation(-normal.x / 2, -normal.y / 2, -normal.z / 2).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))))
  world.step()
  const systems = new Set<System>()
  Object.assign(game, {
    add(s: System) { systems.add(s); return s },
    remove(s: System) { systems.delete(s) },
  })
  const rey = new Rey(game, terrain, new T.Vector3(0, 1, 0))
  rey.isLocal = true
  const slot = new PlayerSlot(rey)
  const swapper = createVehicleSwapper(game, terrain, slot, () => () => {})
  const materialize = new Materialize(game, terrain)
  const presentation = { wasHeld: false, materialize, isHeld: v => materialize.isHeld(v), permitted: () => true } satisfies
    NonNullable<Parameters<typeof swapper.swap>[3]>
  function stand(heading: number) {
    swapper.swap('rey')
    rey.teleport(new T.Vector3(0, 1, 0), azimuth + heading)
    step(rey, 50)
    expect(rey.wheelsGrounded).toBeGreaterThan(0)
    return capturePlayerSwap(rey, world)
  }
  function dispose() {
    materialize.dispose()
    swapper.dispose()
    slot.current.dispose()
    world.free()
  }
  function frame() {
    materialize.fixedUpdate(FIXED_DT)
    step(slot.current)
    materialize.postPhysics()
    // Boot reach is sampled in the rendered truck's frame after touchdown.
    slot.current.update(FIXED_DT, 1)
    for (const s of systems) if (s !== slot.current) s.update?.(FIXED_DT, 1)
  }
  return { terrain, normal, step, stand, rey, swapper, materialize, presentation, dispose, frame, world, scene: game.scene }
}

const nose = (q: T.Quaternion) => new T.Vector3(0, 0, -1).applyQuaternion(q).setY(0).normalize()

describe('switching from Rey on a bank (#1313)', () => {
  it.each([12, -12])('climbs out and back through the parked door on a %i degree bank (#1997)', async degrees => {
    const b = bank(degrees)
    try {
      const omega = b.swapper.swap('omega', 0, b.stand(0)) as Omega
      const [base] = await loadOmegaShape(0)
      omega.mountSculpted(base)
      for (let i = 0; i < 3 / FIXED_DT; i++) b.frame()
      const parked = omega.object.position.clone()
      expect(omega.wheelsGrounded).toBe(4)
      const { rey } = b
      for (const entering of [false, true]) {
        const next = b.swapper.swap(entering ? 'omega' : 'rey', 0, undefined, b.presentation)
        expect(next).toBe(entering ? omega : rey)
        expect(rey.object.userData.transferring).toBe(true)
        const hips = new T.Vector3()
        let crossed = false
        for (let i = 0; i < (OMEGA_TRANSFER_SECONDS + 1.5) / FIXED_DT; i++) {
          b.frame()
          if (rey.rig.object.parent !== b.scene) continue
          omega.object.worldToLocal(rey.rig.object.getWorldPosition(hips))
          if (hips.x > -1 && hips.x < -.8 && omega.craft.driverDoorMatrix!.elements[8] < -.8) crossed = true
        }
        expect(crossed).toBe(true)
        expect(omega.object.parent).toBe(b.scene)
        expect(omega.object.position.distanceTo(parked)).toBeLessThan(.1)
        expect(omega.craft.driverDoorMatrix!.equals(new T.Matrix4())).toBe(true)
        expect(omega.craft.driver.object.visible).toBe(entering)
        expect(Boolean(rey.parkedSupport?.length)).toBe(!entering)
      }
    } finally { b.dispose() }
  })

  const cases = [
    ...[10, 15, 20, 22, 25].map(degrees => ({ kind: 'omega' as const, config: 0, degrees })),
    ...(['buggy', 'cyber', 'hovercraft', 'jet'] as const).map(kind => ({ kind, config: 0, degrees: 25 })),
    ...[1, 3].map(config => ({ kind: 'omega' as const, config, degrees: 25 })),
  ]
  it.each(cases)('$kind config $config stays upright at $degrees degrees in every compass direction', ({ kind, config, degrees }) => {
    const b = bank(degrees)
    try {
      for (let i = 0; i < 16; i++) {
        const pose = b.stand(i * Math.PI / 8)
        const next = b.swapper.swap(kind, config, pose, b.presentation)
        const rotation = new T.Quaternion().copy(next.body.rotation())
        const up = new T.Vector3(0, 1, 0).applyQuaternion(rotation)
        const original = new T.Quaternion().copy(pose.rotation)
        expect(nose(rotation).dot(nose(original))).toBeCloseTo(1, 5)
        if (kind === 'jet' || kind === 'hovercraft') expect(Math.abs(rotation.dot(original))).toBeCloseTo(1, 5)
        else expect(up.dot(b.normal)).toBeCloseTo(1, 5)
        let minUp = up.y
        // Automatic recovery can hide a rollover by the end of the run.
        for (let k = 0; k < 6.24 / FIXED_DT; k++) {
          b.materialize.fixedUpdate(FIXED_DT)
          b.step(next)
          b.materialize.postPhysics()
          const { x, z } = next.body.rotation()
          minUp = Math.min(minUp, 1 - 2 * (x * x + z * z))
        }
        expect(minUp, 'roll at heading ' + i * 22.5).toBeGreaterThan(0)
        if (kind === 'omega') expect(next.wheelsGrounded).toBe(next.getWaterWheels().length)
      }
    } finally { b.dispose() }
  })

  it.each([5, 22])('only moves the truck beside Rey when the %i degree bank permits a climb', async degrees => {
    const b = bank(degrees)
    try {
      const omega = b.swapper.swap('omega') as Omega
      const [base] = await loadOmegaShape(0)
      omega.mountSculpted(base)
      // Facing uphill puts both feet and the boarding step at similar heights on either bank.
      const pose = b.stand(-Math.PI / 2)
      const still = new T.Vector3()
      b.swapper.swap('omega', 0, { ...pose, atRest: true, linvel: still, angvel: still }, b.presentation)
      expect(b.materialize.isHeld(omega)).toBe(true)
      expect(omega.boarding).toBe(degrees === 5)
      const p = omega.body.translation()
      const offset = Math.hypot(p.x - pose.position.x, p.z - pose.position.z)
      if (omega.boarding) expect(offset).toBeGreaterThan(1)
      else expect(offset).toBeCloseTo(0)
      const up = new T.Vector3(0, 1, 0).applyQuaternion(omega.object.quaternion)
      expect(up.dot(b.normal)).toBeCloseTo(1, 5)
    } finally { b.dispose() }
  })

  it.each(['omega', 'cyber'] as const)('keeps the arriving %s within reach on a dry bank (#1011)', async kind => {
    const seat = new T.Vector3(...OMEGA_SEAT)
    const hips = new T.Vector3()
    const approaches = [false, true].flatMap(trunk => [Math.PI / 2, -Math.PI / 2, 0].map(heading => ({ trunk, heading, degrees: 19 })))
    if (kind === 'omega') approaches.push({ trunk: false, heading: 0, degrees: 12 })
    for (const { trunk, heading, degrees } of approaches) {
      const b = bank(degrees)
      try {
        const truck = b.swapper.swap(kind)
        if (truck instanceof Omega) {
          const [base, delta] = await loadOmegaShape(0)
          truck.mountSculpted(base, undefined, delta)
        }
        const pose = b.stand(heading)
        if (trunk) {
          // Put wood on the first door mark so a climb requires turning round.
          const p = new T.Vector3(1.85, 0, 0).applyQuaternion(new T.Quaternion().copy(pose.rotation))
          b.world.createCollider(RAPIER.ColliderDesc.cylinder(4, .35).setTranslation(p.x, 2, p.z)
            .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)))
          b.world.step()
        }
        const next = b.swapper.swap(kind, 0, pose, b.presentation)
        expect(next).toBe(truck)
        const start = next.body.translation()
        // A moderate bank also permits the cross-slope climb.
        const climb = next instanceof Omega && (heading !== 0 || degrees === 12)
        if (climb) expect(next.boarding).toBe(true)
        const scenario = `trunk=${trunk}, heading=${heading}, degrees=${degrees}`
        let travel = 0, crossedDoor = false, reachedSeat = false
        for (let i = 0; i < (4 + OMEGA_TRANSFER_SECONDS) / FIXED_DT; i++) {
          b.frame()
          const p = next.body.translation()
          travel = Math.max(travel, Math.hypot(p.x - start.x, p.z - start.z))
          if (next instanceof Omega && next.boarding && next.wheelsGrounded) {
            // Check the opening in the truck's frame, even when the tree forces a turn.
            next.object.worldToLocal(b.rey.rig.object.getWorldPosition(hips))
            if (hips.x > -1 && hips.x < -.8) {
              expect(next.craft.driverDoorMatrix!.elements[8], scenario).toBeLessThan(-.8)
              expect(hips.z, scenario).toBeGreaterThan(-.65)
              expect(hips.z, scenario).toBeLessThan(.1)
              expect(hips.y, scenario).toBeGreaterThan(-.405)
              expect(hips.y, scenario).toBeLessThan(.05)
              crossedDoor = true
            }
            if (crossedDoor && hips.distanceTo(seat) < .01) reachedSeat = true
          }
        }
        expect(travel, scenario).toBeLessThan(.25)
        if (climb) {
          // Cancellation also clears boarding. Observe both poses before the driver handoff.
          expect(crossedDoor, scenario).toBe(true)
          expect(reachedSeat, scenario).toBe(true)
          expect(next.boarding).toBe(false)
        }
        expect(next.wheelsGrounded).toBe(next.getWaterWheels().length)
      } finally { b.dispose() }
    }
  })

  it('keeps airborne motion and ignores the normal of an overhead hill', () => {
    const b = bank(22)
    try {
      const pose = b.stand(.7)
      b.rey.wheelsGrounded = 0
      const flight = { ...pose, atRest: false, position: { ...pose.position, y: 10 }, linvel: { x: 4, y: -2, z: 1 } }
      const omega = b.swapper.swap('omega', 0, flight)
      expect(omega.body.translation().y).toBe(10)
      expect(omega.body.linvel()).toMatchObject(flight.linvel)
      const rotation = new T.Quaternion().copy(omega.body.rotation())
      expect(Math.abs(rotation.dot(new T.Quaternion().copy(pose.rotation)))).toBeCloseTo(1, 5)

      const below = b.stand(.7)
      b.terrain.supportBelow = () => 0
      b.terrain.heightAt = () => 40
      b.swapper.swap('omega', 0, { ...below, atRest: true }, b.presentation)
      expect(omega.body.translation().y).toBeLessThan(3)
      rotation.copy(omega.body.rotation())
      expect(Math.abs(rotation.dot(new T.Quaternion().copy(below.rotation)))).toBeCloseTo(1, 5)
    } finally { b.dispose() }
  })
})
