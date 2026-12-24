/**
 * Issue #212: Seamless flowing-to-still lava river-to-pool transition.
 *
 * Invariants held:
 *  1. `lavaConfluenceFlow` converges continuously to the still pool's world-space advection at
 *     `settle = 1` (zero excess velocity, identical phase offsets `off0 === off1 === stillFlowOffset`,
 *     exact `stillDir`, exact `varianceGain = 1`) and breaks up mid-confluence (`0 < settle < 1`)
 *     organically without perturbing endpoints.
 *  2. `confluenceLine` marks every trailing river point within `IN_STILL` of a lava pool as fully
 *     settled (`blend = 1`) so no ribbon vertex sitting at pool height retains `blend < 1`.
 *  3. Unified `lavaSea` and `lavaRiver` compile cleanly across WGSL f16/f32 and GLSL with zero
 *     scope errors, zero extra sampled textures, and byte-identical WGSL (1 shared WebGPU pipeline).
 */
import * as T from 'three/webgpu'
import { afterEach, describe, expect, it } from 'vitest'
import '../../src/world/terrain/settings'
import '../../src/core/quality'
import { applyPlanet } from '../../src/world/planets'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { confluenceLine, receivingWater, waterRiverLines } from '../../src/world/water/falls'
import { LAVA_RIVER_FLOW, createLavaMaterial, lavaConfluenceFlow } from '../../src/fx/material'
import { shaderScopeErrors } from '../lib/shaderScope'

function buildStages(
  mesh: T.Mesh,
  Builder: typeof T.WGSLNodeBuilder | typeof T.GLSLNodeBuilder,
  f16: boolean,
): { vertex: string; fragment: string } {
  const renderer = new T.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = (name: string) => f16 && name === 'shader-f16'
  ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
  const scene = new T.Scene()
  const camera = new T.PerspectiveCamera()
  const sky = new T.HemisphereLight()
  scene.add(mesh, sky)
  try {
    const b = new Builder(mesh, renderer) as unknown as {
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

describe('lava river-to-pool continuous world-space flow blend (#212)', () => {
  afterEach(() => {
    applyPlanet('volcanic', 1, { nameSeed: 0 })
  })

  it('converges identically to still pool advection at settle = 1 and boosts downstream flow at settle = 0', () => {
    const riverDir: readonly [number, number] = [Math.cos(2.927), Math.sin(2.927)]
    const stillDir: readonly [number, number] = [Math.cos(0.7), Math.sin(0.7)]

    for (const flowMag of [0, 0.37, 1.25, 19.4]) {
      for (const n of [0, 0.25, 0.5, 0.75, 1]) {
        const atPool = lavaConfluenceFlow(1, riverDir, stillDir, flowMag, n)
        expect(atPool.settleOrganic).toBe(1)
        expect(atPool.flowAmt).toBe(0)
        expect(atPool.excess).toEqual([0, 0])
        expect(atPool.dir[0]).toBeCloseTo(stillDir[0], 6)
        expect(atPool.dir[1]).toBeCloseTo(stillDir[1], 6)
        expect(atPool.varianceGain).toBeCloseTo(1, 6)
        expect(atPool.off0[0]).toBeCloseTo(stillDir[0] * flowMag, 6)
        expect(atPool.off0[1]).toBeCloseTo(stillDir[1] * flowMag, 6)
        expect(atPool.off1[0]).toBeCloseTo(atPool.off0[0], 6)
        expect(atPool.off1[1]).toBeCloseTo(atPool.off0[1], 6)

        const atRiver = lavaConfluenceFlow(0, riverDir, stillDir, flowMag, n)
        expect(atRiver.settleOrganic).toBe(0)
        expect(atRiver.flowAmt).toBe(1)
        expect(atRiver.dir[0]).toBeCloseTo(riverDir[0], 5)
        expect(atRiver.dir[1]).toBeCloseTo(riverDir[1], 5)
        expect(atRiver.excess[0]).toBeCloseTo(riverDir[0] * LAVA_RIVER_FLOW.speedBoost - stillDir[0], 5)
        expect(atRiver.excess[1]).toBeCloseTo(riverDir[1] * LAVA_RIVER_FLOW.speedBoost - stillDir[1], 5)
      }
    }

    // Mid-confluence (settle = 0.5): organic noise modulates transition cleanly without breaking [0, 1].
    const lo = lavaConfluenceFlow(0.5, riverDir, stillDir, 2.5, 0)
    const hi = lavaConfluenceFlow(0.5, riverDir, stillDir, 2.5, 1)
    expect(hi.settleOrganic - lo.settleOrganic).toBeGreaterThan(0.2)
    expect(lo.settleOrganic).toBeGreaterThan(0)
    expect(hi.settleOrganic).toBeLessThan(1)
  })

  it('settles every trailing lava river point at pool level to blend = 1 on Volcanic worlds', () => {
    for (const seed of [1, 290489]) {
      applyPlanet('volcanic', seed, { nameSeed: 1 })
      const data = generateTerrain(seed, currentTerrainSettings())
      sealSeam(data)
      const ground = new HeightSampler(data)
      const stillAt = receivingWater(data.lava, 0, true)
      const lines = waterRiverLines(data, ground, 0)!
      let checkedInStill = 0
      for (const line of lines) {
        if (line.length < 2) continue
        const conf = confluenceLine(line, stillAt)
        const last = conf[conf.length - 1]
        if (last.y > stillAt(last.x, last.z) + 0.3) continue
        for (let i = conf.length - 1; i >= 0; i--) {
          const p = conf[i]
          if (p.y <= stillAt(p.x, p.z) + 0.3) {
            expect(p.blend).toBe(1)
            checkedInStill++
          } else {
            break
          }
        }
      }
      expect(checkedInStill).toBeGreaterThan(0)
    }
  }, 60_000)

  it('keeps lavaSea and lavaRiver WGSL byte-identical with zero scope errors and zero extra textures', () => {
    const geo = new T.PlaneGeometry(4, 4, 2, 2)
    geo.rotateX(-Math.PI / 2)
    const n = geo.attributes.position.count
    geo.setAttribute('edge', new T.BufferAttribute(new Float32Array(n).fill(1e4), 1))
    geo.setAttribute('confluence', new T.BufferAttribute(new Float32Array(n * 2).fill(1), 2))

    const lavaSea = createLavaMaterial({ shoreline: true, far: true, clipmap: true })
    const lavaRiver = createLavaMaterial({ river: true, shoreline: true, confluence: true })
    const seaMesh = new T.Mesh(geo, lavaSea.material)
    const riverMesh = new T.Mesh(geo, lavaRiver.material)

    try {
      lavaSea.update(0.016, 0, 1, 1)
      lavaRiver.update(0.016, 0, 1, 1)

      const seaF16 = buildStages(seaMesh, T.WGSLNodeBuilder, true)
      const rivF16 = buildStages(riverMesh, T.WGSLNodeBuilder, true)
      const seaF32 = buildStages(seaMesh, T.WGSLNodeBuilder, false)
      const rivGlsl = buildStages(riverMesh, T.GLSLNodeBuilder, false)

      for (const [label, st, lang] of [
        ['sea-f16', seaF16, 'wgsl'],
        ['river-f16', rivF16, 'wgsl'],
        ['sea-f32', seaF32, 'wgsl'],
        ['river-glsl', rivGlsl, 'glsl'],
      ] as const) {
        expect(shaderScopeErrors(st.vertex, st.fragment, lang), label).toEqual([])
      }

      expect(seaF16.vertex).toBe(rivF16.vertex)
      expect(seaF16.fragment).toBe(rivF16.fragment)
      // Must derive world-space flow tangent in uniform control flow via derivatives (no extra textures).
      expect(rivF16.fragment).toMatch(/dpdx/)
      expect((rivF16.fragment.match(/texture_2d/g) ?? []).length).toBeLessThanOrEqual(2)
    } finally {
      geo.dispose()
      lavaSea.material.dispose()
      lavaRiver.material.dispose()
    }
  })
})
