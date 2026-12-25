/**
 * The shader half of a level of detail cross-fade (issue 1015; the CPU half is lodTransitions.ts).
 *
 * While an object changes level both levels are drawn, and each pixel is kept by exactly one
 * of them: the arriving level keeps the pixels whose screen threshold is under the fade's
 * progress, the leaving level keeps the rest. Nothing is blended, so both stay in the opaque
 * pass with depth written and no sorting.
 *
 * The threshold is the conifers' (coniferImpostor.ts): interleaved gradient noise fixed to the
 * pixel, not animated, so a level that is half way through is an even screen, not a twinkle.
 *
 * Give the answer to `material.maskNode`, which drops a pixel outright. Never write it into the
 * opacity (#1158): with `alphaToCoverage` on, three softens an edge wherever opacity changes
 * between neighbours. A scatter changes at every pixel, so the pixels that should stay were
 * thinned too, and a plant turned see-through half way through its fade on every multisampled
 * picture (a desktop at Low and Minimal).
 */
import type { Node } from 'three/webgpu'
import { ditherThreshold } from '../terrain/conifers/coniferImpostor'

/** The value a steady, fully shown instance carries. */
export const LOD_FADE_SHOWN = 1

/**
 * Encode one instance's place in a fade for `lodDitherKeep`.
 * Arriving levels carry the progress itself, 0 to 1. Leaving levels carry -1 - progress,
 * so a leaving level at progress 0 (still whole) is told apart from an arriving one at 0.
 */
export function lodFadeValue(progress: number, leaving: boolean): number {
  return leaving ? -1 - progress : progress
}

/** For `maskNode`: true where this fragment's level keeps the pixel, false where the other level has it. */
export function lodDitherKeep(fade: Node<'float'>): Node<'bool'> {
  const threshold = ditherThreshold()
  const arriving = threshold.lessThan(fade)
  const leaving = threshold.greaterThanEqual(fade.negate().sub(1))
  return fade.greaterThanEqual(0).select(arriving, leaving) as Node<'bool'>
}
