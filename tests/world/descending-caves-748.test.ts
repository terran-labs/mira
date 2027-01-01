import { describe, expect, it } from 'vitest'
import { WAVE_MAX_AMPLITUDE } from '../../shared/water/waves'
import { carveCavern } from '../../src/world/terrain/caves/cavernLayout'
import {
  CLEAR_LANE_TOP, TURN_ROOM_RADIUS, type CavernPlacement, centreline, floorAt, rockField, rockFieldColumn,
} from '../../src/world/terrain/caves/cavernShape'
import { buildCavernVolume } from '../../src/world/terrain/caves/cavernVolume'
import { FINDS_PER_CAVE, planCaveFinds } from '../../src/world/terrain/caves/caveFinds'
import { grottoEasterEggPlacement } from '../../src/world/terrain/caves/grottoEasterEggs'
import { MAX_BURROW_ENTRY_GRADE, extendCavernDescent } from '../../src/world/terrain/caves/hillsideBurrows'
import { buildAccessGrid, caveMinimum, nightGroundMinimum, openGroundTarget } from '../../src/world/terrain/caves/skyAccess'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { defaultTerrainSettings } from '../../src/world/terrain/settings'
import { planCutaway } from '../../src/ui/mapCutaways'

function site(seed = 748, hillHeight = 125) {
  const data = generateTerrain(seed, defaultTerrainSettings(), { size: 1024, passes: [] })
  data.layout.volcano = { ...data.layout.volcano, x: -400, z: -400, calderaRadius: 20 }
  data.layout.spawns = []
  data.heights.fill(hillHeight)
  const cavern: CavernPlacement = {
    kind: 'cavern', x: 0, y: 40, z: 0, dirX: 1, dirZ: 0, seed,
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

describe('descending hillside caverns and cathedral grottoes (#748)', () => {
  it('keeps a deep pocket out of the landing area even when the pad is several grid squares away', () => {
    const { data, sampler, cavern } = site(748, 95)
    expect(extendCavernDescent(data, sampler, cavern, []).descent).toBeDefined()
    data.layout.spawns.push({ x: 194, z: 9, dirX: 1, dirZ: 0 })
    expect(extendCavernDescent(data, sampler, cavern, [])).toBe(cavern)
  })

  it('keeps the same deep gallery by taking a gentler grade under a high ridge', () => {
    // A lower floor puts too much rock over the deep pocket on the high ridge.
    // Rejecting that footprint for every grade would shorten or lose the gallery.
    const low = site(748, 95), high = site(748, 290)
    const a = extendCavernDescent(low.data, low.sampler, low.cavern, [])
    const b = extendCavernDescent(high.data, high.sampler, high.cavern, [])
    expect(b.descent).toBeDefined()
    expect(b.descent!.levelS).toBe(a.descent!.levelS)
    expect(b.descent!.drop).toBeLessThan(a.descent!.drop)
  })

  it('keeps the entrance, chamber and first gallery while cutting a deterministic, traversable descent', () => {
    const { data, cavern, sampler } = site(748, 95)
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
    expect(deepFloor).toBeGreaterThan(WAVE_MAX_AMPLITUDE + 2)

    carveCavern(data, extended)
    const roofSample = new Float32Array(1)
    for (let s = cavern.length; s <= extended.length; s++) {
      const floor = floorAt(extended, s)
      const t = centreline(extended, s)
      const distance = Math.hypot(1, t - centreline(extended, s - 1))
      expect(Math.abs(floor - floorAt(extended, s - 1)) / distance).toBeLessThan(MAX_BURROW_ENTRY_GRADE)
      expect(sampler.heightAt(s, t)).toBeCloseTo(floor, 1)

      const y = floor + CLEAR_LANE_TOP
      expect(rockField(extended, s, t, y, 95, { value: 0, skin: 0 }).value).toBeLessThan(0)
      rockFieldColumn(extended, s, t, y, 1, 1, 95, roofSample, 0, 1)
      expect(roofSample[0]).toBeLessThan(0)
    }
    expect(sampler.heightAt(endS, endT)).toBeCloseTo(deepFloor, 1)

    const egg = grottoEasterEggPlacement(extended)!
    expect(egg).toBeTruthy()
    expect(egg.y).toBe(deepFloor)
    expect(Math.hypot(egg.s - endS, egg.t - endT) - egg.footprintRadius).toBeGreaterThan(TURN_ROOM_RADIUS)

    // Volume mesh, sky-access grid, and minimap cutaway plan all include the rear descent and deep pocket.
    const vol = buildCavernVolume(data, extended, 1)
    expect(vol.rock.indices.length).toBeGreaterThan(0)
    const grid = buildAccessGrid(data, extended)
    expect(grid.s0 + grid.ns).toBeGreaterThanOrEqual(endS)
    const plan = planCutaway(extended, data.size, 160)
    expect(plan.channels.length).toBe(1 + extended.branches!.length)
  })

  it('upgrades eligible deep-cover descents into tall cathedral grottoes with rich crystal finds', () => {
    let cathedral: { data: ReturnType<typeof generateTerrain>; cavern: CavernPlacement } | null = null
    for (let seed = 700; seed < 760; seed++) {
      const { data, cavern, sampler } = site(seed, 125)
      const extended = extendCavernDescent(data, sampler, cavern, [])
      if (extended.descent?.cathedral) {
        carveCavern(data, extended)
        cathedral = { data, cavern: extended }
        break
      }
    }
    expect(cathedral).not.toBeNull()
    const { data, cavern } = cathedral!
    const pocket = cavern.branches!.at(-1)!
    expect(pocket.pocketHeight).toBeGreaterThanOrEqual(19)
    expect(pocket.pocketHeight).toBeLessThanOrEqual(22)
    const egg = grottoEasterEggPlacement(cavern)!
    expect(egg.motif).toBe('prismatic-geode')
    expect(egg.maxHeight).toBeGreaterThan(5)
    const vol = buildCavernVolume(data, cavern, 1)
    const finds = planCaveFinds(data, cavern, vol)
    expect(finds.length).toBeGreaterThanOrEqual(3)
    expect(finds.length).toBeLessThanOrEqual(FINDS_PER_CAVE.grandCathedral)
  })

  it('retains the original cave when the extension would cross a road, lose cover or flood', () => {
    const { data, cavern, sampler } = site(748, 95)
    data.roadDist.fill(0)
    expect(extendCavernDescent(data, sampler, cavern, [])).toBe(cavern)
    data.roadDist.fill(64)
    data.heights.fill(cavern.y)
    expect(extendCavernDescent(data, sampler, cavern, [])).toBe(cavern)
    data.heights.fill(95)
    const lowCave = { ...cavern, y: WAVE_MAX_AMPLITUDE + 2 }
    expect(extendCavernDescent(data, sampler, lowCave, [])).toBe(lowCave)
  })

  it('raises the default cave light minimum slightly while keeping caves darker than open night', () => {
    expect(caveMinimum.def.default).toBe(0.02)
    expect(openGroundTarget(nightGroundMinimum.def.default, caveMinimum.def.default)).toBeGreaterThanOrEqual(caveMinimum.def.default)
  })
})
