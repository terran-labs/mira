/**
 * Cloud shadows on the ground and the sea (issue #386): the low cloud deck's shade on the
 * sunlight below it, so light and shadow drift across the land with the clouds overhead.
 *
 * A point on the ground looks toward the sun and asks how much cloud stands where that line
 * meets the deck. The answer is cut from the same things the deck itself is drawn from under
 * cloud look 2 (src/fx/post/cloudStrata.ts): the world's weather map (weatherMap.ts), fixed to
 * the ground, and the baked shape noise (src/fx/post/cloudAtlas.ts) drifting on the wind. So a
 * shadow lies under the cloud that throws it and moves when it moves.
 *
 *   reach    = sun.xz / max(sun.y, SHADOW_SUN_FLOOR)            metres along the ground per metre of rise
 *   place    = ground.xz + reach * (deck height - ground.y)
 *   cloud    = smoothstep(need - soft, need + soft, shape noise at place), need from the weather at place
 *   sunlight = 1 - cloud * strength
 *
 * It scales direct light only: the sun's (or the moon's) own light through the light's shadow
 * node (Environment.ts), which every lit surface that takes shadows already reads, and the
 * sea's sun glint. Sky fill, headlights and anything that glows are untouched, and the deepest
 * shadow keeps part of the sun (CLOUD_SHADOW_DARKEST), so shaded ground is dimmed, never black.
 *
 * Cost and builds: the shade is in the lit shaders at every quality level, behind a uniform,
 * so switching levels or the setting changes numbers and no shader. With the strength at 0 a
 * fragment pays one branch. With it on, one read of the weather map and one of the shape
 * noise. `weather.cloudShadows` is the setting; the quality table gives it to the levels that
 * draw the volumetric clouds.
 */
import { DataTexture, LinearFilter, RepeatWrapping, UnsignedByteType, Vector2, Vector3, type Texture } from 'three/webgpu'
import { Fn, If, clamp, float, positionWorld, renderGroup, smoothstep, texture, texture3D, time, uniform, vec3, wgslFn } from 'three/tsl'
import { enableF16, useShaderF16 } from '../../core/shaderF16'
import { COVER_FILL, COVER_MOST, LIFT_COVER, atlasTiles, coverNeed, localCover } from '../../fx/post/cloudLook'
import { bakedCloudAtlas, blankCloudVolume } from '../../fx/post/cloudAtlas'
import { neutralWeatherTexture, sampleWeatherMap, type WeatherMapData, type WeatherSample } from './weatherMap'
import { weatherCloudShadowMap } from './params'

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
  /** The clouds overhead are look 2's (post.cloudLook 2, volumetric clouds drawn, noise baked). */
  matchesClouds: boolean
}

/**
 * How strong the shadows are this frame, 0 to CLOUD_SHADOW_DARKEST. 0 with the setting off, on
 * an airless or cloudless world, with the light at or below the horizon, and whenever the
 * clouds drawn overhead are not the ones the shadows are cut from.
 */
export function cloudShadowStrength(s: CloudShadowState): number {
  if (!s.matchesClouds || !(s.setting > 0) || !(s.cover > 0) || !(s.atmosphere > 0)) return 0
  const k = Math.min(1, s.setting) * cloudShadowFade(s.lightY) * Math.min(1, Math.max(0, s.handover ?? 1)) * Math.min(1, s.atmosphere) * CLOUD_SHADOW_DARKEST
  return Number.isFinite(k) ? Math.max(0, k) : 0
}

/** Share of direct sunlight left where the shape noise reads `noise` (0 to 1) and the place needs `need`. */
export function cloudShadowLight(noise: number, need: number, strength: number): number {
  if (!Number.isFinite(noise) || !Number.isFinite(need) || !Number.isFinite(strength)) return 1
  return 1 - smooth(need - SHADOW_SOFT, need + SHADOW_SOFT, noise) * Math.max(0, Math.min(CLOUD_SHADOW_DARKEST, strength))
}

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

// One set of uniforms for the page: there is one sky at a time, and Environment keeps them current.
const u = {
  strength: uniform(0).setGroup(renderGroup) as N,
  /** Metres along the ground per metre of rise, toward the light. */
  reach: uniform(new Vector2()).setGroup(renderGroup) as N,
  deckHeight: uniform(400).setGroup(renderGroup) as N,
  /** Base height and slab thickness (m) read only by the opt-in 2D projected shadow map path. */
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
const INV_SHADOW_SPAN = 1 / (2 * SHADOW_SOFT)
const uShade = uniform(new Vector3(0, 0, 0)).setGroup(renderGroup) as N
const uSpeedRate = uniform(0).setGroup(renderGroup) as N
let weatherNode: N = null, shapeNode: N = null
let shadeLegacyFn: N = null
let shadowMapNode: N = null
let shadeMapFn: N = null
let neutralShadowMapTex: DataTexture | null = null
let boundWeatherTex: DataTexture | null = null

function neutralCloudShadowMapTexture(): DataTexture {
  if (neutralShadowMapTex) return neutralShadowMapTex
  // R = 0 (open sky, zero attenuation), G = 255 (normalized base 1.0), B = 0, A = 255.
  neutralShadowMapTex = new DataTexture(new Uint8Array([0, 255, 0, 255]), 1, 1)
  neutralShadowMapTex.type = UnsignedByteType
  neutralShadowMapTex.minFilter = LinearFilter
  neutralShadowMapTex.magFilter = LinearFilter
  neutralShadowMapTex.wrapS = RepeatWrapping
  neutralShadowMapTex.wrapT = RepeatWrapping
  neutralShadowMapTex.generateMipmaps = false
  neutralShadowMapTex.needsUpdate = true
  neutralShadowMapTex.name = 'Cloud shadow map stand-in'
  return neutralShadowMapTex
}

const cloudShadeMapEvalF16 = wgslFn(`
fn cloudShadeMapEvalF16(
  attenIn : f32, baseFracIn : f32, strengthIn : f32,
  baseHeightIn : f32, thicknessIn : f32, worldYIn : f32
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
 * read at the fragment's world position (which the planet's bend does not move,
 * src/world/curve.ts).
 *
 * Each call returns its own call of one shared function. The water reads the shade in two
 * places, each inside its own branch (its colour and its sun glint); one shared node built in
 * the first branch would leave the second reading a variable declared out of its reach.
 */
const cloudShadeEvalF16 = wgslFn(`
fn cloudShadeEvalF16(
  noiseIn : f32, weatherR : f32, weatherA : f32,
  shadeParams : vec3<f32>, strengthIn : f32, riseIn : f32
) -> f32 {
  let shaped = f16(shadeParams.x) + f16(weatherR) * f16(shadeParams.y) + f16(weatherA) * f16(shadeParams.z);
  let local = clamp(shaped, 0.0h, ${COVER_MOST.toFixed(4)}h);
  let need = 1.0h - local * ${COVER_FILL.toFixed(4)}h;
  let tCloud = (f16(noiseIn) - need) * ${INV_SHADOW_SPAN.toFixed(4)}h + 0.5h;
  if (tCloud <= 0.0h) {
    return 1.0;
  }
  let tc = min(tCloud, 1.0h);
  let c = tc * tc * (3.0h - tc * 2.0h);
  let nr = clamp(f16(min(riseIn, ${SHADOW_NEAR_DECK.toFixed(1)})) * ${(1 / SHADOW_NEAR_DECK).toFixed(5)}h, 0.0h, 1.0h);
  let fade = nr * nr * (3.0h - nr * 2.0h);
  return f32(1.0h - c * f16(strengthIn) * fade);
}
`)

export function cloudShade(world: N = positionWorld): N {
  if (weatherCloudShadowMap.value) {
    if (shadeMapFn) return shadeMapFn(world)
    shadowMapNode = texture(neutralCloudShadowMapTexture())
    shadeMapFn = Fn(([placeInWorld]: N[], builder: N) => {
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
    return shadeMapFn(world)
  }
  if (shadeLegacyFn) return shadeLegacyFn(world)
  weatherNode = texture(neutralWeatherTexture())
  // The baked atlas takes this stand-in's place when a look 2 cloud graph has made it.
  shapeNode = texture3D(blankCloudVolume())
  shadeLegacyFn = Fn(([placeInWorld]: N[], builder: N) => {
    const useF16 = useShaderF16(builder)
    if (useF16) enableF16(builder)
    const light = float(1).toVar()
    If(u.strength.greaterThan(0.001), () => {
      const rise: N = u.deckHeight.sub(placeInWorld.y).toVar()
      If(rise.greaterThan(0), () => {
        const place: N = placeInWorld.xz.add(u.reach.mul(rise)).toVar()
        const weather: N = weatherNode.sample(place.mul(u.invSize).add(0.5)).level(float(0)).toVar()
        const uvNoise = place.mul(u.tileScale).add(u.drift)
        const noise = shapeNode.sample(vec3(
          uvNoise.x,
          u.slice.add((time as N).mul(uSpeedRate)),
          uvNoise.y,
        )).level(float(0)).r
        if (useF16) {
          light.assign(cloudShadeEvalF16({
            noiseIn: noise, weatherR: weather.r, weatherA: weather.a,
            shadeParams: uShade, strengthIn: u.strength, riseIn: rise,
          }))
        } else {
          // The deck's own cover here (cloudLook.ts localCover), and the threshold it sets.
          const shaped: N = uShade.x.add(weather.r.mul(uShade.y)).add(weather.a.mul(uShade.z))
          const local: N = clamp(shaped, float(0), float(COVER_MOST))
          const need = float(1).sub(local.mul(COVER_FILL))
          const tCloud = noise.sub(need).mul(INV_SHADOW_SPAN).add(0.5).toVar()
          // Skip cloud smoothstep and deck-rise fade on open sunlit gaps between clouds (~70-85% of lit pixels).
          If(tCloud.greaterThan(0), () => {
            light.assign(float(1).sub(smoothstep(0, 1, tCloud).mul(u.strength).mul(smoothstep(0, SHADOW_NEAR_DECK, rise))))
          })
        }
      })
    })
    return light
  })
  return shadeLegacyFn(world)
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
  /** Optional active slab bounds (shares of thickness from base, cloudColumns.ts) for the 2D shadow map. */
  slabLow?: number
  slabHigh?: number
}

/** Bind the live 2D projected CloudShadowMap texture (falls back to neutral 1x1 stand-in when null). */
export function setCloudShadowMapTexture(tex: Texture | null): void {
  if (!shadowMapNode) return
  const next = tex ?? neutralCloudShadowMapTexture()
  if (shadowMapNode.value !== next) shadowMapNode.value = next
}

/** Currently bound 2D cloud shadow map texture on the opt-in shadow-map node (for tests). */
export function cloudShadowMapTexture(): Texture | null {
  return (shadowMapNode?.value as Texture | null) ?? null
}

/** Keep the shared weather texture binding on a live texture (never a disposed WeatherMap). */
export function syncCloudShadowTexture(weatherTexture: DataTexture | null): void {
  const next = weatherTexture ?? neutralWeatherTexture()
  boundWeatherTex = next
  if (weatherNode && weatherNode.value !== next) weatherNode.value = next
}

/** Zero cloud-shadow strength and release any world weather/shadow-map textures back to stand-ins. */
export function resetCloudShadow(): void {
  u.strength.value = 0
  syncCloudShadowTexture(null)
  setCloudShadowMapTexture(null)
}

/** Currently bound weather map texture on the shared cloud-shadow node (for tests). */
export function cloudShadowWeatherTexture(): DataTexture | null {
  return (weatherNode?.value as DataTexture | null) ?? boundWeatherTex
}

/** Per frame, from Environment: the numbers the shade reads. No allocation. */
export function updateCloudShadow(f: CloudShadowFrame): void {
  // Always keep the bound weather texture live even when strength is 0 (night, airless world,
  // disabled shadows, or 128 -> 256 weatherMap swap) so WebGPU bind groups never reference a
  // deferred-disposed DataTexture.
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
  const slabLow = Number.isFinite(f.slabLow) ? f.slabLow! : 0
  const slabHigh = Number.isFinite(f.slabHigh) && f.slabHigh! > slabLow ? f.slabHigh! : 1
  u.deckBase.value = safeBase + slabLow * safeThickness
  u.deckThickness.value = Math.max(1, (slabHigh - slabLow) * safeThickness)
  u.deckHeight.value = safeBase + safeThickness * SHADOW_DECK_SHARE
  u.invSize.value = invWorld
  u.tileScale.value = tileScale
  const perCell = tiles / Math.max(1, safeCells)
  ;(u.drift.value as Vector2).set(safeDriftX * perCell, safeDriftZ * perCell)
  // Which clock is a matter of numbers here and never of another shader: this one is in the sun's light, and so
  // in every lit material and the water.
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
  const atlas = bakedCloudAtlas()
  if (shapeNode && atlas && shapeNode.value !== atlas.shape) shapeNode.value = atlas.shape
}

/** True once a look 2 cloud graph has baked the noise the shadows are cut from. */
export function cloudShadowNoiseReady(): boolean {
  return bakedCloudAtlas() !== null
}
