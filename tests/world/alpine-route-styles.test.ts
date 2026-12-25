import { expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { alpineRoadLook, planetRouteStyles } from '../../shared/previewParams'
import { presetCell, qualityLevel, qualityProfile } from '../../src/core/quality'
import { PLANETS } from '../../src/world/planets'
import { settingsForRecipe } from '../../src/world/planetMap'
import { generateTerrain } from '../../src/world/terrain/generate'
import { RoadField, createTerrainMaterial } from '../../src/world/terrain/material'
import { rasterCauseway } from '../../src/world/terrain/routeSurface'
import type { Road } from '../../src/world/terrain/roads'
import { buildStages, validateShaderMesh } from '../lib/shaderScope'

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

// The surfaces only. The monument's road is planned over the ground (#1009): it leaves whichever
// road reaches the site and may be refused, in which case the monument stands without one.
// Where it goes and how it meets the road it leaves is monument-road-slot-1009.test.ts and
// tests/vehicles2/monument-road-drive-1009.test.ts.
it.each([0, 1])('surfaces the summit road and the monument\'s road with mountain setting %i', massifStyle => {
  const data = generateTerrain(4, { ...alpine, massifStyle, planetRouteStyles: 1 })
  // The climb, and the summit spur where one is laid (the summit road may stop below it).
  const summitRoads = data.roads.filter(r => r.kind === 'volcano' || r.kind === 'rim')
  expect(summitRoads.some(r => r.kind === 'volcano')).toBe(true)
  for (const road of summitRoads) expect(road.surface).toBe('granite')
  const laid = data.monumentRoad && data.monumentRoad.road >= 0 ? data.roads[data.monumentRoad.road] : undefined
  expect(data.roads.filter(r => r.surface === 'causeway')).toEqual(laid ? [laid] : [])
  if (laid) expect(laid.points.every(p => Number.isFinite(p.x + p.y + p.z))).toBe(true)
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

it('trims Alpine terrain WGSL and SSS on mobile Minimal..High while preserving desktop & decking looks (#445, #151)', () => {
  const prevProfile = qualityProfile.value
  const prevLevel = qualityLevel.value
  const prevRoadLook = alpineRoadLook.value
  const geo = new THREE.PlaneGeometry(4, 4)
  const n = geo.attributes.position.count
  geo.setAttribute('volcanic', new THREE.BufferAttribute(new Float32Array(n), 1))
  geo.setAttribute('road', new THREE.BufferAttribute(new Float32Array(n).fill(64), 1))
  geo.setAttribute('cavity', new THREE.BufferAttribute(new Float32Array(n), 1))
  const compile = (prof: number, lvl: number, roadLk: number) => {
    params.set(qualityProfile.def.id, prof)
    params.set(qualityLevel.def.id, lvl)
    params.set(alpineRoadLook.def.id, roadLk)
    const tm = createTerrainMaterial()
    try {
      tm.setLook(2, false, false, 120)
      const mesh = new THREE.Mesh(geo, tm.material)
      const errs = validateShaderMesh(mesh)
      const { fragment } = buildStages(mesh, THREE.WGSLNodeBuilder)
      const loops = (fragment.match(/\bfor\s*\(|\bloop\b/g) ?? []).length
      return { bytes: fragment.length, errs, key: tm.material.customProgramCacheKey(), loops }
    } finally {
      tm.dispose()
    }
  }
  try {
    const mobileHigh = compile(1, 3, 1)
    const mobileMed = compile(1, 2, 1)
    const mobileCine = compile(1, 4, 1)
    const desktopHigh = compile(2, 3, 1)
    const desktopDecking = compile(2, 3, 3)

    for (const r of [mobileHigh, mobileMed, mobileCine, desktopHigh, desktopDecking]) {
      expect(r.errs).toEqual([])
    }
    // The same shader has the same key, so a quality change does not build it twice; another shader has another key.
    expect(mobileHigh.key).toBe(mobileMed.key)
    expect(mobileHigh.loops).toBe(0)
    expect(mobileHigh.bytes).toBe(mobileMed.bytes)
    expect(mobileHigh.bytes).toBeLessThan(desktopHigh.bytes)
    expect(desktopHigh.bytes).toBeLessThan(desktopDecking.bytes)
    expect(mobileCine.key).not.toBe(mobileHigh.key)
    expect(desktopHigh.key).not.toBe(mobileHigh.key)
    expect(desktopDecking.key).not.toBe(desktopHigh.key)
    expect(desktopHigh.loops).toBeGreaterThan(0)

    expect([0, 1, 2, 3, 4, 5].map(l => presetCell('cover.flowers', l as 0 | 1 | 2 | 3 | 4 | 5, 'mobile')))
      .toEqual([0, 0.25, 0.45, 0.6, 0.85, 1])
  } finally {
    geo.dispose()
    params.set(qualityProfile.def.id, prevProfile)
    params.set(qualityLevel.def.id, prevLevel)
    params.set(alpineRoadLook.def.id, prevRoadLook)
  }
})

// The ordinary Alpine recipe omits the extra rock and snow nodes used by the two Lab entries.
it('builds the sculpted Alpine landscape shaders for mobile and desktop on WebGPU and WebGL', () => {
  const profile = qualityProfile.value, level = qualityLevel.value
  const geo = new THREE.PlaneGeometry(4, 4)
  const count = geo.attributes.position.count
  for (const name of ['volcanic', 'road', 'cavity']) {
    geo.setAttribute(name, new THREE.BufferAttribute(new Float32Array(count).fill(name === 'road' ? 64 : 0), 1))
  }
  try {
    for (const [device, quality, surveyed] of [[1, 1, false], [2, 4, true]] as const) {
      params.set(qualityProfile.def.id, device)
      params.set(qualityLevel.def.id, quality)
      const look = createTerrainMaterial()
      try {
        look.setLook(alpine.look, false, false, 120, surveyed, true)
        expect(validateShaderMesh(new THREE.Mesh(geo, look.material))).toEqual([])
      } finally { look.dispose() }
    }
  } finally {
    geo.dispose()
    params.set(qualityProfile.def.id, profile)
    params.set(qualityLevel.def.id, level)
  }
})
