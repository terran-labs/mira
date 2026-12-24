/** Work that can stop between small steps: each `yield` is a place the caller may leave it until the next frame. */
export type Steps<T> = Generator<undefined, T, undefined>

/** Run stepped work to its end now, for callers behind a cover. */
export function finishSteps<T>(steps: Generator<unknown, T, undefined>): T {
  for (;;) {
    const r = steps.next()
    if (r.done) return r.value
  }
}
