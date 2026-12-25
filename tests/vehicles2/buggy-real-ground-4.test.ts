/**
 * Buggy real-ground stability invariants (#4):
 *
 * Bugs these catch:
 * 1. Production handling drifting before beta sign-off (`buggy.roughGroundAssist` must default to 0
 *    and activate on beta via `betaDefault: 1`, leaving `Classic`/`Direct` unassisted).
 * 2. Low rough-ground bump hops (< 0.85 m clearance) letting #555 held airRoll tip the Buggy onto
 *    its side mid-corner or letting airborne 4WS snap wheels to +/-22.5 deg on touchdown.
 * 3. Mid-turn crest launches (grounded === 0) spinning freely 60+ deg sideways in midair, or
 *    mid-air yaw damping introducing unwanted pitch/roll auto-leveling or weathervaning at yawRate = 0.
 * 4. Deliberate high ramp jumps losing #555 continuous air-roll, barrel-roll completion, or 4WS reach.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { buggyAirRoll, params } from '../../shared/params'
import { BUGGY_PRESETS, buggyFin, buggyRoughGroundAssist, buggyStability, buggySteerFollow } from '../../src/vehicles/buggyParams'
import { FIXED_DT, GROUP_ALL, GROUP_TERRAIN, RAPIER, createWorld, groups, initPhysics } from '../../src/core/physics'
import { emptyInput } from '../../src/core/Input'
import type { Game } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import { island } from '../bots/island'
import { onGround } from '../vehicles/groundScenarios'
import { slip } from '../vehicles/miraScenarios'

beforeAll(initPhysics)
afterEach(() => {
  for (const p of params.all()) params.set(p.def.id, p.def.default)
})

function applyAssisted(opts: { roughGroundAssist: number; airRoll: number }) {
  const assisted = BUGGY_PRESETS.find(p => p.name === 'Assisted')!
  for (const [k, v] of Object.entries(assisted.values)) params.set(k, v)
  params.set(buggyRoughGroundAssist.def.id, opts.roughGroundAssist)
  params.set(buggyAirRoll.def.id, opts.airRoll)
}

function findFlattestStrip(world: RAPIER.World, seed: number) {
  const terrain = island(world, seed)
  const half = terrain.size / 2 - 600
  let best = { x: 0, z: 0, heading: 0, roughness: Infinity }
  for (let x = -half; x <= half; x += 80) for (let z = -half; z <= half; z += 80) for (let k = 0; k < 8; k++) {
    const heading = (k * Math.PI) / 4, dx = -Math.sin(heading), dz = -Math.cos(heading)
    const hs: number[] = []
    let dry = true
    for (let s = 0; s <= 600 && dry; s += 10) {
      const px = x + dx * s, pz = z + dz * s, h = terrain.heightAt(px, pz)
      if (h < (terrain.liquidHeightAt?.(px, pz) ?? -Infinity) + 2) dry = false
      hs.push(h)
    }
    if (!dry) continue
    const mean = hs.reduce((a, b) => a + b, 0) / hs.length
    const roughness = Math.max(...hs.map(h => Math.abs(h - mean)))
    if (roughness < best.roughness) best = { x, z, heading, roughness }
  }
  return { terrain, ...best }
}

function runIslandTurn(seed: number, v: number, lock: number, windowSec = 2.5) {
  const world = createWorld(9.81)
  const st = findFlattestStrip(world, seed)
  const game = { world, scene: new THREE.Scene(), tick: 0, input: { state: emptyInput() } } as unknown as Game
  const start = new THREE.Vector3(st.x, st.terrain.heightAt(st.x, st.z) + 1.5, st.z)
  const b = new MiraBuggy(game, st.terrain as unknown as Terrain, start, st.heading)
  b.isLocal = false
  const step = (each?: () => void) => { b.fixedUpdate(FIXED_DT); world.step(); b.postPhysics(FIXED_DT); each?.() }
  try {
    for (let i = 0; i < 1 / FIXED_DT; i++) step()
    const dir = new THREE.Vector3(-Math.sin(st.heading), 0, -Math.cos(st.heading))
    b.input.y = 1
    b.motorSpeed = v
    for (let i = 0; i < 1 / FIXED_DT; i++) step(() => {
      const l = b.body.linvel()
      b.body.setLinvel({ x: dir.x * v, y: l.y, z: dir.z * v }, true)
    })

    let t = 0, worstSlip = 0, minUp = 1
    const steps = Math.round(windowSec / FIXED_DT)
    for (let i = 0; i < steps; i++) {
      step(() => {
        t += FIXED_DT
        b.input.x = t <= 1 ? lock : 0
        const r = b.body.rotation()
        minUp = Math.min(minUp, 1 - 2 * (r.x * r.x + r.z * r.z))
        const l = b.body.linvel()
        if (Math.hypot(l.x, l.z) > 2) worstSlip = Math.max(worstSlip, Math.abs(slip(b)))
      })
    }
    const p = b.body.translation()
    const q = b.body.rotation()
    return {
      worstSlip,
      minUp,
      endSlip: Math.abs(slip(b)),
      endPos: [p.x, p.y, p.z] as const,
      endRot: [q.x, q.y, q.z, q.w] as const,
    }
  } finally {
    b.dispose()
    world.free()
  }
}

function bodyRollRate(b: MiraBuggy): number {
  const q = b.body.rotation(), av = b.body.angvel()
  const r02 = 2 * (q.x * q.z + q.w * q.y)
  const r12 = 2 * (q.y * q.z - q.w * q.x)
  const r22 = 1 - 2 * (q.x * q.x + q.y * q.y)
  return av.x * r02 + av.y * r12 + av.z * r22
}

describe('Buggy real-ground stability (#4)', () => {
  it('enables rough-ground assist by default (1) and stays deterministic when turned off (0)', () => {
    expect(buggyRoughGroundAssist.def.default).toBe(1)

    applyAssisted({ roughGroundAssist: 0, airRoll: 0 })
    const a = runIslandTurn(3, 30, 0.5, 2.0)
    applyAssisted({ roughGroundAssist: 0, airRoll: 0 })
    const b = runIslandTurn(3, 30, 0.5, 2.0)
    expect(a.endPos).toEqual(b.endPos)
    expect(a.endRot).toEqual(b.endRot)
  })

  it('30 m/s half-lock-for-1s on real uneven terrain stays upright with substantially lower slip under unified defaults', async () => {
    // Compare canonical #4 scenarios on real generated islands (Islands 1, 23, 13 with unified waterwaysV2 terrain).
    applyAssisted({ roughGroundAssist: 0, airRoll: buggyAirRoll.def.default })
    const beforeI1Win = runIslandTurn(1, 30, 0.5, 2.5)
    const beforeI23 = await onGround(23, 30, false, 0.5)
    const beforeI13 = await onGround(13, 30, false, 0.5)

    applyAssisted({ roughGroundAssist: 1, airRoll: buggyAirRoll.def.default })
    const betaI1Win = runIslandTurn(1, 30, 0.5, 2.5)
    const betaI23 = await onGround(23, 30, false, 0.5)
    const betaI13 = await onGround(13, 30, false, 0.5)

    // Island 1 (0..2.5 s turn+recovery window): stays upright over the 30 m/s crest jump, prevents
    // spin-out (and strictly beats unassisted whenever unassisted spins past 45 deg), and settles
    // cleanly under swept-cylinder contact (#691).
    expect(betaI1Win.minUp).toBeGreaterThan(0.4)
    if (beforeI1Win.worstSlip > 45) expect(betaI1Win.worstSlip).toBeLessThan(beforeI1Win.worstSlip)
    expect(betaI1Win.worstSlip).toBeLessThan(85)
    expect(betaI1Win.endSlip).toBeLessThan(15)

    // The strip is flat, but the turn leaves it, and a drive into a cliff says nothing about the Buggy. This used Islands 7
    // and 3 until the outer roads got their valleys (#1009): 7's turn now meets a rock 19 m high, 3's a slope of 27 degrees.
    for (const drive of [betaI23, betaI13]) expect(drive.steepest, 'the turn meets a cliff: take another island').toBeLessThan(20)

    // Island 23 (full 6 s canonical #4 run): stays upright and the slide ends. Its slip angle is not
    // pinned: it is one chaotic crest flight, and on the island used before it swung from 31 to 96 deg
    // when held throttle stopped pitching the car in the air (#712). Slip is tuning; report it with
    // the handling report, not here.
    void beforeI23
    expect(betaI23.upright).toBeGreaterThan(0.7)
    expect(Number.isFinite(betaI23.settled)).toBe(true)

    // Island 13 (full 6 s canonical #4 run): avoids the rollover the unassisted car has there, cuts
    // slip by more than 10%, and settles cleanly.
    expect(betaI13.upright).toBeGreaterThan(0.4)
    expect(betaI13.worstSlip).toBeLessThan(beforeI13.worstSlip * 0.9)
    expect(betaI13.worstSlip).toBeLessThan(110)
    expect(Number.isFinite(betaI13.settled)).toBe(true)
  })

  it('damps mid-turn airborne yaw rate without pitch/roll auto-leveling, without acting at yawRate = 0, and stays off on Classic/Direct', () => {
    const makeAir = () => {
      const world = new RAPIER.World({ x: 0, y: 0, z: 0 })
      const game = { world, scene: new THREE.Scene(), tick: 0, input: { state: emptyInput() } } as unknown as Game
      const terrain = {
        size: 512,
        heightAt: () => -100,
        normalAt: (_x: number, _z: number, out: THREE.Vector3) => out.set(0, 1, 0),
        liquidHeightAt: () => -Infinity,
        liquidKindAt: () => 'none' as const,
      } as unknown as Terrain
      const b = new MiraBuggy(game, terrain, new THREE.Vector3(0, 40, 0), 0)
      b.isLocal = false
      return { world, b }
    }

    // 1. Assisted with yawRate = -1.3 rad/s at 30 m/s: damps yaw cleanly while leaving a 30 deg bank untouched (zero roll auto-level).
    applyAssisted({ roughGroundAssist: 1, airRoll: buggyAirRoll.def.default })
    const { world: w1, b: b1 } = makeAir()
    try {
      const bank30 = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), 30 * Math.PI / 180)
      b1.body.setRotation(bank30, true)
      b1.body.setLinvel({ x: 0, y: 0, z: -30 }, true)
      b1.body.setAngvel({ x: 0, y: -1.3, z: 0 }, true)
      for (let i = 0; i < 45; i++) { b1.fixedUpdate(FIXED_DT); w1.step() }
      expect(Math.abs(b1.body.angvel().y)).toBeLessThan(0.35)
      // Hands-off bank stays ballistic (zero roll auto-leveling).
      const q = b1.body.rotation()
      const rollDeg = Math.atan2(2 * (q.x * q.y + q.w * q.z), 1 - 2 * (q.x * q.x + q.z * q.z)) * 180 / Math.PI
      expect(Math.abs(rollDeg - 30)).toBeLessThan(3)
    } finally { b1.dispose(); w1.free() }

    // 2. Yawed 30 deg sideways with yawRate = 0: zero weathervaning torque (preserves airStraighten = 0).
    const { world: w2, b: b2 } = makeAir()
    try {
      const yaw30 = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), 30 * Math.PI / 180)
      b2.body.setRotation(yaw30, true)
      b2.body.setLinvel({ x: 0, y: 0, z: -30 }, true)
      b2.body.setAngvel({ x: 0, y: 0, z: 0 }, true)
      for (let i = 0; i < 45; i++) { b2.fixedUpdate(FIXED_DT); w2.step() }
      expect(Math.abs(b2.body.angvel().y)).toBeLessThan(0.02)
    } finally { b2.dispose(); w2.free() }

    // 3. Classic/Direct (all assists 0): mid-air yaw damping stays off even with roughGroundAssist = 1.
    params.set(buggySteerFollow.def.id, 0)
    params.set(buggyFin.def.id, 0)
    params.set(buggyStability.def.id, 0)
    const { world: w3, b: b3 } = makeAir()
    try {
      b3.body.setLinvel({ x: 0, y: 0, z: -30 }, true)
      b3.body.setAngvel({ x: 0, y: -1.3, z: 0 }, true)
      for (let i = 0; i < 45; i++) { b3.fixedUpdate(FIXED_DT); w3.step() }
      expect(Math.abs(b3.body.angvel().y)).toBeGreaterThan(1.0)
    } finally { b3.dispose(); w3.free() }
  })

  it('preserves full continuous air-roll, barrel-roll completion, and airborne 4WS reach on deliberate high jumps', () => {
    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    const floorBody = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(0, -1, 0))
    world.createCollider(RAPIER.ColliderDesc.cuboid(200, 1, 200).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)), floorBody)
    const game = { world, scene: new THREE.Scene(), tick: 0, input: { state: emptyInput() } } as unknown as Game
    const terrain = {
      size: 512,
      heightAt: () => 0,
      normalAt: (_x: number, _z: number, out: THREE.Vector3) => out.set(0, 1, 0),
      liquidHeightAt: () => -Infinity,
      liquidKindAt: () => 'none' as const,
    } as unknown as Terrain

    applyAssisted({ roughGroundAssist: 1, airRoll: buggyAirRoll.def.default })
    const b = new MiraBuggy(game, terrain, new THREE.Vector3(0, 140, 0), 0)
    b.isLocal = false
    try {
      b.body.setLinvel({ x: 0, y: 20, z: -25 }, true)
      b.input.x = 1
      b.input.y = 1
      let accumRoll = 0
      let maxSteerFront = 0
      for (let i = 0; i < 210; i++) {
        b.fixedUpdate(FIXED_DT)
        world.step()
        b.postPhysics(FIXED_DT)
        accumRoll += bodyRollRate(b) * FIXED_DT
        maxSteerFront = Math.max(maxSteerFront, Math.abs((b as unknown as { steerFront: number }).steerFront))
      }
      // Deliberate high jump unlocks full airborne 4WS reach (~45 deg) and completes a full 360+ deg barrel roll.
      expect(maxSteerFront).toBeGreaterThan((45 * Math.PI / 180) * 0.85)
      expect(accumRoll).toBeLessThan(-Math.PI * 2)
    } finally {
      b.dispose()
      world.free()
    }
  })
})
