import { describe, expect, it } from 'vitest'
import { ALPINE_PLAYABLE_ENTRIES } from '../../src/dev/theLab/alpine/entry'
import { settingsForRecipe } from '../../src/world/planetMap'
import { PLANETS } from '../../src/world/planets'
import { alpineLakesideApproach } from '../../src/world/terrain/alpineLakeside'
import { ALPINE_VALLEY_SEED, ALPINE_VALLEY_START, sampleAlpineAscentRoute } from '../../src/world/terrain/alpineValley'
import { computeLayout, type TerrainData } from '../../src/world/terrain/generate'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import { distanceToPolylineCapped } from '../../src/world/terrain/raster'
import { MAX_GRADE, PAD_SURFACE_RADIUS, ROAD_FLAT_HALF, ROAD_WIDTH } from '../../src/world/terrain/roadConstants'
import type { Road } from '../../src/world/terrain/roads'
import { defaultTerrainSettings, KIND_ALPINE } from '../../src/world/terrain/settings'
import { sharedTerrain } from './sharedTerrain'

function valley() {
  const size = 512, cell = 2, resolution = size / cell + 1
  const lake = { x: 253, z: 32, radius: 18, surface: 9.75 }
  const stock = [
    ALPINE_VALLEY_START, { x: 166, z: 65 }, { x: 145, z: 42 }, { x: 170, z: 28 },
    { x: 192, z: 14 }, { x: 204, z: 6 }, { x: 212, z: 0 }, { x: 221, z: -7 },
  ].map(p => ({ ...p, y: 10 }))
  const road: Road = { kind: 'plain', width: ROAD_WIDTH, closed: false, fords: [], points: stock }
  const heights = new Float32Array(resolution ** 2).fill(10)
  const roadDist = new Float32Array(heights.length)
  for (let row = 0; row < resolution; row++) for (let col = 0; col < resolution; col++) {
    const x = col * cell - size / 2, z = row * cell - size / 2
    const i = row * resolution + col
    if (Math.hypot(x - lake.x, z - lake.z) < lake.radius) heights[i] = lake.surface - 2
    roadDist[i] = distanceToPolylineCapped(stock, false, x, z, 32)
  }
  const seed = ALPINE_VALLEY_SEED
  const settings = { ...defaultTerrainSettings(), alpineAscent: 1, kind: KIND_ALPINE, dry: 0 }
  const layout = { ...computeLayout(seed, settings, size), spawns: [] }
  const data: TerrainData = {
    size, cell, resolution, heights, roadDist, seed, settings, layout,
    lava: { lake: null, rivers: [], pools: [lake] }, roads: [road],
    volcanic: new Float32Array(heights.length), vents: [], trees: new Float32Array(0), timings: {},
  }
  return { data, road, lake }
}

describe('Alpine lakeside approach', () => {
  it('joins a visible dry lake approach without carving the old road strip or lake', () => {
    const { data, road, lake } = valley()
    const before = data.heights.slice(), originalDist = data.roadDist.slice()
    const route = alpineLakesideApproach(data, road.points, lake)
    expect(route?.[0]).toMatchObject(ALPINE_VALLEY_START)
    expect(route?.at(-1)).toEqual(road.points.at(-1))
    expect(data.roads[0]).toBe(road)
    expect(data.roads).toHaveLength(2)
    const connector = data.roads[1].points
    for (let i = 1; i < connector.length; i++) {
      const a = connector[i - 1], b = connector[i]
      const run = Math.hypot(a.x - b.x, a.z - b.z)
      expect(Math.abs(a.y - b.y) / run).toBeLessThanOrEqual(MAX_GRADE + 0.001)
    }
    const touchedProtectedGround = data.heights.some((height, i) => {
      if (height === before[i]) return false
      const x = i % data.resolution * data.cell - data.size * 0.5
      const z = Math.floor(i / data.resolution) * data.cell - data.size * 0.5
      const onPad = Math.hypot(x - ALPINE_VALLEY_START.x, z - ALPINE_VALLEY_START.z) <= PAD_SURFACE_RADIUS
      return onPad || originalDist[i] <= ROAD_FLAT_HALF || before[i] < lake.surface
    })
    expect(touchedProtectedGround).toBe(false)
  })

  it.each([0, 1, 2])('keeps relief %i dry and offers it only if the departure faces the lake', relief => {
    const alpine = PLANETS.find(planet => planet.id === 'alpine')!
    const data = sharedTerrain(ALPINE_VALLEY_SEED, { ...settingsForRecipe(alpine), alpineAscent: 1, alpineRelief: relief, treeCover: 0.7 })
    const ascent = data.alpineAscent!
    expect(ascent?.lake).toBeTruthy()
    const lake = ascent.lake!
    const [start, next] = ascent.route
    expect(start).toMatchObject(ALPINE_VALLEY_START)
    const forward = (next.x - start.x) * (lake.x - start.x) + (next.z - start.z) * (lake.z - start.z)
    const offered = ALPINE_PLAYABLE_ENTRIES.some(launch => launch.kind === 'ascent' && launch.seed === ALPINE_VALLEY_SEED)
    expect(Number.isFinite(forward)).toBe(true)
    if (forward <= 0) expect(offered, 'Departure faces away from the lake').toBe(false)
    for (const [index, point] of ascent.route.entries()) {
      if (ascent.stations[index] > 40) break
      expect(lavaSurfaceAt(data.lava, point.x, point.z, -Infinity)).toBeLessThan(point.y)
    }
    for (let metres = 0; metres <= 40; metres++) {
      const point = sampleAlpineAscentRoute(data, metres)!
      expect(lavaSurfaceAt(data.lava, point.x, point.z, 0), `dry access at ${metres} m`).toBeLessThan(point.y)
    }
  })

  it('leaves the original pilot alone when the ascent is off', () => {
    const { data, road, lake } = valley()
    data.settings.alpineAscent = 0
    const before = data.heights.slice()
    expect(alpineLakesideApproach(data, road.points, lake)).toBeUndefined()
    expect(data.heights).toEqual(before)
    expect(data.roads).toEqual([road])
  })
})
