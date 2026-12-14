/**
 * Wave 32B (#151 / #445): AlienSkyMesh celestial body loop + sky-dome material naming.
 * - Verifies `material.name === 'sky-dome'`.
 * - Verifies `sky.bodies` public API parity (`disk`, `color`, `light`, `phase`, `meta`, `syncCelestialMeta`).
 * - Verifies the 8 celestial body slots compile as ONE TSL Loop over uniformArrays (1 disc call, not 8 unrolled)
 *   with zero WGSL/GLSL scope errors across both `skyTexturedPlanets = 0` and `skyTexturedPlanets = 1`.
 */
import * as THREE from 'three/webgpu'
import { describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { qualityLevel, qualityProfile } from '../../src/core/quality'
import { MAX_CELESTIAL_BODIES } from '../../src/world/sky/ephemeris'
import { AlienSkyMesh } from '../../src/world/sky/AlienSkyMesh'
import { skyTexturedPlanets } from '../../src/world/sky/skyPlanetAtlas'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

function buildWgslF16(mesh: THREE.Mesh): { vertex: string; fragment: string } {
  const renderer = new THREE.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = (name: string) => name === 'shader-f16'
  ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
  const b = new THREE.WGSLNodeBuilder(mesh, renderer) as unknown as {
    scene: THREE.Scene
    camera: THREE.Camera
    lightsNode: THREE.LightsNode
    build(): void
    vertexShader: string
    fragmentShader: string
  }
  b.scene = new THREE.Scene()
  b.camera = new THREE.PerspectiveCamera()
  b.lightsNode = new THREE.LightsNode()
  b.build()
  return { vertex: b.vertexShader, fragment: b.fragmentShader }
}

describe('AlienSkyMesh celestial body uniformArray loop and material naming (#151, #445)', () => {
  it('names the sky material sky-dome and preserves sky.bodies public API parity', () => {
    const sky = new AlienSkyMesh()
    const mat = sky.material as THREE.NodeMaterial
    try {
      expect(mat.name).toBe('sky-dome')
      expect(sky.bodies).toHaveLength(MAX_CELESTIAL_BODIES)
      const slot = sky.bodies[0]
      slot.disk.value.set(0.2, 0.8, 0.5, 0.04)
      slot.color.value.set(0.9, 0.85, 0.8, 1.0)
      slot.light.value.set(0.4, 0.7, -0.5)
      slot.phase.value = 0.75
      sky.syncCelestialMeta(0, 'moon', 1.25, { remaining: 2 })
      expect(slot.disk.value.w).toBeCloseTo(0.04, 6)
      expect(slot.color.value.x).toBeCloseTo(0.9, 6)
      expect(slot.light.value.y).toBeCloseTo(0.7, 6)
      expect(slot.phase.value).toBeCloseTo(0.75, 6)
      expect(slot.meta.value.x).toBeCloseTo(1.25, 6)
    } finally {
      sky.geometry.dispose()
      mat.dispose()
    }
  })

  it('emits a single uniform-trip Loop over MAX_CELESTIAL_BODIES across WGSL and GLSL ES 3.00', () => {
    const prevProf = qualityProfile.value
    const prevLvl = qualityLevel.value
    const prevTex = skyTexturedPlanets.value
    try {
      for (const tex of [0, 1] as const) {
        params.set(skyTexturedPlanets.def.id, tex)
        for (const [label, prof, lvl] of [['mobile-high', 1, 3], ['desktop-high', 2, 3]] as const) {
          params.set(qualityProfile.def.id, prof)
          params.set(qualityLevel.def.id, lvl)
          const sky = new AlienSkyMesh()
          const mat = sky.material as THREE.NodeMaterial
          try {
            const wgsl32 = buildStages(sky, THREE.WGSLNodeBuilder)
            const wgsl16 = buildWgslF16(sky)
            const glsl = buildStages(sky, THREE.GLSLNodeBuilder)
            expect(shaderScopeErrors(wgsl32.vertex, wgsl32.fragment, 'wgsl'), `${label} tex=${tex} wgsl32`).toEqual([])
            expect(shaderScopeErrors(glsl.vertex, glsl.fragment, 'glsl'), `${label} tex=${tex} glsl`).toEqual([])
            // Exactly 1 loop call to celestialBodyDiscF16 (never 8 unrolled copies).
            expect(wgsl16.fragment.match(/celestialBodyDiscF16\(/g)?.length ?? 0, `${label} tex=${tex} f16 calls`).toBe(1)
            expect(wgsl16.fragment, `${label} tex=${tex} uniform loop`).toContain(`i < ${MAX_CELESTIAL_BODIES}`)
            expect(glsl.fragment, `${label} tex=${tex} glsl loop`).toContain(`i < ${MAX_CELESTIAL_BODIES}`)
          } finally {
            sky.geometry.dispose()
            mat.dispose()
          }
        }
      }
    } finally {
      params.set(qualityProfile.def.id, prevProf)
      params.set(qualityLevel.def.id, prevLvl)
      params.set(skyTexturedPlanets.def.id, prevTex)
    }
  })
})
