/**
 * Display-space grades applied after tone mapping. The look amount scales the
 * planet grade before the player's contrast, saturation and warmth adjustments.
 */
import { recipeIdForLook, type RecipeId } from '../../../shared/recipes'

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
  obsidian: { gain: [1.02, 0.98, 1.035], lift: [0.010, 0.004, 0.018], contrast: 0.23, saturation: 0.96 },
  badlands: { gain: [1.06, 0.985, 0.94], lift: [0.018, 0.007, 0.003], contrast: 0.19, saturation: 1.07 },
  moon: { gain: [1.01, 1.01, 1.01], lift: [0.012, 0.012, 0.012], contrast: 0.16, saturation: 0.95 },
  swamp: { gain: [0.975, 1.04, 0.965], lift: [0.004, 0.017, 0.009], contrast: 0.16, saturation: 1.08 },
  // Ares IV: warm and dusty, but with the blue channel left nearly whole so its blue sunsets stay blue.
  ares: { gain: [1.06, 1.0, 0.975], lift: [0.014, 0.008, 0.004], contrast: 0.3, saturation: 1.06 },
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
