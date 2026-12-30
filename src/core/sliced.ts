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
/** Covered work can yield 'task' to run several short slices between paints. */
export type SliceStep = void | undefined | PromiseLike<unknown> | 'task'

// Leave about one 60 Hz refresh for the next frame within a 50 ms animation interval.
const frameBudgetMs = 33

export function nextTask(): Promise<void> {
  const { scheduler } = globalThis as { scheduler?: { yield?(): Promise<void> } }
  return scheduler?.yield?.() ?? new Promise<void>(resolve => setTimeout(resolve, 0))
}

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
export async function runSliced(job: Iterator<SliceStep, unknown>, budgetMs: number | (() => number) = 6, atOnce = false): Promise<void> {
  const allowed = (): number => {
    const ms = typeof budgetMs === 'function' ? budgetMs() : budgetMs
    return Number.isFinite(ms) && ms > 0 ? ms : 6
  }
  let budget = allowed()
  await (atOnce ? undefined : nextFrame())
  let start = performance.now()
  let lastFrame = start
  for (;;) {
    const step = job.next()
    if (step.done) return
    if (step.value && typeof (step.value as PromiseLike<unknown>).then === 'function') {
      // Waiting costs no frame time: start a fresh budget when it is over.
      try { await step.value } catch { /* The job reads the outcome itself. */ }
      budget = allowed()
      start = performance.now()
    }
    const now = performance.now()
    if (now - start < budget) continue
    if (step.value === 'task' && now - lastFrame < frameBudgetMs) {
      await nextTask()
      start = performance.now()
    } else {
      await nextFrame()
      budget = allowed()
      start = performance.now()
      lastFrame = start
    }
  }
}

/** Let the page take a turn: a frame that is due is drawn first. A nested timer would wait at least 4 ms each time. */
const nextTurn = (): Promise<void> => new Promise(resolve => {
  const { port1, port2 } = new MessageChannel()
  port1.onmessage = () => { port1.close(); resolve() }
  port2.postMessage(0)
})

let turnStart = -Infinity, hurried = 0, moving = false, usedFrame = -Infinity

/** How much of one frame `breathe` takes while something moves on screen, and how old a frame may be to give any. */
const besideMs = 4, fullFrameMs = 8

/**
 * Whether something moves on screen that must stay smooth, as the dive to a planet does (#866). Until told otherwise,
 * work that breathes then takes at most 4 ms of a frame, and nothing of a frame that others have used for 8 ms already.
 */
export function workBesideMotion(on: boolean): void { moving = on }

/** Wait for a frame with room to spare which nobody has taken a piece of yet. Ends at once when nothing moves any more. */
async function frameWithRoom(): Promise<void> {
  while (moving && !hurried) {
    await nextFrame()
    // Nobody sees a hidden page, and its frames do not count on.
    if (typeof document !== 'undefined' && document.hidden) return
    const began = typeof document === 'undefined' ? performance.now() : Number(document.timeline?.currentTime ?? performance.now())
    // Behind everything this frame does itself, its drawing included.
    await nextTurn()
    if (usedFrame === began || performance.now() - began > fullFrameMs) continue
    usedFrame = began
    return
  }
}

/**
 * Give the page a turn if work has held it for `budgetMs` since it last had one. For work under a cover or behind
 * other waits, where waiting for the next animation frame would be idle time. See `workBesideMotion` for the rest.
 */
export async function breathe(budgetMs = 8): Promise<void> {
  if (hurried || performance.now() - turnStart < (moving ? Math.min(budgetMs, besideMs) : budgetMs)) return
  await (moving ? frameWithRoom() : nextTurn())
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

/** What `made` is, or what it comes to when it is a job: for whoever is handed either. */
export function* finished<T>(made: T | Generator<SliceStep, T>): Generator<SliceStep, T> {
  return typeof (made as Partial<Generator> | undefined)?.next === 'function' ? yield* made as Generator<SliceStep, T> : made as T
}

interface QueuedLateJob {
  job: LateJob
  priority: boolean
  budgetMs: number
  canRun?: () => boolean
}

const queuedLateJobs: QueuedLateJob[] = []
let queuedPumpRunning = false

function pruneQueuedLateJobs(): void {
  for (let i = queuedLateJobs.length - 1; i >= 0; i--) {
    if (queuedLateJobs[i].job.done) queuedLateJobs.splice(i, 1)
  }
}

async function pumpQueuedLateJobs(): Promise<void> {
  try {
    for (;;) {
      await nextFrame()
      pruneQueuedLateJobs()
      // Approaching residents go first, still one slice per frame and FIFO within each class.
      const next = queuedLateJobs.find(entry => entry.priority && (!entry.canRun || entry.canRun()))
        ?? queuedLateJobs.find(entry => !entry.priority && (!entry.canRun || entry.canRun()))
      if (!next) return
      const budget = Number.isFinite(next.budgetMs) && next.budgetMs > 0 ? next.budgetMs : 2
      // Keep the first draw free. A nearby resident can use the turns
      // between paints too. Waiting a whole slow frame after each short
      // slice could leave it unfinished when the player reached it.
      do {
        const start = performance.now()
        while (next.job.advanceOnce()) {
          if (performance.now() - start >= budget) break
        }
        if (next.job.done || !next.priority) break
        await nextTask()
      } while (next.priority && !next.job.done && (!next.canRun || next.canRun()))
      if (next.job.done) pruneQueuedLateJobs()
    }
  } catch (error) {
    console.error('A queued late job failed', error)
  } finally {
    queuedPumpRunning = false
    pruneQueuedLateJobs()
  }
}

/**
 * A job left for later, that whoever needs it first does (#1113): a covered entry while its shaders compile, a few
 * milliseconds a frame in play, or `now`, all at once. The others find it done.
 */
export class LateJob {
  private inPlay?: Promise<void>
  private waiters?: (() => void)[]
  constructor(private job: Iterator<SliceStep, void> | undefined) {}

  get done(): boolean { return !this.job }
  get queuedForPlay(): boolean { return !!this.waiters }

  private finish(): void {
    this.job = undefined
    const waiting = this.waiters
    if (!waiting) return
    this.waiters = undefined
    for (const resolve of waiting) resolve()
  }

  /** One piece. False once there is none left. A job that throws is given up, not tried again. */
  private step(): boolean {
    const job = this.job
    if (!job) return false
    let more = false
    try { more = !job.next().done } finally { if (!more) this.finish() }
    return more
  }

  /** Internal single-step hook for the sequential late-job queue. */
  advanceOnce(): boolean { return this.step() }

  /** What is left of it, inside another job. */
  *steps(): Generator<SliceStep, void> { while (this.step()) yield }

  now(): void { while (this.step()) { /* to the end */ } }

  /** For `System.warmCpuDuringBatch`: the page gets a turn whenever this has held it for `sliceMs`. */
  async covered(yieldFrame: (label: string) => Promise<void>, label: string, sliceMs = 8): Promise<void> {
    let start = performance.now()
    while (this.step()) {
      if (performance.now() - start < sliceMs) continue
      await yieldFrame(label)
      start = performance.now()
    }
  }

  /** For play that opened without it, after an entry that ran out of time. Asked every frame, begun once. */
  sliced(budgetMs = 2): Promise<void> {
    return this.inPlay ??= runSliced(this.steps(), budgetMs).catch(error => { console.error('A late job failed', error) })
  }

  /**
   * Like `sliced`, but runs queued jobs strictly one after another (never overlapping two deferred
   * builders on the same frame) and pauses cleanly whenever `canRun` returns false (#1512).
   */
  queued(budgetMs = 2, canRun?: () => boolean, priority = false): Promise<void> {
    if (this.done) return Promise.resolve()
    let entry = queuedLateJobs.find(item => item.job === this)
    if (entry) {
      entry.priority = priority
      entry.budgetMs = budgetMs
      entry.canRun = canRun
    } else {
      entry = { job: this, budgetMs, canRun, priority }
      queuedLateJobs.push(entry)
    }
    if (!queuedPumpRunning && (!canRun || canRun())) {
      queuedPumpRunning = true
      void pumpQueuedLateJobs()
    }
    return this.inPlay ??= new Promise<void>(resolve => {
      if (this.done) { resolve(); return }
      (this.waiters ??= []).push(resolve)
    })
  }

  /** It is no longer wanted. */
  drop(): void {
    const job = this.job
    this.finish()
    job?.return?.()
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
