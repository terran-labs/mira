/**
 * Work too long for one frame, written as a generator that can stop at each `yield` (#954): the weather map,
 * the fog map and what each gives the other. Run whole or a slice a frame, it is the same work in the same
 * order, so it gives the same bytes.
 */

import { capturing } from '../../core/clock'

/** Rows of a map worked between two chances to stop. */
export const SLICE_ROWS = 8

/** A stepped job, all at once. */
export function runSteps<T>(steps: Generator<void, T>): T {
  for (;;) { const r = steps.next(); if (r.done) return r.value }
}

/** Slices a call works at most, for a browser that rounds its timer so far that no time seems to pass. */
const MOST_SLICES = 24

/**
 * Work at a job until `budgetMs` have gone by in here, one slice at least. What it gives, or null while there
 * is more to do. On a capture's clock no time passes inside a frame: there a job is whole on the first call,
 * the same in every run.
 */
export function workFor<T>(steps: Generator<void, T>, budgetMs: number): { readonly value: T } | null {
  const from = performance.now(), most = capturing() ? Infinity : MOST_SLICES
  for (let i = 0; i < most; i++) {
    const r = steps.next()
    if (r.done) return { value: r.value }
    if (performance.now() - from >= budgetMs) break
  }
  return null
}
