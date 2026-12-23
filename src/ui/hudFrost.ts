/**
 * Whether interface glass is frosted (#810). Live `backdrop-filter` blur over the moving 3D canvas
 * is re-sampled every frame: measured on a Pixel 11 Pro at Medium it cost 1.84 ms of GPU time. The
 * owner, 23 December 2026: "re in-play hud blur - sounds like we should disable it on all layers
 * below high". So while playing, below High (Minimal, Low, Medium) the glass keeps its dark
 * translucent body and drops the blur; High, Cinematic and Ultra keep it. The lobby keeps its frost
 * at every level the budget allows, since nothing moves behind it.
 *
 * Shell writes the result to `data-ui-frost`; the stylesheets already shed frost on "off".
 * Never turns frost on where the budget or the quality ladder has shed it.
 */
export const HUD_FROST_MIN_LEVEL = 3

export interface FrostInputs {
  /** The level's budget allows frost (LevelBudget.uiFrost). */
  budgetFrost: boolean
  /** The quality ladder's shedding step (ui/quality/ladder.ts): 2 and over sheds glass. */
  ladderStep: number
  /** The live quality level, 0 Minimal to 5 Ultra. */
  level: number
  /** In a world, driving (paused included: the scene is still drawn under the glass). */
  playing: boolean
}

export function uiFrostState({ budgetFrost, ladderStep, level, playing }: FrostInputs): 'on' | 'off' {
  if (!budgetFrost || ladderStep >= 2) return 'off'
  if (playing && level < HUD_FROST_MIN_LEVEL) return 'off'
  return 'on'
}
