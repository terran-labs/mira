import * as T from 'three/webgpu'
import { beforeAll, describe, expect, it } from 'vitest'
import { FIXED_DT, FIXED_HZ, GROUP_ALL, GROUP_TERRAIN, groups, initPhysics, markTerrainFloor, RAPIER } from '../../src/core/physics'
import type { System } from '../../src/core/Game'
import { createVehicle, isVehicleAvailable, type VehicleKind } from '../../src/vehicles'
import { Materialize } from '../../src/vehicles/effects/Materialize'
import { Omega } from '../../src/vehicles/omega/Omega'
import { loadOmegaShape } from '../../src/vehicles/omega/stockBase'
import { PlayerSlot } from '../../src/vehicles/PlayerSlot'
import { Rey } from '../../src/vehicles/rey/Rey'
import { reyBootSize, reyWalkSpeed } from '../../src/vehicles/rey/params'
import { capturePlayerSwap, createVehicleSwapper } from '../../src/vehicles/swap'
import { harness } from './harness'

beforeAll(initPhysics)

const AZIMUTH = 0.37

function bank(degrees: number, initialKind: VehicleKind = 'buggy', heading = Math.PI / 2) {
  const { world, game, terrain, step } = harness(9.81, false)
  const slope = new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 0, 1), degrees * Math.PI / 180)
  slope.premultiply(new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 1, 0), AZIMUTH))
  const normal = new T.Vector3(0, 1, 0).applyQuaternion(slope)
  terrain.heightAt = (x, z) => -(x * normal.x + z * normal.z) / normal.y
  terrain.normalAt = (_x, _z, out) => out.copy(normal)
  const floor = markTerrainFloor(world.createCollider(RAPIER.ColliderDesc.cuboid(300, 0.5, 300).setRotation(slope)
    .setTranslation(-normal.x / 2, -normal.y / 2, -normal.z / 2).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))))
  world.step()
  const systems = new Set<System>()
  Object.assign(game, {
    add(s: System) { systems.add(s); return s },
    remove(s: System) { systems.delete(s) },
  })
  const start = createVehicle(game, terrain, initialKind, new T.Vector3(0, 1, 0), AZIMUTH + heading)
  start.isLocal = true
  const slot = new PlayerSlot(start)
  const swapper = createVehicleSwapper(game, terrain, slot, () => () => {})
  const materialize = new Materialize(game, terrain)
  const presentation = { wasHeld: false, materialize, isHeld: (v: typeof slot.current) => materialize.isHeld(v), permitted: () => true } satisfies
    NonNullable<Parameters<typeof swapper.swap>[3]>

  function placeStanding(vehicle: typeof slot.current, dir: number) {
    if (vehicle instanceof Rey) {
      vehicle.teleport(new T.Vector3(0, 1, 0), AZIMUTH + dir)
    } else {
      const yawQ = new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 1, 0), AZIMUTH + dir)
      const nose = new T.Vector3(0, 0, -1).applyQuaternion(yawQ)
      const right = new T.Vector3(-nose.z, 0, nose.x).normalize()
      const back = new T.Vector3().crossVectors(right, normal).normalize()
      right.crossVectors(normal, back)
      const q = new T.Quaternion().setFromRotationMatrix(new T.Matrix4().makeBasis(right, normal, back))
      vehicle.teleport(new T.Vector3(0, vehicle.restHeight() + 0.05, 0), AZIMUTH + dir)
      vehicle.snapPose(new T.Vector3(0, vehicle.restHeight() + 0.05, 0), q)
    }
    for (let i = 0; i < 60; i++) {
      step(vehicle)
      vehicle.postPhysics(FIXED_DT)
    }
    expect(vehicle.wheelsGrounded).toBeGreaterThan(0)
    return capturePlayerSwap(vehicle, world)
  }

  function frame() {
    materialize.fixedUpdate(FIXED_DT)
    step(slot.current)
    materialize.postPhysics()
    slot.current.update(FIXED_DT, 1)
    for (const s of systems) if (s !== slot.current) s.update?.(FIXED_DT, 1)
  }

  function dispose() {
    materialize.dispose()
    swapper.dispose()
    slot.current.dispose()
    world.free()
  }

  return { world, game, terrain, normal, floor, slot, swapper, materialize, presentation, step, placeStanding, frame, dispose }
}

describe('standing switch and Rey boarding slope hold (#1345)', () => {
  it('keeps planted boots still for ten seconds without pinning Rey against a shove, wave or tilting slab', () => {
    const tolerance = .001 * reyBootSize.value
    const rows: string[] = []
    for (const degrees of [0, 15, 24]) for (const heading of [-Math.PI / 2, Math.PI / 2, 0]) for (const fps of [30, 60]) {
      const b = bank(degrees, 'rey', heading)
      try {
        const rey = b.slot.current, body = rey.body
        rey.standHold = true
        b.placeStanding(rey, heading)
        const start = new T.Vector3().copy(body.translation())
        let drift = 0, peak = 0, speed = 0, accumulator = 0
        for (let frame = 0; frame < 10 * fps; frame++) {
          accumulator += FIXED_HZ
          while (accumulator >= fps) {
            b.step(rey)
            accumulator -= fps
            const p = body.translation(), v = body.linvel(), w = body.angvel()
            drift = Math.max(drift, Math.hypot(p.x - start.x, p.y - start.y, p.z - start.z))
            // Match the switch's bound on travel at a metre from the body.
            speed = Math.hypot(v.x, v.y, v.z) + Math.hypot(w.x, w.y, w.z)
            peak = Math.max(peak, speed)
          }
          rey.update(1 / fps, accumulator / fps)
        }
        const name = [degrees, heading === 0 ? 'across' : heading < 0 ? 'up' : 'down', fps].join('/')
        rows.push([name, ...[drift, peak, speed].map(x => (1000 * x).toFixed(4))].join(' '))
        expect(rey.wheelsGrounded, name).toBe(2)
        expect(rey.standHold, name).toBe(true)
        expect.soft(drift, name).toBeLessThan(tolerance)
        // A motionless pose with residual velocity would still refuse boarding.
        expect.soft(peak * .25, name).toBeLessThan(tolerance)

        if (degrees === 0 && heading === 0) {
          const tilt = new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 0, 1), Math.PI / 12)
          b.normal.set(0, 1, 0).applyQuaternion(tilt)
          b.floor.setRotation(tilt)
          b.floor.setTranslation(b.normal.clone().multiplyScalar(-.5))
          b.step(rey, 10)
          expect(body.translation().y - start.y, 'tilting slab').toBeGreaterThan(tolerance)
        } else if (degrees === 0 && heading > 0) {
          b.terrain.liquidHeightAt = () => start.y + rey.restHeight()
          b.step(rey, 10)
          expect(body.translation().y - start.y, 'rising water').toBeGreaterThan(tolerance)
        } else {
          // A lateral collision must survive the next controller update.
          const push = new T.Vector3(Math.sin(AZIMUTH), 0, Math.cos(AZIMUTH))
          body.applyImpulse(push.clone().multiplyScalar(body.mass() * reyWalkSpeed.value), true)
          b.step(rey)
          expect(new T.Vector3().copy(body.translation()).sub(start).dot(push), name).toBeGreaterThan(tolerance)
        }
      } finally { b.dispose() }
    }
    console.info('Rey bank/heading/fps, maximum travel (mm), peak and final speed at 1 m (mm/s)\n' + rows.join('\n'))
  })

  const standingTargets: { from: VehicleKind; to: VehicleKind; config: number; degrees: number }[] = [
    { from: 'buggy', to: 'omega', config: 0, degrees: 19 },
    { from: 'buggy', to: 'omega', config: 0, degrees: 25 },
    { from: 'buggy', to: 'omega', config: 1, degrees: 25 },
    { from: 'buggy', to: 'omega', config: 3, degrees: 25 },
    { from: 'cyber', to: 'omega', config: 0, degrees: 25 },
    { from: 'buggy', to: 'cyber', config: 0, degrees: 25 },
    { from: 'buggy', to: 'cyber', config: 1, degrees: 25 },
    { from: 'cyber', to: 'buggy', config: 0, degrees: 25 },
    { from: 'buggy', to: 'jet', config: 0, degrees: 25 },
    { from: 'buggy', to: 'hovercraft', config: 0, degrees: 25 },
    ...(isVehicleAvailable('tank') ? [{ from: 'buggy' as const, to: 'tank' as const, config: 0, degrees: 25 }] : []),
    { from: 'buggy', to: 'rey', config: 0, degrees: 25 },
  ]

  it.each(standingTargets)('holds $to (config $config) still after switching from standing $from on a $degrees° bank', ({ from, to, config, degrees }) => {
    for (const heading of [Math.PI / 2, -Math.PI / 2, 0]) {
      const b = bank(degrees, from, heading)
      try {
        const pose = b.placeStanding(b.slot.current, heading)
        const next = b.swapper.swap(to, config, pose, b.presentation)
        expect(next.standHold).toBe(true)
        const start = { ...next.body.translation() }
        let maxTravel = 0
        let settlePos: { x: number; z: number } | null = null
        let driftAfterSettle = 0
        const settleStep = Math.round(3 / FIXED_DT)
        const totalSteps = Math.round(7 / FIXED_DT)
        for (let i = 0; i < totalSteps; i++) {
          b.frame()
          const p = next.body.translation()
          maxTravel = Math.max(maxTravel, Math.hypot(p.x - start.x, p.z - start.z))
          if (i === settleStep) settlePos = { x: p.x, z: p.z }
          else if (settlePos) driftAfterSettle = Math.max(driftAfterSettle, Math.hypot(p.x - settlePos.x, p.z - settlePos.z))
        }
        const v = next.body.linvel()
        const endSpeed = Math.hypot(v.x, v.z)
        if (degrees === 25 && to === 'omega' && config === 0 && from === 'buggy') {
          // Also verify the exact 1.5 m Materialize resting drop on a 25° bank (#1345).
          expect(next.standHold).toBe(true)
        }
        expect(next.standHold, `${from}->${to}:${config} h=${heading}`).toBe(true)
        expect(driftAfterSettle, `${from}->${to}:${config} h=${heading} drift after settle`).toBeLessThan(0.1)
        expect(maxTravel, `${from}->${to}:${config} h=${heading} travel`).toBeLessThan(1.5)
        expect(endSpeed, `${from}->${to}:${config} h=${heading} endSpeed`).toBeLessThan(0.1)
      } finally { b.dispose() }
    }
  })

  it.each([
    { to: 'omega' as const, config: 0 },
    { to: 'omega' as const, config: 1 },
    { to: 'omega' as const, config: 3 },
    { to: 'cyber' as const, config: 0 },
    { to: 'buggy' as const, config: 0 },
    { to: 'jet' as const, config: 0 },
    { to: 'hovercraft' as const, config: 0 },
    { to: 'rey' as const, config: 0 },
  ])('holds $to (config $config) after a full 1.5 m Materialize resting drop onto a 25° bank', ({ to, config }) => {
    const from: VehicleKind = to === 'buggy' ? 'cyber' : 'buggy'
    const b = bank(25, from, Math.PI / 2)
    try {
      const basePose = b.placeStanding(b.slot.current, Math.PI / 2)
      const still = { x: 0, y: 0, z: 0 }
      const restingPose = { ...basePose, atRest: true, linvel: still, angvel: still }
      const next = b.swapper.swap(to, config, restingPose, b.presentation)
      expect(next.standHold).toBe(true)
      expect(b.materialize.isHeld(next)).toBe(true)
      const start = { ...next.body.translation() }
      let maxTravel = 0
      let settlePos: { x: number; z: number } | null = null
      let driftAfterSettle = 0
      const settleStep = Math.round(3.5 / FIXED_DT)
      for (let i = 0; i < Math.round(7 / FIXED_DT); i++) {
        b.frame()
        const p = next.body.translation()
        maxTravel = Math.max(maxTravel, Math.hypot(p.x - start.x, p.z - start.z))
        if (i === settleStep) settlePos = { x: p.x, z: p.z }
        else if (settlePos) driftAfterSettle = Math.max(driftAfterSettle, Math.hypot(p.x - settlePos.x, p.z - settlePos.z))
      }
      const v = next.body.linvel()
      expect(next.standHold).toBe(true)
      expect(driftAfterSettle, `drop ${to}:${config} drift after settle`).toBeLessThan(0.1)
      expect(maxTravel, `drop ${to}:${config} travel`).toBeLessThan(2.5)
      expect(Math.hypot(v.x, v.z), `drop ${to}:${config} endSpeed`).toBeLessThan(0.1)
    } finally { b.dispose() }
  })

  it.each(['omega', 'cyber', 'buggy', 'jet', 'hovercraft', 'tank'] as const)(
    'holds %s still on a 25° bank when called by Rey',
    async kind => {
      for (const heading of [Math.PI / 2, -Math.PI / 2, 0]) {
        const b = bank(25, 'rey', heading)
        try {
          const cached = b.swapper.swap(kind)
          if (cached instanceof Omega) {
            const [base, delta] = await loadOmegaShape(0)
            cached.mountSculpted(base, undefined, delta)
          }
          b.swapper.swap('rey')
          const pose = b.placeStanding(b.slot.current, heading)
          const next = b.swapper.swap(kind, 0, pose, b.presentation)
          expect(next.standHold).toBe(true)
          const start = { ...next.body.translation() }
          let maxTravel = 0
          for (let i = 0; i < Math.round(6 / FIXED_DT); i++) {
            b.frame()
            const p = next.body.translation()
            maxTravel = Math.max(maxTravel, Math.hypot(p.x - start.x, p.z - start.z))
          }
          const v = next.body.linvel()
          expect(maxTravel, `rey->${kind} h=${heading} travel`).toBeLessThan(1.0)
          expect(Math.hypot(v.x, v.z), `rey->${kind} h=${heading} endSpeed`).toBeLessThan(0.1)
        } finally { b.dispose() }
      }
    },
  )

  it('keeps speed when switching while driving and does not engage standHold', () => {
    const b = bank(19, 'buggy', Math.PI / 2)
    try {
      const buggy = b.slot.current
      b.placeStanding(buggy, Math.PI / 2)
      // Drive downhill along the slope at ~12 m/s, then switch to Omega and Cyber.
      const fwd = new T.Vector3(0, 0, -1).applyQuaternion(new T.Quaternion().copy(buggy.body.rotation()))
      buggy.body.setLinvel({ x: fwd.x * 12, y: fwd.y * 12, z: fwd.z * 12 }, true)
      const pose = capturePlayerSwap(buggy, b.world)
      const omega = b.swapper.swap('omega', 0, pose, b.presentation)
      expect(omega.standHold).toBe(false)
      expect(b.materialize.isHeld(omega)).toBe(false)
      const v0 = omega.body.linvel()
      expect(Math.hypot(v0.x, v0.y, v0.z)).toBeGreaterThan(11)
      for (let i = 0; i < 60; i++) b.frame()
      const v1 = omega.body.linvel()
      expect(Math.hypot(v1.x, v1.y, v1.z)).toBeGreaterThan(10)
    } finally { b.dispose() }
  })

  it('releases standHold as soon as the driver touches a control and leaves normal coasting untouched', () => {
    const b = bank(25, 'buggy', Math.PI / 2)
    try {
      const pose = b.placeStanding(b.slot.current, Math.PI / 2)
      const omega = b.swapper.swap('omega', 0, pose, b.presentation)
      expect(omega.standHold).toBe(true)
      // Let materialization drop and settle on the 25° bank.
      for (let i = 0; i < Math.round(3 / FIXED_DT); i++) b.frame()
      expect(omega.standHold).toBe(true)
      const settled = { ...omega.body.translation() }
      // Touch throttle to start driving downhill.
      b.game.input.state.y = 1
      for (let i = 0; i < Math.round(1.5 / FIXED_DT); i++) b.frame()
      expect(omega.standHold).toBe(false)
      const afterDrive = omega.body.translation()
      expect(Math.hypot(afterDrive.x - settled.x, afterDrive.z - settled.z)).toBeGreaterThan(3)
      // Release throttle while rolling fast downhill: normal coasting continues freely (not arrested by standHold).
      b.game.input.state.y = 0
      const speedBeforeCoast = Math.hypot(omega.body.linvel().x, omega.body.linvel().z)
      expect(speedBeforeCoast).toBeGreaterThan(4)
      const coastStart = { ...omega.body.translation() }
      for (let i = 0; i < Math.round(2 / FIXED_DT); i++) b.frame()
      expect(omega.standHold).toBe(false)
      const afterCoast = omega.body.translation()
      expect(Math.hypot(afterCoast.x - coastStart.x, afterCoast.z - coastStart.z)).toBeGreaterThan(20)
      expect(Math.hypot(omega.body.linvel().x, omega.body.linvel().z)).toBeGreaterThan(10)
    } finally { b.dispose() }
  })
})
