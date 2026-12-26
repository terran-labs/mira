/**
 * Alpine water-clustered aspen grove invariants (#1324).
 *
 * Player-facing bugs these catch:
 *  1. Aspen clones spawning on dry valley slopes, hilltops, or far below perched tarns instead of
 *     clustering around actual freshwater lakeshores, tarns, and stream banks.
 *  2. Aspen clones landing at road ends or inside launch-ramp / architecture corridors (as seen on
 *     Alpine Seed 105754 at (184, 472) right past the east spine-ramp road end).
 *  3. Aspen trunks planted underwater or overlapping paved road strips, or regressing redwood groves
 *     and pine parks.
 */
import { afterAll, describe, expect, it } from 'vitest'
import { wrapDelta } from '../../shared/wrap'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { SPECIES, TREE_STRIDE, riverEdgeDistance } from '../../src/world/terrain/forest'
import { forestKindsOf } from '../../src/world/terrain/forestKinds'
import { freshwaterLakesOf } from '../../src/world/terrain/forestLayout'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { distanceToPolyline } from '../../src/world/terrain/raster'
import { ROAD_FLAT_HALF } from '../../src/world/terrain/roadConstants'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'

afterAll(() => applyPlanet('volcanic', 1, { nameSeed: 0 }))

const SEEDS = [105754, 894493, 4, 17, 42] as const

const worlds = new Map<number, TerrainData>()
function alpineWorld(seed: number): TerrainData {
  let d = worlds.get(seed)
  if (!d) {
    applyPlanet('alpine', seed, { fresh: true, nameSeed: 1 })
    snapSeaLevel()
    d = generateTerrain(seed, currentTerrainSettings())
    worlds.set(seed, d)
  }
  return d
}

function nearestWaterEdge(data: TerrainData, s: HeightSampler, x: number, z: number): { dist: number; rise: number } {
  const y = s.heightAt(x, z)
  let bestDist = Infinity
  let bestRise = 0
  for (const lake of freshwaterLakesOf(data)) {
    const d = Math.hypot(wrapDelta(x, lake.x, data.size), wrapDelta(z, lake.z, data.size)) - lake.radius
    if (d < bestDist) {
      bestDist = d
      bestRise = y - lake.elevation
    }
  }
  const rd = riverEdgeDistance(data, x, z, 250)
  if (rd < bestDist) {
    bestDist = rd
    bestRise = 0
  }
  return { dist: bestDist, rise: bestRise }
}

describe('Alpine water-clustered aspen groves (#1324)', () => {
  it('clusters every aspen clone around genuine water and keeps clones clear of roads, road ends, and ramp corridors', () => {
    for (const seed of SEEDS) {
      const data = alpineWorld(seed)
      const s = new HeightSampler(data)
      const kinds = forestKindsOf(data)
      const lakes = freshwaterLakesOf(data)
      const size = data.size

      // Preserve every forest kind on multi-lake Alpine worlds.
      expect(kinds.groves.length, `seed ${seed} redwood groves`).toBeGreaterThanOrEqual(2)
      expect(kinds.parks.length, `seed ${seed} pine parks`).toBeGreaterThanOrEqual(3)
      expect(kinds.clones.length, `seed ${seed} aspen clones`).toBeGreaterThanOrEqual(2)

      for (const [ci, clone] of kinds.clones.entries()) {
        const w = nearestWaterEdge(data, s, clone.x, clone.z)
        expect(w.dist, `seed ${seed} clone[${ci}] water proximity`).toBeLessThanOrEqual(75)
        expect(w.rise, `seed ${seed} clone[${ci}] not far below a perched tarn`).toBeGreaterThanOrEqual(-5)
        expect(w.rise, `seed ${seed} clone[${ci}] not high on a dry cliff above water`).toBeLessThanOrEqual(28)

        for (const road of data.roads) {
          const rd = distanceToPolyline(road.points, road.closed, clone.x, clone.z)
          expect(rd, `seed ${seed} clone[${ci}] clear of road`).toBeGreaterThanOrEqual(24)
          if (!road.closed && road.points.length >= 2) {
            const p0 = road.points[0]
            const p1 = road.points[road.points.length - 1]
            expect(Math.hypot(wrapDelta(clone.x, p0.x, size), wrapDelta(clone.z, p0.z, size)), `seed ${seed} clone[${ci}] clear of road start`).toBeGreaterThanOrEqual(45)
            expect(Math.hypot(wrapDelta(clone.x, p1.x, size), wrapDelta(clone.z, p1.z, size)), `seed ${seed} clone[${ci}] clear of road end`).toBeGreaterThanOrEqual(45)
          }
        }
        for (const arch of data.architectures ?? []) {
          const dx = wrapDelta(arch.x, clone.x, size)
          const dz = wrapDelta(arch.z, clone.z, size)
          expect(Math.hypot(dx, dz), `seed ${seed} clone[${ci}] clear of ${arch.kind}`).toBeGreaterThanOrEqual(arch.radius + 35)
          const along = dx * arch.dirX + dz * arch.dirZ
          const across = dx * arch.dirZ - dz * arch.dirX
          const inRampCorridor = along > -90 && along < 125 && Math.abs(across) < 30
          expect(inRampCorridor, `seed ${seed} clone[${ci}] clear of ${arch.kind} corridor`).toBe(false)
        }
      }

      // Every planted aspen stands on dry ground above lake surfaces and off paved road strips.
      const t = data.trees
      for (let i = 0; i < t.length; i += TREE_STRIDE) {
        if (t[i + 4] !== SPECIES.aspen) continue
        const x = t[i], y = t[i + 1], z = t[i + 2]
        for (const lake of lakes) {
          const d = Math.hypot(wrapDelta(x, lake.x, size), wrapDelta(z, lake.z, size))
          if (d < lake.radius) expect(y, `seed ${seed} aspen above ${lake.id}`).toBeGreaterThan(lake.elevation)
        }
        for (const road of data.roads) {
          expect(distanceToPolyline(road.points, road.closed, x, z), `seed ${seed} aspen off road`).toBeGreaterThan(ROAD_FLAT_HALF)
        }
      }
    }
  }, 60_000)

  it('removes the dry road-end aspen clone on Alpine Seed 105754 and plants deterministically', () => {
    const d = alpineWorld(105754)
    let nearRoadEnd = 0
    for (let i = 0; i < d.trees.length; i += TREE_STRIDE) {
      if (d.trees[i + 4] !== SPECIES.aspen) continue
      if (Math.hypot(wrapDelta(d.trees[i], 184, d.size), wrapDelta(d.trees[i + 2], 472, d.size)) < 120) nearRoadEnd++
    }
    expect(nearRoadEnd, 'Seed 105754 dry road-end slope clear of aspen clone').toBe(0)

    applyPlanet('alpine', 105754, { fresh: true, nameSeed: 1 })
    snapSeaLevel()
    const repeat = generateTerrain(105754, currentTerrainSettings())
    expect(repeat.trees).toEqual(d.trees)
  }, 30_000)
})
