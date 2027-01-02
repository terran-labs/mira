import * as THREE from 'three/webgpu'
import {
  Fn, If, cameraProjectionMatrixInverse, cameraViewMatrix, cameraWorldMatrix, clamp,
  faceDirection, float, getViewPosition, inverseSqrt, max, mix, positionView,
  renderGroup, screenUV, select, uniform, vec2, vec3, vec4,
} from 'three/tsl'
import { defineParam } from '../../../shared/params'
import { levelNumber, qualityLevel } from '../../core/quality'
import { copyDevice, GatedViewportDepthTexture, GatedViewportTexture, midPassCopyAllowed, type CopyDevice } from '../../core/midPassCopy'
import { isRenderingVehicleProbe } from '../../vehicles/skins/vehicleReflections'
import { cameraInWaterNode } from './daylight'
import { mediumHere, undersideVisibility } from './drawnSurface'
import { waterUnderDistortion } from './params'
import { airTo, airUndo, applyAir } from '../weather/atmosphere'
import { flatFromDrawn } from '../weather/waterLevelMap'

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
/** Preserve visible surface detail without giving shallow ripples the full steep-wave offset. */
export const ABOVE_SLOPE_GAIN = 2.4
/**
 * Minimum ratio of the bent sample's refraction depth to the straight sample's refraction depth
 * needed to accept a bent ray onto a shallower underwater object (#700). Deep-enough submerged
 * objects (kelp orbs, stalks, reefs, submerged wheels) refract freely across their silhouettes in
 * both directions, while near-waterline hulls/tyres cannot smear far across deep water.
 */
export const REFRACT_LAYER_MIN_SHARE = 0.35
/** A sample point counts as under the water only this far (m) below the surface pixel. */
const LEAK_MARGIN = 0.05
const CLEAR_DEPTH = 1

/**
 * Pure CPU mirror of the smooth above-water Snell refraction tilt from world wave slope (sx, sz):
 * `(-sx, -sz) * ABOVE_SLOPE_GAIN / sqrt(1 + (ABOVE_SLOPE_GAIN * |slope|)^2)`.
 * Zero at crests/troughs, linear with ripple slope, smooth everywhere, and bounded below 1 (#700).
 */
export function aboveRefractionTilt(sx: number, sz: number): [number, number] {
  const slopeSq = sx * sx + sz * sz
  const gain = ABOVE_SLOPE_GAIN / Math.sqrt(1 + slopeSq * ABOVE_SLOPE_GAIN * ABOVE_SLOPE_GAIN)
  return [sx === 0 ? 0 : -sx * gain, sz === 0 ? 0 : -sz * gain]
}

/**
 * Pure CPU mirror of the underwater layer-reach check for above-water refraction (#700).
 * Accepts bent rays into deeper water or onto submerged objects deep enough to support the wave shift,
 * rejecting only near-waterline objects grabbed by a deep-water offset.
 */
export function bentLayerReachable(straightTravel: number, bentTravel: number, depth: number): boolean {
  const bendDepth = Math.max(0, Math.min(1, Math.min(straightTravel, depth) / REFRACT_DEPTH))
  const bentDepth = Math.max(0, Math.min(1, Math.min(bentTravel, depth) / REFRACT_DEPTH))
  return bentDepth >= bendDepth * REFRACT_LAYER_MIN_SHARE
}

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
  if (isRenderingVehicleProbe()) return false
  return refractionState(renderer, d) === 'on' && renderer.getRenderTarget() !== null
}

/** The frame copies, made only when the render call refracts (shared nodes: core/midPassCopy.ts). */
const refractGate = (renderer: THREE.Renderer) => refractionOn(renderer as never)

/**
 * The frame's colour and depth copies for another reader in the same water material (the
 * screen-space reflections, ssr.ts). The copies are shared per render call, so reading them here
 * as well adds no copy and no pass break.
 */
export function sceneCopyNodes(): { colour: GatedViewportTexture; depth: GatedViewportDepthTexture } {
  const colour = new GatedViewportTexture(); colour.gate = refractGate
  const depth = new GatedViewportDepthTexture(); depth.gate = refractGate
  return { colour, depth }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

// Both the opaque receivers and the interface use the same render-call gate. On the
// copied-scene path the interface applies absorption using the selected sample's distance.
export const waterSceneCopy = uniform(0).setGroup(renderGroup).onRenderUpdate(frame =>
  refractionOn(frame.renderer as never) ? 1 : 0,
)

/**
 * The alpha a marked receiver writes (SurfaceOptics.marked). Far below 0, because light drawn over it adds its whole
 * alpha however faint it is: over a mark of 0 a headlamp's cone cut a pale disc out of a crack's dark water (#1019).
 * The mark is whole from MARK_WHOLE on, so about thirty lights may lie over it. Below that it counts by its share, so a
 * hull's smoothed edge and thin glass over a marked thing keep their share of the picture.
 */
export const WATER_MARK = -256
const MARK_WHOLE = -224
/** Water this opaque skips the light from behind it. */
const OPAQUE = 0.998

interface SurfaceOptics {
  opacity: (distance: N, marked?: N) => N
  absorb: (distance: N) => N
  /** The water's own share where nothing behind it is known (sky, far plane). */
  coverage: N
  /**
   * The water's own share given the measured metres of water to the object seen behind it (#731):
   * the shore fade on that path can increase the surface coverage for a grazing view.
   */
  coverageAt?: (distance: N, marked?: N) => N
  /**
   * Tell `opacity` and `coverageAt` how much of what is seen has marked itself, 0 to 1: an opaque thing drawn before
   * the water marks itself by writing alpha WATER_MARK while `waterSceneCopy` is on. It comes with the colour, so it
   * costs no read.
   */
  marked?: boolean
  /**
   * Contact shade on the already lit bed seen through the water, a multiplier. 1 when absent.
   */
  bedLight?: (point: N, depth: N, receiver: N) => N
  /** Metres of water at which the bend reaches full strength. REFRACT_DEPTH when absent. */
  bendOver?: N
  /**
   * Light mirrored off the surface that clear water would otherwise lose. A mirror does not fade
   * with the water under it, but the body's opacity scales everything the material drew. `under` is
   * how many metres below the surface the bed seen there lies.
   */
  sheen?: (opacity: N, under: N) => N
}

/** Composite over the existing scene copy, after the material's lighting and fog. */
export function refractThrough(
  material: THREE.NodeMaterial,
  slope: { x: N; z: N },
  depth: N,
  optics: SurfaceOptics,
  shouldEmit: () => boolean,
): void {
  const aboveScale = uniform(waterRefraction.value * REFRACT_SCALE).setGroup(renderGroup).onRenderUpdate(() => waterRefraction.value * REFRACT_SCALE)
  const underScale = uniform(-waterRefraction.value * waterUnderDistortion.value * REFRACT_SCALE).setGroup(renderGroup).onRenderUpdate(() => -waterRefraction.value * waterUnderDistortion.value * REFRACT_SCALE)
  const colour = new GatedViewportTexture(); colour.gate = refractGate
  const sceneDepth = new GatedViewportDepthTexture(); sceneDepth.gate = refractGate

  type Setup = (this: unknown, builder: unknown, output: THREE.Node) => THREE.Node
  const m = material as unknown as { setupOutput: Setup }
  const base = Object.getPrototypeOf(material).setupOutput as Setup
  m.setupOutput = function refractingOutput(builder, output) {
    const out = base.call(this, builder, output) as N
    const fogNode = (builder as { fogNode?: unknown }).fogNode
    // Ungated renderers compile without the copy bindings. The underside keeps its existing
    // Snell window and uses the same bend and above-surface sample guard.
    if (!shouldEmit()) return out
    const surfaceWorldY = cameraWorldMatrix.mul(vec4(positionView, 1)).y.toVarying('vRefractSurfY')
    const applyRefract = Fn(([inOut]: [N]) => {
      const res = vec4(inOut).toVar()
      If(waterSceneCopy.greaterThan(0.5), () => {
        const fromAbove = faceDirection.greaterThan(0).toVar()
        const inWater = float(0).toVar()
        If(fromAbove.not(), () => {
          inWater.assign(undersideVisibility(mediumHere(cameraInWaterNode, 1)) as unknown as THREE.Node<'float'>)
          If(inWater.lessThanEqual(0.001), () => { res.a.assign(0) })
        })
        If(fromAbove.or(inWater.greaterThan(0.001)), () => {
          If(fromAbove.or(res.a.lessThan(0.998)), () => {
            const sampleUv = screenUV.toVar()
            const sampleView = vec3(0).toVar()
            const hasReceiver = float(0).toVar()
            const straightTravel = float(0).toVar()
            const bendDepth = clamp(depth.mul(1 / 1.2), 0.3, 1).toVar()
            const invReach = optics.bendOver ? float(1).div(optics.bendOver) : float(1 / REFRACT_DEPTH)
            If(fromAbove, () => {
              bendDepth.assign(0)
              const straightDepth = sceneDepth.sample(screenUV).level(float(0)).r.toVar()
              If(straightDepth.lessThan(CLEAR_DEPTH), () => {
                const view = getViewPosition(screenUV, straightDepth, cameraProjectionMatrixInverse).toVar()
                If(view.z.lessThan(positionView.z), () => {
                  sampleView.assign(view)
                  hasReceiver.assign(1)
                  straightTravel.assign(view.sub(positionView).length())
                  // Bend the light over the water above the object. A tyre just below the
                  // interface cannot be displaced as far as the floor beneath it.
                  bendDepth.assign(clamp(straightTravel.min(depth).mul(invReach), 0, 1))
                })
              })
            })
            const slopeSq = slope.x.mul(slope.x).add(slope.z.mul(slope.z)).toVar()
            If(slopeSq.greaterThan(1e-12).and(bendDepth.greaterThan(1e-4)), () => {
              // The tilt of the surface, as seen on screen, smaller with distance; nothing at the shore.
              const slopeXZ = vec3(slope.x.negate(), 0, slope.z.negate())
              const invDistance = inverseSqrt(max(positionView.dot(positionView), 4))
              // Smooth Snell-consistent wave tilt from above: proportional to real ripple slope and
              // smoothly bounded below 1 on steep waves without normalizing tiny ripples (#700).
              const viewSlopeXY = cameraViewMatrix.mul(vec4(slopeXZ, 0)).xy.toVar()
              const tilt = vec2(viewSlopeXY).toVar()
              If(fromAbove, () => {
                tilt.assign(viewSlopeXY.mul(float(ABOVE_SLOPE_GAIN).mul(inverseSqrt(slopeSq.mul(ABOVE_SLOPE_GAIN * ABOVE_SLOPE_GAIN).add(1)))))
              })
              const scale = select(fromAbove, aboveScale, underScale.mul(inWater)) as THREE.Node<'float'>
              const offset = tilt.mul(scale.mul(bendDepth).mul(invDistance)).toVar()
              // Skip full-res depth fetch and both 4x4 matrix multiplies on calm, shallow, or distant
              // water pixels whose screen-space refraction offset is sub-pixel (< 1e-4 UV).
              If(offset.dot(offset).greaterThan(1e-8), () => {
                const bent = clamp(screenUV.add(offset), vec2(0.001), vec2(0.999)).toVar()
                // The height of whatever the bent sample shows: beyond the surface pixel on the far side, or not.
                // Compare sampleY against the surface point in the same bent world space (not flat positionWorld.y)
                // so planet curvature never causes a sharp distance/grazing cutoff or leaks dry land into water.
                const sampleDepth = sceneDepth.sample(bent).level(float(0)).r.toVar()
                const isSky = sampleDepth.greaterThanEqual(CLEAR_DEPTH)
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
                    // Allow bent rays to cross underwater silhouettes in both directions (into
                    // deeper water or onto submerged kelp/wrecks) so orbs and stalks deform
                    // organically with surface ripples, while still blocking near-waterline hulls
                    // or tyres from smearing far across deep water (#700).
                    const bentTravel = view.sub(positionView).length()
                    const bentDepth = clamp(bentTravel.min(depth).mul(invReach), 0, 1)
                    const reachableLayer = bentDepth.greaterThanEqual(bendDepth.mul(REFRACT_LAYER_MIN_SHARE))
                    const ok = select(
                      fromAbove,
                      sampleY.lessThan(surfaceWorldY.sub(LEAK_MARGIN)).and(reachableLayer),
                      sampleY.greaterThan(surfaceWorldY.add(LEAK_MARGIN)),
                    )
                    validBent.assign(select(ok, float(1), float(0)))
                    If(ok.and(fromAbove), () => { sampleView.assign(view) })
                  }).Else(() => {
                    validBent.assign(float(0))
                  })
                })
                If(validBent.greaterThan(0.5), () => {
                  sampleUv.assign(bent)
                })
              })
            })
            If(fromAbove, () => {
              // Depth reconstructs an object position, regardless of how much deeper the bed is.
              // The beam through the water runs from the drawn interface to that receiver.
              const cover = optics.coverage.toVar()
              If(hasReceiver.greaterThan(0.5), () => {
                const distance = sampleView.sub(positionView).length().toVar()
                const copied = optics.marked ? colour.sample(sampleUv).level(float(0)).toVar() : undefined
                const marked = copied ? copied.a.div(MARK_WHOLE).clamp(0, 1).toVar() : undefined
                if (optics.coverageAt) cover.assign(optics.coverageAt(distance, marked))
                // Over a marked receiver the skip has to be reached, not jumped to: the last 0.2% of white ice drew a line
                // across a crack's near black water.
                const through = optics.opacity(distance, marked)
                const opacity = (copied ? through.div(OPAQUE).min(1) : through).toVar()
                If(opacity.lessThan(copied ? 1 : OPAQUE), () => {
                  const seen = copied ? copied.rgb : colour.sample(sampleUv).level(float(0)).rgb
                  const sampleDist = sampleView.length().toVar()
                  const point = cameraWorldMatrix.mul(vec4(sampleView, 1)).xyz
                  const ray = cameraWorldMatrix.mul(vec4(sampleView.div(sampleDist.max(1e-6)), 0)).xyz
                  const airAtObject = airTo(fogNode, flatFromDrawn(point), sampleDist, ray)
                  const receiver = airUndo(seen, airAtObject).toVar()
                  const lit = optics.bedLight ? optics.bedLight(point, depth, receiver) : float(1)
                  const incoming = receiver.mul(optics.absorb(distance)).mul(lit)
                  res.rgb.assign(mix(incoming, res.rgb, opacity))
                  if (optics.sheen) res.rgb.addAssign(optics.sheen(opacity, surfaceWorldY.sub(point.y)))
                })
              })
              res.assign(vec4(applyAir(res.rgb, airTo(fogNode)), cover))
            }).Else(() => {
              const seen = colour.sample(sampleUv).level(float(0)).rgb
              res.assign(vec4(mix(seen, res.rgb, res.a), inWater))
            })
          }).Else(() => {
            res.assign(vec4(res.rgb, inWater))
          })
        })
      })
      return res
    })
    return applyRefract(out)
  }
}
