import { ALPINE_SIERRA_SETTINGS } from '../../../../shared/alpineSierra'
import { alpineAscent, alpineRelief } from '../../../../shared/previewParams'
import { ALPINE_VALLEY_SEED } from '../../../world/terrain/alpineValley'
import { terrainTreeCover } from '../../../world/terrain/settings'
import { playtestURL } from '../buildManifest'

/** A separate world revision keeps the shape under existing parked players intact. */
export function sierraPlaytestURL(entry: URL, seed: 1 | typeof ALPINE_VALLEY_SEED = ALPINE_VALLEY_SEED): URL {
  return playtestURL({
    kind: 'playtest', planet: 'alpine', seed, vehicle: 'buggy',
    // Hold the light for visual comparisons. Ordinary worlds retain their day cycle.
    settings: { ...ALPINE_SIERRA_SETTINGS, 'sun.dayLength': 0 },
  }, entry)
}

/** A fresh parallel room lets the Ascent opt in without changing the public Alpine world. */
export function alpineAscentPlaytestURL(entry: URL, seed: 1 | typeof ALPINE_VALLEY_SEED = ALPINE_VALLEY_SEED): URL {
  return playtestURL({
    kind: 'playtest',
    planet: 'alpine',
    seed,
    vehicle: 'buggy',
    settings: {
      [alpineAscent.def.id]: 1,
      [alpineRelief.def.id]: 2,
      [terrainTreeCover.def.id]: 0.7,
      // Retain a little of the dawn bank over the basin even on a midday visit.
      'weather.fogAllDay': 0.35,
    },
  }, entry)
}

type AlpinePlayableEntry = {
  kind: 'sierra' | 'ascent'
  seed: 1 | typeof ALPINE_VALLEY_SEED
  attribute: string
  label: string
}

/** The surveyed Ascent stays reachable by its existing links while its lake approach is deferred. */
export const ALPINE_PLAYABLE_ENTRIES: readonly AlpinePlayableEntry[] = [
  { kind: 'sierra', seed: ALPINE_VALLEY_SEED, attribute: 'data-sierra-drive', label: 'Play Sierra Light' },
  { kind: 'sierra', seed: 1, attribute: 'data-sierra-seed-one', label: 'Play Sierra Light on seed 1' },
  { kind: 'ascent', seed: 1, attribute: 'data-alpine-seed-one', label: 'Earlier Ascent on seed 1' },
]

export function alpinePlayableURL(entry: URL, launch: AlpinePlayableEntry): URL {
  const address = launch.kind === 'sierra' ? sierraPlaytestURL : alpineAscentPlaytestURL
  return address(entry, launch.seed)
}
