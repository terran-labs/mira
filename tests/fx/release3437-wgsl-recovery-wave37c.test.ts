import { afterEach, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { nodeObject, uniform, vec3 } from 'three/tsl'
import { params } from '../../shared/params'
import { qualityLevel, qualityProfile } from '../../src/core/quality'
import { canonicalizeWgsl } from '../../src/core/shaderModuleCache'
import { createLavaMaterial } from '../../src/fx/material'
import { applyPlanet } from '../../src/world/planets'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { Clipmap, clipmapLayoutFor } from '../../src/world/water/clipmap'
import { Underwater, waterSurfaceMaterials } from '../../src/world/water/underwater'
import { fadeGlowWithWater } from '../../src/world/water/glowSight'
import { applyCurve } from '../../src/world/curve'
import { applyFireBlend, dustSprite } from '../../src/vehicles/effects/sprites'
import { ParticleBatch } from '../../src/vehicles/effects/ParticleBatch'
import { RibbonBatch } from '../../src/vehicles/effects/RibbonBatch'
import { MiraBuggySkin } from '../../src/vehicles/skins/MiraBuggySkin'
import { DETAIL_HYSTERESIS, detailDistances, type VehicleDetail } from '../../src/vehicles/skins/mergeStatic'
import { roleOf, showroomSourcesOf } from '../../src/vehicles/skins/showroom'
import { heightFog, leanAirTransmittance, shortFxAirTransmittance, weatherFog } from '../../src/world/weather/fog'
import { createFogBanks } from '../../src/world/weather/fogBanks'
import { HORIZON_BALANCED_A, horizonBlendWeight } from '../../src/world/weather/horizonBlend'
import { atmoLive } from '../../src/world/sky/planetaryAtmo'
import type { Game } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'
import { shaderScopeErrors } from '../lib/shaderScope'
import { airVolumeOf } from '../../src/world/weather/airVolume'

// Observe generation of the transmitted RGB operand, rather than presence of a
// fog texture or a function declaration elsewhere in the shader.
class ObservedTransmission extends T.Node {
  constructor(private readonly transmission: T.Node, private readonly observe: (object: T.Object3D) => void) {
    super('vec3')
  }

  override generate(builder: T.NodeBuilder & { getShaderStage(): string }, output?: string | null) {
    if (builder.getShaderStage() === 'fragment') this.observe(builder.object)
    return this.transmission.build(builder, output) as string
  }
}

function buildSharedScene(
  meshes: T.Object3D[],
  Builder: typeof T.WGSLNodeBuilder | typeof T.GLSLNodeBuilder,
  f16: boolean,
  liquid: 'water' | 'lava',
  observeAir?: (object: T.Object3D) => void,
): { vs: string; fs: string; usesFogBankMap: boolean; usesAirVolume: boolean }[] {
  const renderer = new T.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = (name: string) => f16 && name === 'shader-f16'
  ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
  const scene = new T.Scene()
  const camera = new T.PerspectiveCamera()
  const sky = new T.HemisphereLight()
  const terrain = {
    size: 2048,
    heightAt: () => -20,
    liquidKindAt: () => liquid,
    liquidHeightAt: () => 0,
  } as unknown as Terrain
  const banks = createFogBanks(terrain)
  const fogBankTexture = banks.input.map.value as T.Texture
  const fogColor = uniform(new T.Color(0x6ea0cc))
  const sunDir = new T.Vector3(0.4, 0.6, 0.5).normalize()
  const sunCol = new T.Color(1, 0.96, 0.9)
  const haze = heightFog(
    fogColor,
    uniform(0.0002),
    { direction: () => sunDir, color: () => sunCol, sky: () => sky.color, fxColor: fogColor },
    banks.input,
  )
  const airAt = haze.airAt
  if (observeAir && airAt) {
    haze.airAt = (point, scatter) => {
      const air = airAt(point, scatter)
      return { ...air, transmit: nodeObject(new ObservedTransmission(air.transmit, observeAir)) }
    }
  }
  scene.fogNode = weatherFog(haze)
  const volumeTexture = airVolumeOf(haze)?.target.texture
  const uw = new Underwater({ scene, camera } as unknown as Game, terrain)
  const parents = meshes.map(mesh => mesh.parent)
  scene.add(...meshes, sky)
  try {
    return meshes.map((m) => {
      const b = new Builder(m as unknown as T.Mesh, renderer) as unknown as {
        getBindings(): Array<{ bindings: Array<{ texture?: T.Texture }> }>
        scene: T.Scene; camera: T.Camera; lightsNode: T.LightsNode; fogNode: unknown; build(): void; vertexShader: string; fragmentShader: string
      }
      b.scene = scene
      b.camera = camera
      b.lightsNode = new T.LightsNode().setLights([sky])
      b.fogNode = scene.fogNode
      b.build()
      const bound = (texture: T.Texture | undefined) => Boolean(texture) && b.getBindings().some(group =>
        group.bindings.some(binding => binding.texture === texture))
      // Shared air arrives either per pixel (the fog bank map is bound) or from the air volume (#771).
      return { vs: b.vertexShader, fs: b.fragmentShader, usesFogBankMap: bound(fogBankTexture), usesAirVolume: bound(volumeTexture) }
    })
  } finally {
    scene.remove(...meshes)
    meshes.forEach((mesh, i) => parents[i]?.add(mesh))
    uw.dispose()
    banks.dispose()
  }
}

describe('Wave 37C release-3437 WGSL recovery (#151/#445)', () => {
  afterEach(() => {
    params.set(qualityProfile.def.id, qualityProfile.def.default)
    params.set(qualityLevel.def.id, qualityLevel.def.default)
    applyPlanet('archipelago', 4)
  })

  it('deduplicates lavaSea and lavaRiver into byte-identical WGSL and factors #685 lavaShoreChill', () => {
    const sea = createLavaMaterial({ shoreline: true, far: true, clipmap: true })
    const river = createLavaMaterial({ river: true, shoreline: true, confluence: true })
    const clip = new Clipmap(clipmapLayoutFor(3), sea.material)
    const seaMesh = clip.group.children[0] as T.Mesh

    const rg = new T.PlaneGeometry(10, 10)
    rg.deleteAttribute('normal')
    const n = rg.attributes.position.count
    rg.setAttribute('flowSpeed', new T.BufferAttribute(new Float32Array(n), 1))
    rg.setAttribute('edge', new T.BufferAttribute(new Float32Array(n).fill(1), 1))
    rg.setAttribute('confluence', new T.BufferAttribute(new Float32Array(n * 2).fill(1), 2))
    const riverMesh = new T.Mesh(rg, river.material)

    try {
      const [seaW, rivW] = buildSharedScene([seaMesh, riverMesh], T.WGSLNodeBuilder, true, 'lava')
      const [seaG, rivG] = buildSharedScene([seaMesh, riverMesh], T.GLSLNodeBuilder, false, 'lava')
      if (process.env.MIRA_REPORT_FOG_SHADER_BYTES) {
        const bytes = (shader: { fs: string }) => Buffer.byteLength(shader.fs)
        console.log(`distance fog shader bytes: sea WGSL=${bytes(seaW)}, river WGSL=${bytes(rivW)}, sea GLSL=${bytes(seaG)}, river GLSL=${bytes(rivG)}`)
      }

      expect(shaderScopeErrors(seaW.vs, seaW.fs, 'wgsl'), 'lavaSea wgsl').toEqual([])
      expect(shaderScopeErrors(rivW.vs, rivW.fs, 'wgsl'), 'lavaRiver wgsl').toEqual([])
      expect(shaderScopeErrors(seaG.vs, seaG.fs, 'glsl'), 'lavaSea glsl').toEqual([])
      expect(shaderScopeErrors(rivG.vs, rivG.fs, 'glsl'), 'lavaRiver glsl').toEqual([])

      // Byte-identical raw AND canonical WGSL across both sequential builds -> 1 shared WebGPU pipeline.
      expect(seaW.fs).toBe(rivW.fs)
      expect(canonicalizeWgsl(seaW.fs)).toBe(canonicalizeWgsl(rivW.fs))
      expect(canonicalizeWgsl(seaW.vs)).toBe(canonicalizeWgsl(rivW.vs))

      // #685 shoreline chill apron factored into one pure helper (zero closed-over render.nodeUniformN).
      expect((seaW.fs.match(/\bfn\s+lavaShoreChill\b/g) ?? []).length).toBe(1)
      const chillStart = seaW.fs.indexOf('fn lavaShoreChill')
      const chillEnd = seaW.fs.indexOf('\nfn ', chillStart + 10)
      const chillBody = seaW.fs.slice(chillStart, chillEnd > 0 ? chillEnd : undefined)
      expect(chillBody).not.toContain('render.nodeUniform')
      // Provisional size tripwire: 77,889 measured bytes rounded up to 78,000.
      // Unexpected growth can slow compilation on first world entry, especially on phones.
      // This threshold does not measure a device limit. Keep the exact deduplication check above.
      expect(Buffer.byteLength(seaW.fs)).toBeLessThanOrEqual(78_000)
      expect(seaW.vs).toBe(rivW.vs)
      for (const shader of [seaW, rivW, seaG, rivG]) expect(shader.usesFogBankMap).toBe(true)
    } finally {
      rg.dispose()
      sea.material.dispose()
      river.material.dispose()
    }
  })

  it('uses shared air for basic, sprite, water and lit materials on both renderers', () => {
    const geo = new T.BoxGeometry(1, 1, 1)
    const basicMat = new T.MeshBasicNodeMaterial({ color: 0xffaa44 })
    const spriteMat = new T.SpriteNodeMaterial({ color: 0xffaa44, transparent: true })
    spriteMat.positionNode = vec3(12, 25, 50)
    applyCurve(spriteMat)
    const fireMat = new T.SpriteNodeMaterial({ color: 0xffaa44 })
    applyFireBlend(fireMat)
    const additiveMat = spriteMat.clone()
    additiveMat.blending = T.AdditiveBlending
    applyCurve(additiveMat)
    const glowMat = fadeGlowWithWater(new T.MeshBasicNodeMaterial({
      color: 0xffaa44, transparent: true, blending: T.AdditiveBlending,
    }), 'additive')
    const fogDisabled = new T.MeshBasicNodeMaterial({ color: 0xffaa44, fog: false })
    const pointsMat = new T.PointsNodeMaterial({ color: 0xffaa44 })
    const waterMat = new T.MeshBasicNodeMaterial({ color: 0x2266aa, transparent: true })
    waterSurfaceMaterials.add(waterMat)
    const fxLitMat = new T.MeshStandardNodeMaterial({ color: 0x336644 })
    fxLitMat.userData.leanFog = 'fx'
    const vehMat = new T.MeshStandardNodeMaterial({ color: 0x336699 })
    vehMat.userData.leanFog = 'vehicle'
    const uwMat = new T.MeshStandardNodeMaterial({ color: 0x336699 })
    uwMat.userData.leanFog = 'underwater'

    const objs = [
      new T.Mesh(geo, basicMat),
      new T.Mesh(geo, spriteMat),
      new T.Points(geo, pointsMat),
      new T.Mesh(geo, waterMat),
      new T.Mesh(geo, fxLitMat),
      new T.Mesh(geo, vehMat),
      new T.Mesh(geo, uwMat),
      new T.Mesh(geo, fireMat),
      new T.Mesh(geo, glowMat),
      new T.Mesh(geo, additiveMat),
      new T.Mesh(geo, fogDisabled),
    ]
    try {
      const wgsls = buildSharedScene(objs, T.WGSLNodeBuilder, true, 'water')
      const glsls = buildSharedScene(objs, T.GLSLNodeBuilder, false, 'water')
      for (let i = 0; i < objs.length; i++) {
        expect(shaderScopeErrors(wgsls[i].vs, wgsls[i].fs, 'wgsl'), `wgsl[${i}]`).toEqual([])
        expect(shaderScopeErrors(glsls[i].vs, glsls[i].fs, 'glsl'), `glsl[${i}]`).toEqual([])
      }

      // Unrelated liquid or material textures cannot satisfy this check.
      for (const shaders of [wgsls, glsls]) {
        for (const shader of shaders.slice(0, -1)) expect(shader.usesFogBankMap || shader.usesAirVolume).toBe(true)
        expect(shaders.at(-1)?.usesFogBankMap || shaders.at(-1)?.usesAirVolume).toBe(false)
        // The water surface keeps the per-pixel air; every small thing reads the volume (#771).
        expect(shaders[3].usesFogBankMap).toBe(true)
        expect(shaders[3].usesAirVolume).toBe(false)
        for (const i of [0, 1, 2, 4, 5, 6, 7, 8, 9]) expect(shaders[i].usesAirVolume, `reader ${i}`).toBe(true)
      }
      const additive = wgsls.at(-2)!
      expect(wgsls[1].fs).not.toContain('aerialLightF16')
      expect(additive.fs).not.toContain('aerialLightF16')
      if (process.env.MIRA_REPORT_FOG_SHADER_BYTES) {
        console.log(`curved sprite WGSL bytes: alpha=${Buffer.byteLength(wgsls[1].fs)}, additive=${Buffer.byteLength(additive.fs)}`)
      }
    } finally {
      geo.dispose()
      for (const m of [basicMat, spriteMat, pointsMat, waterMat, fxLitMat, vehMat, uwMat, fireMat, glowMat, additiveMat, fogDisabled]) m.dispose()
    }
  })

  it('transmits near and far Buggy bodies, pooled smoke, and additive vehicle trails through shared air', async () => {
    const detailCallbacks = new Set<VehicleDetail>()
    const owner = new T.Group()
    owner.userData.registerVehicleDetail = (callback: VehicleDetail) => {
      detailCallbacks.add(callback)
      return () => detailCallbacks.delete(callback)
    }
    const buggy = new MiraBuggySkin()
    owner.add(buggy.object)
    const smoke = new ParticleBatch(4, dustSprite)
    const trail = new RibbonBatch(4, undefined, true, 1, { facing: true, keepLive: true })
    try {
      await buggy.ready
      const paintedBodyAt = (distance: number, label: string): T.Mesh => {
        for (const callback of detailCallbacks) callback(distance, true, 2)
        const bodies: T.Mesh[] = []
        buggy.object.traverseVisible(object => {
          if (object instanceof T.Mesh && showroomSourcesOf(object)?.some(source => roleOf(source) === 'paint')) {
            bodies.push(object)
          }
        })
        expect(bodies, label).toHaveLength(1)
        return bodies[0]!
      }
      const near = paintedBodyAt(0, 'near painted Buggy body')
      const far = paintedBodyAt(detailDistances().far * (1 + DETAIL_HYSTERESIS) + 1, 'far painted Buggy body')
      expect(far).not.toBe(near)
      expect(far.geometry).not.toBe(near.geometry)
      const draws = {
        'near Buggy': near, 'far Buggy': far, 'pooled smoke': smoke.mesh, 'additive trail': trail.mesh,
      }
      const transmitted = new Set<T.Object3D>()
      const shaders = buildSharedScene(Object.values(draws), T.WGSLNodeBuilder, true, 'lava', object => transmitted.add(object))
      // Each draw takes the air's transmittance in its own shader or from the air volume (#771).
      Object.entries(draws).forEach(([label, draw], i) => expect(transmitted.has(draw) || shaders[i].usesAirVolume, label).toBe(true))
    } finally {
      trail.dispose()
      smoke.dispose()
      buggy.dispose()
    }
  })

  it('matches leanAirTransmittance exactly at camera altitude (to.y === from.y)', () => {
    const prevAtmo = atmoLive.on
    try {
      for (const planetary of [false, true]) {
        for (const camY of [0, 45, 240]) {
          for (const dist of [0, 15, 60, 120, 400]) {
            const h = { density: 0.0024, height: 35, sea: 0 }
            const uniformDensity = 0.0004
            const aerialHeight = 1600
            const horizonBlend = horizonBlendWeight()
            const above = Math.max(camY - h.sea, -5)
            const camFog = {
              x: h.density * Math.exp(-above / h.height),
              y: uniformDensity * (planetary ? Math.exp(-above / aerialHeight) : 1),
              z: 1 - HORIZON_BALANCED_A.terrainLowHazeDamp * horizonBlend,
            }
            const ref = leanAirTransmittance(
              h,
              { x: 0, y: camY, z: 0 },
              { x: dist, y: camY, z: 0 },
              { uniformDensity, planetary, aerialHeight, horizonBlend },
            )
            const fast = shortFxAirTransmittance(camFog, dist)
            expect(fast).toBeCloseTo(ref, 5)
          }
        }
      }

      // Live fxFog.camFog uniform update produces the expected camera-altitude values.
      atmoLive.on = 1
      const fogCol = uniform(new T.Color(0x6ea0cc))
      const uniDens = uniform(0.0003)
      const layers = heightFog(fogCol, uniDens)
      const cam = new T.PerspectiveCamera()
      cam.position.set(0, 80, 0)
      cam.updateMatrixWorld(true)
      const camFogNode = layers.fxFog!.camFog as { update?(f: unknown): void; value: T.Vector3 }
      camFogNode.update?.({ camera: cam, renderId: 42 })
      expect(camFogNode.value.x).toBeGreaterThanOrEqual(0)
      expect(camFogNode.value.y).toBeGreaterThan(0)
      expect(camFogNode.value.y).toBeLessThan(0.0003)
      expect(camFogNode.value.z).toBeCloseTo(1 - HORIZON_BALANCED_A.terrainLowHazeDamp * horizonBlendWeight(), 6)
    } finally {
      atmoLive.on = prevAtmo
    }
  })

  it('hoists Kalraith obsidian province mask to vKalraithObs vertex varying cleanly on Volcanic terrain', () => {
    params.set(qualityProfile.def.id, 1)
    params.set(qualityLevel.def.id, 3)

    const makeTerrain = (planet: 'volcanic' | 'archipelago', lava: boolean) => {
      applyPlanet(planet, 4)
      const ts = currentTerrainSettings()
      const tm = createTerrainMaterial()
      tm.setLook(ts.look, lava, lava, 99999)
      const g = new T.PlaneGeometry(10, 10)
      const n = g.attributes.position.count
      g.setAttribute('road', new T.BufferAttribute(new Float32Array(n), 1))
      g.setAttribute('cavity', new T.BufferAttribute(new Float32Array(n), 1))
      g.setAttribute('volcanic', new T.BufferAttribute(new Float32Array(n), 1))
      return { tm, mesh: new T.Mesh(g, tm.material), dispose: () => { g.dispose(); tm.dispose() } }
    }

    const volc = makeTerrain('volcanic', true)
    const arch = makeTerrain('archipelago', false)
    try {
      const [volcW] = buildSharedScene([volc.mesh], T.WGSLNodeBuilder, true, 'lava')
      const [volcG] = buildSharedScene([volc.mesh], T.GLSLNodeBuilder, false, 'lava')
      const [archW] = buildSharedScene([arch.mesh], T.WGSLNodeBuilder, true, 'water')
      const [archG] = buildSharedScene([arch.mesh], T.GLSLNodeBuilder, false, 'water')

      expect(shaderScopeErrors(volcW.vs, volcW.fs, 'wgsl'), 'volcanic wgsl').toEqual([])
      expect(shaderScopeErrors(volcG.vs, volcG.fs, 'glsl'), 'volcanic glsl').toEqual([])
      expect(shaderScopeErrors(archW.vs, archW.fs, 'wgsl'), 'arch wgsl').toEqual([])
      expect(shaderScopeErrors(archG.vs, archG.fs, 'glsl'), 'arch glsl').toEqual([])

      expect(volcW.vs).toContain('vKalraithObs')
      expect(volcW.fs).toContain('vKalraithObs')
      expect(archW.vs).not.toContain('vKalraithObs')
    } finally {
      volc.dispose()
      arch.dispose()
    }
  })
})
