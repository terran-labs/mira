/**
 * The Omega on the shared chassis (issue 451, issue 513), at its beta settings (every omega.*
 * registry value with a betaDefault) as well as its shipped ones. What must stay true:
 *
 *  - every build still rests upright, drives, turns and stops with the beta settings on;
 *  - a Behemoth tyre parked on a ridge under its front sits on the ridge, not through it;
 *  - no wheel is drawn or sprung above the arch over it, at the largest tyre size, on Earth or Mars;
 *  - in the air, forward drops the nose and reverse lifts it, and the wheels reach full lock;
 *  - turning at speed, the beta settings turn the truck further than the first truck did;
 *  - heading for water with the roof off, it starts closing before it is in.
 * Bugs these catch are named on each. Handling numbers are compared, never pinned.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, groups, initPhysics } from '../../src/core/physics'
import { Input } from '../../src/core/Input'
import { params } from '../../shared/params'
import { omegaSealLookahead, omegaTireScale } from '../../shared/omegaParams'
import { Omega } from '../../src/vehicles/omega/Omega'
import { OMEGA_BUILDS } from '../../src/vehicles/omega/omegaChassis'
import { secondsToSubmerge } from '../../src/vehicles/omega/omegaSeal'
import { armAirControl, harness } from './harness'

beforeAll(initPhysics)
afterEach(() => { for (const p of params.all()) params.set(p.def.id, p.def.default) })

const BUILDS = OMEGA_BUILDS.map(b => [b.name, b.id] as const)
const ROAD = OMEGA_BUILDS.filter(b => b.gear !== 'tracks').map(b => [b.name, b.id] as const)

/** Every Omega setting at its unified default. */
function betaOmega(): void {
  for (const p of params.all()) if (p.def.id.startsWith('omega.')) params.set(p.def.id, p.def.default)
}

/** Legacy pre-Wave-3A Omega defaults (before #680 unified beta and production). */
function legacyOmega(): void {
  const legacy: Record<string, number> = {
    'omega.turnShare': 1.15,
    'omega.steerFloor': 0,
    'omega.rearSteerFade': 30,
    'omega.finCoeff': 0.04,
    'omega.airGyro': 0,
    'omega.airRoll': 0,
    'omega.airSteerReach': 0,
    'omega.gravityPreload': 0,
    'omega.sealLookahead': 0,
    'omega.rollAssist': 0,
  }
  for (const [id, value] of Object.entries(legacy)) params.set(id, value)
}

function truck(config: number, opts: { y?: number; gravity?: number; floor?: boolean; setup?: (h: ReturnType<typeof harness>) => void } = {}) {
  const h = harness(opts.gravity ?? 9.81, opts.floor ?? true)
  opts.setup?.(h)
  const input = new Input(new EventTarget() as unknown as Window)
  const game = h.game as unknown as { input: Input; time: number }
  game.input = input; game.time = 0
  const v = new Omega(h.game, h.terrain, new THREE.Vector3(0, opts.y ?? 2, 0), 0, config)
  v.isLocal = true
  const rot = () => { const r = v.body.rotation(); return new THREE.Quaternion(r.x, r.y, r.z, r.w) }
  const up = () => new THREE.Vector3(0, 1, 0).applyQuaternion(rot()).y
  const heading = () => { const q = v.body.rotation(); return Math.atan2(2 * (q.w * q.y + q.x * q.z), 1 - 2 * (q.y * q.y + q.x * q.x)) }
  /** Angular velocity about the body's own right axis: positive lifts the nose. */
  const pitchRate = () => { const w = v.body.angvel(); return new THREE.Vector3(w.x, w.y, w.z).dot(new THREE.Vector3(1, 0, 0).applyQuaternion(rot())) }
  return { h, v, input, up, heading, pitchRate, rot }
}

describe('the Omega at its beta settings', () => {
  it.each(BUILDS)('%s rests, drives, turns and stops', (_name, config) => {
    betaOmega()
    const { h, v, input, up, heading } = truck(config)
    h.step(v, 300)
    expect(up()).toBeGreaterThan(0.97)
    expect(v.wheelsGrounded).toBe(v.wheelCount)
    const z0 = v.body.translation().z
    Object.assign(input.state, { y: 1 })
    h.step(v, 150)
    expect(v.body.translation().z).toBeLessThan(z0 - 3)
    const h0 = heading()
    Object.assign(input.state, { y: 0.5, x: 1 })
    h.step(v, 100)
    expect(Math.abs(heading() - h0)).toBeGreaterThan(0.1)
    expect(up()).toBeGreaterThan(0.6)
    Object.assign(input.state, { y: 0, x: 0, brakes: true })
    h.step(v, 300)
    const l = v.body.linvel()
    expect(Math.hypot(l.x, l.z)).toBeLessThan(0.3)
    v.dispose()
  })

  it('a Behemoth tyre parked on a ridge under its front sits on the ridge, not through it', () => {
    // Bug caught: one ray down the tyre's middle missed a ridge under its front, and the tyre sank into the rock.
    const build = OMEGA_BUILDS[1]
    const ridgeZ = -1.6 - 0.45, ridgeTop = 0.3
    let hubX = 0
    const { h, v, rot } = truck(build.id, {
      setup: h => {
        hubX = 0.93 + build.outset
        h.world.createCollider(RAPIER.ColliderDesc.cuboid(0.4, ridgeTop / 2, 0.1).setTranslation(-hubX, ridgeTop / 2, ridgeZ).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)))
        h.world.step()
      },
    })
    h.step(v, 300)
    const p = v.body.translation(), q = rot()
    const wheel = v.wheels[0], R = v.wheelRadius
    expect(wheel.side).toBe(-1)
    const hub = new THREE.Vector3(-hubX, v.bumpYFor(wheel) - v.drop[0], -1.6).applyQuaternion(q).add(new THREE.Vector3(p.x, p.y, p.z))
    // The tread's circle over the ridge's width, along the body: never more than a sidewall's squash below its top.
    let worst = Infinity
    for (let dz = -0.1; dz <= 0.1; dz += 0.01) {
      const along = ridgeZ + dz - hub.z
      if (Math.abs(along) >= R) continue
      worst = Math.min(worst, hub.y - Math.sqrt(R * R - along * along) - ridgeTop)
    }
    expect(worst).toBeGreaterThan(-0.06)
    v.dispose()
  })

  it.each(ROAD)('%s never springs or draws a wheel above the arch over it, at the largest tyres, on Earth or Mars', (_name, config) => {
    // Bug caught: a large tyre (or a light world's stance) punched the wheel up through its fender.
    for (const gravity of [9.81, 3.71]) {
      params.set(omegaTireScale.def.id, omegaTireScale.def.max!)
      const { h, v, input } = truck(config, { gravity })
      h.step(v, 400)
      Object.assign(input.state, { y: 1 })
      h.step(v, 60)
      v.update(1 / 60, 1)
      const m = new THREE.Matrix4(), at = new THREE.Vector3()
      for (const [i, wheel] of v.wheels.entries()) {
        const arch = wheel.front ? v.build.archTop[0] : v.build.archTop[1]
        expect(v.bumpYFor(wheel) - v.drop[i] + v.wheelRadius).toBeLessThanOrEqual(arch + 1e-6)
        v.gear.meshes[0].getMatrixAt(i, m)
        at.setFromMatrixPosition(m)
        expect(at.y + v.wheelRadius).toBeLessThanOrEqual(arch + 1e-6)
      }
      v.dispose()
      params.set(omegaTireScale.def.id, omegaTireScale.def.default)
    }
  })
})

describe('the Omega on a sharp crest', () => {
  /** A prism ridge with its crest at y 0, across the truck (along x) or along it (along z), falling at `slope` degrees. */
  const ridge = (along: boolean, slope: number) => (h: ReturnType<typeof harness>) => {
    const t = Math.tan(slope * Math.PI / 180), L = 30
    const pts = along ? [-L, -L * t, -L, L, -L * t, -L, 0, 0, -L, 0, 0, L, -L, -L * t, L, L, -L * t, L]
      : [-L, -L * t, -L, -L, -L * t, L, -L, 0, 0, L, 0, 0, L, -L * t, -L, L, -L * t, L]
    h.world.createCollider(RAPIER.ColliderDesc.convexHull(new Float32Array(pts))!.setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)))
    h.world.step()
  }
  /** The least gap between each wheel's tread and the ridge (negative: the tyre is in the rock). */
  const gaps = (v: Omega, along: boolean, slope: number, rot: () => THREE.Quaternion) => {
    const t = Math.tan(slope * Math.PI / 180), ground = (x: number, z: number) => -(along ? Math.abs(x) : Math.abs(z)) * t
    const p = v.body.translation(), q = rot()
    return v.wheels.map((w, i) => {
      const hub = new THREE.Vector3(w.side * v.hubX, v.bumpYFor(w) - v.drop[i], -1.6 * w.axle).applyQuaternion(q).add(new THREE.Vector3(p.x, p.y, p.z))
      let gap = Infinity
      for (let a = 0; a < 64; a++) {
        const th = a / 64 * Math.PI * 2, pz = hub.z + Math.cos(th) * v.wheelRadius, py = hub.y + Math.sin(th) * v.wheelRadius
        for (const dx of [-0.12, 0, 0.12]) gap = Math.min(gap, py - ground(hub.x + dx, pz))
      }
      return gap
    })
  }

  it.each(ROAD)('%s parked across a 25 degree crest stands on its wheels, none it stands on hanging in the air', (_name, config) => {
    // Bug caught (the owner's playtest, 9 December 2026): parked on a mountaintop the wheels hung a few centimetres over the slopes.
    const { h, v, rot } = truck(config, { y: 3, floor: false, setup: ridge(false, 25) })
    h.step(v, 400)
    // A six-wheeler's tandem cannot reach both slopes of a sharp crest: one rear pair stands 0.5 m lower. Four always do.
    expect(v.wheelsGrounded).toBeGreaterThanOrEqual(Math.min(4, v.wheelCount))
    expect(v.getWheelEffects()[0].grounded && v.getWheelEffects()[1].grounded).toBe(true)
    for (const [i, gap] of gaps(v, false, 25, rot).entries()) if (v.getWheelEffects()[i].grounded) expect(gap).toBeLessThan(0.02)
    v.dispose()
  })

  it.each(ROAD)('%s parked along a 25 degree crest keeps its tyres out of the slope', (_name, config) => {
    // Bug caught: one ray down each tyre's middle let its inner shoulder sink into the slope.
    const { h, v, rot } = truck(config, { y: 3, floor: false, setup: ridge(true, 25) })
    h.step(v, 400)
    for (const gap of gaps(v, true, 25, rot)) expect(gap).toBeGreaterThan(-0.04)
    v.dispose()
  })
})

describe('steering at a stop on the brake', () => {
  it.each([['brake alone', { brakes: true, x: 1 }], ['brake and throttle', { brakes: true, x: 1, y: 1 }]] as const)('%s turns the front wheels all the way', (_name, controls) => {
    // Bug caught (the owner's playtest): held on the brake at a stop, the wheels only reached full lock with throttle held too.
    const { h, v, input } = truck(0)
    h.step(v, 200)
    Object.assign(input.state, controls)
    h.step(v, 60)
    expect(Math.abs(v.steer[0])).toBeGreaterThan(46 * Math.PI / 180)
    v.dispose()
  })
})

describe('the Omega on its side', () => {
  /** A truck lying on its left side on flat ground, settled, with the game's timed uprighting off so only contact acts. */
  const onSide = (config: number, setup?: (h: ReturnType<typeof harness>) => void) => {
    const t = truck(config, { y: 1.5, setup })
    ;(t.v as unknown as { uprightRescue: () => boolean }).uprightRescue = () => false
    t.v.body.setRotation(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2), true)
    t.h.step(t.v, 150)
    return t
  }
  const pose = (v: Omega) => { const p = v.body.translation(), q = v.body.rotation(); return { x: p.x, z: p.z, q: new THREE.Quaternion(q.x, q.y, q.z, q.w) } }

  it.each(ROAD)('%s steered into the dirt with throttle: its tyres\' shoulders bite and shove or pivot it; with no input nothing moves', (_name, config) => {
    // Bug caught (the owner's playtest, 9 December 2026): lying on its side, steering into the dirt and giving it throttle did nothing.
    const still = onSide(config), a = pose(still.v)
    still.h.step(still.v, 180)
    const b = pose(still.v)
    expect(Math.hypot(b.x - a.x, b.z - a.z)).toBeLessThan(0.05)
    expect(still.v.shoulderBite).toBe(0)
    still.v.dispose()

    const { h, v, input, up } = onSide(config), before = pose(v)
    expect(up()).toBeLessThan(0.3)
    Object.assign(input.state, { y: 1, x: -1 })
    let bite = 0
    for (let k = 0; k < 180; k++) { h.step(v, 1); bite = Math.max(bite, v.shoulderBite) }
    const after = pose(v)
    expect(bite).toBeGreaterThan(0)
    expect(Math.hypot(after.x - before.x, after.z - before.z) + after.q.angleTo(before.q)).toBeGreaterThan(0.3)
    expect([after.x, after.z, after.q.x, after.q.y, after.q.z, after.q.w].every(Number.isFinite)).toBe(true)
    v.dispose()
  })

  it.each(ROAD.flatMap(([name, config]) => [[name, config, 1], [name, config, -1]] as const))('%s on either side (%s, %i) with the beta roll assist: steered into the dirt and revved, it rocks back onto its wheels', (_name, config, side) => {
    // The owner's choice (9 December 2026): steering into the ground and revving rights the truck, earned over a second or two.
    betaOmega()
    const t = truck(config, { y: 1.5 })
    ;(t.v as unknown as { uprightRescue: () => boolean }).uprightRescue = () => false
    t.v.body.setRotation(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), side * Math.PI / 2), true)
    t.h.step(t.v, 150)
    expect(t.up()).toBeLessThan(0.2)
    // Lying on its left side (side 1), steering into the ground is steering left.
    Object.assign(t.input.state, { y: 1, x: -side })
    let upright = -1
    for (let k = 0; k < 240; k++) { t.h.step(t.v, 1); if (upright < 0 && t.up() > 0.85) upright = k }
    // Not a snap: it takes digging in first. And it stays on its wheels once there.
    expect(upright).toBeGreaterThan(30)
    expect(upright).toBeGreaterThan(-1)
    t.h.step(t.v, 60)
    expect(t.up()).toBeGreaterThan(0.85)
    t.v.dispose()
  })

  it('with the beta roll assist and no input it lies still; underwater the assist does nothing', () => {
    betaOmega()
    const still = onSide(0), a = pose(still.v)
    still.h.step(still.v, 180)
    expect(Math.hypot(pose(still.v).x - a.x, pose(still.v).z - a.z)).toBeLessThan(0.05)
    expect(still.up()).toBeLessThan(0.2)
    still.v.dispose()
    const flooded = { liquidHeightAt: () => 3, liquidKindAt: () => 'water' as const }
    const wet = onSide(0, h => Object.assign(h.terrain, flooded))
    Object.assign(wet.input.state, { y: 1, x: -1 })
    let charge = 0
    for (let k = 0; k < 180; k++) { wet.h.step(wet.v, 1); charge = Math.max(charge, wet.v.rollCharge) }
    expect(charge).toBe(0)
    wet.v.dispose()
  })

  it('in water the shoulders leave the truck to the water', () => {
    // Bug caught: a contact force acting on a truck the liquid should be moving (AGENTS.md: nothing but the liquid's physics).
    const flooded = { liquidHeightAt: () => 3, liquidKindAt: () => 'water' as const }
    const { h, v, input } = onSide(0, h => Object.assign(h.terrain, flooded))
    Object.assign(input.state, { y: 1, x: -1 })
    let bite = 0
    for (let k = 0; k < 60; k++) { h.step(v, 1); bite = Math.max(bite, v.shoulderBite) }
    expect(bite).toBe(0)
    v.dispose()
  })

  it('upright and driving, the shoulders never act', () => {
    const { h, v, input } = truck(0)
    h.step(v, 150)
    Object.assign(input.state, { y: 1, x: -1 })
    let bite = 0
    for (let k = 0; k < 120; k++) { h.step(v, 1); bite = Math.max(bite, v.shoulderBite) }
    expect(bite).toBe(0)
    v.dispose()
  })
})

describe('the Omega in the air (#513)', () => {
  it('forward and braking lower the nose, reverse raises it and disabling the gyro removes the response', () => {
    const rate = (beta: boolean, controls: Partial<{ y: number; brakes: boolean }>) => {
      if (beta) betaOmega()
      else legacyOmega()
      const { h, v, input, pitchRate } = truck(0, { y: 12 })
      armAirControl(v)
      Object.assign(input.state, controls)
      h.step(v, 30)
      expect(v.wheelsGrounded).toBe(0)
      const r = pitchRate()
      v.dispose()
      for (const p of params.all()) params.set(p.def.id, p.def.default)
      return r
    }
    expect(rate(true, { y: 1 })).toBeLessThan(-0.2)
    expect(rate(true, { y: -1 })).toBeGreaterThan(0.2)
    expect(rate(true, { brakes: true })).toBeLessThan(-0.2)
    expect(Math.abs(rate(false, { y: 1 }))).toBeLessThan(0.05)
    expect(Math.abs(rate(false, { y: -1 }))).toBeLessThan(0.05)
  })

  it('every wheel reaches for its full lock while airborne at speed', () => {
    betaOmega()
    const { h, v, input } = truck(0, { y: 14 })
    v.body.setLinvel({ x: 0, y: 0, z: -35 }, true)
    Object.assign(input.state, { x: 1 })
    h.step(v, 40)
    expect(v.wheelsGrounded).toBe(0)
    expect(Math.abs(v.steer[0])).toBeGreaterThan(0.45)
    expect(Math.abs(v.steer[2])).toBeGreaterThan(0.1)
    expect(Math.sign(v.steer[2])).toBe(-Math.sign(v.steer[0]))
    v.dispose()
  })
})

describe('the Omega turning at speed', () => {
  it('the unified settings turn the truck further at 30 m/s than the first truck did, and it stays on its wheels', () => {
    const turned = (beta: boolean) => {
      if (beta) betaOmega()
      else legacyOmega()
      const { h, v, input, heading, up } = truck(0)
      h.step(v, 200)
      v.body.setLinvel({ x: 0, y: 0, z: -30 }, true)
      Object.assign(input.state, { y: 1, x: 1 })
      const h0 = heading()
      let lowest = 1
      for (let k = 0; k < 90; k++) { h.step(v, 1); lowest = Math.min(lowest, up()) }
      const out = Math.abs(heading() - h0)
      expect(lowest).toBeGreaterThan(0.6)
      v.dispose()
      for (const p of params.all()) params.set(p.def.id, p.def.default)
      return out
    }
    expect(turned(true)).toBeGreaterThan(turned(false) * 1.15)
  })
})

describe('closing up before the water', () => {
  /** A lake beyond x = 20 whose surface stands 1.5 m over the flat ground. */
  const lake = {
    heightAt: () => 0,
    liquidHeightAt: (x: number) => x > 20 ? 1.5 : -Infinity,
    liquidKindAt: (x: number) => x > 20 ? 'water' as const : null,
  }
  const path = { x: 0, y: 1, z: 0, vx: 12, vy: 0, vz: 0, grounded: true, gravity: 9.81, restHeight: 1, sillY: -0.6 }

  it('sees the water coming along the path, and none going away from it', () => {
    const t = secondsToSubmerge(path, lake, 3)
    expect(t).toBeGreaterThan(1.4); expect(t).toBeLessThan(2.2)
    expect(secondsToSubmerge({ ...path, vx: -12 }, lake, 3)).toBe(Infinity)
    expect(secondsToSubmerge({ ...path, x: 25 }, lake, 3)).toBe(0)
    expect(secondsToSubmerge(path, { heightAt: () => 0 }, 3)).toBe(Infinity)
    // Falling toward it from the air counts too.
    expect(secondsToSubmerge({ ...path, x: 18, y: 8, vy: 0, grounded: false }, lake, 3)).toBeLessThan(3)
  })

  it('with the roof off, heading for a lake, it starts closing before it is in; turned off it waits', () => {
    const run = (beta: boolean) => {
      if (beta) betaOmega()
      else legacyOmega()
      const { h, v, input } = truck(0, { setup: h => Object.assign(h.terrain, lake) })
      Object.assign(input.state, { special: true })
      h.step(v, 150)
      expect(v.roofOpen).toBe(1)
      v.body.setTranslation({ x: 8, y: v.body.translation().y, z: 0 }, true)
      v.body.setLinvel({ x: 10, y: 0, z: 0 }, true)
      h.step(v, 3)
      const out = { ahead: v.sealAhead, under: v.underwaterSeal, open: v.roofOpen }
      v.dispose()
      for (const p of params.all()) params.set(p.def.id, p.def.default)
      return out
    }
    const beta = run(true)
    expect(beta.under).toBe(false)
    expect(beta.ahead).toBe(true)
    expect(beta.open).toBeLessThan(1)
    expect(omegaSealLookahead.def.default).toBe(1.8)
    const shipped = run(false)
    expect(shipped.ahead).toBe(false)
    expect(shipped.open).toBe(1)
  })
})
