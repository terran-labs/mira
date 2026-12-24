/**
 * Omega tail-prop and nose-prop pitch rock-back recovery invariants (#642):
 *
 * Bugs these catch:
 * 1. An Omega propped steeply (~60-65 deg) on its rear tail against a wall, rock, or mushroom cap
 *    with its rear tyres hanging off the ground stalls indefinitely under forward or reverse throttle.
 * 2. Neutral throttle moving or auto-righting a propped truck without player input (AGENTS.md).
 * 3. Pitch rock-back firing in water or lava, or while airborne during a steep jump.
 * 4. Any new Omega recovery parameter introducing `betaDefault` (violating #680 unified defaults).
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, groups, initPhysics } from '../../src/core/physics'
import { Input } from '../../src/core/Input'
import { params } from '../../shared/params'
import { omegaPitchAssist, omegaPitchAssistCharge } from '../../shared/omegaParams'
import { Omega } from '../../src/vehicles/omega/Omega'
import { DEFAULT_PITCH_ROCK, pitchRockAssist } from '../../src/vehicles/chassis/BrushDrivetrain'
import { harness } from './harness'

beforeAll(initPhysics)
afterEach(() => {
  for (const p of params.all()) params.set(p.def.id, p.def.default)
})

function pitchDegOf(v: Omega): number {
  const r = v.body.rotation()
  const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(new THREE.Quaternion(r.x, r.y, r.z, r.w))
  return Math.asin(Math.max(-1, Math.min(1, fwd.y))) * (180 / Math.PI)
}

function upYOf(v: Omega): number {
  const r = v.body.rotation()
  return 1 - 2 * (r.x * r.x + r.z * r.z)
}

function makeOmegaOnProp(
  prop: 'wall' | 'cap' | 'nose-wall',
  config = 0,
  liquid?: { kind: 'water' | 'lava'; level: number },
) {
  const h = harness(9.81, true)
  if (liquid) {
    h.terrain.liquidHeightAt = () => liquid.level
    h.terrain.liquidKindAt = () => liquid.kind
  }
  const input = new Input(new EventTarget() as unknown as Window)
  const game = h.game as unknown as { input: Input; time: number }
  game.input = input
  game.time = 0

  if (prop === 'wall') {
    // Tall vertical wall at z = -1.6 (face at z = -1.1), holding the Omega's front at ~63 deg nose-up
    // while its rear bumper rests on the flat floor (y = 0) with rear wheels off the ground.
    h.world.createCollider(
      RAPIER.ColliderDesc.cuboid(6, 3, 0.5)
        .setTranslation(0, 3, -1.6)
        .setFriction(1)
        .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)),
    )
  } else if (prop === 'cap') {
    // Grounded off-centre boulder / mushroom cap (reproducing the #625 off-centre prop):
    // props the nose ~60 deg up while the rear tail sits on the flat floor.
    h.world.createCollider(
      RAPIER.ColliderDesc.cylinder(1.25, 1.45)
        .setTranslation(-1.0, 1.25, -2.3)
        .setFriction(1)
        .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)),
    )
  } else {
    // Vertical wall behind the truck (z = +1.6) propping the rear up so the Omega sits ~63 deg nose-down
    // on its front bumper with front wheels off the ground.
    h.world.createCollider(
      RAPIER.ColliderDesc.cuboid(6, 3, 0.5)
        .setTranslation(0, 3, 1.6)
        .setFriction(1)
        .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)),
    )
  }

  const pitchRad = (prop === 'nose-wall' ? -63 : 63) * (Math.PI / 180)
  const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), pitchRad)
  const z0 = prop === 'nose-wall' ? -0.35 : (config === 3 ? 0.55 : 0.35)
  const y0 = config === 3 ? 3.25 : 2.55
  const v = new Omega(h.game, h.terrain, new THREE.Vector3(0, y0, z0), 0, config)
  v.isLocal = true
  v.body.setTranslation({ x: 0, y: y0, z: z0 }, true)
  v.body.setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }, true)
  v.body.setLinvel({ x: 0, y: 0, z: 0 }, true)
  v.body.setAngvel({ x: 0, y: 0, z: 0 }, true)

  // Let gravity settle it naturally into its propped resting pose with neutral controls.
  h.step(v, 90)
  return { h, v, input }
}

describe('pitchRockAssist pure primitive (#642)', () => {
  it('builds charge smoothly under throttle, drains on release, fades below departure angle, caps rate, and ignores NaN', () => {
    const tune = { ...DEFAULT_PITCH_ROCK, strength: 16, chargeTime: 0.75 }
    const state = { charge: 0, t: 0 }
    const base = { engaged: true, throttle: 1, pitchSin: 0.89, rate: 0 }

    // First tick barely nudges (earned rock-back, not an instant snap).
    expect(pitchRockAssist(state, base, 1 / 60, tune)).toBeLessThan(tune.strength * 0.05)
    for (let k = 0; k < 60 * tune.chargeTime; k++) pitchRockAssist(state, base, 1 / 60, tune)
    expect(state.charge).toBeCloseTo(1, 3)
    expect(pitchRockAssist(state, base, 1 / 60, tune)).toBeGreaterThan(tune.strength * 0.5)

    // Neutral throttle or disengaged immediately returns 0 and drains charge.
    expect(pitchRockAssist({ charge: 1, t: 0.5 }, { ...base, throttle: 0 }, 1 / 60, tune)).toBe(0)
    expect(pitchRockAssist({ charge: 1, t: 0.5 }, { ...base, engaged: false }, 1 / 60, tune)).toBe(0)
    for (let k = 0; k < 60; k++) pitchRockAssist(state, { ...base, throttle: 0 }, 1 / 60, tune)
    expect(state.charge).toBe(0)

    // Fades completely out below departure angle and stops pushing at maxRate.
    expect(pitchRockAssist({ charge: 1, t: 0.5 }, { ...base, pitchSin: tune.fadeTo }, 1 / 60, tune)).toBe(0)
    expect(pitchRockAssist({ charge: 1, t: 0.5 }, { ...base, rate: tune.maxRate }, 1 / 60, tune)).toBe(0)

    // NaN / non-finite resilience and strength=0 off-switch.
    for (const bad of [NaN, Infinity, -Infinity]) {
      const a = pitchRockAssist({ charge: 1, t: 0 }, { engaged: true, throttle: bad, pitchSin: bad, rate: bad }, 1 / 60, tune)
      expect(Number.isFinite(a)).toBe(true)
    }
    expect(pitchRockAssist({ charge: 1, t: 0 }, base, 1 / 60, { ...tune, strength: 0 })).toBe(0)
  })
})

describe('Omega steep tail-prop and nose-prop recovery (#642)', () => {
  it('stays propped with neutral throttle (nothing but physics moves a player), then rocks onto all 4 wheels under forward or reverse throttle against a wall', () => {
    // 1. Neutral throttle: stays propped on its tail, pitchCharge remains 0.
    const idle = makeOmegaOnProp('wall', 0)
    try {
      const restPitch = pitchDegOf(idle.v)
      expect(restPitch).toBeGreaterThan(45)
      expect(idle.v.wheelsGrounded).toBeLessThan(4)
      idle.h.step(idle.v, 180)
      expect(pitchDegOf(idle.v)).toBeGreaterThan(45)
      expect(idle.v.pitchCharge).toBe(0)
    } finally {
      idle.v.dispose(); idle.h.world.free()
    }

    // 2. Reverse throttle (S): rocks off tail back onto all 4 wheels and reverses away cleanly.
    const rev = makeOmegaOnProp('wall', 0)
    try {
      const zStart = rev.v.body.translation().z
      rev.input.state.y = -1
      rev.h.step(rev.v, 240)
      expect(Math.abs(pitchDegOf(rev.v))).toBeLessThan(15)
      expect(upYOf(rev.v)).toBeGreaterThan(0.95)
      expect(rev.v.wheelsGrounded).toBe(4)
      expect(rev.v.body.translation().z).toBeGreaterThan(zStart + 3)
    } finally {
      rev.v.dispose(); rev.h.world.free()
    }

    // 3. Forward throttle (W) with steering: breaks the 63 deg tail-prop wedge, drops rear wheels
    // onto the ground (wheelsGrounded === 4), and drives free once steered/backed off the wall.
    const fwd = makeOmegaOnProp('wall', 0)
    try {
      fwd.input.state.y = 1
      fwd.h.step(fwd.v, 90)
      expect(fwd.v.wheelsGrounded).toBe(4)
      expect(pitchDegOf(fwd.v)).toBeLessThan(45)
      fwd.input.state.y = -1
      fwd.h.step(fwd.v, 90)
      expect(Math.abs(pitchDegOf(fwd.v))).toBeLessThan(15)
      expect(upYOf(fwd.v)).toBeGreaterThan(0.95)
      expect(fwd.v.wheelsGrounded).toBe(4)
    } finally {
      fwd.v.dispose(); fwd.h.world.free()
    }
  })

  it('recovers cleanly when propped steeply on an off-centre cap/boulder (mushroom-cap geometry) under both reverse and forward throttle', () => {
    // Reverse (S): rocks straight down onto all 4 wheels and reverses well clear of the cap.
    const rev = makeOmegaOnProp('cap', 0)
    try {
      expect(pitchDegOf(rev.v)).toBeGreaterThan(40)
      const p0 = { ...rev.v.body.translation() }
      rev.input.state.y = -1
      rev.h.step(rev.v, 180)
      rev.input.state.y = 0
      rev.h.step(rev.v, 60)
      const p1 = rev.v.body.translation()
      expect(Math.hypot(p1.x - p0.x, p1.z - p0.z)).toBeGreaterThan(10)
      expect(Math.abs(pitchDegOf(rev.v))).toBeLessThan(15)
      expect(upYOf(rev.v)).toBeGreaterThan(0.95)
      expect(rev.v.wheelsGrounded).toBe(4)
    } finally {
      rev.v.dispose(); rev.h.world.free()
    }

    // Forward (W): breaks the static tail-prop wedge and drops all 4 wheels solidly onto the ground
    // so the player can steer/reverse cleanly off the cap.
    const fwd = makeOmegaOnProp('cap', 0)
    try {
      expect(pitchDegOf(fwd.v)).toBeGreaterThan(40)
      fwd.input.state.y = 1
      let sawRecovered = false
      for (let k = 0; k < 120; k++) {
        fwd.h.step(fwd.v, 1)
        if (fwd.v.wheelsGrounded >= 3 && Math.abs(pitchDegOf(fwd.v)) < 45) sawRecovered = true
      }
      expect(sawRecovered).toBe(true)
      fwd.input.state.y = -1
      fwd.h.step(fwd.v, 90)
      expect(Math.abs(pitchDegOf(fwd.v))).toBeLessThan(15)
      expect(upYOf(fwd.v)).toBeGreaterThan(0.95)
      expect(fwd.v.wheelsGrounded).toBe(4)
    } finally {
      fwd.v.dispose(); fwd.h.world.free()
    }
  })

  it('recovers steeply tail-propped Behemoth and Leviathan 6x6 builds as well', () => {
    for (const config of [1, 3]) {
      const run = makeOmegaOnProp('wall', config)
      try {
        expect(pitchDegOf(run.v)).toBeGreaterThan(40)
        const z0 = run.v.body.translation().z
        run.input.state.y = -1
        run.h.step(run.v, 210)
        run.input.state.y = 0
        run.h.step(run.v, 90)
        expect(run.v.body.translation().z).toBeGreaterThan(z0 + 1)
        expect(Math.abs(pitchDegOf(run.v))).toBeLessThan(15)
        expect(upYOf(run.v)).toBeGreaterThan(0.95)
        expect(run.v.wheelsGrounded).toBe(run.v.wheelCount)
      } finally {
        run.v.dispose(); run.h.world.free()
      }
    }
  })

  it('recovers when propped steeply nose-down on its front bumper', () => {
    const run = makeOmegaOnProp('nose-wall', 0)
    try {
      expect(pitchDegOf(run.v)).toBeLessThan(-45)
      run.input.state.y = 1
      run.h.step(run.v, 240)
      expect(Math.abs(pitchDegOf(run.v))).toBeLessThan(20)
      expect(upYOf(run.v)).toBeGreaterThan(0.9)
      expect(run.v.wheelsGrounded).toBe(4)
    } finally {
      run.v.dispose(); run.h.world.free()
    }
  })

  it('never engages in water/lava or while airborne at steep pitch, and exposes unified params with zero betaDefault (#680)', () => {
    // Deep water and deep lava: strictly off.
    for (const kind of ['water', 'lava'] as const) {
      const wet = makeOmegaOnProp('wall', 0, { kind, level: 4 })
      try {
        wet.input.state.y = -1
        wet.h.step(wet.v, 90)
        expect(wet.v.pitchCharge).toBe(0)
      } finally {
        wet.v.dispose(); wet.h.world.free()
      }
    }

    // Midair at 63 deg nose-up high above ground: strictly off (airborne gyro only).
    const h = harness(0, true)
    const input = new Input(new EventTarget() as unknown as Window)
    ;(h.game as unknown as { input: Input }).input = input
    const v = new Omega(h.game, h.terrain, new THREE.Vector3(0, 12, 0), 0, 0)
    v.isLocal = true
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), 63 * Math.PI / 180)
    v.body.setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }, true)
    try {
      input.state.y = 1
      h.step(v, 90)
      expect(v.pitchCharge).toBe(0)
    } finally {
      v.dispose(); h.world.free()
    }

    for (const p of [omegaPitchAssist, omegaPitchAssistCharge]) {
      expect(params.get(p.def.id)).toBe(p)
      expect('betaDefault' in p.def).toBe(false)
    }
  })
})
