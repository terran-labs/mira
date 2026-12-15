import {
  AlwaysDepth, DepthTexture, HalfFloatType, NearestFilter, Node, NodeMaterial, NodeUpdateType,
  QuadMesh, RedFormat, RendererUtils, RenderTarget, UnsignedByteType, Vector2, Vector3, Vector4, WebGPUCoordinateSystem,
} from 'three/webgpu'
import {
  Fn, If, Loop, abs, clamp, dot, float, floor, fract, frameId, getScreenPositionFromClip, getViewPosition,
  inverseSqrt, max, min, mix, outputStruct, passTexture, property, screenCoordinate,
  select, smoothstep, texture, uniform, uv, vec2, vec4, wgslFn,
} from 'three/tsl'
import { enableF16, useShaderF16 } from '../../core/shaderF16'
import { curveFactor } from '../../world/curve'
import type { CloudInputs } from '../../world/Environment'
import { deckThickness, strataFor } from './cloudLook'
import type { CloudCheckerboard } from './cloudCheckerboard'
import { rgbToYCoCg, yCoCgToRgb } from './temporalColor'
import { cloudDeckRayLimit } from './cloudOrbit'
import { postCloudBase, postCloudBillow, postCloudClamp, postCloudDepth, postCloudFarSmooth, postCloudFreshSmooth, postCloudJitterTurn, postCloudSkyHistory, postCloudTemporalBlend, postCloudUpsample } from './params'

type N = any
type CameraNodes = { projInv: N; prevClipFromView: N; camPos: N; camWorld: N }
type HistoryOptions = { reduced?: boolean; countSamples?: boolean; checker?: CloudCheckerboard; distances?: N; chromaClamp?: boolean }

export function cloudLatticeCells(clouds: Pick<CloudInputs, 'scale' | 'worldSize'>): number {
  return Math.max(1, Math.round(clouds.worldSize * clouds.scale * (1 / 0.024)))
}

/** Translate the current cloud point back to the previous lookup in view space.
 * The march adds offset * 1000 to the field coordinate. Matching that coordinate
 * in the old field therefore adds the new offset minus the old one. Both the
 * atlas and lattice use the same number of cells across a world. */
export function cloudPreviousDisplacement(
  out: Vector3, clouds: Pick<CloudInputs, 'scale' | 'worldSize' | 'offset'>,
  previous: Vector2, cameraWorld: ArrayLike<number>,
): void {
  const meters = 1000 * Math.max(1, clouds.worldSize) / cloudLatticeCells(clouds)
  const x = (clouds.offset.x - previous.x) * meters
  const z = (clouds.offset.y - previous.y) * meters
  // Transpose the camera rotation. Its translation is already in prevClipFromView.
  out.set(cameraWorld[0] * x + cameraWorld[2] * z, cameraWorld[4] * x + cameraWorld[6] * z,
    cameraWorld[8] * x + cameraWorld[10] * z)
}

// One observation cannot carry more weight than the next one. Once enough
// samples have accumulated, the player's existing blend limit takes over.
export function cloudHistoryWeight(samples: N, limit: N): N {
  return min(limit, samples.div(samples.add(1)))
}

// A quarter resolution texel can land exactly between two scene pixels.
// Interpolated UVs and reconstructed taps then round in opposite directions,
// letting a sky sample through on rock. Start from the same integer cloud
// texel in all three passes and read the center of its chosen depth pixel.
export function cloudDepthUV(at: N, size: N, depth: N, smoothing: N): N {
  if (!smoothing) return at
  const full = vec2(depth.size())
  const pixel = floor(floor(at.mul(size)).add(0.5).mul(full).div(size))
  return select(smoothing.greaterThan(0), pixel.add(0.5).div(full), at)
}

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

export class CloudTemporal extends Node {
  static get type(): string { return 'CloudTemporal' }
  readonly updateBeforeType = NodeUpdateType.FRAME
  readonly outputTexture: N
  private readonly targets: RenderTarget[]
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
  private readonly history: N
  private readonly historyDepth: N
  private readonly historyCount: N
  private readonly wind: N
  private readonly previousOffset = new Vector2()
  private state = {}
  enabled = true
  private read = 0
  private initialized = false

  constructor(private readonly current: N, private readonly depth: N, private readonly camera: CameraNodes, private readonly scale: number, private readonly clouds: CloudInputs, private readonly options: HistoryOptions = {}) {
    super('vec4')
    const target = () => new RenderTarget(1, 1, { count: options.countSamples ? 2 : 1 })
    this.targets = [target(), target()]
    for (const rt of this.targets) {
      rt.texture.type = HalfFloatType
      rt.texture.generateMipmaps = false
      rt.depthTexture = new DepthTexture(1, 1)
      if (options.countSamples) {
        // Sample the count at the same texel as the depth rejection test.
        // Filtering it would import confidence across a newly exposed edge.
        const count = rt.textures[1]
        count.format = RedFormat
        count.type = UnsignedByteType
        count.minFilter = count.magFilter = NearestFilter
        count.generateMipmaps = false
      }
    }
    this.history = texture(this.targets[0].texture)
    this.wind = options.distances ? uniform(new Vector3()) : null
    this.historyCount = options.countSamples ? texture(this.targets[0].textures[1]) : null
    this.historyDepth = texture(this.targets[0].depthTexture!)
    this.outputTexture = passTexture(this as never, this.targets[1].texture)
    this.material.name = 'Cloud temporal resolve'
    this.material.depthFunc = AlwaysDepth
  }

  resetHistory(): void { this.initialized = false }

  updateBefore(frame: N): undefined {
    if (!this.enabled) return
    const renderer = frame.renderer
    renderer.getDrawingBufferSize(this.size)
    const w = Math.max(1, Math.floor(this.size.x * this.scale)), h = Math.max(1, Math.floor(this.size.y * this.scale))
    let resized = false
    for (const rt of this.targets) {
      if (rt.width !== w || rt.height !== h) { rt.setSize(w, h); resized = true }
    }
    if (resized) {
      this.resetHistory()
      ;(this.invSize.value as Vector2).set(1 / w, 1 / h)
    }
    const previous = this.targets[this.read], next = this.targets[1 - this.read]
    const strata = strataFor(this.clouds.look ?? 2, this.clouds.atmosphere)
    const base = postCloudBase.value * (0.5 + this.clouds.elevation), thick = deckThickness(postCloudDepth.value, strata, postCloudBillow.value)
    this.altitude.value = base + thick * 0.5
    ;(this.slab.value as Vector3).set(base, base + thick, curveFactor())
    this.valid.value = Number(this.initialized)
    if (this.wind) {
      if (this.initialized) cloudPreviousDisplacement(this.wind.value, this.clouds, this.previousOffset, this.camera.camWorld.value.elements)
      else this.wind.value.set(0, 0, 0)
    }
    this.weight.value = postCloudTemporalBlend.value
    this.gamma.value = postCloudClamp.value
    this.skyHistory.value = postCloudSkyHistory.value
    this.freshSmooth.value = postCloudFreshSmooth.value
    this.farSmooth.value = postCloudFarSmooth.value
    const pe = (this.camera.projInv.value as { elements: ArrayLike<number> }).elements
    ;(this.depthProj.value as Vector4).set(pe[10], pe[11], pe[14], pe[15])
    this.history.value = previous.texture
    this.historyDepth.value = previous.depthTexture
    if (this.historyCount) this.historyCount.value = previous.textures[1]
    this.state = RendererUtils.resetRendererState(renderer, this.state as never)
    try {
      renderer.setRenderTarget(next)
      this.quad.render(renderer)
      this.outputTexture.value = next.texture
      if (this.wind) this.previousOffset.set(this.clouds.offset.x, this.clouds.offset.y)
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
    const { checker, distances, chromaClamp } = this.options
    // The transform is linear. Convert the sum once, but each tap before
    // squaring. Alpha retains its own mean and variance in either space.
    const channels = (c: N): N => chromaClamp ? vec4(rgbToYCoCg(c.rgb), c.a).toVar() : c
    const squared = (c: N): N => {
      const value = channels(c)
      return value.mul(value)
    }
    const smoothing = this.options.reduced ? uniform(0).onRenderUpdate(() => postCloudUpsample.value) : null
    const sampleDepthFn = (at: N) => {
      const tap = smoothing ? cloudDepthUV(at, checker?.size ?? vec2(this.current.size()), this.depth, smoothing) : at
      return this.depth.sample(tap).level(0).r
    }
    // Keep depthNode and fragmentNode self-contained (never call .toVar() in outer Node.setup()):
    // outer .toVar() statements attach to the caller's RenderPipeline flow and leak dead full-res
    // depth textureLoad + linearDepth work onto every screen pixel of the composite pass.
    this.material.depthNode = linearDepth(sampleDepthFn(uv())).mul(invDepthRange)
    const samples = this.historyCount ? property('float') : null
    const resolve = Fn((_: unknown[], fragBuilder: N) => {
      const useF16 = useShaderF16(fragBuilder)
      if (useF16) enableF16(fragBuilder)
      const p = uv().toVar()
      const packedSize: N = checker ? vec2(this.current.size()).toVar() : null
      const pixel: N = checker ? floor(p.mul(checker.size)).toVar() : null
      const tile: N = checker ? floor(pixel.mul(0.5)).toVar() : null
      const center: N = checker ? tile.add(0.5).div(packedSize).toVar() : p
      const ray: N = checker ? checker.ray(tile).toVar() : null
      const fresh: N = checker ? ray.x.equal(pixel.x).and(ray.y.equal(pixel.y)).toVar() : null
      const now = this.current.sample(center).level(0).toVar()
      // The packed tile's own ray can be on the far side of a silhouette.
      const result: N = checker ? vec4(0).toVar() : now.toVar()
      // Clear air cannot lend weight to a cloud that moves into it.
      if (samples) samples.assign(0)
      // 4 half-texel bilinear taps cover all 9 texels of the 3x3 neighborhood with weight >= 0.25 each.
      // Because premultiplied cloud RGBA is strictly non-negative, a zero peak guarantees all 9 texels
      // are empty (~75-85% of screen: foreground terrain and clear sky), skipping depth reads,
      // getViewPosition, cloudReprojectDistance, prevClipFromView, historyDepth, and all 3x3 taps.
      const step: N = checker ? vec2(1).div(packedSize).toVar() : this.invSize.toVar()
      const half = step.mul(0.5).toVar()
      const q00 = this.current.sample(center.add(vec2(half.x.negate(), half.y.negate()))).level(0)
      const q10 = this.current.sample(center.add(vec2(half.x, half.y.negate()))).level(0)
      const q01 = this.current.sample(center.add(vec2(half.x.negate(), half.y))).level(0)
      const q11 = this.current.sample(center.add(vec2(half.x, half.y))).level(0)
      const qPeak: N = max(max(q00, q10), max(q01, q11)).toVar()
      If(max(qPeak.a, max(qPeak.r, max(qPeak.g, qPeak.b))).greaterThan(0.00001), () => {
        const centerRawD = sampleDepthFn(p).toVar()
        const centerLin = linearDepth(centerRawD).toVar()
        const centerSky = centerRawD.greaterThanEqual(0.99995).toVar()
        const slopeTol = max(4, centerLin.mul(0.15)).toVar()
        const lo = checker ? null : p.sub(step).toVar()
        const hi = checker ? null : p.add(step).toVar()
        // The dense march always has a valid center tap. The packed march
        // must depth check all nine, including the tile that owns this ray.
        const sum: N = checker ? vec4(0).toVar() : now.mul(4).toVar()
        const squares: N = checker ? vec4(0).toVar() : squared(now).mul(4).toVar()
        const count = float(checker ? 0 : 4).toVar()
        const distanceSum = checker && distances ? vec2(0).toVar() : null
        Loop(checker ? 9 : 8, ({ i }) => {
          let tapUv: N, depthUv: N, w: N
          if (checker) {
            // The last tile can be one pixel wide. Measure spacing in the
            // original grid and match depth to the ray the march drew.
            const row = floor(float(i).div(3))
            const offset = vec2(float(i).sub(row.mul(3)), row).sub(1)
            const neighbor = clamp(tile.add(offset), vec2(0), packedSize.sub(1)).toVar()
            const source = checker.ray(neighbor).toVar()
            const tent = vec2(4).sub(abs(source.sub(pixel))).toVar()
            w = tent.x.mul(tent.y).mul(0.25).toVar()
            tapUv = neighbor.add(0.5).div(packedSize)
            depthUv = source.add(0.5).div(checker.size)
          } else {
            // The separable [1,2,1] tent cancels the dense march's 2x2 jitter.
            const isMidX = i.equal(1).or(i.equal(6))
            const isMidY = i.equal(3).or(i.equal(4))
            const tx = select(i.equal(0).or(i.equal(3)).or(i.equal(5)), lo!.x, select(isMidX, p.x, hi!.x))
            const ty = select(i.lessThan(3), lo!.y, select(i.lessThan(5), p.y, hi!.y))
            w = select(isMidX.or(isMidY), float(2), float(1)).toVar()
            tapUv = depthUv = vec2(tx, ty).toVar()
          }
          const tapD = sampleDepthFn(depthUv).toVar()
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
            if (distanceSum) {
              // Skipped rays borrow distance only from depth compatible deck taps.
              const d = distances.sample(tapUv).level(0).r.toVar()
              const share = select(d.greaterThan(0), tap.a.mul(w), float(0))
              distanceSum.addAssign(vec2(d, 1).mul(share))
            }
          })
        })
        const invCount = float(1).div(checker ? max(count, 0.25) : count).toVar()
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
          const local = checker ? select(fresh, now, mean) : now
          const spatial = mix(local, mean, max(near.mul(CLOUD_NEAR_SMOOTH), this.farSmooth)).toVar()
          // Without history (below), this frame is shown as it is. Its raw march carries the 2x2 phase
          // stipple, which the tent mean cancels exactly: sky newly in view, at the edge of the screen or
          // behind something that moved, shows the mean instead (issue 709).
          result.assign(mix(spatial, mean, this.freshSmooth))
          // A fresh observation starts a new history. Interpolation counts for zero.
          if (samples) samples.assign(checker ? select(fresh, float(1), float(0)) : float(1))
          If(this.valid.greaterThan(0).and(this.weight.greaterThan(0)), () => {
          let previousPoint = viewRay.mul(distance)
          if (distances) {
            let meters = distances.sample(center).level(0).r
            if (distanceSum) meters = select(fresh, meters, distanceSum.x.div(distanceSum.y.max(1e-5)))
            const measured = meters.greaterThan(0).toVar()
            const moved = viewRay.mul(min(rayLimit, meters)).add(this.wind)
            previousPoint = select(measured, moved, previousPoint)
            // Wind only moves the deck. Compare terrain depth at the original point.
            If(measured, () => { reusedScenePos.assign(0) })
          }
          const clip = this.camera.prevClipFromView.mul(vec4(previousPoint, 1)).toVar()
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
              let weight: N = this.weight
              let current = spatial
              let proximity: N = near
              if (samples) {
                const prior = floor(this.historyCount.sample(prevUv).level(0).r.mul(255).add(0.5)).toVar()
                samples.assign(min(prior.add(samples), 255))
                weight = cloudHistoryWeight(prior, this.weight)
                current = select(prior.greaterThan(0), spatial, result)
                if (checker) {
                  // Carry clamped history through skipped frames. A neighboring
                  // ray is a fallback, never an independent observation.
                  const carry = fresh.not().and(prior.greaterThan(0))
                  weight = select(carry, float(1), weight)
                  proximity = select(carry, float(0), near)
                }
              }
              const histSample = channels(this.history.sample(prevUv).level(0))
              const source = channels(current)
              let blended: N
              if (useF16) {
                blended = cloudTemporalResolveF16({
                  spatialIn: source, sumIn: channels(sum), sqIn: squares, countIn: count,
                  histIn: histSample, nearIn: proximity, weightIn: weight, gammaIn: this.gamma,
                })
              } else {
                const history = clipCloudHistory(histSample, channels(mean), squares.mul(invCount), this.gamma)
                blended = mix(source, history, weight.mul(float(1).sub(proximity.mul(1 - CLOUD_NEAR_KEEP))))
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
    this.material.fragmentNode = samples ? outputStruct(resolve, samples.div(255)) : resolve
    return this.outputTexture
  }

  dispose(): void {
    for (const rt of this.targets) rt.dispose()
    this.material.dispose()
    super.dispose()
  }
}
