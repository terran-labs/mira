import { params } from '../../../shared/params'

/** Seconds of activity, in the order offered by the preview selector. */
const durations = [8, 18, 10, 3, 15, 10]
const release = 0.8
const INV_RELEASE = 1 / release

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
    if (this.effect === -1) {
      if (!inside || !slow) {
        this.charge = 0
        return false
      }
      const next = this.charge + dt / delay
      this.charge = next < 1 ? next : 1
      if (this.charge < 1) return false
      this.effect = forced < 0 ? this.draw() : forced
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

export let sanctuaryVisit = new SanctuaryVisit()
export function clearSanctuary() { sanctuaryVisit = new SanctuaryVisit() }
params.onChange((id, value) => {
  if (id === 'world.monumentPhenomena' && !value) clearSanctuary()
})
