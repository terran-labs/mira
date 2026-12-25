/**
 * Sun-projected 2D volumetric cloud shadow map (Slice B of Moonshot B, `weather.cloudShadowMap`).
 *
 * Off by default (`weather.cloudShadowMap = false`): when off, this pass is neither allocated nor
 * rendered and `cloudShadow.ts` emits the exact single-slice shader from `30b335fdd`.
 *
 * When enabled, marches 4 (mobile, 256^2) or 6 (desktop, 512^2) Beer-Lambert vertical steps across
 * the active Look 2 cloud slab (`columnExtremes` / `deckSlab`), matching `cloudStrata.ts`'s Look 2
 * density field (column base/top spread, `noiseOffset` warp + weather warp + wind lean, vertical
 * sheet/tower scaling, Worley crease cut, edge smoothstep, `weather.cloudDensity`, height grading,
 * and slanted sun path length `stepThickness / max(lightY, SHADOW_SUN_FLOOR) * SUN_EXTINCTION`).
 * Stores per world texel on the slab bottom plane `deckBase + slabLow * thickness`:
 *   - R: integrated Beer-Lambert optical attenuation `1 - exp(-tau)` in [0, 1]
 *   - G: normalized lowest cloud base height fraction inside the active slab [0, 1]
 *   - B: normalized highest cloud top height fraction inside the active slab [0, 1]
 *   - A: 1
 *
 * Weather-read seam (#954): on `30b335fdd` and on `feat/954-weather-pass` (where the travelling-
 * weather blend is drawn into `weatherMap.texture` inside `prepareReflections`), this binds the
 * single live `weatherMap.texture` via `syncWeatherTexture()`. When `feat/954-weather-pass` merges,
 * update only the lift-scaling line in `update()` from `weatherAmt * LIFT_COVER * min(planetCover, 1)`
 * to `liftScale(weatherAmt, safePlanetCover, safeCover)` to match `cloudShadow.ts`.
 *
 * Shared cloud constants: `PROFILE_CUT` (0.45), `CREASE_CUT` (0.6), and `SUN_EXTINCTION` (0.025)
 * mirror `src/fx/post/cloudStrata.ts` (kept local here so `cloudStrata.ts` stays untouched on
 * `30b335fdd`; import directly from `cloudStrata.ts` once `feat/954-same-sky` lands).
 *
 * Draw schedule: drawn once per frame inside `Environment.prepareWorldDraw` (after
 * `prepareReflections`) amortized 1 quadrant/frame via `scissorTest`, with zero GPU work when
 * `strength === 0` (night / airless / shadows off). Full-map redraws happen only on initial draw,
 * world change, sun-angle jump, `weatherMap.layout` clock jump, covered warmup (`discover`), or
 * paused capture (`prepareWorldCapture`).
 *
 * In-play toggle note: switching `weather.cloudShadowMap` in play rebuilds the sun light (ground
 * and vehicles) and water immediately; lit fog inside `PostChain` keeps the prior shade variant
 * until the post graph next rebuilds (a page started with the setting on uses the map in fog).
 */
import {
  LinearFilter, NoBlending, NodeMaterial, QuadMesh, RenderTarget, RendererUtils,
  RepeatWrapping, UnsignedByteType, Vector2, Vector3, Vector4,
} from 'three/webgpu'
import {
  Fn, If, Loop, clamp, exp, float, max, min, mix, positionWorld, renderGroup,
  sin, smoothstep, texture, texture3D, time, uniform, uv, vec2, vec3, vec4, wgslFn,
} from 'three/tsl'
import { enableF16, useShaderF16 } from '../../core/shaderF16'
import { deferTextureDispose } from '../../core/textureLifecycle'
import { bakedCloudAtlas, blankCloudVolume } from '../../fx/post/cloudAtlas'
import {
  BASE_DIP, BASE_LIFT, OROGRAPHIC_DIP, SHEET_FLATTEN, SHELF_FROM, SHELF_SPAN,
  TOWER_RISE, TOWER_STRETCH, WEATHER_WARP, WIND_LEAN, columnSpan, deckSlab, noiseOffset,
  noiseVertical, warpTiles,
} from '../../fx/post/cloudColumns'
import { COVER_FILL, COVER_MOST, KIND_TOP, LIFT_COVER, MOIST_TOP, atlasTiles, localCover } from '../../fx/post/cloudLook'
import { neutralWeatherTexture, sampleWeatherMap, type WeatherMapData, type WeatherSample } from './weatherMap'
import {
  SHADOW_DECK_SHARE, SHADOW_SOFT, SHADOW_SUN_FLOOR, cloudShade, cloudShadowReach,
  cloudShadowStrength, setCloudShadowMapTexture, type CloudShadowFrame,
} from './cloudShadow'

type N = any

export const CLOUD_SHADOW_MAP_MOBILE = 256
export const CLOUD_SHADOW_MAP_DESKTOP = 512
export const CLOUD_SHADOW_STEPS_MOBILE = 4
export const CLOUD_SHADOW_STEPS_DESKTOP = 6

// Mirrors cloudStrata.ts (not yet exported on 30b335fdd; import directly once feat/954-same-sky merges).
export const SHADOW_PROFILE_CUT = 0.45
export const SHADOW_CREASE_CUT = 0.6
export const SHADOW_SUN_EXTINCTION = 0.025

export function cloudShadowMapSize(profile: 'mobile' | 'desktop'): number {
  return profile === 'mobile' ? CLOUD_SHADOW_MAP_MOBILE : CLOUD_SHADOW_MAP_DESKTOP
}

export function cloudShadowMapSteps(profile: 'mobile' | 'desktop'): number {
  return profile === 'mobile' ? CLOUD_SHADOW_STEPS_MOBILE : CLOUD_SHADOW_STEPS_DESKTOP
}

/** Exact non-overlapping quadrant scissor box (x, y, width, height) for quadrant index 0..3. */
export function cloudShadowQuadrant(index: number, size: number): { x: number; y: number; width: number; height: number } {
  const q = (index | 0) & 3
  const half = Math.max(1, Math.floor(size * 0.5))
  const x = (q & 1) ? half : 0
  const y = (q & 2) ? half : 0
  const width = (q & 1) ? size - half : half
  const height = (q & 2) ? size - half : half
  return { x, y, width, height }
}

/**
 * Sample cloud-occluded direct sunlight visibility in [0, 1] at a 3D world position.
 * Delegates to `cloudShade(worldPos)` so lit fog (`froxelSun.ts`) automatically uses the single
 * 2D shadow map when `weather.cloudShadowMap` is enabled and legacy single-slice shade when off.
 */
export function sampleCloudShadowMapVisibility(worldPos: N = positionWorld): N {
  return cloudShade(worldPos)
}

/** Extended frame inputs for the projected 2D shadow map. */
export interface CloudShadowMapFrame extends CloudShadowFrame {
  weatherVersion?: number
  /** `weatherMap.layout`: increments on clock jumps / relayouts even when version stays steady. */
  weatherLayout?: number
  /** `post.cloudBaseSpread` (0 flat slab, 1 full weather-driven column height spread). */
  spread?: number
  /** `post.cloudBreakup` (0 none, 1 full warp + weather warp + wind lean + vertical stretch). */
  breakup?: number
  /** `weather.cloudDensity` (default 0.4). */
  density?: number
  usualKind?: number
  anvilScale?: number
}

const cloudShadowColF16 = wgslFn(`
fn cloudShadowColF16(
  weatherIn: vec4<f32>, hIn: f32,
  shadeParams: vec4<f32>, deckParams: vec4<f32>
) -> vec4<f32> {
  let wv = vec4<f16>(weatherIn);
  let h = f16(hIn);
  let weatherAmt = f16(shadeParams.w);
  let kind = mix(f16(deckParams.y), wv.g, weatherAmt);
  let k2 = kind * 2.0h;
  let cumulusShare = clamp(k2, 0.0h, 1.0h);
  let tower = clamp(k2 - 1.0h, 0.0h, 1.0h);
  let sheet = 1.0h - cumulusShare;
  let top0 = min(1.0h, mix(f16(${KIND_TOP.sheet}), f16(${KIND_TOP.cumulus}), cumulusShare)
    + tower * f16(${KIND_TOP.tower - KIND_TOP.cumulus})
    + wv.b * f16(${MOIST_TOP}) * weatherAmt);
  let sp = f16(deckParams.x);
  let liftAmt = wv.a * weatherAmt;
  let rawShift = sp * ((cumulusShare - tower) * (1.0h - wv.b) * f16(${BASE_LIFT})
    - sheet * (wv.b * 0.6h + 0.4h) * f16(${BASE_DIP})
    - liftAmt * (wv.b * 0.65h + 0.35h) * f16(${OROGRAPHIC_DIP}));
  let shift = clamp(rawShift, -sp * f16(${BASE_DIP}), sp * f16(${BASE_LIFT}));
  let rise = sp * tower * f16(${TOWER_RISE});
  let hb = h - shift;
  let top = top0 + rise;
  if (hb <= 0.0h || hb >= top) { return vec4<f32>(-1.0, 0.0, 0.0, f32(kind)); }
  let baseLocal = f16(shadeParams.x) + wv.r * f16(shadeParams.y) + wv.a * f16(shadeParams.z);
  if (baseLocal + kind * f16(deckParams.z) <= 0.004h) { return vec4<f32>(-1.0, 0.0, 0.0, f32(kind)); }
  let w = hb / max(top, 0.01h);
  let t0 = clamp(hb * 12.5h, 0.0h, 1.0h);
  let t1 = clamp((w - 0.35h) * ${(1 / 0.65).toFixed(6)}h, 0.0h, 1.0h);
  let profile = (t0 * t0 * (3.0h - t0 * 2.0h)) * (1.0h - t1 * t1 * (3.0h - t1 * 2.0h));
  let ts = clamp((hb - rise - f16(${SHELF_FROM})) * ${(1 / SHELF_SPAN).toFixed(6)}h, 0.0h, 1.0h);
  let shelf = ts * ts * (3.0h - ts * 2.0h);
  let local = clamp(baseLocal + shelf * kind * f16(deckParams.z), 0.0h, f16(${COVER_MOST}));
  if (profile * local <= 0.004h) { return vec4<f32>(-1.0, 0.0, 0.0, f32(kind)); }
  let need = 1.0h - local * f16(${COVER_FILL}) + (1.0h - profile) * f16(${SHADOW_PROFILE_CUT});
  if (need >= f16(${1 + SHADOW_CREASE_CUT * 0.5})) { return vec4<f32>(-1.0, 0.0, 0.0, f32(kind)); }
  return vec4<f32>(f32(need), f32(w), f32(hb), f32(kind));
}
`)

const cloudShadowDensityF16 = wgslFn(`
fn cloudShadowDensityF16(shapeIn: vec4<f32>, needIn: f32, wIn: f32, hbIn: f32, densityIn: f32) -> f32 {
  let sh = vec4<f16>(shapeIn);
  let need = f16(needIn);
  if (sh.r + f16(${SHADOW_CREASE_CUT * 0.5}) <= need) { return 0.0; }
  let cells3 = dot(sh.gba, vec3<f16>(0.625h, 0.25h, 0.125h));
  let body = sh.r - (1.0h - cells3) * f16(${SHADOW_CREASE_CUT}) + f16(${SHADOW_CREASE_CUT * 0.5});
  if (body <= need) { return 0.0; }
  let edge = f16(wIn) * 0.03h + 0.025h;
  let t = clamp((body - need) / max(edge, 1e-4h), 0.0h, 1.0h);
  let dense = t * t * (3.0h - t * 2.0h);
  return f32(dense * f16(densityIn) * (min(f16(hbIn), 1.0h) * 0.6h + 0.7h));
}
`)

const _reach = { x: 0, z: 0 }

export class CloudShadowMap {
  readonly profile: 'mobile' | 'desktop'
  readonly size: number
  readonly steps: number
  readonly renderTarget: RenderTarget
  private readonly material = new NodeMaterial()
  private readonly quad = new QuadMesh(this.material)
  private readonly weatherTexNode: N = texture(neutralWeatherTexture())
  private readonly shapeTexNode: N = texture3D(blankCloudVolume())
  private readonly uReach = uniform(new Vector2(0, 0)).setGroup(renderGroup) as N
  private readonly uWorld = uniform(new Vector4(2048, 1 / 2048, 1 / 500, 160)).setGroup(renderGroup) as N
  private readonly uDrift = uniform(new Vector2(0, 0)).setGroup(renderGroup) as N
  /** (turnBase, turnRate, invSunSin = 1 / max(lightY, SHADOW_SUN_FLOOR), deckDensity). */
  private readonly uClock = uniform(new Vector4(0, 0, 1, 0.4)).setGroup(renderGroup) as N
  private readonly uShade = uniform(new Vector4(0, 0, 0, 1)).setGroup(renderGroup) as N
  /** (spread, usualKind, anvilScale, active). */
  private readonly uDeck = uniform(new Vector4(0.95, 0.5, 0.12, 1)).setGroup(renderGroup) as N
  /** (slabLow, slabSpan, warpTiles, breakup). */
  private readonly uSlab = uniform(new Vector4(0, 1, 0, 1)).setGroup(renderGroup) as N
  private state = {}
  private quadrant = 0
  private hasDrawn = false
  private lastSunX = Number.NaN
  private lastSunY = Number.NaN
  private lastSunZ = Number.NaN
  private lastWorldSize = -1
  private lastWeatherVersion = -1
  private lastWeatherLayout = -1
  private _fullDrawCount = 0
  private _quadrantDrawCount = 0
  private _lastQuadrant = -1
  private disposed = false

  constructor(profile: 'mobile' | 'desktop' = 'desktop') {
    this.profile = profile
    this.size = cloudShadowMapSize(profile)
    this.steps = cloudShadowMapSteps(profile)
    this.renderTarget = new RenderTarget(this.size, this.size, {
      type: UnsignedByteType,
      minFilter: LinearFilter,
      magFilter: LinearFilter,
      wrapS: RepeatWrapping,
      wrapT: RepeatWrapping,
      depthBuffer: false,
      stencilBuffer: false,
      generateMipmaps: false,
    })
    this.renderTarget.texture.name = `Cloud projected shadow map (${this.size}x${this.size})`
    this.material.name = `Cloud shadow map projection (${profile})`
    this.material.depthTest = false
    this.material.depthWrite = false
    this.material.blending = NoBlending
    this.material.toneMapped = false
    this.buildMaterial()
  }

  get texture() { return this.renderTarget.texture }

  /** Current `spread` value uploaded to the GPU projection pass (for tests). */
  get currentSpread(): number { return (this.uDeck.value as Vector4).x }

  /** Total full-map draws executed by `update()` (for amortization tests). */
  get fullDrawCount(): number { return this._fullDrawCount }

  /** Total single-quadrant draws executed by `update()` (for amortization tests). */
  get quadrantDrawCount(): number { return this._quadrantDrawCount }

  /** Most recent quadrant index (0..3) drawn by an amortized pass, or -1 if none yet. */
  get lastQuadrant(): number { return this._lastQuadrant }

  private buildMaterial(): void {
    const steps = this.steps
    const invSteps = 1 / steps
    const weatherTex = this.weatherTexNode
    const shapeTex = this.shapeTexNode
    const uReach = this.uReach
    const uWorld = this.uWorld
    const uDrift = this.uDrift
    const uClock = this.uClock
    const uShade = this.uShade
    const uDeck = this.uDeck
    const uSlab = this.uSlab

    this.material.fragmentNode = Fn((_: unknown[], builder: N) => {
      const useF16 = useShaderF16(builder)
      if (useF16) enableF16(builder)
      const p = uv()
      const worldSize = uWorld.x
      const invWorld = uWorld.y
      const tileScale = uWorld.z
      const thickness = uWorld.w
      const baseXZ = p.sub(0.5).mul(worldSize).toVar()
      const active = uDeck.w
      const out = vec4(0, 1, 0, 1).toVar()

      If(active.greaterThan(0.001), () => {
        const trans = float(1).toVar()
        const baseFrac = float(1).toVar()
        const topFrac = float(0).toVar()
        const turnOffset = uClock.x.add((time as N).mul(uClock.y)).toVar()
        const invSunSin = uClock.z
        const deckDensity = uClock.w
        const slabLow = uSlab.x
        const slabSpan = uSlab.y
        const warp = uSlab.z
        const breakup = uSlab.w
        // True slanted ray step path length through the active slab: dy / max(lightY, SHADOW_SUN_FLOOR).
        const stepDy = thickness.mul(slabSpan).mul(invSteps).toVar()
        const extinctK = stepDy.mul(invSunSin).mul(SHADOW_SUN_EXTINCTION).toVar()

        Loop(steps, ({ i }) => {
          const frac = float(i).add(0.5).mul(invSteps).toVar()
          const h = slabLow.add(frac.mul(slabSpan)).toVar()
          // Project along the sun vector from the slab bottom plane up to altitude `deckBase + h * thickness`.
          const dyAboveBottom = frac.mul(slabSpan).mul(thickness)
          const placeXZ = baseXZ.add(uReach.mul(dyAboveBottom)).toVar()
          const place01 = placeXZ.mul(invWorld).toVar()
          const weather = weatherTex.sample(place01.add(0.5)).level(float(0)).toVar()

          const rho = float(0).toVar()
          const sampleShape = (need: N, w: N, hb: N, kind: N) => {
            const k2 = kind.mul(2)
            const sheet = float(1).sub(clamp(k2, 0, 1))
            const tower = clamp(k2.sub(1), 0, 1)
            const moved = vec2(0, 0).toVar()
            If(warp.greaterThan(0.0001), () => {
              const turn = place01.yx.mul(Math.PI * 2).add(vec2(1.7, 0.4))
              moved.addAssign(vec2(sin(turn.x), sin(turn.y)).mul(warp))
            })
            If(breakup.greaterThan(0.0001), () => {
              moved.addAssign(
                vec2(kind.sub(0.5), weather.b.sub(0.5)).mul(WEATHER_WARP)
                  .add(vec2(WIND_LEAN[0], WIND_LEAN[1]).mul(hb))
                  .mul(breakup),
              )
            })
            const uvNoise = placeXZ.mul(tileScale).add(uDrift).add(moved)
            const upward = float(1).add(breakup.mul(sheet.mul(SHEET_FLATTEN).sub(tower.mul(TOWER_STRETCH))))
            const shape = shapeTex.sample(vec3(
              uvNoise.x,
              (h.mul(thickness).mul(tileScale).mul(upward).add(turnOffset)) as N,
              uvNoise.y,
            )).level(float(0)).toVar()

            if (useF16) {
              rho.assign(cloudShadowDensityF16({
                shapeIn: shape, needIn: need, wIn: w, hbIn: hb, densityIn: deckDensity,
              }))
            } else {
              If(shape.r.add(SHADOW_CREASE_CUT * 0.5).greaterThan(need), () => {
                const cells3 = shape.g.mul(0.625).add(shape.b.mul(0.25)).add(shape.a.mul(0.125))
                const body = shape.r.sub(float(1).sub(cells3).mul(SHADOW_CREASE_CUT)).add(SHADOW_CREASE_CUT * 0.5).toVar()
                If(body.greaterThan(need), () => {
                  const edge = w.mul(0.03).add(0.025)
                  const dense = smoothstep(need, need.add(edge), body)
                  rho.assign(dense.mul(deckDensity).mul(hb.min(1).mul(0.6).add(0.7)))
                })
              })
            }
          }

          if (useF16) {
            const col = (cloudShadowColF16({
              weatherIn: weather, hIn: h, shadeParams: uShade, deckParams: uDeck,
            }) as N).toVar()
            If(col.x.greaterThanEqual(0), () => {
              sampleShape(col.x, col.y, col.z, col.w)
            })
          } else {
            const wAmt = uShade.w
            const kind = mix(uDeck.y, weather.g, wAmt).toVar()
            const k2 = kind.mul(2)
            const cumShare = clamp(k2, 0, 1).toVar()
            const tower = clamp(k2.sub(1), 0, 1).toVar()
            const sheet = float(1).sub(cumShare)
            const top0 = min(1, mix(float(KIND_TOP.sheet), float(KIND_TOP.cumulus), cumShare)
              .add(tower.mul(KIND_TOP.tower - KIND_TOP.cumulus))
              .add(weather.b.mul(MOIST_TOP).mul(wAmt)))
            const sp = uDeck.x
            const liftAmt = weather.a.mul(wAmt)
            const rawShift = sp.mul(
              cumShare.sub(tower).mul(float(1).sub(weather.b)).mul(BASE_LIFT)
                .sub(sheet.mul(weather.b.mul(0.6).add(0.4)).mul(BASE_DIP))
                .sub(liftAmt.mul(weather.b.mul(0.65).add(0.35)).mul(OROGRAPHIC_DIP)),
            )
            const shift = clamp(rawShift, sp.mul(-BASE_DIP), sp.mul(BASE_LIFT))
            const rise = sp.mul(tower).mul(TOWER_RISE)
            const hb = h.sub(shift).toVar()
            const top = top0.add(rise).toVar()
            const baseLocal = uShade.x.add(weather.r.mul(uShade.y)).add(weather.a.mul(uShade.z)).toVar()
            If(hb.greaterThan(0).and(hb.lessThan(top)).and(baseLocal.add(kind.mul(uDeck.z)).greaterThan(0.004)), () => {
              const w = hb.div(top.max(0.01)).toVar()
              const profile = smoothstep(0, 0.08, hb).mul(float(1).sub(smoothstep(0.35, 1, w))).toVar()
              const shelf = smoothstep(SHELF_FROM, SHELF_FROM + SHELF_SPAN, hb.sub(rise))
              const local = clamp(baseLocal.add(shelf.mul(kind).mul(uDeck.z)), 0, COVER_MOST).toVar()
              If(profile.mul(local).greaterThan(0.004), () => {
                const need = float(1).sub(local.mul(COVER_FILL)).add(float(1).sub(profile).mul(SHADOW_PROFILE_CUT)).toVar()
                If(need.lessThan(1 + SHADOW_CREASE_CUT * 0.5), () => {
                  sampleShape(need, w, hb, kind)
                })
              })
            })
          }

          If(rho.greaterThan(0.001), () => {
            baseFrac.assign(min(baseFrac, frac))
            topFrac.assign(max(topFrac, frac))
            trans.mulAssign(exp(rho.mul(extinctK).negate()))
          })
        })

        const atten = clamp(float(1).sub(trans), 0, 1)
        out.assign(vec4(atten, baseFrac, topFrac, 1))
      })
      return out
    })()
  }

  /** Keep internal weather map texture reference synced to live Texture (never a disposed WeatherMap). */
  syncWeatherTexture(tex: N): void {
    const next = tex ?? neutralWeatherTexture()
    if (this.weatherTexNode.value !== next) this.weatherTexNode.value = next
  }

  /** Force a full-map refresh on next `update()` (e.g. world change, capture, or covered warm-up). */
  invalidate(): void {
    this.hasDrawn = false
  }

  /**
   * Update projection uniforms and render either 1 amortized quadrant (normal frame) or the full
   * map (first frame, sun-angle jump, world change, weather layout jump, or `forceFull = true`).
   * Draws nothing when cloud shadow strength is 0 (night, airless world, or shadows off).
   */
  update(renderer: N, f: CloudShadowMapFrame, forceFull = false): boolean {
    return this.renderInternal(renderer, f, forceFull, false)
  }

  private renderInternal(renderer: N, f: CloudShadowMapFrame, forceFull: boolean, forDiscovery: boolean): boolean {
    if (this.disposed || !renderer) return false
    this.syncWeatherTexture(f.weatherTexture)
    const atlas = bakedCloudAtlas()
    if (atlas && this.shapeTexNode.value !== atlas.shape) this.shapeTexNode.value = atlas.shape

    const strength = cloudShadowStrength(f)
    setCloudShadowMapTexture(this.renderTarget.texture)
    if (!(strength > 0) && !forDiscovery) return false

    cloudShadowReach(f.light, _reach)
    ;(this.uReach.value as Vector2).set(_reach.x, _reach.z)
    const safeWorldSize = Number.isFinite(f.worldSize) && f.worldSize > 0 ? f.worldSize : 2048
    const safeCells = Number.isFinite(f.cells) && f.cells > 0 ? f.cells : 1
    const safeThickness = Number.isFinite(f.thickness) && f.thickness > 0 ? f.thickness : 160
    const safeDriftX = Number.isFinite(f.driftX) ? f.driftX : 0
    const safeDriftZ = Number.isFinite(f.driftZ) ? f.driftZ : 0
    const safeSpeed = Number.isFinite(f.speed) ? f.speed : 0
    const safeCover = Number.isFinite(f.cover) ? Math.max(0, f.cover) : 0
    const safePlanetCover = Number.isFinite(f.planetCover) ? Math.max(0, f.planetCover) : 0
    const weatherAmt = Number.isFinite(f.weatherAmount) ? Math.max(0, Math.min(1, f.weatherAmount)) : 1
    const spread = Number.isFinite(f.spread) ? Math.max(0, Math.min(1, f.spread!)) : 0.95
    const breakup = Number.isFinite(f.breakup) ? Math.max(0, Math.min(1, f.breakup!)) : 1
    const density = Number.isFinite(f.density) ? Math.max(0, f.density!) : 0.4
    const invWorld = 1 / Math.max(1, safeWorldSize)
    const tiles = atlasTiles(safeCells)
    const tileScale = tiles * invWorld
    const perCell = tiles / Math.max(1, safeCells)
    const fallbackSlab = deckSlab(spread)
    const slabLow = Number.isFinite(f.slabLow) ? f.slabLow! : fallbackSlab[0]
    const slabHigh = Number.isFinite(f.slabHigh) && f.slabHigh! > slabLow ? f.slabHigh! : fallbackSlab[1]
    const slabSpan = Math.max(0.05, slabHigh - slabLow)
    const invSunSin = 1 / Math.max(SHADOW_SUN_FLOOR, Number.isFinite(f.light.y) ? f.light.y : 0)

    ;(this.uWorld.value as Vector4).set(safeWorldSize, invWorld, tileScale, safeThickness)
    ;(this.uDrift.value as Vector2).set(safeDriftX * perCell, safeDriftZ * perCell)
    const turnBase = (f.turn ?? 0) * 0.004
    const turnRate = f.turn === undefined ? safeSpeed * (300 * 0.004) : 0
    ;(this.uClock.value as Vector4).set(turnBase, turnRate, invSunSin, density)
    // On feat/954-weather-pass, replace `weatherAmt * LIFT_COVER * Math.min(safePlanetCover, 1)`
    // with `liftScale(weatherAmt, safePlanetCover, safeCover)` to match cloudShadow.ts.
    ;(this.uShade.value as Vector4).set(
      safeCover * (1 - 0.9 * weatherAmt),
      safeCover * 1.8 * weatherAmt,
      weatherAmt * LIFT_COVER * Math.min(safePlanetCover, 1),
      weatherAmt,
    )
    ;(this.uDeck.value as Vector4).set(
      spread,
      f.usualKind ?? 0.5,
      f.anvilScale ?? 0.12,
      strength > 0 ? 1 : 0,
    )
    ;(this.uSlab.value as Vector4).set(slabLow, slabSpan, warpTiles(tiles, breakup), breakup)

    const sunJump = !Number.isFinite(this.lastSunX)
      || Math.hypot(f.light.x - this.lastSunX, f.light.y - this.lastSunY, f.light.z - this.lastSunZ) > 0.025
    const worldChanged = safeWorldSize !== this.lastWorldSize
      || (f.weatherVersion !== undefined && f.weatherVersion !== this.lastWeatherVersion)
    const layoutChanged = f.weatherLayout !== undefined && f.weatherLayout !== this.lastWeatherLayout
    const doFull = forceFull || forDiscovery || !this.hasDrawn || sunJump || worldChanged || layoutChanged

    if (strength > 0) {
      this.lastSunX = f.light.x; this.lastSunY = f.light.y; this.lastSunZ = f.light.z
      this.lastWorldSize = safeWorldSize
      if (f.weatherVersion !== undefined) this.lastWeatherVersion = f.weatherVersion
      if (f.weatherLayout !== undefined) this.lastWeatherLayout = f.weatherLayout
    }

    const savedMrt = (renderer as unknown as { getMRT?: () => unknown }).getMRT?.() ?? null
    this.state = RendererUtils.resetRendererState(renderer, this.state as never)
    try {
      ;(renderer as unknown as { setMRT?: (m: unknown) => void }).setMRT?.(null)
      renderer.autoClear = false
      if (doFull) {
        this.renderTarget.scissorTest = false
        this.renderTarget.viewport.set(0, 0, this.size, this.size)
        renderer.setRenderTarget(this.renderTarget)
        this.quad.render(renderer)
        this.quadrant = 0
        if (!forDiscovery) this._fullDrawCount++
      } else {
        const q = this.quadrant
        const box = cloudShadowQuadrant(q, this.size)
        this.quadrant = (q + 1) & 3
        this.renderTarget.viewport.set(0, 0, this.size, this.size)
        this.renderTarget.scissor.set(box.x, box.y, box.width, box.height)
        this.renderTarget.scissorTest = true
        renderer.setRenderTarget(this.renderTarget)
        this.quad.render(renderer)
        this.renderTarget.scissorTest = false
        this._quadrantDrawCount++
        this._lastQuadrant = q
      }
      if (strength > 0) this.hasDrawn = true
    } finally {
      ;(renderer as unknown as { setMRT?: (m: unknown) => void }).setMRT?.(savedMrt)
      RendererUtils.restoreRendererState(renderer, this.state as never)
    }
    return true
  }

  /** Warm shader compilation during covered discovery without stalling play. */
  discover(renderer: N, f: CloudShadowMapFrame): void {
    this.renderInternal(renderer, f, true, true)
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    setCloudShadowMapTexture(null)
    this.quad.dispose()
    this.material.dispose()
    deferTextureDispose(this.renderTarget)
  }
}

/**
 * Pure CPU evaluator for the Look 2 cloud density field (`cloudStrata.ts` coarse shape), used by
 * the ground-truth accuracy test comparing legacy single-slice shade and 4/6-step `CloudShadowMap`
 * against a finely-stepped raymarch toward the sun.
 */
export interface CloudTruthInputs {
  weather: WeatherMapData
  shapeBytes: Uint8Array
  shapeSize: number
  light: { x: number; y: number; z: number }
  base: number
  thickness: number
  worldSize: number
  cells: number
  cover: number
  planetCover: number
  density: number
  weatherAmount: number
  spread: number
  breakup: number
  usualKind: number
  anvilScale: number
  strength: number
  slabLow: number
  slabHigh: number
}

const smoothstepCpu = (e0: number, e1: number, x: number): number => {
  const t = Math.max(0, Math.min(1, (x - e0) / Math.max(1e-6, e1 - e0)))
  return t * t * (3 - 2 * t)
}

function sampleShape3dCpu(bytes: Uint8Array, n: number, u: number, v: number, w: number, out: [number, number, number, number]): void {
  const fx = ((u - Math.floor(u)) * n) - 0.5
  const fy = ((v - Math.floor(v)) * n) - 0.5
  const fz = ((w - Math.floor(w)) * n) - 0.5
  const x0 = Math.floor(fx), y0 = Math.floor(fy), z0 = Math.floor(fz)
  const tx = fx - x0, ty = fy - y0, tz = fz - z0
  const mask = n - 1
  const ix0 = x0 & mask, ix1 = (x0 + 1) & mask
  const iy0 = y0 & mask, iy1 = (y0 + 1) & mask
  const iz0 = z0 & mask, iz1 = (z0 + 1) & mask
  const inv255 = 1 / 255
  let r = 0, g = 0, b = 0, a = 0
  for (let dz = 0; dz < 2; dz++) {
    const wz = dz ? tz : 1 - tz
    const zz = (dz ? iz1 : iz0) * n * n
    for (let dy = 0; dy < 2; dy++) {
      const wyz = wz * (dy ? ty : 1 - ty)
      const yz = zz + (dy ? iy1 : iy0) * n
      for (let dx = 0; dx < 2; dx++) {
        const wxyz = wyz * (dx ? tx : 1 - tx) * inv255
        const idx = (yz + (dx ? ix1 : ix0)) * 4
        r += bytes[idx] * wxyz
        g += bytes[idx + 1] * wxyz
        b += bytes[idx + 2] * wxyz
        a += bytes[idx + 3] * wxyz
      }
    }
  }
  out[0] = r; out[1] = g; out[2] = b; out[3] = a
}

const _cpuWeather: WeatherSample = { coverage: 0, kind: 0, moisture: 0, lift: 0 }
const _cpuSpan = { base: 0, top: 0, rise: 0 }
const _cpuOff: [number, number] = [0, 0]
const _cpuShape: [number, number, number, number] = [0, 0, 0, 0]

/**
 * Step along the sun ray from `(x, y, z)` through the Look 2 cloud slab (`steps` steps: e.g. 48
 * for truth, 6 for desktop map, 4 for mobile map) and return direct sunlight in [1 - strength, 1].
 */
export function evalCloudRaySunlightCpu(
  inp: CloudTruthInputs,
  x: number,
  y: number,
  z: number,
  steps: number,
): number {
  const reach = cloudShadowReach(inp.light, { x: 0, z: 0 })
  const slabBottom = inp.base + inp.slabLow * inp.thickness
  const slabSpan = Math.max(0.05, inp.slabHigh - inp.slabLow)
  const riseToBottom = Math.max(0, slabBottom - y)
  const baseX = x + reach.x * riseToBottom
  const baseZ = z + reach.z * riseToBottom
  const invWorld = 1 / Math.max(1, inp.worldSize)
  const tiles = atlasTiles(inp.cells)
  const tileScale = tiles * invWorld
  const invSunSin = 1 / Math.max(SHADOW_SUN_FLOOR, inp.light.y)
  const stepDy = (inp.thickness * slabSpan) / steps
  const extinctK = stepDy * invSunSin * SHADOW_SUN_EXTINCTION
  let trans = 1
  for (let i = 0; i < steps; i++) {
    const frac = (i + 0.5) / steps
    const h = inp.slabLow + frac * slabSpan
    const dyAbove = frac * slabSpan * inp.thickness
    const px = baseX + reach.x * dyAbove
    const pz = baseZ + reach.z * dyAbove
    sampleWeatherMap(inp.weather, px, pz, _cpuWeather)
    const kind = inp.usualKind + (_cpuWeather.kind - inp.usualKind) * inp.weatherAmount
    columnSpan(kind, _cpuWeather.moisture, inp.spread, MOIST_TOP * inp.weatherAmount, _cpuSpan, _cpuWeather.lift * inp.weatherAmount)
    const hb = h - _cpuSpan.base
    const top = _cpuSpan.top - _cpuSpan.base
    if (hb <= 0 || hb >= top) continue
    const w = hb / Math.max(top, 0.01)
    const profile = smoothstepCpu(0, 0.08, hb) * (1 - smoothstepCpu(0.35, 1, w))
    const shelf = smoothstepCpu(SHELF_FROM, SHELF_FROM + SHELF_SPAN, hb - _cpuSpan.rise)
    const baseLocal = localCover(inp.cover, inp.planetCover, _cpuWeather.coverage, _cpuWeather.lift, inp.weatherAmount)
    const local = Math.min(COVER_MOST, baseLocal + shelf * kind * inp.anvilScale)
    if (profile * local <= 0.004) continue
    const need = 1 - local * COVER_FILL + (1 - profile) * SHADOW_PROFILE_CUT
    if (need >= 1 + SHADOW_CREASE_CUT * 0.5) continue
    noiseOffset(px * invWorld, pz * invWorld, kind, _cpuWeather.moisture, hb, tiles, inp.breakup, _cpuOff)
    const upward = noiseVertical(kind, inp.breakup)
    sampleShape3dCpu(inp.shapeBytes, inp.shapeSize, px * tileScale + _cpuOff[0], h * inp.thickness * tileScale * upward, pz * tileScale + _cpuOff[1], _cpuShape)
    if (_cpuShape[0] + SHADOW_CREASE_CUT * 0.5 <= need) continue
    const cells3 = _cpuShape[1] * 0.625 + _cpuShape[2] * 0.25 + _cpuShape[3] * 0.125
    const body = _cpuShape[0] - (1 - cells3) * SHADOW_CREASE_CUT + SHADOW_CREASE_CUT * 0.5
    if (body <= need) continue
    const edge = w * 0.03 + 0.025
    const dense = smoothstepCpu(need, need + edge, body)
    const rho = dense * inp.density * (Math.min(hb, 1) * 0.6 + 0.7)
    if (rho > 0.001) trans *= Math.exp(-rho * extinctK)
  }
  const atten = Math.max(0, Math.min(1, 1 - trans))
  return 1 - atten * inp.strength
}

/** Legacy `30b335fdd` single-slice cloud shadow evaluator on CPU (for ground-truth comparison). */
export function evalLegacyCloudShadowCpu(inp: CloudTruthInputs, x: number, y: number, z: number): number {
  const deckHeight = inp.base + inp.thickness * SHADOW_DECK_SHARE
  const rise = deckHeight - y
  if (rise <= 0) return 1
  const reach = cloudShadowReach(inp.light, { x: 0, z: 0 })
  const px = x + reach.x * rise
  const pz = z + reach.z * rise
  sampleWeatherMap(inp.weather, px, pz, _cpuWeather)
  const local = localCover(inp.cover, inp.planetCover, _cpuWeather.coverage, _cpuWeather.lift, inp.weatherAmount)
  const need = 1 - local * COVER_FILL
  const invWorld = 1 / Math.max(1, inp.worldSize)
  const tileScale = atlasTiles(inp.cells) * invWorld
  sampleShape3dCpu(inp.shapeBytes, inp.shapeSize, px * tileScale, inp.thickness * SHADOW_DECK_SHARE * tileScale, pz * tileScale, _cpuShape)
  const c = smoothstepCpu(need - SHADOW_SOFT, need + SHADOW_SOFT, _cpuShape[0])
  return 1 - c * inp.strength
}
