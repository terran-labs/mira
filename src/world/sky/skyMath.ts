/**
 * Pure sky maths: sun position from time of day, and a CPU copy of the Preetham sky model
 * used by AlienSkyMesh. No renderer imports, so it runs in tests and on the server.
 *
 * The CPU evaluation exists so the sunlight, the hemisphere ambient and the fog can be
 * coloured by exactly the same scattering terms the sky shader draws. Both sides import the
 * constants below, which keeps them from drifting apart.
 */

export type RGB = [number, number, number]
export type Vec3 = [number, number, number]

/** Earth's Rayleigh coefficients for Preetham's primaries (680, 550, 450 nm), in 1e-6 per metre. */
export const EARTH_RAYLEIGH: RGB = [5.804542996261093, 13.562911419845635, 30.265902468824876]
/** Mie constant per primary: pi * (2 pi / lambda)^(v - 2) * K, with v = 4. */
export const MIE_CONST: RGB = [1.8399918514433978e14, 2.7798023919660528e14, 4.0790479543861094e14]
export const RAYLEIGH_ZENITH_LENGTH = 8.4e3
export const MIE_ZENITH_LENGTH = 1.25e3
/** The "earth shadow hack": the sun stops lighting the sky a little below the horizon. */
export const CUTOFF_ANGLE = 1.6110731556870734
export const STEEPNESS = 1.5
export const SUN_E_MAX = 1000
/** Preetham's output is scaled by this before tone mapping, as in Three's SkyMesh. */
export const SKY_SCALE = 0.04
/** A faint blue floor so the sky is never pure black. */
export const SKY_FLOOR: RGB = [0, 0.0003, 0.00075]
const THREE_OVER_SIXTEENPI = 0.05968310365946075
const ONE_OVER_FOURPI = 0.07957747154594767
/** Guards the ratio betaTheta / beta when a user zeroes every scattering channel. */
export const BETA_EPSILON = 1e-12

export interface SkyParams {
  /** Rayleigh scattering per colour channel, 1e-6 per metre. Earth is EARTH_RAYLEIGH. */
  rayleighColor: RGB
  /** Overall Rayleigh multiplier. */
  rayleigh: number
  turbidity: number
  mieCoefficient: number
  mieDirectionalG: number
  /** Brightness of the moonlit night sky, 0 for black. */
  nightBrightness: number
  /** Atmospheric density multiplier (0 vacuum, 1 Earthlike, >1 dense). Defaults to 1. */
  atmosphere?: number
  /**
   * 0 to 1: how far the low sun's glow and the twilight keep the cold blue a dusty red-scattering air
   * really gives them (sky.blueSunset, issue 449), where every other world leans them warm. Defaults to 0.
   */
  blueSunset?: number
  /**
   * The Martian dusk (sky.marsRealism, marsSky.ts): 0 to 1, how far the warming of a low sun's deep
   * sight lines (planetaryAtmo.duskTint) goes to `duskTint`, dusky brown grey, instead of the glow
   * tint. The glow round the sun keeps its own tint. Absent or 0 everywhere else.
   */
  duskShare?: number
  duskTint?: RGB
}

export const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x))

export function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp((x - e0) / (e1 - e0), 0, 1)
  return t * t * (3 - 2 * t)
}

const DEG = Math.PI / 180
const INV_DEG = 180 / Math.PI
const INV_STEEPNESS = 1 / STEEPNESS
const INV_24_TWO_PI = (Math.PI * 2) / 24

/**
 * Unit vector from the ground toward the sun. Y is up, -Z is north, +X is east.
 *
 * An observer at latitude `tiltDeg` on a planet with no axial tilt: the sun rises due east
 * at 6, peaks at 90 - tilt degrees at 12 and is straight below the observer's horizon at 0.
 * `azimuthDeg` turns the whole path about Y, so a level designer can put sunset behind a
 * volcano without changing the hour.
 */
export function sunDirection(hour: number, tiltDeg: number, azimuthDeg = 0, out: Vec3 = [0, 0, 0], declination = 0): Vec3 {
  const safeHour = Number.isFinite(hour) ? hour : 12
  const safeTilt = Number.isFinite(tiltDeg) ? tiltDeg : 0
  const safeAz = Number.isFinite(azimuthDeg) ? azimuthDeg : 0
  const safeDec = Number.isFinite(declination) ? declination : 0
  const h = (safeHour - 12) * INV_24_TWO_PI
  const lat = safeTilt * DEG
  const cosDec = safeDec === 0 ? 1 : Math.cos(safeDec)
  const polar = safeDec === 0 ? 0 : Math.sin(safeDec)
  const cosLat = Math.cos(lat), sinLat = Math.sin(lat)
  const meridian = cosDec * Math.cos(h)
  const up = cosLat * meridian + sinLat * polar
  const east = -cosDec * Math.sin(h)
  const north = cosLat * polar - sinLat * meridian
  // Local frame: east = +X, north = -Z. Then rotate about Y by the azimuth.
  const x0 = east
  const z0 = -north
  if (safeAz === 0) {
    out[0] = x0
    out[1] = up
    out[2] = z0
    return out
  }
  const a = safeAz * DEG
  const c = Math.cos(a)
  const s = Math.sin(a)
  out[0] = x0 * c + z0 * s
  out[1] = up
  out[2] = -x0 * s + z0 * c
  return out
}

/** Fractional N-S latitude variation across a wrapping tile around the world's base latitude (`sun.tilt`). */
export const SOLAR_LATITUDE_SWING = 0.10

/**
 * Surface coordinates in radians. Each complete tile wraps seamlessly in both X and Z, keeping
 * the playable world in a mid-latitude band centered on `tilt` (`sun.tilt`) so fixed summer axial
 * tilt yields genuine spherical ~62/38 day/night across every playable latitude with zero seams (#1335).
 */
export function solarCoordinates(x: number, z: number, size: number, scale: number, tilt: number, out: { longitude: number; latitude: number }): void {
  if (!(size > 0) || !Number.isFinite(size) || !Number.isFinite(scale) || !Number.isFinite(x) || !Number.isFinite(z)) {
    out.longitude = 0
    out.latitude = 0
    return
  }
  const safeTilt = Number.isFinite(tilt) ? tilt : 0
  const turns = Math.round(scale)
  if (turns === 0) {
    out.longitude = 0
    out.latitude = clamp(safeTilt, -85, 85) * DEG
    return
  }
  const radiansPerMetre = 2 * Math.PI * turns / size
  out.longitude = radiansPerMetre * x
  out.latitude = clamp(safeTilt * (1 - SOLAR_LATITUDE_SWING * Math.sin(radiansPerMetre * z)), -85, 85) * DEG
}

/**
 * Geometric sunrise hour, sunset hour, and daylight fraction [0..1] from exact spherical astronomy
 * (`cos(H0) = -tan(lat) * tan(dec)`). Handles polar day (`dayShare = 1`) and polar night (`0`) cleanly.
 */
export function daylightWindow(latitudeDeg: number, declination = 0): { sunrise: number; sunset: number; dayShare: number } {
  if (!Number.isFinite(latitudeDeg) || !Number.isFinite(declination)) {
    return { sunrise: 6, sunset: 18, dayShare: 0.5 }
  }
  const lat = clamp(latitudeDeg, -89.9, 89.9) * DEG
  const dec = clamp(declination, -Math.PI * 0.499, Math.PI * 0.499)
  const cosH0 = -Math.tan(lat) * Math.tan(dec)
  if (cosH0 <= -1) return { sunrise: 0, sunset: 24, dayShare: 1 }
  if (cosH0 >= 1) return { sunrise: 12, sunset: 12, dayShare: 0 }
  const halfDay = Math.acos(cosH0) * (12 / Math.PI)
  return { sunrise: 12 - halfDay, sunset: 12 + halfDay, dayShare: halfDay / 12 }
}

/** Fresh worlds and standalone studies share the sky's default latitude and season. */
export const DEFAULT_LATITUDE = 50
export const SUMMER_DECLINATION_DEG = 17
export const SUMMER_DECLINATION = SUMMER_DECLINATION_DEG * DEG
export const DEFAULT_DAYLIGHT = daylightWindow(DEFAULT_LATITUDE, SUMMER_DECLINATION)

export function wrapHour(hour: number): number {
  if (!Number.isFinite(hour)) return 12
  const h = hour % 24
  return h < 0 ? h + 24 : h
}

let _sunELastY = NaN
let _sunELastVal = 0
/** Preetham's sun intensity, including the earth shadow cutoff just below the horizon. */
export function sunE(sunY: number): number {
  if (!Number.isFinite(sunY)) return 0
  if (sunY === _sunELastY) return _sunELastVal
  const zenithAngle = Math.acos(clamp(sunY, -1, 1))
  _sunELastY = sunY
  return (_sunELastVal = SUN_E_MAX * Math.max(0, 1 - Math.exp(-(CUTOFF_ANGLE - zenithAngle) * INV_STEEPNESS)))
}
const SUN_E_NOON = sunE(1)
const INV_SUN_E_NOON = 1 / SUN_E_NOON

/**
 * How much of a shooting star a time slot gets, from its random `roll` in 0..1: most slots get none.
 * `rate` widens the share that do (a meteor shower, #808); 1 is an ordinary night.
 */
export function meteorSlotChance(roll: number, rate = 1): number {
  const r = Number.isFinite(rate) ? clamp(rate, 1, 5) : 1
  return smoothstep(1 - 0.19 * r, 1 - 0.09 * r, roll)
}

/**
 * Seconds in a slot of each shooting-star lane. A lane shows at most one at a time. The first
 * METEOR_NIGHT_LANES run every night; the rest only during a meteor shower (#808).
 */
export const METEOR_LANE_PERIODS = [7.2, 10.3, 7.9, 8.6, 9.4, 7.5, 9.9, 8.2] as const
export const METEOR_NIGHT_LANES = 2

/** meteorSlotChance for one lane: a shower's own lanes open from nothing as `rate` rises above 1. */
export function meteorLaneChance(lane: number, roll: number, rate = 1): number {
  if (lane < METEOR_NIGHT_LANES) return meteorSlotChance(roll, rate)
  const e = Number.isFinite(rate) ? clamp(rate, 1, 5) - 1 : 0
  return e > 0 ? smoothstep(1 - 0.19 * e, 1 - 0.09 * e, roll) : 0
}

/** 0 by day, 1 in full night. Twilight runs from the horizon to about 11 degrees below. */
export function nightAmount(sunY: number): number {
  return 1 - smoothstep(-0.2, 0.0, sunY)
}

/** Clamp atmospheric density multiplier to a finite non-negative range. */
export function atmosphereOpticalScale(atmosphere = 1): number {
  return Number.isFinite(atmosphere) ? Math.max(0, atmosphere) : 1
}

export function betaR(p: SkyParams, out: RGB = [0, 0, 0]): RGB {
  const k = 1e-6 * Math.max(0, p.rayleigh) * atmosphereOpticalScale(p.atmosphere)
  const rc = p.rayleighColor
  out[0] = Math.max(0, rc[0]) * k
  out[1] = Math.max(0, rc[1]) * k
  out[2] = Math.max(0, rc[2]) * k
  return out
}

export function betaM(p: SkyParams, out: RGB = [0, 0, 0]): RGB {
  const a = atmosphereOpticalScale(p.atmosphere)
  const mieAir = a <= 1 ? a : 1 + (a - 1) * 0.65
  const k = Math.max(0, 0.434 * 0.2 * p.turbidity * 10e-18 * p.mieCoefficient) * mieAir
  out[0] = MIE_CONST[0] * k
  out[1] = MIE_CONST[1] * k
  out[2] = MIE_CONST[2] * k
  return out
}

const _computeOpticalInverse = (dirY: number): number => {
  const c = clamp(dirY, 0, 1)
  const zenithAngle = Math.acos(c)
  return 1 / (c + 0.15 * Math.pow(93.885 - zenithAngle * INV_DEG, -1.253))
}
const OPTICAL_INV_HORIZON = _computeOpticalInverse(0.03)
const OPTICAL_INV_MID = _computeOpticalInverse(0.35)
const OPTICAL_INV_ZENITH = _computeOpticalInverse(1)

/** Optical air mass toward a direction (Preetham's approximation), clamped at the horizon. */
export function opticalInverse(dirY: number): number {
  if (dirY === 0.03) return OPTICAL_INV_HORIZON
  if (dirY === 1) return OPTICAL_INV_ZENITH
  if (dirY === 0.35) return OPTICAL_INV_MID
  return _computeOpticalInverse(dirY)
}

/**
 * Night sky tint: moonlight scattered by the same atmosphere, so it takes the colour of the
 * scattering coefficients. Normalised so the brightest channel is 1.
 */
export function nightTint(p: SkyParams, out: RGB = [0, 0, 0]): RGB {
  const r = p.rayleighColor
  const invM = 0.75 / Math.max(r[0], r[1], r[2], BETA_EPSILON)
  out[0] = 0.25 + Math.max(0, r[0]) * invM
  out[1] = 0.25 + Math.max(0, r[1]) * invM
  out[2] = 0.25 + Math.max(0, r[2]) * invM
  return out
}
/** Night sky radiance at the zenith when nightBrightness is 1. */
export const NIGHT_LEVEL = 0.02

/** Twilight glow at the horizon when nothing else lights the sky. */
export const TWILIGHT_LEVEL = 0.25

/**
 * How much twilight glow to add. Preetham's sky goes dark about two degrees after sunset;
 * real twilight lasts until the sun is roughly twelve degrees down. Peaks just as the
 * Preetham glow fades so the two hand over smoothly.
 */
export function twilightAmount(sunY: number): number {
  return smoothstep(-0.2, -0.03, sunY) * (1 - smoothstep(-0.03, 0.06, sunY))
}

/** Multiple scattering spreads some twilight across the sky, including opposite the sun. */
export function diffuseSkyLevel(sunY: number, p: SkyParams): number {
  const moonlit = nightAmount(sunY) * Math.max(0, p.nightBrightness) * NIGHT_LEVEL
  const air = clamp(atmosphereOpticalScale(p.atmosphere), 0, 1)
  return moonlit + twilightAmount(sunY) * TWILIGHT_LEVEL * 0.2 * air
}

/** Shape of the twilight glow: hugs the horizon, strongest toward the sun. Shared with the shader. */
export function twilightShape(dir: Vec3, sun: Vec3): number {
  const c = (dir[0] * sun[0] + dir[1] * sun[1] + dir[2] * sun[2]) * 0.5 + 0.5
  return c * c * c * Math.exp(-Math.max(dir[1], 0) * 6)
}

/**
 * Twilight colour, normalised so the brightest channel is 1. Mostly warm, then the colour the
 * air scatters (violet under a violet sky), with a little of the horizon below a just-risen
 * sun. That horizon alone takes the colour the air passes, not scatters: a green twilight
 * ringing the whole horizon of a violet world.
 */
const _twDir: Vec3 = [0.9995, 0.03, 0]
const _twSun: Vec3 = [0.99875, 0.05, 0]
let _twR0 = NaN, _twR1 = NaN, _twR2 = NaN, _twRay = NaN, _twTurb = NaN, _twMie = NaN, _twG = NaN, _twAtm = NaN, _twBlue = NaN
const _twCache: RGB = [0, 0, 0]
export function twilightTint(p: SkyParams, out: RGB = [0, 0, 0]): RGB {
  const rc = p.rayleighColor
  const atm = atmosphereOpticalScale(p.atmosphere)
  if (
    rc[0] === _twR0 && rc[1] === _twR1 && rc[2] === _twR2 &&
    p.rayleigh === _twRay && p.turbidity === _twTurb &&
    p.mieCoefficient === _twMie && p.mieDirectionalG === _twG && atm === _twAtm && blueShare(p) === _twBlue
  ) {
    out[0] = _twCache[0]; out[1] = _twCache[1]; out[2] = _twCache[2]
    return out
  }
  skyRadianceBase(_twDir, _twSun, p, out)
  const scatter = nightTint(p, _scatter)
  const invRawLum = 1 / Math.max(luminance(out), BETA_EPSILON)
  const invScatterLum = 1 / Math.max(luminance(scatter), BETA_EPSILON)
  for (let i = 0; i < 3; i++) {
    const raw = Number.isFinite(out[i]) ? out[i] * invRawLum : 0
    out[i] = TWILIGHT_MIX[0] * TWILIGHT_WARM[i] + TWILIGHT_MIX[1] * scatter[i] * invScatterLum + TWILIGHT_MIX[2] * raw
  }
  // A blue-sunset world's twilight is the cold blue its dust passes forward (sky.blueSunset).
  const blue = blueShare(p)
  if (blue > 0) {
    const peak = Math.max(out[0], out[1], out[2])
    for (let i = 0; i < 3; i++) out[i] += (ICE_BLUE[i] * peak / ICE_BLUE[2] - out[i]) * blue
  }
  const invM = 1 / Math.max(out[0], out[1], out[2], BETA_EPSILON)
  out[0] *= invM; out[1] *= invM; out[2] *= invM
  _twR0 = rc[0]; _twR1 = rc[1]; _twR2 = rc[2]
  _twRay = p.rayleigh; _twTurb = p.turbidity; _twMie = p.mieCoefficient; _twG = p.mieDirectionalG; _twAtm = atm; _twBlue = blue
  _twCache[0] = out[0]; _twCache[1] = out[1]; _twCache[2] = out[2]
  return out
}
/** Twilight's share of warm orange, the air's scattering colour and the raw horizon. */
const TWILIGHT_WARM: RGB = [1.62, 0.89, 0.49]
/**
 * The ice blue of a sunset seen through fine red dust (issue 449): the dust scatters red away to the sides
 * and blue forward, so the glow round a low sun is blue and the rest of the sky stays butterscotch.
 */
export const ICE_BLUE: RGB = [0.62, 0.88, 1.45]
/** A sky's blue-sunset share, 0 to 1 (SkyParams.blueSunset). */
export const blueShare = (p: SkyParams): number => { const b = Number(p.blueSunset); return b > 0 ? Math.min(1, b) : 0 }
const TWILIGHT_MIX = [0.5, 0.3, 0.2]
const _scatter: RGB = [0, 0, 0]

// ---------------------------------------------------------------------------------------
// Low sun grade
// ---------------------------------------------------------------------------------------
// Preetham's horizon toward a low sun is hundreds of times brighter than the sky overhead,
// and on an alien atmosphere it takes the colour the air does not scatter: green under a
// violet sky, blue under a butterscotch one. Eye adaptation follows the darker sky, so that
// glow became a white wall with a single-hue band where the fog met it, and the sunlight it
// passed coloured every surface the same hue. With days of a few minutes it is on screen
// every few minutes. The grade gives it a shoulder and warms its brightest part, and leaves
// direct sunlight its brightness but most of its colour warm. It fades out as the sun climbs,
// so the day sky is unchanged. AlienSkyMesh applies the same grade, so sky and fog agree.

/**
 * Sky luminance (linear) above which the low-sun glow is compressed, and the power it is
 * compressed by with the sun on the horizon. A power keeps the glow's falloff, so the sun is
 * a bright core fading out over about fifteen degrees, the shape an Earth sky already has,
 * rather than a flat plateau of white.
 */
export const GLOW_KNEE = 1.5, GLOW_POWER = 0.55
const INV_GLOW_KNEE = 1 / GLOW_KNEE
/** Warm white, luminance 1: what the brightest glow and low sunlight lean toward. */
export const GLOW_WARM: RGB = [1.229, 0.958, 0.737]
/** How far the brightest glow leans to GLOW_WARM; dim sky keeps its own colour. */
export const GLOW_DESAT = 0.8
/** How far direct sunlight leans to GLOW_WARM at a low sun. */
export const SUN_DESAT = 0.9
/** 1 with the sun at or below the horizon, 0 from about 27 degrees up. */
export function lowSunGrade(sunY: number): number {
  return 1 - smoothstep(0.02, 0.45, sunY)
}
/** How far a strongly single-hue part of the low-sun sky leans to the glow tint. */
export const SAT_LEAN = 0.85
/**
 * The colour a low sun's glow leans toward, luminance 1: mostly warm orange, then the colour
 * the air scatters, so a violet world's sunrise is rose and a butterscotch one's amber.
 */
let _glR0 = NaN, _glR1 = NaN, _glR2 = NaN, _glBlue = NaN
const _glCache: RGB = [0, 0, 0]
export function glowTint(p: SkyParams, out: RGB = [0, 0, 0]): RGB {
  const rc = p.rayleighColor, blue = blueShare(p)
  if (rc[0] === _glR0 && rc[1] === _glR1 && rc[2] === _glR2 && blue === _glBlue) {
    out[0] = _glCache[0]; out[1] = _glCache[1]; out[2] = _glCache[2]
    return out
  }
  const scatter = nightTint(p, _scatter)
  const invSl = 1 / Math.max(luminance(scatter), BETA_EPSILON)
  for (let i = 0; i < 3; i++) out[i] = 0.6 * TWILIGHT_WARM[i] + 0.4 * scatter[i] * invSl
  // On a blue-sunset world the glow leans to ice blue instead: the cold hue is kept, not warmed (sky.blueSunset).
  if (blue > 0) for (let i = 0; i < 3; i++) out[i] += (ICE_BLUE[i] - out[i]) * blue
  const invL = 1 / Math.max(luminance(out), BETA_EPSILON)
  out[0] *= invL; out[1] *= invL; out[2] *= invL
  _glR0 = rc[0]; _glR1 = rc[1]; _glR2 = rc[2]; _glBlue = blue
  _glCache[0] = out[0]; _glCache[1] = out[1]; _glCache[2] = out[2]
  return out
}
/**
 * 0 for a warm colour (red its strongest channel), rising to 1 as green or blue outweighs red
 * by a quarter. A low sun's own warm colours are left alone; only the cold transmitted hues
 * (green under a violet sky, blue under a butterscotch one) are leaned.
 */
export function coolness(c: RGB): number {
  const hi = Math.max(c[0], c[1], c[2])
  return hi > 0 ? smoothstep(0, 0.25, (Math.max(c[1], c[2]) - c[0]) / hi) : 0
}
/** Apply the grade to a sky radiance in place. `w` from lowSunGrade; `tint` from glowTint. */
export function gradeGlow(c: RGB, w: number, tint: RGB = GLOW_WARM): RGB {
  if (!(w > 0)) return c
  const L = luminance(c)
  if (!(L > 1e-9) || !Number.isFinite(L)) return c
  const lOverKnee = L * INV_GLOW_KNEE
  const graded = lOverKnee > 1 ? GLOW_KNEE * Math.pow(lOverKnee, 1 - w * (1 - GLOW_POWER)) : L
  const hi = Math.max(c[0], c[1], c[2]), lo = Math.min(c[0], c[1], c[2])
  const sat = hi > 0 ? (hi - lo) / hi : 0
  const lean = Math.min(1, 1.5 * w) * Math.max(GLOW_DESAT * smoothstep(GLOW_KNEE, 6 * GLOW_KNEE, L), SAT_LEAN * smoothstep(0.15, 0.6, sat) * coolness(c))
  const scale = (1 - lean) * graded / L
  const tintScaled = lean * graded
  c[0] = c[0] * scale + tint[0] * tintScaled
  c[1] = c[1] * scale + tint[1] * tintScaled
  c[2] = c[2] * scale + tint[2] * tintScaled
  return c
}

/** Preetham single scattering only, no night or twilight, with the low sun grade. */
export function skyRadianceBase(dir: Vec3, sun: Vec3, p: SkyParams, out: RGB = [0, 0, 0]): RGB {
  return scatterGraded(dir, sun, p, 1, out)
}

/**
 * The low sun's forward glow is the sky's Mie lobe above its value this many degrees from
 * the sun. Most of a lobe with g near 0.8 lies inside it.
 */
export const GLOW_CAP_DEG = 45
export const GLOW_CAP_COS = Math.cos(GLOW_CAP_DEG * DEG)
/** Sun heights (sine of elevation) over which the forward glow fades out as the sun climbs. */
export const GLOW_SHARE_FROM = 0.1, GLOW_SHARE_TO = 0.45
/** 1 for a sun on the horizon, 0 once it is up about 27 degrees or set. */
export function lowSunGlowShare(sunY: number): number {
  return rayGlowShare(sunY, 0)
}
/**
 * The share of the forward glow the sun rays carry (src/fx/post/PostChain.ts): 1 for a sun
 * on the horizon, easing to `high` once it is up about 27 degrees, 0 once it has set. With
 * `high` 0 this is lowSunGlowShare, the sunrise-only rays of v26.11.1611.
 */
export function rayGlowShare(sunY: number, high: number): number {
  const low = 1 - smoothstep(GLOW_SHARE_FROM, GLOW_SHARE_TO, sunY)
  return (high + (1 - high) * low) * smoothstep(-0.03, 0.02, sunY)
}

/**
 * The part of the graded sky toward `dir` that the Mie forward lobe adds near a low sun:
 * the sky minus the same sky with the Mie phase held at its GLOW_CAP_DEG value. The sun
 * shafts draw this light through the gaps between occluders instead of the sky shader
 * drawing it everywhere (AlienSkyMesh.skyScatter is the shader copy). Non-negative; 0 beyond
 * the cap angle and for a set sun. `share` defaults to the low sun's (0 for a high sun); the
 * rays pass rayGlowShare, which keeps some of the glow at any height.
 */
export function forwardGlow(dir: Vec3, sun: Vec3, p: SkyParams, out: RGB = [0, 0, 0], share = lowSunGlowShare(sun[1])): RGB {
  const cosTheta = dir[0] * sun[0] + dir[1] * sun[1] + dir[2] * sun[2]
  out[0] = out[1] = out[2] = 0
  if (!(cosTheta > GLOW_CAP_COS) || !(share > 0)) return out
  const E = sunE(sun[1])
  if (E <= 0) return out
  // Fuse full and capped scatter evaluations to share betaR/betaM, optical air mass, exp(), and tint.
  const bR = betaR(p, _bR)
  const bM = betaM(p, _bM)
  const inv = opticalInverse(dir[1])
  const sR = RAYLEIGH_ZENITH_LENGTH * inv
  const sM = MIE_ZENITH_LENGTH * inv
  const c = cosTheta * 0.5 + 0.5
  const rPhase = THREE_OVER_SIXTEENPI * (1 + c * c)
  const g = clamp(p.mieDirectionalG, 0, 0.9999)
  const g2 = g * g
  const mieNum = ONE_OVER_FOURPI * (1 - g2)
  const mDen1 = Math.max(1e-6, 1 - 2 * g * cosTheta + g2)
  const mPhase1 = mieNum / (mDen1 * Math.sqrt(mDen1))
  const mDen2 = Math.max(1e-6, 1 - 2 * g * GLOW_CAP_COS + g2)
  const mPhase2 = mieNum / (mDen2 * Math.sqrt(mDen2))
  const hb = Math.max(0, 1 - sun[1])
  const hb2 = hb * hb
  const horizonBlend = clamp(hb2 * hb2 * hb, 0, 1)
  const capped = _capped
  for (let i = 0; i < 3; i++) {
    const br = bR[i], bm = bM[i]
    const fex = Math.exp(-(br * sR + bm * sM))
    const invSum = 1 / Math.max(br + bm, BETA_EPSILON)
    const eOneMinus = E * (1 - fex), l0 = 0.1 * fex, floor = SKY_FLOOR[i]
    const ratio1 = (br * rPhase + bm * mPhase1) * invSum
    const linBase1 = Math.max(0, eOneMinus * ratio1)
    let lin1 = linBase1 * Math.sqrt(linBase1)
    if (horizonBlend > 0) lin1 *= 1 + (Math.sqrt(E * ratio1 * fex) - 1) * horizonBlend
    out[i] = (lin1 + l0) * SKY_SCALE + floor
    const ratio2 = (br * rPhase + bm * mPhase2) * invSum
    const linBase2 = Math.max(0, eOneMinus * ratio2)
    let lin2 = linBase2 * Math.sqrt(linBase2)
    if (horizonBlend > 0) lin2 *= 1 + (Math.sqrt(E * ratio2 * fex) - 1) * horizonBlend
    capped[i] = (lin2 + l0) * SKY_SCALE + floor
  }
  const w = lowSunGrade(sun[1])
  if (w > 0) {
    const tint = glowTint(p, _glow)
    gradeGlow(out, w, tint)
    gradeGlow(capped, w, tint)
  }
  out[0] = Math.max(0, out[0] - capped[0]) * share
  out[1] = Math.max(0, out[1] - capped[1]) * share
  out[2] = Math.max(0, out[2] - capped[2]) * share
  return out
}
const _capped: RGB = [0, 0, 0]

/** Preetham with the low sun grade; the Mie phase is read at min(cos theta, mieCapCos). */
function scatterGraded(dir: Vec3, sun: Vec3, p: SkyParams, mieCapCos: number, out: RGB): RGB {
  const bR = betaR(p, _bR)
  const bM = betaM(p, _bM)
  const E = sunE(sun[1])
  const inv = opticalInverse(dir[1])
  const sR = RAYLEIGH_ZENITH_LENGTH * inv
  const sM = MIE_ZENITH_LENGTH * inv
  if (E <= 0) {
    const k = 0.1 * SKY_SCALE
    out[0] = Math.exp(-(bR[0] * sR + bM[0] * sM)) * k + SKY_FLOOR[0]
    out[1] = Math.exp(-(bR[1] * sR + bM[1] * sM)) * k + SKY_FLOOR[1]
    out[2] = Math.exp(-(bR[2] * sR + bM[2] * sM)) * k + SKY_FLOOR[2]
  } else {
    const cosTheta = dir[0] * sun[0] + dir[1] * sun[1] + dir[2] * sun[2]
    const c = cosTheta * 0.5 + 0.5
    const rPhase = THREE_OVER_SIXTEENPI * (1 + c * c)
    const g = clamp(p.mieDirectionalG, 0, 0.9999)
    const g2 = g * g
    const mDen = Math.max(1e-6, 1 - 2 * g * Math.min(cosTheta, mieCapCos) + g2)
    const mPhase = ONE_OVER_FOURPI * (1 - g2) / (mDen * Math.sqrt(mDen))
    const hb = Math.max(0, 1 - sun[1])
    const hb2 = hb * hb
    const horizonBlend = clamp(hb2 * hb2 * hb, 0, 1)
    for (let i = 0; i < 3; i++) {
      const br = bR[i], bm = bM[i]
      const fex = Math.exp(-(br * sR + bm * sM))
      const ratio = (br * rPhase + bm * mPhase) / Math.max(br + bm, BETA_EPSILON)
      const linBase = Math.max(0, E * ratio * (1 - fex))
      let lin = linBase * Math.sqrt(linBase)
      if (horizonBlend > 0) lin *= 1 + (Math.sqrt(E * ratio * fex) - 1) * horizonBlend
      const l0 = 0.1 * fex
      out[i] = (lin + l0) * SKY_SCALE + SKY_FLOOR[i]
    }
  }
  const w = lowSunGrade(sun[1])
  return w > 0 ? gradeGlow(out, w, glowTint(p, _glow)) : out
}

/**
 * Sky radiance (linear, before tone mapping) toward `dir`, without the sun disc, stars or
 * clouds. Mirrors AlienSkyMesh's colour node.
 */
export function skyRadiance(dir: Vec3, sun: Vec3, p: SkyParams, out: RGB = [0, 0, 0]): RGB {
  skyRadianceBase(dir, sun, p, out)
  const diffuse = diffuseSkyLevel(sun[1], p)
  const twAmt = twilightAmount(sun[1])
  if (diffuse === 0 && twAmt === 0) return out
  const tw = twAmt > 0 ? twAmt * TWILIGHT_LEVEL * twilightShape(dir, sun) : 0
  if (diffuse > 0) {
    const tint = nightTint(p, _tint)
    // Brighter toward the horizon, as a moonlit sky is.
    const nightScale = diffuse * (0.6 + 0.4 * (1 - clamp(dir[1], 0, 1)))
    out[0] += nightScale * tint[0]; out[1] += nightScale * tint[1]; out[2] += nightScale * tint[2]
  }
  if (tw > 0) {
    const twTint = twilightTint(p, _twTint)
    out[0] += tw * twTint[0]; out[1] += tw * twTint[1]; out[2] += tw * twTint[2]
  }
  return out
}
const _twTint: RGB = [0, 0, 0]
const _glow: RGB = [0, 0, 0]
const _bR: RGB = [0, 0, 0]
const _bM: RGB = [0, 0, 0]
const _tint: RGB = [0, 0, 0]

/**
 * Colour of direct sunlight at the ground: the atmosphere's transmittance along the sun ray
 * times Preetham's intensity falloff, normalised so a zenith sun in a clear sky is about 1.
 * Reaches 0 shortly after the sun sets.
 */
export function sunlightColor(sun: Vec3, p: SkyParams, out: RGB = [0, 0, 0]): RGB {
  const fade = sunE(sun[1]) * INV_SUN_E_NOON
  if (fade <= 0) {
    out[0] = 0; out[1] = 0; out[2] = 0
    return out
  }
  const bR = betaR(p, _bR)
  const bM = betaM(p, _bM)
  const inv = opticalInverse(sun[1])
  const sR = RAYLEIGH_ZENITH_LENGTH * inv
  const sM = MIE_ZENITH_LENGTH * inv
  out[0] = Math.exp(-(bR[0] * sR + bM[0] * sM)) * fade
  out[1] = Math.exp(-(bR[1] * sR + bM[1] * sM)) * fade
  out[2] = Math.exp(-(bR[2] * sR + bM[2] * sM)) * fade
  // Low sun: keep the light's brightness, give most of its colour to the planet's glow tint.
  const grade = lowSunGrade(sun[1])
  if (grade > 0) {
    const w = grade * SUN_DESAT * coolness(out), L = luminance(out)
    if (w > 0 && L > 1e-9) {
      const tint = glowTint(p, _glow)
      const keep = 1 - w, lw = L * w
      out[0] = out[0] * keep + tint[0] * lw
      out[1] = out[1] * keep + tint[1] * lw
      out[2] = out[2] * keep + tint[2] * lw
    }
  }
  return out
}

/**
 * The sun height (sine of elevation) at which moonlight begins. It is strictly below the height
 * the sun's own light reaches zero at (cos CUTOFF_ANGLE, about -0.0403), so there is a band where
 * neither lights the scene. The scene's one direct light turns from the sun to the moon inside
 * that band, while it is black (#415: with the moon starting at -0.04 the light turned while the
 * sun still had a trace of light, and everything keyed on the light's height snapped with it).
 */
export const MOON_RISE = -0.045
/** Weight of moonlight, 0 by day. Starts once the sun has stopped lighting the sky. */
export function moonAmount(sunY: number): number {
  return smoothstep(MOON_RISE, -0.2, sunY)
}
/**
 * How much of its full effect something keyed on the direct light's height may have: 1 while
 * the light is the sun (its own height gates it at the horizon), then rising from 0 with the
 * moon. The light's direction jumps from under the horizon to high in the sky when the moon
 * takes over; multiplying by this starts the moon's shadows, shade and shafts from nothing.
 */
export function lightHandover(sunY: number): number {
  const moon = moonAmount(sunY)
  return moon > 0 ? Math.min(1, moon * 4) : 1
}

export interface HorizonColors {
  /** Horizon below the sun. */
  toward: RGB
  /** Horizon opposite the sun. */
  away: RGB
  /** Horizon at right angles to the sun. */
  side: RGB
  /** Average of the four compass points, for systems that want one colour. */
  mean: RGB
  zenith: RGB
}

/** Elevation of the sample just above the horizon, where Preetham's formula is well behaved. */
const HORIZON_Y = 0.03

const HORIZON_K = Math.sqrt(1 - HORIZON_Y * HORIZON_Y)
const _dirToward: Vec3 = [HORIZON_K, HORIZON_Y, 0]
const _dirAway: Vec3 = [-HORIZON_K, HORIZON_Y, 0]
const _dirSide: Vec3 = [0, HORIZON_Y, HORIZON_K]
const _dirZenith: Vec3 = [0, 1, 0]

// Near noon the Desert sky's narrow Mie halo can land on the one sample that
// lights the entire upper hemisphere (#1374). Use the halo's shoulder for
// fill and eye adaptation. Keep the full glare in the sky the player sees.
const FILL_CAP_COS = Math.cos(30 * DEG)
export function desertLightRadiance(dir: Vec3, sun: Vec3, p: SkyParams, out: RGB = [0, 0, 0]): RGB {
  if (dir[1] === 1 && sun[1] > FILL_CAP_COS) return scatterGraded(dir, sun, p, FILL_CAP_COS, out)
  return skyRadiance(dir, sun, p, out)
}

/**
 * Sample the sky at the horizon and zenith. The fog node interpolates between these.
 * `radiance` is the sky to sample: Preetham's, or the planetary atmosphere's from the ground.
 */
export function horizonColors(sun: Vec3, p: SkyParams, out?: HorizonColors, radiance: typeof skyRadiance = skyRadiance): HorizonColors {
  const o = out ?? { toward: [0, 0, 0], away: [0, 0, 0], side: [0, 0, 0], mean: [0, 0, 0], zenith: [0, 0, 0] }
  let hx = sun[0]
  let hz = sun[2]
  const len = Math.sqrt(hx * hx + hz * hz)
  if (len < 1e-6) { hx = 1; hz = 0 } else { const invLen = 1 / len; hx *= invLen; hz *= invLen }
  const hxk = hx * HORIZON_K, hzk = hz * HORIZON_K
  _dirToward[0] = hxk; _dirToward[2] = hzk
  _dirAway[0] = -hxk; _dirAway[2] = -hzk
  _dirSide[0] = -hzk; _dirSide[2] = hxk
  radiance(_dirToward, sun, p, o.toward)
  radiance(_dirAway, sun, p, o.away)
  radiance(_dirSide, sun, p, o.side)
  radiance(_dirZenith, sun, p, o.zenith)
  o.mean[0] = (o.toward[0] + o.away[0] + 2 * o.side[0]) * 0.25
  o.mean[1] = (o.toward[1] + o.away[1] + 2 * o.side[1]) * 0.25
  o.mean[2] = (o.toward[2] + o.away[2] + 2 * o.side[2]) * 0.25
  return o
}

/** Rec. 709 luminance of a linear colour. */
export function luminance(c: RGB): number {
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]
}

/** Sky luminance at which auto exposure leaves the exposure slider unchanged: a clear noon. */
export const EXPOSURE_REFERENCE = 4

/**
 * Exposure multiplier that mimics eye adaptation: partial, so night still looks darker than
 * day. `strength` 0 turns it off.
 */
export function autoExposure(skyLuminance: number, strength: number): number {
  if (!(strength > 0) || !(skyLuminance > 0)) return 1
  const k = Math.pow(EXPOSURE_REFERENCE / skyLuminance, 0.45 * strength)
  return clamp(k, 0.25, 10)
}

/** Replace non finite channels with 0 and clamp to [0, max]. Keeps GPU uniforms sane. */
export function sanitizeRGB(c: RGB, max = 1e3): RGB {
  c[0] = Number.isFinite(c[0]) ? clamp(c[0], 0, max) : 0
  c[1] = Number.isFinite(c[1]) ? clamp(c[1], 0, max) : 0
  c[2] = Number.isFinite(c[2]) ? clamp(c[2], 0, max) : 0
  return c
}
