import * as THREE from 'three/webgpu'
import {
  Fn, If, cameraProjectionMatrixInverse, cameraViewMatrix, cameraWorldMatrix, clamp, faceDirection, float,
  getViewPosition, inverseSqrt, max, mix, positionView, renderGroup, screenUV, select, smoothstep, uniform, vec2, vec3, vec4,
} from 'three/tsl'
import { defineParam } from '../../../shared/params'
import { levelNumber, qualityLevel } from '../../core/quality'
import { copyDevice, GatedViewportDepthTexture, GatedViewportTexture, midPassCopyAllowed, type CopyDevice } from '../../core/midPassCopy'
import { cameraInWaterNode } from './daylight'
import { mediumHere } from './drawnSurface'
import { waterUnderDistortion } from './params'

/**
 * Refraction: what lies under the water, seen from above, wobbles with the surface.
 *
 * The water is otherwise a plain blended sheet (surface.ts waterOpacityNode): what shows behind
 * it is the scene as drawn, straight through. Here the water takes a copy of the frame as it
 * stands when the water draws (the opaque world, and the transparent parts sorted below the
 * surface by acrossSurface.ts) and composites it itself, read a little to one side along the
 * wave's tilt. The bed, a submerged vehicle and its force fields all wobble together.
 *
 * WebGPU at Medium and above only, and only inside the post chain's scene pass (a render target,
 * linear colour). One shader at every level and on both backends: on WebGL 2, below Medium, or
 * in any other pass (the reflection capture, the canvas at Low), the gate is off, the copies are
 * skipped and the water's output is exactly what it was before. A quality change therefore never
 * builds a shader, and the governor's drop from Medium to Low turns refraction off with it.
 *
 * Why not WebGL 2 (measured 22 November 2026, 390x844 at Medium, GPU timer queries): +1.5 ms a
 * frame. Not the bytes copied: skipping either copy alone left the cost, skipping both removed
 * it. Three's WebGL backend copies with copyTexSubImage2D or a blit in the middle of the scene
 * pass, which on a tiled GPU (ANGLE on Metal) ends and restarts the pass, storing and reloading
 * every attachment. Do not retry it without one copy at the end of the opaque pass instead.
 * On WebGPU three does the same in its own terms: each copy ends the render pass, encodes a
 * texture copy and begins a new pass that loads every attachment (two breaks a frame here, the
 * colour and the depth). On this Mac that measured within noise; a phone's tiled GPU has not
 * been measured, so the state is in the copied diagnostics report (refractionState).
 *
 * Two guards. The offset fades to nothing at the shore and grows with depth to REFRACT_DEPTH.
 * And a sample that lands on something above the water (a hull at the waterline, a low jet,
 * the bank) is not used: the frame's depth at the offset gives that point's height, and if it
 * is not below this pixel of the surface the straight-through sample is used instead.
 */
export const waterRefraction = defineParam<number>({
  id: 'water.refraction', label: 'Refraction (wobble under the surface)', group: 'Water', scope: 'client',
  default: 1, min: 0, max: 3, step: 0.05,
})

/** Lowest quality level that refracts (Medium). */
export const REFRACT_FROM_LEVEL = 2
/** Metres of water over which the offset grows from nothing at the shore to whole. */
export const REFRACT_DEPTH = 3
/** Screen offset for a unit slope at one metre, before the strength. */
const REFRACT_SCALE = 0.25
/** A sample point counts as under the water only this far (m) below the surface pixel. */
const LEAK_MARGIN = 0.05
const SHALLOW_VIEW_LIMIT = 25

interface GateRenderer { getRenderTarget(): unknown; backend?: object }

export type RefractionState = 'on' | 'off: WebGL 2' | 'off: below Medium' | 'off: turned off' | 'off: not yet proven on this device' | 'off: no renderer'

/**
 * Whether refraction is on for this renderer at all, and if not, why. For diagnostics. Not on a
 * device where copies in the middle of the scene pass are not yet proven (core/midPassCopy.ts).
 */
export function refractionState(renderer: GateRenderer | null | undefined, d: CopyDevice = copyDevice()): RefractionState {
  if (!renderer) return 'off: no renderer'
  if ((renderer.backend as { isWebGPUBackend?: boolean } | undefined)?.isWebGPUBackend !== true) return 'off: WebGL 2'
  if (levelNumber(qualityLevel.value) < REFRACT_FROM_LEVEL) return 'off: below Medium'
  if (!(waterRefraction.value > 0)) return 'off: turned off'
  if (!midPassCopyAllowed(d)) return 'off: not yet proven on this device'
  return 'on'
}

/** Whether this render call refracts: refraction is on and the call draws into a render target. */
export function refractionOn(renderer: GateRenderer, d: CopyDevice = copyDevice()): boolean {
  return refractionState(renderer, d) === 'on' && renderer.getRenderTarget() !== null
}

/** The frame copies, made only when the render call refracts (shared nodes: core/midPassCopy.ts). */
const refractGate = (renderer: THREE.Renderer) => refractionOn(renderer as never)

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

interface WaterColumn {
  bedPath: N
  absorb: (path: N) => N
  opacity: (path: N) => N
}

/**
 * Make `material` composite the scene behind it itself, refracted, when the gate is on.
 * `slope` is the surface's world slope (sx, sz), `depth` the water depth at this pixel in
 * metres. Wraps setupOutput, after the fog, so the water's own colour is fogged as before.
 * `column` supplies the surface's opacity and wavelength absorption for a measured water path.
 */
export function refractThrough(material: THREE.NodeMaterial, slope: { x: N; z: N }, depth: N, column: WaterColumn, shouldEmit?: () => boolean): void {
  let lastRenderId = -1
  let lastRenderer: unknown = null
  let cachedOn = 0
  const on = uniform(0).setGroup(renderGroup).onRenderUpdate((frame: { renderer?: unknown; renderId?: number }) => {
    const rid = frame?.renderId
    const renderer = frame?.renderer
    if (rid !== undefined && rid === lastRenderId && renderer === lastRenderer) return cachedOn
    lastRenderId = rid ?? -1
    lastRenderer = renderer
    cachedOn = refractionOn(renderer as never) ? 1 : 0
    return cachedOn
  })
  const aboveScale = uniform(waterRefraction.value * REFRACT_SCALE).setGroup(renderGroup).onRenderUpdate(() => waterRefraction.value * REFRACT_SCALE)
  const underScale = uniform(-waterRefraction.value * waterUnderDistortion.value * REFRACT_SCALE).setGroup(renderGroup).onRenderUpdate(() => -waterRefraction.value * waterUnderDistortion.value * REFRACT_SCALE)
  const colour = new GatedViewportTexture(); colour.gate = refractGate
  const sceneDepth = new GatedViewportDepthTexture(); sceneDepth.gate = refractGate

  type Setup = (this: unknown, builder: unknown, output: THREE.Node) => THREE.Node
  const m = material as unknown as { setupOutput: Setup }
  const base = Object.getPrototypeOf(material).setupOutput as Setup
  m.setupOutput = function refractingOutput(builder, output) {
    const out = base.call(this, builder, output) as N
    // Omit dead refraction bindings and depth/colour fetches at compile time on phones/tablets/WebKit
    // where mid-pass copies are unproven and off by default; surface.ts latches on if enabled later.
    if (shouldEmit && !shouldEmit()) return out
    // Guard refraction math and both full-res texture reads behind `on` (skipping 100% on
    // phones, WebGL 2, and Low) and behind `out.a < 0.998` (skipping both full-res fetches and
    // matrix transforms on opaque grazing/deep ocean pixels where behind weight is zero).
    // Affine world-space Y of the bent water surface is exact under linear vertex interpolation;
    // hoist out of the fragment shader to remove a 4x4 matrix multiply from every water pixel.
    const surfaceWorldY = cameraWorldMatrix.mul(vec4(positionView, 1)).y.toVarying('vRefractSurfY')
    const applyRefract = Fn(([inOut]: [N]) => {
      const res = vec4(inOut).toVar()
      If(on.greaterThan(0.5), () => {
        const fromAbove = faceDirection.greaterThan(0).toVar()
        // Skip drawn-sea mediumHere wave evaluation on 100% of above-water ocean pixels.
        const inWater = float(0).toVar()
        const useRefract = float(1).toVar()
        If(fromAbove.not(), () => {
          inWater.assign(mediumHere(cameraInWaterNode, 1) as unknown as THREE.Node<'float'>)
          useRefract.assign(select(inWater.greaterThan(0.001), float(1), float(0)))
        })
        If(useRefract.greaterThan(0.5), () => {
          const path = float(column.bedPath).toVar()
          const shallow = float(0).toVar()
          // The terrain depth is only a fallback. A passing hull can be inches under the
          // interface even when the bed beneath it is entirely lost to extinction.
          If(fromAbove.and(positionView.dot(positionView).lessThan(SHALLOW_VIEW_LIMIT ** 2)), () => {
            const straightDepth = sceneDepth.sample(screenUV).level(float(0)).r.toVar()
            If(straightDepth.lessThan(0.9999), () => {
              const hit = getViewPosition(screenUV, straightDepth, cameraProjectionMatrixInverse).toVar()
              const travel = hit.sub(positionView).length().toVar()
              If(hit.z.lessThan(positionView.z).and(travel.lessThan(path)).and(travel.lessThan(2)), () => {
                const hitY = cameraWorldMatrix.mul(vec4(hit, 1)).y
                const belowSurface = surfaceWorldY.sub(hitY)
                // Avoid unmasking dry objects and blend back to the established bed optics
                // with distance. The near-plane cut keeps its existing appearance.
                shallow.assign(smoothstep(0, LEAK_MARGIN, belowSurface)
                  .mul(float(1).sub(smoothstep(0.5, 2, travel)))
                  .mul(smoothstep(0.5, 1, positionView.length()))
                  .mul(float(1).sub(smoothstep(20, SHALLOW_VIEW_LIMIT, positionView.length()))))
                path.assign(mix(path, travel, shallow))
                res.a.assign(mix(res.a, column.opacity(travel), shallow))
              })
            })
          })
          If(res.a.lessThan(0.998), () => {
            // Skip cameraViewMatrix multiply, inverseSqrt, and depth fetch when calm or shore depth yields zero offset.
            const slopeSq = slope.x.mul(slope.x).add(slope.z.mul(slope.z)).toVar()
            const deep = select(fromAbove, clamp(depth.mul(1 / REFRACT_DEPTH), 0, 1), clamp(depth.mul(1 / 1.2), 0.3, 1)).toVar() as THREE.Node<'float'>
            const sampleUv = screenUV.toVar()
            If(slopeSq.greaterThan(1e-12).and(deep.greaterThan(1e-4)), () => {
              // The tilt of the surface, as seen on screen, smaller with distance; nothing at the shore.
              const slopeXZ = vec3(slope.x.negate(), 0, slope.z.negate())
              const invDistance = inverseSqrt(max(positionView.dot(positionView), 4))
              // Preserve the actual wave slope below: normalizing a tiny ripple displaces the hull
              // as far as a steep wave, and flips the sampled silhouette at each change of slope.
              // cameraViewMatrix is orthonormal, so ||viewSlope|| == ||slopeXZ|| = sqrt(slopeSq), letting
              // WGSL dead-code eliminate viewSlope.z completely.
              const viewSlopeXY = cameraViewMatrix.mul(vec4(slopeXZ, 0)).xy.toVar()
              const tilt = vec2(viewSlopeXY).toVar()
              If(fromAbove, () => {
                tilt.assign(viewSlopeXY.mul(inverseSqrt(max(slopeSq, 1e-12))))
              })
              const scale = select(fromAbove, aboveScale, underScale.mul(inWater)) as THREE.Node<'float'>
              const offset = tilt.mul(scale.mul(deep).mul(invDistance).mul(float(1).sub(shallow))).toVar()
              // Skip full-res depth fetch and both 4x4 matrix multiplies on calm, shallow, or distant
              // water pixels whose screen-space refraction offset is sub-pixel (< 1e-4 UV).
              If(offset.dot(offset).greaterThan(1e-8), () => {
                const bent = clamp(screenUV.add(offset), vec2(0.001), vec2(0.999)).toVar()
                // The height of whatever the bent sample shows: beyond the surface pixel on the far side, or not.
                // Compare sampleY against the surface point in the same bent world space (not flat positionWorld.y)
                // so planet curvature never causes a sharp distance/grazing cutoff or leaks dry land into water.
                const sampleDepth = sceneDepth.sample(bent).level(float(0)).r.toVar()
                const isSky = sampleDepth.greaterThanEqual(0.9999)
                // Underwater Snell's window looking at open sky (~90% of window pixels) is valid
                // without reconstructing bent view/world coordinates (skips 2 mat4 multiplies).
                // Seen from above, a bent sample at the far plane is never something under the water: it is
                // the sky drawn behind the sea past the seabed's horizon, and it passed the height test
                // below because the far plane under a downward ray is under the surface too (#414).
                const validBent = select(fromAbove.and(isSky), float(0), float(1)).toVar()
                If(isSky.not(), () => {
                  const view = getViewPosition(bent, sampleDepth, cameraProjectionMatrixInverse).toVar()
                  // Check view-space depth before cameraWorldMatrix multiply to skip mat4 on foreground objects.
                  If(view.z.lessThan(positionView.z), () => {
                    const sampleY = cameraWorldMatrix.mul(vec4(view, 1)).y.toVar()
                    const ok = select(
                      fromAbove,
                      sampleY.lessThan(surfaceWorldY.sub(LEAK_MARGIN)),
                      sampleY.greaterThan(surfaceWorldY.add(LEAK_MARGIN)),
                    )
                    validBent.assign(select(ok, float(1), float(0)))
                  }).Else(() => {
                    validBent.assign(float(0))
                  })
                })
                If(validBent.greaterThan(0.5), () => {
                  sampleUv.assign(bent)
                })
              })
            })
            const seen = colour.sample(sampleUv).level(float(0)).rgb
            // Colour lost with depth, red first (opticalLook.ts): from above only, and times exactly 1 with it off.
            const behind = seen.mul(select(fromAbove, column.absorb(path), vec3(1)))
            // What blending did, done here with the bent sample instead, and drawn whole.
            res.assign(vec4(mix(behind, res.rgb, res.a), 1))
          }).Else(() => {
            res.assign(vec4(res.rgb, 1))
          })
        })
      })
      return res
    })
    return applyRefract(out)
  }
}
