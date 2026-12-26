/**
 * The shared chassis (src/vehicles/chassis/): what must stay true for any vehicle that plugs in.
 * Bugs these catch: a tyre ray layout that leaves the tread off its own circle; a ridge under the
 * front of a tyre that the contact ignores; a hard landing that a spring lets through the ground or
 * turns into a launch; a tyre size that lifts a wheel through its arch; steering that loses its
 * slow-speed lock or chokes harder than the first truck at speed; an airborne gyro that pitches
 * the wrong way; a thruster pack that fires on an empty tank or never refills.
 * Numbers the owner tunes (how hard, how fast) are read from the registry or compared, never pinned.
 */
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_SUSPENSION, effectiveBumpY, equivalentDistance, fenderHubCap, nearestContact, springRates, suspensionLoad, tyreProbe,
} from '../../src/vehicles/chassis/WheelSuspension'
import {
  AIR_GYRO_DECAY, AIR_GYRO_GRACE, AIR_GYRO_SPOOL, DEFAULT_ROLL_ASSIST, DEFAULT_SHOULDER,
  airGyroWeight, airborneGyro, createAirGyroState, rollAssist, brushForce, frictionCircle, motorForce, shoulderCatch, stepAirGyroState, torqueSplit,
} from '../../src/vehicles/chassis/BrushDrivetrain'
import { LEGACY_TURN_SHARE, gripAuthorityAt, steerRig, wheelYaw, type SteerLimits } from '../../src/vehicles/chassis/SteeringRig'
import { DEFAULT_THRUSTERS, ThrusterPack } from '../../src/vehicles/chassis/ThrusterPack'
import { DEFAULT_MAGLEV_ATTITUDE, finStability, finYawDecay, maglevPadBias, maglevRollTorque, reliefArm } from '../../src/vehicles/chassis/ChassisStability'
import { omegaFinCoeff, omegaSteerFloor, omegaTurnShare } from '../../shared/omegaParams'

const RAD = Math.PI / 180

describe('WheelSuspension', () => {
  it('lays every ray of a tyre on its own circle, the centre first', () => {
    for (const rays of [1, 3, 5, 7]) {
      const probe = tyreProbe(1, 0.34, rays)
      expect(probe).toHaveLength(rays)
      expect(probe[0]).toEqual({ dx: 0, dz: 0, depth: 1 })
      for (const s of probe) expect(Math.hypot(s.dz, s.depth)).toBeCloseTo(1, 12)
    }
  })

  it('holds a tyre up on a ridge under its front that the centre ray misses', () => {
    // A 1.36 m tyre (radius 0.68) on flat ground 1.0 m under the cast origin, with a 0.3 m ridge under
    // its front sample. The centre ray alone reads the flat; the probe reads the ridge.
    const R = 0.68, probe = tyreProbe(1, 0.4, 5).map(s => ({ dx: s.dx, dz: s.dz * R, depth: s.depth * R }))
    const flat = 1.0, ridgeTop = 0.3
    const dists = probe.map(s => s.dz < -0.3 ? flat - ridgeTop : flat)
    const best = nearestContact(dists, probe, R)
    expect(probe[best].dz).toBeLessThan(0)
    // The hub then stands higher than the flat would hold it: the tread's circle sits on the ridge.
    expect(equivalentDistance(dists[best], probe[best], R)).toBeLessThan(flat)
    expect(nearestContact([NaN, Infinity, NaN], probe.slice(0, 3), R)).toBe(-1)
  })

  it('never pulls, never launches past its cap, and its hard stop only takes closing speed away', () => {
    const share = 30, travel = 0.3, radius = 0.68, dt = 1 / 60
    const rates = springRates(share, travel, 9.81)
    const cap = share * DEFAULT_SUSPENSION.g0 * DEFAULT_SUSPENSION.loadMax
    for (const squeeze of [-1, 0, 0.1, 0.3, 0.32]) for (const vN of [-20, -1, 0, 1, 20]) {
      const load = suspensionLoad(squeeze, travel, vN, rates, share, radius, dt)
      expect(load).toBeGreaterThanOrEqual(0)
      expect(load).toBeLessThanOrEqual(cap + 1e-9)
    }
    // Past the bump stop and the sidewall's give, closing at 12 m/s: the stop cancels it, whatever the cap.
    const deep = travel + radius * 0.5
    const hard = suspensionLoad(deep, travel, -12, rates, share, radius, dt)
    expect(hard).toBeGreaterThan(cap)
    expect(hard).toBeCloseTo(Math.min(share * 12 / dt + share * DEFAULT_SUSPENSION.g0, share * DEFAULT_SUSPENSION.g0 * DEFAULT_SUSPENSION.hardMax), 6)
    // Opening, it adds nothing beyond the capped spring: no rebound from the stop.
    expect(suspensionLoad(deep, travel, 3, rates, share, radius, dt)).toBeLessThanOrEqual(cap + 1e-9)
    expect(Number.isFinite(suspensionLoad(NaN, travel, NaN, rates, share, radius, dt))).toBe(true)
  })

  it('rates the spring for the world it is on when preloaded, so the stance holds on Mars', () => {
    const share = 30, travel = 0.3, mars = 3.71
    const rest = (g: number, preload: number) => share * g / springRates(share, travel, g, DEFAULT_SUSPENSION, preload).spring
    expect(rest(9.81, 0)).toBeCloseTo(travel / 2, 9)
    expect(rest(mars, 1)).toBeCloseTo(travel / 2, 9)
    expect(rest(mars, 0)).toBeLessThan(travel / 2)
    expect(springRates(share, travel, 0, DEFAULT_SUSPENSION, 1).spring).toBeGreaterThan(0)
  })

  it('keeps a hub low enough that its tyre clears the arch, and leaves it alone when it already does', () => {
    for (const radius of [0.4, 0.68, 1.2]) {
      const bump = effectiveBumpY(-0.3, 0.12, radius)
      expect(bump + radius).toBeLessThanOrEqual(0.12 + 1e-12)
    }
    expect(effectiveBumpY(-0.6, 0.12, 0.47)).toBe(-0.6)
    expect(fenderHubCap(Infinity, 0.5)).toBe(Infinity)
  })
})

describe('BrushDrivetrain', () => {
  it('a brush pushes against its slip and the friction circle never gives more than the cap', () => {
    const wind = [0]
    expect(brushForce(wind, 0, 1, 1 / 60, 30)).toBeLessThan(0)
    expect(brushForce([0], 0, -1, 1 / 60, 30)).toBeGreaterThan(0)
    for (const [side, along, cap] of [[3, 4, 2], [0, 0, 1], [1, 1, 10], [5, 0, 0]]) {
      const keep = frictionCircle(side, along, cap)
      expect(keep).toBeGreaterThanOrEqual(0); expect(keep).toBeLessThanOrEqual(1)
      expect(Math.hypot(side * keep, along * keep)).toBeLessThanOrEqual(Math.max(cap, 0) + 1e-9)
    }
  })

  it('a motor pulls the way it is asked, brakes a truck rolling the other way, and coasts at nothing', () => {
    expect(motorForce(1, 0, 30, 9.81, 40, 5000)).toBeGreaterThan(0)
    expect(motorForce(-1, 0, 30, 9.81, 40, 5000)).toBeLessThan(0)
    expect(motorForce(-1, 10, 30, 9.81, 40, 5000)).toBeLessThan(0)
    expect(motorForce(0, 10, 30, 9.81, 40, 5000)).toBeLessThan(0)
    expect(motorForce(1, 60, 30, 9.81, 40, 5000)).toBe(0)
    const split = torqueSplit(100, [true, true, false, false], 0.5, [])
    expect(split.reduce((a, b) => a + b, 0)).toBeCloseTo(100, 9)
  })

  it('in the air forward and brake drop the nose, reverse lifts it, and steering spinning wheels rolls toward the turn (#513)', () => {
    const at = (throttle: number, brakes: boolean, steerRate = 0, wheelSpin = 0) => airborneGyro({ throttle, brakes, steerRate, wheelSpin }, 1.5)
    expect(at(1, false).pitch).toBeLessThan(0)
    expect(at(-1, false).pitch).toBeGreaterThan(0)
    expect(at(1, true).pitch).toBeLessThan(0)
    expect(at(0, false).pitch).toBe(0)
    expect(at(0, false, 2, 40).roll).toBeGreaterThan(0)
    expect(at(0, false, -2, 40).roll).toBeLessThan(0)
    expect(airborneGyro({ throttle: 1, brakes: false, steerRate: 1, wheelSpin: 1 }, 0)).toEqual({ pitch: 0, yaw: 0, roll: 0 })
    const bad = airborneGyro({ throttle: NaN, brakes: false, steerRate: NaN, wheelSpin: Infinity }, 1.5)
    expect([bad.pitch, bad.roll, bad.yaw].every(Number.isFinite)).toBe(true)
  })

  it('airborneGyro ECU gate stays silent during brief bump unloading, spools progressively on real jumps, and resets immediately on contact (#570)', () => {
    expect(airGyroWeight(0)).toBe(0)
    expect(airGyroWeight(AIR_GYRO_GRACE)).toBe(0)
    expect(airGyroWeight(AIR_GYRO_GRACE + AIR_GYRO_SPOOL * 0.5)).toBeGreaterThan(0)
    expect(airGyroWeight(AIR_GYRO_GRACE + AIR_GYRO_SPOOL * 0.5)).toBeLessThan(1)
    expect(airGyroWeight(AIR_GYRO_GRACE + AIR_GYRO_SPOOL)).toBe(1)
    expect(airGyroWeight(NaN)).toBe(0)

    // ECU + drivetrain spin-up envelope: strictly 0 during grace, gentle early build (no frame-1 snap),
    // full spool after AIR_GYRO_SPOOL, smooth coast-down on release, and instant reset on any wheel contact.
    const state = createAirGyroState()
    const dt = 1 / 60
    const graceSteps = Math.floor(AIR_GYRO_GRACE / dt)
    for (let i = 0; i < graceSteps; i++) {
      expect(stepAirGyroState(state, true, dt, true)).toBe(0)
    }
    expect(state.spool).toBe(0)

    // First active tick after grace: torque eases in gently instead of snapping to full strength.
    const firstActive = stepAirGyroState(state, true, dt, true)
    expect(firstActive).toBeGreaterThan(0)
    expect(firstActive).toBeLessThan(0.05)

    // Continue spooling across AIR_GYRO_SPOOL: builds monotonically to 1.
    let prev = firstActive
    for (let i = 0; i < Math.ceil(AIR_GYRO_SPOOL / dt) + 2; i++) {
      const w = stepAirGyroState(state, true, dt, true)
      expect(w).toBeGreaterThanOrEqual(prev)
      prev = w
    }
    expect(prev).toBeCloseTo(1, 6)

    // Releasing throttle midair spools down smoothly over AIR_GYRO_DECAY.
    const afterRelease = stepAirGyroState(state, true, dt * 4, false)
    expect(afterRelease).toBeLessThan(1)
    expect(afterRelease).toBeGreaterThan(0)
    for (let i = 0; i < Math.ceil(AIR_GYRO_DECAY / dt) + 2; i++) stepAirGyroState(state, true, dt, false)
    expect(state.spool).toBe(0)

    // Any wheel contact (airborne = false) resets BOTH airTime and spool to 0 immediately.
    stepAirGyroState(state, true, AIR_GYRO_SPOOL, true)
    expect(state.airTime).toBeGreaterThan(AIR_GYRO_GRACE)
    expect(state.spool).toBeGreaterThan(0)
    expect(stepAirGyroState(state, false, dt, true)).toBe(0)
    expect(state.airTime).toBe(0)
    expect(state.spool).toBe(0)

    // Within grace window: zero pitch/roll torque under full throttle and full steering.
    const brief = airborneGyro({ throttle: 1, brakes: false, steerRate: 2, steerAngle: 0.7, wheelSpin: 50, airTime: AIR_GYRO_GRACE * 0.8, spool: 0 }, 4.8, undefined, 5.2, 4.2)
    expect(brief).toEqual({ pitch: 0, yaw: 0, roll: 0 })

    // Early spin-up vs full spool: pitch builds progressively, and stationary unspooled wheels produce zero roll.
    const early = airborneGyro({ throttle: 1, brakes: false, steerRate: 0, steerAngle: 0.7, wheelSpin: 50, airTime: AIR_GYRO_GRACE + 0.04, spool: 0.15 }, 4.8, undefined, 5.2, 4.2)
    const full = airborneGyro({ throttle: 1, brakes: false, steerRate: 0, steerAngle: 0.7, wheelSpin: 50, airTime: AIR_GYRO_GRACE + AIR_GYRO_SPOOL + 0.1, spool: 1 }, 4.8, undefined, 5.2, 4.2)
    expect(early.pitch).toBeLessThan(0)
    expect(early.pitch).toBeGreaterThan(full.pitch * 0.25)
    expect(full.pitch).toBeLessThan(-1)
    expect(full.roll).toBeGreaterThan(1)

    const stoppedWheels = airborneGyro({ throttle: 0, brakes: false, steerRate: 0, steerAngle: 0.7, wheelSpin: 0, airTime: 1, spool: 0 }, 4.8, undefined, 5.2, 4.2)
    expect(stoppedWheels.roll).toBe(0)

    const capped = airborneGyro({ throttle: 1, brakes: false, steerRate: 0, steerAngle: 0.7, wheelSpin: 50, airTime: 1, spool: 1, pitchRate: -5, rollRate: 5 }, 4.8, undefined, 5.2, 4.2)
    expect(Math.abs(capped.pitch)).toBe(0)
    expect(capped.roll).toBe(0)
  })
})

describe('the shoulder catch', () => {
  const at = (depth: number, vN = 0, throttle = 1, grip = 1.5) => shoulderCatch({ depth, vN, throttle, share: 30, g: 9.81, grip })
  it('touches nothing it has not sunk into, pushes back no harder than its cap, and drives no harder than the ground holds', () => {
    // Bugs caught: a shoulder that pulls the truck down, launches it, or drives with no grip under it.
    expect(at(0)).toEqual({ normal: 0, drive: 0 })
    expect(at(-0.1)).toEqual({ normal: 0, drive: 0 })
    for (const depth of [0.01, 0.05, 0.3, 2]) for (const vN of [-10, 0, 10]) {
      const o = at(depth, vN)
      expect(o.normal).toBeGreaterThanOrEqual(0)
      expect(o.normal).toBeLessThanOrEqual(30 * 9.81 * DEFAULT_SHOULDER.loadMax + 1e-9)
      expect(o.drive).toBeLessThanOrEqual(1.5 * o.normal + 1e-9)
    }
    expect(at(0.05, 0, 0).drive).toBe(0)
    expect(at(0.05, 0, 1, 0).drive).toBe(0)
    expect(Object.values(at(NaN, NaN, NaN)).every(Number.isFinite)).toBe(true)
  })
})

describe('the roll assist', () => {
  const tune = { ...DEFAULT_ROLL_ASSIST, strength: 18 }
  const input = (over: Partial<Parameters<typeof rollAssist>[1]> = {}) => ({ biting: true, engaged: true, into: 1, throttle: 1, upY: 0, rate: 0, ...over })
  it('builds over its charge time while the driver steers in and revs with a shoulder biting, and gives nothing otherwise', () => {
    // Bugs caught: an assist that snaps the truck up at once, acts with no input, or keeps pushing after the driver lets go.
    const state = { charge: 0, t: 0 }
    expect(rollAssist(state, input(), 1 / 60, tune)).toBeLessThan(tune.strength * 0.05)
    for (let k = 0; k < 60 * tune.chargeTime; k++) rollAssist(state, input(), 1 / 60, tune)
    expect(state.charge).toBeCloseTo(1, 6)
    expect(rollAssist(state, input(), 1 / 60, tune)).toBeGreaterThan(0)
    for (const off of [{ into: 0 }, { throttle: 0 }, { engaged: false }]) expect(rollAssist({ charge: 1, t: 0 }, input(off), 1 / 60, tune)).toBe(0)
    expect(rollAssist({ charge: 0, t: 0 }, input({ biting: false }), 1 / 60, tune)).toBe(0)
    // Let go: it drains.
    for (let k = 0; k < 60; k++) rollAssist(state, input({ throttle: 0 }), 1 / 60, tune)
    expect(state.charge).toBe(0)
  })
  it('stops pushing at its roll speed and as the truck comes upright, and is never negative or non-finite', () => {
    expect(rollAssist({ charge: 1, t: 0 }, input({ rate: tune.maxRate }), 1 / 60, tune)).toBe(0)
    expect(rollAssist({ charge: 1, t: 0 }, input({ upY: tune.fadeTo }), 1 / 60, tune)).toBe(0)
    for (const bad of [NaN, Infinity, -5]) {
      const a = rollAssist({ charge: 1, t: 0 }, input({ upY: bad, rate: bad, throttle: bad, into: bad }), 1 / 60, tune)
      expect(Number.isFinite(a) && a >= 0).toBe(true)
    }
    expect(rollAssist({ charge: 1, t: 0 }, input(), 1 / 60, { ...tune, strength: 0 })).toBe(0)
  })
})

describe('SteeringRig', () => {
  const limits = (over: Partial<SteerLimits> = {}): SteerLimits => ({
    steerAngle: 32, rearSteer: 9, crabAngle: 22, grip: 1.5, turnShare: LEGACY_TURN_SHARE, floorDeg: 0, rearFadeFrom: 14, rearFadeTo: 30, airReach: 0, ...over,
  })
  const at = (speed: number, l: SteerLimits, steer = 1, crab = 0) => steerRig(steer, crab, speed, 3.2, 9.81, l, { front: 0, rear: 0, same: 0 })
  const beta = () => limits({ turnShare: omegaTurnShare.def.default, floorDeg: omegaSteerFloor.def.default })

  it('keeps the full slow-speed lock, and the beta settings turn harder than the first truck at 30 and 40 m/s', () => {
    expect(Math.abs(at(2, beta()).front)).toBeCloseTo(32 * RAD, 9)
    for (const v of [30, 40]) expect(Math.abs(at(v, beta()).front)).toBeGreaterThan(Math.abs(at(v, limits()).front) * 1.2)
    // Never more than the slow-speed lock.
    for (const v of [0, 5, 20, 60]) expect(Math.abs(at(v, beta()).front)).toBeLessThanOrEqual(32 * RAD + 1e-12)
    expect(gripAuthorityAt(30, 3.2, 1.5, 9.81, 1.15, 4)).toBeGreaterThanOrEqual(4 * RAD)
  })

  it('in the air every wheel reaches its slow-speed lock at any speed (#513), and on the ground fades the rears', () => {
    const ground = at(40, limits()), air = at(40, limits({ airReach: 1 }))
    expect(ground.rear).toBe(0)
    expect(Math.abs(air.front)).toBeCloseTo(32 * RAD, 9)
    expect(Math.abs(air.rear)).toBeCloseTo(9 * RAD, 9)
    expect(Math.sign(air.rear)).toBe(-Math.sign(air.front))
  })

  it('crab steer alone turns every wheel by one angle', () => {
    const rig = at(3, limits(), 0, 1)
    const yaws = [wheelYaw(true, 1, rig), wheelYaw(false, 1, rig), wheelYaw(false, 0.55, rig)]
    for (const y of yaws) expect(y).toBeCloseTo(yaws[0], 12)
    expect(yaws[0]).toBeLessThan(0)
  })

  it('is finite at every speed and input', () => {
    for (const speed of [-60, -1, 0, 0.5, 1, 9, 25, 80, NaN]) for (const air of [0, 0.5, 1, NaN]) {
      const s = at(speed, limits({ airReach: air }))
      expect([s.front, s.rear, s.same].every(Number.isFinite)).toBe(true)
    }
  })
})

describe('ThrusterPack', () => {
  const inertia = { x: 100, y: 120, z: 80 }
  const step = (pack: ThrusterPack, input: Partial<{ x: number; y: number; w: number; space: boolean; lift: boolean }>, grounded: boolean, dt = 1 / 60) =>
    pack.step({ x: 0, y: 0, w: 0, space: false, lift: false, ...input }, grounded, dt, 50, inertia)

  it('on the ground W and Space boost forward, Space alone pops up and latches belly lift into the air until released (#778)', () => {
    const boostPack = new ThrusterPack()
    const boost = step(boostPack, { y: 1, space: true }, true)
    expect(boost.fz).toBeLessThan(0); expect(boost.fy).toBe(0)
    // Carrying held W + Space off a ramp stays rear forward boost in the air.
    const rampAir = step(boostPack, { y: 0, space: true }, false)
    expect(rampAir.fz).toBeLessThan(0); expect(rampAir.fy).toBe(0)

    const popPack = new ThrusterPack()
    const pop = step(popPack, { space: true }, true)
    expect(pop.fy).toBeGreaterThan(0); expect(pop.fz).toBe(0)
    expect(popPack.isPopLatched).toBe(true)
    // Holding Space from a standing pop into the air stays belly lift until Space is released.
    const latchedAir = step(popPack, { space: true }, false)
    expect(latchedAir.fy).toBeGreaterThan(0); expect(latchedAir.fz).toBe(0)
    // Releasing Space clears the pop latch; pressing Space again in the air fires rear nose boost.
    step(popPack, { space: false }, false)
    expect(popPack.isPopLatched).toBe(false)
    const airBoost = step(popPack, { space: true }, false)
    expect(airBoost.fz).toBeLessThan(0); expect(airBoost.fy).toBe(0)

    const none = step(new ThrusterPack(), { y: 1 }, true)
    expect(none.firing).toBe(0)
  })

  it('in the air Space boosts along the nose, Shift lifts along belly +Y, W/S pitch, Q/E roll, A/D pure yaw with zero roll bleed (#778)', () => {
    const airBoost = step(new ThrusterPack(), { space: true }, false)
    expect(airBoost.fz).toBeLessThan(0); expect(airBoost.fy).toBe(0)
    const airLift = step(new ThrusterPack(), { lift: true }, false)
    expect(airLift.fy).toBeGreaterThan(0); expect(airLift.fz).toBe(0)
    const airBoth = step(new ThrusterPack(), { space: true, lift: true }, false)
    expect(airBoth.fz).toBeLessThan(0); expect(airBoth.fy).toBeGreaterThan(0)
    expect(step(new ThrusterPack(), { y: 1 }, false).tx).toBeLessThan(0)
    expect(step(new ThrusterPack(), { y: -1 }, false).tx).toBeGreaterThan(0)
    expect(step(new ThrusterPack(), { w: 1 }, false).tz).toBeLessThan(0)
    expect(step(new ThrusterPack(), { w: -1 }, false).tz).toBeGreaterThan(0)
    const right = step(new ThrusterPack(), { x: 1 }, false)
    expect(right.ty).toBeLessThan(0); expect(right.tz).toBe(0)
  })

  it('charges attitude RCS far less fuel than linear thrust so orienting never starves thrust (#778)', () => {
    const linPack = new ThrusterPack(), attPack = new ThrusterPack()
    step(linPack, { space: true }, false, 0.5)
    step(attPack, { x: 1 }, false, 0.5)
    const linBurn = DEFAULT_THRUSTERS.capacity - linPack.fuel
    const attBurn = DEFAULT_THRUSTERS.capacity - attPack.fuel
    expect(attBurn).toBeGreaterThan(0)
    expect(attBurn / linBurn).toBeCloseTo(DEFAULT_THRUSTERS.attitudeCost, 6)
    expect(attBurn).toBeLessThan(linBurn * 0.25)
  })

  it('drains while it fires, fires nothing empty, and refills only after a rest', () => {
    const pack = new ThrusterPack()
    let t = 0
    while (pack.fuel > 0 && t < 60) { step(pack, { space: true }, false, 0.1); t += 0.1 }
    expect(pack.fuel).toBe(0)
    expect(t).toBeLessThanOrEqual(DEFAULT_THRUSTERS.capacity + 0.2)
    expect(step(pack, { space: true }, false).fy).toBe(0)
    step(pack, {}, false, DEFAULT_THRUSTERS.rechargeDelay / 2)
    expect(pack.fuel).toBe(0)
    for (let i = 0; i < 200; i++) step(pack, {}, false, 0.1)
    expect(pack.level).toBeCloseTo(1, 9)
  })

  it('stays finite under any input', () => {
    const pack = new ThrusterPack()
    for (const v of [NaN, Infinity, -Infinity, 3, -3]) {
      const o = step(pack, { x: v, y: v, w: v, space: true }, false)
      expect(Object.values(o).every(Number.isFinite)).toBe(true)
    }
    expect(step(pack, { space: true }, false, 0).firing).toBe(0)
  })
})

describe('ChassisStability', () => {
  it('the unified fin lets the truck turn more freely at speed than the first truck did', () => {
    const decay = (coeff: number) => finYawDecay({ finCoeff: coeff, yawStability: 3, aeroMax: 50, assistFrom: 6, assistTo: 14 }, 35, 1.6, 118, 270)
    expect(decay(omegaFinCoeff.def.default)).toBeLessThan(decay(0.04))
  })

  it('the fin does nothing below walking pace and the yaw damper gives way to the driver', () => {
    const tune = { finCoeff: 0.03, yawStability: 3, aeroMax: 50, assistFrom: 6, assistTo: 14 }
    const state = { sideSpeed: 1, yawRate: 0.5, speed: 0.5, finZ: 1.6, steer: 0, strength: 1, mass: 118, yawInertia: 270 }
    expect(finStability(state, tune)).toEqual({ side: 0, yawTorque: 0 })
    const free = finStability({ ...state, speed: 30 }, tune), steered = finStability({ ...state, speed: 30, steer: 1 }, tune)
    expect(free.side).toBeLessThan(0)
    expect(free.yawTorque).toBeLessThan(0)
    expect(steered.yawTorque).toBe(0)
  })

  it('roll relief moves a contact below the centre of mass up toward it, and leaves one above alone', () => {
    const below = reliefArm(1, -1, 0, 0, 1, 0, 0.78, { x: 0, y: 0, z: 0 })
    expect(below.y).toBeCloseTo(-0.22, 9)
    expect(reliefArm(1, 1, 0, 0, 1, 0, 0.78, { x: 0, y: 0, z: 0 }).y).toBe(1)
  })

  it('maglevPadBias shifts fore/aft and left/right repulsor bias with throttle, brakes, steering and strafe (#570)', () => {
    const off = maglevPadBias({ throttle: 1, braking: 0, speedShare: 0, turnRoll: 1, strafeRight: 1, strafeFwd: 0, feel: 0 })
    expect(off).toEqual({ pitchBias: 0, rollBias: 0, frontGlow: 0, leftGlow: 0 })

    const launch = maglevPadBias({ throttle: 1, braking: 0, speedShare: 0, turnRoll: 0, strafeRight: 0, strafeFwd: 0, feel: 1 })
    const cruise = maglevPadBias({ throttle: 1, braking: 0, speedShare: 1, turnRoll: 0, strafeRight: 0, strafeFwd: 0, feel: 1 })
    const brake = maglevPadBias({ throttle: 0, braking: 1, speedShare: 0.3, turnRoll: 0, strafeRight: 0, strafeFwd: 0, feel: 1 })
    expect(launch.pitchBias).toBeGreaterThan(0)
    expect(launch.pitchBias).toBeGreaterThan(cruise.pitchBias)
    expect(cruise.pitchBias).toBeLessThan(0)
    expect(brake.pitchBias).toBeLessThan(0)
    expect(launch.frontGlow).toBeGreaterThan(0)
    expect(brake.frontGlow).toBeLessThan(0)

    const rightTurn = maglevPadBias({ throttle: 0, braking: 0, speedShare: 0.2, turnRoll: 1, strafeRight: 0, strafeFwd: 0, feel: 1 })
    const leftTurn = maglevPadBias({ throttle: 0, braking: 0, speedShare: 0.2, turnRoll: -1, strafeRight: 0, strafeFwd: 0, feel: 1 })
    const rightStrafe = maglevPadBias({ throttle: 0, braking: 0, speedShare: 0, turnRoll: 0, strafeRight: 1, strafeFwd: 0, feel: 1 })
    expect(rightTurn.rollBias).toBeGreaterThan(0)
    expect(leftTurn.rollBias).toBeCloseTo(-rightTurn.rollBias, 9)
    expect(rightStrafe.rollBias).toBeGreaterThan(0)
    expect(rightStrafe.leftGlow).toBeGreaterThan(0)
  })

  it('maglevRollTorque banks into turns and strafe, enforces progressive soft-stop, scales with gravity, and stays finite (#570)', () => {
    const base = {
      turnRoll: 1, turnEnabled: 1, strafeRight: 0, lateralGripForce: 80, strafeForce: 0,
      bankRad: 0, rollRate: 0, rollInertia: 7.5, authority: 1, gravityScale: 1, driveScale: 1, feel: 1,
    }
    const rightT = maglevRollTorque(base)
    const strafeT = maglevRollTorque({ ...base, turnRoll: 0, turnEnabled: 0, lateralGripForce: 0, strafeRight: 1, strafeForce: 90 })
    const moonT = maglevRollTorque({ ...base, gravityScale: 1.62 / 9.81, driveScale: 1 })
    const pastStopT = maglevRollTorque({ ...base, bankRad: DEFAULT_MAGLEV_ATTITUDE.maxBankRad + 0.08, rollRate: 0.5 })
    expect(rightT).toBeGreaterThan(0)
    expect(strafeT).toBeGreaterThan(0)
    expect(moonT).toBeGreaterThan(0)
    expect(moonT).toBeLessThan(rightT * 0.25)
    // Past maxBankRad, soft-stop opposes further outward roll.
    expect(pastStopT).toBeLessThan(0)
    for (const v of [NaN, Infinity, -Infinity]) {
      expect(Number.isFinite(maglevRollTorque({ ...base, turnRoll: v, bankRad: v, rollRate: v }))).toBe(true)
    }
  })
})
