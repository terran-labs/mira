/**
 * The froxel volume (issue 403, stage 2a): the air from the camera out to 600 m as a grid of
 * cells of the view, lit where a lamp shines into it.
 *
 * What it adds to the picture: a vehicle's headlights scattering in the mist they shine
 * through, in three dimensions. The beam is bright where the mist is thick (a fog bank, valley
 * mist, the night's haze), thin in clear air and gone in none; it is cut off by nothing but
 * its own reach; and mist between the eye and the beam dims it. Until now a beam in mist was a
 * simulated cone on the lamp (vehicles/effects/cones.ts, the owner's choice of 18 November
 * 2026). With the volume on, the cones go dark and the volume draws the beams.
 *
 * How:
 *  - INJECT. One full-screen draw into a 2D atlas of the volume's slices (froxelGrid.ts). Each
 *    texel is a cell: its place in the world, the mist there by the profiles the scene's fog
 *    integrates (the height haze and the fog banks, fog.ts and fogMap.ts), and the lamps'
 *    light scattered toward the eye by a forward phase. The sample point inside each cell
 *    moves from frame to frame, and the cell is blended with where it was in the last frame's
 *    volume (the temporal reprojection): the blend hides the moving sample, and is let go
 *    where the light changed, so a swinging beam leaves no trail.
 *  - INTEGRATE. One draw into a second atlas: each cell holds the light gathered along the
 *    sight line from the camera to its far face, each slab's light dimmed by the mist in front.
 *  - LOOK UP. The post chain reads the second atlas at each pixel's distance and adds the
 *    light, faded to nothing over the last fifth of the volume's depth.
 *
 * With directional lighting enabled, the same cells also scatter the sky and the shadowed
 * sun or moon. Only additional mist attenuates the composite; material fog keeps its extinction.
 * The sun's glow is kept in a second, two channel output of the injection draw: how much of it a
 * sight line keeps depends on how much of the line is in shadow, which only the gathering knows.
 *
 * Costs: two small draws a frame and two half-float atlases (three targets with the history), and
 * with directional lighting a two channel atlas and its history.
 * Off (post.froxelFog 0, or a level whose post.froxelSlices is 0) nothing is built or drawn.
 * With no lamp lit the two draws are skipped and the lookup is one uniform test a pixel.
 */
import {
  ClampToEdgeWrapping, HalfFloatType, LinearFilter, Matrix4, Node, NodeMaterial, NodeUpdateType, QuadMesh, RGBAFormat, RGFormat, RenderTarget, RendererUtils,
  StorageTexture, Vector3, Vector4, type Camera, type Texture, type WebGPURenderer,
} from 'three/webgpu'
import {
  Break, Fn, If, Loop, acos, clamp, dot, exp, float, floor, fract, getViewPosition, globalId, int, inverseSqrt, ivec2, log, max, min, mix, outputStruct, property, texture,
  textureStore, smoothstep, uniform, uniformArray, uvec2, uv, vec2, vec3, vec4, wgslFn,
} from 'three/tsl'
import { enableF16, useShaderF16 } from '../../core/shaderF16'
import { deferTextureDispose } from '../../core/textureLifecycle'
import { curveFactor } from '../../world/curve'
import { hazeNow } from '../../world/weather/fog'
import { atmosphereValue } from '../../world/weather/params'
import type { FogBanksInput } from '../../world/weather/fog'
import { fogValleyFalloff } from '../../../shared/previewParams'
import {
  FROXEL_BLEND, FROXEL_FAR, FROXEL_HANDOFF, FROXEL_LAMPS, FROXEL_LAMP_DENSITY_CAP, FROXEL_LAMP_EMISSION_CAP,
  FROXEL_LAMP_EYE_FADE_FAR, FROXEL_LAMP_EYE_FADE_NEAR, FROXEL_NEAR, FROXEL_NO_WATER_CEIL, LAMP_ROOT, LAMP_SPREAD_KEEP,
  type FroxelGrid,
} from './froxelGrid'
import { froxelLampsNow } from './froxelLamps'
import { FroxelSun, froxelTurnCut, type FroxelSunInputs } from './froxelSun'
export type { FroxelSunInputs } from './froxelSun'
import { postFroxelLampGain, postFroxelLampForward } from './params'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

const LOG_SPAN = Math.log(FROXEL_FAR / FROXEL_NEAR)
/** Where in a cell the sample is taken, frame after frame: a low-discrepancy walk through its depth. */
const JITTER = [0.5, 0.25, 0.75, 0.125, 0.625, 0.375, 0.875, 0.0625]

const _idleMaterial = /*@__PURE__*/ new NodeMaterial()
const _quad = /*@__PURE__*/ new QuadMesh(_idleMaterial)
let _rendererState: unknown

const froxelLampAddF16 = wgslFn(`
fn froxelLampAddF16(
  acrossIn: f32, underCeilIn: f32, alongIn: f32, reachIn: f32, invR2In: f32,
  relIn: vec3<f32>, relSqIn: f32, toEyeIn: vec3<f32>, forwardIn: f32, lampColIn: vec3<f32>
) -> vec3<f32> {
  let across = f16(acrossIn);
  let underCeil = f16(underCeilIn);
  let t = 1.0h - f16(alongIn / max(reachIn, 1e-4));
  let spread = min(f16(invR2In * ${(LAMP_ROOT * LAMP_ROOT * LAMP_SPREAD_KEEP).toFixed(6)}) + f16(${(1 - LAMP_SPREAD_KEEP).toFixed(6)}), 1.0h);
  let cosine = f16(dot(relIn, toEyeIn) * inverseSqrt(max(relSqIn, 1e-6)));
  let phase = max(1.0h + f16(forwardIn) * cosine, 0.05h);
  let weight = across * across * t * t * spread * phase * underCeil;
  return vec3<f32>(vec3<f16>(min(lampColIn, vec3<f32>(60000.0))) * weight);
}
`)

export class FroxelFogNode extends Node {
  static get type(): string { return 'FroxelFogNode' }
  readonly isFroxelFogNode = true
  readonly updateBeforeType = NodeUpdateType.FRAME

  private readonly targets: [RenderTarget, RenderTarget]
  private readonly gathered: RenderTarget
  private readonly gatheredStorage: StorageTexture
  private readonly gatherCompute: N
  private read = 0
  private valid = false
  private frame = 0
  private lit = false

  private readonly injectMaterial = new NodeMaterial()
  private readonly gatherMaterial = new NodeMaterial()
  private readonly historyNode: N
  private readonly injectedNode: N
  /** The sun's glow (FroxelSun.glow): last frame's and this one's. Only with directional lighting. */
  private readonly glowHistoryNode?: N
  private readonly glowNode?: N
  private readonly outNode: N

  private readonly u = {
    projInv: uniform(new Matrix4()), camWorld: uniform(new Matrix4()), camPos: uniform(new Vector3()),
    /** Clip from world, for the last frame's camera: where a cell was. */
    prevViewFromWorld: uniform(new Matrix4()),
    /** Perspective projection terms (p00, p11, p20, p21) for fast view->NDC reprojection without a 2nd mat4 multiply. */
    prevProjParams: uniform(new Vector4(1, 1, 0, 0)),
    hasHistory: uniform(0), jitter: uniform(0.5),
    /** Precomputed exp((jitter - 0.5) * LOG_SPAN / slices) so distance = centre * jitterMul skips a second exp() per froxel. */
    jitterMul: uniform(1),
    haze: uniform(new Vector4(0, 1 / 70, 0, 0)), // density, 1 / height, sea, valley slope
    curve: uniform(new Vector4(0, 1e6, 0, 0)), // 1 / R, R, maxLampDist, 0
    weatherCam: uniform(new Vector4(0, 1, 0, 0)), // startHeight, exp(-startHeight), 0, 0
    gain: uniform(1), forward: uniform(0.25),
    lampCount: uniform(0),
  }
  private readonly lampPlace = Array.from({ length: FROXEL_LAMPS }, () => new Vector4())
  private readonly lampAim = Array.from({ length: FROXEL_LAMPS }, () => new Vector4(0, 0, 1, 0))
  private readonly lampLight = Array.from({ length: FROXEL_LAMPS }, () => new Vector4())
  private readonly lampPlaceU: N = uniformArray(this.lampPlace, 'vec4')
  private readonly lampAimU: N = uniformArray(this.lampAim, 'vec4')
  private readonly lampLightU: N = uniformArray(this.lampLight, 'vec4')
  /** 1 while there is light in the volume to look up. */
  readonly active = uniform(0)
  /** Probe only (#890): the neighbour rule, adjustable. */
  readonly edgeRule: N = uniform(new Vector4(4, 1, 0, 0))
  /** For tools and checks: lamps lit this frame, draws made so far, and the first lamp's place and light. */
  readonly stats = { lamps: 0, draws: 0, first: [0, 0, 0, 0, 0, 0, 0] }

  private readonly hazeState = { density: 0, height: 70, sea: 0 }
  private readonly prevView = new Matrix4()
  private readonly prevProj = new Matrix4()
  private readonly sun?: FroxelSun

  constructor(readonly grid: FroxelGrid, private readonly camera: Camera, private readonly banks: FogBanksInput | undefined, sunlight?: FroxelSunInputs) {
    super('float')
    if (sunlight) this.sun = new FroxelSun(sunlight)
    const opts = { depthBuffer: false, generateMipmaps: false, type: HalfFloatType, minFilter: LinearFilter, magFilter: LinearFilter, wrapS: ClampToEdgeWrapping, wrapT: ClampToEdgeWrapping }
    const cells = { ...opts, count: this.sun ? 2 : 1 }
    const a = new RenderTarget(grid.atlasWidth, grid.atlasHeight, cells), b = new RenderTarget(grid.atlasWidth, grid.atlasHeight, cells)
    this.gathered = new RenderTarget(grid.atlasWidth, grid.atlasHeight, opts)
    a.texture.name = 'Froxel light and mist A'; b.texture.name = 'Froxel light and mist B'
    this.gathered.texture.name = 'Froxel light gathered along the view'
    if (this.sun) {
      a.textures[1].format = b.textures[1].format = RGFormat
      a.textures[1].name = 'Froxel sun glow A'; b.textures[1].name = 'Froxel sun glow B'
      this.glowHistoryNode = texture(a.textures[1])
      this.glowNode = texture(b.textures[1])
    }
    this.targets = [a, b]
    this.gatheredStorage = new StorageTexture(grid.atlasWidth, grid.atlasHeight)
    this.gatheredStorage.type = HalfFloatType
    this.gatheredStorage.format = RGBAFormat
    this.gatheredStorage.minFilter = LinearFilter
    this.gatheredStorage.magFilter = LinearFilter
    this.gatheredStorage.wrapS = ClampToEdgeWrapping
    this.gatheredStorage.wrapT = ClampToEdgeWrapping
    this.gatheredStorage.generateMipmaps = false
    this.gatheredStorage.mipmapsAutoUpdate = false
    this.gatheredStorage.flipY = false
    this.gatheredStorage.name = 'Froxel light gathered compute atlas'
    this.historyNode = texture(a.texture)
    this.injectedNode = texture(b.texture)
    this.outNode = texture(this.gathered.texture)
    this.injectMaterial.name = 'Froxel inject'
    this.gatherMaterial.name = 'Froxel gather'
    this.injectMaterial.fragmentNode = this.injectGraph()
    this.gatherMaterial.fragmentNode = this.gatherGraph()
    this.gatherCompute = this.gatherComputeGraph()
  }

  get renderTargets(): RenderTarget[] { return [this.targets[0], this.targets[1], this.gathered] }

  /** The cell an atlas position is: (u, v) across the view and its slice index. */
  private cell(): { view: N; slice: N } {
    const g = this.grid
    const at = uv().mul(vec2(g.tilesX, g.tilesY)).toVar()
    const tile = floor(at).toVar()
    return { view: fract(at), slice: tile.y.mul(g.tilesX).add(tile.x) }
  }

  /** Where in an atlas a view position of a slice is read: half a texel inside its tile. */
  private atlasAt(view: N, slice: N): N {
    const g = this.grid
    const k = clamp(floor(slice), 0, g.slices - 1).toVar()
    const ty = floor(k.mul(1 / g.tilesX)).toVar()
    const tx = k.sub(ty.mul(g.tilesX))
    const inside = clamp(view, vec2(0.5 / g.width, 0.5 / g.height), vec2(1 - 0.5 / g.width, 1 - 0.5 / g.height))
    return vec2(tx, ty).add(inside).mul(vec2(1 / g.tilesX, 1 / g.tilesY))
  }

  private injectGraph(): N {
    const g = this.grid, u = this.u, banks = this.banks
    const sunOut = this.sun ? (property as N)('vec2', 'froxelSunGlow') : undefined
    const cellLight = Fn(() => {
      const out = vec4(0).toVar()
      sunOut?.assign(vec2(0))
      const { view, slice } = this.cell()
      If(slice.lessThan(g.slices - 0.5), () => {
        // The cell's sight line, and the point in it sampled this frame.
        const dirView = getViewPosition(view, float(1), u.projInv).normalize().toVar()
        const direction = u.camWorld.mul(vec4(dirView, 0)).xyz.toVar()
        const centre = float(FROXEL_NEAR).mul(exp(slice.add(0.5).mul(LOG_SPAN / g.slices))).toVar()
        const distance = centre.mul(u.jitterMul).toVar()
        // Its place in the flat world the lamps, the fog map and the heights are in: off the drawn
        // sphere under the camera (curve.ts), as the march does (volumetricFog.ts).
        // Hoist horizontal ray invariants once per froxel so both unbendAt(distance) and unbendAt(centre)
        // share one dot + inverseSqrt.
        const origin = u.camPos
        const dirHorizLen = float(0).toVar()
        const dirHorizUnit = vec2(0, 0).toVar()
        If(u.curve.x.greaterThan(0), () => {
          const horizSq = dot(direction.xz, direction.xz).max(1e-10).toVar()
          const invHoriz = inverseSqrt(horizSq).toVar()
          dirHorizLen.assign(horizSq.mul(invHoriz))
          dirHorizUnit.assign(direction.xz.mul(invHoriz))
        })
        const unbendAt = (dist: N) => {
          const outPos = vec3(origin.add(direction.mul(dist))).toVar()
          If(u.curve.x.greaterThan(0), () => {
            const across = dirHorizLen.mul(dist).toVar()
            const radialY = origin.y.add(u.curve.y).add(direction.y.mul(dist)).toVar()
            const lenSq = across.mul(across).add(radialY.mul(radialY)).max(1e-8).toVar()
            const invLen = inverseSqrt(lenSq).toVar()
            // Exact 4-term asin(s) polynomial for near froxels (s^2 < 0.0625, ~75% of slices, < 0.04 mm error at 195 m)
            // avoids acos() on the vast majority of froxel cells.
            const s = across.mul(invLen).toVar()
            const s2 = s.mul(s).toVar()
            const arc = float(0).toVar()
            If(s2.lessThan(0.0625), () => {
              arc.assign(s.mul(float(1).add(s2.mul(float(1 / 6).add(s2.mul(float(3 / 40).add(s2.mul(5 / 112))))))).mul(u.curve.y))
            }).Else(() => {
              arc.assign(acos(radialY.mul(invLen).clamp(-1, 1)).mul(u.curve.y))
            })
            outPos.assign((vec3 as N)(origin.x.add(dirHorizUnit.x.mul(arc)), lenSq.mul(invLen).sub(u.curve.y), origin.z.add(dirHorizUnit.y.mul(arc))))
          })
          return outPos
        }
        const world = unbendAt(distance).toVar()
        // The mist here: the height haze and, where one lies, the fog bank (as the march reads them).
        const above = max(world.y.sub(u.haze.z), 0).toVar()
        const sigma = float(0).toVar()
        If(u.haze.x.greaterThan(1e-7), () => { sigma.addAssign(u.haze.x.mul(exp(above.mul(u.haze.y).negate()))) })
        if (banks) {
          If(banks.detail.greaterThan(0.5).and(banks.weights.x.add(banks.weights.y).greaterThan(0)), () => {
            const bank = banks.map.sample(world.xz.mul(banks.invSize).add(0.5)).level(float(0)).toVar()
            const w1 = banks.weights.x.mul(bank.r).toVar()
            If(w1.greaterThan(1e-5), () => { sigma.addAssign(w1.mul(exp(above.div(banks.height.max(1)).negate()))) })
            const w2 = banks.weights.y.mul(bank.g).toVar()
            If(w2.greaterThan(1e-5), () => { sigma.addAssign(w2.mul(exp(max(above.sub(bank.b), 0).mul(u.haze.w)))) })
          })
        }
        let extra: N, lampDensity: N = sigma
        if (this.sun) {
          // Guard weather optical depth behind weatherSlope > 1e-12 and reuse CPU-precomputed camera startHeight / exp(-startHeight).
          If(this.sun.weatherSlope.greaterThan(1e-12), () => {
            const endHeight = above.mul(this.sun!.weatherInvHeight)
            const change = endHeight.sub(u.weatherCam.x).toVar()
            const endDensity = exp(endHeight.negate()).toVar()
            const level = change.abs().lessThan(0.001).toVar()
            const mean = level.select(endDensity, u.weatherCam.y.sub(endDensity).div(level.select(1, change)))
            sigma.addAssign(this.sun!.weatherSlope.mul(distance).mul(mean).mul(endDensity))
          })
          extra = this.mistAt(direction.y, centre).toVar()
          lampDensity = sigma.add(extra).toVar()
        }
        // Analytic headlight cones evaluated at the unjittered slab centre so Halton depth jitter
        // never hops across a stationary/slow cone wall and trips history discard into strobing (#508).
        const emission = vec3(0).toVar()
        If(u.lampCount.greaterThan(0.5).and(centre.greaterThan(FROXEL_LAMP_EYE_FADE_NEAR)).and(centre.lessThan(u.curve.z)).and(lampDensity.greaterThan(1e-7)), () => {
          const light = vec3(0).toVar()
          const lampWorld = unbendAt(centre).toVar()
          const toEye = direction.negate().toVar()
          Loop(FROXEL_LAMPS, ({ i }: { i: N }) => {
            If(float(i).greaterThanEqual(u.lampCount), () => { Break() })
            const place = this.lampPlaceU.element(i), aim = this.lampAimU.element(i), lampCol = this.lampLightU.element(i)
            const rel = lampWorld.sub(place.xyz).toVar()
            const along = dot(rel, aim.xyz).toVar()
            If(along.greaterThan(0).and(along.lessThan(place.w)), () => {
              const relSq = dot(rel, rel).toVar()
              const offSq = max(relSq.sub(along.mul(along)), 0).toVar()
              const radius = along.mul(aim.w).add(LAMP_ROOT).toVar()
              const invR2 = float(1).div(radius.mul(radius)).toVar()
              const across = float(1).sub(min(offSq.mul(invR2), 1)).toVar()
              If(across.greaterThan(0), () => {
                // Clip submerged lamps cleanly at their water ceiling (lampCol.w = 1e6 for dry-air lamps, #508).
                const underCeil = smoothstep(float(0), float(0.35), lampCol.w.sub(lampWorld.y)).toVar()
                If(underCeil.greaterThan(0.001), () => {
                  light.addAssign(Fn((_: unknown[], builder: N) => {
                    if (useShaderF16(builder)) {
                      enableF16(builder)
                      return froxelLampAddF16({
                        acrossIn: across, underCeilIn: underCeil, alongIn: along, reachIn: place.w, invR2In: invR2,
                        relIn: rel, relSqIn: relSq, toEyeIn: toEye, forwardIn: u.forward, lampColIn: lampCol.xyz,
                      })
                    }
                    const t = float(1).sub(along.div(place.w)).toVar()
                    const spread = min(invR2.mul(LAMP_ROOT * LAMP_ROOT * LAMP_SPREAD_KEEP).add(1 - LAMP_SPREAD_KEEP), 1)
                    // Forward scattering: brightest looking back along the beam toward the lamp.
                    const cosine = dot(rel, toEye).mul(inverseSqrt(max(relSq, 1e-6)))
                    const phase = float(1).add(u.forward.mul(cosine)).max(0.05)
                    return lampCol.xyz.mul(across.mul(across).mul(t).mul(t).mul(spread).mul(phase).mul(underCeil))
                  })())
                })
              })
            })
          })
          // Saturate mist density, ease beams away near the camera lens, and soft-cap summed lamp
          // radiance per cell so dense fog banks and oncoming headlights cannot white out (#673).
          const effectiveDensity = float(FROXEL_LAMP_DENSITY_CAP).mul(float(1).sub(exp(lampDensity.negate().mul(1 / FROXEL_LAMP_DENSITY_CAP))))
          const eyeFade = smoothstep(float(FROXEL_LAMP_EYE_FADE_NEAR), float(FROXEL_LAMP_EYE_FADE_FAR), centre)
          const rawLamp = light.mul(effectiveDensity).mul(u.gain).mul(eyeFade).toVar()
          const lampLum = dot(rawLamp, vec3(0.2126, 0.7152, 0.0722))
          emission.assign(rawLamp.div(float(1).add(lampLum.mul(1 / FROXEL_LAMP_EMISSION_CAP))))
        })
        if (this.sun) {
          const carrier = sigma.mul(this.reachWeight(centre)).toVar()
          emission.addAssign(this.sun.fill(carrier, extra))
          sunOut.assign(this.sun.glow(world, carrier, extra, centre.mul(LOG_SPAN / g.slices)))
        }
        const fresh: N = vec4(emission, sigma).toVar()
        out.assign(fresh)
        // Where this cell was in the last frame's volume, and the blend with it.
        // Derive NDC directly from `was` (4 FMAs) instead of a second mat4 multiply (prevClipFromWorld * drawn).
        If(u.hasHistory.greaterThan(0.5), () => {
          const drawn = vec4(origin.add(direction.mul(centre)), 1)
          const was = u.prevViewFromWorld.mul(drawn).xyz.toVar()
          const clipW = was.z.negate().toVar()
          If(clipW.greaterThan(1e-4), () => {
            const wasDistance = dot(was, was).max(1e-8).sqrt().toVar()
            const s = log(wasDistance.mul(1 / FROXEL_NEAR)).mul(g.slices / LOG_SPAN).sub(0.5).toVar()
            If(s.greaterThan(-0.5).and(s.lessThan(g.slices - 0.5)), () => {
              const invW = float(1).div(clipW).toVar()
              const ndcX = was.x.mul(u.prevProjParams.x).add(was.z.mul(u.prevProjParams.z)).mul(invW)
              const ndcY = was.y.mul(u.prevProjParams.y).add(was.z.mul(u.prevProjParams.w)).mul(invW)
              const prevView = vec2(ndcX.mul(0.5).add(0.5), ndcY.mul(-0.5).add(0.5)).toVar()
              If(prevView.x.greaterThan(0).and(prevView.x.lessThan(1)).and(prevView.y.greaterThan(0)).and(prevView.y.lessThan(1)), () => {
                const k = floor(max(s, 0)).toVar(), f = clamp(s.sub(k), 0, 1)
                const atNear = this.atlasAt(prevView, k).toVar(), atFar = this.atlasAt(prevView, min(k.add(1), g.slices - 1)).toVar()
                const last = (map: N): N => mix(map.sample(atNear).level(float(0)), map.sample(atFar).level(float(0)), f)
                const old: N = last(this.historyNode).toVar()
                // Let the history go where the light changed: a beam that swung away leaves no trail.
                const now = dot(fresh.rgb, vec3(1 / 3)), then = dot(old.rgb, vec3(1 / 3))
                const keep = (a: N, b: N): N => {
                  const change = clamp(a.sub(b).abs().div(max(max(a, b), 1e-6)), 0, 1).toVar()
                  return float(FROXEL_BLEND).add(change.mul(change).mul(1 - FROXEL_BLEND))
                }
                out.assign(mix(old, fresh, keep(now, then)))
                if (sunOut) {
                  const oldGlow: N = last(this.glowHistoryNode).xy.toVar()
                  sunOut.assign(mix(oldGlow, sunOut, keep(sunOut.x, oldGlow.x)))
                }
              })
            })
          })
        })
      })
      return out
    })()
    return sunOut ? outputStruct(cellLight, sunOut) : cellLight
  }

  private reachWeight(distance: N): N {
    const reach = this.sun!.reach
    return smoothstep(reach.mul(0.8), reach, distance).oneMinus()
  }

  /** Additional mist has its own scale height. Both passes evaluate it at the slab centre.
   * The rationalized radial height avoids subtracting two large radii near sea level. */
  private mistAt(vertical: N, distance: N, horizSq?: N): N {
    const u = this.u, sun = this.sun!
    const out = float(0).toVar()
    If(sun.mist.greaterThan(1e-7).and(distance.lessThan(sun.reach)), () => {
      const flatY = u.camPos.y.add(vertical.mul(distance)).toVar()
      const height = float(flatY).toVar()
      If(u.curve.x.greaterThan(0), () => {
        const h2 = horizSq ?? vertical.mul(vertical).oneMinus().max(0)
        const acrossSq = h2.mul(distance).mul(distance)
        const radial = flatY.add(u.curve.y)
        height.addAssign(acrossSq.div(radial.mul(radial).add(acrossSq).sqrt().add(radial).max(1)))
      })
      out.assign(sun.mist.mul(exp(height.sub(u.haze.z).max(0).negate().mul(sun.invHeight))).mul(this.reachWeight(distance)))
    })
    return out
  }

  private gatherGraph(): N {
    const g = this.grid
    return Fn(() => {
      const out = vec4(0, 0, 0, 1).toVar()
      const { view, slice } = this.cell()
      If(slice.lessThan(g.slices - 0.5), () => {
        const gatheredLight = vec3(0).toVar(), through = float(1).toVar()
        const extraDepth = this.sun ? float(0).toVar() : undefined
        const ray = this.sun ? this.u.camWorld.mul(vec4(getViewPosition(view, float(1), this.u.projInv).normalize(), 0)).xyz.toVar() : undefined
        const vertical = ray?.y, glow = this.sun ? vec3(0).toVar() : undefined
        const sunColor = this.sun?.toward(ray).toVar()
        const horizSq = vertical ? vertical.mul(vertical).oneMinus().max(0).toVar() : undefined
        const last = int(slice)
        const stepRatio = Math.exp(LOG_SPAN / g.slices)
        const halfRatio = Math.exp(LOG_SPAN / (2 * g.slices))
        const depthScale = stepRatio - 1
        const near = float(FROXEL_NEAR).toVar()
        Loop(g.slices, ({ i }: { i: N }) => {
          If(i.greaterThan(last), () => { Break() })
          const k = float(i)
          const at = this.atlasAt(view, k).toVar()
          const cell = this.injectedNode.sample(at).level(float(0)).toVar()
          // The slab's depth: the far end less the near, by the same exponential spacing.
          const depth = near.mul(depthScale).toVar()
          if (extraDepth) {
            const extra = this.mistAt(vertical, near.mul(halfRatio), horizSq).toVar()
            extraDepth.addAssign(extra.mul(depth))
            const extinction = cell.a.add(extra).toVar()
            const transmit = exp(extinction.mul(depth).negate()).toVar()
            // Integrate constant emission through the slab. For tiny optical depths,
            // use the limiting slab length to avoid cancellation in 1-exp(-tau).
            const length = extinction.mul(depth).lessThan(0.001).select(depth, transmit.oneMinus().div(extinction.max(1e-8)))
            const seen = through.mul(length).toVar()
            gatheredLight.addAssign(cell.rgb.mul(seen))
            this.sun!.gather(glow, this.glowNode.sample(at).level(float(0)).xy.mul(seen).toVar())
            through.mulAssign(transmit)
          } else {
            gatheredLight.addAssign(cell.rgb.mul(through).mul(depth))
            through.mulAssign(exp(cell.a.mul(depth).negate()))
          }
          near.mulAssign(stepRatio)
        })
        if (this.sun) gatheredLight.addAssign(sunColor.mul(this.sun.kept(glow)))
        out.assign(vec4(gatheredLight, extraDepth ? exp(extraDepth.negate()).oneMinus() : through))
      })
      return out
    })()
  }

  /**
   * Single-pass WebGPU compute prefix sum over depth slices: one thread per (x, y) view cell
   * walks slices 0..S-1 once in registers (O(W*H*S) instead of the fragment pass's O(W*H*S^2)).
   */
  private gatherComputeGraph(): N {
    const g = this.grid
    // Between them these four linear reads weigh the eight cells round one alike (`sharedShade`).
    // Only here: the fragment pass serves WebGL 2, whose shadow maps prove no shade (cascadeLight.ts).
    const ring = [[1, 0.5], [-0.5, 1], [-1, -0.5], [0.5, -1]].map(([dx, dy]) => vec2(dx / g.width, dy / g.height))
    const stepRatio = Math.exp(LOG_SPAN / g.slices)
    const halfRatio = Math.exp(LOG_SPAN / (2 * g.slices))
    const depthScale = stepRatio - 1
    const body: N = Fn(() => {
      const x = globalId.x.toVar(), y = globalId.y.toVar()
      If(x.lessThan(g.width).and(y.lessThan(g.height)), () => {
        const gatheredLight = vec3(0).toVar(), through = float(1).toVar()
        const extraDepth = this.sun ? float(0).toVar() : undefined
        const extraAlpha = this.sun ? float(0).toVar() : undefined
        const view = vec2(float(x).add(0.5).mul(1 / g.width), float(y).add(0.5).mul(1 / g.height))
        const ray = this.sun ? this.u.camWorld.mul(vec4(getViewPosition(view, float(1), this.u.projInv).normalize(), 0)).xyz.toVar() : undefined
        const vertical = ray?.y, glow = this.sun ? vec3(0).toVar() : undefined
        const wide = vec3(0).toVar()
        const sunColor = this.sun?.toward(ray).toVar()
        const horizSq = vertical ? vertical.mul(vertical).oneMinus().max(0).toVar() : undefined
        const near = float(FROXEL_NEAR).toVar()
        Loop(g.slices, ({ i }: { i: N }) => {
          const tx = i.mod(g.tilesX), ty = i.div(g.tilesX)
          const px = tx.mul(g.width).add(x).toVar(), py = ty.mul(g.height).add(y).toVar()
          const cell = this.injectedNode.load(ivec2(px, py)).level(0).toVar()
          const depth = near.mul(depthScale).toVar()
          if (extraDepth && extraAlpha) {
            const extra = this.mistAt(vertical, near.mul(halfRatio), horizSq).toVar()
            If(extra.greaterThan(0), () => {
              extraDepth.addAssign(extra.mul(depth))
              extraAlpha.assign(exp(extraDepth.negate()).oneMinus())
            })
            const extinction = cell.a.add(extra).toVar()
            const transmit = exp(extinction.mul(depth).negate()).toVar()
            const length = extinction.mul(depth).lessThan(0.001).select(depth, transmit.oneMinus().div(extinction.max(1e-8)))
            const seen = through.mul(length).toVar()
            gatheredLight.addAssign(cell.rgb.mul(seen))
            const cellGlow = this.glowNode.load(ivec2(px, py)).level(0).xy.toVar()
            If(cellGlow.y.greaterThan(0), () => {
              const around = ring.map(off => this.glowNode.sample(this.atlasAt(view.add(off), float(i))).level(float(0)).y).reduce((a: N, b: N) => a.add(b))
              cellGlow.y.assign(min(cellGlow.y, around.mul(this.edgeRule.x.div(ring.length)).sub(cellGlow.y.mul(this.edgeRule.y)).max(0)))
            })
            this.sun!.gather(glow, cellGlow.mul(seen).toVar())
            // Probe: the share kept is judged over a wide patch of the picture, the light itself cell by cell.
            If(this.edgeRule.z.greaterThan(0), () => {
              const mean = vec2(0).toVar()
              for (let a = 0; a < 4; a++) for (let b = 0; b < 4; b++) {
                const off = vec2((a - 1.5) / 96, (b - 1.5) / 54).mul(this.edgeRule.z)
                mean.addAssign(this.glowNode.sample(this.atlasAt(view.add(off), float(i))).level(float(0)).xy)
              }
              this.sun!.gather(wide, mean.mul(seen).mul(vec2(1 / 16, this.edgeRule.w.div(16))).toVar())
            })
            through.mulAssign(transmit)
          } else {
            gatheredLight.addAssign(cell.rgb.mul(through).mul(depth))
            through.mulAssign(exp(cell.a.mul(depth).negate()))
          }
          const total = this.sun ? gatheredLight.add(sunColor.mul(this.edgeRule.z.greaterThan(0).select(this.sun.keptBy(glow, wide), this.sun.kept(glow)))) : gatheredLight
          textureStore(this.gatheredStorage, uvec2(px, py), vec4(total, extraAlpha ?? through)).toWriteOnly()
          near.mulAssign(stepRatio)
        })
      })
    })()
    return body.compute([Math.ceil(g.width / 8), Math.ceil(g.height / 8), 1], [8, 8, 1])
  }

  updateBefore(frame: N): boolean | undefined {
    const renderer = frame.renderer as WebGPURenderer | null
    if (!renderer) return undefined
    const camera = this.camera, u = this.u
    const { lamps, count } = froxelLampsNow()
    const gain = Math.max(0, postFroxelLampGain.value)
    const air = this.sun ? Math.max(0, atmosphereValue()) : 1
    const covered = !!this.sun?.inputs.covered?.()
    const h = hazeNow(this.hazeState)
    this.sun?.update(air)
    const banks = this.banks
    const inAir = !this.sun || air > 0
    const scattering = this.sun && air > 0 && (h.density > 0 || this.sun.mist.value > 0 || this.sun.weatherSlope.value > 0 ||
      (banks && banks.detail.value > 0.5 && banks.weights.value.x + banks.weights.value.y > 0))
    const lit = !!(inAir && (count > 0 && gain > 0 || scattering))
    this.stats.lamps = count
    if (count > 0) { const l = lamps[0]; this.stats.first = [l.x, l.y, l.z, l.reach, l.r, l.g, l.b] }
    // Nothing shining: no draw. One more frame is drawn after the last lamp goes out, so the history clears.
    if (!lit && (!this.lit || this.sun) && !covered) {
      this.active.value = 0
      this.lit = false
      this.valid = false
      this.prevView.copy(camera.matrixWorldInverse); this.prevProj.copy(camera.projectionMatrix)
      return undefined
    }
    this.lit = lit
    this.active.value = inAir ? 1 : 0
    // Only reset whole-volume temporal history on genuine camera cuts (#508); per-cell reprojection
    // and adaptive change blending handle moving lamps cleanly without suspension-pitch strobing.
    if (this.sun && (covered || froxelTurnCut(camera.matrixWorld, this.prevView))) this.valid = false
    for (let i = 0; i < FROXEL_LAMPS; i++) {
      const l = lamps[i], on = i < count
      this.lampPlace[i].set(on ? l.x : 0, on ? l.y : 0, on ? l.z : 0, on ? l.reach : 0)
      this.lampAim[i].set(on ? l.dx : 0, on ? l.dy : 0, on ? l.dz : 1, on ? l.slope : 0)
      this.lampLight[i].set(on ? l.r : 0, on ? l.g : 0, on ? l.b : 0, on ? (l.waterY ?? FROXEL_NO_WATER_CEIL) : FROXEL_NO_WATER_CEIL)
    }
    u.lampCount.value = lit ? count : 0
    u.gain.value = gain
    u.forward.value = Math.min(0.95, Math.max(0, postFroxelLampForward.value))
    ;(u.projInv.value as Matrix4).copy(camera.projectionMatrixInverse)
    ;(u.camWorld.value as Matrix4).copy(camera.matrixWorld)
    const camPos = (u.camPos.value as Vector3).setFromMatrixPosition(camera.matrixWorld)
    let maxLampDist = 0
    if (lit && count > 0) {
      for (let i = 0; i < count && i < FROXEL_LAMPS; i++) {
        const l = lamps[i]
        const d = Math.hypot(l.x - camPos.x, l.y - camPos.y, l.z - camPos.z) + l.reach + 2
        if (d > maxLampDist) maxLampDist = d
      }
    }
    ;(u.prevViewFromWorld.value as Matrix4).copy(this.prevView)
    const pe = this.prevProj.elements
    ;(u.prevProjParams.value as Vector4).set(pe[0], pe[5], pe[8], pe[9])
    u.hasHistory.value = this.valid ? 1 : 0
    const jitter = JITTER[this.frame++ % JITTER.length]
    u.jitter.value = jitter
    u.jitterMul.value = Math.exp(((jitter - 0.5) * LOG_SPAN) / this.grid.slices)
    ;(u.haze.value as Vector4).set(h.density, 1 / Math.max(1, h.height), h.sea, -1 / Math.max(1, fogValleyFalloff.value))
    const cf = curveFactor()
    ;(u.curve.value as Vector4).set(cf, 1 / Math.max(cf, 1e-6), maxLampDist, 0)
    const startH = this.sun ? Math.max(0, camPos.y - h.sea) * this.sun.weatherInvHeight.value : 0
    ;(u.weatherCam.value as Vector4).set(startH, Math.exp(-startH), 0, 0)

    this.restoreTargets()
    _rendererState = RendererUtils.resetRendererState(renderer, _rendererState as never)
    const readTarget = this.targets[this.read], writeTarget = this.targets[1 - this.read]
    this.historyNode.value = readTarget.texture
    if (this.glowHistoryNode) this.glowHistoryNode.value = readTarget.textures[1]
    try {
      renderer.setRenderTarget(writeTarget)
      _quad.material = this.injectMaterial; _quad.name = 'Froxel inject'
      _quad.render(renderer)
      this.injectedNode.value = writeTarget.texture as Texture
      if (this.glowNode) this.glowNode.value = writeTarget.textures[1]
      const backend = (renderer as unknown as { backend?: { isWebGPUBackend?: boolean; device?: unknown } }).backend
      const useCompute = Boolean(
        backend?.isWebGPUBackend && backend.device &&
        typeof (renderer as unknown as { compute?: (node: unknown) => void }).compute === 'function',
      )
      if (useCompute) {
        renderer.setRenderTarget(null)
        ;(renderer as unknown as { compute: (node: unknown) => void }).compute(this.gatherCompute)
        this.outNode.value = this.gatheredStorage
      } else {
        renderer.setRenderTarget(this.gathered)
        _quad.material = this.gatherMaterial; _quad.name = 'Froxel gather'
        _quad.render(renderer)
        this.outNode.value = this.gathered.texture
      }
    } finally {
      _quad.material = _idleMaterial
      RendererUtils.restoreRendererState(renderer, _rendererState as never)
    }

    this.read = 1 - this.read
    this.valid = !covered
    this.stats.draws++
    this.prevView.copy(camera.matrixWorldInverse); this.prevProj.copy(camera.projectionMatrix)
    return undefined
  }

  /**
   * As a node it is 1: the lookup multiplies by it, which puts the volume in the picture's graph so
   * its two draws run before each frame. (A pass texture node would do that too, but it reads at the
   * screen's own position whatever it is asked, and the atlas came out tiled across the view.)
   */
  setup(): N { return float(1) }

  /** A parked post graph shrinks all of its render targets to one texel. */
  restoreTargets(): void {
    const { atlasWidth, atlasHeight } = this.grid
    if (
      this.gathered.width === atlasWidth && this.gathered.height === atlasHeight
      && this.targets[0].width === atlasWidth && this.targets[0].height === atlasHeight
      && this.targets[1].width === atlasWidth && this.targets[1].height === atlasHeight
    ) return
    for (const target of this.targets) target.setSize(atlasWidth, atlasHeight)
    this.gathered.setSize(atlasWidth, atlasHeight)
  }

  resetHistory(): void {
    this.valid = false
  }

  dispose(): void {
    this.sun?.dispose()
    deferTextureDispose(this.targets[0])
    deferTextureDispose(this.targets[1])
    deferTextureDispose(this.gathered)
    deferTextureDispose(this.gatheredStorage)
    this.injectMaterial.dispose(); this.gatherMaterial.dispose()
    this.gatherCompute?.dispose?.()
    super.dispose()
  }

  /**
   * The lamps' light gathered between the camera and `distance` metres along the view position
   * `at` (0 to 1): rgb to add to the picture. Faded to nothing over the volume's last fifth.
   */
  lookup(at: N, distance: N): N {
    const g = this.grid
    return Fn(() => {
      const out = vec3(0).toVar()
      If(this.active.greaterThan(0.5), () => {
        const d = clamp(distance, FROXEL_NEAR, FROXEL_FAR).toVar()
        // In slabs: a cell holds the light to its far face, so the faces either side of the pixel are blended.
        const c = log(d.mul(1 / FROXEL_NEAR)).mul(g.slices / LOG_SPAN).toVar()
        const k = floor(c).toVar(), f = c.sub(k)
        const far = this.outNode.sample(this.atlasAt(at, min(k, g.slices - 1))).level(float(0)).rgb.toVar()
        const near = vec3(0).toVar()
        If(k.greaterThan(0.5), () => { near.assign(this.outNode.sample(this.atlasAt(at, k.sub(1))).level(float(0)).rgb) })
        const t = clamp(d.sub(FROXEL_FAR * (1 - FROXEL_HANDOFF)).mul(1 / (FROXEL_FAR * FROXEL_HANDOFF)), 0, 1).toVar()
        out.assign(mix(near, far, f).mul(float(1).sub(t.mul(t).mul(float(3).sub(t.mul(2))))).mul(this as N))
      })
      return out
    })()
  }

  /** Premultiplied in-scattering and additional mist opacity up to the surface or the last slab.
   * Beyond the atlas the existing planetary fog continues; the light already crossed remains. */
  lookupVolume(at: N, distance: N): N {
    const slices = this.grid.slices
    const lastSlice = slices - 1
    return Fn(() => {
      const out = vec4(0).toVar()
      If(this.active.greaterThan(0.5), () => {
        // Sky and far-horizon pixels (distance >= FROXEL_FAR, ~45% of screen) always read the
        // final slab directly with f == 1: skip log(), floor(), the redundant near-slab fetch, and mix().
        If(distance.greaterThanEqual(FROXEL_FAR), () => {
          out.assign(this.outNode.sample(this.atlasAt(at, float(lastSlice))).level(float(0)).mul(this as N))
        }).Else(() => {
          const c = log(clamp(distance, FROXEL_NEAR, FROXEL_FAR).mul(1 / FROXEL_NEAR)).mul(slices / LOG_SPAN).clamp(0, slices).toVar()
          const k = floor(c).min(lastSlice).toVar()
          const f = c.sub(k).toVar()
          const far = this.outNode.sample(this.atlasAt(at, k)).level(float(0)).toVar()
          const near = vec4(0).toVar()
          If(k.greaterThan(0).and(f.lessThan(0.999)), () => {
            near.assign(this.outNode.sample(this.atlasAt(at, k.sub(1))).level(float(0)))
          })
          out.assign(mix(near, far, f).mul(this as N))
        })
      })
      return out
    })()
  }
}
