import type { Gaze } from '../gaze'
import type { GaitSpec } from '../plan'

import { drain } from '../../../core/sliced'
import { muleDeerSteps } from './deerModel'

export { muleDeerSteps }

/** The laboratory uses the same builder as the staged loader. */
export function muleDeer(...args: Parameters<typeof muleDeerSteps>) {
  return drain(muleDeerSteps(...args))
}

export interface DeerLook {
  /** Head down to feed or drink, 0 to 1. */
  feed: number
  /** Head up, ears forward, looking about or at a visitor, 0 to 1. */
  alert: number
  /** Where the alert head turns, radians from straight ahead. */
  turn: number
  /** The same turn as the eyes, head, neck and chest each get to it, eased, with no flip when a visitor passes behind. `turn` is the head's. */
  gaze?: Gaze
  /** Standing easy with the head carried low, 0 to 1. */
  rest: number
  /** How fast it is going against its cruise, 0 to 1, and strides taken. */
  pace: number
  stride: number
  /** Playful curiosity while greeting a patient visitor (head tilt, wag, eager spring), 0 to 1. */
  play?: number
  /** How much of `feed` is drinking, and how high the water stands where it drinks. The rest is grazing. */
  drink?: number
  waterY?: number
  /** The gait it is moving in, when it moves. */
  gait?: GaitSpec
  /**
   * Seconds since it arrived where it stands and until it steps off, by the room clock. Both are 0 while it walks
   * and all through a visit. While it turns round to leave, `until` is 0.
   */
  since?: number
  until?: number
  /** How close it is to stepping off, 0 to 1, eased: 1 while it walks, let go of once it has arrived. */
  leaving?: number
}
