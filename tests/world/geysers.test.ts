import { describe, expect, it } from 'vitest'
import { generateTerrain } from '../../src/world/terrain/generate'
import { magmaGeyserForce, sampleMagmaGeyser } from '../../src/world/terrain/geysers'
import { rimRoadRadius } from '../../src/world/terrain/roads'
import { drapedRivers } from '../../src/world/water/falls'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { defaultTerrainSettings, KIND_ALPINE, KIND_DESERT, KIND_VOLCANIC } from '../../src/world/terrain/settings'
import { sharedTerrain } from './sharedTerrain'

const settings = defaultTerrainSettings()
const SEEDS = [1, 2, 3, 4, 5, 99]

function findPeakTime(data: ReturnType<typeof generateTerrain>, interval = 18): { t: number; g: NonNullable<ReturnType<typeof sampleMagmaGeyser>> } {
  for (let t = 0; t < interval * 2; t += 0.25) {
    const g = sampleMagmaGeyser(data, t, interval, 1)
    if (g && g.intensity > 0.7) return { t, g }
  }
  throw new Error('expected active magma geyser peak within two intervals')
}

describe('summit overflow rivers and crater magma geysers', () => {
  it('breach the rim into a continuous overflow river from the crater lake', () => {
    for (const kind of [KIND_VOLCANIC, KIND_ALPINE, KIND_DESERT]) {
      for (const seed of SEEDS) {
        const d = sharedTerrain(seed, { ...settings, kind })
        const lake = d.lava.lake!
        const overflow = d.lava.rivers.filter(r => r.overflow)
        expect(overflow.length).toBe(1)
        const r = overflow[0]
        const startDist = Math.hypot(r.points[0].x - lake.x, r.points[0].z - lake.z)
        const end = r.points[r.points.length - 1]
        const endDist = Math.hypot(end.x - lake.x, end.z - lake.z)
        expect(startDist).toBeLessThan(lake.radius)
        expect(endDist).toBeGreaterThan(rimRoadRadius(d))
        expect(r.points[0].y).toBeCloseTo(lake.surface, 1)
        expect(r.points.length).toBeGreaterThanOrEqual(13)
        for (let i = 1; i < r.points.length; i++) {
          expect(r.points[i].y).toBeLessThanOrEqual(r.points[i - 1].y)
        }
      }
    }
  })

  it('drapes water overflow rivers out of the summit tarn without truncating inside the lake', () => {
    const alpine = { ...settings, kind: KIND_ALPINE }
    for (const seed of [1, 3, 5]) {
      const d = sharedTerrain(seed, alpine)
      const s = new HeightSampler(d)
      const rivers = drapedRivers(d.lava, s, 0)
      const oi = d.lava.rivers.findIndex(r => r.overflow)
      expect(oi).toBeGreaterThanOrEqual(0)
      expect(rivers[oi].length).toBeGreaterThan(15)
    }
  })

  it('generates deterministic volcano magma geysers and stays silent on water or dry worlds', () => {
    const volcanic = sharedTerrain(42, { ...settings, kind: KIND_VOLCANIC })
    const alpine = sharedTerrain(42, { ...settings, kind: KIND_ALPINE })
    const moon = sharedTerrain(42, { ...settings, kind: KIND_DESERT, dry: 1 })
    const { t, g } = findPeakTime(volcanic, 18)

    expect(sampleMagmaGeyser(volcanic, t, 18, 1)).toEqual(g)
    expect(sampleMagmaGeyser(alpine, t, 18, 1)).toBeNull()
    expect(sampleMagmaGeyser(moon, t, 18, 1)).toBeNull()
    expect(sampleMagmaGeyser(volcanic, t, 0, 1)).toBeNull()
    expect(sampleMagmaGeyser(volcanic, t, 18, 0)).toBeNull()
  })

  it('applies bounded upward force inside the erupting caldera magma pool across seams and zero far away', () => {
    const d = sharedTerrain(7, { ...settings, kind: KIND_VOLCANIC })
    const lake = d.lava.lake!
    const { t, g } = findPeakTime(d, 18)

    const inside = { x: 0, y: 0, z: 0 }
    expect(magmaGeyserForce(d, t, g.x, lake.surface - 0.5, g.z, inside, 18, 1)).toBe(true)
    expect(inside.y).toBeGreaterThan(40)
    expect(inside.y).toBeLessThanOrEqual(115)
    expect(Number.isFinite(inside.x) && Number.isFinite(inside.y) && Number.isFinite(inside.z)).toBe(true)

    const wrapped = { x: 0, y: 0, z: 0 }
    expect(magmaGeyserForce(d, t, g.x + d.size, lake.surface - 0.5, g.z - d.size, wrapped, 18, 1)).toBe(true)
    expect(wrapped.y).toBeCloseTo(inside.y, 4)

    const sea = { x: 0, y: 0, z: 0 }
    expect(magmaGeyserForce(d, t, lake.x + 700, 0, lake.z + 700, sea, 18, 1)).toBe(false)
    expect(sea).toEqual({ x: 0, y: 0, z: 0 })
  })
})
