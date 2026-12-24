import { params } from '../../../shared/params'
import { mushroomTripMax, mushroomTripMin } from '../../../shared/previewParams'

/** Seconds of activity, in the order offered by the preview selector. */
const durations = [8, 18, 10, 3, 15, 10]
const release = 0.8
const INV_RELEASE = 1 / release

/**
 * Psychedelic trip triggered at once by physical contact with a large mushroom (#801). Each trip
 * draws its own length between the registry's shortest and longest (#999). The envelope keeps
 * the proportions #801 shipped at five seconds (0.35 s in, 3.65 s at full strength, 1 s out) and
 * stretches with the trip, so a long trip eases in and out as gently as it is long.
 */
export const MUSHROOM_TRIP_ONSET_SHARE = 0.07
export const MUSHROOM_TRIP_RELEASE_SHARE = 0.2
const MUSHROOM_INITIAL_RAMP = 0.08

/** The registry's shortest and longest trip, in order whichever way round they were set. */
export function mushroomTripShortest(): number {
  return Math.min(mushroomTripMin.value, mushroomTripMax.value)
}
export function mushroomTripLongest(): number {
  return Math.max(mushroomTripMin.value, mushroomTripMax.value)
}

function smooth01(t: number): number {
  const c = t <= 0 ? 0 : t >= 1 ? 1 : t
  return c * c * (3 - 2 * c)
}

export class MushroomTrip {
  elapsed = 0
  remaining = 0
  strength = 0
  /** Seconds this trip drew when it started; 0 while there is none. */
  duration = 0
  private ramp = 0
  private invOnset = 0
  private release = 0
  private invRelease = 0

  constructor(private readonly random: () => number = Math.random) {}

  get active(): boolean {
    return this.remaining > 0
  }

  /**
   * Trigger a fresh trip of a newly drawn length, or on re-contact refresh the running one
   * without a phase jump (#801): what is left is topped up to this trip's own peak and fade,
   * so it never lasts longer than its drawn length after the last touch.
   */
  trigger(): void {
    if (this.remaining <= 0) {
      const shortest = mushroomTripShortest()
      const r = this.random()
      const duration = shortest + (mushroomTripLongest() - shortest) * (r > 0 ? (r < 1 ? r : 1) : 0)
      this.duration = duration
      this.invOnset = 1 / (duration * MUSHROOM_TRIP_ONSET_SHARE)
      this.release = duration * MUSHROOM_TRIP_RELEASE_SHARE
      this.invRelease = 1 / this.release
      this.elapsed = 0
      this.remaining = duration
      this.ramp = MUSHROOM_INITIAL_RAMP
      this.strength = smooth01(this.ramp)
      return
    }
    const refresh = this.duration * (1 - MUSHROOM_TRIP_ONSET_SHARE)
    if (this.remaining < refresh) this.remaining = refresh
  }

  step(dt: number): boolean {
    if (this.remaining <= 0) {
      this.elapsed = this.strength = this.ramp = this.duration = 0
      return false
    }
    if (!(dt > 0 && Number.isFinite(dt))) return true
    this.elapsed += dt
    const rem = this.remaining - dt
    this.remaining = rem > 0 ? rem : 0
    if (this.remaining === 0) {
      this.elapsed = this.strength = this.ramp = this.duration = 0
      return false
    }
    const tail = this.remaining < this.release ? this.remaining * this.invRelease : 1
    if (this.ramp < tail) {
      const next = this.ramp + dt * this.invOnset
      this.ramp = next < tail ? next : tail
    } else {
      this.ramp = tail
    }
    this.strength = smooth01(this.ramp)
    return true
  }

  reset(): void {
    this.elapsed = this.remaining = this.strength = this.ramp = this.duration = 0
  }
}

export class SanctuaryVisit {
  private deck: number[] = []
  private previous = -1
  charge = 0
  effect = -1
  elapsed = 0
  strength = 0
  private remaining = 0

  constructor(private readonly random = Math.random) {}

  private draw() {
    const deck = this.deck
    if (deck.length === 0) {
      for (let i = 0; i < durations.length; i++) deck[i] = i
      for (let i = deck.length - 1; i > 0; i--) {
        const j = Math.floor(this.random() * (i + 1))
        const tmp = deck[i]
        deck[i] = deck[j]
        deck[j] = tmp
      }
      const end = deck.length - 1
      if (deck[end] === this.previous) {
        const tmp = deck[0]
        deck[0] = deck[end]
        deck[end] = tmp
      }
    }
    return deck.pop()!
  }

  /** Returns true once at ignition, for one-shot sounds and the lightning strike. */
  step(dt: number, inside: boolean, slow: boolean, delay: number, forced: number) {
    if (!(dt > 0 && Number.isFinite(dt))) return false
    if (this.effect === -1) {
      if (!inside || !slow) {
        this.charge = 0
        return false
      }
      if (!(delay > 0 && Number.isFinite(delay))) return false
      const next = this.charge + dt / delay
      this.charge = next < 1 ? next : 1
      if (this.charge < 1) return false
      const chosen = forced >= 0 && forced < durations.length && Number.isInteger(forced) ? forced : this.draw()
      this.effect = chosen
      this.previous = this.effect
      this.elapsed = this.charge = this.strength = 0
      this.remaining = durations[this.effect]
      return true
    }
    this.elapsed += dt
    if (!inside && this.effect !== 4 && this.remaining > release) this.remaining = release
    const rem = this.remaining - dt
    this.remaining = rem > 0 ? rem : 0
    const fadeIn = this.elapsed * INV_RELEASE
    const fadeOut = this.remaining * INV_RELEASE
    const minFade = fadeIn < fadeOut ? fadeIn : fadeOut
    this.strength = minFade < 1 ? minFade : 1
    if (this.remaining === 0) this.effect = -1
    return false
  }
}

const mushroomTrips = new Map<number, MushroomTrip>()
let localMushroomHandle: number | null = null
/** Read-only live local player trip readout for PostChain.ts (zero allocations). */
export const localMushroomTrip = { strength: 0, elapsed: 0 }

export function triggerMushroomTrip(bodyHandle: number): void {
  let trip = mushroomTrips.get(bodyHandle)
  if (!trip) {
    trip = new MushroomTrip()
    mushroomTrips.set(bodyHandle, trip)
  }
  trip.trigger()
  if (bodyHandle === localMushroomHandle) {
    localMushroomTrip.strength = trip.strength
    localMushroomTrip.elapsed = trip.elapsed
  }
}

export function stepMushroomTrip(bodyHandle: number, dt: number, isLocal: boolean): MushroomTrip | null {
  if (isLocal) localMushroomHandle = bodyHandle
  if (mushroomTrips.size === 0) {
    if (isLocal && (localMushroomTrip.strength !== 0 || localMushroomTrip.elapsed !== 0)) {
      localMushroomTrip.strength = 0
      localMushroomTrip.elapsed = 0
    }
    return null
  }
  const trip = mushroomTrips.get(bodyHandle)
  if (!trip) {
    if (isLocal && (localMushroomTrip.strength !== 0 || localMushroomTrip.elapsed !== 0)) {
      localMushroomTrip.strength = 0
      localMushroomTrip.elapsed = 0
    }
    return null
  }
  if (!trip.step(dt)) {
    mushroomTrips.delete(bodyHandle)
    if (isLocal) {
      localMushroomTrip.strength = 0
      localMushroomTrip.elapsed = 0
    }
    return null
  }
  if (isLocal) {
    localMushroomTrip.strength = trip.strength
    localMushroomTrip.elapsed = trip.elapsed
  }
  return trip
}

export function mushroomTripFor(bodyHandle: number): Readonly<MushroomTrip> | undefined {
  return mushroomTrips.get(bodyHandle)
}

export function clearMushroomTrip(bodyHandle: number): void {
  mushroomTrips.delete(bodyHandle)
  if (localMushroomHandle === bodyHandle) {
    localMushroomHandle = null
    localMushroomTrip.strength = 0
    localMushroomTrip.elapsed = 0
  }
}

export function clearMushroomTrips(): void {
  mushroomTrips.clear()
  localMushroomHandle = null
  localMushroomTrip.strength = 0
  localMushroomTrip.elapsed = 0
}

export let sanctuaryVisit = new SanctuaryVisit()
export function clearSanctuary() {
  sanctuaryVisit = new SanctuaryVisit()
  clearMushroomTrips()
}
params.onChange((id, value) => {
  if (id === 'world.monumentPhenomena' && !value) clearSanctuary()
})
