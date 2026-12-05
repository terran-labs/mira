import { params } from '../../../shared/params'

/** Seconds of activity, in the order offered by the preview selector. */
const durations = [8, 18, 10, 3, 15, 10]
const release = 0.8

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
    if (!this.deck.length) {
      this.deck = durations.map((_, i) => i)
      for (let i = this.deck.length - 1; i > 0; i--) {
        const j = Math.floor(this.random() * (i + 1))
        ;[this.deck[i], this.deck[j]] = [this.deck[j], this.deck[i]]
      }
      const end = this.deck.length - 1
      if (this.deck[end] === this.previous) {
        ;[this.deck[0], this.deck[end]] = [this.deck[end], this.deck[0]]
      }
    }
    return this.deck.pop()!
  }

  /** Returns true once at ignition, for one-shot sounds and the lightning strike. */
  step(dt: number, inside: boolean, slow: boolean, delay: number, forced: number) {
    if (this.effect === -1) {
      this.charge = inside && slow ? Math.min(1, this.charge + dt / delay) : 0
      if (this.charge < 1) return false
      this.effect = forced < 0 ? this.draw() : forced
      this.previous = this.effect
      this.elapsed = this.charge = this.strength = 0
      this.remaining = durations[this.effect]
      return true
    }
    this.elapsed += dt
    if (!inside && this.effect !== 4) this.remaining = Math.min(this.remaining, release)
    this.remaining = Math.max(0, this.remaining - dt)
    this.strength = Math.min(1, this.elapsed / release, this.remaining / release)
    if (!this.remaining) this.effect = -1
    return false
  }
}

export let sanctuaryVisit = new SanctuaryVisit()
export function clearSanctuary() { sanctuaryVisit = new SanctuaryVisit() }
params.onChange((id, value) => {
  if (id === 'world.monumentPhenomena' && !value) clearSanctuary()
})
