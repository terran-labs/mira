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

/** Run `job` a few milliseconds per frame. Resolves when it is done. */
export async function runSliced(job: Iterator<SliceStep>, budgetMs = 6): Promise<void> {
  const budget = Number.isFinite(budgetMs) && budgetMs > 0 ? budgetMs : 6
  await nextFrame()
  let start = performance.now()
  for (;;) {
    const step = job.next()
    if (step.done) return
    if (step.value && typeof (step.value as PromiseLike<unknown>).then === 'function') {
      // Waiting costs no frame time: start a fresh budget when it is over.
      try { await step.value } catch { /* The job reads the outcome itself. */ }
      start = performance.now()
    }
    if (performance.now() - start >= budget) { await nextFrame(); start = performance.now() }
  }
}

/** Let the page take a turn: a frame that is due is drawn first. A nested timer would wait at least 4 ms each time. */
const nextTurn = (): Promise<void> => new Promise(resolve => {
  const { port1, port2 } = new MessageChannel()
  port1.onmessage = () => { port1.close(); resolve() }
  port2.postMessage(0)
})

let turnStart = -Infinity, hurried = 0

/**
 * Give the page a turn if work has held it for `budgetMs` since it last had one. For work under a cover or behind
 * other waits, where waiting for the next animation frame would be idle time.
 */
export async function breathe(budgetMs = 8): Promise<void> {
  if (hurried || performance.now() - turnStart < budgetMs) return
  await nextTurn()
  turnStart = performance.now()
}

/**
 * Someone waits for `work` now: until it settles, nothing takes further turns (`breathe`). Should it never settle, as
 * when a download hangs for good, the pauses stay off and later work is done in one go. That is slower, never wrong.
 */
export function hurry(work: Promise<unknown>): void {
  hurried++
  const done = () => { hurried-- }
  work.then(done, done)
}

/** Run `job` to the end with a turn for the page between its pieces (`breathe`), and give back what it returns. */
export async function runBreathing<T>(job: Iterator<SliceStep, T>, budgetMs = 8): Promise<T> {
  for (;;) {
    await breathe(budgetMs)
    const step = job.next()
    if (step.done) return step.value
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
