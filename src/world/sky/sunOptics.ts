/**
 * The sun's look from the air it shines through (issue 470; `sky.sunLook` 4, the physical sun).
 *
 * The owner, 8 December 2026, on beta on the Moon: a "spiky spiderweb of hairline rays" round the
 * sun; he asked for "much smoother sun shafts with far fewer individual filament tendrils". Of the
 * looks he was shown he chose a fourth that combines them: the look follows each world's real air,
 * live. This module is that rule, in plain numbers, with no renderer imports.
 *
 * `sunOptics` takes the live atmosphere and returns the few numbers the sky shader and the post
 * shaft pass read. Every mapping below is continuous (no steps as the sun rises or the weather
 * turns), finite for any input, and zero for the air terms where there is no air. It never names
 * a world: a world differs only by its numbers.
 *
 *   input                    what it stands for                      what it drives
 *   air                      share of air in the view                everything but the bare disc
 *   turbidity x mieCoef      aerosol (dust, haze) in the air         corona width and strength, wide lobe, shafts
 *   fogDensity               humidity, mist near the ground          corona strength, shafts
 *   mieG                     how forward the aerosol scatters        corona width (lower g, wider)
 *   rayleigh, sunY           air mass toward the sun, reddening      corona warmth (low sun, more)
 *   tint (glowTint)          the world's low-sun colour              corona colour at a low sun
 *   blueSunset               fine dust that keeps the glow cold      wider lobe; dims ice halos
 *   cloudCoverage            broken cloud                            shafts (most at half cover)
 *   ice                      ice crystals in the air                 22 degree halo, parhelic band, sundogs
 */

type RGB = readonly [number, number, number]

/** The value of sky.sunLook that is the physical sun. */
export const SUN_LOOK_PHYSICAL = 4

const clamp01 = (x: number) => (x > 0 ? (x < 1 ? x : 1) : 0)
const finite = (x: number, fallback: number) => (Number.isFinite(x) ? x : fallback)
function smooth(a: number, b: number, x: number): number {
  const t = clamp01((x - a) / (b - a))
  return t * t * (3 - 2 * t)
}

/** The colour of a high sun's corona: near white, a touch warm. */
export const NOON_TINT: RGB = [1.0, 0.97, 0.92]

export interface SunAirInput {
  /** Share of air in the view, 0 on an airless world or in space, 1 in a whole sky. */
  air: number
  /** sky.rayleigh, the air's Rayleigh strength (1 Earth-like). */
  rayleigh: number
  /** sky.turbidity. */
  turbidity: number
  /** sky.mieCoefficient. */
  mieCoefficient: number
  /** sky.mieDirectionalG, Henyey-Greenstein g of the aerosol. */
  mieG: number
  /** sky.blueSunset, 0 to 1. */
  blueSunset: number
  /** weather.fogDensity (per metre). */
  fogDensity: number
  /** weather.cloudCoverage, 0 to 1. */
  cloudCoverage: number
  /** Height of the sun, the y of its unit direction. */
  sunY: number
  /** Ice crystals in the air, 0 to 1 (freezingAir, or cirrus). */
  ice: number
  /** The world's low-sun glow colour (skyMath.glowTint), luminance near 1. */
  tint: RGB
}

export interface SunOptics {
  /** How much of the air terms there is, 0 to 1, eased (as godRays.shaftAir). */
  air: number
  /** Width of the forward-scatter corona as a multiple of a clear sky's, at least 0.5. */
  coronaWidth: number
  /** Strength of the forward-scatter corona round the disc. 0 without air. */
  corona: number
  /** Strength of the wide forward lobe, the dust glow that spreads far from the sun. 0 without air. */
  lobe: number
  /** How far the corona's colour leans from NOON_TINT to the world's low-sun tint, 0 to 1. */
  warmth: number
  /** The corona's colour. */
  tint: [number, number, number]
  /** Multiplier on the occlusion shafts (cloud and terrain breaking the light). 0 without air. */
  shafts: number
  /** Strength of the 22 degree ice halo. 0 without air or ice. */
  halo: number
  /** Strength of the parhelic band through the sun. */
  parhelic: number
  /** Strength of the sundogs; fades out as the sun climbs, none past about 60 degrees. */
  sundogs: number
  /** Angle (radians) in azimuth from the sun to each sundog: 22 degrees at the horizon, wider as the sun climbs. */
  sundogAngle: number
}

export function createSunOptics(): SunOptics {
  return { air: 0, coronaWidth: 1, corona: 0, lobe: 0, warmth: 0, tint: [NOON_TINT[0], NOON_TINT[1], NOON_TINT[2]], shafts: 0, halo: 0, parhelic: 0, sundogs: 0, sundogAngle: 22 * DEG }
}

const DEG = Math.PI / 180
/** Refractive index of ice in visible light. */
const ICE_N = 1.31
/** Air share at which the air terms are whole (as godRays.AIR_FULL). */
const AIR_FULL = 0.2

/**
 * Aerosol load, 0 to 1: turbidity times the Mie coefficient is the aerosol's optical depth up to a
 * constant. Clear Earth-like air (2 x 0.005) is about 0.2, dusty butterscotch air (7 x 0.014) 0.9.
 */
export function aerosolLoad(turbidity: number, mieCoefficient: number): number {
  const tau = Math.max(0, finite(turbidity, 0)) * Math.max(0, finite(mieCoefficient, 0))
  return 1 - Math.exp(-tau / 0.04)
}
/** Mist near the ground, 0 to 1, from the fog density: the shipped default (0.0002) is about a third. */
export function mistLoad(fogDensity: number): number {
  return 1 - Math.exp(-Math.max(0, finite(fogDensity, 0)) / 0.0005)
}

/**
 * Azimuth from the sun to a sundog (radians). Light through the 60 degree prism of a plate crystal
 * lying flat, entering at the sun's elevation h, deviates least by 2 asin(n' sin 30) - 60, with
 * n' = sqrt(n^2 - sin^2 h) / cos h (Bravais' index for skew rays). 21.8 degrees at the horizon,
 * about 28.7 at 30 degrees; past about 61 degrees no ray gets through and there are no sundogs,
 * which `sundogFade` already reaches 0 before.
 */
export function sundogAzimuth(sunY: number): number {
  const s = Math.min(0.85, Math.max(0, finite(sunY, 0)))
  const c = Math.sqrt(1 - s * s)
  const n = Math.sqrt(ICE_N * ICE_N - s * s) / c
  return 2 * Math.asin(Math.min(1, n * 0.5)) - 60 * DEG
}
/** Sundogs are brightest with the sun low/mid and are gone by about 55 degrees (sunY 0.82). */
export function sundogFade(sunY: number): number {
  return 1 - smooth(0.38, 0.82, finite(sunY, 1))
}

/**
 * Air that is below freezing, 0 to 1, from where the camera is against the snow line. The snow
 * line (terrain.snowLine, a share of the summit's height; 2 is none) is where the ground stays
 * frozen, so the air at and above it holds ice crystals. On a world whose snow reaches the shore the
 * air is cold everywhere; on one with snow only on the peaks it is cold only up high; on a world
 * with no snow there is none.
 */
export function freezingAir(snowLine: number, heightShare: number): number {
  const line = finite(snowLine, 2), h = finite(heightShare, 0)
  return smooth(-0.4, 0.1, h - line)
}

/**
 * The response. Every mapping, in words:
 *
 * - air: the share of air, eased so a thin high sky keeps its look (as the shaft pass's own).
 * - coronaWidth: the forward-scatter aureole widens as more aerosol scatters light more than once,
 *   with mist, with a lower g (a less forward lobe), and a little with a low sun, whose light
 *   crosses more air. Dusty air (Ares IV, Desert, Badlands, Obsidian, Lava) is much wider than clear.
 * - corona: the aureole's brightness is the forward Mie scattering, so it follows the aerosol and
 *   mist; clear air keeps a faint one. A low sun's longer path makes it a little stronger.
 * - lobe: the wide glow far from the sun is dust's (large particles scatter widely when there are
 *   many), most with a low sun, and stronger again where fine dust keeps the glow cold (blueSunset).
 *   Clear air at noon leaves almost none, so a blue sky keeps its depth.
 * - warmth: Rayleigh scattering takes the short wavelengths out of the sun's light over the air
 *   mass toward it; that mass climbs steeply as the sun drops, so the corona takes the world's
 *   low-sun colour (warm on most worlds, ice blue where blueSunset keeps it cold) at golden hour.
 * - shafts: a beam shows only where there is something in the air for the light to scatter off,
 *   so the occlusion shafts follow aerosol and mist; clear air gives restrained beams. Broken cloud
 *   gives the most edges for beams to pass (a half-covered sky, 4c(1-c)). The sun's height is
 *   left to the shaft look's own high and low values.
 * - halo, parhelic, sundogs: ice crystals refract the sun's light through 22 degrees (hexagonal
 *   prisms, minimum deviation), and plates lying flat reflect a level band and refract the sundogs.
 *   They need ice and air; fine dust washes them out (blueSunset), and so does heavy mist.
 */
export function sunOptics(input: SunAirInput, out: SunOptics = createSunOptics()): SunOptics {
  const t = clamp01(finite(input.air, 0) / AIR_FULL)
  const air = t * t * (3 - 2 * t)
  const haze = aerosolLoad(input.turbidity, input.mieCoefficient)
  const mist = mistLoad(input.fogDensity)
  const g = Math.min(0.95, Math.max(0, finite(input.mieG, 0.8)))
  const sunY = Math.min(1, Math.max(-1, finite(input.sunY, 1)))
  const low = 1 - smooth(0, 0.6, sunY)
  const blue = clamp01(finite(input.blueSunset, 0))
  const rayleigh = Math.min(4, Math.max(0, finite(input.rayleigh, 1)))
  const cover = clamp01(finite(input.cloudCoverage, 0))
  const ice = clamp01(finite(input.ice, 0))

  out.air = air
  const lobeShape = Math.sqrt((1 - g) / 0.2)
  out.coronaWidth = Math.min(4, Math.max(0.5, (1 + 1.4 * haze + 0.6 * mist) * lobeShape * (1 + 0.25 * low)))
  out.corona = air * (0.3 + 0.9 * haze + 0.5 * mist) * (0.75 + 0.4 * low)
  out.lobe = air * (0.1 + 0.9 * haze * haze + 0.3 * mist + 0.5 * blue * haze) * (0.3 + 0.7 * low)
  // Air mass toward the sun grows as 1 / sin(height); the colour shift goes as its square near the horizon.
  out.warmth = air * clamp01(low * low * (0.55 + 0.25 * Math.min(2, rayleigh) + 0.2 * haze))
  const w = out.warmth
  for (let i = 0; i < 3; i++) {
    const c = finite(input.tint?.[i] ?? NOON_TINT[i], NOON_TINT[i])
    out.tint[i] = Math.max(0, NOON_TINT[i] + (Math.min(4, Math.max(0, c)) - NOON_TINT[i]) * w)
  }
  const scatterers = Math.min(1.5, 0.8 * haze + 1.2 * mist)
  out.shafts = air * (0.35 + 0.65 * scatterers) * (1 + 0.5 * 4 * cover * (1 - cover))
  // Ice halos & sundogs need air and ice crystals; fine dust washes them out, while diamond-dust mist still carries bright sundogs (#470, #494).
  out.halo = air * ice * (1 - 0.85 * blue) * (1 - 0.35 * mist * mist)
  out.parhelic = out.halo * 0.75
  out.sundogs = out.halo * sundogFade(sunY)
  out.sundogAngle = sundogAzimuth(sunY)
  return out
}

/** Live numbers for this frame, written by Environment and read by the sky mesh and the post chain. */
export const sunOpticsLive = {
  /** 1 while the physical sun look (sky.sunLook 4) is chosen: the post shafts then follow `optics`. */
  on: 0,
  optics: createSunOptics(),
}

// ---- The halo, by the angle from the sun (the shader's arithmetic, for the tests) --------------

/** Where the halo's inner edge is for each channel, degrees from 22: red falls inside, blue outside. */
export const HALO_EDGE: RGB = [-0.3, 0, 0.35]
/** The halo's colour weights, red to blue; the outer side runs to blue white. */
export const HALO_TINT: RGB = [1.0, 0.92, 0.86]
export const HALO_RADIUS = 22 * DEG

/** Where the sundog's prismatic inner edge starts per channel, degrees from sundogAngle: rich red inside, cyan-white outside (#470). */
export const SUNDOG_EDGE: RGB = [-0.65, 0, 0.72]
/** Prismatic colour weights for sundogs: blazing warm ruby-amber inner edge fading into a luminous icy tail (#470). */
export const SUNDOG_TINT: RGB = [1.32, 1.0, 0.86]

/**
 * CPU mirror of the ice sundog (parhelion) intensity toward `(azAngle, levelAngle)` in radians,
 * matching `sunOpticsNodes.ts` for automated visibility & prismatic-order unit tests.
 */
export function sundogPatch(azAngle: number, dogAngle: number, levelAngle: number, channel: 0 | 1 | 2): number {
  const offDeg = (finite(azAngle, 0) - finite(dogAngle, HALO_RADIUS)) / DEG - SUNDOG_EDGE[channel]
  const head = smooth(-0.75, 0.18, offDeg) * Math.exp(-Math.max(0, offDeg) * 0.52)
  const tail = smooth(-0.3, 0.9, offDeg) * Math.exp(-Math.max(0, offDeg) * 0.22) * 0.42
  const vert = Math.exp(-(levelAngle * levelAngle) / (0.036 * 0.036))
  return (head + tail) * vert * SUNDOG_TINT[channel]
}
export function haloRing(angle: number, channel: 0 | 1 | 2): number {
  const deg = (finite(angle, 0) - HALO_RADIUS) / DEG - HALO_EDGE[channel]
  const rise = smooth(-0.45, 0.1, deg)
  return rise * Math.exp(-Math.max(0, deg) * 0.55) * HALO_TINT[channel]
}
