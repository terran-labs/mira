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
import { params, type ParamValue } from '../../shared/params'
import { presetFor, qualityProfile } from '../../src/core/quality'
import { PostChain } from '../../src/fx/post/PostChain'
import { shaderScopeErrors } from '../lib/shaderScope'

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

  // A computer's sky and a phone's need not be the same one (sky.paintedDeck, #954), so both tiers are built with the same sky
  // here: the dome's own clouds, then the painted ones.
  it.each([0, 3])('compiles every god-ray pass on the lite and full tiers and keeps the sun probe identical on both, painted sky %i (#699)', (paintedSky) => {
    // 1. Mobile High `lite` (gfx=3)
    setParam(qualityProfile.def.id, 1)
    for (const [k, v] of Object.entries(presetFor(3, 'mobile'))) if (params.get(k)) setParam(k, v)
    setParam('post.shafts', 0.8)
    setParam('post.shaftRework', 1)
    setParam('post.clouds', 0)
    setParam('sky.paintedDeck', paintedSky)
    const lite = buildGodRayTier('lite', 3)

    // 2. Desktop Cinematic `full` (gfx=4, sky clouds active for matched comparison)
    setParam(qualityProfile.def.id, 2)
    for (const [k, v] of Object.entries(presetFor(4, 'desktop'))) if (params.get(k)) setParam(k, v)
    setParam('post.shafts', 0.8)
    setParam('post.shaftRework', 1)
    setParam('post.clouds', 0)
    setParam('sky.paintedDeck', paintedSky)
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

    // The one-pixel sun probe is the same shader on both tiers, so the lite tier hides glare behind a
    // cloud edge exactly where the full tier does (#699). This compares the two tiers with each other,
    // not with the sky's own cloud field.
    for (const variant of ['wgslF16', 'wgslF32', 'glsl'] as const) {
      expect(lite.sunSeen[variant].fragment).toBe(full.sunSeen[variant].fragment)
    }
  })
})
