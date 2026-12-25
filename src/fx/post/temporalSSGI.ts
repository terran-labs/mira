/**
 * Single-Pass Temporal Reprojected SSGI + Multi-Bounce Bent-Normal GTAO (Track C).
 *
 * Eliminates Ultra's duplicate full-lit opaque prepass (`prePass.lighting.enabled = true`, 2–4 ms)
 * by reusing the previous frame's HDR `scenePass` color via a WebGPU-safe ping-pong radiance latch
 * (zero read/write texture hazards, zero cyclic NodeBuilder dependencies, 100% WebGL 2 compatible):
 *
 *  1. `captureSceneRadiance(frame)` (runs immediately AFTER `scenePass` finishes frame t):
 *     Downsamples `scenePass` HDR color with a 4-tap box prefilter + Karis-style firefly soft clamp
 *     and packs linear eye depth in `.a` into `_radianceTargets[writeRad]`. When `CurvedVelocity`
 *     MRT is present, also latches motion vectors into `_velocityTargets[writeRad]`. Swaps ping-pong
 *     index so frame t+1 reads a completely disjoint GPUTexture.
 *
 *  2. Trace pass (`_material` -> `_traceTarget`, at `aoScale`: 0.5x Desktop, 0.25x Mobile High):
 *     Single-pass horizon-based Activision GTAO computing:
 *       - Closed-form cosine-weighted ambient occlusion
 *       - Bent-normal direction for directional sky-exposure grounding (under vehicles, overhangs, caves)
 *       - 1-bounce colored SSGI by reprojecting visible horizon hits into `_radianceTargets[radRead]`
 *         with depth validation, receiver/sender Lambertian cosines, and quadratic distance falloff
 *       - Jimenez SIGGRAPH 2016 Eq. 11 multi-bounce colored crevice recovery (prevents muddy grey AO
 *         on bright snow, warm sand, and sunlit space bases)
 *
 *  3. Spatial-Temporal Resolve (`_resolveMaterial` -> `_historyTargets[writeHist]`):
 *     Joint 9-tap depth- and normal-aware bilateral filter + `prevClipFromView` / `CurvedVelocity`
 *     reprojection + relative-depth disocclusion rejection + neighborhood variance-clamped temporal
 *     accumulation so fast jet flight and camera pans never ghost.
 *
 * All targets use standard `HalfFloatType` (`RGBAFormat`) with mipmaps disabled (zero optional
 * `rg11b10ufloat-renderable` requirement), and every shader fetch uses `.sample(...).level(float(0))`
 * for strict Dawn/Tint WGSL uniformity and clean GLSL ES 3.00 compilation.
 */
import {
  ClampToEdgeWrapping,
  DataTexture,
  HalfFloatType,
  LinearFilter,
  Matrix4,
  Node,
  NodeMaterial,
  NodeUpdateType,
  QuadMesh,
  RenderTarget,
  RendererUtils,
  RGBAFormat,
  UnsignedByteType,
  Vector2,
  Vector3,
  type Camera,
  type NodeBuilder,
  type Texture,
  type WebGPURenderer,
} from 'three/webgpu'
import {
  Fn,
  If,
  Loop,
  abs,
  acos,
  clamp,
  cos,
  cross,
  dot,
  float,
  fract,
  getScreenPositionFromClip,
  getViewPosition,
  int,
  interleavedGradientNoise,
  inverseSqrt,
  isBackgroundDepth,
  length,
  max,
  min,
  mix,
  passTexture,
  perspectiveDepthToViewZ,
  pow,
  projectionDepth,
  reference,
  screenCoordinate,
  select,
  sin,
  smoothstep,
  sqrt,
  texture,
  uniform,
  uv,
  vec2,
  vec3,
  vec4,
} from 'three/tsl'
import { deferTextureDispose } from '../../core/textureLifecycle'
import { REJECT_HISTORY_VELOCITY } from './CurvedVelocity'
import { bentNormalSkyFactor, bilateralGiAoNeighborhood, jimenezMultiBounceAo } from './aoFilter'
import { prepareQuadContext } from './PreparedGTAONode'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

export interface TemporalSSGICameraNodes {
  projInv: N
  prevClipFromView: N
  camWorld: N
  ditherOffset: N
}

/** Activision GTAO temporal rotation angles (degrees) and spatial offsets. */
const TEMPORAL_ROTATIONS = [60, 300, 180, 240, 120, 0] as const
const SPATIAL_OFFSETS = [0, 0.5, 0.25, 0.75] as const

/** Soft HDR firefly knee for latched scene radiance (preserves lava/headlight/flora color without 60k-nit solar blowups). */
export const RADIANCE_KNEE_START = 4.0
export const RADIANCE_KNEE_MAX = 10.0
/** Safety ceiling on output indirect irradiance luminance (energy-conserving multi-bounce stability). */
export const MAX_GI_LUMINANCE = 6.0

const _idleMaterial = /*@__PURE__*/ new NodeMaterial()
const _quad = /*@__PURE__*/ new QuadMesh(_idleMaterial)
const _size = /*@__PURE__*/ new Vector2()
let _rendererState: unknown

const DUMMY_BLACK_TEX = (() => {
  const t = new DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1, RGBAFormat, UnsignedByteType)
  t.minFilter = LinearFilter
  t.magFilter = LinearFilter
  t.needsUpdate = true
  return t
})()

/**
 * Resolution-scaled slice & step budget:
 *  - Desktop / half-res (`scale >= 0.4`): 2 slices x 4 steps x 2 sides = 16 taps/px (~130+ effective with temporal).
 *  - Mobile High / quarter-res (`scale < 0.4`): 2 slices x 3 steps x 2 sides = 12 taps/px at 1/16th pixel count.
 */
export function giStepConfigForScale(resolutionScale: number): { slices: number; steps: number } {
  const s = Number.isFinite(resolutionScale) ? resolutionScale : 0.5
  return s < 0.4 ? { slices: 2, steps: 3 } : { slices: 2, steps: 4 }
}

/** CPU twin of the Karis-style HDR firefly soft clamp applied during radiance latch. */
export function compressRadianceCpu(rgb: readonly [number, number, number]): [number, number, number] {
  const r = Number.isFinite(rgb[0]) ? Math.max(0, rgb[0]) : 0
  const g = Number.isFinite(rgb[1]) ? Math.max(0, rgb[1]) : 0
  const b = Number.isFinite(rgb[2]) ? Math.max(0, rgb[2]) : 0
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b
  if (lum <= RADIANCE_KNEE_START) return [r, g, b]
  const excess = lum - RADIANCE_KNEE_START
  const span = RADIANCE_KNEE_MAX - RADIANCE_KNEE_START
  const targetLum = RADIANCE_KNEE_START + (excess * span) / (excess + span)
  const scale = targetLum / Math.max(lum, 1e-6)
  return [r * scale, g * scale, b * scale]
}

/** CPU twin of relative-depth disocclusion weight (`1` = match, `0` = disoccluded). */
export function disocclusionWeightCpu(prevLinearZ: number, expectedLinearZ: number): number {
  if (!Number.isFinite(prevLinearZ) || !Number.isFinite(expectedLinearZ) || prevLinearZ <= 0 || expectedLinearZ <= 0) return 0
  const relErr = Math.abs(prevLinearZ - expectedLinearZ) / Math.max(expectedLinearZ, 0.4)
  if (relErr <= 0.03) return 1
  if (relErr >= 0.14) return 0
  const t = (0.14 - relErr) / (0.14 - 0.03)
  return t * t * (3 - 2 * t)
}

/** CPU twin of motion-adaptive temporal history weight and variance clamp gamma. */
export function temporalBlendWeightCpu(motionPixels: number, disocclusionWeight: number): { histWeight: number; gamma: number } {
  const m = Number.isFinite(motionPixels) ? Math.max(0, Math.min(1, motionPixels / 12)) : 1
  const d = Number.isFinite(disocclusionWeight) ? Math.max(0, Math.min(1, disocclusionWeight)) : 0
  return {
    histWeight: (0.88 + (0.42 - 0.88) * m) * d,
    gamma: 1.5 + (0.75 - 1.5) * m,
  }
}

function makeHalfTarget(name: string): RenderTarget {
  const rt = new RenderTarget(1, 1, {
    depthBuffer: false,
    type: HalfFloatType,
    format: RGBAFormat,
    minFilter: LinearFilter,
    magFilter: LinearFilter,
    wrapS: ClampToEdgeWrapping,
    wrapT: ClampToEdgeWrapping,
    generateMipmaps: false,
  })
  rt.texture.name = name
  return rt
}

export class TemporalSSGINode extends Node {
  static get type(): string { return 'TemporalSSGINode' }

  resolutionScale: number
  useTemporalFiltering = true
  covered: () => boolean

  /** Live uniforms matching PostChain's GI/AO control surface. */
  readonly radius = uniform(6)
  readonly giIntensity = uniform(1)
  readonly aoIntensity = uniform(1)
  readonly thickness = uniform(1.35)

  /** Owned RenderTargets (discovered automatically by PostChain's `ownedTargets` for `park()`). */
  private readonly _traceTarget: RenderTarget
  private readonly _historyTargets: [RenderTarget, RenderTarget]
  private readonly _radianceTargets: [RenderTarget, RenderTarget]
  private readonly _velocityTargets: [RenderTarget, RenderTarget] | null

  /** Materials use `DEFERRED_MAT_KEYS` + `SSGI*` names so CoveredPipelines warms them asynchronously. */
  private readonly _material = new NodeMaterial()
  private readonly _resolveMaterial = new NodeMaterial()
  private readonly _compositeMaterial = new NodeMaterial()
  private readonly _velLatchMaterial: NodeMaterial | null

  private readonly _textureNode: N
  private readonly _traceTexNode: N
  private readonly _historyTexNode: N
  private readonly _prevRadianceTexNode: N
  private readonly _prevVelocityTexNode: N
  private readonly _sceneColorTexNode: N
  private readonly _sceneVelTexNode: N | null

  private readonly _near: N
  private readonly _far: N
  private readonly _projMatrix = uniform(new Matrix4())
  private readonly _projInv = uniform(new Matrix4())
  private readonly _viewUp = uniform(new Vector3(0, 1, 0))
  private readonly _traceSize = uniform(new Vector2(1, 1))
  private readonly _invTraceSize = uniform(new Vector2(1, 1))
  private readonly _invSceneSize = uniform(new Vector2(1 / 1280, 1 / 720))
  private readonly _halfProjScale = uniform(1)
  private readonly _temporalRotation = uniform(0)
  private readonly _temporalOffset = uniform(0)
  private readonly _hasRadiance = uniform(0)
  private readonly _hasHistory = uniform(0)
  private readonly _useTemporal = uniform(1)

  private _histRead = 0
  private _radRead = 0
  private _validHistory = false
  private _validRadiance = false
  private _warmed = false
  private _warmedCapture = false
  private _frameTick = 0
  private _built?: { renderer: unknown; reversed: boolean; steps: number }

  constructor(
    private readonly depthNode: N,
    private readonly normalNode: N,
    private readonly camera: Camera,
    private readonly cameraNodes: TemporalSSGICameraNodes,
    sceneColorTexture: Texture,
    sceneVelocityTexture: Texture | null = null,
    resolutionScale = 0.5,
    covered: () => boolean = () => false,
  ) {
    super('vec4')
    this.updateBeforeType = NodeUpdateType.FRAME
    this.resolutionScale = Math.max(0.25, Math.min(1, resolutionScale))
    this.covered = covered

    this._near = reference('near', 'float', camera)
    this._far = reference('far', 'float', camera)

    this._traceTarget = makeHalfTarget('SSGI.trace')
    this._historyTargets = [makeHalfTarget('SSGI.historyA'), makeHalfTarget('SSGI.historyB')]
    this._radianceTargets = [makeHalfTarget('SSGI.radianceA'), makeHalfTarget('SSGI.radianceB')]
    this._velocityTargets = sceneVelocityTexture
      ? [makeHalfTarget('SSGI.velA'), makeHalfTarget('SSGI.velB')]
      : null

    this._material.name = 'SSGI.trace'
    this._resolveMaterial.name = 'SSGI.resolve'
    this._compositeMaterial.name = 'SSGI.radiance'
    this._velLatchMaterial = sceneVelocityTexture ? new NodeMaterial() : null
    if (this._velLatchMaterial) this._velLatchMaterial.name = 'SSGI.velLatch'

    this._traceTexNode = texture(this._traceTarget.texture)
    this._historyTexNode = texture(this._historyTargets[0].texture)
    this._prevRadianceTexNode = texture(this._radianceTargets[0].texture)
    this._prevVelocityTexNode = texture(this._velocityTargets ? this._velocityTargets[0].texture : DUMMY_BLACK_TEX)
    this._sceneColorTexNode = texture(sceneColorTexture)
    this._sceneVelTexNode = sceneVelocityTexture ? texture(sceneVelocityTexture) : null

    this._textureNode = passTexture(this as never, this._historyTargets[1].texture)
  }

  getTextureNode(): N { return this._textureNode }

  resetHistory(): void {
    this._validHistory = false
    this._validRadiance = false
    this._hasHistory.value = 0
    this._hasRadiance.value = 0
  }

  shouldDraw(): boolean {
    if (!this._warmed || this.covered()) return true
    return this.giIntensity.value > 0.001 || this.aoIntensity.value > 0.001
  }

  setSize(width: number, height: number): void {
    const w = Math.max(1, Math.floor(width * this.resolutionScale))
    const h = Math.max(1, Math.floor(height * this.resolutionScale))
    const targets: RenderTarget[] = [
      this._traceTarget,
      this._historyTargets[0],
      this._historyTargets[1],
      this._radianceTargets[0],
      this._radianceTargets[1],
    ]
    if (this._velocityTargets) targets.push(this._velocityTargets[0], this._velocityTargets[1])
    let resized = false
    for (let i = 0; i < targets.length; i++) {
      if (targets[i].width !== w || targets[i].height !== h) {
        targets[i].setSize(w, h)
        resized = true
      }
    }
    this._traceSize.value.set(w, h)
    this._invTraceSize.value.set(1 / w, 1 / h)
    this._invSceneSize.value.set(1 / Math.max(1, width), 1 / Math.max(1, height))
    if (resized) this.resetHistory()
  }

  override updateBefore(frame: N): undefined {
    if (!this.shouldDraw()) return undefined
    const renderer = frame?.renderer as WebGPURenderer | null
    if (!renderer) return undefined
    this._warmed = true

    const out = renderer.getDrawingBufferSize(_size)
    this.setSize(out.width, out.height)

    // Sync camera projection & camera-space up vector for bent-normal sky grounding.
    const cam = this.camera as Camera & {
      projectionMatrix: Matrix4
      projectionMatrixInverse: Matrix4
      matrixWorldInverse: Matrix4
      fov?: number
    }
    ;(this._projMatrix.value as Matrix4).copy(cam.projectionMatrix)
    ;(this._projInv.value as Matrix4).copy(cam.projectionMatrixInverse)
    const fovRad = ((cam.fov ?? 60) * Math.PI) / 180
    this._halfProjScale.value = 0.5 / Math.max(Math.tan(fovRad * 0.5), 1e-3)
    const e = cam.matrixWorldInverse.elements
    this._viewUp.value.set(e[4], e[5], e[6]).normalize()

    const tick = this._frameTick++
    const temporalActive = this.useTemporalFiltering && !this.covered()
    this._useTemporal.value = temporalActive ? 1 : 0
    if (temporalActive) {
      this._temporalRotation.value = TEMPORAL_ROTATIONS[tick % TEMPORAL_ROTATIONS.length] / 360
      this._temporalOffset.value = SPATIAL_OFFSETS[tick % SPATIAL_OFFSETS.length]
    } else {
      this._temporalRotation.value = 0
      this._temporalOffset.value = 0.5
    }

    const histReadTarget = this._historyTargets[this._histRead]
    const histWriteTarget = this._historyTargets[1 - this._histRead]
    const radReadTarget = this._radianceTargets[this._radRead]
    this._prevRadianceTexNode.value = radReadTarget.texture
    if (this._velocityTargets) {
      this._prevVelocityTexNode.value = this._velocityTargets[this._radRead].texture
    }
    this._historyTexNode.value = histReadTarget.texture
    this._hasRadiance.value = this._validRadiance ? 1 : 0
    this._hasHistory.value = this._validHistory && temporalActive ? 1 : 0

    _rendererState = RendererUtils.resetRendererState(renderer, _rendererState as never)
    try {
      // Pass 1: Single-pass Bent-Normal GTAO + Reprojected 1-Bounce SSGI + Jimenez Multi-Bounce.
      renderer.setClearColor(0x000000, 1)
      renderer.setRenderTarget(this._traceTarget)
      _quad.material = this._material
      _quad.name = 'SSGI Trace'
      _quad.render(renderer)

      // Pass 2: Joint 9-tap bilateral spatial filter + variance-clamped temporal accumulation.
      renderer.setRenderTarget(histWriteTarget)
      _quad.material = this._resolveMaterial
      _quad.name = 'SSGI Resolve'
      _quad.render(renderer)
      renderer.setRenderTarget(null)

      this._textureNode.value = histWriteTarget.texture as Texture
      this._histRead = 1 - this._histRead
      this._validHistory = true
    } finally {
      _quad.material = _idleMaterial
      RendererUtils.restoreRendererState(renderer, _rendererState as never)
    }
    return undefined
  }

  /**
   * Latch the completed frame's HDR `scenePass` color + linear depth (and `CurvedVelocity` when present)
   * into the opposite ping-pong slot so the NEXT frame's SSGI trace reads a completely disjoint texture
   * with zero WebGPU read/write hazards. Called strictly AFTER `scenePass` finishes rendering.
   */
  captureSceneRadiance(frame: N): void {
    const renderer = frame?.renderer as WebGPURenderer | null
    if (!renderer || !this._built) return
    if (this._warmedCapture && !this.covered() && this.giIntensity.value <= 0.001 && this.aoIntensity.value <= 0.001) {
      return
    }
    this._warmedCapture = true

    const out = renderer.getDrawingBufferSize(_size)
    this.setSize(out.width, out.height)

    const writeRadIndex = 1 - this._radRead
    const writeRadTarget = this._radianceTargets[writeRadIndex]

    _rendererState = RendererUtils.resetRendererState(renderer, _rendererState as never)
    try {
      renderer.setRenderTarget(writeRadTarget)
      _quad.material = this._compositeMaterial
      _quad.name = 'SSGI Radiance Latch'
      _quad.render(renderer)

      if (this._velocityTargets && this._velLatchMaterial) {
        renderer.setRenderTarget(this._velocityTargets[writeRadIndex])
        _quad.material = this._velLatchMaterial
        _quad.name = 'SSGI Velocity Latch'
        _quad.render(renderer)
      }
      renderer.setRenderTarget(null)

      this._radRead = writeRadIndex
      this._validRadiance = true
    } finally {
      _quad.material = _idleMaterial
      RendererUtils.restoreRendererState(renderer, _rendererState as never)
    }
  }

  override setup(builder: NodeBuilder): N {
    // Establish strict topological order: prePass (depth + normals) -> TemporalSSGINode -> scenePass.
    // Never call build() on scenePass here; _sceneColorTexNode wraps the raw Texture to avoid cycles.
    this.depthNode.build(builder)
    this.normalNode.build(builder)
    prepareQuadContext(builder)

    const renderer = builder.renderer as N
    const reversed = renderer.reversedDepthBuffer === true
    const { slices, steps } = giStepConfigForScale(this.resolutionScale)
    if (this._built && this._built.renderer === renderer && this._built.reversed === reversed && this._built.steps === steps) {
      return this._textureNode
    }
    this._built = { renderer, reversed, steps }

    const sampleDepth = (at: N): N => projectionDepth(this.depthNode.sample(at).level(float(0)).r, this._near, this._far)
    const sampleNormalRaw = (at: N): N => this.normalNode.sample(at).level(float(0)).rgb

    // --- Pass 1: Single-Pass Bent-Normal GTAO + 1-Bounce Reprojected SSGI + Jimenez Multi-Bounce ---
    this._material.fragmentNode = Fn(() => {
      const p = uv().toVar()
      const out = vec4(0, 0, 0, 1).toVar()
      const centerRawD = sampleDepth(p).toVar()
      If(isBackgroundDepth(centerRawD).not(), () => {
        const rawN = sampleNormalRaw(p).toVar()
        const nLenSq = dot(rawN, rawN).toVar()
        If(nLenSq.greaterThan(1e-4), () => {
          const viewNormal = rawN.mul(inverseSqrt(nLenSq)).toVar()
          const viewPos = getViewPosition(p, centerRawD, this._projInv).toVar()
          const linearZ = max(viewPos.z.negate(), float(0.05)).toVar()
          const viewDir = viewPos.negate().mul(inverseSqrt(max(dot(viewPos, viewPos), float(1e-6)))).toVar()
          const clipPos = this._projMatrix.mul(vec4(viewPos, 1.0)).toVar()

          // Cap screen-space footprint to 22% of screen height for cache locality on close-up hulls
          // while preserving full world-space reach at medium range.
          const maxWorldRadius = linearZ.mul(0.22).div(max(this._halfProjScale, float(0.2))).toVar()
          const effRadius = min(this.radius, maxWorldRadius).toVar()
          const invRadius = float(1).div(max(effRadius, float(0.05))).toVar()
          const distThickness = this.thickness.mul(max(float(1), linearZ.mul(0.05))).toVar()

          // Frame-varying R2/IGN spatio-temporal dither (never locks onto glass in motion, #667).
          const coord = screenCoordinate.add(this.cameraNodes.ditherOffset).toVar()
          const ignDir = interleavedGradientNoise(coord).toVar()
          const ignStep = interleavedGradientNoise(coord.yx.add(vec2(19.0, 47.0))).toVar()
          const baseAngle = ignDir.add(this._temporalRotation).mul(Math.PI / slices).toVar()
          const stepJitter = fract(ignStep.add(this._temporalOffset)).toVar()

          const aoAccum = float(0).toVar()
          const giAccum = vec3(0).toVar()
          const bentAccum = vec3(0).toVar()
          const giEnabled = this._hasRadiance.greaterThan(0.5).and(this.giIntensity.greaterThan(0.001)).toVar()
          const invSteps = float(1 / steps)

          Loop({ start: int(0), end: int(slices), type: 'int', condition: '<' }, ({ i }) => {
            const phi = baseAngle.add(float(i).mul(Math.PI / slices)).toVar()
            const sampleDir = vec3(cos(phi), sin(phi), float(0)).toVar()
            const clipDirRadius = this._projMatrix.mul(vec4(sampleDir, 0.0)).mul(effRadius).toVar()

            const sliceBitangentRaw = cross(sampleDir, viewDir).toVar()
            const sliceBitangent = sliceBitangentRaw.mul(inverseSqrt(max(dot(sliceBitangentRaw, sliceBitangentRaw), float(1e-6)))).toVar()
            const sliceTangent = cross(sliceBitangent, viewDir).toVar()

            // Project normal onto slice plane (Activision GTAO Section 3.2).
            const projNRaw = viewNormal.sub(sliceBitangent.mul(dot(viewNormal, sliceBitangent))).toVar()
            const projNLenSq = dot(projNRaw, projNRaw).toVar()
            const projNLen = sqrt(max(projNLenSq, float(1e-6))).toVar()
            const projN = projNRaw.div(projNLen).toVar()

            const nSin = dot(projN, sliceTangent).toVar()
            const nCos = clamp(dot(projN, viewDir), float(-0.9999), float(0.9999)).toVar()
            const signNSin = select(nSin.greaterThanEqual(0), float(1), float(-1))
            const angleN = signNSin.mul(acos(nCos)).toVar()

            const tangentToNormal = cross(projN, sliceBitangent).toVar()
            const cosHorizon = clamp(dot(viewDir, tangentToNormal), float(-1), float(1)).toVar()
            const cosHorizons = vec2(cosHorizon, cosHorizon.negate()).toVar()

            Loop({ start: int(0), end: int(steps), type: 'int', name: 'j', condition: '<' } as never, ({ j }: { j: N }) => {
              // Quadratic near-field step spacing concentrates taps under wheels, overhangs & flora.
              const t = float(j).add(0.3).add(stepJitter.mul(0.7)).mul(invSteps).toVar()
              const clipOffset = clipDirRadius.mul(t.mul(t)).toVar()

              for (let side = 0; side < 2; side++) {
                const sampleClip = side === 0 ? clipPos.add(clipOffset) : clipPos.sub(clipOffset)
                const sUv = getScreenPositionFromClip(sampleClip).toVar()
                const inBounds = sUv.x.greaterThan(0.002).and(sUv.x.lessThan(0.998))
                  .and(sUv.y.greaterThan(0.002)).and(sUv.y.lessThan(0.998))
                If(inBounds, () => {
                  const sRawD = sampleDepth(sUv).toVar()
                  If(isBackgroundDepth(sRawD).not(), () => {
                    const sViewPos = getViewPosition(sUv, sRawD, this._projInv).toVar()
                    const delta = sViewPos.sub(viewPos).toVar()
                    const distSq = dot(delta, delta).toVar()
                    If(distSq.greaterThan(1e-4), () => {
                      const invDist = inverseSqrt(distSq).toVar()
                      const dist = distSq.mul(invDist).toVar()
                      const distFrac = min(dist.mul(invRadius), float(1)).toVar()
                      const falloff = float(1).sub(distFrac.mul(distFrac)).toVar()
                      const thickWeight = float(1).sub(smoothstep(distThickness.mul(0.5), distThickness.mul(1.6), abs(delta.z))).toVar()
                      const effW = falloff.mul(thickWeight).toVar()
                      If(effW.greaterThan(0.01), () => {
                        const horizonVec = delta.mul(invDist).toVar()
                        const sH = clamp(dot(viewDir, horizonVec), float(-1), float(1)).toVar()
                        const curH = (side === 0 ? cosHorizons.x : cosHorizons.y).toVar()
                        const nextH = mix(curH, max(curH, sH), effW).toVar()
                        const deltaH = max(nextH.sub(curH), float(0)).toVar()

                        // Accumulate 1-bounce colored SSGI from previous frame's HDR radiance whenever
                        // this sample is visible above the prior horizon.
                        If(giEnabled.and(deltaH.greaterThan(0.004)), () => {
                          const nDotL = max(dot(viewNormal, horizonVec), float(0)).toVar()
                          If(nDotL.greaterThan(0.01), () => {
                            const sPrevClip = this.cameraNodes.prevClipFromView.mul(vec4(sViewPos, 1.0)).toVar()
                            If(sPrevClip.w.greaterThan(0.02), () => {
                              const sPrevUv = getScreenPositionFromClip(sPrevClip).toVar()
                              const prevInBounds = sPrevUv.x.greaterThan(0.002).and(sPrevUv.x.lessThan(0.998))
                                .and(sPrevUv.y.greaterThan(0.002)).and(sPrevUv.y.lessThan(0.998))
                              If(prevInBounds, () => {
                                const radSample = this._prevRadianceTexNode.sample(sPrevUv).level(float(0)).toVar()
                                const expectedZ = sPrevClip.w
                                const zTol = max(float(0.5), expectedZ.mul(0.16))
                                If(abs(radSample.a.sub(expectedZ)).lessThan(zTol), () => {
                                  const sRawN = sampleNormalRaw(sUv).toVar()
                                  const sN = sRawN.mul(inverseSqrt(max(dot(sRawN, sRawN), float(1e-6)))).toVar()
                                  const senderDot = dot(sN, horizonVec.negate()).toVar()
                                  // Strong Lambertian front-face bounce + subtle 12% wrap for thin glowing flora/lights.
                                  const senderW = max(senderDot, float(0)).add(max(senderDot.negate(), float(0)).mul(0.12))
                                  giAccum.addAssign(radSample.rgb.mul(deltaH.mul(nDotL).mul(senderW).mul(falloff)))
                                })
                              })
                            })
                          })
                        })

                        if (side === 0) cosHorizons.x.assign(nextH)
                        else cosHorizons.y.assign(nextH)
                      })
                    })
                  })
                })
              }
            })

            // Exact closed-form GTAO integral (Eq. 7) clamped to the surface hemisphere [angleN - PI/2, angleN + PI/2].
            const hPosRaw = acos(clamp(cosHorizons.y, float(-0.9999), float(0.9999)))
            const hNegRaw = acos(clamp(cosHorizons.x, float(-0.9999), float(0.9999))).negate()
            const halfPi = float(Math.PI * 0.5)
            const hPos = angleN.add(clamp(hPosRaw.sub(angleN), halfPi.negate(), halfPi)).toVar()
            const hNeg = angleN.add(clamp(hNegRaw.sub(angleN), halfPi.negate(), halfPi)).toVar()

            const termPos = cos(hPos.mul(2).sub(angleN)).negate().add(nCos).add(hPos.mul(2).mul(nSin))
            const termNeg = cos(hNeg.mul(2).sub(angleN)).negate().add(nCos).add(hNeg.mul(2).mul(nSin))
            const sliceAo = max(termPos.add(termNeg).mul(0.25), float(0)).mul(projNLen).toVar()
            aoAccum.addAssign(sliceAo)

            // Bent-normal accumulation along the average unoccluded slice direction (Jimenez 2016 Eq. 10).
            const bentAngle = hPos.add(hNeg).mul(0.5).toVar()
            const sliceBent = viewDir.mul(cos(bentAngle)).add(sliceTangent.mul(sin(bentAngle)))
            bentAccum.addAssign(sliceBent.mul(max(sliceAo, float(0.04))))
          })

          // Combine isotropic GTAO with bent-normal directional sky grounding.
          const rawAo = clamp(aoAccum.mul(1 / slices), float(0), float(1)).toVar()
          const bentLenSq = dot(bentAccum, bentAccum).toVar()
          const bentDir = select(
            bentLenSq.greaterThan(1e-5),
            bentAccum.mul(inverseSqrt(max(bentLenSq, float(1e-6)))),
            viewNormal,
          ).toVar()
          const blendedBent = mix(viewNormal, bentDir, float(0.75)).toVar()
          const bentNorm = blendedBent.mul(inverseSqrt(max(dot(blendedBent, blendedBent), float(1e-6)))).toVar()
          const skyMod = float(bentNormalSkyFactor(bentNorm, viewNormal, this._viewUp, linearZ))
          const bentAo = clamp(rawAo.mul(skyMod), float(0), float(1)).toVar()
          const finalAo = mix(
            float(1),
            pow(max(bentAo, float(1e-4)), max(this.aoIntensity, float(0.001))),
            clamp(this.aoIntensity, float(0), float(1)),
          ).toVar()

          // Scale 1-bounce SSGI to physical irradiance units and add Jimenez multi-bounce crevice tinting.
          const gi = giAccum.mul((Math.PI * 1.65) / slices).mul(this.giIntensity).toVar()
          If(giEnabled.and(finalAo.lessThan(0.995)), () => {
            const centerPrevClip = this.cameraNodes.prevClipFromView.mul(vec4(viewPos, 1.0)).toVar()
            If(centerPrevClip.w.greaterThan(0.02), () => {
              const cPrevUv = getScreenPositionFromClip(centerPrevClip).toVar()
              const cIn = cPrevUv.x.greaterThan(0.002).and(cPrevUv.x.lessThan(0.998))
                .and(cPrevUv.y.greaterThan(0.002)).and(cPrevUv.y.lessThan(0.998))
              If(cIn, () => {
                const localRad = this._prevRadianceTexNode.sample(cPrevUv).level(float(0)).toVar()
                const expectedZ = centerPrevClip.w
                If(abs(localRad.a.sub(expectedZ)).lessThan(max(float(0.5), expectedZ.mul(0.15))), () => {
                  const localLum = max(dot(localRad.rgb, vec3(0.2126, 0.7152, 0.0722)), float(1e-4)).toVar()
                  const chroma = clamp(localRad.rgb.div(max(localLum, float(0.12))), vec3(0.08), vec3(0.92))
                  const rho = clamp(chroma.mul(min(localLum.mul(0.65), float(0.85))), vec3(0.04), vec3(0.85))
                  const mbAo = jimenezMultiBounceAo(finalAo, rho)
                  const mbBoost = max(mbAo.sub(vec3(finalAo)), vec3(0))
                  const cappedLocal = min(localRad.rgb, vec3(2.5))
                  gi.addAssign(mbBoost.mul(cappedLocal).mul(min(this.giIntensity, float(1.5)).mul(0.45)))
                })
              })
            })
          })

          // Energy-conserving luminance ceiling prevents multi-frame feedback runaway.
          const giLum = dot(gi, vec3(0.2126, 0.7152, 0.0722)).toVar()
          If(giLum.greaterThan(MAX_GI_LUMINANCE), () => {
            gi.mulAssign(float(MAX_GI_LUMINANCE).div(giLum))
          })

          out.assign(vec4(max(gi, vec3(0)), clamp(finalAo, float(0), float(1))))
        })
      })
      return out
    })()
    this._material.needsUpdate = true

    // --- Pass 2: Joint 9-Tap Bilateral Spatial Filter + Variance-Clamped Temporal Accumulation ---
    const hasVelocityLatch = this._velocityTargets !== null
    this._resolveMaterial.fragmentNode = Fn(() => {
      const p = uv().toVar()
      const out = vec4(0, 0, 0, 1).toVar()
      const centerRawD = sampleDepth(p).toVar()
      If(isBackgroundDepth(centerRawD).not(), () => {
        const centerZ = perspectiveDepthToViewZ(centerRawD, this._near, this._far).negate().toVar()
        const rawCenterN = sampleNormalRaw(p).toVar()
        const centerLenSq = dot(rawCenterN, rawCenterN).toVar()
        const hasNormal = centerLenSq.greaterThan(1e-4).toVar()
        const centerN = rawCenterN.mul(inverseSqrt(max(centerLenSq, float(1e-6)))).toVar()

        const stats = bilateralGiAoNeighborhood(
          this._traceTexNode,
          this.depthNode,
          this.normalNode,
          p,
          centerZ,
          centerN,
          hasNormal,
          this._near,
          this._far,
          this._invTraceSize,
        )
        out.assign(stats.spatial)

        If(this._hasHistory.greaterThan(0.5), () => {
          const viewPos = getViewPosition(p, centerRawD, this._projInv).toVar()
          const prevClip = this.cameraNodes.prevClipFromView.mul(vec4(viewPos, 1.0)).toVar()
          If(prevClip.w.greaterThan(0.02), () => {
            const camPrevUv = getScreenPositionFromClip(prevClip).toVar()
            const prevUv = vec2(camPrevUv).toVar()
            const expectedZ = float(prevClip.w).toVar()
            const reject = float(0).toVar()
            const extraMotion = float(0).toVar()

            const inCam = prevUv.x.greaterThan(0.002).and(prevUv.x.lessThan(0.998))
              .and(prevUv.y.greaterThan(0.002)).and(prevUv.y.lessThan(0.998))
            If(inCam, () => {
              if (hasVelocityLatch) {
                // Refine reprojection with CurvedVelocity for moving vehicles/jets.
                // Reject procedural meshes (REJECT_HISTORY_VELOCITY) and wild stale motion jumps from
                // newly unhidden/culled objects (#1231) unless depth at objUv strictly matches expectedZ.
                const velRaw = this._prevVelocityTexNode.sample(camPrevUv).level(float(0)).xy.toVar()
                const maxVel = max(abs(velRaw.x), abs(velRaw.y)).toVar()
                const isRejectedVel = maxVel.greaterThanEqual(min(float(1.2), float(REJECT_HISTORY_VELOCITY * 0.5)))
                If(isRejectedVel, () => {
                  reject.assign(1)
                }).Else(() => {
                  const velUv = velRaw.mul(vec2(0.5, -0.5)).toVar()
                  const camVelUv = p.sub(camPrevUv).toVar()
                  const velDiffPx = length(velUv.sub(camVelUv).mul(this._traceSize)).toVar()
                  If(velDiffPx.greaterThan(1.25), () => {
                    const objUv = p.sub(velUv).toVar()
                    const objIn = objUv.x.greaterThan(0.002).and(objUv.x.lessThan(0.998))
                      .and(objUv.y.greaterThan(0.002)).and(objUv.y.lessThan(0.998))
                    const matchedObj = float(0).toVar()
                    If(objIn, () => {
                      const objZ = this._prevRadianceTexNode.sample(objUv).level(float(0)).a
                      const objTol = max(float(0.35), expectedZ.mul(0.10))
                      If(abs(objZ.sub(expectedZ)).lessThan(objTol), () => {
                        prevUv.assign(objUv)
                        matchedObj.assign(1)
                      })
                    })
                    If(matchedObj.lessThan(0.5), () => {
                      reject.assign(1)
                    })
                    extraMotion.assign(clamp(velDiffPx.mul(0.08), float(0), float(1)))
                  })
                })
              }

              If(reject.lessThan(0.5), () => {
                const prevZ = this._prevRadianceTexNode.sample(prevUv).level(float(0)).a.toVar()
                const relErr = abs(prevZ.sub(expectedZ)).div(max(expectedZ, float(0.4))).toVar()
                const depthOk = smoothstep(float(0.14), float(0.03), relErr).toVar()
                If(depthOk.greaterThan(0.01), () => {
                  const hist = this._historyTexNode.sample(prevUv).level(float(0)).toVar()
                  const variance = max(stats.secondMoment.sub(stats.mean.mul(stats.mean)), vec4(0)).toVar()
                  const sigma = sqrt(variance).toVar()
                  const motionPx = length(p.sub(prevUv).mul(this._traceSize)).toVar()
                  const motion = max(clamp(motionPx.mul(1 / 12), float(0), float(1)), extraMotion).toVar()
                  const gamma = mix(float(1.5), float(0.75), motion).toVar()
                  const lo = max(stats.mean.sub(sigma.mul(gamma)), stats.nbMin).toVar()
                  const hi = min(stats.mean.add(sigma.mul(gamma)), stats.nbMax).toVar()
                  const clampedHist = clamp(hist, lo, hi).toVar()
                  const histWeight = mix(float(0.88), float(0.42), motion).mul(depthOk)
                  const blended = vec4(mix(vec4(stats.spatial), clampedHist, histWeight)).toVar()
                  out.assign(vec4(max(blended.rgb, vec3(0)), clamp(blended.a, float(0), float(1))))
                })
              })
            })
          })
        })
      })
      return out
    })()
    this._resolveMaterial.needsUpdate = true

    // --- Pass 3 (post-scenePass): 4-Tap Prefiltered HDR Radiance + Linear Depth Latch ---
    this._compositeMaterial.fragmentNode = Fn(() => {
      const p = uv().toVar()
      const half = this._invSceneSize.mul(0.5).toVar()
      const c00 = max(this._sceneColorTexNode.sample(clamp(p.add(vec2(half.x.negate(), half.y.negate())), vec2(0.001), vec2(0.999))).level(float(0)).rgb, vec3(0))
      const c10 = max(this._sceneColorTexNode.sample(clamp(p.add(vec2(half.x, half.y.negate())), vec2(0.001), vec2(0.999))).level(float(0)).rgb, vec3(0))
      const c01 = max(this._sceneColorTexNode.sample(clamp(p.add(vec2(half.x.negate(), half.y)), vec2(0.001), vec2(0.999))).level(float(0)).rgb, vec3(0))
      const c11 = max(this._sceneColorTexNode.sample(clamp(p.add(vec2(half.x, half.y)), vec2(0.001), vec2(0.999))).level(float(0)).rgb, vec3(0))
      const avg = c00.add(c10).add(c01).add(c11).mul(0.25).toVar()

      // Karis-style soft firefly knee so solar discs/glints never cause SSGI sparkles.
      const lum = dot(avg, vec3(0.2126, 0.7152, 0.0722)).toVar()
      const rad = vec3(avg).toVar()
      If(lum.greaterThan(RADIANCE_KNEE_START), () => {
        const excess = lum.sub(RADIANCE_KNEE_START)
        const span = float(RADIANCE_KNEE_MAX - RADIANCE_KNEE_START)
        const targetLum = float(RADIANCE_KNEE_START).add(excess.mul(span).div(excess.add(span)))
        rad.mulAssign(targetLum.div(max(lum, float(1e-5))))
      })

      const rawD = sampleDepth(p).toVar()
      const linearZ = select(
        isBackgroundDepth(rawD),
        float(32000),
        clamp(perspectiveDepthToViewZ(rawD, this._near, this._far).negate(), float(0.05), float(32000)),
      )
      return vec4(rad, linearZ)
    })()
    this._compositeMaterial.needsUpdate = true

    if (this._velLatchMaterial && this._sceneVelTexNode) {
      this._velLatchMaterial.fragmentNode = Fn(() => {
        const vel = this._sceneVelTexNode.sample(uv()).level(float(0)).xy
        return vec4(vel, float(0), float(1))
      })()
      this._velLatchMaterial.needsUpdate = true
    }

    return this._textureNode
  }

  override dispose(): void {
    this._built = undefined
    super.dispose()
    deferTextureDispose(this._traceTarget)
    deferTextureDispose(this._historyTargets[0])
    deferTextureDispose(this._historyTargets[1])
    deferTextureDispose(this._radianceTargets[0])
    deferTextureDispose(this._radianceTargets[1])
    if (this._velocityTargets) {
      deferTextureDispose(this._velocityTargets[0])
      deferTextureDispose(this._velocityTargets[1])
    }
    this._material.dispose()
    this._resolveMaterial.dispose()
    this._compositeMaterial.dispose()
    this._velLatchMaterial?.dispose()
  }
}

export function temporalSSGI(
  depthNode: N,
  normalNode: N,
  camera: Camera,
  cameraNodes: TemporalSSGICameraNodes,
  sceneColorTexture: Texture,
  sceneVelocityTexture: Texture | null = null,
  resolutionScale = 0.5,
  covered: () => boolean = () => false,
): TemporalSSGINode {
  return new TemporalSSGINode(
    depthNode,
    normalNode,
    camera,
    cameraNodes,
    sceneColorTexture,
    sceneVelocityTexture,
    resolutionScale,
    covered,
  )
}
