/**
 * The painted deck (issue 954): the low cloud deck drawn on the sky dome with no march, for the
 * quality levels that do not march clouds (desktop Minimal to Medium, phone Minimal to High).
 *
 * It is the lowest fidelity of the one medium, not a second sky. For a view direction it meets
 * the deck at one, two or three fixed heights inside the column that stands there, and at each one
 * evaluates the march's own density (src/fx/post/cloudStrata.ts, look 2): the same weather map
 * (coverage, kind, moisture, lift), the same baked shape noise at the same world scale, the same
 * wind drift and the same column base and top. The taps are composited front to back and lit by
 * the same per-frame colours the march works out (cloudLook.ts), so a change of graphics level
 * changes how the sky is computed and not what the sky is.
 *
 * Three looks, chosen by `sky.paintedDeck` (0 keeps the dome's own noise clouds). The look goes into a graph's
 * build key (paintedDeckLook) and is handed down from there, so each is its own shader and a key never holds another
 * look's code. A shader built for a look has no dome clouds in it: where the deck has nothing to draw from (`ready`),
 * that sky has no low cloud until it does.
 *   1  one tap on the column's one weather read: the phone's look, two texture reads a cloud pixel and one
 *      a clear one. Its shade comes from how deep in the billow the tap stands, with no tap toward the sun.
 *      It gives up depth through the column.
 *   2  three taps on the column's one weather read, and one tap toward the sun: look 3's clouds in the same
 *      places, for 6 texture reads a cloud pixel in place of 13. The version meant for phones.
 *   3  three taps, each with its own weather read and its own tap toward the sun: depth through the slab.
 *
 * What the march has and this does not: the fine detail noise that eats a cloud's edge into
 * wisps, more than three samples along a sight line, and the march's own haze mix (the dome's
 * haze band is drawn over the painted cloud instead).
 *
 * The shape noise is the march's own baked atlas (cloudAtlas.ts), shared, never a second copy. It is
 * baked when a shader that paints the deck is built: during the covered entry preparation, or behind
 * the settings veil when the selector changes; never while drawing.
 * It wraps in every direction and a whole number of its tiles spans the world, so a wind drift
 * that wraps by whole worlds lands on the same noise.
 *
 * The march's named cloud numbers are imported from cloudStrata.ts and cloudLook.ts, so retuning one retunes this
 * deck (tests/sky/painted-deck-numbers.test.ts). The formulas they go into are still written out a second time
 * here: a change to one of those, or to a bare number inside it, has to be made in both files.
 *
 * TODO(954): `deckWeather` below reads the weather map itself. It takes slice A's column over the same map
 * (weather/weatherStateNodes.ts) when the travelling weather comes in.
 */
import { Vector2, Vector3, Vector4, type PerspectiveCamera } from 'three/webgpu'
import {
  Fn, If, Loop, abs, acos, clamp, dot, exp, float, int, inverseSqrt, length, max, min, mix, pow, renderGroup,
  select, sin, smoothstep, sqrt, texture, texture3D, time, uniform, vec2, vec3, vec4, wgslFn,
} from 'three/tsl'
import { enableF16, useShaderF16 } from '../../core/shaderF16'
import { bakedCloudAtlas, blankCloudVolume, cloudAtlas } from '../../fx/post/cloudAtlas'
import {
  BASE_DIP, BASE_LIFT, OROGRAPHIC_DIP, SHEET_FLATTEN, SHELF_FROM, SHELF_SPAN, TOWER_RISE, TOWER_STRETCH, WEATHER_WARP, WIND_LEAN, columnSpan, warpTiles,
} from '../../fx/post/cloudColumns'
import {
  ATLAS_CELLS_PER_TILE, COVER_FILL, COVER_MOST, DEEP_SHARE, KIND_TOP, MOIST_TOP, MS_ATTENUATION, MS_ECCENTRICITY, PHASE_BACK, PHASE_BACK_SHARE, PHASE_CAP,
  PHASE_FORWARD, PHASE_SILVER, SIERRA_CLOUD_FILL, SILVER_CAP, SUN_LIFT, cloudNightScattering, cloudPalette, cloudStarlightFill,
  cloudStarlightViewShare, cloudZenith, deckThickness, fullNightMoonShare, layerLightShares, layerSunlight, liftScale as coverLiftScale, nightAmbientShare, octaveShare,
  strataAltitudes, strataFor, sunriseGlowGain, type CloudPalette, type CloudSky,
} from '../../fx/post/cloudLook'
import { cloudDeckRayLimit, cloudLimbVisibility, cloudOrbitBlend, cloudPlanetRayLimitNode, cloudVisibilityNode } from '../../fx/post/cloudOrbit'
import {
  ANVIL_COVER, BASE_BLEED, BASE_SHADE, CREASE_CUT, EXTINCTION, FILL_GAIN, GROUND_BOUNCE, PROFILE_CUT, SHADOW_GAIN, SUN_EXTINCTION, SUN_GAIN,
} from '../../fx/post/cloudStrata'
import { SKY_SUN_FROM, SKY_SUN_INV_SPAN, cloudGroundLight, skySunCurve } from '../../fx/post/cloudSun'
import {
  postCloudBase, postCloudBaseSpread, postCloudBillow, postCloudBreakup, postCloudCirrusHeight, postCloudDepth, postCloudFill, postCloudFromGround, postCloudGround,
  postCloudFromSpace, postCloudLimbRing, postCloudMidHeight, postCloudMultiScatter, postCloudPowder, postCloudSilver, postCloudStarlight,
  postCloudSun, postCloudSunriseGlow, postCloudSunset, postCloudWeather, postClouds,
} from '../../fx/post/params'
import { curveFactor } from '../curve'
import { SKY_HAZE_TOP, hazeDirectionalColour, hazeTinted } from '../weather/haze'
import { nightClouds, sharedWeather } from '../weather/params'
import { sharedTurn, sharedTurnKey } from '../weather/weatherStateNodes'
import { neutralWeatherTexture } from '../weather/weatherMap'
import { MIRE_SPORE_VEIL, mireSporeVeilActive } from '../weather/mireSporeVeil'
import { skyPaintedDeck, skyPaintedDeckHeavy, skyPaintedDeckSoftness } from './skyParams'
import { drawnSunHeight, placeLight, terminatorOn } from './terminatorNodes'

type N = any

// The taps: where in its column each one stands (share of the column, base 0 to top 1) and the share of the column it stands for.
/**
 * Look 1, the phone's: one tap, [height within the column, share of the column's depth it stands for].
 * It reads no weather of its own: the column's one reference read serves it (see build).
 */
export const PAINTED_TAPS_1: readonly (readonly [number, number])[] = [[0.35, 0.6]]
/**
 * Look 1's sun term, with no tap toward the sun. How far the shape noise stands over the edge it was cut
 * at (its body less the need, the march's own two values) is how deep inside a billow the tap is; at this
 * much over, the tap is shaded as the march's sun tap shades a billow's core. A number to tune from frames.
 */
export const PAINTED_BODY_SPAN = 0.3
/**
 * Look 1 under a low sun. The depth above stands for cloud overhead, which is what is in a high sun's way.
 * A low sun comes in from the side, where a cumulus is a short way through: the march's own sun tap leaves the
 * cloud there and finds little, and its clouds stay cream. So the shade keeps this share of itself with the sun
 * on the horizon, and all of it from PAINTED_HIGH_SUN (the sine of the sun's height) up. Numbers to tune from frames.
 */
export const PAINTED_LOW_SUN_SHADE = 0.2
export const PAINTED_HIGH_SUN = 0.6
/**
 * Where the shape noise is read up and down for a cloud turn of `turn`, in tiles of a noise that repeats on
 * every axis (cloudAtlas.ts): the billows' churn. The one place this arithmetic lives. The shader's term is
 * built from it both ways (createPaintedDeck, churn): the room's turn through it in a shared room, and the
 * page's own `time x speed x 300` through it otherwise. The room's turn repeats every 250 (weatherState.ts
 * cloudTurnAt), which this makes one whole tile, so its wrap reads the same texel.
 */
export function deckChurn(turn: number): number { return turn * 0.004 }
/**
 * Looks 2 and 3. Three heights, because two lose clouds wherever they stand: against High on Alpine (noon, dusk and a low
 * horizon, 28 December 2026) two taps kept 58 to 82 percent of its solid cloud and three kept 84, with one weather read
 * for all three or with one each.
 */
export const PAINTED_TAPS: readonly (readonly [number, number])[] = [[0.14, 0.3], [0.4, 0.35], [0.7, 0.35]]
/** The tap toward the sun: how many light steps away, and the stretch it stands for (the march's taps, as one). */
export const PAINTED_SUN_TAP: readonly [number, number] = [0.9, 3]
/**
 * Heavy cloud. The march's column stops dead at its base and its top. Under scattered cloud next to nothing is dense
 * enough there to be cut off. Under heavy cloud a good part is, and where a tap's column ended short of it the deck broke
 * off along a hard, jagged line, in its opacity and, through the tap toward the sun, in its shade (the Mire, at cover 0.7).
 * The march has the same end and hides it: it averages many steps. Two or three taps have to do that averaging themselves:
 *  - a tap stands for a stretch of the column, so it thins out over half that stretch toward either end;
 *  - and it is read softer, by these amounts on top of sky.paintedDeckSoftness: the noise turns over within the stretch.
 * [the cover it starts at, the cover it is whole at], and the added softness of a tap and of a tap toward the sun.
 */
export const PAINTED_HEAVY_COVER: readonly [number, number] = [0.25, 0.6]
export const PAINTED_HEAVY_SOFTNESS: readonly [number, number] = [0.16, 0.3]
/** Half the stretch the tap toward the sun stands for, as a share of the column: its light steps are a quarter of the deck each. */
const SUN_TAP_HALF = PAINTED_SUN_TAP[1] * 0.25 / 2
/** How heavy a deck of this cover is, 0 to 1: 0 under scattered cloud, whose picture this leaves exactly as it was. */
export function deckHeaviness(cover: number): number {
  const t = Math.max(0, Math.min(1, (cover - PAINTED_HEAVY_COVER[0]) / (PAINTED_HEAVY_COVER[1] - PAINTED_HEAVY_COVER[0])))
  return t * t * (3 - 2 * t)
}

// The march's f16 steps (cloudStrata.ts cloudAtlasColumnF16, cloudAtlasShapeF16, cloudAtlasDirectF16), word for
// word under this module's names: they are module-private there. TODO(954): slice D's cloud shape work exports them;
// import them, and delete these, when it comes in.
const paintedColumnF16 = wgslFn(`
fn paintedColumnF16(
  weather : vec4<f32>, hIn : f32, usualKind : f32, weatherAmount : f32, spread : f32,
  coverBase : f32, coverScale : f32, liftScale : f32, anvilScale : f32, moistScale : f32, blurHalf : f32
) -> vec4<f32> {
  let wv = vec4<f16>(weather);
  let h = f16(hIn);
  let kind = mix(f16(usualKind), wv.g, f16(weatherAmount));
  let k2 = kind * 2.0h;
  let cumulusShare = clamp(k2, 0.0h, 1.0h);
  let tower = clamp(k2 - 1.0h, 0.0h, 1.0h);
  let sheet = 1.0h - cumulusShare;
  let top0 = min(1.0h, mix(f16(${KIND_TOP.sheet}), f16(${KIND_TOP.cumulus}), cumulusShare)
    + tower * f16(${KIND_TOP.tower - KIND_TOP.cumulus})
    + wv.b * f16(moistScale));
  let sp = f16(spread);
  let liftAmt = wv.a * f16(weatherAmount);
  let rawShift = sp * ((cumulusShare - tower) * (1.0h - wv.b) * f16(${BASE_LIFT}) - sheet * (wv.b * 0.6h + 0.4h) * f16(${BASE_DIP}) - liftAmt * (wv.b * 0.65h + 0.35h) * f16(${OROGRAPHIC_DIP}));
  let shift = clamp(rawShift, -sp * f16(${BASE_DIP}), sp * f16(${BASE_LIFT}));
  let rise = sp * tower * f16(${TOWER_RISE});
  let hb = h - shift;
  let top = top0 + rise;
  if (hb <= 0.0h || hb >= top) { return vec4<f32>(-1.0, hIn, 0.0, f32(kind)); }
  let baseLocal = f16(coverBase) + wv.r * f16(coverScale) + wv.a * f16(liftScale);
  if (baseLocal + kind * f16(anvilScale) <= 0.004h) { return vec4<f32>(-1.0, hIn, 0.0, f32(kind)); }
  let w = hb / top;
  let t0 = clamp(hb * 12.5h, 0.0h, 1.0h);
  let t1 = clamp((w - 0.35h) * ${(1 / 0.65).toFixed(6)}h, 0.0h, 1.0h);
  let profile = (t0 * t0 * (3.0h - t0 * 2.0h)) * (1.0h - t1 * t1 * (3.0h - t1 * 2.0h));
  let ts = clamp((hb - rise - f16(${SHELF_FROM})) * ${(1 / SHELF_SPAN).toFixed(6)}h, 0.0h, 1.0h);
  let shelf = ts * ts * (3.0h - ts * 2.0h);
  let local = clamp(baseLocal + shelf * kind * f16(anvilScale), 0.0h, f16(${COVER_MOST}));
  if (profile * local <= 0.004h) { return vec4<f32>(-1.0, f32(w), f32(hb), f32(kind)); }
  let need = 1.0h - local * f16(${COVER_FILL}) + (1.0h - profile) * f16(${PROFILE_CUT}) - f16(blurHalf);
  if (need >= f16(${1 + CREASE_CUT * 0.5})) { return vec4<f32>(-1.0, f32(w), f32(hb), f32(kind)); }
  return vec4<f32>(f32(need), f32(w), f32(hb), f32(kind));
}
`)

const paintedShapeF16 = wgslFn(`
fn paintedShapeF16(shape : vec4<f32>, needIn : f32, wIn : f32, blur15 : f32) -> f32 {
  let sh = vec4<f16>(shape);
  let need = f16(needIn);
  if (sh.r + f16(${CREASE_CUT * 0.5}) <= need) { return 0.0; }
  let cells3 = dot(sh.gba, vec3<f16>(0.625h, 0.25h, 0.125h));
  let body = sh.r - (1.0h - cells3) * f16(${CREASE_CUT}) + f16(${CREASE_CUT * 0.5});
  if (body <= need) { return 0.0; }
  let edge = f16(wIn) * 0.03h + 0.025h + f16(blur15);
  let t = clamp((body - need) / max(edge, 1e-4h), 0.0h, 1.0h);
  return f32(t * t * (3.0h - t * 2.0h));
}
`)

const paintedDirectF16 = wgslFn(`
fn paintedDirectF16(
  tauIn: f32, rhoIn: f32, lowerIn: f32, powderIn: f32, backlitIn: f32,
  singleIn: vec3<f32>, oct1In: vec3<f32>, oct2In: vec3<f32>, floorIn: vec3<f32>, bleedIn: vec3<f32>
) -> vec4<f32> {
  let tau = f16(min(max(tauIn, 0.0), 64.0));
  let bk = f16(clamp(backlitIn, 0.0, 1.0));
  var e0: f16 = 1.0h;
  var e1: f16 = 1.0h;
  var e2: f16 = 1.0h;
  var e0Fwd: f16 = 1.0h;
  if (tau > 0.0001h) {
    e0 = exp(-tau);
    e1 = ${MS_ATTENUATION === 0.5 ? 'sqrt(e0)' : `exp(tau * f16(${-MS_ATTENUATION}))`};
    e2 = ${MS_ATTENUATION === 0.5 ? 'sqrt(e1)' : `exp(tau * f16(${-MS_ATTENUATION * MS_ATTENUATION}))`};
    e0Fwd = e0;
    if (bk > 0.001h) {
      e0Fwd = e0 * exp(-tau * bk * 2.6h);
    }
  }
  let s0 = vec3<f16>(min(singleIn, vec3<f32>(60000.0)));
  let s1 = vec3<f16>(min(oct1In, vec3<f32>(60000.0)));
  let s2 = vec3<f16>(min(oct2In, vec3<f32>(60000.0)));
  let sf = vec3<f16>(min(floorIn, vec3<f32>(60000.0)));
  let bl = vec3<f16>(min(bleedIn, vec3<f32>(60000.0)));
  var many = s1 * e1 + s2 * e2 + sf * max(e0, e2 * f16(${DEEP_SHARE}));
  let powShare = f16(powderIn);
  if (powShare > 0.001h) {
    let sugar = 1.0h - exp((tau + f16(rhoIn) * 0.5h) * -2.0h);
    many = many * (1.0h + (sugar * 1.7h - 1.0h) * powShare);
  }
  if (bk > 0.001h) {
    let ct = clamp((tau - 0.25h) * ${(1 / 1.05).toFixed(6)}h, 0.0h, 1.0h);
    let coreOcc = ct * ct * (3.0h - ct * 2.0h) * bk;
    many = many * (1.0h - coreOcc * 0.78h);
  }
  let low = f16(lowerIn);
  let shaded = low * (1.0h - e1);
  many = many * (1.0h - shaded * f16(${BASE_SHADE}));
  let ambScale = 1.0h - shaded * f16(${BASE_SHADE * 0.6});
  let direct = s0 * e0Fwd + many + bl * (low * (1.0h - e2));
  return vec4<f32>(vec3<f32>(direct), f32(ambScale));
}
`)

/** What the deck's placement needs of the live sky (Environment's CloudInputs has all of it). */
export interface DeckPlacementInputs {
  readonly coverage: number
  readonly density: number
  readonly scale: number
  readonly elevation: number
  readonly offset: { readonly x: number; readonly y: number }
  readonly atmosphere: number
  readonly worldSize: number
  readonly look?: number
}

/** The settings the placement reads; the registry's live values unless a caller passes its own. */
export interface DeckPlacementSettings { base: number; depth: number; billow: number; spread: number; breakup: number; weather: number }

/** Where the deck stands and how its noise and cover are laid out: the march's numbers, to the letter. */
export interface DeckPlacement {
  /** Deck base above the sea and its thickness, metres. */
  base: number
  thickness: number
  /** 1 / world tile side. */
  invTileSize: number
  /** Lattice cells and shape-noise tiles across the world. */
  cells: number
  tiles: number
  /** Shape-noise tiles per metre, and the wind's drift in tiles. */
  tileScale: number
  driftX: number
  driftZ: number
  usualKind: number
  spread: number
  breakup: number
  warp: number
  weather: number
  planetCover: number
  cover: number
  density: number
  /** Local cover = coverBase + coverage * coverScale + lift * liftScale (cloudLook.localCover, unclamped). */
  coverBase: number
  coverScale: number
  liftScale: number
  anvilScale: number
  moistScale: number
  /** Height the reference weather read is taken at, as a share of the deck from its base. */
  refHeight: number
}

const clamp01 = (x: number): number => Math.max(0, Math.min(1, x))
const liveSettings = (out: DeckPlacementSettings): DeckPlacementSettings => {
  out.base = postCloudBase.value; out.depth = postCloudDepth.value; out.billow = postCloudBillow.value
  out.spread = postCloudBaseSpread.value; out.breakup = postCloudBreakup.value; out.weather = postCloudWeather.value
  return out
}
const _settings: DeckPlacementSettings = { base: 0, depth: 0, billow: 0, spread: 0, breakup: 0, weather: 0 }
const _span = { base: 0, top: 0, rise: 0 }

/**
 * The deck's placement for this sky: cloudStrata.ts `refresh`, look 2, as a plain function.
 * The painted deck draws from the level that does not march, where `post.clouds` is 0, so the
 * volume's own amount is taken at its registry default: the amount the marching level uses.
 */
export function deckPlacement(clouds: DeckPlacementInputs, settings: DeckPlacementSettings = liveSettings(_settings), out = {} as DeckPlacement): DeckPlacement {
  const strata = strataFor(clouds.look ?? 2, clouds.atmosphere)
  out.base = settings.base * (0.5 + clouds.elevation)
  out.thickness = deckThickness(settings.depth, strata, settings.billow)
  out.invTileSize = 1 / Math.max(1, clouds.worldSize)
  out.cells = Math.max(1, Math.round(clouds.worldSize * clouds.scale * (1 / 0.024)))
  out.tiles = Math.max(1, Math.round(out.cells / ATLAS_CELLS_PER_TILE))
  out.tileScale = out.tiles * out.invTileSize
  const driftScale = out.tiles / out.cells
  out.driftX = clouds.offset.x * 1000 * driftScale
  out.driftZ = clouds.offset.y * 1000 * driftScale
  out.usualKind = clamp01(0.1 + 0.42 * Math.min(1, strata.billow) + 0.4 * strata.anvil)
  out.spread = clamp01(settings.spread)
  out.breakup = clamp01(settings.breakup)
  out.warp = warpTiles(out.tiles, out.breakup)
  const w = clamp01(settings.weather)
  out.weather = w
  out.planetCover = clouds.coverage
  out.cover = Math.min(1, clouds.coverage * strata.cumulus)
  out.density = clouds.density * Math.min(1, clouds.atmosphere) * postClouds.def.default
  out.coverBase = out.cover * (1 - 0.9 * w)
  out.coverScale = out.cover * 1.8 * w
  out.liftScale = coverLiftScale(w, out.planetCover, out.cover)
  out.anvilScale = strata.anvil * ANVIL_COVER
  out.moistScale = w * MOIST_TOP
  // The usual column's lower third: where a sight line is likeliest to meet cloud.
  columnSpan(out.usualKind, 0.5, out.spread, out.moistScale, _span)
  out.refHeight = _span.base + 0.3 * (_span.top - _span.base)
  return out
}

/** The cover a place takes before the anvil's shelf and the clamp: the march's `baseLocal`. */
export function deckCoverInput(p: DeckPlacement, coverage: number, lift: number): number {
  return p.coverBase + coverage * p.coverScale + lift * p.liftScale
}

/** Where a world position reads the shape noise, in tiles, before the column's own warp: the march's `placeXZ`. */
export function deckNoisePlace(p: DeckPlacement, x: number, z: number, out: [number, number] = [0, 0]): [number, number] {
  out[0] = x * p.tileScale + p.driftX
  out[1] = z * p.tileScale + p.driftZ
  return out
}

/** The sky the painted deck stands in and is lit by. Environment fills it in with its own live objects. */
export interface PaintedDeckSource {
  readonly clouds: DeckPlacementInputs & { readonly speed: number; readonly sky?: CloudSky; readonly weatherMap?: { readonly texture: unknown } }
  readonly sunDirection: { readonly x: number; readonly y: number; readonly z: number }
  readonly lightDirection?: { readonly x: number; readonly y: number; readonly z: number }
  readonly sunColor?: { readonly r: number; readonly g: number; readonly b: number }
  readonly horizonColor?: { readonly r: number; readonly g: number; readonly b: number }
  /** Where the player's camera is, live: what a draw with no place of its own in the world sees the deck from (PaintedDeck.eye). */
  readonly eye: { readonly x: number; readonly y: number; readonly z: number }
  /** The player's camera, for the cost trial's picture of the view (skyCloudMap.ts). */
  readonly camera?: PerspectiveCamera
}

/** The deck's light this frame, linear: cloudStrata.ts `refresh`, look 2. */
export interface DeckLight {
  dir: Vector3
  sun: Vector3
  zenith: Vector3
  skyZenith: Vector3
  horizon: Vector3
  horizonShade: Vector3
  under2: Vector3
  albedo: Vector3
  starlight: Vector3
  ambient: number
  moon: number
  night: number
  glacialDaylight: number
  glow: number
  lightStep: number
  lightK: number
  /** The sky's own sun over the clouds' (post.cloudSun), as the steps of its curve, the sunlit ground's light (post.cloudGround) and the sun's height: cloudSun.ts. */
  skySun: Vector4
  ground: Vector3
  sunY: number
}

export function createDeckLight(): DeckLight {
  return {
    dir: new Vector3(0, 1, 0), sun: new Vector3(), zenith: new Vector3(), skyZenith: new Vector3(), horizon: new Vector3(), horizonShade: new Vector3(),
    under2: new Vector3(), albedo: new Vector3(1, 1, 1), starlight: new Vector3(), ambient: 1, moon: 1, night: 0, glacialDaylight: 0, glow: 1, lightStep: 0, lightK: 0,
    skySun: new Vector4(), ground: new Vector3(), sunY: 0,
  }
}

const _shares = { sun: 0, moon: 0 }
const _rgb: [number, number, number] = [0, 0, 0], _sunVec: [number, number, number] = [0, 1, 0]
const _palette: CloudPalette = { lit: [1, 1, 1], shade: [1, 1, 1], shadeRatio: [1, 1, 1] }

export function deckLightFrame(source: PaintedDeckSource, thickness: number, cameraY: number, s: DeckLight): DeckLight {
  const clouds = source.clouds, sky = clouds.sky
  const strata = strataFor(clouds.look ?? 2, clouds.atmosphere)
  const atmoCap = Math.min(1, clouds.atmosphere)
  const sunDirection = source.sunDirection, moonDirection = source.lightDirection ?? sunDirection
  const lamp = source.sunColor, horizon = source.horizonColor
  cloudNightScattering(sunDirection.y, nightClouds.value, s)
  s.glacialDaylight = atmoCap > 0 ? sky?.glacialDaylight ?? 0 : 0
  _sunVec[0] = sunDirection.x; _sunVec[1] = sunDirection.y; _sunVec[2] = sunDirection.z
  const warm = sky?.sunPathTint
  layerLightShares(sunDirection.y, SUN_LIFT.low, _shares)
  s.glow = 1 + (sunriseGlowGain(postCloudSunriseGlow.value, sunDirection.y) - 1) * (sky ? clamp01(_shares.sun) : 0)
  if (sky && _shares.sun > 0) {
    layerSunlight(_sunVec, SUN_LIFT.low, sky.params, postCloudSunset.value, sky.twilight, _rgb)
    const k = sky.intensity * _shares.sun
    const wk = warm ? 0.55 * _shares.sun : 0
    s.dir.set(sunDirection.x, sunDirection.y, sunDirection.z)
    s.sun.set(
      _rgb[0] * k * (warm ? 1 + (warm[0] - 1) * wk : 1),
      _rgb[1] * k * (warm ? 1 + (warm[1] - 1) * wk : 1),
      _rgb[2] * k * (warm ? 1 + (warm[2] - 1) * wk : 1),
    )
  } else {
    const k = sky ? _shares.moon * s.moon : s.moon
    s.dir.set(moonDirection.x, moonDirection.y, moonDirection.z)
    s.sun.set((lamp?.r ?? 0) * k, (lamp?.g ?? 0) * k, (lamp?.b ?? 0) * k)
  }
  s.lightStep = (thickness * 0.25) / Math.max(Math.abs(s.dir.y), 0.35)
  s.lightK = s.lightStep * SUN_EXTINCTION
  s.horizon.set(
    (horizon?.r ?? 0) * (warm ? 1 + (warm[0] - 1) * 0.55 : 1),
    (horizon?.g ?? 0) * (warm ? 1 + (warm[1] - 1) * 0.55 : 1),
    (horizon?.b ?? 0) * (warm ? 1 + (warm[2] - 1) * 0.55 : 1),
  )
  if (sky) {
    s.zenith.fromArray(cloudZenith(sky, _rgb))
    const ground = Math.max(0, sunDirection.y) * GROUND_BOUNCE, low = s.sun
    const ur = warm ? 1 + (warm[0] - 1) * 0.85 : 1
    const ug = warm ? 1 + (warm[1] - 1) * 0.85 : 1
    const ub = warm ? 1 + (warm[2] - 1) * 0.85 : 1
    s.under2.set(
      (0.5 * s.horizon.x + 0.5 * Math.min(sky.toward[0], 40) * ur) + low.x * ground,
      (0.5 * s.horizon.y + 0.5 * Math.min(sky.toward[1], 40) * ug) + low.y * ground * 0.92,
      (0.5 * s.horizon.z + 0.5 * Math.min(sky.toward[2], 40) * ub) + low.z * ground * 0.8,
    )
  } else { s.zenith.copy(s.horizon); s.under2.copy(s.horizon) }
  s.skyZenith.copy(s.zenith)
  cloudPalette(strata, s.night, _palette, s.glacialDaylight)
  s.albedo.set(_palette.lit[0], _palette.lit[1], _palette.lit[2])
  const sr0 = _palette.shadeRatio[0], sr1 = _palette.shadeRatio[1], sr2 = _palette.shadeRatio[2]
  s.zenith.set(s.zenith.x * sr0, s.zenith.y * sr1, s.zenith.z * sr2)
  s.horizonShade.set(s.horizon.x * sr0, s.horizon.y * sr1, s.horizon.z * sr2)
  s.under2.set(s.under2.x * sr0, s.under2.y * sr1, s.under2.z * sr2)
  const starView = cloudStarlightViewShare(s.night, cameraY)
  cloudStarlightFill(1, nightClouds.value * postCloudStarlight.value * atmoCap, starView, _rgb)
  s.starlight.set(_rgb[0], _rgb[1], _rgb[2])
  return s
}

/** The clouds' two lights of issue 1053 for a deck `base` metres up, as the march's refresh works them out. The Mire keeps its own dark sky (#1321). */
export function deckSunLights(source: PaintedDeckSource, base: number, s: DeckLight): DeckLight {
  const { sky, worldSize, look } = source.clouds, lit = sky && !mireSporeVeilActive(look)
  const sun = lit ? postCloudSun.value : 0
  if (sky && sun > 0) s.skySun.fromArray(skySunCurve(sky.params, sky.intensity, worldSize)).multiplyScalar(sun)
  else s.skySun.set(0, 0, 0, 0)
  cloudGroundLight(base, lit ? postCloudGround.value : 0, s.ground)
  s.sunY = source.sunDirection.y
  return s
}

/** The dome's haze uniforms, as the march reads them (AlienSkyMesh.haze). */
type HazeNodes = Record<string, N>

export interface PaintedDeck {
  /** The sky this deck is drawn from. Environment sets it once; null draws nothing. */
  source: PaintedDeckSource | null
  /** 1 when there is something to draw from: a source, and the shape noise baked. Never the selector: a graph draws the look it was built for until it is replaced. */
  readonly ready: N
  /**
   * The deck toward `direction` from `origin` (world), in the look its graph was keyed for: premultiplied light in
   * rgb, opacity in a, composited as the march's volume is (sunGlare.ts cloudCompositeHdr). Call inside a shader function.
   */
  node(direction: N, origin: N, look: PaintedLook, haze?: HazeNodes): N
  /**
   * The deck's opacity alone toward `direction`: the same taps with no light worked out. What the sun
   * shaft mask and the sun's glare read (AlienSkyMesh.skyCloudField), so the sun is covered or clear
   * alike wherever the deck is painted.
   */
  opacity(direction: N, origin: N, look: PaintedLook): N
  /** Bake the shape noise if it is not baked yet. The deck's graph calls it when a shader that paints the deck is built, never while drawing. */
  prepare(): void
  dispose(): void
  /**
   * Where the dome's draw sees the deck from. A camera that stands in the world is asked itself. The reflection
   * capture's cube camera never leaves the world's origin and a post pass's quad has a flat camera of its own, so
   * both are given the player's place (PaintedDeckSource.eye).
   */
  readonly eye: N
}

/** A look a graph can be built for. */
export type PaintedLook = 1 | 2 | 3
/**
 * The look a graph described now is to paint, 0 for none. Read in JavaScript for the build key of the dome's
 * material and of the post chain's graph, never tested in a shader and never read again as the shader compiles:
 * at 0 neither graph holds any of the deck's nodes, textures or functions, and both are exactly the shipped ones.
 * A change of sky.paintedDeck rebuilds both behind the settings veil (core/quality.ts).
 *
 * Each look is its own shader: look 1 holds one shape tap, look 3 its thirteen, and neither carries the other's
 * code. The look asked for is the look built, on every device: look 3 does not fit a phone's frame (thirteen taps
 * a cloud pixel), and keeping it off a phone is the job of the phone's preset row when the selector has one, never
 * of this builder.
 */
export function paintedDeckLook(): 0 | 1 | 2 | 3 {
  return Math.max(0, Math.min(3, Math.round(skyPaintedDeck.value))) as 0 | 1 | 2 | 3
}
/**
 * The post chain's build key fragment: empty at 0, so the shipped graph's key is unchanged. The deck's churn
 * is on the room's clock or the page's by how its graph was built (sharedTurn), so a painted graph's key says
 * which, by slice A's sharedTurnKey(). Never by weatherShared.value itself, which moves before the veil is up.
 */
export function paintedDeckKey(): string { const look = paintedDeckLook(); return look ? `|pd${look}${sharedTurnKey()}` : '' }
/** Whether painted graphs built now put the churn on the room's clock. False at look 0, which calls no sharedTurn of the deck's. */
export function paintedDeckShared(): boolean { return paintedDeckLook() > 0 && sharedWeather() }
/** The look and the clock together as one number, for the post chain to compare a kept graph by. */
export function paintedDeckBuildId(): number { return paintedDeckLook() + (paintedDeckShared() ? 4 : 0) }
/** The look in a build id: 0 for none. */
export function paintedLookOf(buildId: number): 0 | PaintedLook { return (buildId & 3) as 0 | PaintedLook }

let domeDeck: PaintedDeck | null = null
/**
 * The game's painted deck, for skyCloudField. Environment names it when it gives the deck its source, so a sky a
 * lab scene makes for itself never takes the game's place; a disposed sky's deck takes itself out.
 */
export function domePaintedDeck(): PaintedDeck | null { return domeDeck }
export function setDomePaintedDeck(deck: PaintedDeck | null): void { domeDeck = deck }

const hermite = (x: N, from: number | N, inv: number | N): N => smoothstep(0, 1, x.sub(from).mul(inv))
const invHermite = (x: N, from: number | N, inv: number | N): N => float(1).sub(hermite(x, from, inv))

export function createPaintedDeck(): PaintedDeck {
  type Frame = { renderId?: number; camera?: { isPerspectiveCamera?: boolean; parent?: { type?: string } | null; matrixWorld?: { elements: ArrayLike<number> } } | null }
  const p = {} as DeckPlacement
  const light = createDeckLight()
  const s = {
    id: -1 as number | undefined, on: 0, invR: 0, radius: 1e6, invThickness: 1, cirrus: 0, speed: 0,
    mireMorph: new Vector4(0, 0, 0, 0), mireExtras: new Vector4(0, 1, 1, 0),
  }
  const altitude = { mid: 0, cirrus: 0 }
  const weatherNode: N = texture(neutralWeatherTexture())
  const shapeNode: N = texture3D(blankCloudVolume())
  const deck: PaintedDeck = { source: null, ready: null, node: null as never, opacity: null as never, eye: null, prepare: null as never, dispose: null as never }
  // Called from the graph's own build (below), which runs only when a material that paints the deck is
  // compiled: during the covered entry preparation, or behind the settings veil when the selector changes.
  deck.prepare = () => { shapeNode.value = cloudAtlas().shape }
  deck.dispose = () => { if (domeDeck === deck) domeDeck = null }

  const standing = new Vector3()
  /** Where this draw sees the deck from (PaintedDeck.eye). */
  const stand = (frame?: Frame): Vector3 => {
    const cam = frame?.camera, m = cam?.matrixWorld?.elements
    if (cam?.isPerspectiveCamera && m && cam.parent?.type !== 'CubeCamera') return standing.set(m[12], m[13], m[14])
    const eye = deck.source?.eye
    return eye ? standing.set(eye.x, eye.y, eye.z) : standing
  }
  const refresh = (frame?: Frame): typeof s => {
    const id = frame?.renderId
    if (id !== undefined && id === s.id) return s
    s.id = id
    const source = deck.source
    // Nothing is baked while drawing: without the shape noise (prepare) no deck is drawn.
    const atlas = bakedCloudAtlas()
    s.on = source && atlas ? 1 : 0
    if (!source || !s.on) return s
    deckPlacement(source.clouds, undefined, p)
    if (mireSporeVeilActive(source.clouds.look)) {
      const cm = MIRE_SPORE_VEIL.cloudMorph
      s.mireMorph.set(cm.flatten, cm.shear, cm.strataBands, cm.bellyContrast)
      s.mireExtras.set(cm.sheetForce, cm.hazeKeep, cm.stretch, 0)
    } else {
      s.mireMorph.set(0, 0, 0, 0)
      s.mireExtras.set(0, 1, 1, 0)
    }
    s.invThickness = 1 / Math.max(1e-6, p.thickness)
    strataAltitudes(p.base + p.thickness, postCloudMidHeight.value, postCloudCirrusHeight.value, altitude)
    s.cirrus = altitude.cirrus
    s.speed = source.clouds.speed
    const cf = curveFactor()
    s.invR = cf
    s.radius = 1 / Math.max(cf, 1e-6)
    deckLightFrame(source, p.thickness, stand(frame).y, light)
    deckSunLights(source, p.base, light)
    weatherNode.value = source.clouds.weatherMap?.texture ?? neutralWeatherTexture()
    if (atlas && shapeNode.value !== atlas.shape) shapeNode.value = atlas.shape
    return s
  }
  const heaviness = (): number => clamp01(skyPaintedDeckHeavy.value) * deckHeaviness(p.cover ?? 0)
  const paintedSoftness = (tap: 0 | 1): number => Math.max(0, Math.min(0.3, skyPaintedDeckSoftness.value)) + PAINTED_HEAVY_SOFTNESS[tap] * heaviness()
  const num = (read: () => number): N => uniform(0).setGroup(renderGroup).onRenderUpdate((frame: Frame) => { refresh(frame); return read() ?? 0 })
  const vec = (read: () => Vector3): N => uniform(new Vector3()).setGroup(renderGroup).onRenderUpdate((frame: Frame, self: { value: Vector3 }) => { refresh(frame); self.value.copy(read()) })
  const vec4u = (read: () => Vector4): N => uniform(new Vector4()).setGroup(renderGroup).onRenderUpdate((frame: Frame, self: { value: Vector4 }) => { refresh(frame); self.value.copy(read()) })
  const mireMorph = vec4u(() => s.mireMorph)
  const mireExtras = vec4u(() => s.mireExtras)
  const live = (read: () => number): N => uniform(0).setGroup(renderGroup).onRenderUpdate(read)

  ;(deck as { ready: N }).ready = num(() => s.on)
  ;(deck as { eye: N }).eye = uniform(new Vector3()).setGroup(renderGroup).onRenderUpdate((frame: Frame, self: { value: Vector3 }) => { self.value.copy(stand(frame)) })
  const planetCover = num(() => p.planetCover), cover = num(() => p.cover), deckDensity = num(() => p.density)
  const base = num(() => p.base), thickness = num(() => p.thickness), invThickness = num(() => s.invThickness)
  const invTileSize = num(() => p.invTileSize), tileScale = num(() => p.tileScale)
  const driftTile: N = uniform(new Vector2()).setGroup(renderGroup).onRenderUpdate((frame: Frame, self: { value: Vector2 }) => { refresh(frame); self.value.set(p.driftX ?? 0, p.driftZ ?? 0) })
  const usualKind = num(() => p.usualKind), spread = num(() => p.spread), breakup = num(() => p.breakup), warp = num(() => p.warp)
  const weatherAmount = num(() => p.weather), refHeight = num(() => p.refHeight)
  const coverBase = num(() => p.coverBase), coverScale = num(() => p.coverScale), liftScale = num(() => p.liftScale)
  const anvilScale = num(() => p.anvilScale), moistScale = num(() => p.moistScale)
  const invR = num(() => s.invR), radius = num(() => s.radius), speed = num(() => s.speed), cirrusAltitude = num(() => s.cirrus)
  const night = num(() => light.night), glacialDaylight = num(() => light.glacialDaylight), sunriseGlow = num(() => light.glow)
  const lightStepU = num(() => light.lightStep), lightKU = num(() => light.lightK)
  const lowDir = vec(() => light.dir), lowSun = vec(() => light.sun), zenith = vec(() => light.zenith), skyZenith = vec(() => light.skyZenith)
  const horizon = vec(() => light.horizon), horizonShade = vec(() => light.horizonShade), under2 = vec(() => light.under2)
  const albedo = vec(() => light.albedo), starlight = vec(() => light.starlight)
  const skySun = vec4u(() => light.skySun), groundLight = vec(() => light.ground), sunY = num(() => light.sunY)
  const fullNightMoon = live(() => fullNightMoonShare(nightClouds.value))
  const silver = live(() => postCloudSilver.value)
  const powder = live(() => clamp01(postCloudPowder.value))
  const fillBase = live(() => postCloudFill.value), nightShare = live(() => nightAmbientShare(nightClouds.value))
  const octave = live(() => octaveShare(postCloudMultiScatter.value))
  const fromGround = live(() => Math.max(0, postCloudFromGround.value)), fromSpace = live(() => Math.max(0, postCloudFromSpace.value))
  const limbRing = live(() => clamp01(postCloudLimbRing.value))
  const softness = num(() => paintedSoftness(0)), sunSoftness = num(() => paintedSoftness(1)), heavy = num(heaviness)
  // How far the billows have turned over. Asked for as each graph is built, not once with the sky: a guest's sky is
  // made before the room's weather.shared arrives. In a graph built with weather.shared on it is the room's turn, so two
  // players in one room see the same churn; built with it off, sharedTurn hands back this very product of the
  // page's own time and the shader is the one it was. The room's turn wraps every 250, and 250 x 0.004 is one
  // whole tile of a shape noise that repeats up and down as well (cloudAtlas.ts), so the wrap shows nothing.
  // deckChurn(300) is the number 300 * 0.004 this line has always held, so built with weather.shared off the
  // node is today's exactly; deckChurn(1) is what a unit of the room's turn moves the read.
  const paged: N = time.mul(speed).mul(deckChurn(300)), churn = (): N => sharedTurn(paged, deckChurn(1))
  const OCTAVE_WEIGHTS = vec3(0.625, 0.25, 0.125)

  /** TODO(954, merge): slice A's weather node replaces this read. coverage, kind, moisture, lift at a place (fractions of the world tile). */
  const deckWeather = (place01: N): N => weatherNode.sample(place01.add(0.5)).level(float(0))

  const hgNode = (cos: N, g: number): N => {
    const d = max(1e-4, float(1 + g * g).sub(cos.mul(2 * g)))
    const invSqrtD = inverseSqrt(d).toVar()
    return float(1 - g * g).mul(invSqrtD).mul(invSqrtD).mul(invSqrtD)
  }

  const build = (direction: N, origin: N, haze: HazeNodes | undefined, lit: boolean, look: PaintedLook, evShape = churn()): N => Fn((_: unknown[], builder: N) => {
    deck.prepare()
    // The look is the one this graph was keyed for, handed down: its taps are counted here in JavaScript.
    const taps = look === 1 ? PAINTED_TAPS_1 : PAINTED_TAPS
    const oneRead = look !== 3
    const useF16 = useShaderF16(builder)
    if (useF16) enableF16(builder)
    const out = vec4(0, 0, 0, 0).toVar()
    const centre: N = vec3(origin.x, radius.negate(), origin.z)

    /**
     * The march's density at a world point (cloudStrata.ts makeSampleDensityAtlas), without the
     * detail noise: writes density to `rho` and the height within the cloud to `within`.
     * `blur` softens the edge as the march does for a long step.
     * `known` is a weather read already taken for this column, used in place of one here.
     * `half` is half the stretch of the column this read stands for: under heavy cloud it thins out over that much toward either end.
     * `depth`, when given, takes how far the shape stands over its edge (body less need): look 1's sun term.
     */
    const sampleDeck = (point: N, blur: N | null, half: N, rho: N, within: N, known: N | null = null, depth: N | null = null) => {
      const ends = (w: N): N => mix(float(1), hermite(min(w, float(1).sub(w)), 0, float(1).div(half)), heavy)
      const radial = point.sub(centre).toVar()
      const invDist = float(1).toVar()
      const xz2 = float(0).toVar()
      const alt = float(point.y).toVar()
      If(invR.greaterThan(0), () => {
        const rXZ2 = radial.x.mul(radial.x).add(radial.z.mul(radial.z)).toVar()
        xz2.assign(rXZ2)
        const d2 = rXZ2.add(radial.y.mul(radial.y)).max(1e-8).toVar()
        const invD = inverseSqrt(d2).toVar()
        invDist.assign(invD)
        alt.assign(d2.mul(invD).sub(radius))
      })
      const lift: N = alt.sub(base).toVar()
      const h: N = lift.mul(invThickness).toVar()
      within.assign(h)
      const horizontal = point.xz.toVar()
      If(invR.greaterThan(0), () => {
        const s2 = xz2.mul(invDist).mul(invDist).toVar()
        If(s2.lessThan(0.0625), () => {
          const factor = invDist.mul(float(1).add(s2.mul(float(1 / 6).add(s2.mul(0.075))))).mul(radius)
          horizontal.assign(origin.xz.add(radial.xz.mul(factor)))
        }).Else(() => {
          const angle = acos(clamp(radial.y.mul(invDist), -1, 1))
          horizontal.assign(origin.xz.add(radial.xz.mul(inverseSqrt(xz2.max(1e-8))).mul(angle).mul(radius)))
        })
      })
      const place01 = horizontal.mul(invTileSize).toVar()
      // Looks 1 and 2 hand in the column's reference read: no second look at the weather map.
      const weather = (known ? vec4(known) : deckWeather(place01)).toVar()
      If(mireExtras.x.greaterThan(0.001), () => {
        weather.g.assign(mix(weather.g, float(0.14), mireExtras.x))
        weather.r.assign(smoothstep(0.30, 0.78, weather.r))
      })
      /** The shape noise's place for this column, as the march moves and stretches it. */
      const shapeAt = (kind: N, sheet: N, tower: N, hb: N, needMod?: N): N => {
        const moved = vec2(0, 0).toVar()
        If(warp.greaterThan(0.0001), () => {
          const turn = place01.yx.mul(Math.PI * 2).add(vec2(1.7, 0.4))
          moved.addAssign(vec2(sin(turn.x), sin(turn.y)).mul(warp))
        })
        If(breakup.greaterThan(0.0001), () => {
          moved.addAssign(vec2(kind.sub(0.5), weather.b.sub(0.5)).mul(WEATHER_WARP).add(vec2(WIND_LEAN[0], WIND_LEAN[1]).mul(hb)).mul(breakup))
        })
        const placeXZ = horizontal.mul(tileScale).add(driftTile).add(moved).toVar()
        const upward = float(1).add(breakup.mul(sheet.mul(SHEET_FLATTEN).sub(tower.mul(TOWER_STRETCH)))).toVar()
        If(mireMorph.x.greaterThan(0.001), () => {
          const invSt = float(1).div(mireExtras.z.max(0.5)).toVar()
          const waveA = sin(placeXZ.y.mul(3.8).add(hb.mul(4.2))).mul(0.14).mul(mireMorph.y)
          const waveB = sin(placeXZ.x.mul(2.9).sub(hb.mul(3.1))).mul(0.10).mul(mireMorph.y)
          const sx = placeXZ.x.mul(invSt).add(hb.mul(mireMorph.y).mul(0.42)).add(waveA).toVar()
          const sy = placeXZ.y.mul(mireExtras.z.mul(0.88)).add(waveB).toVar()
          placeXZ.assign(vec2(sx, sy))
          upward.mulAssign(mireMorph.x)
          if (needMod) {
            const bandWave = sin(hb.mul(Math.PI * 2).mul(mireMorph.z).add(sx.mul(1.8))).mul(0.5).add(0.5)
            needMod.addAssign(float(1).sub(bandWave).mul(0.16))
          }
        })
        return shapeNode.sample(vec3(placeXZ.x, lift.mul(tileScale).mul(upward).add(evShape), placeXZ.y)).level(float(0))
      }
      if (useF16) {
        const col = (paintedColumnF16({
          weather, hIn: h, usualKind, weatherAmount, spread, coverBase, coverScale, liftScale, anvilScale, moistScale,
          blurHalf: blur ? blur.mul(0.5) : float(0),
        }) as N).toVar()
        within.assign(col.y)
        If(col.x.greaterThanEqual(0), () => {
          const kind = col.w, k2 = kind.mul(2)
          const needUse = float(col.x).toVar()
          const shape = shapeAt(kind, float(1).sub(clamp(k2, 0, 1)), clamp(k2.sub(1), 0, 1), col.z, needUse).toVar()
          const dense = (paintedShapeF16({ shape, needIn: needUse, wIn: col.y, blur15: blur ? blur.mul(1.5) : float(0) }) as N).toVar()
          If(dense.greaterThan(0), () => {
            if (depth) depth.assign(shape.r.sub(float(1).sub(dot(shape.gba, OCTAVE_WEIGHTS)).mul(CREASE_CUT)).add(CREASE_CUT * 0.5).sub(needUse))
            rho.assign((blur ? dense.mul(deckDensity).mul(col.z.min(1).mul(0.6).add(0.7)) : dense.mul(deckDensity)).mul(ends(col.y)))
          })
        })
        return
      }
      const kind = mix(usualKind, weather.g, weatherAmount).toVar()
      const k2 = kind.mul(2).toVar()
      const cumulusShare = clamp(k2, 0, 1).toVar(), tower = clamp(k2.sub(1), 0, 1).toVar()
      const sheet = float(1).sub(cumulusShare)
      const top0 = min(1, mix(float(KIND_TOP.sheet), float(KIND_TOP.cumulus), cumulusShare)
        .add(tower.mul(KIND_TOP.tower - KIND_TOP.cumulus))
        .add(weather.b.mul(moistScale))).toVar()
      const liftAmt = weather.a.mul(weatherAmount)
      const rawShift = spread.mul(
        cumulusShare.sub(tower).mul(float(1).sub(weather.b)).mul(BASE_LIFT)
          .sub(sheet.mul(weather.b.mul(0.6).add(0.4)).mul(BASE_DIP))
          .sub(liftAmt.mul(weather.b.mul(0.65).add(0.35)).mul(OROGRAPHIC_DIP)),
      )
      const shift = clamp(rawShift, spread.mul(-BASE_DIP), spread.mul(BASE_LIFT)).toVar()
      const rise = spread.mul(tower).mul(TOWER_RISE).toVar()
      const hb = h.sub(shift).toVar()
      const top = top0.add(rise).toVar()
      const baseLocal = coverBase.add(weather.r.mul(coverScale)).add(weather.a.mul(liftScale)).toVar()
      If(hb.greaterThan(0).and(hb.lessThan(top)).and(baseLocal.add(kind.mul(anvilScale)).greaterThan(0.004)), () => {
        const w = hb.div(top).toVar()
        within.assign(w)
        const profile = hermite(hb, 0, 12.5).mul(invHermite(w, 0.35, 1 / 0.65)).toVar()
        const local = clamp(baseLocal.add(hermite(hb.sub(rise), SHELF_FROM, 1 / SHELF_SPAN).mul(kind).mul(anvilScale)), 0, COVER_MOST).toVar()
        If(profile.mul(local).greaterThan(0.004), () => {
          const baseNeed = float(1).sub(local.mul(COVER_FILL)).add(float(1).sub(profile).mul(PROFILE_CUT))
          const need = (blur ? baseNeed.sub(blur.mul(0.5)) : baseNeed).toVar()
          If(need.lessThan(1 + CREASE_CUT * 0.5), () => {
            const needUse = float(need).toVar()
            const shape = shapeAt(kind, sheet, tower, hb, needUse).toVar()
            If(shape.r.add(CREASE_CUT * 0.5).greaterThan(needUse), () => {
              const cells3 = dot(shape.gba, OCTAVE_WEIGHTS)
              const body = shape.r.sub(float(1).sub(cells3).mul(CREASE_CUT)).add(CREASE_CUT * 0.5).toVar()
              If(body.greaterThan(needUse), () => {
                const edge = blur ? w.mul(0.03).add(0.025).add(blur.mul(1.5)) : w.mul(0.03).add(0.025)
                const dense = smoothstep(needUse, needUse.add(edge), body)
                if (depth) depth.assign(body.sub(needUse))
                rho.assign((blur ? dense.mul(deckDensity).mul(hb.min(1).mul(0.6).add(0.7)) : dense.mul(deckDensity)).mul(ends(w)))
              })
            })
          })
        })
      })
    }

    If(planetCover.greaterThan(0.001).and(deckDensity.greaterThan(0.001)).and(cover.greaterThan(0.001)), () => {
      const curved = invR.greaterThan(0)
      const relY = origin.y.add(radius).toVar()
      const relSq = relY.mul(relY).toVar()
      const b = relY.mul(direction.y).toVar()
      const deckTop = base.add(thickness.mul(float(1).add(spread.mul(TOWER_RISE)))).toVar()
      const orbitBlend = cloudOrbitBlend(origin.y, deckTop, invR).toVar()
      const visibility = float(cloudVisibilityNode(fromGround, fromSpace, origin.y, cirrusAltitude)).toVar()
      // The march stops where the planet's body is in the way, and at its own reach (cloudOrbit.ts).
      const stop = cloudDeckRayLimit(float(1e9), origin.y, deckTop, invR).toVar()
      If(curved.and(direction.y.lessThan(0)), () => {
        stop.assign(cloudPlanetRayLimitNode(stop, origin.y, b, radius))
        If(orbitBlend.greaterThan(0), () => {
          visibility.mulAssign(cloudLimbVisibility(orbitBlend, relY.mul(invR), length(direction.xz), limbRing))
        })
      })
      If(curved.not().and(direction.y.lessThan(0)).and(origin.y.greaterThan(0)), () => {
        stop.assign(min(stop, origin.y.div(direction.y.negate().max(1e-5))))
      })

      /** Distance along the sight line to the deck at height `h` (share of the deck from its base); negative where it is not met. */
      const reach = (h: N): N => {
        const t = float(-1).toVar()
        const level = base.add(h.mul(thickness)).toVar()
        If(curved, () => {
          const rs = radius.add(level).toVar()
          const disc = b.mul(b).sub(relSq.sub(rs.mul(rs))).toVar()
          If(disc.greaterThanEqual(0), () => {
            const root = sqrt(disc)
            // From under the shell the far crossing; from over it the near one.
            t.assign(select(relY.lessThan(rs), root.sub(b), b.negate().sub(root)))
          })
        }).ElseIf(abs(direction.y).greaterThan(1e-5), () => {
          t.assign(level.sub(origin.y).div(direction.y))
        })
        return t
      }

      // One weather read where the sight line meets the usual column: it says where this column's base and top are.
      const tRef = reach(refHeight).toVar()
      If(visibility.greaterThan(0).and(tRef.greaterThan(0)).and(tRef.lessThan(stop)), () => {
        const refPoint = origin.add(direction.mul(tRef)).toVar()
        const refRadial = refPoint.sub(centre).toVar()
        // Close to overhead the flat reading is within a metre of the curved one; the density taps below use the exact one.
        const refXZ = select(curved, origin.xz.add(refRadial.xz.mul(radius.div(radius.add(base)))), refPoint.xz)
        const refWeather = deckWeather(refXZ.mul(invTileSize)).toVar()
        const rKind = mix(usualKind, refWeather.g, weatherAmount).toVar()
        const rk2 = rKind.mul(2).toVar()
        const rCumulus = clamp(rk2, 0, 1).toVar(), rTower = clamp(rk2.sub(1), 0, 1).toVar()
        const rSheet = float(1).sub(rCumulus)
        const rTop0 = min(1, mix(float(KIND_TOP.sheet), float(KIND_TOP.cumulus), rCumulus).add(rTower.mul(KIND_TOP.tower - KIND_TOP.cumulus)).add(refWeather.b.mul(moistScale)))
        const rShift = clamp(spread.mul(
          rCumulus.sub(rTower).mul(float(1).sub(refWeather.b)).mul(BASE_LIFT)
            .sub(rSheet.mul(refWeather.b.mul(0.6).add(0.4)).mul(BASE_DIP))
            .sub(refWeather.a.mul(weatherAmount).mul(refWeather.b.mul(0.65).add(0.35)).mul(OROGRAPHIC_DIP)),
        ), spread.mul(-BASE_DIP), spread.mul(BASE_LIFT)).toVar()
        const rSpan = rTop0.add(spread.mul(rTower).mul(TOWER_RISE)).toVar()
        // Clear air here and a steep sight line: every tap stands within a map cell of this read, so none is taken.
        const steep = select(curved, abs(b.add(tRef)).div(radius.add(base)), abs(direction.y)).greaterThan(0.5)
        const clearHere = coverBase.add(refWeather.r.mul(coverScale)).add(refWeather.a.mul(liftScale)).add(rKind.mul(anvilScale)).lessThanEqual(0.004)
        // Looks 1 and 2 take their weather from this read alone, so clear air here is clear at any slant.
        If(oneRead ? clearHere.not() : steep.and(clearHere).not(), () => {

        // The light, as the march sets it up once a pixel. None of it is built for the opacity alone.
        const L = !lit ? null : (() => {
        const sunDeck = float(0).toVar()
        If(terminatorOn, () => { sunDeck.assign(drawnSunHeight(refRadial.normalize()).add(SUN_LIFT.low)) })
        const placed = placeLight(sunDeck, lowSun, lowDir, fullNightMoon)
        const deckNight = select(terminatorOn, placed.night, night).toVar()
        const deckSun = placed.sunlight.mul(mix(float(1), float(1 / SUN_GAIN), deckNight)).toVar()
        // The sun's height over the place this cloud stands, below the horizon at night. The cloud's own scattering takes the
        // sky's sun by it, and its base the sunlit ground's light; the fill below keeps the clouds' own sun, as the march's does.
        const sunUp = select(terminatorOn, sunDeck.sub(SUN_LIFT.low), sunY).toVar()
        const bodySun = deckSun.mul(exp(dot(skySun, (vec4 as N)(sunUp).sub((vec4 as N)(...SKY_SUN_FROM)).mul((vec4 as N)(...SKY_SUN_INV_SPAN)).clamp(0, 1)))).toVar()
        const groundTerm = groundLight.mul(placed.sunlight).mul(max(sunUp, 0)).toVar()
        const deckDir = placed.toward.toVar()
        const cos = dot(direction, deckDir).toVar()
        const backlit = smoothstep(0.45, 0.94, cos).toVar()
        const powderShare = powder.mul(invHermite(cos, -0.3, 1)).toVar()
        const lightStep = select(terminatorOn, min(thickness.mul(0.25).div(abs(deckDir.y).max(0.35)), thickness.mul(0.45)), lightStepU).toVar()
        const lightK = select(terminatorOn, lightStep.mul(SUN_EXTINCTION), lightKU).mul(SHADOW_GAIN).toVar()
        const sunTapVec = deckDir.mul(lightStep).mul(PAINTED_SUN_TAP[0]).toVar()
        const ambientBoost = fillBase.mul(mix(float(1), nightShare, deckNight)).mul(placed.ambient).toVar()
        const starTerm = starlight.mul(deckNight).toVar()
        const zenithTerm = zenith.mul(0.18 * FILL_GAIN).mul(ambientBoost).toVar()
        const horizonTerm = horizonShade.mul(0.1 * FILL_GAIN).mul(ambientBoost).toVar()
        const underTerm = under2.mul(0.2).mul(ambientBoost).toVar()
        const octavePhase = (narrow: number): N => min(PHASE_CAP, hgNode(cos, PHASE_FORWARD * narrow).mul(1 - PHASE_BACK_SHARE).add(hgNode(cos, PHASE_BACK * narrow).mul(PHASE_BACK_SHARE))).mul(0.09 * SUN_GAIN)
        const glowSun = bodySun.mul(sunriseGlow).toVar()
        const sunOctave1 = glowSun.mul(octavePhase(MS_ECCENTRICITY)).mul(octave).toVar()
        const sunOctave2 = glowSun.mul(octavePhase(MS_ECCENTRICITY * MS_ECCENTRICITY)).mul(octave).mul(octave).toVar()
        const sunFloor = bodySun.mul(0.03 * SUN_GAIN).toVar()
        const sunSingle = glowSun.mul(octavePhase(1).add(min(SILVER_CAP, hgNode(cos, PHASE_SILVER)).mul(silver).mul(0.004))).toVar()
        const bleed = bodySun.mul(BASE_BLEED * SUN_GAIN).toVar()
        const hasSun = max(deckSun.r, max(deckSun.g, deckSun.b)).greaterThan(0.001).toVar()
        // Look 1 alone: how much of its shade a sun this low leaves (PAINTED_LOW_SUN_SHADE).
        const sideLit: N = look === 1 ? smoothstep(0.05, PAINTED_HIGH_SUN, abs(deckDir.y)).mul(1 - PAINTED_LOW_SUN_SHADE).add(PAINTED_LOW_SUN_SHADE).toVar() : float(1)
        return { sideLit, deckNight, deckSun, backlit, powderShare, lightK, sunTapVec, starTerm, zenithTerm, horizonTerm, underTerm, groundTerm, sunOctave1, sunOctave2, sunFloor, sunSingle, bleed, hasSun }
        })()

        const tapCount = taps.length
        /** A tap's height or share (column 0 or 1 of its row), picked by the tap's index. */
        const pick = (k: N, column: 0 | 1): N => taps.slice(1).reduce<N>((rest, row, i) => select(k.equal(i + 1), float(row[column]), rest), float(taps[0][column]))
        // From over the deck the taps run top down, so the nearest is still composited first.
        const fromAbove = origin.y.greaterThan(base.add(refHeight.mul(thickness))).toVar()
        const transmission = float(1).toVar(), radiance = vec3(0).toVar()
        const tau = float(0).toVar()
        // Look 2's one read toward the sun, taken when the first cloud is found (under 0 until then) and always from the same
        // place, the nearest tap's, cloud there or not. Taken only where that tap had cloud, the taps behind it lost their
        // shade along a hard, jagged line where its cloud ran out (the Mire at dusk, cover 0.7).
        const sunOnce = L && look === 2 ? { from: refPoint.toVar(), tau: float(-1).toVar(), keep: float(1).toVar() } : null
        Loop({ start: 0, end: tapCount, type: 'int', condition: '<', name: 'tap' } as never, ({ tap }: N) => {
          const k = select(fromAbove, int(tapCount - 1).sub(tap), tap).toVar()
          const at = pick(k, 0).toVar()
          const share = pick(k, 1)
          const t = reach(rShift.add(at.mul(rSpan))).toVar()
          If(t.greaterThan(0).and(t.lessThan(stop)).and(transmission.greaterThan(0.02)), () => {
            const point = origin.add(direction.mul(t)).toVar()
            if (sunOnce) If(tap.equal(0), () => { sunOnce.from.assign(point) })
            const rho = float(0).toVar(), within = float(0).toVar()
            // Look 1 alone asks how deep in the billow its tap stands, and only where light is worked out.
            const depth: N | null = L && look === 1 ? float(0).toVar() : null
            sampleDeck(point, softness, share.mul(0.5), rho, within, oneRead ? refWeather : null, depth)
            If(rho.greaterThan(0.001), () => {
              // How far the sight line runs through this tap's share of the column: longer at a slant.
              const upright = select(curved, abs(b.add(t)).div(radius.add(base)), abs(direction.y)).max(0.06)
              const stretch = rSpan.mul(share).mul(thickness).div(upright)
              const alpha = float(1).sub(exp(rho.mul(stretch).mul(-EXTINCTION))).toVar()
              if (L) {
              const { sideLit, backlit, powderShare, lightK, sunTapVec, starTerm, zenithTerm, horizonTerm, underTerm, groundTerm, sunOctave1, sunOctave2, sunFloor, sunSingle, bleed, hasSun } = L
              // SLOT(954, slice D): how solid this tap is comes from the density above. When cloudRelief.ts exports the
              // march's body function, `rho` and the base shade below take it from there; nothing else here changes.
              const lower = float(1).sub(within).toVar()
              const ambient = zenithTerm.mul(within.mul(0.75).add(0.25)).add(horizonTerm.mul(within.mul(0.3).add(0.7)))
                .add(underTerm.mul(lower.mul(lower)).mul(float(1).sub(rho.min(1).mul(0.3)))).toVar()
              const direct = vec3(0).toVar()
              If(hasSun, () => {
                // Look 2 reads toward the sun once and lets each tap behind the first keep a share of that depth;
                // look 3 reads at every tap. Look 1 has nothing in the sun's way.
                // Softened like the taps: the march's own sun tap is sharp, but it averages one at every step. With two or
                // three, a sharp one drew its edge across the cloud as a hard dark bite (look 3 at dusk on Alpine).
                const sunTap = (from: N, into: N) => {
                  const rhoSun = float(0).toVar(), unused = float(0).toVar()
                  sampleDeck(from.add(sunTapVec), sunSoftness, float(SUN_TAP_HALF), rhoSun, unused)
                  into.assign(rhoSun.mul(PAINTED_SUN_TAP[1]).mul(lightK))
                }
                if (look === 3) sunTap(point, tau)
                else if (sunOnce) {
                  If(sunOnce.tau.lessThan(0), () => { sunTap(sunOnce.from, sunOnce.tau) })
                  tau.assign(sunOnce.tau.mul(sunOnce.keep))
                }
                // Look 1: no tap. The depth toward the sun is this tap's own density, by how deep in the billow it
                // stands, through the same light step and gains as the march's sun tap (lightK carries the sun's
                // height). An edge stays sunlit, a core takes the march's shaded tint, and everything after this
                // line is the march's own light. A low sun lights a cumulus from the side, so it keeps only a share of
                // this shade (sideLit).
                else if (depth) tau.assign(rho.mul(clamp(depth.mul(1 / PAINTED_BODY_SPAN), 0, 1)).mul(PAINTED_SUN_TAP[1]).mul(lightK).mul(sideLit))
                if (useF16) {
                  const step = (paintedDirectF16({
                    tauIn: tau, rhoIn: rho, lowerIn: lower, powderIn: powderShare, backlitIn: backlit,
                    singleIn: sunSingle, oct1In: sunOctave1, oct2In: sunOctave2, floorIn: sunFloor, bleedIn: bleed,
                  }) as N).toVar()
                  ambient.mulAssign(step.w)
                  direct.assign(step.xyz)
                } else {
                  const e0 = float(1).toVar(), e1 = float(1).toVar(), e2 = float(1).toVar(), e0Fwd = float(1).toVar()
                  If(tau.greaterThan(0.0001), () => {
                    const e = exp(tau.negate()).toVar()
                    const half = sqrt(e).toVar()
                    e0.assign(e); e1.assign(half); e2.assign(sqrt(half))
                    e0Fwd.assign(select(backlit.greaterThan(0.001), e.mul(exp(tau.mul(backlit).mul(-2.6))), e))
                  })
                  const many = sunOctave1.mul(e1).add(sunOctave2.mul(e2)).add(sunFloor.mul(max(e0, e2.mul(DEEP_SHARE)))).toVar()
                  If(powderShare.greaterThan(0.001), () => {
                    const sugar = float(1).sub(exp(tau.add(rho.mul(0.5)).mul(-2)))
                    many.mulAssign(float(1).add(sugar.mul(1.7).sub(1).mul(powderShare)))
                  })
                  If(backlit.greaterThan(0.001), () => {
                    many.mulAssign(float(1).sub(smoothstep(0.25, 1.3, tau).mul(backlit).mul(0.78)))
                  })
                  const shaded = lower.mul(float(1).sub(e1)).toVar()
                  many.mulAssign(float(1).sub(shaded.mul(BASE_SHADE)))
                  ambient.mulAssign(float(1).sub(shaded.mul(BASE_SHADE * 0.6)))
                  direct.assign(sunSingle.mul(e0Fwd).add(many).add(bleed.mul(lower).mul(float(1).sub(e2))))
                }
              })
              // The ground's light comes from below, so the body above a base does not shade it.
              ambient.addAssign(groundTerm.mul(lower.mul(lower)))
              const starAdd = starTerm.mul(within.mul(0.55).add(0.45)).mul(albedo.mul(0.45).add(0.55))
              If(mireMorph.w.greaterThan(0.001), () => {
                const thickCore = smoothstep(0.015, 0.14, rho).toVar()
                const underSide = lower.mul(0.75).add(0.25)
                const bellyDark = thickCore.mul(underSide).mul(mireMorph.w).mul(0.86).mul(float(1).sub(L.deckNight.mul(0.78))).toVar()
                ambient.mulAssign(float(1).sub(bellyDark))
                direct.mulAssign(float(1).sub(bellyDark.mul(0.85)))
              })
              // The march's jade glow in thin cloud (riftStrength) is left out. Its many steps blend it away, but a deck of
              // two or three draws it as a bright line round every cloud.
              const illum = ambient.add(direct).mul(albedo).add(starAdd)
              radiance.addAssign(illum.mul(alpha).mul(transmission))
              }
              transmission.mulAssign(float(1).sub(alpha))
            })
          })
          if (sunOnce) sunOnce.keep.mulAssign(0.6)
        })
        const left = transmission.clamp(0, 1).toVar()
        If(left.lessThan(0.045), () => { transmission.assign(left.mul(smoothstep(0.018, 0.045, left))) })
        if (L) {
        const { backlit, deckNight, deckSun } = L
        If(backlit.greaterThan(0.001), () => {
          const bellyShade = smoothstep(0.26, 0.62, float(1).sub(transmission.clamp(0, 1))).mul(backlit)
          radiance.mulAssign(float(1).sub(bellyShade.mul(0.55)))
        })
        If(mireMorph.w.greaterThan(0.001), () => {
          const deckAlpha = float(1).sub(transmission.clamp(0, 1)).toVar()
          const thickBelly = smoothstep(0.24, 0.78, deckAlpha).mul(mireMorph.w).mul(float(1).sub(deckNight.mul(0.82)))
          radiance.mulAssign(float(1).sub(thickBelly.mul(0.66)))
        })
        If(glacialDaylight.greaterThan(0.001), () => {
          // Thin Alpine daylight cloud takes the sky round it, as the march's glacialFill does.
          const band = invHermite(direction.y, SKY_HAZE_TOP * 0.35, 1 / (SKY_HAZE_TOP * 0.65))
          const hazeColour = vec3(horizon).toVar()
          if (haze) {
            If(band.greaterThan(0.001).and(haze.strength.greaterThan(0)), () => {
              hazeColour.assign(hazeTinted(hazeDirectionalColour(direction, haze as never), haze.tint, haze.tintAmount, haze.tintNorm))
            })
          }
          const deckAlpha = float(1).sub(transmission.clamp(0, 1)).toVar()
          const upward = smoothstep(-0.1, 0.15, direction.y)
          const around: N = mix(hazeColour, skyZenith, smoothstep(0.08, 0.8, direction.y)).toVar()
          const look = SIERRA_CLOUD_FILL
          const body = smoothstep(look.bodyFrom, look.bodyTo, deckAlpha)
          const blend = glacialDaylight.mul(float(1).sub(deckNight)).mul(upward).mul(mix(look.edgeShare, look.bodyShare, body))
          const skyLight = dot(around, vec3(0.2126, 0.7152, 0.0722))
          const cream = vec3(...look.cream).mul(skyLight).add(deckSun.mul(look.sunlight))
          radiance.assign(mix(radiance, max(radiance, mix(around, cream, body).mul(deckAlpha)), blend))
        })
        }
        If(visibility.lessThan(1), () => {
          radiance.mulAssign(visibility)
          transmission.assign(mix(float(1), transmission, visibility))
        }).ElseIf(visibility.greaterThan(1), () => {
          const through = transmission.clamp(0, 1).toVar()
          const throughK = select(through.greaterThan(1e-5), pow(through.max(1e-6), visibility), float(0)).toVar()
          radiance.mulAssign(float(1).sub(throughK).div(float(1).sub(through).max(1e-4)).min(visibility))
          transmission.assign(throughK)
        })
        out.assign(vec4(radiance, float(1).sub(transmission)))
        })
      })
    })
    return out
  })()
  deck.node = (direction, origin, look, haze) => build(direction, origin, haze, true, look)
  deck.opacity = (direction, origin, look) => build(direction, origin, undefined, false, look).a
  return deck
}
