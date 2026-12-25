/**
 * Starting sound on the visitor's first gesture, anywhere on the page.
 *
 * Browsers will not run an AudioContext until the page has had a user activation: a key press
 * (not Escape), a mouse button going down, or a touch or pen lifting (`pointerup`, `touchend`;
 * a touch going down does not count, and Safari wants the context resumed inside the handler).
 * That rule is the platform's, not ours to remove. What is ours:
 *  - Listening from the moment this module is imported, during the loading view, before the
 *    game and its mix exist. The game's audio is built only after the world has loaded, and a
 *    tap before then used to be lost.
 *  - Listening on the window in the capture phase, so no panel, button or the galaxy's drag
 *    handling can stop the event before we hear it (several handlers stop propagation).
 *  - Creating the context inside the first gesture if there is none yet, and resuming it, so
 *    Safari counts it as started by the visitor.
 * The context is shared with GameAudio, which builds the mix on it.
 */
import { params } from '../../shared/params'
import { localStore } from '../core/safeStorage'
import { masterVolume, muted, sampleRate } from './params'
const GESTURES = ['pointerdown', 'pointerup', 'mousedown', 'touchend', 'keydown', 'click'] as const

/**
 * Fired on the window when sound starts, and whenever the context later stops or runs again,
 * so the "Tap to start sound" hint follows what is actually audible.
 */
export const SOUND_STARTED = 'mira:sound-started'
let started = false
const announce = () => { if (typeof window !== 'undefined') window.dispatchEvent(new Event(SOUND_STARTED)) }
/**
 * True while the game's sound is not playing and a tap or key press would start it: before the
 * first one, and after the browser stopped the clock (iOS after a call or a trip to another app)
 * until the next one. Not while the player has the game muted or its volume at zero: the game
 * stops the clock itself then, and no tap starts it (#981). The interface must never show sound
 * as on while the clock is stopped.
 */
export const soundWaiting = () => !muted.value && masterVolume.value > 0 && (!started || (shared !== undefined && shared.state !== 'running'))
/** Called by GameAudio once its mix is running. */
export function markSoundStarted(): void {
  if (started) return
  started = true
  announce()
}

/**
 * iPhone and iPad put a page's Web Audio in the "ambient" audio session by default, which the
 * ring/silent switch silences (WebKit bug 237322; Audio Session API, Safari on iOS 17 and later).
 * Declaring "playback" makes the game heard on silent, as a video or music page is, and pauses
 * other apps' music while it plays. `playing` false returns to the browser's own choice, so a
 * muted game never takes over the phone's audio. A no-op where the API is missing.
 */
export { declareAudioSession } from './audioSession'

let shared: AudioContext | undefined
/** performance.now() when the shared context was made: its state may change in its first moments. */
let sharedAt = 0
/** How long ago the page's AudioContext was made, in milliseconds (Infinity if it has not been). */
export const audioContextAge = (): number => shared ? performance.now() - sharedAt : Infinity
let gestured = false
let claimed = false
const listeners = new Set<() => void>()

/**
 * audio.sampleRate only takes effect when the context is made, so a choice has to survive the
 * reload the setting asks for. Kept in localStorage like the other per-device preferences
 * (glass tint, vehicle); choosing the default clears the entry. The default is not always 0
 * (32 kHz on Android Chromium), so 0, the device's rate, is kept too when it was chosen.
 */
const SAMPLE_RATE_KEY = 'mira.audioSampleRate'
// `typeof localStorage` invokes its getter and throws SecurityError when site data is blocked (safeStorage.ts).
const sampleRateStore = localStore()
if (sampleRateStore) {
  try {
    const raw = sampleRateStore.getItem(SAMPLE_RATE_KEY), saved = Number(raw)
    if (raw !== null && raw !== '' && (saved === 0 || saved >= 8000)) params.set(sampleRate.def.id, saved)
  } catch { /* Storage is optional. */ }
  params.onChange(id => {
    if (id !== sampleRate.def.id) return
    try {
      const value = sampleRate.value
      if (value === sampleRate.def.default || !(value === 0 || value >= 8000)) sampleRateStore.removeItem(SAMPLE_RATE_KEY)
      else sampleRateStore.setItem(SAMPLE_RATE_KEY, String(value))
    } catch { /* Storage is optional. */ }
  })
}

/** The page's AudioContext, made on first use. Undefined where Web Audio is unavailable. */
export function audioContext(): AudioContext | undefined {
  if (!shared && typeof AudioContext !== 'undefined') {
    // audio.sampleRate (params.ts): a lower rate makes the whole graph cheaper. A rate the
    // browser refuses falls back to the device's.
    const rate = sampleRate.value
    try { shared = rate >= 8000 ? new AudioContext({ sampleRate: rate }) : new AudioContext() } catch { try { shared = new AudioContext() } catch { /* no audio here */ } }
    if (shared) { sharedAt = performance.now(); shared.addEventListener('statechange', () => { if (started) announce() }) }
  }
  return shared
}
/** Close a context the browser refused to start, so the next gesture makes a fresh one inside itself. */
export function discardAudioContext(context: AudioContext): void {
  if (shared === context) shared = undefined
  void context.close().catch(() => {})
}
/** Whether the page has had a gesture that could start audio. */
export function hadGesture(): boolean {
  return gestured || Boolean((navigator as { userActivation?: { hasBeenActive?: boolean } }).userActivation?.hasBeenActive)
}
/**
 * Hear every later gesture. Once something has subscribed, it owns resuming the context (a
 * paused game suspends it on purpose), so this module stops resuming it by itself.
 */
export function onGesture(listener: () => void): () => void {
  claimed = true
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function heard(event: Event): void {
  if (!event.isTrusted) return
  if (gestured && claimed && listeners.size === 0) return
  // Escape is not a user activation; nothing to gain from trying.
  if (event.type === 'keydown' && (event as KeyboardEvent).key === 'Escape') return
  gestured = true
  if (!claimed) {
    const context = audioContext()
    if (context && context.state !== 'running') void context.resume().catch(() => {})
  }
  if (listeners.size > 0) for (const listener of listeners) listener()
}

if (typeof window !== 'undefined') for (const type of GESTURES) window.addEventListener(type, heard, { capture: true, passive: true })
