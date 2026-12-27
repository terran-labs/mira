import type { Resident } from '../creatures/glacialFauna/residents'
import type { YetiGathering } from '../creatures/glacialFauna/yetiLife'

/** One family in seat order. Read the poses during the call, as the rig reuses them. */
export interface LiveYetiGathering {
  readonly plan: YetiGathering
  readonly walkers: readonly Readonly<Pick<Resident, 'pose' | 'trip' | 'spareSeat'>>[]
  /** True during the evening and night while the family is in view. */
  readonly active: boolean
  /** Local gain at the drawing limit. The singers keep the room's timing. */
  readonly level?: number
}

type Listener = (frame: LiveYetiGathering | undefined) => void
let current: LiveYetiGathering | undefined
const listeners = new Set<Listener>()

/** A listener may join after the first frame. An absent family withdraws its last pose. */
export function onYetiGathering(listener: Listener): () => void {
  listeners.add(listener)
  if (current) listener(current)
  return () => { listeners.delete(listener) }
}

export function showGathering(frame: LiveYetiGathering): void {
  current = frame
  for (const listener of listeners) listener(frame)
}

export function hideGathering(frame: LiveYetiGathering): void {
  // A departing world can dispose its camp after the new one has appeared.
  if (current !== frame) return
  current = undefined
  for (const listener of listeners) listener(undefined)
}
