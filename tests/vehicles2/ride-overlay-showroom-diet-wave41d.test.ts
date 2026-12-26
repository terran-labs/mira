/**
 * Wave 41D (#151, #445): `rideHullOverlay.ts` (`2x` `RenderPipeline` + `?post=off` fallback)
 * and `showroom.ts` (`merged16|s` `ctMats` skip + `showroomSafeNorm3` + `tyre4` pipeline parity).
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { float, texture, uv, vec3, vec4 } from 'three/tsl'
import { params, type ParamValue } from '../../shared/params'
import { presetFor, qualityProfile, vehicleShading } from '../../src/core/quality'
import { PostChain } from '../../src/fx/post/PostChain'
import {
  RideHullOverlayPass,
  buildRideFallbackFragmentNode,
  buildRideOverlayCompositeNode,
} from '../../src/fx/post/rideHullOverlay'
import { applyShowroom, setRole } from '../../src/vehicles/skins/showroom'
import { mergeStatic } from '../../src/vehicles/skins/mergeStatic'
import { shaderScopeErrors } from '../lib/shaderScope'

type Built = {
  scene: THREE.Scene
  camera: THREE.Camera
  lightsNode: THREE.LightsNode
  build(): void
  vertexShader: string
  fragmentShader: string
}

function buildWithF16(
  mesh: THREE.Mesh,
  Builder: typeof THREE.WGSLNodeBuilder | typeof THREE.GLSLNodeBuilder,
  hasF16: boolean,
): { vertex: string; fragment: string } {
  const renderer = new THREE.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = (feature: string) => hasF16 && feature === 'shader-f16'
  ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(), sky = new THREE.HemisphereLight()
  let top: THREE.Object3D = mesh
  while (top.parent) top = top.parent
  scene.add(top, sky)
  try {
    const b = new Builder(mesh, renderer) as unknown as Built
    b.scene = scene
    b.camera = camera
    b.lightsNode = new THREE.LightsNode().setLights([sky])
    b.build()
    return { vertex: b.vertexShader, fragment: b.fragmentShader }
  } finally {
    scene.remove(top)
  }
}

function wgslTextureUse(fragment: string) {
  const allTextures = new Set(Array.from(
    fragment.matchAll(/\bvar\s+(\w+)\s*:\s*texture_(?:depth_)?(?:1d|2d|2d_array|3d|cube|cube_array|multisampled_2d|external)\b/g),
    match => match[1],
  ))
  const dimensionQueries = Array.from(fragment.matchAll(/\btextureDimensions\(\s*(\w+)/g), match => match[1])
  const unresolvedTextureQueries = dimensionQueries.filter(texture => !allTextures.has(texture))
  const sampledTextures = fragment.match(/\bvar\s+\w+\s*:\s*texture_(?:depth_)?(?:1d|2d|2d_array|3d|cube|cube_array|multisampled_2d|external)\b/g) ?? []
  return { sampledTextures: sampledTextures.length, unresolvedTextureQueries }
}

/**
 * The overlay samples inside branches that differ from pixel to pixel. WebGPU refuses a shader whose
 * texture reads there leave the mip level to the GPU (`textureSample`), and the Ride view would not draw.
 */
function expectExplicitSampling(fragment: string, label: string): void {
  expect(fragment, `${label}: implicit texture sample`).not.toMatch(/\btextureSample\s*\(/)
  expect(fragment, `${label}: samples its textures`).toContain('textureSampleLevel')
}

describe('Wave 41D: rideHullOverlay & showroom shader diet (#151, #445)', () => {
  const savedParams = new Map<string, ParamValue>()
  const setParam = (id: string, value: ParamValue) => {
    if (!savedParams.has(id)) {
      const p = params.get(id)
      if (p) savedParams.set(id, p.value)
    }
    params.set(id, value)
  }

  afterEach(() => {
    for (const [id, value] of savedParams) params.set(id, value)
    savedParams.clear()
  })

  it('compiles the Ride overlay on both post tiers, the fallback and reversed depth, inside the 16 texture limit', () => {
    setParam(qualityProfile.def.id, 1)
    for (const [id, value] of Object.entries(presetFor(2, 'mobile'))) setParam(id, value)

    const renderSpy = vi.spyOn(THREE.RenderPipeline.prototype, 'render').mockImplementation(() => {})
    const geom = new THREE.PlaneGeometry(2, 2)

    const compileNode = (node: THREE.Node) => {
      const material = new THREE.NodeMaterial()
      material.fragmentNode = node
      const mesh = new THREE.Mesh(geom, material)
      try {
        return {
          wgslF16: buildWithF16(mesh, THREE.WGSLNodeBuilder, true),
          wgslF32: buildWithF16(mesh, THREE.WGSLNodeBuilder, false),
          glsl: buildWithF16(mesh, THREE.GLSLNodeBuilder, false),
        }
      } finally {
        material.dispose()
      }
    }

    const compilePost = (tier: 'base' | 'lite') => {
      const renderer = new THREE.WebGPURenderer({ canvas: { width: 551, height: 1144 } as HTMLCanvasElement })
      Object.assign(renderer, { _nodes: { nodeFrame: new THREE.NodeFrame() }, getContext: () => null, backend: { device: {} } })
      const scene = new THREE.Scene()
      const camera = new THREE.PerspectiveCamera(60, 551 / 1144, 0.1, 2000)
      scene.add(new THREE.DirectionalLight())
      const chain = new PostChain(
        { quality: { postTier: tier, getQualityState: () => ({ level: 2 }) } },
        { sunDirection: new THREE.Vector3(0.4, 0.5, 0.7) },
      )
      try {
        chain.render(renderer, scene, camera)
        const built = chain['built']!
        const ride = built.disposables.find((node): node is THREE.RTTNode =>
          node instanceof THREE.RTTNode && node.name === 'Ride hull, atmosphere and contour',
        )
        if (!ride?.node) throw new Error(`Missing Ride layer on the ${tier} graph`)
        return {
          final: compileNode(built.pipeline.outputNode),
          ride: compileNode(ride.node),
        }
      } finally {
        chain.dispose()
      }
    }

    try {
      const base = compilePost('base')
      const lite = compilePost('lite')

      for (const [tier, stages] of [['base', base], ['lite', lite]] as const) {
        for (const [stage, shaders] of Object.entries(stages)) {
          for (const [backend, shader] of Object.entries(shaders)) {
            const label = `${tier} ${stage} ${backend}`
            const language = backend === 'glsl' ? 'glsl' : 'wgsl'
            expect(shaderScopeErrors(shader.vertex, shader.fragment, language), label).toEqual([])
            if (language === 'wgsl') {
              const { sampledTextures, unresolvedTextureQueries } = wgslTextureUse(shader.fragment)
              expect(unresolvedTextureQueries, `${label}: unresolved textureDimensions bindings`).toEqual([])
              // The WebGPU baseline allows 16 sampled texture bindings per shader stage.
              expect(sampledTextures, `${label}: sampled texture bindings`).toBeLessThanOrEqual(16)
              if (stage === 'ride') expectExplicitSampling(shader.fragment, label)
            }
          }
        }
      }

      // Verify ?post=off fallback AND reversed-Z composite path compile cleanly with ClampToEdgeWrapping.
      const pass = new RideHullOverlayPass()
      const fbMat = new THREE.NodeMaterial()
      const revMat = new THREE.NodeMaterial()
      try {
        fbMat.fragmentNode = buildRideFallbackFragmentNode(pass.uniforms, THREE.ACESFilmicToneMapping, THREE.SRGBColorSpace)
        const fbG = buildWithF16(new THREE.Mesh(geom, fbMat), THREE.GLSLNodeBuilder, false)
        expect(shaderScopeErrors(fbG.vertex, fbG.fragment, 'glsl')).toEqual([])
        for (const hasF16 of [true, false]) {
          const label = `fallback, ${hasF16 ? 'half' : 'full'} precision`
          const fbW = buildWithF16(new THREE.Mesh(geom, fbMat), THREE.WGSLNodeBuilder, hasF16)
          expect(shaderScopeErrors(fbW.vertex, fbW.fragment, 'wgsl'), label).toEqual([])
          expect(wgslTextureUse(fbW.fragment).sampledTextures, `${label}: sampled texture bindings`).toBeLessThanOrEqual(16)
          expectExplicitSampling(fbW.fragment, label)
        }

        // The composite over the scene's own depth, with the depth buffer reversed and not.
        const sceneDepthTex = new THREE.DepthTexture(1, 1)
        const sceneDepth = texture(sceneDepthTex)
        try {
          for (const reversedDepth of [true, false]) {
            const label = `composite, reversed depth ${reversedDepth}`
            const { wgslF16, wgslF32, glsl } = compileNode(vec4(
              buildRideOverlayCompositeNode(vec3(0.2, 0.4, 0.6), uv(), pass.uniforms, {
                sampleSceneDepth: at => sceneDepth.sample(at).level(float(0)).r,
                reversedDepth,
              }),
              float(1),
            ))
            for (const wgsl of [wgslF16, wgslF32]) {
              expect(shaderScopeErrors(wgsl.vertex, wgsl.fragment, 'wgsl'), label).toEqual([])
              expectExplicitSampling(wgsl.fragment, label)
            }
            expect(shaderScopeErrors(glsl.vertex, glsl.fragment, 'glsl'), label).toEqual([])
          }
        } finally {
          sceneDepthTex.dispose()
        }

        revMat.fragmentNode = buildRideOverlayCompositeNode(
          new THREE.Color(0.2, 0.3, 0.4),
          pass.uniforms.invSize,
          pass.uniforms,
          { reversedDepth: true },
        )
        const revW = buildWithF16(new THREE.Mesh(geom, revMat), THREE.WGSLNodeBuilder, true)
        const revG = buildWithF16(new THREE.Mesh(geom, revMat), THREE.GLSLNodeBuilder, false)
        expect(shaderScopeErrors(revW.vertex, revW.fragment, 'wgsl')).toEqual([])
        expect(shaderScopeErrors(revG.vertex, revG.fragment, 'glsl')).toEqual([])
        expect(wgslTextureUse(revW.fragment).unresolvedTextureQueries).toEqual([])

        // Regression guard for Liquid Glass (hud.glass = 0) multi-pipeline compilation:
        // compiling the same ride overlay node across two separate WGSLNodeBuilders where
        // the second shader shifts texture binding indices must never leave an unresolved
        // nodeUniform0 reference in textureDimensions().
        const shiftedMat = new THREE.NodeMaterial()
        try {
          shiftedMat.fragmentNode = revMat.fragmentNode
          const secondW = buildWithF16(new THREE.Mesh(geom, shiftedMat), THREE.WGSLNodeBuilder, false)
          expect(shaderScopeErrors(secondW.vertex, secondW.fragment, 'wgsl')).toEqual([])
          expect(wgslTextureUse(secondW.fragment).unresolvedTextureQueries).toEqual([])
        } finally {
          shiftedMat.dispose()
        }
      } finally {
        fbMat.dispose()
        revMat.dispose()
        pass.dispose()
      }
    } finally {
      geom.dispose()
      renderSpy.mockRestore()
    }
  })

  it('compiles suspension, paint and tyre showroom shaders at both vehicle shading tiers', () => {
    const box = () => new THREE.BoxGeometry(1, 1, 1)
    const std = (name: string, color = 0x336699) => new THREE.MeshStandardMaterial({ name, color })
    const sharedDecorate = () => {}

    for (const tier of [2, 3] as const) {
      setParam(vehicleShading.def.id, tier)

      // 1. Mid suspension ([frame, chrome], non-physical MeshStandardNodeMaterial):
      //    omits dead ctMats while compiling cleanly across WGSL f16/f32 & GLSL.
      const midGrp = new THREE.Group()
      midGrp.add(new THREE.Mesh(box(), setRole(std('Mid suspension', 0x23272d), 'frame')), new THREE.Mesh(box(), setRole(std('Pin', 0xc4ccd6), 'chrome')))
      mergeStatic(midGrp, true)
      const offMid = applyShowroom(midGrp, sharedDecorate)
      const midMesh = midGrp.children[0] as THREE.Mesh

      // 2. Physical paint ([paint, accent, frame, chrome], MeshPhysicalNodeMaterial):
      //    preserves clearcoatRoughnessNode and factors showroomSafeNorm3 once.
      const paintGrp = new THREE.Group()
      paintGrp.add(
        new THREE.Mesh(box(), setRole(std('paint', 0x1d4b8c), 'paint')),
        new THREE.Mesh(box(), setRole(std('accent', 0x49e6ff), 'accent')),
        new THREE.Mesh(box(), setRole(std('frame', 0x23272d), 'frame')),
        new THREE.Mesh(box(), setRole(std('chrome', 0xc4ccd6), 'chrome')),
      )
      mergeStatic(paintGrp, true)
      const offPaint = applyShowroom(paintGrp, sharedDecorate)
      const paintMesh = paintGrp.children[0] as THREE.Mesh

      // 3. Buggy [tyre, chrome] and Omega [tyre] stay unified on ONE tyre4 pipeline.
      const buggyTyreGrp = new THREE.Group()
      buggyTyreGrp.add(new THREE.Mesh(box(), setRole(std('Smooth tyres', 0x171b20), 'tyre')), new THREE.Mesh(box(), setRole(std('Rim', 0xc4ccd6), 'chrome')))
      mergeStatic(buggyTyreGrp, true)
      const offBuggyTyre = applyShowroom(buggyTyreGrp, sharedDecorate)
      const buggyTyreMesh = buggyTyreGrp.children[0] as THREE.Mesh

      const omegaTyreGrp = new THREE.Group()
      omegaTyreGrp.add(new THREE.Mesh(box(), setRole(std('tyre', 0x121212), 'tyre')))
      const offOmegaTyre = applyShowroom(omegaTyreGrp, sharedDecorate)
      const omegaTyreMesh = omegaTyreGrp.children[0] as THREE.Mesh

      try {
        for (const [label, mesh] of [
          [`mid-t${tier}`, midMesh],
          [`paint-t${tier}`, paintMesh],
          [`tyre-t${tier}`, buggyTyreMesh],
        ] as const) {
          const f16 = buildWithF16(mesh, THREE.WGSLNodeBuilder, true)
          const f32 = buildWithF16(mesh, THREE.WGSLNodeBuilder, false)
          const glsl = buildWithF16(mesh, THREE.GLSLNodeBuilder, false)
          expect(shaderScopeErrors(f16.vertex, f16.fragment, 'wgsl'), `${label} WGSL f16`).toEqual([])
          expect(shaderScopeErrors(f32.vertex, f32.fragment, 'wgsl'), `${label} WGSL f32`).toEqual([])
          expect(shaderScopeErrors(glsl.vertex, glsl.fragment, 'glsl'), `${label} GLSL`).toEqual([])
        }
      } finally {
        offOmegaTyre()
        offBuggyTyre()
        offPaint()
        offMid()
      }
    }
  })
})
