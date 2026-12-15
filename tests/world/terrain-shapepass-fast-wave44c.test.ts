/**
 * Wave 44C (#151): Row-hoisted `pperlin`, pre-bound `cellular`/`spire`/`crater` tables,
 * and lazy regional geology evaluation in `shapePass` (`generate.ts`, `noise.ts`).
 *
 * Verifies:
 *  - 0-ULP bit-exact parity of `preparePperlinRow`/`pperlinAtX`, `fillPperlinRow`, and
 *    `preparePfbmRow`/`pfbmAtX` against `pperlin`/`pfbm` across negative, zero, and positive
 *    coordinates, multiple seeds, and multiple periods.
 *  - 0-ULP bit-exact `terrainChecksum` parity against baseline `1d7f61bbe` across all 10
 *    shipped planet recipes (Volcanic/Kalraith, Desert, Alpine, Archipelago, Ice, Obsidian,
 *    Badlands, Moon, Swamp, Ares).
 *  - 0-ULP bit-exact `Float32Array` (`Uint32Array` bits) parity between row-hoisted `shapePass`
 *    and standalone `shapeHeight(layout, settings, x, z)` across multiple worlds, seeds, and
 *    planet sizes (1024, 2048, 4096).
 */
import { afterEach, describe, expect, it } from 'vitest'
import { PLANETS, applyPlanet } from '../../src/world/planets'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { generateTerrain, shapeHeight, shapePass, terrainChecksum } from '../../src/world/terrain/generate'
import {
  createPfbmRow,
  createPperlinRow,
  fillPperlinRow,
  pfbm,
  pfbmAtX,
  pperlin,
  pperlinAtX,
  preparePfbmRow,
  preparePperlinRow,
} from '../../src/world/terrain/noise'

const BASELINE_CHECKSUMS: Record<string, number> = {
  volcanic: 4077279067,
  desert: 3151463289,
  alpine: 71111619,
  archipelago: 1048858012,
  ice: 1980112029,
  obsidian: 1175091756,
  badlands: 742795814,
  moon: 2911161248,
  swamp: 2613760274,
  ares: 2952170593,
}

afterEach(() => {
  applyPlanet('volcanic', 1, { nameSeed: 0 })
})

describe('Wave 44C: bit-exact row-hoisted noise and shapePass (#151)', () => {
  it('matches pperlin and pfbm bit-for-bit across negative/positive coords, seeds, and periods', () => {
    const row = createPperlinRow()
    const out = new Float64Array(513)
    const half = 1024, cell = 4

    for (const [seed, px, pz] of [[17, 102, 102], [-99123, 18, 18], [0x5eed, 35, 10]] as const) {
      const k = px / 2048
      for (const iz of [0, 1, 63, 256, 384, 512]) {
        const z = -half + iz * cell
        preparePperlinRow(z * k, seed, pz, row)
        fillPperlinRow(out, half, cell, 513, k, z, seed, px, pz)
        for (let ix = 0; ix < 513; ix++) {
          const x = -half + ix * cell
          const ref = pperlin(x * k, z * k, seed, px, pz)
          const viaRow = pperlinAtX(x * k, px, row)
          expect(Object.is(viaRow, ref)).toBe(true)
          expect(Object.is(out[ix], ref)).toBe(true)
        }
      }
    }

    for (const octaves of [2, 3]) {
      const fbmRow = createPfbmRow(octaves)
      const px = 3, k = px / 2048
      for (let iz = 0; iz < 17; iz++) {
        const z = -half + iz * 128
        preparePfbmRow(z * k, 4242, octaves, px, fbmRow)
        for (let ix = 0; ix < 65; ix++) {
          const x = -half + ix * 32
          const ref = pfbm(x * k, z * k, 4242, octaves, px, px)
          const fast = pfbmAtX(x * k, px, fbmRow)
          expect(Object.is(fast, ref)).toBe(true)
        }
      }
    }
  })

  it('preserves exact baseline terrainChecksum across all 10 planet recipes', () => {
    for (const planet of PLANETS) {
      applyPlanet(planet.id, 1, { nameSeed: 0 })
      const data = generateTerrain(1, currentTerrainSettings())
      expect(terrainChecksum(data), `${planet.id} seed=1 checksum`).toBe(BASELINE_CHECKSUMS[planet.id])
    }
  })

  it('matches standalone shapeHeight bit-for-bit across all grid cells on multiple worlds, seeds, and tile sizes', () => {
    const cases: ReadonlyArray<{ id: string; seed: number; size?: number; resolution?: number }> = [
      { id: 'archipelago', seed: 1, resolution: 129 },
      { id: 'volcanic', seed: 1, resolution: 129 },
      { id: 'alpine', seed: 7, resolution: 129 },
      { id: 'desert', seed: 13, resolution: 129 },
      { id: 'badlands', seed: 1, resolution: 129 },
      { id: 'moon', seed: 5, resolution: 129 },
      { id: 'obsidian', seed: 42, size: 1024, resolution: 129 },
      { id: 'ares', seed: 9, size: 4096, resolution: 129 },
    ]
    for (const c of cases) {
      applyPlanet(c.id, c.seed, { nameSeed: 0 })
      const settings = currentTerrainSettings()
      const data = generateTerrain(c.seed, settings, {
        size: c.size,
        resolution: c.resolution,
        passes: [shapePass],
      })
      const { resolution: n, cell, layout, heights } = data
      const half = data.size / 2
      const refHeights = new Float32Array(n * n)
      for (let iz = 0; iz < n; iz++) {
        const z = -half + iz * cell
        const row = iz * n
        for (let ix = 0; ix < n; ix++) {
          refHeights[row + ix] = shapeHeight(layout, settings, -half + ix * cell, z)
        }
      }
      const fastBits = new Uint32Array(heights.buffer, heights.byteOffset, heights.length)
      const refBits = new Uint32Array(refHeights.buffer, refHeights.byteOffset, refHeights.length)
      expect(fastBits, `${c.id} seed=${c.seed} size=${data.size} height bits`).toEqual(refBits)
    }
  })
})
