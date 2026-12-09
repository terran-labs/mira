/**
 * The fast Zorb morph (zorb.morph 1 to 3, src/vehicles/zorb.ts, #226), headless with real Rapier.
 *
 * What must stay true however the morph is tuned: a ball that opens or closes in a fraction of
 * a second lifts a car off the ground and sets it back down without throwing it, burying it,
 * dropping it or flaring the shield; in the air it changes nothing about the fall; on a liquid
 * it ends floating; and the vehicle stays finite, upright and able to move through all of it.
 * Every time below comes from `zorb.morphTime`, so retuning the morph moves the expectations.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { FIXED_DT, GROUP_ALL, GROUP_TERRAIN, GROUP_VEHICLE, RAPIER, groups, initPhysics } from '../../src/core/physics'
import { createVehicle, type VehicleKind } from '../../src/vehicles'
import type { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import { ZorbShield, ZORB_FLOAT_DEPTH, ZORB_SHRINK_RAMP, ZORB_SHRINK_SPEED, ZORB_RELEASE_RADIUS } from '../../src/vehicles/zorb'
import { params } from '../../shared/params'
import { harness } from './harness'

beforeAll(initPhysics)
const PARAMS = ['zorb.morph', 'zorb.morphTime', 'zorb.size', 'zorb.constantOpening', 'zorb.lively']
beforeEach(() => { params.set('zorb.lively', false) })
afterEach(() => { for (const id of PARAMS) params.set(id, params.get(id)?.def.default) })

const KINDS: VehicleKind[] = ['buggy', 'jet', 'hovercraft', 'tank']
const UP = new THREE.Vector3(0, 1, 0)
const finite = (v: Vehicle) => [v.body.translation(), v.body.linvel(), v.body.angvel()].every((p) => Number.isFinite(p.x + p.y + p.z)) && Number.isFinite(v.body.rotation().w)
const upright = (v: Vehicle) => UP.clone().applyQuaternion(new THREE.Quaternion().copy(v.body.rotation())).y
/** Fixed steps a full morph takes at the current `zorb.morphTime`, with one to spare. */
const morphSteps = () => Math.ceil(Number(params.get('zorb.morphTime')!.value) / FIXED_DT) + 1
/** Allow the scan, supported descent, and deceleration to wheel contact. */
const supportedCloseSteps = (radius: number) => morphSteps() + Math.ceil(((radius - ZORB_RELEASE_RADIUS) / ZORB_SHRINK_SPEED + ZORB_SHRINK_SPEED / ZORB_SHRINK_RAMP) / FIXED_DT)
/** A car resting on its ball may still be settling by this much (m/s): far below a throw or a drop. */
const SETTLE = 3

function spawn(kind: VehicleKind, y = 2) {
  const h = harness()
  const v = createVehicle(h.game, h.terrain, kind, new THREE.Vector3(0, y, 0))
  v.isLocal = false
  return { h, v, done() { v.dispose(); h.world.free() } }
}

describe('fast zorb morph', () => {
  it('moves the wings and lattice together on the first step in both directions', () => {
    params.set('zorb.morph', 2)
    params.set('zorb.morphTime', params.get('zorb.morphTime')!.def.default)
    const { h, v, done } = spawn('buggy')
    const shield = new ZorbShield(h.game.scene)
    const draw = () => {
      shield.update(FIXED_DT, v.zorb, v.object, 0xffffff, false)
      return shield.fold
    }
    const buggy = v as MiraBuggy
    try {
      v.input.special = true
      h.step(v, 120)
      const wings = buggy.wingState
      expect(wings).toBeGreaterThan(0)
      v.input.special = false
      v.input.zorb = true
      h.step(v)
      expect(buggy.wingState).toBeLessThan(wings)
      expect(v.zorb.morphS).toBeGreaterThan(0)
      let fold = draw()
      expect(fold).toBeGreaterThan(0)
      const maxStep = 1.5 * FIXED_DT / v.zorb.morphSeconds + 1e-6
      let radius = v.zorb.radius
      for (let i = 0; i < morphSteps(); i++) {
        h.step(v)
        expect(v.zorb.radius).toBeGreaterThanOrEqual(radius)
        radius = v.zorb.radius
        const next = draw()
        expect(next - fold).toBeGreaterThanOrEqual(0)
        expect(next - fold).toBeLessThanOrEqual(maxStep)
        fold = next
      }
      expect(buggy.wingState).toBe(0)
      v.input.zorb = false
      v.input.special = true
      h.step(v)
      expect(buggy.wingState).toBeGreaterThan(0)
      expect(v.zorb.radius).toBeLessThan(radius)
      const closeStep = 1.5 * FIXED_DT / v.zorb.morphSeconds + 1e-6
      for (let i = 0; i < morphSteps(); i++) {
        const next = draw()
        expect(fold - next).toBeGreaterThanOrEqual(0)
        expect(fold - next).toBeLessThanOrEqual(closeStep)
        fold = next
        h.step(v)
      }
      expect(fold).toBe(0)
    } finally { shield.dispose(); done() }
  })

  for (const time of [0.1, 0.25, 1]) {
    it(`opens and closes on the ground in ${time} s without throwing, burying or dropping any vehicle`, () => {
      params.set('zorb.morph', 1); params.set('zorb.morphTime', time)
      for (const kind of KINDS) {
        const { h, v, done } = spawn(kind)
        try {
          h.step(v, 100)
          const rest = v.body.translation().y, impacts = v.zorb.impacts
          v.input.zorb = true
          let top = -Infinity
          for (let i = 0; i < morphSteps(); i++) { h.step(v); top = Math.max(top, v.body.translation().y) }
          // Whole within the morph's time, and solid enough to hop within half of it.
          expect(v.zorb.radius, kind).toBe(v.zorb.target)
          const full = rest + v.zorb.target
          for (let i = 0; i < 100; i++) { h.step(v); top = Math.max(top, v.body.translation().y) }
          // Lifted onto the ball, not thrown above it, and at rest on it. The jet hovers on its own.
          if (kind !== 'jet') {
            expect(top, `${kind} thrown`).toBeLessThan(full + 1)
            expect(v.zorb.centre(new THREE.Vector3()).y, `${kind} buried`).toBeGreaterThan(v.zorb.target - 0.3)
            expect(Math.abs(v.body.linvel().y), `${kind} settling`).toBeLessThan(SETTLE)
          }
          // The lift is not a blow: the shield does not flare for it.
          expect(v.zorb.impacts, `${kind} flare`).toBe(impacts)
          expect(finite(v), kind).toBe(true)
          // It rolls.
          v.zorbView = new THREE.Quaternion(); v.input.y = 1; h.step(v, 100)
          expect(Math.hypot(v.body.linvel().x, v.body.linvel().z), `${kind} rolls`).toBeGreaterThan(5)
          v.input.y = 0; h.step(v, 600)
          // The scan finishes first. The physical shell stays until the wheels can take the load.
          const closeSteps = supportedCloseSteps(v.zorb.radius)
          v.input.zorb = false
          let steps = 0
          while (v.zorb.active && steps < 500) { h.step(v); steps++ }
          expect(steps, `${kind} close time`).toBeLessThanOrEqual(closeSteps)
          // The step after the ball goes takes back what the morph's last step lent (zorb.ts `settle`).
          h.step(v)
          if (kind !== 'jet') {
            expect(Math.abs(v.body.linvel().y), `${kind} dropped`).toBeLessThan(SETTLE)
            expect(v.body.translation().y, `${kind} set down`).toBeLessThan(rest + ZORB_RELEASE_RADIUS + 0.5)
          }
          h.step(v, 250)
          expect(finite(v), kind).toBe(true)
          expect(v.body.translation().y, `${kind} on the ground`).toBeLessThan(kind === 'jet' ? 6 : 3)
          if (kind === 'buggy') {
            expect(v.wheelsGrounded).toBeGreaterThanOrEqual(3)
            expect(upright(v)).toBeGreaterThan(0.9)
            const nose = new THREE.Vector3(0, 0, -1).applyQuaternion(new THREE.Quaternion().copy(v.body.rotation())).setY(0).normalize()
            v.input.y = 1; h.step(v, 150)
            expect(new THREE.Vector3().copy(v.body.linvel()).dot(nose), 'drives away').toBeGreaterThan(4)
          }
        } finally { done() }
      }
    })
  }

  it('changes nothing about a fall: in the air the ball opens and closes around the car', () => {
    params.set('zorb.morph', 2)
    const fall = (zorb: boolean) => {
      const { h, v, done } = spawn('buggy', 200)
      try {
        h.step(v, 5)
        v.input.zorb = zorb; h.step(v, morphSteps())
        v.input.zorb = false; h.step(v, morphSteps())
        expect(v.zorb.active).toBe(false)
        return { y: v.body.translation().y, vy: v.body.linvel().y }
      } finally { done() }
    }
    const plain = fall(false), morphed = fall(true)
    expect(morphed.vy).toBeCloseTo(plain.vy, 1)
    expect(morphed.y).toBeCloseTo(plain.y, 1)
  })

  it.each([0, -2.5])('repays closing carry when support drops away, preserving %s m/s of descent', initialVy => {
    params.set('zorb.morph', 1)
    const h = harness(9.81, false)
    const platform = h.world.createCollider(RAPIER.ColliderDesc.cuboid(8, .5, 8).setTranslation(0, 9.5, 0)
      .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)))
    const v = createVehicle(h.game, h.terrain, 'buggy', new THREE.Vector3(0, 12, 0))
    try {
      v.isLocal = false
      h.step(v, 100)
      v.input.zorb = true
      h.step(v, morphSteps() + 100)
      expect(v.zorb.radius).toBe(v.zorb.target)
      v.body.setLinvel({ x: 0, y: initialVy, z: 0 }, true)
      v.input.zorb = false
      h.step(v)
      expect(v.body.linvel().y).toBeLessThan(Math.max(initialVy - SETTLE, -ZORB_SHRINK_SPEED + 0.01))
      expect(v.body.linvel().y).toBeGreaterThan(-5)
      h.world.removeCollider(platform, true)
      h.step(v)
      const departed = v.body.linvel().y
      expect(departed).toBeCloseTo(initialVy - 2 * 9.81 * FIXED_DT, 1)
      h.step(v)
      expect(v.body.linvel().y).toBeLessThan(departed)
    } finally { v.dispose(); h.world.free() }
  })

  it.each([0, .18])('preserves the shipped roof clearance with constant opening off (tilt %s)', tilt => {
    params.set('zorb.constantOpening', false)
    params.set('zorb.morph', 1)
    const { h, v, done } = spawn('buggy')
    const ceiling = 7
    try {
      const roof = h.world.createCollider(RAPIER.ColliderDesc.cuboid(8, .5, 3).setTranslation(0, ceiling + .5, 0)
        .setRotation({ x: Math.sin(tilt / 2), y: 0, z: 0, w: Math.cos(tilt / 2) })
        .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)))
      h.step(v, 100)
      v.input.zorb = true
      h.step(v, morphSteps() * 3)
      const partial = v.zorb.radius
      expect(partial).toBeGreaterThan(ZORB_RELEASE_RADIUS)
      expect(partial).toBeLessThan(v.zorb.target)
      const center = v.zorb.centre(new THREE.Vector3())
      const contact = roof.contactShape(new RAPIER.Ball(partial), center, { x: 0, y: 0, z: 0, w: 1 }, .1)
      expect(contact?.distance ?? 0).toBeGreaterThan(-.05)
      expect(center.y - partial).toBeGreaterThan(-.05)

      params.set('zorb.size', .2)
      h.step(v, morphSteps() * 2)
      expect(v.zorb.radius).toBe(v.zorb.target)
      expect(v.zorb.radius).toBeLessThan(partial)
      params.set('zorb.size', .5)
      h.step(v, morphSteps() * 2)
      expect(v.zorb.radius).toBeLessThan(v.zorb.target)
      expect(Number.isFinite(v.zorb.morphS)).toBe(true)
      const beforeCancel = v.zorb.radius

      v.input.zorb = false
      h.step(v)
      expect(v.zorb.radius).toBeLessThan(beforeCancel)
      v.input.zorb = true
      h.step(v)
      expect(v.zorb.radius).toBeGreaterThan(ZORB_RELEASE_RADIUS)
      expect(v.zorb.radius).toBeLessThan(v.zorb.target)

      v.input.zorb = false
      const closeSteps = supportedCloseSteps(v.zorb.radius)
      for (let i = 0; i < closeSteps; i++) {
        h.step(v)
        expect(v.body.linvel().y).toBeLessThan(SETTLE)
      }
      expect(v.zorb.active).toBe(false)
      h.step(v, 100)
      v.input.zorb = true
      h.step(v, morphSteps() * 3)
      expect(v.zorb.radius).toBeLessThan(v.zorb.target)
      v.zorbView = new THREE.Quaternion()
      v.input.y = 1
      for (let i = 0; i < 200 && v.zorb.radius < v.zorb.target; i++) h.step(v)
      expect(Math.abs(v.body.translation().z)).toBeGreaterThan(3)
      expect(v.zorb.radius).toBe(v.zorb.target)
      expect(finite(v)).toBe(true)
    } finally { done() }
  })

  it.each(['dynamic', 'kinematic'])('opens against a parked %s hull on the ground', kind => {
    params.set('zorb.morph', 2)
    params.set('zorb.morphTime', .25)
    const { h, v, done } = spawn('buggy')
    try {
      const desc = kind === 'dynamic' ? RAPIER.RigidBodyDesc.dynamic() : RAPIER.RigidBodyDesc.kinematicPositionBased()
      const other = h.world.createRigidBody(desc.setTranslation(0, 1, -4))
      h.world.createCollider(RAPIER.ColliderDesc.cuboid(1.4, 1, 1.9).setMass(v.body.mass())
        .setCollisionGroups(groups(GROUP_VEHICLE, GROUP_ALL)), other)
      h.step(v, 100)
      const start = v.body.translation().z, neighbour = other.translation().z
      v.input.zorb = true
      let peak = 0
      for (let i = 0; i < morphSteps(); i++) {
        h.step(v)
        for (const body of [v.body, other]) {
          const speed = body.linvel()
          peak = Math.max(peak, Math.hypot(speed.x, speed.z))
        }
      }
      expect(v.zorb.morphS).toBe(1)
      expect(v.zorb.radius).toBe(v.zorb.target)
      h.step(v, 12)
      expect(v.body.translation().z).toBeGreaterThan(start)
      if (kind === 'dynamic') expect(other.translation().z).toBeLessThan(neighbour)
      expect(peak).toBeLessThan(v.zorb.target / v.zorb.morphSeconds)
      expect(finite(v)).toBe(true)
    } finally { done() }
  })

  for (const liquid of ['water', 'lava'] as const) {
    it(`opens onto ${liquid} floating and closes into it, finite`, () => {
      params.set('zorb.morph', 3)
      const depth = 8
      const { h, v, done } = spawn('buggy', depth + 1.5)
      try {
        Object.assign(h.terrain, { liquidHeightAt: () => depth, liquidKindAt: () => liquid })
        v.input.zorb = true
        let top = -Infinity
        for (let i = 0; i < morphSteps() + 150; i++) { h.step(v); top = Math.max(top, v.zorb.centre(new THREE.Vector3()).y) }
        const afloat = depth + v.zorb.target - ZORB_FLOAT_DEPTH
        expect(v.zorb.centre(new THREE.Vector3()).y).toBeCloseTo(afloat, 0)
        expect(top, 'thrown').toBeLessThan(afloat + 1.5)
        v.input.zorb = false; h.step(v, supportedCloseSteps(v.zorb.radius))
        expect(v.zorb.active).toBe(false)
        h.step(v)
        expect(Math.abs(v.body.linvel().y), 'dropped').toBeLessThan(SETTLE)
        h.step(v, 200)
        expect(finite(v)).toBe(true)
      } finally { done() }
    })
  }

  it('reverses part way without a jump in size, and style 0 keeps the original slow lerp', () => {
    params.set('zorb.morph', 1); params.set('zorb.morphTime', 0.5)
    const { h, v, done } = spawn('buggy')
    try {
      h.step(v, 50)
      let last = 0
      const follow = (on: boolean, n: number) => {
        v.input.zorb = on
        for (let i = 0; i < n && (on || v.zorb.active); i++) {
          h.step(v)
          if (!v.zorb.active) break
          // No single step moves the radius further than the fastest step of a full morph.
          expect(Math.abs(v.zorb.radius - last)).toBeLessThanOrEqual(2 * v.zorb.target * FIXED_DT / 0.5 / 0.3 + 1e-6)
          last = v.zorb.radius
        }
      }
      follow(true, 8); follow(false, 4); follow(true, 60)
      expect(v.zorb.radius).toBe(v.zorb.target)
      expect(finite(v)).toBe(true)
      follow(false, 100)
      expect(v.zorb.active).toBe(false)
    } finally { done() }
    params.set('zorb.morph', 0)
    params.set('zorb.constantOpening', false)
    const classic = spawn('buggy')
    try {
      classic.h.step(classic.v, 50)
      classic.v.input.zorb = true; classic.h.step(classic.v, 50)
      expect(classic.v.zorb.radius / classic.v.zorb.target).toBeLessThan(0.66)
      expect(classic.v.zorb.morphDir).toBe(0)
    } finally { classic.done() }
  })
})
