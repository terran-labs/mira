import type { CastFamily, CastMember } from '../cast'
import { CHIME_CAST } from '../obsidianFauna/chimeSite'
import { FIRE_GLASS_BIRDS } from '../obsidianFauna/fireBirds'
import { VOLCANIC_CAST } from '../volcanicFauna'
import type { WorldFaunaContext } from '../worldFauna'

const FIRE_GLASS_WRAPPED: CastFamily = {
  id: FIRE_GLASS_BIRDS.id,
  matches: FIRE_GLASS_BIRDS.matches,
  create: ((ctx: WorldFaunaContext, neighbour?: CastMember) => FIRE_GLASS_BIRDS.create(ctx, neighbour)) as CastFamily['create'],
}

export const FAMILIES: Readonly<Record<string, CastFamily>> = {
  'volcanic-cast': VOLCANIC_CAST,
  chime: CHIME_CAST,
  'fire-glass-birds': FIRE_GLASS_WRAPPED,
}
