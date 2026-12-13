/**
 * Pre-marched 192x108 non-linear Sky-View LUT (Hillaire 2020, Section 5.3).
 *
 * Precomputes smooth curved-planet Rayleigh/Mie single scattering and low-sun grading once
 * per atmosphere/sun change into a tiny HalfFloat RGBA render target (20,736 texels, ~166 KB).
 * AlienSkyMesh then samples graded HDR sky radiance in O(1) independent of display pixel ratio,
 * while keeping the sun disc, stars, moons, aurora, clouds, and horizon haze at native resolution.
 *
 * Channels:
 *  - rgb: graded linear HDR planetary sky radiance
 *  - a:   Rayleigh air column (ray.column), so air = min(lut.a, 1) * planetAir
 *
 * When sun, atmosphere, and camera altitude are unchanged (parked or panning), update() skips
 * rendering completely (0 GPU draws).
 */
import {
  ClampToEdgeWrapping,
  HalfFloatType,
  LinearFilter,
  NoBlending,
  NodeMaterial,
  QuadMesh,
  RenderTarget,
  RendererUtils,
  RepeatWrapping,
  Vector4,
  type WebGPURenderer,
} from 'three/webgpu'
import {
  Fn,
  If,
  asin,
  atan,
  clamp,
  cos,
  dot,
  float,
  max,
  min,
  renderGroup,
  select,
  sin,
  sqrt,
  texture,
  uniform,
  uv,
  vec2,
  vec3,
  vec4,
} from 'three/tsl'
import { atmoLive } from './planetaryAtmo'
import { atmoMarchNode, atmoU, getAtmoLutVersion, type AtmoRayVars } from './atmoNodes'
import { terminatorLive } from './terminator'
import {
  SKY_VIEW_LUT_ABOVE_MIN_V,
  SKY_VIEW_LUT_BELOW_MAX_V,
  SKY_VIEW_LUT_HALF_SPAN_V,
  SKY_VIEW_LUT_HEIGHT,
  SKY_VIEW_LUT_INV_HALF_SPAN,
  SKY_VIEW_LUT_WIDTH,
  skyViewHorizonParams,
  type SkyViewHorizon,
} from './skyViewLutMath'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

const TWO_PI = Math.PI * 2
const INV_TWO_PI = 1 / TWO_PI
const STATE_FLOATS = 34

let _rendererState: unknown

export interface SkyViewLutInputs {
  readonly sunDirection: N
  readonly mieDirectionalG: N
  readonly mieParams: N
  readonly glowTint: N
  readonly duskTint: N
  readonly sunTerms: N
  readonly gradePlanetarySky: (ray: AtmoRayVars, grade: N, glowTint: N, duskTint: N) => N
}

export class SkyViewLut {
  readonly target: RenderTarget
  readonly textureNode: N
  readonly material: NodeMaterial
  private readonly quad: QuadMesh
  private readonly inputs: SkyViewLutInputs
  private readonly horizonDecodeVec = new Vector4(0, Math.PI * 0.5, Math.PI * 0.5, 0)
  private readonly horizonEncodeVec = new Vector4(0, 2 / Math.PI, 2 / Math.PI, 0)
  private readonly horizonScratch: SkyViewHorizon = { horizonElev: 0, aboveSpan: 1, belowSpan: 1, invAboveSpan: 1, invBelowSpan: 1 }
  private lastHorizonRc = NaN
  private lastHorizonRg = NaN
  private readonly horizonDecodeU: N
  private readonly horizonEncodeU: N
  private readonly lastState = new Float64Array(STATE_FLOATS)
  private readonly curState = new Float64Array(STATE_FLOATS)
  private valid = false
  private disposed = false
  readonly stats = { renders: 0, skips: 0 }

  constructor(inputs: SkyViewLutInputs) {
    this.inputs = inputs
    this.target = new RenderTarget(SKY_VIEW_LUT_WIDTH, SKY_VIEW_LUT_HEIGHT, {
      depthBuffer: false,
      type: HalfFloatType,
      minFilter: LinearFilter,
      magFilter: LinearFilter,
      wrapS: RepeatWrapping,
      wrapT: ClampToEdgeWrapping,
      generateMipmaps: false,
    })
    this.target.texture.name = 'Sky-View LUT'
    this.textureNode = texture(this.target.texture)

    const refreshHorizon = () => {
      const rc = atmoLive.radius + atmoLive.altitude
      const rg = atmoLive.on > 0 && atmoLive.groundRadius > 0 ? atmoLive.groundRadius : atmoLive.radius
      if (rc !== this.lastHorizonRc || rg !== this.lastHorizonRg) {
        this.lastHorizonRc = rc
        this.lastHorizonRg = rg
        const h = skyViewHorizonParams(rc, rg, this.horizonScratch)
        this.horizonDecodeVec.set(h.horizonElev, h.aboveSpan, h.belowSpan, 0)
        this.horizonEncodeVec.set(h.horizonElev, h.invAboveSpan, h.invBelowSpan, 0)
      }
    }
    this.horizonDecodeU = uniform(this.horizonDecodeVec).setGroup(renderGroup).onRenderUpdate(() => {
      refreshHorizon()
      return this.horizonDecodeVec
    })
    this.horizonEncodeU = uniform(this.horizonEncodeVec).setGroup(renderGroup).onRenderUpdate(() => {
      refreshHorizon()
      return this.horizonEncodeVec
    })

    const mat = new NodeMaterial()
    mat.name = 'Sky-View LUT'
    mat.depthTest = false
    mat.depthWrite = false
    mat.blending = NoBlending
    mat.toneMapped = false

    const sunDir = inputs.sunDirection
    const gU = inputs.mieDirectionalG
    const mieParams = inputs.mieParams
    const glowTint = inputs.glowTint
    const duskTint = inputs.duskTint
    const sunTerms = inputs.sunTerms
    const hDec = this.horizonDecodeU

    mat.fragmentNode = Fn(() => {
      const coord = uv()
      const phi = coord.x.sub(0.5).mul(TWO_PI).toVar()
      const v = coord.y
      const horizonElev = hDec.x
      const aboveSpan = hDec.y
      const belowSpan = hDec.z
      const elev = float(0.0).toVar()
      If(v.lessThan(0.5), () => {
        const t = clamp(float(SKY_VIEW_LUT_BELOW_MAX_V).sub(v).mul(SKY_VIEW_LUT_INV_HALF_SPAN), 0.0, 1.0).toVar()
        elev.assign(min(horizonElev.sub(t.mul(t).mul(belowSpan)), horizonElev.sub(1e-5)))
      }).Else(() => {
        const t = clamp(v.sub(SKY_VIEW_LUT_ABOVE_MIN_V).mul(SKY_VIEW_LUT_INV_HALF_SPAN), 0.0, 1.0).toVar()
        elev.assign(max(horizonElev.add(t.mul(t).mul(aboveSpan)), horizonElev.add(1e-5)))
      })
      const cosE = cos(elev).toVar()
      const direction = vec3(cosE.mul(cos(phi)), sin(elev), cosE.mul(sin(phi))).toVar()
      const cosTheta = dot(direction, sunDir).toVar()
      const ray: AtmoRayVars = {
        light: vec3(0.0).toVar(),
        through: vec3(1.0).toVar(),
        column: float(0.0).toVar(),
        ground: float(0.0).toVar(),
      }
      atmoMarchNode(direction, sunDir, gU, ray, cosTheta, mieParams, false)
      const graded = inputs.gradePlanetarySky(ray, sunTerms.x, glowTint, duskTint)
      return vec4(graded, ray.column)
    })()

    this.material = mat
    this.quad = new QuadMesh(mat)
    this.quad.name = 'Sky-View LUT'
  }

  /** Sample the pre-marched Sky-View LUT at a unit view direction and analytical ground flag. */
  sampleNode(direction: N, isGround: N): N {
    const hEnc = this.horizonEncodeU
    const u = atan(direction.z, direction.x).mul(INV_TWO_PI).add(0.5)
    const elev = asin(clamp(direction.y, -1.0, 1.0))
    const horizonElev = hEnc.x
    const frac = select(isGround, horizonElev.sub(elev).mul(hEnc.z), elev.sub(horizonElev).mul(hEnc.y))
    const t = sqrt(clamp(frac, 0.0, 1.0))
    const v: N = select(
      isGround,
      float(SKY_VIEW_LUT_BELOW_MAX_V).sub(t.mul(SKY_VIEW_LUT_HALF_SPAN_V)),
      float(SKY_VIEW_LUT_ABOVE_MIN_V).add(t.mul(SKY_VIEW_LUT_HALF_SPAN_V)),
    )
    return this.textureNode.sample(vec2(u, v)).level(float(0))
  }

  invalidate(): void {
    this.valid = false
  }

  /** Re-render the 192x108 LUT only when atmosphere, sun, or camera altitude changed. */
  update(renderer: WebGPURenderer): void {
    if (this.disposed || atmoLive.on < 0.5) return

    const s = this.curState
    const sd = this.inputs.sunDirection.value
    const gt = this.inputs.glowTint.value
    const dt = this.inputs.duskTint.value
    const gradeH = terminatorLive.on > 0 ? terminatorLive.skyGradeHeight : sd.y
    const d = atmoLive.dust
    s[0] = atmoLive.radius
    s[1] = atmoLive.height
    s[2] = atmoLive.altitude
    s[3] = atmoLive.steps
    s[4] = atmoLive.sunScale * atmoLive.glow
    s[5] = atmoLive.planetAir
    s[6] = atmoLive.groundRadius
    s[7] = atmoLive.local
    s[8] = atmoLive.tauR[0]
    s[9] = atmoLive.tauR[1]
    s[10] = atmoLive.tauR[2]
    s[11] = atmoLive.tauM[0]
    s[12] = atmoLive.tauM[1]
    s[13] = atmoLive.tauM[2]
    s[14] = sd.x
    s[15] = sd.y
    s[16] = sd.z
    s[17] = this.inputs.mieDirectionalG.value
    s[18] = gt.x
    s[19] = gt.y
    s[20] = gt.z
    s[21] = dt.x
    s[22] = dt.y
    s[23] = dt.z
    s[24] = gradeH
    s[25] = getAtmoLutVersion()
    s[26] = d.on
    s[27] = d.on > 0 ? d.broad[0] + d.forward[0] + d.ext[0] : 0
    s[28] = d.on > 0 ? d.broad[1] + d.forward[1] + d.ext[1] : 0
    s[29] = d.on > 0 ? d.broad[2] + d.forward[2] + d.ext[2] : 0
    s[30] = d.on > 0 ? d.broadG : 0
    s[31] = d.on > 0 ? d.forwardG : 0
    s[32] = atmoLive.sunPath
    s[33] = atmoLive.sunPathPin

    if (this.valid) {
      let same = true
      const prev = this.lastState
      for (let i = 0; i < STATE_FLOATS; i++) {
        if (s[i] === prev[i]) continue
        const diff = Math.abs(s[i] - prev[i])
        // Sub-texel continuous driving drift: 0.5 m (or 0.5%) altitude change is <0.07% of atmosphere height,
        // 0.002 sun-dir change is ~0.11 deg (1/16th of a 192-wide azimuth texel), and 0.15% scale/tint delta
        // is below display perception. Immediate re-render still fires on time-of-day jumps or rapid climbs.
        if ((i === 2 || i === 6) && diff <= Math.max(0.5, Math.abs(prev[i]) * 0.005)) continue
        if (i === 4 && diff <= Math.max(1e-4, Math.abs(prev[4]) * 0.0015)) continue
        if ((i === 14 || i === 15 || i === 16 || i === 24) && diff <= 0.002) continue
        if (i >= 18 && i <= 23 && diff <= 0.0015) continue
        same = false
        break
      }
      if (same) {
        this.stats.skips++
        return
      }
    }

    const prevMrt = renderer.getMRT()
    _rendererState = RendererUtils.resetRendererState(renderer, _rendererState as never)
    try {
      if (prevMrt) renderer.setMRT(null)
      renderer.autoClear = false
      renderer.setRenderTarget(this.target)
      this.quad.render(renderer)
      renderer.setRenderTarget(null)
      this.lastState.set(s)
      this.valid = true
      this.stats.renders++
    } finally {
      if (prevMrt) renderer.setMRT(prevMrt)
      RendererUtils.restoreRendererState(renderer, _rendererState as never)
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.target.dispose()
    this.material.dispose()
    this.quad.dispose()
  }
}
