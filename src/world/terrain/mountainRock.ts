/**
 * Where a vegetated mountain shows its rock (#1086).
 *
 * The terrain's rock mask (generate.ts `volcanic`) marks the mountain at the centre and the extra
 * peaks by distance from their middles, whatever the mountain is. Painted whole it suits a volcano,
 * a butte or a crater's peak. Tropic's "low green mesa" and Mire's "low reed plateau" it turned
 * into one flat tone of rock with grass growing out of it (the owner, 24 December 2026: "your
 * current high-altitude tropical terrain texture is a broken gray").
 *
 * A look whose mountain is less than wholly bare (palettes.ts `Mountain.bare`) keeps its soil up the
 * mountain and shows rock only as outcrops: where the mask, pushed about by the ground's two slow
 * noises, clears a threshold. Slopes clear it sooner, so rock comes through as ribs on the flanks
 * and patches on the tops, with soil pockets between, and never along a contour.
 *
 * Plain numbers and no renderer: the ground's shader (material.ts) and the ground cover
 * (groundcover.ts) work the same sum from the same constants, so nothing is planted on open rock.
 */

/** Weights of the ground's 83 m and 11 m noises in the outcrop sum. */
export const OUTCROP_BIG = 0.4, OUTCROP_MID = 0.22
/** How much a slope adds to the sum: nothing below `OUTCROP_SLOPE_FROM`, all of it from `OUTCROP_SLOPE_FULL` (1 - normal.y). */
export const OUTCROP_SLOPE = 0.12, OUTCROP_SLOPE_FROM = 0.03, OUTCROP_SLOPE_FULL = 0.2
/** The sum's span from soil to rock: the width of an outcrop's edge. */
export const OUTCROP_EDGE = 0.1
/** Open rock is this much rock on level ground and this much more on a slope; the rest is the soil it stands in. */
export const OUTCROP_ROCK = 0.85, OUTCROP_ROCK_SLOPE = 0.1
/** At or above this a mountain is wholly bare, and the mask is painted as it always was. */
export const BARE_WHOLE = 0.999

/** What the sum must clear, by how bare the look's mountain is: about `bare` of level ground at the mask's heart clears it. */
export function outcropThreshold(bare: number): number {
  return 1 + 0.3 * (0.5 - bare)
}

const smooth = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

/**
 * How much of a point is open rock, 0..1, on a look whose mountain is less than wholly bare.
 * `mask` is the rock mask there, `slope` is 1 - normal.y, `big` and `mid` the ground's noises at
 * 0.012 and 0.09 to the metre (snowCover.ts `shaderNoise3` gives the shader's own).
 */
export function openRock(mask: number, slope: number, bare: number, big: number, mid: number): number {
  if (!(mask > 0.0001)) return 0
  const sum = mask + big * OUTCROP_BIG + mid * OUTCROP_MID
    + OUTCROP_SLOPE * smooth(OUTCROP_SLOPE_FROM, OUTCROP_SLOPE_FULL, slope) - outcropThreshold(bare)
  return smooth(0, OUTCROP_EDGE, sum)
}
