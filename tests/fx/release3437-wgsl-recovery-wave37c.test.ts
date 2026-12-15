import { afterEach, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { uniform } from 'three/tsl'
import { params } from '../../shared/params'
import { qualityLevel, qualityProfile } from '../../src/core/quality'
import { canonicalizeWgsl } from '../../src/core/shaderModuleCache'
import { createLavaMaterial } from '../../src/fx/material'
import { applyPlanet } from '../../src/world/planets'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { Clipmap, clipmapLayoutFor } from '../../src/world/water/clipmap'
import { Underwater, waterSurfaceMaterials } from '../../src/world/water/underwater'
import { heightFog, leanAirTransmittance, shortFxAirTransmittance, weatherFog } from '../../src/world/weather/fog'
import { createFogBanks } from '../../src/world/weather/fogBanks'
import { HORIZON_BALANCED_A, horizonBlendWeight } from '../../src/world/weather/horizonBlend'
import { atmoLive } from '../../src/world/sky/planetaryAtmo'
import type { Game } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'
import { shaderScopeErrors } from '../lib/shaderScope'

function buildSharedScene(
  meshes: T.Object3D[],
  Builder: typeof T.WGSLNodeBuilder | typeof T.GLSLNodeBuilder,
  f16: boolean,
  liquid: 'water' | 'lava',
): { vs: string; fs: string }[] {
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
  const fogColor = uniform(new T.Color(0x6ea0cc))
  const sunDir = new T.Vector3(0.4, 0.6, 0.5).normalize()
  const sunCol = new T.Color(1, 0.96, 0.9)
  const haze = heightFog(
    fogColor,
    uniform(0.0002),
    { direction: () => sunDir, color: () => sunCol, sky: () => sky.color, fxColor: fogColor },
    banks.input,
  )
  scene.fogNode = weatherFog(haze)
  const uw = new Underwater({ scene, camera } as unknown as Game, terrain)
  scene.add(...meshes, sky)
  try {
    return meshes.map((m) => {
      const b = new Builder(m as unknown as T.Mesh, renderer) as unknown as {
        scene: T.Scene; camera: T.Camera; lightsNode: T.LightsNode; fogNode: unknown; build(): void; vertexShader: string; fragmentShader: string
      }
      b.scene = scene
      b.camera = camera
      b.lightsNode = new T.LightsNode().setLights([sky])
      b.fogNode = scene.fogNode
      b.build()
      return { vs: b.vertexShader, fs: b.fragmentShader }
    })
  } finally {
    scene.remove(...meshes)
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
    rg.setAttribute('edge', new T.BufferAttribute(new Float32Array(n).fill(1), 1))
    rg.setAttribute('confluence', new T.BufferAttribute(new Float32Array(n * 2).fill(1), 2))
    const riverMesh = new T.Mesh(rg, river.material)

    try {
      const [seaW, rivW] = buildSharedScene([seaMesh, riverMesh], T.WGSLNodeBuilder, true, 'lava')
      const [seaG, rivG] = buildSharedScene([seaMesh, riverMesh], T.GLSLNodeBuilder, false, 'lava')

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
      expect(seaW.fs.length).toBeLessThan(59_000)
      expect(seaW.vs).toBe(rivW.vs)
      // Full height-aware meanExp retained on lavaSurfaceMaterials.
      expect(seaW.fs).toContain('meanExp')
    } finally {
      rg.dispose()
      sea.material.dispose()
      river.material.dispose()
    }
  })

  it('uses lightweight CPU-hoisted camFog for short-range unlit FX while keeping full leanAirKeepFn on vehicle, underwater, water, and leanFog=fx', () => {
    const geo = new T.BoxGeometry(1, 1, 1)
    const basicMat = new T.MeshBasicNodeMaterial({ color: 0xffaa44 })
    const spriteMat = new T.SpriteNodeMaterial({ color: 0xffaa44, transparent: true })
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
    ]
    try {
      const wgsls = buildSharedScene(objs, T.WGSLNodeBuilder, true, 'water')
      const glsls = buildSharedScene(objs, T.GLSLNodeBuilder, false, 'water')
      for (let i = 0; i < objs.length; i++) {
        expect(shaderScopeErrors(wgsls[i].vs, wgsls[i].fs, 'wgsl'), `wgsl[${i}]`).toEqual([])
        expect(shaderScopeErrors(glsls[i].vs, glsls[i].fs, 'glsl'), `glsl[${i}]`).toEqual([])
      }

      // Short-range unlit FX/sprite/points omit meanExp and stay ultra-lean (< 4 KB WGSL FS).
      expect(wgsls[0].fs).not.toContain('meanExp')
      expect(wgsls[1].fs).not.toContain('meanExp')
      expect(wgsls[2].fs).not.toContain('meanExp')
      expect(wgsls[0].fs.length).toBeLessThan(4_200)
      expect(wgsls[1].fs.length).toBeLessThan(2_600)
      expect(wgsls[2].fs.length).toBeLessThan(2_600)

      // Full height-aware leanAirKeepFn preserved on waterSurface, leanFog='fx', 'vehicle', 'underwater'.
      expect(wgsls[3].fs).toContain('meanExp')
      expect(wgsls[4].fs).toContain('meanExp')
      expect(wgsls[5].fs).toContain('meanExp')
      expect(wgsls[6].fs).toContain('meanExp')
    } finally {
      geo.dispose()
      for (const m of [basicMat, spriteMat, pointsMat, waterMat, fxLitMat, vehMat, uwMat]) m.dispose()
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
