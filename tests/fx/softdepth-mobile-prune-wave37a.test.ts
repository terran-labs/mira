import { afterEach, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { float } from 'three/tsl'
import { params } from '../../shared/params'
import { depthEffectsUnproven, midPassCopyAllowed, setCopyDeviceForTest } from '../../src/core/midPassCopy'
import { particleLightingNodes, softParticleDepthFactor } from '../../src/fx/softDepth'
import { ParticleBatch } from '../../src/vehicles/effects/ParticleBatch'
import { dustSprite, plasmaSprite } from '../../src/vehicles/effects/sprites'
import { contactWispSprite } from '../../src/fx/contactWisp'
import { LavaAmbient } from '../../src/fx/LavaAmbient'
import { LavaBankEmbers } from '../../src/world/terrain/LavaBankEmbers'
import { GeyserPlume } from '../../src/world/terrain/volcanics'
import { WaterfallMist } from '../../src/world/water/mist'
import { Spray } from '../../src/world/water/spray'
import type { Ripples } from '../../src/world/water/ripples'
import { PesterCloud } from '../../src/weapons/pester/cloud'
import { validateShaderMesh } from '../lib/shaderScope'

function buildWgslF16(mesh: T.Mesh): { vertex: string; fragment: string } {
  const renderer = new T.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = (f: string) => f === 'shader-f16'
  ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
  const scene = new T.Scene(), camera = new T.PerspectiveCamera(), sky = new T.HemisphereLight()
  let top: T.Object3D = mesh
  while (top.parent) top = top.parent
  scene.add(top, sky)
  try {
    const b = new T.WGSLNodeBuilder(mesh, renderer) as unknown as {
      scene: T.Scene; camera: T.Camera; lightsNode: T.LightsNode; build(): void; vertexShader: string; fragmentShader: string
    }
    b.scene = scene; b.camera = camera; b.lightsNode = new T.LightsNode().setLights([sky])
    b.build()
    return { vertex: b.vertexShader, fragment: b.fragmentShader }
  } finally {
    scene.remove(top)
  }
}

function fragMain(wgsl: string): string {
  const idx = wgsl.indexOf('fn main(')
  return idx >= 0 ? wgsl.slice(idx) : wgsl
}

describe('Wave 37A mobile softDepth compile-time prune & hoisted dust lighting (#151/#445)', () => {
  afterEach(() => {
    setCopyDeviceForTest(undefined)
    params.set(depthEffectsUnproven.def.id, depthEffectsUnproven.def.default)
  })

  it('prunes GatedViewportDepthTexture and perspectiveDepthToViewZ on mobile/touch while preserving nearFade and desktop full depth reads', () => {
    const buildSet = () => {
      const scene = new T.Scene()
      const dust = new ParticleBatch(16, dustSprite, false, 2)
      const fire = new ParticleBatch(16, contactWispSprite, true, 2, { drag: 1.2, fire: true })
      const additive = new ParticleBatch(16, plasmaSprite(false), true, 2)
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
      const targets: [string, T.Mesh][] = [
        ['dust', dust.mesh],
        ['fire', fire.mesh],
        ['additive', additive.mesh],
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
      return {
        targets,
        dispose: () => {
          dust.dispose(); fire.dispose(); additive.dispose()
          ambient.dispose(); banks.dispose(); geyser.dispose()
          mist.clear(); spray.dispose(); pester.dispose()
        },
      }
    }

    // 1. Mobile/touch: midPassCopyAllowed() === false -> zero depth texture reads across all 14 materials
    setCopyDeviceForTest({ webkit: false, touch: true })
    expect(midPassCopyAllowed()).toBe(false)
    const mobileSizes = new Map<string, number>()
    const mob = buildSet()
    try {
      for (const [label, mesh] of mob.targets) {
        expect(validateShaderMesh(mesh), `mobile ${label}`).toEqual([])
        const wgsl = buildWgslF16(mesh)
        expect(wgsl.fragment, `mobile ${label} no depth read`).not.toMatch(/textureLoad|textureSampleLevel.*depth|viewportDepth/)
        mobileSizes.set(label, wgsl.fragment.length)
      }
    } finally {
      mob.dispose()
    }

    // 2. Touch + explicit gfx.depthEffectsUnproven = true -> compiles full soft-depth read
    params.set(depthEffectsUnproven.def.id, true)
    expect(midPassCopyAllowed()).toBe(true)
    const forcedDust = new ParticleBatch(16, dustSprite, false, 2)
    try {
      expect(validateShaderMesh(forcedDust.mesh), 'forced touch dust').toEqual([])
      const wgsl = buildWgslF16(forcedDust.mesh)
      expect(wgsl.fragment).toMatch(/textureLoad|textureSample/)
    } finally {
      forcedDust.dispose()
    }
    params.set(depthEffectsUnproven.def.id, false)

    // 3. Desktop: midPassCopyAllowed() === true -> full soft-depth reads present and strictly larger than pruned mobile
    setCopyDeviceForTest({ webkit: false, touch: false })
    expect(midPassCopyAllowed()).toBe(true)
    const desk = buildSet()
    try {
      for (const [label, mesh] of desk.targets) {
        expect(validateShaderMesh(mesh), `desktop ${label}`).toEqual([])
        const wgsl = buildWgslF16(mesh)
        expect(wgsl.fragment, `desktop ${label} has depth read`).toMatch(/textureLoad|textureSample/)
        expect(mobileSizes.get(label)!, `${label} mobile < desktop`).toBeLessThan(wgsl.fragment.length - 1000)
      }
    } finally {
      desk.dispose()
    }
  })

  it('preserves nearFade camera-distance fading when includeDepthRead is false', () => {
    const mat = new T.MeshBasicNodeMaterial({ transparent: true })
    mat.opacityNode = softParticleDepthFactor(float(1.0), { includeDepthRead: false, nearFade: true, nearStart: 0.6, nearEnd: 2.2 })
    const mesh = new T.Mesh(new T.PlaneGeometry(1, 1), mat)
    try {
      expect(validateShaderMesh(mesh)).toEqual([])
      const wgsl = buildWgslF16(mesh)
      expect(wgsl.fragment).not.toMatch(/textureLoad|textureSample/)
      // Camera-near fade bounds (0.6 and 2.2) remain in fragment shader
      expect(wgsl.fragment).toContain('2.2')
      expect(wgsl.fragment).toContain('0.6')
    } finally {
      mesh.geometry.dispose()
      mat.dispose()
    }
  })

  it('hoists sunViewDir and upViewDir out of dust, lava-smoke, and geyser-smoke fragment shaders with exact cameraViewMatrix parity', () => {
    setCopyDeviceForTest({ webkit: false, touch: false })
    const scene = new T.Scene()
    const dust = new ParticleBatch(16, dustSprite, false, 2)
    const ambient = new LavaAmbient(scene)
    ambient.prepareBatches(true)
    const geyserGroup = new T.Group()
    const geyser = new GeyserPlume(geyserGroup)
    const geyserMeshes = [...geyser.precompileMeshes()]
    try {
      for (const [label, mesh] of [
        ['dust', dust.mesh],
        ['lava-smoke', ambient.smoke],
        ['geyser-smoke', geyserMeshes[1]],
      ] as const) {
        const wgsl = buildWgslF16(mesh)
        expect(fragMain(wgsl.fragment), `${label} fragment main has no cameraViewMatrix multiply`).not.toContain('cameraViewMatrix')
      }
    } finally {
      dust.dispose()
      ambient.dispose()
      geyser.dispose()
    }

    // Verify CPU-hoisted sunViewDir and upViewDir match camera.matrixWorldInverse rotation exactly.
    const lighting = particleLightingNodes()
    const litScene = new T.Scene()
    const sun = new T.DirectionalLight(0xffffff, 1)
    sun.position.set(12, 24, -18)
    litScene.add(sun)
    const cam = new T.PerspectiveCamera(60, 1, 0.1, 1000)
    cam.position.set(10, 5, 20)
    cam.lookAt(0, 2, 0)
    cam.updateMatrixWorld(true)
    cam.matrixWorldInverse.copy(cam.matrixWorld).invert()

    const frame = { scene: litScene, frameId: 9001, camera: cam }
    ;(lighting.sunViewDir as { update?(f: unknown): void }).update?.(frame)
    ;(lighting.upViewDir as { update?(f: unknown): void }).update?.(frame)

    const expectedSun = new T.Vector3(12, 24, -18).normalize().transformDirection(cam.matrixWorldInverse)
    const expectedUp = new T.Vector3(0, 1, 0).transformDirection(cam.matrixWorldInverse)
    const gotSun = (lighting.sunViewDir as { value: T.Vector3 }).value
    const gotUp = (lighting.upViewDir as { value: T.Vector3 }).value

    expect(gotSun.x).toBeCloseTo(expectedSun.x, 5)
    expect(gotSun.y).toBeCloseTo(expectedSun.y, 5)
    expect(gotSun.z).toBeCloseTo(expectedSun.z, 5)
    expect(gotUp.x).toBeCloseTo(expectedUp.x, 5)
    expect(gotUp.y).toBeCloseTo(expectedUp.y, 5)
    expect(gotUp.z).toBeCloseTo(expectedUp.z, 5)
  })
})
