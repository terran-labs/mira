/** One singer beside the glass. Positions and cues come from the same frame as the
 * body. Nothing here needs an AudioContext, even while sound is switched off. */
import type { Choir } from '../../world/chime/choir'
import { pitchOf, wordFor } from '../../world/chime/figure'
import type { ChimeCue } from '../../world/creatures/obsidianFauna/chimeEncounter'

export class ChimePart {
  readonly word: readonly number[]
  x = 0
  y = 0
  z = 0
  sequence = 0
  cue?: ChimeCue

  constructor(seed: number, site: number, readonly choir?: Choir) {
    this.word = wordFor(seed, site).map(pitchOf)
  }

  publish(x: number, y: number, z: number, cue?: ChimeCue) {
    if (cue && cue.breathAt !== this.cue?.breathAt) this.sequence++
    this.x = x
    this.y = y
    this.z = z
    this.cue = cue
    chimeStage.part = this
  }

  clear() {
    if (chimeStage.part === this) chimeStage.part = undefined
    this.cue = undefined
  }
}

export const chimeStage = {
  part: undefined as ChimePart | undefined,
  get present() { return this.part !== undefined },
}
