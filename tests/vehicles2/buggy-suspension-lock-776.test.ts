/**
 * Buggy suspension bottom-out self-locking invariants (#776):
 *
 * Bug this catches:
 * At 25-35 m/s with even a 2.5-3 deg nose-down attitude, forward velocity leaks `+speed * sin(pitch)`
 * into `hitVelocity[i].y` (body-up mount velocity). Inside the Baja bump-stop zone (`toi < 0.40 m`),
 * multiplying that phantom positive velocity by asymmetric rebound (`2.4x`) and hydraulic bump-stop
 * rebound bleed (`1 + 3.5 * 0.55 * x = 2.925x`) against the 6g elastic spring cap produced negative
 * effective stiffness, cancelling the spring force to ~0 N and self-locking the chassis flat onto its
 * zero-friction waxed toboggan skid plate for 1-2+ seconds (even on flat ground) before occasionally
 * snapping violently into the air.
 *
 * Invariants:
 * 1. A Buggy compressed into its bump stop with a 2.5-3 deg nose-down pitch at 26-35 m/s on flat
 *    ground (coasting, cruising, or accelerating) recovers above bump-stop compression promptly
 *    (<= 0.50 s tucked) without getting pinned to the ground or launching into the air.
 * 2. High-speed off-road driving over rolling sloped terrain (concave/convex transitions and real
 *    procedural desert hills) never stays continuously bottomed out for > 0.60 s.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { emptyInput } from '../../src/core/Input'
import { FIXED_DT, GROUP_ALL, GROUP_TERRAIN, RAPIER, createWorld, groups, initPhysics } from '../../src/core/physics'
import type { Game } from '../../src/core/Game'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import type { Terrain } from '../../src/world/Terrain'
import { generateTerrain } from '../../src/world/terrain/generate'
import { defaultTerrainSettings } from '../../src/world/terrain/settings'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { createTerrainCollider } from '../../src/world/terrain/collider'

beforeAll(initPhysics)
afterEach(() => {
  for (const p of params.all()) params.set(p.def.id, p.def.default)
})

function makeFlatWorld() {
  const world = createWorld(9.81)
  const floorBody = world.createRigidBody(RAPIER.RigidBodyDesc.fixed())
  world.createCollider(
    RAPIER.ColliderDesc.cuboid(5000, 0.5, 5000)
      .setTranslation(0, -0.5, 0)
      .setFriction(1)
      .setRestitution(0)
      .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)),
    floorBody,
  )
  world.step()
  const terrain = {
    size: 2048,
    heightAt: () => 0,
    normalAt: (_x: number, _z: number, out: THREE.Vector3) => out.set(0, 1, 0),
    liquidHeightAt: () => -Infinity,
    liquidKindAt: () => 'none' as const,
  } as unknown as Terrain
  const game = {
    world,
    scene: new THREE.Scene(),
    time: 0,
    camera: new THREE.PerspectiveCamera(),
    input: { state: emptyInput() },
  } as unknown as Game
  return { world, terrain, game }
}

describe('Buggy suspension bottom-out recovery invariants (#776)', () => {
  it('never self-locks onto its skid plate after a high-speed nose-down bump-stop compression on flat ground', () => {
    const { world, terrain, game } = makeFlatWorld()
    try {
      const cases = [
        { label: '26 m/s half-throttle, 3 deg nose-down', speed: 26, pitchDeg: -3, throttle: 0.4 },
        { label: '35 m/s coast, 2.5 deg nose-down', speed: 35, pitchDeg: -2.5, throttle: 0 },
        { label: '35 m/s full throttle, 3 deg nose-down', speed: 35, pitchDeg: -3, throttle: 1 },
      ] as const

      for (const c of cases) {
        const buggy = new MiraBuggy(game, terrain, new THREE.Vector3(0, 0.8, 0), 0)
        buggy.isLocal = false
        buggy.botDriven = false
        try {
          // Warm smart suspension down to high-speed ride height before applying the compression.
          buggy.input.y = 1
          buggy.body.setLinvel({ x: 0, y: 0, z: -c.speed }, true)
          for (let i = 0; i < 120; i++) {
            buggy.fixedUpdate(FIXED_DT)
            world.step()
            buggy.postPhysics(FIXED_DT)
          }

          // Seat the chassis into the bump-stop zone with slight nose-down attitude at speed.
          const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), (c.pitchDeg * Math.PI) / 180)
          buggy.body.setTranslation({ x: 0, y: 0.22, z: 0 }, true)
          buggy.body.setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }, true)
          buggy.body.setLinvel({ x: 0, y: 0, z: -c.speed }, true)
          buggy.body.setAngvel({ x: 0, y: 0, z: 0 }, true)

          let maxTuckedRun = 0
          let run = 0
          let peakY = 0
          let recoveredY = 0
          for (let step = 0; step < 150; step++) {
            buggy.input.y = c.throttle
            buggy.input.x = 0
            buggy.fixedUpdate(FIXED_DT)
            world.step()
            buggy.postPhysics(FIXED_DT)

            const p = buggy.body.translation()
            expect(Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z)).toBe(true)
            peakY = Math.max(peakY, p.y)
            const frontD = Math.min(
              buggy.hitDistance[0] >= 0 ? buggy.hitDistance[0] : Infinity,
              buggy.hitDistance[1] >= 0 ? buggy.hitDistance[1] : Infinity,
            )
            const tucked = buggy.wheelsGrounded >= 3 && (p.y < 0.30 || frontD < 0.26)
            if (tucked) {
              run++
              if (run > maxTuckedRun) maxTuckedRun = run
            } else {
              run = 0
            }
            if (step === 49) recoveredY = p.y
          }

          // Must recover promptly out of the bump stop (<= 0.50 s vs 1.2-1.6 s unfixed) without staying pinned or catapulting.
          expect(maxTuckedRun * FIXED_DT, `${c.label}: stayed tucked for ${(maxTuckedRun * FIXED_DT).toFixed(2)}s`).toBeLessThanOrEqual(0.50)
          expect(recoveredY, `${c.label}: failed to recover ride height by 1.0s`).toBeGreaterThan(0.38)
          expect(peakY, `${c.label}: launched abnormally high on recovery`).toBeLessThan(1.0)
        } finally {
          buggy.dispose()
        }
      }
    } finally {
      world.free()
    }
  })

  it('never stays tucked to the ground for > 0.60 s during high-speed off-road driving over rolling hills', () => {
    const settings = { ...defaultTerrainSettings(), kind: 0, look: 1, duneHeight: 10, roughness: 0.5 }
    const data = generateTerrain(12345, settings)
    const sampler = new HeightSampler(data)
    const world = createWorld(9.81)
    const tc = createTerrainCollider(world, data, 0, 0)
    world.step()
    const terrain = {
      size: data.size,
      heightAt: (x: number, z: number) => sampler.heightAt(x, z),
      normalAt: (x: number, z: number, out: THREE.Vector3) => sampler.normalAt(x, z, out),
      liquidHeightAt: () => -Infinity,
      liquidKindAt: () => 'none' as const,
    } as unknown as Terrain
    const game = {
      world,
      scene: new THREE.Scene(),
      time: 0,
      camera: new THREE.PerspectiveCamera(),
      input: { state: emptyInput() },
    } as unknown as Game

    try {
      let maxTuckedRun = 0
      for (const runCfg of [
        { hdg: 0, throttle: 1.0, steer: 0 },
        { hdg: 1.1, throttle: 0.8, steer: 0.15 },
        { hdg: 2.3, throttle: 0.7, steer: 0 },
      ]) {
        const sh = sampler.heightAt(0, 0)
        const buggy = new MiraBuggy(game, terrain, new THREE.Vector3(0, sh + 1.0, 0), runCfg.hdg)
        buggy.isLocal = false
        buggy.botDriven = false
        try {
          let run = 0
          for (let step = 0; step < 450; step++) {
            buggy.input.y = step > 20 ? runCfg.throttle : 0
            buggy.input.x = step > 40 ? runCfg.steer : 0
            buggy.fixedUpdate(FIXED_DT)
            world.step()
            buggy.postPhysics(FIXED_DT)

            const p = buggy.body.translation()
            const v = buggy.body.linvel()
            const spd = Math.hypot(v.x, v.y, v.z)
            const groundedD = buggy.hitDistance.filter(d => d >= 0)
            const frontD = Math.min(
              buggy.hitDistance[0] >= 0 ? buggy.hitDistance[0] : Infinity,
              buggy.hitDistance[1] >= 0 ? buggy.hitDistance[1] : Infinity,
            )
            const clr = p.y - sampler.heightAt(p.x, p.z)
            const tucked = buggy.wheelsGrounded >= 3 && spd > 10 && (clr < 0.28 || (frontD < 0.28 && Math.max(...groundedD) < 0.38))
            if (tucked) {
              run++
              if (run > maxTuckedRun) maxTuckedRun = run
            } else {
              run = 0
            }
          }
        } finally {
          buggy.dispose()
        }
      }
      expect(maxTuckedRun * FIXED_DT, `stayed tucked off-road for ${(maxTuckedRun * FIXED_DT).toFixed(2)}s`).toBeLessThanOrEqual(0.60)
    } finally {
      world.removeCollider(tc, false)
      world.free()
    }
  })
})
