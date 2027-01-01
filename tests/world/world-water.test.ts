import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { setWeatherClock } from '../../src/world/weather/wind'
import { ProceduralTerrain, configureWorldWater } from '../../src/world/terrain/ProceduralTerrain'
import { fieldOffset, liquidWavesAt, type LiquidBody } from '../../src/world/water/liquidWaves'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { defaultTerrainSettings, worldSeaKind } from '../../src/world/terrain/settings'
import { sharedTerrain } from './sharedTerrain'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import { waterRiverLines } from '../../src/world/water/falls'
import { params, worldLavaAltitude } from '../../shared/params'

const lava: LiquidBody = { kind: 'sea', liquid: 'lava', frozen: false }
const lake: LiquidBody = { kind: 'inland', liquid: 'water', frozen: false }
const heights = (body: LiquidBody, size: number) => {
  const f = liquidWavesAt(body, 12.5)
  return [[3, 7], [410, 95], [size - 1, 1200]].map(([x, z]) => fieldOffset(f, x, z, 40))
}

/**
 * Whichever way a world was built (generated on this thread or adopted from the terrain
 * worker), its liquid waves are sized to its own tile. Lava and lake heights drive buoyancy,
 * so two players on the same world must compute the same surface, and it must wrap at the seam.
 */
describe('liquid waves follow the world they are on', () => {
  // Inland waves turn with the wind, which reads the room clock. In play every player shares
  // that clock; here it would be wall time, which ticks between the two samples.
  beforeAll(() => setWeatherClock(() => 1000))
  afterAll(() => setWeatherClock(() => Date.now() / 1000))
  it('tile at a new world\'s seam after a change of planet size', () => {
    configureWorldWater(2048, 7)
    configureWorldWater(3072, 7)
    for (const body of [lava, lake]) {
      const f = liquidWavesAt(body, 4)
      for (const [x, z] of [[10, 20], [500, 1700]]) {
        expect(fieldOffset(f, x + 3072, z, 40)).toBeCloseTo(fieldOffset(f, x, z, 40), 6)
        expect(fieldOffset(f, x, z + 3072, 40)).toBeCloseTo(fieldOffset(f, x, z, 40), 6)
      }
    }
  })

  it('are the same for two players who came to the same world from different ones', () => {
    configureWorldWater(2048, 7); configureWorldWater(3072, 9)
    const fromSmall = [heights(lava, 3072), heights(lake, 3072)]
    configureWorldWater(4096, 1); configureWorldWater(3072, 9)
    const fromLarge = [heights(lava, 3072), heights(lake, 3072)]
    expect(fromLarge).toEqual(fromSmall)
  })
})

describe('ProceduralTerrain liquidBodyAt/liquidLevelAt ring cache and inland bounds', () => {
  it('matches direct lavaSurfaceAt across inland features, dry land, wrapped coords, wheel loops, eviction, and sea changes', () => {
    const data = sharedTerrain(1, defaultTerrainSettings())
    const sampler = new HeightSampler(data)
    const terrain = Object.assign(Object.create(ProceduralTerrain.prototype), {
      data,
      sampler,
      version: 1,
      restSurface: 0,
      restGround: 0,
      inlandBoundsVer: -1,
      hasInland: false,
      inlandMinX: Infinity,
      inlandMaxX: -Infinity,
      inlandMinZ: Infinity,
      inlandMaxZ: -Infinity,
      liquidCacheX: new Float64Array(8),
      liquidCacheZ: new Float64Array(8),
      liquidCacheSurf: new Float64Array(8),
      liquidCacheGround: new Float64Array(8),
      liquidCacheCode: new Int8Array(8),
      liquidCacheCount: 0,
      liquidCacheHead: 0,
      liquidCacheSea: Number.NaN,
      liquidCacheVer: -1,
      liquidCacheKind: -1,
      liquidCacheFrozen: false,
      liquidCacheSeated: false,
      riversCacheSea: Number.NaN,
      riversCacheVer: -1,
      riversCacheSeated: false,
      riversCacheLines: undefined,
      bodies: {
        sea: { kind: 'sea', liquid: 'water', frozen: false },
        inland: { kind: 'inland', liquid: 'water', frozen: false },
      },
    }) as ProceduralTerrain

    const pts: [number, number][] = []
    if (data.lava.lake) pts.push([data.lava.lake.x, data.lava.lake.z])
    for (const p of data.lava.pools.slice(0, 3)) pts.push([p.x, p.z])
    for (const r of data.lava.rivers.slice(0, 2)) {
      const mid = r.points[Math.floor(r.points.length / 2)]
      pts.push([mid.x, mid.z])
    }
    const half = data.size * 0.5
    // Dry/sea points well outside inland bounds + seam-wrapped copies.
    pts.push([-half + 12, -half + 12], [half - 15, half - 15], [0, 0], [pts[0][0] + data.size, pts[0][1]])
    // 14 total points forces ring eviction (> 8) while a 6-point loop hits the cache.
    while (pts.length < 14) pts.push([((pts.length * 197) % data.size) - half, ((pts.length * 313) % data.size) - half])

    const savedSea = worldLavaAltitude.value
    const savedKind = worldSeaKind.value
    try {
      const checkAll = (seaVal: number) => {
        params.set(worldLavaAltitude.def.id, seaVal)
        snapSeaLevel()
        const sea = seaLevel()
        const rivers = waterRiverLines(data, sampler, sea)
        const seated = Boolean(data.settings.riverSeating) && !data.settings.waterwaysV2
        const expectAt = (x: number, z: number) => {
          const wx = ((((x + half) % data.size) + data.size) % data.size) - half
          const wz = ((((z + half) % data.size) + data.size) % data.size) - half
          const g = sampler.heightAt(wx, wz)
          const s = lavaSurfaceAt(data.lava, wx, wz, sea, rivers, seated ? g : undefined)
          const kind = s <= g ? null : s > sea ? 'inland' : 'sea'
          return { s, kind }
        }
        // Cold pass (fills and wraps 8-slot ring)
        for (const [x, z] of pts) {
          const ref = expectAt(x, z)
          const body = terrain.liquidBodyAt(x, z)
          expect(body ? body.kind : null).toBe(ref.kind)
          expect(terrain.liquidLevelAt(x, z)).toBeCloseTo(ref.s, 9)
        }
        // Repeated interleaved 6-point wheel loop (all cache hits)
        for (let pass = 0; pass < 3; pass++) {
          for (let i = 0; i < 6; i++) {
            const [x, z] = pts[i]
            const ref = expectAt(x, z)
            const body = terrain.liquidBodyAt(x, z)
            expect(body ? body.kind : null).toBe(ref.kind)
            expect(terrain.liquidLevelAt(x, z)).toBeCloseTo(ref.s, 9)
          }
        }
      }
      checkAll(0)
      checkAll(14)
    } finally {
      params.set(worldLavaAltitude.def.id, savedSea)
      snapSeaLevel()
      params.set(worldSeaKind.def.id, savedKind)
    }
  })
})
