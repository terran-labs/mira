/**
 * Glacial sea-ice collider tiling and recenter stability (#1619).
 *
 * Bugs caught:
 *  - Rebuilding > 2 km of Glacial sea-ice trimeshes synchronously on every 96 m window recenter.
 *  - Dropping ice support or causing a wheel/chassis seam snag across 128 m tile boundaries.
 *  - Losing #1471/#1403 sheet vs sloping-shelf friction, sea-glide elevation, or Build Mode rebuilds.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { Vector3 } from 'three/webgpu'
import { surfaceSeaIceFriction, worldGravity } from '../../shared/params'
import {
  seaFloeBasinSize, seaFloeBasins, seaLeadCount, seaLeadGreatCount, seaLeadGreatLength, seaLeadGreatWidth,
  seaLeadLength, seaLeadPools, seaLeadRagged, seaLeadShelf, seaLeadWidth,
} from '../../shared/seaLeadParams'
import { createWorld, GROUP_ALL, GROUP_TERRAIN, groups, initPhysics, RAPIER } from '../../src/core/physics'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import { applyPlanet } from '../../src/world/planets'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import { colliderMarginFor, createTerrainCollider } from '../../src/world/terrain/collider'
import { LeadKeeper } from '../../src/world/terrain/leadKeeper'
import { ProceduralTerrain } from '../../src/world/terrain/ProceduralTerrain'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { createSeaIceColliders, raiseSeaIceCollider, recenterSeaIceColliders } from '../../src/world/terrain/seaIce'
import { iceTopAt, iceTopGrid, LEAD_WATER_EPS, planLeads, type LeadOptions } from '../../src/world/terrain/seaLeads'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { harness } from '../vehicles2/harness'
import { sharedTerrain } from './sharedTerrain'

const leadOptions = (): LeadOptions => ({
  leads: seaLeadCount.value, pools: seaLeadPools.value, width: seaLeadWidth.value, length: seaLeadLength.value,
  shelf: seaLeadShelf.value, great: seaLeadGreatCount.value, greatLength: seaLeadGreatLength.value,
  greatWidth: seaLeadGreatWidth.value, basins: seaFloeBasins.value, basinSize: seaFloeBasinSize.value,
  ragged: seaLeadRagged.value,
})

function glacialWorld(seed = 526290) {
  applyPlanet('ice', seed)
  snapSeaLevel()
  const data = sharedTerrain(seed, currentTerrainSettings())
  const sea = seaLevel()
  const plan = planLeads(data, sea, leadOptions())
  const tops = iceTopGrid(data, plan)
  return { data, sea, plan, tops }
}

beforeAll(initPhysics)
afterEach(() => {
  surfaceSeaIceFriction.value = surfaceSeaIceFriction.def.default
  applyPlanet('volcanic', 1)
  snapSeaLevel()
})

describe('tiled Glacial sea-ice colliders (#1619)', () => {
  it('recenter keeps interior tiles untouched, recycles across seam wraps, and preserves full margin coverage and friction', () => {
    const { data, sea, plan, tops } = glacialWorld(526290)
    const world = createWorld(9.81)
    const sampler = new HeightSampler(data)
    const half = data.size / 2
    const margin = Math.min(data.resolution - 1, colliderMarginFor(data.cell)) * data.cell
    try {
      const ice = createSeaIceColliders(world, data, -28, 0, sea, tops)
      expect(ice.length).toBeGreaterThan(2)
      expect(ice[0].friction()).toBeCloseTo(surfaceSeaIceFriction.value, 6)
      expect(ice.some(c => Math.abs(c.friction() - 1) < 1e-6)).toBe(true)
      expect(world.colliders.len()).toBe(ice.length)

      const assertCoverageAndFriction = (cx: number, cz: number, yOff = 0) => {
        world.step()
        const span = half + margin - 2
        const edgeOffsets = [
          [span, 0], [-span, 0], [0, span], [0, -span],
          [span, span], [-span, span], [span, -span], [-span, -span],
          [0, 0], [-64, 0], [64, 0], [0, -64], [0, 64],
        ]
        for (const [ox, oz] of edgeOffsets) {
          const qx = cx + ox, qz = cz + oz
          const expected = iceTopAt(data, tops, qx, qz) + yOff
          const ray = new RAPIER.Ray({ x: qx, y: expected + 60, z: qz }, { x: 0, y: -1, z: 0 })
          const hit = world.castRay(ray, 200, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, groups(GROUP_ALL, GROUP_TERRAIN))
          expect(hit, `missing sea-ice collider at (${qx}, ${qz}) around (${cx}, ${cz})`).not.toBeNull()
          expect(Math.abs((expected + 60 - hit!.timeOfImpact) - expected)).toBeLessThan(0.02)
          const wantFriction = expected - yOff < sea - LEAD_WATER_EPS ? 1 : surfaceSeaIceFriction.value
          expect(hit!.collider.friction()).toBeCloseTo(wantFriction, 5)
        }
        // Sample inside open leads and flat ice across the current window to verify #1471/#1403 friction.
        let sawShelf = 0, sawSheet = 0
        for (let c = 0; c < Math.min(plan.count, 12); c++) {
          const [ax, az, bx, bz, r] = Array.from(plan.caps.subarray(c * 5, c * 5 + 5))
          const mx = (ax + bx) / 2, mz = (az + bz) / 2
          const ox = data.size * Math.round((cx - mx) / data.size)
          const oz = data.size * Math.round((cz - mz) / data.size)
          for (const d of [-r - 20, -r * 0.5, 0, r * 0.5, r + 20]) {
            const qx = mx + ox + d, qz = mz + oz
            if (Math.abs(qx - cx) > half + margin - 4 || Math.abs(qz - cz) > half + margin - 4) continue
            const expected = iceTopAt(data, tops, qx, qz) + yOff
            if (sampler.heightAt(qx, qz) >= expected - 0.1) continue
            const ray = new RAPIER.Ray({ x: qx, y: expected + 60, z: qz }, { x: 0, y: -1, z: 0 })
            const hit = world.castRay(ray, 200, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, groups(GROUP_ALL, GROUP_TERRAIN))
            expect(hit).not.toBeNull()
            expect(Math.abs((expected + 60 - hit!.timeOfImpact) - expected)).toBeLessThan(0.02)
            if (expected - yOff < sea - LEAD_WATER_EPS) {
              expect(hit!.collider.friction()).toBeCloseTo(1, 5)
              sawShelf++
            } else {
              expect(hit!.collider.friction()).toBeCloseTo(surfaceSeaIceFriction.value, 5)
              sawSheet++
            }
          }
        }
        expect(sawShelf).toBeGreaterThan(0)
        expect(sawSheet).toBeGreaterThan(0)
      }

      assertCoverageAndFriction(-28, 0)

      // Three consecutive 96 m shifts along the #1619 Glacial 526290 road: -28 -> -124 -> -220 -> -316.
      for (const nextX of [-124, -220, -316]) {
        const beforeHandles = new Set(ice.map(c => c.handle))
        const ret = recenterSeaIceColliders(world, ice, data, nextX, 0, sea, tops)
        expect(ret).toBe(ice)
        expect(world.colliders.len()).toBe(ice.length)
        const afterHandles = new Set(ice.map(c => c.handle))
        let preserved = 0
        for (const h of beforeHandles) if (afterHandles.has(h)) preserved++
        // Vast majority of handles stay completely untouched (no full-sheet rebuild).
        expect(preserved / beforeHandles.size).toBeGreaterThan(0.85)
        assertCoverageAndFriction(nextX, 0)
      }

      // Full +/-size seam wrap reuses 100% of collider handles via setTranslation (0 creates/removes).
      const beforeWrap = new Set(ice.map(c => c.handle))
      recenterSeaIceColliders(world, ice, data, -316 - data.size, data.size, sea, tops)
      expect(new Set(ice.map(c => c.handle))).toEqual(beforeWrap)
      expect(world.colliders.len()).toBe(ice.length)
      assertCoverageAndFriction(-316 - data.size, data.size)

      // Sea glide elevation persists cleanly across recentering.
      const liftedSea = sea + 1.25
      for (const c of ice) raiseSeaIceCollider(c, liftedSea, sea)
      recenterSeaIceColliders(world, ice, data, -412 - data.size, data.size, sea, tops, liftedSea - sea)
      assertCoverageAndFriction(-412 - data.size, data.size, liftedSea - sea)

      // Non-finite coordinates are ignored safely.
      expect(recenterSeaIceColliders(world, ice, data, Number.NaN, Number.POSITIVE_INFINITY, sea, tops)).toBe(ice)

      for (const c of ice) world.removeCollider(c, false)
      expect(world.colliders.len()).toBe(0)
    } finally {
      world.free()
    }
  })

  it('ProceduralTerrain.syncIce recenters tiled sea ice in place without rebuilding interior handles', () => {
    const { data, sea, plan, tops } = glacialWorld(526290)
    const world = createWorld(9.81)
    const leads = Object.assign(new LeadKeeper(), { plan, tops, lift: 0, frozen: true, made: data, cut: data })
    const terrain = Object.assign(Object.create(ProceduralTerrain.prototype), {
      data, version: 0, spreadsSlowWork: false, leads, syncLeads() {},
      game: { world }, ice: [], iceGrid: 0, iceCell: 0, iceSlip: NaN, iceFrozen: false,
      iceBuiltTops: null, iceX: NaN, iceZ: NaN, iceSea: NaN, iceTop: -Infinity,
      colliderX: -28, colliderZ: 0,
    }) as unknown as {
      data: typeof data; colliderX: number; colliderZ: number; ice: RAPIER.Collider[]; syncIce(): void
    }
    try {
      terrain.syncIce()
      const initial = new Set(terrain.ice.map(c => c.handle))
      expect(initial.size).toBeGreaterThan(2)
      terrain.colliderX = -124
      terrain.syncIce()
      let kept = 0
      for (const c of terrain.ice) if (initial.has(c.handle)) kept++
      expect(kept / initial.size).toBeGreaterThan(0.85)
      expect(world.colliders.len()).toBe(terrain.ice.length)

      // Shaping land outside leads creates a new TerrainData object while keeping the same tops;
      // a subsequent recenter still reuses interior sea-ice tiles cleanly.
      const beforeShapedMove = new Set(terrain.ice.map(c => c.handle))
      terrain.data = { ...data, heights: data.heights.slice(), made: data }
      terrain.colliderX = -220
      terrain.syncIce()
      let keptAfterShape = 0
      for (const c of terrain.ice) if (beforeShapedMove.has(c.handle)) keptAfterShape++
      expect(keptAfterShape / beforeShapedMove.size).toBeGreaterThan(0.85)
      expect(world.colliders.len()).toBe(terrain.ice.length)
    } finally {
      world.free()
    }
  })

  it('a vehicle and a sliding rigid body cross 128 m tile seams and recenter boundaries with continuous support and zero seam snag', () => {
    const { data, sea, tops } = glacialWorld(526290)
    const sampler = new HeightSampler(data)

    // Find a flat sea-ice corridor crossing an exact 128 m tile seam (x = k * 128).
    let seamX = NaN, seamZ = NaN
    const half = data.size / 2
    outer: for (let x = -half + 256; x <= half - 256; x += 128) {
      for (let z = -half + 128; z <= half - 128; z += 16) {
        let clear = true
        for (let dx = -36; dx <= 36; dx += 4) {
          if (sampler.heightAt(x + dx, z) >= sea - 2 || iceTopAt(data, tops, x + dx, z) < sea - LEAD_WATER_EPS) {
            clear = false
            break
          }
        }
        if (clear) { seamX = x; seamZ = z; break outer }
      }
    }
    expect(Number.isFinite(seamX)).toBe(true)

    // 1. Dynamic rigid-body box sliding across the exact 128 m tile seam experiences zero vertical pop or horizontal snag.
    const boxWorld = createWorld(9.81)
    try {
      createSeaIceColliders(boxWorld, data, seamX, seamZ, sea, tops)
      const body = boxWorld.createRigidBody(
        RAPIER.RigidBodyDesc.dynamic()
          .setTranslation(seamX - 18, sea + 0.52, seamZ)
          .lockRotations(),
      )
      boxWorld.createCollider(RAPIER.ColliderDesc.cuboid(1.2, 0.5, 1.2).setFriction(0.02).setMass(900), body)
      for (let i = 0; i < 40; i++) boxWorld.step()
      body.setLinvel({ x: 20, y: 0, z: 0 }, true)
      let prevVx = 20, crossed = false, maxVy = 0, maxVxDrop = 0
      for (let i = 0; i < 120; i++) {
        boxWorld.step()
        const p = body.translation(), v = body.linvel()
        maxVy = Math.max(maxVy, Math.abs(v.y))
        maxVxDrop = Math.max(maxVxDrop, prevVx - v.x)
        prevVx = v.x
        expect(p.y).toBeGreaterThan(sea + 0.42)
        expect(p.y).toBeLessThan(sea + 0.62)
        if (p.x > seamX + 12) { crossed = true; break }
      }
      expect(crossed).toBe(true)
      expect(maxVy).toBeLessThan(0.15)
      expect(maxVxDrop).toBeLessThan(0.5)
    } finally {
      boxWorld.free()
    }

    // 2. Real MiraBuggy driving across the 128 m tile seam AND triggering a 96 m recenter keeps wheels grounded every step.
    const h = harness(worldGravity.value, false)
    try {
      createTerrainCollider(h.world, data, seamX, seamZ)
      const ice = createSeaIceColliders(h.world, data, seamX, seamZ, sea, tops)
      h.world.step()
      Object.assign(h.terrain, {
        size: data.size,
        heightAt: (x: number, z: number) => Math.max(sampler.heightAt(x, z), iceTopAt(data, tops, x, z)),
        normalAt: (_x: number, _z: number, out: Vector3) => out.set(0, 1, 0),
        surfaceAt: () => 'ice',
        groundAt: () => 'ice',
        isSeaIceAt: () => true,
        liquidKindAt: () => null,
        iceSurfaceLevel: sea,
      })
      const buggy = new MiraBuggy(h.game, h.terrain, new Vector3(seamX - 24, sea + 1.1, seamZ), -Math.PI / 2)
      buggy.isLocal = false
      h.step(buggy, 45)
      expect(buggy.wheelsGrounded).toBeGreaterThan(0)
      buggy.input.y = 1
      let recentered = false, crossedSeam = false, maxVertSpeed = 0
      for (let step = 0; step < 260; step++) {
        const p = buggy.body.translation()
        if (!recentered && p.x > seamX - 6) {
          recenterSeaIceColliders(h.world, ice, data, seamX + 96, seamZ, sea, tops)
          recentered = true
        }
        h.step(buggy)
        const now = buggy.body.translation(), vel = buggy.body.linvel()
        expect(buggy.wheelsGrounded, `lost ice under vehicle at step ${step}, x=${now.x.toFixed(2)}`).toBeGreaterThan(0)
        expect(now.y).toBeGreaterThan(sea - 0.1)
        maxVertSpeed = Math.max(maxVertSpeed, Math.abs(vel.y))
        if (now.x > seamX + 18) { crossedSeam = true; break }
      }
      expect(recentered).toBe(true)
      expect(crossedSeam).toBe(true)
      expect(maxVertSpeed).toBeLessThan(1.5)
    } finally {
      h.world.free()
    }
  })
})
