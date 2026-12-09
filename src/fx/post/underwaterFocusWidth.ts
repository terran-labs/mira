/**
 * The murk focus's width (post.underwaterFocusWidth, issue 501) as a uniform, read once a frame:
 * the slider is live, and the post graph needs no field of its own for it.
 *
 * The blur's shape, in source pixels, for each setting (tools: the kernel model in the issue 501
 * report, a 5, 6, 5 three-tap filter over a box prefilter):
 *
 * - 0, the narrow blur that shipped before: at half resolution taps 2.4 px apart, a standard
 *   deviation of 2.2 px; at quarter resolution 4.8 px apart, 4.3 px.
 * - Above 0: a 4 by 4 pixel prefilter, then taps up to 5 px apart at half resolution (standard
 *   deviation 4.2 px) and 6 px at quarter resolution (5.2 px), with under 1% ripple.
 */
import { renderGroup, uniform } from 'three/tsl'
import { postUnderwaterFocusWidth } from './params'

/** Widest tap spacing, in reduced texels, that leaves the kernel smooth over a `prefilter` texel box. */
export const focusSpacingLimit = (prefilterTexels: number): number => prefilterTexels + 0.5

/** Source pixels the wide blur's prefilter averages across, each way. */
export const FOCUS_WIDE_PREFILTER_PX = 4

/** post.underwaterFocusWidth in pixels of a 900 pixel tall picture; 0 is the narrow blur. */
export const focusWidthNode = uniform(0).setGroup(renderGroup).onRenderUpdate(() => Math.max(0, Number(postUnderwaterFocusWidth.value) || 0))
