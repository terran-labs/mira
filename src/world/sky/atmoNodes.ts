/**
 * The planetary atmosphere (planetaryAtmo.ts) as shader nodes: its uniforms, the optical depth
 * table as a texture made at run time, the sky ray's march and the cloud shell's mapping.
 *
 * One set of uniforms for every material that reads them (the sky, the sun shaft mask), on
 * the render group and refreshed on every render from `atmoLive`, the pattern curve.ts uses:
 * an object-group uniform stayed frozen at its first upload in r187. With the gate off
 * (shape.w 0) every caller selects its old value and nothing here reaches the picture.
 */
import { ClampToEdgeWrapping, DataTexture, DataUtils, HalfFloatType, LinearFilter, RepeatWrapping, RGBAFormat, Vector2, Vector3, Vector4, type Texture } from 'three/webgpu'
import { Break, Fn, If, Loop, abs, acos, atan, clamp, dot, exp, float, inverseSqrt, length, max, min, mix, pow, renderGroup, select, smoothstep, sqrt, texture, uniform, vec2, vec3, vec4, wgslFn } from 'three/tsl'
import { enableF16, useShaderF16 } from '../../core/shaderF16'
import { stampSwappableTexture } from '../../core/textureLifecycle'
import { ATMO_LUT_SIZE, ATMO_MAX_STEPS, LOCAL_SUN, MIE_SCALE_SHARE, RAYLEIGH_SCALE_SHARE, SUN_PATH_ALT_COMPRESS, SUN_PATH_MS_CAP, SUN_PATH_MS_GAIN, SUN_PATH_MS_START, SUN_PATH_OZONE_G, atmoLive, type AtmoLut } from './planetaryAtmo'
import { duskLiftU, lightSpreadU, spreadUp } from './terminatorNodes'
import { CUTOFF_ANGLE } from './skyMath'
import { SKY_SHADE_CELLS } from '../weather/skyShade'
import { limbEasedHeight } from '../curve'

type N = any // TSL node

const shapeValue = new Vector4(), lightValue = new Vector4(), extraValue = new Vector4()
const derivedValue = new Vector4(), derived2Value = new Vector4(), derived3Value = new Vector4()
const tauRValue = new Vector3(), tauMValue = new Vector3(), groundValue = new Vector3(), floorValue = new Vector4()
const dustAValue = new Vector4(), dustBValue = new Vector4(), dustCValue = new Vector4(), dustDValue = new Vector4()
const sunPathValue = new Vector2()
const liveU = <T,>(value: T, read: () => T): N => (uniform(value as never) as N).setGroup(renderGroup).onRenderUpdate(read)

const LUT_SCALE = (ATMO_LUT_SIZE - 1) / ATMO_LUT_SIZE
const LUT_HALF_TEXEL = 0.5 / ATMO_LUT_SIZE
const LUT_MAX_TEXEL = 1 - LUT_HALF_TEXEL
const LUT_SUN_SCALE = (ATMO_LUT_SIZE - 1) / (2 * ATMO_LUT_SIZE)
let lastDerivedR = NaN, lastDerivedH = NaN, lastDerivedAlt = NaN
let lastDerived2R = NaN, lastDerived2H = NaN, lastDerived2Cloud = NaN
let lastDerived3R = NaN, lastDerived3H = NaN, lastDerived3Alt = NaN, lastDerived3Limb = NaN, lastDerived3Air = NaN

export const atmoU = {
  /** (planet radius, shell height, camera altitude, gate). */
  shape: liveU(shapeValue, () => shapeValue.set(atmoLive.radius, atmoLive.height, atmoLive.altitude, atmoLive.on)),
  /** (brightness scale, ray steps, sine of the ornaments' dip, air left at the camera). */
  light: liveU(lightValue, () => lightValue.set(atmoLive.sunScale * atmoLive.glow, atmoLive.steps, atmoLive.limb, atmoLive.air)),
  /** (cloud shell height, daylight star brightness, the sun disc's intensity, the planet's own air 0 to 1). */
  extra: liveU(extraValue, () => extraValue.set(atmoLive.cloudHeight, atmoLive.starGain, atmoLive.discE, atmoLive.planetAir)),
  /** The upper air's daylight hold for the camera, scale heights of air given back (planetaryAtmo.upperDaylightLift). */
  daylightLift: (uniform(0) as N).setGroup(renderGroup).onRenderUpdate(() => atmoLive.daylightLift),
  /** Precomputed per-render (R + H, R + h0, 1 / H, (R + h0)^2) to skip per-sky-pixel divisions. */
  derived: liveU(derivedValue, () => {
    const r = atmoLive.radius, h = atmoLive.height, alt = atmoLive.altitude
    if (r !== lastDerivedR || h !== lastDerivedH || alt !== lastDerivedAlt) {
      lastDerivedR = r; lastDerivedH = h; lastDerivedAlt = alt
      const rc = r + alt
      derivedValue.set(r + h, rc, 1 / Math.max(1e-6, h), rc * rc)
    }
    return derivedValue
  }),
  /** Precomputed per-render (-1 / (H * RAYLEIGH_SCALE_SHARE), LUT_SCALE / H, R + cloud, 1 / (R + cloud)). */
  derived2: liveU(derived2Value, () => {
    const r = atmoLive.radius, h = atmoLive.height, cloud = atmoLive.cloudHeight
    if (r !== lastDerived2R || h !== lastDerived2H || cloud !== lastDerived2Cloud) {
      lastDerived2R = r; lastDerived2H = h; lastDerived2Cloud = cloud
      const invH = 1 / Math.max(1e-6, h)
      const shell = r + cloud
      derived2Value.set(-invH / RAYLEIGH_SCALE_SHARE, invH * LUT_SCALE, shell, 1 / Math.max(1e-6, shell))
    }
    return derived2Value
  }),
  /** Precomputed per-render (1 / (limb + 1), 1 / max(planetAir, 1e-3), 1 / R, orbit-surface blend). */
  derived3: liveU(derived3Value, () => {
    const r = atmoLive.radius, h = atmoLive.height, alt = atmoLive.altitude
    const limb = atmoLive.limb, air = atmoLive.planetAir
    if (r !== lastDerived3R || h !== lastDerived3H || alt !== lastDerived3Alt || limb !== lastDerived3Limb || air !== lastDerived3Air) {
      lastDerived3R = r; lastDerived3H = h; lastDerived3Alt = alt; lastDerived3Limb = limb; lastDerived3Air = air
      const t = Math.max(0, Math.min(1, (alt / Math.max(1e-6, h) - 0.1) / 0.9))
      derived3Value.set(1 / (limb + 1), 1 / Math.max(air, 1e-3), 1 / Math.max(1e-6, r), t * t * (3 - 2 * t))
    }
    return derived3Value
  }),
  tauR: liveU(tauRValue, () => tauRValue.set(atmoLive.tauR[0], atmoLive.tauR[1], atmoLive.tauR[2])),
  tauM: liveU(tauMValue, () => tauMValue.set(atmoLive.tauM[0], atmoLive.tauM[1], atmoLive.tauM[2])),
  ground: liveU(groundValue, () => groundValue.set(atmoLive.ground[0], atmoLive.ground[1], atmoLive.ground[2])),
  /**
   * The solid planet for the ground test (issue 489): (its radius as the ray meets it, 1 while
   * that is below the planet's own radius, on a dry world or with the camera below its floor, and
   * 1 / that radius). On a world with its sea at 0, from height 0 up, it is (radius, 0, 1 / radius).
   */
  /** Martian dust (marsSky.ts): (broad lobe per channel, on), (forward lobe per channel, its asymmetry), (extinction per channel, its phase scale). */
  dustA: liveU(dustAValue, () => dustAValue.set(atmoLive.dust.broad[0], atmoLive.dust.broad[1], atmoLive.dust.broad[2], atmoLive.on > 0 ? atmoLive.dust.on : 0)),
  dustB: liveU(dustBValue, () => dustBValue.set(atmoLive.dust.forward[0], atmoLive.dust.forward[1], atmoLive.dust.forward[2], atmoLive.dust.forwardG)),
  dustC: liveU(dustCValue, () => {
    const g = atmoLive.dust.forwardG
    return dustCValue.set(atmoLive.dust.ext[0], atmoLive.dust.ext[1], atmoLive.dust.ext[2], 0.07957747154594767 * (1 - g * g))
  }),
  /** (the broad lobe's asymmetry, its square, its phase scale, unused). */
  dustD: liveU(dustDValue, () => {
    const g = atmoLive.dust.broadG
    return dustDValue.set(g, g * g, 0.07957747154594767 * (1 - g * g), 0)
  }),
  floor: liveU(floorValue, () => {
    const g = atmoLive.on > 0 && atmoLive.groundRadius > 0 ? atmoLive.groundRadius : atmoLive.radius
    return floorValue.set(g, g < atmoLive.radius ? 1 : 0, 1 / Math.max(1e-6, g), 0)
  }),
  /** (sky.atmoSunPath > 0 gate, sunPathPin for the camera now) (issue 649). */
  sunPath: liveU(sunPathValue, () => sunPathValue.set(atmoLive.sunPath > 0 ? 1 : 0, atmoLive.sunPathPin)),
}
/** 1 while each step of a sky ray takes its own share of the sun (planetaryAtmo's `local`, sky.orbitalTerminator). */
const localU: N = liveU(0, () => atmoLive.local)
/** Precomputed 1 / max(1, steps) per render so atmoMarchNode multiplies instead of dividing per sky pixel. */
const invStepsU: N = liveU(1 / 12, () => 1 / Math.max(1, atmoLive.steps))
/** True while sky.planetaryAtmo is on. */
export const atmoOn: N = atmoU.shape.w.greaterThan(0.5)

// The table: half floats filter on every WebGL 2 and WebGPU device, full floats do not.
const lutData = new Uint16Array(ATMO_LUT_SIZE * ATMO_LUT_SIZE * 4)
const lutTexture = new DataTexture(lutData, ATMO_LUT_SIZE, ATMO_LUT_SIZE, RGBAFormat, HalfFloatType)
lutTexture.name = 'Atmosphere optical depth'
lutTexture.magFilter = lutTexture.minFilter = LinearFilter
lutTexture.wrapS = lutTexture.wrapT = ClampToEdgeWrapping
lutTexture.generateMipmaps = false
lutTexture.needsUpdate = true
const lutNode: N = texture(lutTexture)
// Issue 649 (sky.atmoSunPath): Earth-like sun optical depth table; sampled only when sky.atmoSunPath > 0.
const sunLutData = new Uint16Array(ATMO_LUT_SIZE * ATMO_LUT_SIZE * 4)
const sunLutTexture = new DataTexture(sunLutData, ATMO_LUT_SIZE, ATMO_LUT_SIZE, RGBAFormat, HalfFloatType)
sunLutTexture.name = 'Atmosphere sun optical depth'
sunLutTexture.magFilter = sunLutTexture.minFilter = LinearFilter
sunLutTexture.wrapS = sunLutTexture.wrapT = ClampToEdgeWrapping
sunLutTexture.generateMipmaps = false
sunLutTexture.needsUpdate = true
const sunLutNode: N = texture(sunLutTexture)

// Shafts in the planet's air (issue 387, sky.limbShafts). Each step of a sky ray asks whether
// the sun reaches it: the land's shadow stands over it (the sky's own shade map, weather/skyShade.ts)
// or a cloud lies between it and the sun (the weather map, weather/weatherMap.ts). A step in
// shade scatters less, so the light between mountains and cloud shows as shafts through the
// shell, from under it and from orbit. Both maps lie on the flat tile, so a step's place on the
// round planet is turned back onto it (curve.ts: arc length on the sphere is distance on the tile).
// Two samplers in the sky's own shader, read only while the strength is above nothing.

/**
 * The shade's softness: a step's light fades over this many metres of height round a shadow's top,
 * and over no less than one cell of the shade map (#823), so the map's bilinear cells never print.
 */
export const SHAFT_SOFT = 18
/** The cloud deck's fade round its base, as a share of a march step (#809). */
export const SHAFT_STEP_SOFT = 0.3
/** Weather cover between which a cloud goes from letting the sun through to its full shade. */
export const SHAFT_CLOUD_FROM = 0.5, SHAFT_CLOUD_TO = 0.85
/**
 * The most a cloud takes of a step's sun: its shade is never black, light comes round it. The beta value of
 * sky.shaftCloudShade (#556, ported from d6344b780); production keeps 0.7 until the owner signs off.
 */
export const SHAFT_CLOUD_MOST = 0.45
/**
 * The sky light scattered more than once that stays inside a shaft's shadow, a share of the step's sun
 * (#556, ported from pico/sky-fog-556 d6344b780): without it the day's blue sky behind bright cloud was
 * crushed to grey and near black (Alpine 373048, sun 10 degrees up; frames on #556). The default of
 * sky.shaftSkyFloor, the same on beta and production (#680): at this value the grey is about 40 percent lifted.
 */
export const SHAFT_SKY_FLOOR = 0.38
/** Sun heights, degrees, between which that floor goes from its low-sun value to the day's (#823). */
export const SHAFT_LOW_SUN = 8, SHAFT_DAY_SUN = 16
/** A cloud's shade is looked for no further than this toward a low sun, metres along the ground. */
export const SHAFT_CLOUD_REACH = 2600

const ramp = (from: number, to: number, x: number) => { const t = Math.min(1, Math.max(0, (x - from) / (to - from))); return t * t * (3 - 2 * t) }
/** Share of the sun reaching a point `height` high where the land's shadow tops out at `ceiling`: 0 deep in it, 1 clear of it. */
export function shaftLand(height: number, ceiling: number, soft: number): number {
  if (!Number.isFinite(height + ceiling + soft)) return 1
  const s = Math.max(1e-3, soft)
  return ramp(ceiling - s, ceiling + s, height)
}
/**
 * Share of one march step that is clear of the land's shadow (#823). The march takes 8 to 12 steps
 * through hundreds of metres of air each; asking only at a step's middle flipped the whole step
 * from lit to shaded at one sharp line, so a low sun drew the sky in hard wedges and arcs, and
 * where a step sat at the shadow's top the shade map's cells printed. `clearA` and `clearB` are
 * height above the shadow's top at the step's two ends, taken as linear between them; the result
 * is the step's mean of a ramp `soft` metres either side of the top. It moves continuously with
 * the view, so neighbouring steps blend and the sum has no edges, and it adds no noise.
 */
export function shaftLandStep(clearA: number, clearB: number, soft: number): number {
  if (!Number.isFinite(clearA + clearB + soft)) return 1
  const w = Math.max(1e-3, soft)
  const G = (x: number) => x <= -w ? 0 : x >= w ? x : (x + w) * (x + w) / (4 * w)
  const d = clearB - clearA
  const mean = Math.abs(d) > 1e-3 * w ? (G(clearB) - G(clearA)) / d : (clearA + clearB) / (4 * w) + 0.5
  return Math.min(1, Math.max(0, mean))
}
const shaftLandStepNode = (a: N, b: N, w: N): N => {
  const G = (x: N): N => select(x.lessThanEqual(w.negate()), float(0.0),
    select(x.greaterThanEqual(w), x, x.add(w).mul(x.add(w)).div(w.mul(4.0))))
  const d = b.sub(a).toVar() as N
  const exact = G(b).sub(G(a)).div(select(abs(d).greaterThan(w.mul(1e-3)), d, float(1.0)))
  const near = a.add(b).div(w.mul(4.0)).add(0.5)
  return clamp(select(abs(d).greaterThan(w.mul(1e-3)), exact, near), 0.0, 1.0)
}
/** Share of the sun a cloud of weather cover `cover` lets through, under a sky whose cloud setting is `amount` (0 to 1). */
export function shaftCloud(cover: number, amount: number, most = SHAFT_CLOUD_MOST): number {
  if (!Number.isFinite(cover + amount)) return 1
  const m = Math.min(1, Math.max(0, Number.isFinite(most) ? most : SHAFT_CLOUD_MOST))
  return 1 - m * Math.min(1, Math.max(0, amount)) * ramp(SHAFT_CLOUD_FROM, SHAFT_CLOUD_TO, cover)
}
/**
 * The sky floor for a sun of height `sunY` (the sine). A mountain over a low sun shades the whole dusk sky,
 * so there more of its light stays (`low`, #823); by day a cloud's or a ridge's shadow is one shaft among
 * lit air and keeps its contrast (`day`, #494 and #556).
 */
export function shaftSkyFloorAt(sunY: number, day: number, low: number): number {
  const height = Math.asin(Math.min(1, Math.max(-1, Number.isFinite(sunY) ? sunY : 1))) * 180 / Math.PI
  const floor = low + (day - low) * ramp(SHAFT_LOW_SUN, SHAFT_DAY_SUN, height)
  return Math.min(1, Math.max(0, Number.isFinite(floor) ? floor : SHAFT_SKY_FLOOR))
}
/** A step's sun after the shade, at `strength` (sky.limbShafts): between the step's own sun and none of it. */
export function shaftSun(stepSun: number, land: number, cloud: number, strength: number, skyFloor = SHAFT_SKY_FLOOR): number {
  const k = Math.min(1, Math.max(0, Number.isFinite(strength) ? strength : 0))
  const rawLit = Math.min(1, Math.max(0, land)) * Math.min(1, Math.max(0, cloud))
  const floor = Math.min(1, Math.max(0, Number.isFinite(skyFloor) ? skyFloor : SHAFT_SKY_FLOOR))
  const lit = floor + (1 - floor) * (Number.isFinite(rawLit) ? rawLit : 1)
  const out = stepSun * (1 - k + k * lit)
  return Number.isFinite(out) ? Math.min(Math.max(0, stepSun), Math.max(0, out)) : 0
}
/**
 * Where a point of the round planet lies on the flat tile, as metres from the camera: (`px`,
 * `pz`) level from the camera and `py` from the planet's centre, for a planet of radius
 * `radius`. Nothing for a point on the far half of the planet: the tile does not reach there.
 */
export function shaftTile(px: number, py: number, pz: number, radius: number): { x: number; z: number } | null {
  const flat = Math.hypot(px, pz)
  if (!(py > 0) || !Number.isFinite(flat + py + radius)) return null
  if (flat < 1e-6) return { x: 0, z: 0 }
  const k = radius * Math.atan(flat / py) / flat
  return { x: px * k, z: pz * k }
}

/** What the sky's shader reads for the shafts, written by Environment each frame. `strength` 0 skips all of it. `crisp` is the space sun's share (spaceSunCrisp). `skyFloor` is sky.shaftSkyFloor and `cloudMost` sky.shaftCloudShade. `table` is the shade table's strength (sky.shadeTable, #954), 0 wherever `strength` shades the sky's own steps. */
export const atmoShade = { strength: 0, invSize: 1 / 2048, camX: 0, camZ: 0, top: 500, landTop: 260, cloud: 0, cloudHeight: 380, weatherInvSize: 1 / 2048, crisp: 0, skyFloor: 0, cloudMost: 0.7, blend: 1, table: 0 }
const blankHalf = new DataTexture(new Uint16Array(4), 1, 1, RGBAFormat, HalfFloatType)
blankHalf.name = 'Limb shaft shade stand-in'
// Match the real shade map's filter and wrap state BEFORE texture() builds the
// sky-dome WGSL: Three.js r187 treats a NearestFilter DataTexture as unfilterable and permanently
// compiles integer textureLoad + ClampToEdge instead of hardware-filtered textureSampleLevel (#809).
blankHalf.magFilter = blankHalf.minFilter = LinearFilter
blankHalf.wrapS = blankHalf.wrapT = RepeatWrapping
blankHalf.generateMipmaps = false
stampSwappableTexture(blankHalf)
const blankByte = new DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1, RGBAFormat)
blankByte.name = 'Limb shaft weather stand-in'
blankByte.magFilter = blankByte.minFilter = LinearFilter
blankByte.wrapS = blankByte.wrapT = RepeatWrapping
blankByte.generateMipmaps = false
stampSwappableTexture(blankByte)
const shadeNode: N = texture(blankHalf)
const weatherNode: N = texture(blankByte)
const shadeValue = new Vector4(), shade2Value = new Vector4()
const shadeU: N = liveU(shadeValue, () => shadeValue.set(atmoShade.strength, atmoShade.invSize, atmoShade.camX, atmoShade.camZ))
const shade2U: N = liveU(shade2Value, () => shade2Value.set(atmoShade.top, atmoShade.cloud, atmoShade.cloudHeight, atmoShade.weatherInvSize))
/** The sky's shade glides from the working out before (red) to the latest (green): weather/skyShade.ts. */
const shadeBlendU: N = liveU(1, () => atmoShade.blend)
const shadeCeiling = (uv: N): N => {
  const cell = shadeNode.sample(uv).level(float(0)).toVar() as N
  return mix(cell.r, cell.g, shadeBlendU)
}
const shadeLandTopU: N = liveU(260, () => atmoShade.landTop)
const shadeSkyFloorU: N = liveU(0, () => atmoShade.skyFloor)
const shadeCloudMostU: N = liveU(0.7, () => atmoShade.cloudMost)
/** The shade table's strength now, for a table that holds the shaded sky itself (SkyViewLut.ts). */
export const shadeTableU: N = liveU(0, () => atmoShade.table)
/**
 * How far the sun has sharpened, 0 to 1 (issue 387, sky.spaceSun): none in the planet's full
 * air, all of it above the air, by the setting. `air` is the air at the camera, 1 at the sea
 * to 0 in space.
 */
export function spaceSunCrisp(setting: number, air: number): number {
  if (!Number.isFinite(setting + air)) return 0
  const thin = 1 - Math.min(1, Math.max(0, air))
  return Math.min(1, Math.max(0, setting)) * thin * thin * (3 - 2 * thin)
}
/** The space sun's share now, for the sky's shader: 0 leaves the sun exactly as shipped. */
export const spaceSunU: N = liveU(0, () => atmoShade.crisp)

/**
 * Hand the shader the sky's shade map (weather/skyShade.ts) and the cloud cover map.
 * A swap of textures, never a shader build. Null for none.
 */
export function setAtmoShadeMaps(shade: DataTexture | null, weather: Texture | null): void {
  const s = shade ?? blankHalf, w = weather ?? blankByte
  if (shadeNode.value !== s) shadeNode.value = s
  if (weatherNode.value !== w) weatherNode.value = w
}

/** Currently bound limb-shaft shade and weather textures (for tests). */
export function getAtmoShadeMaps(): { shade: DataTexture; weather: Texture } {
  return { shade: shadeNode.value as DataTexture, weather: weatherNode.value as Texture }
}

let atmoLutVersion = 0
export function getAtmoLutVersion(): number { return atmoLutVersion }

/** Copy a rebuilt table to the GPU's. A texture upload, never a shader build. */
export function writeAtmoLut(lut: AtmoLut): void {
  const src = lut.data, toHalfFloat = DataUtils.toHalfFloat
  for (let i = 0; i < lutData.length; i++) {
    const v = src[i]
    lutData[i] = v === 0 ? 0 : (v === 1 ? 0x3c00 : toHalfFloat(v))
  }
  lutTexture.needsUpdate = true
  atmoLutVersion++
}

/** Copy the Earth-like sun optical depth table to the GPU's (issue 649). A texture upload, never a shader build. */
export function writeAtmoSunLut(lut: AtmoLut): void {
  const src = lut.data, toHalfFloat = DataUtils.toHalfFloat
  for (let i = 0; i < sunLutData.length; i++) {
    const v = src[i]
    sunLutData[i] = v === 0 ? 0 : (v === 1 ? 0x3c00 : toHalfFloat(v))
  }
  sunLutTexture.needsUpdate = true
  atmoLutVersion++
}

/**
 * How much finer the cloud pattern is drawn on the shell than the flat layer's mapping gives.
 * The flat layer runs to infinity at the horizon, so most of its sky is far, small cloud; a
 * shell 380 m over a 770 m planet meets the horizon two cloud heights away, and at the flat
 * layer's scale that is one cloud filling the sky.
 */
const CLOUD_SHELL_DETAIL = 5

export interface AtmoRayVars { light: N; through: N; column: N; ground: N }

/**
 * How the shade table's march differs from the dome's (sky.shadeTable, #954). Chosen in JavaScript as the graph
 * is built: without it atmoMarchNode is the shipped march, word for word.
 */
export interface AtmoTableShade {
  /** How strong the shade is, in place of sky.limbShafts' strength, which is 0 at the levels that read the table. */
  readonly strength: N
  /** Steps along the ray, in place of the level's own. */
  readonly steps: number
  /** If given, takes the share of the ray's light the shade leaves, per channel: 1 where the ray carries no light. */
  readonly kept?: N
}

/**
 * Hardware f16 atmosphere scattering step for WebGPU devices with `shader-f16`.
 * Keeps ray-sphere geometry (t, pr, h) in f32 while executing the per-step vec3 exp()
 * and Rayleigh/Mie scattering accumulation in native vec3<f16> (2x ALU throughput, half register pressure).
 */
const atmoScatterStepF16 = wgslFn(`
fn atmoScatterStepF16(
  midR: f32, midM: f32, dR: f32, dM: f32, stepSun: f32,
  negTauR: vec3<f32>, negTauM: vec3<f32>, tauRPhase: vec3<f32>, tauMPhase: vec3<f32>
) -> vec3<f32> {
  let ext = vec3<f16>(negTauR) * f16(min(midR, 65000.0)) + vec3<f16>(negTauM) * f16(min(midM, 65000.0));
  if (max(ext.x, max(ext.y, ext.z)) > -16.0h) {
    let gone = exp(ext);
    let rP = vec3<f16>(min(tauRPhase, vec3<f32>(60000.0)));
    let mP = vec3<f16>(min(tauMPhase, vec3<f32>(60000.0)));
    return vec3<f32>((rP * f16(dR) + mP * f16(dM)) * gone * f16(stepSun));
  }
  return vec3<f32>(0.0);
}
`)

function atmoScatterStepNode(
  midR: N, midM: N, dR: N, dM: N, stepSun: N,
  negTauR: N, negTauM: N, tauRPhase: N, tauMPhase: N,
): N {
  return Fn((_: unknown[], builder: N) => {
    if (useShaderF16(builder)) {
      enableF16(builder)
      return atmoScatterStepF16({ midR, midM, dR, dM, stepSun, negTauR, negTauM, tauRPhase, tauMPhase })
    }
    const out = vec3(0.0).toVar() as N
    const ext = negTauR.mul(midR).add(negTauM.mul(midM)).toVar() as N
    // Skip vec3 exp() on planet-shadowed / deep-night steps where all 3 channels attenuate below 1.2e-7.
    If(max(ext.x, max(ext.y, ext.z)).greaterThan(-16), () => {
      const gone = exp(ext)
      out.assign(tauRPhase.mul(dR).add(tauMPhase.mul(dM)).mul(gone).mul(stepSun))
    })
    return out
  })()
}

/**
 * planetaryAtmo.atmoMarch as nodes: assigns the ray's scattered light, what it lets through,
 * the air it crossed and whether it ends on the planet into `out` (vars the caller declared).
 * Call inside a shader function, under `If(atmoOn)`.
 */
export function atmoMarchNode(direction: N, sunDir: N, g: N, out: AtmoRayVars, cosThetaIn?: N, mieParams?: N, includeLimbShafts = true, table?: AtmoTableShade): void {
  const R = atmoU.shape.x as N, h0 = atmoU.shape.z as N, steps = (table ? float(table.steps) : atmoU.light.y) as N
  const shadeStrength = (table ? table.strength : shadeU.x) as N
  const top = atmoU.derived.x as N, rc = atmoU.derived.y as N
  // The solid ground: the planet's own sphere from height 0 up, lower below it (skyGroundRadius).
  const Rg = atmoU.floor.x as N
  const mu = direction.y as N
  const dirFlat = length(direction.xz).toVar() as N
  const rs = rc.mul(dirFlat).toVar() as N
  // Products, not differences of squares: exact where a ray grazes a large sphere.
  const discGround = Rg.sub(rs).mul(Rg.add(rs)).toVar() as N
  const ground = mu.lessThan(0.0).and(discGround.greaterThan(0.0))
  out.ground.assign(select(ground, 1.0, 0.0))
  // Uniform guard skips the entire 8-12 step atmosphere raymarch on airless worlds (planetAir == 0).
  const discTop = top.sub(rs).mul(top.add(rs)).toVar() as N
  If(atmoU.extra.w.greaterThan(1e-6).and(discTop.greaterThan(0.0)), () => {
    const b = rc.mul(mu).toVar() as N
    const rootTop = sqrt(discTop).toVar() as N
    const t0 = max(0.0, b.negate().sub(rootTop)).toVar() as N
    const t1 = rootTop.sub(b).toVar() as N
    If(ground, () => { t1.assign(min(t1, b.negate().sub(sqrt(max(discGround, 0.0))))) })
    If(t1.greaterThan(t0), () => {
      const hasSunLight = atmoU.light.x.greaterThan(1e-6).toVar() as N
      const cosTheta = (cosThetaIn ?? dot(direction, sunDir).toVar()) as N
      const tauR = atmoU.tauR as N
      const tauM = atmoU.tauM as N
      // Martian dust (marsSky.ts) dims every colour alike: its own extinction; elsewhere the shipped Mie's.
      const dustOn = atmoU.dustA.w.greaterThan(0.5).toVar() as N
      const negTauR = tauR.negate().toVar() as N
      const negTauM = select(dustOn, tauM.mul(atmoU.dustC.xyz), tauM).negate().toVar() as N
      const tauRPhase = vec3(0.0).toVar() as N
      const tauMPhase = vec3(0.0).toVar() as N
      const rcSunY = float(0.0).toVar() as N
      const sunDotStep = float(0.0).toVar() as N
      const ds = t1.sub(t0).mul(table ? float(1 / table.steps) : invStepsU).toVar() as N
      // Skip Rayleigh/Mie phase math on deep-night frames where sunScale == 0.
      If(hasSunLight, () => {
        const c = cosTheta.mul(0.5).add(0.5).toVar() as N
        const rPhase = float(0.05968310365946075).mul(float(1.0).add(c.mul(c)))
        const g2 = (mieParams ? mieParams.x : g.mul(g).toVar()) as N
        const mieScale = (mieParams ? mieParams.y : float(0.07957747154594767).mul(float(1.0).sub(g2))) as N
        const mDen = max(1e-6, float(1.0).sub(g.mul(2.0).mul(cosTheta)).add(g2))
        const invSqrtM = inverseSqrt(mDen).toVar() as N
        const mPhase = mieScale.mul(invSqrtM).mul(invSqrtM).mul(invSqrtM)
        tauRPhase.assign(tauR.mul(rPhase))
        tauMPhase.assign(tauM.mul(mPhase))
        // Martian dust: a broad warm lobe and a narrow blue forward one (marsSky.ts). Uniform branch.
        If(dustOn, () => {
          const fg = atmoU.dustB.w as N
          const fDen = max(1e-6, float(1.0).sub(fg.mul(2.0).mul(cosTheta)).add(fg.mul(fg)))
          const invSqrtF = inverseSqrt(fDen).toVar() as N
          const fPhase = (atmoU.dustC.w as N).mul(invSqrtF).mul(invSqrtF).mul(invSqrtF)
          const bg = atmoU.dustD.x as N
          const bDen = max(1e-6, float(1.0).sub(bg.mul(2.0).mul(cosTheta)).add(atmoU.dustD.y))
          const invSqrtB = inverseSqrt(bDen).toVar() as N
          const bPhase = (atmoU.dustD.z as N).mul(invSqrtB).mul(invSqrtB).mul(invSqrtB)
          tauMPhase.assign(tauM.mul(atmoU.dustA.xyz.mul(bPhase).add(atmoU.dustB.xyz.mul(fPhase))))
        })
        rcSunY.assign(rc.mul(sunDir.y))
        sunDotStep.assign(ds.mul(cosTheta))
      })
      // Use CPU-precomputed reciprocals and scale terms out of the 8-12 step sky march.
      const negInvHr = atmoU.derived2.x as N
      const exactMieQuartic = RAYLEIGH_SCALE_SHARE === MIE_SCALE_SHARE * 4
      const invH = exactMieQuartic ? null : atmoU.derived.z as N
      const negInvHm = exactMieQuartic ? negInvHr : invH.mul(-1 / MIE_SCALE_SHARE).toVar() as N
      const dsOverHr = ds.mul(negInvHr.negate()).toVar() as N
      const dsOverHm = exactMieQuartic ? dsOverHr.mul(4.0).toVar() as N : ds.mul(invH).mul(1 / MIE_SCALE_SHARE).toVar() as N
      const hLutScale = atmoU.derived2.y as N
      const rc2 = atmoU.derived.w as N
      const b2 = b.mul(2.0).toVar() as N
      // Hoist loop-invariant limb-shaft projection and threshold terms outside the 8-12 step march.
      const shaftOn = includeLimbShafts ? shadeStrength.greaterThan(0.001).toVar() as N : null
      // The land's shadow: one cell of the shade map in metres (shadeU.y is 1 / world size). The step's own
      // length is covered by shaftLandStep, the share of the step clear of the shadow (#823).
      const shaftSoft = includeLimbShafts ? max(float(SHAFT_SOFT), float(1 / SKY_SHADE_CELLS).div(max(shadeU.y, 1e-9))).toVar() as N : null
      const halfDs = ds.mul(0.5).toVar() as N
      // The cloud deck's base is still read at each step's middle. Along steep upward rays dh = ds * |mu| can
      // exceed 2 * (ds * SHAFT_STEP_SOFT), slicing it into concentric shells; widen its fade with |mu| (#809).
      const cloudSoft = includeLimbShafts ? max(float(SHAFT_SOFT), ds.mul(max(float(SHAFT_STEP_SOFT), abs(mu).mul(0.75)))).toVar() as N : null
      const shaftLandLimit = includeLimbShafts ? shadeLandTopU.add(shaftSoft).toVar() as N : null
      const shaftCloudOn = includeLimbShafts ? shade2U.y.greaterThan(0.001).and(sunDir.y.greaterThan(0.03)).toVar() as N : null
      const shaftCloudTop = includeLimbShafts ? shade2U.z.add(cloudSoft).toVar() as N : null
      const shaftInvSunY = includeLimbShafts ? float(1.0).div(max(sunDir.y, 0.03)).toVar() as N : null
      const shaftDirR = includeLimbShafts ? select(dirFlat.greaterThan(1e-5), direction.xz.mul(R.div(max(dirFlat, 1e-5))), vec2(0.0)).toVar() as N : null
      const shaftActiveTop = includeLimbShafts ? select(shaftCloudOn, max(shaftLandLimit, shaftCloudTop), shaftLandLimit).min(shade2U.x).toVar() as N : null
      const sunPathOn = (atmoU.sunPath.x as N).greaterThan(0.5)
      const sunPathPinU = atmoU.sunPath.y as N
      const sunPathAltScale = float(1.0).sub(sunPathPinU.mul(SUN_PATH_ALT_COMPRESS)).toVar() as N
      const avgTauR = tauR.x.add(tauR.y).add(tauR.z).mul(1 / 3).toVar() as N
      const avgTauM = negTauM.x.add(negTauM.y).add(negTauM.z).mul(-1 / 3).toVar() as N
      const blueSky = max(float(0.0), tauR.z.sub(tauR.x)).div(max(tauR.z, float(1e-6))).toVar() as N
      const colR = float(0.0).toVar() as N, colM = float(0.0).toVar() as N
      const light = vec3(0.0).toVar() as N
      // The same light with no shade on it, for the share the shade leaves (the shade table only).
      const plain = table?.kept ? vec3(0.0).toVar() as N : null
      const t = t0.add(ds.mul(0.5)).toVar() as N
      const sunDot = rcSunY.add(t.mul(cosTheta)).toVar() as N
      Loop(ATMO_MAX_STEPS, ({ i }: N) => {
        If(float(i).greaterThanEqual(steps), () => { Break() })
        const q = t.mul(t.add(b2)).toVar() as N
        const prSq = rc2.add(q).toVar() as N
        const invPr = inverseSqrt(prSq).toVar() as N
        const pr = prSq.mul(invPr)
        const h = max(0.0, h0.add(q.div(pr.add(rc)))).toVar() as N
        const eR = exp(h.mul(negInvHr)).toVar() as N
        const dR = eR.mul(dsOverHr).toVar() as N
        // MIE_SCALE_SHARE = RAYLEIGH_SCALE_SHARE / 4 -> exp(-h/hm) = exp(-4*h/hr) = eR^4 (saves 1 exp per step).
        const eR2 = eR.mul(eR).toVar() as N
        const eM = exactMieQuartic ? eR2.mul(eR2) : exp(h.mul(negInvHm))
        const dM = eM.mul(dsOverHm).toVar() as N
        // Uniform guard skips 8-12 LUT fetches + vec3 exp() per sky pixel on deep-night frames (sunScale == 0).
        If(hasSunLight, () => {
          const sunCos = sunDot.mul(invPr).toVar() as N
          const lutU = clamp(h.mul(hLutScale).add(LUT_HALF_TEXEL), LUT_HALF_TEXEL, LUT_MAX_TEXEL).toVar() as N
          const lutV = clamp(sunCos.mul(LUT_SUN_SCALE).add(0.5), LUT_HALF_TEXEL, LUT_MAX_TEXEL).toVar() as N
          // Issue 649 (sky.atmoSunPath): Earth-like sun optical path while keeping the small planet's
          // view geometry, horizon and terminator. Uniform branch: off on production default.
          const toSun = vec4(0.0).toVar() as N
          If(sunPathOn, () => {
            const pathU = clamp(h.mul(hLutScale).mul(sunPathAltScale).add(LUT_HALF_TEXEL), LUT_HALF_TEXEL, LUT_MAX_TEXEL)
            const pathCos = mix(sunCos, sunDir.y, sunPathPinU)
            const pathV = clamp(pathCos.mul(LUT_SUN_SCALE).add(0.5), LUT_HALF_TEXEL, LUT_MAX_TEXEL)
            toSun.assign(sunLutNode.sample(vec2(pathU, pathV)).level(float(0)))
            // Keep stepLocal on the small planet's own sunCos when terminator spread is off.
            If(localU.greaterThan(0.5).and(lightSpreadU.greaterThanEqual(0.9999)).and(sunPathPinU.greaterThan(1e-4)), () => {
              toSun.z.assign(lutNode.sample(vec2(lutU, lutV)).level(float(0)).z)
            })
          }).Else(() => {
            toSun.assign(lutNode.sample(vec2(lutU, lutV)).level(float(0)))
          })
          // The table's third channel is the sun's strength over the step's own ground: 1 with the gate off.
          // On night-side orbital steps (stepSun == 0), skip the vec3 exp() and scattering accumulation.
          // Issue 640: with the light spread (sky.terminatorScale) the step's own
          // ground light comes from the spread geometry, as the surfaces' and clouds' do.
          const stepLocal = toSun.z.toVar() as N
          If(lightSpreadU.lessThan(0.9999), () => {
            const stepUp = vec3(direction.x.mul(t), rc.add(direction.y.mul(t)), direction.z.mul(t)).mul(invPr)
            const hStep = clamp(dot(spreadUp(stepUp), sunDir), -1.0, 1.0)
            stepLocal.assign(max(0.0, float(1.0).sub(exp(float(CUTOFF_ANGLE).sub(acos(hStep)).mul(-LOCAL_SUN.invSteepness)))).mul(LOCAL_SUN.invZenith))
          })
          const stepSun = mix(float(1.0), stepLocal, localU).toVar() as N
          // Scattering is in proportion to the step's sun, so the table works one step out once and shades it after.
          const stepKept = plain ? float(1.0).toVar() as N : null
          const addLight = (rgb: N): void => {
            if (!plain) { light.addAssign(rgb); return }
            const own = vec3(rgb).toVar() as N
            plain.addAssign(own)
            light.addAssign(own.mul(stepKept))
          }
          // Shafts (sky.limbShafts): the land's shadow and the clouds take their share of this step's sun.
          // Omitted at compile time when sky.limbShafts is off (Minimal/Low/Medium) so 2 texture reads and atan() leave the loop.
          // The step's two ends, for the share of it in the land's shadow (#823).
          const tA = includeLimbShafts ? t.sub(halfDs).toVar() as N : null
          const tB = includeLimbShafts ? t.add(halfDs).toVar() as N : null
          const heightAt = (tt: N): N => {
            const qq = tt.mul(tt.add(b2)).toVar() as N
            const pp = rc2.add(qq)
            return max(0.0, h0.add(qq.div(sqrt(pp).add(rc))))
          }
          const hA = includeLimbShafts ? heightAt(tA).toVar() as N : null
          const hB = includeLimbShafts ? heightAt(tB).toVar() as N : null
          const hLow = includeLimbShafts ? min(h, min(hA, hB)).toVar() as N : null
          if (includeLimbShafts) If(shaftOn.and(stepSun.greaterThan(1e-4)).and(hLow.lessThan(shaftActiveTop)), () => {
            const py = rc.add(direction.y.mul(t)).toVar() as N
            If(py.greaterThan(1.0), () => {
              const ang = atan(dirFlat.mul(t).div(py)).toVar() as N
              const xz = vec2(shadeU.z.add(shaftDirR.x.mul(ang)), shadeU.w.add(shaftDirR.y.mul(ang))).toVar() as N
              const lit = float(1.0).toVar() as N
              // Past the land's edge (E = half the tile over R round the planet) the tile's maps only repeat:
              // a limb sight line from high up sampled them periodically and drew concentric swirls in the
              // day halo (#607). The shaft terms let go there, as the thin cloud layers do on the far side.
              const tileEdge = float(0.5).div(shadeU.y.mul(R).max(1e-6)).toVar() as N
              const beyondTile = smoothstep(tileEdge, tileEdge.add(0.4), ang).toVar() as N
              If(beyondTile.lessThan(0.999).and(hLow.lessThan(shaftLandLimit)), () => {
                // The shadow's top is the flat land's; this step's height is drawn, so lower the top as the
                // outline ease draws that land (#607, curve.ts). Unchanged while the ease is off.
                const clearAt = (tt: N, hh: N): N => {
                  const pyEnd = max(rc.add(direction.y.mul(tt)), 1.0)
                  const angEnd = atan(dirFlat.mul(tt).div(pyEnd)).toVar() as N
                  const at = vec2(shadeU.z.add(shaftDirR.x.mul(angEnd)), shadeU.w.add(shaftDirR.y.mul(angEnd)))
                  return hh.sub(limbEasedHeight(shadeCeiling(at.mul(shadeU.y).add(0.5)), angEnd))
                }
                lit.assign(shaftLandStepNode(clearAt(tA, hA), clearAt(tB, hB), shaftSoft))
              })
              If(beyondTile.lessThan(0.999).and(shaftCloudOn).and(h.lessThan(shaftCloudTop)).and(lit.greaterThan(0.001)), () => {
                const reach = min(max(shade2U.z.sub(h), float(0.0)).mul(shaftInvSunY), float(SHAFT_CLOUD_REACH))
                const cover = weatherNode.sample(xz.add(sunDir.xz.mul(reach)).mul(shade2U.w).add(0.5)).level(float(0)).r as N
                const underDeck = float(1.0).sub(smoothstep(shade2U.z.sub(cloudSoft), shaftCloudTop, h))
                lit.mulAssign(float(1.0).sub(shade2U.y.mul(shadeCloudMostU).mul(underDeck).mul(smoothstep(SHAFT_CLOUD_FROM, SHAFT_CLOUD_TO, cover))))
              })
              lit.assign(mix(lit, float(1.0), beyondTile))
              // The sky light scattered more than once stays inside the shadow (sky.shaftSkyFloor, #556).
              const shadedLit = mix(shadeSkyFloorU, float(1.0), lit)
              const kept = mix(float(1.0), shadedLit, shadeStrength)
              if (stepKept) stepKept.assign(kept)
              else stepSun.mulAssign(kept)
            })
          })
          If(stepSun.greaterThan(1e-4), () => {
            const midR = colR.add(dR.mul(0.5)).add(toSun.x), midM = colM.add(dM.mul(0.5)).add(toSun.y)
            If(sunPathOn, () => {
              const msSun = float(stepSun).toVar() as N
              const ozScale = float(1.0).toVar() as N
              If(sunPathPinU.greaterThan(1e-4).and(toSun.x.greaterThan(SUN_PATH_MS_START)), () => {
                const exR = toSun.x.sub(SUN_PATH_MS_START).toVar() as N
                const exM = max(float(0.0), toSun.y.sub(SUN_PATH_MS_START))
                msSun.mulAssign(exp(min(exR.mul(avgTauR).add(exM.mul(avgTauM)).mul(SUN_PATH_MS_GAIN), float(SUN_PATH_MS_CAP)).mul(sunPathPinU)))
                ozScale.assign(exp(exR.mul(-SUN_PATH_OZONE_G).mul(blueSky).mul(sunPathPinU)))
              })
              const stepRgb = atmoScatterStepNode(midR, midM, dR, dM, msSun, negTauR, negTauM, tauRPhase, tauMPhase)
              addLight(vec3(stepRgb.x, stepRgb.y.mul(ozScale), stepRgb.z))
            }).Else(() => {
              addLight(atmoScatterStepNode(midR, midM, dR, dM, stepSun, negTauR, negTauM, tauRPhase, tauMPhase))
            })
          })
          sunDot.addAssign(sunDotStep)
        })
        colR.addAssign(dR)
        colM.addAssign(dM)
        t.addAssign(ds)
      })
      // Issue 654 (sky.duskSkyLift): at dawn and dusk the sky away from the sun takes a lift; terminator.duskLiftAway on the CPU.
      out.light.assign(light.mul(float(1.0).add(duskLiftU.mul(smoothstep(0.6, -0.2, clamp(cosTheta, -1.0, 1.0))))))
      out.through.assign(exp(negTauR.mul(colR).add(negTauM.mul(colM))))
      out.column.assign(colR)
      // The small term takes the share to 1 where there is no light to shade, with no division by nothing.
      if (plain) table!.kept.assign(clamp(light.add(1e-6).div(plain.add(1e-6)), 0.0, 1.0))
    })
  })
}

/**
 * O(1) analytical planetary atmosphere transmittance (`Fex = ray.through`) from the existing
 * 64x64 optical-depth table, used when the Sky-View LUT replaces per-pixel raymarching.
 * Covers all three regimes via spherical-shell optical-depth reversibility:
 *  - open sky inside atmosphere (h0 < H): 1 fetch at (h0/H, mu);
 *  - open sky from space (h0 >= H): 1 fetch at (max(0, rs - R)/H, 0) * 2;
 *  - ground hit: max(0, lut(0, muGround) - (h0 < H ? lut(h0/H, -mu) : 0)).
 */
export function atmoTransmittanceNode(direction: N, isGround: N, rs: N): N {
  return Fn(() => {
    const through = vec3(1.0).toVar() as N
    const top = atmoU.derived.x as N
    If(atmoU.extra.w.greaterThan(1e-6).and(rs.lessThan(top)), () => {
      const R = atmoU.shape.x as N, H = atmoU.shape.y as N, h0 = atmoU.shape.z as N
      const hLutScale = atmoU.derived2.y as N
      const mu = direction.y as N
      const colR = float(0.0).toVar() as N
      const colM = float(0.0).toVar() as N
      const inAir = h0.lessThan(H)
      If(isGround, () => {
        const sRatio = rs.mul(atmoU.floor.z as N)
        const muG = sqrt(max(0.0, float(1.0).sub(sRatio.mul(sRatio))))
        const vG = clamp(muG.mul(LUT_SUN_SCALE).add(0.5), LUT_HALF_TEXEL, LUT_MAX_TEXEL)
        const toSpaceG = lutNode.sample(vec2(float(LUT_HALF_TEXEL), vG)).level(float(0)).toVar() as N
        colR.assign(toSpaceG.x)
        colM.assign(toSpaceG.y)
        If(inAir, () => {
          const uCam = clamp(h0.mul(hLutScale).add(LUT_HALF_TEXEL), LUT_HALF_TEXEL, LUT_MAX_TEXEL)
          const vCam = clamp(mu.negate().mul(LUT_SUN_SCALE).add(0.5), LUT_HALF_TEXEL, LUT_MAX_TEXEL)
          const toSpaceCam = lutNode.sample(vec2(uCam, vCam)).level(float(0)).toVar() as N
          colR.assign(max(0.0, colR.sub(toSpaceCam.x)))
          colM.assign(max(0.0, colM.sub(toSpaceCam.y)))
        })
      }).Else(() => {
        If(inAir, () => {
          const uCam = clamp(h0.mul(hLutScale).add(LUT_HALF_TEXEL), LUT_HALF_TEXEL, LUT_MAX_TEXEL)
          const vCam = clamp(mu.mul(LUT_SUN_SCALE).add(0.5), LUT_HALF_TEXEL, LUT_MAX_TEXEL)
          const toSpace = lutNode.sample(vec2(uCam, vCam)).level(float(0)).toVar() as N
          colR.assign(toSpace.x)
          colM.assign(toSpace.y)
        }).Else(() => {
          const hMin = max(0.0, rs.sub(R))
          const uLimb: N = clamp(hMin.mul(hLutScale).add(LUT_HALF_TEXEL), LUT_HALF_TEXEL, LUT_MAX_TEXEL)
          const halfChord = lutNode.sample(vec2(uLimb, float(0.5))).level(float(0)).toVar() as N
          colR.assign(halfChord.x.mul(2.0))
          colM.assign(halfChord.y.mul(2.0))
        })
      })
      const dustOn = atmoU.dustA.w.greaterThan(0.5)
      const negTauR = (atmoU.tauR as N).negate()
      const negTauM = select(dustOn, (atmoU.tauM as N).mul(atmoU.dustC.xyz), atmoU.tauM as N).negate()
      through.assign(exp(negTauR.mul(colR).add(negTauM.mul(colM))))
    })
    return through
  })()
}

/**
 * Where a sky ray meets the cloud layer's shell, R + cloud height: `dir` stands in for the
 * view direction in the flat layer's mapping (its xz over its y is the ground distance to the
 * cloud over the layer's height, measured round the planet), and `fade` is 1 where the cloud
 * shows, easing to 0 where the ray only grazes the shell and 0 where the planet is in the way.
 * From under the layer the far crossing is seen from below; from over it the near one from above.
 * Meaningful only while atmoOn.
 */
export function cloudShellNode(direction: N): { dir: N; fade: N } {
  const res = Fn(([d]: [N]) => {
    const out = vec4(0.0, 1.0, 0.0, 0.0).toVar() as N
    // Uniform guard skips ray-sphere intersection, sqrt, and Horner arc series when planetaryAtmo is off.
    If(atmoOn, () => {
      const R = atmoU.shape.x as N, h0 = atmoU.shape.z as N, cloud = atmoU.extra.x as N
      const rc = atmoU.derived.y as N, shell = atmoU.derived2.z as N
      const mu = d.y as N
      const rs = rc.mul(length(d.xz)).toVar() as N
      const disc = shell.sub(rs).mul(shell.add(rs)).toVar() as N
      const ground = mu.lessThan(0.0).and(R.sub(rs).mul(R.add(rs)).greaterThan(0.0))
      const under = h0.lessThan(cloud)
      const b = rc.mul(mu).toVar() as N
      // Guard sqrt, Horner arc series, and grazing smoothstep behind disc > 0 and unobstructed rays.
      If(disc.greaterThan(0.0).and(under.and(ground).not()), () => {
        const root = sqrt(disc).toVar() as N
        const t = select(under, root.sub(b), b.negate().sub(root)).toVar() as N
        If(t.greaterThan(0.0), () => {
          // The crossing's angle round the planet from the camera's own radius, as arc over sine:
          // 1 overhead, by its series (the arc is under a quarter turn wherever the layer is in view).
          const invShell = atmoU.derived2.w as N
          const up = clamp(rc.add(mu.mul(t)).mul(invShell), -1.0, 1.0).toVar() as N
          const s2 = float(1.0).sub(up.mul(up)).toVar() as N
          const arc = float(1.0).add(s2.mul(float(1 / 6).add(s2.mul(float(3 / 40).add(s2.mul(15 / 336))))))
          const ground2 = d.xz.mul(t.mul(arc)).mul(CLOUD_SHELL_DETAIL).toVar()
          const grazing = abs(t.add(b)).mul(invShell).toVar() as N
          const fadeW = float(1.0).toVar() as N
          If(grazing.lessThan(0.16), () => {
            const gt = grazing.mul(1 / 0.16).toVar() as N
            fadeW.assign(gt.mul(gt).mul(float(3.0).sub(gt.mul(2.0))))
          })
          out.assign(vec4(ground2.x, cloud, ground2.y, fadeW))
        })
      })
    })
    return out
  })(direction).toVar()
  return { dir: res.xyz, fade: res.w }
}
