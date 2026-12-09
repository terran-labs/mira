/**
 * Zorb mode (src/vehicles/zorb.ts), headless with real Rapier. Port of Mars Explorer
 * Vehicle.js 174-241, VehicleMe.js 80-87 and RamoSphere.js; see zorb.ts for the sources.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { GROUP_ALL, GROUP_TERRAIN, groups, initPhysics, RAPIER } from '../../src/core/physics'
import { Input, emptyInput } from '../../src/core/Input'
import { createVehicle, type VehicleKind } from '../../src/vehicles'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import { ZORB_FLOAT_DEPTH, zorbRadius } from '../../src/vehicles/zorb'
import { params } from '../../shared/params'
import { FLAG_ZORB, decodeState, encodeState } from '../../shared/protocol'
import { harness } from './harness'

beforeAll(initPhysics)
afterEach(() => { for (const id of ['zorb.morph', 'zorb.size', 'zorb.speed', 'zorb.agility', 'zorb.bounce', 'zorb.constantOpening']) params.set(id, params.get(id)!.def.default) })

const KINDS: VehicleKind[] = ['buggy', 'jet', 'hovercraft', 'tank']
const UP = new THREE.Vector3(0, 1, 0)

/** A chase camera at `yaw` (radians about world up) looking slightly down, as in play. */
function camera(yaw: number, pitch = -0.25): THREE.Quaternion {
  return new THREE.Quaternion().setFromEuler(new THREE.Euler(pitch, yaw, 0, 'YXZ'))
}
/** Horizontal camera forward (three.js cameras look down -Z) and right. */
function axes(yaw: number) {
  return {
    forward: new THREE.Vector3(-Math.sin(yaw), 0, -Math.cos(yaw)),
    right: new THREE.Vector3(Math.cos(yaw), 0, -Math.sin(yaw)),
  }
}
const vec = (v: { x: number; y: number; z: number }) => new THREE.Vector3(v.x, v.y, v.z)
const finite = (v: Vehicle) => [v.body.translation(), v.body.linvel(), v.body.angvel()].every((p) => Number.isFinite(p.x + p.y + p.z)) && Number.isFinite(v.body.rotation().w)

function spawn(kind: VehicleKind = 'buggy', y = 2) {
  const h = harness()
  const v = createVehicle(h.game, h.terrain, kind, new THREE.Vector3(0, y, 0))
  v.isLocal = false
  return { h, v, done() { v.dispose(); h.world.free() } }
}

function massProps(v: Vehicle) {
  const b = v.body
  return { mass: b.mass(), com: vec(b.localCom()), inertia: vec(b.principalInertia()), frame: new THREE.Quaternion().copy(b.principalInertiaLocalFrame()) }
}

describe('zorb ball physics', () => {
  it('leaves mass, centre of mass and inertia exactly as the vehicle set them', () => {
    // The buggies move their own centre of mass with the suspension every step, so compare the
    // body with and without the ball at the same instant, recomputed from its colliders.
    const same = (a: ReturnType<typeof massProps>, b: ReturnType<typeof massProps>) => {
      expect(a.mass).toBeCloseTo(b.mass, 9)
      // Rapier sums in 32 bit floats: an extra zero mass term moves the result by 1e-8 m.
      expect(a.com.distanceTo(b.com)).toBeLessThan(1e-6)
      expect(a.inertia.distanceTo(b.inertia)).toBeLessThan(1e-6 * Math.max(1, b.inertia.length()))
      // Rapier stores rotations as 32 bit floats.
      expect(Math.abs(a.frame.dot(b.frame))).toBeCloseTo(1, 6)
    }
    for (const kind of KINDS) {
      const { h, v, done } = spawn(kind)
      h.step(v, 5)
      v.body.recomputeMassPropertiesFromColliders()
      const before = massProps(v)
      v.input.zorb = true
      v.zorb.sync(true, 0.02)
      v.body.recomputeMassPropertiesFromColliders()
      same(massProps(v), before)
      h.step(v, 300)
      expect(v.zorb.radius).toBeGreaterThan(4)
      expect(v.zorb.collider!.mass()).toBe(0)
      expect(v.zorb.collider!.density()).toBe(0)
      v.body.recomputeMassPropertiesFromColliders()
      const grown = massProps(v)
      v.zorb.remove()
      v.body.recomputeMassPropertiesFromColliders()
      same(massProps(v), grown)
      done()
    }
  })

  it('grows in from zero at the original rate and lifts the vehicle onto the ball in classic mode', () => {
    params.set('zorb.morph', 0)
    params.set('zorb.constantOpening', false)
    const { h, v, done } = spawn('buggy')
    h.step(v, 100)
    const rest = v.body.translation().y
    v.input.zorb = true; h.step(v, 1)
    expect(v.zorb.active).toBe(true)
    expect(v.zorb.radius).toBeLessThan(0.2)
    // Vehicle.js 225: (ramoSpheres * 15 + camOffset) scale on a .5 radius sphere.
    const target = zorbRadius(0.5, 3)
    expect(target).toBeCloseTo(5.25)
    // Lerp by fixedDeltaTime per step: 1 - e^-1 of the way after one second.
    h.step(v, 49)
    expect(v.zorb.radius / target).toBeGreaterThan(0.6)
    expect(v.zorb.radius / target).toBeLessThan(0.66)
    h.step(v, 300)
    expect(v.zorb.radius).toBe(target)
    expect(v.body.translation().y).toBeGreaterThan(rest + 4)
    expect(v.zorb.centre(new THREE.Vector3()).y).toBeCloseTo(target, 1)
    // Hanging upright under the keel.
    expect(UP.clone().applyQuaternion(new THREE.Quaternion().copy(v.body.rotation())).y).toBeGreaterThan(0.99)
    done()
  })

  it('rolls away from the camera on forward input and to its right on right input, spinning the way it travels', () => {
    for (const yaw of [0, 0.7, -2.4]) {
      const { forward, right } = axes(yaw)
      for (const [input, want] of [[{ x: 0, y: 1 }, forward], [{ x: 1, y: 0 }, right], [{ x: 0, y: -1 }, forward.clone().negate()]] as const) {
        const { h, v, done } = spawn('buggy')
        v.input.zorb = true; h.step(v, 250)
        v.zorbView = camera(yaw)
        const start = vec(v.body.translation())
        Object.assign(v.input, input); h.step(v, 100)
        const moved = vec(v.body.translation()).sub(start).setY(0)
        expect(moved.length()).toBeGreaterThan(8)
        expect(moved.normalize().dot(want)).toBeGreaterThan(0.97)
        // A ball rolling with velocity v on the ground spins about up x v. The original torque
        // used the full camera transform, so a camera pitched down also adds some yaw; compare
        // the horizontal part.
        const roll = UP.clone().cross(want).normalize()
        expect(vec(v.body.angvel()).setY(0).normalize().dot(roll)).toBeGreaterThan(0.95)
        done()
      }
    }
  })

  it('agility changes only the sideways push, and speed 0 disables zorbing', () => {
    const sideways = (agility: number) => {
      params.set('zorb.agility', agility)
      const { h, v, done } = spawn('buggy')
      v.input.zorb = true; h.step(v, 250)
      v.zorbView = camera(0); v.input.x = 1; h.step(v, 50)
      const x = v.body.linvel().x; done(); return x
    }
    const normal = sideways(0)
    expect(sideways(7)).toBeGreaterThan(normal * 1.5)
    // max(0, speed + agility) is 0: no push, only the roll torque gripping through friction .1.
    expect(Math.abs(sideways(-7))).toBeLessThan(normal * 0.4)
    params.set('zorb.speed', 0)
    const { h, v, done } = spawn('buggy')
    v.input.zorb = true; h.step(v, 20)
    expect(v.zorb.active).toBe(false)
    done()
  })

  it('bounces higher with zorb.bounce and flares the shield on impact', () => {
    const rebound = (bounce: number) => {
      params.set('zorb.bounce', bounce)
      const { h, v, done } = spawn('buggy')
      v.input.zorb = true; h.step(v, 300)
      v.teleport(new THREE.Vector3(0, 25, 0))
      let falling = true, peak = 0, impacts = 0
      for (let i = 0; i < 300; i++) {
        h.step(v)
        const vy = v.body.linvel().y
        if (falling && vy > 0) { falling = false; impacts = v.zorb.impacts }
        if (!falling) { peak = Math.max(peak, v.body.translation().y); if (vy < 0) break }
      }
      const flare = v.zorb.takeImpact()
      const totalImpacts = falling ? v.zorb.impacts : impacts
      done()
      return { height: peak - v.zorb.radius, impacts: totalImpacts, flare }
    }
    const dead = rebound(0), lively = rebound(1)
    expect(lively.height).toBeGreaterThan(dead.height + 2)
    expect(lively.height).toBeGreaterThan(3)
    // RamoSphere.js: normal speed above 3 m/s flares; a 20 m drop lands at about 20 m/s.
    expect(dead.impacts).toBeGreaterThan(0)
    expect(lively.flare).toBeGreaterThan(10)
  })

  it('restores ordinary driving on the wheels after switching off', () => {
    for (const kind of ['buggy'] as const) {
      const { h, v, done } = spawn(kind)
      v.input.zorb = true; h.step(v, 250)
      // Roll about, then let the bottom-heavy ball settle before getting out.
      v.zorbView = camera(0.3); v.input.y = 1; v.input.x = 0.5; h.step(v, 120)
      v.input.y = 0; v.input.x = 0; h.step(v, 600)
      // Switching off shrinks the ball and sets the car down instead of dropping it 5 m.
      v.input.zorb = false
      let fall = 0, steps = 0
      while (v.zorb.active && steps < 200) { h.step(v); steps++; fall = Math.min(fall, v.body.linvel().y) }
      expect(steps * 0.02).toBeLessThan(1.6)
      expect(fall).toBeGreaterThan(-5)
      h.step(v, 200)
      expect(v.wheelsGrounded).toBeGreaterThanOrEqual(3)
      const q = new THREE.Quaternion().copy(v.body.rotation())
      expect(UP.clone().applyQuaternion(q).y).toBeGreaterThan(0.9)
      const nose = new THREE.Vector3(0, 0, -1).applyQuaternion(q).setY(0).normalize()
      v.input.y = 1; h.step(v, 150)
      expect(vec(v.body.linvel()).dot(nose)).toBeGreaterThan(4)
      expect(v.body.translation().y).toBeLessThan(2)
      done()
    }
  })

  it('closes cleanly: once switched off it only shrinks and fades, with no flare, until switched on again', () => {
    // The owner saw the closing shield flash and swell: setting the car down, or landing,
    // counted as an impact and flared it. Close at rest, rolling, mid-bounce and falling hard.
    const cases: [string, (v: Vehicle) => void][] = [
      ['rest', () => {}],
      ['rolling', (v) => { v.body.setLinvel({ x: 9, y: 0, z: 0 }, true) }],
      ['mid-bounce', (v) => { v.body.setLinvel({ x: 0, y: 8, z: 0 }, true) }],
      ['falling', (v) => { v.body.setTranslation({ x: 0, y: 30, z: 0 }, true); v.body.setLinvel({ x: 0, y: -15, z: 0 }, true) }],
    ]
    for (const [name, setup] of cases) {
      const { h, v, done } = spawn('buggy')
      const step = () => { h.step(v); v.update(0.02, 1) }
      v.input.zorb = true; for (let i = 0; i < 300; i++) step()
      setup(v); step()
      v.input.zorb = false
      const shield = () => (v as unknown as { zorbShield: { alpha: number; mesh: THREE.Mesh } | null }).zorbShield
      let radius = v.zorb.radius, scale = shield()!.mesh.scale.x, alpha = shield()!.alpha
      const impacts = v.zorb.impacts
      for (let i = 0; i < 250; i++) {
        step()
        expect(v.zorb.radius, name).toBeLessThanOrEqual(radius + 1e-9); radius = v.zorb.radius
        const s = shield()
        if (s) {
          expect(s.mesh.scale.x, name).toBeLessThanOrEqual(scale + 1e-9); scale = s.mesh.scale.x
          expect(s.alpha, name).toBeLessThanOrEqual(alpha + 1e-9); alpha = s.alpha
        }
      }
      expect(v.zorb.impacts, name).toBe(impacts)
      expect(shield(), `${name}: the shield is gone`).toBeNull()
      // Switched on again, impacts flare as before.
      v.input.zorb = true; for (let i = 0; i < 300; i++) step()
      v.teleport(new THREE.Vector3(0, 25, 0)); for (let i = 0; i < 150; i++) step()
      expect(v.zorb.impacts, name).toBeGreaterThan(impacts)
      done()
    }
  })

  it('every vehicle kind can zorb, roll and un-zorb without non-finite state', () => {
    for (const kind of KINDS) {
      const { h, v, done } = spawn(kind)
      const baseline = h.world.colliders.len()
      h.step(v, 50)
      v.input.zorb = true; h.step(v, 250)
      expect(h.world.colliders.len()).toBe(baseline + 1)
      v.zorbView = camera(1.1)
      v.input.y = 1; h.step(v, 100)
      // Special too: inside the ball it hops instead of opening wings or flight mode (zorb-quiet.test.ts).
      v.input.y = 0; v.input.x = -1; v.input.special = true; h.step(v, 100)
      expect(vec(v.body.linvel()).setY(0).length()).toBeGreaterThan(5)
      expect(finite(v)).toBe(true)
      v.input.x = 0; v.input.special = false; v.input.zorb = false; h.step(v, 500)
      expect(h.world.colliders.len()).toBe(baseline)
      expect(finite(v)).toBe(true)
      // Back on the ground, or for the jet held in a low hover by its altitude hold.
      expect(v.body.translation().y).toBeLessThan(kind === 'jet' ? 6 : 3)
      done()
    }
  })

  it('removes the ball collider on dispose and on a size change keeps growing smoothly', () => {
    const { h, v } = spawn('jet')
    // The harness floor is the only collider not on the vehicle's body.
    const floor = 1
    v.input.zorb = true; h.step(v, 400)
    // The ball fits the vehicle: the jet's camera distance scales with its size (jetgen/size.ts).
    const camOffset = (v as unknown as { camOffset: number }).camOffset
    expect(v.zorb.radius).toBe(zorbRadius(0.5, camOffset))
    params.set('zorb.size', 1); h.step(v, 1)
    const r1 = v.zorb.radius
    expect(r1).toBeGreaterThan(zorbRadius(0.5, camOffset))
    expect(r1).toBeLessThan(zorbRadius(0.5, camOffset) + 0.2)
    v.dispose()
    expect(v.zorb.collider).toBeNull()
    expect(h.world.colliders.len()).toBe(floor)
    expect(h.world.bodies.len()).toBe(0)
    h.world.free()
  })

  it('leaves a remote copy undriven: only the owner applies the camera push', () => {
    const speed = (view: THREE.Quaternion | null) => {
      const { h, v, done } = spawn('buggy')
      v.input.zorb = true; h.step(v, 250)
      expect(v.zorb.active).toBe(true)
      v.zorbView = view; v.input.y = 1; h.step(v, 50)
      const s = vec(v.body.linvel()).setY(0).length(); done(); return s
    }
    // Without a camera only the buggy's own airborne pitch control acts, gripping weakly.
    const remote = speed(null), owner = speed(camera(0))
    expect(owner).toBeGreaterThan(5)
    expect(remote).toBeLessThan(owner * 0.2)
  })
})

describe('zorb ball on liquids', () => {
  for (const liquid of ['lava', 'water'] as const) {
    it(`floats on deep ${liquid} without heat or sticking and rolls out`, () => {
      for (const kind of ['buggy', 'tank', 'jet', 'hovercraft'] as VehicleKind[]) {
        const { h, v, done } = spawn(kind)
        const depth = 8
        Object.assign(h.terrain, {
          liquidHeightAt: (x: number) => (Math.abs(x) < 30 ? depth : -Infinity),
          liquidKindAt: (x: number) => (Math.abs(x) < 30 ? liquid : null),
        })
        v.input.zorb = true; h.step(v, 300)
        // Base of the ball rides about ZORB_FLOAT_DEPTH under the surface.
        expect(v.zorb.centre(new THREE.Vector3()).y).toBeCloseTo(depth + v.zorb.radius - ZORB_FLOAT_DEPTH, 0)
        expect(v.stuck).toBe(false)
        expect(v.liquidState.heat).toBe(0)
        v.zorbView = camera(0); v.input.x = 1
        let out = -1
        for (let i = 0; i < 600 && out < 0; i++) { h.step(v); if (v.body.translation().x > 36) out = i }
        expect(out).toBeGreaterThan(0)
        expect(finite(v)).toBe(true)
        done()
      }
    })
  }
})

describe('zorb input and replication', () => {
  it('replicates the zorb flag in the spare state bit without disturbing the others', () => {
    const state = { id: 0, t: 1, p: [0, 1, 2] as [number, number, number], q: [0, 0, 0, 1] as [number, number, number, number], v: [0, 0, 0] as [number, number, number], w: [0, 0, 0] as [number, number, number] }
    const on = encodeState({ ...state, input: { ...emptyInput(), brakes: true, zorb: true } })
    expect(on[67] & FLAG_ZORB).toBe(FLAG_ZORB)
    expect(decodeState(on)!.input).toMatchObject({ brakes: true, special: false, fire: false, zorb: true })
    const off = decodeState(encodeState({ ...state, input: { ...emptyInput(), special: true } }))!
    expect(off.input).toMatchObject({ special: true, zorb: false })
    // A caller that predates the flag still encodes, as zorb off.
    const legacy = decodeState(encodeState({ ...state, input: { x: 0, y: 0, z: 0, w: 0, brakes: false, special: false, fire: true } }))!
    expect(legacy.input.zorb).toBe(false)
    expect(legacy.input.fire).toBe(true)
  })
})

describe('pure-marble zorb (#102)', () => {
  it('caps hovercraft Zorb spin cleanly across flat ground, a 20 deg slope, and water', () => {
    const cap = 7.5
    // Flat ground and deep water over flat seabed.
    for (const water of [false, true]) {
      const { h, v, done } = spawn('hovercraft')
      try {
        if (water) {
          Object.assign(h.terrain, {
            liquidHeightAt: () => 8,
            liquidKindAt: () => 'water' as const,
          })
        }
        v.input.zorb = true; h.step(v, 300)
        v.zorbView = camera(0)
        v.input.y = 1; v.input.x = 1
        let maxSpin = 0
        for (let i = 0; i < 250; i++) {
          h.step(v)
          maxSpin = Math.max(maxSpin, vec(v.body.angvel()).length())
        }
        expect(maxSpin, water ? 'water' : 'flat').toBeLessThanOrEqual(cap)
        expect(vec(v.body.linvel()).setY(0).length(), water ? 'water' : 'flat').toBeGreaterThan(5)
        expect(finite(v)).toBe(true)
      } finally { done() }
    }
    // 20-degree downhill slope.
    const h = harness(9.81, false)
    const slope = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), 20 * Math.PI / 180)
    h.world.createCollider(
      RAPIER.ColliderDesc.cuboid(500, 0.5, 500)
        .setTranslation(0, -0.5, 0)
        .setRotation({ x: slope.x, y: slope.y, z: slope.z, w: slope.w })
        .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)),
    )
    h.world.step()
    const v = createVehicle(h.game, h.terrain, 'hovercraft', new THREE.Vector3(0, 6, 0))
    v.isLocal = false
    try {
      v.input.zorb = true; h.step(v, 300)
      v.zorbView = camera(0)
      v.input.y = 1; v.input.x = 1
      let maxSpin = 0
      for (let i = 0; i < 250; i++) {
        h.step(v)
        maxSpin = Math.max(maxSpin, vec(v.body.angvel()).length())
      }
      expect(maxSpin, 'slope').toBeLessThanOrEqual(cap)
      expect(finite(v)).toBe(true)
    } finally { v.dispose(); h.world.free() }
  })

  it('keeps buggy brakes, wings, and jet thrusters/stabilization passive inside Zorb', () => {
    const bug = spawn('buggy')
    try {
      bug.v.input.zorb = true; bug.h.step(bug.v, 300)
      bug.v.zorbView = null
      // Flip buggy upside-down mid-air and hold brakes/steer/throttle; zero control forces should act.
      bug.v.teleport(new THREE.Vector3(0, 30, 0), 0)
      bug.v.body.setRotation({ x: 0, y: 0, z: 1, w: 0 }, true)
      bug.v.input.brakes = true; bug.v.input.y = 1; bug.v.input.x = 1
      bug.h.step(bug.v, 25)
      const buggyPriv = bug.v as unknown as { brakes: boolean; handbrake: boolean }
      expect(buggyPriv.brakes).toBe(false)
      expect(buggyPriv.handbrake).toBe(false)
      expect(bug.v.wingsOpen).toBe(false)
      expect(bug.v.wheelsGrounded).toBe(0)
      expect(vec(bug.v.body.linvel()).setY(0).length()).toBeLessThan(0.05)
    } finally { bug.done() }

    const h = harness()
    const target = new EventTarget() as unknown as Window & { dispatchEvent(e: Event): boolean }
    const input = new Input(target)
    ;(h.game as unknown as { input: Input }).input = input
    const jet = createVehicle(h.game, h.terrain, 'jet', new THREE.Vector3(0, 30, 0))
    jet.isLocal = true
    try {
      input.state.zorb = true; h.step(jet, 300)
      jet.teleport(new THREE.Vector3(0, 40, 0), 0)
      jet.body.setLinvel({ x: 0, y: 0, z: 0 }, true)
      jet.body.setAngvel({ x: 0, y: 0, z: 0 }, true)
      jet.zorbView = null
      // Hold KeyE while zorbed: thrusters must stay idle and only gravity accelerates downward.
      target.dispatchEvent(Object.assign(new Event('keydown'), { code: 'KeyE', repeat: false }))
      h.step(jet, 20)
      expect(jet.wingsOpen).toBe(false)
      expect(jet.wheelsGrounded).toBe(0)
      expect(jet.body.linvel().y).toBeLessThan(-3)
      expect(vec(jet.body.linvel()).setY(0).length()).toBeLessThan(0.05)
    } finally { jet.dispose(); h.world.free() }
  })
})
