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
import { deferTextureDispose, stampSwappableTexture } from '../../core/textureLifecycle'
import {
  Fn, If, abs, clamp, float, getViewPosition, int, ivec2, max, min, renderOutput,
  smoothstep, step, texture, textureSize, uniform, uv, vec2, vec3, vec4,
} from 'three/tsl'
import { RIDE_HULL_LAYER, RIDE_VIGNETTE_INNER_DEFAULT, rideOpacity, rideOverlayState } from '../../vehicles/effects/rideOverlayState'
import { registerCoveredPassNode } from '../../core/coveredPipelines'

type N = any // TSL node

function makeDummyColor(): THREE.DataTexture {
  const tex = new THREE.DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1, THREE.RGBAFormat, THREE.UnsignedByteType)
  tex.generateMipmaps = false
  tex.minFilter = THREE.LinearFilter
  tex.magFilter = THREE.LinearFilter
  tex.wrapS = THREE.ClampToEdgeWrapping
  tex.wrapT = THREE.ClampToEdgeWrapping
  tex.needsUpdate = true
  return tex
}

function makeDummyDepthTarget(): { target: THREE.RenderTarget; depth: THREE.DepthTexture } {
  const depth = new THREE.DepthTexture(1, 1)
  depth.name = 'ride-hull-dummy-depth'
  depth.wrapS = THREE.ClampToEdgeWrapping
  depth.wrapT = THREE.ClampToEdgeWrapping
  // Attach to a 1x1 single-sample RenderTarget (samples: 0) so WebGPU never infers
  // `renderer.currentSamples` (MSAA 4x) when warming directly on an MSAA canvas (#749).
  const target = new THREE.RenderTarget(1, 1, {
    depthBuffer: true,
    samples: 0,
    generateMipmaps: false,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    wrapS: THREE.ClampToEdgeWrapping,
    wrapT: THREE.ClampToEdgeWrapping,
  })
  target.depthTexture = depth
  return { target, depth }
}

/**
 * Pure view-space distance `|z|` from screen UV, depth sample, and inverse projection (#151, #445).
 * Delegates to Three's `getViewPosition` once in a shared WGSL/GLSL function so WebGPU `[0, 1]`
 * and WebGL 2 `[-1, 1]` depth conventions (standard-Z and reversed-Z) stay 100% exact without
 * inlining 5x mat4*vec4 + perspective divides.
 */
const rideViewZ = Fn(([at, d, projInv]: [N, N, N]) => abs(getViewPosition(at, d, projInv).z)).setLayout({
  name: 'rideViewZ',
  type: 'float',
  inputs: [
    { name: 'at', type: 'vec2' },
    { name: 'd', type: 'float' },
    { name: 'projInv', type: 'mat4' },
  ],
})

/** Pure axial depth-jump step: updates `curMax` with `|zC - rideViewZ(pNbr, dNbr, projInv)|` when `aNbr > 0.5`. */
const rideDepthJump = Fn(([zC, aNbr, pNbr, dNbr, projInv, curMax]: [N, N, N, N, N, N]) => {
  const out = float(curMax).toVar()
  If(aNbr.greaterThan(0.5), () => {
    out.assign(max(out, abs(zC.sub(rideViewZ(pNbr, dNbr, projInv)))))
  })
  return out
}).setLayout({
  name: 'rideDepthJump',
  type: 'float',
  inputs: [
    { name: 'zC', type: 'float' },
    { name: 'aNbr', type: 'float' },
    { name: 'pNbr', type: 'vec2' },
    { name: 'dNbr', type: 'float' },
    { name: 'projInv', type: 'mat4' },
    { name: 'curMax', type: 'float' },
  ],
})

/** Pure radial screen-space vignette hull alpha (`rideA * solid * (1 - vignetteClear)`). */
const rideHullAlpha = Fn(([at, rideA, solid, centreClear, edgeClear, vignetteInner]: [N, N, N, N, N, N]) => {
  return rideA.mul(rideOpacity(at, solid, centreClear, edgeClear, vignetteInner))
}).setLayout({
  name: 'rideHullAlpha',
  type: 'float',
  inputs: [
    { name: 'at', type: 'vec2' },
    { name: 'rideA', type: 'float' },
    { name: 'solid', type: 'float' },
    { name: 'centreClear', type: 'float' },
    { name: 'edgeClear', type: 'float' },
    { name: 'vignetteInner', type: 'float' },
  ],
})

function createRideOverlayUniforms(dummyColor: THREE.DataTexture, dummyDepth: THREE.DepthTexture) {
  return {
    active: uniform(0),
    solid: uniform(1),
    contour: uniform(0),
    centreClear: uniform(0),
    edgeClear: uniform(0),
    vignetteInner: uniform(RIDE_VIGNETTE_INNER_DEFAULT),
    contourColor: uniform(new THREE.Color(0xffffff)),
    dpr: uniform(1),
    invSize: uniform(new THREE.Vector2(1 / 1280, 1 / 720)),
    projInv: uniform(new THREE.Matrix4()),
    colorTex: texture(dummyColor),
    depthTex: texture(dummyDepth),
  }
}

export type RideOverlayUniforms = ReturnType<typeof createRideOverlayUniforms>

// Three r188 leaves the implicit dimensions of a depth sample inside a typed Fn
// at zero in WGSL. Every pixel then reads the top-left texel, so turning past a
// roof pillar switches the whole hull's occlusion. Read the live size here and
// clamp the contour taps at the texture border, including after a resize (#1452).
function rideDepthSampler(u: RideOverlayUniforms) {
  return Fn(([at]: [N]) => {
    const size = vec2(textureSize(u.depthTex, int(0))).toConst()
    const pixel = ivec2(clamp(at.mul(size), vec2(0), size.sub(1)))
    return u.depthTex.load(pixel).r
  }, { at: 'vec2', return: 'float' })
}

export interface RideCompositeOptions {
  /** World scene depth sampler at UV (omitted in ?post=off direct fallback where no scene depth exists). */
  sampleSceneDepth?: (at: N) => N
  /** Inverse projection matrix node (falls back to uniforms.projInv). */
  projInv?: N
  /** Inverse display exposure node so the luminous contour reads steadily across day and night. */
  invExposure?: N
  /** Cloud scatter and opacity from the eye to the hull at this pixel. */
  cloudAtHull?: (at: N, view: N) => N
  /** Coverage of the camera-side half. The overlay is drawn after the water surface. */
  waterAtHull?: (view: N) => N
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
  return Fn(() => {
    const layer = buildRideOverlayLayerNode(p, u, opts).toVar()
    return compositeRideOverlayLayer(inHdr, layer)
  })()
}

export function compositeRideOverlayLayer(background: N, layer: N): N {
  return vec3(background).mul(float(layer.a).oneMinus()).add(layer.rgb)
}

/** Premultiplied hull and contour RGB with the fraction of background they replace. */
export function buildRideOverlayLayerNode(
  p: N,
  u: RideOverlayUniforms,
  opts: RideCompositeOptions,
): N {
  const projInv = opts.projInv ?? u.projInv
  const invExposure = float(opts.invExposure ?? 1)
  const sampleCol = (at: N): N => (u.colorTex as N).sample(at).level(float(0))
  const atHull = (depth: N) => {
    if (!opts.cloudAtHull && !opts.waterAtHull) return { cloud: vec4(0), water: float(1) }
    const view = getViewPosition(p, depth, u.projInv).toVar()
    const water = (opts.waterAtHull?.(view) ?? float(1)).toVar()
    const cloud = vec4(0).toVar()
    if (opts.cloudAtHull) If(water.greaterThan(0.001), () => {
      cloud.assign(opts.cloudAtHull!(p, view))
    })
    return { cloud, water }
  }
  const farDepth = float(opts.reversedDepth ? 0 : 1)
  const closerDepth = (a: N, b: N) => (opts.reversedDepth ? max(a, b) : min(a, b))

  return Fn(() => {
    // Build typed Fn wrappers per shader build inside this outer Fn so compiling the same post
    // graph across multiple RenderPipelines (for example Liquid Glass main + restore passes)
    // never reuses a stale WGSL nodeUniform binding for u.depthTex or u.colorTex while still
    // emitting textureLoad + textureDimensions once per pipeline instead of 14x inline.
    const sampleColA = Fn(([at]: [N]) => (u.colorTex as N).sample(at).level(float(0)).a, { at: 'vec2', return: 'float' })
    const sampleDep = rideDepthSampler(u)
    const foldDepthIfHit = Fn(([curD, aNbr, pNbr]: [N, N, N]) => {
      const out = float(curD).toVar()
      If(aNbr.greaterThan(0.5), () => { out.assign(closerDepth(out, sampleDep(pNbr))) })
      return out
    }, { curD: 'float', aNbr: 'float', pNbr: 'vec2', return: 'float' })

    const out = vec3(0).toVar()
    const coverage = float(0).toVar()
    If(u.active.greaterThan(0.5), () => {
      const rideC = sampleCol(p).toVar()

      // Uniform fast path when outer contour is inactive (72%..99% visibility, including the
      // 80% default from #679): skip all 8 Sobel color taps, 4 halo color taps, and 12 neighbor
      // depth taps (1 fetch on empty sky/ground, 3 fetches on solid hull).
      If(u.contour.lessThanEqual(0.001), () => {
        If(rideC.a.greaterThan(0.001), () => {
          const unoccluded = float(1).toVar()
          const rideD = sampleDep(p).toVar()
          if (opts.sampleSceneDepth) {
            const sceneD = opts.sampleSceneDepth(p).toVar()
            if (opts.reversedDepth) {
              unoccluded.assign(step(sceneD.sub(1e-4), rideD))
            } else {
              unoccluded.assign(step(rideD, sceneD.add(1e-4)))
            }
          }
          const hullAlpha = rideHullAlpha(p, rideC.a, u.solid, u.centreClear, u.edgeClear, u.vignetteInner).mul(unoccluded)
          If(hullAlpha.greaterThan(0.001), () => {
            const { cloud, water } = atHull(rideD)
            coverage.assign(hullAlpha.mul(float(water)))
            out.assign(rideC.rgb.mul(float(cloud.a).oneMinus()).add(cloud.rgb).mul(coverage))
          })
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

        const aN = sampleColA(pN).toVar()
        const aS = sampleColA(pS).toVar()
        const aE = sampleColA(pE).toVar()
        const aW = sampleColA(pW).toVar()
        const aNE = sampleColA(pNE).toVar()
        const aNW = sampleColA(pNW).toVar()
        const aSE = sampleColA(pSE).toVar()
        const aSW = sampleColA(pSW).toVar()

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
          aHN.assign(sampleColA(pHN))
          aHS.assign(sampleColA(pHS))
          aHE.assign(sampleColA(pHE))
          aHW.assign(sampleColA(pHW))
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
          const rideD = foldDepthIfHit(farDepth, rideC.a, p).toVar()
          const dN = foldDepthIfHit(farDepth, aN, pN).toVar()
          const dS = foldDepthIfHit(farDepth, aS, pS).toVar()
          const dE = foldDepthIfHit(farDepth, aE, pE).toVar()
          const dW = foldDepthIfHit(farDepth, aW, pW).toVar()

          const depthEdge = float(0).toVar()
          If(rideC.a.greaterThan(0.5), () => {
            const zC = rideViewZ(p, rideD, projInv).toVar()
            let maxJump: N = rideDepthJump(zC, aN, pN, dN, projInv, float(0))
            maxJump = rideDepthJump(zC, aS, pS, dS, projInv, maxJump)
            maxJump = rideDepthJump(zC, aE, pE, dE, projInv, maxJump)
            maxJump = rideDepthJump(zC, aW, pW, dW, projInv, maxJump)
            depthEdge.assign(smoothstep(0.22, 0.55, maxJump).mul(0.5))
          })

          const contourMask = max(outerEdge, depthEdge).toVar()
          const haloMask = clamp(max(contourMask, farMaxA.sub(rideC.a).max(0).mul(0.85)), 0, 1).toVar()

          // World occlusion guard: rocks/walls strictly closer than the vehicle hull occlude ghost & contour.
          // On solid hull pixels (rideC.a >= 0.99), rideD is already the exact hull depth at p;
          // only fold neighbor/diagonal/halo depths outside the solid hull so background terrain
          // never clips diagonal contour corners or the 2.2 px outer dark contrast halo (#445).
          const unoccluded = float(1).toVar()
          const hullD = float(rideD).toVar()
          if (opts.sampleSceneDepth || opts.cloudAtHull || opts.waterAtHull) {
            If(rideC.a.lessThan(0.99), () => {
              let hd: N = closerDepth(closerDepth(hullD, dN), closerDepth(dS, closerDepth(dE, dW)))
              hd = foldDepthIfHit(hd, aNE, pNE)
              hd = foldDepthIfHit(hd, aNW, pNW)
              hd = foldDepthIfHit(hd, aSE, pSE)
              hd = foldDepthIfHit(hd, aSW, pSW)
              hd = foldDepthIfHit(hd, aHN, pHN)
              hd = foldDepthIfHit(hd, aHS, pHS)
              hd = foldDepthIfHit(hd, aHE, pHE)
              hd = foldDepthIfHit(hd, aHW, pHW)
              hullD.assign(hd)
            })
          }
          if (opts.sampleSceneDepth) {
            const sceneD = opts.sampleSceneDepth(p).toVar()
            if (opts.reversedDepth) {
              unoccluded.assign(step(sceneD.sub(1e-4), hullD))
            } else {
              unoccluded.assign(step(hullD, sceneD.add(1e-4)))
            }
          }

          // Radial screen-space vignette clear (centreClear -> edgeClear).
          const hullAlpha = rideHullAlpha(p, rideC.a, u.solid, u.centreClear, u.edgeClear, u.vignetteInner).mul(unoccluded)

          If(unoccluded.greaterThan(0.001), () => {
            const { cloud, water } = atHull(hullD)
            const air = float(cloud.a).oneMinus().toVar()
            coverage.assign(hullAlpha.mul(float(water)))
            out.assign(rideC.rgb.mul(air).add(cloud.rgb).mul(coverage))

            const outlineVisibility = unoccluded.mul(float(water)).mul(air)
            const haloAmt = haloMask.mul(u.contour).mul(0.52).mul(outlineVisibility)
            const haloKeep = float(1).sub(haloAmt.mul(0.82)).toVar()
            out.mulAssign(haloKeep)
            coverage.assign(float(1).sub(coverage.oneMinus().mul(haloKeep)))

            const contourVis = contourMask.mul(u.contour).mul(outlineVisibility)
            out.addAssign(u.contourColor.mul(contourVis).mul(invExposure))
          })
        })
      })
    })
    return vec4(out, coverage)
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
  const sampleCol = (at: N): N => (u.colorTex as N).sample(at).level(float(0))
  return Fn(() => {
    const sampleColA = Fn(([at]: [N]) => (u.colorTex as N).sample(at).level(float(0)).a, { at: 'vec2', return: 'float' })
    const sampleDep = rideDepthSampler(u)
    const res = vec4(0, 0, 0, 0).toVar()
    const p = uv().toVar()
    const rideC = sampleCol(p).toVar()

    // Uniform fast path when outer contour is inactive (72%..99% visibility, including 80% default):
    // 1 texture fetch per pixel across both empty sky and solid hull.
    If(u.contour.lessThanEqual(0.001), () => {
      If(rideC.a.greaterThan(0.001), () => {
        const hullA = rideHullAlpha(p, rideC.a, u.solid, u.centreClear, u.edgeClear, u.vignetteInner)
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
      const aN = sampleColA(pN).toVar()
      const aS = sampleColA(pS).toVar()
      const aE = sampleColA(pE).toVar()
      const aW = sampleColA(pW).toVar()
      const aNE = sampleColA(p.add(dx).add(dy)).toVar()
      const aNW = sampleColA(p.sub(dx).add(dy)).toVar()
      const aSE = sampleColA(p.add(dx).sub(dy)).toVar()
      const aSW = sampleColA(p.sub(dx).sub(dy)).toVar()

      // Skip the 4 halo color taps on solid hull pixels (farMaxA - rideC.a <= 0 when rideC.a >= 0.99).
      const farMaxA = float(0).toVar()
      If(rideC.a.lessThan(0.99), () => {
        const haloUV = u.invSize.mul(max(float(1.5), u.dpr.mul(2.2))).toVar()
        farMaxA.assign(max(
          max(sampleColA(p.add(vec2(0, haloUV.y))), sampleColA(p.sub(vec2(0, haloUV.y)))),
          max(sampleColA(p.add(vec2(haloUV.x, 0))), sampleColA(p.sub(vec2(haloUV.x, 0)))),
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
          const zC = rideViewZ(p, sampleDep(p), u.projInv).toVar()
          const maxJump = float(0).toVar()
          If(aN.greaterThan(0.5), () => { maxJump.assign(max(maxJump, abs(zC.sub(rideViewZ(pN, sampleDep(pN), u.projInv))))) })
          If(aS.greaterThan(0.5), () => { maxJump.assign(max(maxJump, abs(zC.sub(rideViewZ(pS, sampleDep(pS), u.projInv))))) })
          If(aE.greaterThan(0.5), () => { maxJump.assign(max(maxJump, abs(zC.sub(rideViewZ(pE, sampleDep(pE), u.projInv))))) })
          If(aW.greaterThan(0.5), () => { maxJump.assign(max(maxJump, abs(zC.sub(rideViewZ(pW, sampleDep(pW), u.projInv))))) })
          depthEdge.assign(smoothstep(0.22, 0.55, maxJump).mul(0.5))
        })
        const contourMask = max(outerEdge, depthEdge).toVar()
        const haloMask = clamp(max(contourMask, farMaxA.sub(rideC.a).max(0).mul(0.85)), 0, 1)

        const hullA = rideHullAlpha(p, rideC.a, u.solid, u.centreClear, u.edgeClear, u.vignetteInner).toVar()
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

/** Minimal subset of Three's PassNode needed to share scenePass's exact compiled WebGPU pipelines (#782). */
export interface RideHullMatchPass {
  readonly renderTarget: THREE.RenderTarget
  getMRT(): THREE.MRTNode | null
  readonly contextNode: THREE.ContextNode<unknown> | null
  _getContextNode?(renderer: THREE.WebGPURenderer): THREE.ContextNode<unknown>
}

/**
 * Owns the lazily allocated isolated `rideTarget`, shared TSL uniforms, and the `?post=off`
 * direct-canvas fallback quad so PostChain and Game share one zero-idle-cost overlay path.
 */
export class RideHullOverlayPass {
  private readonly dummyColor = makeDummyColor()
  private readonly dummyDepthHolder = makeDummyDepthTarget()
  private readonly dummyDepth = this.dummyDepthHolder.depth
  private readonly dummyDepthTarget = this.dummyDepthHolder.target
  private target: THREE.RenderTarget | null = null
  private targetLayoutKey = ''
  private readonly drawSize = new THREE.Vector2()
  private readonly savedClearColor = new THREE.Color()
  private readonly savedViewport = new THREE.Vector4()

  // Lazily built ?post=off fallback fullscreen QuadMesh (matches PostChain UV orientation on WebGPU & WebGL 2).
  private fallbackQuad: THREE.QuadMesh | null = null
  private fallbackMaterial: THREE.NodeMaterial | null = null
  private fallbackToneMap: THREE.ToneMapping | null = null
  private fallbackColorSpace: string | null = null

  readonly uniforms: RideOverlayUniforms = createRideOverlayUniforms(this.dummyColor, this.dummyDepth)

  /** Keep dummy depth texture type aligned with the renderer's depth convention before covered warm-up. */
  syncDummy(renderer: THREE.WebGPURenderer): void {
    const wantDepthType = (renderer as unknown as { reversedDepthBuffer?: boolean }).reversedDepthBuffer
      ? THREE.FloatType
      : THREE.UnsignedIntType
    if (this.dummyDepth.type !== wantDepthType) {
      this.dummyDepth.type = wantDepthType
      this.dummyDepth.needsUpdate = true
    }
  }

  private ensureTarget(renderer: THREE.WebGPURenderer, matchPass?: RideHullMatchPass): THREE.RenderTarget {
    renderer.getDrawingBufferSize(this.drawSize)
    const w = Math.max(1, Math.round(this.drawSize.x))
    const h = Math.max(1, Math.round(this.drawSize.y))
    const matchRt = matchPass?.renderTarget
    const matchMrt = matchPass?.getMRT() ?? null
    const matchUsable = Boolean(matchPass && matchRt && matchRt.samples === 0)
    const count = matchUsable && matchMrt ? Math.max(1, matchRt!.textures.length) : 1
    const textureType = matchUsable ? matchRt!.texture.type : THREE.HalfFloatType
    const textureFormat: THREE.PixelFormat = matchUsable
      ? (matchRt!.texture.format as THREE.PixelFormat)
      : THREE.RGBAFormat
    const colorSpace = matchUsable ? matchRt!.texture.colorSpace : THREE.NoColorSpace
    const reversedDepth = Boolean((renderer as unknown as { reversedDepthBuffer?: boolean }).reversedDepthBuffer)
    const depthType = matchUsable && matchRt!.depthTexture
      ? matchRt!.depthTexture.type
      : (reversedDepth ? THREE.FloatType : THREE.UnsignedIntType)
    const layoutKey = `${count}|${textureFormat}|${textureType}|${colorSpace}|${depthType}`

    if (this.target && this.targetLayoutKey !== layoutKey) {
      const oldTarget = this.target
      this.uniforms.colorTex.value = this.dummyColor
      this.uniforms.depthTex.value = this.dummyDepth
      deferTextureDispose(oldTarget.depthTexture)
      deferTextureDispose(oldTarget)
      this.target = null
    }
    if (!this.target) {
      const rt = new THREE.RenderTarget(w, h, {
        type: textureType,
        format: textureFormat,
        generateMipmaps: false,
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        wrapS: THREE.ClampToEdgeWrapping,
        wrapT: THREE.ClampToEdgeWrapping,
        depthBuffer: true,
        samples: 0,
        count,
      })
      for (let i = 0; i < rt.textures.length; i++) {
        const dst = rt.textures[i]
        const src = matchUsable ? matchRt!.textures[i] : undefined
        dst.name = src?.name || (i === 0 ? 'ride-hull-color' : `ride-hull-${i}`)
        dst.colorSpace = src ? src.colorSpace : colorSpace
        dst.type = src ? src.type : textureType
        dst.format = src ? src.format : textureFormat
      }
      const depthTex = new THREE.DepthTexture(w, h)
      depthTex.name = 'ride-hull-depth'
      depthTex.type = depthType
      depthTex.wrapS = THREE.ClampToEdgeWrapping
      depthTex.wrapT = THREE.ClampToEdgeWrapping
      stampSwappableTexture(rt.texture, false)
      stampSwappableTexture(depthTex, false)
      rt.depthTexture = depthTex
      this.target = rt
      this.targetLayoutKey = layoutKey
    } else if (this.target.width !== w || this.target.height !== h) {
      this.target.setSize(w, h)
    }
    this.uniforms.invSize.value.set(1 / w, 1 / h)
    return this.target
  }

  /**
   * Render RIDE_HULL_LAYER opaque into `rideTarget` and synchronize overlay uniforms.
   * When `matchPass` (`scenePass`) is provided on a single-sample tier, mirrors its MRT,
   * RenderTarget attachment layout, colorSpace, depthTexture type, and contextNode so every
   * opaque hull mesh hits scenePass's exact compiled WebGPU RenderObject and GPURenderPipeline (#782).
   * No-op (zero allocation, zero draw) whenever rideOverlayState.active is false.
   */
  renderHull(
    renderer: THREE.WebGPURenderer,
    scene: THREE.Scene,
    camera: THREE.Camera,
    matchPass?: RideHullMatchPass,
  ): boolean {
    const u = this.uniforms
    if (!rideOverlayState.active) {
      u.active.value = 0
      return false
    }
    this.syncDummy(renderer)
    const target = this.ensureTarget(renderer, matchPass)
    u.colorTex.value = target.texture
    u.depthTex.value = target.depthTexture!
    u.active.value = 1
    u.solid.value = rideOverlayState.solid
    u.contour.value = rideOverlayState.contour
    u.centreClear.value = rideOverlayState.centreClear
    u.edgeClear.value = rideOverlayState.edgeClear
    u.vignetteInner.value = rideOverlayState.vignetteInner
    u.contourColor.value.copy(rideOverlayState.contourColor)
    u.dpr.value = renderer.getPixelRatio()
    u.projInv.value.copy(camera.projectionMatrixInverse)

    const matchUsable = Boolean(matchPass && matchPass.renderTarget.samples === 0)
    const prevTarget = renderer.getRenderTarget()
    const hasMrtApi = typeof renderer.getMRT === 'function' && typeof renderer.setMRT === 'function'
    const prevMRT = hasMrtApi ? renderer.getMRT() : null
    const prevContextNode = renderer.contextNode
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
      if (!matchUsable) scene.fog = null
      camera.layers.set(RIDE_HULL_LAYER)
      renderer.setRenderTarget(target)
      if (matchUsable) {
        if (hasMrtApi) renderer.setMRT(matchPass!.getMRT())
        if (matchPass!.contextNode !== null) {
          renderer.contextNode = matchPass!._getContextNode
            ? matchPass!._getContextNode(renderer)
            : matchPass!.contextNode
        }
      }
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
      if (hasMrtApi) renderer.setMRT(prevMRT)
      renderer.contextNode = prevContextNode
      renderer.setClearColor(this.savedClearColor, prevClearAlpha)
      renderer.autoClear = prevAutoClear
      renderer.autoClearColor = prevAutoClearColor
      renderer.autoClearDepth = prevAutoClearDepth
      scene.background = prevBg
      scene.fog = prevFog
      camera.layers.mask = prevCamMask
    }
  }

  private ensureFallbackQuad(renderer: THREE.WebGPURenderer): THREE.QuadMesh {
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
      registerCoveredPassNode({ _quadMesh: this.fallbackQuad, material: mat })
    }
    return this.fallbackQuad!
  }

  /**
   * Warm the `?post=off` direct-canvas fallback quad asynchronously behind cover at
   * 1x1 viewport with dummy transparent textures (zero visible output, zero hull target allocation, #782).
   */
  warmFallback(renderer: THREE.WebGPURenderer): void {
    this.syncDummy(renderer)
    const u = this.uniforms
    const prevActive = u.active.value
    const prevContour = u.contour.value
    const prevColor = u.colorTex.value
    const prevDepth = u.depthTex.value
    const quad = this.ensureFallbackQuad(renderer)
    const prevAutoClear = renderer.autoClear
    const hasViewport = typeof renderer.getViewport === 'function' && typeof renderer.setViewport === 'function'
    if (hasViewport) renderer.getViewport(this.savedViewport)
    try {
      u.active.value = 0
      u.contour.value = 0
      u.colorTex.value = this.dummyColor
      u.depthTex.value = this.dummyDepth
      renderer.autoClear = false
      if (hasViewport) renderer.setViewport(0, 0, 1, 1)
      quad.render(renderer)
    } finally {
      if (hasViewport) renderer.setViewport(this.savedViewport)
      renderer.autoClear = prevAutoClear
      u.active.value = prevActive
      u.contour.value = prevContour
      u.colorTex.value = prevColor
      u.depthTex.value = prevDepth
    }
  }

  /**
   * Direct-canvas fallback composite when PostChain is off (?post=off, or postChain === null).
   * Renders the isolated hull buffer, then blends a single fullscreen quad onto the canvas.
   */
  renderFallback(renderer: THREE.WebGPURenderer, scene: THREE.Scene, camera: THREE.Camera): void {
    if (!this.renderHull(renderer, scene, camera)) return
    const quad = this.ensureFallbackQuad(renderer)

    const prevAutoClear = renderer.autoClear
    try {
      renderer.autoClear = false
      quad.render(renderer)
    } finally {
      renderer.autoClear = prevAutoClear
    }
  }

  /** Release GPU render target and fallback quad (e.g. on context loss) while keeping uniforms valid. */
  releaseTarget(): void {
    this.uniforms.active.value = 0
    this.uniforms.colorTex.value = this.dummyColor
    this.uniforms.depthTex.value = this.dummyDepth
    const target = this.target
    if (target) {
      deferTextureDispose(target.depthTexture)
      deferTextureDispose(target)
    }
    this.target = null
    this.targetLayoutKey = ''
    this.fallbackQuad?.dispose()
    this.fallbackMaterial?.dispose()
    this.fallbackQuad = null
    this.fallbackMaterial = null
    this.fallbackToneMap = null
    this.fallbackColorSpace = null
  }

  dispose(): void {
    this.releaseTarget()
    deferTextureDispose(this.dummyColor)
    deferTextureDispose(this.dummyDepth)
    deferTextureDispose(this.dummyDepthTarget)
  }
}

/** Shared singleton for direct-canvas fallback when PostChain is null (?post=off without chain). */
let sharedFallbackOverlay: RideHullOverlayPass | null = null
/** Warm the `?post=off` direct-canvas Ride fallback quad behind cover at 1x1 (#749, #782). */
export function warmRideHullDirectFallback(renderer: THREE.WebGPURenderer): void {
  sharedFallbackOverlay ??= new RideHullOverlayPass()
  sharedFallbackOverlay.warmFallback(renderer)
}
export function renderRideHullDirectFallback(renderer: THREE.WebGPURenderer, scene: THREE.Scene, camera: THREE.Camera): void {
  if (!rideOverlayState.active) return
  sharedFallbackOverlay ??= new RideHullOverlayPass()
  sharedFallbackOverlay.renderFallback(renderer, scene, camera)
}
export function disposeSharedRideHullFallback(): void {
  sharedFallbackOverlay?.dispose()
  sharedFallbackOverlay = null
}
