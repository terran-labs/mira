/**
 * Launch mode invariants (issue 922): the standing start of Omega and Cyber.
 *
 * Bugs these catch, each one a thing a player would hit:
 *  1. Launch mode arming by accident: from a single brake hold (which must stay the precision
 *     creep of issue 463), while rolling, in the air, in water or lava, or for a bot.
 *  2. Launch mode not working: a double tap and hold at rest fails to arm, the armed truck
 *     creeps away instead of holding, it does not squat, or releasing the brake does nothing.
 *  3. A launch that moves the truck by anything but its own drive: no launch from an armed
 *     truck whose throttle was never touched.
 *  4. A launch that breaks the truck: a non-finite value, or a truck that does not come to
 *     rest upright afterwards.
 *  5. Another player's copy not showing the armed state its owner sent.
 *
 * Nothing here pins a speed, a time or a distance. Every threshold comes from the registry
 * (shared/launchParams.ts), so retuning the launch moves the expectation with it.
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import {
  launchDoubleTap, launchEnabled, launchSpinTime, launchSquat, launchSquatTime, launchStandstill, launchSurgeTime,
} from '../../shared/launchParams'
import { LaunchState, stepLaunch, type LaunchInput } from '../../src/vehicles/chassis/LaunchControl'
import { Cyber } from '../../src/vehicles/cyber/Cyber'
import { CYBER_CONFIG } from '../../src/vehicles/cyber/params'
import { cyberArches, cyberMaxHubY } from '../../src/vehicles/cyber/shape'
import { Omega } from '../../src/vehicles/omega/Omega'
import { OMEGA_BUILDS } from '../../src/vehicles/omega/omegaChassis'
import { FIXED_DT } from '../../src/core/physics'
import { makeBed, type Bed } from '../vehicles/harness'
import { slope } from '../vehicles/miraScenarios'

afterEach(() => { for (const p of params.all()) params.set(p.def.id, p.def.default) })

type Truck = Omega | Cyber

/** Every build of both trucks, lab-only ones included: none may be left without the invariants. */
const BUILDS: { name: string; make: (bed: Bed, y?: number) => Truck }[] = [
  ...OMEGA_BUILDS.map(b => ({
    name: `Omega ${b.name}`,
    make: (bed: Bed, y = 2.2) => bed.add(new Omega(bed.game, bed.terrain, new THREE.Vector3(0, y, 0), 0, b.id)),
  })),
  ...Object.entries(CYBER_CONFIG).map(([name, id]) => ({
    name: `Cyber ${name}`,
    make: (bed: Bed, y = 2.8) => bed.add(new Cyber(bed.game, bed.terrain, new THREE.Vector3(0, y, 0), 0, undefined, id)),
  })),
]
/** One of each truck, for the scenarios that do not depend on the build. */
const ONE_EACH = BUILDS.filter(b => b.name === 'Omega Standard' || b.name === 'Cyber standard')

const groundSpeed = (t: Truck) => { const v = t.body.linvel(); return Math.hypot(v.x, v.z) }
const upY = (t: Truck) => { const q = t.body.rotation(); return 1 - 2 * (q.x * q.x + q.z * q.z) }
/** How far the nose points up: the world Y share of the body's forward axis (local -Z). */
const noseUp = (t: Truck) => { const q = t.body.rotation(); return -2 * (q.y * q.z - q.w * q.x) }
const finiteBody = (t: Truck) => {
  const p = t.body.translation(), v = t.body.linvel(), w = t.body.angvel(), q = t.body.rotation()
  return [p.x, p.y, p.z, v.x, v.y, v.z, w.x, w.y, w.z, q.x, q.y, q.z, q.w].every(Number.isFinite)
}

/** A truck settled at rest on flat dry ground, driven by its own `input` as a person's would be. */
async function parked(build: typeof BUILDS[number]): Promise<{ bed: Bed; t: Truck }> {
  const bed = await makeBed()
  const t = build.make(bed)
  t.isLocal = false
  bed.run(2)
  return { bed, t }
}

/** Tap the brake, let go, press again and keep holding, all well inside the registry's window. */
function doubleTapAndHold(bed: Bed, t: Truck): void {
  const gap = launchDoubleTap.value / 4
  t.input.brakes = true; bed.run(gap)
  t.input.brakes = false; bed.run(gap)
  t.input.brakes = true; bed.run(2 * FIXED_DT)
}

describe('launch mode: the gesture (chassis/LaunchControl.ts)', () => {
  const dt = FIXED_DT
  const input = (over: Partial<LaunchInput> = {}): LaunchInput => ({ brakes: false, throttle: 0, human: true, ready: true, wet: false, speed: 0, ...over })
  const run = (s: LaunchState, seconds: number, i: LaunchInput) => { for (let n = Math.round(seconds / dt); n > 0; n--) stepLaunch(s, i, dt) }
  const tap = (s: LaunchState, over: Partial<LaunchInput> = {}) => {
    const gap = launchDoubleTap.value / 4
    run(s, gap, input({ ...over, brakes: true })); run(s, gap, input(over)); run(s, 2 * dt, input({ ...over, brakes: true }))
  }

  it('arms on a double tap and hold at rest, and on nothing less', () => {
    const armed = new LaunchState(); tap(armed)
    expect(armed.armed).toBe(true)

    const single = new LaunchState(); run(single, 3, input({ brakes: true }))
    expect(single.armed).toBe(false)

    // Two presses further apart than the window are two separate brake presses.
    const slow = new LaunchState()
    run(slow, 0.05, input({ brakes: true })); run(slow, launchDoubleTap.value + 0.1, input()); run(slow, 1, input({ brakes: true }))
    expect(slow.armed).toBe(false)
  })

  it('does not arm while rolling, off the ground, in liquid, with throttle held, for a bot, or switched off', () => {
    const cases: Partial<LaunchInput>[] = [
      { speed: launchStandstill.value * 2 }, { ready: false }, { wet: true }, { throttle: 1 }, { throttle: -1 }, { human: false },
    ]
    for (const over of cases) {
      const s = new LaunchState(); tap(s, over)
      expect(s.armed, JSON.stringify(over)).toBe(false)
      expect(s.holding).toBe(false)
      expect(s.forceScale).toBe(1)
    }
    launchEnabled.value = false
    const off = new LaunchState(); tap(off)
    expect(off.armed).toBe(false)
  })

  it('launches only once the throttle has been touched, the moment the brake comes off', () => {
    const quiet = new LaunchState(); tap(quiet)
    run(quiet, 1, input({ brakes: true }))
    stepLaunch(quiet, input(), dt)
    expect(quiet.launched).toBe(false)
    expect(quiet.armed).toBe(false)
    expect(quiet.pedal).toBe(0)

    const go = new LaunchState(); tap(go)
    // A tap of throttle is enough: the motor keeps spinning up with the pedal released.
    run(go, 0.1, input({ brakes: true, throttle: 1 }))
    run(go, launchSpinTime.value, input({ brakes: true }))
    expect(go.spin).toBe(1)
    expect(go.phase).toBe(3)
    stepLaunch(go, input(), dt)
    expect(go.launched).toBe(true)
    expect(go.forceScale).toBeGreaterThanOrEqual(1)
    expect(go.pedal).toBeGreaterThan(0)
    // The surge ends by itself and leaves nothing behind.
    run(go, launchSurgeTime.value + 0.1, input())
    expect(go.pedal).toBe(0)
    expect(go.forceScale).toBe(1)
    expect(go.gripScale).toBe(1)
  })

  it('disarms when the armed truck is pushed, lifted or flooded, and the brake ends a surge', () => {
    for (const over of [{ speed: launchStandstill.value * 2 }, { ready: false }, { wet: true }] as Partial<LaunchInput>[]) {
      const s = new LaunchState(); tap(s)
      run(s, 0.2, input({ brakes: true, throttle: 1 }))
      stepLaunch(s, input({ brakes: true, throttle: 1, ...over }), dt)
      expect(s.armed, JSON.stringify(over)).toBe(false)
      stepLaunch(s, input(over), dt)
      expect(s.launched).toBe(false)
    }
    const s = new LaunchState(); tap(s)
    run(s, 0.3, input({ brakes: true, throttle: 1 }))
    stepLaunch(s, input({ throttle: 1 }), dt)
    expect(s.launched).toBe(true)
    stepLaunch(s, input({ throttle: 1, brakes: true }), dt)
    expect(s.forceScale).toBe(1)
    expect(s.pedal).toBe(0)
  })

  it('trembles only the drawn body while the armed motor spins, and leaves it exactly where it was', () => {
    const s = new LaunchState()
    let offset = 0
    for (let i = 0; i < 30; i++) offset += s.trembleStep(i / 60)
    expect(offset).toBe(0)
    tap(s); run(s, 0.3, input({ brakes: true, throttle: 1 }))
    let moved = false
    for (let i = 0; i < 60; i++) { offset += s.trembleStep(i / 60); moved ||= offset !== 0 }
    expect(moved).toBe(true)
    stepLaunch(s, input({ throttle: 1 }), dt)
    offset += s.trembleStep(2)
    expect(Math.abs(offset)).toBeLessThan(1e-12)
    // A Zorb, a rescue or a hidden stretch drops the state between two drawn frames: the next one drawn still
    // takes off what the last one put on.
    s.reset()
    tap(s); run(s, 0.3, input({ brakes: true, throttle: 1 }))
    offset += s.trembleStep(0.1)
    expect(Math.abs(offset)).toBeGreaterThan(1e-9)
    s.reset()
    offset += s.trembleStep(9)
    expect(Math.abs(offset)).toBeLessThan(1e-12)
  })

  it('stays finite whatever it is given', () => {
    const s = new LaunchState()
    for (const bad of [NaN, Infinity, -Infinity]) {
      tap(s, { throttle: bad, speed: bad })
      stepLaunch(s, input({ brakes: true, throttle: bad, speed: bad }), bad)
      stepLaunch(s, input({ throttle: bad, speed: bad }), dt)
      for (const v of [s.squat, s.spin, s.surge, s.pedal, s.forceScale, s.gripScale, s.surgeLevel, s.drop(0.3), s.drop(bad), s.frontDrop(0.3), s.frontDrop(bad), s.trembleStep(bad), s.trembleStep(1)]) expect(Number.isFinite(v)).toBe(true)
    }
  })

  it('a copy of another player\'s truck takes armed from its owner and launches when the brake comes off', () => {
    const s = new LaunchState()
    s.remote = false
    tap(s)
    expect(s.armed).toBe(false)
    s.remote = true
    stepLaunch(s, input({ brakes: true }), dt)
    expect(s.armed).toBe(true)
    run(s, 0.3, input({ brakes: true, throttle: 1 }))
    s.remote = false
    stepLaunch(s, input({ throttle: 1 }), dt)
    expect(s.launched).toBe(true)
    // The owner disarming with the brake still held disarms the copy with no launch.
    const d = new LaunchState(); d.remote = true
    stepLaunch(d, input({ brakes: true }), dt)
    d.remote = false
    stepLaunch(d, input({ brakes: true }), dt)
    expect(d.armed).toBe(false)
    expect(d.launched).toBe(false)
  })
})

describe('launch mode on the trucks', () => {
  for (const build of BUILDS) it(`${build.name}: arms at rest, squats and holds, launches under its own drive and rests upright`, async () => {
    const { bed, t } = await parked(build)
    const still = launchStandstill.value
    expect(groundSpeed(t)).toBeLessThan(still)
    const restY = t.body.translation().y, startZ = t.body.translation().z
    const restPitch = noseUp(t)

    doubleTapAndHold(bed, t)
    expect(t.launch.armed).toBe(true)

    // Armed with the throttle down it stands on its brakes (no creep) and sits lower than it rested.
    t.input.y = 1
    let finite = true, heldSpeed = 0
    bed.run(Math.max(launchSquatTime.value, launchSpinTime.value) + 0.5, () => {
      finite &&= finiteBody(t); heldSpeed = Math.max(heldSpeed, groundSpeed(t))
    })
    expect(t.launch.armed).toBe(true)
    expect(t.creeping).toBe(false)
    expect(heldSpeed).toBeLessThan(still)
    expect(launchSquat.value).toBeGreaterThan(0)
    if (t instanceof Cyber) {
      const pitch = noseUp(t)
      const drop = (front: boolean) => {
        const offset = t.wheels.find(w => w.front === front)!.axle * t.hubZ
        return restY - t.body.translation().y + offset * (restPitch - pitch)
      }
      expect(drop(false)).toBeGreaterThan(0)
      expect(drop(true)).toBeGreaterThan(drop(false))
      expect(pitch).toBeLessThan(0)
      if (t.config === CYBER_CONFIG.standard) {
        const arches = cyberArches(t.config)
        for (const wheel of t.wheels) {
          const z = -wheel.axle * t.hubZ
          const hub = (t.wheelRadius - t.body.translation().y + pitch * z) / upY(t)
          expect(hub).toBeLessThanOrEqual(cyberMaxHubY(arches, t.build.shape.ground, z, t.wheelRadius))
        }
        const { center, half } = t.chassis.skid
        expect(t.body.translation().y + (center.y - half.y) * upY(t) - (center.z - half.z) * pitch).toBeGreaterThan(0)
      }
    } else expect(noseUp(t)).toBeGreaterThan(restPitch + 0.002)
    expect(Math.abs(t.body.translation().z - startZ)).toBeLessThan(0.5)

    // The brake comes off: it leaves forward (local forward is -Z), faster than standing still.
    t.input.brakes = false
    let launched = false
    bed.run(launchSurgeTime.value, () => { finite &&= finiteBody(t); launched ||= t.launch.launched })
    expect(launched).toBe(true)
    expect(groundSpeed(t)).toBeGreaterThan(still)
    expect(t.body.translation().z).toBeLessThan(startZ - 1)

    // Drive on, lift off, brake to a stop: finite throughout and upright at rest, back at its own ride height.
    bed.run(2, () => { finite &&= finiteBody(t) })
    t.input.y = 0; t.input.brakes = true
    bed.run(8, () => { finite &&= finiteBody(t) })
    t.input.brakes = false
    bed.run(2, () => { finite &&= finiteBody(t) })
    expect(finite).toBe(true)
    expect(upY(t)).toBeGreaterThan(0.95)
    expect(groundSpeed(t)).toBeLessThan(still)
    expect(t.launch.armed).toBe(false)
    expect(Math.abs(t.body.translation().y - restY)).toBeLessThan(0.05)
  })

  for (const build of ONE_EACH) {
    it(`${build.name}: an idle launch pedal leaves reverse available`, async () => {
      const { bed, t } = await parked(build)
      const startZ = t.body.translation().z
      t.input.y = -1
      bed.run(1)
      // Forward is local -Z. Reverse must take the truck out of its standstill in +Z.
      expect(t.body.linvel().z).toBeGreaterThan(launchStandstill.value)
      expect(t.body.translation().z).toBeGreaterThan(startZ)
    })

    it(`${build.name}: a single brake hold with throttle is still the precision creep`, async () => {
      const { bed, t } = await parked(build)
      t.input.brakes = true; t.input.y = 1
      bed.run(1.5)
      expect(t.launch.armed).toBe(false)
      expect(t.creeping).toBe(true)
    })

    it(`${build.name}: armed with the throttle never touched, releasing the brake moves nothing`, async () => {
      const { bed, t } = await parked(build)
      const startZ = t.body.translation().z
      doubleTapAndHold(bed, t)
      bed.run(1)
      expect(t.launch.armed).toBe(true)
      t.input.brakes = false
      let launched = false
      bed.run(2, () => { launched ||= t.launch.launched })
      expect(launched).toBe(false)
      expect(Math.abs(t.body.translation().z - startZ)).toBeLessThan(0.2)
    })

    it(`${build.name}: a tapped throttle still launches when the brake comes off`, async () => {
      const { bed, t } = await parked(build)
      const startZ = t.body.translation().z
      doubleTapAndHold(bed, t)
      t.input.y = 1; bed.run(0.1)
      t.input.y = 0; bed.run(launchSpinTime.value)
      t.input.brakes = false
      bed.run(launchSurgeTime.value)
      expect(t.body.translation().z).toBeLessThan(startZ - 0.5)
      expect(finiteBody(t)).toBe(true)
    })

    it(`${build.name}: nothing arms or surges in the air`, async () => {
      const bed = await makeBed()
      const t = build.make(bed, 60)
      t.isLocal = false
      let armed = false, scaled = false
      const watch = () => { armed ||= t.launch.armed; scaled ||= t.launch.forceScale !== 1 || t.launch.pedal !== 0 }
      bed.run(0.3, watch)
      const gap = launchDoubleTap.value / 4
      t.input.brakes = true; bed.run(gap, watch)
      t.input.brakes = false; bed.run(gap, watch)
      t.input.brakes = true; bed.run(0.2, watch)
      t.input.y = 1; bed.run(0.5, watch)
      t.input.brakes = false; bed.run(0.5, watch)
      expect(armed).toBe(false)
      expect(scaled).toBe(false)
    })

    for (const liquid of ['water', 'lava'] as const) it(`${build.name}: nothing arms in ${liquid}`, async () => {
      const bed = await makeBed()
      bed.terrain.liquidHeightAt = () => 0.6
      bed.terrain.liquidKindAt = () => liquid
      const t = build.make(bed)
      t.isLocal = false
      let armed = false, scaled = false
      const watch = () => { armed ||= t.launch.armed; scaled ||= t.launch.forceScale !== 1 || t.launch.pedal !== 0 }
      bed.run(4, watch)
      // Hold it still on the brake first, so only the liquid stands between it and arming.
      t.input.brakes = true; bed.run(3, watch)
      t.input.brakes = false; bed.run(launchDoubleTap.value / 4, watch)
      t.input.brakes = true; bed.run(launchDoubleTap.value / 4, watch)
      t.input.brakes = false; bed.run(launchDoubleTap.value / 4, watch)
      t.input.brakes = true; bed.run(0.3, watch)
      t.input.y = 1; bed.run(1, watch)
      t.input.brakes = false; bed.run(1, watch)
      expect(armed).toBe(false)
      expect(scaled).toBe(false)
      expect(finiteBody(t)).toBe(true)
    })

    // The bed's gravity is tilted, so the truck faces up a rising slope (positive) or down a falling one.
    for (const deg of [12, -12]) it(`${build.name}: holds armed on a ${Math.abs(deg)} degree slope and launches ${deg > 0 ? 'uphill' : 'downhill'} finite and upright`, async () => {
      const { bed, t } = await parked(build)
      const still = launchStandstill.value
      slope(bed, deg)
      // Stand on the brake until the slope has stopped moving it, then lift: the tap after stopping is the first press.
      t.input.brakes = true; bed.run(2)
      t.input.brakes = false; bed.run(launchDoubleTap.value + 0.1)
      expect(groundSpeed(t)).toBeLessThan(still)
      const startZ = t.body.translation().z
      doubleTapAndHold(bed, t)
      expect(t.launch.armed).toBe(true)
      t.input.y = 1
      let finite = true, heldSpeed = 0
      bed.run(launchSpinTime.value + 0.5, () => { finite &&= finiteBody(t); heldSpeed = Math.max(heldSpeed, groundSpeed(t)) })
      expect(t.launch.armed).toBe(true)
      expect(heldSpeed).toBeLessThan(still)
      expect(Math.abs(t.body.translation().z - startZ)).toBeLessThan(0.5)
      t.input.brakes = false
      let launched = false
      bed.run(launchSurgeTime.value + 1, () => { finite &&= finiteBody(t); launched ||= t.launch.launched })
      expect(launched).toBe(true)
      expect(t.body.translation().z).toBeLessThan(startZ - 1)
      t.input.y = 0; t.input.brakes = true
      bed.run(8, () => { finite &&= finiteBody(t) })
      expect(finite).toBe(true)
      expect(upY(t)).toBeGreaterThan(0.95)
    })

    it(`${build.name}: a bot never arms`, async () => {
      const { bed, t } = await parked(build)
      t.botDriven = true
      doubleTapAndHold(bed, t)
      bed.run(0.5)
      expect(t.launch.armed).toBe(false)
    })
  }
})
