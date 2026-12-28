/**
 * Display-space grades applied after tone mapping. The look amount scales the
 * planet grade before the player's contrast, saturation and warmth adjustments.
 */
import { recipeIdForLook, type RecipeId } from '../../../shared/recipes'
import { marsForwardShare, marsSkyActive } from '../../world/sky/marsSky'
import { DUSK_FLOOR_FROM } from '../../world/sky/dimLight'

export type RGB = [number, number, number]

export interface Look {
  /** Multiplies highlights (white balance). */
  gain: RGB
  /** Added to shadows, falling off towards white. */
  lift: RGB
  /** S curve amount: 0 none. */
  contrast: number
  /** 1 unchanged. */
  saturation: number
}

export const LOOKS: Record<'volcanic' | 'desert' | 'alpine', Look> = {
  volcanic: { gain: [1.05, 0.99, 0.93], lift: [0.0, 0.008, 0.02], contrast: 0.22, saturation: 1.1 },
  desert: { gain: [1.05, 1.01, 0.9], lift: [0.022, 0.014, 0.0], contrast: 0.12, saturation: 0.92 },
  alpine: { gain: [0.97, 1.0, 1.04], lift: [0.0, 0.006, 0.018], contrast: 0.18, saturation: 1.04 },
}

/** Biome preview grades for the existing display-space colour controls. */
export const BIOME_LOOKS: Record<RecipeId, Look> = {
  volcanic: { gain: [1.035, 1.012, 0.89], lift: [0, 0.002, 0.009], contrast: 0.82, saturation: 1.29 },
  desert: { gain: [1.085, 1.06, 0.965], lift: [0.005, 0.006, 0.002], contrast: 0.55, saturation: 1.13 },
  alpine: { gain: [1.034, 1.053, 1.087], lift: [0, 0.003, 0.012], contrast: 0.66, saturation: 1.12 },
  archipelago: { gain: [0.96, 1.035, 1.025], lift: [0.0, 0.016, 0.018], contrast: 0.12, saturation: 1.09 },
  ice: { gain: [0.98, 1.015, 1.055], lift: [0.012, 0.022, 0.035], contrast: 0.13, saturation: 0.95 },
  obsidian: { gain: [1.05, 0.98, 0.94], lift: [0.006, 0.002, 0.005], contrast: 0.26, saturation: 1.08 },
  badlands: { gain: [1.06, 0.985, 0.94], lift: [0.018, 0.007, 0.003], contrast: 0.19, saturation: 1.07 },
  moon: { gain: [1.01, 1.01, 1.01], lift: [0.012, 0.012, 0.012], contrast: 0.16, saturation: 0.95 },
  swamp: { gain: [0.88, 1.03, 1.01], lift: [-0.014, 0.004, 0.005], contrast: 0.38, saturation: 1.24 },
  // Ares IV: dusty shadow warmth on the regolith with neutral-cool highlight gain and restrained
  // contrast so the Martian blue sunset halo stays vividly blue through tone mapping (#493).
  ares: { gain: [1.015, 1.0, 1.02], lift: [0.014, 0.008, 0.004], contrast: 0.16, saturation: 1.1 },
}

/**
 * Display-space cool highlight chroma preservation for Martian low-sun halos (#493).
 * ACES and AgX both compress bright cool-blue sky highlights toward neutral white; restoring
 * chromaticity from the pixel's own pre-tonemap linear HDR blue dominance keeps the cerulean
 * sunset halo vivid without shifting the white solar disc, butterscotch outer sky, or dark caves.
 */
export const BLUE_HALO_RESTORE = 0.78
export const BLUE_HALO_DOM_LO = 0.08
export const BLUE_HALO_DOM_HI = 0.48
export const BLUE_HALO_LUM_LO = 0.22
export const BLUE_HALO_LUM_HI = 0.72

/** Active strictly on Mars (look 9, sky.marsRealism on) as the sun sinks toward sunset/dawn; 0 elsewhere. */
export function blueHaloPreserveStrength(terrainLook: unknown, marsRealism: number, sunY: number): number {
  if (!marsSkyActive(Number(terrainLook ?? -1), marsRealism)) return 0
  return marsForwardShare(sunY, 0, 1)
}

const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x)
const smooth = (lo: number, hi: number, x: number): number => {
  const t = clamp01((x - lo) / (hi - lo))
  return t * t * (3 - 2 * t)
}

/** CPU mirror of the PostChain blue-halo highlight chroma restoration (#493). */
export function preserveBlueHaloCpu(display: RGB, hdr: RGB, strength: number): RGB {
  if (!(strength > 0.001)) return [display[0], display[1], display[2]]
  const hr = Math.max(0, Number.isFinite(hdr[0]) ? hdr[0] : 0)
  const hg = Math.max(0, Number.isFinite(hdr[1]) ? hdr[1] : 0)
  const hb = Math.max(0, Number.isFinite(hdr[2]) ? hdr[2] : 0)
  const hdrMax = Math.max(hr, hg, hb, 1e-4)
  const blueDom = clamp01((hb - hr) / hdrMax)
  const coolMask = smooth(BLUE_HALO_DOM_LO, BLUE_HALO_DOM_HI, blueDom)
  const dr = clamp01(display[0]), dg = clamp01(display[1]), db = clamp01(display[2])
  const lum = 0.2126 * dr + 0.7152 * dg + 0.0722 * db
  const shoulder = smooth(BLUE_HALO_LUM_LO, BLUE_HALO_LUM_HI, lum)
  const w = clamp01(strength) * coolMask * shoulder * BLUE_HALO_RESTORE
  if (!(w > 1e-5)) return [dr, dg, db]
  const invMax = 1 / hdrMax
  const hueR = Math.sqrt(clamp01(hr * invMax))
  const hueG = Math.sqrt(clamp01(hg * invMax))
  const hueB = Math.sqrt(clamp01(hb * invMax))
  const hueLum = Math.max(0.2126 * hueR + 0.7152 * hueG + 0.0722 * hueB, 1e-4)
  const scale = lum / hueLum
  return [
    dr + (clamp01(hueR * scale) - dr) * w,
    dg + (clamp01(hueG * scale) - dg) * w,
    db + (clamp01(hueB * scale) - db) * w,
  ]
}

/** Sun height (sine) from which post.shadowToe applies in full: 30 degrees. */
export const TOE_FULL = 0.5
/**
 * post.shadowToe as it applies now (#1080). It is gone where the dusk floor begins (dimLight.ts, about 20 degrees),
 * so dusk and the owner's night level (#715) stay as they are. It fades with the open sky at the camera, so deep
 * caves stay as they are too. Under a skylight it is on, and rock that daylight reaches there gets slightly darker:
 * the cave minimum added to it is sized through the eased curve (caves/skyAccessNodes.ts caveMinimumRadiance).
 */
export function shadowToeNow(setting: number, sunY: number, openSky = 1): number {
  if (!(setting > 0) || !Number.isFinite(sunY) || !Number.isFinite(openSky)) return 0
  return clamp01(setting) * smooth(DUSK_FLOOR_FROM, TOE_FULL, sunY) * clamp01(openSky)
}

/** terrain.kind: 0 volcanic, 1 desert, 2 alpine (src/world/planets.ts). */
export function lookForKind(kind: unknown): Look {
  return kind === 1 ? LOOKS.desert : kind === 2 ? LOOKS.alpine : LOOKS.volcanic
}

/** Worlds without a valid visual biome retain their terrain kind's original grade. */
export function lookForScene(kind: unknown, terrainLook: unknown, biomeLooks: number): Look {
  const recipe = biomeLooks > 0 ? recipeIdForLook(terrainLook) : null
  return recipe ? BIOME_LOOKS[recipe] : lookForKind(kind)
}

export interface Grade { gain: RGB; lift: RGB; contrast: number; saturation: number }

/**
 * The grade for this frame: the planet's look scaled by `amount`, then the sliders.
 * `warmth` -1 to 1 tilts the white balance from blue to amber.
 */
export function gradeFor(look: Look, amount: number, sliders: { contrast: number; saturation: number; warmth: number }, out?: Grade): Grade {
  const g = out ?? { gain: [1, 1, 1], lift: [0, 0, 0], contrast: 0, saturation: 1 }
  const w = sliders.warmth
  const lg = look.gain, ll = look.lift, gg = g.gain, gl = g.lift
  gg[0] = (1 + (lg[0] - 1) * amount) * (1 + 0.06 * w)
  gg[1] = (1 + (lg[1] - 1) * amount) * (1 + 0.01 * w)
  gg[2] = (1 + (lg[2] - 1) * amount) * (1 - 0.08 * w)
  gl[0] = ll[0] * amount
  gl[1] = ll[1] * amount
  gl[2] = ll[2] * amount
  g.contrast = look.contrast * amount + sliders.contrast
  g.saturation = (1 + (look.saturation - 1) * amount) * sliders.saturation
  return g
}
