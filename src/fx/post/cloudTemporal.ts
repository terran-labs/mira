import {
  AlwaysDepth, DepthTexture, HalfFloatType, Node, NodeMaterial, NodeUpdateType,
  QuadMesh, RendererUtils, RenderTarget, Vector2, Vector3, Vector4, WebGPUCoordinateSystem,
} from 'three/webgpu'
import {
  Fn, If, Loop, abs, clamp, dot, float, floor, fract, frameId, getScreenPositionFromClip, getViewPosition,
  inverseSqrt, max, min, mix, passTexture, screenCoordinate,
  select, smoothstep, texture, uniform, uv, vec2, vec4, wgslFn,
} from 'three/tsl'
import { deferTextureDispose } from '../../core/textureLifecycle'
import { enableF16, useShaderF16 } from '../../core/shaderF16'
import { curveFactor } from '../../world/curve'
import type { CloudInputs } from '../../world/Environment'
import { deckThickness, strataFor } from './cloudLook'
import { rgbToYCoCg, yCoCgToRgb } from './temporalColor'
import { cloudDeckRayLimit } from './cloudOrbit'
import { marchSetting } from './cloudHandover'
import { postCloudBase, postCloudBillow, postCloudClamp, postCloudDepth, postCloudFarSmooth, postCloudFreshSmooth, postCloudHistoryAcrossResize, postCloudJitterTurn, postCloudSkyHistory, postCloudTemporalBlend } from './params'

type N = any
type CameraNodes = { projInv: N; prevClipFromView: N; camPos: N; camWorld: N }
type HistoryOptions = { chromaClamp?: boolean; hitReproject?: boolean }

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
/** Maximum single-frame wind advection displacement (m); larger jumps are treated as teleports/resets. */
const MAX_WIND_STEP_METERS = 60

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

export class CloudTemporal extends Node {
  static get type(): string { return 'CloudTemporal' }
  readonly updateBeforeType = NodeUpdateType.FRAME
  readonly outputTexture: N
  private readonly targets = [new RenderTarget(), new RenderTarget()]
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
  /** Columns 2 and 3 (z, w rows) of projInv for fast 2-FMA linear depth without mat4 * vec4. */
  private readonly depthProj = uniform(new Vector4(0, 0, -1, 1))
  /** Per-frame wind advection vector in current camera view space (metres, used only when hitReproject is on). */
  private readonly windShiftView = uniform(new Vector3(0, 0, 0))
  private readonly history: N
  private readonly historyDepth: N
  private readonly hasHitReproject: boolean
  private prevOffX = Number.NaN
  private prevOffY = Number.NaN
  private readonly windScratch: [number, number] = [0, 0]
  private state = {}
  enabled = true
  private read = 0
  private initialized = false

  constructor(
    private readonly current: N,
    private readonly depth: N,
    private readonly camera: CameraNodes,
    private readonly scale: number,
    private readonly clouds: CloudInputs,
    private readonly options: HistoryOptions = {},
  ) {
    super('vec4')
    this.hasHitReproject = Boolean(options.hitReproject && current?.hitTexture)
    for (const rt of this.targets) {
      rt.texture.type = HalfFloatType
      rt.texture.generateMipmaps = false
      rt.depthTexture = new DepthTexture(1, 1)
    }
    this.history = texture(this.targets[0].texture)
    this.historyDepth = texture(this.targets[0].depthTexture!)
    this.outputTexture = passTexture(this as never, this.targets[1].texture)
    this.material.name = 'Cloud temporal resolve'
    this.material.depthFunc = AlwaysDepth
  }

  resetHistory(): void {
    this.initialized = false
    this.prevOffX = Number.NaN
    this.prevOffY = Number.NaN
  }

  updateBefore(frame: N): undefined {
    if (!this.enabled) return
    const renderer = frame.renderer
    renderer.getDrawingBufferSize(this.size)
    const w = Math.max(1, Math.floor(this.size.x * this.scale)), h = Math.max(1, Math.floor(this.size.y * this.scale))
    const previous = this.targets[this.read], next = this.targets[1 - this.read]
    // invSize is the texel of this frame's march, which the neighbourhood taps step by. The history is
    // read by screen position, never by texel, so its own size does not enter the shader.
    if (next.width !== w || next.height !== h) {
      next.setSize(w, h)
      ;(this.invSize.value as Vector2).set(1 / w, 1 / h)
    }
    // A change of size used to clear the history: a render scale step, a level's pixel ratio or a window
    // resize showed one frame of the raw neighbourhood mean and about ten frames of settling, over the
    // whole sky at once (#824). Last frame's target is now read once at its old size, and takes the new
    // size a frame later, when it is the one written. No extra pass, copy or target.
    if (!cloudHistorySurvivesResize(previous.width, previous.height, w, h, this.initialized, postCloudHistoryAcrossResize.value)) {
      previous.setSize(w, h)
      this.resetHistory()
    }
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
    const pe = (this.camera.projInv.value as { elements: ArrayLike<number> }).elements
    ;(this.depthProj.value as Vector4).set(pe[10], pe[11], pe[14], pe[15])
    if (this.hasHitReproject) {
      const curOffX = this.clouds.offset?.x ?? 0
      const curOffY = this.clouds.offset?.y ?? 0
      const cells = Math.max(1, Math.round(this.clouds.worldSize * this.clouds.scale * (1 / 0.024)))
      if (this.initialized) {
        cloudWindDeltaMeters(this.prevOffX, this.prevOffY, curOffX, curOffY, cells, this.clouds.worldSize, this.windScratch)
        const [wx, wz] = this.windScratch
        const cw = (this.camera.camWorld.value as { elements: ArrayLike<number> }).elements
        // Rotate world horizontal wind delta (wx, 0, wz) into current camera view space via camWorld^T.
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
    this.history.value = previous.texture
    this.historyDepth.value = previous.depthTexture
    this.state = RendererUtils.resetRendererState(renderer, this.state as never)
    try {
      renderer.setRenderTarget(next)
      this.quad.render(renderer)
      this.outputTexture.value = next.texture
      this.read = 1 - this.read
      this.initialized = true
    } finally { RendererUtils.restoreRendererState(renderer, this.state as never) }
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
    const useHitReproject = this.hasHitReproject
    const currentColor = useHitReproject ? (this.current.colorTexture ?? this.current.outputTexture) : this.current
    const currentHit = useHitReproject ? this.current.hitTexture : null
    // The transform is linear. Convert the sum once, but each tap before
    // squaring. Alpha retains its own mean and variance in either space.
    const channels = (c: N): N => chromaClamp ? vec4(rgbToYCoCg(c.rgb), c.a).toVar() : c
    const squared = (c: N): N => {
      const value = channels(c)
      return value.mul(value)
    }
    const sampleDepthFn = (at: N) => this.depth.sample(at).level(0).r
    // Keep depthNode and fragmentNode self-contained (never call .toVar() in outer Node.setup()):
    // outer .toVar() statements attach to the caller's RenderPipeline flow and leak dead full-res
    // depth textureLoad + linearDepth work onto every screen pixel of the composite pass.
    this.material.depthNode = linearDepth(sampleDepthFn(uv())).mul(invDepthRange)
    this.material.fragmentNode = Fn((_: unknown[], fragBuilder: N) => {
      const useF16 = useShaderF16(fragBuilder)
      if (useF16) enableF16(fragBuilder)
      const p = uv().toVar()
      const now = currentColor.sample(p).level(0).toVar()
      const result = now.toVar()
      // 4 half-texel bilinear taps cover all 9 texels of the 3x3 neighborhood with weight >= 0.25 each.
      // Because premultiplied cloud RGBA is strictly non-negative, a zero peak guarantees all 9 texels
      // are empty (~75-85% of screen: foreground terrain and clear sky), skipping depth reads,
      // getViewPosition, cloudReprojectDistance, prevClipFromView, historyDepth, and all 3x3 taps.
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
        // Separable [1,2,1]x[1,2,1] tent weights (centre 4, sides 2, corners 1): zero gain at the horizontal,
        // vertical and diagonal checkerboard frequencies the 2x2 jitter leaves, and sharper edges than a box
        // (#556). Taken every frame, history or not; near cloud uses it, far cloud keeps its own pixel (below).
        const sum = now.mul(4).toVar(), squares = squared(now).mul(4).toVar(), count = float(4).toVar()
        // Depth-gate the 3x3 neighborhood through one Loop body: strictly reject sky vs terrain across
        // silhouettes while permitting continuous slopes (#509).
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
          // How far off the cloud a pixel shows is: where its sight line meets the deck's slab. (It was a flat
          // plane at the deck's middle height: within a few metres of that height the plane stood a metre in
          // front of the lens, and crossing it the distance jumped from a metre to ten kilometres, so the
          // history, nine parts in ten of the picture, was dragged across the view like a sheet. Issue 433.)
          const fallbackDist = cloudReprojectDistance(this.camera.camPos.y, worldY, this.slab.x, this.slab.y, this.slab.z).toVar()
          const cloudDistance = useHitReproject
            ? (() => {
                const hitSample = currentHit.sample(p).level(0).toVar()
                return select(hitSample.y.greaterThan(0.5), hitSample.x.mul(depthRange), fallbackDist).toVar()
              })()
            : fallbackDist
          const distance = min(rayLimit, cloudDistance).toVar()
          const reusedScenePos = sceneDistance.lessThanEqual(distance).select(float(1), float(0)).toVar()
          // Close cloud is kept less from the last frame and smoothed over its neighbours instead. Far
          // cloud keeps its own pixel, so distant edges stay crisp (the verifier on #556: smoothing every
          // cloud pixel softened all edges by about 4 screen pixels); the 2x2 Bayer jitter is what stops
          // the stipple there. Applied with or without history, so High (no temporal) is split the same way.
          const near = float(1).sub(smoothstep(CLOUD_NEAR_FROM, CLOUD_NEAR_TO, cloudDistance)).toVar()
          // post.cloudFarSmooth (issue 709): far cloud's new sample can take the tent mean too. Where the
          // march is coarse (a quarter resolution and twelve steps on a phone) its raw 2x2 phases differ by
          // more than the history can average, and the pattern crawled across every cloud.
          const spatial = mix(now, mean, max(near.mul(CLOUD_NEAR_SMOOTH), this.farSmooth)).toVar()
          // Without history (below), this frame is shown as it is. Its raw march carries the 2x2 phase
          // stipple, which the tent mean cancels exactly: sky newly in view, at the edge of the screen or
          // behind something that moved, shows the mean instead (issue 709).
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
            // On ground/terrain pixels closer than the cloud deck (~50-70% of screen), viewRay * distance === viewPos,
            // so clip.w is already the expected previous depth without a second mat4 * vec4 multiply.
            const expected = min(clip.w, depthRange).toVar()
            If(reusedScenePos.lessThan(0.5), () => {
              expected.assign(min(this.camera.prevClipFromView.mul(vec4(viewPos, 1)).w, depthRange))
            })
            const previous = this.historyDepth.sample(prevUv).level(0).r.mul(depthRange).toVar()
            // Open sky now and open sky then: the history is the same sky, however the camera turned
            // (issue 709). The planar test below compares the far plane's depth with the depth of the
            // same far point along last frame's axis, which differs by about tan(angle off axis) times
            // the turn: past 2.5 % (a turn of about 1.4 degrees a frame at the sides of the screen,
            // less in the corners) the sky's cloud history was thrown away and the raw march shown.
            const skyKept = this.skyHistory.greaterThan(0.5).and(centerSky).toVar()
            const farPlane = linearDepth(float(1)).toVar()
            const keep = skyKept.and(sameSkyHistory(previous, farPlane))
              .or(skyKept.not().and(compatibleCloudDepth(previous, expected)))
            If(keep, () => {
              const histSample = channels(this.history.sample(prevUv).level(0))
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
