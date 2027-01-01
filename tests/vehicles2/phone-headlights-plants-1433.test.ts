/**
 * Blocking invariants for #1433 ("Phone headlights light the ground pool but leave plants dark silhouettes").
 *
 * Verifies:
 *  - Shared fallback headlight pool (`poolLight.ts` `addPoolHeadlightDiffuse`) is wired into every
 *    plant/flora lighting model (`NightBarkLighting`, foliage `SubsurfaceLighting` with `grazing=false`,
 *    `LeafLighting`, and `holdPlantAtNight` fallback for `obsidianFlora`), while terrain snow and sea
 *    ice (`SubsurfaceLighting` with `grazing=true`) do NOT double-light from the fallback pool.
 *  - Materials combining `SubsurfaceLighting`/`LeafLighting` + `holdPlantAtNight` (Badlands flora,
 *    Fire/Conifer impostors) emit `evalPoolLightFn` at most ONCE (zero double-lighting).
 *  - Every plant material compiles cleanly across WGSL f16, WGSL f32, and GLSL with zero shader
 *    scope errors, zero extra texture samplers, <= 16 WebGPU inter-stage fragment inputs, and
 *    identical program cache key / shader source between day (`intensity=0`) and night (`intensity>0`).
 *  - Pure math twin (`evalPoolDiffuseRadiance`) lifts an upright plant facing a Buggy headlamp inside
 *    the cone strongly (matching Desktop `HeadlightSpot` Lambertian diffuse), returns exact 0 when
 *    lamps are off, in daylight, behind the vehicle, outside the cone, or on back-facing bark.
 */
import * as T from 'three/webgpu'
import { float, uniform } from 'three/tsl'
import { afterEach, describe, expect, it } from 'vitest'
import { LAMP_POSES } from '../../src/vehicles/effects/lamps'
import {
  clearActivePoolLight,
  evalPoolDiffuseRadiance,
  evalPoolGroundRadiance,
  setActivePoolLight,
} from '../../src/vehicles/effects/poolLight'
import { GroundPools } from '../../src/vehicles/effects/pools'
import { BarkMaterial, NightBarkLighting, holdPlantAtNight } from '../../src/world/terrain/barkGround'
import { LEAF_TINT, SNOW_TINT, SubsurfaceLighting, useLeafLighting, useSubsurfaceLighting } from '../../src/world/terrain/surfaceLook'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

function buildWgslF16(mesh: T.Mesh): { vertex: string; fragment: string } {
  const renderer = new T.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = (feature: string) => feature === 'shader-f16'
  ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
  const scene = new T.Scene(), camera = new T.PerspectiveCamera(), sky = new T.HemisphereLight()
  scene.add(mesh, sky)
  try {
    const b = new T.WGSLNodeBuilder(mesh, renderer) as unknown as {
      scene: T.Scene
      camera: T.Camera
      lightsNode: T.LightsNode
      build(): void
      vertexShader: string
      fragmentShader: string
    }
    b.scene = scene
    b.camera = camera
    b.lightsNode = new T.LightsNode().setLights([sky])
    b.build()
    return { vertex: b.vertexShader, fragment: b.fragmentShader }
  } finally {
    scene.remove(mesh)
  }
}

function countWgslSamplers(frag: string): number {
  return (frag.match(/:\s*sampler\b/g) ?? []).length
}

function countWgslFragmentLocations(frag: string): number {
  const matches = frag.match(/@location\(\d+\)/g) ?? []
  return new Set(matches).size
}

function countPoolLightCalls(frag: string): number {
  // Each addPoolHeadlightDiffuse emits one `if ( ... > 0.00001 )` guarded call to the evalPoolLightFn helper.
  return (frag.match(/inverseSqrt\(/g) ?? []).length
}

afterEach(() => {
  clearActivePoolLight()
})

describe('Phone headlights illuminate plants via shared poolLight (#1433)', () => {
  it('lifts an upright Fire plant inside the headlight cone and returns exact zero when lamps are off, in daylight, or outside the cone', () => {
    const pose = LAMP_POSES.buggy
    const pools = new GroundPools(2)
    const vehicle = new T.Object3D()
    vehicle.position.set(0, pose.restHeight - pose.y, 0)
    vehicle.updateMatrixWorld(true)
    const strength = 0.075
    pools.update(
      [{ object: vehicle, pose, size: 1, strength, local: true }],
      new T.Vector3(0, 3, 10),
      () => 0,
      (_x, _z, out) => { out.r = 0.03; out.g = 0.025; out.b = 0.022 },
    )
    try {
      const plantZ = pose.z - 6
      const plantAlbedo: [number, number, number] = [0.06, 0.055, 0.035]
      // Upright plant trunk/frond facing toward the buggy (+Z normal) vs flat ground (+Y normal).
      const [pr, pg, pb] = evalPoolDiffuseRadiance(0, 1.0, plantZ, 0, 0, 1, ...plantAlbedo)
      const [gr, gg, gb] = evalPoolGroundRadiance(0, 0, plantZ, 0, 1, 0, 0.03, 0.025, 0.022)
      const plantLum = 0.2126 * pr + 0.7152 * pg + 0.0722 * pb
      const groundLum = 0.2126 * gr + 0.7152 * gg + 0.0722 * gb

      // Upright front-facing plant receives stronger direct irradiance than grazing flat ground.
      expect(plantLum).toBeGreaterThan(groundLum * 2)
      expect(plantLum).toBeGreaterThan(0.02)

      // Back-facing side of the plant (-Z normal) receives zero direct headlight light.
      const back = evalPoolDiffuseRadiance(0, 1.0, plantZ, 0, 0, -1, ...plantAlbedo)
      expect(back).toEqual([0, 0, 0])

      // Outside the cone sideways or behind the vehicle receives zero.
      expect(evalPoolDiffuseRadiance(15, 1.0, plantZ, 0, 0, 1, ...plantAlbedo)).toEqual([0, 0, 0])
      expect(evalPoolDiffuseRadiance(0, 1.0, pose.z + 5, 0, 0, -1, ...plantAlbedo)).toEqual([0, 0, 0])

      // Lamps off / daytime / desktop real SpotLights -> active pool light cleared -> exact zero.
      clearActivePoolLight()
      expect(evalPoolDiffuseRadiance(0, 1.0, plantZ, 0, 0, 1, ...plantAlbedo)).toEqual([0, 0, 0])
    } finally {
      pools.dispose()
    }
  })

  it('wires poolLight into NightBarkLighting, foliage SubsurfaceLighting, LeafLighting, and holdPlantAtNight without double-lighting or bleeding onto terrain snow/ice', () => {
    const geom = new T.BoxGeometry(1, 2, 1)

    // 1. NightBarkLighting (Fire, Desert, Mire, Glacial, StarBloom)
    const barkMat = new BarkMaterial({ color: 0x3b2d22, roughness: 0.7 })
    barkMat.setupLightingModel = () => new NightBarkLighting(uniform(1), float(1), float(1), 0.55)

    // 2. Foliage SubsurfaceLighting (grazing = false: Alpine conifers, Tropic, Badlands, Trees, Ferns)
    const foliageMat = new T.MeshStandardNodeMaterial({ color: 0x2d4a26, roughness: 0.85 })
    useSubsurfaceLighting(foliageMat, float(1), LEAF_TINT, false, 'needles')

    // 3. LeafLighting + holdPlantAtNight (Fire impostor): must NOT double-apply poolLight
    const impostorMat = new T.MeshStandardNodeMaterial({ color: 0x3b3526, roughness: 0.8 })
    useLeafLighting(impostorMat, float(0.8))
    holdPlantAtNight(impostorMat, float(0.8))

    // 4. Foliage SubsurfaceLighting + holdPlantAtNight (Badlands flora, Conifer impostor): must NOT double-apply
    const badlandsMat = new T.MeshStandardNodeMaterial({ color: 0x4b4228, roughness: 0.9 })
    useSubsurfaceLighting(badlandsMat, float(0.6), LEAF_TINT, false)
    holdPlantAtNight(badlandsMat, float(0.6))

    // 5. Plain MeshStandardNodeMaterial + holdPlantAtNight (Obsidian flora): MUST apply poolLight once
    const obsidianMat = new T.MeshStandardNodeMaterial({ color: 0x222024, roughness: 0.82 })
    holdPlantAtNight(obsidianMat, float(0), float(1))

    // 6. Terrain snow / sea ice SubsurfaceLighting (grazing = true): MUST NOT sample poolLight (already has GroundPools)
    const snowMat = new T.MeshStandardNodeMaterial({ color: 0xdce4ee, roughness: 0.6 })
    useSubsurfaceLighting(snowMat, float(0.5), SNOW_TINT, true)

    const plantMats = [
      ['NightBarkLighting', barkMat],
      ['Foliage SubsurfaceLighting', foliageMat],
      ['LeafLighting + holdPlantAtNight', impostorMat],
      ['SubsurfaceLighting + holdPlantAtNight', badlandsMat],
      ['Obsidian holdPlantAtNight', obsidianMat],
    ] as const

    try {
      // Lighting model flags hold our single-application contract.
      expect((barkMat.setupLightingModel() as unknown as { hasPoolHeadlight?: boolean }).hasPoolHeadlight).toBe(true)
      expect((foliageMat.setupLightingModel() as unknown as { hasPoolHeadlight?: boolean }).hasPoolHeadlight).toBe(true)
      expect((impostorMat.setupLightingModel() as unknown as { hasPoolHeadlight?: boolean }).hasPoolHeadlight).toBe(true)
      expect((badlandsMat.setupLightingModel() as unknown as { hasPoolHeadlight?: boolean }).hasPoolHeadlight).toBe(true)
      expect((obsidianMat.setupLightingModel() as unknown as { hasPoolHeadlight?: boolean }).hasPoolHeadlight).toBe(true)
      expect((snowMat.setupLightingModel() as unknown as { hasPoolHeadlight?: boolean }).hasPoolHeadlight).toBe(false)
      expect(new SubsurfaceLighting(float(1), SNOW_TINT, true).hasPoolHeadlight).toBe(false)
      expect(new SubsurfaceLighting(float(1), LEAF_TINT, false).hasPoolHeadlight).toBe(true)

      // Snow/ice (grazing = true) must NOT contain the pool-light cone helper (`inverseSqrt`).
      const snowMesh = new T.Mesh(geom, snowMat)
      const snowF16 = buildWgslF16(snowMesh)
      const snowF32 = buildStages(snowMesh, T.WGSLNodeBuilder)
      const baseSamplers = countWgslSamplers(snowF16.fragment)
      expect(shaderScopeErrors(snowF32.vertex, snowF32.fragment, 'wgsl')).toEqual([])
      expect(countPoolLightCalls(snowF32.fragment)).toBe(0)

      for (const [label, mat] of plantMats) {
        const mesh = new T.Mesh(geom, mat)

        // Day vs night produces identical program cache key and identical shader source (uniform-gated, zero rebuilds).
        clearActivePoolLight()
        const keyDay = mat.customProgramCacheKey()
        const dayWgsl = buildStages(mesh, T.WGSLNodeBuilder)
        setActivePoolLight(0, 1.05, -1.7, Math.cos(Math.PI / 6), 0, -0.17, -0.98, 50, 0.08)
        expect(mat.customProgramCacheKey(), `${label} cache key`).toBe(keyDay)
        const nightWgsl = buildStages(mesh, T.WGSLNodeBuilder)
        expect(nightWgsl.fragment, `${label} shader invariance`).toBe(dayWgsl.fragment)

        // Compiles cleanly in WGSL f16, WGSL f32, and GLSL with zero scope errors and zero extra samplers.
        const f16 = buildWgslF16(mesh)
        const glsl = buildStages(mesh, T.GLSLNodeBuilder)
        expect(shaderScopeErrors(f16.vertex, f16.fragment, 'wgsl'), `${label} WGSL f16`).toEqual([])
        expect(shaderScopeErrors(nightWgsl.vertex, nightWgsl.fragment, 'wgsl'), `${label} WGSL f32`).toEqual([])
        expect(shaderScopeErrors(glsl.vertex, glsl.fragment, 'glsl'), `${label} GLSL`).toEqual([])
        expect(countWgslSamplers(f16.fragment), `${label} samplers`).toBe(baseSamplers)
        expect(countWgslFragmentLocations(f16.fragment), `${label} fragment locations`).toBeLessThanOrEqual(16)

        // Exactly one compiled pool-light helper call (no double-lighting on stacked holdPlantAtNight).
        expect(countPoolLightCalls(nightWgsl.fragment), `${label} single poolLight eval`).toBe(1)
      }
    } finally {
      barkMat.dispose()
      foliageMat.dispose()
      impostorMat.dispose()
      badlandsMat.dispose()
      obsidianMat.dispose()
      snowMat.dispose()
      geom.dispose()
    }
  })
})
