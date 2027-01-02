import type { CastFamily } from '../cast'
import { DEW_CARRIERS } from '../dewCarriers/desert'
import { DRYLANDS_CAST } from '../drylandFauna'
import { FLAMINGOS } from '../drylandFauna/flamingos'
import { LIZARDS } from '../drylandFauna/lizards'

export const FAMILIES: Readonly<Record<string, CastFamily>> = {
  'drylands-cast': DRYLANDS_CAST,
  'desert-lizards': LIZARDS,
  'desert-flamingos': FLAMINGOS,
  'dew-carriers': DEW_CARRIERS,
}
