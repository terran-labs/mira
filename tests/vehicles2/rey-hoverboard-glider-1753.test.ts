/**
 * Rey's hoverboard ride feel and the overhead board glider (issue 1753).
 *
 * Bugs these catch: a carve that bleeds its speed away or adds speed from nowhere, a board dead
 * on flat ground or one that runs off past its cruising speed, an ollie that ignores the charge
 * or misses a release just past a lip, a rail that tips a rider who does nothing wrong or holds
 * one who leans right off it, a glider that fails to open, falls like a stone, hits the ground
 * hard or turns the wrong way, hands that miss the board they are holding, and any of it moving
 * the body by hand instead of by pushes (root rule 3).
 *
 * Thresholds come from the settings in `src/vehicles/rey/params.ts` and the constants the code
 * exports. Feel-tuned numbers are not pinned.
 */
import { beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest'
import { Matrix4, Vector3, type Bone } from 'three/webgpu'
import { params } from '../../shared/params'
import { FIXED_DT, initPhysics } from '../../src/core/physics'
import { Rey } from '../../src/vehicles/rey/Rey'
import {
  BOARD_FLOW_CAP, LANDING_CLEAN_RAD, LANDING_SKETCHY_RAD, LEVEL_ASSIST_WINDOW, OLLIE_BUFFER, OLLIE_COYOTE,
  OLLIE_FULL, OLLIE_TAP, TrickGrab, carveAccel, gradeLanding, landingError, landingSpeedChange, levelAssist,
  lipBoost, newOllieState, newPumpState, newPushState, olliePop, stepOllie, stepPump, stepPush, timeToImpact,
} from '../../src/vehicles/rey/boardPhysics'
import {
  GLIDER_BOARD_HANDOFF, GLIDER_FOOT_HANDOFF, GLIDER_MIN_CLEARANCE, GLIDER_MIN_SINK, GLIDER_TOUCHDOWN_SINK,
  GliderPose, gliderAero, gliderGrip, newGliderAeroOut, newGliderDeployState, ridgeLift, stepGliderDeploy,
  type GliderAeroInput,
} from '../../src/vehicles/rey/boardGlider'
import { newGrindState, stepGrind, type GrindInput, type RailLine } from '../../src/vehicles/rey/railGrind'
import { ReyRig } from '../../src/vehicles/rey/ReyRig'
import {
  REY_REST_HEIGHT, reyCarveKeep, reyGlideSink, reyGliderBank, reyGliderRatio, reyGliderSpeed, reyGrappleReelMult,
  reyHoverHeight, reyHoverOllie, reyHoverSideGrip, reyLandingBurst, reyLandingScrub, reyOllieCharge, reyPushAccel,
  reyPushSpeed,
} from '../../src/vehicles/rey/params'
import { harness } from './harness'

beforeAll(initPhysics)

const DT = FIXED_DT, G = 9.81

function spawn(y = 1.6, gravity = G) {
  const h = harness(gravity)
  const rey = new Rey(h.game, h.terrain, new Vector3(0, y, 0), 0)
  const input = h.game.input.state
  onTestFinished(() => {
    for (const p of params.all()) params.set(p.def.id, p.def.default)
    rey.dispose()
    h.world.free()
  })
  // The body may only ever be moved by pushes.
  const writes = [vi.spyOn(rey.body, 'setTranslation'), vi.spyOn(rey.body, 'setRotation'), vi.spyOn(rey, 'teleport')]
  const tick = (n = 1) => { for (let i = 0; i < n; i++) { h.step(rey); rey.update(DT, 1) } }
  const speed = () => { const v = rey.body.linvel(); return Math.hypot(v.x, v.z) }
  const upY = () => { const r = rey.body.rotation(); return 1 - 2 * (r.x * r.x + r.z * r.z) }
  const finite = () => {
    const p = rey.body.translation(), v = rey.body.linvel()
    return [p.x, p.y, p.z, v.x, v.y, v.z].every(Number.isFinite)
  }
  return { h, rey, input, tick, speed, upY, finite, writes }
}

/** Carve a point mass through a quarter turn at a steady yaw rate and return the share of speed kept. */
function quarterTurn(keep: number, slide = 0): number {
  let heading = 0, vx = 0, vz = -16
  const out = { forward: 0, lateral: 0, slip: 0 }
  const start = Math.hypot(vx, vz)
  while (heading < Math.PI / 2) {
    heading += 1.4 * DT
    const fx = -Math.sin(heading), fz = -Math.cos(heading), rx = -fz, rz = fx
    const f = vx * fx + vz * fz, l = vx * rx + vz * rz
    carveAccel(f, l, 1, slide, reyHoverSideGrip.value, keep, G, DT, out)
    vx += (fx * out.forward + rx * out.lateral) * DT
    vz += (fz * out.forward + rz * out.lateral) * DT
  }
  return Math.hypot(vx, vz) / start
}

describe('hoverboard carving and power slide (#1753)', () => {
  it('keeps nearly all its speed through a carve and never adds any', () => {
    const kept = quarterTurn(reyCarveKeep.value)
    expect(kept).toBeGreaterThan(0.94)
    expect(kept).toBeLessThanOrEqual(1)
    // The old grip, which threw the sideways energy away, lost far more over the same turn.
    expect(quarterTurn(0)).toBeLessThan(kept - 0.08)
    // A full return is still not a gain.
    expect(quarterTurn(1)).toBeLessThanOrEqual(1 + 1e-9)
  })

  it('scrubs speed in a power slide and takes nothing back from a board thrown sideways', () => {
    expect(quarterTurn(reyCarveKeep.value, 1)).toBeLessThan(quarterTurn(reyCarveKeep.value) - 0.05)
    const out = { forward: 0, lateral: 0, slip: 0 }
    carveAccel(0.5, 12, 1, 0, reyHoverSideGrip.value, 1, G, DT, out)
    expect(out.slip).toBeGreaterThan(0.9)
    expect(out.forward).toBeCloseTo(0, 6)
    expect(out.lateral).toBeLessThan(0)
    for (const bad of [NaN, Infinity]) {
      carveAccel(bad, 3, 1, 0, 18, 0.9, G, DT, out)
      expect(out).toEqual({ forward: 0, lateral: 0, slip: 0 })
    }
  })

  it('carves a real board round a quarter turn with most of its speed, by pushes alone', () => {
    const { rey, input, tick, speed, upY, finite, writes } = spawn()
    input.special = true
    tick(60)
    // `steer` 0 coasts straight for `coast` steps: what the glide drag alone takes in that time.
    const turn = (keep: number, steer = 1, coast = 0) => {
      params.set(reyCarveKeep.def.id, keep)
      // A push along the board, not a placement.
      const v = rey.body.linvel(), f = new Vector3(0, 0, -1).applyQuaternion(rey.object.quaternion).setY(0).normalize()
      rey.body.applyImpulse({ x: (f.x * 15 - v.x) * rey.body.mass(), y: 0, z: (f.z * 15 - v.z) * rey.body.mass() }, true)
      input.x = 0
      tick(10)
      const start = speed(), yaw0 = Math.atan2(f.x, f.z)
      input.x = steer
      let turned = 0, steps = 0
      for (let i = 0; steer ? i < 4 / DT && turned < Math.PI / 2 : i < coast; i++) {
        tick()
        steps++
        const d = new Vector3(0, 0, -1).applyQuaternion(rey.object.quaternion)
        turned = Math.abs(Math.atan2(Math.sin(Math.atan2(d.x, d.z) - yaw0), Math.cos(Math.atan2(d.x, d.z) - yaw0)))
        expect(upY()).toBeGreaterThan(0.7)
      }
      input.x = 0
      if (steer) expect(turned).toBeGreaterThanOrEqual(Math.PI / 2 - 0.05)
      return { kept: speed() / start, steps }
    }
    const carved = turn(reyCarveKeep.def.default)
    tick(40)
    const lost = turn(0)
    tick(40)
    const coasted = turn(reyCarveKeep.def.default, 0, carved.steps)
    // Glide drag takes its share of a straight run too. The edge must take little more, give
    // nothing from nowhere, and a board with no carve return must lose clearly more.
    expect(carved.kept).toBeGreaterThan(coasted.kept * 0.94)
    expect(carved.kept).toBeLessThanOrEqual(1.001)
    expect(carved.kept).toBeGreaterThan(lost.kept + 0.04)
    expect(finite()).toBe(true)
    for (const write of writes) expect(write).not.toHaveBeenCalled()
  })
})

describe('flat-ground push and pumping (#1753)', () => {
  it('pushes in surges that average the set strength and stop at the cruising speed', () => {
    const state = newPushState()
    let sum = 0, peak = 0, low = Infinity
    const steps = Math.round(6 / DT)
    for (let i = 0; i < steps; i++) {
      const a = stepPush(state, 1, 0, 14, 5.5, DT)
      sum += a; peak = Math.max(peak, a); low = Math.min(low, a)
    }
    expect(sum / steps).toBeGreaterThan(5.5 * 0.9)
    expect(sum / steps).toBeLessThan(5.5 * 1.1)
    // A rhythm, not a motor: strokes well above the average with a lull between.
    expect(peak).toBeGreaterThan(5.5 * 1.5)
    expect(low).toBeLessThan(5.5 * 0.6)
    expect(low).toBeGreaterThanOrEqual(0)
    expect(stepPush(state, 1, 14, 14, 5.5, DT)).toBe(0)
    expect(stepPush(state, 1, 20, 14, 5.5, DT)).toBe(0)
    expect(stepPush(state, 0, 3, 14, 5.5, DT)).toBe(0)
    expect(stepPush(state, 1, 3, 0, 5.5, DT)).toBe(0)
    expect(stepPush(state, NaN, NaN, 14, 5.5, DT)).toBe(0)
  })

  it('takes a real board from rest to its cruising speed on flat ground and no further', () => {
    const { rey, input, tick, speed, upY, finite, writes } = spawn()
    input.special = true
    tick(60)
    expect(speed()).toBeLessThan(0.5)
    input.y = 1
    let pulsed = 0
    for (let i = 0; i < 9 / DT; i++) {
      tick()
      pulsed = Math.max(pulsed, rey.pushPulse)
      expect(speed()).toBeLessThan(reyPushSpeed.value + 0.5)
    }
    expect(speed()).toBeGreaterThan(reyPushSpeed.value * 0.88)
    expect(pulsed).toBeGreaterThan(0.5)
    expect(upY()).toBeGreaterThan(0.85)
    // Hands off, it coasts down instead of holding speed like an engine.
    input.y = 0
    const cruising = speed()
    tick(Math.round(4 / DT))
    expect(speed()).toBeLessThan(cruising - 1)
    // And with the push switched off it is the old glide-only board.
    params.set(reyPushSpeed.def.id, 0)
    input.y = 1
    const before = speed()
    tick(Math.round(1 / DT))
    expect(speed()).toBeLessThan(before)
    expect(finite()).toBe(true)
    for (const write of writes) expect(write).not.toHaveBeenCalled()
  })

  it('pumps only while crouched through a dip, never over a crest or above the flow cap', () => {
    const run = (crouch: number, speed: number, curve: number) => {
      const state = newPumpState()
      let total = 0, slope = -0.4
      for (let i = 0; i < 60; i++) {
        slope += curve * DT
        const a = stepPump(state, slope, speed, crouch, 1, DT)
        expect(a).toBeGreaterThanOrEqual(0)
        expect(a).toBeLessThanOrEqual(6)
        total += a * DT
      }
      return total
    }
    expect(run(1, 15, 1.2)).toBeGreaterThan(0.5)
    expect(run(0, 15, 1.2)).toBe(0)
    expect(run(1, 15, -1.2)).toBe(0)
    expect(run(1, BOARD_FLOW_CAP + 1, 1.2)).toBe(0)
    expect(stepPump(newPumpState(), NaN, 15, 1, 1, DT)).toBe(0)
    expect(lipBoost(0.4, -1, 15)).toBeGreaterThan(0)
    expect(lipBoost(-0.4, 1, 15)).toBe(0)
    expect(lipBoost(5, -5, 60)).toBeLessThanOrEqual(4.5)
  })
})

describe('crouch-charged ollie (#1753)', () => {
  const run = (keys: (t: number) => { held: boolean; grounded: boolean; steer?: number }, seconds: number) => {
    const state = newOllieState()
    const fires: { t: number; power: number; yaw: number }[] = []
    for (let t = 0; t < seconds; t += DT) {
      const k = keys(t)
      const out = stepOllie(state, k.held, k.grounded, k.steer ?? 0, 0, reyOllieCharge.value, DT)
      if (out.fire) fires.push({ t, power: out.power, yaw: out.yaw })
    }
    return fires
  }

  it('pops on release, harder the longer the crouch, up to the full charge', () => {
    const tap = run(t => ({ held: t < DT * 1.5, grounded: true }), 0.3)
    expect(tap).toHaveLength(1)
    expect(tap[0].power).toBeLessThan(0.2)
    const full = run(t => ({ held: t < reyOllieCharge.value + 0.2, grounded: true }), 1)
    expect(full).toHaveLength(1)
    expect(full[0].power).toBe(1)
    const half = run(t => ({ held: t < reyOllieCharge.value / 2, grounded: true }), 1)
    expect(half[0].power).toBeGreaterThan(tap[0].power)
    expect(half[0].power).toBeLessThan(1)
    // Holding alone never pops.
    expect(run(() => ({ held: true, grounded: true }), 2)).toHaveLength(0)
    expect(olliePop(reyHoverOllie.value, 0)).toBeCloseTo(reyHoverOllie.value * OLLIE_TAP)
    expect(olliePop(reyHoverOllie.value, 1)).toBeCloseTo(reyHoverOllie.value * OLLIE_FULL)
    expect(olliePop(reyHoverOllie.value, 9)).toBeCloseTo(reyHoverOllie.value * OLLIE_FULL)
  })

  it('forgives a release just past the lip and keeps a tap made just before a landing', () => {
    // Off the lip at 0.2 s, released inside the coyote time: pops.
    expect(run(t => ({ held: t < 0.2 + OLLIE_COYOTE * 0.6, grounded: t < 0.2 }), 1)).toHaveLength(1)
    // Released after it: the key now belongs to the air.
    expect(run(t => ({ held: t < 0.2 + OLLIE_COYOTE * 2.5, grounded: t < 0.2 }), 1)).toHaveLength(0)
    // Tapped in the air inside the buffer before touchdown at 0.5 s: pops on landing.
    const early = 0.5 - OLLIE_BUFFER * 0.5
    const buffered = run(t => ({ held: t >= early - DT * 2 && t < early, grounded: t >= 0.5 }), 1)
    expect(buffered).toHaveLength(1)
    expect(buffered[0].t).toBeGreaterThanOrEqual(0.5 - DT)
    // Tapped too early: forgotten.
    expect(run(t => ({ held: t >= 0.1 && t < 0.1 + DT * 2, grounded: t >= 0.1 + OLLIE_BUFFER * 3 }), 1)).toHaveLength(0)
  })

  it('hands back the spin wound up during the crouch, and none without one', () => {
    const spun = run(t => ({ held: t < reyOllieCharge.value + 0.1, grounded: true, steer: 1 }), 1)
    expect(spun[0].yaw).toBeGreaterThan(0.9)
    expect(run(t => ({ held: t < 0.3, grounded: true }), 1)[0].yaw).toBe(0)
  })

  it('winds a flip only from a stick moved during the crouch, never from the push he was riding on', () => {
    const flip = (pitch: (t: number) => number) => {
      const state = newOllieState()
      for (let t = 0; t < 1; t += DT) {
        const out = stepOllie(state, t >= 0.2 && t < 0.2 + reyOllieCharge.value + 0.1, true, 0, pitch(t), reyOllieCharge.value, DT)
        if (out.fire) return out.flip
      }
      return NaN
    }
    // Forward held all along is the push: a straight ollie.
    expect(flip(() => 1)).toBe(0)
    expect(flip(() => -1)).toBe(0)
    // Pressed, or reversed, after the crouch began: a flip that way.
    expect(flip(t => t > 0.25 ? 1 : 0)).toBeGreaterThan(0.8)
    expect(flip(t => t > 0.25 ? -1 : 1)).toBeLessThan(-0.5)
  })

  it('throws a real board higher from a charged crouch than from a tap, and spins it from the wind-up', () => {
    const peak = (hold: number, steer = 0) => {
      const { rey, input, tick, upY, finite, writes } = spawn()
      input.special = true
      tick(60)
      const y0 = rey.body.translation().y, jumps = rey.jumps
      input.brakes = true
      input.x = steer
      let charge = 0
      for (let t = 0; t < hold; t += DT) { tick(); charge = Math.max(charge, rey.ollieCharge) }
      // Held, he is crouched on the ground, not in the air.
      expect(rey.jumps).toBe(jumps)
      input.brakes = false
      tick()
      const spin = Math.abs(rey.body.angvel().y)
      input.x = 0
      let top = 0
      for (let i = 0; i < 4 / DT; i++) {
        tick()
        top = Math.max(top, rey.body.translation().y - y0)
        if (rey.wheelsGrounded && i > 30) break
      }
      expect(rey.jumps).toBe(jumps + 1)
      tick(90)
      expect(upY()).toBeGreaterThan(0.85)
      expect(finite()).toBe(true)
      for (const write of writes) expect(write).not.toHaveBeenCalled()
      return { top, charge, spin }
    }
    const tap = peak(DT)
    const full = peak(reyOllieCharge.value + 0.1)
    expect(tap.top).toBeGreaterThan(1)
    expect(full.top).toBeGreaterThan(tap.top * 1.3)
    expect(full.charge).toBe(1)
    // A crouch with the steering held leaves the ground already turning.
    expect(peak(reyOllieCharge.value + 0.1, 1).spin).toBeGreaterThan(full.spin + 1)
  })
})

describe('landings and air grabs (#1753)', () => {
  it('grades a landing by how square the board meets the ground and its travel', () => {
    const flat = (tilt: number) => landingError(Math.sin(tilt), Math.cos(tilt), 0, 0, 1, 0, 0, -1, 0, -12)
    expect(gradeLanding(flat(LANDING_CLEAN_RAD * 0.8))).toBe('clean')
    expect(gradeLanding(flat(LANDING_CLEAN_RAD * 1.2))).toBe('sketchy')
    expect(gradeLanding(flat(LANDING_SKETCHY_RAD * 1.1))).toBe('slam')
    // Square to a slope is clean. Tail first is clean. Sideways to the travel is not.
    const n = new Vector3(0.4, 1, 0).normalize()
    expect(gradeLanding(landingError(n.x, n.y, n.z, n.x, n.y, n.z, 0, -1, 0, -12))).toBe('clean')
    expect(gradeLanding(landingError(0, 1, 0, 0, 1, 0, 0, 1, 0, -12))).toBe('clean')
    expect(gradeLanding(landingError(0, 1, 0, 0, 1, 0, 1, 0, 0, -12))).not.toBe('clean')
    expect(gradeLanding(landingError(NaN, 1, 0, 0, 1, 0, 0, -1, 0, -12))).toBe('slam')
  })

  it('rewards a clean landing from real air, scrubs a crooked one and gives hops nothing', () => {
    const burst = reyLandingBurst.value, scrub = reyLandingScrub.value
    expect(landingSpeedChange('clean', 1, burst, scrub)).toBeCloseTo(burst)
    expect(landingSpeedChange('clean', 0, burst, scrub)).toBe(0)
    expect(landingSpeedChange('sketchy', 1, burst, scrub)).toBeCloseTo(-scrub)
    expect(landingSpeedChange('slam', 1, burst, scrub)).toBeLessThan(-scrub)
    expect(landingSpeedChange('slam', 1, burst, 5)).toBeGreaterThanOrEqual(-0.8)
  })

  it('levels the board late for a rider who lets go and leaves a held spin alone', () => {
    expect(levelAssist(LEVEL_ASSIST_WINDOW * 1.1, 0)).toBe(0)
    expect(levelAssist(LEVEL_ASSIST_WINDOW * 0.5, 0)).toBeGreaterThan(0.4)
    expect(levelAssist(LEVEL_ASSIST_WINDOW * 0.9, 1)).toBe(0)
    expect(levelAssist(0, 0)).toBe(1)
    expect(levelAssist(0, 1)).toBeLessThan(0.5)
    expect(timeToImpact(4.905, 0, G)).toBeCloseTo(1, 5)
    expect(timeToImpact(1, 2, 0)).toBe(Infinity)
  })

  it('lands a real ollie clean and counts it, and a board spun flat round comes down crooked', () => {
    const land = (spin: boolean) => {
      const { rey, input, tick, speed, upY, finite, writes } = spawn()
      input.special = true
      tick(60)
      input.y = 1
      tick(Math.round(5 / DT))
      input.y = 0
      input.brakes = true
      tick(Math.round((reyOllieCharge.value + 0.1) / DT))
      input.brakes = false
      tick(3)
      const clean = rey.cleanLandings, sketchy = rey.sketchyLandings
      let before = 0
      for (let i = 0; i < 4 / DT; i++) {
        // Hold the spin right into the ground for the crooked case: a quarter turn out.
        if (spin) input.x = 1
        before = speed()
        tick()
        if (rey.cleanLandings + rey.sketchyLandings > clean + sketchy) break
      }
      input.x = 0
      tick(2)
      const after = speed()
      const grade = rey.lastLanding
      tick(120)
      expect(upY()).toBeGreaterThan(0.85)
      expect(finite()).toBe(true)
      for (const write of writes) expect(write).not.toHaveBeenCalled()
      return { grade, gain: after / before, clean: rey.cleanLandings - clean, sketchy: rey.sketchyLandings - sketchy }
    }
    const straight = land(false)
    expect(straight.grade).toBe('clean')
    expect(straight.clean).toBe(1)
    expect(straight.gain).toBeGreaterThan(1)
    expect(straight.gain).toBeLessThan(1 + reyLandingBurst.value + 0.03)
    const spun = land(true)
    // Wherever the spin left him, a landing is always judged and never rewarded twice.
    expect(spun.clean + spun.sketchy).toBe(1)
    if (spun.grade !== 'clean') expect(spun.gain).toBeLessThan(1)
  })

  it('eases an air grab in and out and remembers the side it was asked on', () => {
    const grab = new TrickGrab()
    let last = 0
    for (let i = 0; i < 40; i++) {
      grab.step(DT, true, 1)
      expect(grab.weight - last).toBeLessThan(0.2)
      last = grab.weight
    }
    expect(grab.weight).toBe(1)
    expect(grab.side).toBe(1)
    for (let i = 0; i < 40; i++) grab.step(DT, false, -1)
    expect(grab.weight).toBe(0)
    grab.step(NaN, true, 1)
    expect(grab.weight).toBe(0)
  })
})

describe('rail balance (#1753)', () => {
  const rail: RailLine = { points: new Float32Array([0, 5, 0, 400, 5, 0]), closed: false }
  /** `extra.stance` is the edge key, pressed a moment after the catch, as a rider would. */
  const ride = (seconds: number, steer: (balance: number, t: number) => number, extra: Partial<GrindInput> = {}) => {
    const state = newGrindState()
    const body = { x: 2, y: 5.4, z: 0, vx: 11, vy: 0, vz: 0 }
    const q: GrindInput = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, mass: 14, gravity: G, dt: DT, jump: false, steer: 0, ...extra }
    let rode = 0, fell = 0, peak = 0
    for (let t = 0; t < seconds; t += DT) {
      Object.assign(q, body)
      q.steer = steer(state.balance, t)
      q.stance = t > 0.1 ? extra.stance ?? 0 : 0
      const step = stepGrind(state, [rail], q)
      for (const value of [step.ix, step.iy, step.iz, step.balance]) expect(Number.isFinite(value)).toBe(true)
      if (step.fell) fell = step.carve
      if (!step.active) break
      rode += DT
      peak = Math.max(peak, Math.abs(step.balance))
      body.vx += step.ix / 14; body.vy += step.iy / 14 - G * DT; body.vz += step.iz / 14
      body.x += body.vx * DT; body.y += body.vy * DT; body.z += body.vz * DT
    }
    return { rode, fell, peak, state }
  }

  it('holds a rider who does nothing for a good while, then tips him', () => {
    const idle = ride(30, () => 0)
    expect(idle.rode).toBeGreaterThan(2.5)
    expect(idle.rode).toBeLessThan(25)
    expect(Math.abs(idle.fell)).toBe(1)
  })

  it('holds a rider who leans against the wobble for as long as the rail lasts', () => {
    const held = ride(30, balance => Math.abs(balance) > 0.15 ? -Math.sign(balance) * 0.6 : 0)
    expect(held.rode).toBeGreaterThan(29)
    expect(held.fell).toBe(0)
    expect(held.peak).toBeLessThan(1)
    // And with the balance switched off nobody tips, whatever they hold.
    const easy = ride(20, () => 1, { difficulty: 0 })
    expect(easy.rode).toBeGreaterThan(19)
  })

  it('tips a rider who leans right off it, to the side he leaned', () => {
    for (const side of [-1, 1]) {
      const lean = ride(5, (_, t) => t > 0.3 ? side : 0)
      expect(lean.rode).toBeGreaterThan(0.4)
      expect(lean.rode).toBeLessThan(2.5)
      expect(lean.fell).toBe(side)
    }
  })

  it('turns into a boardslide on one press of the edge key, which is harder to hold', () => {
    const slide = ride(1, () => 0, { stance: 1 })
    expect(slide.state.stance).toBe('slide')
    expect(slide.state.slide).toBe(1)
    const fifty = ride(30, () => 0).rode
    expect(ride(30, () => 0, { stance: 1 }).rode).toBeLessThan(fifty)
  })
})

describe('overhead board glider: when it opens (#1753)', () => {
  const ask = (over: Partial<Parameters<typeof stepGliderDeploy>[1]> = {}) => ({
    eligible: true, altitude: 20, vy: -4, jumpHeld: false, special: false, forward: 0, ...over,
  })

  it('opens on held jump once falling from height, and drops for a dive on release', () => {
    const s = newGliderDeployState()
    expect(stepGliderDeploy(s, ask())).toBe(false)
    expect(stepGliderDeploy(s, ask({ jumpHeld: true, vy: -GLIDER_MIN_SINK + 0.2 }))).toBe(false)
    expect(stepGliderDeploy(s, ask({ jumpHeld: true, altitude: GLIDER_MIN_CLEARANCE - 0.2 }))).toBe(false)
    expect(stepGliderDeploy(s, ask({ jumpHeld: true }))).toBe(true)
    expect(stepGliderDeploy(s, ask({ jumpHeld: true, vy: 1 }))).toBe(true)
    expect(stepGliderDeploy(s, ask())).toBe(false)
    // Open again any time before the ground.
    expect(stepGliderDeploy(s, ask({ jumpHeld: true }))).toBe(true)
    expect(stepGliderDeploy(s, ask({ jumpHeld: true, eligible: false }))).toBe(false)
  })

  it('mounts in the air without latching the wing and hands over higher onto a live board', () => {
    const s = newGliderDeployState()
    stepGliderDeploy(s, ask())
    expect(stepGliderDeploy(s, ask({ special: true }))).toBe(false)
    expect(stepGliderDeploy(s, ask({ special: true }))).toBe(false)
    expect(stepGliderDeploy(s, ask({ special: true, jumpHeld: true }))).toBe(true)
    expect(stepGliderDeploy(s, ask({ special: true, jumpHeld: true, altitude: GLIDER_BOARD_HANDOFF + 0.1 }))).toBe(true)
    expect(stepGliderDeploy(s, ask({ special: true, altitude: GLIDER_BOARD_HANDOFF - 0.1 }))).toBe(false)
    // On foot it stays open nearly to the ground.
    const f = newGliderDeployState()
    expect(stepGliderDeploy(f, ask({ jumpHeld: true }))).toBe(true)
    expect(stepGliderDeploy(f, ask({ jumpHeld: true, altitude: GLIDER_FOOT_HANDOFF + 0.1 }))).toBe(true)
    expect(stepGliderDeploy(f, ask({ jumpHeld: true, altitude: GLIDER_FOOT_HANDOFF - 0.1 }))).toBe(false)
  })

  it('opens by itself on a long fall on foot, never on a live board where the stick flips it', () => {
    const s = newGliderDeployState()
    expect(stepGliderDeploy(s, ask({ vy: -9 }))).toBe(true)
    // Opened by the fall, it needs no held key.
    expect(stepGliderDeploy(s, ask({ vy: -3 }))).toBe(true)
    // A tap of jump takes it over, and letting go then drops it.
    expect(stepGliderDeploy(s, ask({ vy: -3, jumpHeld: true }))).toBe(true)
    expect(stepGliderDeploy(s, ask({ vy: -3 }))).toBe(false)
    const b = newGliderDeployState()
    stepGliderDeploy(b, ask({ special: true, eligible: false }))
    expect(stepGliderDeploy(b, ask({ special: true, vy: -9, forward: 1 }))).toBe(false)
    // A rider who arrives in the air already on his board has pressed nothing.
    expect(stepGliderDeploy(newGliderDeployState(), ask({ special: true }))).toBe(false)
  })
})

describe('overhead board glider: how it flies (#1753)', () => {
  /** Fly a point mass under the wing. Returns the steady state and the path. */
  function fly(gravity: number, seconds: number, control: (t: number) => { pitch?: number; steer?: number; clearance?: number } = () => ({})) {
    const maxBank = reyGliderBank.value * Math.PI / 180
    const q: GliderAeroInput = {
      vx: 0, vy: -8, vz: -2, fx: 0, fz: -1, pitch: 0, bank: 0, maxBank, gravity, clearance: 500, updraft: 0,
      ratio: reyGliderRatio.value, cruise: reyGliderSpeed.value, diveSink: reyGlideSink.value * 1.5, landSpeed: Infinity, blend: 1,
    }
    const out = newGliderAeroOut()
    let heading = 0, x = 0, y = 0, z = 0, peakSink = 0, peakLift = 0
    for (let t = 0; t < seconds; t += DT) {
      const c = control(t)
      q.pitch = c.pitch ?? 0
      q.bank += ((c.steer ?? 0) * maxBank - q.bank) * (1 - Math.exp(-4.5 * DT))
      q.clearance = c.clearance ?? 500
      q.fx = -Math.sin(heading); q.fz = -Math.cos(heading)
      gliderAero(q, out)
      for (const value of [out.ax, out.ay, out.az, out.yawRate, out.pitchRad]) expect(Number.isFinite(value)).toBe(true)
      // Lift only ever pushes up, and never harder than a few g.
      expect(out.ay).toBeGreaterThanOrEqual(0)
      peakLift = Math.max(peakLift, out.ay / gravity)
      heading += out.yawRate * DT
      q.vx += out.ax * DT; q.vy += (out.ay - gravity) * DT; q.vz += out.az * DT
      x += q.vx * DT; y += q.vy * DT; z += q.vz * DT
      if (t > 1) peakSink = Math.max(peakSink, -q.vy)
    }
    return { forward: Math.hypot(q.vx, q.vz), sink: -q.vy, heading, x, y, z, peakSink, peakLift, pitchRad: out.pitchRad }
  }

  it('settles into the set glide ratio at the set speed, on any planet', () => {
    for (const gravity of [G, 3.71, 1.62]) {
      const glide = fly(gravity, 12)
      const scale = Math.sqrt(gravity / G)
      expect(glide.forward / glide.sink).toBeGreaterThan(reyGliderRatio.value * 0.9)
      expect(glide.forward / glide.sink).toBeLessThan(reyGliderRatio.value * 1.1)
      expect(glide.forward).toBeGreaterThan(reyGliderSpeed.value * scale * 0.93)
      expect(glide.forward).toBeLessThan(reyGliderSpeed.value * scale * 1.07)
      expect(glide.peakLift).toBeLessThanOrEqual(3 + 1e-6)
    }
  })

  it('comes down steeply: a fall he can steer, never a long glide', () => {
    // The owner, 31 December 2026: "He shouldn't be able to glide nearly as far with the hoverboard.
    // He should be able to steer his descents". Whatever he does with the stick, out of a fast
    // run-up too, he covers less than two metres of ground for each metre he comes down.
    expect(reyGliderRatio.value).toBeLessThanOrEqual(1.5)
    for (const pitch of [0, 1, -1]) {
      const glide = fly(G, 12, () => ({ pitch }))
      expect(Math.hypot(glide.x, glide.z) / -glide.y).toBeLessThan(2)
      // Still a braked fall: well under the speed of an open drop of the same length.
      expect(glide.peakSink).toBeLessThan(G * 12 * 0.1)
    }
    // And he can put it where he wants: a held bank brings him round to face the way he came in under five seconds.
    const turn = fly(G, 5, () => ({ steer: 1 }))
    expect(Math.abs(turn.heading)).toBeGreaterThan(Math.PI)
  })

  it('dives faster and steeper, and flares slower with less sink', () => {
    const cruise = fly(G, 10), dive = fly(G, 10, () => ({ pitch: 1 })), flare = fly(G, 10, () => ({ pitch: -1 }))
    expect(dive.forward).toBeGreaterThan(cruise.forward * 1.3)
    expect(dive.sink).toBeGreaterThan(cruise.sink * 1.3)
    expect(dive.pitchRad).toBeLessThan(0)
    expect(flare.forward).toBeLessThan(cruise.forward * 0.5)
    expect(flare.sink).toBeLessThan(cruise.sink * 0.7)
    expect(flare.pitchRad).toBeGreaterThan(0)
  })

  it('turns toward the bank at a rate set by the bank, and pays for it in sink', () => {
    const maxBank = reyGliderBank.value * Math.PI / 180
    // Less than half a turn, so the path is still swinging out to the side.
    const seconds = 2.2 / (1.6 * Math.sin(maxBank))
    const right = fly(G, seconds, () => ({ steer: 1 })), left = fly(G, seconds, () => ({ steer: -1 })), level = fly(G, seconds)
    // Heading 0 faces -Z, and turning right swings it toward +X: by more than half the radius of the turn.
    const radius = reyGliderSpeed.value / (1.6 * Math.sin(maxBank))
    expect(right.x).toBeGreaterThan(radius * 0.5)
    expect(left.x).toBeLessThan(-radius * 0.5)
    expect(right.heading + left.heading).toBeCloseTo(0, 5)
    expect(Math.abs(right.heading) / seconds).toBeLessThanOrEqual(1.6 * Math.sin(maxBank) + 1e-6)
    expect(Math.abs(right.heading) / seconds).toBeGreaterThan(1.6 * Math.sin(maxBank) * 0.8)
    expect(right.sink).toBeGreaterThan(level.sink)
    expect(Math.abs(level.heading)).toBe(0)
  })

  it('rounds out above the ground to a gentle touchdown, rides rising air and survives bad numbers', () => {
    const scale = 1
    // Come down a dive onto a floor 60 m below the start.
    let last = { sink: 0, flare: 0 }
    const q: GliderAeroInput = {
      vx: 0, vy: -6, vz: -20, fx: 0, fz: -1, pitch: 1, bank: 0, maxBank: 0.5, gravity: G, clearance: 60, updraft: 0,
      ratio: reyGliderRatio.value, cruise: reyGliderSpeed.value, diveSink: reyGlideSink.value * 1.5, landSpeed: reyGliderSpeed.value * 0.8, blend: 1,
    }
    const out = newGliderAeroOut()
    while (q.clearance > GLIDER_FOOT_HANDOFF) {
      gliderAero(q, out)
      q.vy += (out.ay - G) * DT; q.vz += out.az * DT
      q.clearance += q.vy * DT
      last = { sink: -q.vy, flare: out.flare }
    }
    expect(last.flare).toBeGreaterThan(0.95)
    expect(last.sink).toBeLessThan(GLIDER_TOUCHDOWN_SINK * scale * 1.5)
    // Slowing for a landing on foot, not still in the dive.
    expect(Math.abs(q.vz)).toBeLessThan(reyGliderSpeed.value * 1.6)

    const still = fly(G, 10).sink
    const q2 = { ...q, vy: -3, vz: -15, pitch: 0, clearance: 300, updraft: 5 }
    for (let t = 0; t < 8; t += DT) { gliderAero(q2, out); q2.vy += (out.ay - G) * DT }
    expect(-q2.vy).toBeLessThan(still - 3)

    expect(ridgeLift(-3, 0, 0.5, 0, 5, G)).toBeGreaterThan(0)
    expect(ridgeLift(3, 0, 0.5, 0, 5, G)).toBe(0)
    expect(ridgeLift(-3, 0, 0.5, 0, 60, G)).toBe(0)
    expect(ridgeLift(-900, 0, 1, 0, 5, G)).toBeLessThanOrEqual(4)
    expect(ridgeLift(NaN, 0, 1, 0, 5, G)).toBe(0)
    expect(gliderAero({ ...q, vy: NaN }, out)).toMatchObject({ ax: 0, ay: 0, az: 0, yawRate: 0 })
    expect(gliderAero({ ...q, blend: 0 }, out)).toMatchObject({ ax: 0, ay: 0, az: 0, yawRate: 0 })
  })
})

describe('overhead board glider on the real rider (#1753)', () => {
  it('opens on held jump from a height, flies at its sink speed, banks into a turn and lands softly on foot', () => {
    const { h, rey, input, tick, upY, finite, writes } = spawn(60)
    const hull = rey.body.collider(0)
    tick(20)
    expect(rey.gliderDeployed).toBe(false)
    input.brakes = true
    tick(Math.round(2.5 / DT))
    expect(rey.gliderDeployed).toBe(true)
    expect(rey.isGliding).toBe(true)
    expect(rey.isHoverboarding).toBe(false)
    expect(rey.wingsOpen).toBe(true)
    expect(rey.gliderSwing).toBe(1)
    // Steady glide: sinking near the set rate and moving ahead near the set speed.
    const cruiseSink = reyGliderSpeed.value / reyGliderRatio.value
    let v = rey.body.linvel()
    expect(-v.y).toBeGreaterThan(cruiseSink * 0.7)
    expect(-v.y).toBeLessThan(cruiseSink * 1.4)
    expect(Math.hypot(v.x, v.z)).toBeGreaterThan(reyGliderSpeed.value * 0.8)

    // Bank right: the body rolls right side down, inside the limit, and the path curves to +X.
    input.x = 1
    tick(Math.round(1.5 / DT))
    expect(rey.gliderBankRad).toBeGreaterThan(reyGliderBank.value * Math.PI / 180 * 0.8)
    expect(rey.gliderBankRad).toBeLessThanOrEqual(reyGliderBank.value * Math.PI / 180 + 1e-6)
    expect(rey.body.linvel().x).toBeGreaterThan(2)
    expect(upY()).toBeGreaterThan(Math.cos(reyGliderBank.value * Math.PI / 180 + 0.15))
    input.x = 0

    // Let go: the board comes down and he falls. Hold again: it opens again.
    input.brakes = false
    tick(12)
    expect(rey.gliderDeployed).toBe(false)
    input.brakes = true
    tick(Math.round(1.2 / DT))
    expect(rey.gliderDeployed).toBe(true)

    // Ride it to the ground.
    let peakImpact = 0, touched = false
    for (let i = 0; i < 40 / DT; i++) {
      const incoming = rey.body.linvel().y
      tick()
      let contact = false
      h.world.contactPairsWith(hull, floor => h.world.contactPair(hull, floor, manifold => {
        if (manifold.numSolverContacts() > 0) contact = true
      }))
      if (contact) { peakImpact = Math.max(peakImpact, -incoming); touched = true }
      if (touched && rey.wheelsGrounded > 0 && Math.abs(rey.body.linvel().y) < 0.2) break
    }
    input.brakes = false
    tick(60)
    expect(touched).toBe(true)
    // Softer than stepping off a ledge at the old hover height.
    expect(peakImpact).toBeLessThan(Math.sqrt(2 * G * reyHoverHeight.value))
    expect(rey.gliderDeployed).toBe(false)
    expect(rey.isHoverboarding).toBe(false)
    expect(upY()).toBeGreaterThan(0.9)
    expect(Math.abs(rey.body.translation().y - REY_REST_HEIGHT)).toBeLessThan(0.1)
    v = rey.body.linvel()
    expect(finite()).toBe(true)
    for (const write of writes) expect(write).not.toHaveBeenCalled()
  })

  it('glides slower and just as flat in light gravity', () => {
    const { rey, input, tick, finite } = spawn(80, 1.62)
    input.brakes = true
    tick(Math.round(9 / DT))
    expect(rey.gliderDeployed).toBe(true)
    const v = rey.body.linvel(), scale = Math.sqrt(1.62 / G)
    const forward = Math.hypot(v.x, v.z)
    expect(forward / -v.y).toBeGreaterThan(reyGliderRatio.value * 0.75)
    expect(forward / -v.y).toBeLessThan(reyGliderRatio.value * 1.25)
    expect(forward).toBeLessThan(reyGliderSpeed.value * scale * 1.2)
    expect(finite()).toBe(true)
  })

  it('comes down onto a live board when the board key was on, still moving', () => {
    const { rey, input, tick, speed, upY, finite, writes } = spawn(30)
    input.special = true
    input.brakes = true
    let opened = false
    for (let i = 0; i < 30 / DT; i++) {
      tick()
      opened ||= rey.gliderDeployed
      // Overhead, the board carries nothing.
      if (rey.gliderDeployed) expect(rey.isHoverboarding).toBe(false)
      if (opened && !rey.gliderDeployed && rey.wheelsGrounded > 0) break
    }
    input.brakes = false
    tick(30)
    expect(opened).toBe(true)
    expect(rey.isHoverboarding).toBe(true)
    expect(rey.wheelsGrounded).toBeGreaterThan(0)
    expect(speed()).toBeGreaterThan(reyGliderSpeed.value * 0.5)
    expect(upY()).toBeGreaterThan(0.85)
    expect(finite()).toBe(true)
    for (const write of writes) expect(write).not.toHaveBeenCalled()
  })

  it('puts both hands on the rails of the board over his head', () => {
    const { rey, input, tick } = spawn(60)
    input.brakes = true
    tick(Math.round(2 / DT))
    expect(rey.gliderSwing).toBe(1)
    const { boardAnchor, leftArm, rightArm, head } = rey.rig
    rey.object.updateMatrixWorld(true)
    const board = boardAnchor.getWorldPosition(new Vector3())
    const crown = head.getWorldPosition(new Vector3())
    // Overhead means above the head joint, in the rider's own frame.
    expect(rey.object.worldToLocal(board.clone()).y).toBeGreaterThan(rey.object.worldToLocal(crown.clone()).y + 0.2)
    expect(rey.hoverboard.object.visible).toBe(true)
    for (const [arm, side] of [[leftArm, -1], [rightArm, 1]] as const) {
      const cuff = boardAnchor.worldToLocal(arm.wrist.getWorldPosition(new Vector3()))
      const grip = gliderGrip(side, new Vector3())
      expect(cuff.distanceTo(grip)).toBeLessThan(0.04)
      // Each hand is on its own side of the span, on the trailing rail of the turned wing.
      expect(cuff.z * side).toBeGreaterThan(0.15)
      expect(cuff.x).toBeLessThan(-0.15)
    }
    // The drawn skin holds on too: its bones are copies of these joints, taken after the pose.
    const bones: Bone[] = []
    rey.rig.object.traverse(node => { if ((node as Bone).isBone) bones.push(node as Bone) })
    expect(bones.length).toBeGreaterThan(0)
    for (const arm of [leftArm, rightArm]) for (const joint of [arm.shoulder, arm.elbow, arm.wrist]) {
      const want = new Matrix4().compose(joint.position, joint.quaternion, joint.scale).elements
      expect(bones.some(bone => bone.matrix.elements.every((e, i) => Math.abs(e - want[i]) < 1e-6))).toBe(true)
    }
    // Let go and the hands come off and the board comes down.
    input.brakes = false
    tick(Math.round(0.8 / DT))
    expect(rey.gliderSwing).toBe(0)
    expect(boardAnchor.position.y).toBeLessThan(0)
  })

  it('swings the board round the body on a bare rig and leaves it alone when closed', () => {
    const rig = new ReyRig()
    onTestFinished(() => rig.dispose())
    const pose = new GliderPose()
    const input = { dt: DT, speed: 12, forwardSpeed: 12, lateralSpeed: 0, verticalSpeed: -3, steer: 0,
      grounded: false, boardBlend: 0, bankRad: 0, glideBlend: 0, towed: false, crouch: 0 }
    rig.update(input)
    const rest = rig.boardAnchor.position.clone()
    pose.apply(rig, 0)
    expect(rig.boardAnchor.position.distanceTo(rest)).toBe(0)
    let far = 0, last = rest.clone()
    for (let i = 0; i < 60; i++) {
      pose.step(DT, true)
      rig.update(input)
      pose.apply(rig, 0.1)
      const p = rig.boardAnchor.position
      expect(Number.isFinite(p.x + p.y + p.z)).toBe(true)
      // No jump from one frame to the next.
      expect(p.distanceTo(last)).toBeLessThan(0.6)
      last = p.clone()
      // It passes outside the body, never through the spine.
      if (p.y > -0.6 && p.y < 0.6) far = Math.max(far, Math.hypot(p.x, p.z))
    }
    expect(pose.blend).toBe(1)
    expect(far).toBeGreaterThan(0.3)
    expect(rig.boardAnchor.position.y).toBeGreaterThan(0.8)
  })
})

describe('settings for the other Rey lanes (#1753)', () => {
  it('offers the grapple reel multiple at the agreed default and range', () => {
    expect(reyGrappleReelMult.def.default).toBe(3)
    expect(reyGrappleReelMult.def.min).toBe(2)
    expect(reyGrappleReelMult.def.max).toBe(4)
    expect(reyPushSpeed.def.default).toBeGreaterThanOrEqual(13)
    expect(reyPushSpeed.def.default).toBeLessThanOrEqual(15)
    expect(reyPushAccel.def.default).toBeGreaterThan(0)
  })
})
