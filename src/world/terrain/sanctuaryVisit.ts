import { params } from '../../../shared/params'
import { mushroomTripMax, mushroomTripMin, mushroomTripShape } from '../../../shared/previewParams'

/** Seconds of activity, in the order offered by the preview selector. */
const durations = [8, 18, 10, 3, 15, 10]
const release = 0.8
const INV_RELEASE = 1 / release

/**
 * Physical contact with any grotto mushroom starts a trip (#801, #1300). Its share of the
 * planet's largest scale shortens the random roll. Strength still follows one curve
 * over that whole length (#999): zero when it starts, full at the middle, zero when it ends, with
 * no fade of fixed seconds anywhere. A long trip therefore rises and falls as slowly as it is
 * long. Everything a trip does (the screen shimmer, the vehicle's paint) reads `strength`.
 */

/** The registry's shortest and longest trip, in order whichever way round they were set. */
export function mushroomTripShortest(): number {
  return Math.min(mushroomTripMin.value, mushroomTripMax.value)
}
export function mushroomTripLongest(): number {
  return Math.max(mushroomTripMin.value, mushroomTripMax.value)
}

/**
 * A trip's strength at `u`, the share of the trip that has passed (0 start, 1 end): sin squared,
 * raised to `shape`. It is 0 at both ends and 1 at the middle, and level at all three for any
 * shape above one half, which the registry's range keeps it.
 */
export function mushroomTripEnvelope(u: number, shape = mushroomTripShape.value): number {
  if (!(u > 0 && u < 1)) return 0
  const s = Math.sin(Math.PI * u)
  return Math.pow(s * s, shape > 0.5 ? shape : 0.5)
}

export class MushroomTrip {
  elapsed = 0
  remaining = 0
  strength = 0
  /** Seconds this trip drew when it started; 0 while there is none. */
  duration = 0
  private scale = 0
  private nextScale = 0

  constructor(private readonly random: () => number = Math.random) {}

  get active(): boolean {
    return this.remaining > 0
  }

  /** A young cap on the way to an elder must not mask it. Of any larger fungi
   * touched, save just the largest until this curve reaches zero. */
  trigger(relativeScale = 1): void {
    const share = relativeScale > 0 ? Math.min(1, relativeScale) : 0
    if (this.active) {
      if (share > this.scale && share > this.nextScale) this.nextScale = share
      return
    }
    this.scale = share
    const shortest = mushroomTripShortest()
    const r = this.random()
    const roll = shortest + (mushroomTripLongest() - shortest) * (r > 0 ? (r < 1 ? r : 1) : 0)
    // Keep even a tiny cap perceptible at the shortest supported setting.
    this.duration = Math.max(mushroomTripMin.def.min!, roll * share)
    this.elapsed = 0
    this.remaining = this.duration
    this.strength = 0
  }

  step(dt: number): boolean {
    if (this.remaining <= 0) {
      this.elapsed = this.strength = this.duration = 0
      return false
    }
    if (!(dt > 0 && Number.isFinite(dt))) return true
    this.elapsed += dt
    const rem = this.duration - this.elapsed
    if (!(rem > 0)) {
      const next = this.nextScale
      this.reset()
      if (next > 0) this.trigger(next)
      return this.active
    }
    this.remaining = rem
    this.strength = mushroomTripEnvelope(this.elapsed / this.duration)
    return true
  }

  reset(): void {
    this.elapsed = this.remaining = this.strength = this.duration = 0
    this.scale = this.nextScale = 0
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

export function triggerMushroomTrip(bodyHandle: number, relativeScale = 1): void {
  let trip = mushroomTrips.get(bodyHandle)
  if (!trip) {
    trip = new MushroomTrip()
    mushroomTrips.set(bodyHandle, trip)
  }
  trip.trigger(relativeScale)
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
