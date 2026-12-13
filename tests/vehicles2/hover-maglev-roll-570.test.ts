/**
 * Hovercraft Stage 3 maglev thruster roll, pitch and working-side pad glow invariants (#570, #565).
 *
 * What must stay true:
 *  - Steering leans the craft expressively into the turn via differential repulsor pads and
 *    off-CoM lateral carving/vectoring moments, lighting the outer working pads brighter.
 *  - Q/E side strafing rolls the craft into the side thrust with working-side pad asymmetry and
 *    zero unintended fore/aft drift.
 *  - Full-throttle launch visibly squats/lifts the nose while forward braking visibly dips it,
 *    and releasing inputs settles the hull cleanly level.
 *  - Rapid reversals, low-gravity Moon drives, and deep water/lava stays remain bounded, upright,
 *    and finite with zero resets (AGENTS.md).
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { initPhysics } from '../../src/core/physics'
import { Input } from '../../src/core/Input'
import { applyChannelDefaults, params } from '../../shared/params'
import { hoverStrafeThrust } from '../../shared/previewParams'
import { hoverLowGravityDrive } from '../../shared/hoverSubParams'
import { HOVER_BANK_MOST, Hovercraft, hoverMaglevFeel } from '../../src/vehicles/Hovercraft'
import { harness } from './harness'

beforeAll(initPhysics)
beforeEach(() => {
  params.set(hoverMaglevFeel.def.id, hoverMaglevFeel.def.betaDefault!)
})
afterEach(() => {
  applyChannelDefaults('production')
  for (const p of params.all()) params.set(p.def.id, p.def.default)
})

const q = new T.Quaternion()
const axis = (v: Hovercraft, x: number, y: number, z: number) =>
  new T.Vector3(x, y, z).applyQuaternion(q.copy(v.body.rotation()))
const upOf = (v: Hovercraft) => axis(v, 0, 1, 0).y
/** Degrees right side down (positive when banking into a right turn or right strafe). */
const leanRightDeg = (v: Hovercraft) =>
  -Math.asin(T.MathUtils.clamp(axis(v, 1, 0, 0).y, -1, 1)) * T.MathUtils.RAD2DEG
/** Degrees nose up (positive = nose lifted / rear squat). */
const pitchUpDeg = (v: Hovercraft) =>
  Math.asin(T.MathUtils.clamp(axis(v, 0, 0, -1).y, -1, 1)) * T.MathUtils.RAD2DEG
const finite = (v: Hovercraft) => {
  const p = v.body.translation(), w = v.body.angvel(), l = v.body.linvel()
  return [p.x, p.y, p.z, w.x, w.y, w.z, l.x, l.y, l.z].every(Number.isFinite)
}

describe('Hovercraft Stage 3 maglev thruster roll & pitch (#570)', () => {
  it('defaults off in production and on in beta, leaning harder in brake-turns than plain turns with bounded reversals', () => {
    expect(hoverMaglevFeel.def.default).toBe(0)
    expect(hoverMaglevFeel.def.betaDefault).toBe(1)

    const runTurn = (brakes: boolean) => {
      const h = harness()
      const v = new Hovercraft(h.game, h.terrain, new T.Vector3(0, 2, 0))
      v.isLocal = false
      try {
        h.step(v, 150)
        v.body.setLinvel({ x: 0, y: 0, z: -12 }, true)
        v.input.y = 0.5
        h.step(v, 40)
        v.input.x = 1
        v.input.brakes = brakes
        let sum = 0, n = 0, least = 1
        for (let i = 0; i < 150; i++) {
          h.step(v)
          least = Math.min(least, upOf(v))
          if (i >= 75) { sum += leanRightDeg(v); n++ }
        }
        return { lean: sum / n, least, ok: finite(v) }
      } finally { v.dispose(); h.world.free() }
    }

    const plain = runTurn(false)
    const hard = runTurn(true)
    expect(plain.ok).toBe(true); expect(hard.ok).toBe(true)
    expect(plain.lean).toBeGreaterThan(5)
    expect(hard.lean).toBeGreaterThan(plain.lean * 1.3)
    expect(hard.lean).toBeLessThan(HOVER_BANK_MOST + 6)
    expect(hard.least).toBeGreaterThan(0.75)

    // Rapid reversals at maximum bank settings stay bounded and settle cleanly level.
    params.set('hover.turnBank', 25)
    params.set('hover.brakeTurnBank', 25)
    const h = harness()
    const v = new Hovercraft(h.game, h.terrain, new T.Vector3(0, 2, 0))
    v.isLocal = false
    try {
      h.step(v, 150)
      v.body.setLinvel({ x: 0, y: 0, z: -12 }, true)
      v.input.y = 0.5
      v.input.brakes = true
      let least = 1
      for (let i = 0; i < 480; i++) {
        v.input.x = Math.floor(i / (i < 240 ? 20 : 10)) % 2 ? -1 : 1
        h.step(v)
        least = Math.min(least, upOf(v))
        expect(finite(v)).toBe(true)
      }
      expect(least).toBeGreaterThan(0.7)
      v.input.x = 0; v.input.y = 0; v.input.brakes = false
      h.step(v, 240)
      expect(Math.abs(leanRightDeg(v))).toBeLessThan(3)
      expect(upOf(v)).toBeGreaterThan(0.97)
    } finally { v.dispose(); h.world.free() }
  })

  it('rolls expressively into steering with symmetric working-side padPush glow asymmetry', () => {
    const runSteer = (steer: -1 | 1) => {
      const h = harness()
      const v = new Hovercraft(h.game, h.terrain, new T.Vector3(0, 2, 0))
      v.isLocal = false
      try {
        expect(hoverMaglevFeel.value).toBeGreaterThan(0)
        h.step(v, 150)
        v.body.setLinvel({ x: 0, y: 0, z: -14 }, true)
        v.input.y = 0.6
        v.input.x = steer
        let peakBank = 0, sumLean = 0, n = 0, leastUp = 1
        let leftPushSum = 0, rightPushSum = 0
        const padPush = (v as unknown as { padPush: number[] }).padPush
        for (let i = 0; i < 120; i++) {
          h.step(v)
          v.update(1 / 60, 1)
          const lean = leanRightDeg(v)
          peakBank = Math.max(peakBank, Math.abs(lean))
          leastUp = Math.min(leastUp, upOf(v))
          if (i >= 40) {
            sumLean += lean
            // Pads 1 & 3 are left (x < 0); pads 0 & 2 are right (x > 0).
            leftPushSum += padPush[1] + padPush[3]
            rightPushSum += padPush[0] + padPush[2]
            n++
          }
        }
        return { lean: sumLean / n, peakBank, leastUp, pushDelta: rightPushSum - leftPushSum, ok: finite(v) }
      } finally { v.dispose(); h.world.free() }
    }

    const right = runSteer(1)
    const left = runSteer(-1)
    expect(right.ok).toBe(true); expect(left.ok).toBe(true)
    expect(right.lean).toBeGreaterThan(6)
    expect(left.lean).toBeLessThan(-6)
    expect(right.peakBank).toBeLessThan(HOVER_BANK_MOST + 6)
    expect(right.leastUp).toBeGreaterThan(0.8)
    expect(left.leastUp).toBeGreaterThan(0.8)
    // Compressed banked-side pads visibly flare brighter, mirroring cleanly between right and left turns.
    expect(Math.abs(right.pushDelta)).toBeGreaterThan(10)
    expect(Math.sign(right.pushDelta)).toBe(-Math.sign(left.pushDelta))
  })

  it('rolls into Q/E side strafe with working-side pad asymmetry and zero fore/aft drift', () => {
    const runStrafe = (code: 'KeyQ' | 'KeyE') => {
      const h = harness()
      const target = new EventTarget()
      const input = new Input(target as Window)
      const camera = new T.PerspectiveCamera()
      Object.assign(h.game, { input, camera })
      const v = new Hovercraft(h.game, h.terrain, new T.Vector3(0, 2, 0))
      try {
        hoverStrafeThrust.value = hoverStrafeThrust.def.betaDefault!
        input.hoverStrafeEnabled = true
        for (let i = 0; i < 90; i++) { input.poll(); h.step(v) }
        target.dispatchEvent(Object.assign(new Event('keydown'), { code }))
        let sumLean = 0, n = 0, leastUp = 1
        let leftPush = 0, rightPush = 0
        const padPush = (v as unknown as { padPush: number[] }).padPush
        for (let i = 0; i < 80; i++) {
          input.poll(); h.step(v); v.update(1 / 60, 1)
          leastUp = Math.min(leastUp, upOf(v))
          if (i >= 20) {
            sumLean += leanRightDeg(v)
            leftPush += padPush[1] + padPush[3]
            rightPush += padPush[0] + padPush[2]
            n++
          }
        }
        const lv = v.body.linvel()
        return { lean: sumLean / n, leastUp, vx: lv.x, vz: lv.z, leftPush, rightPush, ok: finite(v) }
      } finally { v.dispose(); h.world.free() }
    }

    const right = runStrafe('KeyE')
    const left = runStrafe('KeyQ')
    expect(right.ok).toBe(true); expect(left.ok).toBe(true)
    expect(right.lean).toBeGreaterThan(4)
    expect(left.lean).toBeLessThan(-4)
    expect(right.leftPush).toBeGreaterThan(right.rightPush)
    expect(left.rightPush).toBeGreaterThan(left.leftPush)
    expect(right.vx).toBeGreaterThan(2); expect(left.vx).toBeLessThan(-2)
    expect(Math.abs(right.vz)).toBeLessThan(0.25)
    expect(Math.abs(left.vz)).toBeLessThan(0.25)
    expect(right.leastUp).toBeGreaterThan(0.85)
    expect(left.leastUp).toBeGreaterThan(0.85)
  })

  it('visibly squats nose-up on full-throttle launch, dips nose-down under braking, and settles level', () => {
    const h = harness()
    const v = new Hovercraft(h.game, h.terrain, new T.Vector3(0, 2, 0))
    v.isLocal = false
    try {
      h.step(v, 150)
      // Full-throttle launch squat
      v.input.y = 1
      let maxLaunchPitch = -Infinity
      for (let i = 0; i < 90; i++) {
        h.step(v)
        maxLaunchPitch = Math.max(maxLaunchPitch, pitchUpDeg(v))
      }
      expect(maxLaunchPitch).toBeGreaterThan(2.5)
      expect(upOf(v)).toBeGreaterThan(0.9)

      // Hard forward braking dive
      v.body.setLinvel({ x: 0, y: 0, z: -18 }, true)
      v.input.y = 0
      v.input.brakes = true
      let minBrakePitch = Infinity
      for (let i = 0; i < 60; i++) {
        h.step(v)
        minBrakePitch = Math.min(minBrakePitch, pitchUpDeg(v))
      }
      expect(minBrakePitch).toBeLessThan(-1.5)
      expect(maxLaunchPitch - minBrakePitch).toBeGreaterThan(5)

      // Release and verify level settle
      v.input.brakes = false
      h.step(v, 180)
      expect(Math.abs(pitchUpDeg(v))).toBeLessThan(2.5)
      expect(Math.abs(leanRightDeg(v))).toBeLessThan(2.5)
      expect(upOf(v)).toBeGreaterThan(0.98)
      expect(finite(v)).toBe(true)
    } finally { v.dispose(); h.world.free() }
  })

  it('stays bounded, upright and finite across Moon gravity and deep water/lava with zero resets', () => {
    // Low-gravity Moon turn + launch
    params.set(hoverLowGravityDrive.def.id, hoverLowGravityDrive.def.betaDefault!)
    const hMoon = harness(1.62)
    const vMoon = new Hovercraft(hMoon.game, hMoon.terrain, new T.Vector3(0, 2, 0))
    vMoon.isLocal = false
    try {
      hMoon.step(vMoon, 150)
      vMoon.input.y = 1
      vMoon.input.x = 1
      let leastMoon = 1
      for (let i = 0; i < 240; i++) {
        hMoon.step(vMoon)
        leastMoon = Math.min(leastMoon, upOf(vMoon))
        expect(finite(vMoon)).toBe(true)
      }
      expect(leastMoon).toBeGreaterThan(0.7)
    } finally { vMoon.dispose(); hMoon.world.free() }

    // Deep water and lava turning + thrust: no resets, stays upright and finite
    for (const liquidKind of ['water', 'lava'] as const) {
      const hLiq = harness(9.81, false)
      hLiq.terrain.heightAt = () => -25
      hLiq.terrain.liquidHeightAt = () => 5
      hLiq.terrain.liquidKindAt = () => liquidKind
      const vLiq = new Hovercraft(hLiq.game, hLiq.terrain, new T.Vector3(0, 7, 0))
      vLiq.isLocal = false
      try {
        hLiq.step(vLiq, 120)
        vLiq.input.y = 0.8
        vLiq.input.x = 1
        let leastLiq = 1
        for (let i = 0; i < 240; i++) {
          hLiq.step(vLiq)
          leastLiq = Math.min(leastLiq, upOf(vLiq))
          expect(vLiq.body.translation().y).toBeGreaterThan(4.5)
          expect(finite(vLiq)).toBe(true)
        }
        expect(leastLiq).toBeGreaterThan(0.75)
      } finally { vLiq.dispose(); hLiq.world.free() }
    }
  })
})
