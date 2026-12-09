/**
 * Non-linear horizon-concentrated Sky-View LUT parameterization (Hillaire 2020, Section 5.3).
 *
 * Maps a unit view direction (azimuth phi, elevation elev) to a 192x108 HalfFloat RGBA LUT:
 *  - Horizontal axis u in [0, 1] wraps phi in [-pi, +pi] with RepeatWrapping (1.875 deg/texel).
 *  - Vertical axis v splits at v = 0.5 along the planet's solid horizon depression angle
 *    horizonElev = -acos(clamp(Rg / rc, 0, 1)).
 *  - Rows 54..107 store open-sky rays (elev >= horizonElev) with quadratic concentration toward
 *    the horizon (first texel step above horizon is ~0.03 deg).
 *  - Rows 0..53 store below-horizon ground rays (elev < horizonElev) with the same quadratic
 *    concentration toward the horizon.
 *  - Sampling clamps open-sky rays to [54.5/108, 107.5/108] and ground rays to [0.5/108, 53.5/108],
 *    so hardware bilinear filtering never blends across the ground/sky discontinuity at v = 0.5.
 *
 * Pure maths, zero renderer imports, mirrored verbatim in SkyViewLut.ts and AlienSkyMesh.ts.
 */

export const SKY_VIEW_LUT_WIDTH = 192
export const SKY_VIEW_LUT_HEIGHT = 108
export const SKY_VIEW_LUT_HALF = SKY_VIEW_LUT_HEIGHT / 2 // 54
/** First open-sky texel center (row 54). */
export const SKY_VIEW_LUT_ABOVE_MIN_V = (SKY_VIEW_LUT_HALF + 0.5) / SKY_VIEW_LUT_HEIGHT
/** Last ground-hit texel center (row 53). */
export const SKY_VIEW_LUT_BELOW_MAX_V = (SKY_VIEW_LUT_HALF - 0.5) / SKY_VIEW_LUT_HEIGHT
/** Span in v from row 54 center to row 107 center (53 texel steps). */
export const SKY_VIEW_LUT_HALF_SPAN_V = (SKY_VIEW_LUT_HALF - 1) / SKY_VIEW_LUT_HEIGHT
export const SKY_VIEW_LUT_INV_HALF_SPAN = SKY_VIEW_LUT_HEIGHT / (SKY_VIEW_LUT_HALF - 1)

const HALF_PI = Math.PI * 0.5
const TWO_PI = Math.PI * 2
const INV_TWO_PI = 1 / TWO_PI

export interface SkyViewHorizon {
  /** Planet limb elevation angle in [-pi/2, 0]. */
  horizonElev: number
  /** Elevation span from horizonElev to +pi/2 (> 0). */
  aboveSpan: number
  /** Elevation span from -pi/2 to horizonElev (> 0). */
  belowSpan: number
  invAboveSpan: number
  invBelowSpan: number
}

export function skyViewHorizonParams(rc: number, groundRadius: number, out?: SkyViewHorizon): SkyViewHorizon {
  const safeRc = Math.max(rc, 1e-4)
  const cosH = Math.max(0, Math.min(1, groundRadius / safeRc))
  const horizonElev = -Math.acos(cosH)
  const aboveSpan = Math.max(HALF_PI - horizonElev, 1e-4)
  const belowSpan = Math.max(horizonElev + HALF_PI, 1e-4)
  const target = out ?? { horizonElev: 0, aboveSpan: 1, belowSpan: 1, invAboveSpan: 1, invBelowSpan: 1 }
  target.horizonElev = horizonElev
  target.aboveSpan = aboveSpan
  target.belowSpan = belowSpan
  target.invAboveSpan = 1 / aboveSpan
  target.invBelowSpan = 1 / belowSpan
  return target
}

/** Encode a unit view direction and analytical ground-hit flag into non-linear LUT UV. */
export function encodeSkyViewUv(
  dx: number,
  dy: number,
  dz: number,
  isGround: boolean,
  h: SkyViewHorizon,
  out: [number, number] = [0, 0],
): [number, number] {
  const u = Math.atan2(dz, dx) * INV_TWO_PI + 0.5
  const elev = Math.asin(Math.max(-1, Math.min(1, dy)))
  const frac = isGround
    ? (h.horizonElev - elev) * h.invBelowSpan
    : (elev - h.horizonElev) * h.invAboveSpan
  const t = Math.sqrt(Math.max(0, Math.min(1, frac)))
  const v = isGround
    ? SKY_VIEW_LUT_BELOW_MAX_V - t * SKY_VIEW_LUT_HALF_SPAN_V
    : SKY_VIEW_LUT_ABOVE_MIN_V + t * SKY_VIEW_LUT_HALF_SPAN_V
  out[0] = u
  out[1] = v
  return out
}

/** Decode a LUT UV texel coordinate into a unit view direction (and whether it belongs to the ground half). */
export function decodeSkyViewUv(
  u: number,
  v: number,
  h: SkyViewHorizon,
  out: [number, number, number] = [0, 1, 0],
): { dir: [number, number, number]; isGround: boolean } {
  const phi = (u - 0.5) * TWO_PI
  const isGround = v < 0.5
  let elev: number
  if (isGround) {
    const t = Math.max(0, Math.min(1, (SKY_VIEW_LUT_BELOW_MAX_V - v) * SKY_VIEW_LUT_INV_HALF_SPAN))
    elev = Math.min(h.horizonElev - t * t * h.belowSpan, h.horizonElev - 1e-5)
  } else {
    const t = Math.max(0, Math.min(1, (v - SKY_VIEW_LUT_ABOVE_MIN_V) * SKY_VIEW_LUT_INV_HALF_SPAN))
    elev = Math.max(h.horizonElev + t * t * h.aboveSpan, h.horizonElev + 1e-5)
  }
  const cosE = Math.cos(elev)
  out[0] = cosE * Math.cos(phi)
  out[1] = Math.sin(elev)
  out[2] = cosE * Math.sin(phi)
  return { dir: out, isGround }
}
