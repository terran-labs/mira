/**
 * A driver's character: five traits in 0..1, generated from a seed like everything else in
 * Mira. The same seed always gives the same character, so a bot keeps its nature across
 * clients and reloads, and a player can be handed a seed to share.
 */
import { hashString, seededRandom } from '../random'

export interface Personality {
  /** Speed, late braking, steep ground, the summit. */
  boldness: number
  /** Unvisited places over familiar ones. */
  curiosity: number
  /** Seeks other vehicles: convoys, tailing, pestering. */
  sociability: number
  /** Donuts, weaving, showing off. */
  mischief: number
  /** Sticks with a plan and with roads. */
  patience: number
  /** The dominant trait as a word, for labels and debugging. */
  archetype: 'daredevil' | 'explorer' | 'shadow' | 'trickster' | 'cruiser'
}

function sampleTrait(random: () => number): number {
  const v = ((random() + random()) * 0.5 - 0.5) * 1.8 + 0.5
  return v <= 0 ? 0 : v >= 1 ? 1 : v
}

export function personalityFor(seed: string, kind?: string): Personality {
  const random = seededRandom(hashString(`personality:${seed}`))
  // Two samples averaged, then stretched: most traits moderate, one or two pronounced.
  let boldness = sampleTrait(random)
  const curiosity = sampleTrait(random)
  const sociability = sampleTrait(random)
  let mischief = sampleTrait(random)
  const patience = sampleTrait(random)
  const bias = kind === 'jet' ? 0.65 : kind === 'hovercraft' ? 0.35 : 0
  if (bias > 0) {
    boldness += (1 - boldness) * bias
    mischief += (1 - mischief) * bias
  }
  let best = boldness
  let archetype: Personality['archetype'] = 'daredevil'
  if (curiosity > best) { best = curiosity; archetype = 'explorer' }
  if (sociability > best) { best = sociability; archetype = 'shadow' }
  if (mischief > best) { best = mischief; archetype = 'trickster' }
  if (patience > best) { archetype = 'cruiser' }
  return { boldness, curiosity, sociability, mischief, patience, archetype }
}
