import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { qualityProfile } from '../../src/core/quality'
import { worldSeaKind } from '../../src/world/terrain/settings'
import {
  createArchitecturalSolidMaterial,
  sharedArchitecturalSolidMaterial,
  syncSharedArchitecturalSolid,
} from '../../src/world/terrain/MonumentSystem'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

function buildArch(
  material: THREE.MeshStandardNodeMaterial,
  lang: 'wgsl' | 'glsl',
  f16 = false,
): { vertex: string; fragment: string } {
  const geom = new THREE.BoxGeometry()
  const count = geom.getAttribute('position').count
  geom.setAttribute('surf', new THREE.BufferAttribute(new Float32Array(count * 3), 3))
  geom.setAttribute('color', new THREE.BufferAttribute(new Float32Array(count * 3), 3))
  const mesh = new THREE.Mesh(geom, material)
  try {
    if (!f16) {
      return buildStages(mesh, lang === 'wgsl' ? THREE.WGSLNodeBuilder : THREE.GLSLNodeBuilder)
    }
    const renderer = new THREE.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
    Object.assign(renderer, { _bindings: undefined })
    Object.assign(renderer.backend, { renderer })
    renderer.hasFeature = (feature: string) => feature === 'shader-f16'
    ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(), sky = new THREE.HemisphereLight()
    scene.add(mesh, sky)
    const b = new THREE.WGSLNodeBuilder(mesh, renderer) as unknown as {
      scene: THREE.Scene
      camera: THREE.Camera
      lightsNode: THREE.LightsNode
      build(): void
      vertexShader: string
      fragmentShader: string
    }
    b.scene = scene
    b.camera = camera
    b.lightsNode = new THREE.LightsNode().setLights([sky])
    b.build()
    return { vertex: b.vertexShader, fragment: b.fragmentShader }
  } finally {
    geom.dispose()
  }
}

describe('architectural-solid dry-world isSunkenOn compile-time prune (Wave 38D, #151)', () => {
  const savedProfile = qualityProfile.value
  const savedSeaKind = worldSeaKind.value

  afterEach(() => {
    params.set(qualityProfile.def.id, savedProfile)
    params.set(worldSeaKind.def.id, savedSeaKind)
  })

  it('prunes sunken vertex/fragment branches on dry worlds while preserving full sunken shading on water worlds (WGSL f32/f16 + GLSL)', () => {
    params.set(qualityProfile.def.id, 1) // mobile
    const wet = createArchitecturalSolidMaterial({ includeSunken: true })
    const dry = createArchitecturalSolidMaterial({ includeSunken: false })
    try {
      expect(wet.customProgramCacheKey()).toBe('arch-solid:sunken')
      expect(dry.customProgramCacheKey()).toBe('arch-solid:dry')

      const wetF32 = buildArch(wet, 'wgsl', false)
      const dryF32 = buildArch(dry, 'wgsl', false)
      const wetF16 = buildArch(wet, 'wgsl', true)
      const dryF16 = buildArch(dry, 'wgsl', true)
      const wetGlsl = buildArch(wet, 'glsl', false)
      const dryGlsl = buildArch(dry, 'glsl', false)

      expect(shaderScopeErrors(wetF32.vertex, wetF32.fragment, 'wgsl')).toEqual([])
      expect(shaderScopeErrors(dryF32.vertex, dryF32.fragment, 'wgsl')).toEqual([])
      expect(shaderScopeErrors(wetF16.vertex, wetF16.fragment, 'wgsl')).toEqual([])
      expect(shaderScopeErrors(dryF16.vertex, dryF16.fragment, 'wgsl')).toEqual([])
      expect(shaderScopeErrors(wetGlsl.vertex, wetGlsl.fragment, 'glsl')).toEqual([])
      expect(shaderScopeErrors(dryGlsl.vertex, dryGlsl.fragment, 'glsl')).toEqual([])

      // Wet material preserves sunken distance fade (16900), wakeFlare, and 3 sunken simplex3F16 reads.
      expect(wetF16.vertex).toContain('16900')
      expect(dryF16.vertex).not.toContain('16900')
      const wetNoiseCalls = (wetF16.fragment.match(/simplex3F16\(/g) ?? []).length - 1
      const dryNoiseCalls = (dryF16.fragment.match(/simplex3F16\(/g) ?? []).length - 1
      expect(wetNoiseCalls).toBe(7)
      expect(dryNoiseCalls).toBe(4)

      // Dry material sheds substantial VS + FS bytes across all 3 shader targets.
      expect(dryF32.vertex.length).toBeLessThan(wetF32.vertex.length - 2500)
      expect(dryF32.fragment.length).toBeLessThan(wetF32.fragment.length - 4500)
      expect(dryF16.vertex.length).toBeLessThan(wetF16.vertex.length - 2500)
      expect(dryF16.fragment.length).toBeLessThan(wetF16.fragment.length - 4500)
      expect(dryGlsl.vertex.length).toBeLessThan(wetGlsl.vertex.length - 2000)
      expect(dryGlsl.fragment.length).toBeLessThan(wetGlsl.fragment.length - 4000)
    } finally {
      wet.dispose()
      dry.dispose()
    }
  })

  it('switches the shared scene material cleanly between dry/lava and wet water worlds without stale shader leakage', () => {
    params.set(worldSeaKind.def.id, 0) // lava sea (Volcanic)
    const scene = new THREE.Scene()
    // Monument initializes dry/lava state; MaterializationPad and SunkenStructures share the same instance.
    const monumentHandle = sharedArchitecturalSolidMaterial(scene, false)
    syncSharedArchitecturalSolid(scene, false, false)
    const padHandle = sharedArchitecturalSolidMaterial(scene)
    const sunkenHandle = sharedArchitecturalSolidMaterial(scene)

    try {
      expect(padHandle.material).toBe(monumentHandle.material)
      expect(sunkenHandle.material).toBe(monumentHandle.material)
      const shared = monumentHandle.material
      expect(shared.customProgramCacheKey()).toBe('arch-solid:dry')

      const dryStart = buildArch(shared, 'wgsl', true)
      expect(dryStart.vertex).not.toContain('16900')
      const vDry = shared.version

      // Redundant sync with same dry/lava state must NOT bump version or trigger recompile.
      syncSharedArchitecturalSolid(scene, false, false)
      expect(shared.version).toBe(vDry)

      // Live toggle of world.seaKind from lava (0) -> water (1) upgrades the shared material in-place.
      params.set(worldSeaKind.def.id, 1)
      expect(shared.customProgramCacheKey()).toBe('arch-solid:sunken')
      expect(shared.version).toBeGreaterThan(vDry)
      const wetSwitched = buildArch(shared, 'wgsl', true)
      expect(shaderScopeErrors(wetSwitched.vertex, wetSwitched.fragment, 'wgsl')).toEqual([])
      expect(wetSwitched.vertex).toContain('16900')
      expect(wetSwitched.fragment.length).toBeGreaterThan(dryStart.fragment.length + 4500)

      // World switch to dry Mars (dry = true, seaKind = 1 or 0) prunes sunken cleanly again.
      const vWet = shared.version
      syncSharedArchitecturalSolid(scene, true, false)
      expect(shared.customProgramCacheKey()).toBe('arch-solid:dry')
      expect(shared.version).toBeGreaterThan(vWet)
      const dryReturned = buildArch(shared, 'wgsl', true)
      expect(shaderScopeErrors(dryReturned.vertex, dryReturned.fragment, 'wgsl')).toEqual([])
      expect(dryReturned.vertex).not.toContain('16900')
      expect(dryReturned.fragment.length).toBe(dryStart.fragment.length)
    } finally {
      monumentHandle.release()
      padHandle.release()
      sunkenHandle.release()
    }
  })
})
