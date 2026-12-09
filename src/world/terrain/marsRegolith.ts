/**
 * Photorealistic Mars surface math and constants (issue 486, preview `terrain.marsRealism`).
 *
 * Pure numbers and no renderer imports so the terrain shader (`material.ts`), wheel effects
 * (`treads.ts`, `effects/index.ts`), rock scatter (`marsRockLayout.ts`), and unit tests share
 * one exact source of truth.
 *
 * Applies strictly to Mars (`look === 9`, recipe `ares`). When `terrain.marsRealism` is 0 or on
 * any other planet look (`0..8`), none of these terms are active.
 */
import type { RGB, Tone } from '../../vehicles/effects/groundTone'

/** Mars palette look index (`PALETTES[9]` / `LOOK_NAMES[9] === 'ares'`). */
export const LOOK_MARS = 9

/** Prevalent Martian wind unit vector `(wx, wz)` driving transverse aeolian ripples and megaripples. */
export const MARS_WIND: readonly [number, number] = [0.8412, 0.5407]
/** Cross-wind unit vector orthogonal to `MARS_WIND` for ridge bifurcation and crest undulation. */
export const MARS_CROSS: readonly [number, number] = [-0.5407, 0.8412]

/** Ripple spatial frequencies (cycles per metre) and normal-height amplitudes (metres). */
export const MARS_MEGA_FREQ = 0.62 // ~1.6 m Transverse Aeolian Ridges (megaripples)
export const MARS_FINE_FREQ = 3.45 // ~0.29 m fine wind-sculpted dust ripples
export const MARS_MEGA_AMP = 0.085
export const MARS_FINE_AMP = 0.022
/** Maximum camera distance (m) for megaripples and fine dust ripples. */
export const MARS_MEGA_REACH = 125
export const MARS_FINE_REACH = 32
/** Slope (1 - normal.y) band over which aeolian ripples yield to bedrock outcrops. */
export const MARS_RIPPLE_SLOPE_LO = 0.08
export const MARS_RIPPLE_SLOPE_HI = 0.25

/** Surface roughness targets on Mars: dusty ochre regolith vs wind-sorted sand vs bare basalt. */
export const MARS_DUST_ROUGHNESS = 0.92
export const MARS_SAND_ROUGHNESS = 0.78
export const MARS_BASALT_ROUGHNESS = 0.58
export const MARS_ROUGHNESS_MIN = 0.54
export const MARS_ROUGHNESS_MAX = 0.96

/** Martian stratigraphic linear-ish palette accents (hex sRGB, matching `palettes.ts`). */
export const MARS_COLORS = {
  ochreCrest: 0xd8884d,
  hematiteTrough: 0x743620,
  basaltSand: 0x382824,
  sulfateVein: 0xdcb992,
  hematiteBed: 0x62291c,
  charcoalBasalt: 0x26201f,
  dustMantle: 0xc27642,
} as const

/** Calibrated Mars iron-oxide regolith wheel mark overrides (when `terrain.marsRealism > 0`). */
export interface MarsWheelOverrides {
  tread: Tone & { roll: number; slip: number; tread: number; width: number; life: number }
  dust: Tone & { amount: number; life: number; size: number; rise: number }
}

export const MARS_WHEEL: MarsWheelOverrides = {
  // Crushing bright dust crust exposes compacted dark-rust subsurface regolith with sharp lug prints.
  // Stays strictly lighter in slip darkening than swamp mud (`treads.test.ts` invariant).
  tread: { shade: 0.27, sat: 0.92, frost: 0, roll: 0.26, slip: 0.49, tread: 0.88, width: 1.08, life: 95 },
  // Fine iron-oxide dust billows higher and hangs longer in 0.38g thin air, catching low Martian sun.
  dust: { shade: 1.32, sat: 0.96, frost: 0, amount: 1.48, life: 1.85, size: 0.44, rise: 0.82 },
}

/** Subtle warm butterscotch shift applied to Martian dust clouds so sunlit plumes glow warm ochre. */
export const MARS_DUST_GLOW: readonly [number, number, number] = [1.1, 0.97, 0.82]

const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x)
const smooth = (lo: number, hi: number, x: number): number => {
  const t = clamp01((x - lo) / (hi - lo))
  return t * t * (3 - 2 * t)
}

/** True only on Mars (`look === 9`) with `terrain.marsRealism` enabled. */
export function marsRealismActive(look: number, setting: number): boolean {
  return Math.round(look) === LOOK_MARS && Number(setting) > 0.5
}

/**
 * Asymmetric sharp-crested aeolian wave in `[0, 1]`: gentle windward ramp, crisp crest, steeper
 * leeward slip-face. Smooth and infinitely differentiable so GPU derivatives stay finite.
 */
export function aeolianCrest(phase: number): number {
  if (!Number.isFinite(phase)) return 0.5
  // Second harmonic tilts the wave into a sharp windward/leeward profile without hard discontinuities.
  const skewed = Math.sin(phase + 0.38 * Math.sin(phase))
  const u = clamp01(skewed * 0.5 + 0.5)
  return Math.pow(u, 1.55)
}

/**
 * Distance anti-aliasing weight matching `material.ts` `resolved(freq)`: 1 when wave covers
 * several pixels, 0 once sub-pixel so distant plains never moire.
 */
export function marsWaveResolved(worldFootprint: number, frequency: number): number {
  if (!Number.isFinite(worldFootprint) || worldFootprint < 0) return 0
  return 1 - smooth(0.25, 0.75, worldFootprint * frequency)
}

/**
 * Pure CPU mirror of the Martian aeolian ripple normal-height perturbation (metres) at `(x, z)`
 * for a surface slope `slope` (`1 - normal.y`), camera distance `camDist`, pixel footprint
 * `worldFoot`, and slow terrain warp `warp` (`-1..1`).
 */
export function marsRippleHeight(
  x: number,
  z: number,
  slope: number,
  camDist: number,
  worldFoot: number,
  warp = 0,
): number {
  if (!Number.isFinite(x + z + slope + camDist + worldFoot + warp)) return 0
  const flatWeight = 1 - smooth(MARS_RIPPLE_SLOPE_LO, MARS_RIPPLE_SLOPE_HI, slope)
  if (flatWeight <= 0) return 0
  const along = x * MARS_WIND[0] + z * MARS_WIND[1]
  const across = x * MARS_CROSS[0] + z * MARS_CROSS[1]
  let h = 0
  if (camDist < MARS_MEGA_REACH) {
    const megaRes = marsWaveResolved(worldFoot, MARS_MEGA_FREQ)
    const megaFade = 1 - smooth(35, MARS_MEGA_REACH, camDist)
    const bifurcate = Math.sin(across * 0.17 + warp * 2.4) * 1.15
    const crest = aeolianCrest(along * (Math.PI * 2 * MARS_MEGA_FREQ) + warp * 5.2 + bifurcate)
    h += (crest - 0.5) * MARS_MEGA_AMP * megaRes * megaFade
  }
  if (camDist < MARS_FINE_REACH) {
    const fineRes = marsWaveResolved(worldFoot, MARS_FINE_FREQ)
    const fineFade = 1 - smooth(8, MARS_FINE_REACH, camDist)
    const fineAlong = along * 0.96 + across * 0.28
    const fineCrest = aeolianCrest(fineAlong * (Math.PI * 2 * MARS_FINE_FREQ) + warp * 2.1)
    h += (fineCrest - 0.5) * MARS_FINE_AMP * fineRes * fineFade
  }
  return h * flatWeight
}

/**
 * Calibrated Martian surface roughness from regolith dust share, basalt sand pocket share, and
 * exposed basaltic bedrock share. Always bounded within `[MARS_ROUGHNESS_MIN, MARS_ROUGHNESS_MAX]`.
 */
export function marsSurfaceRoughness(basaltExposure: number, sandPocket: number, dustMantle: number): number {
  if (!Number.isFinite(basaltExposure + sandPocket + dustMantle)) return MARS_DUST_ROUGHNESS
  const b = clamp01(basaltExposure)
  const s = clamp01(sandPocket)
  const d = clamp01(dustMantle)
  let r = MARS_DUST_ROUGHNESS + (MARS_SAND_ROUGHNESS - MARS_DUST_ROUGHNESS) * s
  r += (MARS_BASALT_ROUGHNESS - r) * b
  r += (MARS_DUST_ROUGHNESS - r) * d * 0.75
  return Math.max(MARS_ROUGHNESS_MIN, Math.min(MARS_ROUGHNESS_MAX, r))
}

/** Apply warm sunlit butterscotch iron-oxide shift to a linear RGB dust colour into `out`. */
export function applyMarsDustGlow(src: Readonly<RGB>, out: RGB): RGB {
  out[0] = Math.min(1, Math.max(0, src[0] * MARS_DUST_GLOW[0]))
  out[1] = Math.min(1, Math.max(0, src[1] * MARS_DUST_GLOW[1]))
  out[2] = Math.min(1, Math.max(0, src[2] * MARS_DUST_GLOW[2]))
  return out
}
