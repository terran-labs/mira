/**
 * #762: Biome KTX2 PBR terrain packs (1-binding 8-layer CompressedArrayTexture).
 *
 * Invariants guarded:
 *  - `terrain.pbrRocks` defaults to 1 (identical on beta and production, #680).
 *  - `?pbrRocks=0` disables PBR packs live and falls back to the procedural path.
 *  - Alpine granitic ground (relief 4) with KTX2 PBR binds strictly one `texture_2d_array`,
 *    fits within #772's 13 beside-cascade / 17 Ultra texture budgets, and keeps ground WGSL
 *    smaller than the procedural fallback.
 *  - Track 1B shoreline boulders (`ShoreBoulders`) and glacial erratics compile valid WGSL
 *    under both KTX2 PBR and procedural fallback modes.
 */
import { createHash } from 'node:crypto'
import { afterAll, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { texture } from 'three/tsl'
import { params } from '../../shared/params'
import '../../src/world/terrain/settings'
import { flashSwitches } from '../../src/core/flashSwitches'
import { presetFor, qualityLevel, qualityProfile, type QualityLevel } from '../../src/core/quality'
import { groundReportLine } from '../../src/core/groundReport'
import { GROUND_SAMPLED_TEXTURES, GROUND_TEXTURES_BESIDE_CASCADES, LAVA_PACK_TEXTURES_BESIDE_CASCADES, LIVE_ONLY_TEXTURES, noteGrantedSampledTextures } from '../../src/core/textureBudget'
import { ClipmapField } from '../../src/world/terrain/clipmapField'
import { createTerrainMaterial, type GroundNode } from '../../src/world/terrain/material'
import { STAND_IN_TURF, TURF_MEAN_LUMA, pbrRocksActive, terrainPbrRocks } from '../../src/world/terrain/pbrTerrainPacks'
import { buildGlacialErraticGeometry, createGlacialErraticMaterial } from '../../src/world/terrain/MarsRocks'
import { buildShoreStoneGeometry, createShoreBoulderMaterial, SHORE_DETAIL } from '../../src/world/terrain/ShoreBoulders'
import { createEnvironment } from '../../src/world/Environment'
import type { DeviceClass } from '../../shared/device'
import type { Game } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'
import { validateShaderMesh } from '../lib/shaderScope'

const saved = params.snapshot('all')
const savedPbrSwitch = flashSwitches.pbrRocks0
afterAll(() => {
  params.applySnapshot(saved)
  flashSwitches.pbrRocks0 = savedPbrSwitch
  noteGrantedSampledTextures({ backend: { isWebGPUBackend: true, device: { limits: { maxSampledTexturesPerShaderStage: 16 } } } })
})

const coverage = new T.DataTexture(new Uint8Array(4), 1, 1)
const coverShade = (at: GroundNode, col: GroundNode): GroundNode => col.mul(texture(coverage, at.xz).r)

/** Worlds on a layered pack, as setLook receives them: look, lava sea, lava lake, snow line. */
type LayeredWorld = 'tropic' | 'mire' | 'mars' | 'volcanic' | 'desert'
const LAYERED_WORLDS: Readonly<Record<LayeredWorld, readonly [number, boolean, boolean, number]>> = {
  tropic: [3, false, false, 20000],
  mire: [8, false, false, 20000],
  mars: [9, false, false, 220],
  volcanic: [0, true, false, 20000],
  desert: [1, false, false, 20000],
}

function buildAlpineGroundWgsl(prof: 1 | 2, level: QualityLevel, pbr: 0 | 1, world: 'alpine' | LayeredWorld = 'alpine', shadeFirst = false, granted = GROUND_SAMPLED_TEXTURES, on: DeviceClass = prof === 1 ? 'phone' : 'desktop') {
  noteGrantedSampledTextures({ backend: { isWebGPUBackend: true, device: { limits: { maxSampledTexturesPerShaderStage: granted } } } }, false, on)
  params.set(qualityProfile.def.id, prof)
  params.set(qualityLevel.def.id, level)
  for (const [id, v] of Object.entries(presetFor(level))) params.set(id, v)
  params.set(terrainPbrRocks.def.id, pbr)
  flashSwitches.pbrRocks0 = false

  const scene = new T.Scene(), camera = new T.PerspectiveCamera()
  const env = createEnvironment({ scene, camera, renderer: {}, worldDrawDue: () => false } as unknown as Game, { size: 2048, heightAt: () => 0 } as unknown as Terrain)
  try {
    const field = new ClipmapField()
    field.setMicroGain(level >= 4 ? 1 : 0)
    const ground = createTerrainMaterial(field.nodes())
    if (shadeFirst) ground.setCoverShade(coverShade)
    if (world === 'alpine') {
      ground.setLook(2, false, false, 95, false, true, 4)
      ground.setZoneTop(550)
    } else {
      ground.setLook(...LAYERED_WORLDS[world])
    }
    ground.setRoads([], 2048, [{ x: 0, z: 0 }])
    if (!shadeFirst) ground.setCoverShade(coverShade)
    const geo = new T.PlaneGeometry(4, 4, 2, 2)
    const n = geo.getAttribute('position').count
    geo.setAttribute('volcanic', new T.BufferAttribute(new Float32Array(n), 1))
    geo.setAttribute('road', new T.BufferAttribute(new Float32Array(n), 1))
    const mesh = new T.Mesh(geo, ground.material)
    const renderer = new T.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
    Object.assign(renderer, { _bindings: undefined })
    Object.assign(renderer.backend, { renderer })
    renderer.hasFeature = () => false
    ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
    renderer.shadowMap.enabled = true
    mesh.receiveShadow = true
    scene.add(mesh)
    const lights = scene.children.filter(o => (o as T.Light).isLight) as T.Light[]
    const b = new T.WGSLNodeBuilder(mesh, renderer) as unknown as { scene: T.Scene; camera: T.Camera; lightsNode: unknown; build(): void; fragmentShader: string }
    b.scene = scene; b.camera = camera; b.lightsNode = new T.LightsNode().setLights(lights)
    b.build()
    const texs = [...b.fragmentShader.matchAll(/var\s+\w+\s*:\s*(texture_[\w<>, ]+)/g)].map(m => m[1])
    const beside = texs.filter(x => !x.startsWith('texture_depth')).length + LIVE_ONLY_TEXTURES
    const depth = texs.filter(x => x.startsWith('texture_depth')).length
    const bytes = Buffer.byteLength(b.fragmentShader, 'utf8')
    const arrays = texs.filter(t => t.includes('texture_2d_array')).length
    // Reads of the pack as written: each albedo and each normal lookup is one explicit-gradient array sample.
    const packReads = [...b.fragmentShader.matchAll(/textureSampleGrad\(/g)].length
    // A layered pack hands its colour and its relief over together (LaidGround); whether the ground uses the colour.
    const packColour = /\bnodeVar\d+\.colour\b/.test(b.fragmentShader)
    scene.remove(mesh)
    ground.dispose(); geo.dispose()
    // A short hash of the shader text, so two commits can be shown to build the same ground (#926).
    const hash = createHash('sha256').update(b.fragmentShader).digest('hex').slice(0, 16)
    return { bytes, beside, depth, totalTex: beside + depth, arrays, packReads, packColour, hash }
  } finally {
    env.dispose?.()
  }
}

describe('biome KTX2 PBR terrain packs (#762)', () => {
  it('keeps Alpine grass as bright while its photographs are on their way as when they land (#926)', () => {
    const [r, g, b] = STAND_IN_TURF.map(v => (v / 255) ** 2.2)
    expect(r * 0.27 + g * 0.54 + b * 0.19).toBeCloseTo(TURF_MEAN_LUMA, 3)
  })

  it('defaults terrain.pbrRocks to 1 and honours ?pbrRocks=0 live fallback', () => {
    expect(terrainPbrRocks.def.default).toBe(1)
    params.set(terrainPbrRocks.def.id, 1)
    flashSwitches.pbrRocks0 = false
    expect(pbrRocksActive('alpine')).toBe(true)
    flashSwitches.pbrRocks0 = true
    expect(pbrRocksActive('alpine')).toBe(false)
    flashSwitches.pbrRocks0 = false
    params.set(terrainPbrRocks.def.id, 0)
    expect(pbrRocksActive('alpine')).toBe(false)
    params.set(terrainPbrRocks.def.id, 1)
  })

  it('keeps Alpine granitic ground within #772 texture budget with 1 texture_2d_array and smaller WGSL', () => {
    const tiers: [string, 1 | 2, QualityLevel][] = [
      ['Phone Medium (gfx=2)', 1, 2],
      ['Phone High (gfx=3)', 1, 3],
      ['Desktop High (gfx=3)', 2, 3],
      ['Desktop Ultra (gfx=5)', 2, 5],
    ]
    for (const [label, prof, level] of tiers) {
      const proc = buildAlpineGroundWgsl(prof, level, 0)
      const pbr = buildAlpineGroundWgsl(prof, level, 1)
      console.log(`[wgsl-762] ${label}: proc=${(proc.bytes / 1024).toFixed(1)} KB (${proc.totalTex} tex) -> pbr=${(pbr.bytes / 1024).toFixed(1)} KB (${pbr.totalTex} tex, beside=${pbr.beside}, depth=${pbr.depth}, arrays=${pbr.arrays}) sha=${pbr.hash} procSha=${proc.hash}`)
      expect(pbr.arrays, `${label}: strictly 1 texture_2d_array binding`).toBe(1)
      expect(pbr.beside, `${label}: beside cascades`).toBeLessThanOrEqual(GROUND_TEXTURES_BESIDE_CASCADES)
      expect(pbr.totalTex, `${label}: total sampled textures`).toBeLessThanOrEqual(GROUND_SAMPLED_TEXTURES)
      expect(pbr.bytes, `${label}: PBR WGSL smaller than procedural`).toBeLessThan(proc.bytes)
    }
  })

  it('lays the Tropic pack on one texture_2d_array inside the #772 budget, and none with the pack off (#926)', () => {
    // The bug this catches: a second biome's pack pushes the ground past the sampled texture
    // limit and the ground fails to compile on a phone, or ?pbrRocks=0 still binds the pack.
    const tiers: [string, 1 | 2, QualityLevel][] = [
      ['Phone Medium (gfx=2)', 1, 2],
      ['Phone High (gfx=3)', 1, 3],
      ['Desktop High (gfx=3)', 2, 3],
      ['Desktop Ultra (gfx=5)', 2, 5],
    ]
    for (const [label, prof, level] of tiers) {
      const proc = buildAlpineGroundWgsl(prof, level, 0, 'tropic')
      const pbr = buildAlpineGroundWgsl(prof, level, 1, 'tropic')
      console.log(`[wgsl-926] Tropic ${label}: generated=${(proc.bytes / 1024).toFixed(1)} KB (${proc.totalTex} tex) -> pack=${(pbr.bytes / 1024).toFixed(1)} KB (${pbr.totalTex} tex, beside=${pbr.beside}, depth=${pbr.depth}) sha=${pbr.hash} generatedSha=${proc.hash}`)
      expect(proc.arrays, `${label}: no pack binding with the pack off`).toBe(0)
      expect(pbr.arrays, `${label}: strictly 1 texture_2d_array binding`).toBe(1)
      expect(pbr.beside, `${label}: beside cascades`).toBeLessThanOrEqual(GROUND_TEXTURES_BESIDE_CASCADES)
      expect(pbr.totalTex, `${label}: total sampled textures`).toBeLessThanOrEqual(GROUND_SAMPLED_TEXTURES)
    }
  })

  it('keeps every other layered world inside the same budget at its smallest and largest tier (#926)', () => {
    // The bug this catches: a world that already paints more (Mars, lava banks) has no texture left for its pack.
    for (const world of ['mire', 'mars', 'volcanic', 'desert'] as const) {
      for (const [prof, level] of [[1, 2], [2, 5]] as [1 | 2, QualityLevel][]) {
        const generated = buildAlpineGroundWgsl(prof, level, 0, world), pbr = buildAlpineGroundWgsl(prof, level, 1, world)
        console.log(`[wgsl-926] ${world} ${prof === 1 ? 'Phone Medium' : 'Desktop Ultra'}: ${(pbr.bytes / 1024).toFixed(1)} KB (${pbr.totalTex} tex, beside=${pbr.beside}, depth=${pbr.depth}), pack reads ${pbr.packReads}; generated ${generated.totalTex} tex`)
        // Volcanic's lava banks are an array texture of their own, so count what the pack adds.
        expect(pbr.arrays - generated.arrays, `${world}: one pack binding`).toBe(1)
        expect(pbr.beside, `${world}: beside cascades`).toBeLessThanOrEqual(world === 'volcanic' ? LAVA_PACK_TEXTURES_BESIDE_CASCADES : GROUND_TEXTURES_BESIDE_CASCADES)
        expect(pbr.totalTex, `${world}: total sampled textures`).toBeLessThanOrEqual(GROUND_SAMPLED_TEXTURES)
      }
    }
  })

  it('leaves a lava world its generated ground on a computer with no texture to spare, and says so (#926)', () => {
    // The bug this catches: Volcanic at Ultra asks for one texture too many and no ground is drawn at all.
    for (const granted of [16, 17]) {
      const generated = buildAlpineGroundWgsl(2, 5, 0, 'volcanic', false, granted), pack = buildAlpineGroundWgsl(2, 5, 1, 'volcanic', false, granted)
      expect(pack.arrays, `granted ${granted}: no pack bound`).toBe(generated.arrays)
      expect(pack.totalTex, `granted ${granted}: fits`).toBeLessThanOrEqual(granted)
      expect(groundReportLine()).toContain(`this device granted ${granted}`)
    }
    buildAlpineGroundWgsl(2, 5, 1, 'volcanic')
    expect(groundReportLine()).toContain('volcanic photographs')
    expect(groundReportLine()).toContain(`${GROUND_SAMPLED_TEXTURES} textures per shader granted`)
  })

  it('keeps the pack in the ground colour when the grass shade is installed after the world (#926)', () => {
    // The bug this catches: the game sets the world first and the grass shade second, and that
    // second step rebuilt the colour alone. The photographs vanished and only their normals stayed.
    for (const [prof, level] of [[1, 2], [2, 3]] as [1 | 2, QualityLevel][]) {
      const asInGame = buildAlpineGroundWgsl(prof, level, 1, 'tropic')
      const shadeFirst = buildAlpineGroundWgsl(prof, level, 1, 'tropic', true)
      console.log(`[wgsl-926] pack in the colour: world then shade ${asInGame.packColour}, shade then world ${shadeFirst.packColour}`)
      expect(asInGame.packColour).toBe(true)
      expect(shadeFirst.packColour).toBe(true)
    }
  })

  it('compiles valid WGSL for shoreline boulders and glacial erratics in both PBR and procedural modes', () => {
    const shoreGeo = buildShoreStoneGeometry(SHORE_DETAIL.boulderFine, 0, 0)
    // ShoreBoulders attaches these per instance when it builds the batch.
    shoreGeo.setAttribute('aStoneSite', new T.InstancedBufferAttribute(new Float32Array(4), 4))
    const errGeo = buildGlacialErraticGeometry(0, 1)
    try {
      for (const mode of [1, 0] as const) {
        params.set(terrainPbrRocks.def.id, mode)
        flashSwitches.pbrRocks0 = false
        const shoreMat = createShoreBoulderMaterial()
        const errMat = createGlacialErraticMaterial()
        const shoreMesh = new T.InstancedMesh(shoreGeo, shoreMat, 1)
        expect(validateShaderMesh(shoreMesh), `shore mode=${mode}`).toEqual([])
        shoreMesh.dispose()
        expect(validateShaderMesh(new T.Mesh(errGeo, errMat)), `erratic mode=${mode}`).toEqual([])
        shoreMat.dispose()
        errMat.dispose()
      }
    } finally {
      shoreGeo.dispose()
      errGeo.dispose()
    }
  })
})
