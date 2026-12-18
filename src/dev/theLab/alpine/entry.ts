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
      'sun.timeOfDay': 9.2,
      'sun.dayLength': 0,
      'sky.exposure': 0.26,
      'weather.cloudCoverage': 0.08,
      'weather.cloudDensity': 0.14,
      'weather.cloudScale': 0.00009,
      // The atmospheric sky supplies both aerial extinction and the horizon veil.
      // Keep most of the visible moisture down on the lake instead.
      'weather.aerialRayleigh': 0.05,
      'weather.aerialMie': 0.05,
      'weather.fogDensity': 0.00012,
      'weather.hazeDensity': 0.00062,
      'weather.hazeHeight': 11,
      'weather.fogBanks': 0.05,
      'weather.fogBankHeight': 8,
      'weather.fogAllDay': 0.1,
      'water.reflection': 0.6,
      'water.waveHeight': 0.15,
      'water.waveLength': 13,
      'water.chop': 0.25,
      'water.ripple': 0.8,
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
