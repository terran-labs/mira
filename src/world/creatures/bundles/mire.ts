import type { CastFamily, CastMember } from '../cast'
import { homeAhead } from '../home'
import { MIRE_CAST } from '../mireFauna'
import { manateeSteps } from '../mireFauna/manatees'
import { lilySteps } from '../mireFauna/waterLife'
import { gardenerSteps, type Gardeners } from '../waft/garden'
import { WAFT_HOME } from '../waft/plant'
import type { WorldFaunaContext } from '../worldFauna'

const WAFT: CastFamily = {
  id: 'waft',
  matches: MIRE_CAST.matches,
  create: gardenerSteps,
  ahead: homeAhead(WAFT_HOME),
}

const MANATEES: CastFamily = {
  id: 'manatees',
  matches: MIRE_CAST.matches,
  create: ((ctx: WorldFaunaContext, neighbour?: CastMember) => manateeSteps(ctx, neighbour as Gardeners | undefined)) as CastFamily['create'],
}

const MIRE_WATER_LIFE: CastFamily = {
  id: 'mire-water-life',
  matches: MIRE_CAST.matches,
  create: lilySteps,
}

export const FAMILIES: Readonly<Record<string, CastFamily>> = {
  'mire-cast': MIRE_CAST,
  waft: WAFT,
  manatees: MANATEES,
  'mire-water-life': MIRE_WATER_LIFE,
}
