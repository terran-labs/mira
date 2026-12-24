import { defineParam } from '../../shared/params'

/**
 * Whether interface glass is frosted (#810). Live blur over the moving 3D canvas is worked out again
 * every frame. The owner, 23 December 2026: "re in-play hud blur - sounds like we should disable it on
 * all layers below high". So while playing, below High the glass keeps its dark translucent body and
 * drops the blur; High and above keep it. The lobby keeps its frost at every level the budget allows,
 * since nothing moves behind it.
 *
 * The level decides through the `gfx.glassBlur` row of PRESET_TABLE (core/quality.ts). Two renderers
 * draw the glass and both read it: Shell writes `data-ui-frost`, on which the stylesheets shed their
 * `backdrop-filter`, and GlassPost (fx/post/GlassPost.ts), which draws the glass in the WebGPU frame on
 * Android and for Liquid, skips its two blur passes.
 */
export const glassBlur = defineParam<boolean>({
  id: 'gfx.glassBlur', label: 'Glass blur while playing', group: 'Graphics', scope: 'client', default: true,
})

export interface FrostInputs {
  /** The level's budget allows frost (LevelBudget.uiFrost). */
  budgetFrost: boolean
  /** The quality ladder's shedding step (ui/quality/ladder.ts): 2 and over sheds glass. */
  ladderStep: number
  /** The level's choice for play, gfx.glassBlur. */
  blurInPlay: boolean
  /** In a world, driving (paused included: the scene is still drawn under the glass). */
  playing: boolean
}

/** Never turns frost on where the budget or the quality ladder has shed it. */
export function uiFrostState({ budgetFrost, ladderStep, blurInPlay, playing }: FrostInputs): 'on' | 'off' {
  if (!budgetFrost || ladderStep >= 2) return 'off'
  if (playing && !blurInPlay) return 'off'
  return 'on'
}

/** How long the shader glass takes to gain or lose its blur when the level changes in play, ms. */
const FADE_MS = 240

/** The shader glass's share of blur, 0 to 1, eased so a change of level never pops. */
export class BlurFade {
  amount = 1
  private from = 1
  private target = 1
  private start = 0

  get fading(): boolean { return this.amount !== this.target }

  /** Take a state at once: entering or leaving a world, where nothing was on screen to fade from. */
  settle(on: boolean): void { this.amount = this.from = this.target = Number(on) }

  /** Advance to `now`; returns whether the amount changed. */
  step(on: boolean, now: number): boolean {
    const target = Number(on), before = this.amount
    if (target !== this.target) { this.from = before; this.target = target; this.start = now }
    const t = Math.min(1, Math.max(0, (now - this.start) / FADE_MS))
    this.amount = t < 1 ? this.from + (this.target - this.from) * t * t * (3 - 2 * t) : this.target
    return this.amount !== before
  }
}
