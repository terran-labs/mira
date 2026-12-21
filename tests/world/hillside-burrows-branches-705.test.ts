/**
 * #705 Phase 4: Branching Subterranean Chambers (`CavernBranch[]`) & Alpine / Multi-Biome Hillside
 * Burrows across all 9 active worlds (plus legacy Obsidian).
 *
 * Invariants that must stay true:
 *  - Deterministic hillside burrow placement across all 9 active worlds (Volcanic/Kalraith, Desert,
 *    Alpine, Archipelago, Ice, Badlands, Moon, Mire, Mars) plus legacy Obsidian, with >= 2 Alpine burrows.
 *  - Cozy drivable entrance dimensions (`>= 9 m` wide, `>= 5 m` high, `burrow`/`terrace`/`cleft` profiles,
 *    approach grade `<= 24 deg`) and strict road/caldera/spawn clearances across every carved grid cell.
 *  - Welded 1 to 2 `CavernBranch` side galleries + turnaround pockets inside major hillside caverns and
 *    volcano chambers with unobstructed drive lanes, solid rock roofs, smooth outward Surface Nets meshes
 *    (`rock.agree > 0.995`), and a few biome-matched mineral finds (#724).
 *  - Preserves `caverns[0]` / Alpine 373048 `#572` carved outlet pilot untouched.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { terrainCaves } from '../../shared/previewParams'
import { wrapDelta } from '../../shared/wrap'
import '../../src/world/terrain/settings'
import { applyPlanet } from '../../src/world/planets'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { generateTerrain, terrainChecksum } from '../../src/world/terrain/generate'
import { distanceToPolyline } from '../../src/world/terrain/raster'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import {
  CAVERN_REACH, centreline, isBurrow, planDistance, toLocal, toWorld,
} from '../../src/world/terrain/caves/cavernShape'
import { buildCavernVolume } from '../../src/world/terrain/caves/cavernVolume'
import { FINDS_PER_CAVE, planCaveFinds } from '../../src/world/terrain/caves/caveFinds'
import {
  BURROW_ROAD_CLEARANCE, MAX_BURROW_ENTRY_GRADE,
} from '../../src/world/terrain/caves/hillsideBurrows'
import { VOLCANO_CALDERA_WALL_CLEARANCE } from '../../src/world/terrain/caves/volcanoChambers'

afterEach(() => {
  applyPlanet('volcanic', 1, { nameSeed: 0 })
  params.set(terrainCaves.def.id, terrainCaves.def.default)
})

function buildWorld(planet: string, seed: number) {
  applyPlanet(planet, seed, { nameSeed: 1 })
  params.set(terrainCaves.def.id, 1)
  const data = generateTerrain(seed, currentTerrainSettings())
  sealSeam(data)
  return { data, ground: new HeightSampler(data) }
}

function meshHealth(positions: Float32Array, normals: Float32Array, indices: Uint32Array) {
  let agree = 0
  let inRange = true
  const count = positions.length / 3
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i] * 3, b = indices[i + 1] * 3, c = indices[i + 2] * 3
    if (indices[i] >= count || indices[i + 1] >= count || indices[i + 2] >= count) inRange = false
    const ux = positions[b] - positions[a], uy = positions[b + 1] - positions[a + 1], uz = positions[b + 2] - positions[a + 2]
    const vx = positions[c] - positions[a], vy = positions[c + 1] - positions[a + 1], vz = positions[c + 2] - positions[a + 2]
    const fx = uy * vz - uz * vy, fy = uz * vx - ux * vz, fz = ux * vy - uy * vx
    const dot = fx * (normals[a] + normals[b] + normals[c])
      + fy * (normals[a + 1] + normals[b + 1] + normals[c + 1])
      + fz * (normals[a + 2] + normals[b + 2] + normals[c + 2])
    if (dot > 0) agree++
  }
  return {
    agree: indices.length > 0 ? agree / (indices.length / 3) : 0,
    inRange,
    finite: positions.every(Number.isFinite) && normals.every(Number.isFinite),
  }
}

function segmentHitsCollider(
  vertices: Float32Array,
  indices: Uint32Array,
  px: number,
  y0: number,
  y1: number,
  pz: number,
): boolean {
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i] * 3, b = indices[i + 1] * 3, d = indices[i + 2] * 3
    const ax = vertices[a] - px, az = vertices[a + 2] - pz
    const bx = vertices[b] - px, bz = vertices[b + 2] - pz
    const dx = vertices[d] - px, dz = vertices[d + 2] - pz
    const w0 = bx * dz - bz * dx, w1 = dx * az - dz * ax, w2 = ax * bz - az * bx
    if ((w0 < 0 || w1 < 0 || w2 < 0) && (w0 > 0 || w1 > 0 || w2 > 0)) continue
    const sum = w0 + w1 + w2
    if (Math.abs(sum) < 1e-9) continue
    const y = (w0 * vertices[a + 1] + w1 * vertices[b + 1] + w2 * vertices[d + 1]) / sum
    if (y > y0 && y < y1) return true
  }
  return false
}

describe('#705 Phase 4: Hillside burrows and branching subterranean chambers', () => {
  it('places deterministic hillside burrows across all 9 active worlds plus Obsidian with road, caldera, and spawn clearances', () => {
    const worlds: readonly [string, number, number][] = [
      ['volcanic', 3, 1],
      ['desert', 7, 1],
      ['alpine', 7, 2],
      ['alpine', 373048, 2],
      ['archipelago', 8526, 1],
      ['ice', 7, 1],
      ['badlands', 3, 1],
      ['moon', 1, 1],
      ['swamp', 7, 1],
      ['ares', 1, 1],
      ['obsidian', 1, 1],
    ]
    const w = { x: 0, z: 0 }
    const local = { s: 0, t: 0 }

    for (const [planet, seed, minBurrows] of worlds) {
      const { data, ground } = buildWorld(planet, seed)
      const burrows = (data.caverns ?? []).filter(isBurrow)
      expect(burrows.length, `${planet} ${seed} burrow count`).toBeGreaterThanOrEqual(minBurrows)

      // Deterministic across rebuilds on key worlds.
      if (planet === 'alpine' || planet === 'moon' || planet === 'volcanic') {
        const again = buildWorld(planet, seed).data
        expect(terrainChecksum(again), `${planet} ${seed} deterministic checksum`).toBe(terrainChecksum(data))
        expect((again.caverns ?? []).filter(isBurrow).length).toBe(burrows.length)
      }

      if (planet === 'alpine' && seed === 373048) {
        expect(data.caverns![0].outletPilot, 'Alpine 373048 preserves #572 pilot at index 0').toBe(true)
      }

      const v = data.layout.volcano
      const lake = data.lava.lake
      const lakeX = lake ? lake.x : v.x
      const lakeZ = lake ? lake.z : v.z
      const lakeR = Math.max(lake ? lake.radius : 0, v.calderaRadius)

      for (const b of burrows) {
        expect(['burrow', 'terrace', 'cleft']).toContain(b.profile)
        expect(b.tunnelHalf * 2, `${planet} ${seed} burrow width >= 9 m`).toBeGreaterThanOrEqual(9)
        expect(b.tunnelHeight, `${planet} ${seed} burrow height >= 5 m`).toBeGreaterThanOrEqual(5)

        // Entry approach grade <= 24 deg.
        toWorld(b, -8, 0, w)
        const ap8 = ground.heightAt(w.x, w.z)
        toWorld(b, -16, 0, w)
        const ap16 = ground.heightAt(w.x, w.z)
        expect(Math.abs(b.y - ap8) / 8, `${planet} ${seed} 8 m burrow grade`).toBeLessThanOrEqual(MAX_BURROW_ENTRY_GRADE + 0.01)
        expect(Math.abs(b.y - ap16) / 16, `${planet} ${seed} 16 m burrow grade`).toBeLessThanOrEqual(MAX_BURROW_ENTRY_GRADE + 0.01)

        // Spawn clearance at mouth.
        for (const sp of data.layout.spawns) {
          const dSp = Math.hypot(wrapDelta(b.x, sp.x, data.size), wrapDelta(b.z, sp.z, data.size))
          expect(dSp, `${planet} ${seed} burrow spawn clearance`).toBeGreaterThanOrEqual(100)
        }

        // Road polyline clearance across cavity span.
        const maxS = b.through ? b.length + (b.exitApron ?? b.apron) : b.length + b.chamberLong
        for (let ls = -b.apron; ls <= maxS; ls += 10) {
          const sc = Math.max(-b.apron, Math.min(b.length, ls))
          toWorld(b, ls, centreline(b, sc), w)
          for (const road of data.roads) {
            expect(
              distanceToPolyline(road.points, road.closed, w.x, w.z),
              `${planet} ${seed} burrow road (${road.kind}) clearance`,
            ).toBeGreaterThanOrEqual(BURROW_ROAD_CLEARANCE)
          }
        }

        // Exact carved cell audit: every touched heightfield sample keeps roadDist > 20 and caldera > lakeR + 28.
        const g = b.ground
        const half = data.size / 2
        for (let iz = g.iz0; iz < g.iz0 + g.nz; iz++) {
          const wz = -half + iz * data.cell
          for (let ix = g.ix0; ix < g.ix0 + g.nx; ix++) {
            const wx = -half + ix * data.cell
            toLocal(b, wx, wz, local)
            if (planDistance(b, local.s, local.t) >= CAVERN_REACH) continue
            const idx = iz * data.resolution + ix
            expect(data.roadDist[idx], `${planet} ${seed} burrow carved cell roadDist`).toBeGreaterThan(20)
            const dLake = Math.hypot(wrapDelta(wx, lakeX, data.size), wrapDelta(wz, lakeZ, data.size))
            expect(dLake, `${planet} ${seed} burrow carved cell caldera clearance`).toBeGreaterThan(lakeR + VOLCANO_CALDERA_WALL_CLEARANCE)
          }
        }
      }
    }
  }, 120000)

  it('welds branching subterranean galleries and turnaround pockets cleanly into parent cavern meshes and colliders', () => {
    const w = { x: 0, z: 0 }
    let verifiedBranchedCaverns = 0
    let verifiedBurrowMeshes = 0

    for (const [planet, seed] of [['volcanic', 3], ['alpine', 7], ['moon', 1]] as const) {
      const { data, ground } = buildWorld(planet, seed)
      const caverns = data.caverns ?? []

      // Check branched caverns / volcano chambers.
      for (const c of caverns) {
        const branches = c.branches ?? []
        if (branches.length === 0) continue
        verifiedBranchedCaverns++
        expect(branches.length).toBeLessThanOrEqual(c.descent ? 3 : 2)

        const vol = buildCavernVolume(data, c, 1)
        const rock = meshHealth(vol.rock.positions, vol.rock.normals, vol.rock.indices)
        const hill = meshHealth(vol.ground.positions, vol.ground.normals, vol.ground.indices)
        expect(rock.finite && hill.finite && rock.inRange && hill.inRange, `${planet} ${seed} branched mesh finite`).toBe(true)
        expect(rock.agree, `${planet} ${seed} branched rock outward normals`).toBeGreaterThan(0.995)
        expect(hill.agree, `${planet} ${seed} branched hill outward normals`).toBeGreaterThan(0.99)

        for (const br of branches) {
          // Unobstructed vehicle lane from fork into back turnaround pocket.
          for (let u = 2; u <= br.length; u += 4) {
            const ls = br.startS + u * br.dirS
            const lt = br.startT + u * br.dirT
            toWorld(c, ls, lt, w)
            const fl = ground.heightAt(w.x, w.z)
            expect(Number.isFinite(fl)).toBe(true)
            expect(
              segmentHitsCollider(vol.collider.vertices, vol.collider.indices, w.x - c.centreX, fl + 0.35, fl + 3.6, w.z - c.centreZ),
              `${planet} ${seed} clear branch lane u=${u}`,
            ).toBe(false)
          }
          // Solid rock roof overhead at back turnaround pocket centre.
          const pS = br.startS + br.length * br.dirS
          const pT = br.startT + br.length * br.dirT
          toWorld(c, pS, pT, w)
          const pFl = ground.heightAt(w.x, w.z)
          expect(
            segmentHitsCollider(vol.collider.vertices, vol.collider.indices, w.x - c.centreX, pFl + 3.8, pFl + 90, w.z - c.centreZ),
            `${planet} ${seed} solid branch pocket roof`,
          ).toBe(true)
        }

        // A few deliberate finds, one more for each branch pocket, never a scatter (#724).
        const finds = planCaveFinds(data, c, vol)
        expect(finds.length, `${planet} ${seed} branched cavern finds`).toBeGreaterThanOrEqual(2)
        expect(finds.length).toBeLessThanOrEqual(FINDS_PER_CAVE.maxChamber)
      }

      // Check one hillside burrow mesh + unobstructed drive lane per sampled biome.
      const burrow = caverns.find(isBurrow)
      expect(burrow, `${planet} ${seed} has hillside burrow`).toBeDefined()
      if (burrow) {
        verifiedBurrowMeshes++
        const vol = buildCavernVolume(data, burrow, 1)
        const rock = meshHealth(vol.rock.positions, vol.rock.normals, vol.rock.indices)
        const hill = meshHealth(vol.ground.positions, vol.ground.normals, vol.ground.indices)
        expect(rock.finite && hill.finite && rock.inRange && hill.inRange, `${planet} ${seed} burrow mesh finite`).toBe(true)
        expect(rock.agree, `${planet} ${seed} burrow rock outward normals`).toBeGreaterThan(0.995)
        expect(hill.agree, `${planet} ${seed} burrow hill outward normals`).toBeGreaterThan(0.99)
        for (let s = -burrow.apron; s <= burrow.length - 2; s += 4) {
          toWorld(burrow, s, centreline(burrow, Math.max(0, s)), w)
          const fl = ground.heightAt(w.x, w.z)
          expect(
            segmentHitsCollider(vol.collider.vertices, vol.collider.indices, w.x - burrow.centreX, fl + 0.35, fl + 3.4, w.z - burrow.centreZ),
            `${planet} ${seed} clear burrow drive lane s=${s}`,
          ).toBe(false)
        }
        expect(planCaveFinds(data, burrow, vol).length).toBeLessThanOrEqual(FINDS_PER_CAVE.burrow)
      }
    }

    expect(verifiedBranchedCaverns, 'at least one major cavern/volcano chamber welds branching galleries').toBeGreaterThanOrEqual(2)
    expect(verifiedBurrowMeshes).toBe(3)
  }, 120000)
})
