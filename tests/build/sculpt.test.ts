/**
 * Ground shaped by hand (#542). What must stay true:
 *  - a world with no stamps is exactly the world the seed makes;
 *  - a shaped world is still finite and still wraps: its last row and column equal its first;
 *  - raise lifts, carve digs and level reaches the height asked for at the brush centre;
 *  - junk in storage never reaches the ground;
 *  - a pond stands in its hollow below the lowest point of its rim, never on a road or a dry planet.
 */
import { describe, expect, it } from 'vitest'
import { generateTerrain, terrainChecksum, type TerrainData } from '../../src/world/terrain/generate'
import { sealSeam } from '../../src/world/terrain/sampler'
import { defaultTerrainSettings } from '../../src/world/terrain/settings'
import { SCULPT, applyPonds, applySculpt, parseSculpt, sculptKey, type SculptStamp } from '../../src/world/terrain/sculpt'

function flat(n = 65, cell = 4): TerrainData {
  return { resolution: n, cell, size: (n - 1) * cell, heights: new Float32Array(n * n).fill(10) } as unknown as TerrainData
}
const at = (d: TerrainData, x: number, z: number) =>
  d.heights[Math.round((z + d.size / 2) / d.cell) * d.resolution + Math.round((x + d.size / 2) / d.cell)]

describe('hand-shaped ground', () => {
  it('raises, carves and levels at the brush centre and fades to nothing at its rim', () => {
    const d = flat()
    applySculpt(d, [{ t: SCULPT.raise, x: 0, z: 0, r: 40, a: 6 }])
    expect(at(d, 0, 0)).toBeCloseTo(16, 4)
    expect(at(d, 40, 0)).toBeCloseTo(10, 4)
    applySculpt(d, [{ t: SCULPT.carve, x: 0, z: 0, r: 40, a: 9 }])
    expect(at(d, 0, 0)).toBeCloseTo(7, 4)
    applySculpt(d, [{ t: SCULPT.level, x: 0, z: 0, r: 40, a: 25 }])
    expect(at(d, 0, 0)).toBeCloseTo(25, 4)
  })

  it('wraps: a brush over the edge shapes both sides and the tile stays periodic', () => {
    const d = flat()
    const half = d.size / 2
    applySculpt(d, [{ t: SCULPT.raise, x: half - 4, z: 20, r: 32, a: 8 }, { t: SCULPT.smooth, x: half, z: 20, r: 24, a: 1 }])
    const n = d.resolution
    for (let i = 0; i < n; i++) {
      expect(d.heights[i * n + n - 1]).toBe(d.heights[i * n])
      expect(d.heights[(n - 1) * n + i]).toBe(d.heights[i])
    }
    expect(at(d, -half + 8, 20)).toBeGreaterThan(10.5)
    expect(d.heights.every(Number.isFinite)).toBe(true)
  })

  it('leaves an unshaped world exactly as its seed makes it, and changes a shaped one', () => {
    const settings = defaultTerrainSettings()
    const plain = generateTerrain(7, settings)
    const none = generateTerrain(7, settings, { sculpt: [] })
    expect(terrainChecksum(none)).toBe(terrainChecksum(plain))
    const stamps: SculptStamp[] = [{ t: SCULPT.raise, x: 300, z: -200, r: 60, a: 12 }]
    const shaped = generateTerrain(7, settings, { sculpt: stamps })
    expect(terrainChecksum(shaped)).not.toBe(terrainChecksum(plain))
    sealSeam(shaped)
    expect(shaped.heights.every(Number.isFinite)).toBe(true)
    expect(sculptKey(stamps)).not.toBe(sculptKey([]))
  })

  it('drops malformed stamps', () => {
    expect(parseSculpt('x')).toEqual([])
    const kept = parseSculpt([{ t: 0, x: 1, z: 2, r: 9999, a: 3 }, { t: 9, x: 0, z: 0, r: 5, a: 1 }, { t: 1, x: Number.NaN, z: 0, r: 5, a: 1 }, null])
    expect(kept.length).toBe(1)
    expect(kept[0].r).toBeLessThanOrEqual(160)
  })
})

describe('a poured pond', () => {
  const world = (dry = 0): TerrainData => {
    const d = flat(129)
    return Object.assign(d, {
      seed: 5, settings: { dry }, roadDist: new Float32Array(d.heights.length).fill(999),
      lava: { lake: null, rivers: [], pools: [] },
    }) as TerrainData
  }
  const rimMin = (d: TerrainData, x: number, z: number, r: number) => {
    let low = Infinity
    for (let k = 0; k < 64; k++) low = Math.min(low, at(d, x + Math.cos(k / 64 * Math.PI * 2) * r, z + Math.sin(k / 64 * Math.PI * 2) * r))
    return low
  }

  it('stands in its hollow, below the lowest point of its rim, even on a slope', () => {
    const d = world()
    // A slope falling to the east, with a hollow carved into it.
    const n = d.resolution
    for (let i = 0; i < n - 1; i++) for (let j = 0; j < n - 1; j++) d.heights[i * n + j] = 40 - Math.abs(j - n / 2) * 0.2
    applySculpt(d, [{ t: SCULPT.carve, x: 40, z: 0, r: 40, a: 10 }])
    applyPonds(d, [{ t: SCULPT.pond, x: 40, z: 0, r: 36, a: 0 }])
    expect(d.lava.pools.length).toBe(1)
    const pool = d.lava.pools[0]
    expect(pool.surface).toBeLessThan(rimMin(d, 40, 0, pool.radius))
    expect(at(d, 40, 0)).toBeLessThan(pool.surface - 1)
    expect(d.heights.every(Number.isFinite)).toBe(true)
    for (let i = 0; i < n; i++) expect(d.heights[i * n + n - 1]).toBe(d.heights[i * n])
  })

  it('pours nothing on a dry planet or across a road', () => {
    const dry = world(1)
    applyPonds(dry, [{ t: SCULPT.pond, x: 0, z: 0, r: 30, a: 0 }])
    expect(dry.lava.pools).toEqual([])
    const road = world()
    const before = at(road, 0, 0)
    road.roadDist[Math.round(road.resolution / 2) * road.resolution + Math.round(road.resolution / 2) + 3] = 0
    applyPonds(road, [{ t: SCULPT.pond, x: 0, z: 0, r: 30, a: 0 }])
    expect(road.lava.pools).toEqual([])
    expect(at(road, 0, 0)).toBe(before)
  })

  it('joins a generated world as one of its pools and leaves an unpoured world alone', () => {
    const settings = defaultTerrainSettings()
    const plain = generateTerrain(7, settings)
    const stamps: SculptStamp[] = [{ t: SCULPT.carve, x: 300, z: -200, r: 70, a: 14 }, { t: SCULPT.pond, x: 300, z: -200, r: 50, a: 0 }]
    const poured = generateTerrain(7, settings, { sculpt: stamps })
    expect(poured.heights.every(Number.isFinite)).toBe(true)
    expect(poured.lava.pools.length).toBeGreaterThanOrEqual(plain.lava.pools.length)
    for (const pool of poured.lava.pools) expect(Number.isFinite(pool.surface)).toBe(true)
  })
})

describe('building is for solo worlds until rooms carry it', () => {
  it('gives the terrain no stamps and allows no building while anyone else is in the room', async () => {
    const { buildAllowed, landInPlay, saveLand } = await import('../../src/build/landStore')
    saveLand('test:1:1', [{ t: SCULPT.raise, x: 0, z: 0, r: 30, a: 5 }])
    expect(landInPlay('test:1:1', 0).length).toBe(1)
    expect(landInPlay('test:1:1', 1)).toEqual([])
    expect(landInPlay('test:1:1', 3)).toEqual([])
    expect(buildAllowed(0)).toBe(true)
    expect(buildAllowed(1)).toBe(false)
  })
})
