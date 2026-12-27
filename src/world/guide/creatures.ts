/**
 * Every animal alive in the world, for Search and the guide marker (#1155): the wildlife registry,
 * plus the whale sharks, the deep sea's own animals and the Murmur, which bots must not read as land wildlife.
 */
import { whaleSharksOn } from '../../../shared/whaleSharkParams'
import { wrapCoord } from '../../../shared/wrap'
import { activeMurmur } from '../murmur/active'
import { activeAbyssalFauna } from '../water/activeAbyssalFauna'
import { activeWhaleSharks } from '../water/whaleSharks/active'
import { forEachWildlife, type WildlifeSource } from '../wildlifeRegistry'
import type { CreatureTracker } from './waypoint'

const whaleSharks: WildlifeSource = visit => {
  const sharks = activeWhaleSharks
  if (!sharks || !whaleSharksOn.value || !Number.isFinite(sharks.clock.t)) return
  const { families, size } = sharks.currentPlan()
  for (let fi = 0; fi < families.length; fi++) {
    for (const p of sharks.mapPositions(fi)) visit(wrapCoord(p.x, size), p.y, wrapCoord(p.z, size), 6, 0, 'whale-shark', 'Whale shark', undefined, 0)
  }
}
const deepSea: WildlifeSource = visit => activeAbyssalFauna?.visitHomes((kind, x, y, z, radius) =>
  visit(x, y, z, radius, 0, `abyssal-${kind}`, kind === 'manta' ? 'Manta ray' : 'Jellyfish', undefined, 0))
/** Metres from the middle of the Murmur that count as being with it: under the flock, or behind its drawing. */
const WITH_THE_MURMUR = 90
const murmur: WildlifeSource = visit => {
  const at = activeMurmur?.()
  if (at) visit(at.x, at.y, at.z, WITH_THE_MURMUR, 0, 'murmur', 'The Murmur', undefined, 0)
}

export const CREATURE_SOURCES: readonly WildlifeSource[] = [forEachWildlife, whaleSharks, deepSea, murmur]

/** Lay out a little more of the deep sea for Search. True once all of it is known. */
export function surveyDeepSea(cells: number): boolean { return activeAbyssalFauna?.survey(cells) ?? true }

export const trackCreature: CreatureTracker = (kind, visit) => {
  for (const source of CREATURE_SOURCES) source((x, y, z, _radius, _buffer, id, label) => { if ((id ?? label) === kind) visit(x, y, z) })
}
