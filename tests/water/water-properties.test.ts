/**
 * Water body properties (#563, water/waterProperties.ts): marine life is the sea's alone, draining to the
 * sea is not a route for it, salt gathers in arid terminal lakes, and unknown, dry, frozen or lava water
 * carries nothing. Synthetic worlds; the resolver is pure.
 */
import { describe, expect, it } from 'vitest'
import { buildWaterBodies, explainWaterAt, inlandBodyClaims, newWaterProperties, waterBodiesFor, waterPropertiesAt, type WaterWorld } from '../../src/world/water/waterProperties'
import { isOceanWaterAt, type FaunaWater } from '../../src/world/water/AbyssalFauna'
import { underwaterLayers } from '../../src/audio/UnderwaterAmbience'
import type { LavaFeatures, LavaPool, LavaRiver } from '../../src/world/terrain/lava'
import type { LiquidBody } from '../../src/world/water/liquidWaves'

const SEA: LiquidBody = { kind: 'sea', liquid: 'water', frozen: false }
const INLAND: LiquidBody = { kind: 'inland', liquid: 'water', frozen: false }
const LAVA: LiquidBody = { kind: 'inland', liquid: 'lava', frozen: false }
const ICE: LiquidBody = { kind: 'inland', liquid: 'water', frozen: true }

const pool = (x: number, z: number, radius: number, surface: number, extra: Partial<LavaPool> = {}): LavaPool => ({ x, z, radius, surface, ...extra })
const river = (pts: [number, number, number][], target: LavaPool, extra: Partial<LavaRiver> = {}): LavaRiver => {
  const points = pts.map(([x, y, z]) => ({ x, y, z }))
  const xs = points.map(p => p.x), zs = points.map(p => p.z)
  return { points, width: 6, pool: target, drops: [], bounds: { minX: Math.min(...xs), maxX: Math.max(...xs), minZ: Math.min(...zs), maxZ: Math.max(...zs) }, ...extra }
}
const world = (look: number, lava: LavaFeatures, extra: Partial<WaterWorld> = {}): WaterWorld =>
  ({ look, seaLevel: 0, dry: false, size: 2048, lava, caves: [], summit: 400, snowLine: 0.36, ...extra })

describe('water body properties (#563)', () => {
  it('gives whales, jellies and reefs to the sea alone, and whales only deep', () => {
    const index = buildWaterBodies(world(3, { lake: null, rivers: [], pools: [] }))
    const deep = waterPropertiesAt(index, 0, 0, { body: SEA, level: 0, depth: 40 })!
    expect(deep.class).toBe('ocean')
    expect(deep.habitat).toMatchObject({ pelagic: true, whales: true, jellies: true, reef: false, freshwaterLife: false })
    const shallow = waterPropertiesAt(index, 0, 0, { body: SEA, level: 0, depth: 5 })!
    expect(shallow.habitat.whales).toBe(false)
    expect(shallow.habitat.reef).toBe(true)
  })

  it('a mountain tarn that overflows by a waterfall to the sea drains to it but stays fresh and carries no marine life', () => {
    const coastPool = pool(900, 0, 20, 0.5)
    const fall = river([[100, 300, 0], [400, 150, 0], [900, 0.5, 0]], coastPool, { overflow: true, seaMouth: true, drops: [{ start: 0, end: 1, height: 150, steepest: { start: 0, end: 1, height: 150 } }] })
    const lake = { x: 0, z: 0, radius: 40, surface: 320, floor: 300 }
    const index = buildWaterBodies(world(2, { lake, rivers: [fall], pools: [coastPool] }))
    const tarn = waterPropertiesAt(index, 0, 0, { body: INLAND, level: 320, depth: 20 })!
    expect(tarn.class).toBe('tarn')
    expect(tarn.drainsToSea).toBe(true)
    expect(tarn.salinityProxy).toBeLessThan(0.1)
    expect(tarn.temperature).toBe('cold')
    expect(tarn.habitat).toMatchObject({ pelagic: false, whales: false, jellies: false, reef: false, freshwaterLife: true })
    const onFall = waterPropertiesAt(index, 400, 0, { body: INLAND, level: 150, depth: 2 })!
    expect(onFall.class).toBe('river')
    expect(onFall.drainsToSea).toBe(true)
    expect(onFall.habitat.jellies).toBe(false)
  })

  it('a terminal lake is salty in an arid world and fresh in a wet one, and never marine', () => {
    const basin = pool(0, 0, 45, 30)
    const feeder = river([[300, 80, 0], [0, 30, 0]], basin)
    const lava = { lake: null, rivers: [feeder], pools: [basin] }
    const desert = waterPropertiesAt(buildWaterBodies(world(1, lava)), 0, 0, { body: INLAND, level: 30, depth: 25 })!
    expect(desert.class).toBe('terminalLake')
    expect(desert.drainsToSea).toBe(false)
    expect(desert.salinityProxy).toBeGreaterThan(1)
    expect(desert.habitat).toMatchObject({ whales: false, jellies: false, reef: false, freshwaterLife: false })
    const alpine = waterPropertiesAt(buildWaterBodies(world(2, lava)), 0, 0, { body: INLAND, level: 30, depth: 25 })!
    expect(alpine.salinityProxy).toBeLessThan(0.1)
    expect(alpine.habitat.freshwaterLife).toBe(true)
    expect(alpine.habitat.jellies).toBe(false)
  })

  it('a hot spring is hot, mineral and carries no freshwater or marine life', () => {
    const spring = pool(0, 0, 8, 50, { hotSpring: true })
    const p = waterPropertiesAt(buildWaterBodies(world(0, { lake: null, rivers: [], pools: [spring] })), 0, 0, { body: INLAND, level: 50, depth: 2 })!
    expect(p.class).toBe('hotSpring')
    expect(p.temperature).toBe('hot')
    expect(p.habitat).toMatchObject({ freshwaterLife: false, jellies: false, whales: false })
  })

  it('unknown inland water carries nothing marine; dry, frozen and lava are not water', () => {
    const index = buildWaterBodies(world(8, { lake: null, rivers: [], pools: [] }))
    const unknown = waterPropertiesAt(index, 500, 500, { body: INLAND, level: 10, depth: 30 })!
    expect(unknown.class).toBe('unknown')
    expect(unknown.habitat).toMatchObject({ pelagic: false, whales: false, jellies: false, reef: false, freshwaterLife: false })
    expect(waterPropertiesAt(index, 0, 0, { body: null, level: -Infinity })).toBeNull()
    expect(waterPropertiesAt(index, 0, 0, { body: LAVA, level: 10, depth: 5 })).toBeNull()
    expect(waterPropertiesAt(index, 0, 0, { body: ICE, level: 10, depth: 5 })).toBeNull()
    expect(explainWaterAt(index, 500, 500, { body: INLAND, level: 10 })[0]).toMatch(/unknown/)
  })

  it('caches one index per world and writes into the caller\'s object', () => {
    const lava = { lake: null, rivers: [], pools: [] }
    const w = world(3, lava)
    expect(waterBodiesFor(w)).toBe(waterBodiesFor({ ...w }))
    expect(waterBodiesFor(world(3, { lake: null, rivers: [], pools: [] }))).not.toBe(waterBodiesFor(w))
    const out = newWaterProperties()
    expect(waterPropertiesAt(waterBodiesFor(w), 0, 0, { body: SEA, level: 0, depth: 30 }, out)).toBe(out)
  })

  it('the underwater whale layer sounds only where the water carries whales', () => {
    expect(underwaterLayers(30, 2, 2, true, undefined, true).whale).toBeGreaterThan(0)
    expect(underwaterLayers(30, 2, 2, true, undefined, false).whale).toBe(0)
    expect(underwaterLayers(30, 2, 2, true, undefined, false).creak).toBeGreaterThan(0)
  })

  it('an inland body claims its ground only while its own surface stands above the sea', () => {
    const high = pool(0, 0, 30, 12), low = pool(500, 0, 30, -0.5)
    const run = river([[300, 40, 300], [300, 2, 600], [300, -1, 700]], low)
    const index = buildWaterBodies(world(3, { lake: null, rivers: [run], pools: [high, low] }))
    expect(inlandBodyClaims(index, 0, 0, 0)).toBe(true)
    expect(inlandBodyClaims(index, 500, 0, 0)).toBe(false)
    expect(inlandBodyClaims(index, 300, 320, 0)).toBe(true)
    expect(inlandBodyClaims(index, 300, 700, 0)).toBe(false)
    expect(inlandBodyClaims(index, -800, -800, 0)).toBe(false)
  })

  it('fauna eligibility only ever narrows: known non-sea water excludes, pending keeps the old answer', () => {
    const sea = { kind: 'sea', liquid: 'water', frozen: false } as const
    const base = { heightAt: () => -30, liquidHeightAt: () => 0, liquidLevelAt: () => 0, liquidKindAt: () => 'water' as const, liquidBodyAt: () => sea }
    const props = (cls: 'ocean' | 'tarn' | null) => (_x: number, _z: number, out?: ReturnType<typeof newWaterProperties>) => {
      if (!cls) return null
      const o = out ?? newWaterProperties(); o.class = cls; o.habitat.jellies = cls === 'ocean'; return o
    }
    expect(isOceanWaterAt(base as unknown as FaunaWater, 0, 0)).toBe(true)
    expect(isOceanWaterAt({ ...base, waterPropertiesAt: props('ocean') } as unknown as FaunaWater, 0, 0)).toBe(true)
    expect(isOceanWaterAt({ ...base, waterPropertiesAt: props('tarn') } as unknown as FaunaWater, 0, 0)).toBe(false)
    expect(isOceanWaterAt({ ...base, waterPropertiesAt: props(null) } as unknown as FaunaWater, 0, 0)).toBe(true)
    // Never widens: a body the old test rejects stays rejected whatever the properties say.
    const lake = { ...base, liquidBodyAt: () => ({ kind: 'inland', liquid: 'water', frozen: false }), waterPropertiesAt: props('ocean') }
    expect(isOceanWaterAt(lake as unknown as FaunaWater, 0, 0)).toBe(false)
    const frozen = { ...base, liquidBodyAt: () => ({ ...sea, frozen: true }), waterPropertiesAt: props('ocean') }
    expect(isOceanWaterAt(frozen as unknown as FaunaWater, 0, 0)).toBe(false)
  })
})
