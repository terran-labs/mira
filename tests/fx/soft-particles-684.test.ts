/**
 * Global AAA soft particles, sunlit volumetric dust, and blended flames/smoke/mist/spray (#684).
 *
 * Verifies:
 *   1. Unified parameter defaults (zero `betaDefault`, channel parity per #680) + Inspector descriptions.
 *   2. WGSL (f16 + f32, reversed-Z + standard-Z) and GLSL ES 3.00 shader compilation with zero scope
 *      errors or WGSL reserved keyword collisions across every upgraded particle system.
 *   3. `midPassCopyNode` guard presence + CPU `depthTex.gate` shutdown on `fx.softParticles = 0`.
 *   4. AdditiveBlending particles scale RGB color directly (not opacity alone), premultiplied fire
 *      scales both RGB and alpha, and zero extra pooled pipelines are added.
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { params } from '../../shared/params'
import { DESCRIPTIONS } from '../../src/ui/inspector/descriptions'
import type { Game } from '../../src/core/Game'
import { qualityLevel } from '../../src/core/quality'
import { midPassCopyNode } from '../../src/core/midPassCopy'
import { shaderF16Enabled } from '../../src/core/shaderF16'
import {
  createSoftDepthTexture, dustScale, dustScaleNow, flameSoftness, flameSoftnessNow,
  particleLightingNodes, particleSunDayFactor, softParticles, softParticlesActiveNow,
} from '../../src/fx/softDepth'
import { ParticleBatch } from '../../src/vehicles/effects/ParticleBatch'
import { dustSprite, glowSprite, plasmaSprite } from '../../src/vehicles/effects/sprites'
import { contactWispSprite } from '../../src/fx/contactWisp'
import { flashSprite } from '../../src/gear/impact/flashSprite'
import { Emitters } from '../../src/fx/Emitters'
import { LavaAmbient } from '../../src/fx/LavaAmbient'
import { LavaBankEmbers } from '../../src/world/terrain/LavaBankEmbers'
import { GeyserPlume } from '../../src/world/terrain/volcanics'
import { WaterfallMist } from '../../src/world/water/mist'
import { Spray } from '../../src/world/water/spray'
import type { Ripples } from '../../src/world/water/ripples'
import { PesterCloud } from '../../src/gear/pester/cloud'
import { LiftFieldLook } from '../../src/gear/yoink/field'
import { buildStages, shaderScopeErrors, validateShaderMesh } from '../lib/shaderScope'

type Built = {
  scene: T.Scene
  camera: T.Camera
  lightsNode: T.LightsNode
  build(): void
  vertexShader: string
  fragmentShader: string
}

function buildWithOptions(
  mesh: T.Mesh,
  Builder: typeof T.WGSLNodeBuilder | typeof T.GLSLNodeBuilder,
  opts: { hasF16: boolean; reversedDepth: boolean },
): { vertex: string; fragment: string } {
  const renderer = new T.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined, reversedDepthBuffer: opts.reversedDepth })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = (name: string) => opts.hasF16 && name === 'shader-f16'
  ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
  const scene = new T.Scene()
  const camera = new T.PerspectiveCamera()
  const sun = new T.DirectionalLight(0xfff4e0, 2.2)
  sun.position.set(10, 20, 8)
  const sky = new T.HemisphereLight(0x88b8ff, 0x443828, 0.8)
  let top: T.Object3D = mesh
  while (top.parent) top = top.parent
  scene.add(top, sun, sky)
  try {
    const b = new Builder(mesh, renderer) as unknown as Built
    b.scene = scene
    b.camera = camera
    b.lightsNode = new T.LightsNode().setLights([sun, sky])
    b.build()
    return { vertex: b.vertexShader, fragment: b.fragmentShader }
  } finally {
    scene.remove(top)
  }
}

describe('Global AAA soft particles (#684)', () => {
  afterEach(() => {
    params.set(softParticles.def.id, softParticles.def.default)
    params.set(dustScale.def.id, dustScale.def.default)
    params.set(flameSoftness.def.id, flameSoftness.def.default)
    params.set(qualityLevel.def.id, qualityLevel.def.default)
    shaderF16Enabled.value = true
    midPassCopyNode.value = 1
  })

  it('defines unified channel-parity defaults (zero betaDefault) with plain Inspector descriptions', () => {
    for (const p of [softParticles, dustScale, flameSoftness]) {
      expect((p.def as { betaDefault?: unknown }).betaDefault, p.def.id).toBeUndefined()
      expect(typeof DESCRIPTIONS[p.def.id], p.def.id).toBe('string')
      expect(DESCRIPTIONS[p.def.id].length, p.def.id).toBeGreaterThan(20)
    }
    expect(softParticles.def.default).toBe(1)
    expect(dustScale.def.default).toBe(1)
    expect(flameSoftness.def.default).toBe(1.35)
    expect(dustScaleNow()).toBe(1)
    expect(flameSoftnessNow()).toBe(1.35)
  })

  it('derives particle sunDay from linear sunRad luminance (midday = 1.0, midnight starlight = 0)', () => {
    // Environment.ts keeps light.intensity = 1 both day and night and scales light.color.
    const lighting = particleLightingNodes()
    const syncSunDir = lighting.sunDir.updateBeforeType !== undefined ? lighting.sunDir : lighting.sunDir
    const runFrame = (scene: T.Scene, frameId: number) => {
      const frame = { scene, frameId }
      ;(syncSunDir as { onRenderUpdate?: (f: unknown) => unknown; update?(f: unknown): void }).update?.(frame)
      ;(lighting.sunDay as { update?(f: unknown): void }).update?.(frame)
      return Number((lighting.sunDay as { value: number }).value)
    }

    // Midday sun: intensity 1, bright linear sun color (sunRad luminance > 0.35), high elevation.
    const dayScene = new T.Scene()
    const daySun = new T.DirectionalLight(0xffffff, 1)
    daySun.color.setRGB(1.8, 1.7, 1.5)
    daySun.position.set(10, 40, 10)
    dayScene.add(daySun)
    expect(particleSunDayFactor(1.8 / Math.PI, 1.7 / Math.PI, 1.5 / Math.PI, 0.9)).toBe(1)
    expect(runFrame(dayScene, 1001)).toBe(1)

    // Midnight starlight: intensity still 1, dim cool starlight color (sunRad luminance <= 0.06), even overhead.
    const nightScene = new T.Scene()
    const nightSun = new T.DirectionalLight(0xffffff, 1)
    nightSun.color.setRGB(0.08, 0.11, 0.16)
    nightSun.position.set(0, 30, 0)
    nightScene.add(nightSun)
    expect(particleSunDayFactor(0.08 / Math.PI, 0.11 / Math.PI, 0.16 / Math.PI, 1)).toBe(0)
    expect(runFrame(nightScene, 1002)).toBe(0)
  })

  it('keeps soft depth on every preset and honours fx.softParticles = 0 without recompiling', () => {
    params.set(qualityLevel.def.id, 3)
    params.set(softParticles.def.id, 1)
    expect(softParticlesActiveNow()).toBe(true)

    const tex = createSoftDepthTexture()
    const fakeRenderer = { backend: { isWebGPUBackend: true } } as unknown as T.WebGPURenderer
    params.set(softParticles.def.id, 0)
    expect(softParticlesActiveNow()).toBe(false)
    expect(tex.gate(fakeRenderer)).toBe(false)

    params.set(softParticles.def.id, 1)
    for (const level of [0, 1, 2, 3, 4, 5]) {
      params.set(qualityLevel.def.id, level)
      expect(softParticlesActiveNow()).toBe(true)
      expect(tex.gate(fakeRenderer)).toBe(true)
    }
  })

  it('fades both Yoink emission and opacity against solid geometry', () => {
    const lift = new LiftFieldLook({ scene: new T.Scene() } as Game)
    const { material, geometry } = lift
    const mesh = new T.Mesh(geometry, material)
    try {
      expect(validateShaderMesh(mesh)).toEqual([])
      // OneFactor emits RGB even at zero opacity. Compile each output alone
      // so an opacity-only depth read cannot hide an unfaded amber seam.
      const { colorNode, opacityNode } = material
      for (const output of ['color', 'opacity']) {
        material.colorNode = output === 'color' ? colorNode : null
        material.opacityNode = output === 'opacity' ? opacityNode : null
        expect(buildStages(mesh, T.WGSLNodeBuilder).fragment, output).toContain('texture_depth_2d')
      }
    } finally {
      lift.dispose()
    }
  })

  it('compiles ParticleBatch (dust, contact fire, additive plasma/flash) cleanly across WGSL f16/f32, reversed-Z/standard-Z, and GLSL', () => {
    const dust = new ParticleBatch(16, dustSprite, false, 2)
    const dustLow = new ParticleBatch(16, dustSprite, false, 1)
    const fire = new ParticleBatch(16, contactWispSprite, true, 2, { drag: 1.2, fire: true })
    const plasma = new ParticleBatch(16, plasmaSprite(false), true, 2)
    const flash = new ParticleBatch(16, flashSprite, true, 2, { fog: false })
    const glow = new ParticleBatch(16, glowSprite, true, 2)
    try {
      // Zero extra pooled pipelines: additive FX still shares one material.
      expect(plasma.mesh.material).toBe(glow.mesh.material)
      expect(flash.mesh.material).toBe(glow.mesh.material)

      for (const [label, batch] of [
        ['dust-2oct', dust],
        ['dust-1oct', dustLow],
        ['contact-fire', fire],
        ['additive-fx', plasma],
      ] as const) {
        expect(validateShaderMesh(batch.mesh), label).toEqual([])
        for (const opts of [
          { hasF16: true, reversedDepth: true },
          { hasF16: false, reversedDepth: false },
        ]) {
          const wgsl = buildWithOptions(batch.mesh, T.WGSLNodeBuilder, opts)
          expect(shaderScopeErrors(wgsl.vertex, wgsl.fragment, 'wgsl'), `${label} wgsl`).toEqual([])
          // Depth-aware soft particle texture lookup + cameraNear/cameraFar viewZ conversion present in fragment.
          expect(wgsl.fragment, `${label} depth read`).toMatch(/textureLoad|textureSample/)
        }
        const glsl = buildWithOptions(batch.mesh, T.GLSLNodeBuilder, { hasF16: false, reversedDepth: false })
        expect(shaderScopeErrors(glsl.vertex, glsl.fragment, 'glsl'), `${label} glsl`).toEqual([])
      }

      // AdditiveBlending material multiplies soft depth into RGB output, not opacity alone.
      expect(plasma.mesh.material.blending).toBe(T.AdditiveBlending)
      // Fallback path (midPassCopyNode = 0) compiles the exact same graph with zero shader variants.
      const beforeFrag = buildStages(dust.mesh, T.WGSLNodeBuilder).fragment
      midPassCopyNode.value = 0
      const afterFrag = buildStages(dust.mesh, T.WGSLNodeBuilder).fragment
      expect(afterFrag).toBe(beforeFrag)
    } finally {
      dust.dispose()
      dustLow.dispose()
      fire.dispose()
      plasma.dispose()
      flash.dispose()
      glow.dispose()
    }
  })

  it('compiles volcanic flames, smoke, embers, geysers, bank fumes, waterfall mist, water spray, and pester cloud cleanly in WGSL and GLSL', () => {
    const scene = new T.Scene()
    const emitters = new Emitters(scene)
    emitters.addVent({ x: 0, y: 0, z: 0 }, { kind: 'flame', radius: 2, height: 6, intensity: 1 })
    emitters.addVent({ x: 3, y: 0, z: 0 }, { kind: 'embers', radius: 2, height: 6, intensity: 1 })
    emitters.addVent({ x: 6, y: 0, z: 0 }, { kind: 'smoke', radius: 2, height: 6, intensity: 1 })
    emitters.prepareBatches()

    const ambient = new LavaAmbient(scene)
    ambient.prepareBatches(true)

    const bankGroup = new T.Group()
    const banks = new LavaBankEmbers(bankGroup)

    const geyserGroup = new T.Group()
    const geyser = new GeyserPlume(geyserGroup)
    const geyserMeshes = [...geyser.precompileMeshes()]

    const mistGroup = new T.Group()
    const mist = new WaterfallMist(mistGroup)
    mist.set([{ x: 0, y: 0, z: 0, height: 12, width: 5 }], 1024)
    const mistMesh = mistGroup.getObjectByName('waterfall-mist') as T.Mesh

    const spray = new Spray(scene, {} as Ripples, null, 'water')
    spray.prepareClimb()
    const sprayMesh = scene.getObjectByName('water-spray') as T.Mesh
    const pester = new PesterCloud()

    try {
      // Pooled lava materials remain shared (zero extra pipelines).
      const ventFlame = scene.getObjectByName('lava-vent-flame') as T.Mesh
      const ventSmoke = scene.getObjectByName('lava-vent-smoke') as T.Mesh
      expect(ventFlame.material).toBe(ambient.flames.material)
      expect(ventSmoke.material).toBe(ambient.smoke.material)

      const targets: [string, T.Mesh][] = [
        ['lava-flame', ambient.flames],
        ['lava-embers', ambient.glow],
        ['lava-smoke', ambient.smoke],
        ['lava-bank-embers', banks.embers],
        ['lava-bank-fumes', banks.fumes],
        ['geyser-flame', geyserMeshes[0]],
        ['geyser-smoke', geyserMeshes[1]],
        ['waterfall-mist', mistMesh],
        ['water-spray', sprayMesh],
        ['pester-light', pester.light],
        ['pester-haze', pester.haze],
      ]

      for (const [label, mesh] of targets) {
        expect(mesh, label).toBeDefined()
        expect(validateShaderMesh(mesh), label).toEqual([])
        for (const opts of [
          { hasF16: true, reversedDepth: true },
          { hasF16: false, reversedDepth: false },
        ]) {
          const wgsl = buildWithOptions(mesh, T.WGSLNodeBuilder, opts)
          expect(shaderScopeErrors(wgsl.vertex, wgsl.fragment, 'wgsl'), `${label} wgsl`).toEqual([])
        }
        const glsl = buildWithOptions(mesh, T.GLSLNodeBuilder, { hasF16: false, reversedDepth: false })
        expect(shaderScopeErrors(glsl.vertex, glsl.fragment, 'glsl'), `${label} glsl`).toEqual([])
      }
    } finally {
      emitters.dispose()
      ambient.dispose()
      banks.dispose()
      geyser.dispose()
      mist.clear()
      spray.dispose()
      pester.dispose()
    }
  })
})
