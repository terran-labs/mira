/**
 * Ground Truth Visibility Bitmask Ambient Occlusion (GT-VBAO) post-processing node (#1656).
 *
 * Zero-dependency TSL port of the core cosine-weighted visibility-bitmask AO math from:
 *   - norio/three-gtvbao v0.4.0 (MIT License, Copyright (c) 2026 norio,
 *     https://github.com/norio/three-gtvbao; notice in public/brand/licenses/three-gtvbao.txt)
 *   - GT-VBAO horizon CDF remaps and view-vector slice frame by Mirko Salm (TinyTexel),
 *     https://www.shadertoy.com/view/XXGSDd (dual CC0 1.0 / MIT License)
 *
 * Designed as a drop-in opt-in probe (`?ao=gtvbao`) alongside `PreparedGTAONode`:
 *   - Same half-resolution `prePass` depth + view-normal inputs and `BilateralAONode` /
 *     `builtinAOContext` downstream wiring (zero lit scene shader recompiles).
 *   - Same `#667` suppression when `scale <= 0.001` (lava/deep-water `submergedAoFactor`).
 *   - Uses Three r188 `projectionDepth`, `isBackgroundDepth`, and `getViewPosition` for full
 *     WebGPU (reversed-Z and standard-Z) and WebGL 2 parity with zero deprecation warnings.
 *   - Purely procedural IGN + R2 spatial/temporal jitter (zero noise textures shipped or bound).
 */
import {
  LinearFilter, Node, NodeMaterial, NodeUpdateType, QuadMesh, RedFormat, RenderTarget,
  RendererUtils, UnsignedByteType, Vector2, type Camera, type NodeBuilder,
} from 'three/webgpu'
import {
  Break, Fn, If, Loop, PI, abs, acos, clamp, context, cos, countOneBits, cross, dot, float,
  floor, fract, getViewPosition, int, interleavedGradientNoise, inverseSqrt, isBackgroundDepth,
  ivec2, max, min, normalize, passTexture, pow, projectionDepth, rand, reference, screenCoordinate,
  sign, sin, sqrt, textureSize, uint, uniform, uv, vec2, vec3, vec4,
} from 'three/tsl'
import { deferTextureDispose } from '../../core/textureLifecycle'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

type SharedContext = Record<string, unknown>

// From Activision GTAO / three-gtvbao temporal schedules.
const TEMPORAL_ROTATIONS = [60, 300, 180, 240, 120, 0]
const SPATIAL_OFFSETS = [0, 0.5, 0.25, 0.75]

// Balanced preset defaults from norio/three-gtvbao v0.4.0: 2 perspective-correct slices x
// 2 directions x 6 steps = 24 depth taps/pixel with early-out when all 32 sectors are occluded.
export const GTVBAO_SLICE_COUNT = 2
export const GTVBAO_STEP_COUNT = 6
export const GTVBAO_DEFAULT_THICKNESS = 0.12
export const GTVBAO_DEFAULT_MAX_THICKNESS = 1.0

const _idleMaterial = /*@__PURE__*/ new NodeMaterial()
const _quadMesh = /*@__PURE__*/ new QuadMesh(_idleMaterial)
const _size = /*@__PURE__*/ new Vector2()
let _rendererState: N

// Strip scene-mesh setup fields before building the fullscreen AO quad (matches PreparedGTAONode).
function quadContext(builder: NodeBuilder): SharedContext {
  const shared = (builder as NodeBuilder & { getSharedContext(): SharedContext }).getSharedContext()
  delete shared.setupNormal
  delete shared.setupPositionView
  delete shared.setupModelViewProjection
  delete shared.position
  delete shared.clipSpace
  return shared
}

/**
 * Pure math helper mirroring Mirko Salm's cosine-weighted slice-relative CDF remap
 * (`SliceRelCDF_Cos`) for unit verification of monotonicity and hemisphere bounds.
 */
export function gtvbaoCosineHorizonCdf(horizonCos: number, normalAngle: number, directionIsRight: boolean): number {
  const cosN = Math.cos(normalAngle)
  const sinN = Math.sin(normalAngle)
  const d = directionIsRight ? 1 : -1
  const n0 = directionIsRight ? 1 : 3
  const n1 = directionIsRight ? 1 : -1
  const n2 = directionIsRight ? 0 : 4
  const h = Math.max(Math.max(-1, Math.min(1, horizonCos)), sinN * d)
  const sinTheta = Math.sqrt(Math.max(0, 1 - h * h))
  const theta = Math.acos(Math.max(-1, Math.min(1, h)))
  const cosTwoPsiPlusN = (2 * h * h - 1) * cosN - 2 * d * h * sinTheta * sinN
  const invNorm = 0.25 / Math.max(cosN + normalAngle * sinN, 1e-4)
  const t0 = cosN * n0 + cosTwoPsiPlusN * n1 + (2 * n1 * d * theta + (n2 + 2 * n1) * normalAngle - Math.PI) * sinN
  return Math.max(0, Math.min(1, t0 * invNorm))
}

/**
 * Fast polynomial `acos(x) / PI` for a vec2 pair of horizon cosines (MIT, norio/three-gtvbao).
 */
const fastAcosNorm = /*@__PURE__*/ Fn(([value]: [N]) => {
  const a: N = abs(value)
  const outVal: N = a.mul(float(-0.156583 / Math.PI)).add(0.5).mul(sqrt(max(a.oneMinus(), float(0)))).toVar()
  const x = value.x.greaterThanEqual(0).select(outVal.x, outVal.x.oneMinus())
  const y = value.y.greaterThanEqual(0).select(outVal.y, outVal.y.oneMinus())
  return vec2(x, y)
})

/**
 * Orthonormal frame around the view vector (`V.z > 0` for every pixel of a perspective camera),
 * projecting uniform slice angles in view-vector space onto the image plane (Mirko Salm GT-VBAO).
 */
function createViewVectorFrame(viewDir: N) {
  const a = float(1).div(viewDir.z.add(1)).toConst()
  const b = viewDir.x.negate().mul(viewDir.y).mul(a).toConst()
  return {
    tangent: vec3(viewDir.x.mul(viewDir.x).mul(a).oneMinus(), b, viewDir.x.negate()).toConst(),
    bitangent: vec3(b, viewDir.y.mul(viewDir.y).mul(a).oneMinus(), viewDir.y.negate()).toConst(),
  }
}

function projectSliceDirection(frame: { tangent: N; bitangent: N }, viewDir: N, direction: N): N {
  const frameDirection = frame.tangent.mul(direction.x).add(frame.bitangent.mul(direction.y)).toConst()
  const screenDirection = frameDirection.xy.mul(viewDir.z).sub(viewDir.xy.mul(frameDirection.z))
  return vec3(normalize(screenDirection), 0).toConst()
}

function createCosineHorizonRemap(normalAngle: N, cosN: N, sinN: N) {
  const invNormalization = float(0.25).div(max(cosN.add(normalAngle.mul(sinN)), float(1e-4))).toConst()
  return (horizonCos: N, directionIsRight: boolean): N => {
    const d = directionIsRight ? 1 : -1
    const [n0, n1, n2] = directionIsRight ? [1, 1, 0] : [3, -1, 4]
    const h = max(horizonCos, sinN.mul(d)).toConst()
    const sinTheta = sqrt(max(h.mul(h).oneMinus(), float(0)))
    const theta = (fastAcosNorm(h) as N).mul(PI)
    const cosTwoPsiPlusN = h.mul(h).mul(2).sub(1).mul(cosN).sub(h.mul(sinTheta).mul(2 * d).mul(sinN))
    const t0 = cosN.mul(n0)
      .add(cosTwoPsiPlusN.mul(n1))
      .add(theta.mul(2 * n1 * d).add(normalAngle.mul(n2 + 2 * n1)).sub(PI).mul(sinN))
    return clamp(t0.mul(invNormalization), 0, 1)
  }
}

function buildGtvbaoFragment(
  depthNode: N,
  normalNode: N,
  cameraProjectionMatrixInverse: N,
  cameraNear: N,
  cameraFar: N,
  resolution: N,
  halfProjScale: N,
  radius: N,
  scale: N,
  thickness: N,
  maxThickness: N,
  temporalDirection: N,
  temporalOffset: N,
  sharedContext: SharedContext,
): N {
  const MAX_RAY = uint(32)
  const SLICE_COUNT = GTVBAO_SLICE_COUNT
  const STEP_COUNT = GTVBAO_STEP_COUNT
  const invStepSpan = float(1 / Math.max(1, STEP_COUNT - 1))

  // Branch-free 32-sector bitmask: WGSL masks shift counts mod 32, so guard width === 0.
  const angleBitMask = (start: N, width: N): N => width.greaterThan(uint(0)).select(
    uint(0xFFFFFFFF).shiftRight(MAX_RAY.sub(width)).shiftLeft(start),
    uint(0),
  )

  const aoPass = Fn(() => {
    const uvNode = uv()
    const depthResolution = vec2(textureSize(depthNode, 0)).toConst()
    const depthTexelSize = vec2(1).div(depthResolution).toConst()
    const maxDepthCoord = depthResolution.sub(vec2(1)).toConst()
    const surfaceTexel = ivec2(clamp(floor(uvNode.mul(depthResolution)), vec2(0), maxDepthCoord)).toConst()
    const surfaceUv = vec2(surfaceTexel).add(0.5).mul(depthTexelSize).toConst()

    const loadProjDepth = (texel: N): N => projectionDepth(depthNode.load(texel).r, cameraNear, cameraFar)
    const centerDepth = loadProjDepth(surfaceTexel).toConst()

    // Background keeps the target's white clear; guard inside `If` because WGSL discard only demotes.
    isBackgroundDepth(centerDepth).discard()

    const outputColor = vec4(1).toVar()
    If(isBackgroundDepth(centerDepth).not(), () => {
      const viewPosition = getViewPosition(surfaceUv, centerDepth, cameraProjectionMatrixInverse).toConst()
      const normalRes = vec2(textureSize(normalNode, 0)).toConst()
      const maxNormalCoord = normalRes.sub(vec2(1)).toConst()
      const normalTexel = ivec2(clamp(floor(surfaceUv.mul(normalRes)), vec2(0), maxNormalCoord))
      const rawNormal = normalNode.load(normalTexel).rgb
      const normalLenSq = dot(rawNormal, rawNormal)
      const viewNormal = rawNormal.mul(inverseSqrt(max(normalLenSq, float(1e-6)))).toConst()

      const viewDir = viewPosition.negate().mul(inverseSqrt(max(dot(viewPosition, viewPosition), float(1e-6)))).toConst()
      const aoTexelSize = vec2(1).div(max(resolution, vec2(1))).toConst()

      // Linear depth-scaled finite thickness eliminates dark halos around thin wheels, struts, and foliage.
      const centerThickness = clamp(thickness.mul(viewPosition.z.negate()), float(0.001), maxThickness).toConst()

      const noiseDirection = interleavedGradientNoise(screenCoordinate)
      const spatialNoise = float(0.25).mul(float(
        int(floor(screenCoordinate.y)).sub(int(floor(screenCoordinate.x))).bitAnd(int(3)),
      ))
      const initialRayStep = fract(
        spatialNoise.add(temporalOffset).add(rand(uvNode.add(vec2(temporalDirection.mul(0.02))).mul(2).sub(1))),
      ).toConst()

      const sliceFrame = createViewVectorFrame(viewDir)
      const angle0 = noiseDirection.add(temporalDirection).mul(Math.PI / SLICE_COUNT).toConst()
      const baseDir = vec2(cos(angle0), sin(angle0)).toConst()
      const sliceDirs: [N, N] = [
        projectSliceDirection(sliceFrame, viewDir, baseDir),
        projectSliceDirection(sliceFrame, viewDir, vec2(baseDir.y.negate(), baseDir.x)),
      ]

      // World-space radius projected into AO texels (capped below by stepCount for near-field detail).
      const stepRadiusBase = max(
        radius.mul(halfProjScale).div(max(viewPosition.z.negate(), float(0.05))),
        float(STEP_COUNT),
      )
      const stepRadius = stepRadiusBase.div(float(STEP_COUNT + 1))
      const radiusVS = float(Math.max(1, STEP_COUNT - 1)).mul(stepRadius).toConst()

      const occlusion = float(0).toVar()
      const sliceWeightSum = float(0).toVar()

      for (const sliceDir of sliceDirs) {
        const slideDirTexelSize = sliceDir.xy.mul(aoTexelSize).toConst()
        const planeNormal = normalize(cross(sliceDir, viewDir)).toConst()
        const tangent = cross(viewDir, planeNormal).toConst()
        const nDotPn = dot(viewNormal, planeNormal)
        const projectedNormal = viewNormal.sub(planeNormal.mul(nDotPn)).toConst()
        const projectedNormalLength = projectedNormal.length().toConst()

        // Tangent-plane slide keeps off-line texel centers from producing false horizons on tilted slopes.
        const slide = planeNormal.sub(viewNormal.mul(nDotPn))
          .div(max(projectedNormalLength.mul(projectedNormalLength), float(1 / 16))).toConst()
        const projectedNormalNormalized = projectedNormal.div(max(projectedNormalLength, float(1e-4))).toConst()
        const cosN = clamp(dot(projectedNormalNormalized, viewDir), -1, 1).toConst()
        const degenerate = projectedNormalLength.lessThan(1e-4)
        const normalSign = sign(dot(projectedNormal, tangent)).negate()
        const normalAngle = degenerate.select(float(0), normalSign.mul(acos(cosN))).toConst()
        const sinN = degenerate.select(float(0), normalSign.mul(sqrt(max(cosN.mul(cosN).oneMinus(), float(0))))).toConst()
        const remapCosN = degenerate.select(float(1), cosN).toConst()
        const remapHorizon = createCosineHorizonRemap(normalAngle, remapCosN, sinN)

        const quantizeDither = interleavedGradientNoise(
          screenCoordinate.add(normalAngle).add(temporalOffset.mul(17)).add(temporalDirection.mul(23)),
        ).toConst()

        const occludedBitfield = uint(0).toVar()

        for (const directionIsRight of [true, false]) {
          const uvDirection = directionIsRight ? vec2(1, -1) : vec2(-1, 1)
          Loop({ start: uint(0), end: uint(STEP_COUNT), type: 'uint', condition: '<' }, ({ i }) => {
            const offsetBase = float(i).add(initialRayStep).mul(invStepSpan).toConst()
            const offset = offsetBase.mul(offsetBase).mul(radiusVS).toConst()
            const uvOffset = slideDirTexelSize.mul(max(offset, float(i).add(1))).toConst()
            const stepUv: N = surfaceUv.add(uvOffset.mul(uvDirection)).toConst()
            If(
              stepUv.x.lessThanEqual(0)
                .or(stepUv.y.lessThanEqual(0))
                .or(stepUv.x.greaterThanEqual(1))
                .or(stepUv.y.greaterThanEqual(1)),
              () => { Break() },
            )
            const sampleTexel = ivec2(clamp(floor(stepUv.mul(depthResolution)), vec2(0), maxDepthCoord)).toConst()
            const sampleDepth = loadProjDepth(sampleTexel).toConst()
            If(isBackgroundDepth(sampleDepth).not(), () => {
              const sampleCenterUv = vec2(sampleTexel).add(0.5).mul(depthTexelSize)
              const sampleViewPosition = getViewPosition(sampleCenterUv, sampleDepth, cameraProjectionMatrixInverse).toConst()
              const sampleOffset = sampleViewPosition.sub(viewPosition)
              const pixelToSampleVector = sampleOffset.sub(slide.mul(dot(sampleOffset, planeNormal))).toConst()
              const projectedDistance = dot(pixelToSampleVector, viewDir).toConst()
              const pixelToSampleLengthSq = dot(pixelToSampleVector, pixelToSampleVector).toConst()
              const invDist = inverseSqrt(max(pixelToSampleLengthSq, float(1e-8))).toConst()
              const dist = pixelToSampleLengthSq.mul(invDist).toConst()
              const sampleThickness = min(centerThickness, dist.mul(0.8)).toConst()
              const frontHorizon = projectedDistance.mul(invDist)
              const backHorizon = projectedDistance.sub(sampleThickness).mul(inverseSqrt(max(
                pixelToSampleLengthSq
                  .sub(sampleThickness.mul(projectedDistance).mul(2))
                  .add(sampleThickness.mul(sampleThickness)),
                float(1e-8),
              )))
              const remapped = remapHorizon(clamp(vec2(frontHorizon, backHorizon), -1, 1), directionIsRight).toConst()
              const ordered = directionIsRight ? remapped.yx : remapped.xy
              const minH = min(ordered.x, ordered.y).toConst()
              const maxH = max(ordered.x, ordered.y).toConst()
              const startBit = uint(clamp(floor(minH.mul(float(MAX_RAY)).add(quantizeDither)), 0, float(MAX_RAY))).toConst()
              const endBit = uint(clamp(floor(maxH.mul(float(MAX_RAY)).add(quantizeDither)), 0, float(MAX_RAY))).toConst()
              occludedBitfield.assign(occludedBitfield.bitOr(angleBitMask(startBit, endBit.sub(startBit))))
            })
            If(occludedBitfield.equal(uint(0xFFFFFFFF)), () => { Break() })
          })
        }

        const sliceOcclusion = float(countOneBits(occludedBitfield) as N).div(float(MAX_RAY))
        const sliceWeight = projectedNormalLength.mul(remapCosN.add(normalAngle.mul(sinN))).toConst()
        occlusion.addAssign(sliceOcclusion.mul(sliceWeight))
        sliceWeightSum.addAssign(sliceWeight)
      }

      const occlusionRatio = clamp(occlusion.div(max(sliceWeightSum, float(1e-4))), 0, 1).toConst()
      // Scale zero stays neutral even at full occlusion (avoid GLSL undefined pow(0, 0)).
      const ao = scale.lessThanEqual(0.001).select(
        float(1),
        pow(max(occlusionRatio.oneMinus(), float(1e-5)), scale),
      ).clamp()
      outputColor.assign(vec4(vec3(ao), float(1)))
    })
    return outputColor
  })

  return aoPass().context(sharedContext)
}

/**
 * Drop-in GT-VBAO replacement for `PreparedGTAONode` behind `?ao=gtvbao` (#1656).
 *
 * Uses `_material` with name prefix `GTAO` so `CoveredPipelines` recognizes it without
 * modifying `coveredPipelines.ts`, and cleanly disposes its render target + material.
 */
export class PreparedGTVBAONode extends Node {
  static get type(): string { return 'PreparedGTVBAONode' }

  resolutionScale = 0.5
  useTemporalFiltering = false
  covered: () => boolean = () => false
  readonly radius = uniform(1.5)
  readonly scale = uniform(1)
  readonly thickness = uniform(GTVBAO_DEFAULT_THICKNESS)
  readonly maxThickness = uniform(GTVBAO_DEFAULT_MAX_THICKNESS)

  private readonly _aoRenderTarget = new RenderTarget(1, 1, {
    depthBuffer: false,
    format: RedFormat,
    type: UnsignedByteType,
    minFilter: LinearFilter,
    magFilter: LinearFilter,
    generateMipmaps: false,
  })
  readonly _material = new NodeMaterial()
  private readonly _textureNode: N
  private readonly _resolution = uniform(new Vector2(1, 1))
  private readonly _halfProjScale = uniform(1)
  private readonly _temporalDirection = uniform(0)
  private readonly _temporalOffset = uniform(0)
  private readonly _cameraProjectionMatrixInverse: N
  private readonly _cameraNear: N
  private readonly _cameraFar: N
  private _prepared?: {
    renderer: NodeBuilder['renderer']
    reversedDepth: boolean
    context: SharedContext
    depth: N
    normal: N
  }
  private _warmed = false
  private _disposed = false

  constructor(
    readonly depthNode: N,
    readonly normalNode: N,
    private readonly _camera: Camera,
  ) {
    super('float')
    this.updateBeforeType = NodeUpdateType.FRAME
    this._aoRenderTarget.texture.name = 'GTVBAO.AO'
    this._material.name = 'GTAO (GT-VBAO)'
    this._textureNode = passTexture(this as never, this._aoRenderTarget.texture)
    this._cameraProjectionMatrixInverse = uniform(_camera.projectionMatrixInverse)
    this._cameraNear = reference('near', 'float', _camera)
    this._cameraFar = reference('far', 'float', _camera)
  }

  getTextureNode(): N { return this._textureNode }

  setSize(width: number, height: number): void {
    const w = Math.max(1, Math.round(this.resolutionScale * width))
    const h = Math.max(1, Math.round(this.resolutionScale * height))
    this._resolution.value.set(w, h)
    this._aoRenderTarget.setSize(w, h)
    const m11 = this._camera.projectionMatrix.elements[5]
    this._halfProjScale.value = Number.isFinite(m11) && m11 > 0 ? h * 0.5 * m11 : h * 0.5
  }

  override updateBefore(frame: N): boolean | undefined {
    if (this._disposed) return undefined
    // Skip raw GT-VBAO pass once warmed when AO is suppressed (e.g., submerged in lava or post.ao 0, #667).
    if (this._warmed && !this.covered() && this.scale.value <= 0.001) return undefined
    this._warmed = true

    const renderer = frame.renderer
    _rendererState = RendererUtils.resetRendererState(renderer, _rendererState)
    try {
      if (this.useTemporalFiltering) {
        const frameId = frame.frameId ?? 0
        this._temporalDirection.value = TEMPORAL_ROTATIONS[frameId % 6] / 360
        this._temporalOffset.value = SPATIAL_OFFSETS[frameId % 4]
      } else {
        this._temporalDirection.value = 0
        this._temporalOffset.value = 0
      }

      const size = renderer.getDrawingBufferSize(_size)
      this.setSize(size.width, size.height)

      _quadMesh.material = this._material
      _quadMesh.name = 'GTAO (GT-VBAO)'
      renderer.setClearColor(0xffffff, 1)
      renderer.setRenderTarget(this._aoRenderTarget)
      _quadMesh.render(renderer)
    } finally {
      _quadMesh.material = _idleMaterial
      RendererUtils.restoreRendererState(renderer, _rendererState)
    }
    return undefined
  }

  override setup(builder: NodeBuilder): N {
    const renderer = builder.renderer
    const shared = quadContext(builder)
    const prior = this._prepared
    if (
      prior
      && prior.renderer === renderer
      && prior.reversedDepth === renderer.reversedDepthBuffer
      && prior.depth === this.depthNode
      && prior.normal === this.normalNode
    ) {
      const keys = Object.keys(shared)
      if (
        keys.length === Object.keys(prior.context).length
        && keys.every(k => Object.hasOwn(prior.context, k) && Object.is(prior.context[k], shared[k]))
      ) {
        return this._textureNode
      }
    }

    this._material.contextNode = context(shared)
    this._material.fragmentNode = buildGtvbaoFragment(
      this.depthNode,
      this.normalNode,
      this._cameraProjectionMatrixInverse,
      this._cameraNear,
      this._cameraFar,
      this._resolution,
      this._halfProjScale,
      this.radius,
      this.scale,
      this.thickness,
      this.maxThickness,
      this._temporalDirection,
      this._temporalOffset,
      shared,
    )
    this._material.needsUpdate = true
    this._prepared = {
      renderer,
      reversedDepth: renderer.reversedDepthBuffer,
      context: shared,
      depth: this.depthNode,
      normal: this.normalNode,
    }
    return this._textureNode
  }

  override dispose(): void {
    if (this._disposed) return
    this._disposed = true
    this._prepared = undefined
    super.dispose()
    deferTextureDispose(this._aoRenderTarget)
    this._material.dispose()
  }
}
