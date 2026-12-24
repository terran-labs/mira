import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { float, positionLocal, positionWorld, uniform, vec3 } from 'three/tsl'
import type { Game } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'
import { params } from '../../shared/params'
import { qualityLevel, qualityProfile } from '../../src/core/quality'
import { createWorld, initPhysics } from '../../src/core/physics'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { generateTerrain } from '../../src/world/terrain/generate'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { BenthicReef } from '../../src/world/terrain/BenthicReef'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { caveRockGeometry, createCaveRock } from '../../src/world/terrain/caves/rockMaterial'
import { fungalGlow, veinGlow } from '../../src/world/terrain/bioGlow'
import { heightFog, weatherFog } from '../../src/world/weather/fog'
import { createFogBanks } from '../../src/world/weather/fogBanks'
import { Underwater } from '../../src/world/water/underwater'
import { shaderScopeErrors } from '../lib/shaderScope'

function buildWithFogAndLights(
  mesh: THREE.Mesh,
  lang: 'wgsl' | 'glsl',
  f16: boolean,
): { vertex: string; fragment: string } {
  const renderer = new THREE.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = (feature: string) => f16 && feature === 'shader-f16'
  ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
  renderer.shadowMap.enabled = true
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera()
  const sky = new THREE.HemisphereLight()
  const sun = new THREE.DirectionalLight()
  sun.castShadow = true
  const terrain = {
    size: 2048,
    heightAt: () => -20,
    liquidKindAt: () => 'water',
    liquidHeightAt: () => 0,
  } as unknown as Terrain
  const banks = createFogBanks(terrain)
  const fogColor = uniform(new THREE.Color(0x6ea0cc))
  const sunDir = new THREE.Vector3(0.4, 0.6, 0.5).normalize()
  const sunCol = new THREE.Color(1, 0.96, 0.9)
  const haze = heightFog(
    fogColor,
    uniform(0.0002),
    { direction: () => sunDir, color: () => sunCol, sky: () => sky.color, fxColor: fogColor },
    banks.input,
  )
  scene.fogNode = weatherFog(haze)
  const uw = new Underwater({ scene, camera } as unknown as Game, terrain)
  const prev = mesh.parent
  scene.add(mesh, sky, sun)
  try {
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
    b.camera = camera
    b.lightsNode = new THREE.LightsNode().setLights([sky, sun])
    b.fogNode = scene.fogNode
    b.build()
    return { vertex: b.vertexShader, fragment: b.fragmentShader }
  } finally {
    scene.remove(mesh)
    if (prev) prev.add(mesh)
    uw.dispose()
  }
}

function extractWgslFnBody(shader: string, fnName: string): string {
  const re = new RegExp(`fn\\s+${fnName}\\s*\\([^)]*\\)\\s*->\\s*[\\w<>]+\\s*\\{([\\s\\S]*?)\\n\\}`)
  const m = shader.match(re)
  return m ? m[1] : ''
}

describe('benthic-stone & benthic-crystal bioGlow + mottle mobile diet (Wave 41C, #151 / #445)', () => {
  const savedProfile = qualityProfile.value
  const savedLevel = qualityLevel.value

  beforeAll(async () => {
    await initPhysics()
  })

  afterEach(() => {
    params.set(qualityProfile.def.id, savedProfile)
    params.set(qualityLevel.def.id, savedLevel)
  })

  afterAll(() => {
    params.set(qualityProfile.def.id, savedProfile)
    params.set(qualityLevel.def.id, savedLevel)
  })

  it('compiles benthic-stone and benthic-crystal cleanly across mobile/desktop WGSL f16/f32 & GLSL with shared bioSwell helpers and mobile noise diet', () => {
    applyPlanet('archipelago', 4)
    params.set(qualityLevel.def.id, 3)
    snapSeaLevel()
    const data = generateTerrain(4, { ...currentTerrainSettings(), spaceBases: 1, arrivalCourt: 1 })
    sealSeam(data)
    const sampler = new HeightSampler(data)

    const fsBytes = {
      stone: { mobile: 0, desktop: 0 },
      crystal: { mobile: 0, desktop: 0 },
    }
    const noiseCounts = {
      stone: { mobile: 0, desktop: 0 },
      crystal: { mobile: 0, desktop: 0 },
    }

    for (const [label, prof] of [['mobile', 1], ['desktop', 2]] as const) {
      params.set(qualityProfile.def.id, prof)
      const world = createWorld(9.81)
      const scene = new THREE.Scene()
      const cam = new THREE.PerspectiveCamera(60, 1, 0.1, 2000)
      const reef = new BenthicReef(scene, world, sampler, cam, true, true)
      try {
        const pre = [...reef.precompileMeshes()]
        const stoneMesh = pre.find(m => (m.material as THREE.Material).name === 'benthic-stone')!
        const crystalMesh = pre.find(m => (m.material as THREE.Material).name === 'benthic-crystal')!
        expect(stoneMesh).toBeDefined()
        expect(crystalMesh).toBeDefined()

        for (const [kind, mesh] of [['stone', stoneMesh], ['crystal', crystalMesh]] as const) {
          for (const [lang, f16] of [['wgsl', true], ['wgsl', false], ['glsl', false]] as const) {
            const st = buildWithFogAndLights(mesh, lang, f16)
            expect(shaderScopeErrors(st.vertex, st.fragment, lang), `${label} ${kind} (${lang} f16=${f16})`).toEqual([])

            const swellDef = lang === 'wgsl' ? /fn\s+bioSwellEval\s*\(/g : /float\s+bioSwellEval\s*\(/g
            const tintDef = lang === 'wgsl' ? /fn\s+bioSwellTint\s*\(/g : /vec3\s+bioSwellTint\s*\(/g
            expect((st.fragment.match(swellDef) ?? []).length, `${label} ${kind} (${lang}) single bioSwellEval`).toBe(1)
            expect((st.fragment.match(tintDef) ?? []).length, `${label} ${kind} (${lang}) single bioSwellTint`).toBe(1)

            if (lang === 'wgsl') {
              // Pure typed helpers must never close over render/object uniform structs.
              const swellBody = extractWgslFnBody(st.fragment, 'bioSwellEval')
              const tintBody = extractWgslFnBody(st.fragment, 'bioSwellTint')
              expect(swellBody.length).toBeGreaterThan(50)
              expect(tintBody.length).toBeGreaterThan(20)
              expect(swellBody).not.toMatch(/\brender\.|nodeUniform/)
              expect(tintBody).not.toMatch(/\brender\.|nodeUniform/)
            }

            if (lang === 'wgsl' && f16) {
              fsBytes[kind][label] = st.fragment.length
              const mainBody = st.fragment.slice(st.fragment.indexOf('@fragment'))
              noiseCounts[kind][label] = (mainBody.match(/simplex3F16\(/g) ?? []).length

              if (kind === 'stone') {
                // bodyRough anchored once at top-level: stoneBodyRoughF16 called once in main, not twice.
                expect((mainBody.match(/stoneBodyRoughF16\(/g) ?? []).length, `${label} single stoneBodyRoughF16 call`).toBe(1)
              }
              if (kind === 'crystal') {
                // Dead wakeFlare removed from benthic-crystal vertex shader.
                expect(st.vertex).not.toContain('wakeTerm')
              }
            }
          }
        }
      } finally {
        reef.dispose()
        world.free()
      }
    }

    expect(fsBytes.stone.mobile).toBeLessThan(fsBytes.stone.desktop)
    expect(fsBytes.crystal.mobile).toBeLessThan(fsBytes.crystal.desktop)
    expect(noiseCounts.stone.mobile).toBeLessThan(noiseCounts.stone.desktop)
    expect(noiseCounts.crystal.mobile).toBeLessThan(noiseCounts.crystal.desktop)
  })

  it('keeps cave-rock (stoneLook) and other bioGlow callers (veinGlow, fungalGlow) compiling cleanly with 0 scope errors', () => {
    params.set(qualityProfile.def.id, 1)
    const look = createTerrainMaterial()
    const caveRock = createCaveRock(look)
    const caveGeom = caveRockGeometry('test-cave', {
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
      volcanic: new Float32Array([0, 0, 0]),
      skin: new Float32Array([0.5, 0.5, 0.5]),
      light: new Float32Array([1, 1, 1]),
      glow: new Float32Array([0, 0, 0]),
      indices: new Uint32Array([0, 1, 2]),
      fill: new Float32Array([0, 0, 0]),
      mouth: new Float32Array([0, 0, 0]),
    })
    const caveMesh = new THREE.Mesh(caveGeom, caveRock.material)

    const box = new THREE.BoxGeometry(1, 1, 1)
    const veinMat = new THREE.MeshStandardNodeMaterial()
    veinMat.emissiveNode = veinGlow({
      color: vec3(0.2, 0.9, 0.7), u: positionLocal.y.clamp(0, 1), across: positionLocal.x,
      mask: float(1), phase: float(0.4), plant: float(0.2), sway: float(0.1),
    })
    const veinMesh = new THREE.Mesh(box, veinMat)

    const fungalMat = new THREE.MeshStandardNodeMaterial()
    fungalMat.emissiveNode = fungalGlow({
      color: vec3(0.4, 0.8, 1.0), zone: positionLocal.y.add(2), capX: positionLocal.x,
      capZ: positionLocal.z, phase: float(0.3), spots: float(0.5),
    })
    const fungalMesh = new THREE.Mesh(box, fungalMat)

    try {
      for (const [name, mesh] of [['cave-rock', caveMesh], ['veinGlow', veinMesh], ['fungalGlow', fungalMesh]] as const) {
        for (const [lang, f16] of [['wgsl', true], ['wgsl', false], ['glsl', false]] as const) {
          const st = buildWithFogAndLights(mesh, lang, f16)
          expect(shaderScopeErrors(st.vertex, st.fragment, lang), `${name} (${lang} f16=${f16})`).toEqual([])
        }
      }
      // Verify cave-rock also calls stoneBodyRoughF16 only once in main.
      const caveF16 = buildWithFogAndLights(caveMesh, 'wgsl', true)
      const caveMain = caveF16.fragment.slice(caveF16.fragment.indexOf('@fragment'))
      expect((caveMain.match(/stoneBodyRoughF16\(/g) ?? []).length).toBe(1)
    } finally {
      caveGeom.dispose()
      caveRock.dispose()
      look.dispose()
      box.dispose()
      veinMat.dispose()
      fungalMat.dispose()
    }
  })
})
