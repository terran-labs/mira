/**
 * Issue 823: a peak over a low sun stood in a dark smudge. The lost glare and the ridge's shade both read
 * the same covered sun and multiplied. These fail when that smudge can come back: the chain draws the
 * stronger of the two, and the shade eases as land covers the disc but stays whole while the sun shows.
 *
 * Issue 792: cloud already takes the sun's glow where it covers it, so a glare that answered to cloud too
 * dug a dark well round the sun. The probe's compiled shader is run here with and without cloud.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { float, vec4 } from 'three/tsl'

const seen = vi.hoisted(() => ({ calls: 0, cloudOpen: null as number | null, glareReads: null as { node: unknown } | null }))
vi.mock('../../src/fx/post/sunGlare', async original => {
  const real = await original<typeof import('../../src/fx/post/sunGlare')>()
  return {
    ...real,
    coveredSunKept: (a: unknown, b: unknown) => { seen.calls++; return real.coveredSunKept(a, b) },
    coveredSunGlare: (glare: unknown, disc: { node: unknown }, inAir: unknown) => {
      seen.glareReads = disc
      return real.coveredSunGlare(glare, disc, inAir)
    },
    sunProbeCloudOpen: (...args: Parameters<typeof real.sunProbeCloudOpen>) =>
      seen.cloudOpen === null ? real.sunProbeCloudOpen(...args) : float(seen.cloudOpen),
  }
})

import { params, type ParamValue } from '../../shared/params'
import { presetFor, qualityProfile } from '../../src/core/quality'
import { PostChain } from '../../src/fx/post/PostChain'
import { postCoveredSunEase, postCoveredSunRelease, postShaftShadeCovered, postSunGlare, postSunGlareReach } from '../../src/fx/post/params'
import { coveredSunKeptCpu, coveredSunStep, shaftShadeShareCpu, sunGlareFactorCpu } from '../../src/fx/post/sunGlare'

const saved = new Map<string, ParamValue>()
afterEach(() => {
  for (const [id, value] of saved) params.set(id, value)
  saved.clear()
})

type Shader = { wgsl: string; uniforms: Map<string, unknown> }
/** Compile a node as a full-screen WGSL shader without a GPU. */
function compile(node: THREE.Node): Shader {
  const compiler = new THREE.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(compiler, { _bindings: undefined })
  Object.assign(compiler.backend, { renderer: compiler })
  compiler.hasFeature = () => false
  ;(compiler as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
  const material = new THREE.NodeMaterial()
  ;(material as unknown as { fragmentNode: THREE.Node }).fragmentNode = node
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material)
  const builder = new THREE.WGSLNodeBuilder(mesh, compiler) as unknown as {
    scene: THREE.Scene; camera: THREE.Camera; lightsNode: THREE.LightsNode; fragmentShader: string; build(): void
    uniforms: { fragment: { name: string; node: { value: unknown } }[] }
  }
  builder.scene = new THREE.Scene()
  builder.camera = new THREE.PerspectiveCamera()
  builder.lightsNode = new THREE.LightsNode().setLights([new THREE.HemisphereLight()])
  builder.build()
  return { wgsl: builder.fragmentShader, uniforms: new Map(builder.uniforms.fragment.map(u => [u.name, u.node.value])) }
}

type Texel = { x: number; y: number; z: number; w: number }
/**
 * Run a small compiled shader on the CPU for one pixel. Its scalar arithmetic is also JavaScript once the
 * types are gone; coordinates are not worked out, so `depth` answers every depth tap and `texel` every texture.
 */
function run({ wgsl, uniforms }: Shader, pixel: number, depth: number, texel: (u: number) => Texel): Texel {
  const names = [...wgsl.matchAll(/^(?:@.*)?var(?:<private>)? (node\w+) :/gm)].map(m => m[1])
  const body = wgsl.slice(wgsl.indexOf('{', wgsl.indexOf('fn main(')) + 1, wgsl.lastIndexOf('return output;'))
    .replace(/ : i32/g, '').replace(/<[fu]32>/g, '')
  const vec = (x: number, y = x, z = y, w = z) => ({ x, y, z, w })
  const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))
  const scope = {
    fragCoord: { xy: vec(pixel + 0.5, 0.5) }, object: Object.fromEntries(uniforms), render: Object.fromEntries(uniforms),
    vec2: vec, vec3: vec, vec4: vec, f32: Number, u32: Number, clamp, textureDimensions: () => 1, tsl_coord_clampS_clampT_2d: Number,
    select: (no: number, yes: number, on: boolean) => on ? yes : no,
    sqrt: Math.sqrt, sin: Math.sin, cos: Math.cos, floor: Math.floor, min: Math.min, max: Math.max,
    mix: (a: number, b: number, t: number) => a + (b - a) * t,
    smoothstep: (a: number, b: number, v: number) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t) },
    textureLoad: () => depth,
    textureSampleLevel: (_t: unknown, _s: unknown, at: Texel) => texel(at.x),
    textureSample: (_t: unknown, _s: unknown, at: Texel) => texel(at.x),
  }
  return new Function(...Object.keys(scope), `let output = {}, ${names.join(', ')};${body}return output.color`)(...Object.values(scope))
}

type Probe = { node: THREE.Node; textureNeedsUpdate: boolean; updateBefore(frame: unknown): void }
/** Compile the chain's final picture, so every branch of it is built, and its sun probe and the glare's reading of it. */
function compileChain(level: 3 | 4, more: Record<string, ParamValue> = {}, use: (probe: Probe) => void = () => {}) {
  const set = (id: string, value: ParamValue) => {
    if (!saved.has(id)) saved.set(id, params.get(id)!.value)
    params.set(id, value)
  }
  set(qualityProfile.def.id, 1)
  for (const [id, value] of Object.entries({ ...presetFor(level, 'mobile'), ...more })) set(id, value)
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
    const { built } = chain as unknown as { built: { pipeline: { outputNode: THREE.Node }; disposables: object[] } }
    compile(built.pipeline.outputNode)
    const probe = built.disposables.find(d => 'isRTTNode' in d && (d as unknown as THREE.RTTNode).renderTarget?.width === 2) as unknown as Probe
    use(probe)
    return {
      node: probe, probe: compile(probe.node), glareReads: compile(vec4(seen.glareReads!.node as never) as unknown as THREE.Node),
      step: (chain as unknown as { u: { seenStep: { value: THREE.Vector2 } } }).u.seenStep.value,
    }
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

  it('reads land over the disc and never cloud for the glare, while the lens flare reads both (#792)', () => {
    /** The disc's openness as the glare and as the flare read it, from the compiled probe, settled. */
    const read = (depth: number, cloudOpen: number) => {
      seen.cloudOpen = cloudOpen
      try {
        const { probe, glareReads } = compileChain(3, { 'post.flare': 0 })
        const texel = (u: number) => run(probe, u < 0.5 ? 0 : 1, depth, () => ({ x: 0, y: 0, z: 0, w: 0 }))
        return { glare: run(glareReads, 0, depth, texel).x, flare: texel(0.25).x }
      } finally {
        seen.cloudOpen = null
      }
    }
    const SKY = 1, LAND = 0.5
    expect(read(SKY, 1)).toEqual({ glare: 1, flare: 1 })
    const thin = read(SKY, 0.4)
    expect(thin.glare).toBe(1)
    expect(thin.flare).toBeLessThan(1)
    expect(read(SKY, 0)).toEqual({ glare: 1, flare: 0 })
    expect(read(LAND, 1)).toEqual({ glare: 0, flare: 0 })
  })

  it('holds the glare back slowly as land takes the sun, lets go quickly, and recovers from a bad frame', () => {
    const { probe, step } = compileChain(3, { 'post.flare': 0 })
    const SKY = 1, LAND = 0.5
    const next = (depth: number, was: number) => run(probe, 1, depth, () => ({ x: was, y: was, z: 0, w: 0 })).y
    const hold = coveredSunStep(1 / 60, postCoveredSunEase.value, false), release = coveredSunStep(1 / 60, postCoveredSunRelease.value, false)
    expect(release).toBeGreaterThan(hold)
    step.set(hold, release)
    expect(next(LAND, 1)).toBeCloseTo(1 - hold, 6)
    expect(next(SKY, 0)).toBeCloseTo(release, 6)
    expect(next(SKY, Number.NaN)).toBe(1)
    step.set(1, 1)
    for (const was of [0, 1, Number.NaN]) { expect(next(SKY, was)).toBe(1); expect(next(LAND, was)).toBe(0) }
  })

  it('never copies the reading into a texture that went with its graph', () => {
    const draw = vi.spyOn(THREE.RTTNode.prototype as unknown as Probe, 'updateBefore').mockImplementation(() => {})
    try {
      const live = new Set<THREE.Texture>()
      const renderer = {
        initRenderTarget: (t: THREE.RenderTarget) => { live.add(t.texture); t.addEventListener('dispose', () => live.delete(t.texture)) },
        copyTextureToTexture: vi.fn((_from: THREE.Texture, to: THREE.Texture) => { if (!live.has(to)) throw new Error('copied into a texture that is gone') }),
      }
      const { node } = compileChain(3, {}, probe => { probe.textureNeedsUpdate = true; probe.updateBefore({ renderer }) })
      expect(renderer.copyTextureToTexture).toHaveBeenCalledOnce()
      expect(live.size).toBe(0)
      node.textureNeedsUpdate = true
      node.updateBefore({ renderer })
      expect(renderer.copyTextureToTexture).toHaveBeenCalledTimes(2)
    } finally {
      draw.mockRestore()
    }
  })

  it('takes the stronger of the two and never their product', () => {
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
    for (let s = 0; s < 1; s += 0.05) expect(shaftShadeShareCpu(covered, s + 0.05)).toBeGreaterThanOrEqual(shaftShadeShareCpu(covered, s))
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
