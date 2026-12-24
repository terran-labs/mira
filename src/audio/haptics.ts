/**
 * Landing you can feel (#851): a short vibration for a hard landing, a crash or a plunge into
 * water or lava, on devices that have `navigator.vibrate` (Android browsers; Safari on iPhone has
 * none, so nothing happens there). Only the player's own vehicle is felt. It lives beside the
 * audio because the same events drive both: a thing you hear hit is the thing you feel hit.
 */
import { defineParam } from '../../shared/params'

export const vibrateOnImpact = defineParam({ id: 'audio.vibrate', label: 'Vibrate on landings and splashes', group: 'Audio', scope: 'client', default: true })

/** Shortest and longest pulse, ms. Short enough to read as a thump, never a buzz. */
export const HAPTIC_MS = [12, 55] as const
/** At most one pulse in this many ms, so a bouncing landing or a row of skips is felt once. */
export const HAPTIC_GAP_MS = 220
/** A landing softer than this (m/s of impact) is not felt; one at or above the second is a full pulse. */
export const HAPTIC_LANDING = [5, 16] as const

let lastPulse = -Infinity

/** Map a landing or crash impact speed to 0..1. */
export function landingFeel(impact: number): number {
  if (!Number.isFinite(impact)) return 0
  return Math.max(0, Math.min(1, (impact - HAPTIC_LANDING[0]) / (HAPTIC_LANDING[1] - HAPTIC_LANDING[0])))
}

/**
 * Vibrate once, `strength` 0..1. Returns whether a pulse was asked for. Silent on a device without
 * the API, with the setting off, with the page hidden, or within HAPTIC_GAP_MS of the last pulse.
 */
export function hapticPulse(strength: number, nowMs: number = performance.now()): boolean {
  if (!(strength > 0) || !vibrateOnImpact.value) return false
  const nav = typeof navigator === 'undefined' ? undefined : navigator
  if (!nav || typeof nav.vibrate !== 'function') return false
  if (typeof document !== 'undefined' && document.hidden) return false
  if (nowMs - lastPulse < HAPTIC_GAP_MS) return false
  lastPulse = nowMs
  try { nav.vibrate(Math.round(HAPTIC_MS[0] + (HAPTIC_MS[1] - HAPTIC_MS[0]) * Math.min(1, strength))) } catch { return false }
  return true
}

/** For tests: forget the last pulse. */
export function resetHaptics(): void { lastPulse = -Infinity }
