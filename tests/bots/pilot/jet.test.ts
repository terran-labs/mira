/**
 * Jet pilot in hover mode on real Rapier with the real Jet. Every test logs its measurements
 * ("jet pilot:" lines) so a run reports times and errors, not only pass or fail.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { FIXED_DT, initPhysics } from '../../../src/core/physics'
import { Jet } from '../../../src/vehicles/Jet'
import { Mind } from '../../../src/bots/mind/Mind'
import { createNavigator } from '../../../src/bots/nav'
import { params } from '../../../shared/params'
import { createJetPilot } from '../../../src/bots/pilot/jet'
import type { DriveGoal, Pilot, PilotStatus } from '../../../src/bots/pilot/types'
import { ridge, surfaceOf, testWorld, type HeightFn, type TestWorld } from './world'

beforeAll(initPhysics)
/** Body origin height when the jet rests on its landing gear; clearance is measured from here. */
const GEAR = 1.3
const report = (name: string, values: Record<string, number | string | boolean>) =>
  console.log(`jet pilot: ${name}: ` + Object.entries(values).map(([k, v]) => `${k} ${typeof v === 'number' ? +v.toFixed(2) : v}`).join(', '))

interface Flight { w: TestWorld; v: Jet; pilot: Pilot; t: number; status: PilotStatus }
function launch(height: HeightFn, at: THREE.Vector3, heading = 0, size = 800): Flight {
  const w = testWorld(height, size), v = new Jet(w.game, w.terrain, at, heading); v.isLocal = false
  const pilot = createJetPilot(v, w.terrain)
  return { w, v, pilot, t: 0, status: { stuckFor: 0, airborne: false, flipped: false } }
}
const where = (f: Flight) => f.v.body.translation()
const agl = (f: Flight) => { const p = where(f); return p.y - surfaceOf(f.w.terrain, p.x, p.z) }
const up = (f: Flight) => new THREE.Vector3(0, 1, 0).applyQuaternion(f.v.body.rotation())
const distTo = (f: Flight, g: { x: number; z: number }) => { const p = where(f); return Math.hypot(g.x - p.x, g.z - p.z) }
/** Step until `until` is true or `seconds` pass; `each` sees every step. Returns seconds flown. */
function fly(f: Flight, goal: DriveGoal, seconds: number, until?: () => boolean, each?: () => void): number {
  const start = f.t
  for (let i = 0; i < seconds / FIXED_DT; i++) {
    f.status = f.w.step(f.v, f.pilot, goal); f.t += FIXED_DT; each?.()
    if (until?.()) break
  }
  return f.t - start
}

describe('jet pilot, hover mode', () => {
  it('stays clear through successive steep ridges on a long flight', () => {
    const hill = (x: number, z: number) => Math.max(0, 90 - Math.abs(z + 100) * 1.8 - Math.abs(x) * .4,
      100 - Math.abs(z + 270) * 2 - Math.abs(x - 40) * .5)
    const f = launch(hill, new THREE.Vector3(0, 32, 180))
    const goal = { x: 0, z: -390, speed: 35, special: true }
    try {
      let minHeight = Infinity, flew = false
      fly(f, goal, 100, () => where(f).z < -330, () => {
        minHeight = Math.min(minHeight, agl(f))
        flew ||= f.v.input.special
      })
      expect(flew).toBe(true)
      expect(minHeight).toBeGreaterThan(GEAR)
      expect(where(f).z).toBeLessThan(-330)
    } finally { f.w.free() }
  })

  it.each([['inverted', Math.PI, 0], ['nose down', 0, -1.1]] as const)('leaves a steep hillside after %s contact', (_, roll, pitch) => {
    const hill = (x: number, z: number) => Math.max(0, 70 - Math.abs(z + 25) * 1.4 - Math.abs(x) * .2)
    const f = launch(hill, new THREE.Vector3(0, hill(0, 0) + GEAR, 0))
    try {
      f.v.body.setRotation(new THREE.Quaternion().setFromEuler(new THREE.Euler(pitch, 0, roll)), true)
      f.v.body.setLinvel({ x: 3, y: 0, z: 0 }, true)
      const goal = { x: 0, z: -800, speed: 30, special: true }
      let flewClear = false
      fly(f, goal, 90, () => where(f).z < -100 && flewClear, () => {
        if (up(f).y > .7 && agl(f) > GEAR && f.v.input.special) flewClear = true
      })
      report(String(_), { endZ: where(f).z, clearance: agl(f), up: up(f).y, flewClear })
      expect(where(f).z).toBeLessThan(-100)
      expect(flewClear).toBe(true)
    } finally { f.w.free() }
  })

  it('takes off from rest, holds altitude within 3 m over a ridge and keeps clear of the ground', () => {
    const f = launch(ridge(-120, 15, 40), new THREE.Vector3(0, GEAR + .3, 0))
    const goal: DriveGoal = { x: 0, z: -260, speed: 15 }
    // Rest on the gear first: it should report itself on the ground.
    expect(f.status.airborne).toBe(false)
    const takeoff = fly(f, goal, 20, () => agl(f) > 11)
    expect(f.status.airborne).toBe(true)
    let worst = 0, minClear = Infinity, maxTilt = 0, maxGround = 0, speedSum = 0, n = 0
    // Cruise from 15 m before the ridge foot to 60 m past its crest.
    const cruise = fly(f, goal, 60, () => where(f).z < -200, () => {
      const p = where(f)
      if (p.z < -30) { worst = Math.max(worst, Math.abs(agl(f) - 12)); speedSum += Math.hypot(f.v.body.linvel().x, f.v.body.linvel().z); n++ }
      minClear = Math.min(minClear, agl(f) - GEAR)
      maxTilt = Math.max(maxTilt, Math.acos(Math.min(1, up(f).y)) * 180 / Math.PI)
      maxGround = Math.max(maxGround, f.w.terrain.heightAt(p.x, p.z))
    })
    report('ridge', { takeoffTo11m_s: takeoff, cruise_s: cruise, ridgePeak_m: maxGround, worstAltitudeError_m: worst, minClearance_m: minClear, meanSpeed: speedSum / n, maxTilt_deg: maxTilt })
    expect(maxGround).toBeGreaterThan(14)
    expect(worst).toBeLessThan(3)
    expect(minClear).toBeGreaterThan(1)
    expect(speedSum / n).toBeGreaterThan(13)
    expect(f.status.stuckFor).toBe(0)
    f.w.free()
  })

  it('reaches a point 200 m away, then one behind it, facing the way it flies', () => {
    const f = launch(() => 0, new THREE.Vector3(0, GEAR + .3, 0))
    const a = { x: 0, z: -200 }, b = { x: 40, z: 60 }
    const tA = fly(f, { ...a, speed: 15 }, 40, () => distTo(f, a) < 5)
    expect(distTo(f, a)).toBeLessThan(5)
    let minClear = Infinity, misaligned = 0, samples = 0
    const tB = fly(f, { ...b, speed: 15 }, 60, () => distTo(f, b) < 5, () => {
      minClear = Math.min(minClear, agl(f) - GEAR)
      const v = f.v.body.linvel(), s = Math.hypot(v.x, v.z)
      if (s > 10) {
        const fw = new THREE.Vector3(0, 0, -1).applyQuaternion(f.v.body.rotation())
        samples++; if ((fw.x * v.x + fw.z * v.z) / (Math.hypot(fw.x, fw.z) * s) < Math.cos(20 * Math.PI / 180)) misaligned++
      }
    })
    report('two points', { toA_s: tA, toB_s: tB, minClearance_m: minClear, shareOfFastFlightNoseOver20degOffTrack: misaligned / samples })
    expect(distTo(f, b)).toBeLessThan(5)
    expect(tA).toBeLessThan(25); expect(tB).toBeLessThan(35)
    expect(minClear).toBeGreaterThan(1)
    expect(misaligned / samples).toBeLessThan(.15)
    f.w.free()
  })

  it('stops inside the radius and holds there for 10 seconds', () => {
    const f = launch(ridge(-100, 10, 40), new THREE.Vector3(0, GEAR + .3, 0))
    const goal: DriveGoal = { x: 0, z: -200, speed: 15, stopWithin: 4 }
    const arrive = fly(f, goal, 60, () => distTo(f, goal) < 4)
    expect(distTo(f, goal)).toBeLessThan(4)
    let worst = 0, altErr = 0, maxSpeed = 0
    fly(f, goal, 10, undefined, () => {
      worst = Math.max(worst, distTo(f, goal)); altErr = Math.max(altErr, Math.abs(agl(f) - 12))
      maxSpeed = Math.max(maxSpeed, new THREE.Vector3().copy(f.v.body.linvel()).length())
    })
    report('stop and hold', { arrive_s: arrive, worstDistanceIn10s_m: worst, distanceAfter10s_m: distTo(f, goal), worstAltitudeError_m: altErr, maxSpeedWhileHolding: maxSpeed, stuckFor: f.status.stuckFor })
    expect(worst).toBeLessThan(4)
    expect(altErr).toBeLessThan(1.5)
    expect(f.status.stuckFor).toBe(0)
    f.w.free()
  })

  it('honours goal.altitude and treats liquid as the surface', () => {
    // Sea floor 30 m down, water at 0: 8 m above the water, not 8 m above the floor.
    const f = launch(() => -30, new THREE.Vector3(0, 10, 0), 0, 800)
    f.w.terrain.liquidHeightAt = () => 0
    const goal: DriveGoal = { x: 0, z: -120, speed: 12, altitude: 8, stopWithin: 4 }
    fly(f, goal, 30, () => distTo(f, goal) < 4)
    let worst = 0
    fly(f, goal, 5, undefined, () => { worst = Math.max(worst, Math.abs(where(f).y - 8)) })
    report('over water', { worstAltitudeError_m: worst })
    expect(worst).toBeLessThan(1.5)
    f.w.free()
  })

  it('turns round from a 180 degree heading error', () => {
    // Facing +Z (heading pi); the goal is 150 m toward -Z.
    const f = launch(() => 0, new THREE.Vector3(0, 12, 0), Math.PI)
    const goal = { x: 0, z: -150 }
    let turned = NaN
    const t = fly(f, { ...goal, speed: 15 }, 40, () => distTo(f, goal) < 5, () => {
      // Heading only: the nose also leans down while it accelerates.
      const fw = new THREE.Vector3(0, 0, -1).applyQuaternion(f.v.body.rotation())
      if (Number.isNaN(turned) && -fw.z / Math.hypot(fw.x, fw.z) > Math.cos(20 * Math.PI / 180)) turned = f.t
    })
    report('180 degree heading error', { noseWithin20degOfGoal_s: turned, reached_s: t })
    expect(distTo(f, goal)).toBeLessThan(5)
    // Full yaw settles at about 37 degrees a second, so 160 degrees takes at least 4.3 s.
    expect(turned).toBeLessThan(6.5)
    f.w.free()
  })

  it('recovers from a tumble without hitting the ground and reports it was flipped', () => {
    const f = launch(() => 0, new THREE.Vector3(0, 25, 0))
    // Nearly inverted (150 degrees of roll), spinning.
    f.v.body.setRotation(new THREE.Quaternion().setFromEuler(new THREE.Euler(.3, 1, 2.6)), true)
    f.v.body.setAngvel({ x: 1, y: .5, z: -1.5 }, true)
    const goal: DriveGoal = { x: 30, z: -30, speed: 10, stopWithin: 4 }
    fly(f, goal, FIXED_DT)
    expect(f.status.flipped).toBe(true)
    let minClear = Infinity
    const upright = fly(f, goal, 10, () => up(f).y > .95, () => { minClear = Math.min(minClear, agl(f) - GEAR) })
    const arrive = fly(f, goal, 30, () => distTo(f, goal) < 4, () => { minClear = Math.min(minClear, agl(f) - GEAR) })
    report('tumble', { upright_s: upright, thenArrive_s: arrive, minClearance_m: minClear })
    expect(upright).toBeLessThan(3)
    expect(f.status.flipped).toBe(false)
    expect(minClear).toBeGreaterThan(1)
    expect(distTo(f, goal)).toBeLessThan(4)
    f.w.free()
  })

  it('special: forward flight over a ridge is faster than hover and ends in a hover stop', () => {
    const leg = (special: boolean) => {
      const f = launch(ridge(-500, 40, 60), new THREE.Vector3(0, GEAR + .3, 0), 0, 2400)
      const goal: DriveGoal = { x: 300, z: -900, speed: 15, stopWithin: 4, special }
      let flying = 0, minClear = Infinity, flightMin = Infinity
      const t = fly(f, goal, 120, () => distTo(f, goal) < 4 && f.v.body.linvel().y ** 2 + f.v.body.linvel().x ** 2 + f.v.body.linvel().z ** 2 < 1, () => {
        if (f.v.input.special) { flying += FIXED_DT; flightMin = Math.min(flightMin, agl(f)) }
        if (f.t > 3) minClear = Math.min(minClear, agl(f) - GEAR)
      })
      const end = distTo(f, goal); f.w.free()
      return { t, flying, minClear, flightMin, end }
    }
    const hover = leg(false), wings = leg(true)
    report('forward flight 950 m over a 40 m ridge', { hover_s: hover.t, wings_s: wings.t, secondsOnWings: wings.flying, lowestOnWings_m: wings.flightMin, minClearanceAfterTakeoff_m: wings.minClear, endDistance_m: wings.end })
    expect(wings.flying).toBeGreaterThan(15)
    expect(wings.t).toBeLessThan(hover.t * .75)
    expect(wings.flightMin).toBeGreaterThan(12)
    expect(wings.minClear).toBeGreaterThan(5)
    expect(wings.end).toBeLessThan(4)
  }, 30000) // Two long flights; five seconds is not enough on a loaded machine.

  it('special: a sharp change of goal in forward flight turns in hover and flies on', () => {
    const f = launch(() => 0, new THREE.Vector3(0, GEAR + .3, 0), 0, 2400)
    fly(f, { x: 0, z: -1000, speed: 15, special: true }, 20)
    expect(f.v.input.special).toBe(true)
    const goal: DriveGoal = { x: 700, z: -300, speed: 15, stopWithin: 4, special: true }
    let minClear = Infinity, relaunched = NaN, wasHover = false
    const t = fly(f, goal, 90, () => distTo(f, goal) < 4, () => {
      minClear = Math.min(minClear, agl(f) - GEAR)
      if (!f.v.input.special) wasHover = true
      else if (wasHover && Number.isNaN(relaunched)) relaunched = f.t
    })
    report('forward flight sharp turn', { reached_s: t, relaunchedOnWingsAt_s: relaunched, minClearance_m: minClear })
    expect(wasHover).toBe(true)
    expect(relaunched).toBeGreaterThan(0)
    expect(minClear).toBeGreaterThan(8)
    expect(distTo(f, goal)).toBeLessThan(4)
    f.w.free()
  }, 30000) // A long flight; five seconds is not enough on a loaded machine.

  it('writes the same input for the same state and resets cleanly', () => {
    const run = () => {
      const f = launch(() => 0, new THREE.Vector3(0, GEAR + .3, 0))
      fly(f, { x: 20, z: -40, speed: 10 }, 5); const p = where(f), out = [p.x, p.y, p.z, f.v.input.x, f.v.input.y, f.v.input.z, f.v.input.w]
      f.pilot.reset(); expect(f.pilot.drive({ x: 0, z: 0, speed: 0 }, f.v.input, FIXED_DT).stuckFor).toBe(0)
      f.w.free(); return out
    }
    expect(run()).toEqual(run())
  })
})


it('a planned long leg actually uses forward flight', () => {
  const w = testWorld(() => 0, 2400, 12)
  const v = new Jet(w.game, w.terrain, new THREE.Vector3(0, 2, 0), 0); v.isLocal = false
  const navigator = createNavigator(w.terrain), pilot = createJetPilot(v, w.terrain)
  const mind = new Mind(v, w.terrain, pilot, { seed: 'flight-route', navigator })
  const before = params.get('bots.jetForwardFlight')!.value
  params.set('bots.jetForwardFlight', true)
  mind.hold({ x: 0, z: -950 }, 8, 120)
  let flying = 0, flipped = 0, worst = 0
  try {
    for (let i = 0; i < 4000; i++) {
      mind.step(FIXED_DT, v.input); v.fixedUpdate(FIXED_DT); w.world.step(); v.postPhysics(FIXED_DT)
      if (v.input.special) flying += FIXED_DT
      if (new THREE.Vector3(0, 1, 0).applyQuaternion(v.body.rotation()).y < 0.2) flipped += FIXED_DT
      // Arrival: over the last 20 s it stays inside the hold (8 m), rather than swinging round it.
      if (i >= 3000) worst = Math.max(worst, Math.hypot(v.body.translation().x, v.body.translation().z + 950))
    }
    expect(flying).toBeGreaterThan(1)
    expect(flipped).toBe(0)
    expect(worst).toBeLessThan(8)
  } finally { params.set('bots.jetForwardFlight', before); navigator.dispose(); w.free() }
}, 30000)


it('commands the same torque for equivalent principal inertia bases', () => {
  const f = launch(() => 0, new THREE.Vector3(0, 14, 0), 0)
  try {
    f.v.body.setRotation(new THREE.Quaternion().setFromEuler(new THREE.Euler(.04, .02, -.03)), true)
    const body = f.v.body, moments = body.principalInertia()
    const frame = new THREE.Quaternion().copy(body.principalInertiaLocalFrame())
      .multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2))
    // Permuting principal axes changes the representation, not the physical body.
    const equivalent = new Proxy(body, { get(target, key) {
      if (key === 'principalInertia') return () => ({ x: moments.y, y: moments.x, z: moments.z })
      if (key === 'principalInertiaLocalFrame') return () => frame
      const value = Reflect.get(target, key)
      return typeof value === 'function' ? value.bind(target) : value
    } })
    const other = createJetPilot({ body: equivalent } as Jet, f.w.terrain)
    const first = { ...f.v.input }, second = { ...f.v.input }
    const goal = { x: 1, z: -20, speed: 3, altitude: 14 }
    f.pilot.drive(goal, first, FIXED_DT); other.drive(goal, second, FIXED_DT)
    for (const axis of ['x', 'y', 'z', 'w'] as const) expect(second[axis]).toBeCloseTo(first[axis], 8)
  } finally { f.w.free() }
})

// A filmed timeline's height rule (DriveGoal.heightRule, bots/choreo.ts, issue 535). Bugs caught: a
// rule that does not let a jet below the pilot's own terrain margin (a formation lifted into the
// clouds); one that flies it into the ground; one that sticks after the cue that set it ends.
it('flies at a height rule only while the goal carries it, never into the ground', () => {
  const f = launch(() => 0, new THREE.Vector3(0, 30, 1400), 0, 3200)
  const goal: DriveGoal = { x: 0, z: -1500, speed: 40, special: true, keepWings: true, matchSpeed: 40, targetAltitudeY: 5 }
  try {
    const phase = (seconds: number) => {
      let sum = 0, n = 0, lowest = Infinity
      fly(f, goal, seconds, undefined, () => { if (f.v.input.special) { sum += agl(f); n++ } lowest = Math.min(lowest, agl(f)) })
      // The last ten seconds, once settled.
      let late = 0, m = 0
      fly(f, goal, 10, undefined, () => { late += agl(f); m++; lowest = Math.min(lowest, agl(f)) })
      return { mean: late / m, lowest, winged: n > 0 || f.v.input.special }
    }
    const own = phase(15)
    goal.heightRule = { floor: 'below', clearance: 5 }
    const ruled = phase(10)
    goal.heightRule = undefined
    const back = phase(10)
    report('height rule', { own: own.mean, ruled: ruled.mean, back: back.mean, lowestRuled: ruled.lowest })
    expect(ruled.winged, 'still in winged flight').toBe(true)
    expect(ruled.mean, 'below the pilot\'s own margin with the rule').toBeLessThan(own.mean - 4)
    expect(ruled.lowest, 'never into the ground').toBeGreaterThan(GEAR)
    expect(back.mean, 'the pilot\'s own margin once the rule is gone').toBeGreaterThan(ruled.mean + 4)
  } finally { f.w.free() }
}, 60_000)
