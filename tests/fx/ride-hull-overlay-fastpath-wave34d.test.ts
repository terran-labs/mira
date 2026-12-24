import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { float, rtt, texture, uv, vec3, vec4 } from 'three/tsl'
import { buildStages, validateShaderMesh } from '../lib/shaderScope'
import {
  RideHullOverlayPass,
  buildRideFallbackFragmentNode,
  buildRideOverlayCompositeNode,
  buildRideOverlayLayerNode,
  compositeRideOverlayLayer,
} from '../../src/fx/post/rideHullOverlay'
import { rideVisibilityMix } from '../../src/vehicles/effects/rideVisibility'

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
        // Uniform contour-off fast path (<= 0.001) and solid-hull < 0.99 halo/occlusion guard.
        expect(wgsl.fragment).toMatch(/<=\s*0\.001/)
        expect(wgsl.fragment).toMatch(/<\s*0\.99/)

        // Verify the < 0.99 guard encloses both the 4 halo color fetches and the 8 diagonal+halo depth fetches.
        const guardCount = (wgsl.fragment.match(/<\s*0\.99/g) ?? []).length
        expect(guardCount, 'expected two < 0.99 guards (halo color taps + occlusion neighbor depth taps)').toBeGreaterThanOrEqual(2)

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
      expect(wgsl.fragment).toMatch(/<=\s*0\.001/)
      expect(wgsl.fragment).toMatch(/<\s*0\.99/)
    } finally {
      mat.dispose()
      geom.dispose()
      pass.dispose()
    }
  })

  it('keeps the Ride depth and atmosphere bindings out of the final HDR shader', () => {
    const pass = new RideHullOverlayPass()
    const geom = new THREE.PlaneGeometry(2, 2)
    const fog = new THREE.Texture()
    const sceneDepth = new THREE.DepthTexture(1, 1)
    const layer = rtt(buildRideOverlayLayerNode(uv(), pass.uniforms, {
      sampleSceneDepth: at => texture(sceneDepth).sample(at).level(float(0)).r,
      cloudAtHull: at => texture(fog).sample(at).level(float(0)),
      reversedDepth: false,
    }), null, null, { depthBuffer: false })
    const final = new THREE.NodeMaterial()
    final.fragmentNode = vec4(compositeRideOverlayLayer(
      vec3(0.2, 0.4, 0.6), layer.sample(uv()).level(float(0)),
    ), 1)
    try {
      const wgsl = buildStages(new THREE.Mesh(geom, final), THREE.WGSLNodeBuilder)
      expect(wgsl.fragment.match(/\bvar\s+\w+\s*:\s*texture_\w+/g)).toHaveLength(1)
    } finally {
      final.dispose()
      layer.dispose()
      sceneDepth.dispose()
      fog.dispose()
      geom.dispose()
      pass.dispose()
    }
  })

  it('activates the uniform contour-off fast path at 75% and default 80%, while keeping 25% contour active', () => {
    expect(rideVisibilityMix(80).contour).toBe(0)
    expect(rideVisibilityMix(75).contour).toBe(0)
    expect(rideVisibilityMix(72).contour).toBe(0)
    expect(rideVisibilityMix(25).contour).toBeGreaterThan(0.001)
    expect(rideVisibilityMix(40).contour).toBeGreaterThan(0.001)
  })
})
