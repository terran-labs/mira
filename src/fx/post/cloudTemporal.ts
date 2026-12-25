import {
  AlwaysDepth, DepthTexture, HalfFloatType, LinearFilter, NoBlending, Node, NodeMaterial, NodeUpdateType,
  QuadMesh, RendererUtils, RenderTarget, Vector2, Vector3, Vector4, WebGPUCoordinateSystem,
} from 'three/webgpu'
import {
  Fn, If, Loop, abs, clamp, dot, float, floor, fract, frameId, getScreenPositionFromClip, getViewPosition,
  inverseSqrt, max, min, mix, outputStruct, passTexture, screenCoordinate,
  select, smoothstep, struct, texture, uniform, uv, vec2, vec3, vec4, wgslFn,
} from 'three/tsl'
import { deferTextureDispose } from '../../core/textureLifecycle'
import { enableF16, useShaderF16 } from '../../core/shaderF16'
import { curveFactor } from '../../world/curve'
import type { CloudInputs } from '../../world/Environment'
import { deckThickness, strataFor } from './cloudLook'
import { rgbToYCoCg, yCoCgToRgb } from './temporalColor'
import { cloudDeckRayLimit } from './cloudOrbit'
import { marchSetting } from './cloudHandover'
import {
  postCloudBase, postCloudBillow, postCloudClamp, postCloudDepth, postCloudFarSmooth,
  postCloudFreshSmooth, postCloudHistoryAcrossResize, postCloudJitterTurn, postCloudSkyHistory,
  postCloudTemporalBlend,
} from './params'

type N = any
type CameraNodes = { projInv: N; prevClipFromView: N; camPos: N; camWorld: N }
type HistoryOptions = { chromaClamp?: boolean; hitReproject?: boolean; checkerboard?: boolean }

/** The march's sub-step phase for pixel (x, y) on frame 0: a 2x2 Bayer cell, {0, 0.25, 0.5, 0.75} (cloudMarchJitter's CPU twin). */
export function cloudJitterPhase(x: number, y: number): number {
  const v = Math.floor(x) * 0.5 + Math.floor(y) * 0.75
  return v - Math.floor(v)
}

export function cloudMarchJitter(): N {
  // Exact 2x2 Bayer stratification ({0, 0.25, 0.5, 0.75}) with a golden-ratio turn each frame (#556,
  // ported from pico/sky-fog-556 d6344b780). Every 3x3 [1,2,1]x[1,2,1] tent neighbourhood below weighs the
  // four phases equally, so no dot pattern is left on a still or a panning frame; interleaved-gradient noise
  // left an ordered diagonal stipple on bright cloud edges at High.
  const cell = floor(screenCoordinate.xy)
  return fract(cell.x.mul(0.5).add(cell.y.mul(0.75)).add(float(frameId.mod(4096)).mul(0.61803398875).mul(jitterTurn)))
}
/** post.cloudJitterTurn: 1 turns the march offset by the golden ratio each frame, 0 holds it. */
const jitterTurn = uniform(1).onRenderUpdate(() => postCloudJitterTurn.value)

// Store linear eye depth in the history depth attachment. Saturation denotes distant sky.
const depthRange = 32000
const invDepthRange = 1 / depthRange

/** Maximum per-pixel history age tracked in histInfo.g (normalized to 0..1). */
export const CLOUD_MAX_HISTORY_AGE = 16
/** Maximum single-frame wind advection displacement (m); larger jumps are treated as teleports/resets. */
const MAX_WIND_STEP_METERS = 60

export function compatibleCloudDepth(previous: N, expected: N): N {
  return abs(previous.sub(expected)).lessThan(max(1, expected.mul(0.025)))
}

/**
 * Issue 709: a pixel that is open sky now keeps its history if it was open sky last frame (its
 * stored depth is the far plane), however far the camera turned. Terrain or a vehicle there last
 * frame (sky just uncovered) is still rejected.
 */
export function sameSkyHistory(previous: N, farPlane: N): N {
  return previous.greaterThan(farPlane.mul(0.98))
}

/** Within this many metres the history is held least; beyond the second, as set. */
export const CLOUD_NEAR_FROM = 20, CLOUD_NEAR_TO = 140
/** The share of the set history weight kept for the nearest cloud, and how far it is smoothed over its neighbours. */
export const CLOUD_NEAR_KEEP = 0.7, CLOUD_NEAR_SMOOTH = 0.75
/** Reference distance for an empty sight line in the surface view. */
export const CLOUD_NO_HIT = 10000
/** The reach of a sight line that starts inside the deck: about as far as cloud lets the eye see. */
export const CLOUD_INSIDE_REACH = 40

/**
 * Signed horizontal world displacement (metres) from a cloud feature's current position to where
 * that exact feature stood on the previous frame (for wind-advected motion vectors).
 *
 * In cloudStrata.ts: placeXZ = horizontal * (tiles / worldSize) + (offset * 1000) * (tiles / cells).
 * Increasing offset by +delta shifts visible cloud features by -delta * 1000 * (worldSize / cells),
 * so previous-frame world position = current + delta * 1000 * (worldSize / cells).
 */
export function cloudWindDeltaMeters(
  prevOffX: number, prevOffY: number, curOffX: number, curOffY: number,
  cells: number, worldSize: number, out: [number, number] = [0, 0],
): [number, number] {
  if (!Number.isFinite(prevOffX) || !Number.isFinite(prevOffY) || !Number.isFinite(curOffX) || !Number.isFinite(curOffY)) {
    out[0] = 0; out[1] = 0
    return out
  }
  const safeCells = Math.max(1, Number.isFinite(cells) ? cells : 1)
  const safeWorld = Math.max(1, Number.isFinite(worldSize) ? worldSize : 2048)
  const scale = 1000 * (safeWorld / safeCells)
  const dx = (curOffX - prevOffX) * scale
  const dz = (curOffY - prevOffY) * scale
  if (!Number.isFinite(dx) || !Number.isFinite(dz) || Math.hypot(dx, dz) > MAX_WIND_STEP_METERS) {
    out[0] = 0; out[1] = 0
    return out
  }
  out[0] = dx
  out[1] = dz
  return out
}

/** Age-ramped temporal history weight: converges cleanly from disocclusion without slow ghosting. */
export function cloudHistoryBlendWeight(baseWeight: number, age: number, nearFactor: number): number {
  const safeAge = Math.max(0, Number.isFinite(age) ? age : 0)
  const safeBase = Math.max(0, Math.min(0.95, Number.isFinite(baseWeight) ? baseWeight : 0))
  const safeNear = Math.max(0, Math.min(1, Number.isFinite(nearFactor) ? nearFactor : 0))
  const ramped = Math.min(safeBase, safeAge / (safeAge + 1))
  return ramped * (1 - safeNear * (1 - CLOUD_NEAR_KEEP))
}

/**
 * Metres along a sight line from a camera at height `camY` to the cloud it shows, for a deck
 * between `base` and `top` on a planet of radius 1 / `invR` (flat at 0). `dirY` is the vertical
 * part of the unit ray. From below: the base. From above: the top. From inside: the shorter of
 * the way out and CLOUD_INSIDE_REACH. A line that never meets the deck: CLOUD_NO_HIT.
 */
export function cloudReprojectDistanceCpu(camY: number, dirY: number, base: number, top: number, invR: number): number {
  const shell = (height: number, far: boolean): number => {
    if (!(invR > 0)) { const t = (height - camY) / dirY; return Number.isFinite(t) && t > 0 ? t : -1 }
    const r = 1 / invR + camY, target = 1 / invR + height
    const b = r * dirY, disc = b * b - (r * r - target * target)
    if (!(disc >= 0)) return -1
    const root = Math.sqrt(disc), t = far ? -b + root : -b - root
    return t > 0 ? t : -1
  }
  if (camY >= base && camY <= top) {
    const out = dirY >= 0 ? shell(top, true) : shell(base, false)
    return out > 0 ? Math.min(out, CLOUD_INSIDE_REACH) : CLOUD_INSIDE_REACH
  }
  const d = camY < base ? (dirY > 0 ? shell(base, true) : -1) : (dirY < 0 ? shell(top, false) : -1)
  return d > 0 ? (invR > 0 && camY > top ? d : Math.min(d, CLOUD_NO_HIT)) : CLOUD_NO_HIT
}

/** cloudReprojectDistanceCpu as nodes. */
export function cloudReprojectDistance(camY: N, dirY: N, base: N, top: N, invR: N): N {
  return Fn(() => {
    const out = float(CLOUD_NO_HIT).toVar()
    const shell = (height: N, far: boolean): N => {
      const t = float(-1).toVar()
      If(invR.greaterThan(0), () => {
        const r = float(1).div(invR).add(camY).toVar(), target = float(1).div(invR).add(height).toVar()
        const b = r.mul(dirY).toVar()
        const disc = b.mul(b).sub(r.mul(r).sub(target.mul(target))).toVar()
        If(disc.greaterThanEqual(0), () => { t.assign(far ? b.negate().add(disc.sqrt()) : b.negate().sub(disc.sqrt())) })
      }).Else(() => {
        If(abs(dirY).greaterThan(1e-5), () => { t.assign(height.sub(camY).div(dirY)) })
      })
      return t
    }
    If(camY.lessThan(base), () => {
      If(dirY.greaterThan(0), () => { const d = shell(base, true).toVar(); If(d.greaterThan(0), () => { out.assign(min(d, CLOUD_NO_HIT)) }) })
    }).ElseIf(camY.greaterThan(top), () => {
      If(dirY.lessThan(0), () => {
        const d = shell(top, false).toVar()
        If(d.greaterThan(0), () => { out.assign(select(invR.greaterThan(0), d, min(d, CLOUD_NO_HIT))) })
      })
    }).Else(() => {
      out.assign(CLOUD_INSIDE_REACH)
      const up = shell(top, true).toVar(), down = shell(base, false).toVar()
      const way = dirY.greaterThanEqual(0).select(up, down).toVar()
      If(way.greaterThan(0), () => { out.assign(min(way, CLOUD_INSIDE_REACH)) })
    })
    return out
  })()
}

export function clipCloudHistory(history: N, mean: N, secondMoment: N, gamma: N = float(1)): N {
  const sigma = max(secondMoment.sub(mean.mul(mean)), 0).sqrt().mul(gamma).toVar()
  return clamp(history, mean.sub(sigma), mean.add(sigma))
}

/** 5-tap fast Catmull-Rom bicubic fetch (Jimenez / Filmic SMAA), clamped non-negative for HDR clouds. */
function sampleCatmullRom(tex: N, at: N, texSize: N, invTexSize: N): N {
  const pos = at.mul(texSize).toVar()
  const tc1 = floor(pos.sub(0.5)).add(0.5).toVar()
  const f = pos.sub(tc1).toVar()
  const f2 = f.mul(f).toVar()
  const f3 = f2.mul(f).toVar()
  const w0 = f2.sub(f.mul(0.5)).sub(f3.mul(0.5)).toVar()
  const w1 = f3.mul(1.5).sub(f2.mul(2.5)).add(1).toVar()
  const w3 = f3.mul(0.5).sub(f2.mul(0.5)).toVar()
  const w2 = float(1).sub(w0).sub(w1).sub(w3).toVar()
  const w12 = w1.add(w2).toVar()
  const offset12 = w2.div(w12.max(1e-4)).toVar()
  const halfPx: N = invTexSize.mul(0.5)
  const maxUv: N = vec2(1).sub(halfPx)
  const tc0: N = clamp(tc1.sub(1).mul(invTexSize) as N, halfPx, maxUv).toVar()
  const tc3: N = clamp(tc1.add(2).mul(invTexSize) as N, halfPx, maxUv).toVar()
  const tc12: N = clamp(tc1.add(offset12).mul(invTexSize) as N, halfPx, maxUv).toVar()
  const s = tex.sample(vec2(tc12.x, tc0.y)).level(0).mul(w12.x.mul(w0.y))
    .add(tex.sample(vec2(tc0.x, tc12.y)).level(0).mul(w0.x.mul(w12.y)))
    .add(tex.sample(vec2(tc12.x, tc12.y)).level(0).mul(w12.x.mul(w12.y)))
    .add(tex.sample(vec2(tc3.x, tc12.y)).level(0).mul(w3.x.mul(w12.y)))
    .add(tex.sample(vec2(tc12.x, tc3.y)).level(0).mul(w12.x.mul(w3.y)))
  const norm = w12.x.mul(w0.y).add(w0.x.mul(w12.y)).add(w12.x.mul(w12.y)).add(w3.x.mul(w12.y)).add(w12.x.mul(w3.y))
  return max(s.div(norm.max(1e-4)), 0)
}

// Cancellation-free f32 neighborhood variance + hardware f16 history clamp & near-cloud temporal blend.
const cloudTemporalResolveF16 = wgslFn(`
fn cloudTemporalResolveF16(
  spatialIn: vec4<f32>, sumIn: vec4<f32>, sqIn: vec4<f32>, countIn: f32,
  histIn: vec4<f32>, nearIn: f32, weightIn: f32, gammaIn: f32
) -> vec4<f32> {
  let invCount = 1.0 / countIn;
  let mean32 = sumIn * invCount;
  let var32 = max(sqIn * invCount - mean32 * mean32, vec4<f32>(0.0));
  let sigma = vec4<f16>(sqrt(var32) * gammaIn);
  let mean = vec4<f16>(mean32);
  let hist = clamp(vec4<f16>(histIn), mean - sigma, mean + sigma);
  let near = f16(nearIn);
  let alpha = f16(weightIn) * (1.0h - near * ${(1 - CLOUD_NEAR_KEEP).toFixed(4)}h);
  return vec4<f32>(mix(vec4<f16>(spatialIn), hist, alpha));
}
`)

/**
 * Whether last frame's cloud history may be read this frame although the cloud buffer is now `w` by `h`
 * (#824, #954). True when nothing changed. After a change, true only when there is a history and
 * `post.cloudHistoryAcrossResize` is on; the first sizing and the setting at 0 clear it, as before.
 */
export function cloudHistorySurvivesResize(oldW: number, oldH: number, w: number, h: number, initialized: boolean, keep: number): boolean {
  if (oldW === w && oldH === h) return true
  return initialized && keep > 0.5
}

const CloudTemporalOut = struct({ color: 'vec4', histInfo: 'vec4' }, 'CloudTemporalOut')

export class CloudTemporal extends Node {
  static get type(): string { return 'CloudTemporal' }
  readonly updateBeforeType = NodeUpdateType.FRAME
  readonly outputTexture: N
  readonly metaTexture: N
  private readonly isCheckerboard: boolean
  private readonly hasHitReproject: boolean
  private readonly targets: [RenderTarget, RenderTarget]
  private readonly material = new NodeMaterial()
  private readonly quad = new QuadMesh(this.material)
  private readonly size = new Vector2()
  private readonly valid = uniform(0)
  private readonly weight = uniform(0)
  private readonly gamma = uniform(1)
  private readonly skyHistory = uniform(1)
  private readonly freshSmooth = uniform(1)
  private readonly farSmooth = uniform(0)
  private readonly altitude = uniform(0)
  /** The deck's base and top heights, and 1 / the drawn planet's radius (0 flat). */
  private readonly slab: N = uniform(new Vector3())
  private readonly invSize = uniform(new Vector2(1, 1))
  /** Previous history target dimensions (preserved accurately across #824 cloudHistorySurvivesResize). */
  private readonly prevTexSize = uniform(new Vector2(1, 1))
  private readonly prevInvSize = uniform(new Vector2(1, 1))
  /** Columns 2 and 3 (z, w rows) of projInv for fast 2-FMA linear depth without mat4 * vec4. */
  private readonly depthProj = uniform(new Vector4(0, 0, -1, 1))
  /** Per-frame wind advection vector in current camera view space (metres). */
  private readonly windShiftView = uniform(new Vector3(0, 0, 0))
  private readonly history: N
  private readonly historyMeta: N
  private readonly historyDepth: N
  private prevOffX = Number.NaN
  private prevOffY = Number.NaN
  private readonly windScratch: [number, number] = [0, 0]
  private state = {}
  enabled = true
  private read = 0
  private initialized = false
  private checkerboardResolveFn: (() => N) | null = null

  constructor(
    private readonly current: N,
    private readonly depth: N,
    private readonly camera: CameraNodes,
    private readonly scale: number,
    private readonly clouds: CloudInputs,
    private readonly options: HistoryOptions = {},
  ) {
    super('vec4')
    this.isCheckerboard = Boolean(options.checkerboard && current?.checkerboard && current?.hitTexture)
    this.hasHitReproject = Boolean((options.hitReproject || this.isCheckerboard) && current?.hitTexture)
    const count = this.isCheckerboard ? 2 : 1
    const makeRt = () => {
      const rt = new RenderTarget(1, 1, {
        count,
        type: HalfFloatType,
        minFilter: LinearFilter,
        magFilter: LinearFilter,
        generateMipmaps: false,
      })
      rt.depthTexture = new DepthTexture(1, 1)
      rt.textures[0].name = 'Cloud temporal color'
      if (count > 1) rt.textures[1].name = 'Cloud temporal hit depth and age'
      return rt
    }
    this.targets = [makeRt(), makeRt()]
    this.history = texture(this.targets[0].textures[0])
    this.historyMeta = texture(this.isCheckerboard ? this.targets[0].textures[1] : this.targets[0].textures[0])
    this.historyDepth = texture(this.targets[0].depthTexture!)
    this.outputTexture = passTexture(this as never, this.targets[1].textures[0])
    this.metaTexture = texture(this.isCheckerboard ? this.targets[1].textures[1] : this.targets[1].textures[0])
    this.material.name = this.isCheckerboard ? 'Cloud checkerboard temporal resolve' : 'Cloud temporal resolve'
    this.material.depthFunc = AlwaysDepth
    this.material.blending = NoBlending
    this.material.toneMapped = false
    if (this.isCheckerboard) {
      const mat = this.material
      const origMatSetup = mat.setup.bind(mat)
      mat.setup = (matBuilder: N) => {
        if (!mat.fragmentNode && this.checkerboardResolveFn) {
          const res = (this.checkerboardResolveFn() as N).toVar()
          mat.fragmentNode = outputStruct(res.get('color'), res.get('histInfo'))
        }
        return origMatSetup(matBuilder)
      }
    }
  }

  resetHistory(): void {
    this.initialized = false
    this.prevOffX = Number.NaN
    this.prevOffY = Number.NaN
    // Always march every pixel on the next frame whenever history is discarded
    // (first frame, camera cut, resize, or #824 fade-in start).
    this.current?.requestFullMarch?.()
  }

  updateBefore(frame: N): undefined {
    if (!this.enabled) return
    const renderer = frame.renderer
    renderer.getDrawingBufferSize(this.size)
    const minDim = this.isCheckerboard ? 2 : 1
    const w = Math.max(minDim, Math.floor(this.size.x * this.scale))
    const h = Math.max(minDim, Math.floor(this.size.y * this.scale))
    const previous = this.targets[this.read], next = this.targets[1 - this.read]
    if (next.width !== w || next.height !== h) {
      next.setSize(w, h)
      ;(this.invSize.value as Vector2).set(1 / w, 1 / h)
    }
    if (!cloudHistorySurvivesResize(previous.width, previous.height, w, h, this.initialized, postCloudHistoryAcrossResize.value)) {
      previous.setSize(w, h)
      this.resetHistory()
    }
    const prevW = Math.max(1, previous.width), prevH = Math.max(1, previous.height)
    ;(this.prevTexSize.value as Vector2).set(prevW, prevH)
    ;(this.prevInvSize.value as Vector2).set(1 / prevW, 1 / prevH)

    const strata = strataFor(this.clouds.look ?? 2, this.clouds.atmosphere)
    const base = postCloudBase.value * (0.5 + this.clouds.elevation), thick = deckThickness(postCloudDepth.value, strata, postCloudBillow.value)
    this.altitude.value = base + thick * 0.5
    ;(this.slab.value as Vector3).set(base, base + thick, curveFactor())
    this.valid.value = Number(this.initialized)
    this.weight.value = postCloudTemporalBlend.value
    this.gamma.value = postCloudClamp.value
    this.skyHistory.value = postCloudSkyHistory.value
    this.freshSmooth.value = postCloudFreshSmooth.value
    this.farSmooth.value = marchSetting(postCloudFarSmooth)

    if (this.hasHitReproject) {
      const curOffX = this.clouds.offset?.x ?? 0
      const curOffY = this.clouds.offset?.y ?? 0
      const cells = Math.max(1, Math.round(this.clouds.worldSize * this.clouds.scale * (1 / 0.024)))
      if (this.initialized) {
        cloudWindDeltaMeters(this.prevOffX, this.prevOffY, curOffX, curOffY, cells, this.clouds.worldSize, this.windScratch)
        const [wx, wz] = this.windScratch
        const cw = (this.camera.camWorld.value as { elements: ArrayLike<number> }).elements
        ;(this.windShiftView.value as Vector3).set(
          cw[0] * wx + cw[2] * wz,
          cw[4] * wx + cw[6] * wz,
          cw[8] * wx + cw[10] * wz,
        )
      } else {
        ;(this.windShiftView.value as Vector3).set(0, 0, 0)
      }
      this.prevOffX = curOffX
      this.prevOffY = curOffY
    }

    const pe = (this.camera.projInv.value as { elements: ArrayLike<number> }).elements
    ;(this.depthProj.value as Vector4).set(pe[10], pe[11], pe[14], pe[15])
    this.history.value = previous.textures[0]
    if (this.isCheckerboard) this.historyMeta.value = previous.textures[1]
    this.historyDepth.value = previous.depthTexture

    const savedMrt = (renderer as unknown as { getMRT?: () => unknown }).getMRT?.() ?? null
    this.state = RendererUtils.resetRendererState(renderer, this.state as never)
    try {
      ;(renderer as unknown as { setMRT?: (m: unknown) => void }).setMRT?.(null)
      renderer.autoClear = false
      renderer.setRenderTarget(next)
      this.quad.render(renderer)
      this.outputTexture.value = next.textures[0]
      if (this.isCheckerboard) this.metaTexture.value = next.textures[1]
      this.read = 1 - this.read
      this.initialized = true
    } finally {
      ;(renderer as unknown as { setMRT?: (m: unknown) => void }).setMRT?.(savedMrt)
      RendererUtils.restoreRendererState(renderer, this.state as never)
    }
  }

  setup(builder: N): N {
    this.current.build(builder)
    this.depth.build(builder)
    const webgpuDepth = builder.renderer.coordinateSystem === WebGPUCoordinateSystem || builder.renderer.reversedDepthBuffer === true
    const linearDepth = (rawDepth: N): N => {
      const cz = webgpuDepth ? rawDepth : rawDepth.mul(2).sub(1)
      const dp = this.depthProj
      return clamp(dp.x.mul(cz).add(dp.z).negate().div(dp.y.mul(cz).add(dp.w)), 0, depthRange)
    }
    const { chromaClamp } = this.options
    const channels = (c: N): N => chromaClamp ? vec4(rgbToYCoCg(c.rgb), c.a).toVar() : c
    const squared = (c: N): N => {
      const value = channels(c)
      return value.mul(value)
    }
    const sampleDepthFn = (at: N) => this.depth.sample(at).level(0).r
    this.material.depthNode = linearDepth(sampleDepthFn(uv())).mul(invDepthRange)

    if (this.isCheckerboard) {
      this.setupCheckerboard(linearDepth, channels, squared, sampleDepthFn)
      return this.outputTexture
    }

    // Full-grid temporal resolve:
    //  - `hasHitReproject = false`: exact legacy 30b335fdd shader (hard OFF-path, zero extra math or textures).
    //  - `hasHitReproject = true`: standalone true-tHit + wind-advected reprojection with damped Catmull-Rom.
    const useHitReproject = this.hasHitReproject
    const currentColor: N = useHitReproject ? this.current.outputTexture : this.current
    const currentHit: N = useHitReproject ? this.current.hitTexture : null

    this.material.fragmentNode = Fn((_: unknown[], fragBuilder: N) => {
      const useF16 = useShaderF16(fragBuilder)
      if (useF16) enableF16(fragBuilder)
      const p = uv().toVar()
      const now = currentColor.sample(p).level(0).toVar()
      const result = now.toVar()
      const step = this.invSize.toVar()
      const half = step.mul(0.5).toVar()
      const q00 = currentColor.sample(p.add(vec2(half.x.negate(), half.y.negate()))).level(0)
      const q10 = currentColor.sample(p.add(vec2(half.x, half.y.negate()))).level(0)
      const q01 = currentColor.sample(p.add(vec2(half.x.negate(), half.y))).level(0)
      const q11 = currentColor.sample(p.add(vec2(half.x, half.y))).level(0)
      const qPeak: N = max(max(q00, q10), max(q01, q11)).toVar()
      If(max(qPeak.a, max(qPeak.r, max(qPeak.g, qPeak.b))).greaterThan(0.00001), () => {
        const centerRawD = sampleDepthFn(p).toVar()
        const centerLin = linearDepth(centerRawD).toVar()
        const centerSky = centerRawD.greaterThanEqual(0.99995).toVar()
        const slopeTol = max(4, centerLin.mul(0.15)).toVar()
        const uLo = p.x.sub(step.x).toVar(), uHi = p.x.add(step.x).toVar()
        const vLo = p.y.sub(step.y).toVar(), vHi = p.y.add(step.y).toVar()
        const sum = now.mul(4).toVar(), squares = squared(now).mul(4).toVar(), count = float(4).toVar()
        Loop(8, ({ i }) => {
          const isMidX = i.equal(1).or(i.equal(6))
          const isMidY = i.equal(3).or(i.equal(4))
          const tx = select(i.equal(0).or(i.equal(3)).or(i.equal(5)), uLo, select(isMidX, p.x, uHi))
          const ty = select(i.lessThan(3), vLo, select(i.lessThan(5), p.y, vHi))
          const w = select(isMidX.or(isMidY), float(2), float(1)).toVar()
          const tapUv = vec2(tx, ty).toVar()
          const tapD = sampleDepthFn(tapUv).toVar()
          const tapSky = tapD.greaterThanEqual(0.99995).toVar()
          const accept = centerSky.and(tapSky).toVar()
          If(centerSky.not().and(tapSky.not()), () => {
            const tapLin = linearDepth(tapD)
            accept.assign(abs(tapLin.sub(centerLin)).lessThan(slopeTol))
          })
          If(accept, () => {
            const tap = currentColor.sample(tapUv).level(0).toVar()
            sum.addAssign(tap.mul(w))
            squares.addAssign(squared(tap).mul(w))
            count.addAssign(w)
          })
        })
        const invCount = float(1).div(count).toVar()
        const mean = sum.mul(invCount).toVar()
        result.assign(mean)
        If(max(sum.a, max(sum.r, max(sum.g, sum.b))).greaterThan(0.0001), () => {
          const viewPos = getViewPosition(p, centerRawD, this.camera.projInv).toVar()
          const viewSq = dot(viewPos, viewPos).toVar()
          const invSceneDist = inverseSqrt(max(viewSq, 1e-12)).toVar()
          const sceneDistance = viewSq.mul(invSceneDist).toVar()
          const viewRay = viewPos.mul(invSceneDist).toVar()
          const worldY = this.camera.camWorld.mul(vec4(viewRay, 0)).y.toVar()
          const rayLimit = cloudDeckRayLimit(sceneDistance, this.camera.camPos.y, this.slab.y, this.slab.z).toVar()
          const fallbackDist = cloudReprojectDistance(this.camera.camPos.y, worldY, this.slab.x, this.slab.y, this.slab.z).toVar()
          const cloudDistance = useHitReproject
            ? (() => {
                const hitSample = currentHit.sample(p).level(0).toVar()
                return select(hitSample.y.greaterThan(0.5), hitSample.x.mul(depthRange), fallbackDist).toVar()
              })()
            : fallbackDist
          const distance = min(rayLimit, cloudDistance).toVar()
          const reusedScenePos = sceneDistance.lessThanEqual(distance).select(float(1), float(0)).toVar()
          const near = float(1).sub(smoothstep(CLOUD_NEAR_FROM, CLOUD_NEAR_TO, cloudDistance)).toVar()
          const spatial = mix(now, mean, max(near.mul(CLOUD_NEAR_SMOOTH), this.farSmooth)).toVar()
          result.assign(mix(spatial, mean, this.freshSmooth))
          If(this.valid.greaterThan(0).and(this.weight.greaterThan(0)), () => {
            const reprojectedView = useHitReproject
              ? viewRay.mul(distance).add(this.windShiftView.mul(float(1).sub(reusedScenePos))).toVar()
              : viewRay.mul(distance)
            const clip = this.camera.prevClipFromView.mul(vec4(reprojectedView, 1)).toVar()
            const prevUv = getScreenPositionFromClip(clip).toVar()
            const validUv = prevUv.x.greaterThanEqual(0).and(prevUv.y.greaterThanEqual(0))
              .and(prevUv.x.lessThanEqual(1)).and(prevUv.y.lessThanEqual(1))
            If(clip.w.greaterThan(0).and(validUv), () => {
              const expected = min(clip.w, depthRange).toVar()
              If(reusedScenePos.lessThan(0.5), () => {
                expected.assign(min(this.camera.prevClipFromView.mul(vec4(viewPos, 1)).w, depthRange))
              })
              const previous = this.historyDepth.sample(prevUv).level(0).r.mul(depthRange).toVar()
              const skyKept = this.skyHistory.greaterThan(0.5).and(centerSky).toVar()
              const farPlane = linearDepth(float(1)).toVar()
              const keep = skyKept.and(sameSkyHistory(previous, farPlane))
                .or(skyKept.not().and(compatibleCloudDepth(previous, expected)))
              If(keep, () => {
                const histRaw = useHitReproject
                  ? mix(
                      this.history.sample(prevUv).level(0),
                      sampleCatmullRom(this.history, prevUv, this.prevTexSize, this.prevInvSize),
                      float(0.65),
                    )
                  : this.history.sample(prevUv).level(0)
                const histSample = channels(histRaw)
                const source = channels(spatial)
                let blended: N
                if (useF16) {
                  blended = cloudTemporalResolveF16({
                    spatialIn: source, sumIn: channels(sum), sqIn: squares, countIn: count,
                    histIn: histSample, nearIn: near, weightIn: this.weight, gammaIn: this.gamma,
                  })
                } else {
                  const history = clipCloudHistory(histSample, channels(mean), squares.mul(invCount), this.gamma)
                  blended = mix(source, history, this.weight.mul(float(1).sub(near.mul(1 - CLOUD_NEAR_KEEP))))
                }
                if (chromaClamp) {
                  const c = blended.toVar()
                  result.assign(vec4(yCoCgToRgb(c.rgb), c.a))
                } else result.assign(blended)
              })
            })
          })
        })
      })
      return result
    })()
    return this.outputTexture
  }

  /**
   * 2x2 rotating Bayer checkerboard resolve (Track B):
   *  - Full-march frames (`fullFrameU > 0.5`: frame 0, camera cut, resize, #824 fade-in start)
   *    treat every pixel as freshly marched at full resolution -> zero checkerboard flash
   *  - Steady frames reconstruct non-marched 3/4 pixels and disocclusions via strict depth-gated
   *    4-tap bilateral fill (zero 2x2 ridge crawl)
   *  - Reprojects with true transmittance-weighted `tHit` plus wind advection
   *  - Fetches history via damped 5-tap Catmull-Rom using `prevTexSize`/`prevInvSize`
   */
  private setupCheckerboard(
    linearDepth: (d: N) => N,
    channels: (c: N) => N,
    squared: (c: N) => N,
    sampleDepthFn: (at: N) => N,
  ): void {
    const { chromaClamp } = this.options
    const marchColor: N = this.current.outputTexture
    const marchHit: N = this.current.hitTexture
    const bayerOff: N = this.current.bayerOffset
    const marchSize: N = this.current.marchSize
    const fullFrameU: N = this.current.fullFrameU
    const invFull: N = this.invSize

    const resolveFn = Fn((_: unknown[], fragBuilder: N) => {
      const useF16 = useShaderF16(fragBuilder)
      if (useF16) enableF16(fragBuilder)
      const p = uv().toVar()
      const invMarch = vec2(1).div(marchSize).toVar()
      const maxMarch = marchSize.sub(1).toVar()
      const halfFull = invFull.mul(0.5).toVar()
      const maxFullUv = vec2(1).sub(halfFull).toVar()
      const isFullFrame = fullFrameU.greaterThan(0.5).toVar()

      // Cheap 4-tap coarse empty-sky check (~75-85% of screen skips all resolve work).
      const mHalf = invMarch.mul(0.5).toVar()
      const q00 = marchColor.sample(p.add(vec2(mHalf.x.negate(), mHalf.y.negate()))).level(0)
      const q10 = marchColor.sample(p.add(vec2(mHalf.x, mHalf.y.negate()))).level(0)
      const q01 = marchColor.sample(p.add(vec2(mHalf.x.negate(), mHalf.y))).level(0)
      const q11 = marchColor.sample(p.add(vec2(mHalf.x, mHalf.y))).level(0)
      const qPeak: N = max(max(q00, q10), max(q01, q11)).toVar()
      const histQuick = vec4(0).toVar()
      If(this.valid.greaterThan(0.5), () => { histQuick.assign(this.history.sample(p).level(0)) })
      const anyCloud = max(max(qPeak.a, max(qPeak.r, max(qPeak.g, qPeak.b))), max(histQuick.a, max(histQuick.r, max(histQuick.g, histQuick.b)))).toVar()

      const outColor = vec4(0, 0, 0, 0).toVar()
      const outMeta = vec4(CLOUD_NO_HIT * invDepthRange, 0, 0, 1).toVar()

      If(anyCloud.greaterThan(0.00001), () => {
        const px = floor(screenCoordinate.xy).toVar()
        const fx = px.x.sub(bayerOff.x).mul(0.5).toVar()
        const fy = px.y.sub(bayerOff.y).mul(0.5).toVar()
        const mx0 = select(isFullFrame, px.x, floor(fx)).toVar()
        const my0 = select(isFullFrame, px.y, floor(fy)).toVar()
        const tx = select(isFullFrame, float(0), fx.sub(mx0)).toVar()
        const ty = select(isFullFrame, float(0), fy.sub(my0)).toVar()
        const isFresh = isFullFrame.or(tx.lessThan(0.25).and(ty.lessThan(0.25))).toVar()

        const centerRawD = sampleDepthFn(p).toVar()
        const centerLin = linearDepth(centerRawD).toVar()
        const centerSky = centerRawD.greaterThanEqual(0.99995).toVar()
        const slopeTol = max(4, centerLin.mul(0.15)).toVar()

        const freshSample = vec4(0).toVar()
        const freshHitNorm = float(CLOUD_NO_HIT * invDepthRange).toVar()
        const freshHitValid = float(0).toVar()
        const fillSum = vec4(0).toVar()
        const fillWeight = float(0).toVar()
        const statSum = vec4(0).toVar()
        const statSq = vec4(0).toVar()
        const statCount = float(0).toVar()
        const hitSum = float(0).toVar()
        const hitWeight = float(0).toVar()

        Loop(5, ({ i }) => {
          const active = isFresh.or(i.lessThan(4))
          If(active, () => {
            const dx = select(
              isFresh,
              select(i.equal(1), float(-1), select(i.equal(2), float(1), float(0))),
              select(i.equal(1).or(i.equal(3)), float(1), float(0)),
            )
            const dy = select(
              isFresh,
              select(i.equal(3), float(-1), select(i.equal(4), float(1), float(0))),
              select(i.greaterThanEqual(2), float(1), float(0)),
            )
            const mxy: N = (clamp(vec2(mx0.add(dx), my0.add(dy)), vec2(0), maxMarch) as N).toVar()
            const mUv = mxy.add(0.5).mul(invMarch).toVar()
            const tapFullPx: N = select(isFullFrame, mxy, mxy.mul(2).add(bayerOff))
            const tapScreenUv: N = (clamp(tapFullPx.add(0.5).mul(invFull) as N, halfFull, maxFullUv) as N).toVar()

            const isCenterFresh = isFresh.and(i.equal(0))
            const accept = float(0).toVar()
            If(isCenterFresh, () => {
              accept.assign(1)
            }).Else(() => {
              const tapD = sampleDepthFn(tapScreenUv).toVar()
              const tapSky = tapD.greaterThanEqual(0.99995).toVar()
              If(centerSky.and(tapSky), () => {
                accept.assign(1)
              }).ElseIf(centerSky.not().and(tapSky.not()), () => {
                const tapLin = linearDepth(tapD)
                If(abs(tapLin.sub(centerLin)).lessThan(slopeTol), () => { accept.assign(1) })
              })
            })

            If(accept.greaterThan(0.5), () => {
              const col = marchColor.sample(mUv).level(0).toVar()
              const hm = marchHit.sample(mUv).level(0).toVar()
              If(isCenterFresh, () => {
                freshSample.assign(col)
                freshHitNorm.assign(hm.x)
                freshHitValid.assign(hm.y)
              })
              const bw = select(
                isFresh,
                select(i.equal(0), float(2), float(1)),
                select(i.equal(0).or(i.equal(2)), float(1).sub(tx), tx)
                  .mul(select(i.lessThan(2), float(1).sub(ty), ty)),
              ).toVar()
              If(bw.greaterThan(0.001), () => {
                fillSum.addAssign(col.mul(bw))
                fillWeight.addAssign(bw)
              })
              const sw = select(isFresh, bw, bw.add(0.15)).toVar()
              statSum.addAssign(col.mul(sw))
              statSq.addAssign(squared(col).mul(sw))
              statCount.addAssign(sw)
              If(hm.y.greaterThan(0.5), () => {
                const hw = max(bw, 0.1)
                hitSum.addAssign(hm.x.mul(hw))
                hitWeight.addAssign(hw)
              })
            })
          })
        })

        const hasStats = statCount.greaterThan(0.001).toVar()
        const bilateralFill = select(fillWeight.greaterThan(0.001), fillSum.div(fillWeight.max(1e-4)), freshSample).toVar()
        const mean = select(hasStats, statSum.div(statCount.max(1e-4)), bilateralFill).toVar()

        // Disocclusion / missing-history output: on full-march reset frames every pixel has its own
        // marched sample, smoothed gently by freshSmooth; on steady disocclusions, 4-tap bilateral fill.
        const disoccluded = select(
          isFullFrame,
          mix(freshSample, bilateralFill, this.freshSmooth.mul(0.5)),
          select(isFresh, mix(freshSample, bilateralFill, max(this.freshSmooth.mul(0.35), 0.35)), bilateralFill),
        ).toVar()
        outColor.assign(disoccluded)

        const viewPos = getViewPosition(p, centerRawD, this.camera.projInv).toVar()
        const viewSq = dot(viewPos, viewPos).toVar()
        const invSceneDist = inverseSqrt(max(viewSq, 1e-12)).toVar()
        const sceneDistance = viewSq.mul(invSceneDist).toVar()
        const viewRay = viewPos.mul(invSceneDist).toVar()
        const worldY = this.camera.camWorld.mul(vec4(viewRay, 0)).y.toVar()
        const rayLimit = cloudDeckRayLimit(sceneDistance, this.camera.camPos.y, this.slab.y, this.slab.z).toVar()
        const fallbackDist = cloudReprojectDistance(this.camera.camPos.y, worldY, this.slab.x, this.slab.y, this.slab.z).toVar()

        // True transmittance-weighted cloud hit distance tHit (fallback to slab intersection only in clear sky).
        const estHitDist = select(
          isFresh.and(freshHitValid.greaterThan(0.5)),
          freshHitNorm.mul(depthRange),
          select(hitWeight.greaterThan(0.001), hitSum.div(hitWeight.max(1e-4)).mul(depthRange), fallbackDist),
        ).toVar()
        const estHitNorm = clamp(estHitDist.mul(invDepthRange), 0, 1).toVar()
        outMeta.assign(vec4(estHitNorm, select(isFresh, float(1 / CLOUD_MAX_HISTORY_AGE), float(0)), 0, 1))

        const distance = min(rayLimit, estHitDist).toVar()
        const reusedScenePos = sceneDistance.lessThanEqual(distance).select(float(1), float(0)).toVar()
        const near = float(1).sub(smoothstep(CLOUD_NEAR_FROM, CLOUD_NEAR_TO, estHitDist)).toVar()

        If(this.valid.greaterThan(0).and(this.weight.greaterThan(0)), () => {
          const reprojectedView = viewRay.mul(distance).add(this.windShiftView.mul(float(1).sub(reusedScenePos))).toVar()
          const clip = this.camera.prevClipFromView.mul(vec4(reprojectedView, 1)).toVar()
          const prevUv = getScreenPositionFromClip(clip).toVar()
          const validUv = prevUv.x.greaterThanEqual(0).and(prevUv.y.greaterThanEqual(0))
            .and(prevUv.x.lessThanEqual(1)).and(prevUv.y.lessThanEqual(1))
          If(clip.w.greaterThan(0).and(validUv), () => {
            const expected = min(clip.w, depthRange).toVar()
            If(reusedScenePos.lessThan(0.5), () => {
              expected.assign(min(this.camera.prevClipFromView.mul(vec4(viewPos, 1)).w, depthRange))
            })
            const previous = this.historyDepth.sample(prevUv).level(0).r.mul(depthRange).toVar()
            const skyKept = this.skyHistory.greaterThan(0.5).and(centerSky).toVar()
            const farPlane = linearDepth(float(1)).toVar()
            const keep = skyKept.and(sameSkyHistory(previous, farPlane))
              .or(skyKept.not().and(compatibleCloudDepth(previous, expected)))
            If(keep, () => {
              const prevMeta = this.historyMeta.sample(prevUv).level(0).toVar()
              const prevAge = prevMeta.y.mul(CLOUD_MAX_HISTORY_AGE).toVar()
              If(prevAge.greaterThan(0.05), () => {
                // Damped 5-tap Catmull-Rom using previous history dimensions (safe across #824 resizes).
                const histBilin = this.history.sample(prevUv).level(0).toVar()
                const histCr = sampleCatmullRom(this.history, prevUv, this.prevTexSize, this.prevInvSize).toVar()
                const histRgbA = mix(histBilin, histCr, select(isFresh, float(0.75), float(0.2))).toVar()
                const histCh = channels(histRgbA)
                const invStat = float(1).div(statCount.max(1e-4)).toVar()
                const meanCh = channels(mean)

                If(isFresh, () => {
                  const spatial = mix(freshSample, bilateralFill, max(near.mul(CLOUD_NEAR_SMOOTH), this.farSmooth)).toVar()
                  const srcCh = channels(spatial)
                  const effGamma = this.gamma.mul(mix(float(1), float(1.45), clamp(prevAge.mul(0.25), 0, 1))).toVar()
                  const effWeight = min(this.weight, prevAge.div(prevAge.add(1))).toVar()
                  let blended: N
                  if (useF16) {
                    blended = cloudTemporalResolveF16({
                      spatialIn: srcCh, sumIn: channels(statSum), sqIn: statSq, countIn: statCount.max(1e-4),
                      histIn: histCh, nearIn: near, weightIn: effWeight, gammaIn: effGamma,
                    })
                  } else {
                    const clamped = clipCloudHistory(histCh, meanCh, statSq.mul(invStat), effGamma)
                    blended = mix(srcCh, clamped, effWeight.mul(float(1).sub(near.mul(1 - CLOUD_NEAR_KEEP))))
                  }
                  if (chromaClamp) {
                    const c = blended.toVar()
                    outColor.assign(max(vec4(yCoCgToRgb(c.rgb), c.a), 0))
                  } else {
                    outColor.assign(max(blended, 0))
                  }
                  const nextAge = min(prevAge.add(1), CLOUD_MAX_HISTORY_AGE)
                  const nextHit = mix(estHitNorm, prevMeta.x, effWeight.mul(0.5))
                  outMeta.assign(vec4(nextHit, nextAge.mul(1 / CLOUD_MAX_HISTORY_AGE), 0, 1))
                }).Else(() => {
                  const softGamma = this.gamma.mul(1.35).toVar()
                  const clampedCh: N = (hasStats.select(
                    clipCloudHistory(histCh, meanCh, statSq.mul(invStat), softGamma),
                    histCh,
                  ) as N).toVar()
                  const held: N = (chromaClamp ? max(vec4(yCoCgToRgb(clampedCh.rgb), clampedCh.a), 0) : max(clampedCh, 0)).toVar()
                  const settle = clamp(prevAge.mul(0.25), 0, 1)
                  outColor.assign(mix(bilateralFill, held, settle))
                  const nextAge = min(prevAge.add(0.5), CLOUD_MAX_HISTORY_AGE)
                  outMeta.assign(vec4(prevMeta.x, nextAge.mul(1 / CLOUD_MAX_HISTORY_AGE), 0, 1))
                })
              })
            })
          })
        })
      })

      return CloudTemporalOut(outColor, outMeta)
    })

    // Store lazy resolveFn; this.material.setup() invokes .toVar() + outputStruct() inside its
    // own isolated material builder so nothing leaks onto the parent RenderPipeline's shader.
    this.checkerboardResolveFn = resolveFn
  }

  dispose(): void {
    for (const rt of this.targets) {
      deferTextureDispose(rt.depthTexture)
      deferTextureDispose(rt)
    }
    this.quad.dispose()
    this.material.dispose()
    super.dispose()
  }
}
