/**
 * The numbers behind the cloud strata and their light (issue #327): which cloud types a planet
 * has and at what heights, the phase function, the depth shading and the colour the sun gives
 * a cloud as it sets. No renderer imports, so tests and tools can read it; the shader in
 * cloudStrata.ts builds the same formulas as nodes and takes the per-frame colours from here.
 */
import { weatherCapCloud } from '../../../shared/previewParams'
import { moonAmount, nightAmount, smoothstep, sunlightColor, type RGB, type SkyParams, type Vec3 } from '../../world/sky/skyMath'

/** What one planet's sky carries. Every amount is 0 for none. */
export interface CloudStrata {
  /** Share of the planet's cloud coverage the low deck takes. */
  cumulus: number
  /** 0 a flat stratus sheet, 1 heaped cumulus with rounded tops. */
  billow: number
  /** How far the tops spread into anvils. */
  anvil: number
  /** The mid layer: rippled rows of altocumulus, or lenses. */
  mid: number
  /** 0 rippled rows, 1 smooth lens-shaped bands. */
  lens: number
  /** The high veil of cirrus. */
  cirrus: number
  /** 0 clean vapour, 1 heavy volcanic ash or dust. */
  ash: number
  /** Sunlit top and rim cloud accent reflectance (linear RGB), coalesced from the biome's atmosphere (#677). */
  tint: RGB
  /** Shadowed base and belly cloud accent reflectance (linear RGB), richer and deeper than `tint` (#677). */
  shadowTint: RGB
}

/** The sky's numbers a frame, as the cloud strata's light needs them. Environment writes it. */
export interface CloudSky {
  /** The scattering parameters in force, for the sunlight a lifted layer sees. */
  params: SkyParams
  /** sun.intensity: what the sky model's unit sunlight is multiplied by. */
  intensity: number
  /** Linear sky radiance overhead and at the horizon under the sun. */
  zenith: RGB
  toward: RGB
  /** The planet's twilight tint, brightest channel 1. */
  twilight: RGB
  /** Diffuse sky radiance from the aurora, in the same linear units as zenith. */
  aurora: RGB
  /**
   * The night's own fill on a cloud top, already times the night's share: what lights the land at
   * night (Environment's hemisphere light, issue 334), so a cloud is not left darker than the
   * ground under it (issue 434). Absent reads as none.
   */
  nightFill?: RGB
  /**
   * Warm Earth-path chromatic tint for low-sun cloud lighting when sky.atmoSunPath > 0 (issue 649).
   * Absent on production default (0) and at high sun, leaving cloud colours unchanged.
   */
  sunPathTint?: RGB
  /** Daylight palette weight from the adopted Sierra V4 terrain and actual sun height. */
  glacialDaylight?: number
  /** Share of the fair Sierra sky carried by thin sheets instead of the low deck. */
  glacialSheets?: number
}

/** Overhead light incident on a cloud top, including the diffuse auroral tint. */
export function cloudZenith(sky: CloudSky, out: RGB): RGB {
  const fill = sky.nightFill
  out[0] = sky.zenith[0] + 0.6 * sky.aurora[0] + (fill ? fill[0] : 0)
  out[1] = sky.zenith[1] + 0.6 * sky.aurora[1] + (fill ? fill[1] : 0)
  out[2] = sky.zenith[2] + 0.6 * sky.aurora[2] + (fill ? fill[2] : 0)
  return out
}

/** Fraction of surface moonlight scattered by the cloud at full night, near or far. */
export function fullNightMoonShare(glow: number): number {
  return 0.38 * Math.max(0, Math.min(2, glow))
}

/**
 * The share of the sky's light a cloud takes at full night. The owner, 8 December 2026 (issue
 * 434): "Clouds at night are much, much too dark. They look weird and ominous." It was 0.1 to
 * 0.5, which with the night sky's own dimness left a cloud near black against moonlit land.
 */
export function nightAmbientShare(glow: number): number {
  // 0.35 with the dial at 0, 0.65 at its default of 1, and 0.95 at its most: always under the day's share.
  return 0.35 + 0.3 * Math.max(0, Math.min(2, glow))
}

/**
 * The flat cloud layer the sky draws where there is no volume (Minimal to Medium): how much more of
 * the moon it takes at night than it did, and the share of the night's fill a flat cloud shows.
 * Chosen so its night clouds sit with the volume's (issues 434 and 438).
 */
export const FLAT_CLOUD_MOON = 2, FLAT_CLOUD_FILL = 0.6

/** Cool blue-silver tint of indirect starlight illuminating clouds on the dark side of a planet (#614, #438). */
export const STARLIGHT_CLOUD_COLOR: readonly [number, number, number] = [0.66, 0.8, 1.0]
/** Gentle indirect starlight radiance on night clouds at ground night exposure (camDayShare = 0). */
export const STARLIGHT_GROUND_LEVEL = 0.024
/** Calibrated indirect starlight radiance on dark-side clouds seen from daylight terminator or high orbit (camDayShare = 1). */
export const STARLIGHT_ORBIT_LEVEL = 0.145
/** Camera altitudes (m) over which indirect starlight ramps from ground-night exposure to orbital dark-hemisphere visibility (#438). */
export const STARLIGHT_ORBIT_START_M = 450
export const STARLIGHT_ORBIT_FULL_M = 1400

/**
 * Effective starlight view share (0 at ground night, 1 when viewing the dark side from daylight
 * across the terminator OR from high orbit directly over the night hemisphere, #438).
 */
export function cloudStarlightViewShare(camNight: number, camAltitude: number): number {
  const n = Number.isFinite(camNight) ? Math.max(0, Math.min(1, camNight)) : 0
  const alt = Number.isFinite(camAltitude) ? camAltitude : 0
  const t = Math.max(0, Math.min(1, (alt - STARLIGHT_ORBIT_START_M) / (STARLIGHT_ORBIT_FULL_M - STARLIGHT_ORBIT_START_M)))
  const orbitShare = t * t * (3 - 2 * t)
  return Math.max(1 - n, orbitShare)
}

/**
 * Indirect starlight illumination on clouds on a planet's dark side (#614).
 * Strictly zero on sunlit clouds (`placeNight <= 0`) or when night clouds are turned off (`nightGlow <= 0`),
 * preserving midday look and #649 sunrise warmth untouched while lifting dark-side clouds into soft,
 * legible starlit volume from both the ground and orbit.
 */
export function cloudStarlightFill(
  placeNight: number,
  nightGlow: number,
  camDayShare = 0,
  out: RGB = [0, 0, 0],
): RGB {
  const n = Number.isFinite(placeNight) ? Math.max(0, Math.min(1, placeNight)) : 0
  const g = Number.isFinite(nightGlow) ? Math.max(0, Math.min(2, nightGlow)) : 0
  if (!(n > 0) || !(g > 0)) {
    out[0] = 0; out[1] = 0; out[2] = 0
    return out
  }
  const d = Number.isFinite(camDayShare) ? Math.max(0, Math.min(1, camDayShare)) : 0
  const level = (STARLIGHT_GROUND_LEVEL + (STARLIGHT_ORBIT_LEVEL - STARLIGHT_GROUND_LEVEL) * d) * n * g
  out[0] = STARLIGHT_CLOUD_COLOR[0] * level
  out[1] = STARLIGHT_CLOUD_COLOR[1] * level
  out[2] = STARLIGHT_CLOUD_COLOR[2] * level
  return out
}

/** Night clouds scatter a fraction of the sky and the surface's moonlight. The glow
 * dial controls moonlit detail. */
export function cloudNightScattering(sunY: number, glow: number, out = { ambient: 1, moon: 1, night: 0 }) {
  const night = nightAmount(sunY)
  const strength = Math.max(0, Math.min(2, glow))
  out.ambient = (1 - night) + night * nightAmbientShare(strength)
  out.moon = (1 - night) + night * fullNightMoonShare(strength)
  out.night = night
  return out
}

export const NO_CLOUDS: Readonly<CloudStrata> = Object.freeze({
  cumulus: 0, billow: 0, anvil: 0, mid: 0, lens: 0, cirrus: 0, ash: 0,
  tint: [1, 1, 1] as RGB, shadowTint: [1, 1, 1] as RGB,
})

/**
 * Per-biome cloud strata and coalesced atmospheric cloud palettes by `terrain.look`
 * (`shared/recipes.ts` `RECIPE_IDS`). Every atmospheric world pairs a sunlit top/rim accent
 * (`tint`) with a deeper, more saturated shadowed base/belly accent (`shadowTint`) derived from
 * its primary atmosphere so clouds never wash out into generic white puffs against alien skies (#677).
 */
export const CLOUD_STRATA: readonly Readonly<CloudStrata>[] = [
  // 0 volcanic: heavy sulfurous charcoal-soot bases with glowing amber-ochre sunlit rims.
  { cumulus: 0.9, billow: 0.75, anvil: 0.35, mid: 0.3, lens: 0.2, cirrus: 0.55, ash: 0.6, tint: [0.84, 0.44, 0.16], shadowTint: [0.22, 0.13, 0.11] },
  // 1 desert: warm sun-baked gold-sandstone and apricot-ochre accented clouds, wide high cirrus.
  { cumulus: 0.55, billow: 0.5, anvil: 0, mid: 0.15, lens: 0.7, cirrus: 1, ash: 0.12, tint: [0.98, 0.64, 0.28], shadowTint: [0.54, 0.28, 0.14] },
  // 2 alpine: crisp high-altitude slate-cobalt shadows with cool alabaster-peach sunlit peaks.
  { cumulus: 1, billow: 1, anvil: 0.1, mid: 0.55, lens: 0.85, cirrus: 0.8, ash: 0, tint: [0.96, 0.80, 0.68], shadowTint: [0.22, 0.38, 0.78] },
  // 3 archipelago: rich oceanic cerulean-indigo shadowed undersides with luminous warm pearl-peach/gold lit tops.
  { cumulus: 1, billow: 0.9, anvil: 0.15, mid: 0.35, lens: 0.25, cirrus: 0.9, ash: 0, tint: [1.0, 0.84, 0.66], shadowTint: [0.16, 0.52, 0.88] },
  // 4 ice moon: crisp glacial sapphire-cyan shaded decks with icy silver-cerulean rims.
  { cumulus: 0.8, billow: 0.35, anvil: 0, mid: 0.6, lens: 0.5, cirrus: 1, ash: 0, tint: [0.64, 0.88, 1.0], shadowTint: [0.16, 0.46, 0.92] },
  // 5 obsidian: deep smoked ember-ash bases with warm molten crimson-copper/amber sunlit rims.
  { cumulus: 0.9, billow: 0.6, anvil: 0.3, mid: 0.4, lens: 0.4, cirrus: 0.6, ash: 0.5, tint: [0.86, 0.38, 0.20], shadowTint: [0.22, 0.12, 0.16] },
  // 6 badlands: deep terracotta-sienna and copper-rose dramatic storm banks with anvil tops.
  { cumulus: 1, billow: 1, anvil: 1, mid: 0.25, lens: 0.6, cirrus: 0.5, ash: 0.18, tint: [0.94, 0.44, 0.28], shadowTint: [0.34, 0.13, 0.15] },
  // 7 moon: no air, no cloud.
  NO_CLOUDS,
  // 8 mire: Bioluminescent Spore-Veil: deep cavern emerald-teal shaded vapour bellies with luminous pale-jade rims (#1321).
  { cumulus: 1.0, billow: 0.12, anvil: 0.08, mid: 0.95, lens: 0.35, cirrus: 0.6, ash: 0.08, tint: [0.42, 0.98, 0.78], shadowTint: [0.025, 0.17, 0.18] },
  // 9 Mars (#485): ~0.6% Earth pressure. Zero puffy cumulus or mid decks; only delicate dusty salmon-terracotta high wisps.
  { cumulus: 0, billow: 0, anvil: 0, mid: 0, lens: 0, cirrus: 0.28, ash: 0.08, tint: [0.96, 0.52, 0.34], shadowTint: [0.48, 0.22, 0.16] },
]

export interface CloudPalette {
  /** Sunlit top/rim reflectance applied to direct sunlight and moonlight. */
  lit: RGB
  /** Shadowed base/belly reflectance applied to sky and underside ambient light. */
  shade: RGB
  /** Per-channel `shade / lit` ratio (clamped to [0.15, 2.5]) so volumetric shaders reuse `albedo` without extra uniforms. */
  shadeRatio: RGB
}

/**
 * Resolve the live two-tone biome cloud palette for `strata` at `night` share (0 day to 1 full night).
 * At night, deeply shadowed bases lift smoothly partway toward `lit` so night clouds keep their
 * biome accent without crushing into dark blots (#434, #677).
 */
export function cloudPalette(
  strata: Readonly<CloudStrata>,
  night = 0,
  out: CloudPalette = { lit: [1, 1, 1], shade: [1, 1, 1], shadeRatio: [1, 1, 1] },
  glacialDaylight = 0,
): CloudPalette {
  const n = Number.isFinite(night) ? Math.max(0, Math.min(1, night)) : 0
  const lift = 0.45 * n
  const lt = strata.tint
  const st = strata.shadowTint
  const day = Math.max(0, Math.min(1, glacialDaylight)) * (1 - n)
  for (let i = 0; i < 3; i++) {
    let l = Number.isFinite(lt[i]) ? Math.max(0, Math.min(1.5, lt[i])) : 1
    const sRaw = Number.isFinite(st[i]) ? Math.max(0, Math.min(1.5, st[i])) : l
    let s = sRaw + (l - sRaw) * lift
    if (day > 0) {
      l += (GLACIAL_CLOUD_LIT[i] - l) * day
      s += (GLACIAL_CLOUD_SHADE[i] - s) * day
    }
    out.lit[i] = l
    out.shade[i] = s
    const ratio = s / Math.max(l, 0.05)
    out.shadeRatio[i] = Math.max(0.15, Math.min(2.5, ratio))
  }
  return out
}

const GLACIAL_CLOUD_LIT = [0.98, 0.94, 0.88] as const
const GLACIAL_CLOUD_SHADE = [0.48, 0.57, 0.68] as const

/** Shared daylight fill for the dome and volume. Thin vapour takes the surrounding sky;
 * a thicker body scatters a soft cream light while keeping its original direct highlights. */
export const SIERRA_CLOUD_FILL = {
  bodyFrom: 0.05,
  bodyTo: 0.40,
  cirrusBodyFrom: 0.012,
  cirrusBodyTo: 0.20,
  midBodyFrom: 0.12,
  midBodyTo: 0.55,
  edgeShare: 0.94,
  bodyShare: 0.64,
  cream: [1.18, 1.12, 1.04] as const,
  sunlight: 0.10,
  midLayerShare: 0.45,
  sheetWhiteFrom: 0.015,
  sheetWhiteTo: 0.25,
  sheetWhiteScale: 1.32,
  sheetWhiteShare: 0.85,
}

/** Fair Sierra vapour separates the slow density envelope from its wind-stretched strands. */
export const SIERRA_FILAMENTS = {
  envelopeFrom: 0.32,
  envelopeTo: 0.78,
  centre: 0.52,
  fineBend: 0.19,
  veilWidth: 0.29,
  threadWidth: 0.085,
  midDepth: 0.70,
  cirrusDepth: 0.55,
}

/** Overcast or storm settings restore the normal deck. All consumers use the same fade. */
export function sierraCloudSheets(daylight: number, coverage: number, density: number, storminess: number): number {
  if (!(daylight > 0)) return 0
  const storm = Math.max(
    smoothstep(0.20, 0.48, coverage),
    smoothstep(0.22, 0.48, density),
    smoothstep(0.55, 0.84, storminess),
  )
  return daylight * (1 - storm)
}

/** A planet's strata. An airless world has none, whatever its look. */
export function strataFor(look: unknown, atmosphere: number): Readonly<CloudStrata> {
  if (!(atmosphere > 0)) return NO_CLOUDS
  return (typeof look === 'number' && Number.isInteger(look) ? CLOUD_STRATA[look] : undefined) ?? CLOUD_STRATA[2]
}

/** The low deck is this many times the layer thickness slider: heaped cloud is taller. */
export function deckThickness(thickness: number, strata: CloudStrata, billow = 1): number {
  return thickness * (0.7 + 0.6 * Math.max(0, Math.min(1.5, strata.billow * billow)))
}

/** Least clear air between one layer's top and the next, metres. */
export const STRATA_GAP = 40

/**
 * Heights of the mid and cirrus shells above the sea, kept in order above the low deck's top
 * whatever the sliders say: the shader composites the layers by that order.
 */
export function strataAltitudes(deckTop: number, midHeight: number, cirrusHeight: number, out = { mid: 0, cirrus: 0 }): { mid: number; cirrus: number } {
  out.mid = Math.max(midHeight, deckTop + STRATA_GAP)
  out.cirrus = Math.max(cirrusHeight, out.mid + STRATA_GAP * 2)
  return out
}

/**
 * How much higher the sun stands for a cloud than for the ground under it, as the sine of the
 * angle: a cloud still sees the sun after it has set below. Not the true dip of this small
 * planet's horizon (tens of degrees at these heights) but an Earth-like one, so the deck goes
 * rose a little after sunset and the cirrus keeps its gold longest.
 */
export const SUN_LIFT = { low: 0.05, mid: 0.09, cirrus: 0.14 } as const

/** Henyey-Greenstein phase, normalised so an even scatter is 1 (times 4 pi). */
export function hg(cos: number, g: number): number {
  const g2 = g * g
  const d = Math.max(1e-4, 1 + g2 - 2 * g * cos)
  return (1 - g2) / (d * Math.sqrt(d))
}

/** The two lobes: a forward one, a soft backward one and its share. */
export const PHASE_FORWARD = 0.78, PHASE_BACK = -0.28, PHASE_BACK_SHARE = 0.3
/** The tight lobe that makes the silver lining, and the caps that keep both bounded. */
export const PHASE_SILVER = 0.94, PHASE_CAP = 9, SILVER_CAP = 60
const PF_1PG2 = 1 + PHASE_FORWARD * PHASE_FORWARD
const PF_1MG2 = 1 - PHASE_FORWARD * PHASE_FORWARD
const PF_2G = 2 * PHASE_FORWARD
const PB_1PG2 = 1 + PHASE_BACK * PHASE_BACK
const PB_1MG2 = 1 - PHASE_BACK * PHASE_BACK
const PB_2G = 2 * PHASE_BACK
const PS_1PG2 = 1 + PHASE_SILVER * PHASE_SILVER
const PS_1MG2 = 1 - PHASE_SILVER * PHASE_SILVER
const PS_2G = 2 * PHASE_SILVER
const PHASE_FWD_SHARE = 1 - PHASE_BACK_SHARE

/**
 * A cloud's phase toward the eye, for the cosine of the angle between the view and the light
 * (1 looking at the sun). Dual-lobe Henyey-Greenstein, even scatter = 1.
 */
export function cloudPhase(cos: number): number {
  const df = Math.max(1e-4, PF_1PG2 - PF_2G * cos)
  const db = Math.max(1e-4, PB_1PG2 - PB_2G * cos)
  return Math.min(PHASE_CAP, (PF_1MG2 / (df * Math.sqrt(df))) * PHASE_FWD_SHARE + (PB_1MG2 / (db * Math.sqrt(db))) * PHASE_BACK_SHARE)
}
/** The silver lining's own narrow lobe, within about fifteen degrees of the sun. */
export function silverPhase(cos: number): number {
  const ds = Math.max(1e-4, PS_1PG2 - PS_2G * cos)
  return Math.min(SILVER_CAP, PS_1MG2 / (ds * Math.sqrt(ds)))
}

/** Share of light that reaches depth `tau` after many scatterings carry it further than Beer's law. */
export const DEEP_SHARE = 0.4, DEEP_REACH = 0.25
/**
 * Light left at optical depth `tau` toward the sun for the light scattered many times (the
 * backward lobe and the even floor; the forward lobe takes Beer's law alone), with the
 * sugar-powder term: thin, sunward
 * edges scatter little back and stay darker, cores lit through their depth glow. `powder`
 * 0 to 1 is how much of that to take (the shader fades it out looking toward the sun, where
 * the silver lining belongs).
 */
export function beerPowder(tau: number, local: number, powder: number): number {
  const t = Math.max(0, tau)
  const beer = t > 0 ? Math.max(Math.exp(-t), DEEP_SHARE * Math.exp(-t * DEEP_REACH)) : 1
  const p = Math.max(0, Math.min(1, powder))
  if (p <= 0) return beer
  const depth = t + Math.max(0, local)
  const sugar = depth > 0 ? 1 - Math.exp(-2 * depth) : 0
  return beer * (1 + (sugar * 1.7 - 1) * p)
}

/**
 * Light scattered many times, as octaves (issue #384; Wrenninge's approximation, as used in Oz
 * and Microsoft Flight Simulator). Each octave stands for light that has scattered more often
 * than the one before: it reaches MS_ATTENUATION times as deep, carries MS_CONTRIBUTION times
 * the energy, and has lost direction, its phase lobes MS_ECCENTRICITY times as narrow. The first
 * octave is single scattering; the later ones are what keeps a thick cloud from going flat grey.
 */
export const MS_OCTAVES = 3, MS_ATTENUATION = 0.5, MS_CONTRIBUTION = 0.5, MS_ECCENTRICITY = 0.5

/** The dual-lobe phase with both lobes' eccentricity scaled by `spread` (1 is cloudPhase). */
export function octavePhase(cos: number, spread: number): number {
  return Math.min(PHASE_CAP, hg(cos, PHASE_FORWARD * spread) * (1 - PHASE_BACK_SHARE) + hg(cos, PHASE_BACK * spread) * PHASE_BACK_SHARE)
}

/** What each octave after the first is multiplied by, for `amount` 0 (single scattering only) to 2. */
export function octaveShare(amount: number): number {
  return MS_CONTRIBUTION * Math.max(0, Math.min(2, amount))
}

/**
 * Sunlight a point in cloud sends toward the eye per unit of sunlight, at optical depth `tau`
 * toward the sun: the sum of the octaves. `amount` scales the octaves after the first.
 * Never more than the phase cap times the octaves' shares summed, and never rises with depth.
 */
export function multiScatter(cos: number, tau: number, amount = 1): number {
  const t = Math.max(0, tau), share = octaveShare(amount)
  let sum = 0, reach = 1, energy = 1, spread = 1
  for (let i = 0; i < MS_OCTAVES; i++) {
    sum += energy * octavePhase(cos, spread) * Math.exp(-t * reach)
    reach *= MS_ATTENUATION; energy *= share; spread *= MS_ECCENTRICITY
  }
  return sum
}

/**
 * Look 2's cover, shared by the deck (cloudStrata.ts) and its shadows on the ground
 * (src/world/weather/cloudShadow.ts), so a shadow lies under the cloud that throws it.
 *
 * ATLAS_CELLS_PER_TILE: lattice cells (about 120 m each) one tile of the shape noise spans; its
 * largest heads are a quarter of that. A whole number of tiles fits the world, so the deck wraps.
 * COVER_FILL: share of the deck's volume that is cloud at full cover, low in the deck. The shape
 * noise is spread evenly (cloudAtlas.ts), so the threshold a sample must clear is one less that.
 * COVER_MOST: most cover a place takes; above it the deck closes into one mass with no heads.
 * LIFT_COVER: cover the weather map adds where the land lifts the air, times liftShare.
 */
export const ATLAS_CELLS_PER_TILE = 4, COVER_FILL = 0.75, COVER_MOST = 0.8, LIFT_COVER = 0.3

/** Whole tiles of the shape noise across a world of `cells` lattice cells. */
export function atlasTiles(cells: number): number {
  return Math.max(1, Math.round(cells / ATLAS_CELLS_PER_TILE))
}

/** Planet cover at which its high ground begins to gather a cap (weather.capCloud), and at which the cap is whole. */
const CAP_PLANET = [0.02, 0.12] as const

/**
 * How far the land's lift makes cloud on this planet: what LIFT_COVER is multiplied by, wherever that is drawn or
 * answered for. The planet's own cover, so that a fair world's peaks stay nearly bare. With `weather.capCloud` over 0 a cap of
 * that much cover instead where that is more, as far as the planet's cloud is low cloud (`cover`, the low deck's, over
 * `planetCover`).
 */
export function liftShare(planetCover: number, cover: number): number {
  const planet = Math.min(1, planetCover), cap = weatherCapCloud.value
  if (!(cap > 0 && planetCover > 0)) return planet
  return Math.max(planet, cap / LIFT_COVER * Math.min(1, cover / planetCover) * smoothstep(CAP_PLANET[0], CAP_PLANET[1], planetCover))
}

/**
 * The cover a place gains for its whole lift, with `amount` of the weather map drawn. Everything that draws cloud, or its shadow,
 * takes the number from here: one that works it out for itself loses the cap, and snow falls there out of clear air.
 */
export function liftScale(amount: number, planetCover: number, cover: number): number {
  return amount * LIFT_COVER * liftShare(planetCover, cover)
}

/**
 * Cover at a place, 0 to COVER_MOST: the deck's own cover shaped by the weather map's coverage
 * and lift there. `weather` 0 ignores the map (even cover everywhere).
 */
export function localCover(cover: number, planetCover: number, coverage: number, lift: number, weather = 1): number {
  const w = Math.max(0, Math.min(1, weather))
  const shaped = cover * (1 + (coverage * 1.8 + 0.1 - 1) * w) + liftScale(lift * w, planetCover, cover)
  return Math.max(0, Math.min(COVER_MOST, shaped))
}

/** The share of the shape noise a sample must clear to be cloud, low in the deck. */
export function coverNeed(local: number): number {
  return 1 - local * COVER_FILL
}

/** Top of a cloud of each kind, as a share of the deck: a sheet, fair-weather cumulus, a tower. */
export const KIND_TOP = { sheet: 0.32, cumulus: 0.66, tower: 1 } as const
/** How much of the deck a moist column adds to its top. */
export const MOIST_TOP = 0.18

/** Where a cloud of `kind` (0 sheet, 0.5 cumulus, 1 tower; the weather map's G) tops out, 0..1 of the deck. */
export function kindTop(kind: number, moisture = 0): number {
  const k = Math.max(0, Math.min(1, kind))
  const top = k < 0.5 ? KIND_TOP.sheet + (KIND_TOP.cumulus - KIND_TOP.sheet) * k * 2 : KIND_TOP.cumulus + (KIND_TOP.tower - KIND_TOP.cumulus) * (k * 2 - 1)
  return Math.min(1, top + MOIST_TOP * Math.max(0, Math.min(1, moisture)))
}

const INV_KIND_BASE = 1 / 0.08

/**
 * How much cloud a kind allows at height `h` in the deck (0 base, 1 top): a flat base, then a
 * body that thins to nothing at the kind's top. A sheet is a low slab; a tower fills the deck.
 */
export function kindProfile(h: number, kind: number, moisture = 0): number {
  if (!(h > 0 && h < 1)) return 0
  const top = kindTop(kind, moisture)
  if (h >= top) return 0
  const tb = h < 0.08 ? h * INV_KIND_BASE : 1
  const baseFade = tb * tb * (3 - 2 * tb)
  const w = h / top
  if (w <= 0.35) return baseFade
  const tt = (w - 0.35) * (1 / 0.65)
  return baseFade * (1 - tt * tt * (3 - 2 * tt))
}

/** The setting sun's colours on cloud, by the sine of its height as the cloud sees it. */
const TWILIGHT_RAMP: readonly (readonly [number, RGB])[] = [
  [-0.12, [0.36, 0.28, 0.54]], // deep violet
  [-0.07, [0.68, 0.44, 0.8]], // violet
  [-0.02, [1, 0.5, 0.52]], // rose
  [0.03, [1, 0.54, 0.36]], // coral
  [0.1, [1, 0.64, 0.32]], // peach and amber
  [0.2, [1, 0.8, 0.48]], // gold
  [0.34, [1, 1, 1]],
]

/**
 * What the low sun's light is multiplied by on a cloud: white by day, then gold, peach, coral,
 * rose and violet as the sun goes down. `strength` 0 leaves the light as the sky model gives it;
 * `planet` (the planet's own twilight tint, brightest channel 1) bends the ramp a third of the
 * way toward that world's colours, so a violet world's dusk stays its own.
 */
const _twilightInterp: RGB = [1, 1, 1]

export function twilightGrade(sunSine: number, strength: number, planet: RGB | null, out: RGB = [1, 1, 1]): RGB {
  const ramp = TWILIGHT_RAMP
  if (sunSine >= ramp[ramp.length - 1][0] || strength <= 0) {
    out[0] = 1; out[1] = 1; out[2] = 1
    return out
  }
  let c: RGB
  if (sunSine <= ramp[0][0]) c = ramp[0][1]
  else {
    let i = 1
    while (ramp[i][0] < sunSine) i++
    const [e0, a] = ramp[i - 1], [e1, b] = ramp[i]
    const t = (sunSine - e0) / (e1 - e0), s = t * t * (3 - 2 * t)
    _twilightInterp[0] = a[0] + (b[0] - a[0]) * s
    _twilightInterp[1] = a[1] + (b[1] - a[1]) * s
    _twilightInterp[2] = a[2] + (b[2] - a[2]) * s
    c = _twilightInterp
  }
  const k = Math.max(0, Math.min(2, strength))
  // How far from white the ramp is here: none by day, so a planet's tint cannot colour noon.
  const c0 = c[0], c1 = c[1], c2 = c[2]
  if (planet) {
    const off = 1 - Math.min(c0, c1, c2) / Math.max(c0, c1, c2)
    const mix = 0.33 * off
    const p0 = planet[0] < 0 ? 0 : planet[0] > 1 ? 1 : planet[0]
    const p1 = planet[1] < 0 ? 0 : planet[1] > 1 ? 1 : planet[1]
    const p2 = planet[2] < 0 ? 0 : planet[2] > 1 ? 1 : planet[2]
    out[0] = Math.max(0, 1 + (c0 + (p0 - c0) * mix - 1) * k)
    out[1] = Math.max(0, 1 + (c1 + (p1 - c1) * mix - 1) * k)
    out[2] = Math.max(0, 1 + (c2 + (p2 - c2) * mix - 1) * k)
  } else {
    out[0] = Math.max(0, 1 + (c0 - 1) * k)
    out[1] = Math.max(0, 1 + (c1 - 1) * k)
    out[2] = Math.max(0, 1 + (c2 - 1) * k)
  }
  return out
}

/** The sun's light dies, for a cloud, as its lifted height passes through this. */
export const SUN_GONE = -0.045
const INV_HANDOVER = 1 / 0.03
const INV_SUN_GONE_SPAN = 1 / -SUN_GONE

/**
 * Which light a layer takes: the sun while the layer still sees it, then the moon. The two
 * shares are never both above 0, and both are 0 where they hand over, so the direction the
 * shadows are marched in can change there without a jump in the picture.
 */
export function layerLightShares(sunY: number, lift: number, out = { sun: 0, moon: 0 }): { sun: number; moon: number } {
  const e = sunY + lift
  const ts = Math.max(0, Math.min(1, (e - SUN_GONE) * INV_HANDOVER))
  out.sun = ts * ts * (3 - 2 * ts)
  if (e < SUN_GONE) {
    const tm = Math.max(0, Math.min(1, (SUN_GONE - e) * INV_HANDOVER))
    out.moon = tm * tm * (3 - 2 * tm) * Math.min(1, moonAmount(sunY) * 4)
  } else {
    out.moon = 0
  }
  return out
}

const _lifted: Vec3 = [0, 0, 0], _grade: RGB = [1, 1, 1]

/** How much of the sky model's own sunlight colour a cloud's light keeps, under the twilight ramp. */
export const MODEL_HUE = 0.3

/** Share of the noon sun a cloud still gets with the sun on its horizon. */
export const LOW_SUN_LEVEL = 0.3

/**
 * The sunlight a cloud layer receives, linear, as a multiple of the noon sun. Its colour is the
 * sky model's own sunlight for a sun standing `lift` higher (skyMath.sunlightColor), graded by
 * twilightGrade. Its strength is the cloud's, not the ground's: the ground's sun fades through
 * the thick low air to almost nothing by sunset, while a cloud above that air is still well lit,
 * which is what sets it alight against a darkening sky. 0 once the layer has lost the sun.
 */
export function layerSunlight(sun: Vec3, lift: number, p: SkyParams, strength: number, planet: RGB | null, out: RGB = [0, 0, 0]): RGB {
  const rawY = sun[1] + lift
  const y = rawY < -1 ? -1 : rawY > 1 ? 1 : rawY
  let level: number
  if (y >= 0) {
    const t = y < 0.5 ? y * 2 : 1
    level = LOW_SUN_LEVEL + (1 - LOW_SUN_LEVEL) * t * t * (3 - 2 * t)
  } else if (y > SUN_GONE) {
    const t = (y - SUN_GONE) * INV_SUN_GONE_SPAN
    level = LOW_SUN_LEVEL * t * t * (3 - 2 * t)
  } else {
    level = 0
  }
  if (!(level > 0)) {
    out[0] = 0; out[1] = 0; out[2] = 0
    return out
  }
  const flat = Math.sqrt(sun[0] * sun[0] + sun[2] * sun[2]), keep = Math.sqrt(Math.max(0, 1 - y * y))
  if (flat > 1e-6) {
    const s = keep / flat
    _lifted[0] = sun[0] * s
    _lifted[2] = sun[2] * s
  } else {
    _lifted[0] = keep
    _lifted[2] = 0
  }
  _lifted[1] = y
  sunlightColor(_lifted, p, out)
  twilightGrade(y, strength, planet, _grade)
  // Brightest channel 1: the model's colour, without its fade. The ramp carries most of the
  // colour; the model's own reddening is taken in part, or a low sun would be reddened twice.
  const o0 = out[0], o1 = out[1], o2 = out[2]
  const peak = Math.max(o0, o1, o2)
  if (peak > 1e-6) {
    const invPeak = 1 / peak
    const h0 = Number.isFinite(o0) ? Math.max(0, o0) * invPeak : 1
    const h1 = Number.isFinite(o1) ? Math.max(0, o1) * invPeak : 1
    const h2 = Number.isFinite(o2) ? Math.max(0, o2) * invPeak : 1
    out[0] = (1 + (h0 - 1) * MODEL_HUE) * _grade[0] * level
    out[1] = (1 + (h1 - 1) * MODEL_HUE) * _grade[1] * level
    out[2] = (1 + (h2 - 1) * MODEL_HUE) * _grade[2] * level
  } else {
    out[0] = _grade[0] * level
    out[1] = _grade[1] * level
    out[2] = _grade[2] * level
  }
  return out
}

/**
 * The owner's sunrise glow (post.cloudSunriseGlow, issue 646): the gain on a cloud's forward-scattered
 * sunlight for a sun at height `sunY` (the sine of its elevation). `glow` in full while the sun is within
 * about 5 degrees of the horizon or below it, 1 once it is above about 20 degrees, smooth between. 1 at
 * glow 1 whatever the sun.
 */
export function sunriseGlowGain(glow: number, sunY: number): number {
  if (!Number.isFinite(glow) || glow === 1) return 1
  const t = Math.min(1, Math.max(0, (sunY - 0.08) / (0.35 - 0.08)))
  const low = 1 - t * t * (3 - 2 * t)
  return 1 + (Math.max(0, glow) - 1) * low
}
