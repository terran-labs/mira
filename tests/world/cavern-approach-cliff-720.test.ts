/**
 * Issue #720: Cavern and through-tunnel mouths stay free of sheer cliff drops and vertical
 * blocking walls out to APPROACH_CLIFF_REACH (36 m), not only across the 24 m apron window.
 *
 * Bug caught: on Desert seed 1 (v26.12.2104), the nearest hillside burrow sat on an isolated
 * mesa ledge at y = 100.7 m whose straight-line approach ran into a sheer 100 m vertical cliff
 * wall at 25 to 36 m and plunged 77 m down to the valley floor right beside the shelf. Similar
 * cliff ledges sat just beyond 24 m on Volcanic, Badlands, and Alpine mouths.
 *
 * Every mouth is read on the surface that carries a car: the terrain's collider and the cave's own,
 * whichever is higher (#1009). A cave's pit is cut wider than its mouth and the cave draws the hill
 * back over it, so the bare height field shows banks out there that no car can touch.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, groups, initPhysics } from '../../src/core/physics'
import { createTerrainCollider } from '../../src/world/terrain/collider'
import { buildCavernVolume } from '../../src/world/terrain/caves/cavernVolume'
import { params } from '../../shared/params'
import { terrainCaves } from '../../shared/previewParams'
import { wrapDelta } from '../../shared/wrap'
import '../../src/world/terrain/settings'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { generateTerrain, SEA_LEVEL } from '../../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { centreline, isSpringOutlet, toWorld } from '../../src/world/terrain/caves/cavernShape'
import { isCoastalGrotto, isSubmergedCavern } from '../../src/world/terrain/caves/seaCaveLayout'
import {
  APPROACH_CLIFF_REACH, MAX_APPROACH_GRADE, MAX_APPROACH_STEP_SLOPE, approachDrivable, reachableFloor,
} from '../../src/world/terrain/caves/mouthApproach'

beforeAll(initPhysics)

afterEach(() => {
  applyPlanet('volcanic', 1, { nameSeed: 0 })
  params.set(terrainCaves.def.id, terrainCaves.def.default)
  snapSeaLevel()
})

const BIOME_SEEDS: readonly [string, number][] = [
  ['desert', 1], ['desert', 2], ['desert', 3],
  ['swamp', 1], ['swamp', 2], ['swamp', 5],
  ['volcanic', 1], ['volcanic', 2], ['volcanic', 3],
  ['archipelago', 1], ['archipelago', 2],
  ['badlands', 1], ['badlands', 2],
  ['alpine', 1], ['alpine', 2], ['alpine', 4], ['alpine', 5],
]

describe('cavern mouth approach stays free of cliff drops and blocking walls out to 36 m (#720)', () => {
  it('places Desert seed 1 nearest drivable cavern on a reachable valley floor with open 36 m approach', () => {
    applyPlanet('desert', 1, { nameSeed: 0 })
    snapSeaLevel()
    params.set(terrainCaves.def.id, 1)
    const data = generateTerrain(1, currentTerrainSettings())
    sealSeam(data)
    const ground = new HeightSampler(data)
    const spawn = data.layout.spawns[0]
    const dry = (data.caverns ?? []).filter(c => !isSubmergedCavern(c) && !isCoastalGrotto(c) && !isSpringOutlet(c))
    expect(dry.length).toBeGreaterThanOrEqual(5)

    dry.sort((a, b) =>
      Math.hypot(wrapDelta(a.x, spawn.x, data.size), wrapDelta(a.z, spawn.z, data.size))
      - Math.hypot(wrapDelta(b.x, spawn.x, data.size), wrapDelta(b.z, spawn.z, data.size)),
    )
    const nearest = dry[0]
    // Must not perch on an isolated high mesa ledge (y ~ 100 m) when spawn is in the valley (~14 m).
    const h25 = ground.heightAt(nearest.x - nearest.dirX * 25, nearest.z - nearest.dirZ * 25)
    expect(Math.abs(h25 - nearest.y)).toBeLessThan(MAX_APPROACH_GRADE * 25 + 2.5)

    // BFS over drivable grid steps (<= 0.50 grade) confirms the mouth is reachable from spawn.
    const n = data.resolution
    const cell = data.cell
    const half = data.size / 2
    const idxOf = (wx: number, wz: number) =>
      (((Math.round((wz + half) / cell) % n) + n) % n) * n
      + (((Math.round((wx + half) / cell) % n) + n) % n)
    const startIdx = idxOf(nearest.x - nearest.dirX * 8, nearest.z - nearest.dirZ * 8)
    const spawnIdx = idxOf(spawn.x, spawn.z)
    const visited = new Uint8Array(n * n)
    const queue = new Int32Array(n * n)
    let head = 0
    let tail = 0
    let reachedSpawn = false
    visited[startIdx] = 1
    queue[tail++] = startIdx
    while (head < tail) {
      const cur = queue[head++]
      if (cur === spawnIdx) { reachedSpawn = true; break }
      const cx = cur % n
      const cz = (cur - cx) / n
      const ch = data.heights[cur]
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const nx = (cx + dx + n) % n
        const nz = (cz + dz + n) % n
        const ni = nz * n + nx
        if (visited[ni]) continue
        const nh = data.heights[ni]
        if (nh >= SEA_LEVEL && Math.abs(nh - ch) / cell <= 0.50) {
          visited[ni] = 1
          queue[tail++] = ni
        }
      }
    }
    expect(reachedSpawn, 'nearest Desert seed 1 cavern mouth must be reachable from spawn by wheels').toBe(true)
  })

  it('keeps every dry non-spring cavern mouth across 6 biomes free of sheer cliff drops and vertical walls out to 36 m', () => {
    const w = { x: 0, z: 0 }
    const faults: string[] = []
    let checkedMouths = 0

    for (const [planet, seed] of BIOME_SEEDS) {
      applyPlanet(planet, seed, { nameSeed: 0 })
      snapSeaLevel()
      params.set(terrainCaves.def.id, 1)
      const data = generateTerrain(seed, currentTerrainSettings())
      sealSeam(data)
      const ground = new HeightSampler(data)

      for (let i = 0; i < (data.caverns ?? []).length; i++) {
        const c = data.caverns![i]
        if (isSubmergedCavern(c) || isCoastalGrotto(c) || isSpringOutlet(c)) continue
        const physics = new RAPIER.World({ x: 0, y: 0, z: 0 })
        createTerrainCollider(physics, data, c.centreX, c.centreZ)
        const { collider } = buildCavernVolume(data, c, 1)
        physics.createCollider(RAPIER.ColliderDesc.trimesh(collider.vertices, collider.indices, RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES)
          .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)).setTranslation(c.centreX, 0, c.centreZ))
        physics.step()
        const carriedAt = (x: number, z: number, from: number) => {
          const hit = physics.castRay(new RAPIER.Ray({ x, y: from, z }, { x: 0, y: -1, z: 0 }), 600, true)
          return hit ? from - hit.timeOfImpact : ground.heightAt(x, z)
        }
        for (const exit of c.through ? [false, true] : [false]) {
          checkedMouths++
          let mx: number, mz: number, my: number, dx: number, dz: number
          if (exit) {
            toWorld(c, c.length, centreline(c, c.length), w)
            mx = w.x; mz = w.z; my = c.exitY ?? c.y; dx = -c.dirX; dz = -c.dirZ
          } else {
            mx = c.x; mz = c.z; my = c.y; dx = c.dirX; dz = c.dirZ
          }
          const tag = `${planet}.${seed} #${i} ${c.kind ?? 'cavern'}${exit ? '(exit)' : ''}`
          // Check across the approach lane out to APPROACH_CLIFF_REACH (36 m).
          // Carving lowers a shallow ring near a <= 4 m, so check sustained drop grade from 6..36 m
          // and wall rise + local 2 m step slope across 4..36 m.
          let prevL = 0, prevC = 0, prevR = 0
          for (let a = 2; a <= APPROACH_CLIFF_REACH; a += 2) {
            for (const k of [-1, 0, 1] as const) {
              const lat = k * 2
              const h = carriedAt(mx - dx * a - dz * lat, mz - dz * a + dx * lat, my + 200)
              if (a >= 6 && my - h > MAX_APPROACH_GRADE * a + 1.0) {
                faults.push(`${tag} a=${a}m k=${k}: cliff drop ${(my - h).toFixed(1)}m`)
              }
              if (h - my > MAX_APPROACH_GRADE * a + 2.5) {
                faults.push(`${tag} a=${a}m k=${k}: blocking wall +${(h - my).toFixed(1)}m`)
              }
              if (a >= 4) {
                const prev = k === -1 ? prevL : k === 0 ? prevC : prevR
                const stepSlope = Math.abs(h - prev) / 2
                // Allow modest post-carve ring rounding around the apron transition, strict against sheer cliffs.
                const limit = MAX_APPROACH_STEP_SLOPE + 0.35
                if (stepSlope > limit) {
                  faults.push(`${tag} a=${a}m k=${k}: sheer step slope ${stepSlope.toFixed(2)}`)
                }
              }
              if (k === -1) prevL = h
              else if (k === 0) prevC = h
              else prevR = h
            }
          }
        }
        physics.free()
      }
    }

    expect(checkedMouths).toBeGreaterThan(100)
    expect(faults, faults.join('\n')).toEqual([])
  }, 60_000)

  it('rejects sheer drops, vertical walls, and cliff steps beyond 24 m at the mouthApproach unit level', () => {
    const makeSampler = (fn: (x: number, z: number) => number) => ({
      data: { settings: { kind: 0, alpineAscent: 0, alpineRelief: 0 } },
      heightAt: fn,
    }) as unknown as HeightSampler

    // Gentle 0.25 approach slope out to 36 m passes.
    const gentle = makeSampler((x) => 100 - Math.max(0, -x) * 0.25)
    expect(approachDrivable(gentle, 0, 0, 1, 0, 100)).toBe(true)

    // Sheer cliff drop right past 24 m (a = 26..36 drops 40 m) is rejected.
    const cliffDrop = makeSampler((x) => (-x <= 24 ? 100 : 100 - (-x - 24) * 4))
    expect(approachDrivable(cliffDrop, 0, 0, 1, 0, 100)).toBe(false)
    expect(reachableFloor(cliffDrop, 0, 0, 1, 0, 100)).toBe(-Infinity)

    // Sheer vertical wall right past 24 m (like Desert seed 1 #5 mesa wall) is rejected.
    const cliffWall = makeSampler((x) => (-x <= 24 ? 100 : 100 + (-x - 24) * 6))
    expect(approachDrivable(cliffWall, 0, 0, 1, 0, 100)).toBe(false)
    expect(reachableFloor(cliffWall, 0, 0, 1, 0, 100)).toBe(-Infinity)
  })
})
