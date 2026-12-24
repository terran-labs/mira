/**
 * Buggy winged stall nose-down pitch recovery invariants (#687):
 *
 * Bugs these catch:
 * 1. A stalling winged Buggy (near-zero speed, pitched nose-high, or vertical mush/pancake drop
 *    where |vy| > 4 m/s previously bypassed the old locVelSq <= 16 branch) failing to pitch
 *    smoothly and aggressively nose-down under pure physics torque to recover flying speed.
 * 2. Instant orientation snaps, porpoising/over-flipping past vertical, or non-finite states
 *    during stall recovery.
 * 3. Normal locked-in fast gliding flight or retracted-wing jumps being perturbed by stall torque.
 * 4. Vacuum (Moon, atmosphere = 0) or grounded wing deployment receiving phantom stall torque.
 */
import * as THREE from 'three/webgpu'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { FIXED_DT, initPhysics } from '../../src/core/physics'
import { buggyStallPitch } from '../../src/vehicles/buggyParams'
import { BUGGY_STALL_TUNE, MiraBuggy, buggyWingStallRecovery } from '../../src/vehicles/MiraBuggy'
import { worldAtmosphere } from '../../src/world/terrain/settings'
import { harness } from './harness'

beforeAll(initPhysics)
afterEach(() => {
  for (const p of params.all()) params.set(p.def.id, p.def.default)
})

function noseWorld(b: MiraBuggy): THREE.Vector3 {
  const r = b.body.rotation()
  return new THREE.Vector3(0, 0, -1).applyQuaternion(new THREE.Quaternion(r.x, r.y, r.z, r.w))
}

function upWorld(b: MiraBuggy): THREE.Vector3 {
  const r = b.body.rotation()
  return new THREE.Vector3(0, 1, 0).applyQuaternion(new THREE.Quaternion(r.x, r.y, r.z, r.w))
}

function forwardSpeed(b: MiraBuggy): number {
  const f = noseWorld(b)
  const v = b.body.linvel()
  return f.x * v.x + f.y * v.y + f.z * v.z
}

function totalSpeed(b: MiraBuggy): number {
  const v = b.body.linvel()
  return Math.hypot(v.x, v.y, v.z)
}

function assertFiniteBody(b: MiraBuggy): void {
  const p = b.body.translation(), r = b.body.rotation(), v = b.body.linvel(), w = b.body.angvel()
  for (const n of [p.x, p.y, p.z, r.x, r.y, r.z, r.w, v.x, v.y, v.z, w.x, w.y, w.z]) {
    expect(Number.isFinite(n)).toBe(true)
  }
}

function spawnWinged(h: ReturnType<typeof harness>, y: number, vel: [number, number, number], pitchDeg = 0): MiraBuggy {
  const b = new MiraBuggy(h.game, h.terrain, new THREE.Vector3(0, y, 0), 0)
  b.isLocal = false
  b.input.special = true
  b.wingState = 1
  b.areWingsOpen = true
  if (pitchDeg !== 0) {
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), pitchDeg * Math.PI / 180)
    b.body.setRotation(q, true)
  }
  b.body.setLinvel({ x: vel[0], y: vel[1], z: vel[2] }, true)
  b.body.setAngvel({ x: 0, y: 0, z: 0 }, true)
  return b
}

describe('buggyWingStallRecovery pure aerodynamic contract (#687)', () => {
  it('stays strictly zero at or above recoverSpeed, in vacuum, with folded wings, or on non-finite input', () => {
    expect(buggyWingStallRecovery(BUGGY_STALL_TUNE.recoverSpeed, 0, 1, 0, 1, 1, 1)).toEqual({ stall: 0, pitchAlpha: 0 })
    expect(buggyWingStallRecovery(30, 0.4, 1, 0, 1, 1, 1)).toEqual({ stall: 0, pitchAlpha: 0 })
    expect(buggyWingStallRecovery(0, 0, 1, 0, 0, 1, 1)).toEqual({ stall: 0, pitchAlpha: 0 })
    expect(buggyWingStallRecovery(0, 0, 1, 0, 1, 0, 1)).toEqual({ stall: 0, pitchAlpha: 0 })
    expect(buggyWingStallRecovery(0, 0, 1, 0, 1, 1, 0)).toEqual({ stall: 0, pitchAlpha: 0 })
    expect(buggyWingStallRecovery(Number.NaN, 0, 1, 0, 1, 1, 1)).toEqual({ stall: 0, pitchAlpha: 0 })
  })

  it('ramps smoothly from recoverSpeed to fullSpeed, brakes at targetPitchRad without pulling up, and keeps world-down sign inverted', () => {
    const mid = buggyWingStallRecovery(10, 0, 1, 0, 1, 1, 1)
    const deep = buggyWingStallRecovery(2, 0, 1, 0, 1, 1, 1)
    const noseHigh = buggyWingStallRecovery(2, Math.sin(35 * Math.PI / 180), 1, 0, 1, 1, 1)
    expect(mid.stall).toBeGreaterThan(0)
    expect(mid.stall).toBeLessThan(1)
    expect(deep.stall).toBe(1)
    expect(mid.pitchAlpha).toBeGreaterThan(0)
    expect(deep.pitchAlpha).toBeGreaterThan(mid.pitchAlpha)
    expect(noseHigh.pitchAlpha).toBeGreaterThan(deep.pitchAlpha)
    expect(noseHigh.pitchAlpha).toBeLessThanOrEqual(BUGGY_STALL_TUNE.maxDownAlpha)

    // At target dive angle with zero rate: zero torque; with excess downward rate: arresting damper only.
    const atTargetQuiet = buggyWingStallRecovery(2, Math.sin(BUGGY_STALL_TUNE.targetPitchRad), 1, 0, 1, 1, 1)
    expect(atTargetQuiet.pitchAlpha).toBeCloseTo(0, 6)
    const atTargetFast = buggyWingStallRecovery(2, Math.sin(BUGGY_STALL_TUNE.targetPitchRad), 1, 2.0, 1, 1, 1)
    expect(atTargetFast.pitchAlpha).toBeLessThan(0)
    const steeperDive = buggyWingStallRecovery(2, Math.sin(-1.1), 1, 0, 1, 1, 1)
    expect(steeperDive.pitchAlpha).toBe(0)

    // Inverted stall flips body-local pitch torque sign so the nose still pitches world-down.
    const inverted = buggyWingStallRecovery(2, 0, -1, 0, 1, 1, 1)
    expect(inverted.pitchAlpha).toBeCloseTo(-deep.pitchAlpha, 6)
    // Knife-edge roll tapers smoothly to zero (no sideways flat-spin torque).
    const knife = buggyWingStallRecovery(2, 0, 0, 0, 1, 1, 1)
    expect(knife.pitchAlpha).toBe(0)
  })
})

describe('MiraBuggy winged stall recovery physics (#687)', () => {
  it('smoothly and aggressively pitches nose-down from a near-zero stall, gains speed, and resumes locked-in glide', () => {
    const h = harness()
    const b = spawnWinged(h, 240, [0, 0, -1.5], 0)
    try {
      // Single tick must be smooth physics integration, never an instant angle snap.
      h.step(b, 1)
      expect(Math.abs(noseWorld(b).y)).toBeLessThan(0.05)

      // Within 0.8 s the nose pitches decisively down into the recovery dive without flipping onto its back.
      let minUp = 1
      let minNoseY = 1
      for (let i = 0; i < Math.round(0.8 / FIXED_DT); i++) {
        h.step(b, 1)
        assertFiniteBody(b)
        minUp = Math.min(minUp, upWorld(b).y)
        minNoseY = Math.min(minNoseY, noseWorld(b).y)
      }
      expect(noseWorld(b).y).toBeLessThan(-0.45)
      expect(minUp).toBeGreaterThan(0.35)
      // Must not over-flip nose-past-vertical.
      expect(minNoseY).toBeGreaterThan(-0.96)

      // Over the next 2.2 s, gravity accelerates the buggy past recoverSpeed and locks velocity to the nose.
      for (let i = 0; i < Math.round(2.2 / FIXED_DT); i++) {
        h.step(b, 1)
        assertFiniteBody(b)
      }
      const sp = totalSpeed(b)
      const vFwd = forwardSpeed(b)
      expect(vFwd).toBeGreaterThan(BUGGY_STALL_TUNE.recoverSpeed)
      expect(vFwd / sp).toBeGreaterThan(0.92)
      expect(upWorld(b).y).toBeGreaterThan(0.35)
    } finally {
      b.dispose()
      h.world.free()
    }
  })

  it('recovers smoothly from a steep nose-high stall (+35 deg) and a vertical pancake mush (vy = -12 m/s, vFwd = 0)', () => {
    for (const scenario of [
      { name: 'nose-high stall', vel: [0, 1.5, -3] as [number, number, number], pitchDeg: 35 },
      { name: 'vertical pancake drop', vel: [0, -12, 0] as [number, number, number], pitchDeg: 0 },
    ]) {
      const h = harness()
      const b = spawnWinged(h, 280, scenario.vel, scenario.pitchDeg)
      try {
        let minUp = 1
        for (let i = 0; i < Math.round(2.8 / FIXED_DT); i++) {
          h.step(b, 1)
          assertFiniteBody(b)
          minUp = Math.min(minUp, upWorld(b).y)
        }
        const sp = totalSpeed(b)
        const vFwd = forwardSpeed(b)
        expect(noseWorld(b).y, scenario.name).toBeLessThan(-0.35)
        expect(vFwd, scenario.name).toBeGreaterThan(BUGGY_STALL_TUNE.recoverSpeed)
        expect(vFwd / sp, scenario.name).toBeGreaterThan(0.9)
        expect(minUp, scenario.name).toBeGreaterThan(0.3)
      } finally {
        b.dispose()
        h.world.free()
      }
    }
  })

  it('leaves normal locked-in fast glide and retracted-wing jumps bit-for-bit unaffected', () => {
    const runFastGlide = (stallPitch: number) => {
      params.set(buggyStallPitch.def.id, stallPitch)
      const h = harness()
      const b = spawnWinged(h, 160, [0, 0, -35], 0)
      try {
        h.step(b, Math.round(1.5 / FIXED_DT))
        const p = b.body.translation(), r = b.body.rotation(), v = b.body.linvel()
        return {
          pos: [p.x, p.y, p.z],
          rot: [r.x, r.y, r.z, r.w],
          vel: [v.x, v.y, v.z],
          noseY: noseWorld(b).y,
        }
      } finally {
        b.dispose()
        h.world.free()
      }
    }
    const off = runFastGlide(0)
    const on = runFastGlide(1)
    expect(on.pos).toEqual(off.pos)
    expect(on.rot).toEqual(off.rot)
    expect(on.vel).toEqual(off.vel)
    expect(Math.abs(on.noseY)).toBeLessThan(0.1)

    const runRetractedJump = (stallPitch: number) => {
      params.set(buggyStallPitch.def.id, stallPitch)
      const h = harness()
      const b = new MiraBuggy(h.game, h.terrain, new THREE.Vector3(0, 80, 0), 0)
      b.isLocal = false
      b.body.setLinvel({ x: 0, y: 4, z: -3 }, true)
      try {
        h.step(b, Math.round(1.0 / FIXED_DT))
        const p = b.body.translation(), r = b.body.rotation()
        return { pos: [p.x, p.y, p.z], rot: [r.x, r.y, r.z, r.w] }
      } finally {
        b.dispose()
        h.world.free()
      }
    }
    expect(runRetractedJump(1)).toEqual(runRetractedJump(0))
  })

  it('applies zero stall pitch torque in vacuum (Moon) and while parked on the ground with wings open', () => {
    // Vacuum: pure ballistic fall, zero nose-down rotation.
    params.set(worldAtmosphere.def.id, 0)
    const hAirless = harness()
    const bAirless = spawnWinged(hAirless, 120, [0, 0, -1], 0)
    try {
      hAirless.step(bAirless, Math.round(0.8 / FIXED_DT))
      expect(Math.abs(noseWorld(bAirless).y)).toBeLessThan(0.01)
    } finally {
      bAirless.dispose()
      hAirless.world.free()
    }

    // Parked on ground with Space held: stays level on all 4 wheels without slamming nose down.
    params.set(worldAtmosphere.def.id, 1)
    const hGround = harness()
    const bGround = new MiraBuggy(hGround.game, hGround.terrain, new THREE.Vector3(0, 1.5, 0), 0)
    bGround.isLocal = false
    try {
      hGround.step(bGround, Math.round(1.5 / FIXED_DT))
      bGround.input.special = true
      hGround.step(bGround, Math.round(0.8 / FIXED_DT))
      expect(bGround.wheelsGrounded).toBe(4)
      expect(upWorld(bGround).y).toBeGreaterThan(0.98)
    } finally {
      bGround.dispose()
      hGround.world.free()
    }
  })
})
