/**
 * Isolated single-layer opaque hull buffer and screen-space outer silhouette contour (#653).
 *
 * During active Ride-view fade (0 < camera.rideVehicleVisibility < 100), RideVehicleLook moves
 * the local vehicle's opaque outer-hull meshes onto RIDE_HULL_LAYER while keeping their native
 * already-compiled PBR showroom materials untouched. This pass renders RIDE_HULL_LAYER opaque
 * into a lightweight HalfFloat RGBA + Depth RenderTarget (lazily allocated on first fade), then
 * composites it once over the world with:
 * - world depth occlusion (reversed-Z and standard-Z safe across WebGPU and WebGL 2),
 * - radial screen-space vignette clear (centreClear -> edgeClear),
 * - pure 8-tap Sobel outer silhouette contour on rideTex.a (~1.25 CSS px radius) with zero
 *   internal wireframe overdraw, plus a conservative > 0.22 m depth-step edge (0.5x weight)
 *   for major hood/fender breaks, framed by a subtle ~2.2 CSS px dark contrast halo.
 */
import * as THREE from 'three/webgpu'
import {
  Fn, If, abs, clamp, float, getViewPosition, length, max, min, mix, renderOutput,
  smoothstep, step, texture, uniform, uv, vec2, vec3, vec4,
} from 'three/tsl'
import { RIDE_HULL_LAYER, rideOverlayState } from '../../vehicles/effects/rideOverlayState'

type N = any // TSL node

function makeDummyColor(): THREE.DataTexture {
  const tex = new THREE.DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1, THREE.RGBAFormat, THREE.UnsignedByteType)
  tex.generateMipmaps = false
  tex.minFilter = THREE.LinearFilter
  tex.magFilter = THREE.LinearFilter
  tex.needsUpdate = true
  return tex
}

function createRideOverlayUniforms(dummyColor: THREE.DataTexture, dummyDepth: THREE.DepthTexture) {
  return {
    active: uniform(0),
    solid: uniform(1),
    contour: uniform(0),
    centreClear: uniform(0),
    edgeClear: uniform(0),
    contourColor: uniform(new THREE.Color(0xffffff)),
    dpr: uniform(1),
    invSize: uniform(new THREE.Vector2(1 / 1280, 1 / 720)),
    projInv: uniform(new THREE.Matrix4()),
    colorTex: texture(dummyColor),
    depthTex: texture(dummyDepth),
  }
}

export type RideOverlayUniforms = ReturnType<typeof createRideOverlayUniforms>

export interface RideCompositeOptions {
  /** World scene depth sampler at UV (omitted in ?post=off direct fallback where no scene depth exists). */
  sampleSceneDepth?: (at: N) => N
  /** Inverse projection matrix node (falls back to uniforms.projInv). */
  projInv?: N
  /** Inverse display exposure node so the luminous contour reads steadily across day and night. */
  invExposure?: N
  /** True when the active renderer uses a reversed-Z depth buffer (far = 0, near = 1). */
  reversedDepth: boolean
}

/**
 * Shared screen-space hull & outer silhouette contour node builder.
 * Compiles cleanly to both WebGPU WGSL and WebGL 2 GLSL ES 3.00.
 */
export function buildRideOverlayCompositeNode(
  inHdr: N,
  p: N,
  u: RideOverlayUniforms,
  opts: RideCompositeOptions,
): N {
  const projInv = opts.projInv ?? u.projInv
  const invExposure = opts.invExposure ?? float(1)
  const sampleCol = (at: N): N => (u.colorTex as N).sample(clamp(at, vec2(0), vec2(1))).level(float(0))
  const sampleDep = (at: N): N => (u.depthTex as N).sample(clamp(at, vec2(0), vec2(1))).level(float(0)).r
  const farDepth = float(opts.reversedDepth ? 0 : 1)
  const closerDepth = (a: N, b: N) => (opts.reversedDepth ? max(a, b) : min(a, b))

  return Fn(() => {
    const out = vec3(inHdr).toVar()
    If(u.active.greaterThan(0.5), () => {
      const rideC = sampleCol(p).toVar()

      // Uniform fast path when outer contour is inactive (72%..99% visibility, including the
      // 80% default from #679): skip all 8 Sobel color taps, 4 halo color taps, and 12 neighbor
      // depth taps (1 fetch on empty sky/ground, 3 fetches on solid hull).
      If(u.contour.lessThanEqual(0.001), () => {
        If(rideC.a.greaterThan(0.001), () => {
          const unoccluded = float(1).toVar()
          if (opts.sampleSceneDepth) {
            const sceneD = opts.sampleSceneDepth(p).toVar()
            const rideD = sampleDep(p)
            if (opts.reversedDepth) {
              unoccluded.assign(step(sceneD.sub(1e-4), rideD))
            } else {
              unoccluded.assign(step(rideD, sceneD.add(1e-4)))
            }
          }
          const r = length(p.sub(0.5).mul(vec2(2, 2))).min(1)
          const vignetteClear = mix(u.centreClear, u.edgeClear, smoothstep(0, 1, r))
          const hullAlpha = rideC.a.mul(u.solid).mul(float(1).sub(vignetteClear)).mul(unoccluded)
          out.assign(mix(out, rideC.rgb, hullAlpha))
        })
      }).Else(() => {
        const stepPx = max(float(1), u.dpr.mul(1.25))
        const stepUV = u.invSize.mul(stepPx).toVar()
        const dx = vec2(stepUV.x, 0)
        const dy = vec2(0, stepUV.y)

        // 8-tap Sobel on rideTex.a (~1.25 CSS px radius) for a pure outer silhouette.
        // Keep all 4 diagonal taps even on solid pixels so 45-degree silhouette edges stay full
        // thickness and concave corners never develop 1 px notches.
        const pN = p.add(dy).toVar()
        const pS = p.sub(dy).toVar()
        const pE = p.add(dx).toVar()
        const pW = p.sub(dx).toVar()
        const pNE = p.add(dx).add(dy).toVar()
        const pNW = p.sub(dx).add(dy).toVar()
        const pSE = p.add(dx).sub(dy).toVar()
        const pSW = p.sub(dx).sub(dy).toVar()

        const aN = sampleCol(pN).a.toVar()
        const aS = sampleCol(pS).a.toVar()
        const aE = sampleCol(pE).a.toVar()
        const aW = sampleCol(pW).a.toVar()
        const aNE = sampleCol(pNE).a.toVar()
        const aNW = sampleCol(pNW).a.toVar()
        const aSE = sampleCol(pSE).a.toVar()
        const aSW = sampleCol(pSW).a.toVar()

        // Subtle ~2.2 CSS px dark contrast halo footprint alphas: mathematically dead on solid
        // hull pixels (rideC.a >= 0.99 => farMaxA - rideC.a <= 0), so fetch strictly outside (#445).
        const haloUV = u.invSize.mul(max(float(1.5), u.dpr.mul(2.2))).toVar()
        const pHN = p.add(vec2(0, haloUV.y)).toVar()
        const pHS = p.sub(vec2(0, haloUV.y)).toVar()
        const pHE = p.add(vec2(haloUV.x, 0)).toVar()
        const pHW = p.sub(vec2(haloUV.x, 0)).toVar()
        const aHN = float(0).toVar()
        const aHS = float(0).toVar()
        const aHE = float(0).toVar()
        const aHW = float(0).toVar()
        const farMaxA = float(0).toVar()
        If(rideC.a.lessThan(0.99), () => {
          aHN.assign(sampleCol(pHN).a)
          aHS.assign(sampleCol(pHS).a)
          aHE.assign(sampleCol(pHE).a)
          aHW.assign(sampleCol(pHW).a)
          farMaxA.assign(max(max(aHN, aHS), max(aHE, aHW)))
        })

        // Skip all depth fetches, world occlusion, vignette, halo, and contour math on empty
        // background pixels (~75% of screen when Ride fade is active).
        const anyHit = max(
          rideC.a,
          max(max(max(aN, aS), max(aE, aW)), max(max(max(aNE, aNW), max(aSE, aSW)), farMaxA)),
        )
        If(anyHit.greaterThan(0.001), () => {
          const gx = aNE.add(aE.mul(2)).add(aSE).sub(aNW.add(aW.mul(2)).add(aSW))
          const gy = aSW.add(aS.mul(2)).add(aSE).sub(aNW.add(aN.mul(2)).add(aNE))
          const gradMag = gx.mul(gx).add(gy.mul(gy)).max(1e-6).sqrt()
          const outerEdge = smoothstep(0.06, 1.45, gradMag).toVar()

          // Fetch hull depth taps strictly where their corresponding alpha > 0.5 (never used otherwise).
          const rideD = farDepth.toVar()
          If(rideC.a.greaterThan(0.5), () => { rideD.assign(sampleDep(p)) })
          const dN = farDepth.toVar()
          If(aN.greaterThan(0.5), () => { dN.assign(sampleDep(pN)) })
          const dS = farDepth.toVar()
          If(aS.greaterThan(0.5), () => { dS.assign(sampleDep(pS)) })
          const dE = farDepth.toVar()
          If(aE.greaterThan(0.5), () => { dE.assign(sampleDep(pE)) })
          const dW = farDepth.toVar()
          If(aW.greaterThan(0.5), () => { dW.assign(sampleDep(pW)) })

          const depthEdge = float(0).toVar()
          If(rideC.a.greaterThan(0.5), () => {
            const zC = abs(getViewPosition(p, rideD, projInv).z).toVar()
            const maxJump = float(0).toVar()
            If(aN.greaterThan(0.5), () => { maxJump.assign(max(maxJump, abs(zC.sub(abs(getViewPosition(pN, dN, projInv).z))))) })
            If(aS.greaterThan(0.5), () => { maxJump.assign(max(maxJump, abs(zC.sub(abs(getViewPosition(pS, dS, projInv).z))))) })
            If(aE.greaterThan(0.5), () => { maxJump.assign(max(maxJump, abs(zC.sub(abs(getViewPosition(pE, dE, projInv).z))))) })
            If(aW.greaterThan(0.5), () => { maxJump.assign(max(maxJump, abs(zC.sub(abs(getViewPosition(pW, dW, projInv).z))))) })
            depthEdge.assign(smoothstep(0.22, 0.55, maxJump).mul(0.5))
          })

          const contourMask = max(outerEdge, depthEdge).toVar()
          const haloMask = clamp(max(contourMask, farMaxA.sub(rideC.a).max(0).mul(0.85)), 0, 1).toVar()

          // World occlusion guard: rocks/walls strictly closer than the vehicle hull occlude ghost & contour.
          // On solid hull pixels (rideC.a >= 0.99), rideD is already the exact hull depth at p;
          // only fold neighbor/diagonal/halo depths outside the solid hull so background terrain
          // never clips diagonal contour corners or the 2.2 px outer dark contrast halo (#445).
          const unoccluded = float(1).toVar()
          if (opts.sampleSceneDepth) {
            const sceneD = opts.sampleSceneDepth(p).toVar()
            const hullD = rideD.toVar()
            If(rideC.a.lessThan(0.99), () => {
              hullD.assign(closerDepth(hullD, dN))
              hullD.assign(closerDepth(hullD, dS))
              hullD.assign(closerDepth(hullD, dE))
              hullD.assign(closerDepth(hullD, dW))
              If(aNE.greaterThan(0.5), () => { hullD.assign(closerDepth(hullD, sampleDep(pNE))) })
              If(aNW.greaterThan(0.5), () => { hullD.assign(closerDepth(hullD, sampleDep(pNW))) })
              If(aSE.greaterThan(0.5), () => { hullD.assign(closerDepth(hullD, sampleDep(pSE))) })
              If(aSW.greaterThan(0.5), () => { hullD.assign(closerDepth(hullD, sampleDep(pSW))) })
              If(aHN.greaterThan(0.5), () => { hullD.assign(closerDepth(hullD, sampleDep(pHN))) })
              If(aHS.greaterThan(0.5), () => { hullD.assign(closerDepth(hullD, sampleDep(pHS))) })
              If(aHE.greaterThan(0.5), () => { hullD.assign(closerDepth(hullD, sampleDep(pHE))) })
              If(aHW.greaterThan(0.5), () => { hullD.assign(closerDepth(hullD, sampleDep(pHW))) })
            })
            if (opts.reversedDepth) {
              unoccluded.assign(step(sceneD.sub(1e-4), hullD))
            } else {
              unoccluded.assign(step(hullD, sceneD.add(1e-4)))
            }
          }

          // Radial screen-space vignette clear (centreClear -> edgeClear).
          const r = length(p.sub(0.5).mul(vec2(2, 2))).min(1)
          const vignetteClear = mix(u.centreClear, u.edgeClear, smoothstep(0, 1, r))
          const hullAlpha = rideC.a.mul(u.solid).mul(float(1).sub(vignetteClear)).mul(unoccluded)

          out.assign(mix(out, rideC.rgb, hullAlpha))

          const haloAmt = haloMask.mul(u.contour).mul(0.52).mul(unoccluded)
          out.assign(mix(out, out.mul(0.18), haloAmt))

          const contourVis = contourMask.mul(u.contour).mul(unoccluded)
          out.addAssign(u.contourColor.mul(contourVis).mul(invExposure))
        })
      })
    })
    return out
  })()
}

/**
 * Shared ?post=off direct-canvas fallback fragment node builder.
 * Mirrors the exact contour-off and solid-hull halo fast paths of buildRideOverlayCompositeNode.
 */
export function buildRideFallbackFragmentNode(
  u: RideOverlayUniforms,
  toneMap: THREE.ToneMapping,
  colorSpace: THREE.ColorSpace,
): N {
  const sampleCol = (at: N): N => (u.colorTex as N).sample(clamp(at, vec2(0), vec2(1))).level(float(0))
  const sampleDep = (at: N): N => (u.depthTex as N).sample(clamp(at, vec2(0), vec2(1))).level(float(0)).r
  return Fn(() => {
    const res = vec4(0, 0, 0, 0).toVar()
    const p = uv().toVar()
    const rideC = sampleCol(p).toVar()

    // Uniform fast path when outer contour is inactive (72%..99% visibility, including 80% default):
    // 1 texture fetch per pixel across both empty sky and solid hull.
    If(u.contour.lessThanEqual(0.001), () => {
      If(rideC.a.greaterThan(0.001), () => {
        const r = length(p.sub(0.5).mul(vec2(2, 2))).min(1)
        const vignetteClear = mix(u.centreClear, u.edgeClear, smoothstep(0, 1, r))
        const hullA = rideC.a.mul(u.solid).mul(float(1).sub(vignetteClear))
        const mappedHull = renderOutput(vec4(rideC.rgb, 1), toneMap, colorSpace).rgb
        res.assign(vec4(mappedHull.mul(hullA), clamp(hullA, 0, 1)))
      })
    }).Else(() => {
      const stepUV = u.invSize.mul(max(float(1), u.dpr.mul(1.25))).toVar()
      const dx = vec2(stepUV.x, 0)
      const dy = vec2(0, stepUV.y)

      const pN = p.add(dy).toVar()
      const pS = p.sub(dy).toVar()
      const pE = p.add(dx).toVar()
      const pW = p.sub(dx).toVar()
      const aN = sampleCol(pN).a.toVar()
      const aS = sampleCol(pS).a.toVar()
      const aE = sampleCol(pE).a.toVar()
      const aW = sampleCol(pW).a.toVar()
      const aNE = sampleCol(p.add(dx).add(dy)).a.toVar()
      const aNW = sampleCol(p.sub(dx).add(dy)).a.toVar()
      const aSE = sampleCol(p.add(dx).sub(dy)).a.toVar()
      const aSW = sampleCol(p.sub(dx).sub(dy)).a.toVar()

      // Skip the 4 halo color taps on solid hull pixels (farMaxA - rideC.a <= 0 when rideC.a >= 0.99).
      const farMaxA = float(0).toVar()
      If(rideC.a.lessThan(0.99), () => {
        const haloUV = u.invSize.mul(max(float(1.5), u.dpr.mul(2.2))).toVar()
        farMaxA.assign(max(
          max(sampleCol(p.add(vec2(0, haloUV.y))).a, sampleCol(p.sub(vec2(0, haloUV.y))).a),
          max(sampleCol(p.add(vec2(haloUV.x, 0))).a, sampleCol(p.sub(vec2(haloUV.x, 0))).a),
        ))
      })

      const anyHit = max(
        rideC.a,
        max(max(max(aN, aS), max(aE, aW)), max(max(max(aNE, aNW), max(aSE, aSW)), farMaxA)),
      )
      If(anyHit.greaterThan(0.001), () => {
        const gx = aNE.add(aE.mul(2)).add(aSE).sub(aNW.add(aW.mul(2)).add(aSW))
        const gy = aSW.add(aS.mul(2)).add(aSE).sub(aNW.add(aN.mul(2)).add(aNE))
        const outerEdge = smoothstep(0.06, 1.45, gx.mul(gx).add(gy.mul(gy)).max(1e-6).sqrt())

        const depthEdge = float(0).toVar()
        If(rideC.a.greaterThan(0.5), () => {
          const zC = abs(getViewPosition(p, sampleDep(p), u.projInv).z).toVar()
          const maxJump = float(0).toVar()
          If(aN.greaterThan(0.5), () => { maxJump.assign(max(maxJump, abs(zC.sub(abs(getViewPosition(pN, sampleDep(pN), u.projInv).z))))) })
          If(aS.greaterThan(0.5), () => { maxJump.assign(max(maxJump, abs(zC.sub(abs(getViewPosition(pS, sampleDep(pS), u.projInv).z))))) })
          If(aE.greaterThan(0.5), () => { maxJump.assign(max(maxJump, abs(zC.sub(abs(getViewPosition(pE, sampleDep(pE), u.projInv).z))))) })
          If(aW.greaterThan(0.5), () => { maxJump.assign(max(maxJump, abs(zC.sub(abs(getViewPosition(pW, sampleDep(pW), u.projInv).z))))) })
          depthEdge.assign(smoothstep(0.22, 0.55, maxJump).mul(0.5))
        })
        const contourMask = max(outerEdge, depthEdge).toVar()
        const haloMask = clamp(max(contourMask, farMaxA.sub(rideC.a).max(0).mul(0.85)), 0, 1)

        const r = length(p.sub(0.5).mul(vec2(2, 2))).min(1)
        const vignetteClear = mix(u.centreClear, u.edgeClear, smoothstep(0, 1, r))
        const hullA = rideC.a.mul(u.solid).mul(float(1).sub(vignetteClear)).toVar()
        const mappedHull = renderOutput(vec4(rideC.rgb, 1), toneMap, colorSpace).rgb

        const haloA = haloMask.mul(u.contour).mul(0.52).toVar()
        const lineA = contourMask.mul(u.contour).toVar()

        // Premultiplied over-composite: hull -> dark contrast halo -> luminous contour.
        const rgb = mappedHull.mul(hullA).toVar()
        const alpha = hullA.toVar()
        rgb.assign(rgb.mul(float(1).sub(haloA)).add(vec3(0.02, 0.03, 0.05).mul(haloA)))
        alpha.assign(alpha.add(haloA.mul(float(1).sub(alpha))))
        const mappedContour = renderOutput(vec4(u.contourColor, 1), toneMap, colorSpace).rgb
        rgb.addAssign(mappedContour.mul(lineA))
        alpha.assign(max(alpha, lineA))
        res.assign(vec4(rgb, clamp(alpha, 0, 1)))
      })
    })
    return res
  })()
}

/**
 * Owns the lazily allocated isolated `rideTarget`, shared TSL uniforms, and the `?post=off`
 * direct-canvas fallback quad so PostChain and Game share one zero-idle-cost overlay path.
 */
export class RideHullOverlayPass {
  private readonly dummyColor = makeDummyColor()
  private readonly dummyDepth = new THREE.DepthTexture(1, 1)
  private target: THREE.RenderTarget | null = null
  private readonly drawSize = new THREE.Vector2()
  private readonly savedClearColor = new THREE.Color()

  // Lazily built ?post=off fallback fullscreen QuadMesh (matches PostChain UV orientation on WebGPU & WebGL 2).
  private fallbackQuad: THREE.QuadMesh | null = null
  private fallbackMaterial: THREE.NodeMaterial | null = null
  private fallbackToneMap: THREE.ToneMapping | null = null
  private fallbackColorSpace: string | null = null

  readonly uniforms: RideOverlayUniforms = createRideOverlayUniforms(this.dummyColor, this.dummyDepth)

  private ensureTarget(renderer: THREE.WebGPURenderer): THREE.RenderTarget {
    renderer.getDrawingBufferSize(this.drawSize)
    const w = Math.max(1, Math.round(this.drawSize.x))
    const h = Math.max(1, Math.round(this.drawSize.y))
    if (!this.target) {
      const rt = new THREE.RenderTarget(w, h, {
        type: THREE.HalfFloatType,
        format: THREE.RGBAFormat,
        generateMipmaps: false,
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        depthBuffer: true,
        samples: 0,
      })
      rt.texture.name = 'ride-hull-color'
      const depthTex = new THREE.DepthTexture(w, h)
      depthTex.name = 'ride-hull-depth'
      rt.depthTexture = depthTex
      this.target = rt
    } else if (this.target.width !== w || this.target.height !== h) {
      this.target.setSize(w, h)
    }
    this.uniforms.invSize.value.set(1 / w, 1 / h)
    return this.target
  }

  /**
   * Render RIDE_HULL_LAYER opaque into `rideTarget` and synchronize overlay uniforms.
   * No-op (zero allocation, zero draw) whenever rideOverlayState.active is false.
   */
  renderHull(renderer: THREE.WebGPURenderer, scene: THREE.Scene, camera: THREE.Camera): boolean {
    const u = this.uniforms
    if (!rideOverlayState.active) {
      u.active.value = 0
      return false
    }
    const target = this.ensureTarget(renderer)
    u.colorTex.value = target.texture
    u.depthTex.value = target.depthTexture!
    u.active.value = 1
    u.solid.value = rideOverlayState.solid
    u.contour.value = rideOverlayState.contour
    u.centreClear.value = rideOverlayState.centreClear
    u.edgeClear.value = rideOverlayState.edgeClear
    u.contourColor.value.copy(rideOverlayState.contourColor)
    u.dpr.value = renderer.getPixelRatio()
    u.projInv.value.copy(camera.projectionMatrixInverse)

    const prevTarget = renderer.getRenderTarget()
    const prevAutoClear = renderer.autoClear
    const prevAutoClearColor = renderer.autoClearColor
    const prevAutoClearDepth = renderer.autoClearDepth
    const prevClearAlpha = renderer.getClearAlpha()
    renderer.getClearColor(this.savedClearColor)
    const prevBg = scene.background
    const prevFog = scene.fog
    const prevCamMask = camera.layers.mask

    // Ensure top-level lights added directly to custom/test scenes also light RIDE_HULL_LAYER,
    // and pause per-light shadow map re-renders so the isolated hull pass reuses this frame's
    // already-rendered shadow maps with the exact same compiled PBR shader variant.
    const extraLights: Array<[THREE.Object3D, number]> = []
    const pausedShadows: Array<[THREE.LightShadow, boolean]> = []
    for (let i = 0; i < scene.children.length; i++) {
      const child = scene.children[i]
      if ((child as THREE.Light).isLight) {
        if ((child.layers.mask & (1 << RIDE_HULL_LAYER)) === 0) {
          extraLights.push([child, child.layers.mask])
          child.layers.enable(RIDE_HULL_LAYER)
        }
        const shadow = (child as THREE.DirectionalLight).shadow
        if (shadow && shadow.autoUpdate) {
          pausedShadows.push([shadow, shadow.autoUpdate])
          shadow.autoUpdate = false
        }
      }
    }

    try {
      scene.background = null
      scene.fog = null
      camera.layers.set(RIDE_HULL_LAYER)
      renderer.setRenderTarget(target)
      renderer.setClearColor(0x000000, 0)
      renderer.autoClear = true
      renderer.autoClearColor = true
      renderer.autoClearDepth = true
      renderer.render(scene, camera)
      return true
    } finally {
      for (let i = 0; i < extraLights.length; i++) extraLights[i][0].layers.mask = extraLights[i][1]
      for (let i = 0; i < pausedShadows.length; i++) pausedShadows[i][0].autoUpdate = pausedShadows[i][1]
      renderer.setRenderTarget(prevTarget)
      renderer.setClearColor(this.savedClearColor, prevClearAlpha)
      renderer.autoClear = prevAutoClear
      renderer.autoClearColor = prevAutoClearColor
      renderer.autoClearDepth = prevAutoClearDepth
      scene.background = prevBg
      scene.fog = prevFog
      camera.layers.mask = prevCamMask
    }
  }

  /**
   * Direct-canvas fallback composite when PostChain is off (?post=off, Minimal, or postChain === null).
   * Renders the isolated hull buffer, then blends a single fullscreen quad onto the canvas.
   */
  renderFallback(renderer: THREE.WebGPURenderer, scene: THREE.Scene, camera: THREE.Camera): void {
    if (!this.renderHull(renderer, scene, camera)) return
    const toneMap = renderer.toneMapping
    const colorSpace = renderer.outputColorSpace
    if (!this.fallbackMaterial || this.fallbackToneMap !== toneMap || this.fallbackColorSpace !== colorSpace) {
      this.fallbackMaterial?.dispose()
      this.fallbackToneMap = toneMap
      this.fallbackColorSpace = colorSpace
      const mat = new THREE.NodeMaterial()
      mat.transparent = true
      mat.depthTest = false
      mat.depthWrite = false
      mat.toneMapped = false
      mat.fog = false
      mat.blending = THREE.CustomBlending
      mat.blendSrc = THREE.OneFactor
      mat.blendDst = THREE.OneMinusSrcAlphaFactor
      mat.name = 'ride-hull-fallback'
      mat.fragmentNode = buildRideFallbackFragmentNode(this.uniforms, toneMap, colorSpace as THREE.ColorSpace)
      this.fallbackMaterial = mat
      if (!this.fallbackQuad) {
        this.fallbackQuad = new THREE.QuadMesh(mat)
      } else {
        this.fallbackQuad.material = mat
      }
    }

    const prevAutoClear = renderer.autoClear
    try {
      renderer.autoClear = false
      this.fallbackQuad!.render(renderer)
    } finally {
      renderer.autoClear = prevAutoClear
    }
  }

  /** Release GPU render target and fallback quad (e.g. on context loss) while keeping uniforms valid. */
  releaseTarget(): void {
    this.uniforms.active.value = 0
    this.uniforms.colorTex.value = this.dummyColor
    this.uniforms.depthTex.value = this.dummyDepth
    this.target?.depthTexture?.dispose()
    this.target?.dispose()
    this.target = null
    this.fallbackQuad?.dispose()
    this.fallbackMaterial?.dispose()
    this.fallbackQuad = null
    this.fallbackMaterial = null
    this.fallbackToneMap = null
    this.fallbackColorSpace = null
  }

  dispose(): void {
    this.releaseTarget()
    this.dummyColor.dispose()
    this.dummyDepth.dispose()
  }
}

/** Shared singleton for direct-canvas fallback when PostChain is null (?post=off without chain). */
let sharedFallbackOverlay: RideHullOverlayPass | null = null
export function renderRideHullDirectFallback(renderer: THREE.WebGPURenderer, scene: THREE.Scene, camera: THREE.Camera): void {
  if (!rideOverlayState.active) return
  sharedFallbackOverlay ??= new RideHullOverlayPass()
  sharedFallbackOverlay.renderFallback(renderer, scene, camera)
}
export function disposeSharedRideHullFallback(): void {
  sharedFallbackOverlay?.dispose()
  sharedFallbackOverlay = null
}
