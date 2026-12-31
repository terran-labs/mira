/**
 * The capture clock (?capture=1, tools/cinema.mjs, issue 535): while a capture runs, every clock
 * the picture depends on follows the capture's own timeline instead of wall time, so a frame that
 * takes two seconds to draw at 3840 x 2160 still shows the world one sixtieth of a second after
 * the frame before it, and two runs of the same scene draw the same frames.
 *
 * What is swapped, and for whom:
 *
 * - performance.now, for the whole page while a capture runs: three's node frame (the `time`
 *   every animated shader uses) and about a hundred of our modules read it for drift, pulses,
 *   glides and frame times, too many to route one by one. It starts at a fixed instant
 *   (CAPTURE_PERF_BASE_MS), not wherever loading left it, so the game's frame arithmetic is the
 *   same in every run, and moves only with advanceCaptureClock.
 * - Math.random, only inside a stepped frame (enterCaptureStep to leaveCaptureStep): seeded at
 *   beginCaptureClock, so the frames draw the same particles and choices in every run. Work that
 *   runs on wall time between frames (terrain worker results, room messages, timers) keeps the
 *   page's own random, so it can neither shift the seeded sequence nor be handed a seeded number.
 * - Date.now is never swapped: saves, chat lines, reports and anything sent keep real dates. The
 *   few picture readers of the date (the day and the wind off line, the post chain's sun burst)
 *   read roomSeconds() instead, and the room clock (net/Clock.ts) reads captureRoomSeconds().
 *
 * Outside a capture nothing here is installed and nothing anywhere behaves differently. Real
 * timers (setTimeout, requestAnimationFrame) keep wall time: they pace work, they do not set what
 * is drawn. The sea-level glide's settle timer checks again when it fires (world/seaLevel.ts).
 */

/** The page's own clocks, kept before any capture replaces them. */
const realPerformanceNow = typeof performance !== 'undefined' ? performance.now.bind(performance) : () => Date.now()
/** Whether performance.now was the page's own property (a tool's virtual clock) or the prototype's. */
const performanceNowOwn = typeof performance !== 'undefined' && Object.prototype.hasOwnProperty.call(performance, 'now')
const performanceNowBefore = typeof performance !== 'undefined' ? performance.now : undefined
const realRandom = Math.random

/**
 * performance.now() at a capture's first frame: the same in every run, and later than any page
 * load and settle (about 2.8 hours). A page older than that starts at the next multiple, so the
 * clock never runs backwards.
 */
export const CAPTURE_PERF_BASE_MS = 10_000_000

interface CaptureState {
  /** performance.now() at the capture's first frame. */
  perfBase: number
  /** Unix milliseconds the capture's room clock starts at, chosen by the scene so runs agree. */
  epochMs: number
  /** Milliseconds of capture time so far. */
  elapsedMs: number
  /** mulberry32 state for Math.random inside stepped frames. */
  seed: number
  /** Nesting of enterCaptureStep: the seeded random is live while above zero. */
  inStep: number
}

let state: CaptureState | null = null
const listeners = new Set<(capturing: boolean) => void>()

/** Wall milliseconds (the page's own performance.now), for timing work even during a capture. */
export function realNow(): number { return realPerformanceNow() }

/** True while a capture is running. */
export function capturing(): boolean { return state !== null }

/** Milliseconds of capture time since beginCaptureClock; 0 when no capture runs. */
export function captureElapsedMs(): number { return state ? state.elapsedMs : 0 }

/**
 * Unix seconds for the picture's readers of the date and the room clock: exactly Date.now() / 1000
 * whenever no capture runs, the scene's epoch plus capture time during one.
 */
export function roomSeconds(): number { return state ? (state.epochMs + state.elapsedMs) / 1000 : Date.now() / 1000 }
/** The room clock's name for roomSeconds (net/Clock.ts). */
export const captureRoomSeconds = roomSeconds

/** A string seed's 32-bit hash (FNV-1a), so a scene can name its seed in words. */
export function seedOf(seed: string | number): number {
  if (typeof seed === 'number' && Number.isFinite(seed)) return seed >>> 0
  let h = 0x811c9dc5
  const text = String(seed)
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193) }
  return h >>> 0
}

function captureRandom(this: void): number {
  const s = state
  if (!s || s.inStep <= 0) return realRandom()
  // mulberry32: small, fast and good enough for particles and bot choices.
  let t = (s.seed = (s.seed + 0x6d2b79f5) >>> 0)
  t = Math.imul(t ^ (t >>> 15), t | 1)
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

/**
 * Start the capture timeline: performance.now() jumps to CAPTURE_PERF_BASE_MS (or the next
 * multiple of it) and moves only with advanceCaptureClock; the seeded random starts here.
 * Throws if a capture is already running.
 */
export function beginCaptureClock(options: { epochMs: number; seed: string | number }): void {
  if (state) throw new Error('A capture is already running')
  if (!Number.isFinite(options.epochMs)) throw new Error('The capture epoch must be a number of Unix milliseconds')
  const now = realPerformanceNow()
  const perfBase = now < CAPTURE_PERF_BASE_MS ? CAPTURE_PERF_BASE_MS : Math.ceil(now / CAPTURE_PERF_BASE_MS) * CAPTURE_PERF_BASE_MS
  state = { perfBase, epochMs: options.epochMs, elapsedMs: 0, seed: seedOf(options.seed), inStep: 0 }
  performance.now = () => state ? state.perfBase + state.elapsedMs : realPerformanceNow()
  Math.random = captureRandom
  for (const fn of listeners) fn(true)
}

/** Move the capture timeline on by `ms` milliseconds (Game.stepFrame does this before a frame). */
export function advanceCaptureClock(ms: number): void {
  if (!state) throw new Error('No capture is running')
  if (!(ms >= 0) || !Number.isFinite(ms)) throw new Error(`Capture time moves forward only, not by ${ms} ms`)
  state.elapsedMs += ms
}

/** A stepped frame begins: Math.random is the seeded stream until leaveCaptureStep. */
export function enterCaptureStep(): void { if (state) state.inStep++ }
/** A stepped frame ends: Math.random is the page's own again. */
export function leaveCaptureStep(): void { if (state && state.inStep > 0) state.inStep-- }

/**
 * End the capture: the page's own performance.now and Math.random come back, the clock jumps to
 * wall time (the game treats that as any long frame; its step is clamped). Safe to call twice.
 */
export function endCaptureClock(): void {
  if (!state) return
  state = null
  if (performanceNowOwn) performance.now = performanceNowBefore!
  else delete (performance as { now?: unknown }).now
  Math.random = realRandom
  for (const fn of listeners) fn(false)
}

/** Called with true when a capture begins and false when it ends. Returns the unsubscribe. */
export function onCaptureClock(fn: (capturing: boolean) => void): () => void {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}

// ---------------------------------------------------------------------------------------
// Paused world-clock freeze (#1694): keeps shared world clocks (day, weather, sea waves)
// invariant across paused redraws and paused camera-tool framing without disturbing live
// room clocks, networking, or PausedHeartbeat outside drawWorldCapture.
// ---------------------------------------------------------------------------------------

interface RegisteredWorldClock {
  read: () => number
  hold: (at: number | null) => number | null
}

const worldClocks: RegisteredWorldClock[] = []

/** Register a shared world clock so Game.pause() can snapshot and freeze it during paused redraws. */
export function registerWorldClock(read: () => number, hold: (at: number | null) => number | null): void {
  worldClocks.push({ read, hold })
}

export type WorldClockSnapshot = ReadonlyArray<readonly [RegisteredWorldClock, number]>

/** Snapshot every registered world clock at the instant the game pauses. */
export function captureWorldClocks(): WorldClockSnapshot {
  const snap: Array<readonly [RegisteredWorldClock, number]> = []
  for (let i = 0; i < worldClocks.length; i++) {
    const entry = worldClocks[i]
    snap.push([entry, entry.read()])
  }
  return snap
}

/** Re-entrantly hold all snapshotted world clocks for the duration of a paused redraw. */
export function holdWorldClocks(snapshot: WorldClockSnapshot): () => void {
  const previous: Array<readonly [RegisteredWorldClock, number | null]> = []
  for (let i = 0; i < snapshot.length; i++) {
    const [entry, at] = snapshot[i]
    previous.push([entry, entry.hold(at)])
  }
  return () => {
    for (let i = previous.length - 1; i >= 0; i--) {
      const [entry, prev] = previous[i]
      entry.hold(prev)
    }
  }
}
