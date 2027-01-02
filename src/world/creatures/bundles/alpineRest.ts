import type { CastFamily } from '../cast'
import { ALPINE_BIG_CAST } from '../alpineBig'
import { BIGFOOT_CAST } from '../bigfootAlpine'
import { GOLDEN_TROUT } from '../goldenTrout'

export const FAMILIES: Readonly<Record<string, CastFamily>> = {
  'alpine-elk': ALPINE_BIG_CAST,
  'alpine-bigfoot': BIGFOOT_CAST,
  'golden-trout': GOLDEN_TROUT,
}
