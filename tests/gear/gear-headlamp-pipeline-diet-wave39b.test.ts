/**
 * Wave 39B (#151, #445):
 * 1. Yoink gust waves use double-indexed FrontSide RingGeometry to share BigRed/Lasers' additive pipeline.
 * 2. Fireworks GroundGlow uses instanced createPulseGlowMaterial() to share ImpactPulses' pipeline.
 * 3. Mobile headlamp-optics uses lean MeshStandardNodeMaterial + useAdaptiveRoughEnvironment(0.35)
 *    while desktop keeps MeshPhysicalNodeMaterial clearcoat.
 */
import * as THREE from 'three/webgpu'
import { afterEach, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { qualityProfile } from '../../src/core/quality'
import { shaderF16Enabled } from '../../src/core/shaderF16'
import type { Game } from '../../src/core/Game'
import { Yoink } from '../../src/gear/yoink/Yoink'
import { GroundGlow } from '../../src/gear/fireworks/GroundGlow'
import { HeadlampBatch } from '../../src/vehicles/effects/headlampOptics'
import { buildStages, shaderScopeErrors, validateShaderMesh } from '../lib/shaderScope'

const prevProfile = qualityProfile.value

afterEach(() => {
  params.set(qualityProfile.def.id, prevProfile)
  shaderF16Enabled.value = true
})

function mockGame(): Game {
  return {
    scene: new THREE.Scene(),
    renderer: { toneMappingExposure: 1 },
    add() {},
    remove() {},
    time: 0,
  } as unknown as Game
}

describe('Wave 39B: gear pipeline merges & mobile headlamp-optics diet (#151, #445)', () => {
  it('compiles the Yoink gust wave in WGSL and GLSL', () => {
    const game = mockGame()
    const yoink = new Yoink(game, {
      self: () => 0,
      vehicleOf: () => undefined,
      vehicleIds: () => [],
      owns: () => false,
      lagOf: () => 0,
      wrapSize: () => 2048,
      inHand: () => false,
    })
    try {
      const waveMesh = (yoink as unknown as { look: { waves: { mesh: THREE.Mesh; mat: THREE.MeshBasicMaterial }[] } }).look.waves[0].mesh
      const yoinkWgsl = buildStages(waveMesh, THREE.WGSLNodeBuilder)
      expect(shaderScopeErrors(yoinkWgsl.vertex, yoinkWgsl.fragment, 'wgsl')).toEqual([])
      const yoinkGlsl = buildStages(waveMesh, THREE.GLSLNodeBuilder)
      expect(shaderScopeErrors(yoinkGlsl.vertex, yoinkGlsl.fragment, 'glsl')).toEqual([])
    } finally {
      yoink.dispose()
    }
  })

  it('compiles the firework ground glow and updates its bursts cleanly', () => {
    const game = mockGame()
    const glow = new GroundGlow(game)
    glow.build(2)
    try {
      const glowMeshes = [...glow.precompileMeshes()]
      const glowMesh = glowMeshes[0] as THREE.InstancedMesh
      expect(glowMesh).toBeInstanceOf(THREE.InstancedMesh)

      for (const f16 of [true, false]) {
        shaderF16Enabled.value = f16
        const gWgsl = buildStages(glowMesh, THREE.WGSLNodeBuilder, [], f16 ? ['shader-f16'] : [])
        expect(shaderScopeErrors(gWgsl.vertex, gWgsl.fragment, 'wgsl')).toEqual([])
      }
      const gGlsl = buildStages(glowMesh, THREE.GLSLNodeBuilder)
      expect(shaderScopeErrors(gGlsl.vertex, gGlsl.fragment, 'glsl')).toEqual([])

      // Functional check: emit, fade, shift, and reset update instanceColor, geometry, and visibility cleanly.
      const tint = new THREE.Color(1.0, 0.5, 0.25)
      glow.emit(10, -20, 4, 8, tint, 2.0, 0, (x, z) => 4 + (x - 10) * 0.1 + (z + 20) * 0.05)
      expect(glowMesh.visible).toBe(false)

      glow.update(0)
      expect(glowMesh.visible).toBe(true)
      const c0 = new THREE.Color()
      glowMesh.getColorAt(0, c0)
      expect(c0.r).toBeCloseTo(1.0, 5)
      expect(c0.g).toBeCloseTo(0.5, 5)
      expect(c0.b).toBeCloseTo(0.25, 5)

      // Half way through its life the glow has faded but is not gone.
      for (let i = 0; i < 10; i++) glow.update(0.1)
      glowMesh.getColorAt(0, c0)
      expect(c0.r).toBeGreaterThan(0)
      expect(c0.r).toBeLessThan(tint.r)

      const pos = glowMesh.geometry.getAttribute('position') as THREE.BufferAttribute
      const xBefore = pos.getX(0)
      glow.shift(5, -3)
      expect(pos.getX(0)).toBeCloseTo(xBefore + 5, 5)

      glow.reset()
      expect(glowMesh.visible).toBe(false)
      glowMesh.getColorAt(0, c0)
      expect(c0.r + c0.g + c0.b).toBe(0)
    } finally {
      glow.dispose()
    }
  })

  it('compiles the headlamp housing and glare for phones and desktop in WGSL (f16 and f32) and GLSL', () => {
    params.set(qualityProfile.def.id, 2)
    const desktopBatch = new HeadlampBatch()
    params.set(qualityProfile.def.id, 1)
    const mobileBatch = new HeadlampBatch()
    try {
      const batches: [string, HeadlampBatch][] = [
        ['mobile', mobileBatch],
        ['desktop', desktopBatch],
      ]
      for (const [tier, batch] of batches) {
        // Half-precision WebGPU (shader-f16) path used on phones and f16-capable desktop GPUs (#1147).
        shaderF16Enabled.value = true
        expect(validateShaderMesh(batch.housing, { features: ['shader-f16'] }), `${tier} housing f16`).toEqual([])
        expect(validateShaderMesh(batch.glare, { features: ['shader-f16'] }), `${tier} glare f16`).toEqual([])

        const housingF16 = buildStages(batch.housing, THREE.WGSLNodeBuilder, [], ['shader-f16'])
        expect(housingF16.fragment, `${tier} housing f16 enable`).toContain('enable f16;')
        expect(housingF16.fragment, `${tier} housing f16 fn`).toContain('headlampSurfaceF16')
        expect(shaderScopeErrors(housingF16.vertex, housingF16.fragment, 'wgsl'), `${tier} housing f16`).toEqual([])

        const glareF16 = buildStages(batch.glare, THREE.WGSLNodeBuilder, [], ['shader-f16'])
        expect(glareF16.fragment, `${tier} glare f16 enable`).toContain('enable f16;')
        expect(glareF16.fragment, `${tier} glare f16 fn`).toContain('headlampGlareF16')
        expect(shaderScopeErrors(glareF16.vertex, glareF16.fragment, 'wgsl'), `${tier} glare f16`).toEqual([])

        // Full-precision WGSL and GLSL fallback (device without shader-f16, or runtime flag disabled).
        const housingNoFeat = buildStages(batch.housing, THREE.WGSLNodeBuilder)
        expect(housingNoFeat.fragment, `${tier} housing f32`).not.toContain('headlampSurfaceF16')
        expect(shaderScopeErrors(housingNoFeat.vertex, housingNoFeat.fragment, 'wgsl'), `${tier} housing f32`).toEqual([])

        const glareNoFeat = buildStages(batch.glare, THREE.WGSLNodeBuilder)
        expect(glareNoFeat.fragment, `${tier} glare f32`).not.toContain('headlampGlareF16')
        expect(shaderScopeErrors(glareNoFeat.vertex, glareNoFeat.fragment, 'wgsl'), `${tier} glare f32`).toEqual([])

        shaderF16Enabled.value = false
        expect(validateShaderMesh(batch.housing, { features: ['shader-f16'] }), `${tier} housing f16-off`).toEqual([])
        expect(validateShaderMesh(batch.glare, { features: ['shader-f16'] }), `${tier} glare f16-off`).toEqual([])
        const housingDisabled = buildStages(batch.housing, THREE.WGSLNodeBuilder, [], ['shader-f16'])
        expect(housingDisabled.fragment, `${tier} housing f16-off`).not.toContain('headlampSurfaceF16')
      }
    } finally {
      desktopBatch.dispose()
      mobileBatch.dispose()
    }
  })
})
