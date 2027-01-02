import type { CastFamily } from '../cast'
import { GLACIAL_RESIDENTS_RECIPE } from '../glacialFauna'
import { ICE_FAMILY } from '../iceFauna'

export const FAMILIES: Readonly<Record<string, CastFamily>> = {
  'glacial-residents': GLACIAL_RESIDENTS_RECIPE,
  'glacial-ice': ICE_FAMILY,
}
