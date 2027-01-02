import { afterEach, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { params } from '../../shared/params'
import { qualityLevel, qualityProfile } from '../../src/core/quality'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings, KIND_ALPINE } from '../../src/world/terrain/settings'
import { apronGeometry, Volcanics } from '../../src/world/terrain/volcanics'
import { buildBedTexture, createWaterSurface } from '../../src/world/water/surface'
import { hasCoast, ShorelineTile, waterShoreFoamTile } from '../../src/world/water/shorelineFoam'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'
import { sharedTerrain } from '../world/sharedTerrain'

function bed(height: (x: number, z: number) => number) {
  const heights = new Float32Array(33 * 33)
  for (let i = 0; i < heights.length; i++) heights[i] = height((i % 33 - 16) * 4, (Math.floor(i / 33) - 16) * 4)
  return buildBedTexture({ heights, resolution: 33, size: 128 }, 0)
}
const deep = bed(() => -8)

describe('local breaking foam', () => {
  it('measures across a sloping shore in metres, including a change of water level', () => {
    const tile = new ShorelineTile(), slope = bed((x, z) => (x + z) / 4)
    tile.recenter(0, 0, .5, slope)
    for (let i = 124; i < 141; i++) {
      const normalDistance = (2 - (i - 128) / 4 - .25) / Math.SQRT2
      expect(tile.distance[128 * 256 + i]).toBeCloseTo(normalDistance, 4)
    }
  })

  it('uses only geometry cut by water and shields the lee side of a piling', () => {
    const scene = new T.Scene(), tile = new ShorelineTile()
    const pier = new T.Mesh(new T.BoxGeometry(2, 4, 2))
    pier.name = 'space-base-harbour-0-solid-lod0'
    scene.add(pier)
    tile.recenter(0, 0, 0, deep, scene)
    expect(tile.distance[128 * 256 + 128]).toBeCloseTo(-.875, 5)
    expect(tile.distance[128 * 256 + 132]).toBeCloseTo(.125, 5)
    for (let i = 0; i < 60; i++) tile.step(i / 60, 1, 0)
    expect(tile.density(123, 128)).toBeGreaterThan(tile.density(132, 128))
    expect(tile.density(128, 128)).toBe(0)
    pier.position.y = 4
    scene.updateMatrixWorld()
    tile.recenter(0, 0, 0, deep, scene)
    expect(tile.distance[128 * 256 + 128]).toBeGreaterThan(2)
  })

  it('keeps wakes in world space through a wrapped crossing and clears new strips', () => {
    const tile = new ShorelineTile()
    tile.recenter(62, 0, 0, deep)
    tile.wake(63.125, .125, 1)
    tile.wake(31.125, .125, 1)
    tile.recenter(-62, 2, 0, deep)
    expect(tile.density(116, 120)).toBe(1)
    expect(tile.density(244, 120)).toBe(0)
    tile.recenter(0, 52, 0, deep)
    expect(tile.density(116, 120)).toBe(0)
  })

  it('advects then dissipates a hull wake without non-finite values or runaway gain', () => {
    const tile = new ShorelineTile()
    tile.recenter(0, 0, 0, deep)
    tile.wake(.125, .125, 1)
    tile.wake(NaN, 0, 1)
    for (let i = 0; i < 60; i++) tile.step(i / 60, 1, 0)
    expect(tile.density(130, 128)).toBeGreaterThan(tile.density(126, 128))
    for (let i = 60; i < 540; i++) tile.step(i / 60, 1, 0)
    let peak = 0
    for (let i = 0; i < 65536; i++) peak = Math.max(peak, Math.abs(tile.density(i % 256, i >> 8)))
    expect(peak).toBeLessThan(.01)
  })

  it('produces the same history at 30 and 60 fps and ignores repeated renders', () => {
    const a = new ShorelineTile(), b = new ShorelineTile(), scene = new T.Scene()
    const beach = bed(x => x / 5)
    for (let i = 0; i <= 60; i++) {
      a.update(0, 0, 0, i / 60, beach, scene)
      if (i % 2 === 0) b.update(0, 0, 0, i / 60, beach, scene)
    }
    expect(a.update(0, 0, 0, 1, beach, scene)).toBe(false)
    expect(a.density(126, 128)).toBeGreaterThan(0)
    expect(a.pixels.every((v, i) => v === b.pixels[i])).toBe(true)
  })

  it('keeps a draining wet mark fixed to the bank without making foam on land', () => {
    const tile = new ShorelineTile(), scene = new T.Scene(), beach = bed(x => x / 5)
    const sample = (i: number) => tile.pixels[2 * (128 * 256 + i)]
    tile.update(0, 0, 0, 0, beach, scene, 1)
    const peak = sample(140)
    expect(peak).toBeGreaterThan(0)
    expect(tile.density(140, 128)).toBe(0)
    expect(sample(128)).toBe(0)
    expect(sample(129)).toBe(0)
    expect(sample(180)).toBe(0)
    tile.update(2, 0, 0, 1 / 60, beach, scene)
    expect(sample(132)).toBeGreaterThan(0)
    expect(sample(132)).toBeLessThan(peak)
    for (let i = 2; i <= 120; i += 3) tile.update(2, 0, 0, i / 60, beach, scene)
    expect(sample(132)).toBeLessThan(peak / 2)
    tile.update(2, 0, 0, 5, beach, scene)
    expect(sample(132)).toBe(0)
  })

  it('skips dry worlds, inland lakes and landlocked Alpine', () => {
    const settings = currentTerrainSettings()
    expect(hasCoast({ ...settings, dry: 1 })).toBe(false)
    expect(hasCoast({ ...settings, landlocked: 1 })).toBe(false)
    expect(hasCoast({ ...settings, kind: KIND_ALPINE, alpineRevision: 2 })).toBe(false)
    expect(hasCoast({ ...settings, dry: 0, landlocked: 0, kind: KIND_ALPINE, alpineRevision: 1 })).toBe(true)
    expect(waterShoreFoamTile.def.default).toBe(1)
  })
})

const saved = params.snapshot('all')
afterEach(() => { params.applySnapshot(saved); snapSeaLevel() })

it('warms the Rift sea shader used by the first frame after a quality change (#1130)', () => {
  applyPlanet('ares', 102488)
  snapSeaLevel()
  params.set(qualityProfile.def.id, 2)
  params.set(qualityLevel.def.id, 3)
  const scene = new T.Scene()
  const water = new Volcanics(scene, new HeightSampler(sharedTerrain(102488, currentTerrainSettings())))
  try {
    water.renderUpdate(0)
    for (const level of [2, 3]) {
      params.set(qualityLevel.def.id, level)
      // Manual quality draws under cover without running renderUpdate.
      Array.from(water.precompileQualityMeshes())
      water.prepareWorldDraw()
      const ring = scene.getObjectByName('liquid-clipmap-7') as T.Mesh<T.BufferGeometry, T.Material>
      expect(ring.visible).toBe(true)
      const key = ring.material.customProgramCacheKey(), version = ring.material.version
      water.renderUpdate(0)
      water.prepareWorldDraw()
      expect(ring.material.customProgramCacheKey()).toBe(key)
      expect(ring.material.version).toBe(version)
    }
  } finally { water.dispose() }
})

it('adds one sample only while the desktop tier is above Medium', () => {
  params.set(qualityProfile.def.id, 2)
  params.set(qualityLevel.def.id, 2)
  const sea = createWaterSurface('sea')
  const geo = apronGeometry({ size: 200, heightAt: () => -20 } as never, 100)
  const mesh = new T.Mesh(geo, sea.material)
  const bindings = (level: number) => {
    params.set(qualityLevel.def.id, level)
    sea.update(0)
    const { fragment } = buildStages(mesh, T.WGSLNodeBuilder)
    return (fragment.match(/:\s*texture_/g) ?? []).length
  }
  const medium = bindings(2)
  expect(bindings(3)).toBe(medium + 1)
  expect(bindings(1)).toBe(medium)
  geo.dispose()
  sea.material.dispose()
})

it('builds above-water detail within stage limits in both WGSL precisions and GLSL', () => {
  params.set(qualityProfile.def.id, 2)
  params.set(qualityLevel.def.id, 3)
  const geo = apronGeometry({ size: 200, heightAt: () => -20 } as never, 100)
  for (const kind of ['f32', 'f16', 'glsl'] as const) {
    const sea = createWaterSurface('sea')
    const { vertex, fragment } = buildStages(new T.Mesh(geo, sea.material),
      kind === 'glsl' ? T.GLSLNodeBuilder : T.WGSLNodeBuilder, [], kind === 'f16' ? ['shader-f16'] : [])
    expect(shaderScopeErrors(vertex, fragment, kind === 'glsl' ? 'glsl' : 'wgsl')).toEqual([])
    if (kind !== 'glsl') {
      for (const stage of [vertex, fragment]) {
        const uniforms = (stage.match(/var<uniform>/g) ?? []).length
        const samplers = (stage.match(/:\s*sampler/g) ?? []).length
        const textures = (stage.match(/:\s*texture_/g) ?? []).length
        expect(uniforms).toBeLessThanOrEqual(12)
        expect(Math.max(samplers, textures)).toBeLessThanOrEqual(16)
        console.log(kind, stage === vertex ? 'VS' : 'FS', stage.length, { uniforms, samplers, textures })
      }
    }
    sea.material.dispose()
  }
  geo.dispose()
})
