import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { float, texture, uv, vec3, vec4 } from 'three/tsl'
import { buildStages, validateShaderMesh } from '../lib/shaderScope'
import {
  RideHullOverlayPass,
  buildRideFallbackFragmentNode,
  buildRideOverlayCompositeNode,
} from '../../src/fx/post/rideHullOverlay'

describe('rideHullOverlay interior & contour-off fast path (Wave 34D, #445)', () => {
  it('compiles PostChain ride composite cleanly to WGSL & GLSL with zero implicit-derivative textureSample calls', () => {
    const pass = new RideHullOverlayPass()
    const geom = new THREE.PlaneGeometry(2, 2)
    const sceneDepthTex = new THREE.DepthTexture(1, 1)
    const sceneDepthNode = texture(sceneDepthTex)
    try {
      for (const reversedDepth of [true, false]) {
        const mat = new THREE.MeshBasicNodeMaterial({ toneMapped: false, fog: false })
        mat.outputNode = vec4(
          buildRideOverlayCompositeNode(vec3(0.2, 0.4, 0.6), uv(), pass.uniforms, {
            sampleSceneDepth: at => (sceneDepthNode as any).sample(at).level(float(0)).r,
            reversedDepth,
          }),
          float(1),
        )
        const mesh = new THREE.Mesh(geom, mat)
        expect(validateShaderMesh(mesh), `validateShaderMesh reversedDepth=${reversedDepth}`).toEqual([])

        const wgsl = buildStages(mesh, THREE.WGSLNodeBuilder)
        // WGSL uniformity: every texture fetch inside non-uniform branches must use explicit LOD
        // (textureSampleLevel / textureLoad), never implicit-derivative textureSample(.
        expect(wgsl.fragment).not.toMatch(/\btextureSample\s*\(/)
        expect(wgsl.fragment).toContain('textureSampleLevel')

        mat.dispose()
      }
    } finally {
      sceneDepthTex.dispose()
      geom.dispose()
      pass.dispose()
    }
  })

  it('compiles ?post=off fallback shader cleanly to WGSL & GLSL with both contour-off and solid-hull guards', () => {
    const pass = new RideHullOverlayPass()
    const geom = new THREE.PlaneGeometry(2, 2)
    const mat = new THREE.NodeMaterial()
    mat.transparent = true
    mat.depthTest = false
    mat.depthWrite = false
    mat.toneMapped = false
    mat.fog = false
    mat.fragmentNode = buildRideFallbackFragmentNode(
      pass.uniforms,
      THREE.ACESFilmicToneMapping,
      THREE.SRGBColorSpace,
    )
    const mesh = new THREE.Mesh(geom, mat)
    try {
      expect(validateShaderMesh(mesh)).toEqual([])
      const wgsl = buildStages(mesh, THREE.WGSLNodeBuilder)
      expect(wgsl.fragment).not.toMatch(/\btextureSample\s*\(/)
      expect(wgsl.fragment).toContain('textureSampleLevel')
    } finally {
      mat.dispose()
      geom.dispose()
      pass.dispose()
    }
  })
})
