/**
 * The submarine Hovercraft's grace under water and its porpoise (#716).
 *
 * Bugs these catch:
 *  1. The porpoise lands past straight down, or far off its own flight path: the owner saw it land
 *     beyond vertical on every jump in v26.12.1409. Across a sweep of exit speeds and angles the nose
 *     must re-enter within a bound worked out from the model's own alignment time constant, and must
 *     never pass straight down.
 *  2. Letting go of the throttle under water leaves the craft gliding on and on.
 *  3. Rising from rest tips the nose up hard (the owner: "If I tell the hovercraft to raise and I'm
 *     not moving forward, it should remain relatively horizontal"), while the same input at cruise
 *     should carry the nose up along the path. Likewise for sinking.
 *  4. The rocking water pushes the craft off station, or produces a non-finite value.
 *  5. A crash that leaves the craft deep does not turn it into the sub; or waves at the surface do.
 *  6. Held throttle under water pushes the nose down and the craft sinks away (the owner: "still
 *     getting its nose pushed slowly down as I drive forward underwater"), or it shakes: on
 *     v26.12.1509 the planes and the nose chattered every physics step at speed and the craft
 *     surged fore and aft with them ("gently but rapidly and disturbingly vibrates backwards and
 *     forwards"). Under held throttle at three speeds, in still and rocking water, the mean pitch
 *     stays near level with no trend, the depth holds, and neither the pitch rate nor the forward
 *     acceleration turns back on itself step after step.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { FIXED_DT, initPhysics } from '../../src/core/physics'
import { params } from '../../shared/params'
import { hoverSubMode } from '../../shared/previewParams'
import * as sub from '../../shared/hoverSubParams'
import { hoverMass } from '../../src/vehicles/Hovercraft'
import { Hovercraft } from '../../src/vehicles/Hovercraft'
import { pitchStiffness } from '../../src/vehicles/hover/hullFluid'
import { harness } from './harness'

beforeAll(initPhysics)
afterEach(() => {
  for (const p of params.all()) params.set(p.def.id, p.def.default)
})

const q = new T.Quaternion()
const axisOf = (v: Hovercraft, x: number, y: number, z: number) =>
  new T.Vector3(x, y, z).applyQuaternion(q.copy(v.body.rotation()))
const DEG = 180 / Math.PI
const pitchDeg = (v: Hovercraft) => Math.asin(T.MathUtils.clamp(axisOf(v, 0, 0, -1).y, -1, 1)) * DEG
const pathDeg = (v: Hovercraft) => {
  const l = v.body.linvel()
  return Math.atan2(l.y, Math.hypot(l.x, l.z)) * DEG
}
const finite = (v: Hovercraft) => {
  const p = v.body.translation(), w = v.body.angvel(), l = v.body.linvel()
  return [p.x, p.y, p.z, w.x, w.y, w.z, l.x, l.y, l.z].every(Number.isFinite)
}

function sea(surface: number, y: number, pitch = 0, level: (t: number) => number = () => surface) {
  params.set(hoverSubMode.def.id, 1)
  const h = harness(9.81, false)
  let t = 0
  h.terrain.heightAt = () => surface - 80
  h.terrain.liquidKindAt = () => 'water'
  h.terrain.liquidHeightAt = () => level(t)
  const v = new Hovercraft(h.game, h.terrain, new T.Vector3(0, y, 0))
  v.isLocal = false
  const r = new T.Quaternion().setFromAxisAngle(new T.Vector3(1, 0, 0), pitch / DEG)
  v.body.setRotation({ x: r.x, y: r.y, z: r.z, w: r.w }, true)
  const step = (n = 1) => { for (let i = 0; i < n; i++) { h.step(v); t += FIXED_DT } }
  return { v, step, dispose() { v.dispose(); h.world.free() } }
}

describe('Hovercraft porpoise re-enters along its flight path (#716)', () => {
  it.each([12, 16, 24].flatMap(speed => [30, 45, 60].map(angle => [speed, angle] as const)))(
    'at %d m/s and %d degrees the nose lands near its path and never past straight down', (speed, angle) => {
      params.set(sub.swell.def.id, 0)
      const surface = 40
      const s = sea(surface, surface - 3, angle)
      try {
        const v = s.v
        v.wingsOpen = true
        const a = angle / DEG
        v.body.setLinvel({ x: 0, y: speed * Math.sin(a), z: -speed * Math.cos(a) }, true)
        v.input.y = 1
        v.input.z = 1
        let exitSpeed = NaN, lowestNose = 90, reentry: { nose: number; path: number } | null = null
        for (let i = 0; i < 12 / FIXED_DT && !reentry; i++) {
          s.step()
          expect(finite(v)).toBe(true)
          const y = v.body.translation().y, vy = v.body.linvel().y
          if (Number.isNaN(exitSpeed) && y > surface + .2 && vy > 0) {
            const l = v.body.linvel()
            exitSpeed = Math.hypot(l.x, l.y, l.z)
          }
          if (!Number.isNaN(exitSpeed)) {
            lowestNose = Math.min(lowestNose, pitchDeg(v))
            if (y < surface && vy < 0) reentry = { nose: pitchDeg(v), path: pathDeg(v) }
          }
        }
        expect(reentry).not.toBeNull()
        // Never past straight down (the owner's report), with a margin for the measurement.
        expect(lowestNose).toBeGreaterThan(-80)
        expect(axisOf(v, 0, 1, 0).y).toBeGreaterThan(0)
        // The planes align the nose with a time constant tau = sqrt(I / (q K)) in air, from the
        // craft's dry inertia and the geared planes' pitch stiffness K. Critically damped, a nose
        // following a path that turns at g / V lags it by about 2 tau g / V. That is the bound.
        const mass = hoverMass.value
        const inertiaPerMass = (1.03 ** 2 + 3.18 ** 2) / 12
        const dryInertia = sub.dryMass.value * inertiaPerMass
        const { stiffness } = pitchStiffness(sub.planeGearing.value, sub.hullLift.value)
        const dynamicPressure = .5 * sub.airDensity.value * exitSpeed * exitSpeed
        const tau = Math.sqrt(dryInertia / (dynamicPressure * stiffness))
        const bound = 2 * tau * 9.81 / exitSpeed * DEG
        expect(mass).toBeGreaterThan(0)
        expect(Math.abs(reentry!.nose - reentry!.path)).toBeLessThan(bound)
      } finally { s.dispose() }
    })
})

describe('Hovercraft under water: stop, rise and sink (#716)', () => {
  it('comes to rest soon after the throttle is released', () => {
    params.set(sub.swell.def.id, 0)
    const s = sea(40, 25)
    try {
      s.v.wingsOpen = true
      s.v.input.y = 1
      s.step(8 / FIXED_DT)
      const l = s.v.body.linvel()
      const cruise = Math.hypot(l.x, l.z)
      expect(cruise).toBeGreaterThan(5)
      s.v.input.y = 0
      // Drag off the throttle decays speed as e^(-r t): allow that time, the spool winding down
      // and half again.
      const allowed = 1.5 * (Math.log(cruise / .3) / sub.releaseDrag.value + sub.spool.value)
      let t = 0
      while (t < allowed) {
        s.step(); t += FIXED_DT
        const w = s.v.body.linvel()
        if (Math.hypot(w.x, w.z) < .3) break
      }
      expect(t).toBeLessThan(allowed)
      expect(finite(s.v)).toBe(true)
    } finally { s.dispose() }
  })

  it.each([1, -1])('with E/Q %d stays near level from rest and carries the nose along the path at cruise', trim => {
    params.set(sub.swell.def.id, 0)
    const rest = sea(40, 25)
    let restPeak = 0
    try {
      rest.v.wingsOpen = true
      rest.step(20)
      rest.v.input.z = trim
      for (let i = 0; i < 3 / FIXED_DT; i++) { rest.step(); restPeak = Math.max(restPeak, Math.abs(pitchDeg(rest.v))) }
      expect(rest.v.body.linvel().y * trim).toBeGreaterThan(.5)
      expect(finite(rest.v)).toBe(true)
    } finally { rest.dispose() }
    // "Relatively horizontal": a few degrees, not the nose-up the owner reported.
    expect(restPeak).toBeLessThan(8)

    const cruise = sea(40, 20)
    try {
      cruise.v.wingsOpen = true
      cruise.v.input.y = 1
      cruise.step(6 / FIXED_DT)
      cruise.v.input.z = trim
      let peak = 0
      for (let i = 0; i < 3 / FIXED_DT; i++) {
        cruise.step()
        if (Math.abs(pitchDeg(cruise.v)) > Math.abs(peak)) peak = pitchDeg(cruise.v)
      }
      expect(peak * trim).toBeGreaterThan(2 * restPeak)
      expect(Math.abs(pitchDeg(cruise.v) - pathDeg(cruise.v))).toBeLessThan(5)
      expect(finite(cruise.v)).toBe(true)
    } finally { cruise.dispose() }
  })
})

describe('Hovercraft rocking water (#716)', () => {
  it('rocks at rest without drifting off station', () => {
    const s = sea(40, 33)
    try {
      s.v.wingsOpen = true
      s.step(50)
      const p0 = { ...s.v.body.translation() }
      let sx = 0, sy = 0, sz = 0, n = 0, rock = 0
      for (let i = 0; i < 60 / FIXED_DT; i++) {
        s.step()
        expect(finite(s.v)).toBe(true)
        const p = s.v.body.translation()
        sx += p.x - p0.x; sy += p.y - p0.y; sz += p.z - p0.z; n++
        rock = Math.max(rock, Math.abs(pitchDeg(s.v)), Math.asin(T.MathUtils.clamp(Math.abs(axisOf(s.v, 1, 0, 0).y), 0, 1)) * DEG)
      }
      expect(rock).toBeGreaterThan(.2)
      // On average it stays where it was left: the mean offset is a fraction of a hull length.
      expect(Math.hypot(sx / n, sy / n, sz / n)).toBeLessThan(2)
    } finally { s.dispose() }
  })

  it('holds still in still water', () => {
    params.set(sub.swell.def.id, 0)
    const s = sea(40, 33)
    try {
      s.v.wingsOpen = true
      s.step(50)
      const p0 = { ...s.v.body.translation() }
      s.step(10 / FIXED_DT)
      const p = s.v.body.translation()
      expect(Math.hypot(p.x - p0.x, p.y - p0.y, p.z - p0.z)).toBeLessThan(.05)
    } finally { s.dispose() }
  })
})

describe('Hovercraft turns into the sub after a crash leaves it deep (#716)', () => {
  it('switches once held deep, and not while hovering over waves', () => {
    params.set(sub.swell.def.id, 0)
    const deep = sea(40, 36)
    try {
      let at = -1
      for (let i = 0; i < 3 / FIXED_DT && at < 0; i++) {
        deep.v.body.setTranslation({ x: 0, y: 36, z: 0 }, true)
        deep.v.body.setLinvel({ x: 0, y: 0, z: 0 }, true)
        deep.step()
        if (deep.v.wingsOpen) at = (i + 1) * FIXED_DT
      }
      expect(at).toBeGreaterThan(0)
      expect(at).toBeLessThan(sub.autoHold.value + .25)
    } finally { deep.dispose() }

    const waves = sea(40, 41.2, 0, t => 40 + .8 * Math.sin(2 * Math.PI * t))
    try {
      for (let i = 0; i < 8 / FIXED_DT; i++) {
        waves.step()
        expect(waves.v.wingsOpen).toBe(false)
      }
      expect(finite(waves.v)).toBe(true)
    } finally { waves.dispose() }
  })
})

describe('Hovercraft holds level and steady under held throttle (#716)', () => {
  /**
   * Share of steps where a series' step-to-step change reverses, counting only changes larger than
   * `floor` (rounding noise in still water is not a shake): about 1 for a chatter at the step rate.
   */
  const reversals = (a: number[], floor: number) => {
    let n = 0
    for (let i = 2; i < a.length; i++) {
      const d0 = a[i - 1] - a[i - 2], d1 = a[i] - a[i - 1]
      if (d0 * d1 < 0 && Math.abs(d0) > floor && Math.abs(d1) > floor) n++
    }
    return n / (a.length - 2)
  }
  it.each([0, 1].flatMap(rocking => [.3, .6, 1].map(throttle => [throttle, rocking] as const)))(
    'at throttle %d (rocking water %d) the nose holds level with no trend, no sinking and no shake', (throttle, rocking) => {
      if (!rocking) params.set(sub.swell.def.id, 0)
      const surface = 40
      const s = sea(surface, surface - 25)
      try {
        const v = s.v
        v.wingsOpen = true
        v.input.y = throttle
        // Up to cruise speed first: the spool and the water's drag settle in about ten seconds.
        s.step(10 / FIXED_DT)
        const pitch: number[] = [], pitchRate: number[] = [], accel: number[] = []
        const startDepth = surface - v.body.translation().y
        const alongOf = () => { const f = axisOf(v, 0, 0, -1), l = v.body.linvel(); return l.x * f.x + l.y * f.y + l.z * f.z }
        let along = alongOf()
        for (let i = 0; i < 30 / FIXED_DT; i++) {
          s.step()
          expect(finite(v)).toBe(true)
          const r = axisOf(v, 1, 0, 0), w = v.body.angvel(), now = alongOf()
          pitch.push(pitchDeg(v))
          pitchRate.push(w.x * r.x + w.y * r.y + w.z * r.z)
          accel.push((now - along) / FIXED_DT)
          along = now
        }
        const mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length
        const third = pitch.length / 3
        // Level: within a degree on average, and the last ten seconds where the first were.
        expect(Math.abs(mean(pitch)), 'mean pitch, degrees').toBeLessThan(1)
        expect(Math.abs(mean(pitch.slice(2 * third)) - mean(pitch.slice(0, third))), 'pitch trend over 20 s, degrees').toBeLessThan(1)
        // No sinking or climbing away: the depth holds within two metres over thirty seconds.
        expect(Math.abs(surface - v.body.translation().y - startDepth), 'depth change, metres').toBeLessThan(2)
        // No chatter: the rocking turns over every few seconds, a shake every step.
        expect(reversals(pitchRate, .1 / DEG), 'pitch rate reversals per step').toBeLessThan(.1)
        expect(reversals(accel, .01), 'forward acceleration reversals per step').toBeLessThan(.1)
      } finally { s.dispose() }
    })
})
