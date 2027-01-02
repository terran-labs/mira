/**
 * Cliff geology for the ground (issue 448, preview `terrain.cliffGeology`).
 *
 * The owner set Desert's waterway arches beside the hillsides they stand in. The arches are
 * stone: uneven beds, each its own tone, dark partings between them, proud ledges that catch
 * the light (`stoneLook`, BenthicReef.ts). The cliff a metre away was one faint 21 m wave of
 * colour over smooth shading, like icing. Both are drawn from the same 3D world position with
 * no texture, so the difference was never the method, only how much geology was written.
 *
 * This is the same geology for the ground's rock, inside 320 m: discrete warped beds with a
 * hardness tone and a warm or cool cast each, partings, shade at a bed's foot, a proud
 * nose for the shading normal, pale dust on ledge tops and roughness that follows the tone.
 * The cliff blend exposes beds only where the soil gives way to rock.
 *
 * It costs no new noise: the beds are sines of the position and the two slow fields the colour
 * already computed, and the grain is the three close octaves the normal already computed and
 * used to throw away before colour and roughness.
 *
 * Past 150 m it fades out as the far relief (macroRelief.ts, issue 431) fades in, and every
 * part leaves before it is finer than a pixel.
 *
 * The formulas here are the shader's (material.ts), as plain functions for tests.
 */

/** Leave the soil intact until the final tenth of the blend to bare rock. */
export const BED_BARE = 0.9
/** Projected bed width as a fraction of distance, from invisible lip to full relief. */
export const LIP_FADE = [0.05, 0.09] as const
/** Round the lowest part of the lip, leaving the slope of the other 92% of the bed intact. */
export const LIP_ROUND = 0.28

const clamp01 = (x: number): number => (Number.isFinite(x) ? Math.max(0, Math.min(1, x)) : 0)
const hermite = (x: number, lo: number, invSpan: number): number => {
  const u = clamp01((x - lo) * invSpan)
  return u * u * (3 - 2 * u)
}

/** The geology is whole to GEOLOGY_FADE metres and gone by GEOLOGY_REACH, where the far relief has taken over. */
export const GEOLOGY_FADE = 150, GEOLOGY_REACH = 320
/** Bed warp: metres the beds' level wanders with x and z (two waves), and with the two slow noise fields. */
export const BED_WAVE = { kx: 0.021, ax: 0.9, kz: 0.017, az: 0.7, big: 1.6, mid: 0.35 } as const
/** How uneven the beds are: a second wave along the bed count itself, so thick beds lie next to thin ones. */
export const BED_UNEVEN = { k: 1.7, p: 0.6, a: 0.27 } as const
/** A bed's hardness and its cast are each a fixed function of its number. */
export const BED_HARD = { k: 2.39, p: 0.7 } as const, BED_CAST = { k: 1.3, p: 2.1 } as const
/** A bed's nose stands this share of the bed's thickness proud of its partings. */
export const NOSE_HEIGHT = 0.07
/** On glass, the share of a bed's thickness a pixel spans where a nose starts to round off, and where it is round (#898). */
export const NOSE_ROUND: readonly [number, number] = [0.003, 0.015]
/** Lowest slope at which the fault and wide band calculations run. */
export const BED_SLOPE_FROM = 0.05
/** The close grain's weight in colour and in roughness (issue 448: the normal's own three octaves, reused). */
export const GRAIN_ALBEDO = 0.26, GRAIN_ROUGHNESS = 0.24
/** Roughness never leaves this range on geology. */
export const ROUGHNESS_MIN = 0.55, ROUGHNESS_MAX = 0.95

/** A planet's rock. */
export interface GeologyStyle {
  /** A bed's thickness, metres. */
  bed: number
  /** How far a hard bed's tone stands from a soft one's: 0.4 is 20% either side. */
  tone: number
  /** How dark a parting is, 0 to 1 of the light it holds. */
  parting: number
  /** Warm (positive) or cool (negative) cast from bed to bed. */
  cast: number
  /** Pale dust on ledge tops. */
  silt: number
  /** Bed breakup (issue 898, bedBreakup.ts): the beds' dip in degrees, a fault's throw in metres, and how dark joints are, 0 to 1. */
  dip: number
  throw: number
  joints: number
  /** The share of a parting's length that may open, or 0 for rock without sediment, which breaks into blocks and has no beds; and a fault or rock block's size in metres. */
  seam: number
  block: number
}

/** By planet look (palettes.ts LOOK_NAMES): volcanic, desert, alpine, archipelago, ice, obsidian, badlands, moon, swamp, ares (Mars). */
export const GEOLOGY_STYLES: readonly GeologyStyle[] = [
  // Fire's pressure ridges and open fissures already split the glass.
  // A second displaced bed cut through the soil and glinted at cave lips.
  { bed: 1.8, tone: 0.14, parting: 0.18, cast: 0.02, silt: 0.05, dip: 4, throw: 0, joints: 0.4, seam: 1, block: 40 },
  { bed: 2.6, tone: 0.42, parting: 0.50, cast: 0.08, silt: 0.50, dip: 0.5, throw: 3, joints: 0.5, seam: 1, block: 40 }, // desert: warm sandstone, as its arches
  { bed: 1.4, tone: 0.34, parting: 0.70, cast: 0.03, silt: 0.25, dip: 6, throw: 4, joints: 0.7, seam: 1, block: 40 }, // alpine: fractured slate and granite
  // archipelago / Tropic (#2095): Kauai fluted volcanic basalt. Zero fault throw eliminates jagged
  // pitch-black tectonic cracks across exterior cliff and cave faces while preserving subtle flows.
  { bed: 2.6, tone: 0.24, parting: 0.22, cast: 0.03, silt: 0.08, dip: 3, throw: 0, joints: 0.16, seam: 1, block: 40 }, // archipelago: Kauai volcanic basalt
  { bed: 3.2, tone: 0.30, parting: 0.65, cast: -0.04, silt: 0.10, dip: 3, throw: 6, joints: 0.8, seam: 1, block: 40 }, // ice: cool bedded slate (#1441)
  { bed: 2.0, tone: 0.20, parting: 0.60, cast: 0.01, silt: 0.05, dip: 4, throw: 4, joints: 0.7, seam: 1, block: 40 }, // obsidian: dark glassy ledges
  { bed: 3.0, tone: 0.50, parting: 0.45, cast: 0.10, silt: 0.45, dip: 1, throw: 3, joints: 0.4, seam: 1, block: 40 }, // badlands: banded canyon walls
  { bed: 4.0, tone: 0.18, parting: 0.30, cast: 0.00, silt: 0.60, dip: 3, throw: 2, joints: 0.8, seam: 0, block: 14 }, // moon: dusty regolith over basalt
  // On Mire moss covers even steep faces. Level beds cut stripes through it (#1684).
  { bed: 2.0, tone: 0.30, parting: 0.40, cast: 0.05, silt: 0.30, dip: 6, throw: 4, joints: 0.5, seam: 0, block: 40 }, // swamp
  { bed: 2.3, tone: 0.48, parting: 0.64, cast: 0.10, silt: 0.45, dip: 2, throw: 3, joints: 0.5, seam: 1, block: 40 }, // ares (Mars): Gale/Jezero layered sedimentary & fractured basalt
]
export const geologyStyle = (look: number): GeologyStyle => GEOLOGY_STYLES[Math.round(look)] ?? GEOLOGY_STYLES[1]

/** Where a point lies in the beds, counted in beds: the whole part is the bed's number, the fraction how far through it. */
export function bedCoord(x: number, y: number, z: number, big: number, mid: number, bedMetres: number): number {
  if (!Number.isFinite(x + y + z + big + mid)) return 0
  const safeBed = Number.isFinite(bedMetres) ? Math.max(0.1, bedMetres) : 1
  const b0 = (y + Math.sin(x * BED_WAVE.kx) * BED_WAVE.ax + Math.sin(z * BED_WAVE.kz) * BED_WAVE.az + big * BED_WAVE.big + mid * BED_WAVE.mid) / safeBed
  return b0 + Math.sin(b0 * BED_UNEVEN.k + BED_UNEVEN.p) * BED_UNEVEN.a
}
/** A bed's hardness, 0 soft to 1 hard, and its cast, -1 to 1. */
export const bedHardness = (bed: number): number => Math.sin(bed * BED_HARD.k + BED_HARD.p) * 0.5 + 0.5
export const bedCast = (bed: number): number => Math.sin(bed * BED_CAST.k + BED_CAST.p)

/** How much of the beds shows where one pixel spans `bedPixel` beds: all while a bed is four pixels thick, none once it is under two. */
export const bedsSeen = (bedPixel: number): number => 1 - hermite(bedPixel, 0.25, 1 / 0.35)
/** How much of the geology shows `distance` metres off: whole near, gone by GEOLOGY_REACH. */
export function geologyDistanceShare(distance: number): number {
  return Number.isFinite(distance) ? 1 - hermite(distance, GEOLOGY_FADE, 1 / (GEOLOGY_REACH - GEOLOGY_FADE)) : 0
}

/** A parting's band, 0 to 1, `edge` beds from the nearest bed boundary (0 on it, 0.5 mid-bed). Wider when a bed is few pixels thick, so it never aliases. */
export function partingBand(edge: number, bedPixel: number): number {
  const hi = Math.max(0.06, bedPixel * 2.5)
  const u = clamp01((edge - 0.012) / (hi - 0.012))
  return 1 - u * u * (3 - 2 * u)
}
/** Relative height of a whole bed. The flat tangent at each end prevents a step in lighting. */
export function bedNose(through: number, hardness: number, projectedWidth = 1): number {
  const x = clamp01(through) * 2 - 1
  const x2 = x * x
  const resolved = hermite(projectedWidth, LIP_FADE[0], 1 / (LIP_FADE[1] - LIP_FADE[0]))
  const rise = 1 - x2 * x2, lip = Math.min(rise, LIP_ROUND)
  return (rise - lip + lip * lip / (2 * LIP_ROUND)) * (clamp01(hardness) * 0.55 + 0.45) * resolved
}

/**
 * The light a point of rock keeps, as a multiple of the plain rock's: its bed's tone, less what
 * a parting and the bed's foot hold back. `seen` is how much of the beds shows (bedsSeen times
 * the distance share).
 */
export function geologyShade(hardness: number, edge: number, parting: number, style: GeologyStyle, seen: number): number {
  const s = clamp01(seen)
  const foot = 1 + (hermite(edge, 0, 1 / 0.3) * 0.24 + 0.76 - 1) * s
  return (1 + (clamp01(hardness) - 0.5) * style.tone * s) * (1 - clamp01(parting) * style.parting * s) * foot
}

/** Roughness of a point of rock: hard beds a little polished, partings and dust rough, patina glossier, grain breaking it up. */
export function geologyRoughness(hardness: number, parting: number, silt: number, patina: number, grain: number): number {
  const r = 0.86 - clamp01(hardness) * 0.14 - clamp01(patina) * 0.14 + clamp01(parting) * 0.1 + clamp01(silt) * 0.1 + grain * GRAIN_ROUGHNESS * 0.5
  return Math.max(ROUGHNESS_MIN, Math.min(ROUGHNESS_MAX, r))
}

/** Only the exposed end of the cliff blend shows the beds, even on a steep slope. */
export function bedExposure(cliff: number): number {
  return hermite(cliff, BED_BARE, 1 / (1 - BED_BARE))
}

/**
 * What the shader draws at a detail tier: 0 nothing, 1 the beds (tone, nose, shade at the foot),
 * 2 everything (partings, dust, grain in colour and roughness). The quality level sets the
 * tier (terrain.cliffGeologyDetail); the preview switch turns it all off.
 */
export function geologyTier(on: number, detail: number): 0 | 1 | 2 {
  if (!(on > 0)) return 0
  const d = Math.round(Number(detail) || 0)
  return d >= 2 ? 2 : d >= 1 ? 1 : 0
}
