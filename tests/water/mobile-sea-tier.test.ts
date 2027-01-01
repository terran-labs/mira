import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { float, uniform, vec3 } from 'three/tsl'
import { params } from '../../shared/params'
import { qualityProfile } from '../../src/core/quality'
import type { Game } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'
import { SPECIES } from '../../src/world/terrain/forest'
import { currentTerrainSettings, KIND_ALPINE } from '../../src/world/terrain/settings'
import { createLeadEdgeMaterial, createSeaIceMaterial } from '../../src/world/terrain/seaIce'
import { apronGeometry, createLeadWater } from '../../src/world/terrain/volcanics'
import { buildBedTexture, createWaterSurface } from '../../src/world/water/surface'
import { openWaterLight, submergedColour, submergedContrast, Underwater } from '../../src/world/water/underwater'
import { underwaterLook, waterTransmission } from '../../src/world/water/waterEffectsMath'
import { MOBILE_CAPILLARY_MAX_FOOTPRINT, mobileOceanSlope } from '../../src/world/water/capillary'
import { runShader, sumOf } from '../lib/shaderSum'
import { heightFog, weatherFog } from '../../src/world/weather/fog'
import { shaderScopeErrors } from '../lib/shaderScope'

afterEach(() => {
  params.set(qualityProfile.def.id, qualityProfile.def.default)
})

function buildWithFog(
  mesh: THREE.Mesh,
  Builder: typeof THREE.WGSLNodeBuilder | typeof THREE.GLSLNodeBuilder,
  f16: boolean,
): { vertex: string; fragment: string } {
  const renderer = new THREE.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = (name: string) => f16 && name === 'shader-f16'
  ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(), sky = new THREE.HemisphereLight()
  const haze = heightFog(uniform(new THREE.Color(0x6ea0cc)), uniform(0.0002))
  scene.fogNode = weatherFog(haze)
  const game = { scene, camera } as unknown as Game
  const terrain = { size: 2048, heightAt: () => -20, liquidKindAt: () => 'water' as const, liquidHeightAt: () => 0 } as unknown as Terrain
  const underwater = new Underwater(game, terrain)
  scene.add(mesh, sky)
  try {
    const b = new Builder(mesh, renderer) as unknown as {
      scene: THREE.Scene; camera: THREE.Camera; lightsNode: THREE.LightsNode; fogNode: unknown; build(): void; vertexShader: string; fragmentShader: string
    }
    b.scene = scene; b.camera = camera; b.lightsNode = new THREE.LightsNode().setLights([sky])
    b.fogNode = scene.fogNode
    b.build()
    return { vertex: b.vertexShader, fragment: b.fragmentShader }
  } finally {
    scene.remove(mesh)
    underwater.dispose()
  }
}

it('resolves mobile ocean facets near the eye and fades them before the distant branch skips them (#1584)', () => {
  const slope = (x: number, footprint: number, gain = 1) => runShader(() =>
    mobileOceanSlope(float(x), float(0), float(0), float(0), float(1 / footprint), float(gain)))
  const near = MOBILE_CAPILLARY_MAX_FOOTPRINT / 20
  expect(slope(0, near)).not.toEqual(slope(near, near))
  for (const x of [0, 1, 100]) {
    for (const value of [...slope(x, near, 0), ...slope(x, MOBILE_CAPILLARY_MAX_FOOTPRINT)]) expect(value).toBeCloseTo(0, 7)
  }
})

it('loses the bed and wave silhouette in the same directional light as open water (#1584)', () => {
  for (const depth of [5, 23, 50]) {
    const look = underwaterLook(depth)
    const far = float(waterTransmission(16 / look.extinction, look.extinction))
    for (const y of [-0.05, 0, 0.15]) {
      const tint = vec3(look.red, look.green, look.blue)
      const sky = tint.mul(openWaterLight(float(y), float(1), float(0.3)))
      const background = sumOf(sky)
      expect(background[1]).toBeGreaterThan(look.green)
      for (const incident of [vec3(0, 0, 0), vec3(1, 2, 3)]) {
        const colour = sumOf(submergedColour(incident, sky, far))
        colour.forEach((c, i) => expect(c).toBeCloseTo(background[i], 7))
        // The phone uses straight alpha over the already lit background.
        const [alpha] = sumOf(submergedContrast(far))
        sumOf(incident).forEach((c, i) => expect(c * alpha + background[i] * (1 - alpha)).toBeCloseTo(colour[i], 7))
        expect(sumOf(submergedColour(incident, sky, float(1)))).toEqual(sumOf(incident))
      }
    }
  }
})

describe('compile-time mobile water shader tier (#445, #151)', () => {
  it('activates for sea, river, and still on mobile profile, unifies sea+river WGSL/GLSL into one native pipeline, and stays smaller than the desktop shader', () => {
    const ground = { size: 200, heightAt: () => -20 }
    const geo = apronGeometry(ground, 100)
    const stillGeo = new THREE.PlaneGeometry(20, 20)
    stillGeo.rotateX(-Math.PI / 2)

    params.set(qualityProfile.def.id, 2)
    const desktopSea = createWaterSurface('sea')
    const desktopRiver = createWaterSurface('river')

    params.set(qualityProfile.def.id, 1)
    const mobileSea = createWaterSurface('sea')
    const mobileRiver = createWaterSurface('river')
    const mobileStill = createWaterSurface('still')

    const desktopMesh = new THREE.Mesh(geo, desktopSea.material)
    const mobileSeaMesh = new THREE.Mesh(geo, mobileSea.material)
    const mobileRiverMesh = new THREE.Mesh(geo, mobileRiver.material)
    const mobileStillMesh = new THREE.Mesh(stillGeo, mobileStill.material)

    try {
      // Desktop sea and river remain untouched on MeshStandardNodeMaterial.
      expect(desktopSea.material).toBeInstanceOf(THREE.MeshStandardNodeMaterial)
      expect(desktopRiver.material).toBeInstanceOf(THREE.MeshStandardNodeMaterial)

      // Mobile sea, river, and still all use the single-pass MeshBasicNodeMaterial tier.
      for (const surf of [mobileSea, mobileRiver, mobileStill]) {
        expect(surf.material).toBeInstanceOf(THREE.MeshBasicNodeMaterial)
        expect(surf.material.lights).toBe(false)
        expect(surf.material.transparent).toBe(true)
        expect(surf.material.depthWrite).toBe(false)
        expect(surf.material.forceSinglePass).toBe(true)
        expect(surf.material.toneMapped).toBe(true)
        expect(surf.material.positionNode).toBeTruthy()
        expect(surf.material.opacityNode).toBeTruthy()
      }
      // Distinct node-builder cache keys prevent Ocean bindings from aliasing onto Inland water (#c9c617c2e).
      expect(mobileSea.material.customProgramCacheKey()).toBe('water:sea:mobile')
      expect(mobileRiver.material.customProgramCacheKey()).toBe('water:river:mobile')
      expect(mobileStill.material.customProgramCacheKey()).toBe('water:still:mobile')
      expect(mobileSea.material.customProgramCacheKey()).not.toBe(mobileRiver.material.customProgramCacheKey())
      expect(mobileSea.material.customProgramCacheKey()).not.toBe(desktopSea.material.customProgramCacheKey())

      // Public WaterSurface API works cleanly (bed, colours, sun, null & CubeTexture env, wave update).
      const bed = buildBedTexture({ heights: new Float32Array(9), resolution: 3, size: 8 }, 0)
      const cube = new THREE.CubeTexture()
      for (const surf of [mobileSea, mobileRiver, mobileStill]) {
        surf.setColours(0x2fc4bd, 0x0a3562)
        surf.setBed(bed)
        surf.setIceLine(120)
        surf.setSun(new THREE.Vector3(0.4, 0.6, 0.5), new THREE.Color(1, 0.96, 0.9))
        surf.setEnvironment(cube)
        expect(surf.material.envMap).toBe(cube)
        surf.setEnvironment(null)
        expect(surf.material.envMap).toBeNull()
        surf.setWaveSource(() => ({ components: [{ kx: 0.08, kz: 0.04, amplitude: 0.4, phase: 0.2 }], shoalDepth: 6 }))
        surf.update(0)
        surf.setWaveSource(null)
        surf.update(0)
      }
      bed.texture.dispose()
      cube.dispose()

      // Validate WGSL (f16 + f32) and GLSL compilation WITH real Underwater + weatherFog scene fogNode.
      const desktopF16 = buildWithFog(desktopMesh, THREE.WGSLNodeBuilder, true)
      const mobileSeaF16 = buildWithFog(mobileSeaMesh, THREE.WGSLNodeBuilder, true)
      const mobileRiverF16 = buildWithFog(mobileRiverMesh, THREE.WGSLNodeBuilder, true)
      const mobileStillF16 = buildWithFog(mobileStillMesh, THREE.WGSLNodeBuilder, true)
      const mobileSeaF32 = buildWithFog(mobileSeaMesh, THREE.WGSLNodeBuilder, false)
      const mobileRiverF32 = buildWithFog(mobileRiverMesh, THREE.WGSLNodeBuilder, false)
      const mobileStillF32 = buildWithFog(mobileStillMesh, THREE.WGSLNodeBuilder, false)
      const mobileSeaGlsl = buildWithFog(mobileSeaMesh, THREE.GLSLNodeBuilder, false)
      const mobileRiverGlsl = buildWithFog(mobileRiverMesh, THREE.GLSLNodeBuilder, false)
      const mobileStillGlsl = buildWithFog(mobileStillMesh, THREE.GLSLNodeBuilder, false)

      expect(shaderScopeErrors(desktopF16.vertex, desktopF16.fragment, 'wgsl'), 'Desktop Sea WGSL f16').toEqual([])
      expect(shaderScopeErrors(mobileSeaF16.vertex, mobileSeaF16.fragment, 'wgsl'), 'Mobile Sea WGSL f16').toEqual([])
      expect(shaderScopeErrors(mobileRiverF16.vertex, mobileRiverF16.fragment, 'wgsl'), 'Mobile River WGSL f16').toEqual([])
      expect(shaderScopeErrors(mobileStillF16.vertex, mobileStillF16.fragment, 'wgsl'), 'Mobile Still WGSL f16').toEqual([])
      expect(shaderScopeErrors(mobileSeaF32.vertex, mobileSeaF32.fragment, 'wgsl'), 'Mobile Sea WGSL f32').toEqual([])
      expect(shaderScopeErrors(mobileRiverF32.vertex, mobileRiverF32.fragment, 'wgsl'), 'Mobile River WGSL f32').toEqual([])
      expect(shaderScopeErrors(mobileStillF32.vertex, mobileStillF32.fragment, 'wgsl'), 'Mobile Still WGSL f32').toEqual([])
      expect(shaderScopeErrors(mobileSeaGlsl.vertex, mobileSeaGlsl.fragment, 'glsl'), 'Mobile Sea GLSL').toEqual([])
      expect(shaderScopeErrors(mobileRiverGlsl.vertex, mobileRiverGlsl.fragment, 'glsl'), 'Mobile River GLSL').toEqual([])
      expect(shaderScopeErrors(mobileStillGlsl.vertex, mobileStillGlsl.fragment, 'glsl'), 'Mobile Still GLSL').toEqual([])

      // Mobile sea and river emit byte-for-byte identical vertex + fragment code so WebGPU compiles ONE native pipeline.
      expect(mobileSeaF16.vertex).toBe(mobileRiverF16.vertex)
      expect(mobileSeaF16.fragment).toBe(mobileRiverF16.fragment)
      // Never march the same column twice on the phone.
      expect(mobileSeaF16.fragment).not.toContain('underwaterShaftsF16')
      expect(mobileSeaF32.vertex).toBe(mobileRiverF32.vertex)
      expect(mobileSeaF32.fragment).toBe(mobileRiverF32.fragment)
      expect(mobileSeaGlsl.vertex).toBe(mobileRiverGlsl.vertex)
      expect(mobileSeaGlsl.fragment).toBe(mobileRiverGlsl.fragment)

      // The sizes are printed, not held to a number: the budget had to be raised for #785, and bytes do not say how long a phone compiles.
      console.log(
        `[mobile-water-tier] FS WGSL bytes (with Underwater+weatherFog): desktop-f16=${desktopF16.fragment.length} B, mobile-sea-f16=${mobileSeaF16.fragment.length} B, mobile-river-f16=${mobileRiverF16.fragment.length} B, mobile-still-f16=${mobileStillF16.fragment.length} B, mobile-sea-f32=${mobileSeaF32.fragment.length} B`,
      )
      for (const mobile of [mobileSeaF16, mobileRiverF16, mobileStillF16]) expect(mobile.fragment.length).toBeLessThan(desktopF16.fragment.length)
    } finally {
      geo.dispose()
      stillGeo.dispose()
      desktopSea.material.dispose()
      desktopRiver.material.dispose()
      mobileSea.material.dispose()
      mobileRiver.material.dispose()
      mobileStill.material.dispose()
    }
  }, 60_000)
})

it('keeps the phone shader for the water in a lead under the same 50 KB, with no river, surf or cave in it (#1019)', () => {
  params.set(qualityProfile.def.id, 1)
  const geo = apronGeometry({ size: 200, heightAt: () => -20 }, 100)
  const lead = createLeadWater()
  try {
    const f16 = buildWithFog(new THREE.Mesh(geo, lead.material), THREE.WGSLNodeBuilder, true)
    const f32 = buildWithFog(new THREE.Mesh(geo, lead.material), THREE.WGSLNodeBuilder, false)
    const glsl = buildWithFog(new THREE.Mesh(geo, lead.material), THREE.GLSLNodeBuilder, false)
    expect(shaderScopeErrors(f16.vertex, f16.fragment, 'wgsl'), 'Lead WGSL f16').toEqual([])
    expect(shaderScopeErrors(f32.vertex, f32.fragment, 'wgsl'), 'Lead WGSL f32').toEqual([])
    expect(shaderScopeErrors(glsl.vertex, glsl.fragment, 'glsl'), 'Lead GLSL').toEqual([])
    // The Glacial world compiles no other water, so all of this shader is time a phone spends loading it.
    expect(f16.fragment.length).toBeLessThanOrEqual(50_000)
    // The ragged edge's noise is written once and called, on both sides of the ice.
    expect(f16.fragment.match(/fn raggedOctave/g)).toHaveLength(1)
    // The way to the lead's edge is a loop over every lead near: worked out once, for the mask and for the ice seen under the water.
    for (const built of [f16, f32, glsl]) expect(built.fragment.match(/\bleadShape < /g)).toHaveLength(1)
  } finally {
    geo.dispose()
    lead.material.dispose()
  }
}, 60_000)

it('builds the ice of the rings and the plain ice apart (#1019)', () => {
  // The bug it holds off: each of the two materials carries its own clipmap flag. Under one key they stayed
  // apart only while their geometries differed; handed one build, the rings would be placed as a plain mesh.
  const plain = createSeaIceMaterial(), rings = createSeaIceMaterial({ clipmap: true })
  const whole = createSeaIceMaterial({ leads: false }), wholeRings = createSeaIceMaterial({ clipmap: true, leads: false })
  try {
    const keys = [plain, rings, whole, wholeRings].map(m => m.customProgramCacheKey())
    expect(new Set(keys).size).toBe(4)
  } finally {
    for (const m of [plain, rings, whole, wholeRings]) m.dispose()
  }
})

it('compiles no code into the ice that it can never use (#1019)', () => {
  // The bug: on a phone Glacial's four ice shaders took two seconds each to load. The sheet carried the light
  // that waves throw on a sea bed, river ice the code that cuts the leads, and the shelf the sheet's whole look.
  params.set(qualityProfile.def.id, 1)
  const geo = new THREE.PlaneGeometry(10, 10)
  geo.setAttribute('iceShore', new THREE.BufferAttribute(new Float32Array(8), 2))
  const sheet = createSeaIceMaterial(), whole = createSeaIceMaterial({ leads: false }), edge = createLeadEdgeMaterial()
  const build = (m: THREE.Material): string => {
    const wgsl = buildWithFog(new THREE.Mesh(geo, m), THREE.WGSLNodeBuilder, true)
    expect(shaderScopeErrors(wgsl.vertex, wgsl.fragment, 'wgsl'), m.name).toEqual([])
    return wgsl.fragment
  }
  try {
    const ice = build(sheet), river = build(whole), shelfAndWall = build(edge)
    // The light through the water belongs on what stands in it, and on nothing else.
    expect(shelfAndWall).toContain('causticPattern')
    expect(ice).not.toContain('causticPattern')
    expect(river).not.toContain('causticPattern')
    // Only the sheet is cut.
    expect(ice).toContain('raggedOctave')
    expect(river).not.toContain('raggedOctave')
    expect(shelfAndWall).not.toContain('raggedOctave')
    expect(river.length).toBeLessThan(ice.length)
  } finally {
    geo.dispose()
    for (const m of [sheet, whole, edge]) m.dispose()
  }
}, 60_000)

it.each([['Mobile', 1], ['Desktop', 2]] as const)('builds %s Sierra water with a packed canopy and scene fog', (tier, profile) => {
  params.set(qualityProfile.def.id, profile)
  const lake = createWaterSurface('sea', true)
  const size = 32, resolution = 9
  const heightAt = (_x: number, z: number) => z / 4
  const heights = Float32Array.from({ length: resolution ** 2 }, (_, i) => Math.floor(i / resolution) - 4)
  const bed = buildBedTexture({ heights, resolution, size }, 0)
  const geometry = apronGeometry({ size, heightAt }, 16)
  try {
    if (!lake.setCanopy) throw new Error('The lake water material did not expose its canopy binding')
    lake.setBed(bed)
    lake.setCanopy({
      size,
      settings: { ...currentTerrainSettings(), kind: KIND_ALPINE, alpineAscent: 1, alpineRelief: 4, treeCover: 1 },
      trees: new Float32Array([
        0, 2, 8, 1, SPECIES.alpineFir,
        8, 1, 4, 1, SPECIES.bush,
      ]),
    })
    const mesh = new THREE.Mesh(geometry, lake.material)
    const encoder = new TextEncoder()
    for (const [label, language, Builder, f16] of [
      ['WGSL f16', 'wgsl', THREE.WGSLNodeBuilder, true],
      ['WGSL f32', 'wgsl', THREE.WGSLNodeBuilder, false],
      ['GLSL', 'glsl', THREE.GLSLNodeBuilder, false],
    ] as const) {
      const { vertex, fragment } = buildWithFog(mesh, Builder, f16)
      console.log(`[sierra-water] ${tier} ${label}: vertex=${encoder.encode(vertex).byteLength} B, fragment=${encoder.encode(fragment).byteLength} B`)
      expect(shaderScopeErrors(vertex, fragment, language), `${tier} Sierra ${label}`).toEqual([])
    }
  } finally {
    geometry.dispose()
    lake.material.dispose()
    bed.texture.dispose()
  }
})

it.each([['Mobile', 1], ['Desktop', 2]] as const)('builds %s calm inland lake water (river at its own height) with a packed canopy and scene fog (#762)', (tier, profile) => {
  params.set(qualityProfile.def.id, profile)
  const lake = createWaterSurface('river', true, true)
  const size = 32, resolution = 9
  const heightAt = (_x: number, z: number) => z / 4
  const heights = Float32Array.from({ length: resolution ** 2 }, (_, i) => Math.floor(i / resolution) - 4)
  const bed = buildBedTexture({ heights, resolution, size }, 0)
  const geometry = apronGeometry({ size, heightAt }, 16)
  try {
    if (!lake.setCanopy) throw new Error('The lake water material did not expose its canopy binding')
    lake.setBed(bed)
    lake.setCanopy({
      size,
      settings: { ...currentTerrainSettings(), kind: KIND_ALPINE, alpineAscent: 1, alpineRelief: 4, treeCover: 1 },
      trees: new Float32Array([
        0, 2, 8, 1, SPECIES.alpineFir,
        8, 1, 4, 1, SPECIES.bush,
      ]),
    })
    const mesh = new THREE.Mesh(geometry, lake.material)
    const encoder = new TextEncoder()
    for (const [label, language, Builder, f16] of [
      ['WGSL f16', 'wgsl', THREE.WGSLNodeBuilder, true],
      ['WGSL f32', 'wgsl', THREE.WGSLNodeBuilder, false],
      ['GLSL', 'glsl', THREE.GLSLNodeBuilder, false],
    ] as const) {
      const { vertex, fragment } = buildWithFog(mesh, Builder, f16)
      console.log(`[calm-lake-water] ${tier} ${label}: vertex=${encoder.encode(vertex).byteLength} B, fragment=${encoder.encode(fragment).byteLength} B`)
      expect(shaderScopeErrors(vertex, fragment, language), `${tier} calm lake ${label}`).toEqual([])
    }
  } finally {
    geometry.dispose()
    lake.material.dispose()
    bed.texture.dispose()
  }
})
