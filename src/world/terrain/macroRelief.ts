/**
 * Rock that keeps its shape with distance, and highlights that do not sparkle (issue 431,
 * preview `terrain.macroNormalsAA`).
 *
 * Far relief. The ground's procedural relief is gone by 220 m and the cliffs' by 380 m: fine
 * grain is under a pixel by then and would only alias. But with it went everything, and a
 * mountain flank 400 m to 1,200 m away was shaded by its vertex normals alone, as smooth as
 * clay. The large shapes are still many pixels across at that range: strata 40 m from ledge to
 * ledge, crags a few tens of metres wide. Those are kept, built from the two slow noise fields
 * the ground's colour already computed, so nothing new is sampled.
 *
 * Specular anti-aliasing. Where the shading normal turns quickly from one pixel to the next, a
 * sharp highlight lands on one pixel and misses its neighbour, and glossy ground (Obsidian's
 * glass, ice, wet shore, snow, decking) glitters as the camera moves. Kaplanyan and Tokuyoshi's
 * filter widens the highlight by what one pixel spans of the normal, and no more: a smooth
 * mirror close up has almost no variance and stays a mirror. The water has used the same filter
 * since its low-sun rows (src/world/water/surface.ts).
 *
 * The formulas here are the shader's (material.ts buildNormal and buildRoughness), as plain
 * functions for tests.
 */

/** The far relief starts at MACRO_FROM metres, is whole by MACRO_FULL, starts to leave at MACRO_FADE and is gone by MACRO_TO. */
export const MACRO_FROM = 150, MACRO_FULL = 350, MACRO_FADE = 800, MACRO_TO = 1200
/** Radians of strata per metre of height (a ledge every 20 m), and how far the two slow fields bend the beds. */
export const STRATA_RATE = 0.16, STRATA_BIG = 4, STRATA_MID = 1.2
/** Metres of relief: ledges, crags a few tens of metres wide, and the buttresses behind them. */
export const STRATA_HEIGHT = 3, CRAG_HEIGHT = 1, BUTTRESS_HEIGHT = 3
/** The cliff relief setting scales the far relief as it does the near (material.ts). */
export const MACRO_GAIN = 2.4
/** Cycles per metre of each part, for fading it before it is finer than a pixel. */
export const STRATA_FREQUENCY = 0.1, CRAG_FREQUENCY = 0.09

const hermite = (x: number, lo: number, invSpan: number): number => {
  const u = Math.max(0, Math.min(1, (x - lo) * invSpan))
  return u * u * (3 - 2 * u)
}

/** How much of the far relief shows `distance` metres from the camera: 0 near (the close relief has it), 1 in the middle, 0 far. */
export function macroDistanceShare(distance: number): number {
  if (!Number.isFinite(distance)) return 0
  return hermite(distance, MACRO_FROM, 1 / (MACRO_FULL - MACRO_FROM)) * (1 - hermite(distance, MACRO_FADE, 1 / (MACRO_TO - MACRO_FADE)))
}

/** How much of a part shows where a pixel spans `footprint` metres of ground: gone before it is finer than a pixel. */
export function resolvedShare(footprint: number, frequency: number): number {
  return 1 - hermite(footprint * frequency, 0.25, 2)
}

/**
 * The far relief's height, metres, at world height `y` where the slow fields read `big` and
 * `mid`. Folded strata give ledges with creases between them, not a smooth wave.
 */
export function macroHeight(y: number, big: number, mid: number, strata = 1, crag = 1): number {
  return Math.abs(Math.sin(y * STRATA_RATE + big * STRATA_BIG + mid * STRATA_MID)) * STRATA_HEIGHT * strata + (mid * CRAG_HEIGHT + big * BUTTRESS_HEIGHT) * crag
}

/** The filter's gain on the summed squares of the normal's screen derivatives (twice a pixel-wide Gaussian's variance), and the most it adds to alpha squared. */
export const SPECULAR_AA_GAIN = 0.2, SPECULAR_AA_CAP = 0.12

/**
 * Roughness widened for a normal whose screen derivatives have squared lengths summing to
 * `variance`. Roughness is perceptual (alpha is its square), so the kernel is added to its
 * fourth power. `spark` (0 to 1) is the share of a pixel that is a deliberate glint, left sharp.
 * `on` false returns `roughness` itself.
 */
export function widenedRoughness(roughness: number, variance: number, spark = 0, on = true): number {
  if (!on) return roughness
  const v = Number.isFinite(variance) ? Math.max(0, variance) : 0
  const kernel = Math.min(v * SPECULAR_AA_GAIN, SPECULAR_AA_CAP) * (1 - Math.max(0, Math.min(1, spark)))
  const a = roughness * roughness
  return Math.min(1, Math.sqrt(Math.sqrt(a * a + kernel)))
}
