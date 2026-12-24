import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { presetFor, qualityProfile } from '../../src/core/quality'
import { shaderF16Enabled } from '../../src/core/shaderF16'
import { settingsForRecipe } from '../../src/world/planetMap'
import { planetById } from '../../src/world/planetRecipes'
import { generateTerrain, SEA_LEVEL } from '../../src/world/terrain/generate'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { distanceToPolylineCapped } from '../../src/world/terrain/raster'
import { nearCavern } from '../../src/world/terrain/caves/cavernLayout'
import { wrapDelta } from '../../shared/wrap'
import {
  createGlacialFloraAtlas,
  GLACIAL_ATLAS_H,
  GLACIAL_ATLAS_W,
} from '../../src/world/terrain/glacialFlora/glacialAtlas'
import { buildGlacialVariants, species } from '../../src/world/terrain/glacialFlora/glacialSpecies'
import { createGlacialFloraMaterial } from '../../src/world/terrain/glacialFlora/glacialMaterial'
import {
  GLACIAL_PAD_CLEAR,
  GLACIAL_RIVER_MARGIN,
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
  expect(pos.count).toBeGreaterThan(0)
  expect(nor.count).toBe(pos.count)
  for (const name of ['pigment', 'tissue', 'glow'])
    expect(geo.getAttribute(name).count, label).toBe(pos.count)
  for (const attr of Object.values(geo.attributes))
    expect(attr.array.every(Number.isFinite), label).toBe(true)
  expect(Object.keys(geo.attributes).length + 2, label).toBeLessThanOrEqual(8)
  geo.computeBoundingBox()
  expect(geo.boundingBox).not.toBeNull()
  expect(geo.boundingBox!.max.y).toBeGreaterThan(geo.boundingBox!.min.y)
}

describe('Live Glacial procedural vegetation (#802)', () => {
  const savedProfile = qualityProfile.value

  afterEach(() => {
    params.set(qualityProfile.def.id, savedProfile)
  })

  it('renders finite meshes within the WebGPU and triangle budgets at every tier', () => {
    const variants = buildGlacialVariants()
    expect(variants.map((v) => v.kind)).toEqual(['bristlecone', 'sunrose', 'chimes'])
    for (const v of variants)
      for (const [i, geo] of [v.hero, v.mid, v.far].entries()) {
        assertFiniteGeometry(geo, v.kind)
        expect(geo.index!.count / 3).toBeLessThanOrEqual([14000, 3500, 550][i])
        geo.dispose()
      }
  })
  it('preserves full coverage and compiles with unified fog on WGSL f16, WGSL f32 and GLSL', () => {
    const atlas = createGlacialFloraAtlas()
    expect(atlas.width).toBe(GLACIAL_ATLAS_W)
    expect(atlas.height).toBe(GLACIAL_ATLAS_H)
    expect(atlas.texture.mipmaps.length).toBe(1 + Math.log2(atlas.width))
    for (const mip of atlas.texture.mipmaps) {
      const data = (mip as { data: Uint8Array }).data
      expect(data.every((v, i) => i % 4 !== 3 || v === 255)).toBe(true)
    }
    const variants = buildGlacialVariants()
    const geo = variants[0].mid
    const { material: mat } = createGlacialFloraMaterial(atlas.texture)
    expect(mat.fog).toBe(true)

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
      for (const [lang, f16] of [
        ['wgsl', true],
        ['wgsl', false],
        ['glsl', false],
      ] as const) {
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
        b.lightsNode = new THREE.LightsNode().setLights(
          scene.children.filter((c) => (c as THREE.Light).isLight) as THREE.Light[],
        )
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
      for (const v of variants) for (const g of [v.hero, v.mid, v.far]) g.dispose()
      mat.dispose()
      atlas.texture.dispose()
    }
  })

  it('places sweeping non-collider stands of all species on Glacial while keeping frozen sea, spawn pads, roads, and space bases clear', () => {
    const glacial = planetById('ice')!
    const seed = canonicalSeed(glacial.id)
    const data = generateTerrain(seed, settingsForRecipe(glacial))
    sealSeam(data)
    const sampler = new HeightSampler(data)

    expect(isGlacialWorld(data)).toBe(true)
    const placed = planGlacialFlora(sampler)
    for (const kind of species) expect(placed.some((p) => p.kind === kind)).toBe(true)
    expect(GLACIAL_PAD_CLEAR).toBeGreaterThanOrEqual(38)
    const seaDatum = SEA_LEVEL
    const size = data.size
    for (const p of placed) {
      expect(nearCavern(data, p.x, p.z, 10)).toBe(false)
      for (const cave of data.caves ?? [])
        expect(Math.hypot(wrapDelta(p.x, cave.x, size), wrapDelta(p.z, cave.z, size))).toBeGreaterThanOrEqual(
          cave.clearRadius,
        )
      if (data.monument)
        expect(
          Math.hypot(wrapDelta(p.x, data.monument.x, size), wrapDelta(p.z, data.monument.z, size)),
        ).toBeGreaterThanOrEqual(data.monument.radius)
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
      const data = generateTerrain(canonicalSeed(nonGlacial.id), settingsForRecipe(nonGlacial), {
        resolution: 65,
      })
      const sampler = new HeightSampler(data)
      const flora = new GlacialFlora(scene, sampler, camera)
      expect(flora.active).toBe(false)
      expect(flora.atlasResult).toBeNull()
      expect(flora.sharedMaterial).toBeNull()
      expect(flora.placements.length).toBe(0)
      flora.update()
      flora.dispose()
    }

    // Live Glacial world: single shared material, single 512x512 atlas, bounded Hero counts, StreamDrawUsage, spotless dispose
    const gData = generateTerrain(canonicalSeed(glacial.id), settingsForRecipe(glacial))
    sealSeam(gData)
    const gSampler = new HeightSampler(gData)
    const flora = new GlacialFlora(scene, gSampler, camera)

    expect(flora.active).toBe(true)
    expect(flora.atlasResult?.width).toBe(512)
    expect(flora.atlasResult?.height).toBe(512)
    expect(flora.sharedMaterial).not.toBeNull()
    // Verify all InstancedMeshes share the exact 1 material and use StreamDrawUsage
    const instanced = flora.group.children.filter(
      (c): c is THREE.InstancedMesh => c instanceof THREE.InstancedMesh,
    )
    expect(instanced.length).toBe(species.length * 3)
    for (const m of instanced) {
      expect(m.material).toBe(flora.sharedMaterial)
      expect(m.instanceMatrix.usage).toBe(THREE.StreamDrawUsage)
    }

    // Place camera near a bristlecone stand and verify Mobile L2 vs Desktop Hero budgets
    const sample = flora.placements[0]
    camera.position.set(sample.x, sample.y + 4, sample.z + 8)
    camera.lookAt(sample.x, sample.y + 2, sample.z)
    camera.updateMatrixWorld()

    // The grove's budget is its quality level's rows (#864): a phone's at any level, a desktop's by level.
    const useLevel = (level: 0 | 1 | 2 | 3 | 4 | 5, profile: 'mobile' | 'desktop') => {
      for (const [id, value] of Object.entries(presetFor(level, profile))) if (id.startsWith('flora.glacial')) params.set(id, value)
    }
    params.set(qualityProfile.def.id, 1) // Mobile
    useLevel(5, 'mobile')
    flora.update()
    const mobileView = glacialFloraViewFor(1, 900)
    expect(flora.stats.hero).toBeLessThanOrEqual(mobileView.heroCount)
    expect(flora.stats.hero + flora.stats.mid).toBeGreaterThan(0)
    expect(flora.stats.triangles).toBeLessThanOrEqual(70000)
    const submitted = instanced.filter((m) => m.visible)
    expect(submitted.length).toBeLessThanOrEqual(12)
    expect(submitted.reduce((n, m) => n + (m.count * m.geometry.index!.count) / 3, 0)).toBe(
      flora.stats.triangles,
    )

    params.set(qualityProfile.def.id, 2) // Desktop
    useLevel(5, 'desktop')
    flora.update()
    const desktopView = glacialFloraViewFor(3, 1800)
    expect(desktopView.heroCount).toBeGreaterThan(mobileView.heroCount)
    expect(flora.stats.hero).toBeLessThanOrEqual(desktopView.heroCount)
    const top = flora.stats.triangles

    // A level change repacks the meshes the grove already has: none is made, none swaps material,
    // and no lower level draws more than the one above it.
    const meshesBefore = flora.group.children.length
    let above = top
    for (const level of [4, 3, 2, 1, 0] as const) {
      useLevel(level, 'desktop')
      flora.update()
      const view = glacialFloraViewFor(3, 1800)
      expect(flora.stats.triangles, `level ${level}`).toBeLessThanOrEqual(view.triangleBudget)
      expect(flora.stats.triangles, `level ${level}`).toBeLessThanOrEqual(above)
      expect(flora.stats.hero, `level ${level}`).toBeLessThanOrEqual(view.heroCount)
      expect(flora.stats.mid, `level ${level}`).toBeLessThanOrEqual(view.midCount)
      above = flora.stats.triangles
    }
    expect(flora.group.children.length).toBe(meshesBefore)
    for (const m of instanced) expect(m.material).toBe(flora.sharedMaterial)
    useLevel(5, 'desktop')

    const assets = [
      ...instanced,
      ...instanced.map((m) => m.geometry),
      flora.atlasResult!.texture,
      flora.sharedMaterial!,
    ]
    const releases = assets.map((asset: { dispose(): void }) => vi.spyOn(asset, 'dispose'))
    gSampler.data = generateTerrain(canonicalSeed(moon.id), settingsForRecipe(moon), { resolution: 65 })
    flora.rebuild()
    for (const release of releases) expect(release).toHaveBeenCalledOnce()
    expect(flora.group.children).toHaveLength(0)
    expect(flora.stats.drawCalls).toBe(0)
    expect(flora.stats.atlasBytes).toBe(0)
    flora.dispose()
    expect(flora.active).toBe(false)
    expect(flora.atlasResult).toBeNull()
    expect(flora.sharedMaterial).toBeNull()
    expect(flora.group.parent).toBeNull()
  })

  it('stays cold in browser idle lobby, warms behind entry cover with count=1 meshes, and survives direct-entry handoff', async () => {
    const glacial = planetById('ice')!
    const gData = generateTerrain(canonicalSeed(glacial.id), settingsForRecipe(glacial))
    sealSeam(gData)
    const gSampler = new HeightSampler(gData)
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.2, 2000)

    const classes = new Set<string>(['is-galaxy'])
    const overlay = { inert: false }
    let progressMounted = false
    const progressEl = {}
    const shell = {
      classList: { contains: (name: string) => classes.has(name) },
      querySelector: (selector: string) => (selector === '.shell-overlay' ? overlay : null),
    }
    vi.stubGlobal('document', {
      querySelector: (selector: string) =>
        selector === '.mira-shell' ? shell : selector === '.entry-warm-progress' && progressMounted ? progressEl : null,
    })

    const flora = new GlacialFlora(scene, gSampler, camera)
    try {
      // Idle lobby stays cold.
      expect(flora.active).toBe(false)
      expect(flora.atlasResult).toBeNull()
      expect([...flora.precompileMeshes()]).toHaveLength(0)

      // Entry precompile stages atlas+material and yields count=1 warm meshes.
      overlay.inert = true
      progressMounted = true
      flora.prepareCoveredDraw()
      expect(flora.atlasResult?.width).toBe(512)
      const warm = [...flora.precompileMeshes()] as THREE.InstancedMesh[]
      expect(warm).toHaveLength(2)
      for (const m of warm) expect(m.count).toBe(1)

      // warmCpuDuringBatch completes layout + variants behind cover.
      const yields: string[] = []
      await flora.warmCpuDuringBatch(async (label) => { yields.push(label) })
      expect(yields.length).toBeGreaterThanOrEqual(2)
      expect(flora.active).toBe(true)
      const mat = flora.sharedMaterial

      // Direct-entry handoff (progress removed while overlay inert) retains warmed flora.
      progressMounted = false
      flora.update(1 / 60)
      expect(flora.active).toBe(true)
      expect(flora.sharedMaterial).toBe(mat)

      // Playing keeps warmed flora; returning to idle lobby releases cleanly.
      classes.delete('is-galaxy')
      classes.add('is-playing')
      flora.update(1 / 60)
      expect(flora.active).toBe(true)

      classes.delete('is-playing')
      classes.add('is-galaxy')
      overlay.inert = false
      flora.update(1 / 60)
      expect(flora.active).toBe(false)
      expect(flora.atlasResult).toBeNull()
    } finally {
      vi.unstubAllGlobals()
      flora.dispose()
      expect(scene.children).toHaveLength(0)
    }
  })

  it('keeps glacial rivers, summit lakes, pools, and wrapped tile bounds clear across multiple seeds', () => {
    const glacial = planetById('ice')!
    const recipe = settingsForRecipe(glacial)
    for (const seed of [canonicalSeed(glacial.id), 1, 4, 42]) {
      const data = generateTerrain(seed, recipe)
      sealSeam(data)
      const sampler = new HeightSampler(data)
      const placed = planGlacialFlora(sampler)
      expect(placed.length, `seed ${seed}`).toBeGreaterThan(200)
      const half = data.size * 0.5
      for (const p of placed) {
        expect(p.x, `seed ${seed}`).toBeGreaterThanOrEqual(-half)
        expect(p.x, `seed ${seed}`).toBeLessThan(half)
        expect(p.z, `seed ${seed}`).toBeGreaterThanOrEqual(-half)
        expect(p.z, `seed ${seed}`).toBeLessThan(half)
        const groundY = sampler.heightAt(p.x, p.z)
        const surface = lavaSurfaceAt(data.lava, p.x, p.z, SEA_LEVEL)
        expect(groundY, `seed ${seed} (${p.x.toFixed(1)},${p.z.toFixed(1)})`).toBeGreaterThanOrEqual(surface + 0.59)
        if (data.lava.lake) {
          const dLake = Math.hypot(wrapDelta(p.x, data.lava.lake.x, data.size), wrapDelta(p.z, data.lava.lake.z, data.size))
          expect(dLake, `seed ${seed} lake`).toBeGreaterThanOrEqual(data.lava.lake.radius + 5 - 1e-3)
        }
        for (const river of data.lava.rivers) {
          const clear = river.width * 0.5 + GLACIAL_RIVER_MARGIN
          const dRiver = distanceToPolylineCapped(river.points, false, p.x, p.z, clear)
          expect(dRiver, `seed ${seed} river`).toBeGreaterThanOrEqual(clear - 1e-3)
        }
      }
    }
  })
})
