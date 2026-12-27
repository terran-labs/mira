/**
 * Experiment for #904, not for merging: the ground's text as a stand-in renderer writes it, to lay beside the
 * text the game itself wrote. OUT=<folder> FEATURES=<json list of the real device's features>.
 */
import { afterAll, expect, it } from 'vitest'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import * as T from 'three/webgpu'
import { cubeTexture } from 'three/tsl'
import { params } from '../../shared/params'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { presetFor, qualityLevel, qualityProfile, type QualityLevel } from '../../src/core/quality'
import { BASELINE_SAMPLED_TEXTURES, noteGrantedSampledTextures } from '../../src/core/textureBudget'
import { ClipmapField } from '../../src/world/terrain/clipmapField'
import { createTerrainMaterial, inlandWaterFor } from '../../src/world/terrain/material'
import { createEnvironment } from '../../src/world/Environment'
import { PLANETS } from '../../src/world/planetRecipes'
import { applyPlanet } from '../../src/world/planets'
import { type TerrainData, generateTerrain } from '../../src/world/terrain/generate'
import { KIND_VOLCANIC, currentTerrainSettings, worldSeaKind } from '../../src/world/terrain/settings'
import { alpineLandscapeEnabled, alpineValleyActive } from '../../src/world/terrain/alpineValley'
import { terrainSnowHeight } from '../../src/world/terrain/alpineIce'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import { GroundCover } from '../../src/world/terrain/groundcover'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { Underwater } from '../../src/world/water/underwater'
import type { Game } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'

const SEED: Record<string, number> = { alpine: 349433, archipelago: 751482 }
const saved = params.snapshot('all')
afterAll(() => { params.applySnapshot(saved) })
noteGrantedSampledTextures({ backend: { isWebGPUBackend: true, device: { limits: { maxSampledTexturesPerShaderStage: BASELINE_SAMPLED_TEXTURES } } } })

type Ground = ReturnType<typeof createTerrainMaterial>
const ids = PLANETS.map((p) => p.id)
const worlds = new Map<string, TerrainData>()
const enter = (id: string): TerrainData => {
  applyPlanet(id, SEED[id] ?? canonicalSeed(id), { source: 'preset', resetWorld: true, fresh: id === 'alpine' })
  snapSeaLevel()
  if (!worlds.has(id)) worlds.set(id, generateTerrain(SEED[id] ?? canonicalSeed(id), currentTerrainSettings()))
  return worlds.get(id)!
}
/** Put a ground on a planet as ProceduralTerrain.lightLake does after a flight. */
const land = (g: Ground, id: string): void => {
  const data = enter(id), s = data.settings, lake = data.lava.lake, hot = s.kind === KIND_VOLCANIC, lavaSea = worldSeaKind.value === 0
  g.setLook(s.look, lavaSea, hot && !!lake, terrainSnowHeight(data), alpineValleyActive(data), alpineLandscapeEnabled(data), s.alpineRelief)
  g.setInlandWater(inlandWaterFor(data, seaLevel(), worldSeaKind.value), data)
  if (lavaSea || (hot && lake)) g.setLavaBanks()
}
/** The ground the clipmap draws, as ProceduralTerrain.meshSteps makes it. */
const make = (): Ground => {
  const field = new ClipmapField()
  field.setInsetHoles(true)
  const nodes = field.nodes(), g = createTerrainMaterial(nodes)
  g.material.maskNode = nodes.holeMask
  return g
}

it('writes the ground of Alpine and Tropic at a phone level 2', () => {
  const out = process.env.OUT!; mkdirSync(out, { recursive: true })
  const features: string[] = process.env.FEATURES ? JSON.parse(readFileSync(process.env.FEATURES, 'utf8')) : ['shader-f16', 'float32-filterable', 'subgroups', 'clip-distances']
  params.set(qualityProfile.def.id, 1); params.set(qualityLevel.def.id, 2)
  for (const [id, v] of Object.entries(presetFor(2))) params.set(id, v)
  for (const id of ['alpine', 'archipelago']) for (const round of [0, 1]) {
    const start = performance.now()
    enter(id)
    const scene = new T.Scene(), camera = new T.PerspectiveCamera()
    const env = createEnvironment({ scene, camera, renderer: {}, worldDrawDue: () => false } as unknown as Game, { size: 2048, heightAt: () => 0 } as unknown as Terrain)
    const geo = new T.PlaneGeometry(4, 4, 2, 2), n = geo.getAttribute('position').count
    // The rings and the insets carry no normals: the ground works its own out.
    geo.deleteAttribute('normal')
    geo.setAttribute('volcanic', new T.BufferAttribute(new Float32Array(n), 1))
    geo.setAttribute('insetFrame', new T.BufferAttribute(new Float32Array(n * 4), 4))
    geo.setAttribute('road', new T.BufferAttribute(new Float32Array(n), 1))
    const renderer = new T.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
    // three sorts the shared settings by when each was made (Bindings.getSharedBindGroup): the text's order is the page's.
    type Shared = { bindings: { isNodeUniformsGroup?: boolean; uniforms: { nodeUniform: { node: { id: number } } }[] }[] }
    const getSharedBindGroup = (group: Shared): Shared => {
      for (const b of group.bindings) if (b.isNodeUniformsGroup) b.uniforms.sort((x, y) => x.nodeUniform.node.id - y.nodeUniform.node.id)
      return group
    }
    Object.assign(renderer, { _bindings: { getSharedBindGroup }, hasFeature: (name: string) => features.includes(name), hasCompatibility: () => false })
    Object.assign(renderer.backend, { renderer })
    renderer.shadowMap.enabled = true
    const g = make()
    const data = worlds.get(id)!, cover = new GroundCover(scene, new HeightSampler(data), camera, () => 1, g, undefined, true)
    land(g, id)
    // What the real renderer hands the builder besides the mesh: the fog with the water wrapped round it, and the sky's light.
    const terrain = { size: 2048, seaLevel: 0, heightAt: () => 0, liquidKindAt: () => 'water', liquidHeightAt: () => 0 } as unknown as Terrain
    const under = new Underwater({ scene, camera } as unknown as Game, terrain)
    const sky = new T.CubeRenderTarget(64, { minFilter: T.LinearMipmapLinearFilter, generateMipmaps: false, type: T.HalfFloatType, colorSpace: T.LinearSRGBColorSpace })
    Object.assign(sky.texture, { isPMREMTexture: true, mipmaps: [0, 1, 2, 3].map((lod) => ({ width: 64 >> lod, height: 64 >> lod })) })
    const mesh = new T.Mesh(geo, g.material); mesh.receiveShadow = true; scene.add(mesh)
    const b = new T.WGSLNodeBuilder(mesh, renderer) as unknown as { scene: T.Scene; camera: T.Camera; lightsNode: unknown; fogNode: unknown; environmentNode: unknown; build(): void; vertexShader: string; fragmentShader: string }
    b.scene = scene; b.camera = camera
    b.lightsNode = new T.LightsNode().setLights(scene.children.filter((o) => (o as T.Light).isLight) as T.Light[])
    b.fogNode = scene.fogNode; b.environmentNode = cubeTexture(sky.texture)
    const ready = performance.now()
    b.build()
    console.log('STANDIN', id, round, 'set up', Math.round(ready - start), 'ms, text', Math.round(performance.now() - ready), 'ms,', b.vertexShader.length, b.fragmentShader.length)
    writeFileSync(`${out}/standin-${id}-${round}.vert.wgsl`, b.vertexShader); writeFileSync(`${out}/standin-${id}-${round}.frag.wgsl`, b.fragmentShader)
    expect(b.fragmentShader).toContain('enable f16')
    under.dispose(); cover.dispose(); sky.dispose(); g.dispose(); geo.dispose(); env.dispose?.()
  }
}, 120000)
