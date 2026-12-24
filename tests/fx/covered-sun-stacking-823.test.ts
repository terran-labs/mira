/**
 * Issue 823: a peak over a low sun stood in a dark smudge. The lost glare and the ridge's shade both read
 * the same covered sun and multiplied. These fail when that smudge can come back: the chain draws the
 * stronger of the two, and the shade eases as land covers the disc but stays whole while the sun shows.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { float } from 'three/tsl'

const seen = vi.hoisted(() => ({ calls: 0 }))
vi.mock('../../src/fx/post/sunGlare', async original => {
  const real = await original<typeof import('../../src/fx/post/sunGlare')>()
  return { ...real, coveredSunKept: (a: unknown, b: unknown) => { seen.calls++; return real.coveredSunKept(a, b) } }
})

import { params, type ParamValue } from '../../shared/params'
import { presetFor, qualityProfile } from '../../src/core/quality'
import { PostChain } from '../../src/fx/post/PostChain'
import { postShaftShadeCovered, postCoveredSunEase, postSunGlare, postSunGlareReach } from '../../src/fx/post/params'
import { coveredSunKept, coveredSunKeptCpu, coveredSunStep, shaftShadeShareCpu, sunGlareFactorCpu } from '../../src/fx/post/sunGlare'

const saved = new Map<string, ParamValue>()
afterEach(() => {
  for (const [id, value] of saved) params.set(id, value)
  saved.clear()
})

/** Compile the chain's final picture as WGSL without a GPU, so every branch of it is built. */
function compileChain(level: 3 | 4) {
  const set = (id: string, value: ParamValue) => {
    if (!saved.has(id)) saved.set(id, params.get(id)!.value)
    params.set(id, value)
  }
  set(qualityProfile.def.id, 1)
  for (const [id, value] of Object.entries(presetFor(level, 'mobile'))) set(id, value)
  const renderer = new THREE.WebGPURenderer({ canvas: { width: 551, height: 1144 } as HTMLCanvasElement })
  Object.assign(renderer, { _nodes: { nodeFrame: new THREE.NodeFrame() }, getContext: () => null, backend: { device: {} } })
  const scene = new THREE.Scene(), sun = new THREE.DirectionalLight()
  sun.castShadow = true
  scene.add(sun)
  const render = vi.spyOn(THREE.RenderPipeline.prototype, 'render').mockImplementation(() => {})
  const chain = new PostChain(
    { quality: { postTier: 'lite', getQualityState: () => ({ level }) } },
    { sunDirection: new THREE.Vector3(0.4, 0.5, 0.7) },
  )
  try {
    chain.render(renderer, scene, new THREE.PerspectiveCamera(60, 551 / 1144, 0.1, 2000))
    const node = (chain as unknown as { built: { pipeline: { outputNode: THREE.Node } } }).built.pipeline.outputNode
    const compiler = new THREE.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
    Object.assign(compiler, { _bindings: undefined })
    Object.assign(compiler.backend, { renderer: compiler })
    compiler.hasFeature = () => false
    ;(compiler as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
    const material = new THREE.NodeMaterial()
    ;(material as unknown as { fragmentNode: THREE.Node }).fragmentNode = node
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material)
    const builder = new THREE.WGSLNodeBuilder(mesh, compiler) as unknown as {
      scene: THREE.Scene; camera: THREE.Camera; lightsNode: THREE.LightsNode; build(): void
    }
    builder.scene = new THREE.Scene()
    builder.camera = new THREE.PerspectiveCamera()
    builder.lightsNode = new THREE.LightsNode().setLights([new THREE.HemisphereLight()])
    builder.build()
  } finally {
    chain.dispose()
    render.mockRestore()
  }
}

describe('a covered sun darkens the sky once (#823)', () => {
  it('draws the lost glare and the ridge shade through the stronger-of-two rule', () => {
    seen.calls = 0
    compileChain(3)
    expect(seen.calls).toBeGreaterThan(0)
  })

  it('takes the stronger of the two and never their product', () => {
    expect((coveredSunKept(float(0.4), float(0.6)) as unknown as { method: string }).method).toBe('min')
    for (let d = 0; d <= 1; d += 0.05) {
      const glare = sunGlareFactorCpu(postSunGlare.value, 0, d, postSunGlareReach.value)
      for (const shade of [1, 0.9, 0.7, 0.42]) {
        const kept = coveredSunKeptCpu(glare, shade)
        expect(kept).toBe(Math.min(glare, shade))
        if (glare < 1 && shade < 1) expect(kept).toBeGreaterThan(glare * shade)
      }
    }
  })

  it('keeps the whole shade while the sun shows and eases it smoothly as land covers the disc', () => {
    const covered = postShaftShadeCovered.value
    expect(shaftShadeShareCpu(covered, 1)).toBe(1)
    expect(shaftShadeShareCpu(covered, 0)).toBe(covered)
    expect(covered, 'the smudge behind a peak').toBeLessThan(1)
    for (let s = 0; s < 1; s += 0.05) expect(shaftShadeShareCpu(covered, s + 0.05)).toBeGreaterThan(shaftShadeShareCpu(covered, s))
    expect(shaftShadeShareCpu(Number.NaN, Number.NaN)).toBe(1)
  })

  it('follows a cliff over the disc without a step in the sky, alike at any frame rate, and starts fresh after a cut', () => {
    const ease = postCoveredSunEase.value, covered = postShaftShadeCovered.value
    const after = (fps: number, seconds: number) => {
      let seen = 1
      for (let i = 0; i < Math.round(seconds * fps); i++) seen += (0 - seen) * coveredSunStep(1 / fps, ease, false)
      return seen
    }
    // The disc gone in one frame moves the shade by less than a twentieth of itself a frame at 60.
    expect(shaftShadeShareCpu(covered, 1) - shaftShadeShareCpu(covered, 1 - coveredSunStep(1 / 60, ease, false))).toBeLessThan(0.05)
    expect(after(120, 1)).toBeCloseTo(after(30, 1), 6)
    expect(after(60, ease * 5)).toBeLessThan(0.01)
    expect(coveredSunStep(1 / 60, ease, true)).toBe(1)
    expect(coveredSunStep(Number.NaN, ease, false)).toBe(1)
    expect(coveredSunStep(1 / 60, 0, false)).toBe(1)
  })
})
