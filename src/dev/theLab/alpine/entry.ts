import { alpineAscent } from '../../../../shared/previewParams'
import { ALPINE_VALLEY_SEED } from '../../../world/terrain/alpineValley'
import { terrainTreeCover } from '../../../world/terrain/settings'
import { playtestURL } from '../buildManifest'

/** A fresh parallel room lets the Ascent opt in without changing the public Alpine world. */
export function alpineAscentPlaytestURL(entry: URL): URL {
  return playtestURL({
    kind: 'playtest',
    planet: 'alpine',
    seed: ALPINE_VALLEY_SEED,
    vehicle: 'buggy',
    settings: { [alpineAscent.def.id]: 1, [terrainTreeCover.def.id]: 0.7 },
  }, entry)
}
