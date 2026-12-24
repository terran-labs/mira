import {
  AlwaysDepth, DepthTexture, HalfFloatType, Node, NodeMaterial, NodeUpdateType,
  QuadMesh, RendererUtils, RenderTarget, Vector2, Vector3, Vector4, WebGPUCoordinateSystem,
} from 'three/webgpu'
import {
  Fn, If, Loop, abs, clamp, dot, float, floor, fract, getScreenPositionFromClip, getViewPosition,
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
import { postCloudBase, postCloudBillow, postCloudClamp, postCloudDepth, postCloudFarSkyKeep, postCloudFarSmooth, postCloudFreshSmooth, postCloudHistoryAcrossResize, postCloudJitterTurn, postCloudSkyHistory, postCloudTemporalBlend } from './params'

type N = any
type CameraNodes = { projInv: N; prevClipFromView: N; camPos: N; camWorld: N }
type HistoryOptions = { chromaClamp?: boolean }

/**
 * The march's sub-step phase for pixel (x, y) on frame 0: a 2x2 Bayer cell, {0, 0.25, 0.5, 0.75}
 * (cloudMarchJitter's CPU twin).
 */
export function cloudJitterPhase(x: number, y: number): number {
  const v = Math.floor(x) * 0.5 + Math.floor(y) * 0.75
  return v - Math.floor(v)
}

/**
 * The march offset added on drawn frame `frame`: {0, 0.5, 0.25, 0.75}, the 2-bit Van der Corput sequence
 * over the whole step (cloudMarchJitter's CPU twin, #824).
 *
 * It has to span the whole step. A pixel's phase is its Bayer cell plus this offset, so with these four
 * values every pixel visits the same four phases {0, 0.25, 0.5, 0.75} in four frames, whichever cell it
 * sits in: the history converges every pixel to the same average and no pattern is left. An offset kept
 * inside a quarter step (the first #824 revision) gave each cell its own quarter of the step for good,
 * which history cannot average away: a fixed 2x2 checker in far cloud. The exact period of four also
 * leaves no slow beat, where the golden-ratio turn it replaces drifted through a 4.2 frame cycle whenever
 * the frame cap halved the frame count.
 */
export function cloudJitterTemporalOffset(frame: number): number {
  const f = Math.floor(frame) & 3
  return (f & 1) * 0.5 + ((f >> 1) & 1) * 0.25
}

/**
 * Counts the frames in which cloud was drawn. Three's frameId counts animation frames instead, and the
 * frame cap skips draws between them: at 60 on a 120 Hz display it moves by two, so a four-step sequence
 * read from it would use two steps, and at 30 only one, which leaves static march slices (#824).
 */
export class CloudJitterClock {
  private frame = -1
  private drawn = -1
  /** The offset for this frame. Every cloud pass in one frame gets the same one. */
  offset(frameId: number): number {
    if (frameId !== this.frame) {
      this.frame = frameId
      this.drawn = (this.drawn + 1) & 3
    }
    return cloudJitterTemporalOffset(this.drawn)
  }
  /** Start the sequence again, so a capture repeats exactly. */
  restart(): void { this.frame = -1; this.drawn = -1 }
}
const jitterClock = new CloudJitterClock()

export function cloudMarchJitter(): N {
  // Exact 2x2 Bayer stratification ({0, 0.25, 0.5, 0.75}) turned through the same four phases over four
  // drawn frames (#556, #824). In any one frame every 3x3 [1,2,1]x[1,2,1] tent neighbourhood below weighs
  // the four phases equally; over four frames every single pixel has taken all four.
  const cell = floor(screenCoordinate.xy)
  return fract(cell.x.mul(0.5).add(cell.y.mul(0.75)).add(jitterOffset))
}
/** post.cloudJitterTurn: 1 steps the march offset through its four-frame sequence, 0 holds it. */
const jitterOffset = uniform(0).onRenderUpdate((frame: N) => jitterClock.offset(frame.frameId) * postCloudJitterTurn.value)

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

/**
 * Damped history retention on far open-sky pixels (#824): avoids one-frame brightness snaps when a
 * drifting cloud rim or thin wisp briefly falls between jitter phases, while fading cleared sky in
 * ~6 frames (~0.1 s) and keeping hard clamping on near clouds and terrain/vehicle disocclusions.
 * The share is `post.cloudFarSkyKeep` on the registry: 0 clears such a pixel in one frame, as before #824.
 * Its ceiling is below 1 and it multiplies a history weight that is below 1, so a trail always fades.
 */

// Cancellation-free f32 neighborhood variance + hardware f16 history clamp & near-cloud temporal blend.
const cloudTemporalResolveF16 = wgslFn(`
fn cloudTemporalResolveF16(
  spatialIn: vec4<f32>, sumIn: vec4<f32>, sqIn: vec4<f32>, countIn: f32,
  histIn: vec4<f32>, nearIn: f32, weightIn: f32, gammaIn: f32, softKeepIn: f32
) -> vec4<f32> {
  let invCount = 1.0 / countIn;
  let mean32 = sumIn * invCount;
  let var32 = max(sqIn * invCount - mean32 * mean32, vec4<f32>(0.0));
  let sigma = vec4<f16>(sqrt(var32) * gammaIn);
  let mean = vec4<f16>(mean32);
  let histRaw = vec4<f16>(histIn);
  let clamped = clamp(histRaw, mean - sigma, mean + sigma);
  let hist = mix(clamped, histRaw, f16(softKeepIn));
  let near = f16(nearIn);
  let alpha = f16(weightIn) * (1.0h - near * ${(1 - CLOUD_NEAR_KEEP).toFixed(4)}h);
  return vec4<f32>(mix(vec4<f16>(spatialIn), hist, alpha));
}
`)

/**
 * Whether last frame's cloud history may be read this frame although the cloud buffer is now `w` by `h`
 * (#824). True when nothing changed. After a change, true only when there is a history and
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
  private readonly farSkyKeep = uniform(0.65)
  private readonly altitude = uniform(0)
  /** The deck's base and top heights, and 1 / the drawn planet's radius (0 flat). */
  private readonly slab: N = uniform(new Vector3())
  private readonly invSize = uniform(new Vector2(1, 1))
  /** Columns 2 and 3 (z, w rows) of projInv for fast 2-FMA linear depth without mat4 * vec4. */
  private readonly depthProj = uniform(new Vector4(0, 0, -1, 1))
  private readonly history: N
  private readonly historyDepth: N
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

  resetHistory(): void { this.initialized = false; jitterClock.restart() }

  updateBefore(frame: N): undefined {
    if (!this.enabled) return
    const renderer = frame.renderer
    renderer.getDrawingBufferSize(this.size)
    const w = Math.max(1, Math.floor(this.size.x * this.scale)), h = Math.max(1, Math.floor(this.size.y * this.scale))
    const previous = this.targets[this.read], next = this.targets[1 - this.read]
    if (next.width !== w || next.height !== h) {
      next.setSize(w, h)
      ;(this.invSize.value as Vector2).set(1 / w, 1 / h)
    }
    // A change of size used to clear the history, and the governor changes the render scale as often as
    // every two seconds: each step showed one frame of the raw neighbourhood mean and about ten frames of
    // settling, over the whole sky at once (#824). The resolve reads history by screen position, never
    // by texel, so last frame's target is read once at its old size and takes the new size a frame
    // later, when it is the one written.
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
    this.farSmooth.value = postCloudFarSmooth.value
    this.farSkyKeep.value = postCloudFarSkyKeep.value
    const pe = (this.camera.projInv.value as { elements: ArrayLike<number> }).elements
    ;(this.depthProj.value as Vector4).set(pe[10], pe[11], pe[14], pe[15])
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
      const now = this.current.sample(p).level(0).toVar()
      const result = now.toVar()
      // 4 half-texel bilinear taps cover all 9 texels of the 3x3 neighborhood with weight >= 0.25 each.
      // Because premultiplied cloud RGBA is strictly non-negative, a zero peak guarantees all 9 texels
      // are empty (~75-85% of screen: foreground terrain and clear sky), skipping depth reads,
      // getViewPosition, cloudReprojectDistance, prevClipFromView, historyDepth, and all 3x3 taps.
      const step = this.invSize.toVar()
      const half = step.mul(0.5).toVar()
      const q00 = this.current.sample(p.add(vec2(half.x.negate(), half.y.negate()))).level(0)
      const q10 = this.current.sample(p.add(vec2(half.x, half.y.negate()))).level(0)
      const q01 = this.current.sample(p.add(vec2(half.x.negate(), half.y))).level(0)
      const q11 = this.current.sample(p.add(vec2(half.x, half.y))).level(0)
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
            const tap = this.current.sample(tapUv).level(0).toVar()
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
          const cloudDistance = cloudReprojectDistance(this.camera.camPos.y, worldY, this.slab.x, this.slab.y, this.slab.z).toVar()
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
          const clip = this.camera.prevClipFromView.mul(vec4(viewRay.mul(distance), 1)).toVar()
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
              const histSample = channels(this.history.sample(prevUv).level(0)).toVar()
              const source = channels(spatial)
              // Only where all nine taps are open sky (count 16). Beside a ridge or a vehicle the bilinear
              // history read mixes in its cloudless texels, which only the hard clamp takes back out.
              const softKeep = select(skyKept.and(count.greaterThan(15.5)), float(1).sub(near).mul(this.farSkyKeep), float(0)).toVar()
              let blended: N
              if (useF16) {
                blended = cloudTemporalResolveF16({
                  spatialIn: source, sumIn: channels(sum), sqIn: squares, countIn: count,
                  histIn: histSample, nearIn: near, weightIn: this.weight, gammaIn: this.gamma, softKeepIn: softKeep,
                })
              } else {
                const clipped = clipCloudHistory(histSample, channels(mean), squares.mul(invCount), this.gamma)
                const history = mix(clipped, histSample, softKeep)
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
      }).Else(() => {
        // Trailing-edge & thin-wisp fade-out (#824): when all 9 current taps drop to zero on far open
        // sky, reproject and decay lingering history instead of snapping to zero in a single frame.
        // Empty sky (histHere == 0) still skips depth, reprojection, and historyDepth completely.
        // The gate reads the history at this pixel; the fade reads it at prevUv, where the camera's turn
        // carried it from. They differ only while the view turns more than a texel a frame, and then a
        // trail whose source moved away is dropped: that pixel clears at once, as every pixel did before
        // this branch. Gating on prevUv instead would put the depth read and the reprojection on every
        // empty sky pixel, three quarters of the buffer, to keep a trail nobody sees in a fast turn.
        If(this.valid.greaterThan(0).and(this.weight.greaterThan(0)).and(this.skyHistory.greaterThan(0.5)), () => {
          const histHere = this.history.sample(p).level(0).toVar()
          If(max(histHere.a, max(histHere.r, max(histHere.g, histHere.b))).greaterThan(0.0005), () => {
            const centerRawD = sampleDepthFn(p).toVar()
            If(centerRawD.greaterThanEqual(0.99995), () => {
              const viewPos = getViewPosition(p, centerRawD, this.camera.projInv).toVar()
              const viewSq = dot(viewPos, viewPos).toVar()
              const invSceneDist = inverseSqrt(max(viewSq, 1e-12)).toVar()
              const sceneDistance = viewSq.mul(invSceneDist).toVar()
              const viewRay = viewPos.mul(invSceneDist).toVar()
              const worldY = this.camera.camWorld.mul(vec4(viewRay, 0)).y.toVar()
              const rayLimit = cloudDeckRayLimit(sceneDistance, this.camera.camPos.y, this.slab.y, this.slab.z).toVar()
              const cloudDistance = cloudReprojectDistance(this.camera.camPos.y, worldY, this.slab.x, this.slab.y, this.slab.z).toVar()
              const distance = min(rayLimit, cloudDistance).toVar()
              const near = float(1).sub(smoothstep(CLOUD_NEAR_FROM, CLOUD_NEAR_TO, cloudDistance)).toVar()
              const decay = this.weight.mul(this.farSkyKeep).mul(float(1).sub(near)).toVar()
              If(decay.greaterThan(0.01), () => {
                const clip = this.camera.prevClipFromView.mul(vec4(viewRay.mul(distance), 1)).toVar()
                const prevUv = getScreenPositionFromClip(clip).toVar()
                const validUv = prevUv.x.greaterThanEqual(0).and(prevUv.y.greaterThanEqual(0))
                  .and(prevUv.x.lessThanEqual(1)).and(prevUv.y.lessThanEqual(1))
                If(clip.w.greaterThan(0).and(validUv), () => {
                  const previous = this.historyDepth.sample(prevUv).level(0).r.mul(depthRange).toVar()
                  const farPlane = linearDepth(float(1)).toVar()
                  If(sameSkyHistory(previous, farPlane), () => {
                    result.assign(this.history.sample(prevUv).level(0).mul(decay))
                  })
                })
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
