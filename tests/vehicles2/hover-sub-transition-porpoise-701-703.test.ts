/**
 * Hovercraft hover-to-sub transition drama & waves (#701) and sub-mode breach
 * forward porpoising restoration (#703).
 *
 * What must stay true:
 *  1. Breaching out of water at speed in sub mode (whether holding E or releasing E at the
 *     surface) imparts natural forward (nose-down) pitch angular momentum as the bow clears
 *     before the stern, carries that rotation through the airborne arc with zero artificial
 *     air torque (#565), and re-enters nose-first (#703).
 *  2. Fully submerged W/S cruise and stationary E/Q heave stay level (#676), untouched by the
 *     surface-crossing breach gate.
 *  3. Switching hover to sub while hovering over water executes a slower, staged cushion-vent
 *     and bow-first plunge synchronized with `hover.subMorphTime`, yielding immediately to
 *     abort/surface input and leaving underwater starts untouched (#701).
 *  4. The transition reports a generic `LiquidTransitionFx` signal (zero `v.kind` branching,
 *     #498) that drives multi-stage plunge splash bursts, radial vent spray, foam rings, and
 *     concentric wave impulses through `SpraySim` and `vehicleRipples`.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { FIXED_DT, initPhysics } from '../../src/core/physics'
import { params } from '../../shared/params'
import { hoverSubMode, hoverSubMorphTime } from '../../shared/previewParams'
import { Hovercraft } from '../../src/vehicles/Hovercraft'
import type { LiquidTransitionFx } from '../../src/vehicles/Vehicle'
import { SpraySim, sprayCapacity, type WakeShape } from '../../src/world/water/spraySim'
import { vehicleRipples } from '../../src/world/water/spray'
import type { Ripples } from '../../src/world/water/ripples'
import { harness } from './harness'

beforeAll(initPhysics)
afterEach(() => {
  for (const p of params.all()) params.set(p.def.id, p.def.default)
})

const qScratch = new T.Quaternion()
const axisOf = (v: Hovercraft, x: number, y: number, z: number) =>
  new T.Vector3(x, y, z).applyQuaternion(qScratch.copy(v.body.rotation()))
/** Degrees nose up (positive = nose lifted, negative = nose pitched forward/down). */
const pitchUpDeg = (v: Hovercraft) =>
  Math.asin(T.MathUtils.clamp(axisOf(v, 0, 0, -1).y, -1, 1)) * T.MathUtils.RAD2DEG
/** Pitch rate about craft right axis (rad/s; negative = forward nose-down porpoising). */
const pitchRateOf = (v: Hovercraft) => axisOf(v, 1, 0, 0).dot(v.body.angvel())
const finite = (v: Hovercraft) => {
  const p = v.body.translation(), w = v.body.angvel(), l = v.body.linvel()
  return [p.x, p.y, p.z, w.x, w.y, w.z, l.x, l.y, l.z].every(Number.isFinite)
}

function waterScene(surface: number, startY: number) {
  params.set(hoverSubMode.def.id, 1)
  const h = harness(9.81, false)
  h.terrain.heightAt = () => surface - 60
  h.terrain.liquidKindAt = () => 'water'
  h.terrain.liquidHeightAt = () => surface
  const v = new Hovercraft(h.game, h.terrain, new T.Vector3(0, startY, 0))
  v.isLocal = false
  return { ...h, v, dispose() { v.dispose(); h.world.free() } }
}

describe('Hovercraft sub-mode breach forward porpoising (#703)', () => {
  it.each([
    ['holding E through breach', true],
    ['releasing E at surface', false],
  ] as const)('porpoises forward through the air and re-enters nose-down (%s)', (_label, holdTrim) => {
    const surface = 40
    const h = waterScene(surface, surface - 6)
    try {
      h.v.wingsOpen = true
      h.v.body.setLinvel({ x: 0, y: 0, z: -22 }, true)
      h.v.input.y = 1
      h.v.input.z = 1

      let breached = false
      let liftoffPitchDeg = NaN
      let liftoffPitchRate = NaN
      let maxAirY = -Infinity
      let dryAirTicks = 0
      let maxAbsAirTorqueX = 0
      let reentryPitchDeg = NaN

      for (let i = 0; i < 360; i++) {
        const yBefore = h.v.body.translation().y
        if (!holdTrim && yBefore > surface - 0.8) h.v.input.z = 0
        h.step(h.v)
        expect(finite(h.v)).toBe(true)

        const y = h.v.body.translation().y
        const vy = h.v.body.linvel().y
        const pitch = pitchUpDeg(h.v)
        const rate = pitchRateOf(h.v)

        if (!breached && y > surface + 1.1 && vy > 0) {
          breached = true
          liftoffPitchDeg = pitch
          liftoffPitchRate = rate
        }
        if (breached) {
          if (y > maxAirY) maxAirY = y
          const hullHalfVertical = 2.1 * Math.abs(axisOf(h.v, 0, 0, -1).y) + 0.65
          if (y - hullHalfVertical > surface) {
            dryAirTicks++
            maxAbsAirTorqueX = Math.max(maxAbsAirTorqueX, Math.abs(h.v.body.userTorque().x))
          }
          if (y <= surface + 0.15 && vy < -1) {
            reentryPitchDeg = pitch
            break
          }
        }
      }

      expect(breached).toBe(true)
      expect(maxAirY).toBeGreaterThan(surface + 2.0)
      expect(dryAirTicks).toBeGreaterThan(10)
      // #565 invariant: pure angular momentum in dry air (zero artificial air torque).
      expect(maxAbsAirTorqueX).toBe(0)
      // #703 porpoising invariant: leaves water carrying forward nose-down angular velocity,
      // pitches nose-forward cleanly over the airborne arc, and re-enters nose-first.
      expect(liftoffPitchRate).toBeLessThan(-0.15)
      expect(Number.isFinite(reentryPitchDeg)).toBe(true)
      expect(liftoffPitchDeg - reentryPitchDeg).toBeGreaterThan(18)
      expect(reentryPitchDeg).toBeLessThan(-5)
      expect(h.v.wingsOpen).toBe(true)
    } finally { h.dispose() }
  })

  it('preserves #676 deep-submerged level W/S cruise and stationary E/Q pure vertical heave', () => {
    const h = waterScene(40, 20)
    try {
      h.v.wingsOpen = true
      h.step(h.v, 5)
      const startY = h.v.body.translation().y
      h.v.input.y = 1
      let maxPitch = 0
      for (let i = 0; i < 120; i++) {
        h.step(h.v)
        maxPitch = Math.max(maxPitch, Math.abs(pitchUpDeg(h.v)))
      }
      expect(maxPitch).toBeLessThan(3.5)
      expect(Math.abs(h.v.body.translation().y - startY)).toBeLessThan(1.0)

      // Stationary E climb: vertical rise with near-zero pitch.
      h.v.input.y = 0
      h.v.body.setLinvel({ x: 0, y: 0, z: 0 }, true)
      h.v.body.setAngvel({ x: 0, y: 0, z: 0 }, true)
      const beforeHeaveY = h.v.body.translation().y
      h.v.input.z = 1
      let maxHeavePitch = 0
      for (let i = 0; i < 60; i++) {
        h.step(h.v)
        maxHeavePitch = Math.max(maxHeavePitch, Math.abs(pitchUpDeg(h.v)))
      }
      expect(h.v.body.translation().y - beforeHeaveY).toBeGreaterThan(2)
      expect(maxHeavePitch).toBeLessThan(2.5)
    } finally { h.dispose() }
  })
})

describe('Hovercraft slower dramatic hover-to-sub transition and generic waves/splashes (#701)', () => {
  it('uses a slower default transition duration (>= 2.0 s) and stages cushion vent before bow-first plunge', () => {
    expect(hoverSubMorphTime.def.default).toBeGreaterThanOrEqual(2.0)

    const surface = 12
    const h = waterScene(surface, surface + 1.4)
    try {
      // Settle cleanly on the hover cushion over water before triggering dive.
      h.step(h.v, 90)
      expect(h.v.wingsOpen).toBe(false)
      expect(h.v.body.translation().y).toBeGreaterThan(surface + 0.3)

      // Press Space to enter sub mode from hover.
      h.v.input.special = true
      h.step(h.v)
      expect(h.v.wingsOpen).toBe(true)
      expect(h.v.subTransitionActive).toBe(true)

      const fx: LiquidTransitionFx = { vent: 0, plunge: 0, seq: 0 }
      let peakVent = 0
      let peakPlunge = 0
      let minNosePitch = 0
      let padsStillBleedingAt400ms = false
      let depthAt300ms = NaN

      const totalTicks = Math.ceil((hoverSubMorphTime.value + 0.25) / FIXED_DT)
      for (let i = 1; i <= totalTicks; i++) {
        h.step(h.v)
        expect(finite(h.v)).toBe(true)
        const t = i * FIXED_DT
        if (h.v.liquidTransitionFx(fx)) {
          peakVent = Math.max(peakVent, fx.vent)
          peakPlunge = Math.max(peakPlunge, fx.plunge)
        }
        minNosePitch = Math.min(minNosePitch, pitchUpDeg(h.v))
        if (i === 18) depthAt300ms = surface - h.v.body.translation().y
        if (i === 24 && h.v.padForces.some(f => f > 0)) padsStillBleedingAt400ms = true
        if (t > hoverSubMorphTime.value + 0.15) break
      }

      // Slower & staged: pads bleed over the first ~0.4+ s instead of snapping to 0 on frame 1,
      // craft has not dropped deep underwater at 0.3 s, and nose dips bow-first into the waves.
      expect(padsStillBleedingAt400ms).toBe(true)
      expect(depthAt300ms).toBeLessThan(0.5)
      expect(minNosePitch).toBeLessThan(-2.5)
      // Completes into full submersion cleanly with pads off.
      expect(h.v.subTransitionActive).toBe(false)
      expect(h.v.body.translation().y).toBeLessThan(surface - 0.8)
      expect(h.v.padForces.every(f => f === 0)).toBe(true)
      // Generic transition FX envelope fires both Stage 1 vent and Stage 2 plunge surges.
      expect(peakVent).toBeGreaterThan(0.5)
      expect(peakPlunge).toBeGreaterThan(0.4)
      expect(fx.seq).toBeGreaterThanOrEqual(1)
    } finally { h.dispose() }
  })

  it('cancels cleanly when exiting sub mode mid-transition and skips surface plunge when already submerged', () => {
    const surface = 12
    const hHover = waterScene(surface, surface + 1.4)
    try {
      hHover.step(hHover.v, 60)
      hHover.v.input.special = true
      hHover.step(hHover.v, 10)
      expect(hHover.v.subTransitionActive).toBe(true)
      hHover.v.input.special = false
      hHover.step(hHover.v)
      expect(hHover.v.wingsOpen).toBe(false)
      expect(hHover.v.subTransitionActive).toBe(false)
      const fx: LiquidTransitionFx = { vent: 0, plunge: 0, seq: 0 }
      expect(hHover.v.liquidTransitionFx(fx)).toBe(false)
    } finally { hHover.dispose() }

    // Already deeply submerged: pressing Space enters sub immediately without surface cushion bleed.
    const hDeep = waterScene(surface, surface - 3)
    try {
      hDeep.step(hDeep.v)
      hDeep.v.input.special = true
      hDeep.step(hDeep.v)
      expect(hDeep.v.wingsOpen).toBe(true)
      expect(hDeep.v.subTransitionActive).toBe(false)
      expect(hDeep.v.padForces.every(f => f === 0)).toBe(true)
    } finally { hDeep.dispose() }
  })

  it('produces richer multi-stage waves, foam rings and splashes through generic SpraySim and vehicleRipples', () => {
    const surface = 12
    const runDiveFx = (withTransition: boolean) => {
      const h = waterScene(surface, surface + 1.4)
      const sim = new SpraySim(sprayCapacity(2), { liquidHeightAt: () => surface }, 'water')
      let rippleDisturbEnergy = 0
      let rippleSplashes = 0
      const fakeRipples = {
        disturb(_x: number, _z: number, _r: number, s: number) { rippleDisturbEnergy += Math.abs(s) },
        splash(_x: number, _z: number, _r: number, s: number) { rippleSplashes++; rippleDisturbEnergy += Math.abs(s) },
      } as unknown as Ripples
      const pos = new T.Vector3()
      const vel = new T.Vector3()
      const fx: LiquidTransitionFx = { vent: 0, plunge: 0, seq: 0 }
      let peakDroplets = 0
      let peakRings = 0
      try {
        h.step(h.v, 90)
        h.v.input.special = true
        const steps = Math.ceil(hoverSubMorphTime.value / FIXED_DT)
        for (let i = 0; i < steps; i++) {
          h.step(h.v)
          sim.step(FIXED_DT)
          const p = h.v.body.translation(), l = h.v.body.linvel()
          pos.set(p.x, surface, p.z)
          vel.set(l.x, l.y, l.z)
          const activeFx = withTransition && h.v.liquidTransitionFx(fx)
          const sub = T.MathUtils.clamp((surface - (p.y - 0.5)) / 1.0, 0, 1)
          const shape: WakeShape = {
            ball: 0,
            air: 'cushion',
            near: Math.max(0, 1 - Math.max(0, p.y - 0.4 - surface) / 6),
            beam: 1.6,
            mass: h.v.mass,
            under: surface - (p.y + 0.5),
            height: 1.0,
            transitionVent: activeFx ? fx.vent : 0,
            transitionPlunge: activeFx ? fx.plunge : 0,
            transitionSeq: activeFx ? fx.seq : 0,
          }
          const transBefore = sim.transitionBursts
          const entering = sim.vehicle('craft', pos.x, pos.y, pos.z, vel.x, vel.y, vel.z, sub, FIXED_DT, 1, shape)
          vehicleRipples(fakeRipples, pos, vel, sub, FIXED_DT, shape, entering ? sim.lastSplash : -1, false, sim.transitionBursts > transBefore)
          if (sim.dropletCount > peakDroplets) peakDroplets = sim.dropletCount
          if (sim.ringCount > peakRings) peakRings = sim.ringCount
        }
        // Verify every droplet coordinate and velocity stays finite.
        for (let i = 0; i < sim.dropletCount * 13; i++) expect(Number.isFinite(sim.droplets[i])).toBe(true)
        return { peakDroplets, peakRings, transitionBursts: sim.transitionBursts, rippleDisturbEnergy, rippleSplashes }
      } finally { h.dispose() }
    }

    const withFx = runDiveFx(true)
    const passive = runDiveFx(false)
    expect(withFx.transitionBursts).toBeGreaterThanOrEqual(2)
    expect(withFx.peakDroplets).toBeGreaterThan(passive.peakDroplets * 2)
    expect(withFx.peakRings).toBeGreaterThanOrEqual(3)
    expect(withFx.rippleSplashes).toBeGreaterThan(passive.rippleSplashes)
    expect(withFx.rippleDisturbEnergy).toBeGreaterThan(passive.rippleDisturbEnergy * 2)
  })
})
