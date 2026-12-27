/**
 * Regression invariants for #1334 ("Ferns flip and spasm violently when driving through them").
 *
 * Bugs these catch:
 * 1. Driving straight through a fern's center whipped the fern 180 degrees backward as the rear
 *    bumper cleared it, and turning/reversing over a flattened fern spun it violently with the hull.
 * 2. Multi-hull contact (player + bot) used winner-take-all switching that snapped lean direction
 *    on consecutive frames.
 * 3. Repacking GroveFerns `near`/`mid` InstancedMesh slots after `publishLandHulls` left GPU
 *    `instanceIndex` keys mismatched against stale roots, rotating ferns around neighbor roots;
 *    and unsorted 32-slot truncation evicted player-adjacent ferns or split near/mid LOD cross-fades.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { FIXED_DT, RAPIER, createWorld, initPhysics } from '../../src/core/physics'
import {
  FERN_LEAN,
  combinePlantLeans,
  leanVertex,
  newFernLeanState,
  plantLean,
  standing,
  stepFernLean,
  type LeanHull,
} from '../../src/world/terrain/fernLean'
import {
  LAND_PART_PLANTS,
  addPartingPlants,
  clearLandHulls,
  landPartActiveCount,
  landPartGap,
  landPartKey,
  landPartPatch,
  landPartSlotAt,
  publishLandHulls,
  syncLandPartPlants,
  type PartingPlant,
} from '../../src/world/terrain/landParting'
import { GROVE_FERN } from '../../src/world/terrain/groveFernSites'
import { largeFern } from '../../src/world/terrain/redwoods/largeFern'

afterEach(() => {
  clearLandHulls()
})

const BUGGY_HULL = { halfHeight: 0.5, halfLength: 1.9, halfWidth: 0.95 }
const GAP = landPartGap.value
const REACH = GROVE_FERN.reach

function wrapDeltaAngle(a: number, b: number): number {
  let d = b - a
  while (d > Math.PI) d -= Math.PI * 2
  while (d < -Math.PI) d += Math.PI * 2
  return Math.abs(d)
}

describe('Grove fern smooth parting & zero-flip invariants (#1334)', () => {
  it('parts and lays a real fern smoothly through a direct center pass with zero rear-bumper whip-back', () => {
    const geom = largeFern(7, 'near')
    const pos = geom.getAttribute('position')
    const count = pos.count
    const rest = new Float32Array(count * 3)
    const sink = 0.04
    for (let i = 0; i < count; i++) {
      rest[i * 3] = pos.getX(i)
      rest[i * 3 + 1] = pos.getY(i) + sink
      rest[i * 3 + 2] = pos.getZ(i)
    }
    const prev = new Float32Array(rest)
    const cur = new Float32Array(count * 3)

    const state = newFernLeanState()
    const target = standing()
    const out = standing()
    const at = { x: 0, y: 0, z: 0 }

    const speed = 10 // m/s driving straight along +Z over fern at (0, 0, 0)
    const floor = 0.4
    let maxStepJump = 0
    let maxDepartureStepJump = 0
    let maxFloorOver = 0
    let maxSunk = 0
    let maxCentroidBackwardAfterPass = 0
    let passedUnder = false

    // Drive from z = -6 m to z = +10 m, then let fern recover for 3.5 s.
    const totalSteps = Math.round(5.2 / FIXED_DT)
    for (let step = 0; step < totalSteps; step++) {
      const z = -6 + step * speed * FIXED_DT
      const hull: LeanHull = {
        x: 0, y: floor + BUGGY_HULL.halfHeight, z,
        ...BUGGY_HULL, fx: 0, fz: 1, vx: 0, vz: speed,
      }
      plantLean(hull, 0, 0, 0, REACH, GAP, target)
      stepFernLean(state, target, FIXED_DT, out)

      const under = Math.abs(z) < 1.2
      if (under) passedUnder = true

      let sumZ = 0
      for (let i = 0; i < count; i++) {
        const rx = rest[i * 3], ry = rest[i * 3 + 1], rz = rest[i * 3 + 2]
        leanVertex(out, rx, ry, rz, at)
        expect(Number.isFinite(at.x + at.y + at.z)).toBe(true)
        cur[i * 3] = at.x; cur[i * 3 + 1] = at.y; cur[i * 3 + 2] = at.z
        maxSunk = Math.max(maxSunk, Math.min(ry, 0) - at.y)
        if (under) maxFloorOver = Math.max(maxFloorOver, at.y - (floor - 0.05))
        const jump = Math.hypot(at.x - prev[i * 3], at.y - prev[i * 3 + 1], at.z - prev[i * 3 + 2])
        if (step > 0) {
          maxStepJump = Math.max(maxStepJump, jump)
          if (passedUnder && z > 1.2) maxDepartureStepJump = Math.max(maxDepartureStepJump, jump)
        }
        sumZ += at.z
      }
      prev.set(cur)

      // Once the hull has passed over the fern, the fern must NEVER whip backward (-Z).
      if (passedUnder && z > 1.2) {
        const centroidZ = sumZ / count
        maxCentroidBackwardAfterPass = Math.min(maxCentroidBackwardAfterPass, centroidZ)
      }
    }

    expect(passedUnder).toBe(true)
    expect(maxSunk, 'no vertex driven under ground').toBeLessThanOrEqual(1e-6)
    expect(maxFloorOver, 'under hull, every vertex clears hull floor').toBeLessThanOrEqual(1e-3)
    // Entry fold stays within the rate-limited arc bound (derived from layPressRate; catches single-frame snaps like the 1.49 m unsmoothed jump).
    const maxSmoothEntryJump = FERN_LEAN.far * REACH * Math.PI * (FERN_LEAN.layPressRate * FIXED_DT) * 1.15
    expect(maxStepJump, 'smooth rate-limited per-frame vertex displacement').toBeLessThan(maxSmoothEntryJump)
    // Departure/recovery after clearing the rear bumper stays calm and continuous (zero whip-back snap).
    expect(maxDepartureStepJump, 'calm departure/recovery per-frame vertex displacement').toBeLessThan(0.15)
    // Centroid stays forward / upright after clearing the rear bumper, never whipping backward.
    expect(maxCentroidBackwardAfterPass, 'no rear-bumper backward whip').toBeGreaterThan(-0.08)
    // Fully recovered upright after the drive.
    expect(out.angle).toBeLessThan(0.01)
    expect(1 - out.keep).toBeLessThan(0.02)
  })

  it('never spins or flips 180 degrees when turning and reversing directly over a fern', () => {
    const state = newFernLeanState()
    const target = standing()
    const out = standing()
    const floor = 0.4

    // 1. Drive forward onto the fern at (0, 0, 0).
    for (let step = 0; step < 30; step++) {
      const z = -2.5 + step * 0.09
      const hull: LeanHull = {
        x: 0, y: floor + BUGGY_HULL.halfHeight, z,
        ...BUGGY_HULL, fx: 0, fz: 1, vx: 0, vz: 5.4,
      }
      plantLean(hull, 0, 0, 0, REACH, GAP, target)
      stepFernLean(state, target, FIXED_DT, out)
    }
    expect(1 - out.keep, 'fern is flattened under hull').toBeGreaterThan(0.8)

    // 2. Spin the hull 180 degrees over 1.5 s while parked over the fern, then reverse away.
    let prevLayAngle = Math.atan2(out.fz, out.fx)
    let maxLayTurnPerStep = 0
    for (let step = 0; step < 120; step++) {
      const yaw = Math.min(Math.PI, (step / 90) * Math.PI)
      const fx = Math.sin(yaw), fz = Math.cos(yaw)
      const reversing = step >= 90
      const z = reversing ? -(step - 90) * 0.12 : 0.1
      const hull: LeanHull = {
        x: 0, y: floor + BUGGY_HULL.halfHeight, z,
        ...BUGGY_HULL, fx, fz, vx: reversing ? 0 : 0, vz: reversing ? -7.2 : 0,
      }
      plantLean(hull, 0, 0, 0, REACH, GAP, target)
      stepFernLean(state, target, FIXED_DT, out)
      expect(Number.isFinite(out.x + out.z + out.angle + out.fx + out.fz + out.keep)).toBe(true)
      const layAngle = Math.atan2(out.fz, out.fx)
      maxLayTurnPerStep = Math.max(maxLayTurnPerStep, wrapDeltaAngle(prevLayAngle, layAngle))
      prevLayAngle = layAngle
    }

    expect(
      maxLayTurnPerStep,
      'laid-down fern direction turns smoothly within layTurnRate instead of helicopter-spinning',
    ).toBeLessThanOrEqual(FERN_LEAN.layTurnRate * FIXED_DT + 1e-4)
  })

  it('blends multi-hull contacts continuously without winner-take-all direction snaps', () => {
    const state = newFernLeanState()
    const target = standing()
    const out = standing()
    const floor = 0.4
    let prevLx = 0, prevLz = 0, maxLeanDelta = 0

    for (let step = 0; step < 90; step++) {
      const t = step * FIXED_DT
      // Hull A slides past on -X while Hull B slides past on +X, trading dominance mid-crossing.
      const hullA: LeanHull = {
        x: -1.9 - 0.5 * Math.sin(t * 2), y: floor + BUGGY_HULL.halfHeight, z: -2 + t * 3,
        ...BUGGY_HULL, fx: 0, fz: 1, vx: 0, vz: 3,
      }
      const hullB: LeanHull = {
        x: 1.9 + 0.5 * Math.cos(t * 2), y: floor + BUGGY_HULL.halfHeight, z: 2 - t * 3,
        ...BUGGY_HULL, fx: 0, fz: -1, vx: 0, vz: -3,
      }
      combinePlantLeans([hullA, hullB], 2, 0, 0, 0, REACH, GAP, target)
      stepFernLean(state, target, FIXED_DT, out)
      expect(Number.isFinite(out.x + out.z + out.angle + out.fx + out.fz + out.keep)).toBe(true)
      const lx = out.x * out.angle, lz = out.z * out.angle
      if (step > 0) maxLeanDelta = Math.max(maxLeanDelta, Math.hypot(lx - prevLx, lz - prevLz))
      prevLx = lx; prevLz = lz
    }

    expect(maxLeanDelta, 'no single-frame multi-hull lean snap').toBeLessThan(0.25)
  })

  it('keeps GPU uniform slots synced after dynamic instance repacks, shares near/mid LOD lean, and prioritizes player ferns', async () => {
    await initPhysics()
    const sim = createWorld(9.81)
    const patchNear = landPartPatch()
    const patchMid = landPartPatch()
    let partList: PartingPlant[] = []
    const stop = addPartingPlants(() => partList)
    try {
      const player = sim.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, 0.9, 0).setGravityScale(0))
      sim.createCollider(RAPIER.ColliderDesc.cuboid(0.95, 0.5, 1.9), player)
      player.setLinvel({ x: 0, y: 0, z: 6 }, true)

      // Distant bot surrounded by 55 ferns (more than LAND_PART_PLANTS) competing for slots.
      const bot = sim.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(120, 0.9, 0).setGravityScale(0))
      sim.createCollider(RAPIER.ColliderDesc.cuboid(0.95, 0.5, 1.9), bot)

      // Frame 1: Fern A (id=101) is right under the player in BOTH near (slot 2) and mid (slot 5);
      // Fern B (id=102) is 4 m away at slot 3; 55 ferns cluster around the distant bot.
      partList = [
        { x: 0, y: 0, z: 0.2, key: landPartKey(patchNear, 2), reach: REACH, id: 101, lean: true },
        { x: 0, y: 0, z: 0.2, key: landPartKey(patchMid, 5), reach: REACH, id: 101, lean: true },
        { x: 4, y: 0, z: 0, key: landPartKey(patchNear, 3), reach: REACH, id: 102, lean: true },
      ]
      for (let i = 0; i < 55; i++) {
        const angle = (i / 55) * Math.PI * 2
        partList.push({
          x: 120 + Math.cos(angle) * 0.8, y: 0, z: Math.sin(angle) * 0.8,
          key: landPartKey(patchMid, 100 + i), reach: REACH, id: 1000 + i, lean: true,
        })
      }

      publishLandHulls([player, bot], 2048, FIXED_DT)
      expect(landPartActiveCount()).toBeLessThanOrEqual(LAND_PART_PLANTS)

      // Collect published slots keyed by `key`.
      const byKey = () => {
        const m = new Map<number, { rootX: number; rootZ: number; leanX: number; leanZ: number; layX: number; layZ: number }>()
        for (let i = 0; i < landPartActiveCount(); i++) {
          const { plant, lean } = landPartSlotAt(i)
          m.set(plant.z, { rootX: plant.x, rootZ: plant.y, leanX: lean.x, leanZ: lean.y, layX: lean.z, layZ: lean.w })
        }
        return m
      }

      const beforeRepack = byKey()
      const nearA = beforeRepack.get(landPartKey(patchNear, 2))
      const midA = beforeRepack.get(landPartKey(patchMid, 5))
      expect(nearA, 'player-adjacent fern keeps its slot even with 55 bot ferns').toBeDefined()
      expect(midA, 'mid LOD copy of player-adjacent fern also keeps its slot').toBeDefined()
      // Exact LOD parity between near and mid cross-fade meshes.
      expect(nearA!.layX).toBeCloseTo(midA!.layX, 6)
      expect(nearA!.layZ).toBeCloseTo(midA!.layZ, 6)
      expect(nearA!.leanX).toBeCloseTo(midA!.leanX, 6)
      expect(nearA!.leanZ).toBeCloseTo(midA!.leanZ, 6)
      // Upright distant fern B (4 m away) must not waste a slot.
      expect(beforeRepack.has(landPartKey(patchNear, 3))).toBe(false)

      // Frame 1 update(): simulate GroveFerns.update() repacking slots when the camera moves!
      // Fern A moves from slot 2 -> slot 9 (near) and slot 5 -> slot 14 (mid), while an upright fern C takes slot 2.
      partList = [
        { x: 5.5, y: 0, z: 1.0, key: landPartKey(patchNear, 2), reach: REACH, id: 205, lean: true },
        { x: 0, y: 0, z: 0.2, key: landPartKey(patchNear, 9), reach: REACH, id: 101, lean: true },
        { x: 0, y: 0, z: 0.2, key: landPartKey(patchMid, 14), reach: REACH, id: 101, lean: true },
      ]
      syncLandPartPlants()

      const afterRepack = byKey()
      // Stale slot 2 must NOT carry Fern A's root/lean anymore (would have rotated Fern C around Fern A's root!).
      expect(afterRepack.has(landPartKey(patchNear, 2))).toBe(false)
      // New slots 9 and 14 carry Fern A's exact root and lean.
      const movedNearA = afterRepack.get(landPartKey(patchNear, 9))
      const movedMidA = afterRepack.get(landPartKey(patchMid, 14))
      expect(movedNearA).toBeDefined()
      expect(movedMidA).toBeDefined()
      expect(movedNearA!.rootX).toBeCloseTo(0, 6)
      expect(movedNearA!.rootZ).toBeCloseTo(0.2, 6)
      expect(movedNearA!.layZ).toBeCloseTo(nearA!.layZ, 6)
      expect(movedMidA!.layZ).toBeCloseTo(movedNearA!.layZ, 6)
    } finally {
      stop()
      sim.free()
    }
  })
})
