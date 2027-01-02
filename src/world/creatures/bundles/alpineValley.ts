import type { CastFamily } from '../cast'
import { ALPINE_SKY_FAMILY } from '../skyFauna/alpineSky'
import { ALPINE_FAUNA_RECIPE } from '../worldFauna'
import { MOUNTAIN_GOATS_CAST } from '../worldFauna/goats'

export const FAMILIES: Readonly<Record<string, CastFamily>> = {
  'alpine-valley-fauna': ALPINE_FAUNA_RECIPE,
  'alpine-goats': MOUNTAIN_GOATS_CAST,
  'alpine-sky': ALPINE_SKY_FAMILY,
}
