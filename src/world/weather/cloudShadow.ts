/**
 * Cloud shadows on the ground, sea, and volumetric shafts (issues #386, #772, Track B):
 *
 * Lit surfaces sample ONE sun-projected 2D `CloudShadowMap` texture (`shadowMapNode`, rendered by
 * `src/world/weather/cloudShadowMap.ts` from the live `#954` travelling weather map, baked Look 2
 * shape atlas, wind drift, and `f.turn` room clock). Replacing the legacy two-texture lookup
 * (`weatherNode` + 3D `shapeNode`) with a single 2D map frees 1 `#772` sampled texture slot on
 * terrain (`13 -> 12` beside cascades) with zero ground shader recompiles across quality levels.
 */
import { DataTexture, LinearFilter, RepeatWrapping, UnsignedByteType, Vector2, Vector3, type Texture } from 'three/webgpu'
import { Fn, If, float, positionWorld, renderGroup, smoothstep, texture, uniform, wgslFn } from 'three/tsl'
import { enableF16, useShaderF16 } from '../../core/shaderF16'
import { COVER_FILL, COVER_MOST, LIFT_COVER, atlasTiles, coverNeed, localCover } from '../../fx/post/cloudLook'
import { bakedCloudAtlas } from '../../fx/post/cloudAtlas'
import { neutralWeatherTexture, sampleWeatherMap, type WeatherMapData, type WeatherSample } from './weatherMap'

type N = any // TSL node

/** Share of direct sunlight the thickest cloud takes at full strength. The rest always arrives. */
export const CLOUD_SHADOW_DARKEST = 0.68
/**
 * Least sine of the sun's height the shadow is projected with. Below it the reach along the
 * ground stops growing (5.5 times the deck's height), so a low sun cannot throw a shadow from
 * beyond the horizon; the fade below has taken most of the shadow away by then.
 */
export const SHADOW_SUN_FLOOR = 0.18
/** Sine of the light's height over which the shadows fade in: none at the horizon, full above. */
export const SHADOW_FADE_FROM = 0.03, SHADOW_FADE_TO = 0.22
/** Half width of a shadow's edge, in the shape noise's own units: a wide, soft penumbra. */
export const SHADOW_SOFT = 0.1
/** Where in the deck's thickness the shadow reads the cloud: low, where every kind of cloud has its body. */
export const SHADOW_DECK_SHARE = 0.3
/** Metres below the deck over which the shade fades out for something climbing into the cloud. */
export const SHADOW_NEAR_DECK = 40

const smooth = (e0: number, e1: number, x: number) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t) }

/** How much of the shadow a light at this height (sine of its elevation) keeps: 0 at and below the horizon. */
export function cloudShadowFade(lightY: number): number {
  return Number.isFinite(lightY) ? smooth(SHADOW_FADE_FROM, SHADOW_FADE_TO, lightY) : 0
}

/**
 * Metres along the ground, toward the light, per metre the deck stands above a point. Bounded:
 * never longer than 1 / SHADOW_SUN_FLOOR however low the light is, and finite for any input.
 */
export function cloudShadowReach(light: { x: number; y: number; z: number }, out = { x: 0, z: 0 }): { x: number; z: number } {
  const k = 1 / Math.max(SHADOW_SUN_FLOOR, Number.isFinite(light.y) ? light.y : 0)
  out.x = Number.isFinite(light.x) ? light.x * k : 0
  out.z = Number.isFinite(light.z) ? light.z * k : 0
  return out
}

export interface CloudShadowState {
  /** weather.cloudShadows, 0 to 1. */
  setting: number
  /** Sine of the light's height: the sun by day, the moon by night. */
  lightY: number
  /** skyMath.lightHandover at the sun's height: 0 as the moon takes over the light, 1 otherwise. Absent reads as 1. */
  handover?: number
  /** The low deck's cover (the planet's coverage times its cumulus share) and the air's amount. */
  cover: number
  atmosphere: number
  /** True only when the volumetric look 2 deck is actually being drawn and its baked noise exists. */
  matchesClouds: boolean
}

/**
 * Share of direct light the thickest cloud can take in this state: 0 when shadows are off, the
 * sun is below the horizon, the world has no air or no clouds, or the volumetric deck is not drawn.
 */
export function cloudShadowStrength(s: CloudShadowState): number {
  if (!s.matchesClouds) return 0
  const setting = Number.isFinite(s.setting) ? Math.max(0, Math.min(1, s.setting)) : 0
  const atmo = Number.isFinite(s.atmosphere) ? Math.max(0, Math.min(1, s.atmosphere)) : 0
  const cover = Number.isFinite(s.cover) ? Math.max(0, s.cover) : 0
  const handover = s.handover === undefined ? 1 : Number.isFinite(s.handover) ? Math.max(0, Math.min(1, s.handover)) : 0
  if (setting <= 0 || atmo <= 0 || cover <= 0 || handover <= 0) return 0
  return CLOUD_SHADOW_DARKEST * setting * atmo * handover * cloudShadowFade(s.lightY)
}

/** Share of direct sunlight left where the shape noise reads `noise` (0 to 1) and the place needs `need`. */
export function cloudShadowLight(noise: number, need: number, strength: number): number {
  if (!Number.isFinite(noise) || !Number.isFinite(need) || !Number.isFinite(strength)) return 1
  return 1 - smooth(need - SHADOW_SOFT, need + SHADOW_SOFT, noise) * Math.max(0, Math.min(CLOUD_SHADOW_DARKEST, strength))
}
export const cloudShadowFactor = cloudShadowLight

const _weather: WeatherSample = { coverage: 0, kind: 0, moisture: 0, lift: 0 }
const _reach = { x: 0, z: 0 }

/**
 * Where a ground point's line to the light meets the deck, and the threshold the shape noise
 * must clear there: the CPU's copy of what the shader works out, for tests and tools.
 */
export function cloudShadowPlace(
  map: WeatherMapData, x: number, y: number, z: number, light: { x: number; y: number; z: number },
  deckHeight: number, cover: number, planetCover: number, weather = 1, out = { x: 0, z: 0, need: 1 },
): { x: number; z: number; need: number } {
  const safeX = Number.isFinite(x) ? x : 0
  const safeY = Number.isFinite(y) ? y : 0
  const safeZ = Number.isFinite(z) ? z : 0
  const safeDeck = Number.isFinite(deckHeight) ? deckHeight : safeY
  const rise = Math.max(0, safeDeck - safeY)
  cloudShadowReach(light, _reach)
  out.x = safeX + _reach.x * rise; out.z = safeZ + _reach.z * rise
  sampleWeatherMap(map, out.x, out.z, _weather)
  out.need = coverNeed(localCover(cover, planetCover, _weather.coverage, _weather.lift, weather))
  return out
}

// Neutral 1x1 shadow map stand-in (R = 0 no occlusion, G = 1 base at top, B = 0, A = 1).
let _neutralShadowMap: DataTexture | null = null
export function neutralCloudShadowMapTexture(): DataTexture {
  if (_neutralShadowMap) return _neutralShadowMap
  const tex = new DataTexture(new Uint8Array([0, 255, 0, 255]), 1, 1)
  tex.type = UnsignedByteType
  tex.minFilter = LinearFilter
  tex.magFilter = LinearFilter
  tex.wrapS = RepeatWrapping
  tex.wrapT = RepeatWrapping
  tex.needsUpdate = true
  tex.name = 'Neutral 2D cloud shadow map'
  _neutralShadowMap = tex
  return tex
}

// One set of uniforms for the page: there is one sky at a time, and Environment keeps them current.
const u = {
  strength: uniform(0).setGroup(renderGroup) as N,
  /** Metres along the ground per metre of rise, toward the light. */
  reach: uniform(new Vector2()).setGroup(renderGroup) as N,
  deckHeight: uniform(400).setGroup(renderGroup) as N,
  /** Cloud deck base height (m) and thickness (m) for 3D height-vs-base fade. */
  deckBase: uniform(300).setGroup(renderGroup) as N,
  deckThickness: uniform(160).setGroup(renderGroup) as N,
  /** 1 / world size; shape tiles per metre; the wind's drift in tiles. */
  invSize: uniform(1 / 2048).setGroup(renderGroup) as N,
  tileScale: uniform(1 / 500).setGroup(renderGroup) as N,
  drift: uniform(new Vector2()).setGroup(renderGroup) as N,
  /** The noise's height coordinate at the shadow's slice of the deck, and how fast it turns over. */
  slice: uniform(0).setGroup(renderGroup) as N,
  speed: uniform(0).setGroup(renderGroup) as N,
  cover: uniform(0).setGroup(renderGroup) as N,
  planetCover: uniform(0).setGroup(renderGroup) as N,
  weather: uniform(1).setGroup(renderGroup) as N,
}
const uShade = uniform(new Vector3(0, 0, 0)).setGroup(renderGroup) as N
const uSpeedRate = uniform(0).setGroup(renderGroup) as N
let shadowMapNode: N = null
let boundWeatherTex: DataTexture | null = null
let shadeFn: N = null

const cloudShadeMapEvalF16 = wgslFn(`
fn cloudShadeMapEvalF16(
  attenIn : f32, baseFracIn : f32,
  strengthIn : f32, baseHeightIn : f32, thicknessIn : f32, worldYIn : f32
) -> f32 {
  let atten = f16(attenIn);
  if (atten <= 0.002h) {
    return 1.0;
  }
  let cloudBaseY = baseHeightIn + baseFracIn * thicknessIn;
  let rise = cloudBaseY - worldYIn;
  if (rise <= 0.0) {
    return 1.0;
  }
  let nr = clamp(f16(min(rise, ${SHADOW_NEAR_DECK.toFixed(1)})) * ${(1 / SHADOW_NEAR_DECK).toFixed(5)}h, 0.0h, 1.0h);
  let fade = nr * nr * (3.0h - nr * 2.0h);
  return f32(1.0h - atten * f16(strengthIn) * fade);
}
`)

/**
 * Share of direct sunlight that reaches this fragment through the cloud deck, 1 in the open,
 * read at the fragment's world position via strictly ONE 2D texture (`shadowMapNode`).
 */
export function cloudShade(world: N = positionWorld): N {
  if (shadeFn) return shadeFn(world)
  shadowMapNode = texture(neutralCloudShadowMapTexture())
  shadeFn = Fn(([placeInWorld]: N[], builder: N) => {
    const useF16 = useShaderF16(builder)
    if (useF16) enableF16(builder)
    const light = float(1).toVar()
    If(u.strength.greaterThan(0.001), () => {
      const topHeight = u.deckBase.add(u.deckThickness)
      const riseToBase = u.deckBase.sub(placeInWorld.y).toVar()
      If(placeInWorld.y.lessThan(topHeight), () => {
        const clampedRise = riseToBase.max(0)
        const place = placeInWorld.xz.add(u.reach.mul(clampedRise))
        const shadowSample = shadowMapNode.sample(place.mul(u.invSize).add(0.5)).level(float(0)).toVar()
        if (useF16) {
          light.assign(cloudShadeMapEvalF16({
            attenIn: shadowSample.r,
            baseFracIn: shadowSample.g,
            strengthIn: u.strength,
            baseHeightIn: u.deckBase,
            thicknessIn: u.deckThickness,
            worldYIn: placeInWorld.y,
          }))
        } else {
          If(shadowSample.r.greaterThan(0.002), () => {
            const cloudBaseY = u.deckBase.add(shadowSample.g.mul(u.deckThickness))
            const rise = cloudBaseY.sub(placeInWorld.y).toVar()
            If(rise.greaterThan(0), () => {
              light.assign(float(1).sub(shadowSample.r.mul(u.strength).mul(smoothstep(0, SHADOW_NEAR_DECK, rise))))
            })
          })
        }
      })
    })
    return light
  })
  return shadeFn(world)
}

/** The uniforms, for tests and tools. */
export const cloudShadowUniforms = { ...u, turnRate: uSpeedRate }

export interface CloudShadowFrame extends CloudShadowState {
  light: { x: number; y: number; z: number }
  /** The low deck's base above the sea and its thickness, metres. */
  base: number
  thickness: number
  worldSize: number
  /** Lattice cells across the world (the deck's own count) and the wind's drift in cells. */
  cells: number
  driftX: number
  driftZ: number
  /** clouds.speed. */
  speed: number
  /** With weather.shared: how far the room's clock has turned the noise over (weatherState.ts). Absent, the page's own clock turns it. */
  turn?: number
  planetCover: number
  /** post.cloudWeather. */
  weatherAmount: number
  weatherTexture: DataTexture | null
}

/** Bind the live 2D projected CloudShadowMap texture (falls back to neutral 1x1 stand-in when null). */
export function setCloudShadowMapTexture(tex: Texture | null): void {
  if (!shadowMapNode) return
  const next = tex ?? neutralCloudShadowMapTexture()
  if (shadowMapNode.value !== next) shadowMapNode.value = next
}

/** Currently bound 2D cloud shadow map texture on the shared cloud-shadow node (for tests). */
export function cloudShadowMapTexture(): Texture | null {
  return (shadowMapNode?.value as Texture | null) ?? null
}

/** Track the active weather texture for lifecycle sync and tests. */
export function syncCloudShadowTexture(weatherTexture: DataTexture | null): void {
  boundWeatherTex = weatherTexture ?? neutralWeatherTexture()
}

/** Zero cloud-shadow strength and release bound textures back to neutral stand-ins. */
export function resetCloudShadow(): void {
  u.strength.value = 0
  syncCloudShadowTexture(null)
  setCloudShadowMapTexture(null)
}

/** Currently tracked weather map texture (for lifecycle tests). */
export function cloudShadowWeatherTexture(): DataTexture | null {
  return boundWeatherTex ?? neutralWeatherTexture()
}

/** Per frame, from Environment: the numbers the shade reads. No allocation. */
export function updateCloudShadow(f: CloudShadowFrame): void {
  syncCloudShadowTexture(f.weatherTexture)
  const strength = cloudShadowStrength(f)
  u.strength.value = strength
  if (!(strength > 0)) return
  cloudShadowReach(f.light, _reach)
  ;(u.reach.value as Vector2).set(_reach.x, _reach.z)
  const safeWorldSize = Number.isFinite(f.worldSize) && f.worldSize > 0 ? f.worldSize : 2048
  const safeCells = Number.isFinite(f.cells) && f.cells > 0 ? f.cells : 1
  const safeBase = Number.isFinite(f.base) ? f.base : 400
  const safeThickness = Number.isFinite(f.thickness) && f.thickness >= 0 ? f.thickness : 0
  const safeDriftX = Number.isFinite(f.driftX) ? f.driftX : 0
  const safeDriftZ = Number.isFinite(f.driftZ) ? f.driftZ : 0
  const safeSpeed = Number.isFinite(f.speed) ? f.speed : 0
  const safeCover = Number.isFinite(f.cover) ? Math.max(0, f.cover) : 0
  const safePlanetCover = Number.isFinite(f.planetCover) ? Math.max(0, f.planetCover) : 0
  const invWorld = 1 / Math.max(1, safeWorldSize)
  const tiles = atlasTiles(safeCells), tileScale = tiles * invWorld
  u.deckBase.value = safeBase
  u.deckThickness.value = safeThickness
  u.deckHeight.value = safeBase + safeThickness * SHADOW_DECK_SHARE
  u.invSize.value = invWorld
  u.tileScale.value = tileScale
  const perCell = tiles / Math.max(1, safeCells)
  ;(u.drift.value as Vector2).set(safeDriftX * perCell, safeDriftZ * perCell)
  u.slice.value = safeThickness * SHADOW_DECK_SHARE * tileScale + (f.turn ?? 0) * 0.004
  u.speed.value = safeSpeed
  uSpeedRate.value = f.turn === undefined ? safeSpeed * (300 * 0.004) : 0
  const weatherAmount = Number.isFinite(f.weatherAmount) ? Math.max(0, Math.min(1, f.weatherAmount)) : 1
  u.cover.value = safeCover
  u.planetCover.value = safePlanetCover
  u.weather.value = weatherAmount
  ;(uShade.value as Vector3).set(
    safeCover * (1 - 0.9 * weatherAmount),
    safeCover * 1.8 * weatherAmount,
    weatherAmount * LIFT_COVER * Math.min(safePlanetCover, 1),
  )
}

/** True once a look 2 cloud graph has baked the noise the shadows are cut from. */
export function cloudShadowNoiseReady(): boolean {
  return bakedCloudAtlas() !== null
}
