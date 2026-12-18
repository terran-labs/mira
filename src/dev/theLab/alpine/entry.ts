import { alpineAscent, alpineRelief } from '../../../../shared/previewParams'
import { ALPINE_VALLEY_SEED } from '../../../world/terrain/alpineValley'
import { terrainTreeCover } from '../../../world/terrain/settings'
import { playtestURL } from '../buildManifest'

/** A separate world revision keeps the shape under existing parked players intact. */
export function sierraPlaytestURL(entry: URL, seed: 1 | typeof ALPINE_VALLEY_SEED = ALPINE_VALLEY_SEED): URL {
  return playtestURL({
    kind: 'playtest', planet: 'alpine', seed, vehicle: 'buggy',
    settings: {
      [alpineAscent.def.id]: 1,
      [alpineRelief.def.id]: 3,
      [terrainTreeCover.def.id]: 0.7,
      'terrain.snowLine': 0.64,
      // Keep the far shore above the horizon on a small planet.
      'world.curve': 0.03,
      'sun.timeOfDay': 10.25,
      'sun.dayLength': 0,
      'weather.cloudCoverage': 0.28,
      'weather.fogDensity': 0.00024,
      'weather.hazeDensity': 0.0011,
      'weather.hazeHeight': 16,
      'weather.aerial': 0.72,
      'weather.fogBankHeight': 13,
      'weather.fogAllDay': 0.35,
      'water.waveHeight': 0.15,
      'water.waveLength': 13,
      'water.chop': 0.38,
      'water.ripple': 1.35,
      'water.shoreFoam': 0.04,
      'water.shoreFade': 0.45,
      'water.clarity': 19,
      'water.scatter': 0.16,
    },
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
