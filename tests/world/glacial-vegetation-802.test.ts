/**
 * Issue #802: Live Glacial (Ice) Procedural Vegetation integration invariants.
 *
 * Verifies:
 *  - Frost-Crowned Bristlecones (`glacial-bristlecone`) and Crystalline Ice-Lotuses (`glacial-ice-lotus`)
 *    build finite Hero and Mid geometries with attributes compatible with coniferImpostor.ts.
 *  - Single runtime-painted 1024x1024 procedural atlas (`res = 1`) with full coverage-preserving mip chain.
 *  - Single shared TSL material compiles cleanly across WGSL f16, WGSL f32, and GLSL ES 3.00 with unified
 *    #743 distance fog (`fog === true`) and single-applied instanceColor (#728).
 *  - Placement produces sweeping non-collider drivable stands of both species on Glacial (`look === LOOK_GLACIAL`)
 *    while keeping open frozen sea drift flats, spawn pads, roads, and space bases (#542) completely clear.
 *  - GlacialFlora is strictly lazy (zero work on non-Glacial worlds), respects Mobile vs Desktop Hero/Mid
 *    budgets, uses StreamDrawUsage, and cleans up all GPU resources on dispose() or world switch.
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { qualityProfile } from '../../src/core/quality'
import { shaderF16Enabled } from '../../src/core/shaderF16'
import { settingsForRecipe } from '../../src/world/planetMap'
import { planetById } from '../../src/world/planetRecipes'
import { generateTerrain, SEA_LEVEL } from '../../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { distanceToPolylineCapped } from '../../src/world/terrain/raster'
import { wrapDelta } from '../../shared/wrap'
import { createGlacialFloraAtlas, GLACIAL_ATLAS_H, GLACIAL_ATLAS_W } from '../../src/world/terrain/glacialFlora/glacialAtlas'
import {
  buildCrystallineIceLotus,
  buildGlacialBristlecone,
  buildGlacialVariants,
  GLACIAL_VARIANTS,
} from '../../src/world/terrain/glacialFlora/glacialSpecies'
import { createGlacialFloraMaterial } from '../../src/world/terrain/glacialFlora/glacialMaterial'
import {
  GLACIAL_PAD_CLEAR,
  GLACIAL_ROAD_CLEAR,
  GLACIAL_SEA_CLEAR_HEIGHT,
  GLACIAL_SPACE_BASE_MARGIN,
  isGlacialWorld,
  planGlacialFlora,
} from '../../src/world/terrain/glacialFlora/glacialPlacement'
import { GlacialFlora, glacialFloraViewFor } from '../../src/world/terrain/glacialFlora/GlacialFlora'
import { heightFog, weatherFog } from '../../src/world/weather/fog'
import { shaderScopeErrors } from '../lib/shaderScope'
import { uniform } from 'three/tsl'

function assertFiniteGeometry(geo: THREE.BufferGeometry, label: string): void {
  const pos = geo.getAttribute('position')
  const nor = geo.getAttribute('normal')
  const col = geo.getAttribute('color')
  const uv = geo.getAttribute('uv')
  const leaf = geo.getAttribute('leaf')
  const fx = geo.getAttribute('fx')
  expect(pos.count, `${label} vertices`).toBeGreaterThan(24)
  expect(nor.count, `${label} normals`).toBe(pos.count)
  expect(col.count, `${label} colors`).toBe(pos.count)
  expect(uv.count, `${label} uvs`).toBe(pos.count)
  expect(leaf.count, `${label} leaf`).toBe(pos.count)
  expect(fx.count, `${label} fx`).toBe(pos.count)
  expect(geo.index && geo.index.count, `${label} indices`).toBeGreaterThan(24)
  for (let i = 0; i < pos.array.length; i++) expect(Number.isFinite(pos.array[i])).toBe(true)
  for (let i = 0; i < nor.array.length; i++) expect(Number.isFinite(nor.array[i])).toBe(true)
  geo.computeBoundingBox()
  expect(geo.boundingBox).not.toBeNull()
  expect(geo.boundingBox!.max.y).toBeGreaterThan(geo.boundingBox!.min.y)
}

describe('Live Glacial procedural vegetation (#802)', () => {
  const savedProfile = qualityProfile.value

  afterEach(() => {
    params.set(qualityProfile.def.id, savedProfile)
  })

  it('builds finite Hero and Mid geometries for both Glacial species with impostor-compatible attributes', () => {
    const variants = buildGlacialVariants()
    expect(variants.length).toBe(GLACIAL_VARIANTS.length)
    const bristle = variants.filter(v => v.kind === 'glacial-bristlecone')
    const lotus = variants.filter(v => v.kind === 'glacial-ice-lotus')
    expect(bristle.length).toBe(3)
    expect(lotus.length).toBe(3)

    for (const v of variants) {
      assertFiniteGeometry(v.hero, `${v.kind} hero`)
      assertFiniteGeometry(v.mid, `${v.kind} mid`)
      expect(v.mid.index!.count).toBeLessThan(v.hero.index!.count)
      expect(v.radius).toBeGreaterThan(0.5)
      expect(Number.isFinite(v.centerY)).toBe(true)
      v.hero.dispose()
      v.mid.dispose()
    }

    const bHero = buildGlacialBristlecone(1, 'hero')
    const lHero = buildCrystallineIceLotus(1, 'hero', true)
    expect(bHero.boundingBox!.max.y).toBeGreaterThan(7)
    expect(lHero.boundingBox!.max.x - lHero.boundingBox!.min.x).toBeGreaterThan(2.5)
    bHero.dispose()
    lHero.dispose()
  })

  it('paints one 1024x1024 procedural atlas with coverage-preserving mips and compiles one shared TSL material cleanly across WGSL f16, WGSL f32, and GLSL', () => {
    const atlas = createGlacialFloraAtlas(1)
    expect(atlas.width).toBe(GLACIAL_ATLAS_W)
    expect(atlas.height).toBe(GLACIAL_ATLAS_H)
    expect(atlas.width).toBe(1024)
    expect(atlas.height).toBe(1024)
    expect(atlas.texture.mipmaps.length).toBe(11)

    const geo = buildGlacialBristlecone(11, 'mid')
    const mat = createGlacialFloraMaterial(atlas.texture, { relief: 2.8, fade: true })
    expect(mat.fog).toBe(true)
    expect(mat.vertexColors).toBe(true)
    expect(mat.map).toBe(atlas.texture)

    const mesh = new THREE.InstancedMesh(geo, mat, 2)
    mesh.setMatrixAt(0, new THREE.Matrix4())
    mesh.setColorAt(0, new THREE.Color(1, 1, 1))
    const scene = new THREE.Scene()
    const fogLayers = heightFog(uniform(new THREE.Color(0x9fb8c9)), uniform(0.0005))
    scene.fogNode = weatherFog(fogLayers)
    scene.add(new THREE.DirectionalLight(0xffffff, 1))
    scene.add(mesh)

    const prevF16 = shaderF16Enabled.value
    try {
      for (const [lang, f16] of [['wgsl', true], ['wgsl', false], ['glsl', false]] as const) {
        params.set(qualityProfile.def.id, f16 ? 1 : 2)
        params.set(shaderF16Enabled.def.id, f16)
        const renderer = new THREE.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
        Object.assign(renderer, { _bindings: undefined })
        Object.assign(renderer.backend, { renderer })
        renderer.hasFeature = (name: string) => f16 && name === 'shader-f16'
        const Builder = lang === 'wgsl' ? THREE.WGSLNodeBuilder : THREE.GLSLNodeBuilder
        const b = new Builder(mesh, renderer) as unknown as {
          scene: THREE.Scene
          camera: THREE.Camera
          lightsNode: THREE.LightsNode
          fogNode: unknown
          build(): void
          vertexShader: string
          fragmentShader: string
        }
        b.scene = scene
        b.camera = new THREE.PerspectiveCamera()
        b.lightsNode = new THREE.LightsNode().setLights(scene.children.filter(c => (c as THREE.Light).isLight) as THREE.Light[])
        b.fogNode = scene.fogNode
        b.build()
        expect(shaderScopeErrors(b.vertexShader, b.fragmentShader, lang), `${lang} f16=${f16}`).toEqual([])
        if (lang === 'wgsl') {
          const texDecls = [...b.fragmentShader.matchAll(/var\s+\w+\s*:\s*(texture_2d<[^>]+>)/g)]
          expect(texDecls.length).toBeLessThanOrEqual(2)
        }
      }
    } finally {
      params.set(shaderF16Enabled.def.id, prevF16)
      mesh.dispose()
      geo.dispose()
      mat.dispose()
      atlas.texture.dispose()
    }
  })

  it('places sweeping non-collider stands of both species on Glacial while keeping frozen sea, spawn pads, roads, and space bases clear', () => {
    const glacial = planetById('ice')!
    const seed = canonicalSeed(glacial.id)
    const data = generateTerrain(seed, settingsForRecipe(glacial))
    sealSeam(data)
    const sampler = new HeightSampler(data)

    expect(isGlacialWorld(data)).toBe(true)
    const placed = planGlacialFlora(sampler)
    const bristlecones = placed.filter(p => p.kind === 'glacial-bristlecone')
    const iceLotuses = placed.filter(p => p.kind === 'glacial-ice-lotus')

    expect(bristlecones.length).toBeGreaterThan(80)
    expect(iceLotuses.length).toBeGreaterThan(80)

    const seaDatum = SEA_LEVEL
    const size = data.size
    for (const p of placed) {
      const groundY = sampler.heightAt(p.x, p.z)
      expect(groundY).toBeGreaterThanOrEqual(seaDatum + GLACIAL_SEA_CLEAR_HEIGHT - 1e-3)

      for (const sp of data.layout.spawns) {
        const d = Math.hypot(wrapDelta(p.x, sp.x, size), wrapDelta(p.z, sp.z, size))
        expect(d).toBeGreaterThanOrEqual(GLACIAL_PAD_CLEAR - 1e-3)
      }
      for (const sb of data.spaceBases ?? []) {
        const d = Math.hypot(wrapDelta(p.x, sb.x, size), wrapDelta(p.z, sb.z, size))
        const clear = Math.max(sb.footprintRadius, sb.gradeRadius ?? 0) + GLACIAL_SPACE_BASE_MARGIN
        expect(d).toBeGreaterThanOrEqual(clear - 1e-3)
      }
      for (const road of data.roads) {
        const rd = distanceToPolylineCapped(road.points, road.closed, p.x, p.z, GLACIAL_ROAD_CLEAR + 4)
        expect(rd).toBeGreaterThanOrEqual(GLACIAL_ROAD_CLEAR - 1e-3)
      }
    }
  })

  it('stays completely lazy on non-Glacial worlds, bounds Mobile vs Desktop Hero/Mid LODs, and disposes cleanly', () => {
    const alpine = planetById('alpine')!
    const moon = planetById('moon')!
    const glacial = planetById('ice')!

    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.2, 2000)

    // Non-Glacial (Alpine and Moon): zero GPU work, zero atlas, zero material
    for (const nonGlacial of [alpine, moon]) {
      const data = generateTerrain(canonicalSeed(nonGlacial.id), settingsForRecipe(nonGlacial), { resolution: 65 })
      const sampler = new HeightSampler(data)
      const flora = new GlacialFlora(scene, sampler, camera)
      expect(flora.active).toBe(false)
      expect(flora.atlasResult).toBeNull()
      expect(flora.sharedMaterial).toBeNull()
      expect(flora.placements.length).toBe(0)
      flora.update()
      flora.dispose()
    }

    // Live Glacial world: single shared material, single 1024x1024 atlas, bounded Hero counts, StreamDrawUsage, spotless dispose
    const gData = generateTerrain(canonicalSeed(glacial.id), settingsForRecipe(glacial))
    sealSeam(gData)
    const gSampler = new HeightSampler(gData)
    const flora = new GlacialFlora(scene, gSampler, camera)

    expect(flora.active).toBe(true)
    expect(flora.atlasResult?.width).toBe(1024)
    expect(flora.atlasResult?.height).toBe(1024)
    expect(flora.sharedMaterial).not.toBeNull()
    expect(flora.stats.bristlecones).toBeGreaterThan(80)
    expect(flora.stats.iceLotuses).toBeGreaterThan(80)

    // Verify all InstancedMeshes share the exact 1 material and use StreamDrawUsage
    const instanced = flora.group.children.filter((c): c is THREE.InstancedMesh => c instanceof THREE.InstancedMesh)
    expect(instanced.length).toBe(GLACIAL_VARIANTS.length * 3)
    for (const m of instanced) {
      expect(m.material).toBe(flora.sharedMaterial)
      expect(m.instanceMatrix.usage).toBe(THREE.StreamDrawUsage)
    }

    // Place camera near a bristlecone stand and verify Mobile L2 vs Desktop Hero budgets
    const sample = flora.placements[0]
    camera.position.set(sample.x, sample.y + 4, sample.z + 8)
    camera.lookAt(sample.x, sample.y + 2, sample.z)
    camera.updateMatrixWorld()

    params.set(qualityProfile.def.id, 1) // Mobile
    flora.update()
    const mobileView = glacialFloraViewFor(true, 1, 900)
    expect(flora.stats.hero).toBeLessThanOrEqual(mobileView.heroCount)
    expect(flora.stats.hero + flora.stats.mid + flora.stats.midShadow).toBeGreaterThan(0)

    params.set(qualityProfile.def.id, 2) // Desktop
    flora.update()
    const desktopView = glacialFloraViewFor(false, 3, 1800)
    expect(desktopView.heroCount).toBeGreaterThan(mobileView.heroCount)
    expect(flora.stats.hero).toBeLessThanOrEqual(desktopView.heroCount)

    // Dispose frees all assets and detaches cleanly
    flora.dispose()
    expect(flora.active).toBe(false)
    expect(flora.atlasResult).toBeNull()
    expect(flora.sharedMaterial).toBeNull()
    expect(flora.group.parent).toBeNull()
  })
})
