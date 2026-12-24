/**
 * Joint slots (#820, fissure option A). The bugs a player would see: a slot wide enough for a wheel
 * to drop into, slots that change when the world is approached from another side, slots drawn on
 * grass, a road or under water, or slots that move the ground.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import { applyPlanet } from '../../src/world/planets'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { SLOT_CHUNK, SLOT_MAX_WIDTH, slotsInChunk, type SlotWorld } from '../../src/world/terrain/goatTrails/slotLayout'

/** Narrower than this a wheel spans the gap: the fissure rule's lower bound. */
const WHEEL_SPANS = 0.35
const SEEDS = [894493, 4242]
const worlds = new Map<number, { data: TerrainData; world: SlotWorld; heights: Float32Array }>()

beforeAll(() => {
  for (const seed of SEEDS) {
    applyPlanet('alpine', seed, { nameSeed: 1, fresh: true })
    const data = generateTerrain(seed, currentTerrainSettings())
    const sampler = new HeightSampler(data)
    worlds.set(seed, { data, heights: data.heights.slice(), world: { seed: data.seed, ground: (x, z) => sampler.heightAt(x, z), blocked: (x, z) => sampler.heightAt(x, z) < 1.5 } })
  }
}, 120_000)

describe('joint slots', () => {
  for (const seed of SEEDS) {
    it(`stay narrower than a wheel, on bare rock, the same in any order, seed ${seed}`, () => {
      const { data, world, heights } = worlds.get(seed)!
      const n = Math.round(data.size / SLOT_CHUNK)
      let slots = 0
      // A band of chunks across the tile, built forwards and then backwards.
      const keys: [number, number][] = []
      for (let i = 0; i < n; i += 3) keys.push([i - n / 2, Math.floor(i / 2) - n / 4])
      const forwards = keys.map(([cx, cz]) => slotsInChunk(world, cx, cz))
      const backwards = [...keys].reverse().map(([cx, cz]) => slotsInChunk(world, cx, cz)).reverse()
      expect(backwards).toEqual(forwards)
      for (const lines of forwards) for (const line of lines) {
        slots++
        expect(2 * line.half).toBeLessThanOrEqual(SLOT_MAX_WIDTH)
        expect(2 * line.half).toBeLessThan(WHEEL_SPANS)
        for (let i = 0; i < line.pts.length; i += 2) {
          const x = line.pts[i], z = line.pts[i + 1], e = 0.75
          const gx = (world.ground(x + e, z) - world.ground(x - e, z)) / (2 * e), gz = (world.ground(x, z + e) - world.ground(x, z - e)) / (2 * e)
          expect(1 / Math.sqrt(gx * gx + 1 + gz * gz), `slot on grass at ${x}, ${z}`).toBeLessThan(0.84)
          expect(world.ground(x, z)).toBeGreaterThanOrEqual(1.5)
        }
      }
      expect(slots, 'granite hillsides carry slots').toBeGreaterThan(20)
      expect(data.heights).toEqual(heights)
      console.log(`seed ${seed}: ${slots} slots in ${keys.length} chunks`)
    })
  }
})
