/**
 * How the Sierra lake darkens with depth (#762, #1237), as plain numbers: the bed shader
 * (graniteRock.ts sierraLakeBed), the bed colour plants take at their feet (material.ts
 * groundBedColour) and the pondweed growing on it (SeabedLife.ts pondweedTint) all read this one
 * curve, so a plant two metres down is shaded like the stones beside it.
 *
 * Under clear water the bed's albedo steps down and turns greener from a few centimetres to 1.6 m
 * deep; the water's own absorption along the sight line does the rest (underwater.ts).
 */

/** Depth below the surface, metres, where the step begins and where it is complete. */
export const LAKE_DEEP_FROM = 0.08
export const LAKE_DEEP_TO = 1.6
/** What the bed keeps of each channel once the step is complete. */
export const LAKE_DEEP_SHADE: readonly [number, number, number] = [0.5, 0.6, 0.57]

/** The lake silt the bed is made of (sRGB hex): dark and light silt, the algae film, and the cobbles' mean. */
export const LAKE_SILT = { dark: 0x2e2f27, light: 0x3e3d33, algae: 0x29351f, mean: 0x393b34 } as const

function smooth(e0: number, e1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)))
  return t * t * (3 - 2 * t)
}

/** The share of each channel a surface `depth` metres under the lake keeps: 1 at the surface. */
export function lakeDeepShade(depth: number): [number, number, number] {
  const deep = smooth(LAKE_DEEP_FROM, LAKE_DEEP_TO, depth)
  return [1 + (LAKE_DEEP_SHADE[0] - 1) * deep, 1 + (LAKE_DEEP_SHADE[1] - 1) * deep, 1 + (LAKE_DEEP_SHADE[2] - 1) * deep]
}
