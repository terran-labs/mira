import { afterEach, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { FLORA } from '../../src/world/terrain/flora'
import { MAX_COVER_ROWS, MAX_PLANT_HEIGHT, layerShapes, plantTop, zoneCoverField, zoneCoverShare, zoneTundraShare } from '../../src/world/terrain/groundcover'
import { ZONE_BANDS, zoneOf, zoneTop } from '../../src/world/terrain/elevationZones'
import { sierraPlaytestURL } from '../../src/dev/theLab/alpine/entry'
import { applyWorldLink } from '../../src/world/planets'
import { generateTerrain } from '../../src/world/terrain/generate'
import { alpineRevision, currentTerrainSettings } from '../../src/world/terrain/settings'
import { HeightSampler } from '../../src/world/terrain/sampler'

// #762: ferns, low shrubs and litter belong to the glacial Alpine lake only. Every other world
// keeps exactly the cover it had, and nothing here may stand taller than the cover's cap.
describe('Sierra undergrowth', () => {
  it('grows only on the glacial Alpine lake', () => {
    for (const [look, flora] of Object.entries(FLORA)) {
      const layers = flora.layers(100, false)
      expect(layers.some((spec) => spec.undergrowth || spec.forestFloor === 'under' || spec.forestFloor === 'litter'), `look ${look}`).toBe(false)
    }
    const glacial = FLORA[2].layers(510, true).filter((spec) => spec.undergrowth)
    expect(glacial.map((spec) => spec.forestFloor).sort()).toEqual(['bankSward', 'edge', 'litter', 'sward', 'under'])
  })

  it('fits every world\'s cover in one merged draw', () => {
    // A world with more shapes than one merged draw holds builds no ground cover at all on WebGPU.
    for (const [look, flora] of Object.entries(FLORA)) for (const shore of [false, true]) {
      const shapes = flora.layers(510, shore).filter((spec) => !spec.motes)
        .reduce((n, spec) => n + layerShapes(spec).reduce((m, shape) => m + (shape.far ? 2 : 1), 0), 0)
      expect(shapes, `look ${look}${shore ? ' lake' : ''}`).toBeLessThanOrEqual(MAX_COVER_ROWS >> 1)
    }
  })

  it('keeps every undergrowth and meadow shape under the plant height cap', () => {
    for (const spec of FLORA[2].layers(510, true).filter((s) => s.undergrowth || s.shade)) {
      for (const shape of layerShapes(spec)) {
        const top = plantTop(shape.geometry)
        expect(top).toBeGreaterThan(0)
        // Layer.plantCell presses every plant under the cap; the shape itself must start below it.
        expect(top).toBeLessThanOrEqual(MAX_PLANT_HEIGHT)
        if (shape.far) expect(shape.far.getAttribute('position').count).toBeLessThan(shape.geometry.getAttribute('position').count)
      }
    }
  })
})

describe('Alpine lake cover by height zone', () => {
  const previous = params.snapshot('world')
  afterEach(() => params.applySnapshot(previous, 'preset'))

  it('turns to tundra turf above the meadow and stops under snow', () => {
    const at = (e: number) => zoneTundraShare({ point: zoneOf(e) })
    expect(at((ZONE_BANDS.montane + ZONE_BANDS.subalpine) / 2)).toBe(0)
    expect(at(ZONE_BANDS.treeLimit * 0.93)).toBe(1)
    expect(at(ZONE_BANDS.snow + 0.05)).toBe(0)
  })

  it('is full low down, thins through the subalpine and stops on the rock band and snow', () => {
    const at = (e: number) => zoneCoverShare({ point: zoneOf(e), shelter: 0.3 })
    expect(at(ZONE_BANDS.montane * 0.5)).toBe(1)
    expect(at((ZONE_BANDS.montane + ZONE_BANDS.subalpine) / 2)).toBe(1)
    const low = at(ZONE_BANDS.subalpine + 0.001), high = at(ZONE_BANDS.treeLimit * 0.86 - 0.001)
    expect(low).toBeGreaterThan(high)
    expect(high).toBeGreaterThan(0)
    expect(at((ZONE_BANDS.treeLimit + ZONE_BANDS.snow) / 2)).toBe(0)
    expect(at(ZONE_BANDS.snow + 0.05)).toBe(0)
  })

  it.each([1, 373048] as const)('grows nothing on the rock band of revised seed %i and everything in its valley', (seed) => {
    const link = sierraPlaytestURL(new URL('https://example.test/lab.html'), seed)
    applyWorldLink(link.searchParams.get('world')!)
    const settings = currentTerrainSettings()
    if (alpineRevision(settings) < 1) return
    const data = generateTerrain(seed, settings)
    const sampler = new HeightSampler(data)
    const field = zoneCoverField(data, (x, z) => sampler.heightAt(x, z))
    const top = zoneTop(data)
    let rock = 0, valley = 0
    for (let z = -data.size / 2; z < data.size / 2; z += 37) for (let x = -data.size / 2; x < data.size / 2; x += 37) {
      const y = sampler.heightAt(x, z)
      // Clear of every band edge's aspect, shelter and noise allowance.
      if (y / top > ZONE_BANDS.treeLimit + 0.12 && y / top < ZONE_BANDS.snow + 0.3) { expect(field(x, z)).toBe(0); rock++ }
      if (y > 2 && y / top < ZONE_BANDS.subalpine - 0.15) { expect(field(x, z)).toBe(1); valley++ }
    }
    expect(rock).toBeGreaterThan(0)
    expect(valley).toBeGreaterThan(0)
  }, 60000)
})
