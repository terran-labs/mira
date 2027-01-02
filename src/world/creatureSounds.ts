import { signalGreeting } from './creatures/greeting'

/**
 * An animal made a sound at a point (#849). The fauna says so here and the audio listens
 * (src/audio/index.ts); neither imports the other, as with disturbance.ts. It passes plain
 * numbers and makes no objects; with nobody listening an emit is one length check.
 *
 * Only animals that exist emit: a world without deer or a loon never calls this.
 */

/** A deer stepped off its place at a walk: making room for a vehicle, or the fawn coming to look. */
export const CREATURE_SOUND_HOOVES = 1
/** The loon on the lake wailed. */
export const CREATURE_SOUND_LOON = 2
export const CREATURE_SOUND_SLAP = 3
export const CREATURE_SOUND_GIGGLE = 4
export const CREATURE_SOUND_CLATTER = 5
export const CREATURE_SOUND_REDWOOD = 6

type Horn = (at: { x:number; y:number; z:number }) => void
const horns = new Set<Horn>()
export function onWildlifeHorn(f: Horn) {
  horns.add(f)
  return () => { horns.delete(f) }
}
export function wildlifeHorn(at: Parameters<Horn>[0]) {
  signalGreeting(at)
  for (const f of horns) f(at)
}

/** A rider's hand is a silent greeting. Only the rising edge counts. */
export function wildlifeWave(at: Parameters<Horn>[0], waving: boolean, wasWaving: boolean) {
  if (waving && !wasWaving) wildlifeHorn(at)
  return waving
}

export type CreatureSoundListener = (kind: number, x: number, y: number, z: number, knock?: Float32Array) => void

const listeners: CreatureSoundListener[] = []

/** Hear every creature sound until the returned function is called. Listeners must be cheap. */
export function onCreatureSound(listener: CreatureSoundListener): () => void {
  listeners.push(listener)
  return () => {
    const i = listeners.indexOf(listener)
    if (i >= 0) listeners.splice(i, 1)
  }
}

export function emitCreatureSound(kind: number, x: number, y: number, z: number, knock?: Float32Array): void {
  for (const hear of listeners) {
    if (knock) hear(kind, x, y, z, knock)
    else hear(kind, x, y, z)
  }
}

/** Room seconds in one loon slot: it may call at most once in each. */
export const LOON_SLOT_SECONDS = 40
/** The share of slots at dusk or dawn in which it does call. */
const LOON_SHARE = 0.35

/** True from 18:00 to 21:30 and from 04:30 to 06:30, the hours a loon wails across a lake. */
export function loonHour(hour: number): boolean {
  return Number.isFinite(hour) && ((hour >= 18 && hour <= 21.5) || (hour >= 4.5 && hour <= 6.5))
}

/**
 * Whether the loon calls in room-time slot `slot` of a world with `seed` at local `hour`.
 * A pure function of the shared clock and seed, so everyone in a room hears the same calls.
 */
export function loonCalls(slot: number, seed: number, hour: number): boolean {
  if (!loonHour(hour) || !Number.isFinite(slot)) return false
  let h = Math.imul((slot | 0) ^ Math.imul((seed | 0) + 0x9e3779b9, 0x85ebca6b), 0x45d9f3b)
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296 < LOON_SHARE
}
