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
import { Yoink } from '../../src/weapons/yoink/Yoink'
import { GroundGlow } from '../../src/weapons/fireworks/GroundGlow'
import { ImpactPulses } from '../../src/weapons/pulse'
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

describe('Wave 39B: weapon pipeline merges & mobile headlamp-optics diet (#151, #445)', () => {
  it('gives Yoink waves 2-sided FrontSide geometry and byte-identical WGSL/GLSL to BigRed/Lasers additive glow', () => {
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
      const waveMat = waveMesh.material as THREE.MeshBasicMaterial
      expect(waveMat.side).toBe(THREE.FrontSide)
      expect(waveMat.blending).toBe(THREE.AdditiveBlending)
      expect(waveMat.depthWrite).toBe(false)

      const singleRing = new THREE.RingGeometry(0.6, 1, 40)
      const singleIdx = singleRing.getIndex()!
      const waveIdx = waveMesh.geometry.getIndex()!
      expect(waveIdx.count).toBe(singleIdx.count * 2)
      // Back faces duplicate front triangles with reversed winding (a, c, b).
      expect(waveIdx.getX(singleIdx.count)).toBe(waveIdx.getX(0))
      expect(waveIdx.getX(singleIdx.count + 1)).toBe(waveIdx.getX(2))
      expect(waveIdx.getX(singleIdx.count + 2)).toBe(waveIdx.getX(1))
      singleRing.dispose()

      const bigRedGlow = new THREE.Mesh(
        new THREE.SphereGeometry(1, 20, 14),
        new THREE.MeshBasicMaterial({
          name: 'gear red glow', color: new THREE.Color(3, 0.25, 0.08),
          transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false,
        }),
      )
      const yoinkWgsl = buildStages(waveMesh, THREE.WGSLNodeBuilder)
      const bigRedWgsl = buildStages(bigRedGlow, THREE.WGSLNodeBuilder)
      expect(shaderScopeErrors(yoinkWgsl.vertex, yoinkWgsl.fragment, 'wgsl')).toEqual([])
      expect(yoinkWgsl.vertex).toBe(bigRedWgsl.vertex)
      expect(yoinkWgsl.fragment).toBe(bigRedWgsl.fragment)

      const yoinkGlsl = buildStages(waveMesh, THREE.GLSLNodeBuilder)
      const bigRedGlsl = buildStages(bigRedGlow, THREE.GLSLNodeBuilder)
      expect(shaderScopeErrors(yoinkGlsl.vertex, yoinkGlsl.fragment, 'glsl')).toEqual([])
      expect(yoinkGlsl.vertex).toBe(bigRedGlsl.vertex)
      expect(yoinkGlsl.fragment).toBe(bigRedGlsl.fragment)

      bigRedGlow.geometry.dispose()
      ;(bigRedGlow.material as THREE.Material).dispose()
    } finally {
      yoink.dispose()
    }
  })

  it('compiles byte-identical WGSL/GLSL for GroundGlow and ImpactPulses and updates firework bursts cleanly', () => {
    const game = mockGame()
    const glow = new GroundGlow(game)
    glow.build(2)
    const pulses = new ImpactPulses(game, 'ring')
    try {
      const glowMeshes = [...glow.precompileMeshes()]
      expect(glowMeshes.length).toBe(6)
      const glowMesh = glowMeshes[0] as THREE.InstancedMesh
      const pulseMesh = (pulses as unknown as { mesh: THREE.InstancedMesh }).mesh
      expect(glowMesh).toBeInstanceOf(THREE.InstancedMesh)

      // Raw byte-identical WGSL (f16 and f32) and GLSL between GroundGlow and ImpactPulses.
      for (const f16 of [true, false]) {
        shaderF16Enabled.value = f16
        const gWgsl = buildStages(glowMesh, THREE.WGSLNodeBuilder)
        const pWgsl = buildStages(pulseMesh, THREE.WGSLNodeBuilder)
        expect(shaderScopeErrors(gWgsl.vertex, gWgsl.fragment, 'wgsl')).toEqual([])
        expect(gWgsl.vertex).toBe(pWgsl.vertex)
        expect(gWgsl.fragment).toBe(pWgsl.fragment)
      }
      const gGlsl = buildStages(glowMesh, THREE.GLSLNodeBuilder)
      const pGlsl = buildStages(pulseMesh, THREE.GLSLNodeBuilder)
      expect(shaderScopeErrors(gGlsl.vertex, gGlsl.fragment, 'glsl')).toEqual([])
      expect(gGlsl.vertex).toBe(pGlsl.vertex)
      expect(gGlsl.fragment).toBe(pGlsl.fragment)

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

      // Mid-fade checks f^2 curve where f = (1 - t)^1.6.
      for (let i = 0; i < 10; i++) glow.update(0.1) // clock = 1.0, t = 0.5
      const f = (1 - 0.5) ** 1.6
      const f2 = f * f
      glowMesh.getColorAt(0, c0)
      expect(c0.r).toBeCloseTo(tint.r * f2, 4)
      expect(c0.g).toBeCloseTo(tint.g * f2, 4)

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
      pulses.dispose()
    }
  })

  it('uses MeshStandardNodeMaterial + adaptive rough env on mobile headlamp-optics while keeping desktop Physical clearcoat', () => {
    params.set(qualityProfile.def.id, 2)
    const desktopBatch = new HeadlampBatch()
    params.set(qualityProfile.def.id, 1)
    const mobileBatch = new HeadlampBatch()
    try {
      const desktopMat = desktopBatch.housing.material as THREE.Material
      const mobileMat = mobileBatch.housing.material as THREE.Material

      expect(desktopMat).toBeInstanceOf(THREE.MeshPhysicalNodeMaterial)
      expect(mobileMat).toBeInstanceOf(THREE.MeshStandardNodeMaterial)
      expect(mobileMat).not.toBeInstanceOf(THREE.MeshPhysicalNodeMaterial)
      expect(mobileMat.userData.leanFog).toBe('fx')

      for (const f16 of [true, false]) {
        shaderF16Enabled.value = f16
        expect(validateShaderMesh(mobileBatch.housing)).toEqual([])
        expect(validateShaderMesh(desktopBatch.housing)).toEqual([])
      }

      shaderF16Enabled.value = true
      const mobWgsl = buildStages(mobileBatch.housing, THREE.WGSLNodeBuilder)
      const deskWgsl = buildStages(desktopBatch.housing, THREE.WGSLNodeBuilder)
      const mobGlsl = buildStages(mobileBatch.housing, THREE.GLSLNodeBuilder)
      const deskGlsl = buildStages(desktopBatch.housing, THREE.GLSLNodeBuilder)

      expect(mobWgsl.vertex.length + mobWgsl.fragment.length).toBeLessThan(deskWgsl.vertex.length + deskWgsl.fragment.length)
      expect(mobGlsl.vertex.length + mobGlsl.fragment.length).toBeLessThan(deskGlsl.vertex.length + deskGlsl.fragment.length)
    } finally {
      desktopBatch.dispose()
      mobileBatch.dispose()
    }
  })
})
