import { describe, expect, it } from 'vitest'
import { worldLavaAltitude } from '../../shared/params'
import { WAVE_MAX_AMPLITUDE } from '../../shared/water/waves'
import { carveCavern } from '../../src/world/terrain/caves/cavernLayout'
import {
  CLEAR_LANE_TOP, TURN_ROOM_RADIUS, type CavernPlacement, centreline, floorAt, rockField, rockFieldColumn,
} from '../../src/world/terrain/caves/cavernShape'
import { grottoEasterEggPlacement } from '../../src/world/terrain/caves/grottoEasterEggs'
import { MAX_BURROW_ENTRY_GRADE, extendCavernDescent } from '../../src/world/terrain/caves/hillsideBurrows'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { defaultTerrainSettings } from '../../src/world/terrain/settings'

function site() {
  const seed = 748
  const data = generateTerrain(seed, defaultTerrainSettings(), { size: 1024, passes: [] })
  data.layout.volcano = { ...data.layout.volcano, x: -400, z: -400, calderaRadius: 20 }
  data.layout.spawns = []
  data.heights.fill(125)
  const cavern: CavernPlacement = {
    kind: 'cavern', x: 0, y: 90, z: 0, dirX: 1, dirZ: 0, seed,
    length: 58, bend: 9, tunnelHalf: 6.5, tunnelHeight: 6.2,
    chamberLong: 19, chamberWide: 16, chamberHeight: 12,
    apron: 12, portal: 8, centreX: 35, centreZ: 4, clearRadius: 65,
    ground: { ix0: 0, iz0: 0, nx: 0, nz: 0, heights: new Float32Array(), volcanic: new Float32Array() },
    branches: [{
      startS: 30, startT: 4, dirS: 0, dirT: -1, length: 21,
      halfWidth: 4.8, height: 6.2, pocketRadius: 10.5, pocketHeight: 9.6,
    }],
  }
  return { data, cavern, sampler: new HeightSampler(data) }
}

describe('descending hillside caverns', () => {
  it('keeps the entrance, chamber and first gallery while cutting a deterministic, traversable floor', () => {
    const { data, cavern, sampler } = site()
    const extended = extendCavernDescent(data, sampler, cavern, [])
    expect(extended.descent).toBeDefined()
    expect(extendCavernDescent(data, sampler, cavern, [])).toEqual(extended)
    expect(extended.branches?.[0]).toEqual(cavern.branches?.[0])
    for (let s = -cavern.apron; s <= cavern.length + cavern.chamberLong; s++) {
      expect(floorAt(extended, s)).toBe(floorAt(cavern, s))
      expect(centreline(extended, s)).toBe(centreline(cavern, s))
    }

    const pocket = extended.branches!.at(-1)!
    const endS = pocket.startS + pocket.dirS * pocket.length
    const endT = pocket.startT + pocket.dirT * pocket.length
    const deepFloor = floorAt(extended, endS)
    expect(deepFloor).toBeLessThan(floorAt(cavern, cavern.length))
    expect(deepFloor).toBeGreaterThan(worldLavaAltitude.def.max! + WAVE_MAX_AMPLITUDE)

    carveCavern(data, extended)
    const roofSample = new Float32Array(1)
    for (let s = cavern.length; s <= extended.length; s++) {
      const floor = floorAt(extended, s)
      const t = centreline(extended, s)
      const distance = Math.hypot(1, t - centreline(extended, s - 1))
      expect(Math.abs(floor - floorAt(extended, s - 1)) / distance).toBeLessThan(MAX_BURROW_ENTRY_GRADE)
      expect(sampler.heightAt(s, t)).toBeCloseTo(floor, 1)

      const y = floor + CLEAR_LANE_TOP
      expect(rockField(extended, s, t, y, 125, { value: 0, skin: 0 }).value).toBeLessThan(0)
      rockFieldColumn(extended, s, t, y, 1, 1, 125, roofSample, 0, 1)
      expect(roofSample[0]).toBeLessThan(0)
    }
    expect(sampler.heightAt(endS, endT)).toBeCloseTo(deepFloor, 1)
    const egg = grottoEasterEggPlacement(extended)!
    expect(egg).toBeTruthy()
    expect(egg.y).toBe(deepFloor)
    expect(Math.hypot(egg.s - endS, egg.t - endT) - egg.footprintRadius).toBeGreaterThan(TURN_ROOM_RADIUS)
  })

  it('retains the original cave when the extension would cross a road, lose cover or flood', () => {
    const { data, cavern, sampler } = site()
    data.roadDist.fill(0)
    expect(extendCavernDescent(data, sampler, cavern, [])).toBe(cavern)
    data.roadDist.fill(64)
    data.heights.fill(cavern.y)
    expect(extendCavernDescent(data, sampler, cavern, [])).toBe(cavern)
    data.heights.fill(125)
    const lowCave = { ...cavern, y: worldLavaAltitude.def.max! }
    expect(extendCavernDescent(data, sampler, lowCave, [])).toBe(lowCave)
  })
})
