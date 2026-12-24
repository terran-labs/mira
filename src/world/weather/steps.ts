/**
 * Work too long for one frame, written as a generator that can stop at each `yield` (#954): the weather map,
 * the fog map and what each gives the other. Run whole or a slice a frame, it is the same work in the same
 * order, so it gives the same bytes.
 */

import { capturing } from '../../core/clock'

/** Rows of a map worked between two chances to stop. */
export const SLICE_ROWS = 2

/** A stepped job, all at once. */
export function runSteps<T>(steps: Generator<void, T>): T {
  for (;;) { const r = steps.next(); if (r.done) return r.value }
}

/** Slices a call works at most, for a browser that rounds its timer so far that no time seems to pass. */
const MOST_SLICES = 24

/**
 * Work done so far: slices in all, and what the longest of late took (ms). That fades by a fifth a slice, so
 * one pause of the machine inside a slice does not hold the work back for long.
 */
export interface Tally { slices: number; longest: number }

/**
 * Work at a job for at most `budgetMs`: a slice starts only if the longest of late would still fit. The first
 * always starts, or a slow device would never be done, so a call costs the budget or one slice, whichever is
 * more. What the job gives, or null while there is more to do. `most` slices at the very most.
 *
 * On a capture's clock no time passes inside a frame: there it goes on to `most`, or to the end of the job on
 * the first call, the same in every run.
 */
export function workFor<T>(steps: Generator<void, T>, budgetMs: number, tally: Tally = { slices: 0, longest: 0 }, most = Infinity): { readonly value: T } | null {
  const from = performance.now(), cap = capturing() ? most : Math.min(most, MOST_SLICES)
  let last = from
  for (let i = 0; i < cap; i++) {
    if (i > 0 && (last - from >= budgetMs || last - from + tally.longest > budgetMs)) break
    const r = steps.next(), now = performance.now()
    tally.slices++; tally.longest = Math.max(now - last, tally.longest * 0.8)
    if (r.done) return { value: r.value }
    last = now
  }
  return null
}
