/**
 * Granite fissure dressing (#820): fallen blocks and scree at a cleft's walls. The bug a player would
 * hit: a block with a collider standing on the cleft's floor, so the 14 m way in is narrower than the
 * carve made it and a vehicle that drove in cannot drive out. Only wall-foot cells and the rim may
 * carry a collider; what lies over the floor is chips with none.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import { applyPlanet } from '../../src/world/planets'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { FISSURE_BED } from '../../src/world/terrain/alpineGeo/fissures'
import { FISSURE_DRESSING, plantFissureDebris, type FissureStone } from '../../src/world/terrain/alpineGeo/fissureDressing'

const SEEDS = [2024, 4242]
const worlds = new Map<number, { data: TerrainData; stones: FissureStone[] }>()

beforeAll(() => {
  for (const seed of SEEDS) {
    applyPlanet('alpine', seed, { nameSeed: 1, fresh: true })
    const data = generateTerrain(seed, { ...currentTerrainSettings(), alpineFissures: 1 })
    worlds.set(seed, { data, stones: plantFissureDebris(data, new HeightSampler(data)) })
  }
}, 240_000)

/** Distance from a point to the segment a-b. */
function toSegment(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const ex = bx - ax, ez = bz - az, l2 = ex * ex + ez * ez
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * ex + (pz - az) * ez) / l2)) : 0
  return Math.hypot(px - ax - ex * t, pz - az - ez * t)
}

describe('granite fissure dressing (#820)', () => {
  it.each(SEEDS)('seed %i: no block with a collider stands on or reaches a cleft floor', seed => {
    const { data, stones } = worlds.get(seed)!
    const bed = data.graniteFissures!.bed, n = data.resolution, cell = data.cell, half = data.size / 2, span = n - 1
    const at = (i: number, j: number) => bed[(((j % span) + span) % span) * n + ((i % span) + span) % span]
    const solid = stones.filter(s => s.solid)
    // The check must have something to check wherever a cleft was cut.
    if (data.graniteFissures!.clefts.length) expect(solid.length).toBeGreaterThan(0)
    for (const s of solid) {
      const ci = Math.round((s.x + half) / cell), cj = Math.round((s.z + half) / cell)
      expect(at(ci, cj), `block at ${s.x.toFixed(1)}, ${s.z.toFixed(1)} stands on a floor cell`).not.toBe(FISSURE_BED.cleftFloor)
      // Its footprint stays off the level floor: clear of every edge between neighbouring floor cells.
      for (let j = cj - 3; j <= cj + 3; j++) for (let i = ci - 3; i <= ci + 3; i++) {
        if (at(i, j) !== FISSURE_BED.cleftFloor) continue
        const ax = i * cell - half, az = j * cell - half
        for (const [di, dj] of [[0, 0], [1, 0], [0, 1], [1, 1], [1, -1]]) {
          if (at(i + di, j + dj) !== FISSURE_BED.cleftFloor) continue
          const d = toSegment(s.x, s.z, ax, az, ax + di * cell, az + dj * cell)
          expect(d, `block at ${s.x.toFixed(1)}, ${s.z.toFixed(1)} reaches the floor`).toBeGreaterThanOrEqual(s.radius)
        }
      }
    }
  })

  it.each(SEEDS)('seed %i: what lies over the floor is chips, and every stone is finite and seeded', seed => {
    const { data, stones } = worlds.get(seed)!
    const bed = data.graniteFissures!.bed, n = data.resolution, cell = data.cell, half = data.size / 2
    for (const s of stones) {
      expect(Number.isFinite(s.x + s.y + s.z + s.sx + s.sy + s.sz + s.yaw + s.pitch + s.roll + s.radius)).toBe(true)
      const k = Math.round((s.z + half) / cell) * n + Math.round((s.x + half) / cell)
      if (bed[k] === FISSURE_BED.cleftFloor) expect(s.sx).toBeLessThanOrEqual(FISSURE_DRESSING.floorChip)
      if (!s.solid) expect(s.sx).toBeLessThan(FISSURE_DRESSING.solidRadius)
    }
    const blocks = stones.filter(s => s.solid).length
    console.log(`Fissure dressing seed ${seed}: ${data.graniteFissures!.clefts.length} clefts, ${blocks} blocks, ${stones.length - blocks} scree`)
    // The same world plants the same stones: two players must meet the same colliders.
    expect(plantFissureDebris(data, new HeightSampler(data))).toEqual(stones)
  })
})
