/**
 * Landing you can feel (#851): a short vibration for a hard landing, a crash or a plunge into
 * water or lava, on devices that have `navigator.vibrate` (Android browsers; Safari on iPhone has
 * none, so nothing happens there). Only the player's own vehicle is felt. It lives beside the
 * audio because the same events drive both: a thing you hear hit is the thing you feel hit.
 */
import { defineParam } from '../../shared/params'

export const vibrateOnImpact = defineParam({ id: 'audio.vibrate', label: 'Vibrate on landings and splashes', group: 'Audio', scope: 'client', default: true })
/** How long each pulse lasts, which is all a browser lets a page choose: longer is felt as stronger. */
export const vibrateStrength = defineParam({ id: 'audio.vibrateStrength', label: 'Vibration strength', group: 'Audio', scope: 'client', default: 1, min: .25, max: 2, step: .05 })

/** Shortest and longest pulse at strength 1, ms. Short enough to read as a thump, never a buzz. */
export const HAPTIC_MS = [12, 55] as const
/** At most one pulse in this many ms, so a bouncing landing is felt once, unless the next blow is clearly the harder. */
export const HAPTIC_GAP_MS = 220
/** How much stronger, of 1, a blow must be to be felt so soon after another: a light touchdown must not hide the plunge behind it. */
export const HAPTIC_HARDER = .25
/** A landing softer than this (m/s of impact) is not felt; one at or above the second is a full pulse. */
export const HAPTIC_LANDING = [5, 16] as const
/** The same for going into water or lava, which gives way: the same speed is felt less than on the ground. */
export const HAPTIC_WATER = [5, 22] as const
/** Back in the water within this many ms is the same crossing, so a row of skips is felt once, and again only by a clearly harder one. */
export const HAPTIC_SKIP_MS = 1000

let lastPulse = -Infinity
let lastStrength = 0
let lastWet = -Infinity
/** The hardest entry of this crossing. */
let crossing = 0

const between = (speed: number, [soft, hard]: readonly [number, number]) => Number.isFinite(speed) ? Math.max(0, Math.min(1, (speed - soft) / (hard - soft))) : 0

/** Map a landing or crash impact speed to 0..1. */
export function landingFeel(impact: number): number { return between(impact, HAPTIC_LANDING) }

/**
 * Call on every step the player's vehicle is in water or lava, with the speed (m/s) it met the
 * surface with on the step it goes in and 0 on the others. Its weight does not count: a tank
 * creeping into a pond is as gentle as a buggy.
 */
export function feelWater(speed: number, nowMs: number = performance.now()): boolean {
  const strength = between(speed, HAPTIC_WATER), again = nowMs - lastWet < HAPTIC_SKIP_MS
  lastWet = nowMs
  if (again && strength < crossing + HAPTIC_HARDER) return false
  crossing = strength
  return hapticPulse(strength, nowMs)
}

/**
 * Vibrate once, `strength` 0..1. Returns whether a pulse was asked for. Silent on a device without
 * the API, with the setting off, with the page hidden, or within HAPTIC_GAP_MS of a pulse about as strong.
 */
export function hapticPulse(strength: number, nowMs: number = performance.now()): boolean {
  if (!(strength > 0) || !vibrateOnImpact.value) return false
  const nav = typeof navigator === 'undefined' ? undefined : navigator
  if (!nav || typeof nav.vibrate !== 'function') return false
  if (typeof document !== 'undefined' && document.hidden) return false
  if (nowMs - lastPulse < HAPTIC_GAP_MS && strength < lastStrength + HAPTIC_HARDER) return false
  lastPulse = nowMs; lastStrength = Math.min(1, strength)
  try { nav.vibrate(Math.round((HAPTIC_MS[0] + (HAPTIC_MS[1] - HAPTIC_MS[0]) * Math.min(1, strength)) * vibrateStrength.value)) } catch { return false }
  return true
}

/** For tests: forget the last pulse and the last time in the water. */
export function resetHaptics(): void { lastPulse = lastWet = -Infinity; lastStrength = crossing = 0 }
