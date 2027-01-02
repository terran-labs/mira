/**
 * World arch (#993): the far world's air, as the game itself puts it between a driver and the land.
 *
 * The game lays four things over its ground (`weather/fog.ts` `heightFog`, `airAt`): an even fog, a
 * haze that lies low and thins with height, the planet's own air with the sun scattered in it
 * (`sky/aerialPerspective.ts`), and past 140 m a veil toward the horizon's colour
 * (`weather/horizonBlend.ts`). Together they are what sets a far hill behind a near one. All four
 * depend only on how far a place is, how high it stands and how far it lies from the sun's
 * bearing, so they are worked out here by the game's own sums (the plain functions its shaders are
 * tested against) into a small table, and the far picture reads the table: three reads a pixel
 * in place of the whole graph. The sky takes the same haze in its lowest rows.
 *
 * Filled again when the far sun is moved, never each frame, and then a step a frame together with
 * the sky and the light it goes with (`farDaySteps`). For an eye at one height, the painter's; a
 * driver's own is within a few metres of it.
 *
 * Left out: fog banks, a gale's thicker haze, and the open sea's last melt into the horizon line.
 * On the main thread only: the game's fog brings three.js with it, which the far world's worker must not.
 */
import { DataUtils } from 'three/webgpu'
import { aerialMie, aerialRayleigh, aerialScattering, fogDayDensity, fogNightDensity, fogNightLight } from '../../../shared/previewParams'
import { skyDensity } from '../weather/planetWeather'
import type { PlanetRecipe } from '../planetRecipes'
import { aerialLive, aerialPerspective, createAerialResult, updateAerialLive, type AerialAir } from '../sky/aerialPerspective'
import { fireVaultHorizonShare } from '../weather/volcanicSky'
import { aboveLimb, RAYLEIGH_SCALE_SHARE } from '../sky/planetaryAtmo'
import { IBL_GROUND_BOUNCE_GAIN } from '../sky/SkyEnvironmentMap'
import { groundFold } from '../sky/skyGroundFold'
import { lowSunGrade, luminance, moonAmount, nightAmount, type RGB, type Vec3 } from '../sky/skyMath'
import { MOON_MIST, MOON_MIST_THICKER, alpineValleyMistFactorCpu, hazeDepth, valleyCompression } from '../weather/fog'
import { moonlightHere, moonlitHaze } from '../sky/starlightNight'
import { SKY_HAZE_TOP, skyHazeDepthCpu } from '../weather/haze'
import { HORIZON_BALANCED_A, evalHorizonAerialVeil, horizonBlendWeight, veilGrazing } from '../weather/horizonBlend'
import { own } from './farLight'
import { FAR_SKY_AZ, FAR_SKY_EL, FAR_SKY_STEP_ROWS, farAtmo, farPlanetRadius, farSkyElevation, farSkyParams, farSkySteps, type FarSkyAt, type FarWorld } from './farWorld'

/** The table: steps away from the sun's bearing, steps of distance, steps of height. */
export const FAR_AIR_TURN = 24, FAR_AIR_DIST = 16, FAR_AIR_HEIGHT = 8
/** Metres off and metres over the sea that its last steps stand for. Each axis is stepped by square roots: fine near the sun, the eye and the sea, where the air changes fastest. */
export const FAR_AIR_REACH = 1200, FAR_AIR_TOP = 220

/** The table's three pictures, RGBA half floats: what the air lets through, the light it adds before a face in shade, and what a sunlit one gets besides. */
export interface FarAirTable { through: Uint16Array; shade: Uint16Array; glow: Uint16Array }
export function emptyFarAir(): FarAirTable {
  const n = FAR_AIR_TURN * FAR_AIR_DIST * FAR_AIR_HEIGHT * 4
  return { through: new Uint16Array(n), shade: new Uint16Array(n), glow: new Uint16Array(n) }
}

/** One place's air: `rgb * through + shade + glow * lit`. */
export interface FarAirAt { through: RGB; shade: RGB; glow: RGB }

/** The forward glow's width by day and at a low sun (`Environment.ts` FOG_LOBE_DAY, FOG_LOBE_LOW_SUN). */
const LOBE_DAY = 4, LOBE_LOW_SUN = 48
/** The sine of the sight line's rise over which the fog's colour leaves the horizon's for the sky's (`Environment.ts` `evalFogBaseCol`). */
const RISE_FROM = 0.03, RISE_TO = 0.35

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v))
const smooth = (a: number, b: number, v: number): number => { const t = clamp01((v - a) / (b - a)); return t * t * (3 - 2 * t) }

/** A world's air under a sun, seen from a height: what every sum below needs. */
export interface FarAir {
  limb: number
  vault: FarWorld['sky']['vault']
  /** False without air: nothing is hidden and nothing added. */
  on: boolean
  eye: number
  sea: number
  radius: number
  haze: { density: number; height: number; sea: number }
  even: { density: number; height: number; sea: number }
  /** The planet's own air, or null where it has none. */
  aerial: AerialAir | null
  rayleigh: number
  mist: number
  /** The moon's light in that mist. */
  moonMist: RGB
  /** The horizon's colours, night mist in them, and the haze's hue at the brightness of one. */
  toward: RGB; away: RGB; side: RGB; mid: RGB
  tint: RGB; tinted: number
  lobe: number
  /** Toward the direct light, and the sun's bearing on the ground. */
  key: Vec3
  sunX: number; sunZ: number
  horizon: number
  /** The player's own setting for the veil toward the horizon, as it is when this is made. */
  blend: number
  strength: number
}

/** The game's haze settings for a world under this sky (`fog.ts` `hazeNow`, `updateFogLighting`; `Environment.ts`). */
export function farAir(recipe: PlanetRecipe, sky: FarWorld['sky'], eye: number, sea: number, strength = 1): FarAir {
  const num = (id: string, fallback: number): number => { const v = recipe.values[id]; return typeof v === 'number' && Number.isFinite(v) ? v : fallback }
  const { sun, light, fog } = sky, air = skyDensity(recipe.values['terrain.look'], Math.max(0, num('world.atmosphere', 1))), night = nightAmount(sun[1])
  // A setting of the world's that its recipe leaves alone is at its default there, whatever it is here.
  const std = (p: { def: { id: string; default: unknown } }): number => num(p.def.id, Number(p.def.default))
  const day = std(fogDayDensity), dark = std(fogNightDensity)
  const dense = (day + (dark - day) * night) * air
  const tint: RGB = [num('weather.hazeTintR', 0.72), num('weather.hazeTintG', 0.62), num('weather.hazeTintB', 0.56)]
  // Night mist: the tint's own hue to the fourth power, as bright as its brightest channel says.
  const fourth = tint.map(v => v ** 4), top = Math.max(...fourth, 1e-6)
  const level = (1 + (own('sky.starlightBrightness', 0.25) - 1) * night)
    * moonlitHaze(moonlightHere(own('sky.moonlight', 3.5), clamp01(num('world.atmosphere', 1))), moonAmount(sun[1]), Number(recipe.values['terrain.look'] ?? 2))
  // And what the moon adds to a valley's mist (`fog.ts` `lightValleyMist`).
  const moonUp = light.sunUp ? 0 : light.casts, moonlit = MOON_MIST * moonUp
  const glow = night * std(fogNightLight) * Math.max(0, level) * clamp01(Math.max(...tint)) / top
  const compression = valleyCompression(moonAmount(sun[1]))
  const misted = (c: RGB): RGB => [c[0] + fourth[0] * glow, c[1] + fourth[1] * glow, c[2] + fourth[2] * glow]
  const lum = Math.max(luminance(tint), 0.05)
  const round = farPlanetRadius(recipe), radius = Number.isFinite(round) ? round : Infinity
  const rayleigh = std(aerialRayleigh)
  const atmo = air > 0 ? farAtmo(recipe) : null
  let aerial: AerialAir | null = null
  if (atmo) {
    aerial = { ...aerialLive, tauR: [0, 0, 0], tauM: [0, 0, 0], warm: [0, 0, 0], ambient: [0, 0, 0] }
    updateAerialLive({ ...atmo, dust: sky.dust }, farSkyParams(recipe), sun[1], eye, std(aerialScattering) > 0.5, rayleigh, std(aerialMie), true, aerial)
    if (!aerial.on) aerial = null
    else if (sky.vault.x > 0) {
      const { x, y, weight } = sky.vault, share = fireVaultHorizonShare(y)
      aerial.sunScale *= 1 + (share * (1 - 0.78 * y) - 1) * x * weight
      for (let i = 0; i < 3; i++) aerial.ambient[i] *= 1 + (share - 1) * x * weight
    }
  }
  const flat = Math.hypot(sun[0], sun[2])
  return {
    limb: sky.limb, vault: sky.vault,
    on: air > 0, eye, sea, radius, aerial, rayleigh, strength: Math.max(0, strength),
    haze: { density: num('weather.hazeDensity', 0.00075) * dense * compression, height: Math.max(1, num('weather.hazeHeight', 80)) / compression, sea },
    // The even fog thins with the planet's air, a sixth of the shell's height to a third.
    even: { density: num('weather.fogDensity', 0.0002) * dense, height: atmo ? atmo.shape.height * RAYLEIGH_SCALE_SHARE : 1e9, sea },
    mist: num('weather.alpineValleyMist', 0) * (1 + MOON_MIST_THICKER * moonUp), moonMist: [light.keyLight[0] * moonlit, light.keyLight[1] * moonlit, light.keyLight[2] * moonlit],
    toward: misted(fog.toward), away: misted(fog.away), side: misted(fog.side), mid: misted(fog.mid),
    tint: [tint[0] / lum, tint[1] / lum, tint[2] / lum], tinted: clamp01(num('weather.hazeTintAmount', 0.35)),
    lobe: LOBE_DAY + (LOBE_LOW_SUN - LOBE_DAY) * lowSunGrade(sun[1]),
    key: light.key, sunX: flat > 1e-5 ? sun[0] / flat : 1, sunZ: flat > 1e-5 ? sun[2] / flat : 0,
    horizon: Math.max(0, num('weather.horizonHaze', 1)), blend: horizonBlendWeight(),
  }
}

/** The fog's colour along a unit sight line: `along` its share toward the sun's bearing, `rise` its sine over level. `lit`: whether the face behind it holds the sun's glow. */
function horizonColour(a: FarAir, along: number, rise: number, lit: number, out: RGB): RGB {
  const glow = along > 0.05 ? along ** a.lobe * lit : 0, back = along < 0 ? -along : 0, up = smooth(RISE_FROM, RISE_TO, rise)
  for (let i = 0; i < 3; i++) {
    const level = Math.max(0, a.side[i] + (a.toward[i] - a.side[i]) * glow + (a.away[i] - a.side[i]) * back)
    out[i] = level + (a.mid[i] - level) * up
  }
  return out
}
const tinted = (a: FarAir, c: RGB, out: RGB): RGB => {
  const l = luminance(c)
  for (let i = 0; i < 3; i++) out[i] = c[i] + (a.tint[i] * l - c[i]) * a.tinted
  return out
}

const seen = createAerialResult(), bare: RGB = [0, 0, 0], hazed: RGB = [0, 0, 0]
/**
 * The air to a place `dist` metres off that stands at height `y`, `turn` radians round from the
 * sun's bearing: `fog.ts` `airAt`, term for term.
 */
export function farAirAt(a: FarAir, turn: number, dist: number, y: number, out: FarAirAt = { through: [1, 1, 1], shade: [0, 0, 0], glow: [0, 0, 0] }): FarAirAt {
  for (let i = 0; i < 3; i++) { out.through[i] = 1; out.shade[i] = 0; out.glow[i] = 0 }
  if (!a.on || a.strength <= 0) return out
  const L = Math.max(dist, 1), over = y - a.eye
  // The sight line as it is drawn, round the planet; the heights as they are on the flat map.
  const fall = Number.isFinite(a.radius) ? L * L / (2 * a.radius) : 0
  const rise = Math.min(1, Math.max(-1, (over - fall) / L)), level = Math.sqrt(1 - rise * rise), along = Math.cos(turn) * level
  const from = { x: 0, y: a.eye, z: 0 }, flat = Math.sqrt(Math.max(0, L * L - over * over)), to = { x: flat, y, z: 0 }
  const even = a.even.density > 0 ? hazeDepth(a.even, from, to) : 0
  const clear = Math.exp(-((a.haze.density > 0 ? hazeDepth(a.haze, from, to) : 0) + even * even))
  // The direct light's bearing is the sun's by day; after dark its glow is nothing.
  const cosine = Math.min(1, Math.max(-1, along * Math.hypot(a.key[0], a.key[2]) + rise * a.key[1]))
  const graze = veilGrazing(-over, L), { blend } = a, keep = 1 - HORIZON_BALANCED_A.terrainLowHazeDamp * blend * graze
  // With no air of the planet's own the veil never hides more than the haze does.
  const veil = Math.min(evalHorizonAerialVeil(L, y, a.sea, blend, -over, a.rayleigh).veil, a.aerial ? 1 : 1 - clear)
  const mist = a.mist > 0 ? alpineValleyMistFactorCpu(a.eye, y, L, a.sea, a.mist) : 0
  for (const lit of [0, 1]) {
    horizonColour(a, along, a.vault.x > 0 && a.vault.weight > 0 ? 2.3 * aboveLimb(rise, a.limb) : rise, lit, bare)
    tinted(a, bare, hazed)
    if (a.aerial) aerialPerspective(a.aerial, y, L, cosine, lit, 1, seen)
    const mistLight = luminance(bare)
    for (let i = 0; i < 3; i++) {
      const past = a.aerial ? seen.through[i] : 1
      let through = 1 - (1 - clear * past) * keep
      let light = keep * (hazed[i] * (1 - clear) + (a.aerial ? seen.light[i] * (0.5 + 0.5 * clear) : 0))
      through *= 1 - veil; light += (bare[i] - light) * veil
      if (mist > 0) {
        const pale = (mistLight * MIST_HUE[i] * 0.68 + bare[i] * 0.32) * 0.76 + a.moonMist[i]
        through *= 1 - mist; light += (pale - light) * mist
      }
      if (a.strength !== 1) {
        // More or less of the same air: what it lets through to that power, its light by what it then hides.
        const more = through ** a.strength
        light *= through < 0.99999 ? (1 - more) / (1 - through) : a.strength
        through = more
      }
      out.through[i] = through
      if (lit === 0) out.shade[i] = light; else out.glow[i] = light - out.shade[i]
    }
  }
  return out
}
/** The hue of Alpine's valley mist (`fog.ts`). */
const MIST_HUE: RGB = [0.8, 0.93, 1.12]

const place: FarAirAt = { through: [1, 1, 1], shade: [0, 0, 0], glow: [0, 0, 0] }
/** Fill the table, one height over the sea in each step. Rows: distance. */
export function* fillFarAir(a: FarAir, out: FarAirTable): Generator<void, void, void> {
  const half = DataUtils.toHalfFloat
  let o = 0
  for (let k = 0; k < FAR_AIR_HEIGHT; k++) {
    if (k) yield
    for (let j = 0; j < FAR_AIR_DIST; j++) for (let i = 0; i < FAR_AIR_TURN; i++, o += 4) {
      farAirAt(a, (i / (FAR_AIR_TURN - 1)) ** 2 * Math.PI, (j / (FAR_AIR_DIST - 1)) ** 2 * FAR_AIR_REACH, a.sea + (k / (FAR_AIR_HEIGHT - 1)) ** 2 * FAR_AIR_TOP, place)
      for (let c = 0; c < 3; c++) {
        out.through[o + c] = half(place.through[c]); out.shade[o + c] = half(Math.min(place.shade[c], 60000)); out.glow[o + c] = half(Math.min(Math.max(place.glow[c], -60000), 60000))
      }
      out.through[o + 3] = out.shade[o + 3] = out.glow[o + 3] = half(1)
    }
  }
}

/**
 * The haze in the sky's own lowest rows (`AlienSkyMesh.ts`, the horizon's haze band): the same
 * haze and colour the land fades into, so the two meet. Changes `dome` and what `clear` lets
 * through of the stars, both by row from the horizon up (`farSkyElevation`), as many rows in a step
 * as the sky was marched in.
 */
export function* hazeFarSky(a: FarAir, dome: Float32Array, clear: Float32Array): Generator<void, void, void> {
  if (!a.on || !(a.horizon > 0)) return
  const invR = Number.isFinite(a.radius) ? 1 / a.radius : 0, camAbove = Math.max(0, a.eye - a.sea)
  const depth = { density: a.haze.density, height: a.haze.height, aerialDensity: 0, aerialHeight: 1, camAbove, invR, uniformDensity: a.even.density * Math.exp(-camAbove / a.even.height) }
  for (let j = 0; j < FAR_SKY_EL; j++) {
    const el = farSkyElevation(j), rise = aboveLimb(Math.sin(el), a.limb), level = Math.cos(el)
    if (rise >= SKY_HAZE_TOP) return
    if (j && j % FAR_SKY_STEP_ROWS === 0) yield
    const amount = (1 - Math.exp(-skyHazeDepthCpu(rise, depth) * a.horizon * a.strength)) * (1 - smooth(SKY_HAZE_TOP * 0.35, SKY_HAZE_TOP, rise))
      * (1 - 0.86 * a.vault.x * smooth(-0.08, 0.25, rise))
    if (!(amount > 0)) continue
    for (let i = 0; i < FAR_SKY_AZ; i++) {
      const az = i / FAR_SKY_AZ * Math.PI * 2, o = (j * FAR_SKY_AZ + i) * 3
      tinted(a, horizonColour(a, (Math.cos(az) * a.sunX + Math.sin(az) * a.sunZ) * level, rise, 1, bare), hazed)
      for (let c = 0; c < 3; c++) dome[o + c] += (hazed[c] - dome[o + c]) * amount
    }
    clear[j] *= 1 - amount
  }
}

/** A far world under one sun: its sky, its light and its haze. They are shown together, or land and sky would part along the horizon. */
export interface FarDay { sky: FarWorld['sky']; air: FarAirTable; sea: number; round: FarRound }

/**
 * What the game's sky map (`sky/SkyEnvironmentMap.ts`) holds for a matt face: the mean light of the
 * half of the world it looks on, sky above and lit ground below. A few smooth waves over the
 * directions say it for every face: `at` nine RGB weights, in the order `FarView.around` reads them.
 * `below`: the ground's light in that map. `dip`: how far under level the land's edge lies, as a sine.
 * The sky goes on that far down as it is at level, and past it there is only the ground.
 * `replace`: how far the ground takes the place of that map's lower half instead of lifting it, on sunlit Mars and on Fire by day (`sky/skyGroundFold.ts`).
 */
export interface FarRound { at: Float32Array; below: RGB }
export function farRound(dome: Float32Array, fillGround: RGB, dip: number, replace = 0, strength = own('light.twilightReadability', 1)): FarRound {
  const gain = IBL_GROUND_BOUNCE_GAIN * Math.max(0, strength), at = new Float32Array(27), RISES = 36
  const below: RGB = [fillGround[0] * gain, fillGround[1] * gain, fillGround[2] * gain]
  for (let j = 0; j < RISES; j++) {
    const el = ((j + 0.5) / RISES - 0.5) * Math.PI, y = Math.sin(el), flat = Math.cos(el), size = flat * (Math.PI / RISES) * (Math.PI * 2 / FAR_SKY_AZ)
    const row = Math.sqrt(Math.max(0, el) / (Math.PI / 2)) * (FAR_SKY_EL - 1), low = Math.min(FAR_SKY_EL - 2, Math.floor(row)), up = row - low, fold = groundFold(y, replace, dip)
    for (let i = 0; i < FAR_SKY_AZ; i++) {
      const az = i / FAR_SKY_AZ * Math.PI * 2, x = Math.cos(az) * flat, z = Math.sin(az) * flat, o = (low * FAR_SKY_AZ + i) * 3
      // Each wave's own size, by how much of it is left when a matt face has taken its mean.
      const wave = [1 / (4 * Math.PI), x / (2 * Math.PI), y / (2 * Math.PI), z / (2 * Math.PI), 5 / (64 * Math.PI) * (3 * y * y - 1), 15 / (64 * Math.PI) * (x * x - z * z), 15 / (16 * Math.PI) * x * y, 15 / (16 * Math.PI) * y * z, 15 / (16 * Math.PI) * x * z]
      for (let c = 0; c < 3; c++) {
        const sky = y < -dip ? 0 : dome[o + c] * (1 - up) + dome[o + FAR_SKY_AZ * 3 + c] * up, lifted = Math.max(sky, below[c]), ground = lifted + (below[c] * fold.shade - lifted) * replace, light = (sky + (ground - sky) * fold.mask) * size
        for (let k = 0; k < 9; k++) at[k * 3 + c] += light * wave[k]
      }
    }
  }
  // What a glossy face that looks down has before it: the same, as it stands half way to straight down.
  const under = 1 + (groundFold(-0.5, replace, dip).shade - 1) * replace
  return { at, below: [below[0] * under, below[1] * under, below[2] * under] }
}
/** Where a day's tables are written while they are worked out: never what is on show. */
export interface FarDayTables { dome: Float32Array; air: FarAirTable }
export function emptyFarDay(): FarDayTables { return { dome: new Float32Array(FAR_SKY_AZ * FAR_SKY_EL * 3), air: emptyFarAir() } }
/** The most entries of the two tables one step works out: a height of the haze, or as many directions of the sky. */
export const FAR_DAY_SHARE = Math.max(FAR_AIR_TURN * FAR_AIR_DIST, FAR_SKY_AZ * FAR_SKY_STEP_ROWS)

/**
 * A far world's sky, light and haze under one sun, for an eye at height `eye`, in even steps: one
 * a frame, and the day moves on in about a quarter of a second with no frame doing more than its
 * share. Nothing in `into` may be shown before the last step hands it over.
 */
export function* farDaySteps(recipe: PlanetRecipe, at: FarSkyAt & { eye: number; strength: number }, into: FarDayTables): Generator<void, FarDay, void> {
  const { sky } = yield* farSkySteps(recipe, at, into.dome), sea = Number(recipe.values['world.lavaAltitude'] ?? 0)
  const air = farAir(recipe, sky, at.eye, sea, at.strength)
  yield
  yield* fillFarAir(air, into.air)
  yield
  yield* hazeFarSky(air, sky.dome, sky.stars.clear)
  const dip = sky.limb
  return { sky, air: into.air, sea, round: farRound(sky.dome, sky.light.mirror.ground, dip, sky.light.mirror.replace, sky.light.mirror.strength) }
}
