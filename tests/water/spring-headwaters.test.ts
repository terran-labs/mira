import { afterEach, expect, it } from 'vitest'
import { applyPlanet } from '../../src/world/planets'
import { generateTerrain } from '../../src/world/terrain/generate'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import { springPoolAt } from '../../src/world/terrain/caves/springCaves'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { drapedRivers, receivingWater } from '../../src/world/water/falls'

afterEach(() => applyPlanet('volcanic', 1))

/** Whether a swimmer in the cave's pool can reach (x, z) without leaving the water. */
function poolReaches(data: ReturnType<typeof generateTerrain>, from: { x: number; z: number }, x: number, z: number): boolean {
  const G = 97, at = (k: number): [number, number] => [from.x + k % G - 48, from.z + Math.floor(k / G) - 48]
  const wet = (k: number) => { const pool = springPoolAt(data.caverns ?? [], ...at(k)); return pool !== undefined && pool.surface > pool.floor }
  const line = [48 * G + 48], seen = new Uint8Array(G * G)
  seen[line[0]] = 1
  for (let n = 0; n < line.length; n++) {
    const k = line[n], [px, pz] = at(k)
    if (Math.hypot(px - x, pz - z) < 2) return true
    for (const j of [k - 1, k + 1, k - G, k + G]) if (!seen[j] && j % G > 0 && j % G < G - 1 && j > G && j < G * G - G && wet(j)) { seen[j] = 1; line.push(j) }
  }
  return false
}

// The bugs this would catch: a stream that starts in the air or under its bed, a dry gap between a
// cave's pool and the stream it feeds, a stream that runs uphill, and one that ends above its lake.
it('feeds every stream from its spring without a break, downhill to the water that receives it (#569, #819)', () => {
  const cases: readonly (readonly [string, number])[] = [
    ['archipelago', 8526],
    ['archipelago', 1],
    ['archipelago', 12],
    ['alpine', 373048],
    ['alpine', 1],
    ['volcanic', 1],
    ['volcanic', 7],
  ]
  const fromCaves = new Set<string>()
  for (const [planet, seed] of cases) {
    applyPlanet(planet, seed)
    const data = generateTerrain(seed, currentTerrainSettings())
    const ground = new HeightSampler(data)
    const rivers = drapedRivers(data.lava, ground, 0, true)
    const stillAt = receivingWater(data.lava, 0, true)
    for (const [i, river] of data.lava.rivers.entries()) {
      const first = river.points[0]
      const label = `${planet} ${seed}, river ${i}`
      const line = rivers[i]
      expect(line.length, label).toBeGreaterThan(2)
      const end = line[line.length - 1]
      const endTarget = river.tributary ? Math.max(stillAt(end.x, end.z), river.pool.surface) : stillAt(end.x, end.z)
      expect(end.y, label).toBeCloseTo(endTarget, 0)
      expect(end.y, label).toBeGreaterThan(ground.heightAt(end.x, end.z))
      for (let p = 1; p < river.points.length; p++) {
        expect(river.points[p].y, label).toBeLessThanOrEqual(river.points[p - 1].y + 1e-6)
      }
      if (river.overflow) continue

      const cave = data.caverns?.find(c => c.solved && Math.hypot(c.x - first.x, c.z - first.z) < 0.01)?.solved
      if (cave) {
        fromCaves.add(planet)
        expect(Math.abs(first.y - cave.water), label).toBeLessThan(0.1)
        expect(poolReaches(data, cave.pool, first.x, first.z), `${label}, pool to door`).toBe(true)
      }
      // A spring in the open wells up from the ground itself, so its first point may be dry.
      for (let p = cave ? 0 : 1; p < 3; p++) {
        const a = river.points[p], b = river.points[p + 1], steps = Math.ceil(Math.hypot(b.x - a.x, b.z - a.z))
        for (let step = 0; step < steps; step++) {
          const x = a.x + (b.x - a.x) * step / steps, z = a.z + (b.z - a.z) * step / steps, bed = ground.heightAt(x, z)
          const wet = lavaSurfaceAt(data.lava, x, z, 0, rivers, bed) > bed || springPoolAt(data.caverns ?? [], x, z) !== undefined
          expect(wet, `${label}, ${step} m past point ${p}`).toBe(true)
        }
      }
    }
  }
  expect([...fromCaves].sort()).toEqual(['alpine', 'archipelago', 'volcanic'])
})
