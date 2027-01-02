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

/** How much of the ground is glass at most: the soil under it shows through the rest, and its red is strong enough to see. */
export const KALRAITH_GLASS_COVER = 0.95

/** sRGB, from the cooling walls to the narrow pool at the bottom of a fracture. */
export const RIFT = { ember: 0xa52203, molten: 0xff6904, core: 0xffbd35 } as const

/** Palette colors for Kalraith's regional obsidian provinces (hex sRGB, matching #696 `palettes.ts`). */
export const KALRAITH_OBSIDIAN_COLORS = {
  groundDark: 0x252728,
  groundLight: 0x454a4c,
  rockDark: 0x171a1c,
  rockLight: 0x484e52,
  facetDeep: 0x101314,
  facetEdge: 0x777f82,
  seamGlow: RIFT.molten,
  /** Compacted dark crushed obsidian / slate-basalt gravel for roads crossing obsidian provinces (#690). */
  roadDark: 0x3b3449,
  roadLight: 0x564c68,
} as const

/** Below this height the flow province contributes nothing to the soil mask. */
export const FLOW_EXPOSURE_START = 12

/** Ash settles on low, gentle ground. Inside a flow province only the lowest shelves
 * retain it. The volcanic grid already includes lava banks and cone flanks (lava.ts).
 * Build the same expression with numbers for roots and TSL nodes for the terrain. */
export function soilClassifier<T>(
  ramp: (low: number, high: number, value: T) => T,
  mul: (a: T, b: T) => T,
  invert: (a: T) => T,
) {
  return (y: T, up: T, volcanic: T, flow: T): T => {
    const basin = invert(ramp(34, 62, y))
    const deposit = ramp(0.91, 0.985, up)
    const weathered = invert(ramp(0.16, 0.62, volcanic))
    const exposedFlow = mul(flow, ramp(FLOW_EXPOSURE_START, 21, y))
    return mul(mul(basin, deposit), mul(weathered, invert(exposedFlow)))
  }
}

export const volcanicSoilShare = soilClassifier<number>(smooth, (a, b) => a * b, a => 1 - a)
export const ROOT_SOIL = 0.94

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
/**
 * How upright ground stands (its normal's height) where bare glass counts as a sheared face, and where it lies open; and how
 * much of the sun's own highlight each keeps. An open slope throws a low sun straight at the driver and burned white from edge
 * to edge; the wall over a cave did the same at noon (#898). The sky's reflection stays: without it the slope is black.
 */
export const GLASS_OPEN: readonly [number, number] = [0.55, 0.8]
export const GLASS_FLASH = { sheared: 0.33, open: 0.07 } as const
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

export interface KalraithObsidianGeology {
  /** Coalesced obsidian regolith vein coverage (`0` = Martian soil, `1` = obsidian glass vein/lobe). */
  zone: number
  /** High-intensity fissure dike / vein spine weight (`0..1`), peaking along conduit cores and hubs. */
  spine: number
  /** Coalesced flow-lobe delta weight (`0..1`) where oblique primary lava conduits intersect. */
  junction: number
  /** Cooled flow-front margin weight (`0..1`), peaking along vein-to-soil contact shelves. */
  benchEdge: number
}

const KALRAITH_SCRATCH: KalraithObsidianGeology = { zone: 0, spine: 0, junction: 0, benchEdge: 0 }

/**
 * Multi-scale dendritic obsidian lava-flow vein network on Kalraith (`0..1`), built from exact
 * integer periodic harmonics over `size`:
 * - Two-stage strongly domain-warped periodic coordinates (`wu`, `wv`) so veins meander organically
 *   without straight lines or a single planet-wide stripe.
 * - Two oblique primary fissure conduits (`vA`, `vB`) that pinch into slender dikes and swell into
 *   coalesced obsidian regolith basins (`junction = vA * vB`) where lava flows merge.
 * - Secondary braided tributary veins (`trib`) branching off trunks into the Martian soil hills.
 * - Fine tapering fracture splays / cooled flow tongues (`splay`) strictly along vein margins.
 *
 * Exact periodic over `size` in both `x` and `z`; `zone` is mirrored bit-for-bit by GPU
 * `evalKalraithObsidian` in `src/world/terrain/material.ts` (#690).
 */
export function kalraithObsidianGeology(
  x: number,
  z: number,
  size: number,
  out: KalraithObsidianGeology = { zone: 0, spine: 0, junction: 0, benchEdge: 0 },
  // Residents use arithmetic waves so a close call cannot move a solid court.
  sine = Math.sin, cosine = Math.cos,
): KalraithObsidianGeology {
  if (!Number.isFinite(x + z + size) || !(size > 0)) {
    out.zone = 0
    out.spine = 0
    out.junction = 0
    out.benchEdge = 0
    return out
  }
  const inv = TWO_PI / size
  const u = x * inv
  const v = z * inv

  // Two-stage exact-periodic tectonic + sinuous meander warp.
  const u1 = u + 0.64 * sine(v + 0.6) + 0.36 * cosine(2 * u - v - 0.5)
  const v1 = v + 0.64 * cosine(u - 0.9) + 0.36 * sine(u + 2 * v + 0.7)
  const wu = u1 + 0.32 * sine(2 * v1 + u1 + 0.4) + 0.14 * cosine(3 * u1 - 2 * v1 - 1.2)
  const wv = v1 + 0.32 * cosine(2 * u1 - v1 - 0.9) + 0.14 * sine(2 * u1 + 3 * v1 + 0.6)

  // Two oblique primary lava-flow conduits with gentle along-flow swell.
  const rA = 1 - Math.abs(sine(wu + 2 * wv + 0.15))
  const rB = 1 - Math.abs(sine(2 * wu - wv - 0.65))
  const vA = rA * (0.84 + 0.16 * sine(2 * wu - wv + 0.4))
  const vB = rB * (0.84 + 0.16 * cosine(wu + 2 * wv - 0.7))
  const trunk = vA > vB ? vA : vB
  const junction = vA * vB

  // Secondary braided tributary veins branching off primary trunks.
  const rC = 1 - Math.abs(sine(3 * wu + 2 * wv + 0.85 + 0.52 * sine(2 * wu - 3 * wv)))
  const corridor = smooth(0.26, 0.72, trunk)
  const trib = smooth(0.68, 0.94, rC) * (0.28 + 0.72 * corridor)

  // Fine tapering flow tongues and cooled fracture splays along vein margins.
  const splay = 0.55 * sine(5 * wu - 4 * wv - 0.3) + 0.45 * cosine(4 * wu + 6 * wv + 1.1)

  const mainVein = trunk > trib * 0.90 ? trunk : trib * 0.90
  const raw = mainVein + 0.25 * junction + 0.085 * splay * smooth(0.32, 0.86, trunk)

  const zone = smooth(0.57, 0.75, raw)
  out.zone = zone
  out.spine = smooth(0.77, 0.97, raw)
  out.junction = smooth(0.40, 0.75, junction)
  out.benchEdge = zone * (1 - zone) * 4
  return out
}

/**
 * Regional obsidian-vs-Martian vein weight on Kalraith (`0` = Martian Volfana rocky soil,
 * `1` = coalesced black obsidian regolith veins and fractured volcanic glass).
 * Exact periodic function over `size` in both `x` and `z`.
 */
export function kalraithObsidianZone(x: number, z: number, size: number): number {
  return kalraithObsidianGeology(x, z, size, KALRAITH_SCRATCH).zone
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

/** The look of the old Obsidian world, kept for saves and links: obsidian country from edge to edge. */
export const LOOK_OBSIDIAN = 5

/**
 * Is this place obsidian country, `0` to `1` (#1093)? Obsidian is a region of the Fire world, so
 * anything that lives on black glass (an animal cast, a sound, an effect) keys on this and never
 * on a look number alone. On the Fire world it is the glass veins and plateaus
 * (`kalraithObsidianZone`); on a world saved or linked as the old Obsidian it is everywhere.
 * First callers: the animal and plant casts of #863 (branch `feat/863-cast`), for this function,
 * `badlandsCountry` and `LOOK_OBSIDIAN` alike.
 */
export function obsidianCountry(look: number, x: number, z: number, size: number, zone = kalraithObsidianZone): number {
  if (look === LOOK_OBSIDIAN) return 1
  return look === LOOK_KALRAITH ? zone(x, z, size) : 0
}

/**
 * Is this place the Badlands, `0` or `1` (#1093)? The Badlands are a region of Mars. Today their
 * ground (the four provinces of `badlandsProvinces`) exists only on worlds saved or linked with
 * the Badlands look; the Mars world's own ground (look 9) has no Badlands provinces yet. Key on
 * this, so the day Mars grows them one edit here brings every Badlands resident along.
 */
export function badlandsCountry(look: number): number {
  return look === LOOK_BADLANDS ? 1 : 0
}
