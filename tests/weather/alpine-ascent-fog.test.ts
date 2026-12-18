import { expect, it } from 'vitest'
import { camDistance, camOffset } from '../../src/core/ChaseCamera'
import { seaLevel } from '../../src/world/seaLevel'
import type { Terrain } from '../../src/world/Terrain'
import { ALPINE_VALLEY_SEED, ALPINE_VALLEY_START } from '../../src/world/terrain/alpineValley'
import { defaultTerrainSettings, KIND_ALPINE } from '../../src/world/terrain/settings'
import { createFogBanks } from '../../src/world/weather/fogBanks'
import { sampleFogMap } from '../../src/world/weather/fogMap'

it('follows the actual glacial shore and leaves high rock and the arrival clear', () => {
  const sea = seaLevel()
  const terrain = {
    size: 2048,
    isFreshwaterSea: () => true,
    heightAt(x: number) { return sea + (x < 0 ? -4 : x < 32 ? 2 : 65) },
    liquidKindAt(x: number) { return x < 0 ? 'water' : null },
    spawnPoint() { return { position: { x: 8, z: 24 } } },
  }
  const banks = createFogBanks(terrain as unknown as Terrain)
  try {
    const map = banks.map
    if (!map) throw new Error('Missing basin fog map')
    const shore = sampleFogMap(map, 8, -312)
    expect(shore.valley).toBeGreaterThan(0)
    expect(sampleFogMap(map, -8, -312).coast).toBeGreaterThan(0)
    expect(sampleFogMap(map, 56, -312)).toMatchObject({ coast: 0, valley: 0 })
    expect(sampleFogMap(map, 8, 24)).toMatchObject({ coast: 0, valley: 0 })
  } finally {
    banks.dispose()
  }
})

it('keeps Alpine Ascent lake mist out of the arrival and chase camera footprint', () => {
  // A small basin isolates the fog regression from route and scenery generation.
  // Put the actual arrival apart from the original route start so both clearings matter.
  const arrival = { x: ALPINE_VALLEY_START.x, z: ALPINE_VALLEY_START.z + 48 }
  const lake = { x: arrival.x + 78, z: arrival.z, radius: 18, surface: seaLevel() + 20 }
  const terrain = {
    size: 1024,
    heightAt(x: number, z: number) {
      if (Math.hypot(x - lake.x, z - lake.z) < lake.radius) return lake.surface - 2
      return lake.surface + 3 + 2 * Math.max(0, x - lake.x - lake.radius - 6)
    },
    liquidKindAt(x: number, z: number) {
      return Math.hypot(x - lake.x, z - lake.z) < lake.radius ? 'water' as const : null
    },
    data: {
      seed: ALPINE_VALLEY_SEED,
      settings: { ...defaultTerrainSettings(), kind: KIND_ALPINE, alpineAscent: 1 },
      alpineAscent: { lake },
    },
    materializationPoint: () => ({ position: arrival, heading: 0 }),
  }
  const banks = createFogBanks(terrain as unknown as Terrain)
  try {
    const map = banks.map
    if (!map) throw new Error('Fog banks did not build the Alpine arrival map')
    const arm = camDistance.def.default + camOffset.def.default
    for (const centre of [arrival, ALPINE_VALLEY_START]) {
      const footprint = [centre, { x: centre.x + arm, z: centre.z }, { x: centre.x, z: centre.z + arm }]
      for (const point of footprint) {
        const fog = sampleFogMap(map, point.x, point.z)
        expect(fog.coast).toBe(0)
        expect(fog.valley).toBe(0)
      }
    }
    expect(sampleFogMap(map, lake.x, lake.z).valley).toBeGreaterThan(0)
    // A high slope within horizontal reach of the lake still sits above its valley bank.
    expect(sampleFogMap(map, lake.x + 55, lake.z).valley).toBe(0)
  } finally {
    banks.dispose()
  }
})
