import { expect, it } from 'vitest'
import { alpineRoadLook, planetRouteStyles } from '../../shared/previewParams'
import { PLANETS } from '../../src/world/planets'
import { settingsForRecipe } from '../../src/world/planetMap'
import { generateTerrain } from '../../src/world/terrain/generate'
import { RoadField } from '../../src/world/terrain/material'
import { rasterCauseway } from '../../src/world/terrain/routeSurface'
import type { Road } from '../../src/world/terrain/roads'

const alpine = settingsForRecipe(PLANETS.find(p => p.id === 'alpine')!)

it('loads the classic Alpine network when a saved world omits the preview setting', () => {
  expect([alpineRoadLook.def.default, planetRouteStyles.def.default]).toEqual([1, 1])
  const old = { ...alpine }
  Reflect.deleteProperty(old, 'planetRouteStyles')
  const before = generateTerrain(4, old)
  const after = generateTerrain(4, { ...alpine, planetRouteStyles: 0 })
  expect(after.roads).toEqual(before.roads)
  expect(Buffer.from(after.heights.buffer).equals(Buffer.from(before.heights.buffer))).toBe(true)
})

it.each([0, 1])('connects the plinth to the Alpine roads with mountain setting %i', massifStyle => {
  const data = generateTerrain(4, { ...alpine, massifStyle, planetRouteStyles: 1 })
  for (const kind of ['volcano', 'rim']) expect(data.roads.find(r => r.kind === kind)?.surface).toBe('granite')
  const road = data.roads.find(r => r.surface === 'causeway')!
  const start = road.points[0], end = road.points.at(-1)!
  expect(data.roads.some(r => r.surface === 'granite' && r.points.some(p => p.x === start.x && p.z === start.z))).toBe(true)
  expect(road.points.every(p => Number.isFinite(p.x + p.y + p.z))).toBe(true)
  expect(Math.hypot(end.x - data.monument!.x, end.z - data.monument!.z)).toBeLessThan(0.001)
})

it('blends crossing routes independently of raster order', () => {
  const path = (x: number, z: number, surface: Road['surface']): Road => ({
    surface, kind: 'plain', width: 11, closed: false, fords: [],
    points: [{ x: -x, y: 0, z: -z }, { x, y: 0, z }],
  })
  const roads = [path(30, 0, 'granite'), path(0, 30, 'causeway')]
  const field = new Uint8Array(65 ** 2), reversed = field.slice()
  rasterCauseway(roads, 64, 65, field)
  rasterCauseway(roads.reverse(), 64, 65, reversed)
  expect(field).toEqual(reversed)
  const sample = (x: number, z: number) => field[(32 + z) * 65 + 32 + x]
  expect(sample(20, 0)).toBe(0)
  expect(sample(0, 0)).toBeGreaterThan(sample(2, 0))
  expect(sample(0, 0)).toBeLessThan(sample(0, 2))
  expect(sample(0, 20)).toBe(255)
})

it('keeps world-space causeways fixed while the high-resolution road window scrolls and wraps', () => {
  const field = new RoadField()
  const n = 256, size = 512
  const expected = new Uint8Array(n * n)
  const actual = new Uint8Array(n * n)
  const width = field.texture.image.width
  const checkMap = () => {
    for (let z = 0; z < n; z++) for (let x = 0; x < n; x++) {
      actual[z * n + x] = field.data[4 * (z * width + x) + 3]
    }
    expect(Buffer.from(actual).equals(Buffer.from(expected))).toBe(true)
  }
  const road: Road = { surface: 'causeway', kind: 'plain', width: 11, closed: false, fords: [],
    points: [{ x: -size / 2, y: 0, z: -size / 2 }, { x: size / 2, y: 0, z: size / 2 }] }
  try {
    field.setRoads([road], size)
    rasterCauseway([road], size, n, expected)
    expect(expected[0]).toBeGreaterThan(0)
    expect(expected.at(-1)).toBeGreaterThan(0)
    for (const [x, z] of [[0, 0], [12, -13], [-27, 48], [140, 140], [-350, -350]]) {
      field.update(x, z)
      checkMap()
    }
    const newRoad = { ...road, points: road.points.map(p => ({ ...p, x: -p.x })) }
    field.setRoads([newRoad], size)
    field.update(12, -13)
    rasterCauseway([newRoad], size, n, expected)
    checkMap()
    field.setRoads([], size)
    expected.fill(0)
    checkMap()
  } finally {
    field.dispose()
  }
})
