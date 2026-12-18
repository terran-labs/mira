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
