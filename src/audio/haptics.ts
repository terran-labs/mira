/**
 * Landing you can feel (#851): a short vibration for a hard landing, a crash or a plunge into
 * water or lava, on devices that have `navigator.vibrate` (Android browsers; Safari on iPhone has
 * none, so nothing happens there). Only the player's own vehicle is felt. It lives beside the
 * audio because the same events drive both: a thing you hear hit is the thing you feel hit.
 */
import { defineParam } from '../../shared/params'

export const vibrateOnImpact = defineParam({ id: 'audio.vibrate', label: 'Vibrate on landings and splashes', group: 'Audio', scope: 'client', default: true })
/**
 * An experiment (#874): inside Mira's own iPhone and Android apps, send the pulse to the app
 * (`MiraNative.haptic`), which can set how hard it is and works where the browser's call does
 * not. Off until the owner has felt it. With it off nothing here changes.
 */
export const nativeHaptics = defineParam({ id: 'audio.nativeHaptics', label: 'Haptics in the Mira app (experiment)', group: 'Audio', scope: 'client', default: false })
/**
 * The owner, 23 December 2026, after the Pixel run showed the app's pulses play on a silenced
 * phone where the browser's do not: "Add a setting, off by default". Off, the app stays still on
 * a phone its owner silenced. Android honours it exactly (the app reads the ringer mode); an
 * iPhone gives an app no way to read its switch, so there iOS decides either way.
 */
export const hapticsWhenSilenced = defineParam({ id: 'audio.hapticsWhenSilenced', label: 'Haptics when the phone is silenced', group: 'Audio', scope: 'client', default: false })
/** How hard the grapple catching feels, 0..1 (#874): a firm tap, well under a hard landing. */
export const GRAPPLE_FEEL = 0.45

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
  const native = nativeHaptics.value ? appHaptic() : undefined
  const nav = typeof navigator === 'undefined' ? undefined : navigator
  if (!native && (!nav || typeof nav.vibrate !== 'function')) return false
  if (typeof document !== 'undefined' && document.hidden) return false
  if (nowMs - lastPulse < HAPTIC_GAP_MS) return false
  lastPulse = nowMs
  const s = Math.min(1, strength)
  try {
    if (native) native(s, hapticsWhenSilenced.value)
    else nav!.vibrate(Math.round(HAPTIC_MS[0] + (HAPTIC_MS[1] - HAPTIC_MS[0]) * s))
  } catch { return false }
  return true
}

/** The app's own haptics, when this page runs inside a Mira app that has them (#874). */
function appHaptic(): ((strength: number, whenSilenced: boolean) => void) | undefined {
  const host = (globalThis as { MiraNative?: { haptic?: unknown } }).MiraNative
  // Called on the host itself: Android's bridge refuses a method taken off its object.
  return typeof host?.haptic === 'function'
    ? (strength, whenSilenced) => { (host as { haptic(s: number, whenSilenced: boolean): void }).haptic(strength, whenSilenced) }
    : undefined
}

/** The grapple caught something (#874). Part of the experiment: nothing while it is off. */
export function grappleCatchPulse(): boolean {
  return nativeHaptics.value ? hapticPulse(GRAPPLE_FEEL) : false
}

/** For tests: forget the last pulse. */
export function resetHaptics(): void { lastPulse = -Infinity }
