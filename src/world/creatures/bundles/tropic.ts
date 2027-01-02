import type { CastFamily, CastMember } from '../cast'
import { MONK_SEALS } from '../monkSeals'
import { TROPIC_SEA_FAMILY } from '../seaFauna'
import type { SeaFamilyHandle } from '../seaFauna/family'
import type { TropicSeaPlan } from '../seaFauna/world'
import { TROPIC_SHORE_BIRDS } from '../tropicBirds'
import type { WorldFaunaContext } from '../worldFauna'

const MONK_SEALS_WRAPPED: CastFamily = {
  id: MONK_SEALS.id,
  matches: MONK_SEALS.matches,
  create: ((ctx: WorldFaunaContext, neighbour?: CastMember) =>
    MONK_SEALS.create(ctx, neighbour as SeaFamilyHandle<TropicSeaPlan> | undefined)) as CastFamily['create'],
}

export const FAMILIES: Readonly<Record<string, CastFamily>> = {
  'tropic-sea': TROPIC_SEA_FAMILY,
  'monk-seals': MONK_SEALS_WRAPPED,
  'tropic-shore-birds': TROPIC_SHORE_BIRDS,
}
