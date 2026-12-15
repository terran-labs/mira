/**
 * Hovercraft ground-effect to airborne transition invariants (#664).
 *
 * What must stay true:
 *  - Auto-leveling stiffness, damping, gyro damping, and input-rotation authority vary
 *    continuously across clearance, cushion unloading, and descent without binary cliffs
 *    at pad range (4 m) or stunt altitude (8 m).
 *  - Driving off a sheer cliff edge blends smoothly in time rather than snapping on frame 1,
 *    avoids wild hands-off tumbling in mid-air, and aligns smoothly to the landing surface
 *    without a violent last-instant horizontal snap.
 *  - Deliberate held throttle/steering inputs blend smoothly off a crest or cliff without a
 *    dead zone or sudden angular-acceleration spike.
 *  - Upside-down hulls resting on dry ground or submerged in liquid never receive airborne
 *    auto-flipping torque (AGENTS.md no-reset principle), and #565 sub-mode water breaches
 *    stay untouched.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { FIXED_DT, GROUP_ALL, GROUP_TERRAIN, RAPIER, groups, initPhysics } from '../../src/core/physics'
import { applyChannelDefaults, params } from '../../shared/params'
import { hoverStunts, hoverSubMode } from '../../shared/previewParams'
import {
  Hovercraft, hoverLandingAssist, hoverLandingLead, hoverMaglevFeel, padForce,
} from '../../src/vehicles/Hovercraft'
import {
  DEFAULT_HOVER_TRANSITION, hoverAirTarget, hoverTransitionEnvelope, stepHoverAirBlend,
  type HoverTransitionInput,
} from '../../src/vehicles/chassis/ChassisStability'
import { harness } from './harness'

beforeAll(initPhysics)
afterEach(() => {
  applyChannelDefaults('production')
  for (const p of params.all()) params.set(p.def.id, p.def.default)
})

const qScratch = new T.Quaternion()
const axisScratch = new T.Vector3()
const upOf = (v: Hovercraft) =>
  axisScratch.set(0, 1, 0).applyQuaternion(qScratch.copy(v.body.rotation())).y
const finite = (v: Hovercraft) => {
  const p = v.body.translation(), w = v.body.angvel(), l = v.body.linvel()
  return [p.x, p.y, p.z, w.x, w.y, w.z, l.x, l.y, l.z].every(Number.isFinite)
}

function cushionAt(clearance: number): number {
  const total = 4 * padForce(clearance, 0, 1)
  return T.MathUtils.clamp(total / (12 * 9.81 * 0.35), 0, 1)
}

describe('Hovercraft continuous ground-to-air transition (#664)', () => {
  it('sweeps clearance and descent smoothly with zero binary cliffs or dead zones', () => {
    const step = 0.05
    let prevTarget = 0
    let prevAirControl = 0
    let prevGroundAuth = 1
    let prevDamper = 1
    let prevStiffness = 0
    let prevLimit = 0

    let maxTargetDelta = 0
    let maxControlDelta = 0
    let maxGroundDelta = 0
    let maxDamperDelta = 0
    let maxStiffnessDelta = 0
    let maxLimitDelta = 0

    // Sweep smoothly from roof/rest (0.5 m) through pad range (4 m), old stunt latch (8 m), up to 24 m.
    for (let i = 0; i <= Math.round((24 - 0.5) / step); i++) {
      const c = 0.5 + i * step
      const cush = cushionAt(c)
      const target = hoverAirTarget(c, cush, false, DEFAULT_HOVER_TRANSITION)
      const inp: HoverTransitionInput = {
        clearance: c,
        cushion: cush,
        airBlend: target,
        airTime: c > 1.5 ? 0.6 : 0,
        vy: 0,
        tImpact: Infinity,
        leadTime: hoverLandingLead.def.default * DEFAULT_HOVER_TRANSITION.leadScale,
        rootScale: 1,
        landingAssist: hoverLandingAssist.def.default,
        stunts: 1,
        controlDemand: 0.8,
        maglevFeel: 1,
        inLiquid: false,
      }
      const env = hoverTransitionEnvelope(inp, DEFAULT_HOVER_TRANSITION)
      for (const val of [
        target, env.groundAuthority, env.airControl, env.airRateScale, env.airControlGain,
        env.damperScale, env.finArmScale, env.lowAirGuard, env.levelStrength,
        env.levelStiffness, env.levelDamping, env.levelLimit,
      ]) {
        expect(Number.isFinite(val)).toBe(true)
      }
      if (c <= DEFAULT_HOVER_TRANSITION.roofClearLo) {
        expect(target).toBe(0)
        expect(env.airControl).toBe(0)
        expect(env.levelStrength).toBe(0)
      }
      if (i > 0) {
        expect(target).toBeGreaterThanOrEqual(prevTarget - 1e-12)
        maxTargetDelta = Math.max(maxTargetDelta, Math.abs(target - prevTarget))
        maxControlDelta = Math.max(maxControlDelta, Math.abs(env.airControl - prevAirControl))
        maxGroundDelta = Math.max(maxGroundDelta, Math.abs(env.groundAuthority - prevGroundAuth))
        maxDamperDelta = Math.max(maxDamperDelta, Math.abs(env.damperScale - prevDamper))
        maxStiffnessDelta = Math.max(maxStiffnessDelta, Math.abs(env.levelStiffness - prevStiffness))
        maxLimitDelta = Math.max(maxLimitDelta, Math.abs(env.levelLimit - prevLimit))
      }
      prevTarget = target
      prevAirControl = env.airControl
      prevGroundAuth = env.groundAuthority
      prevDamper = env.damperScale
      prevStiffness = env.levelStiffness
      prevLimit = env.levelLimit
    }

    // No single 5 cm clearance step causes a cliff jump anywhere along the curve.
    expect(maxTargetDelta).toBeLessThan(0.05)
    expect(maxControlDelta).toBeLessThan(0.05)
    expect(maxGroundDelta).toBeLessThan(0.09)
    expect(maxDamperDelta).toBeLessThan(0.05)
    expect(maxStiffnessDelta).toBeLessThan(2.0)
    expect(maxLimitDelta).toBeLessThan(1.5)

    // Mid-altitude band (between pad range 4 m and old stunt latch 8 m) already has smooth air authority.
    const midEnv = hoverTransitionEnvelope({
      clearance: 5.5, cushion: 0, airBlend: hoverAirTarget(5.5, 0, false),
      airTime: 0.5, vy: 0, tImpact: Infinity, leadTime: 1.5, rootScale: 1,
      landingAssist: 1, stunts: 1, controlDemand: 1, maglevFeel: 1, inLiquid: false,
    })
    expect(midEnv.airControl).toBeGreaterThan(0.15)
    expect(midEnv.airControl).toBeLessThan(0.75)

    // Descent landing leveler ramps smoothly across time-to-impact (no 108 ms 320-stiffness snap).
    const lead = hoverLandingLead.def.default * DEFAULT_HOVER_TRANSITION.leadScale
    let prevDescentStiff = 0
    let maxDescentStiffDelta = 0
    let peakDescentLimit = 0
    for (let k = 0; k <= 120; k++) {
      const tImpact = lead * 1.2 * (1 - k / 120)
      const c = Math.max(2.5, 0.5 * 9.81 * tImpact * tImpact)
      const env = hoverTransitionEnvelope({
        clearance: c, cushion: cushionAt(c), airBlend: hoverAirTarget(c, cushionAt(c), false),
        airTime: 1.2, vy: -14, tImpact, leadTime: lead, rootScale: 1,
        landingAssist: 1, stunts: 1, controlDemand: 1, maglevFeel: 1, inLiquid: false,
      })
      if (k > 0) {
        maxDescentStiffDelta = Math.max(maxDescentStiffDelta, Math.abs(env.levelStiffness - prevDescentStiff))
      }
      peakDescentLimit = Math.max(peakDescentLimit, env.levelLimit)
      prevDescentStiff = env.levelStiffness
    }
    expect(maxDescentStiffDelta).toBeLessThan(2.5)
    expect(peakDescentLimit).toBeLessThan(60)

    // Temporal cliff-edge filter prevents a 1-frame jump when clearance drops instantaneously.
    let blend = 0
    const firstStep = stepHoverAirBlend(blend, 1, FIXED_DT)
    expect(firstStep).toBeGreaterThan(0.01)
    expect(firstStep).toBeLessThan(0.12)
    for (let i = 0; i < 60; i++) blend = stepHoverAirBlend(blend, 1, FIXED_DT)
    expect(blend).toBeGreaterThan(0.95)
    expect(blend).toBeLessThanOrEqual(1)

    // Submerged hull always zeroes airborne blend and leveling.
    expect(hoverAirTarget(12, 0, true)).toBe(0)
    const wetEnv = hoverTransitionEnvelope({
      clearance: 12, cushion: 0, airBlend: 1, airTime: 1, vy: -10, tImpact: 0.4,
      leadTime: 1.5, rootScale: 1, landingAssist: 1, stunts: 1, controlDemand: 0,
      maglevFeel: 1, inLiquid: true,
    })
    expect(wetEnv.airControl).toBe(0)
    expect(wetEnv.levelStrength).toBe(0)
  })

  it('transitions smoothly off a sheer 30 m cliff without hands-off tumbling or a pre-impact snap', () => {
    params.set(hoverMaglevFeel.def.id, hoverMaglevFeel.def.default)
    params.set(hoverStunts.def.id, 1)

    const h = harness(), edge = 0, drop = 30
    h.terrain.heightAt = (_x, z) => (z > edge ? drop : 0)
    h.world.createCollider(
      RAPIER.ColliderDesc.cuboid(200, drop / 2, 200)
        .setTranslation(0, drop / 2, edge + 200)
        .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)),
    )
    h.world.step()

    const v = new Hovercraft(h.game, h.terrain, new T.Vector3(0, drop + 2.5, edge + 28))
    v.isLocal = false
    try {
      h.step(v, 90)
      v.input.y = 1
      for (let i = 0; i < 200 && v.body.translation().z > edge; i++) h.step(v)
      // Release sticks past the cliff lip and add an initial edge pitch perturbation.
      v.input.y = 0
      v.body.setLinvel({ x: 0, y: 0, z: -22 }, true)
      v.body.setAngvel({ x: -1.1, y: 0, z: 0.6 }, true)

      let prevBlend = v.airTransitionBlend
      let maxBlendStep = 0
      let prevWx = v.body.angvel().x, prevWz = v.body.angvel().z
      let maxAirAngAccel = 0
      let minUp = 1
      let sawAirborne = false
      let landed = false

      for (let i = 0; i < 320; i++) {
        h.step(v)
        const blend = v.airTransitionBlend
        maxBlendStep = Math.max(maxBlendStep, Math.abs(blend - prevBlend))
        prevBlend = blend

        const w = v.body.angvel()
        const alt = v.body.translation().y - h.terrain.heightAt(v.body.translation().x, v.body.translation().z)
        if (alt > 4) {
          sawAirborne = true
          const angAccel = Math.hypot((w.x - prevWx) / FIXED_DT, (w.z - prevWz) / FIXED_DT)
          maxAirAngAccel = Math.max(maxAirAngAccel, angAccel)
        }
        prevWx = w.x; prevWz = w.z
        minUp = Math.min(minUp, upOf(v))
        if (sawAirborne && v.wheelsGrounded >= 3 && i > 120) { landed = true; break }
      }

      expect(sawAirborne).toBe(true)
      expect(landed).toBe(true)
      // Smooth temporal blend even over a vertical 30 m drop (never snaps 0 -> 1 in one tick).
      expect(maxBlendStep).toBeLessThan(0.15)
      // Hands-off craft stays composed in mid-air rather than tumbling upside-down freely.
      expect(minUp).toBeGreaterThan(0.25)
      // Descent alignment stays well below the old 180 rad/s^2 pre-impact horizontal snap.
      expect(maxAirAngAccel).toBeLessThan(80)
      expect(upOf(v)).toBeGreaterThan(0.9)
      expect(finite(v)).toBe(true)
    } finally {
      v.dispose(); h.world.free()
    }
  })

  it('blends held steering and throttle smoothly over a ramp launch and landing without snapping', () => {
    params.set(hoverMaglevFeel.def.id, hoverMaglevFeel.def.default)
    params.set(hoverStunts.def.id, 1)

    const h = harness()
    const angle = 0.18, half = 16
    const rotation = new T.Quaternion().setFromAxisAngle(new T.Vector3(1, 0, 0), angle)
    const center = new T.Vector3(0, -0.25, -half).applyQuaternion(rotation)
    h.world.createCollider(
      RAPIER.ColliderDesc.cuboid(8, 0.25, half)
        .setTranslation(center.x, center.y, center.z)
        .setRotation(rotation)
        .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)),
    )
    h.world.step()

    const v = new Hovercraft(h.game, h.terrain, new T.Vector3(0, 2, 10))
    v.isLocal = false
    try {
      h.step(v, 100)
      v.body.setLinvel({ x: 0, y: 0, z: -36 }, true)
      v.input.y = 0.8
      v.input.x = 0

      let peakBlend = 0
      let maxBlendStep = 0
      let prevBlend = v.airTransitionBlend
      let prevWx = v.body.angvel().x, prevWz = v.body.angvel().z
      let maxAirAngAccel = 0
      let sawAir = false
      let wasAir = false

      for (let i = 0; i < 240; i++) {
        // Engage steering as the craft approaches and leaves the ramp lip so it launches cleanly.
        if (-v.body.translation().z > 2 * half - 6) v.input.x = 0.5
        h.step(v)
        const blend = v.airTransitionBlend
        peakBlend = Math.max(peakBlend, blend)
        maxBlendStep = Math.max(maxBlendStep, Math.abs(blend - prevBlend))
        prevBlend = blend

        const w = v.body.angvel()
        const p = v.body.translation()
        const isAir = i > 20 && p.y > 3.5 && v.wheelsGrounded === 0
        if (isAir) {
          sawAir = true
          if (wasAir) {
            const angAccel = Math.hypot((w.x - prevWx) / FIXED_DT, (w.z - prevWz) / FIXED_DT)
            maxAirAngAccel = Math.max(maxAirAngAccel, angAccel)
          }
        }
        wasAir = isAir
        prevWx = w.x; prevWz = w.z
      }

      // Release inputs and let the craft settle back into full ground effect.
      v.input.y = 0; v.input.x = 0
      h.step(v, 150)

      expect(sawAir).toBe(true)
      expect(peakBlend).toBeGreaterThan(0.15)
      expect(maxBlendStep).toBeLessThan(0.15)
      expect(maxAirAngAccel).toBeLessThan(80)
      expect(v.airTransitionBlend).toBeLessThan(0.05)
      expect(upOf(v)).toBeGreaterThan(0.95)
      expect(finite(v)).toBe(true)
    } finally {
      v.dispose(); h.world.free()
    }
  })

  it('never auto-flips an upside-down hull resting on dry ground and preserves #565 sub-mode breaches', () => {
    params.set(hoverMaglevFeel.def.id, hoverMaglevFeel.def.default)
    params.set(hoverStunts.def.id, 1)

    // Dry ground upside-down resting check (AGENTS.md no-reset principle).
    const hDry = harness()
    const vDry = new Hovercraft(hDry.game, hDry.terrain, new T.Vector3(0, 0.55, 0))
    vDry.isLocal = false
    vDry.body.setRotation(new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 0, 1), Math.PI), true)
    try {
      hDry.step(vDry, 120)
      expect(vDry.airTransitionBlend).toBe(0)
      expect(upOf(vDry)).toBeLessThan(-0.5)
      expect(finite(vDry)).toBe(true)
    } finally {
      vDry.dispose(); hDry.world.free()
    }

    // #565 sub-mode water breach keeps sub mode through a dry hop. Its rotation in the air now
    // comes from the air and the planes (#716, tests/vehicles2/hover-sub-grace-716.test.ts).
    params.set(hoverSubMode.def.id, 1)
    const hSea = harness()
    hSea.terrain.liquidKindAt = () => 'water'
    hSea.terrain.liquidHeightAt = () => 40
    const vSea = new Hovercraft(hSea.game, hSea.terrain, new T.Vector3(0, 42, 0))
    vSea.isLocal = false
    vSea.wingsOpen = true
    vSea.body.setRotation(new T.Quaternion().setFromAxisAngle(new T.Vector3(1, 0, 0), 0.12), true)
    vSea.body.setLinvel({ x: 0, y: 2, z: -14 }, true)
    vSea.body.setAngvel({ x: -0.3, y: 0, z: 0 }, true)
    try {
      hSea.step(vSea, 30)
      const w = vSea.body.angvel()
      expect([w.x, w.y, w.z].every(Number.isFinite)).toBe(true)
      expect(vSea.wingsOpen).toBe(true)
    } finally {
      vSea.dispose(); hSea.world.free()
    }

    // Underwater (non-sub) immersion sets liquidState.wasImmersed and disables air auto-leveling/air pitch-roll.
    const hSub = harness()
    hSub.terrain.liquidKindAt = () => 'water'
    hSub.terrain.liquidHeightAt = () => 30
    const vSub = new Hovercraft(hSub.game, hSub.terrain, new T.Vector3(0, 18, 0))
    vSub.isLocal = false
    vSub.body.setRotation(new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 0, 1), 0.7), true)
    vSub.body.setLinvel({ x: 0, y: -4, z: 0 }, true)
    vSub.input.y = 1
    vSub.input.x = 1
    try {
      // One step lets applyVehicleLiquid mark wasImmersed = true; compare body-frame pitch/roll rates with vs without stick.
      hSub.step(vSub, 2)
      expect((vSub as unknown as { liquidState: { wasImmersed: boolean } }).liquidState.wasImmersed).toBe(true)
      expect(vSub.airTransitionBlend).toBe(0)
      const beforeW = vSub.body.angvel()
      const qBefore = vSub.body.rotation()
      const pBefore = vSub.body.translation()
      const vBefore = vSub.body.linvel()
      const bodyPitchRoll = (w: { x: number; y: number; z: number }, q: { x: number; y: number; z: number; w: number }) => {
        const quat = new T.Quaternion(q.x, q.y, q.z, q.w)
        const right = new T.Vector3(1, 0, 0).applyQuaternion(quat)
        const fwd = new T.Vector3(0, 0, -1).applyQuaternion(quat)
        const wv = new T.Vector3(w.x, w.y, w.z)
        return { pitch: wv.dot(right), roll: wv.dot(fwd) }
      }
      hSub.step(vSub, 1)
      const prWithStick = bodyPitchRoll(vSub.body.angvel(), vSub.body.rotation())
      // Rewind to the same submerged pose with zero stick: pitch/roll air control and air auto-leveling must be zero.
      vSub.body.setTranslation(pBefore, true)
      vSub.body.setRotation(qBefore, true)
      vSub.body.setLinvel(vBefore, true)
      vSub.body.setAngvel(beforeW, true)
      vSub.input.y = 0
      vSub.input.x = 0
      hSub.step(vSub, 1)
      const prNoStick = bodyPitchRoll(vSub.body.angvel(), vSub.body.rotation())
      expect(vSub.airTransitionBlend).toBe(0)
      expect(Math.abs(prWithStick.pitch - prNoStick.pitch)).toBeLessThan(1e-3)
      expect(Math.abs(prWithStick.roll - prNoStick.roll)).toBeLessThan(1e-3)
      expect(finite(vSub)).toBe(true)
    } finally {
      vSub.dispose(); hSub.world.free()
    }
  })
})
