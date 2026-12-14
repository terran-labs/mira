/**
 * Wave 44A Mobile High `lite` god-ray diet on v26.12.1408 (#445, preserving #699):
 * - `skyCloudField(..., leanOctaves = true)` on `maskTex` (`tier !== 'full'`) evaluates 2-octave
 *   macro cloud FBM (region + p1 + p2, RMS re-normalized by 0.72154), cutting 40% of cloud noise
 *   hashes across quarter-res `maskTex` while leaving `AlienSkyMesh`, Desktop `full`, AND the 1x1
 *   `sunSeen` probe on full 4-octave `skyCloudField` so #699 cloud-edge glare/flare occlusion
 *   matches the sky dome pixel-for-pixel.
 * - `godRayTaps('lite')` drops from 8 -> 6 (36 effective cascade samples with IGN dither),
 *   cutting 25% of `raysFirst` + `raysTex` taps while keeping `godRayTaps('full') === 12`.
 * - `reworkShafts` composite reads quarter-res `raysTex` with a single hardware-bilinear tap on
 *   `lite` (`THREE.LinearFilter`), keeping Desktop `full`'s 4-tap kernel byte-identical.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { Fn, uniform, vec2, vec3 } from 'three/tsl'
import { params, type ParamValue } from '../../shared/params'
import { presetFor, qualityProfile } from '../../src/core/quality'
import { godRayTaps } from '../../src/fx/post/godRays'
import { PostChain } from '../../src/fx/post/PostChain'
import { AlienSkyMesh, skyCloudField } from '../../src/world/sky/AlienSkyMesh'
import { buildStages, shaderScopeErrors, validateShaderMesh } from '../lib/shaderScope'

function buildNodeStages(
  node: THREE.Node,
  lang: 'wgsl' | 'glsl',
  f16: boolean,
): { vertex: string; fragment: string } {
  const renderer = new THREE.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = (feature: string) => f16 && feature === 'shader-f16'
  ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera()
  const sky = new THREE.HemisphereLight()
  const geom = new THREE.PlaneGeometry(2, 2)
  const mat = new THREE.NodeMaterial()
  ;(mat as unknown as { fragmentNode: THREE.Node }).fragmentNode = node
  const mesh = new THREE.Mesh(geom, mat)
  scene.add(mesh, sky)
  try {
    const Builder = lang === 'wgsl' ? THREE.WGSLNodeBuilder : THREE.GLSLNodeBuilder
    const b = new Builder(mesh, renderer) as unknown as {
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
    scene.remove(mesh)
    mat.dispose()
    geom.dispose()
  }
}

interface BuiltPost {
  pipeline: { outputNode: THREE.Node }
  sunSeenTex: { node: THREE.Node } | null
  maskTex: { node: THREE.Node } | null
  raysFirstTex: { node: THREE.Node } | null
  raysTex: { node: THREE.Node; renderTarget?: THREE.RenderTarget } | null
}

function compileAll(node: THREE.Node) {
  return {
    wgslF16: buildNodeStages(node, 'wgsl', true),
    wgslF32: buildNodeStages(node, 'wgsl', false),
    glsl: buildNodeStages(node, 'glsl', false),
  }
}

function buildGodRayTier(tier: 'lite' | 'full', level: 3 | 4) {
  const renderer = new THREE.WebGPURenderer({ canvas: { width: 551, height: 1144 } as HTMLCanvasElement })
  Object.assign(renderer, { _nodes: { nodeFrame: new THREE.NodeFrame() }, getContext: () => null, backend: { device: {} } })
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(60, 551 / 1144, 0.1, 2000)
  const sun = new THREE.DirectionalLight()
  sun.castShadow = true
  scene.add(sun)
  const renderSpy = vi.spyOn(THREE.RenderPipeline.prototype, 'render').mockImplementation(() => {})
  const chain = new PostChain(
    { quality: { postTier: tier, getQualityState: () => ({ level }) } },
    {
      sunDirection: new THREE.Vector3(0.4, 0.5, 0.7),
      clouds: {
        coverage: 0.4, density: 0.6, scale: 0.0002, elevation: 0.5, speed: 0.01,
        offset: { x: 0, y: 0 }, atmosphere: 1, worldSize: 2048,
      } as never,
    },
  )
  chain.render(renderer, scene, camera)
  const built = (chain as unknown as { built: BuiltPost }).built
  try {
    return {
      raysFilter: {
        min: built.raysTex?.renderTarget?.texture?.minFilter,
        mag: built.raysTex?.renderTarget?.texture?.magFilter,
      },
      mask: compileAll(built.maskTex!.node),
      sunSeen: compileAll(built.sunSeenTex!.node),
      raysFirst: compileAll(built.raysFirstTex!.node),
      raysTex: compileAll(built.raysTex!.node),
      pipeline: compileAll(built.pipeline.outputNode),
    }
  } finally {
    chain.dispose()
    renderSpy.mockRestore()
  }
}

describe('Wave 44A Mobile High lite god-ray diet & #699 cloud occlusion parity (#445)', () => {
  const saved = new Map<string, ParamValue>()
  const setParam = (id: string, value: ParamValue) => {
    if (!saved.has(id)) {
      const p = params.get(id)
      if (p) saved.set(id, p.value)
    }
    params.set(id, value)
  }

  afterEach(() => {
    for (const [id, value] of saved) params.set(id, value)
    saved.clear()
  })

  it('sets godRayTaps(lite) = 6 while keeping full = 12 and base/off = 0', () => {
    expect(godRayTaps('lite')).toBe(6)
    expect(godRayTaps('full')).toBe(12)
    expect(godRayTaps('base')).toBe(0)
    expect(godRayTaps('off')).toBe(0)
  })

  it('trims lite maskTex/cascade/composite while keeping full unchanged and sunSeen #699-exact on both tiers', () => {
    // 1. Mobile High `lite` (gfx=3)
    setParam(qualityProfile.def.id, 1)
    for (const [k, v] of Object.entries(presetFor(3, 'mobile'))) if (params.get(k)) setParam(k, v)
    setParam('post.shafts', 0.8)
    setParam('post.shaftRework', 1)
    setParam('post.clouds', 0)
    const lite = buildGodRayTier('lite', 3)

    // 2. Desktop Cinematic `full` (gfx=4, sky clouds active for matched comparison)
    setParam(qualityProfile.def.id, 2)
    for (const [k, v] of Object.entries(presetFor(4, 'desktop'))) if (params.get(k)) setParam(k, v)
    setParam('post.shafts', 0.8)
    setParam('post.shaftRework', 1)
    setParam('post.clouds', 0)
    const full = buildGodRayTier('full', 4)

    // All 5 passes compile with 0 shaderScopeErrors across WGSL f16, WGSL f32, and GLSL on both tiers.
    for (const [tierName, pack] of [['lite', lite], ['full', full]] as const) {
      for (const passName of ['mask', 'sunSeen', 'raysFirst', 'raysTex', 'pipeline'] as const) {
        for (const [lang, stage] of [
          ['wgsl', pack[passName].wgslF16],
          ['wgsl', pack[passName].wgslF32],
          ['glsl', pack[passName].glsl],
        ] as const) {
          expect(shaderScopeErrors(stage.vertex, stage.fragment, lang), `${tierName}.${passName} (${lang})`).toEqual([])
        }
      }
    }

    // Hardware bilinear filtering is active on raysTex so single-tap lite composite is smooth.
    expect(lite.raysFilter.min).toBe(THREE.LinearFilter)
    expect(lite.raysFilter.mag).toBe(THREE.LinearFilter)

    // Cascade loop counts: 6 taps on lite vs 12 taps on full across WGSL and GLSL.
    for (const stage of [lite.raysFirst.wgslF16, lite.raysFirst.wgslF32, lite.raysFirst.glsl, lite.raysTex.wgslF16, lite.raysTex.wgslF32, lite.raysTex.glsl]) {
      expect(stage.fragment).toMatch(/<\s*6\b/)
      expect(stage.fragment).not.toMatch(/<\s*8\b/)
    }
    for (const stage of [full.raysFirst.wgslF16, full.raysFirst.wgslF32, full.raysFirst.glsl, full.raysTex.wgslF16, full.raysTex.wgslF32, full.raysTex.glsl]) {
      expect(stage.fragment).toMatch(/<\s*12\b/)
    }

    // Quarter-res maskTex uses 2-octave leanOctaves (0.72154) on lite and 4-octave (0.125) on full.
    for (const variant of ['wgslF16', 'wgslF32', 'glsl'] as const) {
      const lMask = lite.mask[variant].fragment
      const fMask = full.mask[variant].fragment
      expect(lMask).toContain('0.72154')
      expect(lMask).not.toContain('0.125')
      expect(fMask).toContain('0.125')
      expect(fMask).not.toContain('0.72154')
      expect(lMask.length).toBeLessThan(fMask.length)

      // 1x1 sunSeen keeps full 4-octave skyCloudField on BOTH lite and full for exact #699 cloud-edge occlusion.
      expect(lite.sunSeen[variant].fragment).toContain('0.125')
      expect(lite.sunSeen[variant].fragment).not.toContain('0.72154')
      expect(lite.sunSeen[variant].fragment).toBe(full.sunSeen[variant].fragment)
    }

    // Single-tap raysTex composite on lite vs 4-tap on full.
    const countSampleLevel = (src: string) => (src.match(/textureSampleLevel\s*\(/g) ?? []).length
    expect(countSampleLevel(lite.pipeline.wgslF16.fragment)).toBeLessThan(countSampleLevel(full.pipeline.wgslF16.fragment))
    expect(lite.pipeline.wgslF16.fragment).not.toMatch(/textureSampleLevel\s*\([^)]+\)\s*\+\s*textureSampleLevel\s*\([^)]+\)\s*\)\s*\*\s*vec4<f32>\(\s*0\.5\s*\)/)
  })

  it('preserves AlienSkyMesh #699 cloud solar occlusion and byte-identical default skyCloudField', () => {
    const mkInputs = () => ({
      coverage: uniform(0.4),
      density: uniform(0.6),
      scale: uniform(0.0002),
      elevation: uniform(0.5),
      speed: uniform(0.01),
      offset: uniform(new THREE.Vector2()),
    })
    const dir = vec3(0.2, 0.8, 0.5).normalize()
    const defOut = buildNodeStages(Fn(() => vec2(skyCloudField(dir, mkInputs()).opacity, 1).xyxy)(), 'wgsl', true)
    const expFalse = buildNodeStages(Fn(() => vec2(skyCloudField(dir, mkInputs(), undefined, false).opacity, 1).xyxy)(), 'wgsl', true)
    const leanTrue = buildNodeStages(Fn(() => vec2(skyCloudField(dir, mkInputs(), undefined, true).opacity, 1).xyxy)(), 'wgsl', true)
    expect(defOut.fragment).toBe(expFalse.fragment)
    expect(leanTrue.fragment.length).toBeLessThan(defOut.fragment.length)
    expect(shaderScopeErrors(leanTrue.vertex, leanTrue.fragment, 'wgsl')).toEqual([])

    // Sky dome builds cleanly on both WGSL and GLSL with full 4-octave clouds (not leanOctaves).
    const sky = new AlienSkyMesh()
    try {
      expect(validateShaderMesh(sky)).toEqual([])
      const skyWgsl = buildStages(sky, THREE.WGSLNodeBuilder).fragment
      expect(skyWgsl).toContain('0.125')
      expect(skyWgsl).not.toContain('0.72154')
    } finally {
      sky.geometry.dispose()
      ;(sky.material as THREE.Material).dispose()
    }
  })
})
