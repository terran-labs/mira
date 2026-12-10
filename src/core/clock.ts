/**
 * The capture clock (?capture=1, tools/cinema.mjs, issue 535): while a capture runs, every clock
 * the picture depends on follows the capture's own timeline instead of wall time, so a frame that
 * takes two seconds to draw at 3840 x 2160 still shows the world one sixtieth of a second after
 * the frame before it, and two runs of the same scene draw the same frames.
 *
 * Why the globals and not each reader. The picture reads the time in far more places than a list
 * could keep up with: three's node frame (the `time` every animated shader uses) calls
 * performance.now() itself, and about a hundred of our own modules read performance.now() or
 * Date.now() for drift, pulses, glides and seeds (the day, the wind, the sea swell, the sea-level
 * glide, the post chain's sun burst and motion blur, the force field, the buggy's skin, the
 * materialize effect, the bio-glow wakes, the terrain clipmap, the room clock's local side, bot
 * banter seeds). So, only between beginCaptureClock and endCaptureClock, performance.now and
 * Date.now are replaced with the capture's timeline, and Math.random with a seeded generator, and
 * every reader follows without a change of its own. Outside a capture nothing here is installed
 * and nothing anywhere behaves differently.
 *
 * Real timers (setTimeout, setInterval, requestAnimationFrame) keep running on wall time: they
 * pace work, they do not set what is drawn. The one that touched the picture, the sea-level
 * glide's settle timer, checks the clock again when it fires (world/seaLevel.ts).
 */

/** The page's own clocks, kept before any capture replaces them. */
const realPerformanceNow = typeof performance !== 'undefined' ? performance.now.bind(performance) : () => Date.now()
/** Whether performance.now was the page's own property (a tool's virtual clock) or the prototype's. */
const performanceNowOwn = typeof performance !== 'undefined' && Object.prototype.hasOwnProperty.call(performance, 'now')
const performanceNowBefore = typeof performance !== 'undefined' ? performance.now : undefined
const realDateNow = Date.now
const realRandom = Math.random

interface CaptureState {
  /** performance.now() when the capture began: the capture's performance.now() starts here. */
  perfBase: number
  /** Unix milliseconds the capture's Date.now() starts at, chosen by the scene so runs agree. */
  epochMs: number
  /** Milliseconds of capture time so far. */
  elapsedMs: number
  /** mulberry32 state for Math.random. */
  seed: number
}

let state: CaptureState | null = null
const listeners = new Set<(capturing: boolean) => void>()

/** True while a capture is running. */
export function capturing(): boolean { return state !== null }

/** Milliseconds of capture time since beginCaptureClock; 0 when no capture runs. */
export function captureElapsedMs(): number { return state ? state.elapsedMs : 0 }

/**
 * Seconds on the capture's room clock (the same base as Date.now() / 1000 in a capture). The day,
 * the weather and the sea read room seconds; main.ts points them here for the length of a capture
 * so a room clock resync landing mid-shot cannot move them.
 */
export function captureRoomSeconds(): number { return state ? (state.epochMs + state.elapsedMs) / 1000 : realDateNow() / 1000 }

/** A string seed's 32-bit hash (FNV-1a), so a scene can name its seed in words. */
export function seedOf(seed: string | number): number {
  if (typeof seed === 'number' && Number.isFinite(seed)) return seed >>> 0
  let h = 0x811c9dc5
  const text = String(seed)
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193) }
  return h >>> 0
}

function seededRandom(this: void): number {
  const s = state!
  // mulberry32: small, fast and good enough for particles and bot choices.
  let t = (s.seed = (s.seed + 0x6d2b79f5) >>> 0)
  t = Math.imul(t ^ (t >>> 15), t | 1)
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

/**
 * Start the capture timeline. From here performance.now() continues from where it was and moves
 * only with advanceCaptureClock; Date.now() reads `epochMs` plus the capture time; Math.random is
 * seeded. Throws if a capture is already running.
 */
export function beginCaptureClock(options: { epochMs: number; seed: string | number }): void {
  if (state) throw new Error('A capture is already running')
  if (!Number.isFinite(options.epochMs)) throw new Error('The capture epoch must be a number of Unix milliseconds')
  state = { perfBase: realPerformanceNow(), epochMs: options.epochMs, elapsedMs: 0, seed: seedOf(options.seed) }
  performance.now = () => state ? state.perfBase + state.elapsedMs : realPerformanceNow()
  Date.now = () => state ? state.epochMs + state.elapsedMs : realDateNow()
  Math.random = () => state ? seededRandom() : realRandom()
  for (const fn of listeners) fn(true)
}

/** Move the capture timeline on by `ms` milliseconds (Game.stepFrame does this before a frame). */
export function advanceCaptureClock(ms: number): void {
  if (!state) throw new Error('No capture is running')
  if (!(ms >= 0) || !Number.isFinite(ms)) throw new Error(`Capture time moves forward only, not by ${ms} ms`)
  state.elapsedMs += ms
}

/**
 * End the capture: the page's own clocks and random come back. performance.now() jumps forward
 * to wall time, which the game treats as any long frame (its step is clamped).
 */
export function endCaptureClock(): void {
  if (!state) return
  state = null
  if (performanceNowOwn) performance.now = performanceNowBefore!
  else delete (performance as { now?: unknown }).now
  Date.now = realDateNow
  Math.random = realRandom
  for (const fn of listeners) fn(false)
}

/** Called with true when a capture begins and false when it ends. Returns the unsubscribe. */
export function onCaptureClock(fn: (capturing: boolean) => void): () => void {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}
