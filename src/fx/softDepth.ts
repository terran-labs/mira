/**
 * Shared depth-aware soft-particle fading and scene sun/hemisphere lighting for transparent
 * particle systems (#684).
 *
 * Reuses Mira's existing `GatedViewportDepthTexture` (`core/midPassCopy.ts`), which caches ONE
 * opaque depth copy per `(renderTarget, renderId)` across water refraction, force fields,
 * headlight cones, headlamp glare, and all soft particles. That means zero extra render passes
 * and zero WebGPU read-write depth hazards.
 *
 * Device and quality fallbacks:
 *   - On WebKit (Safari/iOS/iPadOS) and touch devices where mid-pass depth copy is disabled
 *     (`!midPassCopyAllowed()`), `softParticleDepthFactor()` compile-time omits the depth texture
 *     read (`GatedViewportDepthTexture`, `viewportUV`, `perspectiveDepthToViewZ`) and keeps smooth
 *     camera-near fading + geometric edge feathering with zero dead depth WGSL (#151/#445).
 *   - On Desktop (or when `gfx.depthEffectsUnproven` is enabled), full soft-depth feathering is
 *     compiled at every quality level. When `fx.softParticles = 0`, both the
 *     CPU copy gate (`depthTex.gate`) and GPU branch skip the depth fetch cleanly.
 */
import * as THREE from 'three/webgpu'
import {
  Fn, If, cameraFar, cameraNear, clamp, float, materialOpacity, orthographicDepthToViewZ, perspectiveDepthToViewZ, positionView, positionWorld, renderGroup,
  uniform,
} from 'three/tsl'
import { defineParam } from '../../shared/params'
import { caveSkyAccess } from '../world/terrain/caves/skyAccessNodes'
import { GatedViewportDepthTexture, midPassCopyAllowed, midPassCopyNode } from '../core/midPassCopy'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

const FX_GROUP = 'Effects' as const

/** Unified toggle for depth-aware soft particle intersections (1 on, 0 off for A/B comparison). */
export const softParticles = defineParam<number>({
  id: 'fx.softParticles',
  label: 'Soft depth particles',
  group: FX_GROUP,
  scope: 'client',
  default: 1,
  min: 0,
  max: 1,
  step: 1,
})

/** Unified global multiplier on volumetric vehicle dust cloud size (0.4 subtle to 2.2 dramatic). */
export const dustScale = defineParam<number>({
  id: 'fx.dustScale',
  label: 'Dust cloud scale',
  group: FX_GROUP,
  scope: 'client',
  default: 1,
  min: 0.4,
  max: 2.2,
  step: 0.05,
})

/** Unified multiplier on depth-feathering distance for flames, volcanic smoke, fumes, and geysers. */
export const flameSoftness = defineParam<number>({
  id: 'fx.flameSoftness',
  label: 'Flame and smoke softness',
  group: FX_GROUP,
  scope: 'client',
  default: 1.35,
  min: 0.3,
  max: 2,
  step: 0.05,
})

/** Player switch shared by every preset. The device gate still controls copying. */
export function softParticlesActiveNow(): boolean {
  return Number(softParticles.value) > 0.5
}

/** Clamped live dust cloud scale value. */
export function dustScaleNow(): number {
  const v = Number(dustScale.value)
  return Number.isFinite(v) ? Math.max(0.4, Math.min(2.2, v)) : 1
}

/** Clamped live flame/smoke softness scale value. */
export function flameSoftnessNow(): number {
  const v = Number(flameSoftness.value)
  return Number.isFinite(v) ? Math.max(0.3, Math.min(2, v)) : 1.35
}

const sharedSoftActive: THREE.Node<'float'> = uniform(1).setGroup(renderGroup).onRenderUpdate(() => (softParticlesActiveNow() ? 1 : 0))
const sharedDustScale: THREE.Node<'float'> = uniform(1).setGroup(renderGroup).onRenderUpdate(dustScaleNow)
const sharedFlameSoftness: THREE.Node<'float'> = uniform(1.35).setGroup(renderGroup).onRenderUpdate(flameSoftnessNow)

/** Render-group uniform: 1 when soft depth fading is active, 0 when toggled off. */
export function softParticlesActiveNode(): THREE.Node<'float'> { return sharedSoftActive }
/** Render-group uniform: live `fx.dustScale` multiplier (0.4..2.2). */
export function dustScaleNode(): THREE.Node<'float'> { return sharedDustScale }
/** Render-group uniform: live `fx.flameSoftness` multiplier (0.3..2.0). */
export function flameSoftnessNode(): THREE.Node<'float'> { return sharedFlameSoftness }

/**
 * Create a per-material `GatedViewportDepthTexture` wired to the soft-particle gate.
 * Multiple materials each hold their own node instance while sharing ONE GPU depth copy per
 * `(renderTarget, renderId)` inside `core/midPassCopy.ts`.
 */
export function createSoftDepthTexture(): GatedViewportDepthTexture {
  const depthTex = new GatedViewportDepthTexture()
  depthTex.gate = () => midPassCopyAllowed() && softParticlesActiveNow()
  return depthTex
}

const hermite = (x: N, lo: number, invSpan: number): THREE.Node<'float'> => {
  const s = (lo === 0 ? x : x.sub(lo)).mul(invSpan).clamp(0, 1).toVar()
  return s.mul(s).mul(float(3).sub(s.mul(2)))
}

export interface SoftDepthOptions {
  /** Per-material depth texture node from `createSoftDepthTexture()`. Created automatically if omitted. */
  depthTex?: GatedViewportDepthTexture
  /** Apply smooth camera-near fade so flying through large particles never pops quads (default true). */
  nearFade?: boolean
  /** Camera-near fade start distance, metres (default 0.6). */
  nearStart?: number
  /** Camera-near fade full-visibility distance, metres (default 2.2). */
  nearEnd?: number
  /** Minimum depth-fade thickness in metres (default 0.35). */
  minRange?: number
  /** Maximum depth-fade thickness in metres (default 3.5). */
  maxRange?: number
  /** Multiply `fadeRange` by `fx.flameSoftness` before clamping (default false). */
  scaleByFlameSoftness?: boolean
  /**
   * Override whether to emit the scene depth read into the shader graph (defaults to
   * `midPassCopyAllowed()`, pruning dead depth-copy WGSL on mobile/touch/WebKit).
   */
  includeDepthRead?: boolean
}

/**
 * Soft intersection and camera-near opacity/intensity factor in `[0, 1]` for transparent particles.
 *
 * Call inside the material's active pixel guard (after disc/alpha culling) so transparent outer
 * quad corners pay zero depth fetches.
 *
 * Blending contract:
 *   - `NormalBlending`: multiply into `opacityNode`.
 *   - `AdditiveBlending`: attenuate emission once, via RGB or standard source alpha.
 *   - Premultiplied `applyFireBlend` (`One / OneMinusSrcAlpha`): multiply into BOTH `colorNode`
 *     and `opacityNode` so neither light nor cover leaves a hard edge.
 */
export function softParticleDepthFactor(fadeRangeNode: N, opts: SoftDepthOptions = {}): THREE.Node<'float'> {
  const nearFade = opts.nearFade ?? true
  const nearStart = opts.nearStart ?? 0.6
  const nearEnd = opts.nearEnd ?? 2.2
  const invNearSpan = 1 / Math.max(1e-3, nearEnd - nearStart)
  const includeDepthRead = opts.includeDepthRead ?? midPassCopyAllowed()

  // On touch/mobile/WebKit where mid-pass depth copies are disallowed (and not forced via
  // gfx.depthEffectsUnproven), compile-time omit GatedViewportDepthTexture, viewportUV,
  // cameraNear/cameraFar, and perspectiveDepthToViewZ while preserving smooth camera-near fade.
  if (!includeDepthRead) {
    if (!nearFade) return float(1)
    return Fn(() => {
      const soft = float(1).toVar()
      const camDist = positionView.z.negate().toVar()
      If(camDist.lessThan(nearEnd), () => {
        If(camDist.greaterThan(nearStart), () => {
          soft.assign(hermite(camDist, nearStart, invNearSpan))
        }).Else(() => {
          soft.assign(0)
        })
      })
      return soft
    })()
  }

  const depthTex = opts.depthTex ?? createSoftDepthTexture()
  const minRange = opts.minRange ?? 0.35
  const maxRange = opts.maxRange ?? 3.5
  const scaleByFlame = opts.scaleByFlameSoftness ?? false

  // Zero-arg Fn inlines into fragment main() so `positionView` and `depthTex` (`viewportUV` /
  // `screenCoordinate` varyings) stay cleanly in lexical scope in both WGSL and GLSL (#503).
  return Fn(({ camera }) => {
    const soft = float(1).toVar()
    if (nearFade) {
      const camDist = positionView.z.negate().toVar()
      If(camDist.lessThan(nearEnd), () => {
        If(camDist.greaterThan(nearStart), () => {
          soft.assign(hermite(camDist, nearStart, invNearSpan))
        }).Else(() => {
          soft.assign(0)
        })
      })
    }
    If(soft.greaterThan(0.001).and(midPassCopyNode.greaterThan(0.5)).and(sharedSoftActive.greaterThan(0.5)), () => {
      const sceneZ = camera instanceof THREE.OrthographicCamera
        ? orthographicDepthToViewZ(depthTex.x, cameraNear, cameraFar)
        : perspectiveDepthToViewZ(depthTex.x, cameraNear, cameraFar)
      const dz = positionView.z.sub(sceneZ).toVar()
      const scaled = scaleByFlame ? fadeRangeNode.mul(sharedFlameSoftness) : fadeRangeNode
      const softSpan = clamp(scaled, minRange, maxRange).toVar()
      If(dz.lessThan(softSpan), () => {
        If(dz.greaterThan(0), () => {
          const u = dz.div(softSpan).clamp(0, 1).toVar()
          soft.mulAssign(u.mul(u).mul(float(3).sub(u.mul(2))))
        }).Else(() => {
          soft.assign(0)
        })
      })
    })
    return soft
  })()
}

/**
 * Finish a card after its shape and water weight are set. Three's standard
 * additive blend takes source alpha, so fade once. A premultiplied fire
 * also emits at zero alpha and must fade both outputs together.
 */
export function softenParticle(material: THREE.NodeMaterial, metres: number): void {
  if (!midPassCopyAllowed()) return
  const factor = softParticleDepthFactor(float(metres), {
    nearFade: false, minRange: 0.01,
  })
  if (material.blending === THREE.CustomBlending && material.blendSrc === THREE.OneFactor) {
    const soft = factor.toVar()
    material.colorNode = (material.colorNode as THREE.Node<'vec3'>).mul(soft)
    material.opacityNode = (material.opacityNode as THREE.Node<'float'>).mul(soft)
    return
  }
  const alpha = (material.opacityNode as THREE.Node<'float'> | null) ?? materialOpacity
  material.opacityNode = Fn(() => {
    const coverage = float(0).toVar()
    If(alpha.greaterThan(0), () => { coverage.assign(alpha.mul(factor)) })
    return coverage
  })()
}

// ---- Shared once-per-frame directional sun & hemisphere lighting for unlit particles ------------

const INV_PI = 1 / Math.PI

/**
 * Compute daytime direct-sun weighting in `[0, 1]` from linear `sunRad` (`sun.color * intensity / PI`)
 * luminance and sun elevation `sunDirY`. Uses linear luminance (`0.06..0.35`) rather than
 * `sun.intensity` alone because `Environment.ts` holds `light.intensity = 1` day and night while
 * dimming `sun.color` to faint starlight/moonlight at night.
 */
export function particleSunDayFactor(sunRadR: number, sunRadG: number, sunRadB: number, sunDirY: number): number {
  const elev = Math.max(0, Math.min(1, (sunDirY + 0.08) * 3.5))
  const elevSmooth = elev * elev * (3 - 2 * elev)
  const lum = 0.2126 * Math.max(0, sunRadR) + 0.7152 * Math.max(0, sunRadG) + 0.0722 * Math.max(0, sunRadB)
  const lt = Math.max(0, Math.min(1, (lum - 0.06) / (0.35 - 0.06)))
  const intensityGate = lt * lt * (3 - 2 * lt)
  return elevSmooth * intensityGate
}

export interface ParticleLightingNodes {
  /** World-space unit direction toward the sun. */
  readonly sunDir: N
  /** View-space unit direction toward the sun, hoisted per render pass on CPU. */
  readonly sunViewDir: N
  /** View-space unit world-up vector (0, 1, 0), hoisted per render pass on CPU. */
  readonly upViewDir: N
  /** Direct sun colour scaled by intensity / PI (linear RGB). */
  readonly sunRad: N
  /** Sky hemisphere radiance (linear RGB). */
  readonly skyRad: N
  /** Ground bounce hemisphere radiance (linear RGB). */
  readonly groundRad: N
  /** Normalized sun elevation factor in [0, 1] (0 night, 1 daytime). */
  readonly sunDay: N
}

let sharedLighting: ParticleLightingNodes | null = null

/**
 * Shared render-group uniforms carrying the active scene's sun direction, sun radiance, and
 * sky/ground hemisphere radiance, updated at most once per `(scene, frameId)` with zero
 * per-frame allocations. Used by volumetric sunlit dust, volcanic smoke, and geyser plumes.
 */
export function particleLightingNodes(): ParticleLightingNodes {
  if (sharedLighting) return sharedLighting

  let sun: THREE.DirectionalLight | null = null
  let hemi: THREE.HemisphereLight | null = null
  let search = 0
  let lastFrameId = -1
  let lastScene: THREE.Scene | null = null
  const sunDirValue = new THREE.Vector3(0.45, 0.78, 0.43).normalize()
  const sunViewDirValue = new THREE.Vector3().copy(sunDirValue)
  const upViewDirValue = new THREE.Vector3(0, 1, 0)
  const sunRadValue = new THREE.Color(0.65, 0.62, 0.56)
  const skyRadValue = new THREE.Color(0.32, 0.36, 0.42)
  const groundRadValue = new THREE.Color(0.18, 0.16, 0.15)
  let sunDayValue = 1
  const tmpDir = new THREE.Vector3()

  const sync = (scene: THREE.Scene | null | undefined, frameId: number) => {
    if (!scene) return
    if (scene === lastScene && frameId >= 0 && frameId === lastFrameId) return
    if (scene !== lastScene) {
      sun = null
      hemi = null
      search = 0
    }
    lastScene = scene
    lastFrameId = frameId
    if ((!sun || sun.parent === null || !hemi || hemi.parent === null) && search-- <= 0) {
      sun = null
      hemi = null
      search = 120
      scene.traverse((o) => {
        if (!sun && (o as THREE.DirectionalLight).isDirectionalLight) sun = o as THREE.DirectionalLight
        if (!hemi && (o as THREE.HemisphereLight).isHemisphereLight) hemi = o as THREE.HemisphereLight
      })
    }
    if (!sun && !hemi) {
      sunDirValue.set(0.45, 0.78, 0.43).normalize()
      sunRadValue.setRGB(0.65, 0.62, 0.56)
      skyRadValue.setRGB(0.32, 0.36, 0.42)
      groundRadValue.setRGB(0.18, 0.16, 0.15)
      sunDayValue = 1
      return
    }
    if (sun) {
      tmpDir.copy(sun.position).sub(sun.target.position)
      if (tmpDir.lengthSq() > 1e-6) sunDirValue.copy(tmpDir).normalize()
      else sunDirValue.set(0, 1, 0)
      const k = sun.intensity * INV_PI
      sunRadValue.setRGB(sun.color.r * k, sun.color.g * k, sun.color.b * k)
      sunDayValue = particleSunDayFactor(sunRadValue.r, sunRadValue.g, sunRadValue.b, sunDirValue.y)
    } else {
      sunDirValue.set(0, 1, 0)
      sunRadValue.setRGB(0, 0, 0)
      sunDayValue = 0
    }
    if (hemi) {
      const k = hemi.intensity * INV_PI
      skyRadValue.setRGB(hemi.color.r * k, hemi.color.g * k, hemi.color.b * k)
      groundRadValue.setRGB(hemi.groundColor.r * k, hemi.groundColor.g * k, hemi.groundColor.b * k)
    } else {
      skyRadValue.setRGB(0.25, 0.28, 0.32)
      groundRadValue.setRGB(0.14, 0.13, 0.12)
    }
  }

  sharedLighting = {
    sunDir: uniform(sunDirValue).setGroup(renderGroup).onRenderUpdate((frame) => {
      sync(frame.scene as THREE.Scene | undefined, frame.frameId ?? -1)
      return sunDirValue
    }),
    sunViewDir: uniform(sunViewDirValue).setGroup(renderGroup).onRenderUpdate((frame) => {
      sync(frame.scene as THREE.Scene | undefined, frame.frameId ?? -1)
      sunViewDirValue.copy(sunDirValue)
      const inv = (frame.camera as { matrixWorldInverse?: THREE.Matrix4 } | null | undefined)?.matrixWorldInverse
      if (inv) sunViewDirValue.transformDirection(inv)
      return sunViewDirValue
    }),
    upViewDir: uniform(upViewDirValue).setGroup(renderGroup).onRenderUpdate((frame) => {
      upViewDirValue.set(0, 1, 0)
      const inv = (frame.camera as { matrixWorldInverse?: THREE.Matrix4 } | null | undefined)?.matrixWorldInverse
      if (inv) upViewDirValue.transformDirection(inv)
      return upViewDirValue
    }),
    sunRad: uniform(sunRadValue).setGroup(renderGroup).onRenderUpdate((frame) => {
      sync(frame.scene as THREE.Scene | undefined, frame.frameId ?? -1)
      return sunRadValue
    }),
    skyRad: uniform(skyRadValue).setGroup(renderGroup).onRenderUpdate((frame) => {
      sync(frame.scene as THREE.Scene | undefined, frame.frameId ?? -1)
      return skyRadValue
    }),
    groundRad: uniform(groundRadValue).setGroup(renderGroup).onRenderUpdate((frame) => {
      sync(frame.scene as THREE.Scene | undefined, frame.frameId ?? -1)
      return groundRadValue
    }),
    sunDay: uniform(sunDayValue).setGroup(renderGroup).onRenderUpdate((frame) => {
      sync(frame.scene as THREE.Scene | undefined, frame.frameId ?? -1)
      return sunDayValue
    }),
  }
  // Inside a cave the sky's light on smoke and dust falls with the cave's sky access (#715). These
  // particles have no shadows, so the sun's share takes it too: deep in a cave nothing lights them
  // but what glows. 1 everywhere outside a cave.
  const access = caveSkyAccess(positionWorld)
  sharedLighting = {
    ...sharedLighting,
    sunRad: (sharedLighting.sunRad as N).mul(access),
    skyRad: (sharedLighting.skyRad as N).mul(access),
    groundRad: (sharedLighting.groundRad as N).mul(access),
  }
  return sharedLighting
}
