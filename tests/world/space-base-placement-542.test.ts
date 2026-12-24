import { expect, it } from 'vitest'
import { ARCH_PALETTES, BASE_ARCHETYPE_IDS, type SpaceBasePlan } from '../../src/world/architecture/grammar'
import { districtFootprintClear, planDistrictSite } from '../../src/world/architecture/siteFootprint'
import { applySiteGrade, planSiteGrade } from '../../src/world/architecture/siteGrading'
import { HeightSampler } from '../../src/world/terrain/sampler'
import type { TerrainData } from '../../src/world/terrain/generate'

const core: SpaceBasePlan = {
  archetype: BASE_ARCHETYPE_IDS[0],
  title: 'District fixture',
  subtitle: '',
  footprintRadius: 20,
  palette: ARCH_PALETTES.utopian,
  seed: 1,
  scaleVehiclePose: { x: 0, y: 0, z: 0, yaw: 0 },
  primitives: [],
}

const remoteRoad: SpaceBasePlan = {
  ...core,
  footprintRadius: 80,
  primitives: [{
    kind: 'overpass', points: [[50, 10, -20], [50, 10, 20]],
    halfWidth: 6, thickness: 1, underClearance: 5,
  }],
}

it('protects the occupied road edge without reserving the vacant centre of the footprint', () => {
  expect(districtFootprintClear(remoteRoad, 0, x => x > 25)).toBe(true)
  expect(districtFootprintClear(remoteRoad, 0, x => x < 55)).toBe(false)
})

it('refuses a fitted road intersecting wrapped terrain without applying grading', () => {
  const resolution = 129
  const size = 128
  const cell = 1
  const heights = new Float32Array(resolution ** 2)
  for (let z = 0; z < resolution; z++) {
    for (let x = 0; x < resolution; x++) {
      if (x >= 36 && x <= 46) heights[z * resolution + x] = 12
    }
  }
  const data = { size, resolution, cell, heights } as TerrainData
  const sampler = new HeightSampler(data)
  const original = heights.slice()
  expect(planDistrictSite(sampler, core, () => remoteRoad, -25, 0, 0, 0, 5)).not.toBeNull()
  // x=55 + 50 wraps to -23 on this 128 m heightfield, inside the ridge.
  expect(planDistrictSite(sampler, core, () => remoteRoad, 55, 0, 0, 0, 5)).toBeNull()
  expect(planDistrictSite(sampler, remoteRoad, plan => plan, 55, 0, 0, 0, 5)).toBeNull()
  expect(heights).toEqual(original)
})

it('leaves the centre terrain intact when the plan requests no graded plinth', () => {
  const size = 64, cell = 1, resolution = size + 1
  const heights = new Float32Array(resolution ** 2).fill(3)
  const data = { size, cell, resolution, heights } as TerrainData
  const sampler = new HeightSampler(data)
  const grade = planSiteGrade(sampler, core, 0, 0, 8, 0, 0)
  expect(grade).not.toBeNull()
  if (!grade) return
  applySiteGrade(data, grade)
  expect(sampler.heightAt(0, 0)).toBe(3)
  expect(sampler.heightAt(12, 0)).toBe(3)
})
