/**
 * Long work spread across animation frames, so no single frame stalls.
 *
 * A job is an iterator. Each `next()` does one small piece and yields. Yielding a promise
 * means "wait for this" (a worker, an async compile) without spending frame time. The
 * runner takes pieces until the frame's budget is spent, then waits for the next frame.
 *
 * `drain` runs a job to the end at once, ignoring the promises it yields: the fallback when
 * something needs the result immediately.
 */
export type SliceStep = void | undefined | PromiseLike<unknown>

/** The next animation frame, or the next timer while the page is hidden. */
export const nextFrame = (): Promise<void> => new Promise(resolve => {
  // A hidden page gets no animation frames; carry on with timers there, including when the
  // tab becomes hidden while a frame callback is already queued.
  if (typeof requestAnimationFrame === 'undefined' || (typeof document !== 'undefined' && document.hidden)) {
    setTimeout(resolve, 0)
    return
  }
  let done = false
  let rafId = 0
  let timerId: ReturnType<typeof setTimeout> | undefined
  const finish = () => {
    if (done) return
    done = true
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility)
    resolve()
  }
  const onVisibility = () => {
    if (done || typeof document === 'undefined' || !document.hidden) return
    if (typeof cancelAnimationFrame !== 'undefined') cancelAnimationFrame(rafId)
    if (timerId === undefined) timerId = setTimeout(finish, 0)
  }
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility)
  rafId = requestAnimationFrame(finish)
})

/**
 * Run `job` a few milliseconds per frame. Resolves when it is done. A budget given as a function is
 * asked again for every frame, for a job that may take more of some frames than of others. `atOnce`
 * begins with what is left of the frame that asked, behind everything that frame has queued itself.
 */
export async function runSliced(job: Iterator<SliceStep>, budgetMs: number | (() => number) = 6, atOnce = false): Promise<void> {
  const allowed = (): number => {
    const ms = typeof budgetMs === 'function' ? budgetMs() : budgetMs
    return Number.isFinite(ms) && ms > 0 ? ms : 6
  }
  let budget = allowed()
  await (atOnce ? undefined : nextFrame())
  let start = performance.now()
  for (;;) {
    const step = job.next()
    if (step.done) return
    if (step.value && typeof (step.value as PromiseLike<unknown>).then === 'function') {
      // Waiting costs no frame time: start a fresh budget when it is over.
      try { await step.value } catch { /* The job reads the outcome itself. */ }
      budget = allowed()
      start = performance.now()
    }
    if (performance.now() - start >= budget) { await nextFrame(); budget = allowed(); start = performance.now() }
  }
}

/** Run `job` to the end now and give back what it returns. Promises it yields are not waited for. */
export function drain<T>(job: Iterator<SliceStep, T>): T {
  for (;;) {
    const step = job.next()
    if (step.done) return step.value
  }
}

/**
 * A job that puts things in the world as it goes. It keeps `made.drop` up to date with how to take
 * them back, and that runs when the job is closed early or throws.
 */
export function* orTakenBack<T>(build: (made: { drop: () => void }) => Generator<SliceStep, T>): Generator<SliceStep, T> {
  const made = { drop: () => {} }
  let whole = false
  try {
    const result = yield* build(made)
    whole = true
    return result
  } finally {
    if (!whole) made.drop()
  }
}
