/**
 * Regional geological provinces for Kalraith (look 0, merged Volfana + Karaith) and Badlands
 * (look 6), shared between terrain sculpting (`generate.ts`), GPU shading (`material.ts`),
 * lobby planet globes (`planetMap.ts`), minimap baking (`mapColours.ts`), and wheel surface
 * classification (`surface.ts`).
 *
 * Pure math and color constants with zero renderer imports. Every field is built from exact
 * integer periodic harmonics over the world tile `size`, guaranteeing zero-seam toroidal wrap
 * continuity and identical CPU/GPU province boundaries (#690).
 */

export const LOOK_KALRAITH = 0
export const LOOK_BADLANDS = 6

const TWO_PI = Math.PI * 2

const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x)
const smooth = (lo: number, hi: number, x: number): number => {
  const t = clamp01((x - lo) / (hi - lo))
  return t * t * (3 - 2 * t)
}

/** Palette colors for Kalraith's regional obsidian provinces (hex sRGB, matching #696 `palettes.ts`). */
export const KALRAITH_OBSIDIAN_COLORS = {
  groundDark: 0x262133,
  groundLight: 0x453d56,
  rockDark: 0x1d1927,
  rockLight: 0x4d4460,
  facetDeep: 0x13101c,
  facetEdge: 0x5c5378,
  /** Compacted dark crushed obsidian / slate-basalt gravel for roads crossing obsidian provinces (#690). */
  roadDark: 0x3b3449,
  roadLight: 0x564c68,
  seamGlow: 0xff3278,
} as const

/** Compacted dark volcanic earth / ash tones for roads across Kalraith's Martian-rust soil provinces (#690). */
export const KALRAITH_SOIL_ROAD_COLORS = {
  roadDark: 0x5d2c1b,
  roadLight: 0x7a3d24,
} as const

/** Palette colors for Badlands' four geological provinces (hex sRGB, matching `palettes.ts`). */
export const BADLANDS_PROVINCE_COLORS = {
  alkaliFlat: 0xded2be,
  alkaliRim: 0xc2ab8d,
  alkaliRoad: 0xa89b84,
  basaltDark: 0x2b2524,
  basaltLight: 0x4b403a,
  basaltRoad: 0x3a3230,
  hoodooOchre: 0xdc9954,
  hoodooCream: 0xedd3a6,
  hoodooRose: 0xb27d77,
  hoodooRoad: 0x9b6844,
} as const

/** Surface roughness targets for Kalraith obsidian glass and Badlands regional geologies. */
export const KALRAITH_OBSIDIAN_GLOSS = 0.34
export const BADLANDS_ALKALI_ROUGHNESS = 0.68
export const BADLANDS_BASALT_ROUGHNESS = 0.60

/**
 * Stepped volcanic-glass cleavage profile for Kalraith obsidian massifs (`0..1` -> `0..1`):
 * keeps the lowest foot skirt smooth (`r < 0.14`) while carving mid and upper slopes into
 * five bold flat-topped obsidian flow benches with crisp sheared cleavage risers (#690).
 */
export function obsidianCleavageProfile(relief: number): number {
  const r = clamp01(relief)
  const steps = 5
  const steepness = 0.86
  const f = r * steps
  const i = Math.floor(f)
  const t = f - i
  const tread = (1 - steepness) * 0.35
  const terraced = (i + t * tread + smooth(1 - steepness, 1, t) * (1 - tread)) / steps
  const footBlend = smooth(0.08, 0.28, r)
  return r + (terraced - r) * footBlend
}

export interface BadlandsProvinces {
  /** Classic painted terracotta / oxblood clay mesas and canyons. */
  painted: number
  /** Pale gypsum / alkali salt flats and level dry playa washes. */
  alkali: number
  /** Dark weathered volcanic basalt caprock benches and dykes. */
  basalt: number
  /** Ribbed golden-ochre and cream/rose sandstone hoodoos and fluted canyon strata. */
  hoodoo: number
}

/**
 * Regional obsidian-vs-Martian province weight on Kalraith (`0` = Martian Volfana rocky soil,
 * `1` = glassy black Karaith obsidian spirefields and fractured volcanic glass).
 * Exact periodic function over `size` in both `x` and `z`.
 */
export function kalraithObsidianZone(x: number, z: number, size: number): number {
  if (!Number.isFinite(x + z + size) || !(size > 0)) return 0
  const inv = TWO_PI / size
  const u = x * inv
  const v = z * inv
  const wu = u + 0.55 * Math.sin(u + v + 0.7) + 0.3 * Math.cos(2 * v - 0.9)
  const wv = v + 0.55 * Math.cos(u - v + 1.3) + 0.3 * Math.sin(2 * u + 0.4)
  const raw = 0.5
    + 0.27 * Math.sin(wu + 0.4) * Math.cos(wv - 0.3)
    + 0.17 * Math.cos(2 * wu - wv + 1.1)
    + 0.12 * Math.sin(wu + 2 * wv - 0.6)
  return smooth(0.47, 0.67, raw)
}

/**
 * Four normalized regional geological province weights on Badlands, summing to `1` everywhere.
 * Exact periodic function over `size` in both `x` and `z`.
 */
export function badlandsProvinces(
  x: number,
  z: number,
  size: number,
  out: BadlandsProvinces = { painted: 1, alkali: 0, basalt: 0, hoodoo: 0 },
): BadlandsProvinces {
  if (!Number.isFinite(x + z + size) || !(size > 0)) {
    out.painted = 1
    out.alkali = 0
    out.basalt = 0
    out.hoodoo = 0
    return out
  }
  const inv = TWO_PI / size
  const u = x * inv
  const v = z * inv
  const wu = u + 0.48 * Math.sin(u - v + 0.5) + 0.25 * Math.cos(2 * u + v - 1.1)
  const wv = v + 0.48 * Math.cos(u + v - 0.8) + 0.25 * Math.sin(u - 2 * v + 0.6)
  const axisA = 0.5 + 0.3 * Math.sin(wu + 0.2) + 0.18 * Math.cos(wv - wu + 1.4) + 0.1 * Math.sin(2 * wu + wv)
  const axisB = 0.5 + 0.3 * Math.cos(wv - 0.6) + 0.18 * Math.sin(wu + wv - 0.9) + 0.1 * Math.cos(wu - 2 * wv + 0.5)

  const alkaliRaw = smooth(0.5, 0.72, axisA) * (1 - smooth(0.34, 0.58, axisB))
  const basaltRaw = smooth(0.5, 0.72, axisB) * (1 - smooth(0.34, 0.58, axisA))
  const hoodooRaw = smooth(0.48, 0.7, axisA) * smooth(0.48, 0.7, axisB)
  const paintedRaw = Math.max(0.06, 1 - alkaliRaw - basaltRaw - hoodooRaw)
  const invSum = 1 / (paintedRaw + alkaliRaw + basaltRaw + hoodooRaw)

  out.painted = paintedRaw * invSum
  out.alkali = alkaliRaw * invSum
  out.basalt = basaltRaw * invSum
  out.hoodoo = hoodooRaw * invSum
  return out
}
