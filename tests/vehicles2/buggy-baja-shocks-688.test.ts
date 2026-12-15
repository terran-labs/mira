/**
 * Buggy Baja shock absorber physics invariants (#688):
 *
 * Bugs these catch:
 * 1. Symmetric underdamped shocks + uncapped elastic bump-stop launching the Buggy metres back
 *    into the air (pogo bounce) when dropped flat on all four wheels from 6 to 10 m altitude.
 * 2. Regression to backward-compatible `WheelSuspension` defaults used by Omega, Cyber, and Jet.
 * 3. High-speed bumpy/washboard terrain vaulting the Buggy off its tyres and throwing it off
 *    course laterally.
 * 4. Any Baja shock parameter reintroducing `betaDefault` (violating #680 unified defaults) or
 *    failing to respond live when tuned in Inspector.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { buggyBumpDamp, buggySpringRate, buggyTravel, params } from '../../shared/params'
import { emptyInput } from '../../src/core/Input'
import { FIXED_DT, GROUP_ALL, GROUP_TERRAIN, RAPIER, createWorld, groups, initPhysics } from '../../src/core/physics'
import type { Game } from '../../src/core/Game'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import { buggyBumpStop, buggyRebound, buggyRideHeight, buggyShocks } from '../../src/vehicles/buggyParams'
import {
  DEFAULT_SUSPENSION, progressiveSuspensionLoad, springRates, suspensionLoad, type BajaShockOptions, type SuspensionTune,
} from '../../src/vehicles/chassis/WheelSuspension'
import type { Terrain } from '../../src/world/Terrain'

beforeAll(initPhysics)
afterEach(() => {
  for (const p of params.all()) params.set(p.def.id, p.def.default)
})

function makeTerrainWorld(heightFn: (x: number, z: number) => number, gravity = 9.81) {
  const world = createWorld(gravity)
  const nx = 40, nz = 130
  const spanX = 80, spanZ = 260
  const x0 = -40, z0 = -200
  const heights = new Float32Array((nx + 1) * (nz + 1))
  for (let ix = 0; ix <= nx; ix++) {
    const x = x0 + (ix / nx) * spanX
    for (let iz = 0; iz <= nz; iz++) {
      const z = z0 + (iz / nz) * spanZ
      heights[ix * (nz + 1) + iz] = heightFn(x, z)
    }
  }
  const hfBody = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(0, 0, -70))
  world.createCollider(
    RAPIER.ColliderDesc.heightfield(nz, nx, heights, { x: spanX, y: 1, z: spanZ })
      .setFriction(1)
      .setRestitution(0)
      .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)),
    hfBody,
  )
  const terrain = {
    size: 512,
    heightAt: heightFn,
    normalAt: (x: number, z: number, out: THREE.Vector3) => {
      const eps = 0.25
      const hx = (heightFn(x + eps, z) - heightFn(x - eps, z)) / (2 * eps)
      const hz = (heightFn(x, z + eps) - heightFn(x, z - eps)) / (2 * eps)
      return out.set(-hx, 1, -hz).normalize()
    },
    liquidHeightAt: () => -Infinity,
    liquidKindAt: () => 'none' as const,
  } as unknown as Terrain
  const game = { world, scene: new THREE.Scene(), time: 0, camera: new THREE.PerspectiveCamera(), input: { state: emptyInput() } } as unknown as Game
  return { world, terrain, game }
}

function upYOf(b: MiraBuggy): number {
  const q = b.body.rotation()
  return 1 - 2 * (q.x * q.x + q.z * q.z)
}

function yawDegOf(b: MiraBuggy): number {
  const q = b.body.rotation()
  const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(new THREE.Quaternion(q.x, q.y, q.z, q.w))
  return Math.atan2(-fwd.x, -fwd.z) * (180 / Math.PI)
}

describe('WheelSuspension Baja hydraulic shock primitives (#688)', () => {
  it('preserves DEFAULT_SUSPENSION symmetry while supporting Baja asymmetric rebound and hydraulic bump-stop dissipation', () => {
    const share = 30, travel = 0.3, radius = 0.68, dt = FIXED_DT
    const rates = springRates(share, travel, 9.81, DEFAULT_SUSPENSION)
    // Legacy DEFAULT_SUSPENSION stays unchanged (omega/cyber compatibility).
    const symReb = suspensionLoad(0.2, travel, 0.5, rates, share, radius, dt, DEFAULT_SUSPENSION)
    const bajaTune: SuspensionTune = { ...DEFAULT_SUSPENSION, damping: 0.45, reboundDamping: 1.05, bumpDamping: 3.0 }
    const bajaRates = springRates(share, travel, 9.81, bajaTune)
    const asymReb = suspensionLoad(0.2, travel, 0.5, bajaRates, share, radius, dt, bajaTune)
    expect(symReb).toBeGreaterThan(0)
    expect(asymReb).toBeLessThan(symReb)

    // In the bump-stop zone, hydraulic bumpDamping absorbs closing speed and damps rebound recoil.
    const noHyd = suspensionLoad(travel + 0.06, travel, 0.8, bajaRates, share, radius, dt, { ...bajaTune, bumpDamping: 0 })
    const withHyd = suspensionLoad(travel + 0.06, travel, 0.8, bajaRates, share, radius, dt, bajaTune)
    expect(noHyd).toBeGreaterThan(0)
    expect(withHyd).toBeLessThan(noHyd)
    expect(Number.isFinite(suspensionLoad(NaN, travel, NaN, bajaRates, share, radius, dt, bajaTune))).toBe(true)
  })

  it('progressiveSuspensionLoad delivers asymmetric compression/rebound dissipation, blow-off softening, and Euler stability capping', () => {
    const opts: BajaShockOptions = { vN: 0, share: 7.5, dt: FIXED_DT, gravity: 9.81, blowOffSpeed: 2.5, bumpRebound: 0.55, loadMax: 5.0 }
    const c = 58 * 0.8

    // Asymmetric energy dissipation over a compression + rebound cycle at |v| = 2.0 m/s:
    // compression work stored + damped > rebound work returned.
    const compLoad = progressiveSuspensionLoad(320, 2.0 * c, 2.6, 0.3, 270, 3.5, { ...opts, vN: -2.0 })
    const rebLoad = progressiveSuspensionLoad(320, -2.0 * c, 2.6, 0.3, 270, 3.5, { ...opts, vN: 2.0 })
    expect(compLoad).toBeGreaterThan(rebLoad * 2)

    // High-speed compression blow-off softens sharp spike hits above blowOffSpeed without changing low-speed damping.
    const sharpWithBlow = progressiveSuspensionLoad(180, 9.0 * c, 2.6, 0, 270, 3.5, { ...opts, vN: -9.0, blowOffSpeed: 2.5 })
    const sharpNoBlow = progressiveSuspensionLoad(180, 9.0 * c, 2.6, 0, 270, 3.5, { ...opts, vN: -9.0, blowOffSpeed: 0 })
    expect(sharpWithBlow).toBeLessThan(sharpNoBlow * 0.85)

    // Explicit-Euler stability cap prevents massive bump-stop hits from exceeding 0.85 * share * |vN|/dt + elastic cap.
    const hugeHit = progressiveSuspensionLoad(600, 15.0 * c, 2.6, 1.2, 420, 6.0, { ...opts, vN: -15.0 })
    const maxElastic = opts.share! * opts.gravity! * opts.loadMax!
    const maxDamper = (0.85 * opts.share! * 15.0) / FIXED_DT
    expect(hugeHit).toBeLessThanOrEqual(maxElastic + maxDamper + 1e-6)
    expect(Number.isFinite(progressiveSuspensionLoad(NaN, NaN, 2.6, NaN, 270, 3.5, opts))).toBe(true)
  })
})

describe('Buggy Baja shocks drop absorption and high-speed stability (#688)', () => {
  it('absorbs 6 m and 10 m flat-wheel drops cleanly without pogo-bouncing back into the air', () => {
    const runDrop = (dropHeight: number, overrides?: Record<string, number>) => {
      for (const p of params.all()) params.set(p.def.id, p.def.default)
      if (overrides) for (const [k, v] of Object.entries(overrides)) params.set(k, v)
      const { world, terrain, game } = makeTerrainWorld(() => 0, 9.81)
      const buggy = new MiraBuggy(game, terrain, new THREE.Vector3(0, dropHeight, 0), 0)
      buggy.isLocal = false
      buggy.teleport(new THREE.Vector3(0, dropHeight, 0), 0)
      try {
        const restY = buggy.restHeight()
        let firstTouchTick = -1
        let minYAfterTouch = Infinity
        let peakYAfterTrough = -Infinity
        let airTicksAfterTouch = 0
        let hitTrough = false
        for (let tick = 0; tick < 210; tick++) {
          buggy.fixedUpdate(FIXED_DT)
          world.step()
          const p = buggy.body.translation()
          const v = buggy.body.linvel()
          expect([p.x, p.y, p.z, v.x, v.y, v.z].every(Number.isFinite)).toBe(true)
          if (firstTouchTick < 0 && buggy.wheelsGrounded > 0) firstTouchTick = tick
          if (firstTouchTick >= 0) {
            if (!hitTrough) {
              if (p.y < minYAfterTouch) minYAfterTouch = p.y
              if (v.y >= 0) hitTrough = true
            } else {
              if (p.y > peakYAfterTrough) peakYAfterTrough = p.y
              if (buggy.wheelsGrounded === 0) airTicksAfterTouch++
            }
          }
        }
        return {
          restY,
          minYAfterTouch,
          overshoot: peakYAfterTrough - restY,
          airTicksAfterTouch,
          endVy: Math.abs(buggy.body.linvel().y),
          endUp: upYOf(buggy),
          endGrounded: buggy.wheelsGrounded,
        }
      } finally {
        buggy.dispose()
        world.free()
      }
    }

    const baja6m = runDrop(6)
    const legacy6m = runDrop(6, {
      'buggy.shocks': 70,
      'buggy.rebound': 1.0,
      'buggy.bumpStop': 0.7,
      'buggy.bumpDamp': 0,
    })
    expect(baja6m.minYAfterTouch).toBeGreaterThan(0.05)
    expect(baja6m.overshoot).toBeLessThan(0.45)
    expect(baja6m.overshoot).toBeLessThan(legacy6m.overshoot)
    expect(baja6m.airTicksAfterTouch).toBeLessThanOrEqual(legacy6m.airTicksAfterTouch)
    expect(baja6m.endGrounded).toBe(4)
    expect(baja6m.endUp).toBeGreaterThan(0.95)
    expect(baja6m.endVy).toBeLessThan(0.25)

    const baja10m = runDrop(10)
    expect(baja10m.minYAfterTouch).toBeGreaterThan(0)
    expect(baja10m.overshoot).toBeLessThan(0.55)
    expect(baja10m.endGrounded).toBe(4)
    expect(baja10m.endUp).toBeGreaterThan(0.95)
    expect(baja10m.endVy).toBeLessThan(0.25)
  })

  it('tracks directionally over high-speed rolling desert whoops and uneven camber without skittering or rolling', () => {
    // Realistic rolling desert whoops + gentle uneven cross-camber along z = -25..-140.
    const washboard = (x: number, z: number) => {
      if (z > -25 || z < -150) return 0
      const env = Math.min(1, (-25 - z) / 12, (z + 150) / 12)
      const whoops = Math.sin((z + 25) * 0.32)
      const camber = Math.sin((z + 25) * 0.19) * Math.sin(x * 0.14)
      return env * (0.16 * whoops + 0.08 * camber)
    }
    const { world, terrain, game } = makeTerrainWorld(washboard, 9.81)
    const buggy = new MiraBuggy(game, terrain, new THREE.Vector3(0, 1.2, 0), 0)
    buggy.isLocal = false
    try {
      for (let i = 0; i < 45; i++) { buggy.fixedUpdate(FIXED_DT); world.step() }
      buggy.input.y = 1
      buggy.motorSpeed = 28
      buggy.body.setLinvel({ x: 0, y: 0, z: -28 }, true)

      let minUp = 1
      let groundedWheelTicks = 0
      const runTicks = 210 // 3.5 s (~95 m across the whoops)
      for (let i = 0; i < runTicks; i++) {
        buggy.fixedUpdate(FIXED_DT)
        world.step()
        const p = buggy.body.translation()
        expect(Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z)).toBe(true)
        minUp = Math.min(minUp, upYOf(buggy))
        groundedWheelTicks += buggy.wheelsGrounded
      }
      const endPos = buggy.body.translation()
      expect(endPos.z).toBeLessThan(-75)
      expect(minUp).toBeGreaterThan(0.85)
      expect(Math.abs(endPos.x)).toBeLessThan(8)
      expect(Math.abs(yawDegOf(buggy))).toBeLessThan(20)
      // Keeps substantial tyre contact across bumpy crests instead of pogo-bouncing airborne.
      expect(groundedWheelTicks / (runTicks * 4)).toBeGreaterThan(0.7)
    } finally {
      buggy.dispose()
      world.free()
    }
  })

  it('exposes live tunable Baja suspension sliders with unified defaults and zero betaDefault (#680, #688)', () => {
    const shockParams = [buggyShocks, buggyRebound, buggyBumpStop, buggyRideHeight, buggySpringRate, buggyBumpDamp, buggyTravel]
    for (const p of shockParams) {
      expect(params.get(p.def.id)).toBe(p)
      expect('betaDefault' in p.def).toBe(false)
    }
    expect(buggyRebound.def.default).toBeGreaterThan(2.0)
    expect(buggyBumpDamp.def.default).toBeGreaterThan(2.0)
    expect(buggyRideHeight.def.default).toBeGreaterThanOrEqual(0.15)
    expect(buggyTravel.def.default).toBeCloseTo(0.4, 6)
  })
})
