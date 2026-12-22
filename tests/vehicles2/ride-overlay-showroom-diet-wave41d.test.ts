/**
 * Wave 41D (#151, #445): `rideHullOverlay.ts` (`2x` `RenderPipeline` + `?post=off` fallback)
 * and `showroom.ts` (`merged16|s` `ctMats` skip + `showroomSafeNorm3` + `tyre4` pipeline parity).
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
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

function expectRideCalls(fragment: string, calls: Record<string, number>, label: string) {
  for (const [name, count] of Object.entries(calls)) {
    const definitions = fragment.match(new RegExp(`^(?:fn|float) ${name}\\b`, 'gm')) ?? []
    const occurrences = fragment.match(new RegExp(`\\b${name}\\s*\\(`, 'g')) ?? []
    expect(definitions.length, `${label}: ${name} definitions`).toBe(1)
    expect(occurrences.length - definitions.length, `${label}: ${name} calls`).toBe(count)
  }
}

function wgslTextureUse(fragment: string) {
  const depthTextures = new Set(Array.from(
    fragment.matchAll(/\bvar\s+(\w+)\s*:\s*texture_depth_\w+\b/g),
    match => match[1],
  ))
  const allTextures = new Set(Array.from(
    fragment.matchAll(/\bvar\s+(\w+)\s*:\s*texture_(?:depth_)?(?:1d|2d|2d_array|3d|cube|cube_array|multisampled_2d|external)\b/g),
    match => match[1],
  ))
  const dimensionQueries = Array.from(fragment.matchAll(/\btextureDimensions\(\s*(\w+)/g), match => match[1])
  const unresolvedTextureQueries = dimensionQueries.filter(texture => !allTextures.has(texture))
  const depthQueries = dimensionQueries.filter(texture => depthTextures.has(texture)).length
  const sampledTextures = fragment.match(/\bvar\s+\w+\s*:\s*texture_(?:depth_)?(?:1d|2d|2d_array|3d|cube|cube_array|multisampled_2d|external)\b/g) ?? []
  return { depthQueries, sampledTextures: sampledTextures.length, unresolvedTextureQueries }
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

  it('shares depth queries and Ride contour helpers across post tiers and the fallback without scope errors', () => {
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
        if (!ride) throw new Error(`Missing Ride layer on the ${tier} graph`)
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
            if (stage === 'ride') {
              // One centre and one shared neighbour projection; four axial neighbour steps.
              expectRideCalls(shader.fragment, { rideViewZ: 2, rideDepthJump: 4, rideHullAlpha: 2 }, label)
            } else {
              expect(shader.fragment, label).not.toMatch(/\bride(?:ViewZ|DepthJump|HullAlpha)\b/)
            }
            if (language === 'wgsl') {
              const { depthQueries, sampledTextures, unresolvedTextureQueries } = wgslTextureUse(shader.fragment)
              expect(unresolvedTextureQueries, `${label}: unresolved textureDimensions bindings`).toEqual([])
              // The WebGPU baseline allows 16 sampled texture bindings per shader stage.
              expect(sampledTextures, `${label}: sampled texture bindings`).toBeLessThanOrEqual(16)
              if (stage === 'ride') {
                expect(depthQueries, `${label}: depth dimension queries`).toBeGreaterThan(0)
                expect(depthQueries, `${label}: depth dimension queries`).toBeLessThanOrEqual(4)
              }
            }
          }
        }
      }

      // Verify ?post=off fallback AND reversed-Z composite path compile cleanly with ClampToEdgeWrapping.
      const pass = new RideHullOverlayPass()
      const fbMat = new THREE.NodeMaterial()
      const revMat = new THREE.NodeMaterial()
      try {
        expect(pass.uniforms.colorTex.value.wrapS).toBe(THREE.ClampToEdgeWrapping)
        expect(pass.uniforms.colorTex.value.wrapT).toBe(THREE.ClampToEdgeWrapping)
        expect(pass.uniforms.depthTex.value.wrapS).toBe(THREE.ClampToEdgeWrapping)
        expect(pass.uniforms.depthTex.value.wrapT).toBe(THREE.ClampToEdgeWrapping)

        fbMat.fragmentNode = buildRideFallbackFragmentNode(pass.uniforms, THREE.ACESFilmicToneMapping, THREE.SRGBColorSpace)
        const fbW = buildWithF16(new THREE.Mesh(geom, fbMat), THREE.WGSLNodeBuilder, true)
        const fbG = buildWithF16(new THREE.Mesh(geom, fbMat), THREE.GLSLNodeBuilder, false)
        expect(shaderScopeErrors(fbW.vertex, fbW.fragment, 'wgsl')).toEqual([])
        expect(shaderScopeErrors(fbG.vertex, fbG.fragment, 'glsl')).toEqual([])
        for (const shader of [fbW, fbG]) {
          expectRideCalls(shader.fragment, { rideViewZ: 5, rideHullAlpha: 2 }, 'fallback')
        }
        const fallback = wgslTextureUse(fbW.fragment)
        expect(fallback.depthQueries, 'fallback: shared depth dimension query').toBe(1)
        expect(fallback.sampledTextures, 'fallback: sampled texture bindings').toBeLessThanOrEqual(16)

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

  it('skips dead ctMats on non-physical merged16|s, factors showroomSafeNorm3 on metallic paint, and preserves tyre4 pipeline sharing', () => {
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
        expect(midMesh.material).toBeInstanceOf(THREE.MeshStandardNodeMaterial)
        expect(midMesh.material).not.toBeInstanceOf(THREE.MeshPhysicalNodeMaterial)
        expect(paintMesh.material).toBeInstanceOf(THREE.MeshPhysicalNodeMaterial)
        expect((paintMesh.material as THREE.MeshPhysicalNodeMaterial).clearcoatRoughnessNode).toBeDefined()
        expect(omegaTyreMesh.material).toBe(buggyTyreMesh.material)
        expect((buggyTyreMesh.material as THREE.Material).userData.tyrePalette).toBe(true)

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
          if (label.startsWith('paint')) {
            expect(f16.fragment.match(/fn showroomSafeNorm3\b/g)?.length, label).toBe(1)
            expect(glsl.fragment.match(/vec3 showroomSafeNorm3\b/g)?.length, label).toBe(1)
          }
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
