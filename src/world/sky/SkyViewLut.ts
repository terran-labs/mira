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
 *
 * With sky.shadeTable (issue 954, shadeTable.ts) the same table over the same directions also carries the shade
 * mountains and clouds cast through the air, in one of two ways (SkyTableKind). Those two depend on where the
 * camera stands and on the shade itself, so they are drawn again as either changes. A drive changes them on most
 * frames, so what only follows the drive is drawn a band a frame (SHADE_TABLE_BANDS), and a jump whole, at once.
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
import { deferTextureDispose } from '../../core/textureLifecycle'
import { atmoMarchNode, atmoShade, atmoU, getAtmoLutVersion, getAtmoShadeMaps, shadeTableU, type AtmoRayVars, type AtmoTableShade } from './atmoNodes'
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
export const SKY_VIEW_STATE_FLOATS = 43

/**
 * What the table holds:
 *  - `sky`        the graded sky (sky.viewLut), the shipped table
 *  - `shadedSky`  the graded sky with the mountains' and clouds' shade in its air: `sky`'s place at the levels that
 *                 draw the sky from it, so their pixels read nothing more
 *  - `shade`      only the share of the sunlight in the air that shade leaves, per channel, 1 for all of it, for the
 *                 levels whose pixels march their own light
 */
export type SkyTableKind = 'sky' | 'shadedSky' | 'shade'
/**
 * Steps a shaded table's ray takes. The first level above the table takes 8 on both profiles (sky.atmoRaySteps:
 * desktop High, phone Cinematic), so the shade on the two sides of the step is worked out alike.
 */
export const SHADE_TABLE_STEPS = 8
/** The camera moves this far, metres, before a shaded table is drawn again. The shade's own edge is 36 m wide or more (atmoNodes SHAFT_SOFT). */
export const SHADE_TABLE_MOVE = 0.5
/**
 * Bands a shaded table is redrawn in while it only follows the drive, one band a frame, so that no frame of a drive
 * pays for more than this share of it at any speed or frame rate. Each band is drawn from its own frame's state and in
 * place, so the oldest is three frames behind: 1.5 m at 30 m/s and 60 frames a second, on an edge 36 m wide.
 */
export const SHADE_TABLE_BANDS = 4
/** A camera this far, metres, from where the bands began has cut, not driven: a whole soft edge. The table is drawn whole. */
export const SHADE_TABLE_CUT = 36
/**
 * What the sky's own state may change by inside one round of bands and still be a drive: metres of height (or 2% of it), which moves
 * the horizon the rows are laid out from, and the turn of the sun or a neighbouring world, as a length. Driving east or west turns the
 * sun 0.003 a metre on a 2 km world, so this is 10 m of it. The shade's own sweeps are up to 16 m or a third of a degree behind anyway.
 */
const SKY_CLIMB = 2, SKY_TURN = 0.032
const SKY_HEIGHTS = [2, 6], SKY_TURNS = [14, 15, 16, 40, 41, 42]
/** Those that follow from the height and the sun, so are held by the limits on those two: brightness, tints, grading, dust, the sun's path and the glow at night. */
const SKY_FOLLOWS = [4, 18, 19, 20, 21, 22, 23, 24, 27, 28, 29, 33, 34, 35, 36, 37, 38, 39]
const SHADE_STATE_FLOATS = 17, SHADE_CAM_X = 2, SHADE_CAM_Z = 3
/** The glide between two sweeps, the sky's floor (it follows the sun) and the spread of day and night (it follows the height): a drift however far they go. */
const SHADE_BLEND = 11, SHADE_FLOOR = 9, SHADE_FOLLOWS = [SHADE_BLEND, SHADE_FLOOR, 16]
/** Those that glide with the sun or the weather, the change in them that is worth a redraw (under half a grey level), and the most that is still a glide. */
const SHADE_GLIDES = [0, 6, SHADE_FLOOR, 10], SHADE_GLIDE_LEAST = 0.002, SHADE_GLIDE_MOST = 0.02
/** Those that change with a sweep: its ceilings and the map's version. It is shown at the start of a glide, so the shade itself does not jump. */
const SHADE_SWEPT = [4, 5, 13]

/** What the shade itself is worked out from, beside the sky's own state. */
function captureShadeState(out: Float64Array, strength: number): void {
  // By night there is no shade to move, so driving on costs the table nothing.
  if (!(strength > 0)) { out.fill(0); return }
  const { shade, weather } = getAtmoShadeMaps()
  out[0] = strength
  out[1] = atmoShade.invSize
  out[SHADE_CAM_X] = atmoShade.camX
  out[SHADE_CAM_Z] = atmoShade.camZ
  out[4] = atmoShade.top
  out[5] = atmoShade.landTop
  out[6] = atmoShade.cloud
  out[7] = atmoShade.cloudHeight
  out[8] = atmoShade.weatherInvSize
  out[9] = atmoShade.skyFloor
  out[10] = atmoShade.cloudMost
  out[11] = atmoShade.blend
  // A map is redrawn in place (its version) or swapped for another (its id).
  out[12] = shade.id
  out[13] = shade.version
  out[14] = weather.id
  out[15] = weather.version
  out[16] = terminatorLive.lightSpread
}

/** How the shade has changed since `prev`: not to speak of, by a drift the table may follow in bands, or by a jump. */
function shadeChange(s: Float64Array, prev: Float64Array): 'none' | 'drift' | 'jump' {
  let change: 'none' | 'drift' = 'none'
  for (let i = 0; i < SHADE_STATE_FLOATS; i++) {
    if (s[i] === prev[i]) continue
    const diff = Math.abs(s[i] - prev[i])
    if (i === SHADE_CAM_X || i === SHADE_CAM_Z) {
      if (diff < SHADE_TABLE_MOVE) continue
      if (!(diff < SHADE_TABLE_CUT)) return 'jump'
    } else if (SHADE_GLIDES.includes(i)) {
      if (diff <= SHADE_GLIDE_LEAST) continue
      if (!(diff <= SHADE_GLIDE_MOST || SHADE_FOLLOWS.includes(i))) return 'jump'
    } else if (!SHADE_FOLLOWS.includes(i) && !(SHADE_SWEPT.includes(i) && s[SHADE_BLEND] < 1)) return 'jump'
    change = 'drift'
  }
  return change
}

/** Snapshot the live sky inputs that affect the 192x108 Sky-View LUT into `out` (length SKY_VIEW_STATE_FLOATS). */
export function captureSkyViewState(
  out: Float64Array,
  sd: { x: number; y: number; z: number },
  mieG: number,
  gt: { x: number; y: number; z: number },
  dt: { x: number; y: number; z: number },
): void {
  const gradeH = terminatorLive.on > 0 ? terminatorLive.skyGradeHeight : sd.y
  const d = atmoLive.dust
  out[0] = atmoLive.radius
  out[1] = atmoLive.height
  out[2] = atmoLive.altitude
  out[3] = atmoLive.steps
  out[4] = atmoLive.sunScale * atmoLive.glow
  out[5] = atmoLive.planetAir
  out[6] = atmoLive.groundRadius
  out[7] = atmoLive.local
  out[8] = atmoLive.tauR[0]
  out[9] = atmoLive.tauR[1]
  out[10] = atmoLive.tauR[2]
  out[11] = atmoLive.tauM[0]
  out[12] = atmoLive.tauM[1]
  out[13] = atmoLive.tauM[2]
  out[14] = sd.x
  out[15] = sd.y
  out[16] = sd.z
  out[17] = mieG
  out[18] = gt.x
  out[19] = gt.y
  out[20] = gt.z
  out[21] = dt.x
  out[22] = dt.y
  out[23] = dt.z
  out[24] = gradeH
  out[25] = getAtmoLutVersion()
  out[26] = d.on
  out[27] = d.on > 0 ? d.broad[0] + d.forward[0] + d.ext[0] : 0
  out[28] = d.on > 0 ? d.broad[1] + d.forward[1] + d.ext[1] : 0
  out[29] = d.on > 0 ? d.broad[2] + d.forward[2] + d.ext[2] : 0
  out[30] = d.on > 0 ? d.broadG : 0
  out[31] = d.on > 0 ? d.forwardG : 0
  out[32] = atmoLive.sunPath
  out[33] = atmoLive.sunPathPin
  out[34] = atmoLive.nightGlow[0]
  out[35] = atmoLive.nightGlow[1]
  out[36] = atmoLive.nightGlow[2]
  out[37] = atmoLive.planetshine[0]
  out[38] = atmoLive.planetshine[1]
  out[39] = atmoLive.planetshine[2]
  const psOn = out[37] + out[38] + out[39] > 0
  out[40] = psOn ? atmoLive.planetshineDir[0] : 0
  out[41] = psOn ? atmoLive.planetshineDir[1] : 0
  out[42] = psOn ? atmoLive.planetshineDir[2] : 0
}

/** True when `s` is within sub-texel tolerance of `prev` so the cached Sky-View LUT can be reused. */
export function skyViewStateMatches(s: Float64Array, prev: Float64Array): boolean {
  for (let i = 0; i < SKY_VIEW_STATE_FLOATS; i++) {
    if (s[i] === prev[i]) continue
    const diff = Math.abs(s[i] - prev[i])
    // Sub-texel continuous driving drift: 0.5 m (or 0.5%) altitude change is <0.07% of atmosphere height,
    // 0.002 sun/planetshine-dir change is ~0.11 deg (1/16th of a 192-wide azimuth texel), and 0.15% scale/tint
    // delta is below display perception. Immediate re-render still fires on slider drags, time jumps, or climbs.
    if ((i === 2 || i === 6) && diff <= Math.max(0.5, Math.abs(prev[i]) * 0.005)) continue
    if (i === 4 && diff <= Math.max(1e-4, Math.abs(prev[4]) * 0.0015)) continue
    if ((i === 14 || i === 15 || i === 16 || i === 24 || (i >= 40 && i <= 42)) && diff <= 0.002) continue
    if (i >= 18 && i <= 23 && diff <= 0.0015) continue
    return false
  }
  return true
}

/** Whether the sky has changed since `prev` only as a drive changes it, so a shaded table may follow it in bands. */
function skyDrifted(s: Float64Array, prev: Float64Array): boolean {
  for (let i = 0; i < SKY_VIEW_STATE_FLOATS; i++) {
    if (s[i] === prev[i] || SKY_FOLLOWS.includes(i)) continue
    const most = SKY_HEIGHTS.includes(i) ? Math.max(SKY_CLIMB, Math.abs(prev[i]) * 0.02) : SKY_TURNS.includes(i) ? SKY_TURN : 0
    if (!(Math.abs(s[i] - prev[i]) <= most)) return false
  }
  return true
}

let _rendererState: unknown

export interface SkyViewLutInputs {
  readonly sunDirection: N
  readonly mieDirectionalG: N
  readonly mieParams: N
  readonly glowTint: N
  readonly duskTint: N
  readonly sunTerms: N
  readonly gradePlanetarySky: (ray: AtmoRayVars, grade: N, glowTint: N, duskTint: N, viewDir?: N) => N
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
  private readonly lastState = new Float64Array(SKY_VIEW_STATE_FLOATS)
  private readonly curState = new Float64Array(SKY_VIEW_STATE_FLOATS)
  private readonly lastShade = new Float64Array(SHADE_STATE_FLOATS)
  private readonly curShade = new Float64Array(SHADE_STATE_FLOATS)
  private valid = false
  private discovered = false
  private disposed = false
  /** The next band to draw. Above 0, a round of them is under way. */
  private band = 0
  /** `rows`: rows of the table drawn, over all its draws. A whole draw is SKY_VIEW_LUT_HEIGHT of them. */
  readonly stats = { renders: 0, skips: 0, rows: 0 }

  constructor(inputs: SkyViewLutInputs, readonly kind: SkyTableKind = 'sky') {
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
      // The share is worked out at full strength: the shade is in proportion to its strength, so the dome mixes it in.
      const kept = kind === 'shade' ? vec3(1.0).toVar() as N : undefined
      const table: AtmoTableShade | undefined = kind === 'sky' ? undefined : { strength: kept ? float(1.0) : shadeTableU, steps: SHADE_TABLE_STEPS, kept }
      atmoMarchNode(direction, sunDir, gU, ray, cosTheta, mieParams, kind !== 'sky', table)
      if (kept) return vec4(kept, 1.0)
      const graded = inputs.gradePlanetarySky(ray, sunTerms.x, glowTint, duskTint, direction)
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

  /** The table has been drawn, so what it holds may be read. */
  get ready(): boolean { return this.valid }

  invalidate(): void {
    this.valid = false
  }

  /** Discover the LUT pipeline inside CoveredPipelines without marking valid so confirmation renders real pixels (#151). */
  discover(renderer: WebGPURenderer): void {
    if (this.disposed || this.valid || this.discovered || atmoLive.on < 0.5) return
    const prevMrt = renderer.getMRT()
    _rendererState = RendererUtils.resetRendererState(renderer, _rendererState as never)
    try {
      if (prevMrt) renderer.setMRT(null)
      renderer.autoClear = false
      renderer.setRenderTarget(this.target)
      this.quad.render(renderer)
      renderer.setRenderTarget(null)
      this.discovered = true
    } finally {
      if (prevMrt) renderer.setMRT(prevMrt)
      RendererUtils.restoreRendererState(renderer, _rendererState as never)
    }
  }

  /**
   * Re-render the 192x108 LUT only when atmosphere, sun, or camera altitude changed (and, for a shaded table, the shade or
   * the camera's place). A shaded table that has only drifted is drawn a band a frame; the shipped one is always drawn whole.
   */
  update(renderer: WebGPURenderer): void {
    if (this.disposed || atmoLive.on < 0.5) return

    const s = this.curState
    captureSkyViewState(s, this.inputs.sunDirection.value, this.inputs.mieDirectionalG.value, this.inputs.glowTint.value, this.inputs.duskTint.value)
    for (let i = 0; i < SKY_VIEW_STATE_FLOATS; i++) {
      if (!Number.isFinite(s[i])) {
        this.stats.skips++
        return
      }
    }

    const shaded = this.kind !== 'sky'
    if (shaded) {
      captureShadeState(this.curShade, this.kind === 'shade' ? 1 : atmoShade.table)
      if (!this.curShade.every(Number.isFinite)) {
        this.stats.skips++
        return
      }
    }

    let whole = true
    if (this.valid) {
      const change = shaded ? shadeChange(this.curShade, this.lastShade) : 'none'
      // A round once begun is finished, so no band is left behind when the camera stops.
      if (this.band === 0 && change === 'none' && skyViewStateMatches(s, this.lastState)) {
        this.stats.skips++
        return
      }
      whole = !shaded || change === 'jump' || !skyDrifted(s, this.lastState)
    }
    const band = whole ? 0 : this.band, rows = whole ? SKY_VIEW_LUT_HEIGHT : SKY_VIEW_LUT_HEIGHT / SHADE_TABLE_BANDS

    const prevMrt = renderer.getMRT()
    _rendererState = RendererUtils.resetRendererState(renderer, _rendererState as never)
    try {
      if (prevMrt) renderer.setMRT(null)
      renderer.autoClear = false
      if (!whole) {
        this.target.scissor.set(0, band * rows, SKY_VIEW_LUT_WIDTH, rows)
        this.target.scissorTest = true
      }
      renderer.setRenderTarget(this.target)
      this.quad.render(renderer)
      renderer.setRenderTarget(null)
      // The state a round is measured from is that of its first band, the oldest in the table.
      if (band === 0) {
        this.lastState.set(s)
        if (shaded) this.lastShade.set(this.curShade)
      }
      this.band = whole ? 0 : (band + 1) % SHADE_TABLE_BANDS
      this.valid = true
      this.stats.renders++
      this.stats.rows += rows
    } finally {
      this.target.scissorTest = false
      if (prevMrt) renderer.setMRT(prevMrt)
      RendererUtils.restoreRendererState(renderer, _rendererState as never)
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    deferTextureDispose(this.target)
    this.material.dispose()
    this.quad.dispose()
  }
}
