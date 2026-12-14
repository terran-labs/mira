/**
 * Ocean creature containment (#689): jellyfish, mantas, and ocean fish shoals belong strictly
 * in open-ocean water and never spawn in high-altitude alpine lakes, crater tarns, inland pools,
 * oases, rivers, or spring cavern pools.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { wrapDelta } from '../../shared/wrap'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { buildBenthicLayout, BENTHIC_STRIDE } from '../../src/world/terrain/benthic'
import type { TerrainData } from '../../src/world/terrain/generate'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { buildSeabedLifeLayout } from '../../src/world/terrain/SeabedLife'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { springCavePoolSurfaceAt } from '../../src/world/terrain/springCaveLayout'
import {
  AbyssalField,
  JELLY_MIN_DEPTH,
  isOceanWaterAt,
  layoutCell,
  waterDepthAt,
  type FaunaWater,
} from '../../src/world/water/AbyssalFauna'
import type { LiquidBody } from '../../src/world/water/liquidWaves'
import { sharedTerrain } from '../world/sharedTerrain'

const CELL = 44

/** Build a FaunaWater view matching ProceduralTerrain.liquidBodyAt / liquidLevelAt / liquidKindAt. */
function faunaWaterFromTerrain(data: TerrainData, sea = 0, frozen = false): FaunaWater {
  const sampler = new HeightSampler(data)
  const seaBody: LiquidBody = { kind: 'sea', liquid: 'water', frozen }
  const inlandBody: LiquidBody = { kind: 'inland', liquid: 'water', frozen: false }
  const surfaceAt = (x: number, z: number): number => {
    const base = data.lava ? lavaSurfaceAt(data.lava, x, z, sea) : sea
    return data.caves?.length ? springCavePoolSurfaceAt(data.caves, x, z, base) : base
  }
  const liquidBodyAt = (x: number, z: number): LiquidBody | null => {
    const surface = surfaceAt(x, z)
    const ground = sampler.heightAt(x, z)
    if (surface <= ground) return null
    return surface > sea ? inlandBody : seaBody
  }
  return {
    heightAt: (x, z) => sampler.heightAt(x, z),
    liquidLevelAt: surfaceAt,
    liquidHeightAt: surfaceAt,
    liquidKindAt: (x, z) => {
      const body = liquidBodyAt(x, z)
      return body && !body.frozen ? body.liquid : null
    },
    liquidBodyAt,
  }
}

describe('Ocean creatures excluded from inland and alpine lakes (#689)', () => {
  afterEach(() => {
    applyPlanet('volcanic', 1)
    snapSeaLevel()
  })

  it('spawns zero jellies or mantas in deep high-altitude inland lakes, caverns, or frozen seas', () => {
    const inlandLake: FaunaWater = {
      heightAt: () => 285,
      liquidLevelAt: () => 300,
      liquidHeightAt: () => 300,
      liquidKindAt: () => 'water',
      liquidBodyAt: () => ({ kind: 'inland', liquid: 'water', frozen: false }),
    }
    const oceanBasin: FaunaWater = {
      heightAt: () => -18,
      liquidLevelAt: () => 0,
      liquidHeightAt: () => 0,
      liquidKindAt: () => 'water',
      liquidBodyAt: () => ({ kind: 'sea', liquid: 'water', frozen: false }),
    }
    const cavernOcean: FaunaWater = {
      ...oceanBasin,
      isInsideCavernAt: () => true,
    }
    const frozenOcean: FaunaWater = {
      ...oceanBasin,
      liquidKindAt: () => null,
      liquidBodyAt: () => ({ kind: 'sea', liquid: 'water', frozen: true }),
    }

    expect(isOceanWaterAt(inlandLake, 0, 0)).toBe(false)
    expect(waterDepthAt(inlandLake, 0, 0)).toBe(0)
    expect(isOceanWaterAt(oceanBasin, 0, 0)).toBe(true)
    expect(waterDepthAt(oceanBasin, 0, 0)).toBe(18)
    expect(isOceanWaterAt(frozenOcean, 0, 0)).toBe(false)

    let oceanJellies = 0
    let oceanMantas = 0
    let inlandJellies = 0
    let inlandMantas = 0
    let cavernCreatures = 0
    let frozenCreatures = 0

    for (let j = 0; j < 12; j++) {
      for (let i = 0; i < 12; i++) {
        const x0 = -264 + i * CELL
        const z0 = -264 + j * CELL
        const seed = j * 1000 + i
        const oc = layoutCell(oceanBasin, x0, z0, CELL, seed)
        oceanJellies += oc.jellies.length
        oceanMantas += oc.mantas.length
        const il = layoutCell(inlandLake, x0, z0, CELL, seed)
        inlandJellies += il.jellies.length
        inlandMantas += il.mantas.length
        const cv = layoutCell(cavernOcean, x0, z0, CELL, seed)
        cavernCreatures += cv.jellies.length + cv.mantas.length
        const fr = layoutCell(frozenOcean, x0, z0, CELL, seed)
        frozenCreatures += fr.jellies.length + fr.mantas.length
      }
    }

    expect(oceanJellies).toBeGreaterThan(20)
    expect(oceanMantas).toBeGreaterThan(0)
    expect(inlandJellies).toBe(0)
    expect(inlandMantas).toBe(0)
    expect(cavernCreatures).toBe(0)
    expect(frozenCreatures).toBe(0)
  })

  it.each([
    ['alpine', 7],
    ['alpine', 373048],
    ['swamp', 562949],
    ['badlands', 42],
    ['desert', 558900],
  ] as const)('keeps inland lakes, pools, and spring caverns free of ocean fauna on %s seed %i', (planet, seed) => {
    applyPlanet(planet, seed)
    snapSeaLevel()
    const data = sharedTerrain(seed, currentTerrainSettings())
    const sea = 0
    const water = faunaWaterFromTerrain(data, sea, false)

    // Verify Alpine and other worlds actually have an elevated summit lake so the test exercises real inland water.
    const lake = data.lava.lake
    expect(lake).not.toBeNull()
    if (lake && lake.surface > sea) {
      expect(isOceanWaterAt(water, lake.x, lake.z)).toBe(false)
      expect(waterDepthAt(water, lake.x, lake.z)).toBe(0)
      if (planet === 'alpine') {
        // Confirm the summit tarn really is >= JELLY_MIN_DEPTH deep (the exact trigger for #689).
        const lakeDepth = lake.surface - water.heightAt(lake.x, lake.z)
        expect(lakeDepth).toBeGreaterThanOrEqual(JELLY_MIN_DEPTH)
      }
      const field = new AbyssalField(water, data.size)
      field.step(0.016, { x: lake.x, y: lake.surface - 3, z: lake.z }, [], 1)
      expect(field.jellyCount).toBe(0)
      expect(field.mantaCount).toBe(0)
    }

    // Check every inland pool and spring cavern pool as well.
    for (const pool of data.lava.pools) {
      if (pool.surface <= sea) continue
      expect(isOceanWaterAt(water, pool.x, pool.z)).toBe(false)
      expect(waterDepthAt(water, pool.x, pool.z)).toBe(0)
    }
    for (const cave of data.caves ?? []) {
      if (!(cave.poolRadius > 0) || cave.surfaceY <= sea) continue
      expect(isOceanWaterAt(water, cave.poolX, cave.poolZ)).toBe(false)
      expect(waterDepthAt(water, cave.poolX, cave.poolZ)).toBe(0)
    }

    // Sweep the entire tile: every spawned jelly or manta must live strictly in open-ocean water below sea level.
    const half = data.size / 2
    const cols = Math.floor(data.size / CELL)
    const edge = data.size / cols
    for (let j = 0; j < cols; j++) {
      for (let i = 0; i < cols; i++) {
        const cell = layoutCell(water, -half + i * edge, -half + j * edge, edge, j * 1000 + i)
        for (const jelly of cell.jellies) {
          expect(isOceanWaterAt(water, jelly.x, jelly.z)).toBe(true)
          expect(jelly.y).toBeLessThan(sea)
        }
        for (const manta of cell.mantas) {
          expect(isOceanWaterAt(water, manta.cx, manta.cz)).toBe(true)
          expect(manta.y).toBeLessThan(sea)
        }
      }
    }
  })

  it('preserves normal ocean jellies, mantas, and reef fish on Archipelago and Alpine oceans', () => {
    for (const [planet, seed] of [['archipelago', 7], ['alpine', 7]] as const) {
      applyPlanet(planet, seed)
      snapSeaLevel()
      const data = sharedTerrain(seed, currentTerrainSettings())
      const sea = 0
      const water = faunaWaterFromTerrain(data, sea, false)
      const half = data.size / 2
      const cols = Math.floor(data.size / CELL)
      const edge = data.size / cols

      let jellies = 0
      let mantas = 0
      for (let j = 0; j < cols; j++) {
        for (let i = 0; i < cols; i++) {
          const cell = layoutCell(water, -half + i * edge, -half + j * edge, edge, j * 1000 + i)
          jellies += cell.jellies.length
          mantas += cell.mantas.length
        }
      }
      expect(jellies).toBeGreaterThan(0)
      expect(mantas).toBeGreaterThan(0)

      const seabed = buildSeabedLifeLayout(data, sea, 1, false, false)
      expect(seabed.fish.length).toBeGreaterThan(0)
      for (const f of seabed.fish) {
        expect(f.cy).toBeLessThan(sea)
        expect(lavaSurfaceAt(data.lava, f.cx, f.cz, sea)).toBeLessThanOrEqual(sea)
        if (data.caves?.length) {
          expect(springCavePoolSurfaceAt(data.caves, f.cx, f.cz, sea)).toBeLessThanOrEqual(sea)
        }
      }
    }
  })

  it('keeps SeabedLife fish shoals and BenthicReef out of inland pools whose beds dip below sea level', () => {
    applyPlanet('archipelago', 7)
    snapSeaLevel()
    const base = sharedTerrain(7, currentTerrainSettings())
    const sea = 0
    // Place a wide synthetic inland pool covering the first fish shoal's coordinates with surface > sea.
    const original = buildSeabedLifeLayout(base, sea, 1, false, false)
    expect(original.fish.length).toBeGreaterThan(0)
    const sampleFish = original.fish[0]

    const patched: TerrainData = {
      ...base,
      lava: {
        ...base.lava,
        pools: [...base.lava.pools, { x: sampleFish.cx, z: sampleFish.cz, radius: 60, surface: sea + 2.5 }],
      },
    }
    const filtered = buildSeabedLifeLayout(patched, sea, 1, false, false)
    for (const f of filtered.fish) {
      const dist = Math.hypot(wrapDelta(f.cx, sampleFish.cx, base.size), wrapDelta(f.cz, sampleFish.cz, base.size))
      expect(dist).toBeGreaterThanOrEqual(60)
    }

    const reef = buildBenthicLayout(patched, sea)
    for (let i = 0; i < reef.instances.length; i += BENTHIC_STRIDE) {
      const rx = reef.instances[i]
      const rz = reef.instances[i + 2]
      expect(Math.hypot(wrapDelta(rx, sampleFish.cx, base.size), wrapDelta(rz, sampleFish.cz, base.size))).toBeGreaterThanOrEqual(60)
    }
  })
})
