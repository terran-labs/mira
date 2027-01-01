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
 * opacity, and never let it choose whether a leaf's cutout texture is read. The pines did both
 * (#1158): the texture was read inside a per-pixel `select`, half the pixels that should have
 * stayed were lost, and a tree turned see-through part way through its change. With the mask
 * here, or the read outside the choice, none were lost. In the opacity the pattern is also taken
 * for an edge at every pixel by alphaToCoverage. At Minimal on desktop, with 4 samples, that alone
 * made a tree fern see-through halfway through its change (#1015).
 */
import { float } from 'three/tsl'
import type { Node } from 'three/webgpu'
import { ditherThreshold } from './ditherThreshold'

/** The value a steady, fully shown instance carries. */
export const LOD_FADE_SHOWN = 1

/**
 * Encode one instance's place in a fade for `lodDitherKeep`.
 * Arriving levels carry the progress itself, 0 to 1. Leaving levels carry -1 - progress,
 * so a leaving level at progress 0 (still whole) is told apart from an arriving one at 0.
 */
export function lodFadeValue(progress: number, leaving: boolean, edge = 1): number {
  // A handover can overlap the outer fade. Take the two shares from opposite
  // ends of the threshold range so they never overlap and sum to edge.
  return leaving ? -1 - (1 - (1 - progress) * edge) : progress * edge
}

/** Vertex equivalent of lodFadeValue for levels selected by distance in the shader. */
export function lodFadeNode(progress: Node<'float'>, far: Node<'bool'>, edge: Node<'float'>): Node<'float'> {
  return far.select(float(-2).add(progress.oneMinus().mul(edge)), progress.mul(edge)) as Node<'float'>
}

/** For `maskNode`: true where this fragment's level keeps the pixel, false where the other level has it. */
export function lodDitherKeep(fade: Node<'float'>): Node<'bool'> {
  const threshold = ditherThreshold()
  const arriving = threshold.lessThan(fade)
  const leaving = threshold.greaterThanEqual(fade.negate().sub(1))
  return fade.greaterThanEqual(0).select(arriving, leaving) as Node<'bool'>
}
