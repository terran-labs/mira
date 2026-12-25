/**
 * Sun-projected 2D volumetric cloud shadow map (Track B).
 *
 * Marches 4 (mobile, 256^2) or 6 (desktop, 512^2) vertical steps through the live cloud deck
 * (same `#954` travelling weather map `weatherMix.ts`, baked Look 2 Perlin-Worley shape atlas,
 * wind drift, and `f.turn` room clock as `cloudStrata.ts`, with slant capped at `SHADOW_SUN_FLOOR`)
 * and stores:
 *   - R: integrated optical attenuation in [0, 1] (0 open sky, 1 opaque cloud core)
 *   - G: normalized lowest cloud base height fraction inside the deck slab [0, 1]
 *   - B: normalized highest cloud top height fraction inside the deck slab [0, 1]
 *   - A: 1
 *
 * Amortized 1 quadrant/frame via `scissorTest` on steady frames (full pass on init, world change,
 * sun-angle jump, or capture). Every lit surface (terrain, water, vehicles) and volumetric fog
 * samples strictly this ONE 2D texture instead of binding both the weather map and the 3D cloud
 * shape atlas, freeing 1 `#772` sampled texture slot on terrain (`13 -> 12`) with zero level-change
 * shader recompiles.
 *
 * Also exports `sampleCloudShadowMapVisibility`, `cloudShaftPhase360`, and `cloudShaftPhase360Node`
 * so `feat/860-lit-fog` (`froxelSun.ts`) can adopt 360-degree cloud-occluded shafts cleanly without
 * conflicting edits.
 */
import {
  LinearFilter, NoBlending, NodeMaterial, QuadMesh, RenderTarget, RendererUtils,
  RepeatWrapping, UnsignedByteType, Vector2, Vector3, Vector4,
} from 'three/webgpu'
import {
  Fn, If, Loop, clamp, float, inverseSqrt, max, min, mix, positionWorld, renderGroup,
  smoothstep, texture, texture3D, time, uniform, uv, vec2, vec3, vec4, wgslFn,
} from 'three/tsl'
import { enableF16, useShaderF16 } from '../../core/shaderF16'
import { deferTextureDispose } from '../../core/textureLifecycle'
import { bakedCloudAtlas, blankCloudVolume } from '../../fx/post/cloudAtlas'
import { BASE_DIP, BASE_LIFT, OROGRAPHIC_DIP, SHELF_FROM, SHELF_SPAN, TOWER_RISE } from '../../fx/post/cloudColumns'
import { COVER_FILL, COVER_MOST, KIND_TOP, LIFT_COVER, MOIST_TOP, atlasTiles } from '../../fx/post/cloudLook'
import { neutralWeatherTexture } from './weatherMap'
import {
  SHADOW_NEAR_DECK, SHADOW_SOFT, SHADOW_SUN_FLOOR, cloudShade, cloudShadowReach,
  cloudShadowStrength, setCloudShadowMapTexture, type CloudShadowFrame,
} from './cloudShadow'

type N = any

export const CLOUD_SHADOW_MAP_MOBILE = 256
export const CLOUD_SHADOW_MAP_DESKTOP = 512
export const CLOUD_SHADOW_STEPS_MOBILE = 4
export const CLOUD_SHADOW_STEPS_DESKTOP = 6

/** Back-scattering Henyey-Greenstein lobe eccentricity for 360-degree anti-crepuscular shafts. */
export const ANTI_CREPUSCULAR_G = -0.35
/** Share of back-scattering lobe mixed into forward shaft phase (keeps peaks bounded by phaseCap). */
export const ANTI_CREPUSCULAR_SHARE = 0.22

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

/** Pure CPU twin for 360-degree dual-lobe Henyey-Greenstein crepuscular + anti-crepuscular phase. */
export function cloudShaftPhase360(
  cosine: number,
  gFwd: number,
  phaseCap: number,
  antiShare = ANTI_CREPUSCULAR_SHARE,
): number {
  const hg = (g: number) => {
    const d = Math.max(1e-4, 1 + g * g - 2 * g * cosine)
    return (1 - g * g) / (4 * Math.PI * d * Math.sqrt(d))
  }
  const share = Math.max(0, Math.min(0.5, Number.isFinite(antiShare) ? antiShare : 0))
  const combined = hg(gFwd) * (1 - share) + hg(ANTI_CREPUSCULAR_G) * share
  return Math.min(phaseCap, Math.max(0, combined))
}

/** TSL dual-lobe Henyey-Greenstein phase node for 360-degree shafts (callable from froxelSun or volumetricFog). */
export function cloudShaftPhase360Node(cosine: N, gFwd: N, phaseCap: N, antiShare: N = float(ANTI_CREPUSCULAR_SHARE)): N {
  const evalHg = (g: N) => {
    const g2 = g.mul(g).toVar()
    const base = float(1).add(g2).sub(g.mul(cosine).mul(2)).max(1e-4).toVar()
    const invSqrtBase = inverseSqrt(base).toVar()
    return float(1).sub(g2).mul(invSqrtBase).mul(invSqrtBase).mul(invSqrtBase).mul(1 / (4 * Math.PI))
  }
  const fwd = evalHg(gFwd)
  const back = evalHg(float(ANTI_CREPUSCULAR_G))
  return mix(fwd, back, clamp(antiShare, 0, 0.5)).min(phaseCap)
}

/**
 * Sample the shared 2D projected cloud shadow map visibility at a 3D world position.
 * Uses strictly 1 `texture_2d<f32>` binding via `cloudShade(worldPos)` so `feat/860-lit-fog`
 * and `volumetricFog.ts` get full 360-degree cloud-occluded shafts with zero 3D texture reads.
 */
export function sampleCloudShadowMapVisibility(worldPos: N = positionWorld): N {
  return cloudShade(worldPos)
}

/** Cloud shadow map frame parameters (extends `CloudShadowFrame` with optional `#954` weather revisions). */
export interface CloudShadowMapFrame extends CloudShadowFrame {
  weatherRevision?: number
  weatherVersion?: number
  spread?: number
  usualKind?: number
  anvilScale?: number
}

const INV_SPAN = 1 / (2 * SHADOW_SOFT)
const PROFILE_CUT = 0.45
const CREASE_CUT = 0.6

const cloudShadowStepF16 = wgslFn(`
fn cloudShadowStepF16(
  weatherIn: vec4<f32>, shapeIn: vec4<f32>, hIn: f32,
  shadeParams: vec4<f32>, deckParams: vec4<f32>
) -> f32 {
  let wv = vec4<f16>(weatherIn);
  let sh = vec4<f16>(shapeIn);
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
  if (hb <= 0.0h || hb >= top) { return 0.0; }
  let w = hb / max(top, 0.01h);
  let t0 = clamp(hb * 12.5h, 0.0h, 1.0h);
  let t1 = clamp((w - 0.35h) * ${(1 / 0.65).toFixed(6)}h, 0.0h, 1.0h);
  let profile = (t0 * t0 * (3.0h - t0 * 2.0h)) * (1.0h - t1 * t1 * (3.0h - t1 * 2.0h));
  let ts = clamp((hb - rise - f16(${SHELF_FROM})) * ${(1 / SHELF_SPAN).toFixed(6)}h, 0.0h, 1.0h);
  let shelf = ts * ts * (3.0h - ts * 2.0h);
  let baseLocal = f16(shadeParams.x) + wv.r * f16(shadeParams.y) + wv.a * f16(shadeParams.z);
  let local = clamp(baseLocal + shelf * kind * f16(deckParams.z), 0.0h, f16(${COVER_MOST}));
  let need = 1.0h - local * f16(${COVER_FILL}) + (1.0h - profile) * f16(${PROFILE_CUT});
  let cells3 = dot(sh.gba, vec3<f16>(0.625h, 0.25h, 0.125h));
  let body = sh.r - (1.0h - cells3) * f16(${CREASE_CUT}) + f16(${CREASE_CUT * 0.5});
  let tCloud = (body - need) * f16(${INV_SPAN.toFixed(4)}) + 0.5h;
  if (tCloud <= 0.0h) { return 0.0; }
  let tc = min(tCloud, 1.0h);
  return f32(tc * tc * (3.0h - tc * 2.0h));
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
  private readonly uClock = uniform(new Vector3(0, 0, 0)).setGroup(renderGroup) as N
  private readonly uShade = uniform(new Vector4(0, 0, 0, 1)).setGroup(renderGroup) as N
  private readonly uDeck = uniform(new Vector4(0.95, 0.5, 0.12, 1)).setGroup(renderGroup) as N
  private state = {}
  private quadrant = 0
  private hasDrawn = false
  private lastSunX = Number.NaN
  private lastSunY = Number.NaN
  private lastSunZ = Number.NaN
  private lastWorldSize = -1
  private lastWeatherVersion = -1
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

    this.material.fragmentNode = Fn((_: unknown[], builder: N) => {
      const useF16 = useShaderF16(builder)
      if (useF16) enableF16(builder)
      const p = uv()
      // World XZ at cloud base corresponding to this wrapping 2D shadow map texel.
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
        const stepThickness = thickness.mul(invSteps).toVar()
        const extinctK = stepThickness.mul(0.032).toVar()

        Loop(steps, ({ i }) => {
          const h = float(i).add(0.5).mul(invSteps).toVar()
          // Project along sun vector (capped at SHADOW_SUN_FLOOR) through the vertical cloud slab.
          const placeXZ = baseXZ.add(uReach.mul(thickness.mul(h))).toVar()
          const weatherUv = placeXZ.mul(invWorld).add(0.5)
          const weather = weatherTex.sample(weatherUv).level(float(0)).toVar()
          const uvNoise: N = placeXZ.mul(tileScale).add(uDrift)
          const shape = shapeTex.sample(vec3(
            uvNoise.x,
            (h.mul(thickness).mul(tileScale).add(turnOffset)) as N,
            uvNoise.y,
          )).level(float(0)).toVar()

          const rho = float(0).toVar()
          if (useF16) {
            rho.assign(cloudShadowStepF16({
              weatherIn: weather, shapeIn: shape, hIn: h,
              shadeParams: uShade, deckParams: uDeck,
            }))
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
            If(hb.greaterThan(0).and(hb.lessThan(top)), () => {
              const w = hb.div(max(top, 0.01)).toVar()
              const profile = smoothstep(0, 0.08, hb).mul(float(1).sub(smoothstep(0.35, 1, w)))
              const shelf = smoothstep(SHELF_FROM, SHELF_FROM + SHELF_SPAN, hb.sub(rise))
              const local = clamp(
                uShade.x.add(weather.r.mul(uShade.y)).add(weather.a.mul(uShade.z)).add(shelf.mul(kind).mul(uDeck.z)),
                0, COVER_MOST,
              )
              const need = float(1).sub(local.mul(COVER_FILL)).add(float(1).sub(profile).mul(PROFILE_CUT))
              const cells3 = shape.g.mul(0.625).add(shape.b.mul(0.25)).add(shape.a.mul(0.125))
              const body = shape.r.sub(float(1).sub(cells3).mul(CREASE_CUT)).add(CREASE_CUT * 0.5)
              const tCloud = body.sub(need).mul(INV_SPAN).add(0.5)
              If(tCloud.greaterThan(0), () => {
                rho.assign(smoothstep(0, 1, tCloud))
              })
            })
          }

          If(rho.greaterThan(0.01), () => {
            baseFrac.assign(min(baseFrac, h))
            topFrac.assign(max(topFrac, h))
            trans.mulAssign(float(1).sub(clamp(rho.mul(extinctK), 0, 0.92)))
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

  /** Force a full-map refresh on next `render()` (e.g. world change, capture, or covered warm-up). */
  invalidate(): void {
    this.hasDrawn = false
  }

  /**
   * Update projection uniforms and render either 1 amortized quadrant (normal frame) or the full
   * map (first frame, sun-angle jump, world change, or `forceFull = true`).
   */
  update(renderer: N, f: CloudShadowMapFrame, forceFull = false): void {
    if (this.disposed || !renderer) return
    this.syncWeatherTexture(f.weatherTexture)
    const atlas = bakedCloudAtlas()
    if (atlas && this.shapeTexNode.value !== atlas.shape) this.shapeTexNode.value = atlas.shape

    const strength = cloudShadowStrength(f)
    setCloudShadowMapTexture(this.renderTarget.texture)
    if (!(strength > 0) && !forceFull) return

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
    const invWorld = 1 / Math.max(1, safeWorldSize)
    const tiles = atlasTiles(safeCells)
    const tileScale = tiles * invWorld
    const perCell = tiles / Math.max(1, safeCells)

    ;(this.uWorld.value as Vector4).set(safeWorldSize, invWorld, tileScale, safeThickness)
    ;(this.uDrift.value as Vector2).set(safeDriftX * perCell, safeDriftZ * perCell)
    // Match cloudStrata.ts and #954 sharedWeather room clock (`f.turn`) identically.
    const turnBase = (f.turn ?? 0) * 0.004
    const turnRate = f.turn === undefined ? safeSpeed * (300 * 0.004) : 0
    ;(this.uClock.value as Vector3).set(turnBase, turnRate, SHADOW_SUN_FLOOR)
    ;(this.uShade.value as Vector4).set(
      safeCover * (1 - 0.9 * weatherAmt),
      safeCover * 1.8 * weatherAmt,
      weatherAmt * LIFT_COVER * Math.min(safePlanetCover, 1),
      weatherAmt,
    )
    ;(this.uDeck.value as Vector4).set(
      f.spread ?? 0.95,
      f.usualKind ?? 0.5,
      f.anvilScale ?? 0.12,
      strength > 0 ? 1 : 0,
    )

    const sunJump = !Number.isFinite(this.lastSunX)
      || Math.hypot(f.light.x - this.lastSunX, f.light.y - this.lastSunY, f.light.z - this.lastSunZ) > 0.025
    const worldChanged = safeWorldSize !== this.lastWorldSize
      || (f.weatherVersion !== undefined && f.weatherVersion !== this.lastWeatherVersion)
    const doFull = forceFull || !this.hasDrawn || sunJump || worldChanged
    this.lastSunX = f.light.x; this.lastSunY = f.light.y; this.lastSunZ = f.light.z
    this.lastWorldSize = safeWorldSize
    if (f.weatherVersion !== undefined) this.lastWeatherVersion = f.weatherVersion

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
      } else {
        const box = cloudShadowQuadrant(this.quadrant, this.size)
        this.quadrant = (this.quadrant + 1) & 3
        this.renderTarget.viewport.set(0, 0, this.size, this.size)
        this.renderTarget.scissor.set(box.x, box.y, box.width, box.height)
        this.renderTarget.scissorTest = true
        renderer.setRenderTarget(this.renderTarget)
        this.quad.render(renderer)
        this.renderTarget.scissorTest = false
      }
      this.hasDrawn = true
    } finally {
      ;(renderer as unknown as { setMRT?: (m: unknown) => void }).setMRT?.(savedMrt)
      RendererUtils.restoreRendererState(renderer, this.state as never)
    }
  }

  /** Warm shader compilation during covered discovery without stalling play. */
  discover(renderer: N, f: CloudShadowMapFrame): void {
    this.update(renderer, f, true)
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

export { SHADOW_NEAR_DECK }
